import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Headless Phaser Mock so ExploreScene boots & tears down cleanly
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const mockControl = vi.hoisted(() => ({
  nextStageCtx: null as CanvasRenderingContext2D | null,
  reset() {
    this.nextStageCtx = null;
  },
}));

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, MockCanvasTexture>();
      private readonly eventMap = new Map<string, Set<() => void>>();

      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          if (mockControl.nextStageCtx === null) {
            return null;
          }
          const ctx = mockControl.nextStageCtx;
          const tex: MockCanvasTexture = {
            getContext: () => ctx,
            refresh: () => {},
          };
          this.textureMap.set(key, tex);
          return tex;
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {},
        }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: (event: string, fn: () => void) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          set.delete(fn);
          for (const handler of [...set]) {
            if ((handler as unknown as { __orig?: () => void }).__orig === fn) {
              set.delete(handler);
            }
          }
        },
        once: (event: string, fn: () => void) => {
          let set = this.eventMap.get(event);
          if (!set) {
            set = new Set();
            this.eventMap.set(event, set);
          }
          const wrapped = () => {
            set?.delete(wrapped);
            fn();
          };
          (wrapped as unknown as { __orig?: () => void }).__orig = fn;
          set.add(wrapped);
        },
        emit: (event: string) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          for (const handler of [...set]) {
            handler();
          }
        },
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

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { disposeBattleEntranceCaches } from '../src/render/battleEntrance';
import { disposeBattleStageAtmosphereCaches } from '../src/render/battleStageAtmosphere';
import { releaseBossStageContextCaches } from '../src/render/bossStage';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { PALETTE } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { BattleVfxDirector, releaseVfxContextCaches } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { BattleEventView, UiViewModel } from '../src/ui/viewModel';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

// =============================================================================
// Recording Canvas2D Mock (dynamic measureText width + rect capture)
// =============================================================================

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
}

interface DynamicWidthCanvasMock {
  readonly ctx: CanvasRenderingContext2D;
  widthToReturn: number;
  measureTextCalls: number;
  readonly fillRects: RecordedFillRect[];
  resetFrame(): void;
}

function createDynamicWidthCanvasMock(initialWidth: number): DynamicWidthCanvasMock {
  let currentFont = '600 14px monospace';
  let currentFillStyle: string = PALETTE.inkDeep;
  const fontStack: string[] = [];
  const fillStack: string[] = [];
  const noop = (): void => {};

  const mock: DynamicWidthCanvasMock = {
    ctx: null as unknown as CanvasRenderingContext2D,
    widthToReturn: initialWidth,
    measureTextCalls: 0,
    fillRects: [],
    resetFrame() {
      mock.fillRects.length = 0;
    },
  };

  const ctxObj = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(v: string) {
      currentFillStyle = String(v);
    },
    strokeStyle: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over' as GlobalCompositeOperation,
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    save() {
      fontStack.push(currentFont);
      fillStack.push(currentFillStyle);
    },
    restore() {
      const prevFont = fontStack.pop();
      if (prevFont !== undefined) currentFont = prevFont;
      const prevFill = fillStack.pop();
      if (prevFill !== undefined) currentFillStyle = prevFill;
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect(x: number, y: number, w: number, h: number) {
      mock.fillRects.push({ x, y, w, h, fillStyle: currentFillStyle });
    },
    strokeRect: noop,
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
    fill: noop,
    stroke: noop,
    clip: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    measureText(_text: string): TextMetrics {
      mock.measureTextCalls += 1;
      return { width: mock.widthToReturn } as TextMetrics;
    },
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  };

  Object.defineProperty(mock, 'ctx', {
    value: ctxObj as unknown as CanvasRenderingContext2D,
  });
  return mock;
}

// =============================================================================
// Minimal Headless DOM + Storage Environment for ExploreScene Teardown Tests
// =============================================================================

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    toJSON: () => ({ x, y, width, height }),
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
  public scrollLeft = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  private _className = '';
  private _textContent = '';
  private cachedCtx: CanvasRenderingContext2D | null = null;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(v: string) {
    this._className = v;
  }

  public get textContent(): string {
    return this._textContent;
  }

  public set textContent(v: string) {
    this._textContent = v;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.add(t);
      this._className = [...set].join(' ');
    },
    remove: (...tokens: string[]) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.delete(t);
      this._className = [...set].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      const shouldAdd = force ?? !set.has(token);
      if (shouldAdd) set.add(token);
      else set.delete(token);
      this._className = [...set].join(' ');
      return shouldAdd;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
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
    return makeDomRect(0, 0, this.width || 1280, this.height || 720);
  }

  public querySelector(_sel: string): FakeElement | null {
    return null;
  }

  public querySelectorAll(_sel: string): FakeElement[] {
    return [];
  }

  public focus(): void {}

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.cachedCtx === null) {
      this.cachedCtx = createDynamicWidthCanvasMock(48).ctx;
    }
    return this.cachedCtx;
  }
}

class MemoryStorage {
  public readonly store = new Map<string, string>();
  public readonly setItemCalls: Array<{ readonly key: string; readonly value: string }> = [];

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setItemCalls.push({ key, value });
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

interface TestEnv {
  readonly host: FakeElement;
  readonly storage: MemoryStorage;
  restore(): void;
}

let activeEnv: TestEnv | null = null;

function installEnv(search: string): TestEnv {
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }

  const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origHtmlelementDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');

  const storage = new MemoryStorage();
  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);

  const docObj = {
    body,
    hidden: false,
    visibilityState: 'visible',
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (host.id === id ? host : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const winObj = {
    location: { search },
    localStorage: storage,
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage,
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: docObj,
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: winObj,
  });

  const env: TestEnv = {
    host,
    storage,
    restore() {
      const restoreProp = (key: string, desc: PropertyDescriptor | undefined): void => {
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      };
      restoreProp('window', origWindowDesc);
      restoreProp('document', origDocDesc);
      restoreProp('localStorage', origLocalStorageDesc);
      restoreProp('HTMLElement', origHtmlelementDesc);
    },
  };

  activeEnv = env;
  return env;
}

interface ExploreSceneStateAccess {
  runState: unknown;
  metaProgress: unknown;
  vmSource: unknown;
  currentVm: unknown;
  stageDungeonView: unknown;
  cleanedUp: boolean;
  sceneCreated: boolean;
  audioDisposed: boolean;
  runSaveDirty: boolean;
  metaSaveDirty: boolean;
  audio: {
    isMuted(): boolean;
    getMasterVolume(): number;
  };
  handleSceneShutdown(): void;
  handleSceneDestroy(): void;
  teardownResources(disposeAudio: boolean): void;
  readSnapshot(): UiViewModel;
  refreshViewModel(): void;
  refreshAudioViewModel(): void;
  syncEliteTrialOverlay(): void;
  suppressSyncEliteTrialForceDirty?: boolean;
  battleEntrance?: { getSnapshot(): { active: boolean; renderScene: string; hudAlpha: number } };
  renderExploreStage(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  bakeBattleBackdropCanvas(w: number, h: number): boolean;
  renderSettlementStage(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  triggerFeedbackForStep(state: RunState, vm: UiViewModel, prevBattle: UiViewModel['battle']): void;
  vfx?: BattleVfxDirector;
  battleOutroView?: UiViewModel['battle'];
  clearFeedbackScratch?: () => void;
  syncAndDetectRelicSynergyUpgrade?: () => number | null;
  settlementBackdropCanvas?: unknown;
  battleBackdropCanvas?: unknown;
}

interface VfxInternalAccess {
  readonly stageEffects: ReadonlyArray<Record<string, unknown>>;
  readonly callouts: ReadonlyArray<Record<string, unknown>>;
}

function makeBossIntroEvent(id = 'r153_boss_intro'): BattleEventView {
  return {
    id,
    kind: 'boss_intro',
    sourceId: null,
    targetId: null,
    value: null,
    effectiveness: null,
    label: '渊蚀守坛',
  };
}

function makeHitEvent(id = 'r153_hit'): BattleEventView {
  return {
    id,
    kind: 'hit',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 42,
    effectiveness: 'neutral',
    label: '',
  };
}

afterEach(() => {
  releaseVfxContextCaches();
  releaseBossStageContextCaches();
  disposeBattleStageAtmosphereCaches();
  disposeBattleEntranceCaches();
  disposeTileCaches();
  disposeCreatureCaches();
  disposeEmblemCaches();
  mockControl.reset();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [R151-5] vfx.ts: releaseVfxContextCaches invalidates active boss_intro &
//    callouts cached text widths and never strongly retains ctx
// =============================================================================

describe('[R151-5] vfx.ts active boss_intro & callout text-width cache invalidation on context release', () => {
  it('1a. invalidates active boss_intro cachedBadgeWidth on releaseVfxContextCaches(ctx) (40 -> 100) and never retains ctx strongly', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(makeBossIntroEvent('boss_r153_1'), { element: 'water' });
    dir.update(0.5);

    const mockA = createDynamicWidthCanvasMock(40);

    // Frame 1: measures 40 -> badgeW = max(82, round(40 + 22)) = 82
    dir.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockA.measureTextCalls).toBe(1);
    const frame1Badge = mockA.fillRects.find(
      (r) => r.h === 24 && r.fillStyle === PALETTE.dangerCoral,
    );
    expect(frame1Badge).toBeDefined();
    expect(frame1Badge!.w).toBe(82);

    // Frame 2 (no release): steady-state cache hit -> zero extra measureText calls
    mockA.resetFrame();
    dir.update(0.016);
    dir.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockA.measureTextCalls).toBe(1);

    // Context restored / font metrics change from 40 -> 100 and releaseVfxContextCaches(ctxA) runs
    mockA.widthToReturn = 100;
    releaseVfxContextCaches(mockA.ctx);

    // Frame 3: active boss_intro MUST re-measure and expand badgeW to round(100 + 22) = 122
    mockA.resetFrame();
    dir.update(0.016);
    dir.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockA.measureTextCalls).toBe(2);
    const frame3Badge = mockA.fillRects.find(
      (r) => r.h === 24 && r.fillStyle === PALETTE.dangerCoral,
    );
    expect(frame3Badge).toBeDefined();
    expect(frame3Badge!.w).toBe(122);

    // Frame 4: steady-state cache hit on updated width -> no extra measureText call
    mockA.resetFrame();
    dir.update(0.016);
    dir.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockA.measureTextCalls).toBe(2);
    const frame4Badge = mockA.fillRects.find(
      (r) => r.h === 24 && r.fillStyle === PALETTE.dangerCoral,
    );
    expect(frame4Badge!.w).toBe(122);

    // Verify zero strong reference to ctxA on active stageEffects
    const internal = dir as unknown as VfxInternalAccess;
    expect(internal.stageEffects.length).toBeGreaterThanOrEqual(1);
    for (const effect of internal.stageEffects) {
      expect(Object.values(effect)).not.toContain(mockA.ctx);
    }
  });

  it('1b. invalidates active callouts (banner & pill) cachedTextWidth on releaseVfxContextCaches(ctx) (40 -> 100) and never retains ctx strongly', () => {
    // Banner callout: contentW = textW + 36 (40 -> 76, 100 -> 136)
    const bannerDir = new BattleVfxDirector();
    bannerDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '');
    bannerDir.update(0.15);

    const bannerMock = createDynamicWidthCanvasMock(40);
    bannerDir.draw(bannerMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const frame1BannerMeasures = bannerMock.measureTextCalls;
    expect(frame1BannerMeasures).toBeGreaterThanOrEqual(1);
    const frame1Rect = bannerMock.fillRects.find((r) => r.h > 4);
    expect(frame1Rect).toBeDefined();
    expect(frame1Rect!.w).toBe(76);

    // Frame 2 (no release): warm cache hit
    bannerMock.resetFrame();
    bannerDir.update(0.016);
    bannerDir.draw(bannerMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(bannerMock.measureTextCalls).toBe(frame1BannerMeasures);

    // Context metrics change 40 -> 100 + releaseVfxContextCaches(ctx)
    bannerMock.widthToReturn = 100;
    releaseVfxContextCaches(bannerMock.ctx);

    // Frame 3: MUST re-measure to 100 -> banner boxW = 100 + 36 = 136 (not stale 76)
    bannerMock.resetFrame();
    bannerDir.update(0.016);
    bannerDir.draw(bannerMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(bannerMock.measureTextCalls).toBe(frame1BannerMeasures * 2);
    const frame3Rect = bannerMock.fillRects.find((r) => r.h > 4);
    expect(frame3Rect).toBeDefined();
    expect(frame3Rect!.w).toBe(136);

    // Frame 4: steady-state cache hit at 136
    bannerMock.resetFrame();
    bannerDir.update(0.016);
    bannerDir.draw(bannerMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(bannerMock.measureTextCalls).toBe(frame1BannerMeasures * 2);

    // Verify zero strong reference to ctx on active banner callouts
    const bannerInternal = bannerDir as unknown as VfxInternalAccess;
    expect(bannerInternal.callouts.length).toBeGreaterThanOrEqual(1);
    for (const c of bannerInternal.callouts) {
      expect(Object.values(c)).not.toContain(bannerMock.ctx);
    }

    // Pill damage callout: cachedTextWidth updates from 40 -> 100 on releaseVfxContextCaches(ctx)
    const pillDir = new BattleVfxDirector();
    pillDir.trigger(makeHitEvent('hit_r153_1'), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });
    pillDir.update(0.1);

    const pillMock = createDynamicWidthCanvasMock(40);
    pillDir.draw(pillMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(pillMock.measureTextCalls).toBe(1);
    const pillInternal = pillDir as unknown as VfxInternalAccess;
    expect(pillInternal.callouts).toHaveLength(1);
    expect(pillInternal.callouts[0]!.cachedTextWidth).toBe(40);

    // Warm hit without release
    pillDir.update(0.016);
    pillDir.draw(pillMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(pillMock.measureTextCalls).toBe(1);

    // Release target ctx -> re-measures 100
    pillMock.widthToReturn = 100;
    releaseVfxContextCaches(pillMock.ctx);
    pillDir.update(0.016);
    pillDir.draw(pillMock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(pillMock.measureTextCalls).toBe(2);
    expect(pillInternal.callouts[0]!.cachedTextWidth).toBe(100);
    expect(Object.values(pillInternal.callouts[0]!)).not.toContain(pillMock.ctx);
  });

  it('1c. preserves sibling context warmth on releaseVfxContextCaches(ctxA) and invalidates all contexts on global releaseVfxContextCaches() / releaseVfxContextCaches(null)', () => {
    const dirA = new BattleVfxDirector();
    const dirB = new BattleVfxDirector();
    dirA.trigger(makeBossIntroEvent('boss_sib_a'), { element: 'fire' });
    dirA.trigger(makeHitEvent('hit_sib_a'), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    dirB.trigger(makeBossIntroEvent('boss_sib_b'), { element: 'wood' });
    dirB.trigger(makeHitEvent('hit_sib_b'), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'wood',
    });
    dirA.update(0.5);
    dirB.update(0.5);

    const mockA = createDynamicWidthCanvasMock(40);
    const mockB = createDynamicWidthCanvasMock(40);

    // Initial warm draw on both contexts (1 boss badge + 1 hit callout = 2 measureText calls each)
    dirA.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    dirB.draw(mockB.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockA.measureTextCalls).toBe(2);
    expect(mockB.measureTextCalls).toBe(2);

    // Change both widths to 100, but evict ONLY ctxA
    mockA.widthToReturn = 100;
    mockB.widthToReturn = 100;
    releaseVfxContextCaches(mockA.ctx);

    dirA.update(0.016);
    dirB.update(0.016);
    dirA.draw(mockA.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    dirB.draw(mockB.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');

    // ctxA re-measured both active items; sibling ctxB stayed 100% warm
    expect(mockA.measureTextCalls).toBe(4);
    expect(mockB.measureTextCalls).toBe(2);
    expect((dirA as unknown as VfxInternalAccess).callouts[0]!.cachedTextWidth).toBe(100);
    expect((dirB as unknown as VfxInternalAccess).callouts[0]!.cachedTextWidth).toBe(40);

    // Global reset (undefined) invalidates ctxB as well
    releaseVfxContextCaches();
    dirB.update(0.016);
    dirB.draw(mockB.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockB.measureTextCalls).toBe(4);
    expect((dirB as unknown as VfxInternalAccess).callouts[0]!.cachedTextWidth).toBe(100);

    // Global reset (null) invalidates again
    mockB.widthToReturn = 140;
    releaseVfxContextCaches(null);
    dirB.update(0.016);
    dirB.draw(mockB.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(mockB.measureTextCalls).toBe(6);
    expect((dirB as unknown as VfxInternalAccess).callouts[0]!.cachedTextWidth).toBe(140);

    // clear(true) drops active items cleanly
    dirA.clear(true);
    dirB.clear(true);
    expect((dirA as unknown as VfxInternalAccess).stageEffects).toHaveLength(0);
    expect((dirA as unknown as VfxInternalAccess).callouts).toHaveLength(0);

    // Hostile / revoked proxy / primitive arguments to releaseVfxContextCaches must never throw
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    expect(() => releaseVfxContextCaches(revocable.proxy as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => releaseVfxContextCaches(123 as unknown as CanvasRenderingContext2D)).not.toThrow();
  });
});

// =============================================================================
// 2. [R151-5] ExploreScene.teardownResources clears runState / metaProgress /
//    vmSource / currentVm / stageDungeonView on destroy while preserving
//    SHUTDOWN -> create() restartability
// =============================================================================

describe('[R151-5] ExploreScene.teardownResources releases run/meta/VM state graph on destroy', () => {
  it('2a. clears runState, metaProgress, vmSource, currentVm, and stageDungeonView to null on direct scene.dispose() after flushing dirty saves', () => {
    const env = installEnv('');
    mockControl.nextStageCtx = createDynamicWidthCanvasMock(48).ctx;

    const scene = new ExploreScene({ uiContainer: env.host as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneStateAccess;
    scene.create();

    expect(access.runState).not.toBeNull();
    expect(access.metaProgress).not.toBeNull();
    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();
    expect(access.stageDungeonView).not.toBeNull();

    // Mark dirty before dispose so we verify saves flush BEFORE runState/metaProgress are cleared
    env.storage.setItemCalls.length = 0;
    access.runSaveDirty = true;
    access.metaSaveDirty = true;

    scene.dispose();

    expect(env.storage.setItemCalls.length).toBeGreaterThanOrEqual(1);
    expect(access.cleanedUp).toBe(true);
    expect(access.audioDisposed).toBe(true);
    expect(access.runState).toBeNull();
    expect(access.metaProgress).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
    expect(access.stageDungeonView).toBeNull();

    // Re-entrant dispose() remains safe & idempotent
    expect(() => scene.dispose()).not.toThrow();
    expect(access.runState).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
  });

  it('2b. preserves run/VM state across SHUTDOWN (teardownResources(false)) for scene restart, then clears all 5 refs on post-SHUTDOWN DESTROY (teardownResources(true))', () => {
    const env = installEnv('');
    mockControl.nextStageCtx = createDynamicWidthCanvasMock(48).ctx;

    const scene = new ExploreScene({ uiContainer: env.host as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneStateAccess;
    scene.create();

    expect(access.runState).not.toBeNull();
    expect(access.metaProgress).not.toBeNull();
    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();
    expect(access.stageDungeonView).not.toBeNull();

    // SHUTDOWN (disposeAudio = false) stops scene while keeping restartable state intact
    access.handleSceneShutdown();
    expect(access.cleanedUp).toBe(true);
    expect(access.audioDisposed).toBe(false);
    expect(access.runState).not.toBeNull();
    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();

    // Post-SHUTDOWN DESTROY (cleanedUp === true, disposeAudio === true) MUST release all 5 refs
    access.handleSceneDestroy();
    expect(access.audioDisposed).toBe(true);
    expect(access.runState).toBeNull();
    expect(access.metaProgress).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
    expect(access.stageDungeonView).toBeNull();
  });

  it('2c. clears vmSource, currentVm, and stageDungeonView in preview mode and survives post-dispose create() & bare prototype teardown', () => {
    const env = installEnv('?preview=battle');
    mockControl.nextStageCtx = createDynamicWidthCanvasMock(48).ctx;

    const scene = new ExploreScene({ uiContainer: env.host as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneStateAccess;
    scene.create();

    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();
    expect(access.stageDungeonView).not.toBeNull();

    scene.dispose();
    expect(access.runState).toBeNull();
    expect(access.metaProgress).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
    expect(access.stageDungeonView).toBeNull();

    // Post-dispose create() must not throw (matches existing audio-lifecycle recreate tests)
    expect(() => scene.create()).not.toThrow();
    expect(access.audioDisposed).toBe(false);
    scene.dispose();

    // Bare prototype stub safety across both disposeAudio modes
    const bare = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    expect(() => bare.teardownResources(false)).not.toThrow();
    expect(() => bare.teardownResources(true)).not.toThrow();
    expect(bare.runState).toBeNull();
    expect(bare.metaProgress).toBeNull();
    expect(bare.vmSource).toBeNull();
    expect(bare.currentVm).toBeNull();
    expect(bare.stageDungeonView).toBeNull();
  });

  it('2d. keeps ExploreScene.ts:1341 DEFAULT_MAX_FLOORS anchor intact and enforces zero shadowBlur in vfx.ts', () => {
    const sceneLines = fs
      .readFileSync(path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8')
      .split('\n');
    const windowText = sceneLines.slice(1341 - 1 - 80, 1341 - 1 + 80 + 1).join('\n');
    expect(windowText).toContain('DEFAULT_MAX_FLOORS = 5');

    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const shadowBlurToken = `shadow${'Blur'}`;
    expect(vfxSrc).not.toContain(shadowBlurToken);
  });

  it('2e. [R153 R2 P2-1] protects bare Object.create(ExploreScene.prototype) stubs with undefined fields across all 8 newly guarded methods', () => {
    installEnv('');
    const baseRun = createRun(15321, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const baseVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });
    const ctx = createDynamicWidthCanvasMock(48).ctx;

    // 1. readSnapshot throws controlled Error('UiViewModelSource is unavailable'), NOT raw TypeError
    const readStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    expect(() => readStub.readSnapshot()).toThrow('UiViewModelSource is unavailable');

    // 2. refreshViewModel & refreshAudioViewModel return cleanly with undefined vmSource/runState
    const refreshStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    expect(() => refreshStub.refreshViewModel()).not.toThrow();
    expect(refreshStub.currentVm).toBeNull();
    const audioRefreshStub = Object.create(
      ExploreScene.prototype,
    ) as unknown as ExploreSceneStateAccess;
    expect(() => audioRefreshStub.refreshAudioViewModel()).not.toThrow();

    // 3. renderExploreStage returns cleanly when stageDungeonView is undefined
    const exploreStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    expect(() =>
      exploreStub.renderExploreStage(ctx, baseVm, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();

    // 4. syncEliteTrialOverlay (suppressSyncEliteTrialForceDirty = true) returns cleanly on bare stub
    const eliteStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    eliteStub.suppressSyncEliteTrialForceDirty = true;
    expect(() => eliteStub.syncEliteTrialOverlay()).not.toThrow();

    // Also test with battleEntrance present while currentVm & battleEntranceExploreVm are undefined
    const eliteWithEntranceStub = Object.create(
      ExploreScene.prototype,
    ) as unknown as ExploreSceneStateAccess;
    eliteWithEntranceStub.suppressSyncEliteTrialForceDirty = true;
    eliteWithEntranceStub.battleEntrance = {
      getSnapshot: () => ({ active: false, renderScene: 'battle', hudAlpha: 1 }),
    };
    expect(() => eliteWithEntranceStub.syncEliteTrialOverlay()).not.toThrow();

    // 5. bakeBattleBackdropCanvas returns false cleanly (and latches no blank canvas) when stageDungeonView is undefined
    const backdropStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneStateAccess;
    backdropStub.currentVm = baseVm;
    expect(backdropStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
    expect(backdropStub.battleBackdropCanvas ?? null).toBeNull();

    // 6. renderSettlementStage does not throw and latches no blank backdrop canvas when stageDungeonView is undefined
    const settlementVm: UiViewModel = {
      ...baseVm,
      phase: 'victory',
      settlement: {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        stepsTaken: 42,
        battlesWon: 6,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        damageDealt: 320,
        damageTaken: 90,
        creaturesLost: 0,
        encountersAvoided: 1,
        deathCauseName: null,
        deathFloor: null,
        newlyPactedSpecies: [],
        relicCount: 1,
        codexPactedCount: 3,
        codexTotalCount: 24,
        codexBonusPct: 12,
        headline: '通关',
        subheadline: '测试',
      } as unknown as UiViewModel['settlement'],
    };
    const settlementStub = Object.create(
      ExploreScene.prototype,
    ) as unknown as ExploreSceneStateAccess;
    expect(() =>
      settlementStub.renderSettlementStage(ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    expect(settlementStub.settlementBackdropCanvas ?? null).toBeNull();

    // 7. triggerFeedbackForStep('floor_descended') survives undefined stageDungeonView cleanly
    const feedbackStub = Object.create(
      ExploreScene.prototype,
    ) as unknown as ExploreSceneStateAccess;
    const vfx = new BattleVfxDirector();
    const levelUpSpy = vi.spyOn(vfx, 'triggerLevelUp');
    feedbackStub.vfx = vfx;
    feedbackStub.battleOutroView = null;
    feedbackStub.clearFeedbackScratch = () => {};
    feedbackStub.syncAndDetectRelicSynergyUpgrade = () => null;
    const descendedState: RunState = {
      ...baseRun,
      floor: 2,
      lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
    };
    expect(() => feedbackStub.triggerFeedbackForStep(descendedState, baseVm, null)).not.toThrow();
    expect(levelUpSpy).toHaveBeenCalledTimes(1);
    expect(levelUpSpy).toHaveBeenCalledWith(
      expect.any(Number),
      { x: VIEWPORT.width * 0.5, y: VIEWPORT.height * 0.5 },
      undefined,
      0,
    );
  });

  it('2f. [R153 R2 P2-1] live-mode dispose() -> create() cleanly rehydrates non-null runState, metaProgress, vmSource, currentVm, and stageDungeonView', () => {
    const env = installEnv('');
    mockControl.nextStageCtx = createDynamicWidthCanvasMock(48).ctx;

    const scene = new ExploreScene({ uiContainer: env.host as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneStateAccess;
    scene.create();

    expect(access.runState).not.toBeNull();
    expect(access.metaProgress).not.toBeNull();
    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();
    expect(access.stageDungeonView).not.toBeNull();

    // Permanent teardown releases all 5 refs
    scene.dispose();
    expect(access.runState).toBeNull();
    expect(access.metaProgress).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
    expect(access.stageDungeonView).toBeNull();

    // Re-creating a disposed live scene rehydrates full live state & snapshot cleanly
    expect(() => scene.create()).not.toThrow();
    expect(access.runState).not.toBeNull();
    expect(access.metaProgress).not.toBeNull();
    expect(access.vmSource).not.toBeNull();
    expect(access.currentVm).not.toBeNull();
    expect(access.stageDungeonView).not.toBeNull();
    expect(() => access.readSnapshot()).not.toThrow();

    scene.dispose();
    expect(access.runState).toBeNull();
    expect(access.vmSource).toBeNull();
    expect(access.currentVm).toBeNull();
    expect(access.stageDungeonView).toBeNull();
  });
});
