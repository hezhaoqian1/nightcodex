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
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
} from '../src/save/browserModes';
import { parseCliArgs, resolveModeSummary } from '../tools/playtest/run';
import { serializeBrowserRunModeQuery } from '../tools/playtest/strategy';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  collectActiveRelicSynergies,
  mountEliteTrialAndSynergyOverlay,
} from '../src/scenes/eliteTrialAndSynergyOverlay';
import { evaluateRelicSynergies } from '../src/sim/battle/relicSynergy';
import { createRun, stateHash } from '../src/sim/index';
import type { EliteTrialChoice, RunState } from '../src/sim/types';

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
  hidden = false;
  width = 1280;
  height = 720;
  disabled = false;
  tabIndex = 0;
  dataset: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  get parentNode(): FakeElement | null {
    return this.parentElement;
  }
  focusedCount = 0;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  focus(): void {
    this.focusedCount += 1;
    const doc = (globalThis as Record<string, unknown>)['document'] as
      | { activeElement?: unknown }
      | undefined;
    if (doc) {
      doc.activeElement = this;
    }
  }

  closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (sel === '[hidden]' && (cur.hidden === true || cur.attributes.has('hidden'))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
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

  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  addEventListener(_type: string, _fn: unknown): void {}
  removeEventListener(_type: string, _fn: unknown): void {}
  querySelector(_sel: string): FakeElement | null {
    return null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (sel === '[role="dialog"]' && child.getAttribute('role') === 'dialog') {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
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

describe('Browser default 11-mode launch + ?legacy=1 escape hatch', () => {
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
    expect('relicSynergyMode' in simRun).toBe(false);
    expect('eliteTrialMode' in simRun).toBe(false);
    expect('altarMode' in simRun).toBe(false);
    expect('secretRoomMode' in simRun).toBe(false);
  });

  it('resolves all 11 mature modes ON by default, turns all 11 OFF on ?legacy=1, and honors per-flag overrides & hash stripping', () => {
    const defaultFlags = resolveBrowserRunModeFlags('');
    expect(defaultFlags.legacy).toBe(false);
    expect(defaultFlags.battleRewardMode).toBe(true);
    expect(defaultFlags.relicSynergyMode).toBe(true);
    expect(defaultFlags.eliteTrialMode).toBe(true);
    expect(defaultFlags.altarMode).toBe(true);
    expect(defaultFlags.secretRoomMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(defaultFlags)).toEqual({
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

    // Hash fragments & invalid boolean tokens never accidentally trigger legacy or opt-outs
    const hashIgnored = resolveBrowserRunModeFlags(
      '?seed=42&legacy=yes#legacy=1&trap=0&battleReward=0&relicSynergy=0&eliteTrial=0&altar=0&secretRoom=0',
    );
    expect(hashIgnored.legacy).toBe(false);
    expect(hashIgnored.trapMode).toBe(true);
    expect(hashIgnored.battleRewardMode).toBe(true);
    expect(hashIgnored.relicSynergyMode).toBe(true);
    expect(hashIgnored.eliteTrialMode).toBe(true);
    expect(hashIgnored.altarMode).toBe(true);
    expect(hashIgnored.secretRoomMode).toBe(true);

    // ?legacy=1 / ?LEGACY=true disables all 11 mature modes cleanly (zero false keys emitted)
    const legacyFlags = resolveBrowserRunModeFlags('?LEGACY=1&seed=42');
    expect(legacyFlags.legacy).toBe(true);
    expect(legacyFlags.battleRewardMode).toBe(false);
    expect(legacyFlags.relicSynergyMode).toBe(false);
    expect(legacyFlags.eliteTrialMode).toBe(false);
    expect(legacyFlags.altarMode).toBe(false);
    expect(legacyFlags.secretRoomMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(legacyFlags)).toEqual({});

    // Individual opt-out on default URL (?trap=0&vault=false&dedupe=0&battleReward=0&relicSynergy=0&eliteTrial=0&altar=0&secretRoom=0)
    const partialOut = resolveBrowserRunModeFlags(
      '?trap=0&vault=false&dedupe=0&battleReward=0&relicSynergy=0&eliteTrial=0&altar=0&secretRoom=0',
    );
    expect(partialOut.battleRewardMode).toBe(false);
    expect(partialOut.relicSynergyMode).toBe(false);
    expect(partialOut.eliteTrialMode).toBe(false);
    expect(partialOut.altarMode).toBe(false);
    expect(partialOut.secretRoomMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(partialOut)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      floorThemeMode: true,
    });

    // Explicit ?battleReward=false / ?relicSynergy=false / ?eliteTrial=0 / ?altar=0 / ?secretRoom=0 aliases disable individually
    const battleRewardFalse = resolveBrowserRunModeFlags('?battleReward=false');
    expect(battleRewardFalse.battleRewardMode).toBe(false);
    expect('battleRewardMode' in buildBrowserRunModeLoadoutPatch(battleRewardFalse)).toBe(false);
    const battleRewardModeZero = resolveBrowserRunModeFlags('?battleRewardMode=0');
    expect(battleRewardModeZero.battleRewardMode).toBe(false);
    expect('battleRewardMode' in buildBrowserRunModeLoadoutPatch(battleRewardModeZero)).toBe(false);
    const synergyOff = resolveBrowserRunModeFlags('?synergy=0&trial=false');
    expect(synergyOff.relicSynergyMode).toBe(false);
    expect(synergyOff.eliteTrialMode).toBe(false);
    expect('relicSynergyMode' in buildBrowserRunModeLoadoutPatch(synergyOff)).toBe(false);
    expect('eliteTrialMode' in buildBrowserRunModeLoadoutPatch(synergyOff)).toBe(false);

    for (const q of ['?altar=0', '?altar=false', '?altarMode=0', '?ALTARMODE=false']) {
      const altarOff = resolveBrowserRunModeFlags(q);
      expect(altarOff.altarMode).toBe(false);
      expect(altarOff.secretRoomMode).toBe(true);
      expect('altarMode' in buildBrowserRunModeLoadoutPatch(altarOff)).toBe(false);
    }
    for (const q of [
      '?secretRoom=0',
      '?secretroom=false',
      '?secretRoomMode=0',
      '?secret=0',
      '?SECRET=false',
    ]) {
      const secretOff = resolveBrowserRunModeFlags(q);
      expect(secretOff.secretRoomMode).toBe(false);
      expect(secretOff.altarMode).toBe(true);
      expect('secretRoomMode' in buildBrowserRunModeLoadoutPatch(secretOff)).toBe(false);
    }

    // Individual opt-in on top of ?legacy=1
    const legacyOptIn = resolveBrowserRunModeFlags(
      '?legacy=1&vault=1&floorTheme=true&battleReward=1&relicSynergy=1&eliteTrial=true&altar=1&secretRoom=true',
    );
    expect(legacyOptIn.legacy).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(legacyOptIn)).toEqual({
      vaultMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    const legacyAltarAndSecretOnly = resolveBrowserRunModeFlags('?legacy=1&altar=1&secretRoom=1');
    expect(legacyAltarAndSecretOnly.legacy).toBe(true);
    expect(legacyAltarAndSecretOnly.altarMode).toBe(true);
    expect(legacyAltarAndSecretOnly.secretRoomMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(legacyAltarAndSecretOnly)).toEqual({
      altarMode: true,
      secretRoomMode: true,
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
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });
    expect(restartFromLegacyResumed).toEqual({
      trapMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    const restartWithExplicitDisable = buildBrowserRunModeLoadoutPatch(partialOut, {
      trapMode: true,
      vaultMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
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
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.legacy).toBe(true);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.battleRewardMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.relicSynergyMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.eliteTrialMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.altarMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.secretRoomMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toEqual({});
  });

  it('boots ExploreScene on default URL with all 11 mature modes active (including altarMode & secretRoomMode) and persists cleanly to storage', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
      handleEliteTrialChoice(choice: 'accept' | 'leave'): void;
      refreshViewModel(): void;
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
      expect(state.relicSynergyMode).toBe(true);
      expect(state.eliteTrialMode).toBe(true);
      expect(state.altarMode).toBe(true);
      expect(state.secretRoomMode).toBe(true);
      // Real floor features generated including Elite Trial Chamber & Blood-Pact Altar
      expect(Array.isArray(state.dungeon.vaults)).toBe(true);
      expect(Array.isArray(state.dungeon.traps)).toBe(true);
      expect(Array.isArray(state.dungeon.eliteTrials)).toBe(true);
      expect(state.dungeon.eliteTrials!.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(state.dungeon.altars)).toBe(true);
      expect(state.floorTheme).toBeDefined();

      // Save & reload round-trip passes strict anti-tamper storage validation
      const saveRes = saveRunState(state, storage);
      expect(saveRes.ok).toBe(true);
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state)).toBe(stateHash(state));
      }

      // Base-camp / hub launch keeps all 11 modes ON
      scene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect(scene.runState?.shrineChoiceMode).toBe(true);
      expect(scene.runState?.sanctuaryMode).toBe(true);
      expect(scene.runState?.vaultMode).toBe(true);
      expect(scene.runState?.trapMode).toBe(true);
      expect(scene.runState?.floorThemeMode).toBe(true);
      expect(scene.runState?.dedupeFloorEncounters).toBe(true);
      expect(scene.runState?.battleRewardMode).toBe(true);
      expect(scene.runState?.relicSynergyMode).toBe(true);
      expect(scene.runState?.eliteTrialMode).toBe(true);
      expect(scene.runState?.altarMode).toBe(true);
      expect(scene.runState?.secretRoomMode).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('boots ExploreScene on default URL with existing MetaProgress (hub loadout path) with all 11 modes active', () => {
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
      expect(state.relicSynergyMode).toBe(true);
      expect(state.eliteTrialMode).toBe(true);
      expect(state.altarMode).toBe(true);
      expect(state.secretRoomMode).toBe(true);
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
      expect('relicSynergyMode' in state).toBe(false);
      expect('eliteTrialMode' in state).toBe(false);
      expect('altarMode' in state).toBe(false);
      expect('secretRoomMode' in state).toBe(false);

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

  it('honors ?battleReward=0 / ?relicSynergy=0 / ?eliteTrial=0 / ?altar=0 / ?secretRoom=0 opt-outs across restarts and ?legacy=1 selective opt-ins', () => {
    // 1. Explicit opt-outs turn each OFF on boot AND across restart from a saved run that had them ON
    activeEnv = installBrowserEnv(
      '?new=1&seed=42&battleReward=0&relicSynergy=0&eliteTrial=0&altar=0&secretRoom=0',
    );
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
      expect('relicSynergyMode' in state).toBe(false);
      expect('eliteTrialMode' in state).toBe(false);
      expect('altarMode' in state).toBe(false);
      expect('secretRoomMode' in state).toBe(false);
      expect(state.shrineChoiceMode).toBe(true);
      expect(state.sanctuaryMode).toBe(true);
      expect(state.vaultMode).toBe(true);
      expect(state.trapMode).toBe(true);
      expect(state.floorThemeMode).toBe(true);
      expect(state.dedupeFloorEncounters).toBe(true);

      optOutScene.runState = {
        ...state,
        battleRewardMode: true,
        relicSynergyMode: true,
        eliteTrialMode: true,
        altarMode: true,
        secretRoomMode: true,
      };
      optOutScene.launchHubRun({ ensureMeta: false, seedOverride: 43 });
      expect('battleRewardMode' in optOutScene.runState!).toBe(false);
      expect('relicSynergyMode' in optOutScene.runState!).toBe(false);
      expect('eliteTrialMode' in optOutScene.runState!).toBe(false);
      expect('altarMode' in optOutScene.runState!).toBe(false);
      expect('secretRoomMode' in optOutScene.runState!).toBe(false);
      expect(optOutScene.runState!.trapMode).toBe(true);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2. ?legacy=1&altar=1&secretRoom=1 enables ONLY altarMode & secretRoomMode and preserves across restart
    activeEnv = installBrowserEnv('?legacy=1&new=1&seed=42&altar=1&secretRoom=1');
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
      expect(state.altarMode).toBe(true);
      expect(state.secretRoomMode).toBe(true);
      expect('relicSynergyMode' in state).toBe(false);
      expect('eliteTrialMode' in state).toBe(false);
      expect('battleRewardMode' in state).toBe(false);
      expect('shrineChoiceMode' in state).toBe(false);
      expect('sanctuaryMode' in state).toBe(false);
      expect('vaultMode' in state).toBe(false);
      expect('trapMode' in state).toBe(false);
      expect('floorThemeMode' in state).toBe(false);
      expect('dedupeFloorEncounters' in state).toBe(false);

      optInScene.launchHubRun({ ensureMeta: false, seedOverride: 44 });
      expect(optInScene.runState!.altarMode).toBe(true);
      expect(optInScene.runState!.secretRoomMode).toBe(true);
      expect('trapMode' in optInScene.runState!).toBe(false);
    } finally {
      optInScene.dispose();
    }
  });

  it('collectActiveRelicSynergies matches sim evaluateRelicSynergies across all 96 CONTENT_PACK relics, duplicates, and inactive relics', () => {
    const sampleSlices = [
      [],
      [CONTENT_PACK.relics[0]!.id],
      CONTENT_PACK.relics.slice(0, 6).map((r) => r.id),
      CONTENT_PACK.relics.slice(10, 22).map((r) => r.id),
      CONTENT_PACK.relics.map((r) => r.id),
    ];

    for (const ids of sampleSlices) {
      const relics = ids.map((id, idx) => ({
        id,
        charges: 0,
        maxCharges: null,
        active: idx % 5 !== 4,
        triggeredCount: 0,
      }));
      // Append duplicate active relic to confirm deduplication parity
      if (ids.length > 0) {
        relics.push({ id: ids[0]!, charges: 0, maxCharges: null, active: true, triggeredCount: 0 });
      }
      const simEval = evaluateRelicSynergies(relics, CONTENT_PACK);
      const uiEval = collectActiveRelicSynergies(relics, CONTENT_PACK);
      expect(uiEval).toEqual(simEval.activeTiers);
    }
  });

  it('mounts eliteTrialAndSynergyOverlay cleanly: modal accept/leave, synergy HUD chips, prototype-key safety, and 0 listener/DOM leaks on destroy', () => {
    activeEnv = installBrowserEnv('?new=1&seed=42');
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const winObj = (globalThis as Record<string, unknown>)['window'] as Record<string, unknown>;
    winObj['addEventListener'] = (type: string, fn: (...args: unknown[]) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    };
    winObj['removeEventListener'] = (type: string, fn: (...args: unknown[]) => void) => {
      listeners.get(type)?.delete(fn);
    };

    const choices: EliteTrialChoice[] = [];
    let blocked = false;
    const ctrl = mountEliteTrialAndSynergyOverlay(activeEnv.host as unknown as HTMLElement, {
      onChooseEliteTrial: (c) => choices.push(c),
      isBlockedByOtherModal: () => blocked,
    });

    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      relicSynergyMode: true,
      eliteTrialMode: true,
    });

    // Pick 3 relics sharing at least one synergy tag (e.g. 'corrode')
    const corrodeRelics = CONTENT_PACK.relics
      .filter((r) => r.synergyTags.includes('corrode'))
      .slice(0, 3)
      .map((r) => ({ id: r.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }));
    expect(corrodeRelics.length).toBe(3);

    const syntheticTrial = {
      id: 'trial_f1_0',
      pos: { x: 1, y: 1 },
      kind: 'ember_crucible' as const,
      rewardKind: 'rare_relic' as const,
      resolved: false,
    };

    const pendingState: RunState = {
      ...baseRun,
      phase: 'explore',
      relics: corrodeRelics,
      pendingEliteTrialId: syntheticTrial.id,
      dungeon: {
        ...baseRun.dungeon,
        eliteTrials: [syntheticTrial],
      },
    };

    ctrl.update(pendingState, CONTENT_PACK, false);
    expect(ctrl.isEliteTrialOpen()).toBe(true);
    expect(listeners.get('keydown')?.size ?? 0).toBe(1);

    // Inspect mounted DOM nodes
    const children = (activeEnv.host as unknown as { children: FakeElement[] }).children;
    const backdrop = children.find((c) => c.className === 'nc-elite-trial-backdrop');
    const synergyHost = children.find((c) => c.className === 'nc-relic-synergy-hud');
    expect(backdrop?.getAttribute('data-elite-trial-modal')).toBe('open');
    expect(synergyHost?.getAttribute('data-relic-synergy-hud')).toBe('active');
    expect(synergyHost?.children.some((c) => c.getAttribute('data-synergy-tag') === 'corrode')).toBe(true);

    // Dispatch [1] while blocked -> ignored; unblocked -> 'accept'; [Esc] -> 'leave'
    const fireKey = (code: string, key: string, repeat = false): void => {
      for (const fn of [...(listeners.get('keydown') ?? [])]) {
        fn({
          code,
          key,
          repeat,
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      }
    };
    blocked = true;
    fireKey('Digit1', '1');
    expect(choices).toEqual([]);
    blocked = false;
    fireKey('Digit1', '1', true); // repeat ignored
    expect(choices).toEqual([]);
    fireKey('Digit1', '1');
    fireKey('Escape', 'Escape');
    expect(choices).toEqual(['accept', 'leave']);

    // Prototype-key safety (malformed kind='toString', rewardKind='constructor')
    const malformedState: RunState = {
      ...pendingState,
      dungeon: {
        ...pendingState.dungeon,
        eliteTrials: [
          {
            ...syntheticTrial,
            id: 'trial_proto',
            kind: 'toString' as unknown as 'iron_gauntlet',
            rewardKind: 'constructor' as unknown as 'rare_relic',
          },
        ],
      },
      pendingEliteTrialId: 'trial_proto',
    };
    ctrl.update(malformedState, CONTENT_PACK, false);
    expect(ctrl.isEliteTrialOpen()).toBe(true);

    // Clearing pending trial detaches window keydown immediately
    ctrl.update({ ...baseRun, relics: corrodeRelics, pendingEliteTrialId: undefined }, CONTENT_PACK, false);
    expect(ctrl.isEliteTrialOpen()).toBe(false);
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);

    // Terminal phase hides synergy HUD
    ctrl.update({ ...baseRun, phase: 'gameover', relics: corrodeRelics }, CONTENT_PACK, false);
    expect(synergyHost?.getAttribute('data-relic-synergy-hud')).toBe('empty');

    // Destroy cleans up DOM nodes and leaves 0 listeners
    ctrl.destroy();
    expect(ctrl.isEliteTrialOpen()).toBe(false);
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(children.some((c) => c.className === 'nc-elite-trial-backdrop')).toBe(false);
    expect(children.some((c) => c.className === 'nc-relic-synergy-hud')).toBe(false);
  });

  it('closes RedTeam P0/P1/P2 audit defects: backdrop.hidden contract, Enter on leaveBtn, modifier/IME guards, focus trap & NaN/null safety', () => {
    activeEnv = installBrowserEnv('?new=1&seed=42');
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const winObj = (globalThis as Record<string, unknown>)['window'] as Record<string, unknown>;
    const docObj = (globalThis as Record<string, unknown>)['document'] as Record<string, unknown>;
    winObj['addEventListener'] = (type: string, fn: (...args: unknown[]) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    };
    winObj['removeEventListener'] = (type: string, fn: (...args: unknown[]) => void) => {
      listeners.get(type)?.delete(fn);
    };

    const priorTrigger = new FakeElement('button');
    activeEnv.host.appendChild(priorTrigger);
    priorTrigger.focus();
    expect(docObj['activeElement']).toBe(priorTrigger);

    const choices: EliteTrialChoice[] = [];
    const ctrl = mountEliteTrialAndSynergyOverlay(activeEnv.host as unknown as HTMLElement, {
      onChooseEliteTrial: (c) => choices.push(c),
    });

    const hostChildren = (activeEnv.host as unknown as { children: FakeElement[] }).children;
    const backdrop = hostChildren.find((c) => c.className === 'nc-elite-trial-backdrop')!;
    expect(backdrop).toBeDefined();

    // [P0] Closed dialog MUST have hidden = true so BaseCamp/Altar/Shrine/Sanctuary/Vault/Settlement
    // querySelectorAll('[role="dialog"]') scans see 0 visible higher dialogs!
    expect(backdrop.hidden).toBe(true);
    const visibleDialogsOnMount = activeEnv.host
      .querySelectorAll('[role="dialog"]')
      .filter((dlg) => !dlg.hidden && dlg.closest('[hidden]') === null);
    expect(visibleDialogsOnMount).toEqual([]);

    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      relicSynergyMode: true,
      eliteTrialMode: true,
    });
    const trialNode = {
      id: 'trial_f1_0',
      pos: { x: 2, y: 2 },
      kind: 'iron_gauntlet' as const,
      rewardKind: 'high_bond_sigil' as const,
      resolved: false,
    };
    const pendingState: RunState = {
      ...baseRun,
      floor: Number.NaN, // [P2] malformed floor must degrade to 第 1 层, never 第 NaN 层
      phase: 'explore',
      pendingEliteTrialId: trialNode.id,
      dungeon: {
        ...baseRun.dungeon,
        eliteTrials: [trialNode],
      },
    };

    // [P2] null content must never throw
    ctrl.update(pendingState, null as unknown as undefined, false);
    expect(backdrop.hidden).toBe(false);
    const card = backdrop.children[0]!;
    const kicker = card.children[0]!;
    const actions = card.children[4]!;
    const acceptBtn = actions.children[0]!;
    const leaveBtn = actions.children[1]!;

    // [P2] floor NaN sanitized
    expect(kicker.textContent).toContain('第 1 层');
    expect(kicker.textContent).not.toContain('NaN');

    // [P1] Opening dialog moves focus to acceptBtn
    expect(docObj['activeElement']).toBe(acceptBtn);

    let immediateStopped = 0;
    let prevented = 0;
    const fireKey = (opts: Record<string, unknown>): void => {
      for (const fn of [...(listeners.get('keydown') ?? [])]) {
        fn({
          code: '',
          key: '',
          repeat: false,
          defaultPrevented: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          target: docObj['activeElement'],
          preventDefault: () => {
            prevented += 1;
          },
          stopPropagation: () => {},
          stopImmediatePropagation: () => {
            immediateStopped += 1;
          },
          ...opts,
        });
      }
    };

    // [P1] Modifier keys, IME composition, and defaultPrevented must be ignored
    fireKey({ code: 'KeyS', key: 's', ctrlKey: true });
    fireKey({ code: 'Digit1', key: '1', ctrlKey: true });
    fireKey({ code: 'Digit2', key: '2', altKey: true });
    fireKey({ code: 'Digit1', key: '1', metaKey: true });
    fireKey({ code: 'Digit1', key: '1', defaultPrevented: true });
    fireKey({ code: 'Digit1', key: '1', isComposing: true });
    fireKey({ code: 'Digit1', key: 'Process' });
    expect(choices).toEqual([]);
    expect(prevented).toBe(0);

    // [P1] Tab traps focus strictly between acceptBtn and leaveBtn
    fireKey({ code: 'Tab', key: 'Tab' });
    expect(docObj['activeElement']).toBe(leaveBtn);
    fireKey({ code: 'Tab', key: 'Tab' });
    expect(docObj['activeElement']).toBe(acceptBtn);
    fireKey({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(docObj['activeElement']).toBe(leaveBtn);

    // [P1] Enter / NumpadEnter while focused on leaveBtn MUST dispatch 'leave', NOT 'accept'!
    fireKey({ code: 'Enter', key: 'Enter', target: leaveBtn });
    fireKey({ code: 'NumpadEnter', key: 'Enter', target: leaveBtn });
    expect(choices).toEqual(['leave', 'leave']);
    expect(immediateStopped).toBeGreaterThanOrEqual(2);

    // Enter while focused on acceptBtn dispatches 'accept'
    acceptBtn.focus();
    fireKey({ code: 'Enter', key: 'Enter', target: acceptBtn });
    expect(choices).toEqual(['leave', 'leave', 'accept']);

    // [P0 + P1] Closing dialog restores backdrop.hidden = true and returns focus to priorTrigger
    ctrl.update({ ...baseRun, pendingEliteTrialId: undefined }, CONTENT_PACK, false);
    expect(backdrop.hidden).toBe(true);
    const visibleAfterClose = activeEnv.host
      .querySelectorAll('[role="dialog"]')
      .filter((dlg) => !dlg.hidden && dlg.closest('[hidden]') === null);
    expect(visibleAfterClose).toEqual([]);
    expect(docObj['activeElement']).toBe(priorTrigger);

    ctrl.destroy();
  });

  it('keeps eliteTrialAndSynergyOverlay free of forbidden terms and deep src/sim/* imports', () => {
    const filePath = path.resolve(process.cwd(), 'src/scenes/eliteTrialAndSynergyOverlay.ts');
    const src = fs.readFileSync(filePath, 'utf8');
    expect(src).not.toMatch(/from\s+['"][^'"]*sim\/(?!index['"])/);
    const forbidden = [
      '野兽',
      '收服',
      '驯兽',
      '捕兽',
      '精灵',
      '捕获',
      '捕捉',
      '抓捕',
      '图鉴',
      '道馆',
      '训练家',
      '训练师',
    ];
    for (const term of forbidden) {
      expect(src.includes(term), `unexpected forbidden term "${term}"`).toBe(false);
    }
  });

  it('serializes minimal 11-mode playtest query params and routes --altar/--no-altar/--secret-room/--no-secret-room through CLI & summary cleanly', () => {
    // [P1-1] & [P2-1]: serializeBrowserRunModeQuery never emits contradictory altar=0&altar=1 or redundant altar=1
    expect(
      serializeBrowserRunModeQuery(resolveBrowserRunModeFlags('?altar=0'), { altarMode: true }),
    ).toBe('');
    expect(
      serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS, { altarMode: true }),
    ).toBe('');
    expect(
      serializeBrowserRunModeQuery(resolveBrowserRunModeFlags('?legacy=1'), { altarMode: true }),
    ).toBe('legacy=1&altar=1');

    // [P1-2]: --altar / --no-altar & --secret-room / --no-secret-room route through browserModes
    const defaultOpts = parseCliArgs([]);
    expect(defaultOpts.browserModes.altarMode).toBe(true);
    expect(defaultOpts.browserModes.secretRoomMode).toBe(true);
    expect(defaultOpts.altarMode).toBe(true);
    expect(serializeBrowserRunModeQuery(defaultOpts.browserModes)).toBe('');
    const defaultSummary = resolveModeSummary(defaultOpts.browserModes);
    expect(defaultSummary).toContain('default-11');
    expect(defaultSummary).toContain('altar');
    expect(defaultSummary).toContain('secretRoom');

    const noAltarOpts = parseCliArgs(['--no-altar']);
    expect(noAltarOpts.browserModes.altarMode).toBe(false);
    expect(noAltarOpts.altarMode).toBe(false);
    expect(serializeBrowserRunModeQuery(noAltarOpts.browserModes)).toBe('altar=0');
    const noAltarSummary = resolveModeSummary(noAltarOpts.browserModes);
    expect(noAltarSummary).toContain('custom-10');
    expect(noAltarSummary).not.toContain('altar');
    expect(noAltarSummary).toContain('secretRoom');

    const noSecretRoomOpts = parseCliArgs(['--no-secret-room']);
    expect(noSecretRoomOpts.browserModes.secretRoomMode).toBe(false);
    expect(serializeBrowserRunModeQuery(noSecretRoomOpts.browserModes)).toBe('secretRoom=0');
    const noSecretRoomSummary = resolveModeSummary(noSecretRoomOpts.browserModes);
    expect(noSecretRoomSummary).toContain('custom-10');
    expect(noSecretRoomSummary).toContain('altar');
    expect(noSecretRoomSummary).not.toContain('secretRoom');

    const bothOffOpts = parseCliArgs(['--no-altar', '--no-secret-room']);
    expect(bothOffOpts.browserModes.altarMode).toBe(false);
    expect(bothOffOpts.browserModes.secretRoomMode).toBe(false);
    expect(serializeBrowserRunModeQuery(bothOffOpts.browserModes)).toBe('altar=0&secretRoom=0');

    const legacySecretOpts = parseCliArgs(['--legacy', '--secret-room']);
    expect(legacySecretOpts.browserModes.legacy).toBe(true);
    expect(legacySecretOpts.browserModes.secretRoomMode).toBe(true);
    expect(legacySecretOpts.browserModes.altarMode).toBe(false);
    expect(legacySecretOpts.altarMode).toBe(false);
    expect(serializeBrowserRunModeQuery(legacySecretOpts.browserModes)).toBe(
      'legacy=1&secretRoom=1',
    );
    expect(resolveModeSummary(legacySecretOpts.browserModes)).toBe('legacy [secretRoom]');

    const legacyAltarOpts = parseCliArgs(['--legacy', '--altar']);
    expect(legacyAltarOpts.browserModes.legacy).toBe(true);
    expect(legacyAltarOpts.browserModes.altarMode).toBe(true);
    expect(legacyAltarOpts.altarMode).toBe(true);
    expect(serializeBrowserRunModeQuery(legacyAltarOpts.browserModes)).toBe('legacy=1&altar=1');
    expect(resolveModeSummary(legacyAltarOpts.browserModes)).toBe('legacy [altar]');
  });
});
