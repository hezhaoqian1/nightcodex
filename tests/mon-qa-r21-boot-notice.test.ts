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
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene, resolveBootSaveNotice } from '../src/scenes/ExploreScene';
import { createRun, stateHash, type RunState } from '../src/sim/index';
import type { SaveNoticeView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + localStorage Harness for ExploreScene Boot Tests
// =============================================================================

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

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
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
  public scrollIntoView(): void {}

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (sel === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (n: FakeEl): void => {
      if (sel === '[role="dialog"]' && n.getAttribute('role') === 'dialog') out.push(n);
      else if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
      else if (sel.toLowerCase() === 'button' && n.tagName === 'BUTTON') out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'Node',
] as const;

interface TestEnv {
  readonly host: FakeEl;
  readonly storage: Map<string, string>;
  readonly throwOnGetKeys: Set<string>;
  readonly throwOnSetKeys: Set<string>;
  readonly throwOnRemoveKeys: Set<string>;
  readonly getCalls: string[];
  readonly setCalls: string[];
  readonly removeCalls: string[];
  readonly setSearch: (search: string) => void;
  readonly restore: () => void;
}

let activeEnv: TestEnv | null = null;

function installTestEnv(initialSearch = ''): TestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeEl('div');
  const storage = new Map<string, string>();
  const throwOnGetKeys = new Set<string>();
  const throwOnSetKeys = new Set<string>();
  const throwOnRemoveKeys = new Set<string>();
  const getCalls: string[] = [];
  const setCalls: string[] = [];
  const removeCalls: string[] = [];
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  let search = initialSearch;

  const localStorageMock = {
    getItem: (k: string) => {
      getCalls.push(k);
      if (throwOnGetKeys.has(k)) {
        throw new Error(`Simulated storage_unavailable on ${k}`);
      }
      return storage.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      setCalls.push(k);
      if (throwOnSetKeys.has(k)) {
        throw new Error(`Simulated QuotaExceededError on ${k}`);
      }
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      removeCalls.push(k);
      if (throwOnRemoveKeys.has(k)) {
        throw new Error(`Simulated SecurityError on removeItem(${k})`);
      }
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const doc = {
    activeElement: null as FakeEl | null,
    head: new FakeEl('head'),
    body: host,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    localStorage: localStorageMock,
    location: {
      get search() {
        return search;
      },
      set search(v: string) {
        search = v;
      },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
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
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageMock,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });

  const env: TestEnv = {
    host,
    storage,
    throwOnGetKeys,
    throwOnSetKeys,
    throwOnRemoveKeys,
    getCalls,
    setCalls,
    removeCalls,
    setSearch: (next: string) => {
      search = next;
    },
    restore: () => {
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) {
          Reflect.deleteProperty(globalThis, k);
        } else {
          Object.defineProperty(globalThis, k, d);
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

interface ScenePriv {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  metaProtected: boolean;
  runProtected: boolean;
  saveWriteFailed: boolean;
  baseCampOpen: boolean;
  saveNotice: SaveNoticeView | null;
  currentVm: UiViewModel;
  flushSaveManually: () => void;
}

function bootExploreScene(): { scene: ExploreScene; priv: ScenePriv; uiContainer: FakeEl } {
  const uiContainer = new FakeEl('div');
  const scene = new ExploreScene({
    uiContainer: uiContainer as unknown as HTMLElement,
  });
  const priv = scene as unknown as ScenePriv;
  return { scene, priv, uiContainer };
}

describe('R21 mon-qa [15:54] P2: ExploreScene runDegraded derives from bootPlan.notice === run_degraded with truthful R20 slot-protection notices', () => {
  it('surfaces truthful dual-slot-protected warning (without claiming 已清理) when meta is corrupted/version_mismatch and valid non-standard run triggers bootPlan.notice === run_degraded (default & ?resume=1), including manual save', () => {
    const degradedMetaPayloads: readonly { readonly label: string; readonly raw: string }[] = [
      { label: 'corrupted_json', raw: '{not-valid-json' },
      { label: 'future_version_mismatch', raw: JSON.stringify({ schemaVersion: 99, savedAt: 1 }) },
    ];

    for (const metaCase of degradedMetaPayloads) {
      for (const search of ['', '?resume=1']) {
        const env = installTestEnv(search);
        const nonStandardRun = createRun(93101, {
          starterParty: [{ speciesId: 'echo_eave' }],
          difficultyId: 'abyssal',
          startingRelicIds: ['relic_night_lantern'],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(nonStandardRun).ok).toBe(true);
        const rawRunBefore = env.storage.get(RUN_STORAGE_KEY)!;
        env.storage.set(META_STORAGE_KEY, metaCase.raw);

        const { scene, priv, uiContainer } = bootExploreScene();
        try {
          // R20 slot protection: both slots stay untouched in localStorage
          expect(priv.persistMeta, `${metaCase.label} (${search}): persistMeta`).toBe(false);
          expect(priv.metaProtected, `${metaCase.label} (${search}): metaProtected`).toBe(true);
          expect(priv.persistRun, `${metaCase.label} (${search}): persistRun`).toBe(false);
          expect(priv.runProtected, `${metaCase.label} (${search}): runProtected`).toBe(true);
          expect(env.storage.get(META_STORAGE_KEY), `${metaCase.label} (${search}): meta preserved`).toBe(
            metaCase.raw,
          );
          expect(env.storage.get(RUN_STORAGE_KEY), `${metaCase.label} (${search}): run preserved`).toBe(
            rawRunBefore,
          );

          // Must boot fresh (not resume unverified abyssal run)
          expect(priv.runState).not.toBeNull();
          expect(priv.runState!.difficultyId).toBeUndefined();

          // CRITICAL R20 + R21: truthful dual-slot-protected warning; must NOT falsely claim '已清理'!
          expect(priv.saveNotice, `${metaCase.label} (${search}): saveNotice`).toEqual({
            tone: 'warn',
            text: '⚠ 兽谱存档校验异常，无法验证局内解锁配置（原兽谱与局内存档槽位均已保护未覆盖），已安全以临时记录启程',
          });
          expect(priv.saveNotice!.text).not.toContain('已清理');

          scene.create();
          expect(priv.currentVm.saveNotice).toEqual(priv.saveNotice);
          expect(priv.currentVm.saveStatusLabel).toBe('⚠ 存档异常');
          expect(uiContainer.textContent).toContain('原兽谱与局内存档槽位均已保护未覆盖');
          expect(uiContainer.textContent).not.toContain('已清理');

          // Manual save in dual-protected session MUST warn truthfully and NOT claim ?seed=/?fresh=1 isolated mode!
          priv.flushSaveManually();
          expect(priv.saveNotice?.tone).toBe('warn');
          expect(priv.saveNotice?.text).toContain('原兽谱与局内存档槽位均已保护未覆盖');
          expect(priv.saveNotice?.text).not.toContain('隔离试玩');
          expect(priv.saveNotice?.text).not.toContain('?seed=');
          expect(priv.saveNotice?.text).not.toContain('已清理');
          expect(priv.currentVm.saveStatusLabel).toBe('⚠ 存档异常');
          expect(env.storage.get(META_STORAGE_KEY)).toBe(metaCase.raw);
          expect(env.storage.get(RUN_STORAGE_KEY)).toBe(rawRunBefore);
        } finally {
          scene.dispose();
          env.restore();
          activeEnv = null;
        }
      }
    }
  });

  it('surfaces truthful run-slot-protected warning (without 已自动清理) when meta is storage_unavailable and valid non-standard run is protected (both ExploreScene boot and resolveBootSaveNotice unit check)', () => {
    // 1. Direct unit verification of resolveBootSaveNotice(!metaDegraded, runDegraded, !persistRun)
    const sampleState = createRun(93109, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const protectedRunOnly = resolveBootSaveNotice('run_degraded', false, true, sampleState, false);
    expect(protectedRunOnly).toEqual({
      tone: 'warn',
      text: '⚠ 无法读取兽谱存档校验局内解锁配置（原局内存档槽位已保护未覆盖），已安全以临时记录启程',
    });
    expect(protectedRunOnly!.text).not.toContain('已自动清理');
    expect(protectedRunOnly!.text).not.toContain('已清理');

    // 2. End-to-end ExploreScene boot when META_STORAGE_KEY read throws (storage_unavailable) while valid abyssal run exists
    const env = installTestEnv('');
    const nonStandardRun = createRun(93110, {
      starterParty: [{ speciesId: 'echo_eave' }],
      difficultyId: 'abyssal',
      startingRelicIds: ['relic_night_lantern'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(nonStandardRun).ok).toBe(true);
    const rawRunBefore = env.storage.get(RUN_STORAGE_KEY)!;
    env.throwOnGetKeys.add(META_STORAGE_KEY);

    const { scene, priv } = bootExploreScene();
    try {
      expect(priv.metaProtected).toBe(false);
      expect(priv.runProtected).toBe(true);
      expect(priv.persistRun).toBe(false);
      expect(priv.persistMeta).toBe(false);
      expect(env.storage.get(RUN_STORAGE_KEY)).toBe(rawRunBefore);
      expect(priv.runState!.difficultyId).toBeUndefined();
      expect(priv.saveNotice).toEqual({
        tone: 'warn',
        text: '⚠ 无法读取兽谱存档校验局内解锁配置（原局内存档槽位已保护未覆盖），已安全以临时记录启程',
      });
      expect(priv.saveNotice!.text).not.toContain('已自动清理');
      expect(priv.saveNotice!.text).not.toContain('已清理');

      scene.create();
      expect(priv.currentVm.saveStatusLabel).toBe('⚠ 存档异常');

      // Manual save must NOT claim ?seed=/?fresh=1 isolated trial session
      priv.flushSaveManually();
      expect(priv.saveNotice?.tone).toBe('warn');
      expect(priv.saveNotice?.text).toContain('原局内存档槽位已保护未覆盖');
      expect(priv.saveNotice?.text).not.toContain('隔离试玩');
      expect(priv.saveNotice?.text).not.toContain('?seed=');
      expect(env.storage.get(RUN_STORAGE_KEY)).toBe(rawRunBefore);
    } finally {
      scene.dispose();
      env.restore();
      activeEnv = null;
    }

    // 3. True ?seed= and ?fresh=1 isolated sessions STILL report isolated-trial notice on manual save
    for (const isolatedSearch of ['?seed=424242', '?fresh=1']) {
      const isoEnv = installTestEnv(isolatedSearch);
      const { scene: isoScene, priv: isoPriv } = bootExploreScene();
      try {
        expect(isoPriv.persistRun).toBe(false);
        expect(isoPriv.persistMeta).toBe(false);
        expect(isoPriv.metaProtected).toBe(false);
        expect(isoPriv.runProtected).toBe(false);
        expect(isoPriv.saveNotice).toBeNull();

        isoPriv.flushSaveManually();
        expect(isoPriv.saveNotice).toEqual({
          tone: 'saved',
          text: '当前为隔离试玩会话（带 ?seed= 或 ?fresh=1 参数，不覆写本地存档）',
        });
      } finally {
        isoScene.dispose();
        isoEnv.restore();
        activeEnv = null;
      }
    }
  });

  it('preserves exact player-facing notices across all other (metaDegraded x bootPlan.notice) boot combinations', () => {
    // 1. Corrupted meta + corrupted run -> dual-degraded warning; meta preserved, run overwritten cleanly
    {
      const env = installTestEnv('');
      const badMeta = '{"schemaVersion":2,"metaHash":"deadbeef"}';
      env.storage.set(META_STORAGE_KEY, badMeta);
      env.storage.set(RUN_STORAGE_KEY, '{corrupt-run');
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(true);
        expect(priv.persistMeta).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(badMeta);
        expect(loadRunSave().status).toBe('ok');
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: '⚠ 本地局内存档已清理，兽谱存档校验异常（原槽位已保护未覆盖），已安全开启新夜潜',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Corrupted meta + valid standard run -> resumes run & shows meta-degraded-run-resumed notice
    {
      const env = installTestEnv('');
      const badMeta = JSON.stringify({ schemaVersion: 99, savedAt: 1 });
      const standardRun = createRun(93102, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(standardRun).ok).toBe(true);
      env.storage.set(META_STORAGE_KEY, badMeta);
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(true);
        expect(priv.persistMeta).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(badMeta);
        expect(stateHash(priv.runState!)).toBe(stateHash(standardRun));
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: `⚠ 本地兽谱存档校验异常（原槽位已保护未覆盖），局内进度已续接（第 ${standardRun.floor}/${standardRun.maxFloors} 层 步数 ${standardRun.stats.stepsTaken}）`,
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. Corrupted meta + empty run -> shows truthful meta-protected + run-persisted warning notice (no 临时记录)
    {
      const env = installTestEnv('');
      const badMeta = '{bad-meta';
      env.storage.set(META_STORAGE_KEY, badMeta);
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(true);
        expect(priv.persistMeta).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(badMeta);
        expect(loadRunSave().status).toBe('ok');
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: '⚠ 本地兽谱存档校验异常（原槽位已保护未覆盖），已安全开启新夜潜并仅保存局内进度',
        });
        expect(priv.saveNotice!.text).not.toContain('临时记录');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 4. Valid ok meta (with lastRunSummary != null) + cross-slot tampered abyssal run
    //    -> bootPlan.notice === 'run_degraded', skips Base Camp, overwrites tampered run, preserves codex, shows run-degraded notice
    {
      const env = installTestEnv('');
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      const defeatBase = createRun(93103, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const defeatRun: RunState = {
        ...defeatBase,
        phase: 'gameover',
        floor: 2,
        stats: { ...defeatBase.stats, maxFloorReached: 2, battlesWon: 1 },
      };
      const settled = commitSettledRunToStorage(baseMeta, defeatRun, CONTENT_PACK);
      expect(settled.metaWrite.ok).toBe(true);
      expect(settled.meta.lastRunSummary).not.toBeNull();
      expect(settled.meta.unlockedDifficultyIds).toEqual(['standard']);

      // Inject cross-slot tampered abyssal run (0 clears -> abyssal locked!)
      const tamperedAbyssal = createRun(93104, {
        starterParty: [{ speciesId: 'echo_eave' }],
        difficultyId: 'abyssal',
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(tamperedAbyssal).ok).toBe(true);

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(priv.runState!.difficultyId).toBeUndefined();
        const boundCount = priv.runState!.codex.pactedSpeciesCount;
        const totalCount = priv.runState!.codex.totalSpeciesCount;
        expect(totalCount).toBe(CONTENT_PACK.species.length);
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: `⚠ 本地局内存档校验失败并已自动清理，已保留兽谱（${boundCount}/${totalCount}）重开`,
        });

        scene.create();
        // Must NOT open Base Camp when cross-slot run degraded!
        expect(priv.baseCampOpen).toBe(false);
        // Tampered run slot must be replaced with the fresh standard run
        const reloadedRun = loadRunSave();
        expect(reloadedRun.status).toBe('ok');
        if (reloadedRun.status === 'ok') {
          expect(reloadedRun.data.state.difficultyId).toBeUndefined();
          expect(stateHash(reloadedRun.data.state)).toBe(stateHash(priv.runState!));
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 5. Valid ok meta + empty run -> meta_loaded saved notice
    {
      const env = installTestEnv('');
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      const { scene, priv } = bootExploreScene();
      try {
        const boundCount = priv.runState!.codex.pactedSpeciesCount;
        const totalCount = priv.runState!.codex.totalSpeciesCount;
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: `✓ 已从本地恢复兽谱（${boundCount}/${totalCount}）· 提灯启程`,
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 6. Empty meta (not_found) + cross-slot non-standard run -> run_degraded warning & overwrites tampered run
    {
      const env = installTestEnv('');
      const tamperedRelicRun = createRun(93105, {
        starterParty: [{ speciesId: 'echo_eave' }],
        startingRelicIds: ['relic_night_lantern'],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(tamperedRelicRun).ok).toBe(true);
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(false);
        expect(priv.persistRun).toBe(true);
        expect(priv.runState!.startingRelicIds).toBeUndefined();
        const boundCount = priv.runState!.codex.pactedSpeciesCount;
        const totalCount = priv.runState!.codex.totalSpeciesCount;
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: `⚠ 本地局内存档校验失败并已自动清理，已保留兽谱（${boundCount}/${totalCount}）重开`,
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 7. Valid ok meta + valid standard run -> resumed saved notice
    {
      const env = installTestEnv('');
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      const validRun = createRun(93106, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(validRun).ok).toBe(true);
      const { scene, priv } = bootExploreScene();
      try {
        expect(stateHash(priv.runState!)).toBe(stateHash(validRun));
        const boundCount = priv.runState!.codex.pactedSpeciesCount;
        const totalCount = priv.runState!.codex.totalSpeciesCount;
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: `✓ 已从本地存档续接 · 第 ${validRun.floor}/${validRun.maxFloors} 层 步数 ${validRun.stats.stepsTaken}（兽谱 ${boundCount}/${totalCount}）`,
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 8. Clean empty storage -> null notice
    {
      const env = installTestEnv('');
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveNotice).toBeNull();
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });
});

describe('mon-qa [18:11] P2: ExploreScene boot storage clearRunSave wiring & truthful meta-degraded persistRun notice', () => {
  it('passes resolved storage to resolveBootPlan so valid meta immediately clears cross-slot tampered RUN_STORAGE_KEY (even if fresh write fails), while preserving RUN_STORAGE_KEY with 0 removals when meta is degraded or isolated', () => {
    // 1. Valid ok meta AND empty(not_found) meta rejecting cross-slot tampered run across '' and '?resume=1'
    for (const metaMode of ['ok_meta', 'empty_meta'] as const) {
      for (const search of ['', '?resume=1']) {
        const env = installTestEnv(search);
        if (metaMode === 'ok_meta') {
          const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
          expect(
            saveMetaProgress(baseMeta, undefined, undefined, { content: CONTENT_PACK }).ok,
          ).toBe(true);
        }
        const tamperedRun = createRun(94101, {
          starterParty: [{ speciesId: 'echo_eave' }],
          difficultyId: 'abyssal',
          startingRelicIds: ['relic_night_lantern'],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(tamperedRun).ok).toBe(true);
        env.removeCalls.length = 0;

        const { scene, priv } = bootExploreScene();
        try {
          expect(priv.persistRun, `${metaMode} (${search}): persistRun`).toBe(true);
          expect(priv.runState!.difficultyId).toBeUndefined();
          expect(
            env.removeCalls.filter((k) => k === RUN_STORAGE_KEY).length,
            `${metaMode} (${search}): resolveBootPlan must invoke clearRunSave -> removeItem(RUN_STORAGE_KEY)`,
          ).toBe(1);
        } finally {
          scene.dispose();
          env.restore();
          activeEnv = null;
        }
      }
    }

    // 2. Even if fresh-run saveRunState fails (e.g. QuotaExceededError on setItem), resolveBootPlan MUST already have cleared the tampered RUN_STORAGE_KEY!
    {
      const env = installTestEnv('');
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(baseMeta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
        true,
      );
      const tamperedRun = createRun(94102, {
        starterParty: [{ speciesId: 'echo_eave' }],
        difficultyId: 'abyssal',
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(tamperedRun).ok).toBe(true);
      env.removeCalls.length = 0;
      env.throwOnSetKeys.add(RUN_STORAGE_KEY);

      const { scene, priv } = bootExploreScene();
      try {
        expect(env.removeCalls).toContain(RUN_STORAGE_KEY);
        expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: '⚠ 本地存储不可用或配额已满，当前进度仅保留于内存',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. R20 slot protection preserved: corrupted / version_mismatch / storage_unavailable meta + valid non-standard run -> ZERO removeItem calls, RUN_STORAGE_KEY preserved verbatim
    const unreadableCases: readonly {
      readonly label: string;
      readonly setup: (env: TestEnv) => void;
    }[] = [
      { label: 'corrupted_meta', setup: (e) => e.storage.set(META_STORAGE_KEY, '{bad-json') },
      {
        label: 'version_mismatch_meta',
        setup: (e) =>
          e.storage.set(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 99, savedAt: 1 })),
      },
      {
        label: 'storage_unavailable_meta',
        setup: (e) => e.throwOnGetKeys.add(META_STORAGE_KEY),
      },
    ];

    for (const tc of unreadableCases) {
      for (const search of ['', '?resume=1']) {
        const env = installTestEnv(search);
        const nonStandardRun = createRun(94103, {
          starterParty: [{ speciesId: 'echo_eave' }],
          difficultyId: 'abyssal',
          startingRelicIds: ['relic_night_lantern'],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(nonStandardRun).ok).toBe(true);
        const rawRunBefore = env.storage.get(RUN_STORAGE_KEY)!;
        tc.setup(env);
        env.removeCalls.length = 0;

        const { scene, priv } = bootExploreScene();
        try {
          expect(priv.persistRun, `${tc.label} (${search}): persistRun false`).toBe(false);
          expect(priv.runProtected, `${tc.label} (${search}): runProtected true`).toBe(true);
          expect(
            env.removeCalls.filter((k) => k === RUN_STORAGE_KEY).length,
            `${tc.label} (${search}): zero RUN_STORAGE_KEY removals`,
          ).toBe(0);
          expect(env.storage.get(RUN_STORAGE_KEY), `${tc.label} (${search}): run preserved`).toBe(
            rawRunBefore,
          );
        } finally {
          scene.dispose();
          env.restore();
          activeEnv = null;
        }
      }
    }

    // 4. Isolated boot (?seed= / ?fresh=1) never clears RUN_STORAGE_KEY even when valid meta + tampered run exist
    for (const isolatedSearch of ['?seed=424242', '?fresh=1']) {
      const env = installTestEnv(isolatedSearch);
      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(baseMeta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
        true,
      );
      const tamperedRun = createRun(94104, {
        starterParty: [{ speciesId: 'echo_eave' }],
        difficultyId: 'abyssal',
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(tamperedRun).ok).toBe(true);
      const rawRunBefore = env.storage.get(RUN_STORAGE_KEY)!;
      env.getCalls.length = 0;
      env.setCalls.length = 0;
      env.removeCalls.length = 0;

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistRun).toBe(false);
        expect(
          env.getCalls.filter((k) => k === META_STORAGE_KEY || k === RUN_STORAGE_KEY).length,
          `${isolatedSearch}: zero save-slot getItem calls`,
        ).toBe(0);
        expect(
          env.setCalls.filter((k) => k === META_STORAGE_KEY || k === RUN_STORAGE_KEY).length,
          `${isolatedSearch}: zero save-slot setItem calls`,
        ).toBe(0);
        expect(env.removeCalls.length).toBe(0);
        expect(env.storage.get(RUN_STORAGE_KEY)).toBe(rawRunBefore);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('never crashes ExploreScene boot when window.localStorage or globalThis.localStorage getter throws SecurityError', () => {
    for (const mode of ['window_throws', 'both_throw'] as const) {
      const env = installTestEnv('');
      Object.defineProperty(globalThis.window, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: sandboxed window.localStorage');
        },
      });
      if (mode === 'both_throw') {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          get() {
            throw new Error('SecurityError: sandboxed globalThis.localStorage');
          },
        });
      }

      const holder: { scene: ExploreScene | null } = { scene: null };
      try {
        expect(() => {
          const booted = bootExploreScene();
          holder.scene = booted.scene;
          expect(booted.priv.runState).not.toBeNull();
          if (mode === 'both_throw') {
            expect(booted.priv.saveNotice).toEqual({
              tone: 'warn',
              text: '⚠ 本地存储不可用或配额已满，当前进度仅保留于内存',
            });
          }
        }).not.toThrow();
      } finally {
        holder.scene?.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('emits truthful meta-degraded notice branching cleanly on persistRun (no 临时记录 when run.v1 persists, keeps 临时记录 when !persistRun)', () => {
    const sampleState = createRun(94110, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // 1. Direct unit checks of resolveBootSaveNotice(notice, metaDegraded=true, runDegraded=false, state, persistRun)
    const persistedNoticeDefault = resolveBootSaveNotice('none', true, false, sampleState);
    const persistedNoticeExplicit = resolveBootSaveNotice('none', true, false, sampleState, true);
    const expectedPersistedNotice: SaveNoticeView = {
      tone: 'warn',
      text: '⚠ 本地兽谱存档校验异常（原槽位已保护未覆盖），已安全开启新夜潜并仅保存局内进度',
    };
    expect(persistedNoticeDefault).toEqual(expectedPersistedNotice);
    expect(persistedNoticeExplicit).toEqual(expectedPersistedNotice);
    expect(persistedNoticeExplicit!.text).toContain('原槽位已保护未覆盖');
    expect(persistedNoticeExplicit!.text).not.toContain('临时记录');

    const tempNotice = resolveBootSaveNotice('none', true, false, sampleState, false);
    expect(tempNotice).toEqual({
      tone: 'warn',
      text: '⚠ 本地兽谱存档校验异常（原槽位已保护未覆盖），已安全以临时记录启程',
    });
    expect(tempNotice!.text).toContain('临时记录');

    // 2. End-to-end ExploreScene boot: corrupted & version_mismatch meta + empty run -> run.v1 IS persisted, notice is truthful (no 临时记录)
    const degradedMetaCases: readonly { readonly label: string; readonly raw: string }[] = [
      { label: 'corrupted_json', raw: '{corrupt-meta' },
      { label: 'future_version_mismatch', raw: JSON.stringify({ schemaVersion: 99, savedAt: 1 }) },
    ];
    for (const metaCase of degradedMetaCases) {
      for (const search of ['', '?resume=1']) {
        const env = installTestEnv(search);
        env.storage.set(META_STORAGE_KEY, metaCase.raw);
        const { scene, priv, uiContainer } = bootExploreScene();
        try {
          expect(priv.metaProtected, `${metaCase.label} (${search}): metaProtected`).toBe(true);
          expect(priv.persistMeta, `${metaCase.label} (${search}): persistMeta`).toBe(false);
          expect(priv.persistRun, `${metaCase.label} (${search}): persistRun`).toBe(true);
          expect(priv.runProtected, `${metaCase.label} (${search}): runProtected`).toBe(false);
          expect(env.storage.get(META_STORAGE_KEY)).toBe(metaCase.raw);

          // Newly started run IS actually persisted into RUN_STORAGE_KEY
          const savedRun = loadRunSave();
          expect(savedRun.status, `${metaCase.label} (${search}): run persisted`).toBe('ok');
          if (savedRun.status === 'ok') {
            expect(stateHash(savedRun.data.state)).toBe(stateHash(priv.runState!));
          }

          // Truthful notice: meta protected + run-only progress saved, NO '临时记录'!
          expect(priv.saveNotice, `${metaCase.label} (${search}): saveNotice`).toEqual(
            expectedPersistedNotice,
          );
          expect(priv.saveNotice!.text).not.toContain('临时记录');

          scene.create();
          expect(priv.currentVm.saveNotice).toEqual(expectedPersistedNotice);
          expect(priv.currentVm.saveStatusLabel).toBe('⚠ 存档异常');
          expect(uiContainer.textContent).toContain('仅保存局内进度');
          expect(uiContainer.textContent).not.toContain('临时记录');

          // Manual save persists run while keeping degraded meta slot untouched
          priv.flushSaveManually();
          expect(priv.saveNotice?.tone).toBe('warn');
          expect(priv.saveNotice?.text).toContain('局内进度已保存');
          expect(priv.saveNotice?.text).toContain('原异常兽谱槽位保持未覆盖');
          expect(env.storage.get(META_STORAGE_KEY)).toBe(metaCase.raw);
        } finally {
          scene.dispose();
          env.restore();
          activeEnv = null;
        }
      }
    }
  });
});

describe('R23 [P2-1]: ExploreScene.flushSaveManually truthful notice & clean settled clear when persistRun && !persistMeta && !metaProtected', () => {
  it('settled ?fresh=1&resume=1 manual save clears RUN_STORAGE_KEY without falsely flipping saveWriteFailed=true', () => {
    for (const terminalPhase of ['victory', 'gameover'] as const) {
      const env = installTestEnv('?fresh=1&resume=1');
      const existingMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(
        saveMetaProgress(existingMeta, undefined, undefined, { content: CONTENT_PACK }).ok,
      ).toBe(true);
      const rawMetaBefore = env.storage.get(META_STORAGE_KEY)!;

      const resumedRun = createRun(94201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(resumedRun).ok).toBe(true);

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(false);
        expect(priv.metaProtected).toBe(false);
        expect(stateHash(priv.runState!)).toBe(stateHash(resumedRun));

        priv.runState = { ...priv.runState!, phase: terminalPhase };
        priv.flushSaveManually();
        expect(priv.saveWriteFailed, `${terminalPhase}: saveWriteFailed must remain false`).toBe(
          false,
        );
        expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(rawMetaBefore);
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: '本局已结算（局内存档已清理，兽谱未覆写）',
        });
        expect(priv.saveNotice!.text).not.toContain('配额已满');
        expect(priv.saveNotice!.text).not.toContain('本地存储不可用');
        expect(priv.currentVm.saveStatusLabel).not.toBe('⚠ 存储异常');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('mid-run ?fresh=1&resume=1 manual save truthfully reports run-only persistence (兽谱未覆写) without claiming meta persistence', () => {
    const env = installTestEnv('?fresh=1&resume=1');
    const existingMeta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(existingMeta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );
    const rawMetaBefore = env.storage.get(META_STORAGE_KEY)!;

    const resumedRun = createRun(94205, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(resumedRun).ok).toBe(true);

    const { scene, priv } = bootExploreScene();
    try {
      expect(priv.persistRun).toBe(true);
      expect(priv.persistMeta).toBe(false);
      expect(priv.metaProtected).toBe(false);
      expect(priv.saveWriteFailed).toBe(false);

      priv.flushSaveManually();
      expect(priv.saveWriteFailed).toBe(false);
      expect(priv.saveNotice).toEqual({
        tone: 'saved',
        text: `✓ 仅保存局内进度 · 第 ${resumedRun.floor}/${resumedRun.maxFloors} 层 步数 ${resumedRun.stats.stepsTaken}（兽谱未覆写）`,
      });
      expect(priv.saveNotice!.text).not.toMatch(/（兽谱 \d+\/\d+）/);
      expect(env.storage.get(META_STORAGE_KEY)).toBe(rawMetaBefore);
      expect(loadRunSave().status).toBe('ok');
    } finally {
      scene.dispose();
      env.restore();
      activeEnv = null;
    }
  });

  it('handles storage_unavailable meta (with working run slot) mid-run & settled manual saves cleanly, and preserves metaProtected settled warning', () => {
    // 1. META_STORAGE_KEY throws on getItem (storage_unavailable), RUN_STORAGE_KEY healthy (both standard run & empty run)
    for (const seedRun of [true, false] as const) {
      const env = installTestEnv('');
      if (seedRun) {
        const standardRun = createRun(94202, {
          starterParty: [{ speciesId: 'echo_eave' }],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(standardRun).ok).toBe(true);
      }
      env.throwOnGetKeys.add(META_STORAGE_KEY);

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistRun, `seedRun=${String(seedRun)}: persistRun`).toBe(true);
        expect(priv.persistMeta, `seedRun=${String(seedRun)}: persistMeta`).toBe(false);
        expect(priv.metaProtected, `seedRun=${String(seedRun)}: metaProtected`).toBe(false);
        expect(priv.saveWriteFailed, `seedRun=${String(seedRun)}: initial saveWriteFailed`).toBe(
          false,
        );

        // Mid-run manual save
        priv.flushSaveManually();
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: `✓ 仅保存局内进度 · 第 ${priv.runState!.floor}/${priv.runState!.maxFloors} 层 步数 ${priv.runState!.stats.stepsTaken}（兽谱未覆写）`,
        });
        expect(priv.saveNotice!.text).not.toMatch(/（兽谱 \d+\/\d+）/);

        // Settled manual save
        priv.runState = { ...priv.runState!, phase: 'gameover' };
        priv.flushSaveManually();
        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
        expect(priv.saveNotice).toEqual({
          tone: 'saved',
          text: '本局已结算（局内存档已清理，兽谱未覆写）',
        });
        expect(priv.currentVm.saveStatusLabel).not.toBe('⚠ 存储异常');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Regression: corrupted meta (metaProtected === true) settled manual save preserves warn notice & saveWriteFailed=false
    {
      const env = installTestEnv('');
      const badMeta = '{corrupt-meta';
      env.storage.set(META_STORAGE_KEY, badMeta);
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProtected).toBe(true);
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(false);

        priv.runState = { ...priv.runState!, phase: 'victory' };
        priv.flushSaveManually();
        expect(priv.saveWriteFailed).toBe(false);
        expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(badMeta);
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: '本局已结算（原异常兽谱槽位保持未覆盖）',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('reports storage failure (saveWriteFailed=true, ⚠ 存储异常) on terminal flushSaveManually when removeItem(RUN_STORAGE_KEY) throws across !persistMeta and normal modes', () => {
    const scenarios: readonly {
      readonly label: string;
      readonly search: string;
      readonly setup: (env: TestEnv) => void;
      readonly expectedPersistMeta: boolean;
      readonly expectedMetaProtected: boolean;
    }[] = [
      {
        label: 'fresh_resume',
        search: '?fresh=1&resume=1',
        setup: (e) => {
          const meta = createDefaultMetaProgress(CONTENT_PACK);
          expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
            true,
          );
          const run = createRun(94301, {
            starterParty: [{ speciesId: 'echo_eave' }],
            maxFloors: 5,
            content: CONTENT_PACK,
          });
          expect(saveRunState(run).ok).toBe(true);
        },
        expectedPersistMeta: false,
        expectedMetaProtected: false,
      },
      {
        label: 'meta_storage_unavailable',
        search: '',
        setup: (e) => {
          const run = createRun(94302, {
            starterParty: [{ speciesId: 'echo_eave' }],
            maxFloors: 5,
            content: CONTENT_PACK,
          });
          expect(saveRunState(run).ok).toBe(true);
          e.throwOnGetKeys.add(META_STORAGE_KEY);
        },
        expectedPersistMeta: false,
        expectedMetaProtected: false,
      },
      {
        label: 'meta_protected_corrupted',
        search: '',
        setup: (e) => {
          e.storage.set(META_STORAGE_KEY, '{corrupt-meta');
        },
        expectedPersistMeta: false,
        expectedMetaProtected: true,
      },
      {
        label: 'normal_persist_both',
        search: '',
        setup: () => {
          const meta = createDefaultMetaProgress(CONTENT_PACK);
          expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
            true,
          );
        },
        expectedPersistMeta: true,
        expectedMetaProtected: false,
      },
    ];

    for (const sc of scenarios) {
      const env = installTestEnv(sc.search);
      sc.setup(env);
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistRun, `${sc.label}: persistRun`).toBe(true);
        expect(priv.persistMeta, `${sc.label}: persistMeta`).toBe(sc.expectedPersistMeta);
        expect(priv.metaProtected, `${sc.label}: metaProtected`).toBe(sc.expectedMetaProtected);
        const rawRunBefore = env.storage.get(RUN_STORAGE_KEY)!;
        expect(rawRunBefore, `${sc.label}: run exists before terminal flush`).toBeTruthy();

        env.throwOnRemoveKeys.add(RUN_STORAGE_KEY);
        priv.runState = { ...priv.runState!, phase: 'gameover' };
        priv.flushSaveManually();

        expect(priv.saveWriteFailed, `${sc.label}: saveWriteFailed must be true`).toBe(true);
        expect(priv.saveNotice, `${sc.label}: warn storage failure notice`).toEqual({
          tone: 'warn',
          text: '⚠ 本地存储不可用或配额已满，当前进度仅保留于内存',
        });
        expect(priv.saveNotice!.text).not.toContain('局内存档已清理');
        expect(priv.currentVm.saveStatusLabel, `${sc.label}: saveStatusLabel`).toBe('⚠ 存储异常');
        expect(env.storage.get(RUN_STORAGE_KEY), `${sc.label}: run remains intact`).toBe(
          rawRunBefore,
        );
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('keeps saveWriteFailed=true and ⚠ 存储异常 on terminal flushSaveManually when localStorage is completely unavailable (both_throw)', () => {
    for (const terminalPhase of ['victory', 'gameover'] as const) {
      const env = installTestEnv('');
      Object.defineProperty(globalThis.window, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: sandboxed window.localStorage');
        },
      });
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: sandboxed globalThis.localStorage');
        },
      });

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistRun).toBe(true);
        expect(priv.persistMeta).toBe(false);
        expect(priv.saveWriteFailed).toBe(true);

        priv.runState = { ...priv.runState!, phase: terminalPhase };
        priv.flushSaveManually();

        expect(priv.saveWriteFailed, `${terminalPhase}: saveWriteFailed stays true`).toBe(true);
        expect(priv.currentVm.saveStatusLabel, `${terminalPhase}: saveStatusLabel`).toBe(
          '⚠ 存储异常',
        );
        expect(priv.saveNotice, `${terminalPhase}: truthful storage-unavailable notice`).toEqual({
          tone: 'warn',
          text: '⚠ 本地存储不可用或配额已满，当前进度仅保留于内存',
        });
        expect(priv.saveNotice!.tone).not.toBe('saved');
        expect(priv.saveNotice!.text).not.toContain('局内存档已清理');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });
});
