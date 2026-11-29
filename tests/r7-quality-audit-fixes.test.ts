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
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { MOTION_MODE_STORAGE_KEY } from '../src/scenes/sceneHelpers';
import { createRun, stateHash, step } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public readonly scrollCalls: Array<Record<string, unknown>> = [];
  private readonly classes = new Set<string>();

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.className = [...this.classes].join(' ');
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.className = [...this.classes].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.className = [...this.classes].join(' ');
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  focus(): void {}
  blur(): void {}
  getContext(): null {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
  }
  scrollIntoView(arg?: Record<string, unknown>): void {
    this.scrollCalls.push(arg ?? {});
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  click(): void {
    for (const fn of [...(this.listeners.get('click') ?? [])]) {
      fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }
  findAll(pred: (el: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

describe('R7 Quality Audit Regression Fixes (Verified Genuine Bugs)', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
  ] as const;

  function installFakeEnv(opts: {
    matchMediaImpl: (query: string) => unknown;
    search?: string;
    storage?: StorageLike & { readonly map: Map<string, string> };
  }) {
    for (const key of globalKeys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const storage = opts.storage ?? createMemoryStorage();
    const body = new FakeEl('body');
    const winListeners: Array<{ type: string; listener: unknown }> = [];
    const docListeners: Array<{ type: string; listener: unknown }> = [];
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body,
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: (type: string, listener: unknown) => {
        docListeners.push({ type, listener });
      },
      removeEventListener: (type: string, listener: unknown) => {
        const idx = docListeners.findIndex((e) => e.type === type && e.listener === listener);
        if (idx >= 0) docListeners.splice(idx, 1);
      },
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: opts.search ?? '' },
      matchMedia: opts.matchMediaImpl,
      localStorage: storage,
      addEventListener: (type: string, listener: unknown) => {
        winListeners.push({ type, listener });
      },
      removeEventListener: (type: string, listener: unknown) => {
        const idx = winListeners.findIndex((e) => e.type === type && e.listener === listener);
        if (idx >= 0) winListeners.splice(idx, 1);
      },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', FakeEl);
    setGlobal('HTMLButtonElement', FakeEl);
    setGlobal('HTMLCanvasElement', FakeEl);
    setGlobal('Element', FakeEl);
    setGlobal('Node', FakeEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    setGlobal('localStorage', storage);
    return { storage, winListeners, docListeners, fakeWindow, fakeDocument };
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  // ---------------------------------------------------------------------------
  // Bug 1: Unguarded window.matchMedia() returning null or throwing
  // ---------------------------------------------------------------------------
  it('[R7-Bug1] ExploreScene constructor, create(), dispose(), and codexModal guide locate never crash or leak when matchMedia returns null or throws', () => {
    for (const matchMediaImpl of [
      () => null,
      () => {
        throw new Error('SecurityError: matchMedia blocked');
      },
      () => ({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener() {
          throw new Error('Legacy MQL addEventListener unsupported');
        },
        removeEventListener() {
          throw new Error('Legacy MQL removeEventListener unsupported');
        },
      }),
      () => ({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener() {},
        removeEventListener() {
          throw new Error('Legacy MQL removeEventListener threw on teardown');
        },
      }),
    ]) {
      const env = installFakeEnv({ matchMediaImpl, search: '?seed=11' });
      const uiContainer = new FakeEl('div');

      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      });
      expect(() => scene.create()).not.toThrow();
      expect(uiContainer.children.length).toBeGreaterThan(0);

      // Clean dispose tears down all overlays, motion classes, and window/document listeners
      expect(() => scene.dispose()).not.toThrow();
      expect(uiContainer.children.length).toBe(0);
      expect(uiContainer.classList.contains('nc-motion--full')).toBe(false);
      expect(uiContainer.classList.contains('nc-motion--reduced')).toBe(false);
      expect(env.winListeners.length).toBe(0);
      expect(env.docListeners.length).toBe(0);

      // Standalone codexModal guide locate click also never throws
      const codexHost = new FakeEl('div');
      const codex = mountCodexModal(codexHost as unknown as HTMLElement);
      const run = createRun(42, {
        starterParty: [{ speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      codex.open(vm.codex);
      const locateBtn = codexHost.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('定位'),
      )[0];
      expect(locateBtn).toBeDefined();
      expect(() => locateBtn?.click()).not.toThrow();
      codex.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // Bug 2: Two-way motion toggle parity (OS reduce + full, OS full + reduced)
  // ---------------------------------------------------------------------------
  it('[R7-Bug2] motion toggle syncs container classes across HUD & sibling modals, overrides OS reduce CSS, and aligns Codex scrollIntoView in both directions', () => {
    // 2a. OS prefers-reduced-motion: reduce + storedMotionMode='full' -> Codex scrollIntoView MUST be 'smooth'
    {
      const storage = createMemoryStorage();
      storage.setItem(MOTION_MODE_STORAGE_KEY, 'full');
      installFakeEnv({
        storage,
        matchMediaImpl: (q: string) => ({
          matches: q.includes('prefers-reduced-motion: reduce'),
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }),
      });
      const host = new FakeEl('div');
      const codex = mountCodexModal(host as unknown as HTMLElement);
      const vm = projectRunStateToViewModel(
        createRun(42, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK }),
        { content: CONTENT_PACK },
      );
      codex.open(vm.codex);
      const locateBtn = host.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('定位'),
      )[0];
      locateBtn?.click();
      const scrolledCard = host.findAll((n) => n.scrollCalls.length > 0)[0];
      expect(scrolledCard).toBeDefined();
      expect(scrolledCard?.scrollCalls[0]?.['behavior']).toBe('smooth');
      codex.destroy();
    }

    // 2b. OS normal + storedMotionMode='reduced' -> Codex scrollIntoView MUST be 'auto'
    {
      const storage = createMemoryStorage();
      storage.setItem(MOTION_MODE_STORAGE_KEY, 'reduced');
      installFakeEnv({
        storage,
        matchMediaImpl: () => ({
          matches: false,
          media: '',
          addEventListener() {},
          removeEventListener() {},
        }),
      });
      const host = new FakeEl('div');
      const codex = mountCodexModal(host as unknown as HTMLElement);
      const vm = projectRunStateToViewModel(
        createRun(42, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK }),
        { content: CONTENT_PACK },
      );
      codex.open(vm.codex);
      const locateBtn = host.findAll(
        (n) => n.tagName === 'BUTTON' && n.textContent.includes('定位'),
      )[0];
      locateBtn?.click();
      const scrolledCard = host.findAll((n) => n.scrollCalls.length > 0)[0];
      expect(scrolledCard).toBeDefined();
      expect(scrolledCard?.scrollCalls[0]?.['behavior']).toBe('auto');
      codex.destroy();
    }

    // 2c. ExploreScene toggles nc-motion--reduced / nc-motion--full on uiContainer and cleans up on dispose()
    {
      const storage = createMemoryStorage();
      installFakeEnv({
        storage,
        search: '?seed=11',
        matchMediaImpl: (q: string) => ({
          matches: q.includes('prefers-reduced-motion: reduce'),
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }),
      });
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      });
      scene.create();
      expect(uiContainer.classList.contains('nc-motion--full')).toBe(true);
      expect(uiContainer.classList.contains('nc-motion--reduced')).toBe(false);

      // Click the motion toggle button to switch to reduced, then back to full
      const motionBtn = uiContainer.findAll((n) => n.className.includes('nc-motion-btn'))[0];
      expect(motionBtn).toBeDefined();
      motionBtn?.click();
      expect(uiContainer.classList.contains('nc-motion--reduced')).toBe(true);
      expect(uiContainer.classList.contains('nc-motion--full')).toBe(false);
      motionBtn?.click();
      expect(uiContainer.classList.contains('nc-motion--full')).toBe(true);
      expect(uiContainer.classList.contains('nc-motion--reduced')).toBe(false);

      scene.dispose();
      expect(uiContainer.classList.contains('nc-motion--full')).toBe(false);
      expect(uiContainer.classList.contains('nc-motion--reduced')).toBe(false);
    }

    // 2d. CSS @media (prefers-reduced-motion: reduce) yields to .nc-motion--full,
    //     and .nc-motion--reduced covers sibling modals + HP/shield/binding bars
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const rmMatch = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(rmMatch).not.toBeNull();
    const rmBlock = rmMatch?.[1] ?? '';
    expect(rmBlock).toContain(':not(.nc-motion--full) >');
    expect(rmBlock).toContain('.nc-pact-replace-slot:focus-visible:not(:disabled)');
    expect(css).toContain('.nc-motion--reduced .nc-pact-replace-slot:focus-visible:not(:disabled)');
    expect(css).toContain('.nc-motion--reduced .nc-codex-modal');
    expect(css).toContain('.nc-motion--reduced .nc-settlement-card');
    expect(css).toContain('.nc-motion--reduced .nc-shrine-card');
    expect(css).toContain('.nc-motion--reduced .nc-pact-replace-card');
    expect(css).toContain('.nc-motion--reduced .nc-bar-hp');
    expect(css).toContain('.nc-motion--reduced .nc-binding-meter-fill');
  });

  // ---------------------------------------------------------------------------
  // Bug 3: Garbled "灰者滑移" copy & stale full-party pact tooltip in hud.ts
  // ---------------------------------------------------------------------------
  it('[R7-Bug3] HUD motion tooltip has zero garbled "灰者" text and full-party pact tooltip accurately describes slot selection', () => {
    installFakeEnv({
      matchMediaImpl: () => ({
        matches: false,
        media: '',
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const host = new FakeEl('div');
    const hud = mountHud(host as unknown as HTMLElement, {
      onAttemptPact: () => {},
    });
    const run = createRun(42, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    // Reduced-mode tooltip (both OS auto and manual) must not contain garbled "灰者"
    hud.update(vm, { isPreview: false, motionMode: 'reduced', osReducedMotion: true });
    const motionBtn = host.findAll((n) => n.className.includes('nc-motion-btn'))[0];
    expect(motionBtn?.title).not.toContain('灰者');
    expect(motionBtn?.title).toContain('游荡异兽滑移');

    hud.update(vm, { isPreview: false, motionMode: 'reduced', osReducedMotion: false });
    expect(motionBtn?.title).not.toContain('灰者');
    expect(motionBtn?.title).toContain('游荡异兽滑移');

    // Full-party 3/3 battle pact tooltip must NOT say stale "自动替换"
    const battleVm = {
      ...vm,
      phase: 'battle' as const,
      battle: {
        turn: 1,
        isBoss: false,
        canFlee: true,
        fleeHostilityDelta: 10,
        pactAttemptsRemaining: 3,
        maxPactAttempts: 3,
        activeAllyIndex: 0,
        allies: vm.party,
        foes: [
          {
            instanceId: 'enemy_1',
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            side: 'foe' as const,
            element: 'metal' as const,
            clan: 'echo' as const,
            row: 'front' as const,
            isBoss: false,
            hostility: 0,
            hp: 40,
            maxHp: 80,
            shield: 0,
            atk: 12,
            def: 10,
            spd: 14,
            charge: 0,
            maxCharge: 3,
            weakness: 2,
            statuses: [],
            affixes: [],
            isActive: true,
            isFainted: false,
          },
        ],
        activeSkills: [],
        recentEvents: [],
        binding: {
          targetInstanceId: 'enemy_1',
          targetSpeciesId: 'echo_eave',
          targetName: '檐鸣兽',
          chancePct: 55,
          breakdown: {
            basePct: 35,
            weaknessBonusPct: 16,
            sameClanCount: 1,
            sameClanBonusPct: 4,
            hostilityPenaltyPct: 0,
          },
          bondConditionLabel: null,
          conditionMet: true,
        },
        turnOrder: [],
      },
    };
    hud.update(battleVm, { isPreview: false, motionMode: 'full', osReducedMotion: false });
    const pactBtn = host.findAll(
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('[P] 结契'),
    )[0];
    expect(pactBtn).toBeDefined();
    expect(pactBtn?.title).not.toContain('自动替换');
    expect(pactBtn?.title).toContain('槽位');

    hud.destroy();
  });

  // ---------------------------------------------------------------------------
  // Bug 4: Tampered hash-valid saves with MAX_SAFE_INTEGER or whitespace IDs
  // ---------------------------------------------------------------------------
  it('[R7-Bug4] loadRunSave rejects tampered hash-valid saves with MAX_SAFE_INTEGER counters/stats or whitespace-only IDs so step() can never self-corrupt saves', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });

    const makeTampered = (mutate: (s: ReturnType<typeof structuredClone<typeof base>>) => void) => {
      const storage = createMemoryStorage();
      const clone = structuredClone(base);
      mutate(clone);
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1_700_000_000_000,
          stateHash: stateHash(clone),
          state: clone,
        }),
      );
      return loadRunSave(storage);
    };

    // tick = Number.MAX_SAFE_INTEGER -> next step() would overflow to unsafe 9007199254740992
    const rTick = makeTampered((s) => {
      (s as { tick: number }).tick = Number.MAX_SAFE_INTEGER;
    });
    expect(rTick.status).toBe('corrupted');

    // maxHp = Number.MAX_SAFE_INTEGER -> descend/scaling would overflow safe integer
    const rMaxHp = makeTampered((s) => {
      const m = s.party.members[0] as { maxHp: number; hp: number };
      m.maxHp = Number.MAX_SAFE_INTEGER;
      m.hp = 10;
    });
    expect(rMaxHp.status).toBe('corrupted');

    // whitespace-only uid / speciesId
    const rSpaceUid = makeTampered((s) => {
      (s.party.members[0] as { uid: string }).uid = '   ';
    });
    expect(rSpaceUid.status).toBe('corrupted');

    const rSpaceSpecies = makeTampered((s) => {
      (s.party.members[0] as { speciesId: string }).speciesId = '   ';
    });
    expect(rSpaceSpecies.status).toBe('corrupted');

    // Legitimate run with normal large seed & Date.now() timestamp still loads cleanly
    const validStorage = createMemoryStorage();
    const normalRun = step(
      createRun(0xdeadbeef, {
        starterParty: [{ speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      }),
      { type: 'wait' },
      CONTENT_PACK,
    );
    validStorage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1_795_000_000_000,
        stateHash: stateHash(normalRun),
        state: normalRun,
      }),
    );
    expect(loadRunSave(validStorage).status).toBe('ok');
  });
});
