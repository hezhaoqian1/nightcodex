import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with spyable CanvasTexture so redrawStage() executes cleanly
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
  refreshCount: number;
} = {
  nextStageCtx: null,
  refreshCount: 0,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, MockCanvasTexture>();
      private readonly eventMap = new Map<string, Set<() => void>>();

      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          if (phaserMockState.nextStageCtx === null) {
            return null;
          }
          const ctx = phaserMockState.nextStageCtx;
          const tex: MockCanvasTexture = {
            getContext: () => ctx,
            refresh: () => {
              phaserMockState.refreshCount += 1;
            },
          };
          this.textureMap.set(key, tex);
          return tex;
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {},
        }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: (event: string, fn: () => void) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          set.delete(fn);
          for (const handler of [...set]) {
            if ((handler as unknown as { __orig?: () => void }).__orig === fn) {
              set.delete(handler);
            }
          }
        },
        once: (event: string, fn: () => void) => {
          let set = this.eventMap.get(event);
          if (!set) {
            set = new Set();
            this.eventMap.set(event, set);
          }
          const wrapped = () => {
            set?.delete(wrapped);
            fn();
          };
          (wrapped as unknown as { __orig?: () => void }).__orig = fn;
          set.add(wrapped);
        },
        emit: (event: string) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          for (const handler of [...set]) {
            handler();
          }
        },
      };
      public readonly game: {
        canvas: { getBoundingClientRect: () => DOMRect; parentElement?: unknown } | null;
        loop?: { running?: boolean };
      } = {
        canvas: null,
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

import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import type { BattleVfxDirector } from '../src/render/vfx';
import {
  ExploreScene,
  type DeferredBattleTurnAction,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleEventView,
  BattleView,
  RelicSynergyBadgeView,
  RelicView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D & Controllable rAF Harness
// =============================================================================

function createMockCanvas2D(): CanvasRenderingContext2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const noop = (): void => {};
  return {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    fillStyle: '#111622',
    strokeStyle: '#111622',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      fontStack.push(currentFont);
    },
    restore() {
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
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
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 7.5 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;
}

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    toJSON: () => ({ x, y, width, height }),
  } as DOMRect;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  private _className = '';
  private _textContent = '';

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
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
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
    },
    toggle: (token: string, force?: boolean) => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatchClick(): void {
    const set = this.listeners.get('click');
    if (!set) return;
    for (const fn of [...set]) {
      fn({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public querySelector(sel: string): FakeElement | null {
    const matches = this.querySelectorAll(sel);
    return matches[0] ?? null;
  }
  public querySelectorAll(sel: string): FakeElement[] {
    const result: FakeElement[] = [];
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (cls !== null && child.classList.contains(cls)) {
          result.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }
  public getContext(): CanvasRenderingContext2D {
    return createMockCanvas2D();
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushAllRafs: () => number;
  readonly restore: () => void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(search = '?new=1&seed=3'): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const store = new Map<string, string>();
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const rafFn = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cafFn = (id: number): void => {
    pendingRafs.delete(id);
  };

  const docObj = {
    body: host,
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => host,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const storageObj = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: storageObj,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cafFn,
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storageObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: rafFn, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cafFn, configurable: true, writable: true });

  return {
    host,
    pendingRafs,
    flushAllRafs() {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

interface ExploreSceneR118Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  uiContainer: FakeElement | null;
  hud: { update(vm: UiViewModel, opts?: unknown): void } | null;
  shrineOfferModal: { isOpen(): boolean; update(offer: unknown): void } | null;
  readonly game: {
    canvas: { getBoundingClientRect: () => DOMRect } | null;
    loop?: { running?: boolean };
  };
  readonly vfx: BattleVfxDirector;
  readonly audio: NightcodexAudio;
  readonly battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  battleTurnCadenceStateKey: string | null;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  battleSynergyHudBoundsDirty: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  cachedSynergyHudInBattle: boolean;
  sceneCreated: boolean;
  cleanedUp: boolean;
  isPreview: boolean;
  stageDirty: boolean;
  pendingFloorPrewarmSpecs: unknown[];
  pendingFloorPrewarmIndex: number;
  deferredWarmupPauseFrames: number;
  scratchHealCueCountByBeat?: Map<number, number>;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  redrawStage(): void;
  clearFeedbackScratch(): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  flushBattleRelicSynergyHudBoundsRefresh(allowImmediateRedraw: boolean): void;
  mapKeyToInput(code: string, isRepeat: boolean): Input | null;
  requestAttemptPact(options?: { readonly codexOnly?: boolean }): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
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
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    battleRewardMode: true,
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

function stepFrames(scene: ExploreSceneR118Access, totalMs: number, stepMs = 20): void {
  const frames = Math.floor(totalMs / stepMs);
  let t = 2000;
  for (let i = 0; i < frames; i += 1) {
    scene.update(t, stepMs);
    t += stepMs;
  }
  const rem = totalMs - frames * stepMs;
  if (rem > 0.001) {
    scene.update(t, rem);
  }
}

function makeSynergy(tag: 'corrode' | 'seal' | 'ember', count: number, tier: 1 | 2): RelicSynergyBadgeView {
  return {
    tag,
    label: tag === 'corrode' ? '蚀印' : tag === 'seal' ? '刻印' : '残薪',
    count,
    tier,
    nextThreshold: tier === 1 ? 3 : null,
    pillLabel: `${tag} ${count}`,
    activeBonusSummary: '测试增益',
    nextBonusSummary: null,
    tooltip: `${tag} ${count}`,
  };
}

function makeRelic(id: string): RelicView {
  return {
    id,
    name: `遗物_${id}`,
    category: 'combat',
    upside: '攻击+5%',
    downside: '无',
    charges: null,
    active: true,
  };
}

function makeBattleViewWithEvents(recentEvents: readonly BattleEventView[]): BattleView {
  const base = createPreviewViewModelSource('battle').getSnapshot().battle!;
  const ally0 = { ...base.allies[0]!, instanceId: 'a0', element: 'metal' as const };
  const ally1 = { ...(base.allies[1] ?? base.allies[0]!), instanceId: 'a1', element: 'water' as const };
  const foe0 = { ...base.foes[0]!, instanceId: 'f0', element: 'fire' as const };
  return {
    ...base,
    allies: [ally0, ally1],
    foes: [foe0],
    recentEvents,
  };
}

function createBootedSceneWithStage(): {
  readonly env: InstalledEnv;
  readonly scene: ExploreScene;
  readonly access: ExploreSceneR118Access;
} {
  const env = installEnv();
  activeEnv = env;
  phaserMockState.nextStageCtx = createMockCanvas2D();
  phaserMockState.refreshCount = 0;
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  const access = scene as unknown as ExploreSceneR118Access;
  env.flushAllRafs();
  return { env, scene, access };
}

afterEach(() => {
  vi.restoreAllMocks();
  phaserMockState.nextStageCtx = null;
  phaserMockState.refreshCount = 0;
  activeEnv?.restore();
  activeEnv = null;
});

describe('R118 [QA-Perf-F3ShrinePostBoss-54ms][P2] & [R118-5][P2] — BossExit Frame Split, Heal SFX Beat Dedup, Shrine-Covered Synergy Bounds Guard & Null-Party Safety', () => {
  it('splits deferred battle-turn kill (battle -> explore + pendingBattleReward / shrineOfferModal) across 2 rAF frames while keeping non-exit deferred battle -> battle turns immediate', () => {
    const { scene, access } = createBootedSceneWithStage();
    try {
      const { preState: rawPreState, triggerDir } = findEncounterApproach(3);
      // Configure as a 3F Boss encounter (matching seed=256 F3 post-boss shrine reward flow)
      const preState: RunState = {
        ...rawPreState,
        floor: 3,
        battleRewardMode: true,
        shrineChoiceMode: true,
        dungeon: {
          ...rawPreState.dungeon,
          floorIndex: 3,
          isBossFloor: true,
          encounters: rawPreState.dungeon.encounters.map((e) =>
            !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
          ),
        },
      };
      access.runState = preState;
      access.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      access.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(access.runState?.phase).toBe('battle');
      expect(access.runState?.battle?.isBoss).toBe(true);
      stepFrames(access, 1700, 20);
      expect(access.battleEntrance.isActive()).toBe(false);

      // 1) Non-exit deferred battle -> battle turn MUST still redraw immediately on the flush tick
      const battle1 = access.runState!.battle!;
      access.runState = {
        ...access.runState!,
        party: {
          ...access.runState!.party,
          members: access.runState!.party.members.map((m) => ({
            ...m,
            hp: Math.max(m.hp, 280),
            maxHp: Math.max(m.maxHp, 280),
            charge: 10,
          })),
        },
        battle: {
          ...battle1,
          enemies: battle1.enemies.map((e) => ({
            ...e,
            hp: 400,
            maxHp: 400,
            shield: 0,
            weakness: 0,
          })),
        },
      };
      access.refreshViewModel();

      const skill0Idx = access.currentVm.battle!.activeSkills![0]!.skillIndex;
      const skill1Idx = access.currentVm.battle!.activeSkills![1]?.skillIndex ?? skill0Idx;
      const redrawSpy = vi.spyOn(access, 'redrawStage');

      // Dispatch immediate turn 1 -> arms 180ms cadence window
      access.onKeyDown(makeKey('KeyJ'));
      expect(access.runState!.phase).toBe('battle');
      expect(access.battleTurnCadenceRemainingSec).toBeGreaterThan(0);

      // Buffer distinct follow-up skill during cadence lock (deferred turn)
      access.onKeyDown(makeKey(skill1Idx !== skill0Idx ? 'KeyK' : 'KeyJ'));
      if (access.deferredBattleTurnAction === null) {
        access.deferredBattleTurnAction = { kind: 'skill', skillIndex: skill0Idx };
      }

      // Advance to 10ms before cadence unlock, then trigger the flush tick
      stepFrames(access, 160, 20);
      access.stageDirty = false;
      redrawSpy.mockClear();

      access.update(5000, 25);
      expect(access.runState!.phase).toBe('battle');
      expect(access.deferredBattleTurnAction).toBeNull();
      expect(
        redrawSpy,
        'Non-exit deferred battle -> battle turn must redraw immediately on the flush tick',
      ).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      // 2) Deferred battle-turn KILL transitioning battle -> explore with pendingBattleReward + shrineOfferModal:
      //    MUST skip same-tick redrawStage() (0 on flush tick, 1 on next rAF tick) and pause deferred warmup!
      //    Trigger cadence organically with [J], then lower enemy HP to 1 (preserving cadence state key)
      //    and buffer lethal [K] during the 180ms cadence window.
      stepFrames(access, 200, 20);
      access.onKeyDown(makeKey('KeyJ'));
      expect(access.runState!.phase).toBe('battle');
      expect(access.battleTurnCadenceRemainingSec).toBeGreaterThan(0);

      const liveBattle = access.runState!.battle!;
      access.runState = {
        ...access.runState!,
        battleRewardMode: true,
        shrineChoiceMode: true,
        party: {
          ...access.runState!.party,
          members: access.runState!.party.members.map((m) => ({
            ...m,
            hp: Math.max(m.hp, 280),
            maxHp: Math.max(m.maxHp, 280),
            charge: 20,
          })),
        },
        battle: {
          ...liveBattle,
          ...(liveBattle.bossState !== undefined
            ? {
                bossState: {
                  ...liveBattle.bossState,
                  phase: liveBattle.bossState.maxPhases,
                },
              }
            : {}),
          skillCooldowns: {},
          enemies: liveBattle.enemies.map((e, idx) => ({
            ...e,
            hp: idx === 0 ? 1 : 0,
            shield: 0,
            weakness: 0,
          })),
        },
      };
      access.refreshViewModel();

      // Buffer distinct follow-up skill [K] (or fallback to slot 0 in tail) during cadence window
      access.onKeyDown(makeKey(skill1Idx !== skill0Idx ? 'KeyK' : 'KeyJ'));
      if (access.deferredBattleTurnAction === null) {
        access.deferredBattleTurnAction = { kind: 'skill', skillIndex: skill0Idx };
      }
      expect(access.deferredBattleTurnAction).not.toBeNull();

      // Advance close to cadence unlock, then trigger the flush tick
      stepFrames(access, 160, 20);
      expect(access.runState!.phase).toBe('battle');
      expect(access.deferredBattleTurnAction).not.toBeNull();

      access.pendingFloorPrewarmSpecs = [{ speciesId: 'echo_eave' }];
      access.pendingFloorPrewarmIndex = 0;
      access.deferredWarmupPauseFrames = 0;
      access.stageDirty = false;
      redrawSpy.mockClear();

      // Flush Tick N: dispatch() runs -> battle ends -> explore + pendingBattleReward + shrineOfferModal opens
      // redrawStage() MUST be deferred to Tick N+1!
      access.update(6000, 30);
      expect(access.runState!.phase).toBe('explore');
      expect(access.runState!.pendingBattleReward).toBeTruthy();
      expect(access.shrineOfferModal?.isOpen()).toBe(true);
      expect(
        redrawSpy,
        'Deferred battle-exit flush tick must skip immediate same-tick redrawStage()',
      ).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      expect(
        access.pendingFloorPrewarmIndex,
        'Heavy deferred battle-exit flush tick must not drain deferred boot warmup',
      ).toBe(0);

      // Next Tick N+1: stageDirty === true guarantees redrawStage() runs cleanly once
      access.update(6017, 17);
      expect(
        redrawSpy,
        'Next rAF tick after deferred battle-exit flush must execute redrawStage() once',
      ).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('caps simultaneous heal SFX per beat to MAX_SAME_BEAT_HEAL_SFX (2) on 4-heal bursts while preserving all 4 heal VFX and allowing Beat 1 / next-turn heals', () => {
    const { scene, access } = createBootedSceneWithStage();
    try {
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const playBattleEventSpy = vi.spyOn(access.audio, 'playBattleEvent');
      const playCueSpy = vi.spyOn(access.audio, 'playCue');

      const runBase = createRun(256, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });

      // Single turn: 4 simultaneous heals in Beat 0, then beat transition (a0 -> f0), then 3 heals in Beat 1
      const multiHealBattle = makeBattleViewWithEvents([
        { id: 'h0', kind: 'heal', sourceId: null, targetId: 'a0', value: 18, effectiveness: null, label: '+18' },
        { id: 'h1', kind: 'heal', sourceId: null, targetId: 'a1', value: 16, effectiveness: null, label: '+16' },
        { id: 'h2', kind: 'heal', sourceId: null, targetId: 'a0', value: 10, effectiveness: null, label: '+10' },
        { id: 'h3', kind: 'heal', sourceId: null, targetId: 'a1', value: 10, effectiveness: null, label: '+10' },
        // Beat transition: a0 hits f0 (Beat 0), then f0 hits a0 (Beat 1)
        { id: 'atk0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 20, effectiveness: 'neutral', label: '20' },
        { id: 'atk1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        // Beat 1: 3 simultaneous heals -> must also cap at 2 audio calls for Beat 1
        { id: 'h4', kind: 'heal', sourceId: null, targetId: 'a0', value: 14, effectiveness: null, label: '+14' },
        { id: 'h5', kind: 'heal', sourceId: null, targetId: 'a1', value: 11, effectiveness: null, label: '+11' },
        { id: 'h6', kind: 'heal', sourceId: null, targetId: 'a0', value: 9, effectiveness: null, label: '+9' },
      ]);

      access.triggerFeedbackForStep(
        { ...runBase, tick: 215, phase: 'battle', lastEvents: [] },
        { ...access.currentVm, phase: 'battle', battle: multiHealBattle },
        multiHealBattle,
      );

      // ALL 7 floating heal VFX must still render intact!
      const healVfxCalls = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'heal');
      expect(healVfxCalls).toHaveLength(7);

      // Audio MUST cap to <= 2 heals in Beat 0 ('h0', 'h1') + <= 2 heals in Beat 1 ('h4', 'h5') = 4 total (NOT 7!)
      const healBattleEvCalls = playBattleEventSpy.mock.calls.filter(([ev]) => ev.kind === 'heal');
      expect(healBattleEvCalls.map(([ev]) => (ev as BattleEventView).id)).toEqual(['h0', 'h1', 'h4', 'h5']);
      const healCueCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'heal');
      expect(healCueCalls).toHaveLength(4);
      // Beat 0 heals play immediately (no beat delay); Beat 1 heals keep beat-aligned delay (0.2s)
      expect(healBattleEvCalls[0]?.[2]).toBeUndefined();
      expect(healBattleEvCalls[1]?.[2]).toBeUndefined();
      expect(healBattleEvCalls[2]?.[2]).toBeCloseTo(0.2, 5);
      expect(healBattleEvCalls[3]?.[2]).toBeCloseTo(0.2, 5);

      // Pure single-beat 4-heal burst (matching 3F Boss on-kill relic/passive burst) -> capped at 2 (not 4!)
      vfxSpy.mockClear();
      playBattleEventSpy.mockClear();
      playCueSpy.mockClear();

      const bossKillBurstBattle = makeBattleViewWithEvents([
        { id: 'bk_h0', kind: 'heal', sourceId: null, targetId: 'a0', value: 24, effectiveness: null, label: '+24' },
        { id: 'bk_h1', kind: 'heal', sourceId: null, targetId: 'a1', value: 22, effectiveness: null, label: '+22' },
        { id: 'bk_h2', kind: 'heal', sourceId: null, targetId: 'a0', value: 12, effectiveness: null, label: '+12' },
        { id: 'bk_h3', kind: 'heal', sourceId: null, targetId: 'a1', value: 12, effectiveness: null, label: '+12' },
      ]);

      access.triggerFeedbackForStep(
        { ...runBase, tick: 216, phase: 'explore', lastEvents: [] },
        { ...access.currentVm, phase: 'explore', battle: bossKillBurstBattle },
        bossKillBurstBattle,
      );

      expect(vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'heal')).toHaveLength(4);
      expect(playBattleEventSpy.mock.calls.filter(([ev]) => ev.kind === 'heal')).toHaveLength(2);
      expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'heal')).toHaveLength(2);

      // Subsequent separate turn MUST be able to play heal SFX again (scratch cleared in finally)
      playBattleEventSpy.mockClear();
      playCueSpy.mockClear();

      const nextTurnHealBattle = makeBattleViewWithEvents([
        { id: 'next_h0', kind: 'heal', sourceId: null, targetId: 'a0', value: 15, effectiveness: null, label: '+15' },
      ]);
      access.triggerFeedbackForStep(
        { ...runBase, tick: 217, phase: 'battle', lastEvents: [] },
        { ...access.currentVm, phase: 'battle', battle: nextTurnHealBattle },
        nextTurnHealBattle,
      );
      expect(playBattleEventSpy.mock.calls.filter(([ev]) => ev.kind === 'heal')).toHaveLength(1);
      expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'heal')).toHaveLength(1);

      // Scratch map is empty after triggerFeedbackForStep finally and clears cleanly in clearFeedbackScratch / teardownResources
      expect(access.scratchHealCueCountByBeat?.size).toBe(0);
      access.scratchHealCueCountByBeat?.set(0, 2);
      access.clearFeedbackScratch();
      expect(access.scratchHealCueCountByBeat?.size).toBe(0);
      access.scratchHealCueCountByBeat?.set(1, 2);
      access.teardownResources(false);
      expect(access.scratchHealCueCountByBeat?.size).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('skips redundant synchronous redrawStage() in flushBattleRelicSynergyHudBoundsRefresh while shrineOfferModal is open, preserves cache/dirty updates, and redraws cleanly once closed', () => {
    const { env, scene, access } = createBootedSceneWithStage();
    try {
      const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...previewBattleVm,
        phase: 'battle',
        relics: [makeRelic('r1')],
        relicSynergies: [makeSynergy('corrode', 2, 1)],
      };

      let currentHudRect = makeDomRect(920, 64, 320, 140);
      const fakeHudEl = new FakeElement('div');
      fakeHudEl.getAttribute = (k: string) => (k === 'data-relic-synergy-hud' ? 'active' : null);
      fakeHudEl.getBoundingClientRect = () => currentHudRect;

      const fakePanelEl = new FakeElement('section');
      fakePanelEl.hidden = true;
      fakePanelEl.getBoundingClientRect = () => makeDomRect(0, 0, 0, 0);

      const instrumentedContainer = new FakeElement('div');
      instrumentedContainer.querySelector = (sel: string) => {
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      };
      instrumentedContainer.appendChild(fakeHudEl);
      instrumentedContainer.appendChild(fakePanelEl);

      access.uiContainer = instrumentedContainer;
      access.game.canvas = {
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };
      if (access.runState !== null) {
        access.runState = { ...access.runState, relicSynergyMode: true };
      }
      access.currentVm = battleVm;
      env.flushAllRafs();

      // Seed initial baseline cached rect
      access.redrawStage();
      expect(access.hasCachedBattleSynergyHudRect).toBe(true);
      expect(access.battleSynergyHudBoundsDirty).toBe(false);

      // Simulate post-3F-Boss battle outro covered by open shrineOfferModal
      let modalOpen = true;
      access.shrineOfferModal = {
        isOpen: () => modalOpen,
        update: () => {},
      };
      access.battleOutroView = battleVm.battle;
      access.battleOutroRemainingSec = 0.8;
      access.currentVm = { ...battleVm, phase: 'explore', battle: null };
      currentHudRect = makeDomRect(860, 72, 380, 160);
      access.battleSynergyHudBoundsDirty = true;
      access.stageDirty = false;

      const redrawSpy = vi.spyOn(access, 'redrawStage');
      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');

      access.flushBattleRelicSynergyHudBoundsRefresh(true);

      // Must NOT synchronously redraw stage behind open opaque shrineOfferModal
      expect(redrawSpy).toHaveBeenCalledTimes(0);
      // Must STILL measure & update bounds cache + vfx bounds + mark stageDirty so closing modal redraws cleanly
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(access.stageDirty).toBe(true);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 860,
        y: 72,
        width: 380,
        height: 160,
      });

      // Once shrineOfferModal closes, next rAF tick redraws cleanly because stageDirty was preserved
      modalOpen = false;
      access.update(7000, 17);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      // And when NOT covered by shrineOfferModal, flushBattleRelicSynergyHudBoundsRefresh(true) still redraws immediately
      redrawSpy.mockClear();
      currentHudRect = makeDomRect(820, 80, 400, 170);
      access.battleSynergyHudBoundsDirty = true;
      access.stageDirty = false;
      access.flushBattleRelicSynergyHudBoundsRefresh(true);
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 820,
        y: 80,
        width: 400,
        height: 170,
      });

      // [P2-1] Non-function shrineOfferModal.isOpen (e.g. { isOpen: 'yes' }) with rectChanged === true must NOT throw
      redrawSpy.mockClear();
      access.shrineOfferModal = { isOpen: 'yes' } as unknown as ExploreSceneR118Access['shrineOfferModal'];
      currentHudRect = makeDomRect(780, 84, 420, 176);
      access.battleSynergyHudBoundsDirty = true;
      access.stageDirty = false;
      expect(() => access.flushBattleRelicSynergyHudBoundsRefresh(true)).not.toThrow();
      expect(redrawSpy).toHaveBeenCalledTimes(1);
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R118-5][P2] guards all 3 null-party ExploreScene sites (HUD onSwitchActive, requestAttemptPact, mapKeyToInput) with zero TypeError', () => {
    const { env, scene, access } = createBootedSceneWithStage();
    try {
      const dispatchSpy = vi.spyOn(access, 'dispatch').mockImplementation(() => {});

      // Site 3: mapKeyToInput Digit1/Digit2/Digit3 in explore with party: null
      const baseRun = access.runState!;
      access.runState = {
        ...baseRun,
        phase: 'explore',
        party: null as unknown as RunState['party'],
      };
      expect(() => access.mapKeyToInput('Digit1', false)).not.toThrow();
      expect(() => access.mapKeyToInput('Digit2', false)).not.toThrow();
      expect(() => access.mapKeyToInput('Digit3', false)).not.toThrow();
      expect(access.mapKeyToInput('Digit1', false)).toBeNull();
      expect(access.mapKeyToInput('Digit2', false)).toBeNull();
      expect(access.mapKeyToInput('Digit3', false)).toBeNull();

      // Site 1: HUD onSwitchActive callback (ExploreScene:9612-9613) with party: null
      const partyBtns = env.host.querySelectorAll('.nc-party-slot');
      expect(partyBtns.length).toBeGreaterThan(0);
      for (const btn of partyBtns) {
        expect(() => btn.dispatchClick()).not.toThrow();
      }
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Site 2: requestAttemptPact (ExploreScene:14595-14681) with party: null in active battle
      const { preState, triggerDir } = findEncounterApproach(3);
      const battleState = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
      expect(battleState.phase).toBe('battle');
      expect(battleState.battle).not.toBeNull();

      access.runState = {
        ...battleState,
        party: null as unknown as RunState['party'],
      };
      expect(() => access.requestAttemptPact()).not.toThrow();
      expect(() => access.requestAttemptPact({ codexOnly: true })).not.toThrow();
      expect(dispatchSpy).toHaveBeenCalled();

      // [P2-2] party.maxSize <= 0 (0, -1, 0.5) must fall back to 3 and NEVER treat an empty / 1-member party as full
      const pactBattleReady = {
        ...battleState.battle!,
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: battleState.battle!.enemies[0]!.uid,
        pactFactors: {
          ...battleState.battle!.pactFactors,
          conditionMet: true,
        },
      };
      const oneMember = battleState.party.members.slice(0, 1);
      for (const badMaxSize of [0, -1, 0.5]) {
        // (a) Empty party with codexOnly -> must NOT attach replaceSlotIndex: -1
        dispatchSpy.mockClear();
        access.runState = {
          ...battleState,
          battle: pactBattleReady,
          party: {
            ...battleState.party,
            members: [],
            activeIndex: 0,
            maxSize: badMaxSize as unknown as 3,
          },
        };
        access.requestAttemptPact({ codexOnly: true });
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'attempt_pact', targetIndex: 0 });

        // (b) 1-member party with codexOnly -> must NOT attach replaceSlotIndex: -1
        dispatchSpy.mockClear();
        access.runState = {
          ...battleState,
          battle: pactBattleReady,
          party: {
            ...battleState.party,
            members: oneMember,
            activeIndex: 0,
            maxSize: badMaxSize as unknown as 3,
          },
        };
        access.requestAttemptPact({ codexOnly: true });
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'attempt_pact', targetIndex: 0 });

        // (c) 1-member party normal pact -> must NOT open full-party replace modal, must dispatch directly
        dispatchSpy.mockClear();
        access.requestAttemptPact();
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'attempt_pact', targetIndex: 0 });
      }
    } finally {
      scene.dispose();
    }
  });

  it('maintains bare-prototype-stub safety across all modified methods and preserves all 14 protected ExploreScene anchors + zero forbidden terms', () => {
    // [P2-3] Completely bare Object.create(ExploreScene.prototype) with runState === undefined must NOT throw!
    const freshBareStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR118Access;
    expect(() => freshBareStub.requestAttemptPact()).not.toThrow();
    expect(() => freshBareStub.flushBattleRelicSynergyHudBoundsRefresh(true)).not.toThrow();

    // [P2-3] Bare prototype stub in battle with full 3-member party & undefined / non-function pactReplaceModal.open
    const { preState, triggerDir } = findEncounterApproach(3);
    const fullBattleState = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
    const readyFullBattleState: RunState = {
      ...fullBattleState,
      battle: {
        ...fullBattleState.battle!,
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: fullBattleState.battle!.enemies[0]!.uid,
        pactFactors: {
          ...fullBattleState.battle!.pactFactors,
          conditionMet: true,
        },
      },
    };

    const stubNoModal = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR118Access & {
      pactReplaceModal?: unknown;
    };
    const stubDispatch = vi.fn();
    stubNoModal.isPreview = false;
    stubNoModal.runState = readyFullBattleState;
    stubNoModal.dispatch = stubDispatch;
    // pactReplaceModal is undefined on bare stub -> must NOT enter picker or throw
    expect(() => stubNoModal.requestAttemptPact()).not.toThrow();
    expect(stubDispatch).toHaveBeenCalledTimes(1);

    // Non-function pactReplaceModal.open -> must NOT throw
    stubDispatch.mockClear();
    stubNoModal.pactReplaceModal = { open: 'not-a-fn' };
    expect(() => stubNoModal.requestAttemptPact()).not.toThrow();
    expect(stubDispatch).toHaveBeenCalledTimes(1);

    // Callable pactReplaceModal.open with partial currentVm (missing foes, non-array party, missing codex) -> must NOT throw
    const modalOpenSpy = vi.fn();
    const stubPartialVm = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR118Access & {
      pactReplaceModal?: unknown;
    };
    stubPartialVm.isPreview = false;
    stubPartialVm.runState = readyFullBattleState;
    stubPartialVm.dispatch = vi.fn();
    stubPartialVm.pactReplaceModal = { open: modalOpenSpy };
    stubPartialVm.currentVm = { battle: {}, party: null } as unknown as UiViewModel;
    expect(() => stubPartialVm.requestAttemptPact()).not.toThrow();
    expect(modalOpenSpy).toHaveBeenCalledTimes(1);

    const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR118Access;

    // 1. Bare prototype stub safety on remaining modified methods
    stub.sceneCreated = true;
    stub.cleanedUp = false;
    stub.battleSynergyHudBoundsDirty = true;
    expect(() => stub.flushBattleRelicSynergyHudBoundsRefresh(true)).not.toThrow();

    stub.isPreview = false;
    stub.dispatch = () => {};
    stub.runState = {
      phase: 'explore',
      party: null,
    } as unknown as RunState;
    expect(() => stub.mapKeyToInput('Digit1', false)).not.toThrow();
    expect(stub.mapKeyToInput('Digit1', false)).toBeNull();
    expect(() => stub.requestAttemptPact()).not.toThrow();

    // 2. Protected ExploreScene anchors, P2-1 typeof shrineOfferModal.isOpen guards & zero forbidden terms
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r118-deferred-battle-exit-frame-split.test.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();

    // [P2-1] Both R118 shrineOfferModal.isOpen guards must verify typeof === 'function' before calling
    const flushDeferredIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    expect(flushDeferredIdx).toBeGreaterThan(0);
    const flushDeferredSlice = sceneSrc.slice(flushDeferredIdx, flushDeferredIdx + 700);
    expect(flushDeferredSlice).toContain("typeof this.shrineOfferModal?.isOpen === 'function'");
    expect(flushDeferredSlice).not.toContain('shrineOfferModal?.isOpen?.()');

    const flushBoundsIdx = sceneSrc.indexOf('private flushBattleRelicSynergyHudBoundsRefresh(');
    expect(flushBoundsIdx).toBeGreaterThan(0);
    const flushBoundsSlice = sceneSrc.slice(flushBoundsIdx, flushBoundsIdx + 2400);
    expect(flushBoundsSlice).toContain("typeof this.shrineOfferModal?.isOpen === 'function'");
    expect(flushBoundsSlice).not.toContain('shrineOfferModal?.isOpen?.()');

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
