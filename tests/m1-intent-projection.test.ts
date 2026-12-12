import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {},
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { PALETTE, withAlpha } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type AffixDef,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type EnemyIntent,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { EnemyIntentView } from '../src/ui/viewModel';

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
    hp: overrides.hp ?? 100,
    maxHp: overrides.maxHp ?? 100,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 10,
    charge: overrides.charge ?? 2,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 10,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function makeBattleRun(opts: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyIntents: readonly EnemyIntent[];
  readonly isBoss?: boolean;
  readonly enemyEnrageStacks?: number;
  readonly bossState?: BossBattleState;
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly turn?: number;
  readonly floor?: number;
  readonly encounterId?: string;
  readonly relics?: readonly RelicInstance[];
  readonly triggeredOnceKeys?: readonly string[];
}): RunState {
  const base = createRun(20261209, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const firstLivingFoe = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? base.floor,
    phase: 'battle',
    relics: opts.relics ?? base.relics,
    party: {
      ...base.party,
      members: opts.party,
      activeIndex: opts.activeIndex ?? 0,
    },
    battle: {
      encounterId: opts.encounterId ?? (opts.isBoss ? 'enc_f3_boss_abyss' : 'enc_test_m1'),
      isBoss: opts.isBoss ?? false,
      turn: opts.turn ?? 2,
      enemies: opts.enemies,
      enemyIntents: opts.enemyIntents,
      enemyEnrageStacks: opts.enemyEnrageStacks ?? 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: opts.skillCooldowns ?? {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLivingFoe?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 10,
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
      ...(opts.bossState !== undefined ? { bossState: opts.bossState } : {}),
      ...(opts.triggeredOnceKeys !== undefined
        ? { triggeredOnceKeys: opts.triggeredOnceKeys }
        : {}),
    },
  };
}

function makeBossCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: overrides.ultimateId ?? 'abyss_deluge',
    element: overrides.element ?? 'water',
    targetRow: overrides.targetRow ?? 'all',
    basePower: overrides.basePower ?? 180,
    pierceShield: overrides.pierceShield ?? false,
    remainingTurns: overrides.remainingTurns ?? 2,
    totalTurns: overrides.totalTurns ?? 2,
    interruptKinds: overrides.interruptKinds ?? ['shield_break', 'counter_element'],
    ...(overrides.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: overrides.interruptMinWeakness }
      : {}),
    backlashDamageBp: overrides.backlashDamageBp ?? 1200,
    backlashWeakness: overrides.backlashWeakness ?? 2,
    backlashVulnerable: overrides.backlashVulnerable ?? 2,
    ...(overrides.applyCorrode !== undefined ? { applyCorrode: overrides.applyCorrode } : {}),
    ...(overrides.applySeal !== undefined ? { applySeal: overrides.applySeal } : {}),
    ...(overrides.applyWeakness !== undefined ? { applyWeakness: overrides.applyWeakness } : {}),
    ...(overrides.applyVulnerable !== undefined ? { applyVulnerable: overrides.applyVulnerable } : {}),
    ...(overrides.applySelfEmber !== undefined ? { applySelfEmber: overrides.applySelfEmber } : {}),
  };
}

function makeBossState(overrides: Partial<BossBattleState> = {}): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid: overrides.bossUid ?? 'boss_0',
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 1,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge !== undefined ? overrides.charge : makeBossCharge(),
  };
}

describe('Phase 1 Slice 2B — A. Boss charging intent kind & timing clarity', () => {
  it('projects charging boss ultimate (remainingTurns > 1, estDmg = 0) as kind=charge with remainingTurns instead of shield', () => {
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', spd: 10 });
    const boss = makeUnit({
      uid: 'boss_0',
      speciesId: 'corrode_abyss',
      element: 'water',
      spd: 24,
      hp: 200,
      maxHp: 200,
      shield: 40,
    });
    const charge = makeBossCharge({
      ultimateId: 'abyss_deluge',
      remainingTurns: 2,
      totalTurns: 2,
      targetRow: 'all',
      pierceShield: false,
    });
    const run = makeBattleRun({
      party: [ally],
      enemies: [boss],
      isBoss: true,
      bossState: makeBossState({ bossUid: boss.uid, charge }),
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: charge.ultimateId,
          targetSide: 'player',
          targetRow: charge.targetRow,
          estimatedDamage: 0,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent).toBeDefined();
    expect(intent?.kind).toBe('charge');
    expect(intent?.remainingTurns).toBe(2);
    expect(intent?.label).toContain('剩余 2 回合');
    expect(intent?.label).not.toContain('本回合释放');
    expect(intent?.shortLabel).toBe('▲ 蓄力 · 渊潮覆坛');
    // Charging boss is deferred in turnOrder even with higher SPD, so actsFirst must NOT be set.
    expect(intent?.actsFirst).toBeUndefined();
  });

  it('distinguishes release-turn boss ultimate (remainingTurns = 1) with 本回合释放 and remainingTurns = 1', () => {
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', spd: 10 });
    const boss = makeUnit({
      uid: 'boss_0',
      speciesId: 'ember_kiln',
      element: 'earth',
      spd: 20,
      hp: 200,
      maxHp: 200,
    });
    const charge = makeBossCharge({
      ultimateId: 'kiln_inferno',
      element: 'earth',
      remainingTurns: 1,
      totalTurns: 2,
      targetRow: 'all',
      pierceShield: true,
      applyVulnerable: 2,
    });
    const run = makeBattleRun({
      party: [ally],
      enemies: [boss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        charge,
      }),
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: charge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 38,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent).toBeDefined();
    expect(intent?.kind).toBe('sweep');
    expect(intent?.remainingTurns).toBe(1);
    expect(intent?.label).toContain('群攻穿盾');
    expect(intent?.label).toContain('本回合释放');
    expect(intent?.label).toContain('易伤');
    expect(intent?.label).not.toContain('剩余');
    expect(intent?.shortLabel).toContain('穿盾群攻');
    expect(intent?.actsFirst).toBeUndefined();
  });

  it('handles remainingTurns = 3 and estDmg = 0 with remainingTurns = 1 cleanly under kind=charge', () => {
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave' });
    const boss = makeUnit({ uid: 'boss_0', speciesId: 'corrode_abyss' });

    const rem3Run = makeBattleRun({
      party: [ally],
      enemies: [boss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: boss.uid,
        charge: makeBossCharge({ remainingTurns: 3, totalTurns: 3 }),
      }),
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'abyss_deluge',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 0,
        },
      ],
    });
    const rem3Intent = projectRunStateToViewModel(rem3Run, { content: CONTENT_PACK }).battle?.enemyIntents?.[0];
    expect(rem3Intent?.kind).toBe('charge');
    expect(rem3Intent?.remainingTurns).toBe(3);
    expect(rem3Intent?.label).toContain('剩余 3 回合');

    const rem1ZeroDmgRun = makeBattleRun({
      party: [ally],
      enemies: [boss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: boss.uid,
        charge: makeBossCharge({ remainingTurns: 1, totalTurns: 2 }),
      }),
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'abyss_deluge',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 0,
        },
      ],
    });
    const rem1ZeroIntent = projectRunStateToViewModel(rem1ZeroDmgRun, { content: CONTENT_PACK }).battle?.enemyIntents?.[0];
    expect(rem1ZeroIntent?.kind).toBe('charge');
    expect(rem1ZeroIntent?.remainingTurns).toBe(1);
    expect(rem1ZeroIntent?.label).toContain('本回合释放');
  });
});

describe('Phase 1 Slice 2B — B. Regular enemy intent details & actsFirst initiative', () => {
  it('surfaces multi-hit (×2 / ×3), pierceShield (穿盾), and all 6 hostile status tags without leaking self statuses', () => {
    const allyFront = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', row: 'front', spd: 20 });
    const allyBack = makeUnit({ uid: 'ally_1', speciesId: 'corrode_moss', row: 'back', spd: 12 });

    const foeBell = makeUnit({ uid: 'foe_bell', speciesId: 'echo_eave', spd: 10 }); // echo_bell: ×2 + echo
    const foeFlute = makeUnit({ uid: 'foe_flute', speciesId: 'echo_eave', spd: 10 }); // echo_flute: ×3 + echo
    const foeFurnace = makeUnit({ uid: 'foe_furnace', speciesId: 'ember_kiln', spd: 10 }); // ember_furnace: pierceShield + vulnerable (+ self ember)
    const foeShackle = makeUnit({ uid: 'foe_shackle', speciesId: 'seal_jade', spd: 10 }); // seal_shackle: charge_lock + seal
    const foeMiasma = makeUnit({ uid: 'foe_miasma', speciesId: 'corrode_abyss', spd: 10 }); // corrode_miasma: corrode + weakness

    const run = makeBattleRun({
      party: [allyFront, allyBack],
      enemies: [foeBell, foeFlute, foeFurnace, foeShackle, foeMiasma],
      enemyIntents: [
        { actorUid: foeBell.uid, skillId: 'echo_bell', targetSide: 'player', targetRow: 'back', estimatedDamage: 14 },
        { actorUid: foeFlute.uid, skillId: 'echo_flute', targetSide: 'player', targetRow: 'front', estimatedDamage: 15 },
        { actorUid: foeFurnace.uid, skillId: 'ember_furnace', targetSide: 'player', targetRow: 'front', estimatedDamage: 24 },
        { actorUid: foeShackle.uid, skillId: 'seal_shackle', targetSide: 'player', targetRow: 'front', estimatedDamage: 19 },
        { actorUid: foeMiasma.uid, skillId: 'corrode_miasma', targetSide: 'player', targetRow: 'all', estimatedDamage: 18 },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const intents = vm.battle?.enemyIntents ?? [];
    expect(intents).toHaveLength(5);

    // ×2 + 鸣
    expect(intents[0]?.label).toContain('×2');
    expect(intents[0]?.label).toContain('鸣');
    expect(intents[0]?.shortLabel).toContain('×2');
    expect(intents[0]?.shortLabel).toContain('鸣');

    // ×3 + 鸣
    expect(intents[1]?.label).toContain('×3');
    expect(intents[1]?.label).toContain('鸣');
    expect(intents[1]?.shortLabel).toContain('×3');

    // 穿盾 + 易伤 (and NOT self-only 烬)
    expect(intents[2]?.label).toContain('穿盾');
    expect(intents[2]?.label).toContain('易伤');
    expect(intents[2]?.label).not.toContain('烬');
    expect(intents[2]?.shortLabel).toContain('穿盾');
    expect(intents[2]?.shortLabel).toContain('易伤');

    // 封能 + 印
    expect(intents[3]?.label).toContain('封能');
    expect(intents[3]?.label).toContain('印');
    expect(intents[3]?.shortLabel).toContain('封能');
    expect(intents[3]?.shortLabel).toContain('印');

    // 蚀 + 弱
    expect(intents[4]?.label).toContain('蚀');
    expect(intents[4]?.label).toContain('弱');
    expect(intents[4]?.shortLabel).toContain('蚀');
    expect(intents[4]?.shortLabel).toContain('弱');
  });

  it('surfaces shield/heal amounts scaled by actor.powerScaleBp and scope (全体 vs 自身), falling back gracefully without actor', () => {
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', spd: 20 });
    const foeShield = makeUnit({
      uid: 'foe_shield',
      speciesId: 'seal_jade',
      spd: 10,
      powerScaleBp: 15000, // seal_bulwark shield 22 * 1.5 = 33
    });
    const foeHeal = makeUnit({
      uid: 'foe_heal',
      speciesId: 'echo_eave',
      spd: 10,
      powerScaleBp: 10000, // echo_lullaby heal 16 (ally_all)
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeShield, foeHeal],
      enemyIntents: [
        { actorUid: foeShield.uid, skillId: 'seal_bulwark', targetSide: 'player', targetRow: 'front', estimatedDamage: 0 },
        { actorUid: foeHeal.uid, skillId: 'echo_lullaby', targetSide: 'enemy', targetRow: 'all', estimatedDamage: 0 },
        // Ghost actorUid (no matching actor in battle.enemies) -> must gracefully omit number without NaN/0
        { actorUid: 'ghost_shield_uid', skillId: 'seal_bulwark', targetSide: 'enemy', targetRow: 'front', estimatedDamage: 0 },
        { actorUid: 'ghost_heal_uid', skillId: 'echo_lullaby', targetSide: 'enemy', targetRow: 'all', estimatedDamage: 0 },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const intents = vm.battle?.enemyIntents ?? [];
    expect(intents).toHaveLength(4);

    // Shield self + scaled 33 + attached 印
    expect(intents[0]?.kind).toBe('shield');
    expect(intents[0]?.label).toContain('自身');
    expect(intents[0]?.label).toContain('33');
    expect(intents[0]?.label).toContain('印');
    expect(intents[0]?.shortLabel).toContain('自身');
    expect(intents[0]?.shortLabel).toContain('33');

    // Heal all + 16
    expect(intents[1]?.kind).toBe('heal');
    expect(intents[1]?.label).toContain('全体');
    expect(intents[1]?.label).toContain('16');
    expect(intents[1]?.shortLabel).toContain('全体');
    expect(intents[1]?.shortLabel).toContain('16');

    // Missing actor: graceful fallback, scope preserved, never NaN or 0
    expect(intents[2]?.kind).toBe('shield');
    expect(intents[2]?.label).toContain('自身');
    expect(intents[2]?.label).not.toContain('NaN');
    expect(intents[2]?.label).not.toMatch(/[+＋]0|\b0\b/);
    expect(intents[2]?.shortLabel).not.toContain('NaN');
    expect(intents[2]?.shortLabel).not.toMatch(/[+＋]0|盾0/);

    expect(intents[3]?.kind).toBe('heal');
    expect(intents[3]?.label).toContain('全体');
    expect(intents[3]?.label).not.toContain('NaN');
    expect(intents[3]?.label).not.toMatch(/[+＋]0|\b0\b/);
    expect(intents[3]?.shortLabel).not.toContain('NaN');
    expect(intents[3]?.shortLabel).not.toMatch(/[+＋]0|回0/);
  });

  it('sets actsFirst=true strictly for enemies ahead of the first living ally in turnOrder, including boss and enraged turns', () => {
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave', spd: 12 });
    const fastFoe = makeUnit({ uid: 'foe_fast', speciesId: 'corrode_moss', spd: 18 });
    const tiedFoe = makeUnit({ uid: 'foe_tied', speciesId: 'seal_jade', spd: 12 });
    const slowFoe = makeUnit({ uid: 'foe_slow', speciesId: 'ember_candle', spd: 8 });

    // Boss + enraged turn: top rail shows 镇守 / 激怒, but fast boss & fast escort MUST still carry actsFirst & 先手
    const bossEnragedRun = makeBattleRun({
      party: [ally],
      enemies: [fastFoe, tiedFoe, slowFoe],
      isBoss: true,
      enemyEnrageStacks: 2,
      bossState: makeBossState({ bossUid: fastFoe.uid, charge: null }),
      enemyIntents: [
        { actorUid: fastFoe.uid, skillId: 'corrode_spore', targetSide: 'player', targetRow: 'front', estimatedDamage: 14 },
        { actorUid: tiedFoe.uid, skillId: 'seal_etch', targetSide: 'player', targetRow: 'front', estimatedDamage: 12 },
        { actorUid: slowFoe.uid, skillId: 'ember_kindle', targetSide: 'player', targetRow: 'front', estimatedDamage: 10 },
      ],
    });
    const vm = projectRunStateToViewModel(bossEnragedRun, { content: CONTENT_PACK });
    const intents = vm.battle?.enemyIntents ?? [];
    expect(intents[0]?.actsFirst).toBe(true);
    expect(intents[0]?.label).toContain('先手');
    expect(intents[0]?.shortLabel).toContain('先手');

    // Tied SPD loses to ally; slower SPD acts after ally
    expect(intents[1]?.actsFirst).toBeUndefined();
    expect(intents[1]?.label).not.toContain('先手');
    expect(intents[2]?.actsFirst).toBeUndefined();
    expect(intents[2]?.label).not.toContain('先手');

    // Forced switch (active ally fainted): no enemy acts this turn -> actsFirst must NOT be set
    const forcedRun = makeBattleRun({
      party: [{ ...ally, hp: 0 }, makeUnit({ uid: 'ally_1', speciesId: 'corrode_moss', row: 'back', spd: 5 })],
      activeIndex: 0,
      enemies: [fastFoe],
      enemyIntents: [
        { actorUid: fastFoe.uid, skillId: 'corrode_spore', targetSide: 'player', targetRow: 'front', estimatedDamage: 14 },
      ],
    });
    const forcedVm = projectRunStateToViewModel(forcedRun, { content: CONTENT_PACK });
    expect(forcedVm.battle?.enemyIntents?.[0]?.actsFirst).toBeUndefined();

    // Charging boss (SPD 99) is deferred, while fast escort add (SPD 18 > ally 12) still gets actsFirst=true
    const chargingBoss = makeUnit({ uid: 'boss_chg', speciesId: 'corrode_abyss', spd: 99, hp: 200, maxHp: 200 });
    const escortFast = makeUnit({ uid: 'escort_fast', speciesId: 'corrode_moss', row: 'back', spd: 18 });
    const chargingWithFastEscort = makeBattleRun({
      party: [ally],
      enemies: [chargingBoss, escortFast],
      isBoss: true,
      bossState: makeBossState({
        bossUid: chargingBoss.uid,
        charge: makeBossCharge({ remainingTurns: 2, totalTurns: 2 }),
      }),
      enemyIntents: [
        { actorUid: chargingBoss.uid, skillId: 'abyss_deluge', targetSide: 'player', targetRow: 'all', estimatedDamage: 0 },
        { actorUid: escortFast.uid, skillId: 'corrode_spore', targetSide: 'player', targetRow: 'front', estimatedDamage: 12 },
      ],
    });
    const chgEscortIntents = projectRunStateToViewModel(chargingWithFastEscort, { content: CONTENT_PACK }).battle?.enemyIntents ?? [];
    expect(chgEscortIntents[0]?.kind).toBe('charge');
    expect(chgEscortIntents[0]?.actsFirst).toBeUndefined();
    expect(chgEscortIntents[1]?.actsFirst).toBe(true);
    expect(chgEscortIntents[1]?.label).toContain('先手');
  });
});

describe('Phase 1 Slice 2B — C. Skill [J]/[K]/[L] & bench switch boss-charge interrupt projection', () => {
  it('marks interruptsBossCharge accurately for counter_element and ignores non-damage or uncastable skills', () => {
    const ally = makeUnit({
      uid: 'ally_0',
      speciesId: 'echo_eave',
      element: 'water',
      charge: 2,
      // echo_ripple (water damage -> interrupts fire boss), echo_lullaby (water heal -> no hit -> must NOT interrupt),
      // corrode_miasma (water damage, cost 2 charge -> interrupts when castable, NOT when on cooldown / low charge)
      skillIds: ['echo_ripple', 'echo_lullaby', 'corrode_miasma'],
    });
    const fireBoss = makeUnit({
      uid: 'boss_0',
      speciesId: 'ember_kiln',
      element: 'fire',
      hp: 200,
      maxHp: 200,
    });
    const charge = makeBossCharge({
      ultimateId: 'kiln_inferno',
      element: 'fire',
      interruptKinds: ['counter_element'],
    });

    const castableRun = makeBattleRun({
      party: [ally],
      enemies: [fireBoss],
      isBoss: true,
      bossState: makeBossState({ archetypeId: 'f3_kiln', bossUid: fireBoss.uid, charge }),
      enemyIntents: [],
    });
    const skills = projectRunStateToViewModel(castableRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(skills[0]?.id).toBe('echo_ripple');
    expect(skills[0]?.interruptsBossCharge).toBe(true);
    expect(skills[0]?.interruptReason).toBeTruthy();

    // Water heal does NOT deal damage to boss -> must NOT mark interrupt
    expect(skills[1]?.id).toBe('echo_lullaby');
    expect(skills[1]?.interruptsBossCharge).toBeUndefined();

    // Castable AoE water skill interrupts
    expect(skills[2]?.id).toBe('corrode_miasma');
    expect(skills[2]?.interruptsBossCharge).toBe(true);

    // When corrode_miasma is uncastable (charge = 0), interruptsBossCharge must NOT be set
    const lowChargeRun = makeBattleRun({
      party: [{ ...ally, charge: 0 }],
      enemies: [fireBoss],
      isBoss: true,
      bossState: makeBossState({ archetypeId: 'f3_kiln', bossUid: fireBoss.uid, charge }),
      enemyIntents: [],
    });
    const lowChargeSkills = projectRunStateToViewModel(lowChargeRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(lowChargeSkills[2]?.castable).toBe(false);
    expect(lowChargeSkills[2]?.interruptsBossCharge).toBeUndefined();

    // When boss is NOT charging, no skill marks interruptsBossCharge
    const noChargeRun = makeBattleRun({
      party: [ally],
      enemies: [fireBoss],
      isBoss: true,
      bossState: makeBossState({ archetypeId: 'f3_kiln', bossUid: fireBoss.uid, charge: null }),
      enemyIntents: [],
    });
    const noChargeSkills = projectRunStateToViewModel(noChargeRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(noChargeSkills.every((s) => s.interruptsBossCharge === undefined)).toBe(true);
  });

  it('marks interruptsBossCharge accurately for shield_break, min_weakness, charge_lock, and clear_adds', () => {
    // 1. shield_break: breaks 20 shield vs cannot break 80 shield vs piercing ignores shield vs 0 shield
    const breakerAlly = makeUnit({
      uid: 'ally_0',
      speciesId: 'corrode_moss',
      atk: 24,
      charge: 2,
      skillIds: ['corrode_dissolve', 'ember_furnace', 'basic_strike'],
    });
    const shieldedBoss = makeUnit({
      uid: 'boss_0',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 200,
      maxHp: 200,
      shield: 20,
      def: 10,
    });
    const breakCharge = makeBossCharge({ interruptKinds: ['shield_break'] });
    const breakRun = makeBattleRun({
      party: [breakerAlly],
      enemies: [shieldedBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: breakCharge }),
      enemyIntents: [],
    });
    const breakSkills = projectRunStateToViewModel(breakRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(breakSkills[0]?.id).toBe('corrode_dissolve');
    expect(breakSkills[0]?.interruptsBossCharge).toBe(true);
    expect(breakSkills[0]?.interruptReason).toBeTruthy();
    // Piercing skill does NOT strip/reduce shield -> must NOT mark shield_break
    expect(breakSkills[1]?.id).toBe('ember_furnace');
    expect(breakSkills[1]?.interruptsBossCharge).toBeUndefined();

    // If boss shield is already 0, shield_break CANNOT trigger
    const zeroShieldRun = makeBattleRun({
      party: [breakerAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: breakCharge }),
      enemyIntents: [],
    });
    const zeroShieldSkills = projectRunStateToViewModel(zeroShieldRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(zeroShieldSkills[0]?.interruptsBossCharge).toBeUndefined();

    // 2. min_weakness (required = 2): 0+1=1 (NO), 1+1=2 (YES), 2+0 (NO), 5+1 at cap (YES)
    const weakAlly = makeUnit({
      uid: 'ally_0',
      speciesId: 'corrode_moss',
      charge: 2,
      skillIds: ['corrode_miasma', 'basic_strike'],
    });
    const weakCharge = makeBossCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 });

    const weak0Run = makeBattleRun({
      party: [weakAlly],
      enemies: [{ ...shieldedBoss, shield: 0, weakness: 0 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: weakCharge }),
      enemyIntents: [],
    });
    expect(projectRunStateToViewModel(weak0Run, { content: CONTENT_PACK }).battle?.activeSkills?.[0]?.interruptsBossCharge).toBeUndefined();

    const weak1Run = makeBattleRun({
      party: [weakAlly],
      enemies: [{ ...shieldedBoss, shield: 0, weakness: 1 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: weakCharge }),
      enemyIntents: [],
    });
    const weak1Skills = projectRunStateToViewModel(weak1Run, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(weak1Skills[0]?.interruptsBossCharge).toBe(true);
    expect(weak1Skills[1]?.interruptsBossCharge).toBeUndefined();

    const weak2Run = makeBattleRun({
      party: [weakAlly],
      enemies: [{ ...shieldedBoss, shield: 0, weakness: 2 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: weakCharge }),
      enemyIntents: [],
    });
    // basic_strike does NOT apply weakness -> must NOT interrupt even when boss already has 2 weakness!
    expect(projectRunStateToViewModel(weak2Run, { content: CONTENT_PACK }).battle?.activeSkills?.[1]?.interruptsBossCharge).toBeUndefined();

    const weak5Run = makeBattleRun({
      party: [weakAlly],
      enemies: [{ ...shieldedBoss, shield: 0, weakness: 5 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: weakCharge }),
      enemyIntents: [],
    });
    // At cap 5, weakness-applying skill STILL triggers per combat.ts:4840
    expect(projectRunStateToViewModel(weak5Run, { content: CONTENT_PACK }).battle?.activeSkills?.[0]?.interruptsBossCharge).toBe(true);

    // 3. charge_lock: seal_shackle hits boss -> YES; hits back add via Tab -> NO
    const lockAlly = makeUnit({
      uid: 'ally_0',
      speciesId: 'seal_jade',
      charge: 2,
      skillIds: ['seal_shackle', 'basic_strike'],
    });
    const backAdd = makeUnit({
      uid: 'add_0',
      speciesId: 'corrode_moss',
      row: 'back',
      hp: 8,
      maxHp: 40,
      def: 2,
    });
    const lockCharge = makeBossCharge({ interruptKinds: ['charge_lock'] });
    const lockRun = makeBattleRun({
      party: [lockAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, backAdd],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: lockCharge }),
      enemyIntents: [],
    });
    const lockSkillsOnBoss = projectRunStateToViewModel(lockRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(lockSkillsOnBoss[0]?.interruptsBossCharge).toBe(true);
    expect(lockSkillsOnBoss[1]?.interruptsBossCharge).toBeUndefined();

    const lockSkillsOnAdd = projectRunStateToViewModel(lockRun, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    }).battle?.activeSkills ?? [];
    expect(lockSkillsOnAdd[0]?.interruptsBossCharge).toBeUndefined();

    // 4. clear_adds: back-row snipe kills sole low-HP add -> YES; single-target front hit on boss -> NO; 2 adds -> single kill NO
    const clearAlly = makeUnit({
      uid: 'ally_0',
      speciesId: 'echo_eave',
      atk: 30,
      charge: 2,
      skillIds: ['echo_bell', 'basic_strike'],
    });
    const clearCharge = makeBossCharge({ interruptKinds: ['clear_adds'] });
    const clearOneAddRun = makeBattleRun({
      party: [clearAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, backAdd],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: clearCharge }),
      enemyIntents: [],
    });
    const clearOneSkills = projectRunStateToViewModel(clearOneAddRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(clearOneSkills[0]?.id).toBe('echo_bell');
    expect(clearOneSkills[0]?.interruptsBossCharge).toBe(true);
    expect(clearOneSkills[1]?.id).toBe('basic_strike');
    expect(clearOneSkills[1]?.interruptsBossCharge).toBeUndefined();

    // With 2 living adds, killing only 1 back add must NOT mark clear_adds
    const backAdd2 = makeUnit({ uid: 'add_1', speciesId: 'corrode_moss', row: 'back', hp: 30, maxHp: 40 });
    const clearTwoAddsRun = makeBattleRun({
      party: [clearAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, backAdd, backAdd2],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: clearCharge }),
      enemyIntents: [],
    });
    const clearTwoSkills = projectRunStateToViewModel(clearTwoAddsRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    expect(clearTwoSkills[0]?.interruptsBossCharge).toBeUndefined();
  });

  it('marks switchForecast.interruptsBossCharge ONLY for on_enter interrupt (入场打断) or forced switch with interrupt skill (上场可打断), never on normal rem=1 switch', () => {
    // Water boss charging with counter_element (earth counters water!)
    const waterBoss = makeUnit({
      uid: 'boss_0',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 240,
      maxHp: 240,
      shield: 40,
      def: 10,
      spd: 10,
    });
    const activeAlly = makeUnit({
      uid: 'ally_0',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'front',
      hp: 90,
      maxHp: 100,
      spd: 12,
      skillIds: ['ember_kindle'],
    });
    // Bench 1: has earth `on_enter` passive (`echo_toll`) -> interrupts water boss immediately on entry!
    const onEnterBench = makeUnit({
      uid: 'ally_1',
      speciesId: 'echo_chime',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 24,
      spd: 11,
      skillIds: ['echo_toll', 'basic_strike'],
    });
    // Bench 2: has earth ACTIVE skill (`seal_etch`), NO `on_enter` passive -> cannot interrupt on normal rem=1 switch!
    const activeSkillOnlyBench = makeUnit({
      uid: 'ally_2',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 24,
      spd: 11,
      charge: 2,
      skillIds: ['seal_etch'],
    });

    const rem1Charge = makeBossCharge({
      ultimateId: 'abyss_deluge',
      element: 'water',
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element'],
    });
    const normalRem1Run = makeBattleRun({
      party: [activeAlly, onEnterBench, activeSkillOnlyBench],
      activeIndex: 0,
      enemies: [waterBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: waterBoss.uid, charge: rem1Charge }),
      enemyIntents: [
        {
          actorUid: waterBoss.uid,
          skillId: rem1Charge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 34,
        },
      ],
    });

    const normalRem1Vm = projectRunStateToViewModel(normalRem1Run, { content: CONTENT_PACK });
    // Bench 1: on_enter earth AoE interrupts water boss -> 入场打断
    expect(normalRem1Vm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(normalRem1Vm.party[1]?.switchForecast?.interruptReason).toBe('入场打断');

    // Bench 2: normal switch on rem=1 with only an active earth skill MUST NOT be marked!
    expect(normalRem1Vm.party[2]?.switchForecast?.interruptsBossCharge).toBeUndefined();
    expect(normalRem1Vm.party[2]?.switchForecast?.interruptReason).toBeUndefined();

    // Parity verification against real sim step():
    const steppedOnEnter = step(normalRem1Run, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(steppedOnEnter.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
    const steppedActiveOnly = step(normalRem1Run, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(steppedActiveOnly.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

    // Forced switch (active ally hp = 0):
    // - bench 1 (`onEnterBench`) has `on_enter` passive (`echo_toll`) that interrupts immediately -> MUST be '入场打断' (not '上场可打断')!
    // - bench 2 (`activeSkillOnlyBench`) has no `on_enter`, only castable `seal_etch` -> '上场可打断'!
    const forcedSwitchRun = makeBattleRun({
      party: [{ ...activeAlly, hp: 0 }, onEnterBench, activeSkillOnlyBench],
      activeIndex: 0,
      enemies: [waterBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: waterBoss.uid, charge: rem1Charge }),
      enemyIntents: [
        {
          actorUid: waterBoss.uid,
          skillId: rem1Charge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 34,
        },
      ],
    });
    const forcedVm = projectRunStateToViewModel(forcedSwitchRun, { content: CONTENT_PACK });
    expect(forcedVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(forcedVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(forcedVm.party[1]?.switchForecast?.interruptReason).toBe('入场打断');
    expect(forcedVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(forcedVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(forcedVm.party[2]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(forcedVm.party[2]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(forcedVm.party[2]?.switchForecast?.interruptReason).toBe('上场可打断');

    // Parity verification against real sim step() for forced switch:
    const steppedForcedOnEnter = step(
      forcedSwitchRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(steppedForcedOnEnter.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      true,
    );
    expect(steppedForcedOnEnter.battle?.bossState?.charge).toBeNull();
    const steppedForcedActiveOnly = step(
      forcedSwitchRun,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(
      steppedForcedActiveOnly.lastEvents.some((e) => e.type === 'boss_charge_interrupted'),
    ).toBe(false);
    // Forced switch did not consume the turn, so casting `seal_etch` immediately interrupts the boss!
    const steppedForcedThenCast = step(
      steppedForcedActiveOnly,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(steppedForcedThenCast.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      true,
    );

    // Forced switch with a bench unit that ONLY has an `on_enter` passive (`echo_toll`) and NO active interrupt skill:
    // Must STILL surface `interruptsBossCharge: true, interruptReason: '入场打断'` and match real `step()`.
    const onEnterOnlyNoActiveBench = makeUnit({
      uid: 'ally_enter_only',
      speciesId: 'echo_chime',
      element: 'water',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 24,
      spd: 11,
      charge: 2,
      skillIds: ['echo_toll', 'echo_lullaby'],
    });
    const forcedEnterOnlyRun = makeBattleRun({
      party: [{ ...activeAlly, hp: 0 }, onEnterOnlyNoActiveBench],
      activeIndex: 0,
      enemies: [waterBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: waterBoss.uid, charge: rem1Charge }),
      enemyIntents: [
        {
          actorUid: waterBoss.uid,
          skillId: rem1Charge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 34,
        },
      ],
    });
    const forcedEnterOnlyVm = projectRunStateToViewModel(forcedEnterOnlyRun, {
      content: CONTENT_PACK,
    });
    expect(
      forcedEnterOnlyVm.party[1]?.skills?.every((s) => s.interruptsBossCharge === undefined),
    ).toBe(true);
    expect(forcedEnterOnlyVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(forcedEnterOnlyVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(forcedEnterOnlyVm.party[1]?.switchForecast?.interruptReason).toBe('入场打断');
    expect(forcedEnterOnlyVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    const steppedForcedEnterOnly = step(
      forcedEnterOnlyRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      steppedForcedEnterOnly.lastEvents.some((e) => e.type === 'boss_charge_interrupted'),
    ).toBe(true);

    // Forced switch `on_enter` shield_break interrupt parity with real `step()`
    const lowShieldBoss = makeUnit({
      uid: 'boss_low_shield',
      speciesId: 'corrode_abyss',
      element: 'earth',
      hp: 240,
      maxHp: 240,
      shield: 5,
      def: 8,
      spd: 10,
    });
    const forcedShieldBreakRun = makeBattleRun({
      party: [{ ...activeAlly, hp: 0 }, onEnterOnlyNoActiveBench],
      activeIndex: 0,
      enemies: [lowShieldBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: lowShieldBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'abyss_deluge',
          element: 'earth',
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['shield_break'],
        }),
      }),
      enemyIntents: [],
    });
    const forcedShieldBreakVm = projectRunStateToViewModel(forcedShieldBreakRun, {
      content: CONTENT_PACK,
    });
    expect(forcedShieldBreakVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(forcedShieldBreakVm.party[1]?.switchForecast?.interruptReason).toBe('入场打断');
    const steppedForcedShieldBreak = step(
      forcedShieldBreakRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      steppedForcedShieldBreak.lastEvents.some((e) => e.type === 'boss_charge_interrupted'),
    ).toBe(true);

    // Forced switch when bench 2's interrupt skill is on cooldown -> must NOT be marked!
    const forcedCdRun = makeBattleRun({
      party: [{ ...activeAlly, hp: 0 }, onEnterBench, activeSkillOnlyBench],
      activeIndex: 0,
      enemies: [waterBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: waterBoss.uid, charge: rem1Charge }),
      skillCooldowns: { [`${activeSkillOnlyBench.uid}:seal_etch`]: 2 },
      enemyIntents: [],
    });
    const forcedCdVm = projectRunStateToViewModel(forcedCdRun, { content: CONTENT_PACK });
    expect(forcedCdVm.party[2]?.switchForecast?.interruptsBossCharge).toBeUndefined();

    // Normal switch on rem=2 with only an active counter skill (no on_enter/EOT interrupt) MUST NOT be marked!
    const normalRem2Run = makeBattleRun({
      party: [activeAlly, onEnterBench, activeSkillOnlyBench],
      activeIndex: 0,
      enemies: [waterBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: waterBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          totalTurns: 2,
          interruptKinds: ['counter_element'],
        }),
      }),
      enemyIntents: [
        {
          actorUid: waterBoss.uid,
          skillId: 'abyss_deluge',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 0,
        },
      ],
    });
    const normalRem2Vm = projectRunStateToViewModel(normalRem2Run, { content: CONTENT_PACK });
    expect(normalRem2Vm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(normalRem2Vm.party[1]?.switchForecast?.interruptReason).toBe('入场打断');
    expect(normalRem2Vm.party[2]?.switchForecast?.interruptsBossCharge).toBeUndefined();

    // Phase-1 boss HP floor vs Final-phase lethal kill alignment with evaluateBossChargeInterrupt
    const nukeAlly = makeUnit({
      uid: 'ally_nuke',
      speciesId: 'seal_jade',
      element: 'earth',
      atk: 999,
      skillIds: ['seal_etch'],
    });
    const lowHpWaterBoss = makeUnit({
      uid: 'boss_low',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 10,
      maxHp: 200,
      def: 1,
    });
    const phase1ClampedRun = makeBattleRun({
      party: [nukeAlly],
      enemies: [lowHpWaterBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: lowHpWaterBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: rem1Charge,
      }),
      enemyIntents: [],
    });
    // Phase 1 boss clamps at phase threshold -> survives hit -> interrupts charge (parity with step())
    expect(
      projectRunStateToViewModel(phase1ClampedRun, { content: CONTENT_PACK }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBe(true);
    const steppedPhase1Clamp = step(
      phase1ClampedRun,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(steppedPhase1Clamp.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      true,
    );

    const finalPhaseKillRun = makeBattleRun({
      party: [nukeAlly],
      enemies: [lowHpWaterBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: lowHpWaterBoss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: rem1Charge,
      }),
      enemyIntents: [],
    });
    // Final phase lethal hit kills boss (hp -> 0) -> matches evaluateBossChargeInterrupt (interrupted: false)
    expect(
      projectRunStateToViewModel(finalPhaseKillRun, { content: CONTENT_PACK }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBeUndefined();
    const steppedFinalPhaseKill = step(
      finalPhaseKillRun,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(steppedFinalPhaseKill.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
  });

  it('matches real sim step() across all 5 use_skill boss-charge interrupt kinds', () => {
    // 1. counter_element
    const counterAlly = makeUnit({
      uid: 'ally_counter',
      speciesId: 'echo_eave',
      element: 'water',
      spd: 30,
      charge: 2,
      skillIds: ['echo_ripple', 'echo_lullaby', 'corrode_miasma'],
    });
    const fireBoss = makeUnit({
      uid: 'boss_fire',
      speciesId: 'ember_kiln',
      element: 'fire',
      spd: 10,
      hp: 200,
      maxHp: 200,
    });
    const counterRun = makeBattleRun({
      party: [counterAlly],
      enemies: [fireBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: fireBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          interruptKinds: ['counter_element'],
        }),
      }),
      enemyIntents: [],
    });
    const counterVmSkills =
      projectRunStateToViewModel(counterRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    for (const [idx, expected] of [
      [0, true],
      [1, false],
      [2, true],
    ] as const) {
      expect(Boolean(counterVmSkills[idx]?.interruptsBossCharge)).toBe(expected);
      const stepped = step(counterRun, { type: 'use_skill', skillIndex: idx }, CONTENT_PACK);
      expect(stepped.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(expected);
    }

    // 2. shield_break
    const breakerAlly = makeUnit({
      uid: 'ally_breaker',
      speciesId: 'corrode_moss',
      atk: 24,
      spd: 30,
      charge: 2,
      skillIds: ['corrode_dissolve', 'ember_furnace', 'basic_strike'],
    });
    const shieldedBoss = makeUnit({
      uid: 'boss_shield',
      speciesId: 'corrode_abyss',
      element: 'water',
      spd: 10,
      hp: 200,
      maxHp: 200,
      shield: 20,
      def: 10,
    });
    const breakCharge = makeBossCharge({ remainingTurns: 2, interruptKinds: ['shield_break'] });
    const breakRun = makeBattleRun({
      party: [breakerAlly],
      enemies: [shieldedBoss],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: breakCharge }),
      enemyIntents: [],
    });
    const breakVmSkills =
      projectRunStateToViewModel(breakRun, { content: CONTENT_PACK }).battle?.activeSkills ?? [];
    for (const [idx, expected] of [
      [0, true],
      [1, false],
    ] as const) {
      expect(Boolean(breakVmSkills[idx]?.interruptsBossCharge)).toBe(expected);
      const stepped = step(breakRun, { type: 'use_skill', skillIndex: idx }, CONTENT_PACK);
      expect(stepped.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(expected);
    }
    const zeroShieldRun = makeBattleRun({
      party: [breakerAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: breakCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(zeroShieldRun, { content: CONTENT_PACK }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBeUndefined();
    expect(
      step(zeroShieldRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(false);

    // 3. min_weakness (required = 2, including cap 5)
    const weakAlly = makeUnit({
      uid: 'ally_weak',
      speciesId: 'corrode_moss',
      spd: 30,
      charge: 2,
      skillIds: ['corrode_miasma', 'basic_strike'],
    });
    const weakCharge = makeBossCharge({
      remainingTurns: 2,
      interruptKinds: ['min_weakness'],
      interruptMinWeakness: 2,
    });
    for (const scenario of [
      { weakness: 0, skillIndex: 0, expected: false },
      { weakness: 1, skillIndex: 0, expected: true },
      { weakness: 2, skillIndex: 1, expected: false },
      { weakness: 5, skillIndex: 0, expected: true },
    ]) {
      const run = makeBattleRun({
        party: [weakAlly],
        enemies: [{ ...shieldedBoss, shield: 0, weakness: scenario.weakness }],
        isBoss: true,
        bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: weakCharge }),
        enemyIntents: [],
      });
      const vmSkill = projectRunStateToViewModel(run, { content: CONTENT_PACK }).battle
        ?.activeSkills?.[scenario.skillIndex];
      expect(Boolean(vmSkill?.interruptsBossCharge)).toBe(scenario.expected);
      const stepped = step(
        run,
        { type: 'use_skill', skillIndex: scenario.skillIndex },
        CONTENT_PACK,
      );
      expect(stepped.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
        scenario.expected,
      );
    }

    // 4. charge_lock
    const lockAlly = makeUnit({
      uid: 'ally_lock',
      speciesId: 'seal_jade',
      spd: 30,
      charge: 2,
      skillIds: ['seal_shackle', 'basic_strike'],
    });
    const lowHpAdd = makeUnit({
      uid: 'add_low',
      speciesId: 'corrode_moss',
      row: 'back',
      spd: 8,
      hp: 8,
      maxHp: 40,
      def: 2,
    });
    const lockRun = makeBattleRun({
      party: [lockAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, lowHpAdd],
      isBoss: true,
      bossState: makeBossState({
        bossUid: shieldedBoss.uid,
        charge: makeBossCharge({ remainingTurns: 2, interruptKinds: ['charge_lock'] }),
      }),
      enemyIntents: [],
    });
    // Target boss (index 0) -> interrupts
    expect(
      projectRunStateToViewModel(lockRun, { content: CONTENT_PACK, selectedTargetIndex: 0 }).battle
        ?.activeSkills?.[0]?.interruptsBossCharge,
    ).toBe(true);
    expect(
      step(lockRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(true);
    // Target back add (index 1) -> does NOT interrupt
    expect(
      projectRunStateToViewModel(lockRun, { content: CONTENT_PACK, selectedTargetIndex: 1 }).battle
        ?.activeSkills?.[0]?.interruptsBossCharge,
    ).toBeUndefined();
    expect(
      step(lockRun, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(false);

    // 5. clear_adds
    const clearAlly = makeUnit({
      uid: 'ally_clear',
      speciesId: 'echo_eave',
      atk: 30,
      spd: 30,
      charge: 2,
      skillIds: ['echo_bell', 'basic_strike'],
    });
    const clearCharge = makeBossCharge({ remainingTurns: 2, interruptKinds: ['clear_adds'] });
    const clearOneAddRun = makeBattleRun({
      party: [clearAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, lowHpAdd],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: clearCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(clearOneAddRun, { content: CONTENT_PACK }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBe(true);
    expect(
      step(clearOneAddRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(clearOneAddRun, { content: CONTENT_PACK }).battle?.activeSkills?.[1]
        ?.interruptsBossCharge,
    ).toBeUndefined();
    expect(
      step(clearOneAddRun, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(false);

    const add2 = makeUnit({
      uid: 'add_2',
      speciesId: 'corrode_moss',
      row: 'back',
      spd: 8,
      hp: 30,
      maxHp: 40,
    });
    const clearTwoAddsRun = makeBattleRun({
      party: [clearAlly],
      enemies: [{ ...shieldedBoss, shield: 0 }, lowHpAdd, add2],
      isBoss: true,
      bossState: makeBossState({ bossUid: shieldedBoss.uid, charge: clearCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(clearTwoAddsRun, { content: CONTENT_PACK }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBeUndefined();
    expect(
      step(clearTwoAddsRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(false);
  });

  it('projects echo_wall enemy intent as 自身 (self-shield) rather than 全体 and matches real sim step()', () => {
    const ally = makeUnit({
      uid: 'ally_0',
      speciesId: 'echo_eave',
      spd: 10,
      charge: 2,
      skillIds: ['echo_lullaby'],
    });
    const foeWall = makeUnit({
      uid: 'foe_wall',
      speciesId: 'echo_eave',
      row: 'front',
      spd: 25,
      charge: 2,
      shield: 0,
      powerScaleBp: 10000,
      skillIds: ['echo_wall'],
    });
    const foePartner = makeUnit({
      uid: 'foe_partner',
      speciesId: 'corrode_moss',
      row: 'back',
      spd: 5,
      shield: 0,
      skillIds: ['basic_strike'],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeWall, foePartner],
      enemyIntents: [
        {
          actorUid: foeWall.uid,
          skillId: 'echo_wall',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 0,
        },
        {
          actorUid: foePartner.uid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const wallIntent = vm.battle?.enemyIntents?.[0];
    expect(wallIntent?.kind).toBe('shield');
    expect(wallIntent?.label).toContain('自身 +6');
    expect(wallIntent?.label).toContain('+1弱');
    expect(wallIntent?.label).not.toContain('全体');
    expect(wallIntent?.shortLabel).toContain('自身盾+6');
    expect(wallIntent?.shortLabel).not.toContain('全体');

    // Real sim step() parity: ONLY foeWall gains shield (+6), foePartner stays at 0 shield!
    const afterStep = step(run, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const wallAfter = afterStep.battle?.enemies.find((e) => e.uid === foeWall.uid);
    const partnerAfter = afterStep.battle?.enemies.find((e) => e.uid === foePartner.uid);
    expect(wallAfter?.shield).toBe(6);
    expect(partnerAfter?.shield).toBe(0);

    // Also verify the native intent generated by buildEnemyIntents for next turn projects as 自身!
    const nextVm = projectRunStateToViewModel(afterStep, { content: CONTENT_PACK });
    const nextWallIntent = nextVm.battle?.enemyIntents?.find((i) => i.actorUid === foeWall.uid);
    expect(nextWallIntent?.kind).toBe('shield');
    expect(nextWallIntent?.label).toContain('自身 +6');
    expect(nextWallIntent?.label).not.toContain('全体');
  });

  it('clamps multi-hit intent count to 1..10, treats apply_status target=undefined as target, and surfaces detonate_status weakness', () => {
    const customHighHitsAndDefaultTarget: SkillDef = {
      id: 'test_high_hits_default_target',
      name: '狂岚连击',
      description: '测试多段上限与默认目标状态',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 5, hits: 25 },
        { kind: 'apply_status', statusId: 'corrode', stacks: 2 } as unknown as NonNullable<
          SkillDef['effects']
        >[number],
      ],
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, customHighHitsAndDefaultTarget],
    };
    const allyWithSeal = makeUnit({
      uid: 'ally_0',
      speciesId: 'echo_eave',
      spd: 20,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
    });
    const foeHits = makeUnit({ uid: 'foe_hits', speciesId: 'corrode_moss', spd: 10 });
    const foeDetonateTarget = makeUnit({ uid: 'foe_det_target', speciesId: 'seal_jade', spd: 10 });
    const foeDetonateSelf = makeUnit({
      uid: 'foe_det_self',
      speciesId: 'ember_kiln',
      spd: 10,
      statuses: [{ id: 'ember', stacks: 4, duration: -1 }],
    });
    const foeDetonateEmpty = makeUnit({
      uid: 'foe_det_empty',
      speciesId: 'ember_kiln',
      spd: 10,
      statuses: [],
    });

    const run = makeBattleRun({
      party: [allyWithSeal],
      enemies: [foeHits, foeDetonateTarget, foeDetonateSelf, foeDetonateEmpty],
      enemyIntents: [
        {
          actorUid: foeHits.uid,
          skillId: customHighHitsAndDefaultTarget.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
        {
          actorUid: foeDetonateTarget.uid,
          skillId: 'seal_smelt', // detonate target seal -> bonusEffect: 'weakness' (+2弱)
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 24,
        },
        {
          actorUid: foeDetonateSelf.uid,
          skillId: 'ember_slag', // detonate self ember (4 stacks -> clamped to +3弱)
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 22,
        },
        {
          actorUid: foeDetonateEmpty.uid,
          skillId: 'ember_slag', // 0 self ember -> NO detonate weakness tag
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 14,
        },
      ],
    });

    const intents =
      projectRunStateToViewModel(run, { content: customPack }).battle?.enemyIntents ?? [];
    expect(intents[0]?.label).toContain('(×10)');
    expect(intents[0]?.label).not.toContain('×25');
    expect(intents[0]?.label).toContain('+2蚀');

    expect(intents[1]?.label).toContain('+2弱');
    expect(intents[2]?.label).toContain('+3弱');
    expect(intents[3]?.label).not.toContain('弱');
  });

  it('renders charge intent and rich heal/shield/debuff labels cleanly in ExploreScene.resolveIntentVisual while staying compatible with legacy short labels', () => {
    const resolveIntentVisual = (
      ExploreScene.prototype as unknown as {
        resolveIntentVisual(
          intent: EnemyIntentView,
          isEnraged: boolean,
        ): {
          readonly fill: string;
          readonly border: string;
          readonly textColor: string;
          readonly plateText: string;
          readonly miniText: string;
        };
      }
    ).resolveIntentVisual;

    // 1. Charge intent (explicit label/shortLabel)
    const chargeIntent: EnemyIntentView = {
      actorUid: 'boss_0',
      targetRow: 'all',
      estimatedDamage: 0,
      kind: 'charge',
      skillName: '渊潮覆坛',
      label: '蓄力中 · 渊潮覆坛（剩余 2 回合）',
      shortLabel: '▲ 蓄力 · 渊潮覆坛',
      remainingTurns: 2,
    };
    const chargeVis = resolveIntentVisual(chargeIntent, false);
    expect(chargeVis.fill).toBe(withAlpha(PALETTE.dangerCoral, 0.22));
    expect(chargeVis.border).toBe(PALETTE.dangerCoral);
    expect(chargeVis.textColor).toBe(PALETTE.amberBright);
    expect(chargeVis.plateText).toBe('▲ 蓄力中 · 渊潮覆坛（剩余 2 回合）');
    expect(chargeVis.miniText).toBe('▲ 蓄力 · 渊潮覆坛');

    // Charge intent fallback when label/shortLabel are empty/omitted
    const chargeFallbackVis = resolveIntentVisual(
      {
        actorUid: 'boss_0',
        targetRow: 'all',
        estimatedDamage: 0,
        kind: 'charge',
        label: '',
      },
      false,
    );
    expect(chargeFallbackVis.plateText).toBe('▲ 蓄力中 · 即将施放绝技');
    expect(chargeFallbackVis.miniText).toBe('▲ 蓄力中');

    // 2. Rich shield/heal/debuff labels from liveAdapter MUST be preserved (not overwritten to xxx · skillName · 无直伤)
    const richShieldVis = resolveIntentVisual(
      {
        actorUid: 'foe_wall',
        targetRow: 'all',
        estimatedDamage: 0,
        kind: 'shield',
        skillName: '敛韵筑壁',
        label: '先手 · 叠盾 · 敛韵筑壁（自身 +6，+1弱，本回合无直伤）',
        shortLabel: '■ 自身盾+6 · 敛韵筑壁 +1弱 · 先手',
        actsFirst: true,
      },
      false,
    );
    expect(richShieldVis.plateText).toBe(
      '■ 先手 · 叠盾 · 敛韵筑壁（自身 +6，+1弱，本回合无直伤）',
    );
    expect(richShieldVis.miniText).toBe('■ 自身盾+6 · 敛韵筑壁 +1弱 · 先手');

    const richHealVis = resolveIntentVisual(
      {
        actorUid: 'foe_heal',
        targetRow: 'all',
        estimatedDamage: 0,
        kind: 'heal',
        skillName: '抚魂曲',
        label: '回复 · 抚魂曲（全体 +16，本回合无直伤）',
        shortLabel: '+ 全体回16 · 抚魂曲',
      },
      false,
    );
    expect(richHealVis.plateText).toBe('+ 回复 · 抚魂曲（全体 +16，本回合无直伤）');

    const richDebuffVis = resolveIntentVisual(
      {
        actorUid: 'foe_debuff',
        targetRow: 'front',
        estimatedDamage: 0,
        kind: 'debuff',
        skillName: '蚀雾',
        label: '削弱 · 蚀雾（+2蚀，本回合无直伤）',
        shortLabel: '◆ 削弱 · 蚀雾 +2蚀',
      },
      false,
    );
    expect(richDebuffVis.plateText).toBe('◆ 削弱 · 蚀雾（+2蚀，本回合无直伤）');

    // 3. Legacy short labels (e.g. { skillName: '石甲', label: '叠盾' }) keep full backward compatibility
    expect(
      resolveIntentVisual(
        {
          actorUid: 'legacy_shield',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'shield',
          skillName: '石甲',
          label: '叠盾',
        },
        false,
      ).plateText,
    ).toBe('■ 叠盾 · 石甲 · 无直伤');
    expect(
      resolveIntentVisual(
        {
          actorUid: 'legacy_heal',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'heal',
          skillName: '苔息',
          label: '回复',
        },
        false,
      ).plateText,
    ).toBe('+ 回复 · 苔息 · 无直伤');
    expect(
      resolveIntentVisual(
        {
          actorUid: 'legacy_debuff',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'debuff',
          skillName: '蚀雾',
          label: '削弱',
        },
        false,
      ).plateText,
    ).toBe('◆ 削弱 · 蚀雾 · 无直伤');
  });

  it('respects custom legacy/zero-power skill defs without crashing or emitting NaN', () => {
    const customSkill: SkillDef = {
      id: 'test_zero_shield',
      name: '空盾术',
      description: '测试边界',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 0 }],
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, customSkill],
    };
    const ally = makeUnit({ uid: 'ally_0', speciesId: 'echo_eave' });
    const foe = makeUnit({ uid: 'foe_0', speciesId: 'seal_jade', powerScaleBp: Number.NaN });
    const run = makeBattleRun({
      party: [ally],
      enemies: [foe],
      enemyIntents: [
        { actorUid: foe.uid, skillId: customSkill.id, targetSide: 'enemy', targetRow: 'front', estimatedDamage: 0 },
      ],
    });
    const vm = projectRunStateToViewModel(run, { content: customPack });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.kind).toBe('shield');
    expect(intent?.label).toContain('自身');
    expect(intent?.label).not.toContain('NaN');
    expect(intent?.label).not.toContain('+0');
  });

  it('surfaces boss-charge interrupt from unconditional on_hit relic/affix status ops (apply_weakness / charge_lock) and matches real step()', () => {
    const onHitWeakRelic: RelicDef = {
      id: 'test_on_hit_weak_relic',
      name: '蚀锋残坠',
      description: '命中附加 1 层虚弱',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: '命中附 1 层虚弱',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
        },
      ],
    };
    const onHitLockOnceRelic: RelicDef = {
      id: 'test_on_hit_lock_once_relic',
      name: '一次性封能印',
      description: '每战一次命中附加 1 层封能',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: '首次命中封能',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'apply_status', statusId: 'charge_lock', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };
    const onHitLockWaterAffix: AffixDef = {
      id: 'test_on_hit_water_lock_affix',
      name: '水纹封能',
      description: '水行命中附加 1 层封能',
      rarity: 'rare',
      effects: [
        {
          hook: 'on_hit',
          elementFilter: 'water',
          op: { op: 'apply_status', statusId: 'charge_lock', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onHitWeakRelic, onHitLockOnceRelic],
      affixes: [...CONTENT_PACK.affixes, onHitLockWaterAffix],
    };

    // (a) Unconditional on_hit relic apply_weakness on pure damage skills (structured echo_ripple & legacy basic_strike)
    const striker = makeUnit({
      uid: 'ally_relic_weak',
      speciesId: 'echo_eave',
      element: 'water',
      spd: 30,
      charge: 2,
      skillIds: ['echo_ripple', 'basic_strike', 'echo_lullaby'],
    });
    const weakBoss = makeUnit({
      uid: 'boss_weak_relic',
      speciesId: 'corrode_abyss',
      element: 'water',
      spd: 10,
      hp: 200,
      maxHp: 200,
      shield: 0,
      weakness: 1,
    });
    const minWeakCharge = makeBossCharge({
      remainingTurns: 2,
      interruptKinds: ['min_weakness'],
      interruptMinWeakness: 2,
    });
    const relicWeakRun = makeBattleRun({
      party: [striker],
      enemies: [weakBoss],
      isBoss: true,
      relics: [
        { id: onHitWeakRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      bossState: makeBossState({ bossUid: weakBoss.uid, charge: minWeakCharge }),
      enemyIntents: [],
    });
    const relicWeakSkills =
      projectRunStateToViewModel(relicWeakRun, { content: customPack }).battle?.activeSkills ?? [];
    for (const [idx, expected] of [
      [0, true], // echo_ripple deals damage -> on_hit relic applies +1 weakness (1 -> 2) -> interrupts!
      [1, true], // basic_strike deals damage -> on_hit relic applies +1 weakness (1 -> 2) -> interrupts!
      [2, false], // echo_lullaby heals only -> no hit -> does NOT trigger on_hit!
    ] as const) {
      expect(Boolean(relicWeakSkills[idx]?.interruptsBossCharge)).toBe(expected);
      const stepped = step(relicWeakRun, { type: 'use_skill', skillIndex: idx }, customPack);
      expect(stepped.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(expected);
    }

    // (b) At weakness cap 5: unconditional on_hit weakness relic records weaknessAttemptedUids (Audit d24a4874 #4) -> both real step() and VM interrupt!
    const capWeakRun = makeBattleRun({
      party: [striker],
      enemies: [{ ...weakBoss, weakness: 5 }],
      isBoss: true,
      relics: [
        { id: onHitWeakRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      bossState: makeBossState({ bossUid: weakBoss.uid, charge: minWeakCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(capWeakRun, { content: customPack }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBe(true);
    expect(
      step(capWeakRun, { type: 'use_skill', skillIndex: 0 }, customPack).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(true);

    // (c) Unconditional on_hit affix apply_status(charge_lock) respecting elementFilter ('water')
    const affixUnit = makeUnit({
      uid: 'ally_affix_lock',
      speciesId: 'echo_eave',
      element: 'water',
      spd: 30,
      charge: 2,
      affixes: [onHitLockWaterAffix.id],
      skillIds: ['echo_ripple', 'seal_etch', 'echo_lullaby'],
    });
    const lockCharge = makeBossCharge({
      remainingTurns: 2,
      interruptKinds: ['charge_lock'],
    });
    const affixRun = makeBattleRun({
      party: [affixUnit],
      enemies: [{ ...weakBoss, weakness: 0 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: weakBoss.uid, charge: lockCharge }),
      enemyIntents: [],
    });
    const affixSkills =
      projectRunStateToViewModel(affixRun, { content: customPack }).battle?.activeSkills ?? [];
    for (const [idx, expected] of [
      [0, true], // echo_ripple (water damage) matches elementFilter -> applies charge_lock -> interrupts!
      [1, false], // seal_etch (earth damage) filtered out by elementFilter:'water' -> does NOT interrupt!
      [2, false], // echo_lullaby (water heal, no hit) -> does NOT trigger on_hit!
    ] as const) {
      expect(Boolean(affixSkills[idx]?.interruptsBossCharge)).toBe(expected);
      const stepped = step(affixRun, { type: 'use_skill', skillIndex: idx }, customPack);
      expect(stepped.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(expected);
    }

    // (d) oncePerBattle on_hit relic: active when fresh, suppressed when onceKey already consumed
    const onceFreshRun = makeBattleRun({
      party: [striker],
      enemies: [{ ...weakBoss, weakness: 0 }],
      isBoss: true,
      relics: [
        {
          id: onHitLockOnceRelic.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      bossState: makeBossState({ bossUid: weakBoss.uid, charge: lockCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(onceFreshRun, { content: customPack }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBe(true);
    expect(
      step(onceFreshRun, { type: 'use_skill', skillIndex: 0 }, customPack).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(true);

    const onceConsumedRun = makeBattleRun({
      party: [striker],
      enemies: [{ ...weakBoss, weakness: 0 }],
      isBoss: true,
      relics: [
        {
          id: onHitLockOnceRelic.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      triggeredOnceKeys: [`relic:${onHitLockOnceRelic.id}:0`],
      bossState: makeBossState({ bossUid: weakBoss.uid, charge: lockCharge }),
      enemyIntents: [],
    });
    expect(
      projectRunStateToViewModel(onceConsumedRun, { content: customPack }).battle?.activeSkills?.[0]
        ?.interruptsBossCharge,
    ).toBeUndefined();
    expect(
      step(onceConsumedRun, { type: 'use_skill', skillIndex: 0 }, customPack).lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted',
      ),
    ).toBe(false);
  });

  it('eliminates forced-switch 上场可打断 false positives when on_enter shifts f3_kiln into Phase 2 fire or enemy counter KOs bench unit (with real step() parity)', () => {
    const faintedLead = makeUnit({
      uid: 'ally_dead',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 0,
      maxHp: 100,
    });

    // (a) f3_kiln P1 (earth) pushed to P2 (fire) by `echo_toll` (earth on_enter, non-counter):
    // Bench has `corrode_spore` (wood active: counters P1 earth, does NOT counter P2 fire!).
    const kilnBoss = makeUnit({
      uid: 'boss_kiln',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 105,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 10,
    });
    const woodBenchWithEarthEnter = makeUnit({
      uid: 'ally_wood_enter',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 24,
      spd: 25,
      charge: 2,
      skillIds: ['echo_toll', 'corrode_spore'],
    });
    const kilnChargeP1 = makeBossCharge({
      ultimateId: 'kiln_inferno',
      element: 'earth',
      remainingTurns: 1,
      totalTurns: 2,
      pierceShield: true,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
    });
    const kilnForcedRun = makeBattleRun({
      floor: 3,
      encounterId: 'enc_f3_boss_kiln',
      party: [faintedLead, woodBenchWithEarthEnter],
      activeIndex: 0,
      enemies: [kilnBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: kilnBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: kilnChargeP1,
      }),
      enemyIntents: [
        {
          actorUid: kilnBoss.uid,
          skillId: 'kiln_inferno',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 40,
        },
      ],
    });
    const kilnVm = projectRunStateToViewModel(kilnForcedRun, { content: CONTENT_PACK });
    expect(kilnVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(kilnVm.party[1]?.switchForecast?.interruptsBossCharge).toBeUndefined();
    expect(kilnVm.party[1]?.switchForecast?.interruptReason).toBeUndefined();

    // Real sim step() parity: forced switch pushes f3_kiln to Phase 2 fire without interrupting,
    // and casting `corrode_spore` (wood) afterwards STILL does not interrupt!
    const afterKilnSwitch = step(
      kilnForcedRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterKilnSwitch.battle?.bossState?.phase).toBe(2);
    expect(afterKilnSwitch.battle?.enemies[0]?.element).toBe('fire');
    expect(afterKilnSwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    const afterKilnSpore = step(
      afterKilnSwitch,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterKilnSpore.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

    // (b) Bench unit with 1 HP triggers boss `on_hit` counter on entry and faints before it can cast its water active skill!
    const thornyCounter: SkillDef = {
      id: 'test_boss_thorns_on_hit',
      name: '烈焰反噬',
      description: '受击反伤',
      element: 'fire',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 40 }],
    };
    const counterPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, thornyCounter],
    };
    const thornyFireBoss = makeUnit({
      uid: 'boss_thorns',
      speciesId: 'ember_kiln',
      element: 'fire',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 30,
      spd: 10,
      skillIds: [thornyCounter.id, 'basic_strike'],
    });
    const fragileBench = makeUnit({
      uid: 'ally_fragile',
      speciesId: 'echo_eave',
      element: 'water',
      row: 'back',
      hp: 1,
      maxHp: 100,
      atk: 24,
      def: 1,
      spd: 25,
      skillIds: ['echo_toll', 'echo_ripple'], // echo_toll (earth) does NOT counter fire -> triggers thorny counter -> KO!
    });
    const harmlessBench = makeUnit({
      uid: 'ally_harmless',
      speciesId: 'echo_eave',
      element: 'fire',
      row: 'back',
      hp: 100,
      maxHp: 100,
      skillIds: ['echo_lullaby'],
    });
    const thornyForcedRun = makeBattleRun({
      party: [faintedLead, fragileBench, harmlessBench],
      activeIndex: 0,
      enemies: [thornyFireBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: thornyFireBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 1,
          interruptKinds: ['counter_element'],
        }),
      }),
      enemyIntents: [],
    });
    const thornyVm = projectRunStateToViewModel(thornyForcedRun, { content: counterPack });
    expect(thornyVm.party[1]?.switchForecast?.interruptsBossCharge).toBeUndefined();
    expect(thornyVm.party[1]?.switchForecast?.interruptReason).toBeUndefined();

    const afterThornySwitch = step(
      thornyForcedRun,
      { type: 'switch_active', memberIndex: 1 },
      counterPack,
    );
    const fragileAfter = afterThornySwitch.party.members.find((m) => m.uid === fragileBench.uid);
    expect(fragileAfter?.hp).toBe(0);
    expect(afterThornySwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
  });

  it('eliminates forced-switch 上场可打断 false negatives when on_enter unlocks same-turn interrupt (seal_decree+seal_chisel & ember_quench+ember_slag, with real step() parity)', () => {
    const faintedLead = makeUnit({
      uid: 'ally_dead',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 0,
      maxHp: 100,
    });

    // (a) `seal_decree` (on_enter: +2 seal to enemy_all) unlocks `seal_chisel` (cost 2 target seal -> applies charge_lock)
    const lockBoss = makeUnit({
      uid: 'boss_seal_lock',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 10,
      statuses: [],
    });
    const sealBench = makeUnit({
      uid: 'ally_seal_combo',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 20,
      spd: 25,
      skillIds: ['seal_decree', 'seal_chisel'],
    });
    const sealComboRun = makeBattleRun({
      party: [faintedLead, sealBench],
      activeIndex: 0,
      enemies: [lockBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: lockBoss.uid,
        charge: makeBossCharge({
          remainingTurns: 1,
          interruptKinds: ['charge_lock'],
        }),
      }),
      enemyIntents: [],
    });
    const sealComboVm = projectRunStateToViewModel(sealComboRun, { content: CONTENT_PACK });
    expect(sealComboVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(sealComboVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(sealComboVm.party[1]?.switchForecast?.interruptReason).toBe('上场可打断');

    const afterSealSwitch = step(
      sealComboRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSealSwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    const afterSealChisel = step(
      afterSealSwitch,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSealChisel.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);

    // (b) `ember_quench` (on_enter: strip 10 shield + self +1 ember + target +2 vulnerable) unlocks
    // `ember_slag` (detonate self ember -> bonusEffect:'weakness' -> boss weakness 1 -> 2 -> interrupts!)
    const weakBoss = makeUnit({
      uid: 'boss_ember_weak',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 200,
      maxHp: 200,
      shield: 15,
      weakness: 1,
      spd: 10,
      statuses: [],
    });
    const emberBench = makeUnit({
      uid: 'ally_ember_combo',
      speciesId: 'ember_kiln',
      element: 'metal',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 20,
      spd: 25,
      statuses: [],
      skillIds: ['ember_quench', 'ember_slag'],
    });
    const emberComboRun = makeBattleRun({
      party: [faintedLead, emberBench],
      activeIndex: 0,
      enemies: [weakBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: weakBoss.uid,
        charge: makeBossCharge({
          remainingTurns: 1,
          interruptKinds: ['min_weakness'],
          interruptMinWeakness: 2,
        }),
      }),
      enemyIntents: [],
    });
    const emberComboVm = projectRunStateToViewModel(emberComboRun, { content: CONTENT_PACK });
    expect(emberComboVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(emberComboVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(emberComboVm.party[1]?.switchForecast?.interruptReason).toBe('上场可打断');

    const afterEmberSwitch = step(
      emberComboRun,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterEmberSwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    const afterEmberSlag = step(
      afterEmberSwitch,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterEmberSlag.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
  });

  it('surfaces dual shield+heal amounts for seal_scroll & echo_shell_hymn and avoids mislabeling zero-shield self-buffs as 叠盾 (with real step() parity)', () => {
    const pureSelfBuff: SkillDef = {
      id: 'test_pure_self_charge',
      name: '凝气蓄势',
      description: '自蓄 2 充能与 1 层薪火',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'gain_charge', amount: 2 },
        { kind: 'apply_status', statusId: 'ember', stacks: 1, target: 'self' },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, pureSelfBuff],
    };

    const ally = makeUnit({
      uid: 'ally_0',
      speciesId: 'echo_eave',
      spd: 10,
      charge: 2,
      skillIds: ['echo_lullaby'],
    });
    const foeScroll = makeUnit({
      uid: 'foe_scroll',
      speciesId: 'seal_jade',
      row: 'front',
      spd: 25,
      hp: 60,
      maxHp: 100,
      shield: 0,
      charge: 2,
      powerScaleBp: 10000,
      skillIds: ['seal_scroll'], // ally_all shield 11 + heal 9 + enemy_all 1 seal
    });
    const foeHymn = makeUnit({
      uid: 'foe_hymn',
      speciesId: 'echo_eave',
      row: 'back',
      spd: 20,
      hp: 60,
      maxHp: 100,
      shield: 0,
      charge: 2,
      powerScaleBp: 10000,
      skillIds: ['echo_shell_hymn'], // ally_all heal 4 + shield 3 + enemy_all 1 echo + 1 weakness
    });
    const foeSelfBuff = makeUnit({
      uid: 'foe_buff',
      speciesId: 'ember_kiln',
      row: 'back',
      spd: 15,
      hp: 80,
      maxHp: 100,
      shield: 0,
      charge: 0,
      skillIds: [pureSelfBuff.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeScroll, foeHymn, foeSelfBuff],
      enemyIntents: [
        {
          actorUid: foeScroll.uid,
          skillId: 'seal_scroll',
          targetSide: 'enemy',
          targetRow: 'all',
          estimatedDamage: 0,
        },
        {
          actorUid: foeHymn.uid,
          skillId: 'echo_shell_hymn',
          targetSide: 'enemy',
          targetRow: 'all',
          estimatedDamage: 0,
        },
        {
          actorUid: foeSelfBuff.uid,
          skillId: pureSelfBuff.id,
          targetSide: 'enemy',
          targetRow: 'back',
          estimatedDamage: 0,
        },
      ],
    });

    const intents =
      projectRunStateToViewModel(run, { content: customPack }).battle?.enemyIntents ?? [];
    expect(intents).toHaveLength(3);

    // 1. seal_scroll: shield 11 > heal 9 -> kind='shield', surfaces BOTH 11 and 9 + 全体 + +1印
    expect(intents[0]?.kind).toBe('shield');
    expect(intents[0]?.label).toContain('全体');
    expect(intents[0]?.label).toContain('11');
    expect(intents[0]?.label).toContain('9');
    expect(intents[0]?.label).toContain('回');
    expect(intents[0]?.label).toContain('+1印');
    expect(intents[0]?.shortLabel).toContain('11');
    expect(intents[0]?.shortLabel).toContain('9');

    // 2. echo_shell_hymn: heal 4 > shield 3 -> kind='heal', surfaces BOTH 4 and 3 + 全体 + +1弱/+1鸣
    expect(intents[1]?.kind).toBe('heal');
    expect(intents[1]?.label).toContain('全体');
    expect(intents[1]?.label).toContain('4');
    expect(intents[1]?.label).toContain('3');
    expect(intents[1]?.label).toContain('盾');
    expect(intents[1]?.label).toContain('+1弱');
    expect(intents[1]?.label).toContain('+1鸣');
    expect(intents[1]?.shortLabel).toContain('4');
    expect(intents[1]?.shortLabel).toContain('3');

    // 3. pure self-buff (no shield, no heal): MUST NOT mislabel as 叠盾 or kind='shield'
    expect(intents[2]?.kind).not.toBe('shield');
    expect(intents[2]?.label).not.toContain('叠盾');
    expect(intents[2]?.label).toMatch(/蓄势|增益/);
    expect(intents[2]?.shortLabel).not.toContain('叠盾');

    // Real sim step() parity: seal_scroll grants both shield (+11) and heal (+9) to all foes;
    // pure self-buff adds 0 shield while gaining charge/ember.
    const soloBuffRun = makeBattleRun({
      party: [ally],
      enemies: [foeSelfBuff],
      enemyIntents: [
        {
          actorUid: foeSelfBuff.uid,
          skillId: pureSelfBuff.id,
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });
    const afterSoloBuff = step(soloBuffRun, { type: 'use_skill', skillIndex: 0 }, customPack);
    expect(afterSoloBuff.battle?.enemies[0]?.shield).toBe(0);
    expect(afterSoloBuff.battle?.enemies[0]?.charge).toBeGreaterThanOrEqual(2);

    const scrollParityRun = makeBattleRun({
      party: [ally],
      enemies: [foeScroll, { ...foeHymn, skillIds: ['basic_strike'], spd: 5 }],
      enemyIntents: [
        {
          actorUid: foeScroll.uid,
          skillId: 'seal_scroll',
          targetSide: 'enemy',
          targetRow: 'all',
          estimatedDamage: 0,
        },
        {
          actorUid: foeHymn.uid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
      ],
    });
    const afterScrollStep = step(scrollParityRun, { type: 'use_skill', skillIndex: 0 }, customPack);
    const scrollAfter = afterScrollStep.battle?.enemies.find((e) => e.uid === foeScroll.uid);
    const partnerAfter = afterScrollStep.battle?.enemies.find((e) => e.uid === foeHymn.uid);
    expect(scrollAfter?.shield).toBe(11);
    expect(scrollAfter?.hp).toBe(69);
    expect(partnerAfter?.shield).toBe(11);
    expect(partnerAfter?.hp).toBe(69);
  });

  it('projects f3_fume P1->P2 summoned corrode_moss reinforcement during forced-switch on_enter (eliminates clear_adds false negatives & false positives with real step() parity)', () => {
    const faintedLead = makeUnit({
      uid: 'ally_dead',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 0,
      maxHp: 100,
    });

    const backMetalSnipe: SkillDef = {
      id: 'test_back_metal_snipe',
      name: '金针断藤',
      description: '狙击后排高额金伤',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 150,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 150 }],
    };
    const weakMetalSweep: SkillDef = {
      id: 'test_weak_metal_sweep',
      name: '碎锋轻扫',
      description: '低伤群体金击',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 28,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 28 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, backMetalSnipe, weakMetalSweep],
    };

    // (a) False Negative: solo f3_fume (0 adds) at 101/200 HP -> bench `echo_toll` (on_enter) triggers P1->P2
    // and summons back-row `corrode_moss` (scaleRatioBp 7200 -> 60 HP, wood); bench `backMetalSnipe` KOs the
    // newly summoned add -> interrupts carried P2 charge via `clear_adds`!
    const soloFumeBoss = makeUnit({
      uid: 'boss_f3_fume_fn',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 101,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 10,
      powerScaleBp: 10000,
      skillIds: ['corrode_miasma'],
    });
    const sniperBench = makeUnit({
      uid: 'ally_sniper_fn',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 80,
      spd: 25,
      skillIds: ['echo_toll', backMetalSnipe.id],
    });
    const fnRun = makeBattleRun({
      floor: 3,
      encounterId: 'enc_f3_boss_fume',
      party: [faintedLead, sniperBench],
      activeIndex: 0,
      enemies: [soloFumeBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_fume',
        bossUid: soloFumeBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: makeBossCharge({
          ultimateId: 'fume_blight',
          element: 'fire',
          targetRow: 'back',
          remainingTurns: 1,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
        }),
      }),
      enemyIntents: [],
    });

    const fnVm = projectRunStateToViewModel(fnRun, { content: customPack });
    expect(fnVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(fnVm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(fnVm.party[1]?.switchForecast?.interruptReason).toBe('上场可打断');

    const fnAfterSwitch = step(fnRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(fnAfterSwitch.battle?.bossState?.phase).toBe(2);
    expect(fnAfterSwitch.battle?.enemies).toHaveLength(2);
    expect(fnAfterSwitch.battle?.enemies[1]?.speciesId).toBe('corrode_moss');
    expect(fnAfterSwitch.battle?.enemies[1]?.hp).toBe(60);
    expect(fnAfterSwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    const fnAfterSnipe = step(fnAfterSwitch, { type: 'use_skill', skillIndex: 1 }, customPack);
    expect(
      fnAfterSnipe.lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted' && e.reason === 'clear_adds',
      ),
    ).toBe(true);

    // (b) False Positive: f3_fume (101/200 HP) + 1 low-HP add (`add_fragile`, 24 HP wood back-row) ->
    // `echo_toll` pushes Boss to P2 and summons fresh 60-HP `corrode_moss`; `weakMetalSweep` kills
    // `add_fragile` ONLY while summoned `corrode_moss` survives -> MUST NOT claim `上场可打断`!
    const fpFumeBoss = makeUnit({
      uid: 'boss_f3_fume_fp',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 101,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 10,
      powerScaleBp: 10000,
      skillIds: ['corrode_miasma'],
    });
    const fragileAdd = makeUnit({
      uid: 'add_fragile_fp',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 24,
      maxHp: 60,
      shield: 0,
      def: 10,
      spd: 8,
      skillIds: ['basic_strike'],
    });
    const weakSweepBench = makeUnit({
      uid: 'ally_weak_sweep_fp',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'back',
      hp: 500,
      maxHp: 500,
      atk: 20,
      spd: 25,
      skillIds: ['echo_toll', weakMetalSweep.id],
    });
    const fpRun = makeBattleRun({
      floor: 3,
      encounterId: 'enc_f3_boss_fume',
      party: [faintedLead, weakSweepBench],
      activeIndex: 0,
      enemies: [fpFumeBoss, fragileAdd],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_fume',
        bossUid: fpFumeBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: makeBossCharge({
          ultimateId: 'fume_blight',
          element: 'fire',
          targetRow: 'back',
          remainingTurns: 1,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
        }),
      }),
      enemyIntents: [],
    });

    const fpVm = projectRunStateToViewModel(fpRun, { content: customPack });
    expect(fpVm.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
    expect(fpVm.party[1]?.switchForecast?.interruptsBossCharge).toBeUndefined();
    expect(fpVm.party[1]?.switchForecast?.interruptReason).toBeUndefined();

    const fpAfterSwitch = step(fpRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(fpAfterSwitch.battle?.bossState?.phase).toBe(2);
    expect(fpAfterSwitch.battle?.enemies).toHaveLength(3);
    expect(fpAfterSwitch.battle?.enemies[1]?.hp).toBeGreaterThan(0);
    expect(fpAfterSwitch.battle?.enemies[2]?.speciesId).toBe('corrode_moss');
    expect(fpAfterSwitch.battle?.enemies[2]?.hp).toBe(60);
    const fpAfterSweep = step(fpAfterSwitch, { type: 'use_skill', skillIndex: 1 }, customPack);
    expect(fpAfterSweep.battle?.enemies[1]?.hp).toBe(0);
    expect(fpAfterSweep.battle?.enemies[2]?.hp).toBeGreaterThan(0);
    expect(fpAfterSweep.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
  });

  it('keeps forced-switch switchForecast, same-frame party[i].skills, and real step() 100% aligned across [Tab] selectedTargetIndex 0 vs 1', () => {
    const faintedLead = makeUnit({
      uid: 'ally_dead_tab',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 0,
      maxHp: 100,
    });
    const earthStrike: SkillDef = {
      id: 'test_earth_single_strike',
      name: '厚土单击',
      description: '单体土伤（克水）',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 24,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 24 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, earthStrike],
    };

    const benchEarth = makeUnit({
      uid: 'ally_earth_tab',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 25,
      spd: 25,
      skillIds: [earthStrike.id],
    });

    // Case 1: [boss(front, water), add(back, wood)] — Tab=0 interrupts, Tab=1 does NOT interrupt!
    const frontBoss = makeUnit({
      uid: 'boss_front_tab',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 10,
      skillIds: ['basic_strike'],
    });
    const backAdd = makeUnit({
      uid: 'add_back_tab',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: 10,
      spd: 8,
      skillIds: ['basic_strike'],
    });
    const runFrontBoss = makeBattleRun({
      party: [faintedLead, benchEarth],
      activeIndex: 0,
      enemies: [frontBoss, backAdd],
      isBoss: true,
      bossState: makeBossState({
        bossUid: frontBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 1,
          interruptKinds: ['counter_element'],
        }),
      }),
      enemyIntents: [],
    });

    let currentTargetIdx: number | undefined = 0;
    const liveSource = createLiveViewModelSource(() => runFrontBoss, {
      content: customPack,
      getSelectedTargetIndex: () => currentTargetIdx,
    });

    // Tab -> target 0 (front Boss)
    const vmTarget0 = liveSource.getSnapshot();
    expect(vmTarget0.party[1]?.skills?.[0]?.interruptsBossCharge).toBe(true);
    expect(vmTarget0.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(vmTarget0.party[1]?.switchForecast?.interruptReason).toBe('上场可打断');

    const switchedFront = step(runFrontBoss, { type: 'switch_active', memberIndex: 1 }, customPack);
    const castOn0 = step(
      switchedFront,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      customPack,
    );
    expect(castOn0.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);

    // Tab -> target 1 (back Add): cachedSwitchSimByBenchUnit stays warm, forecast MUST flip to undefined!
    currentTargetIdx = 1;
    const vmTarget1 = liveSource.getSnapshot();
    expect(vmTarget1.party[1]?.skills?.[0]?.interruptsBossCharge).toBeUndefined();
    expect(vmTarget1.party[1]?.switchForecast?.interruptsBossCharge).toBeUndefined();
    expect(vmTarget1.party[1]?.switchForecast?.interruptReason).toBeUndefined();

    const castOn1 = step(
      switchedFront,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      customPack,
    );
    expect(castOn1.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

    // Case 2: [add(front, wood), boss(back, water)] — Tab=0 does NOT interrupt, Tab=1 DOES interrupt!
    const frontAdd = makeUnit({
      uid: 'add_front_tab',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: 10,
      spd: 8,
      skillIds: ['basic_strike'],
    });
    const backBoss = makeUnit({
      uid: 'boss_back_tab',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 10,
      skillIds: ['basic_strike'],
    });
    const runBackBoss = makeBattleRun({
      party: [faintedLead, benchEarth],
      activeIndex: 0,
      enemies: [frontAdd, backBoss],
      isBoss: true,
      bossState: makeBossState({
        bossUid: backBoss.uid,
        charge: makeBossCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 1,
          interruptKinds: ['counter_element'],
        }),
      }),
      enemyIntents: [],
    });

    const backVm0 = projectRunStateToViewModel(runBackBoss, {
      content: customPack,
      selectedTargetIndex: 0,
    });
    expect(backVm0.party[1]?.skills?.[0]?.interruptsBossCharge).toBeUndefined();
    expect(backVm0.party[1]?.switchForecast?.interruptsBossCharge).toBeUndefined();

    const backVm1 = projectRunStateToViewModel(runBackBoss, {
      content: customPack,
      selectedTargetIndex: 1,
    });
    expect(backVm1.party[1]?.skills?.[0]?.interruptsBossCharge).toBe(true);
    expect(backVm1.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    expect(backVm1.party[1]?.switchForecast?.interruptReason).toBe('上场可打断');

    const switchedBack = step(runBackBoss, { type: 'switch_active', memberIndex: 1 }, customPack);
    const castBackOn0 = step(
      switchedBack,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      customPack,
    );
    expect(castBackOn0.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    const castBackOn1 = step(
      switchedBack,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      customPack,
    );
    expect(castBackOn1.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
  });

  it('does not trigger on_hit status relics on passive on_enter or on_turn_end skills (with real step() parity)', () => {
    const onHitWeakRelic: RelicDef = {
      id: 'test_relic_on_hit_weak',
      name: '破势契印',
      description: '主动技命中后附加 2 层虚弱',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: '命中附 2 层虚弱',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_weakness', stacks: 2, target: 'enemy' },
        },
      ],
    };
    const eotPingPassive: SkillDef = {
      id: 'test_passive_eot_ping',
      name: '余晖轻触',
      description: '回合末造成 8 点木伤',
      element: 'wood',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 8 }],
    };
    const pureSelfCharge: SkillDef = {
      id: 'test_active_self_charge_only',
      name: '静默凝气',
      description: '自身充能 +1',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'gain_charge', amount: 1 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onHitWeakRelic],
      skills: [...CONTENT_PACK.skills, eotPingPassive, pureSelfCharge],
    };

    // (a) `on_turn_end` damaging passive must NOT fire `onHitWeakRelic`
    const activeWithEot = makeUnit({
      uid: 'ally_eot_active',
      speciesId: 'echo_eave',
      element: 'water',
      row: 'front',
      hp: 100,
      maxHp: 100,
      atk: 12,
      spd: 20,
      skillIds: ['echo_lullaby', eotPingPassive.id], // echo_lullaby calms -14 hostility (+7%), 0 dmg
    });
    const wildTargetA = makeUnit({
      uid: 'foe_eot_target',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      weakness: 0,
      hostility: 20,
      spd: 5,
      skillIds: [pureSelfCharge.id],
    });
    const eotRunBase = makeBattleRun({
      party: [activeWithEot],
      activeIndex: 0,
      enemies: [wildTargetA],
      enemyIntents: [],
      relics: [
        { id: onHitWeakRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    });
    const eotRun: RunState = {
      ...eotRunBase,
      floorHostility: 0,
      battle: {
        ...eotRunBase.battle!,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 2000,
          breakdown: {
            baseBp: 3000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1000,
          },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };

    const eotVm = projectRunStateToViewModel(eotRun, { content: customPack });
    expect(eotVm.battle?.binding?.pactSetupHint).toContain('(+7%)');

    const afterEotStep = step(eotRun, { type: 'use_skill', skillIndex: 0 }, customPack);
    const foeAfterEot = afterEotStep.battle?.enemies[0];
    expect(foeAfterEot?.hp).toBeLessThan(200);
    expect(foeAfterEot?.weakness).toBe(0);
    expect(foeAfterEot?.hostility).toBe(6);

    // (b) `on_enter` damaging passive (`echo_toll`) must NOT fire `onHitWeakRelic`
    const passiveLead = makeUnit({
      uid: 'ally_lead_noop',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 20,
      skillIds: [pureSelfCharge.id],
    });
    const enterBench = makeUnit({
      uid: 'ally_enter_bench',
      speciesId: 'echo_eave',
      element: 'water',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 12,
      spd: 20,
      skillIds: ['echo_toll', 'echo_lullaby'], // echo_toll (on_enter dmg) + echo_lullaby (-14 hostility -> +7%)
    });
    const enterRunBase = makeBattleRun({
      party: [passiveLead, enterBench],
      activeIndex: 0,
      enemies: [{ ...wildTargetA, uid: 'foe_enter_target' }],
      enemyIntents: [],
      relics: [
        { id: onHitWeakRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    });
    const enterRun: RunState = {
      ...enterRunBase,
      floorHostility: 0,
      battle: {
        ...enterRunBase.battle!,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 2000,
          breakdown: {
            baseBp: 3000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1000,
          },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };

    const enterVm = projectRunStateToViewModel(enterRun, { content: customPack });
    expect(enterVm.battle?.binding?.pactSetupHint).toContain('(+7%)');

    const afterEnterSwitch = step(enterRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    const foeAfterEnter = afterEnterSwitch.battle?.enemies[0];
    expect(foeAfterEnter?.hp).toBeLessThan(200);
    expect(foeAfterEnter?.weakness).toBe(0);
  });

  it('orders legacy basic_strike on_break (uni_root_crack) before on_hit vulnerable relic (real step() parity) and hardens malformed statusId/sparse effects', () => {
    const onHitVulnRelic: RelicDef = {
      id: 'test_relic_on_hit_vuln',
      name: '裂甲符印',
      description: '主动技命中后附加 3 层易伤',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: '命中附 3 层易伤',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: 'vulnerable', stacks: 3, duration: 2, target: 'enemy' },
        },
      ],
    };
    const malformedRelic: RelicDef = {
      id: 'test_relic_malformed_status_keys',
      name: '畸形遗物',
      description: '边界键过滤回归',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '无',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          op: {
            op: 'apply_status',
            statusId: undefined as unknown as string,
            stacks: 2,
            duration: 2,
            target: 'enemy',
          },
        },
        {
          hook: 'on_hit',
          op: {
            op: 'apply_status',
            statusId: '__proto__',
            stacks: 2,
            duration: 2,
            target: 'enemy',
          },
        },
        {
          hook: 'on_hit',
          triggerStatusId: 'constructor',
          op: {
            op: 'apply_status',
            statusId: 'vulnerable',
            stacks: 4,
            duration: 2,
            target: 'enemy',
          },
        },
        {
          hook: 'on_hit',
          triggerStatusId: 123 as unknown as string,
          op: {
            op: 'apply_weakness',
            stacks: 2,
            target: 'enemy',
          },
        },
      ],
    };
    const sparseEffectSkill: SkillDef = {
      id: 'test_sparse_effects_enemy_skill',
      name: '稀疏护盾',
      description: '含空洞的效果列表',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [undefined as unknown as NonNullable<SkillDef['effects']>[number], { kind: 'shield', power: 12 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, onHitVulnRelic, malformedRelic],
      skills: [...CONTENT_PACK.skills, sparseEffectSkill],
    };

    const ally = makeUnit({
      uid: 'ally_legacy_break',
      speciesId: 'corrode_briar',
      element: 'water',
      row: 'front',
      hp: 100,
      maxHp: 100,
      atk: 30,
      spd: 25,
      skillIds: ['basic_strike', 'uni_root_crack'],
    });
    const shieldedFoe = makeUnit({
      uid: 'foe_legacy_break',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 5,
      def: 10,
      spd: 5,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const run = makeBattleRun({
      party: [ally],
      activeIndex: 0,
      enemies: [shieldedFoe],
      enemyIntents: [],
      relics: [
        { id: onHitVulnRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    });

    const afterBasic = step(run, { type: 'use_skill', skillIndex: 0 }, customPack);
    const foeAfter = afterBasic.battle?.enemies[0];
    expect(foeAfter).toBeDefined();
    // Shield (5) broken by basic_strike, then uni_root_crack hits WITHOUT on_hit vulnerable, then +3 vuln applied.
    const realTotalDamage =
      shieldedFoe.hp + shieldedFoe.shield - ((foeAfter?.hp ?? 0) + (foeAfter?.shield ?? 0));
    const foeVulnAfterEot =
      foeAfter?.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0;
    // 2 (uni_root_crack) + 3 (onHitVulnRelic) - 1 (EOT decay) = 4
    expect(foeVulnAfterEot).toBe(4);

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const summary = vm.party[0]?.skills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`约 ${realTotalDamage} 伤`);
    expect(summary).toContain('破盾 5→0');
    expect(summary).toContain('+5 易伤');

    // [P2] #1 hardening: malformed op.statusId / triggerStatusId & sparse effects hole in projectEnemyIntent
    const malformedFoe = { ...shieldedFoe, skillIds: [sparseEffectSkill.id] };
    const malformedRun = makeBattleRun({
      party: [ally],
      activeIndex: 0,
      enemies: [malformedFoe],
      enemyIntents: [
        {
          actorUid: malformedFoe.uid,
          skillId: sparseEffectSkill.id,
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
      relics: [
        { id: onHitVulnRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: malformedRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    });
    const malformedVm = projectRunStateToViewModel(malformedRun, { content: customPack });
    expect(malformedVm.party[0]?.skills?.[0]?.impactPreview?.effectSummary ?? '').toContain(
      `约 ${realTotalDamage} 伤`,
    );
    expect(malformedVm.party[0]?.skills?.[0]?.impactPreview?.effectSummary ?? '').toContain('+5 易伤');
    expect(malformedVm.battle?.enemyIntents?.[0]?.kind).toBe('shield');
    expect(malformedVm.battle?.enemyIntents?.[0]?.label).toContain('12');
  });

  it('[Audit 3ac64cc7 P1-5a] guards sparse/nullish SkillDef.effects across simulateSkillImpact and switch-forecast loops', () => {
    type EffectItem = NonNullable<SkillDef['effects']>[number];
    const makeSparseEffects = (...valid: EffectItem[]): EffectItem[] => {
      const arr = new Array<EffectItem>(2 + valid.length);
      // arr[0] intentionally left as sparse hole
      arr[1] = null as unknown as EffectItem;
      for (let i = 0; i < valid.length; i += 1) {
        arr[2 + i] = valid[i]!;
      }
      return arr;
    };

    const sparseActiveSkill: SkillDef = {
      id: 'test_sparse_player_active',
      name: '空洞斩',
      description: '稀疏效果列表玩家主动技',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: makeSparseEffects({ kind: 'damage', power: 16 }),
    };
    const sparseOnEnterSkill: SkillDef = {
      id: 'test_sparse_player_on_enter',
      name: '空洞入阵',
      description: '稀疏效果列表入阵被动',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: makeSparseEffects({ kind: 'damage', power: 14 }),
    };
    const sparseEnemyAttack: SkillDef = {
      id: 'test_sparse_enemy_attack',
      name: '空洞蚀击',
      description: '稀疏效果列表敌方攻击',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: makeSparseEffects(
        { kind: 'damage', power: 12, echoRatioBp: 2500 },
        { kind: 'apply_status', statusId: 'corrode', stacks: 1, target: 'target' },
      ),
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, sparseActiveSkill, sparseOnEnterSkill, sparseEnemyAttack],
    };

    const frontAlly = makeUnit({
      uid: 'ally_sparse_front',
      speciesId: 'echo_eave',
      element: 'water',
      row: 'front',
      hp: 100,
      maxHp: 100,
      atk: 24,
      spd: 20,
      skillIds: [sparseActiveSkill.id],
    });
    const benchAlly = makeUnit({
      uid: 'ally_sparse_bench',
      speciesId: 'corrode_briar',
      element: 'wood',
      row: 'back',
      hp: 95,
      maxHp: 95,
      atk: 22,
      spd: 12,
      skillIds: ['basic_strike', sparseOnEnterSkill.id],
    });
    const enemy = makeUnit({
      uid: 'foe_sparse_atk',
      speciesId: 'seal_jade',
      element: 'earth',
      row: 'front',
      hp: 160,
      maxHp: 160,
      atk: 18,
      def: 10,
      spd: 10,
      skillIds: [sparseEnemyAttack.id],
    });
    const run = makeBattleRun({
      party: [frontAlly, benchAlly],
      activeIndex: 0,
      enemies: [enemy],
      enemyIntents: [
        {
          actorUid: enemy.uid,
          skillId: sparseEnemyAttack.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 12,
        },
      ],
    });

    let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
    expect(() => {
      vm = projectRunStateToViewModel(run, { content: customPack });
    }).not.toThrow();
    expect(vm?.party[0]?.skills?.[0]?.impactPreview?.effectSummary ?? '').toContain('伤');
    expect(vm?.party[1]?.switchForecast).toBeDefined();
    expect(Number.isFinite(vm?.party[1]?.switchForecast?.estimatedIncomingDamage)).toBe(true);
    expect(vm?.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThan(0);
  });

  it('[Audit 3ac64cc7 P1-5b] surfaces self-shield & self-heal rider amounts on enemy debuff intents while keeping kind=debuff', () => {
    const compoundDebuffSkill: SkillDef = {
      id: 'test_compound_debuff_shield_heal',
      name: '蚀壁润甲',
      description: '施加蚀毒并自身叠盾回血',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'shield', power: 10 },
        { kind: 'heal', power: 8 },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, compoundDebuffSkill],
    };

    const ally = makeUnit({ uid: 'ally_rider', speciesId: 'echo_eave', spd: 20 });
    const foeMoss = makeUnit({
      uid: 'foe_moss_dew',
      speciesId: 'corrode_moss',
      row: 'front',
      spd: 10,
      powerScaleBp: 10000,
      skillIds: ['uni_moss_dew'],
    });
    const foeCompound = makeUnit({
      uid: 'foe_compound',
      speciesId: 'seal_jade',
      row: 'back',
      spd: 8,
      powerScaleBp: 15000,
      skillIds: [compoundDebuffSkill.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeMoss, foeCompound],
      enemyIntents: [
        {
          actorUid: foeMoss.uid,
          skillId: 'uni_moss_dew',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeCompound.uid,
          skillId: compoundDebuffSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'missing_actor_uid',
          skillId: compoundDebuffSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const intents = vm.battle?.enemyIntents ?? [];

    // 1. Real CONTENT_PACK uni_moss_dew (locked as kind='debuff' by tests/ui-viewmodel.test.ts:544)
    expect(intents[0]?.kind).toBe('debuff');
    expect(intents[0]?.label).toContain('+2弱');
    expect(intents[0]?.label).toContain('自身回+12');
    expect(intents[0]?.shortLabel).toContain('回12');

    // 2. Compound debuff + scaled self-shield (10 * 1.5 = 15) + scaled self-heal (8 * 1.5 = 12)
    expect(intents[1]?.kind).toBe('debuff');
    expect(intents[1]?.label).toContain('+2蚀');
    expect(intents[1]?.label).toContain('自身盾+15');
    expect(intents[1]?.label).toContain('自身回+12');
    expect(intents[1]?.shortLabel).toContain('盾+15');
    expect(intents[1]?.shortLabel).toContain('回12');

    // 3. Missing actor graceful fallback (no NaN / +0)
    expect(intents[2]?.kind).toBe('debuff');
    expect(intents[2]?.label).toContain('自身叠盾');
    expect(intents[2]?.label).toContain('自身回复');
    expect(intents[2]?.label).not.toContain('NaN');
    expect(intents[2]?.shortLabel).toContain('叠盾');
    expect(intents[2]?.shortLabel).toContain('回复');
  });

  it('[Audit 3ac64cc7 P1-5c] validates Boss phaseThresholdsBp finite/range bounds and clears uncarried charge on phase transition in switch forecast', () => {
    const enterPokeSkill: SkillDef = {
      id: 'test_enter_poke_boss',
      name: '入阵轻击',
      description: '入阵对前排造成适中伤害',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const enterNukeSkill: SkillDef = {
      id: 'test_enter_nuke_boss',
      name: '入阵重斩',
      description: '入阵对前排造成高额伤害',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 180 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enterPokeSkill, enterNukeSkill],
    };

    const frontAlly = makeUnit({
      uid: 'ally_front_boss',
      speciesId: 'echo_eave',
      element: 'water',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 8,
      spd: 25,
      skillIds: ['basic_strike'],
    });
    const benchPoke = makeUnit({
      uid: 'ally_bench_poke',
      speciesId: 'corrode_moss',
      element: 'water',
      row: 'back',
      hp: 120,
      maxHp: 120,
      atk: 24,
      def: 8,
      shield: 0,
      spd: 12,
      skillIds: ['basic_strike', enterPokeSkill.id],
    });
    const benchNuke = makeUnit({
      uid: 'ally_bench_nuke',
      speciesId: 'corrode_moss',
      element: 'water',
      row: 'back',
      hp: 120,
      maxHp: 120,
      atk: 30,
      def: 8,
      shield: 0,
      spd: 12,
      skillIds: ['basic_strike', enterNukeSkill.id],
    });

    // 1. phaseThresholdsBp: [Number.NaN] must NOT poison bossSimNow.hp to NaN and drop boss attack
    const nanBoss = makeUnit({
      uid: 'boss_nan',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 120,
      maxHp: 200,
      shield: 0,
      atk: 28,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const nanRun = makeBattleRun({
      party: [frontAlly, benchPoke],
      activeIndex: 0,
      enemies: [nanBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: nanBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [Number.NaN],
        charge: null,
      }),
      enemyIntents: [
        {
          actorUid: nanBoss.uid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 23,
        },
      ],
    });
    const afterNanStep = step(nanRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualNanDmg =
      benchPoke.hp - (afterNanStep.party.members[1]?.hp ?? 0);
    expect(actualNanDmg).toBeGreaterThan(0);

    const nanVm = projectRunStateToViewModel(nanRun, { content: customPack });
    const nanForecast = nanVm.party[1]?.switchForecast;
    expect(nanForecast).toBeDefined();
    expect(Number.isFinite(nanForecast?.estimatedIncomingDamage)).toBe(true);
    expect(nanForecast?.estimatedIncomingDamage).toBe(actualNanDmg);

    // 2. Out-of-range phaseThresholdsBp: [0] and [10000] must NOT clamp lethal on_enter damage or fake phase transition
    const zeroFloorBoss = makeUnit({
      uid: 'boss_zero_bp',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 15,
      maxHp: 200,
      shield: 0,
      atk: 28,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    for (const invalidBp of [0, 10000]) {
      const invalidBpRun = makeBattleRun({
        party: [frontAlly, benchNuke],
        activeIndex: 0,
        enemies: [zeroFloorBoss],
        isBoss: true,
        bossState: makeBossState({
          archetypeId: 'f3_abyss',
          bossUid: zeroFloorBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [invalidBp],
          charge: null,
        }),
        enemyIntents: [
          {
            actorUid: zeroFloorBoss.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 23,
          },
        ],
      });
      const afterInvalidStep = step(invalidBpRun, { type: 'switch_active', memberIndex: 1 }, customPack);
      const actualInvalidDmg = benchNuke.hp - (afterInvalidStep.party.members[1]?.hp ?? 0);
      expect(actualInvalidDmg).toBe(0);

      const invalidVm = projectRunStateToViewModel(invalidBpRun, { content: customPack });
      expect(invalidVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    }

    // 3. [Audit c43eacc6 P1-4] Non-existent phase transition (f3_abyss has no phase 3 transition in registry)
    // must abort transition in liveAdapter just like mechanics.ts:635 — no fake phase advance, no charge wipe!
    const tankyFront = { ...frontAlly, hp: 300, maxHp: 300 };
    const tankyBenchPoke = { ...benchPoke, hp: 300, maxHp: 300 };
    const uncarriedBoss = makeUnit({
      uid: 'boss_uncarried',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 65,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const releaseCharge = makeBossCharge({
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 210,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
    });
    const uncarriedRun = makeBattleRun({
      party: [tankyFront, tankyBenchPoke],
      activeIndex: 0,
      enemies: [uncarriedBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: uncarriedBoss.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [5000, 3000],
        charge: releaseCharge,
      }),
      enemyIntents: [
        {
          actorUid: uncarriedBoss.uid,
          skillId: releaseCharge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 48,
        },
      ],
    });
    const afterUncarriedStep = step(uncarriedRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterUncarriedStep.battle?.bossState?.phase).toBe(2);
    const actualUncarriedDmg = tankyBenchPoke.hp - (afterUncarriedStep.party.members[1]?.hp ?? 0);
    expect(actualUncarriedDmg).toBeGreaterThan(0);

    const uncarriedVm = projectRunStateToViewModel(uncarriedRun, { content: customPack });
    expect(uncarriedVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualUncarriedDmg);

    // 3b. Non-existent phase 3 on f3_abyss also has NO HP floor (lethal on_enter kills boss cleanly in step() & forecast)
    const lethalFakeP3Boss = makeUnit({
      uid: 'boss_fake_p3_lethal',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 20,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const lethalFakeP3Run = makeBattleRun({
      party: [tankyFront, benchNuke],
      activeIndex: 0,
      enemies: [lethalFakeP3Boss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: lethalFakeP3Boss.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [5000, 3000],
        charge: releaseCharge,
      }),
      enemyIntents: [
        {
          actorUid: lethalFakeP3Boss.uid,
          skillId: releaseCharge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 48,
        },
      ],
    });
    const afterLethalFakeP3 = step(lethalFakeP3Run, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualLethalFakeP3Dmg = benchNuke.hp - (afterLethalFakeP3.party.members[1]?.hp ?? 0);
    expect(actualLethalFakeP3Dmg).toBe(0);
    const lethalFakeP3Vm = projectRunStateToViewModel(lethalFakeP3Run, { content: customPack });
    expect(lethalFakeP3Vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);

    // 4. Legitimate phase 1->2 transition where charge is interrupted (not carried) vs legitimately carried
    // 4a. Charge broken by on_enter shield_break right before phase 1->2 transition -> charge cleared, no ultimate damage
    const brokenThenPhaseBoss = makeUnit({
      uid: 'boss_broken_p2',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const p1ReleaseCharge = makeBossCharge({
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 150,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
    });
    const brokenThenPhaseRun = makeBattleRun({
      party: [tankyFront, tankyBenchPoke],
      activeIndex: 0,
      enemies: [brokenThenPhaseBoss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: brokenThenPhaseBoss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: p1ReleaseCharge,
      }),
      enemyIntents: [
        {
          actorUid: brokenThenPhaseBoss.uid,
          skillId: p1ReleaseCharge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 36,
        },
      ],
    });
    const afterBrokenP2 = step(brokenThenPhaseRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterBrokenP2.battle?.bossState?.phase).toBe(2);
    expect(afterBrokenP2.battle?.bossState?.charge).toBeNull();
    const actualBrokenP2Dmg = tankyBenchPoke.hp - (afterBrokenP2.party.members[1]?.hp ?? 0);
    expect(actualBrokenP2Dmg).toBe(0);
    const brokenP2Vm = projectRunStateToViewModel(brokenThenPhaseRun, { content: customPack });
    expect(brokenP2Vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualBrokenP2Dmg);

    // 4b. Legitimate carried charge across phase 1->2 (upgraded basePower 150->210) matches step() bit-for-bit
    const carriedP2Boss = makeUnit({
      uid: 'boss_carried_p2',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    const carriedP2Run = makeBattleRun({
      party: [tankyFront, tankyBenchPoke],
      activeIndex: 0,
      enemies: [carriedP2Boss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: carriedP2Boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: p1ReleaseCharge,
      }),
      enemyIntents: [
        {
          actorUid: carriedP2Boss.uid,
          skillId: p1ReleaseCharge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 36,
        },
      ],
    });
    const afterCarriedP2 = step(carriedP2Run, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterCarriedP2.battle?.bossState?.phase).toBe(2);
    const actualCarriedP2Dmg = tankyBenchPoke.hp - (afterCarriedP2.party.members[1]?.hp ?? 0);
    expect(actualCarriedP2Dmg).toBeGreaterThan(0);
    const carriedP2Vm = projectRunStateToViewModel(carriedP2Run, { content: customPack });
    expect(carriedP2Vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualCarriedP2Dmg);

    // 4c. [P2-2] Carried charge with out-of-range remainingTurns (e.g. 5 > chargeTurns=2) clamps cleanly against step()
    const overTurnsRun = makeBattleRun({
      party: [tankyFront, tankyBenchPoke],
      activeIndex: 0,
      enemies: [carriedP2Boss],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f3_abyss',
        bossUid: carriedP2Boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: makeBossCharge({
          ...p1ReleaseCharge,
          remainingTurns: 5,
          totalTurns: 5,
        }),
      }),
      enemyIntents: [
        {
          actorUid: carriedP2Boss.uid,
          skillId: p1ReleaseCharge.ultimateId,
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 0,
        },
      ],
    });
    const afterOverTurns = step(overTurnsRun, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterOverTurns.battle?.bossState?.phase).toBe(2);
    // Clamped to chargeTurns=2 during transition, then decremented to 1 at end of turn
    expect(afterOverTurns.battle?.bossState?.charge?.remainingTurns).toBe(1);
    expect(afterOverTurns.battle?.bossState?.charge?.totalTurns).toBe(2);
    const actualOverTurnsDmg = tankyBenchPoke.hp - (afterOverTurns.party.members[1]?.hp ?? 0);
    const overTurnsVm = projectRunStateToViewModel(overTurnsRun, { content: customPack });
    expect(overTurnsVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualOverTurnsDmg);
  });

  it('[Audit c43eacc6 P1-4] ignores zero, negative, NaN, and non-finite power on structured shield/heal effects in enemy debuff & support intents', () => {
    const zeroPowerDebuffSkill: SkillDef = {
      id: 'test_debuff_zero_rider',
      name: '空甲蚀息',
      description: '施加蚀毒但护盾/回血数值为0',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'shield', power: 0 },
        { kind: 'heal', power: 0 },
      ],
    };
    const nanPowerDebuffSkill: SkillDef = {
      id: 'test_debuff_nan_rider',
      name: '裂甲蚀息',
      description: '施加蚀毒但护盾/回血数值非法',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'shield', power: Number.NaN },
        { kind: 'heal', power: -4 },
      ],
    };
    const zeroPowerSelfBuffSkill: SkillDef = {
      id: 'test_self_zero_support',
      name: '空势凝焰',
      description: '自身蓄势但附带零值护盾与非有限回血',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'ember', stacks: 1, target: 'self' },
        { kind: 'shield', power: 0 },
        { kind: 'heal', power: Number.NaN },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        zeroPowerDebuffSkill,
        nanPowerDebuffSkill,
        zeroPowerSelfBuffSkill,
      ],
    };

    const ally = makeUnit({ uid: 'ally_zero_rider', speciesId: 'echo_eave', spd: 20 });
    const foeZero = makeUnit({
      uid: 'foe_zero_rider',
      speciesId: 'corrode_moss',
      row: 'front',
      spd: 10,
      skillIds: [zeroPowerDebuffSkill.id],
    });
    const foeNan = makeUnit({
      uid: 'foe_nan_rider',
      speciesId: 'seal_jade',
      row: 'back',
      spd: 9,
      skillIds: [nanPowerDebuffSkill.id],
    });
    const foeSelfZero = makeUnit({
      uid: 'foe_self_zero',
      speciesId: 'ember_candle',
      row: 'back',
      spd: 8,
      skillIds: [zeroPowerSelfBuffSkill.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeZero, foeNan, foeSelfZero],
      enemyIntents: [
        {
          actorUid: foeZero.uid,
          skillId: zeroPowerDebuffSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeNan.uid,
          skillId: nanPowerDebuffSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'missing_actor_zero_uid',
          skillId: nanPowerDebuffSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeSelfZero.uid,
          skillId: zeroPowerSelfBuffSkill.id,
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const intents = vm.battle?.enemyIntents ?? [];

    // 1-3. Composite debuff with power: 0 / NaN / -4 must NOT falsely display 自身叠盾 or 自身回复
    for (const idx of [0, 1, 2]) {
      const intent = intents[idx];
      expect(intent?.kind).toBe('debuff');
      expect(intent?.label).toContain('+2蚀');
      expect(intent?.label).not.toContain('自身叠盾');
      expect(intent?.label).not.toContain('自身回复');
      expect(intent?.label).not.toContain('自身盾');
      expect(intent?.label).not.toContain('自身回');
      expect(intent?.label).not.toContain('NaN');
      expect(intent?.shortLabel).not.toContain('叠盾');
      expect(intent?.shortLabel).not.toContain('回复');
      expect(intent?.shortLabel).not.toContain('NaN');
    }

    // 4. Friendly self-buff with power: 0 shield & power: NaN heal must NOT mislabel as 叠盾/回复
    const selfIntent = intents[3];
    expect(selfIntent?.kind).toBe('debuff');
    expect(selfIntent?.label).toContain('蓄势');
    expect(selfIntent?.label).not.toContain('叠盾');
    expect(selfIntent?.label).not.toContain('回复');
    expect(selfIntent?.shortLabel).not.toContain('叠盾');
    expect(selfIntent?.shortLabel).not.toContain('回复');
  });

  it('[Audit 5553ceee P1-2] ignores legacy effect: shield/heal when structured effects are present on self-buff and hostile debuff intents', () => {
    const selfBuffLegacyShieldSkill: SkillDef = {
      id: 'test_self_buff_legacy_shield',
      name: '空甲蓄焰',
      description: '遗留 effect 为 shield 但结构化效果为蓄势+零盾',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'ember', stacks: 1, target: 'self' },
        { kind: 'shield', power: 0 },
      ],
    };
    const hostileDebuffLegacyShieldSkill: SkillDef = {
      id: 'test_hostile_debuff_legacy_shield',
      name: '蚀雾伪盾',
      description: '敌对削弱技能携带遗留 effect: shield 与零威力盾',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'shield', power: 0 },
      ],
    };
    const hostileDebuffLegacyHealSkill: SkillDef = {
      id: 'test_hostile_debuff_legacy_heal',
      name: '蚀雾伪愈',
      description: '敌对削弱技能携带遗留 effect: heal 与零威力回血',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'heal',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'heal', power: 0 },
      ],
    };
    const selfNegShieldSkill: SkillDef = {
      id: 'test_self_neg_shield_legacy',
      name: '负盾空势',
      description: '自身技能仅含负威力护盾且遗留 effect: shield',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: -3 }],
    };
    const hostileZeroShieldOnlySkill: SkillDef = {
      id: 'test_hostile_zero_shield_only',
      name: '敌对空盾',
      description: 'targetSide 为 player 时零威力盾不得回退为 shield',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 0 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        selfBuffLegacyShieldSkill,
        hostileDebuffLegacyShieldSkill,
        hostileDebuffLegacyHealSkill,
        selfNegShieldSkill,
        hostileZeroShieldOnlySkill,
      ],
    };

    const ally = makeUnit({ uid: 'ally_p1_2', speciesId: 'echo_eave', spd: 20 });
    const foeSelf = makeUnit({
      uid: 'foe_p1_2_self',
      speciesId: 'ember_candle',
      row: 'front',
      spd: 12,
      skillIds: [selfBuffLegacyShieldSkill.id],
    });
    const foeHostile = makeUnit({
      uid: 'foe_p1_2_hostile',
      speciesId: 'corrode_moss',
      row: 'back',
      spd: 11,
      skillIds: [hostileDebuffLegacyShieldSkill.id],
    });
    const foeHostileHeal = makeUnit({
      uid: 'foe_p1_2_hostile_heal',
      speciesId: 'corrode_silt',
      row: 'back',
      spd: 10,
      skillIds: [hostileDebuffLegacyHealSkill.id],
    });
    const foeSelfNeg = makeUnit({
      uid: 'foe_p1_2_self_neg',
      speciesId: 'seal_jade',
      row: 'back',
      spd: 9,
      skillIds: [selfNegShieldSkill.id],
    });
    const foeHostileZero = makeUnit({
      uid: 'foe_p1_2_hostile_zero',
      speciesId: 'seal_jade',
      row: 'back',
      spd: 8,
      skillIds: [hostileZeroShieldOnlySkill.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [foeSelf, foeHostile, foeHostileHeal, foeSelfNeg, foeHostileZero],
      enemyIntents: [
        {
          actorUid: foeSelf.uid,
          skillId: selfBuffLegacyShieldSkill.id,
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeHostile.uid,
          skillId: hostileDebuffLegacyShieldSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeHostileHeal.uid,
          skillId: hostileDebuffLegacyHealSkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeSelfNeg.uid,
          skillId: selfNegShieldSkill.id,
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: foeHostileZero.uid,
          skillId: hostileZeroShieldOnlySkill.id,
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const intents = vm.battle?.enemyIntents ?? [];

    // 1. Self-buff + zero shield with legacy effect: 'shield' -> kind: 'debuff', no '叠盾'
    const selfBuffIntent = intents[0];
    expect(selfBuffIntent?.kind).toBe('debuff');
    expect(selfBuffIntent?.kind).not.toBe('shield');
    expect(selfBuffIntent?.label).toContain('蓄势');
    expect(selfBuffIntent?.label).not.toContain('叠盾');
    expect(selfBuffIntent?.shortLabel).not.toContain('叠盾');

    // 2. Hostile debuff with legacy effect: 'shield' -> kind: 'debuff', contains '+2蚀', not 'shield'
    const hostileShieldIntent = intents[1];
    expect(hostileShieldIntent?.kind).toBe('debuff');
    expect(hostileShieldIntent?.kind).not.toBe('shield');
    expect(hostileShieldIntent?.label).toContain('+2蚀');
    expect(hostileShieldIntent?.label).not.toContain('叠盾');
    expect(hostileShieldIntent?.shortLabel).not.toContain('叠盾');

    // 3. Hostile debuff with legacy effect: 'heal' -> kind: 'debuff', contains '+2蚀', not 'heal'
    const hostileHealIntent = intents[2];
    expect(hostileHealIntent?.kind).toBe('debuff');
    expect(hostileHealIntent?.label).toContain('+2蚀');
    expect(hostileHealIntent?.label).not.toContain('回复');
    expect(hostileHealIntent?.shortLabel).not.toContain('回复');

    // 4. Negative-power shield stub must NOT fall back to 'shield'
    const selfNegIntent = intents[3];
    expect(selfNegIntent?.kind).toBe('debuff');
    expect(selfNegIntent?.label).not.toContain('叠盾');

    // 5. Hostile targetSide: 'player' with pure zero-power shield must NOT fall back to 'shield'
    const hostileZeroIntent = intents[4];
    expect(hostileZeroIntent?.kind).toBe('debuff');
    expect(hostileZeroIntent?.label).not.toContain('叠盾');
  });
});
