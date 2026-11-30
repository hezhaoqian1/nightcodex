import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with real event emitter & spyable CanvasTexture
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
  readonly getRefreshCount: () => number;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
  lastTexture: MockCanvasTexture | null;
  lastSceneEvents: Map<string, Set<() => void>> | null;
} = {
  nextStageCtx: null,
  lastTexture: null,
  lastSceneEvents: null,
};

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
          if (phaserMockState.nextStageCtx === null) {
            return null;
          }
          const ctx = phaserMockState.nextStageCtx;
          let refreshCount = 0;
          const tex: MockCanvasTexture = {
            getContext: () => ctx,
            refresh: () => {
              refreshCount += 1;
            },
            getRefreshCount: () => refreshCount,
          };
          this.textureMap.set(key, tex);
          phaserMockState.lastTexture = tex;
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
          this.eventMap.get(event)?.delete(fn);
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
          // Keep fn reference removable via off(event, fn) as well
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

      constructor(_cfg?: unknown) {
        phaserMockState.lastSceneEvents = this.eventMap;
        // Override off so removing original listener removes wrapped once-listener too
        const origOff = this.events.off;
        this.events.off = (event: string, fn: () => void) => {
          origOff(event, fn);
          const set = this.eventMap.get(event);
          if (!set) return;
          for (const handler of [...set]) {
            if ((handler as unknown as { __orig?: () => void }).__orig === fn) {
              set.delete(handler);
            }
          }
        };
      }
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
import { VIEWPORT } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveVisualClanForSpecies } from '../src/ui/liveAdapter';

// =============================================================================
// Minimal Headless DOM & Spy Canvas2D Harness
// =============================================================================

interface SpyCanvas2DHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly getLinearGradCalls: () => number;
  readonly getRadialGradCalls: () => number;
  readonly getTotalGradCalls: () => number;
  readonly getZeroClipCalls: () => number;
  readonly getDrawOpCalls: () => number;
  readonly getSaveDepth: () => number;
  readonly resetCounters: () => void;
}

function createSpyCanvas2D(): SpyCanvas2DHandle {
  let linearGradCalls = 0;
  let radialGradCalls = 0;
  let zeroClipCalls = 0;
  let drawOpCalls = 0;
  let saveDepth = 0;
  let pathHasZeroRect = false;
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];

  const noop = (): void => {};
  const countDraw = (): void => {
    drawOpCalls += 1;
  };

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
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
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: countDraw,
    strokeRect: countDraw,
    beginPath() {
      pathHasZeroRect = false;
    },
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect(_x: number, _y: number, w: number, h: number) {
      if (w === 0 && h === 0) {
        pathHasZeroRect = true;
      }
    },
    roundRect: noop,
    clip() {
      if (pathHasZeroRect) {
        zeroClipCalls += 1;
      }
    },
    fill: countDraw,
    stroke: countDraw,
    fillText: countDraw,
    strokeText: countDraw,
    drawImage: countDraw,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 7.4 }) as TextMetrics,
    createLinearGradient(): CanvasGradient {
      linearGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      radialGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    getLinearGradCalls: () => linearGradCalls,
    getRadialGradCalls: () => radialGradCalls,
    getTotalGradCalls: () => linearGradCalls + radialGradCalls,
    getZeroClipCalls: () => zeroClipCalls,
    getDrawOpCalls: () => drawOpCalls,
    getSaveDepth: () => saveDepth,
    resetCounters: () => {
      linearGradCalls = 0;
      radialGradCalls = 0;
      zeroClipCalls = 0;
      drawOpCalls = 0;
    },
  };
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
  private _width = 0;
  private _height = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public scrollTop = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public ctxHandle: SpyCanvas2DHandle | null = null;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get width(): number {
    return this._width;
  }
  public set width(v: number) {
    this._width = v;
    if (v > this.maxWidth) this.maxWidth = v;
  }

  public get height(): number {
    return this._height;
  }
  public set height(v: number) {
    this._height = v;
    if (v > this.maxHeight) this.maxHeight = v;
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
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.ctxHandle === null) {
      this.ctxHandle = createSpyCanvas2D();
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
  readonly restore: () => void;
}

function installTestDom(): InstalledTestDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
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
    location: { search: '' },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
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
    },
  };
}

function formatHex(n: number): string {
  return `#${(n & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
}

let activeDom: InstalledTestDom | null = null;

afterEach(() => {
  disposeTileCaches();
  disposeCreatureCaches();
  phaserMockState.nextStageCtx = null;
  phaserMockState.lastTexture = null;
  phaserMockState.lastSceneEvents = null;
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// [P1-5] ExploreScene.prewarmFloorAssets must pass this.stageCtx as 3rd arg
// =============================================================================

describe('R18 [P1-5]: ExploreScene.prewarmFloorAssets warms creature gradients onto stageCtx', () => {
  it('prewarms starter party creature gradients across [42, 64, 84, 128] directly onto stageCtx with zero disposable 49x49 scratch canvas and zero runtime rebuilds', () => {
    activeDom = installTestDom();
    disposeCreatureCaches();
    disposeTileCaches();

    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      // stageCtx must have been warmed via 0x0 clip during prewarmFloorAssets()
      expect(stageSpy.getZeroClipCalls()).toBeGreaterThanOrEqual(1);
      expect(stageSpy.getTotalGradCalls()).toBeGreaterThan(0);
      expect(stageSpy.getSaveDepth()).toBe(0);

      // No throwaway 49x49 creature prewarm scratch canvas should be allocated when stageCtx is live
      const scratch49Canvases = activeDom.createdCanvases.filter(
        (c) => c.maxWidth === Math.ceil(42 * 1.15) && c.maxHeight === Math.ceil(42 * 1.15),
      );
      expect(scratch49Canvases).toHaveLength(0);

      // Subsequent runtime drawCreature calls on stageCtx across starter party + floor encounter
      // species across all 4 prewarmed sizes [42, 64, 84, 128] MUST allocate ZERO new gradients!
      const starterIds = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;
      const prewarmSizes = [42, 64, 84, 128] as const;
      const runStateEncounters = (
        scene as unknown as {
          runState: { dungeon: { encounters: ReadonlyArray<{ speciesId: string; tier: string }> } } | null;
        }
      ).runState?.dungeon.encounters ?? [];

      stageSpy.resetCounters();
      for (const speciesId of starterIds) {
        const visual = resolveVisualClanForSpecies(speciesId, CONTENT_PACK);
        const spec: CreatureRenderSpec = {
          speciesId,
          clan: visual.clan,
          element: visual.element,
          facing: 'right',
          isBoss: false,
        };
        for (const size of prewarmSizes) {
          drawCreature(stageSpy.ctx, spec, 200, 200, size, 0.35);
        }
      }
      if (runStateEncounters.length > 0) {
        const enc = runStateEncounters[0]!;
        const visual = resolveVisualClanForSpecies(enc.speciesId, CONTENT_PACK);
        const encSpec: CreatureRenderSpec = {
          speciesId: enc.speciesId,
          clan: visual.clan,
          element: visual.element,
          facing: 'left',
          isBoss: enc.tier === 'boss',
        };
        for (const size of prewarmSizes) {
          drawCreature(stageSpy.ctx, encSpec, 200, 200, size, 0.35);
        }
      }
      expect(stageSpy.getTotalGradCalls()).toBe(0);

      // Verify call-order invariant in ExploreScene.ts: stageCtx is initialized before prewarmFloorAssets()
      const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
      const createIdx = sceneSrc.indexOf('public create(): void');
      const stageCtxAssignIdx = sceneSrc.indexOf('this.stageCtx =', createIdx);
      const prewarmCallIdx = sceneSrc.indexOf('this.prewarmFloorAssets();', createIdx);
      expect(createIdx).toBeGreaterThan(-1);
      expect(stageCtxAssignIdx).toBeGreaterThan(createIdx);
      expect(prewarmCallIdx).toBeGreaterThan(stageCtxAssignIdx);
      expect(sceneSrc).toContain(
        'prewarmCreatureRenderer(specs, [42, 64, 84, 128], this.stageCtx ?? undefined);',
      );
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [P1-6b] Regression Guard: visible exit & boss marker seals stay at 0 per-frame radial gradients
// =============================================================================

describe('R18 [P1-6b] Regression Guard: visible exit & boss marker seals reuse cached glow sprite', () => {
  it('makes 0 per-frame createRadialGradient calls on frames 2..5 for visible exit & boss marker tiles and zeroes glow/tile caches in disposeTileCaches()', () => {
    activeDom = installTestDom();
    disposeTileCaches();

    const width = 7;
    const height = 5;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        const marker =
          x === 2 && y === 2
            ? 'exit'
            : x === 4 && y === 2
              ? 'boss'
              : 'none';
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker,
          hasLantern: x === 3 && y === 1,
        });
      }
    }
    const dungeon: DungeonRenderView = {
      width,
      height,
      playerX: 3,
      playerY: 2,
      cells,
    };

    const mainSpy = createSpyCanvas2D();

    // Frame 1: warms static dungeon, viewport vignette, and 128x128 cached glow sprite
    drawDungeonViewport(mainSpy.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 0.0);
    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(mainSpy.getRadialGradCalls()).toBe(0);

    const glowSpritesAfterFrame1 = activeDom.createdCanvases.filter(
      (c) => c.width === 128 && c.height === 128,
    );
    expect(glowSpritesAfterFrame1).toHaveLength(1);
    const liveCanvasesAfterFrame1 = activeDom.createdCanvases.filter(
      (c) => c.width > 0 && c.height > 0,
    );
    expect(liveCanvasesAfterFrame1.length).toBeGreaterThanOrEqual(3);

    // Frames 2..5: steady-state animated viewport + direct boss & exit tile draws -> 0 radial gradients
    mainSpy.resetCounters();
    const canvasCountAfterFrame1 = activeDom.createdCanvases.length;
    for (let frame = 2; frame <= 5; frame += 1) {
      const t = frame * 0.25;
      drawDungeonViewport(mainSpy.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, t);
      drawDungeonTile(
        mainSpy.ctx,
        { gridX: 4, gridY: 2, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
        120,
        120,
        64,
        t,
      );
      drawDungeonTile(
        mainSpy.ctx,
        { gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false },
        184,
        120,
        64,
        t,
      );
      expect(mainSpy.getSaveDepth()).toBe(0);
    }
    expect(mainSpy.getRadialGradCalls()).toBe(0);
    expect(activeDom.createdCanvases.length).toBe(canvasCountAfterFrame1);

    // disposeTileCaches() cleanly zeroes & clears every cached offscreen canvas (including glow sprite)
    disposeTileCaches();
    for (const c of liveCanvasesAfterFrame1) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });
});

// =============================================================================
// [P1-6a] withAlpha true LRU cache prevents 60 FPS VFX alpha decay thrashing
// =============================================================================

describe('R18 [P1-6a]: palette.ts withAlpha() true LRU cache pins hot static colors under VFX flood', () => {
  it('retains 50 hot static palette/UI colors with 0 evictions after 1,500 transient VFX alpha decays while keeping cache bounded <= 1024', () => {
    // 1. Build 50 hot static UI/tile color+alpha pairs (mixing PALETTE tokens and distinct hexes)
    const paletteValues = Object.values(PALETTE);
    const hotEntries: Array<{ readonly hex: string; readonly alpha: number; readonly expected: string }> = [];
    for (let i = 0; i < 50; i += 1) {
      const hex = i < paletteValues.length ? paletteValues[i]! : formatHex(0x610000 + i);
      const alpha = Number((0.2 + (i % 8) * 0.1).toFixed(3));
      const expected = withAlpha(hex, alpha);
      hotEntries.push({ hex, alpha, expected });
    }

    // 2. Flood with 1,500 distinct transient VFX alpha decay keys (> 1024 cap), touching all 50 hot
    //    entries in realistic 60 FPS waves (every 500 transients) so LRU refreshes recency while FIFO
    //    leaves hot keys at the front to be evicted as soon as total inserts pass 1,024.
    const transientBaseHex = [
      formatHex(0x710001),
      formatHex(0x710002),
      formatHex(0x710003),
    ] as const;
    const transientEntries: Array<{ readonly hex: string; readonly alpha: number }> = [];

    const flushHexCache = (seedBase: number): void => {
      for (let k = 0; k < 260; k += 1) {
        hexToRgb(formatHex(seedBase + k));
      }
    };

    // Wave 1: 500 transients (cache at 550 <= 1024), then touch all 50 hot keys
    for (let i = 0; i < 500; i += 1) {
      const hex = transientBaseHex[0];
      const alpha = (i + 1) / 501;
      withAlpha(hex, alpha);
      transientEntries.push({ hex, alpha });
    }
    for (const hot of hotEntries) {
      expect(withAlpha(hot.hex, hot.alpha)).toBe(hot.expected);
    }

    // Wave 2: 600 more transients (total 1,150 > 1,024 -> 126 evictions).
    // Under FIFO, ALL 50 hot keys (inserted at positions 0..49) get evicted here!
    // Under LRU, hot keys were moved past the first 500 transients so 0 hot keys are evicted!
    for (let i = 500; i < 1100; i += 1) {
      const hex = transientBaseHex[Math.floor(i / 500)]!;
      const alpha = (i % 500 + 1) / 501;
      withAlpha(hex, alpha);
      transientEntries.push({ hex, alpha });
    }

    // Verify 0 hot-key evictions after Wave 2 (flush HEX_TO_RGB_CACHE so any miss MUST call parseInt)
    flushHexCache(0x820000);
    const wave2ParseSpy = vi.spyOn(Number, 'parseInt');
    for (const hot of hotEntries) {
      expect(withAlpha(hot.hex, hot.alpha)).toBe(hot.expected);
    }
    expect(wave2ParseSpy).not.toHaveBeenCalled();
    wave2ParseSpy.mockRestore();

    // Wave 3: final 400 transients (1,500 total distinct transient VFX keys)
    for (let i = 1100; i < 1500; i += 1) {
      const hex = transientBaseHex[Math.floor(i / 500)]!;
      const alpha = (i % 500 + 1) / 501;
      withAlpha(hex, alpha);
      transientEntries.push({ hex, alpha });
    }

    // 3. Flush HEX_TO_RGB_CACHE so any WITH_ALPHA_CACHE miss MUST call Number.parseInt
    flushHexCache(0x830000);

    // 4. All 50 hot static colors MUST still be cached after 1,500 transient VFX keys (0 misses)
    const finalParseSpy = vi.spyOn(Number, 'parseInt');
    for (const hot of hotEntries) {
      expect(withAlpha(hot.hex, hot.alpha)).toBe(hot.expected);
    }
    expect(finalParseSpy).not.toHaveBeenCalled();

    // 5. Cache size MUST stay strictly bounded <= 1024: earliest untouched transient key (i = 0)
    //    was evicted, so calling it misses WITH_ALPHA_CACHE and parses hex once
    const oldestTransient = transientEntries[0]!;
    withAlpha(oldestTransient.hex, oldestTransient.alpha);
    expect(finalParseSpy).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// [P2-1] Vite HMR app cleanup (src/main.ts) & Phaser SHUTDOWN cache disposal
// =============================================================================

describe('R18 [P2-1]: Vite HMR appHandle.destroy() & ExploreScene SHUTDOWN cache disposal', () => {
  it('wires import.meta.hot.dispose(() => appHandle?.destroy()) in src/main.ts', () => {
    const mainSrc = fs.readFileSync(path.resolve(__dirname, '../src/main.ts'), 'utf8');
    expect(mainSrc).toMatch(/const\s+\w+\s*=\s*mountNightcodexApp\s*\(/);
    expect(mainSrc).toContain('import.meta.hot');
    expect(mainSrc).toContain('.dispose(');
    expect(mainSrc).toMatch(/\.destroy\s*\(\s*\)/);
  });

  it('disposes module-level tile & creature offscreen caches on Phaser SHUTDOWN (disposeAudio=false) and cleanly re-renders after SHUTDOWN -> create()', () => {
    activeDom = installTestDom();
    disposeTileCaches();
    disposeCreatureCaches();

    const stageSpy1 = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy1.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      // Also warm creature hitFlash scratch canvas + gradient cache on an independent preserved spy ctx
      // so we can observe both offscreen canvas zeroing AND gradientCacheByCtx disposal!
      const creatureSpy = createSpyCanvas2D();
      const probeSpec: CreatureRenderSpec = {
        speciesId: 'r18_shutdown_probe',
        clan: 'ember',
        element: 'fire',
        hitFlash: 0,
      };
      // Populate gradientCacheByCtx on creatureSpy.ctx AND sharedFlashScratch offscreen canvas
      drawCreature(creatureSpy.ctx, probeSpec, 64, 64, 96, 0);
      expect(creatureSpy.getTotalGradCalls()).toBeGreaterThan(0);
      drawCreature(creatureSpy.ctx, { ...probeSpec, hitFlash: 0.9 }, 64, 64, 96, 0.1);

      // Verify redrawing probeSpec hits creature gradientCacheByCtx BEFORE SHUTDOWN (0 new grads)
      creatureSpy.resetCounters();
      drawCreature(creatureSpy.ctx, probeSpec, 64, 64, 96, 0.25);
      expect(creatureSpy.getTotalGradCalls()).toBe(0);

      // Collect all live (>0x0) module offscreen canvases populated by tiles.ts + creatures.ts:
      // static dungeon buffer (1536x976), viewport vignette (1280x720), lantern glow sprite (128x128),
      // and creature sharedFlashScratch (~111x111).
      const liveOffscreenBeforeShutdown = activeDom.createdCanvases.filter(
        (c) => c.width > 0 && c.height > 0,
      );
      // Must include tile static dungeon / vignette / glow sprite + creature flash scratch
      expect(liveOffscreenBeforeShutdown.length).toBeGreaterThanOrEqual(4);

      // Emit Phaser SHUTDOWN (triggers handleSceneShutdown -> teardownResources(false), disposeAudio = false!)
      const sceneEvents = (scene as unknown as { events: { emit: (ev: string) => void } }).events;
      sceneEvents.emit('shutdown');

      // Audio must remain non-disposed on SHUTDOWN (only DESTROY disposes audio)
      const audioDisposedAfterShutdown = (scene as unknown as { audioDisposed: boolean }).audioDisposed;
      expect(audioDisposedAfterShutdown).toBe(false);

      // EVERY live offscreen canvas (including tiles.ts static dungeon/vignette/glow + creatures.ts flash scratch)
      // MUST be zeroed (0x0) on SHUTDOWN!
      for (const canvas of liveOffscreenBeforeShutdown) {
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
      }

      // Creature gradientCacheByCtx MUST have been cleared on SHUTDOWN -> redrawing probeSpec recreates gradients
      creatureSpy.resetCounters();
      drawCreature(creatureSpy.ctx, { ...probeSpec, hitFlash: 0 }, 64, 64, 96, 0.5);
      expect(creatureSpy.getTotalGradCalls()).toBeGreaterThan(0);

      // Verify clean SHUTDOWN -> create() restart cycle re-renders cleanly with zero errors
      const stageSpy2 = createSpyCanvas2D();
      phaserMockState.nextStageCtx = stageSpy2.ctx;
      expect(() => scene.create()).not.toThrow();
      expect(stageSpy2.getDrawOpCalls()).toBeGreaterThan(0);
      expect(stageSpy2.getSaveDepth()).toBe(0);
      expect(phaserMockState.lastTexture?.getRefreshCount()).toBeGreaterThanOrEqual(1);

      // Final DESTROY cleans everything again cleanly
      sceneEvents.emit('destroy');
      expect((scene as unknown as { audioDisposed: boolean }).audioDisposed).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});
