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
  readonly oscillators: readonly MockOscillatorNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly earliestStart: number | null;
  readonly wrapperGainToSfx: MockGainNode | null;
  readonly peakIntoSfx: number;
  readonly duckEventsAdded: number;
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
  const { sfxGain, ambienceGain } = ctx.getBusNodes();
  const baseNodes = ctx.allNodes.length;
  const baseGains = ctx.gains.length;
  const baseOscs = ctx.oscillators.length;
  const baseBufs = ctx.bufferSources.length;
  const baseDuckEvents = ambienceGain.gain.events.length;

  const played = invoke();

  const nodes = ctx.allNodes.slice(baseNodes);
  const gains = ctx.gains.slice(baseGains);
  const oscillators = ctx.oscillators.slice(baseOscs);
  const sources: MockScheduledSource[] = [
    ...oscillators,
    ...ctx.bufferSources.slice(baseBufs),
  ];
  const earliestStart =
    sources.length > 0
      ? Math.min(...sources.map((s) => requireDefined(s.startTime, 'source startTime')))
      : null;
  const wrapperGainToSfx =
    gains.find((g) => g.connectionHistory.includes(sfxGain)) ?? null;
  const peakIntoSfx = measurePeakIntoSfx(sources, sfxGain);
  const duckEventsAdded = ambienceGain.gain.events.length - baseDuckEvents;

  return {
    played,
    nodes,
    gains,
    oscillators,
    sources,
    earliestStart,
    wrapperGainToSfx,
    peakIntoSfx,
    duckEventsAdded,
  };
}

function firstOscillatorInitialHz(call: CapturedCall): number {
  const osc = requireDefined(call.oscillators[0], 'first oscillator');
  const firstSet = osc.frequency.events.find((ev) => ev.kind === 'setValueAtTime');
  return firstSet?.value ?? osc.frequency.evaluateAt(osc.startTime ?? 0);
}

function maxScheduledGainPeak(call: CapturedCall): number {
  let maxVal = 0;
  for (const g of call.gains) {
    for (const ev of g.gain.events) {
      if (ev.value !== null && ev.value > maxVal) {
        maxVal = ev.value;
      }
    }
  }
  return maxVal;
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
): { readonly peak: number; readonly maxGain: number; readonly firstOscHz: number } {
  const { ctx, audio } = createUnlockedAudio(initialTimeSec);
  const solo = captureCall(ctx, () => invoke(audio));
  expect(solo.played).toBe(true);
  expect(solo.earliestStart).toBeCloseTo(initialTimeSec, 6);
  const peak = solo.peakIntoSfx;
  const maxGain = maxScheduledGainPeak(solo);
  const firstOscHz = firstOscillatorInitialHz(solo);
  audio.dispose();
  return { peak, maxGain, firstOscHz };
}

// =============================================================================
// R29-4 Regression Suite — Post-Stagger Cap Recount in Anti-Stack Planners
// =============================================================================

describe('R29-4 — planCueAntiStack post-stagger cap recount & overlap attenuation', () => {
  it('blocks paired-staggered unlock-chime from penetrating cap=2 after bind-success', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);

    // Anchor bind-success at t=2.00; saturate unlock-chime cap=2 at t=2.26 and t=2.32.
    const bind = captureCall(ctx, () => audio.playCue('bind-success'));
    const chime1 = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.26 }));
    const chime2 = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.32 }));

    expect(bind.played).toBe(true);
    expect(bind.earliestStart).toBeCloseTo(2.0, 6);
    expect(chime1.played).toBe(true);
    expect(chime1.earliestStart).toBeCloseTo(2.26, 6);
    expect(chime2.played).toBe(true);
    expect(chime2.earliestStart).toBeCloseTo(2.32, 6);

    // Third unlock-chime requested at t=2.00 (outside 0.22s of t=2.26 -> pre-stagger total=0),
    // pushed by bind-success paired stagger + same-cue stagger to t=2.38 where both t=2.26 & t=2.32
    // lie within capWindowSec=0.22 -> effTotalInWindow=2 >= cap(2) -> must be rejected cleanly.
    const chime3 = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0 }));

    expect(chime3.played).toBe(false);
    expect(chime3.nodes).toHaveLength(0);
    expect(chime3.sources).toHaveLength(0);
    expect(chime3.duckEventsAdded).toBe(0);

    // Rejected call must not pollute anti-stack state; a later call outside the window succeeds at unity.
    ctx.advanceTime(1.0);
    const later = captureCall(ctx, () => audio.playCue('unlock-chime'));
    expect(later.played).toBe(true);
    expect(later.earliestStart).toBeCloseTo(3.0, 6);

    audio.dispose();
  });

  it('blocks paired-staggered bind-success from penetrating cap=2 after unlock-chime', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);

    const chime = captureCall(ctx, () => audio.playCue('unlock-chime'));
    const bind1 = captureCall(ctx, () => audio.playCue('bind-success', { delaySec: 0.26 }));
    const bind2 = captureCall(ctx, () => audio.playCue('bind-success', { delaySec: 0.33 }));

    expect(chime.played).toBe(true);
    expect(bind1.played).toBe(true);
    expect(bind1.earliestStart).toBeCloseTo(2.26, 6);
    expect(bind2.played).toBe(true);
    expect(bind2.earliestStart).toBeCloseTo(2.33, 6);

    // Pre-stagger at t=2.00 sees 0 bind-success in 0.22s; paired + same-cue stagger pushes to t=2.395
    // where both t=2.26 and t=2.33 are within 0.22s -> must be blocked with 0 nodes and 0 duck.
    const bind3 = captureCall(ctx, () => audio.playCue('bind-success', { delaySec: 0 }));

    expect(bind3.played).toBe(false);
    expect(bind3.nodes).toHaveLength(0);
    expect(bind3.sources).toHaveLength(0);
    expect(bind3.duckEventsAdded).toBe(0);

    audio.dispose();
  });

  it('attenuates, micro-detunes, and suppresses duplicate duck on 2nd paired-staggered unlock-chime (overlapIdx=1, not 0)', () => {
    const baseline = measureSoloBaseline((audio) => audio.playCue('unlock-chime'), 2.0);

    const { ctx, audio } = createUnlockedAudio(2.0);

    // Place bind-success at t=2.00 and unlock-chime #1 at t=2.45 (uncontended).
    const bind = captureCall(ctx, () => audio.playCue('bind-success'));
    const chime1 = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.45 }));

    expect(bind.played).toBe(true);
    expect(chime1.played).toBe(true);
    expect(chime1.earliestStart).toBeCloseTo(2.45, 6);
    expect(chime1.peakIntoSfx).toBeCloseTo(baseline.peak, 5);
    expect(firstOscillatorInitialHz(chime1)).toBeCloseTo(baseline.firstOscHz, 4);
    expect(chime1.duckEventsAdded).toBeGreaterThan(0);

    // Request unlock-chime #2 at t=2.22:
    // - Pre-stagger distance to chime #1 (2.45) is 0.23 >= 0.22 -> pre-stagger totalInWindow=0.
    // - Distance to bind-success (2.00) is 0.22 < 0.25 -> paired stagger pushes effectiveSec to 2.26.
    // - At effectiveSec=2.26: distance to chime #1 (2.45) is 0.19 < 0.22 (capWindowSec) -> effTotalInWindow=1,
    //   while 0.19 >= 0.18 (ACCENT_COORDINATION_WINDOW_SEC) so burstScale=1.0 does not mask cueGainScale!
    // - Expected: overlapIdx=1 -> cueGainScale=0.64 * 0.85 (bindStaggered) = 0.544 (NOT 1.0 * 0.85 = 0.85),
    //   detuneRatio=1.014 (NOT 1.0), and shouldDuck=false (0 new duck events).
    const chime2 = captureCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.22 }));

    expect(chime2.played).toBe(true);
    expect(chime2.earliestStart).toBeCloseTo(2.26, 6);
    const gainRatio = chime2.peakIntoSfx / baseline.peak;
    expect(gainRatio).toBeCloseTo(0.64 * 0.85, 2);
    expect(gainRatio).toBeLessThan(0.65);
    expect(firstOscillatorInitialHz(chime2) / baseline.firstOscHz).toBeCloseTo(1.014, 4);
    expect(chime2.duckEventsAdded).toBe(0);

    audio.dispose();
  });

  it('enforces post-stagger same-element cap (maxVoicesInWindow=3) on hit-heavy while still allowing a distinct element with overlap attenuation', () => {
    const waterSolo = measureSoloBaseline(
      (audio) => audio.playCue('hit-heavy', { element: 'water' }),
      2.0,
    );

    const { ctx, audio } = createUnlockedAudio(2.0);

    // Saturate fire same-element cap (maxVoicesInWindow=3, capWindowSec=0.18) at req=2.20.
    for (let i = 0; i < 3; i++) {
      const fireHit = captureCall(ctx, () =>
        audio.playCue('hit-heavy', { element: 'fire', delaySec: 0.2 }),
      );
      expect(fireHit.played).toBe(true);
    }

    // Place non-accent cross-cue onsets at 2.00 and 2.022 so a delay=0 hit-heavy steps to 2.044
    // (pre-stagger |2.00 - 2.20| = 0.20 >= 0.18 -> total=0; post-stagger |2.044 - 2.20| = 0.156 < 0.18).
    expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.022 })).toBe(true);

    // 4th fire hit-heavy: effSameElementInWindow=3 >= 3 (while effTotalInWindow=3 < 5) -> blocked!
    const fire4 = captureCall(ctx, () =>
      audio.playCue('hit-heavy', { element: 'fire', delaySec: 0 }),
    );
    expect(fire4.played).toBe(false);
    expect(fire4.nodes).toHaveLength(0);
    expect(fire4.sources).toHaveLength(0);

    // Distinct element (water) at the exact same slot: effSameElementInWindow=0 < 3 and effTotalInWindow=3 < 5 -> allowed!
    // Must receive overlapCount=3 detuneRatio=1.021 (not 1.0) and overlap attenuation.
    const waterHit = captureCall(ctx, () =>
      audio.playCue('hit-heavy', { element: 'water', delaySec: 0 }),
    );
    expect(waterHit.played).toBe(true);
    expect(waterHit.earliestStart).toBeCloseTo(2.044, 6);
    expect(firstOscillatorInitialHz(waterHit) / waterSolo.firstOscHz).toBeCloseTo(1.021, 4);
    expect(waterHit.peakIntoSfx / waterSolo.peak).toBeLessThanOrEqual(0.5);

    audio.dispose();
  });

  it('enforces post-stagger distinct-element cap (maxDistinctElementVoicesInWindow=5) on hit-heavy even for an unused element key', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);

    const fiveElements = ['metal', 'wood', 'water', 'fire', 'earth'] as const;
    for (const element of fiveElements) {
      const hit = captureCall(ctx, () =>
        audio.playCue('hit-heavy', { element, delaySec: 0.2 }),
      );
      expect(hit.played, element).toBe(true);
    }

    expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.022 })).toBe(true);

    // 6th hit-heavy uses elementKey='none' (effSameElementInWindow=0 < 3), yet effTotalInWindow=5 >= 5
    // after cross-cue stagger to t=2.044 -> must be blocked by maxDistinctElementVoicesInWindow!
    const sixth = captureCall(ctx, () => audio.playCue('hit-heavy', { delaySec: 0 }));
    expect(sixth.played).toBe(false);
    expect(sixth.nodes).toHaveLength(0);
    expect(sixth.sources).toHaveLength(0);

    audio.dispose();
  });

  it('attenuates non-accent cue (unit-swap) on post-stagger overlap and preserves Math.max when staggering out of initial overlap', () => {
    const solo = measureSoloBaseline((audio) => audio.playCue('unit-swap'), 2.0);

    // Case 1: stagger INTO cap window (totalInWindow=0 -> effTotalInWindow=1 -> overlapCount=1 -> 0.72 & 1.014).
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      const swap1 = captureCall(ctx, () => audio.playCue('unit-swap', { delaySec: 0.23 }));
      expect(swap1.played).toBe(true);
      expect(swap1.peakIntoSfx).toBeCloseTo(solo.peak, 5);

      expect(audio.playCue('weakness-add', { delaySec: 0 })).toBe(true);
      const swap2 = captureCall(ctx, () => audio.playCue('unit-swap', { delaySec: 0 }));
      expect(swap2.played).toBe(true);
      expect(swap2.earliestStart).toBeCloseTo(2.022, 6);
      expect(maxScheduledGainPeak(swap2) / solo.maxGain).toBeCloseTo(0.72, 6);
      expect(swap2.peakIntoSfx / solo.peak).toBeLessThan(0.76);
      expect(firstOscillatorInitialHz(swap2) / solo.firstOscHz).toBeCloseTo(1.014, 4);
      audio.dispose();
    }

    // Case 2: stagger OUT OF initial cap window (totalInWindow=1, effTotalInWindow=0 -> Math.max(1, 0)=1 -> still 0.72 & 1.014).
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      const swap1 = captureCall(ctx, () => audio.playCue('unit-swap', { delaySec: 0 }));
      expect(swap1.played).toBe(true);

      expect(audio.playCue('weakness-add', { delaySec: 0.21 })).toBe(true);
      const swap2 = captureCall(ctx, () => audio.playCue('unit-swap', { delaySec: 0.21 }));
      expect(swap2.played).toBe(true);
      expect(swap2.earliestStart).toBeCloseTo(2.232, 6);
      expect(maxScheduledGainPeak(swap2) / solo.maxGain).toBeCloseTo(0.72, 6);
      expect(swap2.peakIntoSfx / solo.peak).toBeLessThan(0.76);
      expect(firstOscillatorInitialHz(swap2) / solo.firstOscHz).toBeCloseTo(1.014, 4);
      audio.dispose();
    }
  });
});

describe('R29-4 — planEventVoiceAntiStack post-stagger cap recount, attenuation & duck dedupe', () => {
  it('blocks cross-cue staggered shield-gain from penetrating cap=3 (spaced un-staggered cluster)', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);

    // Saturate shield-gain cap=3 (capWindowSec=0.14, collisionWindowSec=0.042) with 3 spaced voices.
    const s1 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0.155 }));
    const s2 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0.198 }));
    const s3 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0.241 }));

    expect(s1.played).toBe(true);
    expect(s1.earliestStart).toBeCloseTo(2.155, 6);
    expect(s2.played).toBe(true);
    expect(s2.earliestStart).toBeCloseTo(2.198, 6);
    expect(s3.played).toBe(true);
    expect(s3.earliestStart).toBeCloseTo(2.241, 6);

    // Chain 5 non-accent combat onsets at 2.000, 2.022, 2.044, 2.068, 2.089 so a delay=0 shield-gain
    // steps forward 5 * 0.022 = 0.110s to effectiveSec=2.110.
    // Pre-stagger at 2.000: |2.000 - 2.155| = 0.155 >= 0.14 -> totalInWindow=0.
    // Post-stagger at 2.110: all 3 voices (2.155, 2.198, 2.241) lie within 0.131 < 0.14 -> effTotalInWindow=3 >= 3!
    expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.022 })).toBe(true);
    expect(audio.playCue('unit-swap', { delaySec: 0.044 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.068 })).toBe(true);
    expect(audio.playCue('unit-swap', { delaySec: 0.089 })).toBe(true);

    const s4 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0 }));

    expect(s4.played).toBe(false);
    expect(s4.nodes).toHaveLength(0);
    expect(s4.sources).toHaveLength(0);

    // Rejected call must leave state clean for a future uncontended shield-gain.
    ctx.advanceTime(1.0);
    const later = captureCall(ctx, () => audio.playShieldGainSfx());
    expect(later.played).toBe(true);
    expect(later.earliestStart).toBeCloseTo(3.0, 6);
    expect(later.wrapperGainToSfx).toBeNull();

    audio.dispose();
  });

  it('blocks cross-cue staggered shield-gain from penetrating cap=3 (single blocker into same-beat requested cluster)', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);

    for (let i = 0; i < 3; i++) {
      expect(audio.playShieldGainSfx({ delaySec: 0.15 })).toBe(true);
    }

    // One cross-cue onset at 2.00 pushes delay=0 shield-gain (pre-stagger |2.00 - 2.15|=0.15 >= 0.14)
    // to 2.022 where |2.022 - 2.15| = 0.128 < 0.14 for all 3 entries -> effTotalInWindow=3 >= 3!
    expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);

    const s4 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0 }));
    expect(s4.played).toBe(false);
    expect(s4.nodes).toHaveLength(0);
    expect(s4.sources).toHaveLength(0);

    audio.dispose();
  });

  it('applies real overlapGainScales[1]=0.72 attenuation on 2nd cross-cue staggered shield-gain without burst-limiter masking', () => {
    const solo = measureSoloBaseline((audio) => audio.playShieldGainSfx(), 2.0);

    const { ctx, audio } = createUnlockedAudio(2.0);

    // Push shield-gain #1 from requestedSec=2.145 to scheduledSec=2.211 via 3 non-accent cross-cue onsets
    // so its combatLimiter accent sits at 2.211 (>= 0.18s away from 2.022 -> burstScale=1.0),
    // while its requestedSec=2.145 sits inside capWindowSec=0.14 of effectiveSec=2.022 (|2.022 - 2.145|=0.123 < 0.14).
    expect(audio.playCue('unit-swap', { delaySec: 0.145 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.167 })).toBe(true);
    expect(audio.playCue('unit-swap', { delaySec: 0.189 })).toBe(true);

    const s1 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0.145 }));
    expect(s1.played).toBe(true);
    expect(s1.earliestStart).toBeCloseTo(2.211, 6);
    expect(s1.wrapperGainToSfx).toBeNull();
    expect(s1.peakIntoSfx).toBeCloseTo(solo.peak, 5);

    // Add non-accent cross-cue onset at t=2.00; request shield-gain #2 at t=2.00:
    // - Pre-stagger at 2.00: |2.00 - 2.145|=0.145 >= 0.14 -> totalInWindow=0.
    // - Post-stagger at 2.022: |2.022 - 2.145|=0.123 < 0.14 -> effTotalInWindow=1 -> overlapGainScales[1]=0.72!
    // - Combat limiter at 2.00 & 2.022: |2.022 - 2.211|=0.189 >= 0.18 -> burstScale=1.0.
    expect(audio.playCue('weakness-add', { delaySec: 0 })).toBe(true);

    const s2 = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0 }));
    expect(s2.played).toBe(true);
    expect(s2.earliestStart).toBeCloseTo(2.022, 6);
    expect(s2.wrapperGainToSfx).not.toBeNull();
    expect(requireDefined(s2.wrapperGainToSfx, 'wrapperGainToSfx').gain.evaluateAt(2.022)).toBeCloseTo(
      0.72,
      6,
    );
    expect(s2.peakIntoSfx / solo.peak).toBeCloseTo(0.72, 2);

    audio.dispose();
  });

  it('attenuates 2nd cross-cue staggered vault-alarm to 0.64, suppresses duplicate ambience duck, and enforces cap=2', () => {
    const solo = measureSoloBaseline((audio) => audio.playVaultAlarmSfx({ kind: 'plunder' }), 2.0);

    // Part A: 2nd staggered voice enters capWindowSec=0.22 while staying outside ACCENT_COORDINATION_WINDOW_SEC=0.18.
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      const { ambienceGain } = ctx.getBusNodes();

      const alarm1 = captureCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.23 }),
      );
      expect(alarm1.played).toBe(true);
      expect(alarm1.earliestStart).toBeCloseTo(2.23, 6);
      expect(alarm1.wrapperGainToSfx).toBeNull();
      expect(alarm1.duckEventsAdded).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(2.43)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);

      // Requested at 2.00 (|2.00 - 2.23|=0.23 >= 0.22 -> pre-stagger total=0), staggered to 2.022
      // (|2.022 - 2.23|=0.208 < 0.22 -> effTotal=1, >= 0.18 -> burstScale=1.0).
      // Must attenuate via wrapper GainNode to 0.64 and suppress duplicate duck via hasSameKeyEqualOrDeeperDuck!
      const alarm2 = captureCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0 }),
      );
      expect(alarm2.played).toBe(true);
      expect(alarm2.earliestStart).toBeCloseTo(2.022, 6);
      expect(alarm2.wrapperGainToSfx).not.toBeNull();
      expect(
        requireDefined(alarm2.wrapperGainToSfx, 'wrapperGainToSfx').gain.evaluateAt(2.022),
      ).toBeCloseTo(0.64, 6);
      expect(alarm2.peakIntoSfx / solo.peak).toBeCloseTo(0.64, 2);
      expect(alarm2.duckEventsAdded).toBe(0);

      audio.dispose();
    }

    // Part B: 3rd staggered voice into cap=2 vault-alarm cluster is blocked (0 nodes, 0 duck).
    {
      const { ctx, audio } = createUnlockedAudio(2.0);

      expect(audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.23 })).toBe(true);
      expect(audio.playVaultAlarmSfx({ kind: 'chase', delaySec: 0.23 })).toBe(true);
      expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);

      const alarm3 = captureCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0 }),
      );
      expect(alarm3.played).toBe(false);
      expect(alarm3.nodes).toHaveLength(0);
      expect(alarm3.sources).toHaveLength(0);
      expect(alarm3.duckEventsAdded).toBe(0);

      audio.dispose();
    }
  });

  it('keeps post-stagger boundary voices just outside capWindowSec unblocked and unattenuated', () => {
    const soloShield = measureSoloBaseline((audio) => audio.playShieldGainSfx(), 2.0);
    const soloSwap = measureSoloBaseline((audio) => audio.playCue('unit-swap'), 2.0);

    // Event voice boundary: 3 shield-gain voices at 2.17, 2.215, 2.26; cross-cue onset at 2.00 pushes 4th voice
    // to 2.022 where |2.022 - 2.17|=0.148 >= 0.14 (capWindowSec) -> effTotalInWindow=0 -> allowed!
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playShieldGainSfx({ delaySec: 0.17 })).toBe(true);
      expect(audio.playShieldGainSfx({ delaySec: 0.215 })).toBe(true);
      expect(audio.playShieldGainSfx({ delaySec: 0.26 })).toBe(true);
      expect(audio.playCue('unit-swap', { delaySec: 0 })).toBe(true);

      const fourth = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 0 }));
      expect(fourth.played).toBe(true);
      expect(fourth.earliestStart).toBeCloseTo(2.022, 6);
      expect(fourth.peakIntoSfx).toBeGreaterThan(0);
      expect(fourth.peakIntoSfx).toBeLessThan(soloShield.peak);
      audio.dispose();
    }

    // Cue voice boundary: unit-swap at 2.25; weakness-add at 2.00 pushes 2nd unit-swap to 2.022 where
    // |2.022 - 2.25|=0.228 >= 0.22 (capWindowSec) -> effTotalInWindow=0 -> stays exact unity 1.0 gain & detune!
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playCue('unit-swap', { delaySec: 0.25 })).toBe(true);
      expect(audio.playCue('weakness-add', { delaySec: 0 })).toBe(true);

      const second = captureCall(ctx, () => audio.playCue('unit-swap', { delaySec: 0 }));
      expect(second.played).toBe(true);
      expect(second.earliestStart).toBeCloseTo(2.022, 6);
      expect(maxScheduledGainPeak(second) / soloSwap.maxGain).toBeCloseTo(1.0, 6);
      expect(second.peakIntoSfx).toBeCloseTo(soloSwap.peak, 5);
      expect(firstOscillatorInitialHz(second) / soloSwap.firstOscHz).toBeCloseTo(1.0, 6);
      audio.dispose();
    }
  });
});
