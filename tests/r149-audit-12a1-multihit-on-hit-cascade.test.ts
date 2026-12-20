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

function parseAoePreviewDamages(effectSummary: string): readonly number[] {
  const match = /^约 ([\d+]+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected AoE damage preview, got: "${effectSummary}"`);
  }
  return match[1]!.split('+').map((part) => Number.parseInt(part, 10));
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

function countPlayerSkillHits(
  after: RunState,
  actorUid: string,
  targetUid: string,
  skillId: string,
): number {
  let count = 0;
  for (const ev of after.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      ev.actorUid === actorUid &&
      ev.targetUid === targetUid &&
      ev.skillId === skillId
    ) {
      count += 1;
    }
  }
  return count;
}

function getStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  if (statusId === 'weakness') return unit.weakness;
  return unit.statuses
    .filter((st) => st.id === statusId)
    .reduce((sum, st) => sum + st.stacks, 0);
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

function makeBattleRun(opts: {
  readonly attacker: CreatureInstance;
  readonly bench?: readonly CreatureInstance[];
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
    floor: 2,
    phase: 'battle',
    relics: [],
    lastEvents: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [opts.attacker, ...(opts.bench ?? [])],
    },
    battle: {
      encounterId: 'enc_r149_aud12a1',
      isBoss: false,
      turn: 1,
      enemies: opts.enemies,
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

function withSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

describe('R149 [AUD-12A-1] Multi-Hit & Multi-Effect Enemy on_hit Immediate Cascade Parity', () => {
  describe('(1) Exact @mon-core repro #1: corrode_briar (2-hit) vs corrode_salt (uni_rubble_ward, hp=19)', () => {
    it('matches real step() exact damage (12, NOT 20), enemy survival, and +2 蚀 application', () => {
      const attacker = makeUnit({
        uid: 'ally_briar',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: ['corrode_briar'],
      });
      const salt = makeUnit({
        uid: 'foe_salt_19',
        speciesId: 'corrode_salt',
        element: 'earth',
        clan: 'corrode',
        hp: 19,
        maxHp: 100,
        shield: 0,
        atk: 13,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const run = makeBattleRun({ attacker, enemies: [salt] });

      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'repro1_briar_vs_salt');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const actualHpDmg = sumPlayerSkillHpDamage(after, attacker.uid, salt.uid, 'corrode_briar');

      // Real step(): Hit #1 deals 10 -> uni_rubble_ward grants +7 shield & +1 weakness -> Hit #2 deals 9 raw (7 blocked, 2 HP dmg) = 12 total!
      expect(actualHpDmg).toBe(12);
      expect(after.phase).toBe('battle');
      expect(after.battle!.enemies[0]!.hp).toBeGreaterThan(0);
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === salt.uid && ev.statusId === 'corrode' && ev.stacks === 2,
        ),
      ).toBe(true);

      // Preview MUST match exact 12 dmg (NOT 20!) and MUST keep +2 蚀 (NOT false lethal!)
      expect(parseSinglePreviewDamage(summary)).toBe(actualHpDmg);
      expect(summary).toContain('×2段');
      expect(summary).toContain('+2 蚀');
      expect(summary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)');
    });

    it('cascades on_break (uni_root_crack) when Hit #2 breaks shield gained by uni_rubble_ward on Hit #1', () => {
      const attacker = makeUnit({
        uid: 'ally_thorn_break',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: ['corrode_briar', 'uni_root_crack'],
      });
      const salt = makeUnit({
        uid: 'foe_salt_45',
        speciesId: 'corrode_salt',
        element: 'earth',
        clan: 'corrode',
        hp: 45,
        maxHp: 100,
        shield: 0,
        atk: 13,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const run = makeBattleRun({ attacker, enemies: [salt] });

      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'briar_root_crack_vs_salt');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const actualTotalHpDmg = sumPlayerSkillHpDamage(after, attacker.uid, salt.uid);

      // Hit #1 (10) -> uni_rubble_ward (+7 shield, +1 weakness) -> Hit #2 (9 raw, 7 blocked, 2 HP dmg, shield broken!) -> uni_root_crack fires weakened!
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === 'uni_root_crack' && ev.targetUid === salt.uid,
        ),
      ).toBe(true);
      expect(parseSinglePreviewDamage(summary)).toBe(actualTotalHpDmg);
      expect(summary).toContain('+2 易伤');
    });
  });

  describe('(2) Exact @mon-core repro #2: echo_flute (3-hit) vs corrode_salt (uni_rubble_ward, hp=28)', () => {
    it('matches real step() exact damage (21, NOT 30) and respects powerScaleBp scaling', () => {
      const attacker = makeUnit({
        uid: 'ally_flute',
        speciesId: 'echo_bamboo',
        element: 'wood',
        clan: 'echo',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 8,
        spd: 30,
        skillIds: ['echo_flute'],
      });
      const salt = makeUnit({
        uid: 'foe_salt_28',
        speciesId: 'corrode_salt',
        element: 'earth',
        clan: 'corrode',
        hp: 28,
        maxHp: 100,
        shield: 0,
        atk: 13,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const run = makeBattleRun({ attacker, enemies: [salt] });

      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'repro2_flute_vs_salt');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const actualHpDmg = sumPlayerSkillHpDamage(after, attacker.uid, salt.uid, 'echo_flute');

      // Real step(): Hit #1 (10) -> uni_rubble_ward (+7 shield, +1 weakness) -> Hit #2 (9 raw, 7 blocked, 2 HP) -> Hit #3 (9 HP) = 21!
      expect(actualHpDmg).toBe(21);
      expect(parseSinglePreviewDamage(summary)).toBe(actualHpDmg);
      expect(summary).toContain('×3段');
      expect(summary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)');

      // Scaled enemy (powerScaleBp = 5000 -> uni_rubble_ward shield = round(7 * 0.5) = 4 instead of 7)
      const scaledSalt = { ...salt, uid: 'foe_salt_scaled', hp: 50, powerScaleBp: 5000 };
      const scaledRun = makeBattleRun({ attacker, enemies: [scaledSalt] });
      const scaledSummary = projectRunStateToViewModel(scaledRun, { content: CONTENT_PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const scaledAfter = step(
        scaledRun,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      const scaledActualDmg = sumPlayerSkillHpDamage(
        scaledAfter,
        attacker.uid,
        scaledSalt.uid,
        'echo_flute',
      );
      expect(scaledActualDmg).toBe(24);
      expect(parseSinglePreviewDamage(scaledSummary)).toBe(scaledActualDmg);
    });
  });

  describe('(3) echo_tide (uni_tide_calm heal after Hit #1) on 2-hit & 3-hit attacks', () => {
    it('reflects uni_tide_calm mid-cast heal saving enemy from 2-hit kill (preserving +2 蚀) and enabling 3rd hit of 3-hit skill', () => {
      // 1. 2-hit corrode_briar (10 per hit) vs echo_tide (hp=19, maxHp=104):
      //    Without uni_tide_calm: 19 - 10 - 10 <= 0 (false kill -> drops +2 蚀).
      //    With uni_tide_calm: Hit #1 (19->9) -> heal +6 (9->15) -> Hit #2 (15->5, SURVIVES!) -> +2 蚀 applied!
      const briarAttacker = makeUnit({
        uid: 'ally_briar_tide',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: ['corrode_briar'],
      });
      const tide2Hit = makeUnit({
        uid: 'foe_tide_19',
        speciesId: 'echo_tide',
        element: 'earth',
        clan: 'echo',
        hp: 19,
        maxHp: 104,
        shield: 0,
        atk: 15,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_tide_calm'],
      });
      const run2 = makeBattleRun({ attacker: briarAttacker, enemies: [tide2Hit] });
      const summary2 = projectRunStateToViewModel(run2, { content: CONTENT_PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary2, 'briar_vs_tide_19');

      const after2 = step(run2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      // Real step(): Hit #1 (19->9) -> uni_tide_calm heals +6 (9->15) -> Hit #2 (15->5, SURVIVES cast!) -> +2 蚀 applied -> echo_tide retaliates!
      expect(
        after2.lastEvents.some(
          (ev) => ev.type === 'heal_resolved' && ev.targetUid === tide2Hit.uid && ev.amount === 6,
        ),
      ).toBe(true);
      expect(
        after2.lastEvents.some(
          (ev) => ev.type === 'status_applied' && ev.targetUid === tide2Hit.uid && ev.statusId === 'corrode' && ev.stacks === 2,
        ),
      ).toBe(true);
      expect(
        after2.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.actorUid === tide2Hit.uid && ev.skillId === 'basic_strike',
        ),
      ).toBe(true);
      expect(summary2).toContain('+2 蚀');
      expect(summary2).toContain('敌反「潮息返韵」(敌愈/我+1鸣)');

      // 2. 3-hit echo_flute (10 per hit) vs echo_tide (hp=18, maxHp=104):
      //    Hit #1 (18->8) -> uni_tide_calm heals +6 (8->14) -> Hit #2 (14->4, SURVIVES!) -> Hit #3 (4->0, 3 hits land!)
      const tide3Hit = { ...tide2Hit, uid: 'foe_tide_18', hp: 18 };
      const fluteAttacker = makeUnit({
        uid: 'ally_flute_tide',
        speciesId: 'echo_bamboo',
        element: 'wood',
        clan: 'echo',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 8,
        spd: 30,
        skillIds: ['echo_flute'],
      });
      const run3 = makeBattleRun({ attacker: fluteAttacker, enemies: [tide3Hit] });
      const summary3 = projectRunStateToViewModel(run3, { content: CONTENT_PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary3, 'flute_vs_tide_18');

      const after3 = step(run3, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      expect(countPlayerSkillHits(after3, fluteAttacker.uid, tide3Hit.uid, 'echo_flute')).toBe(3);
      expect(summary3).toContain('×3段');
      expect(summary3).toContain('敌反「潮息返韵」(敌愈/我+1鸣)');
    });
  });

  describe('(4) seal_gate (seal_arch_seal shield after Hit #1) on 2-hit & 3-hit attacks', () => {
    it('absorbs Hit #2 damage with seal_arch_seal mid-cast shield (both from 0 shield and after strip_shield break)', () => {
      const attacker = makeUnit({
        uid: 'ally_gate_test',
        speciesId: 'echo_bamboo',
        element: 'wood',
        clan: 'echo',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 8,
        spd: 30,
        skillIds: ['echo_flute', 'corrode_briar'],
      });
      const gate0 = makeUnit({
        uid: 'foe_gate_0',
        speciesId: 'seal_gate',
        element: 'earth',
        clan: 'seal',
        hp: 114,
        maxHp: 114,
        shield: 0,
        atk: 17,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'seal_arch_seal'],
      });

      // 3-hit echo_flute vs 0-shield seal_gate: Hit #1 (10) -> seal_arch_seal (+3 shield) -> Hit #2 (10-3=7 HP) -> Hit #3 (10) = 27!
      const run0 = makeBattleRun({ attacker, enemies: [gate0] });
      const vm0 = projectRunStateToViewModel(run0, { content: CONTENT_PACK });
      const sumFlute = vm0.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(sumFlute, 'flute_vs_seal_gate');
      const afterFlute = step(run0, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const actualFlute = sumPlayerSkillHpDamage(afterFlute, attacker.uid, gate0.uid, 'echo_flute');
      expect(actualFlute).toBe(27);
      expect(parseSinglePreviewDamage(sumFlute)).toBe(actualFlute);
      expect(sumFlute).toContain('敌反「双阙合印」(敌盾/敌+1充能/我+1印)');

      // 2-hit corrode_briar vs 10-shield seal_gate: strip_shield 12 breaks 10->0, Hit #1 (10) -> seal_arch_seal (+3 shield) -> Hit #2 (7 HP) = 17!
      const gate10 = { ...gate0, uid: 'foe_gate_10', shield: 10 };
      const run10 = makeBattleRun({ attacker, enemies: [gate10] });
      const vm10 = projectRunStateToViewModel(run10, { content: CONTENT_PACK });
      const sumBriar = vm10.battle!.activeSkills![1]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(sumBriar, 'briar_vs_shielded_seal_gate');
      const afterBriar = step(run10, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
      const actualBriar = sumPlayerSkillHpDamage(afterBriar, attacker.uid, gate10.uid, 'corrode_briar');
      expect(actualBriar).toBe(17);
      expect(parseSinglePreviewDamage(sumBriar)).toBe(actualBriar);
      expect(sumBriar).toContain('破盾 10→0');
    });
  });

  describe('(5) Enemy on_hit damage / ally_all shield & heal / detonate_status / ember / caster faint / on_break+on_hit ordering', () => {
    const TWO_HIT_EMBER: SkillDef = {
      id: 'test_r149_two_hit_ember',
      name: '双烬斩',
      description: '两段火系打击',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 14, hits: 2 }],
    };

    const TWO_HIT_WITH_RIDERS: SkillDef = {
      id: 'test_r149_two_hit_riders',
      name: '双斩回气',
      description: '两段打击后挂蚀并回血',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 12, hits: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
        { kind: 'heal', power: 15 },
      ],
    };

    const AOE_TWO_HIT: SkillDef = {
      id: 'test_r149_aoe_two_hit',
      name: '双浪群击',
      description: '全体两段水伤',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10, hits: 2 }],
    };

    const PIERCE_SINGLE: SkillDef = {
      id: 'test_r149_pierce_single',
      name: '穿壁直刺',
      description: '穿盾单段木伤',
      element: 'wood',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16, pierceShield: true }],
    };

    const HIT_THEN_CHARGE: SkillDef = {
      id: 'test_r149_hit_then_charge',
      name: '先击后蓄',
      description: '造成伤害后再获充能',
      element: 'water',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 14 },
        { kind: 'gain_charge', amount: 2 },
      ],
    };

    const ENEMY_COUNTER_DMG: SkillDef = {
      id: 'test_r149_enemy_counter_dmg',
      name: '烈刺反噬',
      description: '受击反击造成高额伤害',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 45 }],
    };

    const ENEMY_ALLY_ALL_SHIELD: SkillDef = {
      id: 'test_r149_enemy_all_shield',
      name: '群壁反凝',
      description: '受击为敌方全体施加8点护盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'ally_all',
      effect: 'shield',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 8 }],
    };

    const ENEMY_DETONATE_SELF_SHIELD: SkillDef = {
      id: 'test_r149_det_self_shield',
      name: '蚀壁反凝',
      description: '受击引爆自身蚀层凝盾',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'self',
      effect: 'shield',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'self',
          statusId: 'corrode',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'shield',
        },
      ],
    };

    const ENEMY_DETONATE_TARGET_WEAK: SkillDef = {
      id: 'test_r149_det_target_weak',
      name: '蚀爆反弱',
      description: '受击引爆攻方蚀层并施虚弱',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_hit',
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
          bonusEffect: 'weakness',
        },
      ],
    };

    const ENEMY_AOE_BENCH_DETONATE_SHIELD: SkillDef = {
      id: 'test_r149_aoe_bench_det_shield',
      name: '众印反壁',
      description: '受击引爆我方全体印层化为自身护盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'shield',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          from: 'target',
          statusId: 'seal',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'shield',
        },
      ],
    };

    const ENEMY_CHARGE_LOCK_ON_HIT: SkillDef = {
      id: 'test_r149_charge_lock_on_hit',
      name: '断脉反封',
      description: '受击对攻方施加封能',
      element: 'water',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 }],
    };

    const ENEMY_ALLY_ALL_HEAL: SkillDef = {
      id: 'test_r149_enemy_all_heal',
      name: '群潮反愈',
      description: '受击为敌方全体回复10点气血',
      element: 'water',
      clan: 'echo',
      trigger: 'on_hit',
      target: 'ally_all',
      effect: 'heal',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'heal', power: 10 }],
    };

    const ENEMY_SELF_CORRODE_COST_SHIELD: SkillDef = {
      id: 'test_r149_self_corrode_cost_shield',
      name: '蚀甲反凝',
      description: '耗自身2层蚀受击凝14盾',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'self',
      effect: 'shield',
      power: 14,
      cost: { type: 'stacks', amount: 2, statusId: 'corrode', from: 'self' },
      effects: [{ kind: 'shield', power: 14 }],
    };

    const HIT_CORRODE_THEN_TWO_HITS: SkillDef = {
      id: 'test_r149_hit_corrode_two_hits',
      name: '先击施蚀再双斩',
      description: '首击后挂2层蚀再连斩两段',
      element: 'wood',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 10 },
        { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
        { kind: 'damage', power: 10, hits: 2 },
      ],
    };

    const PACK = withSkills([
      TWO_HIT_EMBER,
      TWO_HIT_WITH_RIDERS,
      AOE_TWO_HIT,
      PIERCE_SINGLE,
      HIT_THEN_CHARGE,
      ENEMY_COUNTER_DMG,
      ENEMY_ALLY_ALL_SHIELD,
      ENEMY_DETONATE_SELF_SHIELD,
      ENEMY_DETONATE_TARGET_WEAK,
      ENEMY_AOE_BENCH_DETONATE_SHIELD,
      ENEMY_CHARGE_LOCK_ON_HIT,
      ENEMY_ALLY_ALL_HEAL,
      ENEMY_SELF_CORRODE_COST_SHIELD,
      HIT_CORRODE_THEN_TWO_HITS,
    ]);

    it('5a. reflects enemy on_hit damage lowering Ember caster HP and boosting Hit #2 missing-HP bonus', () => {
      const attacker = makeUnit({
        uid: 'ally_ember_boost',
        speciesId: 'ember_candle',
        element: 'fire',
        clan: 'ember',
        hp: 100,
        maxHp: 100,
        shield: 0,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [TWO_HIT_EMBER.id],
      });
      const foe = makeUnit({
        uid: 'foe_counter_ember',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        hp: 200,
        maxHp: 200,
        shield: 0,
        atk: 24,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_COUNTER_DMG.id],
      });
      const run = makeBattleRun({ attacker, enemies: [foe], content: PACK });

      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'ember_counter_boost');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualDmg = sumPlayerSkillHpDamage(after, attacker.uid, foe.uid, TWO_HIT_EMBER.id);
      const hits = after.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === attacker.uid && ev.skillId === TWO_HIT_EMBER.id,
      );
      expect(hits.length).toBe(2);
      // Hit #2 MUST be strictly stronger than Hit #1 because enemy on_hit lowered Ember caster HP!
      expect(hits[1]!.type === 'attack_resolved' && hits[0]!.type === 'attack_resolved' && hits[1]!.damage > hits[0]!.damage).toBe(true);
      expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
    });

    it('5b. stops Hit #2 and post-hit riders when enemy on_hit damage faints the caster on Hit #1', () => {
      const lowHpAttacker = makeUnit({
        uid: 'ally_low_faint',
        speciesId: 'corrode_moss',
        element: 'water',
        clan: 'corrode',
        hp: 12,
        maxHp: 100,
        shield: 0,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [TWO_HIT_WITH_RIDERS.id],
      });
      const benchUnit = makeUnit({
        uid: 'ally_bench_survivor',
        speciesId: 'seal_stele',
        row: 'back',
        hp: 120,
        maxHp: 120,
        skillIds: ['basic_strike'],
      });
      const foe = makeUnit({
        uid: 'foe_lethal_counter',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        hp: 200,
        maxHp: 200,
        shield: 0,
        atk: 24,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_COUNTER_DMG.id],
      });
      const run = makeBattleRun({
        attacker: lowHpAttacker,
        bench: [benchUnit],
        enemies: [foe],
        content: PACK,
      });

      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'caster_faint_mid_multihit');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const hitCount = countPlayerSkillHits(after, lowHpAttacker.uid, foe.uid, TWO_HIT_WITH_RIDERS.id);
      const actualDmg = sumPlayerSkillHpDamage(after, lowHpAttacker.uid, foe.uid, TWO_HIT_WITH_RIDERS.id);

      // Caster died to Hit #1's on_hit retaliation -> only 1 hit landed, NO corrode applied, NO heal!
      expect(hitCount).toBe(1);
      expect(getStatusStacks(after.battle!.enemies[0], 'corrode')).toBe(0);
      expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
      expect(summary).not.toContain('×2段');
      expect(summary).not.toContain('+2 蚀');
      expect(summary).not.toContain('回血');
      expect(summary).toContain('敌反「烈刺反噬」(反伤)');
    });

    it('5c. applies enemy ally_all shield on_hit to ALL living enemies mid-AoE multi-hit', () => {
      const attacker = makeUnit({
        uid: 'ally_aoe_multi',
        speciesId: 'corrode_moss',
        element: 'water',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [AOE_TWO_HIT.id],
      });
      const foeFront = makeUnit({
        uid: 'foe_aoe_front',
        speciesId: 'seal_stele',
        element: 'earth',
        row: 'front',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_ALLY_ALL_SHIELD.id],
      });
      const foeBack = makeUnit({
        uid: 'foe_aoe_back',
        speciesId: 'seal_slip',
        element: 'earth',
        row: 'back',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike'],
      });
      const run = makeBattleRun({ attacker, enemies: [foeFront, foeBack], content: PACK });

      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'aoe_ally_all_shield');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualFront = sumPlayerSkillHpDamage(after, attacker.uid, foeFront.uid, AOE_TWO_HIT.id);
      const actualBack = sumPlayerSkillHpDamage(after, attacker.uid, foeBack.uid, AOE_TWO_HIT.id);

      // Front Hit #1 triggers ally_all +8 shield -> absorbs Front Hit #2 AND Back Hit #1!
      expect(parseAoePreviewDamages(summary)).toEqual([actualFront, actualBack]);
      expect(summary).toContain('敌反「群壁反凝」(敌全盾)');
    });

    it('5d. simulates enemy on_hit detonate_status (self shield, target weakness, and enemy_all bench shield harvest)', () => {
      const attacker = makeUnit({
        uid: 'ally_det_multi',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: ['echo_flute'],
      });

      // Self detonate shield: enemy holds 2 corrode -> Hit #1 benefits from 2 corrode shred, then on_hit consumes 2 corrode & gains 20 shield!
      const foeSelfDet = makeUnit({
        uid: 'foe_det_self',
        speciesId: 'corrode_loam',
        element: 'earth',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 14,
        spd: 5,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        skillIds: ['basic_strike', ENEMY_DETONATE_SELF_SHIELD.id],
      });
      const runSelf = makeBattleRun({ attacker, enemies: [foeSelfDet], content: PACK });
      const sumSelf = projectRunStateToViewModel(runSelf, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const afterSelf = step(runSelf, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualSelf = sumPlayerSkillHpDamage(afterSelf, attacker.uid, foeSelfDet.uid, 'echo_flute');
      expect(parseSinglePreviewDamage(sumSelf)).toBe(actualSelf);
      expect(sumSelf).toContain('敌反「蚀壁反凝」(敌盾)');

      // Target detonate weakness: attacker holds 2 corrode -> Hit #1 triggers detonate -> attacker takes dmg + +2 weakness -> Hit #2/#3 reduced!
      const corrodedAttacker = {
        ...attacker,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      };
      const foeTargetDet = makeUnit({
        uid: 'foe_det_target',
        speciesId: 'corrode_loam',
        element: 'earth',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_DETONATE_TARGET_WEAK.id],
      });
      const runTarget = makeBattleRun({ attacker: corrodedAttacker, enemies: [foeTargetDet], content: PACK });
      const sumTarget = projectRunStateToViewModel(runTarget, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const afterTarget = step(runTarget, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualTarget = sumPlayerSkillHpDamage(
        afterTarget,
        corrodedAttacker.uid,
        foeTargetDet.uid,
        'echo_flute',
      );
      expect(parseSinglePreviewDamage(sumTarget)).toBe(actualTarget);
      expect(sumTarget).toContain('敌反「蚀爆反弱」(反伤/我+虚弱)');

      // enemy_all target detonate shield harvesting living bench stacks -> grants 12 shield before Hit #2/#3!
      const sealedBench = makeUnit({
        uid: 'ally_bench_seal2',
        speciesId: 'seal_stele',
        row: 'back',
        hp: 120,
        maxHp: 120,
        statuses: [{ id: 'seal', stacks: 2, duration: 3 }],
        skillIds: ['basic_strike'],
      });
      const foeBenchDet = makeUnit({
        uid: 'foe_det_bench',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_AOE_BENCH_DETONATE_SHIELD.id],
      });
      const runBench = makeBattleRun({
        attacker,
        bench: [sealedBench],
        enemies: [foeBenchDet],
        content: PACK,
      });
      const sumBench = projectRunStateToViewModel(runBench, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const afterBench = step(runBench, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualBench = sumPlayerSkillHpDamage(afterBench, attacker.uid, foeBenchDet.uid, 'echo_flute');
      expect(parseSinglePreviewDamage(sumBench)).toBe(actualBench);
      expect(sumBench).toContain('敌反「众印反壁」(敌盾)');
    });

    it('5e. preserves exact on_break -> depth-2 on_hit -> Hit #2 ordering when Hit #1 breaks pre-existing shield', () => {
      const attacker = makeUnit({
        uid: 'ally_order_break',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: ['echo_flute', 'uni_root_crack'],
      });
      const saltWith5Shield = makeUnit({
        uid: 'foe_salt_shield5',
        speciesId: 'corrode_salt',
        element: 'earth',
        clan: 'corrode',
        hp: 100,
        maxHp: 100,
        shield: 5,
        atk: 13,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const run = makeBattleRun({ attacker, enemies: [saltWith5Shield], content: PACK });

      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'on_break_plus_on_hit_order');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      // Initial shield (5) is shown in 破盾 5→0, so total preview damage = initialShield (5) + total HP damage!
      const totalHpDmg = sumPlayerSkillHpDamage(after, attacker.uid, saltWith5Shield.uid);
      expect(parseSinglePreviewDamage(summary)).toBe(5 + totalHpDmg);
      expect(summary).toContain('破盾 5→0');
      expect(summary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)');
    });

    it('5f. preserves 穿盾 note when pierceShield hits shielded enemy that gains on_hit shield, and blocks post-hit gain_charge when enemy on_hit applies charge_lock', () => {
      const attacker = makeUnit({
        uid: 'ally_pierce_and_charge',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        charge: 0,
        skillIds: [PIERCE_SINGLE.id, HIT_THEN_CHARGE.id],
      });
      const shieldedSalt = makeUnit({
        uid: 'foe_shielded_salt',
        speciesId: 'corrode_salt',
        element: 'earth',
        hp: 120,
        maxHp: 120,
        shield: 15,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', 'uni_rubble_ward'],
      });
      const runPierce = makeBattleRun({ attacker, enemies: [shieldedSalt], content: PACK });
      const pierceSummary = projectRunStateToViewModel(runPierce, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(pierceSummary).toContain('穿盾 ');
      expect(pierceSummary).toContain('敌反「颓垣返盾」(敌盾/我+1虚弱)');

      const lockFoe = makeUnit({
        uid: 'foe_charge_locker',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 120,
        maxHp: 120,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_CHARGE_LOCK_ON_HIT.id],
      });
      const runLock = makeBattleRun({ attacker, enemies: [lockFoe], content: PACK });
      const lockSummary = projectRunStateToViewModel(runLock, { content: PACK })
        .battle!.activeSkills![1]!.impactPreview!.effectSummary;
      const afterLock = step(runLock, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, PACK);
      // Enemy on_hit applied charge_lock after Hit #1 -> Effect #2 gain_charge blocked!
      expect(afterLock.party.members[0]!.charge).toBe(0);
      expect(lockSummary).not.toContain('充能 +');
      expect(lockSummary).toContain('敌反「断脉反封」(我+1封能)');
    });

    it('5g. reflects enemy ally_all heal on_hit saving back enemy for Hit #2 during AoE multi-hit', () => {
      const attacker = makeUnit({
        uid: 'ally_aoe_heal_chk',
        speciesId: 'corrode_moss',
        element: 'water',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [AOE_TWO_HIT.id],
      });
      const foeFront = makeUnit({
        uid: 'foe_heal_front',
        speciesId: 'seal_stele',
        element: 'earth',
        row: 'front',
        hp: 150,
        maxHp: 150,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_ALLY_ALL_HEAL.id],
      });
      // Back foe starts at 8 hp (< single back-row hit ~9); Front's ally_all +10 heal raises Back to 18 so BOTH hits land!
      const foeBack = makeUnit({
        uid: 'foe_heal_back',
        speciesId: 'seal_slip',
        element: 'earth',
        row: 'back',
        hp: 8,
        maxHp: 120,
        shield: 0,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike'],
      });
      const run = makeBattleRun({ attacker, enemies: [foeFront, foeBack], content: PACK });

      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'aoe_ally_all_heal');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const backHits = countPlayerSkillHits(after, attacker.uid, foeBack.uid, AOE_TWO_HIT.id);
      const actualFront = sumPlayerSkillHpDamage(after, attacker.uid, foeFront.uid, AOE_TWO_HIT.id);
      const actualBack = sumPlayerSkillHpDamage(after, attacker.uid, foeBack.uid, AOE_TWO_HIT.id);

      expect(backHits).toBe(2);
      expect(parseAoePreviewDamages(summary)).toEqual([actualFront, actualBack]);
      expect(summary).toContain('敌反「群潮反愈」(敌全愈)');
    });

    it('5h. triggers enemy on_hit on Hit #2 when unaffordable on Hit #1 and made affordable by an intervening effect, and handles corrode_quell cost spending before detonate', () => {
      // Part 1: [damage 10, apply_status corrode 2, damage 10 x 2] vs 0-corrode enemy with selfCorrodeCostShield
      const attacker1 = makeUnit({
        uid: 'ally_delayed_onhit',
        speciesId: 'corrode_thorn',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [HIT_CORRODE_THEN_TWO_HITS.id],
      });
      const foe0Corrode = makeUnit({
        uid: 'foe_delayed_onhit',
        speciesId: 'corrode_loam',
        element: 'earth',
        hp: 200,
        maxHp: 200,
        shield: 0,
        def: 14,
        spd: 5,
        statuses: [],
        skillIds: ['basic_strike', ENEMY_SELF_CORRODE_COST_SHIELD.id],
      });
      const run1 = makeBattleRun({ attacker: attacker1, enemies: [foe0Corrode], content: PACK });
      const sum1 = projectRunStateToViewModel(run1, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const after1 = step(run1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actual1 = sumPlayerSkillHpDamage(
        after1,
        attacker1.uid,
        foe0Corrode.uid,
        HIT_CORRODE_THEN_TWO_HITS.id,
      );
      expect(parseSinglePreviewDamage(sum1)).toBe(actual1);
      expect(sum1).toContain('敌反「蚀甲反凝」(敌盾)');

      // Part 2: corrode_quell ([strip_shield 14, damage 10, detonate_status corrode]) vs 2-corrode enemy with selfCorrodeCostShield
      // damage 10 triggers selfCorrodeCostShield -> spends 2 corrode & gains 14 shield -> detonate_status sees 0 corrode!
      const attacker2 = makeUnit({
        uid: 'ally_quell_parity',
        speciesId: 'corrode_moss',
        element: 'wood',
        clan: 'corrode',
        hp: 150,
        maxHp: 150,
        atk: 24,
        def: 10,
        spd: 30,
        charge: 4,
        skillIds: ['corrode_quell'],
      });
      const foe2Corrode = makeUnit({
        uid: 'foe_quell_parity',
        speciesId: 'corrode_loam',
        element: 'earth',
        hp: 220,
        maxHp: 220,
        shield: 0,
        def: 10,
        spd: 5,
        statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        skillIds: ['basic_strike', ENEMY_SELF_CORRODE_COST_SHIELD.id],
      });
      const run2 = makeBattleRun({ attacker: attacker2, enemies: [foe2Corrode], content: PACK });
      const sum2 = projectRunStateToViewModel(run2, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      const after2 = step(run2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actual2 = sumPlayerSkillHpDamage(after2, attacker2.uid, foe2Corrode.uid, 'corrode_quell');
      expect(parseSinglePreviewDamage(sum2)).toBe(actual2);
      expect(sum2).toContain('敌反「蚀甲反凝」(敌盾)');
    });

    it('5i. simulates depth-2 player on_hit (ember_flare) triggered by enemy on_hit damage boosting Hit #2', () => {
      const emberAttacker = makeUnit({
        uid: 'ally_depth2_ember',
        speciesId: 'ember_shrine',
        element: 'fire',
        clan: 'ember',
        hp: 100,
        maxHp: 100,
        shield: 0,
        atk: 20,
        def: 10,
        spd: 30,
        skillIds: [TWO_HIT_EMBER.id, 'ember_flare'],
      });
      const foe = makeUnit({
        uid: 'foe_depth2_counter',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 200,
        maxHp: 200,
        shield: 0,
        atk: 24,
        def: 10,
        spd: 5,
        skillIds: ['basic_strike', ENEMY_COUNTER_DMG.id],
      });
      const run = makeBattleRun({ attacker: emberAttacker, enemies: [foe], content: PACK });
      const summary = projectRunStateToViewModel(run, { content: PACK })
        .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      assertCleanPlayerCopy(summary, 'depth2_ember_flare');

      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, PACK);
      const actualDmg = sumPlayerSkillHpDamage(after, emberAttacker.uid, foe.uid, TWO_HIT_EMBER.id);
      // Player gained +1 ember from depth-2 ember_flare -> Hit #2 gets BOTH missing-hp AND +1 ember boost!
      expect(getStatusStacks(after.party.members[0], 'ember')).toBeGreaterThanOrEqual(1);
      expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
    });
  });

  describe('(6) Hostile/sparse Proxy bounds (<= 64 scan cap, hasOwnProperty, try/catch) on 3-hit skills', () => {
    it('bounds sparse enemy.skillIds & def.effects across 3 hits and survives throwing element/clan/rowTarget getters', () => {
      const makeSparseProxy = <T,>(length: number, entries: ReadonlyArray<readonly [number, T]>) => {
        const backing: T[] = [];
        backing.length = length;
        for (const [idx, val] of entries) backing[idx] = val;
        let gets = 0;
        let total = 0;
        const touched = new Set<number>();
        const record = (prop: string | symbol): boolean => {
          if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
            touched.add(Number(prop));
            total += 1;
            return true;
          }
          return false;
        };
        const proxy = new Proxy(backing, {
          get(target, prop, receiver): unknown {
            if (record(prop)) gets += 1;
            return Reflect.get(target, prop, receiver);
          },
          has(target, prop): boolean {
            record(prop);
            return Reflect.has(target, prop);
          },
          getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
            record(prop);
            return Reflect.getOwnPropertyDescriptor(target, prop);
          },
        });
        return { proxy, getGets: () => gets, getTotal: () => total, didTouch: (i: number) => touched.has(i) };
      };

      const sparseEffects = makeSparseProxy<NonNullable<SkillDef['effects']>[number]>(10_000, [
        [140, { kind: 'shield', power: 20 }],
      ]);
      const hostileMetaOnHit: SkillDef = {
        id: 'test_r149_hostile_meta_on_hit',
        name: '诡元反制',
        description: '测试异常元数据属性兜底',
        get element(): SkillDef['element'] {
          throw new Error('hostile-element');
        },
        get clan(): SkillDef['clan'] {
          throw new Error('hostile-clan');
        },
        get rowTarget(): SkillDef['rowTarget'] {
          throw new Error('hostile-rowTarget');
        },
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        cost: { type: 'none', amount: 0 },
        effects: sparseEffects.proxy as NonNullable<SkillDef['effects']>,
      };
      const pack = withSkills([hostileMetaOnHit]);

      const attacker = makeUnit({
        uid: 'ally_hostile_3hit',
        speciesId: 'echo_bamboo',
        element: 'wood',
        atk: 20,
        spd: 30,
        skillIds: ['echo_flute'],
      });

      // Sparse skillIds with entry at index 0 (hostileMetaOnHit) & hole up to 10_000 (index 140 never touched)
      const sparseSkills = makeSparseProxy<string>(10_000, [
        [0, hostileMetaOnHit.id],
        [140, 'uni_rubble_ward'],
      ]);
      const foe = makeUnit({
        uid: 'foe_hostile_3hit',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 200,
        maxHp: 200,
        def: 10,
        spd: 5,
        skillIds: sparseSkills.proxy as string[],
      });
      const run = makeBattleRun({ attacker, enemies: [foe], content: pack });

      let summary = '';
      expect(() => {
        summary = projectRunStateToViewModel(run, { content: pack })
          .battle!.activeSkills![0]!.impactPreview!.effectSummary;
      }).not.toThrow();
      assertCleanPlayerCopy(summary, 'hostile_sparse_3hit');
      expect(sparseSkills.getGets()).toBeLessThanOrEqual(1);
      expect(sparseSkills.getTotal()).toBeLessThanOrEqual(65);
      expect(sparseSkills.didTouch(140)).toBe(false);
      expect(sparseEffects.getGets()).toBe(0);
      expect(sparseEffects.getTotal()).toBeLessThanOrEqual(64);
      expect(sparseEffects.didTouch(140)).toBe(false);
    });
  });

  describe('Round-2 Audit [F1]/[F3]/[F4]/[F5] closure: turn-scoped on_hit cap, solo enemy_all bench harvest, hostile enemy getters, and party-wipe/dead-caster parity', () => {
    it('[F1] shares turn-scoped enemy on_hit cap across active cast and on_turn_end in computePactSetupHint (never recommends lethal corrode_miasma vs echo_tide)', () => {
      const attacker = makeUnit({
        uid: 'ally_f1_abyss',
        speciesId: 'corrode_abyss',
        element: 'water',
        hp: 200,
        maxHp: 200,
        atk: 19,
        def: 14,
        spd: 30,
        charge: 6,
        maxCharge: 6,
        skillIds: ['corrode_miasma', 'corrode_seep'],
      });
      const foe = makeUnit({
        uid: 'foe_f1_tide',
        speciesId: 'echo_tide',
        element: 'water',
        hp: 30,
        maxHp: 120,
        atk: 12,
        def: 10,
        spd: 5,
        shield: 0,
        hostility: 30,
        statuses: [],
        skillIds: ['uni_tide_calm', 'basic_strike'],
      });
      const baseRun = makeBattleRun({
        attacker,
        enemies: [foe],
        content: CONTENT_PACK,
      });
      // Satisfy echo_tide bondCondition (advantage_hits >= 1) so pactSetupHint is active
      const run: RunState = {
        ...baseRun,
        battle: {
          ...baseRun.battle!,
          enemyAdvantageHits: 1,
        },
      };

      // Verify real step() kills echo_tide because uni_tide_calm fires ONCE on corrode_miasma and NOT again on corrode_seep.
      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const foeAliveAfterStep =
        after.phase === 'battle' &&
        (after.battle?.enemies.some((e) => e.uid === foe.uid && e.hp > 0) ?? false);
      expect(foeAliveAfterStep).toBe(false);

      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      expect(vm.battle?.binding?.conditionMet).toBe(true);
      expect(vm.battle?.binding?.pactSetupHint ?? '').not.toContain('渊潮漫蚀');
    });

    it('[F3] enemy_all on_hit apply_status updates benchStatusOverrides on solo-enemy fights and when op.target is target', () => {
      for (const effTarget of ['enemy_all', 'target'] as const) {
        const harvestPassive: SkillDef = {
          id: `test_r149_f3_harvest_${effTarget}`,
          name: '群印凝甲',
          description: '受击时对敌全体施加印记并立即引爆全部敌阵印记凝盾',
          element: 'earth',
          trigger: 'on_hit',
          target: 'enemy_all',
          effect: 'shield',
          power: 5,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'apply_status', target: effTarget, statusId: 'seal', stacks: 2 },
            {
              kind: 'detonate_status',
              from: 'target',
              statusId: 'seal',
              consumeAll: true,
              powerPerStack: 5,
              bonusEffect: 'shield',
            },
          ],
        };
        const pack = withSkills([harvestPassive]);
        const attacker = makeUnit({
          uid: `ally_f3_lead_${effTarget}`,
          speciesId: 'echo_bamboo',
          element: 'wood',
          hp: 200,
          maxHp: 200,
          atk: 20,
          def: 12,
          spd: 30,
          skillIds: ['echo_flute'],
        });
        const bench1 = makeUnit({
          uid: `ally_f3_b1_${effTarget}`,
          speciesId: 'seal_stele',
          element: 'earth',
          row: 'back',
          hp: 150,
          maxHp: 150,
        });
        const bench2 = makeUnit({
          uid: `ally_f3_b2_${effTarget}`,
          speciesId: 'ember_candle',
          element: 'fire',
          row: 'back',
          hp: 150,
          maxHp: 150,
        });
        const foe = makeUnit({
          uid: `foe_f3_${effTarget}`,
          speciesId: 'seal_stele',
          element: 'earth',
          hp: 200,
          maxHp: 200,
          def: 10,
          spd: 5,
          shield: 0,
          skillIds: [harvestPassive.id, 'basic_strike'],
        });
        // Solo-enemy for effTarget='enemy_all' AND 2-enemy for effTarget='target'
        const enemies =
          effTarget === 'enemy_all'
            ? [foe]
            : [
                foe,
                makeUnit({
                  uid: `foe_f3_back_${effTarget}`,
                  speciesId: 'corrode_moss',
                  element: 'wood',
                  row: 'back',
                  hp: 120,
                  maxHp: 120,
                  spd: 4,
                  skillIds: ['basic_strike'],
                }),
              ];

        const run = makeBattleRun({
          attacker,
          bench: [bench1, bench2],
          enemies,
          content: pack,
        });
        const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
        const actualHpDamage = sumPlayerSkillHpDamage(after, attacker.uid, foe.uid, 'echo_flute');
        const vm = projectRunStateToViewModel(run, { content: pack });
        const preview = vm.battle!.activeSkills![0]!.impactPreview!;
        expect(parseSinglePreviewDamage(preview.effectSummary)).toBe(actualHpDamage);
      }
    });

    it('[F4] hostile/TOCTOU getters on enemy.charge (non-on_hit), enemy.maxHp, enemy.powerScaleBp, and enemy.element fail closed without throwing', () => {
      const attacker = makeUnit({
        uid: 'ally_f4_lead',
        speciesId: 'echo_bamboo',
        element: 'wood',
        atk: 20,
        spd: 30,
        skillIds: ['echo_flute'],
      });

      // (a) Non-on_hit enemy with read-#2 TOCTOU / throwing charge getter
      let chargeReads = 0;
      const foeChargeHostile = makeUnit({
        uid: 'foe_f4_charge',
        speciesId: 'corrode_moss',
        element: 'wood',
        hp: 120,
        maxHp: 120,
        spd: 5,
        skillIds: ['basic_strike'],
      });
      Object.defineProperty(foeChargeHostile, 'charge', {
        enumerable: true,
        configurable: true,
        get() {
          chargeReads += 1;
          if (chargeReads >= 2) {
            throw new Error('TOCTOU-charge-read-2');
          }
          return 1;
        },
      });
      const runCharge = makeBattleRun({
        attacker,
        enemies: [foeChargeHostile],
        content: CONTENT_PACK,
      });
      expect(() => projectRunStateToViewModel(runCharge, { content: CONTENT_PACK })).not.toThrow();

      // (b) Throwing charge getter (even on read #1)
      const foeChargeThrow = makeUnit({
        uid: 'foe_f4_charge_throw',
        speciesId: 'corrode_moss',
        element: 'wood',
        hp: 120,
        maxHp: 120,
        spd: 5,
        skillIds: ['basic_strike'],
      });
      Object.defineProperty(foeChargeThrow, 'charge', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('hostile-charge');
        },
      });
      const runChargeThrow = makeBattleRun({
        attacker,
        enemies: [foeChargeThrow],
        content: CONTENT_PACK,
      });
      expect(() =>
        projectRunStateToViewModel(runChargeThrow, { content: CONTENT_PACK }),
      ).not.toThrow();

      // (c) on_hit enemy with throwing powerScaleBp getter (triggers scaleSupportAmountView during uni_rubble_ward / uni_tide_calm)
      const foeScaleThrow = makeUnit({
        uid: 'foe_f4_scale',
        speciesId: 'echo_tide',
        element: 'water',
        hp: 80,
        maxHp: 120,
        spd: 5,
        skillIds: ['uni_tide_calm', 'basic_strike'],
      });
      Object.defineProperty(foeScaleThrow, 'powerScaleBp', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('hostile-powerScaleBp');
        },
      });
      const runScaleThrow = makeBattleRun({
        attacker,
        enemies: [foeScaleThrow],
        content: CONTENT_PACK,
      });
      expect(() =>
        projectRunStateToViewModel(runScaleThrow, { content: CONTENT_PACK }),
      ).not.toThrow();

      // (d) on_hit enemy with throwing maxHp getter inside executeEnemyOnHitPassive heal
      let maxHpReads = 0;
      const foeMaxHpThrow = makeUnit({
        uid: 'foe_f4_maxhp',
        speciesId: 'echo_tide',
        element: 'water',
        hp: 80,
        maxHp: 120,
        spd: 5,
        skillIds: ['uni_tide_calm', 'basic_strike'],
      });
      Object.defineProperty(foeMaxHpThrow, 'maxHp', {
        enumerable: true,
        configurable: true,
        get() {
          maxHpReads += 1;
          if (maxHpReads >= 8) {
            throw new Error('hostile-maxHp-late');
          }
          return 120;
        },
      });
      const runMaxHpThrow = makeBattleRun({
        attacker,
        enemies: [foeMaxHpThrow],
        content: CONTENT_PACK,
      });
      expect(() =>
        projectRunStateToViewModel(runMaxHpThrow, { content: CONTENT_PACK }),
      ).not.toThrow();
    });

    it('[F5] halts enemy on_hit cascade after full party wipe, skips dead caster in findFirstLivingPartyMember, and blocks on_break chargeGain when caster is dead', () => {
      const breakSweep: SkillDef = {
        id: 'test_r149_f5_break_sweep',
        name: '破盾横扫',
        description: '破盾后横扫敌阵并尝试回能',
        element: 'wood',
        trigger: 'on_break',
        target: 'enemy_all',
        effect: 'damage',
        power: 12,
        chargeGain: 2,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 12 }],
      };
      const lethalCounter: SkillDef = {
        id: 'test_r149_f5_lethal_counter',
        name: '绝命反刺',
        description: '受击时反击高额穿透伤',
        element: 'fire',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 80, pierceShield: true }],
      };
      const pack = withSkills([breakSweep, lethalCounter]);

      // Solo player (hp=10) targets E1 (shield=5, uni_rubble_ward) alongside E0 (lethalCounter).
      // Hit breaks E1 shield -> on_break hits E0 -> E0 lethalCounter wipes solo player -> E1 uni_rubble_ward MUST NOT fire!
      const soloPlayer = makeUnit({
        uid: 'ally_f5_solo',
        speciesId: 'echo_bamboo',
        element: 'wood',
        hp: 10,
        maxHp: 100,
        atk: 24,
        def: 8,
        spd: 30,
        charge: 1,
        maxCharge: 5,
        skillIds: ['basic_strike', breakSweep.id],
      });
      const e0Lethal = makeUnit({
        uid: 'foe_f5_e0_lethal',
        speciesId: 'ember_candle',
        element: 'fire',
        row: 'front',
        hp: 200,
        maxHp: 200,
        atk: 30,
        def: 10,
        spd: 5,
        shield: 0,
        skillIds: [lethalCounter.id, 'basic_strike'],
      });
      const e1Ward = makeUnit({
        uid: 'foe_f5_e1_ward',
        speciesId: 'seal_stele',
        element: 'earth',
        row: 'back',
        hp: 200,
        maxHp: 200,
        def: 10,
        spd: 4,
        shield: 5,
        skillIds: ['uni_rubble_ward', 'basic_strike'],
      });

      const run = makeBattleRun({
        attacker: soloPlayer,
        enemies: [e0Lethal, e1Ward],
        content: pack,
      });

      // Verify real step() wipes party and stops before E1 triggers uni_rubble_ward (+8 shield)
      const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, pack);
      expect(after.phase).toBe('gameover');
      const e1AfterWipe = after.battle?.enemies.find((e) => e.uid === e1Ward.uid);
      expect(e1AfterWipe?.shield ?? 0).toBe(0);

      const vm = projectRunStateToViewModel(run, { content: pack, selectedTargetIndex: 1 });
      const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(summary).toContain('绝命反刺');
      expect(summary).not.toContain('碎石护体');
      expect(summary).not.toContain('等2项');
      // Caster died during on_break -> must not advertise on_break's +2 chargeGain
      expect(summary).not.toContain('充能 +2');

      // Sub-case (b): living bench ally survives when caster dies during on_break;
      // E1 has enemy_all on_hit costing 2 target corrode stacks -> bench has 2 corrode, dead caster has 0 -> E1 MUST fire!
      const benchCostCounter: SkillDef = {
        id: 'test_r149_f5_bench_cost_ward',
        name: '借蚀筑盾',
        description: '消耗敌方首位存活单位 2 层腐蚀凝盾',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'shield',
        power: 14,
        cost: { type: 'stacks', statusId: 'corrode', amount: 2, from: 'target' },
        effects: [{ kind: 'shield', power: 14 }],
      };
      const packB = withSkills([breakSweep, lethalCounter, benchCostCounter]);
      const leadDies = makeUnit({
        uid: 'ally_f5b_lead',
        speciesId: 'echo_bamboo',
        element: 'wood',
        hp: 10,
        maxHp: 100,
        atk: 24,
        def: 8,
        spd: 30,
        statuses: [],
        skillIds: ['basic_strike', breakSweep.id],
      });
      const benchWithCorrode = makeUnit({
        uid: 'ally_f5b_bench',
        speciesId: 'seal_stele',
        element: 'earth',
        row: 'back',
        hp: 150,
        maxHp: 150,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      });
      const e1BenchCost = makeUnit({
        uid: 'foe_f5b_e1',
        speciesId: 'seal_stele',
        element: 'earth',
        row: 'back',
        hp: 200,
        maxHp: 200,
        def: 10,
        spd: 4,
        shield: 5,
        skillIds: [benchCostCounter.id, 'basic_strike'],
      });
      const runB = makeBattleRun({
        attacker: leadDies,
        bench: [benchWithCorrode],
        enemies: [e0Lethal, e1BenchCost],
        content: packB,
      });
      const afterB = step(runB, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, packB);
      // Real step() fired benchCostCounter: consumed benchWithCorrode's 2 corrode stacks & gave e1BenchCost +14 shield
      const e1AfterB = afterB.battle?.enemies.find((e) => e.uid === e1BenchCost.uid);
      const benchAfterB = afterB.party.members.find((m) => m.uid === benchWithCorrode.uid);
      expect(e1AfterB?.shield ?? 0).toBeGreaterThan(0);
      expect(getStatusStacks(benchAfterB, 'corrode')).toBe(0);
      const vmB = projectRunStateToViewModel(runB, { content: packB, selectedTargetIndex: 1 });
      const summaryB = vmB.battle!.activeSkills![0]!.impactPreview!.effectSummary;
      expect(summaryB).toContain('等2项');
    });
  });
});
