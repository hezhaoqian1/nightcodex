import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const recordedStatusAuraCalls: Array<{
  readonly layer: string | undefined;
  readonly shield: number;
  readonly weakness: number;
  readonly statusesCount: number;
}> = [];

const recordedResidueDraws: Array<{
  readonly element: string | null | undefined;
  readonly ageMs: number;
}> = [];

const recordedAoeSweepDraws: Array<{
  readonly element: string | null | undefined;
  readonly spanX: number | undefined;
  readonly spanY: number | undefined;
}> = [];

const recordedProjectileDraws: Array<{
  readonly element: string | null | undefined;
  readonly arcCurvature: number | undefined;
  readonly ageMs: number;
}> = [];

let recordedUltimateSealRingCalls = 0;
let recordedDungeonViewportCalls = 0;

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
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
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

vi.mock('../src/render/statusAura', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/statusAura')>();
  return {
    ...actual,
    drawUnitStatusAuras: vi.fn(
      (ctx: CanvasRenderingContext2D, input: Parameters<typeof actual.drawUnitStatusAuras>[1]) => {
        recordedStatusAuraCalls.push({
          layer: input.layer,
          shield: input.shield,
          weakness: input.weakness,
          statusesCount: input.statuses?.length ?? 0,
        });
        actual.drawUnitStatusAuras(ctx, input);
      },
    ),
  };
});

vi.mock('../src/render/vfxElements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/vfxElements')>();
  return {
    ...actual,
    drawElementResidue: vi.fn(
      (
        ctx: CanvasRenderingContext2D,
        effect: Parameters<typeof actual.drawElementResidue>[1],
        opts: Parameters<typeof actual.drawElementResidue>[2],
      ) => {
        if (effect.ageMs >= 55) {
          recordedResidueDraws.push({ element: effect.element, ageMs: effect.ageMs });
        }
        actual.drawElementResidue(ctx, effect, opts);
      },
    ),
    drawAoeSweepEffect: vi.fn(
      (
        ctx: CanvasRenderingContext2D,
        effect: Parameters<typeof actual.drawAoeSweepEffect>[1],
        opts: Parameters<typeof actual.drawAoeSweepEffect>[2],
      ) => {
        recordedAoeSweepDraws.push({
          element: effect.element,
          spanX: effect.spanX,
          spanY: effect.spanY,
        });
        actual.drawAoeSweepEffect(ctx, effect, opts);
      },
    ),
    drawElementProjectile: vi.fn(
      (
        ctx: CanvasRenderingContext2D,
        effect: Parameters<typeof actual.drawElementProjectile>[1],
        opts: Parameters<typeof actual.drawElementProjectile>[2],
      ) => {
        recordedProjectileDraws.push({
          element: effect.element,
          arcCurvature: effect.arcCurvature,
          ageMs: effect.ageMs,
        });
        actual.drawElementProjectile(ctx, effect, opts);
      },
    ),
    drawUltimateSealRing: vi.fn(
      (
        ctx: CanvasRenderingContext2D,
        effect: Parameters<typeof actual.drawUltimateSealRing>[1],
        t: number,
        e: number,
        alpha: number,
        opts: Parameters<typeof actual.drawUltimateSealRing>[5],
      ) => {
        recordedUltimateSealRingCalls += 1;
        actual.drawUltimateSealRing(ctx, effect, t, e, alpha, opts);
      },
    ),
  };
});

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    drawDungeonViewport: vi.fn(
      (...args: Parameters<typeof actual.drawDungeonViewport>) => {
        recordedDungeonViewportCalls += 1;
        return actual.drawDungeonViewport(...args);
      },
    ),
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type EliteTrialNode,
  type Input,
  type RunState,
} from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Instrumentation Harness
// =============================================================================

interface TextDrawRecord {
  readonly op: 'fillText' | 'strokeText';
  readonly font: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly textDraws: TextDrawRecord[];
  readonly nonFinite: string[];
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const textDraws: TextDrawRecord[] = [];
  const nonFinite: string[] = [];
  let saveDepth = 0;
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${op}:${String(n)}`);
      }
    }
  };

  const noop = (): void => {};

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    fillStyle: '#111622',
    strokeStyle: '#111622',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      saveDepth += 1;
      fontStack.push(currentFont);
    },
    restore() {
      saveDepth -= 1;
      const prevFont = fontStack.pop();
      if (prevFont !== undefined) {
        currentFont = prevFont;
      }
    },
    setTransform: noop,
    resetTransform: noop,
    translate(x: number, y: number) {
      checkNums('translate', [x, y]);
    },
    scale(x: number, y: number) {
      checkNums('scale', [x, y]);
    },
    rotate(a: number) {
      checkNums('rotate', [a]);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkNums('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkNums('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkNums('strokeRect', [x, y, w, h]);
    },
    beginPath: noop,
    closePath: noop,
    moveTo(x: number, y: number) {
      checkNums('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkNums('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkNums('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkNums('arc', [x, y, r, s, e]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkNums('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkNums('rect', [x, y, w, h]);
    },
    roundRect(x: number, y: number, w: number, h: number) {
      checkNums('roundRect', [x, y, w, h]);
    },
    fill: noop,
    stroke: noop,
    clip: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    fillText(text: string, x: number, y: number) {
      checkNums('fillText', [x, y]);
      textDraws.push({ op: 'fillText', font: currentFont, text, x, y });
    },
    strokeText(text: string, x: number, y: number) {
      checkNums('strokeText', [x, y]);
      textDraws.push({ op: 'strokeText', font: currentFont, text, x, y });
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.5 } as TextMetrics;
    },
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    textDraws,
    nonFinite,
    getSaveDepth: () => saveDepth,
  };
}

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

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public ctxHandle: RecordingCtxHandle | null = null;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
    },
    toggle: (token: string, force?: boolean) => {
      if (force === true) {
        this.classes.add(token);
        return true;
      }
      if (force === false) {
        this.classes.delete(token);
        return false;
      }
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    },
    contains: (token: string) => this.classes.has(token),
  };

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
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
  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public querySelector(_sel: string): FakeElement | null {
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.ctxHandle === null) {
      this.ctxHandle = createRecordingCtx();
    }
    return this.ctxHandle.ctx;
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

interface InstalledTestDom {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

function installTestDom(search = '?new=1&seed=80801'): InstalledTestDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const host = new FakeElement('div');
  const fakeDocument = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  return {
    host,
    createdCanvases,
    dispatchWindowResize: () => {
      for (const fn of Array.from(windowListeners.get('resize') ?? [])) {
        fn();
      }
    },
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  uiContainer: FakeElement | null;
  hud: {
    update(vm: UiViewModel, opts?: unknown): void;
    setBattleHudAlpha?(alpha: number): void;
  } | null;
  readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null };
  readonly vfx: BattleVfxDirector;
  readonly battleEntrance: {
    isActive(): boolean;
    getSnapshot(): {
      readonly active: boolean;
      readonly phase: 'idle' | 'alert' | 'wipe' | 'arrive';
      readonly renderScene: 'explore' | 'battle';
      readonly elapsedMs: number;
      readonly enemyWorldPos: { readonly x: number; readonly y: number };
    };
  };
  pendingBattleStartFeedback: {
    readonly state: RunState;
    readonly vm: UiViewModel;
    readonly prevBattleView: BattleView | null;
  } | null;
  lastSyncedHudVm: UiViewModel | null;
  hasCachedBattleSynergyHudRect: boolean;
  battleSynergyHudBoundsDirty: boolean;
  pendingBattleBackdropPrebake: boolean;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  stageCtx: CanvasRenderingContext2D | null;
  fontAtlasPrewarmed: boolean;
  prewarmedFloorTag: string;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
  bakeBattleBackdropCanvas(width: number, height: number): void;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  getBackdropDungeonKey(width: number, height: number): string;
  prewarmFloorAssets(): void;
  syncEliteTrialOverlay(): void;
  syncHudPresentation(): void;
  skipBattleEntrance(): void;
  resolveBattleRelicSynergyHudBounds(): { x: number; y: number; width: number; height: number } | null;
  refreshViewModel(): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  update(time: number, delta: number): void;
  dispatch(input: Input): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
}

function makeCleanUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u_clean',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 80,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    spd: 12,
    statuses: [],
    clanTelemetry: undefined,
    affixes: [],
    ...overrides,
  };
}

let activeDom: InstalledTestDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  recordedStatusAuraCalls.length = 0;
  recordedResidueDraws.length = 0;
  recordedAoeSweepDraws.length = 0;
  recordedProjectileDraws.length = 0;
  recordedUltimateSealRingCalls = 0;
  recordedDungeonViewportCalls = 0;
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [R39-3][P1] Zero per-frame synchronous DOM reflow in renderBattleStage()
// =============================================================================

describe('[R39-3][P1] ExploreScene cached battle relic synergy HUD bounds (zero 60Hz DOM reflow)', () => {
  it('queries DOM at most once across 10 steady renderBattleStage frames and invalidates cleanly on syncEliteTrialOverlay, triggerFeedbackForStep, resize, and lifecycle resets', () => {
    activeDom = installTestDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;

      let querySelectorCalls = 0;
      let hudRectCalls = 0;
      let canvasRectCalls = 0;
      let currentHudRect = makeDomRect(920, 64, 320, 140);
      let hudActiveAttr = 'active';

      const fakeHudEl = new FakeElement('div');
      fakeHudEl.setAttribute('data-relic-synergy-hud', hudActiveAttr);
      fakeHudEl.getAttribute = (k: string) =>
        k === 'data-relic-synergy-hud' ? hudActiveAttr : null;
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return currentHudRect;
      };

      const fakePanelEl = new FakeElement('section');
      fakePanelEl.hidden = true;
      fakePanelEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return makeDomRect(0, 0, 0, 0);
      };

      const instrumentedContainer = new FakeElement('div');
      instrumentedContainer.querySelector = (sel: string) => {
        querySelectorCalls += 1;
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      };

      access.uiContainer = instrumentedContainer;
      access.game.canvas = {
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return makeDomRect(0, 0, 1280, 720);
        },
      };

      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');
      const rec = createRecordingCtx();

      // Mark dirty via syncEliteTrialOverlay then render 10 consecutive battle frames
      access.syncEliteTrialOverlay();
      querySelectorCalls = 0;
      hudRectCalls = 0;
      canvasRectCalls = 0;
      setBoundsSpy.mockClear();

      // Frame 1 (dirty): resolves once
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(hudRectCalls).toBe(1);
      expect(canvasRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 920,
        y: 64,
        width: 320,
        height: 140,
      });

      // Frames 2..10 (steady 60Hz): ZERO querySelector, ZERO getBoundingClientRect
      querySelectorCalls = 0;
      hudRectCalls = 0;
      canvasRectCalls = 0;
      for (let frame = 0; frame < 9; frame += 1) {
        access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(canvasRectCalls).toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 920,
        y: 64,
        width: 320,
        height: 140,
      });

      // Invalidation 1: syncEliteTrialOverlay() marks dirty -> next frame refreshes once, subsequent frame = 0 reads
      currentHudRect = makeDomRect(900, 72, 340, 150);
      access.syncEliteTrialOverlay();
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(hudRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 900,
        y: 72,
        width: 340,
        height: 150,
      });
      querySelectorCalls = 0;
      hudRectCalls = 0;
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);

      // Invalidation 2: window resize marks dirty -> next frame refreshes once, subsequent frame = 0 reads
      currentHudRect = makeDomRect(880, 80, 350, 160);
      activeDom.dispatchWindowResize();
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(hudRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 880,
        y: 80,
        width: 350,
        height: 160,
      });
      querySelectorCalls = 0;
      hudRectCalls = 0;
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);

      // Invalidation 3: triggerFeedbackForStep() resolves fresh rect immediately -> next renderBattleStage sees it with 0 extra reads
      currentHudRect = makeDomRect(860, 88, 360, 168);
      const runState =
        access.runState ??
        createRun(80801, {
          starterParty: [{ speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
        });
      access.triggerFeedbackForStep(
        { ...runState, phase: 'battle', lastEvents: [] },
        { ...access.currentVm, phase: 'battle', battle: previewBattle },
        previewBattle,
      );
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 860,
        y: 88,
        width: 360,
        height: 168,
      });
      querySelectorCalls = 0;
      hudRectCalls = 0;
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 860,
        y: 88,
        width: 360,
        height: 168,
      });

      // Negative cache check: when HUD becomes inactive (null), 10 steady frames only query on frame 1
      hudActiveAttr = 'empty';
      access.syncEliteTrialOverlay();
      querySelectorCalls = 0;
      hudRectCalls = 0;
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(null);
      expect(querySelectorCalls).toBeGreaterThanOrEqual(1);
      querySelectorCalls = 0;
      hudRectCalls = 0;
      for (let frame = 0; frame < 9; frame += 1) {
        access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);

      // Lifecycle reset check: openBaseCampFromSettlement / launchHubRun / teardownResources
      hudActiveAttr = 'active';
      currentHudRect = makeDomRect(912, 68, 300, 130);
      access.openBaseCampFromSettlement();
      querySelectorCalls = 0;
      access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 912,
        y: 68,
        width: 300,
        height: 130,
      });

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }

    // Static check: renderBattleStage uses getCachedBattleRelicSynergyHudBounds and zero inline braces in new method signatures
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(sceneSrc).toContain('this.getCachedBattleRelicSynergyHudBounds()');
    expect(sceneSrc).toContain('private getCachedBattleRelicSynergyHudBounds(): StageHudRect | null');
    expect(sceneSrc).not.toMatch(/getCachedBattleRelicSynergyHudBounds\([^)]*\{/);
  });

  it('refreshes battle HUD DOM before flushPendingBattleStartFeedback and invalidates synergy HUD cache on battle entrance wipe midpoint and skipBattleEntrance', () => {
    activeDom = installTestDom('?new=1&seed=80806');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      expect(access.hud).not.toBeNull();
      expect(access.runState).not.toBeNull();

      // Prepare an explore state directly adjacent to an unresolved encounter on a walkable tile
      const baseState = access.runState!;
      const targetEnc = baseState.dungeon.encounters.find((e) => !e.resolved);
      expect(targetEnc).toBeDefined();
      const dirs: ReadonlyArray<{
        readonly dir: 'up' | 'down' | 'left' | 'right';
        readonly dx: number;
        readonly dy: number;
      }> = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let triggerDir: 'up' | 'down' | 'left' | 'right' = 'right';
      let playerPos = { x: targetEnc!.pos.x - 1, y: targetEnc!.pos.y };
      for (const candidate of dirs) {
        const px = targetEnc!.pos.x + candidate.dx;
        const py = targetEnc!.pos.y + candidate.dy;
        if (
          px >= 0 &&
          py >= 0 &&
          px < baseState.dungeon.width &&
          py < baseState.dungeon.height &&
          baseState.dungeon.tiles[py * baseState.dungeon.width + px] === 'floor'
        ) {
          triggerDir = candidate.dir;
          playerPos = { x: px, y: py };
          break;
        }
      }
      const preState: RunState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          playerPos,
        },
      };

      let querySelectorCalls = 0;
      let hudRectCalls = 0;
      let hudActiveAttr: 'active' | 'empty' = 'empty';
      let currentHudRect = makeDomRect(0, 0, 0, 0);
      let activeBattleHudRect = makeDomRect(910, 62, 332, 144);
      const callOrder: string[] = [];

      const fakeHudEl = new FakeElement('div');
      fakeHudEl.getAttribute = (k: string) =>
        k === 'data-relic-synergy-hud' ? hudActiveAttr : null;
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return currentHudRect;
      };

      const fakePanelEl = new FakeElement('section');
      fakePanelEl.hidden = true;
      fakePanelEl.getBoundingClientRect = () => makeDomRect(0, 0, 0, 0);

      const instrumentedContainer = new FakeElement('div');
      instrumentedContainer.querySelector = (sel: string) => {
        querySelectorCalls += 1;
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      };

      access.uiContainer = instrumentedContainer;
      access.game.canvas = {
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      const origHudUpdate = access.hud!.update.bind(access.hud);
      vi.spyOn(access.hud!, 'update').mockImplementation((vm: UiViewModel, opts?: unknown) => {
        if (vm.phase === 'battle') {
          hudActiveAttr = 'active';
          currentHudRect = activeBattleHudRect;
          callOrder.push('hud.update:battle');
        } else {
          hudActiveAttr = 'empty';
          currentHudRect = makeDomRect(0, 0, 0, 0);
          callOrder.push('hud.update:explore');
        }
        origHudUpdate(vm, opts);
      });

      const origResolveBounds = access.resolveBattleRelicSynergyHudBounds.bind(access);
      vi.spyOn(access, 'resolveBattleRelicSynergyHudBounds').mockImplementation(() => {
        callOrder.push('resolveBounds');
        return origResolveBounds();
      });

      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');
      const rec = createRecordingCtx();

      // -----------------------------------------------------------------------
      // Path A: Battle entrance wipe midpoint (update() explore -> battle,
      // pendingBattleStartFeedback === null) invalidates synergy HUD cache via
      // syncHudPresentation() so steady battle frames never reuse stale explore rect
      // -----------------------------------------------------------------------
      access.runState = preState;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir: triggerDir });

      expect(access.currentVm.phase).toBe('battle');
      expect(access.currentVm.battle).not.toBeNull();
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
      // dispatch() -> triggerFeedbackForStep() ran while renderScene === 'explore',
      // caching explore-phase null and clearing battleSynergyHudBoundsDirty
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);

      access.pendingBattleStartFeedback = null;
      let clockMs = 1000;
      let guard = 0;
      while (access.battleEntrance.getSnapshot().renderScene === 'explore' && guard < 40) {
        clockMs += 20;
        access.update(clockMs, 20);
        guard += 1;
      }
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('battle');
      expect(access.battleEntrance.getSnapshot().phase).toBe('wipe');
      expect(access.battleSynergyHudBoundsDirty).toBe(true);

      querySelectorCalls = 0;
      hudRectCalls = 0;
      setBoundsSpy.mockClear();
      access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(hudRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 910,
        y: 62,
        width: 332,
        height: 144,
      });

      // Subsequent steady battle frames make ZERO DOM reads while preserving fresh battle rect
      querySelectorCalls = 0;
      hudRectCalls = 0;
      for (let f = 0; f < 5; f += 1) {
        access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 910,
        y: 62,
        width: 332,
        height: 144,
      });

      // -----------------------------------------------------------------------
      // Path B: update() crossing wipe -> arrive on the exact frame where both
      // needsFullHudSync AND flushPendingBattleStartFeedback fire must run
      // syncHudPresentation() BEFORE flushPendingBattleStartFeedback()
      // -----------------------------------------------------------------------
      guard = 0;
      while (access.battleEntrance.getSnapshot().elapsedMs < 540 && guard < 40) {
        clockMs += 20;
        access.update(clockMs, 20);
        guard += 1;
      }
      expect(access.battleEntrance.getSnapshot().phase).toBe('wipe');
      expect(access.battleEntrance.getSnapshot().elapsedMs).toBe(540);

      activeBattleHudRect = makeDomRect(896, 66, 344, 152);
      access.pendingBattleStartFeedback = {
        state: access.runState!,
        vm: access.currentVm,
        prevBattleView: null,
      };
      access.lastSyncedHudVm = null;
      callOrder.length = 0;
      setBoundsSpy.mockClear();

      clockMs += 20;
      access.update(clockMs, 20);
      expect(access.battleEntrance.getSnapshot().phase).toBe('arrive');
      const arriveHudIdx = callOrder.indexOf('hud.update:battle');
      const arriveResolveIdx = callOrder.indexOf('resolveBounds');
      expect(arriveHudIdx).toBeGreaterThanOrEqual(0);
      expect(arriveResolveIdx).toBeGreaterThan(arriveHudIdx);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 896,
        y: 66,
        width: 344,
        height: 152,
      });

      querySelectorCalls = 0;
      hudRectCalls = 0;
      for (let f = 0; f < 3; f += 1) {
        access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 896,
        y: 66,
        width: 344,
        height: 152,
      });

      // Finish entrance cleanly before testing skipBattleEntrance() paths
      guard = 0;
      while (access.battleEntrance.isActive() && guard < 80) {
        clockMs += 20;
        access.update(clockMs, 20);
        guard += 1;
      }
      expect(access.battleEntrance.isActive()).toBe(false);

      // -----------------------------------------------------------------------
      // Path C: skipBattleEntrance() WITH pendingBattleStartFeedback !== null
      // syncs battle HUD DOM BEFORE flushPendingBattleStartFeedback() measures bounds
      // -----------------------------------------------------------------------
      access.runState = preState;
      access.refreshViewModel();
      activeBattleHudRect = makeDomRect(904, 70, 336, 148);
      access.dispatch({ type: 'move', dir: triggerDir });

      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);

      access.pendingBattleStartFeedback = {
        state: access.runState!,
        vm: access.currentVm,
        prevBattleView: null,
      };
      callOrder.length = 0;
      setBoundsSpy.mockClear();

      access.skipBattleEntrance();
      expect(access.battleEntrance.isActive()).toBe(false);
      const skipHudIdx = callOrder.indexOf('hud.update:battle');
      const skipResolveIdx = callOrder.indexOf('resolveBounds');
      expect(skipHudIdx).toBeGreaterThanOrEqual(0);
      expect(skipResolveIdx).toBeGreaterThan(skipHudIdx);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 904,
        y: 70,
        width: 336,
        height: 148,
      });

      querySelectorCalls = 0;
      hudRectCalls = 0;
      for (let f = 0; f < 3; f += 1) {
        access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 904,
        y: 70,
        width: 336,
        height: 148,
      });

      // -----------------------------------------------------------------------
      // Path D: skipBattleEntrance() WITHOUT pendingBattleStartFeedback (null)
      // marks battleSynergyHudBoundsDirty = true via syncHudPresentation()
      // -----------------------------------------------------------------------
      access.runState = preState;
      access.refreshViewModel();
      activeBattleHudRect = makeDomRect(888, 74, 348, 156);
      access.dispatch({ type: 'move', dir: triggerDir });

      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);

      access.pendingBattleStartFeedback = null;
      access.skipBattleEntrance();
      expect(access.battleEntrance.isActive()).toBe(false);
      expect(access.battleSynergyHudBoundsDirty).toBe(true);

      querySelectorCalls = 0;
      hudRectCalls = 0;
      setBoundsSpy.mockClear();
      access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(querySelectorCalls).toBe(1);
      expect(hudRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 888,
        y: 74,
        width: 348,
        height: 156,
      });

      querySelectorCalls = 0;
      hudRectCalls = 0;
      for (let f = 0; f < 3; f += 1) {
        access.renderBattleStage(rec.ctx, access.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(querySelectorCalls).toBe(0);
      expect(hudRectCalls).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R39-6a][P2] Sparse-array null guard on prevDungeon.eliteTrials?.find(...)
// =============================================================================

describe('[R39-6a][P2] ExploreScene sparse prevDungeon.eliteTrials null guard on choose_elite_trial', () => {
  it('handles sparse [null, undefined, trial] in prevDungeon.eliteTrials without throwing and resolves matched trial coordinates', () => {
    activeDom = installTestDom('?new=1&seed=80802&eliteTrial=1');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      const baseRun = createRun(80802, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        eliteTrialMode: true,
      });

      const validTrial: EliteTrialNode = {
        id: 'trial_sparse_target',
        kind: 'iron_gauntlet',
        pos: { x: 6, y: 4 },
        rewardKind: 'rare_relic',
        resolved: false,
      };

      const sparseTrials = [
        null,
        undefined,
        validTrial,
      ] as unknown as readonly EliteTrialNode[];

      const prevState: RunState = {
        ...baseRun,
        phase: 'explore',
        eliteTrialMode: true,
        pendingEliteTrialId: validTrial.id,
        dungeon: {
          ...baseRun.dungeon,
          eliteTrials: sparseTrials,
        },
      };

      const foeTemplate = baseRun.party.members[0]!;
      const nextState: RunState = {
        ...prevState,
        tick: prevState.tick + 1,
        phase: 'battle',
        pendingEliteTrialId: undefined,
        battle: {
          encounterId: 'enc_trial_1',
          eliteTrialId: validTrial.id,
          isBoss: false,
          turn: 1,
          round: 1,
          enemies: [
            {
              ...foeTemplate,
              uid: 'foe_trial_0',
              row: 'front',
            },
          ],
          turnOrder: [foeTemplate.uid, 'foe_trial_0'],
          actedUids: [],
          log: [],
        } as unknown as NonNullable<RunState['battle']>,
        lastEvents: [],
      };

      expect(() => {
        access.updatePresentationState(
          { type: 'choose_elite_trial', choice: 'accept' },
          prevState,
          nextState,
          null,
        );
      }).not.toThrow();

      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().enemyWorldPos).toEqual(validTrial.pos);

      // Also verify sparse array with zero matches does not throw
      const noMatchPrevState: RunState = {
        ...prevState,
        dungeon: {
          ...baseRun.dungeon,
          eliteTrials: [null, undefined] as unknown as readonly EliteTrialNode[],
        },
      };
      expect(() => {
        access.updatePresentationState(
          { type: 'choose_elite_trial', choice: 'accept' },
          noMatchPrevState,
          nextState,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Cold Battle-1 Warmup Closure & Battle-Start Backdrop Pre-Bake
// =============================================================================

describe('R8 Cold Battle-1 Warmup Closure (VFX hitstop/R6/R7, full CJK glyph atlas, battle backdrop pre-bake)', () => {
  it('advances warmVfx past 95ms hitstop so all 5 element residues, aoe_sweep, curved metal ricochet, shield_absorb, shield_pierce, ultimate seal ring, and full CJK glyph set all draw cleanly', () => {
    activeDom = installTestDom('?new=1&seed=80803');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });

    const recordedTriggerContexts: Array<{
      readonly event: BattleEventView;
      readonly ctx: VfxTriggerContext | undefined;
    }> = [];
    const recordedUpdateDts: number[] = [];
    const drawnEffectKinds = new Set<string>();

    const origTrigger = BattleVfxDirector.prototype.trigger;
    vi.spyOn(BattleVfxDirector.prototype, 'trigger').mockImplementation(function (
      this: BattleVfxDirector,
      event: BattleEventView,
      ctx?: VfxTriggerContext,
    ) {
      recordedTriggerContexts.push({ event, ctx });
      return origTrigger.call(this, event, ctx);
    });

    const origUpdate = BattleVfxDirector.prototype.update;
    vi.spyOn(BattleVfxDirector.prototype, 'update').mockImplementation(function (
      this: BattleVfxDirector,
      dtSec: number,
    ) {
      recordedUpdateDts.push(dtSec);
      return origUpdate.call(this, dtSec);
    });

    const origDraw = BattleVfxDirector.prototype.draw;
    vi.spyOn(BattleVfxDirector.prototype, 'draw').mockImplementation(function (
      this: BattleVfxDirector,
      ctx: CanvasRenderingContext2D,
      width: number,
      height: number,
      pass?: 'all' | 'world' | 'overlay',
    ) {
      if (pass === 'world' || pass === 'all' || pass === undefined) {
        const effects = (
          this as unknown as {
            readonly stageEffects?: ReadonlyArray<{ readonly kind: string; readonly ageMs: number }>;
          }
        ).stageEffects;
        if (Array.isArray(effects)) {
          for (const fx of effects) {
            if (fx.ageMs >= 0) {
              drawnEffectKinds.add(fx.kind);
            }
          }
        }
      }
      return origDraw.call(this, ctx, width, height, pass);
    });

    scene.create();

    try {
      // (a) Hitstop freeze cleared: warmVfx advanced > 95ms (0.11 + 0.06 = 170ms)
      const totalWarmUpdateMs = recordedUpdateDts.reduce((acc, dt) => acc + dt * 1000, 0);
      expect(totalWarmUpdateMs).toBeGreaterThanOrEqual(170);

      // All 5 elemental residues actually reached ageMs >= 55 and rendered!
      const residueElements = new Set(recordedResidueDraws.map((r) => r.element));
      expect(residueElements).toEqual(new Set(['metal', 'wood', 'water', 'fire', 'earth']));
      expect(drawnEffectKinds.has('element_residue')).toBe(true);

      // (b) R6 & R7 VFX paths warmed cleanly
      expect(
        recordedTriggerContexts.some(
          (t) => (t.ctx?.aoeTargetCount ?? 0) >= 2 && t.ctx?.aoeSpanPos !== undefined,
        ),
        'warmVfx must trigger R6 aoe_sweep with aoeTargetCount >= 2 and aoeSpanPos',
      ).toBe(true);
      expect(recordedAoeSweepDraws.length).toBeGreaterThanOrEqual(1);
      expect(drawnEffectKinds.has('aoe_sweep')).toBe(true);

      expect(
        recordedTriggerContexts.some(
          (t) =>
            t.ctx?.element === 'metal' &&
            t.ctx?.multiHitIndex === 1 &&
            (t.ctx?.multiHitTotal ?? 0) >= 2,
        ),
        'warmVfx must trigger R6 curved metal ricochet (multiHitIndex: 1, multiHitTotal: 2)',
      ).toBe(true);
      expect(
        recordedProjectileDraws.some(
          (p) =>
            p.element === 'metal' &&
            p.arcCurvature !== undefined &&
            Math.abs(p.arcCurvature) > 0.5 &&
            p.ageMs > 0,
        ),
        'warmVfx must actually draw curved metal ricochet projectile with non-zero arcCurvature',
      ).toBe(true);

      expect(
        recordedTriggerContexts.some((t) => (t.ctx?.shieldAbsorbed ?? 0) >= 6),
        'warmVfx must trigger R7 shieldAbsorbed >= 6',
      ).toBe(true);
      expect(drawnEffectKinds.has('shield_absorb')).toBe(true);

      expect(
        recordedTriggerContexts.some((t) => t.ctx?.piercesShield === true),
        'warmVfx must trigger R7 piercesShield: true',
      ).toBe(true);
      expect(drawnEffectKinds.has('shield_pierce')).toBe(true);

      expect(
        recordedTriggerContexts.some((t) => t.ctx?.skillTier === 'ultimate'),
        'warmVfx must trigger skillTier: ultimate',
      ).toBe(true);
      expect(recordedUltimateSealRingCalls).toBeGreaterThanOrEqual(1);

      // (c) Boot-frame glyph budget guard + callout/HUD font atlas warmup
      const warmCanvas = activeDom.createdCanvases.find((c) => c.width === 640 && c.height === 360);
      expect(warmCanvas, 'prewarmFloorAssets must create 640x360 warmup canvas').toBeDefined();
      expect(warmCanvas!.ctxHandle).not.toBeNull();
      const textDraws = warmCanvas!.ctxHandle!.textDraws;
      expect(warmCanvas!.ctxHandle!.nonFinite).toEqual([]);
      expect(warmCanvas!.ctxHandle!.getSaveDepth()).toBe(0);

      // Collect all fonts used in strokeText & fillText and ensure >=12px and inside 1280x720 clip everywhere
      const fillByFont = new Map<string, string>();
      const atlasStrokeByFont = new Map<string, string>();
      const atlasFillByFont = new Map<string, string>();
      let totalAtlasStrokeChars = 0;
      for (const td of textDraws) {
        const pxMatch = td.font.match(/(\d+(?:\.\d+)?)px/);
        if (pxMatch) {
          expect(Number(pxMatch[1])).toBeGreaterThanOrEqual(12);
        }
        const isAtlasDraw = td.x === 20;
        if (isAtlasDraw) {
          expect(td.x).toBeGreaterThanOrEqual(0);
          expect(td.x).toBeLessThanOrEqual(VIEWPORT.width);
          expect(td.y).toBeGreaterThanOrEqual(0);
          expect(td.y).toBeLessThanOrEqual(VIEWPORT.height);
        }
        if (td.op === 'strokeText') {
          if (isAtlasDraw) {
            totalAtlasStrokeChars += td.text.length;
            atlasStrokeByFont.set(td.font, (atlasStrokeByFont.get(td.font) ?? '') + td.text);
          }
        } else {
          fillByFont.set(td.font, (fillByFont.get(td.font) ?? '') + td.text);
          if (isAtlasDraw) {
            atlasFillByFont.set(td.font, (atlasFillByFont.get(td.font) ?? '') + td.text);
          }
        }
      }

      // Boot-frame glyph budget guard: total font-atlas strokeText characters <= 160 (was 1001 across 11x91 blanket loop)
      expect(totalAtlasStrokeChars).toBeGreaterThan(0);
      expect(
        totalAtlasStrokeChars,
        `Boot-frame font-atlas strokeText budget exceeded: ${totalAtlasStrokeChars} > 160`,
      ).toBeLessThanOrEqual(160);

      // Callout fonts (4 total) MUST warm BOTH strokeText and fillText on their required battle callout subsets
      const calloutNumPrefixes = [
        '700 20px "JetBrains Mono"',
        '700 26px "JetBrains Mono"',
        '700 30px "JetBrains Mono"',
      ];
      const requiredCalloutNumGlyphs = Array.from(
        '0123456789+-克▲阻▼暴击破盾闪避回声护盾换阵结契入谱',
      );
      for (const prefix of calloutNumPrefixes) {
        const matchedStrokeFont = Array.from(atlasStrokeByFont.keys()).find((f) =>
          f.startsWith(prefix),
        );
        const matchedFillFont = Array.from(atlasFillByFont.keys()).find((f) =>
          f.startsWith(prefix),
        );
        expect(matchedStrokeFont, `Missing strokeText warmup font starting with ${prefix}`).toBeDefined();
        expect(matchedFillFont, `Missing fillText warmup font starting with ${prefix}`).toBeDefined();

        const strokedChars = atlasStrokeByFont.get(matchedStrokeFont!)!;
        const filledChars = atlasFillByFont.get(matchedFillFont!)!;
        for (const ch of requiredCalloutNumGlyphs) {
          expect(
            strokedChars.includes(ch),
            `Glyph "${ch}" missing from strokeText warmup for ${prefix}`,
          ).toBe(true);
          expect(
            filledChars.includes(ch),
            `Glyph "${ch}" missing from fillText warmup for ${prefix}`,
          ).toBe(true);
        }
      }

      const serif14Prefix = '700 14px "Noto Serif SC"';
      const requiredSerif14Glyphs = Array.from('蚀印鸣烬余响易伤封能虚弱破盾克▲阻▼+-');
      const serif14StrokeFont = Array.from(atlasStrokeByFont.keys()).find((f) =>
        f.startsWith(serif14Prefix),
      );
      const serif14FillFont = Array.from(atlasFillByFont.keys()).find((f) =>
        f.startsWith(serif14Prefix),
      );
      expect(serif14StrokeFont, `Missing strokeText warmup font starting with ${serif14Prefix}`).toBeDefined();
      expect(serif14FillFont, `Missing fillText warmup font starting with ${serif14Prefix}`).toBeDefined();
      for (const ch of requiredSerif14Glyphs) {
        expect(
          atlasStrokeByFont.get(serif14StrokeFont!)!.includes(ch),
          `Glyph "${ch}" missing from strokeText warmup for ${serif14Prefix}`,
        ).toBe(true);
        expect(
          atlasFillByFont.get(serif14FillFont!)!.includes(ch),
          `Glyph "${ch}" missing from fillText warmup for ${serif14Prefix}`,
        ).toBe(true);
      }

      // HUD / plate / mono / banner fonts warm fillText ONLY (0 strokeText calls in font atlas warmup)
      const fillOnlyPrefixes = [
        '600 12px "JetBrains Mono"',
        '700 18px "JetBrains Mono"',
        '700 12px "Noto Sans SC"',
        '600 13px "Noto Sans SC"',
        '700 14px "Noto Sans SC"',
        '700 16px "Noto Sans SC"',
        '700 22px "Noto Serif SC"',
      ];
      for (const prefix of fillOnlyPrefixes) {
        const matchedFillFont = Array.from(atlasFillByFont.keys()).find((f) =>
          f.startsWith(prefix),
        );
        expect(matchedFillFont, `Missing fillText warmup font starting with ${prefix}`).toBeDefined();
        const matchedStrokeFont = Array.from(atlasStrokeByFont.keys()).find((f) =>
          f.startsWith(prefix),
        );
        expect(
          matchedStrokeFont,
          `HUD/plate/mono font ${prefix} must warm fillText ONLY with 0 strokeText calls`,
        ).toBeUndefined();
      }

      // Every required battle glyph across the union of fillText warmup is rasterized cleanly
      const allFilledUnion = Array.from(fillByFont.values()).join('');
      const requiredBattleGlyphs = Array.from(
        '追击镇守气血虚弱敌意预计攻击目标主选未知异兽金木水火土行领队敌遭按换切首发平势后第回合速护盾结契已退场破盾克制0123456789%克▲阻▼暴击闪避蚀印鸣烬余响易伤封能越排满伤◎▶›×↓·回声换阵入谱+-/[]JKP',
      );
      for (const ch of requiredBattleGlyphs) {
        expect(
          allFilledUnion.includes(ch),
          `Glyph "${ch}" missing from fillText warmup union`,
        ).toBe(true);
      }
    } finally {
      scene.dispose();
    }
  });

  it('pre-bakes battleBackdropCanvas when battleEntrance starts so wipe-midpoint drawCachedBattleBackdrop hits cache with zero drawDungeonViewport work, and stays safe without stageCtx', () => {
    activeDom = installTestDom('?new=1&seed=80804');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.stageCtx).toBeNull(); // Headless test has no Phaser stageCtx

      // Place an unresolved encounter directly adjacent to the player on a walkable tile so a real dispatch triggers battleEntrance.start()
      const state = access.runState!;
      const enc = state.dungeon.encounters.find((e) => !e.resolved);
      expect(enc).toBeDefined();
      const targetEnc = enc!;
      const dirs: ReadonlyArray<{ readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }> = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let chosenDir: 'up' | 'down' | 'left' | 'right' = 'right';
      let playerPos = { x: targetEnc.pos.x - 1, y: targetEnc.pos.y };
      for (const candidate of dirs) {
        const px = targetEnc.pos.x + candidate.dx;
        const py = targetEnc.pos.y + candidate.dy;
        if (
          px >= 0 &&
          py >= 0 &&
          px < state.dungeon.width &&
          py < state.dungeon.height &&
          state.dungeon.tiles[py * state.dungeon.width + px] === 'floor'
        ) {
          chosenDir = candidate.dir;
          playerPos = { x: px, y: py };
          break;
        }
      }
      access.runState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos,
        },
      };
      access.refreshViewModel();
      // Force stale key before battle entrance
      access.battleBackdropKey = '';
      recordedDungeonViewportCalls = 0;

      // Trigger real explore -> battle transition via dispatch()
      access.dispatch({ type: 'move', dir: chosenDir });

      expect(access.currentVm.phase).toBe('battle');
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');

      // Backdrop MUST already be pre-baked BEFORE the wipe midpoint!
      const expectedKey = access.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height);
      expect(access.battleBackdropKey).toBe(expectedKey);
      expect(recordedDungeonViewportCalls).toBe(1);

      // Now simulate wipe-midpoint battle frame: drawCachedBattleBackdrop must be a pure cache hit (0 drawDungeonViewport calls)
      recordedDungeonViewportCalls = 0;
      const stageRec = createRecordingCtx();
      access.drawCachedBattleBackdrop(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(recordedDungeonViewportCalls).toBe(0);
      expect(stageRec.getSaveDepth()).toBe(0);

      // Guard safety when battleBackdropCanvas is null (reset back to explore and re-trigger)
      access.runState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos,
        },
      };
      access.refreshViewModel();
      access.battleBackdropCanvas = null;
      access.battleBackdropKey = '';
      expect(() => {
        access.dispatch({ type: 'move', dir: chosenDir });
      }).not.toThrow();
      expect(access.currentVm.phase).toBe('battle');
    } finally {
      scene.dispose();
    }
  });

  it('cancels pendingBattleBackdropPrebake before refreshViewModel in openBaseCampFromSettlement, and resets synergy HUD cache & prebake flag across openBaseCampFromSettlement, launchHubRun, and teardownResources', () => {
    activeDom = installTestDom('?new=1&seed=80807');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      expect(access.battleBackdropCanvas).not.toBeNull();

      const fakeHudEl = new FakeElement('div');
      fakeHudEl.getAttribute = (k: string) => (k === 'data-relic-synergy-hud' ? 'active' : null);
      fakeHudEl.getBoundingClientRect = () => makeDomRect(916, 64, 324, 142);

      const instrumentedContainer = new FakeElement('div');
      instrumentedContainer.querySelector = (sel: string) =>
        sel === '.nc-relic-synergy-hud' ? fakeHudEl : null;

      access.uiContainer = instrumentedContainer;
      access.game.canvas = {
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      const rec = createRecordingCtx();
      const bakeSpy = vi.spyOn(access, 'bakeBattleBackdropCanvas');

      const seedSynergyHudCache = (): void => {
        access.battleSynergyHudBoundsDirty = true;
        access.renderBattleStage(rec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false);
        expect(access.hasCachedBattleSynergyHudRect).toBe(true);
        expect(access.battleSynergyHudBoundsDirty).toBe(false);
      };

      // 1. openBaseCampFromSettlement(): MUST cancel pendingBattleBackdropPrebake BEFORE refreshViewModel()
      //    so zero spurious bakeBattleBackdropCanvas / drawDungeonViewport work occurs while opening Base Camp
      seedSynergyHudCache();
      access.pendingBattleBackdropPrebake = true;
      access.battleBackdropKey = '';
      recordedDungeonViewportCalls = 0;
      bakeSpy.mockClear();

      access.openBaseCampFromSettlement();

      expect(access.pendingBattleBackdropPrebake).toBe(false);
      expect(bakeSpy).toHaveBeenCalledTimes(0);
      expect(recordedDungeonViewportCalls).toBe(0);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);
      expect(access.battleSynergyHudBoundsDirty).toBe(true);

      // 2. launchHubRun(): resets both synergy HUD cache flags AND pendingBattleBackdropPrebake with zero spurious bake
      seedSynergyHudCache();
      access.pendingBattleBackdropPrebake = true;
      access.battleBackdropKey = '';
      recordedDungeonViewportCalls = 0;
      bakeSpy.mockClear();

      access.launchHubRun({ ensureMeta: false, seedOverride: 80809 });

      expect(access.pendingBattleBackdropPrebake).toBe(false);
      expect(bakeSpy).toHaveBeenCalledTimes(0);
      expect(recordedDungeonViewportCalls).toBe(0);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);
      expect(access.battleSynergyHudBoundsDirty).toBe(true);

      // 3. teardownResources(): resets both synergy HUD cache flags AND pendingBattleBackdropPrebake
      seedSynergyHudCache();
      access.pendingBattleBackdropPrebake = true;

      access.teardownResources(false);

      expect(access.pendingBattleBackdropPrebake).toBe(false);
      expect(access.hasCachedBattleSynergyHudRect).toBe(false);
      expect(access.battleSynergyHudBoundsDirty).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. hasVisibleStatusAura skip gate in renderBattleStage()
// =============================================================================

describe('R8 hasVisibleStatusAura skip gate in renderBattleStage()', () => {
  it('skips drawUnitStatusAuras for units with 0 statuses & 0 shield while drawing both underlay and overlay for units with shield or status', () => {
    activeDom = installTestDom('?new=1&seed=80805');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;

      const cleanAlly = makeCleanUnit({
        instanceId: 'ally_clean',
        side: 'ally',
        row: 'front',
        isActive: true,
        shield: 0,
        weakness: 0,
        statuses: [],
        clanTelemetry: undefined,
      });
      const shieldedAlly = makeCleanUnit({
        instanceId: 'ally_shielded',
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        side: 'ally',
        row: 'back',
        isActive: false,
        shield: 18,
        weakness: 0,
        statuses: [],
        clanTelemetry: undefined,
      });
      const cleanFoe = makeCleanUnit({
        instanceId: 'foe_clean',
        speciesId: 'ember_candle',
        clan: 'ember',
        element: 'fire',
        side: 'foe',
        row: 'front',
        isActive: true,
        shield: 0,
        weakness: 0,
        statuses: [],
        clanTelemetry: undefined,
      });
      const corrodedFoe = makeCleanUnit({
        instanceId: 'foe_corroded',
        speciesId: 'corrode_moss',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'back',
        isActive: false,
        shield: 0,
        weakness: 0,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
        clanTelemetry: undefined,
      });

      const battle: BattleView = {
        ...baseBattle,
        allies: [cleanAlly, shieldedAlly],
        foes: [cleanFoe, corrodedFoe],
      };

      const rec = createRecordingCtx();
      recordedStatusAuraCalls.length = 0;

      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      // Only the 2 units with visible auras (shieldedAlly + corrodedFoe) should draw (2 passes each = 4 total)
      // The 2 clean units (cleanAlly + cleanFoe) MUST skip both underlay and overlay!
      expect(recordedStatusAuraCalls).toHaveLength(4);
      expect(recordedStatusAuraCalls.filter((c) => c.layer === 'underlay')).toHaveLength(2);
      expect(recordedStatusAuraCalls.filter((c) => c.layer === 'overlay')).toHaveLength(2);
      expect(recordedStatusAuraCalls.filter((c) => c.shield === 18)).toHaveLength(2);
      expect(recordedStatusAuraCalls.filter((c) => c.statusesCount === 1)).toHaveLength(2);
      expect(
        recordedStatusAuraCalls.some(
          (c) => c.shield === 0 && c.weakness === 0 && c.statusesCount === 0,
        ),
      ).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});
