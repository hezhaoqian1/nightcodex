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

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT, type FogState } from '../src/render/coords';
import { contrastRatio, PALETTE, type ElementId } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  canDispatchExploreLeadSwap,
  computeEncounterStatusPillY,
  computeRoamerScoutPillRect,
  formatExploreLeadSwapWhisper,
  resolveFrontTargetReticleLabel,
  resolveNearbyRoamerScout,
  type NearbyRoamerScoutInput,
} from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

const FORBIDDEN_TERMS_RE =
  /野兽|收服|驯兽|捕兽|精灵|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师/;

// =============================================================================
// Recording Canvas2D & Headless DOM Harness
// =============================================================================

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fontSize: number;
  readonly fillStyle: string;
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly saveDepth: () => number;
  readonly gradientCalls: () => number;
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(font);
  return m?.[1] ? Number(m[1]) : 0;
}

function createCanvasRecorder(): CanvasRecorder {
  const texts: RecordedText[] = [];
  let depth = 0;
  let gradCalls = 0;
  let currentFont = '600 12px monospace';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlpha = 1;
  let tx = 0;
  let ty = 0;
  const stack: Array<{ font: string; fill: string; stroke: string; alpha: number; tx: number; ty: number }> = [];

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let lastFilledRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null = null;

  const trackPoint = (px: number, py: number): void => {
    const gx = tx + px;
    const gy = ty + py;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
  };

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(v: string) {
      currentFill = String(v);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = String(v);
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
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      stack.push({ font: currentFont, fill: currentFill, stroke: currentStroke, alpha: currentAlpha, tx, ty });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        currentFont = prev.font;
        currentFill = prev.fill;
        currentStroke = prev.stroke;
        currentAlpha = prev.alpha;
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    setTransform() {
      tx = 0;
      ty = 0;
    },
    translate(dx: number, dy: number) {
      tx += dx;
      ty += dy;
    },
    scale() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {
      pathMinX = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      trackPoint(x, y);
    },
    lineTo(x: number, y: number) {
      trackPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      trackPoint(cpx, cpy);
      trackPoint(x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      trackPoint(cp1x, cp1y);
      trackPoint(cp2x, cp2y);
      trackPoint(x, y);
    },
    arc(x: number, y: number, r: number) {
      trackPoint(x - r, y - r);
      trackPoint(x + r, y + r);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      trackPoint(x - rx, y - ry);
      trackPoint(x + rx, y + ry);
    },
    rect(x: number, y: number, w: number, h: number) {
      trackPoint(x, y);
      trackPoint(x + w, y + h);
    },
    clip() {},
    fill() {
      if (
        Number.isFinite(pathMinX) &&
        Number.isFinite(pathMaxX) &&
        Number.isFinite(pathMinY) &&
        Number.isFinite(pathMaxY)
      ) {
        lastFilledRect = {
          x: pathMinX,
          y: pathMinY,
          w: pathMaxX - pathMinX,
          h: pathMaxY - pathMinY,
        };
      }
    },
    stroke() {},
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      texts.push({
        text,
        x: tx + x,
        y: ty + y,
        font: currentFont,
        fontSize: parseFontPx(currentFont),
        fillStyle: currentFill,
        rect: lastFilledRect,
      });
    },
    measureText(text: string) {
      const px = parseFontPx(currentFont) || 12;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * px };
    },
    createLinearGradient() {
      gradCalls += 1;
      return { addColorStop() {} };
    },
    createRadialGradient() {
      gradCalls += 1;
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    saveDepth: () => depth,
    gradientCalls: () => gradCalls,
  };
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.className = [...this.classes].join(' ');
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.className = [...this.classes].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.className = [...this.classes].join(' ');
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  querySelector(selector: string): FakeEl | null {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      const stack = [...this.children];
      while (stack.length > 0) {
        const node = stack.shift()!;
        if (node.className.split(/\s+/).includes(cls)) {
          return node;
        }
        stack.push(...node.children);
      }
    }
    return null;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      const stack = [...this.children];
      while (stack.length > 0) {
        const node = stack.shift()!;
        if (node.className.split(/\s+/).includes(cls)) {
          out.push(node);
        }
        stack.push(...node.children);
      }
    }
    return out;
  }
  focus(): void {}
  blur(): void {}
  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  click(): void {
    if (this.disabled) return;
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ target: this, preventDefault() {} });
    }
  }
  getContext(): CanvasRenderingContext2D {
    return createCanvasRecorder().ctx;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }
}

function makeFogGrid(
  width: number,
  height: number,
  visibleCoords: ReadonlyArray<readonly [number, number]>,
  exploredCoords: ReadonlyArray<readonly [number, number]> = [],
): FogState[] {
  const grid: FogState[] = new Array(width * height).fill('hidden');
  for (const [x, y] of exploredCoords) {
    grid[y * width + x] = 'explored';
  }
  for (const [x, y] of visibleCoords) {
    grid[y * width + x] = 'visible';
  }
  return grid;
}

function makeBaseScoutInput(
  overrides: Partial<NearbyRoamerScoutInput> = {},
): NearbyRoamerScoutInput {
  const width = 16;
  const height = 16;
  return {
    phase: 'explore',
    modalOpen: false,
    playerPos: { x: 8, y: 8 },
    width,
    height,
    fog: makeFogGrid(width, height, [[10, 8]]),
    encounters: [
      {
        id: 'enc_1',
        speciesId: 'echo_knell', // metal
        pos: { x: 10, y: 8 },
        tier: 'common',
        aiState: 'idle',
        resolved: false,
      },
    ],
    party: {
      activeIndex: 0,
      members: [
        { speciesId: 'echo_eave', element: 'metal', hp: 60 },
        { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
        { speciesId: 'ember_candle', element: 'fire', hp: 55 },
      ],
    },
    codex: { discoveredSpeciesIds: [] },
    content: CONTENT_PACK,
    ...overrides,
  };
}

function rectsOverlap(
  a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function enterFirstBattle(
  seed = 20261128,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly [Direction, number, number][] = [
    ['up', 0, -1],
    ['right', 1, 0],
    ['down', 0, 1],
    ['left', -1, 0],
  ];
  for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
    const start = state.dungeon.playerPos;
    const goal = enc.pos;
    const q: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: start.x, y: start.y, firstDir: null },
    ];
    const seen = new Set<string>([`${start.x},${start.y}`]);
    let moveDir: Direction = 'right';
    while (q.length > 0) {
      const cur = q.shift()!;
      if (cur.x === goal.x && cur.y === goal.y && cur.firstDir !== null) {
        moveDir = cur.firstDir;
        break;
      }
      for (const [dir, dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (seen.has(key) || tiles[ny * width + nx] === 'wall') continue;
        seen.add(key);
        q.push({ x: nx, y: ny, firstDir: cur.firstDir ?? dir });
      }
    }
    state = step(state, { type: 'move', dir: moveDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

// =============================================================================
// 1. Dual-Reticle Disambiguation
// =============================================================================

describe('Track F #1 — Dual-Reticle Disambiguation', () => {
  it('returns `◎ 结契 / 主选` when hasAutoBackSnipe is true and `◎ 攻击目标` when false', () => {
    expect(resolveFrontTargetReticleLabel(true)).toBe('◎ 结契 / 主选');
    expect(resolveFrontTargetReticleLabel(false)).toBe('◎ 攻击目标');
  });

  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
  ] as const;

  function installFakeEnv(onCreateElement?: (tag: string) => void): void {
    for (const key of globalKeys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const body = new FakeEl('body');
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body,
      createElement: (tag: string) => {
        onCreateElement?.(tag);
        return new FakeEl(tag);
      },
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?seed=19' },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', FakeEl);
    setGlobal('HTMLButtonElement', FakeEl);
    setGlobal('HTMLCanvasElement', FakeEl);
    setGlobal('Element', FakeEl);
    setGlobal('Node', FakeEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    setGlobal('localStorage', storage);
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  it('renders `◎ 结契 / 主选` on front enemy when echo_eave auto-snipes back row, and restores `◎ 攻击目标` after manual target lock or front-row lead', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const echoBattle = enterFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
      const templateEnemy = echoBattle.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...echoBattle,
        battle: {
          ...echoBattle.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_knell', row: 'back', hp: 58, maxHp: 58 },
          ],
        },
      };
      const echoVm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });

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

      // Case A: default auto-back-snipe active (`echo_eave` [J] rowTarget='back', !hasManualTargetSelection)
      access.currentVm = echoVm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const recAuto = createCanvasRecorder();
      access.renderBattleStage(recAuto.ctx, echoVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recAuto.saveDepth()).toBe(0);
      expect(recAuto.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(true);
      expect(recAuto.texts.some((t) => t.text === '[J] 越排满伤')).toBe(true);
      expect(recAuto.texts.some((t) => t.text === '◎ 攻击目标')).toBe(false);

      // Case B: player manually selects front target -> back snipe off -> reverts to `◎ 攻击目标`
      access.hasManualTargetSelection = true;
      const recManual = createCanvasRecorder();
      access.renderBattleStage(recManual.ctx, echoVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recManual.saveDepth()).toBe(0);
      expect(recManual.texts.some((t) => t.text === '◎ 攻击目标')).toBe(true);
      expect(recManual.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(false);
      expect(recManual.texts.some((t) => t.text === '[J] 越排满伤')).toBe(false);

      // Case C: front-row `[J]` creature (`corrode_moss`) -> no auto-back-snipe -> `◎ 攻击目标`
      const mossBattle = enterFirstBattle(20261128, [{ speciesId: 'corrode_moss' }]);
      const mossDuo: RunState = {
        ...mossBattle,
        battle: {
          ...mossBattle.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_knell', row: 'back', hp: 58, maxHp: 58 },
          ],
        },
      };
      const mossVm = projectRunStateToViewModel(mossDuo, { content: CONTENT_PACK });
      access.currentVm = mossVm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const recMoss = createCanvasRecorder();
      access.renderBattleStage(recMoss.ctx, mossVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recMoss.texts.some((t) => t.text === '◎ 攻击目标')).toBe(true);
      expect(recMoss.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Pure Explore Roamer Threat Scout Helper
// =============================================================================

describe('Track F #2 — resolveNearbyRoamerScout pure helper', () => {
  it('enforces exact Manhattan distance <= 6 cutoff (dist 6 included, dist 7 excluded)', () => {
    const at6 = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        playerPos: { x: 4, y: 4 },
        fog: makeFogGrid(16, 16, [[7, 7]]),
        encounters: [
          { id: 'e6', speciesId: 'echo_knell', pos: { x: 7, y: 7 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
      }),
    );
    expect(at6).not.toBeNull();
    expect(at6!.distance).toBe(6);

    const at7 = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        playerPos: { x: 4, y: 4 },
        fog: makeFogGrid(16, 16, [[8, 7]]),
        encounters: [
          { id: 'e7', speciesId: 'echo_knell', pos: { x: 8, y: 7 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
      }),
    );
    expect(at7).toBeNull();
  });

  it('strictly excludes hidden, explored-not-visible, out-of-bounds, and resolved roamers', () => {
    const fog = makeFogGrid(16, 16, [[11, 8]], [[9, 8]]); // (9,8) explored only; (10,8) hidden; (11,8) visible
    const res = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        playerPos: { x: 8, y: 8 },
        fog,
        encounters: [
          { id: 'e_hidden', speciesId: 'ember_candle', pos: { x: 10, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
          { id: 'e_explored', speciesId: 'ember_candle', pos: { x: 9, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
          { id: 'e_resolved', speciesId: 'ember_candle', pos: { x: 11, y: 8 }, tier: 'common', aiState: 'chasing', resolved: true },
          { id: 'e_oob', speciesId: 'ember_candle', pos: { x: -1, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
          { id: 'e_visible', speciesId: 'echo_knell', pos: { x: 11, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
      }),
    );
    expect(res).not.toBeNull();
    expect(res!.encounterId).toBe('e_visible');

    // Boolean `visible` grid parity
    const visBool = new Array<boolean>(16 * 16).fill(false);
    visBool[8 * 16 + 10] = true;
    const withBool = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog: undefined,
        visible: visBool,
        encounters: [
          { id: 'e_vis_bool', speciesId: 'echo_knell', pos: { x: 10, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
      }),
    );
    expect(withBool?.encounterId).toBe('e_vis_bool');

    // Fail-closed when no visibility grid or callback is provided
    const noVis = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog: undefined,
        visible: undefined,
        isTileVisible: undefined,
      }),
    );
    expect(noVis).toBeNull();
  });

  it('prioritizes chasing roamers, then smallest distance, then deterministic index', () => {
    const fog = makeFogGrid(16, 16, [
      [10, 8], // dist 2
      [6, 8], // dist 2
      [11, 8], // dist 3
      [5, 8], // dist 3
    ]);

    // Chasing beats idle on equal distance (and within <= 6 range)
    const chasingWinsTie = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog,
        encounters: [
          { id: 'idle_close', speciesId: 'corrode_moss', pos: { x: 10, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
          { id: 'chase_tie', speciesId: 'echo_knell', pos: { x: 6, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
        ],
      }),
    );
    expect(chasingWinsTie?.encounterId).toBe('chase_tie');

    // Among chasing roamers, smallest distance wins
    const nearestChasing = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog,
        encounters: [
          { id: 'chase_far', speciesId: 'corrode_moss', pos: { x: 11, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
          { id: 'chase_near', speciesId: 'echo_knell', pos: { x: 6, y: 8 }, tier: 'common', aiState: 'chasing', resolved: false },
        ],
      }),
    );
    expect(nearestChasing?.encounterId).toBe('chase_near');

    // Exact tie (same chasing state + same distance) keeps deterministic earlier index
    const detTie = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog,
        encounters: [
          { id: 'first_idx', speciesId: 'corrode_moss', pos: { x: 10, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
          { id: 'second_idx', speciesId: 'echo_knell', pos: { x: 6, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
      }),
    );
    expect(detTie?.encounterId).toBe('first_idx');
  });

  it('enforces anti-spoiler rule: masks undiscovered species as `未知异兽` and reveals discovered names', () => {
    // Undiscovered -> `未知异兽` (NEVER leaks `钟鸣兽`!)
    const hiddenName = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_eave'] },
      }),
    );
    expect(hiddenName).not.toBeNull();
    expect(hiddenName!.discovered).toBe(false);
    expect(hiddenName!.displayName).toBe('未知异兽');
    expect(hiddenName!.label).toContain('未知异兽');
    expect(hiddenName!.label).not.toContain('钟鸣兽');

    // Discovered via array `discoveredSpeciesIds` -> reveals `钟鸣兽`
    const knownArray = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
      }),
    );
    expect(knownArray!.discovered).toBe(true);
    expect(knownArray!.displayName).toBe('钟鸣兽');
    expect(knownArray!.label).toContain('钟鸣兽');

    // Discovered via Set `discoveredSpeciesIds` -> reveals `钟鸣兽`
    const knownSet = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: new Set(['echo_knell']) },
      }),
    );
    expect(knownSet!.discovered).toBe(true);
    expect(knownSet!.displayName).toBe('钟鸣兽');

    // Discovered via RunState CodexSnapshot `entries` (seenCount > 0 or pactedCount > 0)
    const knownEntries = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: {
          entries: {
            echo_knell: { speciesId: 'echo_knell', seenCount: 1, pactedCount: 0, discoveredAffixes: [] },
          },
        },
      }),
    );
    expect(knownEntries!.discovered).toBe(true);
    expect(knownEntries!.displayName).toBe('钟鸣兽');

    // Prototype keys never falsely count as discovered
    const protoSafe = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        encounters: [
          { id: 'proto', speciesId: 'toString', element: 'metal', pos: { x: 10, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
        ],
        codex: { entries: {} },
      }),
    );
    expect(protoSafe!.discovered).toBe(false);
    expect(protoSafe!.displayName).toBe('未知异兽');
  });

  it('computes WuXing advantage, disadvantage (with/without bench counter), neutral (with/without bench counter), Boss tag, and fainted bench exclusion', () => {
    // Full 5-element advantage cycle: wood>earth>water>fire>metal>wood
    const advantagePairs: ReadonlyArray<readonly [ElementId, ElementId, string]> = [
      ['wood', 'earth', '土行'],
      ['earth', 'water', '水行'],
      ['water', 'fire', '火行'],
      ['fire', 'metal', '金行'],
      ['metal', 'wood', '木行'],
    ];
    for (const [leadEl, foeEl, expectedFoeLabel] of advantagePairs) {
      const adv = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          encounters: [
            { id: `e_${foeEl}`, speciesId: `sp_${foeEl}`, element: foeEl, pos: { x: 10, y: 8 }, tier: 'common', aiState: 'idle', resolved: false },
          ],
          party: {
            activeIndex: 0,
            members: [{ element: leadEl, hp: 50 }],
          },
          content: undefined,
        }),
      );
      expect(adv!.elementLabel).toBe(expectedFoeLabel);
      expect(adv!.matchup).toBe('advantage');
      expect(adv!.tone).toBe('advantage');
      expect(adv!.matchupTag).toBe('领队克敌 ▲');
    }

    // Disadvantage WITH living bench counter at [3]: wood lead vs metal foe, fire bench at slot 3
    const dangerWithCounter = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 1, // wood (`corrode_moss`)
          members: [
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
            { speciesId: 'ember_candle', element: 'fire', hp: 55 },
          ],
        },
      }),
    );
    expect(dangerWithCounter!.matchup).toBe('disadvantage');
    expect(dangerWithCounter!.tone).toBe('danger');
    expect(dangerWithCounter!.counterSlotNumber).toBe(3);
    expect(dangerWithCounter!.matchupTag).toBe('遭克 · 按[3]换克制');

    // Disadvantage WITH fainted bench counter excluded -> falls back to `领队遭克 ▼`
    const dangerFaintedCounter = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 1, // wood
          members: [
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
            { speciesId: 'ember_candle', element: 'fire', hp: 0 }, // FAINTED counter!
          ],
        },
      }),
    );
    expect(dangerFaintedCounter!.tone).toBe('danger');
    expect(dangerFaintedCounter!.counterSlotNumber).toBeNull();
    expect(dangerFaintedCounter!.matchupTag).toBe('领队遭克 ▼');

    // Fainted bench slot [2] skipped -> selects living counter at slot [3]
    const skipFaintedBench = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0, // metal (neutral vs metal)
          members: [
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'ember_candle', element: 'fire', hp: 0 }, // fainted counter
            { speciesId: 'ember_wick', element: 'fire', hp: 40 }, // living counter at [3]
          ],
        },
      }),
    );
    expect(skipFaintedBench!.tone).toBe('neutral');
    expect(skipFaintedBench!.counterSlotNumber).toBe(3);
    expect(skipFaintedBench!.matchupTag).toBe('可按[3]切克制首发');

    // Neutral WITHOUT any living bench counter -> `五行平势`
    const pureNeutral = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: [
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'seal_stele', element: 'earth', hp: 60 },
          ],
        },
      }),
    );
    expect(pureNeutral!.tone).toBe('neutral');
    expect(pureNeutral!.counterSlotNumber).toBeNull();
    expect(pureNeutral!.matchupTag).toBe('五行平势');

    // Boss tier (`tier === 'boss'`) includes `镇守` tag
    const bossScout = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        encounters: [
          {
            id: 'boss_1',
            speciesId: 'seal_stele', // earth
            pos: { x: 10, y: 8 },
            tier: 'boss',
            aiState: 'idle',
            resolved: false,
          },
        ],
        codex: { discoveredSpeciesIds: ['seal_stele'] },
      }),
    );
    expect(bossScout!.isBoss).toBe(true);
    expect(bossScout!.label).toBe('镇守 · 碑印兽 · 土行 · 可按[2]切克制首发');
  });

  it('returns null outside explore phase, when modalOpen is true, or when party has no living allies', () => {
    for (const phase of ['battle', 'reward', 'gameover', 'victory', 'base_camp'] as const) {
      expect(resolveNearbyRoamerScout(makeBaseScoutInput({ phase }))).toBeNull();
    }
    expect(resolveNearbyRoamerScout(makeBaseScoutInput({ modalOpen: true }))).toBeNull();
    expect(
      resolveNearbyRoamerScout(
        makeBaseScoutInput({
          party: {
            activeIndex: 0,
            members: [
              { element: 'metal', hp: 0 },
              { element: 'fire', hp: 0 },
            ],
          },
        }),
      ),
    ).toBeNull();
  });
});

// =============================================================================
// 3. Scout Pill Geometry, WCAG AA Contrast & Zero-Allocation Canvas Rendering
// =============================================================================

describe('Track F #3 — Scout pill viewport clamping, WCAG AA contrast & zero allocations', () => {
  it('clamps scout pill safely clear of top bar, whisper bar, top banner, minimap, bottom party strip, bottom prompt, and flipped status pill', () => {
    const topBarRect = { x: 0, y: 0, width: VIEWPORT.width, height: 48 };
    const whisperRect = { x: 16, y: 58, width: 410, height: 32 };
    const topBannerRect = { x: 330, y: 58, width: 620, height: 60 };
    const minimapRect = { x: VIEWPORT.width - 212, y: 58, width: 200, height: 255 };
    const bottomPartyRect = { x: 0, y: VIEWPORT.height - 156, width: VIEWPORT.width, height: 156 };
    const bottomPromptRect = { x: VIEWPORT.width * 0.5 - 210, y: 471, width: 420, height: 30 };

    // Top-left roamer near whisper bar & top bar
    const topLeft = computeRoamerScoutPillRect({
      roamerPos: { x: 3, y: 2 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 120,
      roamerCenterY: 60,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 250,
    });
    expect(rectsOverlap(topLeft, topBarRect)).toBe(false);
    expect(rectsOverlap(topLeft, whisperRect)).toBe(false);

    // Top-center roamer while onboarding coach / relic toast is open
    const topCenterBanner = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 3 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 90,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 260,
      hasTopBanner: true,
    });
    expect(rectsOverlap(topCenterBanner, topBannerRect)).toBe(false);

    // Top-right roamer near minimap column (clears both 1280×720 AND 1024×640 projected minimap!)
    const topRight = computeRoamerScoutPillRect({
      roamerPos: { x: 13, y: 5 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 1180,
      roamerCenterY: 180,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 250,
    });
    expect(rectsOverlap(topRight, minimapRect)).toBe(false);
    expect(topRight.x + topRight.width).toBeLessThanOrEqual(VIEWPORT.width - 236);

    // [P2-3] 1024×640 projected `.nc-minimap-panel` clearance (with floor telemetry ribbon):
    // projected minimap occupies x in [1052.5, 1280], y in [65.25, 318.75] in 1280×720 stage coords
    const compactMinimapProjected = { x: 1052.5, y: 65.25, width: 227.5, height: 253.5 };
    for (const cy of [150, 220, 290, 340, 360, 380]) {
      const compactRight = computeRoamerScoutPillRect({
        roamerPos: { x: 14, y: 6 },
        playerPos: { x: 8, y: 8 },
        roamerCenterX: 1190,
        roamerCenterY: cy,
        tileSize: 52,
        hasStatusPill: false,
        pillWidth: 250,
      });
      expect(
        rectsOverlap(compactRight, compactMinimapProjected),
        `cy=${cy} pill (${compactRight.x},${compactRight.y},${compactRight.width}x${compactRight.height}) must clear 1024×640 projected minimap`,
      ).toBe(false);
    }

    // [P2-2] Opaque 145px-tall `.nc-relic-toast` clearance (`y = 60..205`, centered `x = 414..866`)
    const relicToastRect = { x: VIEWPORT.width * 0.5 - 226, y: 60, width: 452, height: 145 };
    // Case A: roamer without status pill directly under toast -> flips cleanly below roamer (`>= 210`)
    const underToastFlip = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 4 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 180,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 260,
      hasRelicToast: true,
    });
    expect(rectsOverlap(underToastFlip, relicToastRect)).toBe(false);
    expect(underToastFlip.y).toBeGreaterThanOrEqual(210);

    // Case B: chasing/boss roamer (hasStatusPill=true) near top under toast -> clamps cleanly below toast at y >= 210
    const underToastClamped = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 3 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 130,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 260,
      hasRelicToast: true,
    });
    expect(rectsOverlap(underToastClamped, relicToastRect)).toBe(false);
    expect(underToastClamped.y).toBeGreaterThanOrEqual(210);

    // Case C: top-right roamer clamped left into toast band while relic toast open -> clears BOTH minimap & toast
    const rightAndToast = computeRoamerScoutPillRect({
      roamerPos: { x: 12, y: 4 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 980,
      roamerCenterY: 180,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 260,
      hasRelicToast: true,
    });
    expect(rectsOverlap(rightAndToast, relicToastRect)).toBe(false);
    expect(rectsOverlap(rightAndToast, compactMinimapProjected)).toBe(false);

    // Case D: far-left roamer outside toast horizontal band is NOT pushed down unnecessarily
    const farLeftWithToast = computeRoamerScoutPillRect({
      roamerPos: { x: 3, y: 5 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 120,
      roamerCenterY: 180,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 240,
      hasRelicToast: true,
    });
    expect(rectsOverlap(farLeftWithToast, relicToastRect)).toBe(false);
    expect(farLeftWithToast.y).toBeLessThan(200);

    // Bottom roamer near party strip
    const bottomNear = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 13 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 640,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 250,
    });
    expect(rectsOverlap(bottomNear, bottomPartyRect)).toBe(false);

    // Bottom-center roamer while player stands on stairs/sanctuary showing prompt pill
    const withBottomPrompt = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 11 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 530,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 250,
      hasBottomPromptPill: true,
    });
    expect(rectsOverlap(withBottomPrompt, bottomPromptRect)).toBe(false);

    // Player standing directly south of chasing roamer -> status pill flips above roamer, scout pill stacks cleanly above status pill
    const roamerPos = { x: 8, y: 7 };
    const playerPos = { x: 8, y: 8 };
    const tileSize = 52;
    const encCy = 308;
    const statusPillTop = computeEncounterStatusPillY(roamerPos, playerPos, encCy, tileSize, 20);
    const scoutRect = computeRoamerScoutPillRect({
      roamerPos,
      playerPos,
      roamerCenterX: 640,
      roamerCenterY: encCy,
      tileSize,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
    });
    expect(scoutRect.y + scoutRect.height).toBeLessThanOrEqual(statusPillTop - 2);
  });

  it('meets WCAG AA contrast (>= 4.5:1 text, >= 3.0:1 border) for every scout pill tone against bgAbyss', () => {
    const bg = PALETTE.bgAbyss;
    const borders = [
      PALETTE.allyTeal,
      PALETTE.dangerCoral,
      PALETTE.amberPrimary,
      PALETTE.borderStrong,
    ] as const;
    const texts = [
      PALETTE.jadeBright,
      PALETTE.dangerCoral,
      PALETTE.amberBright,
      PALETTE.textPrimary,
    ] as const;

    for (const border of borders) {
      expect(contrastRatio(border, bg)).toBeGreaterThanOrEqual(3.0);
    }
    for (const text of texts) {
      expect(contrastRatio(text, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// =============================================================================
// 4. Explore Lead Swap Whisper, Modal Guards & Live Canvas Integration
// =============================================================================

describe('Track F #4 — Explore zero-turn lead swap whisper, modal guards & canvas integration', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
  ] as const;

  let createElementCount = 0;

  function installFakeEnv(): void {
    createElementCount = 0;
    for (const key of globalKeys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const body = new FakeEl('body');
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body,
      createElement: (tag: string) => {
        createElementCount += 1;
        return new FakeEl(tag);
      },
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?seed=20261128' },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', FakeEl);
    setGlobal('HTMLButtonElement', FakeEl);
    setGlobal('HTMLCanvasElement', FakeEl);
    setGlobal('Element', FakeEl);
    setGlobal('Node', FakeEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    setGlobal('localStorage', storage);
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  it('formats crisp explore lead-swap whispers and validates canDispatchExploreLeadSwap modal guards', () => {
    expect(formatExploreLeadSwapWhisper('烛烬兽', 'fire')).toBe(
      '已换「烛烬兽」（火行）领队 · 下战首发免耗回合',
    );
    expect(formatExploreLeadSwapWhisper('苔蚀兽', 'wood', 4)).toBe(
      '#4 已换「苔蚀兽」（木行）领队 · 下战首发免耗回合',
    );

    const openBase = {
      isPreview: false,
      phase: 'explore' as const,
      codexOpen: false,
      shrineOfferOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      hasPendingShrineOffer: false,
      hasPendingSanctuary: false,
      battleEntranceActive: false,
    };
    expect(canDispatchExploreLeadSwap(openBase)).toBe(true);
    expect(canDispatchExploreLeadSwap({ ...openBase, isPreview: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, phase: 'battle' })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, codexOpen: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, shrineOfferOpen: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, sanctuaryOpen: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, pactReplaceOpen: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, settlementOpen: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, hasPendingShrineOffer: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, hasPendingSanctuary: true })).toBe(false);
    expect(canDispatchExploreLeadSwap({ ...openBase, battleEntranceActive: true })).toBe(false);

    // [P2-1] Slot-aware pre-dispatch guards: reject already-active, fainted, and out-of-range slots
    const members = [{ hp: 50 }, { hp: 0 }, { hp: 42 }] as const;
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: 2, activeIndex: 0, members }),
    ).toBe(true);
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: 0, activeIndex: 0, members }),
    ).toBe(false); // already active
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: 1, activeIndex: 0, members }),
    ).toBe(false); // fainted
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: 3, activeIndex: 0, members }),
    ).toBe(false); // out-of-range
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: -1, activeIndex: 0, members }),
    ).toBe(false); // negative
    expect(
      canDispatchExploreLeadSwap({ ...openBase, targetIndex: 1.5, activeIndex: 0, members }),
    ).toBe(false); // non-integer
  });

  it('switches lead via [1]/[2]/[3] and Numpad keys in explore with 0 steps consumed, emits whisper, and updates canvas scout pill with zero per-frame allocations', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        runState: RunState;
        currentVm: UiViewModel;
        onKeyDown: (ev: KeyboardEvent) => void;
        refreshViewModel: () => void;
        renderExploreStage: (ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number) => void;
      };

      // Place a visible undiscovered metal roamer (`echo_knell`) 2 tiles east of the player
      const baseDungeon = access.runState.dungeon;
      const px = baseDungeon.playerPos.x;
      const py = baseDungeon.playerPos.y;
      const roamerPos = {
        x: Math.min(baseDungeon.width - 2, px + 2),
        y: py,
      };
      const visible = [...baseDungeon.visible];
      visible[roamerPos.y * baseDungeon.width + roamerPos.x] = true;
      access.runState = {
        ...access.runState,
        dungeon: {
          ...baseDungeon,
          visible,
          encounters: [
            {
              id: 'test_metal_roamer',
              speciesId: 'echo_knell',
              pos: roamerPos,
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 4,
              resolved: false,
            },
          ],
        },
      };
      access.refreshViewModel();

      // Frame 1: active lead is [1] echo_eave (metal) -> neutral vs metal, bench [3] ember_candle (fire) counters!
      // Verify ZERO document.createElement allocations during renderExploreStage, and ZERO gradient
      // allocations inside drawRoamerScoutPill itself (steady-state render allocates 0 canvases/gradients)!
      const beforeCreates = createElementCount;
      const recBefore = createCanvasRecorder();
      access.renderExploreStage(recBefore.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(createElementCount - beforeCreates).toBe(0);
      expect(recBefore.saveDepth()).toBe(0);
      const pillBefore = recBefore.texts.find((t) => t.text.includes('未知异兽 · 金行 · 可按[3]切克制首发'));
      expect(pillBefore).toBeDefined();
      expect(pillBefore!.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);

      // Direct zero-allocation check on drawRoamerScoutPill (0 createElement, 0 gradients)
      const pillAccess = scene as unknown as {
        drawRoamerScoutPill: (
          ctx: CanvasRenderingContext2D,
          scout: ReturnType<typeof resolveNearbyRoamerScout>,
          playerPos: { readonly x: number; readonly y: number },
          rcx: number,
          rcy: number,
          tileSize: number,
          vw: number,
          vh: number,
          hasTopBanner: boolean,
          hasBottomPromptPill: boolean,
        ) => void;
      };
      const directScout = resolveNearbyRoamerScout({
        phase: access.runState.phase,
        modalOpen: false,
        playerPos: access.runState.dungeon.playerPos,
        encounters: access.runState.dungeon.encounters,
        width: access.runState.dungeon.width,
        height: access.runState.dungeon.height,
        visible: access.runState.dungeon.visible,
        party: access.runState.party,
        codex: access.runState.codex,
        content: CONTENT_PACK,
      });
      expect(directScout).not.toBeNull();
      const createsBeforePill = createElementCount;
      const recPillOnly = createCanvasRecorder();
      pillAccess.drawRoamerScoutPill(
        recPillOnly.ctx,
        directScout,
        access.runState.dungeon.playerPos,
        740,
        360,
        52,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        false,
      );
      expect(createElementCount - createsBeforePill).toBe(0);
      expect(recPillOnly.gradientCalls()).toBe(0);
      expect(recPillOnly.saveDepth()).toBe(0);

      // Press [3] (`Digit3`) during explore -> zero steps taken, lead becomes [3] 烛烬兽 (fire), crisp whisper!
      const stepsBefore = access.runState.stats.stepsTaken;
      access.onKeyDown({
        code: 'Digit3',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);

      expect(access.runState.party.activeIndex).toBe(2);
      expect(access.runState.stats.stepsTaken).toBe(stepsBefore);
      expect(access.currentVm.latestEventLine).toContain('已换「烛烬兽」（火行）领队 · 下战首发免耗回合');

      // Frame 2: scout pill immediately flips to `领队克敌 ▲`!
      const recAfter = createCanvasRecorder();
      access.renderExploreStage(recAfter.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(recAfter.saveDepth()).toBe(0);
      expect(recAfter.texts.some((t) => t.text === '未知异兽 · 金行 · 领队克敌 ▲')).toBe(true);

      // Press Numpad2 -> swaps to [2] 苔蚀兽 (wood) -> roamer (metal) counters wood, bench [3] counters!
      access.onKeyDown({
        code: 'Numpad2',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);
      expect(access.runState.party.activeIndex).toBe(1);
      expect(access.currentVm.latestEventLine).toContain('已换「苔蚀兽」（木行）领队 · 下战首发免耗回合');

      const recWood = createCanvasRecorder();
      access.renderExploreStage(recWood.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(recWood.texts.some((t) => t.text === '未知异兽 · 金行 · 遭克 · 按[3]换克制')).toBe(true);

      // Party card click on slot 0 (`[1] 檐鸣兽`) swaps cleanly and updates whisper
      const partyButtons = uiContainer.querySelectorAll('.nc-party-slot');
      expect(partyButtons.length).toBeGreaterThanOrEqual(3);
      partyButtons[0]!.click();
      expect(access.runState.party.activeIndex).toBe(0);
      const validWhisper = access.currentVm.latestEventLine;
      expect(validWhisper).toContain('已换「檐鸣兽」（金行）领队 · 下战首发免耗回合');

      // [P2-1] Tapping already-active slot [1] (via key OR party card click) MUST NOT call dispatch(),
      // MUST NOT cancel battleOutroView, MUST NOT increment tick, and MUST preserve prior explore whisper!
      const outroAccess = scene as unknown as {
        battleOutroView: BattleView | null;
        battleOutroRemainingSec: number;
      };
      const fakeOutro = { turn: 1 } as unknown as BattleView;
      outroAccess.battleOutroView = fakeOutro;
      outroAccess.battleOutroRemainingSec = 0.65;
      const tickBeforeInvalid = access.runState.tick;

      access.onKeyDown({
        code: 'Digit1',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);
      expect(access.runState.tick).toBe(tickBeforeInvalid);
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.currentVm.latestEventLine).toBe(validWhisper);
      expect(outroAccess.battleOutroView).toBe(fakeOutro);
      expect(outroAccess.battleOutroRemainingSec).toBe(0.65);

      partyButtons[0]!.click();
      expect(access.runState.tick).toBe(tickBeforeInvalid);
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.currentVm.latestEventLine).toBe(validWhisper);
      expect(outroAccess.battleOutroView).toBe(fakeOutro);

      // Mark slot 2 fainted and press [3] -> blocked BEFORE dispatch(): tick, activeIndex, outro & whisper stay intact!
      access.runState = {
        ...access.runState,
        party: {
          ...access.runState.party,
          members: access.runState.party.members.map((m, idx) =>
            idx === 2 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      access.refreshViewModel();
      const tickBeforeFainted = access.runState.tick;
      access.onKeyDown({
        code: 'Digit3',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);
      expect(access.runState.tick).toBe(tickBeforeFainted);
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.currentVm.latestEventLine).toBe(validWhisper);
      expect(outroAccess.battleOutroView).toBe(fakeOutro);

      // Out-of-range slot [3] on a 2-member party -> blocked BEFORE dispatch(): tick, activeIndex, outro & whisper stay intact!
      access.runState = {
        ...access.runState,
        party: {
          ...access.runState.party,
          members: access.runState.party.members.slice(0, 2),
        },
      };
      access.refreshViewModel();
      const tickBeforeOob = access.runState.tick;
      access.onKeyDown({
        code: 'Digit3',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);
      expect(access.runState.tick).toBe(tickBeforeOob);
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.currentVm.latestEventLine).toBe(validWhisper);
      expect(outroAccess.battleOutroView).toBe(fakeOutro);

      outroAccess.battleOutroView = null;
      outroAccess.battleOutroRemainingSec = 0;

      // Battle-phase switch does NOT emit explore-only `免耗回合` whisper
      access.runState = enterFirstBattle(20261128);
      access.refreshViewModel();
      access.onKeyDown({
        code: 'Digit2',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        preventDefault() {},
      } as unknown as KeyboardEvent);
      expect(access.runState.party.activeIndex).toBe(1);
      expect(access.currentVm.latestEventLine ?? '').not.toContain('免耗回合');
    } finally {
      scene.dispose();
    }
  });

  it('blocks explore [1]/[2]/[3] lead swaps & hides scout pill when codex, shrine, sanctuary, pactReplace, settlement, or pending offers are active', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        runState: RunState;
        currentVm: UiViewModel;
        codexModal: { isOpen: () => boolean; open: (c: UiViewModel['codex']) => void; close: () => void } | null;
        shrineOfferModal: { isOpen: () => boolean } | null;
        sanctuaryModal: { isOpen: () => boolean } | null;
        settlementOverlay: { isOpen: () => boolean } | null;
        onKeyDown: (ev: KeyboardEvent) => void;
        refreshViewModel: () => void;
        renderExploreStage: (ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number) => void;
      };

      const pressKey = (code: string): void => {
        access.onKeyDown({
          code,
          repeat: false,
          defaultPrevented: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          target: null,
          preventDefault() {},
        } as unknown as KeyboardEvent);
      };

      // Setup visible roamer to verify scout pill is also hidden when modals are open
      const baseDungeon = access.runState.dungeon;
      const roamerPos = { x: Math.min(baseDungeon.width - 2, baseDungeon.playerPos.x + 2), y: baseDungeon.playerPos.y };
      const visible = [...baseDungeon.visible];
      visible[roamerPos.y * baseDungeon.width + roamerPos.x] = true;
      access.runState = {
        ...access.runState,
        dungeon: {
          ...baseDungeon,
          visible,
          encounters: [
            {
              id: 'guard_roamer',
              speciesId: 'echo_knell',
              pos: roamerPos,
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 4,
              resolved: false,
            },
          ],
        },
      };
      access.refreshViewModel();

      // 1. Codex modal open -> [2] blocked, activeIndex stays 0, scout pill hidden
      access.codexModal!.open(access.currentVm.codex);
      expect(access.codexModal!.isOpen()).toBe(true);
      pressKey('Digit2');
      expect(access.runState.party.activeIndex).toBe(0);
      const recCodex = createCanvasRecorder();
      access.renderExploreStage(recCodex.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(recCodex.texts.some((t) => t.text.includes('未知异兽'))).toBe(false);
      access.codexModal!.close();

      // 2. Pending shrine offer -> [2] picks shrine relic (or blocked), NEVER switches lead!
      const shrineState: RunState = {
        ...access.runState,
        pendingShrineOffer: {
          shrineId: 'shrine_test',
          relicIds: CONTENT_PACK.relics.slice(0, 3).map((r) => r.id),
        },
      };
      access.runState = shrineState;
      access.refreshViewModel();
      expect(access.shrineOfferModal!.isOpen()).toBe(true);
      const partySlots = uiContainer.querySelectorAll('.nc-party-slot');
      partySlots[1]!.click(); // party click blocked while shrine open!
      expect(access.runState.party.activeIndex).toBe(0);
      const recShrine = createCanvasRecorder();
      access.renderExploreStage(recShrine.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(recShrine.texts.some((t) => t.text.includes('未知异兽'))).toBe(false);
      // Pressing Digit2 picks shrine reward option 1, NOT party switch!
      pressKey('Digit2');
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.runState.pendingShrineOffer).toBeUndefined();

      // 3. Pending sanctuary -> [2] chooses meditate, NEVER switches lead!
      const sancPos = { ...access.runState.dungeon.playerPos };
      access.runState = {
        ...access.runState,
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanc_test',
        dungeon: {
          ...access.runState.dungeon,
          sanctuaries: [{ id: 'sanc_test', pos: sancPos, used: false }],
        },
      };
      access.refreshViewModel();
      expect(access.sanctuaryModal!.isOpen()).toBe(true);
      partySlots[2]!.click(); // party click blocked while sanctuary open!
      expect(access.runState.party.activeIndex).toBe(0);
      pressKey('Digit2'); // chooses meditate, NOT party switch!
      expect(access.runState.party.activeIndex).toBe(0);
      expect(access.runState.pendingSanctuaryId).toBeUndefined();

      // 4. Live ExploreScene [P2-2]: when relicToast is visible at top-center (y=60..205),
      // a north-center roamer's rendered canvas scout pill stays cleanly below y=206 (y >= 210)!
      const toastAccess = scene as unknown as {
        relicToast: UiViewModel['relicToast'];
        relicToastRemainingSec: number;
      };
      const pPos = access.runState.dungeon.playerPos;
      const northRoamerPos = { x: pPos.x, y: Math.max(1, pPos.y - 3) };
      const northVisible = [...access.runState.dungeon.visible];
      northVisible[northRoamerPos.y * access.runState.dungeon.width + northRoamerPos.x] = true;
      access.runState = {
        ...access.runState,
        dungeon: {
          ...access.runState.dungeon,
          visible: northVisible,
          encounters: [
            {
              id: 'north_toast_roamer',
              speciesId: 'echo_knell',
              pos: northRoamerPos,
              tier: 'common',
              aiState: 'chasing',
              aggroRadius: 4,
              resolved: false,
            },
          ],
        },
      };
      toastAccess.relicToast = {
        id: 'relic_moon_lantern',
        name: '明月提灯',
        category: 'dungeon',
        upside: '视野扩大 +2 格',
        downside: '无额外代价',
        totalRelics: 1,
      };
      toastAccess.relicToastRemainingSec = 4.0;
      access.refreshViewModel();

      const recToast = createCanvasRecorder();
      access.renderExploreStage(recToast.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      const toastScoutPill = recToast.texts.find((t) => t.text.includes('未知异兽 · 金行'));
      expect(toastScoutPill).toBeDefined();
      expect(toastScoutPill!.rect).not.toBeNull();
      expect(toastScoutPill!.rect!.y).toBeGreaterThanOrEqual(210);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Terminology & Architectural Hygiene
// =============================================================================

describe('Track F #5 — Zero forbidden terminology & strict architecture boundaries', () => {
  it('contains zero forbidden terms and zero deep sim imports in sceneHelpers.ts and ExploreScene.ts', () => {
    for (const relPath of ['src/scenes/sceneHelpers.ts', 'src/scenes/ExploreScene.ts']) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      expect(src, `${relPath} must contain zero forbidden terms`).not.toMatch(FORBIDDEN_TERMS_RE);
      expect(src, `${relPath} must not deep-import src/sim internals`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }

    // Verify all runtime generated labels & whispers contain zero forbidden terms
    const samples = [
      resolveFrontTargetReticleLabel(true),
      resolveFrontTargetReticleLabel(false),
      formatExploreLeadSwapWhisper('烛烬兽', 'fire', 2),
      resolveNearbyRoamerScout(makeBaseScoutInput())?.label ?? '',
      resolveNearbyRoamerScout(
        makeBaseScoutInput({
          encounters: [
            { id: 'b', speciesId: 'seal_stele', pos: { x: 10, y: 8 }, tier: 'boss', aiState: 'chasing', resolved: false },
          ],
          party: { activeIndex: 1, members: [{ element: 'metal', hp: 50 }, { element: 'wood', hp: 50 }] },
        }),
      )?.label ?? '',
    ];
    for (const sample of samples) {
      expect(sample.length).toBeGreaterThan(0);
      expect(sample).not.toMatch(FORBIDDEN_TERMS_RE);
    }
  });
});
