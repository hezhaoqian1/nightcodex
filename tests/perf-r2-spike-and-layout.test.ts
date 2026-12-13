import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserLoopState = {
  running: false,
  canvas: null as { getBoundingClientRect: () => DOMRect } | null,
  scaleListeners: new Map<string, Set<(...args: unknown[]) => void>>(),
};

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
      public readonly scale = {
        on: (type: string, fn: (...args: unknown[]) => void) => {
          let set = phaserLoopState.scaleListeners.get(type);
          if (!set) {
            set = new Set();
            phaserLoopState.scaleListeners.set(type, set);
          }
          set.add(fn);
        },
        off: (type: string, fn: (...args: unknown[]) => void) => {
          phaserLoopState.scaleListeners.get(type)?.delete(fn);
        },
      };
      public readonly game = {
        get canvas(): { getBoundingClientRect: () => DOMRect } | null {
          return phaserLoopState.canvas;
        },
        set canvas(val: { getBoundingClientRect: () => DOMRect } | null) {
          phaserLoopState.canvas = val;
        },
        get loop(): { readonly running: boolean } {
          return { running: phaserLoopState.running };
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { prewarmCreatureRenderer, type CreatureRenderSpec } from '../src/render/creatures';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type Input, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  RelicSynergyBadgeView,
  RelicView,
  TurnOrderSlotView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Blink-Like Canvas2D Recorder
// =============================================================================

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

class FakeClassList {
  private readonly items = new Set<string>();

  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.items.add(t);
    }
  }

  public remove(...tokens: string[]): void {
    for (const t of tokens) {
      this.items.delete(t);
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.items.add(token);
      return true;
    }
    if (force === false) {
      this.items.delete(token);
      return false;
    }
    if (this.items.has(token)) {
      this.items.delete(token);
      return false;
    }
    this.items.add(token);
    return true;
  }

  public contains(token: string): boolean {
    return this.items.has(token);
  }

  public syncFromString(raw: string): void {
    this.items.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.items.add(part);
    }
  }

  public toString(): string {
    return [...this.items].join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public isConnected = true;
  public width = 0;
  public height = 0;
  public textContent = '';
  public title = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public rect: DOMRect = makeDomRect(0, 0, 0, 0);
  public onGetBoundingClientRect: (() => void) | null = null;
  public canvas2dCtx: CanvasRenderingContext2D | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.syncFromString(val);
  }

  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    this.isConnected = false;
    this.parentElement?.removeChild(this);
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public querySelector(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (cls !== null ? child.classList.contains(cls) : child.tagName.toLowerCase() === selector) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public getBoundingClientRect(): DOMRect {
    this.onGetBoundingClientRect?.();
    return this.rect;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.canvas2dCtx === null) {
      this.canvas2dCtx = createBlinkLikeCtx().ctx;
    }
    return this.canvas2dCtx;
  }

  public focus(): void {}
  public blur(): void {}
}

interface BlinkLikeCtxRecorder {
  readonly ctx: CanvasRenderingContext2D;
  fontWriteCount: number;
  saveCount: number;
  restoreCount: number;
  readonly texts: Array<{ readonly op: 'fillText' | 'strokeText'; readonly text: string; readonly font: string }>;
  getSaveDepth(): number;
  resetCounts(): void;
}

/**
 * Simulates Blink's Canvas2D `ctx.font` serialization (unquoting single-identifier
 * font names such as `"Consolas"` -> `Consolas`) so tests catch raw-string mismatch bugs.
 */
function canonicalizeBlinkFont(raw: string): string {
  return raw.replace(/"([A-Za-z0-9_-]+)"/g, '$1');
}

function createBlinkLikeCtx(initialFont = '10px sans-serif'): BlinkLikeCtxRecorder {
  let saveDepth = 0;
  let currentFont = initialFont;
  let currentAlpha = 1;
  let currentFill: string | CanvasGradient | CanvasPattern = PALETTE.inkDeep;
  let currentStroke: string | CanvasGradient | CanvasPattern = PALETTE.inkDeep;
  let currentLineWidth = 1;
  let currentTextAlign: CanvasTextAlign = 'start';
  let currentTextBaseline: CanvasTextBaseline = 'alphabetic';
  let currentLineJoin: CanvasLineJoin = 'miter';
  let currentLineCap: CanvasLineCap = 'butt';
  let currentMiterLimit = 10;
  const stack: Array<{
    font: string;
    alpha: number;
    fill: string | CanvasGradient | CanvasPattern;
    stroke: string | CanvasGradient | CanvasPattern;
    lineWidth: number;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    lineJoin: CanvasLineJoin;
    lineCap: CanvasLineCap;
    miterLimit: number;
  }> = [];

  const rec: BlinkLikeCtxRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    fontWriteCount: 0,
    saveCount: 0,
    restoreCount: 0,
    texts: [],
    getSaveDepth: () => saveDepth,
    resetCounts: () => {
      rec.fontWriteCount = 0;
      rec.saveCount = 0;
      rec.restoreCount = 0;
      rec.texts.length = 0;
    },
  };

  const noopGrad = { addColorStop: () => {} } as unknown as CanvasGradient;

  const ctxObj: Record<string, unknown> = {
    save: () => {
      saveDepth += 1;
      rec.saveCount += 1;
      stack.push({
        font: currentFont,
        alpha: currentAlpha,
        fill: currentFill,
        stroke: currentStroke,
        lineWidth: currentLineWidth,
        textAlign: currentTextAlign,
        textBaseline: currentTextBaseline,
        lineJoin: currentLineJoin,
        lineCap: currentLineCap,
        miterLimit: currentMiterLimit,
      });
    },
    restore: () => {
      saveDepth -= 1;
      rec.restoreCount += 1;
      const top = stack.pop();
      if (top !== undefined) {
        currentFont = top.font;
        currentAlpha = top.alpha;
        currentFill = top.fill;
        currentStroke = top.stroke;
        currentLineWidth = top.lineWidth;
        currentTextAlign = top.textAlign;
        currentTextBaseline = top.textBaseline;
        currentLineJoin = top.lineJoin;
        currentLineCap = top.lineCap;
        currentMiterLimit = top.miterLimit;
      }
    },
    setTransform: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    transform: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    clip: () => {},
    drawImage: () => {},
    setLineDash: () => {},
    getLineDash: () => [],
    createLinearGradient: () => noopGrad,
    createRadialGradient: () => noopGrad,
    measureText: (text: string) => ({ width: text.length * 7.2 }),
    fillText: (text: string) => {
      rec.texts.push({ op: 'fillText', text, font: currentFont });
    },
    strokeText: (text: string) => {
      rec.texts.push({ op: 'strokeText', text, font: currentFont });
    },
  };

  Object.defineProperties(ctxObj, {
    font: {
      get: () => currentFont,
      set: (val: string) => {
        rec.fontWriteCount += 1;
        currentFont = canonicalizeBlinkFont(String(val));
      },
      enumerable: true,
    },
    globalAlpha: {
      get: () => currentAlpha,
      set: (val: number) => {
        currentAlpha = val;
      },
      enumerable: true,
    },
    fillStyle: {
      get: () => currentFill,
      set: (val: string | CanvasGradient | CanvasPattern) => {
        currentFill = val;
      },
      enumerable: true,
    },
    strokeStyle: {
      get: () => currentStroke,
      set: (val: string | CanvasGradient | CanvasPattern) => {
        currentStroke = val;
      },
      enumerable: true,
    },
    lineWidth: {
      get: () => currentLineWidth,
      set: (val: number) => {
        currentLineWidth = val;
      },
      enumerable: true,
    },
    textAlign: {
      get: () => currentTextAlign,
      set: (val: CanvasTextAlign) => {
        currentTextAlign = val;
      },
      enumerable: true,
    },
    textBaseline: {
      get: () => currentTextBaseline,
      set: (val: CanvasTextBaseline) => {
        currentTextBaseline = val;
      },
      enumerable: true,
    },
    lineJoin: {
      get: () => currentLineJoin,
      set: (val: CanvasLineJoin) => {
        currentLineJoin = val;
      },
      enumerable: true,
    },
    lineCap: {
      get: () => currentLineCap,
      set: (val: CanvasLineCap) => {
        currentLineCap = val;
      },
      enumerable: true,
    },
    miterLimit: {
      get: () => currentMiterLimit,
      set: (val: number) => {
        currentMiterLimit = val;
      },
      enumerable: true,
    },
  });

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

interface InstalledEnv {
  readonly createdCanvases: FakeElement[];
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

let activeEnv: InstalledEnv | null = null;

function installFakeDom(): InstalledEnv {
  activeEnv?.restore();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const createdCanvases: FakeElement[] = [];
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const fakeDoc = {
    body: new FakeElement('body'),
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    createElement: (tag: string): FakeElement => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    location: { search: '?seed=2025&floors=5' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });

  const env: InstalledEnv = {
    createdCanvases,
    dispatchWindowResize: () => {
      for (const fn of winListeners.get('resize') ?? []) {
        fn();
      }
    },
    restore: () => {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: prevHtmlEl, configurable: true, writable: true });
      phaserLoopState.running = false;
      phaserLoopState.canvas = null;
      phaserLoopState.scaleListeners.clear();
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
  vi.restoreAllMocks();
});

function enterFirstBattle(seed = 2025): RunState {
  const state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  const w = state.dungeon.width;
  const h = state.dungeon.height;
  for (const enc of state.dungeon.encounters) {
    if (enc.resolved) continue;
    for (const dir of dirs) {
      const dx = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
      const dy = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
      const tx = enc.pos.x - dx;
      const ty = enc.pos.y - dy;
      if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
      const tile = state.dungeon.tiles[ty * w + tx];
      if (tile !== undefined && tile !== 'wall') {
        const positioned: RunState = {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: { x: tx, y: ty },
          },
        };
        const entered = step(positioned, { type: 'move', dir }, CONTENT_PACK);
        if (entered.phase === 'battle' && entered.battle !== null) {
          return entered;
        }
      }
    }
  }
  throw new Error('Could not trigger battle on seed ' + seed);
}

interface ExploreSceneR2Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  elapsedSec: number;
  frameAccumSec: number;
  reducedMotion: boolean;
  uiContainer: FakeElement | null;
  game: { canvas: { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null; loop: { readonly running: boolean } };
  fontAtlasPrewarmed: boolean;
  prewarmedFloorTag: string;
  battleSynergyHudBoundsDirty: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  pendingExploreSynergyHudMeasure: boolean;
  cachedRelicPanelEl: FakeElement | null;
  synergyOverflowWatchFrames: number;
  battleSpotlightCanvas: HTMLCanvasElement | null;
  battleBackdropCanvas: HTMLCanvasElement | null;
  battleBackdropKey: string;
  battleOutroRemainingSec: number;
  battleOutroView: BattleView | null;
  relicToastRemainingSec: number;
  deferredBattleTurnAction: { kind: 'skill'; skillIndex: number } | null;
  battleTurnCadenceRemainingSec: number;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  prewarmedStageCreatureKeys: Set<string>;
  canonicalFontByRaw: Map<string, string>;
  canonicalFontCtx: CanvasRenderingContext2D | null;
  modalsInitialSynced: boolean;
  cachedCodexButtonPos: { x: number; y: number } | null;
  baseCampOpen: boolean;
  playerWallBump: { dx: number; dy: number; elapsedSec: number; durationSec: number } | null;
  battleEntrance: { skip: () => boolean };
  vfx: {
    setRelicSynergyHudBounds(rect: { x: number; y: number; width: number; height: number } | null): void;
    callouts: Array<{
      text: string;
      x: number;
      y: number;
      fontSize: number;
      durationMs: number;
      banner: boolean;
      ageMs: number;
      isLevelUp?: boolean;
    }>;
    computeCalloutOffsetY(ageMs: number, durationMs: number): number;
  };
  usingDirectGameCanvas: boolean;
  shrineOfferModal: { update: (v: unknown) => void; isOpen?: () => boolean } | null;
  sanctuaryModal: { update: (v: unknown) => void; isOpen?: () => boolean } | null;
  vaultOfferModal: { update: (v: unknown) => void; isOpen?: () => boolean } | null;
  altarOfferModal: { update: (v: unknown) => void; isOpen?: () => boolean } | null;
  eliteTrialModal: { update: (v: unknown) => void; isOpen?: () => boolean } | null;
  baseCampOverlay: { update: (v: unknown, opts?: unknown) => void; isOpen?: () => boolean } | null;
  settlementOverlay: { update: (v: unknown, codex: unknown, isPreview?: boolean, opts?: unknown) => void; isOpen?: () => boolean } | null;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  triggerFeedbackForStep(state: RunState, vm: UiViewModel, prevBattleView: BattleView | null): void;
  syncEliteTrialOverlay(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  redrawStage(): void;
  selectBattleTarget(index: number): void;
  skipBattleEntrance(): void;
  prewarmFloorAssets(incremental?: boolean): void;
  ensureBattleSpotlightCanvas(width: number, height: number): HTMLCanvasElement | null;
  ensureBattleSurfacePrewarm(): void;
  bakeBattleBackdropCanvas(width: number, height: number): void;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  drainPendingFloorPrewarm(maxSpecs: number): number;
  flushPendingPrewarmForBattle(state: RunState): void;
  resolveCodexButtonCanvasPos(): { x: number; y: number };
  resolveBattleRelicSynergyHudBounds(): { x: number; y: number; width: number; height: number } | null;
  invalidateSynergyHudBoundsCache(clearRect?: boolean): void;
  buildSynergyHudLayoutSignature(vm: UiViewModel, battleHudAlpha: number): string;
  setCtxFont(ctx: CanvasRenderingContext2D, font: string): void;
  releaseCachedTextMetricsForCtx(ctx: CanvasRenderingContext2D): void;
  handleDirectCanvasContextRestored(): void;
  drawBackAllyKeyBadge(
    ctx: CanvasRenderingContext2D,
    entry: {
      unit: UnitView;
      slotIndex: number;
      pos: { x: number; y: number };
      size: number;
      isFront: boolean;
    },
    slideX?: number,
    alpha?: number,
    isHovered?: boolean,
  ): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: NonNullable<BattleView['enemyIntents']>[number] | null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility?: number,
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
  update(time: number, delta: number): void;
  dispose(): void;
}

// =============================================================================
// 1. rAF Redraw Coalescing & In-Update Double-Draw Elimination
// =============================================================================

describe('R2-1: rAF redraw coalescing & in-update double-draw elimination', () => {
  it('defers dispatch/selectBattleTarget redraws to a single rAF update tick when Phaser loop is running, while keeping synchronous fallback when loop is stopped', () => {
    installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const redrawSpy = vi.spyOn(access, 'redrawStage');

      // (a) Live Phaser rAF loop running: dispatch() coalesces to stageDirty=true with 0 sync redraws
      phaserLoopState.running = true;
      redrawSpy.mockClear();
      access.dispatch({ type: 'move', dir: 'right' });
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);

      // Single rAF update() draws exactly once (zero double-draw even with active step glide)
      access.update(1000, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      // (b) Reduced-motion parity: deferred stageDirty=true still renders once on update(), then stays idle
      // Advance past any active step glide / wall-bump from (a) first (MAX_DELTA_SEC caps dt per tick to 50ms)
      for (let i = 0; i < 6; i += 1) {
        access.update(1050 + i * 30, 30);
      }
      access.reducedMotion = true;
      redrawSpy.mockClear();
      access.dispatch({ type: 'switch_active', memberIndex: 1 });
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      access.update(1300, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);
      access.update(1320, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      access.reducedMotion = false;

      // (c) Headless / stopped loop fallback: dispatch() stays 100% synchronous
      phaserLoopState.running = false;
      redrawSpy.mockClear();
      access.dispatch({ type: 'move', dir: 'right' });
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      // (d) In-update deferred battle turn execution NEVER double-draws inside the same update() tick
      const battleRun = enterFirstBattle(2025);
      access.runState = battleRun;
      access.refreshViewModel();
      access.stageDirty = false;
      access.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
      access.battleTurnCadenceRemainingSec = 0.01;
      redrawSpy.mockClear();

      access.update(2000, 20);
      expect(redrawSpy, 'deferred battle turn inside update() must redraw once, never twice').toHaveBeenCalledTimes(1);

      // (e) selectBattleTarget() & skipBattleEntrance() coalesce under live rAF loop and fall back synchronously when stopped
      const multiFoeBattle: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies:
            battleRun.battle!.enemies.length >= 2
              ? battleRun.battle!.enemies
              : [
                  battleRun.battle!.enemies[0]!,
                  { ...battleRun.battle!.enemies[0]!, uid: 'foe_r2_clone', hp: 50, maxHp: 50 },
                ],
        },
      };
      access.runState = multiFoeBattle;
      access.refreshViewModel();
      access.stageDirty = false;
      phaserLoopState.running = true;
      redrawSpy.mockClear();
      access.selectBattleTarget(1);
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      access.update(2100, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);

      phaserLoopState.running = false;
      redrawSpy.mockClear();
      access.selectBattleTarget(0);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      const skipSpy = vi.spyOn(access.battleEntrance, 'skip').mockReturnValue(true);
      phaserLoopState.running = true;
      access.stageDirty = false;
      redrawSpy.mockClear();
      access.skipBattleEntrance();
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      access.update(2200, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);

      phaserLoopState.running = false;
      redrawSpy.mockClear();
      access.skipBattleEntrance();
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      skipSpy.mockRestore();

      // (f) launchHubRun() also defers stage redraw & queues incremental prewarm when live rAF loop is running
      phaserLoopState.running = true;
      redrawSpy.mockClear();
      access.launchHubRun({ seedOverride: 2026 });
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      expect(access.pendingFloorPrewarmSpecs.length).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Blink-Canonicalized ctx.font Dedup & Back-Ally Badge / Turn-Order Rail
// =============================================================================

describe('R2-2: Canonicalized ctx.font dedup and hot-path save/restore reduction', () => {
  it('avoids repeated Blink CSS font parses across drawBackAllyKeyBadge, drawFixedTurnOrderRail, and drawEnemyStatusPlate while preserving identical output and balanced saveDepth', () => {
    installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const battleRun = enterFirstBattle(2025);
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      access.runState = battleRun;
      access.currentVm = vm;

      const rec = createBlinkLikeCtx();
      // Prime ctx to FONT_MONO_12 once (matching ExploreScene.create stageCtx priming)
      const mono12 = '600 12px "JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
      access.setCtxFont(rec.ctx, mono12);
      expect(rec.fontWriteCount).toBe(1);
      // Blink serialized `"Consolas"` -> `Consolas`; second setCtxFont MUST be a 0-write cache hit!
      expect(rec.ctx.font).toContain('Consolas');
      access.setCtxFont(rec.ctx, mono12);
      expect(rec.fontWriteCount).toBe(1);

      // (a) drawBackAllyKeyBadge x 2 back allies: 0 extra ctx.font writes, only 1 save/restore per badge
      rec.resetCounts();
      const ally1 = vm.battle!.allies[1]!;
      const ally2 = vm.battle!.allies[2]!;
      access.drawBackAllyKeyBadge(rec.ctx, {
        unit: ally1,
        slotIndex: 1,
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        size: 84,
        isFront: false,
      });
      access.drawBackAllyKeyBadge(rec.ctx, {
        unit: ally2,
        slotIndex: 2,
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        size: 84,
        isFront: false,
      });
      expect(rec.fontWriteCount).toBe(0);
      expect(rec.saveCount).toBe(2);
      expect(rec.restoreCount).toBe(2);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.texts.filter((t) => t.op === 'fillText').map((t) => t.text)).toEqual(['[2]', '[3]']);

      // (b) drawFixedTurnOrderRail with 4 actors: grouped font passes (<= 3 font writes, 1 save/restore when rail sprites cached)
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const fourSlots: readonly TurnOrderSlotView[] = [
        { instanceId: 'a0', speciesId: 'echo_eave', name: '檐鸣兽', side: 'ally', clan: 'echo', element: 'metal', isCurrent: true, spd: 16 },
        { instanceId: 'f0', speciesId: 'corrode_moss', name: '苔蚀兽', side: 'foe', clan: 'corrode', element: 'wood', isCurrent: false, spd: 14 },
        { instanceId: 'f1', speciesId: 'ember_candle', name: '烛烬兽', side: 'foe', clan: 'ember', element: 'fire', isCurrent: false, spd: 12 },
        { instanceId: 'f2', speciesId: 'seal_stele', name: '碑印兽', side: 'foe', clan: 'seal', element: 'earth', isCurrent: false, spd: 10 },
      ];
      const railBattle: BattleView = { ...previewBattle, turnOrder: fourSlots };
      // Warm railSpriteCache & text width cache on Frame 1
      access.drawFixedTurnOrderRail(rec.ctx, railBattle, railBattle.foes[0] ?? null, false);
      rec.resetCounts();

      // Frame 2 steady-state: <= 3 font writes (sans-12-bold, mono-12-bold, mono-12) and 1 save/restore!
      access.drawFixedTurnOrderRail(rec.ctx, railBattle, railBattle.foes[0] ?? null, false);
      expect(rec.fontWriteCount).toBeLessThanOrEqual(3);
      expect(rec.saveCount).toBe(1);
      expect(rec.restoreCount).toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.texts.filter((t) => t.op === 'fillText' && t.text === '我')).toHaveLength(1);
      expect(rec.texts.filter((t) => t.op === 'fillText' && t.text === '敌')).toHaveLength(3);
      expect(rec.texts.filter((t) => t.op === 'fillText' && t.text === '›')).toHaveLength(3);

      // (c) drawEnemyStatusPlate reuses FONT_MONO_12 across rows 2, 3, and 4 (<= 3 total font writes)
      rec.resetCounts();
      const foe0 = previewBattle.foes[0]!;
      const intent0 = previewBattle.enemyIntents?.[0] ?? null;
      access.drawEnemyStatusPlate(rec.ctx, foe0, intent0, 0, 12, true, 5);
      expect(rec.fontWriteCount).toBeLessThanOrEqual(3);
      expect(rec.getSaveDepth()).toBe(0);

      // (d) setCtxFont across ctx.save()/ctx.restore(): live ctx.font check NEVER desyncs font state!
      const fontA = '600 12px "JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
      const fontB = '700 14px "JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
      access.setCtxFont(rec.ctx, fontA);
      rec.resetCounts();
      rec.ctx.save();
      access.setCtxFont(rec.ctx, fontB);
      expect(rec.fontWriteCount).toBe(1);
      rec.ctx.restore();
      // Restored back to fontA -> setCtxFont(fontA) is a 0-write hit, while setCtxFont(fontB) MUST write!
      access.setCtxFont(rec.ctx, fontA);
      expect(rec.fontWriteCount).toBe(1);
      access.setCtxFont(rec.ctx, fontB);
      expect(rec.fontWriteCount).toBe(2);

      // (e) Cold font miss canonicalizes in 2 reads (1 pre-write + 1 post-write), while warm cached-font switches
      //     skip redundant post-write readCtxFontSafe() (1 read + 1 write only!) + throwing getter degradation
      let getterReads = 0;
      let setterWrites = 0;
      let backedFont = '10px sans-serif';
      const countedCtx = Object.defineProperty({}, 'font', {
        get: () => {
          getterReads += 1;
          return backedFont;
        },
        set: (v: string) => {
          setterWrites += 1;
          backedFont = canonicalizeBlinkFont(v);
        },
        enumerable: true,
        configurable: true,
      }) as unknown as CanvasRenderingContext2D;
      // Cold miss for fontA -> 1 read before write + 1 write + 1 read after write to cache canonical Blink string
      access.setCtxFont(countedCtx, fontA);
      expect(setterWrites).toBe(1);
      expect(getterReads).toBe(2);

      // Cold miss for fontB -> 1 read before write + 1 write + 1 read after write
      getterReads = 0;
      setterWrites = 0;
      access.setCtxFont(countedCtx, fontB);
      expect(setterWrites).toBe(1);
      expect(getterReads).toBe(2);

      // Warm cached-font switch back to fontA (already in canonicalFontByRaw while live font is fontB):
      // MUST perform ONLY 1 read before write + 1 write + ZERO redundant post-write readCtxFontSafe()!
      getterReads = 0;
      setterWrites = 0;
      access.setCtxFont(countedCtx, fontA);
      expect(setterWrites).toBe(1);
      expect(getterReads).toBe(1);
      expect(backedFont).toBe(canonicalizeBlinkFont(fontA));

      // Repeat call for fontA is a 0-write cache hit in 1 read
      getterReads = 0;
      setterWrites = 0;
      access.setCtxFont(countedCtx, fontA);
      expect(setterWrites).toBe(0);
      expect(getterReads).toBe(1);

      // External mutation of ctx.font is still detected immediately and restored in 1 read + 1 write (no stale cache!)
      backedFont = '14px serif';
      getterReads = 0;
      setterWrites = 0;
      access.setCtxFont(countedCtx, fontA);
      expect(setterWrites).toBe(1);
      expect(getterReads).toBe(1);
      expect(backedFont).toBe(canonicalizeBlinkFont(fontA));

      let throwingFallbackWrites = 0;
      const throwingGetterCtx = Object.defineProperty({}, 'font', {
        get: () => {
          throw new Error('restricted canvas font getter');
        },
        set: () => {
          throwingFallbackWrites += 1;
        },
        enumerable: true,
        configurable: true,
      }) as unknown as CanvasRenderingContext2D;
      expect(() => access.setCtxFont(throwingGetterCtx, fontA)).not.toThrow();
      expect(throwingFallbackWrites).toBe(1);

      // (f) Lifecycle invalidation clears canonical font cache cleanly
      access.setCtxFont(rec.ctx, fontA);
      expect(access.canonicalFontByRaw.size).toBeGreaterThan(0);
      access.releaseCachedTextMetricsForCtx(rec.ctx);
      expect(access.canonicalFontByRaw.size).toBe(0);
      expect(access.canonicalFontCtx).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Layout Reflow Guard, .nc-relic-panel--empty Skip & Scale.Events.RESIZE
// =============================================================================

describe('R2-3: .nc-relic-panel--empty skip, fresh canvas rect parity, Scale.Events.RESIZE & settled entrance signature', () => {
  it('skips DOM rect measurement on .nc-relic-panel--empty, keeps fresh canvas rect parity alongside sibling reads, invalidates on window & Phaser Scale RESIZE, and aligns hudVisible > 0.01', () => {
    const env = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      let hudRectCalls = 0;
      let panelRectCalls = 0;
      let canvasRectCalls = 0;

      const fakeHudEl = new FakeElement('div');
      fakeHudEl.className = 'nc-relic-synergy-hud';
      fakeHudEl.setAttribute('data-relic-synergy-hud', 'empty');
      fakeHudEl.onGetBoundingClientRect = () => {
        hudRectCalls += 1;
      };

      const fakePanelEl = new FakeElement('section');
      fakePanelEl.className = 'nc-relic-panel nc-relic-panel--empty';
      fakePanelEl.rect = makeDomRect(960, 668, 180, 36);
      fakePanelEl.onGetBoundingClientRect = () => {
        panelRectCalls += 1;
      };

      const fakeCodexBtn = new FakeElement('button');
      fakeCodexBtn.className = 'nc-codex-btn';
      fakeCodexBtn.rect = makeDomRect(1080, 12, 92, 28);

      const container = new FakeElement('div');
      container.appendChild(fakeHudEl);
      container.appendChild(fakePanelEl);
      container.appendChild(fakeCodexBtn);
      access.uiContainer = container;

      let canvasRect = makeDomRect(0, 0, 1280, 720);
      access.game.canvas = {
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return canvasRect;
        },
      };

      // (a) Empty relic panel (.nc-relic-panel--empty) performs ZERO getBoundingClientRect calls!
      access.battleSynergyHudBoundsDirty = true;
      expect(access.resolveBattleRelicSynergyHudBounds()).toBeNull();
      expect(hudRectCalls).toBe(0);
      expect(panelRectCalls).toBe(0);
      expect(canvasRectCalls).toBe(0);

      // (b) Non-empty expanded panel reads fresh canvas rect alongside sibling rect (zero stale coordinate frame drift)
      fakePanelEl.classList.remove('nc-relic-panel--empty');
      fakePanelEl.rect = makeDomRect(740, 530, 528, 178);
      const expanded = access.resolveBattleRelicSynergyHudBounds();
      expect(expanded).toEqual({ x: 740, y: 530, width: 528, height: 178 });
      expect(panelRectCalls).toBe(1);
      expect(canvasRectCalls).toBe(1);

      // Codex button projection caches its projected point once resolved (2nd call -> 0 extra reads!)
      const codexPos1 = access.resolveCodexButtonCanvasPos();
      expect(canvasRectCalls).toBe(2);
      const codexPos2 = access.resolveCodexButtonCanvasPos();
      expect(codexPos2).toEqual(codexPos1);
      expect(canvasRectCalls).toBe(2);

      // Window resize invalidates cachedCodexButtonPos & battleSynergyHudBoundsDirty cleanly
      canvasRect = makeDomRect(100, 50, 640, 360);
      fakePanelEl.rect = makeDomRect(470, 315, 264, 89);
      access.battleSynergyHudBoundsDirty = false;
      env.dispatchWindowResize();
      expect(access.cachedCodexButtonPos).toBeNull();
      expect(access.battleSynergyHudBoundsDirty).toBe(true);
      const resized = access.resolveBattleRelicSynergyHudBounds();
      expect(resized).toEqual({ x: 740, y: 530, width: 528, height: 178 });

      // Phaser.Scale.Events.RESIZE ALSO invalidates cachedCodexButtonPos & battleSynergyHudBoundsDirty!
      const scaleResizeListeners = phaserLoopState.scaleListeners.get('resize');
      expect(scaleResizeListeners?.size ?? 0).toBe(1);
      access.resolveCodexButtonCanvasPos();
      expect(access.cachedCodexButtonPos).not.toBeNull();
      access.battleSynergyHudBoundsDirty = false;
      for (const fn of [...(scaleResizeListeners ?? [])]) {
        fn();
      }
      expect(access.cachedCodexButtonPos).toBeNull();
      expect(access.battleSynergyHudBoundsDirty).toBe(true);

      // Mock panelEl without classList degrades cleanly without throwing
      const noClassListPanel = {
        getBoundingClientRect: () => makeDomRect(470, 315, 264, 89),
      };
      const noClassContainer = {
        querySelector: (sel: string) => (sel === '.nc-relic-panel' ? noClassListPanel : null),
      };
      access.uiContainer = noClassContainer as unknown as FakeElement;
      expect(() => access.resolveBattleRelicSynergyHudBounds()).not.toThrow();
      access.uiContainer = container;

      // (c) buildSynergyHudLayoutSignature stays identical across battle outro flip AND matches hud.ts alpha > 0.01 threshold
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      access.battleOutroRemainingSec = 0;
      access.battleOutroView = null;
      const sigBeforeOutro = access.buildSynergyHudLayoutSignature(battleVm, 1);
      access.battleOutroRemainingSec = 1.1;
      access.battleOutroView = battleVm.battle;
      const sigDuringOutro = access.buildSynergyHudLayoutSignature(battleVm, 1);
      expect(sigDuringOutro).toBe(sigBeforeOutro);

      const sigAlphaHidden = access.buildSynergyHudLayoutSignature(battleVm, 0.005);
      const sigAlphaZero = access.buildSynergyHudLayoutSignature(battleVm, 0);
      const sigAlphaShown = access.buildSynergyHudLayoutSignature(battleVm, 0.5);
      expect(sigAlphaHidden).toBe(sigAlphaZero);
      expect(sigAlphaShown).not.toBe(sigAlphaHidden);
    } finally {
      scene.dispose();
    }
    // Scale RESIZE listener cleaned up on dispose()
    expect(phaserLoopState.scaleListeners.get('resize')?.size ?? 0).toBe(0);
  });
});

// =============================================================================
// 4. Closed-Modal update(null) Churn Guard (With Full Open/Close A11y Parity)
// =============================================================================

describe('R2-4: refreshViewModel skips redundant update(null) on already-closed modals', () => {
  it('performs 0 closed-modal update(null) calls across steady explore steps while preserving open, close, and mock-fallback transitions', () => {
    installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const shrineSpy = vi.spyOn(access.shrineOfferModal!, 'update');
      const sanctuarySpy = vi.spyOn(access.sanctuaryModal!, 'update');
      const vaultSpy = vi.spyOn(access.vaultOfferModal!, 'update');
      const altarSpy = vi.spyOn(access.altarOfferModal!, 'update');
      const eliteSpy = vi.spyOn(access.eliteTrialModal!, 'update');
      const baseCampSpy = vi.spyOn(access.baseCampOverlay!, 'update');
      const settlementSpy = vi.spyOn(access.settlementOverlay!, 'update');

      // 8 steady refreshViewModel() ticks with all modals closed -> ZERO redundant update(null) calls
      for (let i = 0; i < 8; i += 1) {
        access.refreshViewModel();
      }
      expect(shrineSpy).toHaveBeenCalledTimes(0);
      expect(sanctuarySpy).toHaveBeenCalledTimes(0);
      expect(vaultSpy).toHaveBeenCalledTimes(0);
      expect(altarSpy).toHaveBeenCalledTimes(0);
      expect(eliteSpy).toHaveBeenCalledTimes(0);
      expect(baseCampSpy).toHaveBeenCalledTimes(0);
      expect(settlementSpy).toHaveBeenCalledTimes(0);

      // Opening -> closing a modal still calls update(offer) AND update(null) so a11y focus/restore stay intact
      let mockOpen = false;
      const customModal = {
        update: vi.fn((val: unknown) => {
          mockOpen = val !== null;
        }),
        isOpen: () => mockOpen,
        destroy: () => {},
      };
      access.shrineOfferModal = customModal;

      // Simulate already-open modal transitioning to null -> MUST call update(null) to close & restore focus!
      mockOpen = true;
      access.refreshViewModel();
      expect(customModal.update).toHaveBeenCalledTimes(1);
      expect(customModal.update).toHaveBeenLastCalledWith(null);
      expect(mockOpen).toBe(false);

      // Subsequent refresh while now closed -> 0 additional calls
      access.refreshViewModel();
      expect(customModal.update).toHaveBeenCalledTimes(1);

      // Re-opening via non-null offer (even when isOpen() === false) MUST invoke update(offer) cleanly!
      const prevShrine = access.currentVm.shrineOffer;
      const sampleOffer = {
        shrineId: 'shrine_r2',
        options: [],
      };
      const readSnapSpy = vi.spyOn(access as unknown as { readSnapshot: () => UiViewModel }, 'readSnapshot').mockReturnValue({
        ...access.currentVm,
        shrineOffer: sampleOffer as unknown as UiViewModel['shrineOffer'],
      });
      access.refreshViewModel();
      expect(customModal.update).toHaveBeenCalledTimes(2);
      expect(customModal.update).toHaveBeenLastCalledWith(sampleOffer);
      expect(mockOpen).toBe(true);
      readSnapSpy.mockRestore();
      access.currentVm = { ...access.currentVm, shrineOffer: prevShrine };

      // Mock modal WITHOUT isOpen() falls back safely and still receives update(null)
      const noIsOpenModal = { update: vi.fn(), destroy: () => {} };
      access.vaultOfferModal = noIsOpenModal;
      access.refreshViewModel();
      expect(noIsOpenModal.update).toHaveBeenCalledTimes(1);
      expect(noIsOpenModal.update).toHaveBeenLastCalledWith(null);

      // eliteTrialModal open->close via syncEliteTrialOverlay(), baseCampOverlay open->close, settlementOverlay open->close
      let eliteOpen = false;
      const eliteMock = {
        update: vi.fn((v: unknown) => {
          eliteOpen = v !== null;
        }),
        isOpen: () => eliteOpen,
        destroy: () => {},
      };
      access.eliteTrialModal = eliteMock;
      access.syncEliteTrialOverlay();
      expect(eliteMock.update).toHaveBeenCalledTimes(0);
      eliteOpen = true;
      access.syncEliteTrialOverlay();
      expect(eliteMock.update).toHaveBeenCalledTimes(1);
      expect(eliteMock.update).toHaveBeenLastCalledWith(null);
      expect(eliteOpen).toBe(false);

      let campOpen = false;
      const campMock = {
        update: vi.fn((v: unknown) => {
          campOpen = v !== null;
        }),
        isOpen: () => campOpen,
        destroy: () => {},
      };
      access.baseCampOverlay = campMock;
      access.baseCampOpen = true;
      access.refreshViewModel();
      expect(campOpen).toBe(true);
      expect(campMock.update).toHaveBeenCalledTimes(1);
      access.baseCampOpen = false;
      access.refreshViewModel();
      expect(campOpen).toBe(false);
      expect(campMock.update).toHaveBeenCalledTimes(2);
      access.refreshViewModel();
      expect(campMock.update).toHaveBeenCalledTimes(2);

      let settleOpen = false;
      const settleMock = {
        update: vi.fn((v: unknown) => {
          settleOpen = v !== null;
        }),
        isOpen: () => settleOpen,
        destroy: () => {},
      };
      access.settlementOverlay = settleMock;
      settleOpen = true;
      access.refreshViewModel();
      expect(settleOpen).toBe(false);
      expect(settleMock.update).toHaveBeenCalledTimes(1);
      access.refreshViewModel();
      expect(settleMock.update).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Incremental Floor-2+ Prewarm Queue & Battle-Entry Urgent Flush
// =============================================================================

describe('R2-5: Incremental Floor-2+ prewarm eliminates synchronous descent LongTask spikes', () => {
  it('queues floor specs incrementally on live-loop floor transitions, drains <=2 specs per non-dirty update tick, and flushes active battle enemies immediately if battle starts early', () => {
    const env = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingFloorPrewarmSpecs.length).toBe(0);

      // Simulate Floor 2 descent with live Phaser loop active
      phaserLoopState.running = true;
      access.railSpriteCache.clear();
      access.prewarmedFloorTag = '';
      if (access.runState !== null) {
        access.runState = { ...access.runState, floor: 2 };
      }

      const canvasesBefore = env.createdCanvases.length;
      access.prewarmFloorAssets(true);

      // Zero synchronous canvas allocations during the descent keydown frame!
      expect(env.createdCanvases.length).toBe(canvasesBefore);
      expect(access.pendingFloorPrewarmSpecs.length).toBeGreaterThan(2);
      expect(access.pendingFloorPrewarmIndex).toBe(0);

      // Dirty update frame focuses purely on rendering the new floor (does not pile prewarm onto dirty frame)
      access.stageDirty = true;
      access.update(1000, 16.67);
      expect(access.pendingFloorPrewarmIndex).toBe(0);

      // Active-VFX / glide frame (stageDirty === false YET didRedraw === true) ALSO skips prewarm draining!
      access.stageDirty = false;
      access.playerWallBump = { dx: 1, dy: 0, elapsedSec: 0.01, durationSec: 0.14 };
      const redrawDuringVfxSpy = vi.spyOn(access, 'redrawStage');
      access.update(1010, 16.67);
      expect(redrawDuringVfxSpy).toHaveBeenCalledTimes(1);
      expect(access.pendingFloorPrewarmIndex).toBe(0);
      redrawDuringVfxSpy.mockRestore();
      access.playerWallBump = null;
      access.frameAccumSec = 0;

      // Next clean idle (didRedraw === false) frame drains at most 2 specs
      access.update(1020, 16.67);
      expect(access.pendingFloorPrewarmIndex).toBe(2);

      // Early battle entry before queue finishes immediately warms the active battle's combatants
      const battleRun = enterFirstBattle(2025);
      const railSizeBeforeFlush = access.railSpriteCache.size;
      access.flushPendingPrewarmForBattle(battleRun);
      expect(access.railSpriteCache.size).toBeGreaterThanOrEqual(railSizeBeforeFlush);
      for (const enemy of battleRun.battle!.enemies) {
        const hasEnemyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${enemy.speciesId}|`),
        );
        expect(hasEnemyRail, `Expected urgent rail sprite for active battle enemy ${enemy.speciesId}`).toBe(true);
      }

      // Remaining ticks drain cleanly to completion and release queue memory
      for (let i = 0; i < 40 && access.pendingFloorPrewarmSpecs.length > 0; i += 1) {
        access.update(1100 + i * 20, 16.67);
      }
      expect(access.pendingFloorPrewarmSpecs.length).toBe(0);
      expect(access.pendingFloorPrewarmIndex).toBe(0);

      // Context restore clears stage creature prewarm tracking cleanly when direct canvas is active
      access.usingDirectGameCanvas = true;
      access.prewarmedStageCreatureKeys.add('dummy|echo|metal|right');
      access.handleDirectCanvasContextRestored();
      expect(access.prewarmedStageCreatureKeys.size).toBe(0);

      // Seed non-empty R2 caches before dispose() and verify dispose() resets all of them cleanly
      access.pendingFloorPrewarmSpecs = [
        { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right', tier: 'common' } as CreatureRenderSpec,
      ];
      access.pendingFloorPrewarmIndex = 1;
      access.prewarmedStageCreatureKeys.add('dispose_check');
      access.canonicalFontByRaw.set('k', 'v');
      expect(access.modalsInitialSynced).toBe(true);
    } finally {
      scene.dispose();
    }
    expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
    expect(access.pendingFloorPrewarmIndex).toBe(0);
    expect(access.prewarmedStageCreatureKeys.size).toBe(0);
    expect(access.canonicalFontByRaw.size).toBe(0);
    expect(access.modalsInitialSynced).toBe(false);

    // Partial mock via Object.create(ExploreScene.prototype): zero TypeErrors on uninitialized R2 fields
    const bare = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR2Access;
    const bareRec = createBlinkLikeCtx();
    expect(() => bare.setCtxFont(bareRec.ctx, '600 12px monospace')).not.toThrow();
    expect(() => bare.releaseCachedTextMetricsForCtx(bareRec.ctx)).not.toThrow();
    expect(() => bare.drainPendingFloorPrewarm(2)).not.toThrow();
    expect(bare.drainPendingFloorPrewarm(2)).toBe(0);
    expect(() => bare.flushPendingPrewarmForBattle(enterFirstBattle(2025))).not.toThrow();

    // Context restore handler with cleared/undefined Map & Set fields degrades cleanly
    const partialRestoreScene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const partialRestoreRecord = partialRestoreScene as unknown as Record<string, unknown>;
    const partialRestoreAccess = partialRestoreScene as unknown as ExploreSceneR2Access;
    partialRestoreAccess.usingDirectGameCanvas = true;
    partialRestoreRecord.canonicalFontByRaw = undefined;
    partialRestoreRecord.prewarmedStageCreatureKeys = undefined;
    expect(() => partialRestoreAccess.handleDirectCanvasContextRestored()).not.toThrow();
    expect(partialRestoreAccess.stageDirty).toBe(true);
  });
});

// =============================================================================
// 6. R2-A Audit Finding #1 (P1): Zero FSL in Live dispatch/triggerFeedbackForStep,
//    rAF .nc-synergy-strip--overflow Race Recovery & Complete Layout Signature
// =============================================================================

describe('R2-Audit-1 (P1): zero FSL on live dispatch, rAF overflow sync recovery, and complete layout signature', () => {
  it('defers getBoundingClientRect out of live-rAF dispatch()/triggerFeedbackForStep() and re-measures after hud.ts rAF toggles .nc-synergy-strip--overflow', () => {
    installFakeDom();
    // Queue window.requestAnimationFrame callbacks like a real browser instead of running synchronously
    const pendingRafQueue: FrameRequestCallback[] = [];
    let rafSeq = 0;
    const winObj = globalThis.window as unknown as {
      requestAnimationFrame: (cb: FrameRequestCallback) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    winObj.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafSeq += 1;
      pendingRafQueue.push(cb);
      return rafSeq;
    };
    winObj.cancelAnimationFrame = () => {};

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const stageRec = createBlinkLikeCtx();
      access.stageCtx = stageRec.ctx;
      access.usingDirectGameCanvas = true;

      let hudRectCalls = 0;
      let panelRectCalls = 0;
      let canvasRectCalls = 0;

      const panelEl = uiContainer.querySelector('.nc-relic-panel');
      const stripEl = uiContainer.querySelector('.nc-synergy-strip');
      const hudEl = uiContainer.querySelector('.nc-relic-synergy-hud');
      expect(panelEl).not.toBeNull();
      expect(stripEl).not.toBeNull();
      expect(hudEl).not.toBeNull();

      // Configure pre-overflow panel rect; hudEl compat stub stays 0x0 just like real browser DOM
      hudEl!.rect = makeDomRect(0, 0, 0, 0);
      hudEl!.onGetBoundingClientRect = () => {
        hudRectCalls += 1;
      };
      panelEl!.rect = makeDomRect(740, 530, 520, 178);
      panelEl!.onGetBoundingClientRect = () => {
        panelRectCalls += 1;
      };
      access.game.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return makeDomRect(0, 0, 1280, 720);
        },
      };

      const battleRun = enterFirstBattle(2025);
      const baseVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const activeSynergies: readonly RelicSynergyBadgeView[] = [
        {
          tag: 'corrode',
          label: '蚀印',
          count: 2,
          tier: 1,
          nextThreshold: 3,
          pillLabel: '✦ 蚀印 2件',
          activeBonusSummary: '腐蚀+1',
          nextBonusSummary: '腐蚀+2',
          tooltip: '蚀印 2件',
        },
        {
          tag: 'ember',
          label: '余烬',
          count: 2,
          tier: 1,
          nextThreshold: 3,
          pillLabel: '✦ 余烬 2件',
          activeBonusSummary: '灼伤+1',
          nextBonusSummary: '灼伤+2',
          tooltip: '余烬 2件',
        },
      ];
      const relicA: RelicView = {
        id: 'relic_fsl_a',
        name: '青铜残灯',
        category: 'combat',
        upside: '伤害+10%',
        downside: '气血上限-8%',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'corrode', label: '蚀印' }],
      };
      const battleVmWithSynergies: UiViewModel = {
        ...baseVm,
        relics: [relicA],
        relicSynergies: activeSynergies,
      };
      access.runState = battleRun;
      const snapSpy = vi
        .spyOn(access as unknown as { readSnapshot: () => UiViewModel }, 'readSnapshot')
        .mockReturnValue(battleVmWithSynergies);
      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');

      // Activate live Phaser rAF loop (real browser mode)
      phaserLoopState.running = true;
      access.invalidateSynergyHudBoundsCache(true);
      pendingRafQueue.length = 0;
      hudRectCalls = 0;
      panelRectCalls = 0;
      canvasRectCalls = 0;

      // (a) dispatch() synchronously calls refreshViewModel() -> hud.update() -> triggerFeedbackForStep().
      //     Under live Phaser rAF loop, ZERO getBoundingClientRect() calls may happen during dispatch() (no FSL)!
      access.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(hudRectCalls, 'live-rAF dispatch() must not force layout on hudEl').toBe(0);
      expect(panelRectCalls, 'live-rAF dispatch() must not force layout on panelEl').toBe(0);
      expect(canvasRectCalls, 'live-rAF dispatch() must not force layout on canvas').toBe(0);
      expect(access.battleSynergyHudBoundsDirty).toBe(true);
      expect(access.stageDirty).toBe(true);
      expect(pendingRafQueue.length, 'hud.ts must have queued its rAF overflow sync').toBeGreaterThan(0);

      // (b) Simulate Phaser rAF #1 running BEFORE hud.ts's overflow rAF callback:
      //     redrawStage() measures the pre-overflow panel rect ONCE.
      access.reducedMotion = true;
      access.update(1000, 16.67);
      expect(panelRectCalls).toBe(1);
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({ x: 740, y: 530, width: 520, height: 178 });

      // (c) Now hud.ts's rAF callback runs AFTER Phaser rAF #1 and toggles .nc-synergy-strip--overflow,
      //     expanding the panel geometry to its post-overflow rect!
      stripEl!.rect = makeDomRect(740, 560, 200, 24);
      const lastPill = stripEl!.lastElementChild;
      expect(lastPill).not.toBeNull();
      lastPill!.rect = makeDomRect(900, 560, 120, 24); // pill.right (1020) - strip.right (940) > 2 -> overflow = true!
      const rafCallbacks = pendingRafQueue.splice(0, pendingRafQueue.length);
      for (const cb of rafCallbacks) {
        cb(1016);
      }
      expect(stripEl!.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      panelEl!.rect = makeDomRect(716, 514, 544, 194);

      // (d) On Phaser rAF #2 (even with reducedMotion = true!), ExploreScene detects the overflow class flip,
      //     invalidates the stale pre-overflow cache, marks stageDirty, and re-measures the fresh post-overflow rect!
      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      access.update(1016, 16.67);
      expect(panelRectCalls, 'post-overflow rAF tick must re-measure updated panel rect once').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({ x: 716, y: 514, width: 544, height: 194 });

      // (e) Explore floor_descended callout under live rAF also defers getBoundingClientRect() out of triggerFeedbackForStep()
      panelRectCalls = 0;
      canvasRectCalls = 0;
      access.invalidateSynergyHudBoundsCache(true);
      const exploreVm: UiViewModel = { ...battleVmWithSynergies, phase: 'explore', battle: null };
      snapSpy.mockReturnValue(exploreVm);
      access.currentVm = exploreVm;
      access.triggerFeedbackForStep(
        {
          ...battleRun,
          phase: 'explore',
          battle: null,
          lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
        },
        exploreVm,
        null,
      );
      expect(panelRectCalls, 'live-rAF explore floor_descended must defer panel rect read to redrawStage').toBe(0);
      expect(canvasRectCalls).toBe(0);
      expect(access.stageDirty).toBe(true);
      access.update(1040, 16.67);
      expect(panelRectCalls, 'next rAF redrawStage flushes deferred explore panel rect measurement').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({ x: 716, y: 514, width: 544, height: 194 });

      snapSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('invalidates buildSynergyHudLayoutSignature on same-count relic swap, downside badge change, synergy label/pill changes, and resize', () => {
    const env = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const relic1: RelicView = {
        id: 'relic_sig_short',
        name: '灯',
        category: 'combat',
        upside: '攻击+5%',
        downside: '无',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'corrode', label: '蚀印' }],
      };
      const vm1: UiViewModel = {
        ...baseVm,
        relics: [relic1],
        relicSynergies: [
          {
            tag: 'corrode',
            label: '蚀印',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '✦ 蚀印 2件',
            activeBonusSummary: '腐蚀+1',
            nextBonusSummary: '腐蚀+2',
            tooltip: '蚀印 2件',
          },
        ],
      };

      const sigBase = access.buildSynergyHudLayoutSignature(vm1, 1);

      // (a) Same-count relic swap (id + name changed, length still 1) MUST change signature!
      const vmSwapped: UiViewModel = {
        ...vm1,
        relics: [
          {
            ...relic1,
            id: 'relic_sig_long_name',
            name: '玄冥长明古铜残灯',
          },
        ],
      };
      expect(
        access.buildSynergyHudLayoutSignature(vmSwapped, 1),
        'same-count relic swap with different id/name must invalidate layout signature',
      ).not.toBe(sigBase);

      // (b) Downside badge change (none -> concrete downside, triggering .nc-relic-downside-badge) MUST change signature!
      const vmWithDownside: UiViewModel = {
        ...vm1,
        relics: [
          {
            ...relic1,
            downside: '受击伤害+15%',
          },
        ],
      };
      expect(
        access.buildSynergyHudLayoutSignature(vmWithDownside, 1),
        'downside change adding downside badge must invalidate layout signature',
      ).not.toBe(sigBase);

      // (c) Relic active/charges depletion (adds/changes charge/depleted badge) MUST change signature!
      const vmDepleted: UiViewModel = {
        ...vm1,
        relics: [
          {
            ...relic1,
            active: false,
            charges: 0,
          },
        ],
      };
      expect(
        access.buildSynergyHudLayoutSignature(vmDepleted, 1),
        'relic active/charges state transition must invalidate layout signature',
      ).not.toBe(sigBase);

      // (d) Relic synergy tag label change MUST change signature!
      const vmTagChanged: UiViewModel = {
        ...vm1,
        relics: [
          {
            ...relic1,
            synergyTags: [{ tag: 'ember', label: '余烬' }],
          },
        ],
      };
      expect(
        access.buildSynergyHudLayoutSignature(vmTagChanged, 1),
        'relic synergy tag swap must invalidate layout signature',
      ).not.toBe(sigBase);

      // (e) Synergy badge pillLabel change MUST change signature!
      const vmPillChanged: UiViewModel = {
        ...vm1,
        relicSynergies: [
          {
            ...vm1.relicSynergies![0]!,
            pillLabel: '❖ 蚀印 2件·强化',
          },
        ],
      };
      expect(
        access.buildSynergyHudLayoutSignature(vmPillChanged, 1),
        'synergy pillLabel change must invalidate layout signature',
      ).not.toBe(sigBase);

      // (f) Window resize invalidates layout signature as well
      env.dispatchWindowResize();
      expect(
        access.buildSynergyHudLayoutSignature(vm1, 1),
        'window resize must invalidate layout signature',
      ).not.toBe(sigBase);
    } finally {
      scene.dispose();
    }
  });

  it('[Red-Team Finding 1] repositions freshly spawned live-rAF battle & explore floor_descended callouts once deferred HUD bounds arrive, and re-measures Explore HUD on overflow & resize', () => {
    const env = installFakeDom();
    const pendingRafQueue: FrameRequestCallback[] = [];
    let rafSeq = 0;
    const winObj = globalThis.window as unknown as {
      requestAnimationFrame: (cb: FrameRequestCallback) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    winObj.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafSeq += 1;
      pendingRafQueue.push(cb);
      return rafSeq;
    };
    winObj.cancelAnimationFrame = () => {};

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    const calloutOverlapsRect = (
      c: { text: string; x: number; y: number; fontSize: number; durationMs: number; banner: boolean },
      computeOffsetY: (ageMs: number, durationMs: number) => number,
      rect: { x: number; y: number; width: number; height: number },
    ): boolean => {
      let units = 0;
      for (let idx = 0; idx < c.text.length; idx += 1) {
        units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
      }
      const halfW = Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4) + (c.banner ? 18 : 0);
      const halfH = Math.ceil(c.fontSize * 0.6) + (c.banner ? 4 : 0);
      const topY = c.y + computeOffsetY(c.durationMs, c.durationMs) - halfH;
      const botY = c.y + halfH;
      return (
        c.x + halfW > rect.x &&
        c.x - halfW < rect.x + rect.width &&
        botY > rect.y &&
        topY < rect.y + rect.height
      );
    };

    try {
      const stageRec = createBlinkLikeCtx();
      access.stageCtx = stageRec.ctx;
      access.usingDirectGameCanvas = true;

      let hudRectCalls = 0;
      let panelRectCalls = 0;
      const panelEl = uiContainer.querySelector('.nc-relic-panel');
      const stripEl = uiContainer.querySelector('.nc-synergy-strip');
      const hudEl = uiContainer.querySelector('.nc-relic-synergy-hud');
      expect(panelEl).not.toBeNull();
      expect(stripEl).not.toBeNull();
      expect(hudEl).not.toBeNull();

      const battleSynergyRect = { x: 924, y: 62, width: 340, height: 170 };
      hudEl!.rect = makeDomRect(
        battleSynergyRect.x,
        battleSynergyRect.y,
        battleSynergyRect.width,
        battleSynergyRect.height,
      );
      hudEl!.setAttribute('data-relic-synergy-hud', 'active');
      hudEl!.onGetBoundingClientRect = () => {
        hudRectCalls += 1;
      };
      panelEl!.rect = makeDomRect(740, 530, 520, 178);
      panelEl!.onGetBoundingClientRect = () => {
        panelRectCalls += 1;
      };
      access.game.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      // (a) Live-rAF battle triggerFeedbackForStep spawns back-row foe callouts BEFORE HUD bounds are measured;
      //     next rAF frame measures battleSynergyRect & pushes to vfx -> callouts MUST reposition clear of HUD!
      const battleRun = enterFirstBattle(2025);
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const backFoe0 = previewBattle.foes[1] ?? {
        ...previewBattle.foes[0]!,
        instanceId: 'foe_back_0',
        isFront: false,
      };
      const backFoe1 = previewBattle.foes[2] ?? {
        ...previewBattle.foes[0]!,
        instanceId: 'foe_back_1',
        isFront: false,
      };
      const backRowBattle: BattleView = {
        ...previewBattle,
        foes: [
          { ...previewBattle.foes[0]!, hp: 80, maxHp: 80 },
          { ...backFoe0, instanceId: 'foe_back_0', hp: 70, maxHp: 70 },
          { ...backFoe1, instanceId: 'foe_back_1', hp: 70, maxHp: 70 },
        ],
        recentEvents: [
          {
            id: 'rt1_hit_back0',
            kind: 'hit',
            sourceId: previewBattle.allies[0]!.instanceId,
            targetId: 'foe_back_0',
            value: 31,
            effectiveness: 'neutral',
            label: '31',
          },
          {
            id: 'rt1_crit_back1',
            kind: 'crit',
            sourceId: previewBattle.allies[0]!.instanceId,
            targetId: 'foe_back_1',
            value: 48,
            effectiveness: 'advantage',
            label: '48',
          },
        ],
      };
      const baseBattleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const activeSynergies: readonly RelicSynergyBadgeView[] = [
        {
          tag: 'corrode',
          label: '蚀印',
          count: 2,
          tier: 1,
          nextThreshold: 3,
          pillLabel: '✦ 蚀印 2件',
          activeBonusSummary: '腐蚀+1',
          nextBonusSummary: '腐蚀+2',
          tooltip: '蚀印 2件',
        },
      ];
      const relicA: RelicView = {
        id: 'relic_rt1_a',
        name: '青铜残灯',
        category: 'combat',
        upside: '伤害+10%',
        downside: '无',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'corrode', label: '蚀印' }],
      };
      const battleVmWithBackHits: UiViewModel = {
        ...baseBattleVm,
        phase: 'battle',
        battle: backRowBattle,
        relics: [relicA],
        relicSynergies: activeSynergies,
      };
      access.runState = battleRun;
      access.currentVm = battleVmWithBackHits;
      const snapSpy = vi
        .spyOn(access as unknown as { readSnapshot: () => UiViewModel }, 'readSnapshot')
        .mockReturnValue(battleVmWithBackHits);

      phaserLoopState.running = true;
      access.reducedMotion = true;
      access.invalidateSynergyHudBoundsCache(true);
      hudRectCalls = 0;

      access.triggerFeedbackForStep(
        { ...battleRun, lastEvents: [] },
        battleVmWithBackHits,
        backRowBattle,
      );
      expect(hudRectCalls, 'live-rAF triggerFeedbackForStep must defer layout read').toBe(0);
      expect(access.vfx.callouts.length).toBeGreaterThanOrEqual(2);

      // Next rAF frame measures battleSynergyRect and updates vfx before drawing callouts
      access.update(1000, 16.67);
      expect(hudRectCalls).toBe(1);
      for (const c of access.vfx.callouts) {
        expect(
          calloutOverlapsRect(c, (a, d) => access.vfx.computeCalloutOffsetY(a, d), battleSynergyRect),
          `Battle callout "${c.text}" at (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) must clear deferred synergy HUD rect`,
        ).toBe(false);
      }

      // (b) Live-rAF explore floor_descended callout must ALSO reposition clear of expanded bottom-right panel!
      hudEl!.rect = makeDomRect(0, 0, 0, 0);
      hudEl!.setAttribute('data-relic-synergy-hud', 'empty');
      panelEl!.classList.remove('nc-relic-panel--empty');
      panelEl!.classList.add('nc-relic-panel--has-synergies');
      const explorePanelRect = { x: 740, y: 530, width: 520, height: 178 };
      panelEl!.rect = makeDomRect(
        explorePanelRect.x,
        explorePanelRect.y,
        explorePanelRect.width,
        explorePanelRect.height,
      );
      const lvDir = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
      lvDir.triggerLevelUp(4, { x: 960, y: 635 }, '气血+3 · 攻+1 · 防+1');
      const lvInternal = lvDir as unknown as {
        callouts: Array<{
          text: string;
          x: number;
          y: number;
          fontSize: number;
          durationMs: number;
          banner: boolean;
        }>;
        computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
      };
      expect(lvInternal.callouts.length).toBe(2);
      // Confirm non-vacuous: BEFORE deferred bounds arrive, at least one callout overlaps explorePanelRect
      expect(
        lvInternal.callouts.some((c) =>
          calloutOverlapsRect(c, (a, d) => lvInternal.computeCalloutOffsetY(a, d), explorePanelRect),
        ),
      ).toBe(true);
      // Simulate 1 rAF tick before first draw, then deferred setRelicSynergyHudBounds arrives
      lvDir.update(0.01667);
      lvDir.setRelicSynergyHudBounds(explorePanelRect);
      for (const c of lvInternal.callouts) {
        expect(
          calloutOverlapsRect(c, (a, d) => lvInternal.computeCalloutOffsetY(a, d), explorePanelRect),
          `Deferred explore isLevelUp callout "${c.text}" at (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) must clear panel`,
        ).toBe(false);
      }

      // (c) Explore-mode synergyOverflowWatchFrames AND handleWindowResize MUST re-measure & push updated rect to vfx!
      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');
      const exploreVm: UiViewModel = {
        ...battleVmWithBackHits,
        phase: 'explore',
        battle: null,
      };
      snapSpy.mockReturnValue(exploreVm);
      access.currentVm = exploreVm;
      access.refreshViewModel();
      access.invalidateSynergyHudBoundsCache(true);
      pendingRafQueue.length = 0;

      // Trigger Explore floor_descended to measure initial pre-overflow panel rect on Frame #1
      access.triggerFeedbackForStep(
        {
          ...battleRun,
          phase: 'explore',
          battle: null,
          lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
        },
        exploreVm,
        null,
      );
      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      access.update(1100, 16.67);
      expect(panelRectCalls).toBe(1);
      expect(access.pendingExploreSynergyHudMeasure).toBe(false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(explorePanelRect);

      // Now simulate hud.ts rAF toggling .nc-synergy-strip--overflow in Explore mode -> panel expands!
      const expandedExploreRect = { x: 716, y: 514, width: 544, height: 194 };
      stripEl!.classList.add('nc-synergy-strip--overflow');
      panelEl!.rect = makeDomRect(
        expandedExploreRect.x,
        expandedExploreRect.y,
        expandedExploreRect.width,
        expandedExploreRect.height,
      );
      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      access.update(1120, 16.67);
      expect(
        panelRectCalls,
        'Explore-mode synergyOverflowWatchFrames drift must re-measure expanded panel rect',
      ).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(expandedExploreRect);

      // Now simulate window resize in Explore mode -> panel moves/resizes!
      const resizedExploreRect = { x: 680, y: 492, width: 580, height: 212 };
      panelEl!.rect = makeDomRect(
        resizedExploreRect.x,
        resizedExploreRect.y,
        resizedExploreRect.width,
        resizedExploreRect.height,
      );
      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      env.dispatchWindowResize();
      expect(access.pendingExploreSynergyHudMeasure).toBe(true);
      access.update(1140, 16.67);
      expect(
        panelRectCalls,
        'Explore-mode handleWindowResize must re-measure resized panel rect',
      ).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(resizedExploreRect);

      snapSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('[Red-Team Audit2 Finding 2] aligns Check 2 & >720ms terminal trajectory in intersectsHudExclusion so deferred HUD repositioning never silently keeps colliding callouts, and skips NaN ageMs callouts', () => {
    // (a) durationMs > 720ms: callout rises farther between 720ms (-40.55px) and 1500ms (-48px) into HUD band.
    //     Check 1 (0..720ms) does not touch the HUD rect, while Check 2 (terminal 1500ms) DOES overlap!
    const dirLong = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    dirLong.triggerLevelUp(5, { x: 640, y: 500 }, '气血+4 · 攻+2');
    type CalloutInspect = {
      text: string;
      x: number;
      y: number;
      anchorX: number;
      fontSize: number;
      durationMs: number;
      ageMs: number;
      banner: boolean;
      hasRendered?: boolean;
      isLevelUp?: boolean;
      tier: 'major' | 'minor';
      element: string | null;
    };
    const longInternal = dirLong as unknown as {
      callouts: CalloutInspect[];
      computeCalloutOffsetY(ageMs: number, durationMs: number): number;
    };
    expect(longInternal.callouts.length).toBeGreaterThanOrEqual(1);
    const lvBanner = longInternal.callouts[0]!;
    expect(lvBanner.durationMs).toBeGreaterThan(1000);
    // Pin lvBanner at a clean Explore position (640, 500), then place a >=400 bottom-right-band HUD rect
    // strictly above the t=720ms top edge and below the t=durationMs top edge!
    lvBanner.x = 640;
    lvBanner.y = 500;
    lvBanner.anchorX = 640;
    lvBanner.ageMs = 0;
    lvBanner.hasRendered = false;
    // Remove secondary subtitle callout so only lvBanner is tested here
    longInternal.callouts.length = 1;
    const offsetAt720 = longInternal.computeCalloutOffsetY(720, lvBanner.durationMs);
    const offsetAtEnd = longInternal.computeCalloutOffsetY(lvBanner.durationMs, lvBanner.durationMs);
    expect(offsetAtEnd).toBeLessThan(offsetAt720 - 4);
    // Estimate lvBanner baseHalfH (banner: fontSize + 14 -> halfH = ceil((fontSize + 14) * 0.5), >= 16)
    const lvBaseHalfH = Math.ceil((lvBanner.fontSize + 14) * 0.5);
    const topAt720 = lvBanner.y + offsetAt720 - lvBaseHalfH;
    const topAtEnd = lvBanner.y + offsetAtEnd - lvBaseHalfH;
    // Place HUD rect maxY + 4 strictly between topAtEnd and topAt720 (and minY >= 400 for isLevelUp)
    const hudMaxY = Math.floor((topAt720 + topAtEnd) * 0.5) - 4;
    expect(hudMaxY).toBeGreaterThan(404);
    const longHudRect = { x: 560, y: 400, width: 160, height: hudMaxY - 400 };
    expect(topAt720).toBeGreaterThan(longHudRect.y + longHudRect.height + 4);
    expect(topAtEnd).toBeLessThan(longHudRect.y + longHudRect.height + 4);

    const origLongX = lvBanner.x;
    const origLongY = lvBanner.y;
    dirLong.setRelicSynergyHudBounds(longHudRect);
    expect(
      lvBanner.x !== origLongX || lvBanner.y !== origLongY,
      'deferred HUD bounds overlapping >720ms terminal trajectory must reposition callout instead of silently keeping colliding (x, y)',
    ).toBe(true);
    const movedTopAtEnd = lvBanner.y + offsetAtEnd - lvBaseHalfH;
    const movedBotAt0 = lvBanner.y + lvBaseHalfH;
    const movedOverlapsLongHud =
      lvBanner.x + 80 > longHudRect.x - 4 &&
      lvBanner.x - 80 < longHudRect.x + longHudRect.width + 4 &&
      movedBotAt0 > longHudRect.y - 4 &&
      movedTopAtEnd < longHudRect.y + longHudRect.height + 4;
    expect(movedOverlapsLongHud).toBe(false);

    // (b) Pop-scaled horizontal overlap at settled rise height:
    //     Crit callout (popScale=1.48) has halfW > baseHalfW. HUD sits horizontally between
    //     callout.x + baseHalfW + 8 and callout.x + popHalfW - 2, and vertically strictly above
    //     every pop sample (t<=80ms) yet below the terminal settled rise top (endOffsetY=-48).
    //     Check 1 = false (pop samples are too low; settled samples are too narrow), Check 2 = true!
    const dirPop = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    dirPop.trigger(
      {
        id: 'audit2_f2_crit',
        kind: 'crit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 88,
        effectiveness: 'advantage',
        label: '暴击 88',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: { x: 900, y: 200 },
        element: 'fire',
      },
    );
    const popInternal = dirPop as unknown as {
      callouts: CalloutInspect[];
      computeCalloutOffsetY(ageMs: number, durationMs: number): number;
    };
    const critCallout = popInternal.callouts[0]!;
    critCallout.x = 760;
    critCallout.y = 220;
    critCallout.anchorX = 760;
    critCallout.ageMs = 0;
    critCallout.hasRendered = false;
    critCallout.banner = false;
    popInternal.callouts.length = 1;
    // Compute exact settled baseHalfW/baseHalfH vs pop halfW/halfH for critCallout
    const critHasEl = critCallout.element !== null;
    let units = 0;
    for (let idx = 0; idx < critCallout.text.length; idx += 1) {
      units += critCallout.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
    }
    const textW = units * critCallout.fontSize;
    const emblemSize = critHasEl ? Math.max(16, Math.round(critCallout.fontSize * 0.78)) : 0;
    const strokeW = Math.max(4.4, critCallout.fontSize * 0.24);
    const pillInnerW = critHasEl ? emblemSize + 6 + textW : textW;
    const contentW = pillInnerW + Math.max(strokeW, 17.1);
    const legacyHalfW =
      Math.max(28, Math.ceil(critCallout.text.length * critCallout.fontSize * 0.48) + 6) +
      (critHasEl ? Math.ceil(critCallout.fontSize * 0.95) + 6 : 0);
    const baseHalfW = Math.max(legacyHalfW, Math.ceil(contentW * 0.5));
    const popHalfW = Math.max(legacyHalfW, Math.ceil(contentW * 0.5 * 1.48));
    const contentH = Math.max(critCallout.fontSize, emblemSize) + Math.max(strokeW, 10.1);
    const legacyHalfH = Math.ceil(critCallout.fontSize * 0.6) + 4;
    const baseHalfH = Math.max(legacyHalfH, Math.ceil(contentH * 0.5));
    const popHalfH = Math.max(legacyHalfH, Math.ceil(contentH * 0.5 * 1.48));
    expect(popHalfW).toBeGreaterThan(baseHalfW + 10);
    // Horizontally clear of baseHalfW (even with +4 HUD pad), but overlapped by popHalfW!
    const popHudMinX = critCallout.x + baseHalfW + 6;
    expect(critCallout.x + baseHalfW).toBeLessThan(popHudMinX - 4);
    expect(critCallout.x + popHalfW).toBeGreaterThan(popHudMinX - 4);
    // Vertically: strictly above t=80ms (last usePop===1 sample for popScale=1.48), yet overlapped by endTopY!
    const popTopAt80 =
      critCallout.y + popInternal.computeCalloutOffsetY(80, critCallout.durationMs) - popHalfH;
    const critEndTop =
      critCallout.y +
      popInternal.computeCalloutOffsetY(critCallout.durationMs, critCallout.durationMs) -
      baseHalfH;
    expect(popTopAt80).toBeGreaterThan(critEndTop + 1);
    const popHudMaxY = (popTopAt80 + critEndTop) * 0.5 - 4;
    const popHudRect = { x: popHudMinX, y: 100, width: 120, height: popHudMaxY - 100 };
    expect(popTopAt80).toBeGreaterThan(popHudRect.y + popHudRect.height + 4);
    expect(critEndTop).toBeLessThan(popHudRect.y + popHudRect.height + 4);
    const origPopX = critCallout.x;
    const origPopY = critCallout.y;
    dirPop.setRelicSynergyHudBounds(popHudRect);
    expect(
      critCallout.x !== origPopX || critCallout.y !== origPopY,
      'deferred HUD bounds overlapping swept pop-width envelope must reposition callout instead of returning unchanged',
    ).toBe(true);

    // (c) Narrow HUD band strictly between t=0 (offset 0) and t=25ms (offset -24.8px) on a minor callout:
    //     Check 1 (discrete sample points) misses the band, Check 2 (swept envelope) catches it!
    const dirNarrow = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    dirNarrow.trigger(
      {
        id: 'audit2_f2_minor',
        kind: 'hit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 12,
        effectiveness: 'neutral',
        label: '12',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: { x: 900, y: 200 },
      },
    );
    const narrowInternal = dirNarrow as unknown as { callouts: CalloutInspect[] };
    const minorCallout = narrowInternal.callouts[0]!;
    minorCallout.x = 760;
    minorCallout.y = 210;
    minorCallout.anchorX = 760;
    minorCallout.ageMs = 0;
    minorCallout.hasRendered = false;
    minorCallout.tier = 'minor';
    minorCallout.element = null;
    minorCallout.banner = false;
    minorCallout.fontSize = 8;
    narrowInternal.callouts.length = 1;
    const minorHalfH = Math.ceil((8 + Math.max(2.6, 8 * 0.19, 7.1)) * 0.5);
    const t0Top = minorCallout.y - minorHalfH;
    const t25Bot =
      minorCallout.y + longInternal.computeCalloutOffsetY(25, minorCallout.durationMs) + minorHalfH;
    expect(t0Top - t25Bot).toBeGreaterThan(8.2);
    const gapMidY = (t0Top + t25Bot) * 0.5;
    const narrowHudRect = { x: 720, y: gapMidY - 0.1, width: 80, height: 0.2 };
    expect(t0Top).toBeGreaterThan(narrowHudRect.y + narrowHudRect.height + 4);
    expect(t25Bot).toBeLessThan(narrowHudRect.y - 4);
    const origNarrowX = minorCallout.x;
    const origNarrowY = minorCallout.y;
    dirNarrow.setRelicSynergyHudBounds(narrowHudRect);
    expect(
      minorCallout.x !== origNarrowX || minorCallout.y !== origNarrowY,
      'deferred narrow HUD band between sample timestamps must reposition callout cleanly',
    ).toBe(true);

    // (d) NaN ageMs boundary guard: callout with NaN ageMs must be skipped (never repositioned or passed to findClearPosition)
    const dirNan = new BattleVfxDirector({ calloutClarity: true, reducedStimulus: false });
    dirNan.trigger(
      {
        id: 'audit2_f2_nan',
        kind: 'hit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 25,
        effectiveness: 'neutral',
        label: '25',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: { x: 900, y: 200 },
        element: 'fire',
      },
    );
    const nanInternal = dirNan as unknown as { callouts: CalloutInspect[] };
    const nanCallout = nanInternal.callouts[0]!;
    nanCallout.x = 760;
    nanCallout.y = 200;
    nanCallout.anchorX = 760;
    nanCallout.ageMs = Number.NaN;
    nanCallout.hasRendered = false;
    dirNan.setRelicSynergyHudBounds({ x: 700, y: 140, width: 140, height: 100 });
    expect(
      nanCallout.x,
      'callout with NaN ageMs must be skipped by repositionFreshCalloutsForRelicSynergyHud',
    ).toBe(760);
    expect(nanCallout.y).toBe(200);
  });

  it('[Red-Team Audit2 Finding 4] measures and pushes Explore relic panel HUD bounds after Floor 1 relic pickup without floor_descended, with zero reflow when relics are empty', () => {
    const env = installFakeDom();
    const pendingRafQueue: FrameRequestCallback[] = [];
    let rafSeq = 0;
    const winObj = globalThis.window as unknown as {
      requestAnimationFrame: (cb: FrameRequestCallback) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    winObj.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafSeq += 1;
      pendingRafQueue.push(cb);
      return rafSeq;
    };
    winObj.cancelAnimationFrame = () => {};

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    phaserLoopState.running = true;
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const stageRec = createBlinkLikeCtx();
      access.stageCtx = stageRec.ctx;
      access.usingDirectGameCanvas = true;

      let panelRectCalls = 0;
      const panelEl = uiContainer.querySelector('.nc-relic-panel');
      const stripEl = uiContainer.querySelector('.nc-synergy-strip');
      expect(panelEl).not.toBeNull();
      expect(stripEl).not.toBeNull();
      panelEl!.onGetBoundingClientRect = () => {
        panelRectCalls += 1;
      };
      access.game.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');

      // (a) Floor 1 Explore with 0 relics (no battle, no resize, no floor_descended):
      //     cachedRelicPanelEl is null and normal Explore ticks do ZERO redundant panel reflow!
      expect(access.currentVm.phase).toBe('explore');
      expect(access.currentVm.relics).toHaveLength(0);
      expect(access.cachedRelicPanelEl).toBeNull();
      expect(access.pendingExploreSynergyHudMeasure).toBe(false);
      access.reducedMotion = true;
      access.stageDirty = true;
      access.update(100, 16.67);
      expect(panelRectCalls, 'empty Floor 1 Explore must perform 0 panel getBoundingClientRect calls').toBe(0);
      expect(access.cachedRelicPanelEl).toBeNull();

      // (b) Claiming a relic on Floor 1 Explore WITHOUT floor_descended / battle / resize:
      //     refreshViewModel() + triggerFeedbackForStep() defer measurement (0 FSL synchronously),
      //     then the next Explore rAF frame measures & pushes the bottom-right panel rect to vfx!
      const explorePanelRect = { x: 740, y: 530, width: 520, height: 178 };
      panelEl!.rect = makeDomRect(
        explorePanelRect.x,
        explorePanelRect.y,
        explorePanelRect.width,
        explorePanelRect.height,
      );
      const pickedRelic: RelicView = {
        id: 'relic_f1_pickup',
        name: '青铜残灯',
        category: 'combat',
        upside: '伤害+10%',
        downside: '无',
        charges: null,
        active: true,
        synergyTags: [{ tag: 'corrode', label: '蚀印' }],
      };
      const exploreWithRelicVm: UiViewModel = {
        ...access.currentVm,
        phase: 'explore',
        battle: null,
        relics: [pickedRelic],
      };
      const snapSpy = vi
        .spyOn(access as unknown as { readSnapshot: () => UiViewModel }, 'readSnapshot')
        .mockReturnValue(exploreWithRelicVm);

      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      access.refreshViewModel();
      access.triggerFeedbackForStep(
        {
          ...access.runState!,
          phase: 'explore',
          battle: null,
          lastEvents: [],
        },
        exploreWithRelicVm,
        null,
      );
      expect(panelRectCalls, 'live-rAF Floor 1 relic pickup must defer panel read (0 FSL)').toBe(0);
      expect(
        access.pendingExploreSynergyHudMeasure,
        'Floor 1 Explore relic pickup must arm pendingExploreSynergyHudMeasure even without floor_descended',
      ).toBe(true);

      // Next Explore rAF frame measures once, populates cachedRelicPanelEl, and pushes rect to vfx
      access.update(200, 16.67);
      expect(panelRectCalls, 'next Explore rAF frame must measure newly populated relic panel once').toBe(1);
      expect(access.pendingExploreSynergyHudMeasure).toBe(false);
      expect(access.hasCachedBattleSynergyHudRect).toBe(true);
      expect(access.cachedRelicPanelEl).toBe(panelEl);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(explorePanelRect);

      // Steady-state Explore frame does 0 additional panel reflows
      access.stageDirty = true;
      access.update(220, 16.67);
      expect(panelRectCalls).toBe(1);

      // (c) Subsequent hud.ts rAF overflow class flip in Floor 1 Explore is now detected because cachedRelicPanelEl is populated!
      const expandedRect = { x: 710, y: 512, width: 550, height: 196 };
      stripEl!.classList.add('nc-synergy-strip--overflow');
      panelEl!.rect = makeDomRect(expandedRect.x, expandedRect.y, expandedRect.width, expandedRect.height);
      panelRectCalls = 0;
      setBoundsSpy.mockClear();
      access.update(240, 16.67);
      expect(panelRectCalls, 'overflow class drift after Floor 1 relic pickup must re-measure expanded panel').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(expandedRect);

      snapSpy.mockRestore();
      void env;
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 7. R2-A Audit Finding #2 (P1): Missing getContext Guards, Anti-Black-Screen
//    Battle Backdrop Fallback, Zero Offscreen Leaks & Safe Creature Prewarm Clip
// =============================================================================

describe('R2-Audit-2 (P1): getContext guards prevent crashes, battle black screen, offscreen canvas leaks, and unclipped creature prewarm pollution', () => {
  it('guards missing/null/undefined getContext in spotlight, prewarm, and battle backdrop baking without leaking canvases or blitting a black backdrop', () => {
    installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      const stubCanvases: Array<{ width: number; height: number; getContext?: (kind: string) => unknown }> = [];
      let stubMode: 'missing' | 'null' | 'undefined' = 'missing';
      const origCreateElement = globalThis.document.createElement;
      const createSpy = vi
        .spyOn(globalThis.document, 'createElement')
        .mockImplementation((tag: string) => {
          if (tag.toLowerCase() === 'canvas') {
            const stub: { width: number; height: number; getContext?: (kind: string) => unknown } =
              stubMode === 'missing'
                ? { width: 0, height: 0 }
                : stubMode === 'null'
                  ? { width: 0, height: 0, getContext: () => null }
                  : { width: 0, height: 0, getContext: () => undefined };
            stubCanvases.push(stub);
            return stub as unknown as HTMLElement;
          }
          return origCreateElement.call(globalThis.document, tag);
        });

      const modes: ReadonlyArray<'missing' | 'null' | 'undefined'> = ['missing', 'null', 'undefined'];
      for (const mode of modes) {
        stubMode = mode;
        stubCanvases.length = 0;
        access.battleSpotlightCanvas = null;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';

        // (a) ensureBattleSpotlightCanvas must not throw, must return null, and must zero stub canvas to prevent leaks
        let spotlightResult: HTMLCanvasElement | null = null;
        expect(() => {
          spotlightResult = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        }, `ensureBattleSpotlightCanvas must survive getContext=${mode}`).not.toThrow();
        expect(spotlightResult).toBeNull();
        expect(access.battleSpotlightCanvas).toBeNull();
        expect(stubCanvases.length).toBe(1);
        expect(stubCanvases[0]!.width).toBe(0);
        expect(stubCanvases[0]!.height).toBe(0);

        // (b) ensureBattleSurfacePrewarm must NOT retain blank battleBackdropCanvas and must zero all failed offscreen canvases
        stubCanvases.length = 0;
        expect(() => {
          access.ensureBattleSurfacePrewarm();
        }, `ensureBattleSurfacePrewarm must survive getContext=${mode}`).not.toThrow();
        expect(access.battleSpotlightCanvas).toBeNull();
        expect(
          access.battleBackdropCanvas,
          `ensureBattleSurfacePrewarm must not assign blank battleBackdropCanvas when getContext=${mode}`,
        ).toBeNull();
        for (const c of stubCanvases) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }

        // (c) drawCachedBattleBackdrop must NOT blit a blank/black canvas; it MUST fall back to drawing directly onto stage ctx!
        stubCanvases.length = 0;
        let stageFillRects = 0;
        const stageDrawImageSources: unknown[] = [];
        const stageRec = createBlinkLikeCtx();
        const rawStage = stageRec.ctx as unknown as {
          fillRect: (...args: unknown[]) => void;
          drawImage: (source: unknown, ...args: unknown[]) => void;
        };
        const origFillRect = rawStage.fillRect;
        rawStage.fillRect = (...args: unknown[]) => {
          stageFillRects += 1;
          origFillRect(...args);
        };
        rawStage.drawImage = (source: unknown) => {
          stageDrawImageSources.push(source);
        };

        expect(() => {
          access.drawCachedBattleBackdrop(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);
        }, `drawCachedBattleBackdrop must survive getContext=${mode}`).not.toThrow();
        expect(access.battleBackdropCanvas).toBeNull();
        expect(
          stageDrawImageSources.some((src) => stubCanvases.includes(src as (typeof stubCanvases)[number])),
          'must never blit a failed/blank stub backdrop canvas',
        ).toBe(false);
        expect(stageFillRects, 'must fall back to drawDungeonViewport + veil on stage ctx').toBeGreaterThan(0);
        for (const c of stubCanvases) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }
      }

      // (d) Pre-existing battleBackdropCanvas whose context becomes null on bake MUST be zeroed and nulled out
      stubMode = 'null';
      const staleBackdrop = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getContext: () => null,
      };
      access.battleBackdropCanvas = staleBackdrop as unknown as HTMLCanvasElement;
      access.battleBackdropKey = '';
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(staleBackdrop.width).toBe(0);
      expect(staleBackdrop.height).toBe(0);

      createSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('never draws unclipped onto a stub targetCtx missing beginPath/rect/clip in prewarmCreatureRenderer and safely guards fallback scratch getContext', () => {
    installFakeDom();
    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
    ];

    // (a) targetCtx missing clip() (or beginPath/rect) must NEVER receive draw ops (zero main-screen pollution!)
    //     and falls back to isolated scratch canvas instead of drawing unclipped onto the visible canvas.
    let pollutedTargetDraws = 0;
    const baseRec = createBlinkLikeCtx();
    const unclippableTargetCtx = {
      ...(baseRec.ctx as unknown as Record<string, unknown>),
      clip: undefined,
      translate: () => {
        pollutedTargetDraws += 1;
      },
      fill: () => {
        pollutedTargetDraws += 1;
      },
      stroke: () => {
        pollutedTargetDraws += 1;
      },
      fillRect: () => {
        pollutedTargetDraws += 1;
      },
    } as unknown as CanvasRenderingContext2D;

    const warmedViaFallback = prewarmCreatureRenderer(specs, [64], unclippableTargetCtx);
    expect(pollutedTargetDraws, 'unclippable targetCtx must never be drawn on').toBe(0);
    expect(warmedViaFallback).toBe(1);
    expect(activeEnv!.createdCanvases).toHaveLength(1);
    expect(activeEnv!.createdCanvases[0]!.width).toBe(0);
    expect(activeEnv!.createdCanvases[0]!.height).toBe(0);

    // Also verify missing beginPath or rect never polls/pollutes targetCtx
    for (const omittedKey of ['beginPath', 'rect'] as const) {
      pollutedTargetDraws = 0;
      const partialTarget = {
        ...(baseRec.ctx as unknown as Record<string, unknown>),
        [omittedKey]: undefined,
        fill: () => {
          pollutedTargetDraws += 1;
        },
        stroke: () => {
          pollutedTargetDraws += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      const warmedPartial = prewarmCreatureRenderer(specs, [64], partialTarget);
      expect(pollutedTargetDraws, `targetCtx missing ${omittedKey} must never be drawn on`).toBe(0);
      expect(warmedPartial).toBe(1);
    }

    // (b) When BOTH targetCtx lacks clip AND fallback offscreen canvas lacks getContext / returns null / undefined:
    //     must NOT throw, must zero scratch dimensions, must return 0, and must NOT pollute targetCtx!
    for (const mode of ['missing', 'null', 'undefined'] as const) {
      const stubScratch: { width: number; height: number; getContext?: (kind: string) => unknown } =
        mode === 'missing'
          ? { width: 0, height: 0 }
          : mode === 'null'
            ? { width: 0, height: 0, getContext: () => null }
            : { width: 0, height: 0, getContext: () => undefined };
      const spy = vi
        .spyOn(globalThis.document, 'createElement')
        .mockReturnValue(stubScratch as unknown as HTMLElement);
      pollutedTargetDraws = 0;
      let warmed = -1;
      expect(() => {
        warmed = prewarmCreatureRenderer(specs, [64], unclippableTargetCtx);
      }, `prewarmCreatureRenderer fallback must survive scratch getContext=${mode}`).not.toThrow();
      expect(warmed).toBe(0);
      expect(pollutedTargetDraws).toBe(0);
      expect(stubScratch.width).toBe(0);
      expect(stubScratch.height).toBe(0);
      spy.mockRestore();
    }
  });
});

// =============================================================================
// 8. R2-A Audit Finding #3 (P2): dtSec <= 0 Flushes Coalesced stageDirty Frame
//    Without Advancing Timers & Resize Sets stageDirty Under reducedMotion
// =============================================================================

describe('R2-Audit-3 (P2): dtSec <= 0 flushes coalesced stageDirty without advancing timers and resize marks stageDirty under reducedMotion', () => {
  it('flushes coalesced stageDirty on delta === 0, negative delta, and NaN without advancing timers, and stays silent before create() or after dispose()', () => {
    installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR2Access;

    // Before create(): update(0, 0) must NOT draw prematurely even though stageDirty starts true
    const preCreateRedrawSpy = vi.spyOn(access, 'redrawStage');
    access.update(0, 0);
    expect(preCreateRedrawSpy).toHaveBeenCalledTimes(0);

    scene.create();
    try {
      const redrawSpy = vi.spyOn(access, 'redrawStage');
      phaserLoopState.running = true;

      for (const nonPositiveDelta of [0, -16.67, Number.NaN]) {
        access.dispatch({ type: 'switch_active', memberIndex: 1 });
        expect(access.stageDirty).toBe(true);
        access.elapsedSec = 4.25;
        access.frameAccumSec = 0.08;
        access.battleTurnCadenceRemainingSec = 0.5;
        access.relicToastRemainingSec = 1.5;
        access.battleOutroRemainingSec = 0.75;
        redrawSpy.mockClear();

        access.update(1000, nonPositiveDelta);
        expect(
          redrawSpy,
          `update(1000, ${String(nonPositiveDelta)}) must flush coalesced stageDirty redraw`,
        ).toHaveBeenCalledTimes(1);
        expect(access.stageDirty).toBe(false);
        expect(access.frameAccumSec).toBe(0);
        // Zero timer advancement!
        expect(access.elapsedSec).toBe(4.25);
        expect(access.battleTurnCadenceRemainingSec).toBe(0.5);
        expect(access.relicToastRemainingSec).toBe(1.5);
        expect(access.battleOutroRemainingSec).toBe(0.75);

        // Second dtSec <= 0 tick with stageDirty === false must NOT redraw again
        access.update(1000, nonPositiveDelta);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
      }

      redrawSpy.mockClear();
      scene.dispose();
      // After dispose(): update(1000, 0) must NOT redraw even if stageDirty is manually flipped
      access.stageDirty = true;
      access.update(1000, 0);
      expect(redrawSpy).toHaveBeenCalledTimes(0);
    } finally {
      scene.dispose();
    }
  });

  it('sets stageDirty = true on window resize and Phaser.Scale.Events.RESIZE so reducedMotion redraws fresh layout on the next tick', () => {
    const env = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();
    const access = scene as unknown as ExploreSceneR2Access;

    try {
      // Advance past any boot/glide animations so reducedMotion is completely idle
      for (let i = 0; i < 6; i += 1) {
        access.update(100 + i * 30, 30);
      }
      access.reducedMotion = true;
      access.stageDirty = false;
      const redrawSpy = vi.spyOn(access, 'redrawStage');

      // (a) window resize under reducedMotion sets stageDirty = true and redraws once on next update()
      env.dispatchWindowResize();
      expect(access.stageDirty).toBe(true);
      access.update(500, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);
      // Subsequent idle tick stays silent under reducedMotion
      access.update(520, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);

      // (b) Phaser.Scale.Events.RESIZE under reducedMotion also sets stageDirty = true and redraws once
      redrawSpy.mockClear();
      const scaleResizeListeners = phaserLoopState.scaleListeners.get('resize');
      expect(scaleResizeListeners?.size ?? 0).toBe(1);
      for (const fn of [...(scaleResizeListeners ?? [])]) {
        fn();
      }
      expect(access.stageDirty).toBe(true);
      access.update(540, 16.67);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 9. Hard Redlines Check on Modified Files
// =============================================================================

describe('R2-6: Hard redlines on ExploreScene.ts and regression test', () => {
  it('enforces zero Math.random, zero shadowBlur, zero pure white/black hex, and zero TS suppression directives in R2 additions', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(sceneSrc).not.toContain('Math.random');
    expect(sceneSrc).not.toMatch(/shadowBlur\s*=/);
    expect(sceneSrc).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    expect(sceneSrc).not.toContain('@ts-ignore');
    expect(sceneSrc).not.toContain('@ts-expect-error');
    expect(sceneSrc).not.toContain('eslint-disable');
    expect(sceneSrc).toContain('private setCtxFont(');
    expect(sceneSrc).toContain('private readCtxFontSafe(');
    expect(sceneSrc).toContain('private requestStageRedraw(');
    expect(sceneSrc).toContain('Phaser.Scale?.Events?.RESIZE');
    expect(sceneSrc).toContain('private drainPendingFloorPrewarm(');
    expect(sceneSrc).toContain('nc-relic-panel--empty');
  });
});
