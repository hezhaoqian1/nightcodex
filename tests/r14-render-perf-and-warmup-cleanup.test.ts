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
      public readonly events = {
        off: () => {},
        once: () => {},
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

import { BATTLE_STAGE_SLOTS, VIEWPORT, type RoomMarker } from '../src/render/coords';
import { drawCreature, type CreatureRenderSpec } from '../src/render/creatures';
import {
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  type StatusGlyphKind,
} from '../src/render/emblems';
import type { ClanId, ElementId } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
} from '../src/render/tiles';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { RelicCategory } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Instrumentation Harness
// =============================================================================

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly emptyDashRefs: Array<readonly number[]>;
  readonly measuredFonts: string[];
  readonly getTotalMeasureCalls: () => number;
  readonly getDrawOpCount: () => number;
  readonly resetCounters: () => void;
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(charWidthScale = 7.4): RecordingCtxHandle {
  const emptyDashRefs: Array<readonly number[]> = [];
  const measuredFonts: string[] = [];
  let totalMeasureCalls = 0;
  let drawOpCount = 0;
  let saveDepth = 0;
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];

  const noop = (): void => {};
  const countDraw = (): void => {
    drawOpCount += 1;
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
      const prevFont = fontStack.pop();
      if (prevFont !== undefined) {
        currentFont = prevFont;
      }
    },
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: countDraw,
    strokeRect: countDraw,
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
    fill: countDraw,
    stroke: countDraw,
    clip: noop,
    fillText: countDraw,
    strokeText: countDraw,
    drawImage: countDraw,
    setLineDash(segments: readonly number[]) {
      if (segments.length === 0) {
        emptyDashRefs.push(segments);
      }
    },
    measureText(text: string): TextMetrics {
      totalMeasureCalls += 1;
      measuredFonts.push(currentFont);
      return { width: text.length * charWidthScale } as TextMetrics;
    },
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    emptyDashRefs,
    measuredFonts,
    getTotalMeasureCalls: () => totalMeasureCalls,
    getDrawOpCount: () => drawOpCount,
    resetCounters: () => {
      emptyDashRefs.length = 0;
      measuredFonts.length = 0;
      totalMeasureCalls = 0;
      drawOpCount = 0;
    },
    getSaveDepth: () => saveDepth,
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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function extractFunctionSlice(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start === -1) {
    throw new Error(`Signature not found: ${signature}`);
  }
  const openBrace = source.indexOf('{', start);
  if (openBrace === -1) {
    throw new Error(`Opening brace not found for: ${signature}`);
  }
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unbalanced braces for: ${signature}`);
}

let activeDom: InstalledTestDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// R14 Bug #3 (P1): Zero Per-Frame Allocations in emblems.ts & Hot-Path Emblem Options
// =============================================================================

describe('R14 Bug #3 (P1): emblems.ts zero per-call allocations and hoisted hot-path options', () => {
  it('shares a single EMPTY_LINE_DASH array reference across all elements, clans, room markers, status glyphs, relic categories, and full battle/explore draws', () => {
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    const markers: readonly Exclude<RoomMarker, 'none'>[] = [
      'entrance',
      'encounter',
      'relic',
      'sanctuary',
      'exit',
      'boss',
    ];
    const statuses: readonly StatusGlyphKind[] = [
      'shield',
      'weakness',
      'hostility',
      'charge',
      'ally',
      'foe',
    ];
    const categories: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];

    const rec = createRecordingCtx();
    for (const size of [16, 24, 32]) {
      for (const el of elements) {
        drawElementEmblem(rec.ctx, el, 32, 32, size);
        drawElementEmblem(rec.ctx, el, 32, 32, size, { monochrome: true });
      }
      for (const clan of clans) {
        drawClanEmblem(rec.ctx, clan, 32, 32, size);
        drawClanEmblem(rec.ctx, clan, 32, 32, size, { monochrome: true });
      }
      for (const marker of markers) {
        drawRoomMarker(rec.ctx, marker, 32, 32, size);
      }
      for (const status of statuses) {
        drawStatusGlyph(rec.ctx, status, 32, 32, size);
      }
      for (const cat of categories) {
        drawRelicCategoryEmblem(rec.ctx, cat, 32, 32, size);
      }
    }

    expect(rec.getSaveDepth()).toBe(0);
    // Every single emblem call must execute setLineDash with ONE shared empty-dash array reference
    expect(rec.emptyDashRefs.length).toBeGreaterThanOrEqual(3 * (10 + 8 + 6 + 6 + 3));
    const uniqueEmblemDashRefs = new Set(rec.emptyDashRefs);
    expect(uniqueEmblemDashRefs.size).toBe(1);

    // Full battle + explore composite frame over 10 frames must allocate ZERO new empty-dash arrays after Frame 1
    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'right' },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'left', isBoss: true },
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'left' },
    ];
    const cells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'entrance', hasLantern: true },
      { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'encounter', hasLantern: false },
      { x: 2, y: 0, walkable: true, fog: 'visible', marker: 'relic', hasLantern: false },
      { x: 3, y: 0, walkable: true, fog: 'visible', marker: 'sanctuary', hasLantern: true },
      { x: 4, y: 0, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false },
      { x: 5, y: 0, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
    ];
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.trigger(
      {
        id: 'r14-crit',
        kind: 'crit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 32,
        effectiveness: 'advantage',
        label: '32',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    vfx.update(0.05);

    const frameRec = createRecordingCtx();
    const renderCompositeFrame = (t: number): void => {
      for (let i = 0; i < specs.length; i += 1) {
        drawCreature(frameRec.ctx, specs[i]!, 180 + i * 180, 260, 128, t);
        drawElementEmblem(frameRec.ctx, specs[i]!.element, 120 + i * 30, 80, 18);
        drawClanEmblem(frameRec.ctx, specs[i]!.clan, 120 + i * 30, 110, 18);
      }
      drawStatusGlyph(frameRec.ctx, 'weakness', 420, 80, 13);
      drawStatusGlyph(frameRec.ctx, 'hostility', 460, 80, 13);
      drawDungeonViewport(
        frameRec.ctx,
        { width: 6, height: 1, playerX: 0, playerY: 0, cells },
        VIEWPORT.width,
        VIEWPORT.height,
        t,
      );
      vfx.draw(frameRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    };

    renderCompositeFrame(0.1);
    expect(frameRec.getSaveDepth()).toBe(0);
    const baselineRefs = new Set(frameRec.emptyDashRefs);
    expect(baselineRefs.size).toBeGreaterThan(0);

    frameRec.resetCounters();
    for (let f = 1; f <= 10; f += 1) {
      renderCompositeFrame(0.1 + f * 0.016);
      expect(frameRec.getSaveDepth()).toBe(0);
    }
    expect(frameRec.emptyDashRefs.length).toBeGreaterThan(0);
    for (const ref of frameRec.emptyDashRefs) {
      expect(baselineRefs.has(ref)).toBe(true);
    }
  });

  it('enforces zero inline setLineDash([]), zero withEmblemContext closures/metrics objects, hoisted SIGN_PAIR, and zero inline emblem option literals across hot-path renderers', () => {
    const emblemsSrc = stripComments(
      fs.readFileSync(path.resolve(__dirname, '../src/render/emblems.ts'), 'utf8'),
    );
    expect(emblemsSrc).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(emblemsSrc).toContain('EMPTY_LINE_DASH');
    expect(emblemsSrc).toContain('SIGN_PAIR');
    expect(emblemsSrc).not.toContain('withEmblemContext');
    // Only the hoisted SIGN_PAIR declaration may contain [-1, 1]
    const signMatches = emblemsSrc.match(/\[\s*-1\s*,\s*1\s*\]/g) ?? [];
    expect(signMatches.length).toBe(1);

    const creaturesSrc = stripComments(
      fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8'),
    );
    const mineralFn = extractFunctionSlice(creaturesSrc, 'function drawElementMineralMark(');
    expect(mineralFn).not.toMatch(/drawElementEmblem\s*\([^)]*\{/);
    expect(creaturesSrc).toContain('SCRATCH_ELEMENT_EMBLEM_OPTS');

    const tilesSrc = stripComments(
      fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8'),
    );
    const sealFn = extractFunctionSlice(tilesSrc, 'function drawFloorRoomSeal(');
    expect(sealFn).not.toMatch(/drawRoomMarker\s*\([^)]*\{/);
    expect(tilesSrc).toContain('SCRATCH_ROOM_MARKER_OPTS');

    const vfxSrc = stripComments(
      fs.readFileSync(path.resolve(__dirname, '../src/render/vfx.ts'), 'utf8'),
    );
    const calloutsFn = extractFunctionSlice(vfxSrc, 'private drawCallout(');
    expect(calloutsFn).not.toMatch(/drawElementEmblem\s*\([^)]*\{/);
    expect(vfxSrc).toContain('CALLOUT_ELEMENT_EMBLEM_OPTS');

    const exploreSrc = stripComments(
      fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8'),
    );
    expect(exploreSrc).not.toMatch(/drawStatusGlyph\s*\([^)]*\{/);
    expect(exploreSrc).toContain('STATUS_GLYPH_WEAKNESS_OPTS');
    expect(exploreSrc).toContain('STATUS_GLYPH_HOSTILITY_OPTS');
  });
});

// =============================================================================
// R14 Bug #7 (P2): Detached Warmup wCtx Release & Unified Text-Width Caching
// =============================================================================

interface ExploreSceneWarmupAccess {
  readonly backFoeMiniLayoutCtx: CanvasRenderingContext2D | null;
  readonly backFoeMiniLayoutCache: Map<string, unknown>;
  readonly mono12WidthCtx: CanvasRenderingContext2D | null;
  readonly mono12WidthCache: Map<string, number>;
  readonly stageTextWidthCtx: CanvasRenderingContext2D | null;
  readonly stageTextWidthCache: Map<string, Map<string, number>>;
  gpuWarmupCanvas: HTMLCanvasElement | null;
  gpuWarmupReleaseFrames: number;
  measureMono12CeilWidth(ctx: CanvasRenderingContext2D, text: string): number;
  measureFontCeilWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hideFoePlate: boolean,
  ): void;
}

describe('R14 Bug #7 (P2): ExploreScene warmup wCtx cleanup and unified text-width cache', () => {
  it('never retains detached 640x360 warmup canvas wCtx in text/layout caches after prewarmFloorAssets() or gpuWarmupCanvas release', () => {
    activeDom = installTestDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneWarmupAccess;

      // Identify the 640x360 warmup canvas created during prewarmFloorAssets()
      const warmCanvas = activeDom.createdCanvases.find(
        (c) => c.width === 640 && c.height === 360,
      );
      expect(warmCanvas).toBeDefined();
      expect(warmCanvas!.ctxHandle).not.toBeNull();
      expect(warmCanvas!.ctxHandle!.getDrawOpCount()).toBeGreaterThan(0);

      const wCtx = warmCanvas!.ctxHandle!.ctx;

      // Immediately after prewarmFloorAssets(), NO cache field may pin the detached warmup wCtx
      expect(access.backFoeMiniLayoutCtx).not.toBe(wCtx);
      expect(access.backFoeMiniLayoutCtx).toBeNull();
      expect(access.backFoeMiniLayoutCache.size).toBe(0);
      expect(access.stageTextWidthCtx).not.toBe(wCtx);
      expect(access.stageTextWidthCtx).toBeNull();
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.mono12WidthCtx).not.toBe(wCtx);
      expect(access.mono12WidthCtx).toBeNull();
      expect(access.mono12WidthCache.size).toBe(0);

      // Simulate 2 update frames to discard gpuWarmupCanvas
      expect(access.gpuWarmupCanvas).not.toBeNull();
      scene.update(16, 16);
      scene.update(32, 16);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvas!.width).toBe(0);
      expect(warmCanvas!.height).toBe(0);

      // Even after gpuWarmupCanvas is zeroed & discarded, all ctx caches stay completely detached from wCtx
      expect(access.backFoeMiniLayoutCtx).toBeNull();
      expect(access.stageTextWidthCtx).toBeNull();
      expect(access.mono12WidthCtx).toBeNull();

      // Defensive release check: if gpuWarmupCanvas is attached and a cache references its ctx,
      // releasing gpuWarmupCanvas after 2 frames clears those cache entries too
      const extraWarmCanvas = new FakeElement('canvas');
      extraWarmCanvas.width = 640;
      extraWarmCanvas.height = 360;
      const extraWarmCtx = extraWarmCanvas.getContext('2d')!;
      access.measureFontCeilWidth(extraWarmCtx, '600 12px monospace', '暖场标签');
      expect(access.stageTextWidthCtx).toBe(extraWarmCtx);
      access.gpuWarmupCanvas = extraWarmCanvas as unknown as HTMLCanvasElement;
      access.gpuWarmupReleaseFrames = 1;
      scene.update(48, 16);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.stageTextWidthCtx).toBeNull();
      expect(access.stageTextWidthCache.size).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('unifies measureMono12CeilWidth and back-foe plate width lookup into stageTextWidthCache with ctx.font & Number.isFinite safety and zero steady-frame measureText calls', () => {
    activeDom = installTestDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneWarmupAccess;

      // 1. measureMono12CeilWidth MUST set ctx.font to FONT_MONO_12 and route into stageTextWidthCache (NOT duplicate mono12WidthCache)
      const rec = createRecordingCtx(7.5);
      rec.ctx.font = '700 22px serif';
      const w1 = access.measureMono12CeilWidth(rec.ctx, '气血 80/100');
      expect(w1).toBe(Math.ceil('气血 80/100'.length * 7.5));
      expect(rec.measuredFonts).toHaveLength(1);
      expect(rec.measuredFonts[0]).toContain('600 12px');
      expect(access.mono12WidthCache.size).toBe(0);
      expect(access.mono12WidthCtx).toBeNull();
      expect(access.stageTextWidthCtx).toBe(rec.ctx);
      expect(access.stageTextWidthCache.size).toBe(1);

      // Repeat call on same ctx must hit unified cache with 0 measureText calls
      rec.resetCounters();
      const w2 = access.measureMono12CeilWidth(rec.ctx, '气血 80/100');
      expect(w2).toBe(w1);
      expect(rec.getTotalMeasureCalls()).toBe(0);

      // 2. Non-finite measureText results & contexts without measureText must return safe finite fallbacks
      const nanCtx = {
        font: '600 12px monospace',
        measureText: () => ({ width: Number.NaN }),
      } as unknown as CanvasRenderingContext2D;
      expect(Number.isFinite(access.measureMono12CeilWidth(nanCtx, '虚弱'))).toBe(true);
      expect(access.measureMono12CeilWidth(nanCtx, '虚弱')).toBe(20);

      const infCtx = {
        font: '700 14px serif',
        measureText: () => ({ width: Number.POSITIVE_INFINITY }),
      } as unknown as CanvasRenderingContext2D;
      expect(Number.isFinite(access.measureFontCeilWidth(infCtx, '700 14px serif', '镇守'))).toBe(true);
      expect(access.measureFontCeilWidth(infCtx, '700 14px serif', '镇守')).toBe(20);

      const minimalCtx = {
        font: '600 12px monospace',
      } as unknown as CanvasRenderingContext2D;
      expect(access.measureFontCeilWidth(minimalCtx, '600 12px monospace', '破盾')).toBe(20);

      // 3. Full battle stage render (including back-foe mini plate): zero repeat measureText on frames 2..6
      //    and zero population of redundant mono12WidthCache
      const battle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const stageRec = createRecordingCtx(7.4);
      access.renderBattleStage(stageRec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(stageRec.getSaveDepth()).toBe(0);
      expect(stageRec.getTotalMeasureCalls()).toBeGreaterThan(0);
      expect(access.mono12WidthCache.size).toBe(0);
      expect(access.mono12WidthCtx).toBeNull();
      expect(access.stageTextWidthCtx).toBe(stageRec.ctx);

      stageRec.resetCounters();
      for (let frame = 0; frame < 5; frame += 1) {
        access.renderBattleStage(stageRec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
        expect(stageRec.getSaveDepth()).toBe(0);
      }
      expect(stageRec.getTotalMeasureCalls()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});
