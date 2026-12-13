/**
 * Stage 5.2B — Base Camp 3-Slot Switcher / Copy / Clear UI Tests
 *
 * Verifies:
 * 1. `mountBaseCampOverlay` renders a compact 3-slot switcher + copy + 2-step inline
 *    confirmation controls strictly inside `squadCol` when `view.saveSlots` & handlers
 *    are provided, while staying 100% hidden for legacy callers (zero DOM regression
 *    for `.nc-basecamp-slot` count and `chronicleBtn`/`codexBtn` adjacency).
 * 2. Safe 2-step inline confirmation (zero `window.confirm`), Escape/hide/slot-change
 *    disarming, preview-mode disabling, DOM-stub safety without `classList`, and zero
 *    leaked event listeners on `destroy()`.
 * 3. Full `ExploreScene` + `BaseCampOverlay` integration for slot switching (including
 *    resuming an active in-progress floor in another slot), copying, 2-step clearing,
 *    fail-closed warning notices, and zero-storage-read isolation under `?seed=`.
 * 4. Originality redline & `#fff`/`#ffffff` static cleanliness checks.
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
import {
  ACTIVE_SAVE_SLOT_KEY,
  SAVE_STORAGE_SOFT_WARN_CHARS,
  createSlotScopedStorage,
  getSlotStorageKeys,
  type SaveSlotId,
  type SaveSlotSummary,
  type SaveStorageUsageReport,
} from '../src/save/slots';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView, type BaseCampView } from '../src/ui/baseCampView';

type ListenerFn = (event?: Record<string, unknown>) => void;

class StubElement {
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
  public dataset: Record<string, string> = {};
  public style: Record<string, string> = {};
  public children: StubElement[] = [];
  public parentNode: StubElement | null = null;
  public isConnected = true;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<ListenerFn>>();

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: StubElement): StubElement {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') {
      this.id = String(value);
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set<ListenerFn>();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  public listenerCount(type?: string): number {
    if (type !== undefined) {
      return this.listeners.get(type)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  public click(): void {
    if (this.disabled) {
      return;
    }
    const fns = this.listeners.get('click');
    if (!fns) {
      return;
    }
    for (const fn of [...fns]) {
      fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }

  public contains(node: StubElement | null): boolean {
    if (node === null) return false;
    if (node === this) return true;
    for (const child of this.children) {
      if (child.contains(node)) return true;
    }
    return false;
  }

  public focus(): void {
    // no-op for headless tests
  }

  public getContext(): null {
    return null;
  }

  public hasClass(cls: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(cls);
  }

  public findAll(predicate: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findOne(predicate: (el: StubElement) => boolean): StubElement | null {
    return this.findAll(predicate)[0] ?? null;
  }

  public querySelectorAll(selector: string): StubElement[] {
    if (selector === 'button') {
      return this.findAll((el) => el.tagName === 'BUTTON');
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.findAll((el) => el.hasClass(cls));
    }
    return [];
  }

  public getAllText(): string {
    const parts: string[] = [];
    const visit = (node: StubElement): void => {
      if (node.textContent) parts.push(node.textContent);
      if (node.title) parts.push(node.title);
      const aria = node.getAttribute('aria-label');
      if (aria) parts.push(aria);
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return parts.join('\n');
  }
}

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];
  public failOnSetKey: string | null = null;

  public getItem(key: string): string | null {
    this.ops.push(`get:${key}`);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    if (this.failOnSetKey === key || this.failOnSetKey === '*') {
      throw new Error(`Simulated quota error on ${key}`);
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.ops.push(`remove:${key}`);
    this.store.delete(key);
  }
}

interface HeadlessEnv {
  readonly root: StubElement;
  readonly bodyDialogs: StubElement[];
  readonly storage: MemoryStorage;
  readonly windowListeners: Map<string, Set<ListenerFn>>;
  readonly dispatchWindowKeyDown: (key: string, code?: string) => { prevented: boolean };
  readonly restore: () => void;
}

function installHeadlessEnv(search = ''): HeadlessEnv {
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;

  const root = new StubElement('div');
  const bodyDialogs: StubElement[] = [];
  const storage = new MemoryStorage();
  const windowListeners = new Map<string, Set<ListenerFn>>();

  const stubDocument = {
    activeElement: null as StubElement | null,
    visibilityState: 'visible',
    createElement: (tag: string) => new StubElement(tag),
    querySelectorAll: (selector: string): StubElement[] => {
      if (selector === '[role="dialog"]') {
        return [
          ...root.findAll((el) => el.getAttribute('role') === 'dialog'),
          ...bodyDialogs.filter((el) => el.getAttribute('role') === 'dialog'),
        ];
      }
      return [];
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const stubWindow = {
    location: { search },
    localStorage: storage,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: ListenerFn) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set<ListenerFn>();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: ListenerFn) => {
      windowListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };

  (globalThis as Record<string, unknown>).document = stubDocument;
  (globalThis as Record<string, unknown>).window = stubWindow;
  (globalThis as Record<string, unknown>).localStorage = storage;

  return {
    root,
    bodyDialogs,
    storage,
    windowListeners,
    dispatchWindowKeyDown(key: string, code = key) {
      let prevented = false;
      const fns = windowListeners.get('keydown');
      if (!fns) return { prevented };
      for (const fn of [...fns]) {
        fn({
          key,
          code,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          target: null,
          preventDefault() {
            prevented = true;
          },
          stopPropagation() {},
          stopImmediatePropagation() {},
        });
      }
      return { prevented };
    },
    restore() {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
      if (prevLocalStorage === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      }
    },
  };
}

function makeSlotSummary(
  slotId: SaveSlotId,
  overrides: Partial<SaveSlotSummary> = {},
): SaveSlotSummary {
  return {
    slotId,
    isActive: slotId === 0,
    status: 'empty',
    hasMeta: false,
    hasActiveRun: false,
    metaStatus: 'empty',
    runStatus: 'empty',
    pactedSpeciesCount: 0,
    totalSpeciesCount: CONTENT_PACK.species.length,
    bestFloor: 0,
    runsCompleted: 0,
    runsAttempted: 0,
    activeRunFloor: null,
    activeRunPhase: null,
    activeRunDifficultyId: null,
    lastSavedAt: null,
    ...overrides,
  };
}

const TEST_STARTER_PARTY = [
  { speciesId: 'echo_eave', level: 1 },
  { speciesId: 'corrode_moss', level: 1 },
  { speciesId: 'ember_candle', level: 1 },
] as const;

function makeTestMeta() {
  return mergeMetaFromRun(
    null,
    createRun(1, { starterParty: TEST_STARTER_PARTY, maxFloors: 5, content: CONTENT_PACK }),
    {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    },
  );
}

function makeBaseCampView(overrides: Partial<BaseCampView> = {}): BaseCampView {
  const meta = makeTestMeta();
  const base = buildLiveBaseCampView({ content: CONTENT_PACK, meta });
  return {
    ...base,
    ...overrides,
  };
}

function makeSceneHarness(env: HeadlessEnv): ExploreScene {
  const scene = new ExploreScene();
  const host = scene as unknown as Record<string, unknown>;
  host.cameras = { main: { width: 1280, height: 720, setBackgroundColor() {} } };
  host.scale = { width: 1280, height: 720, on() {}, off() {} };
  host.events = { once() {}, off() {} };
  host.add = {
    graphics: () => ({
      setDepth() { return this; },
      clear() { return this; },
      fillStyle() { return this; },
      fillRect() { return this; },
      lineStyle() { return this; },
      strokeRect() { return this; },
      destroy() {},
    }),
    image: () => ({
      setOrigin() { return this; },
      setDepth() { return this; },
      setDisplaySize() { return this; },
      setVisible() { return this; },
      destroy() {},
    }),
    container: () => ({
      setDepth() { return this; },
      setVisible() { return this; },
      add() { return this; },
      destroy() {},
    }),
  };
  host.audio = {
    playCue: vi.fn(),
    unlock: vi.fn(),
    isUnlocked: () => false,
    stopAllSfx: vi.fn(),
    stopAmbience: vi.fn(),
    setMuted: vi.fn(),
    isMuted: () => false,
    dispose: vi.fn(),
    destroy: vi.fn(),
  };
  host.vfx = {
    clear: vi.fn(),
    update: vi.fn(),
    destroy: vi.fn(),
  };
  host.bossStageDirector = {
    reset: vi.fn(),
    update: vi.fn(),
  };
  host.railSpriteCache = new Map();
  host.uiContainer = env.root;
  host.baseCampOverlay = mountBaseCampOverlay(env.root as unknown as HTMLElement, {
    onSwitchSaveSlot: (slotId: SaveSlotId) => {
      (scene as unknown as { handleBaseCampSwitchSaveSlot: (id: SaveSlotId) => void })
        .handleBaseCampSwitchSaveSlot(slotId);
    },
    onCopySaveSlot: (source: SaveSlotId, target: SaveSlotId, overwrite?: boolean) => {
      (
        scene as unknown as {
          handleBaseCampCopySaveSlot: (s: SaveSlotId, t: SaveSlotId, o?: boolean) => void;
        }
      ).handleBaseCampCopySaveSlot(source, target, overwrite);
    },
    onDeleteSaveSlot: (slotId: SaveSlotId) => {
      (scene as unknown as { handleBaseCampDeleteSaveSlot: (id: SaveSlotId) => void })
        .handleBaseCampDeleteSaveSlot(slotId);
    },
  });
  host.refreshViewModel = () => {
    const priv = scene as unknown as {
      baseCampOpen: boolean;
      isPreview: boolean;
      reducedMotion: boolean;
      baseCampOverlay: ReturnType<typeof mountBaseCampOverlay> | null;
      buildCurrentBaseCampView: () => BaseCampView;
    };
    if (priv.baseCampOpen) {
      priv.baseCampOverlay?.update(priv.buildCurrentBaseCampView(), {
        isPreview: priv.isPreview,
        reducedMotion: priv.reducedMotion,
      });
    } else {
      priv.baseCampOverlay?.update(null);
    }
  };
  host.prewarmFloorAssets = () => {};
  host.updateCameraAndCanvas = () => {};
  host.renderScene = () => {};
  host.syncHud = () => {};
  return scene;
}

describe('Stage 5.2B — Base Camp 3-Slot Switcher / Copy / Clear UI', () => {
  let activeEnv: HeadlessEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('stays hidden for legacy views without saveSlots/handlers and preserves .nc-basecamp-slot count and chronicle/codex adjacency', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onOpenChronicle: () => {},
      onOpenCodex: () => {},
      onStartRun: () => {},
    });

    ctrl.update(makeBaseCampView());

    const saveSlotsSec = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'));
    expect(saveSlotsSec).not.toBeNull();
    expect(saveSlotsSec!.hidden).toBe(true);
    expect(saveSlotsSec!.children.length).toBe(0);

    // Existing R28 contract: exactly 3 squad `.nc-basecamp-slot` elements
    expect(activeEnv.root.findAll((el) => el.hasClass('nc-basecamp-slot')).length).toBe(3);

    // Existing R53 contract: chronicleBtn and codexBtn remain strictly adjacent in headerRight
    const headerRight = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-header-right'));
    expect(headerRight).not.toBeNull();
    const chronicleIdx = headerRight!.children.findIndex((c) =>
      c.hasClass('nc-basecamp-chronicle-btn'),
    );
    const codexIdx = headerRight!.children.findIndex((c) => c.hasClass('nc-basecamp-codex-btn'));
    expect(chronicleIdx).toBeGreaterThanOrEqual(0);
    expect(codexIdx).toBeGreaterThanOrEqual(0);
    expect(Math.abs(chronicleIdx - codexIdx)).toBe(1);

    ctrl.destroy();
  });

  it('renders 3 slots, switches inactive slots, enforces 2-step inline confirmation for overwrite copy and delete, disarms on Escape/slot-change/hide, and cleans all listeners on destroy', () => {
    activeEnv = installHeadlessEnv();
    const onSwitchSaveSlot = vi.fn();
    const onCopySaveSlot = vi.fn();
    const onDeleteSaveSlot = vi.fn();

    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot,
      onCopySaveSlot,
      onDeleteSaveSlot,
    });

    const slots: SaveSlotSummary[] = [
      makeSlotSummary(0, {
        isActive: true,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 12,
        bestFloor: 3,
        runsCompleted: 2,
        runsAttempted: 5,
      }),
      makeSlotSummary(1, {
        isActive: false,
        status: 'empty',
      }),
      makeSlotSummary(2, {
        isActive: false,
        status: 'ok',
        hasMeta: true,
        hasActiveRun: true,
        metaStatus: 'ok',
        runStatus: 'ok',
        pactedSpeciesCount: 6,
        activeRunFloor: 2,
        activeRunPhase: 'explore',
      }),
    ];

    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveSlotNotice: { tone: 'info', text: '已切换至档位 1' },
      }),
    );

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    expect(section.hidden).toBe(false);
    const switchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(switchBtns.length).toBe(3);
    expect(switchBtns[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(switchBtns[1]!.getAttribute('aria-pressed')).toBe('false');
    expect(switchBtns[2]!.getAttribute('aria-pressed')).toBe('false');
    expect(switchBtns[0]!.getAllText()).toContain('档位 1');
    expect(switchBtns[1]!.getAllText()).toContain('空槽');
    expect(switchBtns[2]!.getAllText()).toContain('第2层局内');

    // Notice renders with status role
    const noticeEl = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(noticeEl).not.toBeNull();
    expect(noticeEl!.textContent).toContain('已切换至档位 1');

    // Clicking active slot 0 is a no-op
    switchBtns[0]!.click();
    expect(onSwitchSaveSlot).not.toHaveBeenCalled();

    // Clicking inactive slot 2 calls onSwitchSaveSlot(2)
    switchBtns[2]!.click();
    expect(onSwitchSaveSlot).toHaveBeenCalledWith(2);

    // Copy to EMPTY Slot 1 (target 1) fires directly in 1 click (overwrite=false)
    const copyToEmptyBtn = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '1',
    )!;
    expect(copyToEmptyBtn.disabled).toBe(false);
    copyToEmptyBtn.click();
    expect(onCopySaveSlot).toHaveBeenCalledTimes(1);
    expect(onCopySaveSlot).toHaveBeenCalledWith(0, 1, false);

    // Copy to OCCUPIED Slot 2 (target 2) requires 2-step inline confirm
    const copyToOccupiedBtn1 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    copyToOccupiedBtn1.click();
    expect(onCopySaveSlot).toHaveBeenCalledTimes(1); // armed only, NOT fired yet
    const copyToOccupiedBtnArmed = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    expect(copyToOccupiedBtnArmed.getAttribute('data-confirm-armed')).toBe('true');
    expect(copyToOccupiedBtnArmed.textContent).toContain('确认覆盖档位 3');

    // Escape disarms inline confirmation safely
    activeEnv.dispatchWindowKeyDown('Escape', 'Escape');
    const copyAfterEsc = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    expect(copyAfterEsc.getAttribute('data-confirm-armed')).toBeNull();

    // Arm again and click 2nd time -> fires with overwrite=true
    copyAfterEsc.click();
    const copyArmed2 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    copyArmed2.click();
    expect(onCopySaveSlot).toHaveBeenCalledTimes(2);
    expect(onCopySaveSlot).toHaveBeenLastCalledWith(0, 2, true);

    // Delete active Slot 0 requires 2-step inline confirm
    const deleteBtn1 = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    expect(deleteBtn1.disabled).toBe(false);
    deleteBtn1.click();
    expect(onDeleteSaveSlot).not.toHaveBeenCalled();
    const deleteBtnArmed = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    expect(deleteBtnArmed.getAttribute('data-confirm-armed')).toBe('true');
    expect(deleteBtnArmed.textContent).toContain('确认清空档位 1');

    // Hide overlay disarms delete confirmation so reopening cannot misfire
    ctrl.update(null);
    ctrl.update(makeBaseCampView({ saveSlots: slots, activeSaveSlotId: 0 }));
    const deleteAfterReopen = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    expect(deleteAfterReopen.getAttribute('data-confirm-armed')).toBeNull();

    // Arm and confirm delete -> fires onDeleteSaveSlot(0)
    deleteAfterReopen.click();
    const deleteArmedAgain = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    deleteArmedAgain.click();
    expect(onDeleteSaveSlot).toHaveBeenCalledTimes(1);
    expect(onDeleteSaveSlot).toHaveBeenCalledWith(0);

    // Corrupted active slot disables copy but ALLOWS 2-step delete recovery
    const corruptedSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'corrupted', metaStatus: 'corrupted' }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'version_mismatch', runStatus: 'version_mismatch' }),
    ];
    ctrl.update(makeBaseCampView({ saveSlots: corruptedSlots, activeSaveSlotId: 0 }));
    expect(
      section.findAll((el) => el.dataset.saveSlotAction === 'copy').every((btn) => btn.disabled),
    ).toBe(true);
    expect(section.findOne((el) => el.dataset.saveSlotAction === 'delete')!.disabled).toBe(false);
    expect(section.getAllText()).toContain('主档异常');
    expect(section.getAllText()).toContain('高版本锁');

    // Preview mode disables all slot controls
    ctrl.update(makeBaseCampView({ saveSlots: slots, activeSaveSlotId: 0 }), { isPreview: true });
    const allPreviewBtns = section.findAll((el) => el.tagName === 'BUTTON');
    expect(allPreviewBtns.length).toBeGreaterThan(0);
    expect(allPreviewBtns.every((btn) => btn.disabled)).toBe(true);

    // Track buttons before destroy and verify all listeners are removed
    const trackedButtons = section.findAll((el) => el.tagName === 'BUTTON');
    ctrl.destroy();
    for (const btn of trackedButtons) {
      expect(btn.listenerCount()).toBe(0);
    }
  });

  it('integrates ExploreScene + BaseCampOverlay end-to-end: copy, switch, 2-step delete, resume in-progress slot, warn on write failure, and stay zero-storage in ?seed= mode', () => {
    activeEnv = installHeadlessEnv('');

    // Seed Slot 0 with meta progress and lastRunSummary so it stays in Base Camp
    const slot0Meta = makeTestMeta();
    const enrichedSlot0Meta = {
      ...slot0Meta,
      runsAttempted: 3,
      runsCompleted: 1,
      bestFloor: 3,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 3,
        maxFloors: 5,
        battlesWon: 8,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(enrichedSlot0Meta, activeEnv.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    // Seed Slot 2 with an active in-progress run (after 1 step) so switching to Slot 2 resumes the run
    const slot2Storage = createSlotScopedStorage(activeEnv.storage, 2);
    let slot2Run = createRun(20260711, {
      starterParty: TEST_STARTER_PARTY,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    for (const dir of ['right', 'left', 'down', 'up'] as const) {
      const moved = step(slot2Run, { type: 'move', dir }, CONTENT_PACK);
      if (moved.stats.stepsTaken > slot2Run.stats.stepsTaken) {
        slot2Run = moved;
        break;
      }
    }
    expect(saveRunState(slot2Run, slot2Storage).ok).toBe(true);

    const scene = makeSceneHarness(activeEnv);
    const priv = scene as unknown as {
      activeSaveSlotId: SaveSlotId;
      baseCampOpen: boolean;
      openBaseCampOnCreate: boolean;
      persistRun: boolean;
      persistMeta: boolean;
      isPreview: boolean;
      isIsolatedBootMode: boolean;
      runState: ReturnType<typeof createRun> | null;
      reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
      buildCurrentBaseCampView: () => BaseCampView;
      refreshViewModel: () => void;
    };
    priv.activeSaveSlotId = 0;
    priv.persistRun = true;
    priv.persistMeta = true;
    priv.isPreview = false;
    priv.isIsolatedBootMode = false;
    priv.reloadActiveSaveSlotFromStorage({ stayInBaseCampWhenFresh: true });
    priv.refreshViewModel();

    expect(priv.baseCampOpen).toBe(true);
    expect(scene.getActiveSaveSlotId()).toBe(0);

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    expect(section.hidden).toBe(false);

    // 1. Copy Slot 0 -> empty Slot 1 via UI button
    const copyToSlot1 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '1',
    )!;
    copyToSlot1.click();
    const slot1Keys = getSlotStorageKeys(1);
    expect(activeEnv.storage.store.has(slot1Keys.metaKey)).toBe(true);
    expect(section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!.textContent).toContain(
      '已复制档位 1 至档位 2',
    );

    // 2. Switch from Slot 0 -> Slot 1 via UI button
    const switchSlot1 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '1',
    )!;
    switchSlot1.click();
    expect(scene.getActiveSaveSlotId()).toBe(1);
    expect(activeEnv.storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
    expect(priv.baseCampOpen).toBe(true);
    expect(section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!.textContent).toContain(
      '已切换至档位 2',
    );

    // 3. 2-step delete active Slot 1 -> stays in Base Camp on empty Slot 1 with zero ghost re-save
    section.findOne((el) => el.dataset.saveSlotAction === 'delete')!.click();
    expect(activeEnv.storage.store.has(slot1Keys.metaKey)).toBe(true);
    section.findOne((el) => el.dataset.saveSlotAction === 'delete')!.click();
    expect(activeEnv.storage.store.has(slot1Keys.metaKey)).toBe(false);
    expect(activeEnv.storage.store.has(slot1Keys.runKey)).toBe(false);
    expect(scene.getActiveSaveSlotId()).toBe(1);
    expect(priv.baseCampOpen).toBe(true);
    expect(section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!.textContent).toContain(
      '已清空档位 2',
    );

    // 4. Fail-closed warning notice when storage throws on active-slot pointer write
    activeEnv.storage.failOnSetKey = ACTIVE_SAVE_SLOT_KEY;
    section
      .findOne((el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '2')!
      .click();
    expect(scene.getActiveSaveSlotId()).toBe(1);
    expect(priv.baseCampOpen).toBe(true);
    const warnNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!;
    expect(warnNotice.hasClass('nc-basecamp-saveslots-notice--warn')).toBe(true);
    activeEnv.storage.failOnSetKey = null;

    // 5. Switch from Base Camp (Slot 1) -> Slot 2 (has active run) -> closes Base Camp & resumes Slot 2 run
    section
      .findOne((el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '2')!
      .click();
    expect(scene.getActiveSaveSlotId()).toBe(2);
    expect(priv.baseCampOpen).toBe(false);
    expect(priv.runState?.seed).toBe(20260711);

    // 6. Isolated ?seed= mode omits saveSlots completely and touches zero save keys
    activeEnv.storage.ops.length = 0;
    priv.isIsolatedBootMode = true;
    const isolatedView = priv.buildCurrentBaseCampView();
    expect(isolatedView.saveSlots).toBeUndefined();
    expect(activeEnv.storage.ops.filter((op) => op.includes('nightcodex.')).length).toBe(0);

    // Clean up overlay
    (scene as unknown as { baseCampOverlay: ReturnType<typeof mountBaseCampOverlay> }).baseCampOverlay.destroy();
    expect(activeEnv.storage.store.has(META_STORAGE_KEY)).toBe(true);
    expect(activeEnv.storage.store.has(RUN_STORAGE_KEY)).toBe(false);
  });

  it('[Stage 5.2B R1 Audit #1..#3] yields Escape to document-level dialogs, caches listSaveSlots across idle refreshes, and clears stale baseCampSaveSlotNotice on hub edits/close', () => {
    activeEnv = installHeadlessEnv('');

    // --- Finding #1 (P1): Escape must NOT be intercepted when a higher dialog lives outside container ---
    const onDelete = vi.fn();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onDeleteSaveSlot: onDelete,
    });
    const occupiedSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'ok', hasMeta: true, metaStatus: 'ok' }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'empty' }),
    ];
    ctrl.update(makeBaseCampView({ saveSlots: occupiedSlots, activeSaveSlotId: 0 }));
    const sec = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    sec.findOne((el) => el.dataset.saveSlotAction === 'delete')!.click();
    expect(
      sec.findOne((el) => el.dataset.saveSlotAction === 'delete')!.getAttribute('data-confirm-armed'),
    ).toBe('true');

    // Mount a visible higher dialog directly on document (outside container)
    const externalDialog = new StubElement('section');
    externalDialog.setAttribute('role', 'dialog');
    externalDialog.hidden = false;
    activeEnv.bodyDialogs.push(externalDialog);

    const escRes = activeEnv.dispatchWindowKeyDown('Escape', 'Escape');
    expect(escRes.prevented).toBe(false);
    // Armed confirmation inside BaseCampOverlay must NOT have been touched while higher dialog owns Escape
    expect(
      sec.findOne((el) => el.dataset.saveSlotAction === 'delete')!.getAttribute('data-confirm-armed'),
    ).toBe('true');

    // Once external dialog hides, Escape disarms BaseCamp confirmation again
    externalDialog.hidden = true;
    const escRes2 = activeEnv.dispatchWindowKeyDown('Escape', 'Escape');
    expect(escRes2.prevented).toBe(true);
    expect(
      sec.findOne((el) => el.dataset.saveSlotAction === 'delete')!.getAttribute('data-confirm-armed'),
    ).toBeNull();
    ctrl.destroy();
    activeEnv.bodyDialogs.length = 0;

    // --- Finding #2 (P1) & #3 (P2): Cached listSaveSlots on idle refresh + stale notice cleanup ---
    const meta = {
      ...makeTestMeta(),
      runsAttempted: 2,
      runsCompleted: 1,
      bestFloor: 2,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 5,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(meta, activeEnv.storage, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );
    const scene = makeSceneHarness(activeEnv);
    const priv = scene as unknown as {
      activeSaveSlotId: SaveSlotId;
      baseCampOpen: boolean;
      persistRun: boolean;
      persistMeta: boolean;
      isPreview: boolean;
      isIsolatedBootMode: boolean;
      reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
      buildCurrentBaseCampView: () => BaseCampView;
      refreshViewModel: () => void;
      persistHubMetaIfAllowed: (nextMeta: typeof meta) => void;
      handleBaseCampCopySaveSlot: (s: SaveSlotId, t: SaveSlotId, o?: boolean) => void;
      baseCampSaveSlotNotice: { readonly tone: 'info' | 'warn'; readonly text: string } | null;
      baseCampOverlay: ReturnType<typeof mountBaseCampOverlay>;
    };
    priv.activeSaveSlotId = 0;
    priv.persistRun = true;
    priv.persistMeta = true;
    priv.isPreview = false;
    priv.isIsolatedBootMode = false;
    priv.reloadActiveSaveSlotFromStorage({ stayInBaseCampWhenFresh: true });
    expect(priv.baseCampOpen).toBe(true);

    // Calling buildCurrentBaseCampView / refreshViewModel 5 times with NO storage mutation MUST do 0 extra slot reads!
    activeEnv.storage.ops.length = 0;
    for (let i = 0; i < 5; i += 1) {
      priv.refreshViewModel();
    }
    expect(
      activeEnv.storage.ops.filter((op) => op.startsWith('get:nightcodex.')).length,
      'idle refreshViewModel must reuse cached saveSlots without re-reading storage',
    ).toBe(0);

    // Performing a copy MUST invalidate the cache and show fresh Slot 1 status + info notice
    priv.handleBaseCampCopySaveSlot(0, 1, false);
    const afterCopyView = priv.buildCurrentBaseCampView();
    expect(afterCopyView.saveSlots?.find((s) => s.slotId === 1)?.status).toBe('ok');
    expect(afterCopyView.saveSlotNotice?.text).toContain('已复制档位 1 至档位 2');

    // Editing hub loadout (persistHubMetaIfAllowed) MUST clear stale baseCampSaveSlotNotice AND invalidate cache
    priv.persistHubMetaIfAllowed({ ...meta, selectedDifficultyId: 'standard' });
    expect(priv.baseCampSaveSlotNotice).toBeNull();
    activeEnv.storage.ops.length = 0;
    const afterEditView = priv.buildCurrentBaseCampView();
    expect(afterEditView.saveSlotNotice).toBeUndefined();
    expect(
      activeEnv.storage.ops.filter((op) => op.startsWith('get:nightcodex.')).length,
      'post-invalidation buildCurrentBaseCampView refreshes cache from storage once',
    ).toBeGreaterThan(0);

    // Background silent flush (visibility_hidden) recovering a failed Base Camp meta write MUST invalidate cachedBaseCampSaveSlots
    priv.baseCampOpen = true;
    const privSilent = scene as unknown as {
      metaWriteFailed: boolean;
      saveWriteFailed: boolean;
      metaProgress: typeof meta | null;
      flushSaveSilently: (ev?: 'visibility_hidden' | 'pagehide' | 'beforeunload' | 'dispose') => void;
    };
    // Populate cache first
    priv.refreshViewModel();
    expect(priv.buildCurrentBaseCampView().saveSlots?.find((s) => s.slotId === 0)?.runsCompleted).toBe(1);
    // Simulate a failed meta update (runsCompleted: 9) later flushed silently on Alt-Tab
    privSilent.metaProgress = { ...meta, runsAttempted: 9, runsCompleted: 9 };
    privSilent.metaWriteFailed = true;
    privSilent.saveWriteFailed = true;
    privSilent.flushSaveSilently('visibility_hidden');
    expect(privSilent.metaWriteFailed).toBe(false);
    expect(
      priv.buildCurrentBaseCampView().saveSlots?.find((s) => s.slotId === 0)?.runsCompleted,
      'flushSaveSilently recovery must invalidate cachedBaseCampSaveSlots',
    ).toBe(9);

    // Closing Base Camp (e.g. via teardown/dispose) MUST clear any active baseCampSaveSlotNotice
    priv.baseCampSaveSlotNotice = { tone: 'warn', text: '测试告警' };
    scene.dispose();
    expect(priv.baseCampSaveSlotNotice).toBeNull();
    expect(priv.baseCampOverlay).toBeNull();
  });

  it('[Stage 6.3] displays automatic inline recovery guidance when active slot is corrupted or version_mismatch, yields to explicit notices, and suppresses in preview', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: () => {},
      onCopySaveSlot: () => {},
      onDeleteSaveSlot: () => {},
    });

    const baseSlots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'ok', hasMeta: true, metaStatus: 'ok' }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'empty' }),
    ];
    // 1. Active slot corrupted & no explicit notice -> automatic warn recovery guidance!
    const corruptedSlots: readonly SaveSlotSummary[] = [
      { ...baseSlots[0]!, status: 'corrupted', metaStatus: 'corrupted', hasMeta: false },
      baseSlots[1]!,
      baseSlots[2]!,
    ];
    ctrl.update(
      makeBaseCampView({ saveSlots: corruptedSlots, activeSaveSlotId: 0 }),
      { isPreview: false, reducedMotion: true },
    );
    const corruptedNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(corruptedNotice).not.toBeNull();
    expect(corruptedNotice!.hasClass('nc-basecamp-saveslots-notice--warn')).toBe(true);
    expect(corruptedNotice!.textContent).toContain('数据异常');
    expect(corruptedNotice!.textContent).toContain('清空档位 1');

    // 2. Active slot version_mismatch -> version-protection guidance!
    const futureSlots: readonly SaveSlotSummary[] = [
      { ...baseSlots[0]!, status: 'version_mismatch', metaStatus: 'version_mismatch', hasMeta: false },
      baseSlots[1]!,
      baseSlots[2]!,
    ];
    ctrl.update(
      makeBaseCampView({ saveSlots: futureSlots, activeSaveSlotId: 0 }),
      { isPreview: false, reducedMotion: true },
    );
    const futureNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(futureNotice).not.toBeNull();
    expect(futureNotice!.hasClass('nc-basecamp-saveslots-notice--warn')).toBe(true);
    expect(futureNotice!.textContent).toContain('高版本存档');
    expect(futureNotice!.textContent).toContain('升级版本');

    // 3. Explicit saveSlotNotice takes precedence over fallback health guidance
    ctrl.update(
      makeBaseCampView({
        saveSlots: corruptedSlots,
        activeSaveSlotId: 0,
        saveSlotNotice: { tone: 'info', text: '自定义提示优先展示' },
      }),
      { isPreview: false, reducedMotion: true },
    );
    const explicitNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(explicitNotice?.textContent).toBe('自定义提示优先展示');

    // 4. Preview mode suppresses fallback health guidance
    ctrl.update(
      makeBaseCampView({ saveSlots: corruptedSlots, activeSaveSlotId: 0 }),
      { isPreview: true, reducedMotion: true },
    );
    expect(activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))).toBeNull();

    ctrl.destroy();

    // 5. [Stage 6.4] Switching in ExploreScene Base Camp to a corrupted slot must NOT mask warn recovery guidance with generic "已切换至档位 2"
    activeEnv.storage.store.clear();
    const slot0Meta = createDefaultMetaProgress(CONTENT_PACK);
    const metaWithSummary = {
      ...slot0Meta,
      runsAttempted: 1,
      runsCompleted: 1,
      bestFloor: 2,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 3,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(metaWithSummary, activeEnv.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    activeEnv.storage.store.set(getSlotStorageKeys(1).metaKey, '{corrupted_slot1_meta');

    const scene = makeSceneHarness(activeEnv);
    try {
      const priv = scene as unknown as {
        activeSaveSlotId: SaveSlotId;
        persistRun: boolean;
        persistMeta: boolean;
        isPreview: boolean;
        isIsolatedBootMode: boolean;
        baseCampOpen: boolean;
        baseCampSaveSlotNotice: { readonly tone: 'info' | 'warn'; readonly text: string } | null;
        reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
        handleBaseCampSwitchSaveSlot: (slotId: SaveSlotId) => void;
      };
      priv.activeSaveSlotId = 0;
      priv.persistRun = true;
      priv.persistMeta = true;
      priv.isPreview = false;
      priv.isIsolatedBootMode = false;
      priv.reloadActiveSaveSlotFromStorage({ stayInBaseCampWhenFresh: true });
      expect(priv.baseCampOpen).toBe(true);
      priv.handleBaseCampSwitchSaveSlot(1);
      expect(scene.getActiveSaveSlotId()).toBe(1);
      expect(priv.baseCampSaveSlotNotice).toBeNull();
      const warnNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
      expect(warnNotice).not.toBeNull();
      expect(warnNotice!.textContent).toContain('档位 2 数据异常');
    } finally {
      scene.dispose();
    }
  });

  it('displays 3-slot storage usage badge, per-slot replay footprint tooltip, and near-quota warning in BaseCampOverlay & ExploreScene (Stage 7.4)', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: vi.fn(),
      onCopySaveSlot: vi.fn(),
      onDeleteSaveSlot: vi.fn(),
    });

    const savedAtValid = new Date(2026, 11, 12, 6, 45).getTime();
    const normalSlots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, {
        isActive: true,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 4,
        lastSavedAt: savedAtValid,
      }),
      makeSlotSummary(1, {
        isActive: false,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 2,
        lastSavedAt: Number.NaN,
      }),
      makeSlotSummary(2, { isActive: false, status: 'empty', lastSavedAt: 1e20 }),
    ];
    const normalUsage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 3584,
      totalKeyCount: 4,
      slots: [
        { slotId: 0, metaChars: 1024, runChars: 512, backupChars: 0, txnChars: 0, replayChars: 512, totalChars: 2048, keyCount: 3 },
        { slotId: 1, metaChars: 1536, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1536, keyCount: 1 },
        { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
      ],
    };

    // 1. Normal usage shows compact header footprint & per-slot tooltips (with replay breakdown), zero warn notice
    ctrl.update(
      makeBaseCampView({
        saveSlots: normalSlots,
        activeSaveSlotId: 0,
        saveStorageUsage: normalUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );
    const usageBadge = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'));
    expect(usageBadge).not.toBeNull();
    expect(usageBadge!.textContent).toContain('3.5 KiB');
    expect(usageBadge!.hasClass('nc-basecamp-saveslots-usage--warn')).toBe(false);
    expect(usageBadge!.title).toContain('4 项');
    expect(activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))).toBeNull();

    const slot0Btn = activeEnv.root.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '0',
    )!;
    const slot1Btn = activeEnv.root.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '1',
    )!;
    const slot2Btn = activeEnv.root.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '2',
    )!;
    expect(slot0Btn.title).toContain('2.0 KiB');
    expect(slot0Btn.title).toContain('含回放 512 B');
    expect(slot0Btn.title).toContain('支持跨刷新续录');
    expect(slot0Btn.title).toContain('保存于 2026-12-12 06:45');
    expect(slot1Btn.title).toContain('1.5 KiB');
    expect(slot1Btn.title).not.toContain('保存于');
    expect(slot1Btn.title).not.toContain('NaN');
    expect(slot2Btn.title).not.toContain('占用');
    expect(slot2Btn.title).not.toContain('保存于');

    // 2. Near-quota total chars triggers warn badge + gentle fallback quota notice
    const nearQuotaUsage: SaveStorageUsageReport = {
      ...normalUsage,
      totalChars: SAVE_STORAGE_SOFT_WARN_CHARS + 50_000,
    };
    ctrl.update(
      makeBaseCampView({
        saveSlots: normalSlots,
        activeSaveSlotId: 0,
        saveStorageUsage: nearQuotaUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );
    const warnBadge = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'))!;
    expect(warnBadge.hasClass('nc-basecamp-saveslots-usage--warn')).toBe(true);
    expect(warnBadge.textContent).toContain('占用偏高');
    const quotaNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(quotaNotice).not.toBeNull();
    expect(quotaNotice!.textContent).toContain('NC1');

    // 3. Corrupted-slot recovery guidance still takes precedence over near-quota warning
    const corruptedSlots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'corrupted', metaStatus: 'corrupted' }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'empty' }),
    ];
    ctrl.update(
      makeBaseCampView({
        saveSlots: corruptedSlots,
        activeSaveSlotId: 0,
        saveStorageUsage: nearQuotaUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );
    const corruptedNotice = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'))!;
    expect(corruptedNotice.textContent).toContain('数据异常');

    // 4. Preview mode & unavailable storage suppress usage badge and quota notice
    ctrl.update(
      makeBaseCampView({
        saveSlots: normalSlots,
        activeSaveSlotId: 0,
        saveStorageUsage: nearQuotaUsage,
      }),
      { isPreview: true, reducedMotion: true },
    );
    expect(activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'))).toBeNull();
    expect(activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))).toBeNull();

    ctrl.update(
      makeBaseCampView({
        saveSlots: normalSlots,
        activeSaveSlotId: 0,
        saveStorageUsage: { ...normalUsage, available: false, totalChars: 0, totalKeyCount: 0 },
      }),
      { isPreview: false, reducedMotion: true },
    );
    expect(activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'))).toBeNull();

    ctrl.destroy();

    // 5. ExploreScene live Base Camp caches & invalidates storage usage cleanly across copy & delete
    activeEnv.storage.store.clear();
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const progressedMeta = {
      ...baseMeta,
      runsAttempted: 1,
      runsCompleted: 1,
      bestFloor: 2,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 3,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(progressedMeta, activeEnv.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    const scene = makeSceneHarness(activeEnv);
    try {
      const priv = scene as unknown as {
        activeSaveSlotId: SaveSlotId;
        persistRun: boolean;
        persistMeta: boolean;
        isPreview: boolean;
        isIsolatedBootMode: boolean;
        baseCampOpen: boolean;
        reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
        refreshViewModel: () => void;
        buildCurrentBaseCampView: () => BaseCampView;
        handleBaseCampCopySaveSlot: (src: SaveSlotId, dst: SaveSlotId, overwrite?: boolean) => void;
        handleBaseCampDeleteSaveSlot: (slotId: SaveSlotId) => void;
      };
      priv.activeSaveSlotId = 0;
      priv.persistRun = true;
      priv.persistMeta = true;
      priv.isPreview = false;
      priv.isIsolatedBootMode = false;
      priv.reloadActiveSaveSlotFromStorage({ stayInBaseCampWhenFresh: true });
      expect(priv.baseCampOpen).toBe(true);
      const viewNow = priv.buildCurrentBaseCampView();
      expect(viewNow.saveSlots?.length).toBe(3);
      expect(viewNow.saveStorageUsage?.available).toBe(true);
      priv.refreshViewModel();

      const initialUsage = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'));
      expect(initialUsage).not.toBeNull();
      const initialLabel = initialUsage!.textContent;
      expect(initialLabel).toContain('占用');

      priv.handleBaseCampCopySaveSlot(0, 1, false);
      const afterCopyLabel = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'))!.textContent;
      expect(afterCopyLabel).not.toBe(initialLabel);

      priv.handleBaseCampDeleteSaveSlot(1);
      const afterDeleteLabel = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots-usage'))!.textContent;
      expect(afterDeleteLabel).toBe(initialLabel);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #3] fails safely without throwing when BaseCampOverlay receives malformed non-array saveStorageUsage.slots or saveSlots', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: vi.fn(),
    });
    const slots: SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'ok', hasMeta: true, metaStatus: 'ok' }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'empty' }),
    ];

    expect(() =>
      ctrl.update(
        makeBaseCampView({
          saveSlots: slots,
          activeSaveSlotId: 0,
          saveStorageUsage: {
            available: true,
            activeSlotId: 0,
            activeSlotKeyChars: 1,
            slots: null as unknown as SaveStorageUsageReport['slots'],
            totalChars: 2048,
            totalKeyCount: 2,
          },
        }),
      ),
    ).not.toThrow();

    expect(() =>
      ctrl.update(
        makeBaseCampView({
          saveSlots: null as unknown as SaveSlotSummary[],
          activeSaveSlotId: 0,
        }),
      ),
    ).not.toThrow();
    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    expect(section.hidden).toBe(true);

    ctrl.destroy();
  });

  it('[Stage 9.1] BaseCampOverlay tooltip renders 含影备 when backupChars > 0, 含待恢复结算日志 when txnChars > 0, and ExploreScene populates both caches in <= 19 reads', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: vi.fn(),
      onCopySaveSlot: vi.fn(),
      onDeleteSaveSlot: vi.fn(),
    });

    const slots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, {
        isActive: true,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 4,
      }),
      makeSlotSummary(1, {
        isActive: false,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 2,
      }),
      makeSlotSummary(2, {
        isActive: false,
        status: 'ok',
        hasMeta: true,
        metaStatus: 'ok',
        pactedSpeciesCount: 1,
      }),
    ];
    const usageWithExtras: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 5000,
      totalKeyCount: 8,
      slots: [
        { slotId: 0, metaChars: 1000, runChars: 500, backupChars: 300, txnChars: 0, replayChars: 200, totalChars: 2000, keyCount: 4 },
        { slotId: 1, metaChars: 1000, runChars: 0, backupChars: 0, txnChars: 400, replayChars: 0, totalChars: 1400, keyCount: 2 },
        { slotId: 2, metaChars: 800, runChars: 0, backupChars: 200, txnChars: 100, replayChars: 0, totalChars: 1100, keyCount: 2 },
      ],
    };

    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: usageWithExtras,
      }),
      { isPreview: false, reducedMotion: true },
    );

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    const switchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(switchBtns[0]!.title).toContain('含回放');
    expect(switchBtns[0]!.title).toContain('含影备');
    expect(switchBtns[1]!.title).toContain('含待恢复结算日志');
    expect(switchBtns[2]!.title).toContain('含影备');
    expect(switchBtns[2]!.title).toContain('含待恢复结算日志');

    // Signature invalidates when backupChars/txnChars flips even with identical totalChars/replayChars
    const usageWithSameTotalNoTxn: SaveStorageUsageReport = {
      ...usageWithExtras,
      slots: [
        usageWithExtras.slots[0]!,
        { slotId: 1, metaChars: 1400, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1400, keyCount: 2 },
        usageWithExtras.slots[2]!,
      ],
    };
    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: usageWithSameTotalNoTxn,
      }),
      { isPreview: false, reducedMotion: true },
    );
    const updatedSwitchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(updatedSwitchBtns[1]!.title).not.toContain('含待恢复结算日志');

    ctrl.destroy();

    // ExploreScene buildCurrentBaseCampView single-pass cache population with <= 19 real getItem reads
    activeEnv.storage.store.clear();
    const meta0 = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(meta0, activeEnv.storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    activeEnv.storage.store.set(ACTIVE_SAVE_SLOT_KEY, '0');

    const scene = makeSceneHarness(activeEnv);
    try {
      const priv = scene as unknown as {
        activeSaveSlotId: SaveSlotId;
        persistRun: boolean;
        persistMeta: boolean;
        isPreview: boolean;
        isIsolatedBootMode: boolean;
        baseCampOpen: boolean;
        reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
        cachedBaseCampSaveSlots: readonly SaveSlotSummary[] | null;
        cachedBaseCampStorageUsage: SaveStorageUsageReport | null;
        buildCurrentBaseCampView: () => BaseCampView;
      };
      priv.activeSaveSlotId = 0;
      priv.persistRun = true;
      priv.persistMeta = true;
      priv.isPreview = false;
      priv.isIsolatedBootMode = false;
      priv.cachedBaseCampSaveSlots = null;
      priv.cachedBaseCampStorageUsage = null;

      const getItemSpy = vi.spyOn(activeEnv.storage, 'getItem');
      const view = priv.buildCurrentBaseCampView();
      expect(priv.cachedBaseCampSaveSlots).not.toBeNull();
      expect(priv.cachedBaseCampStorageUsage).not.toBeNull();
      expect(getItemSpy.mock.calls.length).toBeGreaterThan(0);
      expect(getItemSpy.mock.calls.length).toBeLessThanOrEqual(19);
      getItemSpy.mockRestore();
      expect(view.saveSlots).toBeDefined();
      expect(view.saveStorageUsage).toBeDefined();

      // [Audit R2 #1] Cold Chronicle usage lookup followed by Base Camp view MUST ALSO stay single-pass (<= 19 reads total)
      const privChronicle = scene as unknown as {
        cachedBaseCampSaveSlots: readonly SaveSlotSummary[] | null;
        cachedBaseCampStorageUsage: SaveStorageUsageReport | null;
        getChronicleSlotUsageOptions: () => {
          readonly activeSaveSlotId?: SaveSlotId;
          readonly activeSlotStorageChars?: number;
        };
        buildCurrentBaseCampView: () => BaseCampView;
      };
      privChronicle.cachedBaseCampSaveSlots = null;
      privChronicle.cachedBaseCampStorageUsage = null;
      const coldChronicleThenBaseCampSpy = vi.spyOn(activeEnv.storage, 'getItem');
      const usageOpts = privChronicle.getChronicleSlotUsageOptions();
      expect(usageOpts.activeSaveSlotId).toBe(0);
      expect(usageOpts.activeSlotStorageChars).toBeGreaterThan(0);
      privChronicle.buildCurrentBaseCampView();
      expect(coldChronicleThenBaseCampSpy.mock.calls.length).toBeGreaterThan(0);
      expect(coldChronicleThenBaseCampSpy.mock.calls.length).toBeLessThanOrEqual(19);
      coldChronicleThenBaseCampSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('[Stage 10.1] highlights inactive slots with pending WAL txn as 待前滚结算, shows auto-recovery guidance under strict notice precedence, and suppresses in preview', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: vi.fn(),
    });
    const slots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'ok', hasMeta: true, metaStatus: 'ok', pactedSpeciesCount: 6 }),
      makeSlotSummary(1, { isActive: false, status: 'empty' }),
      makeSlotSummary(2, { isActive: false, status: 'ok', hasMeta: true, metaStatus: 'ok', pactedSpeciesCount: 3 }),
    ];
    const pendingTxnUsage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 4200,
      totalKeyCount: 5,
      slots: [
        { slotId: 0, metaChars: 1800, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1800, keyCount: 1 },
        { slotId: 1, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
        { slotId: 2, metaChars: 1600, runChars: 400, backupChars: 0, txnChars: 399, replayChars: 0, totalChars: 2399, keyCount: 3 },
      ],
    };

    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: pendingTxnUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    const switchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(switchBtns[2]!.getAllText()).toContain('待前滚结算');
    expect(switchBtns[2]!.title).toContain('切入将自动前滚恢复未完成结算');
    const noticeEl = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(noticeEl).not.toBeNull();
    expect(noticeEl!.textContent).toContain('档位 3');
    expect(noticeEl!.textContent).toContain('自动前滚恢复');

    // Precedence: near-quota warn overrides pending-txn info notice
    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: { ...pendingTxnUsage, totalChars: SAVE_STORAGE_SOFT_WARN_CHARS },
      }),
      { isPreview: false, reducedMotion: true },
    );
    const quotaNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!;
    expect(quotaNotice.textContent).toContain('本地三槽总占用已达');

    // Preview mode suppresses both pending-txn label and recovery notice
    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: pendingTxnUsage,
      }),
      { isPreview: true, reducedMotion: true },
    );
    const previewSwitchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(previewSwitchBtns[2]!.getAllText()).not.toContain('待前滚结算');
    expect(section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))).toBeNull();

    // Once txn clears (txnChars === 0), slot returns to normal meta label and notice disappears
    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: {
          ...pendingTxnUsage,
          slots: [
            pendingTxnUsage.slots[0]!,
            pendingTxnUsage.slots[1]!,
            { ...pendingTxnUsage.slots[2]!, txnChars: 0, totalChars: 2000 },
          ],
        },
      }),
      { isPreview: false, reducedMotion: true },
    );
    const recoveredSwitchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(recoveredSwitchBtns[2]!.getAllText()).not.toContain('待前滚结算');
    expect(recoveredSwitchBtns[2]!.getAllText()).toContain('兽谱 3/');
    expect(section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))).toBeNull();

    ctrl.destroy();
  });

  it('[Stage 10.2] surfaces explicit Base Camp recovery confirmation when switching into a pending-WAL slot or shadow-backup-repaired slot, without leaking to normal switches', () => {
    const env = installHeadlessEnv('');
    activeEnv = env;
    const slot0 = createSlotScopedStorage(env.storage, 0);
    const slot1 = createSlotScopedStorage(env.storage, 1);
    const slot2 = createSlotScopedStorage(env.storage, 2);
    const slot1Keys = getSlotStorageKeys(1);
    const slot2Keys = getSlotStorageKeys(2);

    // Slot 0: healthy Base Camp slot
    const healthyBaseMeta = {
      ...makeTestMeta(),
      runsAttempted: 2,
      runsCompleted: 1,
      bestFloor: 3,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 3,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 6,
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    expect(saveMetaProgress(healthyBaseMeta, slot0, () => 1798000001000, { content: CONTENT_PACK }).ok).toBe(true);

    // Slot 1: healthy .bak shadow backup + torn/corrupted primary meta
    expect(saveMetaProgress(healthyBaseMeta, slot1, () => 1798000002000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveMetaProgress(healthyBaseMeta, slot1, () => 1798000003000, { content: CONTENT_PACK }).ok).toBe(true); // rotates .bak
    expect(env.storage.store.has(slot1Keys.metaBackupKey)).toBe(true);
    env.storage.store.set(slot1Keys.metaKey, '{"schemaVersion":2, corrupted_primary');

    // Slot 2: torn-write WAL settlement crash (prepared txn + torn meta + residual run)
    const run2 = createRun(10202, {
      starterParty: TEST_STARTER_PARTY,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const meta2 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), run2, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    const terminalRun2 = {
      ...run2,
      phase: 'victory' as const,
      floor: 5,
      maxFloors: 5,
      stats: { ...run2.stats, battlesWon: 8, maxFloorReached: 5 },
    };
    expect(saveMetaProgress(meta2, slot2, () => 1798000004000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveRunState(run2, slot2, () => 1798000005000).ok).toBe(true);
    const origSetItem = env.storage.setItem.bind(env.storage);
    let toreOnce = false;
    env.storage.setItem = (k: string, v: string): void => {
      if (!toreOnce && k === slot2Keys.metaKey) {
        toreOnce = true;
        env.storage.store.set(k, v.slice(0, Math.max(1, Math.floor(v.length / 2))));
        throw new Error('SimulatedTornWrite');
      }
      origSetItem(k, v);
    };
    const crashed = commitSettledRunToStorage(
      meta2,
      terminalRun2,
      CONTENT_PACK,
      slot2,
      () => 1798000006000,
      { useTransactionLog: true },
    );
    env.storage.setItem = origSetItem;
    expect(crashed.metaWrite.ok).toBe(false);
    expect(env.storage.store.has(slot2Keys.txnKey)).toBe(true);

    const scene = makeSceneHarness(env);
    try {
      const priv = scene as unknown as {
        activeSaveSlotId: SaveSlotId;
        persistRun: boolean;
        persistMeta: boolean;
        isPreview: boolean;
        isIsolatedBootMode: boolean;
        baseCampOpen: boolean;
        reloadActiveSaveSlotFromStorage: (opts?: { stayInBaseCampWhenFresh?: boolean }) => void;
        refreshViewModel: () => void;
        handleBaseCampSwitchSaveSlot: (slotId: SaveSlotId) => void;
      };
      priv.activeSaveSlotId = 0;
      priv.persistRun = true;
      priv.persistMeta = true;
      priv.isPreview = false;
      priv.isIsolatedBootMode = false;
      priv.reloadActiveSaveSlotFromStorage({ stayInBaseCampWhenFresh: true });
      priv.refreshViewModel();
      expect(priv.baseCampOpen).toBe(true);

      const section = env.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;

      // 1. Switch into Slot 2 (pending WAL) -> rolls forward AND confirms WAL recovery in notice!
      priv.handleBaseCampSwitchSaveSlot(2);
      expect(priv.baseCampOpen).toBe(true);
      expect(env.storage.store.has(slot2Keys.txnKey)).toBe(false);
      const walNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!;
      expect(walNotice.textContent).toContain('已切换至档位 3');
      expect(walNotice.textContent).toContain('已自动前滚恢复未完成结算');

      // 2. Switch into Slot 1 (torn primary + healthy .bak) -> rolls back from .bak AND confirms shadow recovery!
      priv.handleBaseCampSwitchSaveSlot(1);
      expect(priv.baseCampOpen).toBe(true);
      const bakNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!;
      expect(bakNotice.textContent).toContain('已切换至档位 2');
      expect(bakNotice.textContent).toContain('已由影备自动回滚恢复');

      // 3. Switch back into healthy Slot 0 -> plain notice with ZERO leaked recovery suffix!
      priv.handleBaseCampSwitchSaveSlot(0);
      expect(priv.baseCampOpen).toBe(true);
      const normalNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'))!;
      expect(normalNotice.textContent).toBe('已切换至档位 1');
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #1 & #2] resolves corrupted+pending-txn tooltip contradiction and survives null/malformed elements inside view.saveSlots', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: vi.fn(),
    });
    const slots: readonly SaveSlotSummary[] = [
      makeSlotSummary(0, { isActive: true, status: 'ok', hasMeta: true, metaStatus: 'ok' }),
      makeSlotSummary(1, { isActive: false, status: 'corrupted', metaStatus: 'corrupted' }),
      makeSlotSummary(2, { isActive: false, status: 'empty' }),
    ];
    const corruptedWithTxnUsage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 2400,
      totalKeyCount: 3,
      slots: [
        { slotId: 0, metaChars: 1500, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1500, keyCount: 1 },
        { slotId: 1, metaChars: 500, runChars: 0, backupChars: 0, txnChars: 400, replayChars: 0, totalChars: 900, keyCount: 2 },
        { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
      ],
    };

    ctrl.update(
      makeBaseCampView({
        saveSlots: slots,
        activeSaveSlotId: 0,
        saveStorageUsage: corruptedWithTxnUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    const switchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    // Coherent non-contradictory tooltip for corrupted + pending txn inactive slot
    expect(switchBtns[1]!.title).toContain('主档损坏且含未完成结算日志');
    expect(switchBtns[1]!.title).not.toContain('可切换后清空槽位重新开始');

    // Malformed null/non-object entries inside view.saveSlots MUST NOT throw TypeError
    expect(() =>
      ctrl.update(
        makeBaseCampView({
          saveSlots: [
            null as unknown as SaveSlotSummary,
            slots[0]!,
            { slotId: 99 } as unknown as SaveSlotSummary,
          ],
          activeSaveSlotId: 0,
        }),
      ),
    ).not.toThrow();

    ctrl.destroy();
  });

  it('[Stage 12.2] shows active run phase (探索中/战斗中) and difficulty label in Base Camp slot tooltip and invalidates render cache on difficulty change', () => {
    activeEnv = installHeadlessEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: () => {},
    });

    const baseSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, { status: 'ok', isActive: true, pactedSpeciesCount: 6, runsAttempted: 2, runsCompleted: 1, bestFloor: 4 }),
      makeSlotSummary(1, {
        status: 'ok',
        isActive: false,
        hasActiveRun: true,
        activeRunFloor: 3,
        activeRunPhase: 'battle',
        activeRunDifficultyId: 'abyssal',
        pactedSpeciesCount: 12,
      }),
      makeSlotSummary(2, {
        status: 'ok',
        isActive: false,
        hasActiveRun: true,
        activeRunFloor: 2,
        activeRunPhase: 'explore',
        activeRunDifficultyId: 'ashen',
        pactedSpeciesCount: 4,
      }),
    ];

    ctrl.update(makeBaseCampView({ saveSlots: baseSlots, activeSaveSlotId: 0 }), {
      isPreview: false,
      reducedMotion: true,
    });

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;
    const switchBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(switchBtns[1]!.title).toContain('局内第 3 层 · 战斗中 · 渊夜试炼（切换将续玩）');
    expect(switchBtns[2]!.title).toContain('局内第 2 层 · 探索中 · 灰烬深夜（切换将续玩）');

    // Updating ONLY activeRunDifficultyId must invalidate lastSaveSlotsSignature and refresh tooltip
    const updatedSlots: SaveSlotSummary[] = [
      baseSlots[0]!,
      { ...baseSlots[1]!, activeRunDifficultyId: 'standard' },
      baseSlots[2]!,
    ];
    ctrl.update(makeBaseCampView({ saveSlots: updatedSlots, activeSaveSlotId: 0 }), {
      isPreview: false,
      reducedMotion: true,
    });
    const refreshedBtns = section.findAll((el) => el.dataset.saveSlotAction === 'switch');
    expect(refreshedBtns[1]!.title).toContain('局内第 3 层 · 战斗中 · 常规夜行（切换将续玩）');

    ctrl.destroy();
  });

  it('[Stage 13.2] surfaces high-risk inline warnings for active-run, pending-WAL, and version-mismatch slots on armed copy/delete and enforces 2-step confirm for empty+pending-WAL targets', () => {
    activeEnv = installHeadlessEnv();
    const copySpy = vi.fn();
    const deleteSpy = vi.fn();
    const ctrl = mountBaseCampOverlay(activeEnv.root as unknown as HTMLElement, {
      onSwitchSaveSlot: () => {},
      onCopySaveSlot: copySpy,
      onDeleteSaveSlot: deleteSpy,
    });

    const slots: SaveSlotSummary[] = [
      makeSlotSummary(0, {
        status: 'ok',
        isActive: true,
        pactedSpeciesCount: 9,
        runsAttempted: 4,
        runsCompleted: 2,
        bestFloor: 5,
      }),
      makeSlotSummary(1, {
        status: 'ok',
        isActive: false,
        hasActiveRun: true,
        activeRunFloor: 4,
        activeRunPhase: 'battle',
        activeRunDifficultyId: 'abyssal',
        pactedSpeciesCount: 15,
        runsAttempted: 6,
      }),
      // Slot 2 has status='empty' (meta absent/torn) BUT still holds an unrecovered pending WAL txn!
      makeSlotSummary(2, {
        status: 'empty',
        isActive: false,
      }),
    ];
    const usage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 2400,
      totalKeyCount: 4,
      slots: [
        { slotId: 0, metaChars: 1000, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1000, keyCount: 1 },
        { slotId: 1, metaChars: 600, runChars: 500, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 1100, keyCount: 2 },
        { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 300, replayChars: 0, totalChars: 300, keyCount: 1 },
      ],
    };

    ctrl.update(
      makeBaseCampView({ saveSlots: slots, activeSaveSlotId: 0, saveStorageUsage: usage }),
      { isPreview: false, reducedMotion: true },
    );

    const section = activeEnv.root.findOne((el) => el.hasClass('nc-basecamp-saveslots'))!;

    // 1. Arming copy onto Slot 2 (in-progress Floor 4 battle abyssal run) surfaces explicit active-run warning
    const copyToSlot2 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '1',
    )!;
    copyToSlot2.click();
    expect(copySpy).not.toHaveBeenCalled();
    const activeRunWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(activeRunWarn).not.toBeNull();
    expect(activeRunWarn!.textContent).toContain('档位 2 含进行中残局（第 4 层 · 战斗中 · 渊夜试炼）');
    expect(activeRunWarn!.textContent).toContain('确认覆盖档位 2');
    expect(activeRunWarn!.textContent).toContain('按 Esc 取消');

    // Escape disarms and restores normal fallback pending-WAL notice
    activeEnv.dispatchWindowKeyDown('Escape', 'Escape');
    const restoredNotice = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice'));
    expect(restoredNotice?.textContent).toContain('档位 3 存在未完成结算日志');

    // 2. Clicking copy onto Slot 3 (status='empty' BUT txnChars=300!) MUST NOT overwrite immediately;
    //    it MUST arm 2-step confirmation with explicit pending-WAL warning AND show coherent non-empty tooltip!
    const slot3SwitchBtn = section.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '2',
    )!;
    expect(slot3SwitchBtn.title).toContain('检测到未完成结算日志（主档待建）');
    expect(slot3SwitchBtn.title).not.toContain('空槽，点击可切换至此槽位开启独立进度');

    const copyToSlot3 = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    copyToSlot3.click();
    expect(copySpy).not.toHaveBeenCalled();
    const copyToSlot3Armed = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '2',
    )!;
    expect(copyToSlot3Armed.textContent).toContain('确认覆盖档位 3');
    const walWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(walWarn).not.toBeNull();
    expect(walWarn!.textContent).toContain('档位 3 含未完成结算日志');
    expect(walWarn!.textContent).toContain('建议先切换自动前滚恢复');
    // Second click invokes onCopySaveSlot with overwrite=true
    copyToSlot3Armed.click();
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(copySpy).toHaveBeenLastCalledWith(0, 2, true);

    // 3. Arming delete on active Slot 1 (ok) warns with slot progress summary
    const delBtn = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    delBtn.click();
    expect(deleteSpy).not.toHaveBeenCalled();
    const delOkWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(delOkWarn).not.toBeNull();
    expect(delOkWarn!.textContent).toContain('确认清空档位 1');
    expect(delOkWarn!.textContent).toContain('兽谱 9/84 · 已潜 4 局');

    // 4. Arming copy onto a version_mismatch slot warns about protected future-version save
    const futureSlots: SaveSlotSummary[] = [
      slots[0]!,
      makeSlotSummary(1, { status: 'version_mismatch', isActive: false }),
      makeSlotSummary(2, { status: 'empty', isActive: false }),
    ];
    ctrl.update(makeBaseCampView({ saveSlots: futureSlots, activeSaveSlotId: 0 }), {
      isPreview: false,
      reducedMotion: true,
    });
    const copyToFuture = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '1',
    )!;
    copyToFuture.click();
    const futureWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(futureWarn).not.toBeNull();
    expect(futureWarn!.textContent).toContain('档位 2 为高版本受保护存档');

    // 5. Arming delete on an active slot holding an in-progress run warns about active run loss
    const activeRunSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, {
        status: 'ok',
        isActive: true,
        hasActiveRun: true,
        activeRunFloor: 2,
        activeRunPhase: 'explore',
        activeRunDifficultyId: 'ashen',
        pactedSpeciesCount: 5,
      }),
      makeSlotSummary(1, { status: 'empty', isActive: false }),
      makeSlotSummary(2, { status: 'empty', isActive: false }),
    ];
    ctrl.update(makeBaseCampView({ saveSlots: activeRunSlots, activeSaveSlotId: 0 }), {
      isPreview: false,
      reducedMotion: true,
    });
    const delActiveRunBtn = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    delActiveRunBtn.click();
    const delRunWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(delRunWarn).not.toBeNull();
    expect(delRunWarn!.textContent).toContain('档位 1 含进行中残局（第 2 层 · 探索中 · 灰烬深夜）');

    // 6. [Audit #2] Empty slot holding orphaned shadow backup (backupChars > 0) MUST arm 2-step copy overwrite
    //    confirmation (matching slots.ts copySaveSlot targetHasData) AND enable active-slot deletion!
    const copyBeforeBak = copySpy.mock.calls.length;
    const bakSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, { status: 'ok', isActive: true, pactedSpeciesCount: 4 }),
      makeSlotSummary(1, { status: 'empty', isActive: false }),
      makeSlotSummary(2, { status: 'empty', isActive: false }),
    ];
    const bakUsage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 0,
      activeSlotKeyChars: 1,
      totalChars: 1400,
      totalKeyCount: 2,
      slots: [
        { slotId: 0, metaChars: 900, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 900, keyCount: 1 },
        { slotId: 1, metaChars: 0, runChars: 0, backupChars: 500, txnChars: 0, replayChars: 0, totalChars: 500, keyCount: 1 },
        { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
      ],
    };
    ctrl.update(makeBaseCampView({ saveSlots: bakSlots, activeSaveSlotId: 0, saveStorageUsage: bakUsage }), {
      isPreview: false,
      reducedMotion: true,
    });
    const copyToOrphanBak = section.findOne(
      (el) => el.dataset.saveSlotAction === 'copy' && el.dataset.saveSlotTarget === '1',
    )!;
    copyToOrphanBak.click();
    expect(copySpy).toHaveBeenCalledTimes(copyBeforeBak); // MUST NOT fire overwrite=false directly!
    const orphanBakWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(orphanBakWarn).not.toBeNull();
    expect(orphanBakWarn!.textContent).toContain('档位 2 含残留影备数据');

    // Active empty slot with stuck txnChars > 0 or backupChars > 0 MUST keep delete button enabled so user can reset it
    const activeEmptyBakSlots: SaveSlotSummary[] = [
      makeSlotSummary(0, { status: 'ok', isActive: false, pactedSpeciesCount: 4 }),
      makeSlotSummary(1, { status: 'empty', isActive: true }),
      makeSlotSummary(2, { status: 'empty', isActive: false }),
    ];
    ctrl.update(
      makeBaseCampView({
        saveSlots: activeEmptyBakSlots,
        activeSaveSlotId: 1,
        saveStorageUsage: { ...bakUsage, activeSlotId: 1 },
      }),
      { isPreview: false, reducedMotion: true },
    );
    const delOrphanBakBtn = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    expect(delOrphanBakBtn.disabled).toBe(false);

    // [Stage 16.3] Coherent tooltips & armed delete warnings for active/inactive empty+backupChars>0 and active pendingTxn slots
    const inactiveOrphanBakSlotBtn = section.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '1',
    )!;
    // Currently active slot 1 is empty + backupChars=500
    expect(inactiveOrphanBakSlotBtn.title).toContain('含残留影备数据');
    expect(inactiveOrphanBakSlotBtn.title).not.toContain('空槽，点击可切换');
    // Arming delete on active empty+backupChars>0 MUST accurately mention 残留影备数据 (NOT 异常存档)
    delOrphanBakBtn.click();
    const delBakWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(delBakWarn).not.toBeNull();
    expect(delBakWarn!.textContent).toContain('档位 2 含残留影备数据');
    expect(delBakWarn!.textContent).not.toContain('异常存档');

    // Switch active back to slot 0 -> inactive slot 1 tooltip ALSO coherently mentions 含残留影备数据
    ctrl.update(makeBaseCampView({ saveSlots: bakSlots, activeSaveSlotId: 0, saveStorageUsage: bakUsage }), {
      isPreview: false,
      reducedMotion: true,
    });
    const inactiveSlot1Btn = section.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '1',
    )!;
    expect(inactiveSlot1Btn.title).toContain('含残留影备数据');
    expect(inactiveSlot1Btn.title).not.toContain('空槽，点击可切换');

    // Active slot with pending WAL txn (empty + txnChars > 0) -> coherent tooltip + delete warning explicitly warns about 未完成结算日志!
    const activePendingTxnUsage: SaveStorageUsageReport = {
      available: true,
      activeSlotId: 1,
      activeSlotKeyChars: 1,
      totalChars: 1300,
      totalKeyCount: 2,
      slots: [
        { slotId: 0, metaChars: 900, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 900, keyCount: 1 },
        { slotId: 1, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 400, replayChars: 0, totalChars: 400, keyCount: 1 },
        { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
      ],
    };
    ctrl.update(
      makeBaseCampView({
        saveSlots: activeEmptyBakSlots,
        activeSaveSlotId: 1,
        saveStorageUsage: activePendingTxnUsage,
      }),
      { isPreview: false, reducedMotion: true },
    );
    const activePendingSlotBtn = section.findOne(
      (el) => el.dataset.saveSlotAction === 'switch' && el.dataset.saveSlotId === '1',
    )!;
    expect(activePendingSlotBtn.title).toContain('未完成结算日志');
    expect(activePendingSlotBtn.title).not.toContain('空槽，点击可切换');
    const delPendingTxnBtn = section.findOne((el) => el.dataset.saveSlotAction === 'delete')!;
    expect(delPendingTxnBtn.disabled).toBe(false);
    delPendingTxnBtn.click();
    const delTxnWarn = section.findOne((el) => el.hasClass('nc-basecamp-saveslots-notice--warn'));
    expect(delTxnWarn).not.toBeNull();
    expect(delTxnWarn!.textContent).toContain('未完成结算日志');

    ctrl.destroy();
  });

  it('contains zero originality redline terms, zero #fff/#ffffff, and zero window.confirm or Math.random in Stage 5.2B files', () => {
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

    const files = [
      'src/ui/baseCampView.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/styles.css',
      'tests/save-slots-basecamp-ui.test.ts',
    ];
    for (const rel of files) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const lower = content.toLowerCase();
      for (const word of forbidden) {
        expect(lower, `Forbidden term found in ${rel}`).not.toContain(word);
      }
      if (rel !== 'tests/save-slots-basecamp-ui.test.ts') {
        expect(content, `Forbidden window.confirm in ${rel}`).not.toContain('window.confirm');
        expect(content, `Forbidden Math.random in ${rel}`).not.toContain('Math.random');
        if (rel === 'src/ui/styles.css') {
          expect(content, 'Forbidden #fff/#ffffff in styles.css').not.toMatch(/#(?:fff|ffffff)\b/i);
        }
      }
    }
  });
});
