import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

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

interface AudioStateInspector {
  readonly activeVoices: ReadonlySet<unknown>;
  readonly ambienceDuckKnots: readonly unknown[];
  readonly cueStackEntries: ReadonlyMap<string, readonly unknown[]>;
  readonly combatOnsetTimesSec: readonly number[];
  readonly elementalOnsetTimesSec: readonly number[];
  readonly lastCueTime: ReadonlyMap<string, readonly unknown[]>;
  readonly lastEventTime: ReadonlyMap<string, readonly unknown[]>;
  readonly activeSecretRevealEntries: readonly unknown[];
  readonly staticSfxFilters: ReadonlyMap<string, MockAudioNode>;
  readonly staticSfxFilterInUse: ReadonlyMap<unknown, number>;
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

describe('AUD5-4 — setBackgroundSuspended(true) reclaims pending/active SFX and transient queues before suspending', () => {
  it.each([false, true])(
    'disposes delayed cue/combat/event voices, clears duck knots, combat limiter, and anti-stack state on suspend, and resumes cleanly without stale bursts (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      vi.useFakeTimers();
      const ctx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = inspectAudio(audio);

      expect(audio.unlock()).toBe(true);
      const busNodes = ctx.getBusNodes();
      const { ambienceGain } = busNodes;
      audio.setAmbienceFloorTheme('corrode_tide');
      expect(audio.startAmbience('boss')).toBe(true);
      expect(ctx.liveNodes.size).toBe(9); // 4 persistent bus + 5 ambience bed
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      const nodesBeforeSfx = ctx.allNodes.length;
      const oscsBeforeSfx = ctx.oscillators.length;
      const bufsBeforeSfx = ctx.bufferSources.length;

      // Schedule delayed SFX across cue, elemental combat, event voice, secret-reveal, and throttled event pipelines.
      expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(true);
      expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(true); // saturates boss-gong maxVoicesInWindow=2
      expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(false);

      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate', delaySec: 0.5 }),
      ).toBe(true);
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.5 }),
      ).toBe(true); // saturates fire maxSameElementInWindow=2
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.5 }),
      ).toBe(false);

      expect(audio.playVictoryFanfare({ delaySec: 0.6 })).toBe(true);
      expect(audio.playSecretRevealSfx({ delaySec: 0.3 })).toBe(true);
      expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(true);
      expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(false); // throttled within 75ms

      const sfxNodes = ctx.allNodes.slice(nodesBeforeSfx);
      const sfxSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(oscsBeforeSfx),
        ...ctx.bufferSources.slice(bufsBeforeSfx),
      ];
      expect(sfxNodes.length).toBeGreaterThan(0);
      expect(sfxSources.length).toBeGreaterThan(0);
      expect(internals.activeVoices.size).toBeGreaterThanOrEqual(7);
      expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
      expect(internals.cueStackEntries.size).toBeGreaterThan(0);
      expect(internals.elementalOnsetTimesSec.length).toBeGreaterThan(0);
      expect(internals.lastEventTime.size).toBeGreaterThan(0);
      expect(internals.activeSecretRevealEntries.length).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeLessThan(AUDIO_GAIN_DEFAULTS.ambience * 0.75);

      // Hide tab -> must immediately reclaim all non-ambience SFX voices, clear queues/ducks, tear down ambience, and suspend ctx.
      expect(audio.setBackgroundSuspended(true)).toBe(true);
      expect(audio.isBackgroundSuspended()).toBe(true);
      expect(ctx.suspendCallCount).toBe(1);
      expect(ctx.state).toBe('suspended');
      expect(vi.getTimerCount()).toBe(0);

      expect(internals.activeVoices.size).toBe(0);
      expect(internals.ambienceDuckKnots.length).toBe(0);
      expect(internals.cueStackEntries.size).toBe(0);
      expect(internals.combatOnsetTimesSec.length).toBe(0);
      expect(internals.elementalOnsetTimesSec.length).toBe(0);
      expect(internals.lastCueTime.size).toBe(0);
      expect(internals.lastEventTime.size).toBe(0);
      expect(internals.activeSecretRevealEntries.length).toBe(0);
      expect(internals.staticSfxFilterInUse.size).toBe(0);

      const cachedStaticFilters = new Set<MockAudioNode>(internals.staticSfxFilters.values());
      const persistentNodes = new Set<MockAudioNode>([
        busNodes.sfxGain,
        busNodes.ambienceGain,
        busNodes.masterGain,
        busNodes.compressor,
        ...cachedStaticFilters,
      ]);
      expect(ctx.liveNodes.size).toBe(persistentNodes.size); // only persistent bus + cached static SFX filter nodes remain
      for (const liveNode of ctx.liveNodes) {
        expect(persistentNodes.has(liveNode)).toBe(true);
      }
      expect(ctx.runningSources.size).toBe(0);
      for (const node of sfxNodes) {
        if (cachedStaticFilters.has(node)) {
          // Persistent static filters stay passively wired to sfxGain across suspend/resume until dispose().
          expect(node.activeConnections.size).toBe(1);
          expect(node.activeConnections.has(busNodes.sfxGain)).toBe(true);
        } else {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
        }
      }
      for (const src of sfxSources) {
        expect(src.onended).toBeNull();
        expect(src.stopCallCount).toBeGreaterThanOrEqual(1);
      }

      // Pending future ambience ducks were cancelled and recovered to base ambience gain.
      expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);
      expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);

      // Return to foreground with ctx.currentTime still frozen at 2.0:
      // ambience restores cleanly, zero stale SFX remain, and fresh SFX are not blocked/staggered by cancelled state.
      expect(() => audio.setBackgroundSuspended(false)).not.toThrow();
      expect(audio.isBackgroundSuspended()).toBe(false);
      expect(ctx.state).toBe('running');
      expect(ctx.liveNodes.size).toBe(9 + cachedStaticFilters.size); // 4 bus + 5 restored ambience bed + cached static filters
      expect(ctx.runningSources.size).toBe(2);
      expect(vi.getTimerCount()).toBe(1);

      const freshNodeStart = ctx.allNodes.length;
      const freshOscStart = ctx.oscillators.length;
      const freshBufStart = ctx.bufferSources.length;

      expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(true);
      const freshGongSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(freshOscStart),
        ...ctx.bufferSources.slice(freshBufStart),
      ];
      const earliestGongStart = Math.min(
        ...freshGongSources.map((s) => requireDefined(s.startTime, 'fresh boss-gong startTime')),
      );
      // Starts cleanly at exact 2.4 (neither rejected nor micro-staggered to 2.475 by stale anti-stack state).
      expect(earliestGongStart).toBeCloseTo(2.4, 6);

      // Fresh elemental combat SFX at the exact same window is NOT blocked by stale CombatBurstLimiter entries.
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.5 }),
      ).toBe(true);
      expect(audio.playVictoryFanfare({ delaySec: 0.6 })).toBe(true);
      expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(true);

      // Cleanly complete the fresh SFX voices and advance time across the old window.
      const allFreshNodes = ctx.allNodes.slice(freshNodeStart);
      const allFreshSources: MockScheduledSource[] = [
        ...ctx.oscillators.slice(freshOscStart),
        ...ctx.bufferSources.slice(freshBufStart),
      ];
      ctx.advanceTime(1.5);
      for (const src of allFreshSources) {
        src.triggerEnded();
      }
      const postResumeCachedFilters = new Set<MockAudioNode>(internals.staticSfxFilters.values());
      expect(ctx.liveNodes.size).toBe(9 + postResumeCachedFilters.size);
      for (const node of allFreshNodes) {
        if (!postResumeCachedFilters.has(node)) {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
        }
      }
      expect(ctx.runningSources.size).toBe(2);
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.staticSfxFilterInUse.size).toBe(0);

      audio.dispose();
      expect(ctx.liveNodes.size).toBe(0);
      expect(ctx.runningSources.size).toBe(0);
      expect(internals.staticSfxFilters.size).toBe(0);
      expect(internals.staticSfxFilterInUse.size).toBe(0);
      for (const filterNode of [...cachedStaticFilters, ...postResumeCachedFilters]) {
        expect(filterNode.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(filterNode.activeConnections.size).toBe(0);
      }
    },
  );

  it('still reclaims SFX, tears down ambience, runs safeSuspendContext, and returns true even if ctx.currentTime or stopAllSfx throws during setBackgroundSuspended(true)', () => {
    vi.useFakeTimers();

    // 1. Throwing ctx.currentTime getter during setBackgroundSuspended(true)
    const ctxClock = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioClock = new NightcodexAudio({ createContext: () => ctxClock.asAudioContext() });
    const internalsClock = inspectAudio(audioClock);

    expect(audioClock.unlock()).toBe(true);
    expect(audioClock.startAmbience('normal')).toBe(true);
    expect(audioClock.playCue('boss-gong', { delaySec: 0.4 })).toBe(true);
    expect(
      audioClock.playElementalCombatSfx({ element: 'fire', tier: 'ultimate', delaySec: 0.5 }),
    ).toBe(true);
    expect(audioClock.playVictoryFanfare({ delaySec: 0.6 })).toBe(true);
    expect(internalsClock.activeVoices.size).toBe(3);

    let throwClock = true;
    let timeBacking = 2.0;
    Object.defineProperty(ctxClock, 'currentTime', {
      configurable: true,
      get() {
        if (throwClock) {
          throw new Error('Injected AudioContext.currentTime fault during background suspend');
        }
        return timeBacking;
      },
      set(v: number) {
        timeBacking = v;
      },
    });

    let suspendResult = false;
    expect(() => {
      suspendResult = audioClock.setBackgroundSuspended(true);
    }).not.toThrow();
    expect(suspendResult).toBe(true);
    expect(audioClock.isBackgroundSuspended()).toBe(true);
    expect(ctxClock.suspendCallCount).toBe(1);
    expect(ctxClock.state).toBe('suspended');
    expect(vi.getTimerCount()).toBe(0);
    expect(internalsClock.activeVoices.size).toBe(0);
    expect(internalsClock.ambienceDuckKnots.length).toBe(0);
    expect(internalsClock.cueStackEntries.size).toBe(0);
    expect(ctxClock.liveNodes.size).toBe(4);
    expect(ctxClock.runningSources.size).toBe(0);

    // Restore clock and resume cleanly
    throwClock = false;
    expect(audioClock.setBackgroundSuspended(false)).toBe(true);
    expect(audioClock.isBackgroundSuspended()).toBe(false);
    expect(ctxClock.state).toBe('running');
    expect(ctxClock.liveNodes.size).toBe(9);
    expect(ctxClock.runningSources.size).toBe(2);
    expect(audioClock.playCue('boss-gong')).toBe(true);
    audioClock.dispose();

    // 2. Defensive resilience: even if stopAllSfx() itself throws unexpectedly, safeSuspendContext still runs and returns true
    const ctxFault = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audioFault = new NightcodexAudio({ createContext: () => ctxFault.asAudioContext() });
    expect(audioFault.unlock()).toBe(true);
    expect(audioFault.startAmbience('normal')).toBe(true);

    const stopSpy = vi.spyOn(audioFault, 'stopAllSfx').mockImplementationOnce(() => {
      throw new Error('Injected unexpected stopAllSfx fault');
    });

    let faultResult = false;
    expect(() => {
      faultResult = audioFault.setBackgroundSuspended(true);
    }).not.toThrow();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(faultResult).toBe(true);
    expect(audioFault.isBackgroundSuspended()).toBe(true);
    expect(ctxFault.suspendCallCount).toBe(1);
    expect(ctxFault.state).toBe('suspended');
    expect(ctxFault.liveNodes.size).toBe(4);
    expect(ctxFault.runningSources.size).toBe(0);
    audioFault.dispose();
  });
});
