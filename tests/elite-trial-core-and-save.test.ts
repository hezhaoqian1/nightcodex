import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EliteTrialChoice,
  type EliteTrialKind,
  type EliteTrialNode,
  type EliteTrialRewardKind,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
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

function writeTamperedRun(
  storage: StorageLike,
  state: unknown,
  overrideHash?: string,
): void {
  const hash = overrideHash ?? stateHash(state as RunState);
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1_700_000_000_000,
      stateHash: hash,
      state,
    }),
  );
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack | undefined = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y)
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findWalkableNeighborOf(
  state: RunState,
  origin: Point,
): { readonly dir: Direction; readonly pos: Point } {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const nx = origin.x + d.dx;
    const ny = origin.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] !== 'wall' && !occupied.has(`${String(nx)},${String(ny)}`)) {
      return { dir: d.dir, pos: { x: nx, y: ny } };
    }
  }
  throw new Error(`No open neighbor around (${String(origin.x)}, ${String(origin.y)})`);
}

function oppositeDir(dir: Direction): Direction {
  switch (dir) {
    case 'up':
      return 'down';
    case 'down':
      return 'up';
    case 'left':
      return 'right';
    case 'right':
      return 'left';
  }
}

function findSeedWithEliteTrial(options: {
  readonly kind?: EliteTrialKind;
  readonly rewardKind?: EliteTrialRewardKind;
  readonly floor?: number;
  readonly extraLoadout?: Partial<Parameters<typeof createRun>[1]>;
  readonly startSeed?: number;
  readonly content?: ContentPack | null;
}): { readonly seed: number; readonly state: RunState; readonly trial: EliteTrialNode } {
  const floor = options.floor ?? 1;
  const startSeed = options.startSeed ?? 21_000;
  const content = options.content === null ? undefined : (options.content ?? CONTENT_PACK);
  for (let seed = startSeed; seed < startSeed + 1200; seed += 1) {
    const base = createRun(seed, {
      starterParty: content !== undefined ? DEFAULT_STARTERS : [{ speciesId: 'starter_echo' }],
      ...(content !== undefined ? { content } : {}),
      maxFloors: Math.max(5, floor),
      eliteTrialMode: true,
      ...(options.extraLoadout ?? {}),
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, content) : base;
    const trial = atFloor.dungeon.eliteTrials?.find(
      (t) =>
        !t.resolved &&
        (options.kind === undefined || t.kind === options.kind) &&
        (options.rewardKind === undefined || t.rewardKind === options.rewardKind),
    );
    if (trial !== undefined) {
      return { seed, state: atFloor, trial };
    }
  }
  throw new Error(
    `No seed found with elite trial kind="${String(options.kind)}" rewardKind="${String(options.rewardKind)}" on floor ${String(floor)}`,
  );
}

/**
 * Wins an active Elite Trial battle cleanly via real `step(state, { type: 'use_skill', ... })`
 * by giving the active front beast decisive stats and finishing every living trial foe.
 */
function winBattleViaRealSkills(
  battleState: RunState,
  content: ContentPack | undefined = CONTENT_PACK,
  opts?: {
    readonly preserveDamagedParty?: boolean;
    readonly floorHostilityOverride?: number;
    readonly faintBenchIndex?: number;
  },
): RunState {
  if (battleState.phase !== 'battle' || battleState.battle === null) {
    throw new Error('Expected active battle state');
  }
  const activeIdx = battleState.party.activeIndex;
  const boostedMembers: CreatureInstance[] = battleState.party.members.map((m, idx) => {
    if (opts?.faintBenchIndex !== undefined && idx === opts.faintBenchIndex && idx !== activeIdx) {
      return { ...m, hp: 0, shield: 0 };
    }
    const targetHp =
      opts?.preserveDamagedParty === true
        ? Math.max(1, Math.floor(m.maxHp / 2))
        : m.maxHp;
    return {
      ...m,
      hp: targetHp,
      shield: idx === activeIdx ? 999 : m.shield,
      atk: idx === activeIdx ? 500 : m.atk,
      spd: idx === activeIdx ? 99 : m.spd,
    };
  });
  let cur: RunState = {
    ...battleState,
    ...(opts?.floorHostilityOverride !== undefined
      ? { floorHostility: opts.floorHostilityOverride }
      : {}),
    party: { ...battleState.party, members: boostedMembers },
  };
  let guard = 0;
  while (cur.phase === 'battle' && cur.battle !== null && guard < 12) {
    guard += 1;
    const targetIdx = cur.battle.enemies.findIndex((e) => e.hp > 0);
    if (targetIdx === -1) break;
    cur = step(deepFreeze(cur), { type: 'use_skill', skillIndex: 0, targetIndex: targetIdx }, content);
  }
  if (cur.phase !== 'explore') {
    throw new Error(`Expected battle victory to return to explore, got phase="${cur.phase}"`);
  }
  return cur;
}

describe('Opt-In Elite Trial Core Mode (eliteTrialMode)', () => {
  it('enforces strict runtime exports, exact PARITY combat.ts line locks, pure ASCII sim/, zero forbidden terms, and zero default/false/RNG drift', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Verify docs/PARITY.md exact function line numbers in src/sim/battle/combat.ts (0-line shift)
    const parityDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const combatLines = fs
      .readFileSync(path.resolve(process.cwd(), 'src/sim/battle/combat.ts'), 'utf8')
      .split(/\r?\n/);
    const lockedSymbols = [
      'resolveEnemyTargetRow',
      'ignoreAction',
      'syncPartyRows',
      'applyDamageToUnit',
      'scaleEnemyStat',
      'createEnemyCreatureFromSlot',
      'computePactFactors',
      'createInitialBattleState',
      'applyWeaknessToUnit',
      'resolveSpeedOrderedBattleTurn',
      'handleUseSkill',
      'handleAttemptPact',
    ] as const;
    for (const sym of lockedSymbols) {
      const actualLine =
        combatLines.findIndex((line) => new RegExp(`function\\s+${sym}\\b`).test(line)) + 1;
      expect(actualLine, `Missing function ${sym} in combat.ts`).toBeGreaterThan(0);
      expect(
        parityDoc.includes(`combat.ts:${String(actualLine)}`),
        `docs/PARITY.md must cite exact line combat.ts:${String(actualLine)} for ${sym}`,
      ).toBe(true);
    }

    // Zero Chinese prose anywhere in touched src/sim/** files
    const simFiles = ['src/sim/types.ts', 'src/sim/index.ts', 'src/sim/battle/combat.ts'];
    for (const rel of simFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(/[\u4e00-\u9fff]/.test(src), `Chinese prose found in ${rel}`).toBe(false);
    }

    // Zero forbidden terms across all touched files
    const checkedFiles = [
      'src/sim/types.ts',
      'src/sim/index.ts',
      'src/sim/battle/combat.ts',
      'src/save/storage.ts',
      'tests/elite-trial-core-and-save.test.ts',
    ];
    for (const rel of checkedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term found in ${rel}`).toBeNull();
    }

    // Multi-seed, multi-floor zero default/false hash drift & zero extra RNG on createRun/descend/restart
    for (let i = 0; i < 25; i += 1) {
      const seed = 31_001 + i * 89;
      const defaultRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const explicitFalseRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        eliteTrialMode: false,
      });
      const trialRun = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        eliteTrialMode: true,
      });

      expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));
      expect(JSON.stringify(defaultRun)).toBe(JSON.stringify(explicitFalseRun));
      expect('eliteTrialMode' in defaultRun).toBe(false);
      expect('pendingEliteTrialId' in defaultRun).toBe(false);
      expect('eliteTrials' in defaultRun.dungeon).toBe(false);
      expect(defaultRun.dungeon.rooms.some((r) => r.kind === 'elite')).toBe(false);
      expect('eliteTrialMode' in explicitFalseRun).toBe(false);
      expect('eliteTrials' in explicitFalseRun.dungeon).toBe(false);

      expect(trialRun.eliteTrialMode).toBe(true);
      expect(Array.isArray(trialRun.dungeon.eliteTrials)).toBe(true);
      expect(trialRun.rngState).toEqual(defaultRun.rngState);

      const defaultF3 = descendToFloor(defaultRun, 3, CONTENT_PACK);
      const falseF3 = descendToFloor(explicitFalseRun, 3, CONTENT_PACK);
      const trialF3 = descendToFloor(trialRun, 3, CONTENT_PACK);
      expect(stateHash(defaultF3)).toBe(stateHash(falseF3));
      expect(trialF3.eliteTrialMode).toBe(true);
      expect(Array.isArray(trialF3.dungeon.eliteTrials)).toBe(true);
      expect(trialF3.rngState).toEqual(defaultF3.rngState);

      const defaultRestart = step(defaultF3, { type: 'restart', seed: seed + 17 }, CONTENT_PACK);
      const trialRestart = step(trialF3, { type: 'restart', seed: seed + 17 }, CONTENT_PACK);
      expect(trialRestart.eliteTrialMode).toBe(true);
      expect('eliteTrialMode' in defaultRestart).toBe(false);
      expect('pendingEliteTrialId' in trialRestart).toBe(false);
      expect(trialRestart.rngState).toEqual(defaultRestart.rngState);
    }
  });

  it('opens pendingEliteTrialId on entry, blocks all unrelated explore inputs, supports leave + interact/re-step re-entry, and guards edge cases', () => {
    const { state, trial } = findSeedWithEliteTrial({ startSeed: 32_000 });
    const entered = stepOntoTile(state, trial.pos, CONTENT_PACK);

    expect(entered.phase).toBe('explore');
    expect(entered.pendingEliteTrialId).toBe(trial.id);
    expect(entered.dungeon.eliteTrials?.find((t) => t.id === trial.id)?.resolved).toBe(false);
    expect(entered.stats.stepsTaken).toBe(state.stats.stepsTaken + 1);
    expect(entered.lastEvents).toContainEqual({
      type: 'elite_trial_entered',
      eliteTrialId: trial.id,
      kind: trial.kind,
      rewardKind: trial.rewardKind,
      pos: trial.pos,
    });
    // Encounters do not advance while pending Elite Trial choice is open
    expect(entered.lastEvents.some((e) => e.type === 'encounter_moved')).toBe(false);

    const blockedInputs: readonly Input[] = [
      { type: 'move', dir: 'up' },
      { type: 'wait' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'choose_reward', optionIndex: -1 },
      { type: 'choose_sanctuary', choice: 'leave' },
      { type: 'choose_vault', choice: 'leave' },
      { type: 'choose_altar', choice: 'leave' },
    ];
    for (const input of blockedInputs) {
      const res = step(deepFreeze(entered), input, CONTENT_PACK);
      expect(res.tick).toBe(entered.tick + 1);
      expect(res.pendingEliteTrialId).toBe(trial.id);
      expect(res.party).toEqual(entered.party);
      expect(res.dungeon).toEqual(entered.dungeon);
      expect(res.rngState).toEqual(entered.rngState);
      expect(res.lastEvents).toEqual([
        { type: 'action_ignored', inputType: input.type, reason: 'pending_elite_trial_choice' },
      ]);
    }

    // Invalid choice ignored without side effects
    const badChoice = step(
      deepFreeze(entered),
      { type: 'choose_elite_trial', choice: 'cheat' as EliteTrialChoice },
      CONTENT_PACK,
    );
    expect(badChoice.pendingEliteTrialId).toBe(trial.id);
    expect(badChoice.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_elite_trial',
        reason: 'invalid_elite_trial_choice',
      },
    ]);

    // Restart still works while pending and keeps eliteTrialMode while clearing pendingEliteTrialId
    const restarted = step(deepFreeze(entered), { type: 'restart', seed: 99_111 }, CONTENT_PACK);
    expect(restarted.eliteTrialMode).toBe(true);
    expect('pendingEliteTrialId' in restarted).toBe(false);
    expect(restarted.floor).toBe(1);

    // Choosing 'leave' clears pendingEliteTrialId and keeps trial unresolved
    const left = step(
      deepFreeze(entered),
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    expect('pendingEliteTrialId' in left).toBe(false);
    expect(left.phase).toBe('explore');
    expect(left.dungeon.eliteTrials?.find((t) => t.id === trial.id)?.resolved).toBe(false);
    expect(left.lastEvents).toEqual([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: trial.id,
        kind: trial.kind,
        rewardKind: trial.rewardKind,
        choice: 'leave',
      },
    ]);

    // Pressing 'interact' while standing on the unresolved trial reopens pendingEliteTrialId
    const reopenedViaInteract = step(deepFreeze(left), { type: 'interact' }, CONTENT_PACK);
    expect(reopenedViaInteract.pendingEliteTrialId).toBe(trial.id);
    expect(reopenedViaInteract.lastEvents).toEqual([
      {
        type: 'elite_trial_entered',
        eliteTrialId: trial.id,
        kind: trial.kind,
        rewardKind: trial.rewardKind,
        pos: trial.pos,
      },
    ]);

    // Leaving, walking off, and stepping back onto the unresolved trial also reopens pendingEliteTrialId
    const leftAgain = step(
      deepFreeze(reopenedViaInteract),
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    const neighbor = findWalkableNeighborOf(leftAgain, trial.pos);
    const steppedOff = step(deepFreeze(leftAgain), { type: 'move', dir: neighbor.dir }, CONTENT_PACK);
    expect(steppedOff.phase).toBe('explore');
    expect('pendingEliteTrialId' in steppedOff).toBe(false);
    const steppedBack = step(
      deepFreeze(steppedOff),
      { type: 'move', dir: oppositeDir(neighbor.dir) },
      CONTENT_PACK,
    );
    expect(steppedBack.pendingEliteTrialId).toBe(trial.id);

    // Off-tile pendingEliteTrialId, disabled eliteTrialMode, wrong phase, and all-fainted party guards
    const defaultRun = createRun(32_999, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    expect(
      step(defaultRun, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK).lastEvents,
    ).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_elite_trial',
        reason: 'no_pending_elite_trial',
      },
    ]);

    const offTile = deepFreeze({ ...state, pendingEliteTrialId: trial.id });
    expect(
      step(offTile, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK).lastEvents,
    ).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_elite_trial',
        reason: 'elite_trial_not_found',
      },
    ]);

    const allDead: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    });
    const deadRes = step(allDead, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(deadRes.phase).toBe('gameover');
    expect('pendingEliteTrialId' in deadRes).toBe(false);
    expect(deadRes.stats.deathCause).toBe('party_defeated');

    // Stale pendingEliteTrialId and explicit eliteTrialMode: false stripped on battle/descend/flee
    const dirtyExplore = {
      ...defaultRun,
      eliteTrialMode: false,
      pendingEliteTrialId: 'elite_trial_f1_0',
    } as unknown as RunState;
    const commonEnc = defaultRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const cleanedBattle = stepOntoTile(dirtyExplore, commonEnc.pos, CONTENT_PACK);
    expect(cleanedBattle.phase).toBe('battle');
    expect('eliteTrialMode' in cleanedBattle).toBe(false);
    expect('pendingEliteTrialId' in cleanedBattle).toBe(false);
    expect('eliteTrialId' in cleanedBattle.battle!).toBe(false);
  });

  it('launches thematic battles for iron_gauntlet, ember_crucible, and echo_duel with exact modifiers, blocks flee, preserves pack-order invariance, and supports content-less fallback', () => {
    const speciesById = new Map(CONTENT_PACK.species.map((s) => [s.id, s]));

    // 1. iron_gauntlet: seal/metal/earth affinity + extra +6 starting shield
    const iron = findSeedWithEliteTrial({ kind: 'iron_gauntlet', floor: 1, startSeed: 33_000 });
    const ironEntered = stepOntoTile(iron.state, iron.trial.pos, CONTENT_PACK);
    const ironBattle = step(
      deepFreeze(ironEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    expect(ironBattle.phase).toBe('battle');
    expect('pendingEliteTrialId' in ironBattle).toBe(false);
    expect(ironBattle.battle).not.toBeNull();
    expect(ironBattle.battle!.isBoss).toBe(false);
    expect(ironBattle.battle!.encounterId).toBe(iron.trial.id);
    expect(ironBattle.battle!.eliteTrialId).toBe(iron.trial.id);
    expect(ironBattle.battle!.eliteTrialKind).toBe('iron_gauntlet');
    expect(ironBattle.battle!.eliteTrialRewardKind).toBe(iron.trial.rewardKind);
    expect(ironBattle.battle!.enemies.length).toBe(2);
    expect(ironBattle.battle!.enemies[0]!.row).toBe('front');
    expect(ironBattle.battle!.enemies[1]!.row).toBe('back');
    for (const enemy of ironBattle.battle!.enemies) {
      const sp = speciesById.get(enemy.speciesId)!;
      expect(
        sp.clan === 'seal' || sp.element === 'metal' || sp.element === 'earth',
        `Expected iron_gauntlet foe ${sp.id} to match seal/metal/earth`,
      ).toBe(true);
      // Back foe has base extraShield 0 -> +6 from iron_gauntlet guarantees shield >= 6!
      expect(enemy.shield).toBeGreaterThanOrEqual(6);
    }

    // Trial battles cannot be fled (cannot_flee_elite_trial)
    const fleeAttempt = step(deepFreeze(ironBattle), { type: 'flee' }, CONTENT_PACK);
    expect(fleeAttempt.phase).toBe('battle');
    expect(fleeAttempt.battle).toEqual(ironBattle.battle);
    expect(fleeAttempt.floorHostility).toBe(ironBattle.floorHostility);
    expect(fleeAttempt.stats.encountersAvoided).toBe(ironBattle.stats.encountersAvoided);
    expect(fleeAttempt.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_elite_trial' },
    ]);

    // Wrong phase guard: choose_elite_trial while already in battle is ignored
    const chooseInBattle = step(
      deepFreeze(ironBattle),
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(chooseInBattle.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_elite_trial', reason: 'not_in_explore_phase' },
    ]);

    // 2. ember_crucible: ember/fire affinity + +1000bp offense scale (powerScaleBp & atk)
    const ember = findSeedWithEliteTrial({ kind: 'ember_crucible', floor: 1, startSeed: 34_000 });
    const emberEntered = stepOntoTile(ember.state, ember.trial.pos, CONTENT_PACK);
    const emberBattle = step(
      deepFreeze(emberEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    expect(emberBattle.phase).toBe('battle');
    expect(emberBattle.battle!.eliteTrialKind).toBe('ember_crucible');
    expect(emberBattle.battle!.enemies.length).toBe(2);
    // Floor 1 baseline slots are 5650 (front) and 4825 (back) -> +1000bp yields 6650 and 5825!
    expect(emberBattle.battle!.enemies[0]!.powerScaleBp).toBe(6650);
    expect(emberBattle.battle!.enemies[1]!.powerScaleBp).toBe(5825);
    const emberFrontSpec = speciesById.get(emberBattle.battle!.enemies[0]!.speciesId)!;
    const baseEmberFrontAtk = Math.max(4, Math.floor((emberFrontSpec.baseStats.atk * 5650 + 5000) / 10000));
    const expectedEmberFrontAtk = Math.max(1, Math.floor((baseEmberFrontAtk * 11000 + 5000) / 10000));
    expect(emberBattle.battle!.enemies[0]!.atk).toBe(expectedEmberFrontAtk);
    for (const enemy of emberBattle.battle!.enemies) {
      const sp = speciesById.get(enemy.speciesId)!;
      expect(
        sp.clan === 'ember' || sp.element === 'fire',
        `Expected ember_crucible foe ${sp.id} to match ember/fire`,
      ).toBe(true);
    }

    // 3. echo_duel: echo/metal/water affinity + +2 spd and +2 charge tempo (charge starts at 3)
    const echo = findSeedWithEliteTrial({ kind: 'echo_duel', floor: 2, startSeed: 35_000 });
    const echoEntered = stepOntoTile(echo.state, echo.trial.pos, CONTENT_PACK);
    const echoBattle = step(
      deepFreeze(echoEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    expect(echoBattle.phase).toBe('battle');
    expect(echoBattle.battle!.eliteTrialKind).toBe('echo_duel');
    expect(echoBattle.battle!.enemies.length).toBe(2);
    const echoFrontSpec = speciesById.get(echoBattle.battle!.enemies[0]!.speciesId)!;
    // Floor 2 front scaleBp = 5800 -> spdScaleBp = 9000 + 580 = 9580 -> +2 tempo
    const baseEchoFrontSpd = Math.max(2, Math.floor((echoFrontSpec.baseStats.spd * 9580 + 5000) / 10000));
    expect(echoBattle.battle!.enemies[0]!.spd).toBe(baseEchoFrontSpd + 2);
    for (const enemy of echoBattle.battle!.enemies) {
      const sp = speciesById.get(enemy.speciesId)!;
      expect(
        sp.clan === 'echo' || sp.element === 'metal' || sp.element === 'water',
        `Expected echo_duel foe ${sp.id} to match echo/metal/water`,
      ).toBe(true);
      expect(enemy.charge).toBe(3); // base 1 + 2 tempo (<= maxCharge 4)
    }

    // ContentPack array-order invariance for enemy selection & battle start
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species].reverse(),
      encounters: [...CONTENT_PACK.encounters].reverse(),
      relics: [...CONTENT_PACK.relics].reverse(),
    };
    const echoBattleReversed = step(
      deepFreeze(echoEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      reversedPack,
    );
    expect(stateHash(echoBattleReversed)).toBe(stateHash(echoBattle));

    // Content-less fallback works cleanly and passes save/load round-trip
    const fallback = findSeedWithEliteTrial({ startSeed: 36_000, content: null });
    const fbEntered = stepOntoTile(fallback.state, fallback.trial.pos, undefined);
    const fbBattle = step(
      deepFreeze(fbEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      undefined,
    );
    expect(fbBattle.phase).toBe('battle');
    expect(fbBattle.battle!.enemies.length).toBe(2);
    expect(fbBattle.battle!.eliteTrialId).toBe(fallback.trial.id);
    const fbStorage = createMemoryStorage();
    expect(saveRunState(fbBattle, fbStorage).ok).toBe(true);
    const fbLoaded = loadRunSave(fbStorage);
    expect(fbLoaded.status).toBe('ok');
    if (fbLoaded.status === 'ok') {
      expect(stateHash(fbLoaded.data.state)).toBe(stateHash(fbBattle));
    }
  });

  it('grants Rare-preferred rewards on rare_relic trial victory for both battleRewardMode=false and battleRewardMode=true (with rarity fallback)', () => {
    const relicById = new Map(CONTENT_PACK.relics.map((r) => [r.id, r]));

    // 1. battleRewardMode: false -> direct deterministic Rare-preferred unowned relic grant
    const direct = findSeedWithEliteTrial({
      rewardKind: 'rare_relic',
      floor: 1,
      startSeed: 37_000,
    });
    const directEntered = stepOntoTile(direct.state, direct.trial.pos, CONTENT_PACK);
    const directBattle = step(
      deepFreeze(directEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    // Neutral rare_relic trial has NO +1500 pact bonus when party has no pact relics/affixes
    expect('bonusBp' in directBattle.battle!.pactFactors.breakdown).toBe(false);

    const directWon = winBattleViaRealSkills(directBattle, CONTENT_PACK);
    expect(directWon.phase).toBe('explore');
    expect(directWon.battle).toBeNull();
    expect(directWon.pendingBattleReward).toBeUndefined();
    expect(directWon.dungeon.eliteTrials?.find((t) => t.id === direct.trial.id)?.resolved).toBe(
      true,
    );
    expect(directWon.relics.length).toBe(directBattle.relics.length + 1);
    const grantedRelicId = directWon.relics[directWon.relics.length - 1]!.id;
    expect(relicById.get(grantedRelicId)?.rarity).toBe('rare');
    expect(directWon.lastEvents).toContainEqual({
      type: 'elite_trial_resolved',
      eliteTrialId: direct.trial.id,
      kind: direct.trial.kind,
      rewardKind: 'rare_relic',
      choice: 'accept',
      relicId: grantedRelicId,
    });

    // Resolved trial never reopens on interact
    const afterInteract = step(deepFreeze(directWon), { type: 'interact' }, CONTENT_PACK);
    expect('pendingEliteTrialId' in afterInteract).toBe(false);
    expect(afterInteract.lastEvents).toEqual([
      { type: 'interacted', floor: directWon.floor, pos: direct.trial.pos },
    ]);

    // Rarity fallback: when all rare relics are already owned, falls back to uncommon!
    const allRareOwned: RunState = {
      ...directBattle,
      relics: CONTENT_PACK.relics
        .filter((r) => r.rarity === 'rare')
        .map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        })),
    };
    const fallbackUncommonWin = winBattleViaRealSkills(allRareOwned, CONTENT_PACK);
    const uncommonId = fallbackUncommonWin.relics[fallbackUncommonWin.relics.length - 1]!.id;
    expect(relicById.get(uncommonId)?.rarity).toBe('uncommon');

    // 2. battleRewardMode: true -> Rare-preferred pendingBattleReward offer (source: 'elite', 2 rare options)
    const offerSeed = findSeedWithEliteTrial({
      rewardKind: 'rare_relic',
      floor: 2,
      extraLoadout: { battleRewardMode: true },
      startSeed: 38_000,
    });
    const offerEntered = stepOntoTile(offerSeed.state, offerSeed.trial.pos, CONTENT_PACK);
    const offerBattle = step(
      deepFreeze(offerEntered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    const offerWon = winBattleViaRealSkills(offerBattle, CONTENT_PACK);

    expect(offerWon.phase).toBe('explore');
    expect(offerWon.dungeon.eliteTrials?.find((t) => t.id === offerSeed.trial.id)?.resolved).toBe(
      true,
    );
    expect(offerWon.relics.length).toBe(offerBattle.relics.length);
    expect(offerWon.pendingBattleReward).toBeDefined();
    expect(offerWon.pendingBattleReward!.encounterId).toBe(offerSeed.trial.id);
    expect(offerWon.pendingBattleReward!.source).toBe('elite');
    expect(offerWon.pendingBattleReward!.relicIds.length).toBe(2);
    for (const rid of offerWon.pendingBattleReward!.relicIds) {
      expect(relicById.get(rid)?.rarity).toBe('rare');
    }
    expect(offerWon.lastEvents).toContainEqual({
      type: 'elite_trial_resolved',
      eliteTrialId: offerSeed.trial.id,
      kind: offerSeed.trial.kind,
      rewardKind: 'rare_relic',
      choice: 'accept',
    });
    expect(offerWon.lastEvents).toContainEqual({
      type: 'battle_reward_offered',
      encounterId: offerSeed.trial.id,
      source: 'elite',
      relicIds: [...offerWon.pendingBattleReward!.relicIds],
    });

    // Save/load round-trip on pendingBattleReward -> claim option 0 -> save/load round-trip
    const offerStorage = createMemoryStorage();
    expect(saveRunState(offerWon, offerStorage).ok).toBe(true);
    const offerLoaded = loadRunSave(offerStorage);
    expect(offerLoaded.status).toBe('ok');
    if (offerLoaded.status === 'ok') {
      expect(stateHash(offerLoaded.data.state)).toBe(stateHash(offerWon));
    }

    const claimed = step(deepFreeze(offerWon), { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    const chosenRelicId = offerWon.pendingBattleReward!.relicIds[0]!;
    expect(claimed.pendingBattleReward).toBeUndefined();
    expect(claimed.relics.some((r) => r.id === chosenRelicId)).toBe(true);
    expect(claimed.lastEvents).toContainEqual({
      type: 'battle_reward_claimed',
      encounterId: offerSeed.trial.id,
      source: 'elite',
      relicId: chosenRelicId,
    });
    const claimStorage = createMemoryStorage();
    expect(saveRunState(claimed, claimStorage).ok).toBe(true);
    const claimLoaded = loadRunSave(claimStorage);
    expect(claimLoaded.status).toBe('ok');
    if (claimLoaded.status === 'ok') {
      expect(stateHash(claimLoaded.data.state)).toBe(stateHash(claimed));
    }

    // Skipping via optionIndex: -1 also passes save/load
    const skipped = step(
      deepFreeze(offerWon),
      { type: 'choose_reward', optionIndex: -1 },
      CONTENT_PACK,
    );
    expect(skipped.pendingBattleReward).toBeUndefined();
    expect(skipped.lastEvents).toEqual([
      {
        type: 'battle_reward_skipped',
        encounterId: offerSeed.trial.id,
        source: 'elite',
      },
    ]);
    const skipStorage = createMemoryStorage();
    expect(saveRunState(skipped, skipStorage).ok).toBe(true);
    expect(loadRunSave(skipStorage).status).toBe('ok');
  });

  it('grants +1500bp pact bonus during high_bond_sigil battles (including attempt_pact & switches) and heals 20% living party + reduces floorHostility by 15 on victory', () => {
    const sigil = findSeedWithEliteTrial({
      rewardKind: 'high_bond_sigil',
      floor: 1,
      extraLoadout: {
        battleRewardMode: true,
        startingRelicIds: ['relic_vermilion_cord'], // +1800 bp starting relic -> total +3300 bp!
      },
      startSeed: 39_000,
    });
    const entered = stepOntoTile(sigil.state, sigil.trial.pos, CONTENT_PACK);
    const battle = step(
      deepFreeze(entered),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );

    expect(battle.phase).toBe('battle');
    expect(battle.battle!.eliteTrialRewardKind).toBe('high_bond_sigil');
    // +1800 from relic_vermilion_cord + 1500 from high_bond_sigil = +3300 bp
    expect(battle.battle!.pactFactors.breakdown.bonusBp).toBe(3300);
    const bd = battle.battle!.pactFactors.breakdown;
    const expectedChanceBp = Math.max(
      500,
      Math.min(9500, bd.baseBp + bd.weaknessBp + bd.sameClanBp - bd.hostilityPenaltyBp + 3300),
    );
    expect(battle.battle!.pactFactors.chanceBp).toBe(expectedChanceBp);

    // Persists across switch_active AND is reflected in attempt_pact event chanceBp!
    const afterSwitch = step(
      deepFreeze(battle),
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle!.pactFactors.breakdown.bonusBp).toBe(3300);

    // Prepare a guaranteed-condition-met target so attempt_pact executes and logs exact boosted chanceBp
    const target0 = afterSwitch.battle!.enemies[0]!;
    const readyForPact: RunState = {
      ...afterSwitch,
      floorHostility: 0,
      party: {
        ...afterSwitch.party,
        members: afterSwitch.party.members.map((m, idx) =>
          idx === afterSwitch.party.activeIndex ? { ...m, spd: 99, shield: 200 } : m,
        ),
      },
      battle: {
        ...afterSwitch.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [target0.uid],
        enemyAdvantageHits: 3,
        enemyAdvantageHitsByUid: { [target0.uid]: 3 },
        enemies: afterSwitch.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: Math.max(1, Math.floor(e.maxHp / 4)), shield: 0, weakness: 5, hostility: 0 }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const pactStep = step(
      deepFreeze(readyForPact),
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    const pactAttemptEv = pactStep.lastEvents.find((e) => e.type === 'pact_attempted');
    expect(pactAttemptEv).toBeDefined();
    if (pactAttemptEv?.type === 'pact_attempted') {
      // With weakness 5 (+4000) + baseBp (>=2500) + bonusBp (+1900), chance hits 9500 cap
      expect(pactAttemptEv.chanceBp).toBe(9500);
    }

    // Verify victory on high_bond_sigil heals living party by 20% maxHp (after 10% post-battle recovery),
    // leaves fainted bench member untouched, reduces floorHostility by 15 (clamped >= 0), and attaches NO pendingBattleReward.
    const damagedStart: RunState = {
      ...battle,
      floorHostility: 22,
      party: {
        ...battle.party,
        members: battle.party.members.map((m, idx) =>
          idx === 2 ? { ...m, hp: 0, shield: 0 } : { ...m, hp: Math.max(1, Math.floor(m.maxHp / 2)) },
        ),
      },
    };
    const m0 = damagedStart.party.members[0]!;
    const m1 = damagedStart.party.members[1]!;
    const post10Hp0 = Math.min(m0.maxHp, m0.hp + Math.max(1, Math.floor((m0.maxHp * 1000) / 10000)));
    const post10Hp1 = Math.min(m1.maxHp, m1.hp + Math.max(1, Math.floor((m1.maxHp * 1000) / 10000)));
    const expectedBonus0 = Math.min(
      m0.maxHp - post10Hp0,
      Math.max(1, Math.floor((m0.maxHp * 2000) / 10000)),
    );
    const expectedBonus1 = Math.min(
      m1.maxHp - post10Hp1,
      Math.max(1, Math.floor((m1.maxHp * 2000) / 10000)),
    );

    const won = winBattleViaRealSkills(damagedStart, CONTENT_PACK, {
      preserveDamagedParty: true,
      floorHostilityOverride: 22,
      faintBenchIndex: 2,
    });
    expect(won.phase).toBe('explore');
    expect(won.pendingBattleReward).toBeUndefined();
    expect(won.dungeon.eliteTrials?.find((t) => t.id === sigil.trial.id)?.resolved).toBe(true);
    expect(won.floorHostility).toBe(7); // 22 - 15 = 7
    expect(won.party.members[0]!.hp).toBe(post10Hp0 + expectedBonus0);
    expect(won.party.members[1]!.hp).toBe(post10Hp1 + expectedBonus1);
    expect(won.party.members[2]!.hp).toBe(0);
    expect(won.lastEvents).toContainEqual({
      type: 'elite_trial_resolved',
      eliteTrialId: sigil.trial.id,
      kind: sigil.trial.kind,
      rewardKind: 'high_bond_sigil',
      choice: 'accept',
      healed: expectedBonus0 + expectedBonus1,
      hostilityDelta: -15,
    });

    // Clamps hostility cleanly at 0 (no negative hostility, no -0)
    const zeroHostilityWon = winBattleViaRealSkills(battle, CONTENT_PACK, {
      floorHostilityOverride: 5,
    });
    expect(zeroHostilityWon.floorHostility).toBe(0);
    const zeroEv = zeroHostilityWon.lastEvents.find((e) => e.type === 'elite_trial_resolved');
    expect(zeroEv?.type).toBe('elite_trial_resolved');
    if (zeroEv?.type === 'elite_trial_resolved') {
      expect(zeroEv.hostilityDelta).toBe(-5);
    }

    const alreadyZeroWon = winBattleViaRealSkills(battle, CONTENT_PACK, {
      floorHostilityOverride: 0,
    });
    const alreadyZeroEv = alreadyZeroWon.lastEvents.find((e) => e.type === 'elite_trial_resolved');
    if (alreadyZeroEv?.type === 'elite_trial_resolved') {
      expect(Object.is(alreadyZeroEv.hostilityDelta, 0)).toBe(true);
    }

    // Winning the Elite Trial by PACTING the final enemy also marks trial resolved, applies sigil recovery, and round-trips save/load!
    let pactVictory: RunState | undefined;
    for (let offset = 0; offset < 30; offset += 1) {
      const candidate = step(
        deepFreeze({
          ...readyForPact,
          floorHostility: 20,
          rngState: [
            (readyForPact.rngState[0] + offset * 7919) >>> 0,
            (readyForPact.rngState[1] + offset * 104729) >>> 0,
            readyForPact.rngState[2] || 1,
            readyForPact.rngState[3] || 1,
          ] as readonly [number, number, number, number],
        }),
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      if (candidate.phase === 'explore' && candidate.stats.pactsSucceeded > readyForPact.stats.pactsSucceeded) {
        pactVictory = candidate;
        break;
      }
    }
    expect(pactVictory).toBeDefined();
    expect(
      pactVictory!.dungeon.eliteTrials?.find((t) => t.id === sigil.trial.id)?.resolved,
    ).toBe(true);
    expect(pactVictory!.floorHostility).toBe(5);
    expect(
      pactVictory!.lastEvents.some(
        (e) =>
          e.type === 'elite_trial_resolved' &&
          e.eliteTrialId === sigil.trial.id &&
          e.choice === 'accept' &&
          e.rewardKind === 'high_bond_sigil' &&
          e.hostilityDelta === -15,
      ),
    ).toBe(true);
    const pactWinStorage = createMemoryStorage();
    expect(saveRunState(pactVictory!, pactWinStorage).ok).toBe(true);
    const pactWinLoaded = loadRunSave(pactWinStorage);
    expect(pactWinLoaded.status).toBe('ok');
    if (pactWinLoaded.status === 'ok') {
      expect(stateHash(pactWinLoaded.data.state)).toBe(stateHash(pactVictory!));
    }
  });

  it('passes all-9-modes-combined save/load round-trips across explore, pendingEliteTrialId, leave, mid-trial battle, and victory states (including 4F corrode_tide)', () => {
    const seenKinds = new Set<EliteTrialKind>();
    const seenRewards = new Set<EliteTrialRewardKind>();
    let testedTrials = 0;

    for (let i = 0; i < 60; i += 1) {
      const seed = 45_000 + i * 137;
      const targetFloor = (i % 5) + 1;
      const base = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: i % 2 === 0,
      });
      const atFloor = targetFloor > 1 ? descendToFloor(base, targetFloor, CONTENT_PACK) : base;

      const s0 = createMemoryStorage();
      expect(saveRunState(atFloor, s0, () => 1_700_000_000_000 + i)).toEqual({ ok: true });
      const l0 = loadRunSave(s0);
      expect(l0.status).toBe('ok');
      if (l0.status === 'ok') {
        expect(stateHash(l0.data.state)).toBe(stateHash(atFloor));
      }

      const trial = atFloor.dungeon.eliteTrials?.[0];
      if (trial === undefined) continue;
      testedTrials += 1;
      seenKinds.add(trial.kind);
      seenRewards.add(trial.rewardKind);

      // 4F corrode_tide must never flood an Elite Trial tile
      if (targetFloor === 4 && atFloor.floorTheme?.corrodeTide !== undefined) {
        const idx = trial.pos.y * atFloor.dungeon.width + trial.pos.x;
        expect(atFloor.floorTheme.corrodeTide.floodedMask[idx]).toBe(false);
      }

      if (testedTrials <= 24) {
        // Enter -> save/load
        const entered = stepOntoTile(atFloor, trial.pos, CONTENT_PACK);
        expect(entered.pendingEliteTrialId).toBe(trial.id);
        const s1 = createMemoryStorage();
        expect(saveRunState(entered, s1, () => 1_700_000_010_000 + i)).toEqual({ ok: true });
        const l1 = loadRunSave(s1);
        expect(l1.status).toBe('ok');
        if (l1.status === 'ok') {
          expect(stateHash(l1.data.state)).toBe(stateHash(entered));
        }

        // Leave -> save/load
        const left = step(entered, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
        const s2 = createMemoryStorage();
        expect(saveRunState(left, s2, () => 1_700_000_020_000 + i)).toEqual({ ok: true });
        expect(loadRunSave(s2).status).toBe('ok');

        // Re-enter via interact -> accept -> mid-trial battle save/load
        const reopened = step(left, { type: 'interact' }, CONTENT_PACK);
        const battle = step(reopened, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
        expect(battle.phase).toBe('battle');
        const s3 = createMemoryStorage();
        expect(saveRunState(battle, s3, () => 1_700_000_030_000 + i)).toEqual({ ok: true });
        const l3 = loadRunSave(s3);
        expect(l3.status).toBe('ok');
        if (l3.status === 'ok') {
          expect(stateHash(l3.data.state)).toBe(stateHash(battle));
        }

        // Win trial battle -> post-victory save/load
        const won = winBattleViaRealSkills(battle, CONTENT_PACK);
        const s4 = createMemoryStorage();
        expect(saveRunState(won, s4, () => 1_700_000_040_000 + i)).toEqual({ ok: true });
        const l4 = loadRunSave(s4);
        expect(l4.status).toBe('ok');
        if (l4.status === 'ok') {
          expect(stateHash(l4.data.state)).toBe(stateHash(won));
        }
      }
    }

    expect(testedTrials).toBeGreaterThanOrEqual(45);
    expect(seenKinds.size).toBe(3);
    expect(seenRewards.size).toBe(2);
  });

  it('rejects every forged/tampered Elite Trial save variant in both saveRunState and loadRunSave (with recomputed stateHash)', () => {
    const sample = findSeedWithEliteTrial({
      rewardKind: 'high_bond_sigil',
      floor: 4,
      extraLoadout: {
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        trapMode: true,
        floorThemeMode: true,
        battleRewardMode: true,
      },
      startSeed: 52_000,
    });
    const entered = stepOntoTile(sample.state, sample.trial.pos, CONTENT_PACK);
    const battle = step(entered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    const won = winBattleViaRealSkills(battle, CONTENT_PACK);

    const rareSample = findSeedWithEliteTrial({
      rewardKind: 'rare_relic',
      floor: 1,
      extraLoadout: { battleRewardMode: true },
      startSeed: 53_000,
    });
    const rareEntered = stepOntoTile(rareSample.state, rareSample.trial.pos, CONTENT_PACK);
    const rareBattle = step(
      rareEntered,
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    const rareWon = winBattleViaRealSkills(rareBattle, CONTENT_PACK);

    const baseDefault = createRun(52_999, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const assertRejected = (label: string, forged: unknown): void => {
      const sSave = createMemoryStorage();
      const saveRes = saveRunState(forged as RunState, sSave, () => 1_700_000_200_000);
      expect(saveRes.ok, `saveRunState should reject: ${label}`).toBe(false);

      const sLoad = createMemoryStorage();
      writeTamperedRun(sLoad, forged);
      const loadRes = loadRunSave(sLoad);
      expect(loadRes.status, `loadRunSave should reject: ${label}`).toBe('corrupted');
    };

    // 1. Flag tampering
    assertRejected('eliteTrialMode: false', { ...baseDefault, eliteTrialMode: false });
    assertRejected('eliteTrialMode: "true"', { ...baseDefault, eliteTrialMode: 'true' });
    assertRejected('dungeon.eliteTrials without eliteTrialMode', {
      ...baseDefault,
      dungeon: { ...baseDefault.dungeon, eliteTrials: [] },
    });
    const { eliteTrials: _omittedTrials, ...dungeonWithoutTrials } = sample.state.dungeon;
    void _omittedTrials;
    assertRejected('missing dungeon.eliteTrials when eliteTrialMode: true', {
      ...sample.state,
      dungeon: dungeonWithoutTrials,
    });
    assertRejected('elite room kind without eliteTrialMode', {
      ...baseDefault,
      dungeon: {
        ...baseDefault.dungeon,
        rooms: baseDefault.dungeon.rooms.map((r, idx) =>
          idx === baseDefault.dungeon.rooms.length - 1 ? { ...r, kind: 'elite' } : r,
        ),
      },
    });
    assertRejected('elite room with empty eliteTrials array', {
      ...sample.state,
      dungeon: { ...sample.state.dungeon, eliteTrials: [] },
    });

    // 2. EliteTrialNode field & geometry tampering
    assertRejected('invalid EliteTrialKind', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, kind: 'god_mode' }],
      },
    });
    assertRejected('invalid EliteTrialRewardKind', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, rewardKind: 'infinite_relics' }],
      },
    });
    assertRejected('non-boolean resolved', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, resolved: 0 }],
      },
    });
    assertRejected('extra key on EliteTrialNode', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, injected: 1 }],
      },
    });
    assertRejected('extra key on EliteTrialNode.pos', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, pos: { ...sample.trial.pos, z: 0 } }],
      },
    });
    assertRejected('duplicate trial IDs', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [sample.trial, { ...sample.trial }],
      },
    });
    assertRejected('prototype key trial ID', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, id: '__proto__' }],
      },
    });
    assertRejected('trial on wall tile (0,0)', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, pos: { x: 0, y: 0 } }],
      },
    });
    assertRejected('trial on stairs_down tile', {
      ...sample.state,
      dungeon: {
        ...sample.state.dungeon,
        eliteTrials: [{ ...sample.trial, pos: sample.state.dungeon.stairsPos }],
      },
    });

    // 3. Forged pendingEliteTrialId invariants
    assertRejected('pendingEliteTrialId without eliteTrialMode', {
      ...baseDefault,
      pendingEliteTrialId: 'elite_trial_f1_0',
    });
    assertRejected('off-tile pendingEliteTrialId', {
      ...sample.state,
      pendingEliteTrialId: sample.trial.id,
    });
    assertRejected('pendingEliteTrialId pointing to resolved trial', {
      ...won,
      pendingEliteTrialId: sample.trial.id,
    });
    assertRejected('pendingEliteTrialId in battle phase', {
      ...battle,
      pendingEliteTrialId: sample.trial.id,
    });
    const altarOnFloor = entered.dungeon.altars?.[0];
    if (altarOnFloor !== undefined) {
      assertRejected('pendingEliteTrialId + pendingAltarId mutual exclusion', {
        ...entered,
        pendingAltarId: altarOnFloor.id,
      });
    }
    assertRejected('pendingEliteTrialId + pendingBattleReward mutual exclusion', {
      ...rareWon,
      pendingEliteTrialId: rareSample.trial.id,
    });

    // 4. Forged BattleState elite trial invariants
    assertRejected('battle.eliteTrialId with isBoss: true', {
      ...battle,
      battle: { ...battle.battle!, isBoss: true },
    });
    assertRejected('battle.eliteTrialId with mismatched encounterId', {
      ...battle,
      battle: { ...battle.battle!, encounterId: 'enc_forged' },
    });
    const wrongKind: EliteTrialKind =
      sample.trial.kind === 'iron_gauntlet' ? 'ember_crucible' : 'iron_gauntlet';
    assertRejected('battle.eliteTrialKind mismatched vs dungeon node', {
      ...battle,
      battle: { ...battle.battle!, eliteTrialKind: wrongKind },
    });
    assertRejected('battle.eliteTrialRewardKind mismatched vs dungeon node', {
      ...battle,
      battle: { ...battle.battle!, eliteTrialRewardKind: 'rare_relic' },
    });
    assertRejected('battle.eliteTrialId pointing to already resolved trial', {
      ...battle,
      dungeon: {
        ...battle.dungeon,
        eliteTrials: battle.dungeon.eliteTrials?.map((t) => ({ ...t, resolved: true })),
      },
    });
    const normalEnc = baseDefault.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common')!;
    const normalBattle = stepOntoTile(baseDefault, normalEnc.pos, CONTENT_PACK);
    assertRejected('battle.eliteTrialKind present without eliteTrialId', {
      ...normalBattle,
      battle: { ...normalBattle.battle!, eliteTrialKind: 'iron_gauntlet' },
    });
    assertRejected('battle.eliteTrialRewardKind present without eliteTrialId', {
      ...normalBattle,
      battle: { ...normalBattle.battle!, eliteTrialRewardKind: 'high_bond_sigil' },
    });
    assertRejected('battle.eliteTrialId without eliteTrialMode', {
      ...normalBattle,
      battle: {
        ...normalBattle.battle!,
        encounterId: 'elite_trial_f1_0',
        eliteTrialId: 'elite_trial_f1_0',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
    });
    // Forged pactFactors.breakdown.bonusBp on high_bond_sigil trial battle
    assertRejected('high_bond_sigil battle with forged bonusBp=0/wrong value', {
      ...battle,
      battle: {
        ...battle.battle!,
        pactFactors: {
          ...battle.battle!.pactFactors,
          breakdown: {
            ...battle.battle!.pactFactors.breakdown,
            bonusBp: 500,
          },
        },
      },
    });

    // 5. 4F corrode_tide flooding an Elite Trial tile
    if (sample.state.floorTheme?.corrodeTide !== undefined) {
      const flooded = [...sample.state.floorTheme.corrodeTide.floodedMask];
      flooded[sample.trial.pos.y * sample.state.dungeon.width + sample.trial.pos.x] = true;
      assertRejected('4F corrode_tide flooded elite trial tile', {
        ...sample.state,
        floorTheme: {
          ...sample.state.floorTheme,
          corrodeTide: {
            ...sample.state.floorTheme.corrodeTide,
            floodedMask: flooded,
          },
        },
      });
    }

    // 6. Forged events & pendingBattleReward
    assertRejected('elite_trial_entered with extra key', {
      ...entered,
      lastEvents: [
        {
          type: 'elite_trial_entered',
          eliteTrialId: sample.trial.id,
          kind: sample.trial.kind,
          rewardKind: sample.trial.rewardKind,
          pos: sample.trial.pos,
          injected: true,
        },
      ],
    });
    assertRejected('elite_trial_resolved leave with forged relicId', {
      ...entered,
      pendingEliteTrialId: undefined,
      lastEvents: [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: sample.trial.id,
          kind: sample.trial.kind,
          rewardKind: sample.trial.rewardKind,
          choice: 'leave',
          relicId: CONTENT_PACK.relics[0]!.id,
        } satisfies SimEvent,
      ],
    });
    assertRejected('elite_trial_resolved high_bond_sigil with positive hostilityDelta', {
      ...won,
      lastEvents: [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: sample.trial.id,
          kind: sample.trial.kind,
          rewardKind: 'high_bond_sigil',
          choice: 'accept',
          healed: 5,
          hostilityDelta: 10,
        } satisfies SimEvent,
      ],
    });
    assertRejected('elite_trial_resolved high_bond_sigil with hostilityDelta < -15', {
      ...won,
      lastEvents: [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: sample.trial.id,
          kind: sample.trial.kind,
          rewardKind: 'high_bond_sigil',
          choice: 'accept',
          healed: 5,
          hostilityDelta: -20,
        } satisfies SimEvent,
      ],
    });
    assertRejected('pendingBattleReward pointing to high_bond_sigil trial', {
      ...won,
      pendingBattleReward: {
        encounterId: sample.trial.id,
        source: 'elite',
        relicIds: rareWon.pendingBattleReward!.relicIds,
      },
    });
    assertRejected('pendingBattleReward with forged relicIds on rare_relic trial', {
      ...rareWon,
      pendingBattleReward: {
        encounterId: rareSample.trial.id,
        source: 'elite',
        relicIds: [CONTENT_PACK.relics.find((r) => r.rarity === 'common')!.id],
      },
    });
  });
});
