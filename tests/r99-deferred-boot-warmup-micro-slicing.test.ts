import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + Render Spies so ExploreScene runs headless & observable
// =============================================================================

const mockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvasRectCalls: 0,
  canvas: null as { getBoundingClientRect: () => DOMRect } | null,
  drawCreatureCalls: 0,
  drawElementEmblemCalls: 0,
  bossPrewarmSlices: [] as Array<number | undefined>,
  reset() {
    this.loopRunning = false;
    this.gameBooted = false;
    this.nextStageCtx = null;
    this.canvasRectCalls = 0;
    this.canvas = null;
    this.drawCreatureCalls = 0;
    this.drawElementEmblemCalls = 0;
    this.bossPrewarmSlices = [];
  },
}));

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => mockState.nextStageCtx,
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
      public readonly game = {
        get isBooted(): boolean {
          return mockState.gameBooted;
        },
        get isRunning(): boolean {
          return mockState.loopRunning;
        },
        get loop(): { readonly running: boolean } {
          return { running: mockState.loopRunning };
        },
        get canvas(): { getBoundingClientRect: () => DOMRect } | null {
          return mockState.canvas;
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

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    drawCreature: (...args: Parameters<typeof actual.drawCreature>) => {
      mockState.drawCreatureCalls += 1;
      return actual.drawCreature(...args);
    },
  };
});

vi.mock('../src/render/emblems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/emblems')>();
  return {
    ...actual,
    drawElementEmblem: (...args: Parameters<typeof actual.drawElementEmblem>) => {
      mockState.drawElementEmblemCalls += 1;
      return actual.drawElementEmblem(...args);
    },
  };
});

vi.mock('../src/render/bossStage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/bossStage')>();
  const origPrewarm = actual.prewarmBossStageGraphics as (
    ctx: CanvasRenderingContext2D,
    width?: number,
    height?: number,
    slice?: number,
  ) => void;
  return {
    ...actual,
    prewarmBossStageGraphics: (
      ctx: CanvasRenderingContext2D,
      width?: number,
      height?: number,
      slice?: number,
    ) => {
      mockState.bossPrewarmSlices.push(slice);
      return origPrewarm(ctx, width, height, slice);
    },
  };
});

import { VIEWPORT } from '../src/render/coords';
import { prewarmBossStageGraphics } from '../src/render/bossStage';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';

// =============================================================================
// Instrumented Headless DOM & Canvas2D Harness (strict TS, zero `any`)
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

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  saveDepth: number;
  readonly drawImageSources: unknown[];
  readonly fillTextFonts: Set<string>;
  readonly strokeTextFonts: Set<string>;
  readonly fillTexts: string[];
  resetTickCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let currentFont = '12px sans-serif';
  const fontStack: string[] = [];
  const spy: SpyCanvas2D = {
    saveDepth: 0,
    drawImageSources: [],
    fillTextFonts: new Set<string>(),
    strokeTextFonts: new Set<string>(),
    fillTexts: [],
    resetTickCounters() {
      spy.drawImageSources.length = 0;
      spy.fillTextFonts.clear();
      spy.strokeTextFonts.clear();
      spy.fillTexts.length = 0;
    },
    ctx: {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      get font() {
        return currentFont;
      },
      set font(v: string) {
        currentFont = v;
      },
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {
        spy.saveDepth += 1;
        fontStack.push(currentFont);
      },
      restore() {
        spy.saveDepth -= 1;
        const prev = fontStack.pop();
        if (prev !== undefined) currentFont = prev;
      },
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      getLineDash: () => [],
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      drawImage(src: unknown) {
        spy.drawImageSources.push(src);
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText(text: string) {
        spy.fillTextFonts.add(currentFont);
        spy.fillTexts.push(text);
      },
      strokeText() {
        spy.strokeTextFonts.add(currentFont);
      },
      measureText: (text: string) => ({ width: text.length * 7 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D,
  };
  return spy;
}

class FakeClassList {
  private readonly items = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.items.add(t);
  }
  public remove(...tokens: string[]): void {
    for (const t of tokens) this.items.delete(t);
  }
  public toggle(token: string, force?: boolean): boolean {
    const want = force === undefined ? !this.items.has(token) : force;
    if (want) this.items.add(token);
    else this.items.delete(token);
    return want;
  }
  public contains(token: string): boolean {
    return this.items.has(token);
  }
  public syncFromString(raw: string): void {
    this.items.clear();
    for (const part of raw.split(/\s+/)) if (part) this.items.add(part);
  }
  public toString(): string {
    return [...this.items].join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public isConnected = true;
  public tabIndex = -1;
  private _width = 0;
  private _height = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public textContent = '';
  public title = '';
  public value = '';
  public type = '';
  public placeholder = '';
  public canvasSpy: SpyCanvas2D | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public get width(): number {
    return this._width;
  }
  public set width(val: number) {
    this._width = val;
    if (val > this.maxWidth) this.maxWidth = val;
  }
  public get height(): number {
    return this._height;
  }
  public set height(val: number) {
    this._height = val;
    if (val > this.maxHeight) this.maxHeight = val;
  }
  public get className(): string {
    return this.classList.toString();
  }
  public set className(val: string) {
    this.classList.syncFromString(val);
  }
  public get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement !== null) child.parentElement.removeChild(child);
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
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    this.isConnected = false;
    this.parentElement?.removeChild(this);
  }
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public querySelector(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) return child;
      const nested = child.querySelector(selector);
      if (nested !== null) return nested;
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
    return makeDomRect(1080, 12, 92, 28);
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }
  public focus(): void {}
  public blur(): void {}
}

interface InstalledTestDom {
  readonly createdCanvases: FakeElement[];
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;
let activeDom: InstalledTestDom | null = null;

function installTestDom(search = '?new=1&seed=42'): InstalledTestDom {
  activeDom?.restore();
  activeDom = null;

  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
  const body = new FakeElement('body');
  const storage = new Map<string, string>();
  const fakeLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => storage.clear(),
  };

  const fakeDocument = {
    body,
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag: string) => {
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

  const fakeWindow = {
    location: { search },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    localStorage: fakeLocalStorage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: fakeLocalStorage, configurable: true, writable: true });

  const env: InstalledTestDom = {
    createdCanvases,
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
      if (activeDom === env) {
        activeDom = null;
      }
    },
  };
  activeDom = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
  disposeCreatureCaches();
  activeDom?.restore();
  activeDom = null;
  mockState.reset();
});

interface ExploreSceneR99Access {
  cleanedUp: boolean;
  sceneCreated: boolean;
  stageDirty: boolean;
  frameAccumSec: number;
  reducedMotion: boolean;
  fontAtlasPrewarmed: boolean;
  pendingGpuWarmupStage: number;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  gpuWarmupBlitCompleted: boolean;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  battleVfxPrewarmed: boolean;
  pendingCodexButtonPosResolve: boolean;
  deferredWarmupStarveTicks: number;
  pendingFloorPrewarmSpecs: unknown[];
  pendingFloorPrewarmIndex: number;
  railSpriteCache: Map<string, FakeElement>;
  playerWallBump: { dx: number; dy: number; elapsedSec: number; durationSec: number } | null;
  vfx: { prewarm(w: number, h: number): void };
  ensureBattleSpotlightCanvas(w: number, h: number): FakeElement | null;
  resolveCodexButtonCanvasPos(): void;
  renderBattleStage(...args: unknown[]): void;
  drawEncounterFloorRing(...args: unknown[]): void;
  advanceDeferredGpuWarmup(): boolean;
  flushPendingGpuWarmup(): void;
  prewarmFloorAssets(incremental?: boolean): void;
  teardownResources(disposeAudio: boolean): void;
  update(time: number, delta: number): void;
}

interface TickWarmupTrace {
  readonly tick: number;
  readonly stageBefore: number;
  readonly stageAfter: number;
  readonly spotlightCalls: number;
  readonly vfxPrewarmCalls: number;
  readonly codexPosCalls: number;
  readonly renderBattleCalls: number;
  readonly floorRingCalls: number;
  readonly drawCreatureCalls: number;
  readonly drawEmblemCalls: number;
  readonly bossSlices: ReadonlyArray<number | undefined>;
  readonly distinctWarmFonts: number;
  readonly new1280Canvases: number;
}

describe('[QA-Perf-d89e75dd-DeferredBootWarmup][P1] ExploreScene deferred boot warmup micro-slicing', () => {
  it('(a) splits boot GPU/CJK/creature/VFX/boss warmup into fine-grained 1-item micro-stages per idle tick with zero mega-ticks', () => {
    const dom = installTestDom('?new=1&seed=42');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;
    mockState.canvas = {
      getBoundingClientRect: () => {
        mockState.canvasRectCalls += 1;
        return makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height);
      },
    };

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR99Access;
    const spotlightSpy = vi.spyOn(access, 'ensureBattleSpotlightCanvas');
    const vfxPrewarmSpy = vi.spyOn(access.vfx, 'prewarm');
    const codexPosSpy = vi.spyOn(access, 'resolveCodexButtonCanvasPos');
    const renderBattleSpy = vi.spyOn(access, 'renderBattleStage');
    const floorRingSpy = vi.spyOn(access, 'drawEncounterFloorRing');

    scene.create();

    try {
      access.reducedMotion = true;
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);

      // Reset all counters after create() so we strictly observe deferred update() ticks
      spotlightSpy.mockClear();
      vfxPrewarmSpy.mockClear();
      codexPosSpy.mockClear();
      renderBattleSpy.mockClear();
      floorRingSpy.mockClear();
      mockState.drawCreatureCalls = 0;
      mockState.drawElementEmblemCalls = 0;
      mockState.bossPrewarmSlices = [];

      const traces: TickWarmupTrace[] = [];
      let tick = 0;
      while (access.pendingGpuWarmupStage > 0 && tick < 60) {
        tick += 1;
        const stageBefore = access.pendingGpuWarmupStage;
        const prevSpotlight = spotlightSpy.mock.calls.length;
        const prevVfxPrewarm = vfxPrewarmSpy.mock.calls.length;
        const prevCodexPos = codexPosSpy.mock.calls.length;
        const prevRenderBattle = renderBattleSpy.mock.calls.length;
        const prevFloorRing = floorRingSpy.mock.calls.length;
        const prevCreatures = mockState.drawCreatureCalls;
        const prevEmblems = mockState.drawElementEmblemCalls;
        const prevBossSliceLen = mockState.bossPrewarmSlices.length;
        const prev1280Count = dom.createdCanvases.filter(
          (c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height,
        ).length;
        access.gpuWarmupCanvas?.canvasSpy?.resetTickCounters();

        access.update(200 + tick * 20, 16.67);

        const warmSpy = access.gpuWarmupCanvas?.canvasSpy ?? null;
        if (warmSpy !== null) {
          expect(warmSpy.saveDepth, `saveDepth balanced on tick ${tick}`).toBe(0);
        }
        const new1280Canvases =
          dom.createdCanvases.filter(
            (c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height,
          ).length - prev1280Count;

        traces.push({
          tick,
          stageBefore,
          stageAfter: access.pendingGpuWarmupStage,
          spotlightCalls: spotlightSpy.mock.calls.length - prevSpotlight,
          vfxPrewarmCalls: vfxPrewarmSpy.mock.calls.length - prevVfxPrewarm,
          codexPosCalls: codexPosSpy.mock.calls.length - prevCodexPos,
          renderBattleCalls: renderBattleSpy.mock.calls.length - prevRenderBattle,
          floorRingCalls: floorRingSpy.mock.calls.length - prevFloorRing,
          drawCreatureCalls: mockState.drawCreatureCalls - prevCreatures,
          drawEmblemCalls: mockState.drawElementEmblemCalls - prevEmblems,
          bossSlices: mockState.bossPrewarmSlices.slice(prevBossSliceLen),
          distinctWarmFonts: warmSpy
            ? new Set([...warmSpy.fillTextFonts, ...warmSpy.strokeTextFonts]).size
            : 0,
          new1280Canvases,
        });
      }

      // 1. Must complete cleanly across fine-grained micro-stages (> 12 ticks, strictly 1 stage per tick)
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      expect(access.stageDirty).toBe(true);
      expect(traces.length).toBeGreaterThanOrEqual(20);

      // 2. Stage 1..4 heavy surface/layout/battle blocks MUST NEVER share a tick!
      const spotlightTicks = traces.filter((t) => t.spotlightCalls > 0);
      const vfxPrewarmTicks = traces.filter((t) => t.vfxPrewarmCalls > 0);
      const codexPosTicks = traces.filter((t) => t.codexPosCalls > 0);
      const renderBattleTicks = traces.filter((t) => t.renderBattleCalls > 0);
      const floorRingTicks = traces.filter((t) => t.floorRingCalls > 0);

      expect(spotlightTicks).toHaveLength(1);
      expect(vfxPrewarmTicks).toHaveLength(1);
      expect(codexPosTicks).toHaveLength(1);
      expect(renderBattleTicks).toHaveLength(1);
      expect(floorRingTicks).toHaveLength(1);

      const distinctHeavyTicks = new Set([
        spotlightTicks[0]!.tick,
        vfxPrewarmTicks[0]!.tick,
        codexPosTicks[0]!.tick,
        renderBattleTicks[0]!.tick,
        floorRingTicks[0]!.tick,
      ]);
      expect(
        distinctHeavyTicks.size,
        'spotlight, vfx.prewarm, codex layout probe, renderBattleStage, and floor rings must each occupy their own tick',
      ).toBe(5);

      // 3. Floor ring tick MUST NOT bundle allClanSpecs creatures or the 5-emblem warmup loop
      //    (drawRoamerScoutPill renders at most 1 inline element emblem for its scout badge)
      expect(floorRingTicks[0]!.drawCreatureCalls).toBe(0);
      expect(floorRingTicks[0]!.drawEmblemCalls).toBeLessThanOrEqual(1);

      // 3b. Dedicated 5-element emblem warmup runs on its own tick with 0 creatures & 0 floor rings
      const emblemWarmupTicks = traces.filter(
        (t) => t.tick > renderBattleTicks[0]!.tick && t.drawEmblemCalls === 5,
      );
      expect(emblemWarmupTicks).toHaveLength(1);
      expect(emblemWarmupTicks[0]!.drawCreatureCalls).toBe(0);
      expect(emblemWarmupTicks[0]!.floorRingCalls).toBe(0);

      // 4. allClanSpecs (4 clan creatures) MUST run strictly 1 creature per tick (after renderBattleStage tick)
      const renderBattleTickNum = renderBattleTicks[0]!.tick;
      const clanCreatureTicks = traces.filter(
        (t) => t.tick > renderBattleTickNum && t.drawCreatureCalls > 0,
      );
      expect(clanCreatureTicks).toHaveLength(4);
      for (const ct of clanCreatureTicks) {
        expect(ct.drawCreatureCalls, `tick ${ct.tick} must draw at most 1 clan creature`).toBe(1);
        expect(ct.drawEmblemCalls, `tick ${ct.tick} must not bundle emblems with creature`).toBe(0);
        expect(ct.distinctWarmFonts, `tick ${ct.tick} must not bundle font rows with creature`).toBe(0);
      }

      // 5. WARMUP_FONT_TABLE stages (Stages 11..16) MUST draw <= 2 distinct fonts per tick,
      //    with the heaviest 30px stroked callout row (Stage 16) isolated to <= 1 font!
      const fontTableTicks = traces.filter(
        (t) => t.stageBefore >= 11 && t.stageBefore <= 16,
      );
      expect(fontTableTicks).toHaveLength(6);
      for (const ft of fontTableTicks) {
        expect(
          ft.distinctWarmFonts,
          `WARMUP_FONT_TABLE stage ${ft.stageBefore} must draw <= 2 fonts per tick`,
        ).toBeLessThanOrEqual(2);
      }
      expect(
        fontTableTicks[fontTableTicks.length - 1]!.distinctWarmFonts,
        '30px stroked callout row (Stage 16) must run alone (<= 1 font)',
      ).toBeLessThanOrEqual(1);

      // 6. Boss stage warmup MUST be sliced across multiple ticks (6 slices 0..5, <= 1 slice per tick)
      const bossTicks = traces.filter((t) => t.bossSlices.length > 0);
      expect(bossTicks.length).toBe(6);
      expect(mockState.bossPrewarmSlices).toEqual([0, 1, 2, 3, 4, 5]);

      // 7. Temporary warmVfx vignette canvas in Stage 17 is immediately zeroed in finally,
      //    and Stages 18..26 allocate ZERO 1280x720 canvases!
      const afterStage17Ticks = traces.filter((t) => t.stageBefore >= 18);
      const late1280Allocations = afterStage17Ticks.reduce((sum, t) => sum + t.new1280Canvases, 0);
      expect(late1280Allocations).toBe(0);

      // 8. Strictly 1 single 640x360 gpuWarmupCanvas across ALL micro-stages, then clean blit & release
      const all640 = dom.createdCanvases.filter((c) => c.maxWidth === 640 && c.maxHeight === 360);
      expect(all640).toHaveLength(1);
      const warmCanvasRef = access.gpuWarmupCanvas!;
      access.update(2000, 16.67); // 1x1 blit (2 -> 1)
      expect(access.gpuWarmupReleaseFrames).toBe(1);
      expect(stageSpy.drawImageSources.includes(warmCanvasRef)).toBe(true);
      access.update(2020, 16.67); // release (1 -> 0)
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvasRef.width).toBe(0);
      expect(warmCanvasRef.height).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('(b) defers warmup whenever stageDirty / initial floor render or active VFX redraws on the same tick, without starving under <=24 FPS', () => {
    installTestDom('?new=1&seed=42');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR99Access;
    scene.create();

    try {
      access.reducedMotion = false;
      expect(access.pendingGpuWarmupStage).toBe(1);

      // Dirty frame (e.g. F1 step=0/1 input step or floor redraw): MUST NOT advance warmup
      access.stageDirty = true;
      access.update(16, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.deferredWarmupStarveTicks).toBe(0);
      expect(access.battleSpotlightCanvas).toBeNull();

      // Active VFX frame (wall bump): MUST NOT advance warmup
      access.stageDirty = false;
      access.playerWallBump = { dx: 1, dy: 0, elapsedSec: 0.01, durationSec: 0.14 };
      access.update(32, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.battleSpotlightCanvas).toBeNull();
      access.playerWallBump = null;
      access.frameAccumSec = 0;

      // Pure idle redraw at <=24 FPS (delta = 45ms): defers 1 tick, advances on tick 2 (bounded cap), completes all stages without starving
      access.update(77, 45);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.deferredWarmupStarveTicks).toBe(1);

      access.update(122, 45);
      expect(access.pendingGpuWarmupStage).toBe(2);
      expect(access.deferredWarmupStarveTicks).toBe(0);

      for (let i = 0; i < 120; i += 1) {
        access.update(167 + i * 45, 45);
      }
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
      expect(access.deferredWarmupStarveTicks).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('(c) resets all micro-stage state cleanly on mid-flight teardownResources() and preserves bare prototype stub & unsliced prewarmBossStageGraphics() safety', () => {
    installTestDom('?new=1&seed=42');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR99Access;
    scene.create();

    // Advance into middle of micro-stages (past gpuWarmupCanvas allocation)
    access.reducedMotion = true;
    for (let i = 0; i < 8; i += 1) {
      access.update(100 + i * 20, 16.67);
    }
    expect(access.pendingGpuWarmupStage).toBeGreaterThan(4);
    const midWarmCanvas = access.gpuWarmupCanvas!;
    expect(midWarmCanvas).not.toBeNull();
    expect(midWarmCanvas.width).toBe(640);

    // Mid-flight teardown must zero & detach warmup canvas and reset all micro-stage fields
    expect(() => access.teardownResources(true)).not.toThrow();
    expect(access.pendingGpuWarmupStage).toBe(0);
    expect(access.fontAtlasPrewarmed).toBe(false);
    expect(access.gpuWarmupCanvas).toBeNull();
    expect(access.gpuWarmupReleaseFrames).toBe(0);
    expect(access.gpuWarmupBlitCompleted).toBe(false);
    expect(access.battleVfxPrewarmed).toBe(false);
    expect(access.pendingCodexButtonPosResolve).toBe(false);
    expect(access.deferredWarmupStarveTicks).toBe(0);
    expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
    expect(access.pendingFloorPrewarmIndex).toBe(0);
    expect(midWarmCanvas.width).toBe(0);
    expect(midWarmCanvas.height).toBe(0);

    // Bare Object.create(ExploreScene.prototype) stub safety
    const bare = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR99Access;
    expect(() => bare.advanceDeferredGpuWarmup()).not.toThrow();
    expect(bare.advanceDeferredGpuWarmup()).toBe(false);
    expect(() => bare.flushPendingGpuWarmup()).not.toThrow();
    expect(() => bare.prewarmFloorAssets()).not.toThrow();
    expect(() => bare.teardownResources(false)).not.toThrow();
    expect(() => bare.teardownResources(true)).not.toThrow();

    // Backwards-compatibility: unsliced prewarmBossStageGraphics(ctx, w, h) still runs full warmup
    const recFull = createSpyCanvas2D();
    expect(() => prewarmBossStageGraphics(recFull.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(recFull.fillTexts.some((t) => t.includes('终夜伏诛'))).toBe(true);
    expect(recFull.fillTextFonts.size).toBeGreaterThanOrEqual(6);
  });
});
