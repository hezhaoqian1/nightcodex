import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with controllable live rAF loop, scale RESIZE listener & CanvasTexture
// =============================================================================

const phaserMockState = {
  loopRunning: false,
  canvas: null as {
    width?: number;
    height?: number;
    getBoundingClientRect: () => DOMRect;
  } | null,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  refreshCount: 0,
  scaleListeners: new Map<string, Set<(...args: unknown[]) => void>>(),
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => {
          if (phaserMockState.nextStageCtx === null) {
            return null;
          }
          const ctx = phaserMockState.nextStageCtx;
          return {
            getContext: () => ctx,
            refresh: () => {
              phaserMockState.refreshCount += 1;
            },
          };
        },
      };
      public readonly add = {
        image: () => ({
          setOrigin: () => ({ setDepth: () => ({ destroy: () => {} }) }),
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
      public readonly scale = {
        on: (ev: string, fn: (...args: unknown[]) => void) => {
          let set = phaserMockState.scaleListeners.get(ev);
          if (!set) {
            set = new Set();
            phaserMockState.scaleListeners.set(ev, set);
          }
          set.add(fn);
        },
        off: (ev: string, fn: (...args: unknown[]) => void) => {
          phaserMockState.scaleListeners.get(ev)?.delete(fn);
        },
      };
      public readonly game = {
        get canvas() {
          return phaserMockState.canvas;
        },
        set canvas(
          val: {
            width?: number;
            height?: number;
            getBoundingClientRect: () => DOMRect;
          } | null,
        ) {
          phaserMockState.canvas = val;
        },
        get loop(): { readonly running: boolean } {
          return { running: phaserMockState.loopRunning };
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
import { findForbiddenTerm } from '../src/data/index';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { VIEWPORT, type Point2D } from '../src/render/coords';
import type { BattleVfxDirector } from '../src/render/vfx';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type Input, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D, Controllable rAF & Storage Harness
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
  private readonly tokens = new Set<string>();
  public add(...items: string[]): void {
    for (const item of items) {
      if (item) this.tokens.add(item);
    }
  }
  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item);
    }
  }
  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.tokens.add(token);
      return true;
    }
    if (force === false) {
      this.tokens.delete(token);
      return false;
    }
    if (this.tokens.has(token)) {
      this.tokens.delete(token);
      return false;
    }
    this.tokens.add(token);
    return true;
  }
  public contains(token: string): boolean {
    return this.tokens.has(token);
  }
  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

function createMockCanvas2D(): CanvasRenderingContext2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const noop = (): void => {};
  const gradStub = { addColorStop: noop } as unknown as CanvasGradient;
  return {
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
    imageSmoothingEnabled: true,
    save() {
      fontStack.push(currentFont);
    },
    restore() {
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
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
    arcTo: noop,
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
    measureText: (t: string) => ({ width: Math.max(4, String(t ?? '').length * 7.2) }) as TextMetrics,
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    createPattern: () => null,
  } as unknown as CanvasRenderingContext2D;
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
  public rect: DOMRect = makeDomRect(0, 0, 0, 0);
  public onGetBoundingClientRect: (() => void) | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private canvasCtx: CanvasRenderingContext2D | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(value: string) {
    for (const tok of this.classList.toString().split(/\s+/)) {
      if (tok) this.classList.remove(tok);
    }
    for (const tok of value.split(/\s+/)) {
      if (tok) this.classList.add(tok);
    }
  }
  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  public get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }
  public set innerHTML(_v: string) {
    this.children.length = 0;
  }
  public appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }
  public append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') this.appendChild(n);
    }
  }
  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }
  public remove(): void {
    this.parentElement?.removeChild(this);
  }
  public replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attrs.set(name, s);
    if (name === 'class') this.className = s;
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
  public focus(): void {}
  public blur(): void {}
  public getBoundingClientRect(): DOMRect {
    this.onGetBoundingClientRect?.();
    return this.rect;
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    if (this.canvasCtx === null) {
      this.canvasCtx = createMockCanvas2D();
    }
    return this.canvasCtx;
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
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
  'localStorage',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

interface TestEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
  readonly setItemCalls: Array<{ readonly key: string; readonly value: string }>;
  readonly removeItemCalls: string[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  readonly windowListeners: Map<string, Set<(...args: unknown[]) => void>>;
  throwOnSetItem: boolean;
  throwOnMetaSetItem: boolean;
  throwOnRemoveItem: boolean;
  dispatchWindowResize(): void;
  flushAllRafs(nowMs?: number): number;
  restore(): void;
}

let activeEnv: TestEnv | null = null;

function installTestEnv(search = '?new=1&seed=12001'): TestEnv {
  activeEnv?.restore();
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const setItemCalls: Array<{ readonly key: string; readonly value: string }> = [];
  const removeItemCalls: string[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let nextRafId = 1;

  const envState = {
    throwOnSetItem: false,
    throwOnMetaSetItem: false,
    throwOnRemoveItem: false,
  };

  const fakeStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setItemCalls.push({ key: k, value: String(v) });
      if (envState.throwOnSetItem || (envState.throwOnMetaSetItem && k === META_STORAGE_KEY)) {
        throw new Error('QuotaExceededError');
      }
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      removeItemCalls.push(k);
      if (envState.throwOnRemoveItem) {
        throw new Error('SecurityError');
      }
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const rafFn = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cafFn = (id: number): void => {
    cancelledRafIds.push(id);
    pendingRafs.delete(id);
  };

  const docObj = {
    body: new FakeElement('body'),
    head: new FakeElement('head'),
    hidden: false,
    visibilityState: 'visible',
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const winObj: Record<string, unknown> = {
    location: { search },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: docObj,
    localStorage: fakeStorage,
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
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
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cafFn,
  };

  const setGlobal = (key: string, value: unknown): void => {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  };

  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', docObj);
  setGlobal('localStorage', fakeStorage);
  setGlobal('window', winObj);
  setGlobal('requestAnimationFrame', rafFn);
  setGlobal('cancelAnimationFrame', cafFn);

  const env: TestEnv = {
    host,
    storage,
    setItemCalls,
    removeItemCalls,
    pendingRafs,
    cancelledRafIds,
    windowListeners,
    get throwOnSetItem() {
      return envState.throwOnSetItem;
    },
    set throwOnSetItem(v: boolean) {
      envState.throwOnSetItem = v;
    },
    get throwOnMetaSetItem() {
      return envState.throwOnMetaSetItem;
    },
    set throwOnMetaSetItem(v: boolean) {
      envState.throwOnMetaSetItem = v;
    },
    get throwOnRemoveItem() {
      return envState.throwOnRemoveItem;
    },
    set throwOnRemoveItem(v: boolean) {
      envState.throwOnRemoveItem = v;
    },
    dispatchWindowResize() {
      for (const fn of [...(windowListeners.get('resize') ?? [])]) {
        fn();
      }
    },
    flushAllRafs(nowMs = 16.67) {
      let count = 0;
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) {
        count += 1;
        cb(nowMs);
      }
      return count;
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
      phaserMockState.loopRunning = false;
      phaserMockState.canvas = null;
      phaserMockState.nextStageCtx = null;
      phaserMockState.refreshCount = 0;
      phaserMockState.scaleListeners.clear();
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneR120Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  isPreview: boolean;
  cleanedUp: boolean;
  sceneCreated: boolean;
  reducedMotion: boolean;
  stageDirty: boolean;
  runSaveDirty: boolean;
  metaSaveDirty: boolean;
  saveWriteFailed: boolean;
  runSaveFailed: boolean;
  metaSaveFailed: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
  baseCampOpen: boolean;
  openBaseCampOnCreate: boolean;
  pendingRunSaveTimer: ReturnType<typeof setTimeout> | null;
  pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  lastSyncedBattleHudAlpha: number;
  cachedCodexButtonPos: Point2D | null;
  pendingCodexButtonPosResolve: boolean;
  battleSynergyHudBoundsDirty: boolean;
  hasResolvedBattleSynergyHudBounds: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  battleSynergyHudBoundsRafId: number | null;
  pendingBattleEntranceHudReveal: boolean;
  pendingBattleStartFeedback: {
    readonly state: RunState;
    readonly vm: UiViewModel;
    readonly prevBattleView: BattleView | null;
  } | null;
  uiContainer: FakeElement | null;
  hud: {
    update(vm: UiViewModel, opts?: unknown): void;
    setBattleHudAlpha?(alpha: number): void;
  } | null;
  readonly vfx: BattleVfxDirector;
  readonly battleEntrance: BattleEntranceDirector;
  dispatch(input: Input): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  syncHudPresentation(battleHudAlphaOverride?: number): void;
  flushPendingBattleStartFeedback(): void;
  skipBattleEntrance(redrawNow?: boolean): void;
  redrawStage(): void;
  resolveCodexButtonCanvasPos(deferSyncDomRead?: boolean): Point2D;
  triggerBattleEventFeedback(
    battleEv: BattleEventView,
    battle: BattleView,
    posById: ReadonlyMap<string, Point2D>,
    fallbackPosById: ReadonlyMap<string, Point2D>,
    prevPosById: ReadonlyMap<string, Point2D>,
    elemById: ReadonlyMap<string, string>,
    skipAudio?: boolean,
  ): void;
  scheduleDebouncedMetaSave(): void;
  scheduleDebouncedRunSave(): void;
  flushSaveSilently(): void;
  flushSaveManually(): void;
  persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  clearHeldMovement(): void;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  flushBattleRelicSynergyHudBoundsRefresh(allowImmediateRedraw: boolean): void;
  scheduleBattleRelicSynergyHudBoundsRefresh(): boolean;
  handlePageHide: () => void;
  handleWindowResize: () => void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function findEncounterApproach(seed = 3): {
  readonly preState: RunState;
  readonly triggerDir: Direction;
} {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preState: st, triggerDir: dir };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R118-Play-1][R120-Play-2][P1] Cold Battle #1 wipeEndMs: 560 2-Frame Split
// =============================================================================

describe('[R118-Play-1][R120-Play-2][P1] Cold Battle #1 wipeEndMs:560 battle HUD reveal vs cold arrive stage frame split', () => {
  it('splits cold arrive stage draw (Frame N) from first-ever .nc-binding-bar reveal & battle-start feedback flush (Frame N+1, skipping stage redraw) under live rAF, with zero premature HUD flash and zero extra unlock latency', () => {
    const env = installTestEnv('?new=1&seed=12011');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;
    phaserMockState.canvas = {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      getBoundingClientRect: () => makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height),
    };

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      const { preState, triggerDir } = findEncounterApproach(3);
      access.runState = preState;
      access.refreshViewModel();

      const bindingBar = env.host.querySelector('.nc-binding-bar');
      expect(bindingBar, 'mounted HUD must contain .nc-binding-bar').not.toBeNull();
      expect(bindingBar!.hidden).toBe(true);

      // Enter cold Battle #1 -> starts 1020ms normal entrance (wipeMidMs=380, wipeEndMs=560)
      access.dispatch({ type: 'move', dir: triggerDir });
      expect(access.currentVm.phase).toBe('battle');
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(bindingBar!.hidden, 'bindingBar must stay hidden during alert').toBe(true);

      // Seed a non-null pendingBattleStartFeedback so we observe its exact flush timing
      access.pendingBattleStartFeedback = {
        state: access.runState!,
        vm: access.currentVm,
        prevBattleView: null,
      };

      const redrawSpy = vi.spyOn(access, 'redrawStage');
      const flushFeedbackSpy = vi.spyOn(access, 'flushPendingBattleStartFeedback');
      const hudAlphaSpy = vi.spyOn(access.hud!, 'setBattleHudAlpha');

      // Advance cleanly through alert (0..200) and wipe (200..550) at realistic 60fps (16.67ms) ticks
      let clockMs = 1000;
      for (let f = 1; f <= 33; f += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
        expect(
          bindingBar!.hidden,
          `bindingBar must stay hidden through alert/wipe (frame ${f})`,
        ).toBe(true);
      }
      expect(access.battleEntrance.getSnapshot().phase).toBe('wipe');
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('battle');
      expect(access.battleEntrance.getSnapshot().elapsedMs).toBeGreaterThan(545);
      expect(access.battleEntrance.getSnapshot().elapsedMs).toBeLessThan(560);

      redrawSpy.mockClear();
      flushFeedbackSpy.mockClear();
      hudAlphaSpy.mockClear();

      // Frame N (~566.78ms): crosses wipeEndMs (560ms -> arrive!)
      // MUST run cold arrive stage draw ALONE — keeping .nc-binding-bar hidden (0ms Battle HUD Style+Layout+Paint)
      // and deferring flushPendingBattleStartFeedback() to Frame N+1!
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(access.battleEntrance.getSnapshot().phase).toBe('arrive');
      expect(access.battleEntrance.getSnapshot().hudAlpha).toBeGreaterThan(0.01);
      expect(redrawSpy, 'Frame N must execute cold arrive stage draw').toHaveBeenCalledTimes(1);
      expect(
        bindingBar!.hidden,
        'Frame N must keep .nc-binding-bar hidden so first Battle HUD Style+Layout+Paint does not collide with cold arrive draw',
      ).toBe(true);
      expect(hudAlphaSpy, 'Frame N must not call setBattleHudAlpha(>0.01)').toHaveBeenCalledTimes(0);
      expect(access.lastSyncedBattleHudAlpha).toBeLessThanOrEqual(0.01);
      expect(
        flushFeedbackSpy,
        'Frame N must defer flushPendingBattleStartFeedback() off the cold arrive stage draw frame',
      ).toHaveBeenCalledTimes(0);
      expect(access.pendingBattleStartFeedback).not.toBeNull();

      // Frame N+1 (~583.45ms): reveals .nc-binding-bar + flushes pending battle-start feedback,
      // AND skips redrawStage() so first-ever Battle HUD Style+Layout+Paint runs ALONE!
      redrawSpy.mockClear();
      flushFeedbackSpy.mockRestore();
      hudAlphaSpy.mockRestore();
      const callOrder: string[] = [];
      const origSetAlpha = access.hud!.setBattleHudAlpha!.bind(access.hud!);
      const trackedSetAlpha = vi.spyOn(access.hud!, 'setBattleHudAlpha').mockImplementation((a: number) => {
        callOrder.push('hudReveal');
        origSetAlpha(a);
      });
      const origFlush = access.flushPendingBattleStartFeedback.bind(access);
      const trackedFlush = vi.spyOn(access, 'flushPendingBattleStartFeedback').mockImplementation(() => {
        callOrder.push('flushFeedback');
        origFlush();
      });

      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(
        bindingBar!.hidden,
        'Frame N+1 must reveal .nc-binding-bar cleanly',
      ).toBe(false);
      expect(Number.parseFloat(bindingBar!.style.opacity || '0')).toBeGreaterThan(0.01);
      expect(bindingBar!.style.pointerEvents).toBe('none');
      expect(trackedSetAlpha).toHaveBeenCalledTimes(1);
      expect(trackedFlush).toHaveBeenCalledTimes(1);
      expect(
        callOrder,
        'Frame N+1 must reveal Battle HUD BEFORE flushing pending battle-start feedback',
      ).toEqual(['hudReveal', 'flushFeedback']);
      expect(access.pendingBattleStartFeedback).toBeNull();
      expect(
        redrawSpy,
        'Frame N+1 must skip redrawStage() so first-ever Battle HUD layout/paint never collides with stage canvas draw',
      ).toHaveBeenCalledTimes(0);
      expect(access.stageDirty, 'Frame N+1 must leave stageDirty=true for Frame N+2').toBe(true);

      // Frame N+2 (~600.12ms): warm stage redraw resumes immediately alongside compositor-only opacity fade
      redrawSpy.mockClear();
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(redrawSpy, 'Frame N+2 must resume warm stage redraw').toHaveBeenCalledTimes(1);
      expect(bindingBar!.hidden).toBe(false);

      // Finish entrance -> unlocks at exact same 820ms and clears inline opacity/pointerEvents
      let guard = 0;
      while (access.battleEntrance.isActive() && guard < 60) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
        guard += 1;
      }
      expect(access.battleEntrance.isActive()).toBe(false);
      expect(bindingBar!.hidden).toBe(false);
      expect(bindingBar!.style.opacity).toBe('');
      expect(bindingBar!.style.pointerEvents).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('handles direct explore->arrive dt jumps, reduced-motion wipeMidMs reveal, mid-split skipBattleEntrance(), and headless non-live sync fallback', () => {
    const env = installTestEnv('?new=1&seed=12012');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;
    phaserMockState.canvas = {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      getBoundingClientRect: () => makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height),
    };

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      const { preState, triggerDir } = findEncounterApproach(3);
      const bindingBar = env.host.querySelector('.nc-binding-bar')!;

      // (a) Reduced-motion wipeMidMs (230ms) flips explore->battle WITH hudAlpha > 0.01 on the exact same tick:
      // Frame N syncs HUD at battleHudAlpha=0 (keeping bindingBar hidden) + draws cold stage;
      // Frame N+1 reveals bindingBar ALONE (skipping redrawStage); Frame N+2 resumes warm redraw!
      access.reducedMotion = true;
      access.runState = preState;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir: triggerDir });
      expect(access.battleEntrance.getSnapshot().mode).toBe('reduced');
      let clockMs = 2000;
      for (let f = 1; f <= 13; f += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
      }
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
      expect(bindingBar.hidden).toBe(true);

      const redrawSpy = vi.spyOn(access, 'redrawStage');
      redrawSpy.mockClear();
      // Frame N (~233.38ms): crosses wipeMidMs=230 -> renderScene flips explore->battle & hudAlpha > 0.01!
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('battle');
      expect(access.battleEntrance.getSnapshot().hudAlpha).toBeGreaterThan(0.01);
      expect(redrawSpy, 'reduced wipeMidMs Frame N must draw cold battle stage').toHaveBeenCalledTimes(1);
      expect(
        bindingBar.hidden,
        'reduced wipeMidMs Frame N must keep bindingBar hidden (syncHudPresentation(0))',
      ).toBe(true);

      // Frame N+1 (~250.05ms): reveals bindingBar ALONE and skips redrawStage
      redrawSpy.mockClear();
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(bindingBar.hidden, 'reduced Frame N+1 must reveal bindingBar').toBe(false);
      expect(redrawSpy, 'reduced Frame N+1 must skip redrawStage').toHaveBeenCalledTimes(0);

      // (a2) Mid-split skipBattleEntrance() right after Frame N immediately reveals HUD at alpha=1 and flushes feedback!
      access.reducedMotion = false;
      access.runState = preState;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir: triggerDir });
      access.pendingBattleStartFeedback = {
        state: access.runState!,
        vm: access.currentVm,
        prevBattleView: null,
      };
      for (let f = 1; f <= 34; f += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
      }
      expect(access.battleEntrance.getSnapshot().phase).toBe('arrive');
      expect(bindingBar.hidden, 'normal Frame N keeps bindingBar hidden before Frame N+1').toBe(true);
      expect(access.pendingBattleStartFeedback).not.toBeNull();

      // Player skips entrance right between Frame N and Frame N+1 -> immediate full reveal + feedback flush
      access.skipBattleEntrance();
      expect(access.battleEntrance.isActive()).toBe(false);
      expect(bindingBar.hidden).toBe(false);
      expect(access.lastSyncedBattleHudAlpha).toBe(1);
      expect(access.pendingBattleStartFeedback).toBeNull();

      // (b) Headless non-live mode (loopRunning = false): stays 100% synchronous on wipe->arrive frame
      phaserMockState.loopRunning = false;
      access.runState = preState;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir: triggerDir });
      access.pendingBattleStartFeedback = {
        state: access.runState!,
        vm: access.currentVm,
        prevBattleView: null,
      };
      clockMs = 6000;
      for (let f = 1; f <= 33; f += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
      }
      redrawSpy.mockClear();
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(access.battleEntrance.getSnapshot().phase).toBe('arrive');
      expect(bindingBar.hidden, 'headless non-live mode reveals HUD synchronously').toBe(false);
      expect(access.pendingBattleStartFeedback, 'headless non-live mode flushes feedback synchronously').toBeNull();
      expect(redrawSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('[R123-1][P1] suppresses synergy-bounds rAF queueing on Frame N and blocks synchronous redrawStage() in flushBattleRelicSynergyHudBoundsRefresh while battleEntrance is active', () => {
    const env = installTestEnv('?new=1&seed=12301');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      const { preState, triggerDir } = findEncounterApproach(3);

      let hudRectCalls = 0;
      let curHudRect = makeDomRect(910, 62, 332, 144);
      const synergyHudEl =
        env.host.querySelector('.nc-relic-synergy-hud') ??
        (() => {
          const el = new FakeElement('div');
          el.className = 'nc-relic-synergy-hud';
          env.host.appendChild(el);
          return el;
        })();
      synergyHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return curHudRect;
      };
      phaserMockState.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height),
      };

      // Use reduced motion so wipeMidMs (230ms) hits needsFullHudSync -> syncHudPresentation(0) on Frame N!
      access.reducedMotion = true;
      access.runState = preState;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir: triggerDir });
      // Activate the synergy HUD compat attr after dispatch's refreshViewModel() so resolveBattleRelicSynergyHudBounds() measures it.
      synergyHudEl.setAttribute('data-relic-synergy-hud', 'active');

      let clockMs = 1000;
      for (let f = 1; f <= 13; f += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
      }
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');

      // Seed a pre-existing queued synergy-bounds rAF right before Frame N to verify Frame N cancels it too!
      access.battleSynergyHudBoundsDirty = true;
      access.hasResolvedBattleSynergyHudBounds = true;
      access.scheduleBattleRelicSynergyHudBoundsRefresh();
      expect(access.battleSynergyHudBoundsRafId).not.toBeNull();
      env.pendingRafs.clear();

      // Frame N (~233.38ms): enters battle with deferred HUD reveal -> syncHudPresentation(0) + redrawStage().
      // MUST NOT leave any synergy-bounds rAF queued to fire on Frame N+1!
      const redrawSpy = vi.spyOn(access, 'redrawStage');
      redrawSpy.mockClear();
      hudRectCalls = 0;
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(access.pendingBattleEntranceHudReveal).toBe(true);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(
        access.battleSynergyHudBoundsRafId,
        'Frame N must NOT leave a synergy-bounds rAF queued for Frame N+1',
      ).toBeNull();
      expect(
        env.pendingRafs.size,
        'Frame N must queue 0 synergy-bounds rAFs while pendingBattleEntranceHudReveal is true',
      ).toBe(0);

      // Frame N+1 (~250.05ms): reveals Battle HUD, skips redrawStage(), AND re-arms synergy-bounds rAF for Frame N+2!
      redrawSpy.mockClear();
      clockMs += 16.67;
      access.update(clockMs, 16.67);
      expect(redrawSpy, 'Frame N+1 must skip redrawStage()').toHaveBeenCalledTimes(0);
      expect(hudRectCalls, 'Frame N+1 update() must perform 0 sync getBoundingClientRect() calls').toBe(0);
      expect(
        access.battleSynergyHudBoundsRafId,
        'Frame N+1 must re-arm synergy-bounds rAF for Frame N+2 once HUD reveal finishes',
      ).not.toBeNull();

      // Frame N+2 rAF flush while battleEntrance is still active: reads fresh bounds ONCE,
      // marks stageDirty=true, and MUST NOT call redrawStage() synchronously during active battleEntrance!
      redrawSpy.mockClear();
      access.stageDirty = false;
      env.flushAllRafs();
      expect(hudRectCalls).toBe(1);
      expect(access.stageDirty).toBe(true);
      expect(
        redrawSpy,
        'flushBattleRelicSynergyHudBoundsRefresh(true) must NOT synchronously redrawStage() while battleEntrance.isActive()',
      ).toHaveBeenCalledTimes(0);

      // Once battleEntrance finishes, flushBattleRelicSynergyHudBoundsRefresh(true) on a rect change redraws cleanly!
      access.battleEntrance.reset();
      curHudRect = makeDomRect(900, 66, 340, 150);
      access.battleSynergyHudBoundsDirty = true;
      redrawSpy.mockClear();
      access.flushBattleRelicSynergyHudBoundsRefresh(true);
      expect(hudRectCalls).toBe(2);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R119-3][R123-4][P2] Zero Write->Read FSL in resolveCodexButtonCanvasPos()
// =============================================================================

describe('[R119-3][R123-4][P2] resolveCodexButtonCanvasPos avoids synchronous Write->Read FSL after resize & hud applyMinimapResize', () => {
  it('invalidates on window/Scale RESIZE without queueing a trailing rAF after hud.ts applyMinimapResize(), performs 0 sync reads during bind_success VFX, and resolves in Phase 1 pre-write on next update()', () => {
    const env = installTestEnv('?new=1&seed=12021');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      let btnRectCalls = 0;
      let canvasRectCalls = 0;
      let curBtnRect = makeDomRect(1080, 12, 92, 28);
      let curCanvasRect = makeDomRect(0, 0, 1280, 720);

      const codexBtn = env.host.querySelector('.nc-codex-btn')!;
      expect(codexBtn, 'mounted HUD must contain .nc-codex-btn').not.toBeNull();
      codexBtn.getBoundingClientRect = () => {
        btnRectCalls += 1;
        return curBtnRect;
      };
      phaserMockState.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return curCanvasRect;
        },
      };

      // Initial pure-read resolve caches exact coordinates (center: x=1126, y=26)
      access.cachedCodexButtonPos = null;
      const initialPos = access.resolveCodexButtonCanvasPos();
      expect(initialPos).toEqual({ x: 1126, y: 26 });
      expect(access.cachedCodexButtonPos).toEqual({ x: 1126, y: 26 });
      expect(btnRectCalls).toBe(1);
      expect(canvasRectCalls).toBe(1);

      // Resize invalidates cache WITHOUT queueing a trailing codexButtonPosRaf after hud.ts's resize rAF!
      env.pendingRafs.clear();
      btnRectCalls = 0;
      canvasRectCalls = 0;
      curCanvasRect = makeDomRect(100, 50, 640, 360);
      curBtnRect = makeDomRect(600, 62, 46, 14); // center (623, 69) -> canvas (1046, 38)
      env.dispatchWindowResize();

      expect(access.cachedCodexButtonPos).toBeNull();
      expect(btnRectCalls, 'resize handler must not call getBoundingClientRect synchronously').toBe(0);
      expect(canvasRectCalls, 'resize handler must not call canvas.getBoundingClientRect synchronously').toBe(0);

      // Flush hud.ts's resize rAF (applyMinimapResize DOM writes): MUST execute 0 trailing codex button DOM reads (0 Write->Read FSL!)
      env.flushAllRafs();
      expect(
        btnRectCalls,
        'flushing window resize rAFs (hud.ts applyMinimapResize) must NOT trigger trailing codexButtonPos getBoundingClientRect() Write->Read FSL',
      ).toBe(0);
      expect(
        canvasRectCalls,
        'flushing window resize rAFs must NOT trigger trailing canvas getBoundingClientRect() Write->Read FSL',
      ).toBe(0);
      expect(access.cachedCodexButtonPos).toBeNull();

      // Trigger bind_success VFX BEFORE next update() (simulates DOM-write phase right after hud.update):
      // MUST perform ZERO sync getBoundingClientRect() calls (0 FSL!) and still pass a valid fallback pos!
      const vfxTriggerSpy = vi.spyOn(access.vfx, 'trigger');
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const foeId = previewBattle.foes[0]!.instanceId;
      const allyId = previewBattle.allies[0]!.instanceId;
      const bindSuccessEv: BattleEventView = {
        id: 'ev_bind_ok',
        turn: 1,
        kind: 'bind_success',
        sourceId: allyId,
        targetId: foeId,
        value: null,
        effectiveness: null,
        label: '结契成功',
      };
      const emptyPos = new Map<string, Point2D>();
      const emptyElem = new Map<string, string>();
      access.triggerBattleEventFeedback(
        bindSuccessEv,
        previewBattle,
        emptyPos,
        emptyPos,
        emptyPos,
        emptyElem,
        true,
      );

      expect(
        btnRectCalls,
        'bind_success VFX during live rAF write phase must perform 0 sync codex button getBoundingClientRect() calls',
      ).toBe(0);
      expect(
        canvasRectCalls,
        'bind_success VFX during live rAF write phase must perform 0 sync canvas getBoundingClientRect() calls',
      ).toBe(0);
      expect(vfxTriggerSpy).toHaveBeenCalledTimes(1);
      const firstCallOpts = vfxTriggerSpy.mock.calls[0]?.[1] as { codexButtonPos?: Point2D } | undefined;
      expect(firstCallOpts?.codexButtonPos).toEqual({ x: 1126, y: 26 });

      // Next frame update(): Phase 1 pre-write measures ONCE BEFORE any HUD DOM write and caches exact post-resize coords!
      const callOrder: string[] = [];
      const origHudUpdate = access.hud!.update.bind(access.hud!);
      vi.spyOn(access.hud!, 'update').mockImplementation((vm, opts) => {
        callOrder.push('hudWrite');
        origHudUpdate(vm, opts);
      });
      codexBtn.getBoundingClientRect = () => {
        btnRectCalls += 1;
        callOrder.push('codexRectRead');
        return curBtnRect;
      };
      access.update(2000, 16.67);
      expect(btnRectCalls).toBe(1);
      expect(canvasRectCalls).toBe(1);
      expect(access.cachedCodexButtonPos).toEqual({ x: 1046, y: 38 });
      const readIdx = callOrder.indexOf('codexRectRead');
      const writeIdx = callOrder.indexOf('hudWrite');
      expect(readIdx).toBe(0);
      if (writeIdx >= 0) {
        expect(readIdx).toBeLessThan(writeIdx);
      }

      // Next bind_success VFX uses fresh exact post-resize cache with 0 DOM reads
      btnRectCalls = 0;
      canvasRectCalls = 0;
      vfxTriggerSpy.mockClear();
      access.triggerBattleEventFeedback(
        bindSuccessEv,
        previewBattle,
        emptyPos,
        emptyPos,
        emptyPos,
        emptyElem,
        true,
      );
      expect(btnRectCalls).toBe(0);
      expect(canvasRectCalls).toBe(0);
      const secondCallOpts = vfxTriggerSpy.mock.calls[0]?.[1] as { codexButtonPos?: Point2D } | undefined;
      expect(secondCallOpts?.codexButtonPos).toEqual({ x: 1046, y: 38 });

      // Phaser.Scale.Events.RESIZE ALSO invalidates with 0 sync reads and resolves cleanly on next update() Phase 1
      const scaleResizeFns = [...(phaserMockState.scaleListeners.get('resize') ?? [])];
      expect(scaleResizeFns.length).toBe(1);
      curCanvasRect = makeDomRect(0, 0, 1280, 720);
      curBtnRect = makeDomRect(1100, 10, 80, 20); // center (1140, 20)
      env.pendingRafs.clear();
      for (const fn of scaleResizeFns) {
        fn();
      }
      expect(access.cachedCodexButtonPos).toBeNull();
      expect(btnRectCalls).toBe(0);
      expect(env.pendingRafs.size, 'Phaser Scale RESIZE must NOT queue a trailing standalone rAF').toBe(0);
      access.update(2016.67, 16.67);
      expect(access.cachedCodexButtonPos).toEqual({ x: 1140, y: 20 });
    } finally {
      scene.dispose();
    }

    // Bare Object.create(ExploreScene.prototype) safety
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR120Access;
    expect(() => bareStub.resolveCodexButtonCanvasPos(true)).not.toThrow();
    expect(bareStub.resolveCodexButtonCanvasPos(true)).toEqual({ x: 1096, y: 24 });
    expect(() => bareStub.resolveCodexButtonCanvasPos(false)).not.toThrow();
    expect(bareStub.resolveCodexButtonCanvasPos(false)).toEqual({ x: 1096, y: 24 });
  });
});

// =============================================================================
// 3. [R119-4][P2] Failed Save Dirty Flag Restore & Floor-Descend Meta Re-Arm
// =============================================================================

describe('[R119-4][P2] Failed save restores dirty flags for pagehide/cleanup retry without retry storms & floor-descend re-arms deferred meta save', () => {
  it('restores metaSaveDirty and runSaveDirty when debounced or silent writes fail, avoids infinite retry loops, and retries cleanly on cleanup/pagehide once storage recovers', () => {
    vi.useFakeTimers();
    const env = installTestEnv('?new=1&seed=12031');
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene() as unknown as ExploreSceneR120Access;
    try {
      const baseRun = createRun(12031, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      scene.runState = baseRun;
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = true;
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 2,
        codex: baseRun.codex,
      };
      scene.runSaveDirty = false;
      scene.metaSaveDirty = false;

      // 1. Storage throws QuotaExceededError during debounced meta & run saves:
      env.throwOnSetItem = true;
      env.setItemCalls.length = 0;

      scene.scheduleDebouncedMetaSave();
      scene.scheduleDebouncedRunSave();
      vi.advanceTimersByTime(400);

      expect(scene.saveWriteFailed).toBe(true);
      expect(
        scene.metaSaveDirty,
        'failed debounced meta save MUST restore metaSaveDirty=true for pagehide/cleanup retry',
      ).toBe(true);
      expect(
        scene.runSaveDirty,
        'failed debounced run save MUST restore runSaveDirty=true for pagehide/cleanup retry',
      ).toBe(true);
      expect(scene.pendingMetaSaveTimer, 'failed debounced meta save must not self-rearm tight loop').toBeNull();
      expect(scene.pendingRunSaveTimer, 'failed debounced run save must not self-rearm tight loop').toBeNull();

      // Advance 3 full seconds -> ZERO infinite retry storm!
      const callsAfterFirstFailure = env.setItemCalls.length;
      vi.advanceTimersByTime(3000);
      expect(env.setItemCalls.length, 'must NOT trigger tight-loop timer retries after failure').toBe(
        callsAfterFirstFailure,
      );

      // 2. If flushSaveSilently() or flushSaveManually() ALSO fail, dirty flags stay true!
      scene.flushSaveSilently();
      expect(scene.saveWriteFailed).toBe(true);
      expect(scene.metaSaveDirty, 'failed flushSaveSilently must keep metaSaveDirty=true').toBe(true);
      expect(scene.runSaveDirty, 'failed flushSaveSilently must keep runSaveDirty=true').toBe(true);

      scene.flushSaveManually();
      expect(scene.saveWriteFailed).toBe(true);
      expect(scene.metaSaveDirty, 'failed flushSaveManually must keep metaSaveDirty=true').toBe(true);
      expect(scene.runSaveDirty, 'failed flushSaveManually must keep runSaveDirty=true').toBe(true);

      // 2b. Terminal tryClearRunSave() failure inside scheduleDebouncedRunSave() ALSO restores runSaveDirty=true!
      const savedRun = scene.runState;
      scene.runState = { ...savedRun, phase: 'gameover' };
      env.throwOnRemoveItem = true;
      scene.runSaveDirty = false;
      scene.scheduleDebouncedRunSave();
      vi.advanceTimersByTime(400);
      expect(scene.runSaveDirty, 'failed terminal clearRunSave must restore runSaveDirty=true').toBe(true);
      env.throwOnRemoveItem = false;
      scene.runState = savedRun;

      // 3. Storage recovers -> cleanup (teardownResources) sees dirty flags and retries cleanly!
      env.throwOnSetItem = false;
      env.setItemCalls.length = 0;
      scene.teardownResources(false);

      const persistedKeys = new Set(env.setItemCalls.map((c) => c.key));
      expect(persistedKeys.has(META_STORAGE_KEY), 'cleanup must retry failed meta save').toBe(true);
      expect(persistedKeys.has(RUN_STORAGE_KEY), 'cleanup must retry failed run save').toBe(true);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
      expect(loadMetaSave(undefined, { content: CONTENT_PACK }).status).toBe('ok');
      expect(loadRunSave().status).toBe('ok');
    } finally {
      scene.dispose();
    }
  });

  it('re-arms parked deferred meta-save when floor descend resets an active battleEntrance', () => {
    vi.useFakeTimers();
    const env = installTestEnv('?new=1&seed=12032');
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene() as unknown as ExploreSceneR120Access;
    try {
      const floor1Run = createRun(12032, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      scene.runState = floor1Run;
      scene.isPreview = false;
      scene.persistRun = false;
      scene.persistMeta = true;
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 1,
        codex: floor1Run.codex,
      };
      scene.metaSaveDirty = false;

      // Start an active battle entrance and park a deferred meta-save while entrance is active
      scene.battleEntrance.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 4, y: 4 },
        playerWorldPos: { x: 3, y: 4 },
        seed: 12032,
        floor: 1,
      });
      expect(scene.battleEntrance.isActive()).toBe(true);

      env.setItemCalls.length = 0;
      scene.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);
      // Deferred cleanly while battleEntrance is active
      expect(env.setItemCalls.length).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      // Floor descend resets battleEntrance inside updatePresentationState() (even if nextState.phase is 'battle' or 'explore')
      // -> MUST immediately re-arm deferred meta-save right after battleEntrance.reset()!
      const floor2Run: RunState = {
        ...floor1Run,
        floor: 2,
        phase: 'battle',
        lastEvents: [{ type: 'floor_descended', floor: 2 } as unknown as RunState['lastEvents'][number]],
      };
      scene.runState = floor2Run;
      scene.updatePresentationState({ type: 'move', dir: 'right' }, floor1Run, floor2Run, null);

      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(
        scene.pendingMetaSaveTimer,
        'floor descend battleEntrance.reset() MUST re-arm parked deferred meta-save',
      ).not.toBeNull();

      vi.advanceTimersByTime(360);
      expect(env.setItemCalls.some((c) => c.key === META_STORAGE_KEY)).toBe(true);
      expect(scene.metaSaveDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R120-R2][P1] does NOT trigger an infinite 350ms save-retry & refreshViewModel() storm when storage fails while explore offer modals are open, and still retries cleanly on pagehide/cleanup', () => {
    vi.useFakeTimers();
    const env = installTestEnv('?new=1&seed=12033');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      const baseRun = createRun(12033, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        shrineChoiceMode: true,
        battleRewardMode: true,
      });
      const shrine = baseRun.dungeon.shrines.find((s) => !s.claimed);
      expect(shrine, 'seed must contain at least one unclaimed shrine').toBeDefined();
      const adjDirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
      let modalExploreRun: RunState | null = null;
      for (const c of adjDirs) {
        const sx = shrine!.pos.x + c.dx;
        const sy = shrine!.pos.y + c.dy;
        if (
          sx >= 0 &&
          sy >= 0 &&
          sx < baseRun.dungeon.width &&
          sy < baseRun.dungeon.height &&
          baseRun.dungeon.tiles[sy * baseRun.dungeon.width + sx] !== 'wall' &&
          !baseRun.dungeon.encounters.some((e) => !e.resolved && e.pos.x === sx && e.pos.y === sy)
        ) {
          const adjRun: RunState = {
            ...baseRun,
            dungeon: {
              ...baseRun.dungeon,
              playerPos: { x: sx, y: sy },
              encounters: baseRun.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
            },
          };
          const stepped = step(adjRun, { type: 'move', dir: c.dir }, CONTENT_PACK);
          if (stepped.phase === 'explore' && stepped.pendingShrineOffer != null) {
            modalExploreRun = stepped;
            break;
          }
        }
      }
      expect(modalExploreRun, 'stepping onto unclaimed shrine must produce real pendingShrineOffer').not.toBeNull();
      access.runState = modalExploreRun!;
      access.isPreview = false;
      access.persistRun = true;
      access.persistMeta = true;
      access.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 2,
        codex: modalExploreRun!.codex,
      };
      access.refreshViewModel();
      expect(access.currentVm.shrineOffer, 'test setup must project active shrineOffer modal').not.toBeNull();
      access.runSaveDirty = false;
      access.metaSaveDirty = false;
      access.saveWriteFailed = false;
      expect(access.heldMoveDirs.length).toBe(0);

      env.throwOnSetItem = true;
      env.setItemCalls.length = 0;
      const refreshSpy = vi.spyOn(access, 'refreshViewModel');

      // Schedule both debounced saves and let them fail at +350ms -> calls refreshViewModel() while shrine modal is open!
      access.scheduleDebouncedRunSave();
      access.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);

      expect(access.saveWriteFailed).toBe(true);
      expect(access.runSaveDirty).toBe(true);
      expect(access.metaSaveDirty).toBe(true);
      expect(
        access.pendingRunSaveTimer,
        'failed run save with open explore modal MUST NOT re-arm a 350ms timer loop via refreshViewModel()->clearHeldMovement()',
      ).toBeNull();
      expect(
        access.pendingMetaSaveTimer,
        'failed meta save with open explore modal MUST NOT re-arm a 350ms timer loop via refreshViewModel()->clearHeldMovement()',
      ).toBeNull();

      const writesAfterInitialFailure = env.setItemCalls.length;
      const refreshesAfterInitialFailure = refreshSpy.mock.calls.length;

      // Advance 10 full seconds -> ZERO additional writes & ZERO additional refreshViewModel() calls!
      vi.advanceTimersByTime(10_000);
      expect(env.setItemCalls.length, 'must have 0 retry storm writes over 10s').toBe(
        writesAfterInitialFailure,
      );
      expect(refreshSpy.mock.calls.length, 'must have 0 retry storm refreshViewModel() redraws over 10s').toBe(
        refreshesAfterInitialFailure,
      );

      // Even explicit clearHeldMovement() while failed MUST NOT re-arm timer loop
      access.clearHeldMovement();
      expect(access.pendingRunSaveTimer).toBeNull();
      expect(access.pendingMetaSaveTimer).toBeNull();

      // Recover storage -> pagehide/cleanup still retries BOTH dirty saves cleanly!
      env.throwOnSetItem = false;
      env.setItemCalls.length = 0;
      access.handlePageHide();
      const persistedKeys = new Set(env.setItemCalls.map((c) => c.key));
      expect(persistedKeys.has(RUN_STORAGE_KEY)).toBe(true);
      expect(persistedKeys.has(META_STORAGE_KEY)).toBe(true);
      expect(access.runSaveDirty).toBe(false);
      expect(access.metaSaveDirty).toBe(false);
      expect(access.saveWriteFailed).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R120-R2][P2-1] preserves failed settlement/Base Camp metaSaveDirty across openBaseCampFromSettlement() and retries in flushSaveSilently() without wiping runSaveDirty', () => {
    const env = installTestEnv('?new=1&seed=12034');
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene() as unknown as ExploreSceneR120Access;
    try {
      const baseRun = createRun(12034, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      scene.runState = { ...baseRun, phase: 'gameover' };
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = true;
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 3,
        codex: baseRun.codex,
      };

      // Simulate failed settlement meta write while storage is STILL failing before entering Base Camp
      env.throwOnSetItem = true;
      scene.metaSaveDirty = true;
      scene.runSaveDirty = true;
      scene.saveWriteFailed = true;

      scene.openBaseCampFromSettlement();
      expect(scene.baseCampOpen).toBe(true);
      expect(
        scene.metaSaveDirty,
        'openBaseCampFromSettlement() must NOT wipe metaSaveDirty when storage fails',
      ).toBe(true);

      // While in Base Camp with storage still failing, flushSaveSilently() must attempt meta save,
      // keep metaSaveDirty=true & saveWriteFailed=true, and NOT wipe unflushed runSaveDirty!
      env.throwOnSetItem = true;
      env.setItemCalls.length = 0;
      scene.flushSaveSilently();
      expect(
        env.setItemCalls.some((c) => c.key === META_STORAGE_KEY),
        'flushSaveSilently() during Base Camp must attempt saveMetaProgress()',
      ).toBe(true);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);
      expect(
        scene.runSaveDirty,
        'flushSaveSilently() during Base Camp must NOT wipe unflushed runSaveDirty',
      ).toBe(true);

      // Storage recovers -> Base Camp flushSaveSilently() persists meta cleanly while still leaving unflushed runSaveDirty intact
      env.throwOnSetItem = false;
      env.setItemCalls.length = 0;
      scene.flushSaveSilently();
      expect(env.setItemCalls.some((c) => c.key === META_STORAGE_KEY)).toBe(true);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.runSaveDirty).toBe(true);
      const loaded = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.bestFloor).toBe(3);
      }

      // Also verify Base Camp persistHubMetaIfAllowed failure -> teardownResources retries cleanly!
      scene.runSaveDirty = false;
      env.throwOnSetItem = true;
      scene.persistHubMetaIfAllowed({
        ...scene.metaProgress!,
        bestFloor: 4,
      });
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);

      env.throwOnSetItem = false;
      env.setItemCalls.length = 0;
      scene.teardownResources(false);
      expect(env.setItemCalls.some((c) => c.key === META_STORAGE_KEY)).toBe(true);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
      const loaded2 = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(loaded2.status).toBe('ok');
      if (loaded2.status === 'ok') {
        expect(loaded2.data.bestFloor).toBe(4);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[R120-R2][P2-2] launchHubRun() preserves saveWriteFailed and warning saveNotice when metaWrite fails even if runWrite.ok succeeds', () => {
    const env = installTestEnv('?new=1&seed=12035');
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene() as unknown as ExploreSceneR120Access;
    try {
      const baseRun = createRun(12035, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      scene.runState = baseRun;
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = true;
      scene.openBaseCampOnCreate = false;
      scene.baseCampOpen = false;
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 1,
        codex: baseRun.codex,
      };
      scene.saveWriteFailed = false;
      scene.saveNotice = null;

      // Fail ONLY META_STORAGE_KEY while allowing RUN_STORAGE_KEY to succeed!
      env.throwOnMetaSetItem = true;
      env.setItemCalls.length = 0;

      scene.launchHubRun({ ensureMeta: false });

      expect(env.setItemCalls.some((c) => c.key === META_STORAGE_KEY)).toBe(true);
      expect(env.setItemCalls.some((c) => c.key === RUN_STORAGE_KEY)).toBe(true);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.metaSaveDirty).toBe(true);
      expect(
        scene.saveWriteFailed,
        'launchHubRun() MUST NOT clear saveWriteFailed when metaWrite failed even if runWrite succeeded',
      ).toBe(true);
      const postNotice = scene.saveNotice as { readonly tone: string; readonly text: string } | null;
      expect(
        postNotice?.tone,
        'launchHubRun() MUST preserve warn saveNotice when metaWrite failed',
      ).toBe('warn');

      // Storage recovers -> cleanup retries failed meta save and clears failure state
      env.throwOnMetaSetItem = false;
      env.setItemCalls.length = 0;
      scene.teardownResources(false);
      expect(env.setItemCalls.some((c) => c.key === META_STORAGE_KEY)).toBe(true);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R123-3][P1] keeps metaSaveFailed/runSaveFailed until write.ok, flushes dirty meta on Base Camp/launchHubRun instead of dropping, resets flags across scene restart, syncs boot failure flags, and flushes Base Camp meta in flushSaveManually even when runState === null', () => {
    vi.useFakeTimers();
    const env = installTestEnv('?new=1&seed=12303');
    phaserMockState.nextStageCtx = createMockCanvas2D();
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR120Access;

    try {
      const baseRun = createRun(12303, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      access.runState = baseRun;
      access.isPreview = false;
      access.persistRun = true;
      access.persistMeta = true;
      access.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 2,
        codex: baseRun.codex,
      };
      access.saveWriteFailed = false;
      access.runSaveFailed = false;
      access.metaSaveFailed = false;
      access.saveNotice = null;

      // (a) Failed meta save -> re-scheduling debounced meta save MUST NOT prematurely clear metaSaveFailed
      // before its 350ms write succeeds, so a concurrent run write.ok does NOT wipe saveWriteFailed/saveNotice!
      env.throwOnMetaSetItem = true;
      access.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);
      expect(access.metaSaveFailed).toBe(true);
      expect(access.saveWriteFailed).toBe(true);

      // Re-schedule debounced meta save (pending, not written yet!)
      access.scheduleDebouncedMetaSave();
      expect(
        access.metaSaveFailed,
        'scheduleDebouncedMetaSave() must NOT clear metaSaveFailed before write.ok',
      ).toBe(true);

      // Symmetric check: scheduleDebouncedRunSave() must NOT clear runSaveFailed before write.ok
      access.runSaveFailed = true;
      access.scheduleDebouncedRunSave();
      expect(
        access.runSaveFailed,
        'scheduleDebouncedRunSave() must NOT clear runSaveFailed before write.ok',
      ).toBe(true);
      access.runSaveFailed = false;
      vi.advanceTimersByTime(200); // neither fired yet; schedule run write explicitly via advance after meta reset
      access.scheduleDebouncedMetaSave(); // push meta timer out +350ms while run fires at +150ms
      vi.advanceTimersByTime(200);
      expect(access.runSaveDirty).toBe(false);
      expect(
        access.saveWriteFailed,
        'concurrent run write.ok must NOT wipe saveWriteFailed while prior metaSaveFailed is still unresolved',
      ).toBe(true);
      expect(
        (access.saveNotice as { readonly tone: string } | null)?.tone,
        'concurrent run write.ok must NOT wipe warn saveNotice while metaSaveFailed is still true',
      ).toBe('warn');

      // Now allow meta save and let its 350ms timer succeed -> clears metaSaveFailed & saveWriteFailed cleanly!
      env.throwOnMetaSetItem = false;
      vi.advanceTimersByTime(200);
      expect(access.metaSaveFailed).toBe(false);
      expect(access.saveWriteFailed).toBe(false);
      expect(access.saveNotice).toBeNull();

      // (b) openBaseCampFromSettlement() & launchHubRun() MUST FLUSH pending non-failed dirty meta instead of discarding!
      access.metaProgress = { ...access.metaProgress!, bestFloor: 5 };
      access.scheduleDebouncedMetaSave();
      expect(access.metaSaveDirty).toBe(true);
      expect(access.saveWriteFailed).toBe(false);
      env.setItemCalls.length = 0;
      access.openBaseCampFromSettlement();
      expect(
        env.setItemCalls.some((c) => c.key === META_STORAGE_KEY),
        'openBaseCampFromSettlement() must flush pending metaSaveDirty instead of silently discarding',
      ).toBe(true);
      expect(access.metaSaveDirty).toBe(false);

      access.metaProgress = { ...access.metaProgress!, bestFloor: 6 };
      access.openBaseCampOnCreate = true;
      access.scheduleDebouncedMetaSave();
      expect(access.metaSaveDirty).toBe(true);
      env.setItemCalls.length = 0;
      access.launchHubRun({ ensureMeta: true });
      expect(
        env.setItemCalls.some((c) => c.key === META_STORAGE_KEY),
        'launchHubRun() during Base Camp embark must flush pending metaSaveDirty instead of discarding',
      ).toBe(true);
      expect(access.metaSaveDirty).toBe(false);

      // (c) flushSaveManually() in Base Camp with runState === null MUST flush Base Camp meta (not drop)!
      access.baseCampOpen = true;
      access.runState = null;
      access.metaProgress = { ...access.metaProgress!, bestFloor: 7 };
      access.metaSaveDirty = true;
      env.setItemCalls.length = 0;
      access.flushSaveManually();
      expect(
        env.setItemCalls.some((c) => c.key === META_STORAGE_KEY),
        'flushSaveManually() in Base Camp with runState===null must flush metaProgress',
      ).toBe(true);
      expect(access.metaSaveDirty).toBe(false);
      const loadedMeta = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(loadedMeta.status).toBe('ok');
      if (loadedMeta.status === 'ok') {
        expect(loadedMeta.data.bestFloor).toBe(7);
      }

      // (d) teardownResources + scene restart (create()) resets stale runSaveFailed/metaSaveFailed cleanly!
      access.runState = baseRun;
      access.baseCampOpen = false;
      access.runSaveFailed = true;
      access.metaSaveFailed = true;
      access.runSaveDirty = false;
      access.metaSaveDirty = false;
      access.teardownResources(false);
      expect(access.runSaveFailed, 'teardownResources() must reset runSaveFailed').toBe(false);
      expect(access.metaSaveFailed, 'teardownResources() must reset metaSaveFailed').toBe(false);
    } finally {
      scene.dispose();
    }

    // (e) Boot write failure sets matching runSaveFailed / metaSaveFailed alongside saveWriteFailed,
    // initial create() preserves them, and scene restart (teardown + create()) resets them cleanly!
    const bootEnv = installTestEnv('');
    bootEnv.throwOnSetItem = true;
    phaserMockState.nextStageCtx = createMockCanvas2D();
    const bootSceneRaw = new ExploreScene({
      uiContainer: bootEnv.host as unknown as HTMLElement,
    });
    const bootScene = bootSceneRaw as unknown as ExploreSceneR120Access;
    try {
      expect(bootScene.saveWriteFailed).toBe(true);
      expect(
        bootScene.runSaveFailed || bootScene.metaSaveFailed,
        'boot write failure must set corresponding runSaveFailed/metaSaveFailed flag',
      ).toBe(true);
      // First create() preserves boot write failure flags
      bootSceneRaw.create();
      expect(bootScene.saveWriteFailed).toBe(true);
      expect(bootScene.runSaveFailed || bootScene.metaSaveFailed).toBe(true);
      // Scene restart (shutdown + create()) resets stale latches cleanly
      bootEnv.throwOnSetItem = false;
      bootScene.teardownResources(false);
      bootScene.runSaveFailed = true;
      bootScene.metaSaveFailed = true;
      bootScene.saveWriteFailed = true;
      bootSceneRaw.create();
      expect(bootScene.runSaveFailed, 'restart create() must reset stale runSaveFailed').toBe(false);
      expect(bootScene.metaSaveFailed, 'restart create() must reset stale metaSaveFailed').toBe(false);
      expect(bootScene.saveWriteFailed, 'restart create() must reset stale saveWriteFailed').toBe(false);
    } finally {
      bootSceneRaw.dispose();
    }
  });
});

// =============================================================================
// 4. ExploreScene.ts Protected Anchors, R63 Pact Anchor & Zero Forbidden Terms
// =============================================================================

describe('ExploreScene protected anchors and zero forbidden terms', () => {
  it('preserves all 14 ExploreScene protected anchors, R63 pactReplaceModal.open anchor, and zero forbidden terms', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(sceneSrc)).toBeNull();

    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('chronicleModal?.destroy()');

    // Strictly ONE (?<!\bslot)\.width = 0 and (?<!\bslot)\.height = 0 via zeroCanvasSafe
    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g)).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g)).toHaveLength(1);

    // R63 pactReplaceModal.open({ anchor
    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    const openSlice = sceneSrc.slice(Math.max(0, openIdx - 600), openIdx + 450);
    expect(openSlice).toContain('targetAlreadyInCodex');
    expect(openSlice).toContain('this.currentVm.codex.entries');
  });
});
