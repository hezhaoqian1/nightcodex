import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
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

const recordedPrewarmCalls: Array<{
  readonly specs: readonly CreatureRenderSpec[];
  readonly sizes: readonly number[];
}> = [];

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    prewarmCreatureRenderer: (
      specs: readonly CreatureRenderSpec[],
      sizes?: readonly number[],
      targetCtx?: CanvasRenderingContext2D,
    ): number => {
      recordedPrewarmCalls.push({
        specs: specs.map((spec) => ({ ...spec })),
        sizes: sizes !== undefined ? [...sizes] : [],
      });
      return actual.prewarmCreatureRenderer(specs, sizes, targetCtx);
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import type { CreatureRenderSpec } from '../src/render/creatures';
import type { BossStageDirector } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, withAlpha, type ElementId } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import {
  ExploreScene,
  collectFloorPrewarmCreatureSpecs,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type Element,
  type Input,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, EnemyIntentView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface DrawnTextEntry {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

interface PendingBossCeremonyEntry {
  remainingSec: number;
  run: () => void;
  isVictoryCeremony?: boolean;
}

interface ExploreSceneR64Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh: () => void } | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  reducedMotion: boolean;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  pendingBossCeremonies: PendingBossCeremonyEntry[];
  bossStageDirector: BossStageDirector;
  vfx: BattleVfxDirector;
  battleEntrance: { isActive: () => boolean; reset: () => void };
  battleBackdropCanvas: HTMLCanvasElement | null;
  battleBackdropKey: string;
  battleBackdropDungeonRef: UiViewModel['dungeon'] | null;
  battleBackdropSecretRoomsRef: readonly unknown[] | undefined;
  lastDungeonSource: UiViewModel['dungeon'] | null;
  lastFloorThemeSource: unknown;
  lastSecretRoomsSource: readonly unknown[] | undefined;
  cachedSynergyHudInBattle: boolean;
  fontAtlasPrewarmed: boolean;
  prewarmedFloorTag: string;
  gpuWarmupCanvas: HTMLCanvasElement | null;
  gpuWarmupReleaseFrames: number;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  resolveSelectedTargetIndex(battle: BattleView | null): number;
  cycleBattleTarget(): void;
  selectBattleTarget(targetIndex: number): void;
  scheduleBossCeremony(
    delayMs: number,
    run: () => void,
    options?: { readonly isVictoryCeremony?: boolean },
  ): void;
  dispatch(input: Input): void;
  onKeyDown(event: KeyboardEvent): void;
  refreshViewModel(): void;
  redrawStage(): void;
  update(time: number, delta: number): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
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
  drawBackFoeMiniPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    pos: { readonly x: number; readonly y: number },
    intent: EnemyIntentView | null,
    isSelectedTarget: boolean,
    isFrontCleared: boolean,
    backSnipeKeys: readonly string[],
    effectiveHostility: number | null,
  ): void;
  bakeBattleBackdropCanvas(width: number, height: number): void;
  prewarmFloorAssets(): void;
  openBaseCampFromSettlement(): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function createRecordingCanvas2DContext(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: DrawnTextEntry[];
} {
  const texts: DrawnTextEntry[] = [];
  const grad = { addColorStop: () => {} };
  const noop = () => {};
  const ctx = {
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
    fillText: (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x, y });
    },
    strokeText: (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x, y });
    },
    measureText: (text: string) => ({ width: String(text).length * 8 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

function installStubCanvasDom(): void {
  const createStubCanvas = () => {
    const rec = createRecordingCanvas2DContext();
    return {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? rec.ctx : null),
    };
  };
  vi.stubGlobal('HTMLElement', class MockHTMLElement {});
  vi.stubGlobal('document', {
    createElement: () => createStubCanvas(),
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: () => null,
  });
}

function makeKey(code: string): KeyboardEvent {
  return {
    code,
    key: code,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as KeyboardEvent;
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  options?: {
    readonly battleRewardMode?: boolean;
  },
): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(options?.battleRewardMode !== undefined
      ? { battleRewardMode: options.battleRewardMode }
      : {}),
  });
  let guard = 0;
  while (state.floor < targetFloor && guard < 10) {
    guard += 1;
    const prevFloor = state.floor;
    const encounters = state.dungeon.encounters.map((enc) =>
      enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { ...state.dungeon.stairsPos },
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    if (state.floor === prevFloor) {
      throw new Error(`Failed to descend from F${prevFloor}`);
    }
  }
  return state;
}

function enterBossBattle(
  state: RunState,
  bossSpeciesId?: string,
): RunState {
  const bossNode = state.dungeon.encounters.find((enc) => enc.tier === 'boss');
  if (!bossNode) {
    throw new Error(`No boss node found on F${state.floor}`);
  }
  const patchedBoss = bossSpeciesId !== undefined ? { ...bossNode, speciesId: bossSpeciesId } : bossNode;
  const encounters = state.dungeon.encounters.map((enc) =>
    enc.id === bossNode.id ? { ...patchedBoss, resolved: false } : { ...enc, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = patchedBoss.pos.x - d.dx;
    const py = patchedBoss.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter boss battle on F${state.floor}`);
}

function findOpenMoveDir(state: RunState): Direction {
  const { width, height, tiles, playerPos, encounters, shrines } = state.dungeon;
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] !== 'floor') continue;
    if (encounters.some((e) => !e.resolved && e.pos.x === nx && e.pos.y === ny)) continue;
    if (shrines.some((s) => !s.claimed && s.pos.x === nx && s.pos.y === ny)) continue;
    return d.dir;
  }
  throw new Error('No open adjacent floor tile found');
}

function makeEnemyInstance(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  hp: number,
  maxHp: number,
  elementOverride?: Element,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown species ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: elementOverride ?? sp.element,
    level: 3,
    hp,
    maxHp,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    shield: 0,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 20,
    row,
    statuses: [],
    skillIds: [...sp.skillIds],
    affixes: [],
  };
}

function makeMinimalUnitView(overrides: Partial<UnitView> & { readonly instanceId: string }): UnitView {
  return {
    speciesId: 'corrode_silt',
    name: '淤蚀兽',
    clan: 'corrode',
    element: 'water',
    side: 'foe',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 40,
    maxHp: 40,
    shield: 0,
    weakness: 0,
    hostility: 15,
    charge: 0,
    maxCharge: 3,
    spd: 10,
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function createHeadlessScene(initialState: RunState): {
  readonly scene: ExploreSceneR64Access;
  readonly rec: { readonly ctx: CanvasRenderingContext2D; readonly texts: DrawnTextEntry[] };
} {
  installStubCanvasDom();
  const scene = new ExploreScene() as unknown as ExploreSceneR64Access;
  const rec = createRecordingCanvas2DContext();
  scene.stageCtx = rec.ctx;
  scene.stageTexture = { refresh: () => {} };
  scene.runState = initialState;
  scene.battleEntrance.reset();
  scene.refreshViewModel();
  return { scene, rec };
}

describe('R64 Core UX & Mid-Battle Resume Fixes', () => {
  afterEach(() => {
    recordedPrewarmCalls.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // ===========================================================================
  // [R64-1] Clear stale hasManualTargetSelection when < 2 living foes remain
  // ===========================================================================
  describe('[R64-1] Clear stale hasManualTargetSelection when < 2 living foes remain', () => {
    it('resets hasManualTargetSelection when solo Boss remains after Phase-1 [Tab] lock so Phase-2 summoned back-row Escort[2] restores auto-snipe [J] and [J] 越排满伤 pill', () => {
      const f3Explore = descendToFloor(20261210, 3);
      const bossBattle = enterBossBattle(f3Explore, 'corrode_abyss');
      const bossUnit: CreatureInstance = {
        ...bossBattle.battle!.enemies[0]!,
        uid: 'foe_boss',
        hp: 260,
        maxHp: 260,
        shield: 0,
        row: 'front',
      };
      const escort1 = makeEnemyInstance('foe_escort_1', 'corrode_silt', 'back', 80, 80);

      // Phase 1: Boss[0] (front) + Escort[1] (back)
      const phase1State: RunState = {
        ...bossBattle,
        party: {
          ...bossBattle.party,
          activeIndex: 0, // echo_eave ([J] echo_bell has rowTarget === 'back')
          members: bossBattle.party.members.map((m) => ({ ...m, hp: m.maxHp })),
        },
        battle: {
          ...bossBattle.battle!,
          enemies: [bossUnit, escort1],
        },
      };

      const { scene, rec } = createHeadlessScene(phase1State);
      try {
        expect(scene.currentVm.battle?.activeSkills?.[0]?.rowTarget).toBe('back');
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        // [R105-Play-1]: 1st [Tab] locks front Boss[0] directly (hasManualTargetSelection = true);
        // 2nd [Tab] cycles 0 -> 1, 3rd wraps back 1 -> 0.
        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);

        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(1);
        expect(scene.hasManualTargetSelection).toBe(true);

        scene.onKeyDown(makeKey('Tab'));
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);

        // Control while livingFoeCount >= 2: manual lock on Boss[0] overrides auto-snipe
        rec.texts.length = 0;
        scene.renderBattleStage(rec.ctx, scene.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        const phase1LockedText = rec.texts.map((t) => t.text).join(' | ');
        expect(phase1LockedText).not.toContain('越排满伤');
        expect(scene.hasManualTargetSelection).toBe(true);

        // Escort[1] dies -> only Boss[0] remains alive (livingFoeCount === 1)
        const soloBossState: RunState = {
          ...scene.runState!,
          battle: {
            ...scene.runState!.battle!,
            enemies: [bossUnit, { ...escort1, hp: 0 }],
          },
        };
        scene.runState = soloBossState;
        scene.refreshViewModel();

        // MUST reset stale hasManualTargetSelection while keeping selectedTargetIndex pointed at Boss[0]
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        // Also verify cycleBattleTarget() and renderBattleStage() clear stale flag when < 2 living foes remain
        scene.hasManualTargetSelection = true;
        scene.cycleBattleTarget();
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        scene.hasManualTargetSelection = true;
        scene.renderBattleStage(rec.ctx, scene.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);

        // Boss enters Phase 2 and summons back-row Escort[2]
        const escort2 = makeEnemyInstance('foe_escort_2', 'corrode_silt', 'back', 90, 90);
        const phase2SummonState: RunState = {
          ...soloBossState,
          battle: {
            ...soloBossState.battle!,
            enemies: [bossUnit, { ...escort1, hp: 0 }, escort2],
            bossState:
              soloBossState.battle!.bossState !== undefined
                ? { ...soloBossState.battle!.bossState, phase: 2, summonCount: 1 }
                : undefined,
          },
        };
        scene.runState = phase2SummonState;
        scene.refreshViewModel();

        expect(scene.hasManualTargetSelection).toBe(false);

        // Stage MUST draw the `[J] 越排满伤` back-snipe pill on Escort[2] again!
        rec.texts.length = 0;
        scene.renderBattleStage(rec.ctx, scene.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        const phase2RenderedText = rec.texts.map((t) => t.text).join(' | ');
        expect(phase2RenderedText).toContain('[J] 越排满伤');

        // Pressing [J] (`echo_bell`) MUST cleanly auto-snipe back-row Escort[2] (NOT Boss[0])!
        const escort2HpBefore = scene.runState!.battle!.enemies[2]!.hp;
        scene.onKeyDown(makeKey('KeyJ'));

        const echoBellHits = scene.runState!.lastEvents.filter(
          (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
            ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
        );
        expect(echoBellHits.length).toBeGreaterThan(0);
        expect(echoBellHits.every((ev) => ev.targetUid === 'foe_escort_2')).toBe(true);
        expect(scene.runState!.battle!.enemies[2]!.hp).toBeLessThan(escort2HpBefore);

        // Positive control: with 2 living foes (Boss[0] + Escort[2]), manual [Tab] lock back to Boss[0] overrides auto-snipe again
        // Advance past battle turn cadence so next [J] fires immediately
        for (let i = 0; i < 6; i += 1) {
          scene.update(1000 + i * 50, 50);
        }
        scene.onKeyDown(makeKey('Tab')); // [R105-Play-1] 1st [Tab] locks front Boss[0] directly
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);

        rec.texts.length = 0;
        scene.renderBattleStage(rec.ctx, scene.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        expect(rec.texts.map((t) => t.text).join(' | ')).not.toContain('越排满伤');

        scene.onKeyDown(makeKey('KeyJ'));
        const lockedEchoBellHits = scene.runState!.lastEvents.filter(
          (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
            ev.type === 'attack_resolved' && ev.skillId === 'echo_bell',
        );
        expect(lockedEchoBellHits.length).toBeGreaterThan(0);
        expect(lockedEchoBellHits.every((ev) => ev.targetUid === 'foe_boss')).toBe(true);
      } finally {
        scene.dispose();
      }
    });

    it('handles sole living foe at non-zero index and 0 living foes cleanly in resolveSelectedTargetIndex', () => {
      const f1State = descendToFloor(20261210, 1);
      const { scene } = createHeadlessScene(f1State);
      try {
        // Sole living foe at index 1
        const battleOneLivingAt1 = {
          turn: 2,
          isBoss: false,
          allies: [],
          foes: [
            makeMinimalUnitView({ instanceId: 'f0', row: 'front', hp: 0 }),
            makeMinimalUnitView({ instanceId: 'f1', row: 'back', hp: 30 }),
          ],
          recentEvents: [],
        } as unknown as BattleView;

        scene.selectedTargetIndex = 1;
        scene.hasManualTargetSelection = true;
        expect(scene.resolveSelectedTargetIndex(battleOneLivingAt1)).toBe(1);
        expect(scene.selectedTargetIndex).toBe(1);
        expect(scene.hasManualTargetSelection).toBe(false);

        // Zero living foes
        const battleZeroLiving = {
          turn: 3,
          isBoss: false,
          allies: [],
          foes: [
            makeMinimalUnitView({ instanceId: 'f0', row: 'front', hp: 0 }),
            makeMinimalUnitView({ instanceId: 'f1', row: 'back', hp: 0 }),
          ],
          recentEvents: [],
        } as unknown as BattleView;

        scene.selectedTargetIndex = 1;
        scene.hasManualTargetSelection = true;
        expect(scene.resolveSelectedTargetIndex(battleZeroLiving)).toBe(0);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(false);
      } finally {
        scene.dispose();
      }
    });
  });

  // ===========================================================================
  // [R64-2] Preserve/flush queued boss_defeated victory ceremony across quick
  // explore input, reward claim, and reducedMotion pact outro expiry
  // ===========================================================================
  describe('[R64-2] Preserve/flush queued boss_defeated victory ceremony on quick explore input, reward claim, and reducedMotion pact outro expiry', () => {
    function setupDelayedBossVictoryInOutro(options: {
      readonly floor: 3 | 5;
      readonly battleRewardMode?: boolean;
      readonly outcome?: 'slain' | 'pacted';
      readonly reducedMotion?: boolean;
    }): {
      readonly scene: ExploreSceneR64Access;
      readonly rec: { readonly ctx: CanvasRenderingContext2D; readonly texts: DrawnTextEntry[] };
      readonly defeatSpy: ReturnType<typeof vi.spyOn>;
      readonly postVictoryState: RunState;
      readonly battleView: BattleView;
    } {
      const floorExplore = descendToFloor(20261210, options.floor, {
        ...(options.battleRewardMode !== undefined
          ? { battleRewardMode: options.battleRewardMode }
          : {}),
      });
      const archetypeId = options.floor === 5 ? 'f5_warden_brazier' : 'f3_abyss';
      const bossSpeciesId = options.floor === 5 ? 'ember_brazier' : 'corrode_abyss';
      const bossBattleState = enterBossBattle(floorExplore, bossSpeciesId);
      const bossUid = bossBattleState.battle!.enemies[0]!.uid;
      const battleView = projectRunStateToViewModel(bossBattleState, { content: CONTENT_PACK }).battle!;

      const { scene, rec } = createHeadlessScene(bossBattleState);
      if (options.reducedMotion === true) {
        scene.reducedMotion = true;
      }
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');

      const isPact = options.outcome === 'pacted';
      // Multi-beat closing events so bossDefeatCueDelayMs > 0 and boss_defeated queues in pendingBossCeremonies
      const allyUid = bossBattleState.party.members[0]!.uid;
      const closingEvents: SimEvent[] = isPact
        ? [
            {
              type: 'attack_resolved',
              actorUid: allyUid,
              targetUid: 'foe_escort_dot',
              skillId: 'echo_bell',
              damage: 10,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            {
              type: 'pact_attempted',
              speciesId: bossSpeciesId,
              targetUid: bossUid,
              chanceBp: 9000,
            },
            {
              type: 'pact_resolved',
              speciesId: bossSpeciesId,
              succeeded: true,
              chanceBp: 9000,
              enraged: false,
            },
            {
              type: 'attack_resolved',
              actorUid: 'foe_escort_dot',
              targetUid: allyUid,
              skillId: 'corrode_spit',
              damage: 4,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            {
              type: 'attack_resolved',
              actorUid: allyUid,
              targetUid: 'foe_escort_dot',
              skillId: 'echo_bell',
              damage: 30,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            {
              type: 'unit_fainted',
              uid: 'foe_escort_dot',
              side: 'enemy',
            },
            {
              type: 'boss_defeated',
              bossUid,
              archetypeId,
              floor: options.floor,
              finalPhase: options.floor === 5 ? 3 : 2,
              outcome: 'pacted',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ]
        : [
            {
              type: 'attack_resolved',
              actorUid: bossUid,
              targetUid: allyUid,
              skillId: 'corrode_spit',
              damage: 6,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            {
              type: 'attack_resolved',
              actorUid: allyUid,
              targetUid: bossUid,
              skillId: 'echo_bell',
              damage: 99,
              blockedByShield: 0,
              relation: 'advantage',
              isCrit: true,
            },
            {
              type: 'unit_fainted',
              uid: bossUid,
              side: 'enemy',
            },
            {
              type: 'boss_defeated',
              bossUid,
              archetypeId,
              floor: options.floor,
              finalPhase: options.floor === 5 ? 3 : 2,
              outcome: 'slain',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ];

      const pendingBattleReward =
        options.battleRewardMode === true
          ? {
              encounterId: bossBattleState.battle!.encounterId,
              source: 'boss' as const,
              relicIds: CONTENT_PACK.relics.slice(0, 3).map((r) => r.id),
            }
          : undefined;

      const postVictoryState: RunState = {
        ...bossBattleState,
        tick: bossBattleState.tick + 1,
        phase: 'explore',
        battle: null,
        ...(pendingBattleReward !== undefined ? { pendingBattleReward } : {}),
        dungeon: {
          ...bossBattleState.dungeon,
          stairsUnlocked: true,
          encounters: bossBattleState.dungeon.encounters.map((enc) =>
            enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
          ),
        },
        lastEvents: closingEvents,
      };

      scene.runState = postVictoryState;
      scene.updatePresentationState(
        isPact ? { type: 'attempt_pact' } : { type: 'use_skill', skillIndex: 0 },
        bossBattleState,
        postVictoryState,
        battleView,
      );
      scene.refreshViewModel();
      scene.triggerFeedbackForStep(postVictoryState, scene.currentVm, battleView);

      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);
      expect(scene.pendingBossCeremonies.length).toBeGreaterThanOrEqual(1);
      expect(defeatSpy).not.toHaveBeenCalled();

      return { scene, rec, defeatSpy, postVictoryState, battleView };
    }

    it('flushes queued boss_defeated victory ceremony (instead of deleting it) when player immediately claims or skips pendingBattleReward during battle outro', () => {
      for (const optionIndex of [0, -1] as const) {
        const { scene, rec, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 3,
          battleRewardMode: true,
          outcome: 'slain',
        });
        try {
          // Verify boss_defeated entry is explicitly tagged as a victory ceremony
          expect(scene.pendingBossCeremonies.some((e) => e.isVictoryCeremony === true)).toBe(true);

          // Queue a stale non-victory ceremony alongside it — non-victory MUST still be dropped!
          let staleNonVictoryRan = false;
          scene.scheduleBossCeremony(500, () => {
            staleNonVictoryRan = true;
          });

          // Player quickly claims/skips reward during active battle outro
          scene.dispatch({ type: 'choose_reward', optionIndex });

          expect(scene.battleOutroRemainingSec).toBe(0);
          expect(staleNonVictoryRan).toBe(false);
          expect(defeatSpy).toHaveBeenCalledTimes(1);
          expect(scene.bossStageDirector.isActive()).toBe(true);
          expect(scene.pendingBossCeremonies.length).toBe(0);

          // Advance 1 frame so fade-in banner alpha > 0 and verify 镇守伏诛 renders cleanly on explore stage
          scene.update(1000, 60);
          rec.texts.length = 0;
          scene.redrawStage();
          expect(rec.texts.map((t) => t.text).join(' | ')).toContain('镇守伏诛');
        } finally {
          scene.dispose();
        }
      }
    });

    it('flushes queued Floor 5 终夜伏诛 victory ceremony on quick explore move or wait during battle outro', () => {
      for (const actionKind of ['move', 'wait'] as const) {
        const { scene, rec, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 5,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          const input: Input =
            actionKind === 'move'
              ? { type: 'move', dir: findOpenMoveDir(scene.runState!) }
              : { type: 'wait' };

          scene.dispatch(input);

          expect(scene.battleOutroRemainingSec).toBe(0);
          expect(defeatSpy).toHaveBeenCalledTimes(1);
          expect(scene.bossStageDirector.isActive()).toBe(true);
          expect(scene.pendingBossCeremonies.length).toBe(0);

          // Advance 1 frame so fade-in banner alpha > 0 and verify 终夜伏诛 renders cleanly on explore stage
          scene.update(1000, 60);
          rec.texts.length = 0;
          scene.redrawStage();
          expect(rec.texts.map((t) => t.text).join(' | ')).toContain('终夜伏诛');
        } finally {
          scene.dispose();
        }
      }
    });

    it('covers bossDefeatCueDelayMs under reducedMotion pact outro and flushes tagged victory ceremonies on update() outro expiry while dropping non-victory entries', () => {
      const { scene, rec, defeatSpy } = setupDelayedBossVictoryInOutro({
        floor: 3,
        battleRewardMode: false,
        outcome: 'pacted',
        reducedMotion: true,
      });
      try {
        const queuedVictory = scene.pendingBossCeremonies.find((e) => e.isVictoryCeremony === true);
        expect(queuedVictory).toBeDefined();
        // Under reducedMotion with hadPactSuccess=true + delayed faint, outro timer MUST cover bossDefeatCueDelayMs
        expect(scene.battleOutroRemainingSec).toBeGreaterThan(queuedVictory!.remainingSec);

        // Advance time through outro expiry -> triggerBossDefeated MUST fire once & render 镇守伏诛
        for (let i = 1; i <= 25; i += 1) {
          scene.update(1000 + i * 50, 50);
        }
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(defeatSpy).toHaveBeenCalledTimes(1);
        expect(scene.bossStageDirector.isActive()).toBe(true);

        rec.texts.length = 0;
        scene.redrawStage();
        expect(rec.texts.map((t) => t.text).join(' | ')).toContain('镇守归契');

        // Direct outro-expiry safeguard: even if battleOutroRemainingSec expires early while a victory ceremony
        // is still pending, update() flushes the victory ceremony and drops non-victory entries.
        scene.bossStageDirector.reset();
        defeatSpy.mockClear();
        let nonVictoryRan = false;
        let victoryRan = false;
        scene.battleOutroRemainingSec = 0.04;
        scene.scheduleBossCeremony(500, () => {
          nonVictoryRan = true;
        });
        scene.scheduleBossCeremony(
          500,
          () => {
            victoryRan = true;
          },
          { isVictoryCeremony: true },
        );
        scene.update(5000, 50);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(nonVictoryRan).toBe(false);
        expect(victoryRan).toBe(true);
        expect(scene.pendingBossCeremonies.length).toBe(0);
      } finally {
        scene.dispose();
      }
    });

    it('still unconditionally clears tagged victory ceremonies on enterBattle, floor_descended, restart, gameover, victory, openBaseCampFromSettlement, and dispose', () => {
      // 1. enterBattle during outro
      {
        const { scene, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 3,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          const dir = findOpenMoveDir(scene.runState!);
          const delta = DIRS.find((d) => d.dir === dir)!;
          const targetPos = {
            x: scene.runState!.dungeon.playerPos.x + delta.dx,
            y: scene.runState!.dungeon.playerPos.y + delta.dy,
          };
          // Place an unresolved encounter directly on the adjacent tile so move triggers enterBattle
          scene.runState = {
            ...scene.runState!,
            dungeon: {
              ...scene.runState!.dungeon,
              encounters: [
                ...scene.runState!.dungeon.encounters,
                {
                  id: 'enc_blocking_test',
                  pos: targetPos,
                  speciesId: 'corrode_moss',
                  tier: 'common',
                  resolved: false,
                  aiState: 'idle',
                  aggroRadius: 4,
                },
              ],
            },
          };
          scene.dispatch({ type: 'move', dir });
          expect(scene.runState!.phase).toBe('battle');
          expect(defeatSpy).not.toHaveBeenCalled();
          expect(scene.pendingBossCeremonies.length).toBe(0);
          expect(scene.bossStageDirector.isActive()).toBe(false);
        } finally {
          scene.dispose();
        }
      }

      // 2. floor_descended during outro
      {
        const { scene, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 3,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          scene.runState = {
            ...scene.runState!,
            dungeon: {
              ...scene.runState!.dungeon,
              playerPos: { ...scene.runState!.dungeon.stairsPos },
              stairsUnlocked: true,
            },
          };
          scene.dispatch({ type: 'descend' });
          expect(scene.runState!.floor).toBe(4);
          expect(defeatSpy).not.toHaveBeenCalled();
          expect(scene.pendingBossCeremonies.length).toBe(0);
          expect(scene.bossStageDirector.isActive()).toBe(false);
        } finally {
          scene.dispose();
        }
      }

      // 3. restart during outro
      {
        const { scene, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 3,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          scene.dispatch({ type: 'restart', seed: 99999 });
          expect(defeatSpy).not.toHaveBeenCalled();
          expect(scene.pendingBossCeremonies.length).toBe(0);
          expect(scene.bossStageDirector.isActive()).toBe(false);
        } finally {
          scene.dispose();
        }
      }

      // 4. explore -> victory (F5 stairs) during outro
      {
        const { scene, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 5,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          scene.runState = {
            ...scene.runState!,
            dungeon: {
              ...scene.runState!.dungeon,
              playerPos: { ...scene.runState!.dungeon.stairsPos },
              stairsUnlocked: true,
            },
          };
          scene.dispatch({ type: 'interact' });
          expect(scene.runState!.phase).toBe('victory');
          expect(defeatSpy).not.toHaveBeenCalled();
          expect(scene.pendingBossCeremonies.length).toBe(0);
          expect(scene.bossStageDirector.isActive()).toBe(false);
        } finally {
          scene.dispose();
        }
      }

      // 5. explore -> gameover, openBaseCampFromSettlement, and dispose unconditionally clear tagged victory ceremonies
      {
        const { scene, defeatSpy } = setupDelayedBossVictoryInOutro({
          floor: 3,
          battleRewardMode: false,
          outcome: 'slain',
        });
        try {
          const prev = scene.runState!;
          const dead: RunState = { ...prev, tick: prev.tick + 1, phase: 'gameover', battle: null, lastEvents: [] };
          scene.updatePresentationState({ type: 'wait' }, prev, dead, null);
          expect(defeatSpy).not.toHaveBeenCalled();
          expect(scene.pendingBossCeremonies.length).toBe(0);

          scene.scheduleBossCeremony(400, () => defeatSpy({} as never), { isVictoryCeremony: true });
          scene.openBaseCampFromSettlement();
          expect(scene.pendingBossCeremonies.length).toBe(0);

          scene.scheduleBossCeremony(400, () => defeatSpy({} as never), { isVictoryCeremony: true });
          scene.dispose();
          expect(scene.pendingBossCeremonies.length).toBe(0);
        } finally {
          scene.dispose();
        }
      }
    });
  });

  // ===========================================================================
  // [R64-3] Mid-battle/mid-boss resume shifted-element prewarm + warmup
  // renderBattleStage state/backdrop isolation
  // ===========================================================================
  describe('[R64-3] Mid-battle/mid-boss resume shifted-element prewarm & warmup renderBattleStage isolation', () => {
    it('warms live enemy shifted element on mid-battle resume, falls back safely on invalid element, and refreshes activeBattleTag on element shift', () => {
      installStubCanvasDom();
      const f5Explore = descendToFloor(20261210, 5);
      const f5BossBattle = enterBossBattle(f5Explore, 'ember_brazier');

      // Resumed Phase 3 Warden Brazier shifted to 'earth' + custom escort shifted to 'water' + corrupted invalid element
      const phase3State: RunState = {
        ...f5BossBattle,
        dungeon: { ...f5BossBattle.dungeon, encounters: [], eliteTrials: [] },
        battle: {
          ...f5BossBattle.battle!,
          enemies: [
            { ...f5BossBattle.battle!.enemies[0]!, speciesId: 'ember_brazier', element: 'earth' },
            makeEnemyInstance('e_custom_shift', 'corrode_moss', 'back', 60, 60, 'water'),
            {
              ...makeEnemyInstance('e_invalid_el', 'seal_stele', 'back', 60, 60),
              element: 'corrupted_void' as unknown as Element,
            },
          ],
          bossState:
            f5BossBattle.battle!.bossState !== undefined
              ? { ...f5BossBattle.battle!.bossState, phase: 3 }
              : undefined,
        },
      };

      const specs = collectFloorPrewarmCreatureSpecs(phase3State, null, CONTENT_PACK);
      const partyCount = phase3State.party.members.length;

      // Priority 2 immediately warms live shifted element for resumed Phase 3 boss & shifted escort
      expect(specs[partyCount]).toMatchObject({
        speciesId: 'ember_brazier',
        element: 'earth',
        facing: 'left',
        isBoss: true,
      });
      expect(specs[partyCount + 1]).toMatchObject({
        speciesId: 'corrode_moss',
        element: 'water',
        facing: 'left',
        isBoss: false,
      });
      // Invalid element falls back cleanly to seal_stele's canonical element ('earth')
      expect(specs[partyCount + 2]).toMatchObject({
        speciesId: 'seal_stele',
        element: 'earth',
        facing: 'left',
        isBoss: false,
      });

      // Verify activeBattleTag refreshes prewarmFloorAssets() when a live enemy shifts element (e.g. earth -> fire)
      const scene = new ExploreScene() as unknown as ExploreSceneR64Access;
      scene.stageCtx = createRecordingCanvas2DContext().ctx;
      scene.fontAtlasPrewarmed = true;
      try {
        const f3Explore = descendToFloor(20261210, 3);
        const kilnBattle = enterBossBattle(f3Explore, 'ember_kiln');
        const phase1Kiln: RunState = {
          ...kilnBattle,
          dungeon: { ...kilnBattle.dungeon, encounters: [], eliteTrials: [] },
          battle: {
            ...kilnBattle.battle!,
            enemies: [{ ...kilnBattle.battle!.enemies[0]!, speciesId: 'ember_kiln', element: 'earth' }],
          },
        };
        const phase2Kiln: RunState = {
          ...phase1Kiln,
          battle: {
            ...phase1Kiln.battle!,
            enemies: [{ ...phase1Kiln.battle!.enemies[0]!, speciesId: 'ember_kiln', element: 'fire' }],
          },
        };

        recordedPrewarmCalls.length = 0;
        scene.runState = phase1Kiln;
        scene.prewarmFloorAssets();
        expect(recordedPrewarmCalls.length).toBe(1);
        const tagPhase1 = scene.prewarmedFloorTag;

        // Element shift earth -> fire MUST change prewarmedFloorTag and trigger prewarm refresh!
        scene.runState = phase2Kiln;
        scene.prewarmFloorAssets();
        expect(scene.prewarmedFloorTag).not.toBe(tagPhase1);
        expect(recordedPrewarmCalls.length).toBe(2);
        expect(
          recordedPrewarmCalls[1]!.specs.some(
            (s) => s.speciesId === 'ember_kiln' && s.element === 'fire' && s.isBoss === true,
          ),
        ).toBe(true);
      } finally {
        scene.dispose();
      }
    });

    it('isolates warmup renderBattleStage() in prewarmFloorAssets() so mid-battle resume never mutates target lock, vfx boss HUD flag, cachedSynergyHudInBattle, or battleBackdropCanvas/Key and avoids double-bake', () => {
      const f3Explore = descendToFloor(20261210, 3);
      const bossBattle = enterBossBattle(f3Explore, 'corrode_abyss');
      const threeFoeBossState: RunState = {
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemies: [
            bossBattle.battle!.enemies[0]!,
            makeEnemyInstance('foe_escort_dead', 'corrode_silt', 'back', 0, 80),
            makeEnemyInstance('foe_escort_resume', 'corrode_silt', 'back', 80, 80),
          ],
        },
      };

      const { scene } = createHeadlessScene(threeFoeBossState);
      try {
        expect(scene.currentVm.phase).toBe('battle');

        // Seed live mid-battle state (e.g. player locked onto Phase-2 Escort[2]) + already-baked backdrop before triggering first-time Frame-0 warmup
        scene.selectedTargetIndex = 2;
        scene.hasManualTargetSelection = true;
        scene.cachedSynergyHudInBattle = true;
        const preservedCanvas = {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          getContext: () => createRecordingCanvas2DContext().ctx,
        } as unknown as HTMLCanvasElement;
        scene.battleBackdropCanvas = preservedCanvas;
        scene.battleBackdropKey = 'preserved-mid-battle-backdrop-key';

        const setBossHudSpy = vi.spyOn(scene.vfx, 'setBossHudActive');
        const bakeBackdropSpy = vi.spyOn(scene, 'bakeBattleBackdropCanvas');

        scene.fontAtlasPrewarmed = false;
        scene.prewarmedFloorTag = '';
        scene.prewarmFloorAssets();

        // Warmup ran (GPU warmup canvas created & armed)
        expect(scene.fontAtlasPrewarmed).toBe(true);
        expect(scene.gpuWarmupCanvas).not.toBeNull();
        expect(scene.gpuWarmupReleaseFrames).toBe(2);

        // Zero state mutations & zero redundant 1280x720 backdrop bake!
        expect(scene.selectedTargetIndex).toBe(2);
        expect(scene.hasManualTargetSelection).toBe(true);
        expect(setBossHudSpy).not.toHaveBeenCalled();
        expect(scene.cachedSynergyHudInBattle).toBe(true);
        expect(scene.battleBackdropCanvas).toBe(preservedCanvas);
        expect(scene.battleBackdropKey).toBe('preserved-mid-battle-backdrop-key');
        expect(bakeBackdropSpy).toHaveBeenCalledTimes(0);

        // Also test fresh mid-battle resume sequence (prewarmFloorAssets -> redrawStage):
        // bakeBattleBackdropCanvas must run ONCE total (on redrawStage, never during warmup)!
        scene.fontAtlasPrewarmed = false;
        scene.prewarmedFloorTag = '';
        scene.battleBackdropCanvas = null;
        scene.battleBackdropKey = '';
        bakeBackdropSpy.mockClear();

        scene.prewarmFloorAssets();
        expect(bakeBackdropSpy).toHaveBeenCalledTimes(0);
        scene.redrawStage();
        expect(bakeBackdropSpy).toHaveBeenCalledTimes(1);
      } finally {
        scene.dispose();
      }
    });

    it('[R64-3-P2] leaves railSpriteCache keys and size completely untouched during Frame-0 warmup renderBattleStage(..., true) (zero preview-badge leak or eviction)', () => {
      const f1State = descendToFloor(20261210, 1);
      const { scene } = createHeadlessScene(f1State);
      try {
        const warmupBattle = createPreviewViewModelSource('battle').getSnapshot().battle;
        expect(warmupBattle).not.toBeNull();

        // 1. Seed railSpriteCache with a single sentinel entry and run renderBattleStage(..., isWarmup = true)
        scene.railSpriteCache.clear();
        const sentinelCanvas = { width: 28, height: 28 } as HTMLCanvasElement;
        scene.railSpriteCache.set('sentinel|echo|metal|right', sentinelCanvas);
        const keysBeforeDirect = [...scene.railSpriteCache.keys()];

        const warmRec = createRecordingCanvas2DContext();
        scene.renderBattleStage(
          warmRec.ctx,
          warmupBattle!,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          true,
        );

        expect(scene.railSpriteCache.size).toBe(keysBeforeDirect.length);
        expect([...scene.railSpriteCache.keys()]).toEqual(keysBeforeDirect);
        expect(scene.railSpriteCache.get('sentinel|echo|metal|right')).toBe(sentinelCanvas);

        // 2. At exact capacity (32 entries), warmup renderBattleStage(..., true) MUST NOT evict or clear railSpriteCache
        scene.railSpriteCache.clear();
        for (let i = 0; i < 32; i += 1) {
          scene.railSpriteCache.set(`cap_${i}|seal|earth|left`, { width: 28, height: 28 } as HTMLCanvasElement);
        }
        const capKeysBefore = [...scene.railSpriteCache.keys()];
        scene.renderBattleStage(
          warmRec.ctx,
          warmupBattle!,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          true,
        );
        expect(scene.railSpriteCache.size).toBe(32);
        expect([...scene.railSpriteCache.keys()]).toEqual(capKeysBefore);

        // 3. Full prewarmFloorAssets() with fontAtlasPrewarmed = false must ONLY cache floor specs (zero preview-only rail badges leaked)
        scene.railSpriteCache.clear();
        scene.prewarmedFloorTag = '';
        scene.fontAtlasPrewarmed = true;
        scene.prewarmFloorAssets();
        const expectedFloorKeys = [...scene.railSpriteCache.keys()];

        scene.railSpriteCache.clear();
        scene.prewarmedFloorTag = '';
        scene.fontAtlasPrewarmed = false;
        scene.prewarmFloorAssets();
        expect([...scene.railSpriteCache.keys()]).toEqual(expectedFloorKeys);
      } finally {
        scene.dispose();
      }
    });
  });

  // ===========================================================================
  // [R63-1b][P1] Prototype-key guard on ELEMENT_COLORS in drawBackFoeMiniPlate
  // ===========================================================================
  describe('[R63-1b][P1] drawBackFoeMiniPlate prototype-key guard on ELEMENT_COLORS', () => {
    it('does not crash on prototype-key foe.element (toString, constructor, valueOf, __proto__) and falls back cleanly while preserving valid element strokes', () => {
      const f1State = descendToFloor(20261210, 1);
      const { scene } = createHeadlessScene(f1State);
      try {
        const makeStrokeRecorder = () => {
          const strokes: string[] = [];
          const rec = createRecordingCanvas2DContext();
          const origStroke = rec.ctx.stroke;
          rec.ctx.stroke = () => {
            strokes.push(String(rec.ctx.strokeStyle));
            (origStroke as () => void).call(rec.ctx);
          };
          return { ctx: rec.ctx, strokes };
        };

        for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__'] as const) {
          const { ctx, strokes } = makeStrokeRecorder();
          const badFoe = makeMinimalUnitView({
            instanceId: `foe_proto_${badKey}`,
            name: '异蚀兽',
            element: badKey as unknown as ElementId,
          });
          expect(
            () =>
              scene.drawBackFoeMiniPlate(
                ctx,
                badFoe,
                BATTLE_STAGE_SLOTS.foeBackSlots[0],
                null,
                false,
                false,
                [],
                null,
              ),
            `drawBackFoeMiniPlate must not throw on prototype key "${badKey}"`,
          ).not.toThrow();
          // Stroke color for emblem ring must be a valid rgba(...) derived from PALETTE.textPrimary (never Function / NaN)
          expect(strokes.some((s) => s.includes('NaN') || s.includes('function'))).toBe(false);
          expect(strokes.length).toBeGreaterThanOrEqual(2);
        }

        // Control: valid element ('metal') continues rendering with ELEMENT_COLORS.metal
        const { ctx: metalCtx, strokes: metalStrokes } = makeStrokeRecorder();
        const metalFoe = makeMinimalUnitView({
          instanceId: 'foe_valid_metal',
          name: '金纹兽',
          element: 'metal',
        });
        expect(() =>
          scene.drawBackFoeMiniPlate(
            metalCtx,
            metalFoe,
            BATTLE_STAGE_SLOTS.foeBackSlots[0],
            null,
            false,
            false,
            [],
            null,
          ),
        ).not.toThrow();
        expect(
          metalStrokes.some((s) => s.toUpperCase() === ELEMENT_COLORS.metal.toUpperCase()),
        ).toBe(true);
        expect(PALETTE.textPrimary).toBeTruthy();
      } finally {
        scene.dispose();
      }
    });

    it('[R63-1b-P2] does not throw on Object.create(null) and does not coerce array ["fire"] via ToPropertyKey in drawBackFoeMiniPlate', () => {
      const f1State = descendToFloor(20261210, 1);
      const { scene } = createHeadlessScene(f1State);
      try {
        const makeStrokeRecorder = () => {
          const strokes: string[] = [];
          const rec = createRecordingCanvas2DContext();
          const origStroke = rec.ctx.stroke;
          rec.ctx.stroke = () => {
            strokes.push(String(rec.ctx.strokeStyle));
            (origStroke as () => void).call(rec.ctx);
          };
          return { ctx: rec.ctx, strokes };
        };

        // 1. Object.create(null) has no toString/valueOf -> ToPropertyKey would throw TypeError if not typeof === 'string' guarded
        const nullProtoObj = Object.create(null) as unknown as ElementId;
        const { ctx: nullProtoCtx, strokes: nullProtoStrokes } = makeStrokeRecorder();
        const nullProtoFoe = makeMinimalUnitView({
          instanceId: 'foe_null_proto_obj',
          name: '异蚀兽',
          element: nullProtoObj,
        });
        expect(() =>
          scene.drawBackFoeMiniPlate(
            nullProtoCtx,
            nullProtoFoe,
            BATTLE_STAGE_SLOTS.foeBackSlots[0],
            null,
            false,
            false,
            [],
            null,
          ),
        ).not.toThrow();
        expect(nullProtoStrokes.length).toBeGreaterThanOrEqual(2);

        // 2. ['fire'] array must NOT coerce to 'fire' via ToPropertyKey and must NOT draw ELEMENT_COLORS.fire
        const { ctx: arrayCtx, strokes: arrayStrokes } = makeStrokeRecorder();
        const arrayElemFoe = makeMinimalUnitView({
          instanceId: 'foe_array_fire',
          name: '异蚀兽',
          element: ['fire'] as unknown as ElementId,
        });
        expect(() =>
          scene.drawBackFoeMiniPlate(
            arrayCtx,
            arrayElemFoe,
            BATTLE_STAGE_SLOTS.foeBackSlots[0],
            null,
            false,
            false,
            [],
            null,
          ),
        ).not.toThrow();
        expect(
          arrayStrokes.some((s) => s.toUpperCase() === ELEMENT_COLORS.fire.toUpperCase()),
        ).toBe(false);
        expect(arrayStrokes).not.toContain(withAlpha(ELEMENT_COLORS.fire, 0.72));
        // R69-B8V ([R146-3][P1]): drawBackFoeMiniPlate strokes the element ring with opaque elemColor (PALETTE.textPrimary fallback) for 13-model >=3.0:1 bilinear contrast
        expect(arrayStrokes).toContain(PALETTE.textPrimary);
      } finally {
        scene.dispose();
      }
    });
  });

  // ===========================================================================
  // [R63-3][P2] Clear stale floor/backdrop/theme references on descend,
  // restart, openBaseCampFromSettlement, and teardownResources
  // ===========================================================================
  describe('[R63-3][P2] Clear old-floor & post-teardown references in ExploreScene', () => {
    it('clears battleBackdropDungeonRef and battleBackdropSecretRoomsRef on floor_descended, restart, and openBaseCampFromSettlement', () => {
      const f1State = createRun(20261210, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
        secretRoomMode: true,
      });
      const { scene } = createHeadlessScene(f1State);
      try {
        const fakeSecretRooms = [{ id: 'sr_old', revealed: false, claimed: false }];

        // 1. floor_descended in updatePresentationState()
        scene.battleBackdropKey = 'f1-backdrop-key';
        scene.battleBackdropDungeonRef = scene.currentVm.dungeon;
        scene.battleBackdropSecretRoomsRef = fakeSecretRooms;
        const descendedState: RunState = {
          ...f1State,
          tick: f1State.tick + 1,
          floor: 2,
          lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
        };
        scene.updatePresentationState({ type: 'descend' }, f1State, descendedState, null);
        expect(scene.battleBackdropKey).toBe('');
        expect(scene.battleBackdropDungeonRef).toBeNull();
        expect(scene.battleBackdropSecretRoomsRef).toBeUndefined();

        // 2. restart in updatePresentationState()
        scene.battleBackdropKey = 'f2-backdrop-key';
        scene.battleBackdropDungeonRef = scene.currentVm.dungeon;
        scene.battleBackdropSecretRoomsRef = fakeSecretRooms;
        scene.updatePresentationState({ type: 'restart' }, descendedState, f1State, null);
        expect(scene.battleBackdropKey).toBe('');
        expect(scene.battleBackdropDungeonRef).toBeNull();
        expect(scene.battleBackdropSecretRoomsRef).toBeUndefined();

        // 3. openBaseCampFromSettlement()
        scene.battleBackdropKey = 'settlement-backdrop-key';
        scene.battleBackdropDungeonRef = scene.currentVm.dungeon;
        scene.battleBackdropSecretRoomsRef = fakeSecretRooms;
        scene.openBaseCampFromSettlement();
        expect(scene.battleBackdropKey).toBe('');
        expect(scene.battleBackdropDungeonRef).toBeNull();
        expect(scene.battleBackdropSecretRoomsRef).toBeUndefined();
      } finally {
        scene.dispose();
      }
    });

    it('clears lastDungeonSource, lastFloorThemeSource, and lastSecretRoomsSource during teardownResources()', () => {
      const f1State = createRun(20261210, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
        secretRoomMode: true,
      });
      const { scene } = createHeadlessScene(f1State);
      try {
        expect(scene.lastDungeonSource).not.toBeNull();
        expect(scene.lastFloorThemeSource).toBeDefined();
        expect(scene.lastSecretRoomsSource).toBeDefined();

        scene.teardownResources(false);

        expect(scene.lastDungeonSource).toBeNull();
        expect(scene.lastFloorThemeSource).toBeUndefined();
        expect(scene.lastSecretRoomsSource).toBeUndefined();
        expect(scene.battleBackdropKey).toBe('');
        expect(scene.battleBackdropDungeonRef).toBeNull();
        expect(scene.battleBackdropSecretRoomsRef).toBeUndefined();
      } finally {
        scene.dispose();
      }
    });
  });
});
