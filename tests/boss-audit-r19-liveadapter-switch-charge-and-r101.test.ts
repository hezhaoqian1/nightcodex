import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossChargeState,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function enterFirstBattle(
  seed = 15101,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ],
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Array<'up' | 'down' | 'left' | 'right'> = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const stepDir of dirs) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, stepDir.dir] });
      }
    }
  }
  for (const dir of route) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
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
    shield: sp.startingShield ?? 0,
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

function makeBossChargeFromSpec(
  archetypeId: 'f3_abyss' | 'f3_kiln' | 'f3_fume' | 'f5_warden_brazier' | 'f5_abyss_fume',
  phase: 1 | 2 | 3,
  remainingTurns = 2,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const ch = spec.phaseCharges[phase]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns,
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
  };
}

function buildAbyssSwitchChargeState(params: {
  readonly bossHp: number;
  readonly turnsSinceCharge: number;
  readonly turn?: number;
  readonly charge?: BossChargeState | null;
}): RunState {
  const base = enterFirstBattle(15101, [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ]);
  const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r19', 'front', {
    element: 'water',
    hp: params.bossHp,
    maxHp: 200,
    shield: 0,
    atk: 12,
    def: 18,
    spd: 6,
    weakness: 0,
    hostility: 44,
    skillIds: ['corrode_spore'],
  });
  const activeLead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
    hp: 150,
    maxHp: 150,
    shield: 30,
    atk: 12,
    def: 20,
    spd: 22,
    charge: 2,
    skillIds: ['ember_kindle'],
  });
  const benchSilt = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
    hp: 140,
    maxHp: 140,
    shield: 30,
    atk: 14,
    def: 18,
    spd: 24,
    charge: 2,
    skillIds: ['uni_night_tide'],
  });

  // corrode_abyss: baseBp=2200, sameClanCount=1 (bench corrode_silt -> +800), hostility=44 (-2200), weak=0 -> 800bp (8%)
  return {
    ...base,
    floor: 3,
    floorHostility: 0,
    party: {
      ...base.party,
      activeIndex: 0,
      members: [activeLead, benchSilt],
    },
    battle: {
      ...base.battle!,
      turn: params.turn ?? 4,
      isBoss: true,
      encounterId: 'enc_f3_boss_abyss',
      pactTargetUid: boss.uid,
      brokenEnemyUids: [boss.uid],
      enemyShieldBroken: true,
      enemies: [boss],
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'corrode_spore',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
      ],
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: params.turnsSinceCharge,
        summonCount: 1,
        charge: params.charge ?? null,
      },
      pactFactors: {
        weakness: 0,
        sameClanCount: 1,
        hostility: 44,
        bondCondition: { kind: 'shield_broken' },
        chanceBp: 800,
        conditionMet: true,
        breakdown: {
          baseBp: 2200,
          weaknessBp: 0,
          sameClanBp: 800,
          hostilityPenaltyBp: 2200,
        },
      },
    },
  };
}

// =============================================================================
// Fix 1 (R19 #1 [P1]): computePactSetupHint simulates advanceBossTurnEnd
// fresh-charge start on living bench-switch turns
// =============================================================================

describe('R19 #1 [P1]: computePactSetupHint simulates advanceBossTurnEnd fresh-charge start on bench-switch turns', () => {
  it('rejects lethal bench corrode_silt uni_night_tide on low-vitality f3_abyss P2 (hp=25/200, charge=null, turnsSinceCharge=1)', () => {
    const state = buildAbyssSwitchChargeState({
      bossHp: 25,
      turnsSinceCharge: 1,
      turn: 4,
    });

    // Real step() verification: switch to bench corrode_silt -> Turn 4 EOT starts abyss_deluge charge (+30 shield),
    // then next turn uni_night_tide interrupts via charge_lock -> 40 backlash kills the 25-vitality boss!
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.charge?.ultimateId).toBe('abyss_deluge');
    expect(afterSwitch.battle?.enemies[0]?.shield).toBe(30);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'charge_lock',
      ),
    ).toBe(true);
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'boss_f3_abyss_r19',
      ),
    ).toBe(true);
    expect(afterCast.phase).toBe('explore');

    // Coach MUST see the switch-EOT fresh charge start + 40 lethal backlash and reject uni_night_tide!
    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('projects accurate +24% (not +8%) on surviving f3_abyss P2 (hp=120/200, charge=null, turnsSinceCharge=1), matching real step()', () => {
    const state = buildAbyssSwitchChargeState({
      bossHp: 120,
      turnsSinceCharge: 1,
      turn: 4,
    });

    // Real step() verification: switch -> EOT charge starts -> uni_night_tide interrupts -> +1 skill + +2 backlash weakness = +24%!
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.battle?.bossState?.charge?.ultimateId).toBe('abyss_deluge');
    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.battle?.enemies[0]?.hp).toBe(80);
    expect(afterCast.battle?.enemies[0]?.weakness).toBe(3);
    expect(afterCast.battle?.pactFactors.chanceBp).toBe(3200); // 32% vs initial 8% -> +24%

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+24%)');
    assertCleanPlayerCopy(hint, 'R19 #1 surviving switch-EOT fresh charge +24%');
  });

  it('does NOT falsely trigger charge start on non-charge-starting turn (turnsSinceCharge=0, chargeCadenceTurns=2)', () => {
    const lowState = buildAbyssSwitchChargeState({
      bossHp: 25,
      turnsSinceCharge: 0,
      turn: 4,
    });
    const survivingState = buildAbyssSwitchChargeState({
      bossHp: 120,
      turnsSinceCharge: 0,
      turn: 4,
    });

    // Real step() verification: Turn 4 EOT increments turnsSinceCharge 0 -> 1 (< cadence 2), NO charge starts!
    const afterLowSwitch = step(lowState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLowSwitch.battle?.bossState?.charge).toBeNull();
    expect(afterLowSwitch.battle?.bossState?.turnsSinceCharge).toBe(1);
    const afterLowCast = step(
      afterLowSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterLowCast.phase).toBe('battle');
    expect(afterLowCast.battle?.enemies[0]?.hp).toBeGreaterThan(0);
    expect(afterLowCast.battle?.enemies[0]?.weakness).toBe(1);
    expect(afterLowCast.battle?.pactFactors.chanceBp).toBe(1600); // 16% vs 8% -> +8%

    const lowVm = projectRunStateToViewModel(lowState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(lowVm.battle?.binding?.pactSetupHint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');

    const survivingVm = projectRunStateToViewModel(survivingState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(survivingVm.battle?.binding?.pactSetupHint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
  });

  it('handles unleashed remainingTurns=1 charge on switch turn (resets turnsSinceCharge 0->1: no re-charge on turn 4, starts fresh charge on firstChargeTurn=1)', () => {
    // Turn 4: remainingTurns=1 unleashes before EOT -> turnsSinceCharge resets 0 -> EOT increments to 1 < 2 -> NO fresh charge!
    const unleashTurn4State = buildAbyssSwitchChargeState({
      bossHp: 120,
      turnsSinceCharge: 5, // stale high counter must be reset to 0 by unleash!
      turn: 4,
      charge: makeBossChargeFromSpec('f3_abyss', 2, 1),
    });
    const afterSwitchT4 = step(
      unleashTurn4State,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchT4.phase).toBe('battle');
    expect(afterSwitchT4.battle?.bossState?.charge).toBeNull();
    expect(afterSwitchT4.battle?.bossState?.turnsSinceCharge).toBe(1);

    const vmT4 = projectRunStateToViewModel(unleashTurn4State, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmT4.battle?.binding?.pactSetupHint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');

    // Turn 1 (firstChargeTurn=1): even after unleash resets turnsSinceCharge 0->1, safeTurn === firstChargeTurn starts fresh charge!
    const unleashTurn1State = buildAbyssSwitchChargeState({
      bossHp: 120,
      turnsSinceCharge: 0,
      turn: 1,
      charge: makeBossChargeFromSpec('f3_abyss', 2, 1),
    });
    const afterSwitchT1 = step(
      unleashTurn1State,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchT1.phase).toBe('battle');
    expect(afterSwitchT1.battle?.bossState?.charge?.ultimateId).toBe('abyss_deluge');

    const vmT1 = projectRunStateToViewModel(unleashTurn1State, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmT1.battle?.binding?.pactSetupHint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+24%)');
  });

  it('applies fresh-charge chargeShieldGain on bench switch so post-switch shield-break interrupt and shield clamping match real step()', () => {
    const base = buildAbyssSwitchChargeState({
      bossHp: 120,
      turnsSinceCharge: 1,
      turn: 4,
    });
    // Replace bench corrode_silt skill with pure-damage ember_kindle (0 weakness, 0 calm, 0 charge_lock) and enough atk to break the 30 chargeShieldGain.
    const heavyBench = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      element: 'water',
      hp: 140,
      maxHp: 140,
      shield: 30,
      atk: 80,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['ember_kindle'],
    });
    const state: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [base.party.members[0]!, heavyBench],
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.battle?.enemies[0]?.shield).toBe(30);
    expect(afterSwitch.battle?.bossState?.charge?.ultimateId).toBe('abyss_deluge');

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    expect(afterCast.battle?.enemies[0]?.weakness).toBe(2);
    expect(afterCast.battle?.pactFactors.chanceBp).toBe(2400); // 24% vs 8% -> +16%

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBe('提契：切[2]淤蚀兽→[J]挑灯引薪 (+16%)');
    assertCleanPlayerCopy(
      vm.battle?.binding?.pactSetupHint ?? '',
      'R19 #1 switch chargeShieldGain shield_break +16%',
    );
  });
});

// =============================================================================
// Fix 2 ([R101-3][P2]): formatLatestWhisper multi-phase boss_charge_interrupted
// interruptPhaseFallback
// =============================================================================

describe('R101-3 [P2]: formatLatestWhisper resolves multi-phase legacy boss_charge_interrupted ultimate name via interruptPhaseFallback', () => {
  it('resolves Phase 2 ultimate name when legacy boss_charge_interrupted (omitting .phase) occurs after P1->P2 (single-phase & interleaved double-phase)', () => {
    const base = enterFirstBattle(15101);

    // Case A: Single-phase P1->P2 followed by a Phase-2 charge start and legacy interrupt omitting .phase on f5_abyss_fume
    // Phase 1 = 双瘴狙渊, Phase 2 = 冥渊覆潮, Phase 3 = 破晓毒渊
    const singlePostPhaseFume: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_charge_started',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'water',
        remainingTurns: 2,
        shieldGained: 40,
        interruptKinds: ['counter_element', 'shield_break'],
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 24,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        // intentionally omit .phase (legacy event)
      },
    ];
    const singleFumeLine =
      projectRunStateToViewModel(
        { ...base, tick: 101, lastEvents: singlePostPhaseFume },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(singleFumeLine).toContain('冥渊覆潮');
    expect(singleFumeLine).not.toContain('双瘴狙渊');
    assertCleanPlayerCopy(singleFumeLine, 'R101-3 f5_abyss_fume post-P1->P2 charge+legacy interrupt');

    // Case A-control: Simultaneous single-phase P1->P2 + legacy interrupt WITHOUT a post-phase boss_charge_started
    // preserves the pre-transition Phase 1 ultimate name (matches boss-stage-render simultaneous interrupt contract).
    const simultaneousCarriedInterruptFume: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 24,
        weaknessApplied: 2,
        vulnerableApplied: 0,
      },
    ];
    const simultaneousCarriedLine =
      projectRunStateToViewModel(
        { ...base, tick: 1010, lastEvents: simultaneousCarriedInterruptFume },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(simultaneousCarriedLine).toContain('双瘴狙渊');
    expect(simultaneousCarriedLine).not.toContain('冥渊覆潮');
    assertCleanPlayerCopy(
      simultaneousCarriedLine,
      'R101-3 simultaneous P1->P2 + legacy interrupt without new charge preserves P1 name',
    );

    // Case B: Interleaved double-phase P1->P2 -> legacy interrupt (no .phase) -> P2->P3 on f5_abyss_fume
    const interleavedFume: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'shield_break',
        selfDamage: 28,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        // intentionally omit .phase (legacy event)
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_charge_started',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        remainingTurns: 2,
        shieldGained: 44,
        interruptKinds: ['counter_element', 'shield_break'],
      },
    ];
    const interleavedFumeLine =
      projectRunStateToViewModel(
        { ...base, tick: 102, lastEvents: interleavedFume },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(interleavedFumeLine).toContain('二阶打断「冥渊覆潮」');
    expect(interleavedFumeLine).not.toContain('双瘴狙渊');
    assertCleanPlayerCopy(interleavedFumeLine, 'R101-3 f5_abyss_fume interleaved legacy interrupt');

    // Case C: Same interleaved double-phase check on f5_warden_brazier
    // Phase 1 = 熔铜镇压, Phase 2 = 焚渊赤炉, Phase 3 = 破晓熔灾
    const interleavedBrazier: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_r101',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 7,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_brazier_r101',
        ultimateId: 'brazier_cataclysm',
        reason: 'counter_element',
        selfDamage: 22,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        // intentionally omit .phase (legacy event)
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_r101',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 36,
        spdDelta: 2,
      },
    ];
    const interleavedBrazierLine =
      projectRunStateToViewModel(
        { ...base, tick: 103, lastEvents: interleavedBrazier },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(interleavedBrazierLine).toContain('入二阶打断「焚渊赤炉」');
    expect(interleavedBrazierLine).not.toContain('熔铜镇压');
    assertCleanPlayerCopy(
      interleavedBrazierLine,
      'R101-3 f5_warden_brazier interleaved legacy interrupt',
    );

    // Case D: Legacy interrupt BEFORE P1->P2 still resolves Phase 1 ultimate name!
    const prePhaseBrazier: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_brazier_r101',
        ultimateId: 'brazier_cataclysm',
        reason: 'shield_break',
        selfDamage: 16,
        weaknessApplied: 2,
        vulnerableApplied: 1,
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_r101',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 7,
      },
    ];
    const prePhaseLine =
      projectRunStateToViewModel(
        { ...base, tick: 104, lastEvents: prePhaseBrazier },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(prePhaseLine).toContain('熔铜镇压');
    expect(prePhaseLine).not.toContain('焚渊赤炉');
    assertCleanPlayerCopy(prePhaseLine, 'R101-3 pre-phase legacy interrupt keeps P1 name');

    // Case E: Legacy interrupt AFTER double-phase P1->P2 -> P2->P3 resolves Phase 3 ultimate name in both whisper & eventLog!
    const postDoublePhaseFume: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_fume_r101',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_fume_r101',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 20,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        // intentionally omit .phase (legacy event)
      },
    ];
    const postDoubleVm = projectRunStateToViewModel(
      { ...base, tick: 105, lastEvents: postDoublePhaseFume },
      { content: CONTENT_PACK },
    );
    const postDoubleLine = postDoubleVm.latestEventLine ?? '';
    expect(postDoubleLine).toContain('破晓毒渊');
    expect(postDoubleLine).not.toContain('双瘴狙渊');
    expect(postDoubleLine).not.toContain('冥渊覆潮');
    assertCleanPlayerCopy(postDoubleLine, 'R101-3 post-double-phase legacy interrupt resolves P3');
  });
});

// =============================================================================
// Fix 3 ([R101-4][P2]): computePactSetupHint EOT interrupt pre-check includes
// pre-existing corrode & pendingEchoBeforeCast
// =============================================================================

describe('R101-4 [P2]: computePactSetupHint EOT interrupt pre-check covers pre-existing corrode & pendingEchoBeforeCast', () => {
  it('simulates EOT shield_break from pre-existing boss corrode for a 0-weakness/0-corrode/0-echo skill (counts surviving +16% backlash weakness AND rejects lethal backlash)', () => {
    const base = enterFirstBattle(15101, [{ speciesId: 'ember_candle' }]);
    const buildCorrodeShieldBreakState = (bossHp: number): RunState => {
      const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_corrode_eot', 'front', {
        element: 'water',
        hp: bossHp,
        maxHp: 200,
        shield: 17,
        atk: 10,
        def: 14,
        spd: 5,
        weakness: 0,
        hostility: 44,
        statuses: [{ id: 'corrode', stacks: 2, duration: 0 }], // EOT corrode deals 2*3 = 6 shield damage!
        skillIds: ['corrode_spore'],
      });
      // ember_kindle: fire element (not counter to water), power 15 (~12 dmg vs shield 17 -> leaves ~5 shield -> EOT corrode 6 breaks shield!),
      // applies 0 weakness, 0 calm, 0 corrode, 0 pending_echo!
      const lead = makeCreature('ember_candle', base.party.members[0]!.uid, 'front', {
        element: 'fire',
        hp: 140,
        maxHp: 140,
        shield: 20,
        atk: 14,
        def: 16,
        spd: 22,
        charge: 2,
        skillIds: ['ember_kindle'],
      });
      return {
        ...base,
        floor: 3,
        floorHostility: 0,
        party: { ...base.party, activeIndex: 0, members: [lead] },
        battle: {
          ...base.battle!,
          turn: 5,
          isBoss: true,
          encounterId: 'enc_f3_boss_abyss',
          pactTargetUid: boss.uid,
          brokenEnemyUids: [boss.uid],
          enemyShieldBroken: true,
          enemies: [boss],
          bossState: {
            archetypeId: 'f3_abyss',
            bossUid: boss.uid,
            phase: 2,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 1,
            charge: makeBossChargeFromSpec('f3_abyss', 2, 2),
          },
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 44,
            bondCondition: { kind: 'shield_broken' },
            chanceBp: 500,
            conditionMet: true,
            breakdown: {
              baseBp: 2200,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 2200,
            },
          },
        },
      };
    };

    // Surviving HP (120/200): real step() breaks shield via pre-existing corrode at EOT -> +2 backlash weakness -> +16%
    const survivingState = buildCorrodeShieldBreakState(120);
    const afterSurviving = step(
      survivingState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterSurviving.phase).toBe('battle');
    const corrodeDotIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode',
    );
    const shieldBreakIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === 'boss_f3_abyss_corrode_eot',
    );
    const interruptIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
    );
    // Proof that shield break happened AT EOT via pre-existing corrode (NOT directly during skill cast)
    expect(corrodeDotIdx).toBeGreaterThanOrEqual(0);
    expect(shieldBreakIdx).toBeGreaterThan(corrodeDotIdx);
    expect(interruptIdx).toBeGreaterThan(shieldBreakIdx);
    expect(afterSurviving.battle?.enemies[0]?.weakness).toBe(2);
    // base 2200 - hostility 2200 + weakness 1600 = 1600bp (16% vs clamped 5% -> +11%)
    expect(afterSurviving.battle?.pactFactors.chanceBp).toBe(1600);

    const survivingVm = projectRunStateToViewModel(survivingState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const survivingHint = survivingVm.battle?.binding?.pactSetupHint ?? '';
    expect(survivingHint).toBe('提契：[J]挑灯引薪 (+11%)');
    assertCleanPlayerCopy(survivingHint, 'R101-4 pre-existing corrode EOT shield_break surviving');

    // Lethal HP (25/200): EOT corrode shield_break triggers 40 backlash -> KILLS boss!
    const lethalState = buildCorrodeShieldBreakState(25);
    const afterLethal = step(
      lethalState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterLethal.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    expect(afterLethal.phase).toBe('explore');

    const lethalVm = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(lethalVm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('simulates EOT clear_adds from pre-existing pendingEchoBeforeCast for a 0-weakness/0-corrode/0-echo skill (counts surviving backlash weakness AND rejects lethal backlash)', () => {
    const base = enterFirstBattle(15101, [{ speciesId: 'seal_stele' }]);
    const buildPendingEchoClearAddsState = (bossHp: number): RunState => {
      // Front escort (slot 0) takes ember_altar_ash (enemy_all earth, power 8 -> ~7 dmg, 0 weak/corrode/echo) AND EOT pending_echo (12 dmg)!
      // Escort has 16 hp -> survives skill (~9 hp left), dies to pre-existing pending_echo at EOT -> triggers clear_adds interrupt on f3_fume P2!
      const escort = makeCreature('corrode_moss', 'add_front_moss_r101', 'front', {
        element: 'fire',
        hp: 16,
        maxHp: 40,
        shield: 0,
        atk: 8,
        def: 10,
        spd: 4,
        skillIds: ['seal_etch'],
      });
      const fumeBoss = makeCreature('corrode_fume', 'boss_f3_fume_echo_eot', 'back', {
        element: 'fire',
        hp: bossHp,
        maxHp: 200,
        shield: 20,
        atk: 10,
        def: 14,
        spd: 5,
        weakness: 0,
        hostility: 30,
        skillIds: ['corrode_haze'],
      });
      const lead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
        element: 'earth',
        hp: 160,
        maxHp: 160,
        shield: 30,
        atk: 14,
        def: 18,
        spd: 22,
        charge: 2,
        statuses: [{ id: 'pending_echo', stacks: 12, duration: 0 }],
        skillIds: ['ember_altar_ash'],
      });
      return {
        ...base,
        floor: 3,
        floorHostility: 0,
        party: { ...base.party, activeIndex: 0, members: [lead] },
        battle: {
          ...base.battle!,
          turn: 5,
          isBoss: true,
          encounterId: 'enc_f3_boss_fume',
          pactTargetUid: fumeBoss.uid,
          brokenEnemyUids: [fumeBoss.uid],
          enemyShieldBroken: true,
          enemies: [escort, fumeBoss],
          bossState: {
            archetypeId: 'f3_fume',
            bossUid: fumeBoss.uid,
            phase: 2,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 1,
            charge: makeBossChargeFromSpec('f3_fume', 2, 2), // clear_adds backlash = floor(200*1400/10000) = 28, +2 weakness
          },
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 30,
            bondCondition: { kind: 'shield_broken' },
            chanceBp: 700, // base 2200 - hostility 1500 = 700bp (7%)
            conditionMet: true,
            breakdown: {
              baseBp: 2200,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 1500,
            },
          },
        },
      };
    };

    // Surviving HP (120/200): real step() clears escort via pre-existing pending_echo at EOT -> clear_adds +2 weakness -> +16%!
    const survivingState = buildPendingEchoClearAddsState(120);
    const afterSurviving = step(
      survivingState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSurviving.phase).toBe('battle');
    const echoIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
    );
    const escortFaintIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'unit_fainted' && ev.uid === 'add_front_moss_r101',
    );
    const clearAddsInterruptIdx = afterSurviving.lastEvents.findIndex(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
    );
    // Proof that escort died AT EOT via pre-existing pending_echo (NOT directly during skill cast)
    expect(echoIdx).toBeGreaterThanOrEqual(0);
    expect(escortFaintIdx).toBeGreaterThan(echoIdx);
    expect(clearAddsInterruptIdx).toBeGreaterThan(escortFaintIdx);
    const livingBoss = afterSurviving.battle?.enemies.find(
      (e) => e.uid === 'boss_f3_fume_echo_eot',
    );
    expect(livingBoss?.hp).toBe(92); // 120 - 28 backlash
    expect(livingBoss?.weakness).toBe(2);
    expect(afterSurviving.battle?.pactFactors.chanceBp).toBe(2300); // 700 + 1600 = 2300bp (23% vs 7% -> +16%)

    const survivingVm = projectRunStateToViewModel(survivingState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const survivingHint = survivingVm.battle?.binding?.pactSetupHint ?? '';
    expect(survivingHint).toBe('提契：[J]封坛蕴火 (+16%)');
    assertCleanPlayerCopy(survivingHint, 'R101-4 pre-existing pendingEcho EOT clear_adds surviving');

    // Lethal HP (20/200): EOT clear_adds triggers 28 backlash -> KILLS boss!
    const lethalState = buildPendingEchoClearAddsState(20);
    const afterLethal = step(
      lethalState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      afterLethal.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(afterLethal.phase).toBe('explore');

    const lethalVm = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(lethalVm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('[R21 P2] f5_abyss_fume P2/P3 Turn-1 turnsSinceCharge=0 omits firstChargeTurn: matches step() with no hallucinated fresh charge or +16% backlash hint', () => {
    const base = enterFirstBattle(15101, [
      { speciesId: 'seal_stele' },
      { speciesId: 'corrode_mercury' },
    ]);
    for (const phase of [2, 3] as const) {
      const bossElement = phase === 2 ? 'water' : 'wood';
      const benchElement = phase === 2 ? 'earth' : 'metal';
      const boss = makeCreature('corrode_fume', `boss_f5_fume_p${phase}_t1`, 'front', {
        element: bossElement,
        hp: phase === 2 ? 120 : 80,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 16,
        spd: 5,
        weakness: 2, // corrode_fume bondCondition = min_weakness >= 2 -> conditionMet=true
        hostility: 45,
        skillIds: ['corrode_spore'],
      });
      const lead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
        element: 'earth',
        hp: 160,
        maxHp: 160,
        shield: 30,
        atk: 12,
        def: 16,
        spd: 14,
        skillIds: ['ember_kindle'],
      });
      // Bench ally has corrode_amalgam (metal -> counter-element to Phase 3 wood, applies 0 weakness).
      // If liveAdapter spuriously sets firstChargeTurn: 1 on f5_abyss_fume[3], bench switch on Turn 1
      // hallucinates a fresh charge start -> corrode_amalgam hallucinates a counter_element interrupt
      // granting +2 backlash weakness (+16% pact hint)! In real step(), no charge starts -> hint MUST be null.
      const bench = makeCreature('corrode_mercury', base.party.members[1]!.uid, 'back', {
        element: benchElement,
        hp: 160,
        maxHp: 160,
        shield: 30,
        atk: 10,
        def: 16,
        spd: 14,
        skillIds: ['corrode_amalgam'],
      });
      const state: RunState = {
        ...base,
        floor: 5,
        floorHostility: 0,
        party: { ...base.party, activeIndex: 0, members: [lead, bench] },
        battle: {
          ...base.battle!,
          isBoss: true,
          encounterId: 'enc_f5_boss_abyss_fume',
          pactTargetUid: boss.uid,
          brokenEnemyUids: [boss.uid],
          enemyShieldBroken: true,
          turn: 1,
          enemies: [boss],
          enemyIntents: [
            {
              actorUid: boss.uid,
              skillId: 'corrode_spore',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 10,
            },
          ],
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid: boss.uid,
            phase,
            maxPhases: 3,
            phaseThresholdsBp: [7000, 4500],
            turnsSinceCharge: 0,
            summonCount: 1,
            charge: null,
          },
          pactFactors: {
            weakness: 2,
            sameClanCount: 1,
            hostility: 45,
            bondCondition: { kind: 'min_weakness', value: 2 },
            chanceBp: 2350,
            conditionMet: true,
            breakdown: {
              baseBp: 2200,
              weaknessBp: 1600,
              sameClanBp: 800,
              hostilityPenaltyBp: 2250,
            },
          },
        },
      };

      // Real engine truth on Turn 1 switch: f5_abyss_fume P2/P3 has NO firstChargeTurn -> NO fresh charge, shield stays 0!
      const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterSwitch.battle?.bossState?.charge).toBeNull();
      expect(afterSwitch.battle?.bossState?.turnsSinceCharge).toBe(1);
      expect(afterSwitch.battle?.enemies[0]?.shield).toBe(0);
      expect(
        afterSwitch.lastEvents.some((ev) => ev.type === 'boss_charge_started'),
      ).toBe(false);

      // ViewModel pactSetupHint on final Phase 3 MUST be null (matching real engine: NO hallucinated +16% counter_element interrupt!)
      if (phase === 3) {
        const vm = projectRunStateToViewModel(state, {
          content: CONTENT_PACK,
          selectedTargetIndex: 0,
        });
        expect(
          vm.battle?.binding?.pactSetupHint ?? null,
          'f5_abyss_fume P3 Turn-1 switch must NOT hallucinate a fresh charge counter_element interrupt (+16%)',
        ).toBeNull();
      }
    }

    // Direct source parity lock: BOSS_CARRIED_CHARGE_PREVIEWS.f5_abyss_fume phase 2 & 3 must omit firstChargeTurn (only phase 1 has firstChargeTurn: 1)
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    const previewTableMatch = adapterSrc.match(/const BOSS_CARRIED_CHARGE_PREVIEWS[\s\S]*?f5_abyss_fume:\s*\{([\s\S]*?)\n  \},\n\};/);
    expect(previewTableMatch).not.toBeNull();
    const firstChargeMatches = previewTableMatch![1]!.match(/\bfirstChargeTurn\s*:/g) ?? [];
    expect(firstChargeMatches).toHaveLength(1);
  });
});

// =============================================================================
// Step 4: Static Redline Scan on src/ui/liveAdapter.ts
// =============================================================================

describe('Static redline compliance on src/ui/liveAdapter.ts', () => {
  it('enforces zero deep sim imports, zero Math.random, zero type-escape pragmas, zero slang, and zero English stat abbrevs', () => {
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    expect(adapterSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(adapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(ENG_STAT_RE);
    expect(adapterSrc).not.toMatch(FALSE_OPTION_B_HP_RE);
  });
});
