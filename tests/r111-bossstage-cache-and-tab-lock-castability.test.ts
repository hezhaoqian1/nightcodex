import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + BossStage Spy Harness for R111
// Covers: [R110-4][P2], [R110-5][P2], [R110-Play-2][P2]
// =============================================================================

const mockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvas: null as { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null,
  releaseBossStageCtxCalls: [] as unknown[][],
  throwOnReleaseBossStageCtx: false,
  reset() {
    this.loopRunning = false;
    this.gameBooted = false;
    this.nextStageCtx = null;
    this.canvas = null;
    this.releaseBossStageCtxCalls = [];
    this.throwOnReleaseBossStageCtx = false;
  },
}));

vi.mock('phaser', () => ({
  default: {
    CANVAS: 1,
    Scale: {
      FIT: 3,
      CENTER_BOTH: 1,
      Events: {
        RESIZE: 'resize',
      },
    },
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => mockState.nextStageCtx,
          refresh: () => {},
        }),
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
        off: () => {},
        once: () => {},
      };
      public readonly scale = {
        on: () => {},
        off: () => {},
      };
      public readonly game = {
        get isBooted(): boolean {
          return mockState.gameBooted;
        },
        get isRunning(): boolean {
          return mockState.loopRunning;
        },
        get loop(): { readonly running: boolean } {
          return { running: mockState.loopRunning };
        },
        get canvas(): { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null {
          return mockState.canvas;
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
  },
}));

vi.mock('../src/render/bossStage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/bossStage')>();
  const origRelease = actual.releaseBossStageContextCaches as
    | ((ctx?: CanvasRenderingContext2D | null) => void)
    | undefined;
  return {
    ...actual,
    releaseBossStageContextCaches:
      typeof origRelease === 'function'
        ? (...args: [ctx?: CanvasRenderingContext2D | null]) => {
            mockState.releaseBossStageCtxCalls.push(args);
            if (mockState.throwOnReleaseBossStageCtx) {
              throw new Error('simulated releaseBossStageContextCaches failure');
            }
            return origRelease(...args);
          }
        : undefined,
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import {
  drawBossHudBar,
  prewarmBossStageGraphics,
  releaseBossStageContextCaches,
  type BossStageHudView,
} from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Headless Canvas2D & DOM Harness
// =============================================================================

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  charWidthPx: number;
  measureTextCalls: number;
  readonly fillTexts: string[];
  resetCounters(): void;
}

function createSpyCanvas2D(initialCharWidthPx = 10): SpyCanvas2D {
  let charWidthPx = initialCharWidthPx;
  let measureTextCalls = 0;
  const fillTexts: string[] = [];
  const noop = (): void => {};
  const gradStub = { addColorStop: noop };
  const ctx = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    font: '600 12px sans-serif',
    fillStyle: '#111827',
    strokeStyle: '#111827',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    strokeText: noop,
    fillText(text: string) {
      fillTexts.push(text);
    },
    measureText(text: string) {
      measureTextCalls += 1;
      return { width: text.length * charWidthPx };
    },
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    get charWidthPx() {
      return charWidthPx;
    },
    set charWidthPx(v: number) {
      charWidthPx = v;
    },
    get measureTextCalls() {
      return measureTextCalls;
    },
    fillTexts,
    resetCounters() {
      measureTextCalls = 0;
      fillTexts.length = 0;
    },
  };
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public textContent = '';
  public title = '';
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public hidden = false;
  public canvasSpy: SpyCanvas2D | null = null;
  private _width = 0;
  private _height = 0;
  private _className = '';
  public readonly dataset: Record<string, string | undefined> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get width(): number {
    return this._width;
  }

  public set width(v: number) {
    this._width = v;
  }

  public get height(): number {
    return this._height;
  }

  public set height(v: number) {
    this._height = v;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public readonly classList = {
    contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    add: (...classes: string[]) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const c of classes) set.add(c);
      this._className = [...set].join(' ');
    },
    remove: (...classes: string[]) => {
      const rem = new Set(classes);
      this._className = this._className
        .split(/\s+/)
        .filter((c) => c && !rem.has(c))
        .join(' ');
    },
    toggle: (cls: string, force?: boolean) => {
      const has = this.classList.contains(cls);
      const next = force ?? !has;
      if (next) this.classList.add(cls);
      else this.classList.remove(cls);
      return next;
    },
  };

  public getContext(kind?: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }
  public blur(): void {}
  public focus(): void {}
  public append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  public appendChild<T extends FakeEl>(node: T): T {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this._className = value;
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  public dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) child.findAllByClass(cls, out);
    return out;
  }
  public findByClass(cls: string): FakeEl | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

interface ExploreSceneR111Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  usingDirectGameCanvas: boolean;
  stageDirty: boolean;
  reducedMotion: boolean;
  pendingGpuWarmupStage: number;
  gpuWarmupCanvas: FakeEl | null;
  gpuWarmupReleaseFrames: number;
  audio: { playCue?: (id: string, opts?: unknown) => void } | null;
  battleEntrance: BattleEntranceDirector;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  isPreview: boolean;
  handleDirectCanvasContextRestored(): void;
  releaseGpuWarmupCanvas(): void;
  teardownResources(disposeAudio: boolean): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  cycleBattleTarget(preserveSameFrameGuard?: boolean): void;
  selectBattleTarget(targetIndex: number): void;
  refreshViewModel(): void;
  create(): void;
  dispose(): void;
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origNode = (globalThis as { Node?: unknown }).Node;
const origElement = (globalThis as { Element?: unknown }).Element;
const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

function installGlobals(search = '?new=1&seed=3'): void {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search },
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { document?: unknown }).document = {
    body: new FakeEl('body'),
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { Node?: unknown }).Node = FakeEl;
  (globalThis as { Element?: unknown }).Element = FakeEl;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
  (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;
}

function restoreGlobals(): void {
  if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = origWindow;
  if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = origDocument;
  if (origNode === undefined) delete (globalThis as { Node?: unknown }).Node;
  else (globalThis as { Node?: unknown }).Node = origNode;
  if (origElement === undefined) delete (globalThis as { Element?: unknown }).Element;
  else (globalThis as { Element?: unknown }).Element = origElement;
  if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
  if (origHTMLButtonElement === undefined) {
    delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  } else {
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
  }
  if (origHTMLCanvasElement === undefined) {
    delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
  } else {
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = origHTMLCanvasElement;
  }
}

afterEach(() => {
  mockState.reset();
  restoreGlobals();
  if (typeof releaseBossStageContextCaches === 'function') {
    releaseBossStageContextCaches();
  }
});

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(
  code: string,
  opts?: { readonly key?: string; readonly repeat?: boolean; readonly shiftKey?: boolean },
): KeyboardEvent {
  return {
    code,
    key: opts?.key ?? code,
    repeat: opts?.repeat === true,
    shiftKey: opts?.shiftKey === true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  } as unknown as KeyboardEvent;
}

function makeTruncatingBossStageView(): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '终层渊主',
    clan: 'corrode',
    element: 'water',
    phase: 2,
    maxPhases: 3,
    phaseTitle: '二阶·毒雾裂界',
    hp: 160,
    maxHp: 300,
    shield: 12,
    weakness: 1,
    effectiveHostility: 45,
    enrageStacks: 0,
    phaseThresholdsBp: [6500, 3000],
    intentSummary: '赤瘴狙阵蓄力',
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '超长终阶赤瘴裂穹灭魂断脉绝技测试标题超长截断探测',
      element: 'water',
      targetRow: 'back',
      targetSummary: '后排',
      estimatedPower: 42,
      pierceShield: true,
      remainingTurns: 1,
      interruptLabel: '击破护盾 或 清除护卫',
    },
  };
}

function drawBossHudProbe(ctx: CanvasRenderingContext2D): void {
  drawBossHudBar(ctx, makeTruncatingBossStageView(), 1.25, true, 560);
}

function findEncounterApproach(
  seed = 3,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
    rollStarterAffixes: false,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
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
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function makeEnemy(
  template: CreatureInstance,
  overrides: {
    readonly uid: string;
    readonly speciesId: string;
    readonly row: 'front' | 'back';
    readonly hp?: number;
    readonly shield?: number;
    readonly statuses?: CreatureInstance['statuses'];
  },
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  if (!sp) throw new Error(`Unknown species ${overrides.speciesId}`);
  const maxHp = Math.max(overrides.hp ?? 60, sp.baseStats.maxHp);
  return {
    ...template,
    uid: overrides.uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row: overrides.row,
    hp: overrides.hp ?? maxHp,
    maxHp,
    shield: overrides.shield ?? 0,
    weakness: 0,
    statuses: overrides.statuses ?? [],
    skillIds: sp.skillIds,
  };
}

function setupBattleScene(opts?: {
  readonly starterParty?: readonly StarterCreatureSpec[];
  readonly isBoss?: boolean;
  readonly enemiesBuilder?: (template: CreatureInstance) => readonly CreatureInstance[];
  readonly withHud?: boolean;
}): { readonly scene: ExploreSceneR111Access; readonly uiContainer: FakeEl | null } {
  installGlobals();
  const uiContainer = opts?.withHud ? new FakeEl('div') : null;
  const scene = new ExploreScene(
    uiContainer ? { uiContainer: uiContainer as unknown as HTMLElement } : undefined,
  ) as unknown as ExploreSceneR111Access;
  if (uiContainer) {
    scene.create();
  }
  const { preState, triggerDir } = findEncounterApproach(3, opts?.starterParty);
  const preparedPre = opts?.isBoss
    ? {
        ...preState,
        floor: 5,
        dungeon: {
          ...preState.dungeon,
          floorIndex: 5,
          isBossFloor: true,
          encounters: preState.dungeon.encounters.map((e) =>
            !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
          ),
        },
      }
    : preState;
  scene.runState = preparedPre;
  scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
  scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
  expect(scene.runState?.phase).toBe('battle');

  if (opts?.enemiesBuilder && scene.runState?.battle != null) {
    const template = scene.runState.battle.enemies[0]!;
    scene.runState = {
      ...scene.runState,
      battle: {
        ...scene.runState.battle,
        isBoss: opts.isBoss === true,
        enemies: opts.enemiesBuilder(template),
      },
    };
    scene.selectedTargetIndex = 0;
    scene.hasManualTargetSelection = false;
    scene.refreshViewModel();
  }

  scene.onKeyDown(makeKey('Space'));
  scene.update(1016, 16.67);
  expect(scene.battleEntrance.isActive()).toBe(false);
  return { scene, uiContainer };
}

// =============================================================================
// 1. [R110-4][P2]: releaseBossStageContextCaches unit + ExploreScene lifecycle
// =============================================================================

describe('[R110-4][P2] releaseBossStageContextCaches per-context/global eviction & ExploreScene wiring', () => {
  it('evicts both WIDTH_CACHE and TRUNC_CACHE for target ctx only, resets all on null/undefined, and survives hostile inputs', () => {
    expect(typeof releaseBossStageContextCaches).toBe('function');

    const spyA = createSpyCanvas2D(16);
    const spyB = createSpyCanvas2D(16);

    // Cold draw populates both WIDTH_CACHE and TRUNC_CACHE on ctxA and ctxB
    drawBossHudProbe(spyA.ctx);
    drawBossHudProbe(spyB.ctx);
    const aMeasuresWarm = spyA.measureTextCalls;
    const bMeasuresWarm = spyB.measureTextCalls;
    expect(aMeasuresWarm).toBeGreaterThanOrEqual(4);
    expect(bMeasuresWarm).toBeGreaterThanOrEqual(4);
    const truncA10 = spyA.fillTexts.find((t) => t.endsWith('…'));
    const truncB10 = spyB.fillTexts.find((t) => t.endsWith('…'));
    expect(truncA10).toBeDefined();
    expect(truncB10).toBeDefined();

    // Mutate charWidthPx so any cache MISS yields a shorter truncated string, while cache HIT stays identical
    spyA.charWidthPx = 32;
    spyB.charWidthPx = 32;
    spyA.fillTexts.length = 0;
    spyB.fillTexts.length = 0;

    // Warm draw before release: zero new measureText calls & cached TRUNC_CACHE strings preserved
    drawBossHudProbe(spyA.ctx);
    drawBossHudProbe(spyB.ctx);
    expect(spyA.measureTextCalls).toBe(aMeasuresWarm);
    expect(spyB.measureTextCalls).toBe(bMeasuresWarm);
    expect(spyA.fillTexts.find((t) => t.endsWith('…'))).toBe(truncA10);
    expect(spyB.fillTexts.find((t) => t.endsWith('…'))).toBe(truncB10);

    // Per-context release evicts ONLY ctxA (both WIDTH_CACHE and TRUNC_CACHE); ctxB remains warm
    spyA.fillTexts.length = 0;
    spyB.fillTexts.length = 0;
    releaseBossStageContextCaches(spyA.ctx);
    drawBossHudProbe(spyA.ctx);
    drawBossHudProbe(spyB.ctx);
    expect(spyA.measureTextCalls).toBeGreaterThan(aMeasuresWarm);
    const truncA28 = spyA.fillTexts.find((t) => t.endsWith('…'));
    expect(truncA28).toBeDefined();
    expect(truncA28!.length).toBeLessThan(truncA10!.length);
    expect(spyB.measureTextCalls).toBe(bMeasuresWarm);
    expect(spyB.fillTexts.find((t) => t.endsWith('…'))).toBe(truncB10);

    // Global release (undefined) evicts ctxB as well (both WIDTH_CACHE and TRUNC_CACHE)
    spyB.fillTexts.length = 0;
    releaseBossStageContextCaches();
    drawBossHudProbe(spyB.ctx);
    expect(spyB.measureTextCalls).toBeGreaterThan(bMeasuresWarm);
    const truncB28 = spyB.fillTexts.find((t) => t.endsWith('…'));
    expect(truncB28).toBeDefined();
    expect(truncB28!.length).toBeLessThan(truncB10!.length);

    // Global release (null) evicts ctxB again
    const bMeasuresAfterUndef = spyB.measureTextCalls;
    releaseBossStageContextCaches(null);
    drawBossHudProbe(spyB.ctx);
    expect(spyB.measureTextCalls).toBeGreaterThan(bMeasuresAfterUndef);

    // Hostile / primitive / revoked proxy arguments never throw
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    expect(() => releaseBossStageContextCaches(undefined)).not.toThrow();
    expect(() => releaseBossStageContextCaches(null)).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches(42 as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches('bad-ctx' as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches(Symbol('bad') as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches(revocable.proxy as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
  });

  it('prewarmBossStageGraphics releases both WIDTH_CACHE and TRUNC_CACHE on the warmup ctx in finally', () => {
    const warmSpy = createSpyCanvas2D(16);
    drawBossHudProbe(warmSpy.ctx);
    const warmTrunc10 = warmSpy.fillTexts.find((t) => t.endsWith('…'));
    expect(warmTrunc10).toBeDefined();

    prewarmBossStageGraphics(warmSpy.ctx, VIEWPORT.width, VIEWPORT.height, 0);

    // After prewarm finishes, TRUNC_CACHE for warmSpy.ctx must also be evicted
    warmSpy.charWidthPx = 32;
    warmSpy.resetCounters();
    drawBossHudProbe(warmSpy.ctx);
    expect(warmSpy.measureTextCalls).toBeGreaterThanOrEqual(4);
    const warmTrunc28 = warmSpy.fillTexts.find((t) => t.endsWith('…'));
    expect(warmTrunc28).toBeDefined();
    expect(warmTrunc28!.length).toBeLessThan(warmTrunc10!.length);
  });

  it('calls releaseBossStageContextCaches(restoredCtx) on handleDirectCanvasContextRestored with sibling preservation, null-ctx guard, and fault isolation', () => {
    installGlobals('?new=1&seed=11101');
    const stageSpy = createSpyCanvas2D(10);
    const siblingSpy = createSpyCanvas2D(10);
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR111Access;
    scene.create();

    try {
      drawBossHudProbe(stageSpy.ctx);
      drawBossHudProbe(siblingSpy.ctx);
      const stageWarm = stageSpy.measureTextCalls;
      const siblingWarm = siblingSpy.measureTextCalls;

      // Per-ctx eviction on contextrestored
      mockState.releaseBossStageCtxCalls = [];
      access.usingDirectGameCanvas = true;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(mockState.releaseBossStageCtxCalls).toContainEqual([stageSpy.ctx]);
      expect(mockState.releaseBossStageCtxCalls).not.toContainEqual([]);

      drawBossHudProbe(stageSpy.ctx);
      drawBossHudProbe(siblingSpy.ctx);
      expect(stageSpy.measureTextCalls).toBeGreaterThan(stageWarm);
      expect(siblingSpy.measureTextCalls).toBe(siblingWarm);

      // Fault isolation: throwing releaseBossStageContextCaches must not block stageDirty=true
      mockState.releaseBossStageCtxCalls = [];
      mockState.throwOnReleaseBossStageCtx = true;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(mockState.releaseBossStageCtxCalls).toContainEqual([stageSpy.ctx]);
      expect(access.stageDirty).toBe(true);
      mockState.throwOnReleaseBossStageCtx = false;

      // Null stageCtx must NOT call global releaseBossStageContextCaches (preserves siblingCtx)
      mockState.releaseBossStageCtxCalls = [];
      access.stageCtx = null;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(mockState.releaseBossStageCtxCalls).toEqual([]);
      expect(access.stageDirty).toBe(true);
      drawBossHudProbe(siblingSpy.ctx);
      expect(siblingSpy.measureTextCalls).toBe(siblingWarm);
    } finally {
      mockState.throwOnReleaseBossStageCtx = false;
      scene.dispose();
    }
  });

  it('calls releaseBossStageContextCaches(warmCtx) on releaseGpuWarmupCanvas and global releaseBossStageContextCaches() on teardownResources(false/true)', () => {
    installGlobals('?new=1&seed=11102');
    const stageSpy = createSpyCanvas2D(10);
    const siblingSpy = createSpyCanvas2D(10);
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR111Access;
    scene.create();

    drawBossHudProbe(siblingSpy.ctx);
    const siblingWarm = siblingSpy.measureTextCalls;

    // 1. releaseGpuWarmupCanvas evicts ONLY warmCtx and isolates thrown errors while still zeroing canvas
    const warmCanvas = new FakeEl('canvas');
    warmCanvas.width = 640;
    warmCanvas.height = 360;
    const warmCtx = warmCanvas.getContext('2d')!;
    const warmSpy = warmCanvas.canvasSpy!;
    drawBossHudProbe(warmCtx);
    const warmBefore = warmSpy.measureTextCalls;

    access.gpuWarmupCanvas = warmCanvas;
    access.gpuWarmupReleaseFrames = 2;
    mockState.releaseBossStageCtxCalls = [];
    expect(() => access.releaseGpuWarmupCanvas()).not.toThrow();
    expect(mockState.releaseBossStageCtxCalls).toEqual([[warmCtx]]);
    expect(warmCanvas.width).toBe(0);
    expect(warmCanvas.height).toBe(0);

    drawBossHudProbe(warmCtx);
    drawBossHudProbe(siblingSpy.ctx);
    expect(warmSpy.measureTextCalls).toBeGreaterThan(warmBefore);
    expect(siblingSpy.measureTextCalls).toBe(siblingWarm);

    // Fault isolation in releaseGpuWarmupCanvas
    const warmCanvas2 = new FakeEl('canvas');
    warmCanvas2.width = 640;
    warmCanvas2.height = 360;
    const warmCtx2 = warmCanvas2.getContext('2d')!;
    access.gpuWarmupCanvas = warmCanvas2;
    mockState.releaseBossStageCtxCalls = [];
    mockState.throwOnReleaseBossStageCtx = true;
    expect(() => access.releaseGpuWarmupCanvas()).not.toThrow();
    expect(mockState.releaseBossStageCtxCalls).toEqual([[warmCtx2]]);
    expect(warmCanvas2.width).toBe(0);
    expect(warmCanvas2.height).toBe(0);
    mockState.throwOnReleaseBossStageCtx = false;

    // 2. Main teardownResources(false) calls global releaseBossStageContextCaches()
    mockState.releaseBossStageCtxCalls = [];
    access.teardownResources(false);
    expect(mockState.releaseBossStageCtxCalls).toContainEqual([]);
    drawBossHudProbe(siblingSpy.ctx);
    expect(siblingSpy.measureTextCalls).toBeGreaterThan(siblingWarm);

    // 3. Post-SHUTDOWN teardownResources(true) also calls global releaseBossStageContextCaches() with fault isolation
    mockState.releaseBossStageCtxCalls = [];
    mockState.throwOnReleaseBossStageCtx = true;
    expect(() => access.teardownResources(true)).not.toThrow();
    expect(mockState.releaseBossStageCtxCalls).toEqual([[]]);
    mockState.throwOnReleaseBossStageCtx = false;
  });
});

// =============================================================================
// 2. [R110-5][P2]: hasAutoBackRowSnipeDivergence castability & [J]/[K]/[L] guard
// =============================================================================

describe('[R110-5][P2] hasAutoBackRowSnipeDivergence castability & [J]/[K]/[L] slot guard', () => {
  it('cycles straight to back guard on 1st [Tab] when back-row snipe skill lacks charge (aligning with Boss coach "先按 [Tab] 切至护卫"), and locks front Boss once charge is sufficient', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_bamboo' }, // [J] echo_flute (any, none), [K] uni_jade_bolt (back, charge:1)
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 180, shield: 0 }),
        makeEnemy(tpl, { uid: 'guard_back', speciesId: 'corrode_rust', row: 'back', hp: 60, shield: 0 }),
      ],
    });
    try {
      const b = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, charge: 0 } : m,
          ),
        },
        battle: {
          ...b,
          isBoss: true,
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid: 'boss_front',
            phase: 1,
            maxPhases: 3,
            phaseThresholdsBp: [6500, 3000],
            turnsSinceCharge: 0,
            summonCount: 1,
            charge: {
              ultimateId: 'fume_snipe_barrage',
              element: 'water',
              targetRow: 'back',
              basePower: 30,
              pierceShield: false,
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['clear_adds'],
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
            },
          },
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      // Coach explicitly says "先按 [Tab] 切至护卫" because [K] uni_jade_bolt is uncastable at 0 charge
      const hint = resolveBossBattleTacticalHint(
        scene.runState!,
        scene.currentVm,
        CONTENT_PACK,
        false,
      );
      expect(hint).not.toBeNull();
      expect(hint!.text).toContain('先按 [Tab] 切至护卫');

      // 1st [Tab] MUST cycle directly 0 -> 1 (guard), NOT stay locked on front Boss 0!
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');

      // Now grant charge = 1 and reset to unlocked front Boss: [K] uni_jade_bolt IS castable -> 1st [Tab] locks front Boss 0!
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, charge: 1 } : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('cycles straight to guard on 1st [Tab] when back-row snipe skill is on cooldown (or has corrupted non-finite cooldown), and restores 1st-press lock once cooldown is 0', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' }, // [J] echo_bell (back, none)
        { speciesId: 'corrode_moss' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 160 }),
        makeEnemy(tpl, { uid: 'guard_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
      ],
    });
    try {
      const activeUid = scene.runState!.party.members[0]!.uid;

      // Active cooldown = 2 -> echo_bell uncastable -> 1st [Tab] cycles 0 -> 1
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: { [`${activeUid}:echo_bell`]: 2 },
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Corrupted non-finite cooldown -> fail-closed -> 1st [Tab] cycles 0 -> 1
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: { [`${activeUid}:echo_bell`]: Number.NaN },
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Cooldown expired (0) -> echo_bell castable -> 1st [Tab] locks front Boss 0
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: { [`${activeUid}:echo_bell`]: 0 },
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('checks stack cost (echo_snap requiring >=2 echo stacks on back target) and enforces [J]/[K]/[L] 3-active-slot cap while skipping passives', () => {
    const { scene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, {
          uid: 'boss_front',
          speciesId: 'corrode_abyss',
          row: 'front',
          hp: 160,
          statuses: [{ id: 'echo', stacks: 3, duration: 0 }],
        }),
        makeEnemy(tpl, {
          uid: 'guard_back',
          speciesId: 'corrode_rust',
          row: 'back',
          hp: 60,
          statuses: [],
        }),
      ],
    });
    try {
      // Case A: [J] basic_strike (any), [K] echo_snap (back, target echo >= 2).
      // Back enemy has 0 echo (even though front Boss has 3 echo) -> unlocked echo_snap is NOT castable -> 1st [Tab] cycles 0 -> 1
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, skillIds: ['basic_strike', 'echo_snap'] } : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Case B: Back enemy gains 2 echo stacks -> echo_snap IS castable -> 1st [Tab] locks front Boss 0
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          enemies: scene.runState!.battle!.enemies.map((e, idx) =>
            idx === 1 ? { ...e, statuses: [{ id: 'echo', stacks: 2, duration: 0 }] } : e,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Case C: 4 active skills with back-snipe skill at active slot 3 (outside [J]/[K]/[L]) -> 1st [Tab] cycles 0 -> 1
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, skillIds: ['basic_strike', 'probe_weakness', 'echo_flute', 'echo_bell'] }
              : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Case D: Passive skill (`echo_wind`) before 3 active skills does NOT consume a [J]/[K]/[L] slot ->
      // `echo_bell` occupies [L] (active slot 2) -> 1st [Tab] locks front Boss 0!
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, skillIds: ['echo_wind', 'basic_strike', 'probe_weakness', 'echo_bell'] }
              : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Case E: `seal` stacks on active unit only slow SPD in sim (never silence active skills) ->
      // `echo_bell` remains castable -> 1st [Tab] STILL locks front Boss 0!
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0
              ? {
                  ...m,
                  skillIds: ['echo_bell'],
                  statuses: [{ id: 'seal', stacks: 4, duration: 0 }],
                }
              : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);

      // Case F: [L] slot 2 back-snipe skill (`seal_jade` kit: [J] seal_vine, [K] seal_chisel, [L] uni_jade_bolt)
      // cycles 0 -> 1 at charge=0, and locks 0 at charge=1
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, skillIds: ['seal_vine', 'seal_chisel', 'uni_jade_bolt'], charge: 0, statuses: [] }
              : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);

      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, charge: 1 } : m,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('remains bare-prototype-stub safe for cycleBattleTarget with castable vs uncastable back-snipe skills', () => {
    installGlobals();
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR111Access & {
      clearBufferedBattleEntranceAction: () => void;
      dismissActiveBattleEntranceOnAction: () => void;
      requestStageRedraw: () => void;
      battleTargetLockWhisper?: string | null;
    };
    bareStub.isPreview = false;
    bareStub.clearBufferedBattleEntranceAction = () => {};
    bareStub.dismissActiveBattleEntranceOnAction = () => {};
    bareStub.refreshViewModel = () => {};
    bareStub.requestStageRedraw = () => {};

    // Uncastable uni_jade_bolt (charge=0) -> cycles 0 -> 1 cleanly without setting lock whisper
    bareStub.runState = {
      phase: 'battle',
      battle: {
        isBoss: true,
        enemies: [
          { hp: 100, row: 'front' },
          { hp: 60, row: 'back' },
        ],
      },
      party: {
        activeIndex: 0,
        members: [{ uid: 'u1', hp: 50, charge: 0, skillIds: ['echo_flute', 'uni_jade_bolt'] }],
      },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(1);
    expect(bareStub.battleTargetLockWhisper).toBeNull();

    // Castable echo_bell without optional fields -> locks 0 and sets Boss lock whisper
    bareStub.runState = {
      phase: 'battle',
      battle: {
        isBoss: true,
        enemies: [
          { hp: 100, row: 'front' },
          { hp: 60, row: 'back' },
        ],
      },
      party: {
        activeIndex: 0,
        members: [{ hp: 50, skillIds: ['echo_bell'] }],
      },
    } as unknown as RunState;
    bareStub.selectedTargetIndex = 0;
    bareStub.hasManualTargetSelection = false;
    expect(() => bareStub.cycleBattleTarget()).not.toThrow();
    expect(bareStub.selectedTargetIndex).toBe(0);
    expect(bareStub.hasManualTargetSelection).toBe(true);
    expect(bareStub.battleTargetLockWhisper).toBe('已锁定前排目标（再按 [Tab] 切换护卫）');
  });
});

// =============================================================================
// 3. [R110-Play-2][P2]: Immediate whisper feedback on 1st-press [Tab] front lock
// =============================================================================

describe('[R110-Play-2][P2] Clear, concise non-spammy feedback on 1st-press [Tab] front-row lock', () => {
  it('shows concise whisper "已锁定前排目标（再按 [Tab] 切换护卫）" in HUD on 1st [Tab] lock in Boss battle, clears on 2nd [Tab], and never spams on wrap/repeat/click', () => {
    const { scene, uiContainer } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      withHud: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 160 }),
        makeEnemy(tpl, { uid: 'guard_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
      ],
    });
    try {
      const whisperBar = uiContainer!.findByClass('nc-whisper-bar');
      expect(whisperBar).not.toBeNull();
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');

      // 1st [Tab] locks front Boss and surfaces immediate single-line whisper feedback
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.currentVm.latestEventLine).toBe('已锁定前排目标（再按 [Tab] 切换护卫）');
      expect(whisperBar!.hidden).toBe(false);
      expect(whisperBar!.textContent).toBe('已锁定前排目标（再按 [Tab] 切换护卫）');

      // Key-repeat Tab does nothing and never alters target
      scene.onKeyDown(makeKey('Tab', { repeat: true }));
      expect(scene.selectedTargetIndex).toBe(0);

      // 2nd [Tab] cycles 0 -> 1 (guard) and immediately clears the lock whisper
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');
      expect(whisperBar!.textContent).not.toContain('已锁定前排目标');

      // 3rd [Tab] wraps 1 -> 0 (already manually locked) and does NOT re-trigger the 1st-press lock whisper
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');
    } finally {
      scene.dispose();
    }
  });

  it('shows "已锁定前排目标（再按 [Tab] 切换后排）" in non-boss 2-row battles, clears on battle action, and never triggers on direct click or non-back-snipe units', () => {
    // 1. Non-boss 2-row battle with echo_eave
    const { scene: nonBossScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ],
      isBoss: false,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'front_0', speciesId: 'corrode_rust', row: 'front', hp: 100 }),
        makeEnemy(tpl, { uid: 'back_1', speciesId: 'seal_slip', row: 'back', hp: 60 }),
      ],
    });
    // 2. Direct click (selectBattleTarget) on unlocked front target -> no [Tab] lock whisper
    const { scene: clickScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140 }),
        makeEnemy(tpl, { uid: 'guard_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
      ],
    });
    // 3. Normal front/any unit (corrode_moss) -> 1st [Tab] cycles 0 -> 1 with zero lock whisper
    const { scene: normalScene } = setupBattleScene({
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      isBoss: true,
      enemiesBuilder: (tpl) => [
        makeEnemy(tpl, { uid: 'boss_front', speciesId: 'corrode_abyss', row: 'front', hp: 140 }),
        makeEnemy(tpl, { uid: 'guard_back', speciesId: 'corrode_rust', row: 'back', hp: 60 }),
      ],
    });
    try {
      nonBossScene.onKeyDown(makeKey('Tab'));
      expect(nonBossScene.selectedTargetIndex).toBe(0);
      expect(nonBossScene.hasManualTargetSelection).toBe(true);
      expect(nonBossScene.currentVm.latestEventLine).toBe('已锁定前排目标（再按 [Tab] 切换后排）');

      // Executing [J] attack immediately clears the lock whisper
      nonBossScene.onKeyDown(makeKey('KeyJ'));
      expect(nonBossScene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');

      // Direct click locks index 0 WITHOUT showing the [Tab] lock whisper
      clickScene.selectBattleTarget(0);
      expect(clickScene.selectedTargetIndex).toBe(0);
      expect(clickScene.hasManualTargetSelection).toBe(true);
      expect(clickScene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');

      // Normal unit cycles 0 -> 1 WITHOUT lock whisper
      normalScene.onKeyDown(makeKey('Tab'));
      expect(normalScene.selectedTargetIndex).toBe(1);
      expect(normalScene.currentVm.latestEventLine ?? '').not.toContain('已锁定前排目标');
    } finally {
      nonBossScene.dispose();
      clickScene.dispose();
      normalScene.dispose();
    }
  });
});

// =============================================================================
// 4. Protected Anchors & Static Redline Guard
// =============================================================================

describe('R111 static redline & ExploreScene protected anchors guard', () => {
  it('preserves every ExploreScene protected anchor and enforces zero redline violations across touched files', () => {
    const bossStageSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/render/bossStage.ts'),
      'utf8',
    );
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    const suppressRe = new RegExp(`@ts-${'ignore'}|@ts-${'expect-error'}|eslint-${'disable'}`);
    const pureHexRe = new RegExp(`#(?:f{3}|f{6}|0{3}|0{6})\\b`, 'i');
    const mathRandomRe = new RegExp(`\\bMath\\.${'random'}\\s*\\(`);
    const shadowBlurAssignRe = new RegExp(`\\bshadow${'Blur'}\\s*=`);

    const bossStageCodeWithoutComments = bossStageSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(
      bossStageCodeWithoutComments,
      'src/render/bossStage.ts code must not contain pure white/black hex',
    ).not.toMatch(pureHexRe);

    for (const [name, src] of [
      ['src/render/bossStage.ts', bossStageSrc],
      ['src/scenes/ExploreScene.ts', sceneSrc],
      ['tests/r111-bossstage-cache-and-tab-lock-castability.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurAssignRe);
      if (name !== 'src/render/bossStage.ts') {
        expect(src, `${name} must not contain pure white/black hex`).not.toMatch(pureHexRe);
      }
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
    }

    // Protected ExploreScene anchors
    expect(sceneSrc.match(/(?<!\bslot)\.width\s*=\s*0\b/g) ?? []).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height\s*=\s*0\b/g) ?? []).toHaveLength(1);
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('chronicleModal?.destroy()');
  });
});
