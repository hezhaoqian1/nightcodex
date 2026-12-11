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
import { createSlotScopedStorage } from '../src/save/slots';
import {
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

  public getItem(key: string): string | null {
    this.ops.push(`get:${key}`);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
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
  baseCampOpen: boolean;
  dispatch(input: Input, isRepeat?: boolean): void;
  launchHubRun(opts?: { ensureMeta?: boolean; seedOverride?: number }): void;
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
