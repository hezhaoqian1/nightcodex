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
  initialTimeSec = 4.0,
): number {
  const ctx = new MockAudioContext(initialTimeSec);
  const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
  expect(audio.unlock()).toBe(true);
  const solo = captureEventCall(ctx, () => invoke(audio));
  expect(solo.played).toBe(true);
  expect(solo.earliestStart).toBeCloseTo(initialTimeSec, 6);
  expect(solo.wrapperGainToSfx).toBeNull();
  const peak = solo.peakIntoSfx;
  audio.dispose();
  return peak;
}

// =============================================================================
// R27-4 Regression Suite — Vault Alarm Cross-Cue Anti-Stack & Burst Limiting
// =============================================================================

describe('R27-4 — playVaultAlarmSfx cross-cue stagger, burst-limiter coordination & duck dedupe', () => {
  it('(a) keeps uncontended playVaultAlarmSfx invariant: exact t = nowCtx, unity gain without wrapper GainNode, normal 0.5 ambience duck, and clean node release', () => {
    for (const kind of ['plunder', 'chase'] as const) {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain, ambienceGain } = ctx.getBusNodes();

      const call = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind }));
      expect(call.played, kind).toBe(true);
      expect(call.earliestStart, kind).toBeCloseTo(4.0, 6);
      // Direct routing into sfxGain with zero wrapper GainNode on uncontended single call
      expect(call.wrapperGainToSfx, kind).toBeNull();
      expect(
        call.filters.some((f) => f.connectionHistory.includes(sfxGain)),
        kind,
      ).toBe(true);
      expect(call.peakIntoSfx, kind).toBeGreaterThan(0);

      // Normal EVENT_DUCK_NORMAL_RATIO (0.50) ambience duck
      expect(ambienceGain.gain.events.length, kind).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(4.2), kind).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([call]);
      expect(ctx.liveNodes.size, kind).toBe(4);
      expect(ctx.runningSources.size, kind).toBe(0);
      audio.dispose();
    }
  });

  it('(b) coordinates same-tick vault-alarm(plunder) <-> unlock-chime in BOTH orders: cross-cue stagger >= 0.02s, single ambience duck, and combatLimiter burst attenuation', () => {
    const soloUnlockPeak = measureSoloPeak((a) => a.playCue('unlock-chime'));
    const soloAlarmPeak = measureSoloPeak((a) => a.playVaultAlarmSfx({ kind: 'plunder' }));

    // Forward order (actual vault_resolved plunder + relicId call sequence):
    // playVaultAlarmSfx({ kind: 'plunder' }) -> playCue('unlock-chime')
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const duckEventsAfterAlarm = ambienceGain.gain.events.length;
      const chime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      const duckEventsAfterChime = ambienceGain.gain.events.length;

      expect(alarm.played).toBe(true);
      expect(chime.played).toBe(true);
      const tAlarm = requireDefined(alarm.earliestStart, 'tAlarm');
      const tChime = requireDefined(chime.earliestStart, 'tChime');
      expect(tAlarm).toBeCloseTo(4.0, 6);
      expect(alarm.wrapperGainToSfx).toBeNull();
      // Second cue MUST NOT 0ms-stack on top of the plunder bell
      expect(tChime - tAlarm).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Single ambience duck only (unlock-chime 0.50 duck deduplicated against vault-alarm 0.50 duck)
      expect(duckEventsAfterAlarm).toBeGreaterThan(0);
      expect(duckEventsAfterChime).toBe(duckEventsAfterAlarm);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      // combatLimiter accent registered by vault-alarm attenuates immediately following unlock-chime
      expect(chime.peakIntoSfx).toBeGreaterThan(0);
      expect(chime.peakIntoSfx).toBeLessThan(soloUnlockPeak * 0.85);

      finishAllSources([alarm, chime]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order: playCue('unlock-chime') -> playVaultAlarmSfx({ kind: 'plunder' })
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const chime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      const duckEventsAfterChime = ambienceGain.gain.events.length;
      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const duckEventsAfterAlarm = ambienceGain.gain.events.length;

      expect(chime.played).toBe(true);
      expect(alarm.played).toBe(true);
      const tChime = requireDefined(chime.earliestStart, 'tChime');
      const tAlarm = requireDefined(alarm.earliestStart, 'tAlarm');
      expect(tChime).toBeCloseTo(4.0, 6);
      // Vault alarm MUST stagger >= 20ms behind unlock-chime
      expect(tAlarm - tChime).toBeGreaterThanOrEqual(0.02 - 1e-6);

      // Duplicate 0.50 ambience duck suppressed
      expect(duckEventsAfterChime).toBeGreaterThan(0);
      expect(duckEventsAfterAlarm).toBe(duckEventsAfterChime);

      // Burst-limiter coordinates vault-alarm gain via tracked wrapper GainNode
      const alarmWrapper = requireDefined(alarm.wrapperGainToSfx, 'reverse alarm wrapper GainNode');
      const reverseAlarmGain = alarmWrapper.gain.evaluateAt(tAlarm);
      expect(reverseAlarmGain).toBeGreaterThan(0);
      expect(reverseAlarmGain).toBeLessThan(1.0);
      expect(alarm.peakIntoSfx).toBeLessThan(soloAlarmPeak * 0.85);

      finishAllSources([chime, alarm]);
      expect(alarmWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();

      // High-density burst (elemental combat + unlock-chime -> vault-alarm): stronger attenuation
      const burstCtx = new MockAudioContext(4.0);
      const burstAudio = new NightcodexAudio({ createContext: () => burstCtx.asAudioContext() });
      expect(burstAudio.unlock()).toBe(true);

      const elem = captureEventCall(burstCtx, () =>
        burstAudio.playElementalCombatSfx({
          element: 'metal',
          tier: 'heavy',
          relation: 'advantage',
        }),
      );
      const burstChime = captureEventCall(burstCtx, () => burstAudio.playCue('unlock-chime'));
      const burstAlarm = captureEventCall(burstCtx, () =>
        burstAudio.playVaultAlarmSfx({ kind: 'plunder' }),
      );

      expect(elem.played).toBe(true);
      expect(burstChime.played).toBe(true);
      expect(burstAlarm.played).toBe(true);
      const tElem = requireDefined(elem.earliestStart, 'tElem');
      const tBurstChime = requireDefined(burstChime.earliestStart, 'tBurstChime');
      const tBurstAlarm = requireDefined(burstAlarm.earliestStart, 'tBurstAlarm');
      expect(tBurstChime - tElem).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tBurstAlarm - tBurstChime).toBeGreaterThanOrEqual(0.02 - 1e-6);

      const burstWrapper = requireDefined(
        burstAlarm.wrapperGainToSfx,
        'dense burst alarm wrapper GainNode',
      );
      const denseBurstGain = burstWrapper.gain.evaluateAt(tBurstAlarm);
      expect(denseBurstGain).toBeGreaterThan(0);
      expect(denseBurstGain).toBeLessThan(reverseAlarmGain);

      finishAllSources([elem, burstChime, burstAlarm]);
      expect(burstWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(burstCtx.liveNodes.size).toBe(4);
      expect(burstCtx.runningSources.size).toBe(0);
      burstAudio.dispose();
    }

    // Lookahead delayed same-timestamp pair (delaySec: 0.12) also staggers & deduplicates duck
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const alarm = captureEventCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.12 }),
      );
      const duckAfterAlarm = ambienceGain.gain.events.length;
      const chime = captureEventCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.12 }));

      expect(alarm.played).toBe(true);
      expect(chime.played).toBe(true);
      expect(requireDefined(alarm.earliestStart, 'delayed tAlarm')).toBeCloseTo(4.12, 6);
      expect(
        requireDefined(chime.earliestStart, 'delayed tChime') -
          requireDefined(alarm.earliestStart, 'delayed tAlarm'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(ambienceGain.gain.events.length).toBe(duckAfterAlarm);

      finishAllSources([alarm, chime]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
  });

  it('(c) coordinates same-tick vault-alarm(plunder) <-> heal in BOTH orders: cross-cue stagger >= 0.02s and burst attenuation', () => {
    const soloHealPeak = measureSoloPeak((a) => a.playCue('heal'));
    const soloAlarmPeak = measureSoloPeak((a) => a.playVaultAlarmSfx({ kind: 'plunder' }));

    // Forward order (vault_resolved plunder + healed > 0): vault-alarm -> heal
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const heal = captureEventCall(ctx, () => audio.playCue('heal'));

      expect(alarm.played).toBe(true);
      expect(heal.played).toBe(true);
      const tAlarm = requireDefined(alarm.earliestStart, 'tAlarm');
      const tHeal = requireDefined(heal.earliestStart, 'tHeal');
      expect(tAlarm).toBeCloseTo(4.0, 6);
      expect(tHeal - tAlarm).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(heal.peakIntoSfx).toBeGreaterThan(0);
      expect(heal.peakIntoSfx).toBeLessThan(soloHealPeak * 0.85);

      finishAllSources([alarm, heal]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order: heal -> vault-alarm(plunder)
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const heal = captureEventCall(ctx, () => audio.playCue('heal'));
      const duckAfterHeal = ambienceGain.gain.events.length;
      const alarm = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));

      expect(heal.played).toBe(true);
      expect(alarm.played).toBe(true);
      const tHeal = requireDefined(heal.earliestStart, 'tHeal');
      const tAlarm = requireDefined(alarm.earliestStart, 'tAlarm');
      expect(tHeal).toBeCloseTo(4.0, 6);
      expect(tAlarm - tHeal).toBeGreaterThanOrEqual(0.02 - 1e-6);

      const alarmWrapper = requireDefined(alarm.wrapperGainToSfx, 'heal->alarm wrapper GainNode');
      expect(alarmWrapper.gain.evaluateAt(tAlarm)).toBeGreaterThan(0);
      expect(alarmWrapper.gain.evaluateAt(tAlarm)).toBeLessThan(1.0);
      expect(alarm.peakIntoSfx).toBeLessThan(soloAlarmPeak * 0.85);
      // heal does not duck ambience, so vault-alarm still applies its normal 0.50 duck
      expect(duckAfterHeal).toBe(0);
      expect(ambienceGain.gain.events.length).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(tAlarm + 0.2)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience * 0.5,
        6,
      );

      finishAllSources([heal, alarm]);
      expect(alarmWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('(d) preserves vault-alarm cap-2 / 0.22s / attenuation and cleans up cleanly on setReducedStimulus(true), stopAllSfx(), and mid-voice faults with zero node leaks', () => {
    // 1. Rapid same-key burst: cap-2 / 0.22s window / attenuation / single duck / post-window recovery
    {
      const ctx = new MockAudioContext(5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const c1 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const duckAfterFirst = ambienceGain.gain.events.length;
      const c2 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const duckAfterSecond = ambienceGain.gain.events.length;
      const c3 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const c4 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'chase' }));

      expect([c1.played, c2.played, c3.played, c4.played]).toEqual([true, true, false, false]);
      expect(c3.nodes).toHaveLength(0);
      expect(c4.nodes).toHaveLength(0);

      const t1 = requireDefined(c1.earliestStart, 't1');
      const t2 = requireDefined(c2.earliestStart, 't2');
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
        audio.playVaultAlarmSfx({ kind: 'plunder' }),
      );
      expect(stillCapped.played).toBe(false);
      expect(stillCapped.nodes).toHaveLength(0);

      // Once outside the 0.22s window (5.044 + 0.22 = 5.264 < 5.30), recovers to uncontended unity gain
      ctx.advanceTime(0.15);
      const recovered = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      expect(recovered.played).toBe(true);
      expect(recovered.earliestStart).toBeCloseTo(5.3, 6);
      expect(recovered.wrapperGainToSfx).toBeNull();

      finishAllSources([c1, c2, recovered]);
      expect(g2.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 2. setReducedStimulus(true) cancels unstarted future vault-alarm + unlock-chime voices & prunes state
    {
      const ctx = new MockAudioContext(2.0);
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();

      const f1 = captureEventCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.4 }),
      );
      const fChime = captureEventCall(ctx, () =>
        audio.playCue('unlock-chime', { delaySec: 0.4 }),
      );
      const f2 = captureEventCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.4 }),
      );
      expect(f1.played).toBe(true);
      expect(fChime.played).toBe(true);
      expect(f2.played).toBe(true);
      expect(audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 0.4 })).toBe(false);
      const f2Wrapper = requireDefined(f2.wrapperGainToSfx, 'future f2 wrapper GainNode');

      audio.setReducedStimulus(true);
      expect(f2Wrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 5);

      // Advance to t = 2.4: pruned state lets fresh vault-alarm start uncontended at 2.4,
      // and subsequent unlock-chime still cross-cue staggers >= 0.02s
      ctx.advanceTime(0.4);
      const freshAlarm = captureEventCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder' }),
      );
      const freshChime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      expect(freshAlarm.played).toBe(true);
      expect(freshChime.played).toBe(true);
      expect(freshAlarm.earliestStart).toBeCloseTo(2.4, 6);
      expect(freshAlarm.wrapperGainToSfx).toBeNull();
      expect(
        requireDefined(freshChime.earliestStart, 'freshChime start') -
          requireDefined(freshAlarm.earliestStart, 'freshAlarm start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishAllSources([freshAlarm, freshChime]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 3. stopAllSfx() releases all active vault-alarm/chime nodes & resets anti-stack + onset state
    {
      const ctx = new MockAudioContext(3.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const a1 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const a2 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'chase' }));
      const chime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      expect(a1.played).toBe(true);
      expect(a2.played).toBe(true);
      expect(chime.played).toBe(true);
      expect(audio.playVaultAlarmSfx({ kind: 'plunder' })).toBe(false);
      const a2Wrapper = requireDefined(a2.wrapperGainToSfx, 'a2 wrapper GainNode');

      audio.stopAllSfx();
      expect(a2Wrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Immediately after stopAllSfx(), uncontended vault-alarm starts at exact 3.0 with unity gain
      const postStopAlarm = captureEventCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder' }),
      );
      const postStopChime = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      expect(postStopAlarm.played).toBe(true);
      expect(postStopChime.played).toBe(true);
      expect(postStopAlarm.earliestStart).toBeCloseTo(3.0, 6);
      expect(postStopAlarm.wrapperGainToSfx).toBeNull();
      expect(
        requireDefined(postStopChime.earliestStart, 'postStopChime start') -
          requireDefined(postStopAlarm.earliestStart, 'postStopAlarm start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishAllSources([postStopAlarm, postStopChime]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 4. Mid-voice fault on a contended vault-alarm disconnects wrapper GainNode without polluting slots
    {
      const ctx = new MockAudioContext(4.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = captureEventCall(ctx, () => audio.playCue('unlock-chime'));
      expect(first.played).toBe(true);
      const liveAfterFirst = ctx.liveNodes.size;

      ctx.failOscillatorAfter = 1;
      const failed = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      expect(failed.played).toBe(false);
      expect(ctx.liveNodes.size).toBe(liveAfterFirst);

      // Retry succeeds with cross-cue stagger + attenuation, and cap-2 still has room for 2nd alarm
      const retry1 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      const retry2 = captureEventCall(ctx, () => audio.playVaultAlarmSfx({ kind: 'plunder' }));
      expect(retry1.played).toBe(true);
      expect(retry2.played).toBe(true);
      expect(retry1.wrapperGainToSfx).not.toBeNull();
      expect(
        requireDefined(retry1.earliestStart, 'retry1 start') -
          requireDefined(first.earliestStart, 'first start'),
      ).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(audio.playVaultAlarmSfx({ kind: 'plunder' })).toBe(false);

      finishAllSources([first, retry1, retry2]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });
});
