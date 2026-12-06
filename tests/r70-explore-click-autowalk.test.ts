import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

interface MockInputListener {
  readonly event: string;
  readonly fn: (...args: unknown[]) => void;
}

const mockInputListeners: MockInputListener[] = [];
const mockCanvasStyle: { cursor: string } = { cursor: '' };
const mockCanvasObj = {
  style: mockCanvasStyle,
  parentElement: null as unknown,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => phaserTexturesState.nextCtx,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: (event: string, fn: (...args: unknown[]) => void) => {
          mockInputListeners.push({ event, fn });
        },
        off: (event: string, fn: (...args: unknown[]) => void) => {
          for (let i = mockInputListeners.length - 1; i >= 0; i -= 1) {
            const entry = mockInputListeners[i];
            if (entry && entry.event === event && entry.fn === fn) {
              mockInputListeners.splice(i, 1);
            }
          }
        },
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: mockCanvasObj };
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { disposeTileCaches, type DungeonRenderView } from '../src/render/tiles';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type Room,
  type RunState,
  type TileKind,
  type TrapNode,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless Canvas & DOM Harness
// =============================================================================

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFinite: string[];
  readonly strokeCount: () => number;
  readonly fillCount: () => number;
  readonly arcCount: () => number;
  readonly reset: () => void;
}

function createCanvasSpyCtx(): SpyCtxHandle {
  const nonFinite: string[] = [];
  let strokes = 0;
  let fills = 0;
  let arcs = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let lineDash: number[] = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };
  const noop = () => {};
  const grad = { addColorStop: noop };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) =>
      check('setTransform', [a, b, c, d, e, f]),
    translate: (x: number, y: number) => check('translate', [x, y]),
    scale: (x: number, y: number) => check('scale', [x, y]),
    rotate: (a: number) => check('rotate', [a]),
    setLineDash: (segs: number[]) => {
      lineDash = Array.isArray(segs) ? [...segs] : [];
    },
    getLineDash: () => [...lineDash],
    beginPath: noop,
    closePath: noop,
    moveTo: (x: number, y: number) => check('moveTo', [x, y]),
    lineTo: (x: number, y: number) => check('lineTo', [x, y]),
    quadraticCurveTo: (a: number, b: number, c: number, d: number) => check('qCurve', [a, b, c, d]),
    bezierCurveTo: (a: number, b: number, c: number, d: number, e: number, f: number) =>
      check('bCurve', [a, b, c, d, e, f]),
    rect: (x: number, y: number, w: number, h: number) => check('rect', [x, y, w, h]),
    roundRect: (x: number, y: number, w: number, h: number) => check('roundRect', [x, y, w, h]),
    arc: (x: number, y: number, r: number, s: number, e: number) => {
      arcs += 1;
      check('arc', [x, y, r, s, e]);
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) =>
      check('ellipse', [x, y, rx, ry, rot, s, e]),
    clip: noop,
    fill: () => {
      fills += 1;
    },
    stroke: () => {
      strokes += 1;
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      fills += 1;
      check('fillRect', [x, y, w, h]);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      strokes += 1;
      check('strokeRect', [x, y, w, h]);
    },
    clearRect: (x: number, y: number, w: number, h: number) => check('clearRect', [x, y, w, h]),
    fillText: (_t: string, x: number, y: number) => check('fillText', [x, y]),
    strokeText: (_t: string, x: number, y: number) => check('strokeText', [x, y]),
    measureText: (t: string) => ({ width: t.length * 7 }),
    drawImage: (_img: unknown, ...args: number[]) => check('drawImage', args),
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      check('createLinearGradient', [x0, y0, x1, y1]);
      return grad;
    },
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
      check('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return grad;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    nonFinite,
    strokeCount: () => strokes,
    fillCount: () => fills,
    arcCount: () => arcs,
    reset: () => {
      nonFinite.length = 0;
      strokes = 0;
      fills = 0;
      arcs = 0;
    },
  };
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private canvasSpy: SpyCtxHandle | null = null;
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(): CanvasRenderingContext2D {
    if (this.canvasSpy === null) {
      this.canvasSpy = createCanvasSpyCtx();
    }
    return this.canvasSpy.ctx;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: { visibilityState: string };
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly fireWindowEvent: (type: string, event: unknown) => void;
  readonly fireDocumentEvent: (type: string, event: unknown) => void;
  readonly restore: () => void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeEnv: InstalledEnv | null = null;

function installFakeEnv(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = null;
  mockInputListeners.length = 0;
  mockCanvasStyle.cursor = '';

  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const storageApi = {
    get length() {
      return storage.size;
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  } as Storage;

  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: host,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      documentListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = documentListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) documentListeners.splice(idx, 1);
    },
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=7001&sanctuary=1&vault=1&altar=1&eliteTrial=1&secretRoom=1&trap=1' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: Boolean(options?.reducedMotion) && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  return {
    host,
    doc,
    windowListeners,
    documentListeners,
    fireWindowEvent(type: string, event: unknown) {
      for (const entry of [...windowListeners]) {
        if (entry.type === type) entry.listener(event);
      }
    },
    fireDocumentEvent(type: string, event: unknown) {
      for (const entry of [...documentListeners]) {
        if (entry.type === type) entry.listener(event);
      }
    },
    restore() {
      phaserTexturesState.exists = false;
      phaserTexturesState.nextCtx = null;
      mockInputListeners.length = 0;
      mockCanvasStyle.cursor = '';
      disposeTileCaches();
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function computeTileCenterInViewport(
  view: DungeonRenderView,
  tileX: number,
  tileY: number,
): { readonly x: number; readonly y: number; readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / view.width, (VIEWPORT.height * 0.76) / view.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (view.playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (view.playerY + 0.5) * tileSize);
  return {
    x: originX + (tileX + 0.5) * tileSize,
    y: originY + (tileY + 0.5) * tileSize,
    tileSize,
    originX,
    originY,
  };
}

function buildControlledRunState(options?: {
  readonly width?: number;
  readonly height?: number;
  readonly playerPos?: Point;
  readonly walls?: readonly Point[];
  readonly unexplored?: readonly Point[];
  readonly stairsPos?: Point;
  readonly stairsUnlocked?: boolean;
  readonly traps?: readonly TrapNode[];
  readonly encounters?: readonly EncounterNode[];
  readonly shrines?: DungeonFloor['shrines'];
  readonly sanctuaries?: DungeonFloor['sanctuaries'];
  readonly vaults?: DungeonFloor['vaults'];
  readonly altars?: DungeonFloor['altars'];
  readonly eliteTrials?: DungeonFloor['eliteTrials'];
  readonly allExplored?: boolean;
}): RunState {
  const base = createRun(7001, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    trapMode: true,
  });
  const width = options?.width ?? 11;
  const height = options?.height ?? 9;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (let y = 1; y <= height - 2; y += 1) {
    for (let x = 1; x <= width - 2; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  for (const w of options?.walls ?? []) {
    tiles[w.y * width + w.x] = 'wall';
  }
  const stairsPos = options?.stairsPos ?? { x: width - 2, y: height - 2 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  const playerPos = options?.playerPos ?? { x: 1, y: 1 };
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
    kind: 'spawn',
  };

  const floor: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: options?.stairsUnlocked ?? true,
    tiles,
    rooms: [room],
    playerPos,
    stairsPos,
    encounters: options?.encounters ?? [],
    shrines: options?.shrines ?? [],
    sanctuaries: options?.sanctuaries ?? [],
    vaults: options?.vaults ?? [],
    altars: options?.altars ?? [],
    eliteTrials: options?.eliteTrials ?? [],
    traps: options?.traps ?? [],
    secretRooms: [],
    visionRadius: 12,
    visible: new Array(width * height).fill(false),
    explored: new Array(width * height).fill(options?.allExplored ?? true),
  };

  let nextFloor = updateFloorVisibility(floor);
  if (options?.unexplored && options.unexplored.length > 0) {
    const exp = [...nextFloor.explored];
    const vis = [...nextFloor.visible];
    for (const p of options.unexplored) {
      const idx = p.y * width + p.x;
      exp[idx] = false;
      vis[idx] = false;
    }
    nextFloor = { ...nextFloor, explored: exp, visible: vis };
  }

  return {
    ...base,
    phase: 'explore',
    dungeon: nextFloor,
  };
}

type ComputeExploreAutoWalkPathFn = (
  dungeon: {
    readonly width: number;
    readonly height: number;
    readonly tiles: readonly TileKind[];
    readonly explored: readonly boolean[];
    readonly visible?: readonly boolean[] | null;
    readonly playerPos: Point;
    readonly traps?: readonly TrapNode[] | null;
    readonly encounters?: readonly EncounterNode[] | null;
  } | null | undefined,
  targetX: number,
  targetY: number,
  outDirCodes: Uint8Array,
  outStepX?: Int16Array | null,
  outStepY?: Int16Array | null,
  maxSteps?: number,
) => number;

type DirCodeToDirectionFn = (code: number) => Direction | null;

function getComputeExploreAutoWalkPath(): {
  readonly compute: ComputeExploreAutoWalkPathFn;
  readonly codeToDir: DirCodeToDirectionFn;
  readonly maxSteps: number;
} {
  const mod = ExploreSceneModule as unknown as {
    computeExploreAutoWalkPath?: ComputeExploreAutoWalkPathFn;
    exploreAutoWalkDirCodeToDirection?: DirCodeToDirectionFn;
    MAX_EXPLORE_AUTOWALK_STEPS?: number;
  };
  expect(
    typeof mod.computeExploreAutoWalkPath,
    'ExploreScene must export pure zero-GC helper computeExploreAutoWalkPath',
  ).toBe('function');
  expect(
    typeof mod.exploreAutoWalkDirCodeToDirection,
    'ExploreScene must export exploreAutoWalkDirCodeToDirection',
  ).toBe('function');
  expect(typeof mod.MAX_EXPLORE_AUTOWALK_STEPS).toBe('number');
  return {
    compute: mod.computeExploreAutoWalkPath!,
    codeToDir: mod.exploreAutoWalkDirCodeToDirection!,
    maxSteps: mod.MAX_EXPLORE_AUTOWALK_STEPS!,
  };
}

function replayPath(
  start: Point,
  dirCodes: Uint8Array,
  len: number,
  codeToDir: DirCodeToDirectionFn,
): Point[] {
  const pts: Point[] = [];
  let x = start.x;
  let y = start.y;
  for (let i = 0; i < len; i += 1) {
    const dir = codeToDir(dirCodes[i]!);
    if (dir === 'up') y -= 1;
    else if (dir === 'down') y += 1;
    else if (dir === 'left') x -= 1;
    else if (dir === 'right') x += 1;
    else throw new Error(`Invalid dir code: ${String(dirCodes[i])}`);
    pts.push({ x, y });
  }
  return pts;
}

interface ExploreSceneR70Access {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  redrawStage(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  hasActiveExploreAutoWalk(): boolean;
  clearExploreAutoWalkPath(markDirty?: boolean): void;
  clearHeldMovement(): void;
  clearTransientFloorAndBattleRefs(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  baseCampOpen: boolean;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkTargetX: number;
  exploreAutoWalkTargetY: number;
  codexModal: { open(c: UiViewModel['codex']): void; close(): void; isOpen(): boolean } | null;
  chronicleModal: { open(summary: unknown, opts?: unknown): void; close(): void; isOpen(): boolean } | null;
  getCurrentChronicleSummary(): unknown;
  handleStagePointerDown(pointer: {
    x: number;
    y: number;
    button?: number;
    rightButtonDown?: () => boolean;
    event?: { target?: unknown };
  }): void;
}

function mountHeadlessScene(options?: { readonly search?: string; readonly reducedMotion?: boolean }): {
  readonly scene: ExploreSceneR70Access;
  readonly spyCtx: SpyCtxHandle;
  readonly env: InstalledEnv;
} {
  activeEnv = installFakeEnv(options);
  const spyCtx = createCanvasSpyCtx();
  phaserTexturesState.nextCtx = spyCtx.ctx;
  const scene = new ExploreScene({
    uiContainer: activeEnv.host as unknown as HTMLElement,
  }) as unknown as ExploreSceneR70Access;
  scene.create();
  return { scene, spyCtx, env: activeEnv };
}

function makeKeyEvent(code: string, key = code): KeyboardEvent {
  return {
    code,
    key,
    repeat: false,
    defaultPrevented: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: null,
    preventDefault: () => {},
  } as unknown as KeyboardEvent;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Pure Zero-GC BFS Helper: Shortest Path Around Walls & L-Corridors
// =============================================================================

describe('R70 Pure Zero-GC BFS: computeExploreAutoWalkPath', () => {
  it('computes exact shortest cardinal path around an L-corridor / U-wall over discovered tiles and writes coords into pre-allocated typed arrays', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    expect(maxSteps).toBe(128);

    // 7x5 grid with a vertical wall barrier at x=3, y=0..3 forcing detour via y=4
    const width = 7;
    const height = 5;
    const tiles: TileKind[] = new Array(width * height).fill('floor');
    for (let y = 0; y <= 3; y += 1) {
      tiles[y * width + 3] = 'wall';
    }
    const explored = new Array(width * height).fill(true);

    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);

    // From (1, 1) to (5, 1): down 3 -> (1,4), right 4 -> (5,4), up 3 -> (5,1) => 10 steps
    const len = compute(
      { width, height, tiles, explored, playerPos: { x: 1, y: 1 } },
      5,
      1,
      outDirs,
      outX,
      outY,
    );

    expect(len).toBe(10);
    const walked = replayPath({ x: 1, y: 1 }, outDirs, len, codeToDir);
    expect(walked[walked.length - 1]).toEqual({ x: 5, y: 1 });
    for (let i = 0; i < len; i += 1) {
      expect(outX[i]).toBe(walked[i]!.x);
      expect(outY[i]).toBe(walked[i]!.y);
      expect(tiles[walked[i]!.y * width + walked[i]!.x]).not.toBe('wall');
    }

    // Invalid / self-tile / wall / cap exceeded all return 0 cleanly
    expect(compute({ width, height, tiles, explored, playerPos: { x: 1, y: 1 } }, 1, 1, outDirs)).toBe(0);
    expect(compute({ width, height, tiles, explored, playerPos: { x: 1, y: 1 } }, 3, 1, outDirs)).toBe(0);
    expect(compute({ width, height, tiles, explored, playerPos: { x: 1, y: 1 } }, -1, 1, outDirs)).toBe(0);
    expect(compute({ width, height, tiles, explored, playerPos: { x: 1, y: 1 } }, 5, 1, outDirs, outX, outY, 9)).toBe(0);
    expect(compute(null, 5, 1, outDirs)).toBe(0);

    // Grid exceeding initial 4096 scratch capacity resizes cleanly once and finds exact path
    const bigW = 70;
    const bigH = 70;
    const bigTiles: TileKind[] = new Array(bigW * bigH).fill('floor');
    const bigExplored = new Array(bigW * bigH).fill(true);
    const bigLen = compute(
      { width: bigW, height: bigH, tiles: bigTiles, explored: bigExplored, playerPos: { x: 0, y: 0 } },
      60,
      40,
      outDirs,
      outX,
      outY,
    );
    expect(bigLen).toBe(100);
    expect(outX[bigLen - 1]).toBe(60);
    expect(outY[bigLen - 1]).toBe(40);
  });

  it('enforces Fog-of-War honesty: NEVER routes through undiscovered tiles even if shorter, and returns 0 for undiscovered targets', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const width = 7;
    const height = 5;
    const tiles: TileKind[] = new Array(width * height).fill('floor');
    const explored = new Array(width * height).fill(false);

    // Explored upper U-detour around undiscovered center shortcut (2,3)-(3,3)-(4,3)
    // Player at (1, 3), target at (5, 3). Straight line at y=3 is length 4 but UNEXPLORED!
    // Explored corridor goes (1,3)->(1,1)->(5,1)->(5,3) = length 8.
    const discoveredPts: Point[] = [
      { x: 1, y: 3 },
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 5, y: 1 },
      { x: 5, y: 2 },
      { x: 5, y: 3 },
    ];
    for (const p of discoveredPts) {
      explored[p.y * width + p.x] = true;
    }

    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);
    const len = compute(
      { width, height, tiles, explored, playerPos: { x: 1, y: 3 } },
      5,
      3,
      outDirs,
      outX,
      outY,
    );

    expect(len).toBe(8);
    const walked = replayPath({ x: 1, y: 3 }, outDirs, len, codeToDir);
    expect(walked[walked.length - 1]).toEqual({ x: 5, y: 3 });
    for (const step of walked) {
      expect(explored[step.y * width + step.x]).toBe(true);
    }

    // Target itself is undiscovered -> returns 0 (never leaks fog-of-war)
    expect(
      compute({ width, height, tiles, explored, playerPos: { x: 1, y: 3 } }, 3, 3, outDirs, outX, outY),
    ).toBe(0);
  });

  it('avoids intermediate untriggered traps and undefeated encounters while still allowing clicking directly ON them as destination', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const width = 7;
    const height = 5;
    const tiles: TileKind[] = new Array(width * height).fill('floor');
    const explored = new Array(width * height).fill(true);

    const activeTrap: TrapNode = {
      id: 'trap_1',
      pos: { x: 3, y: 2 },
      kind: 'spike_plate',
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const activeEnc: EncounterNode = {
      id: 'enc_1',
      speciesId: 'corrode_moss',
      pos: { x: 4, y: 2 },
      tier: 'common',
      aiState: 'idle',
      aggroRadius: 4,
      resolved: false,
    };

    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);

    // 1. Clicking PAST trap (3,2) & encounter (4,2) from (1,2) to (5,2): must detour around BOTH!
    const detourLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        playerPos: { x: 1, y: 2 },
        traps: [activeTrap],
        encounters: [activeEnc],
      },
      5,
      2,
      outDirs,
      outX,
      outY,
    );
    expect(detourLen).toBe(6); // e.g. up/down 1, right 4, down/up 1
    const detourPts = replayPath({ x: 1, y: 2 }, outDirs, detourLen, codeToDir);
    expect(detourPts[detourPts.length - 1]).toEqual({ x: 5, y: 2 });
    expect(detourPts.some((p) => p.x === 3 && p.y === 2)).toBe(false);
    expect(detourPts.some((p) => p.x === 4 && p.y === 2)).toBe(false);

    // 2. Clicking directly ON the untriggered trap tile (3,2) -> allowed as destination!
    const toTrapLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        playerPos: { x: 1, y: 2 },
        traps: [activeTrap],
        encounters: [activeEnc],
      },
      3,
      2,
      outDirs,
      outX,
      outY,
    );
    expect(toTrapLen).toBe(2);
    expect(replayPath({ x: 1, y: 2 }, outDirs, toTrapLen, codeToDir)).toEqual([
      { x: 2, y: 2 },
      { x: 3, y: 2 },
    ]);

    // 3. Clicking directly ON the undefeated encounter tile (4,2) -> routes around trap (3,2) and lands ON (4,2)!
    const toEncLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        playerPos: { x: 1, y: 2 },
        traps: [activeTrap],
        encounters: [activeEnc],
      },
      4,
      2,
      outDirs,
      outX,
      outY,
    );
    expect(toEncLen).toBe(5); // avoids intermediate trap at (3,2) while landing on target encounter (4,2)
    const toEncPts = replayPath({ x: 1, y: 2 }, outDirs, toEncLen, codeToDir);
    expect(toEncPts[toEncPts.length - 1]).toEqual({ x: 4, y: 2 });
    expect(toEncPts.some((p) => p.x === 3 && p.y === 2)).toBe(false);

    // 4. Triggered/disarmed trap & resolved encounter are traversable straight through (length 4)
    const clearedLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        playerPos: { x: 1, y: 2 },
        traps: [{ ...activeTrap, triggered: true }],
        encounters: [{ ...activeEnc, resolved: true }],
      },
      5,
      2,
      outDirs,
      outX,
      outY,
    );
    expect(clearedLen).toBe(4);

    // 5. Hidden trap (visible: false) does NOT leak its existence by forcing a detour
    const hiddenTrapLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        playerPos: { x: 1, y: 2 },
        traps: [{ ...activeTrap, visible: false }],
        encounters: [],
      },
      5,
      2,
      outDirs,
      outX,
      outY,
    );
    expect(hiddenTrapLen).toBe(4);
  });
});

// =============================================================================
// 2. Headless ExploreScene Integration: Multi-Step Auto-Walk, Cancellation,
//    Zero-Accident Stairs/Landmarks, Fallback, Breadcrumbs & Stub Safety
// =============================================================================

describe('R70 ExploreScene Auto-Walk Integration', () => {
  it('executes multi-step path around a wall at HOLD_MOVE_INTERVAL_SEC cadence, stops cleanly on arrival, and reaches 0 idle redraws', () => {
    const { scene, spyCtx } = mountHeadlessScene({ reducedMotion: true });
    try {
      // Wall at (3, 1), (3, 2), (3, 3): player at (2, 2), target (4, 2) must walk around y=4 -> 6 steps
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 2, y: 2 },
        walls: [
          { x: 3, y: 1 },
          { x: 3, y: 2 },
          { x: 3, y: 3 },
        ],
      });
      scene.refreshViewModel();

      const targetPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: targetPt.x,
        y: targetPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      // Step 0 fired immediately -> player stepped from (2,2) toward detour (2,3)
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.exploreAutoWalkTargetX).toBe(4);
      expect(scene.exploreAutoWalkTargetY).toBe(2);

      // Pump update() at 50ms ticks until arrival (~5 more steps * 140ms = ~700ms -> 20 ticks max)
      let t = 0;
      for (let i = 0; i < 25; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 2 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Flush final step glide + click feedback completely
      for (let i = 0; i < 8; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      // Steady-state reducedMotion idle MUST execute 0 redraws
      spyCtx.reset();
      for (let i = 0; i < 10; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      expect(spyCtx.strokeCount()).toBe(0);
      expect(spyCtx.fillCount()).toBe(0);
      expect(spyCtx.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('gracefully falls back to R68 single-step when clicking an explored tile unreachable via safe BFS', () => {
    const { scene } = mountHeadlessScene();
    try {
      // Narrow 1-tile corridor at y=2 blocked by an active visible trap at (3,2); walls above & below
      const walls: Point[] = [];
      for (let x = 1; x <= 7; x += 1) {
        walls.push({ x, y: 1 }, { x, y: 3 }, { x, y: 4 }, { x, y: 5 });
      }
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 2 },
        walls,
        traps: [
          {
            id: 'bottleneck_trap',
            pos: { x: 3, y: 2 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });
      scene.refreshViewModel();

      // Clicking (5, 2) past the trap in a 1-tile corridor: BFS finds 0 safe path -> falls back to 1 step right to (2, 2)
      const pt = computeTileCenterInViewport(scene.stageDungeonView, 5, 2);
      scene.handleStagePointerDown({
        x: pt.x,
        y: pt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('cancels auto-walk immediately on keyboard press (WASD / Escape), right-click, modal open, floor change, visibility hidden, battle start, trap hit, and playerPos desync', () => {
    const { scene, env } = mountHeadlessScene();
    try {
      const startFreshWalk = () => {
        scene.runState = buildControlledRunState({
          width: 11,
          height: 7,
          playerPos: { x: 1, y: 3 },
        });
        scene.refreshViewModel();
        const pt = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
        scene.handleStagePointerDown({
          x: pt.x,
          y: pt.y,
          button: 0,
          event: { target: mockCanvasObj },
        });
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
        expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      };

      // 1. Escape key cancels immediately
      startFreshWalk();
      env.fireWindowEvent('keydown', makeKeyEvent('Escape', 'Escape'));
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      for (let i = 0; i < 6; i += 1) scene.update(50 * (i + 1), 50);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });

      // 2. WASD key cancels auto-walk and takes manual key step cleanly
      startFreshWalk();
      env.fireWindowEvent('keydown', makeKeyEvent('KeyW', 'w'));
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });
      env.fireWindowEvent('keyup', makeKeyEvent('KeyW', 'w'));
      for (let i = 0; i < 6; i += 1) scene.update(400 + 50 * (i + 1), 50);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });

      // 3. Right-click cancels immediately without moving
      startFreshWalk();
      scene.handleStagePointerDown({
        x: 640,
        y: 360,
        button: 2,
        rightButtonDown: () => true,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      for (let i = 0; i < 6; i += 1) scene.update(800 + 50 * (i + 1), 50);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });

      // 4. Opening codex / chronicle / baseCamp cancels auto-walk
      startFreshWalk();
      scene.codexModal?.open(scene.currentVm.codex);
      scene.update(1200, 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      scene.codexModal?.close();

      startFreshWalk();
      scene.baseCampOpen = true;
      scene.update(1300, 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      scene.baseCampOpen = false;

      // 5. Floor change cancels immediately
      startFreshWalk();
      scene.runState = {
        ...scene.runState!,
        floor: 2,
        dungeon: { ...scene.runState!.dungeon, floorIndex: 2 },
      };
      scene.update(1400, 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });

      // 6. Unexpected playerPos desync (e.g. knockback / teleport) cancels immediately
      startFreshWalk();
      scene.runState = {
        ...scene.runState!,
        dungeon: { ...scene.runState!.dungeon, playerPos: { x: 2, y: 5 } },
      };
      scene.update(1500, 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 5 });

      // 7. visibilitychange hidden cancels immediately
      startFreshWalk();
      env.doc.visibilityState = 'hidden';
      env.fireDocumentEvent('visibilitychange', {});
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      env.doc.visibilityState = 'visible';

      // 8. Battle start cancels immediately (clicking an encounter 3 tiles away)
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'enc_target',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 4, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 1,
            resolved: false,
          },
        ],
      });
      scene.refreshViewModel();
      const encPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: encPt.x,
        y: encPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      let bt = 1600;
      for (let i = 0; i < 15 && scene.runState?.phase === 'explore'; i += 1) {
        bt += 50;
        scene.update(bt, 50);
      }
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Exit battle cleanly via restart so battleEntrance lock is cleared before next explore test
      scene.dispatch({ type: 'restart' });

      // 9. Stepping onto a hidden trap mid-walk triggers trap_triggered and immediately cancels remaining steps
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        traps: [
          {
            id: 'hidden_trap_mid',
            pos: { x: 2, y: 3 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: false,
          },
        ],
      });
      scene.refreshViewModel();
      const farPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
      scene.handleStagePointerDown({
        x: farPt.x,
        y: farPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      for (let i = 0; i < 10; i += 1) scene.update(2500 + 50 * (i + 1), 50);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });

      // 10. Roaming enemy stepping onto next queued intermediate tile cancels auto-walk safely before bumping
      startFreshWalk();
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          encounters: [
            {
              id: 'roam_blocker',
              speciesId: CONTENT_PACK.species[0]!.id,
              pos: { x: 3, y: 3 },
              tier: 'common',
              aiState: 'chasing',
              aggroRadius: 4,
              resolved: false,
            },
          ],
        },
      };
      for (let i = 0; i < 6; i += 1) scene.update(3200 + 50 * (i + 1), 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.runState?.phase).toBe('explore');

      // 11. Re-clicking the exact same active destination re-paths cleanly without duplicating steps
      startFreshWalk();
      // Complete step 0 glide so camera rests cleanly on (2, 3) before re-clicking (8, 3)
      for (let i = 0; i < 2; i += 1) scene.update(3600 + 50 * (i + 1), 50);
      const sameDestPt = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
      scene.handleStagePointerDown({
        x: sameDestPt.x,
        y: sameDestPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      for (let i = 0; i < 25; i += 1) scene.update(3800 + 50 * (i + 1), 50);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 8, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // 12. Clicking an unwalkable distant wall tile while auto-walking cancels immediately
      startFreshWalk();
      const wallPt = computeTileCenterInViewport(scene.stageDungeonView, 0, 0);
      scene.handleStagePointerDown({
        x: wallPt.x,
        y: wallPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('walks onto unlocked stairs cleanly without auto-descending, and stops immediately if stepping onto an active landmark modal', () => {
    const { scene } = mountHeadlessScene();
    try {
      // 1. Unlocked stairs 4 tiles away: arrives cleanly on stairs WITHOUT auto-descending!
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        stairsPos: { x: 5, y: 3 },
        stairsUnlocked: true,
      });
      scene.refreshViewModel();

      const stairsPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: stairsPt.x,
        y: stairsPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      let t = 0;
      for (let i = 0; i < 20; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 3 });
      expect(scene.runState?.floor).toBe(1); // MUST NOT auto-descend!
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Clicking self-tile on stairs afterwards descends cleanly (R68 contract)
      const selfStairsPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: selfStairsPt.x,
        y: selfStairsPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.floor).toBe(2);

      // 2. Stepping onto an active shrine mid-path opens pendingShrineOffer and stops auto-walk immediately!
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        shrines: [{ id: 'mid_shrine', pos: { x: 3, y: 3 }, claimed: false }],
      });
      scene.refreshViewModel();
      const beyondShrinePt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
      scene.handleStagePointerDown({
        x: beyondShrinePt.x,
        y: beyondShrinePt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      for (let i = 0; i < 12; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.runState?.pendingShrineOffer).toBeTruthy();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('remains 100% stub-safe on bare Object.create(ExploreScene.prototype) instances', () => {
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR70Access;
    expect(() => bareStub.hasActiveExploreAutoWalk()).not.toThrow();
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    expect(() => bareStub.clearExploreAutoWalkPath()).not.toThrow();
    expect(() => bareStub.clearExploreAutoWalkPath(false)).not.toThrow();
    expect(() => bareStub.clearTransientFloorAndBattleRefs()).not.toThrow();
    expect(() => bareStub.clearHeldMovement()).not.toThrow();
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
  });

  it('renders subtle zero-GC breadcrumbs cleanly in full motion, reducedMotion, and reducedStimulus, and leaks zero listeners on dispose()', () => {
    const { scene, spyCtx, env } = mountHeadlessScene({ reducedMotion: false });
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 7, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Full motion render with active breadcrumbs
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      expect(spyCtx.arcCount()).toBeGreaterThan(0);
      expect(spyCtx.strokeCount()).toBeGreaterThan(0);

      // Reduced motion render (static muted dots, finite geometry)
      scene.reducedMotion = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      expect(spyCtx.arcCount()).toBeGreaterThan(0);
      expect(spyCtx.strokeCount()).toBeGreaterThan(0);

      // Reduced stimulus render (static muted dots, finite geometry)
      scene.reducedMotion = false;
      scene.reducedStimulus = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      expect(spyCtx.arcCount()).toBeGreaterThan(0);

      // Clearing marks stageDirty and removes active state cleanly
      scene.stageDirty = false;
      scene.clearExploreAutoWalkPath();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.stageDirty).toBe(true);

      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }

    expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    expect(mockInputListeners.length).toBe(0);
    expect(env.windowListeners.length).toBe(0);
    expect(env.documentListeners.length).toBe(0);
  });
});
