import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  resolveBossBattleTacticalHint,
  resolveNearbyRoamerScout,
} from '../src/scenes/sceneHelpers';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  createRun,
  step,
  type BossArchetypeId,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // ASCII and middot take ~0.55em in monospace UI typography; CJK & fullwidth punctuation take 1.0em.
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function enterFirstBattle(
  seed = 14001,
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

// =============================================================================
// Defect 1: Boss Compound Whisper 2-Line Truncation + Dropped interruptEv
// =============================================================================

describe('R14 Track B #1: Boss compound whisper interrupt retention & <= 55 CJK-em compaction', () => {
  it('retains boss_charge_interrupted announcement when summon-blocked phase transition fires alone with interruptEv', () => {
    const base = enterFirstBattle(14101);
    const bossUid = 'boss_f3_abyss_1';
    const events: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 18,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 1,
      },
      {
        type: 'boss_phase_changed',
        bossUid,
        archetypeId: 'f3_abyss',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 84,
        spdDelta: 1,
      },
    ];
    const vm = projectRunStateToViewModel(
      { ...base, tick: 14, lastEvents: events },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line, `Dropped interrupt announcement in "${line}"`).toContain('打断');
    expect(line, `Missing interrupted ultimate name in "${line}"`).toContain('渊潮覆坛');
    expect(line, `Missing phase title in "${line}"`).toContain('浊渊唤潮');
    expect(line).toContain('护盾 +84');
    expect(line).toContain('速度 +1');
    expect(measureCjkEm(line)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R14 #1a interrupt + summon-blocked phase');
  });

  it('compacts dense f5_abyss_fume double-phase + summon + shift + chargeStart (with and without interruptEv) to <= 55 CJK-em', () => {
    const base = enterFirstBattle(14101);
    const bossUid = 'boss_f5_fume_1';
    const denseDoublePhaseWithCharge: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid,
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid,
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_summoned',
        bossUid,
        summonedUid: 'add_moss_1',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4800,
      },
      {
        type: 'boss_phase_changed',
        bossUid,
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid,
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      },
      {
        type: 'boss_charge_started',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        remainingTurns: 2,
        shieldGained: 44,
        interruptKinds: ['counter_element', 'shield_break'],
      },
    ];

    const vmNoInt = projectRunStateToViewModel(
      { ...base, tick: 22, lastEvents: denseDoublePhaseWithCharge },
      { content: CONTENT_PACK },
    );
    const lineNoInt = vmNoInt.latestEventLine ?? '';
    expect(measureCjkEm(lineNoInt), `Dense whisper too wide (${measureCjkEm(lineNoInt)} em): "${lineNoInt}"`).toBeLessThanOrEqual(55);
    expect(lineNoInt).not.toContain('双瘴渊主 · 瘴蚀兽');
    expect(lineNoInt).toContain('双瘴渊主');
    expect(lineNoInt).not.toContain('现为木行');
    expect(lineNoInt).toContain('盾+64·速+4');
    expect(lineNoInt).toContain('召「苔蚀兽」');
    expect(lineNoInt).toContain('转火→水→木（改惧金）');
    expect(lineNoInt).toContain('蓄力「破晓毒渊」2回');
    assertCleanPlayerCopy(lineNoInt, 'R14 #1b dense double-phase + chargeStart');

    const denseWithInterrupt: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 12,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 1,
      },
      ...denseDoublePhaseWithCharge,
    ];
    const vmWithInt = projectRunStateToViewModel(
      { ...base, tick: 999, lastEvents: denseWithInterrupt },
      { content: CONTENT_PACK },
    );
    const lineWithInt = vmWithInt.latestEventLine ?? '';
    expect(measureCjkEm(lineWithInt), `Max-dense whisper too wide (${measureCjkEm(lineWithInt)} em): "${lineWithInt}"`).toBeLessThanOrEqual(55);
    expect(lineWithInt).toContain('打断「双瘴狙渊」·');
    expect(lineWithInt).toContain('盾+64·速+4');
    expect(lineWithInt).toContain('召「苔蚀兽」');
    expect(lineWithInt).toContain('转火→水→木（改惧金）');
    expect(lineWithInt).toContain('蓄力「破晓毒渊」2回');
    assertCleanPlayerCopy(lineWithInt, 'R14 #1b max-dense interrupt + double-phase + chargeStart');

    // Single-phase Floor 5 turn with interrupt + element shift + chargeStart also stays <= 55 CJK-em
    const singlePhaseDenseEvents: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'counter_element',
        selfDamage: 12,
        weaknessApplied: 2,
        vulnerableApplied: 0,
        phase: 2,
      },
      {
        type: 'boss_phase_changed',
        bossUid,
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 24,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid,
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      },
      {
        type: 'boss_charge_started',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        remainingTurns: 2,
        shieldGained: 68,
        interruptKinds: ['counter_element', 'shield_break'],
      },
    ];
    const vmSingleDense = projectRunStateToViewModel(
      { ...base, tick: 120, lastEvents: singlePhaseDenseEvents },
      { content: CONTENT_PACK },
    );
    const lineSingleDense = vmSingleDense.latestEventLine ?? '';
    expect(measureCjkEm(lineSingleDense), `Single-phase F5 dense whisper too wide (${measureCjkEm(lineSingleDense)} em): "${lineSingleDense}"`).toBeLessThanOrEqual(55);
    expect(lineSingleDense).toContain('打断「冥渊覆潮」·');
    expect(lineSingleDense).toContain('终夜归瘴');
    expect(lineSingleDense).toContain('破晓毒渊');
    assertCleanPlayerCopy(lineSingleDense, 'R14 #1b single-phase F5 interrupt+shift+charge');
  });
});

// =============================================================================
// Defect 2: 5-Boss Tailored Defeat Postmortem & Raw 'boss_ultimate' Fix
// =============================================================================

describe('R14 Track B #2: 5-Boss tailored defeat postmortem & boss_ultimate death cause label', () => {
  const basePostmortem: DefeatPostmortemInput = {
    outcome: 'defeat',
    floorReached: 3,
    battlesWon: 5,
    pactsAttempted: 2,
    pactsSucceeded: 1,
    relicsCollected: 2,
    deathCauseName: null,
    wasBossDefeat: true,
    codexBoundCount: 6,
  };

  it('maps raw deathCause "boss_ultimate" to clean Chinese label "镇守绝技" and propagates lastBattleBossArchetypeId through live source', () => {
    const inBattle = enterFirstBattle(14201);
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_fume', 'front', {
      element: 'wood',
      hp: 40,
      maxHp: 110,
    });
    const battleState: RunState = {
      ...inBattle,
      floor: 5,
      battle: {
        ...inBattle.battle!,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        enemies: [fumeBoss],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: fumeBoss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
        },
      },
    };
    const gameoverState: RunState = {
      ...battleState,
      tick: battleState.tick + 1,
      phase: 'gameover',
      battle: null,
      party: {
        ...battleState.party,
        members: battleState.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      stats: {
        ...battleState.stats,
        maxFloorReached: 5,
        deathFloor: 5,
        deathCause: 'boss_ultimate',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    // Direct stateless projection with raw 'boss_ultimate' never leaks English ID
    const statelessVm = projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK });
    expect(statelessVm.settlement?.deathCauseName).not.toContain('boss_ultimate');
    expect(statelessVm.settlement?.deathCauseName).toContain('镇守绝技');

    // Stateful live view-model source tracks lastBattleBossArchetypeId across battle -> gameover
    let current: RunState = battleState;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot(); // observes battle with f5_abyss_fume
    current = gameoverState;
    const settledVm = source.getSnapshot();
    expect(settledVm.settlement?.deathCauseName).toBe('镇守绝技 · 瘴蚀兽');
    expect(settledVm.settlement?.defeatPostmortem).not.toBeNull();
    expect(settledVm.settlement!.defeatPostmortem!).toContain('火→水→木');
    expect(settledVm.settlement!.defeatPostmortem!.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(settledVm.settlement!.defeatPostmortem!, 'R14 #2 live f5_abyss_fume postmortem');
  });

  it('produces accurate, distinct <= 65-char postmortem copy for all 5 boss archetypes via bossArchetypeId AND enemyName+floorReached', () => {
    const archetypes: ReadonlyArray<{
      readonly id: BossArchetypeId;
      readonly enemyName: string;
      readonly floor: number;
      readonly expectedTokens: readonly string[];
    }> = [
      {
        id: 'f3_abyss',
        enemyName: '渊蚀兽',
        floor: 3,
        expectedTokens: ['镇守', '渊蚀兽', '破盾', '[1/2/3]'],
      },
      {
        id: 'f3_kiln',
        enemyName: '窑烬兽',
        floor: 3,
        expectedTokens: ['镇守', '窑烬兽', '穿盾', '转火', '[1/2/3]'],
      },
      {
        id: 'f3_fume',
        enemyName: '瘴蚀兽',
        floor: 3,
        expectedTokens: ['镇守', '「瘴蚀兽」', '护卫', '[1/2/3]'],
      },
      {
        id: 'f5_warden_brazier',
        enemyName: '炉烬兽',
        floor: 5,
        expectedTokens: ['镇守', '炉烬兽', '金→火→土', '穿盾', '[1/2/3]'],
      },
      {
        id: 'f5_abyss_fume',
        enemyName: '瘴蚀兽',
        floor: 5,
        expectedTokens: ['镇守', '「瘴蚀兽」', '火→水→木', '[1/2/3]'],
      },
    ];

    const distinctTips = new Set<string>();
    for (const entry of archetypes) {
      const byArchId = buildDefeatPostmortemTip({
        ...basePostmortem,
        floorReached: entry.floor,
        bossArchetypeId: entry.id,
        deathCauseName: '镇守绝技',
      });
      const byEnemyAndFloor = buildDefeatPostmortemTip({
        ...basePostmortem,
        floorReached: entry.floor,
        deathCauseName: `镇守绝技 · ${entry.enemyName}`,
      });
      expect(byArchId).not.toBeNull();
      expect(byEnemyAndFloor).toBe(byArchId);
      expect(byArchId!.length, `${entry.id} exceeded 65 chars: "${byArchId}"`).toBeLessThanOrEqual(65);
      for (const token of entry.expectedTokens) {
        expect(byArchId!, `${entry.id} missing "${token}"`).toContain(token);
      }
      assertCleanPlayerCopy(byArchId!, `R14 #2 tailored ${entry.id}`);
      distinctTips.add(byArchId!);
    }
    expect(distinctTips.size).toBe(5);

    // Fallback with no archetype & no enemyName preserves '遇镇守强敌时'
    const fallback = buildDefeatPostmortemTip({
      ...basePostmortem,
      deathCauseName: '镇守绝技',
    });
    expect(fallback!).toContain('遇镇守强敌时');
    expect(fallback!.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(fallback!, 'R14 #2 boss fallback');

    // Static redline verification on src/ui/liveAdapter.ts
    const adapterSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
  });
});

// =============================================================================
// Defect 3: Sparse battle.enemies Target & Boss Parity ([QA-R13-NitE])
// =============================================================================

describe('R14 Track B #3: Sparse battle.enemies target selection & bossState.bossUid parity', () => {
  it('resolves selectedTargetIndex against raw battle.enemies before compacting nulls and identifies boss by bossState.bossUid', () => {
    const base = enterFirstBattle(14301);
    const boss = makeCreature('corrode_abyss', 'boss_abyss_uid', 'front', {
      hp: 80,
      maxHp: 120,
      shield: 20,
    });
    const add = makeCreature('corrode_silt', 'add_silt_uid', 'back', {
      hp: 35,
      maxHp: 50,
      shield: 0,
    });

    // Case A: sparse [null, boss, add] — raw index 1 is boss, raw index 2 is add
    const sparseState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        isBoss: true,
        pactTargetUid: boss.uid,
        enemies: [null as unknown as CreatureInstance, boss, add],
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
    const vmSelectBoss = projectRunStateToViewModel(sparseState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmSelectBoss.battle?.binding?.targetInstanceId).toBe(boss.uid);

    const vmSelectAdd = projectRunStateToViewModel(sparseState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmSelectAdd.battle?.binding?.targetInstanceId).toBe(add.uid);

    // Case B: non-zero boss slot [add, boss] — bossState.bossUid determines isBoss & isTargetBoss (NOT idx === 0!)
    const reorderedState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        isBoss: true,
        pactTargetUid: add.uid,
        brokenEnemyUids: [],
        enemyShieldBroken: false,
        enemies: [add, boss],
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
    const vmReorderedSelectBoss = projectRunStateToViewModel(reorderedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const addFoeView = vmReorderedSelectBoss.battle?.foes.find((f) => f.instanceId === add.uid);
    const bossFoeView = vmReorderedSelectBoss.battle?.foes.find((f) => f.instanceId === boss.uid);
    expect(addFoeView?.isBoss).toBe(false);
    expect(bossFoeView?.isBoss).toBe(true);
    expect(vmReorderedSelectBoss.battle?.binding?.targetInstanceId).toBe(boss.uid);
    // Boss species without explicit species bondCondition gets shield_broken fallback when recognized as boss;
    // selecting non-boss add at slot 0 must NOT mark add as boss.
    expect(addFoeView?.isBoss).toBe(false);
  });
});

// =============================================================================
// Defect 4: Boss Tactical Coach rowTarget === 'back' & Scout Fainted Lead Guard
// =============================================================================

describe('R14 Track B #4: Boss tactical coach manual rowTarget=back override & scout fainted lead guard', () => {
  it('verifies live sim manual targetIndex overrides rowTarget=back and allows coach to recommend it ONLY when manually locked on Boss', () => {
    const base = enterFirstBattle(14401, [
      { speciesId: 'echo_eave' }, // [J] echo_bell (metal, rowTarget: 'back')
      { speciesId: 'seal_stele' },
      { speciesId: 'corrode_moss' },
    ]);
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p3Charge = spec.phaseCharges[3]!;
    const boss = makeCreature('corrode_fume', 'boss_f5_wood', 'front', {
      element: 'wood',
      hp: 40,
      maxHp: 110,
      shield: 40,
      spd: 5,
      skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
    });
    const backAdd = makeCreature('corrode_moss', 'add_back_moss', 'back', {
      element: 'water',
      hp: 45,
      maxHp: 45,
      shield: 0,
      spd: 4,
    });
    const echoLead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 90,
      maxHp: 90,
      atk: 26,
      spd: 20,
      charge: 0, // Only [J] echo_bell (metal, rowTarget: 'back') is castable
      skillIds: ['echo_bell', 'echo_snap', 'echo_wind'],
    });
    const state: RunState = {
      ...base,
      floor: 5,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [echoLead, base.party.members[1]!, base.party.members[2]!],
      },
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: boss.uid,
        enemies: [boss, backAdd],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: p3Charge.ultimateId,
            element: p3Charge.element,
            targetRow: p3Charge.targetRow,
            basePower: p3Charge.basePower,
            pierceShield: p3Charge.pierceShield,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: [...p3Charge.interruptKinds],
            backlashDamageBp: p3Charge.backlashDamageBp,
            backlashWeakness: p3Charge.backlashWeakness,
            backlashVulnerable: p3Charge.backlashVulnerable,
            applyCorrode: p3Charge.applyCorrode,
            applyVulnerable: p3Charge.applyVulnerable,
          },
        },
      },
    };

    // 1. Live sim proof: manual targetIndex: 0 with rowTarget='back' echo_bell hits front Wood Boss and interrupts!
    const afterManual = step(
      state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterManual.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
      'Live sim must allow explicit targetIndex=0 to override rowTarget=back and hit front Boss',
    ).toBe(true);

    // 2. Live sim control: omitted targetIndex with rowTarget='back' echo_bell snipes back add instead (does NOT interrupt Boss)
    const afterAuto = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(
      afterAuto.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
      'Auto targetIndex=undefined must still snipe back add',
    ).toBe(false);

    // 3. Tactical coach with manual lock on Boss (hasManualTargetSelection = true, selectedTargetIndex = 0) recommends echo_bell!
    const vmManualBoss = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hintManual = resolveBossBattleTacticalHint(state, vmManualBoss, CONTENT_PACK, true);
    expect(hintManual).not.toBeNull();
    expect(hintManual!.text).toContain('檐铃惊夜');
    expect(hintManual!.highlightAction).toBe('skill0');

    // 4. Tactical coach WITHOUT manual lock (hasManualTargetSelection = false) still suppresses auto-back-snipe echo_bell!
    const vmAuto = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const hintAuto = resolveBossBattleTacticalHint(state, vmAuto, CONTENT_PACK, false);
    expect(hintAuto?.text ?? '').not.toContain('檐铃惊夜');

    // 5. Even when hasManualTargetSelection = true, if bindingView is null (unverified target),
    // rowTarget='back' relaxation must NOT fire.
    const vmNullBinding = {
      ...vmManualBoss,
      battle: vmManualBoss.battle !== null ? { ...vmManualBoss.battle, binding: null } : null,
    };
    const hintNullBinding = resolveBossBattleTacticalHint(state, vmNullBinding, CONTENT_PACK, true);
    expect(hintNullBinding?.text ?? '').not.toContain('檐铃惊夜');
  });

  it('guards resolveNearbyRoamerScout when lead is fainted so it never falsely emits 五行平势', () => {
    const baseInput = {
      phase: 'explore' as const,
      playerPos: { x: 5, y: 5 },
      width: 12,
      height: 12,
      visible: Array.from({ length: 144 }, () => true),
      encounters: [
        {
          id: 'enc_metal',
          speciesId: 'echo_eave',
          element: 'metal' as const,
          tier: 'common' as const,
          pos: { x: 7, y: 5 },
          aiState: 'idle' as const,
          resolved: false,
        },
      ],
      codex: { discoveredSpeciesIds: ['echo_eave'] },
      content: CONTENT_PACK,
    };

    // Fainted lead + non-countering living bench -> MUST NOT emit '五行平势'
    const faintedNoCounter = resolveNearbyRoamerScout({
      ...baseInput,
      party: {
        activeIndex: 0,
        members: [
          { speciesId: 'echo_eave', element: 'metal', hp: 0 },
          { speciesId: 'seal_stele', element: 'earth', hp: 60 },
        ],
      },
    });
    expect(faintedNoCounter).not.toBeNull();
    expect(faintedNoCounter!.matchupTag).not.toBe('五行平势');
    expect(faintedNoCounter!.label).not.toContain('五行平势');
    expect(faintedNoCounter!.tone).toBe('danger');
    expect(faintedNoCounter!.matchupTag).toContain('[2]');
    assertCleanPlayerCopy(faintedNoCounter!.label, 'R14 #4b fainted lead no counter');

    // Fainted lead + countering living bench at [2] -> warns fainted lead + recommends [2]
    const faintedWithCounter = resolveNearbyRoamerScout({
      ...baseInput,
      party: {
        activeIndex: 0,
        members: [
          { speciesId: 'echo_eave', element: 'metal', hp: 0 },
          { speciesId: 'ember_candle', element: 'fire', hp: 55 },
        ],
      },
    });
    expect(faintedWithCounter).not.toBeNull();
    expect(faintedWithCounter!.tone).toBe('danger');
    expect(faintedWithCounter!.counterSlotNumber).toBe(2);
    expect(faintedWithCounter!.matchupTag).toContain('[2]');
    expect(faintedWithCounter!.label).not.toContain('五行平势');
    assertCleanPlayerCopy(faintedWithCounter!.label, 'R14 #4b fainted lead with counter');
  });
});

// =============================================================================
// Defect 5: Switch-Forecast Boss Parity (multi-phase loop, chargeOnEnter, clamp)
// =============================================================================

describe('R14 Track B #5: Switch-forecast boss parity (single-transition per step, NaN threshold guard, carried charge clamp, P2->P3 skill shift)', () => {
  it('matches live combat.ts single-transition-per-action semantics on switch_active and ignores malformed NaN phaseThresholdsBp', () => {
    const base = enterFirstBattle(14501, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p1Charge = spec.phaseCharges[1]!;

    // f5_abyss_fume starts in Phase 1 with hp already below both P2 (70%) and P3 (45%) thresholds,
    // releasing carried charge (remainingTurns: 1).
    // Live combat.ts:2197 + 4888-4907 executes AT MOST ONE phase transition per runBossPostAction call:
    // switch_active advances P1->P2 (Water, non-pierce 480, absorbed by earthBench's 60 shield),
    // and P2->P3 only triggers AFTER the ultimate fires (combat.ts:3429).
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_double_skip', 'front', {
      element: 'fire',
      hp: 40,
      maxHp: 100,
      atk: 30,
      def: 12,
      spd: 6,
      shield: 0,
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 100,
      maxHp: 100,
      spd: 20,
      statuses: [{ id: 'pending_echo', stacks: 2, duration: 1 }],
    });
    const earthBench = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 20,
      spd: 8,
      shield: 60,
    });

    const p1DoubleSkipState: RunState = {
      ...base,
      floor: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [leadUnit, earthBench],
      },
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: fumeBoss.uid,
        enemies: [fumeBoss],
        enemyIntents: [
          {
            actorUid: fumeBoss.uid,
            skillId: p1Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 60,
          },
        ],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: fumeBoss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: p1Charge.ultimateId,
            element: p1Charge.element,
            targetRow: p1Charge.targetRow,
            basePower: p1Charge.basePower,
            pierceShield: p1Charge.pierceShield,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...p1Charge.interruptKinds],
            backlashDamageBp: p1Charge.backlashDamageBp,
            backlashWeakness: p1Charge.backlashWeakness,
            backlashVulnerable: p1Charge.backlashVulnerable,
            applyCorrode: p1Charge.applyCorrode,
            applyVulnerable: p1Charge.applyVulnerable,
          },
        },
      },
    };

    const liveAfterSwitch = step(
      p1DoubleSkipState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const liveBenchAfter = liveAfterSwitch.party.members.find((m) => m.uid === earthBench.uid)!;
    const liveBenchHpLoss = earthBench.hp - liveBenchAfter.hp;

    const vmSkip = projectRunStateToViewModel(p1DoubleSkipState, { content: CONTENT_PACK });
    const skipForecast = vmSkip.party[1]?.switchForecast;
    expect(skipForecast).toBeDefined();
    // Exact parity against live step(): P2 Water non-pierce (shield absorbs 60), NOT P3 Wood pierceShield!
    expect(skipForecast!.estimatedNetDamage).toBe(liveBenchHpLoss);
    expect(skipForecast!.estimatedNetDamage).toBeLessThan(skipForecast!.estimatedIncomingDamage);

    // Malformed NaN phaseThresholdsBp must NOT falsely trigger a P1->P2 transition
    const nanThreshState: RunState = {
      ...p1DoubleSkipState,
      battle: {
        ...p1DoubleSkipState.battle!,
        bossState: {
          ...p1DoubleSkipState.battle!.bossState!,
          phaseThresholdsBp: [Number.NaN, 4500],
        },
      },
    };
    const liveNan = step(nanThreshState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveNanHpLoss = earthBench.hp - liveNan.party.members.find((m) => m.uid === earthBench.uid)!.hp;
    const vmNan = projectRunStateToViewModel(nanThreshState, { content: CONTENT_PACK });
    expect(vmNan.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveNanHpLoss);
  });

  it('clamps carried charge remainingTurns/totalTurns per mechanics.ts:657-664 so slower boss clamping 0->1 matches live switch_active', () => {
    const base = enterFirstBattle(14502, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Charge = spec.phaseCharges[2]!;

    // Boss in Phase 2 at P3 HP threshold (45) with malformed remainingTurns: 0 (clamps to 1 on P2->P3 per mechanics.ts:657-664).
    // Boss is slower than lead (spd 6 < 20), so switch_active transitions P2->P3 FIRST, clamping remainingTurns 0->1,
    // and then boss releases its P3 Wood pierceShield ultimate on the same turn!
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_clamp', 'front', {
      element: 'water',
      hp: 45,
      maxHp: 100,
      atk: 28,
      def: 14,
      spd: 6,
      shield: 0,
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 100,
      maxHp: 100,
      spd: 20,
      statuses: [],
    });
    const earthBench = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 600,
      maxHp: 600,
      def: 20,
      spd: 8,
      shield: 40,
    });
    const state: RunState = {
      ...base,
      floor: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [leadUnit, earthBench],
      },
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: fumeBoss.uid,
        enemies: [fumeBoss],
        enemyIntents: [
          {
            actorUid: fumeBoss.uid,
            skillId: p2Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 70,
          },
        ],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: fumeBoss.uid,
          phase: 2,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: p2Charge.ultimateId,
            element: p2Charge.element,
            targetRow: p2Charge.targetRow,
            basePower: p2Charge.basePower,
            pierceShield: p2Charge.pierceShield,
            remainingTurns: 0,
            totalTurns: 5,
            interruptKinds: [...p2Charge.interruptKinds],
            backlashDamageBp: p2Charge.backlashDamageBp,
            backlashWeakness: p2Charge.backlashWeakness,
            backlashVulnerable: p2Charge.backlashVulnerable,
            applyCorrode: p2Charge.applyCorrode,
            applyWeakness: p2Charge.applyWeakness,
          },
        },
      },
    };

    const liveAfterSwitch = step(
      state,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const liveBenchAfter = liveAfterSwitch.party.members.find((m) => m.uid === earthBench.uid)!;
    const liveBenchHpLoss = earthBench.hp - liveBenchAfter.hp;
    expect(liveBenchHpLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedNetDamage).toBe(liveBenchHpLoss);
  });

  it('matches live P2->P3 phaseSkillIds & Wood-shift damage parity on uncharged switch turn', () => {
    const base = enterFirstBattle(14503, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    // Uncharged Phase 2 boss at P3 threshold (45/100) transitions to Phase 3 (Wood, chargeOnEnter: true,
    // phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom']) when player switches, then acts with Wood skill.
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_charge_on_enter', 'front', {
      element: 'water',
      hp: 45,
      maxHp: 100,
      atk: 26,
      def: 14,
      spd: 6,
      shield: 0,
      skillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma'],
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 100,
      maxHp: 100,
      spd: 20,
    });
    const earthBench = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 250,
      maxHp: 250,
      def: 16,
      spd: 8,
      shield: 0,
    });
    const spoutSkill = CONTENT_PACK.skills.find((sk) => sk.id === 'corrode_spout')!;
    const spoutDmgEffect = spoutSkill.effects!.find((ef) => ef.kind === 'damage')!;
    const authenticSpoutDmg = computeIntegerSkillDamage({
      attackerAtk: fumeBoss.atk,
      skillPower: 100,
      basePower: spoutDmgEffect.power,
      powerScaleBp: fumeBoss.powerScaleBp ?? 10000,
      attackElement: spoutSkill.element,
      defenderDef: leadUnit.def,
      defenderElement: leadUnit.element,
      defenderRow: leadUnit.row,
      attackerClan: fumeBoss.clan,
      attackerHp: fumeBoss.hp,
      attackerMaxHp: fumeBoss.maxHp,
      defenseBp: 10000,
    }).totalDamage;
    const state: RunState = {
      ...base,
      floor: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [leadUnit, earthBench],
      },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: fumeBoss.uid,
        enemies: [fumeBoss],
        enemyIntents: [
          {
            actorUid: fumeBoss.uid,
            skillId: 'corrode_spout',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: authenticSpoutDmg,
          },
        ],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: fumeBoss.uid,
          phase: 2,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
        },
      },
    };

    const liveAfterSwitch = step(
      state,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(liveAfterSwitch.battle?.bossState?.phase).toBe(3);
    expect(liveAfterSwitch.battle?.bossState?.charge).not.toBeNull();
    const liveBenchAfter = liveAfterSwitch.party.members.find((m) => m.uid === earthBench.uid)!;
    const liveBenchHpLoss = earthBench.hp - liveBenchAfter.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedNetDamage).toBe(liveBenchHpLoss);
  });
});
