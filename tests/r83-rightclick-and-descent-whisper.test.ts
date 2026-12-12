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
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { disposeTileCaches, type DungeonRenderView } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type Point,
  type Room,
  type RunState,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_OR_ENG_STAT_RE = /面板|破防|大招|真伤|吃满|\b(?:HP|ATK|DEF|SPD)\b/;
const WHISPER_MAX_CHARS = 34;

// =============================================================================
// Minimal Headless Canvas & DOM Harness for ExploreScene Right-Click Tests
// =============================================================================

function createStubCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: noop,
    getLineDash: () => [],
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    rect: noop,
    roundRect: noop,
    arc: noop,
    ellipse: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 7 }),
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  } as unknown as CanvasRenderingContext2D;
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
    return createStubCanvasCtx();
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly fireWindowEvent: (type: string, event: unknown) => void;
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

function installFakeEnv(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = createStubCanvasCtx();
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
    location: { search: '?new=1&seed=8301' },
    localStorage: storageApi,
    matchMedia: () => ({
      matches: false,
      media: '',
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

  const env: InstalledEnv = {
    host,
    windowListeners,
    fireWindowEvent(type: string, event: unknown) {
      for (const entry of [...windowListeners]) {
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
  activeEnv = env;
  return env;
}

function computeTileCenterInViewport(
  view: DungeonRenderView,
  tileX: number,
  tileY: number,
): { readonly x: number; readonly y: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / view.width, (VIEWPORT.height * 0.76) / view.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (view.playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (view.playerY + 0.5) * tileSize);
  return {
    x: originX + (tileX + 0.5) * tileSize,
    y: originY + (tileY + 0.5) * tileSize,
  };
}

function buildOpenExploreRunState(): RunState {
  const base = createRun(8301, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
  });
  const width = 11;
  const height = 9;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (let y = 1; y <= height - 2; y += 1) {
    for (let x = 1; x <= width - 2; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const stairsPos: Point = { x: width - 2, y: height - 2 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  const playerPos: Point = { x: 1, y: 3 };
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { x: 5, y: 4 },
    kind: 'spawn',
  };
  const floor: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [room],
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    explored: new Array(width * height).fill(true),
    visible: new Array(width * height).fill(true),
    visionRadius: 6,
  };
  const visibleFloor = updateFloorVisibility(floor);
  return {
    ...base,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...visibleFloor,
      explored: new Array(width * height).fill(true),
    },
  };
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  stageDungeonView: DungeonRenderView;
  baseCampOpen: boolean;
  heldMoveDirs: Direction[];
  directCanvasTarget: unknown;
  create(): void;
  update(time: number, delta: number): void;
  dispose(): void;
  teardownResources(disposeAudio: boolean): void;
  refreshViewModel(): void;
  hasActiveExploreAutoWalk(): boolean;
  hasActiveExploreHoverPreview(): boolean;
  handleWindowBlur(event?: unknown): void;
  handleStagePointerDown(pointer: {
    x: number;
    y: number;
    button?: number;
    rightButtonDown?: () => boolean;
    event?: { target?: unknown };
  }): void;
  handleStagePointerMove(pointer: {
    x: number;
    y: number;
    event?: { target?: unknown };
  }): void;
  onKeyDown(event: KeyboardEvent): void;
}

function makeKeyEvent(code: string, key: string): KeyboardEvent {
  return {
    code,
    key,
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: null,
    preventDefault: () => {},
  } as unknown as KeyboardEvent;
}

function buildThreeMemberRunOnStairs(options: {
  readonly floor?: number;
  readonly tick?: number;
  readonly memberHps: readonly [number, number, number];
}): RunState {
  const s0 = CONTENT_PACK.species[0]!.id;
  const s1 = CONTENT_PACK.species[1]!.id;
  const s2 = CONTENT_PACK.species[2]!.id;
  const base = createRun(8302, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: s0 }, { speciesId: s1 }, { speciesId: s2 }],
  });
  const members = base.party.members.map((m, idx) => {
    const requested = options.memberHps[idx] ?? m.maxHp;
    const hp = requested < 0 ? m.maxHp : Math.min(m.maxHp, requested);
    return { ...m, hp };
  });
  return {
    ...base,
    floor: options.floor ?? 1,
    tick: options.tick ?? 20,
    phase: 'explore',
    battle: null,
    party: {
      ...base.party,
      members,
    },
    dungeon: {
      ...base.dungeon,
      floorIndex: options.floor ?? 1,
      playerPos: { ...base.dungeon.stairsPos },
      stairsUnlocked: true,
    },
  };
}

afterEach(() => {
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [R81-Play-1][P1] Right-Click Auto-Walk Cancel & Context Menu Suppression
// =============================================================================

describe('[R81-Play-1][P1] ExploreScene right-click contextmenu suppression & auto-walk cancel', () => {
  it('calls preventDefault() on game canvas contextmenu (with proper this binding), cancels auto-walk / hover preview / held movement, and handles synthetic & right-click pointerdown sequences', () => {
    const env = installFakeEnv();
    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;

    try {
      scene.create();
      scene.baseCampOpen = false;
      scene.runState = buildOpenExploreRunState();
      scene.refreshViewModel();

      const startAutoWalkAndHover = () => {
        scene.runState = buildOpenExploreRunState();
        scene.refreshViewModel();
        const hoverPt = computeTileCenterInViewport(scene.stageDungeonView, 6, 3);
        scene.handleStagePointerMove({
          x: hoverPt.x,
          y: hoverPt.y,
          event: { target: mockCanvasObj },
        });
        expect(scene.hasActiveExploreHoverPreview()).toBe(true);

        const destPt = computeTileCenterInViewport(scene.stageDungeonView, 7, 3);
        scene.handleStagePointerDown({
          x: destPt.x,
          y: destPt.y,
          button: 0,
          event: { target: mockCanvasObj },
        });
        expect(scene.hasActiveExploreAutoWalk()).toBe(true);
        expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 3 });

        // Re-arm hover preview + held movement to verify contextmenu clears all three
        scene.handleStagePointerMove({
          x: hoverPt.x,
          y: hoverPt.y,
          event: { target: mockCanvasObj },
        });
        scene.onKeyDown(makeKeyEvent('KeyD', 'd'));
        expect(scene.heldMoveDirs.length).toBeGreaterThanOrEqual(1);
      };

      // 1a. Native browser contextmenu event on game canvas: must call preventDefault() with event as `this`
      startAutoWalkAndHover();
      let preventDefaultCount = 0;
      const canvasCtxEvent = {
        type: 'contextmenu',
        target: mockCanvasObj,
        preventDefault(this: unknown) {
          if (this !== canvasCtxEvent) {
            throw new TypeError('Illegal invocation');
          }
          preventDefaultCount += 1;
        },
      };
      env.fireWindowEvent('contextmenu', canvasCtxEvent);
      expect(preventDefaultCount).toBe(1);
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      expect(scene.heldMoveDirs.length).toBe(0);

      const posAfterCancel = { ...scene.runState!.dungeon.playerPos };
      for (let i = 0; i < 6; i += 1) {
        scene.update(50 * (i + 1), 50);
      }
      expect(scene.runState!.dungeon.playerPos).toEqual(posAfterCancel);

      // 1b. Real right-click sequence: pointerdown(button=2) followed by canvas contextmenu
      startAutoWalkAndHover();
      scene.handleStagePointerDown({
        x: 640,
        y: 360,
        button: 2,
        rightButtonDown: () => true,
        event: { target: mockCanvasObj },
      });
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.hasActiveExploreHoverPreview()).toBe(false);
      const preventRightClickMenu = vi.fn();
      env.fireWindowEvent('contextmenu', {
        type: 'contextmenu',
        target: mockCanvasObj,
        preventDefault: preventRightClickMenu,
      });
      expect(preventRightClickMenu).toHaveBeenCalledTimes(1);
      expect(scene.heldMoveDirs.length).toBe(0);

      // 1c. Synthetic contextmenu event omitting `type` but targeting game canvas still suppresses menu
      const preventSynthetic = vi.fn();
      env.fireWindowEvent('contextmenu', {
        target: mockCanvasObj,
        preventDefault: preventSynthetic,
      });
      expect(preventSynthetic).toHaveBeenCalledTimes(1);

      // 1d. Direct canvas target match (when directCanvasTarget differs from mockCanvasObj)
      const directCanvas = { tagName: 'CANVAS' };
      scene.directCanvasTarget = directCanvas;
      const preventDirect = vi.fn();
      env.fireWindowEvent('contextmenu', {
        type: 'contextmenu',
        target: directCanvas,
        preventDefault: preventDirect,
      });
      expect(preventDirect).toHaveBeenCalledTimes(1);
      scene.directCanvasTarget = null;
    } finally {
      scene.dispose();
    }
  });

  it('does not call preventDefault() on non-canvas targets or blur events, tolerates stub/malformed events, and cleanly detaches listeners across shutdown/restart/dispose', () => {
    const env = installFakeEnv();
    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;

    try {
      scene.create();
      scene.baseCampOpen = false;
      scene.runState = buildOpenExploreRunState();
      scene.refreshViewModel();

      expect(env.windowListeners.filter((l) => l.type === 'contextmenu').length).toBe(1);
      expect(env.windowListeners.filter((l) => l.type === 'blur').length).toBe(1);

      // 2a. Non-canvas target (e.g. backup textarea in Chronicle modal) preserves native contextmenu
      const modalInput = new FakeElement('textarea');
      const modalPrevent = vi.fn();
      scene.onKeyDown(makeKeyEvent('KeyD', 'd'));
      expect(scene.heldMoveDirs.length).toBe(1);
      env.fireWindowEvent('contextmenu', {
        type: 'contextmenu',
        target: modalInput,
        preventDefault: modalPrevent,
      });
      expect(modalPrevent).not.toHaveBeenCalled();
      expect(scene.heldMoveDirs.length).toBe(0);

      // 2b. Window blur event MUST NOT call preventDefault even if target were canvas
      const blurPrevent = vi.fn();
      scene.onKeyDown(makeKeyEvent('KeyD', 'd'));
      env.fireWindowEvent('blur', {
        type: 'blur',
        target: mockCanvasObj,
        preventDefault: blurPrevent,
      });
      expect(blurPrevent).not.toHaveBeenCalled();
      expect(scene.heldMoveDirs.length).toBe(0);

      // 2c. Direct 0-arg handleWindowBlur() and stub/malformed events never throw
      expect(() => scene.handleWindowBlur()).not.toThrow();
      for (const stubEvent of [
        undefined,
        null,
        {},
        { target: null },
        { type: 'contextmenu', target: mockCanvasObj },
        { type: 'contextmenu', target: mockCanvasObj, preventDefault: 'not-a-function' },
      ]) {
        scene.onKeyDown(makeKeyEvent('KeyD', 'd'));
        expect(() => env.fireWindowEvent('contextmenu', stubEvent)).not.toThrow();
        expect(scene.heldMoveDirs.length).toBe(0);
      }

      // 2d. Shutdown (teardownResources(false)) detaches listeners; re-create() attaches cleanly with zero leak
      scene.teardownResources(false);
      expect(env.windowListeners.filter((l) => l.type === 'contextmenu').length).toBe(0);
      expect(env.windowListeners.filter((l) => l.type === 'blur').length).toBe(0);

      scene.create();
      expect(env.windowListeners.filter((l) => l.type === 'contextmenu').length).toBe(1);
      expect(env.windowListeners.filter((l) => l.type === 'blur').length).toBe(1);
    } finally {
      scene.dispose();
    }

    // 2e. After dispose(), zero contextmenu or blur listeners remain leaked on window
    expect(env.windowListeners.filter((l) => l.type === 'contextmenu').length).toBe(0);
    expect(env.windowListeners.filter((l) => l.type === 'blur').length).toBe(0);
  });
});

// =============================================================================
// 2. [R75-Play-8] Explicit Floor-Descent Auto-Revive & Living-Heal Whisper
// =============================================================================

describe('[R75-Play-8] liveAdapter floor-descent auto-revive & living-heal whisper', () => {
  it('emits concise <=34-char Chinese whispers distinguishing all 4 recovery cases via real sim.step descend (non-boss 2F and boss 3F)', () => {
    // Case 1: Both revived (1 fainted) and living healed (2 damaged) -> Floor 2
    const bothPre = buildThreeMemberRunOnStairs({ floor: 1, tick: 24, memberHps: [0, 8, 10] });
    const bothPost = step(bothPre, { type: 'descend' });
    const bothHeals = bothPost.lastEvents.filter((e) => e.type === 'heal_resolved');
    expect(bothHeals.length).toBe(3);
    expect(bothHeals.filter((e) => e.resultingHp === e.amount).length).toBe(1);
    expect(bothHeals.filter((e) => e.resultingHp > e.amount).length).toBe(2);

    const bothVm = projectRunStateToViewModel(bothPost, { content: CONTENT_PACK });
    const bothLine = bothVm.latestEventLine ?? '';
    expect(bothLine).toBe(`#${bothPost.tick} 已下探至 2F · 1只复苏、2只回血`);
    expect(bothLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    expect(findForbiddenTerm(bothLine)).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(bothLine)).toBe(false);

    // Case 2: Revived only (2 fainted, 1 full HP) -> Floor 2
    const reviveOnlyPre = buildThreeMemberRunOnStairs({ floor: 1, tick: 24, memberHps: [0, 0, -1] });
    const reviveOnlyPost = step(reviveOnlyPre, { type: 'descend' });
    const reviveOnlyVm = projectRunStateToViewModel(reviveOnlyPost, { content: CONTENT_PACK });
    const reviveOnlyLine = reviveOnlyVm.latestEventLine ?? '';
    expect(reviveOnlyLine).toBe(`#${reviveOnlyPost.tick} 已下探至 2F · 2只阵亡同伴复苏`);
    expect(reviveOnlyLine).not.toContain('回血');
    expect(reviveOnlyLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    expect(findForbiddenTerm(reviveOnlyLine)).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(reviveOnlyLine)).toBe(false);

    // Case 3: Living healed only (2 damaged living, 1 full HP) -> Floor 2
    const healOnlyPre = buildThreeMemberRunOnStairs({ floor: 1, tick: 24, memberHps: [8, 10, -1] });
    const healOnlyPost = step(healOnlyPre, { type: 'descend' });
    const healOnlyVm = projectRunStateToViewModel(healOnlyPost, { content: CONTENT_PACK });
    const healOnlyLine = healOnlyVm.latestEventLine ?? '';
    expect(healOnlyLine).toBe(`#${healOnlyPost.tick} 已下探至 2F · 2只同伴休整回血`);
    expect(healOnlyLine).not.toContain('复苏');
    expect(healOnlyLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    expect(findForbiddenTerm(healOnlyLine)).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(healOnlyLine)).toBe(false);

    // Case 4: Full-HP descent (neither revived nor healed) -> keeps existing concise whisper unchanged
    const fullPre = buildThreeMemberRunOnStairs({ floor: 1, tick: 24, memberHps: [-1, -1, -1] });
    const fullPost = step(fullPre, { type: 'descend' });
    expect(fullPost.lastEvents).toEqual([{ type: 'floor_descended', floor: 2, isBossFloor: false }]);
    const fullVm = projectRunStateToViewModel(fullPost, { content: CONTENT_PACK });
    const fullLine = fullVm.latestEventLine ?? '';
    expect(fullLine).toBe(`#${fullPost.tick} 沿石阶下探至第 2 层`);
    expect(fullLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);

    // Boss floor (Floor 3, high 4-digit tick) stays <= 34 chars and preserves boss floor cue across all 4 cases
    const bossBothPre = buildThreeMemberRunOnStairs({ floor: 2, tick: 9998, memberHps: [0, 8, 10] });
    const bossBothPost = step(bossBothPre, { type: 'descend' });
    expect(bossBothPost.dungeon.isBossFloor).toBe(true);
    const bossBothLine =
      projectRunStateToViewModel(bossBothPost, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(bossBothLine).toBe(`#${bossBothPost.tick} 已下探至 3F（镇庭首领层）· 1只复苏、2只回血`);
    expect(bossBothLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
    expect(findForbiddenTerm(bossBothLine)).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(bossBothLine)).toBe(false);

    const bossFullPre = buildThreeMemberRunOnStairs({ floor: 2, tick: 9998, memberHps: [-1, -1, -1] });
    const bossFullPost = step(bossFullPre, { type: 'descend' });
    const bossFullLine =
      projectRunStateToViewModel(bossFullPost, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(bossFullLine).toBe(`#${bossFullPost.tick} 沿石阶下探至第 3 层（镇庭首领层）`);
    expect(bossFullLine.length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
  });

  it('ignores non-party, zero/negative/non-finite, post-descent, and malformed heal_resolved events and deduplicates repeated party uids', () => {
    const base = buildThreeMemberRunOnStairs({ floor: 1, tick: 30, memberHps: [-1, -1, -1] });
    const p0 = base.party.members[0]!.uid;
    const p1 = base.party.members[1]!.uid;
    const descendEv: SimEvent = { type: 'floor_descended', floor: 2, isBossFloor: false };

    // 1. Only non-party / zero-amount / negative / NaN / impossible (resultingHp < amount) / post-descent heals -> ignored -> full-HP whisper
    const ignoredEventsState: RunState = {
      ...base,
      floor: 2,
      lastEvents: [
        null as unknown as SimEvent,
        { type: 'heal_resolved', actorUid: 'foe_0', targetUid: 'foe_0', amount: 10, resultingHp: 10 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 0, resultingHp: 0 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: -4, resultingHp: 10 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: Number.NaN, resultingHp: 10 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 12, resultingHp: 8 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 5 } as unknown as SimEvent,
        descendEv,
        // Trailing heal AFTER floor_descended must not be counted as descent recovery
        { type: 'heal_resolved', actorUid: p1, targetUid: p1, amount: 8, resultingHp: 8 },
      ],
    };
    const ignoredVm = projectRunStateToViewModel(ignoredEventsState, { content: CONTENT_PACK });
    expect(ignoredVm.latestEventLine).toBe('#30 沿石阶下探至第 2 层');

    // 2. Duplicate heal_resolved entries for the same party uid are deduplicated
    const dupEventsState: RunState = {
      ...base,
      floor: 2,
      lastEvents: [
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 9, resultingHp: 9 },
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 9, resultingHp: 9 },
        { type: 'heal_resolved', actorUid: p1, targetUid: p1, amount: 6, resultingHp: 22 },
        { type: 'heal_resolved', actorUid: p1, targetUid: p1, amount: 6, resultingHp: 28 },
        descendEv,
      ],
    };
    const dupVm = projectRunStateToViewModel(dupEventsState, { content: CONTENT_PACK });
    expect(dupVm.latestEventLine).toBe('#30 已下探至 2F · 1只复苏、1只回血');
    expect((dupVm.latestEventLine ?? '').length).toBeLessThanOrEqual(WHISPER_MAX_CHARS);
  });

  it('[R83-P2] scopes descent heals strictly to the contiguous heal_resolved tail before the latest floor_descended and clamps invalid ev.floor with state.floor <= 0 to >= 1', () => {
    const base = buildThreeMemberRunOnStairs({ floor: 1, tick: 35, memberHps: [-1, -1, -1] });
    const p0 = base.party.members[0]!.uid;
    const p1 = base.party.members[1]!.uid;

    // 1a. Unrelated earlier heal separated by sanctuary_resolved must NOT leak into floor_descended
    const separatedBySanctuaryState: RunState = {
      ...base,
      floor: 2,
      lastEvents: [
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 10, resultingHp: 10 },
        {
          type: 'sanctuary_resolved',
          sanctuaryId: 'sanc_1',
          choice: 'rest',
          healedTotal: 10,
          hostilityDelta: 0,
        } as unknown as SimEvent,
        { type: 'floor_descended', floor: 2, isBossFloor: false },
      ],
    };
    const sanctuarySepVm = projectRunStateToViewModel(separatedBySanctuaryState, {
      content: CONTENT_PACK,
    });
    expect(sanctuarySepVm.latestEventLine).toBe('#35 沿石阶下探至第 2 层');

    // 1b. Earlier floor_descended heals must NOT leak into a later floor_descended
    const twoDescendsState: RunState = {
      ...base,
      floor: 3,
      lastEvents: [
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 10, resultingHp: 10 },
        { type: 'floor_descended', floor: 2, isBossFloor: false },
        { type: 'floor_descended', floor: 3, isBossFloor: true },
      ],
    };
    const twoDescendsVm = projectRunStateToViewModel(twoDescendsState, { content: CONTENT_PACK });
    expect(twoDescendsVm.latestEventLine).toBe('#35 沿石阶下探至第 3 层（镇庭首领层）');

    // 1c. Duplicate reference to the same floor_descended object uses lastIndexOf + contiguous backward scan
    const sharedDescendEv: SimEvent = { type: 'floor_descended', floor: 2, isBossFloor: false };
    const sharedRefState: RunState = {
      ...base,
      floor: 2,
      lastEvents: [
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 10, resultingHp: 10 },
        sharedDescendEv,
        null as unknown as SimEvent,
        { type: 'heal_resolved', actorUid: p1, targetUid: p1, amount: 6, resultingHp: 22 },
        sharedDescendEv,
      ],
    };
    const sharedRefVm = projectRunStateToViewModel(sharedRefState, { content: CONTENT_PACK });
    expect(sharedRefVm.latestEventLine).toBe('#35 已下探至 2F · 1只同伴休整回血');

    // 2. Invalid ev.floor (NaN / undefined) with state.floor <= 0 clamps cleanly to floor 1 (never 0F / 第 0 层)
    const zeroFloorWithHealState: RunState = {
      ...base,
      floor: 0,
      lastEvents: [
        { type: 'heal_resolved', actorUid: p0, targetUid: p0, amount: 8, resultingHp: 8 },
        { type: 'floor_descended', floor: Number.NaN, isBossFloor: false },
      ],
    };
    const zeroFloorHealVm = projectRunStateToViewModel(zeroFloorWithHealState, {
      content: CONTENT_PACK,
    });
    expect(zeroFloorHealVm.latestEventLine).toBe('#35 已下探至 1F · 1只阵亡同伴复苏');

    const zeroFloorNoHealState: RunState = {
      ...base,
      floor: 0,
      lastEvents: [
        { type: 'floor_descended', floor: undefined as unknown as number, isBossFloor: false },
      ],
    };
    const zeroFloorNoHealVm = projectRunStateToViewModel(zeroFloorNoHealState, {
      content: CONTENT_PACK,
    });
    expect(zeroFloorNoHealVm.latestEventLine).toBe('#35 沿石阶下探至第 1 层');
  });
});
