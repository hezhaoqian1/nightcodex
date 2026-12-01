import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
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
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        once: () => {},
        off: () => {},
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { resolveBossHudLayout } from '../src/render/bossStage';
import {
  BATTLE_STAGE_SLOTS,
  SPRITE_SIZES,
  VIEWPORT,
  type Point2D,
} from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene, resolveBackRowSnipeKeys } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type AltarChoice,
  type AltarNode,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type {
  BattleView,
  EnemyIntentView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Recording Canvas2D Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public hidden = false;
  public disabled = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this._className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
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

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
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
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public closest(): FakeElement | null {
    return null;
  }

  public querySelector(): FakeElement | null {
    return null;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    return createRecordingCanvas().ctx;
  }
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly arc: { readonly x: number; readonly y: number; readonly r: number } | null;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly fillStyle: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly font: string;
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly globalAlpha: number;
}

interface RecordedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly strokeStyles: string[];
  readonly texts: RecordedText[];
  readonly fillRects: RecordedFillRect[];
  readonly pathPoints: Array<{ readonly x: number; readonly y: number }>;
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  reset(): void;
}

function createRecordingCanvas(): RecordedCanvas {
  interface TransformState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    alpha: number;
  }

  const strokes: RecordedStroke[] = [];
  const strokeStyles: string[] = [];
  const texts: RecordedText[] = [];
  const fillRects: RecordedFillRect[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];

  let depth = 0;
  let state: TransformState = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
  const stack: TransformState[] = [];
  let font = '12px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let lineWidth = 1;
  let shadowBlurVal = 0;
  let lastArc: { readonly x: number; readonly y: number; readonly r: number } | null = null;

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const toScreen = (x: number, y: number): { readonly x: number; readonly y: number } => ({
    x: state.tx + x * state.sx,
    y: state.ty + y * state.sy,
  });

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get font() {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    get globalAlpha() {
      return state.alpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      state.alpha = v;
    },
    get shadowBlur() {
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      shadowBlurVal = v;
      shadowBlurs.push(v);
    },
    save() {
      depth += 1;
      stack.push({ ...state });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) state = prev;
    },
    setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number) {
      check('setTransform', [a, d, e, f]);
      state.sx = a;
      state.sy = d;
      state.tx = e;
      state.ty = f;
    },
    translate(x: number, y: number) {
      check('translate', [x, y]);
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
      state.sx *= x;
      state.sy *= y;
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash() {},
    getLineDash: () => [],
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      const p0 = toScreen(x, y);
      fillRects.push({
        x: p0.x,
        y: p0.y,
        w: w * state.sx,
        h: h * state.sy,
        globalAlpha: state.alpha,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      strokeStyles.push(strokeStyle);
    },
    drawImage() {},
    beginPath() {
      lastArc = null;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      pathPoints.push(toScreen(x, y));
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      pathPoints.push(toScreen(x, y));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
      pathPoints.push(toScreen(x, y));
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      pathPoints.push(toScreen(x, y));
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', [x, y, r, s, e]);
      lastArc = { x, y, r };
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    clip() {},
    fill() {},
    stroke() {
      strokeStyles.push(strokeStyle);
      strokes.push({
        strokeStyle,
        lineWidth,
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    fillText(text: string, x: number, y: number) {
      check('fillText', [x, y]);
      const p = toScreen(x, y);
      texts.push({
        op: 'fillText',
        text: String(text),
        fillStyle,
        screenX: p.x,
        screenY: p.y,
        scaleX: state.sx,
        scaleY: state.sy,
        font,
      });
    },
    strokeText(text: string, x: number, y: number) {
      check('strokeText', [x, y]);
      const p = toScreen(x, y);
      texts.push({
        op: 'strokeText',
        text: String(text),
        fillStyle,
        screenX: p.x,
        screenY: p.y,
        scaleX: state.sx,
        scaleY: state.sy,
        font,
      });
    },
    measureText(text: string) {
      const m = /(\d+)px/.exec(font);
      const px = m ? Number(m[1]) : 14;
      return { width: text.length * px * 0.86 };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    strokeStyles,
    texts,
    fillRects,
    pathPoints,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    reset() {
      strokes.length = 0;
      strokeStyles.length = 0;
      texts.length = 0;
      fillRects.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
      shadowBlurs.length = 0;
      depth = 0;
      stack.length = 0;
      state = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
      lastArc = null;
    },
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
  readonly triggerOsReducedMotion: (matches: boolean) => void;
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

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeEnv(options?: {
  readonly search?: string;
  readonly osReducedMotion?: boolean;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = null;

  const host = new FakeElement('div');
  activeHost = host;
  const storage = new Map<string, string>();
  const storageApi = {
    get length() {
      return storage.size;
    },
    key(i: number) {
      return [...storage.keys()][i] ?? null;
    },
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

  let mqlMatches = Boolean(options?.osReducedMotion);
  const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: host,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=3' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      get matches() {
        return query.includes('prefers-reduced-motion: reduce') ? mqlMatches : false;
      },
      media: query,
      addEventListener: (type: string, fn: (ev: MediaQueryListEvent) => void) => {
        if (type === 'change') mqlListeners.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: MediaQueryListEvent) => void) => {
        if (type === 'change') mqlListeners.delete(fn);
      },
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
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
    storage,
    triggerOsReducedMotion(matches: boolean) {
      mqlMatches = matches;
      const ev = { matches } as MediaQueryListEvent;
      for (const fn of [...mqlListeners]) {
        fn(ev);
      }
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, desc);
        }
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Shared Sim Fixture Helpers
// =============================================================================

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

function makeKey(code: string): KeyboardEvent {
  return {
    code,
    key: code,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findRunWithAltar(startSeed = 3200): {
  readonly seed: number;
  readonly state: RunState;
  readonly altar: AltarNode;
} {
  for (let s = startSeed; s < startSeed + 400; s += 1) {
    const state = createRun(s, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      altarMode: true,
      content: CONTENT_PACK,
    });
    const altar = state.dungeon.altars?.find((a) => !a.used);
    if (altar) {
      return { seed: s, state, altar };
    }
  }
  throw new Error('Could not find run with unused blood-pact altar');
}

function positionAdjacentToAltar(
  state: RunState,
  altar: AltarNode,
): { readonly positioned: RunState; readonly dir: Direction } {
  const { width, height, tiles, encounters } = state.dungeon;
  const dirs: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const d of dirs) {
    const px = altar.pos.x + d.dx;
    const py = altar.pos.y + d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    if (encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py)) continue;
    const vis = [...state.dungeon.visible];
    const exp = [...state.dungeon.explored];
    vis[altar.pos.y * width + altar.pos.x] = true;
    exp[altar.pos.y * width + altar.pos.x] = true;
    vis[py * width + px] = true;
    exp[py * width + px] = true;
    return {
      dir: d.dir,
      positioned: {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          visible: vis,
          explored: exp,
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      },
    };
  }
  throw new Error('No adjacent walkable tile found next to altar');
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirDeltas: ReadonlyArray<readonly [Direction, number, number]> = [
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
      readonly firstDir: Direction | null;
    }> = [{ x: floor.playerPos.x, y: floor.playerPos.y, firstDir: null }];
    const visited = new Set<string>([startKey]);
    let chosenDir: Direction = 'right';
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

interface BoxRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function rectsOverlap(a: BoxRect, b: BoxRect): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

// =============================================================================
// Deliverable 1: [R36-UI-1][P1] Unify altarBurst calmStimulus Guards
// =============================================================================

describe('R54-C Deliverable 1 [R36-UI-1][P1]: Unified altarBurst calmStimulus (reducedMotion + OS reducedStimulus) guards', () => {
  it('uses shortened 0.24s static calm halo under OS reducedStimulus (zero radius expansion, settles cleanly in update), and suppresses under reducedMotion', () => {
    const { seed, state, altar } = findRunWithAltar(3200);
    const { positioned, dir } = positionAdjacentToAltar(state, altar);

    // OS prefers-reduced-motion: reduce -> reducedMotion=false (full animations), reducedStimulus=true (calm stimuli)
    activeEnv = installFakeEnv({
      search: `?new=1&seed=${seed}&altar=1`,
      osReducedMotion: true,
    });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      reducedMotion: boolean;
      reducedStimulus: boolean;
      stageDirty: boolean;
      frameAccumSec: number;
      audio: { playCue(cue: string, opts?: unknown): unknown };
      altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      handleAltarOfferChoice(choice: AltarChoice): void;
      refreshViewModel(): void;
      redrawStage(): void;
      onKeyDown(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();

    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);

      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.runState = positioned;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      expect(scene.runState?.pendingAltarId).toBe(altar.id);

      // 1. Resolving altar offering under OS reducedStimulus spawns calm 0.24s static halo (matching mon-fx R3b)
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.runState?.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
      expect(scene.altarBurst).not.toBeNull();
      expect(scene.altarBurst!.durationSec).toBeCloseTo(0.24, 5);

      // 2. Pass C5 draws static non-expanding radii across elapsedSec=0.02 vs 0.16 (never full-motion 0.92 ink alpha)
      scene.altarBurst!.elapsedSec = 0.02;
      const earlyRec = createRecordingCanvas();
      scene.renderExploreStage(earlyRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(earlyRec.saveDepth()).toBe(0);
      expect(earlyRec.nonFinite).toEqual([]);
      expect(earlyRec.strokeStyles).not.toContain(withAlpha(PALETTE.inkDeep, 0.92));

      scene.altarBurst!.elapsedSec = 0.16;
      const lateRec = createRecordingCanvas();
      scene.renderExploreStage(lateRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(lateRec.saveDepth()).toBe(0);
      expect(lateRec.nonFinite).toEqual([]);
      const earlyArcs = earlyRec.strokes
        .filter((s) => s.arc !== null)
        .map((s) => Number(s.arc!.r.toFixed(3)));
      const lateArcs = lateRec.strokes
        .filter((s) => s.arc !== null)
        .map((s) => Number(s.arc!.r.toFixed(3)));
      expect(lateArcs).toEqual(earlyArcs);

      // 3. update() expires the calm 0.24s halo cleanly and marks stageDirty (zero infinite frozen halo!)
      scene.stageDirty = false;
      scene.frameAccumSec = 0;
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      scene.update(1000, 50);
      scene.update(1050, 50);
      expect(scene.altarBurst).toBeNull();
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      redrawSpy.mockRestore();

      // 4. Explicit reducedMotion=true immediately clears any injected altarBurst in update()
      scene.reducedMotion = true;
      scene.altarBurst = { x: altar.pos.x, y: altar.pos.y, elapsedSec: 0, durationSec: 0.24 };
      scene.update(1016, 16);
      expect(scene.altarBurst).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('clamps active altarBurst duration and switches to static calm halo inside syncMotionStimulusMode() when OS prefers-reduced-motion switches on mid-burst, while preserving full-motion burst', () => {
    const { seed, state, altar } = findRunWithAltar(3250);
    const { positioned, dir } = positionAdjacentToAltar(state, altar);

    activeEnv = installFakeEnv({
      search: `?new=1&seed=${seed}&altar=1`,
      osReducedMotion: false,
    });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      reducedMotion: boolean;
      reducedStimulus: boolean;
      altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      handleAltarOfferChoice(choice: AltarChoice): void;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();

    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(false);

      scene.runState = positioned;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      scene.handleAltarOfferChoice('offer');

      // Full-motion spawns and renders altarBurst normally
      expect(scene.altarBurst).not.toBeNull();
      expect(scene.altarBurst!.durationSec).toBeCloseTo(0.5, 5);
      const fullRec = createRecordingCanvas();
      scene.renderExploreStage(fullRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(fullRec.saveDepth()).toBe(0);
      expect(fullRec.strokeStyles).toContain(withAlpha(PALETTE.inkDeep, 0.92));

      // OS switches prefers-reduced-motion: reduce ON -> clamps active altarBurst to <= 0.24s static calm halo!
      activeEnv.triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.altarBurst).not.toBeNull();
      expect(scene.altarBurst!.durationSec).toBeLessThanOrEqual(0.24);
      const calmRec = createRecordingCanvas();
      scene.renderExploreStage(calmRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(calmRec.strokeStyles).not.toContain(withAlpha(PALETTE.inkDeep, 0.92));
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Deliverable 2: Top-1 16781 Back-Row Targeted Weakness & Hostility Readout
// =============================================================================

describe('R54-C Deliverable 2: Targeted Back-Row Foe On-Stage Weakness & Hostility Readout (drawBackFoeMiniPlate)', () => {
  function buildDuoBattleRun(options?: {
    readonly backWeakness?: number;
    readonly backHostility?: number;
    readonly floorHostility?: number;
    readonly backStatuses?: readonly { readonly id: 'corrode' | 'seal' | 'echo' | 'ember'; readonly stacks: number; readonly duration: number }[];
  }): RunState {
    const run = enterFirstBattle(20261128, [{ speciesId: 'corrode_moss' }]);
    const templateEnemy = run.battle!.enemies[0]!;
    return {
      ...run,
      floorHostility: options?.floorHostility ?? 10,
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
            shield: 12,
            weakness: 1,
            hostility: 2,
          },
          {
            ...templateEnemy,
            uid: 'foe_back',
            speciesId: 'echo_knell',
            row: 'back',
            hp: 58,
            maxHp: 58,
            shield: 0,
            weakness: options?.backWeakness ?? 0,
            hostility: options?.backHostility ?? 5,
            statuses: [...(options?.backStatuses ?? [])],
          },
        ],
      },
    };
  }

  it('renders 虚弱 X/5 and 敌意 N inside the back-row mini-plate when [Tab] targets the back foe, keeps untargeted hostility hidden, and stays strictly inside viewport safe bounds', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=5401' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      currentVm: UiViewModel;
      selectedTargetIndex: number;
      hasManualTargetSelection: boolean;
      renderBattleStage(
        ctx: CanvasRenderingContext2D,
        battle: BattleView,
        width: number,
        height: number,
        hidePrimaryFoePlate?: boolean,
      ): void;
    };
    scene.create();

    try {
      // 1. Untargeted back-row foe with weakness=0 -> no 虚弱 0/5, no 敌意 on back plate
      const runWeak0 = buildDuoBattleRun({ backWeakness: 0, backHostility: 5, floorHostility: 10 });
      const vmFrontSel = projectRunStateToViewModel(runWeak0, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      const recFront = createRecordingCanvas();
      scene.currentVm = vmFrontSel;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.renderBattleStage(recFront.ctx, vmFrontSel.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recFront.saveDepth()).toBe(0);
      expect(recFront.nonFinite).toEqual([]);

      const backPlateTextsFrontSel = recFront.texts.filter(
        (t) => t.op === 'fillText' && t.screenY >= 380 && t.screenX >= 860,
      );
      expect(backPlateTextsFrontSel.some((t) => t.text.includes('虚弱'))).toBe(false);
      expect(backPlateTextsFrontSel.some((t) => t.text.includes('敌意'))).toBe(false);

      // 2. [Tab] targets back-row foe (weakness=0, effectiveHostility=15) -> shows BOTH 虚弱 0/5 AND 敌意 15!
      const vmBackSel = projectRunStateToViewModel(runWeak0, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(vmBackSel.battle?.binding?.targetInstanceId).toBe('foe_back');
      expect(vmBackSel.battle?.binding?.effectiveHostility).toBe(15);

      const recBack0 = createRecordingCanvas();
      scene.currentVm = vmBackSel;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.renderBattleStage(recBack0.ctx, vmBackSel.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recBack0.saveDepth()).toBe(0);
      expect(recBack0.nonFinite).toEqual([]);

      const backPlateTexts0 = recBack0.texts.filter(
        (t) => t.op === 'fillText' && t.screenY >= 380 && t.screenX >= 860,
      );
      const weakDraw0 = backPlateTexts0.find((t) => t.text === '虚弱 0/5');
      const hostDraw0 = backPlateTexts0.find((t) => t.text === '敌意 15');
      expect(weakDraw0, 'Targeted back-row mini-plate must display 虚弱 0/5').toBeDefined();
      expect(weakDraw0!.fillStyle).toBe(PALETTE.weaknessViolet);
      expect(hostDraw0, 'Targeted back-row mini-plate must display 敌意 15').toBeDefined();
      expect(hostDraw0!.fillStyle).toBe(PALETTE.foeOchre);

      // 3. Untargeted back-row foe with weakness=2 -> displays 虚弱 2/5 without 敌意
      const runWeak2 = buildDuoBattleRun({
        backWeakness: 2,
        backHostility: 7,
        floorHostility: 12,
        backStatuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      });
      const vmWeak2Front = projectRunStateToViewModel(runWeak2, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      const recWeak2Front = createRecordingCanvas();
      scene.currentVm = vmWeak2Front;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.renderBattleStage(
        recWeak2Front.ctx,
        vmWeak2Front.battle!,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
      );
      const backTextsWeak2Unselected = recWeak2Front.texts.filter(
        (t) => t.op === 'fillText' && t.screenY >= 380 && t.screenX >= 860,
      );
      expect(backTextsWeak2Unselected.some((t) => t.text === '虚弱 2/5')).toBe(true);
      expect(backTextsWeak2Unselected.some((t) => t.text === '弱2')).toBe(false);
      expect(backTextsWeak2Unselected.some((t) => t.text.includes('敌意'))).toBe(false);

      // 4. Targeted back-row foe with weakness=2 + status 蚀2 + effectiveHostility=19 -> shows 虚弱 2/5 & 敌意 19 (no redundant 弱2)
      const vmWeak2Back = projectRunStateToViewModel(runWeak2, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const recWeak2Back = createRecordingCanvas();
      scene.currentVm = vmWeak2Back;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.renderBattleStage(
        recWeak2Back.ctx,
        vmWeak2Back.battle!,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
      );
      const backTextsWeak2Selected = recWeak2Back.texts.filter(
        (t) => t.op === 'fillText' && t.screenY >= 380 && t.screenX >= 860,
      );
      expect(backTextsWeak2Selected.some((t) => t.text === '虚弱 2/5')).toBe(true);
      expect(backTextsWeak2Selected.some((t) => t.text === '敌意 19')).toBe(true);
      expect(backTextsWeak2Selected.some((t) => t.text === '弱2')).toBe(false);

      // 5. Mismatched binding.targetInstanceId never leaks another foe's hostility onto the back plate
      const mismatchedBattle: BattleView = {
        ...vmBackSel.battle!,
        binding: {
          ...vmBackSel.battle!.binding!,
          targetInstanceId: 'foe_front',
          effectiveHostility: 99,
        },
      };
      const recMismatch = createRecordingCanvas();
      scene.currentVm = { ...vmBackSel, battle: mismatchedBattle };
      scene.selectedTargetIndex = 1;
      scene.renderBattleStage(recMismatch.ctx, mismatchedBattle, VIEWPORT.width, VIEWPORT.height, false);
      const mismatchTexts = recMismatch.texts.filter(
        (t) => t.op === 'fillText' && t.screenY >= 380 && t.screenX >= 860,
      );
      expect(mismatchTexts.some((t) => t.text === '虚弱 0/5')).toBe(true);
      expect(mismatchTexts.some((t) => t.text.includes('敌意'))).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('preserves backward-compatible 7-arg signature, enforces zero per-frame allocations on fast-cache hit, invalidates on hostility change, and clamps within safe viewport edge for both back-row slots', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=5402' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      backFoeMiniLayoutCache: Map<string, unknown>;
      drawBackFoeMiniPlate(
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        pos: Point2D,
        intent: EnemyIntentView | null,
        isSelectedTarget: boolean,
        isFrontCleared?: boolean,
        backSnipe?: boolean | readonly string[],
        hostility?: number | null,
      ): void;
    };
    scene.create();

    try {
      const run = buildDuoBattleRun({ backWeakness: 1, backHostility: 5, floorHostility: 10 });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK, selectedTargetIndex: 1 });
      const backFoe = vm.battle!.foes[1]!;
      const backIntent =
        vm.battle!.enemyIntents?.find((it) => it.actorUid === backFoe.instanceId) ?? null;
      const snipeKeys = resolveBackRowSnipeKeys(vm.battle!.activeSkills);

      const rec = createRecordingCanvas();

      // 1. Legacy 7-arg call (omitting hostility) works cleanly and renders 虚弱 1/5 without 敌意
      scene.drawBackFoeMiniPlate(
        rec.ctx,
        backFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        backIntent,
        true,
        false,
        snipeKeys,
      );
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      const legacyTexts = rec.texts.filter((t) => t.op === 'fillText').map((t) => t.text);
      expect(legacyTexts).toContain('虚弱 1/5');
      expect(legacyTexts.some((t) => t.includes('敌意'))).toBe(false);

      // 2. 8-arg call with hostility=15 renders both 虚弱 1/5 and 敌意 15 on Slot 1 (rightmost slot) inside VIEWPORT.width - safePadding
      rec.reset();
      scene.drawBackFoeMiniPlate(
        rec.ctx,
        backFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        15,
      );
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      for (const pt of rec.pathPoints) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
      }
      expect(minX).toBeGreaterThanOrEqual(BATTLE_STAGE_SLOTS.foeFront.x + 80);
      expect(maxX).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      const slot1Texts = rec.texts.filter((t) => t.op === 'fillText').map((t) => t.text);
      expect(slot1Texts).toContain('虚弱 1/5');
      expect(slot1Texts).toContain('敌意 15');

      // 3. Steady-state Frame 2 hits backFoeMiniFastCache with ZERO backFoeMiniLayoutCache.get() calls!
      const layoutGetSpy = vi.spyOn(scene.backFoeMiniLayoutCache, 'get');
      const beforeCount = rec.texts.length;
      scene.drawBackFoeMiniPlate(
        rec.ctx,
        backFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        15,
      );
      expect(layoutGetSpy).not.toHaveBeenCalled();
      const frame2Texts = rec.texts
        .slice(beforeCount)
        .filter((t) => t.op === 'fillText')
        .map((t) => t.text);
      expect(frame2Texts).toEqual(slot1Texts);

      // 4. Changing hostility from 15 -> 28 invalidates fast cache and updates readout cleanly
      const beforeChanged = rec.texts.length;
      scene.drawBackFoeMiniPlate(
        rec.ctx,
        backFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        28,
      );
      const changedTexts = rec.texts
        .slice(beforeChanged)
        .filter((t) => t.op === 'fillText')
        .map((t) => t.text);
      expect(changedTexts).toContain('敌意 28');
      expect(changedTexts).not.toContain('敌意 15');

      // 5. Non-finite hostility (NaN) safely degrades to null without non-finite coords
      const beforeNan = rec.texts.length;
      scene.drawBackFoeMiniPlate(
        rec.ctx,
        backFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        Number.NaN,
      );
      expect(rec.nonFinite).toEqual([]);
      const nanTexts = rec.texts
        .slice(beforeNan)
        .filter((t) => t.op === 'fillText')
        .map((t) => t.text);
      expect(nanTexts).toContain('虚弱 1/5');
      expect(nanTexts.some((t) => t.includes('敌意'))).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Deliverable 3: [Observe / UI P2] Multi-Phase bossStage Round-1 Arrive Banner Clearance
// =============================================================================

describe('R54-C Deliverable 3 [Observe / UI P2]: Multi-phase bossStage Round-1 arrive banner dedicated compact transform & clearance', () => {
  it('exports cached frozen computeBossArriveBannerLayout with zero per-frame allocations and safe clamping on 1280x720, 1024x640, and degenerate viewports', () => {
    const computeBossLayout = (
      ExploreSceneModule as {
        computeBossArriveBannerLayout?: (
          w: number,
          h: number,
        ) => {
          readonly boxLeft: number;
          readonly boxWidth: number;
          readonly directorWidth: number;
          readonly scale: number;
          readonly centerX: number;
          readonly centerY: number;
          readonly translateX: number;
          readonly translateY: number;
        };
      }
    ).computeBossArriveBannerLayout;

    expect(typeof computeBossLayout).toBe('function');
    const a = computeBossLayout!(VIEWPORT.width, VIEWPORT.height);
    const b = computeBossLayout!(VIEWPORT.width, VIEWPORT.height);
    expect(a).toBe(b);
    expect(Object.isFrozen(a)).toBe(true);
    expect(a.centerX).toBeCloseTo(VIEWPORT.width * 0.5, 4);
    expect(14 * a.scale).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);

    const compact = computeBossLayout!(1024, 640);
    expect(Number.isFinite(compact.centerX)).toBe(true);
    expect(Number.isFinite(compact.centerY)).toBe(true);
    expect(Number.isFinite(compact.translateX)).toBe(true);
    expect(Number.isFinite(compact.translateY)).toBe(true);

    const bad = computeBossLayout!(Number.NaN, -50);
    expect(Number.isFinite(bad.centerX)).toBe(true);
    expect(Number.isFinite(bad.centerY)).toBe(true);
  });

  it('clears drawBossHudBar, drawBossEntranceWarning, allyFront (龛烬兽), allyBack, and foeBack across peak pop-in (0.89s) & settled (1.08s) while preserving centered r51 contract & untransformed wipe', () => {
    const computeBossLayout = (
      ExploreSceneModule as {
        computeBossArriveBannerLayout: (
          w: number,
          h: number,
        ) => {
          readonly boxLeft: number;
          readonly boxWidth: number;
          readonly directorWidth: number;
          readonly scale: number;
          readonly centerX: number;
          readonly centerY: number;
          readonly translateX: number;
          readonly translateY: number;
        };
      }
    ).computeBossArriveBannerLayout;

    activeEnv = installFakeEnv({ search: '?preview=battle' });
    const rec = createRecordingCanvas();
    phaserTexturesState.nextCtx = rec.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      redrawStage(): void;
      battleEntrance: BattleEntranceDirector;
      currentVm: UiViewModel;
    };
    scene.create();

    try {
      const baseSnap = scene.currentVm;
      scene.currentVm = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          bossStage: {
            archetypeId: 'f3_abyss',
            bossName: '渊蚀兽',
            bossTitle: '渊蚀守坛',
            clan: 'corrode',
            element: 'water',
            hp: 180,
            maxHp: 180,
            shield: 18,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '渊潮凝盾',
            phaseThresholdsBp: [5000],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 24,
            charge: null,
            intentSummary: null,
          },
        },
      };

      const bossHud1280 = resolveBossHudLayout(VIEWPORT.width);
      const bossHudRect: BoxRect = {
        x0: bossHud1280.x,
        y0: bossHud1280.y,
        x1: bossHud1280.x + bossHud1280.width,
        y1: bossHud1280.y + bossHud1280.totalHeightWithCharge,
      };
      const warningRect1280: BoxRect = {
        x0: VIEWPORT.safePadding,
        y0: 354,
        x1: VIEWPORT.width - VIEWPORT.safePadding,
        y1: 404,
      };
      const halfPortrait = SPRITE_SIZES.portrait * 0.5;
      const allyFrontRect: BoxRect = {
        x0: BATTLE_STAGE_SLOTS.allyFront.x - halfPortrait,
        y0: BATTLE_STAGE_SLOTS.allyFront.y - halfPortrait,
        x1: BATTLE_STAGE_SLOTS.allyFront.x + halfPortrait,
        y1: BATTLE_STAGE_SLOTS.allyFront.y + halfPortrait,
      };
      const allyBack0Rect: BoxRect = {
        x0: BATTLE_STAGE_SLOTS.allyBackSlots[0].x - 42,
        y0: BATTLE_STAGE_SLOTS.allyBackSlots[0].y - 42,
        x1: BATTLE_STAGE_SLOTS.allyBackSlots[0].x + 42,
        y1: BATTLE_STAGE_SLOTS.allyBackSlots[0].y + 42,
      };
      const allyBack1Rect: BoxRect = {
        x0: BATTLE_STAGE_SLOTS.allyBackSlots[1].x - 42,
        y0: BATTLE_STAGE_SLOTS.allyBackSlots[1].y - 42,
        x1: BATTLE_STAGE_SLOTS.allyBackSlots[1].x + 42,
        y1: BATTLE_STAGE_SLOTS.allyBackSlots[1].y + 42,
      };
      const foeBack0Rect: BoxRect = {
        x0: BATTLE_STAGE_SLOTS.foeBackSlots[0].x - 42,
        y0: BATTLE_STAGE_SLOTS.foeBackSlots[0].y - 42,
        x1: BATTLE_STAGE_SLOTS.foeBackSlots[0].x + 42,
        y1: BATTLE_STAGE_SLOTS.foeBackSlots[0].y + 42,
      };

      for (const advanceSec of [0.89, 1.08]) {
        scene.battleEntrance.start({
          isBoss: true,
          reducedMotion: false,
          enemyWorldPos: { x: 6, y: 5 },
          playerWorldPos: { x: 5, y: 5 },
          enemyName: '渊蚀兽',
          seed: 42,
        });
        scene.battleEntrance.update(advanceSec);
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');

        // 1. Live redrawStage() check
        rec.reset();
        scene.redrawStage();
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.shadowBlurs).toEqual([]);

        const titleDraw = rec.texts.find((t) => {
          if (t.op !== 'fillText' || t.text !== '镇守遭遇 · 第 1 回合') return false;
          const m = /(\d+)px/.exec(t.font);
          return m !== null && Number(m[1]) >= 22;
        });
        expect(titleDraw).toBeDefined();
        expect(titleDraw!.screenX).toBeCloseTo(VIEWPORT.width * 0.5, 0);
        expect(14 * titleDraw!.scaleY).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);

        const bannerCenterY = titleDraw!.screenY + 13 * titleDraw!.scaleY;
        const halfH = 42 * titleDraw!.scaleY;
        const bannerTop = bannerCenterY - halfH;
        const bannerBottom = bannerCenterY + halfH;

        // Lifted clearly above front sprite midline (y=312) and well above warning banner (y=354)
        expect(bannerTop).toBeGreaterThan(bossHudRect.y1 + 30);
        expect(bannerBottom).toBeLessThan(BATTLE_STAGE_SLOTS.foeFront.y);

        // 2. Measure EXACT drawn banner + ornament geometry via isolated layout transform
        const isoRec = createRecordingCanvas();
        const layout = computeBossLayout(VIEWPORT.width, VIEWPORT.height);
        isoRec.ctx.save();
        isoRec.ctx.translate(layout.translateX, layout.translateY);
        if (layout.scale !== 1) {
          isoRec.ctx.scale(layout.scale, layout.scale);
        }
        scene.battleEntrance.drawOverlay(isoRec.ctx, layout.directorWidth, VIEWPORT.height);
        isoRec.ctx.restore();
        expect(isoRec.saveDepth()).toBe(0);
        expect(isoRec.pathPoints.length).toBeGreaterThan(0);

        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        for (const pt of isoRec.pathPoints) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
        }
        const exactRect: BoxRect = { x0: minX, y0: bannerTop, x1: maxX, y1: bannerBottom };

        // Strictly zero overlap with boss HUD, warning strip, allyFront (龛烬兽), allyBack, & foeBack!
        expect(rectsOverlap(exactRect, bossHudRect)).toBe(false);
        expect(rectsOverlap(exactRect, warningRect1280)).toBe(false);
        expect(rectsOverlap(exactRect, allyFrontRect)).toBe(false);
        expect(rectsOverlap(exactRect, allyBack0Rect)).toBe(false);
        expect(rectsOverlap(exactRect, allyBack1Rect)).toBe(false);
        expect(rectsOverlap(exactRect, foeBack0Rect)).toBe(false);
        // Compact width (< 300px vs 644px untransformed)
        expect(maxX - minX).toBeLessThan(300);
      }

      // 3. 1024x640 compact viewport also clears both drawBossHudBar (y<=186) & drawBossEntranceWarning (y>=315)
      const layout1024 = computeBossLayout(1024, 640);
      const bossHud1024 = resolveBossHudLayout(1024);
      const peakHalfH1024 = 42 * 1.18 * layout1024.scale;
      expect(layout1024.centerY - peakHalfH1024).toBeGreaterThan(
        bossHud1024.y + bossHud1024.totalHeightWithCharge,
      );
      expect(layout1024.centerY + peakHalfH1024).toBeLessThan(315);

      // 4. Boss wipe midpoint (0.61s) stays full-viewport untransformed 1280x720
      scene.battleEntrance.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 6, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: '渊蚀兽',
        seed: 42,
      });
      scene.battleEntrance.update(0.61);
      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);
      expect(
        rec.fillRects.some(
          (r) =>
            r.x <= 0 &&
            r.y <= 0 &&
            r.w >= VIEWPORT.width &&
            r.h >= VIEWPORT.height &&
            r.globalAlpha === 1,
        ),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Static Redline Guard
// =============================================================================

describe('R54-C Static Redlines', () => {
  it('enforces zero Math.random, zero shadowBlur, zero pure black/white hex, and zero forbidden terms', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r54-scene-r36-altar-calm-and-backrow-clarity.test.ts'),
      'utf8',
    );

    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();
    expect(sceneSrc).not.toContain('Math.' + 'random');
    expect(sceneSrc).not.toContain('shadow' + 'Blur');
    expect(sceneSrc).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
  });
});
