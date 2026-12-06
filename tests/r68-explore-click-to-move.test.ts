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
  type DungeonFloor,
  type Input,
  type Point,
  type Room,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless Canvas & DOM Harness (tracks all window/document/input listeners)
// =============================================================================

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFinite: string[];
  readonly strokeCount: () => number;
  readonly reset: () => void;
}

function createCanvasSpyCtx(): SpyCtxHandle {
  const nonFinite: string[] = [];
  let strokes = 0;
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
    arc: (x: number, y: number, r: number, s: number, e: number) => check('arc', [x, y, r, s, e]),
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) =>
      check('ellipse', [x, y, rx, ry, rot, s, e]),
    clip: noop,
    fill: noop,
    stroke: () => {
      strokes += 1;
    },
    fillRect: (x: number, y: number, w: number, h: number) => check('fillRect', [x, y, w, h]),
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
    reset: () => {
      nonFinite.length = 0;
      strokes = 0;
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
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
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
    location: { search: options?.search ?? '?new=1&seed=6801&sanctuary=1&vault=1&altar=1&eliteTrial=1&secretRoom=1' },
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
    windowListeners,
    documentListeners,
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

/**
 * Builds a clean, deterministic 9x7 explore floor for controlled click-to-move tests:
 *  - Interior (1..7, 1..5) is walkable `'floor'` except optional custom wall cells
 *  - Border x=0, x=8, y=0, y=6 are `'wall'`
 *  - Zero enemies by default so clicks test movement & landmarks cleanly without combat rng noise
 */
function buildControlledExploreRunState(options?: {
  readonly playerPos?: Point;
  readonly walls?: readonly Point[];
  readonly stairsPos?: Point;
  readonly stairsUnlocked?: boolean;
  readonly shrines?: DungeonFloor['shrines'];
  readonly sanctuaries?: DungeonFloor['sanctuaries'];
  readonly vaults?: DungeonFloor['vaults'];
  readonly altars?: DungeonFloor['altars'];
  readonly eliteTrials?: DungeonFloor['eliteTrials'];
  readonly secretRooms?: DungeonFloor['secretRooms'];
}): RunState {
  const base = createRun(6801, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
  });
  const width = 9;
  const height = 7;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  for (const w of options?.walls ?? []) {
    tiles[w.y * width + w.x] = 'wall';
  }
  const stairsPos = options?.stairsPos ?? { x: 7, y: 5 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  const playerPos = options?.playerPos ?? { x: 4, y: 3 };
  const room: Room = { id: 0, x: 1, y: 1, width: 7, height: 5, center: { x: 4, y: 3 }, kind: 'spawn' };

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
    encounters: [],
    shrines: options?.shrines ?? [],
    sanctuaries: options?.sanctuaries ?? [],
    vaults: options?.vaults ?? [],
    altars: options?.altars ?? [],
    eliteTrials: options?.eliteTrials ?? [],
    traps: [],
    secretRooms: options?.secretRooms ?? [],
    visionRadius: 8,
    visible: new Array(width * height).fill(false),
    explored: new Array(width * height).fill(false),
  };

  return {
    ...base,
    phase: 'explore',
    dungeon: updateFloorVisibility(floor),
  };
}

type ResolveExploreClickActionFn = (params: {
  readonly stageX: number;
  readonly stageY: number;
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
  readonly dungeon: {
    readonly width: number;
    readonly height: number;
    readonly tiles: readonly TileKind[];
    readonly playerPos: Point;
    readonly stairsPos?: Point | null;
    readonly stairsUnlocked?: boolean;
    readonly shrines?: DungeonFloor['shrines'] | null;
    readonly sanctuaries?: DungeonFloor['sanctuaries'] | null;
    readonly vaults?: DungeonFloor['vaults'] | null;
    readonly altars?: DungeonFloor['altars'] | null;
    readonly eliteTrials?: DungeonFloor['eliteTrials'] | null;
    readonly secretRooms?: DungeonFloor['secretRooms'] | null;
    readonly visible?: readonly boolean[] | null;
    readonly explored?: readonly boolean[] | null;
  } | null | undefined;
  readonly canAct: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
}) => Input | null;

function getResolveExploreClickAction(): ResolveExploreClickActionFn {
  const fn = (
    ExploreSceneModule as unknown as {
      resolveExploreClickAction?: ResolveExploreClickActionFn;
    }
  ).resolveExploreClickAction;
  expect(typeof fn, 'ExploreScene must export pure helper resolveExploreClickAction').toBe('function');
  return fn!;
}

interface ExploreSceneR68Access {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  redrawStage(): void;
  dispatch(input: Input): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroRemainingSec: number;
  baseCampOpen: boolean;
  secretRevealBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  clickTileFeedbackX: number;
  clickTileFeedbackY: number;
  clickTileFeedbackRemainingSec: number;
  clickTileFeedbackDurationSec: number;
  codexModal: { open(c: UiViewModel['codex']): void; close(): void; isOpen(): boolean } | null;
  chronicleModal: { open(summary: unknown, opts?: unknown): void; close(): void; isOpen(): boolean } | null;
  pactReplaceModal: { isOpen(): boolean } | null;
  settlementOverlay: { isOpen(): boolean } | null;
  getCurrentChronicleSummary(): unknown;
  handleStagePointerMove(pointer: { x: number; y: number; event?: { target?: unknown } }): void;
  handleStagePointerDown(pointer: {
    x: number;
    y: number;
    button?: number;
    rightButtonDown?: () => boolean;
    event?: { target?: unknown };
  }): void;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Pure Helper Tests: resolveExploreClickAction
// =============================================================================

describe('R68 Pure Helper: resolveExploreClickAction', () => {
  const tileSize = 56;
  const originX = 120;
  const originY = 80;
  const tileCenter = (tx: number, ty: number) => ({
    stageX: originX + (tx + 0.5) * tileSize,
    stageY: originY + (ty + 0.5) * tileSize,
  });

  function makeGrid(width: number, height: number, wallCoords: readonly Point[] = []): TileKind[] {
    const tiles: TileKind[] = new Array(width * height).fill('floor');
    for (const p of wallCoords) {
      tiles[p.y * width + p.x] = 'wall';
    }
    return tiles;
  }

  it('resolves all 4 adjacent cardinal clicks to exact move directions', () => {
    const resolve = getResolveExploreClickAction();
    const dungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7),
      playerPos: { x: 3, y: 3 },
      stairsPos: { x: 6, y: 6 },
      stairsUnlocked: false,
    };

    expect(resolve({ ...tileCenter(4, 3), tileSize, originX, originY, dungeon, canAct: true })).toEqual({
      type: 'move',
      dir: 'right',
    });
    expect(resolve({ ...tileCenter(2, 3), tileSize, originX, originY, dungeon, canAct: true })).toEqual({
      type: 'move',
      dir: 'left',
    });
    expect(resolve({ ...tileCenter(3, 4), tileSize, originX, originY, dungeon, canAct: true })).toEqual({
      type: 'move',
      dir: 'down',
    });
    expect(resolve({ ...tileCenter(3, 2), tileSize, originX, originY, dungeon, canAct: true })).toEqual({
      type: 'move',
      dir: 'up',
    });
  });

  it('handles diagonal clicks with primary walkability and smooth wall-corner secondary fallback', () => {
    const resolve = getResolveExploreClickAction();

    // Case 1: primary (right) is blocked by wall at (4, 3), secondary (down) at (3, 4) is walkable -> falls back to 'down'
    const cornerDungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7, [{ x: 4, y: 3 }]),
      playerPos: { x: 3, y: 3 },
    };
    expect(
      resolve({ ...tileCenter(4, 4), tileSize, originX, originY, dungeon: cornerDungeon, canAct: true }),
    ).toEqual({ type: 'move', dir: 'down' });

    // Case 2: |dy| > |dx| so primary is 'up' (3, 2) blocked by wall, secondary 'left' (2, 3) is walkable -> falls back to 'left'
    const verticalCornerDungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7, [{ x: 3, y: 2 }]),
      playerPos: { x: 3, y: 3 },
    };
    expect(
      resolve({
        ...tileCenter(2, 1),
        tileSize,
        originX,
        originY,
        dungeon: verticalCornerDungeon,
        canAct: true,
      }),
    ).toEqual({ type: 'move', dir: 'left' });

    // Case 3: primary (right) is walkable -> chooses primary even on diagonal
    const openDungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7),
      playerPos: { x: 3, y: 3 },
    };
    expect(
      resolve({ ...tileCenter(5, 4), tileSize, originX, originY, dungeon: openDungeon, canAct: true }),
    ).toEqual({ type: 'move', dir: 'right' });

    // Case 4: both primary and secondary adjacent tiles are walls, clicked tile is visible floor -> gentle wall bump toward primary
    const walledCornerDungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7, [
        { x: 4, y: 3 },
        { x: 3, y: 4 },
      ]),
      playerPos: { x: 3, y: 3 },
    };
    expect(
      resolve({
        ...tileCenter(4, 4),
        tileSize,
        originX,
        originY,
        dungeon: walledCornerDungeon,
        canAct: true,
      }),
    ).toEqual({ type: 'move', dir: 'right' });
  });

  it('allows adjacent visible wall/secret-wall bump (|dx|+|dy|===1) while rejecting hidden adjacent walls and distant walls/unexplored void', () => {
    const resolve = getResolveExploreClickAction();
    const width = 7;
    const height = 7;
    const tiles = makeGrid(width, height, [
      { x: 4, y: 3 }, // adjacent cracked wall
      { x: 5, y: 3 }, // distant wall
    ]);
    const visible = new Array(width * height).fill(true);
    const explored = new Array(width * height).fill(true);

    const dungeon = {
      width,
      height,
      tiles,
      playerPos: { x: 3, y: 3 },
      visible,
      explored,
      secretRooms: [
        {
          id: 'sr_1',
          crackedWallPos: { x: 4, y: 3 },
          pos: { x: 6, y: 3 },
          chamberTiles: [{ x: 6, y: 3 }],
          kind: 'relic_cache' as const,
          revealed: false,
          claimed: false,
        },
      ],
    };

    // Adjacent visible cracked wall -> bump right (same as WASD)
    expect(resolve({ ...tileCenter(4, 3), tileSize, originX, originY, dungeon, canAct: true })).toEqual({
      type: 'move',
      dir: 'right',
    });

    // Adjacent hidden wall (visible === false) -> null (respects fog of war)
    const hiddenVis = [...visible];
    hiddenVis[3 * width + 4] = false;
    expect(
      resolve({
        ...tileCenter(4, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...dungeon, visible: hiddenVis },
        canAct: true,
      }),
    ).toBeNull();

    // Non-adjacent solid wall -> null
    expect(resolve({ ...tileCenter(5, 3), tileSize, originX, originY, dungeon, canAct: true })).toBeNull();

    // Non-adjacent unexplored & invisible void floor behind cracked wall -> null
    const hiddenChamberVis = [...visible];
    const hiddenChamberExp = [...explored];
    hiddenChamberVis[3 * width + 6] = false;
    hiddenChamberExp[3 * width + 6] = false;
    expect(
      resolve({
        ...tileCenter(6, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...dungeon, visible: hiddenChamberVis, explored: hiddenChamberExp },
        canAct: true,
      }),
    ).toBeNull();
  });

  it('resolves self-tile clicks: unlocked stairs -> descend, active interactables -> interact, empty/used/locked -> null', () => {
    const resolve = getResolveExploreClickAction();
    const baseDungeon = {
      width: 7,
      height: 7,
      tiles: makeGrid(7, 7),
      playerPos: { x: 3, y: 3 },
      stairsPos: { x: 6, y: 6 },
      stairsUnlocked: false,
    };

    // Empty floor -> null
    expect(
      resolve({ ...tileCenter(3, 3), tileSize, originX, originY, dungeon: baseDungeon, canAct: true }),
    ).toBeNull();

    // Unlocked stairs -> descend
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, stairsPos: { x: 3, y: 3 }, stairsUnlocked: true },
        canAct: true,
      }),
    ).toEqual({ type: 'descend' });

    // Locked stairs -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, stairsPos: { x: 3, y: 3 }, stairsUnlocked: false },
        canAct: true,
      }),
    ).toBeNull();

    // Unclaimed shrine -> interact; claimed shrine -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, shrines: [{ id: 'sh_1', pos: { x: 3, y: 3 }, claimed: false }] },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, shrines: [{ id: 'sh_1', pos: { x: 3, y: 3 }, claimed: true }] },
        canAct: true,
      }),
    ).toBeNull();

    // Unused sanctuary -> interact; used sanctuary -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, sanctuaries: [{ id: 'sa_1', pos: { x: 3, y: 3 }, used: false }] },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { ...baseDungeon, sanctuaries: [{ id: 'sa_1', pos: { x: 3, y: 3 }, used: true }] },
        canAct: true,
      }),
    ).toBeNull();

    // Unopened vault -> interact; opened vault -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          vaults: [{ id: 'va_1', pos: { x: 3, y: 3 }, opened: false, alertRadius: 5 }],
        },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          vaults: [{ id: 'va_1', pos: { x: 3, y: 3 }, opened: true, alertRadius: 5 }],
        },
        canAct: true,
      }),
    ).toBeNull();

    // Unused altar -> interact; used altar -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          altars: [{ id: 'al_1', pos: { x: 3, y: 3 }, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
        },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          altars: [{ id: 'al_1', pos: { x: 3, y: 3 }, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
        },
        canAct: true,
      }),
    ).toBeNull();

    // Unresolved eliteTrial -> interact; resolved eliteTrial -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          eliteTrials: [
            {
              id: 'et_1',
              pos: { x: 3, y: 3 },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ],
        },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          eliteTrials: [
            {
              id: 'et_1',
              pos: { x: 3, y: 3 },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: true,
            },
          ],
        },
        canAct: true,
      }),
    ).toBeNull();

    // Revealed unclaimed secretRoom -> interact; unrevealed or claimed -> null
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          secretRooms: [
            {
              id: 'sr_1',
              crackedWallPos: { x: 2, y: 3 },
              pos: { x: 3, y: 3 },
              chamberTiles: [{ x: 3, y: 3 }],
              kind: 'relic_cache',
              revealed: true,
              claimed: false,
            },
          ],
        },
        canAct: true,
      }),
    ).toEqual({ type: 'interact' });
    expect(
      resolve({
        ...tileCenter(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: {
          ...baseDungeon,
          secretRooms: [
            {
              id: 'sr_1',
              crackedWallPos: { x: 2, y: 3 },
              pos: { x: 3, y: 3 },
              chamberTiles: [{ x: 3, y: 3 }],
              kind: 'relic_cache',
              revealed: true,
              claimed: true,
            },
          ],
        },
        canAct: true,
      }),
    ).toBeNull();
  });

  it('guards all invalid, non-finite, out-of-bounds, null-dungeon, bad-tileSize, and canAct=false inputs', () => {
    const resolve = getResolveExploreClickAction();
    const dungeon = {
      width: 5,
      height: 5,
      tiles: makeGrid(5, 5),
      playerPos: { x: 2, y: 2 },
    };

    expect(resolve({ ...tileCenter(3, 2), tileSize, originX, originY, dungeon, canAct: false })).toBeNull();
    expect(resolve({ ...tileCenter(3, 2), tileSize, originX, originY, dungeon: null, canAct: true })).toBeNull();
    expect(
      resolve({ ...tileCenter(3, 2), tileSize, originX, originY, dungeon: undefined, canAct: true }),
    ).toBeNull();
    expect(resolve({ stageX: Number.NaN, stageY: 100, tileSize, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(
      resolve({ stageX: 100, stageY: Number.POSITIVE_INFINITY, tileSize, originX, originY, dungeon, canAct: true }),
    ).toBeNull();
    expect(resolve({ ...tileCenter(3, 2), tileSize: 0, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(resolve({ ...tileCenter(3, 2), tileSize: -48, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(
      resolve({ ...tileCenter(3, 2), tileSize: Number.NaN, originX, originY, dungeon, canAct: true }),
    ).toBeNull();
    expect(resolve({ ...tileCenter(-1, 2), tileSize, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(resolve({ ...tileCenter(5, 2), tileSize, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(resolve({ ...tileCenter(2, -1), tileSize, originX, originY, dungeon, canAct: true })).toBeNull();
    expect(resolve({ ...tileCenter(2, 5), tileSize, originX, originY, dungeon, canAct: true })).toBeNull();
  });
});

// =============================================================================
// 2. Headless ExploreScene Integration Tests
// =============================================================================

describe('R68 ExploreScene Integration: Click-to-Move, Self-Tile Interact/Descend, Guards & Zero-GC Feedback', () => {
  function mountHeadlessScene(options?: { readonly search?: string; readonly reducedMotion?: boolean }): {
    readonly scene: ExploreSceneR68Access;
    readonly spyCtx: SpyCtxHandle;
    readonly env: InstalledEnv;
  } {
    activeEnv = installFakeEnv(options);
    const spyCtx = createCanvasSpyCtx();
    phaserTexturesState.nextCtx = spyCtx.ctx;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR68Access;
    scene.create();
    return { scene, spyCtx, env: activeEnv };
  }

  it('moves player on left-click adjacent walkable tiles, falls back around diagonal wall corners, ignores right-click & DOM overlays, and self-clicks stairs/interactables', () => {
    const { scene, spyCtx } = mountHeadlessScene();
    try {
      // 1. Adjacent cardinal clicks update real playerPos
      scene.runState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.refreshViewModel();

      const rightPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: rightPt.x,
        y: rightPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 3 });
      // Complete step glide (140ms) so resting camera centers on (5, 3)
      for (let i = 0; i < 4; i += 1) scene.update(50 * (i + 1), 50);

      // Move down
      const downPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 4);
      scene.handleStagePointerDown({
        x: downPt.x,
        y: downPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 4 });
      for (let i = 0; i < 4; i += 1) scene.update(200 + 50 * (i + 1), 50);

      // Right-click MUST be ignored (no movement)
      const leftPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 4);
      scene.handleStagePointerDown({
        x: leftPt.x,
        y: leftPt.y,
        button: 2,
        rightButtonDown: () => true,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 4 });

      // Click on DOM overlay element above canvas MUST be ignored
      scene.handleStagePointerDown({
        x: leftPt.x,
        y: leftPt.y,
        button: 0,
        event: { target: new FakeElement('button') },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 4 });

      // Move left & up to verify all 4 cardinal clicks end-to-end
      scene.handleStagePointerDown({
        x: leftPt.x,
        y: leftPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 4 });
      for (let i = 0; i < 4; i += 1) scene.update(400 + 50 * (i + 1), 50);

      const upPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: upPt.x,
        y: upPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      for (let i = 0; i < 4; i += 1) scene.update(600 + 50 * (i + 1), 50);

      // 2. Diagonal corner fallback: wall at (5, 3) when player is at (4, 3), clicking (5, 4) steps 'down' to (4, 4)
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 4, y: 3 },
        walls: [{ x: 5, y: 3 }],
      });
      scene.refreshViewModel();
      const diagPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 4);
      scene.handleStagePointerDown({
        x: diagPt.x,
        y: diagPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 4 });

      // 3. Self-tile click on unclaimed shrine dispatches interact and opens pending shrine offer
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 4, y: 3 },
        shrines: [{ id: 'shrine_click_1', pos: { x: 4, y: 3 }, claimed: false }],
      });
      scene.refreshViewModel();
      const selfShrinePt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerMove({
        x: selfShrinePt.x,
        y: selfShrinePt.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('pointer');
      scene.handleStagePointerDown({
        x: selfShrinePt.x,
        y: selfShrinePt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.pendingShrineOffer).toBeTruthy();

      // 3b. Self-tile click on unused altar opens pendingAltarId
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 4, y: 3 },
        altars: [
          {
            id: 'altar_click_1',
            pos: { x: 4, y: 3 },
            kind: 'vitality_pact',
            used: false,
            hpCostPct: 20,
          },
        ],
      });
      scene.refreshViewModel();
      const selfAltarPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: selfAltarPt.x,
        y: selfAltarPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.pendingAltarId).toBe('altar_click_1');

      // 3c. Self-tile click on unopened vault opens pendingVaultId
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 4, y: 3 },
        vaults: [{ id: 'vault_click_1', pos: { x: 4, y: 3 }, opened: false, alertRadius: 5 }],
      });
      scene.refreshViewModel();
      const selfVaultPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: selfVaultPt.x,
        y: selfVaultPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.pendingVaultId).toBe('vault_click_1');

      // 3d. Self-tile click on unused sanctuary opens pendingSanctuaryId
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 4, y: 3 },
        sanctuaries: [{ id: 'sanc_click_1', pos: { x: 4, y: 3 }, used: false }],
      });
      scene.refreshViewModel();
      const selfSancPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: selfSancPt.x,
        y: selfSancPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.pendingSanctuaryId).toBe('sanc_click_1');

      // 4. Self-tile click on unlocked stairs dispatches descend and advances floor 1 -> 2
      scene.runState = buildControlledExploreRunState({
        playerPos: { x: 6, y: 4 },
        stairsPos: { x: 6, y: 4 },
        stairsUnlocked: true,
      });
      scene.refreshViewModel();
      const selfStairsPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 4);
      scene.handleStagePointerMove({
        x: selfStairsPt.x,
        y: selfStairsPt.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('pointer');
      scene.handleStagePointerDown({
        x: selfStairsPt.x,
        y: selfStairsPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.floor).toBe(2);
      // Tap feedback must be cleared on descend
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      expect(scene.clickTileFeedbackX).toBe(-1);

      expect(spyCtx.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('blocks explore clicks while codex, chronicle, baseCamp, pending offers, battle, battleOutro, or preview mode are active', () => {
    const { scene } = mountHeadlessScene();
    try {
      const baseState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.runState = baseState;
      scene.refreshViewModel();
      const rightPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      const clickRight = () => {
        scene.handleStagePointerDown({
          x: rightPt.x,
          y: rightPt.y,
          button: 0,
          event: { target: mockCanvasObj },
        });
      };

      // Codex open
      scene.codexModal?.open(scene.currentVm.codex);
      clickRight();
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      scene.codexModal?.close();

      // Chronicle open
      scene.chronicleModal?.open(scene.getCurrentChronicleSummary());
      clickRight();
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      scene.chronicleModal?.close();

      // Base camp open
      scene.baseCampOpen = true;
      clickRight();
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      scene.baseCampOpen = false;

      // Battle outro active
      scene.battleOutroRemainingSec = 0.4;
      clickRight();
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      scene.battleOutroRemainingSec = 0;

      // Pending choice states (shrine, sanctuary, vault, altar, eliteTrial)
      const pendingStates: readonly RunState[] = [
        {
          ...baseState,
          pendingShrineOffer: {
            shrineId: 'sh_block',
            relicIds: [CONTENT_PACK.relics[0]!.id],
          },
        },
        { ...baseState, pendingSanctuaryId: 'sa_block' },
        { ...baseState, pendingVaultId: 'va_block' },
        { ...baseState, pendingAltarId: 'al_block' },
        { ...baseState, pendingEliteTrialId: 'et_block' },
      ];
      for (const blocked of pendingStates) {
        scene.runState = blocked;
        scene.refreshViewModel();
        clickRight();
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
      }

      // Battle phase active
      scene.runState = { ...baseState, phase: 'battle', battle: null };
      scene.refreshViewModel();
      clickRight();
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
    } finally {
      scene.dispose();
    }

    // Preview mode active -> must NOT move or arm tap feedback
    activeEnv?.restore();
    activeEnv = null;
    const preview = mountHeadlessScene({ search: '?preview=dungeon' });
    try {
      const targetPt = computeTileCenterInViewport(
        preview.scene.stageDungeonView,
        preview.scene.stageDungeonView.playerX + 1,
        preview.scene.stageDungeonView.playerY,
      );
      preview.scene.handleStagePointerDown({
        x: targetPt.x,
        y: targetPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(preview.scene.clickTileFeedbackRemainingSec).toBe(0);
    } finally {
      preview.scene.dispose();
    }
  });

  it('arms zero-GC scalar tap feedback (<= 220ms), decays cleanly via update(), renders safely in full & reducedMotion, clears on restart/baseCamp/launchHubRun/teardown, and leaks zero listeners on dispose()', () => {
    const { scene, spyCtx, env } = mountHeadlessScene({ reducedMotion: false });
    try {
      scene.runState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.refreshViewModel();

      const rightPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: rightPt.x,
        y: rightPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      // Scalar feedback armed cleanly with <= 0.22s duration
      expect(scene.clickTileFeedbackX).toBe(5);
      expect(scene.clickTileFeedbackY).toBe(3);
      expect(scene.clickTileFeedbackDurationSec).toBeGreaterThan(0);
      expect(scene.clickTileFeedbackDurationSec).toBeLessThanOrEqual(0.22);
      expect(scene.clickTileFeedbackRemainingSec).toBe(scene.clickTileFeedbackDurationSec);

      // Render during active feedback (full motion) -> finite geometry
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      expect(spyCtx.strokeCount()).toBeGreaterThan(0);

      // Advance partial frame -> decays monotonically
      scene.update(60, 60);
      expect(scene.clickTileFeedbackRemainingSec).toBeGreaterThan(0);
      expect(scene.clickTileFeedbackRemainingSec).toBeLessThan(scene.clickTileFeedbackDurationSec);

      // Render in reducedMotion -> static minimal outline, still finite
      scene.reducedMotion = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      scene.reducedMotion = false;

      // Advance past duration -> decays cleanly to 0 and resets tile coords
      for (let i = 0; i < 6; i += 1) {
        scene.update(120 + i * 50, 50);
      }
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      expect(scene.clickTileFeedbackX).toBe(-1);
      expect(scene.clickTileFeedbackY).toBe(-1);

      // Clears on restart
      const leftPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: leftPt.x,
        y: leftPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.clickTileFeedbackRemainingSec).toBeGreaterThan(0);
      scene.dispatch({ type: 'restart' });
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      expect(scene.clickTileFeedbackX).toBe(-1);

      // Clears on openBaseCampFromSettlement
      scene.runState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.refreshViewModel();
      const upPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: upPt.x,
        y: upPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.clickTileFeedbackRemainingSec).toBeGreaterThan(0);
      scene.openBaseCampFromSettlement();
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      expect(scene.clickTileFeedbackX).toBe(-1);
      scene.baseCampOpen = false;

      // Clears on launchHubRun
      scene.runState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.refreshViewModel();
      const downPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 4);
      scene.handleStagePointerDown({
        x: downPt.x,
        y: downPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.clickTileFeedbackRemainingSec).toBeGreaterThan(0);
      scene.launchHubRun({ ensureMeta: false });
      expect(scene.clickTileFeedbackRemainingSec).toBe(0);
      expect(scene.clickTileFeedbackX).toBe(-1);

      // Re-arm right before dispose -> teardownResources must clear scalar state AND detach all listeners
      scene.runState = buildControlledExploreRunState({ playerPos: { x: 4, y: 3 } });
      scene.refreshViewModel();
      const rightPt2 = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: rightPt2.x,
        y: rightPt2.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.clickTileFeedbackRemainingSec).toBeGreaterThan(0);
      expect(mockInputListeners.length).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }

    // Zero leaked listeners & cleared feedback state after dispose()
    expect(scene.clickTileFeedbackRemainingSec).toBe(0);
    expect(scene.clickTileFeedbackX).toBe(-1);
    expect(scene.clickTileFeedbackY).toBe(-1);
    expect(mockInputListeners.length).toBe(0);
    expect(env.windowListeners.length).toBe(0);
    expect(env.documentListeners.length).toBe(0);
  });
});
