import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';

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
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly earliestStart: number | null;
  readonly peakIntoSfx: number;
  readonly maxScheduledGain: number;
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

function captureCall(ctx: MockAudioContext, invoke: () => boolean): CapturedCall {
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
  const peakIntoSfx = measurePeakIntoSfx(sources, sfxGain);
  const maxScheduledGain = maxScheduledGainPeak(gains);

  return {
    played,
    gains,
    sources,
    earliestStart,
    peakIntoSfx,
    maxScheduledGain,
  };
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
): { readonly peak: number; readonly maxGain: number } {
  const { ctx, audio } = createUnlockedAudio(initialTimeSec);
  const solo = captureCall(ctx, () => invoke(audio));
  expect(solo.played).toBe(true);
  expect(solo.earliestStart).toBeCloseTo(initialTimeSec, 6);
  const peak = solo.peakIntoSfx;
  const maxGain = solo.maxScheduledGain;
  audio.dispose();
  return { peak, maxGain };
}

/** Exact CombatBurstLimiter single-accent scale: 1 / sqrt(1 + 1 * 1.65) ~= 0.614295. */
const ONE_ACCENT_BURST_SCALE = 1 / Math.sqrt(1 + 1.65);
/** Exact CombatBurstLimiter two-accent scale: 1 / sqrt(1 + 2 * 1.65) ~= 0.482243. */
const TWO_ACCENT_BURST_SCALE = 1 / Math.sqrt(1 + 2 * 1.65);

// =============================================================================
// R33-4 Regression Suite — Pre-Stagger Combat Accent Burst Attenuation in planCueAntiStack
// =============================================================================

describe('R33-4 — planCueAntiStack pre-stagger combatLimiter.getAccentGainScale symmetry', () => {
  const crossCueCases: ReadonlyArray<{
    readonly label: string;
    readonly invokeSolo: (audio: NightcodexAudio) => boolean;
    readonly invokeAtDelay: (audio: NightcodexAudio, delaySec: number) => boolean;
  }> = [
    {
      label: 'shield-break',
      invokeSolo: (audio) => audio.playCue('shield-break'),
      invokeAtDelay: (audio, delaySec) => audio.playCue('shield-break', { delaySec }),
    },
    {
      label: 'unit-defeat',
      invokeSolo: (audio) => audio.playCue('unit-defeat'),
      invokeAtDelay: (audio, delaySec) => audio.playCue('unit-defeat', { delaySec }),
    },
    {
      label: 'hit-crit',
      invokeSolo: (audio) => audio.playCue('hit-crit'),
      invokeAtDelay: (audio, delaySec) => audio.playCue('hit-crit', { delaySec }),
    },
    {
      label: 'level-up',
      invokeSolo: (audio) => audio.playLevelUpCue(),
      invokeAtDelay: (audio, delaySec) => audio.playLevelUpCue(delaySec),
    },
  ];

  for (const testCase of crossCueCases) {
    it(`preserves pre-stagger burst attenuation (~0.614x, not 1.0x) when cross-cue stagger pushes ${testCase.label} past the 0.18s accent window`, () => {
      const solo = measureSoloBaseline(testCase.invokeSolo, 2.0);
      const { ctx, audio } = createUnlockedAudio(2.0);

      // Anchor a sustained combat accent at t=2.00s.
      const gong = captureCall(ctx, () => audio.playCue('boss-gong'));
      expect(gong.played).toBe(true);
      expect(gong.earliestStart).toBeCloseTo(2.0, 6);

      // Occupy the t=2.17s onset slot with a non-accent cue (registersCombatAccent=false)
      // so the target cue requested at t=2.17s (inside 0.18s of boss-gong) is cross-cue
      // micro-staggered +22ms to effectiveSec=2.192s (outside 0.18s of boss-gong).
      const weakness = captureCall(ctx, () => audio.playCue('weakness-add', { delaySec: 0.17 }));
      expect(weakness.played).toBe(true);
      expect(weakness.earliestStart).toBeCloseTo(2.17, 6);

      const staggered = captureCall(ctx, () => testCase.invokeAtDelay(audio, 0.17));
      expect(staggered.played).toBe(true);
      expect(staggered.earliestStart).toBeCloseTo(2.192, 6);

      const peakRatio = staggered.peakIntoSfx / solo.peak;
      const maxGainRatio = staggered.maxScheduledGain / solo.maxGain;
      // Exact envelope peak scales strictly linearly with gainScale; composite peakIntoSfx
      // includes overlapping exponential tails decaying to the fixed MIN_EXP_GAIN (0.0001) floor.
      expect(maxGainRatio).toBeCloseTo(ONE_ACCENT_BURST_SCALE, 5);
      expect(peakRatio).toBeCloseTo(ONE_ACCENT_BURST_SCALE, 1);
      expect(peakRatio).toBeGreaterThan(0.58);
      expect(peakRatio).toBeLessThan(0.68);

      audio.dispose();
    });
  }

  it('preserves pre-stagger two-accent burst attenuation when same-cue stagger pushes hit-heavy past the 0.18s boundary', () => {
    const solo = measureSoloBaseline((audio) => audio.playCue('hit-heavy'), 2.0);
    const { ctx, audio } = createUnlockedAudio(2.0);

    // Accent #1 at t=2.00s, accent #2 (hit-heavy #1) at t=2.15s.
    expect(audio.playCue('boss-gong')).toBe(true);
    const hit1 = captureCall(ctx, () => audio.playCue('hit-heavy', { delaySec: 0.15 }));
    expect(hit1.played).toBe(true);
    expect(hit1.earliestStart).toBeCloseTo(2.15, 6);

    // hit-heavy #2 requested at t=2.17s sees BOTH boss-gong (2.00) & hit-heavy #1 (2.15) within 0.18s,
    // then same-cue stagger (+50ms) pushes effectiveSec to 2.22s where only hit-heavy #1 is within 0.18s.
    // Expected gainScale: min(cueGainScale=0.72, pre-stagger 2-accent burstScale~=0.4822) ~= 0.4822 (NOT 0.6143).
    const hit2 = captureCall(ctx, () => audio.playCue('hit-heavy', { delaySec: 0.17 }));
    expect(hit2.played).toBe(true);
    expect(hit2.earliestStart).toBeCloseTo(2.22, 6);

    const peakRatio = hit2.peakIntoSfx / solo.peak;
    const maxGainRatio = hit2.maxScheduledGain / solo.maxGain;
    expect(maxGainRatio).toBeCloseTo(TWO_ACCENT_BURST_SCALE, 5);
    expect(peakRatio).toBeCloseTo(TWO_ACCENT_BURST_SCALE, 2);
    expect(peakRatio).toBeLessThan(0.55);

    audio.dispose();
  });

  it('keeps solo cues and cues staggered outside any combat accent window at full 1.0x unity', () => {
    for (const testCase of crossCueCases) {
      const solo = measureSoloBaseline(testCase.invokeSolo, 2.0);

      // Pure solo cue without prior combat accents stays at exact unity.
      {
        const { ctx, audio } = createUnlockedAudio(2.0);
        const call = captureCall(ctx, () => testCase.invokeAtDelay(audio, 0.17));
        expect(call.played).toBe(true);
        expect(call.earliestStart).toBeCloseTo(2.17, 6);
        expect(call.peakIntoSfx / solo.peak).toBeCloseTo(1.0, 5);
        expect(call.maxScheduledGain / solo.maxGain).toBeCloseTo(1.0, 5);
        audio.dispose();
      }

      // Cross-cue stagger triggered by non-accent weakness-add when boss-gong is already >0.18s away
      // (both scheduledSec=2.19s and effectiveSec=2.212s outside 0.18s) stays at exact 1.0x unity.
      {
        const { ctx, audio } = createUnlockedAudio(2.0);
        expect(audio.playCue('boss-gong')).toBe(true);
        const weakness = captureCall(ctx, () => audio.playCue('weakness-add', { delaySec: 0.19 }));
        expect(weakness.played).toBe(true);
        expect(weakness.earliestStart).toBeCloseTo(2.19, 6);

        const staggeredOutside = captureCall(ctx, () => testCase.invokeAtDelay(audio, 0.19));
        expect(staggeredOutside.played).toBe(true);
        expect(staggeredOutside.earliestStart).toBeCloseTo(2.212, 6);
        expect(staggeredOutside.peakIntoSfx / solo.peak).toBeCloseTo(1.0, 5);
        expect(staggeredOutside.maxScheduledGain / solo.maxGain).toBeCloseTo(1.0, 5);
        audio.dispose();
      }
    }
  });

  it('keeps post-stagger attenuation when a cue starts outside 0.18s and cross-cue stagger pushes it into a later accent window', () => {
    const solo = measureSoloBaseline((audio) => audio.playCue('shield-break'), 2.0);
    const { ctx, audio } = createUnlockedAudio(2.0);

    // Future boss-gong scheduled at t=2.37s; weakness-add at t=2.17s.
    expect(audio.playCue('boss-gong', { delaySec: 0.37 })).toBe(true);
    expect(audio.playCue('weakness-add', { delaySec: 0.17 })).toBe(true);

    // shield-break requested at t=2.17s is 0.20s before boss-gong (pre-stagger=1.0),
    // staggered +22ms to t=2.192s which is 0.178s < 0.18s before boss-gong (post-stagger~=0.6143).
    const staggeredInto = captureCall(ctx, () => audio.playCue('shield-break', { delaySec: 0.17 }));
    expect(staggeredInto.played).toBe(true);
    expect(staggeredInto.earliestStart).toBeCloseTo(2.192, 6);
    expect(staggeredInto.maxScheduledGain / solo.maxGain).toBeCloseTo(ONE_ACCENT_BURST_SCALE, 5);
    expect(staggeredInto.peakIntoSfx / solo.peak).toBeCloseTo(ONE_ACCENT_BURST_SCALE, 2);

    audio.dispose();
  });

  it('preserves paired bind-success staggered behavior unchanged after unlock-chime', () => {
    const bindSolo = measureSoloBaseline((audio) => audio.playCue('bind-success'), 2.0);

    // Case 1: bind-success requested at t=2.00s (within 0.18s of unlock-chime at t=2.00s),
    // paired stagger jumps effectiveSec to 2.26s -> ONE_ACCENT_BURST_SCALE * 0.85.
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playCue('unlock-chime')).toBe(true);
      const bind = captureCall(ctx, () => audio.playCue('bind-success'));
      expect(bind.played).toBe(true);
      expect(bind.earliestStart).toBeCloseTo(2.26, 6);
      expect(bind.maxScheduledGain / bindSolo.maxGain).toBeCloseTo(
        ONE_ACCENT_BURST_SCALE * 0.85,
        5,
      );
      // Composite 4-note arpeggio peak includes overlapping exp tails decaying to MIN_EXP_GAIN=0.0001.
      expect(bind.peakIntoSfx / bindSolo.peak).toBeGreaterThan(0.5);
      expect(bind.peakIntoSfx / bindSolo.peak).toBeLessThan(0.6);
      audio.dispose();
    }

    // Case 2: bind-success requested at t=2.20s (outside 0.18s accent window, inside 0.25s paired window),
    // paired stagger jumps effectiveSec to 2.26s -> 1.0 * 0.85 = 0.85.
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playCue('unlock-chime')).toBe(true);
      const bind = captureCall(ctx, () => audio.playCue('bind-success', { delaySec: 0.2 }));
      expect(bind.played).toBe(true);
      expect(bind.earliestStart).toBeCloseTo(2.26, 6);
      expect(bind.maxScheduledGain / bindSolo.maxGain).toBeCloseTo(0.85, 5);
      expect(bind.peakIntoSfx / bindSolo.peak).toBeGreaterThan(0.83);
      expect(bind.peakIntoSfx / bindSolo.peak).toBeLessThan(0.89);
      audio.dispose();
    }
  });
});
