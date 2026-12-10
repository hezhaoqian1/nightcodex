import { describe, expect, it } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (Chrome + Safari cancel fallback)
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
  public readonly cancelAndHoldAtTime?: (cancelTime: number) => MockAudioParam;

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

  constructor(
    getCurrentTime: () => number,
    omitCancelAndHold: boolean,
    onDisconnect: () => void,
  ) {
    super('gain', onDisconnect);
    this.gain = new MockAudioParam('gain', 1, getCurrentTime, omitCancelAndHold);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(
    getCurrentTime: () => number,
    omitCancelAndHold: boolean,
    onDisconnect: () => void,
  ) {
    super('compressor', onDisconnect);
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

  constructor(
    getCurrentTime: () => number,
    omitCancelAndHold: boolean,
    onDisconnect: () => void,
  ) {
    super('biquadFilter', onDisconnect);
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime, omitCancelAndHold);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime, omitCancelAndHold);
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
    omitCancelAndHold: boolean,
    onDisconnect: () => void,
    onStartHook: (src: MockScheduledSource) => void,
    onStopHook: (src: MockScheduledSource) => void,
  ) {
    super('oscillator', onDisconnect);
    this.getCurrentTime = getCurrentTime;
    this.onStartHook = onStartHook;
    this.onStopHook = onStopHook;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime, omitCancelAndHold);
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

  private readonly omitCancelAndHold: boolean;

  constructor(initialTimeSec = 2.0, omitCancelAndHold = false) {
    this.currentTime = initialTimeSec;
    this.omitCancelAndHold = omitCancelAndHold;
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
      this.omitCancelAndHold,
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
      this.omitCancelAndHold,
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
      this.omitCancelAndHold,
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
      this.omitCancelAndHold,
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

function captureCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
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

function maxSingleGainPeak(gains: readonly MockGainNode[]): number {
  let peak = 0;
  for (const g of gains) {
    for (const ev of g.gain.events) {
      if (ev.value !== null && Number.isFinite(ev.value) && ev.value > peak) {
        peak = ev.value;
      }
    }
  }
  return peak;
}

function sampleMinGain(param: MockAudioParam, startSec: number, endSec: number): number {
  const sampleTimes = new Set<number>();
  for (let t = startSec; t <= endSec + 1e-9; t += 0.002) {
    sampleTimes.add(t);
  }
  for (const ev of param.events) {
    if (ev.time >= startSec - 1e-9 && ev.time <= endSec + 1e-9) {
      sampleTimes.add(ev.time);
    }
  }
  let minVal = Number.POSITIVE_INFINITY;
  for (const t of sampleTimes) {
    const v = param.evaluateAt(t);
    if (v < minVal) {
      minVal = v;
    }
  }
  return minVal;
}

function expectDeepDuckArraysInLockstep(audio: NightcodexAudio, expectedLength?: number): void {
  const internal = audio as unknown as {
    recentDeepDuckTimesSec: number[];
    recentDeepDuckRatios: number[];
  };
  expect(internal.recentDeepDuckTimesSec.length).toBe(internal.recentDeepDuckRatios.length);
  if (expectedLength !== undefined) {
    expect(internal.recentDeepDuckTimesSec.length).toBe(expectedLength);
  }
}

// =============================================================================
// [F3][P1] Preserve Strictly Deeper (0.35) Climax Duck & Coordinate Hero-Triad
// =============================================================================

describe('[F3][P1] Preserve strictly deeper (0.35) climax duck & coordinate hero-triad / climax event overlap', () => {
  it.each([false, true])(
    'deepens ambienceGain to base * 0.35 when unlock-chime (0.50) precedes final-boss playVictoryFanfare (0.35) at t=0 and delayed lookahead (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;

      // Case 1: Immediate same-beat t = 0 (ctx.currentTime = 2.0)
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const chime = captureCall(ctx, () => audio.playCue('unlock-chime'));
        const fanfare = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: true }));

        expect(chime.played).toBe(true);
        expect(fanfare.played).toBe(true);

        const tFanfare = requireDefined(fanfare.earliestStart, 'tFanfare');
        const trough = sampleMinGain(ambienceGain.gain, 2.0, 2.6);
        expect(trough).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFanfare + 0.2)).toBeCloseTo(base * 0.35, 5);
        // Smoothly recovers back to full baseline after the 1.0s duck envelope
        expect(ambienceGain.gain.evaluateAt(tFanfare + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
      }

      // Case 2: Lookahead delayed beat (delaySec = 0.235, Floor-5 boss_defeated cadence)
      {
        const ctx = new MockAudioContext(3.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const chime = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.235 }));
        const fanfare = captureCall(ctx, () =>
          audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.235 }),
        );

        expect(chime.played).toBe(true);
        expect(fanfare.played).toBe(true);

        const tFanfare = requireDefined(fanfare.earliestStart, 'tFanfare delayed');
        const trough = sampleMinGain(ambienceGain.gain, 3.2, 3.8);
        expect(trough).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFanfare + 0.2)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFanfare + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'deepens ambienceGain to base * 0.35 when shield-break (0.50) precedes playBossInterruptPayoffSfx (0.35) at t=0 (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;
      const ctx = new MockAudioContext(2.0, omitCancelAndHold);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const sb = captureCall(ctx, () => audio.playCue('shield-break', { element: 'fire' }));
      const payoff = captureCall(ctx, () => audio.playBossInterruptPayoffSfx({ element: 'fire' }));

      expect(sb.played).toBe(true);
      expect(payoff.played).toBe(true);

      const tPayoff = requireDefined(payoff.earliestStart, 'tPayoff');
      const trough = sampleMinGain(ambienceGain.gain, 2.0, 2.6);
      expect(trough).toBeCloseTo(base * 0.35, 5);
      expect(ambienceGain.gain.evaluateAt(tPayoff + 0.2)).toBeCloseTo(base * 0.35, 5);
      expect(ambienceGain.gain.evaluateAt(tPayoff + 1.05)).toBeCloseTo(base, 5);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'preserves same-key victory-fanfare 0.50 -> 0.35 upgrade at dt=0 and live dt=0.15 (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;

      // (a0) Same-key victory-fanfare 0.50 -> 0.35 at dt = 0
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const standard = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: false }));
        const finalBoss = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: true }));

        expect(standard.played).toBe(true);
        expect(finalBoss.played).toBe(true);
        const tFinal = requireDefined(finalBoss.earliestStart, 'tFinal dt=0');
        expect(sampleMinGain(ambienceGain.gain, 2.0, 2.6)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFinal + 0.2)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFinal + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }

      // (a) Same-key victory-fanfare 0.50 -> 0.35 live upgrade in [0.09s, 0.22s) (dt = 0.15)
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const standard = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: false }));
        ctx.advanceTime(0.15);
        const finalBoss = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: true }));

        expect(standard.played).toBe(true);
        expect(finalBoss.played).toBe(true);
        const tFinal = requireDefined(finalBoss.earliestStart, 'tFinal dt=0.15');
        expect(sampleMinGain(ambienceGain.gain, 2.0, 2.7)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFinal + 0.2)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(tFinal + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }
    },
  );

  it.each([false, true])(
    'preserves same-key encounter-start 0.65 -> 0.50 (elite -> boss) live upgrade at dt=0.15 (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;
      const ctx = new MockAudioContext(2.0, omitCancelAndHold);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const elite = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'elite' }));
      ctx.advanceTime(0.15);
      const boss = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'boss' }));

      expect(elite.played).toBe(true);
      expect(boss.played).toBe(true);
      const tBoss = requireDefined(boss.earliestStart, 'tBoss dt=0.15');
      expect(sampleMinGain(ambienceGain.gain, 2.0, 2.7)).toBeCloseTo(base * 0.5, 5);
      expect(ambienceGain.gain.evaluateAt(tBoss + 0.2)).toBeCloseTo(base * 0.5, 5);
      expect(ambienceGain.gain.evaluateAt(tBoss + 1.05)).toBeCloseTo(base, 5);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
    },
  );

  it.each([false, true])(
    'preserves same-key encounter-start no-duck -> 0.50 (normal -> boss) & no-duck -> 0.65 (normal -> elite) at dt=0 (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;

      // normal -> boss (no-duck -> 0.50)
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const normal = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'normal' }));
        const eventsAfterNormal = ambienceGain.gain.events.length;
        const boss = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'boss' }));

        expect(normal.played).toBe(true);
        expect(boss.played).toBe(true);
        expect(ambienceGain.gain.events.length).toBeGreaterThan(eventsAfterNormal);
        const tBoss = requireDefined(boss.earliestStart, 'tBoss after normal');
        expect(sampleMinGain(ambienceGain.gain, 2.0, 2.6)).toBeCloseTo(base * 0.5, 5);
        expect(ambienceGain.gain.evaluateAt(tBoss + 0.2)).toBeCloseTo(base * 0.5, 5);
        expect(ambienceGain.gain.evaluateAt(tBoss + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }

      // normal -> elite (no-duck -> 0.65)
      {
        const ctx = new MockAudioContext(3.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const normal = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'normal' }));
        const eventsAfterNormal = ambienceGain.gain.events.length;
        const elite = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'elite' }));

        expect(normal.played).toBe(true);
        expect(elite.played).toBe(true);
        expect(ambienceGain.gain.events.length).toBeGreaterThan(eventsAfterNormal);
        const tElite = requireDefined(elite.earliestStart, 'tElite after normal');
        expect(sampleMinGain(ambienceGain.gain, 3.0, 3.6)).toBeCloseTo(base * 0.65, 5);
        expect(ambienceGain.gain.evaluateAt(tElite + 0.2)).toBeCloseTo(base * 0.65, 5);
        expect(ambienceGain.gain.evaluateAt(tElite + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }
    },
  );

  it.each([false, true])(
    'preserves same-key out-of-order delay 0.50 (delay 0.15) -> 0.35 (delay 0) and cross-cue 0.65 -> 0.50 (elite -> boss-gong) upgrades (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience;

      // (d) Same-key out-of-order delay: 0.50 at delaySec=0.15 followed by 0.35 at delaySec=0
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const delayedStd = captureCall(ctx, () =>
          audio.playVictoryFanfare({ isFinalBoss: false, delaySec: 0.15 }),
        );
        const immediateFinal = captureCall(ctx, () =>
          audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0 }),
        );

        expect(delayedStd.played).toBe(true);
        expect(immediateFinal.played).toBe(true);
        const tImmediate = requireDefined(immediateFinal.earliestStart, 'tImmediate out-of-order');
        expect(tImmediate).toBeCloseTo(2.0, 6);
        expect(sampleMinGain(ambienceGain.gain, 2.0, 2.7)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(3.2)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }

      // (e) Cross-cue 0.65 -> 0.50 upgrade: encounter-start (elite, 0.65) -> boss-gong (0.50)
      {
        const ctx = new MockAudioContext(2.0, omitCancelAndHold);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();

        const elite = captureCall(ctx, () => audio.playEncounterStartSfx({ tier: 'elite' }));
        const eventsAfterElite = ambienceGain.gain.events.length;
        const gong = captureCall(ctx, () => audio.playCue('boss-gong'));

        expect(elite.played).toBe(true);
        expect(gong.played).toBe(true);
        expect(ambienceGain.gain.events.length).toBeGreaterThan(eventsAfterElite);
        const tGong = requireDefined(gong.earliestStart, 'tGong after elite');
        expect(sampleMinGain(ambienceGain.gain, 2.0, 2.6)).toBeCloseTo(base * 0.5, 5);
        expect(ambienceGain.gain.evaluateAt(tGong + 0.2)).toBeCloseTo(base * 0.5, 5);
        expect(ambienceGain.gain.evaluateAt(tGong + 1.05)).toBeCloseTo(base, 5);

        audio.dispose();
        expect(ctx.liveNodes.size).toBe(0);
      }
    },
  );

  it('still deduplicates equal-depth (0.50->0.50, 0.35->0.35, 0.65->0.65) and shallower (0.35->0.50, 0.50->0.65) ducks across both cross-key dedup window and full same-key capWindowSec', () => {
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    // 1. Two 0.50 ducks: boss-gong (0.50) -> playBossChargeSfx (0.50)
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playCue('boss-gong')).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      expect(audio.playBossChargeSfx({ element: 'earth' })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 5);
      audio.dispose();
    }

    // 2. Two 0.50 ducks: unlock-chime (0.50) -> standard playVictoryFanfare (0.50)
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playCue('unlock-chime')).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      expect(audio.playVictoryFanfare({ isFinalBoss: false })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(3.2)).toBeCloseTo(base * 0.5, 5);
      audio.dispose();
    }

    // 3. Two 0.35 ducks: playBossInterruptPayoffSfx (0.35) -> playVictoryFanfare({ isFinalBoss: true }) (0.35)
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playBossInterruptPayoffSfx({ element: 'metal' })).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      expect(audio.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(base * 0.35, 5);
      audio.dispose();
    }

    // 4. Deeper (0.35) followed by shallower (0.50): payoff (0.35) -> shield-break (0.50) & fanfare (0.35) -> unlock-chime (0.50)
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playBossInterruptPayoffSfx({ element: 'wood' })).toBe(true);
      const eventsAfterDeep = ambienceGain.gain.events.length;
      expect(audio.playCue('shield-break', { element: 'wood' })).toBe(true);
      expect(audio.playCue('unlock-chime')).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterDeep);
      expect(ambienceGain.gain.evaluateAt(5.2)).toBeCloseTo(base * 0.35, 5);
      audio.dispose();
    }

    // 5. Same-key equal/shallower live duplicates in [0.09s, 0.22s) stay suppressed across capWindowSec (0.22s)
    {
      // 5a. victory-fanfare 0.50 -> 0.50 at live dt = 0.15
      const ctx = new MockAudioContext(6.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playVictoryFanfare({ isFinalBoss: false })).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      ctx.advanceTime(0.15);
      expect(audio.playVictoryFanfare({ isFinalBoss: false })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(6.2)).toBeCloseTo(base * 0.5, 5);
      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
    }
    {
      // 5b. victory-fanfare 0.35 -> 0.50 (shallower) at live dt = 0.15
      const ctx = new MockAudioContext(7.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      ctx.advanceTime(0.15);
      expect(audio.playVictoryFanfare({ isFinalBoss: false })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(7.2)).toBeCloseTo(base * 0.35, 5);
      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
    }
    {
      // 5c. victory-fanfare out-of-order shallower: 0.35 at delaySec=0.15 -> 0.50 at delaySec=0
      const ctx = new MockAudioContext(8.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.15 })).toBe(true);
      const eventsAfterFirst = ambienceGain.gain.events.length;
      expect(audio.playVictoryFanfare({ isFinalBoss: false, delaySec: 0 })).toBe(true);
      expect(ambienceGain.gain.events.length).toBe(eventsAfterFirst);
      expect(ambienceGain.gain.evaluateAt(8.35)).toBeCloseTo(base * 0.35, 5);
      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
    }
    {
      // 5d. encounter-start 0.65 -> 0.65 & 0.50 -> 0.65 at live dt = 0.15 remain suppressed
      const ctx1 = new MockAudioContext(9.0);
      const audio1 = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio1.unlock()).toBe(true);
      const amb1 = ctx1.getBusNodes().ambienceGain;

      expect(audio1.playEncounterStartSfx({ tier: 'elite' })).toBe(true);
      const ev1 = amb1.gain.events.length;
      ctx1.advanceTime(0.15);
      expect(audio1.playEncounterStartSfx({ tier: 'elite' })).toBe(true);
      expect(amb1.gain.events.length).toBe(ev1);
      expect(amb1.gain.evaluateAt(9.2)).toBeCloseTo(base * 0.65, 5);
      audio1.dispose();
      expect(ctx1.liveNodes.size).toBe(0);

      const ctx2 = new MockAudioContext(10.0);
      const audio2 = new NightcodexAudio({ createContext: () => ctx2.asAudioContext() });
      expect(audio2.unlock()).toBe(true);
      const amb2 = ctx2.getBusNodes().ambienceGain;

      expect(audio2.playEncounterStartSfx({ tier: 'boss' })).toBe(true);
      const ev2 = amb2.gain.events.length;
      ctx2.advanceTime(0.15);
      expect(audio2.playEncounterStartSfx({ tier: 'elite' })).toBe(true);
      expect(amb2.gain.events.length).toBe(ev2);
      expect(amb2.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 5);
      audio2.dispose();
      expect(ctx2.liveNodes.size).toBe(0);
    }
  });

  it('coordinates climax playEventVoice + hero-triad playCue overlap on the same beat (bounded attenuation <= 0.72x and symmetric 3-voice 0.72x hero-triad dampener)', () => {
    // 1. Same-beat 2-voice coordination: climax event immediately before hero/impact cue
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const uncontendedGong = captureCall(ctx, () => audio.playCue('boss-gong'));
      ctx.advanceTime(3.0);
      const uncontendedShield = captureCall(ctx, () => audio.playCue('shield-break', { element: 'fire' }));

      // playBossChargeSfx -> playCue('boss-gong') on same beat
      ctx.advanceTime(3.0);
      const charge = captureCall(ctx, () => audio.playBossChargeSfx({ element: 'earth' }));
      const overlappedGong = captureCall(ctx, () => audio.playCue('boss-gong'));
      expect(charge.played).toBe(true);
      expect(overlappedGong.played).toBe(true);
      expect(overlappedGong.earliestStart! - charge.earliestStart!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(overlappedGong.peakIntoSfx / uncontendedGong.peakIntoSfx).toBeLessThanOrEqual(0.72 + 1e-6);

      // playBossInterruptPayoffSfx -> playCue('shield-break') on same beat
      ctx.advanceTime(3.0);
      const payoff = captureCall(ctx, () => audio.playBossInterruptPayoffSfx({ element: 'fire' }));
      const overlappedShield = captureCall(ctx, () => audio.playCue('shield-break', { element: 'fire' }));
      expect(payoff.played).toBe(true);
      expect(overlappedShield.played).toBe(true);
      expect(overlappedShield.earliestStart! - payoff.earliestStart!).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(overlappedShield.peakIntoSfx / uncontendedShield.peakIntoSfx).toBeLessThanOrEqual(0.72 + 1e-6);

      audio.dispose();
    }

    // 2. Hero-triad dampener (0.72x) accounts for climax eventVoiceStackEntries when a hero cue is the 3rd voice
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      // Baseline: 2 non-hero combat accents (hit-heavy + shield-break) + boss-gong (same accent count, 0 prior heroes)
      expect(audio.playCue('hit-heavy', { element: 'fire' })).toBe(true);
      expect(audio.playCue('shield-break', { element: 'fire' })).toBe(true);
      const baselineGong = captureCall(ctx, () => audio.playCue('boss-gong'));
      expect(baselineGong.played).toBe(true);

      // Climax triad: playBossChargeSfx + playBossElementShiftSfx + boss-gong (same accent count, 2 climax voices)
      ctx.advanceTime(3.0);
      expect(audio.playBossChargeSfx({ element: 'fire' })).toBe(true);
      expect(audio.playBossElementShiftSfx({ toElement: 'water' })).toBe(true);
      const triadGong = captureCall(ctx, () => audio.playCue('boss-gong'));
      expect(triadGong.played).toBe(true);
      expect(triadGong.peakIntoSfx / baselineGong.peakIntoSfx).toBeCloseTo(0.72, 4);

      // Mixed hero + climax triad: unit-defeat + playVictoryFanfare + playLevelUpCue
      ctx.advanceTime(3.0);
      expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
      expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
      const baselineLvl = captureCall(ctx, () => audio.playLevelUpCue(0));

      ctx.advanceTime(3.0);
      expect(audio.playCue('unit-defeat')).toBe(true);
      expect(audio.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
      const triadLvl = captureCall(ctx, () => audio.playLevelUpCue(0));
      expect(maxSingleGainPeak(triadLvl.gains) / maxSingleGainPeak(baselineLvl.gains)).toBeCloseTo(
        0.72,
        5,
      );
      expect(triadLvl.peakIntoSfx).toBeLessThan(baselineLvl.peakIntoSfx * 0.75);

      // Reverse mixed triad: unit-defeat + unlock-chime + playVictoryFanfare (final-boss defeat cadence)
      ctx.advanceTime(3.0);
      expect(audio.playCue('hit-heavy', { element: 'earth' })).toBe(true);
      expect(audio.playCue('shield-break', { element: 'earth' })).toBe(true);
      const baselineFanfare = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: true }));

      ctx.advanceTime(3.0);
      expect(audio.playCue('unit-defeat')).toBe(true);
      expect(audio.playCue('unlock-chime')).toBe(true);
      const triadFanfare = captureCall(ctx, () => audio.playVictoryFanfare({ isFinalBoss: true }));
      expect(triadFanfare.peakIntoSfx / baselineFanfare.peakIntoSfx).toBeCloseTo(0.72, 4);

      audio.dispose();
    }
  });

  it('prunes deep-duck depth entries cleanly in lockstep on setReducedStimulus(true), stopAllSfx(), setAmbienceVolume(), clock regression, and dispose() with zero leaks', () => {
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    // 1. setReducedStimulus(true) prunes future 0.35 deep duck so later 0.50 duck is NOT falsely suppressed
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playCue('unlock-chime', { delaySec: 0.4 })).toBe(true);
      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.4 })).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 2);

      audio.setReducedStimulus(true);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expect(ambienceGain.gain.evaluateAt(2.65)).toBeCloseTo(base, 5);
      expectDeepDuckArraysInLockstep(audio, 0);

      // Advance to t = 2.4: cancelled 0.35 duck must NOT block a fresh 0.50 duck
      ctx.advanceTime(0.4);
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base * 0.5, 5);
      expectDeepDuckArraysInLockstep(audio, 1);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expectDeepDuckArraysInLockstep(audio, 0);
    }

    // 2. stopAllSfx() clears recorded 0.35 duck entry so immediate 0.50 duck works cleanly
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playBossInterruptPayoffSfx({ element: 'fire' })).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 1);

      audio.stopAllSfx();
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expectDeepDuckArraysInLockstep(audio, 0);

      expect(audio.playCue('boss-gong')).toBe(true);
      expect(ambienceGain.gain.evaluateAt(5.2)).toBeCloseTo(base * 0.5, 5);
      expectDeepDuckArraysInLockstep(audio, 1);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expectDeepDuckArraysInLockstep(audio, 0);
    }

    // 3. setAmbienceVolume() clears recent deep-duck arrays in lockstep so a subsequent 0.50 duck is NOT blocked
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playBossInterruptPayoffSfx({ element: 'fire' })).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 1);

      ctx.advanceTime(0.05);
      audio.setAmbienceVolume(0.6);
      expectDeepDuckArraysInLockstep(audio, 0);

      // Only 0.05s (< 0.09s dedup window) after cleared 0.35 duck: boss-gong MUST duck the new base gain
      const newBase = base * 0.6;
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(ambienceGain.gain.evaluateAt(2.25)).toBeCloseTo(newBase * 0.5, 5);
      expect(ambienceGain.gain.evaluateAt(3.1)).toBeCloseTo(newBase, 5);
      expectDeepDuckArraysInLockstep(audio, 1);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expectDeepDuckArraysInLockstep(audio, 0);
    }

    // 4. AudioContext clock regression clears recentDeepDuckTimesSec & recentDeepDuckRatios in lockstep
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      expect(audio.playBossInterruptPayoffSfx({ element: 'metal' })).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 1);

      // Regress clock by > 0.5s: stale 0.35 duck entry must be cleared cleanly in lockstep
      ctx.currentTime = 1.0;
      expect(audio.playCue('boss-gong')).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 1);
      expect(ambienceGain.gain.evaluateAt(1.2)).toBeCloseTo(base * 0.5, 5);
      expect(ambienceGain.gain.evaluateAt(2.05)).toBeCloseTo(base, 5);

      // Age-based pruning (> 0.5s) also keeps both arrays in lockstep
      ctx.advanceTime(0.6);
      expect(audio.playCue('unlock-chime')).toBe(true);
      expectDeepDuckArraysInLockstep(audio, 1);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expectDeepDuckArraysInLockstep(audio, 0);
    }
  });
});
