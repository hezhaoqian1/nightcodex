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
import type { CreatureRenderSpec } from '../src/render/creatures';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type Input, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, TurnOrderSlotView, UiViewModel, UnitView } from '../src/ui/viewModel';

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
  frameAccumSec: number;
  reducedMotion: boolean;
  uiContainer: FakeElement | null;
  game: { canvas: { getBoundingClientRect: () => DOMRect } | null; loop: { readonly running: boolean } };
  fontAtlasPrewarmed: boolean;
  prewarmedFloorTag: string;
  battleSynergyHudBoundsDirty: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  battleOutroRemainingSec: number;
  battleOutroView: BattleView | null;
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
  syncEliteTrialOverlay(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  redrawStage(): void;
  selectBattleTarget(index: number): void;
  skipBattleEntrance(): void;
  prewarmFloorAssets(incremental?: boolean): void;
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

      // (e) Single ctx.font getter read before assignment on cache miss + throwing getter degradation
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
      access.setCtxFont(countedCtx, fontA);
      access.setCtxFont(countedCtx, fontB);
      // Now fontA is cached in canonicalFontByRaw while live font is fontB (cache-miss path)
      getterReads = 0;
      setterWrites = 0;
      access.setCtxFont(countedCtx, fontA);
      expect(setterWrites).toBe(1);
      // Exactly 1 read before write + 1 read after write to canonicalize (never 2 reads before write!)
      expect(getterReads).toBe(2);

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
// 6. Hard Redlines Check on Modified Files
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
