import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';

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
  readonly filters: readonly MockBiquadFilterNode[];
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

function captureCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
  const { sfxGain } = ctx.getBusNodes();
  const baseNodes = ctx.allNodes.length;
  const baseGains = ctx.gains.length;
  const baseFilters = ctx.biquadFilters.length;
  const baseOscs = ctx.oscillators.length;
  const baseBufs = ctx.bufferSources.length;

  const played = invoke();

  const nodes = ctx.allNodes.slice(baseNodes);
  const gains = ctx.gains.slice(baseGains);
  const filters = ctx.biquadFilters.slice(baseFilters);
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
    filters,
    sources,
    earliestStart,
    wrapperGainToSfx,
    peakIntoSfx,
  };
}

// =============================================================================
// R26-3 Regression Suite — corrode-tide-surge Anti-Stacking & Cross-Cue Stagger
// =============================================================================

describe('R26-3 — playCorrodeTideSurgeSfx Anti-Stacking, Wrapper Attenuation & Cross-Cue Stagger', () => {
  it('caps a 5-call burst spaced 95ms apart to <=2 voices per 0.28s window, rejects the 3rd call at +0.19s, attenuates overlapping voices < 1.0 via tracked wrapper GainNode, and disconnects cleanly on onended', () => {
    const ctx = new MockAudioContext(2.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain } = ctx.getBusNodes();

    const offsetsSec = [0, 0.095, 0.19, 0.285, 0.38] as const;
    const results: CapturedCall[] = [];

    for (let i = 0; i < offsetsSec.length; i += 1) {
      if (i > 0) {
        ctx.advanceTime(offsetsSec[i]! - offsetsSec[i - 1]!);
      }
      results.push(captureCall(ctx, () => audio.playCorrodeTideSurgeSfx()));
    }

    // Call 1 (0s) allowed at unity, Call 2 (0.095s) allowed attenuated,
    // Call 3 (0.19s) REJECTED by 0.28s cap-2 window,
    // Call 4 (0.285s) & Call 5 (0.38s) resume as earlier voices age out of 0.28s window.
    expect(results.map((r) => r.played)).toEqual([true, true, false, true, true]);
    expect(results[2]!.nodes).toHaveLength(0);
    expect(results[2]!.sources).toHaveLength(0);

    // Every sliding 0.28s window contains at most 2 accepted voices
    const acceptedOnsets = results
      .filter((r) => r.played)
      .map((r) => requireDefined(r.earliestStart, 'accepted onset'));
    for (const onset of acceptedOnsets) {
      const countInWindow = acceptedOnsets.filter(
        (t) => t <= onset + 1e-6 && onset - t + 1e-6 < 0.28,
      ).length;
      expect(countInWindow).toBeLessThanOrEqual(2);
    }

    // Voice 1 is uncontended (exact t=2.0, unity gain, direct lowpass -> sfxGain, no wrapper GainNode)
    const call1 = results[0]!;
    expect(call1.earliestStart).toBeCloseTo(2.0, 6);
    expect(call1.wrapperGainToSfx).toBeNull();
    expect(call1.filters.some((f) => f.connectionHistory.includes(sfxGain))).toBe(true);

    // Voice 2 (at +95ms) is attenuated < 1.0 (<= 0.62) via tracked wrapper GainNode
    const call2 = results[1]!;
    const t2 = requireDefined(call2.earliestStart, 'call2 onset');
    expect(t2).toBeCloseTo(2.095, 6);
    const wrapper2 = requireDefined(call2.wrapperGainToSfx, 'call2 wrapper GainNode');
    expect(wrapper2.gain.evaluateAt(t2)).toBeGreaterThan(0.25);
    expect(wrapper2.gain.evaluateAt(t2)).toBeLessThanOrEqual(0.62 + 1e-6);
    expect(call2.peakIntoSfx).toBeLessThan(call1.peakIntoSfx * 0.7);

    // Voice 4 (at +285ms, overlapping voice 2 at +95ms) is also attenuated to 0.62 via wrapper GainNode
    const call4 = results[3]!;
    const t4 = requireDefined(call4.earliestStart, 'call4 onset');
    expect(t4).toBeCloseTo(2.285, 6);
    const wrapper4 = requireDefined(call4.wrapperGainToSfx, 'call4 wrapper GainNode');
    expect(wrapper4.gain.evaluateAt(t4)).toBeCloseTo(0.62, 5);
    expect(call4.peakIntoSfx).toBeLessThan(call1.peakIntoSfx * 0.7);

    // Every spawned source cleans up 100% of nodes including wrapper GainNodes on onended
    for (const r of results) {
      for (const src of r.sources) {
        expect(src.onended).not.toBeNull();
        src.triggerEnded();
      }
    }
    expect(wrapper2.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(wrapper4.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
  });

  it('micro-staggers co-triggered weakness-add(water) + playCorrodeTideSurgeSfx at t=0 and coordinates with combatLimiter in both directions', () => {
    // 1. ExploreScene canonical order: weakness-add(water) THEN playCorrodeTideSurgeSfx at exact t = 3.000
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const weakCall = captureCall(ctx, () =>
        audio.playCue('weakness-add', { element: 'water' }),
      );
      const surgeCall = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());

      expect(weakCall.played).toBe(true);
      expect(surgeCall.played).toBe(true);

      const tWeak = requireDefined(weakCall.earliestStart, 'weakness-add start');
      const tSurge = requireDefined(surgeCall.earliestStart, 'corrode-tide-surge start');
      expect(tWeak).toBeCloseTo(3.0, 6);
      // Strictly separated from t = 3.000 (>= +15ms; exact cross-cue stagger +22ms)
      expect(tSurge).toBeGreaterThanOrEqual(3.0 + 0.015);
      expect(tSurge - tWeak).toBeGreaterThanOrEqual(0.018);

      // Verify combatLimiter registration: a subsequent heavy combat cue at the same tick
      // staggers past corrode-tide-surge AND is attenuated below an uncontended control baseline.
      const contestedHit = captureCall(ctx, () =>
        audio.playCue('hit-heavy', { element: 'water' }),
      );
      expect(contestedHit.played).toBe(true);
      const tContestedHit = requireDefined(contestedHit.earliestStart, 'contested hit start');
      expect(tContestedHit - tSurge).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Compare against an uncontended hit-heavy baseline
      const baselineCtx = new MockAudioContext(3.0);
      const baselineAudio = new NightcodexAudio({
        createContext: () => baselineCtx.asAudioContext(),
      });
      expect(baselineAudio.unlock()).toBe(true);
      const baselineHit = captureCall(baselineCtx, () =>
        baselineAudio.playCue('hit-heavy', { element: 'water' }),
      );
      expect(baselineHit.played).toBe(true);
      expect(contestedHit.peakIntoSfx).toBeLessThan(baselineHit.peakIntoSfx * 0.8);

      for (const src of [...weakCall.sources, ...surgeCall.sources, ...contestedHit.sources]) {
        src.triggerEnded();
      }
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      audio.dispose();
      baselineAudio.dispose();
    }

    // 2. Reverse order: playCorrodeTideSurgeSfx THEN weakness-add(water) at exact t = 5.000
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const surgeCall = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      const weakCall = captureCall(ctx, () =>
        audio.playCue('weakness-add', { element: 'water' }),
      );

      expect(surgeCall.played).toBe(true);
      expect(weakCall.played).toBe(true);
      const tSurge = requireDefined(surgeCall.earliestStart, 'reverse surge start');
      const tWeak = requireDefined(weakCall.earliestStart, 'reverse weak start');
      expect(tSurge).toBeCloseTo(5.0, 6);
      expect(surgeCall.wrapperGainToSfx).toBeNull();
      expect(tWeak - tSurge).toBeGreaterThanOrEqual(0.018);

      audio.dispose();
    }

    // 3. Elemental combat voice THEN playCorrodeTideSurgeSfx at t = 7.000:
    //    corrode-tide-surge both micro-staggers AND attenuates via combatLimiter wrapper GainNode
    {
      const ctx = new MockAudioContext(7.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const elemCall = captureCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'water',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );
      const surgeCall = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());

      expect(elemCall.played).toBe(true);
      expect(surgeCall.played).toBe(true);
      const tElem = requireDefined(elemCall.earliestStart, 'elem start');
      const tSurge = requireDefined(surgeCall.earliestStart, 'surge start after elem');
      expect(tSurge - tElem).toBeGreaterThanOrEqual(0.018);
      const wrapper = requireDefined(surgeCall.wrapperGainToSfx, 'combat-attenuated wrapper');
      expect(wrapper.gain.evaluateAt(tSurge)).toBeLessThan(0.75);

      audio.dispose();
    }
  });

  it('preserves 90ms throttle control, reducedStimulus calm envelope, future-voice pruning, mid-voice rollback, and clean disposal', () => {
    // 1. 90ms throttle control: t=0 -> true, t=0.04 -> false, t=0.10 -> true
    {
      const ctx = new MockAudioContext(10.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const c1 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(c1.played).toBe(true);
      expect(c1.earliestStart).toBeCloseTo(10.0, 6);

      ctx.advanceTime(0.04);
      const c2 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(c2.played).toBe(false);
      expect(c2.nodes).toHaveLength(0);

      ctx.advanceTime(0.06); // total +0.10s >= 90ms
      const c3 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(c3.played).toBe(true);
      expect(c3.earliestStart).toBeCloseTo(10.1, 6);
      expect(c3.wrapperGainToSfx).not.toBeNull();
      expect(c3.wrapperGainToSfx!.gain.evaluateAt(10.1)).toBeLessThan(1.0);

      // stopAllSfx() clears both throttle & anti-stack windows immediately
      audio.stopAllSfx();
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      const postStop = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(postStop.played).toBe(true);
      expect(postStop.earliestStart).toBeCloseTo(10.1, 6);
      expect(postStop.wrapperGainToSfx).toBeNull();

      for (const src of postStop.sources) {
        src.triggerEnded();
      }
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(audio.playCorrodeTideSurgeSfx()).toBe(false);
    }

    // 2. reducedStimulus calm envelope softens peak gain & lowpass cutoff cleanly
    {
      const normalCtx = new MockAudioContext(4.0);
      const normalAudio = new NightcodexAudio({
        createContext: () => normalCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(normalAudio.unlock()).toBe(true);
      const normalCall = captureCall(normalCtx, () => normalAudio.playCorrodeTideSurgeSfx());

      const calmCtx = new MockAudioContext(4.0);
      const calmAudio = new NightcodexAudio({
        createContext: () => calmCtx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(calmAudio.unlock()).toBe(true);
      const calmCall = captureCall(calmCtx, () => calmAudio.playCorrodeTideSurgeSfx());

      expect(normalCall.played).toBe(true);
      expect(calmCall.played).toBe(true);
      expect(calmCall.peakIntoSfx).toBeLessThan(normalCall.peakIntoSfx);

      const normalLp = requireDefined(
        normalCall.filters.find((f) => f.type === 'lowpass'),
        'normal tide lowpass',
      );
      const calmLp = requireDefined(
        calmCall.filters.find((f) => f.type === 'lowpass'),
        'calm tide lowpass',
      );
      expect(calmLp.frequency.evaluateAt(4.0)).toBeLessThan(normalLp.frequency.evaluateAt(4.0));

      for (const src of normalCall.sources) {
        src.triggerEnded();
      }
      for (const src of calmCall.sources) {
        src.triggerEnded();
      }
      expect(normalCtx.liveNodes.size).toBe(4);
      expect(calmCtx.liveNodes.size).toBe(4);

      // Live setReducedStimulus(true) cancels future delayed corrode-tide-surge and prunes cap state
      expect(normalAudio.playCorrodeTideSurgeSfx({ delaySec: 0.4 })).toBe(true);
      expect(normalCtx.liveNodes.size).toBeGreaterThan(4);
      normalAudio.setReducedStimulus(true);
      expect(normalCtx.liveNodes.size).toBe(4);
      normalCtx.advanceTime(0.4);
      const freshAfterCalm = captureCall(normalCtx, () => normalAudio.playCorrodeTideSurgeSfx());
      expect(freshAfterCalm.played).toBe(true);
      expect(freshAfterCalm.earliestStart).toBeCloseTo(4.4, 6);
      expect(freshAfterCalm.wrapperGainToSfx).toBeNull();

      normalAudio.dispose();
      calmAudio.dispose();
    }

    // 3. Mid-voice fault on a contended 2nd surge rolls back wrapper GainNode without consuming cap slot
    {
      const ctx = new MockAudioContext(6.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(first.played).toBe(true);
      const liveAfterFirst = ctx.liveNodes.size;

      ctx.advanceTime(0.095);
      ctx.failOscillatorAfter = 1;
      const failed = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(failed.played).toBe(false);
      expect(ctx.liveNodes.size).toBe(liveAfterFirst);

      // Cap-2 slot #2 was NOT consumed by the failed attempt, so immediate retry succeeds
      const retry = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
      expect(retry.played).toBe(true);
      expect(retry.wrapperGainToSfx).not.toBeNull();

      // Now cap-2 is full within 0.28s window, so a 3rd call at +95ms returns false
      ctx.advanceTime(0.095);
      expect(audio.playCorrodeTideSurgeSfx()).toBe(false);

      audio.dispose();
    }
  });

  it('enforces the 90ms throttle post-stagger when 5 co-triggered combat cues push same-tick twin surges (Repro 1)', () => {
    // Repro 1: 5 co-triggered combat cues at t = 10.0 push surge #1 to 10.110s;
    // immediate surge #2 at t = 10.0 passes pre-stagger (|10.0 - 10.110| = 110ms >= 90ms)
    // and would stagger to 10.154s (only 44ms after surge #1) -> must be rejected cleanly.
    const ctx = new MockAudioContext(10.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const combatCues = [
      captureCall(ctx, () => audio.playCue('weakness-add', { element: 'water' })),
      captureCall(ctx, () => audio.playCue('hit-heavy', { element: 'water' })),
      captureCall(ctx, () => audio.playCue('hit-crit', { element: 'water' })),
      captureCall(ctx, () => audio.playCue('shield-break', { element: 'water' })),
      captureCall(ctx, () => audio.playCue('hit-light', { element: 'water' })),
    ];
    for (const cueCall of combatCues) {
      expect(cueCall.played).toBe(true);
    }

    const surge1 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
    expect(surge1.played).toBe(true);
    expect(requireDefined(surge1.earliestStart, 'repro1 surge1 onset')).toBeCloseTo(10.11, 6);

    const liveBeforeRejected = ctx.liveNodes.size;
    const surge2 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
    expect(surge2.played).toBe(false);
    expect(surge2.nodes).toHaveLength(0);
    expect(surge2.sources).toHaveLength(0);
    expect(ctx.liveNodes.size).toBe(liveBeforeRejected);

    // Rejected surge #2 must not have committed throttle or consumed cap-2 slot #2:
    // at t = 10.210s (+100ms after surge #1, still inside 0.28s cap window), surge #3 succeeds.
    ctx.advanceTime(0.21);
    const surge3 = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
    expect(surge3.played).toBe(true);
    expect(requireDefined(surge3.earliestStart, 'repro1 surge3 onset')).toBeCloseTo(10.21, 6);
    expect(surge3.wrapperGainToSfx).not.toBeNull();

    for (const c of [...combatCues, surge1, surge3]) {
      for (const src of c.sources) {
        src.triggerEnded();
      }
    }
    const busNodes = ctx.getBusNodes();
    const cachedStaticFilters = (
      audio as unknown as { readonly staticSfxFilters?: ReadonlyMap<string, unknown> }
    ).staticSfxFilters;
    const persistentNodes = new Set<unknown>([
      busNodes.sfxGain,
      busNodes.ambienceGain,
      busNodes.masterGain,
      busNodes.compressor,
      ...(cachedStaticFilters?.values() ?? []),
    ]);
    expect(ctx.liveNodes.size).toBe(persistentNodes.size);
    for (const liveNode of ctx.liveNodes) {
      expect(persistentNodes.has(liveNode)).toBe(true);
    }
    for (const surgeNode of [...surge1.nodes, ...surge3.nodes]) {
      expect(ctx.liveNodes.has(surgeNode)).toBe(false);
    }
    expect(ctx.runningSources.size).toBe(0);

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
  });

  it('enforces the 90ms throttle post-stagger when weakness-add pushes a 0ms surge into a delayed surge window (Repro 2)', () => {
    // Repro 2: delayed surge at +0.10s (10.100s) + weakness-add at 10.000s + 0ms surge;
    // 0ms surge passes pre-stagger (|10.000 - 10.100| = 100ms >= 90ms) and cross-cue staggers
    // to 10.022s (only 78ms before 10.100s) -> must be rejected cleanly.
    const ctx = new MockAudioContext(10.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const delayedSurge = captureCall(ctx, () =>
      audio.playCorrodeTideSurgeSfx({ delaySec: 0.1 }),
    );
    expect(delayedSurge.played).toBe(true);
    expect(
      requireDefined(delayedSurge.earliestStart, 'repro2 delayed surge onset'),
    ).toBeCloseTo(10.1, 6);

    const weakCall = captureCall(ctx, () =>
      audio.playCue('weakness-add', { element: 'water' }),
    );
    expect(weakCall.played).toBe(true);
    expect(requireDefined(weakCall.earliestStart, 'repro2 weakness-add onset')).toBeCloseTo(
      10.0,
      6,
    );

    const liveBeforeRejected = ctx.liveNodes.size;
    const zeroDelaySurge = captureCall(ctx, () => audio.playCorrodeTideSurgeSfx());
    expect(zeroDelaySurge.played).toBe(false);
    expect(zeroDelaySurge.nodes).toHaveLength(0);
    expect(zeroDelaySurge.sources).toHaveLength(0);
    expect(ctx.liveNodes.size).toBe(liveBeforeRejected);

    // Rejected 0ms surge must not have committed throttle or consumed cap-2 slot #2:
    // a +0.20s surge (10.200s, +100ms after 10.100s, within 0.28s cap window) still succeeds.
    const followUpSurge = captureCall(ctx, () =>
      audio.playCorrodeTideSurgeSfx({ delaySec: 0.2 }),
    );
    expect(followUpSurge.played).toBe(true);
    expect(
      requireDefined(followUpSurge.earliestStart, 'repro2 follow-up surge onset'),
    ).toBeCloseTo(10.2, 6);
    expect(followUpSurge.wrapperGainToSfx).not.toBeNull();

    for (const c of [delayedSurge, weakCall, followUpSurge]) {
      for (const src of c.sources) {
        src.triggerEnded();
      }
    }
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
  });
});
