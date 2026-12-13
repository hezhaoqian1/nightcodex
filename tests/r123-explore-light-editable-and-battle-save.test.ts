import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserMockState = {
  loopRunning: true,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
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
        on: () => {},
        off: () => {},
      };
      public readonly game = {
        canvas: null,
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
import type { Point2D } from '../src/render/coords';
import {
  disposeTileCaches,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import * as storageModule from '../src/save/storage';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadRunSave,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Recording Canvas2D & Storage Harness
// =============================================================================

interface RecordedGradient {
  readonly x0: number;
  readonly y0: number;
  readonly r0: number;
  readonly x1: number;
  readonly y1: number;
  readonly r1: number;
  readonly compositeOp: string;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordingCanvasHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly radialGradients: RecordedGradient[];
  readonly playerTokenArcs: RecordedArc[];
  reset(): void;
}

function createRecordingCanvas(): RecordingCanvasHandle {
  const radialGradients: RecordedGradient[] = [];
  const playerTokenArcs: RecordedArc[] = [];
  let globalCompositeOperation = 'source-over';
  let globalAlpha = 1;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let currentPathArcs: RecordedArc[] = [];

  interface Frame {
    readonly globalCompositeOperation: string;
    readonly globalAlpha: number;
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }
  const stack: Frame[] = [];

  const raw: Record<string, unknown> = {
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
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
    save(): void {
      stack.push({
        globalCompositeOperation,
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        globalCompositeOperation = prev.globalCompositeOperation;
        globalAlpha = prev.globalAlpha;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    },
    translate(x: number, y: number): void {
      tx += x * sx;
      ty += y * sy;
    },
    scale(x: number, y: number): void {
      sx *= x;
      sy *= y;
    },
    rotate(): void {},
    beginPath(): void {
      currentPathArcs = [];
    },
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    rect(): void {},
    clip(): void {},
    setLineDash(): void {},
    arc(x: number, y: number, r: number): void {
      currentPathArcs.push({ x: tx + x * sx, y: ty + y * sy, r });
    },
    ellipse(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    clearRect(): void {},
    fill(): void {
      for (const a of currentPathArcs) {
        if (a.r >= 3 && a.r <= 24) {
          playerTokenArcs.push(a);
        }
      }
    },
    stroke(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText(): { readonly width: number } {
      return { width: 40 };
    },
    createLinearGradient(): { addColorStop: () => void } {
      return { addColorStop() {} };
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): { addColorStop: () => void } {
      radialGradients.push({
        x0: tx + x0 * sx,
        y0: ty + y0 * sy,
        r0,
        x1: tx + x1 * sx,
        y1: ty + y1 * sy,
        r1,
        compositeOp: globalCompositeOperation,
      });
      return { addColorStop() {} };
    },
    getTransform(): { a: number; b: number; c: number; d: number; e: number; f: number } {
      return { a: sx, b: 0, c: 0, d: sy, e: tx, f: ty };
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    radialGradients,
    playerTokenArcs,
    reset(): void {
      radialGradients.length = 0;
      playerTokenArcs.length = 0;
      tx = 0;
      ty = 0;
      sx = 1;
      sy = 1;
      globalCompositeOperation = 'source-over';
      globalAlpha = 1;
      stack.length = 0;
    },
  };
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public hidden = false;
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  private readonly rootHost: FakeElement | null;

  constructor(tagName: string, rootHost: FakeElement | null = null) {
    this.tagName = tagName.toUpperCase();
    this.rootHost = rootHost;
  }

  public get isConnected(): boolean {
    if (this.rootHost === null) {
      return false;
    }
    let cur: FakeElement | null = this;
    let guard = 0;
    while (cur !== null && guard < 32) {
      if (cur === this.rootHost) {
        return true;
      }
      cur = cur.parentNode;
      guard += 1;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
    if (name.toLowerCase() === 'hidden') {
      this.hidden = true;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    let guard = 0;
    while (cur !== null && guard < 32) {
      if (selector === '[hidden]') {
        if (cur.hidden || cur.attributes.has('hidden')) {
          return cur;
        }
      } else if (selector.includes('contenteditable')) {
        const attr = cur.attributes.get('contenteditable');
        if (attr !== undefined) {
          return cur;
        }
      }
      cur = cur.parentElement;
      guard += 1;
    }
    return null;
  }
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  isPreview: boolean;
  cleanedUp: boolean;
  runSaveDirty: boolean;
  runSaveFailed: boolean;
  metaSaveDirty: boolean;
  metaSaveFailed: boolean;
  saveWriteFailed: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
  pendingRunSaveTimer: ReturnType<typeof setTimeout> | null;
  pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null;
  scheduleDebouncedRunSave(): void;
  scheduleDebouncedMetaSave(): void;
  stageDungeonView: DungeonRenderView;
  playerGlideFrom: Point | null;
  playerGlideTo: Point | null;
  playerGlideElapsedSec: number;
  playerGlideDurationSec: number;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  codexModal?: { isOpen?: () => boolean; open?: () => void };
  audio?: { isMuted?: () => boolean; toggleMute?: () => boolean };
  onKeyDown(ev: KeyboardEvent): void;
  toggleMute(): void;
  toggleCodex(): void;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  flushSaveSilently(): void;
  flushSaveManually(): void;
  teardownResources(disposeAudio: boolean): void;
  handlePageHide: () => void;
  handleVisibilityChange: () => void;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView?: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly unknown[];
    },
  ): void;
  dispose(): void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'localStorage',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface TestEnv {
  readonly body: FakeElement;
  readonly doc: {
    activeElement: unknown;
    hidden: boolean;
    visibilityState: 'visible' | 'hidden';
    body: FakeElement;
    createElement: (tag: string) => FakeElement;
    addEventListener: () => void;
    removeEventListener: () => void;
  };
  readonly store: Map<string, string>;
  readonly setItemKeys: string[];
  readonly removeItemKeys: string[];
  readonly makeEl: (tag: string) => FakeElement;
  readonly restore: () => void;
}

let activeEnv: TestEnv | null = null;

function installEnv(): TestEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const body = new FakeElement('body');
  // Make body its own connected root
  Object.defineProperty(body, 'isConnected', { get: () => true, configurable: true });
  const makeEl = (tag: string): FakeElement => new FakeElement(tag, body);

  const store = new Map<string, string>();
  const setItemKeys: string[] = [];
  const removeItemKeys: string[] = [];

  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setItemKeys.push(k);
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      removeItemKeys.push(k);
      store.delete(k);
    },
  };

  const doc = {
    activeElement: body as unknown,
    hidden: false,
    visibilityState: 'visible' as 'visible' | 'hidden',
    body,
    createElement: (tag: string) => makeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    location: { search: '' },
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  const env: TestEnv = {
    body,
    doc,
    store,
    setItemKeys,
    removeItemKeys,
    makeEl,
    restore(): void {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

function makeKeyEvent(
  code: string,
  overrides: Partial<{
    key: string;
    target: unknown;
    repeat: boolean;
  }> = {},
): KeyboardEvent & { readonly wasDefaultPrevented: () => boolean } {
  let prevented = false;
  const ev = {
    code,
    key: overrides.key ?? (code.startsWith('Key') ? code.slice(3).toLowerCase() : code),
    repeat: overrides.repeat ?? false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: 'target' in overrides ? overrides.target : null,
    get defaultPrevented(): boolean {
      return prevented;
    },
    preventDefault(): void {
      prevented = true;
    },
    wasDefaultPrevented: () => prevented,
  };
  return ev as unknown as KeyboardEvent & { readonly wasDefaultPrevented: () => boolean };
}

function buildSimpleDungeonView(playerX: number, playerY: number): DungeonRenderView {
  const width = 9;
  const height = 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      });
    }
  }
  return {
    floor: 1,
    width,
    height,
    playerX,
    playerY,
    cells,
  };
}

function makeMinimalExploreVm(dungeonView: DungeonRenderView): UiViewModel {
  return {
    phase: 'explore',
    dungeon: {
      floor: dungeonView.floor,
      width: dungeonView.width,
      height: dungeonView.height,
      playerX: dungeonView.playerX,
      playerY: dungeonView.playerY,
      cells: dungeonView.cells,
    },
    encounters: [],
  } as unknown as UiViewModel;
}

function findBattleEntryFromSeed(seed: number): {
  readonly preBattle: RunState;
  readonly battleEntry: RunState;
  readonly triggerInput: Input;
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

  for (let steps = 0; steps < 120; steps += 1) {
    const d = st.dungeon;
    const targets = d.encounters.filter((e) => !e.resolved);
    if (targets.length === 0) {
      throw new Error('Expected at least one unresolved encounter on Floor 1');
    }
    const targetSet = new Set(targets.map((e) => `${e.pos.x},${e.pos.y}`));
    const q: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: d.playerPos.x, y: d.playerPos.y, firstDir: null },
    ];
    const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
    let chosenDir: Direction | null = null;
    while (q.length > 0) {
      const cur = q.shift()!;
      if (targetSet.has(`${cur.x},${cur.y}`) && cur.firstDir !== null) {
        chosenDir = cur.firstDir;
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
          q.push({ x: nx, y: ny, firstDir: cur.firstDir ?? entry.dir });
        }
      }
    }
    if (chosenDir === null) {
      throw new Error('No reachable unresolved encounter on Floor 1');
    }
    const input: Input = { type: 'move', dir: chosenDir };
    const next = step(st, input, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preBattle: st, battleEntry: next, triggerInput: input };
    }
    st = next;
  }
  throw new Error('Failed to enter battle from seed within 120 steps');
}

afterEach(() => {
  vi.useRealTimers();
  disposeTileCaches();
  phaserMockState.loopRunning = true;
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [WORLD-AUD-22.1][P1] Player light-pool & token decoupling in ExploreScene
// =============================================================================

describe('[WORLD-AUD-22.1][P1] ExploreScene passes playerRenderX/Y into drawDungeonViewport', () => {
  it('tracks fractional step-glide renderPos for Pass 3 warm player light pool instead of snapping to integer tile', () => {
    disposeTileCaches();
    const rec = createRecordingCanvas();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const dungeonView = buildSimpleDungeonView(4, 4);
      scene.stageDungeonView = dungeonView;
      scene.runState = null;
      scene.reducedMotion = false;
      scene.reducedStimulus = false;

      // Mid-step glide from (3, 4) -> (4, 4): cameraPos === renderPos (fractional), screen center is (480, 270).
      scene.playerGlideFrom = { x: 3, y: 4 };
      scene.playerGlideTo = { x: 4, y: 4 };
      scene.playerGlideElapsedSec = 0.03;
      scene.playerGlideDurationSec = 0.09;

      const vm = makeMinimalExploreVm(dungeonView);
      scene.renderExploreStage(rec.ctx, vm, 960, 540);

      // Pass 3 player light pool uses globalCompositeOperation === 'lighter' radial gradients.
      // Because there are no lantern cells, the ONLY 'lighter' radial gradients are Pass 3 player light pools!
      const playerLightGrads = rec.radialGradients.filter((g) => g.compositeOp === 'lighter');
      expect(playerLightGrads.length).toBeGreaterThanOrEqual(1);

      // Since cameraPos === renderPos during step glide, player light pool MUST sit at exact viewport center (480, 270)
      // (within 0.5px), NOT snapped right onto integer tile (4, 4) (which would be > 10px off center!).
      for (const grad of playerLightGrads) {
        expect(Math.abs(grad.x0 - 480), `gliding light pool x0=${grad.x0} should match screen center 480`).toBeLessThan(
          0.5,
        );
        expect(Math.abs(grad.y0 - 270), `gliding light pool y0=${grad.y0} should match screen center 270`).toBeLessThan(
          0.5,
        );
      }
    } finally {
      scene.dispose();
    }
  });

  it('keeps Pass 3 player light pool & Pass 5 token anchored on protagonist during battle-entrance camera pan without leaking stale renderPos', () => {
    disposeTileCaches();
    const rec = createRecordingCanvas();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const dungeonView = buildSimpleDungeonView(3, 4);
      scene.stageDungeonView = dungeonView;
      scene.runState = null;
      scene.reducedMotion = false;
      scene.reducedStimulus = false;

      const width = 960;
      const height = 540;
      const rawTileSize = Math.floor(Math.min((width * 0.72) / 9, (height * 0.76) / 9));
      const tileSize = Math.max(48, Math.min(64, rawTileSize));

      // Frame 1: Battle-entrance camera panned +1.5 tiles east toward enemy (camera = (4.5, 4), player = (3, 4))
      const vm = makeMinimalExploreVm(dungeonView);
      scene.renderExploreStage(rec.ctx, vm, width, height, {
        dungeonView,
        cameraOverride: { x: 4.5, y: 4 },
        spritesOverride: [],
      });

      const expectedPlayerScreenX = width * 0.5 + (3 - 4.5) * tileSize;
      const expectedPlayerScreenY = height * 0.5;
      const entranceGrads = rec.radialGradients.filter((g) => g.compositeOp === 'lighter');
      expect(entranceGrads.length).toBeGreaterThanOrEqual(1);
      for (const grad of entranceGrads) {
        expect(Math.abs(grad.x0 - expectedPlayerScreenX)).toBeLessThan(1.0);
        expect(Math.abs(grad.y0 - expectedPlayerScreenY)).toBeLessThan(1.0);
        // Must NOT be dragged onto panned camera center (480)
        expect(Math.abs(grad.x0 - width * 0.5)).toBeGreaterThan(tileSize);
      }

      // Frame 2: Resting explore at (5, 4) -> SCRATCH_DUNGEON_VIEWPORT_OPTS overwrites playerRenderX/Y with no stale (3,4)
      rec.reset();
      const dungeonView2 = buildSimpleDungeonView(5, 4);
      scene.stageDungeonView = dungeonView2;
      scene.renderExploreStage(rec.ctx, makeMinimalExploreVm(dungeonView2), width, height);
      const restingGrads = rec.radialGradients.filter((g) => g.compositeOp === 'lighter');
      expect(restingGrads.length).toBeGreaterThanOrEqual(1);
      for (const grad of restingGrads) {
        expect(Math.abs(grad.x0 - width * 0.5)).toBeLessThan(1.0);
        expect(Math.abs(grad.y0 - height * 0.5)).toBeLessThan(1.0);
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R120-2][P1] ExploreScene editable-target visibility & activeElement safety
// =============================================================================

describe('[R120-2][P1] ExploreScene eliminates keyboard deadlock on stale hidden/detached inputs & hotkey hijack on focused inputs', () => {
  it('never deadlocks explore/battle hotkeys (KeyM/KeyC/WASD/Digit1) when event.target or activeElement is detached, self-hidden, hidden-ancestor, or Text node inside hidden contenteditable', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const run = createRun(12301, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.runState = run;
      scene.isPreview = false;

      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});

      // 1. Detached <input> (isConnected === false)
      const detachedInput = env.makeEl('input');
      expect(detachedInput.isConnected).toBe(false);

      // 2. Self-hidden connected <input hidden>
      const selfHiddenInput = env.makeEl('input');
      selfHiddenInput.hidden = true;
      env.body.appendChild(selfHiddenInput);

      // 3. Connected <textarea> inside <div hidden>
      const hiddenWrapper = env.makeEl('div');
      hiddenWrapper.hidden = true;
      const hiddenChildTextarea = env.makeEl('textarea');
      hiddenWrapper.appendChild(hiddenChildTextarea);
      env.body.appendChild(hiddenWrapper);

      // 4. Connected <select> inside wrapper with [hidden] attribute
      const hiddenAttrWrapper = env.makeEl('div');
      hiddenAttrWrapper.setAttribute('hidden', '');
      const hiddenSelect = env.makeEl('select');
      hiddenAttrWrapper.appendChild(hiddenSelect);
      env.body.appendChild(hiddenAttrWrapper);

      // 5. Connected Text node inside <div hidden><div contenteditable="true">hi</div></div>
      const hiddenCeOuter = env.makeEl('div');
      hiddenCeOuter.hidden = true;
      const ceInner = env.makeEl('div');
      ceInner.setAttribute('contenteditable', 'true');
      ceInner.isContentEditable = true;
      hiddenCeOuter.appendChild(ceInner);
      env.body.appendChild(hiddenCeOuter);
      const textInHiddenOuter = {
        nodeType: 3,
        isConnected: true,
        parentElement: ceInner,
        parentNode: ceInner,
      };

      // 6. Connected Text node inside <div contenteditable="true" hidden>hi</div>
      const selfHiddenCe = env.makeEl('div');
      selfHiddenCe.hidden = true;
      selfHiddenCe.setAttribute('contenteditable', 'true');
      selfHiddenCe.isContentEditable = true;
      env.body.appendChild(selfHiddenCe);
      const textInHiddenSelf = {
        nodeType: 3,
        isConnected: true,
        parentElement: selfHiddenCe,
        parentNode: selfHiddenCe,
      };

      const staleTargets: readonly [string, unknown][] = [
        ['detached <input>', detachedInput],
        ['self-hidden <input>', selfHiddenInput],
        ['hidden-ancestor <textarea>', hiddenChildTextarea],
        ['hidden-attr-ancestor <select>', hiddenSelect],
        ['Text node in hidden outer contenteditable', textInHiddenOuter],
        ['Text node in self-hidden contenteditable', textInHiddenSelf],
      ];

      for (const [label, staleEl] of staleTargets) {
        // Case A: stale element as event.target
        muteSpy.mockClear();
        env.doc.activeElement = env.body;
        const evAsTarget = makeKeyEvent('KeyM', { target: staleEl });
        scene.onKeyDown(evAsTarget);
        expect(muteSpy, `KeyM with event.target=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evAsTarget.wasDefaultPrevented()).toBe(true);

        // Case B: stale element as document.activeElement
        muteSpy.mockClear();
        env.doc.activeElement = staleEl;
        const evAsActive = makeKeyEvent('KeyM', { target: env.body });
        scene.onKeyDown(evAsActive);
        expect(muteSpy, `KeyM with activeElement=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evAsActive.wasDefaultPrevented()).toBe(true);
      }

      // 7. Detached Text node inside connected <div contenteditable="true"> must NOT deadlock
      const connectedCe = env.makeEl('div');
      connectedCe.isContentEditable = true;
      connectedCe.setAttribute('contenteditable', 'true');
      env.body.appendChild(connectedCe);
      const detachedTextInCe = {
        nodeType: 3,
        isConnected: false,
        parentElement: connectedCe,
        parentNode: connectedCe,
      };
      muteSpy.mockClear();
      env.doc.activeElement = detachedTextInCe;
      const evDetachedText = makeKeyEvent('KeyM', { target: detachedTextInCe });
      scene.onKeyDown(evDetachedText);
      expect(muteSpy, 'detached Text node inside contenteditable must NOT deadlock').toHaveBeenCalledTimes(1);

      // 8. Explore movement (WASD) & KeyC & Battle hotkeys ([1/2/3]/[J/K/L]/[P]/[Space]) also stay unlocked with stale hidden input
      const codexSpy = vi.spyOn(scene, 'toggleCodex').mockImplementation(() => {});
      env.doc.activeElement = selfHiddenInput;
      const evC = makeKeyEvent('KeyC', { target: selfHiddenInput });
      scene.onKeyDown(evC);
      expect(codexSpy, 'KeyC with self-hidden input must NOT deadlock').toHaveBeenCalledTimes(1);

      const evMove = makeKeyEvent('KeyD', { target: detachedInput });
      env.doc.activeElement = detachedInput;
      scene.onKeyDown(evMove);
      expect(evMove.wasDefaultPrevented(), 'WASD movement with detached input must NOT deadlock').toBe(true);

      // Battle phase hotkeys ([1], [J], [P], [Space]) must also stay unlocked when activeElement is hidden input
      const { battleEntry } = findBattleEntryFromSeed(12305);
      scene.runState = battleEntry;
      env.doc.activeElement = hiddenChildTextarea;
      for (const battleCode of ['Digit1', 'KeyJ', 'KeyP', 'Space'] as const) {
        const beforeTick = scene.runState?.tick;
        const evB = makeKeyEvent(battleCode, { target: hiddenChildTextarea });
        scene.onKeyDown(evB);
        expect(
          evB.wasDefaultPrevented(),
          `battle ${battleCode} with hidden-ancestor textarea must NOT deadlock`,
        ).toBe(true);
        expect(scene.runState?.tick).toBeGreaterThanOrEqual(beforeTick ?? 0);
        // Reset battle state so subsequent hotkey checks remain in active battle
        scene.runState = battleEntry;
      }
    } finally {
      scene.dispose();
    }
  });

  it('yields hotkeys without hijacking when a visible connected external <input>/<textarea>/<select>/contenteditable or Text node inside contenteditable holds focus (activeElement) even if event.target is window/body', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const { battleEntry } = findBattleEntryFromSeed(7);
      scene.runState = battleEntry;
      scene.isPreview = false;

      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});
      const codexSpy = vi.spyOn(scene, 'toggleCodex').mockImplementation(() => {});

      const visibleInput = env.makeEl('input');
      env.body.appendChild(visibleInput);

      const visibleTextarea = env.makeEl('textarea');
      env.body.appendChild(visibleTextarea);

      const visibleSelect = env.makeEl('select');
      env.body.appendChild(visibleSelect);

      const visibleCe = env.makeEl('div');
      visibleCe.setAttribute('contenteditable', 'true');
      visibleCe.isContentEditable = true;
      env.body.appendChild(visibleCe);

      const textInVisibleCe = {
        nodeType: 3,
        isConnected: true,
        parentElement: visibleCe,
        parentNode: visibleCe,
      };

      const activeEditables: readonly [string, unknown][] = [
        ['visible <input>', visibleInput],
        ['visible <textarea>', visibleTextarea],
        ['visible <select>', visibleSelect],
        ['visible contenteditable', visibleCe],
        ['Text node in visible contenteditable', textInVisibleCe],
      ];

      for (const [label, editable] of activeEditables) {
        env.doc.activeElement = editable;
        const beforeTick = scene.runState?.tick;
        for (const code of ['KeyM', 'KeyC', 'Digit1', 'KeyJ', 'KeyP', 'Space', 'KeyW'] as const) {
          muteSpy.mockClear();
          codexSpy.mockClear();
          const ev = makeKeyEvent(code, { target: env.body });
          scene.onKeyDown(ev);
          expect(ev.wasDefaultPrevented(), `${code} with activeElement=${label} must NOT be hijacked`).toBe(false);
          expect(muteSpy).not.toHaveBeenCalled();
          expect(codexSpy).not.toHaveBeenCalled();
          expect(scene.runState?.tick).toBe(beforeTick);
        }
      }

      // Contrast: <span contenteditable="false"> inside <div contenteditable="true"> must NOT block hotkeys
      const nonEditableInner = env.makeEl('span');
      nonEditableInner.setAttribute('contenteditable', 'false');
      nonEditableInner.isContentEditable = false;
      visibleCe.appendChild(nonEditableInner);
      env.doc.activeElement = nonEditableInner;
      muteSpy.mockClear();
      const evNonEditable = makeKeyEvent('KeyM', { target: nonEditableInner });
      scene.onKeyDown(evNonEditable);
      expect(muteSpy, 'contenteditable="false" island must NOT block hotkeys').toHaveBeenCalledTimes(1);

      // Minimal bare stub { tagName: 'INPUT' } without isConnected/hidden/closest still yields safely
      env.doc.activeElement = env.body;
      muteSpy.mockClear();
      const bareInputStub = { tagName: 'INPUT' };
      const evBareStub = makeKeyEvent('KeyM', { target: bareInputStub });
      scene.onKeyDown(evBareStub);
      expect(evBareStub.wasDefaultPrevented()).toBe(false);
      expect(muteSpy).not.toHaveBeenCalled();

      // Focused interactive button preserves native Space/Enter activation (isInteractiveKeyTarget)
      const actionBtn = env.makeEl('button');
      env.body.appendChild(actionBtn);
      env.doc.activeElement = actionBtn;
      const beforeBtnTick = scene.runState?.tick;
      const evBtnSpace = makeKeyEvent('Space', { target: actionBtn });
      scene.onKeyDown(evBtnSpace);
      expect(evBtnSpace.wasDefaultPrevented(), 'focused <button> keeps native Space activation').toBe(false);
      expect(scene.runState?.tick).toBe(beforeBtnTick);
    } finally {
      scene.dispose();
    }
  });

  it('guards HTMLButtonElement/HTMLElement === null, throwing Symbol.hasInstance, and hostile activeElement/DOM getters without throwing TypeError', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const run = createRun(12302, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.runState = run;
      scene.isPreview = false;

      const btn = env.makeEl('button');
      env.body.appendChild(btn);

      // 1. HTMLButtonElement = null and HTMLElement = null -> must NOT throw TypeError in instanceof!
      Object.defineProperty(globalThis, 'HTMLButtonElement', { value: null, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: null, configurable: true, writable: true });
      expect(() => scene.onKeyDown(makeKeyEvent('Space', { target: btn }))).not.toThrow();
      expect(() => scene.onKeyDown(makeKeyEvent('Enter', { target: btn }))).not.toThrow();

      // 2. Hostile constructor with throwing [Symbol.hasInstance]
      class ThrowingCtor {
        static [Symbol.hasInstance](): boolean {
          throw new Error('hostile hasInstance');
        }
      }
      Object.defineProperty(globalThis, 'HTMLButtonElement', {
        value: ThrowingCtor,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: ThrowingCtor,
        configurable: true,
        writable: true,
      });
      expect(() => scene.onKeyDown(makeKeyEvent('Space', { target: btn }))).not.toThrow();

      // 3. Throwing document.activeElement getter & cyclic parentElement stub
      Object.defineProperty(env.doc, 'activeElement', {
        configurable: true,
        get() {
          throw new Error('cross-origin activeElement');
        },
      });
      const cyclicNode: Record<string, unknown> = {
        nodeType: 1,
        tagName: 'DIV',
      };
      cyclicNode['parentElement'] = cyclicNode;
      expect(() => scene.onKeyDown(makeKeyEvent('KeyM', { target: cyclicNode }))).not.toThrow();

      // 4. Hostile throwing tagName on connected contentEditable still yields cleanly without throwing
      const hostileCe = env.makeEl('div');
      env.body.appendChild(hostileCe);
      Object.defineProperty(hostileCe, 'tagName', {
        configurable: true,
        get() {
          throw new Error('hostile tagName');
        },
      });
      hostileCe.isContentEditable = true;
      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});
      const evHostileCe = makeKeyEvent('KeyM', { target: hostileCe });
      expect(() => scene.onKeyDown(evHostileCe)).not.toThrow();
      expect(muteSpy).not.toHaveBeenCalled();
      expect(evHostileCe.wasDefaultPrevented()).toBe(false);

      // 5. Hostile throwing isContentEditable / isConnected / hidden / closest on <input> still yields without throwing
      const hostileInput = {
        tagName: 'INPUT',
        get isContentEditable() {
          throw new Error('hostile isContentEditable');
        },
        get isConnected() {
          throw new Error('hostile isConnected');
        },
        get hidden() {
          throw new Error('hostile hidden');
        },
        closest() {
          throw new Error('hostile closest');
        },
      };
      const evHostileInput = makeKeyEvent('KeyM', { target: hostileInput });
      expect(() => scene.onKeyDown(evHostileInput)).not.toThrow();
      expect(muteSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('[R124-5][P2] treats hidden="until-found" string property on <input> or ancestor stub (lacking getAttribute/closest) as hidden without deadlocking hotkeys, while preserving empty-string hidden="" property guard', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.runState = createRun(12405, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.isPreview = false;

      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});

      // 1. Self hidden="until-found" string property on an <input> stub lacking getAttribute & closest
      const selfUntilFoundInput = {
        nodeType: 1,
        tagName: 'INPUT',
        isConnected: true,
        hidden: 'until-found',
        parentElement: env.body,
        parentNode: env.body,
      };

      // 2. Ancestor hidden="until-found" string property on a <div> stub lacking getAttribute & closest
      const ancestorUntilFound = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: true,
        hidden: 'until-found',
        parentElement: env.body,
        parentNode: env.body,
      };
      const inputUnderUntilFound = {
        nodeType: 1,
        tagName: 'INPUT',
        isConnected: true,
        hidden: false,
        parentElement: ancestorUntilFound,
        parentNode: ancestorUntilFound,
      };

      // 3. Minimal duck-typed ancestor stub carrying only hidden="until-found" + parentElement
      const minimalUntilFoundAncestor = {
        hidden: 'until-found',
        parentElement: env.body,
      };
      const textareaUnderMinimalUntilFound = {
        tagName: 'TEXTAREA',
        isConnected: true,
        parentElement: minimalUntilFoundAncestor,
      };

      const untilFoundCases: readonly [string, unknown][] = [
        ['self hidden="until-found" <input> stub', selfUntilFoundInput],
        ['ancestor hidden="until-found" <input> stub', inputUnderUntilFound],
        ['minimal ancestor hidden="until-found" <textarea> stub', textareaUnderMinimalUntilFound],
      ];

      for (const [label, target] of untilFoundCases) {
        // Case A: event.target
        muteSpy.mockClear();
        env.doc.activeElement = env.body;
        const evTarget = makeKeyEvent('KeyM', { target });
        scene.onKeyDown(evTarget);
        expect(muteSpy, `KeyM with event.target=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evTarget.wasDefaultPrevented()).toBe(true);

        // Case B: document.activeElement
        muteSpy.mockClear();
        env.doc.activeElement = target;
        const evActive = makeKeyEvent('KeyM', { target: env.body });
        scene.onKeyDown(evActive);
        expect(muteSpy, `KeyM with activeElement=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evActive.wasDefaultPrevented()).toBe(true);
      }

      // 4. Contrast: empty-string JS property hidden="" (no hidden attribute) is visible -> STILL guards hotkeys
      const visibleEmptyHiddenPropInput = {
        nodeType: 1,
        tagName: 'INPUT',
        isConnected: true,
        hidden: '',
        parentElement: env.body,
        parentNode: env.body,
      };
      muteSpy.mockClear();
      env.doc.activeElement = visibleEmptyHiddenPropInput;
      const evVisible = makeKeyEvent('KeyM', { target: visibleEmptyHiddenPropInput });
      scene.onKeyDown(evVisible);
      expect(muteSpy, 'visible <input> with empty-string hidden prop must still guard KeyM').not.toHaveBeenCalled();
      expect(evVisible.wasDefaultPrevented()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R124-5][P2] does NOT deadlock hotkeys when an ancestor has isConnected === false, while keeping Page Visibility document.hidden safe', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.runState = createRun(12406, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.isPreview = false;

      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});

      // 1. <input> stub whose own isConnected is true (or omitted) under a disconnected ancestor (isConnected: false)
      const disconnectedAncestor = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: false,
        hidden: false,
        parentElement: null,
        parentNode: null,
      };
      const inputUnderDisconnectedAncestor = {
        nodeType: 1,
        tagName: 'INPUT',
        isConnected: true,
        hidden: false,
        parentElement: disconnectedAncestor,
        parentNode: disconnectedAncestor,
      };

      // 2. Text node inside a connected-looking contenteditable div whose parent wrapper has isConnected: false
      const ceUnderDisconnected = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: true,
        hidden: false,
        isContentEditable: true,
        parentElement: disconnectedAncestor,
        parentNode: disconnectedAncestor,
      };
      const textUnderDisconnectedCe = {
        nodeType: 3,
        isConnected: true,
        parentElement: ceUnderDisconnected,
        parentNode: ceUnderDisconnected,
      };

      for (const [label, staleTarget] of [
        ['<input> under disconnected ancestor', inputUnderDisconnectedAncestor],
        ['Text node inside contenteditable under disconnected ancestor', textUnderDisconnectedCe],
      ] as const) {
        muteSpy.mockClear();
        env.doc.activeElement = env.body;
        const evTarget = makeKeyEvent('KeyM', { target: staleTarget });
        scene.onKeyDown(evTarget);
        expect(muteSpy, `KeyM with event.target=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evTarget.wasDefaultPrevented()).toBe(true);

        muteSpy.mockClear();
        env.doc.activeElement = staleTarget;
        const evActive = makeKeyEvent('KeyM', { target: env.body });
        scene.onKeyDown(evActive);
        expect(muteSpy, `KeyM with activeElement=${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evActive.wasDefaultPrevented()).toBe(true);
      }

      // 3. Contrast: Page Visibility API document.hidden === true on Document ancestor (nodeType: 9) must NOT unlock visible <input>
      const bgDocument = { nodeType: 9, hidden: true };
      const htmlEl = {
        nodeType: 1,
        tagName: 'HTML',
        isConnected: true,
        hidden: false,
        parentElement: null,
        parentNode: bgDocument,
      };
      const bodyEl = {
        nodeType: 1,
        tagName: 'BODY',
        isConnected: true,
        hidden: false,
        parentElement: htmlEl,
        parentNode: htmlEl,
      };
      const visibleBgTabInput = {
        nodeType: 1,
        tagName: 'INPUT',
        isConnected: true,
        hidden: false,
        parentElement: bodyEl,
        parentNode: bodyEl,
      };
      muteSpy.mockClear();
      env.doc.activeElement = visibleBgTabInput;
      const evBgTab = makeKeyEvent('KeyM', { target: visibleBgTabInput });
      scene.onKeyDown(evBgTab);
      expect(muteSpy, 'Document.hidden (Page Visibility API) must NOT unlock a visible <input>').not.toHaveBeenCalled();
      expect(evBgTab.wasDefaultPrevented()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R124-5][P2] walks deeply nested 24-hop (>16 & <=64) ancestor chains for hidden, hidden="until-found", and disconnected ancestors while still guarding visible connected 24-hop editable inputs', () => {
    const env = installEnv();
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.runState = createRun(12407, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      scene.isPreview = false;

      const muteSpy = vi.spyOn(scene, 'toggleMute').mockImplementation(() => {});

      const buildDeepChain = (
        hops: number,
        rootAncestor: Record<string, unknown>,
      ): Record<string, unknown> => {
        // Place `rootAncestor` exactly `hops` parent edges above the returned `<input>` stub.
        // Omit `closest` and `getAttribute` so the ancestor visibility walk loop itself is exercised.
        let parent: Record<string, unknown> = rootAncestor;
        for (let i = 1; i < hops; i += 1) {
          parent = {
            nodeType: 1,
            tagName: 'DIV',
            isConnected: true,
            hidden: false,
            parentElement: parent,
            parentNode: parent,
          };
        }
        return {
          nodeType: 1,
          tagName: 'INPUT',
          isConnected: true,
          hidden: false,
          parentElement: parent,
          parentNode: parent,
        };
      };

      const DEEP_HOPS = 24;

      // 1. 24-hop hidden: true ancestor -> MUST NOT deadlock hotkeys
      const deepHiddenRoot = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: true,
        hidden: true,
        parentElement: env.body,
        parentNode: env.body,
      };
      const deepHiddenInput = buildDeepChain(DEEP_HOPS, deepHiddenRoot);

      // 2. 24-hop hidden: "until-found" ancestor -> MUST NOT deadlock hotkeys
      const deepUntilFoundRoot = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: true,
        hidden: 'until-found',
        parentElement: env.body,
        parentNode: env.body,
      };
      const deepUntilFoundInput = buildDeepChain(DEEP_HOPS, deepUntilFoundRoot);

      // 3. 24-hop disconnected (isConnected: false) ancestor -> MUST NOT deadlock hotkeys
      const deepDisconnectedRoot = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: false,
        hidden: false,
        parentElement: null,
        parentNode: null,
      };
      const deepDisconnectedInput = buildDeepChain(DEEP_HOPS, deepDisconnectedRoot);

      for (const [label, target] of [
        ['24-hop hidden=true ancestor', deepHiddenInput],
        ['24-hop hidden="until-found" ancestor', deepUntilFoundInput],
        ['24-hop isConnected=false ancestor', deepDisconnectedInput],
      ] as const) {
        muteSpy.mockClear();
        env.doc.activeElement = env.body;
        const evTarget = makeKeyEvent('KeyM', { target });
        scene.onKeyDown(evTarget);
        expect(muteSpy, `KeyM with event.target under ${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evTarget.wasDefaultPrevented()).toBe(true);

        muteSpy.mockClear();
        env.doc.activeElement = target;
        const evActive = makeKeyEvent('KeyM', { target: env.body });
        scene.onKeyDown(evActive);
        expect(muteSpy, `KeyM with activeElement under ${label} must NOT deadlock`).toHaveBeenCalledTimes(1);
        expect(evActive.wasDefaultPrevented()).toBe(true);
      }

      // 4. Contrast: visible connected 24-hop editable <input> MUST still guard hotkeys
      const deepVisibleRoot = {
        nodeType: 1,
        tagName: 'DIV',
        isConnected: true,
        hidden: false,
        parentElement: env.body,
        parentNode: env.body,
      };
      const deepVisibleInput = buildDeepChain(DEEP_HOPS, deepVisibleRoot);

      muteSpy.mockClear();
      env.doc.activeElement = env.body;
      const evVisibleTarget = makeKeyEvent('KeyM', { target: deepVisibleInput });
      scene.onKeyDown(evVisibleTarget);
      expect(muteSpy, 'visible connected 24-hop <input> as event.target must guard KeyM').not.toHaveBeenCalled();
      expect(evVisibleTarget.wasDefaultPrevented()).toBe(false);

      muteSpy.mockClear();
      env.doc.activeElement = deepVisibleInput;
      const evVisibleActive = makeKeyEvent('KeyM', { target: env.body });
      scene.onKeyDown(evVisibleActive);
      expect(muteSpy, 'visible connected 24-hop <input> as activeElement must guard KeyM').not.toHaveBeenCalled();
      expect(evVisibleActive.wasDefaultPrevented()).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R121-Play-1] / [R122-Play-2] Defer routine mid-battle saveRunState()
// =============================================================================

describe('[R121-Play-1][R122-Play-2] Defer routine mid-battle saveRunState() while keeping critical transitions & lifecycle flushes synchronous', () => {
  it('saves synchronously on battle entry, defers routine unchanged-phase mid-battle turns via 350ms debounce, and coalesces rapid turns into 1 write', () => {
    vi.useFakeTimers();
    const env = installEnv();
    const { preBattle, battleEntry, triggerInput } = findBattleEntryFromSeed(12310);

    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = false;
      scene.metaProgress = createDefaultMetaProgress(CONTENT_PACK);

      // 1. Battle ENTRY (explore -> battle): MUST persist synchronously immediately!
      scene.runState = battleEntry;
      env.setItemKeys.length = 0;
      scene.persistProgressAfterStep(preBattle, battleEntry, triggerInput);
      expect(
        env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length,
        'battle entry (phase change) must persist synchronously',
      ).toBe(1);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.pendingRunSaveTimer).toBeNull();

      // 2. Build 2 consecutive routine unchanged-phase mid-battle turns (non-noop switch_active / use_skill with no critical events)
      const turn1Input: Input = { type: 'switch_active', memberIndex: 1 };
      const turn1 = step(battleEntry, turn1Input, CONTENT_PACK);
      expect(turn1.phase).toBe('battle');
      expect(turn1.lastEvents.length).toBeGreaterThan(0);
      expect(turn1.lastEvents.every((e) => e.type === 'action_ignored')).toBe(false);
      const criticalTypes = new Set(['pact_resolved', 'boss_defeated', 'unit_fainted', 'boss_phase_changed']);
      expect(turn1.lastEvents.some((e) => criticalTypes.has(e.type))).toBe(false);

      const turn2Input: Input = { type: 'switch_active', memberIndex: 2 };
      const turn2 = step(turn1, turn2Input, CONTENT_PACK);
      expect(turn2.phase).toBe('battle');
      expect(turn2.lastEvents.length).toBeGreaterThan(0);
      expect(turn2.lastEvents.every((e) => e.type === 'action_ignored')).toBe(false);
      expect(turn2.lastEvents.some((e) => criticalTypes.has(e.type))).toBe(false);

      // Execute Turn 1 -> MUST defer via scheduleDebouncedRunSave (0 synchronous writes!)
      env.setItemKeys.length = 0;
      scene.runState = turn1;
      scene.persistProgressAfterStep(battleEntry, turn1, turn1Input);
      expect(
        env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length,
        'routine mid-battle Turn 1 must NOT synchronously call saveRunState()',
      ).toBe(0);
      expect(scene.runSaveDirty).toBe(true);
      expect(scene.pendingRunSaveTimer).not.toBeNull();

      // Execute Turn 2 within 150ms -> resets debounce timer, STILL 0 synchronous writes!
      vi.advanceTimersByTime(150);
      scene.runState = turn2;
      scene.persistProgressAfterStep(turn1, turn2, turn2Input);
      expect(
        env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length,
        'routine mid-battle Turn 2 must NOT synchronously call saveRunState()',
      ).toBe(0);
      expect(scene.runSaveDirty).toBe(true);
      expect(scene.pendingRunSaveTimer).not.toBeNull();

      // Advance past 350ms -> coalesces into EXACTLY 1 write containing Turn 2 state!
      vi.advanceTimersByTime(360);
      expect(env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length).toBe(1);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.pendingRunSaveTimer).toBeNull();

      const loaded = loadRunSave();
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.state.tick).toBe(turn2.tick);
        expect(loaded.data.state.phase).toBe('battle');
      }
    } finally {
      scene.dispose();
    }
  });

  it('keeps ALL critical mid-battle transitions synchronous: pact_resolved, boss_defeated, unit_fainted, boss_phase_changed, battle exit, floor change, and terminal', () => {
    vi.useFakeTimers();
    const env = installEnv();
    const { battleEntry } = findBattleEntryFromSeed(12311);

    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = false;
      scene.metaProgress = createDefaultMetaProgress(CONTENT_PACK);

      const criticalMidBattleEvents: readonly [string, SimEvent][] = [
        [
          'pact_resolved',
          {
            type: 'pact_resolved',
            speciesId: 'echo_eave',
            succeeded: false,
            chanceBp: 3500,
            enraged: true,
          },
        ],
        [
          'unit_fainted',
          {
            type: 'unit_fainted',
            uid: 'enemy_0',
            side: 'enemy',
          },
        ],
        [
          'boss_phase_changed',
          {
            type: 'boss_phase_changed',
            bossUid: 'boss_0',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 12,
            spdDelta: 2,
          },
        ],
        [
          'boss_defeated',
          {
            type: 'boss_defeated',
            bossUid: 'boss_0',
            archetypeId: 'f3_abyss',
            floor: 3,
            finalPhase: 2,
            outcome: 'slain',
            partyHealAmount: 10,
            relicRewardGranted: false,
          },
        ],
      ];

      const saveRunSpy = vi.spyOn(storageModule, 'saveRunState');
      try {
        for (const [label, ev] of criticalMidBattleEvents) {
          // Prime a pending debounced save first to verify critical transition cancels it & saves synchronously!
          scene.runSaveDirty = true;
          const nextWithCritical: RunState = {
            ...battleEntry,
            tick: battleEntry.tick + 1,
            lastEvents: [ev],
          };
          scene.runState = nextWithCritical;
          saveRunSpy.mockClear();
          scene.persistProgressAfterStep(battleEntry, nextWithCritical, { type: 'use_skill', skillIndex: 0 });
          expect(
            saveRunSpy,
            `mid-battle ${label} MUST call saveRunState() synchronously immediately`,
          ).toHaveBeenCalledTimes(1);
          expect(scene.pendingRunSaveTimer).toBeNull();
        }

        // Real pact_resolved step from sim also persists cleanly into localStorage and loads ok!
        const pactStep = step(battleEntry, { type: 'attempt_pact' }, CONTENT_PACK);
        if (pactStep.phase === 'battle' && pactStep.lastEvents.some((e) => e.type === 'pact_resolved')) {
          scene.runState = pactStep;
          env.setItemKeys.length = 0;
          saveRunSpy.mockClear();
          scene.persistProgressAfterStep(battleEntry, pactStep, { type: 'attempt_pact' });
          expect(saveRunSpy).toHaveBeenCalledTimes(1);
          expect(env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length).toBe(1);
          expect(scene.runSaveDirty).toBe(false);
        }

        // Battle exit (battle -> explore) -> synchronous
        const exitedBattle: RunState = {
          ...battleEntry,
          phase: 'explore',
          battle: null,
          tick: battleEntry.tick + 2,
          lastEvents: [],
        };
        scene.runState = exitedBattle;
        saveRunSpy.mockClear();
        scene.persistProgressAfterStep(battleEntry, exitedBattle, { type: 'use_skill', skillIndex: 0 });
        expect(saveRunSpy).toHaveBeenCalledTimes(1);
        expect(scene.pendingRunSaveTimer).toBeNull();

        // Floor change -> synchronous
        const descended: RunState = {
          ...battleEntry,
          floor: battleEntry.floor + 1,
          tick: battleEntry.tick + 3,
          lastEvents: [],
        };
        scene.runState = descended;
        saveRunSpy.mockClear();
        scene.persistProgressAfterStep(battleEntry, descended, { type: 'interact' });
        expect(saveRunSpy).toHaveBeenCalledTimes(1);
        expect(scene.pendingRunSaveTimer).toBeNull();

        // Terminal (battle -> gameover) -> clears RUN_STORAGE_KEY synchronously
        const terminal: RunState = {
          ...battleEntry,
          phase: 'gameover',
          battle: null,
          tick: battleEntry.tick + 4,
          lastEvents: [],
        };
        scene.runState = terminal;
        env.removeItemKeys.length = 0;
        scene.persistProgressAfterStep(battleEntry, terminal, { type: 'use_skill', skillIndex: 0 });
        expect(env.removeItemKeys).toContain(RUN_STORAGE_KEY);
        expect(scene.runSaveDirty).toBe(false);
      } finally {
        saveRunSpy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });

  it('flushes pending dirty mid-battle run save synchronously on pagehide, visibilitychange(hidden), manual save, and cleanup/dispose before 350ms elapses', () => {
    vi.useFakeTimers();
    const env = installEnv();
    const { battleEntry } = findBattleEntryFromSeed(12312);
    const turn1Input: Input = { type: 'switch_active', memberIndex: 1 };
    const turn1 = step(battleEntry, turn1Input, CONTENT_PACK);
    expect(turn1.phase).toBe('battle');
    expect(turn1.lastEvents.length).toBeGreaterThan(0);
    expect(turn1.lastEvents.every((e) => e.type === 'action_ignored')).toBe(false);

    const flushModes = ['pagehide', 'visibilitychange', 'manual', 'cleanup'] as const;
    for (const mode of flushModes) {
      env.store.clear();
      env.setItemKeys.length = 0;
      env.doc.hidden = false;
      env.doc.visibilityState = 'visible';

      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      try {
        scene.isPreview = false;
        scene.persistRun = true;
        scene.persistMeta = false;
        scene.metaProgress = createDefaultMetaProgress(CONTENT_PACK);
        scene.runState = turn1;
        env.store.clear();
        env.setItemKeys.length = 0;

        scene.persistProgressAfterStep(battleEntry, turn1, turn1Input);
        expect(
          env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length,
          `mode=${mode} routine mid-battle turn must defer via scheduleDebouncedRunSave()`,
        ).toBe(0);
        expect(scene.runSaveDirty).toBe(true);
        expect(scene.pendingRunSaveTimer).not.toBeNull();

        if (mode === 'pagehide') {
          scene.handlePageHide();
        } else if (mode === 'visibilitychange') {
          env.doc.hidden = true;
          env.doc.visibilityState = 'hidden';
          scene.handleVisibilityChange();
        } else if (mode === 'manual') {
          scene.flushSaveManually();
        } else {
          scene.teardownResources(false);
        }

        expect(
          env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length,
          `mode=${mode} must flush pending mid-battle run save synchronously`,
        ).toBe(1);
        expect(scene.runSaveDirty).toBe(false);
        expect(scene.pendingRunSaveTimer).toBeNull();

        const loaded = loadRunSave();
        expect(loaded.status, `mode=${mode} persisted save must load ok`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.tick).toBe(turn1.tick);
        }
      } finally {
        scene.dispose();
      }
    }
  });

  it('recovers cleanly when debounced mid-battle run save fails on quota/SecurityError and retries on pagehide without timer storms', () => {
    vi.useFakeTimers();
    const env = installEnv();
    const { battleEntry } = findBattleEntryFromSeed(12310);
    const turn1Input: Input = { type: 'switch_active', memberIndex: 1 };
    const turn1 = step(battleEntry, turn1Input, CONTENT_PACK);
    expect(turn1.phase).toBe('battle');

    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = false;
      scene.metaProgress = createDefaultMetaProgress(CONTENT_PACK);
      scene.runState = turn1;
      env.store.clear();
      env.setItemKeys.length = 0;

      // Simulate quota/SecurityError when the 350ms debounced timer fires
      const origSetItem = globalThis.localStorage.setItem;
      let shouldThrow = true;
      globalThis.localStorage.setItem = (k: string, v: string): void => {
        if (shouldThrow && k === RUN_STORAGE_KEY) {
          throw new Error('QuotaExceededError');
        }
        origSetItem(k, v);
      };

      scene.persistProgressAfterStep(battleEntry, turn1, turn1Input);
      expect(scene.runSaveDirty).toBe(true);
      expect(scene.pendingRunSaveTimer).not.toBeNull();
      expect(scene.saveWriteFailed).toBe(false);

      vi.advanceTimersByTime(360);
      expect(scene.saveWriteFailed).toBe(true);
      expect(scene.runSaveFailed).toBe(true);
      expect(scene.runSaveDirty).toBe(true);
      expect(scene.pendingRunSaveTimer).toBeNull();

      // Storage recovers -> pagehide flushes dirty battle state synchronously and clears failure flags
      shouldThrow = false;
      scene.handlePageHide();
      expect(env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY).length).toBe(1);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.runSaveFailed).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
      const loaded = loadRunSave();
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.state.tick).toBe(turn1.tick);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[R123-R2][P2-1] preserves runSaveFailed/saveWriteFailed/warn notice across intervening successful META write when routine mid-battle turn arms scheduleDebouncedRunSave (and symmetrically for scheduleDebouncedMetaSave)', () => {
    vi.useFakeTimers();
    const env = installEnv();
    phaserMockState.loopRunning = true;

    // Find a battle entry that increments seenCount (seen-only codex change -> triggers scheduleDebouncedMetaSave)
    const { preBattle, battleEntry, triggerInput } = findBattleEntryFromSeed(3);
    const turn1Input: Input = { type: 'switch_active', memberIndex: 1 };
    const turn1 = step(battleEntry, turn1Input, CONTENT_PACK);
    expect(turn1.phase).toBe('battle');

    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.isPreview = false;
      scene.persistRun = true;
      scene.persistMeta = true;
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: Math.max(1, preBattle.floor),
        codex: preBattle.codex,
      };
      scene.saveWriteFailed = false;
      scene.runSaveFailed = false;
      scene.metaSaveFailed = false;
      scene.saveNotice = null;
      const readNoticeTone = (): string | undefined => scene.saveNotice?.tone;
      env.store.clear();
      env.setItemKeys.length = 0;

      // Fail ONLY RUN_STORAGE_KEY while allowing META_STORAGE_KEY to succeed
      const origSetItem = globalThis.localStorage.setItem;
      let failRun = true;
      let failMeta = false;
      globalThis.localStorage.setItem = (k: string, v: string): void => {
        if (failRun && k === RUN_STORAGE_KEY) {
          throw new Error('QuotaExceededError on RUN');
        }
        if (failMeta && k === META_STORAGE_KEY) {
          throw new Error('QuotaExceededError on META');
        }
        origSetItem(k, v);
      };

      // t=0ms: Battle entry -> RUN_STORAGE_KEY fails synchronously, seen-only codex arms 350ms debounced META save!
      scene.runState = battleEntry;
      scene.persistProgressAfterStep(preBattle, battleEntry, triggerInput);
      expect(scene.runSaveFailed).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);
      expect(readNoticeTone()).toBe('warn');
      expect(scene.pendingMetaSaveTimer).not.toBeNull();

      // t=200ms: Routine mid-battle turn schedules 350ms debounced RUN save (due at t=550ms)
      vi.advanceTimersByTime(200);
      scene.runState = turn1;
      scene.persistProgressAfterStep(battleEntry, turn1, turn1Input);
      expect(scene.pendingRunSaveTimer).not.toBeNull();
      expect(
        scene.runSaveFailed,
        'scheduleDebouncedRunSave() MUST NOT clear runSaveFailed before the 350ms write succeeds',
      ).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);
      expect(readNoticeTone()).toBe('warn');

      // t=360ms: META_STORAGE_KEY debounced save fires and SUCCEEDS while RUN_STORAGE_KEY has still NOT succeeded!
      vi.advanceTimersByTime(160);
      expect(env.setItemKeys).toContain(META_STORAGE_KEY);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.metaSaveFailed).toBe(false);
      expect(
        scene.runSaveFailed,
        'succeeding META write MUST NOT clear runSaveFailed while RUN save is still pending/unhealed',
      ).toBe(true);
      expect(
        scene.saveWriteFailed,
        'succeeding META write MUST preserve saveWriteFailed=true until RUN save actually succeeds',
      ).toBe(true);
      expect(
        readNoticeTone(),
        'succeeding META write MUST preserve warn saveNotice until RUN save actually succeeds',
      ).toBe('warn');

      // Recover RUN_STORAGE_KEY -> t=560ms debounced RUN write fires and SUCCEEDS -> clears failure flags cleanly!
      failRun = false;
      vi.advanceTimersByTime(200);
      expect(env.setItemKeys).toContain(RUN_STORAGE_KEY);
      expect(scene.runSaveDirty).toBe(false);
      expect(scene.runSaveFailed).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
      expect(scene.saveNotice).toBeNull();

      // Symmetric check: metaSaveFailed MUST NOT be cleared prematurely by scheduleDebouncedMetaSave()
      // so an intervening successful RUN debounced write preserves saveWriteFailed & warn saveNotice!
      failMeta = true;
      env.setItemKeys.length = 0;
      scene.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(360);
      expect(scene.metaSaveFailed).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);
      expect(readNoticeTone()).toBe('warn');

      // t=0ms: arm debounced RUN save (due t=350ms), then t=150ms: re-arm debounced META save (due t=500ms)
      scene.scheduleDebouncedRunSave();
      vi.advanceTimersByTime(150);
      scene.scheduleDebouncedMetaSave();
      expect(
        scene.metaSaveFailed,
        'scheduleDebouncedMetaSave() MUST NOT clear metaSaveFailed before the 350ms write succeeds',
      ).toBe(true);

      // t=360ms: RUN debounced write succeeds while META is still failed/pending -> MUST preserve warn state!
      vi.advanceTimersByTime(210);
      expect(env.setItemKeys).toContain(RUN_STORAGE_KEY);
      expect(scene.runSaveFailed).toBe(false);
      expect(scene.metaSaveFailed).toBe(true);
      expect(scene.saveWriteFailed).toBe(true);
      expect(readNoticeTone()).toBe('warn');

      // Recover META_STORAGE_KEY -> t=510ms META debounced write succeeds -> clears failure flags cleanly!
      failMeta = false;
      vi.advanceTimersByTime(160);
      expect(env.setItemKeys).toContain(META_STORAGE_KEY);
      expect(scene.metaSaveFailed).toBe(false);
      expect(scene.saveWriteFailed).toBe(false);
      expect(scene.saveNotice).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Protected Anchors & Originality Redlines
// =============================================================================

describe('R123 ExploreScene protected anchors, R63 pact anchor & zero forbidden terms', () => {
  it('preserves all 14 ExploreScene protected anchors, R63 pactReplaceModal.open anchor, and zero forbidden terms', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r123-explore-light-editable-and-battle-save.test.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();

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
    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g)).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g)).toHaveLength(1);

    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    const openSlice = sceneSrc.slice(Math.max(0, openIdx - 600), openIdx + 450);
    expect(openSlice).toContain('targetAlreadyInCodex');
    expect(openSlice).toContain('this.currentVm.codex.entries');
  });
});
