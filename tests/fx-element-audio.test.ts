import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  CombatBurstLimiter,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/synth';
import {
  DEFAULT_COMBAT_BURST_LIMITER_CONFIG,
  buildElementalCombatVoice,
  buildLevelUpVoice,
  isValidElementId,
  resolveCombatPriority,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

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
  public cancelAndHoldAtTime?: (cancelTime: number) => MockAudioParam;

  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    omitCancelAndHold = false,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;

    if (!omitCancelAndHold) {
      this.cancelAndHoldAtTime = (cancelTime: number): MockAudioParam => {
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
      };
    }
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

  constructor(getCurrentTime: () => number, omitCancelAndHold = false) {
    super('gain');
    this.gain = new MockAudioParam('gain', 1, getCurrentTime, omitCancelAndHold);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold = false) {
    super('compressor');
    this.threshold = new MockAudioParam('threshold', -24, getCurrentTime, omitCancelAndHold);
    this.knee = new MockAudioParam('knee', 30, getCurrentTime, omitCancelAndHold);
    this.ratio = new MockAudioParam('ratio', 12, getCurrentTime, omitCancelAndHold);
    this.attack = new MockAudioParam('attack', 0.003, getCurrentTime, omitCancelAndHold);
    this.release = new MockAudioParam('release', 0.25, getCurrentTime, omitCancelAndHold);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold = false) {
    super('biquadFilter');
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime, omitCancelAndHold);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime, omitCancelAndHold);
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

  constructor(getCurrentTime: () => number, omitCancelAndHold = false) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime, omitCancelAndHold);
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

type MockContextState = AudioContextState | 'interrupted';

interface MockAudioContextOptions {
  readonly initialState?: MockContextState;
  readonly initialTimeSec?: number;
  readonly sampleRate?: number;
  readonly resumeBehavior?: 'resolve' | 'pending';
  readonly omitCancelAndHold?: boolean;
}

class MockAudioContext {
  public state: MockContextState;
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

  public resumeCallCount = 0;
  public closeCallCount = 0;
  public failOscillatorAfter = -1;
  public failFilterAfter = -1;

  private readonly resumeBehavior: 'resolve' | 'pending';
  private readonly omitCancelAndHold: boolean;

  constructor(options?: MockAudioContextOptions) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.resumeBehavior = options?.resumeBehavior ?? 'resolve';
    this.omitCancelAndHold = options?.omitCancelAndHold ?? false;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    this.resumeCallCount += 1;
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
    this.closeCallCount += 1;
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(() => this.currentTime, this.omitCancelAndHold);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(() => this.currentTime, this.omitCancelAndHold);
    this.compressors.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    if (this.failFilterAfter === 0) {
      this.failFilterAfter = -1;
      throw new Error('Mock createBiquadFilter() injected mid-voice failure');
    }
    if (this.failFilterAfter > 0) {
      this.failFilterAfter -= 1;
    }
    const node = new MockBiquadFilterNode(() => this.currentTime, this.omitCancelAndHold);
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
    const node = new MockOscillatorNode(() => this.currentTime, this.omitCancelAndHold);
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

class MockOfflineAudioContext extends MockAudioContext {
  public startRendering(): Promise<MockAudioBuffer> {
    return Promise.resolve(new MockAudioBuffer(1, 128, this.sampleRate));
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

function assertFiniteParamSchedule(
  param: MockAudioParam,
  options?: { readonly strictlyPositive?: boolean; readonly nonNegative?: boolean },
): void {
  expect(Number.isFinite(param.value)).toBe(true);
  if (options?.strictlyPositive) {
    expect(param.value).toBeGreaterThan(0);
  }
  if (options?.nonNegative) {
    expect(param.value).toBeGreaterThanOrEqual(0);
  }
  for (const event of param.events) {
    expect(Number.isFinite(event.time)).toBe(true);
    expect(event.time).toBeGreaterThanOrEqual(0);
    if (event.value !== null) {
      expect(Number.isFinite(event.value)).toBe(true);
      if (event.kind === 'exponentialRampToValueAtTime' || options?.strictlyPositive) {
        expect(event.value).toBeGreaterThan(0);
      }
      if (options?.nonNegative) {
        expect(event.value).toBeGreaterThanOrEqual(0);
      }
    }
  }
}

function assertValidVoiceGraph(
  mockCtx: MockAudioContext,
  snapshot: VoiceSnapshot,
  minStartTimeSec: number,
  label: string,
): void {
  const bus = mockCtx.getBusNodes();
  const forbiddenTargets: MockAudioNode[] = [
    bus.ambienceGain,
    bus.masterGain,
    bus.compressor,
    mockCtx.destination,
  ];

  expect(snapshot.sources.length).toBeGreaterThan(0);
  expect(snapshot.gains.length).toBeGreaterThan(0);

  // Never bypass sfxGain into ambienceGain / masterGain / compressor / destination
  for (const node of snapshot.nodes) {
    for (const forbidden of forbiddenTargets) {
      expect(node.connectionHistory.includes(forbidden)).toBe(false);
    }
  }

  // Every source must have a directed path to sfxGain
  for (const source of snapshot.sources) {
    const visited = new Set<MockAudioNode>();
    const queue: MockAudioNode[] = [source];
    let reachesSfx = false;
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);
      for (const next of current.connectionHistory) {
        if (next === bus.sfxGain) {
          reachesSfx = true;
          break;
        }
        if (next instanceof MockAudioNode && !visited.has(next)) {
          queue.push(next);
        }
      }
      if (reachesSfx) {
        break;
      }
    }
    expect(reachesSfx).toBe(true);
  }

  // Oscillators: no harsh square/sawtooth, finite positive frequencies, valid start/stop
  for (const osc of snapshot.oscs) {
    expect(osc.type === 'sine' || osc.type === 'triangle').toBe(true);
    expect(osc.started).toBe(true);
    const startTime = requireDefined(osc.startTime, `${label} osc.startTime`);
    const stopTime = requireDefined(osc.stopTime, `${label} osc.stopTime`);
    expect(startTime).toBeGreaterThanOrEqual(minStartTimeSec - 1e-9);
    expect(stopTime).toBeGreaterThan(startTime);
    assertFiniteParamSchedule(osc.frequency, { strictlyPositive: true });
  }

  // Buffer sources: valid buffer, non-negative offset, positive duration within buffer length
  for (const bufSrc of snapshot.bufs) {
    expect(bufSrc.started).toBe(true);
    const buffer = requireDefined(bufSrc.buffer, `${label} buffer`);
    const startTime = requireDefined(bufSrc.startTime, `${label} buf.startTime`);
    const startOffset = requireDefined(bufSrc.startOffset, `${label} buf.startOffset`);
    const startDuration = requireDefined(bufSrc.startDuration, `${label} buf.startDuration`);
    expect(startTime).toBeGreaterThanOrEqual(minStartTimeSec - 1e-9);
    expect(startOffset).toBeGreaterThanOrEqual(0);
    expect(startDuration).toBeGreaterThan(0);
    expect(startOffset + startDuration).toBeLessThanOrEqual(buffer.duration + 1e-9);
  }

  for (const filter of snapshot.filters) {
    assertFiniteParamSchedule(filter.frequency, { strictlyPositive: true });
    assertFiniteParamSchedule(filter.Q, { strictlyPositive: true });
  }
  for (const gain of snapshot.gains) {
    assertFiniteParamSchedule(gain.gain, { nonNegative: true });
  }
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

/**
 * Evaluates the exact worst-case instantaneous summed amplitude entering `sfxGain`
 * across all active parallel branches over the lifetime of one or more captured voices.
 */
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

  // Dense 0.5ms uniform grid plus every exact automation event timestamp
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

function triggerAllEndedAndAssertClean(
  mockCtx: MockAudioContext,
  snapshot: VoiceSnapshot,
): void {
  const bus = mockCtx.getBusNodes();
  for (const src of snapshot.sources) {
    expect(src.onended).not.toBeNull();
    src.triggerEnded();
  }
  for (const src of snapshot.sources) {
    expect(src.onended).toBeNull();
    expect(src.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(src.activeConnections.size).toBe(0);
  }
  for (const node of snapshot.nodes) {
    expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(node.activeConnections.size).toBe(0);
  }
  // Persistent bus remains untouched and connected
  expect(bus.sfxGain.activeConnections.has(bus.masterGain)).toBe(true);
  expect(bus.ambienceGain.activeConnections.has(bus.masterGain)).toBe(true);
  expect(bus.masterGain.activeConnections.has(bus.compressor)).toBe(true);
  expect(bus.compressor.activeConnections.has(mockCtx.destination)).toBe(true);
}

describe('1. 5-Element synthesis topologies, strict routing, finite AudioParams, and leak-free cleanup', () => {
  it.each(ALL_ELEMENTS)(
    'synthesizes element "%s" with valid routing to sfxGain, finite positive params, and zero leaks on onended',
    (element) => {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const { played, snapshot } = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'neutral' }),
      );
      expect(played).toBe(true);
      assertValidVoiceGraph(mockCtx, snapshot, 3.0, `element:${element}`);

      // Partial onended disconnects only the finished source; final onended tears down every node.
      const firstSource = requireDefined(snapshot.sources[0], `${element} first source`);
      firstSource.triggerEnded();
      expect(firstSource.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(firstSource.activeConnections.size).toBe(0);

      for (let i = 1; i < snapshot.sources.length; i++) {
        requireDefined(snapshot.sources[i], `${element} source ${i}`).triggerEnded();
      }
      for (const node of snapshot.nodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      audio.dispose();
    },
  );

  it('produces 5 pairwise-distinct acoustic topologies and spectral profiles across metal, wood, water, fire, and earth', () => {
    const signatures = new Map<
      ElementId,
      {
        readonly oscSignature: string;
        readonly filterTypes: string;
        readonly noiseBufferCount: number;
        readonly usesWhiteNoise: boolean;
        readonly usesPinkNoise: boolean;
        readonly minOscHz: number;
        readonly maxOscHz: number;
        readonly snapshot: VoiceSnapshot;
        readonly whiteBuf: MockAudioBuffer;
        readonly pinkBuf: MockAudioBuffer;
      }
    >();

    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const whiteBuf = requireDefined(mockCtx.buffers[0], 'whiteNoiseBuffer');
      const pinkBuf = requireDefined(mockCtx.buffers[1], 'pinkNoiseBuffer');

      const { played, snapshot } = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'neutral' }),
      );
      expect(played).toBe(true);

      const oscStartHz = snapshot.oscs.map((o) =>
        Math.round(o.frequency.evaluateAt(requireDefined(o.startTime, 'osc start'))),
      );
      const oscSignature = snapshot.oscs
        .map(
          (o) =>
            `${o.type}:${Math.round(o.frequency.evaluateAt(requireDefined(o.startTime, 'osc start')))}`,
        )
        .join('|');
      const filterTypes = snapshot.filters.map((f) => f.type).join('|');
      const usesWhiteNoise = snapshot.bufs.some((b) => b.buffer === whiteBuf);
      const usesPinkNoise = snapshot.bufs.some((b) => b.buffer === pinkBuf);

      signatures.set(element, {
        oscSignature,
        filterTypes,
        noiseBufferCount: snapshot.bufs.length,
        usesWhiteNoise,
        usesPinkNoise,
        minOscHz: Math.min(...oscStartHz),
        maxOscHz: Math.max(...oscStartHz),
        snapshot,
        whiteBuf,
        pinkBuf,
      });

      triggerAllEndedAndAssertClean(mockCtx, snapshot);
      audio.dispose();
    }

    // Verify all 10 pairwise combinations have distinct composite topology signatures
    const compositeKeys = ALL_ELEMENTS.map((el) => {
      const sig = requireDefined(signatures.get(el), el);
      return `${sig.oscSignature}::${sig.filterTypes}::w=${sig.usesWhiteNoise}:p=${sig.usesPinkNoise}:n=${sig.noiseBufferCount}`;
    });
    expect(new Set(compositeKeys).size).toBe(5);

    // Also verify oscillator topology alone AND filter topology alone distinguish the 5 elements
    const oscSignatures = ALL_ELEMENTS.map((el) => requireDefined(signatures.get(el), el).oscSignature);
    expect(new Set(oscSignatures).size).toBe(5);

    const filterTopologies = ALL_ELEMENTS.map((el) => requireDefined(signatures.get(el), el).filterTypes);
    expect(new Set(filterTopologies).size).toBe(5);

    // Element-specific acoustic craft verification:
    // 1. Metal: white-noise HP + BP (3200→4800Hz, Q=3.5) + twin bright inharmonic sine blade partials + LP <= 5400Hz
    const metal = requireDefined(signatures.get('metal'), 'metal');
    expect(metal.usesWhiteNoise).toBe(true);
    expect(metal.usesPinkNoise).toBe(false);
    expect(metal.snapshot.oscs).toHaveLength(2);
    expect(metal.snapshot.oscs.map((o) => o.type)).toEqual(['sine', 'sine']);
    expect(metal.snapshot.oscs[0]?.frequency.evaluateAt(4.0)).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);
    expect(metal.snapshot.oscs[1]?.frequency.evaluateAt(4.0)).toBeCloseTo(
      PENTATONIC_D_HZ.D5 * 2.42,
      1,
    );
    const metalLp = requireDefined(
      metal.snapshot.filters.find((f) => f.type === 'lowpass'),
      'metal masterLp',
    );
    const metalBp = requireDefined(
      metal.snapshot.filters.find((f) => f.type === 'bandpass'),
      'metal scrapeBp',
    );
    expect(metalLp.frequency.evaluateAt(4.0)).toBeLessThanOrEqual(5400);
    expect(metalBp.frequency.evaluateAt(4.0)).toBeCloseTo(3200, 1);
    expect(metalBp.frequency.evaluateAt(4.045)).toBeCloseTo(4800, 1);
    expect(metalBp.Q.value).toBeCloseTo(3.5, 2);

    // 2. Wood: pink-noise bamboo whip BP (520→1650Hz, Q=2.6) + triangle G3→D3 + sine D4 + LP 1600Hz
    const wood = requireDefined(signatures.get('wood'), 'wood');
    expect(wood.usesPinkNoise).toBe(true);
    expect(wood.usesWhiteNoise).toBe(false);
    expect(wood.snapshot.oscs.map((o) => o.type)).toEqual(['triangle', 'sine']);
    expect(wood.snapshot.oscs[0]?.frequency.evaluateAt(4.0)).toBeCloseTo(PENTATONIC_D_HZ.G3, 2);
    expect(wood.snapshot.oscs[1]?.frequency.evaluateAt(4.008)).toBeCloseTo(PENTATONIC_D_HZ.D4, 2);
    const woodLp = requireDefined(
      wood.snapshot.filters.find((f) => f.type === 'lowpass'),
      'wood lp',
    );
    const woodBp = requireDefined(
      wood.snapshot.filters.find((f) => f.type === 'bandpass'),
      'wood whipBp',
    );
    expect(woodLp.frequency.evaluateAt(4.0)).toBeCloseTo(1600, 1);
    expect(woodBp.Q.value).toBeCloseTo(2.6, 2);
    expect(woodBp.frequency.evaluateAt(4.0)).toBeCloseTo(520, 1);
    expect(woodBp.frequency.evaluateAt(4.0 + 0.085 * 0.58)).toBeCloseTo(1650, 1);

    // 3. Water: arched liquid sine bubble (290→640→360Hz) + pink-noise BP (400→1350→480Hz, Q=3.2) + trailing white foam (HP 1800 + LP 4800)
    const water = requireDefined(signatures.get('water'), 'water');
    expect(water.usesPinkNoise).toBe(true);
    expect(water.usesWhiteNoise).toBe(true);
    expect(water.snapshot.oscs).toHaveLength(1);
    const bubbleOsc = requireDefined(water.snapshot.oscs[0], 'water bubbleOsc');
    expect(bubbleOsc.type).toBe('sine');
    expect(bubbleOsc.frequency.evaluateAt(4.0)).toBeCloseTo(290, 1);
    expect(bubbleOsc.frequency.evaluateAt(4.0 + 0.12 * 0.45)).toBeCloseTo(640, 1);
    expect(bubbleOsc.frequency.evaluateAt(4.0 + 0.12)).toBeCloseTo(360, 1);
    const waterBp = requireDefined(
      water.snapshot.filters.find((f) => f.type === 'bandpass'),
      'water waveBp',
    );
    const waterHp = requireDefined(
      water.snapshot.filters.find((f) => f.type === 'highpass'),
      'water foamHp',
    );
    const waterLp = requireDefined(
      water.snapshot.filters.find((f) => f.type === 'lowpass'),
      'water foamLp',
    );
    expect(waterBp.Q.value).toBeCloseTo(3.2, 2);
    expect(waterBp.frequency.evaluateAt(4.0)).toBeCloseTo(400, 1);
    expect(waterHp.frequency.evaluateAt(4.024)).toBeCloseTo(1800, 1);
    expect(waterLp.frequency.evaluateAt(4.024)).toBeCloseTo(4800, 1);

    // 4. Fire: pink-noise surging LP (220→980→260Hz, Q=1.4) + triangle hearth rumble (145→62Hz) + staggered white ember pops (BP ~2600Hz, 22ms apart)
    const fire = requireDefined(signatures.get('fire'), 'fire');
    expect(fire.usesPinkNoise).toBe(true);
    expect(fire.usesWhiteNoise).toBe(true);
    expect(fire.noiseBufferCount).toBe(3); // 1 pink whoosh + 2 staggered light ember pops
    expect(fire.snapshot.oscs).toHaveLength(1);
    expect(fire.snapshot.oscs[0]?.type).toBe('triangle');
    expect(fire.snapshot.oscs[0]?.frequency.evaluateAt(4.0)).toBeCloseTo(145, 1);
    const fireEmberBufs = fire.snapshot.bufs.filter((b) => b.buffer === fire.whiteBuf);
    expect(fireEmberBufs).toHaveLength(2);
    expect(
      requireDefined(fireEmberBufs[1]?.startTime, 'ember1') -
        requireDefined(fireEmberBufs[0]?.startTime, 'ember0'),
    ).toBeCloseTo(0.022, 4);

    // 5. Earth: dark LP-only sub sine (135→38Hz) + triangle stone (92→44Hz, LP 360Hz) + pink basalt crunch (LP 520Hz)
    const earth = requireDefined(signatures.get('earth'), 'earth');
    expect(earth.usesPinkNoise).toBe(true);
    expect(earth.usesWhiteNoise).toBe(false);
    expect(earth.snapshot.oscs.map((o) => o.type)).toEqual(['sine', 'triangle']);
    expect(earth.snapshot.oscs[0]?.frequency.evaluateAt(4.0)).toBeCloseTo(135, 1);
    expect(earth.snapshot.oscs[1]?.frequency.evaluateAt(4.0)).toBeCloseTo(92, 1);
    expect(earth.snapshot.filters.every((f) => f.type === 'lowpass')).toBe(true);
    expect(earth.maxOscHz).toBeLessThan(metal.minOscHz);
  });

  it('adds element-specific ultimate/crit flourishes (metal 3.71x shimmer, fire 3rd ember pop, earth +65ms rock-fall)', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Metal ultimate adds 3.71x (~2179Hz) shimmer
    const metalUlt = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'ultimate', relation: 'neutral' }),
    );
    expect(metalUlt.played).toBe(true);
    expect(
      metalUlt.snapshot.oscs.some(
        (o) =>
          Math.abs(o.frequency.evaluateAt(requireDefined(o.startTime, 'metal shimmer')) - PENTATONIC_D_HZ.D5 * 3.71) <
          1.0,
      ),
    ).toBe(true);

    // Fire heavy/ultimate adds 3rd ember crackle pop
    mockCtx.advanceTime(0.5);
    const whiteBuf = requireDefined(mockCtx.buffers[0], 'whiteBuf');
    const fireHeavy = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
    );
    expect(fireHeavy.played).toBe(true);
    expect(fireHeavy.snapshot.bufs.filter((b) => b.buffer === whiteBuf)).toHaveLength(3);

    // Earth ultimate adds delayed secondary rock-fall rumble at +65ms
    mockCtx.advanceTime(0.5);
    const pinkBuf = requireDefined(mockCtx.buffers[1], 'pinkBuf');
    const earthUlt = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'earth', tier: 'ultimate', relation: 'neutral' }),
    );
    expect(earthUlt.played).toBe(true);
    const earthPinkBufs = earthUlt.snapshot.bufs.filter((b) => b.buffer === pinkBuf);
    expect(earthPinkBufs).toHaveLength(2);
    expect(
      requireDefined(earthPinkBufs[1]?.startTime, 'rockFall start') -
        requireDefined(earthPinkBufs[0]?.startTime, 'crunch start'),
    ).toBeCloseTo(0.065, 4);

    audio.dispose();
  });
});

describe('2. Tier, relation, and crit dynamic hierarchy', () => {
  it('monotonically increases peak gain and enriches harmonic layers across light < heavy < ultimate and disadvantage < neutral < advantage < isCrit for every element', () => {
    // Verify true summed-bus peak monotonicity across the full 3x3x2 matrix on real synthesized voices
    for (const element of ALL_ELEMENTS) {
      const matrixCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
      const matrixAudio = new NightcodexAudio({ createContext: () => matrixCtx.asAudioContext() });
      expect(matrixAudio.unlock()).toBe(true);

      const measurePeak = (
        tier: CombatAudioTier,
        relation: CombatAudioRelation,
        isCrit: boolean,
      ): number => {
        matrixCtx.advanceTime(0.5);
        const { played, snapshot } = captureVoice(matrixCtx, () =>
          matrixAudio.playElementalCombatSfx({ element, tier, relation, isCrit }),
        );
        expect(played).toBe(true);
        return measureSummedPeakIntoBus(matrixCtx, snapshot);
      };

      for (const relation of ALL_RELATIONS) {
        for (const isCrit of [false, true]) {
          const light = measurePeak('light', relation, isCrit);
          const heavy = measurePeak('heavy', relation, isCrit);
          const ultimate = measurePeak('ultimate', relation, isCrit);
          expect(light).toBeLessThan(heavy);
          expect(heavy).toBeLessThan(ultimate);
          expect(ultimate).toBeLessThan(0.32); // Strictly below hero accents (0.34–0.40)
        }
      }

      for (const tier of ALL_TIERS) {
        const dis = measurePeak(tier, 'disadvantage', false);
        const neu = measurePeak(tier, 'neutral', false);
        const adv = measurePeak(tier, 'advantage', false);
        const crit = measurePeak(tier, 'neutral', true);
        expect(dis).toBeLessThan(neu);
        expect(neu).toBeLessThan(adv);
        expect(adv).toBeLessThan(crit);
      }

      matrixAudio.dispose();
    }

    // Verify operationally through NightcodexAudio for all 5 elements
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const bus = mockCtx.getBusNodes();

      const run = (params: ElementalCombatSfxParams): VoiceSnapshot => {
        mockCtx.advanceTime(0.5);
        const startT = mockCtx.currentTime;
        const { played, snapshot } = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx(params),
        );
        expect(played).toBe(true);
        assertValidVoiceGraph(mockCtx, snapshot, startT, `${element}:${JSON.stringify(params)}`);
        return snapshot;
      };

      const lightDis = run({ element, tier: 'light', relation: 'disadvantage' });
      const lightNeu = run({ element, tier: 'light', relation: 'neutral' });
      const heavyNeu = run({ element, tier: 'heavy', relation: 'neutral' });
      const lightAdv = run({ element, tier: 'light', relation: 'advantage' });

      // Routine light/heavy neutral hits must NOT duck ambience
      expect(bus.ambienceGain.gain.events).toHaveLength(0);

      const ultNeu = run({ element, tier: 'ultimate', relation: 'neutral' });
      const ducksAfterUlt = bus.ambienceGain.gain.events.length;
      expect(ducksAfterUlt).toBeGreaterThan(0);

      const lightCrit = run({ element, tier: 'light', relation: 'neutral', isCrit: true });
      expect(bus.ambienceGain.gain.events.length).toBeGreaterThan(ducksAfterUlt);

      // Peak gain monotonicity: light+dis < light+neu < heavy+neu < ult+neu < isCrit
      expect(lightDis.maxPeakGain).toBeLessThan(lightNeu.maxPeakGain);
      expect(lightNeu.maxPeakGain).toBeLessThan(heavyNeu.maxPeakGain);
      expect(heavyNeu.maxPeakGain).toBeLessThan(ultNeu.maxPeakGain);
      expect(ultNeu.maxPeakGain).toBeLessThan(lightCrit.maxPeakGain);

      // Relation monotonicity: dis < neu < adv < crit
      expect(lightDis.maxPeakGain).toBeLessThan(lightNeu.maxPeakGain);
      expect(lightNeu.maxPeakGain).toBeLessThan(lightAdv.maxPeakGain);
      expect(lightAdv.maxPeakGain).toBeLessThan(lightCrit.maxPeakGain);

      // Disadvantage dampens LP filter cutoff and shortens decay relative to neutral;
      // heavier tiers lengthen decay tails monotonically.
      const disLp = lightDis.filters.find((f) => f.type === 'lowpass');
      const neuLp = lightNeu.filters.find((f) => f.type === 'lowpass');
      if (disLp !== undefined && neuLp !== undefined) {
        const disCut = disLp.frequency.events[0]?.value ?? disLp.frequency.value;
        const neuCut = neuLp.frequency.events[0]?.value ?? neuLp.frequency.value;
        expect(disCut).toBeCloseTo(neuCut * 0.72, 1);
      }
      const durationOf = (snap: VoiceSnapshot): number => {
        const minStart = Math.min(
          ...snap.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
        );
        return snap.maxEndTime - minStart;
      };
      expect(durationOf(lightDis)).toBeLessThan(durationOf(lightNeu));
      expect(durationOf(lightNeu)).toBeLessThan(durationOf(heavyNeu));
      expect(durationOf(heavyNeu)).toBeLessThan(durationOf(ultNeu));

      // Richer harmonic layers: advantage & ultimate add pentatonic bloom; crit adds bronze A4 + 2.76x + snap
      expect(lightAdv.oscs.length).toBeGreaterThan(lightNeu.oscs.length);
      expect(ultNeu.oscs.length).toBeGreaterThan(heavyNeu.oscs.length);
      expect(lightCrit.oscs.length).toBeGreaterThanOrEqual(lightNeu.oscs.length + 3);
      expect(
        lightCrit.oscs.some(
          (o) =>
            Math.abs(o.frequency.evaluateAt(requireDefined(o.startTime, 'crit bronze')) - PENTATONIC_D_HZ.A4) <
            0.5,
        ),
      ).toBe(true);
      expect(
        lightCrit.oscs.some(
          (o) =>
            Math.abs(
              o.frequency.evaluateAt(requireDefined(o.startTime, 'crit overtone')) -
                PENTATONIC_D_HZ.A4 * 2.76,
            ) < 0.5,
        ),
      ).toBe(true);

      // Strictly below hero boss-gong peak (0.40) on BOTH single-node peak AND true summed amplitude
      mockCtx.advanceTime(1.0);
      const gongCap = captureVoice(mockCtx, () => audio.playCue('boss-gong'));
      expect(gongCap.played).toBe(true);
      expect(lightCrit.maxPeakGain).toBeLessThan(gongCap.snapshot.maxPeakGain);

      // Verify true time-domain summed peak entering sfxGain matches spec dynamic landmarks
      const sumLightDis = measureSummedPeakIntoBus(mockCtx, lightDis);
      const sumLightNeu = measureSummedPeakIntoBus(mockCtx, lightNeu);
      const sumHeavyNeu = measureSummedPeakIntoBus(mockCtx, heavyNeu);
      const sumLightAdv = measureSummedPeakIntoBus(mockCtx, lightAdv);
      const sumUltNeu = measureSummedPeakIntoBus(mockCtx, ultNeu);
      const sumLightCrit = measureSummedPeakIntoBus(mockCtx, lightCrit);

      expect(sumLightDis).toBeGreaterThanOrEqual(0.065);
      expect(sumLightDis).toBeLessThanOrEqual(0.09);
      expect(sumLightNeu).toBeGreaterThanOrEqual(0.095);
      expect(sumLightNeu).toBeLessThanOrEqual(0.125);
      expect(sumHeavyNeu).toBeGreaterThanOrEqual(0.135);
      expect(sumHeavyNeu).toBeLessThanOrEqual(0.165);
      expect(sumUltNeu).toBeGreaterThanOrEqual(0.17);
      expect(sumUltNeu).toBeLessThanOrEqual(0.21);
      expect(sumLightCrit).toBeGreaterThanOrEqual(0.205);
      expect(sumLightCrit).toBeLessThanOrEqual(0.245);

      expect(sumLightDis).toBeLessThan(sumLightNeu);
      expect(sumLightNeu).toBeLessThan(sumHeavyNeu);
      expect(sumHeavyNeu).toBeLessThan(sumUltNeu);
      expect(sumUltNeu).toBeLessThan(sumLightCrit);
      expect(sumLightNeu).toBeLessThan(sumLightAdv);
      expect(sumLightAdv).toBeLessThan(sumLightCrit);

      audio.dispose();
    }
  });

  it('keeps true summed peak entering sfxGain strictly below hero accents (< 0.34) across all 90 element/tier/relation/crit combinations and 5-voice AoE bursts', () => {
    for (const element of ALL_ELEMENTS) {
      for (const tier of ALL_TIERS) {
        for (const relation of ALL_RELATIONS) {
          for (const isCrit of [false, true]) {
            const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
            const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
            expect(audio.unlock()).toBe(true);

            const { played, snapshot } = captureVoice(mockCtx, () =>
              audio.playElementalCombatSfx({ element, tier, relation, isCrit }),
            );
            expect(played).toBe(true);
            const summedPeak = measureSummedPeakIntoBus(mockCtx, snapshot);
            expect(summedPeak).toBeGreaterThan(0.05);
            // Strictly below all 3 hero accents (unit-defeat ~0.34, bind-success ~0.36, boss-gong 0.40)
            expect(summedPeak).toBeLessThan(0.32);

            audio.dispose();
          }
        }
      }
    }

    // Worst-case 5-voice simultaneous AoE burst (4 heavy hits + 1 ultimate advantage crit) stays clean after sfxGain
    const burstCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const burstAudio = new NightcodexAudio({ createContext: () => burstCtx.asAudioContext() });
    expect(burstAudio.unlock()).toBe(true);

    const burstSnaps: VoiceSnapshot[] = [];
    const burstCalls: readonly ElementalCombatSfxParams[] = [
      { element: 'metal', tier: 'heavy', relation: 'neutral' },
      { element: 'wood', tier: 'heavy', relation: 'neutral' },
      { element: 'water', tier: 'heavy', relation: 'neutral' },
      { element: 'earth', tier: 'heavy', relation: 'neutral' },
      { element: 'fire', tier: 'ultimate', relation: 'advantage', isCrit: true },
    ];
    for (const params of burstCalls) {
      const res = captureVoice(burstCtx, () => burstAudio.playElementalCombatSfx(params));
      expect(res.played).toBe(true);
      burstSnaps.push(res.snapshot);
    }
    const burstSumBeforeSfxBus = measureSummedPeakIntoBus(burstCtx, burstSnaps);
    // After sfxGain (0.7), worst-case 5-voice constructive peak stays well below 1.0 full-scale clipping
    expect(burstSumBeforeSfxBus * AUDIO_GAIN_DEFAULTS.sfx).toBeLessThan(0.75);
    burstAudio.dispose();
  });

  it('clamps delaySec safely into [0, 0.85] and sanitizes negative/non-finite delays', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const normalDelay = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'water', delaySec: 0.25 }),
    );
    expect(normalDelay.played).toBe(true);
    expect(normalDelay.snapshot.oscs[0]?.startTime).toBeCloseTo(5.25, 6);

    const clampedHigh = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'wood', delaySec: 9.5 }),
    );
    expect(clampedHigh.played).toBe(true);
    expect(clampedHigh.snapshot.oscs[0]?.startTime).toBeCloseTo(5.85, 6);

    mockCtx.advanceTime(1.5);
    const negDelay = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'earth', delaySec: -2.0 }),
    );
    expect(negDelay.played).toBe(true);
    expect(negDelay.snapshot.oscs[0]?.startTime).toBeCloseTo(6.5, 6);

    mockCtx.advanceTime(0.5);
    const nanDelay = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'fire', delaySec: Number.NaN }),
    );
    expect(nanDelay.played).toBe(true);
    expect(nanDelay.snapshot.oscs[0]?.startTime).toBeCloseTo(7.0, 6);

    audio.dispose();
  });
});

describe('3. Level-up pentatonic jade-bell fanfare (playLevelUpCue)', () => {
  it('plays ascending D4 → A4 → D5 chimes spaced 70ms with 2nd harmonic shimmer, smooth 3200→1800Hz LP, ambience ducking, and clean onended teardown', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const bus = mockCtx.getBusNodes();
    const { played, snapshot } = captureVoice(mockCtx, () => audio.playLevelUpCue());
    expect(played).toBe(true);

    assertValidVoiceGraph(mockCtx, snapshot, 2.0, 'level-up');

    // 3 fundamentals + 3 second-harmonic shimmers = 6 sine oscillators, plus 3 breathy strike noise bursts
    expect(snapshot.oscs).toHaveLength(6);
    expect(snapshot.bufs).toHaveLength(3);

    const fundamentals = [0, 2, 4].map((idx) =>
      requireDefined(snapshot.oscs[idx], `level-up fund ${idx}`),
    );
    const harmonics = [1, 3, 5].map((idx) =>
      requireDefined(snapshot.oscs[idx], `level-up harm ${idx}`),
    );

    expect(
      fundamentals.map((o) => o.frequency.evaluateAt(requireDefined(o.startTime, 'start'))),
    ).toEqual([PENTATONIC_D_HZ.D4, PENTATONIC_D_HZ.A4, PENTATONIC_D_HZ.D5]);

    for (let i = 0; i < 3; i++) {
      const f = requireDefined(fundamentals[i], `f${i}`);
      const h = requireDefined(harmonics[i], `h${i}`);
      const tStart = requireDefined(f.startTime, `tStart${i}`);
      expect(tStart).toBeCloseTo(2.0 + i * 0.07, 6);
      expect(h.frequency.evaluateAt(tStart)).toBeCloseTo(f.frequency.evaluateAt(tStart) * 2, 4);
    }

    // Smooth lowpass sweeping 3200Hz → 1800Hz across ~680ms tail
    const fanfareLp = requireDefined(
      snapshot.filters.find((f) => f.type === 'lowpass'),
      'fanfareLp',
    );
    expect(fanfareLp.frequency.evaluateAt(2.0)).toBeCloseTo(3200, 1);
    expect(fanfareLp.frequency.evaluateAt(2.68)).toBeCloseTo(1800, 1);
    expect(snapshot.maxEndTime - 2.0).toBeGreaterThanOrEqual(0.65);
    expect(snapshot.maxEndTime - 2.0).toBeLessThanOrEqual(0.75);

    // True summed envelope peak entering sfxGain stays calibrated around ~0.24 (strictly below hero accents 0.34–0.40)
    const levelUpSummedPeak = measureSummedPeakIntoBus(mockCtx, snapshot);
    expect(levelUpSummedPeak).toBeGreaterThanOrEqual(0.21);
    expect(levelUpSummedPeak).toBeLessThanOrEqual(0.27);

    // Triggers ambience ducking cleanly (-6dB ramp down at +0.2s, recovery at +1.0s)
    expect(bus.ambienceGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.5, time: 2.2 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience, time: 3.0 },
    ]);

    triggerAllEndedAndAssertClean(mockCtx, snapshot);

    // Supports clamped delaySec
    const delayed = captureVoice(mockCtx, () => audio.playLevelUpCue(0.3));
    expect(delayed.played).toBe(true);
    expect(delayed.snapshot.oscs[0]?.startTime).toBeCloseTo(2.3, 6);
    triggerAllEndedAndAssertClean(mockCtx, delayed.snapshot);

    audio.dispose();
  });
});

describe('4. CombatBurstLimiter & burst concurrency rate-limiting', () => {
  it('enforces exact window bounds, smooth sqrt gainScale ducking, clock-reset resilience, high-priority survival, and rollback/reset', () => {
    const limiter = new CombatBurstLimiter();
    expect(limiter.windowSec).toBe(DEFAULT_COMBAT_BURST_LIMITER_CONFIG.windowSec);
    expect(limiter.maxSameElementInWindow).toBe(2);
    expect(limiter.maxTotalCombatInWindow).toBe(4);

    expect(resolveCombatPriority({ element: 'fire', tier: 'light', relation: 'neutral' })).toBe('normal');
    expect(resolveCombatPriority({ element: 'fire', tier: 'heavy', relation: 'disadvantage' })).toBe('normal');
    expect(resolveCombatPriority({ element: 'fire', tier: 'ultimate' })).toBe('high');
    expect(resolveCombatPriority({ element: 'fire', relation: 'advantage' })).toBe('high');
    expect(resolveCombatPriority({ element: 'fire', isCrit: true })).toBe('high');

    // Smooth sqrt ducking across 4 mixed hits + 5th high-priority hit
    const r0 = limiter.tryAcquire('metal', 1.0, 'normal');
    const r1 = limiter.tryAcquire('wood', 1.0, 'normal');
    const r2 = limiter.tryAcquire('water', 1.0, 'normal');
    const r3 = limiter.tryAcquire('fire', 1.0, 'normal');
    const r4Normal = limiter.tryAcquire('earth', 1.0, 'normal');
    const r4High = limiter.tryAcquire('earth', 1.0, 'high');
    const r5High = limiter.tryAcquire('metal', 1.0, 'high');

    expect(r0).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });
    expect(r1.allowed).toBe(true);
    expect(r1.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 0.75), 6);
    expect(r1.pitchDetuneRatio).toBeCloseTo(1.014, 6);
    expect(r2.allowed).toBe(true);
    expect(r2.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 1.5), 6);
    expect(r2.pitchDetuneRatio).toBeCloseTo(0.986, 6);
    expect(r3.allowed).toBe(true);
    expect(r3.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2.25), 6);
    expect(r3.pitchDetuneRatio).toBeCloseTo(1.021, 6);
    expect(r4Normal).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });
    expect(r4High.allowed).toBe(true);
    expect(r4High.gainScale).toBeCloseTo(0.5, 6);
    expect(r4High.pitchDetuneRatio).toBeCloseTo(0.979, 6);
    expect(r5High).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    // Boundary check: still blocked at +84ms, reopened at exact +85ms
    expect(limiter.tryAcquire('metal', 1.084, 'normal').allowed).toBe(false);
    const reopened = limiter.tryAcquire('metal', 1.085, 'normal');
    expect(reopened).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });

    // Minor backward delay within 0.5s does NOT reset clock; clock jump < lastSeenSec - 0.5 DOES reset
    limiter.reset();
    expect(limiter.tryAcquire('fire', 10.0, 'normal').allowed).toBe(true);
    expect(limiter.tryAcquire('fire', 10.0, 'normal').allowed).toBe(true);
    expect(limiter.tryAcquire('fire', 10.0, 'normal').allowed).toBe(false);
    // Out-of-order minor delay (-0.2s, not a clock reset) works without clearing 10.0 entries
    expect(limiter.tryAcquire('fire', 9.8, 'normal').allowed).toBe(true);
    expect(limiter.tryAcquire('fire', 10.0, 'normal').allowed).toBe(false);
    // Real clock reset (< 10.0 - 0.5 = 9.5) clears history cleanly
    expect(limiter.tryAcquire('fire', 2.0, 'normal')).toEqual({
      allowed: true,
      gainScale: 1,
      pitchDetuneRatio: 1,
    });

    // Rollback releases failed acquisition cleanly
    limiter.reset();
    expect(limiter.tryAcquire('water', 5.0, 'normal')).toEqual({
      allowed: true,
      gainScale: 1,
      pitchDetuneRatio: 1,
    });
    limiter.rollbackLast('water', 5.0);
    expect(limiter.tryAcquire('water', 5.0, 'normal')).toEqual({
      allowed: true,
      gainScale: 1,
      pitchDetuneRatio: 1,
    });

    // Large custom maxTotal still clamps gainScale cleanly to >= 0.45
    const wideLimiter = new CombatBurstLimiter({
      windowSec: 0.1,
      maxSameElementInWindow: 10,
      maxTotalCombatInWindow: 10,
    });
    let lastScale = 1;
    for (let i = 0; i < 10; i++) {
      const acq = wideLimiter.tryAcquire('metal', 1.0, 'normal');
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBeGreaterThanOrEqual(0.45);
      expect(acq.gainScale).toBeLessThanOrEqual(lastScale);
      lastScale = acq.gainScale;
    }
    expect(lastScale).toBeCloseTo(0.45, 6);

    // Invalid config falls back safely to defaults
    const badLimiter = new CombatBurstLimiter({
      windowSec: Number.NaN,
      maxSameElementInWindow: 0,
      maxTotalCombatInWindow: -5,
    });
    expect(badLimiter.windowSec).toBe(DEFAULT_COMBAT_BURST_LIMITER_CONFIG.windowSec);
    expect(badLimiter.maxSameElementInWindow).toBe(2);
    expect(badLimiter.maxTotalCombatInWindow).toBe(4);
  });

  it('caps 8 simultaneous same-element hits at 2 (0 nodes for dropped), caps 10 mixed hits at 4, reopens after 90ms, and lets high-priority crits/ultimates survive clutter', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. 8 simultaneous same-element ('fire') normal hits -> at most 2 play, 6 drop with 0 spawned nodes, gain ducks smoothly
    const firePeaks: number[] = [];
    let firePlayed = 0;
    for (let i = 0; i < 8; i++) {
      const nodesBefore = mockCtx.allNodes.length;
      const res = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' }),
      );
      if (res.played) {
        firePlayed += 1;
        firePeaks.push(res.snapshot.maxPeakGain);
      } else {
        expect(mockCtx.allNodes.length).toBe(nodesBefore);
      }
    }
    expect(firePlayed).toBe(2);
    expect(firePeaks).toHaveLength(2);
    expect(requireDefined(firePeaks[1], '2nd fire peak')).toBeLessThan(
      requireDefined(firePeaks[0], '1st fire peak'),
    );
    expect(
      requireDefined(firePeaks[1], '2nd fire peak') / requireDefined(firePeaks[0], '1st fire peak'),
    ).toBeCloseTo(1 / Math.sqrt(1.75), 4);

    // 2. Advance past 90ms after the 2nd staggered fire voice (+22ms -> 4.022 + 0.093 = 4.115) -> window reopens cleanly for 10 mixed-element normal hits -> capped at 4
    mockCtx.advanceTime(0.115);
    const mixedOrder: readonly ElementId[] = [
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    let mixedPlayed = 0;
    const mixedSummedPeaks: number[] = [];
    for (const el of mixedOrder) {
      const nodesBefore = mockCtx.allNodes.length;
      const res = captureVoice(mockCtx, () =>
        audio.playElementalCombatSfx({ element: el, tier: 'light', relation: 'neutral' }),
      );
      if (res.played) {
        mixedPlayed += 1;
        mixedSummedPeaks.push(measureSummedPeakIntoBus(mockCtx, res.snapshot));
      } else {
        expect(mockCtx.allNodes.length).toBe(nodesBefore);
      }
    }
    expect(mixedPlayed).toBe(4);
    expect(mixedSummedPeaks).toHaveLength(4);
    // All 4 played with smooth decreasing burst gainScale (1 / sqrt(1 + i * 0.75)) across calibrated summed-envelope peaks
    for (let i = 1; i < mixedSummedPeaks.length; i++) {
      expect(requireDefined(mixedSummedPeaks[i], `mixedSummed[${i}]`)).toBeLessThan(
        requireDefined(mixedSummedPeaks[i - 1], `mixedSummed[${i - 1}]`),
      );
    }
    expect(
      requireDefined(mixedSummedPeaks[3], 'mixedSummed[3]') /
        requireDefined(mixedSummedPeaks[0], 'mixedSummed[0]'),
    ).toBeLessThan(0.65);

    // 3. High-priority crit survives 4-hit normal clutter in the exact same window!
    const critNodesBefore = mockCtx.allNodes.length;
    expect(
      audio.playElementalCombatSfx({ element: 'metal', tier: 'light', isCrit: true }),
    ).toBe(true);
    expect(mockCtx.allNodes.length).toBeGreaterThan(critNodesBefore);

    // 6th hit (even high-priority ultimate) in the same 85ms window is blocked to protect against extreme AoE floods
    const floodNodesBefore = mockCtx.allNodes.length;
    expect(
      audio.playElementalCombatSfx({ element: 'earth', tier: 'ultimate', isCrit: true }),
    ).toBe(false);
    expect(mockCtx.allNodes.length).toBe(floodNodesBefore);

    // 4. Advance past 90ms after the 5th staggered voice (+88ms -> +0.185 total) -> window reopens cleanly at full gainScale (1.0)
    mockCtx.advanceTime(0.185);
    const freshFire = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' }),
    );
    expect(freshFire.played).toBe(true);
    expect(freshFire.snapshot.maxPeakGain).toBeCloseTo(
      requireDefined(firePeaks[0], 'baseline fire peak'),
      6,
    );

    // High-priority ultimate survives same-element clutter (after 2 normal wood hits)
    mockCtx.advanceTime(0.15);
    expect(audio.playElementalCombatSfx({ element: 'wood', tier: 'light' })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'wood', tier: 'light' })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'wood', tier: 'light' })).toBe(false);
    expect(audio.playElementalCombatSfx({ element: 'wood', tier: 'ultimate' })).toBe(true);

    // Interleaved immediate (delaySec: 0) and far-delayed (delaySec: 0.85) hits on the same frame
    // must NOT falsely reset the burst limiter or wipe each other's window quotas.
    mockCtx.advanceTime(1.5);
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.85 })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.0 })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.85 })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.0 })).toBe(true);
    // Both t+0.0 and t+0.85 windows now have 2 water hits -> 3rd in either bucket must be blocked!
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.85 })).toBe(false);
    expect(audio.playElementalCombatSfx({ element: 'water', delaySec: 0.0 })).toBe(false);

    // Multi-wave staggered AoE schedule across the full 0.85s delay span (9 waves × 3 hits = 27 entries)
    // must NOT prematurely evict the earliest wave's quota at delaySec: 0.0.
    mockCtx.advanceTime(2.0);
    for (let wave = 0; wave < 9; wave++) {
      const delaySec = wave * 0.095;
      expect(audio.playElementalCombatSfx({ element: 'metal', delaySec })).toBe(true);
      expect(audio.playElementalCombatSfx({ element: 'metal', delaySec })).toBe(true);
      expect(audio.playElementalCombatSfx({ element: 'wood', delaySec })).toBe(true);
    }
    // Wave 0 (delaySec: 0) still retains its 2 metal hits -> 3rd metal hit at delaySec: 0 MUST be blocked!
    expect(audio.playElementalCombatSfx({ element: 'metal', delaySec: 0 })).toBe(false);

    audio.dispose();
  });
});

describe('5. Fault rollback, lifecycle guards, OfflineAudioContext, and dispose() cleanup', () => {
  it('rolls back partial nodes cleanly on mid-voice faults without ducking ambience or polluting burst limiter quota', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const bus = mockCtx.getBusNodes();

    // 1. Mid-voice fault on playElementalCombatSfx (2nd oscillator throws after 1st osc & filters created)
    const nodesBeforeElemFault = mockCtx.allNodes.length;
    const ducksBeforeElemFault = bus.ambienceGain.gain.events.length;
    mockCtx.failOscillatorAfter = 1;
    expect(
      audio.playElementalCombatSfx({ element: 'metal', tier: 'ultimate', isCrit: true }),
    ).toBe(false);
    expect(bus.ambienceGain.gain.events.length).toBe(ducksBeforeElemFault);
    for (const node of mockCtx.allNodes.slice(nodesBeforeElemFault)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // Limiter slot was rolled back: two subsequent normal metal hits at the exact same timestamp BOTH succeed,
    // and the first gets full un-ducked gainScale = 1.0 (matching a fresh un-contended baseline voice)!
    const retry1 = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'light' }),
    );
    const retry2 = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'light' }),
    );
    expect(retry1.played).toBe(true);
    expect(retry2.played).toBe(true);

    mockCtx.advanceTime(0.2);
    const baselineMetal = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
    );
    expect(baselineMetal.played).toBe(true);

    const retry1Summed = measureSummedPeakIntoBus(mockCtx, retry1.snapshot);
    const retry2Summed = measureSummedPeakIntoBus(mockCtx, retry2.snapshot);
    const baselineSummed = measureSummedPeakIntoBus(mockCtx, baselineMetal.snapshot);

    expect(retry1.snapshot.maxPeakGain).toBeCloseTo(baselineMetal.snapshot.maxPeakGain, 6);
    expect(retry1Summed).toBeCloseTo(baselineSummed, 6);
    expect(retry1Summed).toBeGreaterThanOrEqual(0.095);
    expect(retry1Summed).toBeLessThanOrEqual(0.125);
    expect(retry2.snapshot.maxPeakGain / retry1.snapshot.maxPeakGain).toBeCloseTo(
      1 / Math.sqrt(1.75),
      6,
    );
    expect(retry2Summed / retry1Summed).toBeCloseTo(1 / Math.sqrt(1.75), 2);

    // 2. Mid-voice fault on playLevelUpCue (3rd oscillator throws): all prior sources stopped & disconnected, NO ducking
    mockCtx.advanceTime(0.5);
    const nodesBeforeLevelFault = mockCtx.allNodes.length;
    const ducksBeforeLevelFault = bus.ambienceGain.gain.events.length;
    mockCtx.failOscillatorAfter = 2;
    expect(audio.playLevelUpCue()).toBe(false);
    expect(bus.ambienceGain.gain.events.length).toBe(ducksBeforeLevelFault);
    for (const node of mockCtx.allNodes.slice(nodesBeforeLevelFault)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // Immediate retry succeeds cleanly
    expect(audio.playLevelUpCue()).toBe(true);
    expect(bus.ambienceGain.gain.events.length).toBeGreaterThan(ducksBeforeLevelFault);

    audio.dispose();
  });

  it('safely no-ops with 0 spawned nodes when headless, locked, muted, suspended-pending, interrupted, closed, or disposed, and supports OfflineAudioContext', () => {
    // Headless (no AudioContext)
    const headless = new NightcodexAudio({ createContext: () => null });
    expect(headless.playElementalCombatSfx({ element: 'fire' })).toBe(false);
    expect(headless.playLevelUpCue()).toBe(false);
    headless.dispose();

    // Locked (pre-unlock) & muted & externally closed & disposed
    const liveCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => liveCtx.asAudioContext() });
    expect(audio.playElementalCombatSfx({ element: 'metal' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(liveCtx.allNodes).toHaveLength(0);

    expect(audio.unlock()).toBe(true);
    audio.setMuted(true);
    const nodesWhileMuted = liveCtx.allNodes.length;
    expect(audio.playElementalCombatSfx({ element: 'water', tier: 'ultimate' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(liveCtx.allNodes.length).toBe(nodesWhileMuted);

    audio.setMuted(false);
    expect(audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy' })).toBe(true);
    expect(audio.playLevelUpCue()).toBe(true);

    // dispose() stops and disconnects all active elemental & level-up voices and permanently disables playback
    const activeSources: MockScheduledSource[] = [...liveCtx.oscillators, ...liveCtx.bufferSources];
    const stopCountsBefore = new Map(activeSources.map((s) => [s, s.stopCallCount]));
    audio.dispose();

    for (const src of activeSources) {
      expect(src.stopCallCount).toBeGreaterThan(stopCountsBefore.get(src) ?? 0);
      expect(src.onended).toBeNull();
      expect(src.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(src.activeConnections.size).toBe(0);
    }
    for (const node of liveCtx.allNodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    const nodesAfterDispose = liveCtx.allNodes.length;
    expect(audio.playElementalCombatSfx({ element: 'fire' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(liveCtx.allNodes.length).toBe(nodesAfterDispose);

    // Pending suspended & interrupted contexts spawn 0 nodes
    const pendingCtx = new MockAudioContext({
      initialState: 'suspended',
      resumeBehavior: 'pending',
    });
    const pendingAudio = new NightcodexAudio({ createContext: () => pendingCtx.asAudioContext() });
    expect(pendingAudio.unlock()).toBe(true);
    const nodesBeforePending = pendingCtx.allNodes.length;
    expect(pendingAudio.playElementalCombatSfx({ element: 'wood' })).toBe(false);
    expect(pendingAudio.playLevelUpCue()).toBe(false);
    pendingCtx.state = 'interrupted';
    expect(pendingAudio.playElementalCombatSfx({ element: 'metal', isCrit: true })).toBe(false);
    expect(pendingAudio.playLevelUpCue()).toBe(false);
    expect(pendingCtx.allNodes.length).toBe(nodesBeforePending);
    pendingAudio.dispose();

    // OfflineAudioContext works without calling resume()
    const offlineCtx = new MockOfflineAudioContext({ initialState: 'suspended', initialTimeSec: 0.5 });
    const offlineAudio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(offlineAudio.unlock()).toBe(true);
    expect(offlineAudio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate' })).toBe(true);
    expect(offlineAudio.playLevelUpCue(0.2)).toBe(true);
    expect(offlineCtx.resumeCallCount).toBe(0);
    offlineAudio.dispose();
  });

  it('degrades gracefully with null noise buffers when invoking procedural builders directly', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const dest = mockCtx.createGain();
    dest.connect(mockCtx.destination);

    for (const element of ALL_ELEMENTS) {
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];
      buildElementalCombatVoice({
        ctx: mockCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: 1.0,
        whiteNoiseBuffer: null,
        pinkNoiseBuffer: null,
        rng: () => 0.5,
        sources,
        nodes,
        params: { element, tier: 'ultimate', relation: 'advantage', isCrit: true },
        gainScale: 0.75,
      });
      expect(sources.length).toBeGreaterThan(0);
      expect(nodes.length).toBeGreaterThan(0);
    }

    const levelSources: AudioScheduledSourceNode[] = [];
    const levelNodes: AudioNode[] = [];
    buildLevelUpVoice({
      ctx: mockCtx.asAudioContext(),
      dest: dest as unknown as GainNode,
      startTimeSec: 2.0,
      whiteNoiseBuffer: null,
      pinkNoiseBuffer: null,
      rng: () => 0.5,
      sources: levelSources,
      nodes: levelNodes,
    });
    expect(levelSources).toHaveLength(6);
    expect(levelNodes.length).toBeGreaterThan(0);
  });

  it('respects MAX_ACTIVE_VOICES polyphony eviction across repeated elemental combat voices', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    for (let i = 0; i < 32; i++) {
      mockCtx.advanceTime(0.12);
      const element = ALL_ELEMENTS[i % ALL_ELEMENTS.length] ?? 'metal';
      expect(audio.playElementalCombatSfx({ element, tier: 'light' })).toBe(true);
    }

    // At least 32 - 24 = 8 earliest voices must have had their oscillators evicted (stop called >= 2x)
    const evictedOscs = mockCtx.oscillators.filter((o) => o.stopCallCount >= 2).length;
    expect(evictedOscs).toBeGreaterThanOrEqual(8);
    audio.dispose();
  });

  it('rejects invalid runtime elements without mutating limiter state and safely normalizes invalid runtime tier/relation values', () => {
    expect(isValidElementId('metal')).toBe(true);
    expect(isValidElementId('void')).toBe(false);
    expect(isValidElementId(null)).toBe(false);

    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Invalid element spawns 0 nodes and leaves limiter untouched
    const nodesBefore = mockCtx.allNodes.length;
    expect(
      audio.playElementalCombatSfx({ element: 'invalid' as ElementId, tier: 'heavy' }),
    ).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesBefore);

    // Invalid runtime tier & relation fall back cleanly to 'light' + 'neutral' instead of throwing or producing NaN/silent voices
    const fallbackCap = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({
        element: 'wood',
        tier: 'mega' as CombatAudioTier,
        relation: 'super' as CombatAudioRelation,
      }),
    );
    expect(fallbackCap.played).toBe(true);
    assertValidVoiceGraph(mockCtx, fallbackCap.snapshot, 3.0, 'fallback wood');
    const fallbackSummed = measureSummedPeakIntoBus(mockCtx, fallbackCap.snapshot);
    expect(fallbackSummed).toBeGreaterThanOrEqual(0.095);

    mockCtx.advanceTime(0.2);
    const baselineWood = captureVoice(mockCtx, () =>
      audio.playElementalCombatSfx({ element: 'wood', tier: 'light', relation: 'neutral' }),
    );
    expect(baselineWood.played).toBe(true);
    expect(fallbackCap.snapshot.maxPeakGain).toBeCloseTo(baselineWood.snapshot.maxPeakGain, 6);
    expect(fallbackSummed).toBeCloseTo(measureSummedPeakIntoBus(mockCtx, baselineWood.snapshot), 6);

    audio.dispose();
  });

  it('handles overlapping boss-gong and crit ambience ducking smoothly (both immediate and delayed) and isolates ambience duck faults from started voices', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();

    // 1. Boss-gong ducks ambience to -6dB (0.125 at t=2.2); an immediate crit at t=2.2 must NOT raise ambience to 0.18
    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.2);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.5, 6);

    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.4)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(3.2)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);

    // 2. Delayed crit (delaySec: 0.3 -> t=4.3) overlapping a fresh boss-gong at t=4.0 must NOT jump to stale 0.25 at t=4.3
    mockCtx.advanceTime(1.8); // t = 4.0
    expect(audio.playCue('boss-gong')).toBe(true);
    const expectedAt4_3 = ambienceGain.gain.evaluateAt(4.3);
    expect(expectedAt4_3).toBeLessThan(AUDIO_GAIN_DEFAULTS.ambience * 0.65);

    expect(
      audio.playElementalCombatSfx({ element: 'metal', isCrit: true, delaySec: 0.3 }),
    ).toBe(true);
    // Curve remains continuous at t = 4.3 (no snap up to 0.25)
    expect(ambienceGain.gain.evaluateAt(4.3)).toBeCloseTo(expectedAt4_3, 6);

    // 2b. Out-of-order delayed duck (delaySec: 0.8 followed by delaySec: 0.2 on a quiet bed) anchors explicitly at t+0.2
    mockCtx.advanceTime(4.0); // t = 8.0 (prior duck fully recovered)
    expect(audio.playElementalCombatSfx({ element: 'water', isCrit: true, delaySec: 0.8 })).toBe(true);
    const eventsBeforeEarlierDelay = ambienceGain.gain.events.length;
    expect(audio.playElementalCombatSfx({ element: 'wood', isCrit: true, delaySec: 0.2 })).toBe(true);
    const earlierDelayEvents = ambienceGain.gain.events.slice(eventsBeforeEarlierDelay);
    expect(earlierDelayEvents[1]).toEqual({
      kind: 'setValueAtTime',
      value: AUDIO_GAIN_DEFAULTS.ambience,
      time: 8.2,
    });

    // 3. Fault thrown inside ambienceGain automation after voice creation must NOT falsely return false or rollback limiter
    mockCtx.advanceTime(3.0); // t = 11.0
    const origCancelAndHold = requireDefined(
      ambienceGain.gain.cancelAndHoldAtTime,
      'cancelAndHoldAtTime',
    ).bind(ambienceGain.gain);
    ambienceGain.gain.cancelAndHoldAtTime = () => {
      throw new Error('Injected ambienceGain ducking fault');
    };
    expect(audio.playElementalCombatSfx({ element: 'earth', tier: 'ultimate' })).toBe(true); // 11.000
    expect(audio.playLevelUpCue()).toBe(true); // 11.022
    const sbFirst = captureVoice(mockCtx, () => audio.playCue('shield-break')); // 11.044
    expect(sbFirst.played).toBe(true);
    expect(requireDefined(sbFirst.snapshot.oscs[0]?.startTime, 'sbFirst start')).toBeCloseTo(11.044, 6);
    expect(audio.playCue('unit-defeat')).toBe(true); // 11.066
    // Subsequent identical shield-break must still be micro-staggered >= 45ms past sbFirst (proving anti-stack committed despite duck fault)
    const sbFollow = captureVoice(mockCtx, () => audio.playCue('shield-break'));
    expect(sbFollow.played).toBe(true);
    expect(requireDefined(sbFollow.snapshot.oscs[0]?.startTime, 'sbFollow start')).toBeCloseTo(11.1, 6);
    ambienceGain.gain.cancelAndHoldAtTime = origCancelAndHold;

    audio.dispose();
  });

  it('prevents false clock-regression resets on overlapping delayed ducks with delaySec > 0.5 while resetting cleanly on real clock regression', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const critDuck = base * 0.72; // 0.18
    const deepDuck = base * 0.5; // 0.125

    // Overlapping delayed ducks on the same frame: delaySec 0.6 (2.6..3.6) followed by delaySec 0.7 (2.7..3.7).
    // At t = 2.7, the 1st duck is halfway down its 200ms descent: 0.25 -> 0.18 => 0.215.
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.6 })).toBe(true);
    const expectedAt2_7 = ambienceGain.gain.evaluateAt(2.7);
    expect(expectedAt2_7).toBeCloseTo((base + critDuck) * 0.5, 6);

    expect(audio.playElementalCombatSfx({ element: 'metal', isCrit: true, delaySec: 0.7 })).toBe(true);
    // Curve must stay continuous across t = 2.7 with zero false reset / jump back to base (0.25)
    expect(ambienceGain.gain.evaluateAt(2.7 - 1e-4)).toBeCloseTo(expectedAt2_7, 3);
    expect(ambienceGain.gain.evaluateAt(2.7)).toBeCloseTo(expectedAt2_7, 6);
    expect(ambienceGain.gain.evaluateAt(2.7 + 1e-4)).toBeCloseTo(expectedAt2_7, 3);
    expect(ambienceGain.gain.evaluateAt(2.9)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(3.7)).toBeCloseTo(base, 6);

    // Deeper delayed duck (playLevelUpCue at delaySec 0.6 -> -6dB) overlapped by delayed crit at delaySec 0.7
    // must preserve the -6dB floor AND remain continuous at the splice point.
    mockCtx.advanceTime(4.0); // t = 6.0
    expect(audio.playLevelUpCue(0.6)).toBe(true); // 6.6..7.6 -> 0.125 at 6.8
    expect(audio.playElementalCombatSfx({ element: 'wood', isCrit: true, delaySec: 0.7 })).toBe(true); // 6.7..7.7
    expect(ambienceGain.gain.evaluateAt(6.7)).toBeCloseTo((base + deepDuck) * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(6.9)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(7.7)).toBeCloseTo(base, 6);

    // True AudioContext clock regression (> 0.5s backwards) resets tracked envelope cleanly without throwing
    mockCtx.currentTime = 1.0;
    expect(audio.playElementalCombatSfx({ element: 'water', isCrit: true, delaySec: 0.2 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(1.2)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(1.4)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base, 6);

    audio.dispose();
  });

  it('never stamps stale param.value (at ctxNow) onto a non-overlapping future duck scheduled mid-duck', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const deepDuck = base * 0.5; // 0.125
    const critDuck = base * 0.72; // 0.18

    // Start boss-gong duck at t = 2.0..3.0, advance to peak (ctxNow = 2.2 where param.value === 0.125).
    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.2);
    expect(ambienceGain.gain.value).toBeCloseTo(deepDuck, 6);

    // Schedule a delayed crit at delaySec: 0.85 -> now = 3.05 (after boss-gong recovers to 0.25 at 3.0).
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.85 })).toBe(true);

    // Boss-gong recovery 2.2..3.0 stays 100% intact and reaches 0.25 at 3.0
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo((deepDuck + base) * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);

    // At 3.05, ambience stays continuous at 0.25 (ZERO -6dB click to stale 0.125!)
    expect(ambienceGain.gain.evaluateAt(3.025)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(3.05 - 1e-4)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(3.05)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(3.05 + 1e-4)).toBeCloseTo(base, 3);

    // Crit ducks smoothly to 0.18 at 3.25 (NOT forced down to stale 0.125) and recovers to 0.25 at 4.05
    expect(ambienceGain.gain.evaluateAt(3.25)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(4.05)).toBeCloseTo(base, 6);

    audio.dispose();
  });

  it('preserves deeper -6dB floor across same-frame, early-descent, mid-descent, and same-future-start overlaps while allowing late-recovery re-ducks', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const deepDuck = base * 0.5; // 0.125
    const critDuck = base * 0.72; // 0.18

    // 1. Same-frame overlap (t = 2.0 boss-gong + t = 2.0 crit) preserves -6dB (0.125)
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);

    // 2. Early-descent immediate overlap (t = 5.0 boss-gong, advance +0.05s to 5.05 where gain = 0.21875, then crit)
    mockCtx.advanceTime(3.0); // t = 5.0
    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.05); // t = 5.05
    const earlyDescentGain = ambienceGain.gain.value;
    expect(earlyDescentGain).toBeCloseTo(base - (base - deepDuck) * 0.25, 6);
    expect(audio.playElementalCombatSfx({ element: 'metal', isCrit: true })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(5.05)).toBeCloseTo(earlyDescentGain, 6);
    expect(ambienceGain.gain.evaluateAt(5.25)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(6.05)).toBeCloseTo(base, 6);

    // 3. Mid-descent delayed overlap (t = 8.0 boss-gong + delayed crit at delaySec: 0.15 -> 8.15)
    mockCtx.advanceTime(2.95); // t = 8.0
    expect(audio.playCue('boss-gong')).toBe(true);
    const expectedAt8_15 = ambienceGain.gain.evaluateAt(8.15);
    expect(expectedAt8_15).toBeCloseTo(base - (base - deepDuck) * 0.75, 6);
    expect(audio.playElementalCombatSfx({ element: 'water', isCrit: true, delaySec: 0.15 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(8.15 - 1e-4)).toBeCloseTo(expectedAt8_15, 3);
    expect(ambienceGain.gain.evaluateAt(8.15)).toBeCloseTo(expectedAt8_15, 6);
    expect(ambienceGain.gain.evaluateAt(8.35)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(9.15)).toBeCloseTo(base, 6);

    // 4. Late-recovery delayed overlap (t = 12.0 boss-gong + delayed crit at delaySec: 0.7 -> 12.7)
    // At 12.7, recovery has already climbed above 0.18 (to 0.203125), so crit smoothly re-ducks down to 0.18.
    mockCtx.advanceTime(4.0); // t = 12.0
    expect(audio.playCue('boss-gong')).toBe(true);
    const expectedAt12_7 = ambienceGain.gain.evaluateAt(12.7);
    expect(expectedAt12_7).toBeCloseTo(deepDuck + (base - deepDuck) * (0.5 / 0.8), 6);
    expect(expectedAt12_7).toBeGreaterThan(critDuck);
    expect(audio.playElementalCombatSfx({ element: 'earth', isCrit: true, delaySec: 0.7 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(12.7 - 1e-4)).toBeCloseTo(expectedAt12_7, 3);
    expect(ambienceGain.gain.evaluateAt(12.7)).toBeCloseTo(expectedAt12_7, 6);
    expect(ambienceGain.gain.evaluateAt(12.9)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(13.7)).toBeCloseTo(base, 6);

    // 5. Same-timestamp future overlap (level-up -6dB at delaySec: 0.5 + crit at delaySec: 0.5) preserves -6dB
    mockCtx.advanceTime(4.0); // t = 16.0
    expect(audio.playLevelUpCue(0.5)).toBe(true); // 16.5..17.5 -> 0.125
    expect(audio.playElementalCombatSfx({ element: 'wood', isCrit: true, delaySec: 0.5 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(16.5)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(16.7)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(17.5)).toBeCloseTo(base, 6);

    // 6. Out-of-order delayed overlaps during an active duck preserve continuity on the live prefix
    //    AND preserve the later overlapping 20.8..21.8 fire-crit trough/recovery tail ([P1-5])
    mockCtx.advanceTime(4.0); // t = 20.0
    expect(audio.playCue('boss-gong')).toBe(true); // 20.0..21.0
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.8 })).toBe(true); // splices at 20.8 (trough 21.0, recovery 21.8)
    const expectedAt20_4 = ambienceGain.gain.evaluateAt(20.4);
    expect(expectedAt20_4).toBeCloseTo(deepDuck + (base - deepDuck) * (0.2 / 0.8), 6);
    expect(audio.playElementalCombatSfx({ element: 'metal', isCrit: true, delaySec: 0.4 })).toBe(true); // splices earlier at 20.4
    expect(ambienceGain.gain.evaluateAt(20.4 - 1e-4)).toBeCloseTo(expectedAt20_4, 3);
    expect(ambienceGain.gain.evaluateAt(20.4)).toBeCloseTo(expectedAt20_4, 6);
    expect(ambienceGain.gain.evaluateAt(20.6)).toBeCloseTo(expectedAt20_4, 6); // < 0.18, so holds floor without rising
    expect(ambienceGain.gain.evaluateAt(21.0)).toBeCloseTo(expectedAt20_4, 6); // holds floor through later fire-crit trough
    expect(ambienceGain.gain.evaluateAt(21.4)).toBeLessThan(base - 0.04); // does not erase fire-crit recovery tail
    expect(ambienceGain.gain.evaluateAt(21.8)).toBeCloseTo(base, 6);

    audio.dispose();
  });

  it('produces a 100% continuous piecewise-linear curve with zero step discontinuity on overlapping delayed ducks when cancelAndHoldAtTime is absent (Safari/WebKit fallback)', () => {
    const mockCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 2.0,
      omitCancelAndHold: true,
    });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    expect(ambienceGain.gain.cancelAndHoldAtTime).toBeUndefined();

    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const deepDuck = base * 0.5; // 0.125
    const critDuck = base * 0.72; // 0.18

    const assertContinuousAcross = (startSec: number, endSec: number, splicePoints: readonly number[]): void => {
      // Max theoretical duck slope is (0.25 - 0.125) / 0.2 = 0.625 gain/sec
      const maxSlope = 0.75;
      const dt = 0.002;
      let prev = ambienceGain.gain.evaluateAt(startSec);
      for (let t = startSec + dt; t <= endSec + 1e-9; t += dt) {
        const cur = ambienceGain.gain.evaluateAt(t);
        expect(Math.abs(cur - prev)).toBeLessThanOrEqual(maxSlope * dt + 1e-6);
        prev = cur;
      }
      for (const s of splicePoints) {
        const eps = 1e-5;
        const left = ambienceGain.gain.evaluateAt(s - eps);
        const mid = ambienceGain.gain.evaluateAt(s);
        const right = ambienceGain.gain.evaluateAt(s + eps);
        expect(Math.abs(mid - left)).toBeLessThan(1e-4);
        expect(Math.abs(right - mid)).toBeLessThan(1e-4);
      }
    };

    // 1. Overlapping delayed ducks (delaySec: 0.6 followed by delaySec: 0.7) without cancelAndHoldAtTime
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.6 })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'metal', isCrit: true, delaySec: 0.7 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.7)).toBeCloseTo((base + critDuck) * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(2.9)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(3.7)).toBeCloseTo(base, 6);
    assertContinuousAcross(2.0, 3.8, [2.6, 2.7, 2.9, 3.7]);

    // 2. Boss-gong (5.0..6.0) overlapped mid-descent by delayed crit at 5.15 (preserving -6dB!)
    mockCtx.advanceTime(3.0); // t = 5.0
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'water', isCrit: true, delaySec: 0.15 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(5.15)).toBeCloseTo(base - (base - deepDuck) * 0.75, 6);
    expect(ambienceGain.gain.evaluateAt(5.35)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(6.15)).toBeCloseTo(base, 6);
    assertContinuousAcross(5.0, 6.2, [5.15, 5.35, 6.15]);

    // 3. Boss-gong (8.0..9.0), advance to ctxNow = 8.2 (live gain = 0.125), schedule delayed crit at exact recovery boundary 9.0 (delaySec: 0.8)
    // and then another delayed crit at 9.05 on a fresh cycle — zero step click on Safari fallback!
    mockCtx.advanceTime(3.0); // t = 8.0
    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.2); // t = 8.2
    expect(ambienceGain.gain.value).toBeCloseTo(deepDuck, 6);
    expect(audio.playElementalCombatSfx({ element: 'wood', isCrit: true, delaySec: 0.8 })).toBe(true); // now = 9.0
    expect(ambienceGain.gain.evaluateAt(8.6)).toBeCloseTo((deepDuck + base) * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(9.0)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(9.2)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(10.0)).toBeCloseTo(base, 6);
    assertContinuousAcross(8.0, 10.1, [8.2, 9.0, 9.2, 10.0]);

    // 4. Boss-gong (12.0..13.0), advance to 12.2, delayed crit at 13.05 (delaySec: 0.85, after recovery)
    mockCtx.advanceTime(3.8); // t = 12.0
    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.2); // t = 12.2
    expect(audio.playElementalCombatSfx({ element: 'earth', isCrit: true, delaySec: 0.85 })).toBe(true); // now = 13.05
    expect(ambienceGain.gain.evaluateAt(13.0)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(13.05)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(13.25)).toBeCloseTo(critDuck, 6);
    expect(ambienceGain.gain.evaluateAt(14.05)).toBeCloseTo(base, 6);
    assertContinuousAcross(12.0, 14.1, [12.2, 13.0, 13.05, 13.25, 14.05]);

    // 5. Same-timestamp repeated future splice on Safari fallback: boss-gong (16.0..17.0), level-up at 16.5, then crit at 16.5
    mockCtx.advanceTime(3.8); // t = 16.0
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playLevelUpCue(0.5)).toBe(true); // 16.5..17.5 (-6dB)
    expect(audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.5 })).toBe(true); // 16.5..17.5
    expect(ambienceGain.gain.evaluateAt(16.5)).toBeCloseTo(deepDuck + (base - deepDuck) * (0.3 / 0.8), 6);
    expect(ambienceGain.gain.evaluateAt(16.7)).toBeCloseTo(deepDuck, 6);
    expect(ambienceGain.gain.evaluateAt(17.5)).toBeCloseTo(base, 6);
    assertContinuousAcross(16.0, 17.6, [16.2, 16.5, 16.7, 17.5]);

    audio.dispose();
  });
});

describe('6. High-priority same-element burst protection, out-of-order ducking, and out-of-order cue throttling', () => {
  it('caps 5 simultaneous same-element high-priority hits at <= 3 (0 nodes for 4th/5th), applies non-unity micro-detune to 2nd & 3rd voices, and keeps summed peak < 0.72 into sfxGain across all 5 elements', () => {
    // Direct limiter check: high-priority enforces maxSameElementInWindow + 1 = 3 and returns deterministic detune ratios
    const limiter = new CombatBurstLimiter();
    const h0 = limiter.tryAcquire('metal', 2.0, 'high');
    const h1 = limiter.tryAcquire('metal', 2.0, 'high');
    const h2 = limiter.tryAcquire('metal', 2.0, 'high');
    const h3 = limiter.tryAcquire('metal', 2.0, 'high');
    const h4 = limiter.tryAcquire('metal', 2.0, 'high');
    expect(h0).toEqual({ allowed: true, gainScale: 1, pitchDetuneRatio: 1 });
    expect(h1.allowed).toBe(true);
    expect(h1.pitchDetuneRatio).toBeCloseTo(1.014, 6);
    expect(h2.allowed).toBe(true);
    expect(h2.pitchDetuneRatio).toBeCloseTo(0.986, 6);
    expect(h3).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });
    expect(h4).toEqual({ allowed: false, gainScale: 0, pitchDetuneRatio: 1 });

    // End-to-end verification across all 5 elements (especially metal canonical D5 + worst-case ultimate advantage crit)
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const playedSnapshots: VoiceSnapshot[] = [];
      const results: boolean[] = [];

      for (let i = 0; i < 5; i++) {
        const nodesBefore = mockCtx.allNodes.length;
        const res = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            delaySec: 0,
          }),
        );
        results.push(res.played);
        if (res.played) {
          playedSnapshots.push(res.snapshot);
        } else {
          expect(mockCtx.allNodes.length).toBe(nodesBefore);
        }
      }

      // 1. Capped at <= 3 (specifically 1st..3rd allowed, 4th & 5th blocked with 0 spawned nodes)
      expect(results).toEqual([true, true, true, false, false]);
      expect(playedSnapshots.length).toBeLessThanOrEqual(3);
      expect(playedSnapshots).toHaveLength(3);

      // 2. First voice retains exact canonical fundamental frequency;
      // 2nd & 3rd overlapping voices receive deterministic non-unity micro-detune (eliminating phase-locking).
      const primaryFreqs = playedSnapshots.map((snap, idx) => {
        const primaryOsc = requireDefined(snap.oscs[0], `${element} voice ${idx} primary osc`);
        const startTime = requireDefined(primaryOsc.startTime, `${element} voice ${idx} startTime`);
        return primaryOsc.frequency.evaluateAt(startTime);
      });
      const baseFreq = requireDefined(primaryFreqs[0], `${element} freq0`);
      if (element === 'metal') {
        expect(baseFreq).toBeCloseTo(PENTATONIC_D_HZ.D5, 6);
      }
      const ratio1 = requireDefined(primaryFreqs[1], `${element} freq1`) / baseFreq;
      const ratio2 = requireDefined(primaryFreqs[2], `${element} freq2`) / baseFreq;

      expect(ratio1).not.toBeCloseTo(1.0, 4);
      expect(ratio2).not.toBeCloseTo(1.0, 4);
      expect(ratio1).not.toBeCloseTo(ratio2, 4);
      expect(ratio1).toBeGreaterThanOrEqual(0.95);
      expect(ratio1).toBeLessThanOrEqual(1.05);
      expect(ratio2).toBeGreaterThanOrEqual(0.95);
      expect(ratio2).toBeLessThanOrEqual(1.05);

      // 3. Worst-case summed peak entering sfxGain across the simultaneous burst stays strictly < 0.72
      const worstCaseSummedPeak = measureSummedPeakIntoBus(mockCtx, playedSnapshots);
      expect(worstCaseSummedPeak).toBeLessThan(0.72);

      audio.dispose();
    }

    // Direct builder check: out-of-range and non-finite pitchDetuneRatio values clamp cleanly into [0.95, 1.05] / 1.0
    const clampCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const dest = clampCtx.createGain();
    dest.connect(clampCtx.destination);
    const checkDirectDetune = (inputRatio: number | undefined, expectedRatio: number): void => {
      const oscStart = clampCtx.oscillators.length;
      buildElementalCombatVoice({
        ctx: clampCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: 1.0,
        whiteNoiseBuffer: null,
        pinkNoiseBuffer: null,
        rng: () => 0.5,
        sources: [],
        nodes: [],
        params: { element: 'metal', tier: 'light', relation: 'neutral' },
        pitchDetuneRatio: inputRatio,
      });
      const firstOsc = requireDefined(clampCtx.oscillators[oscStart], 'direct detune osc');
      expect(firstOsc.frequency.evaluateAt(1.0)).toBeCloseTo(PENTATONIC_D_HZ.D5 * expectedRatio, 4);
    };
    checkDirectDetune(undefined, 1.0);
    checkDirectDetune(Number.NaN, 1.0);
    checkDirectDetune(0.5, 0.95);
    checkDirectDetune(2.0, 1.05);
  });

  it('preserves an upcoming deeper -6dB duck floor and recovery end time when an earlier lighter duck is triggered on the same frame (both standard and Safari fallback)', () => {
    for (const omitCancelAndHold of [false, true]) {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const deepDuck = base * 0.5; // 0.125 (-6dB)

      // 1. Immediate lighter duck overlapping upcoming deeper -6dB duck (10.6..11.6)
      expect(audio.playLevelUpCue(0.6)).toBe(true);
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', isCrit: true }),
      ).toBe(true);

      // Must preserve the deeper -6dB (0.125) floor and NOT prematurely recover before 11.6
      expect(ambienceGain.gain.evaluateAt(10.0)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeLessThan(base - 0.05);
      expect(ambienceGain.gain.evaluateAt(11.4)).toBeLessThan(base - 0.01);
      expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

      // Verify piecewise-linear continuity across the full 10.0..11.7 span (zero click)
      const dt = 0.005;
      let prev = ambienceGain.gain.evaluateAt(10.0);
      for (let t = 10.0 + dt; t <= 11.7 + 1e-9; t += dt) {
        const cur = ambienceGain.gain.evaluateAt(t);
        expect(Math.abs(cur - prev)).toBeLessThanOrEqual(0.75 * dt + 1e-6);
        prev = cur;
      }

      // 2. Earlier delayed lighter duck (delaySec: 0.2 -> 14.2..15.2) overlapping later deeper duck (delaySec: 0.6 -> 14.6..15.6)
      mockCtx.advanceTime(4.0); // t = 14.0
      expect(audio.playLevelUpCue(0.6)).toBe(true); // 14.6..15.6 (-6dB)
      expect(
        audio.playElementalCombatSfx({ element: 'water', isCrit: true, delaySec: 0.2 }),
      ).toBe(true); // 14.2..15.2 (0.72)
      expect(ambienceGain.gain.evaluateAt(14.2)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(14.4)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(14.8)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(15.2)).toBeLessThan(base - 0.05);
      expect(ambienceGain.gain.evaluateAt(15.6)).toBeCloseTo(base, 6);

      audio.dispose();
    }
  });

  it('allows an immediate throttled cue after a far-delayed future cue instead of swallowing it via negative signed delta, while still throttling true duplicates (< 45ms) at either timestamp', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Schedule delayed hit-light at t = 10.42
    expect(audio.playCue('hit-light', { delaySec: 0.42 })).toBe(true);

    // 2. Advance 100ms to t = 10.10 and trigger an immediate hit-light -> MUST succeed (320ms apart!)
    mockCtx.advanceTime(0.1);
    const nodesBeforeImmediate = mockCtx.allNodes.length;
    expect(audio.playCue('hit-light')).toBe(true);
    expect(mockCtx.allNodes.length).toBeGreaterThan(nodesBeforeImmediate);

    // 3. True duplicate within < 45ms of the immediate 10.10 hit MUST still be throttled (0 nodes)
    mockCtx.advanceTime(0.02); // t = 10.12 (20ms after 10.10)
    const nodesBeforeDupImmediate = mockCtx.allNodes.length;
    expect(audio.playCue('hit-light')).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesBeforeDupImmediate);

    // 4. True duplicate targeting within < 45ms of the delayed 10.42 hit MUST also be throttled (0 nodes)
    const nodesBeforeDupDelayed = mockCtx.allNodes.length;
    expect(audio.playCue('hit-light', { delaySec: 0.29 })).toBe(false); // 10.12 + 0.29 = 10.41 (10ms before 10.42)
    expect(mockCtx.allNodes.length).toBe(nodesBeforeDupDelayed);

    // Advance to t = 10.40 (20ms before 10.42): immediate hit-light collides with 10.42 -> throttled!
    mockCtx.advanceTime(0.28); // t = 10.40
    const nodesBeforeNearDelayed = mockCtx.allNodes.length;
    expect(audio.playCue('hit-light')).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesBeforeNearDelayed);

    // 5. Advance past 10.42 + 0.045 -> t = 10.47: hit-light succeeds again cleanly!
    mockCtx.advanceTime(0.07); // t = 10.47
    expect(audio.playCue('hit-light')).toBe(true);

    // 6. Same-frame out-of-order delayed + immediate hits (frozen clock) also work cleanly without false lockout
    mockCtx.advanceTime(1.0); // t = 11.47
    expect(audio.playCue('hit-light', { delaySec: 0.42 })).toBe(true);
    expect(audio.playCue('hit-light')).toBe(true);
    expect(audio.playCue('hit-light')).toBe(false);
    expect(audio.playCue('hit-light', { delaySec: 0.4 })).toBe(false);

    audio.dispose();
  });
});

describe('7. RedTeam 8d9efd84 audio anti-stacking, delay parity, and combat headroom fixes', () => {
  it('raises playCue delaySec clamp from 0.45s to 0.85s so late Beat-2 staggered hits never collide at t+0.45s', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const hitA = captureVoice(mockCtx, () => audio.playCue('hit-heavy', { delaySec: 0.475 }));
    const hitB = captureVoice(mockCtx, () => audio.playCue('hit-heavy', { delaySec: 0.585 }));
    const hitC = captureVoice(mockCtx, () => audio.playCue('hit-crit', { delaySec: 0.85 }));
    const clamped = captureVoice(mockCtx, () => audio.playCue('heal', { delaySec: 2.5 }));

    expect(hitA.played).toBe(true);
    expect(hitB.played).toBe(true);
    expect(hitC.played).toBe(true);
    expect(clamped.played).toBe(true);

    expect(hitA.snapshot.oscs[0]?.startTime).toBeCloseTo(5.475, 6);
    expect(hitB.snapshot.oscs[0]?.startTime).toBeCloseTo(5.585, 6);
    expect(hitC.snapshot.oscs[0]?.startTime).toBeCloseTo(5.85, 6);
    expect(clamped.snapshot.oscs[0]?.startTime).toBeCloseTo(5.85, 6);

    audio.dispose();
  });

  it('micro-staggers overlapping unit-defeat cues (+65ms, capped at 3 in 220ms), avoids redundant duckAmbience ramps, and keeps summed peak < 0.72', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();

    const snaps: VoiceSnapshot[] = [];
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const nodesBefore = mockCtx.allNodes.length;
      const res = captureVoice(mockCtx, () => audio.playCue('unit-defeat'));
      results.push(res.played);
      if (res.played) {
        snaps.push(res.snapshot);
      } else {
        expect(mockCtx.allNodes.length).toBe(nodesBefore);
      }
    }

    // Capped at 3 within 220ms (4th & 5th suppressed with 0 nodes)
    expect(results).toEqual([true, true, true, false, false]);
    expect(snaps).toHaveLength(3);

    // Deterministic +65ms micro-stagger breaks phase-locked same-sample stacking
    const starts = snaps.map((s, idx) => requireDefined(s.oscs[0]?.startTime, `defeat start ${idx}`));
    expect(starts[0]).toBeCloseTo(3.0, 6);
    expect(starts[1]).toBeCloseTo(3.065, 6);
    expect(starts[2]).toBeCloseTo(3.13, 6);

    // First voice retains canonical G3 pitch; 2nd & 3rd get deterministic non-unity micro-detune
    const freqs = snaps.map((s, idx) => {
      const o = requireDefined(s.oscs[0], `defeat osc ${idx}`);
      return o.frequency.evaluateAt(requireDefined(o.startTime, `defeat osc start ${idx}`));
    });
    expect(freqs[0]).toBeCloseTo(PENTATONIC_D_HZ.G3, 4);
    expect(requireDefined(freqs[1], 'f1') / requireDefined(freqs[0], 'f0')).not.toBeCloseTo(1.0, 4);
    expect(requireDefined(freqs[2], 'f2') / requireDefined(freqs[0], 'f0')).not.toBeCloseTo(1.0, 4);

    // Summed linear peak entering sfxGain stays strictly < 0.72 (previously ~1.02 clipping!)
    const defeatSummedPeak = measureSummedPeakIntoBus(mockCtx, snaps);
    expect(defeatSummedPeak).toBeLessThan(0.72);

    // Only ONE ambience duck envelope scheduled (zero redundant ramp stacking!)
    expect(ambienceGain.gain.events).toHaveLength(4);

    // After the staggered burst clears its 220ms window (3.13 + 0.22 = 3.35), unit-defeat reopens at canonical pitch & full gain
    mockCtx.advanceTime(0.4);
    const fresh = captureVoice(mockCtx, () => audio.playCue('unit-defeat'));
    expect(fresh.played).toBe(true);
    expect(fresh.snapshot.oscs[0]?.startTime).toBeCloseTo(3.4, 6);
    expect(fresh.snapshot.oscs[0]?.frequency.evaluateAt(3.4)).toBeCloseTo(PENTATONIC_D_HZ.G3, 4);

    audio.dispose();
  });

  it('micro-staggers overlapping hit-crit, hit-heavy, shield-break, and heal cues (+50ms, capped at 3 in 180ms) with peak < 0.85 and non-unity detune', () => {
    const cues = ['hit-crit', 'hit-heavy', 'shield-break', 'heal'] as const;

    for (const cue of cues) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();

      const snaps: VoiceSnapshot[] = [];
      const results: boolean[] = [];
      for (let i = 0; i < 4; i++) {
        const nodesBefore = mockCtx.allNodes.length;
        const res = captureVoice(mockCtx, () => audio.playCue(cue));
        results.push(res.played);
        if (res.played) {
          snaps.push(res.snapshot);
        } else {
          expect(mockCtx.allNodes.length).toBe(nodesBefore);
        }
      }

      // 4th duplicate within 180ms is suppressed with 0 spawned nodes
      expect(results, `${cue} cap`).toEqual([true, true, true, false]);
      expect(snaps).toHaveLength(3);

      // Deterministic +50ms micro-stagger
      const starts = snaps.map((s, idx) => requireDefined(s.oscs[0]?.startTime, `${cue} start ${idx}`));
      expect(starts[0]).toBeCloseTo(4.0, 6);
      expect(starts[1]).toBeCloseTo(4.05, 6);
      expect(starts[2]).toBeCloseTo(4.1, 6);

      // Non-unity detune on overlapping voices 2 & 3
      const freqs = snaps.map((s, idx) => {
        const o = requireDefined(s.oscs[0], `${cue} osc ${idx}`);
        return o.frequency.evaluateAt(requireDefined(o.startTime, `${cue} osc start ${idx}`));
      });
      const f0 = requireDefined(freqs[0], `${cue} f0`);
      expect(requireDefined(freqs[1], `${cue} f1`) / f0).not.toBeCloseTo(1.0, 4);
      expect(requireDefined(freqs[2], `${cue} f2`) / f0).not.toBeCloseTo(1.0, 4);

      // Summed peak stays strictly < 0.85
      expect(measureSummedPeakIntoBus(mockCtx, snaps)).toBeLessThan(0.85);

      // shield-break must not stack redundant ambience duck ramps
      if (cue === 'shield-break') {
        expect(ambienceGain.gain.events).toHaveLength(4);
      }

      // Near-simultaneous (< 45ms apart) staggered calls also separate cleanly by >= 45ms
      mockCtx.advanceTime(0.3); // t = 4.3
      const nearA = captureVoice(mockCtx, () => audio.playCue(cue, { delaySec: 0 }));
      const nearB = captureVoice(mockCtx, () => audio.playCue(cue, { delaySec: 0.02 }));
      expect(nearA.played).toBe(true);
      expect(nearB.played).toBe(true);
      const startA = requireDefined(nearA.snapshot.oscs[0]?.startTime, `${cue} nearA`);
      const startB = requireDefined(nearB.snapshot.oscs[0]?.startTime, `${cue} nearB`);
      expect(startB - startA).toBeGreaterThanOrEqual(0.045 - 1e-6);

      audio.dispose();
    }
  });

  it('normalizes transient sub-layer weights in all 5 element builders so core layer peaks never overshoot 1.00 * basePeak', () => {
    // Non-crit neutral light (basePeak = 0.118) and heavy (basePeak = 0.158) have zero bloom and zero crit layer,
    // so summing peak gains of concurrent core layers directly verifies <= 1.00 * basePeak (no 1.20x..1.26x overshoot).
    const cases: readonly { readonly tier: CombatAudioTier; readonly basePeak: number }[] = [
      { tier: 'light', basePeak: 0.118 },
      { tier: 'heavy', basePeak: 0.158 },
    ];

    for (const element of ALL_ELEMENTS) {
      for (const { tier, basePeak } of cases) {
        const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);

        const { played, snapshot } = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({ element, tier, relation: 'neutral', isCrit: false }),
        );
        expect(played).toBe(true);

        // 1. Time-domain summed peak strictly <= 1.00 * basePeak
        const summedPeak = measureSummedPeakIntoBus(mockCtx, snapshot);
        expect(summedPeak, `${element}/${tier} summedPeak`).toBeLessThanOrEqual(basePeak + 1e-6);

        // 2. Sum of simultaneous core layer envelope peaks (excluding staggered fire crackles #2/#3 which are non-overlapping)
        const layerPeaks = snapshot.gains.map((g) =>
          Math.max(0, ...g.gain.events.map((e) => e.value ?? 0)),
        );
        const coreLayerSum =
          element === 'fire'
            ? layerPeaks.slice(0, 3).reduce((acc, v) => acc + v, 0)
            : layerPeaks.reduce((acc, v) => acc + v, 0);
        expect(coreLayerSum, `${element}/${tier} core layer peak sum`).toBeLessThanOrEqual(
          basePeak * 1.005,
        );

        audio.dispose();
      }
    }
  });

  it('coordinates playCue combat accents with CombatBurstLimiter so 3 same-element ultimates + shield-break + unit-defeat (either order) and 5 mixed ultimates + accents stay strictly < 0.92 linear peak', () => {
    // Baseline solo peaks for coordination check
    const baseCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const baseAudio = new NightcodexAudio({ createContext: () => baseCtx.asAudioContext() });
    expect(baseAudio.unlock()).toBe(true);
    const soloDefeat = captureVoice(baseCtx, () => baseAudio.playCue('unit-defeat'));
    const soloDefeatPeak = measureSummedPeakIntoBus(baseCtx, soloDefeat.snapshot);
    baseCtx.advanceTime(1.0);
    const soloUlt = captureVoice(baseCtx, () =>
      baseAudio.playElementalCombatSfx({
        element: 'metal',
        tier: 'ultimate',
        relation: 'advantage',
        isCrit: true,
      }),
    );
    const soloUltPeak = measureSummedPeakIntoBus(baseCtx, soloUlt.snapshot);
    baseAudio.dispose();

    for (const element of ALL_ELEMENTS) {
      for (const order of ['ultimates-first', 'accents-first'] as const) {
        const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);

        const ultSnaps: VoiceSnapshot[] = [];
        const accentSnaps: VoiceSnapshot[] = [];
        const fireUltimates = (): void => {
          for (let i = 0; i < 3; i++) {
            const res = captureVoice(mockCtx, () =>
              audio.playElementalCombatSfx({
                element,
                tier: 'ultimate',
                relation: 'advantage',
                isCrit: true,
                delaySec: 0,
              }),
            );
            expect(res.played).toBe(true);
            ultSnaps.push(res.snapshot);
          }
        };
        const fireAccents = (): { readonly shieldSnap: VoiceSnapshot; readonly defeatSnap: VoiceSnapshot } => {
          const sb = captureVoice(mockCtx, () => audio.playCue('shield-break', { element }));
          const ko = captureVoice(mockCtx, () => audio.playCue('unit-defeat'));
          expect(sb.played).toBe(true);
          expect(ko.played).toBe(true);
          accentSnaps.push(sb.snapshot, ko.snapshot);
          return { shieldSnap: sb.snapshot, defeatSnap: ko.snapshot };
        };

        if (order === 'ultimates-first') {
          fireUltimates();
          const { defeatSnap } = fireAccents();
          // unit-defeat scheduled onto 3 active ultimates must be attenuated by shared combat burst budget
          expect(measureSummedPeakIntoBus(mockCtx, defeatSnap)).toBeLessThan(soloDefeatPeak * 0.75);
        } else {
          fireAccents();
          fireUltimates();
          // First ultimate scheduled onto active shield-break + unit-defeat must be attenuated by shared burst budget
          if (element === 'metal') {
            expect(
              measureSummedPeakIntoBus(mockCtx, requireDefined(ultSnaps[0], 'ult0')),
            ).toBeLessThan(soloUltPeak * 0.8);
          }
        }

        const allSnaps: VoiceSnapshot[] = [...ultSnaps, ...accentSnaps];
        const combinedPeak = measureSummedPeakIntoBus(mockCtx, allSnaps);
        expect(combinedPeak, `${element} (${order}) combined peak`).toBeLessThan(0.8);

        audio.dispose();
      }
    }

    // 5 mixed-element high-priority ultimates + shield-break + unit-defeat on the exact same beat stay strictly < 0.92 (both orders)
    for (const order of ['ultimates-first', 'accents-first'] as const) {
      const mixedCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const mixedAudio = new NightcodexAudio({ createContext: () => mixedCtx.asAudioContext() });
      expect(mixedAudio.unlock()).toBe(true);

      const mixedSnaps: VoiceSnapshot[] = [];
      const fireMixedUltimates = (): void => {
        for (const element of ALL_ELEMENTS) {
          const res = captureVoice(mixedCtx, () =>
            mixedAudio.playElementalCombatSfx({
              element,
              tier: 'ultimate',
              relation: 'advantage',
              isCrit: true,
            }),
          );
          expect(res.played).toBe(true);
          mixedSnaps.push(res.snapshot);
        }
      };
      const fireMixedAccents = (): void => {
        const mixedSb = captureVoice(mixedCtx, () => mixedAudio.playCue('shield-break'));
        const mixedKo = captureVoice(mixedCtx, () => mixedAudio.playCue('unit-defeat'));
        expect(mixedSb.played).toBe(true);
        expect(mixedKo.played).toBe(true);
        mixedSnaps.push(mixedSb.snapshot, mixedKo.snapshot);
      };

      if (order === 'ultimates-first') {
        fireMixedUltimates();
        fireMixedAccents();
      } else {
        fireMixedAccents();
        fireMixedUltimates();
      }

      expect(measureSummedPeakIntoBus(mixedCtx, mixedSnaps), `5 mixed (${order})`).toBeLessThan(0.92);
      mixedAudio.dispose();
    }
  });

  it('strictly caps hit-heavy after 5 distinct-element same-beat calls with 0 extra nodes and zero same-sample stagger fallthrough', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const startTimes: number[] = [];
    for (const element of ALL_ELEMENTS) {
      const res = captureVoice(mockCtx, () => audio.playCue('hit-heavy', { element, delaySec: 0 }));
      expect(res.played, `initial hit-heavy ${element}`).toBe(true);
      const start = requireDefined(res.snapshot.oscs[0]?.startTime, `hit-heavy ${element} start`);
      startTimes.push(start);
    }

    // All 5 initial distinct-element voices must stay separated by >= 45ms (zero same-sample collision)
    const sortedStarts = [...startTimes].sort((a, b) => a - b);
    for (let i = 1; i < sortedStarts.length; i++) {
      expect(sortedStarts[i]! - sortedStarts[i - 1]!).toBeGreaterThanOrEqual(0.045 - 1e-6);
    }

    // Calls #6..#11 (both same and distinct elements at delaySec: 0) MUST all be rejected with 0 spawned nodes
    const followUpElements: readonly (ElementId | undefined)[] = [
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
      undefined,
    ];
    for (let i = 0; i < followUpElements.length; i++) {
      const nodesBefore = mockCtx.allNodes.length;
      const el = followUpElements[i];
      const played = audio.playCue(
        'hit-heavy',
        el !== undefined ? { element: el, delaySec: 0 } : { delaySec: 0 },
      );
      expect(played, `excess hit-heavy #${i + 6}`).toBe(false);
      expect(mockCtx.allNodes.length).toBe(nodesBefore);
    }

    // Advance 0.20s to t=5.20: Entry #5 (requestedSec=5.0, scheduledSec=5.20) MUST be retained by
    // pruneCueStackEntries via Math.max(requestedSec, scheduledSec), staggering the next hit-heavy to 5.25 (not 5.20).
    mockCtx.advanceTime(0.2); // t = 5.20
    const afterPruneRes = captureVoice(mockCtx, () =>
      audio.playCue('hit-heavy', { element: 'metal', delaySec: 0 }),
    );
    expect(afterPruneRes.played).toBe(true);
    const afterPruneStart = requireDefined(
      afterPruneRes.snapshot.oscs[0]?.startTime,
      'afterPrune hit-heavy start',
    );
    expect(afterPruneStart).toBeCloseTo(5.25, 6);

    // Dense staggered wave occupying t..t+0.45s (10 slots spaced 50ms apart):
    // Firing a colliding follow-up at delaySec=0 (totalInWindow=4<5, sameElementInWindow=0<3 for 'earth')
    // passes the window cap, collides across all 8 stagger steps (10.00..10.35), and MUST be rejected by `if (!resolved)` with 0 nodes.
    const waveCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
    const waveAudio = new NightcodexAudio({ createContext: () => waveCtx.asAudioContext() });
    expect(waveAudio.unlock()).toBe(true);
    const waveStarts: number[] = [];
    for (let k = 0; k < 10; k++) {
      const res = captureVoice(waveCtx, () =>
        waveAudio.playCue('hit-heavy', {
          element: ALL_ELEMENTS[k % ALL_ELEMENTS.length]!,
          delaySec: k * 0.05,
        }),
      );
      expect(res.played, `wave slot ${k}`).toBe(true);
      waveStarts.push(requireDefined(res.snapshot.oscs[0]?.startTime, `wave ${k}`));
    }
    const nodesBeforeOverflow = waveCtx.allNodes.length;
    const overflowPlayed = waveAudio.playCue('hit-heavy', { element: 'earth', delaySec: 0 });
    expect(overflowPlayed, '8-step stagger exhaustion must reject rather than collide').toBe(false);
    expect(waveCtx.allNodes.length).toBe(nodesBeforeOverflow);

    // Verify zero pairs of accepted voices collide within < 45ms
    waveStarts.sort((a, b) => a - b);
    for (let i = 1; i < waveStarts.length; i++) {
      expect(waveStarts[i]! - waveStarts[i - 1]!).toBeGreaterThanOrEqual(0.045 - 1e-6);
    }

    audio.dispose();
    waveAudio.dispose();
  });
});

describe('8. RedTeam 9b97589c cross-cue micro-stagger, tighter headroom, click-free ducking & non-fatal hero duck isolation', () => {
  it('[P1-5] micro-staggers Beat-0 cross-cue combo (>= 18ms apart) with < 0.85 peak and guards weakness-add, bind-success, boss-gong, and unlock-chime against same-sample spam', () => {
    // Capture solo heal peak for cross-cue headroom comparison
    const soloCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const soloAudio = new NightcodexAudio({ createContext: () => soloCtx.asAudioContext() });
    expect(soloAudio.unlock()).toBe(true);
    const soloHeal = captureVoice(soloCtx, () => soloAudio.playCue('heal'));
    expect(soloHeal.played).toBe(true);
    const soloHealPeak = measureSummedPeakIntoBus(soloCtx, soloHeal.snapshot);
    soloAudio.dispose();

    // Beat-0 multi-cue combo on exact same beat (delaySec: 0)
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const comboCues = ['hit-crit', 'shield-break', 'hit-heavy', 'heal', 'weakness-add'] as const;
    const comboSnaps: VoiceSnapshot[] = [];
    const comboStarts: number[] = [];

    for (const cue of comboCues) {
      const res = captureVoice(mockCtx, () => audio.playCue(cue, { delaySec: 0 }));
      expect(res.played, `Beat-0 ${cue}`).toBe(true);
      comboSnaps.push(res.snapshot);
      const earliestStart = Math.min(
        ...res.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
      );
      comboStarts.push(earliestStart);
    }

    // All 5 cross-cue combat onsets must be separated by >= 18ms (zero sample-0 constructive pileup)
    const sortedStarts = [...comboStarts].sort((a, b) => a - b);
    expect(sortedStarts[0]).toBeCloseTo(4.0, 6);
    for (let i = 1; i < sortedStarts.length; i++) {
      expect(sortedStarts[i]! - sortedStarts[i - 1]!, `cross-cue gap ${i}`).toBeGreaterThanOrEqual(
        0.018 - 1e-6,
      );
    }

    // Combined Beat-0 combo peak strictly < 0.85, and heal attenuates under active combat headroom
    expect(measureSummedPeakIntoBus(mockCtx, comboSnaps)).toBeLessThan(0.85);
    const comboHealSnap = requireDefined(comboSnaps[3], 'combo heal snap');
    expect(measureSummedPeakIntoBus(mockCtx, comboHealSnap)).toBeLessThan(soloHealPeak * 0.85);
    audio.dispose();

    // Same-sample spam protection for weakness-add, bind-success, boss-gong, and unlock-chime
    const spamCases: readonly {
      readonly cue: 'weakness-add' | 'bind-success' | 'boss-gong' | 'unlock-chime';
      readonly cap: number;
      readonly ducks: boolean;
    }[] = [
      { cue: 'weakness-add', cap: 3, ducks: false },
      { cue: 'bind-success', cap: 2, ducks: true },
      { cue: 'boss-gong', cap: 2, ducks: true },
      { cue: 'unlock-chime', cap: 2, ducks: true },
    ];

    for (const { cue, cap, ducks } of spamCases) {
      const spamCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const spamAudio = new NightcodexAudio({ createContext: () => spamCtx.asAudioContext() });
      expect(spamAudio.unlock()).toBe(true);
      const { ambienceGain } = spamCtx.getBusNodes();

      const acceptedSnaps: VoiceSnapshot[] = [];
      const acceptedStarts: number[] = [];
      for (let i = 0; i < cap + 2; i++) {
        const nodesBefore = spamCtx.allNodes.length;
        const res = captureVoice(spamCtx, () => spamAudio.playCue(cue));
        if (i < cap) {
          expect(res.played, `${cue} #${i}`).toBe(true);
          acceptedSnaps.push(res.snapshot);
          acceptedStarts.push(
            Math.min(...res.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
          );
        } else {
          expect(res.played, `${cue} spam #${i} capped`).toBe(false);
          expect(spamCtx.allNodes.length).toBe(nodesBefore);
        }
      }

      expect(acceptedSnaps).toHaveLength(cap);
      for (let i = 1; i < acceptedStarts.length; i++) {
        expect(acceptedStarts[i]! - acceptedStarts[i - 1]!, `${cue} stagger ${i}`).toBeGreaterThanOrEqual(
          0.045 - 1e-6,
        );
      }
      expect(measureSummedPeakIntoBus(spamCtx, acceptedSnaps), `${cue} spam peak`).toBeLessThan(0.85);
      if (ducks) {
        expect(ambienceGain.gain.events, `${cue} suppresses duplicate duck`).toHaveLength(4);
      }

      spamAudio.dispose();
    }
  });

  it('[P1-5] micro-staggers 5 simultaneous mixed-element ultimates, suppresses duplicate duckAmbience ramps, and keeps peak < 0.82 even combined with shield-break + unit-defeat + bind-success', () => {
    // 1. Standalone 5 simultaneous mixed-element ultimates: micro-staggered onsets + single ambience duck
    const ultCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const ultAudio = new NightcodexAudio({ createContext: () => ultCtx.asAudioContext() });
    expect(ultAudio.unlock()).toBe(true);
    const { ambienceGain } = ultCtx.getBusNodes();

    const ultStarts: number[] = [];
    const ultSnaps: VoiceSnapshot[] = [];
    for (const element of ALL_ELEMENTS) {
      const res = captureVoice(ultCtx, () =>
        ultAudio.playElementalCombatSfx({
          element,
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0,
        }),
      );
      expect(res.played, `ult ${element}`).toBe(true);
      ultSnaps.push(res.snapshot);
      ultStarts.push(
        Math.min(...res.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
      );
    }

    // Voice #1 starts uncontended at exact 5.0; all 5 onsets separated by >= 18ms (no same-sample sub-bass stacking)
    const sortedUltStarts = [...ultStarts].sort((a, b) => a - b);
    expect(sortedUltStarts[0]).toBeCloseTo(5.0, 6);
    for (let i = 1; i < sortedUltStarts.length; i++) {
      expect(sortedUltStarts[i]! - sortedUltStarts[i - 1]!, `ult gap ${i}`).toBeGreaterThanOrEqual(
        0.018 - 1e-6,
      );
    }
    // Duplicate duckAmbience ramps suppressed: only ONE 4-event duck envelope across all 5 ultimates
    expect(ambienceGain.gain.events).toHaveLength(4);
    expect(measureSummedPeakIntoBus(ultCtx, ultSnaps)).toBeLessThan(0.75);

    // Clock regression cleanly resets onset tracker so a fresh hit starts immediately at currentTime
    ultCtx.currentTime = 1.0;
    const afterReset = captureVoice(ultCtx, () =>
      ultAudio.playElementalCombatSfx({ element: 'metal', tier: 'light' }),
    );
    expect(afterReset.played).toBe(true);
    expect(afterReset.snapshot.oscs[0]?.startTime).toBeCloseTo(1.0, 6);
    ultAudio.dispose();

    // 2. Worst-case same-beat storm: 5 mixed-element ultimates + shield-break + unit-defeat + bind-success (both orders) < 0.82
    for (const order of ['ultimates-first', 'accents-first'] as const) {
      const stormCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const stormAudio = new NightcodexAudio({ createContext: () => stormCtx.asAudioContext() });
      expect(stormAudio.unlock()).toBe(true);

      const stormSnaps: VoiceSnapshot[] = [];
      const fireUltimates = (): void => {
        for (const element of ALL_ELEMENTS) {
          const res = captureVoice(stormCtx, () =>
            stormAudio.playElementalCombatSfx({
              element,
              tier: 'ultimate',
              relation: 'advantage',
              isCrit: true,
              delaySec: 0,
            }),
          );
          expect(res.played, `${order} ult ${element}`).toBe(true);
          stormSnaps.push(res.snapshot);
        }
      };
      const fireAccents = (): void => {
        const cues =
          order === 'accents-first'
            ? (['boss-gong', 'shield-break', 'unit-defeat', 'bind-success'] as const)
            : (['shield-break', 'unit-defeat', 'bind-success', 'boss-gong'] as const);
        for (const cue of cues) {
          const res = captureVoice(stormCtx, () => stormAudio.playCue(cue));
          expect(res.played, `${order} ${cue}`).toBe(true);
          stormSnaps.push(res.snapshot);
        }
      };

      if (order === 'ultimates-first') {
        fireUltimates();
        fireAccents();
      } else {
        fireAccents();
        fireUltimates();
      }

      const stormPeak = measureSummedPeakIntoBus(stormCtx, stormSnaps);
      expect(stormPeak, `5 mixed ultimates + 4 hero accents incl. boss-gong (${order})`).toBeLessThan(0.82);
      stormAudio.dispose();
    }
  });

  it('[P1-6] eliminates !isFuture re-duck vertical step click when AudioParam.value lags at 0.25 mid-ramp (both standard and Safari fallback)', () => {
    for (const omitCancelAndHold of [false, true]) {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const deepDuck = base * 0.5; // 0.125

      // Simulate real-browser main-thread AudioParam.value lag stuck at 0.25 during active ramp
      Object.defineProperty(ambienceGain.gain, 'value', {
        get: () => base,
        set: () => {
          // Ignore intrinsic write during lag simulation
        },
        configurable: true,
      });

      // Start initial -6dB duck at t = 2.0 (2.0..2.2 descends 0.25 -> 0.125; at 2.1 analytic gain is 0.1875)
      expect(audio.playCue('boss-gong')).toBe(true);
      mockCtx.advanceTime(0.1); // t = 2.1
      const analyticAt2_1 = ambienceGain.gain.evaluateAt(2.1);
      expect(analyticAt2_1).toBeCloseTo(0.1875, 6);
      expect(ambienceGain.gain.value).toBe(base); // Confirm mock param.value is lagging at 0.25

      const eps = 1e-4;
      const causalBefore = ambienceGain.gain.evaluateAt(2.1 - eps);

      // Immediate (!isFuture) overlapping re-duck at t = 2.1 must anchor analytically at 0.1875 (zero +0.0625 step click!)
      expect(audio.playCue('unit-defeat')).toBe(true);

      const postBefore = ambienceGain.gain.evaluateAt(2.1 - eps);
      const postAt = ambienceGain.gain.evaluateAt(2.1);
      const postAfter = ambienceGain.gain.evaluateAt(2.1 + eps);

      expect(Math.abs(postAt - analyticAt2_1), `omitCancelAndHold=${omitCancelAndHold} at`).toBeLessThan(0.005);
      expect(
        Math.abs(postAfter - causalBefore),
        `omitCancelAndHold=${omitCancelAndHold} causal step`,
      ).toBeLessThan(0.005);
      expect(
        Math.abs(postAfter - postBefore),
        `omitCancelAndHold=${omitCancelAndHold} curve step`,
      ).toBeLessThan(0.005);

      // Continues smoothly down to -6dB at 2.3 and recovers cleanly to 0.25 at 3.1
      expect(ambienceGain.gain.evaluateAt(2.3)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(3.1)).toBeCloseTo(base, 6);

      audio.dispose();
    }

    // [0e99def6 P1] Exact-recovery-boundary (!isFuture) re-duck on Safari/OfflineAudioContext fallback:
    // Re-ducking at exact t = 3.0 (when prior 2.0..3.0 linear recovery finishes) must bridge linearly
    // rather than pruning the final knot and causing a +0.125 (+6dB) vertical step click.
    const boundaryCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 2.0,
      omitCancelAndHold: true,
    });
    const boundaryAudio = new NightcodexAudio({ createContext: () => boundaryCtx.asAudioContext() });
    expect(boundaryAudio.unlock()).toBe(true);
    const { ambienceGain: bGain } = boundaryCtx.getBusNodes();
    const baseGain = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
    expect(boundaryAudio.playCue('boss-gong')).toBe(true); // 2.0 -> 2.2 (0.125) -> 3.0 (0.25)
    boundaryCtx.advanceTime(1.0); // Exact recovery boundary t = 3.0
    expect(boundaryAudio.playCue('unit-defeat')).toBe(true); // Immediate !isFuture re-duck at t = 3.0
    const bEps = 1e-4;
    const bBefore = bGain.gain.evaluateAt(3.0 - bEps);
    const bAt = bGain.gain.evaluateAt(3.0);
    const bAfter = bGain.gain.evaluateAt(3.0 + bEps);
    expect(Math.abs(bAt - bBefore), 'no +6dB vertical step click entering exact recovery boundary').toBeLessThan(0.005);
    expect(Math.abs(bAfter - bAt), 'no vertical step click leaving exact recovery boundary').toBeLessThan(0.005);
    expect(bAt).toBeCloseTo(baseGain, 5);
    boundaryAudio.dispose();
  });

  it('[P1-6] preserves both -6dB depth and t+1.4s recovery tail when Beat-0 unit-defeat is scheduled after a Beat-2 delayed crit (standard & Safari fallback)', () => {
    for (const omitCancelAndHold of [false, true]) {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const deepDuck = base * 0.5; // 0.125

      // Out-of-order scheduling on Beat 0: Beat-2 delayed crit (10.4..11.4, 0.72) first, then Beat-0 unit-defeat (10.0..11.0, -6dB)
      expect(
        audio.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.4 }),
      ).toBe(true);
      expect(audio.playCue('unit-defeat')).toBe(true);

      // Preserves deep -6dB floor from Beat-0 unit-defeat across Beat-2 trough
      expect(ambienceGain.gain.evaluateAt(10.0)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(deepDuck, 6);
      expect(ambienceGain.gain.evaluateAt(10.6)).toBeCloseTo(deepDuck, 6);
      // Must NOT erase Beat-2's duck and prematurely recover to 0.25 at t=11.0
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeLessThan(base - 0.04);
      expect(ambienceGain.gain.evaluateAt(11.2)).toBeLessThan(base - 0.01);
      // Clean recovery at Beat-2's t + 1.4s = 11.4s
      expect(ambienceGain.gain.evaluateAt(11.4)).toBeCloseTo(base, 6);

      // Piecewise-linear continuity across entire 10.0..11.5 window
      const dt = 0.005;
      let prev = ambienceGain.gain.evaluateAt(10.0);
      for (let t = 10.0 + dt; t <= 11.5 + 1e-9; t += dt) {
        const cur = ambienceGain.gain.evaluateAt(t);
        expect(Math.abs(cur - prev)).toBeLessThanOrEqual(0.75 * dt + 1e-6);
        prev = cur;
      }

      audio.dispose();
    }
  });

  it('[P2-3] isolates ambience ducking faults in playBindSuccess, playBossGong, and playUnlockChime so playCue still returns true and commits anti-stack', () => {
    const cues = ['bind-success', 'boss-gong', 'unlock-chime'] as const;

    for (const cue of cues) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 6.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();

      ambienceGain.gain.cancelAndHoldAtTime = () => {
        throw new Error(`Injected ambience duck fault for ${cue}`);
      };

      const first = captureVoice(mockCtx, () => audio.playCue(cue));
      expect(first.played, `${cue} must return true despite duck fault`).toBe(true);
      expect(first.snapshot.sources.length).toBeGreaterThan(0);

      // Anti-stack must still have committed despite duck fault: 2nd call micro-staggers cleanly
      const second = captureVoice(mockCtx, () => audio.playCue(cue));
      expect(second.played, `${cue} 2nd call`).toBe(true);
      const t0 = Math.min(...first.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY));
      const t1 = Math.min(...second.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY));
      expect(t1 - t0, `${cue} anti-stack stagger after fault`).toBeGreaterThanOrEqual(0.045 - 1e-6);

      audio.dispose();
    }
  });
});

describe('9. Audit 289ff54a audio fixes (post-stagger limiter, cross-cue symmetry, level-up anti-stack, legacy gain init & horizon overflow)', () => {
  it('[P1-4.1] resolves post-stagger effectiveSec before combatLimiter.tryAcquire/rollbackLast and recordElementalDuckTime, with zero phantom onsets on dropped voices', () => {
    // Capture solo baseline earth peak
    const soloCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 0.5 });
    const soloAudio = new NightcodexAudio({ createContext: () => soloCtx.asAudioContext() });
    expect(soloAudio.unlock()).toBe(true);
    const soloEarth = captureVoice(soloCtx, () =>
      soloAudio.playElementalCombatSfx({ element: 'earth', tier: 'light', relation: 'neutral' }),
    );
    expect(soloEarth.played).toBe(true);
    const soloEarthPeak = measureSummedPeakIntoBus(soloCtx, soloEarth.snapshot);
    soloAudio.dispose();

    // A. Wave 1 (4-voice AoE at t=1.000 -> post-stagger 1.000, 1.022, 1.044, 1.066) + Wave 2 at t=1.086
    const waveCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const waveAudio = new NightcodexAudio({ createContext: () => waveCtx.asAudioContext() });
    expect(waveAudio.unlock()).toBe(true);

    const wave1Elements: readonly ElementId[] = ['metal', 'fire', 'fire', 'wood'];
    const wave1Starts: number[] = [];
    for (const el of wave1Elements) {
      const res = captureVoice(waveCtx, () =>
        waveAudio.playElementalCombatSfx({ element: el, tier: 'light', relation: 'neutral' }),
      );
      expect(res.played, `wave1 ${el}`).toBe(true);
      wave1Starts.push(
        Math.min(...res.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
      );
    }
    expect(wave1Starts[0]).toBeCloseTo(1.0, 6);
    expect(wave1Starts[1]).toBeCloseTo(1.022, 6);
    expect(wave1Starts[2]).toBeCloseTo(1.044, 6);
    expect(wave1Starts[3]).toBeCloseTo(1.066, 6);

    // Advance +86ms to t=1.086: pre-stagger 1.000 expired (>= 85ms), but post-stagger 1.022/1.044/1.066 are STILL active!
    waveCtx.advanceTime(0.086);

    // Wave 2 fire hit MUST be capped (0 nodes) because Wave 1's two fire voices at 1.022 & 1.044 are still inside the 85ms window
    const nodesBeforeCappedFire = waveCtx.allNodes.length;
    expect(
      waveAudio.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' }),
    ).toBe(false);
    expect(waveCtx.allNodes.length).toBe(nodesBeforeCappedFire);

    // Wave 2 earth hit MUST see Wave 1's 3 active post-stagger voices (1.022, 1.044, 1.066) and attenuate to ~0.555x
    const wave2Earth = captureVoice(waveCtx, () =>
      waveAudio.playElementalCombatSfx({ element: 'earth', tier: 'light', relation: 'neutral' }),
    );
    expect(wave2Earth.played).toBe(true);
    const wave2EarthPeak = measureSummedPeakIntoBus(waveCtx, wave2Earth.snapshot);
    expect(wave2EarthPeak / soloEarthPeak).toBeCloseTo(1 / Math.sqrt(1 + 3 * 0.75), 2);
    expect(wave2EarthPeak).toBeLessThan(soloEarthPeak * 0.65);
    waveAudio.dispose();

    // B. Dropped voices must NOT leave phantom onset timestamps in elementalOnsetTimesSec
    const dropCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const dropAudio = new NightcodexAudio({ createContext: () => dropCtx.asAudioContext() });
    expect(dropAudio.unlock()).toBe(true);
    expect(dropAudio.playElementalCombatSfx({ element: 'fire', tier: 'light' })).toBe(true); // 3.000
    expect(dropAudio.playElementalCombatSfx({ element: 'fire', tier: 'light' })).toBe(true); // 3.022
    expect(dropAudio.playElementalCombatSfx({ element: 'fire', tier: 'light' })).toBe(false); // dropped!
    const nextWater = captureVoice(dropCtx, () =>
      dropAudio.playElementalCombatSfx({ element: 'water', tier: 'light' }),
    );
    expect(nextWater.played).toBe(true);
    const nextWaterStart = Math.min(
      ...nextWater.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(nextWaterStart).toBeCloseTo(3.044, 6);
    dropAudio.dispose();

    // C. Mid-voice fault on a staggered voice rolls back the exact post-stagger effectiveSec in combatLimiter
    const rbCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const rbAudio = new NightcodexAudio({ createContext: () => rbCtx.asAudioContext() });
    expect(rbAudio.unlock()).toBe(true);
    const firstMetal = captureVoice(rbCtx, () =>
      rbAudio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
    );
    expect(firstMetal.played).toBe(true);
    rbCtx.failOscillatorAfter = 1;
    expect(
      rbAudio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
    ).toBe(false);
    // Retry must succeed at 5.022 with 1-overlap gainScale (not blocked as 3rd metal hit or bumped to 5.044)
    const retryMetal = captureVoice(rbCtx, () =>
      rbAudio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
    );
    expect(retryMetal.played).toBe(true);
    expect(
      Math.min(...retryMetal.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
    ).toBeCloseTo(5.022, 6);
    expect(retryMetal.snapshot.maxPeakGain / firstMetal.snapshot.maxPeakGain).toBeCloseTo(
      1 / Math.sqrt(1.75),
      4,
    );
    rbAudio.dispose();

    // D. recordElementalDuckTime records post-stagger effectiveSec so follow-up crit within 90ms of actual duck suppresses duplicate duck
    const duckCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 7.0 });
    const duckAudio = new NightcodexAudio({ createContext: () => duckCtx.asAudioContext() });
    expect(duckAudio.unlock()).toBe(true);
    const { ambienceGain } = duckCtx.getBusNodes();
    expect(duckAudio.playCue('weakness-add')).toBe(true); // 7.000 (no duck)
    expect(duckAudio.playElementalCombatSfx({ element: 'metal', tier: 'light' })).toBe(true); // 7.022 (no duck)
    expect(duckAudio.playElementalCombatSfx({ element: 'fire', isCrit: true })).toBe(true); // staggered to 7.044 (ducks at 7.044!)
    expect(ambienceGain.gain.events).toHaveLength(4);

    // Advance +100ms to 7.100 (> 90ms after pre-stagger 7.000, but only 56ms after actual duck at 7.044)
    duckCtx.advanceTime(0.1);
    expect(duckAudio.playElementalCombatSfx({ element: 'water', isCrit: true })).toBe(true);
    expect(ambienceGain.gain.events).toHaveLength(4);
    duckAudio.dispose();
  });

  it('[P1-4.2] symmetrically micro-staggers playCue combat/hero cues off elementalOnsetTimesSec by >= 20ms', () => {
    // 1. Elemental hit at t=1.000 followed by shield-break + unit-defeat at t=1.000
    const comboCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const comboAudio = new NightcodexAudio({ createContext: () => comboCtx.asAudioContext() });
    expect(comboAudio.unlock()).toBe(true);

    const elemHit = captureVoice(comboCtx, () =>
      comboAudio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
    );
    const shieldBreak = captureVoice(comboCtx, () => comboAudio.playCue('shield-break'));
    const unitDefeat = captureVoice(comboCtx, () => comboAudio.playCue('unit-defeat'));

    expect(elemHit.played).toBe(true);
    expect(shieldBreak.played).toBe(true);
    expect(unitDefeat.played).toBe(true);

    const elemStart = Math.min(
      ...elemHit.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    const sbStart = Math.min(
      ...shieldBreak.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    const koStart = Math.min(
      ...unitDefeat.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );

    expect(elemStart).toBeCloseTo(1.0, 6);
    expect(sbStart - elemStart).toBeGreaterThanOrEqual(0.02 - 1e-6);
    expect(koStart - sbStart).toBeGreaterThanOrEqual(0.02 - 1e-6);
    comboAudio.dispose();

    // 2. Every cross-cue-participating playCue staggers >= 20ms off an immediately preceding elemental onset
    const crossCues = [
      'shield-break',
      'unit-defeat',
      'boss-gong',
      'hit-crit',
      'hit-heavy',
      'weakness-add',
      'bind-success',
      'unlock-chime',
      'heal',
    ] as const;

    for (const cue of crossCues) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const elem = captureVoice(ctx, () =>
        audio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
      );
      const follow = captureVoice(ctx, () => audio.playCue(cue));
      expect(elem.played).toBe(true);
      expect(follow.played, `${cue} after elemental`).toBe(true);

      const tElem = Math.min(
        ...elem.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
      );
      const tCue = Math.min(
        ...follow.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
      );
      expect(tCue - tElem, `${cue} cross-cue stagger off elemental`).toBeGreaterThanOrEqual(
        0.02 - 1e-6,
      );
      audio.dispose();
    }
  });

  it('[P1-4.3] routes playLevelUpCue through anti-stacking (cap <= 2), cross-cue stagger, combatLimiter accent scaling, duck dedupe, and buildLevelUpVoice options', () => {
    // 1. Worst-case lethal celebration storm at t=1.000 (both orders):
    //    lethal elemental ult crit + unit-defeat + unlock-chime + 3x playLevelUpCue
    for (const order of ['combat-first', 'levelup-first'] as const) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();

      const acceptedSnaps: VoiceSnapshot[] = [];
      const acceptedStarts: number[] = [];
      const recordAccepted = (snap: VoiceSnapshot): void => {
        acceptedSnaps.push(snap);
        acceptedStarts.push(
          Math.min(...snap.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY)),
        );
      };

      const fireCombatCluster = (): void => {
        const lethal = captureVoice(mockCtx, () =>
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
          }),
        );
        const ko = captureVoice(mockCtx, () => audio.playCue('unit-defeat'));
        const chime = captureVoice(mockCtx, () => audio.playCue('unlock-chime'));
        expect(lethal.played).toBe(true);
        expect(ko.played).toBe(true);
        expect(chime.played).toBe(true);
        recordAccepted(lethal.snapshot);
        recordAccepted(ko.snapshot);
        recordAccepted(chime.snapshot);
      };

      const levelUpResults: boolean[] = [];
      const fireTripleLevelUp = (): void => {
        for (let i = 0; i < 3; i++) {
          const nodesBefore = mockCtx.allNodes.length;
          const res = captureVoice(mockCtx, () => audio.playLevelUpCue());
          levelUpResults.push(res.played);
          if (res.played) {
            recordAccepted(res.snapshot);
          } else {
            expect(mockCtx.allNodes.length).toBe(nodesBefore);
          }
        }
      };

      if (order === 'combat-first') {
        fireCombatCluster();
        const duckCountBeforeLevelUps = ambienceGain.gain.events.length;
        fireTripleLevelUp();
        // Level-ups must NOT schedule redundant deep ducks within 90ms of unit-defeat's deep duck
        expect(ambienceGain.gain.events.length, `${order} level-up duck dedupe`).toBe(
          duckCountBeforeLevelUps,
        );
      } else {
        fireTripleLevelUp();
        // Standalone triple level-up schedules exactly ONE 4-event deep duck
        expect(ambienceGain.gain.events, `${order} triple level-up single duck`).toHaveLength(4);
        fireCombatCluster();
        // unit-defeat / unlock-chime / lethal fire crit within 90ms of level-up's deep duck also avoid redundant deep ducks
        expect(ambienceGain.gain.events, `${order} same-beat deep duck dedupe`).toHaveLength(4);
      }

      // Level-up strictly capped at <= 2 (3rd dropped with 0 nodes)
      expect(levelUpResults, `${order} level-up cap`).toEqual([true, true, false]);
      expect(acceptedSnaps).toHaveLength(5);

      // Every single accepted voice staggers cleanly off every other onset (>= 18ms apart)
      const sortedStarts = [...acceptedStarts].sort((a, b) => a - b);
      for (let i = 1; i < sortedStarts.length; i++) {
        expect(sortedStarts[i]! - sortedStarts[i - 1]!, `${order} onset gap ${i}`).toBeGreaterThanOrEqual(
          0.018 - 1e-6,
        );
      }

      // Combined peak entering sfxGain stays strictly < 0.82
      expect(measureSummedPeakIntoBus(mockCtx, acceptedSnaps), `${order} peak`).toBeLessThan(0.82);

      audio.dispose();
    }

    // 2. Standalone triple playLevelUpCue verifies detune, attenuation, and non-fatal duck fault isolation
    const soloCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const soloAudio = new NightcodexAudio({ createContext: () => soloCtx.asAudioContext() });
    expect(soloAudio.unlock()).toBe(true);
    const soloLevel = captureVoice(soloCtx, () => soloAudio.playLevelUpCue());
    expect(soloLevel.played).toBe(true);
    const soloLevelPeak = measureSummedPeakIntoBus(soloCtx, soloLevel.snapshot);
    const soloFreq0 = soloLevel.snapshot.oscs[0]!.frequency.evaluateAt(2.0);
    soloAudio.dispose();

    const faultCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
    const faultAudio = new NightcodexAudio({ createContext: () => faultCtx.asAudioContext() });
    expect(faultAudio.unlock()).toBe(true);
    const { ambienceGain: faultAmbience } = faultCtx.getBusNodes();
    faultAmbience.gain.cancelAndHoldAtTime = () => {
      throw new Error('Injected level-up duck fault');
    };

    const lv1 = captureVoice(faultCtx, () => faultAudio.playLevelUpCue());
    const lv2 = captureVoice(faultCtx, () => faultAudio.playLevelUpCue());
    const lv3NodesBefore = faultCtx.allNodes.length;
    const lv3Played = faultAudio.playLevelUpCue();

    expect(lv1.played).toBe(true);
    expect(lv2.played).toBe(true);
    expect(lv3Played).toBe(false);
    expect(faultCtx.allNodes.length).toBe(lv3NodesBefore);

    const lv1Start = requireDefined(lv1.snapshot.oscs[0]?.startTime, 'lv1 start');
    const lv2Start = requireDefined(lv2.snapshot.oscs[0]?.startTime, 'lv2 start');
    expect(lv2Start - lv1Start).toBeGreaterThanOrEqual(0.045 - 1e-6);
    const lv2Freq0 = lv2.snapshot.oscs[0]!.frequency.evaluateAt(lv2Start);
    expect(lv2Freq0 / soloFreq0).not.toBeCloseTo(1.0, 4);
    expect(measureSummedPeakIntoBus(faultCtx, lv2.snapshot)).toBeLessThan(soloLevelPeak * 0.55);
    faultAudio.dispose();

    // 3. Direct buildLevelUpVoice accepts optional gainScale & detuneRatio (backward-compatible)
    const directCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const dest = directCtx.createGain();
    dest.connect(directCtx.destination);
    const baseSources: AudioScheduledSourceNode[] = [];
    const baseNodes: AudioNode[] = [];
    const oscIdxBase = directCtx.oscillators.length;
    const gainIdxBase = directCtx.gains.length;
    buildLevelUpVoice({
      ctx: directCtx.asAudioContext(),
      dest: dest as unknown as GainNode,
      startTimeSec: 1.0,
      whiteNoiseBuffer: null,
      pinkNoiseBuffer: null,
      rng: () => 0.5,
      sources: baseSources,
      nodes: baseNodes,
    });
    const baseFreq = directCtx.oscillators[oscIdxBase]!.frequency.evaluateAt(1.0);
    const baseMaxGain = Math.max(
      ...directCtx.gains.slice(gainIdxBase).flatMap((g) => g.gain.events.map((e) => e.value ?? 0)),
    );

    const scaledSources: AudioScheduledSourceNode[] = [];
    const scaledNodes: AudioNode[] = [];
    const oscIdxScaled = directCtx.oscillators.length;
    const gainIdxScaled = directCtx.gains.length;
    buildLevelUpVoice(
      {
        ctx: directCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: 1.0,
        whiteNoiseBuffer: null,
        pinkNoiseBuffer: null,
        rng: () => 0.5,
        sources: scaledSources,
        nodes: scaledNodes,
      },
      { gainScale: 0.5, detuneRatio: 1.02 },
    );
    const scaledFreq = directCtx.oscillators[oscIdxScaled]!.frequency.evaluateAt(1.0);
    const scaledMaxGain = Math.max(
      ...directCtx.gains.slice(gainIdxScaled).flatMap((g) => g.gain.events.map((e) => e.value ?? 0)),
    );
    expect(scaledFreq).toBeCloseTo(baseFreq * 1.02, 4);
    expect(scaledMaxGain).toBeCloseTo(baseMaxGain * 0.5, 6);
  });

  it('[P2-4.4] initializes gain.value = MIN_EXP_GAIN and initial filter frequency on all 7 legacy cues when delayed', () => {
    const legacyCases: readonly {
      readonly label: string;
      readonly invoke: (audio: NightcodexAudio) => boolean;
    }[] = [
      { label: 'footstep', invoke: (a) => a.playCue('footstep', { delaySec: 0.3 }) },
      { label: 'ui-click(focus)', invoke: (a) => a.playCue('ui-click', { variant: 'focus', delaySec: 0.3 }) },
      { label: 'ui-click(confirm)', invoke: (a) => a.playCue('ui-click', { variant: 'confirm', delaySec: 0.3 }) },
      { label: 'hit-light', invoke: (a) => a.playCue('hit-light', { element: 'metal', delaySec: 0.3 }) },
      { label: 'unit-swap', invoke: (a) => a.playCue('unit-swap', { delaySec: 0.3 }) },
      { label: 'bind-cast', invoke: (a) => a.playCue('bind-cast', { delaySec: 0.3 }) },
      { label: 'bind-fail', invoke: (a) => a.playCue('bind-fail', { delaySec: 0.3 }) },
      { label: 'card-flip', invoke: (a) => a.playCue('card-flip', { delaySec: 0.3 }) },
    ];

    for (const { label, invoke } of legacyCases) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const { played, snapshot } = captureVoice(mockCtx, () => invoke(audio));
      expect(played, label).toBe(true);
      expect(snapshot.gains.length, `${label} gains`).toBeGreaterThan(0);

      // Before the delayed start (currentTime = 2.0 < 2.3), every gain node must sit at MIN_EXP_GAIN (0.0001), never default 1.0
      for (let i = 0; i < snapshot.gains.length; i++) {
        const g = requireDefined(snapshot.gains[i], `${label} gain ${i}`);
        expect(g.gain.value, `${label} gain[${i}] intrinsic pre-start value`).toBeCloseTo(0.0001, 6);
      }

      // Every filter node must initialize its intrinsic frequency to its scheduled start frequency at t = 2.3
      for (let i = 0; i < snapshot.filters.length; i++) {
        const f = requireDefined(snapshot.filters[i], `${label} filter ${i}`);
        const firstSetEvent = f.frequency.events.find((e) => e.kind === 'setValueAtTime');
        const expectedStartHz = requireDefined(firstSetEvent?.value, `${label} filter[${i}] startHz`);
        expect(f.frequency.value, `${label} filter[${i}] intrinsic frequency`).toBeCloseTo(
          expectedStartHz,
          4,
        );
      }

      audio.dispose();
    }
  });

  it('[P2-4.5] attenuates colliding onsets by 0.7x when micro-stagger hits the 0.85s MAX_SFX_DELAY_SEC horizon while preserving the <= 0.85s clamp', () => {
    // 1. Elemental horizon collision at delaySec: 0.85
    const baseElemCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const baseElemAudio = new NightcodexAudio({ createContext: () => baseElemCtx.asAudioContext() });
    expect(baseElemAudio.unlock()).toBe(true);
    expect(
      baseElemAudio.playElementalCombatSfx({ element: 'water', tier: 'light', delaySec: 0 }),
    ).toBe(true);
    const nonCollidingFire = captureVoice(baseElemCtx, () =>
      baseElemAudio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0 }),
    );
    expect(nonCollidingFire.played).toBe(true);
    const nonCollidingFirePeak = measureSummedPeakIntoBus(baseElemCtx, nonCollidingFire.snapshot);
    baseElemAudio.dispose();

    const horizonElemCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const horizonElemAudio = new NightcodexAudio({
      createContext: () => horizonElemCtx.asAudioContext(),
    });
    expect(horizonElemAudio.unlock()).toBe(true);
    expect(
      horizonElemAudio.playElementalCombatSfx({ element: 'water', tier: 'light', delaySec: 0.85 }),
    ).toBe(true);
    const collidingFire = captureVoice(horizonElemCtx, () =>
      horizonElemAudio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.85 }),
    );
    expect(collidingFire.played).toBe(true);
    const collidingFireStart = Math.min(
      ...collidingFire.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(collidingFireStart).toBeCloseTo(5.85, 6);
    const collidingFirePeak = measureSummedPeakIntoBus(horizonElemCtx, collidingFire.snapshot);
    expect(collidingFirePeak / nonCollidingFirePeak).toBeCloseTo(0.7, 2);
    horizonElemAudio.dispose();

    // 2. Cross-cue playCue horizon collision at delaySec: 0.85
    const baseCueCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 8.0 });
    const baseCueAudio = new NightcodexAudio({ createContext: () => baseCueCtx.asAudioContext() });
    expect(baseCueAudio.unlock()).toBe(true);
    const soloWeak = captureVoice(baseCueCtx, () =>
      baseCueAudio.playCue('weakness-add', { delaySec: 0 }),
    );
    expect(soloWeak.played).toBe(true);
    const soloWeakPeak = measureSummedPeakIntoBus(baseCueCtx, soloWeak.snapshot);
    baseCueAudio.dispose();

    const horizonCueCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 8.0 });
    const horizonCueAudio = new NightcodexAudio({
      createContext: () => horizonCueCtx.asAudioContext(),
    });
    expect(horizonCueAudio.unlock()).toBe(true);
    expect(horizonCueAudio.playCue('hit-crit', { delaySec: 0.85 })).toBe(true);
    const collidingWeak = captureVoice(horizonCueCtx, () =>
      horizonCueAudio.playCue('weakness-add', { delaySec: 0.85 }),
    );
    expect(collidingWeak.played).toBe(true);
    const collidingWeakStart = Math.min(
      ...collidingWeak.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(collidingWeakStart).toBeCloseTo(8.85, 6);
    const collidingWeakPeak = measureSummedPeakIntoBus(horizonCueCtx, collidingWeak.snapshot);
    expect(collidingWeak.snapshot.maxPeakGain / soloWeak.snapshot.maxPeakGain).toBeCloseTo(0.7, 6);
    expect(collidingWeakPeak / soloWeakPeak).toBeCloseTo(0.7, 1);
    expect(collidingWeakPeak).toBeLessThan(soloWeakPeak * 0.75);
    horizonCueAudio.dispose();

    // 3. Same-cue horizon collision (2x playLevelUpCue(0.85) must stay <= nowCtx + 0.85 and attenuate by 0.7x)
    const baseLvCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const baseLvAudio = new NightcodexAudio({ createContext: () => baseLvCtx.asAudioContext() });
    expect(baseLvAudio.unlock()).toBe(true);
    expect(baseLvAudio.playLevelUpCue(0)).toBe(true);
    const secondLvNormal = captureVoice(baseLvCtx, () => baseLvAudio.playLevelUpCue(0));
    expect(secondLvNormal.played).toBe(true);
    baseLvAudio.dispose();

    const horizonLvCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const horizonLvAudio = new NightcodexAudio({
      createContext: () => horizonLvCtx.asAudioContext(),
    });
    expect(horizonLvAudio.unlock()).toBe(true);
    expect(horizonLvAudio.playLevelUpCue(0.85)).toBe(true);
    const secondLvHorizon = captureVoice(horizonLvCtx, () => horizonLvAudio.playLevelUpCue(0.85));
    expect(secondLvHorizon.played).toBe(true);
    const secondLvHorizonStart = Math.min(
      ...secondLvHorizon.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(secondLvHorizonStart).toBeLessThanOrEqual(5.85 + 1e-6);
    expect(secondLvHorizon.snapshot.maxPeakGain / secondLvNormal.snapshot.maxPeakGain).toBeCloseTo(
      0.7,
      4,
    );
    horizonLvAudio.dispose();

    // 4. Same-cue + elemental cross-cue at horizon (unit-defeat 0.80 + fire 0.85 + unit-defeat 0.80 <= 5.85)
    const mixedHorizonCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const mixedHorizonAudio = new NightcodexAudio({
      createContext: () => mixedHorizonCtx.asAudioContext(),
    });
    expect(mixedHorizonAudio.unlock()).toBe(true);
    expect(mixedHorizonAudio.playCue('unit-defeat', { delaySec: 0.8 })).toBe(true);
    expect(
      mixedHorizonAudio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.85 }),
    ).toBe(true);
    const secondDefeatHorizon = captureVoice(mixedHorizonCtx, () =>
      mixedHorizonAudio.playCue('unit-defeat', { delaySec: 0.8 }),
    );
    expect(secondDefeatHorizon.played).toBe(true);
    const secondDefeatStart = Math.min(
      ...secondDefeatHorizon.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(secondDefeatStart).toBeLessThanOrEqual(5.85 + 1e-6);
    mixedHorizonAudio.dispose();
  });

  it('[P1-4.3] deduplicates mid-ramp deep ducks (0.22s window) for boss-gong + playLevelUpCue(0.16) while attenuating gain, and cleanly schedules boss-gong + playLevelUpCue(0.42) within headroom', () => {
    const baseAmbience = AUDIO_GAIN_DEFAULTS.ambience;
    const deepDuck = baseAmbience * 0.5;

    // Baseline solo level-up summed peak for exact attenuation verification
    const soloCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const soloAudio = new NightcodexAudio({ createContext: () => soloCtx.asAudioContext() });
    expect(soloAudio.unlock()).toBe(true);
    const soloLevel = captureVoice(soloCtx, () => soloAudio.playLevelUpCue());
    expect(soloLevel.played).toBe(true);
    const soloLevelPeak = measureSummedPeakIntoBus(soloCtx, soloLevel.snapshot);
    soloAudio.dispose();

    // 1. boss-gong at t=0 followed by playLevelUpCue(0.16) (inside 0.18s accent coordination & 0.22s deep-duck dedupe windows):
    //    must attenuate playLevelUpCue gain AND suppress duplicate mid-ramp duckAmbience()
    const midCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const midAudio = new NightcodexAudio({ createContext: () => midCtx.asAudioContext() });
    expect(midAudio.unlock()).toBe(true);
    const { ambienceGain: midAmbience } = midCtx.getBusNodes();

    const midGong = captureVoice(midCtx, () => midAudio.playCue('boss-gong'));
    expect(midGong.played).toBe(true);
    expect(midAmbience.gain.events).toHaveLength(4);

    const midLevel = captureVoice(midCtx, () => midAudio.playLevelUpCue(0.16));
    expect(midLevel.played).toBe(true);

    const midLevelStart = Math.min(
      ...midLevel.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(midLevelStart).toBeCloseTo(2.16, 6);

    // Gain attenuated via shared 0.18s accent coordination window (1 / sqrt(1 + 1.65) ≈ 0.614)
    const midLevelPeak = measureSummedPeakIntoBus(midCtx, midLevel.snapshot);
    expect(midLevel.snapshot.maxPeakGain / soloLevel.snapshot.maxPeakGain).toBeCloseTo(
      1 / Math.sqrt(1 + 1.65),
      6,
    );
    expect(midLevelPeak).toBeLessThan(soloLevelPeak * 0.7);

    // Duplicate mid-ramp duckAmbience() suppressed: ambience retains only boss-gong's single 4-event envelope
    expect(midAmbience.gain.events).toHaveLength(4);
    expect(midAmbience.gain.evaluateAt(2.2)).toBeCloseTo(deepDuck, 6);
    expect(midAmbience.gain.evaluateAt(3.0)).toBeCloseTo(baseAmbience, 6);

    // Combined peak stays strictly well within headroom
    expect(measureSummedPeakIntoBus(midCtx, [midGong.snapshot, midLevel.snapshot])).toBeLessThan(0.65);
    midAudio.dispose();

    // 1b. Also verify 0.18s boss-floor follow-up stays inside the 0.22s deep-duck dedupe window
    const bossFloorCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
    const bossFloorAudio = new NightcodexAudio({
      createContext: () => bossFloorCtx.asAudioContext(),
    });
    expect(bossFloorAudio.unlock()).toBe(true);
    const { ambienceGain: bossFloorAmbience } = bossFloorCtx.getBusNodes();
    expect(bossFloorAudio.playCue('boss-gong')).toBe(true);
    expect(bossFloorAmbience.gain.events).toHaveLength(4);
    expect(bossFloorAudio.playLevelUpCue(0.18)).toBe(true);
    expect(bossFloorAmbience.gain.events).toHaveLength(4);
    bossFloorAudio.dispose();

    // 2. boss-gong at t=0 followed by playLevelUpCue(0.42):
    //    cleanly schedules level-up after the initial gong attack & deep-duck attack ramp, within headroom
    const lateCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 6.0 });
    const lateAudio = new NightcodexAudio({ createContext: () => lateCtx.asAudioContext() });
    expect(lateAudio.unlock()).toBe(true);
    const { ambienceGain: lateAmbience } = lateCtx.getBusNodes();

    const lateGong = captureVoice(lateCtx, () => lateAudio.playCue('boss-gong'));
    expect(lateGong.played).toBe(true);
    expect(lateAmbience.gain.events).toHaveLength(4);
    const expectedAt6_42 = lateAmbience.gain.evaluateAt(6.42);

    const lateLevel = captureVoice(lateCtx, () => lateAudio.playLevelUpCue(0.42));
    expect(lateLevel.played).toBe(true);

    const lateLevelStart = Math.min(
      ...lateLevel.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(lateLevelStart).toBeCloseTo(6.42, 6);

    // Outside 0.18s accent window -> full canonical level-up voice peak
    const lateLevelPeak = measureSummedPeakIntoBus(lateCtx, lateLevel.snapshot);
    expect(lateLevelPeak).toBeCloseTo(soloLevelPeak, 4);

    // Outside 0.22s deep-duck dedupe window -> smoothly extends ambience duck with zero click
    expect(lateAmbience.gain.events.length).toBeGreaterThan(4);
    expect(lateAmbience.gain.evaluateAt(6.42)).toBeCloseTo(expectedAt6_42, 6);
    expect(lateAmbience.gain.evaluateAt(6.62)).toBeCloseTo(deepDuck, 6);
    expect(lateAmbience.gain.evaluateAt(7.42)).toBeCloseTo(baseAmbience, 6);

    // Combined peak across gong + delayed level-up stays cleanly within headroom
    expect(measureSummedPeakIntoBus(lateCtx, [lateGong.snapshot, lateLevel.snapshot])).toBeLessThan(0.55);
    lateAudio.dispose();
  });
});

describe('10. 5-category audit audio fixes ([P1-5] shallower future duck preservation, [P1-6] intrinsic AudioParam init, [P2-2] unit-swap anti-stacking)', () => {
  it('[P1-5] preserves later shallower scheduled duck troughs and recovery tails when a deeper duck fires mid-trough (standard & Safari fallback)', () => {
    const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
    const deepDuck = base * 0.5; // 0.125

    for (const omitCancelAndHold of [false, true]) {
      // Case 1: Beat-0 deep duck at t=1.0 (trough 0.125 at 1.2), Beat-2 shallower crit duck at t=1.6
      // (trough 0.18 at 1.8, recovery to 0.25 at 2.6), then second deep cue at t=1.2 (gain=0.125 < 0.18).
      const ctx1 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 1.0,
        omitCancelAndHold,
      });
      const audio1 = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio1.unlock()).toBe(true);
      const { ambienceGain: amb1 } = ctx1.getBusNodes();

      expect(audio1.playCue('boss-gong')).toBe(true);
      expect(
        audio1.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.6 }),
      ).toBe(true);
      expect(amb1.gain.evaluateAt(1.2)).toBeCloseTo(deepDuck, 6);
      expect(amb1.gain.evaluateAt(1.8)).toBeCloseTo(base * 0.72, 6);
      expect(amb1.gain.evaluateAt(2.6)).toBeCloseTo(base, 6);

      ctx1.advanceTime(0.2); // t = 1.2 (mid-trough, gain = 0.125)
      expect(audio1.playCue('unit-defeat')).toBe(true);

      // Must keep -6dB floor across Beat-2 trough (1.8s) and preserve Beat-2 recovery tail through 2.6s
      expect(amb1.gain.evaluateAt(1.2), `case1 omit=${omitCancelAndHold} t=1.2`).toBeCloseTo(deepDuck, 6);
      expect(amb1.gain.evaluateAt(1.4), `case1 omit=${omitCancelAndHold} t=1.4`).toBeCloseTo(deepDuck, 6);
      expect(amb1.gain.evaluateAt(1.8), `case1 omit=${omitCancelAndHold} t=1.8`).toBeCloseTo(deepDuck, 6);
      expect(amb1.gain.evaluateAt(2.2), `case1 omit=${omitCancelAndHold} t=2.2`).toBeLessThan(base - 0.05);
      expect(amb1.gain.evaluateAt(2.6), `case1 omit=${omitCancelAndHold} t=2.6`).toBeCloseTo(base, 6);

      // Verify piecewise-linear continuity (zero step clicks) across 1.0..2.7
      const dt = 0.005;
      let prev1 = amb1.gain.evaluateAt(1.0);
      for (let t = 1.0 + dt; t <= 2.7 + 1e-9; t += dt) {
        const cur = amb1.gain.evaluateAt(t);
        expect(Math.abs(cur - prev1), `case1 continuity omit=${omitCancelAndHold} t=${t}`).toBeLessThanOrEqual(
          0.75 * dt + 1e-6,
        );
        prev1 = cur;
      }
      audio1.dispose();

      // Case 2: Beat-2 shallower crit scheduled at delaySec=0.4 (1.4..1.6 flat plateau at 0.15625, recovery at 2.4),
      // then deep cue fires at t=1.2 (gain=0.125 < 0.15625).
      const ctx2 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 1.0,
        omitCancelAndHold,
      });
      const audio2 = new NightcodexAudio({ createContext: () => ctx2.asAudioContext() });
      expect(audio2.unlock()).toBe(true);
      const { ambienceGain: amb2 } = ctx2.getBusNodes();

      expect(audio2.playCue('boss-gong')).toBe(true);
      expect(
        audio2.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.4 }),
      ).toBe(true);
      ctx2.advanceTime(0.2); // t = 1.2
      expect(audio2.playCue('unit-defeat')).toBe(true);

      expect(amb2.gain.evaluateAt(1.6), `case2 omit=${omitCancelAndHold} t=1.6`).toBeCloseTo(deepDuck, 6);
      expect(amb2.gain.evaluateAt(2.2), `case2 omit=${omitCancelAndHold} t=2.2`).toBeLessThan(base - 0.02);
      expect(amb2.gain.evaluateAt(2.4), `case2 omit=${omitCancelAndHold} t=2.4`).toBeCloseTo(base, 6);
      audio2.dispose();

      // Case 3: Future-scheduled deep duck at delaySec=0.25 (t=1.25, gain=0.1328125 < 0.18) while Beat-2 crit at 1.6..2.6 is pending
      const ctx3 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 1.0,
        omitCancelAndHold,
      });
      const audio3 = new NightcodexAudio({ createContext: () => ctx3.asAudioContext() });
      expect(audio3.unlock()).toBe(true);
      const { ambienceGain: amb3 } = ctx3.getBusNodes();

      expect(audio3.playCue('boss-gong')).toBe(true);
      expect(
        audio3.playElementalCombatSfx({ element: 'fire', isCrit: true, delaySec: 0.6 }),
      ).toBe(true);
      expect(audio3.playCue('unit-defeat', { delaySec: 0.25 })).toBe(true);

      expect(amb3.gain.evaluateAt(1.8), `case3 omit=${omitCancelAndHold} t=1.8`).toBeCloseTo(deepDuck, 6);
      expect(amb3.gain.evaluateAt(2.25), `case3 omit=${omitCancelAndHold} t=2.25`).toBeLessThan(base - 0.04);
      expect(amb3.gain.evaluateAt(2.6), `case3 omit=${omitCancelAndHold} t=2.6`).toBeCloseTo(base, 6);
      audio3.dispose();
    }
  });

  it('[P1-6] initializes intrinsic AudioParam.value before setParamValue in startAmbience, playBossGong, and playAmbienceGuqinHarmonic', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      // 1. startAmbience at currentTime = 2.0: pre-start intrinsic values (t = 0) must match scheduled start values
      const ambCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const ambAudio = new NightcodexAudio({ createContext: () => ambCtx.asAudioContext() });
      expect(ambAudio.unlock()).toBe(true);
      const { ambienceGain } = ambCtx.getBusNodes();

      const gainsBeforeAmb = ambCtx.gains.length;
      const filtersBeforeAmb = ambCtx.biquadFilters.length;
      const oscsBeforeAmb = ambCtx.oscillators.length;
      expect(ambAudio.startAmbience('normal')).toBe(true);

      const bedFilter = requireDefined(ambCtx.biquadFilters[filtersBeforeAmb], 'ambience bedFilter');
      const lfo = requireDefined(ambCtx.oscillators[oscsBeforeAmb], 'ambience lfo');
      const ambGains = ambCtx.gains.slice(gainsBeforeAmb);
      const lfoGain = requireDefined(
        ambGains.find((g) => g.activeConnections.has(bedFilter.frequency)),
        'ambience lfoGain',
      );
      const bedGain = requireDefined(
        ambGains.find((g) => g.activeConnections.has(ambienceGain)),
        'ambience bedGain',
      );

      expect(bedFilter.frequency.evaluateAt(0), 'startAmbience filter.frequency intrinsic').toBeCloseTo(300, 6);
      expect(bedFilter.Q.evaluateAt(0), 'startAmbience filter.Q intrinsic').toBeCloseTo(1.4, 6);
      expect(lfo.frequency.evaluateAt(0), 'startAmbience lfo.frequency intrinsic').toBeCloseTo(1 / 14, 8);
      expect(lfoGain.gain.evaluateAt(0), 'startAmbience lfoGain.gain intrinsic').toBeCloseTo(120, 6);
      expect(bedGain.gain.evaluateAt(0), 'startAmbience bedGain.gain intrinsic').toBeCloseTo(0.0001, 6);

      // 2. playAmbienceGuqinHarmonic across multiple timer cycles: verify pre-start intrinsic values at t = 0
      for (let cycle = 0; cycle < 3; cycle++) {
        const gBefore = ambCtx.gains.length;
        const fBefore = ambCtx.biquadFilters.length;
        const oBefore = ambCtx.oscillators.length;
        vi.advanceTimersToNextTimer();

        const lp = requireDefined(ambCtx.biquadFilters[fBefore], `guqin[${cycle}] lp`);
        const guqinOscs = ambCtx.oscillators.slice(oBefore);
        const guqinGains = ambCtx.gains.slice(gBefore);
        expect(guqinOscs).toHaveLength(2);
        expect(guqinGains).toHaveLength(2);

        const fund = requireDefined(guqinOscs[0], `guqin[${cycle}] fund`);
        const harm = requireDefined(guqinOscs[1], `guqin[${cycle}] harm`);
        const fundGain = requireDefined(guqinGains[0], `guqin[${cycle}] fundGain`);
        const harmGain = requireDefined(guqinGains[1], `guqin[${cycle}] harmGain`);
        const scheduledFreq = fund.frequency.evaluateAt(ambCtx.currentTime);

        expect(lp.frequency.evaluateAt(0), `guqin[${cycle}] lp.frequency intrinsic`).toBeCloseTo(1800, 6);
        expect(lp.Q.evaluateAt(0), `guqin[${cycle}] lp.Q intrinsic`).toBeCloseTo(0.7, 6);
        expect(fund.frequency.evaluateAt(0), `guqin[${cycle}] fund.frequency intrinsic`).toBeCloseTo(
          scheduledFreq,
          6,
        );
        expect(harm.frequency.evaluateAt(0), `guqin[${cycle}] harm.frequency intrinsic`).toBeCloseTo(
          scheduledFreq * 2,
          6,
        );
        expect(fundGain.gain.evaluateAt(0), `guqin[${cycle}] fundGain.gain intrinsic`).toBeCloseTo(
          0.0001,
          6,
        );
        expect(harmGain.gain.evaluateAt(0), `guqin[${cycle}] harmGain.gain intrinsic`).toBeCloseTo(
          0.0001,
          6,
        );
        ambCtx.advanceTime(2.0);
      }
      ambAudio.dispose();

      // 3. playBossGong with delaySec = 0.3 at currentTime = 2.0 (t = 2.3): partialGain.gain.value must equal partial.weight before t = 2.3
      const gongCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const gongAudio = new NightcodexAudio({ createContext: () => gongCtx.asAudioContext() });
      expect(gongAudio.unlock()).toBe(true);

      const gong = captureVoice(gongCtx, () => gongAudio.playCue('boss-gong', { delaySec: 0.3 }));
      expect(gong.played).toBe(true);

      const gongLp = requireDefined(gong.snapshot.filters[0], 'gongLp');
      expect(gongLp.frequency.value, 'gongLp.frequency intrinsic').toBeCloseTo(240, 6);
      expect(gongLp.Q.value, 'gongLp.Q intrinsic').toBeCloseTo(1.2, 6);

      const gongGain = requireDefined(gong.snapshot.gains[0], 'gongGain');
      expect(gongGain.gain.value, 'gongGain.gain intrinsic').toBeCloseTo(0.0001, 6);

      const expectedWeights = [0.36, 0.26, 0.18, 0.12, 0.08];
      const expectedRatios = [1.0, 1.41, 2.13, 2.91, 3.85];
      const partialGains = gong.snapshot.gains.slice(1);
      expect(partialGains).toHaveLength(5);
      expect(gong.snapshot.oscs).toHaveLength(5);
      for (let i = 0; i < expectedWeights.length; i++) {
        const pg = requireDefined(partialGains[i], `gong partialGain[${i}]`);
        const po = requireDefined(gong.snapshot.oscs[i], `gong partialOsc[${i}]`);
        expect(pg.gain.value, `gong partialGain[${i}] intrinsic`).toBeCloseTo(
          expectedWeights[i]!,
          6,
        );
        expect(po.frequency.value, `gong partialOsc[${i}] intrinsic`).toBeCloseTo(
          PENTATONIC_D_HZ.D2 * expectedRatios[i]!,
          4,
        );
      }
      gongAudio.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('[P2-2] applies anti-stacking (micro-stagger +45ms, gain [1.0, 0.72, 0.56], detune [1.0, 1.014, 0.986], cap 3 in 220ms, cross-cue stagger) to unit-swap without throttling', () => {
    // 1. Concurrent boss_summoned burst: 4 simultaneous unit-swap calls at identical timestamp t = 5.0
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();

    const swaps: VoiceSnapshot[] = [];
    for (let i = 0; i < 3; i++) {
      const res = captureVoice(mockCtx, () => audio.playCue('unit-swap'));
      expect(res.played, `unit-swap[${i}] accepted`).toBe(true);
      swaps.push(res.snapshot);
    }

    // 4th simultaneous unit-swap within 220ms capWindowSec is dropped cleanly with 0 nodes spawned
    const nodesBefore4th = mockCtx.allNodes.length;
    expect(audio.playCue('unit-swap')).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesBefore4th);

    // Zero ambience ducking side effects
    expect(ambienceGain.gain.events).toHaveLength(0);

    const expectedStarts = [5.0, 5.045, 5.09];
    const expectedGainScales = [1.0, 0.72, 0.56];
    const expectedDetuneRatios = [1.0, 1.014, 0.986];

    for (let i = 0; i < 3; i++) {
      const snap = requireDefined(swaps[i], `swap[${i}]`);
      const buf = requireDefined(snap.bufs[0], `swap[${i}] sweep buf`);
      const osc = requireDefined(snap.oscs[0], `swap[${i}] chime osc`);
      const sweepGain = requireDefined(snap.gains[0], `swap[${i}] sweepGain`);
      const chimeGain = requireDefined(snap.gains[1], `swap[${i}] chimeGain`);

      expect(buf.startTime, `swap[${i}] startTime`).toBeCloseTo(expectedStarts[i]!, 6);
      expect(osc.startTime, `swap[${i}] chime startTime`).toBeCloseTo(expectedStarts[i]! + 0.028, 6);

      const expectedFreq = PENTATONIC_D_HZ.G4 * expectedDetuneRatios[i]!;
      expect(osc.frequency.evaluateAt(expectedStarts[i]! + 0.028), `swap[${i}] detuned G4`).toBeCloseTo(
        expectedFreq,
        4,
      );

      const sweepPeak = Math.max(...sweepGain.gain.events.map((e) => e.value ?? 0));
      const chimePeak = Math.max(...chimeGain.gain.events.map((e) => e.value ?? 0));
      expect(sweepPeak, `swap[${i}] sweepPeak`).toBeCloseTo(0.036 * expectedGainScales[i]!, 6);
      expect(chimePeak, `swap[${i}] chimePeak`).toBeCloseTo(0.042 * expectedGainScales[i]!, 6);
    }

    // Window reopens cleanly after capWindowSec (0.22s) past last staggered onset (5.09 + 0.22 = 5.31)
    mockCtx.advanceTime(0.32); // t = 5.32
    const reopened = captureVoice(mockCtx, () => audio.playCue('unit-swap'));
    expect(reopened.played).toBe(true);
    expect(reopened.snapshot.bufs[0]?.startTime).toBeCloseTo(5.32, 6);
    expect(reopened.snapshot.oscs[0]?.frequency.evaluateAt(5.348)).toBeCloseTo(PENTATONIC_D_HZ.G4, 4);
    expect(reopened.snapshot.maxPeakGain).toBeCloseTo(0.042, 6);
    audio.dispose();

    // 2. Cross-cue stagger (participatesInCrossCueStagger: true) and registersCombatAccent: false
    const crossCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 6.0 });
    const crossAudio = new NightcodexAudio({ createContext: () => crossCtx.asAudioContext() });
    expect(crossAudio.unlock()).toBe(true);

    const elem = captureVoice(crossCtx, () =>
      crossAudio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'neutral' }),
    );
    const swapAfterElem = captureVoice(crossCtx, () => crossAudio.playCue('unit-swap'));
    expect(elem.played).toBe(true);
    expect(swapAfterElem.played).toBe(true);

    const tElem = Math.min(...elem.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY));
    const tSwap = Math.min(
      ...swapAfterElem.snapshot.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY),
    );
    expect(tSwap - tElem, 'unit-swap cross-cue stagger off elemental onset').toBeGreaterThanOrEqual(
      0.02 - 1e-6,
    );
    crossAudio.dispose();

    // Verify registersCombatAccent: false (preceding unit-swap must not attenuate a hero accent 50ms later)
    const soloDefeatCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 8.0 });
    const soloDefeatAudio = new NightcodexAudio({
      createContext: () => soloDefeatCtx.asAudioContext(),
    });
    expect(soloDefeatAudio.unlock()).toBe(true);
    const soloDefeat = captureVoice(soloDefeatCtx, () => soloDefeatAudio.playCue('unit-defeat'));
    expect(soloDefeat.played).toBe(true);
    soloDefeatAudio.dispose();

    const accentCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 8.0 });
    const accentAudio = new NightcodexAudio({ createContext: () => accentCtx.asAudioContext() });
    expect(accentAudio.unlock()).toBe(true);
    expect(accentAudio.playCue('unit-swap')).toBe(true);
    accentCtx.advanceTime(0.05); // Outside 20ms cross-cue stagger, inside 180ms combat accent window
    const defeatAfterSwap = captureVoice(accentCtx, () => accentAudio.playCue('unit-defeat'));
    expect(defeatAfterSwap.played).toBe(true);
    expect(defeatAfterSwap.snapshot.maxPeakGain).toBeCloseTo(soloDefeat.snapshot.maxPeakGain, 6);
    accentAudio.dispose();
  });
});

describe('11. R7 Shield-Absorb & Shield-Pierce sonic micro-layers', () => {
  it('layers a dampened body + jade deflection ping for shieldAbsorbed hits while preserving headroom < 0.34 and intrinsic init', () => {
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const normal = captureVoice(ctx, () =>
      audio.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' }),
    );
    ctx.advanceTime(0.5);
    const absorbed = captureVoice(ctx, () =>
      audio.playElementalCombatSfx({
        element: 'fire',
        tier: 'light',
        relation: 'neutral',
        shieldAbsorbed: true,
      }),
    );

    expect(normal.played).toBe(true);
    expect(absorbed.played).toBe(true);
    // Shield absorb adds 2 extra oscillators (deflection triangle + high jade sparkle)
    expect(absorbed.snapshot.oscs.length).toBe(normal.snapshot.oscs.length + 2);
    // Verify crystalline jade deflection frequency sweep (1046.5Hz -> 880Hz) & sparkle (1760Hz)
    const deflectOsc = absorbed.snapshot.oscs.find(
      (o) =>
        o.type === 'triangle' &&
        Math.abs(o.frequency.evaluateAt(2.5) - 1046.5) < 2 &&
        Math.abs(o.frequency.evaluateAt(2.56) - 880) < 2,
    );
    expect(deflectOsc, 'jade-armor triangle deflection sweep 1046.5->880Hz').toBeDefined();
    expect(deflectOsc!.frequency.evaluateAt(0)).toBeCloseTo(1046.5, 1);

    const sparkleOsc = absorbed.snapshot.oscs.find(
      (o) => o.type === 'sine' && Math.abs(o.frequency.evaluateAt(2.5) - 1760) < 2,
    );
    expect(sparkleOsc, 'high jade sparkle 1760Hz').toBeDefined();
    expect(sparkleOsc!.frequency.evaluateAt(0)).toBeCloseTo(1760, 1);

    // Every created gain node starts at MIN_EXP_GAIN (zero click risk)
    for (const g of absorbed.snapshot.gains) {
      expect(g.gain.evaluateAt(0)).toBeLessThanOrEqual(0.001);
    }

    // All 5 elements × 3 tiers × crit with shieldAbsorbed stay strictly below 0.34 headroom
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const tiers: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
    for (const element of elements) {
      for (const tier of tiers) {
        ctx.advanceTime(0.5);
        const res = captureVoice(ctx, () =>
          audio.playElementalCombatSfx({
            element,
            tier,
            relation: 'advantage',
            isCrit: true,
            shieldAbsorbed: true,
          }),
        );
        expect(res.played).toBe(true);
        const peak = measureSummedPeakIntoBus(ctx, res.snapshot);
        expect(peak, `${element}/${tier} shieldAbsorbed peak`).toBeLessThan(0.34);
      }
    }

    audio.dispose();
  });

  it('layers a high-speed pierce glint for piercesShield (taking precedence over shieldAbsorbed) with headroom < 0.34', () => {
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const normal = captureVoice(ctx, () =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
    );
    ctx.advanceTime(0.5);
    const pierced = captureVoice(ctx, () =>
      audio.playElementalCombatSfx({
        element: 'metal',
        tier: 'heavy',
        relation: 'neutral',
        piercesShield: true,
        shieldAbsorbed: true, // piercesShield must take precedence (no double overlay)
      }),
    );

    expect(normal.played).toBe(true);
    expect(pierced.played).toBe(true);
    // Pierce adds exactly 1 precision sine glint (not absorb's 2 oscillators)
    expect(pierced.snapshot.oscs.length).toBe(normal.snapshot.oscs.length + 1);
    const pierceOsc = pierced.snapshot.oscs.find(
      (o) =>
        o.type === 'sine' &&
        Math.abs(o.frequency.evaluateAt(3.5) - 1318.5) < 2 &&
        Math.abs(o.frequency.evaluateAt(3.518) - 1760) < 5 &&
        Math.abs(o.frequency.evaluateAt(3.575) - 987.8) < 5,
    );
    expect(pierceOsc, 'metallic pierce glint 1318.5->1760->987.8Hz').toBeDefined();
    expect(pierceOsc!.frequency.evaluateAt(0)).toBeCloseTo(1318.5, 1);

    // Peak budget across all 5 elements at maximum stress (ultimate + advantage + crit + piercesShield)
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    for (const element of elements) {
      ctx.advanceTime(0.5);
      const res = captureVoice(ctx, () =>
        audio.playElementalCombatSfx({
          element,
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          piercesShield: true,
        }),
      );
      expect(res.played).toBe(true);
      const peak = measureSummedPeakIntoBus(ctx, res.snapshot);
      expect(peak, `${element}/ultimate+crit+pierce peak`).toBeLessThan(0.34);
    }

    audio.dispose();
  });

  it('[Audit R4 P1-2] registers unlock-chime as a combat accent so Boss slay and Boss pact scale headroom while uncontended unlock-chime stays 1.0x', () => {
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Uncontended unlock-chime (outside combat) plays at full 1.0x headroom
    const soloUnlock = captureVoice(ctx, () => audio.playCue('unlock-chime'));
    expect(soloUnlock.played).toBe(true);
    const soloPeak = measureSummedPeakIntoBus(ctx, soloUnlock.snapshot);
    expect(soloPeak).toBeGreaterThan(0.28);

    // 2. Boss Slay: elemental crit hit (t=0) + unit-defeat (0.035s) + unlock-chime (0.035s)
    // unlock-chime MUST be attenuated via CombatBurstLimiter (registersCombatAccent: true)
    ctx.advanceTime(1.0);
    audio.playElementalCombatSfx({
      element: 'fire',
      tier: 'ultimate',
      relation: 'advantage',
      isCrit: true,
    });
    audio.playCue('unit-defeat', { delaySec: 0.035 });
    const slayUnlock = captureVoice(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.035 }));
    expect(slayUnlock.played).toBe(true);
    const slayUnlockPeak = measureSummedPeakIntoBus(ctx, slayUnlock.snapshot);
    expect(
      slayUnlockPeak,
      'Boss slay unlock-chime must attenuate when overlapping elemental hit + unit-defeat',
    ).toBeLessThan(soloPeak * 0.65);

    // 3. Boss Pact: bind-success (0.44s) + unlock-chime (0.44s)
    // unlock-chime MUST attenuate against bind-success AND register itself so trailing heal sees it
    ctx.advanceTime(1.5);
    audio.playCue('bind-success', { delaySec: 0.44 });
    const pactUnlock = captureVoice(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.44 }));
    expect(pactUnlock.played).toBe(true);
    const pactUnlockPeak = measureSummedPeakIntoBus(ctx, pactUnlock.snapshot);
    expect(
      pactUnlockPeak,
      'Boss pact unlock-chime must attenuate against concurrent bind-success',
    ).toBeLessThan(soloPeak * 0.72);

    // Verify unlock-chime also registered in CombatBurstLimiter (attenuating an immediate follow-up cue)
    ctx.advanceTime(1.5);
    const soloHeal = captureVoice(ctx, () => audio.playCue('heal'));
    const soloHealPeak = measureSummedPeakIntoBus(ctx, soloHeal.snapshot);
    ctx.advanceTime(1.0);
    audio.playCue('unlock-chime');
    const postUnlockHeal = captureVoice(ctx, () => audio.playCue('heal', { delaySec: 0.04 }));
    const postUnlockHealPeak = measureSummedPeakIntoBus(ctx, postUnlockHeal.snapshot);
    expect(
      postUnlockHealPeak,
      'unlock-chime must register in CombatBurstLimiter so sibling accents attenuate',
    ).toBeLessThan(soloHealPeak * 0.8);

    audio.dispose();
  });
});

describe('12. R102-Play-3 Static BiquadFilterNode cache delegation (getStaticFilter)', () => {
  interface StaticFilterCall {
    readonly type: BiquadFilterType;
    readonly frequencyHz: number;
    readonly q: number;
    readonly t: number;
    readonly node: MockBiquadFilterNode;
  }

  function createMockStaticFilterProvider(
    mockCtx: MockAudioContext,
    dest: MockGainNode,
  ): {
    readonly calls: StaticFilterCall[];
    readonly busFilters: Map<string, MockBiquadFilterNode>;
    readonly getStaticFilter: (
      type: BiquadFilterType,
      frequencyHz: number,
      q: number,
      t: number,
    ) => BiquadFilterNode;
  } {
    const calls: StaticFilterCall[] = [];
    const busFilters = new Map<string, MockBiquadFilterNode>();
    const getStaticFilter = (
      type: BiquadFilterType,
      frequencyHz: number,
      q: number,
      t: number,
    ): BiquadFilterNode => {
      const key = `${type}|${frequencyHz}|${q}`;
      let bus = busFilters.get(key);
      if (bus === undefined) {
        // Pre-wired persistent bus filter owned by provider (not counted as per-voice ctx.createBiquadFilter)
        bus = new MockBiquadFilterNode(() => mockCtx.currentTime);
        bus.type = type;
        bus.frequency.value = frequencyHz;
        bus.Q.value = q;
        bus.connect(dest);
        busFilters.set(key, bus);
      }
      calls.push({ type, frequencyHz, q, t, node: bus });
      return bus as unknown as BiquadFilterNode;
    };
    return { calls, busFilters, getStaticFilter };
  }

  function assertStaticDelegationInvariants(
    dest: MockGainNode,
    sources: readonly AudioScheduledSourceNode[],
    nodes: readonly AudioNode[],
    transientFilters: readonly MockBiquadFilterNode[],
    busFilters: ReadonlyMap<string, MockBiquadFilterNode>,
    label: string,
  ): void {
    const busSet = new Set<unknown>(busFilters.values());

    // 1. Returned shared bus filters must NEVER be pushed to voice nodes[] or double-connected to dest
    for (const bus of busFilters.values()) {
      expect(nodes.includes(bus as unknown as AudioNode), `${label}: bus filter not in nodes[]`).toBe(
        false,
      );
      expect(bus.connectionHistory, `${label}: bus filter connected to dest exactly once`).toEqual([
        dest,
      ]);
      expect(bus.frequency.events, `${label}: zero frequency automation on bus filter`).toHaveLength(
        0,
      );
      expect(bus.Q.events, `${label}: zero Q automation on bus filter`).toHaveLength(0);
    }

    // 2. Every transient filter created by ctx.createBiquadFilter() MUST be tracked in nodes[]
    for (const tf of transientFilters) {
      expect(nodes.includes(tf as unknown as AudioNode), `${label}: transient filter in nodes[]`).toBe(
        true,
      );
    }

    // 3. Post-envelope invariant: NO AudioScheduledSourceNode may connect directly to a shared static bus filter
    //    AND every source must still have a directed path to dest
    for (const rawSrc of sources) {
      const src = rawSrc as unknown as MockAudioNode;
      for (const target of src.connectionHistory) {
        expect(
          busSet.has(target),
          `${label}: source (${src.nodeKind}) must not connect directly to cached static filter`,
        ).toBe(false);
      }

      const visited = new Set<MockAudioNode>();
      const queue: MockAudioNode[] = [src];
      let reachesDest = false;
      while (queue.length > 0) {
        const current = queue.shift();
        if (current === undefined || visited.has(current)) {
          continue;
        }
        visited.add(current);
        for (const next of current.connectionHistory) {
          if (next === dest) {
            reachesDest = true;
            break;
          }
          if (next instanceof MockAudioNode && !visited.has(next)) {
            queue.push(next);
          }
        }
        if (reachesDest) {
          break;
        }
      }
      expect(reachesDest, `${label}: source reaches dest`).toBe(true);
    }

    // 4. Voice teardown disconnects 100% of transient voice nodes while leaving shared bus filters connected
    for (const s of sources) {
      s.disconnect();
    }
    for (const n of nodes) {
      n.disconnect();
    }
    for (const bus of busFilters.values()) {
      expect(bus.disconnectCount, `${label}: bus filter never disconnected on voice teardown`).toBe(0);
      expect(bus.activeConnections.has(dest), `${label}: bus filter stays connected to dest`).toBe(
        true,
      );
    }
  }

  it('delegates every eligible static filter across all 5 elements + bloom + crit + shieldAbsorbed + shieldPierce without double-connect or nodes[] tracking', () => {
    const cases: readonly {
      readonly label: string;
      readonly params: ElementalCombatSfxParams;
      readonly expectedStatic: readonly {
        readonly type: BiquadFilterType;
        readonly hz: number;
        readonly q: number;
        readonly timeOffset: number;
      }[];
      readonly expectedTransientTypes: readonly BiquadFilterType[];
    }[] = [
      {
        label: 'metal light neutral',
        params: { element: 'metal', tier: 'light', relation: 'neutral' },
        expectedStatic: [{ type: 'lowpass', hz: 5400, q: 0.85, timeOffset: 0 }],
        expectedTransientTypes: ['highpass', 'bandpass'],
      },
      {
        label: 'wood light neutral',
        params: { element: 'wood', tier: 'light', relation: 'neutral' },
        expectedStatic: [{ type: 'lowpass', hz: 1600, q: 0.9, timeOffset: 0 }],
        expectedTransientTypes: ['bandpass'],
      },
      {
        label: 'water light neutral',
        params: { element: 'water', tier: 'light', relation: 'neutral' },
        expectedStatic: [],
        expectedTransientTypes: ['bandpass', 'highpass', 'lowpass'],
      },
      {
        label: 'fire light neutral',
        params: { element: 'fire', tier: 'light', relation: 'neutral' },
        expectedStatic: [
          { type: 'lowpass', hz: 520, q: 0.9, timeOffset: 0 },
          { type: 'bandpass', hz: 2600, q: 3.0, timeOffset: 0.016 },
          { type: 'bandpass', hz: 2600 * 1.06, q: 3.0, timeOffset: 0.038 },
        ],
        expectedTransientTypes: ['lowpass'],
      },
      {
        label: 'fire heavy neutral (3rd crackle)',
        params: { element: 'fire', tier: 'heavy', relation: 'neutral' },
        expectedStatic: [
          { type: 'lowpass', hz: 520, q: 0.9, timeOffset: 0 },
          { type: 'bandpass', hz: 2600, q: 3.0, timeOffset: 0.016 },
          { type: 'bandpass', hz: 2600 * 1.06, q: 3.0, timeOffset: 0.038 },
          { type: 'bandpass', hz: 2600 * 1.12, q: 3.0, timeOffset: 0.06 },
        ],
        expectedTransientTypes: ['lowpass'],
      },
      {
        label: 'earth light neutral',
        params: { element: 'earth', tier: 'light', relation: 'neutral' },
        expectedStatic: [
          { type: 'lowpass', hz: 360, q: 1.0, timeOffset: 0 },
          { type: 'lowpass', hz: 520, q: 1.2, timeOffset: 0 },
        ],
        expectedTransientTypes: [],
      },
      {
        label: 'earth ultimate neutral (rockLp + bloomLp)',
        params: { element: 'earth', tier: 'ultimate', relation: 'neutral' },
        expectedStatic: [
          { type: 'lowpass', hz: 360, q: 1.0, timeOffset: 0 },
          { type: 'lowpass', hz: 520, q: 1.2, timeOffset: 0 },
          { type: 'lowpass', hz: 380, q: 1.3, timeOffset: 0.065 },
          { type: 'lowpass', hz: 2200, q: 0.8, timeOffset: 0.014 },
        ],
        expectedTransientTypes: [],
      },
      {
        label: 'water light advantage + crit + shieldAbsorbed (bloomLp + critLp + deflectBp + sparkleLp)',
        params: {
          element: 'water',
          tier: 'light',
          relation: 'advantage',
          isCrit: true,
          shieldAbsorbed: true,
        },
        expectedStatic: [
          { type: 'lowpass', hz: 2200, q: 0.8, timeOffset: 0.014 },
          { type: 'lowpass', hz: 2600, q: 0.85, timeOffset: 0 },
          { type: 'bandpass', hz: 1150, q: 2.4, timeOffset: 0 },
          { type: 'lowpass', hz: 3200, q: 0.8, timeOffset: 0 },
        ],
        expectedTransientTypes: ['bandpass', 'highpass', 'lowpass'],
      },
      {
        label: 'water light neutral + piercesShield (pierceLp)',
        params: {
          element: 'water',
          tier: 'light',
          relation: 'neutral',
          piercesShield: true,
        },
        expectedStatic: [{ type: 'lowpass', hz: 3600, q: 0.9, timeOffset: 0 }],
        expectedTransientTypes: ['bandpass', 'highpass', 'lowpass'],
      },
    ];

    for (const c of cases) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const dest = mockCtx.createGain();
      dest.connect(mockCtx.destination);
      const white = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
      const pink = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
      const provider = createMockStaticFilterProvider(mockCtx, dest);
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];
      const t0 = 2.0;

      buildElementalCombatVoice({
        ctx: mockCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: t0,
        whiteNoiseBuffer: white,
        pinkNoiseBuffer: pink,
        rng: () => 0.25,
        sources,
        nodes,
        params: c.params,
        getStaticFilter: provider.getStaticFilter,
      });

      expect(provider.calls, `${c.label}: static filter call count`).toHaveLength(
        c.expectedStatic.length,
      );
      for (let i = 0; i < c.expectedStatic.length; i++) {
        const expected = requireDefined(c.expectedStatic[i], `${c.label} expected[${i}]`);
        const actual = requireDefined(provider.calls[i], `${c.label} actual[${i}]`);
        expect(actual.type, `${c.label}[${i}] type`).toBe(expected.type);
        expect(actual.frequencyHz, `${c.label}[${i}] hz`).toBeCloseTo(expected.hz, 6);
        expect(actual.q, `${c.label}[${i}] q`).toBeCloseTo(expected.q, 6);
        expect(actual.t, `${c.label}[${i}] t`).toBeCloseTo(t0 + expected.timeOffset, 6);
      }

      expect(
        mockCtx.biquadFilters.map((f) => f.type),
        `${c.label}: transient ctx.createBiquadFilter types`,
      ).toEqual(c.expectedTransientTypes);

      assertStaticDelegationInvariants(
        dest,
        sources,
        nodes,
        mockCtx.biquadFilters,
        provider.busFilters,
        c.label,
      );
    }
  });

  it('never delegates ramped filters (disadvantage postOnsetLpDampMul < 1.0, resistedLp, scrapeBp, whipBp, waveBp, flameLp, sweepBp, fanfareLp) or series filters (scrapeHp, foamHp, foamLp)', () => {
    const expectedDisadvantageStaticCounts: Readonly<Record<ElementId, number>> = {
      // metal: masterLp damped (transient), scrapeHp/scrapeBp (transient), bloomLp + critLp (static)
      metal: 2,
      // wood: woodLp damped (transient), whipBp (transient), bloomLp + critLp (static)
      wood: 2,
      // water: waveBp/foamHp/foamLp (transient), bloomLp + critLp (static)
      water: 2,
      // fire: flameLp + damped hearthLp (transient), 3x crackleBp + bloomLp + critLp (static)
      fire: 5,
      // earth: damped stoneLp + damped crunchLp (transient), rockLp + bloomLp + critLp (static)
      earth: 3,
    };

    const expectedDisadvantageTransientCounts: Readonly<Record<ElementId, number>> = {
      // metal: masterLp + scrapeHp + scrapeBp + resistedLp + sweepBp
      metal: 5,
      // wood: woodLp + whipBp + resistedLp + sweepBp
      wood: 4,
      // water: waveBp + foamHp + foamLp + resistedLp + sweepBp
      water: 5,
      // fire: flameLp + hearthLp + resistedLp + sweepBp
      fire: 4,
      // earth: stoneLp + crunchLp + resistedLp + sweepBp
      earth: 4,
    };

    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const dest = mockCtx.createGain();
      dest.connect(mockCtx.destination);
      const white = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
      const pink = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
      const provider = createMockStaticFilterProvider(mockCtx, dest);
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];

      buildElementalCombatVoice({
        ctx: mockCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: 3.0,
        whiteNoiseBuffer: white,
        pinkNoiseBuffer: pink,
        rng: () => 0.3,
        sources,
        nodes,
        params: {
          element,
          tier: 'ultimate',
          relation: 'disadvantage',
          isCrit: true,
          isAoe: true,
        },
        getStaticFilter: provider.getStaticFilter,
      });

      expect(provider.calls, `${element} disadvantage static calls`).toHaveLength(
        expectedDisadvantageStaticCounts[element],
      );
      expect(mockCtx.biquadFilters, `${element} disadvantage transient filters`).toHaveLength(
        expectedDisadvantageTransientCounts[element],
      );

      // Every damped body LP, resistedLp, and AoE sweepBp MUST stay transient with exp ramps
      const rampedTransients = mockCtx.biquadFilters.filter((f) =>
        f.frequency.events.some((ev) => ev.kind === 'exponentialRampToValueAtTime'),
      );
      expect(
        rampedTransients.length,
        `${element}: ramped filters remain transient`,
      ).toBeGreaterThanOrEqual(3);

      // Bloom and crit static filters delegated on disadvantage MUST carry the 0.72x cutoffMul
      expect(
        provider.calls.some(
          (call) => call.type === 'lowpass' && Math.abs(call.frequencyHz - 2200 * 0.72) < 1e-4,
        ),
        `${element}: bloomLp delegated at 0.72x cutoff`,
      ).toBe(true);
      expect(
        provider.calls.some(
          (call) => call.type === 'lowpass' && Math.abs(call.frequencyHz - 2600 * 0.72) < 1e-4,
        ),
        `${element}: critLp delegated at 0.72x cutoff`,
      ).toBe(true);

      assertStaticDelegationInvariants(
        dest,
        sources,
        nodes,
        mockCtx.biquadFilters,
        provider.busFilters,
        `${element} disadvantage`,
      );
    }

    // buildLevelUpVoice has ramped fanfareLp + detuned pre-fanfare strikeBp -> 0 static delegations
    const lvlCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const lvlDest = lvlCtx.createGain();
    lvlDest.connect(lvlCtx.destination);
    const lvlWhite = lvlCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
    const lvlProvider = createMockStaticFilterProvider(lvlCtx, lvlDest);
    const lvlSources: AudioScheduledSourceNode[] = [];
    const lvlNodes: AudioNode[] = [];

    buildLevelUpVoice({
      ctx: lvlCtx.asAudioContext(),
      dest: lvlDest as unknown as GainNode,
      startTimeSec: 2.0,
      whiteNoiseBuffer: lvlWhite,
      pinkNoiseBuffer: null,
      rng: () => 0.4,
      sources: lvlSources,
      nodes: lvlNodes,
      getStaticFilter: lvlProvider.getStaticFilter,
    });
    expect(lvlProvider.calls).toHaveLength(0);
    expect(lvlCtx.biquadFilters.length).toBeGreaterThanOrEqual(4);
  });

  it('preserves 100% identical fallback behavior without getStaticFilter and clamps Nyquist on low sampleRate in both modes', () => {
    const configs: readonly ElementalCombatSfxParams[] = [
      { element: 'metal', tier: 'light', relation: 'neutral' },
      { element: 'wood', tier: 'heavy', relation: 'advantage', shieldAbsorbed: true },
      { element: 'water', tier: 'ultimate', relation: 'neutral', isCrit: true, piercesShield: true },
      { element: 'fire', tier: 'ultimate', relation: 'advantage', isCrit: true },
      { element: 'earth', tier: 'ultimate', relation: 'neutral', isCrit: true, shieldAbsorbed: true },
      { element: 'earth', tier: 'heavy', relation: 'disadvantage', isAoe: true },
    ];

    for (const params of configs) {
      const runMode = (useStaticProvider: boolean) => {
        const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
        const dest = mockCtx.createGain();
        dest.connect(mockCtx.destination);
        const white = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
        const pink = mockCtx.createBuffer(1, 66150, 44100) as unknown as AudioBuffer;
        const provider = useStaticProvider
          ? createMockStaticFilterProvider(mockCtx, dest)
          : undefined;
        const sources: AudioScheduledSourceNode[] = [];
        const nodes: AudioNode[] = [];
        buildElementalCombatVoice({
          ctx: mockCtx.asAudioContext(),
          dest: dest as unknown as GainNode,
          startTimeSec: 2.0,
          whiteNoiseBuffer: white,
          pinkNoiseBuffer: pink,
          rng: () => 0.5,
          sources,
          nodes,
          params,
          ...(provider !== undefined ? { getStaticFilter: provider.getStaticFilter } : {}),
        });
        return { mockCtx, dest, sources, nodes, provider };
      };

      const withoutCb = runMode(false);
      const withCb = runMode(true);

      // Total filter count (transient + delegated) matches 1-to-1
      const delegatedCount = withCb.provider?.calls.length ?? 0;
      expect(
        withoutCb.mockCtx.biquadFilters.length,
        `${JSON.stringify(params)}: fallback filter count === transient + delegated`,
      ).toBe(withCb.mockCtx.biquadFilters.length + delegatedCount);

      // Same oscillator & noise source count and envelope gain count
      expect(withoutCb.sources.length).toBe(withCb.sources.length);
      expect(withoutCb.mockCtx.gains.length).toBe(withCb.mockCtx.gains.length);

      // Without callback: every created filter is tracked in nodes[] and disconnects cleanly on teardown
      for (const f of withoutCb.mockCtx.biquadFilters) {
        expect(withoutCb.nodes.includes(f as unknown as AudioNode)).toBe(true);
      }
      for (const s of withoutCb.sources) {
        s.disconnect();
      }
      for (const n of withoutCb.nodes) {
        n.disconnect();
      }
      for (const f of withoutCb.mockCtx.biquadFilters) {
        expect(f.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(f.activeConnections.size).toBe(0);
      }
    }

    // Ultra-low sampleRate (3000Hz -> Nyquist cap 1350Hz): getStaticFilter receives sanitized Hz <= 1350Hz
    const lowSrCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 1.0,
      sampleRate: 3000,
    });
    const lowSrDest = lowSrCtx.createGain();
    lowSrDest.connect(lowSrCtx.destination);
    const lowWhite = lowSrCtx.createBuffer(1, 3000, 3000) as unknown as AudioBuffer;
    const lowPink = lowSrCtx.createBuffer(1, 3000, 3000) as unknown as AudioBuffer;
    const lowProvider = createMockStaticFilterProvider(lowSrCtx, lowSrDest);
    const lowSources: AudioScheduledSourceNode[] = [];
    const lowNodes: AudioNode[] = [];

    buildElementalCombatVoice({
      ctx: lowSrCtx.asAudioContext(),
      dest: lowSrDest as unknown as GainNode,
      startTimeSec: 1.0,
      whiteNoiseBuffer: lowWhite,
      pinkNoiseBuffer: lowPink,
      rng: () => 0.5,
      sources: lowSources,
      nodes: lowNodes,
      params: {
        element: 'metal',
        tier: 'ultimate',
        relation: 'advantage',
        isCrit: true,
        shieldAbsorbed: true,
      },
      getStaticFilter: lowProvider.getStaticFilter,
    });
    expect(lowProvider.calls.length).toBeGreaterThanOrEqual(4);
    for (const call of lowProvider.calls) {
      expect(call.frequencyHz).toBeGreaterThan(0);
      expect(call.frequencyHz).toBeLessThanOrEqual(3000 * 0.45 + 1e-9);
      expect(call.q).toBeGreaterThan(0);
    }
  });
});
