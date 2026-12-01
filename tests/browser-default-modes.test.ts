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
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
} from '../src/save/browserModes';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, stateHash } from '../src/sim/index';
import type { RunState } from '../src/sim/types';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly classList = {
    add: (..._tokens: string[]) => {},
    remove: (..._tokens: string[]) => {},
    toggle: (_token: string, _force?: boolean) => false,
    contains: (_token: string) => false,
  };
  innerHTML = '';
  textContent = '';
  className = '';
  width = 1280;
  height = 720;
  disabled = false;
  tabIndex = 0;
  dataset: Record<string, string> = {};
  parentElement: FakeElement | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const prev of this.children) {
      prev.parentElement = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      if (node && typeof node === 'object') {
        this.appendChild(node);
      }
    }
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }

  remove(): void {
    this.parentElement?.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(_type: string, _fn: unknown): void {}
  removeEventListener(_type: string, _fn: unknown): void {}
  querySelector(_sel: string): FakeElement | null {
    return null;
  }
  querySelectorAll(_sel: string): FakeElement[] {
    return [];
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  }
  getContext(_kind: string): Record<string, unknown> {
    const grad = { addColorStop: () => {} };
    return new Proxy(
      {
        canvas: this,
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {},
        rotate: () => {},
        clearRect: () => {},
        fillRect: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        quadraticCurveTo: () => {},
        bezierCurveTo: () => {},
        arc: () => {},
        ellipse: () => {},
        rect: () => {},
        clip: () => {},
        fill: () => {},
        stroke: () => {},
        fillText: () => {},
        strokeText: () => {},
        setLineDash: () => {},
        drawImage: () => {},
        measureText: (t: string) => ({ width: t.length * 8 }),
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
      },
      {
        get(target, prop) {
          if (prop in target) {
            return target[prop as keyof typeof target];
          }
          return () => {};
        },
      },
    );
  }
  focus(): void {}
}

interface InstalledBrowserEnv {
  readonly host: FakeElement;
  readonly storage: StorageLike;
  restore(): void;
}

let activeEnv: InstalledBrowserEnv | null = null;

function installBrowserEnv(search: string, storage: StorageLike = createMemoryStorage()): InstalledBrowserEnv {
  const prevWindow = (globalThis as Record<string, unknown>)['window'];
  const prevDocument = (globalThis as Record<string, unknown>)['document'];
  const prevLocalStorage = (globalThis as Record<string, unknown>)['localStorage'];
  const prevRaf = (globalThis as Record<string, unknown>)['requestAnimationFrame'];
  const prevCaf = (globalThis as Record<string, unknown>)['cancelAnimationFrame'];
  const prevHTMLElement = (globalThis as Record<string, unknown>)['HTMLElement'];

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);

  const fakeDoc = {
    body,
    documentElement: new FakeElement('html'),
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => host,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    location: { search, href: `http://127.0.0.1:16780/${search}` },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  (globalThis as Record<string, unknown>)['window'] = fakeWin;
  (globalThis as Record<string, unknown>)['document'] = fakeDoc;
  (globalThis as Record<string, unknown>)['localStorage'] = storage;
  (globalThis as Record<string, unknown>)['requestAnimationFrame'] = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>)['cancelAnimationFrame'] = fakeWin.cancelAnimationFrame;
  (globalThis as Record<string, unknown>)['HTMLElement'] = FakeElement;

  return {
    host,
    storage,
    restore() {
      (globalThis as Record<string, unknown>)['window'] = prevWindow;
      (globalThis as Record<string, unknown>)['document'] = prevDocument;
      (globalThis as Record<string, unknown>)['localStorage'] = prevLocalStorage;
      (globalThis as Record<string, unknown>)['requestAnimationFrame'] = prevRaf;
      (globalThis as Record<string, unknown>)['cancelAnimationFrame'] = prevCaf;
      (globalThis as Record<string, unknown>)['HTMLElement'] = prevHTMLElement;
    },
  };
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('Browser default 7-mode launch + ?legacy=1 escape hatch', () => {
  it('keeps pure sim createRun() default OFF (zero drift on sim layer)', () => {
    const simRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect('shrineChoiceMode' in simRun).toBe(false);
    expect('sanctuaryMode' in simRun).toBe(false);
    expect('vaultMode' in simRun).toBe(false);
    expect('trapMode' in simRun).toBe(false);
    expect('floorThemeMode' in simRun).toBe(false);
    expect('dedupeFloorEncounters' in simRun).toBe(false);
    expect('battleRewardMode' in simRun).toBe(false);
  });

  it('resolves all 7 mature modes ON by default, turns all 7 OFF on ?legacy=1, and honors per-flag overrides & hash stripping', () => {
    const defaultFlags = resolveBrowserRunModeFlags('');
    expect(defaultFlags.legacy).toBe(false);
    expect(defaultFlags.battleRewardMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(defaultFlags)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
    });

    // Hash fragments & invalid boolean tokens never accidentally trigger legacy or opt-outs
    const hashIgnored = resolveBrowserRunModeFlags('?seed=42&legacy=yes#legacy=1&trap=0&battleReward=0');
    expect(hashIgnored.legacy).toBe(false);
    expect(hashIgnored.trapMode).toBe(true);
    expect(hashIgnored.battleRewardMode).toBe(true);

    // ?legacy=1 / ?LEGACY=true disables all 7 mature modes cleanly (zero false keys emitted)
    const legacyFlags = resolveBrowserRunModeFlags('?LEGACY=1&seed=42');
    expect(legacyFlags.legacy).toBe(true);
    expect(legacyFlags.battleRewardMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(legacyFlags)).toEqual({});

    // Individual opt-out on default URL (?trap=0&vault=false&dedupe=0&battleReward=0)
    const partialOut = resolveBrowserRunModeFlags('?trap=0&vault=false&dedupe=0&battleReward=0');
    expect(partialOut.battleRewardMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(partialOut)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      floorThemeMode: true,
    });

    // Explicit ?battleReward=false / ?battleRewardMode=0 aliases also disable battleRewardMode
    const battleRewardFalse = resolveBrowserRunModeFlags('?battleReward=false');
    expect(battleRewardFalse.battleRewardMode).toBe(false);
    expect('battleRewardMode' in buildBrowserRunModeLoadoutPatch(battleRewardFalse)).toBe(false);
    const battleRewardModeZero = resolveBrowserRunModeFlags('?battleRewardMode=0');
    expect(battleRewardModeZero.battleRewardMode).toBe(false);
    expect('battleRewardMode' in buildBrowserRunModeLoadoutPatch(battleRewardModeZero)).toBe(false);

    // Individual opt-in on top of ?legacy=1 (?legacy=1&vault=1&floorTheme=true&battleReward=1)
    const legacyOptIn = resolveBrowserRunModeFlags('?legacy=1&vault=1&floorTheme=true&battleReward=1');
    expect(legacyOptIn.legacy).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(legacyOptIn)).toEqual({
      vaultMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
    });

    const legacyBattleRewardOnly = resolveBrowserRunModeFlags('?legacy=1&battleReward=1');
    expect(legacyBattleRewardOnly.legacy).toBe(true);
    expect(legacyBattleRewardOnly.battleRewardMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(legacyBattleRewardOnly)).toEqual({
      battleRewardMode: true,
    });

    // Restart preserves prevState active flags unless explicitly opted out via =0/=false
    const restartFromLegacyResumed = buildBrowserRunModeLoadoutPatch(legacyFlags, {
      trapMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
    });
    expect(restartFromLegacyResumed).toEqual({
      trapMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
    });

    const restartWithExplicitDisable = buildBrowserRunModeLoadoutPatch(partialOut, {
      trapMode: true,
      vaultMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
    });
    expect(restartWithExplicitDisable).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      floorThemeMode: true,
    });

    // Prototype keys in query strings must never pollute explicitOverrides
    const protoQuery = resolveBrowserRunModeFlags('?constructor=1&__proto__=0&toString=1&valueOf=0');
    expect(protoQuery.legacy).toBe(false);
    expect(Object.keys(protoQuery.explicitOverrides)).toEqual([]);

    // Defensive null/undefined flags fallback for partial/prototype-stubbed scene harnesses
    expect(buildBrowserRunModeLoadoutPatch(undefined)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
    });

    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.legacy).toBe(true);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.battleRewardMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toEqual({});
  });

  it('boots ExploreScene on default URL with all 7 mature modes active (including battleRewardMode) and persists cleanly to storage', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    scene.create();
    try {
      const state = scene.runState!;
      expect(state).not.toBeNull();
      expect(state.shrineChoiceMode).toBe(true);
      expect(state.sanctuaryMode).toBe(true);
      expect(state.vaultMode).toBe(true);
      expect(state.trapMode).toBe(true);
      expect(state.floorThemeMode).toBe(true);
      expect(state.dedupeFloorEncounters).toBe(true);
      expect(state.battleRewardMode).toBe(true);
      // Real floor features generated
      expect(Array.isArray(state.dungeon.vaults)).toBe(true);
      expect(Array.isArray(state.dungeon.traps)).toBe(true);
      expect(state.floorTheme).toBeDefined();

      // Save & reload round-trip passes strict anti-tamper storage validation
      const saveRes = saveRunState(state, storage);
      expect(saveRes.ok).toBe(true);
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state)).toBe(stateHash(state));
      }

      // Base-camp / hub launch keeps all 7 modes ON
      scene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect(scene.runState?.shrineChoiceMode).toBe(true);
      expect(scene.runState?.sanctuaryMode).toBe(true);
      expect(scene.runState?.vaultMode).toBe(true);
      expect(scene.runState?.trapMode).toBe(true);
      expect(scene.runState?.floorThemeMode).toBe(true);
      expect(scene.runState?.dedupeFloorEncounters).toBe(true);
      expect(scene.runState?.battleRewardMode).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('boots ExploreScene on default URL with existing MetaProgress (hub loadout path) with all 7 modes active', () => {
    const storage = createMemoryStorage();
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    saveMetaProgress(meta, storage, undefined, { content: CONTENT_PACK });

    activeEnv = installBrowserEnv('', storage);
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    scene.create();
    try {
      const state = scene.runState!;
      expect(state.shrineChoiceMode).toBe(true);
      expect(state.sanctuaryMode).toBe(true);
      expect(state.vaultMode).toBe(true);
      expect(state.trapMode).toBe(true);
      expect(state.floorThemeMode).toBe(true);
      expect(state.dedupeFloorEncounters).toBe(true);
      expect(state.battleRewardMode).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('reverts ExploreScene to pure original run on ?legacy=1 (exact stateHash match with bare createRun)', () => {
    activeEnv = installBrowserEnv('?legacy=1&new=1&seed=42');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    scene.create();
    try {
      const state = scene.runState!;
      expect('shrineChoiceMode' in state).toBe(false);
      expect('sanctuaryMode' in state).toBe(false);
      expect('vaultMode' in state).toBe(false);
      expect('trapMode' in state).toBe(false);
      expect('floorThemeMode' in state).toBe(false);
      expect('dedupeFloorEncounters' in state).toBe(false);
      expect('battleRewardMode' in state).toBe(false);

      const pureBaseline = createRun(42, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: state.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
      });
      expect(stateHash(state)).toBe(stateHash(pureBaseline));
    } finally {
      scene.dispose();
    }
  });

  it('honors ?battleReward=0 opt-out even across restarts from prevState.battleRewardMode=true, and ?legacy=1&battleReward=1 opt-in', () => {
    // 1. Explicit ?battleReward=0 turns battleRewardMode OFF on boot AND on restart from a saved run that had it ON
    activeEnv = installBrowserEnv('?new=1&seed=42&battleReward=0');
    const optOutScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    optOutScene.create();
    try {
      const state = optOutScene.runState!;
      expect('battleRewardMode' in state).toBe(false);
      expect(state.shrineChoiceMode).toBe(true);
      expect(state.sanctuaryMode).toBe(true);
      expect(state.vaultMode).toBe(true);
      expect(state.trapMode).toBe(true);
      expect(state.floorThemeMode).toBe(true);
      expect(state.dedupeFloorEncounters).toBe(true);

      // Simulate resuming a run that had battleRewardMode: true, then restarting under ?battleReward=0
      optOutScene.runState = { ...state, battleRewardMode: true };
      optOutScene.launchHubRun({ ensureMeta: false, seedOverride: 43 });
      expect('battleRewardMode' in optOutScene.runState!).toBe(false);
      expect(optOutScene.runState!.trapMode).toBe(true);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2. ?legacy=1&battleReward=1 enables ONLY battleRewardMode and preserves it across restart
    activeEnv = installBrowserEnv('?legacy=1&new=1&seed=42&battleReward=1');
    const optInScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    optInScene.create();
    try {
      const state = optInScene.runState!;
      expect(state.battleRewardMode).toBe(true);
      expect('shrineChoiceMode' in state).toBe(false);
      expect('sanctuaryMode' in state).toBe(false);
      expect('vaultMode' in state).toBe(false);
      expect('trapMode' in state).toBe(false);
      expect('floorThemeMode' in state).toBe(false);
      expect('dedupeFloorEncounters' in state).toBe(false);

      optInScene.launchHubRun({ ensureMeta: false, seedOverride: 44 });
      expect(optInScene.runState!.battleRewardMode).toBe(true);
      expect('trapMode' in optInScene.runState!).toBe(false);
    } finally {
      optInScene.dispose();
    }
  });
});
