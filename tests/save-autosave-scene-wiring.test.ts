import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
      public readonly game = { canvas: { style: { cursor: '' } } };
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
import { SETTLEMENT_TXN_STORAGE_KEY } from '../src/save/atomicStorage';
import {
  DEFAULT_AUTOSAVE_POLICY,
  type AutosaveController,
} from '../src/save/autosave';
import { exportMetaBackupCode } from '../src/save/chronicle';
import {
  META_BACKUP_STORAGE_KEY,
  META_STORAGE_KEY,
  RUN_BACKUP_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { EXPLORE_AUTOSAVE_POLICY, ExploreScene } from '../src/scenes/ExploreScene';
import {
  stateHash,
  step,
  type Direction,
  type Input,
  type RunState,
} from '../src/sim/index';
import type { SaveNoticeView } from '../src/ui/viewModel';

class TrackedStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];
  public failOnSetKeyOnce: string | null = null;
  public failOnSetKeys = new Set<string>();
  public failOnRemoveKey: string | null = null;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    if (this.failOnSetKeys.has(key)) {
      throw new Error('SimulatedPersistentSetError');
    }
    if (this.failOnSetKeyOnce === key) {
      this.failOnSetKeyOnce = null;
      throw new Error('SimulatedQuotaError');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.ops.push(`rm:${key}`);
    if (this.failOnRemoveKey === key) {
      throw new Error('SimulatedRemoveError');
    }
    this.store.delete(key);
  }
}

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  }
  public querySelector(): null {
    return null;
  }
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public matches(): boolean {
    return false;
  }
  public closest(): null {
    return null;
  }
}

interface TestBrowserEnv {
  readonly storage: TrackedStorage;
  readonly windowListeners: Map<string, Set<(ev: unknown) => void>>;
  readonly documentListeners: Map<string, Set<(ev: unknown) => void>>;
  setVisibilityState(state: 'visible' | 'hidden'): void;
  emitWindowEvent(type: string, ev?: unknown): void;
  emitDocumentEvent(type: string, ev?: unknown): void;
  restore(): void;
}

let activeEnv: TestBrowserEnv | null = null;

function installBrowserEnv(search = ''): TestBrowserEnv {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLCanvasElement = (globalThis as Record<string, unknown>).HTMLCanvasElement;

  const storage = new TrackedStorage();
  const body = new FakeEl('body');
  const root = new FakeEl('div');
  root.id = 'app';
  body.appendChild(root);

  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  const documentListeners = new Map<string, Set<(ev: unknown) => void>>();

  const fakeDocument = {
    body,
    documentElement: new FakeEl('html'),
    activeElement: null,
    visibilityState: 'visible' as 'visible' | 'hidden',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => (id === 'app' ? root : null),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = documentListeners.get(type);
      if (!set) {
        set = new Set();
        documentListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      documentListeners.get(type)?.delete(fn);
    },
  };

  const fakeWindow = {
    location: { search, href: `http://127.0.0.1:16804/${search}` },
    localStorage: storage,
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
  (globalThis as Record<string, unknown>).HTMLCanvasElement = FakeEl;

  const env: TestBrowserEnv = {
    storage,
    windowListeners,
    documentListeners,
    setVisibilityState(state) {
      fakeDocument.visibilityState = state;
    },
    emitWindowEvent(type, ev = {}) {
      for (const fn of [...(windowListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    emitDocumentEvent(type, ev = {}) {
      for (const fn of [...(documentListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLCanvasElement = prevHTMLCanvasElement;
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreScenePriv {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  baseCampOpen: boolean;
  openBaseCampOnCreate: boolean;
  settlementCleanupBlocked: boolean;
  pendingTerminalSettlementBaseline: MetaProgress | null;
  runSaveDirty: boolean;
  saveWriteFailed: boolean;
  saveNotice: SaveNoticeView | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  autosaveController: AutosaveController | null;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  flushSaveSilently(): void;
  flushSaveManually(): void;
  scheduleDebouncedRunSave(): void;
  openBaseCampFromSettlement(): void;
  persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
  launchHubRun(opts?: { ensureMeta?: boolean }): void;
  clearHeldMovement(): void;
  teardownResources(disposeAudio: boolean): void;
}

/**
 * Generates `count` deterministic pure-explore steps oscillating back and forth between two
 * walkable tiles so tests never unexpectedly trigger battles or floor descent.
 */
function makeExploreStepSequence(start: RunState, count: number): Array<{
  prev: RunState;
  next: RunState;
  input: Input;
}> {
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  const opposite: Record<Direction, Direction> = {
    right: 'left',
    left: 'right',
    down: 'up',
    up: 'down',
  };
  let chosenDir: Direction | null = null;
  for (const dir of dirs) {
    const candidate = step(start, { type: 'move', dir }, CONTENT_PACK);
    if (
      candidate.phase === 'explore' &&
      candidate.floor === start.floor &&
      candidate.stats.stepsTaken > start.stats.stepsTaken &&
      candidate.lastEvents.every(
        (ev) => ev.type === 'moved' || ev.type === 'encounter_moved',
      )
    ) {
      const back = step(candidate, { type: 'move', dir: opposite[dir] }, CONTENT_PACK);
      if (back.phase === 'explore' && back.floor === start.floor) {
        chosenDir = dir;
        break;
      }
    }
  }
  if (chosenDir === null) {
    throw new Error('Could not find safe oscillating explore direction');
  }
  const seq: Array<{ prev: RunState; next: RunState; input: Input }> = [];
  let cur = start;
  for (let i = 0; i < count; i += 1) {
    const dir = i % 2 === 0 ? chosenDir : opposite[chosenDir];
    const input: Input = { type: 'move', dir };
    const next = step(cur, input, CONTENT_PACK);
    if (next.phase !== 'explore' || next.floor !== cur.floor) {
      // Fallback: synthesize a pure explore step by advancing stepsTaken with a clean moved event
      const fallbackNext: RunState = {
        ...cur,
        stats: { ...cur.stats, stepsTaken: cur.stats.stepsTaken + 1 },
        lastEvents: [
          {
            type: 'moved',
            dir,
            from: { ...cur.dungeon.playerPos },
            to: { ...cur.dungeon.playerPos },
            floor: cur.floor,
          },
        ],
      };
      seq.push({ prev: cur, next: fallbackNext, input });
      cur = fallbackNext;
    } else {
      seq.push({ prev: cur, next, input });
      cur = next;
    }
  }
  return seq;
}

/**
 * Walks deterministically via `step()` using BFS on the real floor tilemap to trigger a genuine
 * engine-valid critical transition (encounter -> battle, shrine_claimed, or floor_descended).
 */
function findGenuineCriticalStep(start: RunState): {
  prev: RunState;
  next: RunState;
  input: Input;
} {
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  const delta: Record<Direction, { dx: number; dy: number }> = {
    right: { dx: 1, dy: 0 },
    left: { dx: -1, dy: 0 },
    down: { dx: 0, dy: 1 },
    up: { dx: 0, dy: -1 },
  };
  const { width, height, tiles, encounters, playerPos } = start.dungeon;
  const target = encounters[0]!.pos;
  const key = (x: number, y: number): string => `${x},${y}`;
  const visited = new Set<string>([key(playerPos.x, playerPos.y)]);
  const queue: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: playerPos.x, y: playerPos.y, path: [] },
  ];
  let bestPath: Direction[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.x === target.x && cur.y === target.y) {
      bestPath = cur.path;
      break;
    }
    for (const dir of dirs) {
      const nx = cur.x + delta[dir].dx;
      const ny = cur.y + delta[dir].dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if (tiles[ny * width + nx] === 'wall') continue;
      const k = key(nx, ny);
      if (visited.has(k)) continue;
      visited.add(k);
      queue.push({ x: nx, y: ny, path: [...cur.path, dir] });
    }
  }
  let cur = start;
  for (const dir of bestPath) {
    const input: Input = { type: 'move', dir };
    const next = step(cur, input, CONTENT_PACK);
    if (next.phase !== cur.phase || next.floor !== cur.floor) {
      return { prev: cur, next, input };
    }
    cur = next;
  }
  throw new Error('Could not reach a genuine critical transition on floor 1');
}

afterEach(() => {
  vi.useRealTimers();
  activeEnv?.restore();
  activeEnv = null;
});

describe('Stage 5.1 — AutosaveController Wiring into ExploreScene', () => {
  it('enforces the 20-step continuous-movement backstop without waiting for keyup', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:00:00.000Z'));

    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreScenePriv;

    try {
      const startState = priv.runState!;
      const steps = makeExploreStepSequence(startState, EXPLORE_AUTOSAVE_POLICY.maxDirtySteps);
      env.storage.ops.length = 0;

      // Hold ArrowRight continuously across all 20 steps (50ms apart -> total 950ms < 2500ms)
      priv.heldMoveDirs.push({ code: 'ArrowRight', dir: 'right' });

      for (let i = 0; i < EXPLORE_AUTOSAVE_POLICY.maxDirtySteps - 1; i += 1) {
        const s = steps[i]!;
        priv.runState = s.next;
        priv.persistProgressAfterStep(s.prev, s.next, s.input);
        vi.advanceTimersByTime(50);
      }

      // Steps 1..19 MUST remain debounced/deferred while continuous movement is active
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);
      expect(priv.runSaveDirty).toBe(true);
      expect(priv.autosaveController).not.toBeNull();
      expect(priv.autosaveController!.getSnapshot().dirtySteps).toBe(
        EXPLORE_AUTOSAVE_POLICY.maxDirtySteps - 1,
      );

      // Step 20 MUST trigger synchronous max_dirty_steps_backstop even while ArrowRight is STILL held!
      const backstopStep = steps[EXPLORE_AUTOSAVE_POLICY.maxDirtySteps - 1]!;
      priv.runState = backstopStep.next;
      priv.persistProgressAfterStep(backstopStep.prev, backstopStep.next, backstopStep.input);

      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.runSaveDirty).toBe(false);
      const snap = priv.autosaveController!.getSnapshot();
      expect(snap.dirty).toBe(false);
      expect(snap.dirtySteps).toBe(0);
      expect(snap.backstopFlushes).toBe(1);
      expect(snap.lastFlushTrigger).toBe('max_dirty_steps_backstop');

      const loaded = loadRunSave(env.storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(backstopStep.next));
      }
    } finally {
      scene.dispose();
    }
  });

  it('enforces the 2500ms continuous-movement elapsed-time backstop while holding movement', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:10:00.000Z'));

    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreScenePriv;

    try {
      const steps = makeExploreStepSequence(priv.runState!, 6);
      env.storage.ops.length = 0;

      // Hold movement continuously, stepping every 700ms (well under 12 steps; crosses 2500ms at step 5)
      priv.heldMoveDirs.push({ code: 'ArrowRight', dir: 'right' });

      // Step 1 at t=0, Step 2 at t=700, Step 3 at t=1400, Step 4 at t=2100 -> timer at t=2450 < 2500ms
      for (let i = 0; i < 4; i += 1) {
        if (i > 0) vi.advanceTimersByTime(700);
        const s = steps[i]!;
        priv.runState = s.next;
        priv.persistProgressAfterStep(s.prev, s.next, s.input);
      }
      vi.advanceTimersByTime(350); // t=2450ms < 2500ms -> still deferred while held
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);
      expect(priv.runSaveDirty).toBe(true);

      // Step 5 at t=2600ms >= 2500ms -> MUST flush synchronously via max_dirty_ms_backstop even while held!
      vi.advanceTimersByTime(150);
      const step5 = steps[4]!;
      priv.runState = step5.next;
      priv.persistProgressAfterStep(step5.prev, step5.next, step5.input);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.runSaveDirty).toBe(false);
      const snap = priv.autosaveController!.getSnapshot();
      expect(snap.backstopFlushes).toBe(1);
      expect(snap.lastFlushTrigger).toBe('max_dirty_ms_backstop');

      const loaded = loadRunSave(env.storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(step5.next));
      }
    } finally {
      scene.dispose();
    }
  });

  it('coalesces rapid explore steps, ignores no-ops, flushes on keyup movement_stopped, and flushes critical transitions immediately', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:20:00.000Z'));

    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreScenePriv;

    try {
      const steps = makeExploreStepSequence(priv.runState!, 6);
      env.storage.ops.length = 0;

      // 1. Coalesce 3 rapid explore steps within 100ms -> 0 writes until 350ms after step 3
      for (let i = 0; i < 3; i += 1) {
        priv.runState = steps[i]!.next;
        priv.persistProgressAfterStep(steps[i]!.prev, steps[i]!.next, steps[i]!.input);
        vi.advanceTimersByTime(50);
      }
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);

      // Wall bump / blocked no-op MUST NOT flush or dirty
      const blocked: RunState = {
        ...steps[2]!.next,
        lastEvents: [
          {
            type: 'move_blocked',
            dir: 'up',
            pos: { ...steps[2]!.next.dungeon.playerPos },
          },
        ],
      };
      priv.persistProgressAfterStep(steps[2]!.next, blocked, { type: 'move', dir: 'up' });
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);

      // Advance past 350ms -> single coalesced write
      vi.advanceTimersByTime(350);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('debounced_timer');
      expect(priv.runSaveDirty).toBe(false);

      // 2. Held-key step + timer deferred while held -> keyup triggers movement_stopped debounce flush
      env.storage.ops.length = 0;
      priv.heldMoveDirs.push({ code: 'ArrowRight', dir: 'right' });
      priv.runState = steps[3]!.next;
      priv.persistProgressAfterStep(steps[3]!.prev, steps[3]!.next, steps[3]!.input);
      vi.advanceTimersByTime(400); // timer fires while held (< 2500ms) -> deferred, no pending timer
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);
      expect(priv.runSaveDirty).toBe(true);

      // Release ArrowRight -> notifyMovementStopped arms movement_stopped timer -> flushes after 350ms
      env.emitWindowEvent('keyup', { code: 'ArrowRight' });
      vi.advanceTimersByTime(350);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('movement_stopped');
      expect(priv.runSaveDirty).toBe(false);

      // 3. Genuine critical transition (real sim explore -> battle encounter) flushes immediately & cancels pending timer
      const criticalStep = findGenuineCriticalStep(steps[4]!.next);
      env.storage.ops.length = 0;
      priv.runState = steps[4]!.next;
      priv.persistProgressAfterStep(steps[4]!.prev, steps[4]!.next, steps[4]!.input);
      expect(priv.runSaveDirty).toBe(true);

      priv.runState = criticalStep.next;
      priv.persistProgressAfterStep(criticalStep.prev, criticalStep.next, criticalStep.input);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('immediate');
      expect(priv.runSaveDirty).toBe(false);

      // Advancing past old debounce window MUST NOT trigger a second write
      vi.advanceTimersByTime(500);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);

      // 4. Manual save routes through autosaveController.flushManual and cancels any pending debounce timer
      env.storage.ops.length = 0;
      priv.runState = steps[5]!.next;
      priv.persistProgressAfterStep(steps[5]!.prev, steps[5]!.next, steps[5]!.input);
      expect(priv.runSaveDirty).toBe(true);
      priv.flushSaveManually();
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('manual');
      expect(priv.runSaveDirty).toBe(false);
      vi.advanceTimersByTime(500);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });

  it('flushes dirty steps synchronously on beforeunload, visibilitychange(hidden), pagehide, and dispose, while avoiding redundant clean Alt-Tab writes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:30:00.000Z'));

    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreScenePriv;

    try {
      const steps = makeExploreStepSequence(priv.runState!, 4);
      env.storage.ops.length = 0;

      // 1. beforeunload MUST flush dirty explore step synchronously BEFORE 350ms timer!
      priv.runState = steps[0]!.next;
      priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
      expect(priv.runSaveDirty).toBe(true);

      const beforeUnloadEvent = {
        preventDefault: vi.fn(),
        returnValue: undefined as unknown,
      };
      env.emitWindowEvent('beforeunload', beforeUnloadEvent);
      expect(beforeUnloadEvent.preventDefault).not.toHaveBeenCalled();
      expect(beforeUnloadEvent.returnValue).toBeUndefined();
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.runSaveDirty).toBe(false);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('lifecycle_beforeunload');
      expect(priv.autosaveController!.getSnapshot().lifecycleFlushes).toBe(1);

      // 2. Clean visibilitychange(hidden) MUST NOT perform redundant run writes or clobber .bak!
      const bakBeforeAltTab = env.storage.store.get(RUN_BACKUP_STORAGE_KEY);
      env.storage.ops.length = 0;
      env.setVisibilityState('hidden');
      env.emitDocumentEvent('visibilitychange');
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);
      expect(env.storage.store.get(RUN_BACKUP_STORAGE_KEY)).toBe(bakBeforeAltTab);
      env.setVisibilityState('visible');

      // 3. Dirty held-key movement + visibilitychange(hidden) flushes ONCE via lifecycle_visibility_hidden with no stray timer
      env.storage.ops.length = 0;
      priv.heldMoveDirs.push({ code: 'ArrowRight', dir: 'right' });
      priv.runState = steps[1]!.next;
      priv.persistProgressAfterStep(steps[1]!.prev, steps[1]!.next, steps[1]!.input);
      env.setVisibilityState('hidden');
      env.emitDocumentEvent('visibilitychange');
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe(
        'lifecycle_visibility_hidden',
      );
      expect(priv.autosaveController!.getSnapshot().hasPendingTimer).toBe(false);
      vi.advanceTimersByTime(500);
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      env.setVisibilityState('visible');

      // 4. Dirty step + dispose() flushes synchronously via lifecycle_dispose and unregisters beforeunload
      env.storage.ops.length = 0;
      priv.runState = steps[2]!.next;
      priv.persistProgressAfterStep(steps[2]!.prev, steps[2]!.next, steps[2]!.input);
      scene.dispose();
      expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
      expect(priv.autosaveController!.getSnapshot().lastFlushTrigger).toBe('lifecycle_dispose');
      expect(env.windowListeners.get('beforeunload')?.size ?? 0).toBe(0);
      expect(env.windowListeners.get('pagehide')?.size ?? 0).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('retains dirty state on transient debounced quota failure for automatic lifecycle retry, preserves WAL terminal protection, and resets cleanly on launchHubRun', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:40:00.000Z'));

    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreScenePriv;

    try {
      const steps = makeExploreStepSequence(priv.runState!, 3);

      // 1. Transient failure on debounced save MUST keep runSaveDirty=true so pagehide retries!
      priv.runState = steps[0]!.next;
      priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
      env.storage.failOnSetKeys.add(RUN_STORAGE_KEY);
      vi.advanceTimersByTime(350);

      expect(priv.saveWriteFailed).toBe(true);
      expect(priv.saveNotice?.tone).toBe('warn');
      expect(priv.runSaveDirty).toBe(true);
      expect(priv.autosaveController!.getSnapshot().dirty).toBe(true);

      // Storage recovers -> pagehide automatically retries and persists step 0!
      env.storage.failOnSetKeys.delete(RUN_STORAGE_KEY);
      env.emitWindowEvent('pagehide');
      expect(priv.saveWriteFailed).toBe(false);
      expect(priv.saveNotice).toBeNull();
      expect(priv.runSaveDirty).toBe(false);
      expect(priv.autosaveController!.getSnapshot().dirty).toBe(false);
      const loaded = loadRunSave(env.storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(steps[0]!.next));
      }

      // 2. Terminal transition with persistMeta=true & failing META_STORAGE_KEY MUST NOT pre-clear RUN_STORAGE_KEY!
      env.storage.failOnSetKeys.add(META_STORAGE_KEY);
      const terminalVictory: RunState = {
        ...steps[0]!.next,
        phase: 'victory',
        floor: 5,
        maxFloors: 5,
        stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
      };
      priv.runState = terminalVictory;
      priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
        type: 'use_skill',
        skillIndex: 0,
      });
      expect(priv.saveWriteFailed).toBe(true);
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);

      // 3. launchHubRun resets autosaveController dirty/timer/backstop counters cleanly
      env.storage.failOnSetKeys.clear();
      priv.launchHubRun({ ensureMeta: true });
      const freshSnap = priv.autosaveController!.getSnapshot();
      expect(freshSnap.dirty).toBe(false);
      expect(freshSnap.dirtySteps).toBe(0);
      expect(freshSnap.hasPendingTimer).toBe(false);
      expect(freshSnap.totalFlushes).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[Stage 5.1 R1 Audit #1..#4] retries pending terminal WAL on dispose, skips redundant clean META/clear writes, guards flushSaveManually early returns, and isolates run vs meta failure channels', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:50:00.000Z'));

    // --- Finding #1 (P1): dispose() MUST retry pendingTerminalSettlementBaseline WAL when runSaveDirty is false ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        const terminalVictory: RunState = {
          ...steps[0]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(priv.pendingTerminalSettlementBaseline).not.toBeNull();
        expect(priv.runSaveDirty).toBe(false);
        expect(priv.autosaveController!.getSnapshot().dirty).toBe(false);

        // Storage recovers -> dispose() MUST flush the pending terminal WAL settlement!
        env.storage.failOnSetKeys.delete(META_STORAGE_KEY);
        scene.dispose();
        expect(priv.pendingTerminalSettlementBaseline).toBeNull();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        const loadedMeta = loadMetaSave(env.storage);
        expect(loadedMeta.status).toBe('ok');
        if (loadedMeta.status === 'ok') {
          expect(loadedMeta.data.runsCompleted).toBe(1);
          expect(loadedMeta.data.bestFloor).toBe(5);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #2 (P2): zero redundant META writes (.bak rotation) on clean terminal Alt-Tab or dirty pure-explore pagehide, and zero redundant clearRunSave on clean !persistMeta terminal Alt-Tab ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 2);

        // (2a) Dirty pure-explore step + pagehide -> writes RUN once, 0 redundant META writes!
        env.storage.ops.length = 0;
        priv.runState = steps[0]!.next;
        priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
        env.emitWindowEvent('pagehide');
        expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(1);
        expect(env.storage.ops.filter((op) => op === `set:${META_STORAGE_KEY}`)).toHaveLength(0);

        // (2b) Clean terminal settlement -> subsequent visibilitychange(hidden) & pagehide perform 0 META writes and keep pre-settlement META.bak intact!
        const terminalVictory: RunState = {
          ...steps[1]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[1]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[1]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        const preSettlementMetaBak = env.storage.store.get(META_BACKUP_STORAGE_KEY);
        expect(preSettlementMetaBak).toBeDefined();

        env.storage.ops.length = 0;
        env.setVisibilityState('hidden');
        env.emitDocumentEvent('visibilitychange');
        env.emitWindowEvent('pagehide');
        expect(env.storage.ops.filter((op) => op === `set:${META_STORAGE_KEY}`)).toHaveLength(0);
        expect(env.storage.store.get(META_BACKUP_STORAGE_KEY)).toBe(preSettlementMetaBak);
        env.setVisibilityState('visible');

        // (2c) Clean !persistMeta terminal screen -> pagehide performs 0 redundant rm:RUN_STORAGE_KEY!
        priv.persistMeta = false;
        env.storage.ops.length = 0;
        env.emitWindowEvent('pagehide');
        expect(env.storage.ops.filter((op) => op === `rm:${RUN_STORAGE_KEY}`)).toHaveLength(0);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #3 (P2): flushSaveManually under early-return guard (Base Camp blocking) MUST NOT cancel armed debounce timer or desync runSaveDirty ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        priv.runState = steps[0]!.next;
        priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
        expect(priv.runSaveDirty).toBe(true);
        expect(priv.autosaveController!.getSnapshot().hasPendingTimer).toBe(true);

        // Invoke flushSaveManually while Base Camp is blocking -> MUST NOT destroy timer or clear runSaveDirty!
        priv.baseCampOpen = true;
        priv.flushSaveManually();
        expect(priv.runSaveDirty).toBe(true);
        expect(priv.autosaveController!.getSnapshot().dirty).toBe(true);
        expect(priv.autosaveController!.getSnapshot().hasPendingTimer).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #4 (P2): cross-channel runWriteFailed vs metaWriteFailed isolation & !persistMeta terminal clear recovery ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 3);

        // (4a) Step advances floor -> saveMetaProgress fails, while RUN debounce succeeds 350ms later -> saveWriteFailed & saveNotice MUST remain warn!
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        const floor2Explore: RunState = {
          ...steps[0]!.next,
          floor: 2,
          stats: { ...steps[0]!.next.stats, maxFloorReached: 2 },
        };
        priv.runState = floor2Explore;
        priv.persistProgressAfterStep(steps[0]!.next, floor2Explore, steps[0]!.input);
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice?.tone).toBe('warn');

        // Next ordinary explore step -> debounced RUN write succeeds, META still failed -> MUST NOT clear saveWriteFailed or saveNotice!
        priv.runState = steps[1]!.next;
        priv.persistProgressAfterStep(steps[1]!.prev, steps[1]!.next, steps[1]!.input);
        vi.advanceTimersByTime(350);
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice?.tone).toBe('warn');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #4b (P2): !persistMeta run with prior transient RUN failure recovers saveWriteFailed & saveNotice on clean terminal clear ---
    {
      const env = installBrowserEnv('?fresh=1&resume=1');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(false);
        const steps = makeExploreStepSequence(priv.runState!, 2);

        // Trigger a transient RUN failure first
        env.storage.failOnSetKeys.add(RUN_STORAGE_KEY);
        priv.runState = steps[0]!.next;
        priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
        vi.advanceTimersByTime(350);
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice?.tone).toBe('warn');

        // Storage recovers and run reaches terminal gameover -> clearRunSave succeeds -> saveWriteFailed MUST recover to false!
        env.storage.failOnSetKeys.delete(RUN_STORAGE_KEY);
        const terminalGameover: RunState = { ...steps[0]!.next, phase: 'gameover' };
        priv.runState = terminalGameover;
        priv.persistProgressAfterStep(steps[0]!.next, terminalGameover, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.saveNotice).toBeNull();
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Cross-Commit Retro Audit P1-A..P1-C & P2-A..P2-B] handles Base Camp pending WAL flush/edits, backup import WAL locks, cleanup-failure propagation, launchHubRun notices, Base Camp debounce guard, and double-teardown', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T01:00:00.000Z'));

    // --- P1-A1: Return to Base Camp after failed terminal WAL -> pagehide MUST still retry WAL & clear RUN ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        const terminalVictory: RunState = {
          ...steps[0]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(priv.pendingTerminalSettlementBaseline).not.toBeNull();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);

        // Player returns to Base Camp while settlement WAL is still pending
        priv.openBaseCampFromSettlement();
        expect(priv.baseCampOpen).toBe(true);

        // Storage recovers -> pagehide while in Base Camp MUST flush pending terminal WAL & clear RUN!
        env.storage.failOnSetKeys.delete(META_STORAGE_KEY);
        env.emitWindowEvent('pagehide');
        expect(priv.pendingTerminalSettlementBaseline).toBeNull();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        const loadedMeta = loadMetaSave(env.storage);
        expect(loadedMeta.status).toBe('ok');
        if (loadedMeta.status === 'ok') {
          expect(loadedMeta.data.runsCompleted).toBe(1);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P1-A2: Return to Base Camp after failed terminal WAL -> editing hub meta (persistHubMetaIfAllowed) MUST clear pending baseline & RUN_STORAGE_KEY (no double settlement!) ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        const terminalVictory: RunState = {
          ...steps[0]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        priv.openBaseCampFromSettlement();

        // Storage recovers -> player edits Base Camp loadout (persisting already-settled meta)
        env.storage.failOnSetKeys.delete(META_STORAGE_KEY);
        priv.persistHubMetaIfAllowed({
          ...priv.metaProgress!,
          selectedDifficultyId: 'standard',
        });
        expect(priv.pendingTerminalSettlementBaseline).toBeNull();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(priv.saveWriteFailed).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P1-B1: handleImportMetaBackup while pendingTerminalSettlementBaseline !== null MUST clear stale baseline & terminal RUN so old run cannot overwrite imported backup ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        const terminalVictory: RunState = {
          ...steps[0]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(priv.pendingTerminalSettlementBaseline).not.toBeNull();

        // Storage recovers -> player imports an external backup (bestFloor: 3, runsCompleted: 7)
        env.storage.failOnSetKeys.delete(META_STORAGE_KEY);
        const importedSource: MetaProgress = {
          ...createDefaultMetaProgress(CONTENT_PACK),
          bestFloor: 3,
          runsCompleted: 7,
          runsAttempted: 9,
        };
        const exported = exportMetaBackupCode(importedSource);
        expect(exported.ok).toBe(true);
        if (!exported.ok) return;

        const importRes = scene.handleImportMetaBackup(exported.code, 'replace');
        expect(importRes.ok).toBe(true);
        expect(priv.pendingTerminalSettlementBaseline).toBeNull();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);

        // Subsequent pagehide MUST NOT re-commit the stale old run over the imported backup!
        env.emitWindowEvent('pagehide');
        const loadedMeta = loadMetaSave(env.storage);
        expect(loadedMeta.status).toBe('ok');
        if (loadedMeta.status === 'ok') {
          expect(loadedMeta.data.runsCompleted).toBe(7);
          expect(loadedMeta.data.bestFloor).toBe(3);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P1-B2: handleImportMetaBackup MUST fail closed when future-schema WAL locked META (settlementMetaBlocked) ---
    {
      const env = installBrowserEnv('');
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(baseMeta, env.storage, () => 1799600001000)).toEqual({ ok: true });
      const origMetaRaw = env.storage.store.get(META_STORAGE_KEY)!;
      const futureWal = JSON.stringify({
        schemaVersion: 2,
        txnId: 'future0000000002',
        phase: 'prepared',
      });
      env.storage.store.set(SETTLEMENT_TXN_STORAGE_KEY, futureWal);

      const scene = new ExploreScene();
      scene.create();
      try {
        const exported = exportMetaBackupCode({
          ...baseMeta,
          bestFloor: 4,
          runsCompleted: 2,
          runsAttempted: 2,
        });
        expect(exported.ok).toBe(true);
        if (!exported.ok) return;

        const importRes = scene.handleImportMetaBackup(exported.code, 'replace');
        expect(importRes.ok).toBe(false);
        expect(env.storage.store.get(META_STORAGE_KEY)).toBe(origMetaRaw);
        expect(env.storage.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(futureWal);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P1-C: Transactional settlement where META succeeds but removeItem(RUN_STORAGE_KEY) throws MUST propagate saveWriteFailed & settlementCleanupBlocked ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        const terminalVictory: RunState = {
          ...steps[0]!.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...steps[0]!.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.failOnRemoveKey = RUN_STORAGE_KEY;
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(steps[0]!.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(priv.settlementCleanupBlocked).toBe(true);
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice?.tone).toBe('warn');
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P2-A: launchHubRun write failure MUST set warning saveNotice, and recovery MUST clear it ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        env.storage.failOnSetKeys.add(RUN_STORAGE_KEY);
        priv.launchHubRun({ ensureMeta: true });
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice?.tone).toBe('warn');

        env.storage.failOnSetKeys.delete(RUN_STORAGE_KEY);
        priv.launchHubRun({ ensureMeta: true });
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.saveNotice).toBeNull();
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P2-B: scheduleDebouncedRunSave MUST NOT write RUN while Base Camp is open, and SHUTDOWN -> DESTROY double teardown MUST NOT double-flush ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv;
      try {
        const steps = makeExploreStepSequence(priv.runState!, 1);
        expect(saveRunState(steps[0]!.prev, env.storage, () => 1799600010000)).toEqual({ ok: true });
        env.storage.ops.length = 0;

        priv.baseCampOpen = true;
        priv.scheduleDebouncedRunSave();
        vi.advanceTimersByTime(400);
        expect(env.storage.ops.filter((op) => op === `set:${RUN_STORAGE_KEY}`)).toHaveLength(0);

        // SHUTDOWN -> DESTROY double teardown when first dispose write fails MUST NOT flush twice!
        priv.baseCampOpen = false;
        priv.runState = steps[0]!.next;
        priv.persistProgressAfterStep(steps[0]!.prev, steps[0]!.next, steps[0]!.input);
        env.storage.ops.length = 0;
        env.storage.failOnSetKeys.add(RUN_STORAGE_KEY);
        priv.teardownResources(false); // SHUTDOWN (sets cleanedUp = true)
        const opsAfterShutdown = env.storage.ops.length;
        expect(opsAfterShutdown).toBeGreaterThan(0);

        priv.teardownResources(true); // DESTROY after already cleanedUp -> 0 extra storage ops!
        expect(env.storage.ops.length).toBe(opsAfterShutdown);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- [Post-5.3A Quality Hardening]: Terminal flushSaveManually with metaProgress === null MUST NOT falsely claim meta was saved ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreScenePriv & {
        persistMeta: boolean;
        persistRun: boolean;
        metaProtected: boolean;
        pendingTerminalSettlementBaseline: MetaProgress | null;
      };
      try {
        priv.baseCampOpen = false;
        priv.persistMeta = true;
        priv.persistRun = true;
        priv.metaProtected = false;
        priv.pendingTerminalSettlementBaseline = null;
        priv.metaProgress = null;
        priv.runState = { ...priv.runState!, phase: 'gameover' };
        priv.flushSaveManually();
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.saveNotice?.text ?? '').not.toContain('进度已保存');
        expect(priv.saveNotice?.text ?? '').toContain('本局已结算');
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('contains zero originality redline terms in tests/save-autosave-scene-wiring.test.ts', () => {
    const decode = (codes: readonly number[]): string => String.fromCharCode(...codes);
    const forbidden = new RegExp(
      [
        decode([112, 111, 107, 101, 109, 111, 110]),
        decode([112, 111, 107, 233, 109, 111, 110]),
        `\\b${decode([112, 111, 107, 101])}`,
        decode([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
        decode([31934, 28789, 29699]),
        decode([22823, 24072, 29699]),
        decode([37326, 20861]),
        decode([25910, 26381]),
        decode([39535, 20861]),
        decode([25429, 20861]),
        decode([31934, 28789]),
        decode([25429, 33719]),
        decode([25429, 25417]),
        decode([25235, 25429]),
        decode([22270, 37492]),
        decode([36947, 39302]),
        decode([35757, 32451, 23478]),
        decode([35757, 32451, 24072]),
        decode([23453, 21487, 26790]),
        decode([21475, 34955, 22934, 24618]),
      ].join('|'),
      'i',
    );
    const src = readFileSync(
      resolve(process.cwd(), 'tests/save-autosave-scene-wiring.test.ts'),
      'utf8',
    );
    expect(src).not.toMatch(forbidden);
  });
});
