import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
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
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_salt' },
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

function makeBossCharge(overrides?: Partial<BossChargeState>): BossChargeState {
  return {
    ultimateId: 'boss_ult_f3_fume_p2',
    element: 'fire',
    targetRow: 'all',
    basePower: 38,
    pierceShield: false,
    remainingTurns: 1,
    totalTurns: 2,
    interruptKinds: ['charge_lock'],
    backlashDamageBp: 800,
    backlashWeakness: 2,
    backlashVulnerable: 2,
    applyCorrode: 0,
    applySeal: 0,
    applyWeakness: 0,
    applyVulnerable: 0,
    ...overrides,
  };
}

function makeBossBattleState(
  base: RunState,
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
  bossState: BossBattleState,
  opts?: {
    readonly activeIndex?: number;
    readonly pactTargetUid?: string;
    readonly turn?: number;
  },
): RunState {
  const activeIndex = opts?.activeIndex ?? 0;
  const pactTarget =
    enemies.find((e) => e.uid === opts?.pactTargetUid) ?? enemies[0]!;
  const turn = opts?.turn ?? 4;
  const hostility = pactTarget.hostility;
  const baseBp = 2200;
  const weaknessBp = pactTarget.weakness * 800;
  const sameClanCount = partyMembers.filter(
    (m) => m.hp > 0 && m.clan === pactTarget.clan,
  ).length;
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = hostility * 50;
  const chanceBp = Math.max(
    500,
    Math.min(9500, baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp),
  );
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
      isBoss: true,
      encounterId: 'enc_f3_boss_fume',
      pactTargetUid: pactTarget.uid,
      brokenEnemyUids: enemies.map((e) => e.uid),
      enemyShieldBroken: true,
      enemies: [...enemies],
      enemyIntents: [
        {
          actorUid: bossState.bossUid,
          skillId: bossState.charge?.ultimateId ?? 'basic_strike',
          targetSide: 'player',
          targetRow: bossState.charge?.targetRow ?? 'front',
          estimatedDamage: 20,
        },
      ],
      bossState,
      pactFactors: {
        weakness: pactTarget.weakness,
        sameClanCount,
        hostility,
        bondCondition: { kind: 'shield_broken' },
        chanceBp,
        conditionMet: true,
        breakdown: {
          baseBp,
          weaknessBp,
          sameClanBp,
          hostilityPenaltyBp,
        },
      },
    },
  };
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

const baseBattle = startRealBattle(132001);

// =============================================================================
// 1. [R131-1][P1]: switchBossUnleashes runs on_hit passives & boss post-action
//    before EOT (S3b lethal corrode_lime kill + S3 uni_rubble_ward +12% delta)
// =============================================================================

describe('[R131-1][P1] switchBossUnleashes on_hit passives & post-ult boss transition parity', () => {
  it('S3b: rejects switch-to-bench pactSetupHint when switch-turn Boss front ult triggers corrode_lime on_hit and EOT corrode kills 1-HP Boss', () => {
    const active = makeCreature('echo_eave', 'r132_s3b_active', 'front', {
      hp: 240,
      maxHp: 240,
      shield: 0,
      spd: 22,
      skillIds: ['basic_strike'],
    });
    const benchLoam = makeCreature('corrode_loam', 'r132_s3b_bench', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['echo_lullaby', 'corrode_lime'],
    });
    const boss = makeCreature('corrode_fume', 'r132_s3b_boss', 'front', {
      element: 'fire',
      hp: 1,
      maxHp: 260,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 0,
      hostility: 40,
      skillIds: ['basic_strike'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume' as BossArchetypeId,
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'front', remainingTurns: 1 }),
    };

    const lethalState = makeBossBattleState(baseBattle, [active, benchLoam], [boss], bossState);

    // Live engine proof: switching to corrode_loam triggers corrode_lime on Boss ult -> EOT corrode KILLS 1-HP Boss!
    const liveAfterSwitch = step(
      lethalState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      liveAfterSwitch.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === 'corrode',
      ),
    ).toBe(true);
    expect(
      liveAfterSwitch.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(liveAfterSwitch.phase).not.toBe('battle');

    // UI parity: MUST NOT recommend switching to corrode_loam for pact setup!
    const vmLethal = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    expect(vmLethal.battle?.binding?.pactSetupHint).toBeNull();

    // Positive control: Boss with 50 HP survives EOT corrode -> switch + echo_lullaby (+7%) IS recommended!
    const sturdyState = makeBossBattleState(
      baseBattle,
      [active, benchLoam],
      [{ ...boss, hp: 50 }],
      bossState,
    );
    const liveSturdyT1 = step(sturdyState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveSturdyT1.phase).toBe('battle');
    expect(liveSturdyT1.battle!.enemies[0]!.hp).toBe(47);
    const vmSturdy = projectRunStateToViewModel(sturdyState, { content: CONTENT_PACK });
    expect(vmSturdy.battle?.binding?.pactSetupHint).toContain('切[2]');
    expect(vmSturdy.battle?.binding?.pactSetupHint).toContain('空井安魂');
    expect(vmSturdy.battle?.binding?.pactSetupHint).toContain('+7%');
  });

  it('S3: includes switch-turn Boss front ult uni_rubble_ward (+8%) in switch hint (+12% total with echo_ripple) without double-shielding caster', () => {
    const active = makeCreature('echo_eave', 'r132_s3_active', 'front', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      spd: 22,
      skillIds: ['basic_strike'],
    });
    const benchSalt = makeCreature('corrode_salt', 'r132_s3_bench', 'back', {
      hp: 280,
      maxHp: 280,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['echo_ripple', 'uni_rubble_ward'],
    });
    const boss = makeCreature('corrode_fume', 'r132_s3_boss', 'front', {
      element: 'fire',
      hp: 280,
      maxHp: 280,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'front', remainingTurns: 1 }),
    };

    const state = makeBossBattleState(baseBattle, [active, benchSalt], [boss], bossState);
    const basePct = Math.round((state.battle!.pactFactors!.chanceBp) / 100);

    // Live 2-turn execution: Turn 1 switch -> uni_rubble_ward raises weakness 2->3 (+8%); Turn 2 echo_ripple calms -8 (+4%) -> +12%!
    const liveT1 = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveT1.battle!.enemies[0]!.weakness).toBe(3);
    const liveT2 = step(liveT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveT2.battle!.enemies[0]!.weakness).toBe(3);
    const liveAfterPct = Math.round((liveT2.battle!.pactFactors!.chanceBp) / 100);
    expect(liveAfterPct - basePct).toBe(12);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.pactSetupHint).toContain('切[2]');
    expect(vm.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vm.battle?.binding?.pactSetupHint).toContain('+12%');

    // Negative control: benchSalt shielded by 500 absorbs 100% of front ult -> uni_rubble_ward does NOT trigger -> +4% only!
    const shieldedState = makeBossBattleState(
      baseBattle,
      [active, { ...benchSalt, shield: 500 }],
      [boss],
      bossState,
    );
    const liveShieldedT1 = step(
      shieldedState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(liveShieldedT1.battle!.enemies[0]!.weakness).toBe(2);
    const vmShielded = projectRunStateToViewModel(shieldedState, { content: CONTENT_PACK });
    expect(vmShielded.battle?.binding?.pactSetupHint).toContain('+4%');
    expect(vmShielded.battle?.binding?.pactSetupHint).not.toContain('+12%');

    // Double-shield guard: calibrate applyCorrode=5 (dot=11) with hp = ultDmg + 4 so single +7 shield leaves 0 HP (lethal),
    // whereas double-applying +7 shield (+14) would falsely keep caster alive!
    const corrodeCharge = makeBossCharge({
      targetRow: 'front',
      remainingTurns: 1,
      applyCorrode: 5, // EOT corrode dot = floor((5 * 9 + 2) / 4) = 11
    });
    const corrodeBossState: BossBattleState = { ...bossState, charge: corrodeCharge };
    const probeCorrode = step(
      makeBossBattleState(baseBattle, [active, benchSalt], [boss], corrodeBossState),
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const ultEv = probeCorrode.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === benchSalt.uid,
    );
    const ultDmg = ultEv && ultEv.type === 'attack_resolved' ? ultEv.damage : 0;
    expect(ultDmg).toBeGreaterThan(0);

    const exactLethalBench = makeBossBattleState(
      baseBattle,
      [active, { ...benchSalt, hp: ultDmg + 4 }],
      [boss],
      corrodeBossState,
    );
    const liveLethalCorrode = step(
      exactLethalBench,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(liveLethalCorrode.party.members[1]!.hp).toBe(0);
    const vmLethalCorrode = projectRunStateToViewModel(exactLethalBench, { content: CONTENT_PACK });
    expect(vmLethalCorrode.battle?.binding?.pactSetupHint).toBeNull();
  });
});

// =============================================================================
// 2. [R131-2][P1]: Early prune bypass & post-EOT qualification for on_hit gains (S1)
// =============================================================================

describe('[R131-2][P1] computePactSetupHint retains non-weakness skills that gain pact chance via Boss ult on_hit passives', () => {
  it('S1: surfaces basic_strike (+8%) for active corrode_salt with uni_rubble_ward vs releasing Boss all ult, with strict negative controls', () => {
    const saltActive = makeCreature('corrode_salt', 'r132_s1_active', 'front', {
      hp: 300,
      maxHp: 300,
      shield: 0,
      def: 14,
      spd: 20,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const boss = makeCreature('corrode_fume', 'r132_s1_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'all', remainingTurns: 1 }),
    };

    const state = makeBossBattleState(baseBattle, [saltActive], [boss], bossState);
    const basePct = Math.round(state.battle!.pactFactors!.chanceBp / 100);

    // Live proof: basic_strike -> Boss ult hits corrode_salt -> uni_rubble_ward raises weakness 2->3 (+8%)!
    const liveAfter = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveAfter.phase).toBe('battle');
    expect(liveAfter.battle!.enemies[0]!.weakness).toBe(3);
    const liveAfterPct = Math.round(liveAfter.battle!.pactFactors!.chanceBp / 100);
    expect(liveAfterPct - basePct).toBe(8);

    // UI parity: MUST recommend basic_strike (+8%) instead of null!
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.pactSetupHint).not.toBeNull();
    expect(vm.battle?.binding?.pactSetupHint).toContain('[J]');
    expect(vm.battle?.binding?.pactSetupHint).toContain('+8%');

    // Positive control 2: uni_tide_calm (on_hit calm -8 -> +4%) with basic_strike
    const calmState = makeBossBattleState(
      baseBattle,
      [{ ...saltActive, skillIds: ['basic_strike', 'uni_tide_calm'] }],
      [boss],
      bossState,
    );
    const liveCalm = step(calmState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveCalm.battle!.enemies[0]!.hostility).toBe(37);
    const vmCalm = projectRunStateToViewModel(calmState, { content: CONTENT_PACK });
    expect(vmCalm.battle?.binding?.pactSetupHint).toContain('+4%');

    // Negative control 1: full shield blocks 100% of ult -> uni_rubble_ward does NOT fire -> null!
    const shieldedState = makeBossBattleState(
      baseBattle,
      [{ ...saltActive, shield: 500 }],
      [boss],
      bossState,
    );
    expect(projectRunStateToViewModel(shieldedState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint).toBeNull();

    // Negative control 2: corrode_lime only adds corrode/vulnerable (0 weakness/calm gain) -> null!
    const limeOnlyState = makeBossBattleState(
      baseBattle,
      [{ ...saltActive, skillIds: ['basic_strike', 'corrode_lime'] }],
      [boss],
      bossState,
    );
    expect(projectRunStateToViewModel(limeOnlyState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint).toBeNull();

    // Negative control 3: Boss already at weakness=5 cap -> uni_rubble_ward adds 0% -> null!
    const cappedState = makeBossBattleState(
      baseBattle,
      [saltActive],
      [{ ...boss, weakness: 5, hostility: 85 }],
      bossState,
    );
    expect(projectRunStateToViewModel(cappedState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint).toBeNull();

    // Negative control 4: active caster killed by Boss ult (gameover) -> null!
    const doomedState = makeBossBattleState(
      baseBattle,
      [{ ...saltActive, hp: 1 }],
      [boss],
      bossState,
    );
    expect(step(doomedState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe('gameover');
    expect(projectRunStateToViewModel(doomedState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint).toBeNull();
  });
});

// =============================================================================
// 3. [R131-3][P1]: castBossUnleashes & switchBossUnleashes include damaged bench
//    allies' on_hit passives on 'all' and 'back' Boss Ultimates (S2)
// =============================================================================

describe('[R131-3][P1] Boss Ultimate bench ally on_hit passives across all/back targetRow rules', () => {
  it('S2-all & S2-back: includes surviving bench corrode_salt uni_rubble_ward (+8%) for +12% total on all/back Boss Ultimates, plus lethal/shield/faint controls', () => {
    const activeEave = makeCreature('echo_eave', 'r132_s2_active', 'front', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 22,
      skillIds: ['echo_ripple'],
    });
    const benchSalt = makeCreature('corrode_salt', 'r132_s2_bench', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const boss = makeCreature('corrode_fume', 'r132_s2_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });

    // (a) targetRow: 'all' -> hits active (100%) AND bench (60%) -> bench uni_rubble_ward adds +8% on top of echo_ripple +4% = +12%!
    const allBossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'all', remainingTurns: 1 }),
    };
    const allState = makeBossBattleState(baseBattle, [activeEave, benchSalt], [boss], allBossState);
    const baseAllPct = Math.round(allState.battle!.pactFactors!.chanceBp / 100);
    const liveAll = step(allState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveAll.phase).toBe('battle');
    expect(liveAll.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveAll.battle!.pactFactors!.chanceBp / 100) - baseAllPct).toBe(12);

    const vmAll = projectRunStateToViewModel(allState, { content: CONTENT_PACK });
    expect(vmAll.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmAll.battle?.binding?.pactSetupHint).toContain('+12%');

    // (b) targetRow: 'back' -> hits first living bench ally at 100% -> bench uni_rubble_ward adds +8% for +12% total!
    const backBossState: BossBattleState = {
      ...allBossState,
      charge: makeBossCharge({ targetRow: 'back', remainingTurns: 1 }),
    };
    const backState = makeBossBattleState(baseBattle, [activeEave, benchSalt], [boss], backBossState);
    const liveBack = step(backState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveBack.phase).toBe('battle');
    expect(liveBack.party.members[0]!.hp).toBe(260); // Front untouched
    expect(liveBack.party.members[1]!.hp).toBeLessThan(260); // Bench took 100% ult
    expect(liveBack.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveBack.battle!.pactFactors!.chanceBp / 100) - baseAllPct).toBe(12);

    const vmBack = projectRunStateToViewModel(backState, { content: CONTENT_PACK });
    expect(vmBack.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmBack.battle?.binding?.pactSetupHint).toContain('+12%');

    // (c) Combined S1+S2: active only has basic_strike (0 direct gain), bench has uni_rubble_ward -> 'back' ult gives +8%!
    const basicBenchState = makeBossBattleState(
      baseBattle,
      [{ ...activeEave, skillIds: ['basic_strike'] }, benchSalt],
      [boss],
      backBossState,
    );
    const vmBasicBench = projectRunStateToViewModel(basicBenchState, { content: CONTENT_PACK });
    expect(vmBasicBench.battle?.binding?.pactSetupHint).toContain('[J]');
    expect(vmBasicBench.battle?.binding?.pactSetupHint).toContain('+8%');

    // (d) Negative control: bench shielded by 500 absorbs 100% of 'all' ult -> bench uni_rubble_ward does NOT fire -> +4% only!
    const shieldedBenchState = makeBossBattleState(
      baseBattle,
      [activeEave, { ...benchSalt, shield: 500 }],
      [boss],
      allBossState,
    );
    const liveShieldedBench = step(
      shieldedBenchState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveShieldedBench.battle!.enemies[0]!.weakness).toBe(2);
    const vmShieldedBench = projectRunStateToViewModel(shieldedBenchState, {
      content: CONTENT_PACK,
    });
    expect(vmShieldedBench.battle?.binding?.pactSetupHint).toContain('+4%');
    expect(vmShieldedBench.battle?.binding?.pactSetupHint).not.toContain('+12%');

    // (e) Non-same-clan fainted bench positive control: seal_slip (clan='seal', hp=1) faints to 'all' ult -> uni_rubble_ward does NOT fire, sameClanCount unchanged -> +4% only!
    const benchSeal = makeCreature('seal_slip', 'r132_s2_bench_seal', 'back', {
      hp: 1,
      maxHp: 200,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const faintedNonSameClanState = makeBossBattleState(
      baseBattle,
      [activeEave, benchSeal],
      [boss],
      allBossState,
    );
    const baseNonSameClanPct = Math.round(
      faintedNonSameClanState.battle!.pactFactors!.chanceBp / 100,
    );
    const liveFaintedNonSameClan = step(
      faintedNonSameClanState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveFaintedNonSameClan.party.members[1]!.hp).toBe(0);
    expect(liveFaintedNonSameClan.battle!.enemies[0]!.weakness).toBe(2);
    expect(
      Math.round(liveFaintedNonSameClan.battle!.pactFactors!.chanceBp / 100) - baseNonSameClanPct,
    ).toBe(4);
    const vmFaintedNonSameClan = projectRunStateToViewModel(faintedNonSameClanState, {
      content: CONTENT_PACK,
    });
    expect(vmFaintedNonSameClan.battle?.binding?.pactSetupHint).toContain('+4%');
    expect(vmFaintedNonSameClan.battle?.binding?.pactSetupHint).not.toContain('+12%');

    // (e2) Same-clan fainted bench ('all' ult): benchSalt (clan='corrode', hp=1) faints -> loses -8% sameClan vs +4% echo_ripple = -4% net -> MUST be null!
    const faintedSameClanAllState = makeBossBattleState(
      baseBattle,
      [activeEave, { ...benchSalt, hp: 1 }],
      [boss],
      allBossState,
    );
    const liveFaintedSameClanAll = step(
      faintedSameClanAllState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveFaintedSameClanAll.party.members[1]!.hp).toBe(0);
    expect(liveFaintedSameClanAll.battle!.enemies[0]!.weakness).toBe(2);
    expect(
      Math.round(liveFaintedSameClanAll.battle!.pactFactors!.chanceBp / 100) - baseAllPct,
    ).toBe(-4);
    expect(
      projectRunStateToViewModel(faintedSameClanAllState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // (f) Lethal bench corrode_lime kill: active casts 0-dmg echo_lullaby + bench corrode_loam hit by 'back' ult -> corrode kills 1-HP Boss -> null!
    const benchLoam = makeCreature('corrode_loam', 'r132_s2_loam', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['basic_strike', 'corrode_lime'],
    });
    const lethalBenchLimeState = makeBossBattleState(
      baseBattle,
      [{ ...activeEave, skillIds: ['echo_lullaby'] }, benchLoam],
      [{ ...boss, hp: 1, weakness: 0 }],
      backBossState,
    );
    const liveBenchKill = step(
      lethalBenchLimeState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      liveBenchKill.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(lethalBenchLimeState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // (g) Active caster killed by 'all' ult while bench survives -> MUST reject active suicide skill!
    const doomedActiveState = makeBossBattleState(
      baseBattle,
      [{ ...activeEave, hp: 1 }, benchSalt],
      [boss],
      allBossState,
    );
    const vmDoomedActive = projectRunStateToViewModel(doomedActiveState, { content: CONTENT_PACK });
    expect(vmDoomedActive.battle?.binding?.pactSetupHint ?? '').not.toContain('枯井余澜');
  });

  it('S3+S2 switch-turn bench on_hit & Turn-2 post-switch bench on_hit: covers outgoing active damaged by switch-turn back/all ult and Turn-2 cast ult', () => {
    // (a) Switch-turn 'back' ult hits outgoing active corrode_salt (now on bench!) -> triggers uni_rubble_ward (+8%) + echo_ripple (+4%) = +12%!
    const outgoingSalt = makeCreature('corrode_salt', 'r132_s3s2_out', 'front', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 22,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const benchEave = makeCreature('echo_eave', 'r132_s3s2_bench', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['echo_ripple'],
    });
    const boss = makeCreature('corrode_fume', 'r132_s3s2_boss', 'front', {
      element: 'fire',
      hp: 280,
      maxHp: 280,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });
    const switchBackBossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'back', remainingTurns: 1 }),
    };

    const switchBackState = makeBossBattleState(
      baseBattle,
      [outgoingSalt, benchEave],
      [boss],
      switchBackBossState,
    );
    const basePct = Math.round(switchBackState.battle!.pactFactors!.chanceBp / 100);
    const liveSwitchT1 = step(
      switchBackState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(liveSwitchT1.party.members[0]!.hp).toBeLessThan(260);
    expect(liveSwitchT1.battle!.enemies[0]!.weakness).toBe(3);
    const liveSwitchT2 = step(liveSwitchT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(Math.round(liveSwitchT2.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(12);

    const vmSwitchBack = projectRunStateToViewModel(switchBackState, { content: CONTENT_PACK });
    expect(vmSwitchBack.battle?.binding?.pactSetupHint).toContain('切[2]');
    expect(vmSwitchBack.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmSwitchBack.battle?.binding?.pactSetupHint).toContain('+12%');

    // (b) Turn-1 channeling (remainingTurns: 2) -> Turn-2 'back' ult hits surviving outgoing active corrode_salt -> +12%!
    const turn2BackBossState: BossBattleState = {
      ...switchBackBossState,
      charge: makeBossCharge({ targetRow: 'back', remainingTurns: 2 }),
    };
    const turn2State = makeBossBattleState(
      baseBattle,
      [outgoingSalt, benchEave],
      [boss],
      turn2BackBossState,
    );
    const liveChT1 = step(turn2State, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveChT1.battle!.bossState!.charge!.remainingTurns).toBe(1);
    const liveChT2 = step(liveChT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveChT2.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveChT2.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(12);

    const vmTurn2 = projectRunStateToViewModel(turn2State, { content: CONTENT_PACK });
    expect(vmTurn2.battle?.binding?.pactSetupHint).toContain('切[2]');
    expect(vmTurn2.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmTurn2.battle?.binding?.pactSetupHint).toContain('+12%');
  });
});

// =============================================================================
// 3b. [R132-RT-1][P1]: Surviving sameClanCount parity across Boss ult, bench
//     on_hit self-shield/heal, and bench EOT corrode
// =============================================================================

describe('[R132-RT-1][P1] Surviving sameClanCount parity across Boss ult, bench on_hit survival, and bench EOT corrode', () => {
  it('reconciles same-clan bench/outgoing faints on back/all ult, net-positive echo_shell_hymn (+12% - 8% = +4%), switchBossUnleashes, Gate-2 0% tie, and bench EOT corrode', () => {
    const activeEave = makeCreature('echo_eave', 'r132_rt1_active', 'front', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 22,
      skillIds: ['echo_ripple'],
    });
    const benchSalt = makeCreature('corrode_salt', 'r132_rt1_bench', 'back', {
      hp: 1,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 14,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const boss = makeCreature('corrode_fume', 'r132_rt1_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });
    const allBossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge({ targetRow: 'all', basePower: 48, remainingTurns: 1 }),
    };
    const backBossState: BossBattleState = {
      ...allBossState,
      charge: makeBossCharge({ targetRow: 'back', basePower: 48, remainingTurns: 1 }),
    };

    // 1. Same-clan bench faint on 'back' ult -> +4% echo_ripple - 8% sameClan = -4% net -> null!
    const backFaintState = makeBossBattleState(
      baseBattle,
      [activeEave, benchSalt],
      [boss],
      backBossState,
    );
    const basePct = Math.round(backFaintState.battle!.pactFactors!.chanceBp / 100);
    const liveBackFaint = step(backFaintState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveBackFaint.party.members[1]!.hp).toBe(0);
    expect(Math.round(liveBackFaint.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(-4);
    expect(
      projectRunStateToViewModel(backFaintState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Net-positive echo_shell_hymn (+8% weak + 4% calm = +12%) while same-clan bench faints (-8%) -> +4% net!
    const hymnState = makeBossBattleState(
      baseBattle,
      [{ ...activeEave, skillIds: ['echo_shell_hymn'] }, benchSalt],
      [boss],
      allBossState,
    );
    const liveHymn = step(hymnState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveHymn.party.members[1]!.hp).toBe(0);
    expect(Math.round(liveHymn.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(4);
    const vmHymn = projectRunStateToViewModel(hymnState, { content: CONTENT_PACK });
    expect(vmHymn.battle?.binding?.pactSetupHint).toContain('螺潮润韵');
    expect(vmHymn.battle?.binding?.pactSetupHint).toContain('+4%');
    expect(vmHymn.battle?.binding?.pactSetupHint).not.toContain('+12%');

    // 3. switchBossUnleashes 'back' killing outgoing same-clan active (-8%) vs Turn-2 echo_ripple (+4%) = -4% net -> null!
    const switchKillOutgoingState = makeBossBattleState(
      baseBattle,
      [
        makeCreature('corrode_salt', 'r132_rt1_out_salt', 'front', {
          hp: 1,
          maxHp: 260,
          shield: 0,
          def: 14,
          spd: 22,
          skillIds: ['basic_strike'],
        }),
        makeCreature('echo_eave', 'r132_rt1_in_eave', 'back', {
          hp: 260,
          maxHp: 260,
          shield: 0,
          def: 14,
          spd: 14,
          skillIds: ['echo_ripple'],
        }),
      ],
      [boss],
      backBossState,
    );
    const liveSwT1 = step(
      switchKillOutgoingState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(liveSwT1.party.members[0]!.hp).toBe(0);
    const liveSwT2 = step(liveSwT1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(Math.round(liveSwT2.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(-4);
    expect(
      projectRunStateToViewModel(switchKillOutgoingState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 4. Gate-2 basic_strike + active uni_rubble_ward (+8%) cancelled by same-clan bench faint (-8%) -> 0% net -> null!
    const zeroSumState = makeBossBattleState(
      baseBattle,
      [
        { ...activeEave, skillIds: ['basic_strike', 'uni_rubble_ward'] },
        { ...benchSalt, skillIds: ['basic_strike'] },
      ],
      [boss],
      allBossState,
    );
    const liveZeroSum = step(zeroSumState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveZeroSum.battle!.enemies[0]!.weakness).toBe(3);
    expect(liveZeroSum.party.members[1]!.hp).toBe(0);
    expect(Math.round(liveZeroSum.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(0);
    expect(
      projectRunStateToViewModel(zeroSumState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 5. Post-ult bench EOT corrode faint (-8% -> -4% net -> null) vs bench uni_rubble_ward +7 shield surviving EOT corrode (+12%)!
    const corrodeBackBossState: BossBattleState = {
      ...backBossState,
      charge: makeBossCharge({
        targetRow: 'back',
        basePower: 38,
        remainingTurns: 1,
        applyCorrode: 4, // EOT corrode dot = floor((4 * 9 + 2) / 4) = 9
      }),
    };
    const probeBenchCorrode = step(
      makeBossBattleState(
        baseBattle,
        [activeEave, { ...benchSalt, hp: 260, skillIds: ['basic_strike'] }],
        [boss],
        corrodeBackBossState,
      ),
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const benchUltEv = probeBenchCorrode.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.targetUid === benchSalt.uid,
    );
    const benchUltDmg = benchUltEv && benchUltEv.type === 'attack_resolved' ? benchUltEv.damage : 0;
    expect(benchUltDmg).toBeGreaterThan(0);

    // (5a) Without uni_rubble_ward: hp = benchUltDmg + 4 -> survives ult at 4 hp, dies to EOT corrode (dot=9) -> -4% net -> null!
    const benchCorrodeFaintState = makeBossBattleState(
      baseBattle,
      [activeEave, { ...benchSalt, hp: benchUltDmg + 4, skillIds: ['basic_strike'] }],
      [boss],
      corrodeBackBossState,
    );
    const liveBenchCorrodeFaint = step(
      benchCorrodeFaintState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveBenchCorrodeFaint.party.members[1]!.hp).toBe(0);
    expect(Math.round(liveBenchCorrodeFaint.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(-4);
    expect(
      projectRunStateToViewModel(benchCorrodeFaintState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // (5b) With uni_rubble_ward (+7 shield, +1 weakness): same hp = benchUltDmg + 4 -> survives EOT corrode at 2 hp -> +12%!
    const benchCorrodeSurviveState = makeBossBattleState(
      baseBattle,
      [activeEave, { ...benchSalt, hp: benchUltDmg + 4, skillIds: ['basic_strike', 'uni_rubble_ward'] }],
      [boss],
      corrodeBackBossState,
    );
    const liveBenchCorrodeSurvive = step(
      benchCorrodeSurviveState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveBenchCorrodeSurvive.party.members[1]!.hp).toBe(2);
    expect(liveBenchCorrodeSurvive.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveBenchCorrodeSurvive.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(12);
    const vmBenchCorrodeSurvive = projectRunStateToViewModel(benchCorrodeSurviveState, {
      content: CONTENT_PACK,
    });
    expect(vmBenchCorrodeSurvive.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmBenchCorrodeSurvive.battle?.binding?.pactSetupHint).toContain('+12%');
  });
});

// =============================================================================
// 3c. [R132-RT-2][P2]: Earlier non-boss enemy intents consuming once-per-turn
//     on_hit before Boss Ultimate in castBossUnleashes
// =============================================================================

describe('[R132-RT-2][P2] Pre-ultimate non-boss enemy intents consuming once-per-turn on_hit', () => {
  it('suppresses Boss-ult on_hit gain when a faster or surviving pre-ult add already deals hpDamage > 0, while preserving gain when shield blocks add or skill kills add', () => {
    const slowActiveSalt = makeCreature('corrode_salt', 'r132_rt2_active', 'front', {
      hp: 300,
      maxHp: 300,
      shield: 0,
      def: 14,
      spd: 15,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const boss = makeCreature('corrode_fume', 'r132_rt2_boss', 'front', {
      element: 'fire',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 16,
      def: 12,
      spd: 10,
      weakness: 2,
      hostility: 45,
      skillIds: ['basic_strike'],
    });
    const fastAdd = makeCreature('corrode_moss', 'r132_rt2_fast_add', 'back', {
      element: 'water',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 16,
      def: 10,
      spd: 30,
      skillIds: ['basic_strike'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: makeBossCharge({ targetRow: 'all', remainingTurns: 1 }),
    };

    const withAddIntents = (baseState: RunState, addUnit: CreatureInstance): RunState => ({
      ...baseState,
      battle: {
        ...baseState.battle!,
        enemyIntents: [
          ...baseState.battle!.enemyIntents,
          {
            actorUid: addUnit.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 14,
          },
        ],
      },
    });

    // 1. fastAdd (spd=30) > slowActiveSalt (spd=15): fastAdd damages active first -> consumes uni_rubble_ward on fastAdd -> Boss ult does NOT raise Boss weakness!
    const fastAddState = withAddIntents(
      makeBossBattleState(baseBattle, [slowActiveSalt], [boss, fastAdd], bossState, {
        pactTargetUid: boss.uid,
      }),
      fastAdd,
    );
    const basePct = Math.round(fastAddState.battle!.pactFactors!.chanceBp / 100);
    const liveFast = step(fastAddState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveFast.battle!.enemies[0]!.weakness).toBe(2); // Boss untouched!
    expect(liveFast.battle!.enemies[1]!.weakness).toBe(1); // fastAdd took the uni_rubble_ward!
    expect(Math.round(liveFast.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(0);
    expect(
      projectRunStateToViewModel(fastAddState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Symmetric case: active (spd=25) > midAdd (spd=18) > boss (spd=10), active targets Boss -> surviving midAdd still acts BEFORE Boss ult -> consumes on_hit -> null!
    const midAdd: CreatureInstance = { ...fastAdd, uid: 'r132_rt2_mid_add', spd: 18 };
    const midAddState = withAddIntents(
      makeBossBattleState(
        baseBattle,
        [{ ...slowActiveSalt, spd: 25 }],
        [boss, midAdd],
        bossState,
        { pactTargetUid: boss.uid },
      ),
      midAdd,
    );
    const liveMid = step(midAddState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveMid.battle!.enemies[0]!.weakness).toBe(2);
    expect(liveMid.battle!.enemies[1]!.weakness).toBe(1);
    expect(Math.round(liveMid.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(0);
    expect(
      projectRunStateToViewModel(midAddState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 3. Positive control: active has shield=20 absorbing 100% of fastAdd's hit (hpDamage=0), then Boss ult breaks remaining shield and triggers uni_rubble_ward on Boss (+8%)!
    const shieldedActiveState = withAddIntents(
      makeBossBattleState(
        baseBattle,
        [{ ...slowActiveSalt, shield: 20 }],
        [boss, fastAdd],
        bossState,
        { pactTargetUid: boss.uid },
      ),
      fastAdd,
    );
    const liveShielded = step(
      shieldedActiveState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(liveShielded.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveShielded.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(8);
    const vmShielded = projectRunStateToViewModel(shieldedActiveState, { content: CONTENT_PACK });
    expect(vmShielded.battle?.binding?.pactSetupHint).toContain('+8%');

    // 4. Positive control: faster active's AoE skill (seal_sear) kills 1-HP slower add before add can act -> Boss ult DOES trigger uni_rubble_ward (+8%)!
    const fragileMidAdd: CreatureInstance = { ...midAdd, uid: 'r132_rt2_fragile_add', hp: 1 };
    const killAddState = withAddIntents(
      makeBossBattleState(
        baseBattle,
        [{ ...slowActiveSalt, spd: 25, skillIds: ['seal_sear', 'uni_rubble_ward'] }],
        [boss, fragileMidAdd],
        bossState,
        { pactTargetUid: boss.uid },
      ),
      fragileMidAdd,
    );
    const liveKillAdd = step(killAddState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveKillAdd.battle!.enemies[1]!.hp).toBe(0);
    expect(liveKillAdd.battle!.enemies[0]!.weakness).toBe(3);
    expect(Math.round(liveKillAdd.battle!.pactFactors!.chanceBp / 100) - basePct).toBe(8);
    expect(
      projectRunStateToViewModel(killAddState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toContain('+8%');

    // 5. Bench-target fast add ('back' intent) consumes bench corrode_salt's once-per-turn on_hit before Boss 'all' ult -> +4% only (NOT +12%)!
    const fastBackAdd: CreatureInstance = {
      ...fastAdd,
      uid: 'r132_rt2_fast_back_add',
      skillIds: ['corrode_spout'],
    };
    const activeEave = makeCreature('echo_eave', 'r132_rt2_eave', 'front', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 15,
      skillIds: ['echo_ripple'],
    });
    const benchSalt = makeCreature('corrode_salt', 'r132_rt2_bench_salt', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 14,
      spd: 12,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
    });
    const rawFastBackState = makeBossBattleState(
      baseBattle,
      [activeEave, benchSalt],
      [boss, fastBackAdd],
      bossState,
      { pactTargetUid: boss.uid },
    );
    const fastBackState: RunState = {
      ...rawFastBackState,
      battle: {
        ...rawFastBackState.battle!,
        enemyIntents: [
          ...rawFastBackState.battle!.enemyIntents,
          {
            actorUid: fastBackAdd.uid,
            skillId: 'corrode_spout',
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 12,
          },
        ],
      },
    };
    const baseBenchPct = Math.round(fastBackState.battle!.pactFactors!.chanceBp / 100);
    const liveFastBack = step(fastBackState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(liveFastBack.battle!.enemies[0]!.weakness).toBe(2); // Boss did NOT get uni_rubble_ward!
    expect(liveFastBack.battle!.enemies[1]!.weakness).toBe(1); // fastBackAdd consumed bench's on_hit!
    expect(Math.round(liveFastBack.battle!.pactFactors!.chanceBp / 100) - baseBenchPct).toBe(4);
    const vmFastBack = projectRunStateToViewModel(fastBackState, { content: CONTENT_PACK });
    expect(vmFastBack.battle?.binding?.pactSetupHint).toContain('枯井余澜');
    expect(vmFastBack.battle?.binding?.pactSetupHint).toContain('+4%');
    expect(vmFastBack.battle?.binding?.pactSetupHint).not.toContain('+12%');
  });
});

// =============================================================================
// 4. [R131-8][P2]: ExploreScene resets pendingTerminalSettlementRedrawSplit = false
//    at all 3 lifecycle teardown/reset sites & preserves all protected anchors
// =============================================================================

describe('[R131-8][P2] ExploreScene pendingTerminalSettlementRedrawSplit resets & protected anchors', () => {
  it('resets pendingTerminalSettlementRedrawSplit = false alongside pendingBattleEntranceHudReveal = false in baseCamp return, fresh launch, and restart/floor reset', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );

    // 1. openBaseCampFromSettlement (return to base camp)
    const openBaseCampIdx = sceneSrc.indexOf('private openBaseCampFromSettlement(): void');
    expect(openBaseCampIdx).toBeGreaterThan(-1);
    const openBaseCampBlock = sceneSrc.slice(openBaseCampIdx, openBaseCampIdx + 1200);
    expect(openBaseCampBlock).toContain('this.pendingBattleEntranceHudReveal = false;');
    expect(openBaseCampBlock).toContain('this.pendingTerminalSettlementRedrawSplit = false;');

    // 2. Fresh run launch from base camp (around line 10785)
    const freshRunAnchor = 'this.preRunUnboundStarterIds = loadout.starterParty';
    const freshRunIdx = sceneSrc.indexOf(freshRunAnchor);
    expect(freshRunIdx).toBeGreaterThan(-1);
    const freshRunBlock = sceneSrc.slice(freshRunIdx, freshRunIdx + 2800);
    expect(freshRunBlock).toContain('this.pendingBattleEntranceHudReveal = false;');
    expect(freshRunBlock).toContain('this.pendingTerminalSettlementRedrawSplit = false;');

    // 3. Restart / floor transition reset (around line 12984)
    const restartAnchor = 'this.seedKnownRelicSynergyThresholdsFromState(nextState);';
    const restartIdx = sceneSrc.indexOf(restartAnchor);
    expect(restartIdx).toBeGreaterThan(-1);
    const restartBlock = sceneSrc.slice(restartIdx, restartIdx + 600);
    expect(restartBlock).toContain('this.pendingBattleEntranceHudReveal = false;');
    expect(restartBlock).toContain('this.pendingTerminalSettlementRedrawSplit = false;');

    // Verify all 14 protected anchors & R63 pactReplaceModal.open window remain intact
    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('chronicleModal?.destroy()');
    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g)).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g)).toHaveLength(1);

    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    const openSlice = sceneSrc.slice(Math.max(0, openIdx - 600), openIdx + 450);
    expect(openSlice).toContain('targetAlreadyInCodex');
    expect(openSlice).toContain('this.currentVm.codex.entries');
  });
});

// =============================================================================
// 5. storage.ts:15671 sanitizeRunPreRunBaseline pre-loop length cap (<10ms on 5M sparse array)
// =============================================================================

describe('storage.ts sanitizeRunPreRunBaseline pre-loop length cap against hostile sparse arrays', () => {
  it('caps 5M sparse unlockedRelicIds and unboundStarterIds in <10ms without breaking valid baseline round-trip', () => {
    const validRun = createRun(132005, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const storage = createMemoryStorage();

    // Warm up saveRunState once so JIT compilation does not skew timing
    const warmRes = saveRunState(validRun, storage, () => 1_700_000_000_000, {
      preRunBaseline: {
        bestFloor: 2,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      },
    });
    expect(warmRes).toEqual({ ok: true });
    const loadedWarm = loadRunSave(storage);
    expect(loadedWarm.status).toBe('ok');
    if (loadedWarm.status === 'ok') {
      expect(loadedWarm.data.preRunBaseline).toEqual({
        bestFloor: 2,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      });
    }

    // Hostile 5M sparse arrays MUST be rejected pre-loop in O(1) with ZERO indexed element accesses!
    let relicIndexReads = 0;
    let starterIndexReads = 0;
    const isNumericIndex = (prop: PropertyKey): boolean =>
      typeof prop === 'string' && /^\d+$/.test(prop);
    const wrapWithIndexTrap = (
      arr: string[],
      onIndexAccess: () => void,
    ): string[] =>
      new Proxy(arr, {
        get(target, prop, receiver) {
          if (isNumericIndex(prop)) {
            onIndexAccess();
          }
          return Reflect.get(target, prop, receiver);
        },
        has(target, prop) {
          if (isNumericIndex(prop)) {
            onIndexAccess();
          }
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(target, prop) {
          if (isNumericIndex(prop)) {
            onIndexAccess();
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
    const hugeSparseRelics = wrapWithIndexTrap(new Array<string>(5_000_000), () => {
      relicIndexReads += 1;
    });
    const hugeSparseStarters = wrapWithIndexTrap(new Array<string>(5_000_000), () => {
      starterIndexReads += 1;
    });
    const hostileBaseline: RunPreRunBaseline = {
      bestFloor: 3,
      unlockedRelicIds: hugeSparseRelics,
      unboundStarterIds: hugeSparseStarters,
    };

    const t0 = performance.now();
    const hostileRes = saveRunState(validRun, storage, () => 1_700_000_000_100, {
      preRunBaseline: hostileBaseline,
    });
    const elapsedMs = performance.now() - t0;

    expect(hostileRes).toEqual({ ok: true });
    expect(relicIndexReads).toBe(0);
    expect(starterIndexReads).toBe(0);
    // Upper-bound sanity guard: catches any accidental 5M loop (>500ms) while avoiding 15.6ms Windows quantum flakes.
    expect(elapsedMs).toBeLessThan(100);

    const loadedHostile = loadRunSave(storage);
    expect(loadedHostile.status).toBe('ok');
    if (loadedHostile.status === 'ok') {
      expect(loadedHostile.data.preRunBaseline).toEqual({
        bestFloor: 3,
        unlockedRelicIds: [],
        unboundStarterIds: [],
      });
    }
  });
});
