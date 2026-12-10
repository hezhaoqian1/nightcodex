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
import {
  SETTLEMENT_TXN_STORAGE_KEY,
  getBackupStorageKey,
} from '../src/save/atomicStorage';
import {
  META_BACKUP_STORAGE_KEY,
  META_STORAGE_KEY,
  RUN_BACKUP_STORAGE_KEY,
  RUN_STORAGE_KEY,
  clearRunSave,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  exportMetaBackupCode,
  importMetaBackupToStorage,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  recoverPendingSettlementInStorage,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene, resolveBootSaveNotice } from '../src/scenes/ExploreScene';
import { createRun, stateHash, step, type Direction, type RunState } from '../src/sim/index';
import type { SaveNoticeView } from '../src/ui/viewModel';

class TrackedStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];
  public failOnSetKeyOnce: string | null = null;
  public tearOnSetKeyOnce: string | null = null;
  public failOnSetKeys = new Set<string>();
  public failOnRemoveKey: string | null = null;
  public maxTotalChars: number | null = null;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    if (this.failOnSetKeys.has(key)) {
      throw new Error('SimulatedPersistentSetError');
    }
    if (this.tearOnSetKeyOnce === key) {
      this.tearOnSetKeyOnce = null;
      this.store.set(key, value.slice(0, Math.min(24, value.length)));
      throw new Error('SimulatedTornWriteError');
    }
    if (this.failOnSetKeyOnce === key) {
      this.failOnSetKeyOnce = null;
      throw new Error('SimulatedQuotaError');
    }
    if (this.maxTotalChars !== null) {
      let total = value.length;
      for (const [k, v] of this.store.entries()) {
        if (k !== key) total += v.length;
      }
      if (total > this.maxTotalChars) {
        throw new Error('SimulatedQuotaExceededError');
      }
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
    addEventListener: () => {},
    removeEventListener: () => {},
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

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function makeMovedExploreRun(seed: number): { readonly run1: RunState; readonly run2: RunState } {
  const run1 = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  let run2 = run1;
  for (const dir of dirs) {
    const next = step(run1, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'explore' && next.stats.stepsTaken > run1.stats.stepsTaken) {
      run2 = next;
      break;
    }
  }
  if (run2 === run1) {
    run2 = step(run1, { type: 'wait' }, CONTENT_PACK);
  }
  return { run1, run2 };
}

describe('Stage 2.3 Wiring — Atomic Shadow-Backup, WAL Settlement & ExploreScene Recovery', () => {
  it('rotates valid primary into .bak only on overwrite, auto-recovers torn primary + heals primary, and blocks tamper/version_mismatch fallback', () => {
    const storage = new TrackedStorage();
    const { run1, run2 } = makeMovedExploreRun(41001);
    const runBakKey = getBackupStorageKey(RUN_STORAGE_KEY);
    const metaBakKey = getBackupStorageKey(META_STORAGE_KEY);

    // 1. Contract #1: First write into empty slot MUST NOT create `.bak`
    expect(saveRunState(run1, storage, () => 1799100001000)).toEqual({ ok: true });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(true);
    expect(storage.store.has(runBakKey)).toBe(false);
    const run1Raw = storage.store.get(RUN_STORAGE_KEY)!;

    // 2. Contract #2: Second distinct write rotates valid `run1` into `.bak`
    expect(saveRunState(run2, storage, () => 1799100002000)).toEqual({ ok: true });
    expect(storage.store.get(runBakKey)).toBe(run1Raw);
    const run2Raw = storage.store.get(RUN_STORAGE_KEY)!;
    expect(run2Raw).not.toBe(run1Raw);

    // 3. Torn primary write on run -> loadRunSave auto-recovers `.bak` (run1), heals primary, and marks recoveredFromBackup: true
    storage.store.set(RUN_STORAGE_KEY, '{"schemaVersion":1,"state":{TRUNCATED');
    const recoveredRun = loadRunSave(storage);
    expect(recoveredRun.status).toBe('ok');
    if (recoveredRun.status === 'ok') {
      expect(recoveredRun.recoveredFromBackup).toBe(true);
      expect(recoveredRun.primaryCorruptionReason).toBe('invalid_json');
      expect(stateHash(recoveredRun.data.state)).toBe(stateHash(run1));
    }
    // Primary healed cleanly from `.bak`
    expect(storage.store.get(RUN_STORAGE_KEY)).toBe(run1Raw);

    // 4. Contract #3: Strict allowlist — tampered stateHash MUST NOT fall back to `.bak`!
    const parsedRun2 = JSON.parse(run2Raw) as { stateHash: string; [k: string]: unknown };
    const flippedHash =
      (parsedRun2.stateHash[0] === 'a' ? 'b' : 'a') + parsedRun2.stateHash.slice(1);
    storage.store.set(RUN_STORAGE_KEY, JSON.stringify({ ...parsedRun2, stateHash: flippedHash }));
    storage.store.set(runBakKey, run1Raw);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'state_hash_mismatch' });
    // Tampered run slot + stale `.bak` cleared so reload cannot resurrect older `.bak`
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
    expect(storage.store.has(runBakKey)).toBe(false);

    // 5. Meta `.bak` rotation & auto-recovery + version_mismatch protection
    const meta1: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      bestFloor: 2,
      runsAttempted: 1,
    };
    const meta2: MetaProgress = {
      ...meta1,
      bestFloor: 4,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    expect(saveMetaProgress(meta1, storage, () => 1799100003000)).toEqual({ ok: true });
    expect(storage.store.has(metaBakKey)).toBe(false);
    const meta1Raw = storage.store.get(META_STORAGE_KEY)!;

    expect(saveMetaProgress(meta2, storage, () => 1799100004000)).toEqual({ ok: true });
    expect(storage.store.get(metaBakKey)).toBe(meta1Raw);

    // 0-byte torn write on META_STORAGE_KEY -> auto-recovers meta1 from `.bak` and heals primary!
    storage.store.set(META_STORAGE_KEY, '');
    const recoveredMeta = loadMetaSave(storage);
    expect(recoveredMeta.status).toBe('ok');
    if (recoveredMeta.status === 'ok') {
      expect(recoveredMeta.recoveredFromBackup).toBe(true);
      expect(recoveredMeta.data.bestFloor).toBe(2);
    }
    expect(storage.store.get(META_STORAGE_KEY)).toBe(meta1Raw);

    // Future version_mismatch on META_STORAGE_KEY MUST NOT fall back to older `.bak` and MUST preserve primary!
    storage.store.set(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 99, savedAt: 1 }));
    storage.store.set(metaBakKey, meta1Raw);
    expect(loadMetaSave(storage)).toEqual({ status: 'version_mismatch', foundVersion: 99 });
    expect(storage.store.get(META_STORAGE_KEY)).toBe(
      JSON.stringify({ schemaVersion: 99, savedAt: 1 }),
    );
  });

  it('clearRunSave removes .bak BEFORE primary when present and issues only 1 removeItem when .bak is absent', () => {
    const storage = new TrackedStorage();
    const { run1, run2 } = makeMovedExploreRun(41002);
    const runBakKey = getBackupStorageKey(RUN_STORAGE_KEY);

    // Single write -> no `.bak` -> clearRunSave calls removeItem ONCE
    expect(saveRunState(run1, storage, () => 1799100010000)).toEqual({ ok: true });
    storage.ops.length = 0;
    clearRunSave(storage);
    expect(storage.ops).toEqual([`rm:${RUN_STORAGE_KEY}`]);

    // Two writes -> `.bak` exists -> clearRunSave removes `.bak` FIRST, THEN primary!
    expect(saveRunState(run1, storage, () => 1799100011000)).toEqual({ ok: true });
    expect(saveRunState(run2, storage, () => 1799100012000)).toEqual({ ok: true });
    storage.ops.length = 0;
    clearRunSave(storage);
    expect(storage.ops).toEqual([`rm:${runBakKey}`, `rm:${RUN_STORAGE_KEY}`]);
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
    expect(storage.store.has(runBakKey)).toBe(false);
  });

  it('boots ExploreScene with auto-recovered .bak saves and renders originality-clean HUD recovery notices', () => {
    const env = installBrowserEnv('');
    const { run1, run2 } = makeMovedExploreRun(41003);
    const meta1 = mergeMetaFromRun(null, run1, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    const meta2: MetaProgress = { ...meta1, bestFloor: 3, runsAttempted: 2 };
    expect(saveMetaProgress(meta1, env.storage, () => 1799100020000)).toEqual({ ok: true });
    expect(saveMetaProgress(meta2, env.storage, () => 1799100021000)).toEqual({ ok: true });
    expect(saveRunState(run1, env.storage, () => 1799100022000)).toEqual({ ok: true });
    expect(saveRunState(run2, env.storage, () => 1799100023000)).toEqual({ ok: true });

    // Tear primary RUN save while `.bak` holds valid run1
    env.storage.store.set(RUN_STORAGE_KEY, '{torn_json');

    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as {
      runState: RunState | null;
      saveNotice: SaveNoticeView | null;
      saveWriteFailed: boolean;
    };
    try {
      expect(priv.saveWriteFailed).toBe(false);
      expect(priv.runState).not.toBeNull();
      expect(stateHash(priv.runState!)).toBe(stateHash(run1));
      expect(priv.saveNotice?.text).toContain('影备自动回滚');
    } finally {
      scene.dispose();
    }

    // Verify resolveBootSaveNotice directly has zero originality-redline terms across all recovery variants
    const decode = (codes: readonly number[]): string => String.fromCharCode(...codes);
    const forbidden = new RegExp(
      [
        decode([112, 111, 107, 101, 109, 111, 110]),
        decode([112, 111, 107, 233, 109, 111, 110]),
        `\\b${decode([112, 111, 107, 101])}`,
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
    const noticeVariants = [
      resolveBootSaveNotice('resumed', false, false, run1, true, { runRecoveredFromBackup: true }),
      resolveBootSaveNotice('resumed', false, false, run1, true, { metaRecoveredFromBackup: true }),
      resolveBootSaveNotice('resumed', false, false, run1, true, {
        metaRecoveredFromBackup: true,
        runRecoveredFromBackup: true,
      }),
      resolveBootSaveNotice('meta_loaded', false, false, run1, true, {
        metaRecoveredFromBackup: true,
      }),
      resolveBootSaveNotice('run_degraded', false, true, run1, true, {
        metaRecoveredFromBackup: true,
      }),
      resolveBootSaveNotice('meta_loaded', false, false, run1, true, {
        settlementRecovered: true,
      }),
    ];
    for (const view of noticeVariants) {
      expect(view).not.toBeNull();
      expect(view!.text).not.toMatch(forbidden);
    }

    // Verify source files scanned for originality redlines
    const repoRoot = resolve(import.meta.dirname, '..');
    expect(readFileSync(resolve(repoRoot, 'tests/save-stage2-wiring.test.ts'), 'utf8')).not.toMatch(
      forbidden,
    );
  });

  it('closes ExploreScene pre-clear crash-loss window by settling via WAL BEFORE removing RUN_STORAGE_KEY', () => {
    const env = installBrowserEnv('');
    const { run1 } = makeMovedExploreRun(41004);
    const meta0 = mergeMetaFromRun(null, run1, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(saveMetaProgress(meta0, env.storage, () => 1799100030000)).toEqual({ ok: true });
    expect(saveRunState(run1, env.storage, () => 1799100031000)).toEqual({ ok: true });

    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as {
      runState: RunState | null;
      persistProgressAfterStep(prev: RunState, next: RunState, input: { type: 'wait' }): void;
    };
    try {
      const terminalVictory: RunState = {
        ...run1,
        phase: 'victory',
        floor: 5,
        maxFloors: 5,
        stats: { ...run1.stats, battlesWon: 5, maxFloorReached: 5 },
      };
      env.storage.ops.length = 0;
      priv.persistProgressAfterStep(run1, terminalVictory, { type: 'wait' });

      // Transactional settlement MUST write txnKey AND metaKey BEFORE removing RUN_STORAGE_KEY!
      const setTxnIdx = env.storage.ops.indexOf(`set:${SETTLEMENT_TXN_STORAGE_KEY}`);
      const setMetaIdx = env.storage.ops.indexOf(`set:${META_STORAGE_KEY}`);
      const rmRunIdx = env.storage.ops.indexOf(`rm:${RUN_STORAGE_KEY}`);
      expect(setTxnIdx).toBeGreaterThanOrEqual(0);
      expect(setMetaIdx).toBeGreaterThan(setTxnIdx);
      expect(rmRunIdx).toBeGreaterThan(setMetaIdx);
      // Clean post-settlement state: meta updated, run cleared, txn cleared!
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
      expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      const reloadedMeta = loadMetaSave(env.storage);
      expect(reloadedMeta.status).toBe('ok');
      if (reloadedMeta.status === 'ok') {
        expect(reloadedMeta.data.runsCompleted).toBe(1);
        expect(reloadedMeta.data.bestFloor).toBe(5);
      }
    } finally {
      scene.dispose();
    }
  });

  it('preserves default commitSettledRunToStorage call-count contract while supporting useTransactionLog crash recovery', () => {
    const storage = new TrackedStorage();
    const { run1 } = makeMovedExploreRun(41005);
    const meta0 = mergeMetaFromRun(null, run1, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(saveMetaProgress(meta0, storage, () => 1799100040000)).toEqual({ ok: true });
    expect(saveRunState(run1, storage, () => 1799100041000)).toEqual({ ok: true });

    const terminalVictory: RunState = {
      ...run1,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...run1.stats, battlesWon: 5, maxFloorReached: 5 },
    };
    // Default (useTransactionLog omitted/false): does NOT write SETTLEMENT_TXN_STORAGE_KEY
    storage.ops.length = 0;
    const defaultCommit = commitSettledRunToStorage(
      meta0,
      terminalVictory,
      CONTENT_PACK,
      storage,
      () => 1799100042000,
    );
    expect(defaultCommit.metaWrite).toEqual({ ok: true });
    expect(storage.ops).not.toContain(`set:${SETTLEMENT_TXN_STORAGE_KEY}`);
  });

  it('recovers interrupted settlement WAL on ExploreScene boot across pre-meta, torn-meta, post-meta crashes and rejects tampered WAL payloads', () => {
    const { run1 } = makeMovedExploreRun(41006);
    const meta0 = mergeMetaFromRun(null, run1, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    const terminalVictory: RunState = {
      ...run1,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...run1.stats, battlesWon: 6, maxFloorReached: 5 },
    };

    // (a) Torn META write during transactional settlement -> WAL survives -> ExploreScene boot rolls forward cleanly
    {
      const env = installBrowserEnv('');
      expect(saveMetaProgress(meta0, env.storage, () => 1799100050000)).toEqual({ ok: true });
      expect(saveRunState(run1, env.storage, () => 1799100051000)).toEqual({ ok: true });

      env.storage.tearOnSetKeyOnce = META_STORAGE_KEY;
      const failedCommit = commitSettledRunToStorage(
        meta0,
        terminalVictory,
        CONTENT_PACK,
        env.storage,
        () => 1799100052000,
        { useTransactionLog: true },
      );
      expect(failedCommit.metaWrite.ok).toBe(false);
      // WAL & lingering run MUST both survive a torn meta write!
      expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as {
        metaProgress: MetaProgress | null;
        saveNotice: SaveNoticeView | null;
        saveWriteFailed: boolean;
      };
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.runsCompleted).toBe(1);
        expect(priv.metaProgress?.bestFloor).toBe(5);
        expect(priv.saveNotice?.text).toContain('已自动恢复中断的结算记录');
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // (b) Crash AFTER META committed to meta1 but BEFORE RUN cleared -> ExploreScene boot cleans up with ZERO double-settlement
    {
      const env = installBrowserEnv('');
      expect(saveMetaProgress(meta0, env.storage, () => 1799100060000)).toEqual({ ok: true });
      expect(saveRunState(run1, env.storage, () => 1799100061000)).toEqual({ ok: true });

      env.storage.failOnRemoveKey = RUN_STORAGE_KEY;
      const partialCommit = commitSettledRunToStorage(
        meta0,
        terminalVictory,
        CONTENT_PACK,
        env.storage,
        () => 1799100062000,
        { useTransactionLog: true },
      );
      expect(partialCommit.metaWrite.ok).toBe(true);
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);
      expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

      // Next boot after storage recovers: Case A completed_cleanup deletes lingering run & txn without double-settling!
      env.storage.failOnRemoveKey = null;
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as {
        metaProgress: MetaProgress | null;
        saveNotice: SaveNoticeView | null;
        saveWriteFailed: boolean;
      };
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.runsCompleted).toBe(1);
        expect(priv.metaProgress?.runsAttempted).toBe(1);
        expect(priv.saveNotice?.text).toContain('已自动恢复中断的结算记录');
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // (c) Tampered pendingMetaPayload inside nightcodex.txn.v1 fails closed (`corrupted_cleared`), preserving original meta0 & run1
    {
      const storage = new TrackedStorage();
      expect(saveMetaProgress(meta0, storage, () => 1799100070000)).toEqual({ ok: true });
      expect(saveRunState(run1, storage, () => 1799100071000)).toEqual({ ok: true });
      const origMetaRaw = storage.store.get(META_STORAGE_KEY)!;
      const origRunRaw = storage.store.get(RUN_STORAGE_KEY)!;

      // Capture a legitimate WAL then tamper its pendingMetaPayload
      storage.tearOnSetKeyOnce = META_STORAGE_KEY;
      commitSettledRunToStorage(
        meta0,
        terminalVictory,
        CONTENT_PACK,
        storage,
        () => 1799100072000,
        { useTransactionLog: true },
      );
      storage.store.set(META_STORAGE_KEY, origMetaRaw);
      const txnObj = JSON.parse(storage.store.get(SETTLEMENT_TXN_STORAGE_KEY)!) as {
        pendingMetaPayload?: string;
        [k: string]: unknown;
      };
      expect(typeof txnObj.pendingMetaPayload).toBe('string');
      const tamperedPending = JSON.parse(txnObj.pendingMetaPayload!) as {
        runsCompleted: number;
        [k: string]: unknown;
      };
      tamperedPending.runsCompleted = 999;
      txnObj.pendingMetaPayload = JSON.stringify(tamperedPending);
      storage.store.set(SETTLEMENT_TXN_STORAGE_KEY, JSON.stringify(txnObj));

      const recovery = recoverPendingSettlementInStorage(storage, { content: CONTENT_PACK });
      expect(recovery.status).toBe('corrupted_cleared');
      expect(storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      expect(storage.store.get(META_STORAGE_KEY)).toBe(origMetaRaw);
      expect(storage.store.get(RUN_STORAGE_KEY)).toBe(origRunRaw);
    }
  });

  it('rotates existing meta into .bak on importMetaBackupToStorage and recovers cleanly if primary is later torn', () => {
    const storage = new TrackedStorage();
    const meta1: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      bestFloor: 2,
      runsCompleted: 1,
      runsAttempted: 1,
    };
    const meta2: MetaProgress = {
      ...meta1,
      bestFloor: 4,
      runsCompleted: 2,
      runsAttempted: 2,
    };
    expect(saveMetaProgress(meta1, storage, () => 1799100080000)).toEqual({ ok: true });
    const meta1Raw = storage.store.get(META_STORAGE_KEY)!;
    const exported2 = exportMetaBackupCode(meta2);
    expect(exported2.ok).toBe(true);
    if (!exported2.ok) return;

    const imported = importMetaBackupToStorage(exported2.code, storage, {
      mode: 'replace',
      now: () => 1799100081000,
    });
    expect(imported.ok).toBe(true);
    expect(storage.store.get(META_BACKUP_STORAGE_KEY)).toBe(meta1Raw);

    // Tear primary -> loadMetaSave auto-recovers meta1 from `.bak`
    storage.store.set(META_STORAGE_KEY, '{corrupted_after_import');
    const recovered = loadMetaSave(storage);
    expect(recovered.status).toBe('ok');
    if (recovered.status === 'ok') {
      expect(recovered.recoveredFromBackup).toBe(true);
      expect(recovered.data.bestFloor).toBe(2);
    }
  });

  it('[Stage 2.3 Red-Team P1-1..P1-5 & P2-1..P2-2] closes orphaned .bak resurrection, invalid/torn run hash, stale meta .bak clobber, run_cleanup_failed resume, custom pack wipe, and corrupt primary rotation', () => {
    const { run1, run2 } = makeMovedExploreRun(41009);
    const metaOld = mergeMetaFromRun(null, run1, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    const metaMid: MetaProgress = { ...metaOld, bestFloor: 3, runsAttempted: 2 };
    const terminalVictory: RunState = {
      ...run2,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...run2.stats, battlesWon: 6, maxFloorReached: 5 },
    };

    // --- P1-1: Stage 2d early RUN eviction + lingering orphaned RUN.bak MUST be cleaned on recovery (no resurrection!) ---
    {
      const s = new TrackedStorage();
      expect(saveMetaProgress(metaOld, s, () => 1799200001000)).toEqual({ ok: true });
      expect(saveRunState(run1, s, () => 1799200002000)).toEqual({ ok: true });
      expect(saveRunState(run2, s, () => 1799200003000)).toEqual({ ok: true });
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(true);

      let currentBytes = 0;
      for (const v of s.store.values()) currentBytes += v.length;
      s.maxTotalChars = currentBytes + 350;
      s.failOnRemoveKey = RUN_BACKUP_STORAGE_KEY;

      const settledRes = commitSettledRunToStorage(
        metaOld,
        terminalVictory,
        CONTENT_PACK,
        s,
        () => 1799200004000,
        { useTransactionLog: true },
      );
      expect(settledRes.metaWrite.ok).toBe(true);
      expect(s.store.has(RUN_STORAGE_KEY)).toBe(false);
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(true);
      expect(s.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

      // Fault cleared -> recovery MUST delete orphaned RUN.bak and WAL, so loadRunSave returns empty!
      s.maxTotalChars = null;
      s.failOnRemoveKey = null;
      const rec = recoverPendingSettlementInStorage(s, { content: CONTENT_PACK });
      expect(rec.status).toBe('completed_cleanup');
      expect(rec.txnCleared).toBe(true);
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(false);
      expect(s.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      expect(loadRunSave(s).status).toBe('empty');
    }

    // --- P1-2a: Invalid stateHash token in RUN_STORAGE_KEY must NOT brick transactional settlement ---
    {
      const s = new TrackedStorage();
      expect(saveMetaProgress(metaOld, s, () => 1799200010000)).toEqual({ ok: true });
      s.store.set(
        RUN_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 1, savedAt: 1, stateHash: 'bad hash with spaces!', state: {} }),
      );
      const res = commitSettledRunToStorage(
        metaOld,
        terminalVictory,
        CONTENT_PACK,
        s,
        () => 1799200011000,
        { useTransactionLog: true },
      );
      expect(res.metaWrite).toEqual({ ok: true });
      expect(s.store.has(RUN_STORAGE_KEY)).toBe(false);
    }

    // --- P1-2b: Torn RUN_STORAGE_KEY + valid RUN.bak before settlement + torn META crash -> clears BOTH primary & .bak ---
    {
      const s = new TrackedStorage();
      expect(saveMetaProgress(metaOld, s, () => 1799200020000)).toEqual({ ok: true });
      expect(saveRunState(run1, s, () => 1799200021000)).toEqual({ ok: true });
      expect(saveRunState(run2, s, () => 1799200022000)).toEqual({ ok: true });
      s.store.set(RUN_STORAGE_KEY, '{torn_run_primary');
      s.tearOnSetKeyOnce = META_STORAGE_KEY;

      const failed = commitSettledRunToStorage(
        metaOld,
        terminalVictory,
        CONTENT_PACK,
        s,
        () => 1799200023000,
        { useTransactionLog: true },
      );
      expect(failed.metaWrite.ok).toBe(false);
      const rec = recoverPendingSettlementInStorage(s, { content: CONTENT_PACK });
      expect(rec.status).toBe('rolled_forward');
      expect(rec.runCleared).toBe(true);
      expect(rec.txnCleared).toBe(true);
      expect(s.store.has(RUN_STORAGE_KEY)).toBe(false);
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(false);
      expect(loadRunSave(s).status).toBe('empty');
    }

    // --- P1-3: Older metaOld in .bak + metaMid in primary + failed .bak rotation + torn META write -> rolls forward metaAfter! ---
    {
      const s = new TrackedStorage();
      expect(saveMetaProgress(metaOld, s, () => 1799200030000)).toEqual({ ok: true });
      expect(saveMetaProgress(metaMid, s, () => 1799200031000)).toEqual({ ok: true });
      expect(saveRunState(run1, s, () => 1799200032000)).toEqual({ ok: true });

      s.failOnSetKeys.add(META_BACKUP_STORAGE_KEY);
      s.tearOnSetKeyOnce = META_STORAGE_KEY;
      const failed = commitSettledRunToStorage(
        metaMid,
        terminalVictory,
        CONTENT_PACK,
        s,
        () => 1799200033000,
        { useTransactionLog: true },
      );
      expect(failed.metaWrite.ok).toBe(false);

      s.failOnSetKeys.clear();
      const rec = recoverPendingSettlementInStorage(s, { content: CONTENT_PACK });
      expect(rec.status).toBe('rolled_forward');
      const loaded = loadMetaSave(s);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.bestFloor).toBe(5);
        expect(loaded.data.runsCompleted).toBe(1);
      }

      // Also verify stale compact WAL + torn META primary + valid META.bak preserves `metaRecoveredFromBackup` HUD notice!
      const envStale = installBrowserEnv('');
      expect(saveMetaProgress(metaOld, envStale.storage, () => 1799200034000)).toEqual({ ok: true });
      expect(saveMetaProgress(metaMid, envStale.storage, () => 1799200035000)).toEqual({ ok: true });
      envStale.storage.store.set(META_STORAGE_KEY, '{torn_meta_with_stale_wal');
      envStale.storage.store.set(
        SETTLEMENT_TXN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          txnId: '0123456789abcdef',
          runStateHash: stateHash(run1),
          metaHashBefore: '1111111111111111',
          metaHashAfter: '2222222222222222',
          phase: 'prepared',
          createdAt: 1799200035100,
        }),
      );
      const sceneStale = new ExploreScene();
      sceneStale.create();
      const privStale = sceneStale as unknown as {
        metaProgress: MetaProgress | null;
        saveNotice: SaveNoticeView | null;
      };
      try {
        expect(privStale.metaProgress?.bestFloor).toBe(metaOld.bestFloor);
        expect(privStale.saveNotice?.text).toContain('影备自动回滚');
        expect(envStale.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      } finally {
        sceneStale.dispose();
        envStale.restore();
        activeEnv = null;
      }
    }

    // --- P1-4: ExploreScene boot on `run_cleanup_failed` MUST NOT resume lingering settled run + isolated boot leaves WAL untouched ---
    {
      const env = installBrowserEnv('');
      expect(saveMetaProgress(metaOld, env.storage, () => 1799200040000)).toEqual({ ok: true });
      expect(saveRunState(run1, env.storage, () => 1799200041000)).toEqual({ ok: true });
      env.storage.failOnRemoveKey = RUN_STORAGE_KEY;
      const partial = commitSettledRunToStorage(
        metaOld,
        terminalVictory,
        CONTENT_PACK,
        env.storage,
        () => 1799200042000,
        { useTransactionLog: true },
      );
      expect(partial.metaWrite.ok).toBe(true);
      expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);
      expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

      // Still failing removeItem(RUN_STORAGE_KEY) during boot!
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as {
        runState: RunState | null;
        saveWriteFailed: boolean;
        saveNotice: SaveNoticeView | null;
      };
      try {
        expect(priv.saveWriteFailed).toBe(true);
        // MUST NOT resume the already-settled `run1`!
        expect(priv.runState).not.toBeNull();
        expect(stateHash(priv.runState!)).not.toBe(stateHash(run1));
        expect(env.storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
    // Isolated `?seed=777` boot MUST NOT mutate pending SETTLEMENT_TXN_STORAGE_KEY
    {
      const env = installBrowserEnv('?seed=777');
      env.storage.store.set(SETTLEMENT_TXN_STORAGE_KEY, '{"schemaVersion":1,"txnId":"deadbeefdeadbeef"}');
      const rawBefore = env.storage.store.get(SETTLEMENT_TXN_STORAGE_KEY);
      const scene = new ExploreScene();
      scene.create();
      try {
        expect(env.storage.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(rawBefore);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // --- P1-5: loadRunSave MUST NOT wipe valid .bak / primary on invalid custom ContentPack or hostile options.content getter ---
    {
      const s = new TrackedStorage();
      expect(saveRunState(run1, s, () => 1799200050000)).toEqual({ ok: true });
      expect(saveRunState(run2, s, () => 1799200051000)).toEqual({ ok: true });
      const bakRaw = s.store.get(RUN_BACKUP_STORAGE_KEY)!;
      s.store.set(RUN_STORAGE_KEY, '{torn_primary');

      const invalidPack = { ...CONTENT_PACK, species: [] } as unknown as typeof CONTENT_PACK;
      expect(loadRunSave(s, { content: invalidPack })).toEqual({
        status: 'corrupted',
        reason: 'invalid_json',
      });
      expect(s.store.get(RUN_STORAGE_KEY)).toBe('{torn_primary');
      expect(s.store.get(RUN_BACKUP_STORAGE_KEY)).toBe(bakRaw);

      // Hostile throwing options.content getter on valid primary MUST NOT wipe primary or .bak!
      const s2 = new TrackedStorage();
      expect(saveRunState(run1, s2, () => 1799200052000)).toEqual({ ok: true });
      expect(saveRunState(run2, s2, () => 1799200053000)).toEqual({ ok: true });
      const primRaw = s2.store.get(RUN_STORAGE_KEY)!;
      const bakRaw2 = s2.store.get(RUN_BACKUP_STORAGE_KEY)!;
      const hostileOpts = Object.defineProperty({}, 'content', {
        enumerable: true,
        get() {
          throw new Error('options_content_getter_boom');
        },
      }) as { readonly content?: typeof CONTENT_PACK };
      expect(() => loadRunSave(s2, hostileOpts)).not.toThrow();
      expect(loadRunSave(s2, hostileOpts)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(s2.store.get(RUN_STORAGE_KEY)).toBe(primRaw);
      expect(s2.store.get(RUN_BACKUP_STORAGE_KEY)).toBe(bakRaw2);
    }

    // --- P2-1: Corrupt/terminal primary MUST NEVER rotate over intact .bak on saveRunState / saveMetaProgress ---
    {
      const s = new TrackedStorage();
      expect(saveRunState(run1, s, () => 1799200060000)).toEqual({ ok: true });
      const validRunBak = s.store.get(RUN_STORAGE_KEY)!;
      s.store.set(RUN_BACKUP_STORAGE_KEY, validRunBak);
      s.store.set(
        RUN_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 1, savedAt: 1, stateHash: 'forged', state: { phase: 'victory' } }),
      );
      expect(saveRunState(run2, s, () => 1799200061000)).toEqual({ ok: true });
      // Intact .bak MUST NOT be clobbered by the terminal/corrupt primary!
      expect(s.store.get(RUN_BACKUP_STORAGE_KEY)).toBe(validRunBak);

      expect(saveMetaProgress(metaOld, s, () => 1799200062000)).toEqual({ ok: true });
      const validMetaBak = s.store.get(META_STORAGE_KEY)!;
      s.store.set(META_BACKUP_STORAGE_KEY, validMetaBak);
      s.store.set(
        META_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 2, codex: {}, metaHash: '0000000000000000' }),
      );
      expect(saveMetaProgress(metaMid, s, () => 1799200063000)).toEqual({ ok: true });
      expect(s.store.get(META_BACKUP_STORAGE_KEY)).toBe(validMetaBak);
    }

    // --- P2-2: loadRunSave blocks .bak fallback on terminal_phase and oversized_payload, and ExploreScene marks saveWriteFailed when WAL settlement fails ---
    {
      const s = new TrackedStorage();
      expect(saveRunState(run1, s, () => 1799200070000)).toEqual({ ok: true });
      const validBak = s.store.get(RUN_STORAGE_KEY)!;
      s.store.set(RUN_BACKUP_STORAGE_KEY, validBak);
      // Terminal primary (shape-valid floor === dungeon.floor === maxFloors) MUST NOT fall back to older .bak
      const validShapeTerminal: RunState = {
        ...run1,
        phase: 'victory',
        maxFloors: 1,
      };
      s.store.set(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1799200071000,
          stateHash: stateHash(validShapeTerminal),
          state: validShapeTerminal,
        }),
      );
      expect(loadRunSave(s)).toEqual({ status: 'empty', reason: 'terminal_phase' });
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(false);

      // Oversized primary (including whitespace bomb) MUST NOT fall back to older .bak
      s.store.set(RUN_BACKUP_STORAGE_KEY, validBak);
      s.store.set(RUN_STORAGE_KEY, ' '.repeat(1024 * 1024 + 8));
      expect(loadRunSave(s)).toEqual({ status: 'corrupted', reason: 'oversized_payload' });
      expect(s.store.has(RUN_BACKUP_STORAGE_KEY)).toBe(false);
    }
    {
      const env = installBrowserEnv('');
      expect(saveMetaProgress(metaOld, env.storage, () => 1799200080000)).toEqual({ ok: true });
      expect(saveRunState(run1, env.storage, () => 1799200081000)).toEqual({ ok: true });
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as {
        saveWriteFailed: boolean;
        persistProgressAfterStep(prev: RunState, next: RunState, input: { type: 'wait' }): void;
      };
      try {
        env.storage.failOnSetKeys.add(META_STORAGE_KEY);
        env.storage.failOnSetKeys.add(SETTLEMENT_TXN_STORAGE_KEY);
        priv.persistProgressAfterStep(run1, terminalVictory, { type: 'wait' });
        expect(priv.saveWriteFailed).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });
});
