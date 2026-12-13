/**
 * Stage 5.3A — Deterministic Replay Recorder & NCR1 Export/Verify Wiring in ExploreScene
 *
 * Verifies:
 * 1. Fresh run boots (default and `?seed=`) initialize a deterministic `ReplayRecorder`
 *    at frame 0, record every dispatched `Input` transition, export a portable `NCR1-...`
 *    code matching `stateHash(runState)`, and pass `verifyRunReplayCode` with 0 divergence
 *    and 0 state/storage mutation (while failing closed on tampered/corrupted codes).
 * 2. Base Camp embark (`launchHubRun`) and `restart` cleanly re-initialize the recorder
 *    for the new seed + hub loadout with zero input leakage across runs.
 * 3. Mid-run resumed sessions (from `nightcodex.run.v1` or switching to an active-run slot)
 *    fail closed cleanly (`reason: 'resumed_mid_run'`) rather than emitting partial/unverifiable
 *    replays.
 * 4. Defensive guards: `?preview=1` (`preview_mode`), out-of-band `runState` replacement
 *    (`state_replaced`), post-`dispose()` (`disposed`), and originality redlines.
 */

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
import { REPLAY_STORAGE_KEY } from '../src/save/replay';
import { createSlotScopedStorage, resolveSlotStorageKey } from '../src/save/slots';
import {
  RUN_STORAGE_KEY,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type Input,
  type RunState,
} from '../src/sim/index';

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public type = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public scrollTop = 0;
  public width = 0;
  public height = 0;
  public textContent = '';
  public value = '';
  public dataset: Record<string, string> = {};
  public style: Record<string, string> = {};
  public children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly classList = {
    add: (..._cls: string[]) => {},
    remove: (..._cls: string[]) => {},
    toggle: (_cls: string, _force?: boolean) => false,
    contains: (_cls: string) => false,
  };
  private readonly attrs = new Map<string, string>();

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: FakeEl): FakeEl {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children = [];
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(): boolean {
    return false;
  }
  public focus(): void {}
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public getContext(): null {
    return null;
  }
}

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];
  public failOnSetKey: string | null = null;
  public maxBytes: number | null = null;
  public failSetKeyIfPresent: { readonly targetKey: string; readonly whileKeyPresent: string } | null =
    null;

  public totalChars(): number {
    let total = 0;
    for (const [k, v] of this.store.entries()) {
      total += k.length + v.length;
    }
    return total;
  }

  public getItem(key: string): string | null {
    this.ops.push(`get:${key}`);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    if (this.failOnSetKey === key) {
      throw new Error(`QuotaExceededError: setItem(${key})`);
    }
    if (
      this.failSetKeyIfPresent !== null &&
      this.failSetKeyIfPresent.targetKey === key &&
      this.store.has(this.failSetKeyIfPresent.whileKeyPresent)
    ) {
      throw new Error(`QuotaExceededError: setItem(${key})`);
    }
    if (this.maxBytes !== null) {
      let nextTotal = key.length + value.length;
      for (const [k, v] of this.store.entries()) {
        if (k !== key) {
          nextTotal += k.length + v.length;
        }
      }
      if (nextTotal > this.maxBytes) {
        throw new Error(`QuotaExceededError: setItem(${key})`);
      }
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.ops.push(`remove:${key}`);
    this.store.delete(key);
  }
}

interface TestEnv {
  readonly storage: MemoryStorage;
  readonly restore: () => void;
}

let activeEnv: TestEnv | null = null;

function installBrowserEnv(search = ''): TestEnv {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLCanvasElement = (globalThis as Record<string, unknown>).HTMLCanvasElement;

  const storage = new MemoryStorage();
  const root = new FakeEl('div');
  root.id = 'app';

  const fakeDocument = {
    body: root,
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
    innerHeight: 720,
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

  const env: TestEnv = {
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

interface ExploreSceneReplayPriv {
  runState: RunState | null;
  metaProgress: unknown;
  baseCampOpen: boolean;
  saveWriteFailed: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
  cachedBaseCampStorageUsage: unknown;
  lastSyncedReplayRef: unknown;
  dispatch(input: Input, isRepeat?: boolean): void;
  launchHubRun(opts?: { ensureMeta?: boolean; seedOverride?: number }): void;
  flushSaveSilently(event?: 'pagehide' | 'beforeunload' | 'visibility_hidden' | 'dispose'): void;
  flushSaveManually(): void;
  getBaseCampStorageUsageReport?(): unknown;
}

function findWalkableDirections(state: RunState, count: number): Direction[] {
  const dirs: Direction[] = [];
  let cur = state;
  const order: readonly Direction[] = ['right', 'down', 'left', 'up'];
  for (let i = 0; i < count; i += 1) {
    let picked: Direction | null = null;
    for (const dir of order) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase === 'explore' && next.stats.stepsTaken > cur.stats.stepsTaken) {
        picked = dir;
        cur = next;
        break;
      }
    }
    if (picked === null) {
      break;
    }
    dirs.push(picked);
  }
  return dirs;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('Stage 5.3A — Deterministic Replay Recorder & NCR1 Wiring in ExploreScene', () => {
  it('records fresh explore inputs from frame 0, exports verifiable NCR1 code matching live stateHash, and fails closed on tampered codes with zero side effects', () => {
    const env = installBrowserEnv('?seed=20260808');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneReplayPriv;

    try {
      expect(scene.canExportCurrentRunReplay()).toBe(true);
      expect(scene.getCurrentRunReplayStatus()).toEqual({
        available: true,
        frameCount: 0,
        reason: null,
      });

      const dirs = findWalkableDirections(priv.runState!, 4);
      expect(dirs.length).toBeGreaterThanOrEqual(2);
      for (const dir of dirs) {
        priv.dispatch({ type: 'move', dir });
      }
      priv.dispatch({ type: 'wait' });

      const expectedFrames = dirs.length + 1;
      const expectedHash = stateHash(priv.runState!);
      expect(scene.getCurrentRunReplayStatus()).toEqual({
        available: true,
        frameCount: expectedFrames,
        reason: null,
      });

      const exported = scene.exportCurrentRunReplayCode();
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      expect(exported.code.startsWith('NCR1-')).toBe(true);
      expect(exported.frameCount).toBe(expectedFrames);
      expect(exported.finalStateHash).toBe(expectedHash);

      // Verify exported code is 100% deterministic with zero storage/state side effects
      env.storage.ops.length = 0;
      const runStateBeforeVerify = priv.runState;
      const verified = scene.verifyRunReplayCode(exported.code);
      expect(verified.ok).toBe(true);
      if (verified.ok) {
        expect(verified.verification.ok).toBe(true);
        expect(verified.verification.verifiedFrames).toBe(expectedFrames);
        expect(verified.verification.firstDivergenceFrame).toBeNull();
        expect(verified.verification.finalStateHash).toBe(expectedHash);
      }
      expect(priv.runState).toBe(runStateBeforeVerify);
      expect(env.storage.ops.length).toBe(0);

      // Out-of-phase inputs (e.g. battle `flee` while exploring) that advance tick remain 100% deterministically verifiable
      const framesBeforeOutOfPhase = scene.getCurrentRunReplayStatus().frameCount;
      priv.dispatch({ type: 'flee' });
      expect(scene.getCurrentRunReplayStatus().frameCount).toBe(framesBeforeOutOfPhase + 1);
      const afterOutOfPhaseExport = scene.exportCurrentRunReplayCode();
      expect(afterOutOfPhaseExport.ok).toBe(true);
      if (afterOutOfPhaseExport.ok) {
        expect(afterOutOfPhaseExport.finalStateHash).toBe(stateHash(priv.runState!));
        const afterOutOfPhaseVerify = scene.verifyRunReplayCode(afterOutOfPhaseExport.code);
        expect(afterOutOfPhaseVerify.ok).toBe(true);
        if (afterOutOfPhaseVerify.ok) {
          expect(afterOutOfPhaseVerify.verification.finalStateHash).toBe(stateHash(priv.runState!));
        }
      }

      // Tampering a payload character fails closed cleanly without throwing
      const midIdx = Math.floor(exported.code.length / 2);
      const flippedChar = exported.code[midIdx] === 'A' ? 'B' : 'A';
      const tampered =
        exported.code.slice(0, midIdx) + flippedChar + exported.code.slice(midIdx + 1);
      const tamperedRes = scene.verifyRunReplayCode(tampered);
      expect(tamperedRes.ok).toBe(false);
      expect(scene.verifyRunReplayCode('')).toMatchObject({ ok: false, stage: 'decode' });
    } finally {
      scene.dispose();
    }
  });

  it('re-initializes cleanly on Base Camp embark and restart with zero cross-run input leakage', () => {
    const env = installBrowserEnv('');
    const starterRun = createRun(77001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const baseMeta = {
      ...mergeMetaFromRun(null, starterRun, { authoritativeTotalSpecies: CONTENT_PACK.species.length }),
      runsAttempted: 1,
      runsCompleted: 1,
      bestFloor: 3,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 3,
        maxFloors: 5,
        battlesWon: 6,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(baseMeta, env.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as ExploreSceneReplayPriv;

    try {
      // Sitting in Base Camp staging state before embarking -> not recording a run yet
      expect(priv.baseCampOpen).toBe(true);
      expect(scene.canExportCurrentRunReplay()).toBe(false);

      // Embarking from Base Camp starts a clean frame-0 recorder bound to the embarked loadout & seed
      priv.launchHubRun({ ensureMeta: true });
      expect(priv.baseCampOpen).toBe(false);
      expect(scene.canExportCurrentRunReplay()).toBe(true);
      expect(scene.getCurrentRunReplayStatus().frameCount).toBe(0);

      const firstSeed = priv.runState!.seed;
      const dirs1 = findWalkableDirections(priv.runState!, 3);
      for (const dir of dirs1) {
        priv.dispatch({ type: 'move', dir });
      }
      const exp1 = scene.exportCurrentRunReplayCode();
      expect(exp1.ok).toBe(true);
      if (exp1.ok) {
        expect(exp1.log.seed).toBe(firstSeed);
        expect(exp1.frameCount).toBe(dirs1.length);
        const ver1 = scene.verifyRunReplayCode(exp1.code);
        expect(ver1.ok).toBe(true);
      }

      // Restarting resets the recorder to frame 0 of the new seed with zero leakage from run 1
      priv.dispatch({ type: 'restart', seed: 20260909 });
      expect(priv.runState!.seed).toBe(20260909);
      expect(scene.getCurrentRunReplayStatus()).toEqual({
        available: true,
        frameCount: 0,
        reason: null,
      });
      priv.dispatch({ type: 'wait' });
      const exp2 = scene.exportCurrentRunReplayCode();
      expect(exp2.ok).toBe(true);
      if (exp2.ok) {
        expect(exp2.log.seed).toBe(20260909);
        expect(exp2.frameCount).toBe(1);
        expect(exp2.finalStateHash).toBe(stateHash(priv.runState!));
        expect(scene.verifyRunReplayCode(exp2.code).ok).toBe(true);
      }
    } finally {
      scene.dispose();
    }
  });

  it('fails closed cleanly on mid-run resumed saves, slot switches to active runs, preview mode, out-of-band state replacement, and post-dispose', () => {
    // 1. Resumed mid-run boot -> unavailable with reason 'resumed_mid_run'
    {
      const env = installBrowserEnv('');
      let savedRun = createRun(88101, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const dirs = findWalkableDirections(savedRun, 1);
      if (dirs.length > 0) {
        savedRun = step(savedRun, { type: 'move', dir: dirs[0]! }, CONTENT_PACK);
      }
      expect(saveRunState(savedRun, env.storage).ok).toBe(true);

      // Also seed Slot 1 with an active run
      const slot1Storage = createSlotScopedStorage(env.storage, 1);
      expect(saveRunState(savedRun, slot1Storage).ok).toBe(true);

      const scene = new ExploreScene();
      scene.create();
      try {
        expect(scene.canExportCurrentRunReplay()).toBe(false);
        expect(scene.getCurrentRunReplayStatus()).toEqual({
          available: false,
          frameCount: 0,
          reason: 'resumed_mid_run',
        });
        expect(scene.exportCurrentRunReplayCode()).toEqual({
          ok: false,
          reason: 'resumed_mid_run',
        });

        // Switching to empty Slot 2 starts a fresh recordable run
        expect(scene.handleSwitchSaveSlot(2).ok).toBe(true);
        expect(scene.canExportCurrentRunReplay()).toBe(true);

        // Switching to Slot 1 (which has a resumed active run) marks replay unavailable cleanly
        expect(scene.handleSwitchSaveSlot(1).ok).toBe(true);
        expect(scene.canExportCurrentRunReplay()).toBe(false);
        expect(scene.getCurrentRunReplayStatus().reason).toBe('resumed_mid_run');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Preview mode -> reason 'preview_mode'
    {
      const env = installBrowserEnv('?preview=base_camp');
      const scene = new ExploreScene();
      scene.create();
      try {
        expect(scene.canExportCurrentRunReplay()).toBe(false);
        expect(scene.getCurrentRunReplayStatus().reason).toBe('preview_mode');
        expect(scene.exportCurrentRunReplayCode()).toEqual({
          ok: false,
          reason: 'preview_mode',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. Out-of-band runState replacement & post-dispose guard
    {
      const env = installBrowserEnv('?seed=20260812');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      expect(scene.canExportCurrentRunReplay()).toBe(true);

      // Simulate external/test out-of-band runState replacement
      priv.runState = { ...priv.runState!, tick: priv.runState!.tick + 1 };
      priv.dispatch({ type: 'wait' });
      expect(scene.canExportCurrentRunReplay()).toBe(false);
      expect(scene.getCurrentRunReplayStatus().reason).toBe('state_replaced');

      // Post-dispose always fails closed with 'disposed'
      scene.dispose();
      expect(scene.canExportCurrentRunReplay()).toBe(false);
      expect(scene.exportCurrentRunReplayCode()).toEqual({
        ok: false,
        reason: 'disposed',
      });
      env.restore();
      activeEnv = null;
    }
  });

  it('[Stage 6.2B] persists replay sidecar across browser refresh, hydrates in O(1) on resume, and preserves unbroken NCR1 verification across 3 slots', () => {
    const env = installBrowserEnv('');

    // Session 1: fresh boot, take 3 steps, flush on pagehide, dispose
    const scene1 = new ExploreScene();
    scene1.create();
    const priv1 = scene1 as unknown as ExploreSceneReplayPriv;
    const dirs1 = findWalkableDirections(priv1.runState!, 3);
    expect(dirs1.length).toBeGreaterThanOrEqual(2);
    for (const dir of dirs1) {
      priv1.dispatch({ type: 'move', dir });
    }
    priv1.flushSaveSilently('pagehide');
    expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);
    expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);
    const hashAfterSession1 = stateHash(priv1.runState!);
    scene1.dispose();

    // Session 2: boot new ExploreScene on SAME storage -> resumes mid-run WITH live ReplayRecorder!
    const scene2 = new ExploreScene();
    scene2.create();
    const priv2 = scene2 as unknown as ExploreSceneReplayPriv;
    try {
      expect(stateHash(priv2.runState!)).toBe(hashAfterSession1);
      expect(scene2.canExportCurrentRunReplay()).toBe(true);
      expect(scene2.getCurrentRunReplayStatus()).toEqual({
        available: true,
        frameCount: dirs1.length,
        reason: null,
      });

      // Continue playing 3 more steps after refresh
      const dirs2 = findWalkableDirections(priv2.runState!, 3);
      expect(dirs2.length).toBeGreaterThanOrEqual(2);
      for (const dir of dirs2) {
        priv2.dispatch({ type: 'move', dir });
      }
      const totalSteps = dirs1.length + dirs2.length;
      const exported = scene2.exportCurrentRunReplayCode();
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      expect(exported.frameCount).toBe(totalSteps);
      expect(exported.finalStateHash).toBe(stateHash(priv2.runState!));

      // Verify full Turn-0 -> Post-Refresh unbroken determinism!
      const verified = scene2.verifyRunReplayCode(exported.code);
      expect(verified.ok).toBe(true);
      if (verified.ok) {
        expect(verified.verification.verifiedFrames).toBe(totalSteps);
        expect(verified.verification.firstDivergenceFrame).toBeNull();
        expect(verified.verification.finalStateHash).toBe(stateHash(priv2.runState!));
      }

      // Copy Slot 0 -> Slot 1 and switch to Slot 1 -> Slot 1 immediately resumes with unbroken replay!
      expect(scene2.handleCopySaveSlot(0, 1).ok).toBe(true);
      expect(env.storage.store.has(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(true);
      expect(scene2.handleSwitchSaveSlot(1).ok).toBe(true);
      expect(scene2.canExportCurrentRunReplay()).toBe(true);
      expect(scene2.getCurrentRunReplayStatus().frameCount).toBe(totalSteps);

      // Advance Slot 1 by 1 step ('wait') -> Slot 1 exports totalSteps + 1, Slot 0 stays at totalSteps!
      priv2.dispatch({ type: 'wait' });
      const slot1Export = scene2.exportCurrentRunReplayCode();
      expect(slot1Export.ok).toBe(true);
      if (slot1Export.ok) {
        expect(slot1Export.frameCount).toBe(totalSteps + 1);
        const slot1Verify = scene2.verifyRunReplayCode(slot1Export.code);
        expect(slot1Verify.ok).toBe(true);
        if (slot1Verify.ok) {
          expect(slot1Verify.verification.verifiedFrames).toBe(totalSteps + 1);
        }
      }

      // Switch back to Slot 0 -> restores Slot 0's original totalSteps cleanly
      expect(scene2.handleSwitchSaveSlot(0).ok).toBe(true);
      expect(scene2.canExportCurrentRunReplay()).toBe(true);
      expect(scene2.getCurrentRunReplayStatus().frameCount).toBe(totalSteps);

      // O(1) dedupe memo: repeated flushSaveManually at the exact same (slot, recorder, state, frameCount)
      // performs 0 redundant REPLAY_STORAGE_KEY writes, while advancing 1 step syncs immediately!
      priv2.flushSaveManually();
      env.storage.ops.length = 0;
      priv2.flushSaveManually();
      expect(env.storage.ops.filter((op) => op === `set:${REPLAY_STORAGE_KEY}`)).toHaveLength(0);
      priv2.dispatch({ type: 'wait' });
      priv2.flushSaveManually();
      expect(env.storage.ops.filter((op) => op === `set:${REPLAY_STORAGE_KEY}`)).toHaveLength(1);
    } finally {
      scene2.dispose();
    }
  });

  it('[Stage 6.2B] handles corrupted/future replay sidecar, replay-only quota failure, terminal cleanup, and isolated ?seed= zero-write cleanly', () => {
    // 1. Corrupted replay sidecar -> resumes gameplay with resumed_mid_run & cleans up corrupted key
    {
      const env = installBrowserEnv('');
      const scene1 = new ExploreScene();
      scene1.create();
      const priv1 = scene1 as unknown as ExploreSceneReplayPriv;
      priv1.dispatch({ type: 'wait' });
      priv1.flushSaveSilently('pagehide');
      scene1.dispose();

      env.storage.store.set(REPLAY_STORAGE_KEY, 'NCR1-0000000000000000-corrupted');
      const scene2 = new ExploreScene();
      scene2.create();
      try {
        expect(scene2.canExportCurrentRunReplay()).toBe(false);
        expect(scene2.getCurrentRunReplayStatus().reason).toBe('resumed_mid_run');
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
      } finally {
        scene2.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Future NCR2 replay sidecar -> resumes gameplay with resumed_mid_run & PRESERVES NCR2 key!
    {
      const env = installBrowserEnv('');
      const scene1 = new ExploreScene();
      scene1.create();
      const priv1 = scene1 as unknown as ExploreSceneReplayPriv;
      priv1.dispatch({ type: 'wait' });
      priv1.flushSaveSilently('pagehide');
      scene1.dispose();

      const futureCode = 'NCR2-0123456789abcdef-e30';
      env.storage.store.set(REPLAY_STORAGE_KEY, futureCode);
      const scene2 = new ExploreScene();
      scene2.create();
      const priv2 = scene2 as unknown as ExploreSceneReplayPriv;
      try {
        expect(scene2.canExportCurrentRunReplay()).toBe(false);
        expect(scene2.getCurrentRunReplayStatus().reason).toBe('resumed_mid_run');
        expect(env.storage.store.get(REPLAY_STORAGE_KEY)).toBe(futureCode);
        // [Red-Team Bug #1] Stepping and saving while resumed_mid_run MUST NOT wipe future NCR2+ key!
        priv2.dispatch({ type: 'wait' });
        priv2.flushSaveManually();
        expect(env.storage.store.get(REPLAY_STORAGE_KEY)).toBe(futureCode);
      } finally {
        scene2.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. Quota failure specifically on REPLAY_STORAGE_KEY never fails run save & clears stale replay!
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        priv.dispatch({ type: 'wait' });
        priv.flushSaveSilently('pagehide');
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);

        env.storage.failOnSetKey = REPLAY_STORAGE_KEY;
        priv.dispatch({ type: 'wait' });
        priv.flushSaveManually();
        env.storage.failOnSetKey = null;

        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(true);
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 4. Terminal state clears REPLAY_STORAGE_KEY on disk while keeping in-memory export live!
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        priv.dispatch({ type: 'wait' });
        priv.flushSaveSilently('pagehide');
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);

        // Simulate terminal manual flush (run already terminated): clears disk sidecar, preserves in-memory recorder
        const currentRecorderState = priv.runState!;
        (priv as unknown as { runState: RunState }).runState = {
          ...currentRecorderState,
          phase: 'gameover',
        };
        priv.flushSaveManually();
        expect(env.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
        expect(scene.canExportCurrentRunReplay()).toBe(true);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 5. Isolated ?seed= boot writes ZERO nightcodex.* storage keys (including zero REPLAY_STORAGE_KEY)
    {
      const env = installBrowserEnv('?seed=20261211');
      env.storage.ops.length = 0;
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        priv.dispatch({ type: 'wait' });
        priv.flushSaveSilently('pagehide');
        priv.flushSaveManually();
        const nightcodexWrites = env.storage.ops.filter(
          (op) => (op.startsWith('set:') || op.startsWith('remove:')) && op.includes('nightcodex.'),
        );
        expect(nightcodexWrites).toEqual([]);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 6. [Red-Team Bug #2 & #3] Switching to a Base Camp slot clears lastSyncedReplayRef, and
    //    syncPersistedReplayForCurrentRun preserves valid persisted replay across soft equal-hash RunState clones!
    {
      const env = installBrowserEnv('');
      const slot1Storage = createSlotScopedStorage(env.storage, 1);
      const starterRun = createRun(99001, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const slot1BaseCampMeta = {
        ...mergeMetaFromRun(null, starterRun, { authoritativeTotalSpecies: CONTENT_PACK.species.length }),
        runsAttempted: 1,
        runsCompleted: 1,
        bestFloor: 2,
        lastRunSummary: {
          outcome: 'victory' as const,
          floorReached: 2,
          maxFloors: 5,
          battlesWon: 4,
          newlyPactedSpeciesIds: [],
          difficultyId: 'standard',
          deathCause: null,
        },
      };
      expect(saveMetaProgress(slot1BaseCampMeta, slot1Storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        priv.dispatch({ type: 'wait' });
        priv.flushSaveManually();
        expect(priv.lastSyncedReplayRef).not.toBeNull();
        const savedReplayBeforeClone = env.storage.store.get(REPLAY_STORAGE_KEY);
        expect(typeof savedReplayBeforeClone).toBe('string');

        // Bug #3: structurally identical deep clone (different object identity, same stateHash)
        // MUST NOT wipe valid REPLAY_STORAGE_KEY on flushSaveManually AND MUST NOT kill recorder on next dispatch!
        priv.runState = JSON.parse(JSON.stringify(priv.runState!)) as RunState;
        priv.flushSaveManually();
        expect(env.storage.store.get(REPLAY_STORAGE_KEY)).toBe(savedReplayBeforeClone);
        priv.dispatch({ type: 'wait' });
        expect(scene.canExportCurrentRunReplay()).toBe(true);
        const afterCloneStepExport = scene.exportCurrentRunReplayCode();
        expect(afterCloneStepExport.ok).toBe(true);
        if (afterCloneStepExport.ok) {
          expect(scene.verifyRunReplayCode(afterCloneStepExport.code).ok).toBe(true);
        }

        // Truly diverged state (different stateHash) DOES clear stale NCR1 replay on flush!
        priv.runState = { ...priv.runState!, tick: priv.runState!.tick + 5 };
        priv.flushSaveManually();
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);

        // Re-embark fresh run on Slot 0 so lastSyncedReplayRef is populated again, then switch to Slot 1 (Base Camp)
        priv.launchHubRun({ ensureMeta: true });
        priv.flushSaveManually();
        expect(priv.lastSyncedReplayRef).not.toBeNull();

        // Bug #2: switching to Slot 1 (boots into Base Camp) MUST clear stale Slot 0 lastSyncedReplayRef!
        expect(scene.handleSwitchSaveSlot(1).ok).toBe(true);
        expect(priv.baseCampOpen).toBe(true);
        expect(priv.lastSyncedReplayRef).toBeNull();
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 16.1] invalidates replay/usage cache and surfaces honest tight-quota manual-save notices when saveRunState or saveMetaProgress reclaims replay', () => {
    // (a) Tight-quota saveRunState via flushSaveManually() on Slot 2 (slotId=1):
    //     reclaims nightcodex.slot1.replay.v1, skips immediate wasteful replay re-write,
    //     clears lastSyncedReplayRef, and preserves Slot 2 prefix in saveNotice.
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        expect(scene.handleSwitchSaveSlot(1).ok).toBe(true);
        priv.dispatch({ type: 'wait' });
        priv.flushSaveManually();
        expect(priv.lastSyncedReplayRef).not.toBeNull();

        const slot1ReplayKey = resolveSlotStorageKey(1, REPLAY_STORAGE_KEY);
        const hugeSlot1Replay = `NCR1-0123456789abcdef-${'Q'.repeat(16_000)}`;
        env.storage.store.set(slot1ReplayKey, hugeSlot1Replay);

        priv.dispatch({ type: 'wait' });
        env.storage.maxBytes = env.storage.totalChars() - 100;
        env.storage.ops.length = 0;

        priv.flushSaveManually();

        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.store.has(slot1ReplayKey)).toBe(false);
        expect(env.storage.ops.filter((op) => op === `set:${slot1ReplayKey}`)).toHaveLength(0);
        expect(priv.lastSyncedReplayRef).toBeNull();
        expect(priv.saveNotice?.text).toContain('档位 2 ·');
        expect(priv.saveNotice?.text).toContain('已释放回放缓存');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // (b) Tight-quota saveMetaProgress during flushSaveManually() (after saveRunState + replay sync already ran!):
    //     reclaims nightcodex.replay.v1, resets lastSyncedReplayRef to null, displays 已释放回放缓存,
    //     AND when quota is freed and flushSaveManually() runs again on the SAME frame (no movement!),
    //     nightcodex.replay.v1 IS re-persisted cleanly without the reclaimed suffix.
    {
      const env = installBrowserEnv('');
      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        // Two manual saves so both run.bak and meta.bak already exist on disk
        priv.dispatch({ type: 'wait' });
        priv.flushSaveManually();
        priv.dispatch({ type: 'wait' });
        priv.flushSaveManually();
        expect(priv.lastSyncedReplayRef).not.toBeNull();
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);

        // Step forward so saveRunState + replay sync both run first, then saveMetaProgress hits
        // tight quota while nightcodex.replay.v1 is still present and reclaims it.
        priv.dispatch({ type: 'wait' });
        env.storage.failSetKeyIfPresent = {
          targetKey: 'nightcodex.meta.v1',
          whileKeyPresent: REPLAY_STORAGE_KEY,
        };

        priv.flushSaveManually();

        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
        expect(priv.lastSyncedReplayRef).toBeNull();
        expect(priv.saveNotice?.text).toContain('已释放回放缓存');

        // Free quota and call flushSaveManually() again on the SAME frame (zero movement!)
        env.storage.failSetKeyIfPresent = null;
        priv.flushSaveManually();

        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);
        expect(priv.lastSyncedReplayRef).not.toBeNull();
        expect(priv.saveNotice?.text).not.toContain('已释放回放缓存');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // (c) Base Camp manual save under tight quota surfaces 已释放回放缓存 notice and invalidates caches
    {
      const env = installBrowserEnv('');
      const starterRun = createRun(16102, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const baseCampMeta = {
        ...mergeMetaFromRun(null, starterRun, { authoritativeTotalSpecies: CONTENT_PACK.species.length }),
        runsAttempted: 1,
        runsCompleted: 1,
        bestFloor: 2,
        lastRunSummary: {
          outcome: 'victory' as const,
          floorReached: 2,
          maxFloors: 5,
          battlesWon: 4,
          newlyPactedSpeciesIds: [],
          difficultyId: 'standard',
          deathCause: null,
        },
      };
      expect(saveMetaProgress(baseCampMeta, env.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

      const scene = new ExploreScene();
      scene.create();
      const priv = scene as unknown as ExploreSceneReplayPriv;
      try {
        expect(priv.baseCampOpen).toBe(true);
        // Seed a large stale replay sidecar and populate usage cache
        env.storage.store.set(REPLAY_STORAGE_KEY, `NCR1-0123456789abcdef-${'B'.repeat(12_000)}`);
        priv.cachedBaseCampStorageUsage = { cached: true };
        priv.lastSyncedReplayRef = { fake: true };
        priv.metaProgress = {
          ...(priv.metaProgress as Record<string, unknown>),
          bestFloor: 4,
        };
        env.storage.maxBytes = env.storage.totalChars() - 100;

        priv.flushSaveManually();

        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
        expect(priv.lastSyncedReplayRef).toBeNull();
        expect(priv.cachedBaseCampStorageUsage).not.toEqual({ cached: true });
        if (priv.cachedBaseCampStorageUsage !== null) {
          expect(
            (priv.cachedBaseCampStorageUsage as { slots: Array<{ replayChars: number }> }).slots[0]
              ?.replayChars,
          ).toBe(0);
        }
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain('✓ 进度已保存');
        expect(priv.saveNotice?.text).toContain('已释放回放缓存');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('contains zero originality redline terms in tests/save-replay-scene-wiring.test.ts', () => {
    const forbidden = [
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0xe9, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65),
      String.fromCharCode(0x70, 0x6f, 0x63, 0x6b, 0x65, 0x74, 0x20, 0x6d, 0x6f, 0x6e, 0x73, 0x74, 0x65, 0x72),
      String.fromCharCode(0x7cbe, 0x7075),
      String.fromCharCode(0x91ce, 0x517d),
      String.fromCharCode(0x6536, 0x670d),
      String.fromCharCode(0x9a6f, 0x517d),
      String.fromCharCode(0x6355, 0x517d),
      String.fromCharCode(0x6355, 0x83b7),
      String.fromCharCode(0x6355, 0x6349),
      String.fromCharCode(0x6293, 0x6355),
      String.fromCharCode(0x56fe, 0x9274),
      String.fromCharCode(0x9053, 0x9986),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5bb6),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5e08),
      String.fromCharCode(0x5b9d, 0x53ef, 0x68a6),
      String.fromCharCode(0x53e3, 0x888b, 0x5996, 0x602a),
    ];
    const content = readFileSync(
      resolve(process.cwd(), 'tests/save-replay-scene-wiring.test.ts'),
      'utf8',
    ).toLowerCase();
    for (const term of forbidden) {
      expect(content).not.toContain(term);
    }
  });
});
