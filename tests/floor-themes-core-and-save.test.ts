import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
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
  type CorrodeTidePhase,
  type CorrodeTideTileState,
  type Direction,
  type FloorRuleId,
  type FloorThemeRuntimeState,
  type PatrolLanternNode,
  type Point,
  type RunState,
} from '../src/sim/index';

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

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    state = step(onUnlockedStairs, { type: 'descend' }, content);
  }
  return state;
}

function findWalkableAdjacentStep(
  state: RunState,
  predicate: (x: number, y: number) => boolean,
): { readonly from: Point; readonly to: Point; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 1, dy: 0, dir: 'right' },
    { dx: -1, dy: 0, dir: 'left' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: 0, dy: -1, dir: 'up' },
  ];
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (!predicate(x, y)) continue;
      if (tiles[y * width + x] === 'wall') continue;
      for (const d of dirs) {
        const fx = x - d.dx;
        const fy = y - d.dy;
        if (fx < 0 || fx >= width || fy < 0 || fy >= height) continue;
        if (tiles[fy * width + fx] === 'wall') continue;
        return { from: { x: fx, y: fy }, to: { x, y }, dir: d.dir };
      }
    }
  }
  throw new Error('Failed to find matching walkable adjacent tile pair');
}

function findWallBlockedDirection(state: RunState): Direction {
  const { width, height, tiles, playerPos } = state.dungeon;
  const dirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: -1, dir: 'up' },
    { dx: 1, dy: 0, dir: 'right' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: -1, dy: 0, dir: 'left' },
  ];
  for (const d of dirs) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height || tiles[ny * width + nx] === 'wall') {
      return d.dir;
    }
  }
  throw new Error('Expected at least one blocked wall direction');
}

function movePlayerToTileForTest(
  state: RunState,
  pos: Point,
  options?: { readonly clearEncounters?: boolean },
): RunState {
  const { width, visible, explored } = state.dungeon;
  const nextVisible = [...visible];
  const nextExplored = [...explored];
  nextVisible[pos.y * width + pos.x] = true;
  nextExplored[pos.y * width + pos.x] = true;
  return {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: { x: pos.x, y: pos.y },
      visible: nextVisible,
      explored: nextExplored,
      encounters:
        options?.clearEncounters === false
          ? state.dungeon.encounters
          : state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      stairsUnlocked:
        options?.clearEncounters === false ? state.dungeon.stairsUnlocked : true,
      shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
      ...(state.dungeon.traps !== undefined
        ? { traps: state.dungeon.traps.map((t) => ({ ...t, disarmed: true })) }
        : {}),
    },
  };
}

describe('Five-Floor Dynamic Rules (floorThemeMode) Core Sim, Hub Passthrough & Save Anti-Tamper', () => {
  it('keeps strict runtime exports and 100% zero-drift backward compatibility when floorThemeMode is omitted or false', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Type-level check for re-exported five-floor theme types
    const ruleCheck: FloorRuleId = 'corrode_tide';
    const phaseCheck: CorrodeTidePhase = 'surge';
    const tideCheck: CorrodeTideTileState | null = null;
    const lanternCheck: PatrolLanternNode | null = null;
    const runtimeCheck: FloorThemeRuntimeState | null = null;
    expect(ruleCheck).toBe('corrode_tide');
    expect(phaseCheck).toBe('surge');
    expect(tideCheck).toBeNull();
    expect(lanternCheck).toBeNull();
    expect(runtimeCheck).toBeNull();

    const defaultRun = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const explicitFalseRun = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: false,
    });

    expect('floorThemeMode' in defaultRun).toBe(false);
    expect('floorTheme' in defaultRun).toBe(false);
    expect('floorThemeMode' in explicitFalseRun).toBe(false);
    expect('floorTheme' in explicitFalseRun).toBe(false);
    expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));

    for (let floor = 2; floor <= 5; floor += 1) {
      const fDef = descendToFloor(defaultRun, floor, CONTENT_PACK);
      const fFalse = descendToFloor(explicitFalseRun, floor, CONTENT_PACK);
      expect('floorThemeMode' in fDef).toBe(false);
      expect('floorTheme' in fDef).toBe(false);
      expect(fDef.dungeon.visionRadius).toBe(7);
      expect(stateHash(fDef)).toBe(stateHash(fFalse));
    }

    const restartedDef = step(
      descendToFloor(defaultRun, 3, CONTENT_PACK),
      { type: 'restart', seed: 991122 },
      CONTENT_PACK,
    );
    const restartedFalse = step(
      descendToFloor(explicitFalseRun, 3, CONTENT_PACK),
      { type: 'restart', seed: 991122 },
      CONTENT_PACK,
    );
    expect('floorThemeMode' in restartedDef).toBe(false);
    expect('floorTheme' in restartedDef).toBe(false);
    expect(stateHash(restartedDef)).toBe(stateHash(restartedFalse));

    // Even if a synthetic state carries floorTheme while floorThemeMode is false, step() must NOT advance it or fire corrode_tide_surge
    const enabled4F = descendToFloor(
      createRun(20261201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
      }),
      4,
      CONTENT_PACK,
    );
    const floodedStep = findWalkableAdjacentStep(
      enabled4F,
      (x, y) => enabled4F.floorTheme?.corrodeTide?.floodedMask[y * enabled4F.dungeon.width + x] === true,
    );
    const disabledSynthetic: RunState = deepFreeze({
      ...movePlayerToTileForTest(enabled4F, floodedStep.to),
      floorThemeMode: false,
      floorTheme: {
        ...enabled4F.floorTheme!,
        turn: 2,
        corrodeTide: {
          ...enabled4F.floorTheme!.corrodeTide!,
          turn: 2,
          phase: 'warning',
        },
      },
    });
    const hpBefore = disabledSynthetic.party.members[0]!.hp;
    const afterWait = step(disabledSynthetic, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.floorTheme?.turn).toBe(2);
    expect(afterWait.party.members[0]!.hp).toBe(hpBefore);
    expect(afterWait.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(false);
  });

  it('initializes all 5 floor rules (1F..5F), vision/aggro profiles, boss halls, determinism, JSON hash invariance, and restart persistence', () => {
    const runA = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    const runB = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    const legacyRun = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    expect(runA.floorThemeMode).toBe(true);
    expect(runA.floorTheme?.ruleId).toBe('standard_lantern');
    expect(runA.floorTheme?.turn).toBe(0);
    expect('steleBraziers' in runA.floorTheme!).toBe(false);
    expect('patrolLanterns' in runA.floorTheme!).toBe(false);
    expect('corrodeTide' in runA.floorTheme!).toBe(false);
    expect(Array.isArray(runA.floorTheme?.courtyardHearths)).toBe(true);
    expect(runA.floorTheme!.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(runA.floorTheme!.courtyardHearths!.length).toBeLessThanOrEqual(3);
    for (const hearth of runA.floorTheme!.courtyardHearths!) {
      expect(hearth.state).toBe('dim');
      expect(hearth.turnsRemaining).toBe(0);
      expect(hearth.kindledRadius).toBe(5);
      expect(hearth.emberRadius).toBe(2);
    }
    expect(runA.dungeon.visionRadius).toBe(7);
    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(stateHash(runA)).not.toBe(stateHash(legacyRun));
    expect(stateHash(JSON.parse(JSON.stringify(runA)) as RunState)).toBe(stateHash(runA));

    // 2F: stele_mist (visionRadius = 5 + 1..3 unlit Stele Mist-Braziers)
    const f2A = descendToFloor(runA, 2, CONTENT_PACK);
    const f2B = descendToFloor(runB, 2, CONTENT_PACK);
    expect(f2A.floorThemeMode).toBe(true);
    expect(f2A.floorTheme?.ruleId).toBe('stele_mist');
    expect(f2A.floorTheme?.turn).toBe(0);
    expect('patrolLanterns' in f2A.floorTheme!).toBe(false);
    expect('corrodeTide' in f2A.floorTheme!).toBe(false);
    expect(Array.isArray(f2A.floorTheme?.steleBraziers)).toBe(true);
    expect(f2A.floorTheme!.steleBraziers!.length).toBeGreaterThanOrEqual(1);
    expect(f2A.floorTheme!.steleBraziers!.length).toBeLessThanOrEqual(3);
    for (const brazier of f2A.floorTheme!.steleBraziers!) {
      expect(brazier.state).toBe('unlit');
      expect(brazier.turnsRemaining).toBe(0);
      expect(brazier.lightRadius).toBe(6);
      expect(brazier.alertRadius).toBe(7);
    }
    expect(f2A.dungeon.visionRadius).toBe(5);
    expect(stateHash(f2A)).toBe(stateHash(f2B));
    expect(stateHash(JSON.parse(JSON.stringify(f2A)) as RunState)).toBe(stateHash(f2A));

    // 2F with relic_night_lantern (+1 visionRadiusDelta) -> 5 + 1 = 6, AND claiming a non-vision shrine preserves 2F mist vision!
    const f2WithLantern = descendToFloor(
      createRun(20261201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
        startingRelicIds: ['relic_night_lantern'],
      }),
      2,
      CONTENT_PACK,
    );
    expect(f2WithLantern.dungeon.visionRadius).toBe(6);

    const f2Shrine = f2A.dungeon.shrines.find((s) => !s.claimed);
    expect(f2Shrine).toBeDefined();
    if (f2Shrine !== undefined) {
      const onShrine = deepFreeze({
        ...movePlayerToTileForTest(f2A, f2Shrine.pos),
        dungeon: {
          ...movePlayerToTileForTest(f2A, f2Shrine.pos).dungeon,
          shrines: f2A.dungeon.shrines,
        },
        shrineChoiceMode: true,
        pendingShrineOffer: {
          shrineId: f2Shrine.id,
          relicIds: ['relic_bronze_ruler'], // visionRadiusDelta = 0
        },
      });
      const afterNonVisionRelic = step(
        onShrine,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterNonVisionRelic.dungeon.visionRadius).toBe(5);
    }

    // 3F: patrol_lantern (boss hall + 1..2 patrol lanterns + initial lantern FOV applied)
    const f3A = descendToFloor(f2A, 3, CONTENT_PACK);
    expect(f3A.floorThemeMode).toBe(true);
    expect(f3A.floorTheme?.ruleId).toBe('patrol_lantern');
    expect(f3A.floorTheme?.turn).toBe(0);
    expect('corrodeTide' in f3A.floorTheme!).toBe(false);
    expect(f3A.dungeon.isBossFloor).toBe(true);
    expect(f3A.dungeon.visionRadius).toBe(7);
    const lanterns = f3A.floorTheme?.patrolLanterns;
    expect(Array.isArray(lanterns)).toBe(true);
    expect(lanterns!.length).toBeGreaterThanOrEqual(1);
    expect(lanterns!.length).toBeLessThanOrEqual(2);
    for (const lantern of lanterns!) {
      expect(lantern.lightRadius).toBe(3);
      expect(lantern.route.length).toBeGreaterThanOrEqual(2);
      const pos = lantern.route[lantern.routeIndex]!;
      const idx = pos.y * f3A.dungeon.width + pos.x;
      expect(f3A.dungeon.visible[idx]).toBe(true);
      expect(f3A.dungeon.explored[idx]).toBe(true);
    }
    expect(stateHash(JSON.parse(JSON.stringify(f3A)) as RunState)).toBe(stateHash(f3A));

    // 4F: corrode_tide (period 4, turn 0, phase calm, floodedMask matching width*height)
    const f4A = descendToFloor(f3A, 4, CONTENT_PACK);
    expect(f4A.floorThemeMode).toBe(true);
    expect(f4A.floorTheme?.ruleId).toBe('corrode_tide');
    expect(f4A.floorTheme?.turn).toBe(0);
    expect('patrolLanterns' in f4A.floorTheme!).toBe(false);
    expect(f4A.floorTheme?.corrodeTide).toBeDefined();
    expect(f4A.floorTheme?.corrodeTide?.period).toBe(4);
    expect(f4A.floorTheme?.corrodeTide?.turn).toBe(0);
    expect(f4A.floorTheme?.corrodeTide?.phase).toBe('calm');
    expect(f4A.floorTheme?.corrodeTide?.floodedMask.length).toBe(
      f4A.dungeon.width * f4A.dungeon.height,
    );
    expect(f4A.floorTheme?.corrodeTide?.floodedMask.some((v) => v)).toBe(true);
    expect(stateHash(JSON.parse(JSON.stringify(f4A)) as RunState)).toBe(stateHash(f4A));

    // 5F: bell_echo (boss hall + aggroRadiusDelta = +1 -> 7 normal / 8 boss)
    const f5A = descendToFloor(f4A, 5, CONTENT_PACK);
    expect(f5A.floorThemeMode).toBe(true);
    expect(f5A.floorTheme).toEqual({ ruleId: 'bell_echo', turn: 0 });
    expect('patrolLanterns' in f5A.floorTheme!).toBe(false);
    expect('corrodeTide' in f5A.floorTheme!).toBe(false);
    expect(f5A.dungeon.isBossFloor).toBe(true);
    const bossRoom5F = f5A.dungeon.rooms.find((r) => r.kind === 'stairs');
    expect(bossRoom5F).toBeDefined();
    expect(bossRoom5F!.width).toBeGreaterThanOrEqual(10);
    expect(bossRoom5F!.height).toBeGreaterThanOrEqual(7);
    const bossEnc5F = f5A.dungeon.encounters.find((e) => e.tier === 'boss');
    const nonBossEnc5F = f5A.dungeon.encounters.find((e) => e.tier !== 'boss');
    expect(bossEnc5F?.aggroRadius).toBe(8);
    expect(nonBossEnc5F?.aggroRadius).toBe(7);
    expect(stateHash(JSON.parse(JSON.stringify(f5A)) as RunState)).toBe(stateHash(f5A));

    // Restart preserves floorThemeMode and resets floorTheme cleanly to 1F standard_lantern
    const restarted = step(deepFreeze(f4A), { type: 'restart', seed: 556677 }, CONTENT_PACK);
    expect(restarted.floorThemeMode).toBe(true);
    expect(restarted.floor).toBe(1);
    expect(restarted.floorTheme?.ruleId).toBe('standard_lantern');
    expect(restarted.floorTheme?.turn).toBe(0);
    expect(Array.isArray(restarted.floorTheme?.courtyardHearths)).toBe(true);
    expect(restarted.floorTheme!.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(restarted.floorTheme!.courtyardHearths!.length).toBeLessThanOrEqual(3);
    expect('steleBraziers' in restarted.floorTheme!).toBe(false);
    expect('patrolLanterns' in restarted.floorTheme!).toBe(false);
    expect('corrodeTide' in restarted.floorTheme!).toBe(false);

    // Contentless run also supports floorThemeMode cleanly across 1F..5F
    const contentless = createRun(20261201, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
      floorThemeMode: true,
    });
    expect(contentless.floorTheme?.ruleId).toBe('standard_lantern');
    expect(contentless.floorTheme?.turn).toBe(0);
    expect(Array.isArray(contentless.floorTheme?.courtyardHearths)).toBe(true);
    expect(contentless.floorTheme!.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(contentless.floorTheme!.courtyardHearths!.length).toBeLessThanOrEqual(3);
    const contentlessF3 = descendToFloor(contentless, 3);
    expect(contentlessF3.floorTheme?.ruleId).toBe('patrol_lantern');
    expect((contentlessF3.floorTheme?.patrolLanterns?.length ?? 0)).toBeGreaterThanOrEqual(1);
    const contentlessF4 = descendToFloor(contentlessF3, 4);
    expect(contentlessF4.floorTheme?.ruleId).toBe('corrode_tide');
    expect(contentlessF4.floorTheme?.corrodeTide?.period).toBe(4);

    // Extended 6-floor contentless run clamps Floor 6 to bell_echo and round-trips cleanly through save/load
    const sixFloorRun = createRun(20261205, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 6,
      floorThemeMode: true,
    });
    const f6 = descendToFloor(sixFloorRun, 6);
    expect(f6.floor).toBe(6);
    expect(f6.floorTheme).toEqual({ ruleId: 'bell_echo', turn: 0 });
    const f6Storage = createMemoryStorage();
    expect(saveRunState(f6, f6Storage)).toEqual({ ok: true });
    expect(loadRunSave(f6Storage).status).toBe('ok');
  });

  it('advances 3F patrol lanterns on move and wait, updates dynamic visibility cleanly, and does not advance on blocked/non-step actions', () => {
    const f3 = descendToFloor(
      createRun(20261202, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
      }),
      3,
      CONTENT_PACK,
    );
    const safeF3 = deepFreeze({
      ...f3,
      dungeon: {
        ...f3.dungeon,
        encounters: f3.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        stairsUnlocked: true,
      },
    });
    const lanterns0 = safeF3.floorTheme!.patrolLanterns!;
    expect(lanterns0.length).toBeGreaterThanOrEqual(1);

    // Waiting advances turn and every lantern's routeIndex by +1 (modulo route.length)
    const afterWait1 = step(safeF3, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait1.floorTheme?.turn).toBe(1);
    const lanterns1 = afterWait1.floorTheme!.patrolLanterns!;
    for (let i = 0; i < lanterns0.length; i += 1) {
      expect(lanterns1[i]!.routeIndex).toBe((lanterns0[i]!.routeIndex + 1) % lanterns0[i]!.route.length);
      const pos = lanterns1[i]!.route[lanterns1[i]!.routeIndex]!;
      const idx = pos.y * afterWait1.dungeon.width + pos.x;
      expect(afterWait1.dungeon.visible[idx]).toBe(true);
      expect(afterWait1.dungeon.explored[idx]).toBe(true);
    }

    // Strict visible ⊆ explored invariant across 12 wait turns, plus vacated lantern tiles decay from visible while staying explored
    let cur = afterWait1;
    let sawVacatedLanternDecay = false;
    for (let t = 0; t < 12; t += 1) {
      const prevVisible = cur.dungeon.visible;
      cur = step(deepFreeze(cur), { type: 'wait' }, CONTENT_PACK);
      for (let i = 0; i < cur.dungeon.visible.length; i += 1) {
        if (cur.dungeon.visible[i]) {
          expect(cur.dungeon.explored[i]).toBe(true);
        }
        if (prevVisible[i] && !cur.dungeon.visible[i] && cur.dungeon.explored[i]) {
          sawVacatedLanternDecay = true;
        }
      }
    }
    expect(cur.floorTheme?.turn).toBe(13);
    expect(sawVacatedLanternDecay).toBe(true);

    // Moving 1 walkable tile advances patrol lanterns AND keeps both player FOV and lantern FOV active
    const walkableMove = findWalkableAdjacentStep(cur, () => true);
    const positioned = deepFreeze(movePlayerToTileForTest(cur, walkableMove.from));
    const prevTurn = positioned.floorTheme!.turn;
    const prevIndices = positioned.floorTheme!.patrolLanterns!.map((l) => l.routeIndex);
    const afterMove = step(positioned, { type: 'move', dir: walkableMove.dir }, CONTENT_PACK);
    expect(afterMove.floorTheme?.turn).toBe(prevTurn + 1);
    afterMove.floorTheme!.patrolLanterns!.forEach((l, i) => {
      expect(l.routeIndex).toBe((prevIndices[i]! + 1) % l.route.length);
      const pos = l.route[l.routeIndex]!;
      expect(afterMove.dungeon.visible[pos.y * afterMove.dungeon.width + pos.x]).toBe(true);
    });

    // Blocked wall move, interact (no-op), and switch_active do NOT advance patrol lanterns
    const wallAdj = findWalkableAdjacentStep(afterMove, (x, y) => {
      const { width, height, tiles } = afterMove.dungeon;
      return (
        (y > 0 && tiles[(y - 1) * width + x] === 'wall') ||
        (y + 1 < height && tiles[(y + 1) * width + x] === 'wall') ||
        (x > 0 && tiles[y * width + (x - 1)] === 'wall') ||
        (x + 1 < width && tiles[y * width + (x + 1)] === 'wall')
      );
    });
    const atWall = deepFreeze(movePlayerToTileForTest(afterMove, wallAdj.to));
    const blockedDir = findWallBlockedDirection(atWall);
    const afterBlocked = step(atWall, { type: 'move', dir: blockedDir }, CONTENT_PACK);
    expect(afterBlocked.lastEvents[0]?.type).toBe('move_blocked');
    expect(afterBlocked.floorTheme).toEqual(atWall.floorTheme);

    const afterInteract = step(atWall, { type: 'interact' }, CONTENT_PACK);
    expect(afterInteract.lastEvents[0]?.type).toBe('interacted');
    expect(afterInteract.floorTheme).toEqual(atWall.floorTheme);

    const afterSwitch = step(atWall, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.lastEvents[0]?.type).toBe('active_switched');
    expect(afterSwitch.floorTheme).toEqual(atWall.floorTheme);

    // Picking up a vision-changing relic on 3F preserves patrol lantern visibility
    const shrine3F = f3.dungeon.shrines[0]!;
    const readyForVisionRelic = deepFreeze({
      ...movePlayerToTileForTest(f3, shrine3F.pos),
      dungeon: {
        ...movePlayerToTileForTest(f3, shrine3F.pos).dungeon,
        shrines: f3.dungeon.shrines.map((s) => (s.id === shrine3F.id ? { ...s, claimed: true } : s)),
      },
      shrineChoiceMode: true,
      pendingShrineOffer: {
        shrineId: shrine3F.id,
        relicIds: ['relic_night_lantern'],
      },
    });
    const afterRelic3F = step(
      readyForVisionRelic,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterRelic3F.dungeon.visionRadius).toBe(8);
    for (const lantern of afterRelic3F.floorTheme!.patrolLanterns!) {
      const pos = lantern.route[lantern.routeIndex]!;
      expect(afterRelic3F.dungeon.visible[pos.y * afterRelic3F.dungeon.width + pos.x]).toBe(true);
    }
  });

  it('cycles 4F corrode tide (calm -> warning -> surge -> calm), applies 1-HP non-lethal surge damage with bench fallback, keeps dry tiles safe, and survives same-turn chasing encounter battles', () => {
    const f4 = descendToFloor(
      createRun(20261203, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
      }),
      4,
      CONTENT_PACK,
    );
    const initialMask = f4.floorTheme!.corrodeTide!.floodedMask;
    const width = f4.dungeon.width;

    // 1. Dry tile safety across full 8-turn (2-cycle) progression
    const dryStep = findWalkableAdjacentStep(
      f4,
      (x, y) => initialMask[y * width + x] === false,
    );
    let dryState: RunState = deepFreeze(movePlayerToTileForTest(f4, dryStep.to));
    const expectedPhases: readonly CorrodeTidePhase[] = [
      'calm',    // turn 1
      'warning', // turn 2
      'surge',   // turn 3
      'calm',    // turn 4
      'calm',    // turn 5
      'warning', // turn 6
      'surge',   // turn 7
      'calm',    // turn 8
    ];
    const startHpDry = dryState.party.members[0]!.hp;
    for (let i = 0; i < expectedPhases.length; i += 1) {
      dryState = step(deepFreeze(dryState), { type: 'wait' }, CONTENT_PACK);
      expect(dryState.floorTheme?.turn).toBe(i + 1);
      expect(dryState.floorTheme?.corrodeTide?.turn).toBe(i + 1);
      expect(dryState.floorTheme?.corrodeTide?.phase).toBe(expectedPhases[i]);
      expect(dryState.floorTheme?.corrodeTide?.floodedMask).toEqual(initialMask);
      expect(dryState.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(false);
    }
    expect(dryState.party.members[0]!.hp).toBe(startHpDry);
    expect(dryState.stats.damageTaken).toBe(f4.stats.damageTaken);

    // 2. Stepping onto a flooded tile on surge turn (turn 2 -> 3) deals clampInt(2 + 4, 1, 10) = 6 damage
    const floodedStep = findWalkableAdjacentStep(
      f4,
      (x, y) => initialMask[y * width + x] === true,
    );
    let atWarning: RunState = movePlayerToTileForTest(f4, floodedStep.from);
    // Advance to turn 2 ('warning') cleanly via waits on a dry or non-surge turn
    atWarning = step(deepFreeze(atWarning), { type: 'wait' }, CONTENT_PACK); // turn 1 (calm)
    atWarning = step(deepFreeze(atWarning), { type: 'wait' }, CONTENT_PACK); // turn 2 (warning)
    expect(atWarning.floorTheme?.turn).toBe(2);
    expect(atWarning.floorTheme?.corrodeTide?.phase).toBe('warning');

    // Blocked wall move at turn 2 must NOT trigger surge
    const wallTile = findWalkableAdjacentStep(atWarning, (x, y) => {
      const { height, tiles } = atWarning.dungeon;
      return (
        (y > 0 && tiles[(y - 1) * width + x] === 'wall') ||
        (y + 1 < height && tiles[(y + 1) * width + x] === 'wall') ||
        (x > 0 && tiles[y * width + (x - 1)] === 'wall') ||
        (x + 1 < width && tiles[y * width + (x + 1)] === 'wall')
      );
    });
    const atWallWarning = deepFreeze(movePlayerToTileForTest(atWarning, wallTile.to));
    const afterBlockedWarning = step(
      atWallWarning,
      { type: 'move', dir: findWallBlockedDirection(atWallWarning) },
      CONTENT_PACK,
    );
    expect(afterBlockedWarning.floorTheme?.turn).toBe(2);
    expect(afterBlockedWarning.floorTheme?.corrodeTide?.phase).toBe('warning');

    // Step into flooded tile on turn 3 (surge)
    const hpBeforeSurge = atWarning.party.members[0]!.hp;
    const activeUid = atWarning.party.members[0]!.uid;
    const afterSurgeMove = step(
      deepFreeze(atWarning),
      { type: 'move', dir: floodedStep.dir },
      CONTENT_PACK,
    );
    expect(afterSurgeMove.phase).toBe('explore');
    expect(afterSurgeMove.floorTheme?.turn).toBe(3);
    expect(afterSurgeMove.floorTheme?.corrodeTide?.phase).toBe('surge');
    expect(afterSurgeMove.party.members[0]!.hp).toBe(hpBeforeSurge - 6);
    expect(afterSurgeMove.stats.damageTaken).toBe(atWarning.stats.damageTaken + 6);
    expect(afterSurgeMove.lastEvents).toEqual([
      {
        type: 'moved',
        dir: floodedStep.dir,
        from: floodedStep.from,
        to: floodedStep.to,
        floor: 4,
      },
      {
        type: 'corrode_tide_surge',
        pos: floodedStep.to,
        actorUid: activeUid,
        damage: 6,
        floorTurn: 3,
      },
    ]);

    // 3. Non-lethal 1-HP clamping (hp = 4 -> damage 3 -> hp = 1; hp = 1 -> damage 0 -> hp = 1)
    const lowHpWarning: RunState = deepFreeze({
      ...atWarning,
      party: {
        ...atWarning.party,
        members: atWarning.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 4 } : m)),
      },
    });
    const afterLowHpSurge = step(lowHpWarning, { type: 'move', dir: floodedStep.dir }, CONTENT_PACK);
    expect(afterLowHpSurge.party.members[0]!.hp).toBe(1);
    expect(afterLowHpSurge.stats.damageTaken).toBe(lowHpWarning.stats.damageTaken + 3);
    expect(
      afterLowHpSurge.lastEvents.find((ev) => ev.type === 'corrode_tide_surge'),
    ).toEqual({
      type: 'corrode_tide_surge',
      pos: floodedStep.to,
      actorUid: activeUid,
      damage: 3,
      floorTurn: 3,
    });

    const oneHpWarning: RunState = deepFreeze({
      ...atWarning,
      party: {
        ...atWarning.party,
        members: atWarning.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 1 } : m)),
      },
    });
    const afterOneHpSurge = step(oneHpWarning, { type: 'move', dir: floodedStep.dir }, CONTENT_PACK);
    expect(afterOneHpSurge.party.members[0]!.hp).toBe(1);
    expect(afterOneHpSurge.stats.damageTaken).toBe(oneHpWarning.stats.damageTaken);
    expect(
      afterOneHpSurge.lastEvents.find((ev) => ev.type === 'corrode_tide_surge'),
    ).toEqual({
      type: 'corrode_tide_surge',
      pos: floodedStep.to,
      actorUid: activeUid,
      damage: 0,
      floorTurn: 3,
    });

    // 4. Bench fallback when active member is fainted (hp = 0)
    const benchFallbackWarning: RunState = deepFreeze({
      ...atWarning,
      party: {
        ...atWarning.party,
        members: atWarning.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0 } : { ...m, hp: 20 },
        ),
      },
    });
    const benchUid = benchFallbackWarning.party.members[1]!.uid;
    const afterBenchSurge = step(
      benchFallbackWarning,
      { type: 'move', dir: floodedStep.dir },
      CONTENT_PACK,
    );
    expect(afterBenchSurge.party.members[0]!.hp).toBe(0);
    expect(afterBenchSurge.party.members[1]!.hp).toBe(14);
    expect(
      afterBenchSurge.lastEvents.find((ev) => ev.type === 'corrode_tide_surge'),
    ).toMatchObject({
      actorUid: benchUid,
      damage: 6,
      floorTurn: 3,
    });

    // 5. Waiting on a flooded tile on surge turn ALSO triggers surge (and deep-floor cap = 10)
    const deepWaitWarning: RunState = deepFreeze({
      ...movePlayerToTileForTest(atWarning, floodedStep.to),
      floor: 10,
      maxFloors: 12,
      dungeon: {
        ...movePlayerToTileForTest(atWarning, floodedStep.to).dungeon,
        floorIndex: 10,
      },
      party: {
        ...atWarning.party,
        members: atWarning.party.members.map((m, idx) =>
          idx === 0 ? { ...m, maxHp: 50, hp: 40 } : m,
        ),
      },
    });
    const afterDeepWaitSurge = step(deepWaitWarning, { type: 'wait' }, CONTENT_PACK);
    expect(afterDeepWaitSurge.party.members[0]!.hp).toBe(30); // capped at 10
    expect(
      afterDeepWaitSurge.lastEvents.find((ev) => ev.type === 'corrode_tide_surge'),
    ).toEqual({
      type: 'corrode_tide_surge',
      pos: floodedStep.to,
      actorUid: activeUid,
      damage: 10,
      floorTurn: 3,
    });

    // 6. Same-turn chasing encounter engaging on flooded surge tile -> battle starts cleanly AND save/load round-trips!
    const chasingEnc = f4.dungeon.encounters[0]!;
    const surgeWithChaser: RunState = deepFreeze({
      ...movePlayerToTileForTest(atWarning, floodedStep.to),
      dungeon: {
        ...movePlayerToTileForTest(atWarning, floodedStep.to).dungeon,
        encounters: [
          {
            ...chasingEnc,
            pos: { ...floodedStep.from }, // Manhattan distance 1 from floodedStep.to
            aiState: 'chasing',
            resolved: false,
          },
        ],
      },
    });
    const afterSurgeBattle = step(surgeWithChaser, { type: 'wait' }, CONTENT_PACK);
    expect(afterSurgeBattle.phase).toBe('battle');
    expect(afterSurgeBattle.battle).not.toBeNull();
    expect(afterSurgeBattle.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(true);
    expect(afterSurgeBattle.lastEvents.some((ev) => ev.type === 'encounter_triggered')).toBe(true);
    expect(
      afterSurgeBattle.lastEvents.some(
        (ev) => ev.type === 'phase_changed' && ev.from === 'explore' && ev.to === 'battle',
      ),
    ).toBe(true);

    const storage = createMemoryStorage();
    expect(saveRunState(afterSurgeBattle, storage)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(afterSurgeBattle));
    }
  });

  it('passes floorThemeMode through buildHubRunLoadout ONLY when options.floorThemeMode === true', () => {
    const meta = createDefaultMetaProgress(CONTENT_PACK);

    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK);
    expect('floorThemeMode' in defaultLoadout).toBe(false);

    const falseOpts: HubRunLoadoutOptions = { floorThemeMode: false };
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, falseOpts);
    expect('floorThemeMode' in falseLoadout).toBe(false);

    const enabledLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      maxFloors: 5,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
    });
    expect(enabledLoadout.floorThemeMode).toBe(true);
    expect(enabledLoadout.trapMode).toBe(true);
    expect(enabledLoadout.vaultMode).toBe(true);
    expect(enabledLoadout.sanctuaryMode).toBe(true);
    expect(enabledLoadout.shrineChoiceMode).toBe(true);

    const run = createRun(20261204, enabledLoadout);
    expect(run.floorThemeMode).toBe(true);
    expect(run.floorTheme?.ruleId).toBe('standard_lantern');
    expect(run.floorTheme?.turn).toBe(0);
    expect(Array.isArray(run.floorTheme?.courtyardHearths)).toBe(true);
    expect(run.floorTheme!.courtyardHearths!.length).toBeGreaterThanOrEqual(2);
    expect(run.floorTheme!.courtyardHearths!.length).toBeLessThanOrEqual(3);
  });

  it('round-trips 125+ procedural 5-floor states (floorThemeMode + trapMode + vaultMode + sanctuaryMode + shrineChoiceMode) with 0 false rejections', () => {
    const storage = createMemoryStorage();
    let verifiedCount = 0;

    for (let seed = 20261201; seed < 20261226; seed += 1) {
      let state = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
      });

      for (let floor = 1; floor <= 5; floor += 1) {
        if (floor > 1) {
          state = descendToFloor(state, floor, CONTENT_PACK);
        }

        // Save initial floor entry state
        const writeInit = saveRunState(state, storage);
        expect(writeInit, `seed=${seed} floor=${floor} init write`).toEqual({ ok: true });
        const loadInit = loadRunSave(storage);
        expect(loadInit.status, `seed=${seed} floor=${floor} init load`).toBe('ok');
        if (loadInit.status === 'ok') {
          expect(stateHash(loadInit.data.state)).toBe(stateHash(state));
        }
        verifiedCount += 1;

        // On 3F and 4F, also step 3 wait turns (covering lantern motion & full calm->warning->surge) and verify round-trip
        if (floor === 3 || floor === 4) {
          let stepped = state;
          for (let w = 0; w < 3; w += 1) {
            if (stepped.phase !== 'explore') break;
            stepped = step(deepFreeze(stepped), { type: 'wait' }, CONTENT_PACK);
            const writeStep = saveRunState(stepped, storage);
            expect(writeStep, `seed=${seed} floor=${floor} wait=${w + 1} write`).toEqual({
              ok: true,
            });
            const loadStep = loadRunSave(storage);
            expect(loadStep.status, `seed=${seed} floor=${floor} wait=${w + 1} load`).toBe('ok');
            if (loadStep.status === 'ok') {
              expect(stateHash(loadStep.data.state)).toBe(stateHash(stepped));
            }
            verifiedCount += 1;
          }
        }
      }
    }

    expect(verifiedCount).toBeGreaterThanOrEqual(125);
  });

  it('rejects every forged or tampered floorThemeMode, floorTheme, patrolLanterns, corrodeTide, and corrode_tide_surge save vector', () => {
    const storage = createMemoryStorage();

    const writeTampered = (tamperedState: unknown) => {
      storage.map.clear();
      const computedHash = stateHash(tamperedState as RunState);
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1700000000000,
          stateHash: computedHash,
          state: tamperedState,
        }),
      );
      return loadRunSave(storage);
    };

    const legacyRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const f1 = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    const f2 = descendToFloor(f1, 2, CONTENT_PACK);
    const f3 = descendToFloor(f2, 3, CONTENT_PACK);
    const f4 = descendToFloor(f3, 4, CONTENT_PACK);
    const f5 = descendToFloor(f4, 5, CONTENT_PACK);

    // Build a genuine 4F surge state with corrode_tide_surge in lastEvents
    const width4 = f4.dungeon.width;
    const mask4 = f4.floorTheme!.corrodeTide!.floodedMask;
    const floodedStep4 = findWalkableAdjacentStep(
      f4,
      (x, y) => mask4[y * width4 + x] === true,
    );
    const dryTile4 = findWalkableAdjacentStep(
      f4,
      (x, y) => mask4[y * width4 + x] === false,
    ).to;
    let surge4 = movePlayerToTileForTest(f4, floodedStep4.from);
    surge4 = step(deepFreeze(surge4), { type: 'wait' }, CONTENT_PACK);
    surge4 = step(deepFreeze(surge4), { type: 'wait' }, CONTENT_PACK);
    surge4 = step(deepFreeze(surge4), { type: 'move', dir: floodedStep4.dir }, CONTENT_PACK);
    const validSurgeEvent = surge4.lastEvents.find((ev) => ev.type === 'corrode_tide_surge')!;
    expect(validSurgeEvent).toBeDefined();

    // Sanity check: genuine states all load OK
    for (const genuine of [legacyRun, f1, f2, f3, f4, f5, surge4]) {
      expect(writeTampered(genuine).status).toBe('ok');
    }

    const lantern0 = f3.floorTheme!.patrolLanterns![0]!;
    const wallIdx3 = f3.dungeon.tiles.findIndex((t) => t === 'wall');
    const wallPos3: Point = {
      x: wallIdx3 % f3.dungeon.width,
      y: Math.floor(wallIdx3 / f3.dungeon.width),
    };
    const wallIdx4 = f4.dungeon.tiles.findIndex((t) => t === 'wall');
    const stairsIdx4 = f4.dungeon.stairsPos.y * f4.dungeon.width + f4.dungeon.stairsPos.x;

    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      // floorThemeMode presence / type checks
      {
        label: 'non-boolean floorThemeMode string',
        state: { ...f1, floorThemeMode: 'true' },
      },
      {
        label: 'non-boolean floorThemeMode number',
        state: { ...f1, floorThemeMode: 1 },
      },
      {
        label: 'floorTheme present when floorThemeMode omitted',
        state: { ...legacyRun, floorTheme: { ruleId: 'standard_lantern', turn: 0 } },
      },
      {
        label: 'floorTheme present when floorThemeMode is false',
        state: {
          ...legacyRun,
          floorThemeMode: false,
          floorTheme: { ruleId: 'standard_lantern', turn: 0 },
        },
      },
      {
        label: 'floorTheme missing when floorThemeMode is true',
        state: (() => {
          const { floorTheme: _ft, ...rest } = f1;
          return rest;
        })(),
      },
      {
        label: 'floorTheme is null',
        state: { ...f1, floorTheme: null },
      },
      {
        label: 'floorTheme is array',
        state: { ...f1, floorTheme: [] },
      },
      {
        label: 'floorTheme has extra forged key',
        state: { ...f1, floorTheme: { ...f1.floorTheme!, forged: 1 } },
      },
      // ruleId vs floor mismatches
      {
        label: '1F with wrong ruleId stele_mist',
        state: { ...f1, floorTheme: { ruleId: 'stele_mist', turn: 0 } },
      },
      {
        label: '2F with wrong ruleId standard_lantern',
        state: { ...f2, floorTheme: { ruleId: 'standard_lantern', turn: 0 } },
      },
      {
        label: '3F with wrong ruleId standard_lantern',
        state: { ...f3, floorTheme: { ruleId: 'standard_lantern', turn: 0 } },
      },
      {
        label: '4F with wrong ruleId bell_echo',
        state: { ...f4, floorTheme: { ruleId: 'bell_echo', turn: 0 } },
      },
      {
        label: '5F with wrong ruleId corrode_tide',
        state: { ...f5, floorTheme: { ruleId: 'corrode_tide', turn: 0 } },
      },
      {
        label: 'unknown ruleId',
        state: { ...f1, floorTheme: { ruleId: 'blood_moon', turn: 0 } },
      },
      // turn bounds
      {
        label: 'negative floorTheme.turn',
        state: { ...f1, floorTheme: { ruleId: 'standard_lantern', turn: -1 } },
      },
      {
        label: 'float floorTheme.turn',
        state: { ...f1, floorTheme: { ruleId: 'standard_lantern', turn: 1.5 } },
      },
      {
        label: 'floorTheme.turn exceeding stepsTaken',
        state: { ...f1, floorTheme: { ruleId: 'standard_lantern', turn: 1 } },
      },
      {
        label: 'floorTheme.turn exceeding 1_000_000',
        state: {
          ...f1,
          stats: { ...f1.stats, stepsTaken: 1_000_500 },
          floorTheme: { ruleId: 'standard_lantern', turn: 1_000_001 },
        },
      },
      // patrolLanterns validation
      {
        label: 'patrolLanterns missing on 3F',
        state: { ...f3, floorTheme: { ruleId: 'patrol_lantern', turn: 0 } },
      },
      {
        label: 'patrolLanterns present on 1F',
        state: {
          ...f1,
          floorTheme: { ruleId: 'standard_lantern', turn: 0, patrolLanterns: [] },
        },
      },
      {
        label: 'patrolLanterns present on 4F',
        state: {
          ...f4,
          floorTheme: { ...f4.floorTheme!, patrolLanterns: [] },
        },
      },
      {
        label: 'patrolLanterns non-array',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, patrolLanterns: {} },
        },
      },
      {
        label: 'patrolLanterns length > 8',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: Array.from({ length: 9 }, (_, i) => ({
              ...lantern0,
              id: `patrol_lantern_${i + 1}`,
            })),
          },
        },
      },
      {
        label: 'patrolLantern entry is null',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, patrolLanterns: [null] },
        },
      },
      {
        label: 'patrolLantern entry with extra forged key',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, direction: 1 }],
          },
        },
      },
      {
        label: 'patrolLantern entry missing lightRadius',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [
              (() => {
                const { lightRadius: _lr, ...rest } = lantern0;
                return rest;
              })(),
            ],
          },
        },
      },
      {
        label: 'patrolLantern with empty id',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, patrolLanterns: [{ ...lantern0, id: '' }] },
        },
      },
      {
        label: 'patrolLantern with untrimmed id',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, patrolLanterns: [{ ...lantern0, id: ' lantern_1 ' }] },
        },
      },
      {
        label: 'patrolLantern duplicate ids',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, patrolLanterns: [lantern0, { ...lantern0 }] },
        },
      },
      {
        label: 'patrolLantern empty route',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, route: [], routeIndex: 0 }],
          },
        },
      },
      {
        label: 'patrolLantern route with out-of-bounds point',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [
              { ...lantern0, route: [lantern0.route[0]!, { x: 999, y: 1 }], routeIndex: 0 },
            ],
          },
        },
      },
      {
        label: 'patrolLantern route with extra key on point',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [
              {
                ...lantern0,
                route: [
                  lantern0.route[0]!,
                  { x: lantern0.route[1]!.x, y: lantern0.route[1]!.y, z: 0 },
                ],
                routeIndex: 0,
              },
            ],
          },
        },
      },
      {
        label: 'patrolLantern route containing wall tile',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [
              { ...lantern0, route: [lantern0.route[0]!, wallPos3], routeIndex: 0 },
            ],
          },
        },
      },
      {
        label: 'patrolLantern routeIndex out of range',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, routeIndex: lantern0.route.length }],
          },
        },
      },
      {
        label: 'patrolLantern negative routeIndex',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, routeIndex: -1 }],
          },
        },
      },
      {
        label: 'patrolLantern lightRadius 0',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, lightRadius: 0 }],
          },
        },
      },
      {
        label: 'patrolLantern lightRadius > 6',
        state: {
          ...f3,
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [{ ...lantern0, lightRadius: 7 }],
          },
        },
      },
      // corrodeTide validation
      {
        label: 'corrodeTide missing on 4F',
        state: { ...f4, floorTheme: { ruleId: 'corrode_tide', turn: 0 } },
      },
      {
        label: 'corrodeTide present on 1F',
        state: {
          ...f1,
          floorTheme: {
            ruleId: 'standard_lantern',
            turn: 0,
            corrodeTide: f4.floorTheme!.corrodeTide!,
          },
        },
      },
      {
        label: 'corrodeTide present on 3F',
        state: {
          ...f3,
          floorTheme: { ...f3.floorTheme!, corrodeTide: f4.floorTheme!.corrodeTide! },
        },
      },
      {
        label: 'corrodeTide has extra forged key',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, extra: true },
          },
        },
      },
      {
        label: 'corrodeTide period !== 4',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, period: 3 },
          },
        },
      },
      {
        label: 'corrodeTide turn !== floorTheme.turn',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            turn: 1,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, turn: 0 },
          },
        },
      },
      {
        label: 'corrodeTide phase mismatch (turn 0 marked surge)',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, phase: 'surge' },
          },
        },
      },
      {
        label: 'corrodeTide floodedMask wrong length',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: {
              ...f4.floorTheme!.corrodeTide!,
              floodedMask: f4.floorTheme!.corrodeTide!.floodedMask.slice(0, -1),
            },
          },
        },
      },
      {
        label: 'corrodeTide floodedMask containing non-boolean number',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: {
              ...f4.floorTheme!.corrodeTide!,
              floodedMask: f4.floorTheme!.corrodeTide!.floodedMask.map((v, i) => (i === 0 ? 0 : v)),
            },
          },
        },
      },
      {
        label: 'corrodeTide floodedMask flooding a wall tile',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: {
              ...f4.floorTheme!.corrodeTide!,
              floodedMask: f4.floorTheme!.corrodeTide!.floodedMask.map((v, i) =>
                i === wallIdx4 ? true : v,
              ),
            },
          },
        },
      },
      {
        label: 'corrodeTide floodedMask flooding stairs_down tile',
        state: {
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: {
              ...f4.floorTheme!.corrodeTide!,
              floodedMask: f4.floorTheme!.corrodeTide!.floodedMask.map((v, i) =>
                i === stairsIdx4 ? true : v,
              ),
            },
          },
        },
      },
      // corrode_tide_surge event validation
      {
        label: 'corrode_tide_surge event when floorThemeMode omitted',
        state: {
          ...legacyRun,
          stats: { ...legacyRun.stats, damageTaken: 10 },
          lastEvents: [validSurgeEvent],
        },
      },
      {
        label: 'corrode_tide_surge event on non-4F (3F)',
        state: {
          ...f3,
          stats: { ...f3.stats, damageTaken: 10 },
          lastEvents: [validSurgeEvent],
        },
      },
      {
        label: 'corrode_tide_surge event when phase is calm',
        state: {
          ...f4,
          stats: { ...f4.stats, damageTaken: 10 },
          lastEvents: [{ ...validSurgeEvent, pos: f4.dungeon.playerPos, floorTurn: 0 }],
        },
      },
      {
        label: 'duplicate corrode_tide_surge events in single lastEvents',
        state: {
          ...surge4,
          lastEvents: [validSurgeEvent, validSurgeEvent],
        },
      },
      {
        label: 'corrode_tide_surge event with extra forged key',
        state: {
          ...surge4,
          lastEvents: [{ ...validSurgeEvent, forged: 1 }],
        },
      },
      {
        label: 'corrode_tide_surge event with pos !== playerPos',
        state: {
          ...surge4,
          lastEvents: [{ ...validSurgeEvent, pos: dryTile4 }],
        },
      },
      {
        label: 'corrode_tide_surge event while standing on a dry tile',
        state: {
          ...movePlayerToTileForTest(surge4, dryTile4),
          lastEvents: [{ ...validSurgeEvent, pos: dryTile4 }],
        },
      },
      {
        label: 'corrode_tide_surge event with floorTurn !== floorTheme.turn',
        state: {
          ...surge4,
          lastEvents: [{ ...validSurgeEvent, floorTurn: 2 }],
        },
      },
      {
        label: 'corrode_tide_surge event with unknown actorUid',
        state: {
          ...surge4,
          lastEvents: [{ ...validSurgeEvent, actorUid: 'beast_forged_999' }],
        },
      },
      {
        label: 'corrode_tide_surge event with null actorUid in resumable phase',
        state: {
          ...surge4,
          lastEvents: [{ ...validSurgeEvent, actorUid: null, damage: 0 }],
        },
      },
      {
        label: 'corrode_tide_surge event with damage exceeding 4F cap (7 > 6)',
        state: {
          ...surge4,
          stats: { ...surge4.stats, damageTaken: 20 },
          lastEvents: [{ ...validSurgeEvent, damage: 7 }],
        },
      },
      {
        label: 'corrode_tide_surge event with damage > 10',
        state: {
          ...surge4,
          stats: { ...surge4.stats, damageTaken: 20 },
          lastEvents: [{ ...validSurgeEvent, damage: 11 }],
        },
      },
      {
        label: 'corrode_tide_surge event with damage exceeding stats.damageTaken',
        state: {
          ...surge4,
          stats: { ...surge4.stats, damageTaken: 1 },
        },
      },
    ];

    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('[RedTeam R28 P1-1/P1-2/P2-1/P2-2] rejects forged 4F floodedMask, 3F patrolLantern cheats, turn > stepsTaken, and combined hazard damage overflow', () => {
    const storage = createMemoryStorage();
    const writeTampered = (mutated: RunState): ReturnType<typeof loadRunSave> => {
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796400000000,
          stateHash: stateHash(mutated),
          state: mutated,
        }),
      );
      return loadRunSave(storage);
    };

    const fullRun = createRun(4242, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      floorThemeMode: true,
      trapMode: true,
      vaultMode: true,
      sanctuaryMode: true,
      shrineChoiceMode: true,
      content: CONTENT_PACK,
    });
    const descendTo = (base: RunState, targetFloor: number): RunState => {
      let cur = base;
      while (cur.floor < targetFloor) {
        cur = step(
          {
            ...cur,
            dungeon: { ...cur.dungeon, playerPos: cur.dungeon.stairsPos, stairsUnlocked: true },
          },
          { type: 'interact' },
          CONTENT_PACK,
        );
      }
      return cur;
    };

    const f3 = descendTo(fullRun, 3);
    const f4 = descendTo(f3, 4);
    const lantern0 = f3.floorTheme!.patrolLanterns![0]!;
    const f4Width = f4.dungeon.width;
    const baseMask = [...f4.floorTheme!.corrodeTide!.floodedMask];

    // P1-1a: 100% walkable tiles flooded (floods shrines/vaults/active traps/spawn & destroys dry paths)
    const allFloodedMask = f4.dungeon.tiles.map((t) => t !== 'wall' && t !== 'stairs_down');
    expect(
      writeTampered({
        ...f4,
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: allFloodedMask },
        },
      }),
      'all-walkable floodedMask',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-1b: flooding an active trap tile on 4F
    const activeTrap4 = f4.dungeon.traps!.find((t) => !t.triggered && !t.disarmed)!;
    const trapFloodedMask = [...baseMask];
    trapFloodedMask[activeTrap4.pos.y * f4Width + activeTrap4.pos.x] = true;
    expect(
      writeTampered({
        ...f4,
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: trapFloodedMask },
        },
      }),
      'active trap flooded on 4F',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-1c: flooding a shrine tile on 4F
    const shrine4 = f4.dungeon.shrines[0]!;
    const shrineFloodedMask = [...baseMask];
    shrineFloodedMask[shrine4.pos.y * f4Width + shrine4.pos.x] = true;
    expect(
      writeTampered({
        ...f4,
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: shrineFloodedMask },
        },
      }),
      'shrine flooded on 4F',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-1d: flooding a sanctuary & vault tile on 4F
    const sanctuary4 = f4.dungeon.sanctuaries?.[0];
    if (sanctuary4) {
      const sancMask = [...baseMask];
      sancMask[sanctuary4.pos.y * f4Width + sanctuary4.pos.x] = true;
      expect(
        writeTampered({
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: sancMask },
          },
        }),
        'sanctuary flooded on 4F',
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }
    const vault4 = f4.dungeon.vaults?.[0];
    if (vault4) {
      const vaultMask = [...baseMask];
      vaultMask[vault4.pos.y * f4Width + vault4.pos.x] = true;
      expect(
        writeTampered({
          ...f4,
          floorTheme: {
            ...f4.floorTheme!,
            corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: vaultMask },
          },
        }),
        'vault flooded on 4F',
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }

    // P1-1e: disabling 4F corrode tide with all-false floodedMask on multi-room floor
    expect(
      writeTampered({
        ...f4,
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: {
            ...f4.floorTheme!.corrodeTide!,
            floodedMask: baseMask.map(() => false),
          },
        },
      }),
      'all-false floodedMask on multi-room 4F',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-1f: genuinely reach verifyDryConnectivity (single-graph G \ floodedTiles AND dual-graph G \ (activeTraps U floodedTiles))
    const f4Height = f4.dungeon.height;
    const f4Tiles = f4.dungeon.tiles;
    const isPoiOrTrapTile = (x: number, y: number): boolean => {
      if (f4.dungeon.stairsPos.x === x && f4.dungeon.stairsPos.y === y) return true;
      if (f4.dungeon.playerPos.x === x && f4.dungeon.playerPos.y === y) return true;
      if (f4.dungeon.shrines.some((s) => s.pos.x === x && s.pos.y === y)) return true;
      if ((f4.dungeon.sanctuaries ?? []).some((s) => s.pos.x === x && s.pos.y === y)) return true;
      if ((f4.dungeon.vaults ?? []).some((v) => v.pos.x === x && v.pos.y === y)) return true;
      if ((f4.dungeon.traps ?? []).some((t) => t.pos.x === x && t.pos.y === y)) return true;
      if (f4.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)) return true;
      return false;
    };
    const isInSpawnOrStairsRoom = (x: number, y: number): boolean =>
      f4.dungeon.rooms.some(
        (r) =>
          (r.kind === 'spawn' || r.kind === 'stairs') &&
          x >= r.x &&
          x < r.x + r.width &&
          y >= r.y &&
          y < r.y + r.height,
      );
    // Find a normal room with >= 2 clean non-POI doorway tiles where trap-only AND flood-only
    // both pass independently, while their union disconnects the room in G \ (activeTraps U floodedTiles)
    let dualCutRoomDoorways: Point[] | null = null;
    let verifiedTrapOnly: RunState | null = null;
    let verifiedFloodOnlyMask: boolean[] | null = null;
    for (const room of f4.dungeon.rooms) {
      if (room.kind !== 'normal') continue;
      const doors: Point[] = [];
      for (let ry = room.y - 1; ry <= room.y + room.height; ry += 1) {
        for (let rx = room.x - 1; rx <= room.x + room.width; rx += 1) {
          const inside =
            rx >= room.x && rx < room.x + room.width && ry >= room.y && ry < room.y + room.height;
          if (inside || rx < 0 || ry < 0 || rx >= f4Width || ry >= f4Height) continue;
          if (f4Tiles[ry * f4Width + rx] === 'wall') continue;
          const adjInterior = [
            [rx - 1, ry],
            [rx + 1, ry],
            [rx, ry - 1],
            [rx, ry + 1],
          ].some(
            ([ax, ay]) =>
              ax! >= room.x &&
              ax! < room.x + room.width &&
              ay! >= room.y &&
              ay! < room.y + room.height &&
              f4Tiles[ay! * f4Width + ax!] !== 'wall',
          );
          if (adjInterior) doors.push({ x: rx, y: ry });
        }
      }
      if (
        doors.length < 2 ||
        !doors.every((d) => !isPoiOrTrapTile(d.x, d.y) && !isInSpawnOrStairsRoom(d.x, d.y))
      ) {
        continue;
      }
      const candTrap = {
        id: 'trap_dual_cut_probe',
        pos: doors[0]!,
        kind: 'spike_plate' as const,
        triggered: false,
        disarmed: false,
        visible: true,
      };
      // Minimal 1-tile base flood outside this room's doorways so only this room's exits are tested
      const anchorFloodIdx = baseMask.findIndex(
        (v, i) => v && !doors.some((d) => d.y * f4Width + d.x === i),
      );
      if (anchorFloodIdx < 0) continue;
      const cleanMask = baseMask.map((_, i) => i === anchorFloodIdx);
      const candTrapOnly: RunState = {
        ...f4,
        dungeon: {
          ...f4.dungeon,
          traps: [candTrap],
        },
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: cleanMask },
        },
      };
      const candFloodMask = [...cleanMask];
      for (const d of doors.slice(1)) {
        candFloodMask[d.y * f4Width + d.x] = true;
      }
      const candFloodOnly: RunState = {
        ...f4,
        dungeon: {
          ...f4.dungeon,
          traps: [],
        },
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: candFloodMask },
        },
      };
      if (writeTampered(candTrapOnly).status === 'ok' && writeTampered(candFloodOnly).status === 'ok') {
        dualCutRoomDoorways = doors;
        verifiedTrapOnly = candTrapOnly;
        verifiedFloodOnlyMask = candFloodMask;
        break;
      }
    }
    expect(dualCutRoomDoorways).not.toBeNull();
    // Single-graph break: flooding ALL doorways (none are POIs/traps) seals the room in G \ floodedTiles
    const singleGraphMask = [...verifiedFloodOnlyMask!];
    singleGraphMask[dualCutRoomDoorways![0]!.y * f4Width + dualCutRoomDoorways![0]!.x] = true;
    expect(
      writeTampered({
        ...f4,
        dungeon: { ...f4.dungeon, traps: [] },
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: singleGraphMask },
        },
      }),
      'verifyDryConnectivity single-graph room seal in G \\ floodedTiles',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Dual-graph cut: trapOnly & floodOnly both load OK, while their union breaks G \ (activeTraps U floodedTiles)!
    expect(writeTampered(verifiedTrapOnly!).status, 'dual-cut trap-only positive control').toBe('ok');
    expect(
      writeTampered({
        ...f4,
        dungeon: { ...f4.dungeon, traps: [] },
        floorTheme: {
          ...f4.floorTheme!,
          corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: verifiedFloodOnlyMask! },
        },
      }).status,
      'dual-cut flood-only positive control',
    ).toBe('ok');
    const dualCutUnionState: RunState = {
      ...verifiedTrapOnly!,
      floorTheme: {
        ...f4.floorTheme!,
        corrodeTide: { ...f4.floorTheme!.corrodeTide!, floodedMask: verifiedFloodOnlyMask! },
      },
    };
    expect(
      writeTampered(dualCutUnionState),
      'verifyDryConnectivity dual-graph union break in G \\ (activeTraps U floodedTiles)',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-1g: chasing boss on flooded tile with dry neighbor -> OK, vs idle boss on flooded tile -> corrupted!
    const floodedBossTileIdx = baseMask.findIndex((b, idx) => {
      if (!b) return false;
      const x = idx % f4Width;
      const y = Math.floor(idx / f4Width);
      if (isPoiOrTrapTile(x, y)) return false;
      return [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ].some(
        ([nx, ny]) =>
          nx! >= 0 &&
          ny! >= 0 &&
          nx! < f4Width &&
          ny! < f4Height &&
          f4Tiles[ny! * f4Width + nx!] !== 'wall' &&
          baseMask[ny! * f4Width + nx!] === false,
      );
    });
    expect(floodedBossTileIdx).toBeGreaterThanOrEqual(0);
    const floodedBossPos = {
      x: floodedBossTileIdx % f4Width,
      y: Math.floor(floodedBossTileIdx / f4Width),
    };
    const chasingBossOnFlood: RunState = {
      ...f4,
      lastEvents: f4.lastEvents.map((ev) =>
        ev.type === 'floor_descended' ? { ...ev, isBossFloor: true } : ev,
      ),
      dungeon: {
        ...f4.dungeon,
        isBossFloor: true,
        stairsUnlocked: false,
        encounters: f4.dungeon.encounters.map((e, idx) =>
          idx === 0
            ? { ...e, tier: 'boss' as const, aiState: 'chasing' as const, pos: floodedBossPos, resolved: false }
            : e,
        ),
      },
    };
    expect(writeTampered(chasingBossOnFlood).status, 'chasing boss on flooded tile with dry neighbor').toBe('ok');
    const idleBossOnFlood: RunState = {
      ...chasingBossOnFlood,
      dungeon: {
        ...chasingBossOnFlood.dungeon,
        encounters: chasingBossOnFlood.dungeon.encounters.map((e, idx) =>
          idx === 0 ? { ...e, aiState: 'idle' as const } : e,
        ),
      },
    };
    expect(writeTampered(idleBossOnFlood), 'idle boss on flooded tile rejected').toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // P1-2a: 3F patrolLanterns > 2 (vision cheat)
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [
            lantern0,
            { ...lantern0, id: 'patrol_lantern_2' },
            { ...lantern0, id: 'patrol_lantern_3' },
          ],
        },
      }),
      '3F > 2 patrol lanterns',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-2b: 3F patrolLantern with forged lightRadius = 6 (must be 3)
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [{ ...lantern0, lightRadius: 6 }],
        },
      }),
      '3F patrol lantern lightRadius !== 3',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-2c: 3F patrolLantern with route.length === 1 (stationary cheat)
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [{ ...lantern0, route: [lantern0.route[0]!], routeIndex: 0 }],
        },
      }),
      '3F patrol lantern route.length === 1',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P1-2d: 3F patrolLantern with non-step-1 teleporting route, open non-closed 3-point route, stationary 2-point route, and unreachable tile
    const farPt = lantern0.route.find(
      (p) => Math.abs(p.x - lantern0.route[0]!.x) + Math.abs(p.y - lantern0.route[0]!.y) > 2,
    )!;
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [{ ...lantern0, route: [lantern0.route[0]!, farPt], routeIndex: 0 }],
        },
      }),
      '3F patrol lantern teleport route',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Open 3-point route [p0, p1, p2] where |p0-p1|=1, |p1-p2|=1, |p2-p0|=2 (fails wrap-around closure)
    const p0 = lantern0.route[0]!;
    const p1 = lantern0.route[1]!;
    const p2 = lantern0.route[2]!;
    expect(Math.abs(p2.x - p0.x) + Math.abs(p2.y - p0.y)).toBe(2);
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [{ ...lantern0, route: [p0, p1, p2], routeIndex: 0 }],
        },
      }),
      '3F patrol lantern non-closed open wrap-around route',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Stationary 2-point route [p0, p0] (|p0-p0|=0 !== 1)
    expect(
      writeTampered({
        ...f3,
        floorTheme: {
          ...f3.floorTheme!,
          patrolLanterns: [{ ...lantern0, route: [p0, p0], routeIndex: 0 }],
        },
      }),
      '3F patrol lantern stationary 2-point route',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Unreachable walkable pocket carved at (0,0)-(1,0) surrounded by walls -> rejected by reachable[ptIdx] !== 1
    const f3TilesCarved = [...f3.dungeon.tiles];
    const f3W = f3.dungeon.width;
    if (
      f3TilesCarved[0] === 'wall' &&
      f3TilesCarved[1] === 'wall' &&
      f3TilesCarved[2] === 'wall' &&
      f3TilesCarved[f3W] === 'wall' &&
      f3TilesCarved[f3W + 1] === 'wall'
    ) {
      f3TilesCarved[0] = 'floor';
      f3TilesCarved[1] = 'floor';
      expect(
        writeTampered({
          ...f3,
          dungeon: { ...f3.dungeon, tiles: f3TilesCarved },
          floorTheme: {
            ...f3.floorTheme!,
            patrolLanterns: [
              { ...lantern0, route: [{ x: 0, y: 0 }, { x: 1, y: 0 }], routeIndex: 0 },
            ],
          },
        }),
        '3F patrol lantern on unreachable walkable pocket',
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }

    // P1-2e: 3F patrolLanterns: [] on multi-room floor
    expect(
      writeTampered({
        ...f3,
        floorTheme: { ...f3.floorTheme!, patrolLanterns: [] },
      }),
      '3F empty patrolLanterns on multi-room floor',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P2-1: floorTheme.turn > stats.stepsTaken (e.g., turn=500 at stepsTaken=0)
    expect(
      writeTampered({
        ...fullRun,
        floorTheme: { ruleId: 'standard_lantern', turn: 500 },
      }),
      'floorTheme.turn > stats.stepsTaken',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // P2-2: combined trap_triggered (6) + corrode_tide_surge (6) with genuine positive control (damageTaken=12 -> ok) vs overflow (11, 6 -> corrupted)
    const cleanFloodIdx = baseMask.findIndex((b, idx) => {
      if (!b) return false;
      const x = idx % f4Width;
      const y = Math.floor(idx / f4Width);
      return !isPoiOrTrapTile(x, y) && !isInSpawnOrStairsRoom(x, y);
    });
    expect(cleanFloodIdx).toBeGreaterThanOrEqual(0);
    const floodedPos = { x: cleanFloodIdx % f4Width, y: Math.floor(cleanFloodIdx / f4Width) };
    const cleanVisible = [...f4.dungeon.visible];
    const cleanExplored = [...f4.dungeon.explored];
    cleanVisible[cleanFloodIdx] = true;
    cleanExplored[cleanFloodIdx] = true;
    const combinedBase: RunState = {
      ...f4,
      stats: { ...f4.stats, stepsTaken: 10, damageTaken: 12 },
      dungeon: {
        ...f4.dungeon,
        playerPos: floodedPos,
        visible: cleanVisible,
        explored: cleanExplored,
        traps: f4.dungeon.traps!.map((t, idx) =>
          idx === 0
            ? { ...t, pos: floodedPos, kind: 'corrode_snare' as const, triggered: true, disarmed: false }
            : t,
        ),
      },
      floorHostility: 10,
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: 3,
        corrodeTide: {
          ...f4.floorTheme!.corrodeTide!,
          turn: 3,
          phase: 'surge',
        },
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: f4.dungeon.traps![0]!.id,
          kind: 'corrode_snare',
          pos: floodedPos,
          actorUid: f4.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 7,
        },
        {
          type: 'corrode_tide_surge',
          pos: floodedPos,
          actorUid: f4.party.members[0]!.uid,
          damage: 6,
          floorTurn: 3,
        },
      ],
    };
    expect(writeTampered(combinedBase).status, 'P2-2 positive control: damageTaken=12 matches 6+6').toBe('ok');
    expect(
      writeTampered({ ...combinedBase, stats: { ...combinedBase.stats, damageTaken: 11 } }),
      'P2-2 overflow: damageTaken=11 < 6+6',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(
      writeTampered({ ...combinedBase, stats: { ...combinedBase.stats, damageTaken: 6 } }),
      'P2-2 overflow: damageTaken=6 < 6+6',
    ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  it('contains zero forbidden originality terms across all touched files', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
      path.join(repoRoot, 'src', 'save', 'progression.ts'),
      path.join(repoRoot, 'src', 'save', 'storage.ts'),
      path.join(repoRoot, 'docs', 'API.md'),
      path.join(repoRoot, 'tests', 'floor-themes-core-and-save.test.ts'),
    ];
    for (const filePath of filesToScan) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(text), filePath).toBeNull();
    }
  });
});
