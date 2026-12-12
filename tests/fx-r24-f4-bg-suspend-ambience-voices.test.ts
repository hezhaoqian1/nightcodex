import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';

// =============================================================================
// Spec-Checked Mock WebAudio Harness (strict TS, zero `any`)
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
  readonly immediateStopCount: number;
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
  public immediateStopCount = 0;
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
  public stopTime: number | null = null;
  public stopCallCount = 0;
  public immediateStopCount = 0;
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

  public start(when = 0): void {
    if (this.started || !Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start(${when})`);
    }
    this.started = true;
    this.startTime = when;
    this.onStartHook(this);
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be stopped before start');
    }
    this.stopCallCount += 1;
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

  private readonly omitCancelAndHold: boolean;

  constructor(options?: MockAudioContextOptions) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.omitCancelAndHold = options?.omitCancelAndHold ?? false;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public suspend(): Promise<void> {
    this.suspendCallCount += 1;
    if (this.state !== 'closed') {
      this.state = 'suspended';
    }
    return Promise.resolve();
  }

  public resume(): Promise<void> {
    this.resumeCallCount += 1;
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
}

interface AudioStateInspector {
  readonly activeVoices: ReadonlySet<unknown>;
  readonly ambienceVoices: ReadonlySet<unknown>;
}

function inspectAudio(audio: NightcodexAudio): AudioStateInspector {
  return audio as unknown as AudioStateInspector;
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('F4 — setBackgroundSuspended(true) reclaims active ambienceVoices (guqin harmonics) before suspending', () => {
  it.each([false, true])(
    'stops and disconnects all in-flight guqin harmonic voices alongside active SFX on suspend, and restarts ambience cleanly on resume without re-playing old notes (reducedStimulus=%s)',
    (reducedStimulus) => {
      vi.useFakeTimers();
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      const internals = inspectAudio(audio);

      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      expect(ctx.liveNodes.size).toBe(9); // 4 persistent bus + 5 ambience bed
      expect(ctx.runningSources.size).toBe(2); // pink-noise bed + LFO
      expect(vi.getTimerCount()).toBe(1);

      // Trigger two in-flight guqin harmonics (kept active without firing onended).
      const nodesBeforeGuqin = ctx.allNodes.length;
      const oscsBeforeGuqin = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      ctx.advanceTime(0.35);
      vi.advanceTimersToNextTimer();

      const guqinNodes = ctx.allNodes.slice(nodesBeforeGuqin);
      const guqinOscs = ctx.oscillators.slice(oscsBeforeGuqin);
      const expectedOscsPerHarmonic = reducedStimulus ? 1 : 2;
      const expectedNodesPerHarmonic = reducedStimulus ? 3 : 5;
      expect(guqinOscs).toHaveLength(expectedOscsPerHarmonic * 2);
      expect(guqinNodes).toHaveLength(expectedNodesPerHarmonic * 2);
      expect(internals.ambienceVoices.size).toBe(2);
      expect(internals.activeVoices.size).toBe(2);

      for (const osc of guqinOscs) {
        expect(osc.started).toBe(true);
        expect(osc.stopCallCount).toBe(1); // initial scheduled stop(t + ...)
        expect(osc.immediateStopCount).toBe(0);
        expect(osc.onended).not.toBeNull();
        expect(osc.disconnectCount).toBe(0);
        expect(ctx.runningSources.has(osc)).toBe(true);
      }

      // Simultaneously trigger active SFX voices across cue, combat, event, and secret-reveal pipelines.
      const nodesBeforeSfx = ctx.allNodes.length;
      const oscsBeforeSfx = ctx.oscillators.length;
      const bufsBeforeSfx = ctx.bufferSources.length;
      expect(audio.playCue('boss-gong', { delaySec: 0.2 })).toBe(true);
      expect(audio.playElementalCombatSfx({ element: 'water', tier: 'ultimate', delaySec: 0.3 })).toBe(
        true,
      );
      expect(audio.playVictoryFanfare({ delaySec: 0.4 })).toBe(true);
      expect(audio.playSecretRevealSfx({ delaySec: 0.15 })).toBe(true);

      const sfxNodes = ctx.allNodes.slice(nodesBeforeSfx);
      const sfxSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(oscsBeforeSfx),
        ...ctx.bufferSources.slice(bufsBeforeSfx),
      ];
      expect(sfxNodes.length).toBeGreaterThan(0);
      expect(sfxSources.length).toBeGreaterThan(0);
      expect(internals.ambienceVoices.size).toBe(2);
      expect(internals.activeVoices.size).toBeGreaterThanOrEqual(6);

      // Background-suspend -> MUST immediately stop & disconnect every guqin harmonic AND SFX voice.
      expect(audio.setBackgroundSuspended(true)).toBe(true);
      expect(audio.isBackgroundSuspended()).toBe(true);
      expect(ctx.suspendCallCount).toBe(1);
      expect(ctx.state).toBe('suspended');
      expect(vi.getTimerCount()).toBe(0);

      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(4); // only persistent bus nodes remain

      for (const osc of guqinOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.stopCallCount).toBeGreaterThanOrEqual(2);
        expect(osc.onended).toBeNull();
        expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(osc.activeConnections.size).toBe(0);
      }
      for (const node of guqinNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
        expect(ctx.liveNodes.has(node)).toBe(false);
      }
      for (const src of sfxSources) {
        expect(src.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(src.onended).toBeNull();
      }
      for (const node of sfxNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Resume from background with ctx.currentTime frozen at suspended timestamp:
      // ambience bed & guqin timer restart cleanly, and zero old guqin nodes remain live or re-play.
      expect(audio.setBackgroundSuspended(false)).toBe(true);
      expect(audio.isBackgroundSuspended()).toBe(false);
      expect(audio.isAmbienceRunning()).toBe(true);
      expect(ctx.state).toBe('running');
      expect(ctx.liveNodes.size).toBe(9); // 4 bus + 5 fresh ambience bed
      expect(ctx.runningSources.size).toBe(2); // fresh noiseSource + fresh LFO only
      expect(vi.getTimerCount()).toBe(1);
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);
      for (const oldOsc of guqinOscs) {
        expect(ctx.runningSources.has(oldOsc)).toBe(false);
        expect(ctx.liveNodes.has(oldOsc)).toBe(false);
      }

      // Next scheduled guqin timer tick plays a fresh harmonic cleanly and releases on end.
      ctx.advanceTime(1.0);
      const oscsBeforeFreshGuqin = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const freshGuqinOscs = ctx.oscillators.slice(oscsBeforeFreshGuqin);
      expect(freshGuqinOscs).toHaveLength(expectedOscsPerHarmonic);
      expect(internals.ambienceVoices.size).toBe(1);
      expect(internals.activeVoices.size).toBe(1);
      for (const freshOsc of freshGuqinOscs) {
        expect(freshOsc.startTime).toBeCloseTo(ctx.currentTime, 6);
        freshOsc.triggerEnded();
      }
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
    },
  );

  it('reclaims still-decaying ambienceVoices on setBackgroundSuspended(true) even after setMuted(true) or setAmbienceVolume(0) already released the bed', () => {
    vi.useFakeTimers();

    for (const preSilence of ['mute', 'volumeZero'] as const) {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = inspectAudio(audio);

      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      const oscsBeforeGuqin = ctx.oscillators.length;
      const nodesBeforeGuqin = ctx.allNodes.length;
      vi.advanceTimersToNextTimer();

      const guqinOscs = ctx.oscillators.slice(oscsBeforeGuqin);
      const guqinNodes = ctx.allNodes.slice(nodesBeforeGuqin);
      expect(guqinOscs).toHaveLength(2);
      expect(internals.ambienceVoices.size).toBe(1);

      // Muting / zero-ambience releases the bed while letting smooth 15ms bus fade finish naturally.
      if (preSilence === 'mute') {
        audio.setMuted(true);
      } else {
        audio.setAmbienceVolume(0);
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(internals.ambienceVoices.size).toBe(1);

      // Background-suspending before that guqin harmonic naturally ends must still reclaim it immediately.
      expect(audio.setBackgroundSuspended(true)).toBe(true);
      expect(ctx.suspendCallCount).toBe(1);
      expect(ctx.state).toBe('suspended');
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expect(ctx.liveNodes.size).toBe(4);

      for (const osc of guqinOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }
      for (const node of guqinNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Resuming while still muted/zero keeps bed unmounted; restoring audio cleanly remounts bed.
      expect(audio.setBackgroundSuspended(false)).toBe(true);
      expect(ctx.liveNodes.size).toBe(4);
      if (preSilence === 'mute') {
        audio.setMuted(false);
      } else {
        audio.setAmbienceVolume(0.5);
      }
      expect(ctx.liveNodes.size).toBe(9);
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      audio.dispose();
    }
  });

  it('remains fault-resilient when ambience voice stop(), disconnect(), or onended teardown throws: clears remaining voices, runs stopAllSfx(), and suspends AudioContext', () => {
    vi.useFakeTimers();

    // 1. Throwing .stop() and .disconnect() on the first guqin harmonic voice
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = inspectAudio(audio);

      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      // Trigger 1st guqin harmonic
      const v1NodeStart = ctx.allNodes.length;
      const v1OscStart = ctx.oscillators.length;
      const v1FilterStart = ctx.biquadFilters.length;
      vi.advanceTimersToNextTimer();
      const v1Nodes = ctx.allNodes.slice(v1NodeStart);
      const v1Oscs = ctx.oscillators.slice(v1OscStart);
      const v1Lp = requireDefined(ctx.biquadFilters[v1FilterStart], '1st guqin lowpass');
      const v1Fund = requireDefined(v1Oscs[0], '1st guqin fundamental');
      const v1Harm = requireDefined(v1Oscs[1], '1st guqin 2nd harmonic');

      // Trigger 2nd guqin harmonic
      ctx.advanceTime(0.3);
      const v2NodeStart = ctx.allNodes.length;
      const v2OscStart = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const v2Nodes = ctx.allNodes.slice(v2NodeStart);
      const v2Oscs = ctx.oscillators.slice(v2OscStart);
      expect(v2Oscs).toHaveLength(2);

      // Add active SFX voice
      const sfxOscStart = ctx.oscillators.length;
      const sfxNodeStart = ctx.allNodes.length;
      expect(audio.playCue('boss-gong', { delaySec: 0.25 })).toBe(true);
      expect(audio.playVictoryFanfare({ delaySec: 0.35 })).toBe(true);
      const sfxOscs = ctx.oscillators.slice(sfxOscStart);
      const sfxNodes = ctx.allNodes.slice(sfxNodeStart);
      expect(sfxOscs.length).toBeGreaterThan(0);

      expect(internals.ambienceVoices.size).toBe(2);
      expect(internals.activeVoices.size).toBe(4);

      // Inject throwing stop() & disconnect() on 1st guqin voice
      let faultyStopCalls = 0;
      let faultyOscDisconnectCalls = 0;
      let faultyLpDisconnectCalls = 0;
      v1Fund.stop = () => {
        faultyStopCalls += 1;
        throw new Error('Injected ambience voice stop() fault');
      };
      v1Fund.disconnect = () => {
        faultyOscDisconnectCalls += 1;
        throw new Error('Injected ambience voice osc disconnect() fault');
      };
      v1Lp.disconnect = () => {
        faultyLpDisconnectCalls += 1;
        throw new Error('Injected ambience voice filter disconnect() fault');
      };

      const stopAllSfxSpy = vi.spyOn(audio, 'stopAllSfx');

      let result = false;
      expect(() => {
        result = audio.setBackgroundSuspended(true);
      }).not.toThrow();

      expect(result).toBe(true);
      expect(audio.isBackgroundSuspended()).toBe(true);
      expect(faultyStopCalls).toBe(1);
      expect(faultyOscDisconnectCalls).toBe(1);
      expect(faultyLpDisconnectCalls).toBe(1);
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(1);
      expect(ctx.suspendCallCount).toBe(1);
      expect(ctx.state).toBe('suspended');
      expect(vi.getTimerCount()).toBe(0);

      // All ambience & active voices cleared
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);

      // Sibling 2nd harmonic and non-faulting nodes of voice 1 still stopped/disconnected
      expect(v1Harm.immediateStopCount).toBeGreaterThanOrEqual(1);
      expect(v1Harm.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(v1Harm.onended).toBeNull();
      for (const node of v1Nodes) {
        if (node !== v1Fund && node !== v1Lp) {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
        }
      }

      // Entire 2nd guqin harmonic voice still stopped and disconnected
      for (const osc of v2Oscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }
      for (const node of v2Nodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Active SFX voices still stopped and disconnected via stopAllSfx()
      for (const osc of sfxOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }
      for (const node of sfxNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      audio.dispose();
    }

    // 2. Hostile throwing onended setter on 1st guqin voice (throws inside disposeVoice before voice 2):
    //    must still isolate per-voice failure, reclaim 2nd guqin voice, run stopAllSfx(), and suspend ctx.
    {
      const ctx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = inspectAudio(audio);

      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      const v1OscStart = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const v1Fund = requireDefined(ctx.oscillators[v1OscStart], 'hostile 1st guqin fundamental');

      ctx.advanceTime(0.3);
      const v2NodeStart = ctx.allNodes.length;
      const v2OscStart = ctx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const v2Nodes = ctx.allNodes.slice(v2NodeStart);
      const v2Oscs = ctx.oscillators.slice(v2OscStart);

      const sfxOscStart = ctx.oscillators.length;
      expect(audio.playCue('boss-gong', { delaySec: 0.2 })).toBe(true);
      const sfxOscs = ctx.oscillators.slice(sfxOscStart);

      Object.defineProperty(v1Fund, 'onended', {
        configurable: true,
        get: () => null,
        set: () => {
          throw new Error('Injected hostile onended setter fault');
        },
      });

      const stopAllSfxSpy = vi.spyOn(audio, 'stopAllSfx');

      let result = false;
      expect(() => {
        result = audio.setBackgroundSuspended(true);
      }).not.toThrow();

      expect(result).toBe(true);
      expect(stopAllSfxSpy).toHaveBeenCalledTimes(1);
      expect(ctx.suspendCallCount).toBe(1);
      expect(ctx.state).toBe('suspended');
      expect(internals.ambienceVoices.size).toBe(0);
      expect(internals.activeVoices.size).toBe(0);

      for (const osc of v2Oscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }
      for (const node of v2Nodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }
      for (const osc of sfxOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.onended).toBeNull();
      }

      // Clean resume still works afterwards
      expect(audio.setBackgroundSuspended(false)).toBe(true);
      expect(ctx.state).toBe('running');
      expect(vi.getTimerCount()).toBe(1);

      audio.dispose();
    }
  });
});
