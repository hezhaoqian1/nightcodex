import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AMBIENCE_FLOOR_THEMES,
  AUDIO_GAIN_DEFAULTS,
  mapBattleEventToSfx,
  NightcodexAudio,
  PENTATONIC_A_HZ,
  PENTATONIC_D_HZ,
  type AmbienceFloorTheme,
  type LandmarkRitualKind,
  type TrapTriggerKind,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (supports Safari fallback & suspend tracking)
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
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly writtenValues: number[] = [];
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
        // W3C Web Audio API §1.13.3: inspect only the immediately next event strictly after cancelTime;
        // cancel all events strictly after cancelTime and non-ramp events at cancelTime; only truncate
        // a ramp if the immediately next event is a ramp spanning across cancelTime.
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
          this.insertPoint({
            kind: nextEvent.kind,
            value: held,
            time: cancelTime,
          });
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
      throw new RangeError(`Invalid AudioParam.value assignment (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    this.writtenValues.push(value);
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
    this.writtenValues.push(value);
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
    this.writtenValues.push(value);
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

  public maxWrittenValue(): number {
    let maxVal = 0;
    for (const v of this.writtenValues) {
      if (Number.isFinite(v) && v > maxVal) {
        maxVal = v;
      }
    }
    return maxVal;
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
    this.stopCallCount += 1;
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
  public stopCallCount = 0;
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
    this.stopCallCount += 1;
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

interface MockAudioContextOptions {
  readonly initialState?: AudioContextState;
  readonly initialTimeSec?: number;
  readonly sampleRate?: number;
  readonly omitCancelAndHold?: boolean;
  readonly suspendBehavior?: 'resolve' | 'reject' | 'throw' | 'missing';
  readonly resumeBehavior?: 'resolve' | 'reject' | 'throw';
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
  public readonly sampleRate: number;
  public readonly destination = new MockDestinationNode();

  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly liveNodes = new Set<MockAudioNode>();
  public readonly runningSources = new Set<MockScheduledSource>();

  public resumeCallCount = 0;
  public suspendCallCount = 0;
  public closeCallCount = 0;
  public failOscillatorAfter = -1;

  public suspend?: () => Promise<void>;

  private readonly omitCancelAndHold: boolean;
  public resumeBehavior: 'resolve' | 'reject' | 'throw';

  constructor(options?: MockAudioContextOptions) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.omitCancelAndHold = options?.omitCancelAndHold ?? false;
    this.resumeBehavior = options?.resumeBehavior ?? 'resolve';

    const suspendBehavior = options?.suspendBehavior ?? 'resolve';
    if (suspendBehavior !== 'missing') {
      this.suspend = (): Promise<void> => {
        this.suspendCallCount += 1;
        if (suspendBehavior === 'throw') {
          throw new Error('Mock suspend() sync failure');
        }
        if (suspendBehavior === 'reject') {
          return Promise.reject(new Error('Mock suspend() rejected'));
        }
        if (this.state !== 'closed') {
          this.state = 'suspended';
        }
        return Promise.resolve();
      };
    }
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    this.resumeCallCount += 1;
    if (this.resumeBehavior === 'throw') {
      throw new Error('Mock resume() sync failure');
    }
    if (this.resumeBehavior === 'reject') {
      return Promise.reject(new Error('Mock resume() rejected'));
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
    if (this.failOscillatorAfter === 0) {
      this.failOscillatorAfter = -1;
      throw new Error('Injected mid-voice oscillator failure');
    }
    if (this.failOscillatorAfter > 0) {
      this.failOscillatorAfter -= 1;
    }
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

class MockOfflineAudioContext extends MockAudioContext {
  public startRendering(): Promise<MockAudioBuffer> {
    return Promise.resolve(new MockAudioBuffer(1, 128, this.sampleRate));
  }
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function findLastMatch<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined && predicate(item)) {
      return item;
    }
  }
  return undefined;
}

function getActiveAmbienceBed(ctx: MockAudioContext, ambienceGain: MockGainNode) {
  const bedFilter = requireDefined(ctx.biquadFilters.at(-1), 'bedFilter');
  const noiseSource = requireDefined(ctx.bufferSources.at(-1), 'noiseSource');
  const lfo = requireDefined(ctx.oscillators.at(-1), 'lfo');
  const lfoGain = requireDefined(
    findLastMatch(ctx.gains, (g) => g.connectionHistory.includes(bedFilter.frequency)),
    'lfoGain',
  );
  const bedGain = requireDefined(
    findLastMatch(ctx.gains, (g) => g.connectionHistory.includes(ambienceGain)),
    'bedGain',
  );
  return { noiseSource, bedFilter, lfo, lfoGain, bedGain };
}

function assertAllSourcesRouteToBus(
  sources: readonly MockScheduledSource[],
  voiceNodes: readonly MockAudioNode[],
  targetBus: MockAudioNode,
  forbiddenTargets: readonly MockAudioNode[],
): void {
  for (const node of voiceNodes) {
    for (const forbidden of forbiddenTargets) {
      expect(node.connectionHistory.includes(forbidden)).toBe(false);
    }
  }

  for (const source of sources) {
    const visited = new Set<MockAudioNode>();
    const queue: MockAudioNode[] = [source];
    let reachesTarget = false;
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);
      for (const next of current.connectionHistory) {
        if (next === targetBus) {
          reachesTarget = true;
          break;
        }
        if (next instanceof MockAudioNode && !visited.has(next)) {
          queue.push(next);
        }
      }
      if (reachesTarget) {
        break;
      }
    }
    expect(reachesTarget).toBe(true);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

// =============================================================================
// 1. Track 2.2 — Floor-Theme Acoustic Texture (`setAmbienceFloorTheme`)
// =============================================================================

describe('Track 2.2 — Floor-Theme Acoustic Texture (setAmbienceFloorTheme)', () => {
  it('exports frozen AMBIENCE_FLOOR_THEMES, defaults to standard_lantern with unity multipliers, and enforces prototype-safe validation', () => {
    expect(Object.isFrozen(AMBIENCE_FLOOR_THEMES)).toBe(true);
    expect(AMBIENCE_FLOOR_THEMES).toEqual([
      'standard_lantern',
      'stele_mist',
      'patrol_lantern',
      'corrode_tide',
      'bell_echo',
    ]);

    const ctx = new MockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.getAmbienceFloorTheme()).toBe('standard_lantern');

    // Prototype-polluting, null, undefined, and unknown keys normalize safely to standard_lantern.
    audio.setAmbienceFloorTheme('stele_mist');
    expect(audio.getAmbienceFloorTheme()).toBe('stele_mist');
    for (const invalid of [
      null,
      undefined,
      '',
      'unknown_theme',
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'valueOf',
      42 as unknown as string,
      {} as unknown as string,
    ]) {
      expect(audio.setAmbienceFloorTheme(invalid)).toBe('standard_lantern');
      expect(audio.getAmbienceFloorTheme()).toBe('standard_lantern');
    }

    // Default standard_lantern matches exact baseline bed parameters identically.
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = ctx.getBusNodes();
    expect(audio.startAmbience('normal')).toBe(true);

    const { bedFilter, lfo, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);
    expect(bedFilter.frequency.evaluateAt(2.0)).toBe(300);
    expect(bedFilter.Q.evaluateAt(2.0)).toBeCloseTo(1.4, 6);
    expect(lfo.frequency.evaluateAt(2.0)).toBeCloseTo(1 / 14, 8);
    expect(lfoGain.gain.evaluateAt(2.0)).toBe(120);
    expect(bedGain.gain.evaluateAt(2.6)).toBeCloseTo(0.035, 6);

    audio.dispose();
  });

  it('gives each of the 5 floor themes distinct acoustic texture and smoothly morphs running bed over ~0.75s with 0 extra nodes (Chrome & Safari)', () => {
    vi.useFakeTimers();

    for (const omitCancelAndHold of [false, true]) {
      const ctx = new MockAudioContext({
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0); // t = 3.0 (settled)

      const bufCountInitial = ctx.bufferSources.length;
      const oscCountInitial = ctx.oscillators.length;
      const filterCountInitial = ctx.biquadFilters.length;
      const gainCountInitial = ctx.gains.length;

      const { bedFilter, lfo, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);
      const sampled = new Map<
        AmbienceFloorTheme,
        { freq: number; q: number; lfoFreq: number; lfoDepth: number; gain: number }
      >();
      sampled.set('standard_lantern', {
        freq: bedFilter.frequency.evaluateAt(3.0),
        q: bedFilter.Q.evaluateAt(3.0),
        lfoFreq: lfo.frequency.evaluateAt(3.0),
        lfoDepth: lfoGain.gain.evaluateAt(3.0),
        gain: bedGain.gain.evaluateAt(3.0),
      });

      const themesToCycle: readonly AmbienceFloorTheme[] = [
        'stele_mist',
        'patrol_lantern',
        'corrode_tide',
        'bell_echo',
      ];
      for (const theme of themesToCycle) {
        const startT = ctx.currentTime;
        const prevFreq = bedFilter.frequency.evaluateAt(startT);
        expect(audio.setAmbienceFloorTheme(theme)).toBe(theme);
        expect(audio.getAmbienceFloorTheme()).toBe(theme);

        // Zero extra nodes spawned during theme morph.
        expect(ctx.bufferSources.length).toBe(bufCountInitial);
        expect(ctx.oscillators.length).toBe(oscCountInitial);
        expect(ctx.biquadFilters.length).toBe(filterCountInitial);
        expect(ctx.gains.length).toBe(gainCountInitial);

        // Continuous anchor at startT (zero step click) and smooth ramp reaching target at startT + 0.75.
        expect(bedFilter.frequency.evaluateAt(startT)).toBeCloseTo(prevFreq, 6);
        const midFreq = bedFilter.frequency.evaluateAt(startT + 0.375);
        const endFreq = bedFilter.frequency.evaluateAt(startT + 0.75);
        expect(midFreq).toBeCloseTo((prevFreq + endFreq) * 0.5, 4);

        // Redundant call with identical theme schedules zero extra automation.
        const freqEventsBeforeNoop = bedFilter.frequency.events.length;
        expect(audio.setAmbienceFloorTheme(theme)).toBe(theme);
        expect(bedFilter.frequency.events.length).toBe(freqEventsBeforeNoop);

        ctx.advanceTime(1.0);
        sampled.set(theme, {
          freq: bedFilter.frequency.evaluateAt(ctx.currentTime),
          q: bedFilter.Q.evaluateAt(ctx.currentTime),
          lfoFreq: lfo.frequency.evaluateAt(ctx.currentTime),
          lfoDepth: lfoGain.gain.evaluateAt(ctx.currentTime),
          gain: bedGain.gain.evaluateAt(ctx.currentTime),
        });
      }

      // Verify distinct acoustic characters across all 5 floor themes.
      const standard = requireDefined(sampled.get('standard_lantern'), 'standard_lantern');
      const mist = requireDefined(sampled.get('stele_mist'), 'stele_mist');
      const patrol = requireDefined(sampled.get('patrol_lantern'), 'patrol_lantern');
      const tide = requireDefined(sampled.get('corrode_tide'), 'corrode_tide');
      const bell = requireDefined(sampled.get('bell_echo'), 'bell_echo');

      // Misty high air vs cavernous low undertow
      expect(mist.freq).toBeGreaterThan(standard.freq);
      expect(tide.freq).toBeLessThan(standard.freq);
      // Watchful rhythmic pulse
      expect(patrol.lfoFreq).toBeGreaterThan(standard.lfoFreq * 1.25);
      // Resonant bronze warmth
      expect(bell.q).toBeGreaterThan(standard.q * 1.3);
      // All 5 themes have unique filter center frequencies
      const uniqueFreqs = new Set([standard.freq, mist.freq, patrol.freq, tide.freq, bell.freq]);
      expect(uniqueFreqs.size).toBe(5);

      // Mid-morph interruption anchors continuously without step clicks.
      const interruptStart = ctx.currentTime;
      audio.setAmbienceFloorTheme('stele_mist'); // morphs bell -> mist over 0.75s
      ctx.advanceTime(0.25); // 1/3 through morph
      const inFlightFreq = bedFilter.frequency.evaluateAt(ctx.currentTime);
      expect(inFlightFreq).toBeCloseTo(bell.freq + (mist.freq - bell.freq) * (0.25 / 0.75), 4);
      audio.setAmbienceFloorTheme('corrode_tide');
      expect(bedFilter.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(inFlightFreq, 5);
      expect(bedFilter.frequency.evaluateAt(ctx.currentTime + 0.75)).toBeCloseTo(tide.freq, 4);
      expect(interruptStart).toBeGreaterThan(0);

      audio.dispose();
    }
  });

  it('enforces Nyquist clamping and reducedStimulus calm invariants across all 5 floor themes at low sample rates', () => {
    vi.useFakeTimers();

    for (const sampleRate of [800, 1600, 3000]) {
      const nyqCap = sampleRate * 0.45;
      const ctx = new MockAudioContext({ initialTimeSec: 1.0, sampleRate });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      const { bedFilter, lfo, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);

      for (const theme of AMBIENCE_FLOOR_THEMES) {
        audio.setAmbienceFloorTheme(theme);
        ctx.advanceTime(1.0);
        const center = bedFilter.frequency.evaluateAt(ctx.currentTime);
        const depth = lfoGain.gain.evaluateAt(ctx.currentTime);
        const lfoHz = lfo.frequency.evaluateAt(ctx.currentTime);

        expect(center).toBeGreaterThan(0);
        expect(center).toBeLessThanOrEqual(nyqCap + 1e-6);
        expect(center - depth).toBeGreaterThanOrEqual(20 - 1e-6);
        expect(center + depth).toBeLessThanOrEqual(nyqCap + 1e-6);
        expect(lfoHz).toBeGreaterThan(0);
        expect(lfoHz).toBeLessThanOrEqual(nyqCap + 1e-6);
      }

      // Under reducedStimulus, LFO depth drops to 0 and bedGain stays <= 0.02 across all themes & modes.
      audio.setReducedStimulus(true);
      for (const mode of ['normal', 'boss'] as const) {
        audio.startAmbience(mode);
        for (const theme of AMBIENCE_FLOOR_THEMES) {
          audio.setAmbienceFloorTheme(theme);
          ctx.advanceTime(1.2);
          expect(lfoGain.gain.evaluateAt(ctx.currentTime)).toBeCloseTo(0, 6);
          expect(bedGain.gain.evaluateAt(ctx.currentTime)).toBeLessThanOrEqual(0.02);
        }
      }

      audio.dispose();
    }
  });

  it.each([false, true])(
    'never overshoots Nyquist or 20Hz floor when setReducedStimulus(false) fires mid-morph at low sample rates (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();

      // Case 1: sr = 800 (nyqCap = 360), theme morph stele_mist (360Hz) -> corrode_tide (216Hz, 0.75s)
      // Case 2: sr = 500 (nyqCap = 225, true Nyquist = 250), mode+theme morph standard_lantern (225Hz) -> boss + corrode_tide (168.48Hz, 0.95s)
      const cases = [
        { sampleRate: 800, modeMorph: false, morphDurationSec: 0.75 },
        { sampleRate: 500, modeMorph: true, morphDurationSec: 0.95 },
      ] as const;

      for (const testCase of cases) {
        const nyqCap = testCase.sampleRate * 0.45;
        const trueNyquist = testCase.sampleRate * 0.5;
        const ctx = new MockAudioContext({
          initialTimeSec: 2.0,
          sampleRate: testCase.sampleRate,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus: true,
        });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = ctx.getBusNodes();
        if (!testCase.modeMorph) {
          audio.setAmbienceFloorTheme('stele_mist');
        }
        expect(audio.startAmbience('normal')).toBe(true);
        ctx.advanceTime(1.0); // t = 3.0 (settled at nyqCap with lfoDepth = 0)

        const { bedFilter, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);
        expect(bedFilter.frequency.evaluateAt(3.0)).toBeCloseTo(nyqCap, 6);
        expect(lfoGain.gain.evaluateAt(3.0)).toBeCloseTo(0, 6);

        // Start downward morph from nyqCap, then uncalm mid-morph at +0.05s.
        audio.setAmbienceFloorTheme('corrode_tide');
        if (testCase.modeMorph) {
          expect(audio.startAmbience('boss')).toBe(true);
        }
        ctx.advanceTime(0.05); // t = 3.05
        audio.setReducedStimulus(false);

        // Sample densely across the entire morph window: filterFreq ± lfoDepth must stay in [20, nyqCap].
        for (let step = 0; step <= 60; step += 1) {
          const t = 3.05 + step * 0.02;
          const center = bedFilter.frequency.evaluateAt(t);
          const depth = lfoGain.gain.evaluateAt(t);
          expect(center - depth).toBeGreaterThanOrEqual(20 - 1e-6);
          expect(center + depth).toBeLessThanOrEqual(nyqCap + 1e-6);
          expect(center + depth).toBeLessThan(trueNyquist);
        }

        // bedGain still reaches uncalmed target in 0.25s while lfoDepth finishes cleanly by morph end.
        expect(bedGain.gain.evaluateAt(3.05 + 0.25)).toBeGreaterThan(0.03);
        expect(lfoGain.gain.evaluateAt(3.0 + testCase.morphDurationSec)).toBeGreaterThan(50);

        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'never overshoots Nyquist when setReducedStimulus(true) fires late in an upward morph at low sample rates (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();

      // sr = 800 (nyqCap = 360, true Nyquist = 400): corrode_tide (216Hz, depth 86.4Hz) -> stele_mist (360Hz, depth 0Hz) on [3.0, 3.75].
      // Firing setReducedStimulus(true) at t = 3.625 (0.125s < 0.25s left) must clamp lfoEndSec <= 3.75 so center + depth <= 360 everywhere.
      const sampleRate = 800;
      const nyqCap = sampleRate * 0.45; // 360
      const trueNyquist = sampleRate * 0.5; // 400
      const ctx = new MockAudioContext({
        initialTimeSec: 2.0,
        sampleRate,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      audio.setAmbienceFloorTheme('corrode_tide');
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0); // t = 3.0 (settled at 216Hz, lfoDepth = 86.4Hz)

      const { bedFilter, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);
      expect(bedFilter.frequency.evaluateAt(3.0)).toBeCloseTo(216, 6);
      expect(lfoGain.gain.evaluateAt(3.0)).toBeCloseTo(86.4, 6);

      // Upward morph corrode_tide -> stele_mist over [3.0, 3.75].
      audio.setAmbienceFloorTheme('stele_mist');
      ctx.advanceTime(0.625); // t = 3.625 (0.125s remaining < 0.25s calm ramp)
      audio.setReducedStimulus(true);

      // Sample densely across [3.625, 4.0]: filterFreq ± lfoDepth must stay within [20, nyqCap] (especially at t = 3.75).
      for (let step = 0; step <= 40; step += 1) {
        const t = 3.625 + step * 0.01;
        const center = bedFilter.frequency.evaluateAt(t);
        const depth = lfoGain.gain.evaluateAt(t);
        expect(center - depth).toBeGreaterThanOrEqual(20 - 1e-6);
        expect(center + depth).toBeLessThanOrEqual(nyqCap + 1e-6);
        expect(center + depth).toBeLessThan(trueNyquist);
      }

      expect(bedFilter.frequency.evaluateAt(3.75)).toBeCloseTo(nyqCap, 6);
      expect(lfoGain.gain.evaluateAt(3.75)).toBeCloseTo(0, 6);
      expect(bedGain.gain.evaluateAt(3.625 + 0.25)).toBeLessThanOrEqual(0.02);

      audio.dispose();
    },
  );

  it('keeps morphAmbienceBed LFO frequency strictly positive and finite under degenerate and subnormal sample rates', () => {
    vi.useFakeTimers();

    for (const sampleRate of [Number.MIN_VALUE, 1e-320, 0.0001, 20]) {
      const ctx = new MockAudioContext({ initialTimeSec: 2.0, sampleRate });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      const { lfo, bedFilter } = getActiveAmbienceBed(ctx, ambienceGain);

      audio.setAmbienceFloorTheme('stele_mist');
      ctx.advanceTime(0.2);
      audio.setAmbienceFloorTheme('corrode_tide');
      ctx.advanceTime(0.2);
      expect(audio.startAmbience('boss')).toBe(true);
      ctx.advanceTime(0.2);
      audio.setAmbienceFloorTheme('patrol_lantern');

      const nyqCap = sampleRate * 0.45;
      const expectedUpper = Math.max(Number.MIN_VALUE, nyqCap);
      for (const written of lfo.frequency.writtenValues) {
        expect(Number.isFinite(written)).toBe(true);
        expect(written).toBeGreaterThan(0);
        expect(written).toBeLessThanOrEqual(expectedUpper + 1e-12);
      }
      for (const written of bedFilter.frequency.writtenValues) {
        expect(Number.isFinite(written)).toBe(true);
        expect(written).toBeGreaterThan(0);
      }
      expect(lfo.frequency.evaluateAt(ctx.currentTime)).toBeGreaterThan(0);
      expect(Number.isFinite(lfo.frequency.evaluateAt(ctx.currentTime))).toBe(true);

      audio.dispose();
    }
  });

  it.each([false, true])(
    'recovers cleanly when retrying setReducedStimulus(true) after a transient bedGain morph fault and forces full 5-param resync when bed is desynced (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();

      // (a) Transient throw on bedGain.gain.linearRampToValueAtTime during setReducedStimulus(true)
      //     -> retrying same setReducedStimulus(true) recovers bedGain & lfoGain cleanly!
      const ctxCalm = new MockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioCalm = new NightcodexAudio({
        createContext: () => ctxCalm.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioCalm.unlock()).toBe(true);
      const busCalm = ctxCalm.getBusNodes();
      expect(audioCalm.startAmbience('normal')).toBe(true);
      ctxCalm.advanceTime(1.0); // t = 3.0 (settled: bedGain = 0.035, lfoGain = 120)

      const calmBed = getActiveAmbienceBed(ctxCalm, busCalm.ambienceGain);
      const origBedGainLin = calmBed.bedGain.gain.linearRampToValueAtTime.bind(calmBed.bedGain.gain);
      calmBed.bedGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected transient bedGain morph fault');
      };

      expect(() => audioCalm.setReducedStimulus(true)).not.toThrow();
      expect(audioCalm.isReducedStimulus()).toBe(true);
      calmBed.bedGain.gain.linearRampToValueAtTime = origBedGainLin;

      // Fault aborted morph before bedGain/lfoGain reached calm targets.
      expect(calmBed.bedGain.gain.evaluateAt(3.25)).toBeCloseTo(0.035, 6);
      expect(calmBed.lfoGain.gain.evaluateAt(3.25)).toBeCloseTo(120, 6);

      // Same-value retry setReducedStimulus(true) at t = 3.05 must resync smoothly to calm targets.
      ctxCalm.advanceTime(0.05); // t = 3.05
      audioCalm.setReducedStimulus(true);
      expect(calmBed.bedGain.gain.evaluateAt(3.05)).toBeCloseTo(0.035, 6);
      expect(calmBed.bedGain.gain.evaluateAt(3.3)).toBeCloseTo(0.015, 6);
      expect(calmBed.lfoGain.gain.evaluateAt(3.05)).toBeCloseTo(120, 6);
      expect(calmBed.lfoGain.gain.evaluateAt(3.3)).toBeCloseTo(0, 6);

      // Once recovered (bed.desynced === false), another redundant setReducedStimulus(true) is a strict no-op.
      const calmGainEvents = calmBed.bedGain.gain.events.length;
      const calmLfoEvents = calmBed.lfoGain.gain.events.length;
      audioCalm.setReducedStimulus(true);
      expect(calmBed.bedGain.gain.events).toHaveLength(calmGainEvents);
      expect(calmBed.lfoGain.gain.events).toHaveLength(calmLfoEvents);

      // Also verify full 5-param resync when a theme morph faults and setReducedStimulus(false) follows:
      // even though applyAmbienceReducedStimulus passes bedGainAndLfoOnly: true, bed.desynced forces full 5-param morph!
      ctxCalm.advanceTime(0.5); // t = 3.55
      const origCalmFreqLin = calmBed.bedFilter.frequency.linearRampToValueAtTime.bind(
        calmBed.bedFilter.frequency,
      );
      calmBed.bedFilter.frequency.linearRampToValueAtTime = () => {
        throw new Error('Injected transient theme fault before calm toggle');
      };
      expect(audioCalm.setAmbienceFloorTheme('stele_mist')).toBe('stele_mist'); // fails at 300Hz, bed.desynced = true
      calmBed.bedFilter.frequency.linearRampToValueAtTime = origCalmFreqLin;
      expect(calmBed.bedFilter.frequency.evaluateAt(4.5)).toBeCloseTo(300, 4);

      audioCalm.setReducedStimulus(false); // must force full 5-param morph to stele_mist (384Hz) as well!
      expect(calmBed.bedFilter.frequency.evaluateAt(3.55)).toBeCloseTo(300, 4);
      expect(calmBed.bedFilter.frequency.evaluateAt(3.55 + 0.25)).toBeCloseTo(384, 4);
      expect(calmBed.bedFilter.Q.evaluateAt(3.55 + 0.25)).toBeCloseTo(1.4 * 0.85, 4);
      expect(calmBed.lfo.frequency.evaluateAt(3.55 + 0.25)).toBeCloseTo((1 / 14) * 0.82, 6);
      audioCalm.dispose();
    },
  );

  it.each([false, true])(
    'anchors subsequent theme morph from live filter frequency without vertical step click after a transient bedFilter fault and recovers on same-theme/same-mode retries (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();

      // (b) Transient throw on bedFilter.frequency.linearRampToValueAtTime mid-morph
      //     -> subsequent theme morph anchors from live frequency (zero vertical step click),
      //        and same-theme / same-mode retries recover after a transient morph fault.
      const ctxTheme = new MockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioTheme = new NightcodexAudio({ createContext: () => ctxTheme.asAudioContext() });
      expect(audioTheme.unlock()).toBe(true);
      const busTheme = ctxTheme.getBusNodes();
      expect(audioTheme.startAmbience('normal')).toBe(true);
      ctxTheme.advanceTime(1.0); // t = 3.0 (standard_lantern: 300Hz)

      const themeBed = getActiveAmbienceBed(ctxTheme, busTheme.ambienceGain);
      expect(audioTheme.setAmbienceFloorTheme('stele_mist')).toBe('stele_mist'); // [3.0, 3.75]: 300 -> 384Hz
      ctxTheme.advanceTime(0.25); // t = 3.25 (live freq = 328Hz)
      expect(themeBed.bedFilter.frequency.evaluateAt(3.25)).toBeCloseTo(328, 4);

      const origFreqLin = themeBed.bedFilter.frequency.linearRampToValueAtTime.bind(
        themeBed.bedFilter.frequency,
      );
      themeBed.bedFilter.frequency.linearRampToValueAtTime = () => {
        throw new Error('Injected transient bedFilter frequency fault');
      };
      // Cancels [3.0, 3.75] and holds 328Hz at 3.25, then throws before ramping to corrode_tide (216Hz).
      expect(audioTheme.setAmbienceFloorTheme('corrode_tide')).toBe('corrode_tide');
      themeBed.bedFilter.frequency.linearRampToValueAtTime = origFreqLin;

      // Advance to t = 3.75: hardware frequency is still frozen at 328Hz (stale filterFreqRamp thinks 384Hz!).
      ctxTheme.advanceTime(0.5); // t = 3.75
      expect(themeBed.bedFilter.frequency.evaluateAt(3.75 - 1e-6)).toBeCloseTo(328, 4);

      // Next theme morph to bell_echo (276Hz) must anchor from live 328Hz (ZERO +56Hz vertical step click!).
      expect(audioTheme.setAmbienceFloorTheme('bell_echo')).toBe('bell_echo');
      expect(themeBed.bedFilter.frequency.evaluateAt(3.75 - 1e-6)).toBeCloseTo(328, 4);
      expect(themeBed.bedFilter.frequency.evaluateAt(3.75)).toBeCloseTo(328, 4);
      expect(themeBed.bedFilter.frequency.evaluateAt(3.75 + 0.375)).toBeCloseTo((328 + 276) * 0.5, 4);
      expect(themeBed.bedFilter.frequency.evaluateAt(4.5)).toBeCloseTo(276, 4);

      // Same-theme retry after transient fault recovers cleanly, then becomes a no-op once synced.
      ctxTheme.advanceTime(1.0); // t = 4.75 (settled at bell_echo: 276Hz)
      themeBed.bedFilter.frequency.linearRampToValueAtTime = () => {
        throw new Error('Injected transient theme retry fault');
      };
      expect(audioTheme.setAmbienceFloorTheme('corrode_tide')).toBe('corrode_tide');
      themeBed.bedFilter.frequency.linearRampToValueAtTime = origFreqLin;
      expect(themeBed.bedFilter.frequency.evaluateAt(5.5)).toBeCloseTo(276, 4);

      ctxTheme.advanceTime(0.05); // t = 4.80
      expect(audioTheme.setAmbienceFloorTheme('corrode_tide')).toBe('corrode_tide');
      expect(themeBed.bedFilter.frequency.evaluateAt(4.8)).toBeCloseTo(276, 4);
      expect(themeBed.bedFilter.frequency.evaluateAt(5.55)).toBeCloseTo(216, 4);

      const themeEventsAfterSync = themeBed.bedFilter.frequency.events.length;
      expect(audioTheme.setAmbienceFloorTheme('corrode_tide')).toBe('corrode_tide');
      expect(themeBed.bedFilter.frequency.events).toHaveLength(themeEventsAfterSync);

      // Same-mode retry on non-fadeout startAmbience('boss') recovers cleanly, then becomes a no-op once synced.
      ctxTheme.advanceTime(1.0); // t = 5.80 (settled at corrode_tide normal: 216Hz)
      themeBed.bedFilter.frequency.linearRampToValueAtTime = () => {
        throw new Error('Injected transient mode retry fault');
      };
      expect(audioTheme.startAmbience('boss')).toBe(true);
      themeBed.bedFilter.frequency.linearRampToValueAtTime = origFreqLin;
      expect(themeBed.bedFilter.frequency.evaluateAt(6.75)).toBeCloseTo(216, 4);

      ctxTheme.advanceTime(0.05); // t = 5.85
      expect(audioTheme.startAmbience('boss')).toBe(true);
      expect(themeBed.bedFilter.frequency.evaluateAt(5.85)).toBeCloseTo(216, 4);
      expect(themeBed.bedFilter.frequency.evaluateAt(6.8)).toBeCloseTo(300 * 0.78 * 0.72, 4);

      const modeEventsAfterSync = themeBed.bedFilter.frequency.events.length;
      expect(audioTheme.startAmbience('boss')).toBe(true);
      expect(themeBed.bedFilter.frequency.events).toHaveLength(modeEventsAfterSync);

      // While fadeOutAmbience is active, same-value theme/calm retries must NOT resurrect bedGain even if desynced.
      ctxTheme.advanceTime(1.0); // t = 6.85
      themeBed.bedFilter.frequency.linearRampToValueAtTime = () => {
        throw new Error('Injected fault before fadeOut');
      };
      audioTheme.setAmbienceFloorTheme('stele_mist');
      themeBed.bedFilter.frequency.linearRampToValueAtTime = origFreqLin;
      audioTheme.fadeOutAmbience(0.4); // ramps bedGain -> 0 on [6.85, 7.25]
      audioTheme.setAmbienceFloorTheme('stele_mist');
      audioTheme.setReducedStimulus(false);
      expect(themeBed.bedGain.gain.evaluateAt(7.25)).toBeCloseTo(0, 6);

      audioTheme.dispose();
    },
  );

  it('gives all 5 floor themes distinct normal-mode guqin voicing, LP cutoff, decay, 2nd harmonic sheen, and bounded cadence with 0 extra AudioNodes and 0 leaks', () => {
    vi.useFakeTimers();

    const fullNormalPool = new Set<number>([
      PENTATONIC_D_HZ.A3,
      PENTATONIC_D_HZ.C4,
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.C5,
      PENTATONIC_D_HZ.D5,
    ]);

    const expectedProfiles: Record<
      AmbienceFloorTheme,
      {
        readonly pool: readonly number[];
        readonly lpHz: number;
        readonly decaySec: number;
        readonly harmGainMul: number;
        readonly harmEndSec: number;
        readonly minDelayMs: number;
        readonly maxDelayMs: number;
      }
    > = {
      standard_lantern: {
        pool: [
          PENTATONIC_D_HZ.A3,
          PENTATONIC_D_HZ.C4,
          PENTATONIC_D_HZ.D4,
          PENTATONIC_D_HZ.F4,
          PENTATONIC_D_HZ.G4,
          PENTATONIC_D_HZ.A4,
          PENTATONIC_D_HZ.C5,
          PENTATONIC_D_HZ.D5,
        ],
        lpHz: 1800,
        decaySec: 1.4,
        harmGainMul: 1.0,
        harmEndSec: 0.85,
        minDelayMs: 6000,
        maxDelayMs: 14000,
      },
      stele_mist: {
        pool: [
          PENTATONIC_D_HZ.D4,
          PENTATONIC_D_HZ.F4,
          PENTATONIC_D_HZ.A4,
          PENTATONIC_D_HZ.C5,
          PENTATONIC_D_HZ.D5,
        ],
        lpHz: 2050,
        decaySec: 1.75,
        harmGainMul: 1.18,
        harmEndSec: 1.08,
        minDelayMs: 7000,
        maxDelayMs: 14000,
      },
      patrol_lantern: {
        pool: [
          PENTATONIC_D_HZ.A3,
          PENTATONIC_D_HZ.C4,
          PENTATONIC_D_HZ.D4,
          PENTATONIC_D_HZ.F4,
          PENTATONIC_D_HZ.G4,
        ],
        lpHz: 1250,
        decaySec: 1.05,
        harmGainMul: 0.85,
        harmEndSec: 0.62,
        minDelayMs: 6000,
        maxDelayMs: 11500,
      },
      corrode_tide: {
        pool: [
          PENTATONIC_D_HZ.A3,
          PENTATONIC_D_HZ.C4,
          PENTATONIC_D_HZ.D4,
          PENTATONIC_D_HZ.G4,
        ],
        lpHz: 980,
        decaySec: 1.55,
        harmGainMul: 0.65,
        harmEndSec: 0.72,
        minDelayMs: 6500,
        maxDelayMs: 13500,
      },
      bell_echo: {
        pool: [
          PENTATONIC_D_HZ.D4,
          PENTATONIC_D_HZ.G4,
          PENTATONIC_D_HZ.A4,
          PENTATONIC_D_HZ.C5,
          PENTATONIC_D_HZ.D5,
        ],
        lpHz: 2250,
        decaySec: 1.95,
        harmGainMul: 1.3,
        harmEndSec: 1.25,
        minDelayMs: 6500,
        maxDelayMs: 13500,
      },
    };

    const measuredByTheme = new Map<
      AmbienceFloorTheme,
      {
        lpHz: number;
        decaySec: number;
        harmPeak: number;
        harmEndSec: number;
        observedNotes: Set<number>;
      }
    >();

    for (const theme of AMBIENCE_FLOOR_THEMES) {
      const spec = expectedProfiles[theme];
      const allowedSet = new Set<number>(spec.pool);
      for (const hz of spec.pool) {
        expect(fullNormalPool.has(hz), `${theme} note ${hz} must be in AMBIENCE_NOTES_NORMAL_HZ`).toBe(
          true,
        );
      }

      const ctx = new MockAudioContext({ initialTimeSec: 2.0, sampleRate: 44100 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const bus = ctx.getBusNodes();
      expect(audio.setAmbienceFloorTheme(theme)).toBe(theme);
      expect(audio.startAmbience('normal')).toBe(true);
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      const observedNotes = new Set<number>();
      const sequence: number[] = [];
      let measuredLpHz = 0;
      let measuredDecaySec = 0;
      let measuredHarmPeak = 0;
      let measuredHarmEndSec = 0;

      for (let i = 0; i < 36; i += 1) {
        const wallBefore = Date.now();
        const nodesBefore = ctx.allNodes.length;
        const oscsBefore = ctx.oscillators.length;
        const filtersBefore = ctx.biquadFilters.length;
        const gainsBefore = ctx.gains.length;

        vi.advanceTimersToNextTimer();
        const elapsedMs = Date.now() - wallBefore;
        expect(elapsedMs, `${theme}[${i}] delay >= 6000ms`).toBeGreaterThanOrEqual(6000);
        expect(elapsedMs, `${theme}[${i}] delay <= 14000ms`).toBeLessThanOrEqual(14000);
        expect(elapsedMs, `${theme}[${i}] delay >= minDelayMs`).toBeGreaterThanOrEqual(
          spec.minDelayMs,
        );
        expect(elapsedMs, `${theme}[${i}] delay <= maxDelayMs`).toBeLessThanOrEqual(
          spec.maxDelayMs,
        );

        const spawnedNodes = ctx.allNodes.slice(nodesBefore);
        const spawnedOscs = ctx.oscillators.slice(oscsBefore);
        const spawnedFilters = ctx.biquadFilters.slice(filtersBefore);
        const spawnedGains = ctx.gains.slice(gainsBefore);

        // Zero extra AudioNodes: exact 2 oscillators, 1 LP filter, 2 gain nodes = 5 nodes total.
        expect(spawnedOscs, `${theme}[${i}] osc count`).toHaveLength(2);
        expect(spawnedFilters, `${theme}[${i}] filter count`).toHaveLength(1);
        expect(spawnedGains, `${theme}[${i}] gain count`).toHaveLength(2);
        expect(spawnedNodes, `${theme}[${i}] total node count`).toHaveLength(5);

        assertAllSourcesRouteToBus(spawnedOscs, spawnedNodes, bus.ambienceGain, [
          bus.sfxGain,
          bus.masterGain,
          bus.compressor,
          ctx.destination,
        ]);

        const lp = requireDefined(spawnedFilters[0], `${theme}[${i}] lp`);
        const fund = requireDefined(spawnedOscs[0], `${theme}[${i}] fund`);
        const harm = requireDefined(spawnedOscs[1], `${theme}[${i}] harm`);
        const fundGain = requireDefined(spawnedGains[0], `${theme}[${i}] fundGain`);
        const harmGain = requireDefined(spawnedGains[1], `${theme}[${i}] harmGain`);
        const t = ctx.currentTime;

        const noteHz = fund.frequency.evaluateAt(t);
        expect(allowedSet.has(noteHz), `${theme}[${i}] note ${noteHz} in pool`).toBe(true);
        expect(harm.frequency.evaluateAt(t)).toBeCloseTo(noteHz * 2, 4);
        observedNotes.add(noteHz);
        sequence.push(noteHz);

        // LP cutoff, intrinsic pre-start initialization, Q=0.7, ceiling < 2500Hz.
        const lpHz = lp.frequency.evaluateAt(t);
        expect(lp.frequency.evaluateAt(0)).toBeCloseTo(spec.lpHz, 6);
        expect(lpHz).toBeCloseTo(spec.lpHz, 6);
        expect(lpHz).toBeLessThan(2500);
        expect(lp.Q.evaluateAt(t)).toBeCloseTo(0.7, 6);

        // Fundamental envelope: peak 0.043 at t+0.03, exp decay to t+0.03+decaySec, stop at +0.01.
        expect(fundGain.gain.maxWrittenValue()).toBeCloseTo(0.043, 6);
        const fundExpEvent = requireDefined(
          fundGain.gain.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
          `${theme}[${i}] fund expRamp`,
        );
        const decaySec = fundExpEvent.time - (t + 0.03);
        expect(decaySec).toBeCloseTo(spec.decaySec, 6);
        expect(requireDefined(fund.stopTime, `${theme}[${i}] fund.stopTime`)).toBeCloseTo(
          t + 0.03 + spec.decaySec + 0.01,
          6,
        );

        // 2nd harmonic envelope: peak 0.007 * harmGainMul, exp decay to t+harmEndSec, stop at +0.01.
        const expectedHarmPeak = 0.007 * spec.harmGainMul;
        const harmPeak = harmGain.gain.maxWrittenValue();
        expect(harmPeak).toBeCloseTo(expectedHarmPeak, 6);
        expect(0.043 + harmPeak).toBeLessThanOrEqual(0.055);
        const harmExpEvent = requireDefined(
          harmGain.gain.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
          `${theme}[${i}] harm expRamp`,
        );
        const harmEndSec = harmExpEvent.time - t;
        expect(harmEndSec).toBeCloseTo(spec.harmEndSec, 6);
        expect(requireDefined(harm.stopTime, `${theme}[${i}] harm.stopTime`)).toBeCloseTo(
          t + spec.harmEndSec + 0.01,
          6,
        );

        measuredLpHz = lpHz;
        measuredDecaySec = decaySec;
        measuredHarmPeak = harmPeak;
        measuredHarmEndSec = harmEndSec;

        // Clean onended teardown leaks 0 nodes/sources.
        fund.triggerEnded();
        harm.triggerEnded();
        for (const node of spawnedNodes) {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
          expect(ctx.liveNodes.has(node)).toBe(false);
        }
        expect(ctx.liveNodes.size).toBe(9);
        expect(ctx.runningSources.size).toBe(2);
        ctx.advanceTime(2.5);
      }

      // Every note in the floor's pool appeared and no two consecutive notes repeated.
      expect(observedNotes.size, `${theme} exercises full pitch pool`).toBe(spec.pool.length);
      for (let i = 1; i < sequence.length; i += 1) {
        expect(sequence[i], `${theme} non-repeating consecutive note [${i}]`).not.toBe(
          sequence[i - 1],
        );
      }

      measuredByTheme.set(theme, {
        lpHz: measuredLpHz,
        decaySec: measuredDecaySec,
        harmPeak: measuredHarmPeak,
        harmEndSec: measuredHarmEndSec,
        observedNotes,
      });

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }

    // All 5 floor themes have strictly distinct LP cutoffs, decay durations, 2nd harmonic gains, and pitch pools.
    const std = requireDefined(measuredByTheme.get('standard_lantern'), 'standard_lantern');
    const mist = requireDefined(measuredByTheme.get('stele_mist'), 'stele_mist');
    const patrol = requireDefined(measuredByTheme.get('patrol_lantern'), 'patrol_lantern');
    const tide = requireDefined(measuredByTheme.get('corrode_tide'), 'corrode_tide');
    const bell = requireDefined(measuredByTheme.get('bell_echo'), 'bell_echo');

    // standard_lantern exact baseline check (combined peak 0.05, LP 1800Hz, decay 1.4s).
    expect(std.lpHz).toBeCloseTo(1800, 6);
    expect(std.decaySec).toBeCloseTo(1.4, 6);
    expect(0.043 + std.harmPeak).toBeCloseTo(0.05, 6);
    expect(std.harmEndSec).toBeCloseTo(0.85, 6);

    // Distinct acoustic ordering across all 5 floors.
    expect(tide.lpHz).toBeLessThan(patrol.lpHz);
    expect(patrol.lpHz).toBeLessThan(std.lpHz);
    expect(std.lpHz).toBeLessThan(mist.lpHz);
    expect(mist.lpHz).toBeLessThan(bell.lpHz);

    expect(patrol.decaySec).toBeLessThan(std.decaySec);
    expect(std.decaySec).toBeLessThan(tide.decaySec);
    expect(tide.decaySec).toBeLessThan(mist.decaySec);
    expect(mist.decaySec).toBeLessThan(bell.decaySec);

    expect(tide.harmPeak).toBeLessThan(patrol.harmPeak);
    expect(patrol.harmPeak).toBeLessThan(std.harmPeak);
    expect(std.harmPeak).toBeLessThan(mist.harmPeak);
    expect(mist.harmPeak).toBeLessThan(bell.harmPeak);

    const poolSignatures = new Set(
      AMBIENCE_FLOOR_THEMES.map((t) =>
        [...requireDefined(measuredByTheme.get(t), t).observedNotes].sort((a, b) => a - b).join(','),
      ),
    );
    expect(poolSignatures.size).toBe(5);
  });

  it('keeps boss mode strictly on AMBIENCE_NOTES_BOSS_HZ across floor themes and enforces fundamental-only calm mode (1 osc / 3 nodes) with CALM LP & gain scaling across all 5 floor themes', () => {
    vi.useFakeTimers();

    // 1. Boss mode keeps PENTATONIC_A_HZ (including E4/E5, excluding normal-only F4/D5) even on non-default floor themes.
    const bossPool = new Set<number>(Object.values(PENTATONIC_A_HZ));
    for (const bossCase of [
      { theme: 'corrode_tide' as const, expectedLpHz: 980, expectedDecaySec: 1.55 },
      { theme: 'bell_echo' as const, expectedLpHz: 2250, expectedDecaySec: 1.95 },
    ]) {
      const ctx = new MockAudioContext({ initialTimeSec: 2.0, sampleRate: 44100 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      audio.setAmbienceFloorTheme(bossCase.theme);
      expect(audio.startAmbience('boss')).toBe(true);

      const bossNotes: number[] = [];
      for (let i = 0; i < 24; i += 1) {
        const nodesBefore = ctx.allNodes.length;
        const oscsBefore = ctx.oscillators.length;
        const filtersBefore = ctx.biquadFilters.length;
        vi.advanceTimersToNextTimer();

        const spawnedNodes = ctx.allNodes.slice(nodesBefore);
        const spawnedOscs = ctx.oscillators.slice(oscsBefore);
        const lp = requireDefined(ctx.biquadFilters[filtersBefore], `${bossCase.theme} boss lp`);
        expect(spawnedOscs).toHaveLength(2);
        expect(spawnedNodes).toHaveLength(5);

        const fund = requireDefined(spawnedOscs[0], `${bossCase.theme} boss fund`);
        const harm = requireDefined(spawnedOscs[1], `${bossCase.theme} boss harm`);
        const noteHz = fund.frequency.evaluateAt(ctx.currentTime);
        expect(bossPool.has(noteHz)).toBe(true);
        expect(noteHz).not.toBe(PENTATONIC_D_HZ.F4);
        expect(noteHz).not.toBe(PENTATONIC_D_HZ.D5);
        expect(lp.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(bossCase.expectedLpHz, 6);
        expect(requireDefined(fund.stopTime, 'boss fund stopTime')).toBeCloseTo(
          ctx.currentTime + 0.03 + bossCase.expectedDecaySec + 0.01,
          6,
        );
        bossNotes.push(noteHz);

        fund.triggerEnded();
        harm.triggerEnded();
        ctx.advanceTime(2.5);
      }

      expect(bossNotes.some((hz) => hz === PENTATONIC_A_HZ.E4 || hz === PENTATONIC_A_HZ.E5)).toBe(
        true,
      );
      for (let i = 1; i < bossNotes.length; i += 1) {
        expect(bossNotes[i]).not.toBe(bossNotes[i - 1]);
      }
      audio.dispose();
    }

    // 2. reducedStimulus = true: all 5 floor themes stay strictly fundamental-only (1 osc / 3 nodes),
    //    scale LP cutoff by CALM_COMBAT_FILTER_SCALE (0.72), apply AMBIENCE_GUQIN_CALM_GAIN_SCALE (0.45),
    //    and clamp cleanly at low sampleRate (2400Hz).
    const calmExpected: Record<
      AmbienceFloorTheme,
      { readonly lpHz: number; readonly decaySec: number; readonly normalCombinedPeak: number }
    > = {
      standard_lantern: { lpHz: 1800, decaySec: 1.4, normalCombinedPeak: 0.043 + 0.007 },
      stele_mist: { lpHz: 2050, decaySec: 1.75, normalCombinedPeak: 0.043 + 0.007 * 1.18 },
      patrol_lantern: { lpHz: 1250, decaySec: 1.05, normalCombinedPeak: 0.043 + 0.007 * 0.85 },
      corrode_tide: { lpHz: 980, decaySec: 1.55, normalCombinedPeak: 0.043 + 0.007 * 0.65 },
      bell_echo: { lpHz: 2250, decaySec: 1.95, normalCombinedPeak: 0.043 + 0.007 * 1.3 },
    };

    for (const theme of AMBIENCE_FLOOR_THEMES) {
      const spec = calmExpected[theme];
      const ctx = new MockAudioContext({ initialTimeSec: 2.0, sampleRate: 44100 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audio.unlock()).toBe(true);
      audio.setAmbienceFloorTheme(theme);
      expect(audio.startAmbience('normal')).toBe(true);

      for (let i = 0; i < 4; i += 1) {
        const nodesBefore = ctx.allNodes.length;
        const oscsBefore = ctx.oscillators.length;
        const filtersBefore = ctx.biquadFilters.length;
        const gainsBefore = ctx.gains.length;
        vi.advanceTimersToNextTimer();

        const spawnedNodes = ctx.allNodes.slice(nodesBefore);
        const spawnedOscs = ctx.oscillators.slice(oscsBefore);
        const spawnedFilters = ctx.biquadFilters.slice(filtersBefore);
        const spawnedGains = ctx.gains.slice(gainsBefore);

        // Strictly fundamental-only: 1 osc, 1 LP filter, 1 gain = 3 total nodes (NO 2nd harmonic).
        expect(spawnedOscs, `${theme} calm osc count`).toHaveLength(1);
        expect(spawnedFilters, `${theme} calm filter count`).toHaveLength(1);
        expect(spawnedGains, `${theme} calm gain count`).toHaveLength(1);
        expect(spawnedNodes, `${theme} calm total node count`).toHaveLength(3);

        const lp = requireDefined(spawnedFilters[0], `${theme} calm lp`);
        const fund = requireDefined(spawnedOscs[0], `${theme} calm fund`);
        const fundGain = requireDefined(spawnedGains[0], `${theme} calm fundGain`);
        const t = ctx.currentTime;

        expect(lp.frequency.evaluateAt(t)).toBeCloseTo(spec.lpHz * 0.72, 6);
        expect(lp.frequency.evaluateAt(t)).toBeLessThan(spec.lpHz);
        const calmPeak = fundGain.gain.maxWrittenValue();
        expect(calmPeak).toBeCloseTo(0.043 * 0.45, 6);
        expect(calmPeak).toBeLessThan(spec.normalCombinedPeak * 0.55);
        expect(requireDefined(fund.stopTime, `${theme} calm fund stopTime`)).toBeCloseTo(
          t + 0.05 + spec.decaySec + 0.01,
          6,
        );

        fund.triggerEnded();
        expect(ctx.liveNodes.size).toBe(9);
        expect(ctx.runningSources.size).toBe(2);
        ctx.advanceTime(2.5);
      }

      audio.dispose();

      // Low sampleRate (2400Hz -> nyqCap = 1080Hz) clamps calm & normal LP strictly <= 1080Hz.
      const lowSrCtx = new MockAudioContext({ initialTimeSec: 1.0, sampleRate: 2400 });
      const lowSrAudio = new NightcodexAudio({
        createContext: () => lowSrCtx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(lowSrAudio.unlock()).toBe(true);
      lowSrAudio.setAmbienceFloorTheme(theme);
      expect(lowSrAudio.startAmbience('normal')).toBe(true);
      const lowFilterBefore = lowSrCtx.biquadFilters.length;
      vi.advanceTimersToNextTimer();
      const lowLp = requireDefined(lowSrCtx.biquadFilters[lowFilterBefore], `${theme} lowSr lp`);
      expect(lowLp.frequency.evaluateAt(1.0)).toBeLessThanOrEqual(2400 * 0.45 + 1e-6);
      lowSrAudio.dispose();
    }
  });

  it('switches subsequent guqin plucks seamlessly on live setAmbienceFloorTheme(corrode_tide -> bell_echo) with 0 extra bed nodes, 0 timer leaks, and preserved non-repeat guard', () => {
    vi.useFakeTimers();
    const ctx = new MockAudioContext({ initialTimeSec: 3.0, sampleRate: 44100 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = ctx.getBusNodes();

    const corrodePool = new Set<number>([
      PENTATONIC_D_HZ.A3,
      PENTATONIC_D_HZ.C4,
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
    ]);
    const bellPool = new Set<number>([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.C5,
      PENTATONIC_D_HZ.D5,
    ]);

    expect(audio.setAmbienceFloorTheme('corrode_tide')).toBe('corrode_tide');
    expect(audio.startAmbience('normal')).toBe(true);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    const initialBed = getActiveAmbienceBed(ctx, ambienceGain);
    const allNotes: number[] = [];

    // Phase 1: 8 plucks on corrode_tide
    for (let i = 0; i < 8; i += 1) {
      const wallBefore = Date.now();
      const nodesBefore = ctx.allNodes.length;
      const oscsBefore = ctx.oscillators.length;
      const filtersBefore = ctx.biquadFilters.length;
      const gainsBefore = ctx.gains.length;

      vi.advanceTimersToNextTimer();
      const elapsedMs = Date.now() - wallBefore;
      expect(elapsedMs).toBeGreaterThanOrEqual(6500);
      expect(elapsedMs).toBeLessThanOrEqual(13500);

      const spawnedNodes = ctx.allNodes.slice(nodesBefore);
      const spawnedOscs = ctx.oscillators.slice(oscsBefore);
      const lp = requireDefined(ctx.biquadFilters[filtersBefore], `corrode[${i}] lp`);
      const harmGain = requireDefined(ctx.gains[gainsBefore + 1], `corrode[${i}] harmGain`);
      const fund = requireDefined(spawnedOscs[0], `corrode[${i}] fund`);
      const harm = requireDefined(spawnedOscs[1], `corrode[${i}] harm`);

      expect(spawnedOscs).toHaveLength(2);
      expect(spawnedNodes).toHaveLength(5);
      const noteHz = fund.frequency.evaluateAt(ctx.currentTime);
      expect(corrodePool.has(noteHz)).toBe(true);
      expect(lp.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(980, 6);
      expect(harmGain.gain.maxWrittenValue()).toBeCloseTo(0.007 * 0.65, 6);
      expect(requireDefined(fund.stopTime, `corrode[${i}] stopTime`)).toBeCloseTo(
        ctx.currentTime + 0.03 + 1.55 + 0.01,
        6,
      );
      allNotes.push(noteHz);

      fund.triggerEnded();
      harm.triggerEnded();
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);
      ctx.advanceTime(2.5);
    }

    // Mid-session live theme switch: corrode_tide -> bell_echo (0 extra bed nodes, 0 extra timers)
    const bufCountBeforeSwitch = ctx.bufferSources.length;
    const oscCountBeforeSwitch = ctx.oscillators.length;
    const filterCountBeforeSwitch = ctx.biquadFilters.length;
    const gainCountBeforeSwitch = ctx.gains.length;

    expect(audio.setAmbienceFloorTheme('bell_echo')).toBe('bell_echo');
    expect(ctx.bufferSources.length).toBe(bufCountBeforeSwitch);
    expect(ctx.oscillators.length).toBe(oscCountBeforeSwitch);
    expect(ctx.biquadFilters.length).toBe(filterCountBeforeSwitch);
    expect(ctx.gains.length).toBe(gainCountBeforeSwitch);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    // Same underlying bed filter smoothly morphs toward bell_echo target (300 * 0.92 = 276Hz).
    expect(initialBed.bedFilter.frequency.evaluateAt(ctx.currentTime + 0.75)).toBeCloseTo(
      300 * 0.92,
      4,
    );

    // Phase 2: 18 plucks on bell_echo — very first pluck adopts bell_echo immediately & respects non-repeat guard.
    const bellObserved = new Set<number>();
    for (let i = 0; i < 18; i += 1) {
      const wallBefore = Date.now();
      const nodesBefore = ctx.allNodes.length;
      const oscsBefore = ctx.oscillators.length;
      const filtersBefore = ctx.biquadFilters.length;
      const gainsBefore = ctx.gains.length;

      vi.advanceTimersToNextTimer();
      const elapsedMs = Date.now() - wallBefore;
      expect(elapsedMs).toBeGreaterThanOrEqual(6500);
      expect(elapsedMs).toBeLessThanOrEqual(13500);

      const spawnedNodes = ctx.allNodes.slice(nodesBefore);
      const spawnedOscs = ctx.oscillators.slice(oscsBefore);
      const lp = requireDefined(ctx.biquadFilters[filtersBefore], `bell[${i}] lp`);
      const harmGain = requireDefined(ctx.gains[gainsBefore + 1], `bell[${i}] harmGain`);
      const fund = requireDefined(spawnedOscs[0], `bell[${i}] fund`);
      const harm = requireDefined(spawnedOscs[1], `bell[${i}] harm`);

      expect(spawnedOscs).toHaveLength(2);
      expect(spawnedNodes).toHaveLength(5);
      const noteHz = fund.frequency.evaluateAt(ctx.currentTime);
      expect(bellPool.has(noteHz)).toBe(true);
      expect(lp.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(2250, 6);
      expect(harmGain.gain.maxWrittenValue()).toBeCloseTo(0.007 * 1.3, 6);
      expect(requireDefined(fund.stopTime, `bell[${i}] stopTime`)).toBeCloseTo(
        ctx.currentTime + 0.03 + 1.95 + 0.01,
        6,
      );
      expect(requireDefined(harm.stopTime, `bell[${i}] harm stopTime`)).toBeCloseTo(
        ctx.currentTime + 1.25 + 0.01,
        6,
      );
      bellObserved.add(noteHz);
      allNotes.push(noteHz);

      fund.triggerEnded();
      harm.triggerEnded();
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);
      ctx.advanceTime(2.5);
    }

    // Upper-register bell_echo pitches appeared and no consecutive notes repeated (including across the switch boundary!).
    expect(bellObserved.has(PENTATONIC_D_HZ.A4)).toBe(true);
    expect(bellObserved.has(PENTATONIC_D_HZ.C5)).toBe(true);
    expect(bellObserved.has(PENTATONIC_D_HZ.D5)).toBe(true);
    for (let i = 1; i < allNotes.length; i += 1) {
      expect(allNotes[i], `note[${i}] must differ from previous note`).not.toBe(allNotes[i - 1]);
    }

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// =============================================================================
// 2. Track 2.1 — Smooth Nocturnal <-> Boss Crossfade & Click-Free fadeOutAmbience
// =============================================================================

describe('Track 2.1 — Smooth Nocturnal <-> Boss Crossfade & Click-Free fadeOutAmbience', () => {
  it.each([false, true])(
    'crossfades normal <-> boss smoothly over 0.95s on existing bed nodes with zero extra nodes (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();
      const ctx = new MockAudioContext({
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0); // t = 3.0 (settled)

      const { bedFilter, lfo, lfoGain, bedGain } = getActiveAmbienceBed(ctx, ambienceGain);
      const bufCount = ctx.bufferSources.length;
      const oscCount = ctx.oscillators.length;
      const filterCount = ctx.biquadFilters.length;
      const gainCount = ctx.gains.length;

      // Morph normal -> boss
      expect(audio.startAmbience('boss')).toBe(true);
      expect(ctx.bufferSources.length).toBe(bufCount);
      expect(ctx.oscillators.length).toBe(oscCount);
      expect(ctx.biquadFilters.length).toBe(filterCount);
      expect(ctx.gains.length).toBe(gainCount);
      expect(vi.getTimerCount()).toBe(1);

      // Anchor continuity at t = 3.0, smooth interpolation at mid-point t = 3.475, target at t = 3.95.
      expect(bedFilter.frequency.evaluateAt(3.0)).toBeCloseTo(300, 6);
      expect(bedFilter.Q.evaluateAt(3.0)).toBeCloseTo(1.4, 6);
      expect(lfo.frequency.evaluateAt(3.0)).toBeCloseTo(1 / 14, 8);
      expect(lfoGain.gain.evaluateAt(3.0)).toBeCloseTo(120, 6);
      expect(bedGain.gain.evaluateAt(3.0)).toBeCloseTo(0.035, 6);

      const bossFreq = bedFilter.frequency.evaluateAt(3.95);
      const bossQ = bedFilter.Q.evaluateAt(3.95);
      const bossLfoHz = lfo.frequency.evaluateAt(3.95);
      const bossDepth = lfoGain.gain.evaluateAt(3.95);
      const bossGain = bedGain.gain.evaluateAt(3.95);

      expect(bossFreq).toBeLessThan(300);
      expect(bossQ).toBeGreaterThan(1.4);
      expect(bossLfoHz).toBeCloseTo(1 / 14, 10);
      expect(bossDepth).toBeLessThan(120);
      expect(bossGain).toBeGreaterThan(0.035);

      expect(bedFilter.frequency.evaluateAt(3.475)).toBeCloseTo((300 + bossFreq) * 0.5, 4);
      expect(bedGain.gain.evaluateAt(3.475)).toBeCloseTo((0.035 + bossGain) * 0.5, 5);

      // Redundant startAmbience('boss') is a strict no-op.
      const eventsBeforeNoop = bedFilter.frequency.events.length;
      expect(audio.startAmbience('boss')).toBe(true);
      expect(bedFilter.frequency.events.length).toBe(eventsBeforeNoop);

      // Mid-morph reversal back to 'normal' at t = 3.475 anchors continuously with zero step click.
      ctx.advanceTime(0.475);
      const midFreq = bedFilter.frequency.evaluateAt(3.475);
      const midGain = bedGain.gain.evaluateAt(3.475);
      expect(audio.startAmbience('normal')).toBe(true);
      expect(ctx.bufferSources.length).toBe(bufCount);
      expect(ctx.oscillators.length).toBe(oscCount);
      expect(bedFilter.frequency.evaluateAt(3.475)).toBeCloseTo(midFreq, 5);
      expect(bedGain.gain.evaluateAt(3.475)).toBeCloseTo(midGain, 5);
      expect(bedFilter.frequency.evaluateAt(3.475 + 0.95)).toBeCloseTo(300, 5);
      expect(bedGain.gain.evaluateAt(3.475 + 0.95)).toBeCloseTo(0.035, 5);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'performs click-free fadeOutAmbience, supports cancellation via startAmbience (0 new nodes), and tears down synchronously on stopAmbience/dispose (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();
      const ctx = new MockAudioContext({
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0); // t = 3.0 (settled at 0.035)

      const { noiseSource, bedFilter, lfo, lfoGain, bedGain } = getActiveAmbienceBed(
        ctx,
        ambienceGain,
      );
      const bufCount = ctx.bufferSources.length;
      const oscCount = ctx.oscillators.length;

      // 1. Start fadeOutAmbience(0.4) -> guqin timer cleared, 1 cleanup timer scheduled, smooth ramp to 0.
      audio.fadeOutAmbience(0.4);
      expect(vi.getTimerCount()).toBe(1);
      expect(bedGain.gain.evaluateAt(3.0)).toBeCloseTo(0.035, 6);
      expect(bedGain.gain.evaluateAt(3.2)).toBeCloseTo(0.0175, 6);
      expect(bedGain.gain.evaluateAt(3.4)).toBeCloseTo(0, 6);

      // Theme/calm changes mid-fade-out must NOT pop bedGain back up.
      audio.setAmbienceFloorTheme('stele_mist');
      expect(bedGain.gain.evaluateAt(3.4)).toBeCloseTo(0, 6);

      // 2. Cancel fadeOutAmbience mid-way at t = 3.2 by calling startAmbience('boss')!
      ctx.advanceTime(0.2); // t = 3.2
      expect(audio.startAmbience('boss')).toBe(true);
      expect(ctx.bufferSources.length).toBe(bufCount);
      expect(ctx.oscillators.length).toBe(oscCount);
      expect(vi.getTimerCount()).toBe(1); // guqin timer restored, fade-out timer cancelled
      expect(bedGain.gain.evaluateAt(3.2)).toBeCloseTo(0.0175, 5);
      expect(bedGain.gain.evaluateAt(3.2 + 0.95)).toBeGreaterThan(0.03);

      // Advancing past the old fade-out window (500ms) MUST NOT tear down the bed!
      vi.advanceTimersByTime(500);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(noiseSource.stopCallCount).toBe(0);
      expect(bedGain.activeConnections.has(ambienceGain)).toBe(true);

      // 3. Let a new fadeOutAmbience(0.35) complete cleanly -> stops & disconnects all bed nodes, 0 timers.
      ctx.advanceTime(1.5); // t = 4.7
      const preFadeGain = bedGain.gain.evaluateAt(4.7);
      expect(preFadeGain).toBeGreaterThan(0.03);
      audio.fadeOutAmbience(); // default 0.35s
      expect(vi.getTimerCount()).toBe(1);
      expect(bedGain.gain.evaluateAt(4.7)).toBeCloseTo(preFadeGain, 5);
      expect(bedGain.gain.evaluateAt(4.7 + 0.35)).toBeCloseTo(0, 6);

      vi.advanceTimersByTime(400);
      expect(audio.isAmbienceRunning()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(noiseSource.stopCallCount).toBeGreaterThanOrEqual(1);
      expect(lfo.stopCallCount).toBeGreaterThanOrEqual(1);
      for (const node of [noiseSource, lfo, lfoGain, bedFilter, bedGain]) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // 4. Synchronous stopAmbience() mid-fade cancels fade-out timer immediately.
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0);
      audio.fadeOutAmbience(1.5);
      expect(vi.getTimerCount()).toBe(1);
      audio.stopAmbience();
      expect(vi.getTimerCount()).toBe(0);
      expect(audio.isAmbienceRunning()).toBe(false);

      // 5. Edge durations: <= 0 / NaN fall back synchronously; extreme durations clamp cleanly to [0.02, 2.0].
      expect(audio.startAmbience('normal')).toBe(true);
      audio.fadeOutAmbience(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(audio.isAmbienceRunning()).toBe(false);

      expect(audio.startAmbience('normal')).toBe(true);
      audio.fadeOutAmbience(Number.NaN);
      expect(vi.getTimerCount()).toBe(0);
      expect(audio.isAmbienceRunning()).toBe(false);

      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0);
      const bed2 = getActiveAmbienceBed(ctx, ambienceGain);
      const tClamp = ctx.currentTime;
      audio.fadeOutAmbience(10.0); // clamped to 2.0s
      expect(bed2.bedGain.gain.evaluateAt(tClamp + 1.0)).toBeGreaterThan(0.01);
      expect(bed2.bedGain.gain.evaluateAt(tClamp + 2.0)).toBeCloseTo(0, 6);
      audio.dispose();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([false, true])(
    'tears down and remounts cleanly when cancelling fadeOutAmbience encounters a morph fault (no zombie silent bed, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();

      // 1. Recoverable fault on old bed's AudioParam during mid-fade startAmbience() -> tears down zombie bed & remounts audible bed.
      const ctx = new MockAudioContext({
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      expect(audio.startAmbience('normal')).toBe(true);
      ctx.advanceTime(1.0); // t = 3.0 (settled at 0.035)

      const oldBed = getActiveAmbienceBed(ctx, ambienceGain);
      audio.fadeOutAmbience(0.4); // ramps old bedGain -> 0 on [3.0, 3.4]
      expect(vi.getTimerCount()).toBe(1);

      ctx.advanceTime(0.2); // t = 3.2 (mid-fade)
      oldBed.bedGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected old bed morph fault');
      };

      expect(audio.startAmbience('boss')).toBe(true);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(oldBed.noiseSource.stopCallCount).toBeGreaterThanOrEqual(1);
      expect(oldBed.bedGain.activeConnections.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(9); // 4 bus + 5 fresh bed
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      const newBed = getActiveAmbienceBed(ctx, ambienceGain);
      expect(newBed.bedGain).not.toBe(oldBed.bedGain);
      expect(newBed.bedGain.gain.evaluateAt(3.2 + 0.6)).toBeGreaterThan(0.03);

      // Old fade-out window passing must not tear down the remounted bed.
      vi.advanceTimersByTime(500);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(newBed.noiseSource.stopCallCount).toBe(0);
      audio.dispose();

      // 2. If remount also fails after mid-fade morph fault, stopAmbience() clears state with 0 leaked nodes/timers.
      const ctxFail = new MockAudioContext({
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioFail = new NightcodexAudio({ createContext: () => ctxFail.asAudioContext() });
      expect(audioFail.unlock()).toBe(true);
      const busFail = ctxFail.getBusNodes();
      expect(audioFail.startAmbience('normal')).toBe(true);
      ctxFail.advanceTime(1.0);

      const failBed = getActiveAmbienceBed(ctxFail, busFail.ambienceGain);
      audioFail.fadeOutAmbience(0.4);
      ctxFail.advanceTime(0.2);
      failBed.bedGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected old bed morph fault');
      };
      ctxFail.failOscillatorAfter = 0; // force remount failure

      expect(audioFail.startAmbience('normal')).toBe(false);
      expect(audioFail.isAmbienceRunning()).toBe(false);
      expect(ctxFail.liveNodes.size).toBe(4);
      expect(ctxFail.runningSources.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      audioFail.dispose();
    },
  );
});

// =============================================================================
// 3. Track 1.2 — Background Tab Suspension & Idle Muted/Zero-Ambience Bed Release
// =============================================================================

describe('Track 1.2 — Background Tab Suspension & Idle Muted/Zero-Ambience Bed Release', () => {
  it('suspends AudioContext, releases ambience bed/timers, blocks SFX while hidden, and restores cleanly on resume', () => {
    vi.useFakeTimers();
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = ctx.getBusNodes();

    audio.setAmbienceFloorTheme('corrode_tide');
    expect(audio.startAmbience('boss')).toBe(true);
    expect(ctx.liveNodes.size).toBe(9); // 4 bus + 5 bed
    expect(ctx.runningSources.size).toBe(2); // noiseSource + lfo
    expect(vi.getTimerCount()).toBe(1);
    expect(audio.isBackgroundSuspended()).toBe(false);

    // Go to background
    expect(audio.suspendForBackground()).toBe(true);
    expect(audio.isBackgroundSuspended()).toBe(true);
    expect(ctx.suspendCallCount).toBe(1);
    expect(ctx.state).toBe('suspended');
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.liveNodes.size).toBe(4); // only persistent bus nodes
    expect(ctx.runningSources.size).toBe(0);

    // Idempotent second suspend does not re-call ctx.suspend()
    expect(audio.setBackgroundSuspended(true)).toBe(true);
    expect(ctx.suspendCallCount).toBe(1);

    // SFX & event voices are blocked while background-suspended and never wake ctx.resume()
    const nodesWhileHidden = ctx.allNodes.length;
    const resumesBeforeBlockedSfx = ctx.resumeCallCount;
    expect(audio.playCue('ui-click')).toBe(false);
    expect(audio.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(audio.playSecretRevealSfx()).toBe(false);
    expect(audio.playVictoryFanfare()).toBe(false);
    expect(audio.playBlockedThudSfx()).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesWhileHidden);
    expect(ctx.resumeCallCount).toBe(resumesBeforeBlockedSfx);

    // Return to foreground -> resumes context & restores boss + corrode_tide bed
    expect(audio.resumeFromBackground()).toBe(true);
    expect(audio.isBackgroundSuspended()).toBe(false);
    expect(ctx.resumeCallCount).toBe(resumesBeforeBlockedSfx + 1);
    expect(ctx.state).toBe('running');
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    const restored = getActiveAmbienceBed(ctx, ambienceGain);
    // Preserved boss (0.78) * corrode_tide (0.72) * 300 = 168.48 Hz
    expect(restored.bedFilter.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(
      300 * 0.78 * 0.72,
      3,
    );
    const oscBeforeClick = ctx.oscillators.length;
    expect(audio.playCue('ui-click')).toBe(true);
    for (const osc of ctx.oscillators.slice(oscBeforeClick)) {
      osc.triggerEnded();
    }

    // stopAmbience() while background-suspended prevents resurrection on resume
    expect(audio.suspendForBackground()).toBe(true);
    audio.stopAmbience();
    expect(audio.resumeFromBackground()).toBe(true);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    audio.dispose();
    expect(audio.setBackgroundSuspended(true)).toBe(false);
    expect(audio.setBackgroundSuspended(false)).toBe(false);
  });

  it('survives missing, throwing, or rejecting ctx.suspend() and skips suspend() on OfflineAudioContext', async () => {
    for (const suspendBehavior of ['missing', 'throw', 'reject'] as const) {
      const ctx = new MockAudioContext({
        initialState: 'running',
        suspendBehavior,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      expect(() => audio.suspendForBackground()).not.toThrow();
      expect(audio.isBackgroundSuspended()).toBe(true);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      await Promise.resolve();
      expect(() => audio.resumeFromBackground()).not.toThrow();
      expect(audio.isBackgroundSuspended()).toBe(false);
      expect(ctx.liveNodes.size).toBe(9);
      audio.dispose();
    }

    const offlineCtx = new MockOfflineAudioContext({ initialState: 'running' });
    const offlineAudio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(offlineAudio.unlock()).toBe(true);
    expect(offlineAudio.suspendForBackground()).toBe(true);
    expect(offlineCtx.suspendCallCount).toBe(0);
    expect(offlineAudio.resumeFromBackground()).toBe(true);
    expect(offlineCtx.resumeCallCount).toBe(0);
    offlineAudio.dispose();
  });

  it('survives throwing or rejecting ctx.resume() on resumeFromBackground() without unhandled rejections and recovers cleanly', async () => {
    for (const resumeBehavior of ['throw', 'reject'] as const) {
      const ctx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        resumeBehavior,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('boss')).toBe(true);
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      // Suspend for background: transitions ctx.state to 'suspended' and releases idle bed.
      expect(audio.setBackgroundSuspended(true)).toBe(true);
      expect(audio.isBackgroundSuspended()).toBe(true);
      expect(ctx.state).toBe('suspended');
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Return to foreground while ctx.resume() throws or rejects: must be non-fatal,
      // stay unlocked, remount ambience bed, and attach rejection handler (no unhandledRejection).
      expect(() => audio.resumeFromBackground()).not.toThrow();
      expect(audio.isBackgroundSuspended()).toBe(false);
      expect(audio.isUnlocked()).toBe(true);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(ctx.resumeCallCount).toBe(1);
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      await Promise.resolve();
      await Promise.resolve();
      expect(audio.isUnlocked()).toBe(true);
      expect(audio.isAmbienceRunning()).toBe(true);

      // While ctx.resume() keeps failing (ctx.state remains 'suspended'), SFX calls fail safely with 0 leaked nodes.
      expect(audio.playCue('ui-click')).toBe(false);
      expect(ctx.resumeCallCount).toBe(2);
      expect(ctx.liveNodes.size).toBe(9);

      // Once transient resume() failure clears, context resumes cleanly and playback recovers!
      ctx.resumeBehavior = 'resolve';
      const oscBeforeClick = ctx.oscillators.length;
      expect(audio.playCue('ui-click')).toBe(true);
      expect(ctx.state).toBe('running');
      expect(ctx.resumeCallCount).toBe(3);
      for (const osc of ctx.oscillators.slice(oscBeforeClick)) {
        osc.triggerEnded();
      }

      // Subsequent suspend -> resume cycle succeeds cleanly.
      expect(audio.setBackgroundSuspended(true)).toBe(true);
      expect(ctx.state).toBe('suspended');
      expect(audio.setBackgroundSuspended(false)).toBe(true);
      expect(ctx.state).toBe('running');
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      audio.dispose();
    }
  });

  it('releases idle ambience bed nodes & timers when muted or ambienceVolume === 0 and seamlessly restores once audible', () => {
    vi.useFakeTimers();
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { masterGain, ambienceGain } = ctx.getBusNodes();

    audio.setAmbienceFloorTheme('bell_echo');
    expect(audio.startAmbience('boss')).toBe(true);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    // 1. setMuted(true) preserves exact masterGain ramp AND releases idle bed nodes & timer.
    audio.setMuted(true);
    expect(masterGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 2.015 },
    ]);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // Unmuting restores bed in boss + bell_echo mode.
    ctx.advanceTime(0.05);
    audio.setMuted(false);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    const afterUnmuteBed = getActiveAmbienceBed(ctx, ambienceGain);
    expect(afterUnmuteBed.bedFilter.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(
      300 * 0.78 * 0.92,
      3,
    );

    // 2. setAmbienceVolume(0) releases idle bed nodes & timer while preserving ambienceGain 15ms ramp.
    ctx.advanceTime(0.05);
    const ambEventsBeforeZero = ambienceGain.gain.events.length;
    audio.setAmbienceVolume(0);
    expect(ambienceGain.gain.events.slice(ambEventsBeforeZero)).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: ctx.currentTime },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience, time: ctx.currentTime },
      { kind: 'linearRampToValueAtTime', value: 0, time: ctx.currentTime + 0.015 },
    ]);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // Compound gate: mute while ambienceVolume === 0 -> unmute must NOT mount bed until ambienceVolume > 0.
    audio.setMuted(true);
    audio.setMuted(false);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);

    // Raising ambienceVolume > 0 seamlessly restores bed.
    ctx.advanceTime(0.05);
    audio.setAmbienceVolume(0.5);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    // 3. Muting mid-fadeOutAmbience finishes stop cleanly and does NOT resurrect ambience on unmute.
    audio.fadeOutAmbience(0.5);
    expect(vi.getTimerCount()).toBe(1);
    audio.setMuted(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    audio.setMuted(false);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);

    // 4. Calling startAmbience() while already muted spawns 0 bed nodes until unmuted.
    audio.setMuted(true);
    expect(audio.startAmbience('normal')).toBe(true);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    audio.setMuted(false);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finishes stopAmbience cleanly without resurrection when setAmbienceVolume(0) or setBackgroundSuspended(true) races mid-fadeOutAmbience', () => {
    vi.useFakeTimers();

    // 1. setAmbienceVolume(0) mid-fadeOutAmbience
    const ctxVol = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioVol = new NightcodexAudio({ createContext: () => ctxVol.asAudioContext() });
    expect(audioVol.unlock()).toBe(true);
    expect(audioVol.startAmbience('normal')).toBe(true);
    ctxVol.advanceTime(1.0);

    audioVol.fadeOutAmbience(0.5);
    expect(vi.getTimerCount()).toBe(1);
    audioVol.setAmbienceVolume(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctxVol.liveNodes.size).toBe(4);
    expect(ctxVol.runningSources.size).toBe(0);
    expect(audioVol.isAmbienceRunning()).toBe(false);

    audioVol.setAmbienceVolume(0.6);
    vi.advanceTimersByTime(600);
    expect(audioVol.isAmbienceRunning()).toBe(false);
    expect(ctxVol.liveNodes.size).toBe(4);
    expect(ctxVol.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    audioVol.dispose();

    // 2. setBackgroundSuspended(true) mid-fadeOutAmbience
    const ctxBg = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioBg = new NightcodexAudio({ createContext: () => ctxBg.asAudioContext() });
    expect(audioBg.unlock()).toBe(true);
    expect(audioBg.startAmbience('boss')).toBe(true);
    ctxBg.advanceTime(1.0);

    audioBg.fadeOutAmbience(0.5);
    expect(vi.getTimerCount()).toBe(1);
    expect(audioBg.setBackgroundSuspended(true)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctxBg.liveNodes.size).toBe(4);
    expect(ctxBg.runningSources.size).toBe(0);
    expect(audioBg.isAmbienceRunning()).toBe(false);

    expect(audioBg.setBackgroundSuspended(false)).toBe(true);
    vi.advanceTimersByTime(600);
    expect(audioBg.isAmbienceRunning()).toBe(false);
    expect(ctxBg.liveNodes.size).toBe(4);
    expect(ctxBg.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    audioBg.dispose();
  });

  it('keeps setMuted, toggleMuted, setMasterVolume, setReducedStimulus, and SFX entrypoints crash-free on masterGain/clock faults and still releases idle ambience bed', () => {
    vi.useFakeTimers();

    // 1. masterGain fault during setMuted(true) / toggleMuted() / setMasterVolume() still reaches syncAmbienceBedLifecycle().
    const ctxMaster = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioMaster = new NightcodexAudio({ createContext: () => ctxMaster.asAudioContext() });
    expect(audioMaster.unlock()).toBe(true);
    const { masterGain } = ctxMaster.getBusNodes();
    expect(audioMaster.startAmbience('normal')).toBe(true);
    expect(ctxMaster.liveNodes.size).toBe(9);
    expect(vi.getTimerCount()).toBe(1);

    const origMasterCancel = masterGain.gain.cancelAndHoldAtTime;
    (masterGain.gain as { cancelAndHoldAtTime?: (t: number) => MockAudioParam }).cancelAndHoldAtTime =
      () => {
        throw new Error('Injected masterGain fault');
      };

    expect(() => audioMaster.setMuted(true)).not.toThrow();
    expect(audioMaster.isMuted()).toBe(true);
    expect(ctxMaster.liveNodes.size).toBe(4);
    expect(ctxMaster.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    expect(() => audioMaster.setMasterVolume(0.35)).not.toThrow();
    expect(audioMaster.getMasterVolume()).toBe(0.35);

    expect(() => audioMaster.toggleMuted()).not.toThrow();
    expect(audioMaster.isMuted()).toBe(false);
    expect(ctxMaster.liveNodes.size).toBe(9);
    expect(vi.getTimerCount()).toBe(1);

    expect(() => audioMaster.toggleMuted()).not.toThrow();
    expect(audioMaster.isMuted()).toBe(true);
    expect(ctxMaster.liveNodes.size).toBe(4);
    expect(ctxMaster.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    (masterGain.gain as { cancelAndHoldAtTime?: (t: number) => MockAudioParam }).cancelAndHoldAtTime =
      origMasterCancel;
    audioMaster.dispose();

    // 2. Throwing ctx.currentTime getter: setMuted, setMasterVolume, setReducedStimulus never throw;
    //    playCue, playBattleEvent (clan payoff), playElementalCombatSfx, playLevelUpCue, playSecretRevealSfx return false cleanly.
    const ctxClock = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioClock = new NightcodexAudio({ createContext: () => ctxClock.asAudioContext() });
    expect(audioClock.unlock()).toBe(true);
    const { ambienceGain } = ctxClock.getBusNodes();
    expect(audioClock.startAmbience('normal')).toBe(true);
    const { bedGain, lfoGain } = getActiveAmbienceBed(ctxClock, ambienceGain);
    ctxClock.advanceTime(1.0); // t = 3.0

    let throwClockMode: 'off' | 'always' | 'once' = 'once';
    let clockBacking = 3.0;
    Object.defineProperty(ctxClock, 'currentTime', {
      configurable: true,
      get() {
        if (throwClockMode === 'once') {
          throwClockMode = 'off';
          throw new Error('Injected one-shot currentTime fault');
        }
        if (throwClockMode === 'always') {
          throw new Error('Injected persistent currentTime fault');
        }
        return clockBacking;
      },
      set(v: number) {
        clockBacking = v;
      },
    });

    // One-shot clock throw during setReducedStimulus(true) prune must NOT throw and must STILL run applyAmbienceReducedStimulus().
    expect(() => audioClock.setReducedStimulus(true)).not.toThrow();
    expect(audioClock.isReducedStimulus()).toBe(true);
    expect(lfoGain.gain.evaluateAt(3.25)).toBeCloseTo(0, 6);
    expect(bedGain.gain.evaluateAt(3.25)).toBeCloseTo(0.015, 6);

    // Persistent clock throw: all SFX entrypoints return false with 0 leaked nodes, and mute still tears down bed.
    throwClockMode = 'always';
    const liveBeforeFaultSfx = ctxClock.liveNodes.size;
    expect(() => audioClock.setMasterVolume(0.4)).not.toThrow();
    expect(audioClock.getMasterVolume()).toBe(0.4);
    expect(audioClock.playCue('ui-click')).toBe(false);
    expect(
      audioClock.playBattleEvent({
        kind: 'echo_discharge',
        effectiveness: 'neutral',
        value: 12,
      }),
    ).toBe(false);
    expect(
      audioClock.playElementalCombatSfx({
        element: 'fire',
        tier: 'light',
        relation: 'neutral',
      }),
    ).toBe(false);
    expect(audioClock.playLevelUpCue()).toBe(false);
    expect(audioClock.playSecretRevealSfx()).toBe(false);
    expect(ctxClock.liveNodes.size).toBe(liveBeforeFaultSfx);

    expect(() => audioClock.setMuted(true)).not.toThrow();
    expect(audioClock.isMuted()).toBe(true);
    expect(ctxClock.liveNodes.size).toBe(4);
    expect(ctxClock.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    throwClockMode = 'off';
    audioClock.dispose();
  });

  it('clears ambienceRunning and ambienceDesired when mountAmbienceBed fails during unmute, volume restore, or resumeFromBackground', () => {
    vi.useFakeTimers();

    for (const trigger of ['unmute', 'volume', 'resume'] as const) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('boss')).toBe(true);
      expect(audio.isAmbienceRunning()).toBe(true);

      if (trigger === 'unmute') {
        audio.setMuted(true);
      } else if (trigger === 'volume') {
        audio.setAmbienceVolume(0);
      } else {
        expect(audio.suspendForBackground()).toBe(true);
      }
      expect(ctx.liveNodes.size).toBe(4);
      expect(vi.getTimerCount()).toBe(0);

      // Force mountAmbienceBed() failure on restore.
      ctx.failOscillatorAfter = 0;
      if (trigger === 'unmute') {
        audio.setMuted(false);
      } else if (trigger === 'volume') {
        audio.setAmbienceVolume(0.5);
      } else {
        expect(audio.resumeFromBackground()).toBe(true);
      }

      // Must NOT report running with no bed nodes or guqin timer, and must leak 0 nodes.
      expect(audio.isAmbienceRunning()).toBe(false);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      // Subsequent startAmbience() succeeds cleanly once fault clears.
      expect(audio.startAmbience('normal')).toBe(true);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(ctx.liveNodes.size).toBe(9);
      expect(vi.getTimerCount()).toBe(1);

      audio.dispose();
    }
  });

  it('releases idle ambience bed nodes & guqin timer at masterVolume === 0, stops fadeOutAmbience synchronously, skips silent ducking, and restores cleanly when raised (R7 #4)', () => {
    vi.useFakeTimers();
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { masterGain, ambienceGain } = ctx.getBusNodes();

    audio.setAmbienceFloorTheme('stele_mist');
    expect(audio.startAmbience('boss')).toBe(true);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    // 1. setMasterVolume(0) preserves 15ms masterGain ramp AND releases idle bed nodes, sources & guqin timer.
    audio.setMasterVolume(0);
    expect(masterGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 2.015 },
    ]);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // 2. While masterVolume === 0 (and synced), duckAmbience skips unnecessary ambienceGain automation.
    ctx.advanceTime(0.05);
    const ambEventsBeforeSilentGong = ambienceGain.gain.events.length;
    const oscStart = ctx.oscillators.length;
    const bufStart = ctx.bufferSources.length;
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.events).toHaveLength(ambEventsBeforeSilentGong);
    for (const src of [...ctx.oscillators.slice(oscStart), ...ctx.bufferSources.slice(bufStart)]) {
      src.triggerEnded();
    }
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);

    // Compound gate: mute -> unmute while masterVolume === 0 must NOT remount bed.
    audio.setMuted(true);
    audio.setMuted(false);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // 3. Raising setMasterVolume(0.5) cleanly remounts the ambience bed preserving boss + stele_mist.
    ctx.advanceTime(0.05);
    audio.setMasterVolume(0.5);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    const restoredBed = getActiveAmbienceBed(ctx, ambienceGain);
    expect(restoredBed.bedFilter.frequency.evaluateAt(ctx.currentTime)).toBeCloseTo(
      300 * 0.78 * 1.28,
      3,
    );

    // 4. fadeOutAmbience() while masterVolume === 0 stops synchronously with 0 dangling fade timers and no resurrection.
    audio.setMasterVolume(0);
    expect(ctx.liveNodes.size).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
    audio.fadeOutAmbience(0.5);
    expect(vi.getTimerCount()).toBe(0);
    expect(audio.isAmbienceRunning()).toBe(false);
    audio.setMasterVolume(0.5);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // 5. setMasterVolume(0) mid-fadeOutAmbience finishes stop cleanly without dangling timer or resurrection.
    expect(audio.startAmbience('normal')).toBe(true);
    ctx.advanceTime(1.0);
    audio.fadeOutAmbience(0.5);
    expect(vi.getTimerCount()).toBe(1);
    audio.setMasterVolume(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(audio.isAmbienceRunning()).toBe(false);
    audio.setMasterVolume(0.5);
    vi.advanceTimersByTime(600);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(ctx.liveNodes.size).toBe(4);
    expect(vi.getTimerCount()).toBe(0);

    // 6. Calling startAmbience() while already at masterVolume === 0 spawns 0 bed nodes until raised.
    audio.setMasterVolume(0);
    expect(audio.startAmbience('normal')).toBe(true);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    audio.setMasterVolume(0.5);
    expect(ctx.liveNodes.size).toBe(9);
    expect(ctx.runningSources.size).toBe(2);
    expect(vi.getTimerCount()).toBe(1);

    // 7. Transient masterGain fault during setMasterVolume(0) still releases bed AND same-value retry recovers gain to 0.
    ctx.advanceTime(0.05);
    const origMasterCancel = masterGain.gain.cancelAndHoldAtTime;
    (masterGain.gain as { cancelAndHoldAtTime?: (t: number) => MockAudioParam }).cancelAndHoldAtTime =
      () => {
        throw new Error('Injected masterGain fault during setMasterVolume(0)');
      };
    expect(() => audio.setMasterVolume(0)).not.toThrow();
    expect(audio.getMasterVolume()).toBe(0);
    expect(ctx.liveNodes.size).toBe(4);
    expect(ctx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(masterGain.gain.evaluateAt(ctx.currentTime + 0.02)).toBeCloseTo(0.5, 6);

    (masterGain.gain as { cancelAndHoldAtTime?: (t: number) => MockAudioParam }).cancelAndHoldAtTime =
      origMasterCancel;
    audio.setMasterVolume(0);
    expect(masterGain.gain.evaluateAt(ctx.currentTime + 0.02)).toBeCloseTo(0, 6);
    expect(ctx.liveNodes.size).toBe(4);
    expect(vi.getTimerCount()).toBe(0);

    audio.dispose();
    expect(ctx.liveNodes.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    'disposes active guqin harmonic voices and cancels active & future ambience ducks on setMasterVolume(0) including retry recovery (R90-3, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();
      const ctx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      expect(audio.startAmbience('normal')).toBe(true);
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      // Trigger an active guqin harmonic voice (kept active without firing onended)
      const nodesBeforeGuqin = ctx.allNodes.length;
      const oscsBeforeGuqin = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const guqinNodes = ctx.allNodes.slice(nodesBeforeGuqin);
      const guqinOscs = ctx.oscillators.slice(oscsBeforeGuqin);
      expect(guqinOscs).toHaveLength(2);
      expect(guqinNodes).toHaveLength(5);

      const internals = audio as unknown as {
        readonly ambienceVoices: ReadonlySet<unknown>;
        readonly ambienceDuckKnots: readonly unknown[];
      };
      expect(internals.ambienceVoices.size).toBe(1);

      // Trigger active immediate duck (boss-gong [10.0..11.0]) + future deep duck (final-boss victory [10.6..11.6])
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
      ctx.advanceTime(0.1); // t = 10.1 (mid-duck)
      expect(ambienceGain.gain.evaluateAt(10.1)).toBeLessThan(base - 0.02);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);
      expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

      // setMasterVolume(0) MUST dispose active guqin harmonic voices AND cancel/recover ambience ducks!
      audio.setMasterVolume(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.ambienceDuckKnots).toHaveLength(0);
      for (const osc of guqinOscs) {
        expect(osc.stopCallCount).toBeGreaterThanOrEqual(2);
        expect(osc.onended).toBeNull();
        expect(ctx.runningSources.has(osc)).toBe(false);
      }
      for (const node of guqinNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
        expect(ctx.liveNodes.has(node)).toBe(false);
      }
      expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

      // Raising masterVolume remounts bed cleanly; test transient ambienceGain recovery fault + same-value setMasterVolume(0) retry
      ctx.advanceTime(1.1); // t = 11.2 (clear of 10.6 victory-fanfare combat onset)
      audio.setMasterVolume(0.5);
      expect(ctx.runningSources.size).toBeGreaterThanOrEqual(2);
      expect(vi.getTimerCount()).toBe(1);

      expect(audio.playCue('boss-gong')).toBe(true);
      ctx.advanceTime(0.1); // t = 11.3 (mid-duck = 0.1875)
      expect(ambienceGain.gain.value).toBeCloseTo(base * 0.75, 6);

      const origAmbLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      ambienceGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected transient ambienceGain recovery fault on setMasterVolume(0)');
      };
      audio.setMasterVolume(0); // masterGain syncs to 0, ambienceGain recovery faults -> ambienceGainDesynced = true
      ambienceGain.gain.linearRampToValueAtTime = origAmbLin;
      expect(ambienceGain.gain.evaluateAt(11.5)).toBeCloseTo(base * 0.75, 6);

      // Same-value retry setMasterVolume(0) MUST recover ambienceGain smoothly to base
      ctx.advanceTime(0.02); // t = 11.32
      audio.setMasterVolume(0);
      expect(ambienceGain.gain.evaluateAt(11.32)).toBeCloseTo(base * 0.75, 6);
      expect(ambienceGain.gain.evaluateAt(11.335)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

      audio.dispose();
    },
  );
});

// =============================================================================
// 4. Track 2.3 & Track 3.1–3.3 — Public Event Voice Methods on NightcodexAudio
// =============================================================================

interface EventMethodCase {
  readonly label: string;
  readonly invoke: (audio: NightcodexAudio, delaySec?: number) => boolean;
  readonly expectedDuckRatio: number | null;
}

const ALL_EVENT_METHOD_CASES: readonly EventMethodCase[] = [
  {
    label: 'playVictoryFanfare (normal)',
    invoke: (a, d) => a.playVictoryFanfare(d !== undefined ? { delaySec: d } : undefined),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playVictoryFanfare (isFinalBoss)',
    invoke: (a, d) =>
      a.playVictoryFanfare({ isFinalBoss: true, ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: 0.35,
  },
  {
    label: 'playDefeatStinger',
    invoke: (a, d) => a.playDefeatStinger(d !== undefined ? { delaySec: d } : undefined),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playShieldGainSfx (metal)',
    invoke: (a, d) =>
      a.playShieldGainSfx({ element: 'metal', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: null,
  },
  {
    label: 'playBuffGainSfx (ember)',
    invoke: (a, d) =>
      a.playBuffGainSfx({
        statusId: 'ember',
        element: 'fire',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: null,
  },
  {
    label: 'playBossChargeSfx (earth)',
    invoke: (a, d) =>
      a.playBossChargeSfx({ element: 'earth', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playBossElementShiftSfx (water)',
    invoke: (a, d) =>
      a.playBossElementShiftSfx({
        toElement: 'water',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playBossInterruptPayoffSfx (wood)',
    invoke: (a, d) =>
      a.playBossInterruptPayoffSfx({
        element: 'wood',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: 0.35,
  },
  {
    label: 'playBlockedThudSfx (wall)',
    invoke: (a, d) =>
      a.playBlockedThudSfx({ kind: 'wall', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: null,
  },
  {
    label: 'playBlockedThudSfx (rejected)',
    invoke: (a, d) =>
      a.playBlockedThudSfx({ kind: 'rejected', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: null,
  },
  {
    label: 'playEncounterStartSfx (normal, player)',
    invoke: (a, d) =>
      a.playEncounterStartSfx({
        tier: 'normal',
        initiatedBy: 'player',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: null,
  },
  {
    label: 'playEncounterStartSfx (elite, enemy)',
    invoke: (a, d) =>
      a.playEncounterStartSfx({
        tier: 'elite',
        initiatedBy: 'enemy',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: 0.65,
  },
  {
    label: 'playEncounterStartSfx (boss, player)',
    invoke: (a, d) =>
      a.playEncounterStartSfx({
        tier: 'boss',
        initiatedBy: 'player',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playVaultAlarmSfx (plunder)',
    invoke: (a, d) =>
      a.playVaultAlarmSfx({ kind: 'plunder', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playVaultAlarmSfx (chase)',
    invoke: (a, d) =>
      a.playVaultAlarmSfx({ kind: 'chase', ...(d !== undefined ? { delaySec: d } : {}) }),
    expectedDuckRatio: 0.5,
  },
  {
    label: 'playCorrodeTideSurgeSfx',
    invoke: (a, d) => a.playCorrodeTideSurgeSfx(d !== undefined ? { delaySec: d } : undefined),
    expectedDuckRatio: null,
  },
  {
    label: 'playWaitSettleSfx',
    invoke: (a, d) => a.playWaitSettleSfx(d !== undefined ? { delaySec: d } : undefined),
    expectedDuckRatio: null,
  },
];

describe('Track 2.3 & Track 3.1–3.3 — 12 Public Event Voice Methods on NightcodexAudio', () => {
  it.each(ALL_EVENT_METHOD_CASES)(
    '$label routes cleanly to sfxGain, applies expected ducking, cleans up 100% of nodes on onended, and guards locked/muted/disposed',
    ({ invoke, expectedDuckRatio }) => {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });

      // Locked guard: returns false, 0 nodes
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes).toHaveLength(0);

      expect(audio.unlock()).toBe(true);
      const bus = ctx.getBusNodes();
      const baseNodes = ctx.allNodes.length;
      const baseOscs = ctx.oscillators.length;
      const baseBufs = ctx.bufferSources.length;

      // Muted guard: returns false, 0 nodes
      audio.setMuted(true);
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes.length).toBe(baseNodes);
      audio.setMuted(false);

      // Normal invocation with valid delaySec
      const duckEventsBefore = bus.ambienceGain.gain.events.length;
      expect(invoke(audio, 0.15)).toBe(true);

      const newNodes = ctx.allNodes.slice(baseNodes);
      const newSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(baseOscs),
        ...ctx.bufferSources.slice(baseBufs),
      ];
      expect(newSources.length).toBeGreaterThan(0);
      assertAllSourcesRouteToBus(newSources, newNodes, bus.sfxGain, [
        bus.ambienceGain,
        bus.masterGain,
        bus.compressor,
        ctx.destination,
      ]);

      // Earliest source starts at currentTime + 0.15
      const earliestStart = Math.min(
        ...newSources.map((s) => requireDefined(s.startTime, 'source startTime')),
      );
      expect(earliestStart).toBeCloseTo(4.15, 6);

      // Ducking verification
      const baseAmb = AUDIO_GAIN_DEFAULTS.ambience;
      if (expectedDuckRatio === null) {
        expect(bus.ambienceGain.gain.events.length).toBe(duckEventsBefore);
        expect(bus.ambienceGain.gain.evaluateAt(4.35)).toBeCloseTo(baseAmb, 6);
      } else {
        expect(bus.ambienceGain.gain.events.length).toBeGreaterThan(duckEventsBefore);
        expect(bus.ambienceGain.gain.evaluateAt(4.15 + 0.2)).toBeCloseTo(
          baseAmb * expectedDuckRatio,
          6,
        );
        expect(bus.ambienceGain.gain.evaluateAt(4.15 + 1.0)).toBeCloseTo(baseAmb, 6);
      }

      // Leak-free onended cleanup disconnects every spawned source and node
      for (const src of newSources) {
        expect(src.onended).not.toBeNull();
        src.triggerEnded();
      }
      for (const node of newNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Post-dispose guard
      audio.dispose();
      const countAfterDispose = ctx.allNodes.length;
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes.length).toBe(countAfterDispose);
    },
  );

  it('throttles playBlockedThudSfx (75ms), playCorrodeTideSurgeSfx (90ms), and playWaitSettleSfx (90ms) across advancing and frozen clocks', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. playBlockedThudSfx: 75ms throttle
    expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(true);
    const nodesAfterThud = ctx.allNodes.length;
    expect(audio.playBlockedThudSfx({ kind: 'rejected' })).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesAfterThud);
    ctx.advanceTime(0.074);
    expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(false);
    ctx.advanceTime(0.002); // +76ms
    expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(true);

    // 2. playCorrodeTideSurgeSfx: 90ms throttle
    expect(audio.playCorrodeTideSurgeSfx()).toBe(true);
    ctx.advanceTime(0.089);
    expect(audio.playCorrodeTideSurgeSfx()).toBe(false);
    ctx.advanceTime(0.002); // +91ms
    expect(audio.playCorrodeTideSurgeSfx()).toBe(true);

    // 3. playWaitSettleSfx: 90ms throttle + frozen-clock wall-clock fallback
    expect(audio.playWaitSettleSfx()).toBe(true);
    expect(audio.playWaitSettleSfx()).toBe(false);
    vi.advanceTimersByTime(89);
    expect(audio.playWaitSettleSfx()).toBe(false);
    vi.advanceTimersByTime(2); // 91ms wall clock
    expect(audio.playWaitSettleSfx()).toBe(true);

    // stopAllSfx() clears event throttle state immediately
    expect(audio.playBlockedThudSfx()).toBe(true);
    expect(audio.playBlockedThudSfx()).toBe(false);
    audio.stopAllSfx();
    expect(audio.playBlockedThudSfx()).toBe(true);

    audio.dispose();
  });

  it('sanitizes invalid/extreme delaySec, softens event voices in calm mode, cancels future delayed event voices on live setReducedStimulus(true), rolls back mid-voice faults, and enforces voice cap', () => {
    // 1. Delay sanitization: negative, NaN, Infinity -> 0; huge delay -> clamped to 2.0s
    const ctxDelay = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audioDelay = new NightcodexAudio({ createContext: () => ctxDelay.asAudioContext() });
    expect(audioDelay.unlock()).toBe(true);

    for (const badDelay of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const oscBefore = ctxDelay.oscillators.length;
      expect(audioDelay.playShieldGainSfx({ element: 'water', delaySec: badDelay })).toBe(true);
      const starts = ctxDelay.oscillators
        .slice(oscBefore)
        .map((o) => requireDefined(o.startTime, 'start'));
      expect(Math.min(...starts)).toBeCloseTo(5.0, 6);
      // Isolate each invalid-delay sanitization subcase so same-tick shield-gain anti-stacking does not stagger/cap iterations 2..4.
      audioDelay.stopAllSfx();
    }

    const oscBeforeHuge = ctxDelay.oscillators.length;
    expect(audioDelay.playBuffGainSfx({ element: 'wood', delaySec: 12.5 })).toBe(true);
    const hugeStarts = ctxDelay.oscillators
      .slice(oscBeforeHuge)
      .map((o) => requireDefined(o.startTime, 'start'));
    expect(Math.min(...hugeStarts)).toBeCloseTo(7.0, 6); // 5.0 + clamped 2.0
    audioDelay.dispose();

    // 2. Calm mode softening + live setReducedStimulus(true) cancels unstarted future event voices & phantom ducking
    const ctxNormal = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioNormal = new NightcodexAudio({
      createContext: () => ctxNormal.asAudioContext(),
      reducedStimulus: false,
    });
    expect(audioNormal.unlock()).toBe(true);
    const normalGainsStart = ctxNormal.gains.length;
    expect(audioNormal.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
    const normalPeak = Math.max(
      ...ctxNormal.gains.slice(normalGainsStart).map((g) => g.gain.maxWrittenValue()),
    );
    audioNormal.dispose();

    const ctxCalm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioCalm = new NightcodexAudio({
      createContext: () => ctxCalm.asAudioContext(),
      reducedStimulus: true,
    });
    expect(audioCalm.unlock()).toBe(true);
    const calmGainsStart = ctxCalm.gains.length;
    expect(audioCalm.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
    const calmPeak = Math.max(
      ...ctxCalm.gains.slice(calmGainsStart).map((g) => g.gain.maxWrittenValue()),
    );
    expect(calmPeak).toBeLessThan(normalPeak * 0.72);
    audioCalm.dispose();

    const ctxCancel = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioCancel = new NightcodexAudio({
      createContext: () => ctxCancel.asAudioContext(),
      reducedStimulus: false,
    });
    expect(audioCancel.unlock()).toBe(true);
    const cancelBus = ctxCancel.getBusNodes();
    expect(audioCancel.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.4 })).toBe(true);
    expect(audioCancel.playBlockedThudSfx({ delaySec: 0.4 })).toBe(true);
    expect(cancelBus.ambienceGain.gain.evaluateAt(2.6)).toBeLessThan(
      AUDIO_GAIN_DEFAULTS.ambience * 0.5,
    );

    audioCancel.setReducedStimulus(true);
    // Future unstarted voices disposed, phantom duck pruned, and future throttle stamp cleared
    expect(ctxCancel.liveNodes.size).toBe(4);
    expect(ctxCancel.runningSources.size).toBe(0);
    expect(cancelBus.ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(
      AUDIO_GAIN_DEFAULTS.ambience,
      5,
    );
    ctxCancel.currentTime = 2.38;
    expect(audioCancel.playBlockedThudSfx()).toBe(true);
    audioCancel.dispose();

    // 3. Mid-voice fault rollback: zero leaked nodes, no ambience ducking, no throttle pollution
    const ctxFault = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audioFault = new NightcodexAudio({ createContext: () => ctxFault.asAudioContext() });
    expect(audioFault.unlock()).toBe(true);
    const faultBus = ctxFault.getBusNodes();
    const duckEventsBefore = faultBus.ambienceGain.gain.events.length;

    ctxFault.failOscillatorAfter = 1;
    expect(audioFault.playVictoryFanfare()).toBe(false);
    expect(ctxFault.liveNodes.size).toBe(4);
    expect(ctxFault.runningSources.size).toBe(0);
    expect(faultBus.ambienceGain.gain.events.length).toBe(duckEventsBefore);

    ctxFault.failOscillatorAfter = 1;
    expect(audioFault.playBlockedThudSfx({ kind: 'rejected' })).toBe(false);
    expect(ctxFault.liveNodes.size).toBe(4);
    // Immediate retry succeeds because failed attempt did not pollute throttle stamp
    expect(audioFault.playBlockedThudSfx({ kind: 'rejected' })).toBe(true);
    audioFault.dispose();

    // 4. Voice concurrency cap (24) evicts oldest event voices cleanly + stopAllSfx preserves ambience
    const ctxCap = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audioCap = new NightcodexAudio({ createContext: () => ctxCap.asAudioContext() });
    expect(audioCap.unlock()).toBe(true);
    expect(audioCap.startAmbience('normal')).toBe(true);

    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    for (let i = 0; i < 35; i += 1) {
      ctxCap.advanceTime(0.05);
      expect(audioCap.playShieldGainSfx({ element: elements[i % elements.length] })).toBe(true);
    }
    // Oldest voices evicted (stopCallCount >= 2 from scheduled stop + disposeVoice stop)
    const evictedOscs = ctxCap.oscillators.slice(1).filter((o) => o.stopCallCount >= 2);
    expect(evictedOscs.length).toBeGreaterThanOrEqual(11);

    // stopAllSfx() tears down all active event voices while leaving ambience alive
    audioCap.stopAllSfx();
    expect(audioCap.isAmbienceRunning()).toBe(true);
    expect(ctxCap.liveNodes.size).toBe(9); // 4 bus + 5 ambience bed
    expect(ctxCap.runningSources.size).toBe(2); // ambience noiseSource + lfo

    audioCap.dispose();
    expect(ctxCap.liveNodes.size).toBe(0);
    expect(ctxCap.runningSources.size).toBe(0);
  });

  it('keeps OfflineAudioContext cue & event throttling 100% deterministic across host wall-clock jitter (R84-4)', () => {
    let fakeWallMs = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeWallMs);
    try {
      const offlineCtx = new MockOfflineAudioContext({
        initialState: 'running',
        initialTimeSec: 0,
      });
      const audio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      // 1. Cue throttling (footstep 45ms) must ignore Date.now() wall-clock jumps on OfflineAudioContext
      expect(audio.playCue('footstep')).toBe(true);
      fakeWallMs += 10;
      expect(audio.playCue('footstep')).toBe(false);
      fakeWallMs += 200; // >45ms host wall clock, but audio currentTime is still 0!
      expect(audio.playCue('footstep')).toBe(false);
      // Audio-clock separation (>= 45ms) deterministically unlocks regardless of 0ms wall delta
      expect(audio.playCue('footstep', { delaySec: 0.05 })).toBe(true);

      // 2. Event voice throttling (playWaitSettleSfx 90ms) must also ignore Date.now() on OfflineAudioContext
      expect(audio.playWaitSettleSfx()).toBe(true);
      fakeWallMs += 250;
      expect(audio.playWaitSettleSfx()).toBe(false);
      expect(audio.playWaitSettleSfx({ delaySec: 0.1 })).toBe(true);

      audio.dispose();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('retains t = 0 OfflineAudioContext throttle stamps across 17+ staggered cues and event voices without eviction (R7 #6b)', () => {
    const offlineCtx = new MockOfflineAudioContext({
      initialState: 'running',
      initialTimeSec: 0,
    });
    const audio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Schedule 17 staggered footstep cues across [0.00..0.80s] (50ms spacing, >= 45ms throttle):
    //    t = 0 stamp must NOT be evicted when stamps.length exceeds 16.
    for (let i = 0; i <= 16; i += 1) {
      expect(audio.playCue('footstep', { delaySec: i * 0.05 })).toBe(true);
    }
    expect(audio.playCue('footstep', { delaySec: 0 })).toBe(false);
    expect(audio.playCue('footstep', { delaySec: 0.02 })).toBe(false);
    // 18th valid slot at 0.85s still succeeds, and t = 0 remains throttled.
    expect(audio.playCue('footstep', { delaySec: 0.85 })).toBe(true);
    expect(audio.playCue('footstep', { delaySec: 0 })).toBe(false);

    // 2. Schedule 17 staggered playWaitSettleSfx event voices across [0.00..1.60s] (100ms spacing, >= 90ms throttle):
    //    t = 0 stamp must NOT be evicted.
    for (let i = 0; i <= 16; i += 1) {
      expect(audio.playWaitSettleSfx({ delaySec: i * 0.1 })).toBe(true);
    }
    expect(audio.playWaitSettleSfx({ delaySec: 0 })).toBe(false);
    expect(audio.playWaitSettleSfx({ delaySec: 0.04 })).toBe(false);

    // 3. Schedule 25 staggered playBlockedThudSfx event voices across [0.00..1.92s] (80ms spacing, >= 75ms throttle):
    //    full MAX_EVENT_VOICE_DELAY_SEC horizon retains t = 0 stamp.
    for (let i = 0; i <= 24; i += 1) {
      expect(audio.playBlockedThudSfx({ delaySec: i * 0.08 })).toBe(true);
    }
    expect(audio.playBlockedThudSfx({ delaySec: 0 })).toBe(false);

    audio.dispose();
  });

  it('retains delaySec=0 event-voice anti-stack and combat-onset entries across 35+ valid staggered OfflineAudioContext voices in [0..2.0s] (R8 #6)', () => {
    const offlineCtx = new MockOfflineAudioContext({
      initialState: 'running',
      initialTimeSec: 0,
    });
    const audio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Fill the 3-voice concurrency cap for shield-gain at delaySec = 0 (staggered to 0, 0.044, 0.088)
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(false);

    // Schedule 35 additional valid staggered shield-gain voices across [0.25..1.95s] (50ms spacing)
    for (let i = 0; i < 35; i += 1) {
      expect(audio.playShieldGainSfx({ element: 'earth', delaySec: 0.25 + i * 0.05 })).toBe(true);
    }

    // Cap at delaySec = 0 MUST still be enforced (delaySec=0 entries not evicted at 32)
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(false);

    // Cross-cue combat onset at t = 0 MUST also be retained so playBuffGainSfx({ delaySec: 0 }) micro-staggers
    const oscsBeforeBuff = offlineCtx.oscillators.length;
    const bufsBeforeBuff = offlineCtx.bufferSources.length;
    expect(audio.playBuffGainSfx({ element: 'wood', delaySec: 0 })).toBe(true);
    const buffSources: MockScheduledSource[] = [
      ...offlineCtx.oscillators.slice(oscsBeforeBuff),
      ...offlineCtx.bufferSources.slice(bufsBeforeBuff),
    ];
    const buffStart = Math.min(
      ...buffSources.map((s) => requireDefined(s.startTime, 'buff startTime')),
    );
    expect(buffStart).toBeGreaterThanOrEqual(0.02 - 1e-6);

    audio.dispose();
  });

  it('retains delaySec=0 combat accent headroom across 65+ valid staggered OfflineAudioContext event voices in [0.25..1.95s] (R9 #4)', () => {
    const offlineCtx = new MockOfflineAudioContext({
      initialState: 'running',
      initialTimeSec: 0,
    });
    const audio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain } = offlineCtx.getBusNodes();

    // 1. Schedule 3 delaySec = 0 shield-gain voices (registering 3 combat accents at 0.000, 0.044, 0.088)
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(true);
    expect(audio.playShieldGainSfx({ element: 'metal', delaySec: 0 })).toBe(false);

    // 2. Schedule 69 valid staggered event voices across [0.25..1.95s] (35 shield-gain + 34 buff-gain, > 64 old accent cap)
    for (let i = 0; i < 35; i += 1) {
      expect(audio.playShieldGainSfx({ element: 'earth', delaySec: 0.25 + i * 0.05 })).toBe(true);
    }
    for (let i = 0; i < 34; i += 1) {
      expect(audio.playBuffGainSfx({ element: 'fire', delaySec: 0.275 + i * 0.05 })).toBe(true);
    }

    // 3. Follow-up delaySec = 0 playBuffGainSfx MUST still see the 3 delaySec = 0 accents and receive headroom attenuation (< 1.0)
    const gainsBeforeBuff = offlineCtx.gains.length;
    const oscsBeforeBuff = offlineCtx.oscillators.length;
    const bufsBeforeBuff = offlineCtx.bufferSources.length;
    expect(audio.playBuffGainSfx({ element: 'wood', delaySec: 0 })).toBe(true);

    const buffGains = offlineCtx.gains.slice(gainsBeforeBuff);
    const buffSources: MockScheduledSource[] = [
      ...offlineCtx.oscillators.slice(oscsBeforeBuff),
      ...offlineCtx.bufferSources.slice(bufsBeforeBuff),
    ];
    const buffStart = Math.min(
      ...buffSources.map((s) => requireDefined(s.startTime, 'follow-up buff startTime')),
    );
    const attenuateWrapper = buffGains.find((g) => g.connectionHistory.includes(sfxGain));
    expect(attenuateWrapper).toBeDefined();
    const appliedGainScale = requireDefined(attenuateWrapper, 'attenuateGain wrapper').gain.evaluateAt(
      buffStart,
    );
    expect(appliedGainScale).toBeLessThan(1.0);
    expect(appliedGainScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 1.65), 4);

    audio.dispose();
  });
});

// =============================================================================
// Feature C: Trap Trigger, Evade Whoosh, and Landmark Ritual Event Methods
// =============================================================================

const FEATURE_C_EVENT_CASES: readonly {
  readonly label: string;
  readonly invoke: (audio: NightcodexAudio, delaySec?: number) => boolean;
}[] = [
  {
    label: 'playTrapTriggerSfx (spike_plate)',
    invoke: (a, d) =>
      a.playTrapTriggerSfx({ kind: 'spike_plate', ...(d !== undefined ? { delaySec: d } : {}) }),
  },
  {
    label: 'playTrapTriggerSfx (ember_vent)',
    invoke: (a, d) =>
      a.playTrapTriggerSfx({ kind: 'ember_vent', ...(d !== undefined ? { delaySec: d } : {}) }),
  },
  {
    label: 'playTrapTriggerSfx (corrode_snare)',
    invoke: (a, d) =>
      a.playTrapTriggerSfx({ kind: 'corrode_snare', ...(d !== undefined ? { delaySec: d } : {}) }),
  },
  {
    label: 'playEvadeWhooshSfx (default)',
    invoke: (a, d) => a.playEvadeWhooshSfx(d !== undefined ? { delaySec: d } : undefined),
  },
  {
    label: 'playEvadeWhooshSfx (fire)',
    invoke: (a, d) =>
      a.playEvadeWhooshSfx({ element: 'fire', ...(d !== undefined ? { delaySec: d } : {}) }),
  },
  {
    label: 'playLandmarkRitualSfx (sanctuary_enter)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'sanctuary_enter',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
  {
    label: 'playLandmarkRitualSfx (sanctuary_kindle)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'sanctuary_kindle',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
  {
    label: 'playLandmarkRitualSfx (sanctuary_meditate)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'sanctuary_meditate',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
  {
    label: 'playLandmarkRitualSfx (vault_enter)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'vault_enter',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
  {
    label: 'playLandmarkRitualSfx (altar_enter)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'altar_enter',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
  {
    label: 'playLandmarkRitualSfx (altar_blood_pact)',
    invoke: (a, d) =>
      a.playLandmarkRitualSfx({
        kind: 'altar_blood_pact',
        ...(d !== undefined ? { delaySec: d } : {}),
      }),
  },
];

describe('Feature C — playTrapTriggerSfx, playEvadeWhooshSfx & playLandmarkRitualSfx on NightcodexAudio', () => {
  it.each(FEATURE_C_EVENT_CASES)(
    '$label guards locked/muted/disposed, honors delaySec, routes cleanly to sfxGain with zero ducking, and cleans up 100% of nodes on onended',
    ({ invoke }) => {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });

      // Locked guard
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes).toHaveLength(0);

      expect(audio.unlock()).toBe(true);
      const bus = ctx.getBusNodes();
      const baseNodes = ctx.allNodes.length;
      const baseOscs = ctx.oscillators.length;
      const baseBufs = ctx.bufferSources.length;

      // Muted guard
      audio.setMuted(true);
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes.length).toBe(baseNodes);
      audio.setMuted(false);

      // Normal invocation with beat-aligned delaySec
      const duckEventsBefore = bus.ambienceGain.gain.events.length;
      expect(invoke(audio, 0.15)).toBe(true);

      const newNodes = ctx.allNodes.slice(baseNodes);
      const newSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(baseOscs),
        ...ctx.bufferSources.slice(baseBufs),
      ];
      expect(newSources.length).toBeGreaterThan(0);
      assertAllSourcesRouteToBus(newSources, newNodes, bus.sfxGain, [
        bus.ambienceGain,
        bus.masterGain,
        bus.compressor,
        ctx.destination,
      ]);

      const earliestStart = Math.min(
        ...newSources.map((s) => requireDefined(s.startTime, 'source startTime')),
      );
      expect(earliestStart).toBeCloseTo(4.15, 6);
      expect(bus.ambienceGain.gain.events.length).toBe(duckEventsBefore);

      // Leak-free onended cleanup
      for (const src of newSources) {
        expect(src.onended).not.toBeNull();
        src.triggerEnded();
      }
      for (const node of newNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Post-dispose guard
      audio.dispose();
      const countAfterDispose = ctx.allNodes.length;
      expect(invoke(audio)).toBe(false);
      expect(ctx.allNodes.length).toBe(countAfterDispose);
    },
  );

  it('enforces independent throttle buckets (trap-trigger 60ms, evade-whoosh 45ms, landmark-ritual 65ms), OfflineAudioContext determinism, and stopAllSfx reset', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    // 1. Shared instance: independent buckets NEVER block each other at the exact same timestamp,
    //    immediate duplicates are throttled with 0 nodes, and stopAllSfx() resets all 3 buckets immediately.
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    expect(audio.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(true);
    expect(audio.playEvadeWhooshSfx({ element: 'metal' })).toBe(true);
    expect(audio.playLandmarkRitualSfx({ kind: 'sanctuary_enter' })).toBe(true);

    // Immediate duplicates in each bucket are throttled with 0 spawned nodes
    const nodesAfterFirst = ctx.allNodes.length;
    expect(audio.playTrapTriggerSfx({ kind: 'ember_vent' })).toBe(false);
    expect(audio.playEvadeWhooshSfx({ element: 'water' })).toBe(false);
    expect(audio.playLandmarkRitualSfx({ kind: 'vault_enter' })).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesAfterFirst);

    // stopAllSfx() clears all 3 throttle & anti-stack buckets immediately
    audio.stopAllSfx();
    expect(audio.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(true);
    expect(audio.playEvadeWhooshSfx({ element: 'earth' })).toBe(true);
    expect(audio.playLandmarkRitualSfx({ kind: 'sanctuary_kindle' })).toBe(true);
    audio.dispose();

    // 2. Per-bucket exact throttle thresholds verified on isolated instances
    //    (so cross-cue onset micro-stagger never shifts individual bucket timestamps):
    //    evade-whoosh = 45ms, trap-trigger = 60ms, landmark-ritual = 65ms.
    {
      const evCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
      const evAudio = new NightcodexAudio({ createContext: () => evCtx.asAudioContext() });
      expect(evAudio.unlock()).toBe(true);
      expect(evAudio.playEvadeWhooshSfx({ element: 'metal' })).toBe(true);
      evCtx.advanceTime(0.044);
      expect(evAudio.playEvadeWhooshSfx({ element: 'wood' })).toBe(false);
      evCtx.advanceTime(0.002); // +46ms > 45ms
      expect(evAudio.playEvadeWhooshSfx({ element: 'wood' })).toBe(true);
      evAudio.dispose();
    }
    {
      const trapCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
      const trapAudio = new NightcodexAudio({ createContext: () => trapCtx.asAudioContext() });
      expect(trapAudio.unlock()).toBe(true);
      expect(trapAudio.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(true);
      trapCtx.advanceTime(0.059);
      expect(trapAudio.playTrapTriggerSfx({ kind: 'corrode_snare' })).toBe(false);
      trapCtx.advanceTime(0.002); // +61ms > 60ms
      expect(trapAudio.playTrapTriggerSfx({ kind: 'corrode_snare' })).toBe(true);
      trapAudio.dispose();
    }
    {
      const lmCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
      const lmAudio = new NightcodexAudio({ createContext: () => lmCtx.asAudioContext() });
      expect(lmAudio.unlock()).toBe(true);
      expect(lmAudio.playLandmarkRitualSfx({ kind: 'sanctuary_enter' })).toBe(true);
      lmCtx.advanceTime(0.064);
      expect(lmAudio.playLandmarkRitualSfx({ kind: 'altar_blood_pact' })).toBe(false);
      lmCtx.advanceTime(0.002); // +66ms > 65ms
      expect(lmAudio.playLandmarkRitualSfx({ kind: 'altar_blood_pact' })).toBe(true);
      lmAudio.dispose();
    }

    // 3. OfflineAudioContext ignores Date.now() wall-clock jumps and honors audio-clock delaySec
    let fakeWallMs = 5_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeWallMs);
    try {
      const offlineCtx = new MockOfflineAudioContext({
        initialState: 'running',
        initialTimeSec: 0,
      });
      const offlineAudio = new NightcodexAudio({
        createContext: () => offlineCtx.asAudioContext(),
      });
      expect(offlineAudio.unlock()).toBe(true);
      expect(offlineAudio.playEvadeWhooshSfx({ element: 'fire' })).toBe(true);
      fakeWallMs += 500;
      expect(offlineAudio.playEvadeWhooshSfx({ element: 'fire' })).toBe(false);
      expect(offlineAudio.playEvadeWhooshSfx({ element: 'fire', delaySec: 0.2 })).toBe(true);
      offlineAudio.dispose();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('sanitizes delaySec, softens under reducedStimulus, cancels/prunes delayed voices on live setReducedStimulus(true), rolls back mid-voice faults, and preserves locked miss contracts', () => {
    // 1. Delay sanitization: negative / NaN / ±Infinity -> 0; huge -> clamped to 2.0s
    const ctxDelay = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audioDelay = new NightcodexAudio({ createContext: () => ctxDelay.asAudioContext() });
    expect(audioDelay.unlock()).toBe(true);

    for (const badDelay of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const oscBefore = ctxDelay.oscillators.length;
      const bufBefore = ctxDelay.bufferSources.length;
      expect(audioDelay.playEvadeWhooshSfx({ element: 'water', delaySec: badDelay })).toBe(true);
      const starts = [
        ...ctxDelay.oscillators.slice(oscBefore),
        ...ctxDelay.bufferSources.slice(bufBefore),
      ].map((s) => requireDefined(s.startTime, 'start'));
      expect(Math.min(...starts)).toBeCloseTo(5.0, 6);
      audioDelay.stopAllSfx();
    }

    const oscBeforeHuge = ctxDelay.oscillators.length;
    expect(audioDelay.playLandmarkRitualSfx({ kind: 'sanctuary_meditate', delaySec: 9.5 })).toBe(
      true,
    );
    const hugeStarts = ctxDelay.oscillators
      .slice(oscBeforeHuge)
      .map((o) => requireDefined(o.startTime, 'start'));
    expect(Math.min(...hugeStarts)).toBeCloseTo(7.0, 6); // 5.0 + clamped 2.0
    audioDelay.dispose();

    // 2. Calm mode softening + live setReducedStimulus(true) cancellation & throttle stamp pruning
    const trapKinds: readonly TrapTriggerKind[] = ['spike_plate', 'ember_vent', 'corrode_snare'];
    const landmarkKinds: readonly LandmarkRitualKind[] = [
      'sanctuary_enter',
      'sanctuary_kindle',
      'sanctuary_meditate',
      'vault_enter',
      'altar_enter',
      'altar_blood_pact',
    ];
    for (const kind of trapKinds) {
      const ctxNorm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const normAudio = new NightcodexAudio({
        createContext: () => ctxNorm.asAudioContext(),
        reducedStimulus: false,
      });
      normAudio.unlock();
      const gStart = ctxNorm.gains.length;
      expect(normAudio.playTrapTriggerSfx({ kind })).toBe(true);
      const normPeak = Math.max(
        ...ctxNorm.gains.slice(gStart).map((g) => g.gain.maxWrittenValue()),
      );
      normAudio.dispose();

      const ctxCalm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const calmAudio = new NightcodexAudio({
        createContext: () => ctxCalm.asAudioContext(),
        reducedStimulus: true,
      });
      calmAudio.unlock();
      const cStart = ctxCalm.gains.length;
      expect(calmAudio.playTrapTriggerSfx({ kind })).toBe(true);
      const calmPeak = Math.max(
        ...ctxCalm.gains.slice(cStart).map((g) => g.gain.maxWrittenValue()),
      );
      expect(calmPeak, `calm trap ${kind}`).toBeLessThan(normPeak);
      calmAudio.dispose();
    }
    for (const kind of landmarkKinds) {
      const ctxNorm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const normAudio = new NightcodexAudio({
        createContext: () => ctxNorm.asAudioContext(),
        reducedStimulus: false,
      });
      normAudio.unlock();
      const gStart = ctxNorm.gains.length;
      expect(normAudio.playLandmarkRitualSfx({ kind })).toBe(true);
      const normPeak = Math.max(
        ...ctxNorm.gains.slice(gStart).map((g) => g.gain.maxWrittenValue()),
      );
      normAudio.dispose();

      const ctxCalm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const calmAudio = new NightcodexAudio({
        createContext: () => ctxCalm.asAudioContext(),
        reducedStimulus: true,
      });
      calmAudio.unlock();
      const cStart = ctxCalm.gains.length;
      expect(calmAudio.playLandmarkRitualSfx({ kind })).toBe(true);
      const calmPeak = Math.max(
        ...ctxCalm.gains.slice(cStart).map((g) => g.gain.maxWrittenValue()),
      );
      expect(calmPeak, `calm landmark ${kind}`).toBeLessThan(normPeak);
      calmAudio.dispose();
    }
    const evadeElements: readonly (ElementId | undefined)[] = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    for (const element of evadeElements) {
      const label = element ?? 'neutral';
      const ctxNorm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const normAudio = new NightcodexAudio({
        createContext: () => ctxNorm.asAudioContext(),
        reducedStimulus: false,
      });
      normAudio.unlock();
      const gStart = ctxNorm.gains.length;
      expect(
        normAudio.playEvadeWhooshSfx(element !== undefined ? { element } : undefined),
      ).toBe(true);
      const normPeak = Math.max(
        ...ctxNorm.gains.slice(gStart).map((g) => g.gain.maxWrittenValue()),
      );
      normAudio.dispose();

      const ctxCalm = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const calmAudio = new NightcodexAudio({
        createContext: () => ctxCalm.asAudioContext(),
        reducedStimulus: true,
      });
      calmAudio.unlock();
      const cStart = ctxCalm.gains.length;
      expect(
        calmAudio.playEvadeWhooshSfx(element !== undefined ? { element } : undefined),
      ).toBe(true);
      const calmPeak = Math.max(
        ...ctxCalm.gains.slice(cStart).map((g) => g.gain.maxWrittenValue()),
      );
      expect(calmPeak, `calm evade ${label}`).toBeLessThan(normPeak);
      calmAudio.dispose();
    }

    const ctxCancel = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioCancel = new NightcodexAudio({
      createContext: () => ctxCancel.asAudioContext(),
      reducedStimulus: false,
    });
    expect(audioCancel.unlock()).toBe(true);
    expect(audioCancel.playTrapTriggerSfx({ kind: 'spike_plate', delaySec: 0.4 })).toBe(true);
    expect(audioCancel.playEvadeWhooshSfx({ element: 'fire', delaySec: 0.4 })).toBe(true);
    expect(audioCancel.playLandmarkRitualSfx({ kind: 'altar_blood_pact', delaySec: 0.4 })).toBe(
      true,
    );

    audioCancel.setReducedStimulus(true);
    expect(ctxCancel.liveNodes.size).toBe(4);
    expect(ctxCancel.runningSources.size).toBe(0);
    // Future throttle stamps were pruned -> immediate calm replay succeeds at t=2.38
    ctxCancel.currentTime = 2.38;
    expect(audioCancel.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(true);
    expect(audioCancel.playEvadeWhooshSfx({ element: 'fire' })).toBe(true);
    expect(audioCancel.playLandmarkRitualSfx({ kind: 'altar_blood_pact' })).toBe(true);
    audioCancel.dispose();

    // 3. Mid-voice fault rollback: zero leaked nodes, zero throttle pollution
    const ctxFault = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
    const audioFault = new NightcodexAudio({ createContext: () => ctxFault.asAudioContext() });
    expect(audioFault.unlock()).toBe(true);
    ctxFault.failOscillatorAfter = 1;
    expect(audioFault.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(false);
    expect(ctxFault.liveNodes.size).toBe(4);
    expect(audioFault.playTrapTriggerSfx({ kind: 'spike_plate' })).toBe(true);
    audioFault.dispose();

    // 4. CRITICAL LOCK CHECK: mapBattleEventToSfx('miss') === null & playBattleEvent(miss) === false (0 nodes)
    const ctxLock = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audioLock = new NightcodexAudio({ createContext: () => ctxLock.asAudioContext() });
    expect(audioLock.unlock()).toBe(true);
    const missEv = {
      id: 'lock_miss_ev',
      kind: 'miss' as const,
      sourceId: 'a0',
      targetId: 'f0',
      value: null,
      effectiveness: null,
      label: '未命中',
    };
    expect(mapBattleEventToSfx(missEv)).toBeNull();
    const nodesBeforeMiss = ctxLock.allNodes.length;
    expect(audioLock.playBattleEvent(missEv, 'fire', 0.2)).toBe(false);
    expect(ctxLock.allNodes.length).toBe(nodesBeforeMiss);
    // Dedicated playEvadeWhooshSfx still succeeds cleanly
    expect(audioLock.playEvadeWhooshSfx({ element: 'fire', delaySec: 0.2 })).toBe(true);
    expect(ctxLock.allNodes.length).toBeGreaterThan(nodesBeforeMiss);
    audioLock.dispose();
  });

  // ===========================================================================
  // R16 #1 — Cross-Cue Stagger & combatLimiter Coordination for Feature C Voices
  // ===========================================================================

  interface FeatureCCapturedCall {
    readonly played: boolean;
    readonly nodes: readonly MockAudioNode[];
    readonly gains: readonly MockGainNode[];
    readonly filters: readonly MockBiquadFilterNode[];
    readonly sources: readonly MockScheduledSource[];
    readonly earliestStart: number | null;
    readonly wrapperGainToSfx: MockGainNode | null;
    readonly peakIntoSfx: number;
  }

  function collectFeatureCSourceGainChains(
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

  function measureFeatureCPeakIntoSfx(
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
      for (const gains of collectFeatureCSourceGainChains(src, sfxGain)) {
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

  function captureFeatureCCall(ctx: MockAudioContext, invoke: () => boolean): FeatureCCapturedCall {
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
    const peakIntoSfx = measureFeatureCPeakIntoSfx(sources, sfxGain);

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

  function measureSoloFeatureCPeak(
    invoke: (audio: NightcodexAudio) => boolean,
    options?: { readonly initialTimeSec?: number; readonly expectNoWrapperGain?: boolean },
  ): number {
    const initialTimeSec = options?.initialTimeSec ?? 4.0;
    const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const solo = captureFeatureCCall(ctx, () => invoke(audio));
    expect(solo.played).toBe(true);
    expect(solo.earliestStart).toBeCloseTo(initialTimeSec, 6);
    if (options?.expectNoWrapperGain ?? true) {
      expect(solo.wrapperGainToSfx).toBeNull();
    }
    expect(solo.peakIntoSfx).toBeGreaterThan(0);
    audio.dispose();
    return solo.peakIntoSfx;
  }

  function finishFeatureCSources(calls: readonly FeatureCCapturedCall[]): void {
    for (const call of calls) {
      for (const src of call.sources) {
        src.triggerEnded();
      }
    }
  }

  it('preserves uncontended unity gain, 0ms stagger, direct sfxGain routing (0 wrapper GainNode), and 0 ambience ducking for playTrapTriggerSfx, playEvadeWhooshSfx, and playLandmarkRitualSfx', () => {
    for (const tc of FEATURE_C_EVENT_CASES) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain, ambienceGain } = ctx.getBusNodes();
      const duckEventsBefore = ambienceGain.gain.events.length;

      const call = captureFeatureCCall(ctx, () => tc.invoke(audio, 0.12));
      expect(call.played, tc.label).toBe(true);
      expect(call.earliestStart, tc.label).toBeCloseTo(4.12, 6);
      expect(call.wrapperGainToSfx, tc.label).toBeNull();
      expect(
        call.filters.some((f) => f.connectionHistory.includes(sfxGain)),
        tc.label,
      ).toBe(true);
      expect(call.peakIntoSfx, tc.label).toBeGreaterThan(0);
      expect(ambienceGain.gain.events.length, tc.label).toBe(duckEventsBefore);

      finishFeatureCSources([call]);
      expect(ctx.liveNodes.size, tc.label).toBe(4);
      expect(ctx.runningSources.size, tc.label).toBe(0);
      audio.dispose();
    }
  });

  it('coordinates same-tick trap combos (hit-light + spike_plate, weakness-add + corrode_snare) with cross-cue micro-stagger, combatLimiter burst attenuation, and cap-2 anti-stacking', () => {
    const soloSpikePeak = measureSoloFeatureCPeak((a) =>
      a.playTrapTriggerSfx({ kind: 'spike_plate' }),
    );
    const soloSnarePeak = measureSoloFeatureCPeak((a) =>
      a.playTrapTriggerSfx({ kind: 'corrode_snare' }),
    );
    const soloHeavyPeak = measureSoloFeatureCPeak(
      (a) => a.playCue('hit-heavy', { element: 'metal' }),
      { expectNoWrapperGain: false },
    );

    // 1. Live ExploreScene spike_plate combo: hit-light(metal) -> playTrapTriggerSfx(spike_plate)
    //    must micro-stagger (> 0ms; >= 20ms) and register a combatLimiter accent that attenuates
    //    any co-occurring combat burst instead of colliding at 0ms unity gain.
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const hit = captureFeatureCCall(ctx, () =>
        audio.playCue('hit-light', { element: 'metal' }),
      );
      const trap = captureFeatureCCall(ctx, () =>
        audio.playTrapTriggerSfx({ kind: 'spike_plate' }),
      );
      const heavy = captureFeatureCCall(ctx, () =>
        audio.playCue('hit-heavy', { element: 'metal' }),
      );

      expect(hit.played).toBe(true);
      expect(trap.played).toBe(true);
      expect(heavy.played).toBe(true);
      const tHit = requireDefined(hit.earliestStart, 'spike hit-light start');
      const tTrap = requireDefined(trap.earliestStart, 'spike trap start');
      const tHeavy = requireDefined(heavy.earliestStart, 'spike followup heavy start');
      expect(tHit).toBeCloseTo(4.0, 6);
      expect(tTrap - tHit).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tHeavy - tTrap).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(heavy.peakIntoSfx).toBeLessThan(soloHeavyPeak * 0.85);

      finishFeatureCSources([hit, trap, heavy]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // 2. Live ExploreScene corrode_snare combo: weakness-add(wood) -> playTrapTriggerSfx(corrode_snare)
    //    micro-staggers in both orders and coordinates through combatLimiter.
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const weak = captureFeatureCCall(ctx, () =>
        audio.playCue('weakness-add', { element: 'wood' }),
      );
      const trap = captureFeatureCCall(ctx, () =>
        audio.playTrapTriggerSfx({ kind: 'corrode_snare' }),
      );
      const heavy = captureFeatureCCall(ctx, () =>
        audio.playCue('hit-heavy', { element: 'metal' }),
      );

      expect(weak.played).toBe(true);
      expect(trap.played).toBe(true);
      expect(heavy.played).toBe(true);
      const tWeak = requireDefined(weak.earliestStart, 'snare weakness-add start');
      const tTrap = requireDefined(trap.earliestStart, 'snare trap start');
      const tHeavy = requireDefined(heavy.earliestStart, 'snare followup heavy start');
      expect(tWeak).toBeCloseTo(4.0, 6);
      expect(tTrap - tWeak).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(tHeavy - tTrap).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(heavy.peakIntoSfx).toBeLessThan(soloHeavyPeak * 0.85);

      finishFeatureCSources([weak, trap, heavy]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();

      // Reverse order: playTrapTriggerSfx(corrode_snare) -> weakness-add(wood)
      const ctxRev = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.5 });
      const audioRev = new NightcodexAudio({ createContext: () => ctxRev.asAudioContext() });
      expect(audioRev.unlock()).toBe(true);
      const trapRev = captureFeatureCCall(ctxRev, () =>
        audioRev.playTrapTriggerSfx({ kind: 'corrode_snare' }),
      );
      const weakRev = captureFeatureCCall(ctxRev, () =>
        audioRev.playCue('weakness-add', { element: 'wood' }),
      );
      expect(trapRev.played).toBe(true);
      expect(weakRev.played).toBe(true);
      const tTrapRev = requireDefined(trapRev.earliestStart, 'reverse snare trap start');
      const tWeakRev = requireDefined(weakRev.earliestStart, 'reverse snare weakness-add start');
      expect(tTrapRev).toBeCloseTo(4.5, 6);
      expect(tWeakRev - tTrapRev).toBeGreaterThanOrEqual(0.02 - 1e-6);
      finishFeatureCSources([trapRev, weakRev]);
      expect(ctxRev.liveNodes.size).toBe(4);
      expect(ctxRev.runningSources.size).toBe(0);
      audioRev.dispose();
    }

    // 3. Burst-contended spike_plate & corrode_snare (preceded by combat accent) both micro-stagger
    //    AND attenuate directly through tracked wrapper GainNode (< 1.0) with leak-free cleanup.
    for (const tc of [
      {
        label: 'spike_plate',
        cue: (a: NightcodexAudio) => a.playCue('hit-light', { element: 'metal' }),
        trap: (a: NightcodexAudio) => a.playTrapTriggerSfx({ kind: 'spike_plate' }),
        soloPeak: soloSpikePeak,
      },
      {
        label: 'corrode_snare',
        cue: (a: NightcodexAudio) => a.playCue('weakness-add', { element: 'wood' }),
        trap: (a: NightcodexAudio) => a.playTrapTriggerSfx({ kind: 'corrode_snare' }),
        soloPeak: soloSnarePeak,
      },
    ]) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const accent = captureFeatureCCall(ctx, () =>
        audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
      );
      const pairedCue = captureFeatureCCall(ctx, () => tc.cue(audio));
      const trap = captureFeatureCCall(ctx, () => tc.trap(audio));

      expect(accent.played, tc.label).toBe(true);
      expect(pairedCue.played, tc.label).toBe(true);
      expect(trap.played, tc.label).toBe(true);
      const tCue = requireDefined(pairedCue.earliestStart, `${tc.label} cue start`);
      const tTrap = requireDefined(trap.earliestStart, `${tc.label} trap start`);
      expect(tTrap - tCue, tc.label).toBeGreaterThanOrEqual(0.02 - 1e-6);
      const wrapper = requireDefined(trap.wrapperGainToSfx, `${tc.label} wrapper GainNode`);
      expect(wrapper.gain.evaluateAt(tTrap), tc.label).toBeGreaterThan(0.25);
      expect(wrapper.gain.evaluateAt(tTrap), tc.label).toBeLessThan(0.75);
      expect(trap.peakIntoSfx, tc.label).toBeLessThan(tc.soloPeak * 0.75);

      finishFeatureCSources([accent, pairedCue, trap]);
      expect(wrapper.disconnectCount, tc.label).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size, tc.label).toBe(4);
      expect(ctx.runningSources.size, tc.label).toBe(0);
      audio.dispose();
    }

    // 4. Same-key cap-2 (0.28s window): 2nd trap at +70ms attenuates <= 0.62 via wrapper GainNode;
    //    3rd trap at +140ms is rejected with 0 nodes.
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 6.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const c1 = captureFeatureCCall(ctx, () => audio.playTrapTriggerSfx({ kind: 'spike_plate' }));
      ctx.advanceTime(0.07);
      const c2 = captureFeatureCCall(ctx, () => audio.playTrapTriggerSfx({ kind: 'spike_plate' }));
      ctx.advanceTime(0.07);
      const c3 = captureFeatureCCall(ctx, () => audio.playTrapTriggerSfx({ kind: 'spike_plate' }));

      expect([c1.played, c2.played, c3.played]).toEqual([true, true, false]);
      expect(c1.wrapperGainToSfx).toBeNull();
      const w2 = requireDefined(c2.wrapperGainToSfx, 'trap 2nd wrapper GainNode');
      expect(w2.gain.evaluateAt(requireDefined(c2.earliestStart, 'c2 start'))).toBeLessThanOrEqual(
        0.62 + 1e-6,
      );
      expect(c2.peakIntoSfx).toBeLessThan(c1.peakIntoSfx * 0.7);
      expect(c3.nodes).toHaveLength(0);

      finishFeatureCSources([c1, c2]);
      expect(w2.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
  });

  it('coordinates same-tick playLandmarkRitualSfx(altar_blood_pact) <-> unlock-chime in both orders with cross-cue stagger, combatLimiter attenuation, and cap-2 enforcement', () => {
    const soloPactPeak = measureSoloFeatureCPeak((a) =>
      a.playLandmarkRitualSfx({ kind: 'altar_blood_pact' }),
    );
    const soloChimePeak = measureSoloFeatureCPeak((a) => a.playCue('unlock-chime'), {
      expectNoWrapperGain: false,
    });

    // Forward order (ExploreScene altar_resolved): altar_blood_pact -> unlock-chime
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const pact = captureFeatureCCall(ctx, () =>
        audio.playLandmarkRitualSfx({ kind: 'altar_blood_pact' }),
      );
      const chime = captureFeatureCCall(ctx, () => audio.playCue('unlock-chime'));

      expect(pact.played).toBe(true);
      expect(chime.played).toBe(true);
      const tPact = requireDefined(pact.earliestStart, 'forward pact start');
      const tChime = requireDefined(chime.earliestStart, 'forward chime start');
      expect(tPact).toBeCloseTo(4.0, 6);
      expect(pact.wrapperGainToSfx).toBeNull();
      expect(tChime - tPact).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(chime.peakIntoSfx).toBeLessThan(soloChimePeak * 0.85);

      finishFeatureCSources([pact, chime]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order: unlock-chime -> altar_blood_pact
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const chime = captureFeatureCCall(ctx, () => audio.playCue('unlock-chime'));
      const pact = captureFeatureCCall(ctx, () =>
        audio.playLandmarkRitualSfx({ kind: 'altar_blood_pact' }),
      );

      expect(chime.played).toBe(true);
      expect(pact.played).toBe(true);
      const tChime = requireDefined(chime.earliestStart, 'reverse chime start');
      const tPact = requireDefined(pact.earliestStart, 'reverse pact start');
      expect(tChime).toBeCloseTo(4.0, 6);
      expect(tPact - tChime).toBeGreaterThanOrEqual(0.02 - 1e-6);
      const pactWrapper = requireDefined(pact.wrapperGainToSfx, 'reverse pact wrapper GainNode');
      expect(pactWrapper.gain.evaluateAt(tPact)).toBeGreaterThan(0.25);
      expect(pactWrapper.gain.evaluateAt(tPact)).toBeLessThan(0.75);
      expect(pact.peakIntoSfx).toBeLessThan(soloPactPeak * 0.75);

      finishFeatureCSources([chime, pact]);
      expect(pactWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Cap-2 (0.22s window) on rapid landmark rituals spaced 70ms apart (past 65ms throttle)
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const r1 = captureFeatureCCall(ctx, () =>
        audio.playLandmarkRitualSfx({ kind: 'sanctuary_enter' }),
      );
      ctx.advanceTime(0.07);
      const r2 = captureFeatureCCall(ctx, () =>
        audio.playLandmarkRitualSfx({ kind: 'sanctuary_kindle' }),
      );
      ctx.advanceTime(0.07);
      const r3 = captureFeatureCCall(ctx, () =>
        audio.playLandmarkRitualSfx({ kind: 'sanctuary_meditate' }),
      );

      expect([r1.played, r2.played, r3.played]).toEqual([true, true, false]);
      expect(r1.wrapperGainToSfx).toBeNull();
      const w2 = requireDefined(r2.wrapperGainToSfx, 'landmark 2nd wrapper GainNode');
      expect(w2.gain.evaluateAt(requireDefined(r2.earliestStart, 'r2 start'))).toBeLessThan(0.75);
      expect(r3.nodes).toHaveLength(0);

      finishFeatureCSources([r1, r2]);
      expect(w2.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
  });

  it('coordinates same-tick playElementalCombatSfx <-> playEvadeWhooshSfx in both orders with cross-cue stagger, combatLimiter attenuation, and cap-3 anti-stacking', () => {
    const soloEvadePeak = measureSoloFeatureCPeak((a) =>
      a.playEvadeWhooshSfx({ element: 'fire' }),
    );
    const soloElemPeak = measureSoloFeatureCPeak(
      (a) =>
        a.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'neutral',
        }),
      { expectNoWrapperGain: false },
    );

    // Forward order (AoE hit + evade miss on same beat): playElementalCombatSfx -> playEvadeWhooshSfx
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = ctx.getBusNodes();
      const duckEventsBefore = ambienceGain.gain.events.length;

      const elem = captureFeatureCCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );
      const evade = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'fire' }));

      expect(elem.played).toBe(true);
      expect(evade.played).toBe(true);
      const tElem = requireDefined(elem.earliestStart, 'forward elem start');
      const tEvade = requireDefined(evade.earliestStart, 'forward evade start');
      expect(tElem).toBeCloseTo(4.0, 6);
      expect(tEvade - tElem).toBeGreaterThanOrEqual(0.02 - 1e-6);

      const evadeWrapper = requireDefined(evade.wrapperGainToSfx, 'forward evade wrapper GainNode');
      expect(evadeWrapper.gain.evaluateAt(tEvade)).toBeGreaterThan(0.25);
      expect(evadeWrapper.gain.evaluateAt(tEvade)).toBeLessThan(0.75);
      expect(evade.peakIntoSfx).toBeLessThan(soloEvadePeak * 0.75);
      expect(ambienceGain.gain.events.length).toBe(duckEventsBefore);

      finishFeatureCSources([elem, evade]);
      expect(evadeWrapper.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Reverse order: playEvadeWhooshSfx -> playElementalCombatSfx
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const evade = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'fire' }));
      const elem = captureFeatureCCall(ctx, () =>
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'neutral',
        }),
      );

      expect(evade.played).toBe(true);
      expect(elem.played).toBe(true);
      const tEvade = requireDefined(evade.earliestStart, 'reverse evade start');
      const tElem = requireDefined(elem.earliestStart, 'reverse elem start');
      expect(tEvade).toBeCloseTo(4.0, 6);
      expect(evade.wrapperGainToSfx).toBeNull();
      expect(tElem - tEvade).toBeGreaterThanOrEqual(0.02 - 1e-6);
      expect(elem.peakIntoSfx).toBeLessThan(soloElemPeak * 0.85);

      finishFeatureCSources([evade, elem]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }

    // Cap-3 (0.14s window) on rapid evade-whoosh calls spaced 46ms apart (past 45ms throttle):
    // 1st unity, 2nd & 3rd attenuated via wrapper GainNode, 4th rejected with 0 nodes.
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const e1 = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'metal' }));
      ctx.advanceTime(0.046);
      const e2 = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'wood' }));
      ctx.advanceTime(0.046);
      const e3 = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'water' }));
      ctx.advanceTime(0.046); // +138ms < 140ms capWindowSec -> 4th must be capped!
      const e4 = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'fire' }));

      expect([e1.played, e2.played, e3.played, e4.played]).toEqual([true, true, true, false]);
      expect(e1.wrapperGainToSfx).toBeNull();
      const w2 = requireDefined(e2.wrapperGainToSfx, 'evade 2nd wrapper GainNode');
      const w3 = requireDefined(e3.wrapperGainToSfx, 'evade 3rd wrapper GainNode');
      expect(w2.gain.evaluateAt(requireDefined(e2.earliestStart, 'e2 start'))).toBeLessThan(0.75);
      expect(w3.gain.evaluateAt(requireDefined(e3.earliestStart, 'e3 start'))).toBeLessThan(
        w2.gain.evaluateAt(requireDefined(e2.earliestStart, 'e2 start')),
      );
      expect(e4.nodes).toHaveLength(0);

      finishFeatureCSources([e1, e2, e3]);
      expect(w2.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(w3.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
  });

  // =========================================================================
  // R100-Play-1 + 2F Stele Brazier: playLoreVaultChimeSfx, playBossSummonSfx,
  // playSteleBrazierIgniteSfx & live fled (unit-swap + evade-whoosh) coordination
  // =========================================================================

  it('R100-Play-1: playLoreVaultChimeSfx gates mute/lock/dispose, throttles 65ms, softens in calm mode, caps at 2, and coordinates cleanly with unlock-chime without leaks', () => {
    // 1. Solo uncontended unity routing + calm attenuation + clean disposal
    let normPeak = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.playLoreVaultChimeSfx()).toBe(false);
      expect(audio.unlock()).toBe(true);

      const solo = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(solo.played).toBe(true);
      expect(solo.wrapperGainToSfx).toBeNull();
      expect(requireDefined(solo.earliestStart, 'lore solo start')).toBeCloseTo(2.0, 6);
      normPeak = solo.peakIntoSfx;
      expect(normPeak).toBeGreaterThan(0.05);
      expect(normPeak).toBeLessThan(0.28);

      // 65ms throttle: 40ms rejected with 0 nodes, 70ms admitted
      ctx.advanceTime(0.04);
      const throttled = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(throttled.played).toBe(false);
      expect(throttled.nodes).toHaveLength(0);

      ctx.advanceTime(0.03); // total 70ms >= 65ms
      const second = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(second.played).toBe(true);

      // Cap-2 (0.22s window): 3rd call at +140ms rejected with 0 nodes
      ctx.advanceTime(0.07);
      const third = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(third.played).toBe(false);
      expect(third.nodes).toHaveLength(0);

      finishFeatureCSources([solo, second]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);

      // Mute / background-suspended / disposed gates
      ctx.advanceTime(0.5);
      audio.setMuted(true);
      expect(audio.playLoreVaultChimeSfx()).toBe(false);
      audio.setMuted(false);
      audio.setBackgroundSuspended(true);
      expect(audio.playLoreVaultChimeSfx()).toBe(false);
      audio.setBackgroundSuspended(false);
      audio.dispose();
      expect(audio.playLoreVaultChimeSfx()).toBe(false);
    }

    // 2. Calm mode (reducedStimulus: true) visibly softens peak
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      audio.setReducedStimulus(true);

      const calm = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(calm.played).toBe(true);
      expect(calm.peakIntoSfx).toBeLessThan(normPeak * 0.85);
      finishFeatureCSources([calm]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    // 3. Cross-cue coordination: live lore_vault with relic (unlock-chime -> playLoreVaultChimeSfx)
    //    micro-staggers >= 20ms cleanly and leaves 0 leaked nodes
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const chime = captureFeatureCCall(ctx, () => audio.playCue('unlock-chime'));
      const lore = captureFeatureCCall(ctx, () => audio.playLoreVaultChimeSfx());
      expect(chime.played).toBe(true);
      expect(lore.played).toBe(true);
      const tChime = requireDefined(chime.earliestStart, 'lore combo unlock-chime start');
      const tLore = requireDefined(lore.earliestStart, 'lore combo chime start');
      expect(tChime).toBeCloseTo(4.0, 6);
      expect(tLore - tChime).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishFeatureCSources([chime, lore]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('R100-Play-1: playBossSummonSfx supports all 5 elements + delaySec, throttles 60ms, softens in calm mode, caps at 2, and cross-cue staggers with unit-swap in both orders', () => {
    let normPeak = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.playBossSummonSfx({ element: 'wood' })).toBe(false);
      expect(audio.unlock()).toBe(true);

      const solo = captureFeatureCCall(ctx, () =>
        audio.playBossSummonSfx({ element: 'wood', delaySec: 0.2 }),
      );
      expect(solo.played).toBe(true);
      expect(solo.wrapperGainToSfx).toBeNull();
      expect(requireDefined(solo.earliestStart, 'boss summon delayed start')).toBeCloseTo(2.2, 6);
      normPeak = solo.peakIntoSfx;
      expect(normPeak).toBeGreaterThan(0.05);
      expect(normPeak).toBeLessThan(0.32);
      finishFeatureCSources([solo]);
      expect(ctx.liveNodes.size).toBe(4);

      // All 5 elements spaced cleanly + invalid delaySec clamping
      ctx.advanceTime(0.6);
      for (const el of ['metal', 'wood', 'water', 'fire', 'earth'] as const) {
        const call = captureFeatureCCall(ctx, () =>
          audio.playBossSummonSfx({ element: el, delaySec: Number.NaN }),
        );
        expect(call.played, `element ${el}`).toBe(true);
        finishFeatureCSources([call]);
        ctx.advanceTime(0.3);
      }
      expect(ctx.liveNodes.size).toBe(4);

      // 60ms throttle + cap-2 (0.22s)
      const s1 = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'water' }));
      ctx.advanceTime(0.04);
      const sThrot = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'water' }));
      ctx.advanceTime(0.025); // +65ms >= 60ms
      const s2 = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'fire' }));
      ctx.advanceTime(0.065); // +130ms < 220ms cap-2
      const s3 = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'earth' }));
      expect([s1.played, sThrot.played, s2.played, s3.played]).toEqual([true, false, true, false]);
      expect(sThrot.nodes).toHaveLength(0);
      expect(s3.nodes).toHaveLength(0);
      finishFeatureCSources([s1, s2]);
      expect(ctx.liveNodes.size).toBe(4);

      // Delayed playBossSummonSfx cancelled cleanly by live setReducedStimulus(true) with 0 leaked nodes
      ctx.advanceTime(0.5);
      const delayedSummon = captureFeatureCCall(ctx, () =>
        audio.playBossSummonSfx({ element: 'fire', delaySec: 0.4 }),
      );
      expect(delayedSummon.played).toBe(true);
      expect(ctx.runningSources.size).toBeGreaterThan(0);
      audio.setReducedStimulus(true);
      expect(ctx.runningSources.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    // Calm softening
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      audio.setReducedStimulus(true);

      const calm = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood' }));
      expect(calm.played).toBe(true);
      expect(calm.peakIntoSfx).toBeLessThan(normPeak * 0.85);
      finishFeatureCSources([calm]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    // Cross-cue coordination in BOTH orders:
    // Forward (normal boss_summoned): unit-swap -> playBossSummonSfx
    // Reverse (live full->calm reschedule): playBossSummonSfx -> unit-swap
    for (const reverse of [false, true]) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const first = reverse
        ? captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood', delaySec: 0.2 }))
        : captureFeatureCCall(ctx, () => audio.playCue('unit-swap', { element: 'wood', delaySec: 0.2 }));
      const second = reverse
        ? captureFeatureCCall(ctx, () => audio.playCue('unit-swap', { element: 'wood', delaySec: 0.2 }))
        : captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood', delaySec: 0.2 }));

      expect(first.played).toBe(true);
      expect(second.played).toBe(true);
      const tFirst = requireDefined(first.earliestStart, `boss_summoned first (reverse=${reverse})`);
      const tSecond = requireDefined(second.earliestStart, `boss_summoned second (reverse=${reverse})`);
      expect(tFirst).toBeCloseTo(4.2, 6);
      expect(tSecond - tFirst).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishFeatureCSources([first, second]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('2F Stele Brazier & live fled combo: playSteleBrazierIgniteSfx distinguishes quiet vs alerted, softens in calm mode, throttles 65ms, caps at 2, and unit-swap + evade-whoosh micro-stagger cleanly', () => {
    let quietPeak = 0;
    let alertedPeak = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.playSteleBrazierIgniteSfx({ alertedEnemies: false })).toBe(false);
      expect(audio.unlock()).toBe(true);

      const quiet = captureFeatureCCall(ctx, () =>
        audio.playSteleBrazierIgniteSfx({ alertedEnemies: false }),
      );
      expect(quiet.played).toBe(true);
      expect(quiet.wrapperGainToSfx).toBeNull();
      quietPeak = quiet.peakIntoSfx;
      finishFeatureCSources([quiet]);

      ctx.advanceTime(0.4);
      const alerted = captureFeatureCCall(ctx, () =>
        audio.playSteleBrazierIgniteSfx({ alertedEnemies: true }),
      );
      expect(alerted.played).toBe(true);
      expect(alerted.wrapperGainToSfx).toBeNull();
      alertedPeak = alerted.peakIntoSfx;
      // Alerted adds A2 + E4 + E5 patrol-tension partials -> strictly more oscillators than quiet
      expect(alerted.sources.length).toBeGreaterThan(quiet.sources.length);
      finishFeatureCSources([alerted]);
      expect(ctx.liveNodes.size).toBe(4);

      // 65ms throttle + cap-2 (0.22s)
      ctx.advanceTime(0.4);
      const b1 = captureFeatureCCall(ctx, () => audio.playSteleBrazierIgniteSfx({ alertedEnemies: false }));
      ctx.advanceTime(0.04);
      const bThrot = captureFeatureCCall(ctx, () => audio.playSteleBrazierIgniteSfx({ alertedEnemies: true }));
      ctx.advanceTime(0.03); // +70ms >= 65ms
      const b2 = captureFeatureCCall(ctx, () => audio.playSteleBrazierIgniteSfx({ alertedEnemies: true }));
      ctx.advanceTime(0.07); // +140ms < 220ms cap-2
      const b3 = captureFeatureCCall(ctx, () => audio.playSteleBrazierIgniteSfx({ alertedEnemies: false }));
      expect([b1.played, bThrot.played, b2.played, b3.played]).toEqual([true, false, true, false]);
      expect(bThrot.nodes).toHaveLength(0);
      expect(b3.nodes).toHaveLength(0);
      finishFeatureCSources([b1, b2]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    // Calm softening for both quiet and alerted
    for (const tc of [
      { alertedEnemies: false, normPeak: quietPeak },
      { alertedEnemies: true, normPeak: alertedPeak },
    ]) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      audio.setReducedStimulus(true);

      const calm = captureFeatureCCall(ctx, () =>
        audio.playSteleBrazierIgniteSfx({ alertedEnemies: tc.alertedEnemies }),
      );
      expect(calm.played).toBe(true);
      expect(calm.peakIntoSfx).toBeLessThan(tc.normPeak * 0.85);
      finishFeatureCSources([calm]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    // Live fled combo: unit-swap(focus) -> playEvadeWhooshSfx({ element: 'wood' }) micro-staggers cleanly
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const swap = captureFeatureCCall(ctx, () => audio.playCue('unit-swap', { variant: 'focus' }));
      const evade = captureFeatureCCall(ctx, () => audio.playEvadeWhooshSfx({ element: 'wood' }));
      expect(swap.played).toBe(true);
      expect(evade.played).toBe(true);
      const tSwap = requireDefined(swap.earliestStart, 'fled unit-swap start');
      const tEvade = requireDefined(evade.earliestStart, 'fled evade-whoosh start');
      expect(tSwap).toBeCloseTo(5.0, 6);
      expect(tEvade - tSwap).toBeGreaterThanOrEqual(0.02 - 1e-6);

      finishFeatureCSources([swap, evade]);
      expect(ctx.liveNodes.size).toBe(4);
      expect(ctx.runningSources.size).toBe(0);
      audio.dispose();
    }
  });

  it('R19 #2: boss-summon participates symmetrically in CLIMAX_HERO_EVENT_KEYS 0.72x multi-hero headroom attenuation', () => {
    // Direction 1: boss-gong + boss-element-shift -> boss-summon gets extra 0.72x multi-hero headroom
    // compared to 2 non-hero combat accents (hit-heavy + hit-crit, both registersCombatAccent: true) -> boss-summon.
    let peakAfter2NonHeroes = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const h = captureFeatureCCall(ctx, () => audio.playCue('hit-heavy', { element: 'metal' }));
      const w = captureFeatureCCall(ctx, () => audio.playCue('hit-crit', { element: 'wood' }));
      const s = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood' }));
      expect(s.played).toBe(true);
      peakAfter2NonHeroes = s.peakIntoSfx;
      finishFeatureCSources([h, w, s]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    let peakAfter2Heroes = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const g = captureFeatureCCall(ctx, () => audio.playCue('boss-gong'));
      const sh = captureFeatureCCall(ctx, () =>
        audio.playBossElementShiftSfx({ toElement: 'fire' }),
      );
      const s = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood' }));
      expect(s.played).toBe(true);
      peakAfter2Heroes = s.peakIntoSfx;
      finishFeatureCSources([g, sh, s]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
    expect(
      peakAfter2Heroes,
      'boss-summon after 2 concurrent hero voices must apply extra 0.72x headroom scaling',
    ).toBeLessThan(peakAfter2NonHeroes * 0.8);

    // Direction 2: boss-gong + boss-summon -> boss-charge sees 2 concurrent other hero voices and applies 0.72x
    let chargePeakAfter1Hero1NonHero = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const g = captureFeatureCCall(ctx, () => audio.playCue('boss-gong'));
      const h = captureFeatureCCall(ctx, () => audio.playCue('hit-heavy', { element: 'metal' }));
      const c = captureFeatureCCall(ctx, () => audio.playBossChargeSfx({ element: 'fire' }));
      expect(c.played).toBe(true);
      chargePeakAfter1Hero1NonHero = c.peakIntoSfx;
      finishFeatureCSources([g, h, c]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }

    let chargePeakAfterGongAndSummon = 0;
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const g = captureFeatureCCall(ctx, () => audio.playCue('boss-gong'));
      const s = captureFeatureCCall(ctx, () => audio.playBossSummonSfx({ element: 'wood' }));
      const c = captureFeatureCCall(ctx, () => audio.playBossChargeSfx({ element: 'fire' }));
      expect(c.played).toBe(true);
      chargePeakAfterGongAndSummon = c.peakIntoSfx;
      finishFeatureCSources([g, s, c]);
      expect(ctx.liveNodes.size).toBe(4);
      audio.dispose();
    }
    expect(
      chargePeakAfterGongAndSummon,
      'boss-charge after boss-gong + boss-summon must apply extra 0.72x multi-hero headroom scaling',
    ).toBeLessThan(chargePeakAfter1Hero1NonHero * 0.8);
  });
});
