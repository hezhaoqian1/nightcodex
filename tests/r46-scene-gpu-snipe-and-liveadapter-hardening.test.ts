import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with spyable CanvasTexture so redrawStage() executes & records ops
// =============================================================================

interface RecordedDrawOp {
  readonly kind: 'clearRect' | 'fillRect' | 'drawImage';
  readonly args: readonly unknown[];
  readonly globalAlpha: number;
  readonly fillStyle: string;
}

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineDash: readonly number[];
  readonly op: 'stroke' | 'strokeRect';
}

interface StageRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedDrawOp[];
  readonly texts: RecordedText[];
  readonly strokes: RecordedStroke[];
  readonly saveDepth: () => number;
  readonly reset: () => void;
}

function createStageRecorder(): StageRecorder {
  const ops: RecordedDrawOp[] = [];
  const texts: RecordedText[] = [];
  const strokes: RecordedStroke[] = [];
  let depth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let currentFont = '600 12px monospace';
  let currentAlpha = 1;
  let currentDash: number[] = [];
  const stateStack: Array<{ font: string; alpha: number; dash: number[] }> = [];

  const noop = (): void => {};

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      stateStack.push({ font: currentFont, alpha: currentAlpha, dash: [...currentDash] });
    },
    restore() {
      depth -= 1;
      const prev = stateStack.pop();
      if (prev !== undefined) {
        currentFont = prev.font;
        currentAlpha = prev.alpha;
        currentDash = prev.dash;
      }
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect(x: number, y: number, w: number, h: number) {
      ops.push({ kind: 'clearRect', args: [x, y, w, h], globalAlpha: currentAlpha, fillStyle });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ kind: 'fillRect', args: [x, y, w, h], globalAlpha: currentAlpha, fillStyle });
    },
    strokeRect() {
      strokes.push({ strokeStyle, lineDash: [...currentDash], op: 'strokeRect' });
    },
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
    clip: noop,
    fill: noop,
    stroke() {
      strokes.push({ strokeStyle, lineDash: [...currentDash], op: 'stroke' });
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, fillStyle });
    },
    strokeText: noop,
    drawImage(...args: unknown[]) {
      ops.push({ kind: 'drawImage', args, globalAlpha: currentAlpha, fillStyle });
    },
    setLineDash(segments: number[]) {
      currentDash = Array.isArray(segments) ? [...segments] : [];
    },
    getLineDash: () => [...currentDash],
    measureText: (text: string) => ({ width: text.length * 7.4 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    texts,
    strokes,
    saveDepth: () => depth,
    reset: () => {
      ops.length = 0;
      texts.length = 0;
      strokes.length = 0;
    },
  };
}

let latestStageRecorder: StageRecorder | null = null;

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, unknown>();
      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          const rec = createStageRecorder();
          latestStageRecorder = rec;
          const tex = {
            getContext: () => rec.ctx,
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
        off: () => {},
        once: () => {},
      };
      public readonly game = {
        canvas: null,
      };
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
import { getFloorMinimapPalette, getFloorTheme } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import { ExploreScene, resolveBackRowSnipeKeys } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type DungeonFloor,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, RoomMarker, SkillSlotView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness with Canvas2D Operation Tracking
// =============================================================================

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
  public ctxRecorder: StageRecorder | null = null;
  public getContextCalls = 0;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return [...this.classes].join(' ');
  }

  public set className(v: string) {
    this.classes.clear();
    for (const tok of v.split(/\s+/)) {
      if (tok) this.classes.add(tok);
    }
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

  public querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      if (this.classes.has(cls)) return this;
      for (const child of this.children) {
        const hit = child.querySelector(selector);
        if (hit !== null) return hit;
      }
    }
    return null;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 1020,
      y: 8,
      left: 1020,
      top: 8,
      right: 1172,
      bottom: 40,
      width: 152,
      height: 32,
      toJSON: () => ({}),
    };
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    this.getContextCalls += 1;
    if (this.ctxRecorder === null) {
      this.ctxRecorder = createStageRecorder();
    }
    return this.ctxRecorder.ctx;
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly restore: () => void;
}

function installFakeDom(search = '?seed=4602'): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const createdCanvases: FakeElement[] = [];

  const fakeDocument = {
    body,
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    getElementById(id: string): FakeElement | null {
      const walk = (node: FakeElement): FakeElement | null => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = walk(c);
          if (hit !== null) return hit;
        }
        return null;
      };
      return walk(body);
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const storage = createMemoryStorage();
  const fakeWindow = {
    location: { search },
    localStorage: storage,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });

  return {
    host,
    createdCanvases,
    restore() {
      for (const [key, desc] of prev.entries()) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function enterFirstBattle(seed: number, starterParty: readonly StarterCreatureSpec[]): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirDeltas: ReadonlyArray<readonly ['up' | 'right' | 'down' | 'left', number, number]> = [
    ['up', 0, -1],
    ['right', 1, 0],
    ['down', 0, 1],
    ['left', -1, 0],
  ];
  for (let steps = 0; steps < 200 && state.phase !== 'battle'; steps += 1) {
    const floor = state.dungeon;
    const target = floor.encounters.find((e) => !e.resolved);
    if (!target) break;
    const startKey = `${floor.playerPos.x},${floor.playerPos.y}`;
    const goalKey = `${target.pos.x},${target.pos.y}`;
    const queue: Array<{
      readonly x: number;
      readonly y: number;
      readonly firstDir: 'up' | 'right' | 'down' | 'left' | null;
    }> = [{ x: floor.playerPos.x, y: floor.playerPos.y, firstDir: null }];
    const visited = new Set<string>([startKey]);
    let chosenDir: 'up' | 'right' | 'down' | 'left' = 'right';
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curKey = `${cur.x},${cur.y}`;
      if (curKey === goalKey && cur.firstDir !== null) {
        chosenDir = cur.firstDir;
        break;
      }
      for (const [d, dx, dy] of dirDeltas) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= floor.width || ny >= floor.height) continue;
        const nKey = `${nx},${ny}`;
        if (visited.has(nKey)) continue;
        if (floor.tiles[ny * floor.width + nx] === 'wall') continue;
        visited.add(nKey);
        queue.push({ x: nx, y: ny, firstDir: cur.firstDir ?? d });
      }
    }
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  latestStageRecorder = null;
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. mon-qa [20:55] [P2]: Battle #1 GPU Texture Pre-Warm + Floor Theme Tier-1 Hexes
// =============================================================================

describe('R46-C2 #1 [P2]: Battle #1 GPU texture pre-warm & 5-floor theme Tier-1 withAlpha registration', () => {
  it('initializes battleBackdropCanvas 2D backing store in prewarmFloorAssets and pre-warms both 1280x720 battle canvases before stage draw in redrawStage()', () => {
    activeDom = installFakeDom('?seed=46021');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        battleBackdropCanvas: FakeElement | null;
        battleSpotlightCanvas: FakeElement | null;
        gpuWarmupCanvas: FakeElement | null;
        gpuWarmupReleaseFrames: number;
        prewarmFloorAssets: () => void;
        redrawStage: () => void;
      };

      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.battleBackdropCanvas!.width).toBe(VIEWPORT.width);
      expect(access.battleBackdropCanvas!.height).toBe(VIEWPORT.height);
      expect(access.battleSpotlightCanvas).not.toBeNull();
      expect(access.battleSpotlightCanvas!.width).toBe(VIEWPORT.width);
      expect(access.battleSpotlightCanvas!.height).toBe(VIEWPORT.height);
      expect(access.gpuWarmupCanvas).not.toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBeGreaterThan(0);

      // Re-allocating battleBackdropCanvas in prewarmFloorAssets() MUST immediately touch its 2D context (fillRect 1x1)
      const prevBackdrop = access.battleBackdropCanvas!;
      access.battleBackdropCanvas = null;
      access.prewarmFloorAssets();
      const freshBackdrop = access.battleBackdropCanvas as FakeElement | null;
      expect(freshBackdrop).not.toBeNull();
      expect(freshBackdrop).not.toBe(prevBackdrop);
      expect(freshBackdrop!.getContextCalls).toBeGreaterThanOrEqual(1);
      expect(freshBackdrop!.ctxRecorder).not.toBeNull();
      const backdropInitFill = freshBackdrop!.ctxRecorder!.ops.find(
        (op) =>
          op.kind === 'fillRect' &&
          op.args[0] === 0 &&
          op.args[1] === 0 &&
          op.args[2] === 1 &&
          op.args[3] === 1 &&
          op.fillStyle === PALETTE.bgAbyss,
      );
      expect(
        backdropInitFill,
        'prewarmFloorAssets() must initialize battleBackdropCanvas 2D backing store with fillRect(0, 0, 1, 1)',
      ).toBeDefined();

      // Verify redrawStage() blits 1x1 pre-warm slices of gpuWarmupCanvas, battleBackdropCanvas,
      // AND battleSpotlightCanvas BEFORE the main stage draw overwrites (0, 0)!
      expect(latestStageRecorder).not.toBeNull();
      const stageRec = latestStageRecorder!;
      stageRec.reset();
      access.redrawStage();
      expect(stageRec.saveDepth()).toBe(0);

      const is1x1Blit = (op: RecordedDrawOp, target: unknown): boolean =>
        op.kind === 'drawImage' &&
        op.args[0] === target &&
        op.args[1] === 0 &&
        op.args[2] === 0 &&
        op.args[3] === 1 &&
        op.args[4] === 1 &&
        op.args[5] === 0 &&
        op.args[6] === 0 &&
        op.args[7] === 1 &&
        op.args[8] === 1;

      const warmIdx = stageRec.ops.findIndex((op) => is1x1Blit(op, access.gpuWarmupCanvas));
      const backdropIdx = stageRec.ops.findIndex((op) => is1x1Blit(op, access.battleBackdropCanvas));
      const spotlightIdx = stageRec.ops.findIndex((op) =>
        is1x1Blit(op, access.battleSpotlightCanvas),
      );

      expect(warmIdx, 'redrawStage() must blit 1x1 slice of gpuWarmupCanvas').toBeGreaterThanOrEqual(0);
      expect(
        backdropIdx,
        'redrawStage() must blit 1x1 slice of battleBackdropCanvas during warmup frames',
      ).toBeGreaterThanOrEqual(0);
      expect(
        spotlightIdx,
        'redrawStage() must blit 1x1 slice of battleSpotlightCanvas during warmup frames',
      ).toBeGreaterThanOrEqual(0);

      // The 1x1 pre-warm blits must happen immediately after clearRect(0,0,w,h) BEFORE the main stage
      // overwrites (0, 0) via either full-viewport fillRect or opaque static dungeon canvas blit
      expect(stageRec.ops[0]?.kind).toBe('clearRect');
      expect(warmIdx).toBe(1);
      expect(backdropIdx).toBe(2);
      expect(spotlightIdx).toBe(3);
      const stageCoverIdx = stageRec.ops.findIndex(
        (op, idx) =>
          idx > 3 &&
          ((op.kind === 'fillRect' &&
            op.args[0] === 0 &&
            op.args[1] === 0 &&
            op.args[2] === VIEWPORT.width &&
            op.args[3] === VIEWPORT.height) ||
            (op.kind === 'drawImage' &&
              op.args[0] !== access.gpuWarmupCanvas &&
              op.args[0] !== access.battleBackdropCanvas &&
              op.args[0] !== access.battleSpotlightCanvas)),
      );
      expect(stageCoverIdx).toBeGreaterThan(spotlightIdx);

      // Zero-dimension canvas guard: if width/height is 0, redrawStage() must skip blitting it safely
      access.battleBackdropCanvas!.width = 0;
      stageRec.reset();
      access.redrawStage();
      expect(stageRec.ops.some((op) => is1x1Blit(op, access.battleBackdropCanvas))).toBe(false);
      expect(stageRec.ops.some((op) => is1x1Blit(op, access.battleSpotlightCanvas))).toBe(true);
      access.battleBackdropCanvas!.width = VIEWPORT.width;

      // After 2 update frames, warmup expires and redrawStage() performs ZERO 1x1 pre-warm blits
      scene.update(16, 16);
      scene.update(32, 16);
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      stageRec.reset();
      access.redrawStage();
      expect(stageRec.ops.some((op) => is1x1Blit(op, access.battleBackdropCanvas))).toBe(false);
      expect(stageRec.ops.some((op) => is1x1Blit(op, access.battleSpotlightCanvas))).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('registers all 5 floors FLOOR_THEMES & minimap palette hex colors into Tier-1 PALETTE_ALPHA_TABLES once with zero Tier-2 LRU churn', () => {
    activeDom = installFakeDom('?seed=46022');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const hexSet = new Set<string>();
      const validHex6 = /^#[0-9A-Fa-f]{6}$/;
      for (let floor = 1; floor <= 5; floor += 1) {
        for (const v of Object.values(getFloorTheme(floor).palette)) {
          if (validHex6.test(v)) hexSet.add(v);
        }
        for (const v of Object.values(getFloorMinimapPalette(floor))) {
          if (validHex6.test(v)) hexSet.add(v);
        }
      }
      const floorHexes = [...hexSet];
      expect(floorHexes.length).toBeGreaterThan(40);

      // Warm quantized slots on all floor theme hexes
      const testAlphas = [0.18, 0.45, 0.72, 0.88] as const;
      for (const hex of floorHexes) {
        for (const a of testAlphas) {
          expect(withAlpha(hex, a).startsWith('rgba(')).toBe(true);
        }
      }

      // Flood Tier-2 WITH_ALPHA_CACHE (1024-entry LRU) with 1,500 transient non-registered hexes
      for (let i = 0; i < 1500; i += 1) {
        const transientHex = `#${(0x550000 + (i % 13)).toString(16).toUpperCase().padStart(6, '0')}`;
        withAlpha(transientHex, ((i % 200) + 1) / 201);
      }

      // Every single floor 1..5 hex must now hit O(1) Tier-1 PALETTE_ALPHA_TABLES:
      // ZERO Map.delete, ZERO Map.set, ZERO Number.prototype.toFixed calls!
      const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

      for (const hex of floorHexes) {
        for (const a of testAlphas) {
          expect(withAlpha(hex, a).startsWith('rgba(')).toBe(true);
        }
      }

      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. LIVE-3 [P1]: Multi-Slot Back-Row Snipe Detection on Battle Canvas
// =============================================================================

describe('R46-C2 #2 [P1] (LIVE-3): Multi-slot back-row snipe detection on battle canvas', () => {
  it('resolveBackRowSnipeKeys scans all skill slots for rowTarget=back or ·后 suffix with key fallbacks', () => {
    expect(resolveBackRowSnipeKeys(undefined)).toEqual([]);
    expect(resolveBackRowSnipeKeys([])).toEqual([]);

    const makeSlot = (
      idx: number,
      keyHint: string,
      name: string,
      rowTarget?: 'front' | 'back',
    ): SkillSlotView => ({
      id: `sk_${idx}`,
      name,
      keyHint,
      skillIndex: idx,
      ...(rowTarget !== undefined ? { rowTarget } : {}),
    });

    expect(
      resolveBackRowSnipeKeys([
        makeSlot(0, 'J', '檐铃震', 'back'),
        makeSlot(1, 'K', '碎音击', 'front'),
      ]),
    ).toEqual(['J']);

    expect(
      resolveBackRowSnipeKeys([
        makeSlot(0, 'J', '竹笛疾奏', 'front'),
        makeSlot(1, 'K', '青竹截脉', 'back'),
        makeSlot(2, 'L', '林风骤起'),
      ]),
    ).toEqual(['K']);

    expect(
      resolveBackRowSnipeKeys([
        makeSlot(0, 'J', '藤印缚', 'front'),
        makeSlot(1, 'K', '凿印破甲', 'front'),
        makeSlot(2, 'L', '青竹截脉', 'back'),
      ]),
    ).toEqual(['L']);

    expect(
      resolveBackRowSnipeKeys([
        makeSlot(0, 'J', '弦鸣点杀', 'back'),
        makeSlot(1, 'K', '断弦截脉', 'back'),
        makeSlot(2, 'L', '风鸣'),
      ]),
    ).toEqual(['J', 'K']);

    // Name ending with `·后` also detected even when rowTarget is omitted, with default key fallback
    expect(
      resolveBackRowSnipeKeys([
        { name: '前锋斩', keyHint: '' },
        { name: '穿影·后', keyHint: '' },
      ] as unknown as readonly SkillSlotView[]),
    ).toEqual(['K']);
  });

  it('renders [J], [K], [L], and [J]/[K] floating snipe pills, back-row reticles, and context-accurate mini-plate tags across real CONTENT_PACK species', () => {
    activeDom = installFakeDom('?seed=46023');
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const baseBattle = enterFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
      const templateEnemy = baseBattle.battle!.enemies[0]!;

      const buildDuoVm = (starterSpeciesId: string): UiViewModel => {
        const run = enterFirstBattle(20261128, [{ speciesId: starterSpeciesId }]);
        const duoRun: RunState = {
          ...run,
          battle: {
            ...run.battle!,
            enemies: [
              {
                ...templateEnemy,
                uid: 'foe_front',
                speciesId: 'seal_stele',
                row: 'front',
                hp: 72,
                maxHp: 72,
                shield: 0,
              },
              {
                ...templateEnemy,
                uid: 'foe_back',
                speciesId: 'echo_knell',
                row: 'back',
                hp: 58,
                maxHp: 58,
                shield: 0,
              },
            ],
          },
        };
        return projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });
      };

      const access = scene as unknown as {
        currentVm: UiViewModel;
        selectedTargetIndex: number;
        hasManualTargetSelection: boolean;
        renderBattleStage: (
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ) => void;
      };

      // Shared recorder verifies backFoeMiniLayoutCache never serves stale layout across species switches!
      const sharedRec = createStageRecorder();
      const renderFor = (
        vm: UiViewModel,
        hasManualTarget = false,
      ): { texts: RecordedText[]; strokes: RecordedStroke[] } => {
        sharedRec.reset();
        access.currentVm = vm;
        access.selectedTargetIndex = 0;
        access.hasManualTargetSelection = hasManualTarget;
        access.renderBattleStage(sharedRec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        expect(sharedRec.saveDepth()).toBe(0);
        return {
          texts: [...sharedRec.texts],
          strokes: [...sharedRec.strokes],
        };
      };

      // Case 1: echo_eave (slot 0 [J] only) -> preserves exact R44 '[J] 越排满伤' & '后60%·越排满' / '越排满伤'
      const eaveOut = renderFor(buildDuoVm('echo_eave'));
      expect(eaveOut.texts.some((t) => t.text === '[J] 越排满伤')).toBe(true);
      expect(eaveOut.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(true);
      const eaveBackHeader = eaveOut.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(eaveBackHeader).toMatch(/后60%·越排满|越排满伤/);

      // Case 2: echo_bamboo (slot 1 [K] uni_jade_bolt) -> '[K] 越排满伤' pill + cyan back reticle + '[K]' mini-plate tag
      const bambooOut = renderFor(buildDuoVm('echo_bamboo'));
      expect(bambooOut.texts.some((t) => t.text === '[K] 越排满伤')).toBe(true);
      expect(bambooOut.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(true);
      expect(
        bambooOut.strokes.some((s) => s.lineDash.length > 0 && s.strokeStyle.includes('122, 212, 200')),
        'echo_bamboo [K] snipe must activate cyan dashed back-row snipe reticle',
      ).toBe(true);
      const bambooBackHeader = bambooOut.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(bambooBackHeader).toMatch(/后60%·\[K\] 越排满伤|\[K\] 越排满/);

      // Manual target selection suppresses floating auto-snipe pill for [K] just like [J]
      const bambooManualOut = renderFor(buildDuoVm('echo_bamboo'), true);
      expect(bambooManualOut.texts.some((t) => t.text === '[K] 越排满伤')).toBe(false);

      // Case 3: seal_jade (slot 2 [L] uni_jade_bolt) -> '[L] 越排满伤' pill + '[L]' mini-plate tag
      const jadeOut = renderFor(buildDuoVm('seal_jade'));
      expect(jadeOut.texts.some((t) => t.text === '[L] 越排满伤')).toBe(true);
      expect(jadeOut.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(true);
      const jadeBackHeader = jadeOut.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(jadeBackHeader).toMatch(/后60%·\[L\] 越排满伤|\[L\] 越排满/);

      // Case 4: echo_string (slots 0+1 [J]/[K]) -> '[J]/[K] 越排满伤' pill + '[J]/[K]' mini-plate tag
      const stringOut = renderFor(buildDuoVm('echo_string'));
      expect(stringOut.texts.some((t) => t.text === '[J]/[K] 越排满伤')).toBe(true);
      const stringBackHeader = stringOut.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(stringBackHeader).toMatch(/后60%·\[J\]\/\[K\] 越排满伤|\[J\]\/\[K\] 越排满/);

      // Case 5: corrode_moss (no back-snipe skill) -> zero snipe pill, plain '后60%' tag
      const mossOut = renderFor(buildDuoVm('corrode_moss'));
      expect(mossOut.texts.some((t) => t.text.includes('越排满伤'))).toBe(false);
      const mossBackHeader = mossOut.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(mossBackHeader).toContain('后60%');
      expect(mossBackHeader).not.toContain('越排');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. LIVE-2 [P1]: Remaining Live Copy Cleanup in src/ui/liveAdapter.ts
// =============================================================================

describe('R46-C2 #3 [P1] (LIVE-2): Remaining liveAdapter copy cleanup (行夜, 择一取用遗物, ▲ 回合末致死风险)', () => {
  it('uses (行夜) for dungeon relics, 择一取用遗物 for pending shrine offers, and ▲ (never raw ⚠) for lethal EOT warning', () => {
    const baseRun = createRun(46031, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    // 3A: shrine_claimed whisper for a dungeon-category relic uses (行夜) instead of (地牢)
    const dungeonRelic = CONTENT_PACK.relics.find((r) => r.category === 'dungeon');
    expect(dungeonRelic).toBeDefined();
    const shrineClaimedRun: RunState = {
      ...baseRun,
      tick: 5,
      relics: [
        {
          id: dungeonRelic!.id,
          charges: 0,
          maxCharges: null,
          active: true,
          triggeredCount: 0,
        },
      ],
      lastEvents: [
        {
          type: 'shrine_claimed',
          shrineId: 'sh_1',
          pos: { x: 2, y: 2 },
        } as SimEvent,
      ],
    };
    const claimedVm = projectRunStateToViewModel(shrineClaimedRun, { content: CONTENT_PACK });
    expect(claimedVm.latestEventLine).toContain('(行夜)');
    expect(claimedVm.latestEventLine).not.toContain('(地牢)');
    expect(claimedVm.latestEventLine).not.toContain('地牢');

    // 3B: pendingShrineOffer whisper uses '祭坛启封 · 择一取用遗物，或按 [0]/[S]/[Esc] 跳过' (no '三选一')
    const offerRun: RunState = {
      ...baseRun,
      phase: 'explore',
      pendingShrineOffer: {
        shrineId: 'sh_offer',
        relicIds: [dungeonRelic!.id],
      },
    };
    const offerVm = projectRunStateToViewModel(offerRun, { content: CONTENT_PACK });
    expect(offerVm.latestEventLine).toBe('祭坛启封 · 择一取用遗物，或按 [0]/[S]/[Esc] 跳过');
    expect(offerVm.latestEventLine).not.toContain('三选一');

    // 3C: lethal EOT warning uses '▲ 回合末致死风险（当前气血 ...）' without raw '⚠'
    const battleRun = enterFirstBattle(46032, [{ speciesId: 'echo_eave' }]);
    const lowHpAlly = {
      ...battleRun.party.members[0]!,
      hp: 4,
      shield: 0,
      statuses: [{ id: 'corrode' as const, stacks: 5, duration: 2 }],
    };
    const lethalEotRun: RunState = {
      ...battleRun,
      party: {
        ...battleRun.party,
        activeIndex: 0,
        members: [lowHpAlly, ...battleRun.party.members.slice(1)],
      },
    };
    const lethalVm = projectRunStateToViewModel(lethalEotRun, { content: CONTENT_PACK });
    const eot = lethalVm.party[0]?.eotWarning;
    expect(eot).toBeDefined();
    expect(eot!.lethalRisk).toBe(true);
    expect(eot!.tooltip).toContain('▲ 回合末致死风险（当前气血 4）');
    expect(eot!.tooltip).not.toContain('⚠');
  });

  it('keeps src/ui/liveAdapter.ts free of raw ⚠, 三选一, and 地牢 while preserving ExploreScene save notice pins', () => {
    const adapterSrc = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    expect(adapterSrc).not.toContain('⚠');
    expect(adapterSrc).not.toContain('三选一');
    expect(adapterSrc).not.toContain("'地牢'");

    // Guardrail: ExploreScene.ts boot/storage notice strings locked by mon-qa-r21-boot-notice.test.ts remain untouched
    const sceneSrc = fs.readFileSync(path.resolve('src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain('⚠ 存档异常');
    expect(sceneSrc).toContain('⚠ 存储异常');
  });
});

// =============================================================================
// 4. mon-core [19:50]: Flat projectDungeon index arrays + Malformed input guards
// =============================================================================

describe('R46-C2 #4: Flat y*width+x projectDungeon (zero coordinate strings) & malformed input guards', () => {
  it('projects DungeonView byte-identically using flat y*width+x arrays with zero `${x},${y}` Map/Set allocations', () => {
    // Source-level performance invariant: projectDungeon must NOT use Map<string>, Set<string>, or `${...},${...}` keys
    const adapterSrc = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const projectDungeonSrc = adapterSrc.slice(fnStart, fnEnd);
    expect(projectDungeonSrc).not.toContain('new Map<string');
    expect(projectDungeonSrc).not.toContain('new Set<string');
    expect(projectDungeonSrc).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);

    // Functional byte-identical verification against reference Map/Set semantics across all marker types
    const baseRun = createRun(46041, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    const w = 6;
    const h = 5;
    const tiles: DungeonFloor['tiles'][number][] = new Array(w * h).fill('wall');
    const visible: boolean[] = new Array(w * h).fill(false);
    const explored: boolean[] = new Array(w * h).fill(false);
    for (let y = 1; y <= 3; y += 1) {
      for (let x = 1; x <= 4; x += 1) {
        tiles[y * w + x] = 'floor';
        explored[y * w + x] = true;
      }
    }
    tiles[3 * w + 4] = 'stairs_down';
    visible[1 * w + 1] = true;
    visible[1 * w + 2] = true;
    visible[2 * w + 2] = true;
    visible[2 * w + 3] = true;
    visible[3 * w + 2] = true;
    // Hidden cell with unseen encounter (must NOT leak onto minimap)
    explored[3 * w + 3] = true;
    visible[3 * w + 3] = false;

    const customDungeon: DungeonFloor = {
      ...baseRun.dungeon,
      width: w,
      height: h,
      tiles,
      visible,
      explored,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 4, y: 3 },
      stairsUnlocked: true,
      rooms: [
        {
          id: 0,
          kind: 'spawn',
          x: 1,
          y: 1,
          width: 4,
          height: 3,
          center: { x: 1, y: 1 },
        },
      ],
      shrines: [
        { id: 'sh1', pos: { x: 2, y: 1 }, claimed: false },
        { id: 'sh_done', pos: { x: 3, y: 1 }, claimed: true },
      ],
      sanctuaries: [
        { id: 'san1', pos: { x: 1, y: 2 }, used: false },
        { id: 'san_done', pos: { x: 4, y: 1 }, used: true },
      ],
      vaults: [
        { id: 'v1', pos: { x: 1, y: 3 }, opened: false, alertRadius: 6 },
        { id: 'v_done', pos: { x: 4, y: 2 }, opened: true, alertRadius: 6 },
      ],
      encounters: [
        {
          id: 'enc_vis_chase',
          speciesId: 'echo_eave',
          tier: 'common',
          pos: { x: 2, y: 2 },
          resolved: false,
          aiState: 'chasing',
          aggroRadius: 5,
        },
        {
          id: 'enc_vis_boss',
          speciesId: 'seal_stele',
          tier: 'boss',
          pos: { x: 2, y: 3 },
          resolved: false,
          aiState: 'idle',
          aggroRadius: 5,
        },
        {
          id: 'enc_hidden_chase',
          speciesId: 'corrode_moss',
          tier: 'common',
          pos: { x: 3, y: 3 },
          resolved: false,
          aiState: 'chasing',
          aggroRadius: 5,
        },
      ],
    };

    const vm = projectRunStateToViewModel(
      { ...baseRun, sanctuaryMode: true, vaultMode: true, dungeon: customDungeon },
      { content: CONTENT_PACK },
    );

    expect(vm.dungeon.width).toBe(w);
    expect(vm.dungeon.height).toBe(h);
    expect(vm.dungeon.cells.length).toBe(w * h);
    expect(vm.dungeon.chasingCount).toBe(2); // 1 visible + 1 hidden unresolved chasing encounter

    const cellAt = (x: number, y: number) => vm.dungeon.cells[y * w + x]!;
    expect(cellAt(1, 1).marker).toBe<RoomMarker>('entrance');
    expect(cellAt(2, 1).marker).toBe<RoomMarker>('relic');
    expect(cellAt(3, 1).marker).toBe<RoomMarker>('none'); // claimed shrine
    expect(cellAt(1, 2).marker).toBe<RoomMarker>('sanctuary');
    expect(cellAt(4, 1).marker).toBe<RoomMarker>('none'); // used sanctuary
    expect(cellAt(1, 3).marker).toBe<RoomMarker>('vault');
    expect(cellAt(4, 2).marker).toBe<RoomMarker>('none'); // opened vault
    expect(cellAt(2, 2).marker).toBe<RoomMarker>('encounter');
    expect(cellAt(2, 2).chasing).toBe(true);
    expect(cellAt(2, 3).marker).toBe<RoomMarker>('boss');
    expect(cellAt(2, 3).chasing).toBeUndefined();
    expect(cellAt(3, 3).marker).toBe<RoomMarker>('none'); // strict FOV privacy
    expect(cellAt(3, 3).chasing).toBeUndefined();
    expect(cellAt(4, 3).marker).toBe<RoomMarker>('exit');
    // Lanterns on top wall of room (x=1, y=0) and (x=4, y=0)
    expect(cellAt(1, 0).hasLantern).toBe(true);
    expect(cellAt(4, 0).hasLantern).toBe(true);
    expect(cellAt(2, 0).hasLantern).toBe(false);
  });

  it('safely guards malformed / non-array / null-element RunState inputs across projectDungeon, projectVaultPrompt, projectRunStateToViewModel, and createLiveViewModelSource without throwing TypeError', () => {
    const baseRun = createRun(46042, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    // Case 1: Non-array dungeon collections, null stats/codex/party/relics/lastEvents
    const brokenNonArrays = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        width: 4,
        height: 4,
        tiles: 'corrupt',
        visible: 123,
        explored: null,
        rooms: { bad: true },
        encounters: 'none',
        shrines: 0,
        sanctuaries: {},
        vaults: false,
        stairsPos: null,
        playerPos: 'oops',
      },
      relics: 'not-an-array',
      party: { activeIndex: 0, members: 'not-an-array' },
      lastEvents: { length: 5 },
      codex: { entries: null, pactedSpeciesCount: 0, totalSpeciesCount: 0, globalBonusBp: 0 },
      stats: null,
    } as unknown as RunState;

    expect(() => projectRunStateToViewModel(brokenNonArrays, { content: CONTENT_PACK })).not.toThrow();
    const vm1 = projectRunStateToViewModel(brokenNonArrays, { content: CONTENT_PACK });
    expect(vm1.dungeon.cells.length).toBe(16);
    expect(vm1.party).toEqual([]);
    expect(vm1.relics).toEqual([]);

    // Case 2: Arrays populated with null / primitives / missing .pos / non-finite & out-of-bounds coordinates
    const brokenElements = {
      ...baseRun,
      phase: 'explore' as const,
      vaultMode: true,
      pendingVaultId: 'v_ok',
      sanctuaryMode: true,
      pendingSanctuaryId: 's_ok',
      dungeon: {
        ...baseRun.dungeon,
        width: 4,
        height: 4,
        tiles: new Array(16).fill('floor'),
        visible: new Array(16).fill(true),
        explored: new Array(16).fill(true),
        rooms: [null, 42, { kind: 'spawn', center: null, x: Number.NaN, y: 1, width: 2 }],
        shrines: [null, 'bad', { id: 'sh', claimed: false, pos: null }, { id: 'sh2', claimed: false, pos: { x: -5, y: 99 } }],
        sanctuaries: [null, 'bad', { id: 's_ok', used: false, pos: { x: 1, y: 1 } }],
        vaults: [null, 7, { id: 'v_ok', opened: false, pos: { x: 2, y: 2 }, alertRadius: 5 }],
        encounters: [
          null,
          'bad',
          { id: 'e_nopos', resolved: false, aiState: 'idle', tier: 'common', pos: null },
          { id: 'e_nan', resolved: false, aiState: 'chasing', tier: 'common', pos: { x: Number.NaN, y: 1 } },
          { id: 'e_oob', resolved: false, aiState: 'idle', tier: 'common', pos: { x: 999, y: -3 } },
        ],
      },
      relics: [null, 123, { id: 999, active: true }],
      party: {
        activeIndex: 0,
        members: [null, 'bad', baseRun.party.members[0]],
      },
      lastEvents: [null, 'bad', { type: 'shrine_claimed', pos: null }],
    } as unknown as RunState;

    expect(() => projectRunStateToViewModel(brokenElements, { content: CONTENT_PACK })).not.toThrow();
    const vm2 = projectRunStateToViewModel(brokenElements, { content: CONTENT_PACK });
    expect(vm2.pendingVault?.vaultId).toBe('v_ok');
    expect(vm2.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(vm2.sanctuaryPrompt?.sanctuaryId).toBe('s_ok');
    expect(vm2.party.length).toBe(1);

    // Case 3: Active vaultMode with corrupted dungeon.tiles / dungeon.vaults / state.party === null
    const brokenVault = {
      ...baseRun,
      phase: 'explore' as const,
      vaultMode: true,
      pendingVaultId: 'v_bad',
      dungeon: {
        ...baseRun.dungeon,
        tiles: null,
        encounters: null,
        vaults: [{ id: 'v_bad', opened: false, pos: null, alertRadius: 4 }],
      },
      party: null,
      relics: null,
      lastEvents: null,
    } as unknown as RunState;

    expect(() => projectRunStateToViewModel(brokenVault, { content: CONTENT_PACK })).not.toThrow();

    // Case 4: createLiveViewModelSource caching path must also never throw on partial/malformed RunState
    const liveSrc = createLiveViewModelSource(() => brokenNonArrays, { content: CONTENT_PACK });
    expect(() => liveSrc.getSnapshot()).not.toThrow();
    expect(liveSrc.getSnapshot().party).toEqual([]);

    // Case 5: Negative/NaN dungeon dimensions degrade cleanly to 0x0 with zero throw
    const brokenDims = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        width: -10,
        height: Number.NaN,
      },
    } as unknown as RunState;
    const vmDims = projectRunStateToViewModel(brokenDims, { content: CONTENT_PACK });
    expect(vmDims.dungeon.width).toBe(0);
    expect(vmDims.dungeon.height).toBe(0);
    expect(vmDims.dungeon.cells).toEqual([]);
  });
});
