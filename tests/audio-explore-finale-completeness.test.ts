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

import type { ProceduralVoiceResources } from '../src/audio/elementSfx';
import {
  buildEncounterDispersedVoice,
  type EncounterDispersedVoiceOptions,
  type EventVoiceResult,
  type StaticFilterGetter,
} from '../src/audio/eventVoices';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createDefaultMetaProgress,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  saveMetaProgress,
  saveRunState,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (strict TS, zero `any`, leak-tracked)
// =============================================================================

interface ScheduledParamEvent {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: ScheduledParamEvent[] = [];
  private _value: number;

  constructor(name: string, defaultValue: number) {
    this.name = name;
    this._value = defaultValue;
  }

  public get value(): number {
    return this._value;
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Non-finite AudioParam.value (${next}) on ${this.name}`);
    }
    this._value = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'set', value, time: startTime });
    this._value = value;
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(`Invalid linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`);
    }
    this.events.push({ kind: 'linear', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.events.push({ kind: 'exp', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i]!.time >= cancelTime) {
        this.events.splice(i, 1);
      }
    }
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    const held = this.evaluateAt(cancelTime);
    this.cancelScheduledValues(cancelTime);
    this.events.push({ kind: 'set', value: held, time: cancelTime });
    this._value = held;
    return this;
  }

  public getAllScheduledValues(): readonly number[] {
    if (this.events.length === 0) {
      return [this._value];
    }
    return this.events.map((e) => e.value);
  }

  public evaluateAt(timeSec: number): number {
    const sorted = [...this.events].sort((a, b) => a.time - b.time);
    let prevVal = this._value;
    let prevTime = 0;
    for (const ev of sorted) {
      if (ev.time <= timeSec) {
        prevVal = ev.value;
        prevTime = ev.time;
        continue;
      }
      if (ev.kind === 'linear' && ev.time > prevTime) {
        const frac = (timeSec - prevTime) / (ev.time - prevTime);
        return prevVal + (ev.value - prevVal) * frac;
      }
      if (ev.kind === 'exp' && ev.time > prevTime && prevVal > 0 && ev.value > 0) {
        const frac = (timeSec - prevTime) / (ev.time - prevTime);
        return prevVal * Math.pow(ev.value / prevVal, frac);
      }
      return prevVal;
    }
    return prevVal;
  }
}

interface FaultInjectionConfig {
  readonly failOnFilterIndex?: number;
  readonly failOnGainIndex?: number;
  readonly failOnOscIndex?: number;
  readonly failOnBufferSourceIndex?: number;
  readonly failOnConnectIndex?: number;
  readonly failOnStartIndex?: number;
  readonly failOnStopIndex?: number;
}

class MockAudioNode {
  public readonly kind: string;
  public readonly connections: MockAudioNode[] = [];
  public disconnectCount = 0;
  private readonly ctxRef: MockAudioContext | null;

  constructor(kind: string, ctxRef: MockAudioContext | null = null) {
    this.kind = kind;
    this.ctxRef = ctxRef;
  }

  public connect(destination: MockAudioNode): MockAudioNode {
    if (this.ctxRef !== null) {
      this.ctxRef.connectCount += 1;
      if (this.ctxRef.faults.failOnConnectIndex === this.ctxRef.connectCount) {
        throw new Error(`Injected connect failure #${this.ctxRef.connectCount}`);
      }
    }
    this.connections.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.connections.length = 0;
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam('gain', 1);
  constructor(ctxRef: MockAudioContext | null = null) {
    super('gain', ctxRef);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam('frequency', 350);
  public readonly Q = new MockAudioParam('Q', 1);
  public readonly gain = new MockAudioParam('gain', 0);
  constructor(ctxRef: MockAudioContext | null = null) {
    super('biquadFilter', ctxRef);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold = new MockAudioParam('threshold', -24);
  public readonly knee = new MockAudioParam('knee', 30);
  public readonly ratio = new MockAudioParam('ratio', 12);
  public readonly attack = new MockAudioParam('attack', 0.003);
  public readonly release = new MockAudioParam('release', 0.25);
  constructor(ctxRef: MockAudioContext | null = null) {
    super('compressor', ctxRef);
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels = 1;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  public readonly label: string;
  private readonly channel: Float32Array;

  constructor(durationSec: number, sampleRate = 48000, label = 'noise', explicitLength?: number) {
    this.duration = durationSec;
    this.sampleRate = sampleRate;
    this.length =
      explicitLength !== undefined
        ? explicitLength
        : Math.max(0, Math.round(durationSec * sampleRate));
    this.label = label;
    this.channel = new Float32Array(this.length);
  }

  public getChannelData(): Float32Array {
    return this.channel;
  }
}

class MockScheduledSourceNode extends MockAudioNode {
  public onended: (() => void) | null = null;
  public started = false;
  public stopped = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | null = null;
  public stopTime: number | null = null;
  private readonly sourceCtx: MockAudioContext;

  constructor(kind: string, sourceCtx: MockAudioContext) {
    super(kind, sourceCtx);
    this.sourceCtx = sourceCtx;
  }

  public start(when = 0, offset?: number, duration?: number): void {
    this.sourceCtx.startCount += 1;
    if (this.sourceCtx.faults.failOnStartIndex === this.sourceCtx.startCount) {
      throw new Error(`Injected start failure #${this.sourceCtx.startCount}`);
    }
    this.started = true;
    this.startTime = when;
    if (offset !== undefined) this.startOffset = offset;
    if (duration !== undefined) this.startDuration = duration;
  }

  public stop(when?: number): void {
    this.sourceCtx.stopCount += 1;
    if (this.sourceCtx.faults.failOnStopIndex === this.sourceCtx.stopCount) {
      throw new Error(`Injected stop failure #${this.sourceCtx.stopCount}`);
    }
    this.stopped = true;
    this.stopTime = when ?? this.sourceCtx.currentTime;
  }

  public triggerEnded(): void {
    const cb = this.onended;
    this.onended = null;
    cb?.();
  }
}

class MockOscillatorNode extends MockScheduledSourceNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam('frequency', 440);
  constructor(ctx: MockAudioContext) {
    super('oscillator', ctx);
  }
}

class MockBufferSourceNode extends MockScheduledSourceNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  constructor(ctx: MockAudioContext) {
    super('bufferSource', ctx);
  }
}

class MockAudioContext {
  public readonly sampleRate: number;
  public currentTime: number;
  public state: AudioContextState = 'running';
  public readonly destination = new MockAudioNode('destination');
  public readonly faults: FaultInjectionConfig;
  public readonly createdGains: MockGainNode[] = [];
  public readonly createdFilters: MockBiquadFilterNode[] = [];
  public readonly createdOscillators: MockOscillatorNode[] = [];
  public readonly createdBufferSources: MockBufferSourceNode[] = [];
  public connectCount = 0;
  public startCount = 0;
  public stopCount = 0;

  constructor(sampleRate = 48000, currentTime = 1.0, faults: FaultInjectionConfig = {}) {
    this.sampleRate = sampleRate;
    this.currentTime = currentTime;
    this.faults = faults;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): GainNode {
    const idx = this.createdGains.length + 1;
    if (this.faults.failOnGainIndex === idx) {
      throw new Error(`Injected createGain failure #${idx}`);
    }
    const g = new MockGainNode(this);
    this.createdGains.push(g);
    return g as unknown as GainNode;
  }

  public createBiquadFilter(): BiquadFilterNode {
    const idx = this.createdFilters.length + 1;
    if (this.faults.failOnFilterIndex === idx) {
      throw new Error(`Injected createBiquadFilter failure #${idx}`);
    }
    const f = new MockBiquadFilterNode(this);
    this.createdFilters.push(f);
    return f as unknown as BiquadFilterNode;
  }

  public createDynamicsCompressor(): DynamicsCompressorNode {
    return new MockDynamicsCompressorNode(this) as unknown as DynamicsCompressorNode;
  }

  public createOscillator(): OscillatorNode {
    const idx = this.createdOscillators.length + 1;
    if (this.faults.failOnOscIndex === idx) {
      throw new Error(`Injected createOscillator failure #${idx}`);
    }
    const o = new MockOscillatorNode(this);
    this.createdOscillators.push(o);
    return o as unknown as OscillatorNode;
  }

  public createBufferSource(): AudioBufferSourceNode {
    const idx = this.createdBufferSources.length + 1;
    if (this.faults.failOnBufferSourceIndex === idx) {
      throw new Error(`Injected createBufferSource failure #${idx}`);
    }
    const b = new MockBufferSourceNode(this);
    this.createdBufferSources.push(b);
    return b as unknown as AudioBufferSourceNode;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    void channels;
    return new MockAudioBuffer(length / sampleRate, sampleRate, 'ctx-buf', length) as unknown as AudioBuffer;
  }

  public resume(): Promise<void> {
    this.state = 'running';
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

interface VoiceHarness {
  readonly ctx: MockAudioContext;
  readonly dest: MockGainNode;
  readonly whiteNoiseBuffer: MockAudioBuffer | null;
  readonly pinkNoiseBuffer: MockAudioBuffer | null;
  readonly resources: ProceduralVoiceResources;
}

function createVoiceHarness(options?: {
  readonly sampleRate?: number;
  readonly startTimeSec?: number;
  readonly whiteNoiseBuffer?: MockAudioBuffer | null;
  readonly pinkNoiseBuffer?: MockAudioBuffer | null;
  readonly faults?: FaultInjectionConfig;
  readonly getStaticFilter?: StaticFilterGetter;
  readonly acquireDynamicFilter?: () => BiquadFilterNode;
}): VoiceHarness {
  const sr = options?.sampleRate ?? 48000;
  const ctx = new MockAudioContext(sr, 0, options?.faults);
  const dest = new MockGainNode();
  const whiteNoiseBuffer =
    options && 'whiteNoiseBuffer' in options
      ? (options.whiteNoiseBuffer ?? null)
      : new MockAudioBuffer(1.5, 48000, 'white');
  const pinkNoiseBuffer =
    options && 'pinkNoiseBuffer' in options
      ? (options.pinkNoiseBuffer ?? null)
      : new MockAudioBuffer(1.5, 48000, 'pink');

  const resources: ProceduralVoiceResources = {
    ctx: ctx.asAudioContext(),
    dest: dest as unknown as GainNode,
    startTimeSec: options?.startTimeSec ?? 0,
    whiteNoiseBuffer: whiteNoiseBuffer as unknown as AudioBuffer | null,
    pinkNoiseBuffer: pinkNoiseBuffer as unknown as AudioBuffer | null,
    rng: () => 0.25,
    sources: [],
    nodes: [],
    ...(options?.getStaticFilter !== undefined ? { getStaticFilter: options.getStaticFilter } : {}),
    ...(options?.acquireDynamicFilter !== undefined
      ? { acquireDynamicFilter: options.acquireDynamicFilter }
      : {}),
  };

  return { ctx, dest, whiteNoiseBuffer, pinkNoiseBuffer, resources };
}

function computeInstantaneousPeakGain(h: VoiceHarness, startSec: number, endSec: number): number {
  const safeStart = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0;
  const safeEnd = Math.max(safeStart + 0.01, endSec);
  const steps = 200;
  let maxSum = 0;
  for (let i = 0; i <= steps; i += 1) {
    const t = safeStart + ((safeEnd - safeStart) * i) / steps;
    let sum = 0;
    for (const g of h.ctx.createdGains) {
      sum += Math.max(0, g.gain.evaluateAt(t));
    }
    if (sum > maxSum) {
      maxSum = sum;
    }
  }
  return maxSum;
}

function assertVoiceSpecCompliance(
  h: VoiceHarness,
  res: EventVoiceResult,
  maxPeakGain: number,
): void {
  expect(Number.isFinite(res.endTimeSec)).toBe(true);
  expect(res.endTimeSec).toBeGreaterThan(Math.max(0, Number.isFinite(h.resources.startTimeSec) ? h.resources.startTimeSec : 0));
  expect(h.ctx.createdOscillators.length).toBeGreaterThan(0);

  for (const osc of h.ctx.createdOscillators) {
    expect(['sine', 'triangle']).toContain(osc.type);
    expect(osc.started).toBe(true);
    expect(osc.stopped).toBe(true);
    expect(h.resources.sources).toContain(osc as unknown as AudioScheduledSourceNode);
    for (const v of osc.frequency.getAllScheduledValues()) {
      expect(Number.isFinite(v) && v > 0).toBe(true);
    }
  }
  for (const bs of h.ctx.createdBufferSources) {
    expect(bs.started).toBe(true);
    expect(h.resources.sources).toContain(bs as unknown as AudioScheduledSourceNode);
  }
  for (const f of h.ctx.createdFilters) {
    expect(h.resources.nodes).toContain(f as unknown as AudioNode);
    expect(Number.isFinite(f.Q.value) && f.Q.value > 0).toBe(true);
    for (const v of f.frequency.getAllScheduledValues()) {
      expect(Number.isFinite(v) && v > 0).toBe(true);
    }
  }
  for (const g of h.ctx.createdGains) {
    expect(h.resources.nodes).toContain(g as unknown as AudioNode);
    for (const ev of g.gain.events) {
      expect(Number.isFinite(ev.value) && ev.value > 0).toBe(true);
    }
  }

  const peak = computeInstantaneousPeakGain(h, h.resources.startTimeSec, res.endTimeSec);
  expect(peak).toBeLessThan(maxPeakGain);
}

function assertZeroLeaks(h: VoiceHarness): void {
  for (const osc of h.ctx.createdOscillators) {
    expect(osc.connections).toHaveLength(0);
    expect(osc.disconnectCount).toBeGreaterThan(0);
    if (osc.started) {
      expect(osc.stopped).toBe(true);
    }
  }
  for (const bs of h.ctx.createdBufferSources) {
    expect(bs.connections).toHaveLength(0);
    expect(bs.disconnectCount).toBeGreaterThan(0);
    if (bs.started) {
      expect(bs.stopped).toBe(true);
    }
  }
  for (const f of h.ctx.createdFilters) {
    expect(f.connections).toHaveLength(0);
    expect(f.disconnectCount).toBeGreaterThan(0);
  }
  for (const g of h.ctx.createdGains) {
    expect(g.connections).toHaveLength(0);
    expect(g.disconnectCount).toBeGreaterThan(0);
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

  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();

  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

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

interface HeadlessEnv {
  readonly host: FakeDomElement;
  readonly storage: Map<string, string>;
  readonly throwOnGetKeys: Set<string>;
  readonly throwOnSetKeys: Set<string>;
  readonly throwOnRemoveKeys: Set<string>;
  restore(): void;
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;
let activeEnv: HeadlessEnv | null = null;

function installHeadlessEnv(search = ''): HeadlessEnv {
  if (savedGlobals.size === 0) {
    for (const key of installedKeys) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const host = new FakeDomElement('div');
  const storageMap = new Map<string, string>();
  const throwOnGetKeys = new Set<string>();
  const throwOnSetKeys = new Set<string>();
  const throwOnRemoveKeys = new Set<string>();

  const storage = {
    getItem: (k: string) => {
      if (throwOnGetKeys.has(k)) {
        throw new Error(`Injected getItem failure for ${k}`);
      }
      return storageMap.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (throwOnSetKeys.has(k)) {
        throw new Error(`Injected setItem failure for ${k}`);
      }
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      if (throwOnRemoveKeys.has(k)) {
        throw new Error(`Injected removeItem failure for ${k}`);
      }
      storageMap.delete(k);
    },
  };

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

  const win = {
    location: { search },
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

  const env: HeadlessEnv = {
    host,
    storage: storageMap,
    throwOnGetKeys,
    throwOnSetKeys,
    throwOnRemoveKeys,
    restore() {
      for (const key of installedKeys) {
        const prev = savedGlobals.get(key);
        if (prev !== undefined) {
          Object.defineProperty(globalThis, key, prev);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneTestAccess {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  currentVm: UiViewModel;
  runState: RunState | null;
  persistRun: boolean;
  persistMeta: boolean;
  metaProtected: boolean;
  runProtected: boolean;
  openBaseCampOnCreate: boolean;
  saveWriteFailed: boolean;
  storedMotionChoice: 'full' | 'reduced';
  pendingDelayedBossAudio: Array<{
    remainingSec: number;
    rescheduleAudio: (nextDelaySec: number) => void;
  }>;
  syncMotionStimulusMode(): void;
  flushSaveManually(): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

function createBootedScene(search = ''): {
  readonly env: HeadlessEnv;
  readonly scene: ExploreSceneTestAccess;
} {
  const env = installHeadlessEnv(search);
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as ExploreSceneTestAccess;
  scene.create();
  return { env, scene };
}

interface SynthInternals {
  readonly staticSfxFilters?: Map<string, BiquadFilterNode>;
  readonly idleDynamicSfxFilters?: BiquadFilterNode[];
  readonly activeVoices?: Set<unknown>;
  readonly ambienceGain?: MockGainNode | null;
}

function viewSynthInternals(audio: NightcodexAudio): SynthInternals {
  return audio as unknown as SynthInternals;
}

afterEach(() => {
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. buildEncounterDispersedVoice (eventVoices.ts)
// =============================================================================

describe('1. buildEncounterDispersedVoice — 5F finale mist-clearing jade-chime voice', () => {
  it('synthesizes D-minor pentatonic descending release (A4->G4->D4) + downward breeze sweep (~0.46s), peaks < 0.24, zero static filters & zero Math.random', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must never be called by buildEncounterDispersedVoice');
    });
    try {
      const staticCalls: string[] = [];
      const getStaticFilter: StaticFilterGetter = (type, hz, q) => {
        staticCalls.push(`${type}|${hz}|${q}`);
        throw new Error('buildEncounterDispersedVoice must use 0 static filters');
      };

      const h = createVoiceHarness({ startTimeSec: 0, getStaticFilter });
      const res = buildEncounterDispersedVoice(h.resources, { count: 1 });
      assertVoiceSpecCompliance(h, res, 0.24);
      expect(staticCalls).toHaveLength(0);

      // Duration ~0.46s
      expect(res.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(res.endTimeSec).toBeLessThanOrEqual(0.5);

      // Strictly D-minor pentatonic descending release: A4 (440) -> G4 (392) -> D4 (293.66)
      const oscA4 = h.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 440);
      const oscG4 = h.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 392);
      const oscD4 = h.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 294);
      expect(oscA4).toBeDefined();
      expect(oscG4).toBeDefined();
      expect(oscD4).toBeDefined();
      expect(oscG4!.startTime!).toBeGreaterThan(oscA4!.startTime!);
      expect(oscD4!.startTime!).toBeGreaterThan(oscG4!.startTime!);

      // No F# (370Hz) or non-pentatonic dissonance
      expect(h.ctx.createdOscillators.some((o) => Math.round(o.frequency.value) === 370)).toBe(false);

      // Soft downward-swept breeze noise prefers pinkNoiseBuffer
      expect(h.ctx.createdBufferSources).toHaveLength(1);
      expect(h.ctx.createdBufferSources[0]!.buffer).toBe(h.pinkNoiseBuffer);
      const noiseFilter = h.ctx.createdFilters.find((f) => f.type === 'bandpass');
      expect(noiseFilter).toBeDefined();
      const bpVals = noiseFilter!.frequency.getAllScheduledValues();
      expect(bpVals[0]!).toBeGreaterThan(bpVals[bpVals.length - 1]!);

      // Master lowpass sweeps downward
      const masterLp = h.ctx.createdFilters.find((f) => f.type === 'lowpass');
      expect(masterLp).toBeDefined();
      const lpVals = masterLp!.frequency.getAllScheduledValues();
      expect(lpVals[0]!).toBeGreaterThan(lpVals[lpVals.length - 1]!);

      // Falls back to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFbH = createVoiceHarness({ pinkNoiseBuffer: null });
      const whiteFbRes = buildEncounterDispersedVoice(whiteFbH.resources, { count: 2 });
      assertVoiceSpecCompliance(whiteFbH, whiteFbRes, 0.24);
      expect(whiteFbH.ctx.createdBufferSources).toHaveLength(1);
      expect(whiteFbH.ctx.createdBufferSources[0]!.buffer).toBe(whiteFbH.whiteNoiseBuffer);
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('brightens air presence when count >= 3 while capping peak < 0.24, and softens/darkens/shortens in calm mode', () => {
    const smallH = createVoiceHarness({ startTimeSec: 0 });
    const smallRes = buildEncounterDispersedVoice(smallH.resources, { count: 2 });
    assertVoiceSpecCompliance(smallH, smallRes, 0.24);

    const largeH = createVoiceHarness({ startTimeSec: 0 });
    const largeRes = buildEncounterDispersedVoice(largeH.resources, { count: 4 });
    assertVoiceSpecCompliance(largeH, largeRes, 0.24);

    const smallLp = smallH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
    const largeLp = largeH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
    expect(largeLp.frequency.getAllScheduledValues()[0]!).toBeGreaterThan(
      smallLp.frequency.getAllScheduledValues()[0]!,
    );

    const smallBp = smallH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
    const largeBp = largeH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
    expect(largeBp.frequency.getAllScheduledValues()[0]!).toBeGreaterThan(
      smallBp.frequency.getAllScheduledValues()[0]!,
    );

    // Calm mode (reducedStimulus: true): softens peak, lowers LP (< 0.8x), trims high overtone (< 0.5x), shortens duration
    for (const count of [1, 4]) {
      const normH = createVoiceHarness({ startTimeSec: 0 });
      const normRes = buildEncounterDispersedVoice(normH.resources, {
        count,
        reducedStimulus: false,
      });
      const calmH = createVoiceHarness({ startTimeSec: 0 });
      const calmRes = buildEncounterDispersedVoice(calmH.resources, {
        count,
        reducedStimulus: true,
      });
      assertVoiceSpecCompliance(calmH, calmRes, 0.24);

      const normPeak = computeInstantaneousPeakGain(normH, 0, normRes.endTimeSec);
      const calmPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
      expect(calmPeak).toBeGreaterThanOrEqual(normPeak * 0.52);
      expect(calmPeak).toBeLessThanOrEqual(normPeak * 0.72);

      const normLpHz = normH.ctx.createdFilters
        .find((f) => f.type === 'lowpass')!
        .frequency.getAllScheduledValues()[0]!;
      const calmLpHz = calmH.ctx.createdFilters
        .find((f) => f.type === 'lowpass')!
        .frequency.getAllScheduledValues()[0]!;
      expect(calmLpHz).toBeLessThan(normLpHz * 0.8);

      // Strictly shorter duration in calm mode
      expect(calmRes.endTimeSec).toBeLessThan(normRes.endTimeSec);
      expect(calmH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThan(
        normH.ctx.createdBufferSources[0]!.startDuration!,
      );

      // Upper D5 (587.33Hz) jade halo deeply trimmed (< 0.5x) in calm mode
      const normD5 = normH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 587)!;
      const calmD5 = calmH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 587)!;
      expect(normD5).toBeDefined();
      expect(calmD5).toBeDefined();
      const normD5Gain = Math.max(
        ...(normD5.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      const calmD5Gain = Math.max(
        ...(calmD5.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmD5Gain).toBeLessThan(normD5Gain * 0.5);
    }
  });

  it('routes all dynamic filters through opts.acquireDynamicFilter or resources.acquireDynamicFilter with 0 static filters', () => {
    const acquiredFromOpts: BiquadFilterNode[] = [];
    const h1 = createVoiceHarness({ startTimeSec: 0.1 });
    const res1 = buildEncounterDispersedVoice(h1.resources, {
      count: 3,
      acquireDynamicFilter: () => {
        const f = h1.ctx.createBiquadFilter();
        acquiredFromOpts.push(f);
        return f;
      },
    });
    assertVoiceSpecCompliance(h1, res1, 0.24);
    expect(acquiredFromOpts.length).toBe(h1.ctx.createdFilters.length);
    expect(acquiredFromOpts.length).toBeGreaterThanOrEqual(2);

    const acquiredFromRes: BiquadFilterNode[] = [];
    const h2 = createVoiceHarness({
      startTimeSec: 0.1,
      acquireDynamicFilter: () => {
        const f = h2.ctx.createBiquadFilter();
        acquiredFromRes.push(f);
        return f;
      },
    });
    const res2 = buildEncounterDispersedVoice(h2.resources, { count: 2 });
    assertVoiceSpecCompliance(h2, res2, 0.24);
    expect(acquiredFromRes.length).toBe(h2.ctx.createdFilters.length);
    expect(acquiredFromRes.length).toBeGreaterThanOrEqual(2);
  });

  it('handles prototype pollution, hostile getter/Proxy, null noiseBuf, extreme sampleRate/startTime/gainScale/count, and rolls back with zero leaks on mid-voice throws', () => {
    // 1. Prototype pollution ignored
    const baseH = createVoiceHarness({ startTimeSec: 0 });
    const baseRes = buildEncounterDispersedVoice(baseH.resources);
    const protoOpts = Object.create({
      count: 6,
      gainScale: 0.1,
      reducedStimulus: true,
    }) as EncounterDispersedVoiceOptions;
    const protoH = createVoiceHarness({ startTimeSec: 0 });
    const protoRes = buildEncounterDispersedVoice(protoH.resources, protoOpts);
    expect(protoRes.endTimeSec).toBeCloseTo(baseRes.endTimeSec, 5);
    expect(protoH.ctx.createdFilters.map((f) => Math.round(f.frequency.value))).toEqual(
      baseH.ctx.createdFilters.map((f) => Math.round(f.frequency.value)),
    );

    // 2. Hostile throwing getters & throwing Proxy degrade safely
    const throwingOpts: Record<string, unknown> = {};
    for (const key of ['count', 'gainScale', 'reducedStimulus', 'acquireDynamicFilter']) {
      Object.defineProperty(throwingOpts, key, {
        enumerable: true,
        get() {
          throw new Error(`hostile getter on ${key}`);
        },
      });
    }
    const throwingProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('hostile proxy getOwnPropertyDescriptor');
        },
        get() {
          throw new Error('hostile proxy get');
        },
      },
    );
    const revokedDirect = Proxy.revocable({}, {});
    revokedDirect.revoke();
    for (const hostile of [throwingOpts, throwingProxy, revokedDirect.proxy]) {
      const h = createVoiceHarness({ startTimeSec: 0.2 });
      const res = buildEncounterDispersedVoice(
        h.resources,
        hostile as unknown as EncounterDispersedVoiceOptions,
      );
      assertVoiceSpecCompliance(h, res, 0.24);
    }

    // 3. Full boundary matrix: null/unusable noise, extreme sampleRate, startTimeSec, gainScale, count
    const unusableBufs: readonly (MockAudioBuffer | null)[] = [
      null,
      new MockAudioBuffer(0, 48000, 'zero-dur'),
      new MockAudioBuffer(1.0, 48000, 'zero-len', 0),
      new MockAudioBuffer(0.0005, 48000, 'sub-1ms', 24),
    ];
    for (const buf of unusableBufs) {
      const h = createVoiceHarness({ whiteNoiseBuffer: buf, pinkNoiseBuffer: buf });
      const res = buildEncounterDispersedVoice(h.resources, { count: 3 });
      assertVoiceSpecCompliance(h, res, 0.24);
      expect(h.ctx.createdBufferSources).toHaveLength(0);
    }

    for (const sr of [0, -1, 8000, 96000, Number.NaN]) {
      const h = createVoiceHarness({ sampleRate: sr });
      const res = buildEncounterDispersedVoice(h.resources, { count: 4 });
      assertVoiceSpecCompliance(h, res, 0.24);
      if (sr === 8000) {
        for (const f of h.ctx.createdFilters) {
          for (const v of f.frequency.getAllScheduledValues()) {
            expect(v).toBeLessThanOrEqual(3600);
          }
        }
      }
    }

    for (const badStart of [-5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const h = createVoiceHarness({ startTimeSec: badStart });
      const res = buildEncounterDispersedVoice(h.resources, { count: 2 });
      assertVoiceSpecCompliance(h, res, 0.24);
    }

    for (const badScale of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -3, 0, 12]) {
      const h = createVoiceHarness({ startTimeSec: 0.1 });
      const res = buildEncounterDispersedVoice(h.resources, { count: 3, gainScale: badScale });
      assertVoiceSpecCompliance(h, res, 0.24);
    }

    for (const badCount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -3, 0]) {
      const h = createVoiceHarness({ startTimeSec: 0 });
      const res = buildEncounterDispersedVoice(h.resources, { count: badCount });
      assertVoiceSpecCompliance(h, res, 0.24);
    }

    // 4. Mid-voice throw fault-injection at EVERY creation/connect/start/stop point -> ZERO leaks
    const probeH = createVoiceHarness({ startTimeSec: 0 });
    const probeRes = buildEncounterDispersedVoice(probeH.resources, { count: 3 });
    assertVoiceSpecCompliance(probeH, probeRes, 0.24);

    const filterCount = probeH.ctx.createdFilters.length;
    const gainCount = probeH.ctx.createdGains.length;
    const oscCount = probeH.ctx.createdOscillators.length;
    const bufCount = probeH.ctx.createdBufferSources.length;
    const connectCount = probeH.ctx.connectCount;
    const startCount = probeH.ctx.startCount;
    const stopCount = probeH.ctx.stopCount;

    for (let i = 1; i <= filterCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnFilterIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected createBiquadFilter failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= gainCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnGainIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected createGain failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= oscCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnOscIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected createOscillator failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= bufCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnBufferSourceIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected createBufferSource failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= connectCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnConnectIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected connect failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= startCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnStartIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected start failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
    for (let i = 1; i <= stopCount; i += 1) {
      const h = createVoiceHarness({ faults: { failOnStopIndex: i } });
      expect(() => buildEncounterDispersedVoice(h.resources, { count: 3 })).toThrow(
        `Injected stop failure #${i}`,
      );
      assertZeroLeaks(h);
      expect(h.resources.sources).toHaveLength(0);
      expect(h.resources.nodes).toHaveLength(0);
    }
  });
});

// =============================================================================
// 2. NightcodexAudio.playEncounterDispersedSfx (synth.ts)
// =============================================================================

describe('2. NightcodexAudio.playEncounterDispersedSfx — gate, throttle, anti-stack, dynamic pool & hostile options', () => {
  it('enforces canScheduleSfxNow gate with ZERO option reads when locked, muted, or disposed', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    let getterReads = 0;
    const trapOpts: Record<string, unknown> = {};
    for (const prop of ['count', 'gainScale', 'reducedStimulus']) {
      Object.defineProperty(trapOpts, prop, {
        enumerable: true,
        get() {
          getterReads += 1;
          return prop === 'count' ? 3 : prop === 'gainScale' ? 0.8 : false;
        },
      });
    }

    // Locked -> false, 0 reads
    expect(
      audio.playEncounterDispersedSfx(trapOpts as unknown as EncounterDispersedVoiceOptions),
    ).toBe(false);
    expect(getterReads).toBe(0);

    // Muted -> false, 0 reads
    expect(audio.unlock()).toBe(true);
    audio.setMuted(true);
    expect(
      audio.playEncounterDispersedSfx(trapOpts as unknown as EncounterDispersedVoiceOptions),
    ).toBe(false);
    expect(getterReads).toBe(0);

    // Disposed -> false, 0 reads
    audio.setMuted(false);
    audio.dispose();
    expect(
      audio.playEncounterDispersedSfx(trapOpts as unknown as EncounterDispersedVoiceOptions),
    ).toBe(false);
    expect(getterReads).toBe(0);
  });

  it('recycles dynamic filters via R113-Play-1 pool (0 static filters), throttles/anti-stacks cleanly, and survives hostile getters', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    try {
      expect(audio.unlock()).toBe(true);
      const internals = viewSynthInternals(audio);
      const staticBefore = internals.staticSfxFilters?.size ?? 0;

      // First call schedules voice using dynamic pool filters and 0 static filters
      const filterStart1 = ctx.createdFilters.length;
      const oscStart1 = ctx.createdOscillators.length;
      const bufStart1 = ctx.createdBufferSources.length;
      expect(audio.playEncounterDispersedSfx({ count: 3 })).toBe(true);
      const filtersAfter1 = ctx.createdFilters.length;
      expect(filtersAfter1 - filterStart1).toBe(2);
      expect(internals.staticSfxFilters?.size ?? 0).toBe(staticBefore);

      // Immediate second call within 65ms throttle window is suppressed
      expect(audio.playEncounterDispersedSfx({ count: 2 })).toBe(false);

      // Natural voice completion reclaims BOTH dynamic filters into idleDynamicSfxFilters
      for (const s of [
        ...ctx.createdOscillators.slice(oscStart1),
        ...ctx.createdBufferSources.slice(bufStart1),
      ]) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters?.length ?? 0).toBeGreaterThanOrEqual(2);

      // Advance past 65ms throttle window -> second call reuses pooled filters with 0 new createBiquadFilter calls
      ctx.advanceTime(0.3);
      const filterStart2 = ctx.createdFilters.length;
      expect(audio.playEncounterDispersedSfx({ count: 1 })).toBe(true);
      expect(ctx.createdFilters.length).toBe(filterStart2);
      expect(internals.staticSfxFilters?.size ?? 0).toBe(staticBefore);

      // Anti-stacking cap-2 within 0.22s capWindow when calls are spaced past 65ms throttle
      ctx.advanceTime(0.5);
      expect(audio.playEncounterDispersedSfx({ count: 2 })).toBe(true);
      ctx.advanceTime(0.08);
      expect(audio.playEncounterDispersedSfx({ count: 2 })).toBe(true);
      ctx.advanceTime(0.08);
      // 3rd call inside 0.22s cap window must be capped (false)
      expect(audio.playEncounterDispersedSfx({ count: 2 })).toBe(false);

      // Hostile getter / Proxy options degrade safely and still schedule cleanly
      ctx.advanceTime(0.5);
      const hostileProxy = new Proxy(
        {},
        {
          getOwnPropertyDescriptor() {
            throw new Error('hostile synth proxy');
          },
          get() {
            throw new Error('hostile synth proxy get');
          },
        },
      );
      expect(
        audio.playEncounterDispersedSfx(hostileProxy as unknown as EncounterDispersedVoiceOptions),
      ).toBe(true);

      // Revoked Proxy degrades safely across both synth readOwnOptionValue and eventVoices isPlainOptionRecord
      ctx.advanceTime(0.5);
      const revokedSynth = Proxy.revocable({}, {});
      revokedSynth.revoke();
      expect(
        audio.playEncounterDispersedSfx(
          revokedSynth.proxy as unknown as EncounterDispersedVoiceOptions,
        ),
      ).toBe(true);

      // Explicit delaySec offsets oscillator start times cleanly
      ctx.advanceTime(0.5);
      const nowBeforeDelay = ctx.currentTime;
      const oscBeforeDelay = ctx.createdOscillators.length;
      expect(audio.playEncounterDispersedSfx({ count: 3 }, 0.25)).toBe(true);
      const delayedOscs = ctx.createdOscillators.slice(oscBeforeDelay);
      expect(delayedOscs.length).toBeGreaterThan(0);
      for (const o of delayedOscs) {
        expect(o.startTime!).toBeGreaterThanOrEqual(nowBeforeDelay + 0.25);
      }

      // Gentle ambience ducking (EVENT_DUCK_GENTLE_RATIO = 0.65) when ambience is active
      ctx.advanceTime(0.6);
      audio.startAmbience('normal');
      const ambGain = internals.ambienceGain;
      expect(ambGain).toBeTruthy();
      const ambEventsBefore = ambGain!.gain.events.length;
      expect(audio.playEncounterDispersedSfx({ count: 2 })).toBe(true);
      expect(ambGain!.gain.events.length).toBeGreaterThan(ambEventsBefore);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// 3. ExploreScene — encounters_dispersed staggered delay, calm reschedule & empty stub
// =============================================================================

describe('3. ExploreScene — encounters_dispersed audio wiring & R26-1 calm reschedule', () => {
  it('fires immediately without boss_defeated, staggers + reschedules on calm toggle with boss_defeated, ignores non-positive/NaN counts, and tolerates {} stub', () => {
    const { scene } = createBootedScene();
    try {
      const dispersedSpy = vi
        .spyOn(scene.audio, 'playEncounterDispersedSfx')
        .mockReturnValue(true);
      const base = createRun(55001, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const vm = scene.currentVm;

      // 1. Standalone encounters_dispersed (no boss_defeated) -> immediate 1-arg call, no pendingDelayedBossAudio
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          floor: 5,
          lastEvents: [
            {
              type: 'encounters_dispersed',
              floor: 5,
              count: 2,
              encounterIds: ['enc_a', 'enc_b'],
            },
          ],
        },
        vm,
        null,
      );
      expect(dispersedSpy).toHaveBeenCalledTimes(1);
      expect(dispersedSpy).toHaveBeenCalledWith({ count: 2 });
      expect(scene.pendingDelayedBossAudio).toHaveLength(0);

      // 2. Non-positive / non-finite counts -> skipped cleanly
      dispersedSpy.mockClear();
      for (const badCount of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            floor: 5,
            lastEvents: [
              {
                type: 'encounters_dispersed',
                floor: 5,
                count: badCount,
                encounterIds: [],
              },
            ],
          },
          vm,
          null,
        );
      }
      expect(dispersedSpy).not.toHaveBeenCalled();

      // 3. Co-emitted with boss_defeated -> staggered by (max(maxDefeatDelayMs, bindSuccessDelayMs) + 220)/1000 & registered for calm reschedule
      dispersedSpy.mockClear();
      const defeatAndDisperseEvents: readonly SimEvent[] = [
        {
          type: 'boss_defeated',
          bossUid: 'boss_5f',
          archetypeId: 'f5_warden_brazier',
          floor: 5,
          finalPhase: 3,
          outcome: 'slain',
          partyHealAmount: 0,
          relicRewardGranted: false,
        },
        {
          type: 'encounters_dispersed',
          floor: 5,
          count: 3,
          encounterIds: ['enc_1', 'enc_2', 'enc_3'],
        },
      ];
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          floor: 5,
          lastEvents: defeatAndDisperseEvents,
        },
        vm,
        null,
      );
      expect(dispersedSpy).toHaveBeenCalledTimes(1);
      expect(dispersedSpy).toHaveBeenCalledWith({ count: 3 }, 0.22);
      expect(scene.pendingDelayedBossAudio.length).toBeGreaterThanOrEqual(1);

      // R26-1 calm toggle reschedules pending dispersed audio with reduced-motion cap (0.16s)
      dispersedSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(dispersedSpy).toHaveBeenCalledTimes(1);
      const [rescheduledOpts, rescheduledDelay] = dispersedSpy.mock.calls[0]!;
      expect(rescheduledOpts).toEqual({ count: 3 });
      expect(rescheduledDelay).toBeCloseTo(0.16, 4);

      // 4. Empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() =>
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            floor: 5,
            lastEvents: defeatAndDisperseEvents,
          },
          vm,
          null,
        ),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. ExploreScene — interacted tactile feedback & co-event deduplication
// =============================================================================

describe('4. ExploreScene — case interacted tactile feedback & deduplication', () => {
  it('plays playWaitSettleSfx on empty-tile interact, suppresses on all 13 interactive co-events or non-explore phases, and tolerates {} stub', () => {
    const { scene } = createBootedScene();
    try {
      const waitSpy = vi.spyOn(scene.audio, 'playWaitSettleSfx').mockReturnValue(true);
      const base = createRun(55010, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const vm = scene.currentVm;
      const interactEv: SimEvent = { type: 'interacted', floor: 1, pos: { x: 2, y: 2 } };

      // 1. Bare explore interact -> plays playWaitSettleSfx once
      scene.triggerFeedbackForStep(
        { ...base, phase: 'explore', lastEvents: [interactEv] },
        vm,
        null,
      );
      expect(waitSpy).toHaveBeenCalledTimes(1);

      // 2. Explore interact with benign idle encounter_moved -> still plays once
      waitSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            interactEv,
            {
              type: 'encounter_moved',
              encounterId: 'enc_idle',
              from: { x: 4, y: 4 },
              to: { x: 4, y: 5 },
              aiState: 'idle',
            },
          ],
        },
        vm,
        null,
      );
      expect(waitSpy).toHaveBeenCalledTimes(1);

      // 3. Suppressed when co-emitted with ANY of the 13 interactive result events
      const suppressors: readonly { readonly label: string; readonly event: SimEvent }[] = [
        {
          label: 'shrine_claimed',
          event: { type: 'shrine_claimed', shrineId: 'sh_1', pos: { x: 2, y: 2 } },
        },
        {
          label: 'sanctuary_entered',
          event: { type: 'sanctuary_entered', sanctuaryId: 'sanc_1', pos: { x: 2, y: 2 } },
        },
        {
          label: 'vault_entered',
          event: { type: 'vault_entered', vaultId: 'v_1', pos: { x: 2, y: 2 }, alertRadius: 4 },
        },
        {
          label: 'altar_entered',
          event: {
            type: 'altar_entered',
            altarId: 'alt_1',
            kind: 'vitality_pact',
            pos: { x: 2, y: 2 },
            hpCostPct: 20,
          },
        },
        {
          label: 'elite_trial_entered',
          event: {
            type: 'elite_trial_entered',
            eliteTrialId: 'et_1',
            kind: 'iron_gauntlet',
            rewardKind: 'rare_relic',
            pos: { x: 2, y: 2 },
          },
        },
        {
          label: 'secret_room_revealed',
          event: {
            type: 'secret_room_revealed',
            secretRoomId: 'sr_1',
            kind: 'relic_cache',
            crackedWallPos: { x: 2, y: 1 },
            pos: { x: 2, y: 0 },
          },
        },
        {
          label: 'secret_room_claimed',
          event: {
            type: 'secret_room_claimed',
            secretRoomId: 'sr_1',
            kind: 'relic_cache',
            pos: { x: 2, y: 0 },
            relicId: 'relic_night_lantern',
            healAmount: 0,
          },
        },
        {
          label: 'stele_brazier_ignited',
          event: {
            type: 'stele_brazier_ignited',
            brazierId: 'br_1',
            pos: { x: 2, y: 2 },
            lightRadius: 4,
            durationTurns: 8,
            alertedEncounterIds: [],
            floorTurn: 2,
          },
        },
        {
          label: 'floor_descended',
          event: { type: 'floor_descended', floor: 2, isBossFloor: false },
        },
        {
          label: 'encounter_triggered',
          event: {
            type: 'encounter_triggered',
            encounterId: 'enc_1',
            speciesId: 'corrode_moss',
            tier: 'common',
            initiatedBy: 'player',
          },
        },
        {
          label: 'trap_triggered',
          event: {
            type: 'trap_triggered',
            trapId: 'tr_1',
            kind: 'spike_plate',
            pos: { x: 2, y: 2 },
            actorUid: 'a0',
            damage: 5,
            chargeGained: 0,
            hostilityDelta: 0,
          },
        },
        {
          label: 'corrode_tide_surge',
          event: {
            type: 'corrode_tide_surge',
            pos: { x: 2, y: 2 },
            actorUid: 'a0',
            damage: 4,
            floorTurn: 3,
          },
        },
        {
          label: 'phase_changed',
          event: { type: 'phase_changed', from: 'explore', to: 'battle' },
        },
      ];

      for (const sup of suppressors) {
        waitSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            sanctuaryMode: true,
            vaultMode: true,
            altarMode: true,
            eliteTrialMode: true,
            secretRoomMode: true,
            floorThemeMode: true,
            trapMode: true,
            lastEvents: [interactEv, sup.event],
          },
          vm,
          null,
        );
        expect(waitSpy, `interacted must be suppressed alongside ${sup.label}`).not.toHaveBeenCalled();
      }

      // 4. Suppressed in non-explore phases
      for (const phase of ['battle', 'victory', 'gameover'] as const) {
        waitSpy.mockClear();
        scene.triggerFeedbackForStep(
          { ...base, phase, lastEvents: [interactEv] },
          vm,
          null,
        );
        expect(waitSpy, `interacted must be suppressed in phase=${phase}`).not.toHaveBeenCalled();
      }

      // 5. Empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() =>
        scene.triggerFeedbackForStep(
          { ...base, phase: 'explore', lastEvents: [interactEv] },
          vm,
          null,
        ),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. ExploreScene — flushSaveManually audio feedback across all 5 branches + {} stub
// =============================================================================

describe('5. ExploreScene — flushSaveManually audio feedback across all outcomes', () => {
  it('fires rejected thud on protected slot block and focus click on isolated trial mode', () => {
    // 5a. Protected slot blocked (!persistRun && !persistMeta && (metaProtected || runProtected))
    {
      const { scene } = createBootedScene('?seed=4242');
      try {
        const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
        const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);

        scene.persistRun = false;
        scene.persistMeta = false;
        scene.metaProtected = true;
        scene.runProtected = false;
        scene.flushSaveManually();
        expect(thudSpy).toHaveBeenCalledTimes(1);
        expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
        expect(cueSpy).not.toHaveBeenCalled();

        // Also when only runProtected is true
        thudSpy.mockClear();
        cueSpy.mockClear();
        scene.metaProtected = false;
        scene.runProtected = true;
        scene.flushSaveManually();
        expect(thudSpy).toHaveBeenCalledTimes(1);
        expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
        expect(cueSpy).not.toHaveBeenCalled();

        // 5b. Isolated trial (!persistRun && !persistMeta && !metaProtected && !runProtected)
        thudSpy.mockClear();
        cueSpy.mockClear();
        scene.metaProtected = false;
        scene.runProtected = false;
        scene.flushSaveManually();
        expect(cueSpy).toHaveBeenCalledTimes(1);
        expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
        expect(thudSpy).not.toHaveBeenCalled();

        // Empty {} stub safe across both branches
        scene.audio = {} as unknown as NightcodexAudio;
        scene.metaProtected = true;
        expect(() => scene.flushSaveManually()).not.toThrow();
        scene.metaProtected = false;
        expect(() => scene.flushSaveManually()).not.toThrow();
      } finally {
        scene.dispose();
      }
    }
  });

  it('fires confirm click on BaseCamp write success and rejected thud on BaseCamp write failure', () => {
    const { env, scene } = createBootedScene('');
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);

      scene.openBaseCampOnCreate = true;
      scene.persistMeta = true;

      // 5c. BaseCamp meta write success -> playCue('ui-click', { variant: 'confirm' })
      scene.flushSaveManually();
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(thudSpy).not.toHaveBeenCalled();

      // 5d. BaseCamp meta write failure -> playBlockedThudSfx({ kind: 'rejected' })
      cueSpy.mockClear();
      thudSpy.mockClear();
      env.throwOnSetKeys.add(META_STORAGE_KEY);
      scene.flushSaveManually();
      expect(scene.saveWriteFailed).toBe(true);
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();

      // Empty {} stub safe on BaseCamp branches
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => scene.flushSaveManually()).not.toThrow();
      env.throwOnSetKeys.delete(META_STORAGE_KEY);
      expect(() => scene.flushSaveManually()).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('[R28-4] gives explicit audio feedback on BaseCamp manual save when persistRun=true and persistMeta=false (rejected if metaProtected, focus otherwise)', () => {
    const { scene } = createBootedScene('');
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);

      scene.openBaseCampOnCreate = true;
      scene.persistRun = true;
      scene.persistMeta = false;

      // Case A: metaProtected === true -> rejected thud
      scene.metaProtected = true;
      scene.flushSaveManually();
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();

      // Case B: metaProtected === false -> neutral focus click
      cueSpy.mockClear();
      thudSpy.mockClear();
      scene.metaProtected = false;
      scene.flushSaveManually();
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(thudSpy).not.toHaveBeenCalled();

      // Empty {} stub safe
      scene.audio = {} as unknown as NightcodexAudio;
      scene.metaProtected = true;
      expect(() => scene.flushSaveManually()).not.toThrow();
      scene.metaProtected = false;
      expect(() => scene.flushSaveManually()).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('fires focus click on terminal settled notice and rejected thud on run/meta write failure', () => {
    const env = installHeadlessEnv('?fresh=1&resume=1');
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    const run = createRun(55099, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(run).ok).toBe(true);

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;
    scene.create();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);

      // 5e. Mid-run write failure -> playBlockedThudSfx({ kind: 'rejected' })
      env.throwOnSetKeys.add(RUN_STORAGE_KEY);
      scene.flushSaveManually();
      expect(scene.saveWriteFailed).toBe(true);
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();
      env.throwOnSetKeys.delete(RUN_STORAGE_KEY);

      // 5f. Terminal settled notice (!anyWriteAttempted && isTerminal && runOk && !persistMeta) -> focus click
      cueSpy.mockClear();
      thudSpy.mockClear();
      scene.runState = { ...scene.runState!, phase: 'victory' };
      scene.flushSaveManually();
      expect(scene.saveWriteFailed).toBe(false);
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(thudSpy).not.toHaveBeenCalled();

      // 5g. Terminal removeItem failure -> rejected thud
      cueSpy.mockClear();
      thudSpy.mockClear();
      env.throwOnRemoveKeys.add(RUN_STORAGE_KEY);
      scene.flushSaveManually();
      expect(scene.saveWriteFailed).toBe(true);
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();

      // Empty {} stub safe across terminal & failure branches
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => scene.flushSaveManually()).not.toThrow();
      env.throwOnRemoveKeys.delete(RUN_STORAGE_KEY);
      expect(() => scene.flushSaveManually()).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});
