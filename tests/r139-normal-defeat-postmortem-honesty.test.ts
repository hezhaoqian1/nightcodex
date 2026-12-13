import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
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
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ELITE_AVOIDANCE_RE = /(?:避开高危精锐|先避高危精锐|高危精锐)/;
const FLEE_ADVICE_RE = /(?:\[F\]|暂避|撤退|避开高危精锐|先避高危精锐)/;

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(s, `${label}: Western star`).not.toContain('\u2605');
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(s, `${label}: leaked function`).not.toContain('function ');
  expect(s.length, `${label}: length=${s.length}`).toBeLessThanOrEqual(62);
}

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function createFloor1R139Run(seed = 20270169): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
}

function withGearedFloor1Stats(run: RunState, battlesWon = 1): RunState {
  return {
    ...run,
    relics: [
      {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ],
    stats: {
      ...run.stats,
      battlesWon,
      pactsAttempted: 1,
      pactsSucceeded: 1,
    },
  };
}

function enterEncounterBattle(
  baseRun: RunState,
  target: EncounterNode,
  preserveOtherEncounters = false,
): RunState {
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = target.pos.x - d.dx;
    const py = target.pos.y - d.dy;
    return (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall' &&
      !(baseRun.dungeon.eliteTrials ?? []).some((t) => !t.resolved && t.pos.x === px && t.pos.y === py)
    );
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for encounter ${target.id}`);
  }
  const staged: RunState = {
    ...baseRun,
    pendingBattleReward: undefined,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: target.pos.x - spot.dx, y: target.pos.y - spot.dy },
      encounters: preserveOtherEncounters
        ? baseRun.dungeon.encounters
        : baseRun.dungeon.encounters.map((enc) =>
            enc.id === target.id ? enc : { ...enc, resolved: true },
          ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering encounter ${target.id}, got ${entered.phase}`);
  }
  return entered;
}

function stageLethalBattle(
  battleState: RunState,
  overrideLeadSpeciesId?: string,
  overrideBackSpeciesId?: string,
): RunState {
  const baseEnemies = battleState.battle!.enemies;
  const enemies: CreatureInstance[] = baseEnemies.map((e, idx) => ({
    ...e,
    ...(idx === 0 && overrideLeadSpeciesId !== undefined ? { speciesId: overrideLeadSpeciesId } : {}),
    ...(idx === 1 && overrideBackSpeciesId !== undefined ? { speciesId: overrideBackSpeciesId } : {}),
    hp: Math.max(80, e.hp),
    atk: idx === 0 ? 500 : 1,
    spd: idx === 0 ? 99 : 1,
    charge: 0,
    statuses: [],
  }));
  return {
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: 0,
      members: battleState.party.members.map((m) => ({
        ...m,
        hp: 50,
        shield: 0,
        def: 10,
        spd: 1,
        statuses: [],
      })),
    },
    battle: {
      ...battleState.battle!,
      enemies,
    },
  };
}

function stageOneHitWinBattle(battleState: RunState): RunState {
  return {
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: 0,
      members: battleState.party.members.map((m, idx) =>
        idx === 0
          ? { ...m, hp: m.maxHp, shield: 40, atk: 500, spd: 99, statuses: [] }
          : { ...m, hp: m.maxHp, statuses: [] },
      ),
    },
    battle: {
      ...battleState.battle!,
      enemies: battleState.battle!.enemies.map((e) => ({
        ...e,
        hp: 1,
        shield: 0,
        def: 0,
        spd: 1,
        statuses: [],
      })),
    },
  };
}

function playBattleToTerminal(initial: RunState, onState?: (s: RunState) => void): RunState {
  let current = initial;
  onState?.(current);
  for (let turn = 0; turn < 12 && current.phase === 'battle'; turn += 1) {
    current = step(current, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    onState?.(current);
  }
  return current;
}

describe('[R139-Play-1][P2] Normal-encounter defeat postmortem honesty', () => {
  it('1. Real R139 seed=20270169 flow: win Floor 1 Elite, then die in normal encounter (盐蚀兽 + 竹鸣兽, 1 relic, 1 pact) -> omits 避开高危精锐 in BOTH live source & F5 stateless reload', () => {
    const baseRun = withGearedFloor1Stats(createFloor1R139Run(20270169), 1);
    const eliteEnc = baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite');
    const commonEnc = baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common');
    expect(eliteEnc, 'Floor 1 seed=20270169 should have an elite encounter').toBeDefined();
    expect(commonEnc, 'Floor 1 seed=20270169 should have a common encounter').toBeDefined();

    // Ensure the normal encounter reflects exact R139 killer (盐蚀兽 lead)
    const stagedRun: RunState = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        encounters: baseRun.dungeon.encounters.map((enc) =>
          enc.id === commonEnc!.id ? { ...enc, speciesId: 'corrode_salt' } : enc,
        ),
      },
    };
    const saltCommonEnc = stagedRun.dungeon.encounters.find((e) => e.id === commonEnc!.id)!;

    // Step A: Defeat Floor 1 Elite first (exact R139 sequence!)
    const eliteBattle = stageOneHitWinBattle(enterEncounterBattle(stagedRun, eliteEnc!, true));
    let liveState: RunState = eliteBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });

    const afterEliteWin = playBattleToTerminal(eliteBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(afterEliteWin.phase).toBe('explore');
    const eliteNowResolved = afterEliteWin.dungeon.encounters.find((e) => e.id === eliteEnc!.id);
    expect(eliteNowResolved?.resolved).toBe(true);

    // Step B: Enter normal encounter (盐蚀兽 + 竹鸣兽) and wipe!
    const normalBattle = stageLethalBattle(
      enterEncounterBattle(afterEliteWin, saltCommonEnc, false),
      'corrode_salt',
      'echo_bamboo',
    );
    expect(normalBattle.battle?.isBoss).toBe(false);
    expect(normalBattle.battle?.eliteTrialId).toBeUndefined();

    const gameoverState = playBattleToTerminal(normalBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(gameoverState.phase).toBe('gameover');
    expect(gameoverState.battle).toBeNull();

    const hashBefore = stateHash(gameoverState);
    liveState = gameoverState;
    const liveVm = source.getSnapshot();
    expect(stateHash(gameoverState)).toBe(hashBefore);

    const liveTip = liveVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(liveTip, 'R139 seed=20270169 live normal defeat');
    expect(liveTip).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(liveTip).toContain('盐蚀兽');
    expect(liveTip).toContain('五行克制');
    expect(liveTip).toContain('[1/2/3]');
    expect(liveTip).toContain('[F]');

    // Repeated getSnapshot() hits memoization cleanly
    expect(source.getSnapshot()).toBe(liveVm);

    // Step C: F5 stateless reload (battle: null, fresh projectRunStateToViewModel & fresh source)
    const reloadedDirectVm = projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK });
    const reloadedTip = reloadedDirectVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(reloadedTip, 'R139 seed=20270169 F5 stateless reload normal defeat');
    expect(reloadedTip).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(reloadedTip).toContain('盐蚀兽');
    expect(reloadedTip).toContain('[1/2/3]');
    expect(reloadedTip).toContain('[F]');
    expect(reloadedTip).toBe(liveTip);

    const freshSource = createLiveViewModelSource(() => gameoverState, { content: CONTENT_PACK });
    expect(freshSource.getSnapshot().settlement?.defeatPostmortem).toBe(reloadedTip);

    // Step D: Duo partner (竹鸣兽) dealt the killing blow while map encounter lead is 盐蚀兽 -> still normal on F5 reload!
    const partnerKillerReload: RunState = {
      ...gameoverState,
      stats: {
        ...gameoverState.stats,
        deathCause: 'echo_bamboo',
      },
    };
    const partnerTip =
      projectRunStateToViewModel(partnerKillerReload, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(partnerTip, 'R139 F5 reload duo-partner killer');
    expect(partnerTip).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(partnerTip).toContain('竹鸣兽');
    expect(partnerTip).toContain('[1/2/3]');
  });

  it('2. Genuine Floor 1 non-trial Elite encounter defeat STILL includes 避开高危精锐 in BOTH live mode and F5 stateless reload', () => {
    const baseRun = withGearedFloor1Stats(createFloor1R139Run(20270169), 1);
    const eliteEnc = baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const knellRun: RunState = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        encounters: baseRun.dungeon.encounters.map((enc) =>
          enc.id === eliteEnc.id ? { ...enc, speciesId: 'echo_knell' } : enc,
        ),
      },
    };
    const knellEliteEnc = knellRun.dungeon.encounters.find((e) => e.id === eliteEnc.id)!;

    const eliteBattle = stageLethalBattle(
      enterEncounterBattle(knellRun, knellEliteEnc, false),
      'echo_knell',
    );
    let liveState: RunState = eliteBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    const gameoverState = playBattleToTerminal(eliteBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(gameoverState.phase).toBe('gameover');
    expect(gameoverState.battle).toBeNull();

    liveState = gameoverState;
    const liveEliteTip = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(liveEliteTip, 'live Floor 1 non-trial Elite defeat');
    expect(liveEliteTip).toContain('避开高危精锐');
    expect(liveEliteTip).toContain('钟鸣兽');
    expect(liveEliteTip).toContain('[1/2/3]');
    expect(liveEliteTip).toContain('[F]');

    // F5 stateless reload also preserves elite avoidance advice!
    const reloadedEliteTip =
      projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(reloadedEliteTip, 'F5 reload Floor 1 non-trial Elite defeat');
    expect(reloadedEliteTip).toContain('避开高危精锐');
    expect(reloadedEliteTip).toContain('钟鸣兽');
    expect(reloadedEliteTip).toBe(liveEliteTip);
  });

  it('3. Direct buildDefeatPostmortemTip: finalBattleTier="normal" omits 高危精锐, while "elite" & omitted/legacy keep backwards-compatible copy', () => {
    const baseCase6: DefeatPostmortemInput = {
      outcome: 'defeat',
      floorReached: 1,
      battlesWon: 2,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      relicsCollected: 1,
      deathCauseName: '盐蚀兽',
      wasBossDefeat: false,
      codexBoundCount: 4,
      availableSanctuaryCount: 0,
    };

    // Normal encounter defeat (named, flee allowed)
    const normalNamed = buildDefeatPostmortemTip({
      ...baseCase6,
      finalBattleTier: 'normal',
    });
    assertCleanPlayerCopy(normalNamed, 'direct normal named');
    expect(normalNamed!).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(normalNamed!).toContain('盐蚀兽');
    expect(normalNamed!).toContain('五行克制');
    expect(normalNamed!).toContain('[1/2/3]');
    expect(normalNamed!).toContain('[F]');

    // Normal encounter defeat (unnamed, flee allowed)
    const normalUnnamed = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: null,
      finalBattleTier: 'normal',
    });
    assertCleanPlayerCopy(normalUnnamed, 'direct normal unnamed');
    expect(normalUnnamed!).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(normalUnnamed!).toContain('五行克制');
    expect(normalUnnamed!).toContain('[1/2/3]');
    expect(normalUnnamed!).toContain('[F]');

    // Normal encounter defeat with flee disallowed
    const normalNoFlee = buildDefeatPostmortemTip({
      ...baseCase6,
      finalBattleTier: 'normal',
      finalBattleAllowFlee: false,
    });
    assertCleanPlayerCopy(normalNoFlee, 'direct normal no-flee');
    expect(normalNoFlee!).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(normalNoFlee!).not.toMatch(FLEE_ADVICE_RE);
    expect(normalNoFlee!).toContain('盐蚀兽');
    expect(normalNoFlee!).toContain('[1/2/3]');

    // Explicit elite tier preserves 避开高危精锐
    const eliteNamed = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: '钟鸣兽',
      finalBattleTier: 'elite',
    });
    assertCleanPlayerCopy(eliteNamed, 'direct elite named');
    expect(eliteNamed!).toContain('避开高危精锐');
    expect(eliteNamed!).toContain('钟鸣兽');

    // Legacy caller omitting finalBattleTier preserves exact backwards compatibility
    const legacyNamed = buildDefeatPostmortemTip(baseCase6);
    assertCleanPlayerCopy(legacyNamed, 'legacy omitted tier named');
    expect(legacyNamed!).toContain('避开高危精锐');

    const legacyUnnamed = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: null,
    });
    assertCleanPlayerCopy(legacyUnnamed, 'legacy omitted tier unnamed');
    expect(legacyUnnamed!).toContain('遇强敌可借五行克制');
    expect(legacyUnnamed!).toContain('先避高危精锐');

    // Hostile/malformed finalBattleTier never crashes and falls back conservatively
    const hostileTier = buildDefeatPostmortemTip({
      ...baseCase6,
      finalBattleTier: '__proto__' as unknown as DefeatPostmortemInput['finalBattleTier'],
    });
    assertCleanPlayerCopy(hostileTier, 'hostile finalBattleTier');
    expect(hostileTier!).toContain('盐蚀兽');
  });

  it('4. Mixed adjacent encounters (normal + unresolved elite): live encounterId disambiguates accurately, and F5 reload uses unique deathCause safely', () => {
    const baseRun = withGearedFloor1Stats(createFloor1R139Run(20270169), 1);
    const commonEnc = baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const normalBattle = stageLethalBattle(
      enterEncounterBattle(baseRun, { ...commonEnc, speciesId: 'corrode_salt' }, false),
      'corrode_salt',
      'echo_bamboo',
    );
    const px = normalBattle.dungeon.playerPos.x;
    const py = normalBattle.dungeon.playerPos.y;
    const activeEnc = normalBattle.dungeon.encounters.find(
      (e) => e.id === normalBattle.battle!.encounterId,
    )!;
    // Place an UNRESOLVED elite encounter adjacent to the player on the opposite side!
    const adjacentUnresolvedElite: EncounterNode = {
      id: 'enc_adj_unresolved_elite',
      speciesId: 'echo_knell',
      tier: 'elite',
      pos: { x: px + (px === activeEnc.pos.x ? 1 : 0), y: py + (py === activeEnc.pos.y ? 1 : 0) },
      aiState: 'idle',
      aggroRadius: 3,
      resolved: false,
    };
    const battleWithNearbyElite: RunState = {
      ...normalBattle,
      dungeon: {
        ...normalBattle.dungeon,
        encounters: [
          { ...activeEnc, speciesId: 'corrode_salt', tier: 'common', resolved: false },
          adjacentUnresolvedElite,
        ],
      },
    };

    // Live source observed battle.encounterId === activeEnc.id -> MUST classify as normal even with nearby unresolved elite & ambiguous deathCause!
    let liveState: RunState = battleWithNearbyElite;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    const gameover = playBattleToTerminal(battleWithNearbyElite, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    const ambiguousDeathOver: RunState = {
      ...gameover,
      stats: { ...gameover.stats, deathCause: 'corrode_dot' },
    };
    liveState = ambiguousDeathOver;
    const liveTip = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(liveTip, 'live normal defeat with adjacent unresolved elite');
    expect(liveTip).not.toMatch(ELITE_AVOIDANCE_RE);

    // F5 reload on mixed adjacent encounters:
    // 4a. Unique species match to common encounter -> normal (omits 避开高危精锐)
    const f5CommonKiller = projectRunStateToViewModel(
      { ...gameover, stats: { ...gameover.stats, deathCause: 'corrode_salt' } },
      { content: CONTENT_PACK },
    ).settlement?.defeatPostmortem;
    assertCleanPlayerCopy(f5CommonKiller, 'F5 mixed adjacent common killer');
    expect(f5CommonKiller!).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(f5CommonKiller!).toContain('盐蚀兽');

    // 4b. Unique species match to elite encounter -> elite (keeps 避开高危精锐)
    const f5EliteKiller = projectRunStateToViewModel(
      { ...gameover, stats: { ...gameover.stats, deathCause: 'echo_knell' } },
      { content: CONTENT_PACK },
    ).settlement?.defeatPostmortem;
    assertCleanPlayerCopy(f5EliteKiller, 'F5 mixed adjacent elite killer');
    expect(f5EliteKiller!).toContain('避开高危精锐');
    expect(f5EliteKiller!).toContain('钟鸣兽');

    // 4c. Genuinely ambiguous F5 reload (DoT / party_defeated with both common & elite adjacent) -> conservative fallback (keeps elite warning)
    const f5Ambiguous = projectRunStateToViewModel(ambiguousDeathOver, {
      content: CONTENT_PACK,
    }).settlement?.defeatPostmortem;
    assertCleanPlayerCopy(f5Ambiguous, 'F5 mixed adjacent ambiguous killer');
    expect(f5Ambiguous!).toContain('精锐');
  });

  it('5. Single-read TOCTOU hardening: hostile flipping getters on dungeon.encounters, enc.tier, and enc.pos never crash or misclassify inside detectFinalBattleTier', () => {
    const baseRun = withGearedFloor1Stats(createFloor1R139Run(20270169), 1);
    const pos = baseRun.dungeon.playerPos;

    let encListReads = 0;
    let tierReads = 0;
    let posReads = 0;

    const flippingEnc: Record<string, unknown> = {
      id: 'enc_r139_flip_common',
      speciesId: 'corrode_salt',
      aiState: 'chasing',
      aggroRadius: 3,
      resolved: false,
    };
    Object.defineProperty(flippingEnc, 'tier', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('detectFinalBattleTier')) {
          return 'common';
        }
        tierReads += 1;
        return tierReads === 1 ? 'common' : 'elite';
      },
    });
    Object.defineProperty(flippingEnc, 'pos', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('detectFinalBattleTier')) {
          return { x: pos.x, y: pos.y };
        }
        posReads += 1;
        return posReads === 1 ? { x: pos.x, y: pos.y } : null;
      },
    });

    const flippingDungeon: Record<string, unknown> = {
      ...baseRun.dungeon,
      eliteTrials: [],
      sanctuaries: [],
    };
    delete flippingDungeon.encounters;
    Object.defineProperty(flippingDungeon, 'encounters', {
      enumerable: true,
      get() {
        if (!(new Error().stack ?? '').includes('detectFinalBattleTier')) {
          return [flippingEnc];
        }
        encListReads += 1;
        return encListReads === 1 ? [flippingEnc] : undefined;
      },
    });

    const gameoverState: RunState = {
      ...baseRun,
      floor: 1,
      phase: 'gameover',
      battle: null,
      dungeon: flippingDungeon as unknown as RunState['dungeon'],
      stats: {
        ...baseRun.stats,
        maxFloorReached: 1,
        deathFloor: 1,
        deathCause: 'corrode_salt',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' } as SimEvent],
    };

    const vm = projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK });
    expect(encListReads).toBe(1);
    expect(tierReads).toBe(1);
    expect(posReads).toBe(1);
    const tip = vm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(tip, 'hostile flipping getters normal defeat');
    expect(tip).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(tip).toContain('盐蚀兽');

    // Turn-0 wipe via encounter_triggered event (tier: 'common') also classifies cleanly as normal
    const turn0NormalWipe: RunState = {
      ...baseRun,
      floor: 1,
      phase: 'gameover',
      battle: null,
      dungeon: {
        ...baseRun.dungeon,
        encounters: [],
        eliteTrials: [],
        sanctuaries: [],
      },
      stats: {
        ...baseRun.stats,
        maxFloorReached: 1,
        deathFloor: 1,
        deathCause: 'corrode_salt',
      },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc_f1_turn0_normal',
          speciesId: 'corrode_salt',
          tier: 'common',
          initiatedBy: 'enemy',
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const turn0Tip =
      projectRunStateToViewModel(turn0NormalWipe, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(turn0Tip, 'turn-0 normal encounter_triggered wipe');
    expect(turn0Tip).not.toMatch(ELITE_AVOIDANCE_RE);
    expect(turn0Tip).toContain('盐蚀兽');

    // Static redlines on src/ui/liveAdapter.ts
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toContain('\u2605');
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
