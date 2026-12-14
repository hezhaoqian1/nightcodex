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
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function enterFirstBattle(
  seed = 15101,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_moss' },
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

// =============================================================================
// Defect 1 (R15 #1 [P1]): computePactSetupHint Boss Charge Interrupt Backlash
// =============================================================================

describe('R15 #1 [P1]: computePactSetupHint models boss charge interrupt backlash lethality & backlash weakness', () => {
  it('rejects 0-damage uni_moss_dew when min_weakness interrupt backlash kills low-vitality final-phase boss and recommends safe calm alternative', () => {
    const base = enterFirstBattle(15101, [{ speciesId: 'echo_eave' }]);
    const kilnBoss = makeCreature('ember_kiln', 'boss_f3_kiln_low', 'front', {
      element: 'fire',
      hp: 10,
      maxHp: 140,
      shield: 0,
      spd: 5,
      weakness: 0,
      hostility: 45,
      skillIds: ['ember_kindle', 'ember_sear', 'ember_flare'],
    });
    const lead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 16,
      def: 12,
      spd: 22,
      charge: 3,
      skillIds: ['uni_moss_dew', 'echo_lullaby'],
    });
    const kilnCharge = makeBossChargeFromSpec('f3_kiln', 2, 2); // backlashDamageBp: 800 -> floor(140*800/10000) = 11 >= 10 -> LETHAL!
    const stateWithSafeAlt: RunState = {
      ...base,
      floor: 3,
      party: { ...base.party, activeIndex: 0, members: [lead] },
      battle: {
        ...base.battle!,
        turn: 5,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: kilnBoss.uid,
        brokenEnemyUids: [kilnBoss.uid],
        enemyShieldBroken: true,
        enemyAdvantageHits: 2,
        enemyAdvantageHitsByUid: { [kilnBoss.uid]: 2 },
        enemies: [kilnBoss],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: kilnBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: kilnCharge,
        },
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 45,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 1750,
          conditionMet: true,
          breakdown: {
            baseBp: 4000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 2250,
          },
        },
      },
    };

    // Live step() proof #1: 0-damage uni_moss_dew triggers min_weakness interrupt -> backlash kills the 10-vitality final-phase boss!
    const afterDew = step(
      stateWithSafeAlt,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterDew.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(
      afterDew.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === kilnBoss.uid,
      ),
    ).toBe(true);
    expect(afterDew.phase).toBe('explore');

    // Live step() proof #2: echo_lullaby (calm -14, no interrupt) keeps boss alive and raises pact chance!
    const afterLullaby = step(
      stateWithSafeAlt,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterLullaby.phase).toBe('battle');
    expect(afterLullaby.battle?.enemies[0]?.hp).toBe(10);
    expect(afterLullaby.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);

    // Coach MUST reject lethal uni_moss_dew and recommend safe echo_lullaby instead!
    const vmWithAlt = projectRunStateToViewModel(stateWithSafeAlt, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hintWithAlt = vmWithAlt.battle?.binding?.pactSetupHint ?? '';
    expect(hintWithAlt, `Must NOT recommend lethal uni_moss_dew: "${hintWithAlt}"`).not.toContain(
      '冷苔润契',
    );
    expect(hintWithAlt).toBe('提契：[K]空井安魂 (+7%)');
    assertCleanPlayerCopy(hintWithAlt, 'R15 #1 safe calm fallback');

    // When active ally ONLY has lethal uni_moss_dew, hint MUST be null!
    const dewOnlyState: RunState = {
      ...stateWithSafeAlt,
      party: {
        ...stateWithSafeAlt.party,
        members: [{ ...lead, skillIds: ['uni_moss_dew'] }],
      },
    };
    const vmDewOnly = projectRunStateToViewModel(dewOnlyState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmDewOnly.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('rejects clear_adds lethal backlash (AoE killing last escort) and bench on_enter counter_element lethal backlash', () => {
    const base = enterFirstBattle(15102, [{ speciesId: 'echo_eave' }, { speciesId: 'echo_chime' }]);

    // Part A: f3_fume P2 (clear_adds interrupt, backlashDamageBp: 1400 -> floor(140*1400/10000) = 19 >= 14 -> LETHAL)
    // Boss has 14 vitality & 30 shield (direct AoE hits shield only, leaving boss at 14 vitality),
    // but kills the 3-vitality escort -> clear_adds triggers 19 backlash -> KILLS boss!
    const fumeBoss = makeCreature('corrode_fume', 'boss_f3_fume_adds', 'front', {
      element: 'fire',
      hp: 14,
      maxHp: 140,
      shield: 30,
      def: 15,
      spd: 4,
      weakness: 0,
      hostility: 45,
    });
    const weakAdd = makeCreature('corrode_moss', 'add_last_moss', 'back', {
      element: 'wood',
      hp: 3,
      maxHp: 40,
      shield: 0,
      def: 4,
      spd: 3,
    });
    const aoeLead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 14,
      def: 12,
      spd: 22,
      charge: 2,
      skillIds: ['corrode_miasma'], // enemy_all water damage + weakness 1; kills 3-vitality add while boss shield absorbs direct dmg!
    });
    const clearAddsState: RunState = {
      ...base,
      floor: 3,
      party: { ...base.party, activeIndex: 0, members: [aoeLead] },
      battle: {
        ...base.battle!,
        turn: 5,
        isBoss: true,
        encounterId: 'enc_f3_boss_fume',
        pactTargetUid: fumeBoss.uid,
        brokenEnemyUids: [fumeBoss.uid],
        enemyShieldBroken: true,
        enemies: [fumeBoss, weakAdd],
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: fumeBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: makeBossChargeFromSpec('f3_fume', 2, 2),
        },
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 45,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 1750,
          conditionMet: true,
          breakdown: {
            baseBp: 4000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 2250,
          },
        },
      },
    };
    const afterClearAdds = step(
      clearAddsState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterClearAdds.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(
      afterClearAdds.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === fumeBoss.uid,
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(clearAddsState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // Part B: Bench on_enter (`echo_toll`, earth) hits Water f3_abyss P2 (counter_element, backlash 20% = 32 >= 18)
    // Direct echo_toll hits shield only, leaving boss at 18 vitality, but counter_element backlash kills boss on switch-in!
    const abyssBoss = makeCreature('corrode_abyss', 'boss_f3_abyss_onenter', 'front', {
      element: 'water',
      hp: 18,
      maxHp: 160,
      shield: 40,
      def: 16,
      spd: 4,
      weakness: 0,
      hostility: 45,
    });
    const passiveLead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 12,
      spd: 20,
      charge: 0,
      skillIds: ['uni_stone_step'],
    });
    const earthBench = makeCreature('echo_chime', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 120,
      maxHp: 120,
      atk: 14,
      spd: 18,
      charge: 3,
      skillIds: ['echo_toll', 'uni_moss_dew'],
    });
    const onEnterState: RunState = {
      ...base,
      floor: 3,
      party: { ...base.party, activeIndex: 0, members: [passiveLead, earthBench] },
      battle: {
        ...base.battle!,
        turn: 5,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: abyssBoss.uid,
        brokenEnemyUids: [abyssBoss.uid],
        enemyShieldBroken: true,
        enemies: [abyssBoss],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: abyssBoss.uid,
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
          hostility: 45,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 1750,
          conditionMet: true,
          breakdown: {
            baseBp: 4000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 2250,
          },
        },
      },
    };
    const afterBenchSwitch = step(
      onEnterState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      afterBenchSwitch.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(
      afterBenchSwitch.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === abyssBoss.uid,
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(onEnterState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }).battle?.binding?.pactSetupHint,
    ).toBeNull();
  });

  it('includes surviving backlashWeakness in projected deltaPct (clamped at 5) and recommends zero-weakness/zero-calm interrupt skills like seal_shackle', () => {
    const base = enterFirstBattle(15103, [{ speciesId: 'seal_stele' }]);
    const healthyKiln = makeCreature('ember_kiln', 'boss_f3_kiln_healthy', 'front', {
      element: 'fire',
      hp: 100,
      maxHp: 140,
      shield: 0,
      def: 15,
      spd: 5,
      weakness: 0,
      hostility: 20,
    });
    const kilnCharge = makeBossChargeFromSpec('f3_kiln', 2, 2); // backlashDamageBp: 800 (11 dmg), backlashWeakness: 2

    // Case A: uni_moss_dew (+2 weakness, -10 calm) triggers min_weakness -> +2 backlashWeakness -> 4 total weakness (+32% + 5% = +37%)!
    const dewLead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 14,
      spd: 22,
      charge: 2,
      skillIds: ['uni_moss_dew'],
    });
    const stateDew: RunState = {
      ...base,
      floor: 3,
      party: { ...base.party, activeIndex: 0, members: [dewLead] },
      battle: {
        ...base.battle!,
        turn: 5,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: healthyKiln.uid,
        brokenEnemyUids: [healthyKiln.uid],
        enemyShieldBroken: true,
        enemies: [healthyKiln],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: healthyKiln.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: kilnCharge,
        },
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 800,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1000,
          },
        },
      },
    };
    const afterDew = step(
      stateDew,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterDew.phase).toBe('battle');
    expect(afterDew.battle?.enemies[0]?.weakness).toBe(4);
    const liveDewDeltaPct =
      Math.round((afterDew.battle!.pactFactors.chanceBp - stateDew.battle!.pactFactors.chanceBp) / 100);
    expect(liveDewDeltaPct).toBe(37);

    const vmDew = projectRunStateToViewModel(stateDew, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmDew.battle?.binding?.pactSetupHint).toBe(`提契：[J]冷苔润契 (+${liveDewDeltaPct}%)`);

    // Case B: seal_shackle has 0 direct weakness & 0 direct calm, but triggers charge_lock interrupt -> +2 backlashWeakness -> +16%!
    const shackleLead = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 14,
      spd: 22,
      charge: 2,
      skillIds: ['seal_shackle'],
    });
    const stateShackle: RunState = {
      ...stateDew,
      party: { ...stateDew.party, members: [shackleLead] },
    };
    const afterShackle = step(
      stateShackle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterShackle.phase).toBe('battle');
    expect(
      afterShackle.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'charge_lock',
      ),
    ).toBe(true);
    expect(afterShackle.battle?.enemies[0]?.weakness).toBe(2);
    const liveShackleDeltaPct = Math.round(
      (afterShackle.battle!.pactFactors.chanceBp - stateShackle.battle!.pactFactors.chanceBp) / 100,
    );
    expect(liveShackleDeltaPct).toBe(16);

    const vmShackle = projectRunStateToViewModel(stateShackle, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmShackle.battle?.binding?.pactSetupHint).toBe(
      `提契：[J]古篆封能 (+${liveShackleDeltaPct}%)`,
    );
    assertCleanPlayerCopy(vmShackle.battle!.binding!.pactSetupHint!, 'R15 #1 seal_shackle backlash');

    // Case C: Weakness clamped at 5 (boss starts at weakness 4, backlashWeakness 2 -> gains only +1 stack = +8%)
    const nearCapKiln: CreatureInstance = { ...healthyKiln, weakness: 4, hostility: 36 };
    const stateNearCap: RunState = {
      ...stateShackle,
      battle: {
        ...stateShackle.battle!,
        enemies: [nearCapKiln],
        pactFactors: {
          weakness: 4,
          sameClanCount: 0,
          hostility: 36,
          bondCondition: { kind: 'shield_broken' },
          chanceBp: 3200,
          conditionMet: true,
          breakdown: {
            baseBp: 1800,
            weaknessBp: 3200,
            sameClanBp: 0,
            hostilityPenaltyBp: 1800,
          },
        },
      },
    };
    const afterNearCap = step(
      stateNearCap,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterNearCap.battle?.enemies[0]?.weakness).toBe(5);
    const vmNearCap = projectRunStateToViewModel(stateNearCap, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmNearCap.battle?.binding?.pactSetupHint).toBe('提契：[J]古篆封能 (+8%)');
  });
});

// =============================================================================
// Defect 2 (R15 #3 [P1]): formatLatestWhisper Temporal Ordering
// =============================================================================

describe('R15 #3 [P1]: formatLatestWhisper preserves strict event causality for ultEv and interruptEv across phase changes', () => {
  it('never renders interleaved P1->P2 -> ultEv(P2) -> P2->P3 ultimate as a leading prefix before boss title', () => {
    const base = enterFirstBattle(15201);

    // Dense double-phase + chargeStart (f5_abyss_fume)
    const denseInterleaved: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_order',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_order',
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_summoned',
        bossUid: 'boss_f5_order',
        summonedUid: 'add_moss_order',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4800,
      },
      {
        type: 'boss_ultimate_unleashed',
        bossUid: 'boss_f5_order',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'water',
        totalDamage: 54,
        targetsHit: 2,
        phase: 2,
        targetRow: 'all',
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_order',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_order',
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      },
      {
        type: 'boss_charge_started',
        bossUid: 'boss_f5_order',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        remainingTurns: 2,
        shieldGained: 44,
        interruptKinds: ['counter_element', 'shield_break'],
      },
    ];
    const denseLine =
      projectRunStateToViewModel(
        { ...base, tick: 999, lastEvents: denseInterleaved },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(denseLine, `Must NOT put P2 ultimate before boss title: "${denseLine}"`).not.toMatch(
      /^#999 (?:绝技)?「冥渊覆潮」后·/,
    );
    expect(denseLine.indexOf('双瘴渊主')).toBeLessThan(denseLine.indexOf('二阶'));
    expect(denseLine.indexOf('二阶')).toBeLessThan(denseLine.indexOf('冥渊覆潮'));
    expect(denseLine.indexOf('冥渊覆潮')).toBeLessThan(denseLine.indexOf('连破三阶'));
    expect(measureCjkEm(denseLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(denseLine, 'R15 #3 dense interleaved P1->P2->ult->P2->P3');

    // Non-max-dense double-phase without chargeStart (f5_warden_brazier)
    const brazierInterleaved: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_order',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_brazier_order',
        fromElement: 'metal',
        toElement: 'fire',
        phase: 2,
      },
      {
        type: 'boss_ultimate_unleashed',
        bossUid: 'boss_f5_brazier_order',
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        totalDamage: 50,
        targetsHit: 2,
        phase: 2,
        targetRow: 'all',
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_order',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 28,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_brazier_order',
        fromElement: 'fire',
        toElement: 'earth',
        phase: 3,
      },
    ];
    const brazierLine =
      projectRunStateToViewModel(
        { ...base, tick: 999, lastEvents: brazierInterleaved },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(brazierLine, `Must NOT put P2 ultimate before boss title: "${brazierLine}"`).not.toMatch(
      /^#999 (?:绝技)?「焚渊赤炉」后·/,
    );
    expect(brazierLine.indexOf('镇渊古炉')).toBeLessThan(brazierLine.indexOf('二阶'));
    expect(brazierLine.indexOf('二阶')).toBeLessThan(brazierLine.indexOf('焚渊赤炉'));
    expect(brazierLine.indexOf('焚渊赤炉')).toBeLessThan(brazierLine.indexOf('三阶'));
    expect(measureCjkEm(brazierLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(brazierLine, 'R15 #3 brazier interleaved P1->P2->ult->P2->P3');
  });

  it('places boss_charge_interrupted AFTER phase headline when interrupt occurs after firstPhaseEvIdx (both post-phase and interleaved)', () => {
    const base = enterFirstBattle(15202);

    // Case A: P1->P2 THEN interrupt (non-dense f3_abyss)
    const postPhaseNonDense: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f3_post_int',
        archetypeId: 'f3_abyss',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 84,
        spdDelta: 1,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f3_post_int',
        ultimateId: 'abyss_deluge',
        reason: 'counter_element',
        selfDamage: 20,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 2,
      },
    ];
    const postPhaseLine =
      projectRunStateToViewModel(
        { ...base, tick: 18, lastEvents: postPhaseNonDense },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(postPhaseLine, `Inverted interrupt prefix in "${postPhaseLine}"`).not.toMatch(
      /^#18 打断/,
    );
    expect(postPhaseLine).toContain('浊渊唤潮');
    expect(postPhaseLine).toContain('打断成功「渊潮覆坛」');
    expect(postPhaseLine.indexOf('浊渊唤潮')).toBeLessThan(postPhaseLine.indexOf('打断成功「渊潮覆坛」'));
    expect(measureCjkEm(postPhaseLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(postPhaseLine, 'R15 #3 post-phase interrupt non-dense');

    // Case B: P1->P2 + shift THEN interrupt (ultra-dense f5_abyss_fume with phase: 2)
    const postPhaseDense: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_post_int',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_post_int',
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_post_int',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 16,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        phase: 2,
      },
    ];
    const postPhaseDenseLine =
      projectRunStateToViewModel(
        { ...base, tick: 99, lastEvents: postPhaseDense },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(postPhaseDenseLine).not.toMatch(/^#99 打断/);
    expect(postPhaseDenseLine).toContain('浊潮返噬');
    expect(postPhaseDenseLine).toContain('打断「冥渊覆潮」');
    expect(postPhaseDenseLine.indexOf('浊潮返噬')).toBeLessThan(
      postPhaseDenseLine.indexOf('打断「冥渊覆潮」'),
    );
    expect(measureCjkEm(postPhaseDenseLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(postPhaseDenseLine, 'R15 #3 post-phase interrupt dense');

    // Case C: Interleaved P1->P2 -> interrupt(P2) -> P2->P3 + chargeStart (max-dense)
    const interleavedInterrupt: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_mid_int',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_mid_int',
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_summoned',
        bossUid: 'boss_f5_mid_int',
        summonedUid: 'add_moss_mid',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4800,
      },
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_f5_mid_int',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 16,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        phase: 2,
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_mid_int',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_mid_int',
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      },
      {
        type: 'boss_charge_started',
        bossUid: 'boss_f5_mid_int',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        remainingTurns: 2,
        shieldGained: 44,
        interruptKinds: ['counter_element', 'shield_break'],
      },
    ];
    const midIntLine =
      projectRunStateToViewModel(
        { ...base, tick: 999, lastEvents: interleavedInterrupt },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(midIntLine).not.toMatch(/^#999 打断/);
    expect(midIntLine.indexOf('双瘴渊主')).toBeLessThan(midIntLine.indexOf('二阶'));
    expect(midIntLine.indexOf('二阶')).toBeLessThan(midIntLine.indexOf('打断「冥渊覆潮」'));
    expect(midIntLine.indexOf('打断「冥渊覆潮」')).toBeLessThan(midIntLine.indexOf('连破三阶'));
    expect(measureCjkEm(midIntLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(midIntLine, 'R15 #3 interleaved P1->P2->interrupt->P2->P3');
  });
});

// =============================================================================
// Defect 3 ([R95-Play-2][P2]): Boss Main Body Fainted While Minions Survive
// =============================================================================

describe('R95-Play-2 [P2]: formatLatestWhisper elevates boss main-body defeat while escorts remain alive', () => {
  it('surfaces boss main-body slain headline (with ·护卫护盾碎裂) in real step() instead of drowning in minion shield_broken/status_applied', () => {
    const base = enterFirstBattle(15301, [{ speciesId: 'echo_eave' }]);
    const boss = makeCreature('corrode_abyss', 'boss_f3_main_slain', 'front', {
      element: 'water',
      hp: 6,
      maxHp: 140,
      shield: 0,
      def: 8,
      spd: 5,
    });
    const shieldedAdd = makeCreature('corrode_silt', 'add_silt_survives', 'back', {
      element: 'water',
      hp: 50,
      maxHp: 50,
      shield: 14,
      def: 10,
      spd: 4,
    });
    const lead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 120,
      maxHp: 120,
      atk: 26,
      def: 14,
      spd: 22,
      charge: 2,
      skillIds: ['uni_stone_step'],
    });
    const preKillState: RunState = {
      ...base,
      floor: 3,
      party: { ...base.party, activeIndex: 0, members: [lead] },
      battle: {
        ...base.battle!,
        turn: 6,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: boss.uid,
        enemies: [boss, shieldedAdd],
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
      },
    };

    const afterKill = step(
      preKillState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterKill.phase).toBe('battle');
    expect(
      afterKill.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(afterKill.lastEvents.some((ev) => ev.type === 'boss_defeated')).toBe(false);
    expect(
      afterKill.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === shieldedAdd.uid,
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(afterKill, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('镇守「渊蚀守坛 · 渊蚀兽」主身伏诛！');
    expect(line).toContain('余孽尚余 1 只');
    expect(line).toContain('清空或结契即可解封石阶');
    expect(line).toContain('·护卫护盾碎裂');
    expect(measureCjkEm(line)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R95-Play-2 boss slain with shielded minion');

    // Unshielded minion (no minion shield_broken) -> omits ·护卫护盾碎裂, reports 2 remaining minions & F5 title within 2 lines
    const f5Boss = makeCreature('corrode_fume', 'boss_f5_slain', 'front', { hp: 0, maxHp: 180 });
    const add1 = makeCreature('corrode_moss', 'add_1', 'front', { hp: 30, shield: 0 });
    const add2 = makeCreature('corrode_silt', 'add_2', 'back', { hp: 25, shield: 0 });
    const f5PartialState: RunState = {
      ...preKillState,
      tick: 999,
      floor: 5,
      battle: {
        ...preKillState.battle!,
        enemies: [f5Boss, add1, add2],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: f5Boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 2,
          charge: null,
        },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: f5Boss.uid, side: 'enemy' },
        { type: 'status_applied', targetUid: add1.uid, statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const f5Line =
      projectRunStateToViewModel(f5PartialState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f5Line).toContain('镇守「双瘴渊主 · 瘴蚀兽」主身伏诛！');
    expect(f5Line).toContain('余孽尚余 2 只');
    expect(f5Line).not.toContain('护卫护盾碎裂');
    expect(measureCjkEm(f5Line)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(f5Line, 'R95-Play-2 f5 boss slain with 2 unshielded minions');
  });

  it('never overrides gameover or boss_defeated whispers, and keeps src/ui/liveAdapter.ts free of redline violations', () => {
    const base = enterFirstBattle(15302);
    const bossUid = 'boss_f3_guard';

    // Gameover on same turn as boss unit_fainted -> must preserve gameover whisper
    const gameoverVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 40,
        phase: 'gameover',
        battle: null,
        lastEvents: [
          { type: 'unit_fainted', uid: bossUid, side: 'enemy' },
          {
            type: 'boss_ultimate_unleashed',
            bossUid,
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 58,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
          { type: 'phase_changed', from: 'battle', to: 'gameover' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(gameoverVm.latestEventLine ?? '').toContain('首领倾泻绝技「渊潮覆坛」');
    expect(gameoverVm.latestEventLine ?? '').not.toContain('主身伏诛');

    // boss_defeated present -> must preserve boss_defeated victory whisper
    const defeatedVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 41,
        floor: 3,
        phase: 'explore',
        battle: null,
        lastEvents: [
          { type: 'unit_fainted', uid: bossUid, side: 'enemy' },
          {
            type: 'boss_defeated',
            bossUid,
            archetypeId: 'f3_abyss',
            floor: 3,
            finalPhase: 2,
            outcome: 'slain',
            partyHealAmount: 22,
            relicRewardGranted: false,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(defeatedVm.latestEventLine ?? '').toContain('伏诛退散 · 石阶解封');
    expect(defeatedVm.latestEventLine ?? '').not.toContain('主身伏诛');

    // Static scan on src/ui/liveAdapter.ts
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
  });
});
