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
  ACTIVE_SAVE_SLOT_KEY,
  createSlotScopedStorage,
  getSlotStorageKeys,
  listSaveSlots,
  type SaveSlotId,
} from '../src/save/slots';
import { exportMetaBackupCode } from '../src/save/chronicle';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import {
  ExploreScene,
  resolveBootSaveNotice,
  withSlotNoticePrefix,
  withSlotSaveStatusLabel,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type Input,
  type RunState,
} from '../src/sim/index';

class TrackedStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];
  public tearOnSetKeyOnce: string | null = null;
  public failOnSetKeys = new Set<string>();
  public failOnRemoveKey: string | null = null;

  public getItem(key: string): string | null {
    this.ops.push(`get:${key}`);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    if (this.failOnSetKeys.has(key)) {
      throw new Error('SimulatedSetError');
    }
    if (this.tearOnSetKeyOnce === key) {
      this.tearOnSetKeyOnce = null;
      this.store.set(key, value.slice(0, Math.min(24, value.length)));
      throw new Error('SimulatedTornWriteError');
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
  dispatchWindowEvent(type: string, event: unknown): void;
  getWindowListenerCount(type: string): number;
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
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  const body = new FakeEl('body');
  const root = new FakeEl('div');
  root.id = 'app';
  body.appendChild(root);

  const fakeDocument = {
    body,
    documentElement: new FakeEl('html'),
    activeElement: null,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => (id === 'app' ? root : null),
    addEventListener: () => {},
    removeEventListener: () => {},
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
    dispatchWindowEvent(type: string, event: unknown): void {
      const listeners = [...(windowListeners.get(type) ?? [])];
      for (const fn of listeners) {
        fn(event);
      }
    },
    getWindowListenerCount(type: string): number {
      return windowListeners.get(type)?.size ?? 0;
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

interface ExploreSceneSlotPriv {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  crossTabConflictDetected: boolean;
  baseCampOpen: boolean;
  saveNotice: { tone: 'saved' | 'warn'; text: string } | null;
  baseCampSaveSlotNotice: { tone: 'saved' | 'warn'; text: string } | null;
  cachedBaseCampSaveSlots: unknown;
  cachedBaseCampStorageUsage: unknown;
  currentVm: { saveStatusLabel?: string };
  saveWriteFailed: boolean;
  settlementCleanupBlocked: boolean;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  launchHubRun(opts?: { ensureMeta?: boolean; seedOverride?: number }): void;
  flushSaveManually(): void;
  flushSaveSilently(lifecycleEvent?: string): void;
  refreshViewModel(): void;
  settlementOverlay: { update: (...args: unknown[]) => void } | null;
  buildCurrentBaseCampView(): { saveSlotNotice?: { tone: 'saved' | 'warn'; text: string } | null };
}

function makeOneExploreStep(start: RunState): { prev: RunState; next: RunState; input: Input } {
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  for (const dir of dirs) {
    const input: Input = { type: 'move', dir };
    const next = step(start, input, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      next.floor === start.floor &&
      next.stats.stepsTaken > start.stats.stepsTaken
    ) {
      return { prev: start, next, input };
    }
  }
  throw new Error('Could not find walkable explore step');
}

afterEach(() => {
  vi.useRealTimers();
  activeEnv?.restore();
  activeEnv = null;
});

describe('Stage 5.2A — 3-Slot Save Manager Wiring into ExploreScene', () => {
  it('defaults to legacy Slot 0, isolates Slot 1/2 storage keys, flushes dirty steps before switching, and boots directly into active Slot 1', () => {
    vi.useFakeTimers();
    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneSlotPriv;

    try {
      expect(scene.getActiveSaveSlotId()).toBe(0);
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);
      expect(env.storage.store.has(META_STORAGE_KEY)).toBe(true);

      // Take a debounced (dirty, unflushed) explore step on Slot 0
      const step0 = makeOneExploreStep(priv.runState!);
      priv.runState = step0.next;
      priv.persistProgressAfterStep(step0.prev, step0.next, step0.input);

      // Open Base Camp and switch to empty Slot 1 -> MUST flush Slot 0 first and stay in Base Camp without creating ghost writes in Slot 1!
      priv.baseCampOpen = true;
      const switchRes = scene.handleSwitchSaveSlot(1);
      expect(switchRes.ok).toBe(true);
      expect(scene.getActiveSaveSlotId()).toBe(1);
      expect(env.storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
      expect(priv.baseCampOpen).toBe(true);

      // Slot 0 MUST have step0 persisted cleanly
      const slot0Run = loadRunSave(createSlotScopedStorage(env.storage, 0));
      expect(slot0Run.status).toBe('ok');
      if (slot0Run.status === 'ok') {
        expect(stateHash(slot0Run.data.state)).toBe(stateHash(step0.next));
      }

      // Slot 1 MUST still be empty until the player embarks!
      const slot1Keys = getSlotStorageKeys(1);
      expect(env.storage.store.has(slot1Keys.runKey)).toBe(false);
      expect(env.storage.store.has(slot1Keys.metaKey)).toBe(false);
      const summariesBeforeEmbark = scene.listSaveSlotsSummary();
      expect(summariesBeforeEmbark[0]!.hasActiveRun).toBe(true);
      expect(summariesBeforeEmbark[1]!.status).toBe('empty');
      expect(summariesBeforeEmbark[1]!.isActive).toBe(true);

      // Embark a run on Slot 1 with distinct seed -> persists strictly under nightcodex.slot1.*!
      priv.launchHubRun({ ensureMeta: true, seedOverride: 99101 });
      const slot1Step = makeOneExploreStep(priv.runState!);
      priv.runState = slot1Step.next;
      priv.persistProgressAfterStep(slot1Step.prev, slot1Step.next, slot1Step.input);
      priv.flushSaveManually();
      expect(env.storage.store.has(slot1Keys.runKey)).toBe(true);
      expect(env.storage.store.has(slot1Keys.metaKey)).toBe(true);
      const slot1Hash = stateHash(slot1Step.next);

      // Switching back to Slot 0 resumes Slot 0's exact stateHash and exits Base Camp
      const backTo0 = scene.handleSwitchSaveSlot(0);
      expect(backTo0.ok).toBe(true);
      expect(scene.getActiveSaveSlotId()).toBe(0);
      expect(priv.baseCampOpen).toBe(false);
      expect(stateHash(priv.runState!)).toBe(stateHash(step0.next));

      // Switch to Slot 1 and reboot a brand-new ExploreScene -> boots directly into Slot 1's active run!
      expect(scene.handleSwitchSaveSlot(1).ok).toBe(true);
      scene.dispose();

      const rebooted = new ExploreScene();
      rebooted.create();
      const rebootPriv = rebooted as unknown as ExploreSceneSlotPriv;
      try {
        expect(rebooted.getActiveSaveSlotId()).toBe(1);
        expect(stateHash(rebootPriv.runState!)).toBe(slot1Hash);
      } finally {
        rebooted.dispose();
      }
    } finally {
      scene.dispose();
    }
  });

  it('copies dirty active slots cleanly and deletes active slots without ghost re-saves or cross-slot leakage', () => {
    vi.useFakeTimers();
    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneSlotPriv;

    try {
      const step0 = makeOneExploreStep(priv.runState!);
      priv.runState = step0.next;
      priv.persistProgressAfterStep(step0.prev, step0.next, step0.input);

      // Copy dirty active Slot 0 -> Slot 2 -> flushes Slot 0 first so Slot 2 receives exact step0!
      const copyRes = scene.handleCopySaveSlot(0, 2);
      expect(copyRes).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 2,
        copiedMeta: true,
        copiedRun: true,
      });
      const slot2Run = loadRunSave(createSlotScopedStorage(env.storage, 2));
      expect(slot2Run.status).toBe('ok');
      if (slot2Run.status === 'ok') {
        expect(stateHash(slot2Run.data.state)).toBe(stateHash(step0.next));
      }

      // Switch to Slot 2, enter Base Camp, and delete active Slot 2 -> stays empty (no ghost re-save) & Slot 0 stays intact!
      expect(scene.handleSwitchSaveSlot(2).ok).toBe(true);
      priv.baseCampOpen = true;
      const delRes = scene.handleDeleteSaveSlot(2);
      expect(delRes.ok).toBe(true);
      expect(scene.getActiveSaveSlotId()).toBe(2);
      const slot2Keys = getSlotStorageKeys(2);
      expect(env.storage.store.has(slot2Keys.metaKey)).toBe(false);
      expect(env.storage.store.has(slot2Keys.runKey)).toBe(false);
      const summaries = listSaveSlots(env.storage, { content: CONTENT_PACK });
      expect(summaries[2]!.status).toBe('empty');
      expect(summaries[0]!.hasActiveRun).toBe(true);

      // Delete active Slot 2 with resetActiveToDefault: true -> switches back to Slot 0 and resumes Slot 0!
      const resetDel = scene.handleDeleteSaveSlot(2, { resetActiveToDefault: true });
      expect(resetDel.ok).toBe(true);
      expect(scene.getActiveSaveSlotId()).toBe(0);
      expect(stateHash(priv.runState!)).toBe(stateHash(step0.next));
    } finally {
      scene.dispose();
    }
  });

  it('runs per-slot WAL settlement recovery and future-schema WAL locking independently on slot switch', () => {
    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneSlotPriv;

    try {
      const slot2Scoped = createSlotScopedStorage(env.storage, 2);
      const slot2Keys = getSlotStorageKeys(2);
      const run0 = priv.runState!;
      const meta0 = mergeMetaFromRun(null, run0, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      const terminalVictory: RunState = {
        ...run0,
        phase: 'victory',
        floor: 5,
        maxFloors: 5,
        stats: { ...run0.stats, battlesWon: 6, maxFloorReached: 5 },
      };

      // Seed an interrupted WAL settlement strictly in Slot 2
      expect(saveMetaProgress(meta0, slot2Scoped, () => 1799700001000)).toEqual({ ok: true });
      expect(saveRunState(run0, slot2Scoped, () => 1799700002000)).toEqual({ ok: true });
      env.storage.tearOnSetKeyOnce = slot2Keys.metaKey;
      const crashed = commitSettledRunToStorage(
        meta0,
        terminalVictory,
        CONTENT_PACK,
        slot2Scoped,
        () => 1799700003000,
        { useTransactionLog: true },
      );
      expect(crashed.metaWrite.ok).toBe(false);
      expect(env.storage.store.has(slot2Keys.txnKey)).toBe(true);

      // Seed a future-schema WAL strictly in Slot 1
      const slot1Keys = getSlotStorageKeys(1);
      const futureWal = JSON.stringify({
        schemaVersion: 2,
        txnId: 'slot1future00001',
        phase: 'prepared',
      });
      env.storage.store.set(slot1Keys.txnKey, futureWal);

      // Switching to Slot 2 rolls forward Slot 2's WAL cleanly without touching Slot 0 or Slot 1!
      expect(scene.handleSwitchSaveSlot(2).ok).toBe(true);
      expect(priv.saveWriteFailed).toBe(false);
      expect(env.storage.store.has(slot2Keys.txnKey)).toBe(false);
      expect(env.storage.store.has(slot2Keys.runKey)).toBe(false);
      const slot2Meta = loadMetaSave(slot2Scoped);
      expect(slot2Meta.status).toBe('ok');
      if (slot2Meta.status === 'ok') {
        expect(slot2Meta.data.runsCompleted).toBe(1);
        expect(slot2Meta.data.bestFloor).toBe(5);
      }

      // Switching to Slot 1 locks writes and preserves Slot 1's future-schema WAL!
      expect(scene.handleSwitchSaveSlot(1).ok).toBe(true);
      expect(priv.settlementCleanupBlocked).toBe(true);
      expect(priv.saveWriteFailed).toBe(true);
      expect(priv.persistRun).toBe(false);
      expect(priv.persistMeta).toBe(false);
      expect(env.storage.store.get(slot1Keys.txnKey)).toBe(futureWal);

      // Slot 0 remains 100% healthy and untouched!
      expect(scene.handleSwitchSaveSlot(0).ok).toBe(true);
      expect(priv.settlementCleanupBlocked).toBe(false);
      expect(priv.saveWriteFailed).toBe(false);
      expect(priv.persistRun).toBe(true);
      expect(priv.persistMeta).toBe(true);
      expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('keeps isolated ?seed= boot 100% zero-storage-side-effect and fails closed on slot mutations', () => {
    const env = installBrowserEnv('?seed=777');
    env.storage.store.set(ACTIVE_SAVE_SLOT_KEY, '2');
    env.storage.ops.length = 0;

    const scene = new ExploreScene();
    scene.create();
    try {
      expect(env.storage.ops.filter((op) => !op.includes('motionMode'))).toEqual([]);
      expect(scene.getActiveSaveSlotId()).toBe(0);
      expect(scene.handleSwitchSaveSlot(1)).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(scene.handleCopySaveSlot(0, 1)).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(scene.handleDeleteSaveSlot(0)).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(env.storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('2');
      expect(scene.handleSwitchSaveSlot(99 as unknown as SaveSlotId)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      // Stage 8.2: isolated ?seed= mode fails closed without reading storage
      const diagOpsBefore = env.storage.ops.length;
      expect(scene.getSaveHealthDiagnosticReport().available).toBe(false);
      expect(scene.getSaveHealthDiagnosticText()).toContain('不可用');
      expect(env.storage.ops.length).toBe(diagOpsBefore);
    } finally {
      scene.dispose();
    }
  });

  it('[Stage 5.2A R1 Audit #2..#4] preserves dirty state on failed delete/flush-switch/flush-copy and guards post-dispose slot ops', () => {
    vi.useFakeTimers();

    // --- Finding #2 (P1): Failed handleDeleteSaveSlot MUST preserve dirty autosave & pending terminal baseline in memory ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        runSaveDirty: boolean;
        pendingTerminalSettlementBaseline: MetaProgress | null;
      };
      try {
        const step0 = makeOneExploreStep(priv.runState!);
        priv.runState = step0.next;
        priv.persistProgressAfterStep(step0.prev, step0.next, step0.input);
        expect(priv.runSaveDirty).toBe(true);

        env.storage.failOnRemoveKey = RUN_STORAGE_KEY;
        const delRes = scene.handleDeleteSaveSlot(0);
        expect(delRes).toEqual({ ok: false, reason: 'quota_or_write_error' });
        // Dirty state MUST survive failed delete so debounce timer/flush still persists step0!
        expect(priv.runSaveDirty).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #3 (P1): Failed flush before handleSwitchSaveSlot / handleCopySaveSlot MUST fail closed without discarding dirty steps ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        runSaveDirty: boolean;
      };
      try {
        const step0 = makeOneExploreStep(priv.runState!);
        priv.runState = step0.next;
        priv.persistProgressAfterStep(step0.prev, step0.next, step0.input);
        expect(priv.runSaveDirty).toBe(true);

        env.storage.failOnSetKeys.add(RUN_STORAGE_KEY);
        const switchRes = scene.handleSwitchSaveSlot(1);
        expect(switchRes).toEqual({ ok: false, reason: 'quota_or_write_error' });
        expect(scene.getActiveSaveSlotId()).toBe(0);
        expect(priv.runSaveDirty).toBe(true);
        expect(env.storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBeUndefined();

        const copyRes = scene.handleCopySaveSlot(0, 2);
        expect(copyRes).toEqual({ ok: false, reason: 'quota_or_write_error' });
        expect(priv.runSaveDirty).toBe(true);
        expect(env.storage.store.has(getSlotStorageKeys(2).runKey)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Finding #4 (P2): Post-dispose slot operations MUST fail closed (`storage_unavailable`) without reloading or restarting audio ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      scene.dispose();
      try {
        expect(scene.handleSwitchSaveSlot(1)).toEqual({ ok: false, reason: 'storage_unavailable' });
        expect(scene.handleCopySaveSlot(0, 1)).toEqual({ ok: false, reason: 'storage_unavailable' });
        expect(scene.handleDeleteSaveSlot(0)).toEqual({ ok: false, reason: 'storage_unavailable' });
        expect(env.storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBeUndefined();
      } finally {
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Post-5.2A Audit #1..#3] blocks slot switch/copy on failed meta flush, clears stale WAL txn after Base Camp edit/backup import so copySaveSlot works, and keeps live-deleted active slot empty', () => {
    // --- Audit #1 (P1): Failed Base Camp meta write (metaWriteFailed=true) MUST block handleSwitchSaveSlot & handleCopySaveSlot ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
      };
      try {
        priv.baseCampOpen = true;
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        priv.persistHubMetaIfAllowed({
          ...priv.metaProgress!,
          selectedDifficultyId: 'standard',
        });
        expect(priv.saveWriteFailed).toBe(true);

        // META_STORAGE_KEY is still failing -> switch & copy MUST fail closed instead of silently losing unsaved meta!
        expect(scene.handleSwitchSaveSlot(1)).toEqual({
          ok: false,
          reason: 'quota_or_write_error',
        });
        expect(scene.getActiveSaveSlotId()).toBe(0);
        expect(scene.handleCopySaveSlot(0, 2)).toEqual({
          ok: false,
          reason: 'quota_or_write_error',
        });
        expect(env.storage.store.has(getSlotStorageKeys(2).metaKey)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Audit #2 (P1): Resolving failed terminal WAL via persistHubMetaIfAllowed or handleImportMetaBackup MUST clear stale SETTLEMENT_TXN_STORAGE_KEY so copySaveSlot succeeds ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        openBaseCampFromSettlement(): void;
        persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
      };
      try {
        const step0 = makeOneExploreStep(priv.runState!);
        const terminalVictory: RunState = {
          ...step0.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...step0.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.tearOnSetKeyOnce = META_STORAGE_KEY;
        priv.runState = terminalVictory;
        priv.persistProgressAfterStep(step0.next, terminalVictory, {
          type: 'use_skill',
          skillIndex: 0,
        });
        // Torn-write crash left prepared nightcodex.txn.v1 on disk!
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

        // Storage recovers -> player edits Base Camp loadout -> MUST clear stale WAL & RUN so copySaveSlot(0, 1) succeeds!
        priv.openBaseCampFromSettlement();
        priv.persistHubMetaIfAllowed({
          ...priv.metaProgress!,
          selectedDifficultyId: 'standard',
        });
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(scene.handleCopySaveSlot(0, 1)).toEqual({
          ok: true,
          sourceSlot: 0,
          targetSlot: 1,
          copiedMeta: true,
          copiedRun: false,
        });

        // Same for handleImportMetaBackup after a failed WAL commit on Slot 2!
        expect(scene.handleSwitchSaveSlot(2).ok).toBe(true);
        priv.launchHubRun({ ensureMeta: true, seedOverride: 99202 });
        const slot2Keys = getSlotStorageKeys(2);
        const s2Step = makeOneExploreStep(priv.runState!);
        const s2Terminal: RunState = {
          ...s2Step.next,
          phase: 'victory',
          floor: 5,
          maxFloors: 5,
          stats: { ...s2Step.next.stats, battlesWon: 5, maxFloorReached: 5 },
        };
        env.storage.tearOnSetKeyOnce = slot2Keys.metaKey;
        priv.runState = s2Terminal;
        priv.persistProgressAfterStep(s2Step.next, s2Terminal, {
          type: 'use_skill',
          skillIndex: 0,
        });
        expect(env.storage.store.has(slot2Keys.txnKey)).toBe(true);

        const exported = exportMetaBackupCode({
          ...createDefaultMetaProgress(CONTENT_PACK),
          bestFloor: 3,
          runsCompleted: 2,
          runsAttempted: 2,
        });
        expect(exported.ok).toBe(true);
        if (!exported.ok) return;
        expect(scene.handleImportMetaBackup(exported.code, 'replace').ok).toBe(true);
        expect(env.storage.store.has(slot2Keys.txnKey)).toBe(false);
        expect(env.storage.store.has(slot2Keys.runKey)).toBe(false);
        expect(scene.handleCopySaveSlot(2, 1, { overwrite: true }).ok).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- Audit #3 (P2): Deleting active slot directly from live explore (baseCampOpen=false) MUST leave slot genuinely empty without ghost re-save ---
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.baseCampOpen).toBe(false);
        expect(scene.handleDeleteSaveSlot(0).ok).toBe(true);
        expect(priv.baseCampOpen).toBe(true);
        expect(env.storage.store.has(META_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(scene.listSaveSlotsSummary()[0]!.status).toBe('empty');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 8.2] exposes live read-only 3-slot save health diagnostics from ExploreScene with zero writes', () => {
    const env = installBrowserEnv('');
    const scene = new ExploreScene();
    scene.create();
    try {
      const opsBefore = env.storage.ops.length;
      const report = scene.getSaveHealthDiagnosticReport();
      const text = scene.getSaveHealthDiagnosticText();
      const newOps = env.storage.ops.slice(opsBefore);
      expect(newOps.some((op) => op.startsWith('set:') || op.startsWith('remove:'))).toBe(false);
      expect(report.available).toBe(true);
      expect(report.activeSlotId).toBe(0);
      expect(report.slots).toHaveLength(3);
      expect(report.slots[0]!.status).toBe('ok');
      expect(text).toContain('Nightcodex 存档诊断');
      expect(text).toContain('档位 1');
    } finally {
      scene.dispose();
    }
  });

  it('[Stage 10.3] withSlotNoticePrefix and resolveBootSaveNotice tag non-default slots 2/3 while keeping slot 1 byte-identical', () => {
    const sampleState = createRun(10301, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    expect(withSlotNoticePrefix(null, 1)).toBeNull();
    const baseSaved = { tone: 'saved' as const, text: '✓ 已续接存档 · 第1/5层 0步 · 兽谱 1/84' };
    expect(withSlotNoticePrefix(baseSaved)).toBe(baseSaved);
    expect(withSlotNoticePrefix(baseSaved, 0)).toBe(baseSaved);
    expect(withSlotNoticePrefix(baseSaved, 1)).toEqual({
      tone: 'saved',
      text: '✓ 档位 2 · 已续接存档 · 第1/5层 0步 · 兽谱 1/84',
    });

    const baseWarn = { tone: 'warn' as const, text: '▲ 兽谱异常（原槽已保护）· 续接第1/5层 0步' };
    const slot3Warn = withSlotNoticePrefix(baseWarn, 2);
    expect(slot3Warn).toEqual({
      tone: 'warn',
      text: '▲ 档位 3 · 兽谱异常（原槽已保护）· 续接第1/5层 0步',
    });
    // Idempotency guard: applying twice must never double-tag.
    expect(withSlotNoticePrefix(slot3Warn, 2)).toEqual(slot3Warn);

    const plainTerminal = { tone: 'saved' as const, text: '本局已结算（局内存档已清理）' };
    expect(withSlotNoticePrefix(plainTerminal, 1)).toEqual({
      tone: 'saved',
      text: '档位 2 · 本局已结算（局内存档已清理）',
    });

    const legacyNotice = resolveBootSaveNotice('resumed', false, false, sampleState, true);
    const slot0Notice = resolveBootSaveNotice('resumed', false, false, sampleState, true, {
      saveSlotId: 0,
    });
    expect(slot0Notice).toEqual(legacyNotice);
    expect(slot0Notice?.text).not.toContain('档位 1');

    const slot1Resume = resolveBootSaveNotice('resumed', false, false, sampleState, true, {
      saveSlotId: 1,
    });
    expect(slot1Resume?.tone).toBe('saved');
    expect(slot1Resume?.text).toContain('✓ 档位 2 · 已续接存档 · ');

    const slot2Degraded = resolveBootSaveNotice('resumed', true, false, sampleState, true, {
      saveSlotId: 2,
      runRecoveredFromBackup: true,
    });
    expect(slot2Degraded?.tone).toBe('warn');
    expect(slot2Degraded?.text).toContain('▲ 档位 3 · 兽谱异常（原槽已保护）· 局内主档已由影备自动回滚');

    // Preserve settlementRecovered fallback branch on none notice.
    const slot1Wal = resolveBootSaveNotice('none', false, false, sampleState, true, {
      saveSlotId: 1,
      settlementRecovered: true,
      metaBoundCount: 3,
      metaTotalCount: 84,
    });
    expect(slot1Wal).toEqual({
      tone: 'saved',
      text: '✓ 档位 2 · 已自动恢复中断的结算记录 · 兽谱 3/84 · 提灯启程',
    });
  });

  it('[Stage 10.3] ExploreScene tags live boot resume and manual [S] save notices for slots 2/3, preserves slot 1 copy, and suppresses slot tag in ?seed= isolated mode', () => {
    // Sub-case A: Slot 2 live boot resume + manual [S] save, then switch to Slot 1 and verify byte-identical legacy copy.
    {
      const env = installBrowserEnv('');
      const slot1Storage = createSlotScopedStorage(env.storage, 1);
      const run0 = createRun(10302, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const stepped = makeOneExploreStep(run0).next;
      const meta1 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), stepped, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      expect(saveMetaProgress(meta1, slot1Storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      expect(saveRunState(stepped, slot1Storage).ok).toBe(true);
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '1');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.baseCampOpen).toBe(false);
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain('✓ 档位 2 · 已续接存档 · ');

        priv.flushSaveManually();
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain('✓ 档位 2 · 进度已保存 · ');

        expect(scene.handleSwitchSaveSlot(0).ok).toBe(true);
        priv.launchHubRun();
        priv.flushSaveManually();
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toMatch(/^✓ 进度已保存 · /);
        expect(priv.saveNotice?.text).not.toContain('档位 1');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Sub-case B: Slot 3 live boot with corrupted meta surfaces warn notice prefixed with 档位 3.
    {
      const env = installBrowserEnv('');
      const slot2Keys = getSlotStorageKeys(2);
      env.storage.store.set(slot2Keys.metaKey, '{{corrupt-slot3-meta');
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '2');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.saveNotice?.tone).toBe('warn');
        expect(priv.saveNotice?.text).toMatch(/^▲ 档位 3 · /);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Sub-case C: ?seed= isolated mode NEVER injects slot prefix even when ACTIVE_SAVE_SLOT_KEY points to Slot 3.
    {
      const env = installBrowserEnv('?seed=20260915');
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '2');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        priv.flushSaveManually();
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: '隔离试玩模式（?seed=/?fresh=1，不写本地存档）',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 11.2] persists non-default slot 2/3 badge on HUD save status pill while keeping slot 1 and ?seed= unchanged', () => {
    // Pure helper checks (null, slot 0/omitted legacy parity, slots 2/3, idempotency)
    expect(withSlotSaveStatusLabel(null, 1)).toBeNull();
    expect(withSlotSaveStatusLabel('✓ 进度已保存')).toBe('✓ 进度已保存');
    expect(withSlotSaveStatusLabel('✓ 进度已保存', 0)).toBe('✓ 进度已保存');
    expect(withSlotSaveStatusLabel('⚠ 存档异常', 0)).toBe('⚠ 存档异常');
    expect(withSlotSaveStatusLabel('⚠ 存储异常', 0)).toBe('⚠ 存储异常');

    expect(withSlotSaveStatusLabel('✓ 进度已保存', 1)).toBe('✓ 档位 2 已保存');
    expect(withSlotSaveStatusLabel('⚠ 存档异常', 1)).toBe('⚠ 档位 2 存档异常');
    expect(withSlotSaveStatusLabel('⚠ 存储异常', 1)).toBe('⚠ 档位 2 存储异常');
    expect(withSlotSaveStatusLabel('✓ 进度已保存', 2)).toBe('✓ 档位 3 已保存');
    expect(withSlotSaveStatusLabel('⚠ 存档异常', 2)).toBe('⚠ 档位 3 存档异常');
    expect(withSlotSaveStatusLabel('⚠ 存储异常', 2)).toBe('⚠ 档位 3 存储异常');
    expect(withSlotSaveStatusLabel(withSlotSaveStatusLabel('✓ 进度已保存', 2), 2)).toBe(
      '✓ 档位 3 已保存',
    );

    // Live ExploreScene: Slot 2 stays labeled on saveStatusLabel across resume, step, and write failure; Slot 1 keeps legacy copy.
    {
      const env = installBrowserEnv('');
      const slot1Storage = createSlotScopedStorage(env.storage, 1);
      const slot1Keys = getSlotStorageKeys(1);
      const run0 = createRun(11201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const stepped = makeOneExploreStep(run0).next;
      const meta1 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), stepped, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      });
      expect(saveMetaProgress(meta1, slot1Storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      expect(saveRunState(stepped, slot1Storage).ok).toBe(true);
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '1');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.currentVm.saveStatusLabel).toBe('✓ 档位 2 已保存');

        // Simulate write failure on manual save -> warn pill retains slot 2 tag
        env.storage.failOnSetKeys.add(slot1Keys.runKey);
        priv.flushSaveManually();
        expect(priv.currentVm.saveStatusLabel).toBe('⚠ 档位 2 存储异常');
        env.storage.failOnSetKeys.delete(slot1Keys.runKey);
        priv.flushSaveManually();
        expect(priv.currentVm.saveStatusLabel).toBe('✓ 档位 2 已保存');

        // Switch to Slot 1 (0) -> legacy label without 档位 1
        expect(scene.handleSwitchSaveSlot(0).ok).toBe(true);
        priv.launchHubRun();
        expect(priv.currentVm.saveStatusLabel).toBe('✓ 进度已保存');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Slot 3 corrupted meta -> warn pill labels 档位 3 存档异常
    {
      const env = installBrowserEnv('');
      const slot2Keys = getSlotStorageKeys(2);
      env.storage.store.set(slot2Keys.metaKey, '{{corrupt-slot3-pill');
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '2');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.currentVm.saveStatusLabel).toBe('⚠ 档位 3 存档异常');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // ?seed= isolated mode with ACTIVE_SAVE_SLOT_KEY='2' -> saveStatusLabel omitted
    {
      const env = installBrowserEnv('?seed=20260915');
      env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '2');

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(priv.currentVm.saveStatusLabel).toBeUndefined();
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 17.2] freezes writes on active-slot cross-tab storage mutation, prevents pagehide/manual overwrite, recovers on slot switch, and removes listener on dispose', () => {
    const env = installBrowserEnv('');
    const slot1Storage = createSlotScopedStorage(env.storage, 1);
    const slot1Keys = getSlotStorageKeys(1);
    const run0 = createRun(17201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const stepped = makeOneExploreStep(run0).next;
    const meta1 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), stepped, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(saveMetaProgress(meta1, slot1Storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveRunState(stepped, slot1Storage).ok).toBe(true);
    env.storage.setItem(ACTIVE_SAVE_SLOT_KEY, '1');

    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneSlotPriv;
    try {
      expect(env.getWindowListenerCount('storage')).toBe(1);
      expect(scene.getActiveSaveSlotId()).toBe(1);
      expect(priv.persistRun).toBe(true);
      expect(priv.persistMeta).toBe(true);
      expect(priv.currentVm.saveStatusLabel).toBe('✓ 档位 2 已保存');

      // Simulate another tab updating Slot 2's meta payload
      const newerMeta: MetaProgress = { ...meta1, bestFloor: 9, runsCompleted: 5 };
      expect(
        saveMetaProgress(newerMeta, slot1Storage, undefined, { content: CONTENT_PACK }).ok,
      ).toBe(true);
      const newerRawMeta = env.storage.store.get(slot1Keys.metaKey);
      const newerRawRun = env.storage.store.get(slot1Keys.runKey);

      env.dispatchWindowEvent('storage', {
        key: slot1Keys.metaKey,
        storageArea: env.storage,
      });

      expect(priv.crossTabConflictDetected).toBe(true);
      expect(priv.persistRun).toBe(false);
      expect(priv.persistMeta).toBe(false);
      expect(priv.saveNotice?.tone).toBe('warn');
      expect(priv.saveNotice?.text).toContain('检测到其他标签页');
      expect(priv.saveNotice?.text).toContain('档位 2');
      expect(priv.baseCampSaveSlotNotice?.tone).toBe('warn');
      expect(priv.baseCampSaveSlotNotice?.text).toContain('检测到其他标签页');
      expect(priv.baseCampSaveSlotNotice?.text).toContain('档位 2');
      expect(priv.currentVm.saveStatusLabel).toBe('⚠ 档位 2 存档异常');

      // Ensure pagehide, gameplay step, and manual save perform 0 storage writes
      const opsBefore = env.storage.ops.length;
      const stepOutcome = makeOneExploreStep(priv.runState!);
      priv.runState = stepOutcome.next;
      priv.persistProgressAfterStep(stepOutcome.prev, stepOutcome.next, stepOutcome.input);
      env.dispatchWindowEvent('pagehide', {});
      priv.flushSaveManually();
      const opsDuringFreeze = env.storage.ops.slice(opsBefore);
      expect(opsDuringFreeze.filter((op) => op.startsWith('set:') || op.startsWith('rm:'))).toEqual(
        [],
      );
      expect(env.storage.store.get(slot1Keys.metaKey)).toBe(newerRawMeta);
      expect(env.storage.store.get(slot1Keys.runKey)).toBe(newerRawRun);
      expect(priv.saveNotice?.tone).toBe('warn');
      expect(priv.saveNotice?.text).toContain('检测到其他标签页');
      expect(priv.saveNotice?.text).toContain('档位 2');
      expect(priv.saveNotice?.text).not.toContain('隔离试玩模式');

      // SettlementOverlay must report meta_protected (never 'saved') when crossTabConflictDetected
      if (priv.settlementOverlay !== null) {
        const updateSpy = vi.spyOn(priv.settlementOverlay, 'update');
        priv.runState = { ...priv.runState!, phase: 'victory' };
        priv.refreshViewModel();
        const lastCall = updateSpy.mock.calls[updateSpy.mock.calls.length - 1];
        expect(lastCall?.[3]).toMatchObject({ settlementSaveState: 'meta_protected' });
        updateSpy.mockRestore();
      }

      // Switching slots clears crossTabConflictDetected and restores normal persistence
      const switchRes = scene.handleSwitchSaveSlot(0);
      expect(switchRes.ok).toBe(true);
      expect(scene.getActiveSaveSlotId()).toBe(0);
      expect(priv.crossTabConflictDetected).toBe(false);
      expect(priv.persistRun).toBe(true);
      expect(priv.persistMeta).toBe(true);
    } finally {
      scene.dispose();
      expect(env.getWindowListenerCount('storage')).toBe(0);
      env.restore();
      activeEnv = null;
    }
  });

  it('[Stage 17.2] invalidates Base Camp cache on non-active slot mutation without freezing active slot, and ignores unrelated keys / non-localStorage / ?seed= mode', () => {
    // Case A: non-active slot mutation invalidates cache without freezing active slot 0; unrelated/foreign events ignored
    {
      const env = installBrowserEnv('');
      const slot2Keys = getSlotStorageKeys(2);
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        expect(scene.getActiveSaveSlotId()).toBe(0);
        priv.buildCurrentBaseCampView();
        expect(priv.cachedBaseCampSaveSlots).not.toBeNull();
        expect(priv.cachedBaseCampStorageUsage).not.toBeNull();

        // Unrelated key -> 100% ignored, cache stays intact
        env.dispatchWindowEvent('storage', {
          key: 'nightcodex.motion',
          storageArea: env.storage,
        });
        expect(priv.cachedBaseCampSaveSlots).not.toBeNull();
        expect(priv.crossTabConflictDetected).toBe(false);

        // key: undefined -> ignored
        env.dispatchWindowEvent('storage', {
          key: undefined,
          storageArea: env.storage,
        });
        expect(priv.cachedBaseCampSaveSlots).not.toBeNull();

        // Different storageArea (e.g. sessionStorage) -> ignored even for active slot key
        env.dispatchWindowEvent('storage', {
          key: getSlotStorageKeys(0).metaKey,
          storageArea: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        });
        expect(priv.cachedBaseCampSaveSlots).not.toBeNull();
        expect(priv.crossTabConflictDetected).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(true);

        // Non-active slot (slot 2) mutated -> invalidates cache, does NOT freeze slot 0
        env.dispatchWindowEvent('storage', {
          key: slot2Keys.metaKey,
          storageArea: env.storage,
        });
        expect(priv.cachedBaseCampSaveSlots).toBeNull();
        expect(priv.cachedBaseCampStorageUsage).toBeNull();
        expect(priv.crossTabConflictDetected).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(true);
      } finally {
        scene.dispose();
        expect(env.getWindowListenerCount('storage')).toBe(0);
        env.restore();
        activeEnv = null;
      }
    }

    // Case B: ?seed= isolated mode ignores storage events completely
    {
      const env = installBrowserEnv('?seed=20260915');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        env.dispatchWindowEvent('storage', {
          key: getSlotStorageKeys(0).metaKey,
          storageArea: env.storage,
        });
        expect(priv.crossTabConflictDetected).toBe(false);
        expect(priv.saveNotice).toBeNull();
      } finally {
        scene.dispose();
        expect(env.getWindowListenerCount('storage')).toBe(0);
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 17.5 Red-Team Audit] unblocks slot switch/copy after prior write failure, blocks Chronicle backup import under metaProtected+conflict, survives hostile StorageEvent getters, and preserves Base Camp conflict banner', () => {
    // Defect #1 [P2]: Prior runWriteFailed/metaWriteFailed MUST NOT deadlock handleSwitchSaveSlot or handleCopySaveSlot after cross-tab conflict
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        runWriteFailed: boolean;
        metaWriteFailed: boolean;
        saveWriteFailed: boolean;
        syncAggregateSaveWriteFailed(): boolean;
        readSnapshot(): { readonly saveStatusLabel?: string | null };
      };
      try {
        expect(scene.getActiveSaveSlotId()).toBe(0);
        // Simulate prior transient write failure before cross-tab event arrives
        priv.runWriteFailed = true;
        priv.metaWriteFailed = true;
        priv.syncAggregateSaveWriteFailed();
        expect(priv.saveWriteFailed).toBe(true);

        // Tab B writes Slot 0 -> Tab A receives cross-tab conflict
        const slot0Keys = getSlotStorageKeys(0);
        const tabBMeta = { ...createDefaultMetaProgress(CONTENT_PACK), bestFloor: 5, runsAttempted: 4 };
        expect(
          saveMetaProgress(tabBMeta, createSlotScopedStorage(env.storage, 0), undefined, {
            content: CONTENT_PACK,
          }).ok,
        ).toBe(true);
        const tabBRawMeta = env.storage.store.get(slot0Keys.metaKey)!;

        env.dispatchWindowEvent('storage', {
          key: slot0Keys.metaKey,
          storageArea: env.storage,
        });
        expect(priv.crossTabConflictDetected).toBe(true);
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.readSnapshot().saveStatusLabel).toBe('⚠ 存档异常');

        // Copy Slot 0 -> Slot 2 succeeds cleanly (copies Tab B's fresh storage, never deadlocks!)
        const copyRes = scene.handleCopySaveSlot(0, 2);
        expect(copyRes.ok).toBe(true);
        expect(env.storage.store.get(slot0Keys.metaKey)).toBe(tabBRawMeta);

        // Switch Slot 0 -> Slot 1 succeeds cleanly and recovers from cross-tab conflict!
        const swRes = scene.handleSwitchSaveSlot(1);
        expect(swRes.ok).toBe(true);
        expect(scene.getActiveSaveSlotId()).toBe(1);
        expect(priv.crossTabConflictDetected).toBe(false);
        expect(env.storage.store.get(slot0Keys.metaKey)).toBe(tabBRawMeta);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Defect #2 [P2]: handleInspectMetaBackup & handleImportMetaBackup MUST fail closed when metaProtected===true AND crossTabConflictDetected===true
    {
      const env = installBrowserEnv('');
      const slot0Keys = getSlotStorageKeys(0);
      // Boot Tab A with corrupted Slot 0 meta -> metaProtected=true, persistMeta=false
      env.storage.store.set(slot0Keys.metaKey, '{corrupted_meta_json');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        metaProtected: boolean;
      };
      try {
        expect(priv.metaProtected).toBe(true);
        expect(priv.persistMeta).toBe(false);

        // Tab B repairs/writes Slot 0 in localStorage
        const tabBMeta = {
          ...createDefaultMetaProgress(CONTENT_PACK),
          bestFloor: 5,
          runsAttempted: 7,
          runsCompleted: 3,
        };
        expect(
          saveMetaProgress(tabBMeta, createSlotScopedStorage(env.storage, 0), undefined, {
            content: CONTENT_PACK,
          }).ok,
        ).toBe(true);
        const tabBRaw = env.storage.store.get(slot0Keys.metaKey)!;

        env.dispatchWindowEvent('storage', {
          key: slot0Keys.metaKey,
          storageArea: env.storage,
        });
        expect(priv.crossTabConflictDetected).toBe(true);

        const olderCode = exportMetaBackupCode(createDefaultMetaProgress(CONTENT_PACK), {
          content: CONTENT_PACK,
        });
        expect(olderCode.ok).toBe(true);
        if (olderCode.ok) {
          expect(scene.handleInspectMetaBackup(olderCode.code)).toEqual({
            ok: false,
            reason: 'storage_unavailable',
          });
          expect(scene.handleImportMetaBackup(olderCode.code, 'replace')).toEqual({
            ok: false,
            reason: 'storage_unavailable',
          });
          // Tab B's Slot 0 meta is 100% preserved and persistMeta stays false!
          expect(env.storage.store.get(slot0Keys.metaKey)).toBe(tabBRaw);
          expect(priv.persistMeta).toBe(false);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Defect #3 [P3]: Hostile StorageEvent getters on storageArea or key MUST NOT throw uncaught exceptions
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv;
      try {
        const hostileAreaEvent = Object.defineProperty({}, 'storageArea', {
          get() {
            throw new Error('HostileStorageAreaGetter');
          },
          enumerable: true,
        });
        const hostileKeyEvent = Object.defineProperty(
          { storageArea: env.storage },
          'key',
          {
            get() {
              throw new Error('HostileKeyGetter');
            },
            enumerable: true,
          },
        );
        expect(() => env.dispatchWindowEvent('storage', hostileAreaEvent)).not.toThrow();
        expect(() => env.dispatchWindowEvent('storage', hostileKeyEvent)).not.toThrow();
        expect(priv.crossTabConflictDetected).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // Defect #4 [P3]: openBaseCampFromSettlement & persistHubMetaIfAllowed MUST preserve baseCampSaveSlotNotice during crossTabConflictDetected
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneSlotPriv & {
        openBaseCampFromSettlement(): void;
        persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
      };
      try {
        env.dispatchWindowEvent('storage', {
          key: getSlotStorageKeys(0).metaKey,
          storageArea: env.storage,
        });
        expect(priv.crossTabConflictDetected).toBe(true);
        expect(priv.baseCampSaveSlotNotice?.text).toContain('检测到其他标签页已修改档位 1');

        // Transitioning from Settlement to Base Camp preserves the conflict warning banner
        priv.openBaseCampFromSettlement();
        expect(priv.baseCampSaveSlotNotice?.text).toContain('检测到其他标签页已修改档位 1');
        expect(priv.buildCurrentBaseCampView().saveSlotNotice?.text).toContain(
          '检测到其他标签页已修改档位 1',
        );

        // Toggling hub loadout (which calls persistHubMetaIfAllowed) preserves the conflict warning banner
        priv.persistHubMetaIfAllowed({
          ...priv.metaProgress!,
          selectedDifficultyId: 'standard',
        });
        expect(priv.baseCampSaveSlotNotice?.text).toContain('检测到其他标签页已修改档位 1');
        expect(priv.buildCurrentBaseCampView().saveSlotNotice?.text).toContain(
          '检测到其他标签页已修改档位 1',
        );
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('contains zero originality redline terms in tests/save-slots-scene-wiring.test.ts', () => {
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
      resolve(process.cwd(), 'tests/save-slots-scene-wiring.test.ts'),
      'utf8',
    );
    expect(src).not.toMatch(forbidden);
  });
});
