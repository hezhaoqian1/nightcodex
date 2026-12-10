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
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import {
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  getEmblemCacheStats,
} from '../src/render/emblems';
import { PALETTE, withAlpha } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import * as exploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SanctuaryNode,
  type VaultNode,
} from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, EnemyIntentView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas2D Harness (supports minimal-mock omissions & throwing clip)
// =============================================================================

interface RecordedFill {
  readonly fillStyle: string;
  readonly globalAlpha: number;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

interface CanvasRecorderOptions {
  readonly omitEllipse?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly omitRect?: boolean;
  readonly omitClip?: boolean;
  readonly throwOnClip?: boolean;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFill[];
  readonly strokes: RecordedStroke[];
  readonly ellipseCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly arcCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly nonFinite: string[];
  readonly beginPathCount: () => number;
  readonly quadraticCurveToCount: () => number;
  readonly saveDepth: () => number;
  readonly maxShadowBlur: () => number;
  readonly reset: () => void;
}

function createCanvasRecorder(options?: CanvasRecorderOptions): CanvasRecorder {
  const fills: RecordedFill[] = [];
  const strokes: RecordedStroke[] = [];
  const ellipseCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }> = [];
  const arcCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }> = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let beginPaths = 0;
  let quadCurves = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha = 1;
  let shadowBlur = 0;
  let maxShadow = 0;
  let lineDash: number[] = [];
  let currentPathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const stack: Array<{ readonly alpha: number; readonly dash: number[] }> = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFinite.push(`${op}:${String(v)}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '600 12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({ alpha: globalAlpha, dash: [...lineDash] });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        globalAlpha = prev.alpha;
        lineDash = prev.dash;
      }
    },
    setTransform() {},
    resetTransform() {},
    translate(x: number, y: number) {
      check('translate', [x, y]);
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
    },
    beginPath() {
      beginPaths += 1;
      currentPathPoints = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      currentPathPoints.push({ x, y });
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      currentPathPoints.push({ x, y });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      check('arc', [x, y, r, start, end]);
      arcCalls.push({ cx: x, cy: y, r, start, end });
    },
    fill() {
      fills.push({
        fillStyle,
        globalAlpha,
        pathPoints: [...currentPathPoints],
      });
    },
    stroke() {
      strokes.push({
        strokeStyle,
        lineWidth,
        globalAlpha,
        pathPoints: [...currentPathPoints],
      });
    },
    fillText(_text: string, x: number, y: number) {
      check('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      check('strokeText', [x, y]);
    },
    measureText(text: string) {
      return { width: String(text).length * 7.5 };
    },
    drawImage() {},
    setLineDash(segments: number[]) {
      lineDash = Array.isArray(segments) ? [...segments] : [];
    },
    getLineDash() {
      return [...lineDash];
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      check('createLinearGradient', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number, _color: string) {
          check('linearStop', [offset]);
        },
      };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      check('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return {
        addColorStop(offset: number, _color: string) {
          check('radialStop', [offset]);
        },
      };
    },
  };

  if (options?.omitEllipse !== true) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      check('ellipse', [x, y, rx, ry, rot, start, end]);
      ellipseCalls.push({ cx: x, cy: y, rx, ry, start, end });
    };
  }

  if (options?.omitQuadraticCurveTo !== true) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
      quadCurves += 1;
      currentPathPoints.push({ x, y });
    };
  }

  if (options?.omitRect !== true) {
    ctxObj.rect = (x: number, y: number, w: number, h: number) => {
      check('rect', [x, y, w, h]);
    };
  }

  if (options?.omitClip !== true) {
    ctxObj.clip = () => {
      if (options?.throwOnClip === true) {
        throw new Error('Synthetic ctx.clip failure');
      }
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    ellipseCalls,
    arcCalls,
    nonFinite,
    beginPathCount: () => beginPaths,
    quadraticCurveToCount: () => quadCurves,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
    reset: () => {
      fills.length = 0;
      strokes.length = 0;
      ellipseCalls.length = 0;
      arcCalls.length = 0;
      nonFinite.length = 0;
      beginPaths = 0;
      quadCurves = 0;
    },
  };
}

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public recorder: CanvasRecorder | null = null;

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public readonly classList = {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false,
  };

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {}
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
  public focus(): void {}
  public blur(): void {}
  public contains(other: unknown): boolean {
    return other === this || this.children.some((c) => c.contains(other));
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
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      toJSON: () => ({}),
    };
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.recorder === null) {
      this.recorder = createCanvasRecorder();
    }
    return this.recorder.ctx;
  }
}

class FakeOffscreenCanvas {
  public width: number;
  public height: number;
  public recorder: CanvasRecorder | null = null;

  public constructor(width = 0, height = 0) {
    this.width = width;
    this.height = height;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.recorder === null) {
      this.recorder = createCanvasRecorder();
    }
    return this.recorder.ctx;
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'OffscreenCanvas',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(search = '?new=1&seed=94001'): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const doc = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    value: FakeOffscreenCanvas,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const [k, desc] of prev.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

interface SceneAuditAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  cachedEncounterSpritesRunState: RunState | null;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  settlementOverlay: unknown;
  handleSceneShutdown: () => void;
  handleSceneDestroy: () => void;
  collectVisibleEncounterSprites(vm: UiViewModel): readonly {
    readonly id: string;
    readonly speciesId: string;
    readonly pos: { readonly x: number; readonly y: number };
  }[];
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
  drawResolvedRemnants(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
  ): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: EnemyIntentView | null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility?: number,
  ): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  renderSettlementStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
    entrance?: null,
  ): void;
  dispose(): void;
}

function makeUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u_audit',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 72,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    spd: 12,
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function makeBattleView(overrides?: Partial<BattleView>): BattleView {
  const base = createPreviewViewModelSource('battle').getSnapshot().battle!;
  const allyFront = makeUnit({ instanceId: 'ally_front', side: 'ally', row: 'front', hp: 80, maxHp: 100 });
  const foeFront = makeUnit({
    instanceId: 'foe_front',
    speciesId: 'ember_candle',
    name: '残烛兽',
    clan: 'ember',
    element: 'fire',
    side: 'foe',
    row: 'front',
    hp: 65,
    maxHp: 100,
    shield: 20,
    clanTelemetry: {
      corrodeStacks: 2,
      corrodeDefShred: 2,
      corrodeEotDamage: 28,
      sealStacks: 0,
      sealSlow: 0,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 0,
      emberBonusPct: 0,
    },
  });
  return {
    ...base,
    isBoss: false,
    bossStage: undefined,
    allies: [allyFront],
    foes: [foeFront],
    ...overrides,
  };
}

function makeTenByTenDungeon(): { readonly run: RunState; readonly dungeon: DungeonFloor } {
  const run = createRun(94002, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const width = 10;
  const height = 10;
  const visible = new Array<boolean>(width * height).fill(false);
  const explored = new Array<boolean>(width * height).fill(false);
  // Only (9, 0) [idx 9] and (0, 1) [idx 10] are visible & explored.
  // Row-wrap OOB coords { x: -1, y: 1 } -> 1*10 + (-1) = 9, and { x: 10, y: 0 } -> 0*10 + 10 = 10!
  visible[9] = true;
  explored[9] = true;
  visible[10] = true;
  explored[10] = true;

  const dungeon: DungeonFloor = {
    ...run.dungeon,
    width,
    height,
    tiles: new Array(width * height).fill('floor'),
    visible,
    explored,
    encounters: [],
    sanctuaries: [],
    vaults: [],
  };
  return { run, dungeon };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
  disposeCreatureCaches();
  disposeEmblemCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. Finding 561be664 [P1-1] & mon-core [03:22]: Wire disposeEmblemCaches()
// =============================================================================

describe('Audit Closure #1 (561be664 [P1-1]): ExploreScene.teardownResources() disposes emblem caches on both branches', () => {
  it('clears emblem bitmap cache on main teardown (cleanedUp=false) AND re-entrant destroy teardown (cleanedUp=true, disposeAudio=true)', () => {
    activeDom = installFakeDom('?new=1&seed=94101');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      disposeEmblemCaches();
      expect(getEmblemCacheStats().size).toBe(0);

      // Populate emblem caches through ExploreScene's enemy status plate rendering
      const rec = createCanvasRecorder();
      const foe = makeUnit({ side: 'foe', clan: 'ember', element: 'fire', hp: 60, maxHp: 90, shield: 12 });
      access.drawEnemyStatusPlate(rec.ctx, foe, null, 0, 10, false, 0);
      expect(getEmblemCacheStats().size).toBeGreaterThan(0);
      expect(getEmblemCacheStats().bytes).toBeGreaterThan(0);

      // Branch A: main teardown path (cleanedUp === false via SHUTDOWN -> teardownResources(false))
      access.handleSceneShutdown();
      expect(getEmblemCacheStats().size).toBe(0);
      expect(getEmblemCacheStats().bytes).toBe(0);

      // Re-populate emblem caches while cleanedUp === true
      drawClanEmblem(rec.ctx, 'echo', 24, 24, 16);
      drawElementEmblem(rec.ctx, 'metal', 48, 24, 16);
      expect(getEmblemCacheStats().size).toBeGreaterThan(0);
      expect(getEmblemCacheStats().bytes).toBeGreaterThan(0);

      // Branch B: re-entrant destroy teardown path (cleanedUp === true, disposeAudio === true)
      access.handleSceneDestroy();
      expect(getEmblemCacheStats().size).toBe(0);
      expect(getEmblemCacheStats().bytes).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Finding e5e503bf [P1-4]: Grid-Bounds & Array.isArray(visible/explored) Guards
// =============================================================================

describe('Audit Closure #2 (e5e503bf [P1-4]): Grid-bounds & visible/explored array guards across 4 explore methods', () => {
  const metrics = { tileSize: 48, originX: 40, originY: 40 } as const;

  it('rejects row-wrap OOB coordinates ({ x: -1, y: 1 } aliasing idx 9 and { x: 10, y: 0 } aliasing idx 10) while still rendering valid in-bounds entries', () => {
    activeDom = installFakeDom('?new=1&seed=94102');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const { run, dungeon } = makeTenByTenDungeon();

      const oobEncounters: EncounterNode[] = [
        {
          id: 'enc_oob_neg_x',
          speciesId: 'echo_eave',
          pos: { x: -1, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_oob_high_x',
          speciesId: 'corrode_moss',
          pos: { x: 10, y: 0 },
          tier: 'elite',
          aiState: 'chasing',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_oob_float',
          speciesId: 'ember_candle',
          pos: { x: 9.2, y: 0 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
      ];
      const oobSanctuaries: SanctuaryNode[] = [
        { id: 'sanc_oob_neg', pos: { x: -1, y: 1 }, used: false },
        { id: 'sanc_oob_high', pos: { x: 10, y: 0 }, used: true },
      ];
      const oobVaults: VaultNode[] = [
        { id: 'vault_oob_neg', pos: { x: -1, y: 1 }, opened: false, alertRadius: 3 },
        { id: 'vault_oob_high', pos: { x: 10, y: 0 }, opened: true, alertRadius: 3 },
      ];
      const oobResolved: EncounterNode[] = [
        {
          id: 'rem_oob_neg',
          speciesId: 'seal_stele',
          pos: { x: -1, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: true,
        },
        {
          id: 'rem_oob_high',
          speciesId: 'seal_stele',
          pos: { x: 10, y: 0 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 3,
          resolved: true,
        },
      ];

      // (a) collectVisibleEncounterSprites
      const encDungeon: DungeonFloor = { ...dungeon, encounters: oobEncounters };
      access.runState = { ...run, dungeon: encDungeon };
      access.cachedEncounterSpritesRunState = null;
      expect(access.collectVisibleEncounterSprites(access.currentVm)).toHaveLength(0);

      // Positive control for collectVisibleEncounterSprites
      const validEncDungeon: DungeonFloor = {
        ...dungeon,
        encounters: [
          ...oobEncounters,
          {
            id: 'enc_valid_9_0',
            speciesId: 'echo_eave',
            pos: { x: 9, y: 0 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      };
      access.runState = {
        ...run,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        dungeon: validEncDungeon,
      };
      access.cachedEncounterSpritesRunState = null;
      const validSprites = access.collectVisibleEncounterSprites(access.currentVm);
      expect(validSprites).toHaveLength(1);
      expect(validSprites[0]!.id).toBe('enc_valid_9_0');

      // (b) drawSanctuaryHearths
      const sancRec = createCanvasRecorder();
      access.drawSanctuaryHearths(sancRec.ctx, { ...dungeon, sanctuaries: oobSanctuaries }, metrics, 0.5);
      expect(sancRec.fills).toHaveLength(0);
      expect(sancRec.strokes).toHaveLength(0);
      expect(sancRec.saveDepth()).toBe(0);

      // Positive control for drawSanctuaryHearths
      access.drawSanctuaryHearths(
        sancRec.ctx,
        { ...dungeon, sanctuaries: [{ id: 'sanc_ok', pos: { x: 9, y: 0 }, used: false }] },
        metrics,
        0.5,
      );
      expect(sancRec.strokes.length).toBeGreaterThan(0);
      expect(sancRec.saveDepth()).toBe(0);

      // (c) drawVaultLandmark
      const vaultRec = createCanvasRecorder();
      access.drawVaultLandmark(vaultRec.ctx, { ...dungeon, vaults: oobVaults }, metrics, 0.5);
      expect(vaultRec.fills).toHaveLength(0);
      expect(vaultRec.strokes).toHaveLength(0);
      expect(vaultRec.saveDepth()).toBe(0);

      // Positive control for drawVaultLandmark
      access.drawVaultLandmark(
        vaultRec.ctx,
        { ...dungeon, vaults: [{ id: 'vault_ok', pos: { x: 9, y: 0 }, opened: false, alertRadius: 3 }] },
        metrics,
        0.5,
      );
      expect(vaultRec.fills.length).toBeGreaterThan(0);
      expect(vaultRec.saveDepth()).toBe(0);

      // (d) drawResolvedRemnants
      const remRec = createCanvasRecorder();
      access.drawResolvedRemnants(remRec.ctx, { ...dungeon, encounters: oobResolved }, metrics);
      expect(remRec.fills).toHaveLength(0);
      expect(remRec.strokes).toHaveLength(0);
      expect(remRec.saveDepth()).toBe(0);

      // Positive control for drawResolvedRemnants
      access.drawResolvedRemnants(
        remRec.ctx,
        {
          ...dungeon,
          encounters: [
            {
              id: 'rem_ok',
              speciesId: 'seal_stele',
              pos: { x: 9, y: 0 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: true,
            },
          ],
        },
        metrics,
      );
      expect(remRec.strokes.length).toBeGreaterThan(0);
      expect(remRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('never throws TypeError when dungeon.visible or dungeon.explored is missing or non-array across all 4 methods', () => {
    activeDom = installFakeDom('?new=1&seed=94103');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const { run, dungeon } = makeTenByTenDungeon();
      const populatedDungeon: DungeonFloor = {
        ...dungeon,
        encounters: [
          {
            id: 'enc_live',
            speciesId: 'echo_eave',
            pos: { x: 9, y: 0 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
          {
            id: 'enc_dead',
            speciesId: 'corrode_moss',
            pos: { x: 9, y: 0 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: true,
          },
        ],
        sanctuaries: [{ id: 'sanc_1', pos: { x: 9, y: 0 }, used: false }],
        vaults: [{ id: 'vault_1', pos: { x: 9, y: 0 }, opened: false, alertRadius: 3 }],
      };

      const badMaskPairs: Array<{ readonly visible: unknown; readonly explored: unknown }> = [
        { visible: undefined, explored: undefined },
        { visible: null, explored: null },
        { visible: {}, explored: 42 },
        { visible: dungeon.visible, explored: undefined },
        { visible: undefined, explored: dungeon.explored },
      ];

      for (const pair of badMaskPairs) {
        const malformed: DungeonFloor = {
          ...populatedDungeon,
          visible: pair.visible as boolean[],
          explored: pair.explored as boolean[],
        };
        const rec = createCanvasRecorder();
        access.runState = { ...run, dungeon: malformed };
        access.cachedEncounterSpritesRunState = null;

        expect(() => {
          access.collectVisibleEncounterSprites(access.currentVm);
          access.drawSanctuaryHearths(rec.ctx, malformed, metrics, 0.4);
          access.drawVaultLandmark(rec.ctx, malformed, metrics, 0.4);
          access.drawResolvedRemnants(rec.ctx, malformed, metrics);
        }).not.toThrow();
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Finding e5e503bf [P2-1]: Minimal-Mock & document.createElement Hardening
// =============================================================================

describe('Audit Closure #3 (e5e503bf [P2-1]): Minimal-mock quadraticCurveTo/rect/clip & document.createElement guards', () => {
  it('degrades traceRoundedRect cleanly via lineTo chamfer corners when ctx.quadraticCurveTo is absent, keeping curves when present', () => {
    activeDom = installFakeDom('?new=1&seed=94104');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const battle = makeBattleView();
      const foe = battle.foes[0]!;
      access.settlementOverlay = null;
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';

      const noQuadRec = createCanvasRecorder({ omitQuadraticCurveTo: true });
      expect(() => {
        access.drawEnemyStatusPlate(noQuadRec.ctx, foe, null, 1, 14, true, 4);
        access.drawFixedTurnOrderRail(noQuadRec.ctx, battle, foe, false);
        access.renderSettlementStage(
          noQuadRec.ctx,
          { ...access.currentVm, phase: 'victory' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).not.toThrow();
      expect(noQuadRec.saveDepth()).toBe(0);
      expect(noQuadRec.nonFinite).toEqual([]);
      expect(noQuadRec.fills.length).toBeGreaterThan(0);
      expect(noQuadRec.strokes.length).toBeGreaterThan(0);

      // Positive control: standard ctx still uses quadraticCurveTo curves identically
      const fullRec = createCanvasRecorder();
      access.drawEnemyStatusPlate(fullRec.ctx, foe, null, 0, 10, false, 0);
      expect(fullRec.quadraticCurveToCount()).toBeGreaterThanOrEqual(4);
      expect(fullRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('never throws or leaks saveDepth in drawEnemyStatusPlate when ctx.rect/ctx.clip are absent or ctx.clip throws', () => {
    activeDom = installFakeDom('?new=1&seed=94105');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const battle = makeBattleView();
      const foe = battle.foes[0]!; // hp=65, shield=20, corrodeEotDamage=28 (hits BOTH clip blocks)

      for (const opts of [
        { omitRect: true, omitClip: true },
        { omitRect: true },
        { omitClip: true },
      ] as const) {
        const rec = createCanvasRecorder(opts);
        expect(() => {
          access.drawEnemyStatusPlate(rec.ctx, foe, null, 0, 12, true, 2);
        }).not.toThrow();
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
      }

      // Throwing ctx.clip must still restore BOTH nested and outer ctx.save() frames (saveDepth === 0)
      const throwClipRec = createCanvasRecorder({ throwOnClip: true });
      let threw = false;
      try {
        access.drawEnemyStatusPlate(throwClipRec.ctx, foe, null, 0, 12, true, 2);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(throwClipRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('guards drawFixedTurnOrderRail and renderSettlementStage when document is null or lacks createElement', () => {
    activeDom = installFakeDom('?new=1&seed=94106');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const battle = makeBattleView();
      const foe = battle.foes[0]!;
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');

      // (a) drawFixedTurnOrderRail: document = null, {}, and { createElement: null }
      for (const badDocument of [null, {}, { createElement: null }] as const) {
        try {
          Object.defineProperty(globalThis, 'document', {
            value: badDocument,
            configurable: true,
            writable: true,
          });
          access.railSpriteCache.clear();

          const rec = createCanvasRecorder();
          expect(() => {
            access.drawFixedTurnOrderRail(rec.ctx, battle, foe, false);
          }).not.toThrow();
          expect(rec.saveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
        } finally {
          if (savedDoc !== undefined) {
            Object.defineProperty(globalThis, 'document', savedDoc);
          }
        }
      }

      // (b) renderSettlementStage: non-null document lacking createElement function
      //     (Note: document = null also skips baking safely in ExploreScene.ts; downstream tiles.ts
      //      is outside this module boundary.)
      for (const badDocument of [{}, { createElement: null }] as const) {
        try {
          Object.defineProperty(globalThis, 'document', {
            value: badDocument,
            configurable: true,
            writable: true,
          });
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          access.settlementOverlay = null;

          const rec = createCanvasRecorder();
          expect(() => {
            access.renderSettlementStage(
              rec.ctx,
              { ...access.currentVm, phase: 'gameover' },
              VIEWPORT.width,
              VIEWPORT.height,
            );
          }).not.toThrow();
          expect(rec.saveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(access.settlementBackdropCanvas).toBeNull();
        } finally {
          if (savedDoc !== undefined) {
            Object.defineProperty(globalThis, 'document', savedDoc);
          }
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Finding 4e573b81 P2-1/P2-2: Safe Ellipse/Arc BeginPath & Angle Guards + Non-Finite HP Parity
// =============================================================================

describe('Audit Closure #4 (4e573b81 P2-1/P2-2): traceEllipseSafe/traceEllipticalArcSafe & drawBattleUnitWithPedestal non-finite HP', () => {
  it('calls ctx.beginPath() before invalid-input early return in traceEllipseSafe & traceEllipticalArcSafe and rejects non-finite start/end angles', () => {
    activeDom = installFakeDom('?new=1&seed=94107');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      // (a) End-to-end stale-path proof via drawBattleUnitWithPedestal with degenerate size=0
      const rec = createCanvasRecorder();
      rec.ctx.beginPath();
      rec.ctx.moveTo(11, 22);
      rec.ctx.lineTo(77, 88);

      const livingAlly = makeUnit({ instanceId: 'ally_zero_sz', side: 'ally', row: 'front', hp: 50 });
      access.drawBattleUnitWithPedestal(rec.ctx, {
        unit: livingAlly,
        slotIndex: 0,
        pos: { x: 420, y: 312 },
        size: 0,
        isFront: true,
      });

      const contactShadowFill = rec.fills.find(
        (f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.42),
      );
      expect(contactShadowFill).toBeDefined();
      // Must NOT repaint the stale (11,22)->(77,88) path!
      expect(contactShadowFill!.pathPoints).toEqual([]);
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      // (b) Direct verification of traceEllipseSafe & traceEllipticalArcSafe invalid inputs & non-finite angles
      const mod = exploreSceneModule as unknown as {
        traceEllipseSafe?: (
          ctx: CanvasRenderingContext2D,
          cx: number,
          cy: number,
          rx: number,
          ry: number,
        ) => void;
        traceEllipticalArcSafe?: (
          ctx: CanvasRenderingContext2D,
          cx: number,
          cy: number,
          rx: number,
          ry: number,
          startAngle: number,
          endAngle: number,
        ) => void;
      };
      expect(typeof mod.traceEllipseSafe).toBe('function');
      expect(typeof mod.traceEllipticalArcSafe).toBe('function');

      for (const omitEllipse of [false, true] as const) {
        const directRec = createCanvasRecorder({ omitEllipse });

        // Invalid ellipse inputs must still call beginPath() so trailing fill() does not repaint stale path
        for (const [cx, cy, rx, ry] of [
          [100, 100, 0, 20],
          [100, 100, 20, -4],
          [Number.NaN, 100, 20, 10],
          [100, Number.POSITIVE_INFINITY, 20, 10],
        ] as const) {
          directRec.ctx.beginPath();
          directRec.ctx.moveTo(11, 22);
          directRec.ctx.lineTo(77, 88);
          mod.traceEllipseSafe!(directRec.ctx, cx, cy, rx, ry);
          directRec.ctx.fill();
          expect(directRec.fills[directRec.fills.length - 1]!.pathPoints).toEqual([]);
        }

        // Invalid arc angles & radii must call beginPath(), never pass NaN/Infinity to ellipse/arc, and clear stale path
        for (const [cx, cy, rx, ry, sA, eA] of [
          [100, 100, 20, 10, Number.NaN, Math.PI],
          [100, 100, 20, 10, 0, Number.POSITIVE_INFINITY],
          [100, 100, 20, 10, Number.NEGATIVE_INFINITY, 0],
          [100, 100, 0, 10, 0, Math.PI],
        ] as const) {
          directRec.ctx.beginPath();
          directRec.ctx.moveTo(11, 22);
          directRec.ctx.lineTo(77, 88);
          mod.traceEllipticalArcSafe!(directRec.ctx, cx, cy, rx, ry, sA, eA);
          directRec.ctx.stroke();
          expect(directRec.strokes[directRec.strokes.length - 1]!.pathPoints).toEqual([]);
        }

        expect(directRec.ellipseCalls).toHaveLength(0);
        expect(directRec.arcCalls).toHaveLength(0);
        expect(directRec.nonFinite).toEqual([]);
        expect(directRec.saveDepth()).toBe(0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('treats Infinity and NaN HP as fainted in drawBattleUnitWithPedestal (dimmed plinth, no faction rim backlight)', () => {
    activeDom = installFakeDom('?new=1&seed=94108');
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAuditAccess;

    try {
      const rec = createCanvasRecorder();
      const nonFiniteUnits: UnitView[] = [
        makeUnit({
          instanceId: 'ally_inf',
          side: 'ally',
          row: 'front',
          hp: Number.POSITIVE_INFINITY,
          shield: 15,
        }),
        makeUnit({
          instanceId: 'foe_nan_boss',
          side: 'foe',
          row: 'front',
          isBoss: true,
          hp: Number.NaN,
          shield: 15,
        }),
        makeUnit({
          instanceId: 'foe_neginf',
          side: 'foe',
          row: 'back',
          hp: Number.NEGATIVE_INFINITY,
        }),
      ];

      for (let i = 0; i < nonFiniteUnits.length; i += 1) {
        access.drawBattleUnitWithPedestal(rec.ctx, {
          unit: nonFiniteUnits[i]!,
          slotIndex: i,
          pos: { x: 420 + i * 160, y: 312 },
          size: 112,
          isFront: i < 2,
        });
      }

      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.maxShadowBlur()).toBe(0);

      // All 3 non-finite HP units MUST render dimmed weathered fainted plinths (borderSubtle@0.55)
      expect(
        rec.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.borderSubtle, 0.55)),
      ).toHaveLength(3);

      // Must NOT render living faction rim backlights, front contact shadow, or living boss dashed aura
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.13))).toBe(false);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.09))).toBe(false);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.14))).toBe(false);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.09))).toBe(false);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.42))).toBe(false);
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberPrimary, 0.42))).toBe(
        false,
      );
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Static Redlines
// =============================================================================

describe('Audit Closure #5: Static art-direction redlines', () => {
  it('enforces zero shadowBlur, zero Math.random, zero pure black/white hex, and zero forbidden terms', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/art-r1-scene-audit-closures.test.ts'),
      'utf8',
    );

    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();
    expect(sceneSrc).not.toContain('shadow' + 'Blur');
    expect(sceneSrc).not.toContain('Math.' + 'random');
    expect(sceneSrc).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
  });
});
