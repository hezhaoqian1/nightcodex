import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  type SfxCueId,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Strict WebIDL-Compliant Mock WebAudio Harness
// - Enforces WebIDL float getter/setter on AudioParam.value (rejects NaN/Inf)
// - Records EVERY direct .value write and automation call for Nyquist audits
// - Supports configurable sampleRate and Chrome/Safari cancel fallback modes
// =============================================================================

type ParamEventKind =
  | 'valueSet'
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

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class StrictWebIdlAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly writtenValues: number[] = [];

  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  public cancelAndHoldAtTime: ((cancelTime: number) => StrictWebIdlAudioParam) | undefined;

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    supportCancelAndHold: boolean,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
    this.onViolation = onViolation;
    if (supportCancelAndHold) {
      this.cancelAndHoldAtTime = (cancelTime: number): StrictWebIdlAudioParam => {
        if (!Number.isFinite(cancelTime) || cancelTime < 0) {
          const msg = `Invalid cancelAndHoldAtTime(${String(cancelTime)}) on ${this.name}`;
          this.onViolation(msg);
          throw new RangeError(msg);
        }
        const held = this.evaluateAt(cancelTime);
        this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
        this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
        this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
        return this;
      };
    }
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (typeof next !== 'number' || !Number.isFinite(next)) {
      const msg = `Non-finite WebIDL float write AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
    this.events.push({ kind: 'valueSet', value: next, time: this.getCurrentTime() });
  }

  public setValueAtTime(value: number, startTime: number): StrictWebIdlAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): StrictWebIdlAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid linearRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictWebIdlAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid exponentialRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const prevValue = this.getPrecedingValueBefore(endTime);
    if (prevValue <= 0) {
      const msg = `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires positive preceding value, got ${prevValue}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): StrictWebIdlAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelScheduledValues(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    const safeTime = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
    let prevValue = this.intrinsicValue;
    let prevTime = 0;

    for (const point of this.schedule) {
      if (point.time <= safeTime) {
        prevValue = point.value;
        prevTime = point.time;
        continue;
      }
      if (point.kind === 'linear') {
        if (point.time <= prevTime) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp') {
        if (point.time <= prevTime || prevValue <= 0 || point.value <= 0) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }
      return prevValue;
    }
    return prevValue;
  }

  public maxWrittenValue(): number {
    let best = Number.NEGATIVE_INFINITY;
    for (const v of this.writtenValues) {
      if (v > best) {
        best = v;
      }
    }
    return best;
  }

  private getPrecedingValueBefore(endTime: number): number {
    let prevValue = this.intrinsicValue;
    for (const point of this.schedule) {
      if (point.time <= endTime) {
        prevValue = point.value;
      } else {
        break;
      }
    }
    return prevValue;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

type ConnectionTarget = MockAudioNode | StrictWebIdlAudioParam;

class MockAudioNode {
  public readonly nodeKind: string;
  public readonly activeConnections = new Set<ConnectionTarget>();
  public readonly connectionHistory: ConnectionTarget[] = [];
  public disconnectCount = 0;

  constructor(nodeKind: string) {
    this.nodeKind = nodeKind;
  }

  public connect<T extends ConnectionTarget>(destination: T): T {
    this.activeConnections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: StrictWebIdlAudioParam;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    supportCancelAndHold: boolean,
  ) {
    super('gain');
    this.gain = new StrictWebIdlAudioParam('gain', 1, getCurrentTime, onViolation, supportCancelAndHold);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictWebIdlAudioParam;
  public readonly Q: StrictWebIdlAudioParam;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    supportCancelAndHold: boolean,
  ) {
    super('biquadFilter');
    this.frequency = new StrictWebIdlAudioParam(
      'frequency',
      350,
      getCurrentTime,
      onViolation,
      supportCancelAndHold,
    );
    this.Q = new StrictWebIdlAudioParam('Q', 1, getCurrentTime, onViolation, supportCancelAndHold);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictWebIdlAudioParam;
  public readonly knee: StrictWebIdlAudioParam;
  public readonly ratio: StrictWebIdlAudioParam;
  public readonly attack: StrictWebIdlAudioParam;
  public readonly release: StrictWebIdlAudioParam;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    supportCancelAndHold: boolean,
  ) {
    super('compressor');
    this.threshold = new StrictWebIdlAudioParam(
      'threshold',
      -24,
      getCurrentTime,
      onViolation,
      supportCancelAndHold,
    );
    this.knee = new StrictWebIdlAudioParam('knee', 30, getCurrentTime, onViolation, supportCancelAndHold);
    this.ratio = new StrictWebIdlAudioParam('ratio', 12, getCurrentTime, onViolation, supportCancelAndHold);
    this.attack = new StrictWebIdlAudioParam(
      'attack',
      0.003,
      getCurrentTime,
      onViolation,
      supportCancelAndHold,
    );
    this.release = new StrictWebIdlAudioParam(
      'release',
      0.25,
      getCurrentTime,
      onViolation,
      supportCancelAndHold,
    );
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopCallCount: number;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictWebIdlAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  private ended = false;
  private readonly getCurrentTime: () => number;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    supportCancelAndHold: boolean,
  ) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new StrictWebIdlAudioParam(
      'frequency',
      440,
      getCurrentTime,
      onViolation,
      supportCancelAndHold,
    );
  }

  public start(when = 0): void {
    if (this.started) throw new Error('Oscillator started twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid osc start(${when})`);
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('Oscillator stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid osc stop(${when})`);
    }
    this.stopCallCount += 1;
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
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
    this.channels = [];
    for (let i = 0; i < numberOfChannels; i++) {
      this.channels.push(new Float32Array(length));
    }
  }

  public getChannelData(channel: number): Float32Array {
    const ch = this.channels[channel];
    if (ch === undefined) {
      throw new RangeError(`Invalid channel ${channel}`);
    }
    return ch;
  }
}

class MockBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopCallCount = 0;
  private ended = false;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, offset?: number, duration?: number): void {
    if (this.started) throw new Error('BufferSource started twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid buffer start(${when})`);
    if (offset !== undefined && (!Number.isFinite(offset) || offset < 0)) {
      throw new RangeError(`Invalid buffer offset(${offset})`);
    }
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid buffer duration(${duration})`);
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid buffer stop(${when})`);
    }
    this.stopCallCount += 1;
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class StrictMockAudioContext {
  public state: AudioContextState;
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly violations: string[] = [];

  private readonly supportCancelAndHold: boolean;

  constructor(options?: {
    readonly initialState?: AudioContextState;
    readonly initialTimeSec?: number;
    readonly sampleRate?: number;
    readonly supportCancelAndHold?: boolean;
  }) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 1.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.supportCancelAndHold = options?.supportCancelAndHold ?? true;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.supportCancelAndHold,
    );
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.supportCancelAndHold,
    );
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.supportCancelAndHold,
    );
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const node = new MockCompressorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.supportCancelAndHold,
    );
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(numberOfChannels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(numberOfChannels, length, sampleRate);
  }

  public resume(): Promise<void> {
    if (this.state !== 'closed') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public getBusNodes(): {
    readonly sfxGain: MockGainNode;
    readonly ambienceGain: MockGainNode;
    readonly masterGain: MockGainNode;
  } {
    const sfxGain = requireDefined(this.gains[0], 'sfxGain');
    const ambienceGain = requireDefined(this.gains[1], 'ambienceGain');
    const masterGain = requireDefined(this.gains[2], 'masterGain');
    return { sfxGain, ambienceGain, masterGain };
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

interface CapturedVoice {
  readonly played: boolean;
  readonly oscs: MockOscillatorNode[];
  readonly bufSources: MockBufferSourceNode[];
  readonly sources: MockScheduledSource[];
  readonly gains: MockGainNode[];
  readonly filters: MockBiquadFilterNode[];
  readonly nodes: MockAudioNode[];
}

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const g0 = ctx.gains.length;
  const f0 = ctx.biquadFilters.length;
  const n0 = ctx.allNodes.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufSources = ctx.bufferSources.slice(b0);
  return {
    played,
    oscs,
    bufSources,
    sources: [...oscs, ...bufSources],
    gains: ctx.gains.slice(g0),
    filters: ctx.biquadFilters.slice(f0),
    nodes: ctx.allNodes.slice(n0),
  };
}

function earliestStartTime(sources: readonly MockScheduledSource[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const s of sources) {
    if (s.startTime !== null && s.startTime < min) {
      min = s.startTime;
    }
  }
  return min;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// 1. [cd71-5][P1] Ambience & Guqin harmonic reducedStimulus & live toggle
// =============================================================================

describe('[cd71-5][P1] Ambience & Guqin harmonic respect reducedStimulus and live setReducedStimulus()', () => {
  it('softens ambience bed gain and disables LFO wobble when startAmbience() runs under reducedStimulus', () => {
    vi.useFakeTimers();
    const normalCtx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const normalAudio = new NightcodexAudio({
      createContext: () => normalCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(normalAudio.unlock()).toBe(true);
    expect(normalAudio.startAmbience('normal')).toBe(true);

    const normalBus = normalCtx.getBusNodes();
    const normalFilter = requireDefined(normalCtx.biquadFilters[0], 'normal bed filter');
    const normalGains = normalCtx.gains.slice(3);
    const normalLfoGain = requireDefined(
      normalGains.find((g) => g.activeConnections.has(normalFilter.frequency)),
      'normal lfoGain',
    );
    const normalBedGain = requireDefined(
      normalGains.find((g) => g.activeConnections.has(normalBus.ambienceGain)),
      'normal bedGain',
    );

    expect(normalBedGain.gain.evaluateAt(2.6)).toBeCloseTo(0.035, 6);
    expect(normalLfoGain.gain.evaluateAt(2.0)).toBeCloseTo(120, 6);

    const calmCtx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const calmAudio = new NightcodexAudio({
      createContext: () => calmCtx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(calmAudio.unlock()).toBe(true);
    expect(calmAudio.startAmbience('normal')).toBe(true);

    const calmBus = calmCtx.getBusNodes();
    const calmFilter = requireDefined(calmCtx.biquadFilters[0], 'calm bed filter');
    const calmGains = calmCtx.gains.slice(3);
    const calmLfoGain = requireDefined(
      calmGains.find((g) => g.activeConnections.has(calmFilter.frequency)),
      'calm lfoGain',
    );
    const calmBedGain = requireDefined(
      calmGains.find((g) => g.activeConnections.has(calmBus.ambienceGain)),
      'calm bedGain',
    );

    // Calm ambience bed must be significantly softer (< 0.02 vs 0.035 normal) and LFO wobble disabled (0 Hz)
    const calmSteadyBed = calmBedGain.gain.evaluateAt(2.6);
    expect(calmSteadyBed).toBeGreaterThan(0);
    expect(calmSteadyBed).toBeLessThanOrEqual(0.02);
    expect(calmSteadyBed).toBeLessThan(normalBedGain.gain.evaluateAt(2.6) * 0.6);
    expect(calmLfoGain.gain.evaluateAt(2.0)).toBe(0);
    expect(calmCtx.violations).toEqual([]);

    normalAudio.dispose();
    calmAudio.dispose();
  });

  it('smoothly updates running ambience bed gain and LFO depth immediately on live setReducedStimulus(true/false) without restarting ambience', () => {
    vi.useFakeTimers();

    for (const supportCancelAndHold of [true, false]) {
      const ctx = new StrictMockAudioContext({
        initialTimeSec: 1.0,
        supportCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      const { ambienceGain } = ctx.getBusNodes();
      const bedFilter = requireDefined(ctx.biquadFilters[0], 'bed filter');
      const bedGains = ctx.gains.slice(3);
      const lfoGain = requireDefined(
        bedGains.find((g) => g.activeConnections.has(bedFilter.frequency)),
        'lfoGain',
      );
      const bedGain = requireDefined(
        bedGains.find((g) => g.activeConnections.has(ambienceGain)),
        'bedGain',
      );
      const bufSourcesBefore = ctx.bufferSources.length;
      const oscsBefore = ctx.oscillators.length;

      // Reach steady normal bed at t = 2.0
      ctx.advanceTime(1.0);
      expect(bedGain.gain.evaluateAt(2.0)).toBeCloseTo(0.035, 6);
      expect(lfoGain.gain.evaluateAt(2.0)).toBeCloseTo(120, 6);

      // Live toggle ON mid-run: no restart, immediate smooth ramp down
      audio.setReducedStimulus(true);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(ctx.bufferSources.length).toBe(bufSourcesBefore);
      expect(ctx.oscillators.length).toBe(oscsBefore);

      // Continuous anchor at t = 2.0 (zero click step), smoothly calmed by t = 2.3
      expect(bedGain.gain.evaluateAt(2.0)).toBeCloseTo(0.035, 6);
      expect(bedGain.gain.evaluateAt(2.3)).toBeLessThanOrEqual(0.02);
      expect(bedGain.gain.evaluateAt(2.3)).toBeGreaterThan(0);
      expect(lfoGain.gain.evaluateAt(2.0)).toBeCloseTo(120, 6);
      expect(lfoGain.gain.evaluateAt(2.3)).toBeCloseTo(0, 6);

      // Live toggle OFF mid-run at t = 4.0: smoothly restores normal bed gain & LFO depth
      ctx.advanceTime(2.0);
      audio.setReducedStimulus(false);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(ctx.bufferSources.length).toBe(bufSourcesBefore);
      expect(ctx.oscillators.length).toBe(oscsBefore);

      expect(bedGain.gain.evaluateAt(4.0)).toBeLessThanOrEqual(0.02);
      expect(bedGain.gain.evaluateAt(4.3)).toBeCloseTo(0.035, 6);
      expect(lfoGain.gain.evaluateAt(4.0)).toBeCloseTo(0, 6);
      expect(lfoGain.gain.evaluateAt(4.3)).toBeCloseTo(120, 6);
      expect(ctx.violations).toEqual([]);

      audio.dispose();
    }
  });

  it('softens (or skips) guqin harmonics under reducedStimulus and clamps guqin LP filter at low sampleRate', () => {
    vi.useFakeTimers();

    // Compare normal vs calm guqin harmonic at 44100Hz
    const normalCtx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate: 44100 });
    const normalAudio = new NightcodexAudio({
      createContext: () => normalCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(normalAudio.unlock()).toBe(true);
    expect(normalAudio.startAmbience('normal')).toBe(true);

    const nGainIdx = normalCtx.gains.length;
    const nFilterIdx = normalCtx.biquadFilters.length;
    vi.advanceTimersToNextTimer();
    const normalGuqinGains = normalCtx.gains.slice(nGainIdx);
    const normalGuqinFilter = requireDefined(normalCtx.biquadFilters[nFilterIdx], 'normal guqin lp');
    const normalCombinedPeak = normalGuqinGains.reduce((sum, g) => sum + g.gain.maxWrittenValue(), 0);
    expect(normalCombinedPeak).toBeCloseTo(0.05, 4);
    expect(normalGuqinFilter.frequency.evaluateAt(1.0)).toBeCloseTo(1800, 4);
    normalAudio.dispose();

    // Calm mode guqin harmonic (isolated timers after normalAudio.dispose())
    const calmCtx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate: 44100 });
    const calmAudio = new NightcodexAudio({
      createContext: () => calmCtx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(calmAudio.unlock()).toBe(true);
    expect(calmAudio.startAmbience('normal')).toBe(true);

    const cOscIdx = calmCtx.oscillators.length;
    const cGainIdx = calmCtx.gains.length;
    const cFilterIdx = calmCtx.biquadFilters.length;
    vi.advanceTimersToNextTimer();

    const calmGuqinOscs = calmCtx.oscillators.slice(cOscIdx);
    const calmGuqinGains = calmCtx.gains.slice(cGainIdx);
    const calmGuqinFilters = calmCtx.biquadFilters.slice(cFilterIdx);

    if (calmGuqinOscs.length > 0) {
      // Softened voice: strictly lower combined peak (< 55% of normal) AND strictly lower LP cutoff
      const calmCombinedPeak = calmGuqinGains.reduce((sum, g) => sum + g.gain.maxWrittenValue(), 0);
      expect(calmCombinedPeak).toBeGreaterThan(0);
      expect(calmCombinedPeak).toBeLessThan(normalCombinedPeak * 0.55);
      const calmLp = requireDefined(calmGuqinFilters[0], 'calm guqin lp');
      expect(calmLp.frequency.evaluateAt(1.0)).toBeLessThan(1800);
    }
    calmAudio.dispose();

    // Low sampleRate (3000Hz) guqin LP must be strictly <= 3000 * 0.45 = 1350Hz
    const lowSrCtx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate: 3000 });
    const lowSrAudio = new NightcodexAudio({
      createContext: () => lowSrCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(lowSrAudio.unlock()).toBe(true);
    expect(lowSrAudio.startAmbience('normal')).toBe(true);
    const lowFilterBefore = lowSrCtx.biquadFilters.length;
    vi.advanceTimersToNextTimer();
    expect(lowSrCtx.biquadFilters.length).toBeGreaterThan(lowFilterBefore);
    const nyqCap = 3000 * 0.45;
    for (const f of lowSrCtx.biquadFilters) {
      for (const hz of f.frequency.writtenValues) {
        expect(hz).toBeGreaterThan(0);
        expect(hz).toBeLessThanOrEqual(nyqCap);
      }
    }
    expect(lowSrCtx.violations).toEqual([]);
    lowSrAudio.dispose();
  });
});

// =============================================================================
// 2. [cd71-7][P1] All BiquadFilterNode.frequency writes clamped via clampFilterHz
// =============================================================================

describe('[cd71-7][P1] Every BiquadFilterNode.frequency write stays <= sampleRate * 0.45 across low sample rates', () => {
  const ALL_CUES: readonly SfxCueId[] = [
    'footstep',
    'ui-click',
    'hit-light',
    'hit-heavy',
    'hit-crit',
    'shield-break',
    'weakness-add',
    'heal',
    'unit-swap',
    'unit-defeat',
    'bind-cast',
    'bind-success',
    'bind-fail',
    'boss-gong',
    'card-flip',
    'unlock-chime',
  ];
  const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
  const LOW_SAMPLE_RATES = [3000, 4800, 8000, 16000] as const;

  it('clamps every BiquadFilterNode frequency write across all cues, clan payoffs, elemental calmLp, level-up, secret reveal, and ambience at 3k/4.8k/8k/16kHz', () => {
    vi.useFakeTimers();

    for (const sampleRate of LOW_SAMPLE_RATES) {
      const nyqCap = Math.min(18000, sampleRate * 0.45);

      for (const reducedStimulus of [false, true]) {
        const ctx = new StrictMockAudioContext({
          initialTimeSec: 1.0,
          sampleRate,
        });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus,
        });
        expect(audio.unlock()).toBe(true);

        // Ambience bed + guqin harmonic
        expect(audio.startAmbience('normal')).toBe(true);
        vi.advanceTimersToNextTimer();
        ctx.advanceTime(1.0);

        // Every SfxCueId (test metal = highest filter bias 1.1x and earth = lowest 0.89x)
        for (const cue of ALL_CUES) {
          for (const element of ['metal', 'earth'] as const) {
            ctx.advanceTime(0.4);
            expect(
              audio.playCue(cue, {
                element,
                ...(cue === 'ui-click' ? { variant: 'confirm' as const } : {}),
              }),
              `cue=${cue} element=${element} sr=${sampleRate} calm=${reducedStimulus}`,
            ).toBe(true);
          }
        }

        // All 4 clan payoff battle events (echo, ember, corrode, seal)
        const clanEvents = [
          { kind: 'echo_discharge' as const, effectiveness: null, value: 8 },
          { kind: 'ember_recoil' as const, effectiveness: null, value: 6 },
          { kind: 'corrode_tick' as const, effectiveness: null, value: 5 },
          { kind: 'weakness_add' as const, effectiveness: null, value: 1, label: '印·破' },
        ];
        for (const ev of clanEvents) {
          ctx.advanceTime(0.4);
          expect(audio.playBattleEvent(ev, 'metal')).toBe(true);
        }

        // Elemental combat SFX across all 5 elements (specifically exercises calmLp in reducedStimulus)
        for (const element of ALL_ELEMENTS) {
          ctx.advanceTime(0.4);
          expect(
            audio.playElementalCombatSfx({
              element,
              tier: 'heavy',
              relation: 'neutral',
            }),
          ).toBe(true);
        }

        // Level-up fanfare & secret reveal SFX
        ctx.advanceTime(0.5);
        expect(audio.playLevelUpCue()).toBe(true);
        ctx.advanceTime(0.5);
        expect(audio.playSecretRevealSfx()).toBe(true);

        expect(ctx.violations).toEqual([]);
        expect(ctx.biquadFilters.length).toBeGreaterThan(20);

        for (let i = 0; i < ctx.biquadFilters.length; i++) {
          const filter = requireDefined(ctx.biquadFilters[i], `filter[${i}]`);
          expect(
            filter.frequency.writtenValues.length,
            `sr=${sampleRate} calm=${reducedStimulus} filter[${i}] must receive frequency writes`,
          ).toBeGreaterThan(0);
          for (const hz of filter.frequency.writtenValues) {
            expect(Number.isFinite(hz)).toBe(true);
            expect(hz).toBeGreaterThan(0);
            expect(
              hz,
              `sr=${sampleRate} calm=${reducedStimulus} filter[${i}] (${filter.type}) wrote ${hz}Hz > nyqCap ${nyqCap}Hz`,
            ).toBeLessThanOrEqual(nyqCap + 1e-6);
          }
        }

        audio.dispose();
      }
    }
  });
});

// =============================================================================
// 3. [cd71-8][P2] Cross-cue onset micro-stagger for hit-light
// =============================================================================

describe('[cd71-8][P2] Cross-cue onset micro-stagger for hit-light preserving 45ms frozen-clock throttle', () => {
  it('micro-staggers hit-light >= 20ms when triggered simultaneously with weakness-add or unit-defeat', () => {
    for (const precedingCue of ['weakness-add', 'unit-defeat'] as const) {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = captureVoice(ctx, () => audio.playCue(precedingCue, { element: 'metal' }));
      const second = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'metal' }));

      expect(first.played).toBe(true);
      expect(second.played).toBe(true);

      const tFirst = earliestStartTime(first.sources);
      const tHitLight = earliestStartTime(second.sources);

      expect(tFirst).toBeCloseTo(5.0, 6);
      expect(
        tHitLight - tFirst,
        `hit-light after simultaneous ${precedingCue} must micro-stagger >= 20ms`,
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tHitLight - tFirst).toBeLessThanOrEqual(0.03);
      expect(ctx.violations).toEqual([]);
      audio.dispose();
    }
  });

  it('records hit-light onset in combatOnsetTimesSec so simultaneous follow-up weakness-add / unit-defeat also micro-stagger', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const hitLight = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'fire' }));
    const weakness = captureVoice(ctx, () => audio.playCue('weakness-add', { element: 'fire' }));
    const defeat = captureVoice(ctx, () => audio.playCue('unit-defeat'));

    expect(hitLight.played).toBe(true);
    expect(weakness.played).toBe(true);
    expect(defeat.played).toBe(true);

    const tHit = earliestStartTime(hitLight.sources);
    const tWeak = earliestStartTime(weakness.sources);
    const tDefeat = earliestStartTime(defeat.sources);

    expect(tHit).toBeCloseTo(5.0, 6);
    expect(tWeak - tHit).toBeGreaterThanOrEqual(0.02 - 1e-6);
    expect(tDefeat - tWeak).toBeGreaterThanOrEqual(0.02 - 1e-6);
    audio.dispose();
  });

  it('keeps uncontended hit-light unshifted, respects the 0.85s delay horizon, and preserves 45ms frozen-clock throttling', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 8.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Uncontended single hit-light plays with exact zero shift
    const solo = captureVoice(ctx, () => audio.playCue('hit-light', { delaySec: 0.1 }));
    expect(solo.played).toBe(true);
    expect(earliestStartTime(solo.sources)).toBeCloseTo(8.1, 6);

    // Horizon boundary collision: weakness-add at delaySec=0.85 + hit-light at delaySec=0.85
    ctx.advanceTime(1.0); // t = 9.0
    const horizonWeak = captureVoice(ctx, () => audio.playCue('weakness-add', { delaySec: 0.85 }));
    const horizonHit = captureVoice(ctx, () => audio.playCue('hit-light', { delaySec: 0.85 }));
    expect(horizonWeak.played).toBe(true);
    expect(horizonHit.played).toBe(true);
    expect(earliestStartTime(horizonHit.sources)).toBeLessThanOrEqual(9.85 + 1e-6);
    const soloPeak = solo.gains.reduce((sum, g) => sum + g.gain.maxWrittenValue(), 0);
    const horizonPeak = horizonHit.gains.reduce((sum, g) => sum + g.gain.maxWrittenValue(), 0);
    expect(horizonPeak).toBeCloseTo(soloPeak * 0.7, 4);

    // Frozen-clock 45ms throttle contract (mirroring locked quality-audit-fixes contract)
    let fakeWall = 50_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeWall);
    try {
      ctx.currentTime = 0.0;
      expect([0, 0.055, 0.11].map((d) => audio.playCue('hit-light', { delaySec: d }))).toEqual([
        true,
        true,
        true,
      ]);
      fakeWall = 50_020;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(false);
      fakeWall = 50_200;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }

    audio.dispose();
  });
});

// =============================================================================
// 4. [cd71-9a][P2] Explicit stopAllSfx() lifecycle teardown API
// =============================================================================

describe('[cd71-9a][P2] Explicit stopAllSfx() lifecycle teardown API', () => {
  it('immediately stops and disconnects all active SFX & secret-reveal voices while keeping persistent ambience running', () => {
    vi.useFakeTimers();
    const ctx = new StrictMockAudioContext({ initialTimeSec: 3.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Start persistent ambience
    expect(audio.startAmbience('normal')).toBe(true);
    const { ambienceGain } = ctx.getBusNodes();
    const ambNoise = requireDefined(ctx.bufferSources[0], 'amb noiseSource');
    const ambLfo = requireDefined(ctx.oscillators[0], 'amb lfo');
    const ambFilter = requireDefined(ctx.biquadFilters[0], 'amb filter');
    const ambGains = ctx.gains.slice(3);
    const ambLfoGain = requireDefined(
      ambGains.find((g) => g.activeConnections.has(ambFilter.frequency)),
      'amb lfoGain',
    );
    const ambBedGain = requireDefined(
      ambGains.find((g) => g.activeConnections.has(ambienceGain)),
      'amb bedGain',
    );

    // Spawn multiple overlapping & delayed SFX voices + secret reveal
    const gong = captureVoice(ctx, () => audio.playCue('boss-gong', { delaySec: 0.25 }));
    const elem = captureVoice(ctx, () =>
      audio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate', relation: 'advantage', delaySec: 0.3 }),
    );
    const levelUp = captureVoice(ctx, () => audio.playLevelUpCue(0.35));
    const secret = captureVoice(ctx, () => audio.playSecretRevealSfx({ delaySec: 0.4 }));

    expect(gong.played).toBe(true);
    expect(elem.played).toBe(true);
    expect(levelUp.played).toBe(true);
    expect(secret.played).toBe(true);

    const sfxVoices = [gong, elem, levelUp, secret];
    const stopCountsBefore = new Map<MockScheduledSource, number>();
    for (const v of sfxVoices) {
      for (const s of v.sources) {
        stopCountsBefore.set(s, s.stopCallCount);
      }
    }

    // Act: explicit SFX teardown
    audio.stopAllSfx();

    // Every SFX source must have been stopped immediately with onended cleared, and every SFX node disconnected
    for (const v of sfxVoices) {
      for (const s of v.sources) {
        expect(s.stopCallCount).toBeGreaterThan(stopCountsBefore.get(s) ?? 0);
        expect(s.onended).toBeNull();
      }
      for (const n of v.nodes) {
        expect(n.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(n.activeConnections.size).toBe(0);
      }
    }

    // Persistent ambience MUST remain alive and undisturbed
    expect(audio.isAmbienceRunning()).toBe(true);
    expect(ambNoise.stopCallCount).toBe(0);
    expect(ambLfo.stopCallCount).toBe(0);
    expect(ambNoise.activeConnections.has(ambFilter)).toBe(true);
    expect(ambFilter.activeConnections.has(ambBedGain)).toBe(true);
    expect(ambBedGain.activeConnections.has(ambienceGain)).toBe(true);
    expect(ambLfo.activeConnections.has(ambLfoGain)).toBe(true);
    expect(ambLfoGain.activeConnections.has(ambFilter.frequency)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    // Ambience guqin timer still fires cleanly after stopAllSfx()
    const oscCountBeforeGuqin = ctx.oscillators.length;
    vi.advanceTimersToNextTimer();
    expect(ctx.oscillators.length).toBeGreaterThan(oscCountBeforeGuqin);

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('clears transient onset, anti-stack, throttle, secret-reveal, and ambience ducking lookahead state', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = ctx.getBusNodes();

    // 1. Trigger a delayed boss-gong duck (would duck ambience at t=10.4 -> trough 0.125 at 10.6)
    //    plus immediate unit-defeat duck (ducking now at 10.0)
    expect(audio.playCue('unit-defeat')).toBe(true);
    expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(true);

    // 2. Saturate hit-heavy anti-stack window (cap=3) and trigger secret reveal + throttled ui-click
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(false); // capped before stopAllSfx
    expect(audio.playSecretRevealSfx()).toBe(true);
    expect(audio.playSecretRevealSfx()).toBe(false); // spam-gated before stopAllSfx
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(false); // throttled before stopAllSfx

    ctx.advanceTime(0.05); // t = 10.05 (mid-duck)
    audio.stopAllSfx();

    // Ambience gain must recover cleanly to baseline (0.25) with ZERO future ghost duck at t = 10.6
    expect(ambienceGain.gain.evaluateAt(10.1)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 5);
    expect(ambienceGain.gain.evaluateAt(10.6)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 5);

    // All transient queues cleared: immediate ui-click, hit-heavy (unshifted!), and secret-reveal all succeed cleanly
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    const freshHeavy = captureVoice(ctx, () => audio.playCue('hit-heavy', { element: 'metal' }));
    expect(freshHeavy.played).toBe(true);
    expect(earliestStartTime(freshHeavy.sources)).toBeCloseTo(10.05, 6);
    expect(audio.playSecretRevealSfx()).toBe(true);

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('is completely safe and idempotent when called before unlock, repeatedly, on closed context, or after dispose', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });

    // Before unlock (ctx === null)
    expect(() => audio.stopAllSfx()).not.toThrow();
    expect(() => audio.stopAllSfx()).not.toThrow();

    expect(audio.unlock()).toBe(true);
    expect(audio.playCue('hit-crit')).toBe(true);

    // Repeated calls on active context
    expect(() => audio.stopAllSfx()).not.toThrow();
    expect(() => audio.stopAllSfx()).not.toThrow();
    expect(() => audio.stopAllSfx()).not.toThrow();

    // Remains usable after stopAllSfx()
    expect(audio.isUnlocked()).toBe(true);
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);

    // Closed context before dispose
    ctx.state = 'closed';
    expect(() => audio.stopAllSfx()).not.toThrow();

    // After dispose
    audio.dispose();
    expect(() => audio.stopAllSfx()).not.toThrow();
    expect(ctx.violations).toEqual([]);
  });
});
