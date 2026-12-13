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
      public readonly events = { off: () => {}, once: () => {} };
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
import {
  BattleEntranceDirector,
  type BattleEntranceSnapshot,
} from '../src/render/battleEntrance';
import type { BossStageHudView } from '../src/render/bossStage';
import {
  ExploreScene,
  computeBossArriveOverlayAlphaScale,
} from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';

function makeBattleRunState(seed = 3): RunState {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const enc = st.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter found');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: st.dungeon.playerPos.x, y: st.dungeon.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${st.dungeon.playerPos.x},${st.dungeon.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < st.dungeon.width &&
        ny < st.dungeon.height &&
        st.dungeon.tiles[ny * st.dungeon.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    st = next;
  }
  throw new Error('Failed to enter battle state');
}

function makeF5BossStage(): BossStageHudView {
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'fire',
    hp: 260,
    maxHp: 260,
    shield: 42,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '熔炉初燃',
    phaseThresholdsBp: [7000, 4000],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 30,
    charge: null,
    intentSummary: null,
  };
}

function makeBossMidFadeSnapshot(): BattleEntranceSnapshot {
  const dir = new BattleEntranceDirector();
  dir.start({
    isBoss: true,
    reducedMotion: false,
    enemyWorldPos: { x: 6, y: 5 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: '炉烬兽',
    seed: 42,
  });
  dir.update(1.14);
  const snap = dir.getSnapshot();
  expect(snap.active).toBe(true);
  expect(snap.phase).toBe('arrive');
  const scale = computeBossArriveOverlayAlphaScale(snap);
  expect(scale).toBeGreaterThan(0.05);
  expect(scale).toBeLessThan(0.95);
  return snap;
}

function createProtoScene(): Record<string, unknown> {
  return Object.create(ExploreScene.prototype) as Record<string, unknown>;
}

describe('R16 Commit 14 (@mon-core R97): ExploreScene prototype-stub & hostile globalAlpha guards', () => {
  it('1. [R97-1][P2] skipBattleEntrance and dismissActiveBattleEntranceOnAction never throw on bare or partial Object.create(ExploreScene.prototype) stubs', () => {
    // 1a. Bare prototype stub: both battleEntrance and vfx are undefined
    const bare = createProtoScene();
    expect(() => (bare['skipBattleEntrance'] as (redraw?: boolean) => void)(true)).not.toThrow();
    expect(() => (bare['skipBattleEntrance'] as (redraw?: boolean) => void)(false)).not.toThrow();
    expect(() =>
      (bare['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(true),
    ).not.toThrow();
    expect(() =>
      (bare['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(false),
    ).not.toThrow();

    // 1b. Partial / non-function method stubs
    const malformed = createProtoScene();
    malformed['battleEntrance'] = { skip: 123, isActive: 'yes', isInputLocked: null };
    malformed['vfx'] = { skipBossIntro: 'not-a-fn' };
    expect(() => (malformed['skipBattleEntrance'] as (redraw?: boolean) => void)(true)).not.toThrow();
    expect(() =>
      (malformed['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(true),
    ).not.toThrow();

    // 1c. Partial battleEntrance with isActive/skip but missing getSnapshot & missing vfx,
    //     plus battle currentVm and uninitialized (undefined) pendingBattleStartFeedback
    const skipSpyDirect = vi.fn(() => true);
    const partialDirect = createProtoScene();
    partialDirect['battleEntrance'] = { isActive: () => true, skip: skipSpyDirect };
    partialDirect['battleEntranceExploreVm'] = { phase: 'explore' };
    partialDirect['battleEntranceExploreDungeonView'] = { dummy: true };
    partialDirect['battleEntranceExploreSprites'] = [{}];
    partialDirect['currentVm'] = { phase: 'battle', battle: { isBoss: true } };
    expect(() =>
      (partialDirect['skipBattleEntrance'] as (redraw?: boolean) => void)(true),
    ).not.toThrow();
    expect(skipSpyDirect).toHaveBeenCalledTimes(1);
    expect(partialDirect['battleEntranceExploreVm']).toBeNull();
    expect(partialDirect['battleEntranceExploreDungeonView']).toBeNull();
    expect(partialDirect['battleEntranceExploreSprites']).toEqual([]);

    const skipSpyDismiss = vi.fn(() => true);
    const partialUnlocked = createProtoScene();
    partialUnlocked['battleEntrance'] = {
      isInputLocked: () => false,
      isActive: () => true,
      skip: skipSpyDismiss,
    };
    partialUnlocked['battleEntranceExploreVm'] = { phase: 'explore' };
    partialUnlocked['battleEntranceExploreDungeonView'] = { dummy: true };
    partialUnlocked['battleEntranceExploreSprites'] = [{}];
    partialUnlocked['currentVm'] = { phase: 'battle', battle: { isBoss: true } };
    expect(() =>
      (partialUnlocked['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(true),
    ).not.toThrow();
    expect(skipSpyDismiss).toHaveBeenCalledTimes(1);
    expect(partialUnlocked['battleEntranceExploreVm']).toBeNull();
    expect(partialUnlocked['battleEntranceExploreDungeonView']).toBeNull();
    expect(partialUnlocked['battleEntranceExploreSprites']).toEqual([]);

    // 1d. Unlocked active battleEntrance without skip(), while vfx.skipBossIntro exists
    const vfxSkipOnly = vi.fn();
    const missingSkip = createProtoScene();
    missingSkip['battleEntrance'] = { isInputLocked: () => false, isActive: () => true };
    missingSkip['vfx'] = { skipBossIntro: vfxSkipOnly };
    expect(() =>
      (missingSkip['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(false),
    ).not.toThrow();
    expect(vfxSkipOnly).toHaveBeenCalledTimes(1);

    // 1e. Positive control: full stub invokes both battleEntrance.skip() and vfx.skipBossIntro()
    const fullSkip = vi.fn(() => true);
    const fullVfxSkip = vi.fn();
    const fullStub = createProtoScene();
    fullStub['battleEntrance'] = {
      isInputLocked: () => false,
      isActive: () => true,
      skip: fullSkip,
      getSnapshot: () => ({ active: false, renderScene: 'battle', hudAlpha: 1 }),
    };
    fullStub['vfx'] = { skipBossIntro: fullVfxSkip };
    expect(() =>
      (fullStub['dismissActiveBattleEntranceOnAction'] as (redraw?: boolean) => void)(false),
    ).not.toThrow();
    expect(fullSkip).toHaveBeenCalledTimes(1);
    expect(fullVfxSkip).toHaveBeenCalledTimes(1);
  });

  it('2. [R97-1][P2] dispatch() never throws when battleEntrance or vfx (or their methods) are missing on Object.create(ExploreScene.prototype)', () => {
    const battleState = makeBattleRunState(3);
    const makeDispatchStub = (): Record<string, unknown> => {
      const stub = createProtoScene();
      stub['isPreview'] = false;
      stub['runState'] = battleState;
      stub['currentVm'] = { phase: 'battle', battle: null };
      stub['battleOutroRemainingSec'] = 0;
      stub['persistProgressAfterStep'] = vi.fn();
      stub['updatePresentationState'] = vi.fn();
      stub['refreshViewModel'] = vi.fn();
      stub['observeFunnelStep'] = vi.fn();
      stub['triggerFeedbackForStep'] = vi.fn();
      stub['syncAmbience'] = vi.fn();
      stub['redrawStage'] = vi.fn();
      return stub;
    };

    // 2.0 Bare prototype stub (runState undefined): dispatch returns cleanly without throwing
    const bareDispatch = createProtoScene();
    expect(() =>
      (bareDispatch['dispatch'] as (input: unknown) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();

    // 2a. Missing battleEntrance & missing vfx
    const missingBoth = makeDispatchStub();
    expect(() =>
      (missingBoth['dispatch'] as (input: unknown) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();
    expect((missingBoth['runState'] as RunState).tick).toBeGreaterThan(battleState.tick);

    // 2b. Active battleEntrance missing reset() + missing vfx
    const hudAlphaSpy = vi.fn();
    const missingReset = makeDispatchStub();
    missingReset['battleEntrance'] = { isActive: () => true };
    missingReset['hud'] = { setBattleHudAlpha: hudAlphaSpy };
    missingReset['battleEntranceExploreVm'] = { dummy: true };
    missingReset['battleEntranceExploreDungeonView'] = { dummy: true };
    missingReset['battleEntranceExploreSprites'] = [{}];
    missingReset['pendingBattleStartFeedback'] = { dummy: true };
    expect(() =>
      (missingReset['dispatch'] as (input: unknown) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();
    expect((missingReset['runState'] as RunState).tick).toBeGreaterThan(battleState.tick);
    expect(missingReset['battleEntranceExploreVm']).toBeNull();
    expect(missingReset['battleEntranceExploreDungeonView']).toBeNull();
    expect(missingReset['battleEntranceExploreSprites']).toEqual([]);
    expect(missingReset['pendingBattleStartFeedback']).toBeNull();
    expect(missingReset['lastSyncedBattleHudAlpha']).toBe(1);
    expect(hudAlphaSpy).toHaveBeenCalledWith(1);

    // 2c. Active battleEntrance with reset(), vfx object missing skipBossIntro()
    const resetSpy = vi.fn();
    const missingVfxMethod = makeDispatchStub();
    missingVfxMethod['battleEntrance'] = { isActive: () => true, reset: resetSpy };
    missingVfxMethod['vfx'] = {};
    expect(() =>
      (missingVfxMethod['dispatch'] as (input: unknown) => void)({
        type: 'use_skill',
        skillIndex: 0,
      }),
    ).not.toThrow();
    expect(resetSpy).toHaveBeenCalledTimes(1);

    // 2d. Positive control: full battleEntrance + vfx invokes both reset() and skipBossIntro()
    const okReset = vi.fn();
    const okSkipIntro = vi.fn();
    const fullDispatch = makeDispatchStub();
    fullDispatch['battleEntrance'] = { isActive: () => true, reset: okReset };
    fullDispatch['vfx'] = { skipBossIntro: okSkipIntro };
    expect(() =>
      (fullDispatch['dispatch'] as (input: unknown) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();
    expect(okReset).toHaveBeenCalledTimes(1);
    expect(okSkipIntro).toHaveBeenCalledTimes(1);
  });

  it('3. [R97-2][P2] redrawStage boss-arrive mid-fade block preserves saveCount === restoreCount on read-only, throwing-getter, throwing-setter, and throwing-drawOverlay Canvas stubs', () => {
    const midFadeSnap = makeBossMidFadeSnapshot();
    const expectedScale = computeBossArriveOverlayAlphaScale(midFadeSnap);

    const makeStageScene = (
      ctx: CanvasRenderingContext2D,
      drawOverlay: (c: CanvasRenderingContext2D, w: number, h: number) => void,
    ): Record<string, unknown> => {
      const scene = createProtoScene();
      scene['stageCtx'] = ctx;
      scene['stageTexture'] = { refresh: vi.fn() };
      scene['usingDirectGameCanvas'] = false;
      scene['rendererClearsBeforeRender'] = true;
      scene['gpuWarmupReleaseFrames'] = 0;
      scene['elapsedSec'] = 0.5;
      scene['reducedMotion'] = false;
      scene['reducedStimulus'] = false;
      scene['currentVm'] = {
        phase: 'battle',
        battle: {
          isBoss: true,
          bossStage: makeF5BossStage(),
        },
      };
      scene['renderBattleStage'] = vi.fn();
      scene['battleEntrance'] = {
        getSnapshot: () => midFadeSnap,
        drawOverlay,
      };
      return scene;
    };

    // 3a. Read-only globalAlpha (getter-only throws TypeError on assignment in strict mode)
    {
      let saveCount = 0;
      let restoreCount = 0;
      const drawOverlay = vi.fn();
      const rawCtx = {
        save() {
          saveCount += 1;
        },
        restore() {
          restoreCount += 1;
        },
        setTransform() {},
        clearRect() {},
        translate() {},
        scale() {},
      };
      Object.defineProperty(rawCtx, 'globalAlpha', {
        get() {
          return 1;
        },
        enumerable: true,
        configurable: true,
      });

      const scene = makeStageScene(rawCtx as unknown as CanvasRenderingContext2D, drawOverlay);
      expect(() => (scene['redrawStage'] as () => void)()).not.toThrow();
      expect(drawOverlay).toHaveBeenCalledTimes(1);
      expect(saveCount).toBeGreaterThanOrEqual(2);
      expect(saveCount).toBe(restoreCount);
    }

    // 3b. Throwing getter AND throwing setter on globalAlpha
    {
      let saveCount = 0;
      let restoreCount = 0;
      const drawOverlay = vi.fn();
      const rawCtx = {
        save() {
          saveCount += 1;
        },
        restore() {
          restoreCount += 1;
        },
        setTransform() {},
        clearRect() {},
        translate() {},
        scale() {},
      };
      Object.defineProperty(rawCtx, 'globalAlpha', {
        get() {
          throw new Error('hostile globalAlpha getter');
        },
        set() {
          throw new Error('hostile globalAlpha setter');
        },
        enumerable: true,
        configurable: true,
      });

      const scene = makeStageScene(rawCtx as unknown as CanvasRenderingContext2D, drawOverlay);
      expect(() => (scene['redrawStage'] as () => void)()).not.toThrow();
      expect(drawOverlay).toHaveBeenCalledTimes(1);
      expect(saveCount).toBeGreaterThanOrEqual(2);
      expect(saveCount).toBe(restoreCount);
    }

    // 3c. drawOverlay throws AND restoring globalAlpha in finally also throws:
    //     ctx.restore() must STILL run first (saveCount === restoreCount) and original error must propagate
    {
      let saveCount = 0;
      let restoreCount = 0;
      let writeCount = 0;
      let currentAlpha = 0.9;
      const rawCtx = {
        save() {
          saveCount += 1;
        },
        restore() {
          restoreCount += 1;
        },
        setTransform() {},
        clearRect() {},
        translate() {},
        scale() {},
      };
      Object.defineProperty(rawCtx, 'globalAlpha', {
        get() {
          return currentAlpha;
        },
        set(v: number) {
          writeCount += 1;
          if (writeCount >= 2) {
            throw new Error('hostile globalAlpha restore setter');
          }
          currentAlpha = v;
        },
        enumerable: true,
        configurable: true,
      });

      const scene = makeStageScene(rawCtx as unknown as CanvasRenderingContext2D, () => {
        throw new Error('synthetic drawOverlay failure');
      });
      expect(() => (scene['redrawStage'] as () => void)()).toThrow('synthetic drawOverlay failure');
      expect(saveCount).toBeGreaterThanOrEqual(2);
      expect(saveCount).toBe(restoreCount);
    }

    // 3d. Positive control: non-stacking writable globalAlpha stub fades during drawOverlay & restores afterward
    {
      let saveCount = 0;
      let restoreCount = 0;
      let currentAlpha = 0.8;
      let observedOverlayAlpha = -1;
      const rawCtx = {
        save() {
          saveCount += 1;
        },
        restore() {
          restoreCount += 1;
        },
        setTransform() {},
        clearRect() {},
        translate() {},
        scale() {},
        get globalAlpha() {
          return currentAlpha;
        },
        set globalAlpha(v: number) {
          currentAlpha = v;
        },
      };

      const scene = makeStageScene(rawCtx as unknown as CanvasRenderingContext2D, (c) => {
        observedOverlayAlpha = c.globalAlpha;
      });
      expect(() => (scene['redrawStage'] as () => void)()).not.toThrow();
      expect(observedOverlayAlpha).toBeCloseTo(0.8 * expectedScale, 4);
      expect(currentAlpha).toBeCloseTo(0.8, 6);
      expect(saveCount).toBeGreaterThanOrEqual(2);
      expect(saveCount).toBe(restoreCount);
    }
  });
});
