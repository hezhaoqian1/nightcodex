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
import type { BattleEntranceSnapshot } from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS, SPRITE_SIZES, VIEWPORT } from '../src/render/coords';
import { PALETTE, contrastRatio } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventKind, BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas2D & Minimal Headless DOM Harness
// =============================================================================

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedTextDraw {
  readonly opIndex: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fontSize: number;
  readonly fillStyle: string;
  readonly globalAlpha: number;
  readonly badgeRect: RecordedRect | null;
  readonly badgeFill: string | null;
  readonly badgeStroke: string | null;
  readonly badgeLineWidth: number | null;
}

interface StageRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly texts: RecordedTextDraw[];
  readonly measureCounts: Map<string, number>;
  readonly saveDepth: () => number;
  readonly mark: (tag: string) => number;
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(font);
  return m?.[1] ? Number(m[1]) : 0;
}

function createStageRecorder(): StageRecorder {
  const ops: string[] = [];
  const texts: RecordedTextDraw[] = [];
  const measureCounts = new Map<string, number>();
  let depth = 0;
  let currentFont = '600 12px monospace';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlpha = 1;
  let currentLineWidth = 1;
  let tx = 0;
  let ty = 0;
  const stack: Array<{
    font: string;
    fill: string;
    stroke: string;
    alpha: number;
    lineWidth: number;
    tx: number;
    ty: number;
  }> = [];

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let lastFilledRect: RecordedRect | null = null;
  let lastFillStyle: string | null = null;
  let lastStrokeStyle: string | null = null;
  let lastStrokeWidth: number | null = null;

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
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(v: number) {
      currentLineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      stack.push({
        font: currentFont,
        fill: currentFill,
        stroke: currentStroke,
        alpha: currentAlpha,
        lineWidth: currentLineWidth,
        tx,
        ty,
      });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        currentFont = prev.font;
        currentFill = prev.fill;
        currentStroke = prev.stroke;
        currentAlpha = prev.alpha;
        currentLineWidth = prev.lineWidth;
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
    setLineDash(seg: readonly number[]) {
      ops.push(`setLineDash(${seg.join(',')})`);
    },
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push(`fillRect(${tx + x},${ty + y},${w},${h})`);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push(`strokeRect(${tx + x},${ty + y},${w},${h})`);
    },
    drawImage() {
      ops.push('drawImage');
    },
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
        lastFillStyle = currentFill;
        lastStrokeStyle = null;
        lastStrokeWidth = null;
      }
      ops.push('fill');
    },
    stroke() {
      lastStrokeStyle = currentStroke;
      lastStrokeWidth = currentLineWidth;
      ops.push(`stroke(${currentStroke})`);
    },
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      const opIndex = ops.length;
      ops.push(`fillText(${text})`);
      texts.push({
        opIndex,
        text,
        x: tx + x,
        y: ty + y,
        font: currentFont,
        fontSize: parseFontPx(currentFont),
        fillStyle: currentFill,
        globalAlpha: currentAlpha,
        badgeRect: lastFilledRect,
        badgeFill: lastFillStyle,
        badgeStroke: lastStrokeStyle,
        badgeLineWidth: lastStrokeWidth,
      });
    },
    measureText(text: string) {
      measureCounts.set(text, (measureCounts.get(text) ?? 0) + 1);
      const px = parseFontPx(currentFont) || 12;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * px };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    ops,
    texts,
    measureCounts,
    saveDepth: () => depth,
    mark: (tag: string) => {
      const idx = ops.length;
      ops.push(tag);
      return idx;
    },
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
  querySelector(): null {
    return null;
  }
  focus(): void {}
  blur(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
  getContext(): CanvasRenderingContext2D {
    return createStageRecorder().ctx;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }
}

function enterFirstBattle(
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
  seed = 20261128,
): RunState {
  let state = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
  });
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

function makeEntranceSnap(overrides: Partial<BattleEntranceSnapshot>): BattleEntranceSnapshot {
  return {
    active: true,
    mode: 'normal',
    phase: 'arrive',
    renderScene: 'battle',
    inputLocked: true,
    elapsedMs: 700,
    totalMs: 1020,
    cameraZoom: 1,
    cameraFocusX: 5,
    cameraFocusY: 5,
    enemyWorldPos: { x: 6, y: 5 },
    alertProgress: 0,
    wipeProgress: 0,
    allySlideX: 0,
    allyBackSlideX: 0,
    foeSlideX: 0,
    foeBackSlideX: 0,
    unitAlpha: 1,
    plateOffsetY: 0,
    plateAlpha: 1,
    bannerAlpha: 0.5,
    bannerScale: 1,
    hudAlpha: 0.5,
    ...overrides,
  };
}

function makeVfxEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : null,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function rectsOverlap(a: RecordedRect, b: RecordedRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isBackAllyKeyBadgeText(text: string): boolean {
  return /^\[[123]\](?: ✕)?$/.test(text);
}

interface ExploreSceneTestAccess {
  currentVm: UiViewModel;
  vfx: BattleVfxDirector;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: BattleEntranceSnapshot | null,
  ): void;
  drawBackAllyKeyBadge(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: BattleView['allies'][number];
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
    slideX?: number,
    alpha?: number,
  ): void;
}

// =============================================================================
// R22 Back-Row Ally Stage Key-Cap Badges
// =============================================================================

describe('R22 — Back-row ally stage key-cap badges ([1] / [2] / [3])', () => {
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

  function installFakeEnv(): void {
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
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?seed=22' },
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

  it('renders `[2]` and `[3]` dynamically from currentVm.party, swaps to `[1]`/`[3]` when slot [2] takes the front, and omits the active front ally', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const access = scene as unknown as ExploreSceneTestAccess;

      // Case A: party[0] is front active -> back-row allies are party[1] (`[2]`) and party[2] (`[3]`)
      const vmFront0 = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      access.currentVm = vmFront0;
      const rec0 = createStageRecorder();
      access.renderBattleStage(rec0.ctx, vmFront0.battle!, VIEWPORT.width, VIEWPORT.height, false);

      expect(rec0.saveDepth()).toBe(0);
      const badges0 = rec0.texts.filter((t) => isBackAllyKeyBadgeText(t.text));
      expect(badges0.map((b) => b.text)).toEqual(['[2]', '[3]']);
      expect(Math.round(badges0[0]!.x)).toBe(BATTLE_STAGE_SLOTS.allyBackSlots[0].x);
      expect(Math.round(badges0[1]!.x)).toBe(BATTLE_STAGE_SLOTS.allyBackSlots[1].x);

      // Case B: party[1] (`[2]`) switched to active front -> party[0] benches to `[1]` at slot 0, party[2] stays `[3]` at slot 1
      const swappedRun: RunState = {
        ...battleRun,
        party: {
          ...battleRun.party,
          activeIndex: 1,
        },
      };
      const vmFront1 = projectRunStateToViewModel(swappedRun, { content: CONTENT_PACK });
      access.currentVm = vmFront1;
      const rec1 = createStageRecorder();
      access.renderBattleStage(rec1.ctx, vmFront1.battle!, VIEWPORT.width, VIEWPORT.height, false);

      const badges1 = rec1.texts.filter((t) => isBackAllyKeyBadgeText(t.text));
      expect(badges1.map((b) => b.text)).toEqual(['[1]', '[3]']);
      expect(Math.round(badges1[0]!.x)).toBe(BATTLE_STAGE_SLOTS.allyBackSlots[0].x);
      expect(Math.round(badges1[1]!.x)).toBe(BATTLE_STAGE_SLOTS.allyBackSlots[1].x);

      // Case C: party[2] (`[3]`) switched to active front -> back-row shows `[1]` and `[2]`
      const swappedRun2: RunState = {
        ...battleRun,
        party: {
          ...battleRun.party,
          activeIndex: 2,
        },
      };
      const vmFront2 = projectRunStateToViewModel(swappedRun2, { content: CONTENT_PACK });
      access.currentVm = vmFront2;
      const rec2 = createStageRecorder();
      access.renderBattleStage(rec2.ctx, vmFront2.battle!, VIEWPORT.width, VIEWPORT.height, false);

      const badges2 = rec2.texts.filter((t) => isBackAllyKeyBadgeText(t.text));
      expect(badges2.map((b) => b.text)).toEqual(['[1]', '[2]']);

      // Case D: solo 1-member party renders ZERO back-row key-cap badges
      const soloRun = enterFirstBattle([{ speciesId: 'echo_eave' }]);
      const vmSolo = projectRunStateToViewModel(soloRun, { content: CONTENT_PACK });
      access.currentVm = vmSolo;
      const recSolo = createStageRecorder();
      access.renderBattleStage(recSolo.ctx, vmSolo.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recSolo.texts.filter((t) => isBackAllyKeyBadgeText(t.text))).toHaveLength(0);

      // Case E: fallback cleanly to entry.slotIndex when currentVm.party lacks the unit's instanceId
      access.currentVm = { ...vmFront0, party: [] };
      const recFallback = createStageRecorder();
      access.renderBattleStage(
        recFallback.ctx,
        vmFront0.battle!,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
      );
      expect(
        recFallback.texts.filter((t) => isBackAllyKeyBadgeText(t.text)).map((b) => b.text),
      ).toEqual(['[2]', '[3]']);
    } finally {
      scene.dispose();
    }
  });

  it('styles living and fainted (`hp <= 0`) badges with >= 12px mono font, WCAG contrast on #0E1422, and compact `[N] ✕` fainted label', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const faintedRun: RunState = {
        ...battleRun,
        party: {
          ...battleRun.party,
          members: battleRun.party.members.map((m, idx) => (idx === 2 ? { ...m, hp: 0 } : m)),
        },
      };
      const vm = projectRunStateToViewModel(faintedRun, { content: CONTENT_PACK });
      const access = scene as unknown as ExploreSceneTestAccess;
      access.currentVm = vm;

      const rec = createStageRecorder();
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      const living = rec.texts.find((t) => t.text === '[2]');
      const fainted = rec.texts.find((t) => t.text === '[3] ✕');
      expect(living, 'Expected living back-row ally badge `[2]`').toBeDefined();
      expect(fainted, 'Expected fainted back-row ally badge `[3] ✕`').toBeDefined();

      // Strict 600 12px mono typography (never < 12px)
      expect(living!.fontSize).toBe(VIEWPORT.minFontPx);
      expect(living!.font).toMatch(/^600 12px /);
      expect(fainted!.fontSize).toBe(VIEWPORT.minFontPx);
      expect(fainted!.font).toMatch(/^600 12px /);

      // Living styling: #0E1422 @ 0.92 fill, 1px amberPrimary border, amberBright text (~11.43:1)
      expect(living!.badgeFill).toBe('rgba(14, 20, 34, 0.92)');
      expect(living!.badgeStroke).toBe(PALETTE.amberPrimary);
      expect(living!.badgeLineWidth).toBe(1);
      expect(living!.fillStyle).toBe(PALETTE.amberBright);
      expect(contrastRatio(PALETTE.amberBright, PALETTE.inkDeep)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(PALETTE.amberPrimary, PALETTE.inkDeep)).toBeGreaterThanOrEqual(7.0);

      // Fainted styling: #0E1422 @ 0.92 fill, 1px borderStrong border (>= 3:1), textMuted text (>= 4.5:1)
      expect(fainted!.badgeFill).toBe('rgba(14, 20, 34, 0.92)');
      expect(fainted!.badgeStroke).toBe(PALETTE.borderStrong);
      expect(fainted!.badgeLineWidth).toBe(1);
      expect(fainted!.fillStyle).toBe(PALETTE.textMuted);
      expect(contrastRatio(PALETTE.textMuted, PALETTE.inkDeep)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(PALETTE.borderStrong, PALETTE.inkDeep)).toBeGreaterThanOrEqual(3.0);
    } finally {
      scene.dispose();
    }
  });

  it('places both back-row badges strictly below their pedestals, above y <= 410 (clear of .nc-binding-bar & ally front ribbon), and free of sprite/pedestal collisions', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const access = scene as unknown as ExploreSceneTestAccess;
      access.currentVm = vm;

      const rec = createStageRecorder();
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      const badgeTop = rec.texts.find((t) => t.text === '[2]')?.badgeRect;
      const badgeBottom = rec.texts.find((t) => t.text === '[3]')?.badgeRect;
      expect(badgeTop).toBeDefined();
      expect(badgeBottom).toBeDefined();

      const slot0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const slot1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const backSize = 84;
      const plinth0Y = slot0.y + backSize * 0.37;
      const plinth1Y = slot1.y + backSize * 0.37;
      const pedestalRy = backSize * 0.19;

      // Tucked directly below each pedestal base with exact expected canvas Y bounds
      expect(badgeTop!.y).toBeGreaterThanOrEqual(Math.round(plinth0Y + pedestalRy));
      expect(badgeBottom!.y).toBeGreaterThanOrEqual(Math.round(plinth1Y + pedestalRy));

      // Strictly above y <= 410, well clear of .nc-binding-bar (y >= 422..444) and ally front clan telemetry ribbon (y = 396..416)
      expect(badgeBottom!.y + badgeBottom!.h).toBeLessThanOrEqual(410);
      expect(badgeBottom!.y + badgeBottom!.h).toBeLessThan(396);

      // Inside viewport safe padding
      for (const rect of [badgeTop!, badgeBottom!]) {
        expect(rect.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(rect.x + rect.w).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
        expect(rect.y).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      }

      // Zero overlap with own sprite bounding boxes (84x84 centered at slot)
      const sprite0: RecordedRect = { x: slot0.x - 42, y: slot0.y - 42, w: 84, h: 84 };
      const sprite1: RecordedRect = { x: slot1.x - 42, y: slot1.y - 42, w: 84, h: 84 };
      const allyFront = BATTLE_STAGE_SLOTS.allyFront;
      const frontSprite: RecordedRect = {
        x: allyFront.x - SPRITE_SIZES.portrait * 0.5,
        y: allyFront.y - SPRITE_SIZES.portrait * 0.5,
        w: SPRITE_SIZES.portrait,
        h: SPRITE_SIZES.portrait,
      };
      const bindingBarRect: RecordedRect = { x: 16, y: 422, w: 778, h: 120 };
      const allyRibbonRect: RecordedRect = { x: 275, y: 396, w: 310, h: 20 };

      expect(rectsOverlap(badgeTop!, sprite0)).toBe(false);
      expect(rectsOverlap(badgeTop!, sprite1)).toBe(false);
      expect(rectsOverlap(badgeBottom!, sprite1)).toBe(false);
      expect(rectsOverlap(badgeBottom!, frontSprite)).toBe(false);
      expect(rectsOverlap(badgeBottom!, bindingBarRect)).toBe(false);
      expect(rectsOverlap(badgeBottom!, allyRibbonRect)).toBe(false);
      expect(rectsOverlap(badgeTop!, badgeBottom!)).toBe(false);

      // Synthetic low-Y guard still clamps strictly <= 410
      const lowRec = createStageRecorder();
      access.drawBackAllyKeyBadge(lowRec.ctx, {
        unit: vm.battle!.allies[2]!,
        slotIndex: 2,
        pos: { x: 256, y: 380 },
        size: backSize,
        isFront: false,
      });
      const clampedRect = lowRec.texts.find((t) => t.text === '[3]')?.badgeRect;
      expect(clampedRect).toBeDefined();
      expect(clampedRect!.y + clampedRect!.h).toBeLessThanOrEqual(410);
    } finally {
      scene.dispose();
    }
  });

  it('layers badges post-world-VFX / pre-overlay-VFX and syncs smoothly with BattleEntranceDirector allyBackSlideX & plateAlpha', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const access = scene as unknown as ExploreSceneTestAccess;
      access.currentVm = vm;

      // 1. Layering check with active world VFX
      access.vfx.trigger(
        makeVfxEvent({
          id: 'r22_world_hit',
          kind: 'hit',
          sourceId: vm.battle!.foes[0]!.instanceId,
          targetId: vm.battle!.allies[1]!.instanceId,
          value: 14,
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      );
      access.vfx.update(0.05);

      const layerRec = createStageRecorder();
      let worldVfxEnd = -1;
      let overlayVfxStart = -1;
      const origDraw = access.vfx.draw.bind(access.vfx);
      access.vfx.draw = (ctx, w, h, layer = 'all') => {
        if (layer === 'world') {
          origDraw(ctx, w, h, layer);
          worldVfxEnd = layerRec.mark('__WORLD_VFX_END__');
          return;
        }
        if (layer === 'overlay') {
          overlayVfxStart = layerRec.mark('__OVERLAY_VFX_START__');
          origDraw(ctx, w, h, layer);
          return;
        }
        origDraw(ctx, w, h, layer);
      };

      access.renderBattleStage(layerRec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(layerRec.saveDepth()).toBe(0);

      const restBadges = layerRec.texts.filter((t) => isBackAllyKeyBadgeText(t.text));
      expect(restBadges.map((b) => b.text)).toEqual(['[2]', '[3]']);
      for (const b of restBadges) {
        expect(b.opIndex).toBeGreaterThan(worldVfxEnd);
        expect(b.opIndex).toBeLessThan(overlayVfxStart);
      }

      // 2. Wipe phase (plateAlpha = 0): ZERO back-row badges rendered
      const wipeRec = createStageRecorder();
      access.renderBattleStage(
        wipeRec.ctx,
        vm.battle!,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        makeEntranceSnap({ phase: 'wipe', plateAlpha: 0, allyBackSlideX: -220, plateOffsetY: -36 }),
      );
      expect(wipeRec.saveDepth()).toBe(0);
      expect(wipeRec.texts.filter((t) => isBackAllyKeyBadgeText(t.text))).toHaveLength(0);

      // 3. Arrive phase (plateAlpha = 0.6, allyBackSlideX = -84, plateOffsetY = -18):
      //    Badges slide horizontally by exact allyBackSlideX (-84), fade by plateAlpha (0.6), and stay locked vertically to pedestal Y
      const arriveRec = createStageRecorder();
      access.renderBattleStage(
        arriveRec.ctx,
        vm.battle!,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        makeEntranceSnap({
          phase: 'arrive',
          plateAlpha: 0.6,
          allyBackSlideX: -84,
          plateOffsetY: -18,
        }),
      );
      expect(arriveRec.saveDepth()).toBe(0);
      expect(arriveRec.ctx.globalAlpha).toBeCloseTo(1, 5);

      const arriveBadges = arriveRec.texts.filter((t) => isBackAllyKeyBadgeText(t.text));
      expect(arriveBadges.map((b) => b.text)).toEqual(['[2]', '[3]']);
      expect(arriveBadges[0]!.x - restBadges[0]!.x).toBeCloseTo(-84, 3);
      expect(arriveBadges[1]!.x - restBadges[1]!.x).toBeCloseTo(-84, 3);
      expect(arriveBadges[0]!.y).toBeCloseTo(restBadges[0]!.y, 3);
      expect(arriveBadges[1]!.y).toBeCloseTo(restBadges[1]!.y, 3);
      expect(arriveBadges[0]!.globalAlpha).toBeCloseTo(0.6, 3);
      expect(arriveBadges[1]!.globalAlpha).toBeCloseTo(0.6, 3);
    } finally {
      scene.dispose();
    }
  });

  it('reuses measureMono12CeilWidth cache across frames and enforces zero-allocation / render redlines in ExploreScene.ts', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const access = scene as unknown as ExploreSceneTestAccess;
      access.currentVm = vm;

      const rec = createStageRecorder();
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      expect(rec.measureCounts.get('[2]')).toBe(1);
      expect(rec.measureCounts.get('[3]')).toBe(1);
    } finally {
      scene.dispose();
    }

    const src = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    expect(src).toContain("const ALLY_KEY_LABELS = ['[1]', '[2]', '[3]'] as const;");
    expect(src).toContain("const ALLY_FAINT_KEY_LABELS = ['[1] ✕', '[2] ✕', '[3] ✕'] as const;");

    const methodStart = src.indexOf('private drawBackAllyKeyBadge(');
    expect(methodStart).toBeGreaterThan(-1);
    const methodSlice = src.slice(methodStart, methodStart + 2000);
    expect(methodSlice).toContain('measureMono12CeilWidth');
    expect(methodSlice).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(methodSlice).not.toMatch(/shadowBlur/i);
    expect(methodSlice).not.toMatch(/#ffffff/i);
    expect(methodSlice).not.toContain('Math.random');
    expect(methodSlice).not.toContain('.findIndex(');
    expect(methodSlice).not.toContain('.filter(');
  });
});
