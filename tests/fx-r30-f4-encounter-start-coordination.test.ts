import { describe, expect, it } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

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

function captureEventCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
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

function finishAllSources(calls: readonly CapturedCall[]): void {
  for (const call of calls) {
    for (const src of call.sources) {
      src.triggerEnded();
    }
  }
}

function measureSoloPeak(
  invoke: (audio: NightcodexAudio) => boolean,
  options?: {
    readonly initialTimeSec?: number;
    readonly reducedStimulus?: boolean;
    readonly expectNoWrapperGain?: boolean;
  },
): number {
  const initialTimeSec = options?.initialTimeSec ?? 4.0;
  const ctx = new MockAudioContext(initialTimeSec);
  const audio = new NightcodexAudio({
    createContext: () => ctx.asAudioContext(),
    reducedStimulus: options?.reducedStimulus ?? false,
  });
  expect(audio.unlock()).toBe(true);
  const solo = captureEventCall(ctx, () => invoke(audio));
  expect(solo.played).toBe(true);
  expect(solo.earliestStart).toBeCloseTo(initialTimeSec, 6);
  if (options?.expectNoWrapperGain ?? true) {
    expect(solo.wrapperGainToSfx).toBeNull();
  }
  const peak = solo.peakIntoSfx;
  expect(peak).toBeGreaterThan(0);
  audio.dispose();
  return peak;
}

// =============================================================================
// R30-F4 Regression Suite — Encounter Start Cross-Cue Stagger & Limiter Coordination
// =============================================================================

describe('R30-F4 — playEncounterStartSfx cross-cue stagger, combatLimiter coordination & invariants', () => {
  it('(1) coordinates same-tick boss-gong <-> playEncounterStartSfx(boss, enemy) in BOTH orders: cross-cue stagger >= 0.02s, combatLimiter attenuation, and single deep duck', () => {
    const soloGongPeak = measureSoloPeak((a) => a.playCue('boss-gong'), {
      expectNoWrapperGain: false,
    });
    const soloBossStartPeak = measureSoloPeak((a) =>
      a.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
    );

    // Forward order: boss-gong -> playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' })
    let forwardStartGain = 1.0;
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      const duckEventsAfterGong = ambienceGain.gain.events.length;
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const duckEventsAfterStart = ambienceGain.gain.events.length;

      expect(gong.played).toBe(true);
      expect(start.played).toBe(true);
      const tGong = requireDefined(gong.earliestStart, 'tGong');
      const tStart = requireDefined(start.earliestStart, 'tStart');
      expect(tGong).toBeCloseTo(4.0, 6);
      // Encounter-start MUST cross-cue micro-stagger >= 20ms behind boss-gong (no 0ms hard collision)
      expect(tStart - tGong).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // combatLimiter accent registered by boss-gong attenuates encounter-start via tracked wrapper GainNode
      const startWrapper = requireDefined(
        start.wrapperGainToSfx,
        'forward encounter-start wrapper GainNode',
      );
      forwardStartGain = startWrapper.gain.evaluateAt(tStart);
      expect(forwardStartGain).toBeGreaterThan(0);
      expect(forwardStartGain).toBeLessThan(1.0);
      expect(start.peakIntoSfx).toBeGreaterThan(0);
      expect(start.peakIntoSfx).toBeLessThan(soloBossStartPeak * 0.85);

      // Single ambience duck only (boss 0.50 duck deduplicated against boss-gong 0.50 duck)
      expect(duckEventsAfterGong).toBeGreaterThan(0);
      expect(duckEventsAfterStart).toBe(duckEventsAfterGong);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([gong, start]);
      expect(startWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order: playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }) -> boss-gong
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const duckEventsAfterStart = ambienceGain.gain.events.length;
      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      const duckEventsAfterGong = ambienceGain.gain.events.length;

      expect(start.played).toBe(true);
      expect(gong.played).toBe(true);
      const tStart = requireDefined(start.earliestStart, 'reverse tStart');
      const tGong = requireDefined(gong.earliestStart, 'reverse tGong');
      expect(tStart).toBeCloseTo(4.0, 6);
      expect(start.wrapperGainToSfx).toBeNull();
      // boss-gong MUST cross-cue micro-stagger >= 20ms behind encounter-start
      expect(tGong - tStart).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // combatLimiter accent registered by encounter-start attenuates immediately following boss-gong
      expect(gong.peakIntoSfx).toBeGreaterThan(0);
      expect(gong.peakIntoSfx).toBeLessThan(soloGongPeak * 0.85);

      // Single ambience duck only (boss-gong 0.50 duck deduplicated against encounter-start 0.50 duck)
      expect(duckEventsAfterStart).toBeGreaterThan(0);
      expect(duckEventsAfterGong).toBe(duckEventsAfterStart);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([start, gong]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // High-density burst (elemental + boss-gong -> encounter-start): stronger combatLimiter attenuation
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const elem = captureEventCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'advantage',
        }),
      );
      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );

      expect(elem.played).toBe(true);
      expect(gong.played).toBe(true);
      expect(start.played).toBe(true);
      const tElem = requireDefined(elem.earliestStart, 'burst tElem');
      const tGong = requireDefined(gong.earliestStart, 'burst tGong');
      const tStart = requireDefined(start.earliestStart, 'burst tStart');
      expect(tGong - tElem).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tStart - tGong).toBeGreaterThanOrEqual(0.02 - 1e-6);

      const burstWrapper = requireDefined(
        start.wrapperGainToSfx,
        'dense burst encounter-start wrapper GainNode',
      );
      const denseBurstGain = burstWrapper.gain.evaluateAt(tStart);
      expect(denseBurstGain).toBeGreaterThan(0);
      expect(denseBurstGain).toBeLessThan(forwardStartGain);

      finishAllSources([elem, gong, start]);
      expect(burstWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Lookahead delayed same-timestamp pair (delaySec: 0.12) also staggers, attenuates & deduplicates duck
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong', { delaySec: 0.12 }));
      const duckAfterGong = ambienceGain.gain.events.length;
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy', delaySec: 0.12 }),
      );

      expect(gong.played).toBe(true);
      expect(start.played).toBe(true);
      const tGong = requireDefined(gong.earliestStart, 'delayed tGong');
      const tStart = requireDefined(start.earliestStart, 'delayed tStart');
      expect(tGong).toBeCloseTo(4.12, 6);
      expect(tStart - tGong).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(start.wrapperGainToSfx).not.toBeNull();
      expect(start.peakIntoSfx).toBeLessThan(soloBossStartPeak * 0.85);
      expect(ambienceGain.gain.events.length).toBe(duckAfterGong);

      finishAllSources([gong, start]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // No-duck normal tier -> boss-gong: still staggers & attenuates boss-gong, while preserving boss-gong's 0.50 duck
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const normalStart = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'normal', initiatedBy: 'enemy' }),
      );
      const duckAfterNormal = ambienceGain.gain.events.length;
      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));

      expect(normalStart.played).toBe(true);
      expect(gong.played).toBe(true);
      const tStart = requireDefined(normalStart.earliestStart, 'normalStart');
      const tGong = requireDefined(gong.earliestStart, 'gong after normalStart');
      expect(tStart).toBeCloseTo(4.0, 6);
      expect(normalStart.wrapperGainToSfx).toBeNull();
      expect(tGong - tStart).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(gong.peakIntoSfx).toBeGreaterThan(0);
      expect(gong.peakIntoSfx).toBeLessThan(soloGongPeak * 0.85);
      // normal encounter-start does not duck, so boss-gong MUST still apply its 0.50 duck
      expect(duckAfterNormal).toBe(0);
      expect(ambienceGain.gain.events.length).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(tGong + 0.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([normalStart, gong]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('(2) coordinates same-tick vault-alarm(chase) <-> playEncounterStartSfx(elite, enemy) in BOTH orders: cross-cue stagger >= 0.02s, combatLimiter attenuation, and proper duck dedupe/upgrade', () => {
    const soloChaseAlarmPeak = measureSoloPeak((a) => a.playVaultAlarmSfx({ kind: 'chase' }));
    const soloEliteStartPeak = measureSoloPeak((a) =>
      a.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
    );

    // Forward order (vault chase triggers enemy elite ambush):
    // playVaultAlarmSfx({ kind: 'chase' }) -> playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' })
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'chase' }));
      const duckEventsAfterAlarm = ambienceGain.gain.events.length;
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      );
      const duckEventsAfterStart = ambienceGain.gain.events.length;

      expect(alarm.played).toBe(true);
      expect(start.played).toBe(true);
      const tAlarm = requireDefined(alarm.earliestStart, 'chase tAlarm');
      const tStart = requireDefined(start.earliestStart, 'chase tStart');
      expect(tAlarm).toBeCloseTo(4.0, 6);
      expect(alarm.wrapperGainToSfx).toBeNull();
      // Encounter-start MUST stagger >= 20ms behind chase vault-alarm
      expect(tStart - tAlarm).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Attenuated by combatLimiter via tracked wrapper GainNode
      const startWrapper = requireDefined(
        start.wrapperGainToSfx,
        'chase->encounter wrapper GainNode',
      );
      expect(startWrapper.gain.evaluateAt(tStart)).toBeGreaterThan(0);
      expect(startWrapper.gain.evaluateAt(tStart)).toBeLessThan(1.0);
      expect(start.peakIntoSfx).toBeGreaterThan(0);
      expect(start.peakIntoSfx).toBeLessThan(soloEliteStartPeak * 0.85);

      // Shallower elite duck (0.65) suppressed beneath vault-alarm normal duck (0.50)
      expect(duckEventsAfterAlarm).toBeGreaterThan(0);
      expect(duckEventsAfterStart).toBe(duckEventsAfterAlarm);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([alarm, start]);
      expect(startWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order:
    // playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }) -> playVaultAlarmSfx({ kind: 'chase' })
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      );
      const duckEventsAfterStart = ambienceGain.gain.events.length;
      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'chase' }));
      const duckEventsAfterAlarm = ambienceGain.gain.events.length;

      expect(start.played).toBe(true);
      expect(alarm.played).toBe(true);
      const tStart = requireDefined(start.earliestStart, 'reverse chase tStart');
      const tAlarm = requireDefined(alarm.earliestStart, 'reverse chase tAlarm');
      expect(tStart).toBeCloseTo(4.0, 6);
      expect(start.wrapperGainToSfx).toBeNull();
      // Vault-alarm MUST stagger >= 20ms behind encounter-start
      expect(tAlarm - tStart).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Vault-alarm attenuated by combatLimiter accent registered by encounter-start
      const alarmWrapper = requireDefined(
        alarm.wrapperGainToSfx,
        'encounter->chase wrapper GainNode',
      );
      expect(alarmWrapper.gain.evaluateAt(tAlarm)).toBeGreaterThan(0);
      expect(alarmWrapper.gain.evaluateAt(tAlarm)).toBeLessThan(1.0);
      expect(alarm.peakIntoSfx).toBeGreaterThan(0);
      expect(alarm.peakIntoSfx).toBeLessThan(soloChaseAlarmPeak * 0.85);

      // Deeper 0.50 duck from vault-alarm smoothly upgrades elite 0.65 duck to 0.50
      expect(duckEventsAfterStart).toBeGreaterThan(0);
      expect(duckEventsAfterAlarm).toBeGreaterThan(duckEventsAfterStart);
      expect(ambienceGain.gain.evaluateAt(tAlarm + 0.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([start, alarm]);
      expect(alarmWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('(3) preserves uncontended playEncounterStartSfx(normal/elite/boss) unity gain, 0ms stagger, direct sfxGain routing, and cap-2 / 0.22s / duck / cleanup contracts', () => {
    // 3a. Uncontended single calls across normal / elite / boss × player / enemy
    const uncontendedCases: readonly {
      readonly tier: 'normal' | 'elite' | 'boss';
      readonly initiatedBy: 'player' | 'enemy';
      readonly expectedDuckRatio: number | null;
    }[] = [
      { tier: 'normal', initiatedBy: 'player', expectedDuckRatio: null },
      { tier: 'normal', initiatedBy: 'enemy', expectedDuckRatio: null },
      { tier: 'elite', initiatedBy: 'player', expectedDuckRatio: 0.65 },
      { tier: 'elite', initiatedBy: 'enemy', expectedDuckRatio: 0.65 },
      { tier: 'boss', initiatedBy: 'player', expectedDuckRatio: 0.5 },
      { tier: 'boss', initiatedBy: 'enemy', expectedDuckRatio: 0.5 },
    ];

    for (const tc of uncontendedCases) {
      const label = `${tc.tier}/${tc.initiatedBy}`;
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain, ambienceGain } = ctx.getBusNodes();

      const call = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: tc.tier, initiatedBy: tc.initiatedBy }),
      );
      expect(call.played, label).toBe(true);
      expect(call.earliestStart, label).toBeCloseTo(4.0, 6);
      // Direct routing into sfxGain with zero wrapper GainNode on uncontended single call
      expect(call.wrapperGainToSfx, label).toBeNull();
      expect(
        call.filters.some((f) => f.connectionHistory.includes(sfxGain)),
        label,
      ).toBe(true);
      expect(call.peakIntoSfx, label).toBeGreaterThan(0);

      if (tc.expectedDuckRatio === null) {
        expect(ambienceGain.gain.events.length, label).toBe(0);
        expect(ambienceGain.gain.evaluateAt(4.2), label).toBeCloseTo(
          AUDIO_GAIN_DEFAULTS.ambience,
          6,
        );
      } else {
        expect(ambienceGain.gain.events.length, label).toBeGreaterThan(0);
        expect(ambienceGain.gain.evaluateAt(4.2), label).toBeCloseTo(
          AUDIO_GAIN_DEFAULTS.ambience * tc.expectedDuckRatio,
          6,
        );
      }

      finishAllSources([call]);
      expect(ctx.liveNodes.size, label).toBe(4);
      expect(ctx.runningSources.size, label).toBe(0);
      audio.dispose();
    }

    // 3b. Rapid same-key burst: cap-2 / 0.22s window / attenuation / single duck / post-window recovery
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const c1 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const duckAfterFirst = ambienceGain.gain.events.length;
      const c2 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const duckAfterSecond = ambienceGain.gain.events.length;
      const c3 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'player' }),
      );
      const c4 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'normal', initiatedBy: 'player' }),
      );

      expect([c1.played, c2.played, c3.played, c4.played]).toEqual([true, true, false, false]);
      expect(c3.nodes).toHaveLength(0);
      expect(c4.nodes).toHaveLength(0);

      const t1 = requireDefined(c1.earliestStart, 'cap2 t1');
      const t2 = requireDefined(c2.earliestStart, 'cap2 t2');
      expect(t1).toBeCloseTo(5.0, 6);
      expect(t2 - t1).toBeGreaterThanOrEqual(0.042 - 1e-6);
      expect(c1.wrapperGainToSfx).toBeNull();
      const g2 = requireDefined(c2.wrapperGainToSfx, 'c2 wrapper GainNode');
      expect(g2.gain.evaluateAt(t2)).toBeGreaterThan(0);
      expect(g2.gain.evaluateAt(t2)).toBeLessThan(1.0);
      expect(c2.peakIntoSfx).toBeLessThan(c1.peakIntoSfx);
      expect(duckAfterFirst).toBeGreaterThan(0);
      expect(duckAfterSecond).toBe(duckAfterFirst);

      // Still capped inside the 0.22s window
      ctx.advanceTime(0.15);
      const stillCapped = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'player' }),
      );
      expect(stillCapped.played).toBe(false);
      expect(stillCapped.nodes).toHaveLength(0);

      // Once outside the 0.22s window (5.044 + 0.22 = 5.264 < 5.30), recovers to uncontended unity gain
      ctx.advanceTime(0.15);
      const recovered = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'player' }),
      );
      expect(recovered.played).toBe(true);
      expect(recovered.earliestStart).toBeCloseTo(5.3, 6);
      expect(recovered.wrapperGainToSfx).toBeNull();

      finishAllSources([c1, c2, recovered]);
      expect(g2.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 3c. Live setReducedStimulus(true) cancels unstarted future encounter-start + boss-gong & prunes state
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const fGong = captureEventCall(ctx, () => audio.playCue('boss-gong', { delaySec: 0.4 }));
      const fStart1 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy', delaySec: 0.4 }),
      );
      const fStart2 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy', delaySec: 0.4 }),
      );
      expect(fGong.played).toBe(true);
      expect(fStart1.played).toBe(true);
      expect(fStart2.played).toBe(true);
      expect(
        audio.playEncounterStartSfx({ tier: 'normal', initiatedBy: 'player', delaySec: 0.4 }),
      ).toBe(false);
      const f1Wrapper = requireDefined(fStart1.wrapperGainToSfx, 'future fStart1 wrapper GainNode');
      const f2Wrapper = requireDefined(fStart2.wrapperGainToSfx, 'future fStart2 wrapper GainNode');

      audio.setReducedStimulus(true);
      expect(f1Wrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(f2Wrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 5);

      ctx.advanceTime(0.4);
      const freshStart = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const freshGong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      expect(freshStart.played).toBe(true);
      expect(freshGong.played).toBe(true);
      expect(freshStart.earliestStart).toBeCloseTo(2.4, 6);
      expect(freshStart.wrapperGainToSfx).toBeNull();
      expect(
        requireDefined(freshGong.earliestStart, 'freshGong start') -
          requireDefined(freshStart.earliestStart, 'freshStart start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishAllSources([freshStart, freshGong]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 3d. stopAllSfx() releases all active encounter-start/gong nodes & resets anti-stack + onset state
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const s1 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const s2 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      );
      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      expect(s1.played).toBe(true);
      expect(s2.played).toBe(true);
      expect(gong.played).toBe(true);
      expect(audio.playEncounterStartSfx({ tier: 'normal' })).toBe(false);
      const s2Wrapper = requireDefined(s2.wrapperGainToSfx, 's2 wrapper GainNode');

      audio.stopAllSfx();
      expect(s2Wrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      const postStopStart = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const postStopGong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      expect(postStopStart.played).toBe(true);
      expect(postStopGong.played).toBe(true);
      expect(postStopStart.earliestStart).toBeCloseTo(3.0, 6);
      expect(postStopStart.wrapperGainToSfx).toBeNull();
      expect(
        requireDefined(postStopGong.earliestStart, 'postStopGong start') -
          requireDefined(postStopStart.earliestStart, 'postStopStart start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishAllSources([postStopStart, postStopGong]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 3e. Mid-voice fault on contended encounter-start disconnects wrapper GainNode without consuming slots
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      expect(first.played).toBe(true);
      const liveAfterFirst = ctx.liveNodes.size;

      ctx.failOscillatorAfter = 1;
      const failed = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      expect(failed.played).toBe(false);
      expect(ctx.liveNodes.size).toBe(liveAfterFirst);

      // Retry succeeds with cross-cue stagger + attenuation, and cap-2 still has room for 2nd encounter-start
      const retry1 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const retry2 = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      );
      expect(retry1.played).toBe(true);
      expect(retry2.played).toBe(true);
      expect(retry1.wrapperGainToSfx).not.toBeNull();
      expect(
        requireDefined(retry1.earliestStart, 'retry1 start') -
          requireDefined(first.earliestStart, 'first start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(audio.playEncounterStartSfx({ tier: 'normal' })).toBe(false);

      finishAllSources([first, retry1, retry2]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('(4) coordinates same-tick boss-gong + encounter-start cleanly under steady-state reducedStimulus without envelope violations or leaks', () => {
    const soloNormalGongPeak = measureSoloPeak((a) => a.playCue('boss-gong'), {
      reducedStimulus: false,
      expectNoWrapperGain: false,
    });
    const soloCalmGongPeak = measureSoloPeak((a) => a.playCue('boss-gong'), {
      reducedStimulus: true,
      expectNoWrapperGain: false,
    });
    const soloNormalStartPeak = measureSoloPeak(
      (a) => a.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      { reducedStimulus: false },
    );
    const soloCalmStartPeak = measureSoloPeak(
      (a) => a.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      { reducedStimulus: true },
    );
    const soloCalmEliteStartPeak = measureSoloPeak(
      (a) => a.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      { reducedStimulus: true },
    );

    // Calm steady-state lowers solo peaks compared to normal mode
    expect(soloCalmGongPeak).toBeLessThan(soloNormalGongPeak);
    expect(soloCalmStartPeak).toBeLessThan(soloNormalStartPeak);

    // Forward order under steady-state reducedStimulus: boss-gong -> encounter-start(boss, enemy)
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audio.unlock()).toBe(true);
      expect(audio.isReducedStimulus()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));
      const duckAfterGong = ambienceGain.gain.events.length;
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );

      expect(gong.played).toBe(true);
      expect(start.played).toBe(true);
      const tGong = requireDefined(gong.earliestStart, 'calm forward tGong');
      const tStart = requireDefined(start.earliestStart, 'calm forward tStart');
      expect(tGong).toBeCloseTo(4.0, 6);
      expect(tStart - tGong).toBeGreaterThanOrEqual(0.02 - 1e-6);

      const startWrapper = requireDefined(
        start.wrapperGainToSfx,
        'calm forward encounter-start wrapper GainNode',
      );
      expect(startWrapper.gain.evaluateAt(tStart)).toBeGreaterThan(0);
      expect(startWrapper.gain.evaluateAt(tStart)).toBeLessThan(1.0);
      expect(start.peakIntoSfx).toBeGreaterThan(0);
      expect(start.peakIntoSfx).toBeLessThan(soloCalmStartPeak * 0.85);
      // Single ambience duck only
      expect(duckAfterGong).toBeGreaterThan(0);
      expect(ambienceGain.gain.events.length).toBe(duckAfterGong);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );
      // Verify all lowpass filter frequencies stay strictly calm-clamped and finite/positive
      for (const f of [...gong.filters, ...start.filters]) {
        const freqAtStart = f.frequency.evaluateAt(tStart);
        expect(Number.isFinite(freqAtStart)).toBe(true);
        expect(freqAtStart).toBeGreaterThan(20);
        if (f.type === 'lowpass') {
          expect(freqAtStart).toBeLessThan(1600);
        }
      }

      finishAllSources([gong, start]);
      expect(startWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order under steady-state reducedStimulus: encounter-start(boss, enemy) -> boss-gong
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'boss', initiatedBy: 'enemy' }),
      );
      const duckAfterStart = ambienceGain.gain.events.length;
      const gong = captureEventCall(ctx, () => audio.playCue('boss-gong'));

      expect(start.played).toBe(true);
      expect(gong.played).toBe(true);
      const tStart = requireDefined(start.earliestStart, 'calm reverse tStart');
      const tGong = requireDefined(gong.earliestStart, 'calm reverse tGong');
      expect(tStart).toBeCloseTo(4.0, 6);
      expect(start.wrapperGainToSfx).toBeNull();
      expect(tGong - tStart).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(gong.peakIntoSfx).toBeGreaterThan(0);
      expect(gong.peakIntoSfx).toBeLessThan(soloCalmGongPeak * 0.85);
      expect(duckAfterStart).toBeGreaterThan(0);
      expect(ambienceGain.gain.events.length).toBe(duckAfterStart);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([start, gong]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Steady-state reducedStimulus chase vault-alarm -> elite enemy encounter-start also coordinates cleanly
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'chase' }));
      const duckAfterAlarm = ambienceGain.gain.events.length;
      const start = captureEventCall(ctx, () =>
        audio.playEncounterStartSfx({ tier: 'elite', initiatedBy: 'enemy' }),
      );

      expect(alarm.played).toBe(true);
      expect(start.played).toBe(true);
      const tAlarm = requireDefined(alarm.earliestStart, 'calm chase tAlarm');
      const tStart = requireDefined(start.earliestStart, 'calm chase tStart');
      expect(tStart - tAlarm).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(start.wrapperGainToSfx).not.toBeNull();
      expect(start.peakIntoSfx).toBeLessThan(soloCalmEliteStartPeak * 0.85);
      expect(ambienceGain.gain.events.length).toBe(duckAfterAlarm);

      finishAllSources([alarm, start]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });
});
