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

import type { StaticFilterGetter } from '../src/audio/eventVoices';
import {
  NightcodexAudio,
  type EliteTrialVoiceOptions,
  type FloorDescendVoiceOptions,
  type RelicSynergyVoiceOptions,
  type RunRelightVoiceOptions,
} from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { saveRunState } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RelicInstance, type RunState, type SimEvent } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (zero `any`, deterministic, leak-tracked)
// =============================================================================

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly writtenValues: number[] = [];
  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(name: string, defaultValue: number, getCurrentTime: () => number) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Non-finite AudioParam.value (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.writtenValues.push(value);
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.writtenValues.push(value);
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.writtenValues.push(value);
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    const held = this.evaluateAt(cancelTime);
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    this.insertPoint({ kind: 'set', value: held, time: cancelTime });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    let prevVal = this.intrinsicValue;
    let prevTime = 0;
    for (const pt of this.schedule) {
      if (pt.time <= timeSec) {
        prevVal = pt.value;
        prevTime = pt.time;
        continue;
      }
      if (pt.kind === 'linear' && pt.time > prevTime) {
        const frac = (timeSec - prevTime) / (pt.time - prevTime);
        return prevVal + (pt.value - prevVal) * frac;
      }
      if (pt.kind === 'exp' && pt.time > prevTime && prevVal > 0 && pt.value > 0) {
        const frac = (timeSec - prevTime) / (pt.time - prevTime);
        return prevVal * Math.pow(pt.value / prevVal, frac);
      }
      return prevVal;
    }
    return prevVal;
  }

  public maxWrittenValue(): number {
    let maxVal = 0;
    for (const v of this.writtenValues) {
      if (Number.isFinite(v) && v > maxVal) {
        maxVal = v;
      }
    }
    return maxVal;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

type MockNodeKind =
  | 'destination'
  | 'gain'
  | 'compressor'
  | 'biquadFilter'
  | 'oscillator'
  | 'bufferSource';

class MockAudioNode {
  public readonly nodeKind: MockNodeKind;
  public readonly activeConnections = new Set<MockAudioNode | MockAudioParam>();
  public disconnectCount = 0;
  private readonly onDisconnect: (() => void) | undefined;

  constructor(nodeKind: MockNodeKind, onDisconnect?: () => void) {
    this.nodeKind = nodeKind;
    this.onDisconnect = onDisconnect;
  }

  public connect<T extends MockAudioNode | MockAudioParam>(destination: T): T {
    this.activeConnections.add(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
    this.onDisconnect?.();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;
  constructor(getCurrentTime: () => number, onDisconnect: () => void) {
    super('gain', onDisconnect);
    this.gain = new MockAudioParam('gain', 1, getCurrentTime);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;
  public readonly gain: MockAudioParam;
  constructor(getCurrentTime: () => number, onDisconnect: () => void) {
    super('biquadFilter', onDisconnect);
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime);
    this.gain = new MockAudioParam('gain', 0, getCurrentTime);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;
  constructor(getCurrentTime: () => number, onDisconnect: () => void) {
    super('compressor', onDisconnect);
    this.threshold = new MockAudioParam('threshold', -24, getCurrentTime);
    this.knee = new MockAudioParam('knee', 30, getCurrentTime);
    this.ratio = new MockAudioParam('ratio', 12, getCurrentTime);
    this.attack = new MockAudioParam('attack', 0.003, getCurrentTime);
    this.release = new MockAudioParam('release', 0.25, getCurrentTime);
  }
}

class MockScheduledSourceNode extends MockAudioNode {
  public onended: (() => void) | null = null;
  public startedAt: number | null = null;
  public stoppedAt: number | null = null;
  private readonly onRunningChange: (running: boolean) => void;

  constructor(
    kind: 'oscillator' | 'bufferSource',
    onDisconnect: () => void,
    onRunningChange: (running: boolean) => void,
  ) {
    super(kind, onDisconnect);
    this.onRunningChange = onRunningChange;
  }

  public start(when = 0): void {
    this.startedAt = when;
    this.onRunningChange(true);
  }

  public stop(when?: number): void {
    this.stoppedAt = when ?? 0;
  }

  public finish(): void {
    this.onRunningChange(false);
    const cb = this.onended;
    this.onended = null;
    cb?.();
  }
}

class MockOscillatorNode extends MockScheduledSourceNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  constructor(
    getCurrentTime: () => number,
    onDisconnect: () => void,
    onRunningChange: (running: boolean) => void,
  ) {
    super('oscillator', onDisconnect, onRunningChange);
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime);
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }

  public getChannelData(ch: number): Float32Array {
    return this.channels[ch] ?? new Float32Array(this.length);
  }
}

class MockBufferSourceNode extends MockScheduledSourceNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  constructor(onDisconnect: () => void, onRunningChange: (running: boolean) => void) {
    super('bufferSource', onDisconnect, onRunningChange);
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 48000;
  public readonly destination = new MockAudioNode('destination');
  public readonly liveNodes = new Set<MockAudioNode>();
  public readonly runningSources = new Set<MockScheduledSourceNode>();
  public readonly createdGains: MockGainNode[] = [];
  public readonly createdFilters: MockBiquadFilterNode[] = [];
  public readonly createdOscillators: MockOscillatorNode[] = [];
  public readonly createdBufferSources: MockBufferSourceNode[] = [];

  constructor(initialTimeSec = 1.0) {
    this.currentTime = initialTimeSec;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.liveNodes.add(node);
    this.createdGains.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.liveNodes.add(node);
    this.createdFilters.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.liveNodes.add(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
        this.runningSources.delete(node);
      },
      (running) => {
        if (running) {
          this.runningSources.add(node);
        } else {
          this.runningSources.delete(node);
        }
      },
    );
    this.liveNodes.add(node);
    this.createdOscillators.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode(
      () => {
        this.liveNodes.delete(node);
        this.runningSources.delete(node);
      },
      (running) => {
        if (running) {
          this.runningSources.add(node);
        } else {
          this.runningSources.delete(node);
        }
      },
    );
    this.liveNodes.add(node);
    this.createdBufferSources.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

interface SynthInternals {
  sfxGain: GainNode | null;
  staticSfxFilters: Map<string, BiquadFilterNode>;
  staticSfxFilterInUse: Map<BiquadFilterNode, number>;
  staticSfxFilterSeenKeys: Set<string>;
}

interface CapturedCall {
  readonly played: boolean;
  readonly gains: readonly MockGainNode[];
  readonly filters: readonly MockBiquadFilterNode[];
  readonly sources: readonly MockScheduledSourceNode[];
  readonly maxGainPeak: number;
  readonly earliestStart: number | null;
}

function captureVoiceCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
  const g0 = ctx.createdGains.length;
  const f0 = ctx.createdFilters.length;
  const o0 = ctx.createdOscillators.length;
  const b0 = ctx.createdBufferSources.length;

  const played = invoke();

  const gains = ctx.createdGains.slice(g0);
  const filters = ctx.createdFilters.slice(f0);
  const oscs = ctx.createdOscillators.slice(o0);
  const bufs = ctx.createdBufferSources.slice(b0);
  const sources: MockScheduledSourceNode[] = [...oscs, ...bufs];

  let maxGainPeak = 0;
  for (const g of gains) {
    const peak = g.gain.maxWrittenValue();
    if (peak > maxGainPeak) {
      maxGainPeak = peak;
    }
  }

  let earliestStart: number | null = null;
  for (const src of sources) {
    if (src.startedAt !== null && (earliestStart === null || src.startedAt < earliestStart)) {
      earliestStart = src.startedAt;
    }
  }

  return { played, gains, filters, sources, maxGainPeak, earliestStart };
}

function finishCallSources(calls: readonly CapturedCall[]): void {
  for (const c of calls) {
    for (const s of c.sources) {
      s.finish();
    }
  }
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
  battleOutroView: BattleView | null;
  runState: RunState | null;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  storedMotionChoice: 'full' | 'reduced' | 'system';
  osReducedMotion: boolean;
  syncMotionStimulusMode(): void;
  handleVisibilityChange(): void;
  suppressNextEliteTrialLeaveClick: boolean;
  knownRelicSynergyThresholds: Map<string, number>;
  lastSyncedRelicSynergyRelics: RunState['relics'] | null;
  lastSyncedRelicSynergyCount: number;
  nextRelicSynergyTagsScratch: Set<string>;
  openBaseCampFromSettlement(): void;
  teardownResources(disposeAudio: boolean): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;

function installHeadlessGlobals(seedStorage?: Map<string, string>): {
  readonly host: FakeDomElement;
  readonly storageMap: Map<string, string>;
} {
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
  const storageMap = seedStorage ?? new Map<string, string>();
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
  return { host, storageMap };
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

function createBootedScene(seedStorage?: Map<string, string>): SceneInternals {
  const { host } = installHeadlessGlobals(seedStorage);
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

function makeBaseRun(seed = 20261211, overrides: Partial<RunState> = {}): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    eliteTrialMode: true,
    relicSynergyMode: true,
  });
  return {
    ...base,
    ...overrides,
  };
}

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeExploreVm(scene: SceneInternals): UiViewModel {
  return {
    ...scene.currentVm,
    phase: 'explore',
    battle: null,
  };
}

// =============================================================================
// Part 1: NightcodexAudio — 4 New Procedural Event Voice Methods
// =============================================================================

describe('NightcodexAudio — 4 new event voice methods', () => {
  it('playFloorDescendSfx supports normal/boss floors, calm mode, delaySec, throttle/cap-2, gates, and leak-free cleanup', () => {
    const ctx = new MockAudioContext(2.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });

    // Locked no-op
    expect(audio.playFloorDescendSfx({ floor: 2, isBossFloor: false })).toBe(false);
    expect(audio.unlock()).toBe(true);

    // Normal floor descent
    const norm = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx({ floor: 2, isBossFloor: false }),
    );
    expect(norm.played).toBe(true);
    expect(norm.sources.length).toBeGreaterThanOrEqual(4);
    expect(norm.earliestStart).toBeCloseTo(2.0, 5);

    // Throttle rejection inside 65ms window (0 nodes allocated)
    ctx.advanceTime(0.03);
    const throttled = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx({ floor: 3, isBossFloor: false }),
    );
    expect(throttled.played).toBe(false);
    expect(throttled.sources).toHaveLength(0);

    // Past throttle -> admitted (2nd in cap-2 window)
    ctx.advanceTime(0.05);
    const boss = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx({ floor: 5, isBossFloor: true }, 0.1),
    );
    expect(boss.played).toBe(true);
    expect(boss.earliestStart).toBeGreaterThanOrEqual(2.18 - 1e-5);

    // 3rd call inside 0.22s cap-2 window -> rejected
    ctx.advanceTime(0.07);
    const capped = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx({ floor: 4, isBossFloor: false }),
    );
    expect(capped.played).toBe(false);
    expect(capped.sources).toHaveLength(0);

    finishCallSources([norm, boss]);
    expect(ctx.runningSources.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(4);

    // Calm mode parity (reducedStimulus softens peak)
    ctx.advanceTime(0.5);
    audio.setReducedStimulus(true);
    const calm = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx({ floor: 2, isBossFloor: false }),
    );
    expect(calm.played).toBe(true);
    expect(calm.maxGainPeak).toBeLessThan(norm.maxGainPeak * 0.85);
    finishCallSources([calm]);
    expect(ctx.liveNodes.size).toBe(4);

    // Mute / background-suspended / disposed gates
    ctx.advanceTime(0.5);
    audio.setMuted(true);
    expect(audio.playFloorDescendSfx({ floor: 2 })).toBe(false);
    audio.setMuted(false);
    audio.setBackgroundSuspended(true);
    expect(audio.playFloorDescendSfx({ floor: 2 })).toBe(false);
    audio.setBackgroundSuspended(false);
    audio.dispose();
    expect(audio.playFloorDescendSfx({ floor: 2 })).toBe(false);
    expect(ctx.liveNodes.size).toBe(0);
    expect(ctx.runningSources.size).toBe(0);
  });

  it('playEliteTrialSfx supports enter/accept/decline, calm parity, throttle/anti-stack, gates, and leak-free cleanup', () => {
    const ctx = new MockAudioContext(3.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });

    expect(audio.playEliteTrialSfx({ kind: 'enter' })).toBe(false);
    expect(audio.unlock()).toBe(true);

    const enterCall = captureVoiceCall(ctx, () => audio.playEliteTrialSfx({ kind: 'enter' }));
    expect(enterCall.played).toBe(true);
    expect(enterCall.sources.length).toBeGreaterThanOrEqual(4);

    // Throttled inside 65ms
    ctx.advanceTime(0.02);
    expect(audio.playEliteTrialSfx({ kind: 'accept' })).toBe(false);

    ctx.advanceTime(0.4);
    const acceptCall = captureVoiceCall(ctx, () => audio.playEliteTrialSfx({ kind: 'accept' }));
    expect(acceptCall.played).toBe(true);

    ctx.advanceTime(0.4);
    const declineCall = captureVoiceCall(ctx, () => audio.playEliteTrialSfx({ kind: 'decline' }));
    expect(declineCall.played).toBe(true);

    // Explicit reducedStimulus override softens peak even when audio.reducedStimulus is false
    ctx.advanceTime(0.4);
    const calmOverride = captureVoiceCall(ctx, () =>
      audio.playEliteTrialSfx({ kind: 'accept', reducedStimulus: true }),
    );
    expect(calmOverride.played).toBe(true);
    expect(calmOverride.maxGainPeak).toBeLessThan(acceptCall.maxGainPeak * 0.85);

    finishCallSources([enterCall, acceptCall, declineCall, calmOverride]);
    expect(ctx.runningSources.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(4);

    ctx.advanceTime(0.4);
    audio.setMuted(true);
    expect(audio.playEliteTrialSfx({ kind: 'enter' })).toBe(false);
    audio.setMuted(false);
    audio.setBackgroundSuspended(true);
    expect(audio.playEliteTrialSfx({ kind: 'enter' })).toBe(false);
    audio.setBackgroundSuspended(false);
    audio.dispose();
    expect(audio.playEliteTrialSfx({ kind: 'enter' })).toBe(false);
    expect(ctx.liveNodes.size).toBe(0);
  });

  it('playRelicSynergySfx supports tier 2 & 3 with static filter promotion/reuse, calm parity, throttle/cap-2, and zero leaks', () => {
    const ctx = new MockAudioContext(4.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = audio as unknown as SynthInternals;

    expect(audio.playRelicSynergySfx({ tier: 2 })).toBe(false);
    expect(audio.unlock()).toBe(true);

    // Call 1 (tier 2): transient static filters created & seen keys recorded
    const t2First = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 2 }));
    expect(t2First.played).toBe(true);
    expect(t2First.sources.length).toBeGreaterThanOrEqual(4);
    expect(t2First.filters.length).toBe(2);
    finishCallSources([t2First]);
    expect(ctx.runningSources.size).toBe(0);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Call 2 (tier 2): promotes static LP + BP filters into staticSfxFilters cache
    ctx.advanceTime(0.4);
    const t2Second = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 2 }));
    expect(t2Second.played).toBe(true);
    expect(internals.staticSfxFilters.size).toBe(2);
    expect(internals.staticSfxFilterInUse.size).toBe(2);
    finishCallSources([t2Second]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Call 3 (tier 2): reuses cached static filters with 0 newly created BiquadFilterNodes!
    ctx.advanceTime(0.4);
    const t2Third = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 2 }));
    expect(t2Third.played).toBe(true);
    expect(t2Third.filters).toHaveLength(0);
    expect(internals.staticSfxFilterInUse.size).toBe(2);
    finishCallSources([t2Third]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Tier 3 (peak) schedules richer bloom (more sources than tier 2) and reuses static filters on 3rd call
    ctx.advanceTime(0.4);
    const t3First = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 3 }));
    expect(t3First.played).toBe(true);
    expect(t3First.sources.length).toBeGreaterThan(t2First.sources.length);
    finishCallSources([t3First]);
    ctx.advanceTime(0.4);
    const t3Second = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 3 }));
    expect(t3Second.played).toBe(true);
    finishCallSources([t3Second]);
    ctx.advanceTime(0.4);
    const t3Third = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 3 }));
    expect(t3Third.played).toBe(true);
    expect(t3Third.filters).toHaveLength(0);
    finishCallSources([t3Third]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Calm parity softens peak
    ctx.advanceTime(0.4);
    audio.setReducedStimulus(true);
    const t3Calm = captureVoiceCall(ctx, () => audio.playRelicSynergySfx({ tier: 3 }));
    expect(t3Calm.played).toBe(true);
    expect(t3Calm.maxGainPeak).toBeLessThan(t3First.maxGainPeak * 0.85);
    finishCallSources([t3Calm]);

    // Throttle + mute/background-suspended/dispose gates
    ctx.advanceTime(0.02);
    expect(audio.playRelicSynergySfx({ tier: 2 })).toBe(false);
    ctx.advanceTime(0.4);
    audio.setMuted(true);
    expect(audio.playRelicSynergySfx({ tier: 2 })).toBe(false);
    audio.setMuted(false);
    audio.setBackgroundSuspended(true);
    expect(audio.playRelicSynergySfx({ tier: 2 })).toBe(false);
    audio.setBackgroundSuspended(false);
    audio.dispose();
    expect(audio.playRelicSynergySfx({ tier: 2 })).toBe(false);
    expect(internals.staticSfxFilterInUse.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(0);
    expect(ctx.runningSources.size).toBe(0);
  });

  it('playRunRelightSfx promotes/reuses static filters, softens in calm mode, respects throttle/gates, and disposes with 0 leaks', () => {
    const ctx = new MockAudioContext(5.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = audio as unknown as SynthInternals;

    expect(audio.playRunRelightSfx()).toBe(false);
    expect(audio.unlock()).toBe(true);

    // Call 1 -> transient filters, seen keys recorded
    const first = captureVoiceCall(ctx, () => audio.playRunRelightSfx());
    expect(first.played).toBe(true);
    expect(first.sources.length).toBeGreaterThanOrEqual(4);
    expect(first.filters.length).toBe(2);
    finishCallSources([first]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Call 2 -> promotes static filters into cache
    ctx.advanceTime(0.4);
    const second = captureVoiceCall(ctx, () => audio.playRunRelightSfx());
    expect(second.played).toBe(true);
    expect(internals.staticSfxFilters.size).toBe(2);
    expect(internals.staticSfxFilterInUse.size).toBe(2);
    finishCallSources([second]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Call 3 -> reuses cached static filters (0 new BiquadFilterNodes)
    ctx.advanceTime(0.4);
    const third = captureVoiceCall(ctx, () => audio.playRunRelightSfx());
    expect(third.played).toBe(true);
    expect(third.filters).toHaveLength(0);
    finishCallSources([third]);
    expect(internals.staticSfxFilterInUse.size).toBe(0);

    // Calm parity
    ctx.advanceTime(0.4);
    audio.setReducedStimulus(true);
    const calm = captureVoiceCall(ctx, () => audio.playRunRelightSfx());
    expect(calm.played).toBe(true);
    expect(calm.maxGainPeak).toBeLessThan(first.maxGainPeak * 0.85);
    finishCallSources([calm]);

    // Throttle + mute/suspended/dispose gates
    ctx.advanceTime(0.02);
    expect(audio.playRunRelightSfx()).toBe(false);
    ctx.advanceTime(0.4);
    audio.setMuted(true);
    expect(audio.playRunRelightSfx()).toBe(false);
    audio.setMuted(false);
    audio.setBackgroundSuspended(true);
    expect(audio.playRunRelightSfx()).toBe(false);
    audio.setBackgroundSuspended(false);
    audio.dispose();
    expect(audio.playRunRelightSfx()).toBe(false);
    expect(internals.staticSfxFilterInUse.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(0);
    expect(ctx.runningSources.size).toBe(0);
  });

  it('[CAND_B-2] ignores prototype-inherited options and poisoned getStaticFilter across all 4 new event voice methods', () => {
    const poisonedGetStaticFilter = vi.fn(() => {
      throw new Error('poisoned prototype getStaticFilter must never be invoked');
    });
    const pollutedOpts = Object.create({
      floor: 5,
      isBossFloor: true,
      kind: 'accept',
      tier: 3,
      gainScale: 0.1,
      reducedStimulus: true,
      getStaticFilter: poisonedGetStaticFilter,
    }) as Record<string, unknown>;

    // 1. playFloorDescendSfx: polluted options must match default call (no boss floor / 0.1 gain / calm leak)
    const ctxFloorA = new MockAudioContext(10.0);
    const audioFloorA = new NightcodexAudio({ createContext: () => ctxFloorA.asAudioContext() });
    expect(audioFloorA.unlock()).toBe(true);
    const defaultFloor = captureVoiceCall(ctxFloorA, () => audioFloorA.playFloorDescendSfx());

    const ctxFloorB = new MockAudioContext(10.0);
    const audioFloorB = new NightcodexAudio({ createContext: () => ctxFloorB.asAudioContext() });
    expect(audioFloorB.unlock()).toBe(true);
    const pollutedFloor = captureVoiceCall(ctxFloorB, () =>
      audioFloorB.playFloorDescendSfx(pollutedOpts as FloorDescendVoiceOptions),
    );
    expect(pollutedFloor.played).toBe(true);
    expect(pollutedFloor.sources.length).toBe(defaultFloor.sources.length);
    expect(pollutedFloor.maxGainPeak).toBeCloseTo(defaultFloor.maxGainPeak, 6);
    expect(pollutedFloor.filters[0]?.frequency.writtenValues[0]).toBeCloseTo(
      defaultFloor.filters[0]?.frequency.writtenValues[0] ?? -1,
      4,
    );
    finishCallSources([defaultFloor, pollutedFloor]);
    audioFloorA.dispose();
    audioFloorB.dispose();

    // 2. playEliteTrialSfx: polluted options must match default 'enter' call (NOT 'accept' / 0.1 gain / calm)
    const ctxTrialA = new MockAudioContext(10.0);
    const audioTrialA = new NightcodexAudio({ createContext: () => ctxTrialA.asAudioContext() });
    expect(audioTrialA.unlock()).toBe(true);
    const defaultTrial = captureVoiceCall(ctxTrialA, () => audioTrialA.playEliteTrialSfx());

    const ctxTrialB = new MockAudioContext(10.0);
    const audioTrialB = new NightcodexAudio({ createContext: () => ctxTrialB.asAudioContext() });
    expect(audioTrialB.unlock()).toBe(true);
    const pollutedTrial = captureVoiceCall(ctxTrialB, () =>
      audioTrialB.playEliteTrialSfx(pollutedOpts as EliteTrialVoiceOptions),
    );
    expect(pollutedTrial.played).toBe(true);
    expect(pollutedTrial.sources.length).toBe(defaultTrial.sources.length);
    expect(pollutedTrial.maxGainPeak).toBeCloseTo(defaultTrial.maxGainPeak, 6);
    expect(pollutedTrial.filters[0]?.frequency.writtenValues[0]).toBeCloseTo(
      defaultTrial.filters[0]?.frequency.writtenValues[0] ?? -1,
      4,
    );
    finishCallSources([defaultTrial, pollutedTrial]);
    audioTrialA.dispose();
    audioTrialB.dispose();

    // 3. playRelicSynergySfx: polluted options must match default tier-2 call and never invoke inherited getStaticFilter
    const ctxSynA = new MockAudioContext(10.0);
    const audioSynA = new NightcodexAudio({ createContext: () => ctxSynA.asAudioContext() });
    expect(audioSynA.unlock()).toBe(true);
    const defaultSyn = captureVoiceCall(ctxSynA, () => audioSynA.playRelicSynergySfx());

    const ctxSynB = new MockAudioContext(10.0);
    const audioSynB = new NightcodexAudio({ createContext: () => ctxSynB.asAudioContext() });
    expect(audioSynB.unlock()).toBe(true);
    const pollutedSyn = captureVoiceCall(ctxSynB, () =>
      audioSynB.playRelicSynergySfx(pollutedOpts as RelicSynergyVoiceOptions),
    );
    expect(pollutedSyn.played).toBe(true);
    expect(pollutedSyn.sources.length).toBe(defaultSyn.sources.length);
    expect(pollutedSyn.maxGainPeak).toBeCloseTo(defaultSyn.maxGainPeak, 6);
    finishCallSources([defaultSyn, pollutedSyn]);
    audioSynA.dispose();
    audioSynB.dispose();

    // 4. playRunRelightSfx: polluted options must match default call and never invoke inherited getStaticFilter
    const ctxRelA = new MockAudioContext(10.0);
    const audioRelA = new NightcodexAudio({ createContext: () => ctxRelA.asAudioContext() });
    expect(audioRelA.unlock()).toBe(true);
    const defaultRel = captureVoiceCall(ctxRelA, () => audioRelA.playRunRelightSfx());

    const ctxRelB = new MockAudioContext(10.0);
    const audioRelB = new NightcodexAudio({ createContext: () => ctxRelB.asAudioContext() });
    expect(audioRelB.unlock()).toBe(true);
    const pollutedRel = captureVoiceCall(ctxRelB, () =>
      audioRelB.playRunRelightSfx(pollutedOpts as RunRelightVoiceOptions),
    );
    expect(pollutedRel.played).toBe(true);
    expect(pollutedRel.sources.length).toBe(defaultRel.sources.length);
    expect(pollutedRel.maxGainPeak).toBeCloseTo(defaultRel.maxGainPeak, 6);
    finishCallSources([defaultRel, pollutedRel]);
    audioRelA.dispose();
    audioRelB.dispose();

    expect(poisonedGetStaticFilter).toHaveBeenCalledTimes(0);
  });

  it('[CAND_B-2] honors own-property getStaticFilter only when unattenuated (dest === sfxGain) and routes colliding 80ms calls through 0.64x attenuateGain', () => {
    const cases: readonly {
      readonly name: string;
      readonly play: (audio: NightcodexAudio, getStaticFilter: StaticFilterGetter) => boolean;
    }[] = [
      {
        name: 'playRelicSynergySfx',
        play: (audio, getStaticFilter) => audio.playRelicSynergySfx({ tier: 2, getStaticFilter }),
      },
      {
        name: 'playRunRelightSfx',
        play: (audio, getStaticFilter) => audio.playRunRelightSfx({ getStaticFilter }),
      },
    ];

    for (const tc of cases) {
      const ctx = new MockAudioContext(12.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = audio as unknown as SynthInternals;
      expect(audio.unlock()).toBe(true);
      const sfxGainNode = internals.sfxGain as unknown as MockGainNode;

      const customFilterNodes: MockBiquadFilterNode[] = [];
      const customGetter = vi.fn<StaticFilterGetter>((type, frequencyHz, q) => {
        const filter = ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = frequencyHz;
        filter.Q.value = q;
        filter.connect(ctx.destination);
        customFilterNodes.push(filter);
        return filter as unknown as BiquadFilterNode;
      });

      // Call #1 (uncontended -> dest === sfxGain): invokes own-property customGetter
      const call1 = captureVoiceCall(ctx, () => tc.play(audio, customGetter));
      expect(call1.played, `${tc.name} call #1 played`).toBe(true);
      const callsAfterFirst = customGetter.mock.calls.length;
      expect(callsAfterFirst, `${tc.name} call #1 invoked customGetter`).toBeGreaterThan(0);

      // Call #2 (80ms apart -> past 65ms throttle, inside 220ms cap-2 anti-stack window -> attenuated <= 0.64x)
      ctx.advanceTime(0.08);
      const call2 = captureVoiceCall(ctx, () => tc.play(audio, customGetter));
      expect(call2.played, `${tc.name} call #2 played`).toBe(true);
      expect(
        customGetter.mock.calls.length,
        `${tc.name} call #2 must NOT invoke customGetter when attenuated`,
      ).toBe(callsAfterFirst);

      // playEventVoice creates attenuateGain first, connected directly to sfxGain, with gain <= 0.64x
      // (min of 0.64 overlap scale and 1/sqrt(2.65) ≈ 0.6143 combat burst accent scale at 80ms)
      const expectedAt80ms = Math.min(0.64, 1 / Math.sqrt(1 + 1.65));
      const attenuateGain = call2.gains.find(
        (g) =>
          g.activeConnections.has(sfxGainNode) &&
          g.gain.writtenValues.some((v) => Math.abs(v - expectedAt80ms) < 1e-5),
      );
      expect(attenuateGain, `${tc.name} call #2 created attenuated wrapper GainNode`).toBeDefined();
      expect(call2.filters.length, `${tc.name} call #2 allocated transient filters`).toBeGreaterThan(
        0,
      );
      for (const filter of call2.filters) {
        expect(
          filter.activeConnections.has(attenuateGain!),
          `${tc.name} call #2 filter connects to attenuateGain (not sfxGain/destination)`,
        ).toBe(true);
      }

      finishCallSources([call1, call2]);

      // Also verify exact 0.64x overlap attenuation window (190ms apart: outside 180ms burst window, inside 220ms cap window)
      ctx.advanceTime(0.5);
      const call3 = captureVoiceCall(ctx, () => tc.play(audio, customGetter));
      expect(call3.played, `${tc.name} call #3 uncontended played`).toBe(true);
      const callsAfterThird = customGetter.mock.calls.length;
      expect(callsAfterThird).toBeGreaterThan(callsAfterFirst);

      ctx.advanceTime(0.19);
      const call4 = captureVoiceCall(ctx, () => tc.play(audio, customGetter));
      expect(call4.played, `${tc.name} call #4 (190ms colliding) played`).toBe(true);
      expect(customGetter.mock.calls.length).toBe(callsAfterThird);
      const exact064Gain = call4.gains.find(
        (g) =>
          g.activeConnections.has(sfxGainNode) &&
          g.gain.writtenValues.some((v) => Math.abs(v - 0.64) < 1e-5),
      );
      expect(exact064Gain, `${tc.name} call #4 created exact 0.64x attenuateGain`).toBeDefined();
      expect(call4.filters.length).toBeGreaterThan(0);
      for (const filter of call4.filters) {
        expect(filter.activeConnections.has(exact064Gain!)).toBe(true);
      }

      finishCallSources([call3, call4]);
      for (const customFilter of customFilterNodes) {
        customFilter.disconnect();
      }
      expect(ctx.runningSources.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
    }
  });

  it('[CAND_B-3c] rolls back static filters, nodes, and throttle/anti-stack on mid-build createOscillator throw across call #1 (transient/seenKey) and call #2 (promotion) for playRelicSynergySfx and playRunRelightSfx', () => {
    const cases: readonly {
      readonly name: string;
      readonly play: (audio: NightcodexAudio) => boolean;
    }[] = [
      {
        name: 'playRelicSynergySfx',
        play: (audio) => audio.playRelicSynergySfx({ tier: 2 }),
      },
      {
        name: 'playRunRelightSfx',
        play: (audio) => audio.playRunRelightSfx(),
      },
    ];

    for (const tc of cases) {
      // Path A: Call #1 (transient filter + pending seenKey) throws on 2nd oscillator
      {
        const ctx = new MockAudioContext(20.0);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        const internals = audio as unknown as SynthInternals;
        expect(audio.unlock()).toBe(true);

        const origCreateOsc = ctx.createOscillator.bind(ctx);
        let oscCount = 0;
        ctx.createOscillator = () => {
          oscCount += 1;
          if (oscCount === 2) {
            throw new Error(`Sabotaged 2nd oscillator in ${tc.name} call #1`);
          }
          return origCreateOsc();
        };

        const failedCall = captureVoiceCall(ctx, () => tc.play(audio));
        expect(failedCall.played, `${tc.name} call #1 throw returns false`).toBe(false);
        expect(
          failedCall.filters.length,
          `${tc.name} call #1 allocated filter before throw`,
        ).toBeGreaterThanOrEqual(1);
        expect(internals.staticSfxFilters.size).toBe(0);
        expect(internals.staticSfxFilterInUse.size).toBe(0);
        expect(ctx.liveNodes.size).toBe(4);
        expect(ctx.runningSources.size).toBe(0);

        // Immediate healthy retry at the EXACT same currentTime must succeed (throttle/anti-stack unpoisoned)
        ctx.createOscillator = origCreateOsc;
        const retryCall = captureVoiceCall(ctx, () => tc.play(audio));
        expect(retryCall.played, `${tc.name} call #1 immediate retry returns true`).toBe(true);
        expect(retryCall.sources.length).toBeGreaterThanOrEqual(4);
        finishCallSources([retryCall]);
        expect(ctx.runningSources.size).toBe(0);
        expect(ctx.liveNodes.size).toBe(4);
        expect(internals.staticSfxFilterInUse.size).toBe(0);
        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }

      // Path B: Call #2 (promotion path) throws on 2nd oscillator
      {
        const ctx = new MockAudioContext(30.0);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        const internals = audio as unknown as SynthInternals;
        expect(audio.unlock()).toBe(true);

        const firstCall = captureVoiceCall(ctx, () => tc.play(audio));
        expect(firstCall.played).toBe(true);
        finishCallSources([firstCall]);
        expect(internals.staticSfxFilters.size).toBe(0);
        expect(internals.staticSfxFilterInUse.size).toBe(0);
        expect(ctx.liveNodes.size).toBe(4);

        ctx.advanceTime(0.4);
        const origCreateOsc = ctx.createOscillator.bind(ctx);
        let oscCount = 0;
        ctx.createOscillator = () => {
          oscCount += 1;
          if (oscCount === 2) {
            throw new Error(`Sabotaged 2nd oscillator in ${tc.name} call #2 promotion`);
          }
          return origCreateOsc();
        };

        const failedPromo = captureVoiceCall(ctx, () => tc.play(audio));
        expect(failedPromo.played, `${tc.name} call #2 promotion throw returns false`).toBe(false);
        expect(
          failedPromo.filters.length,
          `${tc.name} call #2 allocated promoted filter before throw`,
        ).toBeGreaterThanOrEqual(1);
        expect(internals.staticSfxFilters.size).toBe(0);
        expect(internals.staticSfxFilterInUse.size).toBe(0);
        expect(ctx.liveNodes.size).toBe(4);
        expect(ctx.runningSources.size).toBe(0);

        // Immediate healthy retry at the EXACT same currentTime succeeds and promotes cleanly
        ctx.createOscillator = origCreateOsc;
        const retryPromo = captureVoiceCall(ctx, () => tc.play(audio));
        expect(retryPromo.played, `${tc.name} call #2 immediate retry returns true`).toBe(true);
        expect(internals.staticSfxFilters.size).toBe(2);
        expect(internals.staticSfxFilterInUse.size).toBe(2);
        finishCallSources([retryPromo]);
        expect(ctx.runningSources.size).toBe(0);
        expect(internals.staticSfxFilterInUse.size).toBe(0);
        expect(ctx.liveNodes.size).toBe(4 + internals.staticSfxFilters.size);
        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }
    }
  });
});

// =============================================================================
// Part 2: ExploreScene — All 6 New Audio Event Hooks (Layering + Safety)
// =============================================================================

describe('ExploreScene — 6 new event voice wiring hooks', () => {
  it('layers playFloorDescendSfx on floor_descended for normal and boss floors without removing boss-gong or playLevelUpCue', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const levelUpSpy = vi.spyOn(scene.audio, 'playLevelUpCue').mockReturnValue(true);
      const descendSpy = vi.spyOn(scene.audio, 'playFloorDescendSfx').mockReturnValue(true);
      const base = makeBaseRun(9101);
      const vm = makeExploreVm(scene);

      // Normal floor descent (F2)
      scene.triggerFeedbackForStep(
        {
          ...base,
          floor: 2,
          phase: 'explore',
          lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
        },
        vm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalledWith('boss-gong');
      expect(levelUpSpy).toHaveBeenCalledWith(0);
      expect(descendSpy).toHaveBeenCalledTimes(1);
      expect(descendSpy).toHaveBeenCalledWith({ floor: 2, isBossFloor: false });

      // Boss floor descent (F5)
      cueSpy.mockClear();
      levelUpSpy.mockClear();
      descendSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          floor: 5,
          phase: 'explore',
          lastEvents: [{ type: 'floor_descended', floor: 5, isBossFloor: true }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('boss-gong');
      expect(levelUpSpy).toHaveBeenCalledWith(0.42);
      expect(descendSpy).toHaveBeenCalledTimes(1);
      expect(descendSpy).toHaveBeenCalledWith({ floor: 5, isBossFloor: true });
    } finally {
      scene.dispose();
    }
  });

  it('layers playEliteTrialSfx on elite_trial_entered, elite_trial_resolved(leave, even when click suppressed), and trial encounter_triggered(accept) while ignoring normal elite encounters', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const encounterSpy = vi.spyOn(scene.audio, 'playEncounterStartSfx').mockReturnValue(true);
      const trialSpy = vi.spyOn(scene.audio, 'playEliteTrialSfx').mockReturnValue(true);
      const base = makeBaseRun(9102);
      const vm = makeExploreVm(scene);

      // 1. elite_trial_entered -> locked ui-click confirm + playEliteTrialSfx({ kind: 'enter' })
      scene.triggerFeedbackForStep(
        {
          ...base,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'elite_trial_entered',
              eliteTrialId: 'et_1',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              pos: { x: 3, y: 3 },
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(trialSpy).toHaveBeenCalledTimes(1);
      expect(trialSpy).toHaveBeenCalledWith({ kind: 'enter' });

      // 2. elite_trial_resolved(leave) normal -> ui-click focus + decline
      cueSpy.mockClear();
      trialSpy.mockClear();
      scene.suppressNextEliteTrialLeaveClick = false;
      scene.triggerFeedbackForStep(
        {
          ...base,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_1',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'leave',
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(trialSpy).toHaveBeenCalledTimes(1);
      expect(trialSpy).toHaveBeenCalledWith({ kind: 'decline' });

      // 3. elite_trial_resolved(leave) with suppressNextEliteTrialLeaveClick = true -> STILL fires decline!
      cueSpy.mockClear();
      trialSpy.mockClear();
      scene.suppressNextEliteTrialLeaveClick = true;
      scene.triggerFeedbackForStep(
        {
          ...base,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_2',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'leave',
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(trialSpy).toHaveBeenCalledTimes(1);
      expect(trialSpy).toHaveBeenCalledWith({ kind: 'decline' });
      scene.suppressNextEliteTrialLeaveClick = false;

      // 4. encounter_triggered for Elite Trial accept -> layers accept alongside playEncounterStartSfx
      encounterSpy.mockClear();
      trialSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          eliteTrialMode: true,
          phase: 'battle',
          battle: {
            ...(base.battle as NonNullable<RunState['battle']>),
            encounterId: 'et_battle_1',
            eliteTrialId: 'et_1',
            enemies: [],
          } as unknown as RunState['battle'],
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'et_battle_1',
              speciesId: 'echo_eave',
              tier: 'elite',
              initiatedBy: 'player',
            },
          ],
        },
        vm,
        null,
      );
      expect(encounterSpy).toHaveBeenCalledWith({ tier: 'elite', initiatedBy: 'player' });
      expect(trialSpy).toHaveBeenCalledTimes(1);
      expect(trialSpy).toHaveBeenCalledWith({ kind: 'accept' });

      // 5. Normal elite encounter (no eliteTrialId) MUST NOT trigger playEliteTrialSfx
      encounterSpy.mockClear();
      trialSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          eliteTrialMode: true,
          phase: 'battle',
          battle: {
            ...(base.battle as NonNullable<RunState['battle']>),
            encounterId: 'enc_elite_normal',
            enemies: [],
          } as unknown as RunState['battle'],
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_elite_normal',
              speciesId: 'echo_eave',
              tier: 'elite',
              initiatedBy: 'player',
            },
          ],
        },
        vm,
        null,
      );
      expect(encounterSpy).toHaveBeenCalledWith({ tier: 'elite', initiatedBy: 'player' });
      expect(trialSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('layers playRunRelightSfx on run_restarted alongside locked ui-click confirm', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const relightSpy = vi.spyOn(scene.audio, 'playRunRelightSfx').mockReturnValue(true);
      const base = makeBaseRun(9103);
      const vm = makeExploreVm(scene);

      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'run_restarted', seed: 9999 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(relightSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('triggers playRelicSynergySfx with piece-count threshold (2 | 3) on 0->2, 2->3, and simultaneous crossings while staying silent on boot, save-load, repeat updates, and restart', () => {
    // 1. Save-load boot silence: pre-save a run already holding 2 echo relics -> booting MUST NOT chime
    const storageMap = new Map<string, string>();
    const preSavedState = makeBaseRun(9200, {
      relicSynergyMode: true,
      relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
    });
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    };
    expect(saveRunState(preSavedState, fakeStorage).ok).toBe(true);

    const resumedScene = createBootedScene(storageMap);
    try {
      const synergySpy = vi.spyOn(resumedScene.audio, 'playRelicSynergySfx').mockReturnValue(true);
      expect(resumedScene.knownRelicSynergyThresholds.get('echo')).toBe(2);

      const vm = makeExploreVm(resumedScene);

      // Repeat step with same 2 echo relics -> MUST stay silent
      resumedScene.triggerFeedbackForStep(
        {
          ...preSavedState,
          tick: 2,
          lastEvents: [{ type: 'waited', tick: 2 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();

      // Acquire 3rd echo relic (2 -> 3) -> MUST fire tier: 3 (piece-count threshold, NOT raw activeTier 2!)
      resumedScene.triggerFeedbackForStep(
        {
          ...preSavedState,
          tick: 3,
          relics: [
            makeRelic('relic_echo_bell'),
            makeRelic('relic_night_lantern'),
            makeRelic('relic_bone_flute'),
          ],
          lastEvents: [{ type: 'waited', tick: 3 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 3 });

      // Repeat step at tier 3 -> MUST stay silent
      synergySpy.mockClear();
      resumedScene.triggerFeedbackForStep(
        {
          ...preSavedState,
          tick: 4,
          relics: [
            makeRelic('relic_echo_bell'),
            makeRelic('relic_night_lantern'),
            makeRelic('relic_bone_flute'),
          ],
          lastEvents: [{ type: 'waited', tick: 4 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();

      // run_restarted clears knownRelicSynergyThresholds and MUST NOT chime
      resumedScene.triggerFeedbackForStep(
        {
          ...makeBaseRun(9201, { relicSynergyMode: true, relics: [] }),
          lastEvents: [{ type: 'run_restarted', seed: 9201 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();
      expect(resumedScene.knownRelicSynergyThresholds.size).toBe(0);

      // Fresh run live 0 -> 2 upgrade (2 echo relics) -> MUST fire tier: 2
      const freshBase = makeBaseRun(9201, { relicSynergyMode: true });
      resumedScene.triggerFeedbackForStep(
        {
          ...freshBase,
          tick: 1,
          relics: [makeRelic('relic_echo_bell')],
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();

      resumedScene.triggerFeedbackForStep(
        {
          ...freshBase,
          tick: 2,
          relics: [
            makeRelic('relic_echo_bell'),
            makeRelic('relic_night_lantern'),
            makeRelic('relic_stone_girdle'), // 1 seal
          ],
          lastEvents: [{ type: 'waited', tick: 2 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });

      // Simultaneous crossing: add relic_hush_pin (['seal', 'echo']) -> seal 1->2 AND echo 2->3!
      // MUST fire ONE call with tier: 3 (choosing 3 over 2)
      synergySpy.mockClear();
      resumedScene.triggerFeedbackForStep(
        {
          ...freshBase,
          tick: 3,
          relics: [
            makeRelic('relic_echo_bell'),
            makeRelic('relic_night_lantern'),
            makeRelic('relic_stone_girdle'),
            makeRelic('relic_hush_pin'),
          ],
          lastEvents: [{ type: 'waited', tick: 3 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 3 });

      // teardownResources clears knownRelicSynergyThresholds
      resumedScene.teardownResources(false);
      expect(resumedScene.knownRelicSynergyThresholds.size).toBe(0);
    } finally {
      resumedScene.dispose();
    }
  });

  it('survives partial/empty {} audio stubs cleanly across all 6 new hooks without throwing', () => {
    const scene = createBootedScene();
    try {
      const base = makeBaseRun(9300, {
        eliteTrialMode: true,
        relicSynergyMode: true,
      });
      const vm = makeExploreVm(scene);
      scene.audio = {} as unknown as NightcodexAudio;

      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            floor: 3,
            relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
            battle: {
              encounterId: 'et_stub',
              eliteTrialId: 'et_stub_1',
              enemies: [],
            } as unknown as RunState['battle'],
            lastEvents: [
              { type: 'floor_descended', floor: 3, isBossFloor: true },
              {
                type: 'elite_trial_entered',
                eliteTrialId: 'et_stub_1',
                kind: 'echo_duel',
                rewardKind: 'rare_relic',
                pos: { x: 2, y: 2 },
              },
              {
                type: 'elite_trial_resolved',
                eliteTrialId: 'et_stub_1',
                kind: 'echo_duel',
                rewardKind: 'rare_relic',
                choice: 'leave',
              },
              {
                type: 'encounter_triggered',
                encounterId: 'et_stub',
                speciesId: 'echo_eave',
                tier: 'elite',
                initiatedBy: 'player',
              },
            ] as readonly SimEvent[],
          },
          vm,
          null,
        );
        scene.triggerFeedbackForStep(
          {
            ...base,
            relics: [],
            lastEvents: [{ type: 'run_restarted', seed: 9301 }],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('[CAND_B-1] memoizes syncAndDetectRelicSynergyUpgrade across 20 unchanged steps with 0 redundant relic.active reads while detecting in-place .push() and new array ref upgrades to tier 3', () => {
    const scene = createBootedScene();
    try {
      const synergySpy = vi.spyOn(scene.audio, 'playRelicSynergySfx').mockReturnValue(true);
      const base = makeBaseRun(9400, { relicSynergyMode: true });
      const vm = makeExploreVm(scene);

      let activeReadCount = 0;
      const makeInstrumentedRelic = (id: string): RelicInstance => {
        const relic: RelicInstance = {
          id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        };
        Object.defineProperty(relic, 'active', {
          enumerable: true,
          configurable: true,
          get() {
            activeReadCount += 1;
            return true;
          },
        });
        return relic;
      };

      const sharedRelics: RelicInstance[] = [
        makeInstrumentedRelic('relic_echo_bell'),
        makeInstrumentedRelic('relic_night_lantern'),
      ];

      // Initial sync: 0 -> 2 fires tier 2 and memoizes (sharedRelics, length = 2)
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 1,
          relics: sharedRelics,
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });
      expect(activeReadCount).toBeGreaterThan(0);

      // 20 unchanged triggerFeedbackForStep calls on the same sharedRelics array -> 0 redundant reads
      activeReadCount = 0;
      synergySpy.mockClear();
      for (let step = 2; step <= 21; step += 1) {
        scene.triggerFeedbackForStep(
          {
            ...base,
            tick: step,
            relics: sharedRelics,
            lastEvents: [{ type: 'waited', tick: step }],
          },
          vm,
          null,
        );
      }
      expect(activeReadCount).toBe(0);
      expect(synergySpy).not.toHaveBeenCalled();

      // In-place .push() on the SAME sharedRelics array ref MUST detect tier 3!
      sharedRelics.push(makeInstrumentedRelic('relic_bone_flute'));
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 22,
          relics: sharedRelics,
          lastEvents: [{ type: 'waited', tick: 22 }],
        },
        vm,
        null,
      );
      expect(activeReadCount).toBeGreaterThan(0);
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 3 });

      // Subsequent unchanged step at tier 3 -> 0 redundant reads again
      activeReadCount = 0;
      synergySpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 23,
          relics: sharedRelics,
          lastEvents: [{ type: 'waited', tick: 23 }],
        },
        vm,
        null,
      );
      expect(activeReadCount).toBe(0);
      expect(synergySpy).not.toHaveBeenCalled();

      // New array reference upgrade (fresh 2-relic baseline -> new 3-relic array ref) MUST detect tier 3!
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 24,
          relics: [],
          lastEvents: [{ type: 'run_restarted', seed: 9401 }],
        },
        vm,
        null,
      );
      synergySpy.mockClear();
      const twoEchoRelics = [
        makeInstrumentedRelic('relic_echo_bell'),
        makeInstrumentedRelic('relic_night_lantern'),
      ];
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 25,
          relics: twoEchoRelics,
          lastEvents: [{ type: 'waited', tick: 25 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });

      synergySpy.mockClear();
      activeReadCount = 0;
      const threeEchoNewRef = [
        makeInstrumentedRelic('relic_echo_bell'),
        makeInstrumentedRelic('relic_night_lantern'),
        makeInstrumentedRelic('relic_bone_flute'),
      ];
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 26,
          relics: threeEchoNewRef,
          lastEvents: [{ type: 'waited', tick: 26 }],
        },
        vm,
        null,
      );
      expect(activeReadCount).toBeGreaterThan(0);
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 3 });
      expect(scene.nextRelicSynergyTagsScratch.size).toBe(0);

      // Seeded restart with 2+ relics also memoizes (0 redundant reads on immediate unchanged step)
      const seededRelics = [
        makeInstrumentedRelic('relic_echo_bell'),
        makeInstrumentedRelic('relic_night_lantern'),
      ];
      activeReadCount = 0;
      synergySpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 27,
          relics: seededRelics,
          lastEvents: [{ type: 'run_restarted', seed: 9402 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();
      expect(scene.lastSyncedRelicSynergyRelics).toBe(seededRelics);
      expect(scene.lastSyncedRelicSynergyCount).toBe(2);

      activeReadCount = 0;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 28,
          relics: seededRelics,
          lastEvents: [{ type: 'waited', tick: 28 }],
        },
        vm,
        null,
      );
      expect(activeReadCount).toBe(0);
      expect(synergySpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('[CAND_B-3a] launchHubRun({ seedOverride }) live layers ui-click confirm + playRunRelightSfx, re-seeds knownRelicSynergyThresholds, and survives bare {} audio stubs', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const relightSpy = vi.spyOn(scene.audio, 'playRunRelightSfx').mockReturnValue(true);

      // Seed stale synergy threshold state before launching a fresh hub run
      scene.knownRelicSynergyThresholds.set('echo', 3);

      scene.launchHubRun({ seedOverride: 20269991 });

      expect(scene.runState?.seed).toBe(20269991);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(relightSpy).toHaveBeenCalledTimes(1);
      expect(scene.knownRelicSynergyThresholds.size).toBe(0);

      // Bare {} audio stub safety on live launchHubRun
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.launchHubRun({ seedOverride: 20269992 });
      }).not.toThrow();
      expect(scene.runState?.seed).toBe(20269992);
    } finally {
      scene.dispose();
    }
  });

  it('[CAND_B-3b] openBaseCampFromSettlement() clears knownRelicSynergyThresholds and resets memoized relics ref so re-entering with the same array ref re-evaluates cleanly', () => {
    const scene = createBootedScene();
    try {
      const synergySpy = vi.spyOn(scene.audio, 'playRelicSynergySfx').mockReturnValue(true);
      const base = makeBaseRun(9500, { relicSynergyMode: true });
      const vm = makeExploreVm(scene);
      const sharedRelics: RelicInstance[] = [
        makeRelic('relic_echo_bell'),
        makeRelic('relic_night_lantern'),
      ];

      // Initial sync populates knownRelicSynergyThresholds and memoizes sharedRelics
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 1,
          relics: sharedRelics,
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });
      expect(scene.knownRelicSynergyThresholds.get('echo')).toBe(2);
      expect(scene.lastSyncedRelicSynergyRelics).toBe(sharedRelics);
      expect(scene.lastSyncedRelicSynergyCount).toBe(2);

      // openBaseCampFromSettlement clears thresholds AND resets memoized relics ref & count
      scene.openBaseCampFromSettlement();
      expect(scene.knownRelicSynergyThresholds.size).toBe(0);
      expect(scene.lastSyncedRelicSynergyRelics).toBeNull();
      expect(scene.lastSyncedRelicSynergyCount).toBe(-1);

      // Re-entering with the EXACT SAME sharedRelics array ref MUST re-evaluate cleanly
      synergySpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 2,
          relics: sharedRelics,
          lastEvents: [{ type: 'waited', tick: 2 }],
        },
        vm,
        null,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });
      expect(scene.knownRelicSynergyThresholds.get('echo')).toBe(2);
      expect(scene.lastSyncedRelicSynergyRelics).toBe(sharedRelics);
      expect(scene.lastSyncedRelicSynergyCount).toBe(2);

      // teardownResources also resets memoized relics ref & count
      scene.teardownResources(false);
      expect(scene.knownRelicSynergyThresholds.size).toBe(0);
      expect(scene.lastSyncedRelicSynergyRelics).toBeNull();
      expect(scene.lastSyncedRelicSynergyCount).toBe(-1);
    } finally {
      scene.dispose();
    }
  });

  it('[R25-1] readOwnOptionValue catches hostile own getters & Proxy traps and gates all 4 new synth methods before reading options', () => {
    const ctx = new MockAudioContext(12.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    let getterInvocations = 0;
    const makeHostileGetterObj = (key: string): Record<string, unknown> => {
      const obj: Record<string, unknown> = {};
      Object.defineProperty(obj, key, {
        enumerable: true,
        configurable: true,
        get(): never {
          getterInvocations += 1;
          throw new Error(`hostile getter on ${key}`);
        },
      });
      return obj;
    };
    const throwingProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor(): never {
          getterInvocations += 1;
          throw new Error('hostile Proxy getOwnPropertyDescriptor');
        },
      },
    );

    // 1. Locked (before unlock()): MUST return false, NEVER throw, and NEVER touch options getters
    expect(
      audio.playFloorDescendSfx(
        makeHostileGetterObj('floor') as unknown as Parameters<NightcodexAudio['playFloorDescendSfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playEliteTrialSfx(
        makeHostileGetterObj('kind') as unknown as Parameters<NightcodexAudio['playEliteTrialSfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playRelicSynergySfx(
        makeHostileGetterObj('tier') as unknown as Parameters<NightcodexAudio['playRelicSynergySfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playRunRelightSfx(
        throwingProxy as unknown as Parameters<NightcodexAudio['playRunRelightSfx']>[0],
      ),
    ).toBe(false);
    expect(
      getterInvocations,
      'R25-1: locked engine must gate via canScheduleSfxNow() before reading options',
    ).toBe(0);

    // 2. Unlocked & muted: still returns false with 0 getter reads
    expect(audio.unlock()).toBe(true);
    audio.setMuted(true);
    expect(
      audio.playFloorDescendSfx(
        throwingProxy as unknown as Parameters<NightcodexAudio['playFloorDescendSfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playRelicSynergySfx(
        makeHostileGetterObj('getStaticFilter') as unknown as Parameters<
          NightcodexAudio['playRelicSynergySfx']
        >[0],
      ),
    ).toBe(false);
    expect(
      getterInvocations,
      'R25-1: muted engine must gate before reading options',
    ).toBe(0);

    // 3. Unlocked & audible: hostile own getters / Proxy traps must be caught and degrade safely to defaults
    audio.setMuted(false);
    const c1 = captureVoiceCall(ctx, () =>
      audio.playFloorDescendSfx(
        makeHostileGetterObj('floor') as unknown as Parameters<NightcodexAudio['playFloorDescendSfx']>[0],
      ),
    );
    expect(c1.played).toBe(true);
    finishCallSources([c1]);

    ctx.advanceTime(0.4);
    const c2 = captureVoiceCall(ctx, () =>
      audio.playEliteTrialSfx(
        makeHostileGetterObj('kind') as unknown as Parameters<NightcodexAudio['playEliteTrialSfx']>[0],
      ),
    );
    expect(c2.played).toBe(true);
    finishCallSources([c2]);

    ctx.advanceTime(0.4);
    const c3 = captureVoiceCall(ctx, () =>
      audio.playRelicSynergySfx(
        throwingProxy as unknown as Parameters<NightcodexAudio['playRelicSynergySfx']>[0],
      ),
    );
    expect(c3.played).toBe(true);
    finishCallSources([c3]);

    ctx.advanceTime(0.4);
    const c4 = captureVoiceCall(ctx, () =>
      audio.playRunRelightSfx(
        makeHostileGetterObj('gainScale') as unknown as Parameters<NightcodexAudio['playRunRelightSfx']>[0],
      ),
    );
    expect(c4.played).toBe(true);
    finishCallSources([c4]);

    // 4. Disposed: returns false with 0 getter reads
    const readsBeforeDispose = getterInvocations;
    audio.dispose();
    expect(
      audio.playFloorDescendSfx(
        makeHostileGetterObj('floor') as unknown as Parameters<NightcodexAudio['playFloorDescendSfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playEliteTrialSfx(
        throwingProxy as unknown as Parameters<NightcodexAudio['playEliteTrialSfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playRelicSynergySfx(
        makeHostileGetterObj('tier') as unknown as Parameters<NightcodexAudio['playRelicSynergySfx']>[0],
      ),
    ).toBe(false);
    expect(
      audio.playRunRelightSfx(
        makeHostileGetterObj('gainScale') as unknown as Parameters<NightcodexAudio['playRunRelightSfx']>[0],
      ),
    ).toBe(false);
    expect(getterInvocations).toBe(readsBeforeDispose);
  });

  it('[R25-2] delays playRelicSynergySfx by Math.min(0.85, Math.max(maxDefeatDelayMs, bindSuccessDelayMs)/1000) on delayed boss_defeated & pact-bind relic drops', () => {
    const scene = createBootedScene();
    try {
      const synergySpy = vi.spyOn(scene.audio, 'playRelicSynergySfx').mockReturnValue(true);
      const base = makeBaseRun(9600, {
        relicSynergyMode: true,
        battleRewardMode: false,
        relics: [makeRelic('relic_echo_bell')],
      });
      const vm = makeExploreVm(scene);
      const previewBattleSnap = createPreviewViewModelSource('battle').getSnapshot();
      const baseBattleView = previewBattleSnap.battle!;
      const allyUid = baseBattleView.allies[0]!.instanceId;
      const foeUid = baseBattleView.foes[0]!.instanceId;
      const foeSpeciesId = baseBattleView.foes[0]!.speciesId;

      // Seed 1 echo relic first
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 1,
          relics: [makeRelic('relic_echo_bell')],
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();

      // Part A: Boss lethal step grants 2nd echo relic while battleOutroView recentEvents + unit_fainted computes maxDefeatDelayMs > 0
      const bossOutroBattle: BattleView = {
        ...baseBattleView,
        recentEvents: [
          {
            id: 'r25_hit_0',
            kind: 'hit',
            sourceId: foeUid,
            targetId: allyUid,
            value: 6,
            effectiveness: 'neutral',
            label: '6',
          },
          {
            id: 'r25_hit_1',
            kind: 'hit',
            sourceId: allyUid,
            targetId: foeUid,
            value: 45,
            effectiveness: 'advantage',
            label: '45',
          },
        ],
      };
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      scene.battleOutroView = bossOutroBattle;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 2,
          phase: 'explore',
          battle: null,
          relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeUid,
              targetUid: allyUid,
              skillId: 'corrode_spores',
              damage: 6,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: allyUid,
              targetUid: foeUid,
              skillId: 'echo_chime_strike',
              damage: 45,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'unit_fainted',
              uid: foeUid,
              side: 'enemy',
              speciesId: foeSpeciesId,
            },
            {
              type: 'boss_defeated',
              floor: 3,
              archetypeId: 'f3_abyss',
              outcome: 'slain',
              relicId: 'relic_night_lantern',
            },
          ] as unknown as readonly SimEvent[],
        },
        vm,
        bossOutroBattle,
      );

      expect(synergySpy).toHaveBeenCalledTimes(1);
      const callArgs = synergySpy.mock.calls[0]!;
      expect(callArgs[0]).toEqual({ tier: 2 });
      const unlockChimeCall = cueSpy.mock.calls.find((c) => c[0] === 'unlock-chime');
      const expectedDelaySec = (unlockChimeCall?.[1] as { readonly delaySec?: number } | undefined)?.delaySec;
      expect(
        typeof expectedDelaySec === 'number' && expectedDelaySec > 0,
        `R25-2 fixture sanity: boss_defeated unlock-chime must have delaySec > 0, got ${String(expectedDelaySec)}`,
      ).toBe(true);
      expect(
        typeof callArgs[1] === 'number' && callArgs[1] > 0 && callArgs[1] <= 0.85,
        `R25-2: delayed boss_defeated relic synergy must pass delaySec in (0, 0.85], got ${String(callArgs[1])}`,
      ).toBe(true);
      expect(callArgs[1]).toBeCloseTo(expectedDelaySec!, 6);

      // Part B: Bind-success battle outro (bind_attempt -> bind_success => bindSuccessDelayMs === 440ms) granting 3rd echo relic (tier 3)
      const bindOutroBattle: BattleView = {
        ...baseBattleView,
        recentEvents: [
          {
            id: 'r25_bind_try_0',
            kind: 'bind_attempt',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '掷契',
          },
          {
            id: 'r25_bind_ok_1',
            kind: 'bind_success',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '结契',
          },
        ],
      };
      scene.battleOutroView = bindOutroBattle;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 3,
          phase: 'explore',
          battle: null,
          relics: [
            makeRelic('relic_echo_bell'),
            makeRelic('relic_night_lantern'),
            makeRelic('relic_hush_pin'),
          ],
          lastEvents: [
            {
              type: 'pact_resolved',
              succeeded: true,
              speciesId: foeSpeciesId,
            },
          ] as unknown as readonly SimEvent[],
        },
        vm,
        bindOutroBattle,
      );

      expect(synergySpy).toHaveBeenCalledTimes(2);
      const bindCallArgs = synergySpy.mock.calls[1]!;
      expect(bindCallArgs[0]).toEqual({ tier: 3 });
      expect(
        typeof bindCallArgs[1] === 'number' && bindCallArgs[1] > 0 && bindCallArgs[1] <= 0.85,
        `R25-2: delayed bind_success relic synergy must pass delaySec in (0, 0.85], got ${String(bindCallArgs[1])}`,
      ).toBe(true);
      expect(bindCallArgs[1]).toBeCloseTo(0.44, 6);
    } finally {
      scene.dispose();
    }
  });

  it('[R25-3] fires playEliteTrialSfx({ kind: "accept" }) on instant-resolved elite trial entry (battle === null) and rejects whitespace-only eliteTrialId', () => {
    const scene = createBootedScene();
    try {
      const eliteSpy = vi.spyOn(scene.audio, 'playEliteTrialSfx').mockReturnValue(true);
      const base = makeBaseRun(9700, { eliteTrialMode: true });
      const vm = makeExploreVm(scene);

      // 1. Whitespace-only battle.eliteTrialId must NOT trigger accept SFX
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          battle: {
            encounterId: 'enc_ws',
            eliteTrialId: '   ',
            enemies: [],
          } as unknown as RunState['battle'],
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_ws',
              speciesId: 'echo_eave',
              tier: 'elite',
              initiatedBy: 'player',
            },
          ] as readonly SimEvent[],
        },
        vm,
        null,
      );
      expect(
        eliteSpy,
        'R25-3: whitespace-only eliteTrialId must not trigger playEliteTrialSfx({ kind: "accept" })',
      ).not.toHaveBeenCalled();

      // 2. Instant-win elite trial entry (battle === null + elite_trial_resolved choice: 'accept') MUST fire accept
      eliteSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'et_instant_win',
              speciesId: 'echo_eave',
              tier: 'elite',
              initiatedBy: 'player',
            },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_instant_win',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'accept',
            },
          ] as readonly SimEvent[],
        },
        vm,
        null,
      );
      expect(eliteSpy).toHaveBeenCalledTimes(1);
      expect(eliteSpy).toHaveBeenCalledWith({ kind: 'accept' });

      // 3. Instant-wipe elite trial entry (battle === null + encounterId matches dungeon.eliteTrials) MUST fire accept
      eliteSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'gameover',
          battle: null,
          dungeon: {
            ...base.dungeon,
            eliteTrials: [
              {
                id: 'et_instant_wipe',
                pos: { x: 2, y: 2 },
                kind: 'echo_duel',
                rewardKind: 'rare_relic',
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'et_instant_wipe',
              speciesId: 'echo_eave',
              tier: 'elite',
              initiatedBy: 'player',
            },
          ] as readonly SimEvent[],
        },
        vm,
        null,
      );
      expect(eliteSpy).toHaveBeenCalledTimes(1);
      expect(eliteSpy).toHaveBeenCalledWith({ kind: 'accept' });
    } finally {
      scene.dispose();
    }
  });

  it('[R25-4] computes relic synergy upgrades directly from cached RELIC_DEF_BY_ID without rebuilding a 120-relic Map on new array refs', () => {
    const scene = createBootedScene();
    try {
      const synergySpy = vi.spyOn(scene.audio, 'playRelicSynergySfx').mockReturnValue(true);
      const base = makeBaseRun(9800, { relicSynergyMode: true });
      const vm = makeExploreVm(scene);

      // Spy on global Map.prototype.set: on a new relics array ref (simulating boss victory / relic pickup),
      // ExploreScene must NOT rebuild a 120-entry CONTENT_PACK.relics Map (only <= 8 synergy threshold updates!).
      let mapSetCount = 0;
      const origMapSet = Map.prototype.set;
      Map.prototype.set = function patchedMapSet(this: Map<unknown, unknown>, k: unknown, v: unknown) {
        mapSetCount += 1;
        return origMapSet.call(this, k, v);
      };
      try {
        // Deduplicates duplicate relic IDs, ignores active: false, and detects 2-piece -> 3-piece cleanly
        scene.triggerFeedbackForStep(
          {
            ...base,
            tick: 1,
            relics: [
              makeRelic('relic_echo_bell'),
              makeRelic('relic_echo_bell'), // duplicate id -> still 1 piece
              { ...makeRelic('relic_night_lantern'), active: false }, // inactive -> ignored
            ],
            lastEvents: [{ type: 'waited', tick: 1 }],
          },
          vm,
          null,
        );
        expect(synergySpy).not.toHaveBeenCalled();

        scene.triggerFeedbackForStep(
          {
            ...base,
            tick: 2,
            relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
            lastEvents: [{ type: 'waited', tick: 2 }],
          },
          vm,
          null,
        );
        expect(synergySpy).toHaveBeenCalledTimes(1);
        expect(synergySpy).toHaveBeenCalledWith({ tier: 2 });

        // Fresh array reference with identical relics (e.g. boss victory filter copy)
        synergySpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            tick: 3,
            relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
            lastEvents: [{ type: 'waited', tick: 3 }],
          },
          vm,
          null,
        );
        expect(synergySpy).not.toHaveBeenCalled();
      } finally {
        Map.prototype.set = origMapSet;
      }

      expect(
        mapSetCount,
        `R25-4: 3 relic-array misses must NOT rebuild 120-relic Maps (expected < 30 Map.set calls, got ${mapSetCount})`,
      ).toBeLessThan(30);
    } finally {
      scene.dispose();
    }
  });

  it('[R26-1] registers delayed playRelicSynergySfx with scheduleDelayedBossAudio so toggling reducedMotion mid-delay reschedules cleanly instead of permanently dropping the chime', () => {
    const scene = createBootedScene();
    try {
      const ctx = new MockAudioContext(5.0);
      const realAudio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(realAudio.unlock()).toBe(true);
      scene.audio.dispose();
      scene.audio = realAudio;
      scene.storedMotionChoice = 'full';
      scene.osReducedMotion = false;
      scene.syncMotionStimulusMode();

      const synergySpy = vi.spyOn(realAudio, 'playRelicSynergySfx');
      const base = makeBaseRun(9900, {
        relicSynergyMode: true,
        battleRewardMode: false,
        relics: [makeRelic('relic_echo_bell')],
      });
      const vm = makeExploreVm(scene);
      const baseBattleView = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const allyUid = baseBattleView.allies[0]!.instanceId;
      const foeUid = baseBattleView.foes[0]!.instanceId;
      const foeSpeciesId = baseBattleView.foes[0]!.speciesId;

      // Seed 1 echo relic first
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 1,
          relics: [makeRelic('relic_echo_bell')],
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );
      expect(synergySpy).not.toHaveBeenCalled();

      // Trigger delayed bind_success (440ms) + 2nd echo relic (tier 2)
      const bindOutroBattle: BattleView = {
        ...baseBattleView,
        recentEvents: [
          {
            id: 'r26_bind_try_0',
            kind: 'bind_attempt',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '掷契',
          },
          {
            id: 'r26_bind_ok_1',
            kind: 'bind_success',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '结契',
          },
        ],
      };
      scene.battleOutroView = bindOutroBattle;
      const oscBeforeInitial = ctx.createdOscillators.length;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 2,
          phase: 'explore',
          battle: null,
          relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
          lastEvents: [
            {
              type: 'pact_resolved',
              succeeded: true,
              speciesId: foeSpeciesId,
            },
          ] as unknown as readonly SimEvent[],
        },
        vm,
        bindOutroBattle,
      );

      expect(synergySpy).toHaveBeenCalledTimes(1);
      expect(synergySpy.mock.calls[0]).toEqual([{ tier: 2 }, 0.44]);
      const initialSynergyOscs = ctx.createdOscillators
        .slice(oscBeforeInitial)
        .filter((o) => o.startedAt !== null && o.startedAt >= 5.42);
      expect(
        initialSynergyOscs.length,
        'R26-1 setup: initial delayed playRelicSynergySfx must schedule future oscillators around t + 0.44s',
      ).toBeGreaterThan(0);

      // Mid-delay (t = 5.0s, remaining 0.44s > 20ms): user enables reducedMotion!
      // setReducedStimulus(true) cancels the future 0.44s voice; ExploreScene MUST reschedule it at <= 0.16s!
      const oscBeforeToggle = ctx.createdOscillators.length;
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(
        initialSynergyOscs.every((o) => o.disconnectCount > 0),
        'R26-1: enabling reducedMotion cancels & disconnects the original 0.44s future voice',
      ).toBe(true);
      expect(
        synergySpy,
        'R26-1: delayed playRelicSynergySfx MUST be rescheduled on reducedMotion toggle instead of permanently lost',
      ).toHaveBeenCalledTimes(2);
      const rescheduledCall = synergySpy.mock.calls[1]!;
      expect(rescheduledCall[0]).toEqual({ tier: 2 });
      expect(typeof rescheduledCall[1]).toBe('number');
      expect(rescheduledCall[1]!).toBeGreaterThan(0);
      expect(rescheduledCall[1]!).toBeLessThanOrEqual(0.16);
      expect(synergySpy.mock.results[1]?.value).toBe(true);

      const rescheduledOscs = ctx.createdOscillators
        .slice(oscBeforeToggle)
        .filter((o) => o.startedAt !== null && o.startedAt <= 5.0 + 0.16 + 0.08 && o.disconnectCount === 0);
      expect(
        rescheduledOscs.length,
        'R26-1: rescheduled calm playRelicSynergySfx must create live oscillators starting <= 0.16s after toggle',
      ).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R27-5] clears pendingDelayedBossAudio on handleVisibilityChange(hidden) so returning and toggling calm mode never ghosts a background-cancelled delayed playRelicSynergySfx', () => {
    const scene = createBootedScene();
    try {
      const ctx = new MockAudioContext(5.0);
      const realAudio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(realAudio.unlock()).toBe(true);
      scene.audio.dispose();
      scene.audio = realAudio;
      scene.storedMotionChoice = 'full';
      scene.osReducedMotion = false;
      scene.syncMotionStimulusMode();

      const synergySpy = vi.spyOn(realAudio, 'playRelicSynergySfx');
      const base = makeBaseRun(9910, {
        relicSynergyMode: true,
        battleRewardMode: false,
        relics: [makeRelic('relic_echo_bell')],
      });
      const vm = makeExploreVm(scene);
      const baseBattleView = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const allyUid = baseBattleView.allies[0]!.instanceId;
      const foeUid = baseBattleView.foes[0]!.instanceId;
      const foeSpeciesId = baseBattleView.foes[0]!.speciesId;

      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 1,
          relics: [makeRelic('relic_echo_bell')],
          lastEvents: [{ type: 'waited', tick: 1 }],
        },
        vm,
        null,
      );

      const bindOutroBattle: BattleView = {
        ...baseBattleView,
        recentEvents: [
          {
            id: 'r27_bind_try_0',
            kind: 'bind_attempt',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '掷契',
          },
          {
            id: 'r27_bind_ok_1',
            kind: 'bind_success',
            sourceId: allyUid,
            targetId: foeUid,
            value: null,
            effectiveness: null,
            label: '结契',
          },
        ],
      };
      scene.battleOutroView = bindOutroBattle;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 2,
          phase: 'explore',
          battle: null,
          relics: [makeRelic('relic_echo_bell'), makeRelic('relic_night_lantern')],
          lastEvents: [
            {
              type: 'pact_resolved',
              succeeded: true,
              speciesId: foeSpeciesId,
            },
          ] as unknown as readonly SimEvent[],
        },
        vm,
        bindOutroBattle,
      );
      expect(synergySpy).toHaveBeenCalledTimes(1);

      // Hide tab -> setBackgroundSuspended(true) cancels all pending SFX, MUST also drop pendingDelayedBossAudio
      const doc = globalThis.document as unknown as { hidden: boolean; visibilityState: string };
      doc.hidden = true;
      doc.visibilityState = 'hidden';
      scene.handleVisibilityChange();

      // Return to foreground and toggle reducedMotion -> must NOT ghost-replay the cancelled 0.44s chime!
      doc.hidden = false;
      doc.visibilityState = 'visible';
      scene.handleVisibilityChange();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(
        synergySpy,
        'R27-5: background-cancelled delayed playRelicSynergySfx must NOT replay on foreground calm toggle',
      ).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('[R28-1] clears audio reschedule fields on pendingBossCeremonies during handleVisibilityChange(hidden) so foreground calm toggle never ghost-replays cancelled boss_defeated fanfare/unlock-chime while keeping visual ceremony intact', () => {
    const scene = createBootedScene();
    try {
      const ctx = new MockAudioContext(5.0);
      const realAudio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(realAudio.unlock()).toBe(true);
      scene.audio.dispose();
      scene.audio = realAudio;
      scene.storedMotionChoice = 'full';
      scene.osReducedMotion = false;
      scene.syncMotionStimulusMode();

      const victorySpy = vi.spyOn(realAudio, 'playVictoryFanfare');
      const cueSpy = vi.spyOn(realAudio, 'playCue');
      const base = makeBaseRun(9911, {
        floor: 5,
        maxFloors: 5,
        relicSynergyMode: false,
        battleRewardMode: false,
      });
      const vm = makeExploreVm(scene);
      const baseBattleView = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const allyUid = baseBattleView.allies[0]!.instanceId;
      const foeUid = baseBattleView.foes[0]!.instanceId;
      const foeSpeciesId = baseBattleView.foes[0]!.speciesId;

      const bossOutroBattle: BattleView = {
        ...baseBattleView,
        recentEvents: [
          {
            id: 'r28_hit_0',
            kind: 'hit',
            sourceId: foeUid,
            targetId: allyUid,
            value: 6,
            effectiveness: 'neutral',
            label: '6',
          },
          {
            id: 'r28_hit_1',
            kind: 'hit',
            sourceId: allyUid,
            targetId: foeUid,
            value: 50,
            effectiveness: 'advantage',
            label: '50',
          },
        ],
      };
      scene.battleOutroView = bossOutroBattle;
      scene.triggerFeedbackForStep(
        {
          ...base,
          tick: 2,
          phase: 'victory',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeUid,
              targetUid: allyUid,
              skillId: 'corrode_spores',
              damage: 6,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: allyUid,
              targetUid: foeUid,
              skillId: 'echo_chime_strike',
              damage: 50,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'unit_fainted',
              uid: foeUid,
              side: 'enemy',
              speciesId: foeSpeciesId,
            },
            {
              type: 'boss_defeated',
              floor: 5,
              archetypeId: 'f5_brazier',
              outcome: 'slain',
            },
          ] as unknown as readonly SimEvent[],
        },
        vm,
        bossOutroBattle,
      );

      expect(victorySpy).toHaveBeenCalledTimes(1);
      const unlockCallsBeforeHide = cueSpy.mock.calls.filter((c) => c[0] === 'unlock-chime').length;
      expect(unlockCallsBeforeHide).toBe(1);
      const pendingCeremonies = (
        scene as unknown as {
          pendingBossCeremonies: Array<{
            run: () => void;
            isVictoryCeremony?: boolean;
            audioCue?: unknown;
            rescheduleAudio?: unknown;
          }>;
        }
      ).pendingBossCeremonies;
      expect(pendingCeremonies.length).toBeGreaterThan(0);

      // Hide tab -> setBackgroundSuspended(true) cancels WebAudio nodes; pendingBossCeremonies audio reschedule must be stripped
      const doc = globalThis.document as unknown as { hidden: boolean; visibilityState: string };
      doc.hidden = true;
      doc.visibilityState = 'hidden';
      scene.handleVisibilityChange();

      // Visual victory ceremony entry must remain intact (not dropped)
      expect(pendingCeremonies.some((e) => e.isVictoryCeremony === true)).toBe(true);

      // Return to foreground and toggle calm mode -> must NOT ghost-replay cancelled boss_defeated fanfare or unlock-chime
      doc.hidden = false;
      doc.visibilityState = 'visible';
      scene.handleVisibilityChange();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(
        victorySpy,
        'R28-1: background-cancelled 5F boss_defeated playVictoryFanfare must NOT replay on foreground calm toggle',
      ).toHaveBeenCalledTimes(1);
      const unlockCallsAfterCalm = cueSpy.mock.calls.filter((c) => c[0] === 'unlock-chime').length;
      expect(
        unlockCallsAfterCalm,
        'R28-1: background-cancelled boss_defeated unlock-chime must NOT replay on foreground calm toggle',
      ).toBe(unlockCallsBeforeHide);
    } finally {
      scene.dispose();
    }
  });
});
