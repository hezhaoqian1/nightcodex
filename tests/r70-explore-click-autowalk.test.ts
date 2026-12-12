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
  readonly trapMode?: boolean;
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
    trapMode: options?.trapMode ?? true,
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
  corrodeTide?: {
    readonly period?: number;
    readonly turn?: number;
    readonly phase?: 'calm' | 'warning' | 'surge';
    readonly floodedMask: readonly boolean[];
  } | null,
  requireVisibleMask?: boolean,
  trapMode?: boolean,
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
  tryStartExploreAutoWalkFromStageClick(stageX: number, stageY: number): Direction | null;
  isExploreAutoWalkNextStepBlockedByHazard(
    dungeon: DungeonFloor,
    nextX: number,
    nextY: number,
    isFinalStep: boolean,
    corrodeTide?: {
      readonly period?: number;
      readonly turn?: number;
      readonly phase?: 'calm' | 'warning' | 'surge';
      readonly floodedMask: readonly boolean[];
    } | null,
    floorThemeTurn?: number,
    trapMode?: boolean,
  ): boolean;
  resolveExploreStageClickAction(stageX: number, stageY: number): unknown;
  isHoveringExploreSelfTileAction(stageX: number, stageY: number): boolean;
  resolveExploreAdjacentSecretWallClickDir(stageX: number, stageY: number): Direction | null;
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
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  exploreAutoWalkDirs: Uint8Array;
  exploreAutoWalkStepX: Int16Array;
  exploreAutoWalkStepY: Int16Array;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkTargetX: number;
  exploreAutoWalkTargetY: number;
  exploreAutoWalkDestEncounterId: string | null;
  exploreHoverKind: 'none' | 'safe' | 'interact' | 'hazard';
  exploreHoverPathLen: number;
  exploreHoverStepX: Int16Array;
  exploreHoverStepY: Int16Array;
  codexModal: { open(c: UiViewModel['codex']): void; close(): void; isOpen(): boolean } | null;
  chronicleModal: { open(summary: unknown, opts?: unknown): void; close(): void; isOpen(): boolean } | null;
  getCurrentChronicleSummary(): unknown;
  handleStagePointerMove(pointer: {
    x: number;
    y: number;
    event?: { target?: unknown };
  }): void;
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

  it('remains 100% stub-safe on bare Object.create(ExploreScene.prototype) instances across all R70 & R68 click helpers ([P1-4], [R69-2])', () => {
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR70Access;
    expect(() => bareStub.hasActiveExploreAutoWalk()).not.toThrow();
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    expect(() => bareStub.clearExploreAutoWalkPath()).not.toThrow();
    expect(() => bareStub.clearExploreAutoWalkPath(false)).not.toThrow();
    expect(() => bareStub.clearTransientFloorAndBattleRefs()).not.toThrow();
    expect(() => bareStub.clearHeldMovement()).not.toThrow();
    expect(() => bareStub.tryStartExploreAutoWalkFromStageClick(640, 360)).not.toThrow();
    expect(bareStub.tryStartExploreAutoWalkFromStageClick(640, 360)).toBeNull();
    expect(() =>
      bareStub.isExploreAutoWalkNextStepBlockedByHazard(
        undefined as unknown as DungeonFloor,
        1,
        1,
        false,
      ),
    ).not.toThrow();
    expect(
      bareStub.isExploreAutoWalkNextStepBlockedByHazard(
        undefined as unknown as DungeonFloor,
        1,
        1,
        false,
      ),
    ).toBe(true);
    expect(() => bareStub.resolveExploreStageClickAction(640, 360)).not.toThrow();
    expect(bareStub.resolveExploreStageClickAction(640, 360)).toBeNull();
    expect(() => bareStub.isHoveringExploreSelfTileAction(640, 360)).not.toThrow();
    expect(bareStub.isHoveringExploreSelfTileAction(640, 360)).toBe(false);
    expect(() => bareStub.resolveExploreAdjacentSecretWallClickDir(640, 360)).not.toThrow();
    expect(bareStub.resolveExploreAdjacentSecretWallClickDir(640, 360)).toBeNull();

    // Partial malformed runState (null dungeon / missing playerPos / non-integer coords / null stageDungeonView)
    bareStub.runState = { phase: 'explore', dungeon: null } as unknown as RunState;
    expect(bareStub.tryStartExploreAutoWalkFromStageClick(640, 360)).toBeNull();
    expect(bareStub.resolveExploreStageClickAction(640, 360)).toBeNull();
    expect(bareStub.isHoveringExploreSelfTileAction(640, 360)).toBe(false);
    bareStub.runState = {
      phase: 'explore',
      secretRoomMode: true,
      dungeon: { width: 5, height: 5, tiles: [], secretRooms: [{}], playerPos: null },
    } as unknown as RunState;
    expect(bareStub.tryStartExploreAutoWalkFromStageClick(640, 360)).toBeNull();
    expect(bareStub.resolveExploreStageClickAction(640, 360)).toBeNull();
    expect(bareStub.isHoveringExploreSelfTileAction(640, 360)).toBe(false);
    expect(bareStub.resolveExploreAdjacentSecretWallClickDir(640, 360)).toBeNull();

    // hasActiveExploreAutoWalk rejects fractional, NaN, out-of-range len, and non-TypedArray buffers
    bareStub.exploreAutoWalkDirs = new Uint8Array(4);
    bareStub.exploreAutoWalkStepX = new Int16Array(4);
    bareStub.exploreAutoWalkStepY = new Int16Array(4);
    bareStub.exploreAutoWalkHead = 0.5;
    bareStub.exploreAutoWalkLen = 2;
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    bareStub.exploreAutoWalkHead = 0;
    bareStub.exploreAutoWalkLen = Number.NaN;
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    bareStub.exploreAutoWalkLen = 5; // exceeds buffer length 4
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    bareStub.exploreAutoWalkLen = 2;
    bareStub.exploreAutoWalkDirs = [0, 1] as unknown as Uint8Array;
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
    bareStub.clearExploreAutoWalkPath(false);
    expect(bareStub.hasActiveExploreAutoWalk()).toBe(false);
  });

  it('renders non-vacuous subtle zero-GC breadcrumbs (halo count delta & exact drop on clear) and leaks zero listeners on dispose() ([P2-3])', () => {
    const { scene, spyCtx, env } = mountHeadlessScene({ reducedMotion: false });
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();

      // Click (7, 3) from (1, 3): 6 total steps -> step 0 immediately -> 5 remaining tiles (4 intermediate + 1 dest)
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 7, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.exploreAutoWalkLen - scene.exploreAutoWalkHead).toBe(5);

      // Full motion: 4 intermediate * 3 arcs (halo+ink+dot) + 1 dest pip = 13 breadcrumb arcs (+ 1 tap feedback ring in full motion)
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      const fullMotionArcs = spyCtx.arcCount();
      const fullMotionStrokes = spyCtx.strokeCount();
      expect(fullMotionArcs).toBeGreaterThan(0);
      expect(fullMotionStrokes).toBeGreaterThan(0);

      // Reduced motion: 4 intermediate * 2 arcs (ink+dot, NO halos) + 1 dest pip = 9 breadcrumb arcs
      scene.reducedMotion = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      const reducedMotionArcs = spyCtx.arcCount();
      expect(reducedMotionArcs).toBeGreaterThan(0);
      expect(fullMotionArcs).toBeGreaterThan(reducedMotionArcs);

      // Reduced stimulus: matches reduced motion (no halos)
      scene.reducedMotion = false;
      scene.reducedStimulus = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      const reducedStimulusArcs = spyCtx.arcCount();
      expect(reducedStimulusArcs).toBe(reducedMotionArcs);

      // Clear auto-walk under same reducedStimulus state -> exact drop of 4*2 + 1 = 9 breadcrumb arcs
      scene.stageDirty = false;
      scene.clearExploreAutoWalkPath();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.stageDirty).toBe(true);

      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      const afterClearArcs = spyCtx.arcCount();
      expect(reducedStimulusArcs - afterClearArcs).toBe(9);
    } finally {
      scene.dispose();
    }

    expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    expect(mockInputListeners.length).toBe(0);
    expect(env.windowListeners.length).toBe(0);
    expect(env.documentListeners.length).toBe(0);
  });
});

// =============================================================================
// 3. Audit R1 Regression Suite ([P1-1]..[P1-4], [P2-1]..[P2-3], [R69-2], [R69-3])
// =============================================================================

describe('R70 Audit Regression Fixes ([P1-1]..[P1-4], [P2-1]..[P2-3], [R69-2], [R69-3])', () => {
  it('[P1-1] enforces hard grid cell/dimension caps, validates outStepX/outStepY instanceof Int16Array, and resists partial-resize corruption on RangeError', () => {
    const { compute, maxSteps } = getComputeExploreAutoWalkPath();
    const mod = ExploreSceneModule as unknown as {
      MAX_EXPLORE_AUTOWALK_GRID_CELLS?: number;
      MAX_EXPLORE_AUTOWALK_GRID_DIM?: number;
    };
    expect(mod.MAX_EXPLORE_AUTOWALK_GRID_CELLS).toBe(65536);
    expect(mod.MAX_EXPLORE_AUTOWALK_GRID_DIM).toBe(32767);

    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);

    // Non-Int16Array outStepX / outStepY rejected cleanly without mutation
    const fakeArrX: number[] = [999, 999];
    const fakeArrY: number[] = [888, 888];
    const tiles5 = new Array<TileKind>(25).fill('floor');
    const exp5 = new Array<boolean>(25).fill(true);
    expect(
      compute(
        { width: 5, height: 5, tiles: tiles5, explored: exp5, playerPos: { x: 0, y: 0 } },
        2,
        0,
        outDirs,
        fakeArrX as unknown as Int16Array,
        outY,
      ),
    ).toBe(0);
    expect(fakeArrX).toEqual([999, 999]);
    expect(
      compute(
        { width: 5, height: 5, tiles: tiles5, explored: exp5, playerPos: { x: 0, y: 0 } },
        2,
        0,
        outDirs,
        outX,
        fakeArrY as unknown as Int16Array,
      ),
    ).toBe(0);
    expect(fakeArrY).toEqual([888, 888]);

    // Grid exceeding 65536 cells rejected cleanly (returns 0 without throwing/OOM)
    const hugeFakeTiles: TileKind[] = [];
    hugeFakeTiles.length = 65537;
    hugeFakeTiles[0] = 'floor';
    hugeFakeTiles[2] = 'floor';
    const hugeFakeExp: boolean[] = [];
    hugeFakeExp.length = 65537;
    hugeFakeExp[0] = true;
    hugeFakeExp[2] = true;
    expect(
      compute(
        { width: 257, height: 256, tiles: hugeFakeTiles, explored: hugeFakeExp, playerPos: { x: 0, y: 0 } },
        2,
        0,
        outDirs,
        outX,
        outY,
      ),
    ).toBe(0);

    // Width or height > 32767 (even with totalCells <= 65536, e.g. 32768 x 1) rejected cleanly so Int16Array never wraps
    const wideTiles = new Array<TileKind>(32768).fill('floor');
    const wideExp = new Array<boolean>(32768).fill(true);
    expect(
      compute(
        { width: 32768, height: 1, tiles: wideTiles, explored: wideExp, playerPos: { x: 32765, y: 0 } },
        32767,
        0,
        outDirs,
        outX,
        outY,
      ),
    ).toBe(0);
    expect(
      compute(
        { width: 1, height: 32768, tiles: wideTiles, explored: wideExp, playerPos: { x: 0, y: 32765 } },
        0,
        32767,
        outDirs,
        outX,
        outY,
      ),
    ).toBe(0);

    // Partial-resize atomicity: if Uint16Array throws RangeError mid-resize, static buffers stay uncorrupted!
    const origUint16 = globalThis.Uint16Array;
    const medW = 200;
    const medH = 200; // 40000 cells > 4900/8192 triggers resize
    const medTiles = new Array<TileKind>(medW * medH).fill('floor');
    const medExp = new Array<boolean>(medW * medH).fill(true);
    try {
      globalThis.Uint16Array = class FailingUint16Array {
        constructor() {
          throw new RangeError('simulated OOM mid-resize');
        }
      } as unknown as Uint16ArrayConstructor;
      expect(
        compute(
          { width: medW, height: medH, tiles: medTiles, explored: medExp, playerPos: { x: 0, y: 0 } },
          3,
          0,
          outDirs,
          outX,
          outY,
        ),
      ).toBe(0);
    } finally {
      globalThis.Uint16Array = origUint16;
    }

    // Subsequent valid call on small AND medium grids must succeed cleanly with zero corrupted capacity!
    expect(
      compute(
        { width: 5, height: 5, tiles: tiles5, explored: exp5, playerPos: { x: 0, y: 0 } },
        3,
        0,
        outDirs,
        outX,
        outY,
      ),
    ).toBe(3);
    expect(
      compute(
        { width: medW, height: medH, tiles: medTiles, explored: medExp, playerPos: { x: 0, y: 0 } },
        3,
        0,
        outDirs,
        outX,
        outY,
      ),
    ).toBe(3);
  });

  it('[P1-2] does NOT leak unseen encounters in explored-but-dark fog when dungeon.visible array is present', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const width = 7;
    const height = 5;
    const tiles = new Array<TileKind>(width * height).fill('floor');
    const explored = new Array<boolean>(width * height).fill(true);
    const visible = new Array<boolean>(width * height).fill(false);
    // Player sees only their local area around (1, 2); (3, 2) is explored but DARK (visible = false)
    visible[2 * width + 1] = true;
    visible[2 * width + 2] = true;

    const unseenEnc: EncounterNode = {
      id: 'dark_enc',
      speciesId: 'corrode_moss',
      pos: { x: 3, y: 2 },
      tier: 'common',
      aiState: 'idle',
      aggroRadius: 3,
      resolved: false,
    };

    const outDirs = new Uint8Array(maxSteps);
    // Unseen encounter MUST NOT force a detour (straight length 4 from (1,2) to (5,2))
    const darkLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        visible,
        playerPos: { x: 1, y: 2 },
        encounters: [unseenEnc],
      },
      5,
      2,
      outDirs,
    );
    expect(darkLen).toBe(4);
    expect(replayPath({ x: 1, y: 2 }, outDirs, darkLen, codeToDir).some((p) => p.x === 3 && p.y === 2)).toBe(
      true,
    );

    // Once (3, 2) IS visible (LOS), BFS cleanly detours around it (length 6)
    visible[2 * width + 3] = true;
    const litLen = compute(
      {
        width,
        height,
        tiles,
        explored,
        visible,
        playerPos: { x: 1, y: 2 },
        encounters: [unseenEnc],
      },
      5,
      2,
      outDirs,
    );
    expect(litLen).toBe(6);
    expect(replayPath({ x: 1, y: 2 }, outDirs, litLen, codeToDir).some((p) => p.x === 3 && p.y === 2)).toBe(
      false,
    );
  });

  it('[P1-3][ONB-AUD-2][ONB-AUD-5] avoids 4F corrode_tide intermediate flooded tiles, matches arrival-turn hover/click parity with natural turn progression, and halts safely on unexpected mid-walk surge shifts', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const width = 7;
    const height = 5;
    const tiles = new Array<TileKind>(width * height).fill('floor');
    const explored = new Array<boolean>(width * height).fill(true);
    const floodedMask = new Array<boolean>(width * height).fill(false);
    floodedMask[2 * width + 3] = true; // (3, 2) flooded

    const outDirs = new Uint8Array(maxSteps);
    const tide = { period: 4, turn: 1, phase: 'calm' as const, floodedMask };

    // 1. Pure BFS prefers dry route around flooded (3, 2) from (1, 2) to (5, 2) -> length 6
    const dryLen = compute(
      { width, height, tiles, explored, playerPos: { x: 1, y: 2 } },
      5,
      2,
      outDirs,
      null,
      null,
      maxSteps,
      tide,
    );
    expect(dryLen).toBe(6);
    expect(replayPath({ x: 1, y: 2 }, outDirs, dryLen, codeToDir).some((p) => p.x === 3 && p.y === 2)).toBe(
      false,
    );

    // 2. Clicking directly ON flooded tile (3, 2) -> allowed in BFS (length 2)
    const toFloodLen = compute(
      { width, height, tiles, explored, playerPos: { x: 1, y: 2 } },
      3,
      2,
      outDirs,
      null,
      null,
      maxSteps,
      tide,
    );
    expect(toFloodLen).toBe(2);

    const { scene } = mountHeadlessScene();
    try {
      const setupTideScene = (
        floodX: number,
        floodY: number,
        turn: number,
        phase: 'calm' | 'warning' | 'surge',
      ) => {
        const base = buildControlledRunState({ width: 9, height: 7, playerPos: { x: 1, y: 3 } });
        const mask = new Array<boolean>(9 * 7).fill(false);
        mask[floodY * 9 + floodX] = true;
        const startHp = base.party.members[0]!.hp;
        scene.runState = {
          ...base,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn,
            corrodeTide: { period: 4, turn, phase, floodedMask: mask },
          },
        };
        scene.refreshViewModel();
        return { mask, startHp };
      };

      // 3. Natural turn progression (NO mid-walk turn mutation):
      //    turn=1 (calm), period=4, dry (2,3), flooded (3,3) (pathLen=2 -> arrives turn=3 SURGE):
      //    R73 hover marks (3,3) coral 'hazard', so clicking deliberately walks onto (3,3) on turn 3 surge.
      {
        const { startHp } = setupTideScene(3, 3, 1, 'calm');
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('hazard');
        expect(scene.exploreHoverPathLen).toBe(2);

        scene.handleStagePointerDown({ x: destPt.x, y: destPt.y, button: 0, event: { target: mockCanvasObj } });
        for (let i = 0; i < 12; i += 1) scene.update(50 * (i + 1), 50);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
        expect(scene.runState?.floorTheme?.turn).toBe(3);
        expect(scene.runState?.floorTheme?.corrodeTide?.phase).toBe('surge');
        expect(scene.runState?.party.members[0]!.hp).toBeLessThan(startHp);
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      }

      // 4. Intermediate flooded tile on imminent surge turn -> isExploreAutoWalkNextStepBlockedByHazard returns true
      {
        const { mask } = setupTideScene(4, 3, 2, 'warning');
        expect(
          scene.isExploreAutoWalkNextStepBlockedByHazard(
            scene.runState!.dungeon,
            4,
            3,
            false,
            { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
            2,
          ),
        ).toBe(true);
      }

      // 5. Natural turn progression: turn=2 (warning), period=4, dry (2,3), flooded (3,3) (pathLen=2 -> arrives turn=4 CALM):
      //    Hover marks 'safe' (NOT 'hazard'), and natural auto-walk arrives safely on (3,3) at turn 4 with 0 HP lost.
      {
        const { startHp } = setupTideScene(3, 3, 2, 'warning');
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('safe');
        expect(scene.exploreHoverPathLen).toBe(2);

        scene.handleStagePointerDown({ x: destPt.x, y: destPt.y, button: 0, event: { target: mockCanvasObj } });
        for (let i = 0; i < 12; i += 1) scene.update(1000 + 50 * (i + 1), 50);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
        expect(scene.runState?.floorTheme?.turn).toBe(4);
        expect(scene.runState?.floorTheme?.corrodeTide?.phase).toBe('calm');
        expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      }

      // 6. Natural turn progression: turn=2 (warning), period=4, dry (2,3)..(4,3), flooded (5,3) (pathLen=4 -> arrives turn=6 WARNING, safe):
      //    Hover marks 'safe', and natural auto-walk arrives safely on (5,3) at turn 6 with 0 HP lost.
      {
        const { startHp } = setupTideScene(5, 3, 2, 'warning');
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('safe');
        expect(scene.exploreHoverPathLen).toBe(4);

        scene.handleStagePointerDown({ x: destPt.x, y: destPt.y, button: 0, event: { target: mockCanvasObj } });
        for (let i = 0; i < 20; i += 1) scene.update(2000 + 50 * (i + 1), 50);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 3 });
        expect(scene.runState?.floorTheme?.turn).toBe(6);
        expect(scene.runState?.floorTheme?.corrodeTide?.phase).toBe('warning');
        expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      }

      // 7. Natural turn progression: turn=2 (warning), period=4, dry (2,3)..(5,3), flooded (6,3) (pathLen=5 -> arrives turn=7 next-cycle SURGE):
      //    Hover marks coral 'hazard', and clicking deliberately arrives on (6,3) on turn 7 surge.
      {
        const { startHp } = setupTideScene(6, 3, 2, 'warning');
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('hazard');
        expect(scene.exploreHoverPathLen).toBe(5);

        scene.handleStagePointerDown({ x: destPt.x, y: destPt.y, button: 0, event: { target: mockCanvasObj } });
        for (let i = 0; i < 25; i += 1) scene.update(3500 + 50 * (i + 1), 50);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 6, y: 3 });
        expect(scene.runState?.floorTheme?.turn).toBe(7);
        expect(scene.runState?.floorTheme?.corrodeTide?.phase).toBe('surge');
        expect(scene.runState?.party.members[0]!.hp).toBeLessThan(startHp);
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      }

      // 8. Unexpected external turn shift mid-walk on a safely-clicked flooded destination (turn=2, pathLen=4 -> expected turn=6 warning):
      //    Because destWasImminentSurge MUST evaluate pathLen (false, NOT next-step true!), when an external turn shift
      //    advances turn 5 -> 6 right before the final step onto (5,3) (which would now surge at turn 7),
      //    auto-walk MUST halt safely 1 tile short at (4,3) with zero HP lost!
      {
        const { mask, startHp } = setupTideScene(5, 3, 2, 'warning');
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('safe');

        scene.handleStagePointerDown({ x: destPt.x, y: destPt.y, button: 0, event: { target: mockCanvasObj } });
        // Step 0 moved to (2,3) at turn 3; advance naturally to (4,3) at turn 5
        let t = 5000;
        for (let i = 0; i < 16 && scene.runState?.dungeon.playerPos.x !== 4; i += 1) {
          t += 50;
          scene.update(t, 50);
        }
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
        expect(scene.runState?.floorTheme?.turn).toBe(5);
        expect(scene.hasActiveExploreAutoWalk()).toBe(true);

        // External turn shift causes final step onto (5,3) to unexpectedly surge on arrival (turn 6 -> 7 surge)
        scene.runState = {
          ...scene.runState!,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: 6,
            corrodeTide: { period: 4, turn: 6, phase: 'warning', floodedMask: mask },
          },
        };
        for (let i = 0; i < 10; i += 1) {
          t += 50;
          scene.update(t, 50);
        }
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 4, y: 3 });
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
        expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[ONB-AUD-3] fails closed on missing/malformed floor.visible in click auto-walk & hazard guard for exact hover/click parity without leaking unseen encounters', () => {
    const { scene } = mountHeadlessScene();
    try {
      const baseState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'enc_unseen_parity',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 3, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });

      const missingVisibleVariants: readonly unknown[] = [undefined, null, { bad: true }];

      // 1. Hover vs click path parity when clicking PAST an unseen encounter at (3,3) toward (5,3):
      //    Both hover and click MUST route straight (len 4 through (3,3)) instead of detouring (len 6)!
      for (const rawVisible of missingVisibleVariants) {
        scene.clearExploreAutoWalkPath(false);
        scene.runState = {
          ...baseState,
          dungeon: {
            ...baseState.dungeon,
            visible: rawVisible as unknown as boolean[],
          },
        };
        scene.refreshViewModel();

        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
        expect(scene.exploreHoverKind).toBe('safe');
        expect(scene.exploreHoverPathLen).toBe(4);

        const hoverSteps: string[] = [];
        for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
          hoverSteps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
        }
        expect(hoverSteps).toEqual(['2,3', '3,3', '4,3', '5,3']);

        const firstDir = scene.tryStartExploreAutoWalkFromStageClick(destPt.x, destPt.y);
        expect(firstDir).toBe('right');
        expect(scene.exploreAutoWalkLen).toBe(4);
        const clickSteps: string[] = [];
        for (let i = 0; i < scene.exploreAutoWalkLen; i += 1) {
          clickSteps.push(`${scene.exploreAutoWalkStepX[i]},${scene.exploreAutoWalkStepY[i]}`);
        }
        expect(clickSteps).toEqual(hoverSteps);

        // 2. isExploreAutoWalkNextStepBlockedByHazard fails closed (does NOT leak unseen encounter)
        expect(
          scene.isExploreAutoWalkNextStepBlockedByHazard(
            scene.runState!.dungeon,
            3,
            3,
            false,
          ),
        ).toBe(false);
        expect(
          scene.isExploreAutoWalkNextStepBlockedByHazard(
            scene.runState!.dungeon,
            3,
            3,
            true,
          ),
        ).toBe(false);
      }

      // 3. Clicking directly ON unseen encounter (3,3) with visible=undefined must record destHadVisibleEncounter=false:
      //    Step 0 advances (1,3)->(2,3) and recomputes LOS illuminating (3,3); final step MUST halt safely at (2,3)
      //    instead of walking blindly into battle!
      scene.clearExploreAutoWalkPath(false);
      scene.runState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          visible: undefined as unknown as boolean[],
        },
      };
      scene.refreshViewModel();
      const encDestPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerMove({ x: encDestPt.x, y: encDestPt.y, event: { target: mockCanvasObj } });
      expect(scene.exploreHoverKind).toBe('safe');

      scene.handleStagePointerDown({
        x: encDestPt.x,
        y: encDestPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.runState?.dungeon.visible[3 * 9 + 3]).toBe(true);
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      for (let i = 0; i < 10; i += 1) {
        scene.update(6000 + 50 * (i + 1), 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // 4. Positive control: with valid visible[] where (3,3) IS visible, both hover & click detour (len 6)
      //    and isExploreAutoWalkNextStepBlockedByHazard blocks intermediate entry onto (3,3).
      scene.clearExploreAutoWalkPath(false);
      scene.runState = baseState;
      scene.refreshViewModel();
      expect(scene.runState.dungeon.visible[3 * 9 + 3]).toBe(true);
      const pastVisiblePt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({ x: pastVisiblePt.x, y: pastVisiblePt.y, event: { target: mockCanvasObj } });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(6);
      expect(scene.tryStartExploreAutoWalkFromStageClick(pastVisiblePt.x, pastVisiblePt.y)).not.toBeNull();
      expect(scene.exploreAutoWalkLen).toBe(6);
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(scene.runState.dungeon, 3, 3, false),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] rejects sparse/undefined/invalid tiles holes as unwalkable in BFS and mid-walk hazard check', () => {
    const { compute, maxSteps } = getComputeExploreAutoWalkPath();
    const width = 5;
    const height = 3;
    const tiles = new Array<TileKind>(width * height);
    // Fill floor except leaving a sparse hole at (2, 1) and invalid string at (3, 1)
    for (let i = 0; i < width * height; i += 1) {
      tiles[i] = 'floor';
    }
    delete tiles[1 * width + 2]; // sparse undefined hole!
    tiles[1 * width + 3] = 'bogus_tile' as unknown as TileKind;
    const explored = new Array<boolean>(width * height).fill(true);
    const outDirs = new Uint8Array(maxSteps);

    // Target is sparse hole -> returns 0
    expect(
      compute({ width, height, tiles, explored, playerPos: { x: 0, y: 1 } }, 2, 1, outDirs),
    ).toBe(0);
    // Target is bogus string -> returns 0
    expect(
      compute({ width, height, tiles, explored, playerPos: { x: 0, y: 1 } }, 3, 1, outDirs),
    ).toBe(0);
    // Path from (0, 1) to (4, 1) must detour around both (2, 1) and (3, 1) -> length 6
    expect(
      compute({ width, height, tiles, explored, playerPos: { x: 0, y: 1 } }, 4, 1, outDirs),
    ).toBe(6);

    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR70Access;
    expect(
      bareStub.isExploreAutoWalkNextStepBlockedByHazard(
        { width, height, tiles, explored } as unknown as DungeonFloor,
        2,
        1,
        false,
      ),
    ).toBe(true);
    expect(
      bareStub.isExploreAutoWalkNextStepBlockedByHazard(
        { width, height, tiles, explored } as unknown as DungeonFloor,
        3,
        1,
        false,
      ),
    ).toBe(true);
  });

  it('[P2-2] halts 1 tile short if a roaming encounter steps onto an originally-empty destination tile mid-walk', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();

      // Click empty floor tile (4, 3): step 0 moves to (2, 3), remaining queue: (3, 3), (4, 3)
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Simulate a roaming enemy moving onto originally-empty destination (4, 3) mid-walk!
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          encounters: [
            {
              id: 'roam_on_dest',
              speciesId: CONTENT_PACK.species[0]!.id,
              pos: { x: 4, y: 3 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 0,
              resolved: false,
            },
          ],
        },
      };

      for (let i = 0; i < 16; i += 1) {
        scene.update(50 * (i + 1), 50);
      }

      // Must advance safely to (3, 3) and HALT 1 tile short instead of ambushing player into battle!
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[P2-3] cancels on window blur, chronicleModal, launchHubRun, openBaseCampFromSettlement, and clamps huge/negative/NaN delta spikes', () => {
    const { scene, env } = mountHeadlessScene();
    try {
      const startWalk = () => {
        scene.runState = buildControlledRunState({ width: 11, height: 7, playerPos: { x: 1, y: 3 } });
        scene.refreshViewModel();
        const pt = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
        scene.handleStagePointerDown({ x: pt.x, y: pt.y, button: 0, event: { target: mockCanvasObj } });
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
        expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      };

      // window blur
      startWalk();
      env.fireWindowEvent('blur', {});
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // chronicleModal open
      startWalk();
      scene.chronicleModal?.open(scene.getCurrentChronicleSummary());
      scene.update(50, 50);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      scene.chronicleModal?.close();

      // openBaseCampFromSettlement
      startWalk();
      scene.openBaseCampFromSettlement();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      scene.baseCampOpen = false;

      // launchHubRun
      startWalk();
      scene.launchHubRun({ ensureMeta: false });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Delta spikes: negative, NaN, and 5000ms spike must NOT teleport across path!
      startWalk();
      scene.update(100, -100);
      scene.update(100, Number.NaN);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      scene.update(5100, 5000); // clamped to MAX_DELTA_SEC = 50ms < 140ms cooldown
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Partial update() stub check: missing heldMoveDirs array cancels/handles cleanly without throw
      scene.heldMoveDirs = undefined as unknown as Array<{ readonly code: string; readonly dir: Direction }>;
      expect(() => scene.update(5150, 50)).not.toThrow();
      scene.heldMoveDirs = [];
    } finally {
      scene.dispose();
    }
  });

  it('[R69-3] resolveExploreClickAction rejects sparse/undefined tiles and truncated/sparse visible & explored arrays while keeping omitted defaults', () => {
    const resolve = ExploreSceneModule.resolveExploreClickAction;
    const tileSize = 56;
    const originX = 0;
    const originY = 0;
    const pt = (tx: number, ty: number) => ({
      stageX: originX + (tx + 0.5) * tileSize,
      stageY: originY + (ty + 0.5) * tileSize,
    });

    const width = 5;
    const height = 5;
    const tiles = new Array<TileKind>(width * height).fill('floor');
    delete tiles[2 * width + 3]; // adjacent sparse hole at (3, 2)
    delete tiles[2 * width + 4]; // distant sparse hole at (4, 2)
    tiles[1 * width + 2] = 'wall'; // adjacent wall at (2, 1)

    // Adjacent sparse hole -> null
    expect(
      resolve({
        ...pt(3, 2),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toBeNull();

    // Distant sparse hole -> null
    expect(
      resolve({
        ...pt(4, 2),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toBeNull();

    // Diagonal corner fallback treats sparse hole at primary (3, 2) as UNWALKABLE and falls back to 'down' (2, 3)
    expect(
      resolve({
        ...pt(3, 3),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toEqual({ type: 'move', dir: 'down' });

    // Truncated visible array: adjacent wall at (2, 1) (idx=7) has visible[7] === undefined !== true -> null
    expect(
      resolve({
        ...pt(2, 1),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, visible: [], playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toBeNull();

    // Omitted visible array (undefined): adjacent wall bump still allowed (preserves R68 default)
    expect(
      resolve({
        ...pt(2, 1),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toEqual({ type: 'move', dir: 'up' });

    // Truncated explored array: distant floor at (0, 0) has explored[0] === undefined !== true -> null
    expect(
      resolve({
        ...pt(0, 0),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, explored: [], playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toBeNull();

    // Omitted explored array (undefined): distant floor click still allowed (preserves R68 default)
    expect(
      resolve({
        ...pt(0, 0),
        tileSize,
        originX,
        originY,
        dungeon: { width, height, tiles, playerPos: { x: 2, y: 2 } },
        canAct: true,
      }),
    ).toEqual({ type: 'move', dir: 'left' });
  });

  it('[Audit #10] computeExploreAutoWalkPath and ExploreScene auto-walk honor trapMode=false without detouring or halting on disabled traps', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);

    const activeTrap: TrapNode = {
      id: 'trap_mode_off',
      kind: 'spike_plate',
      pos: { x: 3, y: 2 },
      triggered: false,
      disarmed: false,
      visible: true,
    };

    // 1. Open room: default & trapMode=true detour (len=6); trapMode=false walks straight through (3,2) (len=4)
    const openState = buildControlledRunState({
      width: 7,
      height: 5,
      playerPos: { x: 1, y: 2 },
      traps: [activeTrap],
      trapMode: false,
    });
    expect(compute(openState.dungeon, 5, 2, outDirs, outX, outY)).toBe(6);
    expect(compute(openState.dungeon, 5, 2, outDirs, outX, outY, maxSteps, null, true, true)).toBe(6);
    const directLen = compute(openState.dungeon, 5, 2, outDirs, outX, outY, maxSteps, null, true, false);
    expect(directLen).toBe(4);
    expect(replayPath({ x: 1, y: 2 }, outDirs, directLen, codeToDir)).toEqual([
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 4, y: 2 },
      { x: 5, y: 2 },
    ]);

    // 2. Narrow 1-tile corridor blocked by trap at (3,2): trapMode=true returns 0; trapMode=false returns 4
    const corridorWalls: Point[] = [
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ];
    const corridorState = buildControlledRunState({
      width: 7,
      height: 5,
      playerPos: { x: 1, y: 2 },
      walls: corridorWalls,
      traps: [activeTrap],
      trapMode: false,
    });
    expect(compute(corridorState.dungeon, 5, 2, outDirs, outX, outY, maxSteps, null, true, true)).toBe(0);
    expect(compute(corridorState.dungeon, 5, 2, outDirs, outX, outY, maxSteps, null, true, false)).toBe(4);

    // 3. Live ExploreScene click-to-walk & hazard-stop wire state.trapMode === true
    const { scene } = mountHeadlessScene({ search: '?new=1&seed=7001&trap=0' });
    try {
      for (const stateVariant of [
        { ...corridorState, trapMode: false },
        corridorState, // trapMode omitted (undefined) by createRun when trapMode: false
      ]) {
        scene.runState = stateVariant;
        scene.refreshViewModel();

        // Direct hazard check honors explicit trapMode=false while preserving default trapMode=true
        expect(scene.isExploreAutoWalkNextStepBlockedByHazard(stateVariant.dungeon, 3, 2, false)).toBe(true);
        expect(
          scene.isExploreAutoWalkNextStepBlockedByHazard(
            stateVariant.dungeon,
            3,
            2,
            false,
            null,
            undefined,
            false,
          ),
        ).toBe(false);

        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 2);
        scene.handleStagePointerDown({
          x: destPt.x,
          y: destPt.y,
          button: 0,
          rightButtonDown: () => false,
          event: { target: mockCanvasObj },
        });
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });
        expect(scene.hasActiveExploreAutoWalk()).toBe(true);
        expect(scene.exploreAutoWalkLen).toBe(4);

        // Advance through (3,2) -> (4,2) -> (5,2) without halting on the disabled trap
        let now = 200;
        for (let stepIdx = 0; stepIdx < 16 && scene.hasActiveExploreAutoWalk(); stepIdx += 1) {
          now += 50;
          scene.update(now, 50);
        }
        expect(scene.hasActiveExploreAutoWalk()).toBe(false);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 2 });
      }
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #1/#9(2)] click-to-walk onto a disabled trap (trapMode=false/undefined) suppresses drawTrapLandmark and Pass-C Z-order deferral', () => {
    type R70StageRenderAccess = ExploreSceneR70Access & {
      playerGlideFrom: Point | null;
      playerGlideTo: Point | null;
      playerWallBump: unknown;
      shrineBurst: unknown;
      trapBurst: unknown;
      tideSurgeBurst: unknown;
      altarBurst: unknown;
      secretRevealBurst: unknown;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
      drawResolvedRemnants(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
      ): void;
      drawTrapLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
    };

    const totalOps = (h: SpyCtxHandle): number =>
      h.strokeCount() + h.fillCount() + h.arcCount();

    const activeTrap: TrapNode = {
      id: 'trap_autowalk_render_off',
      kind: 'spike_plate',
      pos: { x: 3, y: 2 },
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const baseWalkState = buildControlledRunState({
      width: 9,
      height: 5,
      playerPos: { x: 1, y: 2 },
      stairsPos: { x: 7, y: 3 },
      stairsUnlocked: true,
      traps: [activeTrap],
      trapMode: false,
    });
    const omittedTrapState: RunState = { ...baseWalkState };
    delete (omittedTrapState as { trapMode?: boolean }).trapMode;

    const { scene: rawScene } = mountHeadlessScene({ search: '?new=1&seed=7001&trap=0' });
    const scene = rawScene as unknown as R70StageRenderAccess;
    try {
      for (const [label, stateVariant] of [
        ['trapMode=false', { ...baseWalkState, trapMode: false } as RunState],
        ['trapMode=undefined', omittedTrapState],
      ] as const) {
        scene.runState = stateVariant;
        scene.refreshViewModel();

        // Click directly on the disabled trap tile (3,2) and auto-walk onto it
        const trapTilePt = computeTileCenterInViewport(scene.stageDungeonView, 3, 2);
        scene.handleStagePointerDown({
          x: trapTilePt.x,
          y: trapTilePt.y,
          button: 0,
          rightButtonDown: () => false,
          event: { target: mockCanvasObj },
        });
        expect(scene.hasActiveExploreAutoWalk(), `${label} autowalk active after click`).toBe(true);
        expect(scene.trapBurst, `${label} no trapBurst on pointer down`).toBeNull();
        let now = 200;
        for (let i = 0; i < 12 && scene.hasActiveExploreAutoWalk(); i += 1) {
          now += 50;
          scene.update(now, 50);
          expect(scene.trapBurst, `${label} no trapBurst during autowalk`).toBeNull();
        }
        expect(scene.hasActiveExploreAutoWalk(), `${label} autowalk completed`).toBe(false);
        expect(scene.runState?.dungeon.playerPos, `${label} arrived on (3,2)`).toEqual({ x: 3, y: 2 });
        expect(scene.trapBurst, `${label} no trapBurst immediately after arrival`).toBeNull();
        // Let step glide and click-tap feedback decay naturally to a clean resting frame
        for (let i = 0; i < 12; i += 1) {
          now += 50;
          scene.update(now, 50);
        }
        expect(scene.runState?.dungeon.playerPos, `${label} arrived on (3,2)`).toEqual({ x: 3, y: 2 });
        expect(scene.trapBurst, `${label} no trapBurst`).toBeNull();

        scene.playerGlideFrom = null;
        scene.playerGlideTo = null;
        scene.playerWallBump = null;
        scene.shrineBurst = null;
        scene.trapBurst = null;
        scene.tideSurgeBurst = null;
        scene.altarBurst = null;
        scene.secretRevealBurst = null;
        scene.refreshViewModel();

        const stageSpy = createCanvasSpyCtx();
        let opsAtRemnants = -1;
        const origRem = scene.drawResolvedRemnants.bind(scene);
        const remSpy = vi
          .spyOn(scene, 'drawResolvedRemnants')
          .mockImplementation((ctx, dungeon, m) => {
            origRem(ctx, dungeon, m);
            opsAtRemnants = totalOps(stageSpy);
          });
        const trapSpy = vi.spyOn(scene, 'drawTrapLandmark');
        try {
          scene.renderExploreStage(stageSpy.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
          expect(trapSpy, `${label} drawTrapLandmark must not run`).toHaveBeenCalledTimes(0);
          expect(opsAtRemnants).toBeGreaterThan(0);
          expect(totalOps(stageSpy), `${label} player Z-order must not defer`).toBe(opsAtRemnants);
        } finally {
          trapSpy.mockRestore();
          remSpy.mockRestore();
        }
      }

      // Control: trapMode=true resting on (3,2) invokes drawTrapLandmark and defers player token to Pass C
      scene.runState = buildControlledRunState({
        width: 9,
        height: 5,
        playerPos: { x: 3, y: 2 },
        stairsPos: { x: 7, y: 3 },
        stairsUnlocked: true,
        traps: [activeTrap],
        trapMode: true,
      });
      scene.playerGlideFrom = null;
      scene.playerGlideTo = null;
      scene.playerWallBump = null;
      scene.refreshViewModel();

      const onSpy = createCanvasSpyCtx();
      let opsAtRemOn = -1;
      let opsAtTrapEnd = -1;
      const origRemOn = scene.drawResolvedRemnants.bind(scene);
      const remSpyOn = vi
        .spyOn(scene, 'drawResolvedRemnants')
        .mockImplementation((ctx, dungeon, m) => {
          origRemOn(ctx, dungeon, m);
          opsAtRemOn = totalOps(onSpy);
        });
      const origDrawTrap = scene.drawTrapLandmark.bind(scene);
      const trapSpyOn = vi
        .spyOn(scene, 'drawTrapLandmark')
        .mockImplementation((ctx, dungeon, m, t) => {
          origDrawTrap(ctx, dungeon, m, t);
          opsAtTrapEnd = totalOps(onSpy);
        });
      try {
        scene.renderExploreStage(onSpy.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
        expect(trapSpyOn).toHaveBeenCalledTimes(1);
        expect(opsAtTrapEnd).toBeGreaterThan(opsAtRemOn);
        expect(totalOps(onSpy)).toBeGreaterThan(opsAtTrapEnd);
      } finally {
        trapSpyOn.mockRestore();
        remSpyOn.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Red-Team Audit Regression Fixes ([P1-1], [P1-2], [P1-3], [P1-4])
// =============================================================================

describe('R70 Red-Team Audit Regression Fixes ([P1-1], [P1-2], [P1-3], [P1-4])', () => {
  it('[P1-1] halts safely before an unexpected cross-period 4F corrode_tide surge when pathLen >= period and refuses BFS transit through flooded corridor chokes', () => {
    const { scene } = mountHeadlessScene();
    try {
      const corridorWalls: Point[] = [];
      for (let x = 1; x <= 8; x += 1) {
        corridorWalls.push({ x, y: 2 }, { x, y: 4 });
      }
      const base = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
        walls: corridorWalls,
      });
      const mask = new Array<boolean>(11 * 7).fill(false);
      // Only (6, 3) (5 steps away, >= period 4) is flooded; (2,3)..(5,3) are dry
      mask[3 * 11 + 6] = true;
      const startHp = base.party.members[0]!.hp;

      // 1. Clicking safely-predicted flooded destination (6, 3) at turn=1 (pathLen=5 -> expected turn 6 warning, safe),
      //    then an unexpected turn shift mid-walk aligns arrival on cross-period turn 7 surge -> must halt safely at (5, 3)!
      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 1, // period 4: turn 1 + 5 steps = turn 6 (warning, safe)
          corrodeTide: { period: 4, turn: 1, phase: 'calm', floodedMask: mask },
        },
      };
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
      scene.handleStagePointerMove({ x: destPt.x, y: destPt.y, event: { target: mockCanvasObj } });
      expect(scene.exploreHoverKind).toBe('safe');
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      // Advance safely to (5, 3) right before the flooded destination
      let t = 0;
      for (let i = 0; i < 20 && scene.runState?.dungeon.playerPos.x !== 5; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Unexpected turn shift makes the final step into (6, 3) land on cross-period turn 7 surge
      scene.runState = {
        ...scene.runState!,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 6,
          corrodeTide: { period: 4, turn: 6, phase: 'warning', floodedMask: mask },
        },
      };
      for (let i = 0; i < 10; i += 1) {
        t += 50;
        scene.update(t, 50);
      }

      // Must stop safely at (5, 3) before turn 6 -> 7 cross-period surge with zero HP lost
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 5, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.party.members[0]!.hp).toBe(startHp);

      // 2. Clicking beyond flooded choke (6, 3) onto dry (7, 3) never auto-walks through flooded (6, 3)
      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: mask },
        },
      };
      scene.refreshViewModel();
      const beyondPt = computeTileCenterInViewport(scene.stageDungeonView, 7, 3);
      scene.handleStagePointerDown({
        x: beyondPt.x,
        y: beyondPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      for (let i = 0; i < 15; i += 1) {
        t += 50;
        scene.update(t, 50);
      }
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.party.members[0]!.hp).toBe(startHp);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-2] blocks R68 single-step fallback from stepping onto an adjacent visible trap, encounter, or surging tide on distant clicks while preserving direct adjacent clicks', () => {
    const { scene } = mountHeadlessScene();
    try {
      const corridorWalls: Point[] = [];
      for (let x = 1; x <= 7; x += 1) {
        corridorWalls.push({ x, y: 1 }, { x, y: 3 }, { x, y: 4 }, { x, y: 5 });
      }

      // 1. Adjacent visible trap at (2, 2): distant click (4, 2) blocked; direct click (2, 2) still works
      const trapBase = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 2 },
        walls: corridorWalls,
        traps: [
          {
            id: 'adj_bottleneck_trap',
            pos: { x: 2, y: 2 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      });
      const trapStartHp = trapBase.party.members[0]!.hp;
      scene.runState = trapBase;
      scene.refreshViewModel();

      const farPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: farPt.x,
        y: farPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 2 });
      expect(scene.runState?.party.members[0]!.hp).toBe(trapStartHp);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      const adjPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 2);
      scene.handleStagePointerDown({
        x: adjPt.x,
        y: adjPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });

      // 2. Adjacent visible unresolved encounter at (2, 2): distant click (4, 2) blocked; direct click (2, 2) enters battle
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 2 },
        walls: corridorWalls,
        encounters: [
          {
            id: 'adj_bottleneck_enc',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 2, y: 2 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });
      scene.refreshViewModel();

      const farEncPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: farEncPt.x,
        y: farEncPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 2 });
      expect(scene.runState?.phase).toBe('explore');

      const adjEncPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 2);
      scene.handleStagePointerDown({
        x: adjEncPt.x,
        y: adjEncPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.phase).toBe('battle');

      // Exit battle cleanly before next check
      scene.dispatch({ type: 'restart' });

      // 3. Adjacent surging 4F corrode_tide tile at (2, 2): distant click (4, 2) blocked; direct click (2, 2) steps in
      const tideBase = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 2 },
        walls: corridorWalls,
      });
      const tideMask = new Array<boolean>(9 * 7).fill(false);
      tideMask[2 * 9 + 2] = true;
      const tideStartHp = tideBase.party.members[0]!.hp;
      scene.runState = {
        ...tideBase,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: tideMask },
        },
      };
      scene.refreshViewModel();

      const farTidePt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: farTidePt.x,
        y: farTidePt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 2 });
      expect(scene.runState?.party.members[0]!.hp).toBe(tideStartHp);

      const adjTidePt = computeTileCenterInViewport(scene.stageDungeonView, 2, 2);
      scene.handleStagePointerDown({
        x: adjTidePt.x,
        y: adjTidePt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });
    } finally {
      scene.dispose();
    }
  });

  it('[P1-3] fails closed on missing/non-array dungeon.visible in click auto-walk BFS, destination encounter tracking, and next-step hazard guard', () => {
    const { scene } = mountHeadlessScene();
    try {
      const base = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'fog_enc_mid',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 3, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });

      const blindDungeon = {
        ...base.dungeon,
        visible: undefined as unknown as boolean[],
      };
      scene.runState = { ...base, dungeon: blindDungeon };
      scene.refreshViewModel();

      // Clicking (5, 3) with missing visible mask must NOT detour around unseen (3, 3) -> straight path length 4
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      const firstDir = scene.tryStartExploreAutoWalkFromStageClick(destPt.x, destPt.y);
      expect(firstDir).toBe('right');
      expect(scene.exploreAutoWalkLen).toBe(4);
      scene.clearExploreAutoWalkPath(false);

      // Clicking directly on (3, 3) with missing visible mask must NOT record destEncounterId
      const encPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      const encDir = scene.tryStartExploreAutoWalkFromStageClick(encPt.x, encPt.y);
      expect(encDir).toBe('right');
      expect(scene.exploreAutoWalkDestEncounterId).toBeNull();
      scene.clearExploreAutoWalkPath(false);

      // Next-step hazard guard must also fail closed when visible mask is missing/non-array
      expect(scene.isExploreAutoWalkNextStepBlockedByHazard(blindDungeon, 3, 3, false)).toBe(false);
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          { ...base.dungeon, visible: null as unknown as boolean[] },
          3,
          3,
          false,
        ),
      ).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-4] cancels auto-walk when a new encounter enters vision or a chasing encounter approaches the dist<=1 ambush ring', () => {
    const { scene } = mountHeadlessScene();
    try {
      // 1. Newly spotted encounter entering vision mid-walk halts auto-walk immediately
      const visBase = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'fog_reveal_enc',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 5, y: 2 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      });
      const limitedFloor = updateFloorVisibility({
        ...visBase.dungeon,
        visionRadius: 3,
      });
      expect(limitedFloor.visible[2 * 11 + 5]).toBe(false);
      scene.runState = { ...visBase, dungeon: limitedFloor };
      scene.refreshViewModel();

      const farPt1 = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
      scene.handleStagePointerDown({
        x: farPt1.x,
        y: farPt1.y,
        button: 0,
        event: { target: mockCanvasObj },
      });

      for (let i = 0; i < 25; i += 1) {
        scene.update(50 * (i + 1), 50);
      }
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.dungeon.visible[2 * 11 + 5]).toBe(true);
      expect(scene.runState!.dungeon.playerPos.x).toBeLessThanOrEqual(4);

      // 2. Visible idle encounter wakes up and chases mid-walk -> halts before dist<=1 enemy first-strike ambush
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'wake_chaser',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 5, y: 2 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      });
      scene.refreshViewModel();

      const farPt2 = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
      scene.handleStagePointerDown({
        x: farPt2.x,
        y: farPt2.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      // Step 0 -> (2, 3), dist to (5, 2) is 4 > aggroRadius 3, so walk stays active
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Step 1 -> (3, 3): enemy at (5, 2) wakes up & chases; auto-walk MUST cancel before (4, 3) ambush!
      for (let i = 0; i < 25; i += 1) {
        scene.update(1500 + 50 * (i + 1), 50);
      }
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 3, y: 3 });

      // 3. Direct pre-step ambush ring guard in isExploreAutoWalkNextStepBlockedByHazard + scene mid-walk protection
      const chaseBase = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.runState = chaseBase;
      scene.refreshViewModel();

      const farPt3 = computeTileCenterInViewport(scene.stageDungeonView, 8, 3);
      scene.handleStagePointerDown({
        x: farPt3.x,
        y: farPt3.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      // Place a visible chasing monster at (3, 2) (dist=1 from next queued step (3, 3))
      const chaserDungeon: DungeonFloor = {
        ...scene.runState!.dungeon,
        encounters: [
          {
            id: 'side_ambusher',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 3, y: 2 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      };
      expect(scene.isExploreAutoWalkNextStepBlockedByHazard(chaserDungeon, 3, 3, false)).toBe(true);

      // Hidden chasing monster (visible=false) must NOT leak via hazard guard
      const hiddenVis = [...chaserDungeon.visible];
      hiddenVis[2 * 11 + 3] = false;
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          { ...chaserDungeon, visible: hiddenVis },
          3,
          3,
          false,
        ),
      ).toBe(false);

      // Idle monster at (3, 2) does NOT trigger dist<=1 ambush guard
      expect(
        scene.isExploreAutoWalkNextStepBlockedByHazard(
          {
            ...chaserDungeon,
            encounters: [{ ...chaserDungeon.encounters[0]!, aiState: 'idle' }],
          },
          3,
          3,
          false,
        ),
      ).toBe(false);

      // Live update() must halt at (2, 3) instead of stepping into (3, 3) ambush
      scene.runState = { ...scene.runState!, dungeon: chaserDungeon };
      for (let i = 0; i < 10; i += 1) {
        scene.update(3200 + 50 * (i + 1), 50);
      }
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1 R2] detours around visible chasing dist<=1 ambush rings in BFS, guards Step-0 in tryStartExploreAutoWalkFromStageClick, blocks sealed corridors, and never leaks fog', () => {
    const { compute, codeToDir, maxSteps } = getComputeExploreAutoWalkPath();
    const outDirs = new Uint8Array(maxSteps);
    const outX = new Int16Array(maxSteps);
    const outY = new Int16Array(maxSteps);

    // (a) Open room: visible chasing encounter at (2, 2), playerPos = (1, 3), click (5, 3)
    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [
        {
          id: 'open_chaser',
          speciesId: CONTENT_PACK.species[0]!.id,
          pos: { x: 2, y: 2 },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
      ],
    });
    expect(openState.dungeon.visible[2 * 9 + 2]).toBe(true);

    // Pure BFS must avoid (2, 2) AND its 4 orthogonal ambush-ring neighbors (2, 3), (1, 2), (3, 2), (2, 1)
    const detourLen = compute(openState.dungeon, 5, 3, outDirs, outX, outY);
    expect(detourLen).toBe(6);
    const detourPts = replayPath({ x: 1, y: 3 }, outDirs, detourLen, codeToDir);
    expect(detourPts[0]).toEqual({ x: 1, y: 4 });
    expect(detourPts[detourPts.length - 1]).toEqual({ x: 5, y: 3 });
    for (const p of detourPts) {
      expect(Math.abs(p.x - 2) + Math.abs(p.y - 2)).toBeGreaterThan(1);
    }

    // Idle or resolved encounter at (2, 2) does NOT mark (2, 3) as impassable -> straight 4-step path
    const idleLen = compute(
      {
        ...openState.dungeon,
        encounters: [{ ...openState.dungeon.encounters[0]!, aiState: 'idle' }],
      },
      5,
      3,
      outDirs,
      outX,
      outY,
    );
    expect(idleLen).toBe(4);
    const resolvedLen = compute(
      {
        ...openState.dungeon,
        encounters: [{ ...openState.dungeon.encounters[0]!, resolved: true }],
      },
      5,
      3,
      outDirs,
      outX,
      outY,
    );
    expect(resolvedLen).toBe(4);

    // (c) Fog-of-war control: (2, 2) visible = false MUST NOT leak chasing ambush ring
    const fogVis = [...openState.dungeon.visible];
    fogVis[2 * 9 + 2] = false;
    const fogLen = compute({ ...openState.dungeon, visible: fogVis }, 5, 3, outDirs, outX, outY);
    expect(fogLen).toBe(4);
    expect(replayPath({ x: 1, y: 3 }, outDirs, fogLen, codeToDir).some((p) => p.x === 2 && p.y === 3)).toBe(
      true,
    );

    const { scene } = mountHeadlessScene();
    try {
      // Live open room click (5, 3): steps down to (1, 4), detours around (2, 3), NEVER triggers ambush
      scene.runState = openState;
      scene.refreshViewModel();
      const openDestPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerDown({
        x: openDestPt.x,
        y: openDestPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 4 });
      for (let i = 0; i < 12; i += 1) {
        scene.update(50 * (i + 1), 50);
      }
      expect(scene.runState?.phase).toBe('explore');

      // (b) Corridor bottleneck sealed by visible chasing ambush ring at (2, 2)
      const corridorWalls: Point[] = [];
      for (let x = 1; x <= 7; x += 1) {
        corridorWalls.push({ x, y: 1 }, { x, y: 4 }, { x, y: 5 });
        if (x >= 3) {
          corridorWalls.push({ x, y: 2 });
        }
      }
      const corridorState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        walls: corridorWalls,
        encounters: [
          {
            id: 'corridor_chaser',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 2, y: 2 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      });
      expect(corridorState.dungeon.visible[2 * 9 + 2]).toBe(true);
      expect(compute(corridorState.dungeon, 5, 3, outDirs, outX, outY)).toBe(0);

      scene.runState = corridorState;
      scene.refreshViewModel();
      const corridorDestPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      expect(scene.tryStartExploreAutoWalkFromStageClick(corridorDestPt.x, corridorDestPt.y)).toBeNull();
      scene.handleStagePointerDown({
        x: corridorDestPt.x,
        y: corridorDestPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 3 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Direct Step-0 guard check: clicking a visible chasing encounter at dist=2 ((3, 3) from (1, 3))
      // BFS allows targetIdx=(3, 3) (len=2, Step-0=(2, 3)), so tryStartExploreAutoWalkFromStageClick
      // MUST block Step-0 via isExploreAutoWalkNextStepBlockedByHazard instead of walking into ambush!
      const dist2ChaserState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'dist2_chaser',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 3, y: 3 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      });
      scene.runState = dist2ChaserState;
      scene.refreshViewModel();
      const chaserDist2Pt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      expect(scene.tryStartExploreAutoWalkFromStageClick(chaserDist2Pt.x, chaserDist2Pt.y)).toBeNull();
      scene.handleStagePointerDown({
        x: chaserDist2Pt.x,
        y: chaserDist2Pt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 3 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);

      // Clicking a visible chasing encounter at dist=3 ((4, 3) from (1, 3)): Step-0=(2, 3) is safe (dist 2 > 1)
      const dist3ChaserState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [
          {
            id: 'dist3_chaser',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 4, y: 3 },
            tier: 'common',
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      });
      scene.runState = dist3ChaserState;
      scene.refreshViewModel();
      const chaserDist3Pt = computeTileCenterInViewport(scene.stageDungeonView, 4, 3);
      expect(scene.tryStartExploreAutoWalkFromStageClick(chaserDist3Pt.x, chaserDist3Pt.y)).toBe('right');
      expect(scene.exploreAutoWalkLen).toBe(3);
      scene.clearExploreAutoWalkPath(false);

      // Direct adjacent click (dist=1) into (2, 3) next to visible chasing (2, 2) preserves R68 single-step
      scene.runState = openState;
      scene.refreshViewModel();
      const adjRingPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 3);
      scene.handleStagePointerDown({
        x: adjRingPt.x,
        y: adjRingPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });
      scene.dispatch({ type: 'restart' });

      // Live fog-of-war control: (2, 2) visible = false -> tryStartExploreAutoWalkFromStageClick routes straight (len 4)
      scene.runState = {
        ...openState,
        dungeon: { ...openState.dungeon, visible: fogVis },
      };
      scene.refreshViewModel();
      const fogDestPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      expect(scene.tryStartExploreAutoWalkFromStageClick(fogDestPt.x, fogDestPt.y)).toBe('right');
      expect(scene.exploreAutoWalkLen).toBe(4);
      expect(scene.exploreAutoWalkStepX[0]).toBe(2);
      expect(scene.exploreAutoWalkStepY[0]).toBe(3);
      scene.clearExploreAutoWalkPath(false);

      // Missing visible array fails closed without leaking chasing ambush ring
      scene.runState = {
        ...openState,
        dungeon: {
          ...openState.dungeon,
          visible: undefined as unknown as boolean[],
        },
      };
      scene.refreshViewModel();
      expect(scene.tryStartExploreAutoWalkFromStageClick(fogDestPt.x, fogDestPt.y)).toBe('right');
      expect(scene.exploreAutoWalkLen).toBe(4);
      scene.clearExploreAutoWalkPath(false);
    } finally {
      scene.dispose();
    }
  });
});
