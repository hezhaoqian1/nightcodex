import { describe, expect, it } from 'vitest';
import { CombatBurstLimiter } from '../src/audio/elementSfx';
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

/** Exact CombatBurstLimiter elemental single-accent scale: 1 / sqrt(1 + 1 * 1.45) ~= 0.638877. */
const ONE_ACCENT_ELEMENTAL_SCALE = 1 / Math.sqrt(1 + 1.45);
/** Exact CombatBurstLimiter elemental two-accent scale: 1 / sqrt(1 + 2 * 1.45) ~= 0.506370. */
const TWO_ACCENT_ELEMENTAL_SCALE = 1 / Math.sqrt(1 + 2 * 1.45);
/** Exact CombatBurstLimiter accent-vs-1-elemental scale: 1 / sqrt(1 + 1 * 1.65) ~= 0.614295. */
const ONE_VOICE_ACCENT_SCALE = 1 / Math.sqrt(1 + 1.65);
/** Exact CombatBurstLimiter accent-vs-2-voices scale: 1 / sqrt(1 + 2 * 1.65) ~= 0.482243. */
const TWO_VOICE_ACCENT_SCALE = 1 / Math.sqrt(1 + 2 * 1.65);

// =============================================================================
// R34-F2 Regression Suite — CombatBurstLimiter Pre-Stagger Accent Window Symmetry
// =============================================================================

describe('R34-F2 — CombatBurstLimiter pre-stagger safeReqSec & entry.requestedSec accent symmetry', () => {
  // ---------------------------------------------------------------------------
  // Case 1: tryAcquire E2E via NightcodexAudio
  // ---------------------------------------------------------------------------
  describe('Case 1 — playElementalCombatSfx E2E pre-stagger accent attenuation', () => {
    it('preserves ~0.6389x accent ducking when micro-stagger pushes fire ultimate crit past 0.18s of boss-gong', () => {
      const solo = measureSoloBaseline(
        (audio) =>
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
          }),
        2.0,
      );

      const { ctx, audio } = createUnlockedAudio(2.0);

      // Anchor sustained combat accent at t=2.00s.
      const gong = captureCall(ctx, () => audio.playCue('boss-gong'));
      expect(gong.played).toBe(true);
      expect(gong.earliestStart).toBeCloseTo(2.0, 6);

      // Occupy the t=2.17s combat onset slot with a non-accent cue so the elemental voice
      // requested at t=2.17s (inside 0.18s of boss-gong) micro-staggers +22ms to 2.192s
      // (outside 0.18s of boss-gong).
      const weakness = captureCall(ctx, () => audio.playCue('weakness-add', { delaySec: 0.17 }));
      expect(weakness.played).toBe(true);
      expect(weakness.earliestStart).toBeCloseTo(2.17, 6);

      const fireUlt = captureCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.17,
        }),
      );
      expect(fireUlt.played).toBe(true);
      expect(fireUlt.earliestStart).toBeCloseTo(2.192, 6);

      const maxGainRatio = fireUlt.maxScheduledGain / solo.maxGain;
      const peakRatio = fireUlt.peakIntoSfx / solo.peak;
      expect(maxGainRatio).toBeCloseTo(ONE_ACCENT_ELEMENTAL_SCALE, 5);
      expect(peakRatio).toBeCloseTo(ONE_ACCENT_ELEMENTAL_SCALE, 2);
      expect(peakRatio).toBeGreaterThan(0.6);
      expect(peakRatio).toBeLessThan(0.68);

      audio.dispose();
    });

    it('keeps unstaggered & outside-0.18s micro-staggered fire ultimate at full 1.0x unity', () => {
      const solo = measureSoloBaseline(
        (audio) =>
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
          }),
        2.0,
      );

      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playCue('boss-gong')).toBe(true);
      const weakness = captureCall(ctx, () => audio.playCue('weakness-add', { delaySec: 0.19 }));
      expect(weakness.played).toBe(true);
      expect(weakness.earliestStart).toBeCloseTo(2.19, 6);

      // Both requestedSec=2.19s and staggered effectiveSec=2.212s are outside 0.18s of boss-gong.
      const fireOutside = captureCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.19,
        }),
      );
      expect(fireOutside.played).toBe(true);
      expect(fireOutside.earliestStart).toBeCloseTo(2.212, 6);
      expect(fireOutside.maxScheduledGain / solo.maxGain).toBeCloseTo(1.0, 5);
      expect(fireOutside.peakIntoSfx / solo.peak).toBeCloseTo(1.0, 5);

      audio.dispose();
    });

    it('preserves post-stagger attenuation when micro-stagger pushes an elemental voice into a future accent window', () => {
      const solo = measureSoloBaseline(
        (audio) =>
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
          }),
        2.0,
      );

      const { ctx, audio } = createUnlockedAudio(2.0);
      // Future boss-gong at t=2.37s; weakness-add occupies t=2.17s.
      expect(audio.playCue('boss-gong', { delaySec: 0.37 })).toBe(true);
      expect(audio.playCue('weakness-add', { delaySec: 0.17 })).toBe(true);

      // Requested at 2.17s (0.20s before boss-gong), micro-staggered +22ms to 2.192s (0.178s < 0.18s).
      const fireIntoFutureAccent = captureCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.17,
        }),
      );
      expect(fireIntoFutureAccent.played).toBe(true);
      expect(fireIntoFutureAccent.earliestStart).toBeCloseTo(2.192, 6);
      expect(fireIntoFutureAccent.maxScheduledGain / solo.maxGain).toBeCloseTo(
        ONE_ACCENT_ELEMENTAL_SCALE,
        5,
      );
      expect(fireIntoFutureAccent.peakIntoSfx / solo.peak).toBeCloseTo(
        ONE_ACCENT_ELEMENTAL_SCALE,
        2,
      );

      audio.dispose();
    });
  });

  // ---------------------------------------------------------------------------
  // Case 2: CombatBurstLimiter.tryAcquire direct unit tests (1 & 2 accents + unstaggered baseline)
  // ---------------------------------------------------------------------------
  describe('Case 2 — CombatBurstLimiter.tryAcquire direct unit tests across 1 & 2 accents + baselines', () => {
    it('retains 1-accent ducking when requestedSec is within 0.18s and post-stagger scheduledSec crosses 0.18s', () => {
      const limiter = new CombatBurstLimiter();
      limiter.recordAccent(2.0, 2.0);

      // Post-stagger scheduledSec=2.192s (delta=0.192s >= 0.18s), pre-stagger requestedSec=2.17s (delta=0.17s < 0.18s).
      const acq = limiter.tryAcquire('fire', 2.192, 'high', 2.0, 2.17);
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBeCloseTo(ONE_ACCENT_ELEMENTAL_SCALE, 6);
      expect(acq.pitchDetuneRatio).toBe(1.0);
    });

    it('retains 1-accent ducking under real-time baseClockSec advancing to requestedSec=2.17s', () => {
      const limiter = new CombatBurstLimiter();
      limiter.recordAccent(2.0, 2.0);

      // Real-time arrival at nowCtx=2.17s staggered to 2.192s: pruneRefSec=2.17 keeps accent at 2.00s.
      const acq = limiter.tryAcquire('water', 2.192, 'normal', 2.17, 2.17);
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBeCloseTo(ONE_ACCENT_ELEMENTAL_SCALE, 6);
    });

    it('counts BOTH accents when staggered across the 0.18s boundary of accent #1 while inside accent #2', () => {
      const limiter = new CombatBurstLimiter();
      limiter.recordAccent(2.0, 2.0);
      limiter.recordAccent(2.15, 2.0);

      // requestedSec=2.17s is within 0.18s of BOTH 2.00s (0.17s) and 2.15s (0.02s),
      // whereas post-stagger scheduledSec=2.192s is only within 0.18s of 2.15s (0.042s).
      const acq = limiter.tryAcquire('fire', 2.192, 'high', 2.0, 2.17);
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBeCloseTo(TWO_ACCENT_ELEMENTAL_SCALE, 6);
    });

    it('still applies accent ducking when requestedSec is outside 0.18s and post-stagger scheduledSec enters a future accent window', () => {
      const limiter = new CombatBurstLimiter();
      limiter.recordAccent(2.37, 2.0);

      // |2.17 - 2.37| = 0.20s >= 0.18s, but |2.192 - 2.37| = 0.178s < 0.18s.
      const acq = limiter.tryAcquire('metal', 2.192, 'high', 2.0, 2.17);
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBeCloseTo(ONE_ACCENT_ELEMENTAL_SCALE, 6);
    });

    it('keeps unstaggered voices and voices staggered completely outside 0.18s at exact 1.0x unity', () => {
      // Unstaggered outside 0.18s (explicit requestedSec === scheduledSec)
      {
        const limiter = new CombatBurstLimiter();
        limiter.recordAccent(2.0, 2.0);
        const acq = limiter.tryAcquire('fire', 2.19, 'high', 2.0, 2.19);
        expect(acq.allowed).toBe(true);
        expect(acq.gainScale).toBe(1.0);
      }

      // Unstaggered outside 0.18s (omitted requestedSec fallback)
      {
        const limiter = new CombatBurstLimiter();
        limiter.recordAccent(2.0, 2.0);
        const acq = limiter.tryAcquire('earth', 2.19, 'normal', 2.0);
        expect(acq.allowed).toBe(true);
        expect(acq.gainScale).toBe(1.0);
      }

      // Staggered when both requestedSec=2.19s and scheduledSec=2.212s are outside 0.18s
      {
        const limiter = new CombatBurstLimiter();
        limiter.recordAccent(2.0, 2.0);
        const acq = limiter.tryAcquire('wood', 2.212, 'high', 2.0, 2.19);
        expect(acq.allowed).toBe(true);
        expect(acq.gainScale).toBe(1.0);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Case 3: CombatBurstLimiter.getAccentGainScale symmetric entry.requestedSec check
  // ---------------------------------------------------------------------------
  describe('Case 3 — CombatBurstLimiter.getAccentGainScale symmetric entry.requestedSec check', () => {
    it('attenuates an accent at 2.00s when an elemental voice has requestedSec=2.17s and staggered scheduledSec=2.192s', () => {
      const limiter = new CombatBurstLimiter();
      const acq = limiter.tryAcquire('fire', 2.192, 'high', 2.0, 2.17);
      expect(acq.allowed).toBe(true);
      expect(acq.gainScale).toBe(1.0);

      // |2.00 - 2.17| = 0.17s < 0.18s, while |2.00 - 2.192| = 0.192s >= 0.18s.
      const accentScale = limiter.getAccentGainScale(2.0, 2.0);
      expect(accentScale).toBeCloseTo(ONE_VOICE_ACCENT_SCALE, 6);
    });

    it('counts both an unstaggered voice and a pre-stagger-overlapping voice in getAccentGainScale', () => {
      const limiter = new CombatBurstLimiter();
      expect(limiter.tryAcquire('metal', 2.05, 'normal', 2.0, 2.05).allowed).toBe(true);
      expect(limiter.tryAcquire('fire', 2.192, 'high', 2.0, 2.17).allowed).toBe(true);

      const accentScale = limiter.getAccentGainScale(2.0, 2.0);
      expect(accentScale).toBeCloseTo(TWO_VOICE_ACCENT_SCALE, 6);
    });

    it('preserves post-stagger entry.scheduledSec matching and exact 1.0x when both timestamps lie outside 0.18s', () => {
      // Post-stagger scheduledSec=2.022s is within 0.18s of accent at 2.19s (delta=0.168s),
      // while requestedSec=2.00s is 0.19s away.
      {
        const limiter = new CombatBurstLimiter();
        expect(limiter.tryAcquire('water', 2.022, 'normal', 2.0, 2.0).allowed).toBe(true);
        expect(limiter.getAccentGainScale(2.19, 2.19)).toBeCloseTo(ONE_VOICE_ACCENT_SCALE, 6);
      }

      // Both requestedSec=2.19s and scheduledSec=2.212s are outside 0.18s of accent at 2.00s -> exact 1.0.
      {
        const limiter = new CombatBurstLimiter();
        expect(limiter.tryAcquire('earth', 2.212, 'high', 2.0, 2.19).allowed).toBe(true);
        expect(limiter.getAccentGainScale(2.0, 2.0)).toBe(1.0);
      }
    });

    it('attenuates an E2E shield-break cue at t=2.00s against a delayed micro-staggered elemental voice requested at t=2.17s', () => {
      const soloShieldBreak = measureSoloBaseline((audio) => audio.playCue('shield-break'), 2.0);
      const { ctx, audio } = createUnlockedAudio(2.0);

      // Occupy t=2.17s with non-accent weakness-add, then schedule elemental voice at delaySec=0.17
      // so it stores { requestedSec: 2.17, scheduledSec: 2.192 }.
      expect(audio.playCue('weakness-add', { delaySec: 0.17 })).toBe(true);
      const fireUlt = captureCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.17,
        }),
      );
      expect(fireUlt.played).toBe(true);
      expect(fireUlt.earliestStart).toBeCloseTo(2.192, 6);

      // Accent cue at t=2.00s is 0.17s from elemental voice's pre-stagger requestedSec=2.17s
      // (and 0.192s from post-stagger 2.192s) -> must still duck by ONE_VOICE_ACCENT_SCALE (~0.6143x).
      const shieldBreak = captureCall(ctx, () => audio.playCue('shield-break'));
      expect(shieldBreak.played).toBe(true);
      expect(shieldBreak.earliestStart).toBeCloseTo(2.0, 6);
      expect(shieldBreak.maxScheduledGain / soloShieldBreak.maxGain).toBeCloseTo(
        ONE_VOICE_ACCENT_SCALE,
        5,
      );
      expect(shieldBreak.peakIntoSfx / soloShieldBreak.peak).toBeCloseTo(
        ONE_VOICE_ACCENT_SCALE,
        2,
      );

      audio.dispose();
    });
  });
});
