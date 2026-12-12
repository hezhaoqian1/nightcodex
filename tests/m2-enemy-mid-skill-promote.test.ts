import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'earth',
    clan: overrides.clan ?? species?.clan ?? 'seal',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 4,
    hp: overrides.hp ?? 180,
    maxHp: overrides.maxHp ?? Math.max(180, overrides.hp ?? 180),
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 8,
    spd: overrides.spd ?? 10,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    powerScaleBp: overrides.powerScaleBp ?? 10000,
  };
}

function makeSkill(overrides: Partial<SkillDef> & Pick<SkillDef, 'id'>): SkillDef {
  return {
    name: overrides.id,
    description: overrides.id,
    element: 'earth',
    target: 'enemy_active',
    effect: 'damage',
    power: 0,
    cost: { type: 'none', amount: 0 },
    trigger: 'active',
    ...overrides,
  };
}

function withCustomSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeBattleRun(opts: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
}): RunState {
  const base = createRun(20261211, {
    starterParty: [{ speciesId: 'seal_stele' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: 2,
    phase: 'battle',
    party: {
      ...base.party,
      members: opts.party,
      activeIndex: opts.activeIndex ?? 0,
    },
    battle: {
      encounterId: 'enc_m2d_test',
      isBoss: false,
      turn: 2,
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
        weakness: firstLiving?.weakness ?? 0,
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
      bossState: undefined,
    },
  };
}

describe('[M2-D] Enemy mid-skill AoE/multi-hit premature replacement promotion symmetry', () => {
  it('1. defers promotion and replacement on_enter until enemy_all AoE finishes hitting backrow even when front ally had 1+ shield', () => {
    const allyWait = makeSkill({
      id: 'test_m2d_wait',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const enemyAoe = makeSkill({
      id: 'test_m2d_enemy_aoe',
      element: 'earth',
      target: 'enemy_all',
      effect: 'damage',
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    });
    const enemyOnBreak = makeSkill({
      id: 'test_m2d_enemy_on_break',
      element: 'earth',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      effects: [{ kind: 'damage', power: 10 }],
    });
    const benchEnterShield = makeSkill({
      id: 'test_m2d_bench_enter_shield',
      element: 'earth',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 30,
      effects: [{ kind: 'shield', power: 30 }],
    });
    const pack = withCustomSkills([allyWait, enemyAoe, enemyOnBreak, benchEnterShield]);

    // Compare shielded front (shield: 4) vs unshielded front (shield: 0):
    // In BOTH cases, bench ally MUST take backrow AoE BEFORE active_switched & on_enter +30 shield!
    const buildRun = (frontShield: number): RunState => {
      const front = makeUnit({
        uid: 'ally_front',
        speciesId: 'seal_stele',
        row: 'front',
        hp: 5,
        maxHp: 120,
        shield: frontShield,
        def: 6,
        spd: 5,
        skillIds: [allyWait.id],
      });
      const back = makeUnit({
        uid: 'ally_back',
        speciesId: 'seal_stele',
        row: 'back',
        hp: 200,
        maxHp: 200,
        shield: 0,
        def: 6,
        spd: 5,
        skillIds: [allyWait.id, benchEnterShield.id],
      });
      const foe = makeUnit({
        uid: 'foe_aoe',
        speciesId: 'seal_stele',
        row: 'front',
        hp: 300,
        maxHp: 300,
        atk: 30,
        def: 6,
        spd: 25,
        skillIds: [enemyAoe.id, enemyOnBreak.id],
      });
      return makeBattleRun({ party: [front, back], activeIndex: 0, enemies: [foe] });
    };

    const resUnshielded = step(buildRun(0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const resShielded = step(buildRun(4), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);

    const aoeHitBackUnshielded = resUnshielded.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.skillId === enemyAoe.id && e.targetUid === 'ally_back',
    );
    const aoeHitBackIdx = resShielded.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === enemyAoe.id && e.targetUid === 'ally_back',
    );
    const switchIdx = resShielded.lastEvents.findIndex((e) => e.type === 'active_switched');
    const onBreakIdx = resShielded.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === enemyOnBreak.id,
    );

    expect(aoeHitBackUnshielded?.type).toBe('attack_resolved');
    expect(aoeHitBackIdx).toBeGreaterThanOrEqual(0);
    expect(switchIdx).toBeGreaterThan(aoeHitBackIdx);
    // Replacement on_enter +30 shield runs AFTER AoE finishes, so AoE did NOT hit the +30 shield and did exact backrow 0.6x damage!
    const aoeHitBackShielded = resShielded.lastEvents[aoeHitBackIdx];
    if (
      aoeHitBackShielded?.type === 'attack_resolved' &&
      aoeHitBackUnshielded?.type === 'attack_resolved'
    ) {
      expect(aoeHitBackShielded.blockedByShield).toBe(0);
      expect(aoeHitBackShielded.damage).toBe(aoeHitBackUnshielded.damage);
    }
    // Single delayed on_break fires AFTER replacement promotes & gains +30 shield
    expect(onBreakIdx).toBeGreaterThan(switchIdx);
    const onBreakEv = resShielded.lastEvents[onBreakIdx];
    if (onBreakEv?.type === 'attack_resolved') {
      expect(onBreakEv.targetUid).toBe('ally_back');
      expect(onBreakEv.blockedByShield).toBeGreaterThan(0);
    }
  });

  it('2. prevents multi-effect enemy AoE (damage -> damage) from promoting backrow mid-cast or inflating backrow 0.6x damage to 1.0x', () => {
    const allyWait = makeSkill({
      id: 'test_m2d_wait2',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const enemyTwoEffectAoe = makeSkill({
      id: 'test_m2d_two_eff_aoe',
      element: 'earth',
      target: 'enemy_all',
      effect: 'damage',
      power: 40,
      effects: [
        { kind: 'damage', power: 30 },
        { kind: 'damage', power: 40 },
      ],
    });
    const benchCounterKill = makeSkill({
      id: 'test_m2d_bench_enter_kill',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 500,
      effects: [{ kind: 'damage', power: 500 }],
    });
    const pack = withCustomSkills([allyWait, enemyTwoEffectAoe, benchCounterKill]);

    const front = makeUnit({
      uid: 'ally_front2',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 5,
      maxHp: 120,
      shield: 4,
      def: 6,
      spd: 5,
      skillIds: [allyWait.id],
    });
    const back = makeUnit({
      uid: 'ally_back2',
      speciesId: 'seal_stele',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 0,
      atk: 50,
      def: 6,
      spd: 5,
      skillIds: [allyWait.id, benchCounterKill.id],
    });
    const foe = makeUnit({
      uid: 'foe_two_eff',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 80,
      maxHp: 80,
      atk: 30,
      def: 6,
      spd: 25,
      skillIds: [enemyTwoEffectAoe.id],
    });

    const next = step(
      makeBattleRun({ party: [front, back], activeIndex: 0, enemies: [foe] }),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );

    // Backrow ally MUST receive BOTH AoE damage effects at 0.6x backrow reduction BEFORE promoting and killing foe via on_enter!
    const backHits = next.lastEvents.filter(
      (e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> =>
        e.type === 'attack_resolved' &&
        e.skillId === enemyTwoEffectAoe.id &&
        e.targetUid === 'ally_back2',
    );
    expect(backHits).toHaveLength(2);
    const secondBackHitIdx = next.lastEvents.lastIndexOf(backHits[1]!);
    const switchIdx = next.lastEvents.findIndex((e) => e.type === 'active_switched');
    expect(switchIdx).toBeGreaterThan(secondBackHitIdx);
    // Effect 2 (power 40) vs Effect 1 (power 30): ratio stays ~40/30 = 1.33x (NOT inflated to 40/30 / 0.6 = 2.22x!)
    expect(backHits[1]!.damage).toBeLessThan(Math.round(backHits[0]!.damage * 1.6));
  });

  it('3. preserves single-target break+KO on_enter-before-on_break, multi-hit living break immediate on_break, and 1:1 liveAdapter switchForecast parity on shielded front AoE KO', () => {
    const allyWait3 = makeSkill({
      id: 'test_m2d_wait3',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const enemySingleBreakKo = makeSkill({
      id: 'test_m2d_single_break_ko',
      element: 'earth',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    });
    const enemyTwoHit = makeSkill({
      id: 'test_m2d_two_hit',
      element: 'earth',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      effects: [{ kind: 'damage', power: 20, hits: 2 }],
    });
    const enemyOnBreakVuln = makeSkill({
      id: 'test_m2d_on_break_vuln',
      element: 'earth',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      effects: [
        { kind: 'damage', power: 10 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    });
    const benchEnterShield3 = makeSkill({
      id: 'test_m2d_bench_enter_shield3',
      element: 'earth',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 30,
      effects: [{ kind: 'shield', power: 30 }],
    });
    const pack = withCustomSkills([
      allyWait3,
      enemySingleBreakKo,
      enemyTwoHit,
      enemyOnBreakVuln,
      benchEnterShield3,
    ]);

    // 3A. Single-target break+KO: replacement promotes & gains +30 shield BEFORE delayed enemy on_break strikes replacement
    const runSingle = makeBattleRun({
      party: [
        makeUnit({ uid: 'a3_front', speciesId: 'seal_stele', row: 'front', hp: 5, maxHp: 120, shield: 4, def: 6, spd: 5, skillIds: [allyWait3.id] }),
        makeUnit({ uid: 'a3_back', speciesId: 'seal_stele', row: 'back', hp: 200, maxHp: 200, shield: 0, def: 6, spd: 5, skillIds: [allyWait3.id, benchEnterShield3.id] }),
      ],
      activeIndex: 0,
      enemies: [
        makeUnit({ uid: 'f3_single', speciesId: 'seal_stele', row: 'front', hp: 300, maxHp: 300, atk: 30, def: 6, spd: 25, skillIds: [enemySingleBreakKo.id, enemyOnBreakVuln.id] }),
      ],
    });
    const nextSingle = step(runSingle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const swIdx = nextSingle.lastEvents.findIndex((e) => e.type === 'active_switched');
    const brkIdx = nextSingle.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === enemyOnBreakVuln.id,
    );
    expect(swIdx).toBeGreaterThanOrEqual(0);
    expect(brkIdx).toBeGreaterThan(swIdx);
    const brkEv = nextSingle.lastEvents[brkIdx];
    if (brkEv?.type === 'attack_resolved') {
      expect(brkEv.targetUid).toBe('a3_back');
      expect(brkEv.blockedByShield).toBeGreaterThan(0);
    }

    // 3B. Multi-hit against living shielded unit: hit #1 breaks shield -> immediate on_break applies vulnerable BEFORE hit #2!
    const runMulti = makeBattleRun({
      party: [
        makeUnit({ uid: 'a3_tank', speciesId: 'seal_stele', row: 'front', hp: 240, maxHp: 240, shield: 5, def: 6, spd: 5, skillIds: [allyWait3.id] }),
      ],
      activeIndex: 0,
      enemies: [
        makeUnit({ uid: 'f3_multi', speciesId: 'seal_stele', row: 'front', hp: 300, maxHp: 300, atk: 30, def: 6, spd: 25, skillIds: [enemyTwoHit.id, enemyOnBreakVuln.id] }),
      ],
    });
    const nextMulti = step(runMulti, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const multiHits = nextMulti.lastEvents
      .map((e, i) => ({ e, i }))
      .filter((x) => x.e.type === 'attack_resolved' && x.e.skillId === enemyTwoHit.id);
    const immBreakIdx = nextMulti.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === enemyOnBreakVuln.id,
    );
    expect(multiHits).toHaveLength(2);
    expect(immBreakIdx).toBeGreaterThan(multiHits[0]!.i);
    expect(immBreakIdx).toBeLessThan(multiHits[1]!.i);

    // 3C. liveAdapter switchForecast 1:1 parity when faster AoE enemy breaks+KOs shielded front ally before switch_active
    const steleSp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
    const fumeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;
    const m0 = makeUnit({
      uid: 'fc_front',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'front',
      hp: 4,
      maxHp: 120,
      shield: 4,
      atk: 14,
      def: 6,
      spd: 5,
      skillIds: [...steleSp.skillIds],
    });
    const m1 = makeUnit({
      uid: 'fc_bench',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 14,
      def: 6,
      spd: 6,
      skillIds: [...steleSp.skillIds],
    });
    const foeAoe = makeUnit({
      uid: 'fc_fume',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 8,
      spd: 25,
      skillIds: [...fumeSp.skillIds],
    });
    const fcRun = makeBattleRun({
      party: [m0, m1],
      activeIndex: 0,
      enemies: [foeAoe],
    });
    const fcState: RunState = {
      ...fcRun,
      battle: {
        ...fcRun.battle!,
        enemyIntents: buildEnemyIntents(
          [foeAoe],
          m0,
          fcRun.battle!.turn,
          CONTENT_PACK,
          fcRun.battle!.skillCooldowns,
          2,
          [m0, m1],
        ),
      },
    };
    const vm = projectRunStateToViewModel(fcState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    const afterFc = step(fcState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLoss = m1.hp - afterFc.party.members[1]!.hp;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualLoss);
  });

  it('4. [Audit f2c73365 M2-D P1] keeps enemy passive cascades (corrode_seep) symmetric with liveAdapter switchForecast without unconditional deferral', () => {
    // 4A. Real CONTENT_PACK corrode_fume (corrode_seep on_turn_end AoE) vs [seal_stele(front, hp:2), corrode_salt(uni_rubble_ward on_hit), seal_stele(back)]:
    // When corrode_seep kills front slot 0, slot 1's uni_rubble_ward MUST still fire immediately before corrode_seep hits slot 2
    // (matching passives.ts & liveAdapter.ts:4674 — NOT deferred until after slot 2 takes unweakened damage!).
    const wait4 = makeSkill({
      id: 'test_m2d_wait4',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const pack4 = withCustomSkills([wait4]);
    const steleSp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
    const saltSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;
    const fumeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;

    const p0 = makeUnit({
      uid: 'p4_front',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'front',
      hp: 2,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 20,
      skillIds: [wait4.id],
    });
    const p1 = makeUnit({
      uid: 'p4_salt',
      speciesId: saltSp.id,
      element: saltSp.element,
      clan: saltSp.clan,
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 5,
      skillIds: [...saltSp.skillIds],
    });
    const p2 = makeUnit({
      uid: 'p4_back',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 5,
      skillIds: [wait4.id],
    });
    const fumeEotOnly = makeUnit({
      uid: 'f4_fume',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 8,
      spd: 5,
      // Wait as active skill, real CONTENT_PACK corrode_seep as on_turn_end passive
      skillIds: [wait4.id, 'corrode_seep'],
    });

    const next4A = step(
      makeBattleRun({ party: [p0, p1, p2], activeIndex: 0, enemies: [fumeEotOnly] }),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack4,
    );
    const wardWeaknessIdx = next4A.lastEvents.findIndex(
      (e) => e.type === 'weakness_applied' && e.targetUid === 'f4_fume',
    );
    const seepHitBackIdx = next4A.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === 'corrode_seep' && e.targetUid === 'p4_back',
    );
    expect(wardWeaknessIdx).toBeGreaterThanOrEqual(0);
    expect(seepHitBackIdx).toBeGreaterThan(wardWeaknessIdx);

    // 4B. Real CONTENT_PACK corrode_seep + uni_root_crack switchForecast 1:1 parity when slot 0 (back, hp:2, shield:1)
    // is broken+KO'd during EOT corrode_seep before hitting switched-in benchIndex (slot 2):
    const s0 = makeUnit({
      uid: 'p4b_s0',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'back',
      hp: 2,
      maxHp: 120,
      shield: 1,
      def: 6,
      spd: 5,
      skillIds: [...steleSp.skillIds],
    });
    const s1 = makeUnit({
      uid: 'p4b_s1',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'front',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 25,
      skillIds: [...steleSp.skillIds],
    });
    const s2 = makeUnit({
      uid: 'p4b_s2',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 5,
      skillIds: [...steleSp.skillIds],
    });
    const foeCrack = makeUnit({
      uid: 'f4b_fume',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 8,
      spd: 5,
      skillIds: [wait4.id, 'corrode_seep', 'uni_root_crack'],
    });
    const run4BBase = makeBattleRun({
      party: [s0, s1, s2],
      activeIndex: 1,
      enemies: [foeCrack],
    });
    const run4B: RunState = {
      ...run4BBase,
      battle: {
        ...run4BBase.battle!,
        enemyIntents: buildEnemyIntents(
          [foeCrack],
          s1,
          run4BBase.battle!.turn,
          pack4,
          run4BBase.battle!.skillCooldowns,
          2,
          [s0, s1, s2],
        ),
      },
    };
    const vm4B = projectRunStateToViewModel(run4B, { content: pack4 });
    const fc4B = vm4B.party[2]?.switchForecast;
    const after4B = step(run4B, { type: 'switch_active', memberIndex: 2 }, pack4);
    const actualLoss4B = s2.hp - after4B.party.members[2]!.hp;
    expect(fc4B).toBeDefined();
    expect(fc4B!.estimatedNetDamage).toBe(actualLoss4B);
  });

  it('5. [Audit f2c73365 M2-D P2] covers real strip_shield -> damage (with lethal on_break) and damage -> detonate_status AoE symmetry + liveAdapter parity', () => {
    const wait5 = makeSkill({
      id: 'test_m2d_wait5',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const stripThenDamageAoe = makeSkill({
      id: 'test_m2d_strip_then_dmg_aoe',
      element: 'earth',
      target: 'enemy_all',
      effect: 'damage',
      power: 40,
      effects: [
        { kind: 'strip_shield', power: 20 },
        { kind: 'damage', power: 40 },
      ],
    });
    const lethalOnBreak = makeSkill({
      id: 'test_m2d_lethal_on_break',
      element: 'earth',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 80,
      effects: [{ kind: 'damage', power: 80 }],
    });
    const dmgThenDetonateAoe = makeSkill({
      id: 'test_m2d_dmg_then_detonate_aoe',
      element: 'earth',
      target: 'enemy_all',
      effect: 'damage',
      power: 35,
      effects: [
        { kind: 'damage', power: 35 },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', consumeAll: true, powerPerStack: 20, bonusEffect: 'damage' },
      ],
    });
    const benchEnterShield5 = makeSkill({
      id: 'test_m2d_enter_shield5',
      element: 'earth',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 35,
      effects: [{ kind: 'shield', power: 35 }],
    });
    const pack5 = withCustomSkills([
      wait5,
      stripThenDamageAoe,
      lethalOnBreak,
      dmgThenDetonateAoe,
      benchEnterShield5,
    ]);

    // 5A. strip_shield -> damage where strip_shield on front slot 0 triggers lethal on_break killing front slot 0:
    // Back slot 1's shield strip break MUST be deferred until after damage + promotion, and damage MUST still hit slot 1 at 0.6x backrow BEFORE on_enter +35 shield!
    const f5A = makeUnit({
      uid: 'a5a_front',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 8,
      maxHp: 120,
      shield: 5,
      def: 6,
      spd: 5,
      skillIds: [wait5.id],
    });
    const b5A = makeUnit({
      uid: 'a5a_back',
      speciesId: 'seal_stele',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 5,
      def: 6,
      spd: 6,
      skillIds: [wait5.id, benchEnterShield5.id],
    });
    const foe5A = makeUnit({
      uid: 'foe5a_strip',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 300,
      maxHp: 300,
      atk: 28,
      def: 6,
      spd: 25,
      skillIds: [stripThenDamageAoe.id, lethalOnBreak.id],
    });
    const run5ABase = makeBattleRun({ party: [f5A, b5A], activeIndex: 0, enemies: [foe5A] });
    const run5A: RunState = {
      ...run5ABase,
      battle: {
        ...run5ABase.battle!,
        enemyIntents: buildEnemyIntents(
          [foe5A],
          f5A,
          run5ABase.battle!.turn,
          pack5,
          run5ABase.battle!.skillCooldowns,
          2,
          [f5A, b5A],
        ),
      },
    };
    const next5A = step(run5A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack5);
    const dmgBack5AIdx = next5A.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === stripThenDamageAoe.id && e.targetUid === 'a5a_back',
    );
    const switch5AIdx = next5A.lastEvents.findIndex((e) => e.type === 'active_switched');
    const breakOnBack5AIdx = next5A.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === lethalOnBreak.id && e.targetUid === 'a5a_back',
    );
    expect(dmgBack5AIdx).toBeGreaterThanOrEqual(0);
    expect(switch5AIdx).toBeGreaterThan(dmgBack5AIdx);
    expect(breakOnBack5AIdx).toBeGreaterThan(switch5AIdx);
    const dmgBack5AEv = next5A.lastEvents[dmgBack5AIdx];
    if (dmgBack5AEv?.type === 'attack_resolved') {
      // Backrow shield was already stripped by effect 1, and replacement on_enter (+35 shield) hasn't fired yet!
      expect(dmgBack5AEv.blockedByShield).toBe(0);
    }
    const breakOnBack5AEv = next5A.lastEvents[breakOnBack5AIdx];
    if (breakOnBack5AEv?.type === 'attack_resolved') {
      // Delayed on_break strikes AFTER on_enter +35 shield!
      expect(breakOnBack5AEv.blockedByShield).toBeGreaterThan(0);
    }
    // Verify liveAdapter switchForecast 1:1 parity on strip_shield -> damage lethal on_break path
    const vm5A = projectRunStateToViewModel(run5A, { content: pack5 });
    const fc5A = vm5A.party[1]?.switchForecast;
    const afterSwitch5A = step(run5A, { type: 'switch_active', memberIndex: 1 }, pack5);
    expect(fc5A).toBeDefined();
    expect(fc5A!.estimatedNetDamage).toBe(b5A.hp - afterSwitch5A.party.members[1]!.hp);

    // 5B. damage -> detonate_status AoE: front slot 0 breaks+faints on effect 1 (damage),
    // back slot 1 (with corrode: 2) MUST still receive effect 2 (detonate_status) at 0.6x backrow BEFORE promotion & on_enter +35 shield!
    const build5B = (frontShield: number): RunState =>
      makeBattleRun({
        party: [
          makeUnit({ uid: 'a5b_front', speciesId: 'seal_stele', row: 'front', hp: 5, maxHp: 120, shield: frontShield, def: 6, spd: 5, skillIds: [wait5.id] }),
          makeUnit({
            uid: 'a5b_back',
            speciesId: 'seal_stele',
            row: 'back',
            hp: 200,
            maxHp: 200,
            shield: 0,
            def: 6,
            spd: 5,
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
            skillIds: [wait5.id, benchEnterShield5.id],
          }),
        ],
        activeIndex: 0,
        enemies: [
          makeUnit({ uid: 'foe5b_det', speciesId: 'seal_stele', row: 'front', hp: 300, maxHp: 300, atk: 28, def: 6, spd: 25, skillIds: [dmgThenDetonateAoe.id] }),
        ],
      });
    const next5BUnshielded = step(build5B(0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack5);
    const next5BShielded = step(build5B(4), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack5);
    const backHits5BUnsh = next5BUnshielded.lastEvents.filter(
      (e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> =>
        e.type === 'attack_resolved' && e.skillId === dmgThenDetonateAoe.id && e.targetUid === 'a5b_back',
    );
    const backHits5BSh = next5BShielded.lastEvents.filter(
      (e): e is Extract<typeof e, { readonly type: 'attack_resolved' }> =>
        e.type === 'attack_resolved' && e.skillId === dmgThenDetonateAoe.id && e.targetUid === 'a5b_back',
    );
    expect(backHits5BSh).toHaveLength(2);
    expect(backHits5BUnsh).toHaveLength(2);
    // Both damage & detonate_status match unshielded backrow 0.6x damage with 0 blockedByShield!
    expect(backHits5BSh[0]!.damage).toBe(backHits5BUnsh[0]!.damage);
    expect(backHits5BSh[1]!.damage).toBe(backHits5BUnsh[1]!.damage);
    expect(backHits5BSh[1]!.blockedByShield).toBe(0);
    const detHitIdx = next5BShielded.lastEvents.lastIndexOf(backHits5BSh[1]!);
    const switch5BIdx = next5BShielded.lastEvents.findIndex((e) => e.type === 'active_switched');
    expect(switch5BIdx).toBeGreaterThan(detHitIdx);
  });
});
