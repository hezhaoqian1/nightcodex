import { afterEach, describe, expect, it, vi } from 'vitest';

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
import { ExploreScene } from '../src/scenes/ExploreScene';
import { interpolateStepGlide } from '../src/scenes/sceneHelpers';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  type DungeonFloor,
  type Input,
  type Point,
  type Room,
  type RunState,
  type TileKind,
} from '../src/sim/index';

interface ExploreSceneGlideTestAccess {
  runState: RunState | null;
  playerGlideFrom: { x: number; y: number } | null;
  playerGlideTo: Point | null;
  playerGlideElapsedSec: number;
  playerGlideDurationSec: number;
  playerGlideLinear: boolean;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: string }>;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  getCurrentPlayerVisualPos(fallback: Point): { x: number; y: number };
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: null,
    glideCarryoverSec?: number,
  ): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  dispose(): void;
}

const PLAYER_STEP_GLIDE_SEC = 0.14;

function makeKeyEvent(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    repeat,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function buildCorridorRunState(options: {
  readonly width: number;
  readonly height: number;
  readonly walkableTiles: readonly Point[];
  readonly playerPos: Point;
  readonly floor?: number;
}): RunState {
  const base = createRun(9904, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
  });
  const { width, height, walkableTiles, playerPos } = options;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (const pt of walkableTiles) {
    tiles[pt.y * width + pt.x] = 'floor';
  }
  const stairsPos = walkableTiles[walkableTiles.length - 1] ?? playerPos;
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { ...playerPos },
    kind: 'spawn',
  };
  const floor: DungeonFloor = {
    width,
    height,
    floorIndex: options.floor ?? 2,
    isBossFloor: false,
    stairsUnlocked: false,
    visionRadius: 6,
    tiles,
    rooms: [room],
    playerPos: { ...playerPos },
    stairsPos: { ...stairsPos },
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    encounters: [],
    explored: new Array(width * height).fill(true),
    visible: new Array(width * height).fill(true),
  };
  updateFloorVisibility(floor);
  return {
    ...base,
    floor: options.floor ?? 2,
    phase: 'explore',
    dungeon: floor,
    battle: null,
    pendingShrineOffer: null,
    pendingBattleReward: undefined,
    pendingSanctuaryId: undefined,
    pendingVaultId: undefined,
    pendingAltarId: undefined,
    pendingEliteTrialId: undefined,
  };
}

describe('[R99-Play-4] Player step glide rubber-band lag & diagonal wall-clip guard', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  function installMinimalWindow(search = '?new=1&seed=99'): void {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      location: { search },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
    if (origHTMLElement === undefined) {
      delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    } else {
      (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    }
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  it('prevents multi-tile rubber-band lag and diagonal wall-clipping during rapid multi-tap 2F corridor traversal from (13,12) to (7,9)', () => {
    installMinimalWindow();
    const scene = new ExploreScene() as unknown as ExploreSceneGlideTestAccess;
    try {
      // Exact 2F winding corridor geometry: (13,12) -> (9,12) -> (9,10) -> (8,10) -> (8,9) -> (7,9)
      // Every off-corridor tile (including corner walls (12,11), (11,11), (10,11), (10,10), (9,9)) is solid wall!
      const corridor: Point[] = [
        { x: 13, y: 12 },
        { x: 12, y: 12 },
        { x: 11, y: 12 },
        { x: 10, y: 12 },
        { x: 9, y: 12 },
        { x: 9, y: 11 },
        { x: 9, y: 10 },
        { x: 8, y: 10 },
        { x: 8, y: 9 },
        { x: 7, y: 9 },
      ];
      const walkableSet = new Set(corridor.map((p) => `${p.x},${p.y}`));
      scene.runState = buildCorridorRunState({
        width: 18,
        height: 16,
        walkableTiles: corridor,
        playerPos: { x: 13, y: 12 },
        floor: 2,
      });
      scene.refreshViewModel();

      const steps: Array<{ readonly code: string; readonly expected: Point }> = [
        { code: 'ArrowLeft', expected: { x: 12, y: 12 } },
        { code: 'ArrowLeft', expected: { x: 11, y: 12 } },
        { code: 'ArrowLeft', expected: { x: 10, y: 12 } },
        { code: 'ArrowLeft', expected: { x: 9, y: 12 } },
        { code: 'ArrowUp', expected: { x: 9, y: 11 } },
        { code: 'ArrowUp', expected: { x: 9, y: 10 } },
        { code: 'ArrowLeft', expected: { x: 8, y: 10 } },
        { code: 'ArrowUp', expected: { x: 8, y: 9 } },
        { code: 'ArrowLeft', expected: { x: 7, y: 9 } },
      ];

      let simTimeMs = 1000;
      let maxObservedLagTiles = 0;
      let maxObservedDurationSec = 0;

      for (const step of steps) {
        scene.onKeyDown(makeKeyEvent(step.code, false));
        expect(scene.runState!.dungeon.playerPos).toEqual(step.expected);

        const from = scene.playerGlideFrom;
        const to = scene.playerGlideTo;
        expect(from).not.toBeNull();
        expect(to).toEqual(step.expected);

        // Glide duration must NEVER grow unboundedly with multi-tile lag
        maxObservedDurationSec = Math.max(maxObservedDurationSec, scene.playerGlideDurationSec);
        expect(scene.playerGlideDurationSec).toBeLessThanOrEqual(PLAYER_STEP_GLIDE_SEC * 2 + 1e-6);

        // Every point sampled along [from -> to] MUST stay strictly on walkable corridor tiles (0 wall clipping!)
        for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
          const sx = from!.x + (to!.x - from!.x) * frac;
          const sy = from!.y + (to!.y - from!.y) * frac;
          const cellX = Math.round(sx);
          const cellY = Math.round(sy);
          expect(
            walkableSet.has(`${cellX},${cellY}`),
            `glide sample (${sx.toFixed(2)}, ${sy.toFixed(2)}) rounded to wall (${cellX},${cellY}) on step to (${step.expected.x},${step.expected.y})`,
          ).toBe(true);
          // Must also remain strictly axis-aligned (either sx === to.x or sy === to.y)
          const offAxis = Math.min(Math.abs(sx - to!.x), Math.abs(sy - to!.y));
          expect(offAxis).toBeLessThanOrEqual(1e-4);
        }

        // Advance ~33ms (2 frames @ 60Hz) and release before next rapid tap
        scene.update(simTimeMs, 16.67);
        simTimeMs += 16.67;
        scene.update(simTimeMs, 16.67);
        simTimeMs += 16.67;
        scene.onKeyUp(makeKeyEvent(step.code, false));

        const vis = scene.getCurrentPlayerVisualPos(scene.runState!.dungeon.playerPos);
        const lag = Math.hypot(
          scene.runState!.dungeon.playerPos.x - vis.x,
          scene.runState!.dungeon.playerPos.y - vis.y,
        );
        maxObservedLagTiles = Math.max(maxObservedLagTiles, lag);
      }

      // Upon landing on (7,9), visual renderPos must be on the actual stepped edge (8,9)->(7,9)
      // with <= 1.0 tile distance and <= PLAYER_STEP_GLIDE_SEC catch-up (never drifting 5-6 tiles from (13,12)!)
      expect(scene.playerGlideFrom).toEqual({ x: 8, y: 9 });
      expect(scene.playerGlideTo).toEqual({ x: 7, y: 9 });
      expect(scene.playerGlideDurationSec).toBeLessThanOrEqual(PLAYER_STEP_GLIDE_SEC + 1e-6);
      expect(maxObservedLagTiles).toBeLessThanOrEqual(2.0);
      expect(maxObservedDurationSec).toBeLessThanOrEqual(PLAYER_STEP_GLIDE_SEC * 2 + 1e-6);
    } finally {
      scene.dispose();
    }
  });

  it('snaps corner-turn mid-glide origin to prevPos so L-bend turns never cut diagonally across corner walls', () => {
    installMinimalWindow();
    const scene = new ExploreScene() as unknown as ExploreSceneGlideTestAccess;
    try {
      // L-bend: (6,5) -> (5,5) -> (5,4), with solid wall at (6,4)
      scene.runState = buildCorridorRunState({
        width: 10,
        height: 10,
        walkableTiles: [
          { x: 6, y: 5 },
          { x: 5, y: 5 },
          { x: 5, y: 4 },
        ],
        playerPos: { x: 6, y: 5 },
      });
      scene.refreshViewModel();

      // Step Left (6,5) -> (5,5), advance only 2 frames (mid-glide at x ≈ 5.76)
      scene.onKeyDown(makeKeyEvent('ArrowLeft', false));
      scene.update(1016.67, 16.67);
      scene.update(1033.34, 16.67);
      scene.onKeyUp(makeKeyEvent('ArrowLeft', false));

      const midLeft = scene.getCurrentPlayerVisualPos(scene.runState!.dungeon.playerPos);
      expect(midLeft.x).toBeGreaterThan(5.5);
      expect(midLeft.y).toBeCloseTo(5, 5);

      // Immediately turn Up (5,5) -> (5,4) mid-glide
      scene.onKeyDown(makeKeyEvent('ArrowUp', false));
      expect(scene.runState!.dungeon.playerPos).toEqual({ x: 5, y: 4 });
      expect(scene.playerGlideFrom).toEqual({ x: 5, y: 5 });
      expect(scene.playerGlideTo).toEqual({ x: 5, y: 4 });
      expect(scene.playerGlideDurationSec).toBeCloseTo(PLAYER_STEP_GLIDE_SEC, 6);

      // Midpoint of the Up glide stays strictly on x === 5 (zero diagonal cut toward wall (6,4))
      scene.update(1103.34, 50);
      const midUp = scene.getCurrentPlayerVisualPos(scene.runState!.dungeon.playerPos);
      expect(midUp.x).toBeCloseTo(5, 5);
      expect(midUp.y).toBeGreaterThan(4);
      expect(midUp.y).toBeLessThan(5);
      scene.onKeyUp(makeKeyEvent('ArrowUp', false));
    } finally {
      scene.dispose();
    }
  });

  it('bounds rapid straight-line multi-tap bursts to <= 1 tile lag and <= PLAYER_STEP_GLIDE_SEC duration from tap 3 onward', () => {
    installMinimalWindow();
    const scene = new ExploreScene() as unknown as ExploreSceneGlideTestAccess;
    try {
      const straightCorridor: Point[] = [];
      for (let x = 5; x <= 15; x += 1) {
        straightCorridor.push({ x, y: 5 });
      }
      scene.runState = buildCorridorRunState({
        width: 18,
        height: 10,
        walkableTiles: straightCorridor,
        playerPos: { x: 15, y: 5 },
      });
      scene.refreshViewModel();

      let simTimeMs = 1000;
      for (let tap = 1; tap <= 8; tap += 1) {
        scene.onKeyDown(makeKeyEvent('ArrowLeft', false));
        expect(scene.runState!.dungeon.playerPos).toEqual({ x: 15 - tap, y: 5 });

        if (tap >= 3) {
          // Rapid burst must snap glide origin to prevPos and cap duration to PLAYER_STEP_GLIDE_SEC
          expect(scene.playerGlideFrom).toEqual({ x: 16 - tap, y: 5 });
          expect(scene.playerGlideTo).toEqual({ x: 15 - tap, y: 5 });
          expect(scene.playerGlideDurationSec).toBeLessThanOrEqual(PLAYER_STEP_GLIDE_SEC + 1e-6);
        }

        scene.update(simTimeMs, 16.67);
        simTimeMs += 16.67;
        scene.update(simTimeMs, 16.67);
        simTimeMs += 16.67;
        scene.onKeyUp(makeKeyEvent('ArrowLeft', false));
      }

      // Final visual lag after 8 rapid taps must be < 1.0 tile (snappy catch-up, never 5+ tiles behind)
      const finalVis = scene.getCurrentPlayerVisualPos(scene.runState!.dungeon.playerPos);
      const finalLag = Math.hypot(
        scene.runState!.dungeon.playerPos.x - finalVis.x,
        scene.runState!.dungeon.playerPos.y - finalVis.y,
      );
      expect(finalLag).toBeLessThan(1.0);
    } finally {
      scene.dispose();
    }
  });

  it('preserves normal single-tile stepping, reverse mid-glide, teleport/floor instant snap, stale glide mismatch guard, reduced-motion snap, and bare prototype stub safety', () => {
    installMinimalWindow();
    const scene = new ExploreScene() as unknown as ExploreSceneGlideTestAccess;
    try {
      const corridor: Point[] = [];
      for (let x = 2; x <= 14; x += 1) {
        corridor.push({ x, y: 5 });
      }
      corridor.push({ x: 12, y: 9 });
      const baseState = buildCorridorRunState({
        width: 16,
        height: 12,
        walkableTiles: corridor,
        playerPos: { x: 5, y: 5 },
      });
      scene.runState = baseState;
      scene.refreshViewModel();

      // 1. Normal single-tile step from rest (segDist === 1 untouched)
      const stepRightState: RunState = {
        ...baseState,
        tick: baseState.tick + 1,
        dungeon: { ...baseState.dungeon, playerPos: { x: 6, y: 5 } },
      };
      scene.heldMoveDirs = [];
      scene.updatePresentationState({ type: 'move', dir: 'right' }, baseState, stepRightState, null, 0);
      expect(scene.playerGlideFrom).toEqual({ x: 5, y: 5 });
      expect(scene.playerGlideTo).toEqual({ x: 6, y: 5 });
      expect(scene.playerGlideDurationSec).toBe(PLAYER_STEP_GLIDE_SEC);
      expect(scene.playerGlideLinear).toBe(false);

      // 2. Reverse mid-glide along same edge (segDist < 1 untouched)
      scene.playerGlideLinear = true;
      scene.playerGlideElapsedSec = PLAYER_STEP_GLIDE_SEC * 0.3; // visual at (5.3, 5)
      const reverseBackState: RunState = {
        ...stepRightState,
        tick: stepRightState.tick + 1,
        dungeon: { ...stepRightState.dungeon, playerPos: { x: 5, y: 5 } },
      };
      scene.updatePresentationState({ type: 'move', dir: 'left' }, stepRightState, reverseBackState, null, 0);
      expect(scene.playerGlideFrom!.x).toBeCloseTo(5.3, 5);
      expect(scene.playerGlideFrom!.y).toBeCloseTo(5, 5);
      expect(scene.playerGlideTo).toEqual({ x: 5, y: 5 });
      expect(scene.playerGlideDurationSec).toBe(PLAYER_STEP_GLIDE_SEC);

      // 3. Teleport / non-adjacent jump (Manhattan > 1) snaps cleanly with zero glide across walls
      const teleportedState: RunState = {
        ...reverseBackState,
        tick: reverseBackState.tick + 1,
        dungeon: { ...reverseBackState.dungeon, playerPos: { x: 12, y: 9 } },
      };
      scene.updatePresentationState({ type: 'move', dir: 'right' }, reverseBackState, teleportedState, null, 0);
      expect(scene.playerGlideFrom).toBeNull();
      expect(scene.playerGlideTo).toBeNull();
      expect(scene.getCurrentPlayerVisualPos({ x: 12, y: 9 })).toEqual({ x: 12, y: 9 });

      // 4. Floor transition snaps cleanly
      scene.playerGlideFrom = { x: 5, y: 5 };
      scene.playerGlideTo = { x: 6, y: 5 };
      const nextFloorState: RunState = {
        ...stepRightState,
        floor: stepRightState.floor + 1,
        dungeon: { ...stepRightState.dungeon, floorIndex: stepRightState.dungeon.floorIndex + 1, playerPos: { x: 3, y: 5 } },
      };
      scene.updatePresentationState({ type: 'descend' }, stepRightState, nextFloorState, null, 0);
      expect(scene.playerGlideFrom).toBeNull();
      expect(scene.playerGlideTo).toBeNull();

      // 5. Stale mismatched playerGlideTo (e.g. (2,1) when stepping (10,5) -> (11,5)) must NOT rubber-band from (1,1)!
      scene.playerGlideFrom = { x: 1, y: 1 };
      scene.playerGlideTo = { x: 2, y: 1 };
      scene.playerGlideElapsedSec = 0.02;
      scene.playerGlideDurationSec = PLAYER_STEP_GLIDE_SEC;
      const atTenState: RunState = {
        ...baseState,
        dungeon: { ...baseState.dungeon, playerPos: { x: 10, y: 5 } },
      };
      const atElevenState: RunState = {
        ...atTenState,
        tick: atTenState.tick + 1,
        dungeon: { ...atTenState.dungeon, playerPos: { x: 11, y: 5 } },
      };
      scene.updatePresentationState({ type: 'move', dir: 'right' }, atTenState, atElevenState, null, 0);
      expect(scene.playerGlideFrom).toEqual({ x: 10, y: 5 });
      expect(scene.playerGlideTo).toEqual({ x: 11, y: 5 });
      expect(scene.playerGlideDurationSec).toBe(PLAYER_STEP_GLIDE_SEC);

      // 6. Reduced-motion instant snap helper preserved
      expect(interpolateStepGlide({ x: 5, y: 5 }, { x: 6, y: 5 }, 0.02, PLAYER_STEP_GLIDE_SEC, true)).toEqual({
        x: 6,
        y: 5,
      });

      // 7. Bare Object.create(ExploreScene.prototype) stub safety
      const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneGlideTestAccess;
      expect(() => bareStub.getCurrentPlayerVisualPos({ x: 3, y: 4 })).not.toThrow();
      expect(bareStub.getCurrentPlayerVisualPos({ x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
    } finally {
      scene.dispose();
    }
  });
});
