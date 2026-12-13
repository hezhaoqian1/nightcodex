import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EnemyIntent,
  type FloorThemeRuntimeState,
  type Point,
  type RelicInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import type { SettlementUnlockGoalMeta } from '../src/save/unlockGoals';
import type { MinimapCellView } from '../src/ui/viewModel';

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const ALL_DIRS: readonly Direction[] = ['up', 'right', 'down', 'left'];

function makeFullModeRun(seed: number, relicCount = 6): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    rollStarterAffixes: true,
    floorThemeMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    relicSynergyMode: true,
    battleRewardMode: true,
  });
  const relics: RelicInstance[] = CONTENT_PACK.relics.slice(0, relicCount).map((def, idx) => ({
    id: def.id,
    active: true,
    charges: idx % 3,
    maxCharges: idx % 2 === 0 ? 3 : null,
    triggeredCount: 0,
  }));
  return { ...base, relics };
}

function findNextStepDirection(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) return null;
  const total = width * height;
  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;
  const deltas: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: -1, dir: 'up' },
    { dx: 1, dy: 0, dir: 'right' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: -1, dy: 0, dir: 'left' },
  ];
  let head = 0;
  let found = false;
  while (head < queue.length) {
    const curr = queue[head++]!;
    if (curr === targetIdx) {
      found = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const d of deltas) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }
  if (!found) return null;
  let cur = targetIdx;
  while (parent[cur] !== -1 && parent[cur] !== startIdx) {
    cur = parent[cur]!;
  }
  const dx = (cur % width) - playerPos.x;
  const dy = Math.floor(cur / width) - playerPos.y;
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 1 && dy === 0) return 'right';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  return null;
}

function collectExploreTrace(count: number, initialSeed = 20261212): RunState[] {
  let state = makeFullModeRun(initialSeed, 6);
  const trace: RunState[] = [state];
  let seed = initialSeed + 1;
  let guard = 0;
  let lastPosKey = '';
  while (trace.length < count && guard < count * 12) {
    guard += 1;
    if (state.phase !== 'explore') {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
      continue;
    }
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const activeEncs = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const candidates: Direction[] = [];
    for (const dir of ALL_DIRS) {
      const nx = playerPos.x + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0);
      const ny = playerPos.y + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0);
      if (
        nx >= 0 &&
        nx < width &&
        ny >= 0 &&
        ny < height &&
        tiles[ny * width + nx] !== 'wall' &&
        !activeEncs.has(`${nx},${ny}`)
      ) {
        candidates.push(dir);
      }
    }
    if (candidates.length === 0) {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
      continue;
    }
    const nonBack = candidates.filter((dir) => {
      const nx = playerPos.x + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0);
      const ny = playerPos.y + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0);
      return `${nx},${ny}` !== lastPosKey;
    });
    const pool = nonBack.length > 0 ? nonBack : candidates;
    const dir = pool[guard % pool.length]!;
    const prevKey = `${playerPos.x},${playerPos.y}`;
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      (next.dungeon.playerPos.x !== playerPos.x || next.dungeon.playerPos.y !== playerPos.y)
    ) {
      lastPosKey = prevKey;
      state = next;
      trace.push(state);
    } else {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
    }
  }
  return trace;
}

function collectBattleTrace(count: number, initialSeed = 20261213): RunState[] {
  let state = makeFullModeRun(initialSeed, 6);
  const trace: RunState[] = [];
  let seed = initialSeed + 1;
  let guard = 0;
  while (trace.length < count && guard < count * 80) {
    guard += 1;
    if (state.phase === 'explore') {
      const enc = state.dungeon.encounters.find((e) => !e.resolved);
      if (!enc) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      const dir = findNextStepDirection(state.dungeon, enc.pos);
      if (dir === null) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      const prevPos = state.dungeon.playerPos;
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase === 'battle') {
        state = next;
        trace.push(state);
      } else if (
        next.phase === 'explore' &&
        (next.dungeon.playerPos.x !== prevPos.x || next.dungeon.playerPos.y !== prevPos.y)
      ) {
        state = next;
      } else {
        state = makeFullModeRun(seed++, 6);
      }
    } else if (state.phase === 'battle' && state.battle !== null) {
      const aliveIdx = Math.max(
        0,
        state.battle.enemies.findIndex((e) => e.hp > 0),
      );
      const prevTurn = state.battle.turn;
      const prevActive = state.party.activeIndex;
      const tryAction = (action: Parameters<typeof step>[1]): RunState | null => {
        const res = step(state, action, CONTENT_PACK);
        if (res.phase !== 'battle') return res;
        if (
          res.battle !== null &&
          (res.battle.turn !== prevTurn ||
            res.party.activeIndex !== prevActive ||
            res.battle.enemies !== state.battle?.enemies)
        ) {
          return res;
        }
        return null;
      };
      let advanced: RunState | null = null;
      if (guard % 5 === 0 && state.party.members.length > 1) {
        const nextIdx = (state.party.activeIndex + 1) % state.party.members.length;
        advanced = tryAction({ type: 'switch_active', memberIndex: nextIdx });
      }
      if (advanced === null) {
        advanced = tryAction({ type: 'use_skill', skillIndex: guard % 3, targetIndex: aliveIdx });
      }
      if (advanced === null) {
        advanced = tryAction({ type: 'use_skill', skillIndex: 0, targetIndex: aliveIdx });
      }
      if (advanced === null) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      state = advanced;
      if (state.phase === 'battle') trace.push(state);
    } else {
      state = makeFullModeRun(seed++, 6);
    }
  }
  return trace;
}

function enterRealFloor3BossBattle(seed = 3307): RunState {
  let state = makeFullModeRun(seed, 6);
  for (let f = 1; f < 3; f += 1) {
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          stairsUnlocked: true,
          playerPos: { ...state.dungeon.stairsPos },
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
  }
  const bossEnc = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (!bossEnc) {
    throw new Error('Expected Floor 3 boss encounter');
  }
  let walk: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      encounters: [bossEnc],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      traps: [],
    },
  };
  for (let s = 0; s < 160 && walk.phase === 'explore'; s += 1) {
    const dir = findNextStepDirection(walk.dungeon, bossEnc.pos);
    if (dir === null) break;
    walk = step(walk, { type: 'move', dir }, CONTENT_PACK);
  }
  if (walk.phase !== 'battle' || walk.battle === null || !walk.battle.bossState) {
    throw new Error('Failed to enter Floor 3 boss battle');
  }
  return walk;
}

interface DungeonReadCounts {
  tiles: number;
  explored: number;
  visible: number;
  shrines: number;
  sanctuaries: number;
  vaults: number;
  traps: number;
  altars: number;
  eliteTrials: number;
  encounters: number;
}

function spyOnDungeonArrays(dungeon: DungeonFloor): {
  readonly spied: DungeonFloor;
  readonly counts: DungeonReadCounts;
  readonly reset: () => void;
} {
  const counts: DungeonReadCounts = {
    tiles: 0,
    explored: 0,
    visible: 0,
    shrines: 0,
    sanctuaries: 0,
    vaults: 0,
    traps: 0,
    altars: 0,
    eliteTrials: 0,
    encounters: 0,
  };
  const spied: DungeonFloor = { ...dungeon };
  const keys: readonly (keyof DungeonReadCounts)[] = [
    'tiles',
    'explored',
    'visible',
    'shrines',
    'sanctuaries',
    'vaults',
    'traps',
    'altars',
    'eliteTrials',
    'encounters',
  ];
  for (const key of keys) {
    const value = dungeon[key];
    Object.defineProperty(spied, key, {
      enumerable: true,
      configurable: true,
      get() {
        counts[key] += 1;
        return value;
      },
    });
  }
  return {
    spied,
    counts,
    reset: () => {
      for (const key of keys) {
        counts[key] = 0;
      }
    },
  };
}

function attachCellReadSpy(cell: MinimapCellView): {
  readonly getReads: () => number;
  readonly reset: () => void;
} {
  let reads = 0;
  const props: readonly (keyof MinimapCellView)[] = [
    'x',
    'y',
    'walkable',
    'fog',
    'marker',
    'hasLantern',
    'isCorridor',
    'chasing',
  ];
  for (const prop of props) {
    const hasOwn = Object.prototype.hasOwnProperty.call(cell, prop);
    const val = cell[prop];
    Object.defineProperty(cell, prop, {
      enumerable: hasOwn,
      configurable: true,
      get() {
        reads += 1;
        return val;
      },
    });
  }
  return {
    getReads: () => reads,
    reset: () => {
      reads = 0;
    },
  };
}

function attachEnemyIntentsSpy(battle: BattleState): {
  readonly spiedBattle: BattleState;
  readonly getReadCount: () => number;
  readonly reset: () => void;
} {
  const intents = battle.enemyIntents;
  let readCount = 0;
  const spiedBattle: BattleState = { ...battle };
  Object.defineProperty(spiedBattle, 'enemyIntents', {
    enumerable: true,
    configurable: true,
    get(): readonly EnemyIntent[] {
      readCount += 1;
      return intents;
    },
  });
  return {
    spiedBattle,
    getReadCount: () => readCount,
    reset: () => {
      readCount = 0;
    },
  };
}

describe('LiveAdapter Snapshot & Projection Hotpath Optimization', () => {
  it('reduces dungeon/telemetry passes to single-pass and skips unchanged MinimapCellView property reads via bit-packed DungeonCellCache', () => {
    const trace = collectExploreTrace(12, 20261221);
    expect(trace.length).toBe(12);

    const step0 = trace[0]!;
    const step1 = trace[1]!;
    expect(step0.seed).toBe(step1.seed);
    expect(step0.floor).toBe(step1.floor);

    const spy0 = spyOnDungeonArrays(step0.dungeon);
    let tile0Reads0 = 0;
    const spiedTiles0 = step0.dungeon.tiles.slice();
    const tile0Val0 = spiedTiles0[0]!;
    Object.defineProperty(spiedTiles0, 0, {
      enumerable: true,
      configurable: true,
      get() {
        tile0Reads0 += 1;
        return tile0Val0;
      },
    });
    Object.defineProperty(spy0.spied, 'tiles', {
      enumerable: true,
      configurable: true,
      get() {
        spy0.counts.tiles += 1;
        return spiedTiles0;
      },
    });
    spy0.reset();
    let current: RunState = { ...step0, dungeon: spy0.spied };
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    // Cold projection: single-pass merged projectDungeon + floorTelemetry iterates tiles ONCE (not twice!)
    const vm0 = source.getSnapshot();
    expect(vm0).toEqual(projectRunStateToViewModel(step0, { content: CONTENT_PACK }));
    expect(tile0Reads0).toBe(1);
    expect(spy0.counts.tiles).toBeLessThanOrEqual(2);
    expect(spy0.counts.explored).toBeLessThanOrEqual(2);
    expect(spy0.counts.shrines).toBeLessThanOrEqual(2);
    expect(spy0.counts.sanctuaries).toBeLessThanOrEqual(2);
    expect(spy0.counts.vaults).toBeLessThanOrEqual(2);
    expect(spy0.counts.traps).toBeLessThanOrEqual(2);
    expect(spy0.counts.altars).toBeLessThanOrEqual(2);
    expect(spy0.counts.encounters).toBeLessThanOrEqual(2);

    // Find unchanged hidden wall cells between step0 and step1 and instrument their property reads
    const unchangedCellIndices: number[] = [];
    for (let idx = 0; idx < vm0.dungeon.cells.length; idx += 1) {
      const c0 = vm0.dungeon.cells[idx]!;
      if (
        !c0.walkable &&
        c0.fog === 'hidden' &&
        step1.dungeon.tiles[idx] === 'wall' &&
        step1.dungeon.visible[idx] !== true &&
        step1.dungeon.explored[idx] !== true
      ) {
        unchangedCellIndices.push(idx);
        if (unchangedCellIndices.length >= 16) break;
      }
    }
    expect(unchangedCellIndices.length).toBeGreaterThanOrEqual(8);
    const cellSpies = unchangedCellIndices.map((idx) => attachCellReadSpy(vm0.dungeon.cells[idx]!));

    // Advance 1 explore step with a spied dungeon wrapper
    const spy1 = spyOnDungeonArrays(step1.dungeon);
    let tile0Reads1 = 0;
    const spiedTiles1 = step1.dungeon.tiles.slice();
    const tile0Val1 = spiedTiles1[0]!;
    Object.defineProperty(spiedTiles1, 0, {
      enumerable: true,
      configurable: true,
      get() {
        tile0Reads1 += 1;
        return tile0Val1;
      },
    });
    Object.defineProperty(spy1.spied, 'tiles', {
      enumerable: true,
      configurable: true,
      get() {
        spy1.counts.tiles += 1;
        return spiedTiles1;
      },
    });
    spy1.reset();
    current = { ...step1, dungeon: spy1.spied };
    const vm1 = source.getSnapshot();
    const baseline1 = projectRunStateToViewModel(step1, { content: CONTENT_PACK });

    // Single-pass dungeon projection: tiles[0] read ONCE (vs 2x in HEAD), and array getters never double-scanned!
    expect(tile0Reads1).toBe(1);
    expect(spy1.counts.tiles).toBeLessThanOrEqual(2);
    expect(spy1.counts.explored).toBeLessThanOrEqual(2);
    expect(spy1.counts.shrines).toBeLessThanOrEqual(2);
    expect(spy1.counts.sanctuaries).toBeLessThanOrEqual(2);
    expect(spy1.counts.vaults).toBeLessThanOrEqual(2);
    expect(spy1.counts.traps).toBeLessThanOrEqual(2);
    expect(spy1.counts.altars).toBeLessThanOrEqual(2);
    expect(spy1.counts.encounters).toBeLessThanOrEqual(2);

    // Bit-packed Uint16Array code cache hits without reading ANY property on unchanged MinimapCellView objects!
    const totalUnchangedCellPropReads = cellSpies.reduce((acc, s) => acc + s.getReads(), 0);
    expect(totalUnchangedCellPropReads).toBe(0);

    // Unchanged cells preserve exact object identity and semantic equality
    for (const idx of unchangedCellIndices) {
      expect(vm1.dungeon.cells[idx]).toBe(vm0.dungeon.cells[idx]);
    }
    expect(vm1).toEqual(baseline1);

    // High cell reuse ratio across consecutive explore moves
    let reusedCells = 0;
    for (let i = 0; i < vm1.dungeon.cells.length; i += 1) {
      if (vm1.dungeon.cells[i] === vm0.dungeon.cells[i]) reusedCells += 1;
    }
    expect(reusedCells / vm1.dungeon.cells.length).toBeGreaterThan(0.8);

    // Pure floorHostility update (no dungeon cell changes) reuses the EXACT cells array reference (0 cell allocations!)
    current = {
      ...step1,
      floorHostility: step1.floorHostility + 7,
      tick: step1.tick + 1,
    };
    const vmHostilityOnly = source.getSnapshot();
    expect(vmHostilityOnly.dungeon.cells).toBe(vm1.dungeon.cells);
    expect(vmHostilityOnly.dungeon.floorHostility).toBe(step1.floorHostility + 7);
    expect(vmHostilityOnly).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));
  });

  it('eliminates redundant uncovered-codex species scans on warm explore steps and redundant dungeon POI scans in battle/whisper hotpaths', () => {
    const exploreTrace = collectExploreTrace(4, 20261222);
    const baseExplore = exploreTrace[0]!;
    const nextExplore = exploreTrace[1]!;

    // Instrument party.members[i].speciesId reads across a warm explore move
    let speciesIdReads = 0;
    const spiedMembers: readonly CreatureInstance[] = baseExplore.party.members.map((m) => {
      const clone: CreatureInstance = { ...m };
      const speciesId = m.speciesId;
      Object.defineProperty(clone, 'speciesId', {
        enumerable: true,
        configurable: true,
        get() {
          speciesIdReads += 1;
          return speciesId;
        },
      });
      return clone;
    });
    const sharedParty = { ...baseExplore.party, members: spiedMembers };
    let current: RunState = { ...baseExplore, party: sharedParty };

    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    // 1. Cold snapshot warms party & codex caches
    const vm0 = source.getSnapshot();
    expect(vm0).toEqual(projectRunStateToViewModel(baseExplore, { content: CONTENT_PACK }));

    // 2. Warm unchanged RunState returns exact === ref with 0 speciesId reads
    speciesIdReads = 0;
    const vmSame = source.getSnapshot();
    expect(vmSame).toBe(vm0);
    expect(speciesIdReads).toBe(0);

    // 3. Warm explore move (new RunState + new dungeon, SAME unchanged party with all species in CONTENT_PACK):
    //    matchExplorePartySnap reads speciesId ONCE per member, and allSpeciesInIndex skips computeUncoveredPartyCodexKey!
    speciesIdReads = 0;
    const nextDungeonSpy = spyOnDungeonArrays(nextExplore.dungeon);
    current = {
      ...nextExplore,
      party: sharedParty,
      relics: baseExplore.relics,
      codex: baseExplore.codex,
      dungeon: nextDungeonSpy.spied,
    };
    const vm1 = source.getSnapshot();
    expect(vm1.party).toBe(vm0.party);
    expect(vm1.relics).toBe(vm0.relics);
    expect(vm1.relicSynergies).toBe(vm0.relicSynergies);
    expect(vm1.codex).toBe(vm0.codex);
    // Exactly 1 read per party member (matchExplorePartySnap only; 0 redundant reads in computeUncoveredPartyCodexKey!)
    expect(speciesIdReads).toBe(spiedMembers.length);
    // formatLatestWhisper does NOT re-read sanctuaries/vaults/altars/eliteTrials when no pending prompt is active
    // (only the single Array.isArray + value ternary in projectDungeon = 2 reads, vs 6 in HEAD!)
    expect(nextDungeonSpy.counts.sanctuaries).toBeLessThanOrEqual(2);
    expect(nextDungeonSpy.counts.vaults).toBeLessThanOrEqual(2);
    expect(nextDungeonSpy.counts.altars).toBeLessThanOrEqual(2);
    expect(nextDungeonSpy.counts.eliteTrials).toBeLessThanOrEqual(2);
    expect(vm1).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 4. Battle phase: formatLatestWhisper skips dungeon POI reads completely (0 reads on cached dungeon!)
    const battleTrace = collectBattleTrace(3, 20261223);
    expect(battleTrace.length).toBeGreaterThanOrEqual(2);
    const battle0 = battleTrace[0]!;
    const battle1 = battleTrace[1]!;
    const battleDungeonSpy = spyOnDungeonArrays(battle0.dungeon);
    let battleCur: RunState = { ...battle0, dungeon: battleDungeonSpy.spied };
    const battleSource = createLiveViewModelSource(() => battleCur, { content: CONTENT_PACK });

    const bvm0 = battleSource.getSnapshot();
    expect(bvm0).toEqual(projectRunStateToViewModel(battle0, { content: CONTENT_PACK }));

    // Advance battle turn keeping the same dungeon ref: cachedDungeonView hits AND formatLatestWhisper reads 0 dungeon POI arrays!
    battleDungeonSpy.reset();
    battleCur = {
      ...battle1,
      dungeon: battleDungeonSpy.spied,
      floor: battle0.floor,
      maxFloors: battle0.maxFloors,
      floorHostility: battle0.floorHostility,
      floorThemeMode: battle0.floorThemeMode,
      floorTheme: battle0.floorTheme,
      stats: battle0.stats,
      relics: battle0.relics,
      codex: battle0.codex,
    };
    const bvm1 = battleSource.getSnapshot();
    expect(bvm1.dungeon).toBe(bvm0.dungeon);
    expect(bvm1.relics).toBe(bvm0.relics);
    expect(bvm1.relicSynergies).toBe(bvm0.relicSynergies);
    expect(bvm1.codex).toBe(bvm0.codex);
    expect(battleDungeonSpy.counts.sanctuaries).toBe(0);
    expect(battleDungeonSpy.counts.vaults).toBe(0);
    expect(battleDungeonSpy.counts.altars).toBe(0);
    expect(battleDungeonSpy.counts.eliteTrials).toBe(0);
    expect(bvm1).toEqual(projectRunStateToViewModel(battleCur, { content: CONTENT_PACK }));
  });

  it('maintains 100% deep semantic equality across explore, battle, boss, shrine, relics, codex, settlement, floorTheme, secretRooms, and NaN/null edge cases', () => {
    const base = makeFullModeRun(20261224, 6);
    let current: RunState = base;
    let selectedTargetIndex: number | undefined = undefined;
    let audioMuted = false;
    let metaProgress: SettlementUnlockGoalMeta | null = null;

    const source = createLiveViewModelSource(() => current, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTargetIndex,
      getAudioMuted: () => audioMuted,
      getMetaProgress: () => metaProgress,
    });

    const assertParity = (state: RunState): ReturnType<typeof source.getSnapshot> => {
      current = state;
      const live = source.getSnapshot();
      const baseline = projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex,
        audioMuted,
        meta: metaProgress,
      });
      expect(live).toEqual(baseline);
      return live;
    };

    // 1. Explore + all 5 floorTheme variants
    const floorThemeVariants: readonly FloorThemeRuntimeState[] = [
      { ruleId: 'standard_lantern', turn: 0 },
      { ruleId: 'stele_mist', turn: 3 },
      {
        ruleId: 'patrol_lantern',
        turn: 5,
        patrolLanterns: [
          { id: 'lantern_a', route: [{ x: 2, y: 2 }, { x: 3, y: 2 }], routeIndex: 0, lightRadius: 3 },
          { id: 'lantern_b', route: [{ x: 4, y: 4 }], routeIndex: 0, lightRadius: 3 },
        ],
      },
      {
        ruleId: 'corrode_tide',
        turn: 2,
        corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: [] },
      },
      {
        ruleId: 'corrode_tide',
        turn: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: [] },
      },
      {
        ruleId: 'corrode_tide',
        turn: 4,
        corrodeTide: { period: 4, turn: 3, phase: 'surge', floodedMask: [] },
      },
      { ruleId: 'bell_echo', turn: 7 },
    ];
    for (const theme of floorThemeVariants) {
      const vm = assertParity({ ...base, floorThemeMode: true, floorTheme: theme });
      expect(vm.dungeon.floorTheme?.ruleId).toBe(theme.ruleId);
    }

    // 2. Shrine offer + Battle reward offer + Sanctuary / Vault / Altar / EliteTrial prompts
    const offerRelicIds = CONTENT_PACK.relics.slice(6, 9).map((r) => r.id);
    const vmShrine = assertParity({
      ...base,
      pendingShrineOffer: { shrineId: 'shrine_hotpath_1', relicIds: offerRelicIds },
    });
    expect(vmShrine.shrineOffer?.options.length).toBeGreaterThan(0);

    const vmEliteReward = assertParity({
      ...base,
      pendingShrineOffer: null,
      pendingBattleReward: { encounterId: 'enc_elite_hp', source: 'elite', relicIds: offerRelicIds },
    });
    expect(vmEliteReward.shrineOffer?.source).toBe('elite');

    if (base.dungeon.sanctuaries?.[0]) {
      assertParity({ ...base, pendingSanctuaryId: base.dungeon.sanctuaries[0].id });
    }
    if (base.dungeon.vaults?.[0]) {
      assertParity({ ...base, pendingVaultId: base.dungeon.vaults[0].id });
    }
    if (base.dungeon.altars?.[0]) {
      assertParity({ ...base, pendingAltarId: base.dungeon.altars[0].id });
    }
    if (base.dungeon.eliteTrials?.[0]) {
      assertParity({ ...base, pendingEliteTrialId: base.dungeon.eliteTrials[0].id });
    }

    // 3. Secret rooms: unrevealed cracked wall -> revealed unclaimed -> claimed
    if (base.dungeon.secretRooms && base.dungeon.secretRooms.length > 0) {
      const sr = base.dungeon.secretRooms[0]!;
      const expWithCrack = base.dungeon.explored.slice();
      expWithCrack[sr.crackedWallPos.y * base.dungeon.width + sr.crackedWallPos.x] = true;
      expWithCrack[sr.pos.y * base.dungeon.width + sr.pos.x] = true;
      assertParity({
        ...base,
        dungeon: {
          ...base.dungeon,
          explored: expWithCrack,
          secretRooms: [{ ...sr, revealed: false, claimed: false }, ...base.dungeon.secretRooms.slice(1)],
        },
      });
      assertParity({
        ...base,
        dungeon: {
          ...base.dungeon,
          explored: expWithCrack,
          secretRooms: [{ ...sr, revealed: true, claimed: false }, ...base.dungeon.secretRooms.slice(1)],
        },
      });
      assertParity({
        ...base,
        dungeon: {
          ...base.dungeon,
          explored: expWithCrack,
          secretRooms: [{ ...sr, revealed: true, claimed: true }, ...base.dungeon.secretRooms.slice(1)],
        },
      });
    }

    // 4. Relics & synergies: empty, tier 1, tier 2, synergy mode toggled off/on
    const emberRelics: RelicInstance[] = CONTENT_PACK.relics
      .filter((r) => r.synergyTags.includes('ember'))
      .slice(0, 3)
      .map((r) => ({ id: r.id, active: true, charges: 1, maxCharges: 3, triggeredCount: 0 }));
    assertParity({ ...base, relics: [], relicSynergyMode: true });
    assertParity({ ...base, relics: emberRelics.slice(0, 2), relicSynergyMode: true });
    const vmTier2 = assertParity({ ...base, relics: emberRelics, relicSynergyMode: true });
    expect(vmTier2.relicSynergies?.some((b) => b.tag === 'ember' && b.tier === 2)).toBe(true);
    const vmSynOff = assertParity({ ...base, relics: emberRelics, relicSynergyMode: false });
    expect(vmSynOff.relicSynergies).toBeUndefined();

    // 5. Codex updates (newly seen + pacted + discovered affix)
    const unseenSpecies = CONTENT_PACK.species.find(
      (s) => !Object.prototype.hasOwnProperty.call(base.codex.entries, s.id),
    )!;
    assertParity({
      ...base,
      codex: {
        ...base.codex,
        pactedSpeciesCount: base.codex.pactedSpeciesCount + 1,
        entries: {
          ...base.codex.entries,
          [unseenSpecies.id]: {
            speciesId: unseenSpecies.id,
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [CONTENT_PACK.affixes[0]!.id],
          },
        },
      },
    });

    // 6. Battle + real Floor 3 Boss battle + complex Boss compound whisper events + Settlement (gameover & victory)
    const bossBattle = enterRealFloor3BossBattle(3309);
    selectedTargetIndex = 0;
    const vmBoss0 = assertParity(bossBattle);
    expect(vmBoss0.battle?.bossStage).toBeDefined();

    // Boss compound whisper event: phase change + summon + element shift + charge started + interrupt
    const bossArch = bossBattle.battle!.bossState!.archetypeId;
    const bossCompoundEvents: readonly SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid: bossBattle.battle!.bossState!.bossUid,
        phase: 1,
        ultimateId: 'boss_ult',
        reason: 'shield_break',
        selfDamage: 12,
        weaknessApplied: 2,
        vulnerableApplied: 1,
      },
      {
        type: 'boss_phase_changed',
        bossUid: bossBattle.battle!.bossState!.bossUid,
        archetypeId: bossArch,
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 18,
        spdDelta: 2,
      },
      {
        type: 'boss_summoned',
        bossUid: bossBattle.battle!.bossState!.bossUid,
        summonedUid: 'summon_1',
        speciesId: CONTENT_PACK.species[0]!.id,
        row: 'back',
        scaleBp: 8000,
      },
      {
        type: 'boss_element_shifted',
        bossUid: bossBattle.battle!.bossState!.bossUid,
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_charge_started',
        bossUid: bossBattle.battle!.bossState!.bossUid,
        ultimateId: 'boss_ult_p2',
        element: 'water',
        remainingTurns: 2,
        shieldGained: 10,
        interruptKinds: ['shield_break'],
      },
    ];
    const vmBossCompound = assertParity({
      ...bossBattle,
      tick: bossBattle.tick + 1,
      lastEvents: bossCompoundEvents,
    });
    expect(vmBossCompound.latestEventLine).toContain('二阶段');

    // Boss terminal event overrides compound phase whisper cleanly
    assertParity({
      ...bossBattle,
      tick: bossBattle.tick + 2,
      lastEvents: [
        ...bossCompoundEvents,
        {
          type: 'boss_defeated',
          bossUid: bossBattle.battle!.bossState!.bossUid,
          archetypeId: bossArch,
          floor: bossBattle.floor,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 15,
          relicRewardGranted: true,
        },
      ],
    });

    // Settlement: gameover & victory with MetaProgress unlock goal + lastBattleEnemies preserved
    metaProgress = {
      runsCompleted: 1,
      bestFloor: 3,
      unlockedRuleIds: [],
      codex: base.codex,
    };
    const gameoverState: RunState = {
      ...bossBattle,
      phase: 'gameover',
      battle: null,
      stats: {
        ...bossBattle.stats,
        deathFloor: bossBattle.floor,
        deathCause: 'battle_defeat',
      },
    };
    current = gameoverState;
    const vmGameover = source.getSnapshot();
    expect(vmGameover).toEqual(
      projectRunStateToViewModel(gameoverState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
        audioMuted,
        meta: metaProgress,
        lastBattleEnemies: bossBattle.battle!.enemies,
      }),
    );
    expect(vmGameover.settlement).not.toBeNull();

    const victoryState: RunState = {
      ...bossBattle,
      phase: 'victory',
      battle: null,
    };
    current = victoryState;
    const vmVictory = source.getSnapshot();
    expect(vmVictory).toEqual(
      projectRunStateToViewModel(victoryState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
        audioMuted,
        meta: metaProgress,
        lastBattleEnemies: bossBattle.battle!.enemies,
      }),
    );
    expect(vmVictory.settlement?.outcome).toBe('victory');

    // 7. NaN / null / malformed edge cases: zero throws, exact parity, and NaN dungeon scalar cache stability!
    const nanStateA: RunState = {
      ...base,
      floor: Number.NaN,
      maxFloors: Number.NaN,
      floorHostility: Number.NaN,
      stats: { ...base.stats, stepsTaken: Number.NaN },
      tick: 500,
    };
    const vmNanA = assertParity(nanStateA);
    // New RunState wrapper with identical NaN dungeon scalars and same dungeon ref MUST reuse cachedDungeonView!
    const nanStateB: RunState = {
      ...nanStateA,
      tick: 501,
    };
    const vmNanB = assertParity(nanStateB);
    expect(vmNanB.dungeon).toBe(vmNanA.dungeon);

    // Null / malformed slices must never throw and must match uncached projection
    selectedTargetIndex = Number.NaN;
    const malformedStates: readonly RunState[] = [
      { ...base, dungeon: null as unknown as DungeonFloor, tick: 601 },
      { ...base, dungeon: { ...base.dungeon, width: 0, height: 0, tiles: [] }, tick: 602 },
      { ...base, dungeon: { ...base.dungeon, width: Number.NaN, height: 5 }, tick: 603 },
      { ...base, relics: null as unknown as RunState['relics'], tick: 604 },
      { ...base, codex: null as unknown as RunState['codex'], tick: 605 },
      { ...base, floorTheme: null as unknown as FloorThemeRuntimeState, tick: 606 },
    ];
    for (const ms of malformedStates) {
      assertParity(ms);
    }
  });

  it('strictly invalidates cached slices whenever ANY nested field mutates (HP, charge, statuses, relic charges, fog, corrodeTide, patrolLanterns, boss charge, events, codex, settings)', () => {
    const base = makeFullModeRun(20261225, 4);

    // Mutable deep clones so we can test BOTH immutable updates and in-place nested mutations!
    const mutableMembers = base.party.members.map((m) => ({
      ...m,
      statuses: m.statuses.map((s) => ({ ...s })),
      affixes: [...m.affixes],
      skillIds: [...m.skillIds],
    }));
    const mutableRelics = base.relics.map((r) => ({ ...r }));
    const mutableTide: { period: number; turn: number; phase: 'calm' | 'warning' | 'surge'; floodedMask: boolean[] } = {
      period: 4,
      turn: 0,
      phase: 'calm',
      floodedMask: [],
    };
    const mutableLanterns = [
      { id: 'patrol_1', route: [{ x: 2, y: 2 }, { x: 3, y: 2 }], routeIndex: 0, lightRadius: 3 },
    ];
    const mutableFloorTheme: {
      ruleId: FloorThemeRuntimeState['ruleId'];
      turn: number;
      corrodeTide?: typeof mutableTide;
      patrolLanterns?: typeof mutableLanterns;
    } = {
      ruleId: 'corrode_tide',
      turn: 1,
      corrodeTide: mutableTide,
      patrolLanterns: mutableLanterns,
    };

    let current: RunState = {
      ...base,
      party: { ...base.party, members: mutableMembers },
      relics: mutableRelics,
      floorThemeMode: true,
      floorTheme: mutableFloorTheme,
    };
    let audioMuted = false;
    let selectedTargetIndex: number | undefined = undefined;
    let metaProgress: SettlementUnlockGoalMeta | null = null;
    const adapterOpts: {
      content?: ContentPack;
      getAudioMuted: () => boolean;
      getSelectedTargetIndex: () => number | undefined;
      getMetaProgress: () => SettlementUnlockGoalMeta | null;
    } = {
      content: CONTENT_PACK,
      getAudioMuted: () => audioMuted,
      getSelectedTargetIndex: () => selectedTargetIndex,
      getMetaProgress: () => metaProgress,
    };
    const source = createLiveViewModelSource(() => current, adapterOpts);

    const expectFreshParity = (bumpTick = true): ReturnType<typeof source.getSnapshot> => {
      if (bumpTick) {
        current = { ...current, tick: current.tick + 1 };
      }
      const live = source.getSnapshot();
      const fresh = projectRunStateToViewModel(current, {
        content: adapterOpts.content,
        audioMuted,
        selectedTargetIndex,
        meta: metaProgress,
      });
      expect(live).toEqual(fresh);
      return live;
    };

    const vmInit = expectFreshParity(false);

    // 1. HP mutation (in-place on party member)
    mutableMembers[0]!.hp = Math.max(1, mutableMembers[0]!.hp - 12);
    const vmHp = expectFreshParity();
    expect(vmHp.party).not.toBe(vmInit.party);
    expect(vmHp.party[0]?.hp).toBe(mutableMembers[0]!.hp);

    // 2. Energy / Charge mutation (in-place on party member)
    mutableMembers[0]!.charge += 2;
    const vmCharge = expectFreshParity();
    expect(vmCharge.party).not.toBe(vmHp.party);
    expect(vmCharge.party[0]?.charge).toBe(mutableMembers[0]!.charge);

    mutableMembers[0]!.maxCharge += 1;
    const vmMaxCharge = expectFreshParity();
    expect(vmMaxCharge.party[0]?.maxCharge).toBe(mutableMembers[0]!.maxCharge);

    // 3. Statuses mutation (push, stacks in-place, duration in-place, clear)
    mutableMembers[0]!.statuses.push({ id: 'corrode', stacks: 2, duration: 3 });
    const vmStPush = expectFreshParity();
    expect(vmStPush.party[0]?.statuses?.length).toBeGreaterThan(0);

    mutableMembers[0]!.statuses[0]!.stacks = 4;
    const vmStStacks = expectFreshParity();
    expect(vmStStacks.party[0]?.statuses?.[0]?.stacks).toBe(4);

    mutableMembers[0]!.statuses[0]!.duration = 1;
    const vmStDur = expectFreshParity();
    expect(vmStDur.party[0]?.statuses?.[0]?.duration).toBe(1);

    mutableMembers[0]!.statuses.length = 0;
    const vmStClear = expectFreshParity();
    expect(vmStClear.party[0]?.statuses).toBeUndefined();

    // 4. Relic charges / maxCharges / active / push mutation (in-place in explore)
    mutableRelics[0]!.charges = 7;
    const vmRelicCharges = expectFreshParity();
    expect(vmRelicCharges.relics).not.toBe(vmInit.relics);
    expect(vmRelicCharges.relics[0]?.charges).toBe(7);

    mutableRelics[0]!.active = false;
    const vmRelicInactive = expectFreshParity();
    expect(vmRelicInactive.relics[0]?.active).toBe(false);

    mutableRelics[0]!.maxCharges = 5;
    expectFreshParity();

    mutableRelics.push({
      id: CONTENT_PACK.relics[9]!.id,
      active: true,
      charges: 1,
      maxCharges: 2,
      triggeredCount: 0,
    });
    const vmRelicPushed = expectFreshParity();
    expect(vmRelicPushed.relics.length).toBe(mutableRelics.length);

    // 5. Dungeon fog / tiles / encounter chasing / secretRoom mutation
    const mutVisible = [...current.dungeon.visible];
    const mutExplored = [...current.dungeon.explored];
    const hiddenIdx = mutExplored.findIndex((e, idx) => !e && current.dungeon.tiles[idx] !== 'wall');
    const flipIdx = hiddenIdx >= 0 ? hiddenIdx : 0;
    mutVisible[flipIdx] = true;
    mutExplored[flipIdx] = true;
    current = {
      ...current,
      dungeon: {
        ...current.dungeon,
        visible: mutVisible,
        explored: mutExplored,
      },
    };
    const vmFog = expectFreshParity();
    expect(vmFog.dungeon.cells[flipIdx]?.fog).toBe('visible');

    // Encounter chasing flag flip on visible tile
    const enc0 = current.dungeon.encounters.find((e) => !e.resolved);
    if (enc0) {
      const visForEnc = [...current.dungeon.visible];
      const encIdx = enc0.pos.y * current.dungeon.width + enc0.pos.x;
      visForEnc[encIdx] = true;
      current = {
        ...current,
        dungeon: {
          ...current.dungeon,
          visible: visForEnc,
          encounters: current.dungeon.encounters.map((e) =>
            e.id === enc0.id ? { ...e, aiState: 'chasing' } : e,
          ),
        },
      };
      const vmChasing = expectFreshParity();
      expect(vmChasing.dungeon.cells[encIdx]?.chasing).toBe(true);
      expect(vmChasing.dungeon.chasingCount).toBeGreaterThanOrEqual(1);
    }

    // 6. corrodeTide mutation (IN-PLACE on the SAME floorTheme ref + preserves dungeon.cells ref!)
    const prevCellsRef = source.getSnapshot().dungeon.cells;
    mutableTide.phase = 'warning';
    const vmTideWarn = expectFreshParity();
    expect(vmTideWarn.dungeon.floorTheme?.tidePhase).toBe('warning');
    expect(vmTideWarn.dungeon.cells).toBe(prevCellsRef);

    mutableTide.phase = 'surge';
    mutableFloorTheme.turn = 4;
    const vmTideSurge = expectFreshParity();
    expect(vmTideSurge.dungeon.floorTheme?.tidePhase).toBe('surge');
    expect(vmTideSurge.dungeon.floorTheme?.turn).toBe(4);
    expect(vmTideSurge.dungeon.cells).toBe(prevCellsRef);

    // 7. patrolLanterns mutation (IN-PLACE on the SAME floorTheme ref!)
    mutableFloorTheme.ruleId = 'patrol_lantern';
    const vmPatrol1 = expectFreshParity();
    expect(vmPatrol1.dungeon.floorTheme?.chipLabel).toBe('巡灯×1');

    mutableLanterns.push({
      id: 'patrol_2',
      route: [{ x: 5, y: 5 }],
      routeIndex: 0,
      lightRadius: 3,
    });
    const vmPatrol2 = expectFreshParity();
    expect(vmPatrol2.dungeon.floorTheme?.chipLabel).toBe('巡灯×2');

    // 8. Boss charge, battle logs/events, and in-place battle relic mutation invalidating switch sim cache!
    const bossStateBase = enterRealFloor3BossBattle(3311);
    const battleRelicsMut = bossStateBase.relics.map((r) => ({ ...r }));
    const battleIntentSpy = attachEnemyIntentsSpy(bossStateBase.battle!);
    current = {
      ...bossStateBase,
      relics: battleRelicsMut,
      battle: battleIntentSpy.spiedBattle,
    };
    selectedTargetIndex = 0;
    const vmBossBase = expectFreshParity(false);
    expect(vmBossBase.battle?.bossStage).toBeDefined();

    // Mutate boss charge fields (remainingTurns, pierceShield, targetRow)
    const bs = bossStateBase.battle!.bossState!;
    current = {
      ...current,
      battle: {
        ...bossStateBase.battle!,
        bossState: {
          ...bs,
          phase: 2,
          charge: {
            ultimateId: 'boss_cataclysm',
            element: 'metal',
            remainingTurns: 1,
            totalTurns: 2,
            basePower: 180,
            pierceShield: true,
            targetRow: 'back',
            interruptKinds: ['shield_break', 'min_weakness'],
            interruptMinWeakness: 2,
            backlashDamageBp: 1500,
            backlashWeakness: 2,
            backlashVulnerable: 1,
          },
        },
      },
    };
    const vmBossCharge = expectFreshParity();
    expect(vmBossCharge.battle?.bossStage?.phase).toBe(2);
    expect(vmBossCharge.battle?.bossStage?.charge?.remainingTurns).toBe(1);
    expect(vmBossCharge.battle?.bossStage?.charge?.pierceShield).toBe(true);

    // Mutate battle logs / lastEvents
    current = {
      ...current,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: bs.bossUid,
          ultimateId: 'boss_cataclysm',
          element: 'metal',
          remainingTurns: 1,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
      ],
    };
    const vmBossEvent = expectFreshParity();
    expect(vmBossEvent.latestEventLine).not.toBe(vmBossCharge.latestEventLine);
    expect(vmBossEvent.latestEventLine).not.toBeNull();

    // In-place relic mutation during battle MUST invalidate cachedSwitchSimByBenchUnit too!
    const switchBenchSpy = attachEnemyIntentsSpy(bossStateBase.battle!);
    current = {
      ...bossStateBase,
      relics: battleRelicsMut,
      battle: switchBenchSpy.spiedBattle,
    };
    expectFreshParity(false); // warms cachedSwitchSimByBenchUnit
    switchBenchSpy.reset();
    battleRelicsMut[0]!.active = !battleRelicsMut[0]!.active;
    expectFreshParity(); // same battle & relics array ref, mutated relic in place!
    // Must re-run switch incoming simulation (not just 1 projectBattle read)!
    expect(switchBenchSpy.getReadCount()).toBeGreaterThan(1);

    // 9. Codex mutation (new entry + globalBonusBp + pactedSpeciesCount)
    const extraSp = CONTENT_PACK.species.find(
      (s) => !Object.prototype.hasOwnProperty.call(current.codex.entries, s.id),
    )!;
    const prevCodexVm = source.getSnapshot().codex;
    current = {
      ...current,
      codex: {
        ...current.codex,
        pactedSpeciesCount: current.codex.pactedSpeciesCount + 1,
        globalBonusBp: current.codex.globalBonusBp + 50,
        entries: {
          ...current.codex.entries,
          [extraSp.id]: {
            speciesId: extraSp.id,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
    };
    const vmCodexChanged = expectFreshParity();
    expect(vmCodexChanged.codex).not.toBe(prevCodexVm);
    expect(vmCodexChanged.codex.boundSpeciesCount).toBe(prevCodexVm.boundSpeciesCount + 1);

    // 10. Settings mutations: audioMuted shallow-clone reuse, selectedTargetIndex cycling, meta update, content swap
    const vmBeforeMute = source.getSnapshot();
    audioMuted = true;
    const vmMuted = expectFreshParity(false);
    expect(vmMuted.audioMuted).toBe(true);
    expect(vmMuted.dungeon).toBe(vmBeforeMute.dungeon);
    expect(vmMuted.party).toBe(vmBeforeMute.party);
    expect(vmMuted.codex).toBe(vmBeforeMute.codex);
    expect(vmMuted.battle).toBe(vmBeforeMute.battle);

    selectedTargetIndex = 1;
    expectFreshParity(false);

    // Settlement meta update invalidates terminal snapshot
    current = { ...current, phase: 'gameover', battle: null };
    metaProgress = {
      runsCompleted: 0,
      bestFloor: 1,
      unlockedRuleIds: [],
      codex: current.codex,
    };
    const vmMeta0 = source.getSnapshot();
    metaProgress = {
      runsCompleted: 5,
      bestFloor: 5,
      unlockedRuleIds: CONTENT_PACK.unlockRules?.map((r) => r.id) ?? [],
      codex: current.codex,
    };
    const vmMeta1 = source.getSnapshot();
    expect(vmMeta1).not.toBe(vmMeta0);

    // ContentPack swap invalidates everything cleanly
    const subsetPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.slice(0, 8),
    };
    adapterOpts.content = subsetPack;
    const vmSwapped = source.getSnapshot();
    expect(vmSwapped.codex.entries.length).toBeLessThan(vmMeta1.codex.entries.length);
  });

  it('delivers measurable warm-path speedup vs uncached projection and O(1) warm unchanged getSnapshot()', () => {
    const exploreTrace = collectExploreTrace(180, 20261230);
    const battleTrace = collectBattleTrace(80, 20261231);
    expect(exploreTrace.length).toBe(180);
    expect(battleTrace.length).toBe(80);

    // Full V8 JIT warmup on both cached and uncached paths before measuring
    {
      let cur = exploreTrace[0]!;
      const src = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
      for (let i = 0; i < exploreTrace.length; i += 1) {
        cur = exploreTrace[i]!;
        src.getSnapshot();
        projectRunStateToViewModel(cur, { content: CONTENT_PACK });
      }
      for (let i = 0; i < battleTrace.length; i += 1) {
        cur = battleTrace[i]!;
        src.getSnapshot();
        projectRunStateToViewModel(cur, { content: CONTENT_PACK });
      }
    }

    // Measure O(1) unchanged warm RunState getSnapshot()
    const staticState = exploreTrace[0]!;
    const staticSource = createLiveViewModelSource(() => staticState, { content: CONTENT_PACK });
    const warmVm = staticSource.getSnapshot();
    const WARM_ITERS = 10_000;
    const tWarm0 = performance.now();
    for (let i = 0; i < WARM_ITERS; i += 1) {
      if (staticSource.getSnapshot() !== warmVm) {
        throw new Error('Expected exact cached UiViewModel reference');
      }
    }
    const warmUsPerCall = ((performance.now() - tWarm0) * 1000) / WARM_ITERS;
    expect(warmUsPerCall).toBeLessThan(5);

    // Warm up JIT for both live and direct paths before interleaved timing so cold-compile & OS preemption don't skew one side
    {
      let warmCur = exploreTrace[0]!;
      const warmSrc = createLiveViewModelSource(() => warmCur, { content: CONTENT_PACK });
      for (let i = 0; i < exploreTrace.length; i += 1) {
        warmCur = exploreTrace[i]!;
        warmSrc.getSnapshot();
        projectRunStateToViewModel(warmCur, { content: CONTENT_PACK });
      }
    }

    // Measure live cached projection vs uncached projection across 3 interleaved rounds (median ratio resists OS scheduling spikes)
    const exploreRatios: number[] = [];
    for (let trial = 0; trial < 3; trial += 1) {
      let sinkLiveExplore = 0;
      const tLiveExp0 = performance.now();
      {
        let cur = exploreTrace[0]!;
        const src = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
        for (let r = 0; r < 2; r += 1) {
          for (let i = 0; i < exploreTrace.length; i += 1) {
            cur = exploreTrace[i]!;
            const vm = src.getSnapshot();
            sinkLiveExplore += vm.dungeon.cells.length + vm.party.length + (vm.dungeon.exploredPct ?? 0);
          }
        }
      }
      const liveExploreMs = performance.now() - tLiveExp0;

      let sinkDirectExplore = 0;
      const tDirectExp0 = performance.now();
      for (let r = 0; r < 2; r += 1) {
        for (let i = 0; i < exploreTrace.length; i += 1) {
          const vm = projectRunStateToViewModel(exploreTrace[i]!, { content: CONTENT_PACK });
          sinkDirectExplore += vm.dungeon.cells.length + vm.party.length + (vm.dungeon.exploredPct ?? 0);
        }
      }
      const directExploreMs = performance.now() - tDirectExp0;

      expect(sinkLiveExplore).toBe(sinkDirectExplore);
      exploreRatios.push(liveExploreMs / Math.max(0.001, directExploreMs));
    }
    exploreRatios.sort((a, b) => a - b);
    // Warm cached explore projection must be at least 2x faster than uncached projection (median ratio < 0.5, typically ~0.18)
    expect(exploreRatios[1]!).toBeLessThan(0.5);

    // Verify battle trace parity & bounded latency under cached source
    let sinkLiveBattle = 0;
    let sinkDirectBattle = 0;
    let battleCur = battleTrace[0]!;
    const battleSrc = createLiveViewModelSource(() => battleCur, { content: CONTENT_PACK });
    for (let i = 0; i < battleTrace.length; i += 1) {
      battleCur = battleTrace[i]!;
      const vmLive = battleSrc.getSnapshot();
      const vmDirect = projectRunStateToViewModel(battleCur, { content: CONTENT_PACK });
      sinkLiveBattle += vmLive.party.length + (vmLive.battle?.foes.length ?? 0);
      sinkDirectBattle += vmDirect.party.length + (vmDirect.battle?.foes.length ?? 0);
    }
    expect(sinkLiveBattle).toBe(sinkDirectBattle);
  });

  it('[Audit-N1 & N2] preserves canonical computeFloorTelemetry on !validDims and avoids cellCache.codes corruption on mid-loop throw', () => {
    // [N1] !validDims (width=0, fractional 12.5, >128) must match canonical computeFloorTelemetry(rawDungeon, modes)
    const base = makeFullModeRun(2025);
    const liveChasing = {
      id: 'enc-n1',
      speciesId: 'echo_eave',
      pos: { x: 0, y: 0 },
      tier: 'common' as const,
      aiState: 'chasing' as const,
      resolved: false,
      enemyParty: [],
      guardRadius: 2,
      aggroRadius: 3,
      stepsSinceSeen: 0,
    };
    const invalidDimsCases = [
      { width: 0, height: 0, tiles: [], explored: [], visible: [] },
      { width: 12.5, height: 10, tiles: base.dungeon.tiles, explored: base.dungeon.explored, visible: base.dungeon.visible },
      { width: 130, height: 10, tiles: base.dungeon.tiles, explored: base.dungeon.explored, visible: base.dungeon.visible },
    ];
    for (const dimOverride of invalidDimsCases) {
      const state: RunState = {
        ...base,
        dungeon: {
          ...base.dungeon,
          ...dimOverride,
          encounters: [liveChasing as unknown as DungeonFloor['encounters'][number]],
        },
      };
      const modes = {
        sanctuaryMode: state.sanctuaryMode === true,
        vaultMode: state.vaultMode === true,
        trapMode: state.trapMode === true,
        altarMode: state.altarMode === true,
      };
      const expectedTelemetry = computeFloorTelemetry(state.dungeon, modes);
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(
        vm.dungeon.floorTelemetry,
        `[N1] width=${dimOverride.width} must match canonical computeFloorTelemetry`,
      ).toEqual(expectedTelemetry);
      expect(vm.dungeon.floorTelemetry?.remainingRoamers).toBe(1);
    }

    // [N2] Mid-loop throw on index 1 must NOT leave cellCache.codes[0] mutated so next clean frame serves stale cell 0
    const tinyDungeonBase: DungeonFloor = {
      ...base.dungeon,
      width: 2,
      height: 1,
      tiles: ['floor', 'floor'],
      explored: [false, false],
      visible: [false, false],
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      traps: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
      rooms: [],
      stairsPos: { x: 1, y: 0 },
      playerPos: { x: 0, y: 0 },
    };
    let curState: RunState = { ...base, dungeon: tinyDungeonBase };
    const liveSrc = createLiveViewModelSource(() => curState, { content: CONTENT_PACK });
    const coldVm = liveSrc.getSnapshot();
    expect(coldVm.dungeon.cells[0]?.fog).toBe('hidden');

    // Frame 2: index 0 transitions hidden -> explored, index 1 throws mid-loop!
    const throwingExplored = new Proxy([true, false], {
      get(target, prop, receiver) {
        if (prop === '1') {
          throw new Error('injected mid-loop explored[1] failure');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    curState = {
      ...base,
      dungeon: {
        ...tinyDungeonBase,
        explored: throwingExplored,
      },
    };
    expect(() => liveSrc.getSnapshot()).toThrow('injected mid-loop explored[1] failure');

    // Frame 3: clean state with explored=[true, false] MUST rebuild cell 0 as 'explored' (NOT stale 'unseen')
    curState = {
      ...base,
      dungeon: {
        ...tinyDungeonBase,
        explored: [true, false],
      },
    };
    const recoveredVm = liveSrc.getSnapshot();
    expect(
      recoveredVm.dungeon.cells[0]?.fog,
      '[N2] cellCache.codes must be copy-on-write and committed atomically after loop success',
    ).toBe('explored');
  });

  it('enforces full static redline compliance across liveAdapter.ts and perf-live-adapter-hotpath.test.ts', () => {
    const ownedFiles = [
      'src/ui/liveAdapter.ts',
      'tests/perf-live-adapter-hotpath.test.ts',
    ] as const;
    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');

    const liveSrc = fs.readFileSync(path.resolve(__dirname, '..', 'src/ui/liveAdapter.ts'), 'utf8');
    expect(
      liveSrc.includes('relicCache.relicsRef'),
      '[L3] liveAdapter.ts must not retain unused write-only relicCache.relicsRef',
    ).toBe(false);

    for (const relPath of ownedFiles) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      expect(anyTypePattern.test(src), `${relPath} must not contain banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath} must not contain ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath} must not contain ${tsExpectToken}`).toBe(false);
      expect(src.includes(mathRandomToken), `${relPath} must not contain ${mathRandomToken}`).toBe(false);
      expect(findForbiddenTerm(src), `${relPath} must not contain forbidden terms`).toBeNull();
    }
  });
});
