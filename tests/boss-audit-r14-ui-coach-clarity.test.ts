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
  type ContentPack,
  type CreatureInstance,
  type Element,
  type RunState,
  type SimEvent,
  type SkillDef,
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

    // 4. Tactical coach WITHOUT manual lock (hasManualTargetSelection = false) guides [Tab] lock onto Boss
    // before casting rowTarget='back' echo_bell, and MUST keep highlightAction === null (never blind-pulse [J]!).
    const vmAuto = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const hintAuto = resolveBossBattleTacticalHint(state, vmAuto, CONTENT_PACK, false);
    expect(hintAuto).not.toBeNull();
    expect(hintAuto!.text).toContain('[Tab]');
    expect(hintAuto!.text).toContain('檐铃惊夜');
    expect(hintAuto!.highlightAction).toBeNull();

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
    // Single-action switch_active (no outgoing pending_echo): combat.ts:2197 executes AT MOST ONE
    // phase transition per runBossPostAction call -> P1->P2 (Water, non-pierce 480, absorbed by 60 shield),
    // and P2->P3 only triggers AFTER the ultimate fires (combat.ts:3429).
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 100,
      maxHp: 100,
      spd: 20,
      statuses: [],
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

    // [R24-1] Two-step parity when outgoing lead DOES hold pending_echo=2:
    // outgoing discharge resolves P1->P2 BEFORE incoming on_enter (combat.ts:2176 & liveAdapter.ts:7294),
    // then incoming on_enter post-action resolves P2->P3 -> both live step() and switchForecast match P3 Wood pierceShield!
    const twoStepBench = { ...earthBench, hp: 600, maxHp: 600 };
    const twoStepEchoState: RunState = {
      ...p1DoubleSkipState,
      party: {
        ...p1DoubleSkipState.party,
        members: [
          { ...leadUnit, statuses: [{ id: 'pending_echo', stacks: 2, duration: 1 }] },
          twoStepBench,
        ],
      },
    };
    const liveTwoStep = step(twoStepEchoState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveTwoStepLoss = twoStepBench.hp - liveTwoStep.party.members.find((m) => m.uid === earthBench.uid)!.hp;
    const vmTwoStep = projectRunStateToViewModel(twoStepEchoState, { content: CONTENT_PACK });
    const twoStepForecast = vmTwoStep.party[1]?.switchForecast;
    expect(twoStepForecast).toBeDefined();
    expect(twoStepForecast!.estimatedNetDamage).toBe(liveTwoStepLoss);
    expect(twoStepForecast!.estimatedIncomingDamage - twoStepForecast!.estimatedNetDamage).toBeLessThan(earthBench.shield);
    expect(twoStepForecast!.estimatedNetDamage).toBeGreaterThan(skipForecast!.estimatedNetDamage);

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

// =============================================================================
// Audit cbb999eb Closures (#2, #3, #5b)
// =============================================================================

describe('Audit cbb999eb #2/#3/#5b: Boss whisper ult+phase retention, switch-forecast parity, and tactical hint element fallback', () => {
  it('#2 [P1] formatLatestWhisper preserves Boss Ultimate + Phase Transition + Element Shift + Charge Start in same turn (live step() parity & <= 55 CJK-em)', () => {
    const base = enterFirstBattle(14601, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Charge = spec.phaseCharges[2]!;

    // 1. Live step() parity: f5_abyss_fume in Phase 2 (Water) at 46/100 HP with corrode:1 unleashes P2 ultimate
    // 「冥渊覆潮」, then EOT corrode pushes it to 45 (P2->P3 threshold) -> boss_phase_changed(2->3) +
    // boss_element_shifted(water->wood) + chargeOnEnter boss_charge_started(破晓毒渊). Party survives.
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_ult_then_p3', 'front', {
      element: 'water',
      hp: 46,
      maxHp: 100,
      atk: 20,
      def: 14,
      spd: 6,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 1, duration: 1 }],
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 500,
      maxHp: 500,
      def: 20,
      spd: 20,
      shield: 40,
    });
    const benchUnit = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 500,
      maxHp: 500,
      def: 20,
      spd: 10,
      shield: 40,
    });
    const liveState: RunState = {
      ...base,
      tick: 42,
      floor: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [leadUnit, benchUnit],
      },
      battle: {
        ...base.battle!,
        turn: 4,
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
            estimatedDamage: 60,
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
            remainingTurns: 1,
            totalTurns: 2,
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

    const after = step(liveState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.phase).toBe('battle');
    expect(after.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')).toBe(true);
    expect(after.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 3)).toBe(true);
    expect(after.lastEvents.some((e) => e.type === 'boss_element_shifted' && e.toElement === 'wood')).toBe(true);
    expect(after.lastEvents.some((e) => e.type === 'boss_charge_started' && e.element === 'wood')).toBe(true);

    const liveVm = projectRunStateToViewModel(after, { content: CONTENT_PACK });
    const liveLine = liveVm.latestEventLine ?? '';
    expect(liveLine, `Dropped ultimate in "${liveLine}"`).toContain('冥渊覆潮');
    expect(liveLine, `Missing phase title in "${liveLine}"`).toContain('终夜归瘴');
    expect(liveLine, `Missing element shift in "${liveLine}"`).toContain('转木行');
    expect(liveLine, `Missing counter guidance in "${liveLine}"`).toContain('改惧金');
    expect(liveLine, `Missing P3 chargeOnEnter in "${liveLine}"`).toContain('蓄力「破晓毒渊」2回');
    expect(measureCjkEm(liveLine), `Whisper too wide (${measureCjkEm(liveLine)} em): "${liveLine}"`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(liveLine, 'Audit cbb999eb #2 live ult+P3+shift+charge');

    // 2. Non-dense ult + phase-only (f3_abyss summon blocked) uses compact `绝技「渊潮覆坛」后·`
    const nonDenseVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'boss_f3_abyss_ult',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 32,
            targetsHit: 2,
            phase: 1,
            targetRow: 'all',
          },
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f3_abyss_ult',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 84,
            spdDelta: 1,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const nonDenseLine = nonDenseVm.latestEventLine ?? '';
    expect(nonDenseLine).toContain('绝技「渊潮覆坛」后·');
    expect(nonDenseLine).toContain('浊渊唤潮');
    expect(measureCjkEm(nonDenseLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(nonDenseLine, 'Audit cbb999eb #2 non-dense ult+phase');

    // 3. Max-dense double-phase + summon + double shift + chargeStart + ultimate stays <= 55 CJK-em even at #999
    const maxDenseVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 999,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_max',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'boss_f5_max',
            fromElement: 'fire',
            toElement: 'water',
            phase: 2,
          },
          {
            type: 'boss_summoned',
            bossUid: 'boss_f5_max',
            summonedUid: 'add_moss_max',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 4800,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'boss_f5_max',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'water',
            totalDamage: 54,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f5_max',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 2,
            toPhase: 3,
            shieldGained: 24,
            spdDelta: 2,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'boss_f5_max',
            fromElement: 'water',
            toElement: 'wood',
            phase: 3,
          },
          {
            type: 'boss_charge_started',
            bossUid: 'boss_f5_max',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'wood',
            remainingTurns: 2,
            shieldGained: 44,
            interruptKinds: ['counter_element', 'shield_break'],
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    const maxDenseLine = maxDenseVm.latestEventLine ?? '';
    expect(maxDenseLine).toContain('「冥渊覆潮」后·');
    expect(maxDenseLine).toContain('连破三阶');
    expect(maxDenseLine).toContain('召「苔蚀兽」');
    expect(maxDenseLine).toContain('转火→水→木（改惧金）');
    expect(maxDenseLine).toContain('蓄力「破晓毒渊」2回');
    expect(measureCjkEm(maxDenseLine), `Max-dense ult whisper too wide (${measureCjkEm(maxDenseLine)} em): "${maxDenseLine}"`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(maxDenseLine, 'Audit cbb999eb #2 max-dense ult+double-phase');

    // 4. Gameover wipe with phase + ult keeps existing wipe ultimate whisper unchanged
    const wipeVm = projectRunStateToViewModel(
      {
        ...base,
        phase: 'gameover',
        battle: null,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_f3_fume_wipe',
            archetypeId: 'f3_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 58,
            spdDelta: 1,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'boss_f3_fume_wipe',
            ultimateId: 'fume_blight',
            element: 'fire',
            totalDamage: 62,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(wipeVm.latestEventLine ?? '').toContain('首领倾泻绝技「焦瘴覆阵」');
    expect(wipeVm.latestEventLine ?? '').toContain('62');
  });

  it('#3a [P1] switchForecast mirrors live boss ultimate snapshot/post-loop on_hit, applySelfEmber, and promoted on_break timing', () => {
    // 3a-i: Mid-AoE on_hit weakness snapshot parity — faster foe kills slot0 so slot1 (uni_rubble_ward)
    // is promoted to front before boss AoE ultimate; slot1's on_hit must NOT weaken boss before hitting slot2!
    const base = enterFirstBattle(14501, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
      { speciesId: 'corrode_moss' },
    ]);
    const abyssSpec = getBossArchetypeSpec('f3_abyss')!;
    const p1Ult = abyssSpec.phaseCharges[1]!;

    const boss = makeCreature('corrode_abyss', 'boss_f3_ult_timing', 'front', {
      element: 'water',
      hp: 200,
      maxHp: 200,
      atk: 34,
      def: 14,
      spd: 6,
      shield: 0,
      powerScaleBp: 10000,
    });
    const fastAdd = makeCreature('corrode_moss', 'add_fast_killer', 'back', {
      hp: 60,
      maxHp: 60,
      atk: 30,
      def: 10,
      spd: 30,
      skillIds: ['corrode_spore'],
      powerScaleBp: 10000,
    });
    const slot0 = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 1,
      maxHp: 100,
      def: 10,
      spd: 15,
      shield: 0,
    });
    const slot1 = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 14,
      spd: 10,
      shield: 0,
      skillIds: ['seal_gavel', 'uni_rubble_ward'],
    });
    const slot2 = makeCreature('corrode_moss', base.party.members[2]!.uid, 'back', {
      element: 'wood',
      hp: 300,
      maxHp: 300,
      def: 12,
      spd: 8,
      shield: 0,
      skillIds: ['corrode_spore'],
    });
    const fastSkill = CONTENT_PACK.skills.find((s) => s.id === 'corrode_spore')!;
    const fastAddDmg = computeIntegerSkillDamage({
      attackerAtk: fastAdd.atk,
      skillPower: 100,
      basePower: fastSkill.effects!.find((e) => e.kind === 'damage')!.power,
      powerScaleBp: 10000,
      attackElement: fastSkill.element,
      defenderDef: slot0.def,
      defenderElement: slot0.element,
      defenderRow: 'front',
      attackerClan: fastAdd.clan,
      attackerHp: fastAdd.hp,
      attackerMaxHp: fastAdd.maxHp,
      defenseBp: 10000,
    }).totalDamage;

    const onHitState: RunState = {
      ...base,
      floor: 3,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [slot0, slot1, slot2] },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        pactTargetUid: boss.uid,
        enemies: [boss, fastAdd],
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: p1Ult.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 60,
          },
          {
            actorUid: fastAdd.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: fastAddDmg,
          },
        ],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: p1Ult.ultimateId,
            element: p1Ult.element,
            targetRow: p1Ult.targetRow,
            basePower: p1Ult.basePower,
            pierceShield: p1Ult.pierceShield,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...p1Ult.interruptKinds],
            backlashDamageBp: p1Ult.backlashDamageBp,
            backlashWeakness: p1Ult.backlashWeakness,
            backlashVulnerable: p1Ult.backlashVulnerable,
            applyCorrode: p1Ult.applyCorrode,
            applyWeakness: p1Ult.applyWeakness,
          },
        },
      },
    };

    const liveOnHit = step(onHitState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    const liveSlot2Loss = slot2.hp - liveOnHit.party.members.find((m) => m.uid === slot2.uid)!.hp;
    const vmOnHit = projectRunStateToViewModel(onHitState, { content: CONTENT_PACK });
    expect(vmOnHit.party[2]?.switchForecast?.estimatedNetDamage).toBe(liveSlot2Loss);

    // 3a-ii: Boss ultimate with applyVulnerable + applySelfEmber + on_break passive AND active faint
    // promotion remapping effectiveUltBroken -> promoted replacement takes on_break damage with ember+vuln!
    const brazierSpec = getBossArchetypeSpec('f5_warden_brazier')!;
    const brazierP1 = brazierSpec.phaseCharges[1]!;
    const brazierBoss = makeCreature('ember_kiln', 'boss_f5_brazier_break', 'front', {
      element: 'metal',
      clan: 'ember',
      hp: 200,
      maxHp: 200,
      atk: 32,
      def: 16,
      spd: 6,
      shield: 0,
      skillIds: ['ember_furnace', 'uni_root_crack'],
      powerScaleBp: 10000,
    });
    const leadAlive = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 400,
      maxHp: 400,
      def: 14,
      spd: 20,
      shield: 0,
    });
    const shieldBench = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 400,
      maxHp: 400,
      def: 14,
      spd: 10,
      shield: 5,
    });
    const brazierState: RunState = {
      ...base,
      floor: 5,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadAlive, shieldBench] },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f5_boss_warden_brazier',
        pactTargetUid: brazierBoss.uid,
        enemies: [brazierBoss],
        enemyIntents: [
          {
            actorUid: brazierBoss.uid,
            skillId: brazierP1.ultimateId,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 70,
          },
        ],
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid: brazierBoss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: brazierP1.ultimateId,
            element: brazierP1.element,
            targetRow: brazierP1.targetRow,
            basePower: brazierP1.basePower,
            pierceShield: brazierP1.pierceShield,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...brazierP1.interruptKinds],
            backlashDamageBp: brazierP1.backlashDamageBp,
            backlashWeakness: brazierP1.backlashWeakness,
            backlashVulnerable: brazierP1.backlashVulnerable,
            applyVulnerable: brazierP1.applyVulnerable,
            applySelfEmber: brazierP1.applySelfEmber,
          },
        },
      },
    };
    const liveBrazier = step(brazierState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const liveBenchBrazierLoss =
      shieldBench.hp - liveBrazier.party.members.find((m) => m.uid === shieldBench.uid)!.hp;
    const vmBrazier = projectRunStateToViewModel(brazierState, { content: CONTENT_PACK });
    expect(vmBrazier.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveBenchBrazierLoss);

    // 3a-iii: Active faints with shield broken during ultimate -> effectiveUltBroken remaps to promoted slot2!
    const breakBoss = makeCreature('corrode_abyss', 'boss_f3_break_promote', 'front', {
      element: 'water',
      hp: 200,
      maxHp: 200,
      atk: 30,
      def: 14,
      spd: 6,
      shield: 0,
      skillIds: ['corrode_spout', 'uni_root_crack'],
      powerScaleBp: 10000,
    });
    const fragileLead = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 1,
      maxHp: 100,
      def: 10,
      spd: 15,
      shield: 0,
    });
    const fragileMid = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 5,
      maxHp: 100,
      def: 10,
      spd: 10,
      shield: 1,
      skillIds: ['seal_gavel'],
    });
    const survivorSlot2 = makeCreature('corrode_moss', base.party.members[2]!.uid, 'back', {
      element: 'wood',
      hp: 400,
      maxHp: 400,
      def: 12,
      spd: 8,
      shield: 0,
      skillIds: ['corrode_spore'],
    });
    const promoteState: RunState = {
      ...onHitState,
      party: { ...base.party, activeIndex: 0, members: [fragileLead, fragileMid, survivorSlot2] },
      battle: {
        ...onHitState.battle!,
        pactTargetUid: breakBoss.uid,
        enemies: [breakBoss, fastAdd],
        enemyIntents: [
          {
            actorUid: breakBoss.uid,
            skillId: p1Ult.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 60,
          },
          {
            actorUid: fastAdd.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: fastAddDmg,
          },
        ],
        bossState: {
          ...onHitState.battle!.bossState!,
          bossUid: breakBoss.uid,
        },
      },
    };
    const livePromote = step(promoteState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    const livePromoteSlot2Loss =
      survivorSlot2.hp - livePromote.party.members.find((m) => m.uid === survivorSlot2.uid)!.hp;
    const vmPromote = projectRunStateToViewModel(promoteState, { content: CONTENT_PACK });
    expect(vmPromote.party[2]?.switchForecast?.estimatedNetDamage).toBe(livePromoteSlot2Loss);
  });

  it('#3b [P1] switchForecast clamps f3_kiln hp_pct recoil at boss phase HP floor (matching combat.ts:2965)', () => {
    const base = enterFirstBattle(14502, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    // f3_kiln at 52/100 HP (Phase 1, threshold 50%) casts ember_furnace (11% hp_pct recoil).
    // Live combat.ts:2965 clamps recoil at 50 HP (missingHpBp = 5000), NOT 41 HP (missingHpBp = 5900).
    const kilnBoss = makeCreature('ember_kiln', 'boss_f3_kiln_recoil', 'front', {
      element: 'earth',
      clan: 'ember',
      hp: 52,
      maxHp: 100,
      atk: 34,
      def: 14,
      spd: 6,
      shield: 0,
      skillIds: ['ember_furnace'],
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 300,
      maxHp: 300,
      def: 12,
      spd: 20,
      shield: 0,
    });
    const benchUnit = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 12,
      spd: 10,
      shield: 50,
    });
    const furnaceSkill = CONTENT_PACK.skills.find((s) => s.id === 'ember_furnace')!;
    const furnacePower = furnaceSkill.effects!.find((e) => e.kind === 'damage')!.power;
    // Mirror combat.ts:542-544 turn-start intent estimate (unclamped 52 - 11 = 41)
    const intentEstDmg = computeIntegerSkillDamage({
      attackerAtk: kilnBoss.atk,
      skillPower: 100,
      basePower: furnacePower,
      powerScaleBp: 10000,
      attackElement: furnaceSkill.element,
      defenderDef: leadUnit.def,
      defenderElement: leadUnit.element,
      defenderRow: 'front',
      attackerClan: kilnBoss.clan,
      skillClan: furnaceSkill.clan,
      attackerHp: 41,
      attackerMaxHp: 100,
      defenseBp: 10000,
    }).totalDamage;

    const kilnState: RunState = {
      ...base,
      floor: 3,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadUnit, benchUnit] },
      battle: {
        ...base.battle!,
        turn: 2,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: kilnBoss.uid,
        enemies: [kilnBoss],
        enemyIntents: [
          {
            actorUid: kilnBoss.uid,
            skillId: 'ember_furnace',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: intentEstDmg,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: kilnBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };

    const liveKiln = step(kilnState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveKiln.battle?.enemies[0]?.hp).toBe(50);
    const liveBenchLoss =
      benchUnit.hp - liveKiln.party.members.find((m) => m.uid === benchUnit.uid)!.hp;

    const vmKiln = projectRunStateToViewModel(kilnState, { content: CONTENT_PACK });
    expect(vmKiln.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveBenchLoss);
  });

  it('#3c [P1] switchForecast materializes Phase-2 boss summon in simEnemies so clear_adds does not falsely interrupt', () => {
    const base = enterFirstBattle(14604, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_silt' },
    ]);
    const fumeSpec = getBossArchetypeSpec('f3_fume')!;
    const p1Charge = fumeSpec.phaseCharges[1]!;

    // f3_fume (Phase 1, 50/100 HP at P2 threshold) is charging fume_blight (remainingTurns: 1, clear_adds).
    // Fast add (spd 25 > lead spd 12, 3 HP) acts first -> post-action transitions boss P1->P2 and summons
    // a 2nd back-row corrode_moss! Then player switches to corrode_silt whose on_enter corrode_ambush kills
    // only the 3-HP fast add. The newly summoned corrode_moss remains alive so clear_adds MUST NOT interrupt!
    const fumeBoss = makeCreature('corrode_fume', 'boss_f3_fume_summon_sim', 'front', {
      element: 'fire',
      hp: 50,
      maxHp: 100,
      atk: 26,
      def: 12,
      spd: 6,
      shield: 0,
      powerScaleBp: 10000,
    });
    const fragileAdd = makeCreature('corrode_moss', 'add_fast_3hp', 'back', {
      hp: 3,
      maxHp: 84,
      atk: 12,
      def: 8,
      spd: 25,
      shield: 0,
      skillIds: ['corrode_spore'],
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 300,
      maxHp: 300,
      def: 14,
      spd: 12,
      shield: 0,
    });
    const siltBench = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      hp: 300,
      maxHp: 300,
      atk: 18,
      def: 12,
      spd: 10,
      shield: 0,
      skillIds: ['corrode_spout', 'corrode_ambush'],
    });
    const sporeSkill = CONTENT_PACK.skills.find((s) => s.id === 'corrode_spore')!;
    const sporeDmg = computeIntegerSkillDamage({
      attackerAtk: fragileAdd.atk,
      skillPower: 100,
      basePower: sporeSkill.effects!.find((e) => e.kind === 'damage')!.power,
      powerScaleBp: 10000,
      attackElement: sporeSkill.element,
      defenderDef: leadUnit.def,
      defenderElement: leadUnit.element,
      defenderRow: 'front',
      attackerClan: fragileAdd.clan,
      attackerHp: fragileAdd.hp,
      attackerMaxHp: fragileAdd.maxHp,
      defenseBp: 10000,
    }).totalDamage;

    const summonState: RunState = {
      ...base,
      floor: 3,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadUnit, siltBench] },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f3_boss_fume',
        pactTargetUid: fumeBoss.uid,
        enemies: [fumeBoss, fragileAdd],
        enemyIntents: [
          {
            actorUid: fumeBoss.uid,
            skillId: p1Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 60,
          },
          {
            actorUid: fragileAdd.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: sporeDmg,
          },
        ],
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: fumeBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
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
            interruptMinWeakness: p1Charge.interruptMinWeakness,
            backlashDamageBp: p1Charge.backlashDamageBp,
            backlashWeakness: p1Charge.backlashWeakness,
            backlashVulnerable: p1Charge.backlashVulnerable,
            applyCorrode: p1Charge.applyCorrode,
          },
        },
      },
    };

    const liveSummon = step(summonState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(liveSummon.lastEvents.some((e) => e.type === 'boss_summoned')).toBe(true);
    expect(liveSummon.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')).toBe(true);
    const liveBenchLoss =
      siltBench.hp - liveSummon.party.members.find((m) => m.uid === siltBench.uid)!.hp;
    expect(liveBenchLoss).toBeGreaterThan(20);

    const vmSummon = projectRunStateToViewModel(summonState, { content: CONTENT_PACK });
    expect(vmSummon.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveBenchLoss);
  });

  it('#5b [P2] resolveBossBattleTacticalHint falls back to caster element when SkillDef.element is undefined (L2018, L2125, L2415)', () => {
    const base = enterFirstBattle(14605, [
      { speciesId: 'corrode_silt' },
      { speciesId: 'seal_stele' },
    ]);
    // Custom active skill omitting `element` (inherits caster's element per combat.ts:428).
    const elementlessStrike = {
      id: 'test_elementless_strike',
      name: '无相直击',
      description: '以本命五行挥击目标。',
      element: undefined as unknown as Element,
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      basePower: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    } satisfies SkillDef;
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, elementlessStrike],
    };

    const fireBoss = makeCreature('ember_kiln', 'boss_f3_kiln_elem_fallback', 'front', {
      element: 'fire',
      hp: 160,
      maxHp: 200,
      atk: 20,
      def: 12,
      spd: 6,
      shield: 0,
    });
    const waterActive = makeCreature('corrode_silt', base.party.members[0]!.uid, 'front', {
      element: 'water',
      hp: 200,
      maxHp: 200,
      skillIds: ['test_elementless_strike'],
    });
    const earthBench = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      skillIds: ['seal_gavel'],
    });

    // (a) L2018: Active counter-element interrupt with elementless skill on Water caster vs Fire boss
    const activeCounterState: RunState = {
      ...base,
      floor: 3,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [waterActive, earthBench] },
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        pactTargetUid: fireBoss.uid,
        enemies: [fireBoss],
        enemyIntents: [
          {
            actorUid: fireBoss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 40,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: fireBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'fire',
            targetRow: 'all',
            basePower: 300,
            pierceShield: true,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['counter_element'],
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const vmActiveCounter = projectRunStateToViewModel(activeCounterState, { content: customPack });
    const hintActiveCounter = resolveBossBattleTacticalHint(
      activeCounterState,
      vmActiveCounter,
      customPack,
    );
    expect(hintActiveCounter?.text ?? '').toContain('水行克制技「无相直击」');
    expect(hintActiveCounter?.highlightAction).toBe('skill0');

    // (b) L2125: Active shield-break counter-element fallback with elementless skill vs shielded Fire boss
    const shieldedFireBoss: CreatureInstance = { ...fireBoss, shield: 30 };
    const shieldCounterState: RunState = {
      ...activeCounterState,
      battle: {
        ...activeCounterState.battle!,
        enemies: [shieldedFireBoss],
        bossState: {
          ...activeCounterState.battle!.bossState!,
          charge: {
            ...activeCounterState.battle!.bossState!.charge!,
            pierceShield: false,
            interruptKinds: ['shield_break'],
          },
        },
      },
    };
    const vmShieldCounter = projectRunStateToViewModel(shieldCounterState, { content: customPack });
    const hintShieldCounter = resolveBossBattleTacticalHint(
      shieldCounterState,
      vmShieldCounter,
      customPack,
    );
    expect(hintShieldCounter?.text ?? '').toContain('施放克制技「无相直击」优先压盾破壁');
    expect(hintShieldCounter?.highlightAction).toBe('skill0');

    // (c) L2415: Bench counter-element switch hint with elementless skill on Water bench vs Fire boss
    const earthActive = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: 200,
      maxHp: 200,
      skillIds: ['seal_gavel'],
    });
    const waterBench = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      element: 'water',
      hp: 200,
      maxHp: 200,
      skillIds: ['test_elementless_strike'],
    });
    const benchCounterState: RunState = {
      ...activeCounterState,
      party: { ...base.party, activeIndex: 0, members: [earthActive, waterBench] },
      battle: {
        ...activeCounterState.battle!,
        bossState: {
          ...activeCounterState.battle!.bossState!,
          charge: {
            ...activeCounterState.battle!.bossState!.charge!,
            remainingTurns: 2,
            interruptKinds: ['counter_element'],
          },
        },
      },
    };
    const vmBenchCounter = projectRunStateToViewModel(benchCounterState, { content: customPack });
    const hintBenchCounter = resolveBossBattleTacticalHint(
      benchCounterState,
      vmBenchCounter,
      customPack,
    );
    expect(hintBenchCounter?.text ?? '').toContain('按 [2] 切出');
    expect(hintBenchCounter?.text ?? '').toContain('以水行克制技打断');
  });
});

// =============================================================================
// Audit f47fb983 R2 Closures (#1 [P1], #2 [P2], #3 [P2])
// =============================================================================

describe('Audit f47fb983 R2 #1/#2/#3: Causal whisper order, interleaved phase fallback, and summon scale/slotIndex parity', () => {
  it('#1 [P1] formatLatestWhisper preserves causal order when phase transition precedes carried ultimate in the same turn (live step() & all 5 bosses <= 55 CJK-em)', () => {
    const base = enterFirstBattle(14601, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p1Charge = spec.phaseCharges[1]!;

    // Live step(): f5_abyss_fume in Phase 1 (Fire) at 70/100 HP (P2 threshold 7000) with carried charge rem=1.
    // Player lead (spd 20 > boss spd 6) switches to bench -> post-action transitions P1->P2 FIRST (inheriting
    // charge as P2 Water), then Boss unleashes P2 ultimate 「冥渊覆潮」 later in the same turn!
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_p1_to_p2_then_ult', 'front', {
      element: 'fire',
      hp: 70,
      maxHp: 100,
      atk: 20,
      def: 14,
      spd: 6,
      shield: 0,
      powerScaleBp: 10000,
    });
    const leadUnit = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 500,
      maxHp: 500,
      def: 20,
      spd: 20,
      shield: 40,
    });
    const benchUnit = makeCreature('seal_stele', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 500,
      maxHp: 500,
      def: 20,
      spd: 10,
      shield: 40,
    });
    const liveState: RunState = {
      ...base,
      tick: 58,
      floor: 5,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadUnit, benchUnit] },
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

    const after = step(liveState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.phase).toBe('battle');
    const phaseIdx = after.lastEvents.findIndex(
      (e) => e.type === 'boss_phase_changed' && e.fromPhase === 1 && e.toPhase === 2,
    );
    const ultIdx = after.lastEvents.findIndex(
      (e) => e.type === 'boss_ultimate_unleashed' && e.phase === 2,
    );
    expect(phaseIdx).toBeGreaterThanOrEqual(0);
    expect(ultIdx).toBeGreaterThan(phaseIdx);

    const liveVm = projectRunStateToViewModel(after, { content: CONTENT_PACK });
    const liveLine = liveVm.latestEventLine ?? '';
    expect(liveLine, `Causally inverted whisper: "${liveLine}"`).not.toContain('后·');
    expect(liveLine).toContain('浊潮返噬');
    expect(liveLine).toContain('冥渊覆潮');
    expect(liveLine.indexOf('浊潮返噬')).toBeLessThan(liveLine.indexOf('冥渊覆潮'));
    expect(liveLine).toMatch(/(?:释|倾泻)「冥渊覆潮」/);
    expect(
      measureCjkEm(liveLine),
      `Whisper too wide (${measureCjkEm(liveLine)} em): "${liveLine}"`,
    ).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(liveLine, 'Audit f47fb983 #1 live phase->ult causal whisper');

    // All 5 boss archetypes at #999 (dense & non-dense summon-blocked) stay causal and <= 55 CJK-em
    const allBossCombos: ReadonlyArray<{
      readonly label: string;
      readonly events: readonly SimEvent[];
      readonly expectedPhaseToken: string;
      readonly expectedUltName: string;
    }> = [
      {
        label: 'f5_abyss_fume P1->P2+shift+summon->ult',
        events: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b1',
            archetypeId: 'f5_abyss_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'b1',
            fromElement: 'fire',
            toElement: 'water',
            phase: 2,
          },
          {
            type: 'boss_summoned',
            bossUid: 'b1',
            summonedUid: 's1',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 4800,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b1',
            ultimateId: 'abyss_fume_cataclysm',
            element: 'water',
            totalDamage: 48,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
        expectedPhaseToken: '浊潮返噬',
        expectedUltName: '冥渊覆潮',
      },
      {
        label: 'f5_warden_brazier P1->P2+shift+summon->ult',
        events: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b2',
            archetypeId: 'f5_warden_brazier',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'b2',
            fromElement: 'metal',
            toElement: 'fire',
            phase: 2,
          },
          {
            type: 'boss_summoned',
            bossUid: 'b2',
            summonedUid: 's2',
            speciesId: 'ember_candle',
            row: 'back',
            scaleBp: 5400,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b2',
            ultimateId: 'brazier_cataclysm',
            element: 'fire',
            totalDamage: 52,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
        expectedPhaseToken: '赤炉焚渊',
        expectedUltName: '焚渊赤炉',
      },
      {
        label: 'f3_fume P1->P2+summon->ult',
        events: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b3',
            archetypeId: 'f3_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 58,
            spdDelta: 1,
          },
          {
            type: 'boss_summoned',
            bossUid: 'b3',
            summonedUid: 's3',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 7200,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b3',
            ultimateId: 'fume_blight',
            element: 'fire',
            totalDamage: 38,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
        expectedPhaseToken: '焦瘴合围',
        expectedUltName: '焦瘴覆阵',
      },
      {
        label: 'f3_kiln P1->P2+shift->ult',
        events: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b4',
            archetypeId: 'f3_kiln',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 22,
            spdDelta: 9,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'b4',
            fromElement: 'earth',
            toElement: 'fire',
            phase: 2,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b4',
            ultimateId: 'kiln_inferno',
            element: 'fire',
            totalDamage: 46,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
        expectedPhaseToken: '开窑焚火',
        expectedUltName: '窑烬焚坛',
      },
      {
        label: 'f3_abyss P1->P2 summon-blocked->ult (non-dense)',
        events: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b5',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 84,
            spdDelta: 1,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b5',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 36,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
        expectedPhaseToken: '浊渊唤潮',
        expectedUltName: '渊潮覆坛',
      },
    ];

    for (const combo of allBossCombos) {
      const vm = projectRunStateToViewModel(
        { ...base, tick: 999, lastEvents: combo.events },
        { content: CONTENT_PACK },
      );
      const line = vm.latestEventLine ?? '';
      expect(line, `${combo.label}: inverted 后· in "${line}"`).not.toContain('后·');
      expect(line, `${combo.label}: missing phase in "${line}"`).toContain(combo.expectedPhaseToken);
      expect(line, `${combo.label}: missing ult in "${line}"`).toContain(combo.expectedUltName);
      expect(
        line.indexOf(combo.expectedPhaseToken),
        `${combo.label}: phase must precede ult in "${line}"`,
      ).toBeLessThan(line.indexOf(combo.expectedUltName));
      expect(
        measureCjkEm(line),
        `${combo.label}: width ${measureCjkEm(line)} em > 55 in "${line}"`,
      ).toBeLessThanOrEqual(55);
      assertCleanPlayerCopy(line, `Audit f47fb983 #1 ${combo.label}`);
    }
  });

  it('#2 [P2] formatLatestWhisper resolves Phase-2 ultimate name when boss_ultimate_unleashed omits phase between P1->P2 and P2->P3', () => {
    const base = enterFirstBattle(14702);
    const bossUid = 'boss_f5_interleaved_no_phase';

    const interleavedEvents: SimEvent[] = [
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
        summonedUid: 'add_moss_interleaved',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4800,
      },
      {
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'water',
        totalDamage: 52,
        targetsHit: 2,
        targetRow: 'all',
        // phase deliberately omitted to verify chronological fallback resolves Phase 2 (not Phase 1)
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

    const vm = projectRunStateToViewModel(
      { ...base, tick: 999, lastEvents: interleavedEvents },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line, `Wrongly resolved Phase-1 ult in "${line}"`).toContain('冥渊覆潮');
    expect(line, `Must NOT resolve Phase-1 双瘴狙渊 in "${line}"`).not.toContain('双瘴狙渊');
    expect(measureCjkEm(line), `Interleaved whisper too wide: "${line}"`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'Audit f47fb983 #2 f5_abyss_fume interleaved no-phase ult');

    // Also verify f5_warden_brazier P1->P2 -> ult(phase: undefined) -> P2->P3 resolves Phase-2 「焚渊赤炉」
    const brazierInterleaved: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_interleaved',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 40,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_brazier_interleaved',
        fromElement: 'metal',
        toElement: 'fire',
        phase: 2,
      },
      {
        type: 'boss_ultimate_unleashed',
        bossUid: 'boss_f5_brazier_interleaved',
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        totalDamage: 50,
        targetsHit: 2,
        targetRow: 'all',
      },
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_f5_brazier_interleaved',
        archetypeId: 'f5_warden_brazier',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 28,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: 'boss_f5_brazier_interleaved',
        fromElement: 'fire',
        toElement: 'earth',
        phase: 3,
      },
    ];
    const brazierVm = projectRunStateToViewModel(
      { ...base, tick: 999, lastEvents: brazierInterleaved },
      { content: CONTENT_PACK },
    );
    const brazierLine = brazierVm.latestEventLine ?? '';
    expect(brazierLine).toContain('焚渊赤炉');
    expect(brazierLine).not.toContain('熔铜镇压');
    expect(measureCjkEm(brazierLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(brazierLine, 'Audit f47fb983 #2 f5_warden_brazier interleaved no-phase ult');
  });

  it('#3 [P2] switchForecast aligns Phase-2 summon scale clamp (2500..100000, bossScaleBp=7000 -> scaleBp=3360) and sparse [null, boss] slotIndex with live step()', () => {
    const base = enterFirstBattle(14703, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_silt' },
    ]);

    // Part A: Low scaling (bossScaleBp=7000 * f5_abyss_fume ratio 4800 -> scaleBp=3360 < 4000).
    // With customPack giving corrode_moss startingShield: 100, live scaleBp=3360 yields sShield=34
    // (old clamped 4000 yielded sShield=40). Bench corrode_ambush deals 36 damage: breaks 34 shield
    // and triggers seal_shatter_mark (+4 shield reducing incoming P2 Water ultimate damage by 4),
    // whereas old clamp 4000 failed to break 40 shield and overestimated net damage by 4!
    const lowScalePack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_moss' ? { ...sp, startingShield: 100 } : sp,
      ),
    };
    const f5Spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const f5P1Charge = f5Spec.phaseCharges[1]!;
    const lowScaleBoss = makeCreature('corrode_fume', 'boss_f5_low_scale', 'front', {
      element: 'fire',
      hp: 70,
      maxHp: 100,
      atk: 26,
      def: 12,
      spd: 6,
      shield: 0,
      powerScaleBp: 7000,
    });
    const frontFastAdd = makeCreature('corrode_moss', 'add_front_trigger', 'front', {
      hp: 50,
      maxHp: 84,
      atk: 12,
      def: 8,
      spd: 25,
      shield: 0,
      skillIds: ['corrode_spore'],
      powerScaleBp: 10000,
    });
    const leadA = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 400,
      maxHp: 400,
      def: 14,
      spd: 12,
      shield: 0,
    });
    const sporeSkill = CONTENT_PACK.skills.find((s) => s.id === 'corrode_spore')!;
    const sporeDmgA = computeIntegerSkillDamage({
      attackerAtk: frontFastAdd.atk,
      skillPower: 100,
      basePower: sporeSkill.effects!.find((e) => e.kind === 'damage')!.power,
      powerScaleBp: 10000,
      attackElement: sporeSkill.element,
      defenderDef: leadA.def,
      defenderElement: leadA.element,
      defenderRow: 'front',
      attackerClan: frontFastAdd.clan,
      attackerHp: frontFastAdd.hp,
      attackerMaxHp: frontFastAdd.maxHp,
      defenseBp: 10000,
    }).totalDamage;
    // Choose bench atk so corrode_ambush (power 8, water vs wood, back row full dmg) deals between 34 and 39:
    // At sDef=3 (scaleBp=3360) vs sDef=4 (old 4000), find exact atk in [10..200] where dmg >= 34 and dmg < 40.
    const ambushSkill = CONTENT_PACK.skills.find((s) => s.id === 'corrode_ambush')!;
    const ambushPower = ambushSkill.effects!.find((e) => e.kind === 'damage')!.power;
    let tunedBenchAtk = 45;
    for (let candidateAtk = 10; candidateAtk <= 200; candidateAtk += 1) {
      const dmgAt3360 = computeIntegerSkillDamage({
        attackerAtk: candidateAtk,
        skillPower: 100,
        basePower: ambushPower,
        powerScaleBp: 10000,
        attackElement: ambushSkill.element,
        defenderDef: 3,
        defenderElement: 'wood',
        defenderRow: 'front',
        attackerClan: 'corrode',
        attackerHp: 400,
        attackerMaxHp: 400,
        defenseBp: 10000,
      }).totalDamage;
      const dmgAt4000 = computeIntegerSkillDamage({
        attackerAtk: candidateAtk,
        skillPower: 100,
        basePower: ambushPower,
        powerScaleBp: 10000,
        attackElement: ambushSkill.element,
        defenderDef: 4,
        defenderElement: 'wood',
        defenderRow: 'front',
        attackerClan: 'corrode',
        attackerHp: 400,
        attackerMaxHp: 400,
        defenseBp: 10000,
      }).totalDamage;
      if (dmgAt3360 >= 34 && dmgAt4000 < 40) {
        tunedBenchAtk = candidateAtk;
        break;
      }
    }
    const benchA = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      hp: 400,
      maxHp: 400,
      atk: tunedBenchAtk,
      def: 12,
      spd: 10,
      shield: 0,
      skillIds: ['corrode_spout', 'corrode_ambush', 'seal_shatter_mark'],
    });
    const lowScaleState: RunState = {
      ...base,
      floor: 5,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadA, benchA] },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f5_boss_abyss_fume',
        pactTargetUid: lowScaleBoss.uid,
        enemies: [lowScaleBoss, frontFastAdd],
        enemyIntents: [
          {
            actorUid: lowScaleBoss.uid,
            skillId: f5P1Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 60,
          },
          {
            actorUid: frontFastAdd.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: sporeDmgA,
          },
        ],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: lowScaleBoss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: f5P1Charge.ultimateId,
            element: f5P1Charge.element,
            targetRow: f5P1Charge.targetRow,
            basePower: f5P1Charge.basePower,
            pierceShield: f5P1Charge.pierceShield,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...f5P1Charge.interruptKinds],
            backlashDamageBp: f5P1Charge.backlashDamageBp,
            backlashWeakness: f5P1Charge.backlashWeakness,
            backlashVulnerable: f5P1Charge.backlashVulnerable,
            applyCorrode: f5P1Charge.applyCorrode,
            applyVulnerable: f5P1Charge.applyVulnerable,
          },
        },
      },
    };
    const liveLowScale = step(lowScaleState, { type: 'switch_active', memberIndex: 1 }, lowScalePack);
    const summonEvA = liveLowScale.lastEvents.find((e) => e.type === 'boss_summoned');
    expect(summonEvA?.type === 'boss_summoned' ? summonEvA.scaleBp : -1).toBe(3360);
    const liveBenchALoss =
      benchA.hp - liveLowScale.party.members.find((m) => m.uid === benchA.uid)!.hp;
    const vmLowScale = projectRunStateToViewModel(lowScaleState, { content: lowScalePack });
    expect(vmLowScale.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveBenchALoss);

    // Part B: Sparse battle.enemies = [null, boss] (boss at raw slotIndex 1, simEnemies.length === 1).
    // Boss (f3_fume with corrode_lime on_hit) acts first -> transitions P1->P2 and summons corrode_moss
    // at raw slot 2 (NOT colliding with boss slotIndex 1!). Bench enters with corrode_ambush (breaks
    // summon shield, leaving summon alive) + uni_root_crack (on_break targeting summon.slotIndex).
    // If summon collided with boss.slotIndex === 1, uni_root_crack would falsely hit boss and trigger
    // boss's corrode_lime -> EOT corrode damage on bench (> 0), diverging from live step() (0)!
    const sparsePack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_moss'
          ? { ...sp, baseStats: { ...sp.baseStats, maxHp: 1000 }, startingShield: 10 }
          : sp,
      ),
    };
    const sparseBoss = makeCreature('corrode_fume', 'boss_f3_sparse_slot', 'front', {
      element: 'fire',
      hp: 500,
      maxHp: 1000,
      atk: 16,
      def: 10,
      spd: 25,
      shield: 0,
      skillIds: ['corrode_spore', 'corrode_lime'],
      powerScaleBp: 10000,
    });
    const leadB = makeCreature('echo_eave', base.party.members[0]!.uid, 'front', {
      hp: 400,
      maxHp: 400,
      def: 14,
      spd: 12,
      shield: 0,
    });
    const benchB = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      hp: 300,
      maxHp: 300,
      atk: 350,
      def: 12,
      spd: 10,
      shield: 0,
      skillIds: ['corrode_spout', 'corrode_ambush', 'uni_root_crack'],
    });
    const bossSporeDmg = computeIntegerSkillDamage({
      attackerAtk: sparseBoss.atk,
      skillPower: 100,
      basePower: sporeSkill.effects!.find((e) => e.kind === 'damage')!.power,
      powerScaleBp: 10000,
      attackElement: sporeSkill.element,
      defenderDef: leadB.def,
      defenderElement: leadB.element,
      defenderRow: 'front',
      attackerClan: sparseBoss.clan,
      attackerHp: sparseBoss.hp,
      attackerMaxHp: sparseBoss.maxHp,
      defenseBp: 10000,
    }).totalDamage;
    const sparseState: RunState = {
      ...base,
      floor: 3,
      relics: [],
      party: { ...base.party, activeIndex: 0, members: [leadB, benchB] },
      battle: {
        ...base.battle!,
        turn: 2,
        isBoss: true,
        encounterId: 'enc_f3_boss_fume',
        pactTargetUid: sparseBoss.uid,
        enemies: [null as unknown as CreatureInstance, sparseBoss],
        enemyIntents: [
          {
            actorUid: sparseBoss.uid,
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: bossSporeDmg,
          },
        ],
        bossState: {
          archetypeId: 'f3_fume',
          bossUid: sparseBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const liveSparse = step(sparseState, { type: 'switch_active', memberIndex: 1 }, sparsePack);
    expect(liveSparse.lastEvents.some((e) => e.type === 'boss_summoned')).toBe(true);
    const liveBenchBLoss =
      benchB.hp - liveSparse.party.members.find((m) => m.uid === benchB.uid)!.hp;
    expect(liveBenchBLoss).toBe(0);

    const vmSparse = projectRunStateToViewModel(sparseState, { content: sparsePack });
    expect(vmSparse.party[1]?.switchForecast?.estimatedNetDamage).toBe(liveBenchBLoss);
  });
});
