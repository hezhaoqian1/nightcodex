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
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
  seed = 22101,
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

function getVulnStacks(unit: CreatureInstance | undefined): number {
  if (!unit) return 0;
  return unit.statuses.reduce((sum, st) => (st.id === 'vulnerable' ? sum + st.stacks : sum), 0);
}

// =============================================================================
// R22 #1 [P1]: Switch-turn boss interrupt protectedBossVuln parity
// =============================================================================

function buildBossSwitchInterruptVulnState(params: {
  readonly bossHp: number;
  readonly bossShield?: number;
  readonly bossInitialVuln?: number;
  readonly bossCorrode?: number;
  readonly bossChargeLock?: number;
  readonly bossCharge?: BossChargeState | null;
  readonly leadPendingEcho?: number;
  readonly benchPendingEcho?: number;
}): RunState {
  const base = enterFirstBattle(22101, [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ]);
  const bossStatuses: CreatureInstance['statuses'][number][] = [];
  if ((params.bossInitialVuln ?? 0) > 0) {
    bossStatuses.push({ id: 'vulnerable', stacks: params.bossInitialVuln!, duration: 0 });
  }
  if ((params.bossCorrode ?? 0) > 0) {
    bossStatuses.push({ id: 'corrode', stacks: params.bossCorrode!, duration: 0 });
  }
  if ((params.bossChargeLock ?? 0) > 0) {
    bossStatuses.push({ id: 'charge_lock', stacks: params.bossChargeLock!, duration: 0 });
  }
  const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r22', 'front', {
    element: 'water',
    hp: params.bossHp,
    maxHp: 200,
    shield: params.bossShield ?? 10,
    atk: 12,
    def: 10,
    spd: 6,
    weakness: 0,
    hostility: 44,
    skillIds: ['corrode_spore'],
    statuses: bossStatuses,
  });
  const activeLead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
    hp: 150,
    maxHp: 150,
    shield: 30,
    atk: 12,
    def: 20,
    spd: 22,
    charge: 0,
    skillIds: ['corrode_dissolve'],
    statuses:
      (params.leadPendingEcho ?? 0) > 0
        ? [{ id: 'pending_echo', stacks: params.leadPendingEcho!, duration: 0 }]
        : [],
  });
  // Bench corrode_silt with atk=40 casting uni_night_tide (power=17, water vs water neutral, def=10):
  // - vuln=0 (1.00x) -> 34 dmg
  // - vuln=1 (1.12x) -> 38 dmg
  // - vuln=2 (1.24x) -> 43 dmg
  // - vuln=3 (1.36x) -> 47 dmg
  const benchSilt = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
    hp: 140,
    maxHp: 140,
    shield: 30,
    atk: 40,
    def: 18,
    spd: 24,
    charge: 2,
    skillIds: ['uni_night_tide'],
    statuses:
      (params.benchPendingEcho ?? 0) > 0
        ? [{ id: 'pending_echo', stacks: params.benchPendingEcho!, duration: 0 }]
        : [],
  });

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
      turn: 4,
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
        turnsSinceCharge: 0,
        summonCount: 1,
        charge:
          params.bossCharge !== undefined
            ? params.bossCharge
            : makeBossChargeFromSpec('f3_abyss', 2, 2),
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

describe('R22 #1 [P1]: switch-turn boss interrupt protectedBossVuln parity in computePactSetupHint', () => {
  it('rejects lethal bench uni_night_tide when outgoing pending_echo interrupts boss charge (protected vulnerable=2 kills boss next turn, while buggy decayed vulnerable=1 would not)', () => {
    // Switch turn: outgoing pending_echo=15 breaks 10 shield + 5 hp, shield_break backlash=40 -> 45 dmg total.
    // Starting boss hp=85 -> 40 hp left with protected vulnerable=2 (NOT decayed to 1!).
    // Next turn uni_night_tide deals 42 dmg at vulnerable=2 (kills 40 hp boss!), vs 38 dmg at vulnerable=1.
    const lethalState = buildBossSwitchInterruptVulnState({
      bossHp: 85,
      bossShield: 10,
      leadPendingEcho: 15,
    });

    const afterSwitch = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(40);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'boss_f3_abyss_r22',
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('keeps pactSetupHint on surviving control (boss survives next turn even at protected vulnerable=2)', () => {
    // Starting boss hp=105 -> 60 hp left with vulnerable=2 -> uni_night_tide deals 43 -> survives at 17 hp!
    const survivingState = buildBossSwitchInterruptVulnState({
      bossHp: 105,
      bossShield: 10,
      leadPendingEcho: 15,
    });

    const afterSwitch = step(
      survivingState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(60);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterCast?.hp).toBe(17);
    expect(bossAfterCast?.weakness).toBe(3);
    expect(afterCast.battle?.pactFactors.chanceBp).toBe(3200); // 32% vs 8% -> +24%

    const vm = projectRunStateToViewModel(survivingState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+24%)');
    assertCleanPlayerCopy(hint, 'R22 #1 surviving switch-interrupt control');
  });

  it('rejects lethal bench uni_night_tide when player EOT pending_echo interrupts boss charge (playerEotInterrupt protected vulnerable=2)', () => {
    // Lead has no echo; bench enters with pending_echo=15, which discharges at switch-turn EOT ->
    // breaks 10 shield (+5 hp) -> shield_break backlash 40 dmg + protected vulnerable=2 (NOT decayed!).
    const lethalEotState = buildBossSwitchInterruptVulnState({
      bossHp: 85,
      bossShield: 10,
      leadPendingEcho: 0,
      benchPendingEcho: 15,
    });

    const afterSwitch = step(
      lethalEotState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.phase).toBe('battle');
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(40);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');

    const vm = projectRunStateToViewModel(lethalEotState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('still decays unprotected boss vulnerable by 1 when no charge interrupt occurs on switch turn', () => {
    // Boss has vulnerable=1 (unprotected) and charge=null, hp=36, shield=0.
    // On switch turn EOT: unprotected vulnerable decays 1 -> 0 (1.00x).
    // Next turn uni_night_tide deals 34 dmg (34 < 36, boss survives at 2 hp!), vs 38 dmg if falsely protected!
    const unprotectedState = buildBossSwitchInterruptVulnState({
      bossHp: 36,
      bossShield: 0,
      bossInitialVuln: 1,
      bossCharge: null,
      leadPendingEcho: 0,
    });

    const afterSwitch = step(
      unprotectedState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(36);
    expect(getVulnStacks(bossAfterSwitch)).toBe(0);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.battle?.enemies[0]?.hp).toBe(2);

    const vm = projectRunStateToViewModel(unprotectedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
    assertCleanPlayerCopy(hint, 'R22 #1 unprotected vulnerable decay control');
  });

  it('decays excess unprotected vulnerable while preserving protected stacks (initial vuln=1 + interrupt +2 -> 3 decays to max(2, min(3,2))=2, NOT 3)', () => {
    // Boss starts with vulnerable=1 (unprotected), hp=90, shield=10.
    // Switch interrupt adds +2 protected vuln -> total 3 -> EOT decays 1 unprotected stack -> 2 stacks remain (43 dmg, NOT 47 dmg!).
    // Remaining hp after switch = 90 - 45 = 45 -> survives 43 dmg at 2 hp (would die at 47 dmg if all 3 stacks were over-protected!).
    const partialState = buildBossSwitchInterruptVulnState({
      bossHp: 90,
      bossShield: 10,
      bossInitialVuln: 1,
      leadPendingEcho: 15,
    });

    const afterSwitch = step(partialState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(45);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterCast?.hp).toBe(2);

    const vm = projectRunStateToViewModel(partialState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+24%)');
    assertCleanPlayerCopy(hint, 'R22 #1 partial protected vulnerable decay control');
  });
});

// =============================================================================
// R22 #2 [P1]: Boss-Defeated Escort Collapse (shield=0, vulnerable>=2) parity
// =============================================================================

function buildBossDefeatedEscortCollapseState(params: {
  readonly bossHp: number;
  readonly escortHp: number;
  readonly escortShield: number;
  readonly escortInitialVuln?: number;
  readonly leadPendingEcho?: number;
}): RunState {
  const base = enterFirstBattle(22202, [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_silt' },
  ]);
  const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_collapse', 'front', {
    element: 'water',
    hp: params.bossHp,
    maxHp: 200,
    shield: 0,
    atk: 12,
    def: 16,
    spd: 6,
    weakness: 0,
    hostility: 44,
    skillIds: ['corrode_spore'],
  });
  // Surviving escort corrode_moss (wood vs water uni_night_tide -> disadvantage? Wait: water -> wood is neutral!
  // Let's make escort element='water' so uni_night_tide is exact neutral 1.00x -> 34 dmg @ vuln=0, 42 dmg @ vuln=2!)
  const escort = makeCreature('corrode_moss', 'escort_moss_r22', params.bossHp > 0 ? 'back' : 'front', {
    element: 'water',
    hp: params.escortHp,
    maxHp: 120,
    shield: params.escortShield,
    atk: 10,
    def: 10,
    spd: 6,
    weakness: 0,
    hostility: 36,
    skillIds: ['corrode_spore'],
    statuses:
      (params.escortInitialVuln ?? 0) > 0
        ? [{ id: 'vulnerable', stacks: params.escortInitialVuln!, duration: 0 }]
        : [],
  });

  const activeLead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
    hp: 150,
    maxHp: 150,
    shield: 30,
    atk: 12,
    def: 20,
    spd: 22,
    charge: 0,
    skillIds: ['corrode_dissolve'],
    statuses:
      (params.leadPendingEcho ?? 0) > 0
        ? [{ id: 'pending_echo', stacks: params.leadPendingEcho!, duration: 0 }]
        : [],
  });
  const benchSilt = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
    hp: 140,
    maxHp: 140,
    shield: 30,
    atk: 40,
    def: 18,
    spd: 24,
    charge: 2,
    skillIds: ['uni_night_tide'],
  });

  // corrode_moss: baseBp=2800 (or pack value), condition shield_broken met via brokenEnemyUids.
  // Set hostility=54 so current chance is well below 55% (e.g. 2800 + 800 - 2700 = 900bp = 9%).
  const escortWithHostility: CreatureInstance = { ...escort, hostility: 54 };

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
      turn: 4,
      isBoss: true,
      encounterId: 'enc_f3_boss_abyss',
      pactTargetUid: escortWithHostility.uid,
      brokenEnemyUids: [boss.uid, escortWithHostility.uid],
      enemyShieldBroken: true,
      enemies: [boss, escortWithHostility],
      enemyIntents: [
        ...(params.bossHp > 0
          ? [
              {
                actorUid: boss.uid,
                skillId: 'corrode_spore',
                targetSide: 'player' as const,
                targetRow: 'front' as const,
                estimatedDamage: 10,
              },
            ]
          : []),
        {
          actorUid: escortWithHostility.uid,
          skillId: 'corrode_spore',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 8,
        },
      ],
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: null,
      },
      pactFactors: {
        weakness: 0,
        sameClanCount: 1,
        hostility: 54,
        bondCondition: { kind: 'shield_broken' },
        chanceBp: 900,
        conditionMet: true,
        breakdown: {
          baseBp: 2800,
          weaknessBp: 0,
          sameClanBp: 800,
          hostilityPenaltyBp: 2700,
        },
      },
    },
  };
}

describe('R22 #2 [P1]: Boss-Defeated Escort Collapse (shield=0, vulnerable>=2) in computePactSetupHint', () => {
  it('rejects lethal bench uni_night_tide when boss is already slain (hp=0) and switch-turn EOT collapses escort (shield 20->0, vulnerable 0->2)', () => {
    // Escort has shield=20, hp=38, vulnerable=0.
    // Without collapse: 34 dmg leaves 20+38-34=24 hp (false-positive hint!).
    // With collapse at switch-turn EOT: shield=0, vulnerable=2 -> uni_night_tide deals 42 >= 38 (kills escort!).
    const state = buildBossDefeatedEscortCollapseState({
      bossHp: 0,
      escortHp: 38,
      escortShield: 20,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r22');
    expect(escortAfterSwitch?.shield).toBe(0);
    expect(getVulnStacks(escortAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'escort_moss_r22',
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('rejects lethal bench uni_night_tide when boss is already slain and escort has shield=0, vulnerable=0 (proves vulnerable>=2 collapse is applied)', () => {
    // Escort has shield=0, hp=38, vulnerable=0:
    // Without vulnerable>=2: 34 dmg < 38 hp (survives!).
    // With vulnerable>=2: 42 dmg >= 38 hp (kills escort!).
    const state = buildBossDefeatedEscortCollapseState({
      bossHp: 0,
      escortHp: 38,
      escortShield: 0,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r22');
    expect(escortAfterSwitch?.shield).toBe(0);
    expect(getVulnStacks(escortAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('rejects lethal bench uni_night_tide when boss dies DURING the bench-switch turn (outgoing pending_echo slays boss -> EOT collapses escort)', () => {
    // Boss starts alive at hp=5 (front); outgoing lead pending_echo=10 kills boss on switch ->
    // switch-turn EOT triggers Escort Collapse on surviving escort (shield 20->0, vulnerable 0->2) ->
    // next turn uni_night_tide deals 42 >= 38 -> kills escort!
    const state = buildBossDefeatedEscortCollapseState({
      bossHp: 5,
      escortHp: 38,
      escortShield: 20,
      leadPendingEcho: 10,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(
      afterSwitch.lastEvents.some(
        (ev) =>
          ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'boss_f3_abyss_collapse',
      ),
    ).toBe(true);
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r22');
    expect(escortAfterSwitch?.shield).toBe(0);
    expect(getVulnStacks(escortAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('keeps pactSetupHint on surviving escort control even after Escort Collapse (shield=0, vulnerable=2)', () => {
    // Escort has hp=60, shield=20 -> after collapse (shield=0, vulnerable=2), 43 < 60 -> survives at 17 hp!
    const survivingState = buildBossDefeatedEscortCollapseState({
      bossHp: 0,
      escortHp: 60,
      escortShield: 20,
    });

    const afterSwitch = step(
      survivingState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r22');
    expect(escortAfterSwitch?.shield).toBe(0);
    expect(getVulnStacks(escortAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const escortAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'escort_moss_r22');
    expect(escortAfterCast?.hp).toBe(17);
    expect(escortAfterCast?.weakness).toBe(1);

    const vm = projectRunStateToViewModel(survivingState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
    assertCleanPlayerCopy(hint, 'R22 #2 surviving escort after collapse control');
  });
});

describe('[R106-1][P1]: enemyEotInterrupt defers boss transient decay (charge_lock & backlash vulnerable) to match combat.ts', () => {
  it('protects backlash vulnerable applied by enemy corrode shield-break interrupt and decays charge_lock after interrupt', () => {
    // Boss starts with shield=3, corrode=2 (deals 6 -> breaks shield 3 + deals 3 HP dmg),
    // charge_lock=1, vulnerable=0, hp=65 (maxHp=200), phase 2 charging with shield_break + backlashDamageBp=1000 (-20 HP) + backlashVulnerable=2.
    // On switch-turn EOT: corrode breaks shield (hp 65->62) -> enemyEotInterrupt runs BEFORE boss transient decay
    // (backlash hp 62->42, vulnerable 0->2 protected) -> deferred boss decay drops charge_lock 1->0 while preserving vulnerable=2.
    // Next turn uni_night_tide at vulnerable=2 deals 43 >= 42 -> lethal! pactSetupHint must be null.
    const charge = {
      ...makeBossChargeFromSpec('f3_abyss', 2, 2),
      interruptKinds: ['shield_break'] as BossChargeState['interruptKinds'],
      backlashDamageBp: 1000,
      backlashWeakness: 0,
      backlashVulnerable: 2,
    };
    const lethalState = buildBossSwitchInterruptVulnState({
      bossHp: 65,
      bossShield: 3,
      bossInitialVuln: 0,
      bossCorrode: 2,
      bossChargeLock: 1,
      bossCharge: charge,
    });

    const afterSwitch = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(42);
    expect(bossAfterSwitch?.shield).toBe(0);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);
    expect(
      bossAfterSwitch?.statuses.find((st) => st.id === 'charge_lock')?.stacks ?? 0,
    ).toBe(0);
    expect(afterSwitch.battle?.bossState?.charge).toBeNull();

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');

    const vmLethal = projectRunStateToViewModel(lethalState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmLethal.battle?.binding?.pactSetupHint).toBeNull();

    // Non-lethal control: bossHp=85 -> after corrode (-3) and backlash (-20) => 62 HP (corrode 2->1);
    // next turn uni_night_tide at vulnerable=2 deals 43 and EOT corrode=1 ticks for 4 (15 HP left, survives) -> keeps hint!
    const safeState = buildBossSwitchInterruptVulnState({
      bossHp: 85,
      bossShield: 3,
      bossInitialVuln: 0,
      bossCorrode: 2,
      bossChargeLock: 1,
      bossCharge: charge,
    });
    const safeAfterSwitch = step(safeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const safeAfterCast = step(
      safeAfterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(safeAfterCast.phase).toBe('battle');
    expect(safeAfterCast.battle?.enemies[0]?.hp).toBe(15);

    const vmSafe = projectRunStateToViewModel(safeState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const safeHint = vmSafe.battle?.binding?.pactSetupHint ?? '';
    expect(safeHint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
    assertCleanPlayerCopy(safeHint, '[R106-1] safe enemyEotInterrupt control');
  });

  it('matches combat.ts when boss has vulnerable=2 pre-corrode and enemyEotInterrupt adds backlashVulnerable=1 (decay runs after interrupt)', () => {
    // Boss starts with vulnerable=2, shield=3, corrode=2, hp=65, backlashVulnerable=1.
    // Combat: 2 + 1 = 3 (protected=1) -> deferred decay max(3-1, 1) = 2 -> next turn uni_night_tide deals 43 >= 42 -> lethal!
    const charge = {
      ...makeBossChargeFromSpec('f3_abyss', 2, 2),
      interruptKinds: ['shield_break'] as BossChargeState['interruptKinds'],
      backlashDamageBp: 1000,
      backlashWeakness: 0,
      backlashVulnerable: 1,
    };
    const state = buildBossSwitchInterruptVulnState({
      bossHp: 65,
      bossShield: 3,
      bossInitialVuln: 2,
      bossCorrode: 2,
      bossCharge: charge,
    });
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'boss_f3_abyss_r22');
    expect(bossAfterSwitch?.hp).toBe(42);
    expect(getVulnStacks(bossAfterSwitch)).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('explore');

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });
});
