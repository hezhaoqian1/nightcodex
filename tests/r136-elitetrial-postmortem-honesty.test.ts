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
  type DungeonFloor,
  type EncounterNode,
  type RunState,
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
}

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function createFloor1EliteTrialRun(seed = 20270163): RunState {
  const run = createRun(seed, {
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
  return run;
}

function enterFloor1EliteTrialBattle(baseRun: RunState): RunState {
  const trial = (baseRun.dungeon.eliteTrials ?? []).find((t) => !t.resolved);
  if (trial === undefined) {
    throw new Error('Expected an unresolved Floor 1 Elite Trial on dungeon');
  }
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = trial.pos.x - d.dx;
    const py = trial.pos.y - d.dy;
    return px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall';
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for trial ${trial.id}`);
  }
  // Clear encounters adjacent to trial.pos so moving onto trial.pos cleanly opens the Elite Trial modal.
  const staged: RunState = {
    ...baseRun,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: trial.pos.x - spot.dx, y: trial.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        Math.abs(enc.pos.x - trial.pos.x) + Math.abs(enc.pos.y - trial.pos.y) <= 2
          ? { ...enc, resolved: true }
          : enc,
      ),
    },
  };
  const onTrial = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (onTrial.phase !== 'explore' || onTrial.pendingEliteTrialId !== trial.id) {
    throw new Error(
      `Expected pendingEliteTrialId=${trial.id} after stepping onto trial, got phase=${onTrial.phase}, pending=${String(onTrial.pendingEliteTrialId)}`,
    );
  }
  const entered = step(onTrial, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle?.eliteTrialId !== trial.id) {
    throw new Error(`Expected active Elite Trial battle ${trial.id}`);
  }
  return entered;
}

function enterNormalFloor1EncounterBattle(baseRun: RunState, encounter?: EncounterNode): RunState {
  const target = encounter ?? baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (target === undefined) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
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
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: target.pos.x - spot.dx, y: target.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        enc.id === target.id ? enc : { ...enc, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering encounter ${target.id}`);
  }
  return entered;
}

function stageLethalBattle(battleState: RunState): RunState {
  const enemies = battleState.battle!.enemies;
  return {
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: 0,
      members: battleState.party.members.map((m) => ({
        ...m,
        hp: 1,
        shield: 0,
        def: 0,
        spd: 1,
        statuses: [],
      })),
    },
    battle: {
      ...battleState.battle!,
      enemies: enemies.map((e, idx) =>
        idx === 0
          ? { ...e, hp: Math.max(80, e.hp), atk: 240, spd: 99, charge: 0, statuses: [] }
          : { ...e, hp: Math.max(80, e.hp), atk: 240, spd: 98, charge: 0, statuses: [] },
      ),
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

function playBattleToTerminal(
  initial: RunState,
  onState?: (s: RunState) => void,
): RunState {
  let current = initial;
  onState?.(current);
  for (let turn = 0; turn < 12 && current.phase === 'battle'; turn += 1) {
    current = step(current, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    onState?.(current);
  }
  return current;
}

describe('[R136-Play-1][P2] Elite Trial & non-fleeable defeat postmortem honesty', () => {
  it('1. Genuine Floor 1 Elite Trial defeat (seed=20270163, real createRun + step + createLiveViewModelSource) never recommends [F] / 暂避 / 撤退 and gives honest Elite Trial advice', () => {
    // Repro exact R136 condition: Floor 1 run with 1 pact succeeded & 1 relic collected (would fall into Case 6!)
    const baseRun = createFloor1EliteTrialRun(20270163);
    const gearedRun: RunState = {
      ...baseRun,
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
        ...baseRun.stats,
        battlesWon: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };
    const trialBattle = stageLethalBattle(enterFloor1EliteTrialBattle(gearedRun));
    expect(trialBattle.battle?.eliteTrialId).toBeTruthy();

    let liveState: RunState = trialBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });

    const battleVm = source.getSnapshot();
    expect(battleVm.battle?.isEliteTrial).toBe(true);
    expect(battleVm.battle?.canFlee).toBe(false);

    const gameoverState = playBattleToTerminal(trialBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(gameoverState.phase).toBe('gameover');
    expect(gameoverState.battle).toBeNull();

    const hashBefore = stateHash(gameoverState);
    liveState = gameoverState;
    const settledVm = source.getSnapshot();
    expect(stateHash(gameoverState)).toBe(hashBefore);

    const tip = settledVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(tip, 'R136 seed=20270163 live Elite Trial defeat postmortem');
    expect(tip).not.toMatch(FLEE_ADVICE_RE);
    expect(tip).toContain('精锐试炼');
    expect(tip).toContain('[1/2/3]');
    expect(tip).toContain('五行克制');
    expect(tip.length).toBeLessThanOrEqual(62);

    // Also verify fresh straight-to-trial Floor 1 wipe (0 pacts, 0 relics) gives honest Elite Trial advice too!
    const freshTrialBattle = stageLethalBattle(enterFloor1EliteTrialBattle(baseRun));
    let freshState: RunState = freshTrialBattle;
    const freshSource = createLiveViewModelSource(() => freshState, { content: CONTENT_PACK });
    const freshGameover = playBattleToTerminal(freshTrialBattle, (s) => {
      freshState = s;
      freshSource.getSnapshot();
    });
    expect(freshGameover.phase).toBe('gameover');
    freshState = freshGameover;
    const freshTip = freshSource.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(freshTip, 'fresh Floor 1 Elite Trial defeat postmortem');
    expect(freshTip).not.toMatch(FLEE_ADVICE_RE);
    expect(freshTip).toContain('精锐试炼');
    expect(freshTip).toContain('[1/2/3]');
    expect(freshTip.length).toBeLessThanOrEqual(62);

    // F5 reload resilience: fresh stateless projectRunStateToViewModel & brand-new createLiveViewModelSource
    // seeing ONLY the persisted gameover state (battle === null, playerPos === trial.pos) still detects Elite Trial!
    const reloadedDirectVm = projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK });
    const reloadedDirectTip = reloadedDirectVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(reloadedDirectTip, 'F5 reloaded direct Elite Trial defeat postmortem');
    expect(reloadedDirectTip).not.toMatch(FLEE_ADVICE_RE);
    expect(reloadedDirectTip).toContain('精锐试炼');
    expect(reloadedDirectTip).toContain('[1/2/3]');
    expect(reloadedDirectTip.length).toBeLessThanOrEqual(62);

    const reloadedSource = createLiveViewModelSource(() => gameoverState, {
      content: CONTENT_PACK,
    });
    expect(reloadedSource.getSnapshot().settlement?.defeatPostmortem).toBe(reloadedDirectTip);

    // Turn-0 wipe during enterBattle (encounter_triggered matching trial.id) detects Elite Trial even if an encounter is adjacent
    const trial = gameoverState.dungeon.eliteTrials![0]!;
    const turn0TrialWipe: RunState = {
      ...gameoverState,
      dungeon: {
        ...gameoverState.dungeon,
        encounters: [
          {
            id: 'enc_adj_f1',
            speciesId: 'ember_candle',
            tier: 'common',
            pos: { x: trial.pos.x + 1, y: trial.pos.y },
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: trial.id,
          speciesId: 'ember_candle',
          tier: 'elite',
          initiatedBy: 'player',
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const turn0Tip =
      projectRunStateToViewModel(turn0TrialWipe, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(turn0Tip, 'turn-0 Elite Trial wipe postmortem');
    expect(turn0Tip).not.toMatch(FLEE_ADVICE_RE);
    expect(turn0Tip).toContain('精锐试炼');

    // Negative F5-reload control: standing on trial.pos after choosing 'leave' with an adjacent unresolved normal encounter does NOT false-classify as Elite Trial
    const leaveThenAmbushReload: RunState = {
      ...turn0TrialWipe,
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const leaveAmbushTip =
      projectRunStateToViewModel(leaveThenAmbushReload, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(leaveAmbushTip, 'leave-on-trial-tile adjacent normal ambush reload');
    expect(leaveAmbushTip).not.toContain('精锐试炼');
    expect(leaveAmbushTip).toContain('[F]');
  });

  it('2. Normal (flee-allowed) Floor 1 wild/elite defeat STILL retains [F] / 暂避 normal postmortem tip', () => {
    const baseRun = createFloor1EliteTrialRun(20270163);
    const gearedRun: RunState = {
      ...baseRun,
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
        ...baseRun.stats,
        battlesWon: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };
    const normalBattle = stageLethalBattle(enterNormalFloor1EncounterBattle(gearedRun));
    expect(normalBattle.battle?.eliteTrialId).toBeUndefined();
    expect(normalBattle.battle?.allowEvade).not.toBe(false);

    let liveState: RunState = normalBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    const battleVm = source.getSnapshot();
    expect(battleVm.battle?.canFlee).toBe(true);
    expect(battleVm.battle?.isEliteTrial).toBeUndefined();

    const gameoverState = playBattleToTerminal(normalBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(gameoverState.phase).toBe('gameover');

    liveState = gameoverState;
    const tip = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(tip, 'normal flee-allowed defeat postmortem');
    expect(tip).toContain('[F]');
    expect(tip).toContain('暂避');
    expect(tip).not.toContain('精锐试炼');
    expect(tip.length).toBeLessThanOrEqual(65);
  });

  it('3. Non-Boss allowEvade === false battle defeat (both live source & direct buildDefeatPostmortemTip) never suggests [F] / 暂避 / 撤退', () => {
    const baseRun = createFloor1EliteTrialRun(20270163);
    const gearedRun: RunState = {
      ...baseRun,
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
        ...baseRun.stats,
        battlesWon: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };
    const baseNormal = stageLethalBattle(enterNormalFloor1EncounterBattle(gearedRun));
    const noFleeBattle: RunState = {
      ...baseNormal,
      battle: {
        ...baseNormal.battle!,
        allowEvade: false,
      },
    };

    let liveState: RunState = noFleeBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    expect(source.getSnapshot().battle?.canFlee).toBe(false);

    const gameoverState = playBattleToTerminal(noFleeBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(gameoverState.phase).toBe('gameover');

    liveState = gameoverState;
    const liveTip = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(liveTip, 'allowEvade=false non-boss live postmortem');
    expect(liveTip).not.toMatch(FLEE_ADVICE_RE);
    expect(liveTip).not.toContain('精锐试炼');
    expect(liveTip).toContain('[1/2/3]');
    expect(liveTip.length).toBeLessThanOrEqual(62);

    // Direct helper checks across Case 5a (enraged + 2F no sanctuary) and Case 6 (named & unnamed)
    const directNoFleeCases: ReadonlyArray<{
      readonly label: string;
      readonly input: DefeatPostmortemInput;
    }> = [
      {
        label: 'Case 5a enraged no-flee named',
        input: {
          outcome: 'defeat',
          floorReached: 2,
          battlesWon: 4,
          pactsAttempted: 2,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: '霜印兽',
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          lastBattleEnrageStacks: 2,
          codexBoundCount: 4,
          availableSanctuaryCount: 0,
        },
      },
      {
        label: 'Case 5a enraged no-flee unnamed',
        input: {
          outcome: 'defeat',
          floorReached: 3,
          battlesWon: 4,
          pactsAttempted: 2,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: null,
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          lastBattleEnrageStacks: 1,
          codexBoundCount: 4,
          availableSanctuaryCount: 0,
        },
      },
      {
        label: 'Case 5a 2F no-sanctuary no-flee named',
        input: {
          outcome: 'defeat',
          floorReached: 2,
          battlesWon: 4,
          pactsAttempted: 2,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: '霜印兽',
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          codexBoundCount: 4,
          availableSanctuaryCount: 0,
        },
      },
      {
        label: 'Case 5a 2F no-sanctuary no-flee unnamed',
        input: {
          outcome: 'defeat',
          floorReached: 2,
          battlesWon: 4,
          pactsAttempted: 2,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: null,
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          codexBoundCount: 4,
          availableSanctuaryCount: 0,
        },
      },
      {
        label: 'Case 6 5F no-flee named',
        input: {
          outcome: 'defeat',
          floorReached: 5,
          battlesWon: 8,
          pactsAttempted: 3,
          pactsSucceeded: 2,
          relicsCollected: 3,
          deathCauseName: '烛烬兽',
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          codexBoundCount: 5,
          availableSanctuaryCount: 0,
        },
      },
      {
        label: 'Case 6 5F no-flee unnamed',
        input: {
          outcome: 'defeat',
          floorReached: 5,
          battlesWon: 8,
          pactsAttempted: 3,
          pactsSucceeded: 2,
          relicsCollected: 3,
          deathCauseName: null,
          wasBossDefeat: false,
          finalBattleAllowFlee: false,
          codexBoundCount: 5,
          availableSanctuaryCount: 0,
        },
      },
    ];
    for (const tc of directNoFleeCases) {
      const tip = buildDefeatPostmortemTip(tc.input);
      assertCleanPlayerCopy(tip, tc.label);
      expect(tip!, tc.label).not.toMatch(FLEE_ADVICE_RE);
      expect(tip!, tc.label).toContain('[1/2/3]');
      expect(tip!.length, `${tc.label}: length=${tip!.length}`).toBeLessThanOrEqual(62);
    }
  });

  it('4. Battle-to-battle & run-to-run reset + memoization: winning an Elite Trial does NOT leak into a later normal defeat, and vice versa', () => {
    const baseRun = createFloor1EliteTrialRun(20270163);
    const gearedRun: RunState = {
      ...baseRun,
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
        ...baseRun.stats,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };

    // Part A: Win an Elite Trial -> return to explore -> enter normal flee-allowed battle -> wipe!
    const winnableTrial = stageOneHitWinBattle(enterFloor1EliteTrialBattle(gearedRun));
    let liveState: RunState = winnableTrial;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });

    expect(source.getSnapshot().battle?.isEliteTrial).toBe(true);
    expect(source.getSnapshot().battle?.canFlee).toBe(false);

    const afterTrialWin = playBattleToTerminal(winnableTrial, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(afterTrialWin.phase).toBe('explore');
    // Dismiss any pending battle reward so we cleanly move into a normal encounter
    const cleanExplore: RunState = {
      ...afterTrialWin,
      pendingBattleReward: undefined,
      dungeon: {
        ...afterTrialWin.dungeon,
        encounters: baseRun.dungeon.encounters.map((enc) => ({ ...enc, resolved: false })),
      },
    };
    liveState = cleanExplore;
    source.getSnapshot();

    const laterNormalBattle = stageLethalBattle(enterNormalFloor1EncounterBattle(cleanExplore));
    expect(laterNormalBattle.battle?.eliteTrialId).toBeUndefined();
    const normalGameover = playBattleToTerminal(laterNormalBattle, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(normalGameover.phase).toBe('gameover');

    liveState = normalGameover;
    const normalTipAfterTrialWin = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(normalTipAfterTrialWin, 'normal defeat after winning earlier Elite Trial');
    expect(normalTipAfterTrialWin).toContain('[F]');
    expect(normalTipAfterTrialWin).not.toContain('精锐试炼');

    // Repeated getSnapshot() with identical state hits memoization cleanly
    const firstSnap = source.getSnapshot();
    expect(source.getSnapshot()).toBe(firstSnap);

    // Part B: Now start a NEW run (different seed) -> enter normal battle -> then start Elite Trial -> wipe!
    const run2 = createFloor1EliteTrialRun(20270164);
    const run2Geared: RunState = {
      ...run2,
      relics: gearedRun.relics,
      stats: gearedRun.stats,
    };
    const run2NormalWin = stageOneHitWinBattle(enterNormalFloor1EncounterBattle(run2Geared));
    const afterNormalWin = playBattleToTerminal(run2NormalWin, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(afterNormalWin.phase).toBe('explore');

    const run2Trial = stageLethalBattle(
      enterFloor1EliteTrialBattle({ ...afterNormalWin, pendingBattleReward: undefined }),
    );
    const run2TrialGameover = playBattleToTerminal(run2Trial, (s) => {
      liveState = s;
      source.getSnapshot();
    });
    expect(run2TrialGameover.phase).toBe('gameover');

    liveState = run2TrialGameover;
    const run2TrialTip = source.getSnapshot().settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(run2TrialTip, 'Run 2 Elite Trial defeat after Run 1 normal defeat');
    expect(run2TrialTip).not.toMatch(FLEE_ADVICE_RE);
    expect(run2TrialTip).toContain('精锐试炼');

    // Part C: Whitespace-only eliteTrialId ('   ') is NOT treated as an Elite Trial
    const wsTrialBattle: RunState = {
      ...laterNormalBattle,
      battle: {
        ...laterNormalBattle.battle!,
        eliteTrialId: '   ',
      },
    };
    let wsState: RunState = wsTrialBattle;
    const wsSource = createLiveViewModelSource(() => wsState, { content: CONTENT_PACK });
    expect(wsSource.getSnapshot().battle?.canFlee).toBe(true);
    wsState = {
      ...wsTrialBattle,
      phase: 'gameover',
      battle: null,
      stats: { ...wsTrialBattle.stats, deathFloor: 1, deathCause: 'ember_candle' },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const wsTip = wsSource.getSnapshot().settlement?.defeatPostmortem ?? '';
    expect(wsTip).toContain('[F]');
    expect(wsTip).not.toContain('精锐试炼');
  });

  it('5. Hardens against corrupted / empty-party / unsafe prototype keys / non-string enemy names & enforces static redlines', () => {
    const hostileCauses: readonly unknown[] = [
      null,
      undefined,
      '',
      '   ',
      42,
      {},
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'valueOf',
      '侵蚀余毒 · __proto__',
      '侵蚀余毒 · constructor',
      '「__proto__」',
      'undefined',
      'NaN',
      'Infinity',
      '\u2605',
    ];
    for (const rawCause of hostileCauses) {
      for (const variant of [
        { wasEliteTrialDefeat: true, finalBattleAllowFlee: false, lastBattleEnrageStacks: 0 },
        { wasEliteTrialDefeat: true, finalBattleAllowFlee: false, lastBattleEnrageStacks: 2 },
        { wasEliteTrialDefeat: false, finalBattleAllowFlee: false, lastBattleEnrageStacks: 0 },
      ]) {
        const tip = buildDefeatPostmortemTip({
          outcome: 'defeat',
          floorReached: 1,
          battlesWon: 2,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          relicsCollected: 1,
          deathCauseName: rawCause as string | null,
          wasBossDefeat: false,
          codexBoundCount: 3,
          partySpeciesIds: [],
          availableSanctuaryCount: 0,
          ...variant,
        });
        assertCleanPlayerCopy(tip, `hostile cause=${String(rawCause)}`);
        expect(tip!).not.toMatch(FLEE_ADVICE_RE);
        expect(tip!).not.toContain('__proto__');
        expect(tip!).not.toContain('constructor');
        expect(tip!).not.toContain('prototype');
        expect(tip!).not.toContain('toString');
        expect(tip!).not.toContain('valueOf');
        expect(tip!).not.toContain('「');
        expect(tip!.length).toBeLessThanOrEqual(62);
      }
    }

    // 16+ char enemy name stays <= 62 chars (and <= 65 chars) across all new branches
    const longEnemy = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉';
    for (const variant of [
      { wasEliteTrialDefeat: true, finalBattleAllowFlee: false, floorReached: 1, relicsCollected: 1, lastBattleEnrageStacks: 0 },
      { wasEliteTrialDefeat: true, finalBattleAllowFlee: false, floorReached: 2, relicsCollected: 3, lastBattleEnrageStacks: 2 },
      { wasEliteTrialDefeat: false, finalBattleAllowFlee: false, floorReached: 1, relicsCollected: 1, lastBattleEnrageStacks: 0 },
      { wasEliteTrialDefeat: false, finalBattleAllowFlee: false, floorReached: 2, relicsCollected: 3, lastBattleEnrageStacks: 0 },
      { wasEliteTrialDefeat: false, finalBattleAllowFlee: false, floorReached: 2, relicsCollected: 3, lastBattleEnrageStacks: 2 },
    ]) {
      const tip = buildDefeatPostmortemTip({
        outcome: 'defeat',
        battlesWon: 3,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        deathCauseName: longEnemy,
        wasBossDefeat: false,
        codexBoundCount: 4,
        availableSanctuaryCount: 0,
        ...variant,
      });
      assertCleanPlayerCopy(tip, `long enemy name variant=${JSON.stringify(variant)}`);
      expect(tip!).not.toMatch(FLEE_ADVICE_RE);
      expect(tip!.length, `exceeded 62 chars: "${tip}" (${tip!.length})`).toBeLessThanOrEqual(62);
    }

    // Corrupted gameover state (empty party, null/malformed eliteTrials, explore-phase trap death on trial tile) never throws or false-triggers Elite Trial
    const baseRun = createFloor1EliteTrialRun(20270163);
    const trial = baseRun.dungeon.eliteTrials![0]!;
    const corruptedExploreDeath: RunState = {
      ...baseRun,
      phase: 'gameover',
      battle: null,
      party: { ...baseRun.party, members: [] as unknown as readonly CreatureInstance[] },
      dungeon: {
        ...baseRun.dungeon,
        playerPos: trial.pos,
        eliteTrials: [
          null as unknown as NonNullable<DungeonFloor['eliteTrials']>[number],
          { id: '__proto__', kind: 'ember_crucible', rewardKind: 'rare_relic', pos: trial.pos, resolved: false },
          trial,
        ] as DungeonFloor['eliteTrials'],
      },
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
        ...baseRun.stats,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        deathFloor: 1,
        deathCause: 'party_defeated',
      },
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'gameover' }],
    };
    expect(() => projectRunStateToViewModel(corruptedExploreDeath, { content: CONTENT_PACK })).not.toThrow();
    const exploreTrapTip =
      projectRunStateToViewModel(corruptedExploreDeath, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(exploreTrapTip, 'explore trap death on trial tile');
    expect(exploreTrapTip).not.toContain('精锐试炼');

    // Star-prefixed enemy name strips literal U+2605 cleanly
    const starEnemyTip = buildDefeatPostmortemTip({
      outcome: 'defeat',
      floorReached: 1,
      battlesWon: 2,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      relicsCollected: 1,
      deathCauseName: '\u2605烛烬兽',
      wasBossDefeat: false,
      wasEliteTrialDefeat: true,
      finalBattleAllowFlee: false,
      codexBoundCount: 3,
      availableSanctuaryCount: 0,
    });
    assertCleanPlayerCopy(starEnemyTip, 'star-prefixed enemy name');
    expect(starEnemyTip!).not.toContain('\u2605');
    expect(starEnemyTip!).toContain('「烛烬兽」');
    expect(starEnemyTip!).not.toMatch(FLEE_ADVICE_RE);

    // F5-reload resilience for Floor 5 allowEvade === false non-Boss battle
    const f5BaseRun = createFloor1EliteTrialRun(20270163);
    const f5NoEvadeReload: RunState = {
      ...f5BaseRun,
      phase: 'gameover',
      floor: 5,
      battle: null,
      relics: [
        {
          id: CONTENT_PACK.relics[0]!.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      dungeon: {
        ...f5BaseRun.dungeon,
        playerPos: { x: 2, y: 2 },
        sanctuaries: [],
        eliteTrials: [],
        encounters: [
          {
            id: 'enc_f5_edict_abyss',
            speciesId: 'seal_edict',
            tier: 'common',
            pos: { x: 3, y: 2 },
            aiState: 'chasing',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
      stats: {
        ...f5BaseRun.stats,
        maxFloorReached: 5,
        deathFloor: 5,
        battlesWon: 8,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        deathCause: 'seal_edict',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const f5ReloadTip =
      projectRunStateToViewModel(f5NoEvadeReload, { content: CONTENT_PACK }).settlement
        ?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(f5ReloadTip, 'F5 reloaded Floor 5 allowEvade=false non-Boss defeat');
    expect(f5ReloadTip).not.toMatch(FLEE_ADVICE_RE);
    expect(f5ReloadTip).not.toContain('精锐试炼');
    expect(f5ReloadTip).toContain('[1/2/3]');
    expect(f5ReloadTip.length).toBeLessThanOrEqual(62);

    // Static redlines on src/ui/liveAdapter.ts
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toContain('\u2605');
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
