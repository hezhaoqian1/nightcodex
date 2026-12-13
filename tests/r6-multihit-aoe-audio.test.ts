import { describe, expect, it } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/synth';
import { buildElementalCombatVoice } from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Deterministic WebAudio Test Harness (matches fx-element-audio.test.ts)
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
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];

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

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      throw new RangeError(`Invalid cancelAndHoldAtTime(${cancelTime}) on ${this.name}`);
    }
    const held = this.evaluateAt(cancelTime);
    const firstCancelled = this.schedule.find((pt) => pt.time > cancelTime);
    const hasPreceding = this.schedule.some((pt) => pt.time < cancelTime);
    const heldKind: ScheduledPoint['kind'] =
      hasPreceding &&
      firstCancelled !== undefined &&
      (firstCancelled.kind === 'linear' || firstCancelled.kind === 'exp')
        ? firstCancelled.kind
        : 'hold';
    this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
    this.insertPoint({ kind: heldKind, value: held, time: cancelTime });
    this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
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

  constructor(nodeKind: MockNodeKind) {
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

class MockDestinationNode extends MockAudioNode {
  constructor() {
    super('destination');
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number) {
    super('gain');
    this.gain = new MockAudioParam('gain', 1, getCurrentTime);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(getCurrentTime: () => number) {
    super('compressor');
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

  constructor(getCurrentTime: () => number) {
    super('biquadFilter');
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  readonly stopCallCount: number;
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
  public stopCallCount = 0;
  public ended = false;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime);
  }

  public start(when = 0): void {
    if (this.started) {
      throw new Error('MockOscillatorNode cannot be started twice');
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator start(${when})`);
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockOscillatorNode cannot be stopped before start');
    }
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid oscillator stop(${when})`);
    }
    this.stopCallCount += 1;
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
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
  public stopCallCount = 0;
  public ended = false;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('bufferSource');
    this.getCurrentTime = getCurrentTime;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    if (this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be started twice');
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start when=${when}`);
    }
    if (!Number.isFinite(offset) || offset < 0) {
      throw new RangeError(`Invalid bufferSource start offset=${offset}`);
    }
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid bufferSource start duration=${duration}`);
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be stopped before start');
    }
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid bufferSource stop(${when})`);
    }
    this.stopCallCount += 1;
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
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

class MockAudioContext {
  public state: AudioContextState | 'interrupted';
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockDestinationNode();

  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public readonly buffers: MockAudioBuffer[] = [];
  public readonly allNodes: MockAudioNode[] = [];

  public failOscillatorAfter = -1;

  private readonly resumeBehavior: 'resolve' | 'pending';

  constructor(options?: {
    readonly initialState?: AudioContextState | 'interrupted';
    readonly initialTimeSec?: number;
    readonly sampleRate?: number;
    readonly resumeBehavior?: 'resolve' | 'pending';
  }) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.resumeBehavior = options?.resumeBehavior ?? 'resolve';
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    if (this.resumeBehavior === 'pending') {
      return new Promise<void>(() => {
        // Intentionally never resolves to simulate blocked autoplay.
      });
    }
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
    const node = new MockGainNode(() => this.currentTime);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(() => this.currentTime);
    this.compressors.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(() => this.currentTime);
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    if (this.failOscillatorAfter === 0) {
      this.failOscillatorAfter = -1;
      throw new Error('Mock createOscillator() injected mid-voice failure');
    }
    if (this.failOscillatorAfter > 0) {
      this.failOscillatorAfter -= 1;
    }
    const node = new MockOscillatorNode(() => this.currentTime);
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): MockAudioBuffer {
    const buffer = new MockAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  public createBufferSource(): MockAudioBufferSourceNode {
    const node = new MockAudioBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public getBusNodes(): {
    readonly sfxGain: MockGainNode;
    readonly ambienceGain: MockGainNode;
    readonly masterGain: MockGainNode;
    readonly compressor: MockDynamicsCompressorNode;
  } {
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterGain = requireDefined(
      this.gains.find((g) => g.connectionHistory.includes(compressor)),
      'masterGain',
    );
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    const sfxGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6),
      'sfxGain',
    );
    const ambienceGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.ambience) < 1e-6),
      'ambienceGain',
    );
    return { sfxGain, ambienceGain, masterGain, compressor };
  }
}

// Minimal stub mimicking lightweight test doubles (e.g. r28-settlement-reveal-and-chime.test.ts)
class MinimalStubParam {
  public value: number;
  constructor(defaultValue: number) {
    this.value = defaultValue;
  }
  public setValueAtTime(val: number): this {
    this.value = val;
    return this;
  }
  public linearRampToValueAtTime(val: number): this {
    this.value = val;
    return this;
  }
  public exponentialRampToValueAtTime(val: number): this {
    if (!Number.isFinite(val) || val <= 0) {
      throw new RangeError(`Invalid exponential ramp target: ${val}`);
    }
    this.value = val;
    return this;
  }
}

class MinimalStubNode {
  public connect<T>(dest: T): T {
    return dest;
  }
  public disconnect(): void {}
}

class MinimalStubAudioContext {
  public state: AudioContextState = 'running';
  public currentTime = 1.0;
  public readonly sampleRate = 44100;
  public readonly destination = new MinimalStubNode();
  public startedSources = 0;

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
  public createGain(): MinimalStubNode & { readonly gain: MinimalStubParam } {
    return Object.assign(new MinimalStubNode(), { gain: new MinimalStubParam(1) });
  }
  public createDynamicsCompressor(): MinimalStubNode & {
    readonly threshold: MinimalStubParam;
    readonly knee: MinimalStubParam;
    readonly ratio: MinimalStubParam;
    readonly attack: MinimalStubParam;
    readonly release: MinimalStubParam;
  } {
    return Object.assign(new MinimalStubNode(), {
      threshold: new MinimalStubParam(-24),
      knee: new MinimalStubParam(30),
      ratio: new MinimalStubParam(12),
      attack: new MinimalStubParam(0.003),
      release: new MinimalStubParam(0.25),
    });
  }
  public createBiquadFilter(): MinimalStubNode & {
    type: BiquadFilterType;
    readonly frequency: MinimalStubParam;
    readonly Q: MinimalStubParam;
  } {
    return Object.assign(new MinimalStubNode(), {
      type: 'lowpass' as BiquadFilterType,
      frequency: new MinimalStubParam(350),
      Q: new MinimalStubParam(1),
    });
  }
  public createOscillator(): MinimalStubNode & {
    type: OscillatorType;
    readonly frequency: MinimalStubParam;
    onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
    start: () => void;
    stop: () => void;
  } {
    return Object.assign(new MinimalStubNode(), {
      type: 'sine' as OscillatorType,
      frequency: new MinimalStubParam(440),
      onended: null,
      start: () => {
        this.startedSources += 1;
      },
      stop: () => {},
    });
  }
  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (idx: number) => requireDefined(data[idx], `channel ${idx}`),
    } as unknown as AudioBuffer;
  }
  public createBufferSource(): MinimalStubNode & {
    buffer: AudioBuffer | null;
    loop: boolean;
    onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
    start: () => void;
    stop: () => void;
  } {
    return Object.assign(new MinimalStubNode(), {
      buffer: null,
      loop: false,
      onended: null,
      start: () => {
        this.startedSources += 1;
      },
      stop: () => {},
    });
  }
}

interface VoiceSnapshot {
  readonly nodes: readonly MockAudioNode[];
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufs: readonly MockAudioBufferSourceNode[];
  readonly filters: readonly MockBiquadFilterNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly maxPeakGain: number;
  readonly maxEndTime: number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
const ALL_RELATIONS: readonly CombatAudioRelation[] = ['disadvantage', 'neutral', 'advantage'];

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function captureVoice(
  mockCtx: MockAudioContext,
  invoke: () => boolean,
): { readonly played: boolean; readonly snapshot: VoiceSnapshot } {
  const baseNodes = mockCtx.allNodes.length;
  const baseOscs = mockCtx.oscillators.length;
  const baseBufs = mockCtx.bufferSources.length;
  const baseFilters = mockCtx.biquadFilters.length;
  const baseGains = mockCtx.gains.length;

  const played = invoke();

  const nodes = mockCtx.allNodes.slice(baseNodes);
  const oscs = mockCtx.oscillators.slice(baseOscs);
  const bufs = mockCtx.bufferSources.slice(baseBufs);
  const filters = mockCtx.biquadFilters.slice(baseFilters);
  const gains = mockCtx.gains.slice(baseGains);
  const sources: MockScheduledSource[] = [...oscs, ...bufs];

  const allGainValues = gains.flatMap((g) => g.gain.events.map((e) => e.value ?? 0));
  const maxPeakGain = allGainValues.length > 0 ? Math.max(...allGainValues) : 0;

  const oscEndTimes = oscs.map((o) => o.stopTime ?? 0);
  const bufEndTimes = bufs.map((b) => (b.startTime ?? 0) + (b.startDuration ?? 0));
  const allEndTimes = [...oscEndTimes, ...bufEndTimes];
  const maxEndTime = allEndTimes.length > 0 ? Math.max(...allEndTimes) : 0;

  return {
    played,
    snapshot: { nodes, oscs, bufs, filters, gains, sources, maxPeakGain, maxEndTime },
  };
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

function measureSummedPeakIntoBus(
  mockCtx: MockAudioContext,
  snapshots: VoiceSnapshot | readonly VoiceSnapshot[],
): number {
  const bus = mockCtx.getBusNodes();
  const list = Array.isArray(snapshots) ? snapshots : [snapshots];

  interface ActiveBranch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }

  const branches: ActiveBranch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const snap of list) {
    for (const src of snap.sources) {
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
      const chains = collectSourceGainChainsToTarget(src, bus.sfxGain);
      for (const gains of chains) {
        branches.push({ start, end, gains });
        sampleTimes.add(start);
        for (const g of gains) {
          for (const ev of g.gain.events) {
            if (ev.time >= start && ev.time <= end) {
              sampleTimes.add(ev.time);
            }
          }
        }
      }
    }
  }

  if (branches.length === 0 || !Number.isFinite(minStart)) {
    return 0;
  }

  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }

  let peak = 0;
  for (const t of sampleTimes) {
    let sumAtT = 0;
    for (const br of branches) {
      if (t < br.start || t > br.end) {
        continue;
      }
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      sumAtT += prod;
    }
    if (sumAtT > peak) {
      peak = sumAtT;
    }
  }
  return peak;
}

function primaryOscStartFreq(snapshot: VoiceSnapshot, label: string): number {
  const osc = requireDefined(snapshot.oscs[0], `${label} primary osc`);
  const start = requireDefined(osc.startTime, `${label} primary osc startTime`);
  return osc.frequency.evaluateAt(start);
}

function assertCleanVoiceRoutingAndParams(
  mockCtx: MockAudioContext,
  snapshot: VoiceSnapshot,
  minStartTimeSec: number,
  label: string,
): void {
  const bus = mockCtx.getBusNodes();
  const forbidden: readonly MockAudioNode[] = [
    bus.ambienceGain,
    bus.masterGain,
    bus.compressor,
    mockCtx.destination,
  ];
  expect(snapshot.sources.length, `${label} sources`).toBeGreaterThan(0);
  expect(snapshot.gains.length, `${label} gains`).toBeGreaterThan(0);

  for (const node of snapshot.nodes) {
    for (const target of forbidden) {
      expect(node.connectionHistory.includes(target), `${label} forbidden routing`).toBe(false);
    }
  }

  for (const src of snapshot.sources) {
    const chains = collectSourceGainChainsToTarget(src, bus.sfxGain);
    expect(chains.length, `${label} reaches sfxGain`).toBeGreaterThan(0);
  }

  for (const osc of snapshot.oscs) {
    expect(osc.type === 'sine' || osc.type === 'triangle', `${label} soft osc waveform`).toBe(true);
    expect(osc.started).toBe(true);
    const start = requireDefined(osc.startTime, `${label} osc start`);
    const stop = requireDefined(osc.stopTime, `${label} osc stop`);
    expect(start).toBeGreaterThanOrEqual(minStartTimeSec - 1e-9);
    expect(stop).toBeGreaterThan(start);
    expect(Number.isFinite(osc.frequency.evaluateAt(start))).toBe(true);
    expect(osc.frequency.evaluateAt(start)).toBeGreaterThan(0);
  }

  for (const buf of snapshot.bufs) {
    expect(buf.started).toBe(true);
    const buffer = requireDefined(buf.buffer, `${label} buf`);
    const start = requireDefined(buf.startTime, `${label} buf start`);
    const offset = requireDefined(buf.startOffset, `${label} buf offset`);
    const duration = requireDefined(buf.startDuration, `${label} buf duration`);
    expect(start).toBeGreaterThanOrEqual(minStartTimeSec - 1e-9);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(duration).toBeGreaterThan(0);
    expect(offset + duration).toBeLessThanOrEqual(buffer.duration + 1e-9);
  }

  for (const gain of snapshot.gains) {
    expect(gain.gain.evaluateAt(0), `${label} intrinsic gain init`).toBeLessThanOrEqual(0.001);
  }
}

function triggerAllEndedAndAssertClean(
  mockCtx: MockAudioContext,
  snapshot: VoiceSnapshot,
  audio?: NightcodexAudio,
): void {
  const bus = mockCtx.getBusNodes();
  const cachedStaticFilters = new Set<unknown>(
    (
      audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, unknown> } | undefined
    )?.staticSfxFilters?.values() ?? [],
  );
  for (const src of snapshot.sources) {
    expect(src.onended).not.toBeNull();
    src.triggerEnded();
  }
  for (const node of snapshot.nodes) {
    if (cachedStaticFilters.has(node)) {
      expect(node.disconnectCount).toBe(0);
      expect(node.activeConnections.size).toBe(1);
      expect(node.activeConnections.has(bus.sfxGain)).toBe(true);
      continue;
    }
    expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(node.activeConnections.size).toBe(0);
  }
  expect(bus.sfxGain.activeConnections.has(bus.masterGain)).toBe(true);
}

function assertVoiceDisposed(
  snapshot: VoiceSnapshot,
  label: string,
  audio?: NightcodexAudio,
  mockCtx?: MockAudioContext,
): void {
  const cachedStaticFilters = new Set<unknown>(
    (
      audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, unknown> } | undefined
    )?.staticSfxFilters?.values() ?? [],
  );
  const sfxGain = mockCtx !== undefined ? mockCtx.getBusNodes().sfxGain : null;
  for (const node of snapshot.nodes) {
    if (cachedStaticFilters.has(node)) {
      expect(node.disconnectCount, `${label} cached static filter preserved`).toBe(0);
      expect(node.activeConnections.size, `${label} cached static filter stays connected`).toBe(1);
      if (sfxGain !== null) {
        expect(
          node.activeConnections.has(sfxGain),
          `${label} cached static filter stays wired directly to sfxGain`,
        ).toBe(true);
      }
      continue;
    }
    expect(node.disconnectCount, `${label} disconnected`).toBeGreaterThanOrEqual(1);
    expect(node.activeConnections.size, `${label} zero active connections`).toBe(0);
  }
  for (const src of snapshot.sources) {
    expect(src.stopCallCount, `${label} source stopped`).toBeGreaterThanOrEqual(1);
    expect(src.onended, `${label} onended cleared`).toBeNull();
  }
}

function assertCachedStaticFiltersDisconnectedOnDispose(
  audio: NightcodexAudio,
  label: string,
): void {
  const cachedBeforeDispose = [
    ...((
      audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, MockAudioNode> }
    ).staticSfxFilters?.values() ?? []),
  ];
  audio.dispose();
  for (const node of cachedBeforeDispose) {
    expect(node.disconnectCount, `${label} cached static filter disconnected on dispose`).toBeGreaterThanOrEqual(1);
    expect(node.activeConnections.size, `${label} cached static filter zero connections on dispose`).toBe(0);
  }
}

function assertVoiceActive(snapshot: VoiceSnapshot, label: string): void {
  for (const node of snapshot.nodes) {
    expect(node.disconnectCount, `${label} still connected`).toBe(0);
    expect(node.activeConnections.size, `${label} active connections > 0`).toBeGreaterThan(0);
  }
  for (const src of snapshot.sources) {
    expect(src.onended, `${label} onended armed`).not.toBeNull();
  }
}

// =============================================================================
// 1. Multi-Hit Musical Cadence: Ascending Pitch Ramp & Body Gain Taper
// =============================================================================

describe('R6 Track B — 1. Multi-hit ascending harmonic pitch ramp & dynamic body gain taper', () => {
  it('applies exact +2.2% per-hit pitch progression (1.000 / 1.022 / 1.044 / 1.066) across all 5 elements and clamps index >= 3', () => {
    const expectedMults = [1.0, 1.022, 1.044, 1.066, 1.066] as const;

    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const freqs: number[] = [];
      for (let idx = 0; idx < expectedMults.length; idx++) {
        mockCtx.advanceTime(0.5);
        const startT = mockCtx.currentTime;
        const { played, snapshot } = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'light',
            relation: 'neutral',
            multiHitIndex: idx,
            multiHitTotal: 5,
          }),
        );
        expect(played, `${element} idx=${idx}`).toBe(true);
        assertCleanVoiceRoutingAndParams(mockCtx, snapshot, startT, `${element}:idx=${idx}`);
        freqs.push(primaryOscStartFreq(snapshot, `${element}:idx=${idx}`));
        triggerAllEndedAndAssertClean(mockCtx, snapshot, audio);
      }

      const f0 = requireDefined(freqs[0], `${element} f0`);
      for (let idx = 0; idx < expectedMults.length; idx++) {
        const fi = requireDefined(freqs[idx], `${element} f${idx}`);
        const mult = requireDefined(expectedMults[idx], `mult ${idx}`);
        expect(fi / f0, `${element} pitch mult idx=${idx}`).toBeCloseTo(mult, 4);
      }
      // Strictly ascending across hits 0 -> 1 -> 2 -> 3
      expect(freqs[0]!).toBeLessThan(freqs[1]!);
      expect(freqs[1]!).toBeLessThan(freqs[2]!);
      expect(freqs[2]!).toBeLessThan(freqs[3]!);
      // Clamped at idx=3 for idx=4
      expect(freqs[4]!).toBeCloseTo(freqs[3]!, 4);

      const promotedBeforeDispose = [
        ...((audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, MockAudioNode> })
          .staticSfxFilters?.values() ?? []),
      ];
      audio.dispose();
      for (const f of promotedBeforeDispose) {
        expect(f.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(f.activeConnections.size).toBe(0);
      }
    }
  });

  it('applies subtle dynamic body gain taper (hit 0: 1.00x, middle: 0.88x, final: 0.94x) while preserving disadvantage damping & degenerate safety', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const peaks: number[] = [];
      for (let idx = 0; idx < 3; idx++) {
        mockCtx.advanceTime(0.5);
        const res = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'light',
            relation: 'neutral',
            multiHitIndex: idx,
            multiHitTotal: 3,
          }),
        );
        expect(res.played).toBe(true);
        peaks.push(measureSummedPeakIntoBus(mockCtx, res.snapshot));
      }

      const p0 = requireDefined(peaks[0], `${element} p0`);
      const p1 = requireDefined(peaks[1], `${element} p1`);
      const p2 = requireDefined(peaks[2], `${element} p2`);

      expect(p1 / p0, `${element} mid taper 0.88x`).toBeCloseTo(0.88, 2);
      expect(p2 / p0, `${element} final taper 0.94x`).toBeCloseTo(0.94, 2);
      expect(p1, `${element} mid < final`).toBeLessThan(p2);
      expect(p2, `${element} final < hit0`).toBeLessThan(p0);

      // 2-hit cast resolves directly to 0.94x on hit 1
      mockCtx.advanceTime(0.5);
      const twoHitFinal = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          multiHitIndex: 1,
          multiHitTotal: 2,
        }),
      );
      expect(twoHitFinal.played).toBe(true);
      expect(measureSummedPeakIntoBus(mockCtx, twoHitFinal.snapshot) / p0).toBeCloseTo(0.94, 2);

      // Disadvantage relation still damps LP filter cutoff to 0.72x alongside ascending multi-hit pitch
      mockCtx.advanceTime(0.5);
      const neuHit2 = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          multiHitIndex: 2,
          multiHitTotal: 3,
        }),
      );
      mockCtx.advanceTime(0.5);
      const disHit2 = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'disadvantage',
          multiHitIndex: 2,
          multiHitTotal: 3,
        }),
      );
      expect(neuHit2.played).toBe(true);
      expect(disHit2.played).toBe(true);
      const neuLp = neuHit2.snapshot.filters.find((f) => f.type === 'lowpass');
      const disLp = disHit2.snapshot.filters.find((f) => f.type === 'lowpass');
      if (neuLp !== undefined && disLp !== undefined) {
        const neuCut = neuLp.frequency.events[0]?.value ?? neuLp.frequency.value;
        const disCut = disLp.frequency.events[0]?.value ?? disLp.frequency.value;
        expect(disCut).toBeCloseTo(neuCut * 0.72, 1);
      }

      // Degenerate negative / NaN multiHitIndex & multiHitTotal never throw or produce NaN params
      mockCtx.advanceTime(0.5);
      const degenerate = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          multiHitIndex: Number.NaN,
          multiHitTotal: 3,
        }),
      );
      expect(degenerate.played).toBe(true);
      assertCleanVoiceRoutingAndParams(mockCtx, degenerate.snapshot, mockCtx.currentTime, `${element}:nan`);

      mockCtx.advanceTime(0.5);
      const negIdx = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          multiHitIndex: -4,
          multiHitTotal: 3,
        }),
      );
      expect(negIdx.played).toBe(true);
      assertCleanVoiceRoutingAndParams(mockCtx, negIdx.snapshot, mockCtx.currentTime, `${element}:neg`);
      expect(measureSummedPeakIntoBus(mockCtx, negIdx.snapshot)).toBeCloseTo(p0, 5);

      audio.dispose();
    }
  });
});

// =============================================================================
// 2. Bit-for-Bit Backwards Compatibility When Optional Fields Omitted / Inactive
// =============================================================================

describe('R6 Track B — 2. Bit-for-bit parity when multiHit / isAoe omitted or inactive', () => {
  it('produces identical node graphs, frequencies, filters, gains, and timings across all 5 elements when multiHitTotal <= 1 and isAoe is omitted/false', () => {
    const extractSignature = (snap: VoiceSnapshot): string => {
      const oscSig = snap.oscs.map((o) => ({
        type: o.type,
        start: Number((o.startTime ?? 0).toFixed(6)),
        stop: Number((o.stopTime ?? 0).toFixed(6)),
        freqEvents: o.frequency.events.map((e) => ({
          k: e.kind,
          v: e.value === null ? null : Number(e.value.toFixed(6)),
          t: Number(e.time.toFixed(6)),
        })),
      }));
      const filterSig = snap.filters.map((f) => ({
        type: f.type,
        q: Number(f.Q.value.toFixed(6)),
        freqEvents: f.frequency.events.map((e) => ({
          k: e.kind,
          v: e.value === null ? null : Number(e.value.toFixed(6)),
          t: Number(e.time.toFixed(6)),
        })),
      }));
      const gainSig = snap.gains.map((g) =>
        g.gain.events.map((e) => ({
          k: e.kind,
          v: e.value === null ? null : Number(e.value.toFixed(6)),
          t: Number(e.time.toFixed(6)),
        })),
      );
      return JSON.stringify({
        nodeCount: snap.nodes.length,
        bufCount: snap.bufs.length,
        oscSig,
        filterSig,
        gainSig,
      });
    };

    for (const element of ALL_ELEMENTS) {
      for (const tier of ALL_TIERS) {
        const runFresh = (params: ElementalCombatSfxParams): string => {
          const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
          const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
          expect(audio.unlock()).toBe(true);
          const { played, snapshot } = captureVoice(mockCtx, () =>
            audio.playElementalCombatSfx(params),
          );
          expect(played).toBe(true);
          const sig = extractSignature(snapshot);
          audio.dispose();
          return sig;
        };

        const baseline = runFresh({ element, tier, relation: 'advantage', isCrit: true });
        const explicitInactive = runFresh({
          element,
          tier,
          relation: 'advantage',
          isCrit: true,
          multiHitIndex: 0,
          multiHitTotal: 1,
          isAoe: false,
        });
        const ignoredIndexWhenSingle = runFresh({
          element,
          tier,
          relation: 'advantage',
          isCrit: true,
          multiHitIndex: 2,
          multiHitTotal: 1,
          isAoe: false,
        });

        expect(explicitInactive, `${element}/${tier} inactive parity`).toBe(baseline);
        expect(ignoredIndexWhenSingle, `${element}/${tier} single-hit index ignored`).toBe(baseline);
      }
    }
  });
});

// =============================================================================
// 3. 3-Hit Stagger Cadence (0s / 0.045s / 0.090s) & Single-Voice Headroom Matrix
// =============================================================================

describe('R6 Track B — 3. 3-hit 0s/45ms/90ms cadence & headroom budget', () => {
  it('plays all 3 hits at 0s / 0.045s / 0.090s with 0 drops, strictly ascending pitch, graceful attenuation, and summed peak < 0.75 across all 5 elements', () => {
    const delays = [0, 0.045, 0.09] as const;

    for (const element of ALL_ELEMENTS) {
      for (const isCrit of [false, true]) {
        const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);

        const snaps: VoiceSnapshot[] = [];
        for (let i = 0; i < 3; i++) {
          const delaySec = requireDefined(delays[i], `delay ${i}`);
          const res = captureVoice(mockCtx, () =>
            audio.playElementalCombatSfx({
              element,
              tier: isCrit ? 'ultimate' : 'light',
              relation: isCrit ? 'advantage' : 'neutral',
              isCrit,
              delaySec,
              multiHitIndex: i,
              multiHitTotal: 3,
            }),
          );
          expect(res.played, `${element} crit=${isCrit} hit ${i} must NOT drop`).toBe(true);
          snaps.push(res.snapshot);
        }

        const freqs = snaps.map((s, idx) => primaryOscStartFreq(s, `${element}:hit${idx}`));
        expect(freqs[0]!, `${element} crit=${isCrit} f0 < f1`).toBeLessThan(freqs[1]!);
        expect(freqs[1]!, `${element} crit=${isCrit} f1 < f2`).toBeLessThan(freqs[2]!);

        // Hit 1 attenuates cleanly relative to Hit 0 (CombatBurstLimiter + 0.88x taper)
        const p0 = measureSummedPeakIntoBus(mockCtx, requireDefined(snaps[0], 's0'));
        const p1 = measureSummedPeakIntoBus(mockCtx, requireDefined(snaps[1], 's1'));
        const p2 = measureSummedPeakIntoBus(mockCtx, requireDefined(snaps[2], 's2'));
        expect(p1, `${element} hit1 < hit0`).toBeLessThan(p0);
        // Hit 2 sees only Hit 1 in 85ms window (Hit 0 expired at 90ms >= 85ms) + 0.94x resolution boost > 0.88x mid taper
        expect(p2, `${element} hit2 resolution emphasis > hit1`).toBeGreaterThan(p1);

        // Concurrent 3-hit summed peak entering sfxGain stays strictly < 0.75
        const totalSummedPeak = measureSummedPeakIntoBus(mockCtx, snaps);
        expect(totalSummedPeak, `${element} crit=${isCrit} 3-hit summed peak`).toBeLessThan(0.75);

        audio.dispose();
      }
    }

    // Also verify live advancing AudioContext clock (0s -> +45ms -> +90ms, delaySec: 0) plays all 3 hits with 0 drops
    const liveCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const liveAudio = new NightcodexAudio({ createContext: () => liveCtx.asAudioContext() });
    expect(liveAudio.unlock()).toBe(true);
    const liveSnaps: VoiceSnapshot[] = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        liveCtx.advanceTime(0.045);
      }
      const res = captureVoice(liveCtx, () =>
        liveAudio.playElementalCombatSfx({
          element: 'wood',
          tier: 'light',
          relation: 'neutral',
          multiHitIndex: i,
          multiHitTotal: 3,
        }),
      );
      expect(res.played, `live clock hit ${i}`).toBe(true);
      liveSnaps.push(res.snapshot);
    }
    const liveFreqs = liveSnaps.map((s, idx) => primaryOscStartFreq(s, `live:${idx}`));
    expect(liveFreqs[0]!).toBeLessThan(liveFreqs[1]!);
    expect(liveFreqs[1]!).toBeLessThan(liveFreqs[2]!);
    expect(measureSummedPeakIntoBus(liveCtx, liveSnaps)).toBeLessThan(0.75);
    liveAudio.dispose();
  });

  it('keeps single-voice summed peak strictly < 0.34 across all 5 elements x tiers x relations x crits x multiHitIndex 0..2 x isAoe', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      for (const tier of ALL_TIERS) {
        for (const relation of ALL_RELATIONS) {
          for (const isCrit of [false, true]) {
            for (const multiHitIndex of [0, 1, 2] as const) {
              for (const isAoe of [false, true]) {
                mockCtx.advanceTime(0.5);
                const res = captureVoice(mockCtx, () =>
                  audio.playElementalCombatSfx({
                    element,
                    tier,
                    relation,
                    isCrit,
                    multiHitIndex,
                    multiHitTotal: 3,
                    isAoe,
                  }),
                );
                expect(res.played).toBe(true);
                const peak = measureSummedPeakIntoBus(mockCtx, res.snapshot);
                expect(
                  peak,
                  `${element}/${tier}/${relation}/crit=${isCrit}/idx=${multiHitIndex}/aoe=${isAoe}`,
                ).toBeLessThan(0.34);
              }
            }
          }
        }
      }

      // Extreme stress: ultimate + advantage + crit + isAoe + piercesShield / shieldAbsorbed
      for (const extra of [
        { piercesShield: true as const },
        { shieldAbsorbed: true as const },
      ]) {
        mockCtx.advanceTime(0.5);
        const stress = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            ...extra,
          }),
        );
        expect(stress.played).toBe(true);
        expect(measureSummedPeakIntoBus(mockCtx, stress.snapshot)).toBeLessThan(0.34);
      }

      audio.dispose();
    }
  });
});

// =============================================================================
// 4. AoE Sweep Air/Whoosh Micro-Layer & 3-Target Same-Beat Burst Headroom
// =============================================================================

describe('R6 Track B — 4. AoE sweep shimmer/air-whoosh micro-layer & multi-target burst protection', () => {
  it('blends an element-tuned ~140-180ms bandpass air-whoosh (peak <= 0.06) on isAoe: true for single/hit-0 only, with graceful null-buffer fallback', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const nonAoe = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'neutral', isAoe: false }),
      );
      mockCtx.advanceTime(0.5);
      const aoeSingle = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'neutral', isAoe: true }),
      );
      mockCtx.advanceTime(0.5);
      const aoeHit0 = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          isAoe: true,
          multiHitIndex: 0,
          multiHitTotal: 3,
        }),
      );
      mockCtx.advanceTime(0.5);
      const aoeHit1 = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          isAoe: true,
          multiHitIndex: 1,
          multiHitTotal: 3,
        }),
      );

      expect(nonAoe.played).toBe(true);
      expect(aoeSingle.played).toBe(true);
      expect(aoeHit0.played).toBe(true);
      expect(aoeHit1.played).toBe(true);

      // Single & hit-0 AoE add a bandpass sweep noise texture (extra buffer source + bandpass filter + gain)
      expect(aoeSingle.snapshot.bufs.length, `${element} aoeSingle adds noise sweep`).toBe(
        nonAoe.snapshot.bufs.length + 1,
      );
      expect(aoeHit0.snapshot.bufs.length, `${element} aoeHit0 adds noise sweep`).toBe(
        nonAoe.snapshot.bufs.length + 1,
      );
      // Follow-up hit-1 in a multi-hit AoE does NOT stack another sweep whoosh
      expect(aoeHit1.snapshot.bufs.length, `${element} aoeHit1 skips duplicate sweep`).toBe(
        nonAoe.snapshot.bufs.length,
      );

      const addedBuf = requireDefined(
        aoeSingle.snapshot.bufs[aoeSingle.snapshot.bufs.length - 1],
        `${element} aoe sweep buf`,
      );
      const addedGain = requireDefined(
        aoeSingle.snapshot.gains[aoeSingle.snapshot.gains.length - 1],
        `${element} aoe sweep gain`,
      );
      const addedFilter = requireDefined(
        aoeSingle.snapshot.filters[aoeSingle.snapshot.filters.length - 1],
        `${element} aoe sweep filter`,
      );

      expect(addedFilter.type).toBe('bandpass');
      expect(addedFilter.frequency.events.length).toBeGreaterThanOrEqual(2);

      // Duration cleanly within ~140-180ms
      const sweepDur = requireDefined(addedBuf.startDuration, `${element} aoe sweep duration`);
      expect(sweepDur).toBeGreaterThanOrEqual(0.14);
      expect(sweepDur).toBeLessThanOrEqual(0.2);

      // Controlled low peak <= 0.06
      const sweepPeak = Math.max(0, ...addedGain.gain.events.map((e) => e.value ?? 0));
      expect(sweepPeak).toBeGreaterThan(0.015);
      expect(sweepPeak).toBeLessThanOrEqual(0.06);

      assertCleanVoiceRoutingAndParams(mockCtx, aoeSingle.snapshot, 2.5, `${element}:aoe`);
      triggerAllEndedAndAssertClean(mockCtx, aoeSingle.snapshot, audio);
      const promotedAoe = [
        ...((audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, MockAudioNode> })
          .staticSfxFilters?.values() ?? []),
      ];
      audio.dispose();
      for (const f of promotedAoe) {
        expect(f.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(f.activeConnections.size).toBe(0);
      }

      // Null noise buffer fallback still succeeds cleanly without throwing
      const fallbackCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
      const dest = fallbackCtx.createGain();
      dest.connect(fallbackCtx.destination);
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];
      expect(() =>
        buildElementalCombatVoice({
          ctx: fallbackCtx.asAudioContext(),
          dest: dest as unknown as GainNode,
          startTimeSec: 1.0,
          whiteNoiseBuffer: null,
          pinkNoiseBuffer: null,
          rng: () => 0.5,
          sources,
          nodes,
          params: { element, tier: 'heavy', relation: 'neutral', isAoe: true },
        }),
      ).not.toThrow();
      expect(sources.length).toBeGreaterThan(0);
    }
  });

  it('emits the AoE bandpass sweep when isAoe: true and multiHitIndex > 0 while multiHitTotal <= 1 (multi-hit disabled)', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const nonAoe = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'light',
          relation: 'neutral',
          isAoe: false,
          multiHitIndex: 2,
          multiHitTotal: 1,
        }),
      );
      expect(nonAoe.played).toBe(true);

      const singleHitCases: readonly {
        readonly label: string;
        readonly multiHitTotal?: number;
      }[] = [
        { label: 'total=1', multiHitTotal: 1 },
        { label: 'total=0', multiHitTotal: 0 },
        { label: 'total=omitted' },
      ];

      for (const spec of singleHitCases) {
        mockCtx.advanceTime(0.5);
        const startT = mockCtx.currentTime;
        const aoeRes = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'light',
            relation: 'neutral',
            isAoe: true,
            multiHitIndex: 2,
            ...(spec.multiHitTotal !== undefined ? { multiHitTotal: spec.multiHitTotal } : {}),
          }),
        );
        expect(aoeRes.played, `${element} ${spec.label}`).toBe(true);
        expect(aoeRes.snapshot.bufs.length, `${element} ${spec.label} adds AoE sweep`).toBe(
          nonAoe.snapshot.bufs.length + 1,
        );

        const addedFilter = requireDefined(
          aoeRes.snapshot.filters[aoeRes.snapshot.filters.length - 1],
          `${element} ${spec.label} aoe sweep filter`,
        );
        const addedBuf = requireDefined(
          aoeRes.snapshot.bufs[aoeRes.snapshot.bufs.length - 1],
          `${element} ${spec.label} aoe sweep buf`,
        );
        const addedGain = requireDefined(
          aoeRes.snapshot.gains[aoeRes.snapshot.gains.length - 1],
          `${element} ${spec.label} aoe sweep gain`,
        );

        expect(addedFilter.type).toBe('bandpass');
        expect(addedFilter.frequency.events.length).toBeGreaterThanOrEqual(2);
        const sweepDur = requireDefined(addedBuf.startDuration, `${element} ${spec.label} dur`);
        expect(sweepDur).toBeGreaterThanOrEqual(0.14);
        expect(sweepDur).toBeLessThanOrEqual(0.2);
        const sweepPeak = Math.max(0, ...addedGain.gain.events.map((e) => e.value ?? 0));
        expect(sweepPeak).toBeGreaterThan(0.015);
        expect(sweepPeak).toBeLessThanOrEqual(0.06);

        assertCleanVoiceRoutingAndParams(mockCtx, aoeRes.snapshot, startT, `${element}:${spec.label}`);
        triggerAllEndedAndAssertClean(mockCtx, aoeRes.snapshot, audio);
      }

      const promotedAoeRes = [
        ...((audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, MockAudioNode> })
          .staticSfxFilters?.values() ?? []),
      ];
      audio.dispose();
      for (const f of promotedAoeRes) {
        expect(f.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(f.activeConnections.size).toBe(0);
      }
    }
  });

  it('keeps 3-target same-beat AoE bursts (dt = 0 and dt = 0.015s) strictly < 0.75 summed peak with micro-staggered onsets (zero double-boom)', () => {
    for (const element of ALL_ELEMENTS) {
      // 1. 3 same-element high-priority AoE targets at exact same timestamp (dt = 0)
      const sameCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const sameAudio = new NightcodexAudio({ createContext: () => sameCtx.asAudioContext() });
      expect(sameAudio.unlock()).toBe(true);

      const sameSnaps: VoiceSnapshot[] = [];
      const sameStarts: number[] = [];
      for (let i = 0; i < 3; i++) {
        const res = captureVoice(sameCtx, () =>
          sameAudio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            delaySec: 0,
          }),
        );
        expect(res.played, `${element} AoE target ${i}`).toBe(true);
        sameSnaps.push(res.snapshot);
        sameStarts.push(
          Math.min(...res.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
        );
      }

      // Micro-staggered onsets prevent sample-0 double-boom
      expect(sameStarts[1]! - sameStarts[0]!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(sameStarts[2]! - sameStarts[1]!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(measureSummedPeakIntoBus(sameCtx, sameSnaps), `${element} 3-target AoE peak`).toBeLessThan(0.75);
      sameAudio.dispose();
    }

    // 2. 3 mixed-element AoE targets within dt <= 0.030s (0s, 0.015s, 0.030s)
    const mixedCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const mixedAudio = new NightcodexAudio({ createContext: () => mixedCtx.asAudioContext() });
    expect(mixedAudio.unlock()).toBe(true);

    const mixedTargets: readonly { readonly element: ElementId; readonly delaySec: number }[] = [
      { element: 'fire', delaySec: 0 },
      { element: 'metal', delaySec: 0.015 },
      { element: 'earth', delaySec: 0.03 },
    ];
    const mixedSnaps: VoiceSnapshot[] = [];
    for (const target of mixedTargets) {
      const res = captureVoice(mixedCtx, () =>
        mixedAudio.playElementalCombatSfx({
          element: target.element,
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          isAoe: true,
          delaySec: target.delaySec,
        }),
      );
      expect(res.played).toBe(true);
      mixedSnaps.push(res.snapshot);
    }
    expect(measureSummedPeakIntoBus(mixedCtx, mixedSnaps)).toBeLessThan(0.75);
    mixedAudio.dispose();
  });
});

// =============================================================================
// 5. Secret Room Crack-Wall Stone-Crumble & Echo Reveal (playSecretRevealSfx)
// =============================================================================

describe('R6 Track B — 5. Secret-room crack-wall stone-crumble & echo reveal (playSecretRevealSfx)', () => {
  it('synthesizes stone-fracture crunch (BP 1100->380Hz ~90ms), low slab thump (155->72Hz ~120ms), and D5->A5 discovery shimmer (~280ms) with peak < 0.30 and clean cleanup', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const { played, snapshot } = captureVoice(mockCtx, () => audio.playSecretRevealSfx());
    expect(played).toBe(true);

    assertCleanVoiceRoutingAndParams(mockCtx, snapshot, 2.0, 'secret-reveal');

    // Layer 1: Bandpass-filtered stone fracture noise crunch (~90ms, 1100Hz -> 380Hz)
    expect(snapshot.bufs.length).toBeGreaterThanOrEqual(1);
    const crunchBp = snapshot.filters.find((f) => f.type === 'bandpass');
    expect(crunchBp, 'stone fracture bandpass filter').toBeDefined();
    expect(crunchBp!.frequency.evaluateAt(2.0)).toBeCloseTo(1100, 0);
    expect(crunchBp!.frequency.evaluateAt(2.095)).toBeCloseTo(380, 0);

    const crunchBuf = requireDefined(snapshot.bufs[0], 'crunch bufferSource');
    expect(requireDefined(crunchBuf.startDuration, 'crunch dur')).toBeGreaterThanOrEqual(0.08);
    expect(requireDefined(crunchBuf.startDuration, 'crunch dur')).toBeLessThanOrEqual(0.12);

    // Layer 2: Low stone-slab thump (155Hz -> 72Hz, ~120ms)
    const slabOsc = snapshot.oscs.find(
      (o) =>
        Math.abs(o.frequency.evaluateAt(requireDefined(o.startTime, 'slab start')) - 155) < 2 &&
        Math.abs(o.frequency.evaluateAt(requireDefined(o.stopTime, 'slab stop')) - 72) < 2,
    );
    expect(slabOsc, 'low stone-slab thump 155->72Hz').toBeDefined();
    const slabDur =
      requireDefined(slabOsc!.stopTime, 'slab stop') -
      requireDefined(slabOsc!.startTime, 'slab start');
    expect(slabDur).toBeGreaterThanOrEqual(0.105);
    expect(slabDur).toBeLessThanOrEqual(0.15);

    // Layer 3: Hollow-chamber D-minor pentatonic discovery shimmer (D5 587.33Hz -> A5 880Hz, ~280ms decay)
    const d5Osc = snapshot.oscs.find(
      (o) =>
        o.type === 'sine' &&
        Math.abs(o.frequency.evaluateAt(requireDefined(o.startTime, 'D5 start')) - PENTATONIC_D_HZ.D5) < 1,
    );
    const a5Osc = snapshot.oscs.find(
      (o) =>
        o.type === 'sine' &&
        Math.abs(o.frequency.evaluateAt(requireDefined(o.startTime, 'A5 start')) - 880.0) < 1,
    );
    expect(d5Osc, 'D5 587.33Hz discovery shimmer').toBeDefined();
    expect(a5Osc, 'A5 880Hz discovery shimmer').toBeDefined();
    expect(a5Osc!.startTime!).toBeGreaterThan(d5Osc!.startTime!);

    const d5Dur = d5Osc!.stopTime! - d5Osc!.startTime!;
    const a5Dur = a5Osc!.stopTime! - a5Osc!.startTime!;
    expect(d5Dur).toBeGreaterThanOrEqual(0.25);
    expect(d5Dur).toBeLessThanOrEqual(0.34);
    expect(a5Dur).toBeGreaterThanOrEqual(0.25);
    expect(a5Dur).toBeLessThanOrEqual(0.34);

    // Summed peak entering sfxGain strictly < 0.30 (gentle exploration discovery feel)
    const summedPeak = measureSummedPeakIntoBus(mockCtx, snapshot);
    expect(summedPeak).toBeGreaterThan(0.1);
    expect(summedPeak).toBeLessThan(0.3);

    // Naive sum of all individual envelope peaks also strictly < 0.30
    const naivePeakSum = snapshot.gains.reduce(
      (acc, g) => acc + Math.max(0, ...g.gain.events.map((e) => e.value ?? 0)),
      0,
    );
    expect(naivePeakSum).toBeLessThan(0.3);

    // Deterministic leak-free onended cleanup
    triggerAllEndedAndAssertClean(mockCtx, snapshot);
    audio.dispose();
  });

  it('enforces spam rate-limit (minGapSec = 0.16s), single-active-voice protection, and safe delaySec clamping [0, 1.5]', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Initial trigger succeeds
    const first = captureVoice(mockCtx, () => audio.playSecretRevealSfx());
    expect(first.played).toBe(true);
    expect(first.snapshot.bufs[0]?.startTime).toBeCloseTo(3.0, 6);

    // 2. Immediate & rapid spam (< 0.16s) rejected with 0 spawned nodes
    const nodesAfterFirst = mockCtx.allNodes.length;
    expect(audio.playSecretRevealSfx()).toBe(false);
    mockCtx.advanceTime(0.08);
    expect(audio.playSecretRevealSfx()).toBe(false);
    mockCtx.advanceTime(0.07); // total +0.15s < 0.16s
    expect(audio.playSecretRevealSfx()).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesAfterFirst);

    // 3. Past 0.16s (t = 3.17s) while first voice (~0.40s) is still ringing:
    //    new voice plays AND stops/disposes prior active voice (single active voice protection!)
    mockCtx.advanceTime(0.02); // t = 3.17s
    const second = captureVoice(mockCtx, () => audio.playSecretRevealSfx());
    expect(second.played).toBe(true);
    expect(second.snapshot.bufs[0]?.startTime).toBeCloseTo(3.17, 6);

    for (const node of first.snapshot.nodes) {
      expect(node.disconnectCount, 'prior voice cleaned up on overlap').toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 4. Degenerate & valid delaySec clamping into [0, 1.5]
    mockCtx.advanceTime(1.0); // t = 4.17s
    const nanDelay = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: Number.NaN }));
    expect(nanDelay.played).toBe(true);
    expect(nanDelay.snapshot.bufs[0]?.startTime).toBeCloseTo(4.17, 6);

    mockCtx.advanceTime(0.5); // t = 4.67s
    const negDelay = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: -5 }));
    expect(negDelay.played).toBe(true);
    expect(negDelay.snapshot.bufs[0]?.startTime).toBeCloseTo(4.67, 6);

    mockCtx.advanceTime(0.5); // t = 5.17s
    const hugeDelay = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 99 }));
    expect(hugeDelay.played).toBe(true);
    expect(hugeDelay.snapshot.bufs[0]?.startTime).toBeCloseTo(5.17 + 1.5, 6);

    mockCtx.advanceTime(2.5); // t = 7.67s
    const midDelay = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 1.1 }));
    expect(midDelay.played).toBe(true);
    expect(midDelay.snapshot.bufs[0]?.startTime).toBeCloseTo(7.67 + 1.1, 6);

    audio.dispose();
  });

  it('handles headless, locked, muted, suspended, mid-voice rollback, dispose, and minimal WebAudio mocks cleanly', () => {
    // 1. Headless without AudioContext
    const headless = new NightcodexAudio({ createContext: () => null });
    expect(headless.unlock()).toBe(false);
    expect(() => headless.playSecretRevealSfx()).not.toThrow();
    expect(headless.playSecretRevealSfx()).toBe(false);
    headless.dispose();

    // 2. Locked, muted, mid-voice fault rollback, and dispose
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.playSecretRevealSfx()).toBe(false);
    expect(mockCtx.allNodes).toHaveLength(0);

    expect(audio.unlock()).toBe(true);
    audio.setMuted(true);
    const nodesWhileMuted = mockCtx.allNodes.length;
    expect(audio.playSecretRevealSfx()).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesWhileMuted);

    audio.setMuted(false);
    // Mid-voice fault rolls back cleanly without consuming rate-limit quota
    const nodesBeforeFault = mockCtx.allNodes.length;
    mockCtx.failOscillatorAfter = 1;
    expect(audio.playSecretRevealSfx()).toBe(false);
    for (const node of mockCtx.allNodes.slice(nodesBeforeFault)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    // Immediate retry succeeds cleanly (rate-limit not poisoned by fault)
    const retry = captureVoice(mockCtx, () => audio.playSecretRevealSfx());
    expect(retry.played).toBe(true);

    audio.dispose();
    for (const node of retry.snapshot.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    const nodesAfterDispose = mockCtx.allNodes.length;
    expect(audio.playSecretRevealSfx()).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesAfterDispose);

    // 3. Suspended-pending context spawns 0 nodes
    const pendingCtx = new MockAudioContext({
      initialState: 'suspended',
      resumeBehavior: 'pending',
    });
    const pendingAudio = new NightcodexAudio({ createContext: () => pendingCtx.asAudioContext() });
    expect(pendingAudio.unlock()).toBe(true);
    const nodesBeforePending = pendingCtx.allNodes.length;
    expect(pendingAudio.playSecretRevealSfx()).toBe(false);
    expect(pendingCtx.allNodes.length).toBe(nodesBeforePending);
    pendingAudio.dispose();

    // 4. Works cleanly with minimal WebAudio stub (no cancelAndHoldAtTime / full param evaluation)
    const minimalCtx = new MinimalStubAudioContext();
    const minimalAudio = new NightcodexAudio({ createContext: () => minimalCtx.asAudioContext() });
    expect(minimalAudio.unlock()).toBe(true);
    expect(() => minimalAudio.playSecretRevealSfx()).not.toThrow();
    minimalCtx.currentTime += 0.25;
    expect(minimalAudio.playSecretRevealSfx({ delaySec: 0.1 })).toBe(true);
    expect(minimalCtx.startedSources).toBeGreaterThanOrEqual(4);
    minimalAudio.dispose();
  });

  it('disposes prior overlapping secret-reveal voices across delayed follow-up chains (delaySec: 0 -> 0.20 -> 0.36)', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const v1 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
    expect(v1.played).toBe(true);
    assertVoiceActive(v1.snapshot, 'case1:v1-initial');

    const v2 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.2 }));
    expect(v2.played).toBe(true);
    assertVoiceDisposed(v1.snapshot, 'case1:v1-disposed-by-v2');
    assertVoiceActive(v2.snapshot, 'case1:v2-active');

    const v3 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.36 }));
    expect(v3.played).toBe(true);
    assertVoiceDisposed(v2.snapshot, 'case1:v2-disposed-by-v3', audio, mockCtx);
    assertVoiceActive(v3.snapshot, 'case1:v3-active');

    triggerAllEndedAndAssertClean(mockCtx, v3.snapshot, audio);
    assertCachedStaticFiltersDisconnectedOnDispose(audio, 'case1');
  });

  it('disposes an overlapping future secret-reveal voice when an immediate reveal is scheduled out of order (delaySec: 0.20 -> 0)', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const vFuture = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.2 }));
    expect(vFuture.played).toBe(true);
    assertVoiceActive(vFuture.snapshot, 'case2:vFuture-initial');

    const vImmediate = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
    expect(vImmediate.played).toBe(true);
    assertVoiceDisposed(vFuture.snapshot, 'case2:vFuture-disposed-by-immediate', audio, mockCtx);
    assertVoiceActive(vImmediate.snapshot, 'case2:vImmediate-active');

    triggerAllEndedAndAssertClean(mockCtx, vImmediate.snapshot, audio);
    assertCachedStaticFiltersDisconnectedOnDispose(audio, 'case2');
  });

  it('retains ringing voice references alongside non-overlapping future schedules and disposes only overlapping intervals', () => {
    // 3a: t=2.0 + future t=2.50, then t=2.17 ([2.17, 2.575)) overlaps BOTH [2.0, 2.405) and [2.50, 2.905)
    {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const v0 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      expect(v0.played).toBe(true);
      const v50 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.5 }));
      expect(v50.played).toBe(true);

      assertVoiceActive(v0.snapshot, 'case3a:v0-kept-when-non-overlapping');
      assertVoiceActive(v50.snapshot, 'case3a:v50-active');

      mockCtx.advanceTime(0.17); // t = 2.17 -> [2.17, 2.575)
      const vMid = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      expect(vMid.played).toBe(true);

      assertVoiceDisposed(v0.snapshot, 'case3a:v0-disposed-by-vMid', audio, mockCtx);
      assertVoiceDisposed(v50.snapshot, 'case3a:v50-disposed-by-vMid', audio, mockCtx);
      assertVoiceActive(vMid.snapshot, 'case3a:vMid-active');

      triggerAllEndedAndAssertClean(mockCtx, vMid.snapshot, audio);
      assertCachedStaticFiltersDisconnectedOnDispose(audio, 'case3a');
    }

    // 3b: t=2.0 + far future t=2.70, then t=2.17 ([2.17, 2.575)) overlaps ONLY t=2.0 and preserves t=2.70
    {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const v0 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      expect(v0.played).toBe(true);
      const v70 = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.7 }));
      expect(v70.played).toBe(true);

      assertVoiceActive(v0.snapshot, 'case3b:v0-active');
      assertVoiceActive(v70.snapshot, 'case3b:v70-active');

      mockCtx.advanceTime(0.17); // t = 2.17 -> [2.17, 2.575) < 2.70
      const vMid = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      expect(vMid.played).toBe(true);

      assertVoiceDisposed(v0.snapshot, 'case3b:v0-disposed-by-vMid', audio, mockCtx);
      assertVoiceActive(v70.snapshot, 'case3b:v70-preserved-non-overlapping');
      assertVoiceActive(vMid.snapshot, 'case3b:vMid-active');

      triggerAllEndedAndAssertClean(mockCtx, vMid.snapshot, audio);
      triggerAllEndedAndAssertClean(mockCtx, v70.snapshot, audio);
      assertCachedStaticFiltersDisconnectedOnDispose(audio, 'case3b');
    }
  });

  it('disposes all active secret-reveal voices on AudioContext clock regression before resetting state', () => {
    // 4a: Large clock jump backwards (5.0 -> 1.0)
    {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const vA = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      const vB = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0.7 }));
      expect(vA.played).toBe(true);
      expect(vB.played).toBe(true);
      assertVoiceActive(vA.snapshot, 'case4a:vA-active');
      assertVoiceActive(vB.snapshot, 'case4a:vB-active');

      mockCtx.currentTime = 1.0;
      const vReset = captureVoice(mockCtx, () => audio.playSecretRevealSfx({ delaySec: 0 }));
      expect(vReset.played).toBe(true);
      assertVoiceDisposed(vA.snapshot, 'case4a:vA-disposed-on-clock-reset', audio, mockCtx);
      assertVoiceDisposed(vB.snapshot, 'case4a:vB-disposed-on-clock-reset', audio, mockCtx);
      assertVoiceActive(vReset.snapshot, 'case4a:vReset-active');
      assertCachedStaticFiltersDisconnectedOnDispose(audio, 'case4a');
    }

    // 4b: Small clock regression (< 0.5s: 5.0 -> 4.85)
    {
      const smallCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const smallAudio = new NightcodexAudio({ createContext: () => smallCtx.asAudioContext() });
      expect(smallAudio.unlock()).toBe(true);

      const vC = captureVoice(smallCtx, () => smallAudio.playSecretRevealSfx({ delaySec: 0 }));
      const vD = captureVoice(smallCtx, () => smallAudio.playSecretRevealSfx({ delaySec: 0.7 }));
      expect(vC.played).toBe(true);
      expect(vD.played).toBe(true);

      smallCtx.currentTime = 4.85;
      const vSmallReset = captureVoice(smallCtx, () =>
        smallAudio.playSecretRevealSfx({ delaySec: 0 }),
      );
      expect(vSmallReset.played).toBe(true);
      assertVoiceDisposed(vC.snapshot, 'case4b:vC-disposed-on-small-regression', smallAudio, smallCtx);
      assertVoiceDisposed(vD.snapshot, 'case4b:vD-disposed-on-small-regression', smallAudio, smallCtx);
      assertVoiceActive(vSmallReset.snapshot, 'case4b:vSmallReset-active');
      assertCachedStaticFiltersDisconnectedOnDispose(smallAudio, 'case4b');
    }
  });
});
