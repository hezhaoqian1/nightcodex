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
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  MAX_DECLINED_ELITE_TRIALS_TRACKED,
  filterSuppressedEliteTrialMoveEvents,
  findResolvedEliteTrialChoiceEvent,
  formatSuppressedEliteTrialWalkWhisper,
  hasBlockingHigherPriorityExploreOffer,
  hasEnteredEliteTrialEvent,
  hasUrgentExploreMoveEvent,
  recordDeclinedEliteTrialKey,
  resolveEliteTrialDeclineKeyAtPos,
  resolvePendingEliteTrialDeclineKey,
} from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  stateHash,
  type Direction,
  type DungeonFloor,
  type EliteTrialNode,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR161Access {
  runState: RunState | null;
  currentVm: UiViewModel | null;
  eliteTrialModal: { isOpen(): boolean } | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  audio: {
    playCue?: (cue: string, opts?: unknown) => void;
    playEliteTrialSfx?: (opts?: unknown) => void;
  } | null;
  declinedEliteTrialKeys: Set<string>;
  suppressedEliteTrialWalkWhisper: string | null;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkDirs: Uint8Array;
  exploreAutoWalkStepX: Int16Array;
  exploreAutoWalkStepY: Int16Array;
  exploreAutoWalkRunFloor: number;
  exploreAutoWalkFloor: number;
  exploreAutoWalkExpectedX: number;
  exploreAutoWalkExpectedY: number;
  exploreAutoWalkTargetX: number;
  exploreAutoWalkTargetY: number;
  exploreAutoWalkCooldownSec: number;
  stageDungeonView: { readonly width: number; readonly height: number } | null;
  create(): void;
  dispose(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  handleEliteTrialChoice(choice: 'accept' | 'leave'): void;
  onKeyDown(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
  hasActiveExploreAutoWalk(): boolean;
  resolveExploreStageClickAction(stageX: number, stageY: number): Input | null;
  rehydrateStateForRecreate(): void;
  clearTransientFloorAndBattleRefs(): void;
}

class FakeEl {
  public readonly tagName: string;
  public _className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public tabIndex = -1;
  public style: Record<string, string> = {};
  public dataset: Record<string, string> = {};
  public children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  private _text = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
  }

  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HOST') {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = val;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children = [];
  }

  get classList() {
    return {
      add: (...cls: string[]) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        this._className = [...set].join(' ');
      },
      remove: (...cls: string[]) => {
        const drop = new Set(cls);
        this._className = this._className
          .split(/\s+/)
          .filter((c) => c.length > 0 && !drop.has(c))
          .join(' ');
      },
      toggle: (cls: string, force?: boolean) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        const want = force ?? !set.has(cls);
        if (want) set.add(cls);
        else set.delete(cls);
        this._className = [...set].join(' ');
        return want;
      },
      contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    };
  }

  appendChild(child: FakeEl): FakeEl {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<FakeEl | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this._text += node;
      } else {
        this.appendChild(node);
      }
    }
  }

  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  focus(): void {
    if (typeof document !== 'undefined') {
      (document as unknown as { activeElement: unknown }).activeElement = this;
    }
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  getContext(): null {
    return null;
  }
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

interface EnvHandle {
  readonly host: FakeEl;
  readonly storage: StorageLike;
  readonly restore: () => void;
}

function installBrowserEnv(search: string, storage: StorageLike = createMemoryStorage()): EnvHandle {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  const body = new FakeEl('body');
  const host = new FakeEl('host');
  body.appendChild(host);

  const winListeners = new Map<string, Array<(ev?: unknown) => void>>();
  const docObj = {
    body,
    documentElement: body,
    activeElement: body as unknown,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const winObj = {
    location: { search },
    localStorage: storage,
    document: docObj,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
    addEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

  return {
    host,
    storage,
    restore: () => {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    },
  };
}

function makeKeyEvent(code: string, key = ''): KeyboardEvent {
  return {
    code,
    key,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

function findAdjacentWalkablePoint(
  floor: DungeonFloor,
  origin: Point,
): {
  readonly pos: Point;
  readonly dirToOrigin: Direction;
  readonly dirFromOrigin: Direction;
} {
  const candidates: ReadonlyArray<{
    readonly dx: number;
    readonly dy: number;
    readonly fromOrigin: Direction;
    readonly toOrigin: Direction;
  }> = [
    { dx: -1, dy: 0, fromOrigin: 'left', toOrigin: 'right' },
    { dx: 1, dy: 0, fromOrigin: 'right', toOrigin: 'left' },
    { dx: 0, dy: -1, fromOrigin: 'up', toOrigin: 'down' },
    { dx: 0, dy: 1, fromOrigin: 'down', toOrigin: 'up' },
  ];
  for (const c of candidates) {
    const x = origin.x + c.dx;
    const y = origin.y + c.dy;
    if (x < 0 || y < 0 || x >= floor.width || y >= floor.height) continue;
    const tile = floor.tiles[y * floor.width + x];
    if (tile === 'wall') continue;
    const hasEnc = (floor.encounters ?? []).some(
      (e) => e != null && !e.resolved && e.pos.x === x && e.pos.y === y,
    );
    if (hasEnc) continue;
    return { pos: { x, y }, dirFromOrigin: c.fromOrigin, dirToOrigin: c.toOrigin };
  }
  throw new Error(`No walkable adjacent tile around (${origin.x}, ${origin.y})`);
}

function buildControlledCorridorRun(
  seed: number,
  options?: {
    readonly extraTrials?: readonly EliteTrialNode[];
    readonly encounters?: DungeonFloor['encounters'];
    readonly playerPos?: Point;
  },
): {
  readonly state: RunState;
  readonly trial: EliteTrialNode;
} {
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

  const width = 11;
  const height = 7;
  const tiles = new Array<DungeonFloor['tiles'][number]>(width * height).fill('wall');
  const explored = new Array<boolean>(width * height).fill(false);
  const visible = new Array<boolean>(width * height).fill(false);
  for (let x = 1; x <= 9; x += 1) {
    const idx = 3 * width + x;
    tiles[idx] = 'floor';
    explored[idx] = true;
    visible[idx] = true;
  }
  const trial: EliteTrialNode = {
    id: 'elite_trial_f1_0',
    pos: { x: 5, y: 3 },
    kind: 'ember_crucible',
    rewardKind: 'rare_relic',
    resolved: false,
  };
  const floor: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    explored,
    visible,
    playerPos: options?.playerPos ?? { x: 4, y: 3 },
    stairsPos: { x: 9, y: 3 },
    stairsUnlocked: true,
    encounters: options?.encounters ?? [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    traps: [],
    secretRooms: [],
    eliteTrials: [trial, ...(options?.extraTrials ?? [])],
  };

  return {
    state: {
      ...base,
      dungeon: floor,
    },
    trial,
  };
}

let activeEnv: EnvHandle | null = null;
let activeScene: ExploreSceneR161Access | null = null;

afterEach(() => {
  try {
    activeScene?.dispose();
  } catch {
    // Cleanup best-effort
  }
  activeScene = null;
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R161-Play-2] Elite Trial [2] 暂离 anti-repop UX & intentional re-open contract', () => {
  it('reproduces live seed=20270215 1F: first step opens modal, [2] 暂离 suppresses 3x walk-over re-pops while preserving save validity, held movement & [E] re-entry', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('?new=1&seed=20270215', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR161Access;
    activeScene = scene;
    scene.create();

    const bootState = scene.runState!;
    expect(bootState.seed).toBe(20270215);
    expect(bootState.eliteTrialMode).toBe(true);
    const trial = bootState.dungeon.eliteTrials?.[0];
    expect(trial).toBeDefined();
    expect(trial!.id).toBe('elite_trial_f1_0');
    expect(Number.isInteger(trial!.pos.x) && Number.isInteger(trial!.pos.y)).toBe(true);

    // Place party adjacent to the 1F Elite Trial with nearby encounters cleared for deterministic walk-overs
    const adj = findAdjacentWalkablePoint(bootState.dungeon, trial!.pos);
    scene.runState = {
      ...bootState,
      dungeon: {
        ...bootState.dungeon,
        playerPos: adj.pos,
        encounters: [],
      },
    };
    scene.refreshViewModel();

    const playTrialSfxSpy = vi.fn();
    const playCueSpy = vi.fn();
    scene.audio = {
      playCue: playCueSpy,
      playEliteTrialSfx: playTrialSfxSpy,
    };

    // 1. First step onto the altar -> modal MUST open normally
    scene.dispatch({ type: 'move', dir: adj.dirToOrigin });
    expect(scene.runState!.dungeon.playerPos).toEqual(trial!.pos);
    expect(scene.runState!.pendingEliteTrialId).toBe(trial!.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    expect(playTrialSfxSpy).toHaveBeenCalledWith({ kind: 'enter' });

    // 2. Player presses [2] 暂离 -> modal closes, trial remains unresolved
    scene.handleEliteTrialChoice('leave');
    expect(scene.runState!.pendingEliteTrialId).toBeUndefined();
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.runState!.dungeon.eliteTrials?.[0]?.resolved).toBe(false);

    playTrialSfxSpy.mockClear();
    playCueSpy.mockClear();

    // 3. Backtrack / walk past the same altar 3 times -> ZERO modal re-pops, ZERO softlock, ZERO trial SFX spam!
    for (let pass = 1; pass <= 3; pass += 1) {
      scene.dispatch({ type: 'move', dir: adj.dirFromOrigin });
      expect(scene.runState!.dungeon.playerPos).toEqual(adj.pos);

      // Simulate held movement while stepping back onto the declined altar
      scene.heldMoveDirs = [{ code: 'KeyD', dir: adj.dirToOrigin }];
      scene.dispatch({ type: 'move', dir: adj.dirToOrigin });

      expect(scene.runState!.dungeon.playerPos).toEqual(trial!.pos);
      expect(scene.runState!.pendingEliteTrialId).toBeUndefined();
      expect(scene.eliteTrialModal?.isOpen()).toBe(false);
      // Held movement MUST NOT be dropped when walking over a declined altar
      expect(scene.heldMoveDirs.length).toBe(1);
      // Whisper explains how to intentionally re-open via [E] or clicking the altar tile
      expect(scene.currentVm?.latestEventLine ?? '').toContain('已暂离精锐试炼坛');
      expect(scene.currentVm?.latestEventLine ?? '').toContain('[E]');
    }

    // No enter/decline trial bell spam across the 3 walk-overs, while footsteps still fire
    expect(playTrialSfxSpy).not.toHaveBeenCalled();
    expect(playCueSpy.mock.calls.some((call) => call[0] === 'footstep')).toBe(true);

    // Next step off the tile clears the transient suppressed-walk whisper
    scene.dispatch({ type: 'move', dir: adj.dirFromOrigin });
    expect(scene.suppressedEliteTrialWalkWhisper).toBeNull();
    scene.dispatch({ type: 'move', dir: adj.dirToOrigin });
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);

    // Canonical RunState after suppressed walk-over passes strict anti-tamper save/load validation
    const saveRes = saveRunState(scene.runState!, storage);
    expect(saveRes.ok).toBe(true);
    const loadRes = loadRunSave(storage);
    expect(loadRes.status).toBe('ok');
    if (loadRes.status === 'ok') {
      expect(stateHash(loadRes.data.state)).toBe(stateHash(scene.runState!));
    }

    // 4. Intentional re-entry via [E] key while standing on the altar -> modal MUST re-open immediately!
    scene.heldMoveDirs = [];
    scene.onKeyDown(makeKeyEvent('KeyE', 'e'));
    expect(scene.runState!.pendingEliteTrialId).toBe(trial!.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    expect(playTrialSfxSpy).toHaveBeenCalledWith({ kind: 'enter' });

    // 5. Intentional accept [1] enters trial battle cleanly and removes the declined key
    scene.handleEliteTrialChoice('accept');
    expect(scene.runState!.phase).toBe('battle');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.declinedEliteTrialKeys.size).toBe(0);
  });

  it('allows click-to-move auto-walk to pass smoothly through a declined Elite Trial altar without halting or popping modal', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('?new=1&seed=16102', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR161Access;
    activeScene = scene;
    scene.create();

    const { state, trial } = buildControlledCorridorRun(16102);
    scene.runState = state;
    scene.refreshViewModel();

    // First entry onto (5, 3) -> opens modal -> [2] 暂离
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);

    // Step left to (3, 3)
    scene.dispatch({ type: 'move', dir: 'left' });
    scene.dispatch({ type: 'move', dir: 'left' });
    expect(scene.runState!.dungeon.playerPos).toEqual({ x: 3, y: 3 });

    // Arm auto-walk path across the declined trial at (5, 3) to destination (7, 3)
    // Steps: (4,3) -> (5,3)[T] -> (6,3) -> (7,3)
    scene.exploreAutoWalkDirs = new Uint8Array([3, 3, 3, 3]); // right = 3
    scene.exploreAutoWalkStepX = new Int16Array([4, 5, 6, 7]);
    scene.exploreAutoWalkStepY = new Int16Array([3, 3, 3, 3]);
    scene.exploreAutoWalkLen = 4;
    scene.exploreAutoWalkHead = 1;
    scene.exploreAutoWalkRunFloor = scene.runState!.floor;
    scene.exploreAutoWalkFloor = scene.runState!.dungeon.floorIndex;
    scene.exploreAutoWalkExpectedX = 4;
    scene.exploreAutoWalkExpectedY = 3;
    scene.exploreAutoWalkTargetX = 7;
    scene.exploreAutoWalkTargetY = 3;
    scene.exploreAutoWalkCooldownSec = 0.05;

    // First step to (4, 3)
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.runState!.dungeon.playerPos).toEqual({ x: 4, y: 3 });
    expect(scene.hasActiveExploreAutoWalk()).toBe(true);

    // Tick auto-walk step 2 -> onto declined trial (5, 3): MUST NOT halt or pop modal!
    scene.update(100, 50);
    expect(scene.runState!.dungeon.playerPos).toEqual(trial.pos);
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.hasActiveExploreAutoWalk()).toBe(true);

    // Tick auto-walk step 3 (3 x 50ms = 150ms > HOLD_MOVE_INTERVAL_SEC=140ms) -> continues straight to (6, 3)!
    scene.update(150, 50);
    scene.update(200, 50);
    scene.update(250, 50);
    expect(scene.runState!.dungeon.playerPos).toEqual({ x: 6, y: 3 });
    expect(scene.hasActiveExploreAutoWalk()).toBe(true);

    // Tick auto-walk step 4 -> arrives cleanly at (7, 3)!
    scene.update(300, 50);
    scene.update(350, 50);
    scene.update(400, 50);
    expect(scene.runState!.dungeon.playerPos).toEqual({ x: 7, y: 3 });
    expect(scene.hasActiveExploreAutoWalk()).toBe(false);
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
  });

  it('isolates distinct trials on the same floor, persists decline across normal battles, and clears on floor descent, restart, recreate, and dispose', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('?new=1&seed=16103', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR161Access;
    activeScene = scene;
    scene.create();

    const secondTrial: EliteTrialNode = {
      id: 'elite_trial_f1_1',
      pos: { x: 7, y: 3 },
      kind: 'echo_duel',
      rewardKind: 'high_bond_sigil',
      resolved: false,
    };
    const { state, trial } = buildControlledCorridorRun(16103, {
      extraTrials: [secondTrial],
    });
    scene.runState = state;
    scene.refreshViewModel();

    // 1. Enter & decline trial A at (5, 3)
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.declinedEliteTrialKeys.size).toBe(1);

    // 2. Walk onto DISTINCT trial B at (7, 3) -> MUST still open normally on first encounter!
    scene.dispatch({ type: 'move', dir: 'right' }); // (6, 3)
    scene.dispatch({ type: 'move', dir: 'right' }); // (7, 3)
    expect(scene.runState!.pendingEliteTrialId).toBe(secondTrial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.declinedEliteTrialKeys.size).toBe(2);

    // 3. Self-tile interact via Enter key & self-tile click re-opens modal; declining again keeps suppression
    scene.onKeyDown(makeKeyEvent('Enter', 'Enter'));
    expect(scene.runState!.pendingEliteTrialId).toBe(secondTrial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);

    // Self-tile click via resolveExploreStageClickAction -> { type: 'interact' } -> re-opens modal
    const selfClickAction = scene.resolveExploreStageClickAction(640, 360);
    expect(selfClickAction).toEqual({ type: 'interact' });
    scene.dispatch(selfClickAction!);
    expect(scene.runState!.pendingEliteTrialId).toBe(secondTrial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);

    // 3b. Normal roamer battle on the SAME floor preserves declined suppression upon return to explore!
    scene.runState = {
      ...scene.runState!,
      dungeon: {
        ...scene.runState!.dungeon,
        encounters: [
          {
            id: 'enc_same_floor_roamer',
            speciesId: 'corrode_moss',
            pos: { x: 8, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      },
    };
    scene.refreshViewModel();
    scene.dispatch({ type: 'move', dir: 'right' }); // step into roamer at (8, 3) -> battle!
    expect(scene.runState!.phase).toBe('battle');
    expect(scene.declinedEliteTrialKeys.size).toBe(2);
    // Flee back to explore on same floor -> walk back onto trial B at (7, 3) -> STILL suppressed!
    scene.dispatch({ type: 'flee' });
    if (scene.runState!.phase === 'battle') {
      // Deterministic fallback if first flee roll missed
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        battle: null,
        dungeon: { ...scene.runState!.dungeon, playerPos: { x: 8, y: 3 }, encounters: [] },
      };
      scene.refreshViewModel();
    } else {
      scene.runState = {
        ...scene.runState!,
        dungeon: { ...scene.runState!.dungeon, playerPos: { x: 8, y: 3 }, encounters: [] },
      };
      scene.refreshViewModel();
    }
    scene.dispatch({ type: 'move', dir: 'left' }); // back onto declined trial B (7, 3)
    expect(scene.runState!.dungeon.playerPos).toEqual(secondTrial.pos);
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.runState!.pendingEliteTrialId).toBeUndefined();

    // 4. Floor descent (moving to stairs at (9, 3) & descending to 2F) clears declined keys!
    scene.dispatch({ type: 'move', dir: 'right' }); // (8, 3)
    scene.dispatch({ type: 'move', dir: 'right' }); // (9, 3) stairs
    scene.dispatch({ type: 'descend' });
    expect(scene.runState!.floor).toBe(2);
    expect(scene.declinedEliteTrialKeys.size).toBe(0);
    expect(scene.suppressedEliteTrialWalkWhisper).toBeNull();

    // 5. Re-seed floor 1, decline trial A, then restart -> clears declined keys so trial A pops again!
    scene.runState = buildControlledCorridorRun(16103).state;
    scene.refreshViewModel();
    scene.dispatch({ type: 'move', dir: 'right' });
    scene.handleEliteTrialChoice('leave');
    expect(scene.declinedEliteTrialKeys.size).toBe(1);

    scene.launchHubRun({ ensureMeta: false, seedOverride: 16103 });
    expect(scene.declinedEliteTrialKeys.size).toBe(0);
    scene.runState = buildControlledCorridorRun(16103).state;
    scene.refreshViewModel();
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.runState!.pendingEliteTrialId).toBe(trial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);

    // 6. Decline, then verify rehydrateStateForRecreate & dispose clear everything cleanly
    scene.handleEliteTrialChoice('leave');
    expect(scene.declinedEliteTrialKeys.size).toBe(1);
    scene.rehydrateStateForRecreate();
    expect(scene.declinedEliteTrialKeys.size).toBe(0);
    expect(scene.suppressedEliteTrialWalkWhisper).toBeNull();

    recordDeclinedEliteTrialKey(scene.declinedEliteTrialKeys, 'k1');
    scene.suppressedEliteTrialWalkWhisper = 'stale';
    scene.dispose();
    expect(scene.declinedEliteTrialKeys.size).toBe(0);
    expect(scene.suppressedEliteTrialWalkWhisper).toBeNull();
  });

  it('[R2-P1] dispatch(move) while a previously declined Elite Trial is intentionally re-opened leaves modal & pendingEliteTrialId open without auto-leaving or false whisper', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('?new=1&seed=16105', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR161Access;
    activeScene = scene;
    scene.create();

    const { state, trial } = buildControlledCorridorRun(16105);
    scene.runState = state;
    scene.refreshViewModel();

    const playTrialSfxSpy = vi.fn();
    const playCueSpy = vi.fn();
    scene.audio = {
      playCue: playCueSpy,
      playEliteTrialSfx: playTrialSfxSpy,
    };

    // 1. Step onto trial (5, 3) -> opens -> [2] 暂离 -> declined key recorded
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.runState!.pendingEliteTrialId).toBe(trial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    scene.handleEliteTrialChoice('leave');
    expect(scene.runState!.pendingEliteTrialId).toBeUndefined();
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
    expect(scene.declinedEliteTrialKeys.size).toBe(1);

    // 2. Intentionally re-open via [E] / interact while standing on the altar
    scene.dispatch({ type: 'interact' });
    expect(scene.runState!.pendingEliteTrialId).toBe(trial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    playTrialSfxSpy.mockClear();
    playCueSpy.mockClear();

    // 3. Dispatch { type: 'move', dir: 'left' } while intentionally re-opened modal is active
    // Sim emits action_ignored(pending_elite_trial_choice); scene MUST NOT auto-leave or close modal!
    scene.dispatch({ type: 'move', dir: 'left' });
    expect(scene.runState!.dungeon.playerPos).toEqual(trial.pos);
    expect(scene.runState!.pendingEliteTrialId).toBe(trial.id);
    expect(scene.eliteTrialModal?.isOpen()).toBe(true);
    expect(scene.suppressedEliteTrialWalkWhisper).toBeNull();
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('已暂离精锐试炼坛');
    expect(scene.runState!.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'move',
        reason: 'pending_elite_trial_choice',
      },
    ]);
    expect(playTrialSfxSpy).not.toHaveBeenCalled();

    // 4. Subsequent explicit [1] accept still launches the trial battle cleanly
    scene.handleEliteTrialChoice('accept');
    expect(scene.runState!.phase).toBe('battle');
    expect(scene.eliteTrialModal?.isOpen()).toBe(false);
  });

  it('[R2-P2] recordDeclinedEliteTrialKey handles revoked-Proxy Set and evicts non-string head entries to stay <= MAX_DECLINED_ELITE_TRIALS_TRACKED', () => {
    // 1. Revoked Proxy Set must not throw
    const revSet = Proxy.revocable(new Set<string>(), {});
    revSet.revoke();
    expect(() => recordDeclinedEliteTrialKey(revSet.proxy, 'trial_revoked')).not.toThrow();

    // 2. Pre-seeded non-string heads (null, undefined, number, object, Symbol) must be evicted properly
    const mixedSet = new Set<unknown>();
    mixedSet.add(null);
    mixedSet.add(undefined);
    mixedSet.add(42);
    mixedSet.add({ fake: true });
    mixedSet.add(Symbol('bad'));
    for (let i = 0; i < MAX_DECLINED_ELITE_TRIALS_TRACKED; i += 1) {
      mixedSet.add(`existing_${i}`);
    }
    expect(mixedSet.size).toBe(MAX_DECLINED_ELITE_TRIALS_TRACKED + 5);

    recordDeclinedEliteTrialKey(mixedSet as unknown as Set<string>, 'fresh_key');
    expect(mixedSet.size).toBe(MAX_DECLINED_ELITE_TRIALS_TRACKED);
    expect(mixedSet.has(null)).toBe(false);
    expect(mixedSet.has(undefined)).toBe(false);
    expect(mixedSet.has(42)).toBe(false);
    expect(mixedSet.has('fresh_key')).toBe(true);

    // Adding more keys continues evicting cleanly without exceeding cap
    for (let i = 0; i < 10; i += 1) {
      recordDeclinedEliteTrialKey(mixedSet as unknown as Set<string>, `extra_${i}`);
      expect(mixedSet.size).toBeLessThanOrEqual(MAX_DECLINED_ELITE_TRIALS_TRACKED);
    }
  });

  it('[R2-P2] filterSuppressedEliteTrialMoveEvents drops entries with throwing type getters or non-string/Symbol type', () => {
    const throwingTypeEv = Object.defineProperty({}, 'type', {
      enumerable: true,
      get() {
        throw new Error('boom type getter');
      },
    });
    const symbolTypeEv = { type: Symbol('fake_event') };
    const numberTypeEv = { type: 123 };
    const nullTypeEv = { type: null };
    const validMoved: SimEvent = {
      type: 'moved',
      dir: 'right',
      from: { x: 4, y: 3 },
      to: { x: 5, y: 3 },
      floor: 1,
    };
    const enteredEv: SimEvent = {
      type: 'elite_trial_entered',
      eliteTrialId: 'elite_trial_f1_0',
      kind: 'ember_crucible',
      rewardKind: 'rare_relic',
      pos: { x: 5, y: 3 },
    };

    const filtered = filterSuppressedEliteTrialMoveEvents([
      throwingTypeEv,
      symbolTypeEv,
      numberTypeEv,
      nullTypeEv,
      enteredEv,
      validMoved,
    ] as unknown as readonly SimEvent[]);

    expect(filtered).toEqual([validMoved]);

    // hasEnteredEliteTrialEvent: genuine entered matches, action_ignored / mismatch / throwing / revoked / sparse fail closed
    expect(hasEnteredEliteTrialEvent([validMoved, enteredEv], 'elite_trial_f1_0')).toBe(true);
    expect(hasEnteredEliteTrialEvent([validMoved, enteredEv], 'other_trial')).toBe(false);
    expect(
      hasEnteredEliteTrialEvent(
        [{ type: 'action_ignored', inputType: 'move', reason: 'pending_elite_trial_choice' }],
        'elite_trial_f1_0',
      ),
    ).toBe(false);
    expect(
      hasEnteredEliteTrialEvent(
        [throwingTypeEv, symbolTypeEv] as unknown as readonly SimEvent[],
        'elite_trial_f1_0',
      ),
    ).toBe(false);
    const revEvents = Proxy.revocable([enteredEv], {});
    revEvents.revoke();
    expect(hasEnteredEliteTrialEvent(revEvents.proxy, 'elite_trial_f1_0')).toBe(false);
    const sparseCheck = new Array<SimEvent>(5_000_000);
    sparseCheck[0] = validMoved;
    const t0 = performance.now();
    expect(hasEnteredEliteTrialEvent(sparseCheck, 'elite_trial_f1_0')).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('hardens all pure anti-repop helpers against null, revoked Proxies, sparse 5M arrays (<50ms), higher-priority offers, and bounded Set cap', () => {
    // 1. Bounded Set cap (<= MAX_DECLINED_ELITE_TRIALS_TRACKED = 32)
    const keys = new Set<string>();
    for (let i = 0; i < MAX_DECLINED_ELITE_TRIALS_TRACKED + 10; i += 1) {
      recordDeclinedEliteTrialKey(keys, `trial_${i}`);
    }
    expect(keys.size).toBe(MAX_DECLINED_ELITE_TRIALS_TRACKED);
    expect(keys.has('trial_0')).toBe(false);
    expect(keys.has(`trial_${MAX_DECLINED_ELITE_TRIALS_TRACKED + 9}`)).toBe(true);
    recordDeclinedEliteTrialKey(keys, '');
    recordDeclinedEliteTrialKey(null, 'x');
    expect(keys.size).toBe(MAX_DECLINED_ELITE_TRIALS_TRACKED);

    // 2. Higher-priority pending offers fail closed (return true)
    const { state, trial } = buildControlledCorridorRun(16104);
    const pendingTrialState: RunState = {
      ...state,
      dungeon: { ...state.dungeon, playerPos: trial.pos },
      pendingEliteTrialId: trial.id,
    };
    expect(resolvePendingEliteTrialDeclineKey(pendingTrialState)).toBe(
      `16104|1|${state.dungeon.floorIndex}|elite_trial_f1_0|5,3`,
    );
    expect(resolveEliteTrialDeclineKeyAtPos(pendingTrialState, trial.id)).toBe(
      `16104|1|${state.dungeon.floorIndex}|elite_trial_f1_0|5,3`,
    );
    expect(hasBlockingHigherPriorityExploreOffer(pendingTrialState)).toBe(false);
    expect(
      hasBlockingHigherPriorityExploreOffer({
        ...pendingTrialState,
        pendingShrineOffer: { shrineId: 's1', relicIds: ['relic_a'] },
      }),
    ).toBe(true);
    expect(
      hasBlockingHigherPriorityExploreOffer({
        ...pendingTrialState,
        pendingVaultId: 'vault_1',
      }),
    ).toBe(true);
    expect(
      hasBlockingHigherPriorityExploreOffer({
        ...pendingTrialState,
        pendingAltarId: 'altar_1',
      }),
    ).toBe(true);
    expect(
      hasBlockingHigherPriorityExploreOffer({
        ...pendingTrialState,
        pendingSanctuaryId: 'sanc_1',
      }),
    ).toBe(true);
    expect(
      hasBlockingHigherPriorityExploreOffer({
        ...pendingTrialState,
        party: {
          ...pendingTrialState.party,
          members: pendingTrialState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
      }),
    ).toBe(true);

    // 3. Event filtering & urgent move event detection
    const sampleEvents: SimEvent[] = [
      { type: 'moved', dir: 'right', from: { x: 4, y: 3 }, to: { x: 5, y: 3 }, floor: 1 },
      {
        type: 'elite_trial_entered',
        eliteTrialId: trial.id,
        kind: trial.kind,
        rewardKind: trial.rewardKind,
        pos: trial.pos,
      },
    ];
    const filtered = filterSuppressedEliteTrialMoveEvents(sampleEvents);
    expect(filtered.length).toBe(1);
    expect(filtered[0]?.type).toBe('moved');
    expect(hasUrgentExploreMoveEvent(filtered)).toBe(false);
    expect(
      hasUrgentExploreMoveEvent([
        ...filtered,
        {
          type: 'corrode_tide_surge',
          pos: trial.pos,
          actorUid: null,
          damage: 4,
          floorTurn: 5,
        },
      ]),
    ).toBe(true);
    expect(formatSuppressedEliteTrialWalkWhisper(18)).toBe(
      '#18 已暂离精锐试炼坛 · 按 [E] 或点击脚下古坛可重开',
    );
    expect(formatSuppressedEliteTrialWalkWhisper(0)).toBe(
      '已暂离精锐试炼坛 · 按 [E] 或点击脚下古坛可重开',
    );

    // 4. Revoked Proxy & 5M sparse arrays fail closed in < 50ms
    const revState = Proxy.revocable(pendingTrialState, {});
    revState.revoke();
    expect(resolvePendingEliteTrialDeclineKey(revState.proxy)).toBeNull();
    expect(resolveEliteTrialDeclineKeyAtPos(revState.proxy, trial.id)).toBeNull();
    expect(findResolvedEliteTrialChoiceEvent(revState.proxy)).toBeNull();
    expect(hasBlockingHigherPriorityExploreOffer(revState.proxy)).toBe(true);

    const sparseEvents = new Array<SimEvent>(5_000_000);
    sparseEvents[0] = sampleEvents[0]!;
    sparseEvents[1] = sampleEvents[1]!;
    const t0 = performance.now();
    const sparseFiltered = filterSuppressedEliteTrialMoveEvents(sparseEvents);
    expect(sparseFiltered.length).toBe(1);
    expect(hasUrgentExploreMoveEvent(sparseEvents)).toBe(false);
    expect(
      resolvePendingEliteTrialDeclineKey({
        ...pendingTrialState,
        dungeon: {
          ...pendingTrialState.dungeon,
          eliteTrials: new Array<EliteTrialNode>(5_000_000),
        },
      }),
    ).toBeNull();
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('preserves protected anchors, zero forbidden terms, zero literal star glyphs, and zero deep ../sim/* imports', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const helpersSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r161-play2-elite-trial-leave-anti-repop.test.ts'),
      'utf8',
    );

    // Protected anchor 0: DEFAULT_MAX_FLOORS
    expect(sceneSrc).toContain('const DEFAULT_MAX_FLOORS = 5;');

    // Protected anchor 1: dispatch -> boundOutroUnitIds.clear() <= 470
    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchIdx);
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(boundClearIdx).toBeGreaterThan(dispatchIdx);
    expect(boundClearIdx - dispatchIdx).toBeLessThanOrEqual(470);

    // Protected anchor 2: flushDeferredBattleTurnAction -> shrineOfferModal?.isOpen <= 700
    const flushIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    const shrineOpenIdx = sceneSrc.indexOf(
      "typeof this.shrineOfferModal?.isOpen === 'function'",
      flushIdx,
    );
    expect(flushIdx).toBeGreaterThan(-1);
    expect(shrineOpenIdx).toBeGreaterThan(flushIdx);
    expect(shrineOpenIdx - flushIdx).toBeLessThanOrEqual(700);

    // Protected anchor 3: restart/descended -> railSpriteCache.clear() <= 1400
    const restartDescendIdx = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    const railClearIdx = sceneSrc.indexOf('this.railSpriteCache.clear();', restartDescendIdx);
    expect(restartDescendIdx).toBeGreaterThan(-1);
    expect(railClearIdx).toBeGreaterThan(restartDescendIdx);
    expect(railClearIdx - restartDescendIdx).toBeLessThanOrEqual(1400);

    for (const [label, src] of [
      ['ExploreScene.ts', sceneSrc],
      ['exploreSceneHelpers.ts', helpersSrc],
      ['r161-play2-elite-trial-leave-anti-repop.test.ts', testSrc],
    ] as const) {
      expect(src.includes('\u2605'), `${label} must not contain literal star glyph`).toBe(false);
      expect(src, `${label} must not deep-import ../sim/*`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])/,
      );
      expect(findForbiddenTerm(src), `${label} must pass findForbiddenTerm`).toBeNull();
    }
  });
});
