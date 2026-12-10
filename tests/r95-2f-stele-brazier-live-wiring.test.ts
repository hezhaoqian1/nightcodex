import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawDungeonViewport,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { buildStageDungeonView } from '../src/scenes/ExploreScene';
import {
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  STELE_BRAZIER_MAX_COUNT,
  computeVisible,
  createSteleBraziers,
  igniteSteleBrazier,
  type Direction,
  type Point,
  type SteleBrazierNode,
} from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type FloorThemeRuntimeState,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
        deepFreeze(child);
      }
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

function descendToFloor(initial: RunState, targetFloor: number): RunState {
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
    state = step(onUnlockedStairs, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function create2FThemedRun(
  seed: number,
  extra?: Partial<Parameters<typeof createRun>[1]>,
): RunState {
  const run = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
    ...extra,
  });
  return descendToFloor(run, 2);
}

const CARDINAL_STEPS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function findAdjacentApproachTo(
  state: RunState,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const { width, height, tiles } = state.dungeon;
  for (const s of CARDINAL_STEPS) {
    const fx = target.x - s.dx;
    const fy = target.y - s.dy;
    if (fx < 0 || fy < 0 || fx >= width || fy >= height) continue;
    if (tiles[fy * width + fx] === 'wall') continue;
    return { from: { x: fx, y: fy }, dir: s.dir };
  }
  throw new Error(`No walkable tile adjacent to (${target.x},${target.y})`);
}

function createStubCanvasCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawCalls: () => number;
  readonly saveDepth: () => number;
} {
  let depth = 0;
  let calls = 0;
  const noop = () => {};
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: () => {
      depth += 1;
    },
    restore: () => {
      depth -= 1;
    },
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: noop,
    clearRect: noop,
    fillRect: () => {
      calls += 1;
    },
    strokeRect: () => {
      calls += 1;
    },
    drawImage: () => {
      calls += 1;
    },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: () => {
      calls += 1;
    },
    stroke: () => {
      calls += 1;
    },
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    drawCalls: () => calls,
    saveDepth: () => depth,
  };
}

describe('[R95-Play-3] 2F Stele Mist-Brazier Live End-to-End Wiring', () => {
  it('1. Descending to 2F (stele_mist) populates runState.floorTheme.steleBraziers (1..3 unlit) deterministically with 0 RNG drift', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const f2A = create2FThemedRun(20260951);
    const f2B = create2FThemedRun(20260951);

    expect(f2A.floor).toBe(2);
    expect(f2A.floorThemeMode).toBe(true);
    expect(f2A.floorTheme?.ruleId).toBe('stele_mist');
    expect(f2A.floorTheme?.turn).toBe(0);

    const braziers = f2A.floorTheme?.steleBraziers;
    expect(Array.isArray(braziers)).toBe(true);
    expect(braziers!.length).toBeGreaterThanOrEqual(1);
    expect(braziers!.length).toBeLessThanOrEqual(STELE_BRAZIER_MAX_COUNT);

    // Exact match against pure deterministic createSteleBraziers(floor) — 0 RNG calls
    expect(braziers).toEqual(createSteleBraziers(f2A.dungeon));
    for (const b of braziers!) {
      expect(b.state).toBe('unlit');
      expect(b.turnsRemaining).toBe(0);
      expect(b.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
      expect(b.alertRadius).toBe(STELE_BRAZIER_ALERT_RADIUS);
    }

    // Identical across replays & JSON round-trip
    expect(f2A.rngState).toEqual(f2B.rngState);
    expect(stateHash(f2A)).toBe(stateHash(f2B));
    expect(stateHash(JSON.parse(JSON.stringify(f2A)) as RunState)).toBe(stateHash(f2A));

    // Non-2F floors strictly omit steleBraziers
    const f1 = createRun(20260951, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    expect('steleBraziers' in f1.floorTheme!).toBe(false);
    const f3 = descendToFloor(f2A, 3);
    expect('steleBraziers' in f3.floorTheme!).toBe(false);
    const f4 = descendToFloor(f3, 4);
    expect('steleBraziers' in f4.floorTheme!).toBe(false);
    const f5 = descendToFloor(f4, 5);
    expect('steleBraziers' in f5.floorTheme!).toBe(false);

    // Legacy run (floorThemeMode omitted) has 0 steleBraziers & 0 floorTheme
    const legacyF2 = descendToFloor(
      createRun(20260951, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      }),
      2,
    );
    expect('floorTheme' in legacyF2).toBe(false);
  });

  it('2. Stepping onto an unlit brazier ignites it (lit, 6 turns), expands radius-6 visibility respecting unrevealed secret rooms, alerts nearby encounters, and emits a live Chinese whisper', () => {
    // Pick a seed where at least one brazier has an alertable idle encounter within range, plus test a 0-alert case.
    let f2WithAlertable: RunState | null = null;
    let alertableBrazier: SteleBrazierNode | null = null;
    let expectedAlertIds: readonly string[] = [];

    for (let seed = 20260950; seed < 20261010 && f2WithAlertable === null; seed += 1) {
      const candidate = create2FThemedRun(seed);
      const braziers = candidate.floorTheme?.steleBraziers ?? [];
      for (const b of braziers) {
        const approach = findAdjacentApproachTo(candidate, b.pos);
        // Move player onto b.pos in dry-run to inspect exact expected alert set from igniteSteleBrazier
        const atBrazierFloor = {
          ...candidate.dungeon,
          playerPos: { ...b.pos },
        };
        const preview = igniteSteleBrazier(atBrazierFloor, braziers, b.pos);
        if (preview.ignitedId === b.id && preview.alertedIds.length > 0) {
          // Ensure approach tile has no unresolved encounter blocking move
          const blockedByEnc = candidate.dungeon.encounters.some(
            (e) => !e.resolved && e.pos.x === approach.from.x && e.pos.y === approach.from.y,
          );
          if (!blockedByEnc) {
            f2WithAlertable = candidate;
            alertableBrazier = b;
            expectedAlertIds = preview.alertedIds;
            break;
          }
        }
      }
    }

    expect(f2WithAlertable).not.toBeNull();
    expect(alertableBrazier).not.toBeNull();
    expect(expectedAlertIds.length).toBeGreaterThan(0);

    const baseState = f2WithAlertable!;
    const targetBrazier = alertableBrazier!;
    const approach = findAdjacentApproachTo(baseState, targetBrazier.pos);

    const beforeStep: RunState = deepFreeze({
      ...baseState,
      dungeon: {
        ...baseState.dungeon,
        playerPos: approach.from,
      },
    });
    const hashBefore = stateHash(beforeStep);
    const rngBefore = beforeStep.rngState;

    const afterIgnite = step(beforeStep, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(afterIgnite.dungeon.playerPos).toEqual(targetBrazier.pos);
    expect(afterIgnite.floorTheme?.turn).toBe(1);
    expect(afterIgnite.rngState).toEqual(rngBefore);
    expect(stateHash(afterIgnite)).not.toBe(hashBefore);

    // Brazier transitioned to 'lit' with 6 turns remaining
    const ignitedBrazier = afterIgnite.floorTheme?.steleBraziers?.find(
      (b) => b.id === targetBrazier.id,
    );
    expect(ignitedBrazier).toBeDefined();
    expect(ignitedBrazier!.state).toBe('lit');
    expect(ignitedBrazier!.turnsRemaining).toBe(STELE_BRAZIER_DURATION_TURNS);

    // Emits stele_brazier_ignited event with exact alerted IDs
    const igniteEvent = afterIgnite.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
    expect(igniteEvent).toBeDefined();
    if (igniteEvent?.type === 'stele_brazier_ignited') {
      expect(igniteEvent.brazierId).toBe(targetBrazier.id);
      expect(igniteEvent.pos).toEqual(targetBrazier.pos);
      expect(igniteEvent.lightRadius).toBe(STELE_BRAZIER_LIGHT_RADIUS);
      expect(igniteEvent.durationTurns).toBe(STELE_BRAZIER_DURATION_TURNS);
      expect(igniteEvent.alertedEncounterIds).toEqual(expectedAlertIds);
      expect(igniteEvent.floorTurn).toBe(1);
    }

    // All alerted encounters are now chasing
    for (const id of expectedAlertIds) {
      const enc = afterIgnite.dungeon.encounters.find((e) => e.id === id);
      expect(enc?.aiState).toBe('chasing');
    }

    // Visibility expanded beyond player-only radius 5 to brazier radius 6, while unrevealed secret rooms stay masked
    const playerOnlyVis = computeVisible(
      afterIgnite.dungeon.width,
      afterIgnite.dungeon.height,
      afterIgnite.dungeon.tiles,
      afterIgnite.dungeon.playerPos,
      afterIgnite.dungeon.visionRadius,
    );
    const brazierVis = computeVisible(
      afterIgnite.dungeon.width,
      afterIgnite.dungeon.height,
      afterIgnite.dungeon.tiles,
      targetBrazier.pos,
      STELE_BRAZIER_LIGHT_RADIUS,
    );
    const unrevealedSecretSet = new Set<number>();
    for (const sr of afterIgnite.dungeon.secretRooms ?? []) {
      if (!sr.revealed) {
        unrevealedSecretSet.add(sr.pos.y * afterIgnite.dungeon.width + sr.pos.x);
        for (const ct of sr.chamberTiles) {
          unrevealedSecretSet.add(ct.y * afterIgnite.dungeon.width + ct.x);
        }
      }
    }
    let extraVisibleTiles = 0;
    for (let i = 0; i < afterIgnite.dungeon.visible.length; i += 1) {
      if (unrevealedSecretSet.has(i)) {
        expect(afterIgnite.dungeon.visible[i]).toBe(false);
      } else {
        const expectedVis = playerOnlyVis[i] === true || brazierVis[i] === true;
        expect(afterIgnite.dungeon.visible[i]).toBe(expectedVis);
        if (expectedVis) {
          expect(afterIgnite.dungeon.explored[i]).toBe(true);
        }
        if (brazierVis[i] === true && playerOnlyVis[i] !== true) {
          extraVisibleTiles += 1;
        }
      }
    }
    expect(extraVisibleTiles).toBeGreaterThan(0);

    // Live whisper in liveAdapter.ts (alerted > 0)
    const vmAlerted = projectRunStateToViewModel(afterIgnite, { content: CONTENT_PACK });
    expect(vmAlerted.latestEventLine).toContain('残碑引雾灯已燃');
    expect(vmAlerted.latestEventLine).toContain(`惊动 ${expectedAlertIds.length} 处巡兽`);
    expect(findForbiddenTerm(vmAlerted.latestEventLine!)).toBeNull();

    // Zero-alert ignition case (resolve all encounters first) -> whisper says 未惊动附近巡兽
    const quietBefore: RunState = deepFreeze({
      ...beforeStep,
      dungeon: {
        ...beforeStep.dungeon,
        encounters: beforeStep.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const quietAfter = step(quietBefore, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    const quietEv = quietAfter.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited');
    expect(quietEv?.type === 'stele_brazier_ignited' ? quietEv.alertedEncounterIds : null).toEqual([]);
    const vmQuiet = projectRunStateToViewModel(quietAfter, { content: CONTENT_PACK });
    expect(vmQuiet.latestEventLine).toContain('残碑引雾灯已燃');
    expect(vmQuiet.latestEventLine).toContain('未惊动附近巡兽');
    expect(findForbiddenTerm(vmQuiet.latestEventLine!)).toBeNull();
  });

  it('3. Advancing 6 exploration steps transitions a lit brazier to spent and shrinks visibility while preserving explored (and spent cannot re-ignite)', () => {
    const f2 = create2FThemedRun(20260952);
    const b0 = f2.floorTheme!.steleBraziers![0]!;
    const approach = findAdjacentApproachTo(f2, b0.pos);

    // Clear encounters so we can deterministically step 6 turns without combat interruption
    const quietReady: RunState = deepFreeze({
      ...f2,
      dungeon: {
        ...f2.dungeon,
        playerPos: approach.from,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });

    // Step 0 -> ignite on move onto b0.pos
    let cur = step(quietReady, { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(cur.floorTheme?.steleBraziers?.find((b) => b.id === b0.id)).toMatchObject({
      state: 'lit',
      turnsRemaining: 6,
    });

    const litVisibleIndices = new Set<number>();
    cur.dungeon.visible.forEach((v, idx) => {
      if (v) litVisibleIndices.add(idx);
    });
    const litCountAtIgnition = litVisibleIndices.size;

    // Advance 5 steps: turnsRemaining ticks 5, 4, 3, 2, 1 (stays 'lit')
    const seenHashes = new Set<string>([stateHash(cur)]);
    for (let expectedRemaining = 5; expectedRemaining >= 1; expectedRemaining -= 1) {
      cur = step(deepFreeze(cur), { type: 'wait' }, CONTENT_PACK);
      const node = cur.floorTheme?.steleBraziers?.find((b) => b.id === b0.id);
      expect(node?.state).toBe('lit');
      expect(node?.turnsRemaining).toBe(expectedRemaining);
      const h = stateHash(cur);
      expect(seenHashes.has(h)).toBe(false);
      seenHashes.add(h);
    }

    // 6th step after ignition: transitions to 'spent' (turnsRemaining = 0), visibility shrinks back to player-only FOV while explored is preserved!
    cur = step(deepFreeze(cur), { type: 'wait' }, CONTENT_PACK);
    const spentNode = cur.floorTheme?.steleBraziers?.find((b) => b.id === b0.id);
    expect(spentNode?.state).toBe('spent');
    expect(spentNode?.turnsRemaining).toBe(0);

    const playerOnlyAfterSpent = computeVisible(
      cur.dungeon.width,
      cur.dungeon.height,
      cur.dungeon.tiles,
      cur.dungeon.playerPos,
      cur.dungeon.visionRadius,
    );
    let visibleAfterSpentCount = 0;
    for (let i = 0; i < cur.dungeon.visible.length; i += 1) {
      if (cur.dungeon.visible[i]) visibleAfterSpentCount += 1;
      // Visible matches player-only FOV (assuming no unrevealed secret room leaked)
      if (cur.dungeon.visible[i]) {
        expect(playerOnlyAfterSpent[i]).toBe(true);
      }
    }
    expect(visibleAfterSpentCount).toBeLessThan(litCountAtIgnition);

    // Every tile that was visible while the brazier burned MUST remain explored!
    for (const idx of litVisibleIndices) {
      expect(cur.dungeon.explored[idx]).toBe(true);
    }

    // Stepping off and back onto the spent brazier does NOT re-ignite it
    const oppDir: Direction =
      approach.dir === 'up'
        ? 'down'
        : approach.dir === 'down'
          ? 'up'
          : approach.dir === 'left'
            ? 'right'
            : 'left';
    const steppedOff = step(deepFreeze(cur), { type: 'move', dir: oppDir }, CONTENT_PACK);
    const steppedBack = step(deepFreeze(steppedOff), { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(steppedBack.floorTheme?.steleBraziers?.find((b) => b.id === b0.id)).toMatchObject({
      state: 'spent',
      turnsRemaining: 0,
    });
    expect(steppedBack.lastEvents.some((ev) => ev.type === 'stele_brazier_ignited')).toBe(false);
  });

  it('4. liveAdapter projects vm.dungeon.steleBraziers matching SteleBrazierRenderItem, updates HUD status cleanly, and ExploreScene forwards to tiles.ts', () => {
    const f2 = create2FThemedRun(20260953);
    const b0 = f2.floorTheme!.steleBraziers![0]!;
    const approach = findAdjacentApproachTo(f2, b0.pos);

    let liveState: RunState = {
      ...f2,
      dungeon: {
        ...f2.dungeon,
        playerPos: approach.from,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };

    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    const vmUnlit = source.getSnapshot();

    // Projects vm.dungeon.steleBraziers matching SteleBrazierRenderItem
    const projectedUnlit: readonly SteleBrazierRenderItem[] | undefined = vmUnlit.dungeon.steleBraziers;
    expect(projectedUnlit).toBeDefined();
    expect(projectedUnlit!.length).toBe(f2.floorTheme!.steleBraziers!.length);
    for (let i = 0; i < projectedUnlit!.length; i += 1) {
      const item = projectedUnlit![i]!;
      const raw = f2.floorTheme!.steleBraziers![i]!;
      expect(item).toEqual({
        x: raw.pos.x,
        y: raw.pos.y,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
      });
    }
    expect(vmUnlit.dungeon.floorTheme?.ruleId).toBe('stele_mist');
    expect(vmUnlit.dungeon.floorTheme?.chipLabel).toContain('碑雾·视野5');
    expect(findForbiddenTerm(vmUnlit.dungeon.floorTheme!.chipLabel)).toBeNull();
    expect(findForbiddenTerm(vmUnlit.dungeon.floorTheme!.detail)).toBeNull();

    // Ignite b0 -> cache invalidates automatically, vm reflects lit state (6 turns)
    liveState = step(deepFreeze(liveState), { type: 'move', dir: approach.dir }, CONTENT_PACK);
    const vmLit = source.getSnapshot();
    const litItem = vmLit.dungeon.steleBraziers?.find(
      (b) => b.x === b0.pos.x && b.y === b0.pos.y,
    );
    expect(litItem).toEqual({
      x: b0.pos.x,
      y: b0.pos.y,
      state: 'lit',
      turnsRemaining: 6,
      lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
    });
    expect(vmLit.dungeon.floorTheme?.chipLabel).toContain('6步');
    expect(findForbiddenTerm(vmLit.dungeon.floorTheme!.chipLabel)).toBeNull();
    expect(findForbiddenTerm(vmLit.dungeon.floorTheme!.detail)).toBeNull();

    // ExploreScene buildStageDungeonView forwards steleBraziers cleanly to tiles.ts drawDungeonViewport
    const stageView = buildStageDungeonView(vmLit.dungeon, liveState.floorTheme, liveState.dungeon.secretRooms);
    expect(stageView.steleBraziers).toEqual(vmLit.dungeon.steleBraziers);

    const canvas = createStubCanvasCtx();
    drawDungeonViewport(canvas.ctx, stageView, 1280, 720, 1.25);
    expect(canvas.drawCalls()).toBeGreaterThan(0);
    expect(canvas.saveDepth()).toBe(0);

    // Non-themed run strictly omits steleBraziers from both DungeonView and DungeonRenderView
    const legacyRun = createRun(20260953, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const legacyVm = projectRunStateToViewModel(legacyRun, { content: CONTENT_PACK });
    expect('steleBraziers' in legacyVm.dungeon).toBe(false);
    const legacyStage = buildStageDungeonView(legacyVm.dungeon);
    expect('steleBraziers' in legacyStage).toBe(false);
  });

  it('5. storage.ts round-trips unlit/lit/spent steleBraziers + stele_brazier_ignited, accepts legacy 2F saves without steleBraziers, and rejects tampered payloads', () => {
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

    const f2Unlit = create2FThemedRun(20260954);
    const b0 = f2Unlit.floorTheme!.steleBraziers![0]!;
    const approach = findAdjacentApproachTo(f2Unlit, b0.pos);

    // 5a. Round-trip unlit 2F save
    expect(saveRunState(f2Unlit, storage)).toEqual({ ok: true });
    const loadedUnlit = loadRunSave(storage);
    expect(loadedUnlit.status).toBe('ok');
    if (loadedUnlit.status === 'ok') {
      expect(stateHash(loadedUnlit.data.state)).toBe(stateHash(f2Unlit));
    }

    // 5b. Round-trip lit 2F save (WITH stele_brazier_ignited in lastEvents!)
    const positioned: RunState = {
      ...f2Unlit,
      dungeon: {
        ...f2Unlit.dungeon,
        playerPos: approach.from,
        encounters: f2Unlit.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const f2Lit = step(deepFreeze(positioned), { type: 'move', dir: approach.dir }, CONTENT_PACK);
    expect(f2Lit.lastEvents.some((ev) => ev.type === 'stele_brazier_ignited')).toBe(true);
    expect(saveRunState(f2Lit, storage)).toEqual({ ok: true });
    const loadedLit = loadRunSave(storage);
    expect(loadedLit.status).toBe('ok');
    if (loadedLit.status === 'ok') {
      expect(stateHash(loadedLit.data.state)).toBe(stateHash(f2Lit));
    }

    // 5c. Round-trip spent 2F save (after 6 ticks)
    let f2Spent = f2Lit;
    for (let i = 0; i < STELE_BRAZIER_DURATION_TURNS; i += 1) {
      f2Spent = step(deepFreeze(f2Spent), { type: 'wait' }, CONTENT_PACK);
    }
    expect(f2Spent.floorTheme?.steleBraziers?.find((b) => b.id === b0.id)?.state).toBe('spent');
    expect(saveRunState(f2Spent, storage)).toEqual({ ok: true });
    const loadedSpent = loadRunSave(storage);
    expect(loadedSpent.status).toBe('ok');
    if (loadedSpent.status === 'ok') {
      expect(stateHash(loadedSpent.data.state)).toBe(stateHash(f2Spent));
    }

    // 5d. Legacy 2F save WITHOUT steleBraziers MUST still load cleanly (100% backwards-compatible!)
    const legacy2FSave: RunState = {
      ...f2Unlit,
      floorTheme: {
        ruleId: 'stele_mist',
        turn: 0,
      },
    };
    expect(writeTampered(legacy2FSave).status).toBe('ok');

    // 5e. Reject tampered/corrupt brazier & event payloads
    const f1 = createRun(20260954, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    const wallIdx = f2Unlit.dungeon.tiles.findIndex((t) => t === 'wall');
    const wallPos: Point = {
      x: wallIdx % f2Unlit.dungeon.width,
      y: Math.floor(wallIdx / f2Unlit.dungeon.width),
    };
    const igniteEv = f2Lit.lastEvents.find((ev) => ev.type === 'stele_brazier_ignited')!;

    const tamperedCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'steleBraziers on 1F',
        state: { ...f1, floorTheme: { ...f1.floorTheme!, steleBraziers: [b0] } },
      },
      {
        label: 'steleBraziers non-array',
        state: { ...f2Unlit, floorTheme: { ...f2Unlit.floorTheme!, steleBraziers: {} } },
      },
      {
        label: 'steleBraziers > 3 (vision cheat)',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: Array.from({ length: 4 }, (_, i) => ({
              ...b0,
              id: `forged_b_${i}`,
            })),
          },
        },
      },
      {
        label: 'brazier with forged lightRadius = 10',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, lightRadius: 10 }],
          },
        },
      },
      {
        label: 'brazier with forged alertRadius = 0',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, alertRadius: 0 }],
          },
        },
      },
      {
        label: 'lit brazier with turnsRemaining = 99',
        state: {
          ...f2Lit,
          floorTheme: {
            ...f2Lit.floorTheme!,
            steleBraziers: f2Lit.floorTheme!.steleBraziers!.map((b) =>
              b.id === b0.id ? { ...b, state: 'lit' as const, turnsRemaining: 99 } : b,
            ),
          },
        },
      },
      {
        label: 'lit brazier with turnsRemaining = 0',
        state: {
          ...f2Lit,
          floorTheme: {
            ...f2Lit.floorTheme!,
            steleBraziers: f2Lit.floorTheme!.steleBraziers!.map((b) =>
              b.id === b0.id ? { ...b, state: 'lit' as const, turnsRemaining: 0 } : b,
            ),
          },
        },
      },
      {
        label: 'unlit brazier with turnsRemaining > 0',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, state: 'unlit' as const, turnsRemaining: 3 }],
          },
        },
      },
      {
        label: 'spent brazier with turnsRemaining > 0',
        state: {
          ...f2Spent,
          floorTheme: {
            ...f2Spent.floorTheme!,
            steleBraziers: f2Spent.floorTheme!.steleBraziers!.map((b) =>
              b.id === b0.id ? { ...b, state: 'spent' as const, turnsRemaining: 2 } : b,
            ),
          },
        },
      },
      {
        label: 'brazier placed on wall tile',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, pos: wallPos }],
          },
        },
      },
      {
        label: 'brazier with invalid state',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, state: 'burning' }],
          },
        },
      },
      {
        label: 'brazier with extra forged key',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [{ ...b0, extra: true }],
          },
        },
      },
      {
        label: 'duplicate brazier IDs',
        state: {
          ...f2Unlit,
          floorTheme: {
            ...f2Unlit.floorTheme!,
            steleBraziers: [b0, { ...b0 }],
          },
        },
      },
      {
        label: 'stele_brazier_ignited event on 1F',
        state: {
          ...f1,
          lastEvents: [igniteEv],
        },
      },
      {
        label: 'stele_brazier_ignited event with unknown alertedEncounterId',
        state: {
          ...f2Lit,
          lastEvents: [
            ...(f2Lit.lastEvents.filter((e) => e.type !== 'stele_brazier_ignited')),
            {
              ...(igniteEv as Extract<SimEvent, { readonly type: 'stele_brazier_ignited' }>),
              alertedEncounterIds: ['enc_forged_999'],
            },
          ],
        },
      },
    ];

    for (const tc of tamperedCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('6. Deterministic replay across ignition & 6-turn decay produces 100% bit-identical stateHash stream', () => {
    const runReplay = (): readonly string[] => {
      const f2 = create2FThemedRun(20260955);
      const b0 = f2.floorTheme!.steleBraziers![0]!;
      const approach = findAdjacentApproachTo(f2, b0.pos);
      let s: RunState = {
        ...f2,
        dungeon: {
          ...f2.dungeon,
          playerPos: approach.from,
          encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };
      const hashes: string[] = [stateHash(s)];
      s = step(deepFreeze(s), { type: 'move', dir: approach.dir }, CONTENT_PACK);
      hashes.push(stateHash(s));
      for (let i = 0; i < 6; i += 1) {
        s = step(deepFreeze(s), { type: 'wait' }, CONTENT_PACK);
        hashes.push(stateHash(s));
      }
      return hashes;
    };

    const traceA = runReplay();
    const traceB = runReplay();
    expect(traceA).toEqual(traceB);
    expect(new Set(traceA).size).toBe(traceA.length);
  });

  it('7. [R2 P1] enforces floorTheme.turn temporal bounds and unique lit turnsRemaining across steleBraziers in storage.ts', () => {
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

    // Find a 2F run with at least 2 braziers so we can test multi-brazier lit uniqueness + staggered ignitions
    let f2Multi: RunState | null = null;
    for (let seed = 20260960; seed < 20260990; seed += 1) {
      const candidate = create2FThemedRun(seed);
      if ((candidate.floorTheme?.steleBraziers?.length ?? 0) >= 2) {
        f2Multi = candidate;
        break;
      }
    }
    expect(f2Multi).not.toBeNull();
    const baseF2 = f2Multi!;
    const braziers = baseF2.floorTheme!.steleBraziers!;
    const b0 = braziers[0]!;
    const b1 = braziers[1]!;

    // 7a. Tampered temporal/uniqueness vectors MUST be rejected
    const badTemporalCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'Turn-0 lit brazier (all-lit cheat on floor entry)',
        state: {
          ...baseF2,
          floorTheme: {
            ...baseF2.floorTheme!,
            turn: 0,
            steleBraziers: braziers.map((b) => ({
              ...b,
              state: 'lit' as const,
              turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
            })),
          },
        },
      },
      {
        label: 'Lit brazier with turnsRemaining=4 at turn=2 (minTurnForLit=3 > 2)',
        state: {
          ...baseF2,
          stats: { ...baseF2.stats, stepsTaken: Math.max(baseF2.stats.stepsTaken, 2) },
          floorTheme: {
            ...baseF2.floorTheme!,
            turn: 2,
            steleBraziers: braziers.map((b, idx) =>
              idx === 0 ? { ...b, state: 'lit' as const, turnsRemaining: 4 } : b,
            ),
          },
        },
      },
      {
        label: 'Two lit braziers sharing identical turnsRemaining=6 at turn=2',
        state: {
          ...baseF2,
          stats: { ...baseF2.stats, stepsTaken: Math.max(baseF2.stats.stepsTaken, 2) },
          floorTheme: {
            ...baseF2.floorTheme!,
            turn: 2,
            steleBraziers: braziers.map((b, idx) =>
              idx < 2 ? { ...b, state: 'lit' as const, turnsRemaining: 6 } : b,
            ),
          },
        },
      },
      {
        label: 'Premature spent brazier at turn=0',
        state: {
          ...baseF2,
          floorTheme: {
            ...baseF2.floorTheme!,
            turn: 0,
            steleBraziers: braziers.map((b, idx) =>
              idx === 0 ? { ...b, state: 'spent' as const, turnsRemaining: 0 } : b,
            ),
          },
        },
      },
      {
        label: 'Premature spent brazier at turn=6 (must be >= 7)',
        state: {
          ...baseF2,
          stats: { ...baseF2.stats, stepsTaken: Math.max(baseF2.stats.stepsTaken, 6) },
          floorTheme: {
            ...baseF2.floorTheme!,
            turn: 6,
            steleBraziers: braziers.map((b, idx) =>
              idx === 0 ? { ...b, state: 'spent' as const, turnsRemaining: 0 } : b,
            ),
          },
        },
      },
    ];

    for (const tc of badTemporalCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // 7b. Positive controls: consecutive-turn staggered ignitions (turnsRemaining 5 & 6 at turn >= 2) AND spent at turn=7 load OK!
    const validStaggeredLit: RunState = {
      ...baseF2,
      stats: { ...baseF2.stats, stepsTaken: Math.max(baseF2.stats.stepsTaken, 2) },
      floorTheme: {
        ...baseF2.floorTheme!,
        turn: 2,
        steleBraziers: braziers.map((b) =>
          b.id === b0.id
            ? { ...b, state: 'lit' as const, turnsRemaining: 5 }
            : b.id === b1.id
              ? { ...b, state: 'lit' as const, turnsRemaining: 6 }
              : b,
        ),
      },
    };
    expect(writeTampered(validStaggeredLit).status, 'valid staggered lit braziers at turn=2').toBe('ok');

    const validSpentTurn7: RunState = {
      ...baseF2,
      stats: { ...baseF2.stats, stepsTaken: Math.max(baseF2.stats.stepsTaken, 7) },
      floorTheme: {
        ...baseF2.floorTheme!,
        turn: 7,
        steleBraziers: braziers.map((b) =>
          b.id === b0.id ? { ...b, state: 'spent' as const, turnsRemaining: 0 } : b,
        ),
      },
    };
    expect(writeTampered(validSpentTurn7).status, 'valid spent brazier at turn=7').toBe('ok');
  });

  it('8. [R2 P2] preserves lit Stele Mist-Brazier visibility after an instant battle-start Elite Trial victory awarding a vision-modifying relic', () => {
    // Find a 2F floor with both a Stele Mist-Brazier and an Elite Trial far enough apart that brazier FOV illuminates tiles outside player's boosted radius-6 FOV.
    let chosenState: RunState | null = null;
    let chosenBrazier: SteleBrazierNode | null = null;
    let chosenTrialId: string | null = null;

    for (let seed = 20260970; seed < 20261030 && chosenState === null; seed += 1) {
      const f2 = create2FThemedRun(seed, { battleRewardMode: false });
      const braziers = f2.floorTheme?.steleBraziers ?? [];
      const trials = f2.dungeon.eliteTrials ?? [];
      for (const trial of trials) {
        if (trial.resolved) continue;
        for (const b of braziers) {
          const dist = Math.abs(b.pos.x - trial.pos.x) + Math.abs(b.pos.y - trial.pos.y);
          if (dist >= 8) {
            chosenState = f2;
            chosenBrazier = b;
            chosenTrialId = trial.id;
            break;
          }
        }
        if (chosenState !== null) break;
      }
    }
    expect(chosenState).not.toBeNull();
    expect(chosenBrazier).not.toBeNull();
    expect(chosenTrialId).not.toBeNull();

    const baseF2 = chosenState!;
    const brazier = chosenBrazier!;
    const trial = baseF2.dungeon.eliteTrials!.find((t) => t.id === chosenTrialId)!;

    // Craft a custom content pack with an on_enter instant-KO skill and a single rare +1 vision relic so resolveEliteTrialVictoryRewards MUST award it!
    const customVisionRelic = {
      ...CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern')!,
      id: 'relic_r95_rare_sight',
      rarity: 'rare' as const,
      dungeonMod: { visionRadiusDelta: 1 },
    };
    const instantKoSkill = {
      ...CONTENT_PACK.skills[0]!,
      id: 'skill_r95_instant_enter_ko',
      trigger: 'on_enter' as const,
      target: 'enemy_all' as const,
      effect: 'damage' as const,
      power: 9999,
      cost: { type: 'none' as const, amount: 0 },
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, instantKoSkill],
      relics: [customVisionRelic],
    };

    // Place player on the Elite Trial with pendingEliteTrialId, a lit brazier far away (turnsRemaining = 4), and instant-KO on_enter passive
    const litBraziers: readonly SteleBrazierNode[] = baseF2.floorTheme!.steleBraziers!.map((b) =>
      b.id === brazier.id ? { ...b, state: 'lit' as const, turnsRemaining: 4 } : b,
    );
    const activeLeader = {
      ...baseF2.party.members[baseF2.party.activeIndex]!,
      atk: 500,
      skillIds: [instantKoSkill.id],
    };
    const readyState: RunState = deepFreeze({
      ...baseF2,
      battleRewardMode: undefined,
      pendingEliteTrialId: trial.id,
      relics: [],
      party: {
        ...baseF2.party,
        members: baseF2.party.members.map((m, idx) =>
          idx === baseF2.party.activeIndex ? activeLeader : m,
        ),
      },
      dungeon: {
        ...baseF2.dungeon,
        playerPos: { ...trial.pos },
        visionRadius: 5,
        eliteTrials: baseF2.dungeon.eliteTrials!.map((t) =>
          t.id === trial.id ? { ...t, rewardKind: 'rare_relic' as const, resolved: false } : t,
        ),
      },
      floorTheme: {
        ruleId: 'stele_mist',
        turn: 3,
        steleBraziers: litBraziers,
      },
    });

    const afterTrial = step(
      readyState,
      { type: 'choose_elite_trial', choice: 'accept' },
      customPack,
    );

    // Confirm instant battle-start victory occurred (returned straight to explore with +1 battle won and visionRadius bumped 5 -> 6)
    expect(afterTrial.phase).toBe('explore');
    expect(afterTrial.battle).toBeNull();
    expect(afterTrial.stats.battlesWon).toBe(readyState.stats.battlesWon + 1);
    expect(afterTrial.relics.some((r) => r.id === customVisionRelic.id)).toBe(true);
    expect(afterTrial.dungeon.visionRadius).toBe(6);

    // Crucial [P2] check: lit brazier's own tile (far beyond player's radius 6) MUST still be visible!
    const playerOnlyVis = computeVisible(
      afterTrial.dungeon.width,
      afterTrial.dungeon.height,
      afterTrial.dungeon.tiles,
      afterTrial.dungeon.playerPos,
      afterTrial.dungeon.visionRadius,
    );
    const brazierIdx = brazier.pos.y * afterTrial.dungeon.width + brazier.pos.x;
    expect(playerOnlyVis[brazierIdx]).toBe(false);
    expect(afterTrial.dungeon.visible[brazierIdx]).toBe(true);
    expect(afterTrial.dungeon.explored[brazierIdx]).toBe(true);
  });
});
