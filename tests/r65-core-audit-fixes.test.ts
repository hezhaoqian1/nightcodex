import fs from 'node:fs';
import path from 'node:path';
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
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ExploreScene, resolveBackRowSnipeKeys } from '../src/scenes/ExploreScene';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type CodexSnapshot,
  type Direction,
  type DungeonFloor,
  type Input,
  type Point,
  type RngState,
  type RunState,
  type RunStats,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, EnemyIntentView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface FakeCanvas {
  width: number;
  height: number;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface ExploreSceneR65Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh: () => void } | null;
  stageDungeonView: unknown;
  baseCampOpen: boolean;
  settlementBackdropCanvas: HTMLCanvasElement | null;
  settlementBackdropKey: string;
  cachedFallbackTurnOrderBattle: BattleView | null;
  cachedFallbackTurnOrder: readonly unknown[];
  cachedEncounterSpritesVm: UiViewModel | null;
  cachedEncounterSpritesRunState: RunState | null;
  cachedRoamerScoutVm: UiViewModel | null;
  cachedRoamerScoutRunState: RunState | null;
  lastDungeonSource: UiViewModel['dungeon'] | null;
  lastFloorThemeSource: unknown;
  lastSecretRoomsSource: readonly unknown[] | undefined;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  chasingTrails: Map<string, unknown>;
  pactedEncounterIds: Set<string>;
  encounterGlides: Map<string, unknown>;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  backFoeMiniLayoutCtx: CanvasRenderingContext2D | null;
  backFoeMiniLayoutCache: Map<string, unknown>;
  backFoeMiniFastCache: WeakMap<UnitView, { ctx: CanvasRenderingContext2D }>;
  backFoeDeadPlateCache: WeakMap<UnitView, { ctx: CanvasRenderingContext2D }>;
  resolveSelectedTargetIndex(battle: BattleView | null): number;
  cycleBattleTarget(): void;
  hitTestStageBackAllyPartyIndex(stageX: number, stageY: number, battle: BattleView): number | null;
  drawBackFoeMiniPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    pos: { readonly x: number; readonly y: number },
    intent: EnemyIntentView | null,
    isSelectedTarget: boolean,
    isFrontCleared?: boolean,
    backSnipe?: boolean | readonly string[],
    hostility?: number | null,
    isWarmup?: boolean,
  ): void;
  renderSettlementStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: unknown,
    isWarmup?: boolean,
  ): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
  ): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  refreshViewModel(): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function createNoopCanvasContext(): CanvasRenderingContext2D {
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const ctx = {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function createFakeCanvas(width = 0, height = 0): FakeCanvas {
  const ctx = createNoopCanvasContext();
  return {
    width,
    height,
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
  };
}

const origDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');

function installMinimalCanvasDocument(): { readonly created: FakeCanvas[]; readonly restore: () => void } {
  const created: FakeCanvas[] = [];
  const fakeDoc = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag: string) => {
      const c = createFakeCanvas(0, 0);
      if (tag.toLowerCase() === 'canvas') {
        created.push(c);
      }
      return c;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: fakeDoc,
  });
  return {
    created,
    restore: () => {
      if (origDocumentDesc !== undefined) {
        Object.defineProperty(globalThis, 'document', origDocumentDesc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

let activeDocRestore: (() => void) | null = null;

afterEach(() => {
  if (activeDocRestore !== null) {
    activeDocRestore();
    activeDocRestore = null;
  }
});

function findAdjacentMoveToTarget(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const c of candidates) {
    const x = target.x + c.dx;
    const y = target.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: c.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterFirstBattle(seed = 65001): RunState {
  const run = createRun(seed, {
    starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    secretRoomMode: true,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const adjacentState: RunState = {
    ...run,
    dungeon: {
      ...run.dungeon,
      playerPos: from,
    },
  };
  const battleState = step(adjacentState, { type: 'move', dir }, CONTENT_PACK);
  expect(battleState.phase).toBe('battle');
  expect(battleState.battle).not.toBeNull();
  return battleState;
}

function makePactReadyBattle(battleState: RunState): RunState {
  const battle = battleState.battle!;
  const enemies = battle.enemies.map((e, idx) =>
    idx === 0
      ? {
          ...e,
          hp: 1,
          shield: 0,
          weakness: 3,
        }
      : { ...e, hp: 0, shield: 0 },
  );
  return {
    ...battleState,
    battle: {
      ...battle,
      enemies,
      enemyShieldBroken: true,
      enemyAdvantageHits: 5,
      brokenEnemyUids: [enemies[0]!.uid],
      enemyAdvantageHitsByUid: { [enemies[0]!.uid]: 5 },
      pactTargetUid: enemies[0]!.uid,
    },
  };
}

function createHeadlessExploreScene(initialState: RunState): ExploreSceneR65Access {
  const scene = new ExploreScene();
  const access = scene as unknown as ExploreSceneR65Access & { persistRun: boolean };
  access.persistRun = false;
  access.runState = initialState;
  access.currentVm = projectRunStateToViewModel(initialState, { content: CONTENT_PACK });
  access.stageCtx = createNoopCanvasContext();
  access.stageTexture = { refresh: () => {} };
  access.refreshViewModel();
  return access;
}

// =============================================================================
// [R65-4][P1] Null/Non-Object battle.skillCooldowns & Missing Nested RunState
// =============================================================================

describe('[R65-4][P1] Null/non-object battle.skillCooldowns & malformed nested RunState guards', () => {
  it('handles null, undefined, primitive, and array battle.skillCooldowns across use_skill, switch_active, and attempt_pact without throwing', () => {
    const battleState = enterFirstBattle(65004);
    const badCooldownValues: readonly unknown[] = [null, undefined, 42, 'corrupted', ['bad']];

    for (const badCooldowns of badCooldownValues) {
      const corruptedBattle: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          skillCooldowns: badCooldowns as unknown as BattleState['skillCooldowns'],
        },
      };

      // 1. use_skill (both basic skillIndex 0 and cooldown skillIndex 2 when charged)
      const afterBasicSkill = step(corruptedBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterBasicSkill.tick).toBe(corruptedBattle.tick + 1);
      if (afterBasicSkill.battle !== null) {
        expect(afterBasicSkill.battle.skillCooldowns).toBeTypeOf('object');
        expect(afterBasicSkill.battle.skillCooldowns).not.toBeNull();
        expect(Array.isArray(afterBasicSkill.battle.skillCooldowns)).toBe(false);
      }

      // 1b. use_skill with a cooldown skill (corrode_moss skillIndex 2 = uni_moss_dew, cooldown: 2)
      const chargedCorrupted: RunState = {
        ...corruptedBattle,
        party: {
          ...corruptedBattle.party,
          members: corruptedBattle.party.members.map((m, idx) =>
            idx === corruptedBattle.party.activeIndex ? { ...m, charge: m.maxCharge } : m,
          ),
        },
      };
      const afterCdSkill = step(chargedCorrupted, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
      expect(afterCdSkill.tick).toBe(chargedCorrupted.tick + 1);
      if (afterCdSkill.battle !== null) {
        expect(afterCdSkill.battle.skillCooldowns).toBeTypeOf('object');
        expect(afterCdSkill.battle.skillCooldowns).not.toBeNull();
        const activeUid = chargedCorrupted.party.members[chargedCorrupted.party.activeIndex]!.uid;
        expect(afterCdSkill.battle.skillCooldowns[`${activeUid}:uni_moss_dew`]).toBeGreaterThan(0);
      }

      // 2. switch_active (living active -> battle turn switch)
      const afterSwitch = step(corruptedBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterSwitch.tick).toBe(corruptedBattle.tick + 1);
      expect(afterSwitch.party.activeIndex).toBe(1);
      if (afterSwitch.battle !== null) {
        expect(afterSwitch.battle.skillCooldowns).toBeTypeOf('object');
        expect(afterSwitch.battle.skillCooldowns).not.toBeNull();
      }

      // 2b. switch_active (fainted active -> forced switch path calling buildEnemyIntents)
      const faintedActiveCorrupted: RunState = {
        ...corruptedBattle,
        party: {
          ...corruptedBattle.party,
          members: corruptedBattle.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      const afterForcedSwitch = step(
        faintedActiveCorrupted,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(afterForcedSwitch.tick).toBe(faintedActiveCorrupted.tick + 1);
      expect(afterForcedSwitch.party.activeIndex).toBe(1);

      // 3. attempt_pact (condition met so resolveSpeedOrderedBattleTurn runs)
      const pactReady = makePactReadyBattle(corruptedBattle);
      const afterPact = step(pactReady, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(afterPact.tick).toBe(pactReady.tick + 1);
      expect(afterPact.lastEvents.some((ev) => ev.type === 'pact_resolved')).toBe(true);
    }
  });

  it('guards missing/null/malformed state.codex on restart and rebuilds a valid CodexSnapshot', () => {
    const base = createRun(65010, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const badCodexCases: readonly unknown[] = [
      null,
      undefined,
      'invalid_codex',
      { entries: null, pactedSpeciesCount: 5, totalSpeciesCount: 24, globalBonusBp: 200 },
      { entries: [], pactedSpeciesCount: 0, totalSpeciesCount: 24, globalBonusBp: 0 },
    ];

    for (const badCodex of badCodexCases) {
      const brokenState: RunState = {
        ...base,
        codex: badCodex as unknown as CodexSnapshot,
      };
      const restarted = step(brokenState, { type: 'restart', seed: 65011 }, CONTENT_PACK);
      expect(restarted.phase).toBe('explore');
      expect(restarted.seed).toBe(65011);
      expect(restarted.lastEvents[0]?.type).toBe('run_restarted');
      expect(restarted.codex).toBeDefined();
      expect(restarted.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(restarted.codex.pactedSpeciesCount).toBeGreaterThanOrEqual(1);
      expect(restarted.codex.entries.echo_eave?.pactedCount).toBe(1);

      // Also verify restart without ContentPack falls back cleanly
      const restartedNoPack = step(brokenState, { type: 'restart', seed: 65012 });
      expect(restartedNoPack.phase).toBe('explore');
      expect(restartedNoPack.codex.totalSpeciesCount).toBeGreaterThan(0);
      expect(restartedNoPack.codex.pactedSpeciesCount).toBeGreaterThanOrEqual(1);
    }
  });

  it('guards missing/malformed dungeon, playerPos, stairsPos, stats, rngState, and codex at step() entry without throwing', () => {
    const base = createRun(65020, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // Null/undefined top-level state
    expect(step(null as unknown as RunState, { type: 'wait' }, CONTENT_PACK)).toBeNull();
    expect(step(undefined as unknown as RunState, { type: 'wait' }, CONTENT_PACK)).toBeUndefined();

    // Missing/null dungeon
    const nullDungeon: RunState = { ...base, dungeon: null as unknown as DungeonFloor };
    expect(step(nullDungeon, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(nullDungeon);
    expect(step(nullDungeon, { type: 'wait' }, CONTENT_PACK)).toBe(nullDungeon);
    expect(step(nullDungeon, { type: 'interact' }, CONTENT_PACK)).toBe(nullDungeon);
    expect(step(nullDungeon, { type: 'descend' }, CONTENT_PACK)).toBe(nullDungeon);

    // Missing/malformed dungeon.playerPos
    const nullPlayerPos: RunState = {
      ...base,
      dungeon: { ...base.dungeon, playerPos: null as unknown as Point },
    };
    expect(step(nullPlayerPos, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(nullPlayerPos);
    expect(step(nullPlayerPos, { type: 'interact' }, CONTENT_PACK)).toBe(nullPlayerPos);
    expect(step(nullPlayerPos, { type: 'descend' }, CONTENT_PACK)).toBe(nullPlayerPos);

    const nanPlayerPos: RunState = {
      ...base,
      dungeon: { ...base.dungeon, playerPos: { x: Number.NaN, y: 1 } },
    };
    expect(step(nanPlayerPos, { type: 'move', dir: 'up' }, CONTENT_PACK)).toBe(nanPlayerPos);

    // Missing/malformed dungeon.stairsPos
    const nullStairsPos: RunState = {
      ...base,
      dungeon: { ...base.dungeon, stairsPos: null as unknown as Point },
    };
    expect(step(nullStairsPos, { type: 'descend' }, CONTENT_PACK)).toBe(nullStairsPos);
    expect(step(nullStairsPos, { type: 'interact' }, CONTENT_PACK)).toBe(nullStairsPos);

    // Missing/null stats
    const nullStats: RunState = { ...base, stats: null as unknown as RunStats };
    expect(step(nullStats, { type: 'wait' }, CONTENT_PACK)).toBe(nullStats);
    expect(step(nullStats, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(nullStats);

    // Missing/malformed/all-zero/non-finite rngState
    const badRngStates: readonly unknown[] = [
      null,
      undefined,
      [0, 0, 0, 0],
      [Number.NaN, 1, 2, 3],
      [Number.POSITIVE_INFINITY, 1, 2, 3],
      [1, 2],
      'not-an-array',
    ];
    for (const badRng of badRngStates) {
      const brokenRng: RunState = { ...base, rngState: badRng as unknown as RngState };
      expect(step(brokenRng, { type: 'wait' }, CONTENT_PACK)).toBe(brokenRng);
      expect(step(brokenRng, { type: 'move', dir: 'right' }, CONTENT_PACK)).toBe(brokenRng);
      expect(step(brokenRng, { type: 'restart' }, CONTENT_PACK)).toBe(brokenRng);
    }

    // Missing codex on non-restart step
    const nullCodex: RunState = { ...base, codex: null as unknown as CodexSnapshot };
    expect(step(nullCodex, { type: 'wait' }, CONTENT_PACK)).toBe(nullCodex);
  });

  it('preserves strict simApi exports and deterministic stateHash for valid RunState inputs', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const runA = createRun(65030, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const runB = createRun(65030, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const seq: readonly Input[] = [
      { type: 'wait' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'interact' },
      { type: 'restart', seed: 65031 },
      { type: 'wait' },
    ];
    let a = runA;
    let b = runB;
    for (const input of seq) {
      a = step(a, input, CONTENT_PACK);
      b = step(b, input, CONTENT_PACK);
      expect(stateHash(a)).toBe(stateHash(b));
    }
  });
});

// =============================================================================
// [R65-5][P2] ExploreScene settlementBackdropCanvas & transient floor/battle refs
// =============================================================================

describe('[R65-5][P2] ExploreScene releases settlementBackdropCanvas & transient floor/battle refs across transitions', () => {
  it('releases settlementBackdropCanvas (zeroing dimensions & clearing ref/key) across launchHubRun, openBaseCampFromSettlement, descend, restart, and teardownResources, and re-creates cleanly on next settlement', () => {
    const doc = installMinimalCanvasDocument();
    activeDocRestore = doc.restore;

    const baseState = createRun(65101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
      secretRoomMode: true,
    });
    const victoryState: RunState = { ...baseState, phase: 'victory' };
    const scene = createHeadlessExploreScene(victoryState);
    const drawCtx = createNoopCanvasContext();

    try {
      // Initial settlement render allocates canvas; second render reuses same instance
      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const firstCanvas = scene.settlementBackdropCanvas;
      expect(firstCanvas).not.toBeNull();
      expect(firstCanvas!.width).toBe(VIEWPORT.width);
      expect(firstCanvas!.height).toBe(VIEWPORT.height);
      expect(scene.settlementBackdropKey.length).toBeGreaterThan(0);

      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(scene.settlementBackdropCanvas).toBe(firstCanvas);

      // 1. openBaseCampFromSettlement releases settlementBackdropCanvas
      scene.openBaseCampFromSettlement();
      expect(firstCanvas!.width).toBe(0);
      expect(firstCanvas!.height).toBe(0);
      expect(scene.settlementBackdropCanvas).toBeNull();
      expect(scene.settlementBackdropKey).toBe('');

      // Re-rendering settlement cleanly allocates a fresh canvas
      scene.baseCampOpen = false;
      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const secondCanvas = scene.settlementBackdropCanvas;
      expect(secondCanvas).not.toBeNull();
      expect(secondCanvas).not.toBe(firstCanvas);
      expect(secondCanvas!.width).toBe(VIEWPORT.width);
      expect(secondCanvas!.height).toBe(VIEWPORT.height);

      // 2. launchHubRun releases settlementBackdropCanvas
      scene.launchHubRun({ seedOverride: 65102 });
      expect(secondCanvas!.width).toBe(0);
      expect(secondCanvas!.height).toBe(0);
      expect(scene.settlementBackdropCanvas).toBeNull();
      expect(scene.settlementBackdropKey).toBe('');

      // 3. floor_descended in updatePresentationState releases settlementBackdropCanvas
      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const thirdCanvas = scene.settlementBackdropCanvas;
      expect(thirdCanvas).not.toBeNull();
      const descendedState: RunState = {
        ...baseState,
        tick: baseState.tick + 1,
        floor: 2,
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };
      scene.updatePresentationState({ type: 'descend' }, baseState, descendedState, null);
      expect(thirdCanvas!.width).toBe(0);
      expect(thirdCanvas!.height).toBe(0);
      expect(scene.settlementBackdropCanvas).toBeNull();
      expect(scene.settlementBackdropKey).toBe('');

      // 4. restart in updatePresentationState releases settlementBackdropCanvas
      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const fourthCanvas = scene.settlementBackdropCanvas;
      expect(fourthCanvas).not.toBeNull();
      scene.updatePresentationState({ type: 'restart' }, descendedState, baseState, null);
      expect(fourthCanvas!.width).toBe(0);
      expect(fourthCanvas!.height).toBe(0);
      expect(scene.settlementBackdropCanvas).toBeNull();
      expect(scene.settlementBackdropKey).toBe('');

      // 5. teardownResources releases settlementBackdropCanvas
      scene.renderSettlementStage(drawCtx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const fifthCanvas = scene.settlementBackdropCanvas;
      expect(fifthCanvas).not.toBeNull();
      scene.teardownResources(false);
      expect(fifthCanvas!.width).toBe(0);
      expect(fifthCanvas!.height).toBe(0);
      expect(scene.settlementBackdropCanvas).toBeNull();
      expect(scene.settlementBackdropKey).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('clears transient floor/battle refs, railSpriteCache, and explore transient collections across descend, restart, openBaseCampFromSettlement, and launchHubRun', () => {
    const doc = installMinimalCanvasDocument();
    activeDocRestore = doc.restore;

    const battleState = enterFirstBattle(65110);
    const battleVm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });
    const f1State = createRun(65111, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
      secretRoomMode: true,
    });
    const scene = createHeadlessExploreScene(f1State);
    const fakeSecretRooms = [{ id: 'sr_detached', revealed: false, claimed: false }];
    const fakeFloorTheme = { ruleId: 'corrode_tide', turn: 1 };

    const seedTransientRefs = (): { readonly badgeCanvas: FakeCanvas; readonly detachedDungeon: UiViewModel['dungeon'] } => {
      const badgeCanvas = createFakeCanvas(32, 32);
      const detachedDungeon = { ...battleVm.dungeon };
      scene.cachedFallbackTurnOrderBattle = battleVm.battle;
      scene.cachedFallbackTurnOrder = [{ unitId: 'u1' }];
      scene.cachedEncounterSpritesVm = battleVm;
      scene.cachedEncounterSpritesRunState = battleState;
      scene.cachedRoamerScoutVm = battleVm;
      scene.cachedRoamerScoutRunState = battleState;
      scene.lastDungeonSource = detachedDungeon;
      scene.lastFloorThemeSource = fakeFloorTheme;
      scene.lastSecretRoomsSource = fakeSecretRooms;
      scene.railSpriteCache.set('badge-1', badgeCanvas as unknown as HTMLCanvasElement);
      scene.chasingTrails.set('enc-1', { x: 1, y: 1 });
      scene.pactedEncounterIds.add('enc-1');
      scene.encounterGlides.set('enc-1', { elapsed: 0 });
      return { badgeCanvas, detachedDungeon };
    };

    try {
      // 1. floor_descended (also verifies module-level lastResolvedBattleRef is cleared at runtime)
      const s1 = seedTransientRefs();
      const cachedBattleForDescend: BattleView = {
        ...battleVm.battle!,
        allies: [...battleVm.battle!.allies],
      };
      scene.renderBattleStage(
        createNoopCanvasContext(),
        cachedBattleForDescend,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        null,
        false,
      );
      const descendedState: RunState = {
        ...f1State,
        tick: f1State.tick + 1,
        floor: 2,
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };
      scene.updatePresentationState({ type: 'descend' }, f1State, descendedState, battleVm.battle);
      (cachedBattleForDescend.allies as UnitView[]).length = 0;
      expect(
        scene.hitTestStageBackAllyPartyIndex(
          BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          cachedBattleForDescend,
        ),
      ).toBeNull();
      expect(scene.cachedFallbackTurnOrderBattle).toBeNull();
      expect(scene.cachedFallbackTurnOrder).toEqual([]);
      expect(scene.cachedEncounterSpritesVm).toBeNull();
      expect(scene.cachedEncounterSpritesRunState).toBeNull();
      expect(scene.cachedRoamerScoutVm).toBeNull();
      expect(scene.cachedRoamerScoutRunState).toBeNull();
      expect(scene.lastDungeonSource).toBeNull();
      expect(scene.lastFloorThemeSource).toBeUndefined();
      expect(scene.lastSecretRoomsSource).toBeUndefined();
      expect(scene.railSpriteCache.has('badge-1')).toBe(false);
      expect(s1.badgeCanvas.width).toBe(0);
      expect(s1.badgeCanvas.height).toBe(0);
      expect(scene.chasingTrails.size).toBe(0);
      expect(scene.pactedEncounterIds.size).toBe(0);
      expect(scene.encounterGlides.size).toBe(0);

      // 2. restart in updatePresentationState
      const s2 = seedTransientRefs();
      scene.updatePresentationState({ type: 'restart' }, descendedState, f1State, battleVm.battle);
      expect(scene.cachedFallbackTurnOrderBattle).toBeNull();
      expect(scene.cachedEncounterSpritesVm).toBeNull();
      expect(scene.cachedEncounterSpritesRunState).toBeNull();
      expect(scene.cachedRoamerScoutVm).toBeNull();
      expect(scene.cachedRoamerScoutRunState).toBeNull();
      expect(scene.lastDungeonSource).toBeNull();
      expect(scene.lastFloorThemeSource).toBeUndefined();
      expect(scene.lastSecretRoomsSource).toBeUndefined();
      expect(scene.railSpriteCache.has('badge-1')).toBe(false);
      expect(s2.badgeCanvas.width).toBe(0);
      expect(s2.badgeCanvas.height).toBe(0);

      // 3. openBaseCampFromSettlement (also verifies module-level lastResolvedBattleRef cleared at runtime)
      const s3 = seedTransientRefs();
      const cachedBattleForCamp: BattleView = {
        ...battleVm.battle!,
        allies: [...battleVm.battle!.allies],
      };
      scene.renderBattleStage(
        createNoopCanvasContext(),
        cachedBattleForCamp,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        null,
        false,
      );
      scene.openBaseCampFromSettlement();
      (cachedBattleForCamp.allies as UnitView[]).length = 0;
      expect(
        scene.hitTestStageBackAllyPartyIndex(
          BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          cachedBattleForCamp,
        ),
      ).toBeNull();
      expect(scene.cachedFallbackTurnOrderBattle).toBeNull();
      expect(scene.cachedFallbackTurnOrder).toEqual([]);
      expect(scene.cachedEncounterSpritesVm).toBeNull();
      expect(scene.cachedEncounterSpritesRunState).toBeNull();
      expect(scene.cachedRoamerScoutVm).toBeNull();
      expect(scene.cachedRoamerScoutRunState).toBeNull();
      expect(scene.lastDungeonSource).not.toBe(s3.detachedDungeon);
      expect(scene.lastFloorThemeSource).not.toBe(fakeFloorTheme);
      expect(scene.lastSecretRoomsSource).not.toBe(fakeSecretRooms);
      expect(scene.railSpriteCache.size).toBe(0);
      expect(s3.badgeCanvas.width).toBe(0);
      expect(s3.badgeCanvas.height).toBe(0);
      expect(scene.chasingTrails.size).toBe(0);
      expect(scene.pactedEncounterIds.size).toBe(0);
      expect(scene.encounterGlides.size).toBe(0);

      // 4. launchHubRun
      const s4 = seedTransientRefs();
      scene.launchHubRun({ seedOverride: 65112 });
      expect(scene.cachedFallbackTurnOrderBattle).toBeNull();
      expect(scene.cachedEncounterSpritesVm).not.toBe(battleVm);
      expect(scene.cachedEncounterSpritesRunState).not.toBe(battleState);
      expect(scene.cachedRoamerScoutVm).not.toBe(battleVm);
      expect(scene.cachedRoamerScoutRunState).not.toBe(battleState);
      expect(scene.lastDungeonSource).not.toBe(s4.detachedDungeon);
      expect(scene.lastFloorThemeSource).not.toBe(fakeFloorTheme);
      expect(scene.lastSecretRoomsSource).not.toBe(fakeSecretRooms);
      expect(s4.badgeCanvas.width).toBe(0);
      expect(s4.badgeCanvas.height).toBe(0);

      // 5. Verify source-level contract for module-level battle refs & helper wiring
      const sceneSrc = fs.readFileSync(
        path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
        'utf8',
      );
      expect(sceneSrc).toContain('private releaseSettlementBackdropCanvas(): void');
      expect(sceneSrc).toContain('private clearTransientFloorAndBattleRefs(): void');
      const helperStart = sceneSrc.indexOf('private clearTransientFloorAndBattleRefs(): void');
      const helperSlice = sceneSrc.slice(helperStart, helperStart + 1200);
      expect(helperSlice).toContain('lastResolvedBattleRef = null;');
      expect(helperSlice).toContain('lastResolvedBattleUnits = null;');
      expect(helperSlice).toContain('lastBackRowSnipeSkillsRef = null;');
      expect(helperSlice).toContain('lastBackRowSnipeKeysResult = EMPTY_STRING_ARRAY;');

      // Preserve ui-quality-audit character-window contracts
      const dispatchStart = sceneSrc.indexOf('private dispatch(');
      expect(sceneSrc.slice(dispatchStart, dispatchStart + 500)).toContain(
        'this.boundOutroUnitIds.clear();',
      );
      const descendStart = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
      expect(sceneSrc.slice(descendStart, descendStart + 1400)).toContain(
        'this.railSpriteCache.clear();',
      );
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R66-1][P1] Warmup renderBattleStage must NOT leak warmCanvas/wCtx into
// backFoeMini caches or overwrite module-level battle/snipe refs
// =============================================================================

describe('[R66-1][P1] Warmup renderBattleStage isolates backFoeMini caches and module battle/snipe refs', () => {
  it('bypasses backFoeMiniFastCache, backFoeDeadPlateCache, backFoeMiniLayoutCtx/Cache and preserves module battle refs when isWarmup=true', () => {
    const doc = installMinimalCanvasDocument();
    activeDocRestore = doc.restore;

    const battleState = enterFirstBattle(66001);
    const scene = createHeadlessExploreScene(battleState);
    const stageCtx = createNoopCanvasContext();
    const warmCtx = createNoopCanvasContext();
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
    const previewBackFoe = previewBattle.foes[1]!;

    try {
      const liveBattle = scene.currentVm.battle!;
      expect(liveBattle.allies.length).toBeGreaterThanOrEqual(2);

      // 1. Seed real stageCtx into backFoeMini caches and real battle into module-level battle ref
      const liveBackFoe: UnitView = {
        ...previewBackFoe,
        instanceId: 'live_back_foe_66001',
        name: '实机后排',
      };
      scene.drawBackFoeMiniPlate(
        stageCtx,
        liveBackFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        false,
        null,
        false,
      );
      expect(scene.backFoeMiniLayoutCtx).toBe(stageCtx);
      expect(scene.backFoeMiniFastCache.get(liveBackFoe)?.ctx).toBe(stageCtx);

      // Render real battle to populate module-level lastResolvedBattleRef & lastBackRowSnipeSkillsRef
      scene.renderBattleStage(stageCtx, liveBattle, VIEWPORT.width, VIEWPORT.height, false, null, false);
      const preWarmupLayoutCount = scene.backFoeMiniLayoutCache.size;
      expect(preWarmupLayoutCount).toBeGreaterThan(0);

      // 2. Run warmup battle render on detached warmCtx with permanent previewBattle singleton
      scene.renderBattleStage(warmCtx, previewBattle, VIEWPORT.width, VIEWPORT.height, false, null, true);

      // Warmup MUST NOT pin warmCtx onto permanent PREVIEW_BATTLE_FOES[1] in backFoeMiniFastCache
      expect(scene.backFoeMiniFastCache.has(previewBackFoe)).toBe(false);
      // Warmup MUST NOT clobber backFoeMiniLayoutCtx or wipe cached stageCtx layout entries
      expect(scene.backFoeMiniLayoutCtx).toBe(stageCtx);
      expect(scene.backFoeMiniLayoutCache.size).toBe(preWarmupLayoutCount);

      // 3. Dead back-foe warmup MUST NOT pin warmCtx into backFoeDeadPlateCache
      const deadWarmupFoe: UnitView = { ...previewBackFoe, instanceId: 'dead_warm_foe', hp: 0 };
      scene.drawBackFoeMiniPlate(
        warmCtx,
        deadWarmupFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        false,
        null,
        true,
      );
      expect(scene.backFoeDeadPlateCache.has(deadWarmupFoe)).toBe(false);

      // 4. Warmup MUST NOT overwrite module-level lastResolvedBattleRef (runtime proof):
      // Mutating liveBattle.allies in-place after warmup: if lastResolvedBattleRef was preserved,
      // hitTestStageBackAllyPartyIndex hits the cached resolved allies for liveBattle; if warmup
      // overwrote lastResolvedBattleRef with previewBattle, it misses and recomputes empty allies.
      const mutableAllies = liveBattle.allies as UnitView[];
      const savedAllies = [...mutableAllies];
      mutableAllies.length = 0;
      try {
        const backSlot = BATTLE_STAGE_SLOTS.allyBackSlots[0];
        const hitIdx = scene.hitTestStageBackAllyPartyIndex(backSlot.x, backSlot.y, liveBattle);
        expect(hitIdx).toBe(1);
      } finally {
        mutableAllies.push(...savedAllies);
      }

      // 5. Warmup resolveBackRowSnipeKeys(skills, false) still computes accurate snipe keys
      // without polluting caches, and renderBattleStage passes !isWarmup to both resolvers
      const snipeSkills = [{ name: '穿影·后', rowTarget: 'back' as const, keyHint: 'K' }];
      expect(resolveBackRowSnipeKeys(snipeSkills, false)).toEqual(['K']);

      const sceneSrc = fs.readFileSync(
        path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
        'utf8',
      );
      expect(sceneSrc).toContain('resolveBattleUnits(battle, !isWarmup)');
      expect(sceneSrc).toContain('resolveBackRowSnipeKeys(battle.activeSkills, !isWarmup)');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R66-3a][P2] Array.isArray guards in [R64-1] target-selection helpers
// =============================================================================

describe('[R66-3a][P2] Array.isArray guards in ExploreScene target-selection & battle rendering helpers', () => {
  it('guards non-array battle.foes and battle.enemies in resolveSelectedTargetIndex, cycleBattleTarget, and renderBattleStage without throwing', () => {
    const doc = installMinimalCanvasDocument();
    activeDocRestore = doc.restore;

    const battleState = enterFirstBattle(66031);
    const scene = createHeadlessExploreScene(battleState);
    const drawCtx = createNoopCanvasContext();

    try {
      const liveBattle = scene.currentVm.battle!;

      // 1. resolveSelectedTargetIndex with null battle and non-array battle.foes
      scene.selectedTargetIndex = 2;
      scene.hasManualTargetSelection = true;
      expect(scene.resolveSelectedTargetIndex(null)).toBe(0);
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      scene.selectedTargetIndex = 2;
      scene.hasManualTargetSelection = true;
      const malformedFoesBattle: BattleView = {
        ...liveBattle,
        foes: null as unknown as BattleView['foes'],
      };
      expect(scene.resolveSelectedTargetIndex(malformedFoesBattle)).toBe(0);
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      // 2. cycleBattleTarget with non-array runState.battle.enemies
      scene.selectedTargetIndex = 2;
      scene.hasManualTargetSelection = true;
      scene.runState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: null as unknown as BattleState['enemies'],
        },
      };
      expect(() => scene.cycleBattleTarget()).not.toThrow();
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      // 3. renderBattleStage with non-array battle.foes
      expect(() =>
        scene.renderBattleStage(drawCtx, malformedFoesBattle, VIEWPORT.width, VIEWPORT.height, false, null, false),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});
