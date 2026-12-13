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

let mountedOnUiSoundSpy: ReturnType<typeof vi.fn> | null = null;
vi.mock('../src/ui/hud', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/hud')>();
  return {
    ...actual,
    mountHud: (container: HTMLElement, handlers?: UiActionHandlers) => {
      if (handlers?.onUiSound === undefined) {
        return actual.mountHud(container, handlers);
      }
      const origOnUiSound = handlers.onUiSound;
      const wrappedSpy = vi.fn((variant: 'confirm' | 'focus') => {
        origOnUiSound(variant);
      });
      mountedOnUiSoundSpy = wrappedSpy;
      return actual.mountHud(container, {
        ...handlers,
        onUiSound: wrappedSpy,
      });
    },
  };
});

import type { AudioPreferencesStorageLike } from '../src/audio/preferences';
import {
  NightcodexAudio,
  PENTATONIC_D_HZ,
  type MixerAuditionOptions,
} from '../src/audio/synth';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { UiActionHandlers } from '../src/ui/viewModel';

// =============================================================================
// Lightweight WebAudio Mock (strict TS, zero `any`)
// =============================================================================

type ParamEventKind =
  | 'setValueAtTime'
  | 'linearRampToValueAtTime'
  | 'exponentialRampToValueAtTime'
  | 'cancelAndHoldAtTime'
  | 'cancelScheduledValues';

interface RecordedParamEvent {
  readonly kind: ParamEventKind;
  readonly value: number | null;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  private intrinsicValue: number;

  constructor(name: string, defaultValue: number) {
    this.name = name;
    this.intrinsicValue = defaultValue;
  }

  public get value(): number {
    return this.intrinsicValue;
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Invalid AudioParam.value (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(`Invalid linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      throw new RangeError(`Invalid cancelAndHoldAtTime(${cancelTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      throw new RangeError(`Invalid cancelScheduledValues(${cancelTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    return this;
  }
}

class MockAudioNode {
  public readonly activeConnections = new Set<MockAudioNode>();
  public readonly connectionHistory: MockAudioNode[] = [];
  public disconnectCount = 0;

  public connect<T extends MockAudioNode>(dest: T): T {
    this.activeConnections.add(dest);
    this.connectionHistory.push(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam('gain', 1);
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold = new MockAudioParam('threshold', -24);
  public readonly knee = new MockAudioParam('knee', 30);
  public readonly ratio = new MockAudioParam('ratio', 12);
  public readonly attack = new MockAudioParam('attack', 0.003);
  public readonly release = new MockAudioParam('release', 0.25);
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam('frequency', 350);
  public readonly Q = new MockAudioParam('Q', 1);
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam('frequency', 440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public started = false;
  public stopCount = 0;
  public ended = false;
  public throwOnStart = false;

  public start(when = 0): void {
    if (this.throwOnStart) {
      throw new Error('MockOscillatorNode.start() injected failure');
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when = 0): void {
    this.stopCount += 1;
    this.stopTime = when;
  }

  public triggerEnded(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    const handler = this.onended;
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public start(_when = 0, _offset?: number, _duration?: number): void {}
  public stop(_when = 0): void {}
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? new Float32Array(this.length);
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime = 1.0;
  public readonly sampleRate = 48000;
  public readonly destination = new MockAudioNode();

  public readonly gains: MockGainNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public failNextOscillatorIndex: number | null = null;

  public createGain(): GainNode {
    const node = new MockGainNode();
    this.gains.push(node);
    return node as unknown as GainNode;
  }

  public createDynamicsCompressor(): DynamicsCompressorNode {
    return new MockDynamicsCompressorNode() as unknown as DynamicsCompressorNode;
  }

  public createBiquadFilter(): BiquadFilterNode {
    const node = new MockBiquadFilterNode();
    this.biquadFilters.push(node);
    return node as unknown as BiquadFilterNode;
  }

  public createOscillator(): OscillatorNode {
    const idx = this.oscillators.length;
    const node = new MockOscillatorNode();
    if (this.failNextOscillatorIndex === idx) {
      node.throwOnStart = true;
      this.failNextOscillatorIndex = null;
    }
    this.oscillators.push(node);
    return node as unknown as OscillatorNode;
  }

  public createBufferSource(): AudioBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    return node as unknown as AudioBufferSourceNode;
  }

  public createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer {
    return new MockAudioBuffer(numberOfChannels, length, sampleRate) as unknown as AudioBuffer;
  }

  public resume(): Promise<void> {
    if (this.state !== 'closed') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public suspend(): Promise<void> {
    if (this.state !== 'closed') {
      this.state = 'suspended';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
}

interface SynthInternals {
  readonly activeVoices: Set<unknown>;
  lastMixerAuditionCtxSec: number;
  teardownGraph(): void;
}

function createUnlockedAudio(opts?: {
  readonly masterVolume?: number;
  readonly sfxVolume?: number;
  readonly muted?: boolean;
  readonly reducedStimulus?: boolean;
}): { audio: NightcodexAudio; ctx: MockAudioContext; internals: SynthInternals } {
  const ctx = new MockAudioContext();
  const audio = new NightcodexAudio({
    masterVolume: opts?.masterVolume ?? 0.7,
    sfxVolume: opts?.sfxVolume ?? 0.8,
    muted: opts?.muted ?? false,
    reducedStimulus: opts?.reducedStimulus ?? false,
    createContext: () => ctx as unknown as AudioContext,
  });
  audio.unlock();
  return {
    audio,
    ctx,
    internals: audio as unknown as SynthInternals,
  };
}

// =============================================================================
// Lightweight Headless DOM + Scene Harness (strict TS, zero `any`)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class MemoryStorage implements AudioPreferencesStorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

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
    return this.children.some((c) => c.contains(target));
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
    const set = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = set.has(token);
    const next = force !== undefined ? force : !has;
    if (next !== has) {
      if (next) {
        set.add(token);
      } else {
        set.delete(token);
      }
      this.el.className = Array.from(set).join(' ');
    }
    return next;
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

  public focus(): void {}
  public blur(): void {}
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
      cur = cur.parentNode;
    }
    return null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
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

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'AudioContext',
] as const;

interface InstalledSceneEnv {
  readonly host: FakeElement;
  readonly storage: MemoryStorage;
  readonly createdContexts: MockAudioContext[];
  readonly restore: () => void;
}

let activeEnv: InstalledSceneEnv | null = null;

function installSceneEnv(): InstalledSceneEnv {
  activeEnv?.restore();
  mountedOnUiSoundSpy = null;

  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const storage = new MemoryStorage();
  const host = new FakeElement('div');
  host.id = 'ui-root';
  const createdContexts: MockAudioContext[] = [];

  class RegisteredMockAudioContext extends MockAudioContext {
    constructor() {
      super();
      createdContexts.push(this);
    }
  }

  const doc = {
    visibilityState: 'visible',
    hidden: false,
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    getElementById(id: string): FakeElement | null {
      return id === host.id ? host : null;
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const win = {
    location: { search: '' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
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
  Object.defineProperty(globalThis, 'AudioContext', {
    value: RegisteredMockAudioContext,
    configurable: true,
    writable: true,
  });

  const env: InstalledSceneEnv = {
    host,
    storage,
    createdContexts,
    restore: () => {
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

interface ExploreSceneTestHandle {
  audio: NightcodexAudio;
  cleanedUp: boolean;
  create(): void;
  dispose(): void;
  setMasterVolume(volume: number, deferPersist?: boolean): void;
  setSfxVolume(volume: number, deferPersist?: boolean): void;
  setAmbienceVolume(volume: number, deferPersist?: boolean): void;
}

afterEach(() => {
  activeEnv?.restore();
  mountedOnUiSoundSpy = null;
  vi.restoreAllMocks();
});

// =============================================================================
// 1. NightcodexAudio.playMixerAuditionSfx — Synthesis, Throttle, Calm, Hygiene
// =============================================================================

describe('NightcodexAudio.playMixerAuditionSfx', () => {
  it('synthesizes a gentle 0-filter jade chime aligned to the 15ms volume ramp with pitch mapped across C5..G5 and master warm scaling', () => {
    const { audio, ctx } = createUnlockedAudio();
    try {
      const baseGains = ctx.gains.length;

      // Default call (omitted options): sfx channel, D5 (587.33Hz), aligned at nowCtx + 0.015
      ctx.currentTime = 2.0;
      expect(audio.playMixerAuditionSfx()).toBe(true);
      expect(ctx.biquadFilters).toHaveLength(0);
      expect(ctx.oscillators).toHaveLength(2);
      expect(ctx.gains.length - baseGains).toBe(2);

      const [defFund, defHarm] = ctx.oscillators;
      const defFundGain = ctx.gains[baseGains]!;
      const defHarmGain = ctx.gains[baseGains + 1]!;

      expect(defFund!.type).toBe('sine');
      expect(defFund!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);
      expect(defFund!.startTime).toBeCloseTo(2.015, 6);
      expect(defFund!.stopTime!).toBeGreaterThan(2.015 + 0.075);

      const fundPeakEvent = defFundGain.gain.events.find(
        (ev) => ev.kind === 'linearRampToValueAtTime',
      );
      const fundDecayEvent = defFundGain.gain.events.find(
        (ev) => ev.kind === 'exponentialRampToValueAtTime',
      );
      expect(fundPeakEvent).toBeDefined();
      expect(fundPeakEvent!.value!).toBeGreaterThan(0.01);
      expect(fundPeakEvent!.value!).toBeLessThanOrEqual(0.036);
      expect(fundPeakEvent!.time).toBeCloseTo(2.015 + 0.004, 6);
      expect(fundDecayEvent).toBeDefined();
      expect(fundDecayEvent!.time).toBeCloseTo(2.015 + 0.004 + 0.075, 6);

      expect(defHarm!.type).toBe('sine');
      expect(defHarm!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5 * 2, 2);
      expect(defHarm!.startTime).toBeCloseTo(2.015, 6);
      const harmPeakEvent = defHarmGain.gain.events.find(
        (ev) => ev.kind === 'linearRampToValueAtTime',
      );
      const harmDecayEvent = defHarmGain.gain.events.find(
        (ev) => ev.kind === 'exponentialRampToValueAtTime',
      );
      expect(harmPeakEvent).toBeDefined();
      expect(harmPeakEvent!.value!).toBeGreaterThan(0);
      expect(harmPeakEvent!.value!).toBeLessThanOrEqual(0.009);
      expect(harmDecayEvent).toBeDefined();
      expect(harmDecayEvent!.time - 2.015).toBeLessThanOrEqual(0.047);

      // SFX at level 0 -> C5 (523.25Hz)
      ctx.currentTime = 2.2;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0 })).toBe(true);
      expect(ctx.oscillators[2]!.frequency.value).toBeCloseTo(523.25, 2);

      // SFX at level 1 -> G5 (783.99Hz)
      ctx.currentTime = 2.4;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 1 })).toBe(true);
      expect(ctx.oscillators[4]!.frequency.value).toBeCloseTo(783.99, 2);

      // Master at level 1 -> G5 * 0.92 (warmer timbre)
      ctx.currentTime = 2.6;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 1 })).toBe(true);
      expect(ctx.oscillators[6]!.frequency.value).toBeCloseTo(783.99 * 0.92, 2);
      expect(ctx.oscillators[7]!.frequency.value).toBeCloseTo(783.99 * 0.92 * 2, 2);

      // Clamping & NaN fallback
      ctx.currentTime = 2.8;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: -3 })).toBe(true);
      expect(ctx.oscillators[8]!.frequency.value).toBeCloseTo(523.25, 2);

      ctx.currentTime = 3.0;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 9 })).toBe(true);
      expect(ctx.oscillators[10]!.frequency.value).toBeCloseTo(783.99, 2);

      ctx.currentTime = 3.2;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: Number.NaN })).toBe(
        true,
      );
      expect(ctx.oscillators[12]!.frequency.value).toBeCloseTo(587.33, 2);

      // Strictly 0 BiquadFilterNodes allocated across all auditions
      expect(ctx.biquadFilters).toHaveLength(0);
    } finally {
      audio.dispose();
    }
  });

  it('enforces independent 130ms throttling, handles clock regression >0.5s reset, and resets on dispose()/teardownGraph()', () => {
    const { audio, ctx, internals } = createUnlockedAudio();
    try {
      ctx.currentTime = 1.0;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.4 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(2);

      // Rapid drag bursts under 130ms are silently throttled with 0 node allocations
      for (const t of [1.02, 1.05, 1.09, 1.129]) {
        ctx.currentTime = t;
        expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.6 })).toBe(false);
      }
      expect(ctx.oscillators).toHaveLength(2);

      // At exact 130ms boundary (float 1.13 - 1.0 = 0.1299999999999999), audition fires cleanly
      ctx.currentTime = 1.13;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 0.7 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(4);

      // Small clock regression (<= 0.5s) remains throttled
      ctx.currentTime = 0.8;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 0.75 })).toBe(false);
      expect(ctx.oscillators).toHaveLength(4);

      // Large clock regression (> 0.5s: 1.13 - 0.50 = 0.63 > 0.5) automatically resets throttle
      ctx.currentTime = 0.5;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 0.8 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(6);

      // stopAllSfx() resets lastMixerAuditionCtxSec to -Infinity so immediate retry plays cleanly
      expect(Number.isFinite(internals.lastMixerAuditionCtxSec)).toBe(true);
      audio.stopAllSfx();
      expect(internals.lastMixerAuditionCtxSec).toBe(-Infinity);
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(true);

      // teardownGraph() resets lastMixerAuditionCtxSec to -Infinity
      expect(Number.isFinite(internals.lastMixerAuditionCtxSec)).toBe(true);
      internals.teardownGraph();
      expect(internals.lastMixerAuditionCtxSec).toBe(-Infinity);
    } finally {
      audio.dispose();
    }
    expect(internals.lastMixerAuditionCtxSec).toBe(-Infinity);
  });

  it('[R28-5] recovers frozen real-time AudioContext clock via Date.now() wall-clock fallback while keeping OfflineAudioContext deterministic and aborting on re-entrant ctx.suspend()', () => {
    // 1. Frozen real-time clock (currentTime stays 0) recovers once wall clock advances >= 130ms
    const nowSpy = vi.spyOn(Date, 'now');
    let wallMs = 10_000;
    nowSpy.mockImplementation(() => wallMs);
    const { audio, ctx } = createUnlockedAudio();
    try {
      ctx.currentTime = 0;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(2);

      // Still under 130ms wall time -> throttled
      wallMs += 50;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.6 })).toBe(false);
      expect(ctx.oscillators).toHaveLength(2);

      // Wall clock advances >= 130ms while ctx.currentTime stays frozen at 0 -> MUST recover!
      wallMs += 150;
      expect(
        audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.7 }),
        'R28-5: frozen real-time currentTime=0 must recover after wall-clock >= 130ms',
      ).toBe(true);
      expect(ctx.oscillators).toHaveLength(4);

      // NaN currentTime (sanitized to 0) also recovers after wall-clock >= 130ms
      ctx.currentTime = Number.NaN;
      wallMs += 200;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 0.8 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(6);

      // 2. Re-entrant getter calling ctx.suspend() must abort with 0 oscillators allocated
      ctx.currentTime = 2.0;
      const oscBeforeSuspend = ctx.oscillators.length;
      const suspendingOpts: Record<string, unknown> = {};
      Object.defineProperty(suspendingOpts, 'channel', {
        enumerable: true,
        get() {
          void ctx.suspend();
          return 'master';
        },
      });
      expect(
        audio.playMixerAuditionSfx(suspendingOpts as MixerAuditionOptions),
        'R28-5: re-entrant ctx.suspend() inside options getter must abort audition',
      ).toBe(false);
      expect(ctx.oscillators).toHaveLength(oscBeforeSuspend);
    } finally {
      audio.dispose();
    }

    // 3. OfflineAudioContext ('startRendering' in ctx) MUST stay deterministic (never uses Date.now())
    const offlineCtx = new MockAudioContext();
    (offlineCtx as unknown as { startRendering: () => void }).startRendering = () => {};
    const offlineAudio = new NightcodexAudio({
      createContext: () => offlineCtx as unknown as AudioContext,
    });
    try {
      expect(offlineAudio.unlock()).toBe(true);
      offlineCtx.currentTime = 0;
      expect(offlineAudio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(
        true,
      );
      wallMs += 5_000;
      expect(
        offlineAudio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.8 }),
        'R28-5: OfflineAudioContext must remain strictly deterministic on currentTime, ignoring Date.now()',
      ).toBe(false);
    } finally {
      offlineAudio.dispose();
      nowSpy.mockRestore();
    }
  });

  it('short-circuits with 0 node allocations and 0 option property reads when locked, muted, background-suspended, volume=0, or disposed', () => {
    let optionReads = 0;
    const spyOptions = new Proxy<MixerAuditionOptions>(
      { channel: 'master', normalizedLevel: 0.6, reducedStimulus: false },
      {
        has(target, prop) {
          optionReads += 1;
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(target, prop) {
          optionReads += 1;
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
        get(target, prop, receiver) {
          optionReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      },
    );

    const ctx = new MockAudioContext();
    const audio = new NightcodexAudio({
      masterVolume: 0.7,
      sfxVolume: 0.8,
      createContext: () => ctx as unknown as AudioContext,
    });

    try {
      // 1. Not unlocked
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);

      // Unlock now
      audio.unlock();
      const gainsAfterUnlock = ctx.gains.length;

      // 2. Muted
      audio.setMuted(true);
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);
      expect(ctx.gains).toHaveLength(gainsAfterUnlock);
      audio.setMuted(false);

      // 3. Background suspended
      audio.setBackgroundSuspended(true);
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);
      audio.setBackgroundSuspended(false);

      // 4. masterVolume === 0
      audio.setMasterVolume(0);
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);
      audio.setMasterVolume(0.7);

      // 5. sfxVolume === 0
      audio.setSfxVolume(0);
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);
      audio.setSfxVolume(0.8);

      // 6. Disposed
      audio.dispose();
      expect(audio.playMixerAuditionSfx(spyOptions)).toBe(false);
      expect(optionReads).toBe(0);
      expect(ctx.oscillators).toHaveLength(0);
      expect(ctx.gains).toHaveLength(gainsAfterUnlock);
    } finally {
      audio.dispose();
    }
  });

  it('attenuates peak gain by CALM_COMBAT_GAIN_SCALE (<= 0.024) and omits 2x harmonic in Calm mode', () => {
    const { audio, ctx } = createUnlockedAudio({ reducedStimulus: false });
    try {
      const baseGains = ctx.gains.length;

      // Normal baseline
      ctx.currentTime = 1.0;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(2);
      const normalPeak = ctx.gains[baseGains]!.gain.events.find(
        (ev) => ev.kind === 'linearRampToValueAtTime',
      )!.value!;

      // Calm via option override
      ctx.currentTime = 1.3;
      expect(
        audio.playMixerAuditionSfx({
          channel: 'sfx',
          normalizedLevel: 0.5,
          reducedStimulus: true,
        }),
      ).toBe(true);
      // Only 1 oscillator (fundamental) added in Calm mode — no 2x harmonic
      expect(ctx.oscillators).toHaveLength(3);
      const calmOptGain = ctx.gains[baseGains + 2]!;
      const calmOptPeak = calmOptGain.gain.events.find(
        (ev) => ev.kind === 'linearRampToValueAtTime',
      )!.value!;
      expect(calmOptPeak).toBeCloseTo(normalPeak * 0.78, 6);
      expect(calmOptPeak).toBeLessThanOrEqual(0.024);

      // Calm via engine-level setReducedStimulus(true)
      audio.setReducedStimulus(true);
      ctx.currentTime = 1.6;
      expect(audio.playMixerAuditionSfx({ channel: 'master', normalizedLevel: 0.8 })).toBe(true);
      expect(ctx.oscillators).toHaveLength(4);
      const calmEngineGain = ctx.gains[baseGains + 3]!;
      const calmEnginePeak = calmEngineGain.gain.events.find(
        (ev) => ev.kind === 'linearRampToValueAtTime',
      )!.value!;
      expect(calmEnginePeak).toBeCloseTo(normalPeak * 0.78, 6);
      expect(calmEnginePeak).toBeLessThanOrEqual(0.024);
      expect(ctx.biquadFilters).toHaveLength(0);
    } finally {
      audio.dispose();
    }
  });

  it('safely ignores prototype pollution and degrades cleanly on throwing own getters, hostile Proxies, and revoked Proxies', () => {
    const { audio, ctx, internals } = createUnlockedAudio();
    const proto = Object.prototype as Record<string, unknown>;
    try {
      // 1. Prototype pollution ignored
      Object.defineProperty(proto, 'channel', {
        value: 'master',
        configurable: true,
        writable: true,
      });
      Object.defineProperty(proto, 'normalizedLevel', {
        value: 1,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(proto, 'reducedStimulus', {
        value: true,
        configurable: true,
        writable: true,
      });

      ctx.currentTime = 1.0;
      expect(audio.playMixerAuditionSfx({})).toBe(true);
      // Must use defaults (sfx, D5 587.33Hz, non-calm 2 oscillators), NOT polluted prototype values
      expect(ctx.oscillators).toHaveLength(2);
      expect(ctx.oscillators[0]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);

      delete proto.channel;
      delete proto.normalizedLevel;
      delete proto.reducedStimulus;

      // 2. Throwing own getters degrade safely to defaults without throwing
      const throwingOpts: Record<string, unknown> = {};
      Object.defineProperty(throwingOpts, 'channel', {
        enumerable: true,
        get() {
          throw new Error('hostile channel getter');
        },
      });
      Object.defineProperty(throwingOpts, 'normalizedLevel', {
        enumerable: true,
        get() {
          throw new Error('hostile level getter');
        },
      });
      Object.defineProperty(throwingOpts, 'reducedStimulus', {
        enumerable: true,
        get() {
          throw new Error('hostile calm getter');
        },
      });

      ctx.currentTime = 1.3;
      expect(audio.playMixerAuditionSfx(throwingOpts as MixerAuditionOptions)).toBe(true);
      expect(ctx.oscillators).toHaveLength(4);
      expect(ctx.oscillators[2]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);

      // 3. Throwing Proxy & revoked Proxy degrade cleanly without throwing
      const hostileProxy = new Proxy(
        {},
        {
          getOwnPropertyDescriptor() {
            throw new Error('hostile proxy trap');
          },
          get() {
            throw new Error('hostile proxy get');
          },
        },
      );
      ctx.currentTime = 1.6;
      expect(audio.playMixerAuditionSfx(hostileProxy as MixerAuditionOptions)).toBe(true);
      expect(ctx.oscillators).toHaveLength(6);

      const revocable = Proxy.revocable<MixerAuditionOptions>({ channel: 'master' }, {});
      revocable.revoke();
      ctx.currentTime = 1.9;
      expect(audio.playMixerAuditionSfx(revocable.proxy)).toBe(true);
      expect(ctx.oscillators).toHaveLength(8);

      // 4. Re-entrant own getter that mutes/disposes aborts cleanly with 0 extra nodes
      const oscCountBeforeMutating = ctx.oscillators.length;
      const activeVoicesBeforeMutating = internals.activeVoices.size;
      const mutatingOpts: Record<string, unknown> = {};
      Object.defineProperty(mutatingOpts, 'channel', {
        enumerable: true,
        get() {
          audio.setMuted(true);
          return 'master';
        },
      });
      ctx.currentTime = 2.2;
      expect(audio.playMixerAuditionSfx(mutatingOpts as MixerAuditionOptions)).toBe(false);
      expect(ctx.oscillators).toHaveLength(oscCountBeforeMutating);
      expect(internals.activeVoices.size).toBe(activeVoicesBeforeMutating);
    } finally {
      delete proto.channel;
      delete proto.normalizedLevel;
      delete proto.reducedStimulus;
      audio.dispose();
    }
  });

  it('allocates 0 filters, cleans up all nodes with zero leaks on onended, and rolls back cleanly if mid-voice creation throws', () => {
    const { audio, ctx, internals } = createUnlockedAudio();
    try {
      const baseGains = ctx.gains.length;

      // Trigger 10 consecutive auditions across 2 seconds
      for (let i = 0; i < 10; i++) {
        ctx.currentTime = 1.0 + i * 0.2;
        expect(
          audio.playMixerAuditionSfx({
            channel: i % 2 === 0 ? 'master' : 'sfx',
            normalizedLevel: i / 9,
          }),
        ).toBe(true);
      }
      expect(ctx.biquadFilters).toHaveLength(0);
      expect(ctx.oscillators).toHaveLength(20);
      expect(internals.activeVoices.size).toBe(10);

      // Fire onended for every scheduled oscillator -> all nodes disconnected, 0 active voices left
      for (const osc of ctx.oscillators) {
        osc.triggerEnded();
      }
      expect(internals.activeVoices.size).toBe(0);
      for (const osc of ctx.oscillators) {
        expect(osc.activeConnections.size).toBe(0);
        expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }
      for (let i = baseGains; i < ctx.gains.length; i++) {
        expect(ctx.gains[i]!.activeConnections.size).toBe(0);
        expect(ctx.gains[i]!.disconnectCount).toBeGreaterThanOrEqual(1);
      }

      // Mid-voice throw on 2nd oscillator rolls back 1st oscillator + gain and does not advance throttle
      const oscBeforeFail = ctx.oscillators.length;
      const gainBeforeFail = ctx.gains.length;
      ctx.failNextOscillatorIndex = oscBeforeFail + 1;
      ctx.currentTime = 5.0;
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(false);
      expect(internals.activeVoices.size).toBe(0);
      expect(ctx.oscillators[oscBeforeFail]!.activeConnections.size).toBe(0);
      expect(ctx.oscillators[oscBeforeFail]!.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.gains[gainBeforeFail]!.activeConnections.size).toBe(0);

      // Retry at the exact same currentTime succeeds because failed attempt did not poison throttle
      expect(audio.playMixerAuditionSfx({ channel: 'sfx', normalizedLevel: 0.5 })).toBe(true);
      expect(internals.activeVoices.size).toBe(1);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// 2. End-to-End ExploreScene + HUD Mixer Slider Live Audition Integration
// =============================================================================

describe('ExploreScene mixer slider live audition wiring', () => {
  it('auditions Master and SFX slider input drags with 130ms throttle, skips same-value/0/ambience/programmatic/disposed calls, and never adds playCue or onUiSound calls', () => {
    const env = installSceneEnv();
    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestHandle;
    try {
      scene.create();
      const ctx = env.createdContexts[0];
      expect(ctx).toBeDefined();

      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const auditionSpy = vi.spyOn(scene.audio, 'playMixerAuditionSfx');
      const toggleBtn = env.host.findByClass('nc-audio-mixer-toggle');
      const popover = env.host.findByClass('nc-audio-mixer-popover');
      expect(toggleBtn).not.toBeNull();
      expect(popover).not.toBeNull();

      // Open mixer popover (unlocks audio and plays 1 focus ui-click)
      toggleBtn!.dispatch('click');
      expect(mountedOnUiSoundSpy).not.toBeNull();
      playCueSpy.mockClear();
      mountedOnUiSoundSpy!.mockClear();
      auditionSpy.mockClear();

      const sliders = popover!.findAll((el) => el.tagName === 'INPUT');
      expect(sliders).toHaveLength(3);
      const [masterSlider, sfxSlider, ambienceSlider] = sliders;
      const oscBaseline = ctx!.oscillators.length;
      const filterBaseline = ctx!.biquadFilters.length;

      // 1. Master slider input triggers master live audition with 0 playCue / 0 onUiSound calls
      ctx!.currentTime = 2.0;
      masterSlider!.value = '72';
      masterSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(1);
      expect(auditionSpy).toHaveBeenLastCalledWith({ channel: 'master', normalizedLevel: 0.72 });
      expect(ctx!.oscillators.length - oscBaseline).toBe(2);
      expect(playCueSpy).not.toHaveBeenCalled();
      expect(mountedOnUiSoundSpy).not.toHaveBeenCalled();

      // 2. Continuous drag within 130ms is throttled by synth (still 0 playCue / 0 onUiSound)
      ctx!.currentTime = 2.05;
      masterSlider!.value = '76';
      masterSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(2);
      expect(auditionSpy.mock.results[1]?.value).toBe(false);
      expect(ctx!.oscillators.length - oscBaseline).toBe(2);

      // 3. Same-value retry on Master slider returns early and does NOT call playMixerAuditionSfx
      ctx!.currentTime = 2.5;
      masterSlider!.value = '76';
      masterSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(2);
      expect(ctx!.oscillators.length - oscBaseline).toBe(2);

      // 4. SFX slider input >=130ms later triggers crisp sfx live audition
      ctx!.currentTime = 2.6;
      sfxSlider!.value = '64';
      sfxSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(3);
      expect(auditionSpy).toHaveBeenLastCalledWith({ channel: 'sfx', normalizedLevel: 0.64 });
      expect(auditionSpy.mock.results[2]?.value).toBe(true);
      expect(ctx!.oscillators.length - oscBaseline).toBe(4);

      // 5. Same-value retry on SFX slider does NOT call playMixerAuditionSfx
      ctx!.currentTime = 2.9;
      sfxSlider!.value = '64';
      sfxSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(3);

      // Zero BiquadFilterNodes created by any Master/SFX live audition voices
      expect(ctx!.biquadFilters.length).toBe(filterBaseline);

      // 6. Dragging Master or SFX slider to 0% does NOT call playMixerAuditionSfx
      ctx!.currentTime = 3.2;
      sfxSlider!.value = '0';
      sfxSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(3);
      ctx!.currentTime = 3.5;
      masterSlider!.value = '0';
      masterSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(3);

      // Restore non-zero levels via non-deferred programmatic setter -> must NOT audition
      ctx!.currentTime = 3.8;
      scene.setMasterVolume(0.65, false);
      scene.setSfxVolume(0.75, false);
      expect(auditionSpy).toHaveBeenCalledTimes(3);

      // 7. Ambience slider input NEVER triggers audition (0 new oscillators/filters)
      const oscBeforeAmbience = ctx!.oscillators.length;
      const filtersBeforeAmbience = ctx!.biquadFilters.length;
      ctx!.currentTime = 4.1;
      ambienceSlider!.value = '40';
      ambienceSlider!.dispatch('input');
      ctx!.currentTime = 4.4;
      ambienceSlider!.value = '85';
      ambienceSlider!.dispatch('input');
      expect(auditionSpy).toHaveBeenCalledTimes(3);
      expect(ctx!.oscillators.length).toBe(oscBeforeAmbience);
      expect(ctx!.biquadFilters.length).toBe(filtersBeforeAmbience);

      // 8. Zero playCue and zero onUiSound across all slider input drags
      expect(playCueSpy).not.toHaveBeenCalled();
      expect(mountedOnUiSoundSpy).not.toHaveBeenCalled();

      // 9. Slider 'change' commit still triggers exactly 1 focus ui-click via onUiSound
      sfxSlider!.dispatch('change');
      expect(mountedOnUiSoundSpy).toHaveBeenCalledTimes(1);
      expect(mountedOnUiSoundSpy).toHaveBeenLastCalledWith('focus');
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenLastCalledWith('ui-click', { variant: 'focus' });

      // 10. After scene.dispose() (cleanedUp === true), setMasterVolume/setSfxVolume never audition
      scene.dispose();
      expect(scene.cleanedUp).toBe(true);
      auditionSpy.mockClear();
      ctx!.currentTime = 5.0;
      scene.setMasterVolume(0.5, true);
      scene.setSfxVolume(0.5, true);
      expect(auditionSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});
