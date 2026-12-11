import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserMockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  gameRunning: false,
  directCanvasMode: false,
  gameCanvas: null as MockHtmlCanvasElement | null,
  gameContext: null as CanvasRenderingContext2D | null,
  fallbackStageCtx: null as CanvasRenderingContext2D | null,
}));

vi.mock('phaser', () => ({
  default: {
    CANVAS: 1,
    WEBGL: 2,
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => phaserMockState.fallbackStageCtx,
          refresh: () => {},
        }),
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly scale = {
        on: () => {},
        off: () => {},
      };
      public readonly cameras = {
        main: { transparent: true },
      };
      public readonly game = {
        get isBooted(): boolean {
          return phaserMockState.gameBooted;
        },
        get isRunning(): boolean {
          return phaserMockState.gameRunning;
        },
        get loop(): { readonly running: boolean } {
          return { running: phaserMockState.loopRunning };
        },
        get renderer(): {
          readonly type: number;
          readonly config: { readonly clearBeforeRender: boolean };
          readonly gameCanvas: MockHtmlCanvasElement | null;
          readonly gameContext: CanvasRenderingContext2D | null;
        } | null {
          if (!phaserMockState.directCanvasMode) {
            return null;
          }
          return {
            type: 1,
            config: { clearBeforeRender: false },
            gameCanvas: phaserMockState.gameCanvas,
            gameContext: phaserMockState.gameContext,
          };
        },
        get canvas(): MockHtmlCanvasElement | null {
          return phaserMockState.gameCanvas;
        },
        get context(): CanvasRenderingContext2D | null {
          return phaserMockState.gameContext;
        },
      };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
    Scale: {
      Events: {
        RESIZE: 'resize',
      },
    },
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import {
  DEFAULT_HALO_ATLAS_HEIGHT,
  DEFAULT_HALO_ATLAS_WIDTH,
  type HaloTextAtlas,
} from '../src/render/haloTextAtlas';
import { PALETTE } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Browser-Like HTMLCanvasElement + Canvas2D Harness
// =============================================================================

interface RecordedDrawImageCall {
  readonly source: unknown;
  readonly argCount: number;
}

interface SpyCanvas2DHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly counts: {
    strokeText: number;
    fillText: number;
    drawImage: number;
    measureText: number;
    clearRect: number;
    save: number;
    restore: number;
    getTransform: number;
  };
  readonly strokeTexts: string[];
  readonly fillTexts: string[];
  readonly drawImageCalls: RecordedDrawImageCall[];
  throwOnFontRead: boolean;
  throwOnNextFillRect: boolean;
  resetCounts: () => void;
}

class MockHtmlCanvasElement {
  public width = 0;
  public height = 0;
  public readonly style: { cursor: string } = { cursor: '' };
  public parentElement: unknown = null;
  public readonly ctxHandle: SpyCanvas2DHandle;
  public readonly listeners = new Map<string, Set<() => void>>();
  private readonly getContextMode: 'ok' | 'null' | 'throw';

  constructor(options: { readonly getContextMode?: 'ok' | 'null' | 'throw' } = {}) {
    this.getContextMode = options.getContextMode ?? 'ok';
    this.ctxHandle = createSpyCanvas2D(this);
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') {
      return null;
    }
    const isAtlasSized =
      this.width === DEFAULT_HALO_ATLAS_WIDTH && this.height === DEFAULT_HALO_ATLAS_HEIGHT;
    if (isAtlasSized && this.getContextMode === 'null') {
      return null;
    }
    if (isAtlasSized && this.getContextMode === 'throw') {
      throw new Error('simulated offscreen atlas getContext failure');
    }
    return this.ctxHandle.ctx;
  }

  public addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set<() => void>();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string): void {
    const set = this.listeners.get(type);
    if (set === undefined) {
      return;
    }
    for (const fn of set) {
      fn();
    }
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: this.width,
      bottom: this.height,
      width: this.width,
      height: this.height,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

function createSpyCanvas2D(ownerCanvas: unknown): SpyCanvas2DHandle {
  const counts = {
    strokeText: 0,
    fillText: 0,
    drawImage: 0,
    measureText: 0,
    clearRect: 0,
    save: 0,
    restore: 0,
    getTransform: 0,
  };
  const strokeTexts: string[] = [];
  const fillTexts: string[] = [];
  const drawImageCalls: RecordedDrawImageCall[] = [];

  let mA = 1;
  let mB = 0;
  let mC = 0;
  let mD = 1;
  let mE = 0;
  let mF = 0;

  let font = '600 12px monospace';
  let textAlign: CanvasTextAlign = 'left';
  let textBaseline: CanvasTextBaseline = 'alphabetic';
  let fillStyle: string | CanvasGradient | CanvasPattern = PALETTE.textPrimary;
  let strokeStyle: string | CanvasGradient | CanvasPattern = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineJoin: CanvasLineJoin = 'miter';
  let lineCap: CanvasLineCap = 'butt';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let filter = 'none';

  interface SavedState {
    mA: number;
    mB: number;
    mC: number;
    mD: number;
    mE: number;
    mF: number;
    font: string;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    fillStyle: string | CanvasGradient | CanvasPattern;
    strokeStyle: string | CanvasGradient | CanvasPattern;
    lineWidth: number;
    lineJoin: CanvasLineJoin;
    lineCap: CanvasLineCap;
    miterLimit: number;
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    filter: string;
  }
  const stack: SavedState[] = [];

  const handle: SpyCanvas2DHandle = {
    ctx: null as unknown as CanvasRenderingContext2D,
    counts,
    strokeTexts,
    fillTexts,
    drawImageCalls,
    throwOnFontRead: false,
    throwOnNextFillRect: false,
    resetCounts: () => {
      counts.strokeText = 0;
      counts.fillText = 0;
      counts.drawImage = 0;
      counts.measureText = 0;
      counts.clearRect = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.getTransform = 0;
      strokeTexts.length = 0;
      fillTexts.length = 0;
      drawImageCalls.length = 0;
    },
  };

  const makeGradient = () => ({ addColorStop: () => {} });

  const ctx = {
    canvas: ownerCanvas,
    get font() {
      if (handle.throwOnFontRead) {
        throw new Error('simulated ctx.font getter failure');
      }
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      if (Number.isFinite(v) && v > 0) {
        lineWidth = v;
      }
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    get filter() {
      return filter;
    },
    set filter(v: string) {
      filter = v;
    },
    save() {
      counts.save += 1;
      stack.push({
        mA,
        mB,
        mC,
        mD,
        mE,
        mF,
        font,
        textAlign,
        textBaseline,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineJoin,
        lineCap,
        miterLimit,
        globalAlpha,
        globalCompositeOperation,
        filter,
      });
    },
    restore() {
      counts.restore += 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        mA = prev.mA;
        mB = prev.mB;
        mC = prev.mC;
        mD = prev.mD;
        mE = prev.mE;
        mF = prev.mF;
        font = prev.font;
        textAlign = prev.textAlign;
        textBaseline = prev.textBaseline;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineJoin = prev.lineJoin;
        lineCap = prev.lineCap;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        filter = prev.filter;
      }
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      if (
        Number.isFinite(a) &&
        Number.isFinite(b) &&
        Number.isFinite(c) &&
        Number.isFinite(d) &&
        Number.isFinite(e) &&
        Number.isFinite(f)
      ) {
        mA = a;
        mB = b;
        mC = c;
        mD = d;
        mE = e;
        mF = f;
      }
    },
    resetTransform() {
      mA = 1;
      mB = 0;
      mC = 0;
      mD = 1;
      mE = 0;
      mF = 0;
    },
    getTransform() {
      counts.getTransform += 1;
      return { a: mA, b: mB, c: mC, d: mD, e: mE, f: mF };
    },
    translate(tx: number, ty: number) {
      mE = mA * tx + mC * ty + mE;
      mF = mB * tx + mD * ty + mF;
    },
    scale(sx: number, sy: number) {
      mA *= sx;
      mB *= sx;
      mC *= sy;
      mD *= sy;
    },
    rotate(rad: number) {
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const nextA = mA * cos + mC * sin;
      const nextB = mB * cos + mD * sin;
      const nextC = -mA * sin + mC * cos;
      const nextD = -mB * sin + mD * cos;
      mA = nextA;
      mB = nextB;
      mC = nextC;
      mD = nextD;
    },
    setLineDash() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {
      if (handle.throwOnNextFillRect) {
        handle.throwOnNextFillRect = false;
        throw new Error('simulated mid-frame fillRect failure');
      }
    },
    strokeRect() {},
    clearRect() {
      counts.clearRect += 1;
    },
    measureText(text: string): TextMetrics {
      counts.measureText += 1;
      const width = Math.max(8, text.length * 8);
      return {
        width,
        actualBoundingBoxAscent: 9,
        actualBoundingBoxDescent: 4,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
      } as TextMetrics;
    },
    strokeText(text: string) {
      counts.strokeText += 1;
      strokeTexts.push(text);
    },
    fillText(text: string) {
      counts.fillText += 1;
      fillTexts.push(text);
    },
    drawImage(source: unknown) {
      counts.drawImage += 1;
      drawImageCalls.push({ source, argCount: arguments.length });
    },
    createLinearGradient: () => makeGradient(),
    createRadialGradient: () => makeGradient(),
    createPattern: () => null,
  };

  (handle as { ctx: CanvasRenderingContext2D }).ctx = ctx as unknown as CanvasRenderingContext2D;
  return handle;
}

interface InstalledBrowserDom {
  readonly createdCanvases: MockHtmlCanvasElement[];
  readonly findAtlasCanvases: () => MockHtmlCanvasElement[];
  setNextOffscreenMode: (mode: 'ok' | 'null' | 'throw') => void;
  readonly restore: () => void;
}

function installBrowserDom(): InstalledBrowserDom {
  const globalRecord = globalThis as Record<string, unknown>;
  const hadDocument = Object.prototype.hasOwnProperty.call(globalRecord, 'document');
  const prevDocument = globalRecord['document'];
  const hadHtmlCanvas = Object.prototype.hasOwnProperty.call(globalRecord, 'HTMLCanvasElement');
  const prevHtmlCanvas = globalRecord['HTMLCanvasElement'];

  const createdCanvases: MockHtmlCanvasElement[] = [];
  let offscreenMode: 'ok' | 'null' | 'throw' = 'ok';

  globalRecord['HTMLCanvasElement'] = MockHtmlCanvasElement;
  globalRecord['document'] = {
    createElement: (tag: string) => {
      if (tag !== 'canvas') {
        return {
          tagName: tag.toUpperCase(),
          style: {},
          dataset: {},
          classList: {
            add: () => {},
            remove: () => {},
            contains: () => false,
            toggle: () => false,
          },
          addEventListener: () => {},
          removeEventListener: () => {},
          appendChild: () => {},
          remove: () => {},
          querySelector: () => null,
        };
      }
      const canvas = new MockHtmlCanvasElement({ getContextMode: offscreenMode });
      createdCanvases.push(canvas);
      return canvas;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
  };

  return {
    createdCanvases,
    findAtlasCanvases: () =>
      createdCanvases.filter(
        (c) => c.width === DEFAULT_HALO_ATLAS_WIDTH && c.height === DEFAULT_HALO_ATLAS_HEIGHT,
      ),
    setNextOffscreenMode: (mode: 'ok' | 'null' | 'throw') => {
      offscreenMode = mode;
    },
    restore: () => {
      if (hadDocument) {
        globalRecord['document'] = prevDocument;
      } else {
        delete globalRecord['document'];
      }
      if (hadHtmlCanvas) {
        globalRecord['HTMLCanvasElement'] = prevHtmlCanvas;
      } else {
        delete globalRecord['HTMLCanvasElement'];
      }
    },
  };
}

interface SceneInternals {
  readonly haloTextAtlas?: HaloTextAtlas;
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  usingDirectGameCanvas: boolean;
  gpuWarmupCanvas: HTMLCanvasElement | null;
  gpuWarmupReleaseFrames: number;
  fontAtlasPrewarmed: boolean;
  settlementOverlay: unknown;
  drawStageFrame(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: NonNullable<UiViewModel['battle']>['foes'][number],
    intent: NonNullable<UiViewModel['battle']>['enemyIntents'] extends readonly (infer T)[] | undefined
      ? T | null
      : null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility: number,
  ): void;
  drawWarmupFontTableSlice(
    wCtx: CanvasRenderingContext2D,
    startIdx: number,
    endExclusive: number,
  ): void;
  releaseFloorTransitionCaches(nextFloor?: number): void;
  handleDirectCanvasContextRestored(): void;
  handleSceneShutdown(): void;
  refreshViewModel(): void;
}

function asInternals(scene: ExploreScene): SceneInternals {
  return scene as unknown as SceneInternals;
}

function buildRichBattleVm(): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  if (base.battle === null) {
    throw new Error('battle preview vm unexpectedly missing battle state');
  }
  const primaryFoe = base.battle.foes[0]!;
  const backFoe = base.battle.foes[1];
  const enrichedFoes = base.battle.foes.map((foe, idx) =>
    idx === 0
      ? {
          ...foe,
          shield: 14,
          weakness: 2,
          hostility: 3,
          statuses: [
            { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'debuff' as const },
            { id: 'seal', shortLabel: '印', stacks: 1, duration: 2, tone: 'debuff' as const },
          ],
          clanTelemetry: {
            emberStacks: 2,
            emberBonusPct: 16,
            corrodeStacks: 2,
            corrodeDefShred: 4,
            corrodeEotDamage: 6,
            sealStacks: 1,
            sealSlow: 0,
            echoStacks: 1,
            pendingEcho: 0,
          },
        }
      : backFoe !== undefined && idx === 1
        ? {
            ...foe,
            shield: 6,
            statuses: [
              { id: 'seal', shortLabel: '印', stacks: 2, duration: 2, tone: 'debuff' as const },
            ],
          }
        : foe,
  );
  return {
    ...base,
    dungeon: {
      ...base.dungeon,
      floorHostility: 2,
    },
    battle: {
      ...base.battle,
      foes: enrichedFoes,
      binding: {
        ...(base.battle.binding ?? {
          targetInstanceId: primaryFoe.instanceId,
          targetSpeciesId: primaryFoe.speciesId,
          targetName: primaryFoe.name,
          chancePct: 48,
          breakdown: {
            weaknessBonusPct: 10,
            sameClanCount: 1,
            sameClanBonusPct: 8,
            hostilityPenaltyPct: 0,
          },
          bondConditionLabel: null,
          conditionMet: true,
        }),
        targetInstanceId: primaryFoe.instanceId,
        effectiveHostility: 5,
      },
    },
  };
}

function prepareExploreSceneWithStairsAndRoamer(scene: ExploreScene): UiViewModel {
  const internal = asInternals(scene);
  const run = internal.runState;
  if (run === null) {
    throw new Error('live ExploreScene unexpectedly missing runState');
  }
  const stairs = run.dungeon.stairsPos;

  // Ensure an unresolved visible chasing encounter sits near the player so both
  // drawEncounterStatusPill and drawRoamerScoutPill execute on the explore stage.
  const floorWidth = run.dungeon.width;
  const floorHeight = run.dungeon.height;
  let roamerX = stairs.x;
  let roamerY = stairs.y;
  const offsets: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [2, 0],
    [-2, 0],
  ];
  for (const [dx, dy] of offsets) {
    const nx = stairs.x + dx;
    const ny = stairs.y + dy;
    if (nx > 0 && ny > 0 && nx < floorWidth - 1 && ny < floorHeight - 1) {
      const idx = ny * floorWidth + nx;
      if (run.dungeon.tiles[idx] !== 'wall') {
        roamerX = nx;
        roamerY = ny;
        break;
      }
    }
  }
  const nextEncounters = run.dungeon.encounters.map((enc, idx) =>
    idx === 0
      ? {
          ...enc,
          resolved: false,
          aiState: 'chasing' as const,
          pos: { x: roamerX, y: roamerY },
        }
      : enc,
  );
  const playerIdx = stairs.y * floorWidth + stairs.x;
  const roamerIdx = roamerY * floorWidth + roamerX;
  const nextVisible = [...run.dungeon.visible];
  const nextExplored = [...run.dungeon.explored];
  nextVisible[playerIdx] = true;
  nextExplored[playerIdx] = true;
  nextVisible[roamerIdx] = true;
  nextExplored[roamerIdx] = true;

  internal.runState = {
    ...run,
    dungeon: {
      ...run.dungeon,
      playerPos: { x: stairs.x, y: stairs.y },
      stairsUnlocked: true,
      encounters: nextEncounters,
      visible: nextVisible,
      explored: nextExplored,
    },
  };

  internal.refreshViewModel();
  return internal.currentVm;
}

const mountedScenes: ExploreScene[] = [];
let activeDom: InstalledBrowserDom | null = null;

function trackScene(scene: ExploreScene): ExploreScene {
  mountedScenes.push(scene);
  return scene;
}

afterEach(() => {
  while (mountedScenes.length > 0) {
    const s = mountedScenes.pop()!;
    try {
      s.dispose();
    } catch {
      // Ignore cleanup errors on bare mock tests.
    }
  }
  disposeTileCaches();
  disposeCreatureCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  phaserMockState.loopRunning = false;
  phaserMockState.gameBooted = false;
  phaserMockState.gameRunning = false;
  phaserMockState.directCanvasMode = false;
  phaserMockState.gameCanvas = null;
  phaserMockState.gameContext = null;
  phaserMockState.fallbackStageCtx = null;
});

// =============================================================================
// 1. Live Battle, Explore & Settlement Atlas Caching (RED-BEFORE -> GREEN-AFTER)
// =============================================================================

describe('ExploreScene HaloTextAtlas live-loop stage caching', () => {
  it('routes all battle & explore halo labels through one bounded 512x512 atlas canvas with 0 stageCtx.strokeText and rising steady-state cache hits', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;

    phaserMockState.loopRunning = true;
    phaserMockState.gameBooted = true;
    phaserMockState.gameRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;

    // Lazy allocation invariant: create() alone allocates 0 atlas canvases.
    expect(activeDom.findAtlasCanvases()).toHaveLength(0);
    if (internal.haloTextAtlas !== undefined) {
      expect(internal.haloTextAtlas.getStats()).toEqual({
        entries: 0,
        hits: 0,
        misses: 0,
        resets: 0,
        hasCanvas: false,
      });
    }

    // ---- Battle Frames (5 repeated frames) ----
    const battleVm = buildRichBattleVm();
    stageCanvas.ctxHandle.resetCounts();

    // Frame 1: cold cache fills atlas once; stageCtx receives drawImage blits and 0 strokeText.
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);

    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(internal.haloTextAtlas).toBeDefined();
    const atlas = internal.haloTextAtlas!;

    const atlasCanvasesAfterBattle1 = activeDom.findAtlasCanvases();
    expect(atlasCanvasesAfterBattle1).toHaveLength(1);
    const atlasCanvas = atlasCanvasesAfterBattle1[0]!;

    const battleFrame1AtlasBlits = stageCanvas.ctxHandle.drawImageCalls.filter(
      (call) => call.source === atlasCanvas,
    ).length;
    expect(battleFrame1AtlasBlits).toBeGreaterThanOrEqual(8);

    const afterBattle1 = atlas.getStats();
    expect(afterBattle1.hasCanvas).toBe(true);
    expect(afterBattle1.entries).toBeGreaterThanOrEqual(8);
    expect(afterBattle1.misses).toBe(afterBattle1.entries);
    expect(atlasCanvas.ctxHandle.counts.strokeText).toBe(afterBattle1.misses);

    // Frames 2..5: steady-state battle frames must be 100% cache hits with 0 new rasterizations!
    const rasterCountAfterFrame1 = atlasCanvas.ctxHandle.counts.strokeText;
    stageCanvas.ctxHandle.resetCounts();
    for (let f = 0; f < 4; f += 1) {
      internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    }

    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(atlasCanvas.ctxHandle.counts.strokeText).toBe(rasterCountAfterFrame1);
    expect(activeDom.findAtlasCanvases()).toHaveLength(1);

    const afterBattle5 = atlas.getStats();
    expect(afterBattle5.misses).toBe(afterBattle1.misses);
    expect(afterBattle5.hits).toBeGreaterThanOrEqual(battleFrame1AtlasBlits * 4);
    const steadyBlits = stageCanvas.ctxHandle.drawImageCalls.filter(
      (call) => call.source === atlasCanvas,
    ).length;
    expect(steadyBlits).toBe(battleFrame1AtlasBlits * 4);

    // ---- Explore Frames (4 repeated frames on stairs + nearby chasing roamer) ----
    const exploreVm = prepareExploreSceneWithStairsAndRoamer(scene);
    const hitsBeforeExplore = atlas.getStats().hits;
    const entriesBeforeExplore = atlas.getStats().entries;
    stageCanvas.ctxHandle.resetCounts();

    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    const entriesAfterExplore1 = atlas.getStats().entries;
    expect(entriesAfterExplore1).toBeGreaterThan(entriesBeforeExplore);

    const exploreFrame1Blits = stageCanvas.ctxHandle.drawImageCalls.filter(
      (call) => call.source === atlasCanvas,
    ).length;
    expect(exploreFrame1Blits).toBeGreaterThanOrEqual(2);
    const rastersAfterExplore1 = atlasCanvas.ctxHandle.counts.strokeText;

    stageCanvas.ctxHandle.resetCounts();
    for (let f = 0; f < 3; f += 1) {
      internal.drawStageFrame(stageCanvas.ctxHandle.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
    }
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(atlasCanvas.ctxHandle.counts.strokeText).toBe(rastersAfterExplore1);
    expect(atlas.getStats().hits).toBeGreaterThanOrEqual(hitsBeforeExplore + exploreFrame1Blits * 3);
    expect(activeDom.findAtlasCanvases()).toHaveLength(1);

    // ---- Settlement Stage Frames (canvas fallback without DOM overlay) ----
    const settlementVm = createPreviewViewModelSource('settlement').getSnapshot();
    internal.settlementOverlay = null;
    stageCanvas.ctxHandle.resetCounts();
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    const rastersAfterSettlement1 = atlasCanvas.ctxHandle.counts.strokeText;
    const hitsAfterSettlement1 = atlas.getStats().hits;
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);

    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(atlasCanvas.ctxHandle.counts.strokeText).toBe(rastersAfterSettlement1);
    expect(atlas.getStats().hits).toBeGreaterThan(hitsAfterSettlement1);
    expect(activeDom.findAtlasCanvases()).toHaveLength(1);
  });
});

// =============================================================================
// 2. Real-Browser & Live-Loop Gates + Stage 2 CJK Prewarm Isolation
// =============================================================================

describe('ExploreScene HaloTextAtlas real-browser, stopped-loop, and warmup gates', () => {
  it('bypasses atlas completely on headless mock ctx (not instanceof HTMLCanvasElement) even when loop is running', () => {
    activeDom = installBrowserDom();
    const headlessStage = createSpyCanvas2D({ fakeCanvas: true });

    phaserMockState.loopRunning = true;
    phaserMockState.fallbackStageCtx = headlessStage.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const battleVm = buildRichBattleVm();

    headlessStage.resetCounts();
    internal.drawStageFrame(headlessStage.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);

    expect(headlessStage.counts.strokeText).toBeGreaterThanOrEqual(8);
    expect(headlessStage.counts.fillText).toBeGreaterThanOrEqual(8);
    expect(activeDom.findAtlasCanvases()).toHaveLength(0);
    expect(internal.haloTextAtlas!.getStats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 0,
      resets: 0,
      hasCanvas: false,
    });
  });

  it('bypasses atlas completely when game.loop.running === false even on a real HTMLCanvasElement ctx', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;

    phaserMockState.loopRunning = false;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const battleVm = buildRichBattleVm();

    stageCanvas.ctxHandle.resetCounts();
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);

    expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(8);
    expect(stageCanvas.ctxHandle.counts.fillText).toBeGreaterThanOrEqual(8);
    expect(activeDom.findAtlasCanvases()).toHaveLength(0);
    expect(internal.haloTextAtlas!.getStats().hasCanvas).toBe(false);
    expect(internal.haloTextAtlas!.getStats().hits).toBe(0);
  });

  it('never intercepts Stage 2 CJK font atlas prewarm (drawWarmupFontTableSlice stays direct strokeText/fillText)', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;
    const warmupCanvas = new MockHtmlCanvasElement();
    warmupCanvas.width = 640;
    warmupCanvas.height = 360;

    phaserMockState.loopRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);

    internal.drawWarmupFontTableSlice(warmupCanvas.ctxHandle.ctx, 0, 12);

    expect(warmupCanvas.ctxHandle.counts.strokeText).toBeGreaterThan(0);
    expect(warmupCanvas.ctxHandle.counts.fillText).toBeGreaterThan(0);
    expect(activeDom.findAtlasCanvases()).toHaveLength(0);
    expect(internal.haloTextAtlas!.getStats().hasCanvas).toBe(false);
  });
});

// =============================================================================
// 3. Fallback Paths & Mid-Frame Exception Unwind Safety
// =============================================================================

describe('ExploreScene HaloTextAtlas fallback and exception unwind guarantees', () => {
  it('falls back cleanly to direct strokeText/fillText when offscreen atlas getContext("2d") returns null or throws', () => {
    for (const mode of ['null', 'throw'] as const) {
      activeDom = installBrowserDom();
      const stageCanvas = new MockHtmlCanvasElement();
      stageCanvas.width = VIEWPORT.width;
      stageCanvas.height = VIEWPORT.height;

      phaserMockState.loopRunning = true;
      phaserMockState.directCanvasMode = true;
      phaserMockState.gameCanvas = stageCanvas;
      phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

      const scene = trackScene(new ExploreScene());
      scene.create();
      const internal = asInternals(scene);
      internal.gpuWarmupReleaseFrames = 0;

      // Force offscreen atlas canvas creation to return null or throw on getContext('2d').
      activeDom.setNextOffscreenMode(mode);
      stageCanvas.ctxHandle.resetCounts();

      const battleVm = buildRichBattleVm();
      expect(() =>
        internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();

      expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(8);
      expect(stageCanvas.ctxHandle.counts.fillText).toBeGreaterThanOrEqual(8);
      expect(internal.haloTextAtlas!.getStats().hasCanvas).toBe(false);
      expect(internal.haloTextAtlas!.getStats().hits).toBe(0);
      expect(activeDom.findAtlasCanvases()).toHaveLength(0);

      scene.dispose();
      activeDom.restore();
      activeDom = null;
    }
  });

  it('falls back to direct strokeText/fillText when tryDrawHaloText returns false or ctx.font read throws', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;

    phaserMockState.loopRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const battleVm = buildRichBattleVm();

    const tryDrawSpy = vi
      .spyOn(internal.haloTextAtlas!, 'tryDrawHaloText')
      .mockReturnValue(false);

    stageCanvas.ctxHandle.resetCounts();
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);

    expect(tryDrawSpy).toHaveBeenCalled();
    expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(8);
    expect(stageCanvas.ctxHandle.counts.fillText).toBeGreaterThanOrEqual(8);
    tryDrawSpy.mockRestore();

    // Throwing ctx.font getter must also degrade cleanly to direct strokeText/fillText without crashing.
    stageCanvas.ctxHandle.resetCounts();
    stageCanvas.ctxHandle.throwOnFontRead = true;
    expect(() =>
      internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    stageCanvas.ctxHandle.throwOnFontRead = false;
    expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(8);
  });

  it('unwinds activeHaloTextAtlas cleanly to null if drawStageFrame throws mid-frame', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;

    phaserMockState.loopRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const battleVm = buildRichBattleVm();

    // Inject a mid-frame exception inside drawStageFrame AFTER activeHaloTextAtlas is set.
    stageCanvas.ctxHandle.throwOnNextFillRect = true;
    expect(() =>
      internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height),
    ).toThrow('simulated mid-frame fillRect failure');

    // Calling drawEnemyStatusPlate directly OUTSIDE drawStageFrame MUST NOT see a leaked active atlas!
    stageCanvas.ctxHandle.resetCounts();
    const primaryFoe = battleVm.battle!.foes[0]!;
    internal.drawEnemyStatusPlate(
      stageCanvas.ctxHandle.ctx,
      primaryFoe,
      battleVm.battle!.enemyIntents?.[0] ?? null,
      0,
      5,
      true,
      2,
    );

    expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(4);
    expect(stageCanvas.ctxHandle.counts.fillText).toBeGreaterThanOrEqual(4);
    expect(internal.haloTextAtlas!.getStats().hasCanvas).toBe(false);
    expect(internal.haloTextAtlas!.getStats().misses).toBe(0);
    expect(internal.haloTextAtlas!.getStats().hits).toBe(0);
  });
});

// =============================================================================
// 4. Lifecycle Hooks & Bare Prototype Mock Safety
// =============================================================================

describe('ExploreScene HaloTextAtlas lifecycle hooks and bare-mock safety', () => {
  it('clears entries while preserving backing canvas on releaseFloorTransitionCaches(), and zeroes/disposes backing canvas on contextrestored and dispose()', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;

    phaserMockState.loopRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const atlas = internal.haloTextAtlas!;
    const battleVm = buildRichBattleVm();

    // Populate atlas with battle frame
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(activeDom.findAtlasCanvases()).toHaveLength(1);
    const firstAtlasCanvas = activeDom.findAtlasCanvases()[0]!;
    expect(atlas.getStats().entries).toBeGreaterThanOrEqual(8);
    expect(atlas.getStats().hasCanvas).toBe(true);
    const clearsBeforeFloorTransition = firstAtlasCanvas.ctxHandle.counts.clearRect;

    // 1) Floor transition: clear() empties entries and clears backing canvas while keeping 512x512 warm.
    internal.releaseFloorTransitionCaches(2);
    expect(atlas.getStats().entries).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(true);
    expect(firstAtlasCanvas.width).toBe(DEFAULT_HALO_ATLAS_WIDTH);
    expect(firstAtlasCanvas.height).toBe(DEFAULT_HALO_ATLAS_HEIGHT);
    expect(firstAtlasCanvas.ctxHandle.counts.clearRect).toBeGreaterThan(clearsBeforeFloorTransition);

    // Re-drawing after floor transition reuses the exact same backing canvas (0 extra allocations).
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(activeDom.findAtlasCanvases()).toHaveLength(1);
    expect(atlas.getStats().entries).toBeGreaterThanOrEqual(8);

    // 2) Context restored: dispose() zeroes backing canvas (0x0) and clears entries.
    stageCanvas.dispatch('contextrestored');
    expect(firstAtlasCanvas.width).toBe(0);
    expect(firstAtlasCanvas.height).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);
    expect(atlas.getStats().entries).toBe(0);

    // Next draw lazily allocates a fresh 512x512 backing canvas.
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    const liveAtlasCanvasesAfterRestore = activeDom.findAtlasCanvases();
    expect(liveAtlasCanvasesAfterRestore).toHaveLength(1);
    const secondAtlasCanvas = liveAtlasCanvasesAfterRestore[0]!;
    expect(secondAtlasCanvas).not.toBe(firstAtlasCanvas);
    expect(atlas.getStats().hasCanvas).toBe(true);
    expect(atlas.getStats().entries).toBeGreaterThanOrEqual(8);

    // 3) Scene dispose(): zeroes backing canvas (0x0) and releases atlas state.
    scene.dispose();
    expect(secondAtlasCanvas.width).toBe(0);
    expect(secondAtlasCanvas.height).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);
    expect(atlas.getStats().entries).toBe(0);
  });

  it('never throws on Object.create(ExploreScene.prototype) bare mocks across lifecycle hooks', () => {
    const bare = Object.create(ExploreScene.prototype) as ExploreScene;
    const internal = asInternals(bare);
    internal.usingDirectGameCanvas = true;

    expect(() => internal.releaseFloorTransitionCaches(2)).not.toThrow();

    // Minimal fields for teardownResources() early-return / cleanedUp path on bare mock
    (internal as unknown as { cleanedUp: boolean; audioDisposed: boolean }).cleanedUp = true;
    (internal as unknown as { cleanedUp: boolean; audioDisposed: boolean }).audioDisposed = true;
    (internal as unknown as { vfx: { clear: (dispose: boolean) => void } }).vfx = {
      clear: () => {},
    };
    expect(() => bare.dispose()).not.toThrow();

    // Also verify handleDirectCanvasContextRestored() tolerates a stripped/missing haloTextAtlas field.
    const partial = trackScene(new ExploreScene());
    const partialInternal = asInternals(partial);
    partialInternal.usingDirectGameCanvas = true;
    (partialInternal as unknown as { haloTextAtlas: undefined }).haloTextAtlas = undefined;
    expect(() => partialInternal.handleDirectCanvasContextRestored()).not.toThrow();
  });

  it('[P2] avoids per-label getTransform() DOMMatrix allocations on identity battle/explore frames while falling back to direct strokeText under zoomed battle entrance transforms', () => {
    activeDom = installBrowserDom();
    const stageCanvas = new MockHtmlCanvasElement();
    stageCanvas.width = VIEWPORT.width;
    stageCanvas.height = VIEWPORT.height;
    phaserMockState.loopRunning = true;
    phaserMockState.directCanvasMode = true;
    phaserMockState.gameCanvas = stageCanvas;
    phaserMockState.gameContext = stageCanvas.ctxHandle.ctx;

    const scene = trackScene(new ExploreScene());
    scene.create();
    const internal = asInternals(scene);
    internal.gpuWarmupReleaseFrames = 0;
    const atlas = internal.haloTextAtlas!;
    const battleVm = buildRichBattleVm();

    // 1) Normal identity-linear battle frame: hits atlas cleanly with ZERO getTransform() calls!
    stageCanvas.ctxHandle.resetCounts();
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, battleVm, VIEWPORT.width, VIEWPORT.height);
    expect(atlas.getStats().entries).toBeGreaterThanOrEqual(8);
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(stageCanvas.ctxHandle.counts.getTransform).toBe(0);

    // 2) Explore frame under pure translation/identity: hits atlas cleanly with ZERO getTransform() calls!
    const exploreVm = prepareExploreSceneWithStairsAndRoamer(scene);
    stageCanvas.ctxHandle.resetCounts();
    internal.drawStageFrame(stageCanvas.ctxHandle.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
    expect(stageCanvas.ctxHandle.counts.strokeText).toBe(0);
    expect(stageCanvas.ctxHandle.counts.getTransform).toBe(0);

    // 3) Zoomed battle-entrance frame (cameraZoom > 1.0005 -> ctx.scale(1.24, 1.24)):
    //    MUST NOT assume identity linear transform — must fall back to crisp direct strokeText!
    const entranceInternals = internal as unknown as {
      battleEntrance: {
        getSnapshot: () => {
          active: boolean;
          renderScene: 'explore' | 'battle';
          cameraFocusX: number;
          cameraFocusY: number;
          cameraZoom: number;
          enemyWorldPos: { x: number; y: number };
          phase: string;
          bannerAlpha: number;
        };
        drawExploreAlert: () => void;
        drawOverlay: () => void;
      };
      battleEntranceExploreVm: UiViewModel | null;
      battleEntranceExploreDungeonView: UiViewModel['dungeon'] | null;
    };
    const origGetSnap = entranceInternals.battleEntrance.getSnapshot;
    const origDrawAlert = entranceInternals.battleEntrance.drawExploreAlert;
    const origDrawOverlay = entranceInternals.battleEntrance.drawOverlay;
    entranceInternals.battleEntranceExploreVm = exploreVm;
    entranceInternals.battleEntranceExploreDungeonView = exploreVm.dungeon;
    entranceInternals.battleEntrance.getSnapshot = () => ({
      active: true,
      renderScene: 'explore',
      cameraFocusX: exploreVm.dungeon.playerX,
      cameraFocusY: exploreVm.dungeon.playerY,
      cameraZoom: 1.24,
      enemyWorldPos: { x: exploreVm.dungeon.playerX + 1, y: exploreVm.dungeon.playerY },
      phase: 'zoom',
      bannerAlpha: 0,
    });
    entranceInternals.battleEntrance.drawExploreAlert = () => {};
    entranceInternals.battleEntrance.drawOverlay = () => {};

    const hitsBeforeZoom = atlas.getStats().hits;
    const missesBeforeZoom = atlas.getStats().misses;
    stageCanvas.ctxHandle.resetCounts();
    try {
      internal.drawStageFrame(stageCanvas.ctxHandle.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
    } finally {
      entranceInternals.battleEntrance.getSnapshot = origGetSnap;
      entranceInternals.battleEntrance.drawExploreAlert = origDrawAlert;
      entranceInternals.battleEntrance.drawOverlay = origDrawOverlay;
      entranceInternals.battleEntranceExploreVm = null;
      entranceInternals.battleEntranceExploreDungeonView = null;
    }

    // Zoomed explore stage must bypass atlas (0 hits/misses added) and draw crisp direct strokeText!
    expect(atlas.getStats().hits).toBe(hitsBeforeZoom);
    expect(atlas.getStats().misses).toBe(missesBeforeZoom);
    expect(stageCanvas.ctxHandle.counts.strokeText).toBeGreaterThanOrEqual(1);
    expect(stageCanvas.ctxHandle.counts.save).toBe(stageCanvas.ctxHandle.counts.restore);
    expect(stageCanvas.ctxHandle.ctx.getTransform()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  });
});

// =============================================================================
// 5. Static Hygiene Redlines
// =============================================================================

describe('ExploreScene HaloTextAtlas integration static hygiene', () => {
  it('enforces zero explicit any, lint suppressions, blur tokens, pure hex, non-deterministic rng, and forbidden terms in test suite', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'tests/perf-halo-text-atlas-scene.test.ts'),
      'utf8',
    );
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const explicitAnyRegex = new RegExp(
      [':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''),
    );
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(
      ['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''),
      'i',
    );
    const mathRandomToken = ['Math', '.random'].join('');

    expect(src).not.toMatch(explicitAnyRegex);
    expect(src).not.toMatch(suppressionsRegex);
    expect(src).not.toContain(blurToken);
    expect(codeOnly).not.toMatch(pureHexRegex);
    expect(src).not.toContain(mathRandomToken);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
