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

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { NearbyRoamerScoutView } from '../src/scenes/sceneHelpers';
import type { Point } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, CodexView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Instrumentation Harness
// =============================================================================

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly emptyDashRefs: Array<readonly number[]>;
  readonly measureCountsByKey: Map<string, number>;
  readonly getTotalMeasureCalls: () => number;
  readonly resetMeasureCounts: () => void;
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(charWidthScale = 7.4): RecordingCtxHandle {
  const emptyDashRefs: Array<readonly number[]> = [];
  const measureCountsByKey = new Map<string, number>();
  let totalMeasureCalls = 0;
  let saveDepth = 0;
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];

  const noop = (): void => {};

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
    fillRect: noop,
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
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    setLineDash(segments: readonly number[]) {
      if (segments.length === 0) {
        emptyDashRefs.push(segments);
      }
    },
    measureText(text: string): TextMetrics {
      totalMeasureCalls += 1;
      const key = `${currentFont}\0${text}`;
      measureCountsByKey.set(key, (measureCountsByKey.get(key) ?? 0) + 1);
      return { width: text.length * charWidthScale } as TextMetrics;
    },
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    emptyDashRefs,
    measureCountsByKey,
    getTotalMeasureCalls: () => totalMeasureCalls,
    resetMeasureCounts: () => {
      totalMeasureCalls = 0;
      measureCountsByKey.clear();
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

interface DomMetricsHooks {
  detailScrollHeight: number;
  detailClientHeight: number;
  detailLayoutReads: number;
  onFocus?: (el: FakeElement) => void;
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
  private readonly hooks: DomMetricsHooks;
  private cachedCtx: CanvasRenderingContext2D | null = null;

  public constructor(tag: string, hooks: DomMetricsHooks) {
    super();
    this.tagName = tag.toUpperCase();
    this.hooks = hooks;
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

  public get scrollHeight(): number {
    if (this.className.includes('nc-codex-detail-pane')) {
      this.hooks.detailLayoutReads += 1;
      return this.hooks.detailScrollHeight;
    }
    return 0;
  }

  public get clientHeight(): number {
    if (this.className.includes('nc-codex-detail-pane')) {
      this.hooks.detailLayoutReads += 1;
      return this.hooks.detailClientHeight;
    }
    return 0;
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
  public focus(): void {
    this.hooks.onFocus?.(this);
  }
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
    if (this.cachedCtx === null) {
      this.cachedCtx = createRecordingCtx().ctx;
    }
    return this.cachedCtx;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.className.split(/\s+/).includes(token) || this.classList.contains(token)) {
      return this;
    }
    for (const child of this.children) {
      const hit = child.findByClass(token);
      if (hit !== null) return hit;
    }
    return null;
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
  readonly hooks: DomMetricsHooks;
  readonly pendingRafs: Map<number, () => void>;
  readonly getRafRequestedCount: () => number;
  readonly getRafCancelledCount: () => number;
  readonly resetRafCounters: () => void;
  readonly flushNextRaf: () => boolean;
  readonly dispatchWindowResize: () => void;
  readonly setActiveElement: (el: FakeElement | null) => void;
  readonly setRafAvailable: (enabled: boolean) => void;
  readonly restore: () => void;
}

function installTestDom(): InstalledTestDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const hooks: DomMetricsHooks = {
    detailScrollHeight: 640,
    detailClientHeight: 240,
    detailLayoutReads: 0,
  };

  let nextRafId = 1;
  let rafRequestedCount = 0;
  let rafCancelledCount = 0;
  let rafEnabled = true;
  const pendingRafs = new Map<number, () => void>();
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const host = new FakeElement('div', hooks);
  const fakeDocument = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, hooks),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const rafFn = (cb: () => void): number => {
    rafRequestedCount += 1;
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cancelRafFn = (id: number): void => {
    rafCancelledCount += 1;
    pendingRafs.delete(id);
  };

  const fakeWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cancelRafFn,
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
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
    hooks,
    pendingRafs,
    getRafRequestedCount: () => rafRequestedCount,
    getRafCancelledCount: () => rafCancelledCount,
    resetRafCounters: () => {
      rafRequestedCount = 0;
      rafCancelledCount = 0;
    },
    flushNextRaf: () => {
      const next = pendingRafs.entries().next();
      if (next.done) return false;
      const [id, cb] = next.value;
      pendingRafs.delete(id);
      cb();
      return true;
    },
    dispatchWindowResize: () => {
      for (const fn of Array.from(windowListeners.get('resize') ?? [])) {
        fn();
      }
    },
    setActiveElement: (el: FakeElement | null) => {
      fakeDocument.activeElement = el;
    },
    setRafAvailable: (enabled: boolean) => {
      rafEnabled = enabled;
      if (rafEnabled) {
        fakeWindow.requestAnimationFrame = rafFn;
        fakeWindow.cancelAnimationFrame = cancelRafFn;
      } else {
        delete fakeWindow.requestAnimationFrame;
        delete fakeWindow.cancelAnimationFrame;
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

function makeSampleCodex(): CodexView {
  return {
    totalSpecies: 1,
    discoveredCount: 1,
    boundSpeciesCount: 1,
    completionPct: 100,
    globalBonusSummary: '全员 +2%',
    entries: [
      {
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'metal',
        rarity: 'common',
        discovered: true,
        boundCount: 1,
        habitatLabel: '第 1 层',
        floors: [1],
        signatureAffixes: [],
        weaknessNote: '畏火',
        lore: '栖于残檐之下的鸣兽。',
        bondHint: '叠虚弱后按 [P] 结契。',
      },
    ],
  };
}

function extractMethodSlice(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `Missing signature: ${signature}`).toBeGreaterThan(-1);
  // Find next private/public/protected method or end of file
  const afterHeader = source.indexOf('{', start);
  expect(afterHeader).toBeGreaterThan(start);
  let depth = 0;
  for (let i = afterHeader; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return source.slice(start);
}

let activeDom: InstalledTestDom | null = null;
afterEach(() => {
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// P2-3: codexModal.ts rAF-coalesced window.resize while open
// =============================================================================

describe('R13 P2-3: codexModal window.resize rAF coalescing (zero synchronous forced reflow)', () => {
  it('coalesces 20 rapid resize events while open into 0 synchronous layout reads and 1 queued rAF (0 cancelAnimationFrame churn)', () => {
    activeDom = installTestDom();
    const codex = makeSampleCodex();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    // Closed resize: 0 reads & 0 rAFs
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    for (let i = 0; i < 5; i += 1) {
      activeDom.dispatchWindowResize();
    }
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(0);
    expect(activeDom.pendingRafs.size).toBe(0);

    // Open modal and settle its initial post-open rAF
    modal.open(codex);
    expect(activeDom.pendingRafs.size).toBe(1);
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.pendingRafs.size).toBe(0);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane');
    expect(detailPane).not.toBeNull();
    expect(detailPane!.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);

    // Reset counters and fire 20 rapid resize events within 1 animation frame
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    activeDom.hooks.detailScrollHeight = 200; // Fits within clientHeight 240 -> cue should clear once rAF fires

    for (let i = 0; i < 20; i += 1) {
      activeDom.dispatchWindowResize();
    }

    // Must perform ZERO synchronous layout reads, schedule ONLY 1 rAF, and perform 0 cancelAnimationFrame churn
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.getRafCancelledCount()).toBe(0);
    expect(activeDom.pendingRafs.size).toBe(1);

    // Firing that single rAF performs exactly 1 sync pass (scrollHeight + clientHeight = 2 reads)
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(detailPane!.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);

    // Second burst after rAF completes coalesces cleanly again; closing cancels pending rAF
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    for (let i = 0; i < 10; i += 1) {
      activeDom.dispatchWindowResize();
    }
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.getRafCancelledCount()).toBe(0);

    modal.close();
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(activeDom.getRafCancelledCount()).toBe(1);

    // Closed resize after close still performs 0 reads & 0 rAFs
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    for (let i = 0; i < 5; i += 1) {
      activeDom.dispatchWindowResize();
    }
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(0);

    modal.destroy();
  });

  it('falls back cleanly to synchronous scroll-cue sync when requestAnimationFrame is unavailable', () => {
    activeDom = installTestDom();
    activeDom.setRafAvailable(false);
    const codex = makeSampleCodex();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    modal.open(codex);
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.hooks.detailScrollHeight = 180;
    activeDom.dispatchWindowResize();

    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane');
    expect(detailPane!.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);

    modal.destroy();
  });
});

// =============================================================================
// P2-4a: tiles.ts shared EMPTY_LINE_DASH + scratch TileRenderInput / Anchor
// =============================================================================

describe('R13 P2-4a: tiles.ts zero-allocation EMPTY_LINE_DASH and scratch TileRenderInput reuse', () => {
  it('passes a single shared EMPTY_LINE_DASH array reference across cold build, static cache hits, animated seals/sconces, and token draws', () => {
    activeDom = installTestDom();

    const width = 9;
    const height = 7;

    // 1. Pure tiles.ts viewport (walkable + walls + visible/explored lanterns, no emblem sub-calls)
    const lanternOnlyCells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        lanternOnlyCells.push({
          x,
          y,
          walkable: !isBorder,
          fog: y === height - 1 ? 'explored' : 'visible',
          marker: 'none',
          hasLantern: (x === 3 && y === 0) || (x === 5 && y === 3) || (x === 1 && y === 1),
        });
      }
    }

    const lanternDungeon: DungeonRenderView = {
      width,
      height,
      playerX: 4,
      playerY: 3,
      cells: lanternOnlyCells,
    };

    const rec = createRecordingCtx();

    // Frame 1 (cold static build + Pass 2b sconces + Pass 3 + Pass 5) + Frames 2..4 (static cache hits)
    drawDungeonViewport(rec.ctx, lanternDungeon, VIEWPORT.width, VIEWPORT.height, 0.0);
    drawDungeonViewport(rec.ctx, lanternDungeon, VIEWPORT.width, VIEWPORT.height, 0.25);
    drawDungeonViewport(rec.ctx, lanternDungeon, VIEWPORT.width, VIEWPORT.height, 0.5);
    drawDungeonViewport(rec.ctx, lanternDungeon, VIEWPORT.width, VIEWPORT.height, 0.75);

    // Direct drawDungeonTile & drawPlayerToken calls
    drawDungeonTile(
      rec.ctx,
      { gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
      64,
      64,
      48,
      0.4,
    );
    drawPlayerToken(rec.ctx, 128, 128, 48, 0.4);

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.emptyDashRefs.length).toBeGreaterThanOrEqual(10);

    // Every empty setLineDash call in tiles.ts MUST share ONE single module-level EMPTY_LINE_DASH reference
    const uniqueEmptyRefs = new Set(rec.emptyDashRefs);
    expect(uniqueEmptyRefs.size).toBe(1);
    const sharedEmptyDashRef = rec.emptyDashRefs[0]!;
    expect(sharedEmptyDashRef).toEqual([]);

    // 2. Animated seals (exit + boss) + sconces viewport draws cleanly across cold build & cache hits
    //    and reuses the exact same EMPTY_LINE_DASH reference on every viewport & player-token reset.
    const sealedCells: DungeonRenderCell[] = lanternOnlyCells.map((c) => {
      if (c.x === 2 && c.y === 3) return { ...c, marker: 'exit' };
      if (c.x === 6 && c.y === 3) return { ...c, marker: 'boss' };
      if (c.x === 4 && c.y === 2) return { ...c, marker: 'sanctuary' };
      return c;
    });
    const sealedDungeon: DungeonRenderView = {
      width,
      height,
      playerX: 4,
      playerY: 3,
      cells: sealedCells,
    };

    const sealedRec = createRecordingCtx();
    drawDungeonViewport(sealedRec.ctx, sealedDungeon, VIEWPORT.width, VIEWPORT.height, 0.0);
    drawDungeonViewport(sealedRec.ctx, sealedDungeon, VIEWPORT.width, VIEWPORT.height, 0.25);
    drawDungeonViewport(sealedRec.ctx, sealedDungeon, VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(sealedRec.getSaveDepth()).toBe(0);
    const sharedHitsInSealed = sealedRec.emptyDashRefs.filter((r) => r === sharedEmptyDashRef).length;
    expect(sharedHitsInSealed).toBeGreaterThanOrEqual(6);

    // Static verification on tiles.ts: zero inline setLineDash([]) and scratch objects in Pass 1 / Pass 2b / getLanternAnchor
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).not.toMatch(/setLineDash\s*\(\s*\[\s*\]\s*\)/);
    expect(tilesSrc).toContain('EMPTY_LINE_DASH');
    expect(tilesSrc).toContain('SCRATCH_TILE_INPUT');
    expect(tilesSrc).toContain('SCRATCH_LANTERN_ANCHOR');

    const pass2bStart = tilesSrc.indexOf('Dynamic Pass 2b');
    const pass3Start = tilesSrc.indexOf('// Pass 3:', pass2bStart);
    expect(pass2bStart).toBeGreaterThan(-1);
    expect(pass3Start).toBeGreaterThan(pass2bStart);
    const pass2bSlice = tilesSrc.slice(pass2bStart, pass3Start);
    expect(pass2bSlice).not.toMatch(/drawFloorRoomSeal\s*\(\s*ctx\s*,\s*\{/);
    expect(pass2bSlice).not.toMatch(/drawLanternSconce\s*\(\s*ctx\s*,\s*\{/);
  });
});

// =============================================================================
// P2-4b: ExploreScene.ts hot-path cached text width & teardown cleanup
// =============================================================================

interface PositionedBattleUnitTest {
  readonly unit: UnitView;
  readonly pos: Point2D;
  readonly size: number;
}

interface ExploreScenePerfAccess {
  readonly mono12WidthCache: Map<string, number>;
  readonly mono12WidthCtx: CanvasRenderingContext2D | null;
  readonly stageTextWidthCache: Map<string, unknown>;
  readonly stageTextWidthCtx: CanvasRenderingContext2D | null;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
  ): void;
  drawRoamerScoutPill(
    ctx: CanvasRenderingContext2D,
    scout: NearbyRoamerScoutView,
    playerPos: Point,
    roamerCenterX: number,
    roamerCenterY: number,
    tileSize: number,
    viewportWidth: number,
    viewportHeight: number,
    hasTopBanner: boolean,
    hasBottomPromptPill: boolean,
    hasRelicToast?: boolean,
  ): void;
  drawSanctuaryPromptPill(ctx: CanvasRenderingContext2D, width: number): void;
  drawStairsPromptPill(ctx: CanvasRenderingContext2D, width: number, unlocked: boolean): void;
  drawTargetLockPill(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnitTest,
    hasAutoBackSnipe?: boolean,
  ): void;
  drawBackSnipePill(ctx: CanvasRenderingContext2D, entry: PositionedBattleUnitTest): void;
  drawUnitClanTelemetryRibbon(ctx: CanvasRenderingContext2D, entry: PositionedBattleUnitTest): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
  ): void;
  measureFontCeilWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number;
  teardownResources(disposeAudio: boolean): void;
}

describe('R13 P2-4b: ExploreScene hot-path text measurement caching & teardown cleanup', () => {
  it('routes all 8 hot-path stage pills/ribbons/turn-order rail through cached width helpers with zero repeat ctx.measureText calls and clears caches on teardown', () => {
    activeDom = installTestDom();
    const uiContainer = new FakeElement('div', activeDom.hooks);
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    scene.create();

    const access = scene as unknown as ExploreScenePerfAccess;
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
    const frontFoe = previewBattle.foes[0]!;
    const backFoe = previewBattle.foes[1] ?? frontFoe;

    const unitWithTelemetry: UnitView = {
      ...frontFoe,
      clanTelemetry: {
        emberStacks: 3,
        emberBonusPct: 24,
        corrodeStacks: 2,
        corrodeDefShred: 4,
        corrodeEotDamage: 12,
        sealStacks: 3,
        sealSlow: 6,
        echoStacks: 1,
        pendingEcho: 18,
      },
    };
    const frontEntry: PositionedBattleUnitTest = {
      unit: unitWithTelemetry,
      pos: BATTLE_STAGE_SLOTS.foeFront,
      size: 136,
    };
    const backEntry: PositionedBattleUnitTest = {
      unit: backFoe,
      pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      size: 102,
    };
    const scout: NearbyRoamerScoutView = {
      encounterId: 'enc_scout_1',
      speciesId: 'echo_knell',
      pos: { x: 4, y: 4 },
      distance: 2,
      tier: 'common',
      isBoss: false,
      isChasing: true,
      discovered: true,
      displayName: '檐鸣兽',
      element: 'metal',
      elementLabel: '金行',
      matchup: 'disadvantage',
      tone: 'danger',
      counterSlotNumber: 2,
      matchupTag: '遭克 · 按[2]换克制',
      label: '檐鸣兽 · 金行 · 遭克 · 按[2]换克制',
    };

    const drawAllHotPathPills = (ctx: CanvasRenderingContext2D): void => {
      access.drawEncounterStatusPill(ctx, 260, 180, '追击 · 距2', true, VIEWPORT.width);
      access.drawRoamerScoutPill(
        ctx,
        scout,
        { x: 4, y: 6 },
        260,
        220,
        48,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
      );
      access.drawSanctuaryPromptPill(ctx, VIEWPORT.width);
      access.drawStairsPromptPill(ctx, VIEWPORT.width, true);
      access.drawTargetLockPill(ctx, frontEntry, true);
      access.drawBackSnipePill(ctx, backEntry);
      access.drawUnitClanTelemetryRibbon(ctx, frontEntry);
      access.drawFixedTurnOrderRail(ctx, previewBattle, frontFoe);
    };

    try {
      const rec1 = createRecordingCtx(7.4);

      // Frame 1: populates caches once per unique (font, text)
      drawAllHotPathPills(rec1.ctx);
      expect(rec1.getSaveDepth()).toBe(0);
      const frame1MeasureCount = rec1.getTotalMeasureCalls();
      expect(frame1MeasureCount).toBeGreaterThanOrEqual(9);

      // Frames 2 & 3 on SAME ctx: MUST perform ZERO additional ctx.measureText calls!
      rec1.resetMeasureCounts();
      drawAllHotPathPills(rec1.ctx);
      drawAllHotPathPills(rec1.ctx);
      expect(rec1.getTotalMeasureCalls()).toBe(0);

      // Switching to a NEW ctx invalidates stale metrics and measures once on the new ctx
      const rec2 = createRecordingCtx(8.6);
      drawAllHotPathPills(rec2.ctx);
      expect(rec2.getTotalMeasureCalls()).toBe(frame1MeasureCount);
      rec2.resetMeasureCounts();
      drawAllHotPathPills(rec2.ctx);
      expect(rec2.getTotalMeasureCalls()).toBe(0);

      // Bounded cache cap check (never grows unboundedly past 256)
      for (let i = 0; i < 300; i += 1) {
        access.measureFontCeilWidth(rec2.ctx, '700 12px monospace', `label_${i}`);
      }
      let totalStageEntries = 0;
      for (const value of access.stageTextWidthCache.values()) {
        if (value instanceof Map) {
          totalStageEntries += value.size;
        } else {
          totalStageEntries += 1;
        }
      }
      expect(totalStageEntries).toBeGreaterThan(0);
      expect(totalStageEntries).toBeLessThanOrEqual(256);

      // Teardown MUST clear both caches and release context references
      access.teardownResources(true);
      expect(access.mono12WidthCache.size).toBe(0);
      expect(access.mono12WidthCtx).toBeNull();
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.stageTextWidthCtx).toBeNull();
    } finally {
      scene.dispose();
    }

    // Static verification on all 8 hot-path methods + teardownResources
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    const mono12Methods = [
      'private drawUnitClanTelemetryRibbon(',
      'private drawEncounterStatusPill(',
      'private drawRoamerScoutPill(',
    ];
    const fontCachedMethods = [
      'private drawTargetLockPill(',
      'private drawBackSnipePill(',
      'private drawFixedTurnOrderRail(',
      'private drawSanctuaryPromptPill(',
      'private drawStairsPromptPill(',
    ];

    for (const sig of mono12Methods) {
      const slice = extractMethodSlice(sceneSrc, sig);
      expect(slice, `${sig} must not call raw ctx.measureText`).not.toContain('ctx.measureText(');
      expect(slice, `${sig} must route through measureMono12CeilWidth`).toContain(
        'measureMono12CeilWidth(',
      );
      expect(slice, `${sig} must reuse prebuilt font constant`).not.toMatch(/ctx\.font\s*=\s*`/);
    }

    for (const sig of fontCachedMethods) {
      const slice = extractMethodSlice(sceneSrc, sig);
      expect(slice, `${sig} must not call raw ctx.measureText`).not.toContain('ctx.measureText(');
      expect(slice, `${sig} must route through measureFontCeilWidth`).toContain(
        'measureFontCeilWidth(',
      );
      expect(slice, `${sig} must reuse prebuilt font constant`).not.toMatch(/ctx\.font\s*=\s*`/);
    }

    const teardownSlice = extractMethodSlice(sceneSrc, 'private teardownResources(');
    expect(teardownSlice).toContain('this.mono12WidthCache.clear()');
    expect(teardownSlice).toContain('this.stageTextWidthCache.clear()');
    expect(teardownSlice).toContain('this.stageTextWidthCtx = null');
  });
});

// =============================================================================
// P2-5: Stale DOM & ViewModel closure references nulled in destroy()
// =============================================================================

describe('R13 P2-5: codexModal.ts and hud.ts release closure references on destroy()', () => {
  it('codexModal.ts destroy() nulls previouslyFocused & currentCodex and makes post-destroy calls safe no-ops', () => {
    const codexSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/codexModal.ts'), 'utf8');
    const destroySlice = extractMethodSlice(codexSrc, 'function destroy(): void');
    expect(destroySlice).toContain('previouslyFocused = null;');
    expect(destroySlice).toContain('currentCodex = null;');

    activeDom = installTestDom();
    const externalBtn = new FakeElement('button', activeDom.hooks);
    let externalFocusCount = 0;
    activeDom.hooks.onFocus = (el) => {
      if (el === externalBtn) externalFocusCount += 1;
    };
    activeDom.setActiveElement(externalBtn);

    const codex = makeSampleCodex();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(codex);
    expect(modal.isOpen()).toBe(true);

    modal.destroy();
    expect(modal.isOpen()).toBe(false);

    // Post-destroy API calls & events remain completely safe no-ops
    expect(() => {
      modal.open(codex);
      modal.update(codex);
      modal.close();
      modal.destroy();
      activeDom!.dispatchWindowResize();
    }).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(externalFocusCount).toBe(0);
  });

  it('hud.ts destroy() nulls lastDungeonView, lastMinimapDungeonRef, currentRelics, & currentActiveSkills and makes post-destroy calls safe no-ops', () => {
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    const destroySlice = extractMethodSlice(hudSrc, 'function destroy(): void');
    expect(destroySlice).toContain('lastDungeonView = null;');
    expect(destroySlice).toContain('lastMinimapDungeonRef = null;');
    expect(destroySlice).toContain('currentRelics = [];');
    expect(destroySlice).toContain('currentActiveSkills = [];');

    activeDom = installTestDom();
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(battleVm);
    hud.destroy();

    expect(() => {
      hud.update(battleVm);
      hud.setBattleHudAlpha?.(0.5);
      expect(hud.cycleSkillInspect?.() ?? null).toBeNull();
      hud.clearSkillInspect?.();
      hud.destroy();
      activeDom!.dispatchWindowResize();
    }).not.toThrow();
  });
});
