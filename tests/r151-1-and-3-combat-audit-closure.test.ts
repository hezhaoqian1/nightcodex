import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  drawExploreRoamerScoutPill,
  type RoamerScoutPillRectCacheEntry,
} from '../src/scenes/exploreSceneHelpers';
import type { NearbyRoamerScoutView, StageBoxRect } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Point,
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

function sumPlayerSkillHpDamage(
  after: RunState,
  actorUid: string,
  targetUid: string,
  skillId?: string,
): number {
  let total = 0;
  for (const ev of after.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      ev.actorUid === actorUid &&
      ev.targetUid === targetUid &&
      ev.skillId !== 'echo_discharge' &&
      (skillId === undefined || ev.skillId === skillId)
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
    hp: overrides.hp ?? 180,
    maxHp: overrides.maxHp ?? 180,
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
  readonly isBoss?: boolean;
  readonly bossState?: NonNullable<RunState['battle']>['bossState'];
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
      encounterId: 'enc_r151_closure',
      isBoss: opts.isBoss ?? false,
      ...(opts.bossState !== undefined ? { bossState: opts.bossState } : {}),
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

function makeForcedSwitchRun(run: RunState): RunState {
  return {
    ...run,
    party: {
      ...run.party,
      activeIndex: 0,
      members: run.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
    },
  };
}

function createSpyCanvasCtx(opts?: {
  readonly onDraw?: () => void;
  readonly throwOnFill?: boolean;
}): CanvasRenderingContext2D {
  const noop = (): void => {
    opts?.onDraw?.();
  };
  return {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    setLineDash: () => {},
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    ellipse: () => {},
    fill: () => {
      if (opts?.throwOnFill) {
        throw new Error('hostile-ctx-fill');
      }
      opts?.onDraw?.();
    },
    stroke: noop,
    strokeText: noop,
    fillText: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as unknown as CanvasRenderingContext2D;
}

describe('[R151-1][P1] Part A — ally_all apply_status updates benchStatusOverrides before enemy on_hit checks', () => {
  it('propagates active skill ally_all apply_status to bench p0 (activeIndex=1) so enemy enemy_all on_hit stack cost fires identically to step()', () => {
    const allyAllSealThenStrike: SkillDef = {
      id: 'test_r151a_ally_seal_strike',
      name: '同印双击',
      description: '全队获2层印后造成2段伤害',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'ally_all', statusId: 'seal', stacks: 2 },
        { kind: 'damage', power: 10, hits: 2 },
      ],
    };
    const enemyAllSealCostCounter: SkillDef = {
      id: 'test_r151a_enemy_all_seal_counter',
      name: '汲印返盾',
      description: '耗敌首要目标2层印，获8护盾并附1虚弱',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 8,
      cost: { type: 'stacks', from: 'target', statusId: 'seal', amount: 2 },
      effects: [
        { kind: 'shield', power: 8 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
      ],
    };
    const pack = withSkills([allyAllSealThenStrike, enemyAllSealCostCounter]);

    const p0Bench = makeUnit({
      uid: 'ally_p0_bench',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 140,
      maxHp: 140,
      statuses: [],
    });
    const p1Active = makeUnit({
      uid: 'ally_p1_active',
      speciesId: 'seal_edict',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 20,
      def: 10,
      spd: 30,
      statuses: [],
      skillIds: [allyAllSealThenStrike.id],
    });
    const foe = makeUnit({
      uid: 'foe_r151a_counter',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 12,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAllSealCostCounter.id],
    });

    const run = makeBattleRun({
      members: [p0Bench, p1Active],
      activeIndex: 1,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSkillHpDamage(after, p1Active.uid, foe.uid, allyAllSealThenStrike.id);
    // Real step(): ally_all gives p0 and p1 +2 seal -> Hit #1 triggers enemy_all on_hit (consumes p0's 2 seal,
    // enemy gains +8 shield, p1 gets +1 weakness) -> Hit #2 is weakened & absorbed by +8 shield!
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.targetUid === p1Active.uid,
      ),
    ).toBe(true);
    expect(after.party.members[0]!.statuses.find((s) => s.id === 'seal')?.stacks ?? 0).toBe(0);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r151a_ally_seal_strike');
    expect(summary).toContain('敌反「汲印返盾」');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('propagates ally_all apply_status to bench p0 so enemy enemy_all on_hit detonate_status(shield) harvests BOTH p0 and p1 stacks matching step()', () => {
    const allyAllSealThenDoubleHit: SkillDef = {
      id: 'test_r151a_ally_seal_det_test',
      name: '全队印击',
      description: '全队获2层印后造成2段重击',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'ally_all', statusId: 'seal', stacks: 2 },
        { kind: 'damage', power: 14, hits: 2 },
      ],
    };
    const enemyAllHarvestShield: SkillDef = {
      id: 'test_r151a_enemy_harvest_all_seal',
      name: '全队引印盾',
      description: '受击时引爆敌方全队印层化盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'seal',
          powerPerStack: 5,
          consumeAll: true,
          bonusEffect: 'shield',
        },
      ],
    };
    const pack = withSkills([allyAllSealThenDoubleHit, enemyAllHarvestShield]);

    const p0Bench = makeUnit({
      uid: 'ally_p0_harvest',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 140,
      maxHp: 140,
      statuses: [],
    });
    const p1Active = makeUnit({
      uid: 'ally_p1_harvest',
      speciesId: 'seal_edict',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 20,
      def: 10,
      spd: 30,
      statuses: [],
      skillIds: [allyAllSealThenDoubleHit.id],
    });
    const foe = makeUnit({
      uid: 'foe_r151a_harvest',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 12,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAllHarvestShield.id],
    });

    const run = makeBattleRun({
      members: [p0Bench, p1Active],
      activeIndex: 1,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSkillHpDamage(
      after,
      p1Active.uid,
      foe.uid,
      allyAllSealThenDoubleHit.id,
    );
    // Hit #1 deals 20 -> enemy harvests p0(2*5=10) + p1(2*5=10) = 20 shield -> Hit #2 (20) is FULLY blocked!
    // Total hp damage = 20 (NOT 30 as it would be if only p1's 10 shield were harvested!)
    expect(actualDmg).toBe(20);
    expect(after.battle!.enemies[0]!.shield).toBe(0);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r151a_harvest_both_members');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('re-checks unaffordable enemy_all on_hit after mid-skill ally_all apply_status, respects weakness cap 5, and covers on_break ally_all + sparse hostile partyMembers', () => {
    // 1. Hit #1 (unaffordable) -> ally_all seal +2 -> Hit #2 (NOW affordable!)
    const hitSealHit: SkillDef = {
      id: 'test_r151a_hit_seal_hit',
      name: '击印再击',
      description: '先击再全队获印后再击',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 8, hits: 1 },
        { kind: 'apply_status', target: 'ally_all', statusId: 'seal', stacks: 2 },
        { kind: 'damage', power: 10, hits: 2 },
      ],
    };
    const enemyAllSealCostShield: SkillDef = {
      id: 'test_r151a_enemy_seal_cost_shield',
      name: '迟发汲印盾',
      description: '耗敌首要目标2层印获9护盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 9,
      cost: { type: 'stacks', from: 'target', statusId: 'seal', amount: 2 },
      effects: [{ kind: 'shield', power: 9 }],
    };
    // 2. Weakness cap 5 test: p0 starts with weakness=4, ally_all applies +3 weakness -> caps at 5, so cost=6 MUST NOT fire
    const allyAllWeakStrike: SkillDef = {
      id: 'test_r151a_ally_weak_strike',
      name: '共衰一击',
      description: '全队获3层虚弱后攻击',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'ally_all', statusId: 'weakness', stacks: 3 },
        { kind: 'damage', power: 10, hits: 1 },
      ],
    };
    const enemyNeed6Weak: SkillDef = {
      id: 'test_r151a_enemy_need_6_weak',
      name: '六虚反甲',
      description: '需6层虚弱才触发的受击被动',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 10,
      cost: { type: 'stacks', from: 'target', statusId: 'weakness', amount: 6 },
      effects: [{ kind: 'shield', power: 10 }],
    };
    // 3. on_break passive applying ally_all seal +2 before subsequent damage effect
    const stripThenHit2: SkillDef = {
      id: 'test_r151a_strip_then_hit2',
      name: '破盾双击',
      description: '先破盾再2段伤害',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'strip_shield' },
        { kind: 'damage', power: 10, hits: 2 },
      ],
    };
    const onBreakAllyAllSeal: SkillDef = {
      id: 'test_r151a_on_break_ally_seal',
      name: '破盾同印',
      description: '破盾时全队获2层印',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_break',
      target: 'ally_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'ally_all', statusId: 'seal', stacks: 2 }],
    };

    const pack = withSkills([
      hitSealHit,
      enemyAllSealCostShield,
      allyAllWeakStrike,
      enemyNeed6Weak,
      stripThenHit2,
      onBreakAllyAllSeal,
    ]);

    // Sub-case 1: Hit #1 -> ally_all seal -> Hit #2 triggers deferred unaffordable candidate
    const p0 = makeUnit({ uid: 'p0_mid', speciesId: 'echo_eave', row: 'back', hp: 140, maxHp: 140 });
    const p1 = makeUnit({
      uid: 'p1_mid',
      speciesId: 'seal_edict',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 20,
      def: 10,
      skillIds: [hitSealHit.id],
    });
    const foeMid = makeUnit({
      uid: 'foe_mid',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'seal',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAllSealCostShield.id],
    });
    const midRun = makeBattleRun({ members: [p0, p1], activeIndex: 1, enemies: [foeMid], content: pack });
    const afterMid = step(midRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualMidDmg = sumPlayerSkillHpDamage(afterMid, p1.uid, foeMid.uid, hitSealHit.id);
    const midSummary = projectRunStateToViewModel(midRun, { content: pack }).battle!.activeSkills![0]!
      .impactPreview!.effectSummary;
    expect(midSummary).toContain('敌反「迟发汲印盾」');
    expect(parseSinglePreviewDamage(midSummary)).toBe(actualMidDmg);

    // Sub-case 2: weakness cap 5 prevents cost=6 from firing
    const p0Weak = makeUnit({
      uid: 'p0_weak',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 140,
      maxHp: 140,
      weakness: 4,
    });
    const p1Weak = makeUnit({
      uid: 'p1_weak',
      speciesId: 'seal_edict',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 20,
      def: 10,
      skillIds: [allyAllWeakStrike.id],
    });
    const foeWeak = makeUnit({
      uid: 'foe_weak6',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'seal',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyNeed6Weak.id],
    });
    const weakRun = makeBattleRun({
      members: [p0Weak, p1Weak],
      activeIndex: 1,
      enemies: [foeWeak],
      content: pack,
    });
    const afterWeak = step(weakRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterWeak.battle!.enemies[0]!.shield).toBe(0);
    const weakSummary = projectRunStateToViewModel(weakRun, { content: pack }).battle!.activeSkills![0]!
      .impactPreview!.effectSummary;
    expect(weakSummary).not.toContain('六虚反甲');

    // Sub-case 3: on_break passive applies ally_all seal before subsequent damage hits
    const p1Break = makeUnit({
      uid: 'p1_brk',
      speciesId: 'seal_edict',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 20,
      def: 10,
      skillIds: [stripThenHit2.id, onBreakAllyAllSeal.id],
    });
    const foeShielded = makeUnit({
      uid: 'foe_shd',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'seal',
      hp: 100,
      maxHp: 100,
      shield: 5,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAllSealCostShield.id],
    });
    const brkRun = makeBattleRun({
      members: [p0, p1Break],
      activeIndex: 1,
      enemies: [foeShielded],
      content: pack,
    });
    const afterBrk = step(brkRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualBrkDmg = sumPlayerSkillHpDamage(afterBrk, p1Break.uid, foeShielded.uid, stripThenHit2.id);
    const brkSummary = projectRunStateToViewModel(brkRun, { content: pack }).battle!.activeSkills![0]!
      .impactPreview!.effectSummary;
    expect(brkSummary).toContain('敌反「迟发汲印盾」');
    expect(parseSinglePreviewDamage(brkSummary)).toBe(actualBrkDmg);

    // Sub-case 4: dead bench member p0 -> ally_all skips dead p0 so firstLiving is p1
    // and p1's +2 seal triggers enemy_all on_hit identically to step()
    const deadP0 = makeUnit({
      uid: 'p0_dead_sparse',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 0,
      maxHp: 140,
      statuses: [],
    });
    const deadP0Run: RunState = {
      ...midRun,
      party: {
        ...midRun.party,
        activeIndex: 1,
        members: [deadP0, p1],
      },
    };
    const afterDeadP0 = step(deadP0Run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDeadP0Dmg = sumPlayerSkillHpDamage(afterDeadP0, p1.uid, foeMid.uid, hitSealHit.id);
    const deadP0Summary = projectRunStateToViewModel(deadP0Run, { content: pack })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    // p0 is dead -> firstLiving is p1 -> p1 received +2 seal -> enemy on_hit fires identically to step()
    expect(deadP0Summary).toContain('敌反「迟发汲印盾」');
    expect(parseSinglePreviewDamage(deadP0Summary)).toBe(actualDeadP0Dmg);
  });
});

describe('[R151-1][P1] Part B — consumeForcedOnEnterDetonate low-hp enemy kill parity with real step()', () => {
  const detCorrodeToWeak: SkillDef = {
    id: 'test_r151b_det_corrode_weak',
    name: '蚀裂致虚',
    description: '引爆目标蚀层造成伤害并附虚弱',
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
    id: 'test_r151b_det_weak_shield',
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
  const singleSkillDetChain: SkillDef = {
    id: 'test_r151b_single_chain',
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
  const weakCostPassive: SkillDef = {
    id: 'test_r151b_weak_cost_passive',
    name: '乘虚追击',
    description: '消耗目标1层虚弱获盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'shield',
    power: 12,
    cost: { type: 'stacks', from: 'target', statusId: 'weakness', amount: 1 },
    effects: [{ kind: 'shield', power: 12 }],
  };
  const plainShieldPassive: SkillDef = {
    id: 'test_r151b_plain_shield',
    name: '余势固盾',
    description: '无消耗获盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'self',
    effect: 'shield',
    power: 10,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 10 }],
  };
  const detSelfToWeak: SkillDef = {
    id: 'test_r151b_det_self_weak',
    name: '燃烬致虚',
    description: '引爆自身烬层造成伤害并附虚弱',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'damage',
    power: 0,
    cost: { type: 'none', amount: 0 },
    effects: [
      {
        kind: 'detonate_status',
        from: 'self',
        statusId: 'ember',
        powerPerStack: 10,
        bonusEffect: 'weakness',
        consumeAll: true,
      },
    ],
  };
  const detAoeCorrodeToWeak: SkillDef = {
    id: 'test_r151b_det_aoe_corrode_weak',
    name: '群蚀致虚',
    description: '引爆全体敌方蚀层造成群伤并附虚弱',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_enter',
    target: 'enemy_all',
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

  const pack = withSkills([
    detCorrodeToWeak,
    detWeakToShield,
    singleSkillDetChain,
    weakCostPassive,
    plainShieldPassive,
    detSelfToWeak,
    detAoeCorrodeToWeak,
  ]);

  function makeOnEnterRun(opts: {
    readonly benchSkills: readonly string[];
    readonly benchStatuses?: CreatureInstance['statuses'];
    readonly enemies: readonly CreatureInstance[];
    readonly isBoss?: boolean;
    readonly bossState?: NonNullable<RunState['battle']>['bossState'];
  }): RunState {
    const active = makeUnit({
      uid: 'ally_fainted_front',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 120,
      maxHp: 120,
      spd: 30,
    });
    const bench = makeUnit({
      uid: 'ally_enter_bench',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 15,
      statuses: opts.benchStatuses ?? [],
      skillIds: [...opts.benchSkills],
    });
    return makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: opts.enemies,
      content: pack,
      isBoss: opts.isBoss,
      bossState: opts.bossState,
    });
  }

  it('does NOT write weakness to a killed hp=1 enemy and omits subsequent weakness-dependent & remaining on_enter passives in forced & voluntary switch (multi-skill & single-skill)', () => {
    const lowHpEnemy = makeUnit({
      uid: 'foe_low_1',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 1,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 1,
      weakness: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });

    // 1. Multi-skill chain [detCorrodeToWeak, detWeakToShield] against sole hp=1 enemy
    const volMulti = makeOnEnterRun({
      benchSkills: [detCorrodeToWeak.id, detWeakToShield.id],
      enemies: [lowHpEnemy],
    });
    const forcedMulti = makeForcedSwitchRun(volMulti);
    const afterForcedMulti = step(forcedMulti, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterForcedMulti.lastEvents.some((ev) => ev.type === 'unit_fainted')).toBe(true);
    expect(afterForcedMulti.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
    expect(afterForcedMulti.party.members[1]!.shield).toBe(0);

    for (const [label, st] of [
      ['voluntary-multi-kill', volMulti],
      ['forced-multi-kill', forcedMulti],
    ] as const) {
      const tip =
        projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(tip, label);
      expect(tip, `${label} must advertise lethal 蚀裂致虚 without false 虚弱`).toContain(
        '入场「蚀裂致虚」(入场伤)',
      );
      expect(tip, `${label} must NOT advertise false 虚弱 on dead enemy`).not.toContain('虚弱');
      expect(tip, `${label} must NOT advertise 噬虚凝盾 after enemy died`).not.toContain(
        '噬虚凝盾',
      );
    }

    // 2. Single-skill chain [detonate(corrode->weakness), detonate(weakness->shield)] against sole hp=1 enemy
    const volSingle = makeOnEnterRun({
      benchSkills: [singleSkillDetChain.id],
      enemies: [lowHpEnemy],
    });
    const forcedSingle = makeForcedSwitchRun(volSingle);
    const afterForcedSingle = step(forcedSingle, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterForcedSingle.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
    expect(afterForcedSingle.party.members[1]!.shield).toBe(0);

    for (const [label, st] of [
      ['voluntary-single-kill', volSingle],
      ['forced-single-kill', forcedSingle],
    ] as const) {
      const tip =
        projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(tip, label);
      expect(tip, `${label} must show only 入场伤`).toContain('入场「连环引虚」(入场伤)');
      expect(tip, `${label} must NOT advertise false 获盾`).not.toContain('获盾');
      expect(tip, `${label} must NOT advertise false 虚弱`).not.toContain('虚弱');
    }

    // 3. Multi-skill chain [detCorrodeToWeak, plainShieldPassive] against sole hp=1 enemy:
    //    real step() stops triggerUnitPassives because zero living enemies remain!
    const volStop = makeOnEnterRun({
      benchSkills: [detCorrodeToWeak.id, plainShieldPassive.id],
      enemies: [lowHpEnemy],
    });
    const forcedStop = makeForcedSwitchRun(volStop);
    const afterForcedStop = step(forcedStop, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterForcedStop.party.members[1]!.shield).toBe(0);
    for (const [label, st] of [
      ['voluntary-stop-no-enemies', volStop],
      ['forced-stop-no-enemies', forcedStop],
    ] as const) {
      const tip =
        projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      expect(tip, `${label} must NOT advertise 余势固盾 when sole enemy died`).not.toContain(
        '余势固盾',
      );
    }

    // 4. from='self' detonate killing sole hp=1 enemy must also suppress weakness & subsequent passive
    const volSelf = makeOnEnterRun({
      benchSkills: [detSelfToWeak.id, weakCostPassive.id],
      benchStatuses: [{ id: 'ember', stacks: 2, duration: -1 }],
      enemies: [{ ...lowHpEnemy, statuses: [] }],
    });
    const forcedSelf = makeForcedSwitchRun(volSelf);
    const afterForcedSelf = step(forcedSelf, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterForcedSelf.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
    expect(afterForcedSelf.party.members[1]!.shield).toBe(0);
    for (const [label, st] of [
      ['voluntary-self-kill', volSelf],
      ['forced-self-kill', forcedSelf],
    ] as const) {
      const tip =
        projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      expect(tip).toContain('入场「燃烬致虚」(入场伤)');
      expect(tip).not.toContain('虚弱');
      expect(tip).not.toContain('乘虚追击');
    }
  });

  it('retargets to surviving 2nd enemy (skipping dead enemy0) and preserves weakness on partial enemy_all kills', () => {
    const foe0Low = makeUnit({
      uid: 'foe_2e_0',
      speciesId: 'corrode_salt',
      element: 'earth',
      row: 'front',
      hp: 1,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 1,
      weakness: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const foe1Alive = makeUnit({
      uid: 'foe_2e_1',
      speciesId: 'corrode_salt',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 1,
      weakness: 0,
      statuses: [],
    });

    // 1. foe0 dies (no weakness), foe1 has 0 weakness -> weakCostPassive MUST NOT fire, plainShieldPassive MUST fire
    const runWeakCost = makeForcedSwitchRun(
      makeOnEnterRun({
        benchSkills: [detCorrodeToWeak.id, weakCostPassive.id, plainShieldPassive.id],
        enemies: [foe0Low, foe1Alive],
      }),
    );
    const afterWeakCost = step(runWeakCost, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterWeakCost.battle!.enemies.find((e) => e.uid === foe0Low.uid)!.hp).toBe(0);
    expect(afterWeakCost.party.members[1]!.shield).toBe(10); // only plainShieldPassive (10), NOT weakCostPassive (+12)
    const tipWeakCost =
      projectRunStateToViewModel(runWeakCost, { content: pack }).party[1]?.switchForecast
        ?.tooltip ?? '';
    expect(tipWeakCost).toContain('入场「蚀裂致虚」(入场伤)');
    expect(tipWeakCost).not.toContain('乘虚追击');
    expect(tipWeakCost).toContain('入场「余势固盾」(获盾)');

    // 2. enemy_all partial kill: foe0 (hp=1, corrode=2) dies, foe1 (hp=100, corrode=2) survives & receives weakness -> detWeakToShield fires on foe1!
    const foe1Stacked = { ...foe1Alive, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] };
    const runAoePartial = makeForcedSwitchRun(
      makeOnEnterRun({
        benchSkills: [detAoeCorrodeToWeak.id, detWeakToShield.id],
        enemies: [foe0Low, foe1Stacked],
      }),
    );
    const afterAoePartial = step(runAoePartial, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterAoePartial.battle!.enemies.find((e) => e.uid === foe0Low.uid)!.hp).toBe(0);
    expect(afterAoePartial.battle!.enemies.find((e) => e.uid === foe1Alive.uid)!.hp).toBeGreaterThan(0);
    expect(afterAoePartial.party.members[1]!.shield).toBeGreaterThanOrEqual(20);
    const tipAoePartial =
      projectRunStateToViewModel(runAoePartial, { content: pack }).party[1]?.switchForecast
        ?.tooltip ?? '';
    expect(tipAoePartial).toContain('入场「群蚀致虚」(群伤/虚弱)');
    expect(tipAoePartial).toContain('入场「噬虚凝盾」(获盾)');
  });

  it('respects enemy shield absorption and boss phase hp floor (Phase 1 survives vs Phase 2 dies) in forced switch', () => {
    // 1. High shield saves hp=1 enemy -> weakness IS applied -> detWeakToShield DOES fire!
    const shieldedEnemy = makeUnit({
      uid: 'foe_shield_save',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 1,
      maxHp: 100,
      shield: 60,
      def: 10,
      spd: 1,
      weakness: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const runShield = makeForcedSwitchRun(
      makeOnEnterRun({
        benchSkills: [detCorrodeToWeak.id, detWeakToShield.id],
        enemies: [shieldedEnemy],
      }),
    );
    const afterShield = step(runShield, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterShield.battle!.enemies[0]!.hp).toBe(1);
    expect(afterShield.party.members[1]!.shield).toBeGreaterThanOrEqual(20);
    const tipShield =
      projectRunStateToViewModel(runShield, { content: pack }).party[1]?.switchForecast?.tooltip ??
      '';
    expect(tipShield).toContain('入场「蚀裂致虚」(入场伤/虚弱)');
    expect(tipShield).toContain('入场「噬虚凝盾」(获盾)');

    // 2. Boss Phase 1 (charge=null -> takes forced-switch fast path!) at hp=51, maxHp=100, threshold=5000 (floor=50):
    //    detonate clamps boss at hp=50 (SURVIVES!) -> weakness applied -> detWeakToShield FIRES!
    const bossUnitP1 = makeUnit({
      uid: 'boss_r151b',
      speciesId: 'boss_abyss_warden',
      element: 'earth',
      hp: 51,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 1,
      weakness: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const runBossP1 = makeForcedSwitchRun(
      makeOnEnterRun({
        benchSkills: [detCorrodeToWeak.id, detWeakToShield.id],
        enemies: [bossUnitP1],
        isBoss: true,
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: bossUnitP1.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      }),
    );
    const afterBossP1 = step(runBossP1, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterBossP1.party.members[1]!.shield).toBeGreaterThanOrEqual(20);
    const tipBossP1 =
      projectRunStateToViewModel(runBossP1, { content: pack }).party[1]?.switchForecast?.tooltip ??
      '';
    expect(tipBossP1).toContain('入场「蚀裂致虚」(入场伤/虚弱)');
    expect(tipBossP1).toContain('入场「噬虚凝盾」(获盾)');

    // 3. Boss Phase 2 FINAL phase (charge=null, phase=2, maxPhases=2 -> floor=0) at hp=1:
    //    detonate KILLS boss -> NO weakness -> detWeakToShield MUST NOT fire!
    const bossUnitP2 = { ...bossUnitP1, hp: 1 };
    const runBossP2 = makeForcedSwitchRun(
      makeOnEnterRun({
        benchSkills: [detCorrodeToWeak.id, detWeakToShield.id],
        enemies: [bossUnitP2],
        isBoss: true,
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: bossUnitP2.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      }),
    );
    const afterBossP2 = step(runBossP2, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterBossP2.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
    expect(afterBossP2.party.members[1]!.shield).toBe(0);
    const tipBossP2 =
      projectRunStateToViewModel(runBossP2, { content: pack }).party[1]?.switchForecast?.tooltip ??
      '';
    expect(tipBossP2).toContain('入场「蚀裂致虚」(入场伤)');
    expect(tipBossP2).not.toContain('虚弱');
    expect(tipBossP2).not.toContain('噬虚凝盾');
  });
});

describe('[R151-3][P1] — drawExploreRoamerScoutPill null / malformed / throwing / revoked-Proxy hardening', () => {
  const validScout: NearbyRoamerScoutView = {
    encounterId: 'enc_r151_scout',
    speciesId: 'ember_candle',
    pos: { x: 10, y: 7 },
    distance: 2,
    tier: 'common',
    isBoss: false,
    isChasing: true,
    discovered: true,
    displayName: '烛影',
    element: 'fire',
    elementLabel: '火行',
    matchup: 'disadvantage',
    matchupTag: '遭克',
    counterSlotNumber: 1,
    tone: 'danger',
    label: '烛影 · 火行 · 遭克 · 按[1]换克制',
  };
  const validPlayerPos: Point = { x: 8, y: 7 };

  it('fails closed cleanly (no throw, no draw, returns null) on null, undefined, primitive, missing pos, and non-finite inputs', () => {
    let drawCalls = 0;
    const ctx = createSpyCanvasCtx({ onDraw: () => { drawCalls += 1; } });

    const invalidCalls: ReadonlyArray<() => RoamerScoutPillRectCacheEntry | null> = [
      () =>
        drawExploreRoamerScoutPill(
          null as unknown as CanvasRenderingContext2D,
          validScout,
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          null as unknown as NearbyRoamerScoutView,
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          undefined as unknown as NearbyRoamerScoutView,
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          'bad' as unknown as NearbyRoamerScoutView,
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          { ...validScout, pos: undefined as unknown as Point },
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          { ...validScout, pos: { x: Number.NaN, y: 7 } },
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          validScout,
          200,
          null as unknown as Point,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          validScout,
          200,
          { x: 8, y: Number.POSITIVE_INFINITY },
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          validScout,
          Number.NaN,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          validScout,
          200,
          validPlayerPos,
          735,
          353,
          0,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          validScout,
          200,
          validPlayerPos,
          735,
          353,
          52,
          10,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
      () =>
        drawExploreRoamerScoutPill(
          ctx,
          { ...validScout, label: 42 as unknown as string },
          200,
          validPlayerPos,
          735,
          353,
          52,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          false,
          false,
          false,
          null,
        ),
    ];

    for (const invoke of invalidCalls) {
      let result: RoamerScoutPillRectCacheEntry | null | undefined;
      expect(() => {
        result = invoke();
      }).not.toThrow();
      expect(result).toBeNull();
    }
    expect(drawCalls).toBe(0);
  });

  it('survives revoked Proxies, throwing getters, and frozen cachedRect, then draws normally on recovery', () => {
    let drawCalls = 0;
    const ctx = createSpyCanvasCtx({ onDraw: () => { drawCalls += 1; } });

    const revokedCtx = Proxy.revocable(ctx, {});
    revokedCtx.revoke();
    const revokedScout = Proxy.revocable(validScout, {});
    revokedScout.revoke();
    const revokedScoutPos = Proxy.revocable({ x: 10, y: 7 }, {});
    revokedScoutPos.revoke();
    const revokedPlayerPos = Proxy.revocable(validPlayerPos, {});
    revokedPlayerPos.revoke();
    const revokedAvoidRects = Proxy.revocable<readonly StageBoxRect[]>([{ x: 554, y: 281, width: 75, height: 22 }], {});
    revokedAvoidRects.revoke();
    const revokedCached = Proxy.revocable<RoamerScoutPillRectCacheEntry>(
      {
        roamerX: 10,
        roamerY: 7,
        playerX: 8,
        playerY: 7,
        roamerCenterX: 735,
        roamerCenterY: 353,
        tileSize: 52,
        hasStatusPill: true,
        pillWidth: 236,
        pillHeight: 24,
        viewportWidth: VIEWPORT.width,
        viewportHeight: VIEWPORT.height,
        hasTopBanner: false,
        hasRelicToast: false,
        hasBottomPromptPill: false,
        avoidCount: 0,
        avoidCoords: [],
        rect: { x: 600, y: 290, width: 236, height: 24 },
      },
      {},
    );
    revokedCached.revoke();

    // 1. Revoked ctx / scout / scout.pos / playerPos fail closed cleanly
    expect(
      drawExploreRoamerScoutPill(
        revokedCtx.proxy,
        validScout,
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();
    expect(
      drawExploreRoamerScoutPill(
        ctx,
        revokedScout.proxy,
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();
    expect(
      drawExploreRoamerScoutPill(
        ctx,
        { ...validScout, pos: revokedScoutPos.proxy },
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();
    expect(
      drawExploreRoamerScoutPill(
        ctx,
        validScout,
        200,
        revokedPlayerPos.proxy,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();

    // 2. Throwing getters on scout / playerPos / ctx.fill fail closed cleanly
    const throwingPosScout = { ...validScout };
    Object.defineProperty(throwingPosScout, 'pos', {
      enumerable: true,
      get: () => {
        throw new Error('boom-scout-pos');
      },
    });
    expect(
      drawExploreRoamerScoutPill(
        ctx,
        throwingPosScout,
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();

    // Throwing getter on ctx.fill property access during input validation fails closed cleanly
    const throwingFillGetterCtx = Object.create(ctx) as CanvasRenderingContext2D;
    Object.defineProperty(throwingFillGetterCtx, 'fill', {
      enumerable: true,
      get: () => {
        throw new Error('boom-ctx-fill-getter');
      },
    });
    expect(
      drawExploreRoamerScoutPill(
        throwingFillGetterCtx,
        validScout,
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toBeNull();
    expect(drawCalls).toBe(0);

    // Mid-draw ctx.fill() failure propagates cleanly (preserving [83b670dd P2-1b] save/restore unwinding)
    // without leaving scratchDrawScoutInUse or scratch buffers corrupted for subsequent recovery draws
    const throwingFillCtx = createSpyCanvasCtx({ throwOnFill: true });
    expect(() =>
      drawExploreRoamerScoutPill(
        throwingFillCtx,
        validScout,
        200,
        validPlayerPos,
        735,
        353,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
        false,
        false,
        null,
      ),
    ).toThrow('hostile-ctx-fill');
    expect(drawCalls).toBe(0);

    // 3. Revoked cachedRect / revoked avoidRects / frozen cachedRect with valid scout still render cleanly
    const fromRevokedCache = drawExploreRoamerScoutPill(
      ctx,
      validScout,
      200,
      validPlayerPos,
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      revokedCached.proxy,
      revokedAvoidRects.proxy,
    );
    expect(fromRevokedCache).not.toBeNull();
    expect(drawCalls).toBeGreaterThan(0);

    const frozenCache = Object.freeze({
      ...fromRevokedCache!,
      avoidCoords: Object.freeze([...fromRevokedCache!.avoidCoords]) as number[],
    });
    const afterFrozenMiss = drawExploreRoamerScoutPill(
      ctx,
      validScout,
      210,
      validPlayerPos,
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      frozenCache as RoamerScoutPillRectCacheEntry,
    );
    expect(afterFrozenMiss).not.toBeNull();
    expect(afterFrozenMiss!.pillWidth).toBe(246);
  });
});

describe('Round-2 Audit [F1]-[F7] closure (4d0e8a3b R1 findings)', () => {
  it('[F1] voluntary switch suppresses dead-target enemy status tags (real CONTENT_PACK echo_toll & custom detonate+apply_status)', () => {
    // 1A: Real CONTENT_PACK echo_toll (`石磬沉响`: damage x2 then apply_status(enemy_all, echo, 1))
    const activeLead = makeUnit({
      uid: 'ally_f1_lead',
      speciesId: 'corrode_moss',
      element: 'wood',
      hp: 150,
      maxHp: 150,
      spd: 20,
      skillIds: ['basic_strike'],
    });
    const benchEchoToll = makeUnit({
      uid: 'ally_f1_toll',
      speciesId: 'echo_knell',
      element: 'metal',
      row: 'back',
      hp: 150,
      maxHp: 150,
      atk: 30,
      spd: 20,
      skillIds: ['echo_toll', 'basic_strike'],
    });
    const foe1Hp = makeUnit({
      uid: 'foe_f1_1hp',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 1,
      maxHp: 100,
      def: 10,
      spd: 5,
      shield: 0,
      skillIds: ['basic_strike'],
    });
    const runToll = makeBattleRun({
      members: [activeLead, benchEchoToll],
      activeIndex: 0,
      enemies: [foe1Hp],
      content: CONTENT_PACK,
    });
    const afterToll = step(runToll, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterToll.lastEvents.filter((e) => e.type === 'status_applied').length).toBe(0);
    const vmToll = projectRunStateToViewModel(runToll, { content: CONTENT_PACK });
    const tollTooltip = vmToll.party[1]!.switchForecast!.tooltip;
    expect(tollTooltip).toContain('入场「石磬沉响」(群伤)');
    expect(tollTooltip).not.toContain('+1鸣');
    assertCleanPlayerCopy(tollTooltip, 'F1-echo_toll');

    // 1B: Custom detonate_status(target, corrode, 10) + apply_status(target, weakness, 2) on sole hp=1 enemy
    const detAndWeak: SkillDef = {
      id: 'test_r151_f1_det_weak',
      name: '蚀爆补虚',
      description: '入场引爆腐蚀并补挂虚弱',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'corrode',
          consumeAll: true,
          powerPerStack: 10,
        },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
      ],
    };
    const pack1B = withSkills([detAndWeak]);
    const benchDet = makeUnit({
      uid: 'ally_f1b_det',
      speciesId: 'corrode_moss',
      element: 'water',
      row: 'back',
      hp: 150,
      maxHp: 150,
      atk: 25,
      skillIds: [detAndWeak.id, 'basic_strike'],
    });
    const foeCorrode = makeUnit({
      uid: 'foe_f1b_corrode',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 1,
      maxHp: 100,
      def: 10,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      skillIds: ['basic_strike'],
    });
    const run1B = makeBattleRun({
      members: [activeLead, benchDet],
      activeIndex: 0,
      enemies: [foeCorrode],
      content: pack1B,
    });
    const after1B = step(run1B, { type: 'switch_active', memberIndex: 1 }, pack1B);
    expect(after1B.lastEvents.filter((e) => e.type === 'weakness_applied').length).toBe(0);
    const vm1B = projectRunStateToViewModel(run1B, { content: pack1B });
    const tip1B = vm1B.party[1]!.switchForecast!.tooltip;
    expect(tip1B).toContain('入场「蚀爆补虚」(入场伤)');
    expect(tip1B).not.toContain('+2虚弱');
  });

  it('[F2] forced-switch sole/last on_enter skill deducts self stacks & hp_pct costs and applies heal before detonate lethality & weakness', () => {
    const deadLead = makeUnit({
      uid: 'ally_f2_dead',
      speciesId: 'echo_eave',
      hp: 0,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });

    // 2A: Self weakness stack cost (hasMoreSkills = false)
    const shedWeakDet: SkillDef = {
      id: 'test_r151_f2_shed_weak',
      name: '卸虚蚀爆',
      description: '耗自身2层虚弱引爆腐蚀并致虚',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'stacks', from: 'self', statusId: 'weakness', amount: 2 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'corrode',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'weakness',
        },
      ],
    };
    const pack2A = withSkills([shedWeakDet]);
    const bench2A = makeUnit({
      uid: 'ally_f2a_bench',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 120,
      maxHp: 120,
      atk: 20,
      weakness: 2,
      skillIds: [shedWeakDet.id],
    });
    const foe2A = makeUnit({
      uid: 'foe_f2a',
      speciesId: 'corrode_salt',
      element: 'water',
      hp: 25,
      maxHp: 100,
      def: 10,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      skillIds: ['basic_strike'],
    });
    const run2A = makeBattleRun({
      members: [deadLead, bench2A],
      activeIndex: 0,
      enemies: [foe2A],
      content: pack2A,
    });
    const after2A = step(run2A, { type: 'switch_active', memberIndex: 1 }, pack2A);
    expect(after2A.lastEvents.some((e) => e.type === 'unit_fainted' && e.uid === foe2A.uid)).toBe(
      true,
    );
    expect(after2A.lastEvents.some((e) => e.type === 'weakness_applied')).toBe(false);
    const tip2A = projectRunStateToViewModel(run2A, { content: pack2A }).party[1]!.switchForecast!
      .tooltip;
    expect(tip2A).toContain('入场「卸虚蚀爆」(入场伤)');
    expect(tip2A).not.toContain('入场伤/虚弱');

    // 2B: hp_pct cost with ember clan (hasMoreSkills = false)
    const emberHpCostDet: SkillDef = {
      id: 'test_r151_f2_ember_hpcost',
      name: '焚血蚀爆',
      description: '耗半血以残烬引爆腐蚀致虚',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'hp_pct', amount: 5000 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'corrode',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'weakness',
        },
      ],
    };
    const pack2B = withSkills([emberHpCostDet]);
    const bench2B = makeUnit({
      uid: 'ally_f2b_bench',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'back',
      hp: 120,
      maxHp: 120,
      atk: 20,
      skillIds: [emberHpCostDet.id],
    });
    const foe2B = makeUnit({
      uid: 'foe_f2b',
      speciesId: 'corrode_salt',
      element: 'fire',
      hp: 29,
      maxHp: 100,
      def: 10,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      skillIds: ['basic_strike'],
    });
    const run2B = makeBattleRun({
      members: [deadLead, bench2B],
      activeIndex: 0,
      enemies: [foe2B],
      content: pack2B,
    });
    const after2B = step(run2B, { type: 'switch_active', memberIndex: 1 }, pack2B);
    expect(after2B.lastEvents.some((e) => e.type === 'unit_fainted' && e.uid === foe2B.uid)).toBe(
      true,
    );
    expect(after2B.lastEvents.some((e) => e.type === 'weakness_applied')).toBe(false);
    const tip2B = projectRunStateToViewModel(run2B, { content: pack2B }).party[1]!.switchForecast!
      .tooltip;
    expect(tip2B).toContain('入场「焚血蚀爆」(入场伤)');
    expect(tip2B).not.toContain('入场伤/虚弱');

    // 2C: heal before detonate_status with ember clan (hasMoreSkills = false)
    const healThenDet: SkillDef = {
      id: 'test_r151_f2_heal_det',
      name: '愈烬蚀爆',
      description: '先回血再引爆腐蚀致虚',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'heal', power: 60 },
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'corrode',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'weakness',
        },
      ],
    };
    const pack2C = withSkills([healThenDet]);
    const bench2C = makeUnit({
      uid: 'ally_f2c_bench',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'back',
      hp: 60,
      maxHp: 120,
      atk: 20,
      skillIds: [healThenDet.id],
    });
    const foe2C = makeUnit({
      uid: 'foe_f2c',
      speciesId: 'corrode_salt',
      element: 'fire',
      hp: 28,
      maxHp: 100,
      def: 10,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      skillIds: ['basic_strike'],
    });
    const run2C = makeBattleRun({
      members: [deadLead, bench2C],
      activeIndex: 0,
      enemies: [foe2C],
      content: pack2C,
    });
    const after2C = step(run2C, { type: 'switch_active', memberIndex: 1 }, pack2C);
    expect(after2C.lastEvents.some((e) => e.type === 'unit_fainted' && e.uid === foe2C.uid)).toBe(
      false,
    );
    expect(after2C.lastEvents.some((e) => e.type === 'weakness_applied')).toBe(true);
    const tip2C = projectRunStateToViewModel(run2C, { content: pack2C }).party[1]!.switchForecast!
      .tooltip;
    expect(tip2C).toContain('入场「愈烬蚀爆」(入场伤/回血/虚弱)');
  });

  it('[F3] forced-switch on_enter shield break applies breakWeaknessEnemyStacks from real relic_shatter_net', () => {
    const deadLead = makeUnit({
      uid: 'ally_f3_dead',
      speciesId: 'echo_eave',
      hp: 0,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const breakWave: SkillDef = {
      id: 'test_r151_f3_break_wave',
      name: '破甲浪',
      description: '入场剥盾',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield' }],
    };
    const eatWeakShield: SkillDef = {
      id: 'test_r151_f3_eat_weak',
      name: '噬虚盾',
      description: '入场引爆目标虚弱凝盾',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'shield',
      power: 15,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'weakness',
          consumeAll: true,
          powerPerStack: 15,
          bonusEffect: 'shield',
        },
      ],
    };
    const pack = withSkills([breakWave, eatWeakShield]);
    const bench = makeUnit({
      uid: 'ally_f3_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 150,
      maxHp: 150,
      skillIds: [breakWave.id, eatWeakShield.id],
    });
    const foe = makeUnit({
      uid: 'foe_f3_shielded',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      shield: 10,
      weakness: 0,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const baseRun = makeBattleRun({
      members: [deadLead, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });
    const run: RunState = {
      ...baseRun,
      relics: [
        {
          id: 'relic_shatter_net',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    const after = step(run, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(after.party.members[1]!.shield).toBeGreaterThanOrEqual(30);
    const tip = projectRunStateToViewModel(run, { content: pack }).party[1]!.switchForecast!
      .tooltip;
    expect(tip).toContain('入场「破甲浪」(破盾)');
    expect(tip).toContain('入场「噬虚盾」(获盾)');
  });

  it('[F4] readSafeUnitStatusStacksBounded preserves pending_echo > 99 (up to 1,000,000) matching step()', () => {
    const echoHarvest: SkillDef = {
      id: 'test_r151_f4_echo_harvest',
      name: '汲余凝盾',
      description: '受击时引爆敌全阵余响凝盾',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'pending_echo',
          consumeAll: true,
          powerPerStack: 1,
          bonusEffect: 'shield',
        },
      ],
    };
    const twoHitBig: SkillDef = {
      id: 'test_r151_f4_two_hit',
      name: '双连重击',
      description: '两段重击',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 20, hits: 2 }],
    };
    const pack = withSkills([echoHarvest, twoHitBig]);
    const benchP0 = makeUnit({
      uid: 'ally_f4_p0',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'pending_echo', stacks: 150, duration: 3 }],
    });
    const activeP1 = makeUnit({
      uid: 'ally_f4_p1',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 200,
      spd: 30,
      skillIds: [twoHitBig.id],
    });
    const foe = makeUnit({
      uid: 'foe_f4',
      speciesId: 'seal_stele',
      element: 'water',
      hp: 500,
      maxHp: 500,
      def: 10,
      spd: 5,
      skillIds: [echoHarvest.id, 'basic_strike'],
    });
    const run = makeBattleRun({
      members: [benchP0, activeP1],
      activeIndex: 1,
      enemies: [foe],
      content: pack,
    });
    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSkillHpDamage(after, activeP1.uid, foe.uid, twoHitBig.id);
    const vm = projectRunStateToViewModel(run, { content: pack });
    const previewDmg = parseSinglePreviewDamage(
      vm.battle!.activeSkills![0]!.impactPreview!.effectSummary,
    );
    expect(previewDmg).toBe(actualDmg);
  });

  it('[F5] forced-switch formatBenchOnEnterPassiveSummary bounds 10M sparse benchUnit.skillIds, def.effects, and triggeredOnceKeys', () => {
    const deadLead = makeUnit({
      uid: 'ally_f5_dead',
      speciesId: 'echo_eave',
      hp: 0,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const sparseSkills = new Array<string>(10_000_000);
    sparseSkills[0] = 'echo_toll';
    const sparseOnce = new Array<string>(10_000_000);
    sparseOnce[0] = 'once_key_0';

    let skillCapReads = 0;
    const skillProxy = new Proxy(sparseSkills, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 64) {
          skillCapReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 64) {
          skillCapReads += 1;
        }
        return Reflect.has(target, prop);
      },
    });
    let onceCapReads = 0;
    const onceProxy = new Proxy(sparseOnce, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 256) {
          onceCapReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 256) {
          onceCapReads += 1;
        }
        return Reflect.has(target, prop);
      },
    });

    const bench = makeUnit({
      uid: 'ally_f5_sparse',
      speciesId: 'echo_knell',
      row: 'back',
      hp: 150,
      maxHp: 150,
      skillIds: skillProxy,
    });
    const foe = makeUnit({
      uid: 'foe_f5',
      speciesId: 'corrode_salt',
      hp: 120,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const baseRun = makeBattleRun({
      members: [deadLead, bench],
      activeIndex: 0,
      enemies: [foe],
      content: CONTENT_PACK,
    });
    const run: RunState = {
      ...baseRun,
      relics: [
        {
          id: 'relic_shatter_net',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      battle: {
        ...baseRun.battle!,
        triggeredOnceKeys: onceProxy,
      },
    };
    const t0 = performance.now();
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    expect(performance.now() - t0).toBeLessThan(80);
    expect(skillCapReads).toBe(0);
    expect(onceCapReads).toBe(0);
    expect(vm.party[1]!.switchForecast!.tooltip).toContain('石磬沉响');
  });

  it('[F6] drawExploreRoamerScoutPill snapshots cachedRect.rect.{x,y,width,height} strictly once (no TOCTOU NaN draw)', () => {
    const drawnXCoords: number[] = [];
    const noop = (): void => {};
    const spyCtx = {
      font: '12px monospace',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: (x: number) => {
        drawnXCoords.push(x);
      },
      lineTo: noop,
      quadraticCurveTo: noop,
      arcTo: noop,
      rect: noop,
      fillRect: (x: number) => {
        drawnXCoords.push(x);
      },
      strokeRect: noop,
      clearRect: noop,
      arc: noop,
      ellipse: noop,
      fill: noop,
      stroke: noop,
      strokeText: noop,
      fillText: noop,
      measureText: (t: string) => ({ width: t.length * 7 }),
    } as unknown as CanvasRenderingContext2D;

    let xReads = 0;
    const toctouRect = {
      y: 250,
      width: 236,
      height: 24,
      get x(): number {
        xReads += 1;
        return xReads >= 2 ? Number.NaN : 600;
      },
    } as StageBoxRect;

    const validScout: NearbyRoamerScoutView = {
      encounterId: 'enc_f6',
      speciesId: 'ember_candle',
      pos: { x: 10, y: 7 },
      distance: 2,
      tier: 'common',
      isBoss: false,
      isChasing: true,
      discovered: false,
      displayName: '未知异兽',
      element: 'fire',
      elementLabel: '火行',
      matchup: 'disadvantage',
      tone: 'danger',
      counterSlotNumber: 1,
      matchupTag: '遭克 · 按[1]换克制',
      label: '未知异兽 · 火行 · 遭克 · 按[1]换克制',
    };
    const cacheEntry: RoamerScoutPillRectCacheEntry = {
      roamerX: 10,
      roamerY: 7,
      playerX: 8,
      playerY: 7,
      roamerCenterX: 735,
      roamerCenterY: 353,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 236,
      pillHeight: 24,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
      avoidCount: 0,
      avoidCoords: [],
      rect: toctouRect,
    };

    const res = drawExploreRoamerScoutPill(
      spyCtx,
      validScout,
      200,
      { x: 8, y: 7 },
      735,
      353,
      52,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
      false,
      false,
      false,
      cacheEntry,
    );
    expect(res).not.toBeNull();
    expect(xReads).toBe(1);
    expect(drawnXCoords.length).toBeGreaterThan(0);
    expect(drawnXCoords.every((x) => Number.isFinite(x))).toBe(true);
  });

  it('[F7] dead-enemy strip_shield does not overwrite 入场伤 with 破盾 and calm_hostility is suppressed after lethal hit (forced & voluntary)', () => {
    const slashAndStrip: SkillDef = {
      id: 'test_r151_f7_slash_strip_calm',
      name: '斩盾抚灵',
      description: '先击杀敌兽再尝试剥盾与降敌意',
      element: 'metal',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 20 },
        { kind: 'strip_shield' },
        { kind: 'calm_hostility', delta: -12 },
      ],
    };
    const pack = withSkills([slashAndStrip]);
    const deadLead = makeUnit({
      uid: 'ally_f7_dead',
      speciesId: 'echo_eave',
      hp: 0,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const livingLead = makeUnit({
      uid: 'ally_f7_live',
      speciesId: 'echo_eave',
      hp: 120,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit({
      uid: 'ally_f7_bench',
      speciesId: 'seal_stele',
      element: 'metal',
      row: 'back',
      hp: 150,
      maxHp: 150,
      atk: 30,
      skillIds: [slashAndStrip.id, 'basic_strike'],
    });
    const foe1Hp = makeUnit({
      uid: 'foe_f7_1hp',
      speciesId: 'corrode_salt',
      element: 'earth',
      hp: 1,
      maxHp: 100,
      shield: 0,
      spd: 5,
      skillIds: ['basic_strike'],
    });

    for (const [label, lead] of [
      ['forced', deadLead],
      ['voluntary', livingLead],
    ] as const) {
      const run = makeBattleRun({
        members: [lead, bench],
        activeIndex: 0,
        enemies: [foe1Hp],
        content: pack,
      });
      const tip = projectRunStateToViewModel(run, { content: pack }).party[1]!.switchForecast!
        .tooltip;
      expect(tip, `${label}: must show 入场伤`).toContain('入场「斩盾抚灵」(入场伤)');
      expect(tip, `${label}: must not show dead-enemy 破盾`).not.toContain('破盾');
      expect(tip, `${label}: must not show dead-enemy 降敌意`).not.toContain('降敌意');
    }
  });
});
