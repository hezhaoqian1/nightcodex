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

import {
  AMBIENCE_FLOOR_THEMES,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  type AmbienceFloorTheme,
} from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight WebAudio Mock (tracks exact params, ramps, timestamps & graph)
// =============================================================================

interface ParamEvent {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public value: number;
  public readonly events: ParamEvent[] = [];

  constructor(initialValue: number) {
    this.value = initialValue;
  }

  public setValueAtTime(value: number, time: number): MockAudioParam {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): MockAudioParam {
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): MockAudioParam {
    this.value = value;
    this.events.push({ kind: 'exp', value, time });
    return this;
  }

  public cancelScheduledValues(): MockAudioParam {
    return this;
  }

  public cancelAndHoldAtTime(): MockAudioParam {
    return this;
  }

  public maxRampValue(): number {
    let peak = 0;
    for (const ev of this.events) {
      if (ev.value > peak) {
        peak = ev.value;
      }
    }
    return peak;
  }
}

class MockAudioNode {
  public readonly kind: string;
  public readonly connections = new Set<unknown>();
  public readonly everConnectedTo = new Set<unknown>();

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect<T>(dest: T): T {
    this.connections.add(dest);
    this.everConnectedTo.add(dest);
    return dest;
  }

  public disconnect(): void {
    this.connections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam(1);

  constructor() {
    super('gain');
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam(350);
  public readonly Q = new MockAudioParam(1);
  public readonly gain = new MockAudioParam(0);
  public readonly detune = new MockAudioParam(0);

  constructor() {
    super('biquadFilter');
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold = new MockAudioParam(-24);
  public readonly knee = new MockAudioParam(30);
  public readonly ratio = new MockAudioParam(12);
  public readonly attack = new MockAudioParam(0.003);
  public readonly release = new MockAudioParam(0.25);

  constructor() {
    super('compressor');
  }
}

interface MockEndedSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockEndedSource {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startedAt: number | null = null;
  public stoppedAt: number | null = null;

  constructor() {
    super('oscillator');
  }

  public start(when?: number): void {
    this.startedAt = when ?? 0;
  }

  public stop(when?: number): void {
    this.stoppedAt = when ?? 0;
  }

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockBufferSourceNode extends MockAudioNode implements MockEndedSource {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startedAt: number | null = null;
  public startDuration: number | null = null;

  constructor() {
    super('bufferSource');
  }

  public start(when?: number, _offset?: number, duration?: number): void {
    this.startedAt = when ?? 0;
    this.startDuration = duration ?? null;
  }

  public stop(): void {
    // no-op
  }

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockAudioBuffer {
  public readonly sampleRate: number;
  public readonly length: number;
  public readonly duration: number;
  public readonly numberOfChannels: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = [];
    for (let i = 0; i < channels; i += 1) {
      this.channels.push(new Float32Array(length));
    }
  }

  public getChannelData(idx: number): Float32Array {
    const ch = this.channels[idx];
    if (ch === undefined) {
      throw new RangeError(`Channel ${idx} out of range`);
    }
    return ch;
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public sampleRate: number;
  public currentTime: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly filters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly sources: MockEndedSource[] = [];
  public readonly gains: MockGainNode[] = [];

  constructor(sampleRate = 48000, initialTimeSec = 1.0) {
    this.sampleRate = sampleRate;
    this.currentTime = initialTimeSec;
  }

  public advanceTime(dtSec: number): void {
    this.currentTime += dtSec;
  }

  public resume(): Promise<void> {
    if (this.state === 'suspended') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public suspend(): Promise<void> {
    if (this.state === 'running') {
      this.state = 'suspended';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): GainNode {
    const g = new MockGainNode();
    this.gains.push(g);
    return g as unknown as GainNode;
  }

  public createBiquadFilter(): BiquadFilterNode {
    const f = new MockBiquadFilterNode();
    this.filters.push(f);
    return f as unknown as BiquadFilterNode;
  }

  public createDynamicsCompressor(): DynamicsCompressorNode {
    return new MockCompressorNode() as unknown as DynamicsCompressorNode;
  }

  public createOscillator(): OscillatorNode {
    const o = new MockOscillatorNode();
    this.oscillators.push(o);
    this.sources.push(o);
    return o as unknown as OscillatorNode;
  }

  public createBufferSource(): AudioBufferSourceNode {
    const b = new MockBufferSourceNode();
    this.bufferSources.push(b);
    this.sources.push(b);
    return b as unknown as AudioBufferSourceNode;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

interface CapturedVoice {
  readonly played: boolean;
  readonly startTime: number;
  readonly filters: readonly MockBiquadFilterNode[];
  readonly oscillators: readonly MockOscillatorNode[];
  readonly bufferSources: readonly MockBufferSourceNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockEndedSource[];
}

function captureCue(ctx: MockAudioContext, invoke: () => boolean): CapturedVoice {
  const startTime = ctx.currentTime;
  const f0 = ctx.filters.length;
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const g0 = ctx.gains.length;
  const s0 = ctx.sources.length;
  const played = invoke();
  return {
    played,
    startTime,
    filters: ctx.filters.slice(f0),
    oscillators: ctx.oscillators.slice(o0),
    bufferSources: ctx.bufferSources.slice(b0),
    gains: ctx.gains.slice(g0),
    sources: ctx.sources.slice(s0),
  };
}

function flushVoiceSources(sources: readonly MockEndedSource[]): void {
  for (const s of sources) {
    s.triggerEnded();
  }
}

interface SynthInternalsView {
  readonly staticSfxFilters?: Map<string, BiquadFilterNode>;
}

function viewSynthInternals(audio: NightcodexAudio): SynthInternalsView {
  return audio as unknown as SynthInternalsView;
}

function findConnectedFilter(noiseSource: MockBufferSourceNode): {
  readonly noiseGain: MockGainNode;
  readonly filter: MockBiquadFilterNode;
} {
  let noiseGain: MockGainNode | undefined;
  for (const target of noiseSource.everConnectedTo) {
    if (target instanceof MockGainNode) {
      noiseGain = target;
      break;
    }
  }
  expect(noiseGain, 'noise source must connect to an envelope GainNode').toBeDefined();
  // Ensure noise source NEVER connects directly to any BiquadFilterNode
  for (const target of noiseSource.everConnectedTo) {
    expect(target instanceof MockBiquadFilterNode).toBe(false);
  }
  let filter: MockBiquadFilterNode | undefined;
  for (const target of noiseGain!.everConnectedTo) {
    if (target instanceof MockBiquadFilterNode) {
      filter = target;
      break;
    }
  }
  expect(filter, 'noise envelope GainNode must connect to post-envelope static BP filter').toBeDefined();
  return { noiseGain: noiseGain!, filter: filter! };
}

// =============================================================================
// Lightweight Headless ExploreScene Harness (strict TS, zero `any`)
// =============================================================================

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public value = '';
  public htmlFor = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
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

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeDomElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'id') this.id = v;
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public blur(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public querySelectorAll(): FakeDomElement[] {
    return [];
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
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  currentVm: UiViewModel;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;

function installHeadlessGlobals(): FakeDomElement {
  if (savedGlobals.size === 0) {
    for (const key of installedKeys) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const host = new FakeDomElement('div');
  const doc = {
    body: host,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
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
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  return host;
}

afterEach(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, desc);
    }
  }
  savedGlobals.clear();
  vi.restoreAllMocks();
});

function createBootedScene(): SceneInternals {
  const host = installHeadlessGlobals();
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

function makeBaseRun(overrides: Partial<RunState> = {}): RunState {
  const base = createRun(20261212, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  return {
    ...base,
    ...overrides,
  };
}

// =============================================================================
// 1. 5-Floor Ground-Material Footstep Differentiation & Recipe Contracts
// =============================================================================

describe('5-Floor Ground-Material Footstep Acoustic Texture Differentiation', () => {
  it('differentiates all 5 floor recipes (BP frequency/Q, noise tail/peak, sub-thud sweep/peak, and 5F bronze chime)', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1F: standard_lantern (unchanged baseline flagstone)
    ctx.advanceTime(0.2);
    const f1 = captureCue(ctx, () => audio.playCue('footstep', { floorTheme: 'standard_lantern' }));
    expect(f1.played).toBe(true);
    expect(f1.bufferSources).toHaveLength(1);
    expect(f1.oscillators).toHaveLength(1);
    const f1Noise = findConnectedFilter(f1.bufferSources[0]!);
    expect(f1Noise.filter.type).toBe('bandpass');
    expect([420, 505, 590, 675]).toContain(f1Noise.filter.frequency.value);
    expect(f1Noise.filter.Q.value).toBeCloseTo(2.2, 5);
    expect(f1Noise.noiseGain.gain.maxRampValue()).toBeCloseTo(0.028, 5);
    expect(f1Noise.noiseGain.gain.events.at(-1)!.time - f1.startTime).toBeCloseTo(0.035, 4);
    const f1Thud = f1.oscillators[0]!;
    expect(f1Thud.type).toBe('sine');
    expect(f1Thud.frequency.events[0]!.value).toBeGreaterThanOrEqual(110 * 0.97 - 0.1);
    expect(f1Thud.frequency.events[0]!.value).toBeLessThanOrEqual(110 * 1.03 + 0.1);
    expect(f1Thud.frequency.events[1]!.value).toBeGreaterThanOrEqual(65 * 0.97 - 0.1);
    expect(f1Thud.frequency.events[1]!.value).toBeLessThanOrEqual(65 * 1.03 + 0.1);
    expect(f1Thud.frequency.events[1]!.time - f1.startTime).toBeCloseTo(0.025, 4);
    const f1ThudGain = [...f1Thud.everConnectedTo].find((n): n is MockGainNode => n instanceof MockGainNode);
    expect(f1ThudGain?.gain.maxRampValue()).toBeCloseTo(0.022, 5);
    flushVoiceSources(f1.sources);

    // 2F: stele_mist (hollow damp stele stone)
    ctx.advanceTime(0.2);
    const f2 = captureCue(ctx, () => audio.playCue('footstep', { floorTheme: 'stele_mist' }));
    expect(f2.played).toBe(true);
    expect(f2.bufferSources).toHaveLength(1);
    expect(f2.oscillators).toHaveLength(1);
    const f2Noise = findConnectedFilter(f2.bufferSources[0]!);
    expect(f2Noise.filter.type).toBe('bandpass');
    expect(f2Noise.filter.frequency.value).toBe(330);
    expect(f2Noise.filter.Q.value).toBeCloseTo(1.6, 5);
    expect(f2Noise.noiseGain.gain.maxRampValue()).toBeCloseTo(0.025, 5);
    expect(f2Noise.noiseGain.gain.events.at(-1)!.time - f2.startTime).toBeCloseTo(0.044, 4);
    const f2Thud = f2.oscillators[0]!;
    expect(f2Thud.type).toBe('sine');
    expect(f2Thud.frequency.events[0]!.value).toBeGreaterThanOrEqual(92 * 0.97 - 0.1);
    expect(f2Thud.frequency.events[0]!.value).toBeLessThanOrEqual(92 * 1.03 + 0.1);
    expect(f2Thud.frequency.events[1]!.value).toBeGreaterThanOrEqual(54 * 0.97 - 0.1);
    expect(f2Thud.frequency.events[1]!.value).toBeLessThanOrEqual(54 * 1.03 + 0.1);
    expect(f2Thud.frequency.events[1]!.time - f2.startTime).toBeCloseTo(0.032, 4);
    const f2ThudGain = [...f2Thud.everConnectedTo].find((n): n is MockGainNode => n instanceof MockGainNode);
    expect(f2ThudGain?.gain.maxRampValue()).toBeCloseTo(0.022, 5);
    flushVoiceSources(f2.sources);

    // 3F: patrol_lantern (tight crisp seal stone)
    ctx.advanceTime(0.2);
    const f3 = captureCue(ctx, () => audio.playCue('footstep', { floorTheme: 'patrol_lantern' }));
    expect(f3.played).toBe(true);
    expect(f3.bufferSources).toHaveLength(1);
    expect(f3.oscillators).toHaveLength(1);
    const f3Noise = findConnectedFilter(f3.bufferSources[0]!);
    expect(f3Noise.filter.type).toBe('bandpass');
    expect(f3Noise.filter.frequency.value).toBe(780);
    expect(f3Noise.filter.Q.value).toBeCloseTo(2.8, 5);
    expect(f3Noise.noiseGain.gain.maxRampValue()).toBeCloseTo(0.026, 5);
    expect(f3Noise.noiseGain.gain.events.at(-1)!.time - f3.startTime).toBeCloseTo(0.026, 4);
    const f3Thud = f3.oscillators[0]!;
    expect(f3Thud.type).toBe('sine');
    expect(f3Thud.frequency.events[0]!.value).toBeGreaterThanOrEqual(132 * 0.97 - 0.1);
    expect(f3Thud.frequency.events[0]!.value).toBeLessThanOrEqual(132 * 1.03 + 0.1);
    expect(f3Thud.frequency.events[1]!.value).toBeGreaterThanOrEqual(76 * 0.97 - 0.1);
    expect(f3Thud.frequency.events[1]!.value).toBeLessThanOrEqual(76 * 1.03 + 0.1);
    expect(f3Thud.frequency.events[1]!.time - f3.startTime).toBeCloseTo(0.02, 4);
    const f3ThudGain = [...f3Thud.everConnectedTo].find((n): n is MockGainNode => n instanceof MockGainNode);
    expect(f3ThudGain?.gain.maxRampValue()).toBeCloseTo(0.02, 5);
    flushVoiceSources(f3.sources);

    // 4F: corrode_tide (shallow water brush + damp stone thud)
    ctx.advanceTime(0.2);
    const f4 = captureCue(ctx, () => audio.playCue('footstep', { floorTheme: 'corrode_tide' }));
    expect(f4.played).toBe(true);
    expect(f4.bufferSources).toHaveLength(1);
    expect(f4.oscillators).toHaveLength(1);
    const f4Noise = findConnectedFilter(f4.bufferSources[0]!);
    expect(f4Noise.filter.type).toBe('bandpass');
    expect(f4Noise.filter.frequency.value).toBe(960);
    expect(f4Noise.filter.Q.value).toBeCloseTo(1.4, 5);
    expect(f4Noise.noiseGain.gain.maxRampValue()).toBeCloseTo(0.026, 5);
    expect(f4Noise.noiseGain.gain.events.at(-1)!.time - f4.startTime).toBeCloseTo(0.048, 4);
    const f4Thud = f4.oscillators[0]!;
    expect(f4Thud.type).toBe('sine');
    expect(f4Thud.frequency.events[0]!.value).toBeGreaterThanOrEqual(84 * 0.97 - 0.1);
    expect(f4Thud.frequency.events[0]!.value).toBeLessThanOrEqual(84 * 1.03 + 0.1);
    expect(f4Thud.frequency.events[1]!.value).toBeGreaterThanOrEqual(50 * 0.97 - 0.1);
    expect(f4Thud.frequency.events[1]!.value).toBeLessThanOrEqual(50 * 1.03 + 0.1);
    expect(f4Thud.frequency.events[1]!.time - f4.startTime).toBeCloseTo(0.034, 4);
    const f4ThudGain = [...f4Thud.everConnectedTo].find((n): n is MockGainNode => n instanceof MockGainNode);
    expect(f4ThudGain?.gain.maxRampValue()).toBeCloseTo(0.019, 5);
    flushVoiceSources(f4.sources);

    // 5F: bell_echo (bronze-inlaid stone + whisper-light D5 micro-overtone, 0 extra filters)
    ctx.advanceTime(0.2);
    const f5 = captureCue(ctx, () => audio.playCue('footstep', { floorTheme: 'bell_echo' }));
    expect(f5.played).toBe(true);
    expect(f5.bufferSources).toHaveLength(1);
    expect(f5.oscillators).toHaveLength(2);
    expect(f5.filters).toHaveLength(1);
    const f5Noise = findConnectedFilter(f5.bufferSources[0]!);
    expect(f5Noise.filter.type).toBe('bandpass');
    expect(f5Noise.filter.frequency.value).toBe(640);
    expect(f5Noise.filter.Q.value).toBeCloseTo(3.4, 5);
    expect(f5Noise.noiseGain.gain.maxRampValue()).toBeCloseTo(0.024, 5);
    expect(f5Noise.noiseGain.gain.events.at(-1)!.time - f5.startTime).toBeCloseTo(0.036, 4);

    const f5Thud = f5.oscillators[0]!;
    expect(f5Thud.type).toBe('sine');
    expect(f5Thud.frequency.events[0]!.value).toBeGreaterThanOrEqual(118 * 0.97 - 0.1);
    expect(f5Thud.frequency.events[0]!.value).toBeLessThanOrEqual(118 * 1.03 + 0.1);
    expect(f5Thud.frequency.events[1]!.value).toBeGreaterThanOrEqual(68 * 0.97 - 0.1);
    expect(f5Thud.frequency.events[1]!.value).toBeLessThanOrEqual(68 * 1.03 + 0.1);
    expect(f5Thud.frequency.events[1]!.time - f5.startTime).toBeCloseTo(0.028, 4);
    const f5ThudGain = [...f5Thud.everConnectedTo].find((n): n is MockGainNode => n instanceof MockGainNode);
    expect(f5ThudGain?.gain.maxRampValue()).toBeCloseTo(0.02, 5);

    const f5Chime = f5.oscillators[1]!;
    expect(f5Chime.type).toBe('sine');
    expect(f5Chime.frequency.value).toBeGreaterThanOrEqual(PENTATONIC_D_HZ.D5 * 0.97 - 0.2);
    expect(f5Chime.frequency.value).toBeLessThanOrEqual(PENTATONIC_D_HZ.D5 * 1.03 + 0.2);
    const f5ChimeGain = [...f5Chime.everConnectedTo].find(
      (n): n is MockGainNode => n instanceof MockGainNode,
    );
    expect(f5ChimeGain).toBeDefined();
    expect(f5ChimeGain).not.toBe(f5ThudGain);
    expect(f5ChimeGain!.gain.maxRampValue()).toBeCloseTo(0.0075, 5);
    expect(f5ChimeGain!.gain.events.at(-1)!.time - f5.startTime).toBeCloseTo(0.055, 4);
    flushVoiceSources(f5.sources);

    audio.dispose();
  });

  it('falls back to ambienceFloorTheme when floorTheme option is omitted, and honors explicit override', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    audio.setAmbienceFloorTheme('corrode_tide');
    ctx.advanceTime(0.2);
    const inherited = captureCue(ctx, () => audio.playCue('footstep'));
    expect(inherited.played).toBe(true);
    expect(findConnectedFilter(inherited.bufferSources[0]!).filter.frequency.value).toBe(960);
    flushVoiceSources(inherited.sources);

    // Explicit override back to standard_lantern while ambience is corrode_tide
    ctx.advanceTime(0.2);
    const overridden = captureCue(ctx, () =>
      audio.playCue('footstep', { floorTheme: 'standard_lantern' }),
    );
    expect(overridden.played).toBe(true);
    expect([420, 505, 590, 675]).toContain(
      findConnectedFilter(overridden.bufferSources[0]!).filter.frequency.value,
    );
    flushVoiceSources(overridden.sources);

    audio.dispose();
  });
});

// =============================================================================
// 2. Peak Ceiling (<0.032), Mix Hierarchy & Calm Attenuation (<=0.80x)
// =============================================================================

describe('5-Floor Footsteps — Peak Redline, Mix Hierarchy & Calm Softening', () => {
  it('keeps single-node peak strictly < 0.032 and below hit-light across all 5 floors', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    ctx.advanceTime(0.25);
    const hitLight = captureCue(ctx, () => audio.playCue('hit-light'));
    expect(hitLight.played).toBe(true);
    const hitLightMax = Math.max(...hitLight.gains.map((g) => g.gain.maxRampValue()));
    flushVoiceSources(hitLight.sources);

    for (const floorTheme of AMBIENCE_FLOOR_THEMES) {
      ctx.advanceTime(0.25);
      const voice = captureCue(ctx, () => audio.playCue('footstep', { floorTheme }));
      expect(voice.played).toBe(true);
      const maxPeak = Math.max(...voice.gains.map((g) => g.gain.maxRampValue()));
      expect(maxPeak, `${floorTheme} peak (${maxPeak}) must stay < 0.032`).toBeLessThan(0.032);
      expect(maxPeak, `${floorTheme} peak (${maxPeak}) must stay < hit-light (${hitLightMax})`).toBeLessThan(
        hitLightMax,
      );
      flushVoiceSources(voice.sources);
    }

    audio.dispose();
  });

  it('attenuates all 5 floors to <= 0.80x in Calm mode and omits the 5F bronze chime overtone', () => {
    for (const floorTheme of AMBIENCE_FLOOR_THEMES) {
      const fullCtx = new MockAudioContext(48000, 1.0);
      const fullAudio = new NightcodexAudio({
        createContext: () => fullCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(fullAudio.unlock()).toBe(true);
      const fullVoice = captureCue(fullCtx, () => fullAudio.playCue('footstep', { floorTheme }));
      expect(fullVoice.played).toBe(true);
      const fullMax = Math.max(...fullVoice.gains.map((g) => g.gain.maxRampValue()));
      fullAudio.dispose();

      const calmCtx = new MockAudioContext(48000, 1.0);
      const calmAudio = new NightcodexAudio({
        createContext: () => calmCtx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(calmAudio.unlock()).toBe(true);
      const calmVoice = captureCue(calmCtx, () => calmAudio.playCue('footstep', { floorTheme }));
      expect(calmVoice.played).toBe(true);
      const calmMax = Math.max(...calmVoice.gains.map((g) => g.gain.maxRampValue()));

      expect(fullMax).toBeGreaterThan(0);
      expect(
        calmMax / fullMax,
        `${floorTheme} calm/full ratio (${calmMax}/${fullMax}) must be <= 0.80`,
      ).toBeLessThanOrEqual(0.8);

      if (floorTheme === 'bell_echo') {
        expect(fullVoice.oscillators).toHaveLength(2);
        expect(calmVoice.oscillators).toHaveLength(1);
      }

      calmAudio.dispose();
    }

    // Also verify per-call reducedStimulus override omits 5F bronze overtone cleanly
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const perCallCalm = captureCue(ctx, () =>
      audio.playCue('footstep', { floorTheme: 'bell_echo', reducedStimulus: true }),
    );
    expect(perCallCalm.played).toBe(true);
    expect(perCallCalm.oscillators).toHaveLength(1);
    audio.dispose();
  });
});

// =============================================================================
// 3. Static Filter Cache Budget (+4 slots for 2F-5F) & Post-Envelope Topology
// =============================================================================

describe('5-Floor Footsteps — Static Filter Budget & Post-Envelope Safety', () => {
  it('preserves standard_lantern zero-regression and allocates exactly +4 static filter slots across 2F–5F', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Warm standard_lantern (1F) with 60 steps — zero regression (<= 4 static cache entries, <= 8 total created)
    for (let i = 0; i < 60; i += 1) {
      ctx.advanceTime(0.15);
      const v = captureCue(ctx, () => audio.playCue('footstep'));
      expect(v.played).toBe(true);
      findConnectedFilter(v.bufferSources[0]!);
      flushVoiceSources(v.sources);
    }
    const cache = viewSynthInternals(audio).staticSfxFilters;
    expect(cache).toBeDefined();
    const standardSlots = cache!.size;
    expect(standardSlots).toBeGreaterThan(0);
    expect(standardSlots).toBeLessThanOrEqual(4);
    expect(ctx.filters.length).toBeLessThanOrEqual(8);

    // 2. Warm 2F–5F (3 steps each: 1st transient + 2nd promoted into static cache + 3rd steady-state reuse)
    const nonStandardFloors: readonly AmbienceFloorTheme[] = [
      'stele_mist',
      'patrol_lantern',
      'corrode_tide',
      'bell_echo',
    ];
    for (const floorTheme of nonStandardFloors) {
      for (let i = 0; i < 3; i += 1) {
        ctx.advanceTime(0.15);
        const v = captureCue(ctx, () => audio.playCue('footstep', { floorTheme }));
        expect(v.played).toBe(true);
        findConnectedFilter(v.bufferSources[0]!);
        flushVoiceSources(v.sources);
      }
    }

    // Exactly +4 static filter slots for 2F–5F!
    expect(cache!.size - standardSlots).toBe(4);
    expect(cache!.has('bandpass|330|1.6')).toBe(true);
    expect(cache!.has('bandpass|780|2.8')).toBe(true);
    expect(cache!.has('bandpass|960|1.4')).toBe(true);
    expect(cache!.has('bandpass|640|3.4')).toBe(true);

    // 3. Steady-state: 20 more steps across all 5 floors allocate ZERO new BiquadFilterNodes
    const filtersBeforeSteady = ctx.filters.length;
    for (let i = 0; i < 20; i += 1) {
      const floorTheme = AMBIENCE_FLOOR_THEMES[i % AMBIENCE_FLOOR_THEMES.length]!;
      ctx.advanceTime(0.15);
      const v = captureCue(ctx, () => audio.playCue('footstep', { floorTheme }));
      expect(v.played).toBe(true);
      findConnectedFilter(v.bufferSources[0]!);
      flushVoiceSources(v.sources);
    }
    expect(ctx.filters.length - filtersBeforeSteady).toBe(0);

    audio.dispose();
  });
});

// =============================================================================
// 4. Hardening: Safe Option Read (Hostile Getter, Proxy, Prototype Pollution)
// =============================================================================

describe('5-Floor Footsteps — Defensive Option Reading (readOwnOptionValue)', () => {
  it('survives throwing getters, hostile Proxies, prototype pollution, and invalid floorTheme strings', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    audio.setAmbienceFloorTheme('patrol_lantern');

    // 1. Hostile own getter throwing on floorTheme -> no throw, falls back to ambienceFloorTheme (patrol_lantern 780Hz)
    const throwingOptions: { readonly floorTheme?: AmbienceFloorTheme } = {};
    Object.defineProperty(throwingOptions, 'floorTheme', {
      enumerable: true,
      get() {
        throw new Error('hostile floorTheme getter');
      },
    });
    ctx.advanceTime(0.2);
    let captured: CapturedVoice | undefined;
    expect(() => {
      captured = captureCue(ctx, () => audio.playCue('footstep', throwingOptions));
    }).not.toThrow();
    expect(captured?.played).toBe(true);
    expect(findConnectedFilter(captured!.bufferSources[0]!).filter.frequency.value).toBe(780);
    flushVoiceSources(captured!.sources);

    // 2. Hostile Proxy throwing on getOwnPropertyDescriptor('floorTheme') -> safe fallback
    const proxyOptions = new Proxy(
      {},
      {
        getOwnPropertyDescriptor(target, prop) {
          if (prop === 'floorTheme') {
            throw new Error('hostile proxy trap');
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      },
    ) as { readonly floorTheme?: AmbienceFloorTheme };
    ctx.advanceTime(0.2);
    let proxyCaptured: CapturedVoice | undefined;
    expect(() => {
      proxyCaptured = captureCue(ctx, () => audio.playCue('footstep', proxyOptions));
    }).not.toThrow();
    expect(proxyCaptured?.played).toBe(true);
    expect(findConnectedFilter(proxyCaptured!.bufferSources[0]!).filter.frequency.value).toBe(780);
    flushVoiceSources(proxyCaptured!.sources);

    // 3. Prototype-inherited floorTheme MUST be ignored (falls back to ambienceFloorTheme = patrol_lantern 780Hz, NOT bell_echo 640Hz!)
    const protoPolluted = Object.create({ floorTheme: 'bell_echo' }) as {
      readonly floorTheme?: AmbienceFloorTheme;
    };
    ctx.advanceTime(0.2);
    const protoCaptured = captureCue(ctx, () => audio.playCue('footstep', protoPolluted));
    expect(protoCaptured.played).toBe(true);
    expect(findConnectedFilter(protoCaptured.bufferSources[0]!).filter.frequency.value).toBe(780);
    expect(protoCaptured.oscillators).toHaveLength(1);
    flushVoiceSources(protoCaptured.sources);

    // 3b. Null-prototype own floorTheme works cleanly via Object.prototype.hasOwnProperty.call
    const nullProtoOpts = Object.assign(Object.create(null), {
      floorTheme: 'corrode_tide',
    }) as { readonly floorTheme?: AmbienceFloorTheme };
    ctx.advanceTime(0.2);
    const nullProtoCaptured = captureCue(ctx, () => audio.playCue('footstep', nullProtoOpts));
    expect(nullProtoCaptured.played).toBe(true);
    expect(findConnectedFilter(nullProtoCaptured.bufferSources[0]!).filter.frequency.value).toBe(
      960,
    );
    flushVoiceSources(nullProtoCaptured.sources);

    // 4. Malformed / non-existent floorTheme strings fall back cleanly to ambienceFloorTheme (patrol_lantern 780Hz)
    const malformedValues: readonly unknown[] = [
      '__proto__',
      'constructor',
      'toString',
      'invalid_floor_theme',
      null,
      123,
    ];
    for (const bad of malformedValues) {
      ctx.advanceTime(0.2);
      const badCaptured = captureCue(ctx, () =>
        audio.playCue('footstep', { floorTheme: bad as AmbienceFloorTheme }),
      );
      expect(badCaptured.played).toBe(true);
      expect(findConnectedFilter(badCaptured.bufferSources[0]!).filter.frequency.value).toBe(780);
      flushVoiceSources(badCaptured.sources);
    }

    audio.dispose();
  });
});

// =============================================================================
// 5. ExploreScene Wiring: `case 'moved'` 1F–5F Forwarding & Backwards Compat
// =============================================================================

describe('ExploreScene `case "moved"` — 5-Floor Footstep Forwarding', () => {
  it('keeps single-arg playCue("footstep") on 1F and passes { floorTheme } for 2F–5F (both default floor mapping & floorThemeMode)', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const vm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };

      const fireMoved = (stateOverrides: Partial<RunState>, evFloor?: number): void => {
        cueSpy.mockClear();
        const movedEvent: SimEvent = {
          type: 'moved',
          dir: 'right',
          from: { x: 1, y: 1 },
          to: { x: 2, y: 1 },
          floor: evFloor ?? (stateOverrides.floor ?? 1),
        };
        const state = makeBaseRun({
          phase: 'explore',
          ...stateOverrides,
          lastEvents: [movedEvent],
        });
        scene.triggerFeedbackForStep(state, vm, null);
      };

      // 1F (floorThemeMode off) -> explicitly passes { floorTheme: 'standard_lantern' } so stale ambienceFloorTheme never misattributes 1F steps
      fireMoved({ floor: 1, floorThemeMode: false }, 1);
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: 'standard_lantern' }]);

      // 2F–5F (floorThemeMode off) -> maps ev.floor to respective floorTheme
      const expectedByFloor: readonly (readonly [number, AmbienceFloorTheme])[] = [
        [2, 'stele_mist'],
        [3, 'patrol_lantern'],
        [4, 'corrode_tide'],
        [5, 'bell_echo'],
      ];
      for (const [floorNum, expectedTheme] of expectedByFloor) {
        fireMoved({ floor: floorNum, floorThemeMode: false }, floorNum);
        expect(cueSpy).toHaveBeenCalledTimes(1);
        expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: expectedTheme }]);
      }

      // ev.floor missing -> falls back to state.floor
      cueSpy.mockClear();
      const missingFloorEvent = {
        type: 'moved',
        dir: 'right',
        from: { x: 1, y: 1 },
        to: { x: 2, y: 1 },
      } as unknown as SimEvent;
      scene.triggerFeedbackForStep(
        makeBaseRun({
          phase: 'explore',
          floor: 4,
          floorThemeMode: false,
          lastEvents: [missingFloorEvent],
        }),
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: 'corrode_tide' }]);

      // floorThemeMode: true prioritizes state.floorTheme.ruleId
      fireMoved(
        {
          floor: 1,
          floorThemeMode: true,
          floorTheme: { ruleId: 'bell_echo', turn: 1 },
        },
        1,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: 'bell_echo' }]);

      // floorThemeMode: true with ruleId === 'standard_lantern' explicitly forwards { floorTheme: 'standard_lantern' }
      fireMoved(
        {
          floor: 3,
          floorThemeMode: true,
          floorTheme: { ruleId: 'standard_lantern', turn: 1 },
        },
        3,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: 'standard_lantern' }]);

      // floorThemeMode: true with missing floorTheme falls back to ev.floor ?? state.floor
      fireMoved(
        {
          floor: 2,
          floorThemeMode: true,
          floorTheme: undefined,
        },
        2,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy.mock.calls[0]).toEqual(['footstep', { floorTheme: 'stele_mist' }]);
    } finally {
      scene.dispose();
    }
  });

  it('[R28-2] renders 1F standard_lantern 4-band flagstone (1 osc, 420..675Hz) even when audio.ambienceFloorTheme is still bell_echo', () => {
    const scene = createBootedScene();
    try {
      const ctx = new MockAudioContext(48000, 1.0);
      const realAudio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(realAudio.unlock()).toBe(true);
      realAudio.setAmbienceFloorTheme('bell_echo');
      scene.audio.dispose();
      scene.audio = realAudio;

      const vm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };
      const fireRealMoved = (stateOverrides: Partial<RunState>, evFloor: number) => {
        ctx.advanceTime(0.2);
        const startFilters = ctx.filters.length;
        const startOscs = ctx.oscillators.length;
        const startSources = ctx.bufferSources.length;
        const movedEvent: SimEvent = {
          type: 'moved',
          dir: 'right',
          from: { x: 1, y: 1 },
          to: { x: 2, y: 1 },
          floor: evFloor,
        };
        scene.triggerFeedbackForStep(
          makeBaseRun({
            phase: 'explore',
            ...stateOverrides,
            lastEvents: [movedEvent],
          }),
          vm,
          null,
        );
        const newBufSources = ctx.bufferSources.slice(startSources);
        const newOscs = ctx.oscillators.slice(startOscs);
        const newFilters = ctx.filters.slice(startFilters);
        return { newBufSources, newOscs, newFilters };
      };

      // Case A: 1F default (floorThemeMode: false) while ambienceFloorTheme is stale 'bell_echo'
      const f1Step = fireRealMoved({ floor: 1, floorThemeMode: false }, 1);
      expect(f1Step.newBufSources).toHaveLength(1);
      expect(
        f1Step.newOscs,
        'R28-2: 1F footstep must render 1 sine thud (NOT 5F bell_echo 2-osc bronze chime)',
      ).toHaveLength(1);
      const f1Noise = findConnectedFilter(f1Step.newBufSources[0]!);
      expect(
        [420, 505, 590, 675],
        `R28-2: 1F footstep must use 4-band flagstone BP, got ${f1Noise.filter.frequency.value}Hz`,
      ).toContain(f1Noise.filter.frequency.value);

      // Case B: floorThemeMode: true with ruleId === 'standard_lantern' on floor 3 while ambience is still 'bell_echo'
      const overrideStep = fireRealMoved(
        {
          floor: 3,
          floorThemeMode: true,
          floorTheme: { ruleId: 'standard_lantern', turn: 1 },
        },
        3,
      );
      expect(overrideStep.newBufSources).toHaveLength(1);
      expect(overrideStep.newOscs).toHaveLength(1);
      const overrideNoise = findConnectedFilter(overrideStep.newBufSources[0]!);
      expect([420, 505, 590, 675]).toContain(overrideNoise.filter.frequency.value);
    } finally {
      scene.dispose();
    }
  });

  it('[R28-3] playCue survives revoked Proxy, throwing delaySec/reducedStimulus getters, prototype pollution on reducedStimulus, and re-entrant floorTheme getter mutating mute/suspend/dispose', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const proto = Object.prototype as Record<string, unknown>;
    try {
      expect(audio.unlock()).toBe(true);

      // 1. Revoked Proxy passed to playCue('footstep', revokedProxy) must NOT throw
      const revocable = Proxy.revocable<Record<string, unknown>>({ floorTheme: 'bell_echo' }, {});
      revocable.revoke();
      ctx.advanceTime(0.2);
      let revokedPlayed = false;
      expect(() => {
        revokedPlayed = audio.playCue(
          'footstep',
          revocable.proxy as unknown as Parameters<NightcodexAudio['playCue']>[1],
        );
      }).not.toThrow();
      expect(revokedPlayed).toBe(true);

      // 2. Throwing delaySec & reducedStimulus getters degrade cleanly without throwing
      const throwingOpts: Record<string, unknown> = {};
      for (const key of ['delaySec', 'element', 'variant', 'reducedStimulus', 'floorTheme']) {
        Object.defineProperty(throwingOpts, key, {
          enumerable: true,
          get() {
            throw new Error(`hostile ${key} getter`);
          },
        });
      }
      ctx.advanceTime(0.2);
      let throwingPlayed = false;
      expect(() => {
        throwingPlayed = audio.playCue(
          'footstep',
          throwingOpts as unknown as Parameters<NightcodexAudio['playCue']>[1],
        );
      }).not.toThrow();
      expect(throwingPlayed).toBe(true);

      // 3. Object.prototype.reducedStimulus = true must NOT leak calm softening onto playCue('footstep', { floorTheme: 'bell_echo' })
      proto.reducedStimulus = true;
      proto.delaySec = 0.85;
      ctx.advanceTime(0.2);
      const polluted = captureCue(ctx, () =>
        audio.playCue('footstep', { floorTheme: 'bell_echo' }),
      );
      expect(polluted.played).toBe(true);
      expect(
        polluted.oscillators,
        'R28-3: prototype reducedStimulus=true must NOT suppress 5F bronze chime overtone',
      ).toHaveLength(2);
      expect(polluted.oscillators[0]!.startedAt).toBeCloseTo(polluted.startTime, 5);
      delete proto.reducedStimulus;
      delete proto.delaySec;

      // 4. Re-entrant floorTheme getter calling setMuted(true) or setBackgroundSuspended(true) must abort with 0 nodes allocated
      const mutatingMuteOpts: Record<string, unknown> = {};
      Object.defineProperty(mutatingMuteOpts, 'floorTheme', {
        enumerable: true,
        get() {
          audio.setMuted(true);
          return 'bell_echo';
        },
      });
      ctx.advanceTime(0.2);
      const oscBeforeMute = ctx.oscillators.length;
      expect(
        audio.playCue(
          'footstep',
          mutatingMuteOpts as unknown as Parameters<NightcodexAudio['playCue']>[1],
        ),
      ).toBe(false);
      expect(ctx.oscillators.length).toBe(oscBeforeMute);
      audio.setMuted(false);

      const mutatingSuspendOpts: Record<string, unknown> = {};
      Object.defineProperty(mutatingSuspendOpts, 'floorTheme', {
        enumerable: true,
        get() {
          audio.setBackgroundSuspended(true);
          return 'bell_echo';
        },
      });
      ctx.advanceTime(0.2);
      const oscBeforeSuspend = ctx.oscillators.length;
      expect(
        audio.playCue(
          'footstep',
          mutatingSuspendOpts as unknown as Parameters<NightcodexAudio['playCue']>[1],
        ),
      ).toBe(false);
      expect(ctx.oscillators.length).toBe(oscBeforeSuspend);
      audio.setBackgroundSuspended(false);

      // R29-3: Re-entrant ctx.suspend() and audio.dispose() inside own getters must also abort with 0 nodes
      const mutatingCtxSuspendOpts: Record<string, unknown> = {};
      Object.defineProperty(mutatingCtxSuspendOpts, 'element', {
        enumerable: true,
        get() {
          ctx.state = 'suspended';
          return 'metal';
        },
      });
      ctx.advanceTime(0.2);
      const oscBeforeCtxSuspend = ctx.oscillators.length;
      expect(
        audio.playCue(
          'ui-click',
          mutatingCtxSuspendOpts as unknown as Parameters<NightcodexAudio['playCue']>[1],
        ),
      ).toBe(false);
      expect(ctx.oscillators.length).toBe(oscBeforeCtxSuspend);
      ctx.state = 'running';

      const mutatingDisposeOpts: Record<string, unknown> = {};
      Object.defineProperty(mutatingDisposeOpts, 'floorTheme', {
        enumerable: true,
        get() {
          audio.dispose();
          return 'bell_echo';
        },
      });
      ctx.advanceTime(0.2);
      const oscBeforeDispose = ctx.oscillators.length;
      expect(
        audio.playCue(
          'footstep',
          mutatingDisposeOpts as unknown as Parameters<NightcodexAudio['playCue']>[1],
        ),
      ).toBe(false);
      expect(ctx.oscillators.length).toBe(oscBeforeDispose);
    } finally {
      delete proto.reducedStimulus;
      delete proto.delaySec;
      audio.dispose();
    }
  });
});
