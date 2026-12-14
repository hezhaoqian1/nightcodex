import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleState,
  type BossArchetypeId,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanShiftCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term`).toBeNull();
  expect(combined, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: star char`).not.toContain('★');
  expect(combined, `${label}: undefined leak`).not.toContain('undefined');
  expect(combined, `${label}: NaN leak`).not.toContain('NaN');
  expect(
    text.length,
    `${label}: coach text exceeds 90 chars (${text.length}): "${text}"`,
  ).toBeLessThanOrEqual(90);
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function descendToFloor(
  seed: number,
  targetFloor: number,
  starterParty: readonly StarterCreatureSpec[],
): RunState {
  let state = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const preIdx = py * width + px;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[preIdx] = true;
    nextExplored[preIdx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id}`);
}

function findFloor3KilnBattle(starterParty: readonly StarterCreatureSpec[]): RunState {
  for (let seed = 1; seed <= 300; seed += 1) {
    const f3 = descendToFloor(seed, 3, starterParty);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'ember_kiln',
    );
    if (bossNode !== undefined) {
      return stepIntoEncounter(f3, bossNode);
    }
  }
  throw new Error('Could not find Floor 3 ember_kiln boss seed');
}

function makeUnit(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
  content: ContentPack = CONTENT_PACK,
): CreatureInstance {
  const sp = content.species.find((s) => s.id === speciesId);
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

interface ShiftedBossFixtureOptions {
  readonly archetypeId: BossArchetypeId;
  readonly bossSpeciesId: string;
  readonly bossElement: CreatureInstance['element'];
  readonly floor?: number;
  readonly phase: 1 | 2 | 3;
  readonly maxPhases: 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossShieldBroken?: boolean;
  readonly bossWeakness?: number;
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly pactAttempts?: number;
  readonly maxPactAttempts?: number;
  readonly pactChanceBp?: number;
  readonly pactConditionMet?: boolean;
  readonly escort?: CreatureInstance | null;
  readonly selectedTargetIndex?: number;
  readonly enemyIntents?: BattleState['enemyIntents'];
  readonly skillCooldowns?: Readonly<Record<string, number>>;
  readonly content?: ContentPack;
}

function buildShiftedBossFixture(opts: ShiftedBossFixtureOptions): {
  readonly state: RunState;
  readonly vm: UiViewModel;
} {
  const content = opts.content ?? CONTENT_PACK;
  const base = createRun(14007, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_moss' }],
    content,
    maxFloors: 5,
  });
  const bossUid = 'boss_r140_0';
  const bossSpecies = content.species.find((s) => s.id === opts.bossSpeciesId);
  const bossMaxHp = opts.bossMaxHp ?? 200;
  const bossHp = opts.bossHp ?? 80;
  const bossShield = opts.bossShield ?? 0;
  const bossShieldBroken = opts.bossShieldBroken ?? false;
  const boss = makeUnit(
    opts.bossSpeciesId,
    bossUid,
    'front',
    {
      element: opts.bossElement,
      hp: bossHp,
      maxHp: bossMaxHp,
      shield: bossShield,
      weakness: opts.bossWeakness ?? 0,
      atk: 26,
      def: 14,
      spd: 12,
    },
    content,
  );
  const enemies = opts.escort != null ? [boss, opts.escort] : [boss];
  const activeIndex = opts.activeIndex ?? 0;
  const bondCondition = bossSpecies?.bondCondition ?? { kind: 'shield_broken' as const };
  const phaseLocked = opts.phase < opts.maxPhases;
  const conditionMet =
    opts.pactConditionMet ??
    (!phaseLocked &&
      (bondCondition.kind === 'none'
        ? true
        : bondCondition.kind === 'hp_below_pct'
          ? bossHp * 100 < bossMaxHp * (bondCondition.value ?? 50)
          : bondCondition.kind === 'min_weakness'
            ? boss.weakness >= (bondCondition.value ?? 2)
            : bossShieldBroken));
  const battle: BattleState = {
    encounterId: `enc_${opts.archetypeId}`,
    isBoss: true,
    turn: 5,
    awaitingAction: 'player',
    enemies,
    enemyIntents: opts.enemyIntents ?? [
      {
        actorUid: bossUid,
        skillId: boss.skillIds[0] ?? 'ember_kindle',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 20,
      },
    ],
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [bossUid] : [],
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    skillCooldowns: { ...(opts.skillCooldowns ?? {}) },
    pactAttempts: opts.pactAttempts ?? 0,
    maxPactAttempts: opts.maxPactAttempts ?? 2,
    pactTargetUid: bossUid,
    pactFactors: {
      weakness: boss.weakness,
      sameClanCount: 0,
      hostility: 44,
      chanceBp: opts.pactChanceBp ?? 2200,
      breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition,
      conditionMet,
    },
    bossState: {
      archetypeId: opts.archetypeId,
      bossUid,
      phase: opts.phase,
      maxPhases: opts.maxPhases,
      phaseThresholdsBp: opts.maxPhases === 3 ? [6500, 3000] : [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    },
  };
  const state: RunState = {
    ...base,
    floor: opts.floor ?? (opts.maxPhases === 3 ? 5 : 3),
    maxFloors: 5,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex,
      members: [...opts.party],
    },
    battle,
  };
  const vm = projectRunStateToViewModel(state, {
    content,
    ...(opts.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: opts.selectedTargetIndex }
      : {}),
  });
  return { state, vm };
}

describe('Wave R140 — Boss Phase-Shift Element Counter Tactical Coach (Priority 5)', () => {
  const generatedCopies: Array<{ readonly label: string; readonly stepTag: string; readonly text: string }> = [];

  it('(a) f3_kiln real step() Phase 1 -> Phase 2 shift (earth -> fire) with countered metal front ally + safe water countering bench ally advises switching to water bench', () => {
    const start = findFloor3KilnBattle([
      { speciesId: 'echo_eave' }, // metal: neutral vs P1 earth, countered by P2 fire (火克金)!
      { speciesId: 'echo_well' }, // water: counters P2 fire (水克火)!
      { speciesId: 'corrode_moss' }, // wood: neutral vs P2 fire
    ]);
    expect(start.battle?.bossState?.archetypeId).toBe('f3_kiln');
    expect(start.battle?.bossState?.phase).toBe(1);
    expect(start.battle?.enemies[0]?.element).toBe('earth');

    // Push f3_kiln from Phase 1 -> Phase 2 via real step() (echo_eave strike crosses 50% HP threshold)
    const primed: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, idx) => ({
          ...m,
          hp: 200,
          maxHp: 200,
          atk: idx === 0 ? 40 : m.atk,
          spd: 25,
        })),
      },
      battle: {
        ...start.battle!,
        enemies: start.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 0, hp: 42 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const afterTransition = step(
      primed,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterTransition.phase).toBe('battle');
    expect(afterTransition.battle?.bossState?.phase).toBe(2);
    expect(afterTransition.battle?.enemies[0]?.element).toBe('fire');
    expect(afterTransition.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid: afterTransition.battle!.enemies[0]!.uid,
      fromElement: 'earth',
      toElement: 'fire',
      phase: 2,
    });

    // Clear Phase 2 charge & shield (e.g., post-interrupt / shield stripped, pact attempts exhausted)
    // so Priorities 0-4 do not claim the turn and Priority 5 fires on the shifted Fire Boss!
    const p2PostBreakState: RunState = {
      ...afterTransition,
      party: {
        ...afterTransition.party,
        activeIndex: 0,
        members: afterTransition.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? ('front' as const) : ('back' as const),
          hp: 200,
          maxHp: 200,
          statuses: [],
        })),
      },
      battle: {
        ...afterTransition.battle!,
        pactAttempts: 2,
        maxPactAttempts: 2,
        enemies: afterTransition.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 0 } : e,
        ),
        enemyIntents: [
          {
            actorUid: afterTransition.battle!.enemies[0]!.uid,
            skillId: 'ember_kindle',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20,
          },
        ],
        bossState: {
          ...afterTransition.battle!.bossState!,
          charge: null,
        },
      },
    };
    const vm = projectRunStateToViewModel(p2PostBreakState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(false);

    const hint = resolveBossBattleTacticalHint(p2PostBreakState, vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('battle_attack');
    expect(hint!.stepTag).toBe('转阶换阵');
    expect(hint!.highlightAction).toBeNull();
    expect(hint!.text).toBe(
      '「窑烬兽」转阶已转火行（克制「檐鸣兽」，现惧水行）：可按 [2] 切出「井鸣兽」避克并以水行反制！',
    );
    expect(hint!.text).toContain('转火行');
    expect(hint!.text).toContain('惧水行');
    expect(hint!.text).toContain('避克并以水行反制');
    assertCleanShiftCoachCopy(hint!.stepTag, hint!.text, '(a) f3_kiln P2 metal->water counter');
    generatedCopies.push({ label: 'a-kiln-water', stepTag: hint!.stepTag, text: hint!.text });
  });

  it('(a2) neutral bench ally carrying a ready countering active skill triggers counter copy with single-read cost snapshot, while cooldown/self-only skills fall back to neutral避开克制', () => {
    let costReads = 0;
    const baseWaterSkill = CONTENT_PACK.skills.find((s) => s.id === 'uni_night_tide')!;
    const trackedWaterSkill: SkillDef = { ...baseWaterSkill, id: 'r140_water_counter' };
    Object.defineProperty(trackedWaterSkill, 'cost', {
      enumerable: true,
      configurable: true,
      get: () => {
        costReads += 1;
        return { type: 'charge', amount: 1 };
      },
    });
    const selfWaterSkill: SkillDef = {
      id: 'r140_self_water_heal',
      name: '静水自愈',
      description: '恢复自身气血',
      element: 'water',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 15,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'heal', power: 15 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, trackedWaterSkill, selfWaterSkill],
    };

    const metalFront = makeUnit('echo_eave', 'ally_0', 'front', { hp: 140, maxHp: 140 }, customPack);
    const woodWithReadyWater = makeUnit(
      'corrode_moss',
      'ally_1',
      'back',
      { hp: 140, maxHp: 140, charge: 2, skillIds: ['corrode_spore', trackedWaterSkill.id] },
      customPack,
    );
    const readyFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront, woodWithReadyWater],
      content: customPack,
    });

    costReads = 0;
    const readyHint = resolveBossBattleTacticalHint(readyFix.state, readyFix.vm, customPack);
    expect(readyHint).not.toBeNull();
    expect(readyHint!.stepTag).toBe('转阶换阵');
    expect(readyHint!.text).toContain('避克并以水行反制');
    expect(costReads).toBe(1);
    assertCleanShiftCoachCopy(readyHint!.stepTag, readyHint!.text, '(a2) cross-element counter skill');
    generatedCopies.push({ label: 'a2-cross-skill', stepTag: readyHint!.stepTag, text: readyHint!.text });

    // Same bench ally but water skill is on cooldown (cd = 2 -> not ready next turn) -> neutral 避开克制
    const cdFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront, woodWithReadyWater],
      skillCooldowns: { [`${woodWithReadyWater.uid}:${trackedWaterSkill.id}`]: 2 },
      content: customPack,
    });
    const cdHint = resolveBossBattleTacticalHint(cdFix.state, cdFix.vm, customPack);
    expect(cdHint).not.toBeNull();
    expect(cdHint!.text).toContain('避开克制！');
    expect(cdHint!.text).not.toContain('反制');

    // Bench ally with only self-targeted water skill -> neutral 避开克制 (never counts self/ally skills as counter!)
    const woodWithSelfWater = makeUnit(
      'corrode_moss',
      'ally_1_self',
      'back',
      { hp: 140, maxHp: 140, charge: 2, skillIds: ['corrode_spore', selfWaterSkill.id] },
      customPack,
    );
    const selfSkillFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront, woodWithSelfWater],
      content: customPack,
    });
    const selfSkillHint = resolveBossBattleTacticalHint(selfSkillFix.state, selfSkillFix.vm, customPack);
    expect(selfSkillHint).not.toBeNull();
    expect(selfSkillHint!.text).toContain('避开克制！');
    expect(selfSkillHint!.text).not.toContain('反制');
  });

  it('(b) f5_abyss_fume Phase 3 (wood) with countered earth front + neutral bench advises 避开克制, skips equally countered bench, and supports f5_warden_brazier P3 (earth) + omitted ContentPack fallback', () => {
    const earthFront = makeUnit('seal_stele', 'ally_earth_0', 'front', { hp: 150, maxHp: 150 });
    const fireNeutralBench = makeUnit('ember_candle', 'ally_fire_1', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['ember_kindle'], // fire: neither counters wood nor countered by wood
    });
    const fumeP3Fix = buildShiftedBossFixture({
      archetypeId: 'f5_abyss_fume',
      bossSpeciesId: 'corrode_fume',
      bossElement: 'wood',
      floor: 5,
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 0,
      bossShieldBroken: false,
      bossWeakness: 2,
      pactChanceBp: 2500,
      party: [earthFront, fireNeutralBench],
    });

    const fumeHint = resolveBossBattleTacticalHint(fumeP3Fix.state, fumeP3Fix.vm, CONTENT_PACK);
    expect(fumeHint).not.toBeNull();
    expect(fumeHint!.mode).toBe('battle_attack');
    expect(fumeHint!.stepTag).toBe('转阶换阵');
    expect(fumeHint!.highlightAction).toBeNull();
    expect(fumeHint!.text).toBe(
      '「瘴蚀兽」转阶已转木行（克制「碑印兽」，现惧金行）：可按 [2] 切出「烛烬兽」避开克制！',
    );
    assertCleanShiftCoachCopy(fumeHint!.stepTag, fumeHint!.text, '(b) f5_abyss_fume P3 wood->neutral');
    generatedCopies.push({ label: 'b-fume-p3', stepTag: fumeHint!.stepTag, text: fumeHint!.text });

    // Omitted ContentPack fallback uses archetypeId transition table cleanly!
    const fumeHintNoPack = resolveBossBattleTacticalHint(fumeP3Fix.state, fumeP3Fix.vm, undefined);
    expect(fumeHintNoPack).not.toBeNull();
    expect(fumeHintNoPack!.stepTag).toBe('转阶换阵');
    expect(fumeHintNoPack!.text).toContain('转木行');
    expect(fumeHintNoPack!.text).toContain('避开克制！');

    // Bench [2] is equally countered earth (corrode_salt), Bench [3] is neutral fire -> skips [2] and picks [3]!
    const earthCounteredBench = makeUnit('corrode_salt', 'ally_earth_bench', 'back', {
      hp: 150,
      maxHp: 150,
    });
    const skipCounteredFix = buildShiftedBossFixture({
      archetypeId: 'f5_abyss_fume',
      bossSpeciesId: 'corrode_fume',
      bossElement: 'wood',
      floor: 5,
      phase: 3,
      maxPhases: 3,
      bossHp: 60,
      bossMaxHp: 200,
      bossShield: 0,
      bossShieldBroken: false,
      bossWeakness: 2,
      pactChanceBp: 2500,
      party: [earthFront, earthCounteredBench, fireNeutralBench],
    });
    const skipCounteredHint = resolveBossBattleTacticalHint(
      skipCounteredFix.state,
      skipCounteredFix.vm,
      CONTENT_PACK,
    );
    expect(skipCounteredHint).not.toBeNull();
    expect(skipCounteredHint!.text).toContain('[3]');
    expect(skipCounteredHint!.text).toContain('烛烬兽');
    expect(skipCounteredHint!.text).not.toContain('[2]');

    // f5_warden_brazier Phase 3 (earth, shifted from metal): water front ally is countered (土克水), wood bench counters earth (木克土)
    const waterFront = makeUnit('echo_well', 'ally_water_0', 'front', { hp: 150, maxHp: 150 });
    const woodCounterBench = makeUnit('corrode_moss', 'ally_wood_1', 'back', { hp: 140, maxHp: 140 });
    const brazierP3Fix = buildShiftedBossFixture({
      archetypeId: 'f5_warden_brazier',
      bossSpeciesId: 'ember_brazier',
      bossElement: 'earth',
      floor: 5,
      phase: 3,
      maxPhases: 3,
      bossHp: 50,
      bossMaxHp: 200,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2000,
      party: [waterFront, woodCounterBench],
    });
    const brazierHint = resolveBossBattleTacticalHint(
      brazierP3Fix.state,
      brazierP3Fix.vm,
      CONTENT_PACK,
    );
    expect(brazierHint).not.toBeNull();
    expect(brazierHint!.stepTag).toBe('转阶换阵');
    expect(brazierHint!.text).toBe(
      '「炉烬兽」转阶已转土行（克制「井鸣兽」，现惧木行）：可按 [2] 切出「苔蚀兽」避克并以木行反制！',
    );
    assertCleanShiftCoachCopy(brazierHint!.stepTag, brazierHint!.text, '(b) f5_warden_brazier P3 earth->wood');
    generatedCopies.push({ label: 'b-brazier-p3', stepTag: brazierHint!.stepTag, text: brazierHint!.text });
  });

  it('(c) rejects lethal bench ally (returns null if only bench is lethal; skips lethal counter bench to safe neutral bench; returns null when solo or all bench dead/equally countered)', () => {
    const metalFront = makeUnit('echo_eave', 'ally_metal_0', 'front', { hp: 140, maxHp: 140 });
    const lethalWaterBench = makeUnit('echo_well', 'ally_water_lethal', 'back', {
      hp: 4,
      maxHp: 106,
      shield: 0,
    });
    const safeNeutralBench = makeUnit('corrode_moss', 'ally_wood_safe', 'back', {
      hp: 140,
      maxHp: 140,
      shield: 12,
    });
    const heavyIntent: BattleState['enemyIntents'] = [
      {
        actorUid: 'boss_r140_0',
        skillId: 'ember_molten',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 65,
      },
    ];

    // Only bench ally is lethal -> MUST return null!
    const onlyLethalFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront, lethalWaterBench],
      enemyIntents: heavyIntent,
    });
    expect(onlyLethalFix.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(
      resolveBossBattleTacticalHint(onlyLethalFix.state, onlyLethalFix.vm, CONTENT_PACK),
    ).toBeNull();

    // Slot 2 water bench is lethal, Slot 3 wood neutral bench is safe -> skips lethal [2], recommends safe [3]
    const skipLethalFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront, lethalWaterBench, safeNeutralBench],
      enemyIntents: heavyIntent,
    });
    expect(skipLethalFix.vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(skipLethalFix.vm.party[2]?.switchForecast?.lethalRisk).toBe(false);
    const skipLethalHint = resolveBossBattleTacticalHint(
      skipLethalFix.state,
      skipLethalFix.vm,
      CONTENT_PACK,
    );
    expect(skipLethalHint).not.toBeNull();
    expect(skipLethalHint!.stepTag).toBe('转阶换阵');
    expect(skipLethalHint!.text).toContain('[3]');
    expect(skipLethalHint!.text).toContain('苔蚀兽');
    expect(skipLethalHint!.text).toContain('避开克制！');
    expect(skipLethalHint!.text).not.toContain('[2]');

    // Solo party -> null
    const soloFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [metalFront],
    });
    expect(resolveBossBattleTacticalHint(soloFix.state, soloFix.vm, CONTENT_PACK)).toBeNull();

    // All bench dead OR equally countered -> null
    const deadAndCounteredFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      party: [
        metalFront,
        makeUnit('echo_well', 'ally_dead', 'back', { hp: 0, maxHp: 106 }),
        makeUnit('corrode_rust', 'ally_also_metal', 'back', { hp: 140, maxHp: 140 }),
      ],
    });
    expect(
      resolveBossBattleTacticalHint(deadAndCounteredFix.state, deadAndCounteredFix.vm, CONTENT_PACK),
    ).toBeNull();
  });

  it('(d) Phase 1 (unshifted), Phase 2 unshifted archetype (f3_abyss), and non-countered front ally return null', () => {
    const waterFront = makeUnit('echo_well', 'ally_water_0', 'front', { hp: 140, maxHp: 140 });
    const woodBench = makeUnit('corrode_moss', 'ally_wood_1', 'back', { hp: 140, maxHp: 140 });

    // Phase 1 f3_kiln (earth) counters water front ally, but phase === 1 -> MUST return null!
    const p1Fix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'earth',
      phase: 1,
      maxPhases: 2,
      bossHp: 60,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [waterFront, woodBench],
    });
    expect(resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, CONTENT_PACK)).toBeNull();

    // Phase 2 f3_abyss (water -> still water, unshifted!) countering fire front ally -> MUST return null!
    const fireFront = makeUnit('ember_candle', 'ally_fire_0', 'front', { hp: 140, maxHp: 140 });
    const earthBench = makeUnit('seal_stele', 'ally_earth_1', 'back', { hp: 140, maxHp: 140 });
    const unshiftedP2Fix = buildShiftedBossFixture({
      archetypeId: 'f3_abyss',
      bossSpeciesId: 'corrode_abyss',
      bossElement: 'water',
      phase: 2,
      maxPhases: 2,
      bossHp: 60,
      bossMaxHp: 120,
      bossShield: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [fireFront, earthBench],
    });
    expect(
      resolveBossBattleTacticalHint(unshiftedP2Fix.state, unshiftedP2Fix.vm, CONTENT_PACK),
    ).toBeNull();
    expect(
      resolveBossBattleTacticalHint(unshiftedP2Fix.state, unshiftedP2Fix.vm, undefined),
    ).toBeNull();

    // Phase 2 shifted f3_kiln (fire) with NON-countered wood front ally -> MUST return null!
    const nonCounteredFrontFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [
        makeUnit('corrode_moss', 'ally_wood_front', 'front', { hp: 140, maxHp: 140 }),
        makeUnit('echo_well', 'ally_water_bench', 'back', { hp: 140, maxHp: 140 }),
      ],
    });
    expect(
      resolveBossBattleTacticalHint(
        nonCounteredFrontFix.state,
        nonCounteredFrontFix.vm,
        CONTENT_PACK,
      ),
    ).toBeNull();
    // Priority 0-4 non-disturbance: charging, shielded, heavy corrode, and post-break pact still win over Priority 5!
    const metalFrontP = makeUnit('echo_eave', 'ally_p_metal', 'front', { hp: 140, maxHp: 140 });
    const waterBenchP = makeUnit('echo_well', 'ally_p_water', 'back', { hp: 140, maxHp: 140 });

    const shieldedP2Fix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 22,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [metalFrontP, waterBenchP],
    });
    expect(
      resolveBossBattleTacticalHint(shieldedP2Fix.state, shieldedP2Fix.vm, CONTENT_PACK)?.stepTag,
    ).toBe('镇守破盾');

    const corrodedFrontFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [
        { ...metalFrontP, statuses: [{ id: 'corrode', stacks: 3, duration: 2 }] },
        waterBenchP,
      ],
    });
    expect(
      resolveBossBattleTacticalHint(corrodedFrontFix.state, corrodedFrontFix.vm, CONTENT_PACK)
        ?.stepTag,
    ).toBe('镇守腐毒');

    const brokenPactFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: true,
      pactChanceBp: 2500,
      pactConditionMet: true,
      party: [metalFrontP, waterBenchP],
    });
    expect(
      resolveBossBattleTacticalHint(brokenPactFix.state, brokenPactFix.vm, CONTENT_PACK)?.stepTag,
    ).toBe('破盾契机');

    // Non-zero activeIndex (slot 2 active countered, slot 1 bench countering) -> advises [1]
    const activeSlot2Fix = buildShiftedBossFixture({
      archetypeId: 'f5_abyss_fume',
      bossSpeciesId: 'corrode_fume',
      bossElement: 'water',
      floor: 5,
      phase: 2,
      maxPhases: 3,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 0,
      bossShieldBroken: false,
      pactAttempts: 2,
      maxPactAttempts: 2,
      activeIndex: 1,
      party: [
        makeUnit('seal_stele', 'ally_slot1_earth', 'back', { hp: 150, maxHp: 150 }),
        makeUnit('ember_candle', 'ally_slot2_fire', 'front', { hp: 140, maxHp: 140 }),
      ],
    });
    const activeSlot2Hint = resolveBossBattleTacticalHint(
      activeSlot2Fix.state,
      activeSlot2Fix.vm,
      CONTENT_PACK,
    );
    expect(activeSlot2Hint).not.toBeNull();
    expect(activeSlot2Hint!.stepTag).toBe('转阶换阵');
    expect(activeSlot2Hint!.text).toBe(
      '「瘴蚀兽」转阶已转水行（克制「烛烬兽」，现惧土行）：可按 [1] 切出「碑印兽」避克并以土行反制！',
    );
    assertCleanShiftCoachCopy(
      activeSlot2Hint!.stepTag,
      activeSlot2Hint!.text,
      '(d) f5_abyss_fume P2 water->earth slot [1]',
    );
    generatedCopies.push({
      label: 'd-fume-p2-slot1',
      stepTag: activeSlot2Hint!.stepTag,
      text: activeSlot2Hint!.text,
    });
  });

  it('(e) high-chance ready-to-pact final phase (>= 40%) does NOT override pact readiness, while < 40% or 0 attempts or escort-only target still coaches', () => {
    const metalFront = makeUnit('echo_eave', 'ally_metal_0', 'front', { hp: 140, maxHp: 140 });
    const waterBench = makeUnit('echo_well', 'ally_water_1', 'back', { hp: 140, maxHp: 140 });

    // Ready-to-pact final phase (conditionMet=true, chancePct=45 >= 40, targetingBoss=true, attemptsRemaining>0) -> returns null!
    const highChancePactFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 4500,
      pactConditionMet: true,
      party: [metalFront, waterBench],
      selectedTargetIndex: 0,
    });
    expect(highChancePactFix.vm.battle?.binding?.conditionMet).toBe(true);
    expect(highChancePactFix.vm.battle?.binding?.chancePct).toBe(45);
    expect(
      resolveBossBattleTacticalHint(highChancePactFix.state, highChancePactFix.vm, CONTENT_PACK),
    ).toBeNull();

    // Boundary: exact 40% still respects pact readiness -> returns null!
    const exact40Fix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 4000,
      pactConditionMet: true,
      party: [metalFront, waterBench],
      selectedTargetIndex: 0,
    });
    expect(exact40Fix.vm.battle?.binding?.chancePct).toBe(40);
    expect(resolveBossBattleTacticalHint(exact40Fix.state, exact40Fix.vm, CONTENT_PACK)).toBeNull();

    // Lower chance (39% < 40%) -> Priority 5 DOES fire!
    const lowChanceFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 3900,
      pactConditionMet: true,
      party: [metalFront, waterBench],
      selectedTargetIndex: 0,
    });
    expect(lowChanceFix.vm.battle?.binding?.chancePct).toBe(39);
    const lowChanceHint = resolveBossBattleTacticalHint(
      lowChanceFix.state,
      lowChanceFix.vm,
      CONTENT_PACK,
    );
    expect(lowChanceHint).not.toBeNull();
    expect(lowChanceHint!.stepTag).toBe('转阶换阵');

    // High chance (55%) but 0 pact attempts remaining -> Priority 5 DOES fire!
    const zeroAttemptsFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 5500,
      pactConditionMet: true,
      pactAttempts: 2,
      maxPactAttempts: 2,
      party: [metalFront, waterBench],
      selectedTargetIndex: 0,
    });
    const zeroAttemptsHint = resolveBossBattleTacticalHint(
      zeroAttemptsFix.state,
      zeroAttemptsFix.vm,
      CONTENT_PACK,
    );
    expect(zeroAttemptsHint).not.toBeNull();
    expect(zeroAttemptsHint!.stepTag).toBe('转阶换阵');

    // Off-target escort has conditionMet=true & chancePct=65, while Boss is NOT ready -> MUST NOT suppress Priority 5!
    const escort = makeUnit('corrode_moss', 'escort_r140_1', 'back', { hp: 40, maxHp: 80, shield: 0 });
    const escortTargetFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2200,
      escort,
      party: [metalFront, waterBench],
      selectedTargetIndex: 1,
    });
    const vmEscortHigh: UiViewModel = {
      ...escortTargetFix.vm,
      battle: escortTargetFix.vm.battle
        ? {
            ...escortTargetFix.vm.battle,
            binding: escortTargetFix.vm.battle.binding
              ? {
                  ...escortTargetFix.vm.battle.binding,
                  targetInstanceId: escort.uid,
                  conditionMet: true,
                  chancePct: 65,
                }
              : null,
          }
        : null,
    };
    const escortTargetHint = resolveBossBattleTacticalHint(
      escortTargetFix.state,
      vmEscortHigh,
      CONTENT_PACK,
    );
    expect(escortTargetHint).not.toBeNull();
    expect(escortTargetHint!.stepTag).toBe('转阶换阵');
  });

  it('(f) hostile/malformed bossState, NaN/Infinity phase, sparse members, and Object.create(null) inputs never throw and respect safe slot indices', () => {
    const metalFront = makeUnit('echo_eave', 'ally_metal_0', 'front', { hp: 140, maxHp: 140 });
    const waterBench = makeUnit('echo_well', 'ally_water_2', 'back', { hp: 140, maxHp: 140 });
    const baseFix = buildShiftedBossFixture({
      archetypeId: 'f3_kiln',
      bossSpeciesId: 'ember_kiln',
      bossElement: 'fire',
      phase: 2,
      maxPhases: 2,
      bossHp: 30,
      bossMaxHp: 71,
      bossShield: 0,
      bossShieldBroken: false,
      pactChanceBp: 2000,
      party: [metalFront, waterBench],
    });

    const nullProto = Object.create(null) as unknown;

    // 1. Malformed bossState variants -> never throw, return null
    const badBossStates: readonly unknown[] = [
      null,
      undefined,
      'corrupt',
      42,
      [],
      nullProto,
      { ...baseFix.state.battle!.bossState!, phase: Number.NaN },
      { ...baseFix.state.battle!.bossState!, phase: Number.POSITIVE_INFINITY },
      { ...baseFix.state.battle!.bossState!, phase: -2 },
      { ...baseFix.state.battle!.bossState!, phase: '2' },
      { ...baseFix.state.battle!.bossState!, bossUid: 'wrong_boss_uid' },
      { ...baseFix.state.battle!.bossState!, bossUid: nullProto },
      { ...baseFix.state.battle!.bossState!, archetypeId: 'toString' },
      { ...baseFix.state.battle!.bossState!, archetypeId: '__proto__' },
      { ...baseFix.state.battle!.bossState!, archetypeId: nullProto },
    ];
    for (const badBs of badBossStates) {
      const mutated: RunState = {
        ...baseFix.state,
        battle: {
          ...baseFix.state.battle!,
          bossState: badBs as BattleState['bossState'],
        },
      };
      expect(() => resolveBossBattleTacticalHint(mutated, baseFix.vm, CONTENT_PACK)).not.toThrow();
      expect(() => resolveBossBattleTacticalHint(mutated, baseFix.vm, undefined)).not.toThrow();
    }

    // 2. Hostile elements on boss & activeMember -> never throw, return null
    for (const badEl of ['', 'void', 'toString', '__proto__', null, undefined, 99, nullProto]) {
      const badBossElState: RunState = {
        ...baseFix.state,
        battle: {
          ...baseFix.state.battle!,
          enemies: baseFix.state.battle!.enemies.map((e, i) =>
            i === 0 ? { ...e, element: badEl as CreatureInstance['element'] } : e,
          ),
        },
      };
      expect(() =>
        resolveBossBattleTacticalHint(badBossElState, baseFix.vm, CONTENT_PACK),
      ).not.toThrow();
      expect(resolveBossBattleTacticalHint(badBossElState, baseFix.vm, CONTENT_PACK)).toBeNull();

      const badActiveElState: RunState = {
        ...baseFix.state,
        party: {
          ...baseFix.state.party,
          members: baseFix.state.party.members.map((m, i) =>
            i === 0 ? { ...m, element: badEl as CreatureInstance['element'] } : m,
          ),
        },
      };
      expect(() =>
        resolveBossBattleTacticalHint(badActiveElState, baseFix.vm, CONTENT_PACK),
      ).not.toThrow();
      expect(resolveBossBattleTacticalHint(badActiveElState, baseFix.vm, CONTENT_PACK)).toBeNull();
    }

    // 3. Sparse members array with hole at index 1 and valid countering bench at index 2 -> advises [3] without throwing!
    const sparseMembers = new Array<CreatureInstance>(3);
    sparseMembers[0] = metalFront;
    // index 1 intentionally sparse hole
    sparseMembers[2] = waterBench;
    const sparseState: RunState = {
      ...baseFix.state,
      party: {
        ...baseFix.state.party,
        activeIndex: 0,
        members: sparseMembers,
      },
    };
    expect(() => resolveBossBattleTacticalHint(sparseState, baseFix.vm, CONTENT_PACK)).not.toThrow();
    const sparseHint = resolveBossBattleTacticalHint(sparseState, baseFix.vm, CONTENT_PACK);
    expect(sparseHint).not.toBeNull();
    expect(sparseHint!.stepTag).toBe('转阶换阵');
    expect(sparseHint!.text).toContain('[3]');
    expect(sparseHint!.text).toContain('井鸣兽');

    // 4. Bench member with NaN HP & corrupt Object.create(null) element -> safely skipped, falls through cleanly
    const corruptBenchState: RunState = {
      ...baseFix.state,
      party: {
        ...baseFix.state.party,
        activeIndex: 0,
        members: [
          metalFront,
          { ...waterBench, uid: 'bad_hp', hp: Number.NaN },
          { ...waterBench, uid: 'bad_el', element: nullProto as CreatureInstance['element'] },
        ],
      },
      battle: {
        ...baseFix.state.battle!,
        skillCooldowns: 'not_an_object' as unknown as BattleState['skillCooldowns'],
      },
    };
    expect(() =>
      resolveBossBattleTacticalHint(corruptBenchState, baseFix.vm, CONTENT_PACK),
    ).not.toThrow();
    expect(resolveBossBattleTacticalHint(corruptBenchState, baseFix.vm, CONTENT_PACK)).toBeNull();
  });

  it('(g) all generated shift coach strings pass findForbiddenTerm & copy hygiene gates', () => {
    expect(generatedCopies.length).toBeGreaterThanOrEqual(4);
    for (const sample of generatedCopies) {
      assertCleanShiftCoachCopy(sample.stepTag, sample.text, sample.label);
    }
  });
});
