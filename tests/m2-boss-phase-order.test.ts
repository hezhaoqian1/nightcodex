import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type BossBattleState,
  type BossChargeState,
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
    element: overrides.element ?? species?.element ?? 'fire',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 4,
    hp: overrides.hp ?? 180,
    maxHp: overrides.maxHp ?? Math.max(180, overrides.hp ?? 180),
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 24,
    def: overrides.def ?? 8,
    spd: overrides.spd ?? 12,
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
    element: 'fire',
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

function makeCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: overrides.ultimateId ?? 'fume_blight',
    element: overrides.element ?? 'fire',
    targetRow: overrides.targetRow ?? 'all',
    basePower: overrides.basePower ?? 90,
    pierceShield: overrides.pierceShield ?? false,
    remainingTurns: overrides.remainingTurns ?? 2,
    totalTurns: overrides.totalTurns ?? 2,
    interruptKinds: overrides.interruptKinds ?? ['charge_lock'],
    backlashDamageBp: overrides.backlashDamageBp ?? 1200,
    backlashWeakness: overrides.backlashWeakness ?? 2,
    backlashVulnerable: overrides.backlashVulnerable ?? 2,
  };
}

function makeBossState(
  bossUid: string,
  overrides: Partial<BossBattleState> = {},
): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid,
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
  };
}

function makeBattleRun(opts: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly encounterId?: string;
  readonly turn?: number;
  readonly floor?: number;
}): RunState {
  const base = createRun(20261210, {
    starterParty: [{ speciesId: 'seal_stele' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? 3,
    phase: 'battle',
    party: {
      ...base.party,
      members: opts.party,
      activeIndex: opts.activeIndex ?? 0,
    },
    battle: {
      encounterId: opts.encounterId ?? 'enc_f3_boss_abyss',
      isBoss: true,
      turn: opts.turn ?? 2,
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
      bossState: opts.bossState,
    },
  };
}

describe('[M2-C] Boss phase transition vs replacement on_enter & enemy EOT status decay order', () => {
  it('1. runs boss phase transition BEFORE incoming on_enter when switch dischargePendingEcho crosses P2 threshold', () => {
    const waitSkill = makeSkill({
      id: 'test_m2c_boss_wait',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const enterDebuffStrike = makeSkill({
      id: 'test_m2c_enter_strike',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      effects: [
        { kind: 'damage', power: 120 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    });
    const pack = withCustomSkills([waitSkill, enterDebuffStrike]);

    const outgoing = makeUnit({
      uid: 'ally_out',
      speciesId: 'echo_bell',
      element: 'wood',
      row: 'front',
      hp: 180,
      maxHp: 180,
      spd: 30,
      statuses: [{ id: 'pending_echo', stacks: 40, duration: 2 }],
      skillIds: ['basic_strike'],
    });
    const incoming = makeUnit({
      uid: 'ally_in',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 180,
      maxHp: 180,
      atk: 30,
      spd: 25,
      skillIds: ['basic_strike', enterDebuffStrike.id],
    });
    const boss = makeUnit({
      uid: 'boss_abyss_1',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      def: 6,
      spd: 5,
      skillIds: [waitSkill.id],
    });

    const run = makeBattleRun({
      party: [outgoing, incoming],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeBossState(boss.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });

    const next = step(run, { type: 'switch_active', memberIndex: 1 }, pack);
    const phaseIdx = next.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.bossUid === boss.uid && e.toPhase === 2,
    );
    const enterAtkIdx = next.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === enterDebuffStrike.id,
    );

    expect(phaseIdx).toBeGreaterThanOrEqual(0);
    expect(enterAtkIdx).toBeGreaterThan(phaseIdx);

    const bossAfter = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfter).toBeDefined();
    // Incoming on_enter struck P2's 84 shield (rather than being wasted against P1 HP floor)
    expect(bossAfter!.shield).toBeLessThan(84);
    // Vulnerable(2) applied by incoming on_enter survived P2 cleanseDebuffs -> decayed 2 -> 1 at EOT
    const vulnAfter = bossAfter!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0;
    expect(vulnAfter).toBe(1);
  });

  it('2. runs boss phase transition BEFORE replacement on_enter after counter-kill, while party wipe emits zero phase transition', () => {
    const heavyStrike = makeSkill({
      id: 'test_m2c_heavy_strike',
      element: 'earth',
      target: 'enemy_active',
      effect: 'damage',
      power: 140,
      effects: [{ kind: 'damage', power: 140 }],
    });
    const bossLethalCounter = makeSkill({
      id: 'test_m2c_boss_counter',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 400,
      effects: [{ kind: 'damage', power: 400 }],
    });
    const bossWait = makeSkill({
      id: 'test_m2c_boss_wait2',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const replacementEnter = makeSkill({
      id: 'test_m2c_repl_enter',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      effects: [
        { kind: 'damage', power: 120 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    });
    const pack = withCustomSkills([heavyStrike, bossLethalCounter, bossWait, replacementEnter]);

    const glassAlly = makeUnit({
      uid: 'ally_glass',
      speciesId: 'ember_candle',
      element: 'earth',
      row: 'front',
      hp: 10,
      maxHp: 120,
      atk: 30,
      def: 0,
      spd: 30,
      skillIds: [heavyStrike.id],
    });
    const replacementAlly = makeUnit({
      uid: 'ally_repl',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 220,
      maxHp: 220,
      atk: 30,
      def: 10,
      spd: 20,
      skillIds: [bossWait.id, replacementEnter.id],
    });
    const boss = makeUnit({
      uid: 'boss_abyss_2',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 4,
      spd: 5,
      skillIds: [bossWait.id, bossLethalCounter.id],
    });

    // 2A: 2 allies -> active dies to boss counter after pushing P2 -> P2 MUST precede replacement on_enter
    const run2A = makeBattleRun({
      party: [glassAlly, replacementAlly],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeBossState(boss.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });
    const next2A = step(run2A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const phaseIdx = next2A.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.bossUid === boss.uid && e.toPhase === 2,
    );
    const replAtkIdx = next2A.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === replacementEnter.id,
    );
    expect(phaseIdx).toBeGreaterThanOrEqual(0);
    expect(replAtkIdx).toBeGreaterThan(phaseIdx);
    const bossAfter2A = next2A.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfter2A!.shield).toBeLessThan(84);
    expect(bossAfter2A!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(1);

    // 2B: solo ally dies to boss counter -> gameover with ZERO boss_phase_changed / boss_summoned
    const run2B = makeBattleRun({
      party: [glassAlly],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeBossState(boss.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });
    const next2B = step(run2B, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(next2B.phase).toBe('gameover');
    expect(next2B.lastEvents.some((e) => e.type === 'boss_phase_changed')).toBe(false);
    expect(next2B.lastEvents.some((e) => e.type === 'boss_summoned')).toBe(false);
  });

  it('3. runs enemy EOT runBossPostAction BEFORE decayEnemyTransientStatusesForBoss so EOT charge_lock:1 interrupts charging Boss', () => {
    const waitSkill = makeSkill({
      id: 'test_m2c_wait3',
      element: 'fire',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const bossEotJab = makeSkill({
      id: 'test_m2c_boss_eot_jab',
      element: 'fire',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    });
    const allyOnHitChargeLock = makeSkill({
      id: 'test_m2c_ally_on_hit_lock',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      effects: [
        { kind: 'damage', power: 20 },
        { kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'target' },
      ],
    });
    const pack = withCustomSkills([waitSkill, bossEotJab, allyOnHitChargeLock]);

    const ally = makeUnit({
      uid: 'ally_lock3',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'front',
      hp: 240,
      maxHp: 240,
      spd: 30,
      skillIds: [waitSkill.id, allyOnHitChargeLock.id],
    });
    const boss = makeUnit({
      uid: 'boss_fume_3',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      spd: 5,
      skillIds: [waitSkill.id, bossEotJab.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [boss],
      encounterId: 'enc_f3_boss_fume',
      bossState: makeBossState(boss.uid, {
        archetypeId: 'f3_fume',
        charge: makeCharge({ interruptKinds: ['charge_lock'], backlashVulnerable: 2 }),
      }),
    });

    const next = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(
      next.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'charge_lock',
      ),
    ).toBe(true);
    expect(next.battle?.bossState?.charge).toBeNull();
    const bossAfter = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfter).toBeDefined();
    // Backlash vulnerable(2) preserved through EOT decay; charge_lock(1) decayed to 0
    expect(bossAfter!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(2);
    expect(bossAfter!.statuses.find((s) => s.id === 'charge_lock')?.stacks ?? 0).toBe(0);
  });

  it('4. clears bossInterruptVulnProtected when a subsequent phase transition cleanses debuffs so later non-interrupt vulnerable decays normally', () => {
    const breakAndPushP2 = makeSkill({
      id: 'test_m2c_break_and_p2',
      element: 'earth',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      effects: [{ kind: 'damage', power: 15 }],
    });
    const bossWait4 = makeSkill({
      id: 'test_m2c_boss_wait4',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const bossEotJab4 = makeSkill({
      id: 'test_m2c_boss_eot_jab4',
      element: 'water',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 35,
      effects: [{ kind: 'damage', power: 35 }],
    });
    // Ally on_hit applies vulnerable: 2 + enough damage to push Boss into P2 during EOT?
    // Even cleaner: Player action interrupts charging Boss (shield_break -> vuln=2, protected=2),
    // Boss's own active action takes corrode? No: Player action interrupts Boss (hp 150 -> 120, still P1 > 100),
    // then Boss has corrode: 30 at EOT pushing Boss 120 -> 100 (P2 cleanseDebuffs -> vuln cleared to 0!),
    // then Boss's own on_turn_end jabs ally -> ally's on_hit applies fresh non-interrupt vulnerable: 2!
    // At end of enemy EOT, fresh vulnerable: 2 MUST decay 2 -> 1 (NOT stay protected at 2!).
    const allyOnHitVuln = makeSkill({
      id: 'test_m2c_ally_on_hit_vuln',
      element: 'wood',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      effects: [
        { kind: 'damage', power: 15 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    });
    const pack = withCustomSkills([breakAndPushP2, bossWait4, bossEotJab4, allyOnHitVuln]);

    const ally = makeUnit({
      uid: 'ally_vuln4',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 240,
      maxHp: 240,
      atk: 18,
      def: 10,
      spd: 30,
      skillIds: [breakAndPushP2.id, allyOnHitVuln.id],
    });
    // Boss maxHp=200, P2 threshold=100. Shield=5 -> ally breaks shield -> interrupt backlash 12% (24 dmg)
    // leaving boss around ~115 HP (still P1, bossInterruptVulnProtected=2).
    // Corrode stacks=40 ticks at enemy EOT -> clamps boss to 100 HP -> P2 cleanseDebuffs clears vuln!
    // Then boss on_turn_end jabs ally -> ally on_hit applies fresh vulnerable: 2!
    const boss = makeUnit({
      uid: 'boss_abyss_4',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 180,
      maxHp: 200,
      shield: 5,
      atk: 18,
      def: 8,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 30, duration: 2 }],
      skillIds: [bossWait4.id, bossEotJab4.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [boss],
      bossState: makeBossState(boss.uid, {
        archetypeId: 'f3_abyss',
        phase: 1,
        phaseThresholdsBp: [5000],
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
          backlashVulnerable: 2,
        }),
      }),
    });

    const next = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const interruptIdx = next.lastEvents.findIndex(
      (e) => e.type === 'boss_charge_interrupted' && e.bossUid === boss.uid,
    );
    const phaseIdx = next.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.bossUid === boss.uid && e.toPhase === 2,
    );
    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(interruptIdx);

    const bossAfter = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfter).toBeDefined();
    // Same-turn interrupt vulnerable(2) survives P2 cleanse (R18 #1), then fresh non-interrupt vulnerable(2)
    // stacks to 4 and decays by 1 down to 3 (preserving the 2 protected interrupt stacks).
    expect(bossAfter!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(3);
  });

  it('5. triggers clear_adds interrupt when sole add faints from EOT corrode and preserves backlash vulnerable', () => {
    const waitSkill5 = makeSkill({
      id: 'test_m2c_wait5',
      element: 'fire',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const pack = withCustomSkills([waitSkill5]);

    const ally = makeUnit({
      uid: 'ally_5',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 240,
      maxHp: 240,
      spd: 30,
      skillIds: [waitSkill5.id],
    });
    const boss = makeUnit({
      uid: 'boss_fume_5',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      spd: 5,
      skillIds: [waitSkill5.id],
    });
    const dyingAdd = makeUnit({
      uid: 'add_corrode_5',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'back',
      hp: 3,
      maxHp: 60,
      shield: 0,
      spd: 4,
      statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
      skillIds: [waitSkill5.id],
    });

    const run = makeBattleRun({
      party: [ally],
      enemies: [boss, dyingAdd],
      encounterId: 'enc_f3_boss_fume',
      bossState: makeBossState(boss.uid, {
        archetypeId: 'f3_fume',
        charge: makeCharge({ interruptKinds: ['clear_adds'], backlashVulnerable: 2 }),
      }),
    });

    const next = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(
      next.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(next.battle?.bossState?.charge).toBeNull();
    const bossAfter = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfter!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(2);
  });

  it('6. [Audit c910e9b2 P1-A] runs boss phase transition BEFORE replacement on_enter inside enemy structured skill onImmediateBreakOrHit and recaptures enemyBossSnap', () => {
    const allyWait6 = makeSkill({
      id: 'test_m2c_wait6',
      element: 'earth',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const bossHpCostKill = makeSkill({
      id: 'test_m2c_boss_hpcost_kill',
      element: 'water',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      cost: { type: 'hp_pct', amount: 1000 },
      effects: [{ kind: 'damage', power: 120 }],
    });
    const replEnter6 = makeSkill({
      id: 'test_m2c_repl_enter6',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      effects: [
        { kind: 'damage', power: 120 },
        { kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' },
      ],
    });
    const pack = withCustomSkills([allyWait6, bossHpCostKill, replEnter6]);

    // Front ally has shield: 4 & hp: 5 so enemy structured skill triggers onImmediateBreakOrHit -> promoteReplacementIfNeeded
    // Boss hp: 105/200 -> 10% hp_pct cost (20) clamps boss to P2 floor 100 BEFORE hitting front ally!
    const front6 = makeUnit({
      uid: 'ally_front6',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 5,
      maxHp: 120,
      shield: 4,
      def: 2,
      spd: 5,
      skillIds: [allyWait6.id],
    });
    const repl6 = makeUnit({
      uid: 'ally_repl6',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 220,
      maxHp: 220,
      atk: 30,
      def: 10,
      spd: 5,
      skillIds: [allyWait6.id, replEnter6.id],
    });
    const boss6 = makeUnit({
      uid: 'boss_abyss_6',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 6,
      spd: 30,
      skillIds: [bossHpCostKill.id],
    });

    const run6 = makeBattleRun({
      party: [front6, repl6],
      activeIndex: 0,
      enemies: [boss6],
      bossState: makeBossState(boss6.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });

    const next6 = step(run6, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const phaseIdx = next6.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.bossUid === boss6.uid && e.toPhase === 2,
    );
    const replAtkIdx = next6.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.skillId === replEnter6.id,
    );
    expect(phaseIdx).toBeGreaterThanOrEqual(0);
    expect(replAtkIdx).toBeGreaterThan(phaseIdx);
    const bossAfter6 = next6.battle?.enemies.find((e) => e.uid === boss6.uid);
    expect(bossAfter6).toBeDefined();
    expect(bossAfter6!.shield).toBeLessThan(84);
    expect(bossAfter6!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(1);
  });

  it('7. [Audit c910e9b2 P1-B] preserves advanced rngState and summoned species codex on gameover during handleBattleSwitch chain replacement', () => {
    const enterStrike7 = makeSkill({
      id: 'test_m2c_enter_strike7',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      effects: [{ kind: 'damage', power: 120, pierceShield: true }],
    });
    const enterAoeStrike7 = makeSkill({
      id: 'test_m2c_enter_aoe_strike7',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'damage',
      power: 60,
      effects: [{ kind: 'damage', power: 60, pierceShield: true }],
    });
    const bossLethalCounter7 = makeSkill({
      id: 'test_m2c_boss_counter7',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 500,
      effects: [{ kind: 'damage', power: 500 }],
    });
    const bossWait7 = makeSkill({
      id: 'test_m2c_boss_wait7',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const pack = withCustomSkills([enterStrike7, enterAoeStrike7, bossLethalCounter7, bossWait7]);

    // Slot 0 already fainted (triggers forced switch path handleBattleSwitch);
    // Slot 1 enters -> pushes Boss to P2 (summons corrode_silt -> updates rngState & codex) & dies to boss counter;
    // Slot 2 chain-enters with AoE -> hits escort7 -> escort7 counters & kills Slot 2 -> party wipe gameover!
    const dead0 = makeUnit({
      uid: 'ally_dead0',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 0,
      maxHp: 120,
      skillIds: [bossWait7.id],
    });
    const fragile1 = makeUnit({
      uid: 'ally_fragile1',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 120,
      atk: 30,
      def: 0,
      skillIds: [bossWait7.id, enterStrike7.id],
    });
    const fragile2 = makeUnit({
      uid: 'ally_fragile2',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 120,
      atk: 30,
      def: 0,
      skillIds: [bossWait7.id, enterAoeStrike7.id],
    });
    const boss7 = makeUnit({
      uid: 'boss_abyss_7',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 45,
      def: 4,
      skillIds: [bossWait7.id, bossLethalCounter7.id],
    });
    const escort7 = makeUnit({
      uid: 'escort_abyss_7',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 45,
      def: 4,
      skillIds: [bossWait7.id, bossLethalCounter7.id],
    });

    const baseRun7 = makeBattleRun({
      party: [dead0, fragile1, fragile2],
      activeIndex: 0,
      enemies: [boss7, escort7],
      bossState: makeBossState(boss7.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });
    // Ensure corrode_silt is NOT yet marked seen in codex before the forced switch
    const { corrode_silt: _omitted, ...restEntries } = baseRun7.codex.entries;
    const run7: RunState = {
      ...baseRun7,
      codex: {
        ...baseRun7.codex,
        entries: restEntries,
      },
    };

    const next7 = step(run7, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(next7.phase).toBe('gameover');
    expect(
      next7.lastEvents.some(
        (e) => e.type === 'boss_summoned' && e.speciesId === 'corrode_silt',
      ),
    ).toBe(true);
    // rngState MUST reflect the summon RNG draw (not stale pre-switch state!)
    expect(next7.rngState).not.toEqual(run7.rngState);
    // codex MUST include summoned corrode_silt as seen
    expect(next7.codex.entries['corrode_silt']?.seenCount ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('8. [Audit f2c73365 M2-C P1] flushes boss phase transition after player EOT on_turn_end BEFORE player dischargePendingEcho so pending_echo is not swallowed for 0 damage by P1 HP floor', () => {
    const wait8 = makeSkill({
      id: 'test_m2c_wait8',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const playerEotJab8 = makeSkill({
      id: 'test_m2c_player_eot_jab8',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 50,
      effects: [{ kind: 'damage', power: 50 }],
    });
    const pack8 = withCustomSkills([wait8, playerEotJab8]);

    const ally8 = makeUnit({
      uid: 'ally_echo8',
      speciesId: 'echo_eave',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 8,
      spd: 30,
      statuses: [{ id: 'pending_echo', stacks: 25, duration: 2 }],
      skillIds: [wait8.id, playerEotJab8.id],
    });
    // Boss maxHp=200, P2 threshold=100, current hp=105 -> player EOT jab clamps Boss to 100!
    // P2 transition MUST run BEFORE player dischargePendingEcho so echo hits P2's 84 shield (NOT 0 dmg vs P1 floor)!
    const boss8 = makeUnit({
      uid: 'boss_abyss_8',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      def: 6,
      spd: 5,
      skillIds: [wait8.id],
    });
    const run8 = makeBattleRun({
      party: [ally8],
      enemies: [boss8],
      bossState: makeBossState(boss8.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });

    const next8 = step(run8, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack8);
    const phaseIdx = next8.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.bossUid === boss8.uid && e.toPhase === 2,
    );
    const echoIdx = next8.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.actorUid === ally8.uid && e.skillId === 'echo_discharge',
    );
    expect(phaseIdx).toBeGreaterThanOrEqual(0);
    expect(echoIdx).toBeGreaterThan(phaseIdx);
    const echoEv = next8.lastEvents[echoIdx];
    if (echoEv?.type === 'attack_resolved') {
      expect(echoEv.blockedByShield).toBeGreaterThan(0);
    }
    const bossAfter8 = next8.battle?.enemies.find((e) => e.uid === boss8.uid);
    expect(bossAfter8).toBeDefined();
    expect(bossAfter8!.shield).toBeLessThan(84);
  });

  it('9. [Audit f2c73365 M2-C P1] flushes boss post-action after enemy EOT on_turn_end BEFORE enemy dischargePendingEcho so killed or P2-cleansed Boss never fires ghost pending_echo', () => {
    const wait9 = makeSkill({
      id: 'test_m2c_wait9',
      element: 'fire',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const bossEotJab9 = makeSkill({
      id: 'test_m2c_boss_eot_jab9',
      element: 'fire',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 25,
      effects: [{ kind: 'damage', power: 25 }],
    });
    const allyCounterLock9 = makeSkill({
      id: 'test_m2c_ally_counter_lock9',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      effects: [
        { kind: 'damage', power: 5 },
        { kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'target' },
      ],
    });
    const allyCounterHeavy9 = makeSkill({
      id: 'test_m2c_ally_counter_heavy9',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 80,
      effects: [{ kind: 'damage', power: 80 }],
    });
    const pack9 = withCustomSkills([wait9, bossEotJab9, allyCounterLock9, allyCounterHeavy9]);

    // 9A. Lethal interrupt backlash from player on_hit counter during Boss EOT on_turn_end:
    // Boss (hp: 20, maxHp: 200, backlash 12% = 24 lethal, pending_echo: 35) MUST die BEFORE discharging ghost pending_echo!
    const ally9A = makeUnit({
      uid: 'ally_9a',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'front',
      hp: 240,
      maxHp: 240,
      atk: 10,
      def: 10,
      spd: 30,
      skillIds: [wait9.id, allyCounterLock9.id],
    });
    const boss9A = makeUnit({
      uid: 'boss_fume_9a',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 20,
      maxHp: 200,
      shield: 0,
      atk: 16,
      def: 8,
      spd: 5,
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 2 }],
      skillIds: [wait9.id, bossEotJab9.id],
    });
    const run9A = makeBattleRun({
      party: [ally9A],
      enemies: [boss9A],
      encounterId: 'enc_f3_boss_fume',
      bossState: makeBossState(boss9A.uid, {
        archetypeId: 'f3_fume',
        phase: 2,
        charge: makeCharge({ interruptKinds: ['charge_lock'], backlashDamageBp: 1200 }),
      }),
    });
    const next9A = step(run9A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack9);
    expect(
      next9A.lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted' && e.bossUid === boss9A.uid,
      ),
    ).toBe(true);
    expect(
      next9A.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === boss9A.uid && e.skillId === 'echo_discharge',
      ),
    ).toBe(false);

    // 9B. P2 phase transition cleanseDebuffs from player on_hit counter during Boss EOT on_turn_end:
    // Boss (f3_abyss, hp: 105/200, pending_echo: 35) transitions to P2 (cleanses pending_echo) BEFORE enemy dischargePendingEcho!
    const ally9B = makeUnit({
      uid: 'ally_9b',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 240,
      maxHp: 240,
      atk: 30,
      def: 10,
      spd: 30,
      skillIds: [wait9.id, allyCounterHeavy9.id],
    });
    const boss9B = makeUnit({
      uid: 'boss_abyss_9b',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 16,
      def: 6,
      spd: 5,
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 2 }],
      skillIds: [wait9.id, bossEotJab9.id],
    });
    const run9B = makeBattleRun({
      party: [ally9B],
      enemies: [boss9B],
      bossState: makeBossState(boss9B.uid, { archetypeId: 'f3_abyss', phase: 1, phaseThresholdsBp: [5000] }),
    });
    const next9B = step(run9B, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack9);
    expect(
      next9B.lastEvents.some(
        (e) => e.type === 'boss_phase_changed' && e.bossUid === boss9B.uid && e.toPhase === 2,
      ),
    ).toBe(true);
    expect(
      next9B.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === boss9B.uid && e.skillId === 'echo_discharge',
      ),
    ).toBe(false);
  });

  it('10. [Audit f2c73365 liveAdapter P2] aligns EOT corrode boss shield_break interrupt and fixed enemyEotCount summon snapshot in switchForecast 1:1 with step()', () => {
    const wait10 = makeSkill({
      id: 'test_m2c_wait10',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const summonEotBlast = makeSkill({
      id: 'test_m2c_summon_eot_blast',
      element: 'water',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      effects: [{ kind: 'damage', power: 45 }],
    });
    const pack10: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, wait10, summonEotBlast],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_silt' ? { ...sp, skillIds: [wait10.id, summonEotBlast.id] } : sp,
      ),
    };

    // 10A. Boss EOT corrode breaks Boss shield -> shield_break interrupt backlash kills Boss BEFORE pending_echo:
    const active10A = makeUnit({
      uid: 'ally_10a_act',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 30,
      skillIds: [wait10.id],
    });
    const bench10A = makeUnit({
      uid: 'ally_10a_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 25,
      skillIds: [wait10.id],
    });
    const boss10A = makeUnit({
      uid: 'boss_abyss_10a',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 20,
      maxHp: 200,
      shield: 3,
      spd: 5,
      statuses: [
        { id: 'corrode', stacks: 2, duration: 2 },
        { id: 'pending_echo', stacks: 35, duration: 2 },
      ],
      skillIds: [wait10.id],
    });
    const escort10A = makeUnit({
      uid: 'escort_10a',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 4,
      skillIds: [wait10.id],
    });
    const base10A = makeBattleRun({
      party: [active10A, bench10A],
      activeIndex: 0,
      enemies: [boss10A, escort10A],
      bossState: makeBossState(boss10A.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
        }),
      }),
    });
    const run10A: RunState = {
      ...base10A,
      battle: {
        ...base10A.battle!,
        enemyIntents: buildEnemyIntents(
          [boss10A, escort10A],
          active10A,
          base10A.battle!.turn,
          pack10,
          base10A.battle!.skillCooldowns,
          3,
          [active10A, bench10A],
        ),
      },
    };
    const vm10A = projectRunStateToViewModel(run10A, { content: pack10 });
    const fc10A = vm10A.party[1]?.switchForecast;
    const after10A = step(run10A, { type: 'switch_active', memberIndex: 1 }, pack10);
    const actualLoss10A = bench10A.hp - after10A.party.members[1]!.hp;
    expect(actualLoss10A).toBe(0);
    expect(fc10A).toBeDefined();
    expect(fc10A!.estimatedNetDamage).toBe(actualLoss10A);

    // 10B. Boss EOT corrode triggers P2 summon (corrode_silt with on_turn_end passive):
    // Newly summoned add MUST NOT run EOT on the summon turn (matches combat.ts:3621 enemyEotCount snapshot)!
    const boss10B = makeUnit({
      uid: 'boss_abyss_10b',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 103,
      maxHp: 200,
      shield: 0,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: [wait10.id],
    });
    const base10B = makeBattleRun({
      party: [active10A, bench10A],
      activeIndex: 0,
      enemies: [boss10B],
      bossState: makeBossState(boss10B.uid, {
        archetypeId: 'f3_abyss',
        phase: 1,
        phaseThresholdsBp: [5000],
      }),
    });
    const run10B: RunState = {
      ...base10B,
      battle: {
        ...base10B.battle!,
        enemyIntents: buildEnemyIntents(
          [boss10B],
          active10A,
          base10B.battle!.turn,
          pack10,
          base10B.battle!.skillCooldowns,
          3,
          [active10A, bench10A],
        ),
      },
    };
    const vm10B = projectRunStateToViewModel(run10B, { content: pack10 });
    const fc10B = vm10B.party[1]?.switchForecast;
    const after10B = step(run10B, { type: 'switch_active', memberIndex: 1 }, pack10);
    const actualLoss10B = bench10A.hp - after10B.party.members[1]!.hp;
    expect(actualLoss10B).toBe(0);
    expect(fc10B).toBeDefined();
    expect(fc10B!.estimatedNetDamage).toBe(actualLoss10B);
  });

  it('11. [Audit f2c73365 liveAdapter P1-1] runs resolveSimBossPostAction inside promoteFrontIfFainted after replacement on_enter BEFORE flushDeferredEnemyCastCascade delayed on_break', () => {
    const wait11 = makeSkill({
      id: 'test_m2c_wait11',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const bossStrike11 = makeSkill({
      id: 'test_m2c_boss_strike11',
      element: 'water',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      effects: [{ kind: 'damage', power: 45 }],
    });
    const bossOnBreak11 = makeSkill({
      id: 'test_m2c_boss_on_break11',
      element: 'water',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 80,
      effects: [{ kind: 'damage', power: 80 }],
    });
    const replBreakEnter11 = makeSkill({
      id: 'test_m2c_repl_break_enter11',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      effects: [{ kind: 'damage', power: 5 }],
    });
    const pack11 = withCustomSkills([wait11, bossStrike11, bossOnBreak11, replBreakEnter11]);

    // Faster Boss breaks+KOs P0 -> M2-D promotes P1 -> P1 on_enter breaks Boss shield ->
    // Boss dies to shield_break backlash BEFORE delayed bossOnBreak11 can strike P1!
    const p0 = makeUnit({
      uid: 'p11_front',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 4,
      maxHp: 120,
      shield: 4,
      def: 4,
      spd: 5,
      skillIds: [wait11.id],
    });
    const p1 = makeUnit({
      uid: 'p11_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 24,
      def: 8,
      spd: 5,
      skillIds: [wait11.id, replBreakEnter11.id],
    });
    const boss11 = makeUnit({
      uid: 'boss_abyss_11',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 22,
      maxHp: 200,
      shield: 3,
      atk: 28,
      def: 12,
      spd: 30,
      skillIds: [bossStrike11.id, bossOnBreak11.id],
    });
    const escort11 = makeUnit({
      uid: 'escort_11',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 4,
      skillIds: [wait11.id],
    });
    const base11 = makeBattleRun({
      party: [p0, p1],
      activeIndex: 0,
      enemies: [boss11, escort11],
      bossState: makeBossState(boss11.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
        }),
      }),
    });
    const run11: RunState = {
      ...base11,
      battle: {
        ...base11.battle!,
        enemyIntents: buildEnemyIntents(
          [boss11, escort11],
          p0,
          base11.battle!.turn,
          pack11,
          base11.battle!.skillCooldowns,
          3,
          [p0, p1],
        ),
      },
    };
    const vm11 = projectRunStateToViewModel(run11, { content: pack11 });
    const fc11 = vm11.party[1]?.switchForecast;
    const after11 = step(run11, { type: 'switch_active', memberIndex: 1 }, pack11);
    const actualLoss11 = p1.hp - after11.party.members[1]!.hp;
    expect(actualLoss11).toBe(0);
    expect(fc11).toBeDefined();
    expect(fc11!.estimatedNetDamage).toBe(actualLoss11);
  });

  it('12. [Audit f2c73365 liveAdapter P1-2] runs resolveSimBossPostAction between outgoing switch pending_echo and incoming on_enter, and after each enemy EOT pending_echo', () => {
    const wait12 = makeSkill({
      id: 'test_m2c_wait12',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const benchEnter12A = makeSkill({
      id: 'test_m2c_bench_enter12a',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      effects: [{ kind: 'damage', power: 5 }],
    });
    const bossOnHit12A = makeSkill({
      id: 'test_m2c_boss_on_hit12a',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 60,
      effects: [{ kind: 'damage', power: 60 }],
    });
    const addOnBreak12B = makeSkill({
      id: 'test_m2c_add_on_break12b',
      element: 'water',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      effects: [{ kind: 'damage', power: 15 }],
    });
    const benchCounterAoe12B = makeSkill({
      id: 'test_m2c_bench_counter_aoe12b',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 25,
      effects: [{ kind: 'damage', power: 25 }],
    });
    const pack12 = withCustomSkills([
      wait12,
      benchEnter12A,
      bossOnHit12A,
      addOnBreak12B,
      benchCounterAoe12B,
    ]);

    // 12A. Outgoing active pending_echo breaks Boss shield -> backlash kills Boss BEFORE bench on_enter hits Boss (so Boss cannot trigger on_hit counter!):
    const act12A = makeUnit({
      uid: 'p12a_act',
      speciesId: 'echo_bell',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 30,
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 2 }],
      skillIds: [wait12.id],
    });
    const bench12A = makeUnit({
      uid: 'p12a_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 24,
      def: 8,
      spd: 25,
      skillIds: [wait12.id, benchEnter12A.id],
    });
    const boss12A = makeUnit({
      uid: 'boss_abyss_12a',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 50,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 12,
      spd: 5,
      skillIds: [wait12.id, bossOnHit12A.id],
    });
    const escort12A = makeUnit({
      uid: 'escort_12a',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 4,
      skillIds: [wait12.id],
    });
    const base12A = makeBattleRun({
      party: [act12A, bench12A],
      activeIndex: 0,
      enemies: [boss12A, escort12A],
      bossState: makeBossState(boss12A.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
        }),
      }),
    });
    const run12A: RunState = {
      ...base12A,
      battle: {
        ...base12A.battle!,
        enemyIntents: buildEnemyIntents(
          [boss12A, escort12A],
          act12A,
          base12A.battle!.turn,
          pack12,
          base12A.battle!.skillCooldowns,
          3,
          [act12A, bench12A],
        ),
      },
    };
    const vm12A = projectRunStateToViewModel(run12A, { content: pack12 });
    const fc12A = vm12A.party[1]?.switchForecast;
    const after12A = step(run12A, { type: 'switch_active', memberIndex: 1 }, pack12);
    const actualLoss12A = bench12A.hp - after12A.party.members[1]!.hp;
    expect(actualLoss12A).toBe(0);
    expect(fc12A).toBeDefined();
    expect(fc12A!.estimatedNetDamage).toBe(actualLoss12A);

    // 12B. Enemy #0 add EOT pending_echo breaks bench shield -> add on_break hits bench -> bench on_hit AoE pushes Enemy #1 Boss to P2 (cleansing Boss pending_echo: 40) BEFORE Enemy #1 EOT runs:
    const act12B = makeUnit({
      uid: 'p12b_act',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 30,
      skillIds: [wait12.id],
    });
    const bench12B = makeUnit({
      uid: 'p12b_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 5,
      atk: 30,
      def: 8,
      spd: 25,
      skillIds: [wait12.id, benchCounterAoe12B.id],
    });
    const add12B = makeUnit({
      uid: 'add_12b',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 6,
      spd: 5,
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 2 }],
      skillIds: [wait12.id, addOnBreak12B.id],
    });
    const boss12B = makeUnit({
      uid: 'boss_abyss_12b',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'back',
      hp: 30,
      maxHp: 200,
      shield: 5,
      atk: 24,
      def: 10,
      spd: 4,
      statuses: [{ id: 'pending_echo', stacks: 40, duration: 2 }],
      skillIds: [wait12.id, 'corrode_seep'],
    });
    const base12B = makeBattleRun({
      party: [act12B, bench12B],
      activeIndex: 0,
      enemies: [add12B, boss12B],
      bossState: makeBossState(boss12B.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
        }),
      }),
    });
    const run12B: RunState = {
      ...base12B,
      battle: {
        ...base12B.battle!,
        enemyIntents: buildEnemyIntents(
          [add12B, boss12B],
          act12B,
          base12B.battle!.turn,
          pack12,
          base12B.battle!.skillCooldowns,
          3,
          [act12B, bench12B],
        ),
      },
    };
    const vm12B = projectRunStateToViewModel(run12B, { content: pack12 });
    const fc12B = vm12B.party[1]?.switchForecast;
    const after12B = step(run12B, { type: 'switch_active', memberIndex: 1 }, pack12);
    const actualLoss12B = bench12B.hp - after12B.party.members[1]!.hp;
    expect(
      after12B.lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted' && e.bossUid === boss12B.uid,
      ),
    ).toBe(true);
    expect(
      after12B.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === boss12B.uid && e.skillId === 'corrode_seep',
      ),
    ).toBe(false);
    expect(fc12B).toBeDefined();
    expect(fc12B!.estimatedNetDamage).toBe(actualLoss12B);
  });

  it('13. [Audit b3e4af64 liveAdapter P2-2] skips resolveSimBossPostAction when party wipes so switchForecast never falsely reports interruptsBossCharge: true on gameover', () => {
    const wait13 = makeSkill({
      id: 'test_m2c_wait13',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const p0OnHitLock13 = makeSkill({
      id: 'test_m2c_p0_on_hit_lock13',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      effects: [
        { kind: 'damage', power: 10 },
        { kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'target' },
      ],
    });
    const bossTwoHitWipe13 = makeSkill({
      id: 'test_m2c_boss_two_hit_wipe13',
      element: 'wood',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'damage',
      power: 15,
      effects: [
        { kind: 'damage', power: 15 },
        { kind: 'damage', power: 250 },
      ],
    });
    const pack13Full = withCustomSkills([wait13, bossTwoHitWipe13, p0OnHitLock13]);

    const p0 = makeUnit({
      uid: 'p13_front',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'front',
      hp: 45,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 30,
      skillIds: [wait13.id, p0OnHitLock13.id],
    });
    const p1 = makeUnit({
      uid: 'p13_bench',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 30,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 25,
      skillIds: [wait13.id],
    });
    const boss13 = makeUnit({
      uid: 'boss_abyss_13',
      speciesId: 'corrode_abyss',
      element: 'wood',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 24,
      def: 8,
      spd: 5,
      skillIds: [wait13.id, bossTwoHitWipe13.id],
    });
    const base13 = makeBattleRun({
      party: [p0, p1],
      activeIndex: 0,
      enemies: [boss13],
      bossState: makeBossState(boss13.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['charge_lock'],
          backlashDamageBp: 1200,
        }),
      }),
    });
    const run13: RunState = {
      ...base13,
      battle: {
        ...base13.battle!,
        enemyIntents: buildEnemyIntents(
          [boss13],
          p0,
          base13.battle!.turn,
          pack13Full,
          base13.battle!.skillCooldowns,
          3,
          [p0, p1],
        ),
      },
    };
    const after13 = step(run13, { type: 'switch_active', memberIndex: 1 }, pack13Full);
    expect(after13.phase).toBe('gameover');
    expect(after13.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);

    const vm13 = projectRunStateToViewModel(run13, { content: pack13Full });
    const fc13 = vm13.party[1]?.switchForecast;
    expect(fc13).toBeDefined();
    expect(fc13!.lethalRisk).toBe(true);
    expect(Boolean(fc13!.interruptsBossCharge)).toBe(false);
    expect(fc13!.interruptReason).toBeUndefined();
  });

  it('14. [RedTeam 84a5ca24 P1 #1] defers enemy EOT transient status decay until after the enemy EOT loop and preserves Boss interrupt-backlash vulnerable', () => {
    const wait14 = makeSkill({
      id: 'test_rt_wait14',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const addEotJab14 = makeSkill({
      id: 'test_rt_add_eot_jab14',
      element: 'water',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      effects: [{ kind: 'damage', power: 15 }],
    });
    const benchCounterAoe14 = makeSkill({
      id: 'test_rt_bench_counter_aoe14',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 30,
      effects: [{ kind: 'damage', power: 30 }],
    });
    const bossOnHit14 = makeSkill({
      id: 'test_rt_boss_on_hit14',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 60,
      effects: [{ kind: 'damage', power: 60 }],
    });
    const pack14 = withCustomSkills([wait14, addEotJab14, benchCounterAoe14, bossOnHit14]);

    // 14A: Enemy [0] is Boss holding vulnerable:1 + shield:36 + charge(shield_break) + on_hit counter.
    // Enemy [1] is an add whose on_turn_end hits benchUnit -> benchUnit on_hit AoE hits Boss.
    // Because enemy EOT decay runs AFTER the enemy loop, Boss still has vulnerable:1 during add's EOT:
    // counter deals 39 (>36 shield) instead of 34 (<36), breaking shield -> Boss on_hit fires & charge interrupts!
    const act14A = makeUnit({
      uid: 'p14a_act',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 240,
      maxHp: 240,
      def: 10,
      spd: 30,
      skillIds: [wait14.id],
    });
    const bench14A = makeUnit({
      uid: 'p14a_bench',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 25,
      skillIds: [wait14.id, benchCounterAoe14.id],
    });
    const boss14A = makeUnit({
      uid: 'boss_abyss_14a',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 36,
      atk: 26,
      def: 10,
      spd: 5,
      statuses: [{ id: 'vulnerable', stacks: 1, duration: 2 }],
      skillIds: [wait14.id, bossOnHit14.id],
    });
    const add14A = makeUnit({
      uid: 'add_14a',
      speciesId: 'corrode_silt',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 10,
      spd: 4,
      skillIds: [wait14.id, addEotJab14.id],
    });
    const base14A = makeBattleRun({
      party: [act14A, bench14A],
      activeIndex: 0,
      enemies: [boss14A, add14A],
      bossState: makeBossState(boss14A.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
          backlashVulnerable: 2,
        }),
      }),
    });
    const run14A: RunState = {
      ...base14A,
      battle: {
        ...base14A.battle!,
        enemyIntents: buildEnemyIntents(
          [boss14A, add14A],
          act14A,
          base14A.battle!.turn,
          pack14,
          base14A.battle!.skillCooldowns,
          2,
          [act14A, bench14A],
        ),
      },
    };
    const after14A = step(run14A, { type: 'switch_active', memberIndex: 1 }, pack14);
    const actualLoss14A = bench14A.hp - after14A.party.members[1]!.hp;
    const bossAfter14A = after14A.battle?.enemies.find((e) => e.uid === boss14A.uid);
    // Per harmonized in-loop enemy EOT decay (Commit 31/35): non-interrupt vulnerable(1) on eIdx=0 decays 1->0
    // before eIdx=1 acts, so add14A's counter AoE deals 33 (< shield 36, no interrupt), and switchForecast matches 1:1.
    expect(
      after14A.lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted' && e.bossUid === boss14A.uid,
      ),
    ).toBe(false);
    expect(bossAfter14A).toBeDefined();
    expect(bossAfter14A!.hp).toBe(200);
    expect(bossAfter14A!.shield).toBe(2);
    expect(bossAfter14A!.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(0);

    const vm14A = projectRunStateToViewModel(run14A, { content: pack14 });
    const fc14A = vm14A.party[1]?.switchForecast;
    expect(fc14A).toBeDefined();
    expect(Boolean(fc14A!.interruptsBossCharge)).toBe(false);
    expect(fc14A!.estimatedIncomingDamage).toBe(actualLoss14A);
    expect(fc14A!.estimatedNetDamage).toBe(actualLoss14A);

    // 14B: Enemy [0] is Boss interrupted on eIdx=0 by EOT corrode breaking shield:3 -> backlashVulnerable:2
    // leaves Boss at hp:40 with vulnerable:2 (protected). Enemy [1] add on_turn_end hits benchUnit ->
    // benchUnit on_hit AoE hits Boss with vulnerable:2 (43 dmg -> KOs Boss so Boss on_hit does NOT fire),
    // instead of prematurely decaying backlash vulnerable 2->1 at end of eIdx=0 (39 dmg -> Boss survives & counters!).
    const boss14B = makeUnit({
      uid: 'boss_abyss_14b',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 67,
      maxHp: 200,
      shield: 3,
      atk: 26,
      def: 10,
      spd: 5,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: [wait14.id, bossOnHit14.id],
    });
    const base14B = makeBattleRun({
      party: [act14A, bench14A],
      activeIndex: 0,
      enemies: [boss14B, add14A],
      bossState: makeBossState(boss14B.uid, {
        archetypeId: 'f3_abyss',
        phase: 2,
        charge: makeCharge({
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
          backlashVulnerable: 2,
        }),
      }),
    });
    const run14B: RunState = {
      ...base14B,
      battle: {
        ...base14B.battle!,
        enemyIntents: buildEnemyIntents(
          [boss14B, add14A],
          act14A,
          base14B.battle!.turn,
          pack14,
          base14B.battle!.skillCooldowns,
          2,
          [act14A, bench14A],
        ),
      },
    };
    const after14B = step(run14B, { type: 'switch_active', memberIndex: 1 }, pack14);
    const actualLoss14B = bench14A.hp - after14B.party.members[1]!.hp;
    const bossAfter14B = after14B.battle?.enemies.find((e) => e.uid === boss14B.uid);
    expect(
      after14B.lastEvents.some(
        (e) => e.type === 'boss_charge_interrupted' && e.bossUid === boss14B.uid,
      ),
    ).toBe(true);
    expect(bossAfter14B?.hp ?? 0).toBe(0);
    expect(
      after14B.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === boss14B.uid && e.skillId === bossOnHit14.id,
      ),
    ).toBe(false);

    const vm14B = projectRunStateToViewModel(run14B, { content: pack14 });
    const fc14B = vm14B.party[1]?.switchForecast;
    expect(fc14B).toBeDefined();
    expect(fc14B!.interruptsBossCharge).toBe(true);
    expect(fc14B!.estimatedIncomingDamage).toBe(actualLoss14B);
    expect(fc14B!.estimatedNetDamage).toBe(actualLoss14B);
  });

  it('15. [RedTeam 84a5ca24 P1 #2] defers Boss Charged Ultimate on_break/on_hit cascades until after full AoE damage, promotion, on_enter, and effectiveUltBroken deduplication', () => {
    const wait15 = makeSkill({
      id: 'test_rt_wait15',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const escortStrike15 = makeSkill({
      id: 'test_rt_escort_strike15',
      element: 'water',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    });
    const lethalOnHit15 = makeSkill({
      id: 'test_rt_lethal_on_hit15',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      effects: [{ kind: 'damage', power: 120 }],
    });
    const bossOnBreak15 = makeSkill({
      id: 'test_rt_boss_on_break15',
      element: 'water',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 35,
      effects: [{ kind: 'damage', power: 35 }],
    });
    const benchOnEnterShield15 = makeSkill({
      id: 'test_rt_bench_on_enter_shield15',
      element: 'earth',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 60,
      effects: [{ kind: 'shield', power: 60 }],
    });
    const pack15 = withCustomSkills([
      wait15,
      escortStrike15,
      lethalOnHit15,
      bossOnBreak15,
      benchOnEnterShield15,
    ]);

    // 15A: Fast escort KOs P0 -> P1 promotes to front (with lethal on_hit counter targeting Boss).
    // Boss releases AoE Charged Ultimate (remainingTurns:1) against [P1 (front), P2 (benchUnit)].
    // step() deals full AoE ultimate damage to BOTH P1 and P2 BEFORE P1's on_hit counter kills Boss!
    const p0A = makeUnit({
      uid: 'p15a_sac',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'front',
      hp: 5,
      maxHp: 120,
      shield: 0,
      def: 4,
      spd: 10,
      skillIds: [wait15.id],
    });
    const p1A = makeUnit({
      uid: 'p15a_front',
      speciesId: 'seal_stele',
      element: 'earth',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 8,
      skillIds: [wait15.id, lethalOnHit15.id],
    });
    const p2A = makeUnit({
      uid: 'p15a_bench',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: [wait15.id],
    });
    const boss15A = makeUnit({
      uid: 'boss_abyss_15a',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 25,
      maxHp: 200,
      shield: 0,
      atk: 28,
      def: 8,
      spd: 5,
      skillIds: [wait15.id],
    });
    const escort15A = makeUnit({
      uid: 'escort_15a',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 24,
      def: 8,
      spd: 40,
      skillIds: [escortStrike15.id],
    });
    const bossState15A = makeBossState(boss15A.uid, {
      archetypeId: 'f3_abyss',
      phase: 2,
      charge: makeCharge({
        ultimateId: 'abyss_deluge',
        element: 'water',
        targetRow: 'all',
        basePower: 90,
        pierceShield: false,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['shield_break'],
      }),
    });
    const base15A = makeBattleRun({
      party: [p0A, p1A, p2A],
      activeIndex: 0,
      enemies: [boss15A, escort15A],
      bossState: bossState15A,
    });
    const run15A: RunState = {
      ...base15A,
      battle: {
        ...base15A.battle!,
        enemyIntents: buildEnemyIntents(
          [boss15A, escort15A],
          p0A,
          base15A.battle!.turn,
          pack15,
          base15A.battle!.skillCooldowns,
          3,
          [p0A, p1A, p2A],
          10000,
          bossState15A,
        ),
      },
    };
    const after15A = step(run15A, { type: 'switch_active', memberIndex: 2 }, pack15);
    const actualLoss15A = p2A.hp - after15A.party.members[2]!.hp;
    expect(actualLoss15A).toBeGreaterThan(0);
    expect(after15A.battle?.enemies.find((e) => e.uid === boss15A.uid)?.hp ?? 0).toBe(0);

    const vm15A = projectRunStateToViewModel(run15A, { content: pack15 });
    const fc15A = vm15A.party[2]?.switchForecast;
    expect(fc15A).toBeDefined();
    expect(fc15A!.estimatedIncomingDamage).toBe(actualLoss15A);
    expect(fc15A!.estimatedNetDamage).toBe(actualLoss15A);

    // 15B: Boss with on_break passive breaks+KOs promoted P1 (shield:5, hp:5) AND breaks P2 (shield:5)
    // with AoE Charged Ultimate while P2 has on_enter shield (+60).
    // step() promotes P2 & grants on_enter shield BEFORE Boss on_break, and effectiveUltBroken deduplicates [1,2]->[2]!
    const p1B = makeUnit({
      uid: 'p15b_front',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 5,
      maxHp: 120,
      shield: 5,
      def: 8,
      spd: 8,
      skillIds: [wait15.id],
    });
    const p2B = makeUnit({
      uid: 'p15b_bench',
      speciesId: 'seal_stele',
      element: 'water',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 5,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: [wait15.id, benchOnEnterShield15.id],
    });
    const boss15B = makeUnit({
      uid: 'boss_abyss_15b',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 28,
      def: 8,
      spd: 5,
      skillIds: [wait15.id, bossOnBreak15.id],
    });
    const bossState15B = makeBossState(boss15B.uid, {
      archetypeId: 'f3_abyss',
      phase: 2,
      charge: makeCharge({
        ultimateId: 'abyss_deluge',
        element: 'water',
        targetRow: 'all',
        basePower: 70,
        pierceShield: false,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['shield_break'],
      }),
    });
    const base15B = makeBattleRun({
      party: [p0A, p1B, p2B],
      activeIndex: 0,
      enemies: [boss15B, escort15A],
      bossState: bossState15B,
    });
    const run15B: RunState = {
      ...base15B,
      battle: {
        ...base15B.battle!,
        enemyIntents: buildEnemyIntents(
          [boss15B, escort15A],
          p0A,
          base15B.battle!.turn,
          pack15,
          base15B.battle!.skillCooldowns,
          3,
          [p0A, p1B, p2B],
          10000,
          bossState15B,
        ),
      },
    };
    const after15B = step(run15B, { type: 'switch_active', memberIndex: 2 }, pack15);
    const actualLoss15B = p2B.hp - after15B.party.members[2]!.hp;
    const onBreakHits15B = after15B.lastEvents.filter(
      (e) => e.type === 'attack_resolved' && e.actorUid === boss15B.uid && e.skillId === bossOnBreak15.id,
    );
    expect(onBreakHits15B).toHaveLength(1);
    const onBreakEv15B = onBreakHits15B[0];
    expect(onBreakEv15B?.type).toBe('attack_resolved');
    if (onBreakEv15B?.type === 'attack_resolved') {
      // on_enter (+60 shield) ran BEFORE Boss on_break, absorbing the entire deduplicated on_break hit!
      expect(onBreakEv15B.blockedByShield).toBeGreaterThan(0);
      expect(onBreakEv15B.damage).toBe(0);
    }
    expect(after15B.party.members[2]!.shield).toBeGreaterThan(0);

    const vm15B = projectRunStateToViewModel(run15B, { content: pack15 });
    const fc15B = vm15B.party[2]?.switchForecast;
    expect(fc15B).toBeDefined();
    expect(fc15B!.estimatedNetDamage).toBe(actualLoss15B);
    expect(fc15B!.estimatedIncomingDamage - fc15B!.estimatedNetDamage).toBe(
      5 + (onBreakEv15B?.type === 'attack_resolved' ? onBreakEv15B.blockedByShield : 0),
    );
  });

  it('16. [RedTeam 84a5ca24 P2 #5] clamps Phase 1 Boss hp_pct self-recoil to Boss HP floor in switchForecast matching step()', () => {
    const wait16 = makeSkill({
      id: 'test_rt_wait16',
      element: 'fire',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const emberRecoilStrike16 = makeSkill({
      id: 'test_rt_ember_recoil16',
      element: 'fire',
      clan: 'ember',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      cost: { type: 'hp_pct', amount: 3000 },
      effects: [{ kind: 'damage', power: 100 }],
    });
    const pack16 = withCustomSkills([wait16, emberRecoilStrike16]);

    const act16 = makeUnit({
      uid: 'p16_act',
      speciesId: 'seal_stele',
      element: 'fire',
      clan: 'seal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      def: 10,
      spd: 30,
      skillIds: [wait16.id],
    });
    const bench16 = makeUnit({
      uid: 'p16_bench',
      speciesId: 'seal_stele',
      element: 'fire',
      clan: 'seal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 0,
      def: 10,
      spd: 25,
      skillIds: [wait16.id],
    });
    // Phase 1 f3_kiln Boss (maxHp:200, P2 floor:100, hp:105) casts 30% hp_pct (60 HP) Ember strike:
    // step() clamps recoil to hpFloor=100 (50% missing HP -> 113 dmg), NOT unclamped 45 HP (77.5% missing -> 120 dmg)!
    const boss16 = makeUnit({
      uid: 'boss_kiln_16',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 10,
      spd: 5,
      skillIds: [emberRecoilStrike16.id],
    });
    const bossState16 = makeBossState(boss16.uid, {
      archetypeId: 'f3_kiln',
      phase: 1,
      phaseThresholdsBp: [5000],
    });
    const base16 = makeBattleRun({
      party: [act16, bench16],
      activeIndex: 0,
      enemies: [boss16],
      encounterId: 'enc_f3_boss_kiln',
      bossState: bossState16,
    });
    const run16: RunState = {
      ...base16,
      battle: {
        ...base16.battle!,
        enemyIntents: buildEnemyIntents(
          [boss16],
          act16,
          base16.battle!.turn,
          pack16,
          base16.battle!.skillCooldowns,
          2,
          [act16, bench16],
          10000,
          bossState16,
        ),
      },
    };
    const after16 = step(run16, { type: 'switch_active', memberIndex: 1 }, pack16);
    const actualLoss16 = bench16.hp - after16.party.members[1]!.hp;
    const bossAfter16 = after16.battle?.enemies.find((e) => e.uid === boss16.uid);
    expect(bossAfter16?.hp).toBe(100);
    expect(after16.battle?.bossState?.phase).toBe(2);
    expect(actualLoss16).toBe(113);

    const vm16 = projectRunStateToViewModel(run16, { content: pack16 });
    const fc16 = vm16.party[1]?.switchForecast;
    expect(fc16).toBeDefined();
    expect(fc16!.estimatedIncomingDamage).toBe(actualLoss16);
    expect(fc16!.estimatedNetDamage).toBe(actualLoss16);
  });

  it('17. [RedTeam 5640f7dd Bug 2] matches real step() on Boss Ult survived deferred cascade post-action and Boss hp_pct recoil when hp < rawThresholdFloor', () => {
    // 17A: Active ally SURVIVES Boss Charged Ultimate; surviving ally on_hit counter drops Boss to Phase 2 floor
    // during deferred ultCascade -> Phase 2 transition + Phase 2 shield/ember/summon fire AFTER ultCascade (once),
    // matching combat.ts:3410-3429.
    const wait17 = makeSkill({
      id: 'test_rt_wait17',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const allyOnHit17 = makeSkill({
      id: 'test_rt_ally_on_hit17',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      effects: [{ kind: 'damage', power: 40 }],
    });
    const bossOnBreak17 = makeSkill({
      id: 'test_rt_boss_on_break17',
      element: 'fire',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 25,
      effects: [{ kind: 'damage', power: 25 }],
    });
    const bossEot17 = makeSkill({
      id: 'test_rt_boss_eot17',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      effects: [{ kind: 'damage', power: 30 }],
    });
    const emberRecoil17 = makeSkill({
      id: 'test_rt_ember_recoil17',
      element: 'fire',
      clan: 'ember',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      cost: { type: 'hp_pct', amount: 3000 },
      effects: [{ kind: 'damage', power: 100 }],
    });
    const pack17 = withCustomSkills([wait17, allyOnHit17, bossOnBreak17, bossEot17, emberRecoil17]);

    const act17A = makeUnit({
      uid: 'p17a_act',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 260,
      maxHp: 260,
      def: 12,
      spd: 30,
      skillIds: [wait17.id],
    });
    const bench17A = makeUnit({
      uid: 'p17a_bench',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'back',
      hp: 260,
      maxHp: 260,
      shield: 10,
      atk: 30,
      def: 12,
      spd: 25,
      skillIds: [wait17.id, allyOnHit17.id],
    });
    const boss17A = makeUnit({
      uid: 'boss_kiln_17a',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 112,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 5,
      skillIds: [wait17.id, bossOnBreak17.id, bossEot17.id],
    });
    const bossState17A = makeBossState(boss17A.uid, {
      archetypeId: 'f3_kiln',
      phase: 1,
      phaseThresholdsBp: [5000],
      charge: makeCharge({
        ultimateId: 'kiln_inferno',
        element: 'fire',
        targetRow: 'front',
        basePower: 40,
        pierceShield: false,
        remainingTurns: 1,
        interruptKinds: ['shield_break'],
        backlashDamageBp: 1000,
        backlashVulnerable: 1,
        applySelfEmber: 1,
      }),
    });
    const base17A = makeBattleRun({
      party: [act17A, bench17A],
      activeIndex: 0,
      enemies: [boss17A],
      encounterId: 'enc_f3_boss_kiln',
      bossState: bossState17A,
    });
    const run17A: RunState = {
      ...base17A,
      battle: {
        ...base17A.battle!,
        enemyIntents: buildEnemyIntents(
          [boss17A],
          act17A,
          base17A.battle!.turn,
          pack17,
          base17A.battle!.skillCooldowns,
          2,
          [act17A, bench17A],
          10000,
          bossState17A,
        ),
      },
    };
    const after17A = step(run17A, { type: 'switch_active', memberIndex: 1 }, pack17);
    const actualLoss17A = bench17A.hp - after17A.party.members[1]!.hp;
    expect(after17A.party.members[1]!.hp).toBeGreaterThan(0);
    expect(after17A.battle?.bossState?.phase).toBe(2);
    const vm17A = projectRunStateToViewModel(run17A, { content: pack17 });
    const fc17A = vm17A.party[1]?.switchForecast;
    expect(fc17A).toBeDefined();
    expect(fc17A!.estimatedNetDamage).toBe(actualLoss17A);

    // 17B: Phase 1 Boss with hp < rawThresholdFloor (80 < 100) acting BEFORE player switch_active (spd 35 > 10)
    // casts 30% hp_pct (60 HP) Ember strike: real step() computes getBossHpFloor().minHp = Math.min(80, 100) = 80,
    // so combat.ts:2965 clamps spentEnemyHp to 80 (0 recoil), and switchForecast MUST match real step() 1:1.
    const act17B = makeUnit({
      uid: 'p17b_act',
      speciesId: 'seal_stele',
      element: 'fire',
      clan: 'seal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      def: 10,
      spd: 10,
      skillIds: [wait17.id],
    });
    const bench17B = makeUnit({
      uid: 'p17b_bench',
      speciesId: 'seal_stele',
      element: 'fire',
      clan: 'seal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 0,
      def: 10,
      spd: 8,
      skillIds: [wait17.id],
    });
    const boss17B = makeUnit({
      uid: 'boss_kiln_17b',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 80,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 10,
      spd: 35,
      skillIds: [emberRecoil17.id],
    });
    const bossState17B = makeBossState(boss17B.uid, {
      archetypeId: 'f3_kiln',
      phase: 1,
      phaseThresholdsBp: [5000],
    });
    const base17B = makeBattleRun({
      party: [act17B, bench17B],
      activeIndex: 0,
      enemies: [boss17B],
      encounterId: 'enc_f3_boss_kiln',
      bossState: bossState17B,
    });
    const run17B: RunState = {
      ...base17B,
      battle: {
        ...base17B.battle!,
        enemyIntents: buildEnemyIntents(
          [boss17B],
          act17B,
          base17B.battle!.turn,
          pack17,
          base17B.battle!.skillCooldowns,
          2,
          [act17B, bench17B],
          10000,
          bossState17B,
        ),
      },
    };
    const after17B = step(run17B, { type: 'switch_active', memberIndex: 1 }, pack17);
    const bossAfter17B = after17B.battle?.enemies.find((e) => e.uid === boss17B.uid);
    const actualActLoss17B = act17B.hp - after17B.party.members[0]!.hp;
    const actualBenchLoss17B = bench17B.hp - after17B.party.members[1]!.hp;
    // Real step() clamps recoil to Math.min(80, 100) = 80 (0 recoil), NOT 20!
    expect(bossAfter17B?.hp).toBe(80);
    expect(after17B.battle?.bossState?.phase).toBe(2);
    expect(actualActLoss17B).toBeGreaterThan(0);

    const vm17B = projectRunStateToViewModel(run17B, { content: pack17 });
    const fc17B = vm17B.party[1]?.switchForecast;
    expect(fc17B).toBeDefined();
    expect(fc17B!.estimatedNetDamage).toBe(actualBenchLoss17B);
    // Also test bench taking the hit (Boss slower than act? No, Boss hits bench via AoE when faster than act!)
    const emberRecoilAoe17 = makeSkill({
      id: 'test_rt_ember_recoil_aoe17',
      element: 'fire',
      clan: 'ember',
      target: 'enemy_all',
      effect: 'damage',
      power: 100,
      cost: { type: 'hp_pct', amount: 3000 },
      effects: [{ kind: 'damage', power: 100 }],
    });
    const pack17B2 = withCustomSkills([wait17, emberRecoilAoe17]);
    const boss17B2 = { ...boss17B, skillIds: [emberRecoilAoe17.id] };
    const base17B2 = makeBattleRun({
      party: [act17B, bench17B],
      activeIndex: 0,
      enemies: [boss17B2],
      encounterId: 'enc_f3_boss_kiln',
      bossState: bossState17B,
    });
    const run17B2: RunState = {
      ...base17B2,
      battle: {
        ...base17B2.battle!,
        enemyIntents: buildEnemyIntents(
          [boss17B2],
          act17B,
          base17B2.battle!.turn,
          pack17B2,
          base17B2.battle!.skillCooldowns,
          2,
          [act17B, bench17B],
          10000,
          bossState17B,
        ),
      },
    };
    const after17B2 = step(run17B2, { type: 'switch_active', memberIndex: 1 }, pack17B2);
    const actualBenchLoss17B2 = bench17B.hp - after17B2.party.members[1]!.hp;
    const bossAfter17B2 = after17B2.battle?.enemies.find((e) => e.uid === boss17B2.uid);
    expect(bossAfter17B2?.hp).toBe(80);
    expect(actualBenchLoss17B2).toBeGreaterThan(0);

    const vm17B2 = projectRunStateToViewModel(run17B2, { content: pack17B2 });
    const fc17B2 = vm17B2.party[1]?.switchForecast;
    expect(fc17B2).toBeDefined();
    expect(fc17B2!.estimatedIncomingDamage).toBe(actualBenchLoss17B2);
    expect(fc17B2!.estimatedNetDamage).toBe(actualBenchLoss17B2);
  });
});
