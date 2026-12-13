import { describe, expect, it } from 'vitest';
import {
  CombatBurstLimiter,
  DEFAULT_COMBAT_BURST_LIMITER_CONFIG,
} from '../src/audio/elementSfx';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (strict types, tracks live nodes & peaks)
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

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly cancelAndHoldAtTime: (cancelTime: number) => MockAudioParam;

  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(name: string, defaultValue: number, getCurrentTime: () => number) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;

    this.cancelAndHoldAtTime = (cancelTime: number): MockAudioParam => {
      if (!Number.isFinite(cancelTime) || cancelTime < 0) {
        throw new RangeError(`Invalid cancelAndHoldAtTime(${cancelTime}) on ${this.name}`);
      }
      const held = this.evaluateAt(cancelTime);
      const hasEventAtCancelTime = this.schedule.some((pt) => pt.time === cancelTime);
      const nextEvent = this.schedule.find((pt) => pt.time > cancelTime);
      const spansRamp =
        !hasEventAtCancelTime &&
        nextEvent !== undefined &&
        (nextEvent.kind === 'linear' || nextEvent.kind === 'exp');
      this.schedule = this.schedule.filter(
        (pt) =>
          pt.time < cancelTime ||
          (pt.time === cancelTime && (pt.kind === 'linear' || pt.kind === 'exp')),
      );
      if (spansRamp && nextEvent !== undefined) {
        this.insertPoint({ kind: nextEvent.kind, value: held, time: cancelTime });
      }
      this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
      return this;
    };
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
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
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    const prevValue = this.getPrecedingValueBefore(endTime);
    if (prevValue <= 0) {
      throw new RangeError(
        `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires positive preceding value, got ${prevValue}`,
      );
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      throw new RangeError(`Invalid cancelScheduledValues(${cancelTime}) on ${this.name}`);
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
        if (point.time <= prevTime) {
          return point.value;
        }
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp') {
        if (point.time <= prevTime || prevValue <= 0 || point.value <= 0) {
          return point.value;
        }
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }
      return prevValue;
    }

    return prevValue;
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

type ConnectionTarget = MockAudioNode | MockAudioParam;
type MockNodeKind =
  | 'destination'
  | 'gain'
  | 'compressor'
  | 'biquadFilter'
  | 'oscillator'
  | 'bufferSource';

class MockAudioNode {
  public readonly nodeKind: MockNodeKind;
  public readonly activeConnections = new Set<ConnectionTarget>();
  public readonly connectionHistory: ConnectionTarget[] = [];
  public disconnectCount = 0;
  private readonly onDisconnect: (() => void) | undefined;

  constructor(nodeKind: MockNodeKind, onDisconnect?: () => void) {
    this.nodeKind = nodeKind;
    this.onDisconnect = onDisconnect;
  }

  public connect<T extends ConnectionTarget>(destination: T): T {
    this.activeConnections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
    this.onDisconnect?.();
  }
}

class MockDestinationNode extends MockAudioNode {
  constructor() {
    super('destination');
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number, onDisconnect: () => void) {
    super('gain', onDisconnect);
    this.gain = new MockAudioParam('gain', 1, getCurrentTime);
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

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;

  constructor(getCurrentTime: () => number, onDisconnect: () => void) {
    super('biquadFilter', onDisconnect);
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  readonly ended: boolean;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public ended = false;

  private readonly getCurrentTime: () => number;
  private readonly onStartHook: (src: MockScheduledSource) => void;
  private readonly onStopHook: (src: MockScheduledSource) => void;

  constructor(
    getCurrentTime: () => number,
    onDisconnect: () => void,
    onStartHook: (src: MockScheduledSource) => void,
    onStopHook: (src: MockScheduledSource) => void,
  ) {
    super('oscillator', onDisconnect);
    this.getCurrentTime = getCurrentTime;
    this.onStartHook = onStartHook;
    this.onStopHook = onStopHook;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime);
  }

  public start(when = 0): void {
    if (this.started || !Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator start(${when})`);
    }
    this.started = true;
    this.startTime = when;
    this.onStartHook(this);
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockOscillatorNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.onStopHook(this);
    }
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    this.onStopHook(this);
    const handler = this.onended;
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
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
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (data === undefined) {
      throw new RangeError(`Channel ${channel} out of bounds`);
    }
    return data;
  }
}

class MockAudioBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  public ended = false;

  private readonly getCurrentTime: () => number;
  private readonly onStartHook: (src: MockScheduledSource) => void;
  private readonly onStopHook: (src: MockScheduledSource) => void;

  constructor(
    getCurrentTime: () => number,
    onDisconnect: () => void,
    onStartHook: (src: MockScheduledSource) => void,
    onStopHook: (src: MockScheduledSource) => void,
  ) {
    super('bufferSource', onDisconnect);
    this.getCurrentTime = getCurrentTime;
    this.onStartHook = onStartHook;
    this.onStopHook = onStopHook;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    if (this.started || !Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start(${when})`);
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
    this.onStartHook(this);
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.onStopHook(this);
    }
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    this.onStopHook(this);
    const handler = this.onended;
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

interface BusNodes {
  readonly sfxGain: MockGainNode;
  readonly ambienceGain: MockGainNode;
  readonly masterGain: MockGainNode;
  readonly compressor: MockDynamicsCompressorNode;
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 44100;
  public readonly destination = new MockDestinationNode();

  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly liveNodes = new Set<MockAudioNode>();
  public readonly runningSources = new Set<MockScheduledSource>();

  constructor(initialTimeSec = 2.0) {
    this.currentTime = initialTimeSec;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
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

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.gains.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.compressors.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
    );
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
      (src) => {
        this.runningSources.add(src);
      },
      (src) => {
        this.runningSources.delete(src);
      },
    );
    this.oscillators.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): MockAudioBuffer {
    return new MockAudioBuffer(numberOfChannels, length, sampleRate);
  }

  public createBufferSource(): MockAudioBufferSourceNode {
    const node = new MockAudioBufferSourceNode(
      () => this.currentTime,
      () => {
        this.liveNodes.delete(node);
      },
      (src) => {
        this.runningSources.add(src);
      },
      (src) => {
        this.runningSources.delete(src);
      },
    );
    this.bufferSources.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public getBusNodes(): BusNodes {
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterGain = requireDefined(
      this.gains.find((g) => g.connectionHistory.includes(compressor)),
      'masterGain',
    );
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    expect(busFeeders).toHaveLength(2);
    const sfxGain = requireDefined(busFeeders[0], 'sfxGain');
    const ambienceGain = requireDefined(busFeeders[1], 'ambienceGain');
    return { sfxGain, ambienceGain, masterGain, compressor };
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
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly earliestStart: number | null;
  readonly peakIntoSfx: number;
  readonly maxScheduledGain: number;
}

function maxScheduledGainPeak(gains: readonly MockGainNode[]): number {
  let maxVal = 0;
  for (const g of gains) {
    for (const ev of g.gain.events) {
      if (ev.value !== null && ev.value > maxVal) {
        maxVal = ev.value;
      }
    }
  }
  return maxVal;
}

function collectSourceGainChainsToTarget(
  source: MockScheduledSource,
  target: MockAudioNode,
): readonly (readonly MockGainNode[])[] {
  const chains: MockGainNode[][] = [];
  const walk = (node: MockAudioNode, gains: MockGainNode[], visited: Set<MockAudioNode>): void => {
    if (node === target) {
      chains.push([...gains]);
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    const nextGains = node instanceof MockGainNode ? [...gains, node] : gains;
    for (const next of node.connectionHistory) {
      if (next instanceof MockAudioNode) {
        walk(next, nextGains, visited);
      }
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockAudioNode>());
  return chains;
}

function measurePeakIntoTarget(
  sources: readonly MockScheduledSource[],
  target: MockAudioNode,
): number {
  if (sources.length === 0) {
    return 0;
  }
  interface Branch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }
  const branches: Branch[] = [];
  const times = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const src of sources) {
    const start = src.startTime ?? 0;
    const end =
      src instanceof MockAudioBufferSourceNode
        ? start + (src.startDuration ?? 0)
        : (src.stopTime ?? start);
    if (end <= start) {
      continue;
    }
    minStart = Math.min(minStart, start);
    maxEnd = Math.max(maxEnd, end);
    for (const gains of collectSourceGainChainsToTarget(src, target)) {
      branches.push({ start, end, gains });
      times.add(start);
      for (const g of gains) {
        for (const ev of g.gain.events) {
          times.add(ev.time);
        }
      }
    }
  }
  if (branches.length === 0 || !Number.isFinite(minStart)) {
    return 0;
  }
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.002) {
    times.add(t);
  }
  let peak = 0;
  for (const t of times) {
    let sum = 0;
    for (const b of branches) {
      if (t < b.start - 1e-9 || t > b.end + 1e-9) {
        continue;
      }
      let branchGain = 1.0;
      for (const g of b.gains) {
        branchGain *= g.gain.evaluateAt(t);
      }
      sum += branchGain;
    }
    if (sum > peak) {
      peak = sum;
    }
  }
  return peak;
}

function captureVoice(ctx: MockAudioContext, invoke: () => boolean): CapturedVoice {
  const { sfxGain } = ctx.getBusNodes();
  const baseGains = ctx.gains.length;
  const baseOscs = ctx.oscillators.length;
  const baseBufs = ctx.bufferSources.length;

  const played = invoke();
  const gains = ctx.gains.slice(baseGains);
  const sources: MockScheduledSource[] = [
    ...ctx.oscillators.slice(baseOscs),
    ...ctx.bufferSources.slice(baseBufs),
  ];
  const earliestStart =
    sources.length > 0
      ? Math.min(...sources.map((s) => requireDefined(s.startTime, 'source startTime')))
      : null;
  const peakIntoSfx = measurePeakIntoTarget(sources, sfxGain);
  const maxScheduledGain = maxScheduledGainPeak(gains);

  return { played, gains, sources, earliestStart, peakIntoSfx, maxScheduledGain };
}

function createUnlockedAudio(initialTimeSec = 2.0): {
  readonly ctx: MockAudioContext;
  readonly audio: NightcodexAudio;
} {
  const ctx = new MockAudioContext(initialTimeSec);
  const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
  expect(audio.unlock()).toBe(true);
  return { ctx, audio };
}

function measureSoloBaseline(
  invoke: (audio: NightcodexAudio) => boolean,
  initialTimeSec = 2.0,
): { readonly peakIntoSfx: number; readonly maxScheduledGain: number } {
  const { ctx, audio } = createUnlockedAudio(initialTimeSec);
  const solo = captureVoice(ctx, () => invoke(audio));
  expect(solo.played).toBe(true);
  const result = {
    peakIntoSfx: solo.peakIntoSfx,
    maxScheduledGain: solo.maxScheduledGain,
  };
  audio.dispose();
  return result;
}

const MIN_HIGH_BURST_GAIN_SCALE = 0.28;
const MIN_BURST_GAIN_SCALE = 0.45;
/** Linear amplitude equivalent of master bus compressor threshold (-12 dBFS). */
const MASTER_COMPRESSOR_THRESHOLD_LINEAR = Math.pow(10, -12 / 20);

// =============================================================================
// R44-5 [P1] — CombatBurstLimiter Priority-Consistent Pressure Under High Bursts
// =============================================================================

describe('[R44-5][P1] CombatBurstLimiter applies concurrentHigh burst pressure to follow-up normal voices', () => {
  describe('1. Mixed [H, H, N, N] burst windows — zero priority inversion & tightened 4-track gain sum', () => {
    it('attenuates normal follow-ups strictly below concurrent high hits for distinct [H, H, N, N] and caps 4-track gain sum <= 2.35', () => {
      const limiter = new CombatBurstLimiter();
      const h1 = limiter.tryAcquire('fire', 1.0, 'high');
      const h2 = limiter.tryAcquire('metal', 1.015, 'high');
      const n3 = limiter.tryAcquire('wood', 1.03, 'normal');
      const n4 = limiter.tryAcquire('water', 1.045, 'normal');

      expect(h1).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });
      expect(h2.allowed).toBe(true);
      expect(n3.allowed).toBe(true);
      expect(n4.allowed).toBe(true);

      // Exact canonical high-burst curve: H2 faces 1 high (0.75 + 1.65 = 2.40),
      // N3 faces 2 total + 2 high (1.50 + 3.30 = 4.80), N4 faces 3 total + 2 high (2.25 + 3.30 = 5.55).
      expect(h2.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65), 6);
      expect(n3.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65), 6);
      expect(n4.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 2 * 1.65), 6);

      // Zero priority inversion: routine follow-ups are strictly quieter than the prior high hit
      expect(n3.gainScale).toBeLessThan(h2.gainScale);
      expect(n4.gainScale).toBeLessThan(n3.gainScale);
      expect(n4.gainScale).toBeLessThan(h2.gainScale);

      // Safe positive audible floor (never muted)
      expect(n3.gainScale).toBeGreaterThanOrEqual(MIN_HIGH_BURST_GAIN_SCALE);
      expect(n4.gainScale).toBeGreaterThanOrEqual(MIN_HIGH_BURST_GAIN_SCALE);

      // Tightened 4-track gain sum protects master bus compressor headroom (was 2.7295 before fix)
      const totalGainSum = h1.gainScale + h2.gainScale + n3.gainScale + n4.gainScale;
      expect(totalGainSum).toBeLessThanOrEqual(2.35);

      // Detune progression remains deterministic and intact
      expect(h2.pitchDetuneRatio).toBeCloseTo(1.014, 6);
      expect(n3.pitchDetuneRatio).toBeCloseTo(0.986, 6);
      expect(n4.pitchDetuneRatio).toBeCloseTo(1.021, 6);
    });

    it('eliminates +25.6% priority inversion on same-element [H(fire), H(fire), N(wood), N(water)]', () => {
      const limiter = new CombatBurstLimiter();
      const h1 = limiter.tryAcquire('fire', 2.0, 'high');
      const h2 = limiter.tryAcquire('fire', 2.01, 'high');
      const n3 = limiter.tryAcquire('wood', 2.02, 'normal');
      const n4 = limiter.tryAcquire('water', 2.03, 'normal');

      expect(h1.allowed).toBe(true);
      expect(h2.allowed).toBe(true);
      expect(n3.allowed).toBe(true);
      expect(n4.allowed).toBe(true);

      expect(h2.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65 + 0.55), 6);
      expect(n3.gainScale).toBeLessThan(h2.gainScale);
      expect(n4.gainScale).toBeLessThan(n3.gainScale);
      expect(n4.gainScale).toBeGreaterThanOrEqual(MIN_HIGH_BURST_GAIN_SCALE);

      const totalGainSum = h1.gainScale + h2.gainScale + n3.gainScale + n4.gainScale;
      expect(totalGainSum).toBeLessThanOrEqual(2.35);
    });

    it('applies same-element harmonic penalty when follow-up normals share elements with active highs [H(fire), H(metal), N(fire), N(metal)]', () => {
      const limiter = new CombatBurstLimiter();
      const h1 = limiter.tryAcquire('fire', 3.0, 'high');
      const h2 = limiter.tryAcquire('metal', 3.01, 'high');
      const n3 = limiter.tryAcquire('fire', 3.02, 'normal');
      const n4 = limiter.tryAcquire('metal', 3.03, 'normal');

      expect(h1.allowed && h2.allowed && n3.allowed && n4.allowed).toBe(true);
      expect(n3.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65 + 0.55), 6);
      expect(n4.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 2 * 1.65 + 0.55), 6);
      expect(n3.gainScale).toBeLessThan(h2.gainScale);
      expect(n4.gainScale).toBeLessThan(n3.gainScale);
      expect(n4.gainScale).toBeGreaterThanOrEqual(MIN_HIGH_BURST_GAIN_SCALE);

      const totalGainSum = h1.gainScale + h2.gainScale + n3.gainScale + n4.gainScale;
      expect(totalGainSum).toBeLessThanOrEqual(2.35);
    });
  });

  describe('2. [H, N], [H, H, N] (same & distinct element), interleaved [N, N, H, N], and floor clamps', () => {
    it('gives 2nd-slot normal after high >= same-slot high burst pressure in both distinct [H, N] and same-element [H(fire), N(fire)]', () => {
      // Distinct [H(fire), N(metal)] vs [H(fire), H(metal)]
      const refDistinct = new CombatBurstLimiter();
      refDistinct.tryAcquire('fire', 1.0, 'high');
      const refH2 = refDistinct.tryAcquire('metal', 1.01, 'high');

      const mixedDistinct = new CombatBurstLimiter();
      const mh1 = mixedDistinct.tryAcquire('fire', 1.0, 'high');
      const mn2 = mixedDistinct.tryAcquire('metal', 1.01, 'normal');

      expect(mh1.gainScale).toBe(1);
      expect(mn2.allowed).toBe(true);
      expect(mn2.gainScale).toBeLessThanOrEqual(refH2.gainScale + 1e-9);
      expect(mn2.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65), 6);

      // Same-element [H(fire), N(fire)] vs [H(fire), H(fire)]
      const refSame = new CombatBurstLimiter();
      refSame.tryAcquire('fire', 1.0, 'high');
      const refSameH2 = refSame.tryAcquire('fire', 1.01, 'high');

      const mixedSame = new CombatBurstLimiter();
      mixedSame.tryAcquire('fire', 1.0, 'high');
      const mn2Same = mixedSame.tryAcquire('fire', 1.01, 'normal');

      expect(mn2Same.allowed).toBe(true);
      expect(mn2Same.gainScale).toBeLessThanOrEqual(refSameH2.gainScale + 1e-9);
      expect(mn2Same.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65 + 0.55), 6);
      expect(mn2Same.gainScale).toBeLessThan(mn2.gainScale);
    });

    it('handles same-element [H(fire), H(fire), N(fire)] across default cap (normal rejected, high +1 override survives) and custom cap (normal strictly < H2)', () => {
      // Default config (maxSameElementInWindow = 2): 3rd same-element normal is blocked while 3rd high overrides
      const defaultLimiter = new CombatBurstLimiter();
      const dh1 = defaultLimiter.tryAcquire('fire', 1.0, 'high');
      const dh2 = defaultLimiter.tryAcquire('fire', 1.01, 'high');
      const dn3Blocked = defaultLimiter.tryAcquire('fire', 1.02, 'normal');
      const dh3Override = defaultLimiter.tryAcquire('fire', 1.02, 'high');

      expect(dh1.allowed && dh2.allowed).toBe(true);
      expect(dn3Blocked).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });
      expect(dh3Override.allowed).toBe(true);
      expect(dh3Override.gainScale).toBeCloseTo(
        1 / Math.sqrt(1 + 2.5 * 0.75 + 2 * 1.65 + 0.55),
        6,
      );

      // Custom cap (maxSameElementInWindow = 3): 3rd same-element normal is allowed & ducks strictly below H2
      const expandedLimiter = new CombatBurstLimiter({
        windowSec: DEFAULT_COMBAT_BURST_LIMITER_CONFIG.windowSec,
        maxSameElementInWindow: 3,
        maxTotalCombatInWindow: 4,
      });
      const eh1 = expandedLimiter.tryAcquire('fire', 1.0, 'high');
      const eh2 = expandedLimiter.tryAcquire('fire', 1.01, 'high');
      const en3 = expandedLimiter.tryAcquire('fire', 1.02, 'normal');

      expect(eh1.allowed && eh2.allowed && en3.allowed).toBe(true);
      expect(en3.gainScale).toBeLessThan(eh2.gainScale);
      expect(en3.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2.5 * 0.75 + 2 * 1.65 + 0.55), 6);
      expect(en3.gainScale).toBeGreaterThanOrEqual(MIN_HIGH_BURST_GAIN_SCALE);
    });

    it('prevents inversion in interleaved [N(fire), N(fire), H(fire), N(metal)] and clamps safely at MIN_HIGH_BURST_GAIN_SCALE under dense floods', () => {
      const limiter = new CombatBurstLimiter();
      const n1 = limiter.tryAcquire('fire', 1.0, 'normal');
      const n2 = limiter.tryAcquire('fire', 1.01, 'normal');
      const h3 = limiter.tryAcquire('fire', 1.02, 'high');
      const n4 = limiter.tryAcquire('metal', 1.025, 'normal');

      expect(n1.allowed && n2.allowed && h3.allowed && n4.allowed).toBe(true);
      // Previously n4 (0.5547) was louder than h3 (0.5403); now n4 (0.4518) ducks cleanly below h3
      expect(n4.gainScale).toBeLessThan(h3.gainScale);
      expect(n4.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 1.65), 6);

      // Dense custom burst: normal under heavy high concurrency clamps safely to 0.28, never 0/NaN
      const dense = new CombatBurstLimiter({
        windowSec: 0.1,
        maxSameElementInWindow: 12,
        maxTotalCombatInWindow: 12,
      });
      for (let i = 0; i < 8; i++) {
        expect(dense.tryAcquire('fire', 5.0, 'high').allowed).toBe(true);
      }
      const nUnderFlood = dense.tryAcquire('metal', 5.01, 'normal');
      expect(nUnderFlood.allowed).toBe(true);
      expect(Number.isFinite(nUnderFlood.gainScale)).toBe(true);
      expect(nUnderFlood.gainScale).toBeCloseTo(MIN_HIGH_BURST_GAIN_SCALE, 6);
    });
  });

  describe('3. Zero regression on pure normal, pure high, rollback, pre-stagger parity, and window expiration', () => {
    it('keeps pure normal windows (concurrentHigh === 0) bit-identical with MIN_BURST_GAIN_SCALE = 0.45 floor', () => {
      const limiter = new CombatBurstLimiter();
      const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire'];
      const expected = [1, 1 / Math.sqrt(1.75), 1 / Math.sqrt(2.5), 1 / Math.sqrt(3.25)];

      for (let i = 0; i < elements.length; i++) {
        const el = requireDefined(elements[i], `element[${i}]`);
        const expScale = requireDefined(expected[i], `expected[${i}]`);
        const acq = limiter.tryAcquire(el, 1.0 + i * 0.01, 'normal');
        expect(acq.allowed).toBe(true);
        expect(acq.gainScale).toBeCloseTo(expScale, 6);
      }

      // Custom wide normal-only window still clamps strictly at 0.45 (not 0.28)
      const wideNormal = new CombatBurstLimiter({
        windowSec: 0.1,
        maxSameElementInWindow: 10,
        maxTotalCombatInWindow: 10,
      });
      let lastScale = 1;
      for (let i = 0; i < 10; i++) {
        const acq = wideNormal.tryAcquire('earth', 2.0, 'normal');
        expect(acq.allowed).toBe(true);
        expect(acq.gainScale).toBeGreaterThanOrEqual(MIN_BURST_GAIN_SCALE);
        lastScale = acq.gainScale;
      }
      expect(lastScale).toBeCloseTo(MIN_BURST_GAIN_SCALE, 6);
    });

    it('keeps pure high windows and high-after-normal override curve 100% unchanged', () => {
      // Pure distinct high [H, H, H, H]
      const distinctHigh = new CombatBurstLimiter();
      const dh1 = distinctHigh.tryAcquire('fire', 1.0, 'high');
      const dh2 = distinctHigh.tryAcquire('metal', 1.01, 'high');
      const dh3 = distinctHigh.tryAcquire('wood', 1.02, 'high');
      const dh4 = distinctHigh.tryAcquire('water', 1.03, 'high');
      expect(dh1.gainScale).toBe(1);
      expect(dh2.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65), 6);
      expect(dh3.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65), 6);
      expect(dh4.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 3 * 1.65), 6);

      // 5th-slot high after 4 distinct normals stays exact 0.5
      const afterNormals = new CombatBurstLimiter();
      afterNormals.tryAcquire('metal', 1.0, 'normal');
      afterNormals.tryAcquire('wood', 1.0, 'normal');
      afterNormals.tryAcquire('water', 1.0, 'normal');
      afterNormals.tryAcquire('fire', 1.0, 'normal');
      const h5 = afterNormals.tryAcquire('earth', 1.0, 'high');
      expect(h5.allowed).toBe(true);
      expect(h5.gainScale).toBeCloseTo(0.5, 6);
    });

    it('restores exact 1.0x gainScale & 1.0x detune after 85ms window expiration or rollbackLast, and tracks pre-stagger requestedSec', () => {
      const limiter = new CombatBurstLimiter();
      expect(limiter.tryAcquire('fire', 1.0, 'high').allowed).toBe(true);
      expect(limiter.tryAcquire('metal', 1.0, 'high').allowed).toBe(true);
      expect(limiter.tryAcquire('wood', 1.0, 'normal').gainScale).toBeCloseTo(
        1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65),
        6,
      );

      // At +84ms, still inside 85ms window -> pressured
      const inside = limiter.tryAcquire('water', 1.084, 'normal');
      expect(inside.allowed).toBe(true);
      expect(inside.gainScale).toBeLessThan(0.45);

      // At exact +85ms after the 1.0s high voices (while 1.084 water is still in window? Use fresh limiter for exact boundary):
      const boundary = new CombatBurstLimiter();
      expect(boundary.tryAcquire('fire', 1.0, 'high').allowed).toBe(true);
      expect(boundary.tryAcquire('metal', 1.0, 'high').allowed).toBe(true);
      const expired = boundary.tryAcquire('wood', 1.085, 'normal');
      expect(expired).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });

      // Rollback of a failed high voice removes high pressure completely
      const rollbackLimiter = new CombatBurstLimiter();
      expect(rollbackLimiter.tryAcquire('fire', 3.0, 'high').allowed).toBe(true);
      rollbackLimiter.rollbackLast('fire', 3.0);
      expect(rollbackLimiter.tryAcquire('wood', 3.01, 'normal')).toEqual({
        allowed: true,
        gainScale: 1,
        pitchDetuneRatio: 1,
      });

      // Micro-staggered normal voice whose scheduledSec slides past 85ms still sees same-beat high voices via requestedSec
      const staggerLimiter = new CombatBurstLimiter();
      expect(staggerLimiter.tryAcquire('fire', 2.0, 'high', 2.0, 2.0).allowed).toBe(true);
      expect(staggerLimiter.tryAcquire('metal', 2.022, 'high', 2.0, 2.0).allowed).toBe(true);
      const staggeredNormal = staggerLimiter.tryAcquire('wood', 2.09, 'normal', 2.0, 2.06);
      expect(staggeredNormal.allowed).toBe(true);
      expect(staggeredNormal.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65), 6);
    });
  });

  describe('4. End-to-End NightcodexAudio mixed [H, H, N, N] burst — no priority inversion & no -12 dBFS bus compressor pumping', () => {
    it('prevents normal heavy hits from overtaking concurrent high-priority hits and keeps combined peak below the -12 dBFS master compressor threshold', () => {
      // Measure clean uncontended solo baselines into sfxGain
      const soloH1Fire = measureSoloBaseline((audio) =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const soloH2FireLightCrit = measureSoloBaseline((audio) =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'light',
          relation: 'disadvantage',
          isCrit: true,
        }),
      );
      const soloN3WoodHeavy = measureSoloBaseline((audio) =>
        audio.playElementalCombatSfx({
          element: 'wood',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );
      const soloN4WaterHeavy = measureSoloBaseline((audio) =>
        audio.playElementalCombatSfx({
          element: 'water',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );

      // Scenario A: [H1(fire ult/adv/crit), H2(fire light/disadv/crit), N3(wood heavy), N4(water heavy)]
      // Before R44-5 fix, N3 (heavy neutral * 0.6325) was literally LOUDER in linear peak than H2 (light crit * 0.5032)!
      const { ctx: ctxA, audio: audioA } = createUnlockedAudio(2.0);
      const aH1 = captureVoice(ctxA, () =>
        audioA.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const aH2 = captureVoice(ctxA, () =>
        audioA.playElementalCombatSfx({
          element: 'fire',
          tier: 'light',
          relation: 'disadvantage',
          isCrit: true,
        }),
      );
      const aN3 = captureVoice(ctxA, () =>
        audioA.playElementalCombatSfx({
          element: 'wood',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );
      const aN4 = captureVoice(ctxA, () =>
        audioA.playElementalCombatSfx({
          element: 'water',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );

      expect(aH1.played && aH2.played && aN3.played && aN4.played).toBe(true);

      // Exact gainScale fidelity via per-node peak gain ratio (unaffected by MIN_EXP_GAIN tail floor curvature)
      const h1GainRatioA = aH1.maxScheduledGain / soloH1Fire.maxScheduledGain;
      const h2GainRatioA = aH2.maxScheduledGain / soloH2FireLightCrit.maxScheduledGain;
      const n3GainRatioA = aN3.maxScheduledGain / soloN3WoodHeavy.maxScheduledGain;
      const n4GainRatioA = aN4.maxScheduledGain / soloN4WaterHeavy.maxScheduledGain;

      expect(h1GainRatioA).toBeCloseTo(1.0, 6);
      expect(h2GainRatioA).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65 + 0.55), 5);
      expect(n3GainRatioA).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65), 5);
      expect(n4GainRatioA).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 2 * 1.65), 5);

      // Strict relative AND absolute priority preservation (normal heavy never overtakes concurrent high crit)
      expect(n3GainRatioA).toBeLessThan(h2GainRatioA);
      expect(n4GainRatioA).toBeLessThan(n3GainRatioA);
      expect(aN3.peakIntoSfx).toBeLessThan(aH2.peakIntoSfx);
      expect(aN4.peakIntoSfx).toBeLessThan(aH2.peakIntoSfx);

      // Combined 4-voice instantaneous peak entering master compressor stays below -12 dBFS (~0.2512)
      const busA = ctxA.getBusNodes();
      expect(busA.compressor.threshold.value).toBe(-12);
      const combinedPeakIntoSfxA = measurePeakIntoTarget(
        [...aH1.sources, ...aH2.sources, ...aN3.sources, ...aN4.sources],
        busA.sfxGain,
      );
      const combinedPeakIntoCompressorA =
        combinedPeakIntoSfxA * AUDIO_GAIN_DEFAULTS.sfx * AUDIO_GAIN_DEFAULTS.master;
      expect(combinedPeakIntoCompressorA).toBeLessThan(MASTER_COMPRESSOR_THRESHOLD_LINEAR);

      audioA.dispose();
      expect(ctxA.liveNodes.size).toBe(0);
      expect(ctxA.runningSources.size).toBe(0);

      // Scenario B: Worst-case 2 distinct high ultimates + 2 normal heavy follow-ups at the same beat
      const soloH2MetalUlt = measureSoloBaseline((audio) =>
        audio.playElementalCombatSfx({
          element: 'metal',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const { ctx: ctxB, audio: audioB } = createUnlockedAudio(4.0);
      const bH1 = captureVoice(ctxB, () =>
        audioB.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const bH2 = captureVoice(ctxB, () =>
        audioB.playElementalCombatSfx({
          element: 'metal',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const bN3 = captureVoice(ctxB, () =>
        audioB.playElementalCombatSfx({
          element: 'wood',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );
      const bN4 = captureVoice(ctxB, () =>
        audioB.playElementalCombatSfx({
          element: 'water',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );

      expect(bH1.played && bH2.played && bN3.played && bN4.played).toBe(true);

      const bH2Ratio = bH2.maxScheduledGain / soloH2MetalUlt.maxScheduledGain;
      const bN3Ratio = bN3.maxScheduledGain / soloN3WoodHeavy.maxScheduledGain;
      const bN4Ratio = bN4.maxScheduledGain / soloN4WaterHeavy.maxScheduledGain;

      expect(bH2Ratio).toBeCloseTo(1 / Math.sqrt(1 + 0.75 + 1.65), 5);
      expect(bN3Ratio).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 2 * 1.65), 5);
      expect(bN4Ratio).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75 + 2 * 1.65), 5);
      expect(bN3Ratio).toBeLessThan(bH2Ratio);
      expect(bN4Ratio).toBeLessThan(bN3Ratio);

      const busB = ctxB.getBusNodes();
      const combinedPeakIntoSfxB = measurePeakIntoTarget(
        [...bH1.sources, ...bH2.sources, ...bN3.sources, ...bN4.sources],
        busB.sfxGain,
      );
      const combinedPeakIntoCompressorB =
        combinedPeakIntoSfxB * AUDIO_GAIN_DEFAULTS.sfx * AUDIO_GAIN_DEFAULTS.master;
      expect(combinedPeakIntoCompressorB).toBeLessThan(MASTER_COMPRESSOR_THRESHOLD_LINEAR);

      audioB.dispose();
      expect(ctxB.liveNodes.size).toBe(0);
      expect(ctxB.runningSources.size).toBe(0);
    });
  });
});
