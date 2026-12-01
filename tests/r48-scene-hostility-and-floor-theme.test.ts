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
import type { DungeonRenderView } from '../src/render/tiles';
import {
  buildStageDungeonView,
  ExploreScene,
  parseFloorThemeModeQuery,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type FloorThemeRuntimeState,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, DungeonView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Recording Canvas2D Harness
// =============================================================================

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
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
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

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public getContext(): CanvasRenderingContext2D {
    return createRecordingCanvas().ctx;
  }
}

interface CanvasRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillTexts: string[];
  readonly strokeTexts: string[];
  readonly fillStyles: string[];
  readonly strokeStyles: string[];
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly ops: string[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly drawCalls: () => number;
}

function createRecordingCanvas(): CanvasRecord {
  let depth = 0;
  let saves = 0;
  let restores = 0;
  let draws = 0;
  let fillStyle = '';
  let strokeStyle = '';
  let shadowBlurVal = 0;
  const fillTexts: string[] = [];
  const strokeTexts: string[] = [];
  const fillStyles: string[] = [];
  const strokeStyles: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];
  const ops: string[] = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get shadowBlur() {
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      shadowBlurVal = v;
      shadowBlurs.push(v);
    },
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      saves += 1;
    },
    restore() {
      depth -= 1;
      restores += 1;
    },
    setTransform() {},
    translate(x: number, y: number) {
      check('translate', [x, y]);
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash() {},
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      draws += 1;
      fillStyles.push(fillStyle);
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      draws += 1;
      strokeStyles.push(strokeStyle);
      ops.push('strokeRect');
    },
    drawImage() {
      draws += 1;
      ops.push('drawImage');
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', [x, y, r, s, e]);
      ops.push('arc');
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
      ops.push('ellipse');
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
      ops.push('rect');
    },
    clip() {},
    fill() {
      draws += 1;
      fillStyles.push(fillStyle);
      ops.push('fill');
    },
    stroke() {
      draws += 1;
      strokeStyles.push(strokeStyle);
      ops.push('stroke');
    },
    fillText(t: string, x: number, y: number) {
      check('fillText', [x, y]);
      draws += 1;
      fillTexts.push(String(t));
      fillStyles.push(fillStyle);
    },
    strokeText(t: string, x: number, y: number) {
      check('strokeText', [x, y]);
      draws += 1;
      strokeTexts.push(String(t));
      strokeStyles.push(strokeStyle);
    },
    measureText(t: string) {
      return { width: t.length * 8 };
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
    fillTexts,
    strokeTexts,
    fillStyles,
    strokeStyles,
    nonFinite,
    shadowBlurs,
    ops,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    drawCalls: () => draws,
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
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
  readonly reducedMotion?: boolean;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const storage = new Map<string, string>();
  const storageApi = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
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
      matches: Boolean(options?.reducedMotion) && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storageApi,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    storage,
    restore: () => {
      for (const key of DOM_GLOBALS) {
        const prev = saved.get(key);
        if (prev === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, prev);
        }
      }
      activeHost = null;
      activeDoc = null;
    },
  };
}

function makeKey(code: string): KeyboardEvent {
  return {
    code,
    key: code,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    preventDefault: () => {},
  } as unknown as KeyboardEvent;
}

function descendRunToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const positioned: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    state = step(positioned, { type: 'interact' }, CONTENT_PACK);
  }
  return state;
}

function createThemedRunAtFloor(seed: number, targetFloor: number): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    floorThemeMode: true,
  });
  return descendRunToFloor(base, targetFloor);
}

function findMultiEnemyBattleState(floorHostility: number): RunState {
  for (let seed = 1; seed <= 80; seed += 1) {
    const base = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
    });
    const f2 = descendRunToFloor(base, 2);
    const enc = f2.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) continue;
    const adjDirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
      { dir: 'right', dx: -1, dy: 0 },
      { dir: 'left', dx: 1, dy: 0 },
      { dir: 'down', dx: 0, dy: -1 },
      { dir: 'up', dx: 0, dy: 1 },
    ];
    for (const d of adjDirs) {
      const px = enc.pos.x + d.dx;
      const py = enc.pos.y + d.dy;
      if (px < 0 || py < 0 || px >= f2.dungeon.width || py >= f2.dungeon.height) continue;
      if (f2.dungeon.tiles[py * f2.dungeon.width + px] === 'wall') continue;
      const ready: RunState = {
        ...f2,
        floorHostility,
        dungeon: {
          ...f2.dungeon,
          playerPos: { x: px, y: py },
        },
      };
      const battled = step(ready, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (battled.phase === 'battle' && battled.battle !== null && battled.battle.enemies.length >= 2) {
        return battled;
      }
    }
  }
  throw new Error('Could not find multi-enemy battle state');
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Task 1: Front-Row Enemy Status Plate floorHostility Discrepancy Fix
// =============================================================================

describe('R48-B Task 1: Front-Row Enemy Status Plate includes floorHostility regardless of [Tab] target or null binding', () => {
  it('renders floorHostility + primaryFoe.hostility when front is targeted, when [Tab] targets back row, and when binding is null', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      selectedTargetIndex: number;
      hasManualTargetSelection: boolean;
      refreshViewModel(): void;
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
      const floorHostility = 15;
      const battleRun = findMultiEnemyBattleState(floorHostility);
      scene.runState = battleRun;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      const frontFoe = scene.currentVm.battle!.foes[0]!;
      const backFoe = scene.currentVm.battle!.foes[1]!;
      const expectedFrontEffective = floorHostility + frontFoe.hostility;
      const expectedBackEffective = floorHostility + backFoe.hostility;
      expect(floorHostility).toBeGreaterThan(0);
      expect(expectedFrontEffective).not.toBe(frontFoe.hostility);

      // 1) Front foe targeted -> uses binding.effectiveHostility (= floorHostility + front.hostility)
      expect(scene.currentVm.battle?.binding?.targetInstanceId).toBe(frontFoe.instanceId);
      expect(scene.currentVm.battle?.binding?.effectiveHostility).toBe(expectedFrontEffective);
      const recFront = createRecordingCanvas();
      scene.renderBattleStage(recFront.ctx, scene.currentVm.battle!, 1280, 720, false);
      expect(recFront.fillTexts).toContain(`敌意 ${expectedFrontEffective}`);
      expect(recFront.saveDepth()).toBe(0);
      expect(recFront.nonFinite).toEqual([]);
      expect(recFront.shadowBlurs).toEqual([]);

      // 2) [Tab] target switched to back-row enemy -> binding targets backFoe, yet front-row plate MUST STILL show floorHostility + frontFoe.hostility!
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.refreshViewModel();
      expect(scene.currentVm.battle?.binding?.targetInstanceId).toBe(backFoe.instanceId);
      expect(scene.currentVm.battle?.binding?.effectiveHostility).toBe(expectedBackEffective);

      const recTabBack = createRecordingCanvas();
      scene.renderBattleStage(recTabBack.ctx, scene.currentVm.battle!, 1280, 720, false);
      expect(recTabBack.fillTexts).toContain(`敌意 ${expectedFrontEffective}`);
      expect(recTabBack.fillTexts).not.toContain(`敌意 ${frontFoe.hostility}`);
      expect(recTabBack.saveDepth()).toBe(0);
      expect(recTabBack.nonFinite).toEqual([]);
      expect(recTabBack.shadowBlurs).toEqual([]);

      // 3) battle.binding === null -> front-row plate MUST STILL include floorHostility!
      const nullBindingBattle: BattleView = {
        ...scene.currentVm.battle!,
        binding: null,
      };
      const recNullBinding = createRecordingCanvas();
      scene.renderBattleStage(recNullBinding.ctx, nullBindingBattle, 1280, 720, false);
      expect(recNullBinding.fillTexts).toContain(`敌意 ${expectedFrontEffective}`);
      expect(recNullBinding.fillTexts).not.toContain(`敌意 ${frontFoe.hostility}`);
      expect(recNullBinding.saveDepth()).toBe(0);
      expect(recNullBinding.nonFinite).toEqual([]);
      expect(recNullBinding.shadowBlurs).toEqual([]);

      // 4) Fallback to runState.floorHostility when view.dungeon.floorHostility is undefined or NaN
      const vmWithoutDungeonHostility: UiViewModel = {
        ...scene.currentVm,
        dungeon: {
          ...scene.currentVm.dungeon,
          floorHostility: undefined,
        },
      };
      scene.currentVm = vmWithoutDungeonHostility;
      const recFallbackRun = createRecordingCanvas();
      scene.renderBattleStage(recFallbackRun.ctx, nullBindingBattle, 1280, 720, false);
      expect(recFallbackRun.fillTexts).toContain(`敌意 ${expectedFrontEffective}`);

      scene.currentVm = {
        ...scene.currentVm,
        dungeon: {
          ...scene.currentVm.dungeon,
          floorHostility: Number.NaN,
        },
      };
      const recFallbackNan = createRecordingCanvas();
      scene.renderBattleStage(recFallbackNan.ctx, nullBindingBattle, 1280, 720, false);
      expect(recFallbackNan.fillTexts).toContain(`敌意 ${expectedFrontEffective}`);

      // 5) floorHostility === 0 -> preserves exact base foe hostility
      scene.runState = { ...battleRun, floorHostility: 0 };
      scene.refreshViewModel();
      const recZero = createRecordingCanvas();
      scene.renderBattleStage(
        recZero.ctx,
        { ...scene.currentVm.battle!, binding: null },
        1280,
        720,
        false,
      );
      expect(recZero.fillTexts).toContain(`敌意 ${frontFoe.hostility}`);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Task 2.1: parseFloorThemeModeQuery & ?floorTheme=1 Opt-In / Restart
// =============================================================================

describe('R48-B Task 2.1: parseFloorThemeModeQuery & ?floorTheme=1 opt-in with zero hash drift', () => {
  it('parses floorTheme query flag case-insensitively and ignores hashes or falsey values', () => {
    expect(parseFloorThemeModeQuery('')).toBe(false);
    expect(parseFloorThemeModeQuery('?seed=3')).toBe(false);
    expect(parseFloorThemeModeQuery('?new=1&seed=3')).toBe(false);
    expect(parseFloorThemeModeQuery('?floorTheme=0')).toBe(false);
    expect(parseFloorThemeModeQuery('?floorTheme=false')).toBe(false);
    expect(parseFloorThemeModeQuery('?floorTheme=yes')).toBe(false);
    expect(parseFloorThemeModeQuery('?seed=3#floorTheme=1')).toBe(false);

    expect(parseFloorThemeModeQuery('?floorTheme=1')).toBe(true);
    expect(parseFloorThemeModeQuery('?floorTheme=true')).toBe(true);
    expect(parseFloorThemeModeQuery('?floortheme=1')).toBe(true);
    expect(parseFloorThemeModeQuery('?FLOORTHEME=TRUE')).toBe(true);
    expect(parseFloorThemeModeQuery('?new=1&seed=3&floorTheme=1#anchor')).toBe(true);
    expect(parseFloorThemeModeQuery('floorTheme=true#hash')).toBe(true);
  });

  it('enables floorThemeMode by default on browser entry, disables on ?legacy=1 / ?floorTheme=0 (0 hash drift), opts in on ?legacy=1&floorTheme=1, and preserves across restart', () => {
    // Director sign-off (2026-12-01): Browser default URL now enables all 7 mature modes
    // (shrineChoiceMode, sanctuaryMode, vaultMode, trapMode, floorThemeMode, dedupeFloorEncounters, battleRewardMode),
    // while ?legacy=1 restores the zero-drift original baseline and ?floorTheme=0 opts out.
    // 1a) Default URL ?new=1&seed=3 enables floorThemeMode + all 7 mature modes deterministically
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const defaultScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
    };
    defaultScene.create();
    try {
      expect(defaultScene.runState?.floorThemeMode).toBe(true);
      expect(defaultScene.runState?.floorTheme).toBeDefined();

      const expectedDefault = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: defaultScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: true,
        relicSynergyMode: true,
        eliteTrialMode: true,
        altarMode: true,
        secretRoomMode: true,
      });
      expect(stateHash(defaultScene.runState!)).toBe(stateHash(expectedDefault));
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b) ?legacy=1&new=1&seed=3 keeps floorThemeMode strictly omitted (0 hash drift vs pure baseline)
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const legacyScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
    };
    legacyScene.create();
    try {
      expect('floorThemeMode' in legacyScene.runState!).toBe(false);
      expect('floorTheme' in legacyScene.runState!).toBe(false);
      expect('patrolLanterns' in legacyScene.stageDungeonView).toBe(false);
      expect('corrodeTide' in legacyScene.stageDungeonView).toBe(false);

      const expectedLegacy = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: legacyScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
      });
      expect(stateHash(legacyScene.runState!)).toBe(stateHash(expectedLegacy));
    } finally {
      legacyScene.dispose();
    }
    activeEnv.restore();

    // 1c) ?floorTheme=0 opts out individually while leaving other default modes untouched
    activeEnv = installFakeEnv({ search: '?new=1&seed=3&floorTheme=0' });
    const optOutScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
    };
    optOutScene.create();
    try {
      expect('floorThemeMode' in optOutScene.runState!).toBe(false);
      expect('floorTheme' in optOutScene.runState!).toBe(false);
      expect('patrolLanterns' in optOutScene.stageDungeonView).toBe(false);
      expect('corrodeTide' in optOutScene.stageDungeonView).toBe(false);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2) ?legacy=1&floorTheme=1 opts in & restart preserves floorThemeMode: true
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=20261201&floorTheme=1' });
    const themedScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    themedScene.create();
    try {
      expect(themedScene.runState?.floorThemeMode).toBe(true);
      expect(themedScene.runState?.floorTheme).toBeDefined();

      themedScene.launchHubRun({ ensureMeta: false, seedOverride: 20261202 });
      expect(themedScene.runState?.floorThemeMode).toBe(true);
      expect(themedScene.runState?.floorTheme).toBeDefined();
    } finally {
      themedScene.dispose();
    }
    activeEnv.restore();

    // 3) ?legacy=1&floortheme=true (case-insensitive) also opts in
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=20261203&floortheme=true' });
    const trueScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    trueScene.create();
    try {
      expect(trueScene.runState?.floorThemeMode).toBe(true);
      expect(trueScene.runState?.floorTheme).toBeDefined();
    } finally {
      trueScene.dispose();
    }
    activeEnv.restore();

    // 4) Resumed floorThemeMode run (on ?legacy=1 URL without ?floorTheme=1) still preserves floorThemeMode across restart
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const resumedScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    resumedScene.create();
    try {
      resumedScene.runState = createThemedRunAtFloor(20261205, 3);
      resumedScene.launchHubRun({ ensureMeta: false, seedOverride: 20261206 });
      expect(resumedScene.runState?.floorThemeMode).toBe(true);
      expect(resumedScene.runState?.floorTheme).toBeDefined();
    } finally {
      resumedScene.dispose();
    }
    activeEnv.restore();

    // 5) Preview mode (?preview=dungeon&floorTheme=1) keeps floorThemeModeEnabled false and leaves runState null
    activeEnv = installFakeEnv({ search: '?preview=dungeon&floorTheme=1' });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      floorThemeModeEnabled: boolean;
      stageDungeonView: DungeonRenderView;
    };
    previewScene.create();
    try {
      expect(previewScene.floorThemeModeEnabled).toBe(false);
      expect(previewScene.runState).toBeNull();
      expect('patrolLanterns' in previewScene.stageDungeonView).toBe(false);
      expect('corrodeTide' in previewScene.stageDungeonView).toBe(false);
    } finally {
      previewScene.dispose();
    }
  });
});

// =============================================================================
// 3. Task 2.2: buildStageDungeonView & Dynamic tiles.ts Terrain Bridge
// =============================================================================

describe('R48-B Task 2.2: buildStageDungeonView forwards 3F patrolLanterns & 4F corrodeTide cleanly', () => {
  it('omits patrolLanterns and corrodeTide when floorTheme is absent, maps 3F patrolLanterns & 4F corrodeTide when present, and tolerates malformed inputs', () => {
    const baseRun = createRun(7, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const baseVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });

    // 1) Default (undefined floorTheme) -> legacy identity (both keys omitted)
    const plain = buildStageDungeonView(baseVm.dungeon);
    expect('patrolLanterns' in plain).toBe(false);
    expect('corrodeTide' in plain).toBe(false);

    // 2) 3F patrol_lantern -> maps current route[routeIndex] positions + lightRadius; wraps negative/large routeIndex
    const f3Theme: FloorThemeRuntimeState = {
      ruleId: 'patrol_lantern',
      turn: 4,
      patrolLanterns: [
        {
          id: 'pl_1',
          route: [
            { x: 2, y: 3 },
            { x: 3, y: 3 },
            { x: 4, y: 3 },
          ],
          routeIndex: 1,
          lightRadius: 3,
        },
        {
          id: 'pl_wrap',
          route: [
            { x: 6, y: 5 },
            { x: 7, y: 5 },
          ],
          routeIndex: -1,
          lightRadius: 4,
        },
        {
          id: 'pl_empty_route',
          route: [],
          routeIndex: 0,
          lightRadius: 3,
        },
      ],
    };
    const f3View = buildStageDungeonView(baseVm.dungeon, f3Theme);
    expect(f3View.patrolLanterns).toEqual([
      { x: 3, y: 3, lightRadius: 3 },
      { x: 7, y: 5, lightRadius: 4 },
    ]);
    expect('corrodeTide' in f3View).toBe(false);

    // 3) 4F corrode_tide -> forwards phase & floodedMask directly
    const mask = new Array<boolean>(baseVm.dungeon.width * baseVm.dungeon.height).fill(false);
    mask[0] = true;
    const f4Theme: FloorThemeRuntimeState = {
      ruleId: 'corrode_tide',
      turn: 2,
      corrodeTide: {
        period: 4,
        turn: 2,
        phase: 'warning',
        floodedMask: mask,
      },
    };
    const f4View = buildStageDungeonView(baseVm.dungeon, f4Theme);
    expect(f4View.corrodeTide).toEqual({ phase: 'warning', floodedMask: mask });
    expect(f4View.corrodeTide?.floodedMask).toBe(mask);
    expect('patrolLanterns' in f4View).toBe(false);

    // 4) Malformed floorTheme entries are safely omitted without throwing
    const malformedTheme = {
      ruleId: 'corrode_tide',
      turn: 0,
      patrolLanterns: [null, { id: 'bad', route: [{ x: Number.NaN, y: 1 }], routeIndex: 0, lightRadius: 2 }],
      corrodeTide: {
        period: 4,
        turn: 0,
        phase: 'invalid_phase',
        floodedMask: [true],
      },
    } as unknown as FloorThemeRuntimeState;
    const safeView = buildStageDungeonView(baseVm.dungeon as DungeonView, malformedTheme);
    expect('patrolLanterns' in safeView).toBe(false);
    expect('corrodeTide' in safeView).toBe(false);
  });

  it('wires live 3F patrolLanterns and 4F corrodeTide updates (including stationary wait turns) into stageDungeonView and renders cleanly via tiles.ts', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261210&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      stageDungeonView: DungeonRenderView;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();
    try {
      // --- 3F Patrol Lanterns ---
      const f3Run = createThemedRunAtFloor(20261210, 3);
      expect(f3Run.floorTheme?.ruleId).toBe('patrol_lantern');
      expect((f3Run.floorTheme?.patrolLanterns?.length ?? 0)).toBeGreaterThan(0);
      scene.runState = f3Run;
      scene.refreshViewModel();

      expect(scene.stageDungeonView.patrolLanterns?.length).toBe(
        f3Run.floorTheme!.patrolLanterns!.length,
      );
      expect('corrodeTide' in scene.stageDungeonView).toBe(false);
      const beforeLanterns = scene.stageDungeonView.patrolLanterns!.map((l) => `${l.x},${l.y}`);

      // Wait one turn (Space) -> patrol lanterns advance in sim AND stageDungeonView updates!
      scene.onKeyDown(makeKey('Space'));
      scene.onKeyUp(makeKey('Space'));
      const afterLanterns = scene.stageDungeonView.patrolLanterns!.map((l) => `${l.x},${l.y}`);
      expect(afterLanterns).not.toEqual(beforeLanterns);

      const recF3 = createRecordingCanvas();
      scene.renderExploreStage(recF3.ctx, scene.currentVm, 1280, 720);
      expect(recF3.saveDepth()).toBe(0);
      expect(recF3.saveCount()).toBe(recF3.restoreCount());
      expect(recF3.nonFinite).toEqual([]);
      expect(recF3.shadowBlurs).toEqual([]);

      // --- 4F Corrode Tide ---
      const f4Run = createThemedRunAtFloor(20261210, 4);
      expect(f4Run.floorTheme?.ruleId).toBe('corrode_tide');
      expect(f4Run.floorTheme?.corrodeTide).toBeDefined();
      scene.runState = f4Run;
      scene.refreshViewModel();

      expect(scene.stageDungeonView.corrodeTide).toBeDefined();
      expect('patrolLanterns' in scene.stageDungeonView).toBe(false);

      // Observe phase transitions across stationary wait turns (calm -> warning -> surge)
      const observedPhases = new Set<string>();
      observedPhases.add(scene.stageDungeonView.corrodeTide!.phase);
      for (let t = 0; t < 4; t += 1) {
        const recTide = createRecordingCanvas();
        scene.renderExploreStage(recTide.ctx, scene.currentVm, 1280, 720);
        expect(recTide.saveDepth()).toBe(0);
        expect(recTide.nonFinite).toEqual([]);
        expect(recTide.shadowBlurs).toEqual([]);

        scene.onKeyDown(makeKey('Space'));
        scene.onKeyUp(makeKey('Space'));
        expect(scene.stageDungeonView.corrodeTide?.phase).toBe(
          scene.runState?.floorTheme?.corrodeTide?.phase,
        );
        observedPhases.add(scene.stageDungeonView.corrodeTide!.phase);
      }
      expect(observedPhases.has('calm')).toBe(true);
      expect(observedPhases.has('warning')).toBe(true);
      expect(observedPhases.has('surge')).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Task 2.3: Explore-Phase corrode_tide_surge Pulse, Audio, Reduced Motion & Cleanup
// =============================================================================

describe('R48-B Task 2.3: Explore-phase corrode_tide_surge burst, audio cue, reducedMotion & cleanup', () => {
  function preparePreSurgeOnFloodedTile(seed: number): {
    readonly state: RunState;
    readonly floodedPos: { readonly x: number; readonly y: number };
  } {
    let run = createThemedRunAtFloor(seed, 4);
    const tide = run.floorTheme!.corrodeTide!;
    const width = run.dungeon.width;
    const height = run.dungeon.height;
    let floodedPos: { x: number; y: number } | null = null;
    for (let y = 0; y < height && floodedPos === null; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        const occupied =
          run.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y) ||
          (run.dungeon.stairsPos.x === x && run.dungeon.stairsPos.y === y);
        if (tide.floodedMask[idx] === true && run.dungeon.tiles[idx] !== 'wall' && !occupied) {
          floodedPos = { x, y };
          break;
        }
      }
    }
    if (floodedPos === null) {
      throw new Error('Expected at least one walkable flooded tile on 4F');
    }

    // Advance via wait until the NEXT wait will enter 'surge' (i.e. currently 'warning')
    for (let guard = 0; guard < 8 && run.floorTheme?.corrodeTide?.phase !== 'warning'; guard += 1) {
      run = step(run, { type: 'wait' }, CONTENT_PACK);
    }
    expect(run.floorTheme?.corrodeTide?.phase).toBe('warning');

    // Place player on the flooded tile, keep encounters away from player
    const safeEncounters = run.dungeon.encounters.map((e) => ({ ...e, resolved: true }));
    const positioned: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: floodedPos,
        encounters: safeEncounters,
      },
    };
    return { state: positioned, floodedPos };
  }

  it('triggers explore tideSurgeBurst + audio.playCue on corrode_tide_surge, respects reducedMotion (0 60fps redraws), and cleans up on descent/battle/restart/dispose', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261215&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      audio: { playCue: (cue: string, opts?: unknown) => boolean };
      tideSurgeBurst: {
        x: number;
        y: number;
        elapsedSec: number;
        durationSec: number;
      } | null;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
      toggleMotionMode(): void;
      redrawStage(): void;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();
    try {
      const audioSpy = vi.spyOn(scene.audio, 'playCue');

      // 1) Full motion: wait onto surge -> audio cue + tideSurgeBurst set at floodedPos
      const pre1 = preparePreSurgeOnFloodedTile(20261215);
      scene.runState = pre1.state;
      scene.refreshViewModel();
      audioSpy.mockClear();

      scene.onKeyDown(makeKey('Space'));
      scene.onKeyUp(makeKey('Space'));

      expect(scene.runState?.lastEvents.some((ev) => ev.type === 'corrode_tide_surge')).toBe(true);
      expect(audioSpy).toHaveBeenCalledWith('weakness-add', { element: 'water' });
      expect(scene.tideSurgeBurst).not.toBeNull();
      expect(scene.tideSurgeBurst?.x).toBe(pre1.floodedPos.x);
      expect(scene.tideSurgeBurst?.y).toBe(pre1.floodedPos.y);
      expect(scene.tideSurgeBurst?.elapsedSec).toBe(0);

      // Render explore stage cleanly
      const recFull = createRecordingCanvas();
      scene.renderExploreStage(recFull.ctx, scene.currentVm, 1280, 720);
      expect(recFull.saveDepth()).toBe(0);
      expect(recFull.saveCount()).toBe(recFull.restoreCount());
      expect(recFull.nonFinite).toEqual([]);
      expect(recFull.shadowBlurs).toEqual([]);
      expect(recFull.ops).toContain('arc');

      // Decays cleanly in update()
      for (let i = 0; i < 25; i += 1) {
        scene.update(1000 + i * 30, 30);
      }
      expect(scene.tideSurgeBurst).toBeNull();

      // 2) Reduced motion: static burst ring, zero continuous 60fps redraws while active, still decays cleanly
      scene.toggleMotionMode();
      const pre2 = preparePreSurgeOnFloodedTile(20261216);
      scene.runState = pre2.state;
      scene.refreshViewModel();
      audioSpy.mockClear();

      scene.onKeyDown(makeKey('Space'));
      scene.onKeyUp(makeKey('Space'));
      expect(audioSpy).toHaveBeenCalledWith('weakness-add', { element: 'water' });
      expect(scene.tideSurgeBurst).not.toBeNull();

      const recReduced = createRecordingCanvas();
      scene.renderExploreStage(recReduced.ctx, scene.currentVm, 1280, 720);
      expect(recReduced.saveDepth()).toBe(0);
      expect(recReduced.nonFinite).toEqual([]);
      expect(recReduced.shadowBlurs).toEqual([]);

      // While burst is mid-duration under reducedMotion, update() MUST NOT force continuous redraws!
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      redrawSpy.mockClear();
      scene.update(2000, 16);
      scene.update(2016, 16);
      scene.update(2032, 16);
      expect(redrawSpy).not.toHaveBeenCalled();

      // Once elapsed exceeds duration, burst clears and performs a single clean clear redraw
      for (let i = 0; i < 15; i += 1) {
        scene.update(2100 + i * 30, 30);
      }
      expect(scene.tideSurgeBurst).toBeNull();
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      redrawSpy.mockRestore();

      // 3) Floor descent clears active tideSurgeBurst immediately
      scene.toggleMotionMode(); // back to full motion
      const pre3 = preparePreSurgeOnFloodedTile(20261217);
      scene.runState = pre3.state;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey('Space'));
      scene.onKeyUp(makeKey('Space'));
      expect(scene.tideSurgeBurst).not.toBeNull();

      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          playerPos: { ...scene.runState!.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      };
      scene.onKeyDown(makeKey('KeyE'));
      scene.onKeyUp(makeKey('KeyE'));
      expect(scene.runState?.floor).toBe(5);
      expect(scene.tideSurgeBurst).toBeNull();

      // 4) Entering battle clears active tideSurgeBurst immediately
      const pre4 = preparePreSurgeOnFloodedTile(20261218);
      scene.runState = pre4.state;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey('Space'));
      scene.onKeyUp(makeKey('Space'));
      expect(scene.tideSurgeBurst).not.toBeNull();

      const pPos = scene.runState!.dungeon.playerPos;
      const dirs: readonly { readonly dir: Direction; readonly key: string; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', key: 'KeyD', dx: 1, dy: 0 },
        { dir: 'left', key: 'KeyA', dx: -1, dy: 0 },
        { dir: 'down', key: 'KeyS', dx: 0, dy: 1 },
        { dir: 'up', key: 'KeyW', dx: 0, dy: -1 },
      ];
      const adj = dirs.find((d) => {
        const nx = pPos.x + d.dx;
        const ny = pPos.y + d.dy;
        return (
          nx >= 0 &&
          ny >= 0 &&
          nx < scene.runState!.dungeon.width &&
          ny < scene.runState!.dungeon.height &&
          scene.runState!.dungeon.tiles[ny * scene.runState!.dungeon.width + nx] !== 'wall'
        );
      })!;
      const rawEnc = createThemedRunAtFloor(20261218, 4).dungeon.encounters[0]!;
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          encounters: [
            {
              ...rawEnc,
              pos: { x: pPos.x + adj.dx, y: pPos.y + adj.dy },
              resolved: false,
              aiState: 'idle',
            },
          ],
        },
      };
      scene.onKeyDown(makeKey(adj.key));
      scene.onKeyUp(makeKey(adj.key));
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.tideSurgeBurst).toBeNull();

      // 5) Restart clears active tideSurgeBurst immediately
      scene.tideSurgeBurst = { x: 2, y: 2, elapsedSec: 0.05, durationSec: 0.46 };
      scene.launchHubRun({ ensureMeta: false, seedOverride: 20261219 });
      expect(scene.tideSurgeBurst).toBeNull();

      // 6) Seed right before dispose() to confirm dispose clears it
      scene.tideSurgeBurst = { x: 3, y: 3, elapsedSec: 0.05, durationSec: 0.46 };
    } finally {
      scene.dispose();
    }
    expect(scene.tideSurgeBurst).toBeNull();
  });

  it('keeps ExploreScene free of forbidden terms, shadowBlur, and Math.random in R48-B additions', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(sceneSrc).not.toContain('shadowBlur');
    expect(sceneSrc).not.toContain('Math.random');
  });
});
