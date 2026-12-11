import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (strict types, supports onended faults)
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

type OnEndedHandler = ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;

interface MockScheduledSource extends MockAudioNode {
  onended: OnEndedHandler;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  readonly immediateStopCount: number;
  readonly ended: boolean;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public immediateStopCount = 0;
  public ended = false;

  private onendedValue: OnEndedHandler = null;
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

  public get onended(): OnEndedHandler {
    return this.onendedValue;
  }

  public set onended(handler: OnEndedHandler) {
    this.onendedValue = handler;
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
      this.immediateStopCount += 1;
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
    const handler = this.onendedValue;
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
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  public immediateStopCount = 0;
  public ended = false;

  private onendedValue: OnEndedHandler = null;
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

  public get onended(): OnEndedHandler {
    return this.onendedValue;
  }

  public set onended(handler: OnEndedHandler) {
    this.onendedValue = handler;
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
      this.immediateStopCount += 1;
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
    const handler = this.onendedValue;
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
  public state: AudioContextState;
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

  public onCreateOscillator: ((osc: MockOscillatorNode, index: number) => void) | null = null;
  public onCreateBufferSource:
    | ((src: MockAudioBufferSourceNode, index: number) => void)
    | null = null;
  public keepSuspendedOnResume = false;

  constructor(initialTimeSec = 2.0, initialState: AudioContextState = 'running') {
    this.currentTime = initialTimeSec;
    this.state = initialState;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    if (this.state !== 'closed' && !this.keepSuspendedOnResume) {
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
    const index = this.oscillators.length;
    this.oscillators.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    this.onCreateOscillator?.(node, index);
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
    const index = this.bufferSources.length;
    this.bufferSources.push(node);
    this.allNodes.push(node);
    this.liveNodes.add(node);
    this.onCreateBufferSource?.(node, index);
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

interface SynthVoiceInternals {
  readonly activeVoices: ReadonlySet<unknown>;
  readonly ambienceVoices: ReadonlySet<unknown>;
}

function getVoiceInternals(audio: NightcodexAudio): SynthVoiceInternals {
  return audio as unknown as SynthVoiceInternals;
}

function defineThrowingOnEndedSetter(
  source: MockScheduledSource,
  message = 'Injected onended setter fault',
): void {
  Object.defineProperty(source, 'onended', {
    configurable: true,
    get(): OnEndedHandler {
      return null;
    },
    set(): void {
      throw new Error(message);
    },
  });
}

function defineSynchronousOnEndedSetter(source: MockScheduledSource): void {
  let current: OnEndedHandler = null;
  Object.defineProperty(source, 'onended', {
    configurable: true,
    get(): OnEndedHandler {
      return current;
    },
    set(handler: OnEndedHandler): void {
      current = handler;
      if (handler !== null) {
        handler.call(source as unknown as AudioScheduledSourceNode, new Event('ended'));
      }
    },
  });
}

function createUnlockedAudio(
  initialTimeSec = 2.0,
  options?: { readonly initialState?: AudioContextState; readonly keepSuspendedOnResume?: boolean },
): {
  readonly ctx: MockAudioContext;
  readonly audio: NightcodexAudio;
} {
  const ctx = new MockAudioContext(initialTimeSec, options?.initialState ?? 'running');
  ctx.keepSuspendedOnResume = options?.keepSuspendedOnResume ?? false;
  const audio = new NightcodexAudio({
    createContext: () => ctx.asAudioContext(),
  });
  expect(audio.unlock()).toBe(true);
  return { ctx, audio };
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

  return {
    played,
    nodes,
    gains,
    oscillators,
    sources,
    earliestStart,
    wrapperGainToSfx,
    peakIntoSfx,
  };
}

function measureSoloBaseline(
  invoke: (audio: NightcodexAudio) => boolean,
  initialTimeSec = 2.0,
): CapturedCall {
  const { ctx, audio } = createUnlockedAudio(initialTimeSec);
  const call = captureCall(ctx, () => invoke(audio));
  expect(call.played).toBe(true);
  expect(call.peakIntoSfx).toBeGreaterThan(0);
  audio.dispose();
  return call;
}

afterEach(() => {
  vi.useRealTimers();
});

// =============================================================================
// R32-1 [P1]: trackVoice must roll back activeVoices & ambienceVoices on onended fault
// =============================================================================

describe('R32-1 — trackVoice onended setter fault rollback (activeVoices / ambienceVoices)', () => {
  it('reclaims activeVoices cleanly when the 2nd source onended setter throws on a multi-source SFX voice and preserves MAX_ACTIVE_VOICES budget', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);
    const internals = getVoiceInternals(audio);
    const baselineLiveNodeCount = ctx.liveNodes.size;

    // 2nd oscillator created for ui-click(confirm) fails inside trackVoice during onended binding.
    let createdInVoice = 0;
    ctx.onCreateOscillator = (osc) => {
      createdInVoice += 1;
      if (createdInVoice === 2) {
        defineThrowingOnEndedSetter(osc, 'Simulated 2nd SFX source onended setter failure');
      }
    };

    const failed = captureCall(ctx, () => audio.playCue('ui-click', { variant: 'confirm' }));
    expect(failed.played).toBe(false);
    expect(failed.oscillators).toHaveLength(2);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);

    // Source #1 had onended bound prior to Source #2 throwing: verify handler cleared, stopped, disconnected.
    const firstOsc = requireDefined(failed.oscillators[0], 'firstOsc');
    const secondOsc = requireDefined(failed.oscillators[1], 'secondOsc');
    expect(firstOsc.onended).toBeNull();
    expect(firstOsc.immediateStopCount).toBeGreaterThanOrEqual(1);
    expect(firstOsc.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(secondOsc.immediateStopCount).toBeGreaterThanOrEqual(1);
    expect(secondOsc.disconnectCount).toBeGreaterThanOrEqual(1);
    for (const node of failed.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
    }
    expect(ctx.runningSources.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(baselineLiveNodeCount);

    // Repeat 30 faulty SFX attempts (> MAX_ACTIVE_VOICES=24) while a legitimate SFX voice is active:
    // the legitimate voice must NEVER be evicted by leaked phantom entries.
    ctx.onCreateOscillator = null;
    ctx.advanceTime(0.1);
    const liveLegit = captureCall(ctx, () => audio.playCue('hit-heavy'));
    expect(liveLegit.played).toBe(true);
    expect(internals.activeVoices.size).toBe(1);
    const legitSnapshot = [...internals.activeVoices][0];

    for (let attempt = 0; attempt < 30; attempt++) {
      ctx.advanceTime(0.1);
      createdInVoice = 0;
      ctx.onCreateOscillator = (osc) => {
        createdInVoice += 1;
        if (createdInVoice === 2) {
          defineThrowingOnEndedSetter(osc, `Fault attempt #${attempt}`);
        }
      };
      expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(false);
    }

    ctx.onCreateOscillator = null;
    expect(internals.activeVoices.size).toBe(1);
    expect(internals.activeVoices.has(legitSnapshot)).toBe(true);
    for (const src of liveLegit.sources) {
      expect(src.immediateStopCount).toBe(0);
      expect(src.disconnectCount).toBe(0);
    }

    // Legitimate voice finishes normally and a subsequent SFX works end-to-end.
    for (const src of liveLegit.sources) {
      src.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);

    ctx.advanceTime(0.1);
    const recovered = captureCall(ctx, () => audio.playCue('ui-click', { variant: 'confirm' }));
    expect(recovered.played).toBe(true);
    expect(internals.activeVoices.size).toBe(1);
    for (const src of recovered.sources) {
      src.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(baselineLiveNodeCount);

    audio.dispose();
  });

  it('reclaims both activeVoices and ambienceVoices when the 2nd guqin harmonic source throws on onended, keeping ambience alive', () => {
    vi.useFakeTimers();
    const { ctx, audio } = createUnlockedAudio(2.0);
    const internals = getVoiceInternals(audio);

    expect(audio.startAmbience('normal')).toBe(true);
    const bedLiveNodesCount = ctx.liveNodes.size;
    const bedOscCount = ctx.oscillators.length; // 1 LFO oscillator for the ambience bed
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);

    // Normal guqin harmonic creates 2 oscillators (fund + 2nd harmonic shimmer). Fault the 2nd one!
    let guqinOscOrdinal = 0;
    ctx.onCreateOscillator = (osc) => {
      guqinOscOrdinal += 1;
      if (guqinOscOrdinal === 2) {
        defineThrowingOnEndedSetter(osc, 'Simulated 2nd guqin harmonic onended setter failure');
      }
    };

    // Advance timers enough to trigger the 1st guqin harmonic (6–14s delay).
    vi.advanceTimersByTime(15000);
    expect(guqinOscOrdinal).toBe(2);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(bedLiveNodesCount);

    // Verify both failed guqin oscillators were stopped and disconnected, and fund's onended was cleared.
    const failedFund = requireDefined(ctx.oscillators[bedOscCount], 'failedFund');
    const failedHarm = requireDefined(ctx.oscillators[bedOscCount + 1], 'failedHarm');
    expect(failedFund.onended).toBeNull();
    expect(failedFund.immediateStopCount).toBeGreaterThanOrEqual(1);
    expect(failedFund.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(failedHarm.immediateStopCount).toBeGreaterThanOrEqual(1);
    expect(failedHarm.disconnectCount).toBeGreaterThanOrEqual(1);

    // Clear fault: next scheduled guqin harmonic plays normally and cleans up to 0 on onended.
    ctx.onCreateOscillator = null;
    const oscCountBeforeNext = ctx.oscillators.length;
    vi.advanceTimersByTime(15000);
    const nextGuqinOscs = ctx.oscillators.slice(oscCountBeforeNext);
    expect(nextGuqinOscs).toHaveLength(2);
    expect(internals.activeVoices.size).toBe(1);
    expect(internals.ambienceVoices.size).toBe(1);

    for (const osc of nextGuqinOscs) {
      osc.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(bedLiveNodesCount);

    audio.dispose();
  });

  it('does not permanently lock out ambience guqin harmonics under suspended context when an earlier harmonic faults on onended', () => {
    vi.useFakeTimers();
    const { ctx, audio } = createUnlockedAudio(2.0, {
      initialState: 'suspended',
      keepSuspendedOnResume: true,
    });
    const internals = getVoiceInternals(audio);

    expect(audio.startAmbience('normal')).toBe(true);
    expect(ctx.state).toBe('suspended');

    // Fault the 2nd oscillator of the 1st guqin harmonic while ctx.state === 'suspended'.
    // A leaked ambienceVoices.size >= 1 would trip `isPausedForPlayback` and lock out all later harmonics.
    let guqinOscOrdinal = 0;
    ctx.onCreateOscillator = (osc) => {
      guqinOscOrdinal += 1;
      if (guqinOscOrdinal === 2) {
        defineThrowingOnEndedSetter(osc, 'Suspended ambience 2nd source onended setter fault');
      }
    };

    vi.advanceTimersByTime(15000);
    expect(guqinOscOrdinal).toBe(2);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);

    // Clear fault: next guqin harmonic MUST still trigger (not locked out by phantom ambienceVoices entry).
    ctx.onCreateOscillator = null;
    const oscCountBeforeRetry = ctx.oscillators.length;
    vi.advanceTimersByTime(15000);
    const retryOscs = ctx.oscillators.slice(oscCountBeforeRetry);
    expect(retryOscs).toHaveLength(2);
    expect(internals.activeVoices.size).toBe(1);
    expect(internals.ambienceVoices.size).toBe(1);

    for (const osc of retryOscs) {
      osc.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);

    audio.dispose();
  });

  it('handles hosts that fire onended synchronously during assignment (both full completion and partial-sync + 2nd-source throw)', () => {
    const { ctx, audio } = createUnlockedAudio(2.0);
    const internals = getVoiceInternals(audio);
    const baselineLiveNodeCount = ctx.liveNodes.size;

    // Subcase A: Every source fires onended synchronously inside the setter (no throw).
    ctx.onCreateOscillator = (osc) => {
      defineSynchronousOnEndedSetter(osc);
    };
    const syncCompleted = captureCall(ctx, () => audio.playCue('ui-click', { variant: 'confirm' }));
    expect(syncCompleted.played).toBe(true);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(baselineLiveNodeCount);

    // Subcase B: Source #1 fires onended synchronously, then Source #2's onended setter throws.
    ctx.advanceTime(0.1);
    let ordinal = 0;
    ctx.onCreateOscillator = (osc) => {
      ordinal += 1;
      if (ordinal === 1) {
        defineSynchronousOnEndedSetter(osc);
      } else if (ordinal === 2) {
        defineThrowingOnEndedSetter(osc, '2nd source fault after 1st fired synchronously');
      }
    };
    const partialSyncThrow = captureCall(ctx, () =>
      audio.playCue('ui-click', { variant: 'confirm' }),
    );
    expect(partialSyncThrow.played).toBe(false);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(baselineLiveNodeCount);

    // Subcase C: Single-source voice whose only source's onended setter throws.
    ctx.advanceTime(0.1);
    ctx.onCreateOscillator = (osc) => {
      defineThrowingOnEndedSetter(osc, 'Single source onended setter fault');
    };
    const singleSourceThrow = captureCall(ctx, () =>
      audio.playCue('ui-click', { variant: 'focus' }),
    );
    expect(singleSourceThrow.played).toBe(false);
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceVoices.size).toBe(0);
    expect(ctx.liveNodes.size).toBe(baselineLiveNodeCount);

    audio.dispose();
  });
});

// =============================================================================
// R32-6 [P2]: planEventVoiceAntiStack must clear horizonCollided when cross-cue resolves
// =============================================================================

describe('R32-6 — planEventVoiceAntiStack horizonCollided flag after cross-cue stagger resolution', () => {
  const EXPECTED_ONE_ACCENT_BURST_SCALE = 1 / Math.sqrt(1 + 1.65);
  const EXPECTED_TWO_ACCENT_BURST_SCALE = 1 / Math.sqrt(1 + 2 * 1.65);
  const HORIZON_COLLISION_GAIN_SCALE = 0.7;

  it('does NOT multiply by HORIZON_COLLISION_GAIN_SCALE (0.7) when same-key hits maxHorizonSec but cross-cue stagger finds a valid collision-free slot', () => {
    const solo = measureSoloBaseline((audio) => audio.playShieldGainSfx(), 2.0);
    const { ctx, audio } = createUnlockedAudio(2.0);

    // MAX_EVENT_VOICE_DELAY_SEC = 2.0 -> maxHorizonSec = 4.0 + 1e-6.
    // shield-gain policy: collisionWindowSec = 0.042, staggerStepSec = 0.044, overlapGainScales = [1.0, 0.72, 0.56].
    // Voice #1 lands at 3.938.
    const first = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.938 }));
    expect(first.played).toBe(true);
    expect(first.earliestStart).toBeCloseTo(3.938, 6);
    expect(first.wrapperGainToSfx).toBeNull();

    // Voice #2 requested at 3.960:
    // - Same-key loop: |3.960 - 3.938| = 0.022 < 0.042 (collided), next = 3.960 + 0.044 = 4.004 > 4.000001 ->
    //   same-key loop hits horizon (resets effectiveSec = 3.960, sets horizonCollided = true).
    // - Cross-cue loop: step 0 (3.960) collides same-key -> steps +0.022 to candidate = 3.982 <= 4.000001.
    //   At 3.982: |3.982 - 3.938| = 0.044 >= 0.042 (!sameKeyCollided) and >= 0.02 (!crossCueCollided) ->
    //   resolvedCrossCue = true, effectiveSec = 3.982!
    // - Expected gainScale = Math.min(0.72, 1/sqrt(2.65)) = 1/sqrt(2.65) ≈ 0.614295 (NOT 0.614295 * 0.7 ≈ 0.430007).
    const second = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.96 }));
    expect(second.played).toBe(true);
    expect(second.earliestStart).toBeCloseTo(3.982, 6);
    expect(second.wrapperGainToSfx).not.toBeNull();

    const wrapperGain = requireDefined(second.wrapperGainToSfx, 'wrapperGainToSfx').gain.evaluateAt(
      3.982,
    );
    expect(wrapperGain).toBeCloseTo(EXPECTED_ONE_ACCENT_BURST_SCALE, 6);
    expect(wrapperGain).toBeGreaterThan(
      EXPECTED_ONE_ACCENT_BURST_SCALE * HORIZON_COLLISION_GAIN_SCALE + 0.1,
    );
    expect(second.peakIntoSfx / solo.peakIntoSfx).toBeCloseTo(EXPECTED_ONE_ACCENT_BURST_SCALE, 2);

    audio.dispose();
  });

  it('clears horizonCollided on climax/explore event voices (vault-alarm) and when another cross-cue onset is also avoided cleanly', () => {
    // Subcase A: vault-alarm (COORDINATED_EXPLORE_EVENT_POLICY, overlapGainScales = [1.0, 0.64]).
    {
      const solo = measureSoloBaseline((audio) => audio.playVaultAlarmSfx({ kind: 'chase' }), 2.0);
      const { ctx, audio } = createUnlockedAudio(2.0);

      const first = captureCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'plunder', delaySec: 1.938 }),
      );
      expect(first.played).toBe(true);
      expect(first.earliestStart).toBeCloseTo(3.938, 6);

      const second = captureCall(ctx, () =>
        audio.playVaultAlarmSfx({ kind: 'chase', delaySec: 1.96 }),
      );
      expect(second.played).toBe(true);
      expect(second.earliestStart).toBeCloseTo(3.982, 6);
      const wrapperGain = requireDefined(
        second.wrapperGainToSfx,
        'vault-alarm wrapperGainToSfx',
      ).gain.evaluateAt(3.982);
      expect(wrapperGain).toBeCloseTo(EXPECTED_ONE_ACCENT_BURST_SCALE, 6);
      expect(second.peakIntoSfx / solo.peakIntoSfx).toBeCloseTo(EXPECTED_ONE_ACCENT_BURST_SCALE, 2);

      audio.dispose();
    }

    // Subcase B: Same-key voice at 3.938 + distinct event-voice cross-cue onset at 3.959
    // (|3.959 - 3.938| = 0.021 >= 0.02 so buff-gain lands un-staggered at 3.959).
    // Requested shield-gain at 3.960: step 0 collides with both (3.938 & 3.959), step 1 lands at 3.982
    // where |3.982 - 3.938| = 0.044 >= 0.042 and |3.982 - 3.959| = 0.023 >= 0.02 -> collision-free!
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      const firstShield = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.938 }));
      expect(firstShield.played).toBe(true);
      expect(firstShield.earliestStart).toBeCloseTo(3.938, 6);

      const buffBlocker = captureCall(ctx, () => audio.playBuffGainSfx({ delaySec: 1.959 }));
      expect(buffBlocker.played).toBe(true);
      expect(buffBlocker.earliestStart).toBeCloseTo(3.959, 6);

      const second = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.96 }));
      expect(second.played).toBe(true);
      expect(second.earliestStart).toBeCloseTo(3.982, 6);
      const wrapperGain = requireDefined(
        second.wrapperGainToSfx,
        'cross-cue resolved wrapperGainToSfx',
      ).gain.evaluateAt(3.982);
      expect(wrapperGain).toBeCloseTo(EXPECTED_TWO_ACCENT_BURST_SCALE, 6);

      audio.dispose();
    }
  });

  it('retains HORIZON_COLLISION_GAIN_SCALE (0.7) whenever no collision-free slot exists within maxHorizonSec', () => {
    const solo = measureSoloBaseline((audio) => audio.playShieldGainSfx(), 2.0);

    // Case 1: Both same-key (+0.044) and cross-cue (+0.022) exceed maxHorizonSec (4.000001).
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playShieldGainSfx({ delaySec: 1.98 })).toBe(true);

      const collided = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.98 }));
      expect(collided.played).toBe(true);
      expect(collided.earliestStart).toBeCloseTo(3.98, 6);
      const wrapperGain = requireDefined(
        collided.wrapperGainToSfx,
        'hard horizon wrapperGainToSfx',
      ).gain.evaluateAt(3.98);
      expect(wrapperGain).toBeCloseTo(
        EXPECTED_ONE_ACCENT_BURST_SCALE * HORIZON_COLLISION_GAIN_SCALE,
        6,
      );
      expect(collided.peakIntoSfx / solo.peakIntoSfx).toBeCloseTo(
        EXPECTED_ONE_ACCENT_BURST_SCALE * HORIZON_COLLISION_GAIN_SCALE,
        2,
      );

      audio.dispose();
    }

    // Case 2: Same-key hits horizon at 3.960; cross-cue candidate 3.982 clears same-key (3.938)
    // but collides with a cross-cue blocker at 3.975 (|3.982 - 3.975| = 0.007 < 0.02), and next 4.004 > maxHorizonSec.
    // Must stay at 3.960 AND retain 0.7x HORIZON_COLLISION_GAIN_SCALE!
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playShieldGainSfx({ delaySec: 1.938 })).toBe(true);
      expect(audio.playBuffGainSfx({ delaySec: 1.975 })).toBe(true);

      const blockedAtHorizon = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.96 }));
      expect(blockedAtHorizon.played).toBe(true);
      expect(blockedAtHorizon.earliestStart).toBeCloseTo(3.96, 6);
      const wrapperGain = requireDefined(
        blockedAtHorizon.wrapperGainToSfx,
        'blocked cross-cue horizon wrapperGainToSfx',
      ).gain.evaluateAt(3.96);
      expect(wrapperGain).toBeCloseTo(
        EXPECTED_TWO_ACCENT_BURST_SCALE * HORIZON_COLLISION_GAIN_SCALE,
        6,
      );

      audio.dispose();
    }

    // Case 3: No same-key entry, pure cross-cue collision right at horizon (3.990 + 0.022 > 4.000001).
    {
      const { ctx, audio } = createUnlockedAudio(2.0);
      expect(audio.playBuffGainSfx({ delaySec: 1.99 })).toBe(true);

      const crossOnlyCollided = captureCall(ctx, () => audio.playShieldGainSfx({ delaySec: 1.99 }));
      expect(crossOnlyCollided.played).toBe(true);
      expect(crossOnlyCollided.earliestStart).toBeCloseTo(3.99, 6);
      const wrapperGain = requireDefined(
        crossOnlyCollided.wrapperGainToSfx,
        'cross-only horizon wrapperGainToSfx',
      ).gain.evaluateAt(3.99);
      expect(wrapperGain).toBeCloseTo(
        EXPECTED_ONE_ACCENT_BURST_SCALE * HORIZON_COLLISION_GAIN_SCALE,
        6,
      );

      audio.dispose();
    }
  });
});
