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
import { PALETTE, withAlpha } from '../src/render/palette';
import { disposeTileCaches, type DungeonRenderView } from '../src/render/tiles';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import {
  computeExploreAutoWalkPath,
  ExploreScene,
  MAX_EXPLORE_AUTOWALK_STEPS,
  type ExploreAutoWalkCorrodeTideLike,
} from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type Room,
  type RunState,
  type SecretRoomNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// Type alias mirroring expected R73 export so BEFORE-RED fails cleanly at runtime on missing export
type ExploreHoverTileKind = 'none' | 'safe' | 'interact' | 'hazard';
type ClassifyExploreHoverTileFn = (params: {
  readonly dungeon: unknown;
  readonly tileX: number;
  readonly tileY: number;
  readonly canAct?: boolean;
  readonly isAutoWalkActive?: boolean;
  readonly pathLen?: number;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly trapMode?: boolean;
  readonly corrodeTide?: ExploreAutoWalkCorrodeTideLike | null;
  readonly floorThemeTurn?: number;
}) => ExploreHoverTileKind;

function getClassifyHoverHelper(): ClassifyExploreHoverTileFn {
  const fn = (
    ExploreSceneModule as unknown as {
      classifyExploreHoverTileKind?: ClassifyExploreHoverTileFn;
    }
  ).classifyExploreHoverTileKind;
  expect(typeof fn).toBe('function');
  return fn!;
}

// =============================================================================
// Minimal Headless Canvas & DOM Harness
// =============================================================================

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFinite: string[];
  readonly strokeStyles: unknown[];
  readonly fillStyles: unknown[];
  readonly strokeCount: () => number;
  readonly fillCount: () => number;
  readonly arcCount: () => number;
  readonly reset: () => void;
}

function createCanvasSpyCtx(): SpyCtxHandle {
  const nonFinite: string[] = [];
  const strokeStyles: unknown[] = [];
  const fillStyles: unknown[] = [];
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
      check('miterLimit', [v]);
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
      fillStyles.push(fillStyle);
    },
    stroke: () => {
      strokes += 1;
      strokeStyles.push(strokeStyle);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      fills += 1;
      fillStyles.push(fillStyle);
      check('fillRect', [x, y, w, h]);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      strokes += 1;
      strokeStyles.push(strokeStyle);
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
    strokeStyles,
    fillStyles,
    strokeCount: () => strokes,
    fillCount: () => fills,
    arcCount: () => arcs,
    reset: () => {
      nonFinite.length = 0;
      strokeStyles.length = 0;
      fillStyles.length = 0;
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
    location: {
      search:
        options?.search ??
        '?new=1&seed=7301&sanctuary=1&vault=1&altar=1&eliteTrial=1&secretRoom=1&trap=1',
    },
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
): {
  readonly x: number;
  readonly y: number;
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
} {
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

function makeEncounter(id: string, x: number, y: number, resolved = false): EncounterNode {
  return {
    id,
    speciesId: CONTENT_PACK.species[0]!.id,
    pos: { x, y },
    tier: 'common',
    aiState: 'idle',
    aggroRadius: 0,
    resolved,
  };
}

function makeTrap(
  id: string,
  x: number,
  y: number,
  opts?: { triggered?: boolean; disarmed?: boolean; visible?: boolean },
): TrapNode {
  return {
    id,
    kind: 'spike_plate',
    pos: { x, y },
    triggered: opts?.triggered ?? false,
    disarmed: opts?.disarmed ?? false,
    ...(opts?.visible !== undefined ? { visible: opts.visible } : { visible: true }),
  };
}

function buildControlledRunState(options?: {
  readonly width?: number;
  readonly height?: number;
  readonly playerPos?: Point;
  readonly walls?: readonly Point[];
  readonly unexplored?: readonly Point[];
  readonly invisible?: readonly Point[];
  readonly stairsPos?: Point;
  readonly stairsUnlocked?: boolean;
  readonly traps?: readonly TrapNode[];
  readonly encounters?: readonly EncounterNode[];
  readonly shrines?: DungeonFloor['shrines'];
  readonly sanctuaries?: DungeonFloor['sanctuaries'];
  readonly vaults?: DungeonFloor['vaults'];
  readonly altars?: DungeonFloor['altars'];
  readonly eliteTrials?: DungeonFloor['eliteTrials'];
  readonly secretRooms?: readonly SecretRoomNode[];
  readonly allExplored?: boolean;
  readonly allVisible?: boolean;
  readonly floorTheme?: RunState['floorTheme'];
  readonly floorThemeMode?: boolean;
  readonly trapMode?: boolean;
  readonly tick?: number;
}): RunState {
  const base = createRun(7301, {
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
  const height = options?.height ?? 7;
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
  const playerPos = options?.playerPos ?? { x: 1, y: 3 };
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
    kind: 'spawn',
  };

  let floor: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: options?.stairsUnlocked ?? true,
    tiles,
    rooms: [room],
    playerPos,
    stairsPos,
    encounters: [...(options?.encounters ?? [])],
    shrines: [...(options?.shrines ?? [])],
    sanctuaries: [...(options?.sanctuaries ?? [])],
    vaults: [...(options?.vaults ?? [])],
    altars: [...(options?.altars ?? [])],
    eliteTrials: [...(options?.eliteTrials ?? [])],
    traps: [...(options?.traps ?? [])],
    secretRooms: [...(options?.secretRooms ?? [])],
    visionRadius: 12,
    explored: new Array<boolean>(width * height).fill(options?.allExplored ?? true),
    visible: new Array<boolean>(width * height).fill(options?.allVisible ?? true),
  };

  if (options?.allExplored === false && options?.allVisible === undefined) {
    floor = updateFloorVisibility(floor);
  }
  if ((options?.unexplored?.length ?? 0) > 0 || (options?.invisible?.length ?? 0) > 0) {
    const exp = [...floor.explored];
    const vis = [...floor.visible];
    for (const pt of options?.unexplored ?? []) {
      exp[pt.y * width + pt.x] = false;
      vis[pt.y * width + pt.x] = false;
    }
    for (const pt of options?.invisible ?? []) {
      vis[pt.y * width + pt.x] = false;
    }
    floor = { ...floor, explored: exp, visible: vis };
  }

  return {
    ...base,
    tick: options?.tick ?? base.tick,
    phase: 'explore',
    battle: null,
    dungeon: floor,
    ...(options?.floorThemeMode !== undefined ? { floorThemeMode: options.floorThemeMode } : {}),
    ...(options?.floorTheme !== undefined ? { floorTheme: options.floorTheme } : {}),
  };
}

interface HeadlessSceneHandle {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  baseCampOpen: boolean;
  battleEntrance: { reset(): void };
  secretRevealBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  codexModal: { open(codex: UiViewModel['codex']): void; close(): void; isOpen(): boolean } | null;
  chronicleModal: {
    open(summary: unknown, opts?: unknown): void;
    close(): void;
    isOpen(): boolean;
  } | null;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkDestHadVisibleEncounter: boolean;
  exploreHoverTileX: number;
  exploreHoverTileY: number;
  exploreHoverKind: ExploreHoverTileKind;
  exploreHoverPathLen: number;
  exploreHoverDirs: Uint8Array;
  exploreHoverStepX: Int16Array;
  exploreHoverStepY: Int16Array;
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  redrawStage(): void;
  dispatch(input: Input, continuous?: boolean, carryoverSec?: number): void;
  hasActiveExploreAutoWalk(): boolean;
  clearExploreAutoWalkPath(markDirty?: boolean): void;
  tryStartExploreAutoWalkFromStageClick(stageX: number, stageY: number): Direction | null;
  hasActiveExploreHoverPreview(): boolean;
  ensureExploreHoverBuffers(): void;
  clearExploreHoverPreview(markDirty?: boolean, clearCursor?: boolean): void;
  updateExploreHoverPreview(stageX: number, stageY: number): void;
  clearHeldMovement(): void;
  clearTransientFloorAndBattleRefs(): void;
  toggleCodex(): void;
  openChronicle(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
  resolveExploreAdjacentSecretWallClickDir(stageX: number, stageY: number): Direction | null;
  getCurrentChronicleSummary(): unknown;
  handleStagePointerMove(pointer: {
    x: number;
    y: number;
    event?: { target?: unknown };
  } | null): void;
  handleStagePointerOut(): void;
  handleStagePointerDown(pointer: {
    x: number;
    y: number;
    button?: number;
    rightButtonDown?: () => boolean;
    event?: { target?: unknown };
  }): void;
  onKeyDown(event: Partial<KeyboardEvent>): void;
}

function mountHeadlessScene(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
}): {
  readonly scene: HeadlessSceneHandle;
  readonly spyCtx: SpyCtxHandle;
  readonly env: InstalledEnv;
} {
  const env = installFakeEnv(options);
  activeEnv = env;
  const spyCtx = createCanvasSpyCtx();
  phaserTexturesState.nextCtx = spyCtx.ctx;
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as HeadlessSceneHandle;
  scene.create();
  return { scene, spyCtx, env };
}

afterEach(() => {
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. Pure Helper: classifyExploreHoverTileKind
// =============================================================================

describe('R73 pure helper classifyExploreHoverTileKind', () => {
  it('classifies safe floor, self-tile & distant landmarks, unlocked vs locked stairs, and mode toggles', () => {
    const classify = getClassifyHoverHelper();
    const state = buildControlledRunState({
      width: 11,
      height: 7,
      playerPos: { x: 2, y: 3 },
      stairsPos: { x: 8, y: 3 },
      stairsUnlocked: true,
      shrines: [
        { id: 'shrine_active', pos: { x: 4, y: 2 }, claimed: false },
        { id: 'shrine_claimed', pos: { x: 5, y: 2 }, claimed: true },
      ],
      sanctuaries: [
        { id: 'sanc_active', pos: { x: 4, y: 3 }, used: false },
        { id: 'sanc_used', pos: { x: 5, y: 3 }, used: true },
      ],
      vaults: [
        { id: 'vault_active', pos: { x: 4, y: 4 }, opened: false, alertRadius: 5 },
        { id: 'vault_opened', pos: { x: 5, y: 4 }, opened: true, alertRadius: 5 },
      ],
      altars: [
        {
          id: 'altar_active',
          pos: { x: 6, y: 2 },
          kind: 'vitality_pact',
          used: false,
          hpCostPct: 20,
        },
        {
          id: 'altar_used',
          pos: { x: 7, y: 2 },
          kind: 'vitality_pact',
          used: true,
          hpCostPct: 20,
        },
      ],
      eliteTrials: [
        {
          id: 'trial_active',
          pos: { x: 6, y: 4 },
          resolved: false,
          accepted: false,
        } as unknown as NonNullable<DungeonFloor['eliteTrials']>[number],
        {
          id: 'trial_done',
          pos: { x: 7, y: 4 },
          resolved: true,
          accepted: true,
        } as unknown as NonNullable<DungeonFloor['eliteTrials']>[number],
      ],
      secretRooms: [
        {
          id: 'sr_revealed',
          pos: { x: 6, y: 3 },
          crackedWallPos: { x: 5, y: 1 },
          revealed: true,
          claimed: false,
        } as unknown as SecretRoomNode,
        {
          id: 'sr_hidden',
          pos: { x: 7, y: 3 },
          crackedWallPos: { x: 3, y: 0 },
          revealed: false,
          claimed: false,
        } as unknown as SecretRoomNode,
      ],
    });
    const floor = state.dungeon;

    // Empty self-tile -> 'none'; adjacent/distant floor -> 'safe'
    expect(classify({ dungeon: floor, tileX: 2, tileY: 3 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 3, tileY: 3 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 8, tileY: 2 })).toBe('safe');

    // Distant active landmarks & unlocked stairs -> 'interact'
    expect(classify({ dungeon: floor, tileX: 8, tileY: 3 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 4, tileY: 2 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 4, tileY: 3 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 4, tileY: 4 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 2 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 4 })).toBe('interact');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 3 })).toBe('interact');

    // Unrevealed secret room MUST NOT leak 'interact'
    expect(classify({ dungeon: floor, tileX: 7, tileY: 3 })).toBe('safe');

    // Claimed/used/opened/resolved landmarks fall back to 'safe'
    expect(classify({ dungeon: floor, tileX: 5, tileY: 2 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 5, tileY: 3 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 5, tileY: 4 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 7, tileY: 2 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 7, tileY: 4 })).toBe('safe');

    // Locked stairs fall back to 'safe'
    const lockedFloor = { ...floor, stairsUnlocked: false };
    expect(classify({ dungeon: lockedFloor, tileX: 8, tileY: 3 })).toBe('safe');

    // Mode flag suppression
    expect(classify({ dungeon: floor, tileX: 4, tileY: 3, sanctuaryMode: false })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 4, tileY: 4, vaultMode: false })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 2, altarMode: false })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 4, eliteTrialMode: false })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 6, tileY: 3, secretRoomMode: false })).toBe('safe');

    // Self-tile on active shrine or unlocked stairs -> 'interact'
    expect(
      classify({ dungeon: { ...floor, playerPos: { x: 4, y: 2 } }, tileX: 4, tileY: 2 }),
    ).toBe('interact');
    expect(
      classify({ dungeon: { ...floor, playerPos: { x: 8, y: 3 } }, tileX: 8, tileY: 3 }),
    ).toBe('interact');
    expect(
      classify({ dungeon: { ...lockedFloor, playerPos: { x: 8, y: 3 } }, tileX: 8, tileY: 3 }),
    ).toBe('none');
  });

  it('classifies adjacent visible cracked secret wall as interact while hiding unseen/non-adjacent/disabled walls', () => {
    const classify = getClassifyHoverHelper();
    const state = buildControlledRunState({
      width: 9,
      height: 5,
      playerPos: { x: 3, y: 2 },
      walls: [{ x: 4, y: 2 }],
      secretRooms: [
        {
          id: 'sr_wall',
          pos: { x: 5, y: 2 },
          crackedWallPos: { x: 4, y: 2 },
          revealed: false,
          claimed: false,
        } as unknown as SecretRoomNode,
      ],
    });
    const floor = state.dungeon;

    // Adjacent visible cracked secret wall -> 'interact'
    expect(classify({ dungeon: floor, tileX: 4, tileY: 2, secretRoomMode: true })).toBe('interact');

    // Normal adjacent wall -> 'none'
    expect(classify({ dungeon: floor, tileX: 3, tileY: 0, secretRoomMode: true })).toBe('none');

    // Mode disabled -> 'none'
    expect(classify({ dungeon: floor, tileX: 4, tileY: 2, secretRoomMode: false })).toBe('none');

    // Non-adjacent cracked secret wall -> 'none'
    expect(
      classify({
        dungeon: { ...floor, playerPos: { x: 2, y: 2 } },
        tileX: 4,
        tileY: 2,
        secretRoomMode: true,
      }),
    ).toBe('none');

    // Hidden cracked secret wall (visible[idx] === false) -> 'none'
    const blindVis = [...floor.visible];
    blindVis[2 * floor.width + 4] = false;
    expect(
      classify({
        dungeon: { ...floor, visible: blindVis },
        tileX: 4,
        tileY: 2,
        secretRoomMode: true,
      }),
    ).toBe('none');

    // Missing visible array fails closed -> 'none'
    expect(
      classify({
        dungeon: { ...floor, visible: undefined },
        tileX: 4,
        tileY: 2,
        secretRoomMode: true,
      }),
    ).toBe('none');
  });

  it('classifies visible encounters, active visible traps, and surging 4F corrode_tide as hazard without leaking hidden/unseen hazards', () => {
    const classify = getClassifyHoverHelper();
    const state = buildControlledRunState({
      width: 11,
      height: 7,
      playerPos: { x: 1, y: 3 },
      stairsPos: { x: 2, y: 3 },
      stairsUnlocked: true,
      invisible: [{ x: 4, y: 3 }],
      encounters: [
        // Visible encounter standing right on unlocked stairs -> hazard beats interact
        makeEncounter('enc_vis_stairs', 2, 3, false),
        // Resolved encounter -> safe
        makeEncounter('enc_done', 3, 2, true),
        // Unseen encounter in explored-but-dimmed tile -> MUST return 'safe' (FOV honesty!)
        makeEncounter('enc_unseen', 4, 3, false),
      ],
      traps: [
        makeTrap('trap_vis', 3, 3, { visible: true }),
        makeTrap('trap_hidden', 3, 4, { visible: false }),
        makeTrap('trap_triggered', 2, 4, { visible: true, triggered: true }),
        makeTrap('trap_disarmed', 2, 2, { visible: true, disarmed: true }),
      ],
    });
    const floor = state.dungeon;

    expect(classify({ dungeon: floor, tileX: 2, tileY: 3 })).toBe('hazard');
    expect(classify({ dungeon: floor, tileX: 3, tileY: 2 })).toBe('safe');
    // FOV honesty: unseen encounter & missing visible mask NEVER leak 'hazard'
    expect(classify({ dungeon: floor, tileX: 4, tileY: 3 })).toBe('safe');
    expect(classify({ dungeon: { ...floor, visible: undefined }, tileX: 2, tileY: 3 })).toBe(
      'interact',
    );

    // Traps: visible active -> hazard; hidden/triggered/disarmed -> safe
    expect(classify({ dungeon: floor, tileX: 3, tileY: 3 })).toBe('hazard');
    expect(classify({ dungeon: floor, tileX: 3, tileY: 4 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 2, tileY: 4 })).toBe('safe');
    expect(classify({ dungeon: floor, tileX: 2, tileY: 2 })).toBe('safe');

    // 4F corrode_tide flooded tile: arrival-turn surge after effectiveSteps -> 'hazard'
    const cleanFloor = buildControlledRunState({
      width: 11,
      height: 5,
      playerPos: { x: 1, y: 2 },
    }).dungeon;
    const floodedMask = new Array<boolean>(cleanFloor.width * cleanFloor.height).fill(false);
    floodedMask[2 * cleanFloor.width + 2] = true; // dist 1
    floodedMask[2 * cleanFloor.width + 3] = true; // dist 2
    floodedMask[2 * cleanFloor.width + 4] = true; // dist 3

    // Period 4: mod 0/1 calm, mod 2 warning, mod 3 surge
    // Turn 2 (warning -> next step surges): adjacent (dist 1) flooded tile arrives on surge -> 'hazard'
    const tideWarning: ExploreAutoWalkCorrodeTideLike = { period: 4, turn: 2, floodedMask };
    expect(
      classify({ dungeon: cleanFloor, tileX: 2, tileY: 2, corrodeTide: tideWarning }),
    ).toBe('hazard');
    // Dry tile stays safe even during warning
    expect(
      classify({ dungeon: cleanFloor, tileX: 1, tileY: 1, corrodeTide: tideWarning }),
    ).toBe('safe');

    // Turn 1 (calm -> turn+1=2 warning, turn+2=3 surge): dist 1 safe, dist 2 (arrives on surge) hazard
    const tideCalmArrival: ExploreAutoWalkCorrodeTideLike = { period: 4, turn: 1, floodedMask };
    expect(
      classify({ dungeon: cleanFloor, tileX: 2, tileY: 2, corrodeTide: tideCalmArrival }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: cleanFloor,
        tileX: 3,
        tileY: 2,
        corrodeTide: tideCalmArrival,
        pathLen: 2,
      }),
    ).toBe('hazard');
    // Phase-only fallback without period
    expect(
      classify({
        dungeon: cleanFloor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { phase: 'warning', floodedMask },
      }),
    ).toBe('hazard');
    // Invalid period & huge turn stay safe and never throw
    expect(
      classify({
        dungeon: cleanFloor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: 1, turn: 0, floodedMask },
      }),
    ).toBe('safe');
    expect(() =>
      classify({
        dungeon: cleanFloor,
        tileX: 3,
        tileY: 2,
        corrodeTide: { period: 4, turn: Number.MAX_SAFE_INTEGER, floodedMask },
        pathLen: 2,
      }),
    ).not.toThrow();
  });

  it('returns none for unexplored void, unreachable bottlenecks, sparse holes, malformed dungeons, and active auto-walk', () => {
    const classify = getClassifyHoverHelper();
    const state = buildControlledRunState({
      width: 7,
      height: 5,
      playerPos: { x: 1, y: 2 },
      unexplored: [{ x: 2, y: 1 }],
      walls: [
        { x: 3, y: 1 },
        { x: 3, y: 2 },
        { x: 3, y: 3 },
      ],
    });
    const floor = state.dungeon;

    // Unexplored tile & wall & out of bounds & non-integer
    expect(classify({ dungeon: floor, tileX: 2, tileY: 1 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 3, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: -1, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 7, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 2.5, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: Number.NaN, tileY: 2 })).toBe('none');

    // Explored tile on far side of solid wall -> unreachable -> 'none'
    expect(classify({ dungeon: floor, tileX: 5, tileY: 2 })).toBe('none');

    // Explicit suppression flags & invalid pathLen
    expect(classify({ dungeon: floor, tileX: 2, tileY: 2, canAct: false })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 2, tileY: 2, isAutoWalkActive: true })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 2, tileY: 3, pathLen: 0 })).toBe('none');
    expect(classify({ dungeon: floor, tileX: 2, tileY: 3, pathLen: 1 })).toBe('none');

    // Sparse tile hole -> 'none'
    const sparseTiles = [...floor.tiles];
    delete sparseTiles[2 * floor.width + 2];
    expect(classify({ dungeon: { ...floor, tiles: sparseTiles }, tileX: 2, tileY: 2 })).toBe(
      'none',
    );

    // Malformed dungeons
    expect(classify({ dungeon: null, tileX: 1, tileY: 1 })).toBe('none');
    expect(classify({ dungeon: undefined, tileX: 1, tileY: 1 })).toBe('none');
    expect(classify({ dungeon: { ...floor, width: 0 }, tileX: 0, tileY: 0 })).toBe('none');
    expect(classify({ dungeon: { ...floor, tiles: [] }, tileX: 2, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: { ...floor, explored: [] }, tileX: 2, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: { ...floor, explored: undefined }, tileX: 2, tileY: 2 })).toBe(
      'none',
    );
    expect(classify({ dungeon: { ...floor, playerPos: { x: -1, y: 0 } }, tileX: 2, tileY: 2 })).toBe(
      'none',
    );
  });
});

// =============================================================================
// 2. Pointer Move Caching, Semantic Tint, Non-Vacuous Canvas Deltas & Idle Cost
// =============================================================================

describe('R73 ExploreScene hover preview caching, rendering deltas, and zero idle redraws', () => {
  it('caches pointer moves within the same tile (0 stageDirty flips) and renders non-vacuous ghost dots + semantic brackets', () => {
    const { scene, spyCtx } = mountHeadlessScene({ reducedMotion: false });
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
        stairsPos: { x: 9, y: 5 },
        stairsUnlocked: true,
        shrines: [{ id: 's_hover', pos: { x: 4, y: 2 }, claimed: false }],
        traps: [makeTrap('t_hover', 4, 4, { visible: true })],
      });
      scene.refreshViewModel();
      scene.redrawStage();
      scene.stageDirty = false;

      // Capture baseline cleared full-motion counts
      spyCtx.reset();
      scene.redrawStage();
      const baseFullArcs = spyCtx.arcCount();
      const baseFullStrokes = spyCtx.strokeCount();
      const baseFullFills = spyCtx.fillCount();
      expect(spyCtx.nonFinite).toEqual([]);

      // Move onto (6, 3): 5 steps -> 4 intermediate ghost dots + 1 destination bracket reticle
      const safePt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: safePt.x,
        y: safePt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
      expect(scene.exploreHoverTileX).toBe(6);
      expect(scene.exploreHoverTileY).toBe(3);
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(5);
      expect(mockCanvasStyle.cursor).toBe('pointer');
      expect(scene.stageDirty).toBe(true);

      // Wiggling inside the SAME tile (6, 3) MUST NOT flip stageDirty
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: safePt.x + 6,
        y: safePt.y - 6,
        event: { target: mockCanvasObj },
      });
      scene.handleStagePointerMove({
        x: safePt.x - 8,
        y: safePt.y + 5,
        event: { target: mockCanvasObj },
      });
      expect(scene.stageDirty).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('pointer');

      // Full-motion rendering delta: 4 intermediate * 3 arcs (halo + ink + dot) = +12 arcs, +2 strokes, +13 fills
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.nonFinite).toEqual([]);
      const hoverFullArcs = spyCtx.arcCount();
      const hoverFullStrokes = spyCtx.strokeCount();
      const hoverFullFills = spyCtx.fillCount();
      expect(hoverFullArcs - baseFullArcs).toBe(12);
      expect(hoverFullStrokes - baseFullStrokes).toBe(2);
      expect(hoverFullFills - baseFullFills).toBe(13);
      expect(spyCtx.strokeStyles).toContain(withAlpha(PALETTE.amberPrimary, 0.94));

      // Reduced-motion calm rendering: ZERO halos (4 * 2 = +8 arcs) and ZERO interior wash (+8 fills)
      scene.reducedMotion = true;
      spyCtx.reset();
      scene.redrawStage();
      const hoverCalmArcs = spyCtx.arcCount();
      const hoverCalmStrokes = spyCtx.strokeCount();
      const hoverCalmFills = spyCtx.fillCount();
      expect(spyCtx.nonFinite).toEqual([]);
      expect(hoverFullArcs - hoverCalmArcs).toBe(4);
      expect(hoverCalmStrokes - baseFullStrokes).toBe(2);

      // Reduced-stimulus matches reduced-motion exactly
      scene.reducedMotion = false;
      scene.reducedStimulus = true;
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.arcCount()).toBe(hoverCalmArcs);
      expect(spyCtx.strokeCount()).toBe(hoverCalmStrokes);
      expect(spyCtx.fillCount()).toBe(hoverCalmFills);

      // Compare calm hover against calm cleared baseline
      scene.clearExploreHoverPreview();
      spyCtx.reset();
      scene.redrawStage();
      const baseCalmArcs = spyCtx.arcCount();
      const baseCalmStrokes = spyCtx.strokeCount();
      const baseCalmFills = spyCtx.fillCount();
      expect(hoverCalmArcs - baseCalmArcs).toBe(8);
      expect(hoverCalmStrokes - baseCalmStrokes).toBe(2);
      expect(hoverCalmFills - baseCalmFills).toBe(8);

      // Semantic tints: 'interact' (warm gold amberBright) & 'hazard' (dangerCoral)
      scene.reducedStimulus = false;

      // Adjacent tile (dist=1): 0 intermediate dots, +2 strokes, +1 fill full motion vs +0 calm
      const adjPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 3);
      scene.handleStagePointerMove({
        x: adjPt.x,
        y: adjPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(0);
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.arcCount() - baseFullArcs).toBe(0);
      expect(spyCtx.strokeCount() - baseFullStrokes).toBe(2);
      expect(spyCtx.fillCount() - baseFullFills).toBe(1);

      const shrinePt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerMove({
        x: shrinePt.x,
        y: shrinePt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('interact');
      expect(mockCanvasStyle.cursor).toBe('pointer');
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.strokeStyles).toContain(withAlpha(PALETTE.amberBright, 0.96));

      const trapPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 4);
      scene.handleStagePointerMove({
        x: trapPt.x,
        y: trapPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(mockCanvasStyle.cursor).toBe('pointer');
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.strokeStyles).toContain(withAlpha(PALETTE.dangerCoral, 0.98));

      // Moving onto invalid wall tile clears preview once; wiggling inside wall flips 0 stageDirty
      const wallPt = computeTileCenterInViewport(scene.stageDungeonView, 0, 0);
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: wallPt.x,
        y: wallPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.exploreHoverTileX).toBe(-1);
      expect(mockCanvasStyle.cursor).toBe('');
      expect(scene.stageDirty).toBe(true);

      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: wallPt.x + 4,
        y: wallPt.y + 4,
        event: { target: mockCanvasObj },
      });
      expect(scene.stageDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('produces 0 steady-state idle redraws while pointer rests stationary on a hovered tile', () => {
    const { scene, spyCtx } = mountHeadlessScene({ reducedMotion: true });
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();
      const targetPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: targetPt.x,
        y: targetPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);

      // Flush the single dirty redraw caused by entering (5, 3)
      scene.update(50, 50);
      expect(scene.stageDirty).toBe(false);

      // Subsequent ticks with stationary pointer MUST trigger 0 redraws
      spyCtx.reset();
      for (let i = 2; i <= 15; i += 1) {
        scene.update(i * 50, 50);
      }
      expect(spyCtx.strokeCount()).toBe(0);
      expect(spyCtx.fillCount()).toBe(0);
      expect(spyCtx.arcCount()).toBe(0);
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. FOV Privacy on Hover Ghost Path & Auto-Walk Suppression
// =============================================================================

describe('R73 hover ghost path FOV privacy and active auto-walk suppression', () => {
  it('never detours around an explored-but-unseen roaming encounter, but detours once visible', () => {
    const { scene } = mountHeadlessScene();
    try {
      // Unseen encounter sitting right at (3, 3) on shortest line (1, 3) -> (5, 3)
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        invisible: [{ x: 3, y: 3 }],
        encounters: [makeEncounter('roamer_dark', 3, 3, false)],
      });
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: destPt.x,
        y: destPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      // Straight line length = 4, stepping straight through (3, 3) without leaking roamer!
      expect(scene.exploreHoverPathLen).toBe(4);
      const unseenSteps: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        unseenSteps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(unseenSteps).toContain('3,3');

      // Hovering directly over the unseen encounter returns 'safe' (no hazard tint leak)
      const encPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerMove({
        x: encPt.x,
        y: encPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');

      // Now illuminate (3, 3): hovering (5, 3) detours safely (len 6) and hovering (3, 3) shows 'hazard'
      scene.runState = buildControlledRunState({
        width: 9,
        height: 7,
        playerPos: { x: 1, y: 3 },
        encounters: [makeEncounter('roamer_lit', 3, 3, false)],
      });
      scene.refreshViewModel();

      scene.handleStagePointerMove({
        x: destPt.x,
        y: destPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(6);
      const seenSteps: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        seenSteps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(seenSteps).not.toContain('3,3');

      scene.handleStagePointerMove({
        x: encPt.x,
        y: encPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');

      // Same-length detour shape change across tick update still flips stageDirty = true
      const baseDetour = buildControlledRunState({
        width: 7,
        height: 5,
        playerPos: { x: 1, y: 2 },
        walls: [{ x: 3, y: 2 }],
        encounters: [makeEncounter('shift_top', 3, 1, false)],
        tick: 10,
      });
      scene.runState = baseDetour;
      scene.refreshViewModel();
      const acrossPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 2);
      scene.handleStagePointerMove({
        x: acrossPt.x,
        y: acrossPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverPathLen).toBe(6);
      // Route passes through bottom lane (3, 3)
      const laneA: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        laneA.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(laneA).toContain('3,3');

      // Shift encounter to bottom lane (3, 3) on tick 11 without clearing hover first
      scene.runState = {
        ...baseDetour,
        tick: 11,
        dungeon: {
          ...baseDetour.dungeon,
          encounters: [makeEncounter('shift_bot', 3, 3, false)],
        },
      };
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: acrossPt.x,
        y: acrossPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverPathLen).toBe(6);
      expect(scene.stageDirty).toBe(true);
      const laneB: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        laneB.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(laneB).toContain('3,1');
    } finally {
      scene.dispose();
    }
  });

  it('clears and suppresses ghost hover preview while active R70 auto-walk is running', () => {
    const { scene, spyCtx } = mountHeadlessScene({ reducedMotion: true });
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 1, y: 3 },
      });
      scene.refreshViewModel();

      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 7, 3);
      scene.handleStagePointerMove({
        x: destPt.x,
        y: destPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
      expect(mockCanvasStyle.cursor).toBe('pointer');

      // Left-click starts auto-walk and immediately clears ghost hover preview
      scene.handleStagePointerDown({
        x: destPt.x,
        y: destPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // Moving pointer to another floor tile during active auto-walk stays suppressed
      const otherPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 1);
      scene.handleStagePointerMove({
        x: otherPt.x,
        y: otherPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // Only active R70 breadcrumbs draw (exact 9 calm arcs for 5 remaining steps)
      spyCtx.reset();
      scene.redrawStage();
      const activeArcs = spyCtx.arcCount();
      scene.clearExploreAutoWalkPath();
      spyCtx.reset();
      scene.redrawStage();
      const clearedArcs = spyCtx.arcCount();
      expect(activeArcs - clearedArcs).toBe(9);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Full Cancellation Matrix & Zero Listener Leaks
// =============================================================================

describe('R73 hover preview full cancellation matrix and listener hygiene', () => {
  it('clears on keydown, pointerout, DOM overlay, right-click, modals, battle, descend, visibilitychange, blur, launchHubRun, openBaseCampFromSettlement, and dispose', () => {
    const { scene, env } = mountHeadlessScene();
    try {
      const resetAndHover = (opts?: Parameters<typeof buildControlledRunState>[0]): void => {
        scene.baseCampOpen = false;
        scene.codexModal?.close();
        scene.chronicleModal?.close();
        scene.secretRevealBurst = null;
        scene.runState = buildControlledRunState({
          width: 11,
          height: 7,
          playerPos: { x: 1, y: 3 },
          stairsPos: { x: 1, y: 3 },
          stairsUnlocked: true,
          ...opts,
        });
        scene.refreshViewModel();
        const pt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({ x: pt.x, y: pt.y, event: { target: mockCanvasObj } });
        expect(scene.hasActiveExploreHoverPreview()).toBe(true);
        expect(mockCanvasStyle.cursor).toBe('pointer');
        scene.stageDirty = false;
      };

      // 1. Modifier-only keydown preserves hover; non-modifier WASD/Escape clears it
      resetAndHover();
      scene.onKeyDown({ code: 'ShiftLeft', key: 'Shift', preventDefault: () => {} });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
      expect(scene.stageDirty).toBe(false);
      scene.onKeyDown({ code: 'KeyD', key: 'd', preventDefault: () => {} });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      resetAndHover();
      scene.onKeyDown({ code: 'Escape', key: 'Escape', preventDefault: () => {} });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.stageDirty).toBe(true);
      expect(mockCanvasStyle.cursor).toBe('');

      // 2. pointerout / gameout clears
      resetAndHover();
      scene.handleStagePointerOut();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.stageDirty).toBe(true);
      expect(mockCanvasStyle.cursor).toBe('');

      // Clearing again while already cleared MUST NOT flip stageDirty
      scene.stageDirty = false;
      scene.clearExploreHoverPreview();
      expect(scene.stageDirty).toBe(false);

      // 3. DOM overlay element target clears
      resetAndHover();
      const pt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: pt.x,
        y: pt.y,
        event: { target: new FakeElement('button') },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 4. Right-click clears
      resetAndHover();
      scene.handleStagePointerDown({
        x: pt.x,
        y: pt.y,
        button: 2,
        rightButtonDown: () => true,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 5. Codex modal open clears
      resetAndHover();
      scene.toggleCodex();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 6. Chronicle modal open clears
      resetAndHover();
      scene.openChronicle();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 7. baseCampOpen clears on refreshViewModel & direct update() without refreshViewModel
      resetAndHover();
      scene.baseCampOpen = true;
      scene.refreshViewModel();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      resetAndHover();
      scene.baseCampOpen = true;
      scene.update(50, 50);
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 7b. Pending shrine modal & settlement phase clear hover preview + cursor
      resetAndHover();
      scene.runState = {
        ...scene.runState!,
        pendingShrineOffer: {
          shrineId: 'shrine_cancel',
          relicIds: [CONTENT_PACK.relics[0]!.id],
        },
      };
      scene.refreshViewModel();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      resetAndHover();
      scene.runState = {
        ...scene.runState!,
        phase: 'victory',
      };
      scene.refreshViewModel();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 8. Battle transition clears (and battle entrance input lock blocks hover)
      resetAndHover({
        encounters: [makeEncounter('enc_step', 2, 3, false)],
      });
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');
      scene.battleEntrance.reset();

      // 9. Floor descend clears
      resetAndHover();
      scene.dispatch({ type: 'descend' });
      expect(scene.runState?.floor).toBe(2);
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);

      // 10. visibilitychange hidden clears
      resetAndHover();
      env.doc.visibilityState = 'hidden';
      env.fireDocumentEvent('visibilitychange', {});
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');
      env.doc.visibilityState = 'visible';

      // 11. window blur clears
      resetAndHover();
      env.fireWindowEvent('blur', {});
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 12. clearHeldMovement & clearTransientFloorAndBattleRefs clear
      resetAndHover();
      scene.clearHeldMovement();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);

      resetAndHover();
      scene.clearTransientFloorAndBattleRefs();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);

      // 13. launchHubRun & openBaseCampFromSettlement clear
      resetAndHover();
      scene.launchHubRun({ seedOverride: 7309 });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      resetAndHover();
      scene.openBaseCampFromSettlement();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // 14. secretRevealBurst on target tile suppresses hover preview & cursor (parity with R68 guard)
      scene.baseCampOpen = false;
      scene.runState = buildControlledRunState({
        width: 9,
        height: 5,
        playerPos: { x: 3, y: 2 },
      });
      scene.refreshViewModel();
      scene.secretRevealBurst = { x: 4, y: 2, elapsedSec: 0, durationSec: 0.35 };
      const burstPt = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerMove({
        x: burstPt.x,
        y: burstPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');

      // Leave a hover active right before dispose() to prove teardown cleans it up
      scene.secretRevealBurst = null;
      scene.handleStagePointerMove({
        x: burstPt.x,
        y: burstPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
    } finally {
      scene.dispose();
    }

    expect(scene.hasActiveExploreHoverPreview()).toBe(false);
    expect(mockCanvasStyle.cursor).toBe('');
    expect(mockInputListeners.length).toBe(0);
    expect(env.windowListeners.length).toBe(0);
    expect(env.documentListeners.length).toBe(0);
  });
});

// =============================================================================
// 5. Bare Prototype Stub Safety & Omitted floor.visible Hardening
// =============================================================================

describe('R73 stub safety on bare Object.create(ExploreScene.prototype)', () => {
  it('handles bare prototype stubs and omitted/non-array floor.visible without throwing', () => {
    const bareStub = Object.create(ExploreScene.prototype) as HeadlessSceneHandle;

    expect(() => bareStub.hasActiveExploreHoverPreview()).not.toThrow();
    expect(bareStub.hasActiveExploreHoverPreview()).toBe(false);

    expect(() => bareStub.clearExploreHoverPreview()).not.toThrow();
    expect(bareStub.hasActiveExploreHoverPreview()).toBe(false);

    expect(() => bareStub.updateExploreHoverPreview(640, 360)).not.toThrow();
    expect(bareStub.hasActiveExploreHoverPreview()).toBe(false);

    expect(() => bareStub.ensureExploreHoverBuffers()).not.toThrow();
    expect(bareStub.exploreHoverDirs).toBeInstanceOf(Uint8Array);
    expect(bareStub.exploreHoverDirs.length).toBe(MAX_EXPLORE_AUTOWALK_STEPS);
    expect(bareStub.exploreHoverStepX).toBeInstanceOf(Int16Array);
    expect(bareStub.exploreHoverStepY).toBeInstanceOf(Int16Array);

    // Corrupted non-typed-array buffers with pathLen > 0 fail closed
    bareStub.exploreHoverKind = 'safe';
    bareStub.exploreHoverTileX = 4;
    bareStub.exploreHoverTileY = 3;
    bareStub.exploreHoverPathLen = 3;
    (bareStub as unknown as { exploreHoverStepX: unknown }).exploreHoverStepX = [1, 2, 3];
    expect(bareStub.hasActiveExploreHoverPreview()).toBe(false);

    bareStub.clearExploreHoverPreview(false);
    expect(bareStub.exploreHoverKind).toBe('none');
    expect(bareStub.exploreHoverTileX).toBe(-1);

    // resolveExploreAdjacentSecretWallClickDir with omitted / non-array floor.visible
    const state = buildControlledRunState({
      width: 9,
      height: 5,
      playerPos: { x: 3, y: 2 },
      walls: [{ x: 4, y: 2 }],
      secretRooms: [
        {
          id: 'sr_stub',
          pos: { x: 5, y: 2 },
          crackedWallPos: { x: 4, y: 2 },
          revealed: false,
          claimed: false,
        } as unknown as SecretRoomNode,
      ],
    });
    const stubView = { width: 9, height: 5, playerX: 3, playerY: 2 } as DungeonRenderView;
    const pt = computeTileCenterInViewport(stubView, 4, 2);
    bareStub.stageDungeonView = stubView;
    bareStub.runState = {
      ...state,
      secretRoomMode: true,
      dungeon: {
        ...state.dungeon,
        visible: undefined as unknown as boolean[],
      },
    };
    expect(() => bareStub.resolveExploreAdjacentSecretWallClickDir(pt.x, pt.y)).not.toThrow();
    expect(bareStub.resolveExploreAdjacentSecretWallClickDir(pt.x, pt.y)).toBeNull();

    bareStub.runState = {
      ...state,
      secretRoomMode: true,
      dungeon: {
        ...state.dungeon,
        visible: {} as unknown as boolean[],
      },
    };
    expect(() => bareStub.resolveExploreAdjacentSecretWallClickDir(pt.x, pt.y)).not.toThrow();
    expect(bareStub.resolveExploreAdjacentSecretWallClickDir(pt.x, pt.y)).toBeNull();
  });
});

// =============================================================================
// 6. Audit R1 Regression Fixes ([P1-1], [P2-1], [P2-2], [P2-3])
// =============================================================================

describe('R73 Audit R1 Regression Fixes ([P1-1], [P2-1], [P2-2], [P2-3])', () => {
  it('[P1-1] does not leak or detour around encounters when dungeon.visible is undefined, null, or non-array while preserving R70 default', () => {
    const classify = getClassifyHoverHelper();

    // Narrow 1-tile corridor at y=2 with unresolved encounter at (2, 2)
    const corridorState = buildControlledRunState({
      width: 6,
      height: 5,
      playerPos: { x: 1, y: 2 },
      walls: [
        { x: 2, y: 1 },
        { x: 2, y: 3 },
      ],
      encounters: [makeEncounter('enc_corridor', 2, 2, false)],
    });

    const missingVisibleVariants: readonly unknown[] = [undefined, null, { bad: true }];
    for (const rawVisible of missingVisibleVariants) {
      const blindCorridor = {
        ...corridorState.dungeon,
        visible: rawVisible as unknown as boolean[],
      };
      // Hover classifier (dist >= 2 without pathLen) MUST NOT block behind unseen encounter
      expect(classify({ dungeon: blindCorridor, tileX: 4, tileY: 2 })).toBe('safe');
    }

    // Open room: default R70 computeExploreAutoWalkPath still detours (len 6), while requireVisibleMask=true goes straight (len 4)
    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [makeEncounter('enc_mid', 3, 3, false)],
    });
    const dirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
    const stepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    const stepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    const openNoVis = { ...openState.dungeon, visible: undefined };
    expect(computeExploreAutoWalkPath(openNoVis, 5, 3, dirs, stepX, stepY)).toBe(6);
    const strictCall = computeExploreAutoWalkPath as (
      dungeon: typeof openNoVis,
      tx: number,
      ty: number,
      outDirs: Uint8Array,
      outX: Int16Array,
      outY: Int16Array,
      maxSteps: number,
      corrodeTide: ExploreAutoWalkCorrodeTideLike | null,
      requireVisibleMask: boolean,
    ) => number;
    expect(strictCall(openNoVis, 5, 3, dirs, stepX, stepY, MAX_EXPLORE_AUTOWALK_STEPS, null, true)).toBe(4);

    // Live ExploreScene hover preview (updateExploreHoverPreview) passes requireVisibleMask=true
    const { scene } = mountHeadlessScene();
    try {
      for (const rawVisible of missingVisibleVariants) {
        scene.runState = {
          ...openState,
          dungeon: {
            ...openState.dungeon,
            visible: rawVisible as unknown as boolean[],
          },
        };
        scene.refreshViewModel();
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({
          x: destPt.x,
          y: destPt.y,
          event: { target: mockCanvasObj },
        });
        expect(scene.exploreHoverKind).toBe('safe');
        expect(scene.exploreHoverPathLen).toBe(4);
        const steps: string[] = [];
        for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
          steps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
        }
        expect(steps).toContain('3,3');
      }
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] avoids MAX_SAFE_INTEGER period overflow, rejects explicit non-finite/non-numeric period fallback, and rejects pathLen < dist', () => {
    const classify = getClassifyHoverHelper();
    const floor = buildControlledRunState({
      width: 11,
      height: 5,
      playerPos: { x: 1, y: 2 },
    }).dungeon;
    const floodedMask = new Array<boolean>(floor.width * floor.height).fill(false);
    floodedMask[2 * floor.width + 2] = true; // dist 1
    floodedMask[2 * floor.width + 3] = true; // dist 2
    floodedMask[2 * floor.width + 5] = true; // dist 4

    const P = Number.MAX_SAFE_INTEGER;
    // turn = P - 3, steps = 2 -> arrivalMod = P - 1 (surge -> 'hazard')
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        pathLen: 2,
        corrodeTide: { period: P, turn: P - 3, floodedMask },
      }),
    ).toBe('hazard');
    // turn = P - 2, dist = 1 -> next step is P - 1 (imminent surge -> 'hazard')
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: P, turn: P - 2, floodedMask },
      }),
    ).toBe('hazard');
    // turn = P - 1, dist = 1 -> next step wraps overflow-free to 0 (calm -> 'safe')
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: P, turn: P - 1, floodedMask },
      }),
    ).toBe('safe');
    // turn = P - 4, dist = 4 -> wraps overflow-free to 0 (calm -> 'safe')
    expect(
      classify({
        dungeon: floor,
        tileX: 5,
        tileY: 2,
        pathLen: 4,
        corrodeTide: { period: P, turn: P - 4, floodedMask },
      }),
    ).toBe('safe');

    // Explicit non-finite / non-numeric period MUST NOT fall back to phase === 'warning'
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: Number.NaN, phase: 'warning', floodedMask },
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: Number.POSITIVE_INFINITY, phase: 'warning', floodedMask },
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { period: '4' as unknown as number, phase: 'warning', floodedMask },
      }),
    ).toBe('safe');
    // Omitted period (undefined) still honors phase === 'warning'
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { phase: 'warning', floodedMask },
      }),
    ).toBe('hazard');

    // Caller-supplied pathLen < Manhattan dist must be rejected as 'none'
    expect(classify({ dungeon: floor, tileX: 5, tileY: 2, pathLen: 2 })).toBe('none');
  });

  it('[P2-2] clears stale hover reticle and pointer cursor when playerGlide completes', () => {
    const { scene } = mountHeadlessScene();
    try {
      scene.runState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 2, y: 3 },
      });
      scene.refreshViewModel();

      // Simulate active step glide from (1, 3) -> (2, 3)
      const glideAccess = scene as unknown as {
        playerGlideFrom: Point | null;
        playerGlideTo: Point | null;
        playerGlideElapsedSec: number;
        playerGlideDurationSec: number;
      };
      glideAccess.playerGlideFrom = { x: 1, y: 3 };
      glideAccess.playerGlideTo = { x: 2, y: 3 };
      glideAccess.playerGlideElapsedSec = 0.02;
      glideAccess.playerGlideDurationSec = 0.1;

      const pt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: pt.x,
        y: pt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(true);
      expect(mockCanvasStyle.cursor).toBe('pointer');

      // Advance update() past playerGlideDurationSec (clamped per tick to MAX_DELTA_SEC) so glide finishes
      scene.update(50, 50);
      scene.update(100, 50);
      scene.update(150, 50);
      expect(glideAccess.playerGlideFrom).toBeNull();
      expect(glideAccess.playerGlideTo).toBeNull();
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.exploreHoverTileX).toBe(-1);
      expect(mockCanvasStyle.cursor).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('[P2-3] invalidates hover cache on floorThemeMode toggle & corrodeTide.turn fallback, and clears hover on non-canvas left pointerdown', () => {
    const { scene } = mountHeadlessScene();
    try {
      const width = 9;
      const height = 5;
      const floodedMask = new Array<boolean>(width * height).fill(false);
      floodedMask[2 * width + 2] = true; // adjacent tile (2, 2) from player (1, 2)

      const baseTheme = {
        ruleId: 'corrode_tide',
        corrodeTide: { period: 4, turn: 2, floodedMask },
      } as unknown as RunState['floorTheme'];

      const base = buildControlledRunState({
        width,
        height,
        playerPos: { x: 1, y: 2 },
        tick: 5,
        floorThemeMode: false,
        floorTheme: baseTheme,
      });
      scene.runState = base;
      scene.refreshViewModel();

      const floodPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 2);
      scene.handleStagePointerMove({
        x: floodPt.x,
        y: floodPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');

      // Toggle floorThemeMode false -> true on same tick without calling refreshViewModel
      scene.runState = { ...base, floorThemeMode: true };
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: floodPt.x + 1,
        y: floodPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(scene.stageDirty).toBe(true);

      // Update corrodeTide.turn fallback (2 -> 0 -> 2) with floorTheme.turn omitted on same tick
      scene.runState = {
        ...base,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          corrodeTide: { period: 4, turn: 0, floodedMask },
        } as unknown as RunState['floorTheme'],
      };
      scene.stageDirty = false;
      scene.handleStagePointerMove({
        x: floodPt.x - 1,
        y: floodPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.stageDirty).toBe(true);

      // Non-canvas DOM overlay left pointerdown clears active hover preview & cursor
      scene.stageDirty = false;
      scene.handleStagePointerDown({
        x: floodPt.x,
        y: floodPt.y,
        button: 0,
        event: { target: new FakeElement('button') },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(mockCanvasStyle.cursor).toBe('');
      expect(scene.stageDirty).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[ONB-AUD-1] evaluates 4F corrode_tide hover hazard solely on arrival turn (no false coral hazard on safe multi-step routes during warning turn)', () => {
    const classify = getClassifyHoverHelper();
    const width = 11;
    const height = 7;
    const baseState = buildControlledRunState({
      width,
      height,
      playerPos: { x: 1, y: 3 },
    });
    const floor = baseState.dungeon;

    const maskAt = (tx: number, ty: number): boolean[] => {
      const m = new Array<boolean>(width * height).fill(false);
      m[ty * width + tx] = true;
      return m;
    };

    // Pure classifier with period=4, turn=2 (warning):
    // dist 1 -> arrival turn 3 (surge) -> 'hazard'
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: maskAt(2, 3) },
        floorThemeTurn: 2,
      }),
    ).toBe('hazard');
    // dist 2 (dry (2,3), flooded (3,3)) -> arrival turn 4 (calm) -> 'safe' (NOT false 'hazard'!)
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: maskAt(3, 3) },
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    // dist 3 -> arrival turn 5 (calm) -> 'safe'
    expect(
      classify({
        dungeon: floor,
        tileX: 4,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: maskAt(4, 3) },
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    // dist 4 -> arrival turn 6 (warning) -> 'safe'
    expect(
      classify({
        dungeon: floor,
        tileX: 5,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: maskAt(5, 3) },
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    // dist 5 -> arrival turn 7 (next-cycle surge) -> 'hazard'
    expect(
      classify({
        dungeon: floor,
        tileX: 6,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: maskAt(6, 3) },
        floorThemeTurn: 2,
      }),
    ).toBe('hazard');

    // Period=4, turn=1 (calm): dist 2 -> arrival turn 3 (surge) -> 'hazard'
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 3,
        corrodeTide: { period: 4, turn: 1, phase: 'calm', floodedMask: maskAt(3, 3) },
        floorThemeTurn: 1,
      }),
    ).toBe('hazard');

    // floorThemeTurn overrides corrodeTide.turn consistently for multi-step arrival
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 3,
        corrodeTide: { period: 4, turn: 1, floodedMask: maskAt(3, 3) },
        floorThemeTurn: 2, // 2 + 2 = 4 (calm) -> 'safe'
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 3,
        corrodeTide: { period: 4, turn: 2, floodedMask: maskAt(3, 3) },
        floorThemeTurn: 1, // 1 + 2 = 3 (surge) -> 'hazard'
      }),
    ).toBe('hazard');

    // Phase-only fallback without period: dist 1 warning -> 'hazard'; dist 2 (unknown cycle) -> 'safe'
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 3,
        corrodeTide: { phase: 'warning', floodedMask: maskAt(2, 3) },
      }),
    ).toBe('hazard');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 3,
        corrodeTide: { phase: 'warning', floodedMask: maskAt(3, 3) },
      }),
    ).toBe('safe');

    // Live ExploreScene hover integration on 4F corrode_tide
    const { scene } = mountHeadlessScene();
    try {
      const hoverOn = (tx: number, ty: number, turn: number, phase: 'calm' | 'warning' | 'surge') => {
        const floodedMask = maskAt(tx, ty);
        scene.runState = {
          ...baseState,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn,
            corrodeTide: { period: 4, turn, phase, floodedMask },
          },
        };
        scene.refreshViewModel();
        const pt = computeTileCenterInViewport(scene.stageDungeonView, tx, ty);
        scene.handleStagePointerMove({
          x: pt.x,
          y: pt.y,
          event: { target: mockCanvasObj },
        });
      };

      hoverOn(3, 3, 2, 'warning'); // turn 2 + 2 = 4 (calm)
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(2);

      hoverOn(5, 3, 2, 'warning'); // turn 2 + 4 = 6 (warning)
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(4);

      hoverOn(6, 3, 2, 'warning'); // turn 2 + 5 = 7 (surge)
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(scene.exploreHoverPathLen).toBe(5);

      hoverOn(3, 3, 1, 'calm'); // turn 1 + 2 = 3 (surge)
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(scene.exploreHoverPathLen).toBe(2);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit R73-1] does not false-positive tint multi-step calm-arrival flooded tiles as hazard during warning turn', () => {
    const classify = getClassifyHoverHelper();
    const floor = buildControlledRunState({
      width: 11,
      height: 5,
      playerPos: { x: 1, y: 2 },
    }).dungeon;
    const floodedMask = new Array<boolean>(floor.width * floor.height).fill(false);
    floodedMask[2 * floor.width + 2] = true; // dist 1 -> arrival turn 3 (surge)
    floodedMask[2 * floor.width + 3] = true; // dist 2 -> arrival turn 4 (calm)
    floodedMask[2 * floor.width + 4] = true; // dist 3 -> arrival turn 5 (calm)
    floodedMask[2 * floor.width + 6] = true; // dist 5 -> arrival turn 7 (surge)

    // Period 4, turn 2 (warning): only steps arriving on surge (turn % 4 === 3) should be 'hazard'
    const tideWarning: ExploreAutoWalkCorrodeTideLike = { period: 4, turn: 2, floodedMask };
    expect(
      classify({ dungeon: floor, tileX: 2, tileY: 2, corrodeTide: tideWarning }),
    ).toBe('hazard');
    expect(
      classify({ dungeon: floor, tileX: 3, tileY: 2, pathLen: 2, corrodeTide: tideWarning }),
    ).toBe('safe');
    expect(
      classify({ dungeon: floor, tileX: 4, tileY: 2, pathLen: 3, corrodeTide: tideWarning }),
    ).toBe('safe');
    expect(
      classify({ dungeon: floor, tileX: 6, tileY: 2, pathLen: 5, corrodeTide: tideWarning }),
    ).toBe('hazard');
    // Phase-only fallback without period: dist 1 stays hazard, multi-step without known period stays safe
    expect(
      classify({
        dungeon: floor,
        tileX: 2,
        tileY: 2,
        corrodeTide: { phase: 'warning', floodedMask },
      }),
    ).toBe('hazard');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        pathLen: 2,
        corrodeTide: { phase: 'warning', floodedMask },
      }),
    ).toBe('safe');
  });

  it('[Audit R73-2] keeps hover ghost path and live click auto-walk path in parity when floor.visible is missing or non-array', () => {
    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [makeEncounter('enc_mid_click', 3, 3)],
    });
    const missingVisibleVariants: readonly unknown[] = [undefined, null, { bad: true }];

    const { scene } = mountHeadlessScene();
    const walkAccess = scene as unknown as {
      exploreAutoWalkLen: number;
      exploreAutoWalkStepX: Int16Array;
      exploreAutoWalkStepY: Int16Array;
      clearExploreAutoWalkPath(markDirty?: boolean): void;
      isExploreAutoWalkNextStepBlockedByHazard(
        dungeon: DungeonFloor,
        nextX: number,
        nextY: number,
        isFinalStep: boolean,
      ): boolean;
    };
    try {
      for (const rawVisible of missingVisibleVariants) {
        walkAccess.clearExploreAutoWalkPath(false);
        const noVisFloor = {
          ...openState.dungeon,
          visible: rawVisible as unknown as boolean[],
        };
        scene.runState = {
          ...openState,
          dungeon: noVisFloor,
        };
        scene.refreshViewModel();
        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);

        // Hover preview goes straight (len 4 through (3,3))
        scene.handleStagePointerMove({
          x: destPt.x,
          y: destPt.y,
          event: { target: mockCanvasObj },
        });
        expect(scene.exploreHoverPathLen).toBe(4);

        // Left-clicking the same tile must match the hover path (len 4, NOT 6 detour!)
        scene.handleStagePointerDown({
          x: destPt.x,
          y: destPt.y,
          button: 0,
          event: { target: mockCanvasObj },
        });
        expect(walkAccess.exploreAutoWalkLen).toBe(4);
        const walkSteps: string[] = [];
        for (let i = 0; i < walkAccess.exploreAutoWalkLen; i += 1) {
          walkSteps.push(`${walkAccess.exploreAutoWalkStepX[i]},${walkAccess.exploreAutoWalkStepY[i]}`);
        }
        expect(walkSteps).toContain('3,3');

        // Mid-walk hazard guard also fails closed on missing visible mask
        expect(
          walkAccess.isExploreAutoWalkNextStepBlockedByHazard(noVisFloor, 3, 3, false),
        ).toBe(false);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #10] classifyExploreHoverTileKind and live ExploreScene hover/modeMask honor trapMode=false', () => {
    const classify = getClassifyHoverHelper();
    const corridorWalls: Point[] = [
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ];
    const corridorState = buildControlledRunState({
      width: 9,
      height: 5,
      playerPos: { x: 1, y: 2 },
      walls: corridorWalls,
      traps: [makeTrap('trap_hover_off', 3, 2, { visible: true })],
      trapMode: false,
    });

    // 1. Pure classifier: default/true marks active visible trap as 'hazard' and blocks corridor beyond it;
    //    trapMode: false classifies the trap tile itself as 'safe' AND allows corridor path beyond it!
    expect(classify({ dungeon: corridorState.dungeon, tileX: 3, tileY: 2 })).toBe('hazard');
    expect(classify({ dungeon: corridorState.dungeon, tileX: 3, tileY: 2, trapMode: true })).toBe('hazard');
    expect(classify({ dungeon: corridorState.dungeon, tileX: 3, tileY: 2, trapMode: false })).toBe('safe');

    expect(classify({ dungeon: corridorState.dungeon, tileX: 5, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: corridorState.dungeon, tileX: 5, tileY: 2, trapMode: true })).toBe('none');
    expect(classify({ dungeon: corridorState.dungeon, tileX: 5, tileY: 2, trapMode: false })).toBe('safe');

    // 2. Live ExploreScene hover & modeMask cache invalidation when trapMode toggles on same tick/pos/tile
    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      traps: [makeTrap('trap_open_off', 3, 3, { visible: true })],
      trapMode: false,
    });
    const { scene } = mountHeadlessScene({ search: '?new=1&seed=7301&trap=0' });
    try {
      scene.runState = { ...openState, trapMode: false };
      scene.refreshViewModel();

      // Hover directly on the disabled trap -> 'safe' (not 'hazard')
      const trapPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerMove({
        x: trapPt.x,
        y: trapPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');

      // Flip state.trapMode -> true on the EXACT same tick/pos/tile -> modeMask MUST invalidate cache!
      scene.runState = { ...openState, trapMode: true };
      scene.handleStagePointerMove({
        x: trapPt.x,
        y: trapPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');

      // Flip state.trapMode -> undefined (off) on the EXACT same tick/pos/tile -> cache invalidates back to 'safe'
      scene.runState = openState;
      scene.handleStagePointerMove({
        x: trapPt.x,
        y: trapPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');

      // Hover beyond the disabled trap (5,3): straight 4-step path through (3,3), not a 6-step detour
      const pastPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: pastPt.x,
        y: pastPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(4);
      const steps: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        steps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(steps).toEqual(['2,3', '3,3', '4,3', '5,3']);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #4A] ExploreScene.resolveOnboardingHint evaluates Boss coach at most once without falling through to resolveExploreOnboardingHint', () => {
    const baseExplore = createRun(7301, {
      content: CONTENT_PACK,
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      shrineChoiceMode: true,
    });
    const enc = baseExplore.dungeon.encounters.find((e) => !e.resolved);
    expect(enc).toBeDefined();
    // Place player adjacent to the first unresolved encounter and step into battle
    const d = baseExplore.dungeon;
    const adjDirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
      { dir: 'right', dx: -1, dy: 0 },
      { dir: 'left', dx: 1, dy: 0 },
      { dir: 'down', dx: 0, dy: -1 },
      { dir: 'up', dx: 0, dy: 1 },
    ];
    let battleState: RunState | null = null;
    for (const entry of adjDirs) {
      const px = enc!.pos.x + entry.dx;
      const py = enc!.pos.y + entry.dy;
      if (px >= 0 && py >= 0 && px < d.width && py < d.height && d.tiles[py * d.width + px] !== 'wall') {
        const pre: RunState = {
          ...baseExplore,
          dungeon: { ...d, playerPos: { x: px, y: py } },
        };
        const next = step(pre, { type: 'move', dir: entry.dir }, CONTENT_PACK);
        if (next.phase === 'battle' && next.battle !== null) {
          battleState = next;
          break;
        }
      }
    }
    expect(battleState?.phase).toBe('battle');
    expect(battleState?.battle).not.toBeNull();

    const bossDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_abyss')!;
    const addDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_rust')!;
    const baseEnemy = battleState!.battle!.enemies[0]!;
    const bossEnemy: CreatureInstance = {
      ...baseEnemy,
      uid: 'foe_boss_audit4a',
      speciesId: bossDef.id,
      element: bossDef.element,
      clan: bossDef.clan,
      row: 'front',
      hp: bossDef.baseStats.maxHp,
      maxHp: bossDef.baseStats.maxHp,
      shield: 0,
      weakness: 0,
      skillIds: bossDef.skillIds,
    };
    const addEnemy: CreatureInstance = {
      ...baseEnemy,
      uid: 'foe_add_audit4a',
      speciesId: addDef.id,
      element: addDef.element,
      clan: addDef.clan,
      row: 'back',
      hp: addDef.baseStats.maxHp,
      maxHp: addDef.baseStats.maxHp,
      shield: 0,
      weakness: 0,
      skillIds: addDef.skillIds,
    };

    const makeTrackedBossBattle = (overrides?: {
      readonly bossShield?: number;
      readonly isBoss?: boolean;
      readonly battlesWon?: number;
      readonly pactsAttempted?: number;
      readonly battlePactAttempts?: number;
      readonly selectedTargetIndex?: number;
    }): {
      readonly state: RunState;
      readonly vm: UiViewModel;
      readonly getIsBossReads: () => number;
      readonly getEnemiesReads: () => number;
      readonly resetCounters: () => void;
    } => {
      const enemies: readonly CreatureInstance[] = [
        { ...bossEnemy, shield: overrides?.bossShield ?? 0 },
        addEnemy,
      ];
      const isBossFlag = overrides?.isBoss ?? true;
      const rawBattle: BattleState = {
        ...battleState!.battle!,
        isBoss: isBossFlag,
        enemies,
        enemyShieldBroken: (overrides?.bossShield ?? 0) === 0,
        brokenEnemyUids: (overrides?.bossShield ?? 0) === 0 ? [bossEnemy.uid] : [],
        pactTargetUid: bossEnemy.uid,
        pactAttempts: overrides?.battlePactAttempts ?? 0,
        maxPactAttempts: 2,
        pactFactors: {
          ...battleState!.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2200,
          conditionMet: false,
        },
      };
      const baseState: RunState = {
        ...battleState!,
        floor: 3,
        stats: {
          ...battleState!.stats,
          battlesWon: overrides?.battlesWon ?? 0,
          pactsAttempted: overrides?.pactsAttempted ?? 0,
          pactsSucceeded: 0,
        },
        battle: rawBattle,
      };
      const vm = projectRunStateToViewModel(baseState, {
        content: CONTENT_PACK,
        selectedTargetIndex: overrides?.selectedTargetIndex ?? 1,
      });

      let isBossReads = 0;
      let enemiesReads = 0;
      const trackedBattle: BattleState = { ...rawBattle };
      Object.defineProperty(trackedBattle, 'isBoss', {
        enumerable: true,
        configurable: true,
        get: () => {
          isBossReads += 1;
          return isBossFlag;
        },
      });
      Object.defineProperty(trackedBattle, 'enemies', {
        enumerable: true,
        configurable: true,
        get: () => {
          enemiesReads += 1;
          return enemies;
        },
      });
      const trackedState: RunState = {
        ...baseState,
        battle: trackedBattle,
      };
      return {
        state: trackedState,
        vm,
        getIsBossReads: () => isBossReads,
        getEnemiesReads: () => enemiesReads,
        resetCounters: () => {
          isBossReads = 0;
          enemiesReads = 0;
        },
      };
    };

    const { scene } = mountHeadlessScene();
    const internalScene = scene as unknown as HeadlessSceneHandle & {
      metaProgress: { runsAttempted: number } | null;
      onboardingDismissed: boolean;
      bossCoachDismissed: boolean;
      hasManualTargetSelection: boolean;
      resolveOnboardingHint(snapshot: UiViewModel): ReturnType<typeof resolveBossBattleTacticalHint>;
    };
    try {
      // Case 1: Veteran Boss battle where resolveBossBattleTacticalHint returns null ->
      //         MUST evaluate resolveBossBattleTacticalHint ONCE (never double-evaluated via fall-through)
      const vetCase = makeTrackedBossBattle({
        bossShield: 0,
        battlesWon: 4,
        pactsAttempted: 2,
        battlePactAttempts: 2,
        selectedTargetIndex: 1,
      });
      expect(resolveBossBattleTacticalHint(vetCase.state, vetCase.vm, CONTENT_PACK, true)).toBeNull();
      const baselineEnemiesReads = vetCase.getEnemiesReads();
      const baselineIsBossReads = vetCase.getIsBossReads();
      expect(baselineEnemiesReads).toBeGreaterThan(0);

      vetCase.resetCounters();
      internalScene.runState = vetCase.state;
      internalScene.metaProgress = { runsAttempted: 3 };
      internalScene.onboardingDismissed = false;
      internalScene.bossCoachDismissed = false;
      internalScene.hasManualTargetSelection = true;

      expect(internalScene.resolveOnboardingHint(vetCase.vm)).toBeNull();
      expect(vetCase.getEnemiesReads()).toBe(baselineEnemiesReads);
      expect(vetCase.getIsBossReads()).toBe(baselineIsBossReads + 1);

      // Case 2: Run-1 Boss battle (runsAttempted=0, battlesWon=0, pactsAttempted=0) where Boss coach returns null ->
      //         MUST return null (never leak non-boss '首战指引' onboarding nor double-evaluate Boss coach)
      const run1BossCase = makeTrackedBossBattle({
        bossShield: 0,
        battlesWon: 0,
        pactsAttempted: 0,
        battlePactAttempts: 2,
        selectedTargetIndex: 1,
      });
      run1BossCase.resetCounters();
      internalScene.runState = run1BossCase.state;
      internalScene.metaProgress = { runsAttempted: 0 };
      internalScene.onboardingDismissed = false;
      internalScene.bossCoachDismissed = false;
      internalScene.hasManualTargetSelection = true;

      expect(internalScene.resolveOnboardingHint(run1BossCase.vm)).toBeNull();
      expect(run1BossCase.getEnemiesReads()).toBe(baselineEnemiesReads);
      expect(run1BossCase.getIsBossReads()).toBe(baselineIsBossReads + 1);

      // Case 3: bossCoachDismissed=true on shielded Boss -> returns null immediately without evaluating Boss coach or fallback
      const dismissedCase = makeTrackedBossBattle({
        bossShield: 20,
        battlesWon: 0,
        pactsAttempted: 0,
        selectedTargetIndex: 0,
      });
      dismissedCase.resetCounters();
      internalScene.runState = dismissedCase.state;
      internalScene.metaProgress = { runsAttempted: 0 };
      internalScene.onboardingDismissed = false;
      internalScene.bossCoachDismissed = true;

      expect(internalScene.resolveOnboardingHint(dismissedCase.vm)).toBeNull();
      expect(dismissedCase.getEnemiesReads()).toBe(0);

      // Case 4: Non-boss Run-1 battle still delegates cleanly to resolveExploreOnboardingHint
      const nonBossCase = makeTrackedBossBattle({
        isBoss: false,
        bossShield: 0,
        battlesWon: 0,
        pactsAttempted: 0,
        selectedTargetIndex: 0,
      });
      internalScene.runState = { ...nonBossCase.state, floor: 1 };
      internalScene.metaProgress = { runsAttempted: 0 };
      internalScene.onboardingDismissed = false;
      internalScene.bossCoachDismissed = true;
      const nonBossHint = internalScene.resolveOnboardingHint(nonBossCase.vm);
      expect(nonBossHint).not.toBeNull();
      expect(nonBossHint?.stepTag).toBe('首战指引 · 2/2');
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #1/#9(2)] renderExploreStage and landmark drawers suppress disabled traps (trapMode=false/undefined) and disabled sibling landmarks without deferring player Z-order', () => {
    type StageRenderInternals = HeadlessSceneHandle & {
      playerGlideFrom: Point | null;
      playerGlideTo: Point | null;
      playerWallBump: unknown;
      shrineBurst: unknown;
      trapBurst: unknown;
      tideSurgeBurst: unknown;
      altarBurst: unknown;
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
      drawSanctuaryHearths(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
      drawVaultLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
      drawAltarLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
      drawEliteTrialLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
    };

    const totalOps = (h: SpyCtxHandle): number =>
      h.strokeCount() + h.fillCount() + h.arcCount();

    const clearTransientStageState = (s: StageRenderInternals): void => {
      s.clearExploreAutoWalkPath(false);
      s.clearExploreHoverPreview(false, false);
      s.playerGlideFrom = null;
      s.playerGlideTo = null;
      s.playerWallBump = null;
      s.shrineBurst = null;
      s.trapBurst = null;
      s.tideSurgeBurst = null;
      s.altarBurst = null;
      s.secretRevealBurst = null;
    };

    const metrics = { tileSize: 48, originX: 0, originY: 0 };
    const { scene: rawScene } = mountHeadlessScene({ search: '?new=1&seed=7301&trap=0' });
    const scene = rawScene as unknown as StageRenderInternals;

    try {
      // 1. Disabled traps (trapMode: false & trapMode: undefined): stepping onto (3,3) renders 0 trap calls,
      //    does NOT defer player token Z-order (hasPlayerOnFloorLandmark === false), and direct drawTrapLandmark draws 0 ops.
      const baseTrapStepState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 9, y: 5 },
        stairsUnlocked: true,
        traps: [makeTrap('trap_disabled_stage', 3, 3, { visible: true })],
        trapMode: false,
      });
      const trapOmittedState: RunState = { ...baseTrapStepState };
      delete (trapOmittedState as { trapMode?: boolean }).trapMode;

      const trapOffVariants: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
        { label: 'trapMode=false', state: { ...baseTrapStepState, trapMode: false } },
        { label: 'trapMode=undefined', state: trapOmittedState },
      ];

      for (const variant of trapOffVariants) {
        scene.runState = variant.state;
        scene.refreshViewModel();
        // Player actually steps onto the disabled trap tile (3,3)
        scene.dispatch({ type: 'move', dir: 'right' });
        expect(scene.runState?.dungeon.playerPos, `${variant.label} stepped onto (3,3)`).toEqual({
          x: 3,
          y: 3,
        });
        expect(scene.trapBurst, `${variant.label} no trapBurst`).toBeNull();

        clearTransientStageState(scene);
        scene.refreshViewModel();

        const stageSpy = createCanvasSpyCtx();
        let opsAtRemnantsEnd = -1;
        const origRemnants = scene.drawResolvedRemnants.bind(scene);
        const remnantsSpy = vi
          .spyOn(scene, 'drawResolvedRemnants')
          .mockImplementation((ctx, dungeon, m) => {
            origRemnants(ctx, dungeon, m);
            opsAtRemnantsEnd = totalOps(stageSpy);
          });
        const trapSpy = vi.spyOn(scene, 'drawTrapLandmark');
        try {
          scene.renderExploreStage(stageSpy.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
          expect(trapSpy, `${variant.label} must not invoke drawTrapLandmark`).toHaveBeenCalledTimes(0);
          expect(opsAtRemnantsEnd, `${variant.label} baseline floor+player ops`).toBeGreaterThan(0);
          // Zero draws after Pass A0 start proves neither trap nor Pass-C deferred player token drew
          expect(
            totalOps(stageSpy),
            `${variant.label} must not defer player Z-order to Pass C`,
          ).toBe(opsAtRemnantsEnd);
          expect(stageSpy.nonFinite).toEqual([]);
        } finally {
          trapSpy.mockRestore();
          remnantsSpy.mockRestore();
        }

        // Defense-in-depth: direct drawTrapLandmark call while trapMode !== true draws 0 canvas ops
        const directSpy = createCanvasSpyCtx();
        scene.drawTrapLandmark(directSpy.ctx, scene.runState!.dungeon, metrics, 0.5);
        expect(
          totalOps(directSpy),
          `${variant.label} direct drawTrapLandmark must draw 0 ops`,
        ).toBe(0);
      }

      // 2. Control: trapMode === true MUST invoke drawTrapLandmark once AND defer player token to Pass C
      const trapEnabledState = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 9, y: 5 },
        stairsUnlocked: true,
        traps: [makeTrap('trap_enabled_stage', 3, 3, { visible: true })],
        trapMode: true,
      });
      scene.runState = trapEnabledState;
      clearTransientStageState(scene);
      scene.refreshViewModel();

      const trapOnStageSpy = createCanvasSpyCtx();
      let opsAtRemnantsOn = -1;
      let opsAtTrapEnd = -1;
      const origRemnantsOn = scene.drawResolvedRemnants.bind(scene);
      const remnantsSpyOn = vi
        .spyOn(scene, 'drawResolvedRemnants')
        .mockImplementation((ctx, dungeon, m) => {
          origRemnantsOn(ctx, dungeon, m);
          opsAtRemnantsOn = totalOps(trapOnStageSpy);
        });
      const origDrawTrap = scene.drawTrapLandmark.bind(scene);
      const trapSpyOn = vi
        .spyOn(scene, 'drawTrapLandmark')
        .mockImplementation((ctx, dungeon, m, t) => {
          origDrawTrap(ctx, dungeon, m, t);
          opsAtTrapEnd = totalOps(trapOnStageSpy);
        });
      try {
        scene.renderExploreStage(
          trapOnStageSpy.ctx,
          scene.currentVm,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(trapSpyOn).toHaveBeenCalledTimes(1);
        expect(opsAtRemnantsOn).toBeGreaterThan(0);
        expect(opsAtTrapEnd).toBeGreaterThan(opsAtRemnantsOn);
        // Player token drawn strictly AFTER drawTrapLandmark in Pass C
        expect(totalOps(trapOnStageSpy)).toBeGreaterThan(opsAtTrapEnd);
        expect(trapOnStageSpy.nonFinite).toEqual([]);
      } finally {
        trapSpyOn.mockRestore();
        remnantsSpyOn.mockRestore();
      }

      const directOnSpy = createCanvasSpyCtx();
      scene.drawTrapLandmark(directOnSpy.ctx, trapEnabledState.dungeon, metrics, 0.5);
      expect(totalOps(directOnSpy)).toBeGreaterThan(0);

      // 3. Sibling landmark mode gating: sanctuaryMode, vaultMode, altarMode, eliteTrialMode
      const siblingCases: ReadonlyArray<{
        readonly label: string;
        readonly modeKey: 'sanctuaryMode' | 'vaultMode' | 'altarMode' | 'eliteTrialMode';
        readonly method:
          | 'drawSanctuaryHearths'
          | 'drawVaultLandmark'
          | 'drawAltarLandmark'
          | 'drawEliteTrialLandmark';
        readonly makeActiveFloor: (base: RunState) => RunState;
        readonly makeSpentFloor: (base: RunState) => RunState;
      }> = [
        {
          label: 'sanctuaryMode',
          modeKey: 'sanctuaryMode',
          method: 'drawSanctuaryHearths',
          makeActiveFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              sanctuaries: [{ id: 'sanc_gate_active', pos: { x: 3, y: 3 }, used: false }],
            },
          }),
          makeSpentFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              sanctuaries: [{ id: 'sanc_gate_spent', pos: { x: 3, y: 3 }, used: true }],
            },
          }),
        },
        {
          label: 'vaultMode',
          modeKey: 'vaultMode',
          method: 'drawVaultLandmark',
          makeActiveFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              vaults: [{ id: 'vault_gate_active', pos: { x: 3, y: 3 }, opened: false, alertRadius: 3 }],
            },
          }),
          makeSpentFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              vaults: [{ id: 'vault_gate_spent', pos: { x: 3, y: 3 }, opened: true, alertRadius: 3 }],
            },
          }),
        },
        {
          label: 'altarMode',
          modeKey: 'altarMode',
          method: 'drawAltarLandmark',
          makeActiveFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              altars: [
                {
                  id: 'altar_gate_active',
                  pos: { x: 3, y: 3 },
                  kind: 'vitality_pact',
                  used: false,
                  hpCostPct: 20,
                },
              ],
            },
          }),
          makeSpentFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              altars: [
                {
                  id: 'altar_gate_spent',
                  pos: { x: 3, y: 3 },
                  kind: 'vitality_pact',
                  used: true,
                  hpCostPct: 20,
                },
              ],
            },
          }),
        },
        {
          label: 'eliteTrialMode',
          modeKey: 'eliteTrialMode',
          method: 'drawEliteTrialLandmark',
          makeActiveFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              eliteTrials: [
                {
                  id: 'trial_gate_active',
                  pos: { x: 3, y: 3 },
                  kind: 'iron_gauntlet',
                  rewardKind: 'rare_relic',
                  resolved: false,
                },
              ],
            },
          }),
          makeSpentFloor: (base) => ({
            ...base,
            dungeon: {
              ...base.dungeon,
              eliteTrials: [
                {
                  id: 'trial_gate_spent',
                  pos: { x: 3, y: 3 },
                  kind: 'iron_gauntlet',
                  rewardKind: 'rare_relic',
                  resolved: true,
                },
              ],
            },
          }),
        },
      ];

      const cleanBase = buildControlledRunState({
        width: 11,
        height: 7,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 9, y: 5 },
        stairsUnlocked: true,
        trapMode: false,
      });

      for (const sc of siblingCases) {
        const activeState = sc.makeActiveFloor(cleanBase);
        const omittedState: RunState = { ...activeState };
        delete (omittedState as Partial<Record<typeof sc.modeKey, boolean>>)[sc.modeKey];

        for (const [tag, stateVariant] of [
          [`${sc.label}=false`, { ...activeState, [sc.modeKey]: false } as RunState],
          [`${sc.label}=undefined`, omittedState],
        ] as const) {
          scene.runState = stateVariant;
          clearTransientStageState(scene);
          scene.refreshViewModel();

          const offSpy = createCanvasSpyCtx();
          let opsAtRemnants = -1;
          const origRem = scene.drawResolvedRemnants.bind(scene);
          const remSpy = vi
            .spyOn(scene, 'drawResolvedRemnants')
            .mockImplementation((ctx, dungeon, m) => {
              origRem(ctx, dungeon, m);
              opsAtRemnants = totalOps(offSpy);
            });
          const drawSpy = vi.spyOn(scene, sc.method);
          try {
            scene.renderExploreStage(offSpy.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
            expect(drawSpy, `${tag} must not call ${sc.method}`).toHaveBeenCalledTimes(0);
            expect(opsAtRemnants).toBeGreaterThan(0);
            expect(totalOps(offSpy), `${tag} must not defer player Z-order`).toBe(opsAtRemnants);
          } finally {
            drawSpy.mockRestore();
            remSpy.mockRestore();
          }

          const directOff = createCanvasSpyCtx();
          scene[sc.method](directOff.ctx, stateVariant.dungeon, metrics, 0.5);
          expect(totalOps(directOff), `${tag} direct ${sc.method} must draw 0 ops`).toBe(0);
        }

        // Control: mode === true on spent landmark (no Pass D pill) draws landmark & defers player token to Pass C
        const spentOnState = { ...sc.makeSpentFloor(cleanBase), [sc.modeKey]: true } as RunState;
        scene.runState = spentOnState;
        clearTransientStageState(scene);
        scene.refreshViewModel();

        const onSpy = createCanvasSpyCtx();
        let opsAtRemOn = -1;
        let opsAtLandmarkEnd = -1;
        const origRemOn = scene.drawResolvedRemnants.bind(scene);
        const remSpyOn = vi
          .spyOn(scene, 'drawResolvedRemnants')
          .mockImplementation((ctx, dungeon, m) => {
            origRemOn(ctx, dungeon, m);
            opsAtRemOn = totalOps(onSpy);
          });
        const origDraw = scene[sc.method].bind(scene);
        const drawSpyOn = vi.spyOn(scene, sc.method).mockImplementation((ctx, dungeon, m, t) => {
          origDraw(ctx, dungeon, m, t);
          opsAtLandmarkEnd = totalOps(onSpy);
        });
        try {
          scene.renderExploreStage(onSpy.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
          expect(drawSpyOn, `${sc.label}=true must call ${sc.method}`).toHaveBeenCalledTimes(1);
          expect(opsAtLandmarkEnd).toBeGreaterThan(opsAtRemOn);
          expect(
            totalOps(onSpy),
            `${sc.label}=true must defer player token to Pass C`,
          ).toBeGreaterThan(opsAtLandmarkEnd);
        } finally {
          drawSpyOn.mockRestore();
          remSpyOn.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 7. Red-Team Audit Regression Fixes ([P1-1], [P1-3], [P2-1])
// =============================================================================

describe('R73 Red-Team Audit Regression Fixes ([P1-1], [P1-3], [P2-1])', () => {
  it('[P1-1] does NOT falsely classify a multi-step flooded tile arriving on a calm/warning turn as hazard during an earlier warning turn', () => {
    const classify = getClassifyHoverHelper();
    const state = buildControlledRunState({
      width: 11,
      height: 5,
      playerPos: { x: 1, y: 2 },
    });
    const floor = state.dungeon;
    const floodedMask = new Array<boolean>(floor.width * floor.height).fill(false);
    floodedMask[2 * floor.width + 3] = true; // dist 2 (dry tile at (2, 2))
    floodedMask[2 * floor.width + 6] = true; // dist 5

    // Period 4, turn 2 (warning):
    // - step 2 arrives turn 4 (calm) -> MUST be 'safe' (not false-positive 'hazard')
    // - step 3 arrives turn 5 (calm) -> MUST be 'safe'
    // - step 4 arrives turn 6 (warning, non-surge) -> MUST be 'safe'
    // - step 5 arrives turn 7 (surge) -> MUST be 'hazard'
    const tideWarning: ExploreAutoWalkCorrodeTideLike = {
      period: 4,
      turn: 2,
      phase: 'warning',
      floodedMask,
    };
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        corrodeTide: tideWarning,
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        pathLen: 2,
        corrodeTide: tideWarning,
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        pathLen: 3,
        corrodeTide: tideWarning,
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 3,
        tileY: 2,
        pathLen: 4,
        corrodeTide: tideWarning,
        floorThemeTurn: 2,
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: floor,
        tileX: 6,
        tileY: 2,
        pathLen: 5,
        corrodeTide: tideWarning,
        floorThemeTurn: 2,
      }),
    ).toBe('hazard');

    // Live ExploreScene hover over flooded (3, 2) (dist 2, calm arrival) vs (6, 2) (dist 5, surge arrival)
    const { scene } = mountHeadlessScene();
    try {
      const liveMask = new Array<boolean>(floor.width * floor.height).fill(false);
      liveMask[2 * floor.width + 3] = true;
      liveMask[2 * floor.width + 6] = true;
      scene.runState = {
        ...state,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: liveMask },
        },
      };
      scene.refreshViewModel();

      const safeDestPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 2);
      scene.handleStagePointerMove({
        x: safeDestPt.x,
        y: safeDestPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(2);

      // Separate mask with only (6, 2) flooded so (3, 2) doesn't force detour
      const farMask = new Array<boolean>(floor.width * floor.height).fill(false);
      farMask[2 * floor.width + 6] = true;
      scene.runState = {
        ...state,
        tick: state.tick + 1,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: farMask },
        },
      };
      scene.refreshViewModel();

      const surgeDestPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 2);
      scene.handleStagePointerMove({
        x: surgeDestPt.x,
        y: surgeDestPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(scene.exploreHoverPathLen).toBe(5);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-3] keeps hover preview pathLen and click auto-walk pathLen identical when dungeon.visible is missing', () => {
    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [makeEncounter('enc_mid_parity', 3, 3, false)],
    });
    const { scene } = mountHeadlessScene();
    try {
      const missingVisibleVariants: readonly unknown[] = [undefined, null, { bad: true }];
      for (const rawVisible of missingVisibleVariants) {
        scene.runState = {
          ...openState,
          dungeon: {
            ...openState.dungeon,
            visible: rawVisible as unknown as boolean[],
          },
        };
        scene.refreshViewModel();

        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
        scene.handleStagePointerMove({
          x: destPt.x,
          y: destPt.y,
          event: { target: mockCanvasObj },
        });
        expect(scene.exploreHoverKind).toBe('safe');
        expect(scene.exploreHoverPathLen).toBe(4);
        const hoverLen = scene.exploreHoverPathLen;

        const firstDir = scene.tryStartExploreAutoWalkFromStageClick(destPt.x, destPt.y);
        expect(firstDir).toBe('right');
        expect(scene.exploreAutoWalkLen).toBe(hoverLen);
        scene.clearExploreAutoWalkPath(false);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] checks 4F corrode_tide floodedMask lazily during BFS expansion without O(W*H) full-grid pre-scan', () => {
    const width = 128;
    const height = 128;
    const totalCells = width * height;
    const tiles = new Array<TileKind>(totalCells).fill('floor');
    const explored = new Array<boolean>(totalCells).fill(true);
    const backingMask = new Array<boolean>(totalCells).fill(false);
    // Flood intermediate tile (65, 64) between player (64, 64) and target (66, 64)
    backingMask[64 * width + 65] = true;

    let indexReadCount = 0;
    const countingFloodedMask = new Proxy(backingMask, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          indexReadCount += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(Array.isArray(countingFloodedMask)).toBe(true);

    const dirs = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);
    const stepX = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);
    const stepY = new Int16Array(MAX_EXPLORE_AUTOWALK_STEPS);

    // 2-tile target with flooded intermediate (65, 64): detours in 4 steps and reads only visited neighbors
    const detourLen = computeExploreAutoWalkPath(
      { width, height, tiles, explored, playerPos: { x: 64, y: 64 } },
      66,
      64,
      dirs,
      stepX,
      stepY,
      MAX_EXPLORE_AUTOWALK_STEPS,
      { period: 4, turn: 1, floodedMask: countingFloodedMask },
    );
    expect(detourLen).toBe(4);
    expect(indexReadCount).toBeGreaterThan(0);
    expect(indexReadCount).toBeLessThan(200);

    // Direct 2-step click onto flooded target (66, 64) when (65, 64) is dry: length 2 and O(visited) reads
    backingMask[64 * width + 65] = false;
    backingMask[64 * width + 66] = true;
    indexReadCount = 0;
    const directLen = computeExploreAutoWalkPath(
      { width, height, tiles, explored, playerPos: { x: 64, y: 64 } },
      66,
      64,
      dirs,
      stepX,
      stepY,
      MAX_EXPLORE_AUTOWALK_STEPS,
      { period: 4, turn: 1, floodedMask: countingFloodedMask },
    );
    expect(directLen).toBe(2);
    expect(indexReadCount).toBeLessThan(200);
  });

  it('[P1-1 R2] synchronizes hover ghost path detour and hazard tint around visible chasing ambush rings without leaking fog', () => {
    const classify = getClassifyHoverHelper();
    const chasingEnc: EncounterNode = {
      ...makeEncounter('hover_chaser', 2, 2, false),
      aiState: 'chasing',
      aggroRadius: 4,
    };

    const openState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [chasingEnc],
    });
    const openFloor = openState.dungeon;

    // Pure classifier: dist===2 unblocked visible chasing encounter (2, 2) is blocked at Step-0
    // (matching R70 click guard -> 'none'), while direct dist===1 ambush-ring tiles remain 'hazard'
    expect(classify({ dungeon: openFloor, tileX: 2, tileY: 2 })).toBe('none');
    expect(classify({ dungeon: openFloor, tileX: 2, tileY: 3 })).toBe('hazard');
    expect(classify({ dungeon: openFloor, tileX: 1, tileY: 2 })).toBe('hazard');
    expect(classify({ dungeon: openFloor, tileX: 3, tileY: 2 })).toBe('hazard');
    expect(classify({ dungeon: openFloor, tileX: 5, tileY: 3 })).toBe('safe');
    // Straight dist===2 visible chasing encounter at (3, 3) is also blocked at Step-0 -> 'none'
    const straightDist2State = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [{ ...chasingEnc, id: 'hover_chaser_dist2', pos: { x: 3, y: 3 } }],
    });
    expect(classify({ dungeon: straightDist2State.dungeon, tileX: 3, tileY: 3 })).toBe('none');
    expect(
      classify({ dungeon: straightDist2State.dungeon, tileX: 3, tileY: 3, pathLen: 2 }),
    ).toBe('none');
    // Wall detour forcing 4-step path to (3, 3) via safe Step-0 (1, 4): MUST keep 'hazard'
    const wallDetourState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      walls: [{ x: 2, y: 3 }],
      encounters: [{ ...chasingEnc, id: 'hover_chaser_detour', pos: { x: 3, y: 3 } }],
    });
    expect(classify({ dungeon: wallDetourState.dungeon, tileX: 3, tileY: 3 })).toBe('hazard');
    expect(
      classify({ dungeon: wallDetourState.dungeon, tileX: 3, tileY: 3, pathLen: 4 }),
    ).toBe('hazard');
    // dist===1 direct adjacent chasing encounter & dist===3 distant chasing encounter keep 'hazard'
    const dist1ChaserState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [{ ...chasingEnc, id: 'hover_chaser_dist1', pos: { x: 2, y: 3 } }],
    });
    expect(classify({ dungeon: dist1ChaserState.dungeon, tileX: 2, tileY: 3 })).toBe('hazard');
    const dist3ChaserState = buildControlledRunState({
      width: 9,
      height: 7,
      playerPos: { x: 1, y: 3 },
      encounters: [{ ...chasingEnc, id: 'hover_chaser_dist3', pos: { x: 4, y: 3 } }],
    });
    expect(classify({ dungeon: dist3ChaserState.dungeon, tileX: 4, tileY: 3 })).toBe('hazard');
    // dist===2 idle encounter does NOT have an ambush ring -> keeps 'hazard'
    expect(
      classify({
        dungeon: { ...openFloor, encounters: [{ ...chasingEnc, aiState: 'idle' }] },
        tileX: 2,
        tileY: 2,
      }),
    ).toBe('hazard');

    // Idle or resolved encounter at (2, 2) does NOT mark (2, 3) as hazard
    expect(
      classify({
        dungeon: { ...openFloor, encounters: [{ ...chasingEnc, aiState: 'idle' }] },
        tileX: 2,
        tileY: 3,
      }),
    ).toBe('safe');
    expect(
      classify({
        dungeon: { ...openFloor, encounters: [{ ...chasingEnc, resolved: true }] },
        tileX: 2,
        tileY: 3,
      }),
    ).toBe('safe');

    // Fog-of-war control: (2, 2) visible = false OR missing visible array NEVER leaks 'hazard' on (2, 3)
    const fogVis = [...openFloor.visible];
    fogVis[2 * 9 + 2] = false;
    expect(classify({ dungeon: { ...openFloor, visible: fogVis }, tileX: 2, tileY: 3 })).toBe('safe');
    expect(classify({ dungeon: { ...openFloor, visible: fogVis }, tileX: 2, tileY: 2 })).toBe('safe');
    expect(classify({ dungeon: { ...openFloor, visible: undefined }, tileX: 2, tileY: 3 })).toBe('safe');

    // Sealed corridor: visible chasing ambush ring blocks (5, 3) -> 'none', while (2, 3) is 'hazard'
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
      encounters: [chasingEnc],
    });
    expect(classify({ dungeon: corridorState.dungeon, tileX: 5, tileY: 3 })).toBe('none');
    expect(classify({ dungeon: corridorState.dungeon, tileX: 2, tileY: 3 })).toBe('hazard');
    // Fog control in sealed corridor: unseen chasing monster MUST NOT block (5, 3) or mark (2, 3)
    const corridorFogVis = [...corridorState.dungeon.visible];
    corridorFogVis[2 * 9 + 2] = false;
    expect(
      classify({ dungeon: { ...corridorState.dungeon, visible: corridorFogVis }, tileX: 5, tileY: 3 }),
    ).toBe('safe');
    expect(
      classify({ dungeon: { ...corridorState.dungeon, visible: corridorFogVis }, tileX: 2, tileY: 3 }),
    ).toBe('safe');

    // Live ExploreScene hover preview parity with click auto-walk
    const { scene, spyCtx } = mountHeadlessScene();
    try {
      // Open room: hovering (5, 3) detours around (2, 3)/(1, 2) with exact 6-step path matching auto-walk
      scene.runState = openState;
      scene.refreshViewModel();
      const destPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: destPt.x,
        y: destPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(6);
      const hoverSteps: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        hoverSteps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(hoverSteps[0]).toBe('1,4');
      expect(hoverSteps).not.toContain('2,3');
      expect(hoverSteps).not.toContain('1,2');
      expect(hoverSteps).not.toContain('2,2');
      expect(hoverSteps).not.toContain('3,2');

      // Hovering directly over ambush-ring tile (2, 3) renders hazard reticle
      const ringPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 3);
      scene.handleStagePointerMove({
        x: ringPt.x,
        y: ringPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(mockCanvasStyle.cursor).toBe('pointer');
      spyCtx.reset();
      scene.redrawStage();
      expect(spyCtx.strokeStyles).toContain(withAlpha(PALETTE.dangerCoral, 0.98));

      // Live hover parity on dist===2 unblocked visible chasing encounter (2, 2): clears preview & cursor
      const chaserPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 2);
      scene.handleStagePointerMove({
        x: chaserPt.x,
        y: chaserPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.exploreHoverKind).toBe('none');
      expect(scene.exploreHoverPathLen).toBe(0);
      expect(mockCanvasStyle.cursor).toBe('');

      // Live hover parity on straight dist===2 visible chasing encounter (3, 3): clears preview & cursor
      scene.runState = { ...straightDist2State, tick: straightDist2State.tick + 1 };
      scene.refreshViewModel();
      const straightPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerMove({
        x: straightPt.x,
        y: straightPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.exploreHoverKind).toBe('none');
      expect(scene.exploreHoverPathLen).toBe(0);
      expect(mockCanvasStyle.cursor).toBe('');

      // Live hover & click parity on wall-detour dist===2 visible chasing encounter (3, 3):
      // 4-step detour via safe Step-0 (1, 2) keeps 'hazard' + pointer and click starts auto-walk
      scene.runState = { ...wallDetourState, tick: wallDetourState.tick + 1 };
      scene.refreshViewModel();
      const detourPt = computeTileCenterInViewport(scene.stageDungeonView, 3, 3);
      scene.handleStagePointerMove({
        x: detourPt.x,
        y: detourPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(scene.exploreHoverPathLen).toBe(4);
      expect(scene.exploreHoverStepX[0]).toBe(1);
      expect(scene.exploreHoverStepY[0]).toBe(2);
      expect(mockCanvasStyle.cursor).toBe('pointer');
      scene.handleStagePointerDown({
        x: detourPt.x,
        y: detourPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 1, y: 2 });
      scene.clearExploreAutoWalkPath();

      // Sealed corridor: hovering (5, 3) clears preview ('none'); hovering (2, 3) warns 'hazard'
      scene.runState = { ...corridorState, tick: corridorState.tick + 1 };
      scene.refreshViewModel();
      const corrDestPt = computeTileCenterInViewport(scene.stageDungeonView, 5, 3);
      scene.handleStagePointerMove({
        x: corrDestPt.x,
        y: corrDestPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.exploreHoverKind).toBe('none');
      expect(scene.exploreHoverPathLen).toBe(0);
      expect(mockCanvasStyle.cursor).toBe('');

      const corrRingPt = computeTileCenterInViewport(scene.stageDungeonView, 2, 3);
      scene.handleStagePointerMove({
        x: corrRingPt.x,
        y: corrRingPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('hazard');
      expect(mockCanvasStyle.cursor).toBe('pointer');

      // Live fog control: (2, 2) visible = false -> hovering (5, 3) stays straight (len 4 through (2, 3))
      scene.runState = {
        ...openState,
        tick: openState.tick + 2,
        dungeon: { ...openFloor, visible: fogVis },
      };
      scene.refreshViewModel();
      scene.handleStagePointerMove({
        x: destPt.x,
        y: destPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
      expect(scene.exploreHoverPathLen).toBe(4);
      const fogSteps: string[] = [];
      for (let i = 0; i < scene.exploreHoverPathLen; i += 1) {
        fogSteps.push(`${scene.exploreHoverStepX[i]},${scene.exploreHoverStepY[i]}`);
      }
      expect(fogSteps).toContain('2,3');

      scene.handleStagePointerMove({
        x: ringPt.x,
        y: ringPt.y,
        event: { target: mockCanvasObj },
      });
      expect(scene.exploreHoverKind).toBe('safe');
    } finally {
      scene.dispose();
    }
  });
});
