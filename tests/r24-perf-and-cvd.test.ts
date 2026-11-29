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
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { drawDungeonViewport, type DungeonRenderCell, type DungeonRenderView } from '../src/render/tiles';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState, type StarterCreatureSpec } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventKind, BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// WCAG 2.1 + Protanopia (Machado 2009 / Vienot 1999 linear-sRGB) Contrast Math
// =============================================================================

type Rgb = readonly [number, number, number];

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeRgba(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  const pr = 0.152286 * rl + 1.052583 * gl - 0.204868 * bl;
  const pg = 0.114503 * rl + 0.786281 * gl + 0.099216 * bl;
  const pb = -0.003882 * rl - 0.048116 * gl + 1.051998 * bl;
  return [delinearizeChannel(pr), delinearizeChannel(pg), delinearizeChannel(pb)];
}

// =============================================================================
// Counting Canvas2D Spy
// =============================================================================

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly font: string;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly globalAlpha: number;
  readonly lineWidth: number;
}

interface CountingCanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly measureCounts: Map<string, number>;
  readonly totalMeasureCalls: () => number;
  readonly resetMeasureCounts: () => void;
  readonly texts: RecordedText[];
  readonly stylesUsed: string[];
  readonly saveDepth: () => number;
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(font);
  return m?.[1] ? Number(m[1]) : 12;
}

function createCountingCanvasSpy(): CountingCanvasSpy {
  const measureCounts = new Map<string, number>();
  const texts: RecordedText[] = [];
  const stylesUsed: string[] = [];
  let totalMeasures = 0;
  let depth = 0;
  let currentFont = '600 12px monospace';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlpha = 1;
  let currentLineWidth = 1;
  const stack: Array<{
    font: string;
    fill: string;
    stroke: string;
    alpha: number;
    lineWidth: number;
  }> = [];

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
    set fillStyle(v: unknown) {
      currentFill = String(v);
      stylesUsed.push(currentFill);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: unknown) {
      currentStroke = String(v);
      stylesUsed.push(currentStroke);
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
    globalCompositeOperation: 'source-over',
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
      }
    },
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    strokeText(text: string) {
      texts.push({
        op: 'strokeText',
        text,
        font: currentFont,
        fillStyle: currentFill,
        strokeStyle: currentStroke,
        globalAlpha: currentAlpha,
        lineWidth: currentLineWidth,
      });
    },
    fillText(text: string) {
      texts.push({
        op: 'fillText',
        text,
        font: currentFont,
        fillStyle: currentFill,
        strokeStyle: currentStroke,
        globalAlpha: currentAlpha,
        lineWidth: currentLineWidth,
      });
    },
    measureText(text: string) {
      totalMeasures += 1;
      const key = `${currentFont}|${text}`;
      measureCounts.set(key, (measureCounts.get(key) ?? 0) + 1);
      const px = parseFontPx(currentFont);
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
    measureCounts,
    totalMeasureCalls: () => totalMeasures,
    resetMeasureCounts: () => {
      totalMeasures = 0;
      measureCounts.clear();
    },
    texts,
    stylesUsed,
    saveDepth: () => depth,
  };
}

// =============================================================================
// Minimal Headless DOM Harness for ExploreScene
// =============================================================================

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
  public appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public closest(): FakeEl | null {
    return null;
  }
  public querySelector(): FakeEl | null {
    return null;
  }
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public focus(): void {}
  public blur(): void {}
  public getContext(): CanvasRenderingContext2D {
    return createCountingCanvasSpy().ctx;
  }
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
  collectVisibleEncounterSprites(vm: UiViewModel): readonly unknown[];
  resolveCachedNearbyRoamerScout(vm: UiViewModel): unknown;
  cachedEncounterSpritesVm: UiViewModel | null;
  cachedRoamerScoutVm: UiViewModel | null;
  drawSanctuaryPromptPill(ctx: CanvasRenderingContext2D, width: number): void;
  drawStairsPromptPill(ctx: CanvasRenderingContext2D, width: number, unlocked: boolean): void;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
  ): void;
  drawBackSnipePill(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: BattleView['foes'][number];
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
  ): void;
}

function makeEvent(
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

const DEFAULT_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

function createExploreRun(seed = 20261128): RunState {
  return createRun(seed, {
    starterParty: DEFAULT_STARTER_PARTY,
    content: CONTENT_PACK,
  });
}

function enterFirstBattle(seed = 20261128): RunState {
  let state = createExploreRun(seed);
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
  expect(state.phase).toBe('battle');
  return state;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

// =============================================================================
// R24-05 & R24-06a Regression Suite
// =============================================================================

describe('R24-05 & R24-06a — 60 FPS hot-path measureText caching, zero-alloc cleanup & Protanopia AA', () => {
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
      location: { search: '?seed=24' },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };

    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeEl, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeEl, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  it('R24-05 (vfx.ts): caches measureText on FloatingCallout and boss_intro across 10 repeated frames (O(1)) and re-measures once on coalesced text updates', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.trigger(
      makeEvent({ id: 'r24-hit', kind: 'hit', targetId: 'foe_1', value: 28, effectiveness: 'advantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    vfx.trigger(
      makeEvent({ id: 'r24-minor', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    const spy = createCountingCanvasSpy();
    vfx.update(0.06);
    for (let frame = 0; frame < 10; frame += 1) {
      vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(spy.saveDepth()).toBe(0);
      vfx.update(0.016);
    }

    // 2 callouts measured ONCE each across 10 frames (<= 2 total)!
    expect(spy.totalMeasureCalls()).toBeLessThanOrEqual(2);
    expect(spy.totalMeasureCalls()).toBe(2);
    for (const count of spy.measureCounts.values()) {
      expect(count).toBe(1);
    }

    // Boss intro badge measured ONCE across 10 frames during its band window (age >= 350ms)!
    const bossVfx = new BattleVfxDirector({ reducedMotion: false });
    bossVfx.trigger(
      makeEvent({ id: 'r24-boss', kind: 'boss_intro', targetId: 'foe_1', label: '镇碑兽尊' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const bossSpy = createCountingCanvasSpy();
    bossVfx.update(0.45);
    for (let frame = 0; frame < 10; frame += 1) {
      bossVfx.draw(bossSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(bossSpy.saveDepth()).toBe(0);
      bossVfx.update(0.016);
    }
    expect(bossSpy.totalMeasureCalls()).toBe(1);
    expect(bossSpy.texts.some((t) => t.op === 'fillText' && t.text === '镇庭首领')).toBe(true);

    // Coalescing '印 +1' + '印 +1' -> '印 +2' within CALLOUT_COALESCE_WINDOW_MS (140ms)
    // invalidates cached width and re-measures exactly once across 5 more frames
    const coalVfx = new BattleVfxDirector({ reducedMotion: false });
    const coalSpy = createCountingCanvasSpy();
    coalVfx.trigger(
      makeEvent({ id: 'r24-coal-1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    coalVfx.update(0.04);
    coalVfx.draw(coalSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(coalSpy.totalMeasureCalls()).toBe(1);

    coalSpy.resetMeasureCounts();
    coalVfx.trigger(
      makeEvent({ id: 'r24-coal-2', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    for (let frame = 0; frame < 5; frame += 1) {
      coalVfx.draw(coalSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(coalSpy.saveDepth()).toBe(0);
      coalVfx.update(0.016);
    }
    expect(coalSpy.totalMeasureCalls()).toBe(1);
    expect(coalSpy.texts.some((t) => t.op === 'fillText' && t.text === '印 +2')).toBe(true);
  });

  it('R24-05 (battleEntrance.ts): caches bannerMainWidth and bannerSubWidth across 10 repeated arrive-banner frames and resets on start()/reset()', () => {
    const director = new BattleEntranceDirector();
    director.start({
      playerWorldPos: { x: 4, y: 4 },
      enemyWorldPos: { x: 5, y: 4 },
      isBoss: false,
      enemyName: '蚀苔灵',
      roundLabel: '第 1 回合',
      reducedMotion: false,
    });

    // Advance into normal arrive banner hold window (wipeEndMs=560 -> 620..764ms)
    director.update(0.62);
    expect(director.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    const spy = createCountingCanvasSpy();
    for (let frame = 0; frame < 10; frame += 1) {
      director.drawOverlay(spy.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(spy.saveDepth()).toBe(0);
      director.update(0.014);
    }

    // Main title + subtitle measured AT MOST ONCE each across 10 frames (<= 2 total)
    expect(spy.totalMeasureCalls()).toBeLessThanOrEqual(2);
    expect(spy.totalMeasureCalls()).toBeGreaterThanOrEqual(1);

    // Reset + start a new boss entrance with different text: cache resets cleanly and measures <= 2 across 10 frames
    director.reset();
    spy.resetMeasureCounts();
    director.start({
      playerWorldPos: { x: 4, y: 4 },
      enemyWorldPos: { x: 6, y: 4 },
      isBoss: true,
      enemyName: '镇碑兽尊',
      roundLabel: '镇守遭遇 · 第 1 回合',
      reducedMotion: false,
    });
    director.update(0.96);
    expect(director.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

    for (let frame = 0; frame < 10; frame += 1) {
      director.drawOverlay(spy.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(spy.saveDepth()).toBe(0);
      director.update(0.016);
    }
    expect(spy.totalMeasureCalls()).toBeLessThanOrEqual(2);
    expect(spy.totalMeasureCalls()).toBeGreaterThanOrEqual(1);
  });

  it('R24-05 (ExploreScene.ts): routes all 10 hot-path measureText sites through bounded WeakMap cache (0 calls on frames 2..10) and memoizes visible encounter sprites', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as ExploreSceneTestAccess;

      // 1. Battle stage: 10 repeated frames on same ctx -> frame 1 warms cache, frames 2..10 call measureText 0 times!
      const battleRun = enterFirstBattle(20261128);
      const battleVm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      access.runState = battleRun;
      access.currentVm = battleVm;

      const battleSpy = createCountingCanvasSpy();
      const backFoe = battleVm.battle!.foes[0]!;
      const runBattleDrawPass = (): void => {
        access.renderBattleStage(battleSpy.ctx, battleVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
        access.drawBackSnipePill(battleSpy.ctx, {
          unit: backFoe,
          slotIndex: 1,
          pos: BATTLE_STAGE_SLOTS.foeBack,
          size: 84,
          isFront: false,
        });
      };

      runBattleDrawPass();
      const frame1Measures = battleSpy.totalMeasureCalls();
      expect(frame1Measures).toBeGreaterThan(0);

      battleSpy.resetMeasureCounts();
      for (let frame = 0; frame < 9; frame += 1) {
        runBattleDrawPass();
        expect(battleSpy.saveDepth()).toBe(0);
      }
      expect(battleSpy.totalMeasureCalls()).toBe(0);

      // 2. Explore stage + contextual pills (sanctuary, stairs, encounter status, roamer scout): 0 measureText on frames 2..10
      const exploreRun = createExploreRun(20261128);
      const exploreVm = projectRunStateToViewModel(exploreRun, { content: CONTENT_PACK });
      access.runState = exploreRun;
      access.currentVm = exploreVm;
      access.stageDungeonView = {
        width: exploreVm.dungeon.width,
        height: exploreVm.dungeon.height,
        playerX: exploreVm.dungeon.playerX,
        playerY: exploreVm.dungeon.playerY,
        cells: exploreVm.dungeon.cells,
      };

      // Verify collectVisibleEncounterSprites and resolveCachedNearbyRoamerScout memoize when (vm, playerTileKey) is unchanged
      const spritesA = access.collectVisibleEncounterSprites(exploreVm);
      const spritesB = access.collectVisibleEncounterSprites(exploreVm);
      expect(spritesB).toBe(spritesA);

      const scoutA = access.resolveCachedNearbyRoamerScout(exploreVm);
      const scoutB = access.resolveCachedNearbyRoamerScout(exploreVm);
      expect(scoutB).toBe(scoutA);
      expect(access.cachedEncounterSpritesVm).toBe(exploreVm);
      expect(access.cachedRoamerScoutVm).toBe(exploreVm);

      const exploreSpy = createCountingCanvasSpy();
      const runExploreDrawPass = (): void => {
        access.renderExploreStage(exploreSpy.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
        access.drawSanctuaryPromptPill(exploreSpy.ctx, VIEWPORT.width);
        access.drawStairsPromptPill(exploreSpy.ctx, VIEWPORT.width, true);
        access.drawStairsPromptPill(exploreSpy.ctx, VIEWPORT.width, false);
        access.drawEncounterStatusPill(exploreSpy.ctx, 400, 220, '追击 · 距2', true, VIEWPORT.width);
      };

      runExploreDrawPass();
      expect(exploreSpy.totalMeasureCalls()).toBeGreaterThan(0);

      exploreSpy.resetMeasureCounts();
      for (let frame = 0; frame < 9; frame += 1) {
        runExploreDrawPass();
        expect(exploreSpy.saveDepth()).toBe(0);
      }
      expect(exploreSpy.totalMeasureCalls()).toBe(0);

      // Verify dispose() clears memoization caches cleanly
      scene.dispose();
      expect(access.cachedEncounterSpritesVm).toBeNull();
      expect(access.cachedRoamerScoutVm).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('R24-05 (tiles.ts & ExploreScene.ts): hoists per-frame closures and reuses scratch TileRenderInput without allocating per tile', () => {
    const exploreSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');

    // ExploreScene.ts: bounded text-width caches + hoisted traceOctagon, traceDiamond, drawCuePill
    expect(exploreSrc).toContain('stageTextWidthCache');
    expect(exploreSrc).toContain('private measureFontCeilWidth(');
    expect(exploreSrc).toContain('private measureMono12CeilWidth(');
    expect(exploreSrc).not.toMatch(/const traceOctagon\s*=/);
    expect(exploreSrc).not.toMatch(/const traceDiamond\s*=/);
    expect(exploreSrc).not.toMatch(/const drawCuePill\s*=/);
    expect(exploreSrc).toMatch(/^function traceOctagon\(/m);
    expect(exploreSrc).toMatch(/^function traceDiamond\(/m);
    expect(exploreSrc).toMatch(/^function drawCuePill\(/m);

    // tiles.ts: hoisted drawLightPoolsForClip + scratch TileRenderInput in animated seal/lantern loops
    expect(tilesSrc).not.toMatch(/const drawLightPoolsForClip\s*=/);
    expect(tilesSrc).toMatch(/^function drawLightPoolsForClip\(/m);
    const dynamicPassIdx = tilesSrc.indexOf('Dynamic Pass 2b');
    expect(dynamicPassIdx).toBeGreaterThan(-1);
    const dynamicPassSlice = tilesSrc.slice(dynamicPassIdx, dynamicPassIdx + 1200);
    expect(dynamicPassSlice).not.toMatch(/drawFloorRoomSeal\s*\(\s*ctx\s*,\s*\{/);
    expect(dynamicPassSlice).not.toMatch(/drawLanternSconce\s*\(\s*ctx\s*,\s*\{/);

    // Smoke-render animated dungeon viewport (visible exit seal + visible lantern sconce) with balanced save/restore
    const cells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
    ];
    const spy = createCountingCanvasSpy();
    drawDungeonViewport(
      spy.ctx,
      { width: 2, height: 1, playerX: 0, playerY: 0, cells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
    );
    expect(spy.saveDepth()).toBe(0);
  });

  it('R24-06a (vfx.ts): eliminates PALETTE.foeOchre from vfx.ts and guarantees >= 4.5:1 Protanopia AA contrast on all minor callouts at 0.90 alpha', () => {
    const bgAbyss = parseHexColor(PALETTE.bgAbyss);
    const inkDeep = parseHexColor(PALETTE.inkDeep);
    const bgIndigo = parseHexColor(PALETTE.bgIndigo);
    const bgPanel = parseHexColor(PALETTE.bgPanel);

    // Baseline mathematical proof: PALETTE.foeOchre (#DF8466) fails 4.5:1 Protanopia AA at minor alpha on dark panels
    const foeOchreRgb = parseHexColor(PALETTE.foeOchre);
    const foeOchrePanelProt = contrastRatioRgb(
      simulateProtanopia(compositeRgba(foeOchreRgb, 0.9, bgPanel)),
      simulateProtanopia(bgPanel),
    );
    expect(foeOchrePanelProt).toBeLessThan(4.5);

    // Upgraded colors dangerCoral (#E68D80) & amberBright (#F2C57C) pass >= 4.5:1 Protanopia AA on ALL dark grounds
    for (const upgradedHex of [PALETTE.dangerCoral, PALETTE.amberBright]) {
      const rgb = parseHexColor(upgradedHex);
      for (const bg of [bgAbyss, inkDeep, bgIndigo, bgPanel]) {
        const protCr = contrastRatioRgb(
          simulateProtanopia(compositeRgba(rgb, 0.9, bg)),
          simulateProtanopia(bg),
        );
        expect(protCr).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Source audit: zero PALETTE.foeOchre usage in src/render/vfx.ts
    const vfxSrc = stripComments(fs.readFileSync(path.resolve(__dirname, '../src/render/vfx.ts'), 'utf8'));
    expect(vfxSrc).not.toContain('foeOchre');
    expect(vfxSrc.toLowerCase()).not.toContain('#df8466');

    // Runtime audit: trigger ALL minor callout variants + bind_fail_rage and inspect rendered colors & Protanopia contrast
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    const minorLabels = ['', '蚀 +1', '印 +1', '鸣 +1', '余响 +1', '烬 +1', '易 +1', '封 +1'];
    for (let i = 0; i < minorLabels.length; i += 1) {
      vfx.trigger(
        makeEvent({
          id: `r24-minor-${i}`,
          kind: 'weakness_add',
          targetId: `foe_${i}`,
          value: 1,
          label: minorLabels[i]!,
        }),
        { targetPos: { x: 520 + (i % 4) * 90, y: 260 + Math.floor(i / 4) * 60 } },
      );
    }
    vfx.trigger(
      makeEvent({ id: 'r24-rage', kind: 'bind_fail_rage', targetId: 'foe_rage', value: 40 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );

    vfx.update(0.14);
    const spy = createCountingCanvasSpy();
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(spy.saveDepth()).toBe(0);

    // Zero drawn styles in vfx.ts may reference foeOchre (#DF8466 / rgb(223, 132, 102))
    const hasFoeOchreStyle = spy.stylesUsed.some(
      (s) => s.toLowerCase().includes('#df8466') || s.replace(/\s+/g, '').includes('223,132,102'),
    );
    expect(hasFoeOchreStyle).toBe(false);

    // Every rendered minor callout text has >= 4.5:1 Protanopia contrast at its rendered alpha AND crisp inkDeep stroke halo
    const fillTexts = spy.texts.filter((t) => t.op === 'fillText');
    const strokeTexts = spy.texts.filter((t) => t.op === 'strokeText');
    expect(fillTexts.length).toBeGreaterThanOrEqual(minorLabels.length);

    for (const fill of fillTexts) {
      if (!fill.fillStyle.startsWith('#')) continue;
      const fgRgb = parseHexColor(fill.fillStyle);
      const alpha = fill.globalAlpha;
      for (const bg of [bgAbyss, inkDeep, bgIndigo, bgPanel]) {
        const normalCr = contrastRatioRgb(compositeRgba(fgRgb, alpha, bg), bg);
        const protCr = contrastRatioRgb(
          simulateProtanopia(compositeRgba(fgRgb, alpha, bg)),
          simulateProtanopia(bg),
        );
        expect(normalCr, `normal contrast for "${fill.text}" (${fill.fillStyle})`).toBeGreaterThanOrEqual(4.5);
        expect(protCr, `Protanopia contrast for "${fill.text}" (${fill.fillStyle})`).toBeGreaterThanOrEqual(4.5);
      }

      const matchingStroke = strokeTexts.find((s) => s.text === fill.text);
      expect(matchingStroke, `inkDeep stroke halo for "${fill.text}"`).toBeDefined();
      expect(matchingStroke!.strokeStyle.toUpperCase()).toBe(PALETTE.inkDeep.toUpperCase());
      expect(matchingStroke!.lineWidth).toBeGreaterThanOrEqual(2.6);
    }
  });

  it('Render redlines: zero inline setLineDash([...]), shadowBlur, #FFFFFF, or Math.random across all 4 owned files', () => {
    const ownedFiles = [
      '../src/scenes/ExploreScene.ts',
      '../src/render/vfx.ts',
      '../src/render/battleEntrance.ts',
      '../src/render/tiles.ts',
    ];
    for (const rel of ownedFiles) {
      const code = stripComments(fs.readFileSync(path.resolve(__dirname, rel), 'utf8'));
      expect(code, `${rel} inline setLineDash([`).not.toMatch(/setLineDash\s*\(\s*\[/);
      expect(code, `${rel} shadowBlur`).not.toMatch(/shadowBlur/i);
      expect(code, `${rel} #FFFFFF`).not.toMatch(/#ffffff/i);
      expect(code, `${rel} Math.random`).not.toContain('Math.random');
    }
  });
});
