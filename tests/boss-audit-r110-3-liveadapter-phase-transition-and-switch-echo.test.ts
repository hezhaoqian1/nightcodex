import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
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

function makeBossChargeFromSpec(
  archetypeId: BossArchetypeId,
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

function getStatusStacksLocal(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  return unit.statuses.reduce((sum, st) => (st.id === statusId ? sum + st.stacks : sum), 0);
}

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

const baseBattle = startRealBattle(110301);

// =============================================================================
// 1. 3-enemy boss fight fallbackAllShield (+10) on living escorts
//    (both !triggered without charge AND with charge interrupt)
// =============================================================================

function buildThreeEnemyAbyssFallbackShieldState(params: {
  readonly escortHp: number;
  readonly bossShield?: number;
  readonly bossCharge?: BossChargeState | null;
  readonly leadPendingEcho: number;
}): RunState {
  const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r110_1', 'front', {
    element: 'water',
    hp: 105,
    maxHp: 200,
    shield: params.bossShield ?? 0,
    atk: 10,
    def: 18,
    spd: 6,
    weakness: 0,
    hostility: 44,
    skillIds: ['corrode_spore'],
  });
  // Pact target escort: water element so bench uni_night_tide (water, power 17, atk 40, def 10) deals exact 34 dmg.
  const escort1 = makeCreature('corrode_moss', 'escort_moss_r110_1', 'back', {
    element: 'water',
    hp: params.escortHp,
    maxHp: 120,
    shield: 0,
    atk: 8,
    def: 10,
    spd: 6,
    weakness: 0,
    hostility: 54,
    skillIds: ['corrode_spore'],
  });
  const escort2 = makeCreature('corrode_silt', 'escort_silt_r110_2', 'back', {
    element: 'water',
    hp: 90,
    maxHp: 90,
    shield: 0,
    atk: 8,
    def: 10,
    spd: 6,
    weakness: 0,
    hostility: 40,
    skillIds: ['corrode_spore'],
  });
  const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
    hp: 160,
    maxHp: 160,
    shield: 40,
    atk: 12,
    def: 20,
    spd: 22,
    charge: 0,
    skillIds: ['corrode_dissolve'],
    statuses: [{ id: 'pending_echo', stacks: params.leadPendingEcho, duration: 0 }],
  });
  const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
    hp: 150,
    maxHp: 150,
    shield: 40,
    atk: 40,
    def: 18,
    spd: 24,
    charge: 2,
    skillIds: ['uni_night_tide'],
  });
  const members = [activeLead, benchSilt];
  const enemies = [boss, escort1, escort2];
  const bossState = {
    archetypeId: 'f3_abyss' as const,
    bossUid: boss.uid,
    phase: 1 as const,
    maxPhases: 2 as const,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: params.bossCharge ?? null,
  };
  const enemyIntents = buildEnemyIntents(
    enemies,
    activeLead,
    4,
    CONTENT_PACK,
    {},
    members.length,
    members,
    10000,
    bossState,
  );
  return {
    ...baseBattle,
    floor: 3,
    floorHostility: 0,
    relics: [],
    party: {
      ...baseBattle.party,
      activeIndex: 0,
      members,
    },
    battle: {
      ...baseBattle.battle!,
      turn: 4,
      isBoss: true,
      encounterId: 'enc_f3_boss_abyss',
      pactTargetUid: escort1.uid,
      brokenEnemyUids: [escort1.uid],
      enemyShieldBroken: true,
      enemies,
      enemyIntents,
      bossState,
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

describe('R110-3 [P1] #1: 3-enemy boss phase transition grants +10 fallbackAllShield to living escorts', () => {
  it('1a (!triggered without charge): keeps safe uni_night_tide on 18-vitality back-row escort saved by +10 fallbackAllShield, matching live step()', () => {
    // Switch turn: lead pending_echo=10 drops boss 105 -> 100 (<= threshold 100) with charge=null (!triggered).
    // Boss transitions P1 -> P2 at 3 living enemies -> +10 fallbackAllShield on escort1 (18 + 10 = 28 > 21 back-row dmg).
    const state = buildThreeEnemyAbyssFallbackShieldState({
      escortHp: 18,
      bossShield: 0,
      bossCharge: null,
      leadPendingEcho: 10,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r110_1');
    expect(escortAfterSwitch?.shield).toBe(10);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const escortAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'escort_moss_r110_1');
    expect(escortAfterCast?.hp).toBe(7);
    expect(escortAfterCast?.weakness).toBe(1);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
    assertCleanPlayerCopy(hint, 'R110-3 1a fallbackAllShield no-charge');
  });

  it('1b (with charge interrupt): keeps safe uni_night_tide on 18-vitality back-row escort saved by +10 fallbackAllShield, matching live step()', () => {
    // Switch turn: lead pending_echo=15 breaks boss shield=10 and deals 5 dmg (105 -> 100), triggering shield_break interrupt
    // AND P1 -> P2 transition at 3 living enemies -> +10 fallbackAllShield on escort1 (18 + 10 = 28 > 21 back-row dmg).
    const state = buildThreeEnemyAbyssFallbackShieldState({
      escortHp: 18,
      bossShield: 10,
      bossCharge: makeBossChargeFromSpec('f3_abyss', 1, 2),
      leadPendingEcho: 15,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    const escortAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === 'escort_moss_r110_1');
    expect(escortAfterSwitch?.shield).toBe(10);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const escortAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'escort_moss_r110_1');
    expect(escortAfterCast?.hp).toBe(7);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+8%)');
    assertCleanPlayerCopy(hint, 'R110-3 1b fallbackAllShield interrupt');
  });

  it('1c (lethal control): still rejects uni_night_tide when 10-vitality back-row escort dies even with +10 fallbackAllShield (10 + 10 <= 21)', () => {
    const state = buildThreeEnemyAbyssFallbackShieldState({
      escortHp: 10,
      bossShield: 0,
      bossCharge: null,
      leadPendingEcho: 10,
    });

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const escortAfterCast = afterCast.battle?.enemies.find((e) => e.uid === 'escort_moss_r110_1');
    expect(escortAfterCast?.hp ?? 0).toBe(0);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });
});

// =============================================================================
// 2. Boss phase transition advances simBossPhase, shifts element, adds shieldGain
//    & defDelta, and drives simulateAdvanceBossTurnEndForPactHint with NEW phase
// =============================================================================

describe('R110-3 [P1] #2: boss phase transition element/shield/def/phase advance in computePactSetupHint', () => {
  it('2a (simBossPhase advance -> Turn-end NEW phase charge spec): f3_abyss P1->P2 starts P2 charge with charge_lock interrupt (+24%, not +8%)', () => {
    // Turn 1: f3_abyss P1 (firstChargeTurn=1: P1 only has ['shield_break'], while P2 has ['shield_break', 'counter_element', 'charge_lock']!).
    // Outgoing pending_echo=10 drops boss 105 -> 100 -> P1->P2 transition -> Turn 1 EOT starts P2 charge (charge_lock interruptible!).
    // Next turn bench corrode_silt uni_night_tide hits boss's 84 shield (no shield_break), but charge_lock interrupts P2 charge -> +2 backlash + +1 skill = +3 weakness (+24%)!
    const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r110_2a', 'front', {
      element: 'water',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 18,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['corrode_spore'],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 14,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['uni_night_tide'],
    });
    const bossState = {
      archetypeId: 'f3_abyss' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchSilt] },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          activeLead,
          1,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchSilt],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 44,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 400,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 800,
            hostilityPenaltyBp: 2200,
          },
        },
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    expect(afterSwitch.battle?.bossState?.charge?.interruptKinds).toContain('charge_lock');

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'charge_lock',
      ),
    ).toBe(true);
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfterCast?.weakness).toBe(3);
    expect(afterCast.battle?.pactFactors.chanceBp).toBe(3200); // 8% -> 32% (+24%)

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]夜泉敛气 (+24%)');
    assertCleanPlayerCopy(hint, 'R110-3 2a phase advance turn-end charge spec');
  });

  it('2b (element shift earth->fire + shieldGain 22 + defDelta +24): f3_kiln P1->P2 makes water corrode_miasma safe & counter-element interrupt (+24%)', () => {
    // f3_kiln P1 (element='earth', hp=105/200, shield=0, def=10, charge=kiln_inferno P1 rem=2).
    // Switch turn: outgoing pending_echo=10 drops boss 105->100 -> transitions P1->P2:
    // element shifts earth -> fire, shield=22, def=10->34, carried charge upgraded to P2 (rem 2->1 at EOT).
    // Next turn bench corrode_silt (atk=80) casts water corrode_miasma (power=19, weakness=1):
    // - Without shieldGain 22 & defDelta +24: atk=80 vs def=10 would deal huge dmg & water vs earth is NOT counter_element!
    // - With element=fire, shield=22, def=34: water vs fire is ADVANTAGE (counter_element interrupt!) -> survives AND +3 weakness (+24%)!
    const boss = makeCreature('ember_kiln', 'boss_f3_kiln_r110_2b', 'front', {
      element: 'earth',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['ember_kindle'],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 95,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['corrode_miasma'],
    });
    const bossState = {
      archetypeId: 'f3_kiln' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossChargeFromSpec('f3_kiln', 1, 2),
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchSilt] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          activeLead,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchSilt],
          10000,
          bossState,
        ),
        bossState,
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

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfterSwitch?.element).toBe('fire');
    expect(bossAfterSwitch?.shield).toBe(22);
    expect(bossAfterSwitch?.def).toBe(34);
    expect(afterSwitch.battle?.bossState?.charge?.remainingTurns).toBe(1);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === boss.uid);
    expect((bossAfterCast?.hp ?? 0) > 0).toBe(true);
    expect(bossAfterCast?.weakness).toBe(3);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    // baseBp 2200 - hostility 2200 = 0 (clamped to 500 = 5%). With +3 weakness (+2400): 0 + 2400 = 2400 (24%) -> +19%!
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]渊潮漫蚀 (+19%) · 遭克慎入');
    assertCleanPlayerCopy(hint, 'R110-3 2b kiln element shift + shield/def');
  });

  it('2c (chargeOnEnter: true): f5_abyss_fume P2->P3 starts Phase 3 charge immediately on Turn 4 EOT (+19%, not +3%)', () => {
    // f5_abyss_fume P2 (element='water', hp=95/200 -> P3 threshold 4500bp = 90, charge=null, turnsSinceCharge=0, turn=4).
    // Outgoing pending_echo=10 drops boss 95->90 -> transitions P2->P3: element='wood', shield=24, def+=18, chargeOnEnter=true (entryTurnsSinceCharge=1).
    // Turn 4 EOT advanceBossTurnEnd: 1+1=2 >= cadence 2 -> starts P3 charge (shield=68, interruptKinds=['counter_element','shield_break']).
    // Next turn bench casts metal uni_frost_quill (metal vs wood = ADVANTAGE counter_element, calm -6):
    // interrupts P3 charge (+2 backlash weakness = +16%) + calm -6 (+3%) -> +19% (vs +3% if chargeOnEnter/phase advance was missed)!
    const boss = makeCreature('corrode_fume', 'boss_f5_abyss_fume_r110_2c', 'front', {
      element: 'water',
      hp: 95,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 14,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['corrode_spore'],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 18,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['uni_frost_quill'],
    });
    const bossState = {
      archetypeId: 'f5_abyss_fume' as const,
      bossUid: boss.uid,
      phase: 2 as const,
      maxPhases: 3 as const,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 5,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchSilt] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          activeLead,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchSilt],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 44,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 400,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 800,
            hostilityPenaltyBp: 2200,
          },
        },
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(3);
    expect(afterSwitch.battle?.bossState?.charge?.ultimateId).toBe('abyss_fume_cataclysm');
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfterSwitch?.element).toBe('wood');
    expect(bossAfterSwitch?.shield).toBe(68);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(
      afterCast.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfterCast?.weakness).toBe(2);
    expect(bossAfterCast?.hostility).toBe(38);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]寒笔定息 (+19%)');
    assertCleanPlayerCopy(hint, 'R110-3 2c f5_abyss_fume chargeOnEnter');
  });
});

// =============================================================================
// 3. !triggered phase threshold cleanse clears boss vulnerable (preserving
//    protectedVuln) and corrode before follow-up cast
// =============================================================================

describe('R110-3 [P1] #3: !triggered phase threshold cleanse clears unprotected vulnerable & corrode while preserving protectedVuln', () => {
  it('3a (!triggered, no charge): cleanses unprotected vulnerable=5 & corrode=8 so follow-up piercing cast is NOT falsely rejected as lethal', () => {
    // f3_kiln P1 (hp=105/200, shield=0, def=10, charge=null, vulnerable=5, corrode=8).
    // Switch turn: outgoing pending_echo=10 drops boss 105 -> 100 (!triggered).
    // Phase 1->2 transition cleanses vulnerable=5 -> 0 and corrode=8 -> 0, sets shield=22, def=34, element=fire.
    // Next turn bench corrode_silt (atk=160) casts uni_frost_quill (metal, power=12, pierceShield=true, calm -6):
    // - Without cleanse/transition: corrode=8 ticks 24 dmg (hp=76), then vulnerable=4 + def=10 + cast EOT corrode=21 -> LETHAL (falsely null)!
    // - With cleanse/transition: boss stays at 100 hp with corrode=0, vuln=0, def=34, element=fire -> survives cleanly -> hint returned!
    const boss = makeCreature('ember_kiln', 'boss_f3_kiln_r110_3a', 'front', {
      element: 'earth',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['corrode_spore'],
      statuses: [
        { id: 'vulnerable', stacks: 5, duration: 0 },
        { id: 'corrode', stacks: 8, duration: 0 },
      ],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 160,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['uni_frost_quill'],
    });
    const bossState = {
      archetypeId: 'f3_kiln' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchSilt] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          activeLead,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchSilt],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 44,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 800,
          conditionMet: true,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1700,
          },
        },
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(bossAfterSwitch?.hp).toBe(100);
    expect(getStatusStacksLocal(bossAfterSwitch, 'vulnerable')).toBe(0);
    expect(getStatusStacksLocal(bossAfterSwitch, 'corrode')).toBe(0);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const bossAfterCast = afterCast.battle?.enemies.find((e) => e.uid === boss.uid);
    expect((bossAfterCast?.hp ?? 0) > 0).toBe(true);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]淤蚀兽→[J]寒笔定息 (+3%) · 遭克慎入');
    assertCleanPlayerCopy(hint, 'R110-3 3a !triggered cleanse');
  });

  it('3b (!triggered EOT phase transition after same-turn interrupt): preserves protectedVuln=2 while cleansing unprotected vuln & corrode', () => {
    // f3_kiln P1 (element='earth', hp=155/200, shield=0, def=10, charge=kiln_inferno P1 rem=2, initial vuln=2, corrode=6).
    // Bench enters with echo_rustle (wood on_enter -> ADVANTAGE vs earth -> counter_element interrupt!):
    //   - echo_rustle + 16 backlash leaves boss > 100 (still P1!) with +2 protected vuln (charge is now null!).
    //   - At switch-turn player EOT, bench's pending_echo discharges and drops boss across 100 threshold (!triggered since charge=null)!
    //   - Phase 1->2 transition cleanses corrode=6 -> 0 and unprotected vuln, PRESERVING protectedVuln=2 through EOT!
    //   - Next turn bench casts piercing skill calibrated to kill 100-hp boss at protectedVuln=2 (would survive at vuln=0)!
    const customPierceSkill: SkillDef = {
      id: 'test_r110_pierce_calm',
      name: '破障定息',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      cost: { type: 'none', amount: 0 },
      power: 115,
      effect: 'damage',
      description: '穿盾水行重击并平息 6 点敌意。',
      effects: [
        { kind: 'damage', power: 115, pierceShield: true },
        { kind: 'calm_hostility', delta: -6 },
      ],
    };
    const testContent = withExtraSkills([customPierceSkill]);
    const bossStart = makeCreature('ember_kiln', 'boss_f3_kiln_r110_3b', 'front', {
      element: 'earth',
      hp: 155,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['corrode_spore'],
      statuses: [
        { id: 'vulnerable', stacks: 2, duration: 0 },
        { id: 'corrode', stacks: 6, duration: 0 },
      ],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
    });
    const benchLowAtk = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 20,
      def: 18,
      spd: 24,
      charge: 2,
      skillIds: ['echo_rustle', 'test_r110_pierce_calm'],
      statuses: [{ id: 'pending_echo', stacks: 20, duration: 0 }],
    });
    const bossState = {
      archetypeId: 'f3_kiln' as const,
      bossUid: bossStart.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossChargeFromSpec('f3_kiln', 1, 2),
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchLowAtk] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: bossStart.uid,
        brokenEnemyUids: [bossStart.uid],
        enemyShieldBroken: true,
        enemies: [bossStart],
        enemyIntents: buildEnemyIntents(
          [bossStart],
          activeLead,
          4,
          testContent,
          {},
          2,
          [activeLead, benchLowAtk],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 44,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 800,
          conditionMet: true,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1700,
          },
        },
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, testContent);
    expect(afterSwitch.phase).toBe('battle');
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    const bossAfterSwitch = afterSwitch.battle?.enemies.find((e) => e.uid === bossStart.uid);
    expect(bossAfterSwitch?.hp).toBe(100);
    expect(getStatusStacksLocal(bossAfterSwitch, 'corrode')).toBe(0);
    expect(getStatusStacksLocal(bossAfterSwitch, 'vulnerable')).toBe(2);

    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      testContent,
    );
    expect(afterCast.phase).toBe('explore'); // Lethal at protectedVuln=2 (would survive at vuln=0)!

    const vm = projectRunStateToViewModel(state, {
      content: testContent,
      selectedTargetIndex: 0,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('3c (post-cast !triggered phase transition): active skill crosses P1->P2 with charge=null, granting +10 fallbackAllShield to escort before cast EOT corrode', () => {
    // 3-enemy fight: f3_abyss P1 (hp=105/200, shield=0, charge=null) + escort1 (hp=5, shield=0, corrode=3 -> 9 EOT dot!) + escort2.
    // Active unit casts corrode_miasma (AoE water skill) targeting boss & escorts? No, use a skill hitting boss that crosses 100
    // while escort1 has hp=5, shield=0, corrode=3 (9 EOT dot > 5 hp!) and active unit has calm/weakness on escort1!
    // Even cleaner: active unit casts echo_shatter (AoE? No, corrode_miasma hits ALL enemies: deals 4 dmg to escort1 -> 5->1? No, use custom AoE 3-dmg calm skill or corrode_miasma on escort1 with hp=14 -> hits escort1 for 10 dmg leaving hp=4, AND drops boss 105->100 -> P1->P2 transition grants +10 fallbackAllShield to escort1 BEFORE cast EOT corrode=3 ticks 9 dmg -> 9 blocked by 10 shield -> escort1 survives at hp=4!).
    // Without post-cast !triggered phase transition, escort1 has 0 shield when corrode=3 ticks 9 dmg -> falsely rejected as lethal!
    const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r110_3c', 'front', {
      element: 'water',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 6,
      skillIds: ['corrode_spore'],
    });
    const escort1 = makeCreature('corrode_moss', 'escort_moss_r110_3c', 'back', {
      element: 'water',
      hp: 26,
      maxHp: 120,
      shield: 0,
      atk: 8,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 54,
      skillIds: ['corrode_spore'],
      statuses: [{ id: 'corrode', stacks: 2, duration: 0 }],
    });
    const escort2 = makeCreature('corrode_silt', 'escort_silt_r110_3c', 'back', {
      element: 'water',
      hp: 90,
      maxHp: 90,
      shield: 0,
      atk: 8,
      def: 10,
      spd: 6,
      skillIds: ['corrode_spore'],
    });
    // Active corrode_silt (atk=20) casts corrode_miasma (enemy_all, water, power=19, corrode +2, weakness +1):
    // - Against boss (front, def=10): ~16 dmg -> drops boss 105->100 -> P1->P2 -> +10 fallbackAllShield on escort1!
    // - Against escort1 (back, def=10, initial corrode=2): ~13 dmg -> escort1 drops 18->5 hp, gains +2 corrode (total 4 -> 12 EOT dot!).
    //   Wait: 12 dot vs 10 fallbackAllShield -> 2 hp dmg -> escort1 survives at 3 hp!
    //   Without +10 fallbackAllShield: 12 dot kills 5 hp escort1 -> falsely rejected as lethal!
    const activeSilt = makeCreature('corrode_silt', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 20,
      def: 20,
      spd: 24,
      charge: 2,
      skillIds: ['corrode_miasma'],
    });
    const benchLead = makeCreature('seal_stele', baseBattle.party.members[1]!.uid, 'back', {
      hp: 150,
      maxHp: 150,
      shield: 40,
      atk: 10,
      def: 20,
      spd: 10,
      charge: 0,
      skillIds: ['uni_stone_step'],
    });
    const bossState = {
      archetypeId: 'f3_abyss' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeSilt, benchLead] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: escort1.uid,
        brokenEnemyUids: [escort1.uid],
        enemyShieldBroken: true,
        enemies: [boss, escort1, escort2],
        enemyIntents: buildEnemyIntents(
          [boss, escort1, escort2],
          activeSilt,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeSilt, benchLead],
          10000,
          bossState,
        ),
        bossState,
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

    const afterCast = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.battle?.bossState?.phase).toBe(2);
    const escortAfterCast = afterCast.battle?.enemies.find((e) => e.uid === escort1.uid);
    expect((escortAfterCast?.hp ?? 0) > 0).toBe(true);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：[J]渊潮漫蚀 (+8%)');
    assertCleanPlayerCopy(hint, 'R110-3 3c post-cast !triggered fallbackAllShield');
  });
});

// =============================================================================
// 4. [R24-1] computePactSetupHint mirror: outgoing pending_echo resolves boss
//    post-action BEFORE incoming on_enter
// =============================================================================

describe('R24-1 computePactSetupHint mirror: outgoing pending_echo boss post-action runs before incoming on_enter', () => {
  it('4a (phase transition before on_enter): f3_kiln shifts earth->fire on outgoing echo so water ember_steam_surge interrupts kiln_inferno (+23%, not +7%)', () => {
    // f3_kiln P1 (element='earth', hp=105/200, shield=0, def=10, charge=kiln_inferno P1 remainingTurns=2).
    // Active lead has pending_echo=10.
    // Bench ember_candle has ember_steam_surge (water on_enter) + echo_lullaby (heal 16 + calm -14 = +7%, zero damage/weakness).
    // Outgoing pending_echo=10 drops boss 105->100 -> transitions P1->P2 (element shifts earth->fire) BEFORE on_enter!
    // Then water ember_steam_surge hits FIRE boss -> ADVANTAGE (counter_element) -> INTERRUPTS kiln_inferno (+2 backlash weakness = +16%)!
    // Combined with echo_lullaby calm -14 (+7%) -> +23% (vs only +7% if boss was still earth during on_enter)!
    const boss = makeCreature('ember_kiln', 'boss_f3_kiln_r24_4a', 'front', {
      element: 'earth',
      hp: 105,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 44,
      skillIds: ['ember_kindle'],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const benchCandle = makeCreature('ember_candle', baseBattle.party.members[1]!.uid, 'back', {
      hp: 200,
      maxHp: 200,
      shield: 40,
      atk: 16,
      def: 14,
      spd: 24,
      charge: 2,
      skillIds: ['ember_steam_surge', 'echo_lullaby'],
    });
    const bossState = {
      archetypeId: 'f3_kiln' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossChargeFromSpec('f3_kiln', 1, 2),
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchCandle] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          activeLead,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchCandle],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 44,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 400,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 800,
            hostilityPenaltyBp: 2200,
          },
        },
      },
    };

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('提契：切[2]烛烬兽→[J]空井安魂 (+23%)');
    assertCleanPlayerCopy(hint, 'R24-1 4a outgoing echo phase transition before on_enter');

    // Live step() parity: switch(0->1) transitions P1->P2 (earth->fire) BEFORE water ember_steam_surge
    // interrupts kiln_inferno (+2 weakness), then casting echo_lullaby yields the exact +23% pact delta.
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    expect(afterSwitch.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    const liveDeltaPct = Math.round(
      (afterCast.battle!.pactFactors.chanceBp - state.battle!.pactFactors.chanceBp) / 100,
    );
    expect(liveDeltaPct).toBe(23);
  });

  it('4b (backlash kills front boss before on_enter): promoted back escort gets hit & killed by incoming enemy_front on_enter -> bench hint rejected', () => {
    // Front boss: f3_abyss P2 (hp=20/200, shield=10, charge=abyss_deluge P2 backlash=40 dmg).
    // Back pact target escort: corrode_moss (hp=15, shield=0).
    // Outgoing pending_echo=15 breaks boss shield=10 + 5 dmg (hp=15) -> interrupt backlash (40 dmg) KILLS boss BEFORE on_enter!
    // Back escort promotes to front -> incoming bench echo_rustle (enemy_front, power=5 hits=2, atk=40) hits & KILLS the 15-vitality escort!
    // Without pre-on_enter boss post-action, echo_rustle would hit the still-alive boss instead of the escort, falsely keeping the bench hint!
    const boss = makeCreature('corrode_abyss', 'boss_f3_abyss_r24_4b', 'front', {
      element: 'water',
      hp: 20,
      maxHp: 200,
      shield: 10,
      atk: 10,
      def: 10,
      spd: 6,
      skillIds: ['corrode_spore'],
    });
    const escort = makeCreature('corrode_moss', 'escort_moss_r24_4b', 'back', {
      element: 'earth',
      hp: 15,
      maxHp: 120,
      shield: 0,
      atk: 8,
      def: 10,
      spd: 6,
      weakness: 0,
      hostility: 54,
      skillIds: ['corrode_spore'],
    });
    const activeLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 160,
      maxHp: 160,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 22,
      charge: 0,
      skillIds: ['corrode_dissolve'],
      statuses: [{ id: 'pending_echo', stacks: 15, duration: 0 }],
    });
    const benchSilt = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      hp: 180,
      maxHp: 180,
      shield: 40,
      atk: 40,
      def: 14,
      spd: 24,
      charge: 2,
      skillIds: ['echo_rustle', 'uni_moss_dew'],
    });
    const bossState = {
      archetypeId: 'f3_abyss' as const,
      bossUid: boss.uid,
      phase: 2 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: makeBossChargeFromSpec('f3_abyss', 2, 2),
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeLead, benchSilt] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: escort.uid,
        brokenEnemyUids: [escort.uid],
        enemyShieldBroken: true,
        enemies: [boss, escort],
        enemyIntents: buildEnemyIntents(
          [boss, escort],
          activeLead,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeLead, benchSilt],
          10000,
          bossState,
        ),
        bossState,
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

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();

    // Live step() parity: switch(0->1) kills front boss via backlash BEFORE echo_rustle on_enter,
    // promoting & killing the back escort so the target cannot survive for pact.
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === escort.uid,
      ),
    ).toBe(true);
  });

  it('4c (C40 R2 P1 #1 single-transition-per-action): low-vitality P1 f5_abyss_fume (80/200 <= P2 threshold 90) advances only P1->P2 on forced switch so follow-up active cast is clamped at P2 floor', () => {
    // Active slot 0 is fainted (hp=0), so switching to bench slot 1 is a free forced switch (no enemy turn).
    // Boss f5_abyss_fume starts in P1 already at 80/200 (<= P2 threshold 90).
    // Bench slot 1 has fire on_enter tap + metal piercing active cast (power=100, calm delta=14):
    //   - Single-transition (live combat.ts): forced switch advances ONLY P1->P2 (phase=2, floor=min(80,90)=80),
    //     so follow-up active cast is clamped at 80 (boss SURVIVES!) -> pactSetupHint recommends the skill!
    //   - Buggy 2-step loop (pre-fix): forced switch skipped P1->P2->P3 (phase=3, floor=0),
    //     so follow-up active cast KILLS the boss (80->0) -> pactSetupHint falsely returned null!
    const onEnterTap: SkillDef = {
      id: 'test_c40_r2_4c_enter_tap',
      name: '登阵探脉',
      description: '入阵以火行轻击敌方主战。',
      element: 'fire',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 5, pierceShield: true }],
    };
    const metalPiercingCalm: SkillDef = {
      id: 'test_c40_r2_4c_metal_calm',
      name: '金锋探脉',
      description: '以金行穿盾打击敌方主战并安抚敌意。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 100, pierceShield: true },
        { kind: 'calm_hostility', delta: 14 },
      ],
    };
    const content4c: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, onEnterTap, metalPiercingCalm],
    };
    const boss = makeCreature('corrode_fume', 'boss_f5_c40_4c', 'front', {
      element: 'fire',
      hp: 80,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 4,
      weakness: 0,
      hostility: 24,
      skillIds: ['corrode_spore'],
    });
    const faintedLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 0,
      maxHp: 160,
      shield: 0,
      skillIds: ['corrode_dissolve'],
    });
    const benchUnit = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      element: 'metal',
      hp: 200,
      maxHp: 200,
      shield: 40,
      atk: 30,
      def: 20,
      spd: 24,
      charge: 2,
      skillIds: [onEnterTap.id, metalPiercingCalm.id],
    });
    const bossState = {
      archetypeId: 'f5_abyss_fume' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 3 as const,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 5,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [faintedLead, benchUnit] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          faintedLead,
          4,
          content4c,
          {},
          2,
          [faintedLead, benchUnit],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 24,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 1400,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 800,
            hostilityPenaltyBp: 1200,
          },
        },
      },
    };

    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, content4c);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.bossState?.phase).toBe(2);
    expect(afterSwitch.battle?.enemies[0]?.element).toBe('water');
    const afterCast = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      content4c,
    );
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.battle?.enemies[0]?.hp).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, {
      content: content4c,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('金锋探脉');
    assertCleanPlayerCopy(hint, 'C40 R2 4c single-transition-per-action parity');
  });

  it('4d (C40 R2 P1 #2 forced-switch protectedVuln reset): forced switch interrupt vuln is NOT carried into follow-up use_skill cleanse', () => {
    const onEnterBreak: SkillDef = {
      id: 'test_c40_r2_4d_enter_break',
      name: '登阵破障',
      description: '入阵击碎敌方主战护盾。',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield' }],
    };
    const castPushThreshold: SkillDef = {
      id: 'test_c40_r2_4d_push',
      name: '沉渊压脉',
      description: '穿盾打击敌方主战并安抚敌意。',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 45, pierceShield: true },
        { kind: 'calm_hostility', delta: 14 },
      ],
    };
    const eotFinishCheck: SkillDef = {
      id: 'test_c40_r2_4d_eot_check',
      name: '余势试探',
      description: '回合结束时以穿盾力道打击敌方主战。',
      element: 'metal',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'damage',
      power: 90,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 90, pierceShield: true }],
    };
    const content4d: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, onEnterBreak, castPushThreshold, eotFinishCheck],
    };
    const boss = makeCreature('corrode_abyss', 'boss_f3_c40_4d', 'front', {
      element: 'water',
      hp: 160,
      maxHp: 200,
      shield: 5,
      atk: 8,
      def: 10,
      spd: 4,
      weakness: 0,
      hostility: 24,
      skillIds: ['corrode_spore'],
    });
    const faintedLead = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 0,
      maxHp: 160,
      shield: 0,
      skillIds: ['corrode_dissolve'],
    });
    const benchUnit = makeCreature('corrode_silt', baseBattle.party.members[1]!.uid, 'back', {
      element: 'metal',
      hp: 200,
      maxHp: 200,
      shield: 40,
      atk: 30,
      def: 20,
      spd: 24,
      charge: 2,
      skillIds: [onEnterBreak.id, castPushThreshold.id, eotFinishCheck.id],
    });
    const bossState = {
      archetypeId: 'f3_abyss' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossChargeFromSpec('f3_abyss', 1, 2),
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [faintedLead, benchUnit] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: boss.uid,
        brokenEnemyUids: [boss.uid],
        enemyShieldBroken: true,
        enemies: [boss],
        enemyIntents: buildEnemyIntents(
          [boss],
          faintedLead,
          4,
          content4d,
          {},
          2,
          [faintedLead, benchUnit],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 24,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 1400,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 800,
            hostilityPenaltyBp: 1200,
          },
        },
      },
    };

    const afterForcedSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, content4d);
    expect(afterForcedSwitch.phase).toBe('battle');
    expect(afterForcedSwitch.battle?.bossState?.phase).toBe(1);
    expect(
      afterForcedSwitch.battle?.enemies[0]?.statuses.some(
        (s) => s.id === 'vulnerable' && s.stacks >= 2,
      ),
    ).toBe(true);
    const afterFollowUpCast = step(
      afterForcedSwitch,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      content4d,
    );
    expect(afterFollowUpCast.phase).toBe('battle');
    expect(afterFollowUpCast.battle?.bossState?.phase).toBe(2);
    expect(afterFollowUpCast.battle?.enemies[0]?.hp).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, {
      content: content4d,
      selectedTargetIndex: 0,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('沉渊压脉');
    assertCleanPlayerCopy(hint, 'C40 R2 4d forced-switch protectedVuln reset');
  });

  it('4e (C40 R2 P2 #3 mid-loop enemy corrode fallbackAllShield): boss P1->P2 grants +10 shield to full-board escort BEFORE escort corrode ticks', () => {
    const boss = makeCreature('corrode_abyss', 'boss_f3_c40_4e', 'front', {
      element: 'water',
      hp: 102,
      maxHp: 200,
      shield: 0,
      atk: 8,
      def: 10,
      spd: 4,
      skillIds: ['corrode_spore'],
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    });
    const escort1 = makeCreature('corrode_moss', 'escort1_c40_4e', 'back', {
      element: 'wood',
      hp: 5,
      maxHp: 60,
      shield: 0,
      atk: 6,
      def: 10,
      spd: 4,
      weakness: 0,
      hostility: 54,
      skillIds: ['corrode_spore'],
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    });
    const escort2 = makeCreature('corrode_silt', 'escort2_c40_4e', 'back', {
      element: 'earth',
      hp: 60,
      maxHp: 60,
      shield: 0,
      atk: 6,
      def: 10,
      spd: 4,
      skillIds: ['corrode_spore'],
    });
    const activeUnit = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
      hp: 200,
      maxHp: 200,
      shield: 40,
      atk: 12,
      def: 20,
      spd: 24,
      charge: 2,
      skillIds: ['echo_lullaby'],
    });
    const bossState = {
      archetypeId: 'f3_abyss' as const,
      bossUid: boss.uid,
      phase: 1 as const,
      maxPhases: 2 as const,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const state: RunState = {
      ...baseBattle,
      floor: 3,
      floorHostility: 0,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeUnit] },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: escort1.uid,
        brokenEnemyUids: [escort1.uid],
        enemyShieldBroken: true,
        enemies: [boss, escort1, escort2],
        enemyIntents: buildEnemyIntents(
          [boss, escort1, escort2],
          activeUnit,
          4,
          CONTENT_PACK,
          {},
          2,
          [activeUnit],
          10000,
          bossState,
        ),
        bossState,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 54,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 900,
          conditionMet: true,
          breakdown: {
            baseBp: 2800,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 2700,
          },
        },
      },
    };

    const afterCast = step(
      state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCast.phase).toBe('battle');
    expect(afterCast.battle?.bossState?.phase).toBe(2);
    const liveEscort1 = afterCast.battle?.enemies.find((e) => e.uid === escort1.uid);
    expect(liveEscort1?.hp).toBe(5);
    expect(liveEscort1?.shield).toBe(4);

    const vm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('空井安魂');
    assertCleanPlayerCopy(hint, 'C40 R2 4e mid-loop enemy corrode fallbackAllShield');
  });
});

// =============================================================================
// 5. Static hygiene guard for src/ui/liveAdapter.ts
// =============================================================================

describe('R110-3 static hygiene guard on src/ui/liveAdapter.ts', () => {
  it('has zero English stat abbrev leaks, zero deep sim imports, and zero forbidden terms', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
