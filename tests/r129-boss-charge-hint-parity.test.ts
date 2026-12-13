import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function startRealBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, { starterParty, content, maxFloors: 5 });
  for (let steps = 0; steps < 100 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeCreature(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function makeBossCharge(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  overrides?: Partial<BossChargeState>,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const ch = spec.phaseCharges[phase]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns: 1,
    totalTurns: ch.chargeTurns,
    interruptKinds: [...ch.interruptKinds],
    ...(ch.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: ch.interruptMinWeakness }
      : {}),
    backlashDamageBp: ch.backlashDamageBp,
    backlashWeakness: ch.backlashWeakness,
    backlashVulnerable: ch.backlashVulnerable,
    ...(ch.applyCorrode !== undefined ? { applyCorrode: ch.applyCorrode } : {}),
    ...(ch.applySeal !== undefined ? { applySeal: ch.applySeal } : {}),
    ...(ch.applyWeakness !== undefined ? { applyWeakness: ch.applyWeakness } : {}),
    ...(ch.applyVulnerable !== undefined ? { applyVulnerable: ch.applyVulnerable } : {}),
    ...(ch.applySelfEmber !== undefined ? { applySelfEmber: ch.applySelfEmber } : {}),
    ...overrides,
  };
}

function makeBossBattleState(
  base: RunState,
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
  bossState: BossBattleState | undefined,
  content: ContentPack,
  opts?: {
    readonly activeIndex?: number;
    readonly pactTargetUid?: string;
    readonly turn?: number;
    readonly enemyIntents?: RunState['battle'] extends infer B
      ? B extends { enemyIntents: infer I }
        ? I
        : never
      : never;
  },
): RunState {
  const activeIndex = opts?.activeIndex ?? 0;
  const pactTarget =
    enemies.find((e) => e.uid === opts?.pactTargetUid) ?? enemies[0]!;
  const turn = opts?.turn ?? 4;
  const enemyIntents =
    opts?.enemyIntents ??
    buildEnemyIntents(
      enemies,
      partyMembers[activeIndex]!,
      turn,
      content,
      {},
      partyMembers.filter((m) => m.hp > 0).length,
      partyMembers,
      10000,
      bossState,
    );
  const hostility = pactTarget.hostility;
  const baseBp = 2200;
  const hostilityPenaltyBp = hostility * 50;
  const chanceBp = Math.max(500, Math.min(9500, baseBp - hostilityPenaltyBp));
  return {
    ...base,
    floor: 3,
    floorHostility: 0,
    relics: [],
    codex: { ...base.codex, entries: {} },
    party: {
      ...base.party,
      activeIndex,
      members: [...partyMembers],
    },
    battle: {
      ...base.battle!,
      turn,
      isBoss: bossState !== undefined,
      encounterId: 'enc_f3_boss_abyss',
      pactTargetUid: pactTarget.uid,
      brokenEnemyUids: enemies.map((e) => e.uid),
      enemyShieldBroken: true,
      enemies: [...enemies],
      enemyIntents,
      ...(bossState !== undefined ? { bossState } : { bossState: undefined }),
      pactFactors: {
        weakness: pactTarget.weakness,
        sameClanCount: 0,
        hostility,
        bondCondition: { kind: 'shield_broken' },
        chanceBp,
        conditionMet: true,
        breakdown: {
          baseBp,
          weaknessBp: pactTarget.weakness * 800,
          sameClanBp: 0,
          hostilityPenaltyBp,
        },
      },
    },
  };
}

function getStatusStacksLocal(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  return unit.statuses.reduce((sum, st) => (st.id === statusId ? sum + st.stacks : sum), 0);
}

const baseBattle = startRealBattle(129001);

// =============================================================================
// 1. [R124-2][P1] #1: simulateUnitSwitchIncoming skips stale non-ultimate Boss
//    intents across ALL charging turns (channeling > 1, release === 1, <= 0)
// =============================================================================

describe('R129 [R124-2][P1] #1: simulateUnitSwitchIncoming bossChargingAtStart parity across all charging turns', () => {
  it('1a: skips stale non-ultimate boss intent on channeling turn (remainingTurns=2), matching live step() 0 damage & unblocking safe bench pactSetupHint', () => {
    const idleSkill: SkillDef = {
      id: 'r129_idle_guard',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const safeInterruptPactSkill: SkillDef = {
      id: 'r129_lock_weak',
      name: '封澜抑威',
      description: '施加封能与虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
      ],
    };
    const content = withExtraSkills([idleSkill, safeInterruptPactSkill]);

    const active = makeCreature('seal_stele', 'r129_active_1a', 'front', {
      hp: 150,
      maxHp: 150,
      spd: 20,
      skillIds: [idleSkill.id],
    });
    // Low HP bench: a stale 35-dmg boss intent would look lethal if not skipped!
    const bench = makeCreature('seal_slip', 'r129_bench_1a', 'back', {
      hp: 25,
      maxHp: 150,
      shield: 0,
      def: 12,
      spd: 14,
      skillIds: [safeInterruptPactSkill.id],
    });
    const boss = makeCreature('corrode_abyss', 'r129_boss_1a', 'front', {
      element: 'water',
      hp: 240,
      maxHp: 240,
      shield: 0,
      atk: 24,
      def: 14,
      spd: 10,
      hostility: 10,
      skillIds: ['corrode_spore'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 2, {
        remainingTurns: 2, // Channeling turn!
        totalTurns: 2,
      }),
    };
    const state = makeBossBattleState(baseBattle, [active, bench], [boss], bossState, content, {
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'corrode_spore',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 35,
        },
      ],
    });

    // Live step(): combat.ts:2027,2897-2900 skips the charging boss's normal turn completely -> 0 damage!
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, content);
    const liveBench = afterSwitch.party.members.find((m) => m.uid === bench.uid)!;
    expect(liveBench.hp).toBe(25);
    expect(getStatusStacksLocal(liveBench, 'corrode')).toBe(0);
    expect(afterSwitch.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Live Turn 2 cast interrupts the charge and succeeds with +3 weakness (1 skill + 2 backlash).
    const afterCast = step(afterSwitch, { type: 'use_skill', skillIndex: 0 }, content);
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.party.members.find((m) => m.uid === bench.uid)!.hp).toBe(25);
    expect(afterCast.battle?.enemies[0]?.weakness).toBe(3);

    // liveAdapter MUST match live step(): 0 incoming damage, no lethalRisk, valid bench pactSetupHint!
    const vm = projectRunStateToViewModel(state, { content });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(0);
    expect(forecast!.estimatedNetDamage).toBe(0);
    expect(forecast!.lethalRisk).toBe(false);
    expect(vm.battle?.binding?.pactSetupHint).toContain('封澜抑威');
  });

  it('1b: skips stale boss intent on channeling turn (remainingTurns=2) while STILL counting live escort intent accurately', () => {
    const active = makeCreature('seal_stele', 'r129_active_1b', 'front', {
      hp: 200,
      maxHp: 200,
      spd: 22,
      skillIds: ['basic_strike'],
    });
    const bench = makeCreature('seal_slip', 'r129_bench_1b', 'back', {
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 15,
      spd: 14,
      skillIds: ['basic_strike'],
    });
    const boss = makeCreature('corrode_abyss', 'r129_boss_1b', 'front', {
      element: 'water',
      hp: 240,
      maxHp: 240,
      atk: 26,
      def: 14,
      spd: 10,
      skillIds: ['corrode_spore'],
    });
    const escort = makeCreature('corrode_moss', 'r129_escort_1b', 'back', {
      element: 'water',
      hp: 90,
      maxHp: 90,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['basic_strike'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: makeBossCharge('f3_abyss', 2, { remainingTurns: 2 }),
    };

    // Build real escort intent first, then inject a stale non-ultimate intent for the charging boss.
    const realIntents = buildEnemyIntents(
      [boss, escort],
      active,
      4,
      CONTENT_PACK,
      {},
      2,
      [active, bench],
      10000,
      bossState,
    );
    const escortIntent = realIntents.find((it) => it.actorUid === escort.uid)!;
    expect(escortIntent).toBeDefined();

    const state = makeBossBattleState(
      baseBattle,
      [active, bench],
      [boss, escort],
      bossState,
      CONTENT_PACK,
      {
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 40,
          },
          escortIntent,
        ],
      },
    );

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveBenchLoss = bench.hp - afterSwitch.party.members.find((m) => m.uid === bench.uid)!.hp;
    expect(liveBenchLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedNetDamage).toBe(liveBenchLoss);
  });

  it('1c: skips stale non-ultimate boss intent when remainingTurns<=0, while preserving non-charging boss & release-turn ultimate intents', () => {
    const active = makeCreature('seal_stele', 'r129_active_1c', 'front', {
      hp: 200,
      maxHp: 200,
      spd: 22,
      skillIds: ['basic_strike'],
    });
    const bench = makeCreature('seal_slip', 'r129_bench_1c', 'back', {
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 15,
      spd: 14,
      skillIds: ['basic_strike'],
    });
    const boss = makeCreature('corrode_abyss', 'r129_boss_1c', 'front', {
      element: 'water',
      hp: 240,
      maxHp: 240,
      atk: 20,
      def: 14,
      spd: 10,
      skillIds: ['basic_strike'],
    });

    // (i) remainingTurns === 0 + stale non-ultimate intent -> combat.ts bossChargingAtStart=true -> 0 dmg!
    const zeroRemState = makeBossBattleState(
      baseBattle,
      [active, bench],
      [boss],
      {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: makeBossCharge('f3_abyss', 2, { remainingTurns: 0 }),
      },
      CONTENT_PACK,
      {
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 25,
          },
        ],
      },
    );
    const liveZeroRem = step(zeroRemState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveZeroRem.party.members.find((m) => m.uid === bench.uid)!.hp).toBe(200);
    const vmZeroRem = projectRunStateToViewModel(zeroRemState, { content: CONTENT_PACK });
    expect(vmZeroRem.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(vmZeroRem.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);

    // (ii) Positive control: non-charging boss (charge: null) STILL deals exact live step() damage!
    const normalState = makeBossBattleState(
      baseBattle,
      [active, bench],
      [boss],
      {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      },
      CONTENT_PACK,
    );
    const liveNormal = step(normalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveNormalLoss = bench.hp - liveNormal.party.members.find((m) => m.uid === bench.uid)!.hp;
    expect(liveNormalLoss).toBeGreaterThan(0);
    const vmNormal = projectRunStateToViewModel(normalState, { content: CONTENT_PACK });
    expect(vmNormal.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveNormalLoss);

    // (iii) Positive control: release turn (remainingTurns === 1) with real ultimateId intent STILL matches live step()!
    const releaseState = makeBossBattleState(
      baseBattle,
      [active, bench],
      [boss],
      {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: makeBossCharge('f3_abyss', 2, {
          remainingTurns: 1,
          basePower: 40,
          applyCorrode: 0,
        }),
      },
      CONTENT_PACK,
    );
    const liveRelease = step(releaseState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveReleaseLoss =
      bench.hp - liveRelease.party.members.find((m) => m.uid === bench.uid)!.hp;
    expect(liveReleaseLoss).toBeGreaterThan(0);
    const vmRelease = projectRunStateToViewModel(releaseState, { content: CONTENT_PACK });
    expect(vmRelease.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveReleaseLoss);
  });
});

// =============================================================================
// 2. [R124-2][P1] #2: computePactSetupHint cast-unleash path (castBossUnleashes)
//    wires applyBossUltimateForPactHint consistently with combat.ts & switch path
// =============================================================================

describe('R129 [R124-2][P1] #2: computePactSetupHint cast-unleash Boss ultimate parity', () => {
  it('2a: rejects active cast directly killed by unleashing Boss ultimate (solo gameover -> null; falls back to safe interrupting skill)', () => {
    const nonInterruptWeak3: SkillDef = {
      id: 'r129_non_int_weak3',
      name: '沉压三虚',
      description: '对敌施加三层虚弱（不打断蓄力）。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 3 }],
    };
    const safeInterruptLock1: SkillDef = {
      id: 'r129_safe_int_lock1',
      name: '断潮锁气',
      description: '对敌施加封能与一层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
      ],
    };
    const content = withExtraSkills([nonInterruptWeak3, safeInterruptLock1]);

    const boss = makeCreature('corrode_abyss', 'r129_boss_2a', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    // f3_abyss P2 interruptKinds = ['shield_break', 'counter_element', 'charge_lock'] (NOT min_weakness!)
    const charge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 50,
      pierceShield: false,
      remainingTurns: 1,
      backlashWeakness: 1, // Interrupt gives +1 skill + +1 backlash = +2 (+16%), lower than nonInterruptWeak3 (+24%)!
      applyCorrode: 0,
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };

    // Probe exact post-weakness(3) ultimate damage onto active caster via live step().
    const probeActive = makeCreature('seal_stele', 'r129_active_2a', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 20,
      skillIds: [nonInterruptWeak3.id],
    });
    const probeState = makeBossBattleState(baseBattle, [probeActive], [boss], bossState, content);
    const probeAfter = step(probeState, { type: 'use_skill', skillIndex: 0 }, content);
    const ultEv = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeActive.uid,
    );
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    expect(ultDmg).toBeGreaterThan(5);

    // (i) Solo active caster with hp = ultDmg - 2: casting nonInterruptWeak3 causes immediate GAMEOVER!
    const doomedSolo: CreatureInstance = { ...probeActive, hp: ultDmg - 2 };
    const doomedSoloState = makeBossBattleState(
      baseBattle,
      [doomedSolo],
      [boss],
      bossState,
      content,
    );
    const liveSolo = step(doomedSoloState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveSolo.phase).toBe('gameover');

    const vmSolo = projectRunStateToViewModel(doomedSoloState, { content });
    expect(vmSolo.battle?.binding?.pactSetupHint).toBeNull();

    // (ii) Active caster with BOTH suicidal +24% nonInterruptWeak3 AND safe +16% safeInterruptLock1:
    // MUST reject suicidal nonInterruptWeak3 and pick safeInterruptLock1!
    const dualSkillActive: CreatureInstance = {
      ...probeActive,
      hp: ultDmg - 2,
      skillIds: [nonInterruptWeak3.id, safeInterruptLock1.id],
    };
    const dualState = makeBossBattleState(
      baseBattle,
      [dualSkillActive],
      [boss],
      bossState,
      content,
    );
    const liveSafe = step(dualState, { type: 'use_skill', skillIndex: 1 }, content);
    expect(liveSafe.phase).toBe('battle');
    expect(liveSafe.party.members[0]!.hp).toBe(ultDmg - 2);
    expect(liveSafe.battle?.enemies[0]?.weakness).toBe(2);

    const vmDual = projectRunStateToViewModel(dualState, { content });
    expect(vmDual.battle?.binding?.pactSetupHint).toContain('断潮锁气');
    expect(vmDual.battle?.binding?.pactSetupHint).toContain('+16%');
  });

  it('2b: rejects active cast surviving Boss ultimate hit but killed by ultimate-applied applyCorrode at turn-end, while keeping +2 survival control', () => {
    const pactSkill: SkillDef = {
      id: 'r129_corrode_pact',
      name: '抑威试势',
      description: '对敌施加两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const content = withExtraSkills([pactSkill]);

    const boss = makeCreature('corrode_abyss', 'r129_boss_2b', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const charge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 40,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 4, // turn-end corrode dot = floor((4 * 9 + 2) / 4) = 9
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };

    const probeActive = makeCreature('seal_stele', 'r129_active_2b', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 18,
      spd: 20,
      skillIds: [pactSkill.id],
    });
    const probeAfter = step(
      makeBossBattleState(baseBattle, [probeActive], [boss], bossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const ultEv = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeActive.uid,
    );
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    const corrodeDot = Math.max(1, Math.floor((4 * 9 + 2) / 4)); // 9
    expect(ultDmg).toBeGreaterThan(0);

    // (i) Doomed by ult + applyCorrode turn-end tick: hp = ultDmg + 9 - 2 -> survives ult at 7, dies to corrode!
    const doomedState = makeBossBattleState(
      baseBattle,
      [{ ...probeActive, hp: ultDmg + corrodeDot - 2 }],
      [boss],
      bossState,
      content,
    );
    const liveDoomed = step(doomedState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveDoomed.phase).toBe('gameover');
    expect(
      liveDoomed.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.targetUid === probeActive.uid && ev.statusId === 'corrode',
      ),
    ).toBe(true);
    const vmDoomed = projectRunStateToViewModel(doomedState, { content });
    expect(vmDoomed.battle?.binding?.pactSetupHint).toBeNull();

    // (ii) Survival control: hp = ultDmg + 9 + 2 -> survives both ult & corrode with 2 hp!
    const surviveState = makeBossBattleState(
      baseBattle,
      [{ ...probeActive, hp: ultDmg + corrodeDot + 2 }],
      [boss],
      bossState,
      content,
    );
    const liveSurvive = step(surviveState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveSurvive.phase).toBe('battle');
    expect(liveSurvive.party.members[0]!.hp).toBe(2);
    expect(liveSurvive.battle?.enemies[0]?.weakness).toBe(2);
    const vmSurvive = projectRunStateToViewModel(surviveState, { content });
    expect(vmSurvive.battle?.binding?.pactSetupHint).toContain('抑威试势');
    expect(vmSurvive.battle?.binding?.pactSetupHint).toContain('+16%');
  });

  it('2c: post-skill self-shield saves caster against non-piercing Boss ultimate, while pierceShield=true bypasses shield and rejects hint', () => {
    const shieldWeakSkill: SkillDef = {
      id: 'r129_shield_weak',
      name: '凝盾抑威',
      description: '自凝护盾并对敌施两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 15 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
      ],
    };
    const content = withExtraSkills([shieldWeakSkill]);

    const boss = makeCreature('corrode_abyss', 'r129_boss_2c', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const probeActive = makeCreature('seal_stele', 'r129_active_2c', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 20,
      skillIds: [shieldWeakSkill.id],
    });
    const baseCharge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 50,
      pierceShield: true,
      remainingTurns: 1,
      applyCorrode: 0,
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const probeBossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: baseCharge,
    };
    const probeAfter = step(
      makeBossBattleState(baseBattle, [probeActive], [boss], probeBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const ultEv = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeActive.uid,
    );
    const rawUltDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    expect(rawUltDmg).toBeGreaterThan(10);

    // Calibrate hp = rawUltDmg - 5:
    // - pierceShield=false: +15 post-skill shield absorbs 15 -> caster survives with 10 hp!
    // - pierceShield=true:  ignores shield -> caster dies (gameover)!
    const edgeCaster: CreatureInstance = { ...probeActive, hp: rawUltDmg - 5 };

    const nonPierceState = makeBossBattleState(
      baseBattle,
      [edgeCaster],
      [boss],
      { ...probeBossState, charge: { ...baseCharge, pierceShield: false } },
      content,
    );
    const liveNonPierce = step(nonPierceState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveNonPierce.phase).toBe('battle');
    expect(liveNonPierce.party.members[0]!.hp).toBe(10);
    const vmNonPierce = projectRunStateToViewModel(nonPierceState, { content });
    expect(vmNonPierce.battle?.binding?.pactSetupHint).toContain('凝盾抑威');

    const pierceState = makeBossBattleState(
      baseBattle,
      [edgeCaster],
      [boss],
      { ...probeBossState, charge: { ...baseCharge, pierceShield: true } },
      content,
    );
    const livePierce = step(pierceState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(livePierce.phase).toBe('gameover');
    const vmPierce = projectRunStateToViewModel(pierceState, { content });
    expect(vmPierce.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2d: Boss ultimate applyWeakness & applySeal govern caster on_turn_end passive damage/castability on pact target, matching live step()', () => {
    const setupSkill: SkillDef = {
      id: 'r129_setup_weak2',
      name: '镇心抑威',
      description: '对目标施两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const eotBlastPassive: SkillDef = {
      id: 'r129_eot_blast',
      name: '末刻余震',
      description: '回合末冲击敌方全体。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_all',
      trigger: 'on_turn_end',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 100, hits: 1 }],
    };
    const sealGatedLethalEot: SkillDef = {
      id: 'r129_seal_eot_kill',
      name: '借印绝息',
      description: '耗自身两层印记于回合末重创敌方全体。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_all',
      trigger: 'on_turn_end',
      effect: 'damage',
      power: 300,
      cost: { type: 'stacks', statusId: 'seal', from: 'self', amount: 2 },
      effects: [{ kind: 'damage', power: 300, hits: 1 }],
    };
    const content = withExtraSkills([setupSkill, eotBlastPassive, sealGatedLethalEot]);

    // Subcase (i): applyWeakness=3 reduces eotBlastPassive damage so low-HP boss SURVIVES!
    const casterWeak = makeCreature('seal_stele', 'r129_caster_2d_weak', 'front', {
      element: 'earth',
      atk: 26,
      def: 20,
      hp: 250,
      maxHp: 250,
      spd: 20,
      weakness: 0,
      skillIds: [setupSkill.id, eotBlastPassive.id],
    });
    const bossProbe = makeCreature('corrode_abyss', 'r129_boss_2d_weak', 'front', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 12,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const weakCharge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 30,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 0,
      applyWeakness: 3, // -21% offense BEFORE turn-end passive fires!
      applySeal: 0,
      applyVulnerable: 0,
    });
    const weakBossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: bossProbe.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: weakCharge,
    };

    const unweakStep = step(
      makeBossBattleState(
        baseBattle,
        [casterWeak],
        [bossProbe],
        { ...weakBossState, charge: null },
        content,
      ),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const unweakEotDmg = bossProbe.hp - unweakStep.battle!.enemies[0]!.hp;

    const weakStep = step(
      makeBossBattleState(baseBattle, [casterWeak], [bossProbe], weakBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const weakEotDmg = bossProbe.hp - weakStep.battle!.enemies[0]!.hp;
    expect(unweakEotDmg).toBeGreaterThan(weakEotDmg + 2);

    // Calibrate boss hp strictly between weakEotDmg and unweakEotDmg:
    // - Without ult applyWeakness=3: EOT passive kills boss -> phantom rejection!
    // - With ult applyWeakness=3:    EOT passive leaves boss alive -> valid hint!
    const calibratedHp = weakEotDmg + 2;
    expect(calibratedHp).toBeLessThanOrEqual(unweakEotDmg);
    const weakScenario = makeBossBattleState(
      baseBattle,
      [casterWeak],
      [{ ...bossProbe, hp: calibratedHp }],
      weakBossState,
      content,
    );
    const liveWeakScenario = step(weakScenario, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveWeakScenario.phase).toBe('battle');
    expect(liveWeakScenario.battle!.enemies[0]!.hp).toBe(2);
    expect(liveWeakScenario.battle!.enemies[0]!.weakness).toBe(2);

    const vmWeak = projectRunStateToViewModel(weakScenario, { content });
    expect(vmWeak.battle?.binding?.pactSetupHint).toContain('镇心抑威');
    expect(vmWeak.battle?.binding?.pactSetupHint).toContain('+16%');

    // Subcase (ii): applySeal=2 unlocks sealGatedLethalEot which kills low-HP boss at turn-end -> MUST reject!
    const casterSeal = makeCreature('seal_stele', 'r129_caster_2d_seal', 'front', {
      element: 'earth',
      atk: 26,
      def: 20,
      hp: 250,
      maxHp: 250,
      spd: 20,
      statuses: [],
      skillIds: [setupSkill.id, sealGatedLethalEot.id],
    });
    const sealCharge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 30,
      pierceShield: false,
      remainingTurns: 1,
      applyCorrode: 0,
      applyWeakness: 0,
      applySeal: 2,
      applyVulnerable: 0,
    });
    const sealScenario = makeBossBattleState(
      baseBattle,
      [casterSeal],
      [{ ...bossProbe, hp: 30 }],
      { ...weakBossState, charge: sealCharge },
      content,
    );
    const liveSealScenario = step(sealScenario, { type: 'use_skill', skillIndex: 0 }, content);
    expect(
      liveSealScenario.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === bossProbe.uid,
      ),
    ).toBe(true);
    const vmSeal = projectRunStateToViewModel(sealScenario, { content });
    expect(vmSeal.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2e: targetRow=back spares low-HP active caster when another ally is alive, and kills active caster when solo', () => {
    const setupSkill: SkillDef = {
      id: 'r129_back_row_setup',
      name: '定势抑威',
      description: '对敌施加两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const idleSkill: SkillDef = {
      id: 'r129_back_row_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraSkills([setupSkill, idleSkill]);

    const lowActive = makeCreature('seal_stele', 'r129_active_2e', 'front', {
      element: 'earth',
      hp: 8,
      maxHp: 200,
      shield: 0,
      def: 15,
      spd: 20,
      skillIds: [setupSkill.id],
    });
    const livingBench = makeCreature('seal_slip', 'r129_bench_2e', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 15,
      spd: 12,
      skillIds: [idleSkill.id],
    });
    const boss = makeCreature('corrode_fume', 'r129_boss_2e', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const backCharge = makeBossCharge('f3_fume', 1, {
      targetRow: 'back',
      basePower: 50,
      pierceShield: false,
      remainingTurns: 1,
      interruptKinds: ['charge_lock'],
      applyCorrode: 0,
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: backCharge,
    };

    // (i) With living bench ally: back-row ultimate hits bench, active caster survives at 8 hp!
    const withBenchState = makeBossBattleState(
      baseBattle,
      [lowActive, livingBench],
      [boss],
      bossState,
      content,
    );
    const liveWithBench = step(withBenchState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveWithBench.phase).toBe('battle');
    expect(liveWithBench.party.members[0]!.hp).toBe(8);
    expect(liveWithBench.party.members[1]!.hp).toBeLessThan(200);
    const vmWithBench = projectRunStateToViewModel(withBenchState, { content });
    expect(vmWithBench.battle?.binding?.pactSetupHint).toContain('定势抑威');

    // (ii) With fainted bench ally (hp=0): back-row ultimate falls back onto active caster -> GAMEOVER!
    const soloState = makeBossBattleState(
      baseBattle,
      [lowActive, { ...livingBench, hp: 0 }],
      [boss],
      bossState,
      content,
    );
    const liveSolo = step(soloState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveSolo.phase).toBe('gameover');
    const vmSolo = projectRunStateToViewModel(soloState, { content });
    expect(vmSolo.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2f: combined 2-turn bench switch (Turn 1 channeling + stale boss intent -> Turn 2 cast unleash lethal) & malformed charge safety', () => {
    const idleSkill: SkillDef = {
      id: 'r129_2f_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const nonInterruptWeak2: SkillDef = {
      id: 'r129_2f_weak2',
      name: '余波抑威',
      description: '对敌施两层虚弱（不打断蓄力）。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const content = withExtraSkills([idleSkill, nonInterruptWeak2]);

    const active = makeCreature('seal_stele', 'r129_active_2f', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 16,
      spd: 22,
      skillIds: [idleSkill.id],
    });
    const boss = makeCreature('corrode_abyss', 'r129_boss_2f', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['corrode_spore'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 2, {
        targetRow: 'all',
        basePower: 50,
        pierceShield: false,
        remainingTurns: 2, // Turn 1 channeling -> Turn 2 unleash!
        applyCorrode: 0,
      }),
    };

    // Probe Turn 2 ultimate damage on bench ally after switching in on Turn 1.
    const probeBench = makeCreature('seal_slip', 'r129_bench_2f', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 16,
      skillIds: [nonInterruptWeak2.id],
    });
    const probeTurn1 = step(
      makeBossBattleState(baseBattle, [active, probeBench], [boss], bossState, content),
      { type: 'switch_active', memberIndex: 1 },
      content,
    );
    expect(probeTurn1.party.members[1]!.hp).toBe(200);
    expect(probeTurn1.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const probeTurn2 = step(probeTurn1, { type: 'use_skill', skillIndex: 0 }, content);
    const ultEv = probeTurn2.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === probeBench.uid,
    );
    const turn2UltDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    expect(turn2UltDmg).toBeGreaterThan(5);

    // Bench ally has hp = turn2UltDmg - 2:
    // - Turn 1 switch is 0 damage (even with stale non-ultimate boss intent!).
    // - Turn 2 cast fails to interrupt -> Boss ultimate KILLS bench ally on Turn 2!
    const doomedBench: CreatureInstance = { ...probeBench, hp: turn2UltDmg - 2 };
    const combinedState = makeBossBattleState(
      baseBattle,
      [active, doomedBench],
      [boss],
      bossState,
      content,
      {
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 40,
          },
        ],
      },
    );
    const liveT1 = step(combinedState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(liveT1.party.members[1]!.hp).toBe(turn2UltDmg - 2);
    const liveT2 = step(liveT1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveT2.party.members[1]!.hp).toBe(0);

    const vmCombined = projectRunStateToViewModel(combinedState, { content });
    // Bug 1 verified: Turn 1 switchForecast sees 0 damage (stale channeling intent skipped).
    expect(vmCombined.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(vmCombined.party[1]?.switchForecast?.lethalRisk).toBe(false);
    // Bug 2 verified: Turn 2 castBossUnleashes detects lethal Boss ultimate and rejects bench hint!
    expect(vmCombined.battle?.binding?.pactSetupHint).toBeNull();

    // Malformed / edge charge inputs: must never throw!
    const malformedState = makeBossBattleState(
      baseBattle,
      [active, probeBench],
      [boss],
      {
        ...bossState,
        bossUid: '',
        charge: {
          ...bossState.charge!,
          remainingTurns: Number.NaN,
          basePower: Number.NaN,
        },
      },
      content,
    );
    expect(() => projectRunStateToViewModel(malformedState, { content })).not.toThrow();

    const missingBossState = makeBossBattleState(
      baseBattle,
      [active, probeBench],
      [boss],
      undefined,
      content,
    );
    expect(() => projectRunStateToViewModel(missingBossState, { content })).not.toThrow();
  });

  it('2g: Ember-clan caster missing-vitality scaling after Boss ultimate boosts on_turn_end passive damage to kill low-vitality target, matching live step()', () => {
    const emberSetupSkill: SkillDef = {
      id: 'r129_ember_setup',
      name: '灰焰抑威',
      description: '对敌施两层虚弱。',
      clan: 'ember',
      element: 'fire',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const emberEotPassive: SkillDef = {
      id: 'r129_ember_eot_flare',
      name: '残薪末灼',
      description: '回合末以薪火余烬灼击敌方全体。',
      clan: 'ember',
      element: 'fire',
      target: 'enemy_all',
      trigger: 'on_turn_end',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 100, hits: 1 }],
    };
    const content = withExtraSkills([emberSetupSkill, emberEotPassive]);

    const emberCaster = makeCreature('ember_candle', 'r129_ember_2g', 'front', {
      element: 'fire',
      clan: 'ember',
      atk: 26,
      def: 16,
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 20,
      statuses: [],
      skillIds: [emberSetupSkill.id, emberEotPassive.id],
    });
    const bossProbe = makeCreature('ember_kiln', 'r129_kiln_2g', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 24,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    // f3_kiln P2 has applySelfEmber=2 and pierceShield=true; non-lethal heavy hit drops emberCaster HP -> boosts Ember EOT!
    const kilnCharge = makeBossCharge('f3_kiln', 2, {
      targetRow: 'all',
      basePower: 140,
      pierceShield: true,
      remainingTurns: 1,
      interruptKinds: ['charge_lock'],
      applyCorrode: 0,
      applyWeakness: 0,
      applySeal: 0,
      applyVulnerable: 0,
      applySelfEmber: 2,
    });
    const kilnBossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: bossProbe.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: kilnCharge,
    };

    const noUltStep = step(
      makeBossBattleState(
        baseBattle,
        [emberCaster],
        [bossProbe],
        { ...kilnBossState, charge: null },
        content,
      ),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const fullHpEotDmg = bossProbe.hp - noUltStep.battle!.enemies[0]!.hp;

    const withUltStep = step(
      makeBossBattleState(baseBattle, [emberCaster], [bossProbe], kilnBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(withUltStep.party.members[0]!.hp).toBeGreaterThan(0);
    expect(withUltStep.party.members[0]!.hp).toBeLessThan(120);
    const boostedEotDmg = bossProbe.hp - withUltStep.battle!.enemies[0]!.hp;
    expect(boostedEotDmg).toBeGreaterThan(fullHpEotDmg + 2);

    // Calibrate boss hp strictly between fullHpEotDmg and boostedEotDmg:
    // - Without ult damage on emberCaster: fullHpEotDmg leaves boss alive -> phantom hint!
    // - With ult damage on emberCaster:    boostedEotDmg KILLS boss at turn-end -> MUST reject!
    const lethalBossHp = fullHpEotDmg + 2;
    expect(lethalBossHp).toBeLessThanOrEqual(boostedEotDmg);
    const scenario = makeBossBattleState(
      baseBattle,
      [emberCaster],
      [{ ...bossProbe, hp: lethalBossHp }],
      kilnBossState,
      content,
    );
    const liveEnd = step(scenario, { type: 'use_skill', skillIndex: 0 }, content);
    expect(
      liveEnd.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === bossProbe.uid,
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(scenario, { content });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('2h: rejects suicidal active cast targeting an escort when unleashing Boss ultimate (applySelfEmber) kills active caster, and rejects pure Turn-2 bench cast unleash without stale Turn-1 intent', () => {
    const escortWeakSkill: SkillDef = {
      id: 'r129_escort_weak2',
      name: '单点抑威',
      description: '对指定敌兽施两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const idleSkill: SkillDef = {
      id: 'r129_2h_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraSkills([escortWeakSkill, idleSkill]);

    const boss = makeCreature('ember_kiln', 'r129_boss_2h', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const escort = makeCreature('corrode_moss', 'r129_escort_2h', 'back', {
      element: 'water',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 8,
      def: 10,
      spd: 6,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const kilnCharge1 = makeBossCharge('f3_kiln', 2, {
      targetRow: 'all',
      basePower: 80,
      pierceShield: true,
      remainingTurns: 1,
      interruptKinds: ['charge_lock'],
      applyCorrode: 0,
      applySelfEmber: 2,
    });
    const bossState1: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: kilnCharge1,
    };

    // (i) Escort-as-pact-target (targetIndex=1, targetIsBoss=false): Boss ult kills low-HP active caster!
    const lowActive = makeCreature('seal_stele', 'r129_active_2h', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 200,
      def: 14,
      spd: 22,
      skillIds: [escortWeakSkill.id],
    });
    const escortTargetState = makeBossBattleState(
      baseBattle,
      [lowActive],
      [boss, escort],
      bossState1,
      content,
      { pactTargetUid: escort.uid },
    );
    const liveEscort = step(
      escortTargetState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      content,
    );
    expect(liveEscort.phase).toBe('gameover');
    const vmEscort = projectRunStateToViewModel(escortTargetState, {
      content,
      selectedTargetIndex: 1,
    });
    expect(vmEscort.battle?.binding?.pactSetupHint).toBeNull();

    // (ii) Pure Turn-2 bench cast unleash lethal with REAL channeling intent on Turn 1 (independent of Bug 1).
    const healthyActive = makeCreature('seal_stele', 'r129_active_2h_b', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 16,
      spd: 22,
      skillIds: [idleSkill.id],
    });
    const fragileBench = makeCreature('seal_slip', 'r129_bench_2h_b', 'back', {
      element: 'earth',
      hp: 10,
      maxHp: 200,
      def: 14,
      spd: 16,
      skillIds: [escortWeakSkill.id],
    });
    const bossState2: BossBattleState = {
      ...bossState1,
      charge: { ...kilnCharge1, remainingTurns: 2 },
    };
    const pureTurn2State = makeBossBattleState(
      baseBattle,
      [healthyActive, fragileBench],
      [boss],
      bossState2,
      content,
    );
    const liveT1 = step(pureTurn2State, { type: 'switch_active', memberIndex: 1 }, content);
    expect(liveT1.party.members[1]!.hp).toBe(10);
    expect(liveT1.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const liveT2 = step(liveT1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveT2.party.members[1]!.hp).toBe(0);

    const vmPureTurn2 = projectRunStateToViewModel(pureTurn2State, { content });
    expect(vmPureTurn2.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(vmPureTurn2.battle?.binding?.pactSetupHint).toBeNull();
  });
});

// =============================================================================
// 3. R2 Red-Team b4723dfd 5-Defect Closure (3 P1 + 2 P2)
// =============================================================================

describe('R129 R2: Red-team b4723dfd 5-defect closure (live step() parity)', () => {
  it('R2-P1-1: hasOtherLivingAlly uses post-Turn-1 simMemberHp (Turn-1 corrode KO of outgoing active makes bench solo for Turn-2 targetRow=back unleash)', () => {
    const idleSkill: SkillDef = {
      id: 'r129_r2_p11_idle',
      name: '守势',
      description: '自身获护盾。',
      clan: 'seal',
      element: 'earth',
      target: 'self',
      trigger: 'active',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const benchWeakSkill: SkillDef = {
      id: 'r129_r2_p11_weak',
      name: '孤阵抑威',
      description: '对敌施两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const content = withExtraSkills([idleSkill, benchWeakSkill]);

    // Outgoing active has hp=5 and corrode=4 (dot=9): alive at Turn-1 start, DIES at Turn-1 EOT after moving to back row!
    const doomedOutgoingActive = makeCreature('seal_stele', 'r129_r2_p11_active', 'front', {
      element: 'earth',
      hp: 5,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 22,
      statuses: [{ id: 'corrode', stacks: 4, duration: -1 }],
      skillIds: [idleSkill.id],
    });
    const fragileBench = makeCreature('seal_slip', 'r129_r2_p11_bench', 'back', {
      element: 'earth',
      hp: 10,
      maxHp: 200,
      shield: 0,
      def: 15,
      spd: 16,
      skillIds: [benchWeakSkill.id],
    });
    const boss = makeCreature('corrode_fume', 'r129_r2_p11_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const backCharge = makeBossCharge('f3_fume', 1, {
      targetRow: 'back',
      basePower: 50,
      pierceShield: false,
      remainingTurns: 2,
      interruptKinds: ['charge_lock'],
      applyCorrode: 0,
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: backCharge,
    };

    const state = makeBossBattleState(
      baseBattle,
      [doomedOutgoingActive, fragileBench],
      [boss],
      bossState,
      content,
    );

    // Live 2-turn step(): Turn 1 switch -> active dies to EOT corrode -> Turn 2 bench is SOLO -> targetRow='back' hits bench -> GAMEOVER!
    const liveT1 = step(state, { type: 'switch_active', memberIndex: 1 }, content);
    expect(liveT1.phase).toBe('battle');
    expect(liveT1.party.members[0]!.hp).toBe(0);
    expect(liveT1.party.members[1]!.hp).toBe(10);
    expect(liveT1.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const liveT2 = step(liveT1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveT2.phase).toBe('gameover');

    const vm = projectRunStateToViewModel(state, { content });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();

    // Survival control: outgoing active has hp=50 (survives Turn-1 EOT corrode!) -> Turn-2 back ultimate hits outgoing active, bench survives!
    const healthyState = makeBossBattleState(
      baseBattle,
      [{ ...doomedOutgoingActive, hp: 50 }, fragileBench],
      [boss],
      bossState,
      content,
    );
    const liveHealthyT1 = step(healthyState, { type: 'switch_active', memberIndex: 1 }, content);
    expect(liveHealthyT1.party.members[0]!.hp).toBeGreaterThan(0);
    const liveHealthyT2 = step(liveHealthyT1, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveHealthyT2.phase).toBe('battle');
    expect(liveHealthyT2.party.members[1]!.hp).toBe(10);
    const vmHealthy = projectRunStateToViewModel(healthyState, { content });
    expect(vmHealthy.battle?.binding?.pactSetupHint).toContain('孤阵抑威');
  });

  it('R2-P1-2: castBossUnleashes triggers surviving damaged caster on_hit passives (corrode_lime, ember_flare, uni_rubble_ward) + runBossPostAction, and skips on_hit when shield absorbs all damage', () => {
    const weak1Skill: SkillDef = {
      id: 'r129_r2_p12_weak1',
      name: '轻压一层',
      description: '对敌施加一层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 }],
    };
    const emberEotPassive: SkillDef = {
      id: 'r129_r2_p12_ember_eot',
      name: '余烬末灼',
      description: '回合末以薪火灼击敌方全体。',
      clan: 'ember',
      element: 'fire',
      target: 'enemy_all',
      trigger: 'on_turn_end',
      effect: 'damage',
      power: 160,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 160, hits: 1 }],
    };
    const content = withExtraSkills([weak1Skill, emberEotPassive]);

    const baseBoss = makeCreature('corrode_abyss', 'r129_r2_p12_boss', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 8,
      weakness: 0,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const baseCharge = makeBossCharge('f3_abyss', 2, {
      targetRow: 'all',
      basePower: 40,
      pierceShield: false,
      remainingTurns: 1,
      interruptKinds: ['charge_lock'],
      applyCorrode: 0,
      applySeal: 0,
      applyWeakness: 0,
      applyVulnerable: 0,
    });
    const baseBossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: baseBoss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: baseCharge,
    };

    // (a) corrode_lime (real CONTENT_PACK on_hit): Boss ult damages caster -> corrode_lime applies corrode=1 on Boss -> Boss at hp=3 DIES at EOT!
    const limeCaster = makeCreature('corrode_silt', 'r129_r2_p12_lime', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 20,
      skillIds: [weak1Skill.id, 'corrode_lime'],
    });
    const limeState = makeBossBattleState(
      baseBattle,
      [limeCaster],
      [{ ...baseBoss, hp: 3 }],
      baseBossState,
      content,
    );
    const liveLime = step(limeState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(
      liveLime.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === baseBoss.uid,
      ),
    ).toBe(true);
    const vmLime = projectRunStateToViewModel(limeState, { content });
    expect(vmLime.battle?.binding?.pactSetupHint).toBeNull();

    // (b) ember_flare (real CONTENT_PACK on_hit): Boss ult damages ember caster -> ember_flare adds +1 ember -> boosts EOT passive to KILL calibrated Boss!
    const emberNoFlare = makeCreature('ember_candle', 'r129_r2_p12_ember', 'front', {
      element: 'fire',
      clan: 'ember',
      atk: 30,
      def: 16,
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 20,
      statuses: [],
      skillIds: [weak1Skill.id, emberEotPassive.id],
    });
    const emberWithFlare: CreatureInstance = {
      ...emberNoFlare,
      skillIds: [weak1Skill.id, 'ember_flare', emberEotPassive.id],
    };
    const probeNoFlare = step(
      makeBossBattleState(baseBattle, [emberNoFlare], [baseBoss], baseBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const dmgWithoutFlare = baseBoss.hp - probeNoFlare.battle!.enemies[0]!.hp;

    const probeWithFlare = step(
      makeBossBattleState(baseBattle, [emberWithFlare], [baseBoss], baseBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const dmgWithFlare = baseBoss.hp - probeWithFlare.battle!.enemies[0]!.hp;
    expect(getStatusStacksLocal(probeWithFlare.party.members[0], 'ember')).toBe(1);
    expect(dmgWithFlare).toBeGreaterThan(dmgWithoutFlare);

    // Calibrate Boss hp = dmgWithoutFlare + 1 (<= dmgWithFlare): survives without ember_flare, DIES with ember_flare!
    const flareBossHp = dmgWithoutFlare + 1;
    expect(flareBossHp).toBeLessThanOrEqual(dmgWithFlare);
    const flareState = makeBossBattleState(
      baseBattle,
      [emberWithFlare],
      [{ ...baseBoss, hp: flareBossHp }],
      baseBossState,
      content,
    );
    const liveFlare = step(flareState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(
      liveFlare.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === baseBoss.uid,
      ),
    ).toBe(true);
    const vmFlare = projectRunStateToViewModel(flareState, { content });
    expect(vmFlare.battle?.binding?.pactSetupHint).toBeNull();

    // (c) uni_rubble_ward (real CONTENT_PACK on_hit): grants +7 shield (saving caster from applyCorrode=4 dot=9!) AND +1 weakness (+16% total instead of +8%)!
    const rubbleCharge = makeBossCharge('f3_abyss', 2, {
      ...baseCharge,
      applyCorrode: 4, // EOT corrode dot = 9
    });
    const rubbleBossState: BossBattleState = { ...baseBossState, charge: rubbleCharge };
    const probeRubble = makeCreature('seal_stele', 'r129_r2_p12_rubble', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 18,
      spd: 20,
      skillIds: [weak1Skill.id, 'uni_rubble_ward'],
    });
    const probeRubbleStep = step(
      makeBossBattleState(baseBattle, [probeRubble], [baseBoss], rubbleBossState, content),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    const ultEv = probeRubbleStep.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === baseBoss.uid && ev.targetUid === probeRubble.uid,
    );
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    expect(ultDmg).toBeGreaterThan(0);

    // Calibrate hp = ultDmg + 4:
    // - After ult: hp = 4, shield = 0, corrode = 4 (dot = 9).
    // - Without uni_rubble_ward: 4 - 9 <= 0 (DIES!).
    // - With uni_rubble_ward (+7 shield, +1 weakness): shield absorbs 7, hp takes 2 -> SURVIVES at 2 hp, Boss weakness = 2 (+16%)!
    const rubbleState = makeBossBattleState(
      baseBattle,
      [{ ...probeRubble, hp: ultDmg + 4 }],
      [baseBoss],
      rubbleBossState,
      content,
    );
    const liveRubble = step(rubbleState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveRubble.phase).toBe('battle');
    expect(liveRubble.party.members[0]!.hp).toBe(2);
    expect(liveRubble.battle!.enemies[0]!.weakness).toBe(2);

    const vmRubble = projectRunStateToViewModel(rubbleState, { content });
    expect(vmRubble.battle?.binding?.pactSetupHint).toContain('轻压一层');
    expect(vmRubble.battle?.binding?.pactSetupHint).toContain('+16%');

    // (d) Negative control: shield=200 blocks 100% of Boss ultimate damage -> uni_rubble_ward does NOT fire -> only +8% (not +16%)!
    const shieldedRubbleState = makeBossBattleState(
      baseBattle,
      [{ ...probeRubble, shield: 200 }],
      [baseBoss],
      rubbleBossState,
      content,
    );
    const liveShielded = step(shieldedRubbleState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveShielded.battle!.enemies[0]!.weakness).toBe(1);
    const vmShielded = projectRunStateToViewModel(shieldedRubbleState, { content });
    expect(vmShielded.battle?.binding?.pactSetupHint).toContain('轻压一层');
    expect(vmShielded.battle?.binding?.pactSetupHint).toContain('+8%');
  });

  it('R2-P1-3: simulateUnitSwitchIncoming still executes unleashing Boss ultimate on remainingTurns=1 when enemyIntents has stale non-ultimate Boss intent or omits Boss intent', () => {
    const active = makeCreature('seal_stele', 'r129_r2_p13_active', 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      def: 16,
      spd: 22,
      skillIds: ['basic_strike'],
    });
    const probeBench = makeCreature('seal_slip', 'r129_r2_p13_bench', 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 16,
      spd: 14,
      skillIds: ['basic_strike'],
    });
    const boss = makeCreature('corrode_abyss', 'r129_r2_p13_boss', 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      hostility: 10,
      skillIds: ['corrode_spore'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 2, {
        targetRow: 'all',
        basePower: 50,
        pierceShield: false,
        remainingTurns: 1,
        applyCorrode: 0,
      }),
    };

    const probeAfter = step(
      makeBossBattleState(baseBattle, [active, probeBench], [boss], bossState, CONTENT_PACK),
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const ultDmg = probeBench.hp - probeAfter.party.members[1]!.hp;
    expect(ultDmg).toBeGreaterThan(5);

    const doomedBench: CreatureInstance = { ...probeBench, hp: ultDmg - 2 };

    // (a) Stale non-ultimate Boss intent on remainingTurns=1: stale skill skipped, Boss ultimate STILL executed!
    const staleIntentState = makeBossBattleState(
      baseBattle,
      [active, doomedBench],
      [boss],
      bossState,
      CONTENT_PACK,
      {
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 12,
          },
        ],
      },
    );
    const liveStale = step(staleIntentState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveStale.party.members[1]!.hp).toBe(0);
    const vmStale = projectRunStateToViewModel(staleIntentState, { content: CONTENT_PACK });
    expect(vmStale.party[1]?.switchForecast?.estimatedNetDamage).toBe(ultDmg);
    expect(vmStale.party[1]?.switchForecast?.lethalRisk).toBe(true);

    // (b) Omitted enemyIntents ([]) on remainingTurns=1: Boss ultimate STILL executed!
    const emptyIntentState = makeBossBattleState(
      baseBattle,
      [active, doomedBench],
      [boss],
      bossState,
      CONTENT_PACK,
      { enemyIntents: [] },
    );
    const liveEmpty = step(emptyIntentState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveEmpty.party.members[1]!.hp).toBe(0);
    const vmEmpty = projectRunStateToViewModel(emptyIntentState, { content: CONTENT_PACK });
    expect(vmEmpty.party[1]?.switchForecast?.estimatedNetDamage).toBe(ultDmg);
    expect(vmEmpty.party[1]?.switchForecast?.lethalRisk).toBe(true);
  });

  it('R2-P2-1: malformed charge.targetRow falls back onto solo active caster matching mechanics.ts:992-1028', () => {
    const setupSkill: SkillDef = {
      id: 'r129_r2_p21_setup',
      name: '试势抑威',
      description: '对敌施两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const content = withExtraSkills([setupSkill]);

    const lowSolo = makeCreature('seal_stele', 'r129_r2_p21_solo', 'front', {
      element: 'earth',
      hp: 8,
      maxHp: 200,
      shield: 0,
      def: 15,
      spd: 20,
      skillIds: [setupSkill.id],
    });
    const boss = makeCreature('corrode_fume', 'r129_r2_p21_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 8,
      hostility: 10,
      skillIds: ['basic_strike'],
    });
    const malformedCharge = {
      ...makeBossCharge('f3_fume', 1, {
        basePower: 50,
        pierceShield: false,
        remainingTurns: 1,
        interruptKinds: ['charge_lock'],
        applyCorrode: 0,
      }),
      targetRow: 'malformed_row' as unknown as BossChargeState['targetRow'],
    };
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: malformedCharge,
    };

    const soloState = makeBossBattleState(baseBattle, [lowSolo], [boss], bossState, content);
    const liveSolo = step(soloState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveSolo.phase).toBe('gameover');

    const vmSolo = projectRunStateToViewModel(soloState, { content });
    expect(vmSolo.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('R2-P2-2: malformed remainingTurns<=0 clamped 0->1 on cast-triggered phase transition only unleashes when bossEffSpd <= casterEffSpd', () => {
    const pokeWeakSkill: SkillDef = {
      id: 'r129_r2_p22_poke_weak',
      name: '轻击抑威',
      description: '轻击目标并施加两层虚弱。',
      clan: 'seal',
      element: 'earth',
      target: 'enemy_active',
      trigger: 'active',
      effect: 'damage',
      power: 20,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 20, hits: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
      ],
    };
    const content = withExtraSkills([pokeWeakSkill]);

    // f5_abyss_fume P2 at hp=46/100 (P3 threshold=45) with malformed remainingTurns=0.
    // Casting pokeWeakSkill drops boss 46->45 -> transitions P2->P3 clamping remainingTurns 0->1!
    const makeClampState = (bossSpd: number, casterSpd: number): RunState => {
      const caster = makeCreature('seal_stele', 'r129_r2_p22_caster', 'front', {
        element: 'earth',
        atk: 18,
        def: 15,
        hp: 10,
        maxHp: 200,
        shield: 0,
        spd: casterSpd,
        skillIds: [pokeWeakSkill.id],
      });
      const boss = makeCreature('corrode_fume', 'r129_r2_p22_boss', 'front', {
        element: 'water',
        hp: 46,
        maxHp: 100,
        shield: 0,
        atk: 24,
        def: 12,
        spd: bossSpd,
        hostility: 10,
        skillIds: ['basic_strike'],
      });
      const bossState: BossBattleState = {
        archetypeId: 'f5_abyss_fume',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: makeBossCharge('f5_abyss_fume', 2, {
          remainingTurns: 0,
          interruptKinds: ['charge_lock'],
        }),
      };
      return makeBossBattleState(baseBattle, [caster], [boss], bossState, content);
    };

    // (a) Faster Boss (spd 30 > caster spd 10): Boss speed slot passed while remainingTurns===0 -> bossUltPending=false -> NO unleash -> caster SURVIVES!
    const fasterBossState = makeClampState(30, 10);
    const liveFaster = step(fasterBossState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveFaster.phase).toBe('battle');
    expect(liveFaster.party.members[0]!.hp).toBe(10);
    expect(liveFaster.battle?.bossState?.phase).toBe(3);
    const vmFaster = projectRunStateToViewModel(fasterBossState, { content });
    expect(vmFaster.battle?.binding?.pactSetupHint).toContain('轻击抑威');

    // (b) Slower Boss (spd 6 <= caster spd 20): Player casts first -> clamps 0->1 -> Boss speed slot sees 1 -> UNLEASHES -> GAMEOVER!
    const slowerBossState = makeClampState(6, 20);
    const liveSlower = step(slowerBossState, { type: 'use_skill', skillIndex: 0 }, content);
    expect(liveSlower.phase).toBe('gameover');
    const vmSlower = projectRunStateToViewModel(slowerBossState, { content });
    expect(vmSlower.battle?.binding?.pactSetupHint).toBeNull();
  });
});
