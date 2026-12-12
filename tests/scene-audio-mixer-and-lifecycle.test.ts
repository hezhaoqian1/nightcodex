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

let lastMountedHudHandlers: UiActionHandlers | undefined;
vi.mock('../src/ui/hud', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/hud')>();
  return {
    ...actual,
    mountHud: (container: HTMLElement, handlers?: UiActionHandlers) => {
      lastMountedHudHandlers = handlers;
      return actual.mountHud(container, handlers);
    },
  };
});

let lastMountedSettlementHandlers: SettlementOverlayHandlers | undefined;
vi.mock('../src/ui/settlementOverlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/settlementOverlay')>();
  return {
    ...actual,
    mountSettlementOverlay: (container: HTMLElement, handlers?: SettlementOverlayHandlers) => {
      lastMountedSettlementHandlers = handlers;
      return actual.mountSettlementOverlay(container, handlers);
    },
  };
});

import {
  AUDIO_PREFERENCES_STORAGE_KEY,
  DEFAULT_AUDIO_PREFERENCES,
  loadStoredAudioPreferences,
  saveStoredAudioPreferences,
  type AudioPreferencesStorageLike,
} from '../src/audio/preferences';
import {
  AMBIENCE_FLOOR_THEMES,
  NightcodexAudio,
  type AmbienceFloorTheme,
} from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type AltarNode,
  type EliteTrialNode,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import type { PactReplaceRequest } from '../src/ui/pactReplaceModal';
import type { SettlementOverlayHandlers } from '../src/ui/settlementOverlay';
import type { UiActionHandlers, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Storage Harness (strict TS, zero `any`)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class MemoryStorage implements AudioPreferencesStorageLike {
  private readonly store = new Map<string, string>();
  public readonly getCalls: string[] = [];
  public readonly setCalls: Array<{ readonly key: string; readonly value: string }> = [];

  public getItem(key: string): string | null {
    this.getCalls.push(key);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls.push({ key, value });
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }

  public seedRaw(key: string, value: string): void {
    this.store.set(key, value);
  }

  public readRaw(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public clearSpyCalls(): void {
    this.getCalls.length = 0;
    this.setCalls.length = 0;
  }
}

let activeDocState: { activeElement: FakeElement | null } | null = null;

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];
  public isConnected = true;

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;

  constructor(el: FakeElement) {
    this.el = el;
  }

  public add(...tokens: string[]): void {
    for (const token of tokens) {
      this.toggle(token, true);
    }
  }

  public remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.toggle(token, false);
    }
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = tokens.has(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave !== has) {
      if (shouldHave) {
        tokens.add(token);
      } else {
        tokens.delete(token);
      }
      this.el.className = Array.from(tokens).join(' ');
    }
    return shouldHave;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public htmlFor = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public value = '';
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public scrollLeft = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') {
      this.id = value;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const payload = { target: this, ...event };
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(payload);
        }
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {
    if (activeDocState !== null) {
      activeDocState.activeElement = this;
    }
  }

  public blur(): void {
    if (activeDocState !== null && activeDocState.activeElement === this) {
      activeDocState.activeElement = null;
    }
  }

  public getContext(): null {
    return null;
  }

  public getBoundingClientRect(): {
    x: number;
    y: number;
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    if (selector === 'button') {
      return this.findAll((el) => el.tagName === 'BUTTON');
    }
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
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

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

interface EnvOptions {
  readonly search?: string;
  readonly storage?: MemoryStorage;
  readonly osReducedMotion?: boolean;
  readonly initialVisibilityState?: 'visible' | 'hidden';
  readonly initialHidden?: boolean | undefined;
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: MemoryStorage;
  readonly doc: {
    visibilityState: string | undefined;
    hidden: boolean | undefined;
  };
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly fireDocumentEvent: (type: string, event?: Record<string, unknown>) => void;
  readonly fireWindowEvent: (type: string, event?: Record<string, unknown>) => void;
  readonly fireWindowKey: (code: string, key?: string) => void;
  readonly restore: () => void;
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(options: EnvOptions = {}): InstalledEnv {
  activeEnv?.restore();

  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const storage = options.storage ?? new MemoryStorage();
  const docState = { activeElement: null as FakeElement | null };
  activeDocState = docState;
  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];
  const host = new FakeElement('div');
  host.id = 'ui-root';

  const doc = {
    visibilityState: options.initialVisibilityState ?? 'visible',
    hidden: options.initialHidden,
    get activeElement(): FakeElement | null {
      return docState.activeElement;
    },
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    getElementById(id: string): FakeElement | null {
      return id === host.id ? host : null;
    },
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      documentListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = documentListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === capture,
      );
      if (idx >= 0) {
        documentListeners.splice(idx, 1);
      }
    },
  };

  const win = {
    location: { search: options.search ?? '' },
    localStorage: storage,
    matchMedia: (query: string) => ({
      matches:
        query === '(prefers-reduced-motion: reduce)' ? Boolean(options.osReducedMotion) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === capture,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });

  const env: InstalledEnv = {
    host,
    storage,
    doc,
    windowListeners,
    documentListeners,
    fireDocumentEvent: (type, event = {}) => {
      for (const entry of [...documentListeners]) {
        if (entry.type === type) {
          entry.listener(event);
        }
      }
    },
    fireWindowEvent: (type, event = {}) => {
      for (const entry of [...windowListeners]) {
        if (entry.type === type) {
          entry.listener(event);
        }
      }
    },
    fireWindowKey: (code, key = code) => {
      let stopped = false;
      const ev = {
        code,
        key,
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: docState.activeElement,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {
          stopped = true;
        },
      };
      // Capture listeners first, then bubble listeners
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown' && entry.capture && !stopped) {
          entry.listener(ev);
        }
      }
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown' && !entry.capture && !stopped) {
          entry.listener(ev);
        }
      }
    },
    restore: () => {
      activeDocState = null;
      for (const key of GLOBAL_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
      if (activeEnv === env) {
        activeEnv = null;
      }
    },
  };

  activeEnv = env;
  return env;
}

interface SceneInternals {
  readonly isPreview: boolean;
  audio: NightcodexAudio;
  audioDisposed: boolean;
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDirty: boolean;
  usingDirectGameCanvas: boolean;
  pendingAudioPrefsTimer: ReturnType<typeof setTimeout> | null;
  shrineOfferModal: { update: (offer: unknown) => void; isOpen: () => boolean } | null;
  sanctuaryModal: { isOpen: () => boolean } | null;
  vaultOfferModal: { isOpen: () => boolean } | null;
  settlementOverlay: { isOpen: () => boolean } | null;
  chronicleModal: { isOpen: () => boolean; close: () => void } | null;
  altarOfferModal: { isOpen: () => boolean } | null;
  codexModal: { isOpen: () => boolean; close: () => void } | null;
  pactReplaceModal: { open: (request: PactReplaceRequest) => void; close: () => void; isOpen: () => boolean } | null;
  unlockAudioIfNeeded(): void;
  handleRestartRequest(seedOverride?: number): void;
  openBaseCampFromSettlement(): void;
  syncMotionStimulusMode(): void;
  toggleMotionMode(): void;
  suppressNextEliteTrialLeaveClick: boolean;
  baseCampOpen: boolean;
  create(): void;
  dispose(): void;
  readSnapshot(): UiViewModel;
  refreshViewModel(): void;
  toggleMute(): void;
  toggleCodex(): void;
  selectBattleTarget(targetIndex: number): void;
  setMasterVolume(volume: number, deferPersist?: boolean): void;
  setSfxVolume(volume: number, deferPersist?: boolean): void;
  setAmbienceVolume(volume: number, deferPersist?: boolean): void;
  syncAmbience(): void;
  handlePageHide(): void;
  handleVisibilityChange(): void;
  handleWindowBlur(): void;
  handleSceneShutdown(): void;
  handleSceneDestroy(): void;
  handleEliteTrialChoice(choice: 'accept' | 'leave'): void;
  onKeyDown(event: KeyboardEvent): void;
  openChronicle(): void;
  clearTransientFloorAndBattleRefs(): void;
  teardownResources(disposeAudio: boolean): void;
  dispatch(input: unknown): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: UiViewModel['battle'],
  ): void;
}

function createScene(env: InstalledEnv): SceneInternals {
  return new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
}

afterEach(() => {
  lastMountedHudHandlers = undefined;
  lastMountedSettlementHandlers = undefined;
  activeEnv?.restore();
  vi.restoreAllMocks();
});

// =============================================================================
// 1. Track 1.2 — Audio Preferences Persistence & `?preview=` Guard
// =============================================================================

describe('Track 1.2 — ExploreScene audio preferences persistence & ?preview= guard', () => {
  it('loads stored preferences in constructor BEFORE create() and persists toggleMute + all 3 volume setters', () => {
    const storage = new MemoryStorage();
    saveStoredAudioPreferences(
      { muted: true, masterVolume: 0.42, sfxVolume: 0.75, ambienceVolume: 0.35 },
      storage,
    );
    storage.clearSpyCalls();

    const env = installEnv({ storage, osReducedMotion: true });
    const scene = createScene(env);
    try {
      // Immediately after constructor, BEFORE create():
      expect(scene.audio.isMuted()).toBe(true);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.42, 5);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(0.75, 5);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(0.35, 5);
      expect(scene.audio.isReducedStimulus()).toBe(true);
      expect(scene.currentVm.audioMuted).toBe(true);
      expect(scene.currentVm.audioMixer).toEqual({
        masterVolume: 0.42,
        sfxVolume: 0.75,
        ambienceVolume: 0.35,
      });

      // toggleMute -> unmute persists to localStorage
      scene.toggleMute();
      expect(scene.audio.isMuted()).toBe(false);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: false,
        masterVolume: 0.42,
        sfxVolume: 0.75,
        ambienceVolume: 0.35,
      });

      // setMasterVolume / setSfxVolume / setAmbienceVolume persist & update view model
      scene.setMasterVolume(0.8);
      scene.setSfxVolume(0.6);
      scene.setAmbienceVolume(0.25);

      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: false,
        masterVolume: 0.8,
        sfxVolume: 0.6,
        ambienceVolume: 0.25,
      });
      expect(scene.currentVm.audioMixer).toEqual({
        masterVolume: 0.8,
        sfxVolume: 0.6,
        ambienceVolume: 0.25,
      });

      // dispose() -> create() recreates NightcodexAudio preserving current runtime prefs & reducedStimulus
      scene.create();
      const firstAudio = scene.audio;
      scene.dispose();
      scene.create();
      expect(scene.audio).not.toBe(firstAudio);
      expect(scene.audio.isReducedStimulus()).toBe(true);
      expect(scene.audio.isMuted()).toBe(false);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.8, 5);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(0.6, 5);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(0.25, 5);
    } finally {
      scene.dispose();
    }
  });

  it('never reads or writes localStorage in ?preview= mode, patches preview snapshot audioMixer, and preserves runtime settings across dispose()->create()', () => {
    const storage = new MemoryStorage();
    saveStoredAudioPreferences(
      { muted: true, masterVolume: 0.2, sfxVolume: 0.3, ambienceVolume: 0.4 },
      storage,
    );
    storage.clearSpyCalls();

    const env = installEnv({ search: '?preview=dungeon', storage });
    const scene = createScene(env);
    try {
      expect(scene.isPreview).toBe(true);
      // Constructor must NOT touch localStorage in preview mode
      expect(storage.getCalls.filter((k) => k === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);

      // Uses DEFAULT_AUDIO_PREFERENCES rather than stored prefs
      expect(scene.audio.isMuted()).toBe(DEFAULT_AUDIO_PREFERENCES.muted);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(DEFAULT_AUDIO_PREFERENCES.masterVolume, 5);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(DEFAULT_AUDIO_PREFERENCES.sfxVolume, 5);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(
        DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
        5,
      );

      // Unchanged preview snapshot returns exact frozen reference
      const snap1 = scene.readSnapshot();
      const snap2 = scene.readSnapshot();
      expect(snap1).toBe(snap2);
      expect(snap1.audioMixer).toEqual({
        masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
        sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
        ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
      });

      // Adjusting mixer & mute works live in preview WITHOUT writing localStorage
      scene.create();
      scene.setMasterVolume(0.9);
      scene.setSfxVolume(0.5);
      scene.setAmbienceVolume(0.2);
      scene.toggleMute();

      expect(scene.currentVm.audioMuted).toBe(true);
      expect(scene.currentVm.audioMixer).toEqual({
        masterVolume: 0.9,
        sfxVolume: 0.5,
        ambienceVolume: 0.2,
      });

      // dispose() -> create() preserves preview runtime values without reading/writing storage
      const beforeDispose = scene.audio;
      scene.dispose();
      scene.create();
      expect(scene.audio).not.toBe(beforeDispose);
      expect(scene.audio.isMuted()).toBe(true);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.9, 5);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(0.5, 5);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(0.2, 5);

      expect(storage.getCalls.filter((k) => k === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      // Original stored preferences remain untouched
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.2,
        sfxVolume: 0.3,
        ambienceVolume: 0.4,
      });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Track 1.3 — HUD Audio Mixer & 4 Modal `onUiSound` Wiring
// =============================================================================

describe('Track 1.3 — ExploreScene HUD mixer callbacks & modal onUiSound wiring', () => {
  it('wires HUD mixer sliders, mute toggle, and popover onUiSound end-to-end through mountHud & createLiveViewModelSource', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const unlockSpy = vi.spyOn(scene.audio, 'unlock').mockReturnValue(true);
      const isUnlockedSpy = vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(false);
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      const toggleBtn = env.host.findByClass('nc-audio-mixer-toggle');
      const popover = env.host.findByClass('nc-audio-mixer-popover');
      expect(toggleBtn).not.toBeNull();
      expect(popover).not.toBeNull();

      // 1. Opening mixer popover triggers HUD onUiSound('focus') -> unlock + playCue('ui-click', { variant: 'focus' })
      toggleBtn!.dispatch('click');
      expect(popover!.hidden).toBe(false);
      expect(unlockSpy).toHaveBeenCalled();
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 2. Rapid slider 'input' drags update scene.audio & live ViewModel with ZERO localStorage writes and keep stageDirty === false
      isUnlockedSpy.mockReturnValue(true);
      playCueSpy.mockClear();
      storage.clearSpyCalls();
      scene.stageDirty = false;
      const sliders = popover!.findAll((el) => el.tagName === 'INPUT');
      expect(sliders).toHaveLength(3);
      const [masterSlider, sfxSlider, ambienceSlider] = sliders;

      masterSlider!.value = '72';
      masterSlider!.dispatch('input');
      sfxSlider!.value = '64';
      sfxSlider!.dispatch('input');
      ambienceSlider!.value = '30';
      ambienceSlider!.dispatch('input');

      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.72, 5);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(0.64, 5);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(0.3, 5);
      expect(scene.currentVm.audioMixer).toEqual({
        masterVolume: 0.72,
        sfxVolume: 0.64,
        ambienceVolume: 0.3,
      });
      // Coalesced during drag: 0 localStorage writes AND stageDirty stays false
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(scene.stageDirty).toBe(false);
      // Slider drag input does NOT spam ui-click; change commit flushes localStorage & fires onUiSound('focus') once
      expect(playCueSpy).not.toHaveBeenCalled();
      masterSlider!.dispatch('change');
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: false,
        masterVolume: 0.72,
        sfxVolume: 0.64,
        ambienceVolume: 0.3,
      });
      expect(scene.stageDirty).toBe(false);

      // 2b. R6 #4 & NaN guard: NaN does NOT call audio setter, while repeated same-value STILL forwards to audio setter
      //     (preserving NightcodexAudio desync-recovery retries) with ZERO localStorage writes & stageDirty === false
      const setMasterSpy = vi.spyOn(scene.audio, 'setMasterVolume');
      storage.clearSpyCalls();
      scene.stageDirty = false;
      scene.setMasterVolume(Number.NaN);
      expect(setMasterSpy).not.toHaveBeenCalled();
      masterSlider!.value = '72';
      masterSlider!.dispatch('input');
      expect(setMasterSpy).toHaveBeenCalledTimes(1);
      expect(setMasterSpy).toHaveBeenCalledWith(0.72);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(scene.stageDirty).toBe(false);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.72, 5);

      // Same-value retry on setSfxVolume(0) / setAmbienceVolume(0.3) also forwards to NightcodexAudio without storage/redraw churn
      const setSfxSpy = vi.spyOn(scene.audio, 'setSfxVolume');
      const setAmbSpy = vi.spyOn(scene.audio, 'setAmbienceVolume');
      scene.setSfxVolume(0);
      setSfxSpy.mockClear();
      storage.clearSpyCalls();
      scene.stageDirty = false;
      scene.setSfxVolume(0);
      expect(setSfxSpy).toHaveBeenCalledTimes(1);
      expect(setSfxSpy).toHaveBeenCalledWith(0);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(scene.stageDirty).toBe(false);

      setAmbSpy.mockClear();
      scene.setAmbienceVolume(0.3);
      expect(setAmbSpy).toHaveBeenCalledTimes(1);
      expect(setAmbSpy).toHaveBeenCalledWith(0.3);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      expect(scene.stageDirty).toBe(false);

      // 2c. Popover close, pagehide, visibilitychange(hidden), and dispose() each flush pending dirty audio preferences immediately
      storage.clearSpyCalls();
      sfxSlider!.value = '55';
      sfxSlider!.dispatch('input');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      // Closing popover flushes via onCommitAudioPreferences
      toggleBtn!.dispatch('click');
      expect(popover!.hidden).toBe(true);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.sfxVolume).toBeCloseTo(0.55, 5);

      // Re-open popover and test pagehide flush
      toggleBtn!.dispatch('click');
      storage.clearSpyCalls();
      ambienceSlider!.value = '44';
      ambienceSlider!.dispatch('input');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      env.fireWindowEvent('pagehide');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.ambienceVolume).toBeCloseTo(0.44, 5);

      // Test visibilitychange(hidden) flush
      storage.clearSpyCalls();
      masterSlider!.value = '81';
      masterSlider!.dispatch('input');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      env.doc.visibilityState = 'hidden';
      env.doc.hidden = true;
      env.fireDocumentEvent('visibilitychange');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.masterVolume).toBeCloseTo(0.81, 5);
      env.doc.visibilityState = 'visible';
      env.doc.hidden = false;
      env.fireDocumentEvent('visibilitychange');

      // Test toggleMute keeps stageDirty === false and flushes immediately
      scene.stageDirty = false;
      storage.clearSpyCalls();
      sfxSlider!.value = '33';
      sfxSlider!.dispatch('input');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      scene.toggleMute();
      expect(scene.stageDirty).toBe(false);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.81,
        sfxVolume: 0.33,
        ambienceVolume: 0.44,
      });

      // Test dispose() flushes pending dirty audio preferences BEFORE disposing audio
      storage.clearSpyCalls();
      ambienceSlider!.value = '19';
      ambienceSlider!.dispatch('input');
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      scene.dispose();
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.ambienceVolume).toBeCloseTo(0.19, 5);

      // Recreate so step 3 runs against a live scene
      scene.create();

      // 3. Live ViewModel getAudioMixer safely tolerates a partial scene.audio stub
      const origAudio = scene.audio;
      scene.audio = {} as unknown as NightcodexAudio;
      try {
        const partialVm = scene.readSnapshot();
        expect(partialVm.audioMuted).toBe(false);
        expect(partialVm.audioMixer).toEqual({
          masterVolume: DEFAULT_AUDIO_PREFERENCES.masterVolume,
          sfxVolume: DEFAULT_AUDIO_PREFERENCES.sfxVolume,
          ambienceVolume: DEFAULT_AUDIO_PREFERENCES.ambienceVolume,
        });
      } finally {
        scene.audio = origAudio;
      }
    } finally {
      scene.dispose();
    }
  });

  it('wires onUiSound into altarOfferModal, eliteTrialModal, baseCampOverlay, and chronicleModal', () => {
    const env = installEnv();
    const scene = createScene(env);
    try {
      scene.create();
      const unlockSpy = vi.spyOn(scene.audio, 'unlock').mockReturnValue(false);
      vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(false);
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      const baseRun = createRun(9012, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        altarMode: true,
        eliteTrialMode: true,
      });

      // (a) altarOfferModal: ArrowRight focus navigation fires onUiSound('focus')
      const altarNode: AltarNode = {
        id: 'altar_test_1',
        kind: 'vitality_pact',
        pos: { ...baseRun.dungeon.playerPos },
        used: false,
        hpCostPct: 20,
      };
      scene.runState = {
        ...baseRun,
        phase: 'explore',
        altarMode: true,
        pendingAltarId: altarNode.id,
        dungeon: { ...baseRun.dungeon, altars: [altarNode] },
      };
      scene.refreshViewModel();
      playCueSpy.mockClear();
      unlockSpy.mockClear();
      env.fireWindowKey('ArrowRight', 'ArrowRight');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // (b) eliteTrialModal: ArrowRight focus navigation fires onUiSound('focus')
      const trialNode: EliteTrialNode = {
        id: 'et_test_1',
        kind: 'echo_duel',
        pos: { ...baseRun.dungeon.playerPos },
        resolved: false,
        rewardKind: 'rare_relic',
      };
      scene.runState = {
        ...baseRun,
        phase: 'explore',
        altarMode: false,
        pendingAltarId: undefined,
        eliteTrialMode: true,
        pendingEliteTrialId: trialNode.id,
        dungeon: { ...baseRun.dungeon, eliteTrials: [trialNode] },
      };
      scene.refreshViewModel();
      playCueSpy.mockClear();
      unlockSpy.mockClear();
      env.fireWindowKey('ArrowRight', 'ArrowRight');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // Clear pending trial before testing Base Camp and Chronicle
      scene.runState = {
        ...baseRun,
        pendingAltarId: undefined,
        pendingEliteTrialId: undefined,
      };
      scene.baseCampOpen = true;
      scene.refreshViewModel();

      // (c) baseCampOverlay: clicking a clan filter chip fires onUiSound('focus')
      const clanChip = env.host
        .findAll((el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === 'echo')[0];
      expect(clanChip).toBeDefined();
      playCueSpy.mockClear();
      unlockSpy.mockClear();
      clanChip!.dispatch('click');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // (d) chronicleModal: clicking merge import with empty backup input fires onUiSound('focus')
      scene.openChronicle();
      const mergeBtn = env.host.findByClass('nc-chronicle-import-merge-btn');
      expect(mergeBtn).not.toBeNull();
      playCueSpy.mockClear();
      unlockSpy.mockClear();
      mergeBtn!.dispatch('click');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Track 1.3 — EliteTrial `leave` Double-Click Fix
// =============================================================================

describe('Track 1.3 — EliteTrial leave plays ui-click (focus) once live without breaking direct feedback tests', () => {
  function makePendingEliteTrialRun(): RunState {
    const base = createRun(7711, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      eliteTrialMode: true,
    });
    const trial: EliteTrialNode = {
      id: 'et_live_1',
      kind: 'echo_duel',
      pos: { ...base.dungeon.playerPos },
      resolved: false,
      rewardKind: 'rare_relic',
    };
    return {
      ...base,
      phase: 'explore',
      eliteTrialMode: true,
      pendingEliteTrialId: trial.id,
      dungeon: {
        ...base.dungeon,
        eliteTrials: [trial],
      },
    };
  }

  it('plays ui-click (focus) exactly once on live handleEliteTrialChoice(leave) while preserving direct triggerFeedbackForStep playback', () => {
    const env = installEnv();
    const scene = createScene(env);
    try {
      scene.runState = makePendingEliteTrialRun();
      scene.refreshViewModel();

      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      // 1. Live modal choice 'leave' -> handleEliteTrialChoice plays focus once and suppresses duplicate from elite_trial_resolved
      scene.handleEliteTrialChoice('leave');
      const focusCalls = playCueSpy.mock.calls.filter(
        ([cue, opts]) => cue === 'ui-click' && (opts as { variant?: string } | undefined)?.variant === 'focus',
      );
      expect(focusCalls).toHaveLength(1);
      expect(scene.suppressNextEliteTrialLeaveClick).toBe(false);
      expect(scene.runState?.pendingEliteTrialId).toBeUndefined();

      // 2. Direct triggerFeedbackForStep call still emits ui-click (focus) once
      playCueSpy.mockClear();
      const resolvedEvents: readonly SimEvent[] = [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: 'et_live_1',
          kind: 'echo_duel',
          rewardKind: 'rare_relic',
          choice: 'leave',
        },
      ];
      scene.triggerFeedbackForStep(
        { ...scene.runState!, eliteTrialMode: true, lastEvents: resolvedEvents },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 3. Exception during dispatch still resets suppressNextEliteTrialLeaveClick via finally
      scene.runState = makePendingEliteTrialRun();
      const throwingDispatch = vi.spyOn(scene, 'dispatch').mockImplementationOnce(() => {
        expect(scene.suppressNextEliteTrialLeaveClick).toBe(true);
        throw new Error('simulated dispatch failure');
      });
      expect(() => scene.handleEliteTrialChoice('leave')).toThrow('simulated dispatch failure');
      expect(throwingDispatch).toHaveBeenCalledTimes(1);
      expect(scene.suppressNextEliteTrialLeaveClick).toBe(false);

      // 4. clearTransientFloorAndBattleRefs and teardownResources also reset the flag
      scene.suppressNextEliteTrialLeaveClick = true;
      scene.clearTransientFloorAndBattleRefs();
      expect(scene.suppressNextEliteTrialLeaveClick).toBe(false);

      scene.suppressNextEliteTrialLeaveClick = true;
      scene.teardownResources(false);
      expect(scene.suppressNextEliteTrialLeaveClick).toBe(false);

      // 5. accept choice plays ui-click (confirm) once and keeps guard false
      scene.runState = makePendingEliteTrialRun();
      playCueSpy.mockClear();
      const dispatchStub = vi.spyOn(scene, 'dispatch').mockImplementationOnce(() => {});
      scene.handleEliteTrialChoice('accept');
      expect(dispatchStub).toHaveBeenCalledWith({
        type: 'choose_elite_trial',
        choice: 'accept',
      });
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(scene.suppressNextEliteTrialLeaveClick).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Track 1.2 — Visibility Suspension vs Window Blur
// =============================================================================

describe('Track 1.2 — handleVisibilityChange audio suspension vs handleWindowBlur', () => {
  it('suspends on visibilityState=hidden even when document.hidden is undefined, resumes on visible, and never suspends on handleWindowBlur', () => {
    const env = installEnv({
      initialVisibilityState: 'visible',
      initialHidden: undefined,
    });
    const scene = createScene(env);
    try {
      scene.create();
      const suspendSpy = vi.spyOn(scene.audio, 'setBackgroundSuspended');

      // 1. visibilityState = 'hidden' with document.hidden === undefined -> suspends
      env.doc.visibilityState = 'hidden';
      env.doc.hidden = undefined;
      env.fireDocumentEvent('visibilitychange');
      expect(suspendSpy).toHaveBeenLastCalledWith(true);
      expect(scene.audio.isBackgroundSuspended()).toBe(true);

      // 2. visibilityState = 'visible' -> resumes
      env.doc.visibilityState = 'visible';
      env.doc.hidden = false;
      env.fireDocumentEvent('visibilitychange');
      expect(suspendSpy).toHaveBeenLastCalledWith(false);
      expect(scene.audio.isBackgroundSuspended()).toBe(false);

      // 3. document.hidden === true (even if visibilityState lags) -> suspends
      env.doc.hidden = true;
      env.fireDocumentEvent('visibilitychange');
      expect(suspendSpy).toHaveBeenLastCalledWith(true);
      expect(scene.audio.isBackgroundSuspended()).toBe(true);

      // 4. handleWindowBlur (also bound to contextmenu) must NOT suspend or toggle audio
      suspendSpy.mockClear();
      env.doc.hidden = false;
      scene.audio.setBackgroundSuspended(false);
      suspendSpy.mockClear();
      scene.handleWindowBlur();
      expect(suspendSpy).not.toHaveBeenCalled();
      expect(scene.audio.isBackgroundSuspended()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('registers and tears down visibilitychange listener in ?preview= mode without flushing saves', () => {
    const storage = new MemoryStorage();
    const env = installEnv({
      search: '?preview=battle',
      storage,
      initialVisibilityState: 'visible',
      initialHidden: false,
    });
    const scene = createScene(env);
    try {
      scene.create();
      expect(env.documentListeners.some((l) => l.type === 'visibilitychange')).toBe(true);

      const suspendSpy = vi.spyOn(scene.audio, 'setBackgroundSuspended');
      const flushSpy = vi.spyOn(
        scene as unknown as { flushSaveSilently: () => void },
        'flushSaveSilently',
      );
      storage.clearSpyCalls();

      env.doc.visibilityState = 'hidden';
      env.fireDocumentEvent('visibilitychange');
      expect(suspendSpy).toHaveBeenLastCalledWith(true);
      expect(flushSpy).not.toHaveBeenCalled();
      expect(storage.setCalls).toHaveLength(0);

      env.doc.visibilityState = 'visible';
      env.fireDocumentEvent('visibilitychange');
      expect(suspendSpy).toHaveBeenLastCalledWith(false);
      expect(flushSpy).not.toHaveBeenCalled();
      expect(storage.setCalls).toHaveLength(0);

      scene.dispose();
      expect(env.documentListeners.some((l) => l.type === 'visibilitychange')).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('syncs current document visibility on create() after hidden shutdown and flushes saves only when hidden in live mode (Wave 1 Review Finding #1)', () => {
    const storage = new MemoryStorage();
    const env = installEnv({
      storage,
      initialVisibilityState: 'visible',
      initialHidden: false,
    });
    const scene = createScene(env);
    try {
      scene.create();
      const flushSpy = vi.spyOn(
        scene as unknown as { flushSaveSilently: () => void },
        'flushSaveSilently',
      );

      // 1. Live mode hidden -> suspends audio and flushes save once
      env.doc.visibilityState = 'hidden';
      env.fireDocumentEvent('visibilitychange');
      expect(scene.audio.isBackgroundSuspended()).toBe(true);
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // 2. Shutdown while hidden (audio stays alive with backgroundSuspended === true, listener detached)
      scene.handleSceneShutdown();
      expect(scene.audio.isBackgroundSuspended()).toBe(true);
      expect(env.documentListeners.some((l) => l.type === 'visibilitychange')).toBe(false);

      // 3. Tab becomes visible while scene is shut down, then create() runs again -> MUST clear backgroundSuspended!
      env.doc.visibilityState = 'visible';
      env.doc.hidden = false;
      scene.create();
      expect(scene.audio.isBackgroundSuspended()).toBe(false);
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // 4. Re-creating while tab is already hidden -> MUST immediately sync backgroundSuspended === true
      scene.handleSceneShutdown();
      env.doc.visibilityState = 'hidden';
      env.doc.hidden = true;
      scene.create();
      expect(scene.audio.isBackgroundSuspended()).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('marks direct-canvas stageDirty=true and resumes audio when document.hidden flips true->false with visibilityState=undefined (R5-B Known B)', () => {
    const env = installEnv({
      initialVisibilityState: 'visible',
      initialHidden: false,
    });
    const scene = createScene(env);
    try {
      scene.create();
      scene.usingDirectGameCanvas = true;
      scene.stageDirty = false;
      env.doc.visibilityState = undefined;

      env.doc.hidden = true;
      env.fireDocumentEvent('visibilitychange');
      expect(scene.audio.isBackgroundSuspended()).toBe(true);
      expect(scene.stageDirty).toBe(false);

      env.doc.hidden = false;
      env.fireDocumentEvent('visibilitychange');
      expect(scene.audio.isBackgroundSuspended()).toBe(false);
      expect(scene.stageDirty).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Track 2.2 — Ambience Floor Theme, Smooth Fade-Out & Partial-Stub Safety
// =============================================================================

describe('Track 2.2 — syncAmbience floor theme, boss mode, smooth fadeOutAmbience & partial stubs', () => {
  it('syncs all 5 floor themes, switches normal/boss modes, and fades out on victory/gameover', () => {
    const env = installEnv();
    const scene = createScene(env);
    try {
      vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(true);
      const setThemeSpy = vi.spyOn(scene.audio, 'setAmbienceFloorTheme');
      const startSpy = vi.spyOn(scene.audio, 'startAmbience').mockReturnValue(true);
      const fadeOutSpy = vi.spyOn(scene.audio, 'fadeOutAmbience');
      const stopSpy = vi.spyOn(scene.audio, 'stopAmbience');

      const base = createRun(5150, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        floorThemeMode: true,
      });

      // 1. All 5 floor themes when floorThemeMode === true
      for (const ruleId of AMBIENCE_FLOOR_THEMES) {
        setThemeSpy.mockClear();
        startSpy.mockClear();
        scene.runState = {
          ...base,
          phase: 'explore',
          floorThemeMode: true,
          floorTheme: {
            ...base.floorTheme!,
            ruleId: ruleId as AmbienceFloorTheme,
          },
          dungeon: { ...base.dungeon, isBossFloor: false },
        };
        scene.currentVm = { ...scene.currentVm, phase: 'explore', battle: null };
        scene.syncAmbience();
        expect(setThemeSpy).toHaveBeenCalledWith(ruleId);
        expect(startSpy).toHaveBeenCalledWith('normal');
      }

      // 2. Boss floor & boss battle switch to 'boss'
      setThemeSpy.mockClear();
      startSpy.mockClear();
      scene.runState = {
        ...base,
        phase: 'explore',
        floorThemeMode: true,
        floorTheme: { ...base.floorTheme!, ruleId: 'corrode_tide' },
        dungeon: { ...base.dungeon, isBossFloor: true },
      };
      scene.syncAmbience();
      expect(setThemeSpy).toHaveBeenCalledWith('corrode_tide');
      expect(startSpy).toHaveBeenCalledWith('boss');

      // Non-boss floor with an active boss battle also switches to 'boss'
      setThemeSpy.mockClear();
      startSpy.mockClear();
      scene.runState = {
        ...base,
        phase: 'battle',
        floorThemeMode: true,
        floorTheme: { ...base.floorTheme!, ruleId: 'bell_echo' },
        dungeon: { ...base.dungeon, isBossFloor: false },
      };
      scene.currentVm = {
        ...scene.currentVm,
        phase: 'battle',
        battle: { isBoss: true } as unknown as UiViewModel['battle'],
      };
      scene.syncAmbience();
      expect(setThemeSpy).toHaveBeenCalledWith('bell_echo');
      expect(startSpy).toHaveBeenCalledWith('boss');

      // 3. floorThemeMode disabled falls back to 'standard_lantern'
      setThemeSpy.mockClear();
      startSpy.mockClear();
      scene.runState = {
        ...base,
        phase: 'explore',
        floorThemeMode: false,
        dungeon: { ...base.dungeon, isBossFloor: false },
      };
      scene.currentVm = { ...scene.currentVm, phase: 'explore', battle: null };
      scene.syncAmbience();
      expect(setThemeSpy).toHaveBeenCalledWith('standard_lantern');
      expect(startSpy).toHaveBeenCalledWith('normal');

      // 4. Victory & gameover invoke fadeOutAmbience() (NOT startAmbience)
      for (const terminalPhase of ['victory', 'gameover'] as const) {
        startSpy.mockClear();
        fadeOutSpy.mockClear();
        setThemeSpy.mockClear();
        scene.runState = { ...base, phase: terminalPhase };
        scene.syncAmbience();
        expect(fadeOutSpy).toHaveBeenCalledTimes(1);
        expect(startSpy).not.toHaveBeenCalled();
        expect(setThemeSpy).not.toHaveBeenCalled();
      }

      // 5. Shutdown calls synchronous stopAmbience(); destroy calls synchronous dispose() (NOT fadeOutAmbience)
      fadeOutSpy.mockClear();
      stopSpy.mockClear();
      scene.create();
      scene.handleSceneShutdown();
      expect(stopSpy).toHaveBeenCalledTimes(1);
      expect(fadeOutSpy).not.toHaveBeenCalled();

      const disposeSpy = vi.spyOn(scene.audio, 'dispose');
      scene.handleSceneDestroy();
      expect(disposeSpy).toHaveBeenCalledTimes(1);
      expect(fadeOutSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('fades out ambience in ?preview=settlement and safely tolerates partial scene.audio stubs', () => {
    const env = installEnv({ search: '?preview=settlement' });
    const scene = createScene(env);
    try {
      vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(true);
      const fadeOutSpy = vi.spyOn(scene.audio, 'fadeOutAmbience');
      const startSpy = vi.spyOn(scene.audio, 'startAmbience');
      scene.syncAmbience();
      expect(fadeOutSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).not.toHaveBeenCalled();

      // Partial stub without fadeOutAmbience falls back to stopAmbience()
      const origAudio = scene.audio;
      const stopAmbience = vi.fn();
      scene.audio = {
        isUnlocked: () => true,
        stopAmbience,
      } as unknown as NightcodexAudio;
      scene.syncAmbience();
      expect(stopAmbience).toHaveBeenCalledTimes(1);

      // Completely empty partial stub never throws on any Wave 1 method
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => scene.syncAmbience()).not.toThrow();
      expect(() => scene.toggleMute()).not.toThrow();
      expect(() => scene.setMasterVolume(0.5)).not.toThrow();
      expect(() => scene.setSfxVolume(0.5)).not.toThrow();
      expect(() => scene.setAmbienceVolume(0.5)).not.toThrow();
      env.doc.visibilityState = 'hidden';
      expect(() => scene.handleVisibilityChange()).not.toThrow();
      expect(() => scene.readSnapshot()).not.toThrow();

      scene.audio = origAudio;
    } finally {
      scene.dispose();
    }
  });

  it('preserves stored localStorage preferences on live-mode partial audio stubs, resumes ambience after settlement restart, and tolerates null floorTheme/dungeon/currentVm (Wave 1 Review Findings #2 & #3)', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      AUDIO_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        muted: true,
        masterVolume: 0.3,
        sfxVolume: 0.4,
        ambienceVolume: 0.5,
      }),
    );
    const env = installEnv({ storage });
    const scene = createScene(env);
    const origAudio = scene.audio;
    try {
      storage.clearSpyCalls();

      // 1. Live-mode empty stub `{}` MUST NOT clobber stored preferences with defaults
      scene.audio = {} as unknown as NightcodexAudio;
      scene.toggleMute();
      scene.setMasterVolume(0.9);
      scene.setSfxVolume(0.9);
      scene.setAmbienceVolume(0.9);
      expect(storage.setCalls).toHaveLength(0);
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.3,
        sfxVolume: 0.4,
        ambienceVolume: 0.5,
      });

      // 2. Partial stub with only isMuted() merges ONLY muted without overwriting stored volumes
      let stubMuted = false;
      scene.audio = {
        isMuted: () => stubMuted,
        toggleMuted: () => {
          stubMuted = !stubMuted;
          return stubMuted;
        },
      } as unknown as NightcodexAudio;
      scene.toggleMute();
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: true,
        masterVolume: 0.3,
        sfxVolume: 0.4,
        ambienceVolume: 0.5,
      });
      scene.toggleMute();
      expect(loadStoredAudioPreferences(storage)).toEqual({
        muted: false,
        masterVolume: 0.3,
        sfxVolume: 0.4,
        ambienceVolume: 0.5,
      });

      // 3. Partial stub on dispose() -> create() falls back cleanly to stored prefs in readCurrentAudioPreferences()
      scene.audio = origAudio;
      scene.handleSceneDestroy();
      scene.audio = {} as unknown as NightcodexAudio;
      scene.create();
      expect(scene.audio.isMuted()).toBe(false);
      expect(scene.audio.getMasterVolume()).toBeCloseTo(0.3, 6);
      expect(scene.audio.getSfxVolume()).toBeCloseTo(0.4, 6);
      expect(scene.audio.getAmbienceVolume()).toBeCloseTo(0.5, 6);

      // 4. Null-safe syncAmbience when floorThemeMode=true with floorTheme=undefined or missing dungeon/currentVm
      vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(true);
      const setThemeSpy = vi.spyOn(scene.audio, 'setAmbienceFloorTheme');
      const startSpy = vi.spyOn(scene.audio, 'startAmbience').mockReturnValue(true);
      const fadeOutSpy = vi.spyOn(scene.audio, 'fadeOutAmbience');

      const base = createRun(777, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        floorThemeMode: true,
      });
      scene.runState = {
        ...base,
        phase: 'explore',
        floorThemeMode: true,
        floorTheme: undefined,
        dungeon: undefined as unknown as typeof base.dungeon,
      };
      scene.currentVm = undefined as unknown as UiViewModel;
      expect(() => scene.syncAmbience()).not.toThrow();
      expect(setThemeSpy).toHaveBeenCalledWith('standard_lantern');
      expect(startSpy).toHaveBeenCalledWith('normal');

      // 5. Settlement (victory) fadeOutAmbience -> restart run resumes 'normal' ambience
      fadeOutSpy.mockClear();
      startSpy.mockClear();
      scene.runState = { ...base, phase: 'victory' };
      scene.syncAmbience();
      expect(fadeOutSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).not.toHaveBeenCalled();

      // Simulate restart transition back to Floor 1 explore (as launchHubRun does)
      scene.runState = { ...base, phase: 'explore', dungeon: { ...base.dungeon, isBossFloor: false } };
      scene.syncAmbience();
      expect(startSpy).toHaveBeenCalledWith('normal');
    } finally {
      if (typeof scene.audio?.dispose !== 'function') {
        scene.audio = origAudio;
      }
      scene.dispose();
    }
  });

  it('survives empty {} scene.audio stub across triggerFeedbackForStep, teardownResources(false), and scene.dispose() without restoring origAudio (R5-B Fresh #2)', () => {
    const env = installEnv();
    const scene = createScene(env);
    scene.create();
    const base = createRun(8811, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      floorThemeMode: true,
      trapMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      battleRewardMode: true,
      sanctuaryMode: true,
      vaultMode: true,
    });

    // Replace audio with completely empty {} stub and NEVER restore origAudio
    scene.audio = {} as unknown as NightcodexAudio;
    expect(() => {
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 12,
          floor: 5,
          maxFloors: 5,
          phase: 'explore',
          lastEvents: [
            { type: 'moved', from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, dir: 'right' },
            { type: 'shrine_claimed', shrineId: 's1', healed: 10 },
            { type: 'battle_reward_claimed', choiceIndex: 0, kind: 'heal' },
            { type: 'sanctuary_resolved', sanctuaryId: 'san1', choice: 'kindle' },
            { type: 'vault_resolved', vaultId: 'v1', choice: 'skim', healed: 5 },
            { type: 'altar_resolved', altarId: 'al1', kind: 'vitality_pact', effect: 'left' },
            { type: 'secret_room_revealed', roomId: 'sr1', pos: { x: 1, y: 1 } },
            { type: 'secret_room_claimed', roomId: 'sr1', healAmount: 8 },
            { type: 'trap_triggered', trapId: 'tr1', kind: 'spike_plate', pos: { x: 1, y: 0 }, damage: 4 },
            { type: 'corrode_tide_surge', pos: { x: 1, y: 0 }, damage: 3 },
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'floor_descended', floor: 3, isBossFloor: true },
            { type: 'fled', succeeded: true },
            { type: 'active_switched', fromIndex: 0, toIndex: 1 },
            { type: 'encounter_triggered', encounterId: 'e1', tier: 'normal' },
            { type: 'run_restarted', seed: 99 },
            { type: 'action_ignored', reason: 'pact_condition_not_met' },
          ] as unknown as readonly SimEvent[],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );
    }).not.toThrow();
    expect(() => scene.teardownResources(false)).not.toThrow();
    expect(() => scene.dispose()).not.toThrow();

    // Also verify direct scene.dispose() on a non-cleaned-up scene with empty {} stub
    const scene2 = createScene(env);
    scene2.create();
    scene2.audio = {} as unknown as NightcodexAudio;
    expect(() => scene2.dispose()).not.toThrow();

    // 2aa77424 #1 & R6 #7: empty {} audio stub injected BEFORE create() must survive create() (prewarmFloorAssets), syncMotionStimulusMode(), toggleMotionMode(), and dispose()
    const scene3 = createScene(env);
    scene3.audio = {} as unknown as NightcodexAudio;
    expect(() => scene3.create()).not.toThrow();
    expect(() => scene3.syncMotionStimulusMode()).not.toThrow();
    expect(() => scene3.toggleMotionMode()).not.toThrow();
    expect(() => scene3.dispose()).not.toThrow();
  });

  it('2aa77424 #3 (P2): 150ms debounce timer writes to storage, skips modal .update(), flushes on same-value direct call, and never arms timers after dispose()', () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      vi.spyOn(scene.audio, 'isUnlocked').mockReturnValue(true);
      const shrineUpdateSpy = scene.shrineOfferModal
        ? vi.spyOn(scene.shrineOfferModal, 'update')
        : null;

      // 1. Deferred drag skips modal.update(), waits 150ms, then flushes exactly once
      storage.clearSpyCalls();
      shrineUpdateSpy?.mockClear();
      scene.setMasterVolume(0.66, true);
      expect(shrineUpdateSpy?.mock.calls.length ?? 0).toBe(0);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      vi.advanceTimersByTime(149);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.masterVolume).toBeCloseTo(0.66, 5);

      // 2. Direct synchronous same-value call while dirty flushes pending drag immediately
      storage.clearSpyCalls();
      scene.setSfxVolume(0.42, true);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
      scene.setSfxVolume(0.42, false);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(1);
      expect(loadStoredAudioPreferences(storage)?.sfxVolume).toBeCloseTo(0.42, 5);

      // 3. Post-dispose deferred volume calls must NOT arm any 150ms timer or leak writes
      scene.dispose();
      storage.clearSpyCalls();
      scene.setAmbienceVolume(0.22, true);
      expect(scene.pendingAudioPrefsTimer).toBeNull();
      vi.advanceTimersByTime(500);
      expect(storage.setCalls.filter((c) => c.key === AUDIO_PREFERENCES_STORAGE_KEY)).toHaveLength(0);
    } finally {
      scene.dispose();
      vi.useRealTimers();
    }
  });

  it('R7 #1 (P1): KeyM yields while blocking modals (altarOfferModal, chronicleModal, baseCampOverlay) are open and toggles mute when clear', () => {
    const env = installEnv();
    const scene = createScene(env);
    try {
      scene.create();
      expect(scene.audio.isMuted()).toBe(false);

      const baseRun = createRun(9071, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        altarMode: true,
        eliteTrialMode: true,
      });

      // 1. altarOfferModal open -> KeyM must NOT toggle mute
      const altarNode: AltarNode = {
        id: 'altar_keym_1',
        kind: 'vitality_pact',
        pos: { ...baseRun.dungeon.playerPos },
        used: false,
        hpCostPct: 20,
      };
      scene.runState = {
        ...baseRun,
        phase: 'explore',
        altarMode: true,
        pendingAltarId: altarNode.id,
        dungeon: { ...baseRun.dungeon, altars: [altarNode] },
      };
      scene.refreshViewModel();
      expect(scene.altarOfferModal?.isOpen()).toBe(true);
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);

      // Clear altar modal before testing chronicleModal
      scene.runState = {
        ...baseRun,
        phase: 'explore',
        altarMode: false,
        pendingAltarId: undefined,
      };
      scene.refreshViewModel();
      expect(scene.altarOfferModal?.isOpen()).toBe(false);

      // 2. chronicleModal open -> KeyM must NOT toggle mute
      scene.openChronicle();
      expect(scene.chronicleModal?.isOpen()).toBe(true);
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);
      scene.chronicleModal?.close();
      expect(scene.chronicleModal?.isOpen()).toBe(false);

      // 3. baseCampOverlay open -> KeyM must NOT toggle mute
      scene.baseCampOpen = true;
      scene.refreshViewModel();
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);

      // 4. Close all modals -> KeyM toggles mute on and off cleanly
      scene.baseCampOpen = false;
      scene.refreshViewModel();
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(true);
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('R7 #6a (P2): openChronicle(), toggleCodex(), and selectBattleTarget() survive empty {} scene.audio stub without throwing', () => {
    const env = installEnv();
    const scene = createScene(env);
    try {
      scene.create();
      const baseRun = createRun(9076, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });
      const sampleEnemy = {
        ...baseRun.party.members[0]!,
        uid: 'foe_stub_0',
        hp: 40,
        maxHp: 40,
        shield: 0,
      };

      // Inject empty {} audio stub and exercise every previously unguarded UI cue path
      scene.audio = {} as unknown as NightcodexAudio;

      expect(() => scene.openChronicle()).not.toThrow();
      expect(scene.chronicleModal?.isOpen()).toBe(true);
      scene.chronicleModal?.close();

      expect(() => scene.toggleCodex()).not.toThrow();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(() => scene.toggleCodex()).not.toThrow();
      expect(scene.codexModal?.isOpen()).toBe(false);

      scene.runState = {
        ...baseRun,
        phase: 'battle',
        battle: {
          encounterId: 'enc_stub_audio',
          turn: 1,
          awaitingAction: 'player',
          enemies: [sampleEnemy],
          enemyIntents: [],
          isBoss: false,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: sampleEnemy.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: {
              baseBp: 2500,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            bondCondition: null,
            conditionMet: true,
          },
          allowEvade: true,
        },
      };
      expect(() => scene.selectBattleTarget(0)).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('R8 #3 (P2): opening chronicleModal or codexModal while audio mixer is open immediately closes mixerPopover silently without extra pointer sound', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const toggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = env.host.findByClass('nc-audio-mixer-popover')!;
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      // 1. Open mixer popover -> then openChronicle() must close popover immediately
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      playCueSpy.mockClear();

      scene.openChronicle();
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      // Only confirm sound from openChronicle, NO extra focus click from mixer close
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // Close chronicle, re-open mixer -> then toggleCodex() must also close popover immediately
      env.fireWindowKey('Escape', 'Escape');
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      playCueSpy.mockClear();

      scene.toggleCodex();
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
    } finally {
      scene.dispose();
    }
  });

  it('R9 #5 / R90-5 (P2): KeyM yields when non-elite pending offers (pendingShrineOffer / pendingBattleReward) are active even before DOM modal opens', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      expect(scene.audio.isMuted()).toBe(false);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. Real window KeyM with pendingShrineOffer set on runState BEFORE DOM modal mounts -> BOTH hud.ts and ExploreScene yield
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'sh_r90_5',
          relicIds: [firstRelic.id],
        },
      };
      expect(scene.shrineOfferModal).not.toBeNull();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);

      // 2. Full window KeyM once refreshViewModel() opens shrineOfferModal -> BOTH hud.ts and ExploreScene yield
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(false);

      // 3. Clear pendingShrineOffer & refresh -> KeyM toggles mute cleanly again
      scene.runState = {
        ...scene.runState!,
        pendingShrineOffer: null,
      };
      scene.refreshViewModel();
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('R10 #1 (P1), R13 #5 (P2) & R102-Play-1: real BattleEntranceDirector blocks topbar mixer click, ignores window KeyM (no mute & no accidental entrance skip), and resumes KeyM mute after explicit Space skip', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      expect(scene.audio.isMuted()).toBe(false);
      const popover = env.host.findByClass('nc-audio-mixer-popover')!;
      const toggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      expect(popover).not.toBeNull();
      expect(toggleBtn).not.toBeNull();
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      const prevState = scene.runState!;
      const lead = prevState.party.members[0]!;
      const nextBattleState: RunState = {
        ...prevState,
        tick: prevState.tick + 1,
        phase: 'battle',
        battle: {
          encounterId: 'enc_r10_1_real',
          awaitingAction: 'player',
          turn: 1,
          enemies: [lead],
          enemyIntents: [],
          isBoss: false,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: lead.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          allowEvade: true,
        },
        lastEvents: [],
      };

      const internals = scene as unknown as {
        updatePresentationState(
          input: unknown,
          prev: RunState,
          next: RunState,
          prevBattleView: null,
        ): void;
        battleEntrance: { isInputLocked(): boolean };
        skipBattleEntrance(): void;
      };
      let skipCalls = 0;
      const origSkip = internals.skipBattleEntrance.bind(scene);
      internals.skipBattleEntrance = () => {
        skipCalls += 1;
        origSkip();
      };

      // Drive real BattleEntranceDirector via explore -> battle transition
      scene.runState = nextBattleState;
      internals.updatePresentationState({ type: 'wait' }, prevState, nextBattleState, null);
      expect(internals.battleEntrance.isInputLocked()).toBe(true);

      // Clicking topbar 调音 while battleEntrance is active MUST NOT open mixer or hijack focus
      playCueSpy.mockClear();
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(
        (document.activeElement as { readonly tagName?: string } | null)?.tagName,
      ).not.toBe('INPUT');
      expect(playCueSpy).not.toHaveBeenCalled();

      // Dispatch real window KeyM while battleEntrance input is locked -> safely ignored (neither mutes via hud.ts nor aborts entrance)
      env.fireWindowKey('KeyM', 'm');
      expect(skipCalls).toBe(0);
      expect(internals.battleEntrance.isInputLocked()).toBe(true);
      expect(scene.audio.isMuted()).toBe(false);

      // Explicit Space skips battleEntrance cleanly without muting
      env.fireWindowKey('Space', ' ');
      expect(skipCalls).toBe(1);
      expect(internals.battleEntrance.isInputLocked()).toBe(false);
      expect(scene.audio.isMuted()).toBe(false);

      // Once entrance finishes, window KeyM toggles mute normally and mixer toggle can open
      env.fireWindowKey('KeyM', 'm');
      expect(scene.audio.isMuted()).toBe(true);
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('R11 B-1 (P2) & R12 A-1 (P2): real window KeyC, toggleCodex(), and openChronicle() yield while pending sanctuary or vault offers exist pre-DOM, and pre-DOM KeyS/Digit1/Digit2/Escape never blindly dispatch choices', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      expect(scene.codexModal).not.toBeNull();
      expect(scene.codexModal?.isOpen()).toBe(false);
      expect(scene.chronicleModal?.isOpen()).toBe(false);
      const dispatchSpy = vi.spyOn(
        scene as unknown as { dispatch: (input: unknown) => void },
        'dispatch',
      );
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      // 1. Pending sanctuary offer BEFORE refreshViewModel() opens sanctuaryModal ->
      //    KeyC/toggleCodex/openChronicle yield AND KeyS/Digit1/Digit2/Escape MUST NOT dispatch choose_sanctuary!
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanc_r11_b1',
        pendingVaultId: undefined,
      };
      dispatchSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(false);
      (scene as unknown as { openChronicle: () => void }).openChronicle();
      expect(scene.chronicleModal?.isOpen()).toBe(false);
      for (const [code, key] of [
        ['KeyS', 's'],
        ['Digit1', '1'],
        ['Digit2', '2'],
        ['Digit0', '0'],
        ['Escape', 'Escape'],
      ] as const) {
        env.fireWindowKey(code, key);
      }
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(playCueSpy).not.toHaveBeenCalled();

      // 2. Pending vault offer BEFORE refreshViewModel() opens vaultOfferModal ->
      //    KeyC/toggleCodex/openChronicle yield AND KeyS/Digit1/Digit2/Escape MUST NOT dispatch choose_vault!
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        sanctuaryMode: false,
        pendingSanctuaryId: undefined,
        vaultMode: true,
        pendingVaultId: 'vault_r11_b1',
      };
      dispatchSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(false);
      (scene as unknown as { openChronicle: () => void }).openChronicle();
      expect(scene.chronicleModal?.isOpen()).toBe(false);
      for (const [code, key] of [
        ['KeyS', 's'],
        ['Digit1', '1'],
        ['Digit2', '2'],
        ['Digit0', '0'],
        ['Escape', 'Escape'],
      ] as const) {
        env.fireWindowKey(code, key);
      }
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(playCueSpy).not.toHaveBeenCalled();

      // 3. Clear pending offers -> real window KeyC opens Codex cleanly
      scene.runState = {
        ...scene.runState!,
        pendingVaultId: undefined,
      };
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('R11 B-2 (P3) & R102-Play-1: initiating battleEntrance silently closes an open audio mixer and blurs its range slider so KeyM stays ignored while explicit Space skips entrance instead of being dropped', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const popover = env.host.findByClass('nc-audio-mixer-popover')!;
      const toggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      expect(popover).not.toBeNull();
      expect(toggleBtn).not.toBeNull();

      // Open mixer -> auto-focuses <input type="range"> master slider
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      const getActiveTag = (): string | undefined =>
        (document.activeElement as { readonly tagName?: string } | null)?.tagName;
      expect(getActiveTag()).toBe('INPUT');

      const prevState = scene.runState!;
      const lead = prevState.party.members[0]!;
      const nextBattleState: RunState = {
        ...prevState,
        tick: prevState.tick + 1,
        phase: 'battle',
        battle: {
          encounterId: 'enc_r11_b2',
          awaitingAction: 'player',
          turn: 1,
          enemies: [lead],
          enemyIntents: [],
          isBoss: false,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: lead.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          allowEvade: true,
        },
        lastEvents: [],
      };

      const internals = scene as unknown as {
        updatePresentationState(
          input: unknown,
          prev: RunState,
          next: RunState,
          prevBattleView: null,
        ): void;
        battleEntrance: { isInputLocked(): boolean };
        skipBattleEntrance(): void;
      };
      let skipCalls = 0;
      const origSkip = internals.skipBattleEntrance.bind(scene);
      internals.skipBattleEntrance = () => {
        skipCalls += 1;
        origSkip();
      };

      // Trigger explore -> battle transition while mixer is open & range slider is focused
      internals.updatePresentationState({ type: 'wait' }, prevState, nextBattleState, null);
      expect(internals.battleEntrance.isInputLocked()).toBe(true);
      expect(popover.hidden).toBe(true);
      expect(getActiveTag()).not.toBe('INPUT');

      // Real window KeyM reaches ExploreScene and is ignored during locked entrance (no mute, no accidental skip)
      env.fireWindowKey('KeyM', 'm');
      expect(skipCalls).toBe(0);
      expect(internals.battleEntrance.isInputLocked()).toBe(true);
      expect(scene.audio.isMuted()).toBe(false);

      // Real window Space now reaches ExploreScene (not dropped by range slider) and skips battleEntrance cleanly
      env.fireWindowKey('Space', ' ');
      expect(skipCalls).toBe(1);
      expect(internals.battleEntrance.isInputLocked()).toBe(false);
      expect(scene.audio.isMuted()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('wires onUiSound into shrineOfferModal, sanctuaryModal, vaultOfferModal, and settlementOverlay for keyboard focus feedback', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const unlockSpy = vi.spyOn(scene, 'unlockAudioIfNeeded');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      // 1. Open shrineOfferModal via pendingShrineOffer & Tab across cards -> unlocks + fires ui-click('focus') 1x
      const relic0 = CONTENT_PACK.relics[0]!;
      const relic1 = CONTENT_PACK.relics[1]!;
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'sh_modal_sound',
          relicIds: [relic0.id, relic1.id],
        },
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      unlockSpy.mockClear();
      playCueSpy.mockClear();

      env.fireWindowKey('Tab', 'Tab');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 2. Open sanctuaryModal via pendingSanctuaryId & Tab + ArrowRight across buttons -> unlocks + fires ui-click('focus') 1x each
      const baseDungeon = scene.runState!.dungeon;
      const sanctPos = baseDungeon.playerPos;
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        pendingShrineOffer: null,
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanc_modal_sound',
        dungeon: {
          ...baseDungeon,
          sanctuaries: [
            { id: 'sanc_modal_sound', pos: sanctPos, used: false },
          ],
        },
      };
      scene.refreshViewModel();
      expect(scene.sanctuaryModal?.isOpen()).toBe(true);
      unlockSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('Tab', 'Tab');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      unlockSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('ArrowRight', 'ArrowRight');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 3. Open vaultOfferModal via pendingVaultId & Tab + ArrowRight across buttons -> unlocks + fires ui-click('focus') 1x each
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        sanctuaryMode: false,
        pendingSanctuaryId: undefined,
        vaultMode: true,
        pendingVaultId: 'vault_modal_sound',
        dungeon: {
          ...baseDungeon,
          vaults: [
            { id: 'vault_modal_sound', pos: sanctPos, opened: false, alertRadius: 5 },
          ],
        },
      };
      scene.refreshViewModel();
      expect(scene.vaultOfferModal?.isOpen()).toBe(true);
      unlockSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('Tab', 'Tab');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      unlockSpy.mockClear();
      playCueSpy.mockClear();
      env.fireWindowKey('ArrowRight', 'ArrowRight');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 4. Open settlementOverlay via victory phase & Tab across buttons -> unlocks + fires ui-click('focus') 1x
      scene.runState = {
        ...scene.runState!,
        phase: 'victory',
        vaultMode: false,
        pendingVaultId: undefined,
        pendingShrineOffer: null,
      };
      scene.refreshViewModel();
      expect(scene.settlementOverlay?.isOpen()).toBe(true);
      unlockSpy.mockClear();
      playCueSpy.mockClear();

      env.fireWindowKey('Tab', 'Tab');
      expect(unlockSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      scene.dispose();
    }
  });

  it('R13 #2 (P1): pre-DOM pending reward & altar offers block KeyR/KeyF/battle keys, block hud.onRestartRun, never blindly dispatch choose_reward, and yield to higherOverlayOpen', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      expect(lastMountedHudHandlers?.onRestartRun).toBeTypeOf('function');

      const restartSpy = vi.spyOn(scene, 'handleRestartRequest').mockImplementation(() => {});
      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});
      const playCueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const relic0 = CONTENT_PACK.relics[0]!;
      const relic1 = CONTENT_PACK.relics[1]!;
      const baseState = scene.runState!;
      const lead = baseState.party.members[0]!;

      // 1. Pre-DOM pendingShrineOffer (shrineOfferModal NOT open yet):
      //    KeyR/KeyF/Digit1-3/Digit0/KeyS/Escape/KeyC and hud.onRestartRun MUST NOT restart or dispatch choose_reward
      scene.runState = {
        ...baseState,
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'sh_r13_predom',
          relicIds: [relic0.id, relic1.id],
        },
      };
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      restartSpy.mockClear();
      dispatchSpy.mockClear();
      playCueSpy.mockClear();
      for (const [code, key] of [
        ['KeyR', 'r'],
        ['KeyF', 'f'],
        ['KeyC', 'c'],
        ['Digit1', '1'],
        ['Digit2', '2'],
        ['Digit3', '3'],
        ['Digit0', '0'],
        ['KeyS', 's'],
        ['Escape', 'Escape'],
      ] as const) {
        env.fireWindowKey(code, key);
      }
      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(playCueSpy).not.toHaveBeenCalled();
      expect(scene.codexModal?.isOpen()).toBe(false);

      // 2. Pre-DOM pendingBattleReward during phase: 'battle' (shrineOfferModal NOT open yet):
      //    KeyR/KeyF/battle keys (KeyJ/Space/KeyP/Tab/KeyQ/Digit1-3/KeyS/Escape) and hud.onRestartRun MUST NOT leak
      scene.runState = {
        ...baseState,
        phase: 'battle',
        pendingShrineOffer: null,
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'enc_r13_reward',
          source: 'elite',
          relicIds: [relic0.id, relic1.id],
        },
        battle: {
          encounterId: 'enc_r13_reward',
          awaitingAction: 'player',
          turn: 1,
          enemies: [lead],
          enemyIntents: [],
          isBoss: false,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: lead.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          allowEvade: true,
        },
      };
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      restartSpy.mockClear();
      dispatchSpy.mockClear();
      playCueSpy.mockClear();
      for (const [code, key] of [
        ['KeyR', 'r'],
        ['KeyF', 'f'],
        ['KeyJ', 'j'],
        ['Space', ' '],
        ['KeyP', 'p'],
        ['Tab', 'Tab'],
        ['KeyQ', 'q'],
        ['Digit1', '1'],
        ['Digit2', '2'],
        ['KeyS', 's'],
        ['Escape', 'Escape'],
      ] as const) {
        env.fireWindowKey(code, key);
      }
      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(playCueSpy).not.toHaveBeenCalled();

      // 3. Pre-DOM pendingAltarId (altarOfferModal NOT open yet):
      //    KeyR/KeyF/KeyC and hud.onRestartRun MUST NOT restart, flee, or open codex
      scene.runState = {
        ...baseState,
        phase: 'explore',
        battle: null,
        pendingShrineOffer: null,
        battleRewardMode: false,
        pendingBattleReward: undefined,
        altarMode: true,
        pendingAltarId: 'altar_r13_predom',
      };
      expect(scene.altarOfferModal?.isOpen()).toBe(false);
      restartSpy.mockClear();
      dispatchSpy.mockClear();
      for (const [code, key] of [
        ['KeyR', 'r'],
        ['KeyF', 'f'],
        ['KeyC', 'c'],
      ] as const) {
        env.fireWindowKey(code, key);
      }
      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(scene.codexModal?.isOpen()).toBe(false);

      // 4. hud.onRestartRun ALSO blocks pre-DOM pendingSanctuaryId and pendingVaultId
      scene.runState = {
        ...baseState,
        phase: 'explore',
        altarMode: false,
        pendingAltarId: undefined,
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanc_r13_predom',
      };
      restartSpy.mockClear();
      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).not.toHaveBeenCalled();

      scene.runState = {
        ...baseState,
        phase: 'explore',
        sanctuaryMode: false,
        pendingSanctuaryId: undefined,
        vaultMode: true,
        pendingVaultId: 'vault_r13_predom',
      };
      restartSpy.mockClear();
      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).not.toHaveBeenCalled();

      // 5. Higher overlay (open codexModal) takes precedence over pending/open reward & altar offers:
      //    Digit1/KeyS do NOT dispatch choose_reward behind codex, and KeyC closes codex cleanly
      scene.runState = {
        ...baseState,
        phase: 'explore',
        vaultMode: false,
        pendingVaultId: undefined,
        pendingShrineOffer: null,
      };
      scene.refreshViewModel();
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);

      // Pending shrine offer arrives while codex is open -> Digit1/KeyS must NOT dispatch, KeyC closes codex
      scene.runState = {
        ...scene.runState!,
        pendingShrineOffer: {
          shrineId: 'sh_r13_under_codex',
          relicIds: [relic0.id, relic1.id],
        },
      };
      dispatchSpy.mockClear();
      env.fireWindowKey('Digit1', '1');
      env.fireWindowKey('KeyS', 's');
      expect(dispatchSpy).not.toHaveBeenCalled();
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);

      // Once shrineOfferModal actually mounts and codex is closed, Digit1 DOES dispatch choose_reward cleanly
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      dispatchSpy.mockClear();
      env.fireWindowKey('Digit1', '1');
      expect(dispatchSpy).toHaveBeenCalledWith({ type: 'choose_reward', optionIndex: 0 });

      // Re-open codex cleanly, then set pendingAltarId while codex is open -> KeyC closes codex
      scene.runState = {
        ...baseState,
        phase: 'explore',
        pendingShrineOffer: null,
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      scene.runState = {
        ...scene.runState!,
        altarMode: true,
        pendingAltarId: 'altar_r13_under_codex',
      };
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('R15 #6 (P2): pactReplaceOpen yields to open codexModal so KeyC closes Codex cleanly', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const firstUnit = scene.currentVm.party[0]!;
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);

      scene.pactReplaceModal!.open({
        targetIndex: 0,
        targetName: firstUnit.name,
        chancePct: 50,
        slots: [
          {
            slotIndex: 0,
            unit: firstUnit,
            isLivingActive: false,
            isRecommended: true,
          },
        ],
        recommendedSlotIndex: 0,
      });
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(scene.codexModal?.isOpen()).toBe(true);

      // Higher overlay (codexModal) takes precedence over pactReplaceOpen: KeyC closes Codex
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);

      // Once Codex is closed and only pactReplaceModal remains open, KeyC stays blocked
      env.fireWindowKey('KeyC', 'c');
      expect(scene.codexModal?.isOpen()).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('R15 #6 (P2): pactReplaceOpen yields to open settlementOverlay so KeyB returns to Base Camp cleanly', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      const firstUnit = scene.currentVm.party[0]!;
      const openBaseCampSpy = vi
        .spyOn(scene, 'openBaseCampFromSettlement')
        .mockImplementation(() => {});

      scene.runState = {
        ...scene.runState!,
        phase: 'victory',
      };
      scene.refreshViewModel();
      expect(scene.settlementOverlay?.isOpen()).toBe(true);

      scene.pactReplaceModal!.open({
        targetIndex: 0,
        targetName: firstUnit.name,
        chancePct: 50,
        slots: [
          {
            slotIndex: 0,
            unit: firstUnit,
            isLivingActive: false,
            isRecommended: true,
          },
        ],
        recommendedSlotIndex: 0,
      });
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);

      // Higher overlay (settlementOverlay) takes precedence over pactReplaceOpen: KeyB returns to Base Camp
      env.fireWindowKey('KeyB', 'b');
      expect(openBaseCampSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('R15 #6 (P2): open chronicleModal blocks hud.onRestartRun, settlementOverlay.onRestartRun, and settlementOverlay.onReturnToBaseCamp until closed', () => {
    const storage = new MemoryStorage();
    const env = installEnv({ storage });
    const scene = createScene(env);
    try {
      scene.create();
      expect(lastMountedHudHandlers?.onRestartRun).toBeTypeOf('function');
      expect(lastMountedSettlementHandlers?.onRestartRun).toBeTypeOf('function');
      expect(lastMountedSettlementHandlers?.onReturnToBaseCamp).toBeTypeOf('function');

      const restartSpy = vi.spyOn(scene, 'handleRestartRequest').mockImplementation(() => {});
      const openBaseCampSpy = vi
        .spyOn(scene, 'openBaseCampFromSettlement')
        .mockImplementation(() => {});

      scene.openChronicle();
      expect(scene.chronicleModal?.isOpen()).toBe(true);

      // While chronicleModal is open, all 3 callbacks MUST be blocked cleanly
      lastMountedHudHandlers!.onRestartRun!();
      lastMountedSettlementHandlers!.onRestartRun!();
      lastMountedSettlementHandlers!.onReturnToBaseCamp!();
      expect(restartSpy).not.toHaveBeenCalled();
      expect(openBaseCampSpy).not.toHaveBeenCalled();

      // Once chronicleModal closes, all 3 callbacks succeed cleanly
      scene.chronicleModal!.close();
      expect(scene.chronicleModal?.isOpen()).toBe(false);

      lastMountedHudHandlers!.onRestartRun!();
      expect(restartSpy).toHaveBeenCalledTimes(1);

      lastMountedSettlementHandlers!.onRestartRun!();
      expect(restartSpy).toHaveBeenCalledTimes(2);

      lastMountedSettlementHandlers!.onReturnToBaseCamp!();
      expect(openBaseCampSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });
});
