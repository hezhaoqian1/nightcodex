import { describe, expect, it } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (zero `any`, tracks live nodes & peak gain)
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
  public failOscillatorAfter = -1;

  constructor(initialTimeSec = 2.0) {
    this.currentTime = initialTimeSec;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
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
    if (this.failOscillatorAfter === 0) {
      this.failOscillatorAfter = -1;
      throw new Error('Injected mid-voice oscillator failure');
    }
    if (this.failOscillatorAfter > 0) {
      this.failOscillatorAfter -= 1;
    }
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

interface CapturedCall {
  readonly played: boolean;
  readonly nodes: readonly MockAudioNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly earliestStart: number | null;
  readonly wrapperGainToSfx: MockGainNode | null;
  readonly peakIntoSfx: number;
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

function measurePeakIntoSfx(
  sources: readonly MockScheduledSource[],
  sfxGain: MockGainNode,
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
    for (const gains of collectSourceGainChainsToTarget(src, sfxGain)) {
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

function captureEventCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
  const { sfxGain } = ctx.getBusNodes();
  const baseNodes = ctx.allNodes.length;
  const baseGains = ctx.gains.length;
  const baseOscs = ctx.oscillators.length;
  const baseBufs = ctx.bufferSources.length;

  const played = invoke();

  const nodes = ctx.allNodes.slice(baseNodes);
  const gains = ctx.gains.slice(baseGains);
  const sources: MockScheduledSource[] = [
    ...ctx.oscillators.slice(baseOscs),
    ...ctx.bufferSources.slice(baseBufs),
  ];
  const earliestStart =
    sources.length > 0
      ? Math.min(...sources.map((s) => requireDefined(s.startTime, 'source startTime')))
      : null;
  const wrapperGainToSfx =
    gains.find((g) => g.connectionHistory.includes(sfxGain)) ?? null;
  const peakIntoSfx = measurePeakIntoSfx(sources, sfxGain);

  return {
    played,
    nodes,
    gains,
    sources,
    earliestStart,
    wrapperGainToSfx,
    peakIntoSfx,
  };
}

// =============================================================================
// AUD5-1 Regression Suite — Event Voice Anti-Stacking, Cross-Cue & Duck Dedupe
// =============================================================================

describe('AUD5-1 — Event Voice Anti-Stacking, Cross-Cue Combat Coordination & Deep-Duck Dedupe', () => {
  it('preserves single uncontended playShieldGainSfx invariance: exact startTimeSec === nowCtx, unity gain, and direct sfxGain routing (no extra wrapper GainNode)', () => {
    const ctx = new MockAudioContext(4.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain } = ctx.getBusNodes();

    const call = captureEventCall(ctx, () => audio.playShieldGainSfx({ element: 'metal' }));
    expect(call.played).toBe(true);
    expect(call.earliestStart).toBeCloseTo(4.0, 6);
    // Uncontended event voice connects its master lowpass directly into sfxGain with zero wrapper GainNode
    expect(call.wrapperGainToSfx).toBeNull();
    expect(
      ctx.biquadFilters.some((f) => f.connectionHistory.includes(sfxGain)),
    ).toBe(true);

    for (const src of call.sources) {
      src.triggerEnded();
    }
    expect(ctx.liveNodes.size).toBe(4);
    audio.dispose();
  });

  it('caps 5x same-tick playShieldGainSfx at 3 voices, micro-staggers overlapping onsets, attenuates overlapping gain < 1.0, and disconnects wrapper GainNodes cleanly on onended', () => {
    const ctx = new MockAudioContext(2.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const results: CapturedCall[] = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(captureEventCall(ctx, () => audio.playShieldGainSfx({ element: 'earth' })));
    }

    // Calls 1..3 allowed, calls 4..5 capped (return false, 0 nodes spawned)
    expect(results.map((r) => r.played)).toEqual([true, true, true, false, false]);
    expect(results[3]!.nodes).toHaveLength(0);
    expect(results[4]!.nodes).toHaveLength(0);

    // Strictly monotonic micro-stagger: voice 1 at 2.0, voices 2 & 3 separated by >= 22ms
    const t0 = requireDefined(results[0]!.earliestStart, 't0');
    const t1 = requireDefined(results[1]!.earliestStart, 't1');
    const t2 = requireDefined(results[2]!.earliestStart, 't2');
    expect(t0).toBeCloseTo(2.0, 6);
    expect(t1 - t0).toBeGreaterThanOrEqual(0.022 - 1e-6);
    expect(t1 - t0).toBeLessThanOrEqual(0.055);
    expect(t2 - t1).toBeGreaterThanOrEqual(0.022 - 1e-6);
    expect(t2 - t1).toBeLessThanOrEqual(0.055);

    // Voice 1 uncontended (no wrapper GainNode); voices 2 & 3 attenuated < 1.0 via tracked wrapper GainNode
    expect(results[0]!.wrapperGainToSfx).toBeNull();
    const g1 = requireDefined(results[1]!.wrapperGainToSfx, 'voice 2 wrapper GainNode');
    const g2 = requireDefined(results[2]!.wrapperGainToSfx, 'voice 3 wrapper GainNode');
    expect(g1.gain.evaluateAt(t1)).toBeGreaterThan(0);
    expect(g1.gain.evaluateAt(t1)).toBeLessThan(1.0);
    expect(g2.gain.evaluateAt(t2)).toBeGreaterThan(0);
    expect(g2.gain.evaluateAt(t2)).toBeLessThan(g1.gain.evaluateAt(t1));
    expect(results[1]!.peakIntoSfx).toBeLessThan(results[0]!.peakIntoSfx);
    expect(results[2]!.peakIntoSfx).toBeLessThan(results[1]!.peakIntoSfx);

    // Triggering onended on every spawned source cleans up 100% of nodes including wrapper GainNodes
    for (const r of results) {
      for (const src of r.sources) {
        src.triggerEnded();
      }
    }
    expect(g1.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(g2.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    audio.dispose();
  });

  it('caps repeatable buff-gain at 3 and boss/climax/explore unthrottled event voices at 2 with stagger, attenuation, and single ambience duck', () => {
    // 1. playBuffGainSfx caps at 3
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const calls = Array.from({ length: 5 }, () =>
        captureEventCall(ctx, () => audio.playBuffGainSfx({ statusId: 'ember', element: 'fire' })),
      );
      expect(calls.map((c) => c.played)).toEqual([true, true, true, false, false]);
      expect(calls[1]!.earliestStart!).toBeGreaterThan(calls[0]!.earliestStart! + 0.02);
      expect(calls[2]!.earliestStart!).toBeGreaterThan(calls[1]!.earliestStart! + 0.02);
      expect(calls[1]!.wrapperGainToSfx).not.toBeNull();
      expect(calls[1]!.wrapperGainToSfx!.gain.evaluateAt(calls[1]!.earliestStart!)).toBeLessThan(1.0);
      audio.dispose();
    }

    // 2. All 7 cap-2 event voice wrappers cap at 2, stagger 2nd voice, attenuate < 1.0, and deduplicate duck
    const cap2Cases: readonly {
      readonly label: string;
      readonly invoke: (audio: NightcodexAudio) => boolean;
      readonly ducks: boolean;
    }[] = [
      { label: 'playBossChargeSfx', invoke: (a) => a.playBossChargeSfx({ element: 'earth' }), ducks: true },
      { label: 'playBossElementShiftSfx', invoke: (a) => a.playBossElementShiftSfx({ toElement: 'water' }), ducks: true },
      { label: 'playBossInterruptPayoffSfx', invoke: (a) => a.playBossInterruptPayoffSfx({ element: 'wood' }), ducks: true },
      { label: 'playVictoryFanfare', invoke: (a) => a.playVictoryFanfare({ isFinalBoss: true }), ducks: true },
      { label: 'playDefeatStinger', invoke: (a) => a.playDefeatStinger(), ducks: true },
      { label: 'playEncounterStartSfx', invoke: (a) => a.playEncounterStartSfx({ tier: 'boss' }), ducks: true },
      { label: 'playVaultAlarmSfx', invoke: (a) => a.playVaultAlarmSfx({ kind: 'plunder' }), ducks: true },
    ];

    for (const tc of cap2Cases) {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const c1 = captureEventCall(ctx, () => tc.invoke(audio));
      const duckEventsAfterFirst = ambienceGain.gain.events.length;
      const c2 = captureEventCall(ctx, () => tc.invoke(audio));
      const duckEventsAfterSecond = ambienceGain.gain.events.length;
      const c3 = captureEventCall(ctx, () => tc.invoke(audio));
      const c4 = captureEventCall(ctx, () => tc.invoke(audio));

      expect([c1.played, c2.played, c3.played, c4.played], tc.label).toEqual([
        true,
        true,
        false,
        false,
      ]);
      expect(c3.nodes, tc.label).toHaveLength(0);
      expect(c4.nodes, tc.label).toHaveLength(0);

      expect(c1.earliestStart!, tc.label).toBeCloseTo(5.0, 6);
      expect(c2.earliestStart! - c1.earliestStart!, tc.label).toBeGreaterThanOrEqual(0.022 - 1e-6);
      expect(c1.wrapperGainToSfx, tc.label).toBeNull();
      const g2 = requireDefined(c2.wrapperGainToSfx, `${tc.label} voice 2 wrapper GainNode`);
      expect(g2.gain.evaluateAt(c2.earliestStart!), tc.label).toBeLessThan(1.0);
      if (tc.ducks) {
        expect(duckEventsAfterFirst, tc.label).toBeGreaterThan(0);
        // Second overlapping same-key event voice MUST NOT stack a duplicate ambience duck
        expect(duckEventsAfterSecond, tc.label).toBe(duckEventsAfterFirst);
      }

      audio.dispose();
    }
  });

  it('coordinates concurrent playElementalCombatSfx + playCue(shield-break) + playBossInterruptPayoffSfx at t=0: staggers onsets, attenuates overlapping event voice, and deduplicates deep ambience duck in BOTH orders', () => {
    // Order A: elemental -> shield-break -> boss-interrupt-payoff
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const elemCall = captureEventCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const sbCall = captureEventCall(ctx, () =>
        audio.playCue('shield-break', { element: 'fire' }),
      );
      const duckEventsAfterShieldBreak = ambienceGain.gain.events.length;

      const payoffCall = captureEventCall(ctx, () =>
        audio.playBossInterruptPayoffSfx({ element: 'fire' }),
      );
      const duckEventsAfterPayoff = ambienceGain.gain.events.length;

      expect(elemCall.played).toBe(true);
      expect(sbCall.played).toBe(true);
      expect(payoffCall.played).toBe(true);

      // All 3 onsets are pairwise separated by >= 20ms (zero phase-locked stacking at t=2.0)
      const tElem = requireDefined(elemCall.earliestStart, 'tElem');
      const tSb = requireDefined(sbCall.earliestStart, 'tSb');
      const tPayoff = requireDefined(payoffCall.earliestStart, 'tPayoff');
      expect(tElem).toBeCloseTo(2.0, 6);
      expect(tSb - tElem).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tPayoff - tSb).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Overlapping boss-interrupt-payoff is attenuated < 1.0 via tracked wrapper GainNode
      const payoffWrapper = requireDefined(
        payoffCall.wrapperGainToSfx,
        'payoff wrapper GainNode',
      );
      expect(payoffWrapper.gain.evaluateAt(tPayoff)).toBeGreaterThan(0);
      expect(payoffWrapper.gain.evaluateAt(tPayoff)).toBeLessThan(0.75);

      // Strictly deeper climax duck (0.35 after shield-break 0.50) deepens ambience floor smoothly,
      // while any subsequent equal/shallower duck in the window is still suppressed!
      expect(duckEventsAfterShieldBreak).toBeGreaterThan(0);
      expect(duckEventsAfterPayoff).toBeGreaterThan(duckEventsAfterShieldBreak);
      expect(ambienceGain.gain.evaluateAt(tPayoff + 0.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.35,
        6,
      );
      expect(audio.playCue('unlock-chime')).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(duckEventsAfterPayoff);

      audio.dispose();
    }

    // Order B (reverse): boss-interrupt-payoff -> shield-break -> elemental
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      const baseAmb = AUDIO_GAIN_DEFAULTS.ambience;

      const payoffCall = captureEventCall(ctx, () =>
        audio.playBossInterruptPayoffSfx({ element: 'metal' }),
      );
      const duckEventsAfterPayoff = ambienceGain.gain.events.length;

      const sbCall = captureEventCall(ctx, () =>
        audio.playCue('shield-break', { element: 'metal' }),
      );
      const elemCall = captureEventCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'metal',
          tier: 'heavy',
          relation: 'advantage',
          isCrit: true,
        }),
      );
      const duckEventsAfterAll = ambienceGain.gain.events.length;

      expect(payoffCall.played).toBe(true);
      expect(sbCall.played).toBe(true);
      expect(elemCall.played).toBe(true);

      // Uncontended first voice stays exact t=2.0 with unity gain, while subsequent cues stagger cleanly
      const tPayoff = requireDefined(payoffCall.earliestStart, 'tPayoff');
      const tSb = requireDefined(sbCall.earliestStart, 'tSb');
      const tElem = requireDefined(elemCall.earliestStart, 'tElem');
      expect(tPayoff).toBeCloseTo(2.0, 6);
      expect(payoffCall.wrapperGainToSfx).toBeNull();
      expect(tSb - tPayoff).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tElem - tSb).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Deep event duck recorded in recentDeepDuckTimesSec suppresses subsequent shield-break & elemental ducks!
      expect(duckEventsAfterPayoff).toBeGreaterThan(0);
      expect(duckEventsAfterAll).toBe(duckEventsAfterPayoff);
      expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(baseAmb * 0.35, 6);

      audio.dispose();
    }

    // Order C: boss-gong + boss-charge / unlock-chime + victory-fanfare same-tick coordination
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      const duckAfterGong = ambienceGain.gain.events.length;
      const charge = captureEventCall(ctx, () => audio.playBossChargeSfx({ element: 'fire' }));

      expect(gong.played).toBe(true);
      expect(charge.played).toBe(true);
      expect(charge.earliestStart! - gong.earliestStart!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(charge.wrapperGainToSfx).not.toBeNull();
      expect(charge.wrapperGainToSfx!.gain.evaluateAt(charge.earliestStart!)).toBeLessThan(1.0);
      expect(ambienceGain.gain.events.length).toBe(duckAfterGong);

      ctx.advanceTime(1.5);
      const chime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      const duckAfterChime = ambienceGain.gain.events.length;
      const fanfare = captureEventCall(ctx, () =>
        audio.playVictoryFanfare({ isFinalBoss: true }),
      );
      expect(chime.played).toBe(true);
      expect(fanfare.played).toBe(true);
      expect(fanfare.earliestStart! - chime.earliestStart!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(fanfare.wrapperGainToSfx).not.toBeNull();
      expect(fanfare.wrapperGainToSfx!.gain.evaluateAt(fanfare.earliestStart!)).toBeLessThan(1.0);
      expect(ambienceGain.gain.events.length).toBeGreaterThan(duckAfterChime);
      expect(ambienceGain.gain.evaluateAt(fanfare.earliestStart! + 0.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.35,
        6,
      );
      const duckAfterFanfare = ambienceGain.gain.events.length;
      expect(audio.playBossInterruptPayoffSfx({ element: 'fire' })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(duckAfterFanfare);

      audio.dispose();
    }
  });

  it('prunes future event-voice anti-stack state on setReducedStimulus(true), resets cleanly on stopAllSfx(), and rolls back mid-voice faults without leaks or slot pollution', () => {
    // 1. setReducedStimulus(true) cancels unstarted future event voices & prunes anti-stack + duck state
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      // Exhaust shield-gain cap (3x) and boss-interrupt-payoff cap (2x) at future t = 2.4
      expect(audio.playShieldGainSfx({ element: 'water', delaySec: 0.4 })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'water', delaySec: 0.4 })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'water', delaySec: 0.4 })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'water', delaySec: 0.4 })).toBe(false);
      expect(audio.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.4 })).toBe(true);

      audio.setReducedStimulus(true);
      // Zero leaked nodes (including wrapper GainNodes) and phantom future duck cleared
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 5);

      // Advance to t = 2.4: pruned state lets a fresh single shield-gain play uncontended at exact 2.4
      ctx.advanceTime(0.4);
      const freshShield = captureEventCall(ctx, () =>
        audio.playShieldGainSfx({ element: 'water' }),
      );
      expect(freshShield.played).toBe(true);
      expect(freshShield.earliestStart).toBeCloseTo(2.4, 6);
      expect(freshShield.wrapperGainToSfx).toBeNull();

      audio.dispose();
    }

    // 2. stopAllSfx() clears active event voices, wrapper GainNodes, and anti-stack state cleanly
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      expect(audio.playShieldGainSfx({ element: 'wood' })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'wood' })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'wood' })).toBe(true);
      expect(audio.playShieldGainSfx({ element: 'wood' })).toBe(false);

      audio.stopAllSfx();
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Immediately after stopAllSfx(), single uncontended shield-gain starts at exact 3.0 with unity gain
      const postStop = captureEventCall(ctx, () => audio.playShieldGainSfx({ element: 'wood' }));
      expect(postStop.played).toBe(true);
      expect(postStop.earliestStart).toBeCloseTo(3.0, 6);
      expect(postStop.wrapperGainToSfx).toBeNull();

      audio.dispose();
    }

    // 3. Mid-voice fault on a contended event voice rolls back its wrapper GainNode without consuming a cap slot
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = captureEventCall(ctx, () => audio.playBossChargeSfx({ element: 'earth' }));
      expect(first.played).toBe(true);
      const liveAfterFirst = ctx.liveNodes.size;

      ctx.failOscillatorAfter = 1;
      const failed = captureEventCall(ctx, () => audio.playBossChargeSfx({ element: 'earth' }));
      expect(failed.played).toBe(false);
      // Wrapper GainNode + any partial nodes from the failed voice were disconnected
      expect(ctx.liveNodes.size).toBe(liveAfterFirst);

      // Cap-2 slot #2 was NOT consumed by the failed attempt, so immediate retry succeeds
      const retry = captureEventCall(ctx, () => audio.playBossChargeSfx({ element: 'earth' }));
      expect(retry.played).toBe(true);
      expect(retry.wrapperGainToSfx).not.toBeNull();
      // Now cap-2 is full, so 3rd attempt returns false
      expect(audio.playBossChargeSfx({ element: 'earth' })).toBe(false);

      audio.dispose();
    }
  });
});
