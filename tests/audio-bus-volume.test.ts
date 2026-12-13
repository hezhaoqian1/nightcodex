import { describe, expect, it, vi } from 'vitest';
import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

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
  public cancelAndHoldAtTime?: (cancelTime: number) => MockAudioParam;
  public valueReadOverride: (() => number) | null = null;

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
    if (this.valueReadOverride !== null) {
      return this.valueReadOverride();
    }
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Invalid AudioParam.value assignment (${next}) on ${this.name}`);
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
        `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires a strictly positive preceding value, got ${prevValue}`,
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

  constructor(nodeKind: MockNodeKind) {
    this.nodeKind = nodeKind;
  }

  public connect<T extends ConnectionTarget>(destination: T): T {
    this.activeConnections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockDestinationNode extends MockAudioNode {
  constructor() {
    super('destination');
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('gain');
    this.gain = new MockAudioParam('gain', 1, getCurrentTime, omitCancelAndHold);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('compressor');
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

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('biquadFilter');
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime, omitCancelAndHold);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime, omitCancelAndHold);
  }
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public stopTime: number | null = null;
  public immediateStopCount = 0;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime, omitCancelAndHold);
  }

  public start(when = 0): void {
    if (this.started || !Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator start(${when})`);
    }
    this.started = true;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockOscillatorNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.immediateStopCount += 1;
    }
    this.stopTime = when ?? this.getCurrentTime();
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
      throw new RangeError(`Channel index ${channel} out of bounds`);
    }
    return data;
  }
}

class MockAudioBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public stopTime: number | null = null;
  public immediateStopCount = 0;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('bufferSource');
    this.getCurrentTime = getCurrentTime;
  }

  public start(when = 0): void {
    if (this.started || !Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start(${when})`);
    }
    this.started = true;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.immediateStopCount += 1;
    }
    this.stopTime = when ?? this.getCurrentTime();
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
  public readonly sampleRate: number;
  public readonly destination = new MockDestinationNode();

  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public suspendCallCount = 0;

  private readonly omitCancelAndHold: boolean;

  constructor(options?: {
    readonly initialState?: AudioContextState;
    readonly initialTimeSec?: number;
    readonly sampleRate?: number;
    readonly omitCancelAndHold?: boolean;
  }) {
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
    const node = new MockGainNode(() => this.currentTime, this.omitCancelAndHold);
    this.gains.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(() => this.currentTime, this.omitCancelAndHold);
    this.compressors.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(() => this.currentTime, this.omitCancelAndHold);
    this.biquadFilters.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(() => this.currentTime, this.omitCancelAndHold);
    this.oscillators.push(node);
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
    const node = new MockAudioBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    return node;
  }

  public getBusNodes(): BusNodes {
    expect(this.compressors).toHaveLength(1);
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterFeeders = this.gains.filter((g) => g.connectionHistory.includes(compressor));
    expect(masterFeeders).toHaveLength(1);
    const masterGain = requireDefined(masterFeeders[0], 'masterGain');

    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    expect(busFeeders).toHaveLength(2);

    const sfxGain = requireDefined(busFeeders[0], 'sfxGain');
    const ambienceGain = requireDefined(busFeeders[1], 'ambienceGain');
    expect(sfxGain).not.toBe(ambienceGain);
    return { sfxGain, ambienceGain, masterGain, compressor };
  }
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

describe('Per-bus SFX & Ambience volume controls and dynamic ambience ducking base', () => {
  it('defaults sfxVolume and ambienceVolume to 1.0 with exact backward-compatible bus gains', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });

    expect(audio.getSfxVolume()).toBe(1);
    expect(audio.getAmbienceVolume()).toBe(1);
    expect(audio.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);

    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain, masterGain } = mockCtx.getBusNodes();

    expect(sfxGain.gain.value).toBe(AUDIO_GAIN_DEFAULTS.sfx);
    expect(ambienceGain.gain.value).toBe(AUDIO_GAIN_DEFAULTS.ambience);
    expect(masterGain.gain.value).toBe(AUDIO_GAIN_DEFAULTS.master);
    expect(sfxGain.gain.events).toHaveLength(0);
    expect(ambienceGain.gain.events).toHaveLength(0);

    // Operationally verify SFX traffic enters sfxGain and ambience enters ambienceGain.
    const gainsBeforeCue = mockCtx.gains.length;
    expect(audio.playCue('ui-click')).toBe(true);
    const cueGains = mockCtx.gains.slice(gainsBeforeCue);
    expect(cueGains.some((g) => g.connectionHistory.includes(sfxGain))).toBe(true);
    expect(cueGains.some((g) => g.connectionHistory.includes(ambienceGain))).toBe(false);

    const gainsBeforeAmb = mockCtx.gains.length;
    expect(audio.startAmbience('normal')).toBe(true);
    const ambGains = mockCtx.gains.slice(gainsBeforeAmb);
    expect(ambGains.some((g) => g.connectionHistory.includes(ambienceGain))).toBe(true);

    audio.dispose();
  });

  it('applies, clamps, and sanitizes constructor sfxVolume and ambienceVolume options', () => {
    const ctxValid = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audioValid = new NightcodexAudio({
      createContext: () => ctxValid.asAudioContext(),
      sfxVolume: 0.6,
      ambienceVolume: 0.4,
    });
    expect(audioValid.getSfxVolume()).toBe(0.6);
    expect(audioValid.getAmbienceVolume()).toBe(0.4);
    expect(audioValid.prewarm()).toBe(true);
    const busValid = ctxValid.getBusNodes();
    expect(busValid.sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.6, 6);
    expect(busValid.ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.4, 6);
    expect(busValid.sfxGain.gain.events).toHaveLength(0);
    expect(busValid.ambienceGain.gain.events).toHaveLength(0);
    audioValid.dispose();

    const ctxClamped = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audioClamped = new NightcodexAudio({
      createContext: () => ctxClamped.asAudioContext(),
      sfxVolume: -0.75,
      ambienceVolume: 3.5,
    });
    expect(Object.is(audioClamped.getSfxVolume(), 0)).toBe(true);
    expect(audioClamped.getAmbienceVolume()).toBe(1);
    expect(audioClamped.unlock()).toBe(true);
    const busClamped = ctxClamped.getBusNodes();
    expect(busClamped.sfxGain.gain.value).toBe(0);
    expect(busClamped.ambienceGain.gain.value).toBe(AUDIO_GAIN_DEFAULTS.ambience);
    audioClamped.dispose();

    const audioNegZero = new NightcodexAudio({
      createContext: () => null,
      sfxVolume: -0,
      ambienceVolume: -0,
    });
    expect(Object.is(audioNegZero.getSfxVolume(), 0)).toBe(true);
    expect(Object.is(audioNegZero.getAmbienceVolume(), 0)).toBe(true);
    audioNegZero.dispose();

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const audioBad = new NightcodexAudio({
        createContext: () => null,
        sfxVolume: bad,
        ambienceVolume: bad,
      });
      expect(audioBad.getSfxVolume()).toBe(1);
      expect(audioBad.getAmbienceVolume()).toBe(1);
      audioBad.dispose();
    }
  });

  it('stores pre-unlock setter values, ramps smoothly with anchored 15ms automation (including mid-ramp interruption), suppresses no-ops, ignores non-finite, and stays independent of mute', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      muted: true,
    });

    // Setting before prewarm/unlock stores volumes and applies them cleanly on graph init.
    audio.setSfxVolume(0.5);
    audio.setAmbienceVolume(0.4);
    expect(audio.getSfxVolume()).toBe(0.5);
    expect(audio.getAmbienceVolume()).toBe(0.4);

    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain, masterGain } = mockCtx.getBusNodes();
    expect(masterGain.gain.value).toBe(0);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.4, 6);
    expect(sfxGain.gain.events).toHaveLength(0);
    expect(ambienceGain.gain.events).toHaveLength(0);

    // Updating both bus volumes while muted updates bus gains without lifting masterGain above 0.
    const masterEventsBeforeBusChange = masterGain.gain.events.length;
    audio.setSfxVolume(1.0);
    audio.setAmbienceVolume(0.8);
    expect(audio.getSfxVolume()).toBe(1.0);
    expect(audio.getAmbienceVolume()).toBe(0.8);
    expect(masterGain.gain.value).toBe(0);
    expect(masterGain.gain.events.length).toBe(masterEventsBeforeBusChange);

    expect(sfxGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.sfx * 0.5, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.sfx, time: 2.015 },
    ]);
    expect(ambienceGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.4, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.8, time: 2.015 },
    ]);

    // Mid-ramp interruption at +0.0075s anchors exact in-flight values with zero step click.
    mockCtx.advanceTime(0.0075);
    const inFlightSfx = sfxGain.gain.value;
    const inFlightAmb = ambienceGain.gain.value;
    expect(inFlightSfx).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.75, 6);
    expect(inFlightAmb).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.6, 6);

    audio.setSfxVolume(0.2);
    audio.setAmbienceVolume(0.2);
    expect(sfxGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0075 },
      { kind: 'setValueAtTime', value: inFlightSfx, time: 2.0075 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.sfx * 0.2, time: 2.0225 },
    ]);
    expect(ambienceGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0075 },
      { kind: 'setValueAtTime', value: inFlightAmb, time: 2.0075 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.2, time: 2.0225 },
    ]);

    mockCtx.advanceTime(0.02);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.2, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.2, 6);

    // Unmuting restores masterGain cleanly while keeping updated bus gains intact.
    audio.setMuted(false);
    mockCtx.advanceTime(0.02);
    expect(masterGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.2, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.2, 6);

    // Redundant calls and non-finite inputs schedule zero extra automation.
    const sfxCount = sfxGain.gain.events.length;
    const ambCount = ambienceGain.gain.events.length;
    audio.setSfxVolume(0.2);
    audio.setAmbienceVolume(0.2);
    audio.setSfxVolume(Number.NaN);
    audio.setSfxVolume(Number.POSITIVE_INFINITY);
    audio.setSfxVolume(Number.NEGATIVE_INFINITY);
    audio.setAmbienceVolume(Number.NaN);
    audio.setAmbienceVolume(Number.POSITIVE_INFINITY);
    audio.setAmbienceVolume(Number.NEGATIVE_INFINITY);
    expect(sfxGain.gain.events).toHaveLength(sfxCount);
    expect(ambienceGain.gain.events).toHaveLength(ambCount);

    // Clamping upper/lower bounds and redundant clamped calls.
    audio.setSfxVolume(99);
    audio.setAmbienceVolume(-5);
    expect(audio.getSfxVolume()).toBe(1);
    expect(Object.is(audio.getAmbienceVolume(), 0)).toBe(true);
    const sfxAfterClamp = sfxGain.gain.events.length;
    const ambAfterClamp = ambienceGain.gain.events.length;
    audio.setSfxVolume(4.2);
    audio.setAmbienceVolume(-0);
    expect(sfxGain.gain.events).toHaveLength(sfxAfterClamp);
    expect(ambienceGain.gain.events).toHaveLength(ambAfterClamp);

    mockCtx.advanceTime(0.02);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx, 6);
    expect(ambienceGain.gain.value).toBe(0);

    audio.dispose();
  });

  it('uses cancelScheduledValues + setValueAtTime fallback smoothly (including mid-ramp interruption) when cancelAndHoldAtTime is absent', () => {
    const mockCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 3.0,
      omitCancelAndHold: true,
    });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
    expect(sfxGain.gain.cancelAndHoldAtTime).toBeUndefined();
    expect(ambienceGain.gain.cancelAndHoldAtTime).toBeUndefined();

    audio.setSfxVolume(0.0);
    audio.setAmbienceVolume(0.0);
    expect(sfxGain.gain.events).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.sfx, time: 3.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 3.015 },
    ]);
    expect(ambienceGain.gain.events).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience, time: 3.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 3.015 },
    ]);

    mockCtx.advanceTime(0.0075);
    const midSfx = sfxGain.gain.value;
    const midAmb = ambienceGain.gain.value;
    expect(midSfx).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
    expect(midAmb).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.5, 6);

    audio.setSfxVolume(1.0);
    audio.setAmbienceVolume(0.8);
    expect(sfxGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0075 },
      { kind: 'setValueAtTime', value: midSfx, time: 3.0075 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.sfx, time: 3.0225 },
    ]);
    expect(ambienceGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0075 },
      { kind: 'setValueAtTime', value: midAmb, time: 3.0075 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.8, time: 3.0225 },
    ]);

    mockCtx.advanceTime(0.02);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.8, 6);

    audio.dispose();
  });

  it('handles externally closed context and post-dispose calls without throwing or scheduling automation', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();

    mockCtx.state = 'closed';
    const sfxEventsClosed = sfxGain.gain.events.length;
    const ambEventsClosed = ambienceGain.gain.events.length;

    expect(() => audio.setSfxVolume(0.3)).not.toThrow();
    expect(() => audio.setAmbienceVolume(0.3)).not.toThrow();
    expect(audio.getSfxVolume()).toBe(0.3);
    expect(audio.getAmbienceVolume()).toBe(0.3);
    expect(sfxGain.gain.events).toHaveLength(sfxEventsClosed);
    expect(ambienceGain.gain.events).toHaveLength(ambEventsClosed);

    audio.dispose();
    expect(() => audio.setSfxVolume(0.7)).not.toThrow();
    expect(() => audio.setAmbienceVolume(0.7)).not.toThrow();
    expect(sfxGain.gain.events).toHaveLength(sfxEventsClosed);
    expect(ambienceGain.gain.events).toHaveLength(ambEventsClosed);
  });

  it('scales boss-gong, shield-break, and elemental crit ducking around AUDIO_GAIN_DEFAULTS.ambience * ambienceVolume', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      ambienceVolume: 0.4,
    });
    expect(audio.unlock()).toBe(true);

    const { ambienceGain } = mockCtx.getBusNodes();
    const scaledBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

    // 1. Deep duck (boss-gong): 0.10 -> 0.05 at +0.2s -> 0.10 at +1.0s (never overshooting to 0.25)
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(scaledBase * 0.75, 6);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(scaledBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(scaledBase * 0.75, 6);
    expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(scaledBase, 6);

    // 2. Elemental crit duck (duckRatio = 0.72): 0.10 -> 0.072 at +0.2s -> 0.10 at +1.0s
    mockCtx.advanceTime(2.0); // t = 4.0
    expect(
      audio.playElementalCombatSfx({
        element: 'fire',
        tier: 'heavy',
        relation: 'advantage',
        isCrit: true,
      }),
    ).toBe(true);
    expect(ambienceGain.gain.evaluateAt(4.0)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(scaledBase * 0.72, 6);
    expect(ambienceGain.gain.evaluateAt(5.0)).toBeCloseTo(scaledBase, 6);

    // 3. Mid-duck overlap (shield-break -> boss-gong +0.1s) after raising ambienceVolume to 0.5 (base 0.125)
    mockCtx.advanceTime(2.0); // t = 6.0
    audio.setAmbienceVolume(0.5);
    mockCtx.advanceTime(0.05); // t = 6.05
    const halfBase = AUDIO_GAIN_DEFAULTS.ambience * 0.5; // 0.125
    expect(ambienceGain.gain.value).toBeCloseTo(halfBase, 6);

    expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
    mockCtx.advanceTime(0.1); // t = 6.15 (mid-duck = 0.125 * 0.75 = 0.09375)
    expect(ambienceGain.gain.value).toBeCloseTo(halfBase * 0.75, 6);

    // Redundant setAmbienceVolume(0.5) mid-duck MUST NOT cancel or disturb the active duck.
    const eventsBeforeRedundant = ambienceGain.gain.events.length;
    audio.setAmbienceVolume(0.5);
    expect(ambienceGain.gain.events).toHaveLength(eventsBeforeRedundant);
    expect(ambienceGain.gain.evaluateAt(6.25)).toBeCloseTo(halfBase * 0.5, 6);

    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(6.15)).toBeCloseTo(halfBase * 0.75, 6);
    expect(ambienceGain.gain.evaluateAt(6.35)).toBeCloseTo(halfBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(7.15)).toBeCloseTo(halfBase, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'cancels stale duck recovery knots and ramps cleanly to new base when setAmbienceVolume is called mid-duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const { ambienceGain } = mockCtx.getBusNodes();
      const origBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // Trigger boss-gong duck (2.0 -> 2.2 @ 0.125 -> 3.0 @ 0.25).
      expect(audio.playCue('boss-gong')).toBe(true);
      mockCtx.advanceTime(0.1); // t = 2.1, gain = 0.1875
      const midDuck = ambienceGain.gain.value;
      expect(midDuck).toBeCloseTo(origBase * 0.75, 6);

      // Lower ambienceVolume to 0.2 (nextBase = 0.05) mid-duck.
      const nextBase = origBase * 0.2; // 0.05
      audio.setAmbienceVolume(0.2);

      // Smooth anchored 15ms ramp from 0.1875 to 0.05; never jumps back to 0.25!
      expect(ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(midDuck, 6);
      expect(ambienceGain.gain.evaluateAt(2.1075)).toBeCloseTo((midDuck + nextBase) * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(2.115)).toBeCloseTo(nextBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(nextBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(nextBase, 6);
      expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(nextBase, 6);
      expect(ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(nextBase, 6);

      // Subsequent cue ducks cleanly around nextBase (0.05 -> 0.025 -> 0.05).
      mockCtx.advanceTime(0.05); // t = 2.15
      expect(audio.playCue('shield-break')).toBe(true);
      expect(ambienceGain.gain.evaluateAt(2.15)).toBeCloseTo(nextBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.35)).toBeCloseTo(nextBase * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(3.15)).toBeCloseTo(nextBase, 6);

      // Future delayed duck is also cancelled cleanly when setAmbienceVolume changes before it fires.
      mockCtx.advanceTime(2.0); // t = 4.15
      expect(audio.playCue('boss-gong', { delaySec: 0.3 })).toBe(true); // scheduled at 4.45..5.45
      audio.setAmbienceVolume(0.6); // nextBase = 0.15 over [4.15, 4.165]
      const thirdBase = origBase * 0.6;
      expect(ambienceGain.gain.evaluateAt(4.165)).toBeCloseTo(thirdBase, 6);
      expect(ambienceGain.gain.evaluateAt(4.65)).toBeCloseTo(thirdBase, 6);
      expect(ambienceGain.gain.evaluateAt(5.45)).toBeCloseTo(thirdBase, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'anchors continuously when a duck starts mid-way through a 15ms setAmbienceVolume ramp (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const { ambienceGain } = mockCtx.getBusNodes();
      const origBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const nextBase = origBase * 0.4; // 0.10

      // Start 15ms ramp 0.25 -> 0.10 over [2.000, 2.015].
      audio.setAmbienceVolume(0.4);
      mockCtx.advanceTime(0.005); // t = 2.005 -> gain is 0.20
      const expectedMid = origBase + (nextBase - origBase) * (0.005 / 0.015);
      expect(ambienceGain.gain.value).toBeCloseTo(expectedMid, 6);

      // Trigger boss-gong right in the middle of the volume ramp.
      expect(audio.playCue('boss-gong')).toBe(true);
      const expectedPreSplice = origBase + (nextBase - origBase) * ((0.005 - 1e-4) / 0.015);
      const expectedPostSplice = expectedMid + (nextBase * 0.5 - expectedMid) * (1e-4 / 0.2);
      expect(ambienceGain.gain.evaluateAt(2.005 - 1e-4)).toBeCloseTo(expectedPreSplice, 6);
      expect(ambienceGain.gain.evaluateAt(2.005 - 1e-6)).toBeCloseTo(expectedMid, 4);
      expect(ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(expectedMid, 6);
      expect(ambienceGain.gain.evaluateAt(2.005 + 1e-6)).toBeCloseTo(expectedMid, 4);
      expect(ambienceGain.gain.evaluateAt(2.005 + 1e-4)).toBeCloseTo(expectedPostSplice, 6);
      expect(ambienceGain.gain.evaluateAt(2.205)).toBeCloseTo(nextBase * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(3.005)).toBeCloseTo(nextBase, 6);

      // Also verify upward ramp (0 -> 1.0) interrupted mid-ramp by boss-gong + pre-scheduled future duck:
      // must remain continuous across the splice with zero upward snap to 0.25.
      mockCtx.advanceTime(2.0); // t = 4.005
      audio.setAmbienceVolume(0);
      mockCtx.advanceTime(0.02); // t = 4.025 (settled at 0)
      expect(ambienceGain.gain.value).toBe(0);

      audio.setAmbienceVolume(1.0); // 0 -> 0.25 over [4.025, 4.040]
      expect(audio.playCue('boss-gong', { delaySec: 0.4 })).toBe(true); // future duck at 4.425..5.425
      mockCtx.advanceTime(0.005); // t = 4.030 -> gain is 0.25 / 3 = 0.083333...
      const expectedUpMid = origBase * (0.005 / 0.015);
      expect(ambienceGain.gain.value).toBeCloseTo(expectedUpMid, 6);

      expect(audio.playCue('shield-break')).toBe(true);
      expect(ambienceGain.gain.evaluateAt(4.03 - 1e-6)).toBeCloseTo(expectedUpMid, 4);
      expect(ambienceGain.gain.evaluateAt(4.03)).toBeCloseTo(expectedUpMid, 6);
      expect(ambienceGain.gain.evaluateAt(4.03 + 1e-6)).toBeCloseTo(expectedUpMid, 4);
      // Holds active floor (0.083333 < 0.125), preserves future 4.425..5.425 duck tail, recovers to 0.25.
      expect(ambienceGain.gain.evaluateAt(4.23)).toBeCloseTo(expectedUpMid, 6);
      expect(ambienceGain.gain.evaluateAt(5.425)).toBeCloseTo(origBase, 6);

      audio.dispose();
    },
  );

  it('treats duckAmbience as a strict no-op when ambienceVolume is 0 and resumes normal ducking once raised', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      ambienceVolume: 0,
    });
    expect(audio.unlock()).toBe(true);

    const { ambienceGain } = mockCtx.getBusNodes();
    expect(ambienceGain.gain.value).toBe(0);
    expect(ambienceGain.gain.events).toHaveLength(0);

    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playCue('shield-break')).toBe(true);
    expect(audio.playLevelUpCue()).toBe(true);
    expect(
      audio.playElementalCombatSfx({
        element: 'fire',
        tier: 'ultimate',
        relation: 'advantage',
        isCrit: true,
      }),
    ).toBe(true);

    // Zero ducking automation scheduled and ambienceGain never lifts above 0.
    expect(ambienceGain.gain.events).toHaveLength(0);
    for (const t of [2.0, 2.1, 2.2, 2.6, 3.0, 4.0]) {
      expect(ambienceGain.gain.evaluateAt(t)).toBe(0);
    }

    // Raising ambienceVolume from 0 -> 0.5 restores smooth ducking around 0.125.
    mockCtx.advanceTime(0.5); // t = 2.5
    audio.setAmbienceVolume(0.5);
    mockCtx.advanceTime(0.05); // t = 2.55
    const halfBase = AUDIO_GAIN_DEFAULTS.ambience * 0.5;
    expect(ambienceGain.gain.value).toBeCloseTo(halfBase, 6);

    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.75)).toBeCloseTo(halfBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(3.55)).toBeCloseTo(halfBase, 6);

    // Lowering back to 0 mid-duck settles cleanly at 0 and suppresses further ducks.
    mockCtx.advanceTime(0.1); // t = 2.65
    audio.setAmbienceVolume(0);
    mockCtx.advanceTime(0.02); // t = 2.67
    expect(ambienceGain.gain.value).toBe(0);
    const eventsAtZero = ambienceGain.gain.events.length;
    expect(audio.playCue('shield-break')).toBe(true);
    expect(ambienceGain.gain.events).toHaveLength(eventsAtZero);
    expect(ambienceGain.gain.evaluateAt(2.87)).toBe(0);
    expect(ambienceGain.gain.evaluateAt(3.67)).toBe(0);

    audio.dispose();
  });

  it('recovers stopAllSfx() to scaled ambience base rather than hardcoded 0.25 and leaves non-duck volume ramps intact', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      ambienceVolume: 0.4,
    });
    expect(audio.unlock()).toBe(true);
    expect(audio.startAmbience('normal')).toBe(true);

    const { ambienceGain } = mockCtx.getBusNodes();
    const scaledBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

    expect(audio.playCue('boss-gong')).toBe(true);
    mockCtx.advanceTime(0.2); // t = 2.2 (peak duck = 0.05)
    expect(ambienceGain.gain.value).toBeCloseTo(scaledBase * 0.5, 6);

    audio.stopAllSfx();
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(scaledBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(2.2075)).toBeCloseTo(scaledBase * 0.75, 6);
    expect(ambienceGain.gain.evaluateAt(2.215)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(3.2)).toBeCloseTo(scaledBase, 6);

    // Calling stopAllSfx() without any active duck must NOT interrupt an in-flight setAmbienceVolume ramp.
    mockCtx.advanceTime(0.5); // t = 2.7
    audio.setAmbienceVolume(0.8); // 0.10 -> 0.20 over [2.7, 2.715]
    const eventsBeforeStop = ambienceGain.gain.events.length;
    mockCtx.advanceTime(0.005); // t = 2.705
    audio.stopAllSfx();
    expect(ambienceGain.gain.events).toHaveLength(eventsBeforeStop);
    expect(ambienceGain.gain.evaluateAt(2.715)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.8, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'recovers setReducedStimulus(true) future-duck pruning to scaled ambience base for both future-only and immediate+future ducks (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const scaledBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

      // 1. Future-only ducks cancelled on setReducedStimulus(true) stay at scaledBase (0.10, never 0.25).
      const ctx1 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio1 = new NightcodexAudio({
        createContext: () => ctx1.asAudioContext(),
        ambienceVolume: 0.4,
        reducedStimulus: false,
      });
      expect(audio1.unlock()).toBe(true);
      expect(audio1.startAmbience('normal')).toBe(true);
      const bus1 = ctx1.getBusNodes();

      expect(
        audio1.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.3,
        }),
      ).toBe(true);
      expect(audio1.playLevelUpCue(0.35)).toBe(true);
      expect(bus1.ambienceGain.gain.evaluateAt(2.55)).toBeLessThan(scaledBase * 0.7);

      audio1.setReducedStimulus(true);
      expect(bus1.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(scaledBase, 6);
      expect(bus1.ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(scaledBase, 6);
      expect(bus1.ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(scaledBase, 6);
      audio1.dispose();

      // 2. Active immediate duck (boss-gong @ 2.0) + cancelled future duck (level-up @ 2.35):
      // preserves immediate dip (0.05 @ 2.2) and recovers cleanly to scaledBase (0.10, never 0.25).
      const ctx2 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio2 = new NightcodexAudio({
        createContext: () => ctx2.asAudioContext(),
        ambienceVolume: 0.4,
        reducedStimulus: false,
      });
      expect(audio2.unlock()).toBe(true);
      expect(audio2.startAmbience('normal')).toBe(true);
      const bus2 = ctx2.getBusNodes();

      expect(audio2.playCue('boss-gong')).toBe(true);
      expect(audio2.playLevelUpCue(0.35)).toBe(true);
      audio2.setReducedStimulus(true);

      expect(bus2.ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(scaledBase * 0.5, 6);
      expect(bus2.ambienceGain.gain.evaluateAt(2.55)).toBeGreaterThan(scaledBase * 0.75);
      expect(bus2.ambienceGain.gain.evaluateAt(2.66)).toBeCloseTo(scaledBase, 6);
      expect(bus2.ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(scaledBase, 6);
      audio2.dispose();
    },
  );

  it('preserves duck trough detection and setReducedStimulus pruning even at tiny positive ambienceVolume', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      ambienceVolume: 0.0004, // base = 0.0001
      reducedStimulus: false,
    });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const tinyBase = AUDIO_GAIN_DEFAULTS.ambience * 0.0004;

    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playLevelUpCue(0.35)).toBe(true);
    audio.setReducedStimulus(true);

    // Immediate duck trough (0.00005) preserved despite base <= 1e-4, recovering cleanly to tinyBase.
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(tinyBase * 0.5, 8);
    expect(ambienceGain.gain.evaluateAt(2.66)).toBeCloseTo(tinyBase, 8);

    audio.dispose();
  });

  it('handles prewarmed suspended updates and setAmbienceVolume followed by setReducedStimulus(true) cleanly', () => {
    const mockCtx = new MockAudioContext({ initialState: 'suspended', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      reducedStimulus: false,
    });

    expect(audio.prewarm()).toBe(true);
    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
    audio.setSfxVolume(0.5);
    audio.setAmbienceVolume(0.6);
    expect(audio.unlock()).toBe(true);
    mockCtx.advanceTime(0.02); // t = 1.02
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.6, 6);

    // Schedule immediate + future ducks, change ambienceVolume mid-duck, then toggle reducedStimulus:
    // setReducedStimulus must not disturb the 15ms volume ramp or restore the old 0.15 base.
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playLevelUpCue(0.35)).toBe(true);
    mockCtx.advanceTime(0.05); // t = 1.07
    audio.setAmbienceVolume(0.2); // target = 0.05 over [1.07, 1.085]
    const eventsAfterVolChange = ambienceGain.gain.events.length;

    mockCtx.advanceTime(0.005); // t = 1.075 (mid-ramp)
    audio.setReducedStimulus(true);
    expect(ambienceGain.gain.events).toHaveLength(eventsAfterVolChange);
    expect(ambienceGain.gain.evaluateAt(1.085)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.2, 6);
    expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.2, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'preserves volume-ramp prefix continuity when a delayed duck inside the 15ms ramp is interrupted before its start by setAmbienceVolume, stopAllSfx, or a staggered duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const origBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const nextBase = origBase * 0.4; // 0.10

      // 1. Downward ramp 0.25 -> 0.10 over [2.0, 2.015], delayed boss-gong spliced at 2.010 (0.15),
      // then interrupted at t = 2.005 by setAmbienceVolume(0.2) (nextBase = 0.05):
      // must anchor at live prefix gain 0.20 (NOT snap to 0.10!).
      const ctxDown = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioDown = new NightcodexAudio({ createContext: () => ctxDown.asAudioContext() });
      expect(audioDown.unlock()).toBe(true);
      const busDown = ctxDown.getBusNodes();

      audioDown.setAmbienceVolume(0.4); // [2.0, 2.015]: 0.25 -> 0.10
      expect(audioDown.playCue('boss-gong', { delaySec: 0.01 })).toBe(true); // spliced at 2.010 (0.15)

      ctxDown.advanceTime(0.005); // t = 2.005 -> live gain is 0.20
      const expectedMidDown = origBase + (nextBase - origBase) * (0.005 / 0.015);
      expect(busDown.ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(expectedMidDown, 6);

      audioDown.setAmbienceVolume(0.2); // target 0.05 over [2.005, 2.020]
      expect(busDown.ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(expectedMidDown, 6);
      expect(busDown.ambienceGain.gain.evaluateAt(2.0125)).toBeCloseTo(
        (expectedMidDown + origBase * 0.2) * 0.5,
        6,
      );
      expect(busDown.ambienceGain.gain.evaluateAt(2.02)).toBeCloseTo(origBase * 0.2, 6);
      expect(busDown.ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(origBase * 0.2, 6);
      audioDown.dispose();

      // 2. Upward ramp 0.0 -> 0.25 over [2.0, 2.015], delayed boss-gong spliced at 2.010 (0.16667),
      // then interrupted at t = 2.002 by stopAllSfx(): must anchor at 0.033333 (NOT snap up to 0.25!).
      const ctxUp = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioUp = new NightcodexAudio({
        createContext: () => ctxUp.asAudioContext(),
        ambienceVolume: 0,
      });
      expect(audioUp.unlock()).toBe(true);
      const busUp = ctxUp.getBusNodes();

      audioUp.setAmbienceVolume(1.0); // [2.0, 2.015]: 0.0 -> 0.25
      expect(audioUp.playCue('boss-gong', { delaySec: 0.01 })).toBe(true); // spliced at 2.010

      ctxUp.advanceTime(0.002); // t = 2.002 -> live gain is 0.25 * (2 / 15) = 0.033333...
      const expectedMidUp = origBase * (0.002 / 0.015);
      expect(busUp.ambienceGain.gain.evaluateAt(2.002)).toBeCloseTo(expectedMidUp, 6);

      audioUp.stopAllSfx(); // recovers smoothly from 0.033333 -> 0.25 over [2.002, 2.017]
      expect(busUp.ambienceGain.gain.evaluateAt(2.002)).toBeCloseTo(expectedMidUp, 6);
      expect(busUp.ambienceGain.gain.evaluateAt(2.0095)).toBeCloseTo(
        (expectedMidUp + origBase) * 0.5,
        6,
      );
      expect(busUp.ambienceGain.gain.evaluateAt(2.017)).toBeCloseTo(origBase, 6);
      expect(busUp.ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(origBase, 6);
      audioUp.dispose();

      // 3. Delayed crit duck inside [2.0, 2.015] followed by staggered boss-gong stays continuous across all splices.
      const ctxStagger = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioStagger = new NightcodexAudio({
        createContext: () => ctxStagger.asAudioContext(),
      });
      expect(audioStagger.unlock()).toBe(true);
      const busStagger = ctxStagger.getBusNodes();

      audioStagger.setAmbienceVolume(0.4); // [2.0, 2.015]: 0.25 -> 0.10
      expect(
        audioStagger.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.01,
        }),
      ).toBe(true); // spliced at 2.010 (0.15) -> 0.072 at 2.210
      ctxStagger.advanceTime(0.005); // t = 2.005
      expect(audioStagger.playCue('boss-gong')).toBe(true); // micro-staggers 2x22ms to 2.049 (clear of 20ms collision with 2.010)
      for (const s of [2.01, 2.049]) {
        const left = busStagger.ambienceGain.gain.evaluateAt(s - 1e-5);
        const mid = busStagger.ambienceGain.gain.evaluateAt(s);
        const right = busStagger.ambienceGain.gain.evaluateAt(s + 1e-5);
        expect(Math.abs(mid - left)).toBeLessThan(2e-4);
        expect(Math.abs(right - mid)).toBeLessThan(2e-4);
      }
      expect(busStagger.ambienceGain.gain.evaluateAt(2.249)).toBeCloseTo(nextBase * 0.5, 6);
      expect(busStagger.ambienceGain.gain.evaluateAt(3.049)).toBeCloseTo(nextBase, 6);
      audioStagger.dispose();
    },
  );

  it('invalidates stale ambienceVolumeRamp on AudioContext clock regression after setAmbienceVolume or stopAllSfx', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const scaledBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

    // Change ambienceVolume at t = 5.0 without any prior duck (lastDuckCtxSec is still 0).
    audio.setAmbienceVolume(0.4); // ramp [5.0, 5.015]: 0.25 -> 0.10

    // Simulate AudioContext clock regression to t = 2.0 before firing a duck.
    mockCtx.currentTime = 2.0;
    expect(audio.playCue('boss-gong')).toBe(true);

    // Must NOT jump back to old pre-change 0.25; must duck cleanly from 0.10 -> 0.05 -> 0.10.
    expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(scaledBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(scaledBase, 6);

    // Also test clock regression immediately after stopAllSfx() recovery ramp at t = 8.0.
    mockCtx.currentTime = 8.0;
    expect(audio.playCue('shield-break')).toBe(true);
    mockCtx.advanceTime(0.2); // t = 8.2 (gain = 0.05)
    audio.stopAllSfx(); // schedules recovery ramp [8.2, 8.215]: 0.05 -> 0.10

    mockCtx.currentTime = 4.0;
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(4.0)).toBeCloseTo(scaledBase, 6);
    expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(scaledBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(5.0)).toBeCloseTo(scaledBase, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'leaves an in-flight setAmbienceVolume ramp intact when setReducedStimulus(true) or stopAllSfx() cancels future-only ducks (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const fullBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. setReducedStimulus(true) cancels future duck at 2.35 while volume ramp [2.0, 2.015] is in flight.
      const ctx1 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio1 = new NightcodexAudio({
        createContext: () => ctx1.asAudioContext(),
        ambienceVolume: 0,
        reducedStimulus: false,
      });
      expect(audio1.unlock()).toBe(true);
      const bus1 = ctx1.getBusNodes();

      audio1.setAmbienceVolume(1.0); // [2.0, 2.015]: 0.0 -> 0.25
      expect(audio1.playLevelUpCue(0.35)).toBe(true); // future duck at 2.35..3.35
      ctx1.advanceTime(0.005); // t = 2.005 -> gain is 0.083333...
      const expectedAtMid = fullBase * (0.005 / 0.015);

      audio1.setReducedStimulus(true);
      expect(bus1.ambienceGain.gain.evaluateAt(2.005 - 1e-6)).toBeCloseTo(expectedAtMid, 4);
      expect(bus1.ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(expectedAtMid, 6);
      expect(bus1.ambienceGain.gain.evaluateAt(2.005 + 1e-6)).toBeCloseTo(expectedAtMid, 4);
      expect(bus1.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(fullBase, 6);
      expect(bus1.ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(fullBase, 6);
      audio1.dispose();

      // 2. stopAllSfx() cancels future duck at 2.35 while volume ramp [2.0, 2.015] is in flight.
      const ctx2 = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio2 = new NightcodexAudio({
        createContext: () => ctx2.asAudioContext(),
        ambienceVolume: 0,
      });
      expect(audio2.unlock()).toBe(true);
      const bus2 = ctx2.getBusNodes();

      audio2.setAmbienceVolume(1.0); // [2.0, 2.015]: 0.0 -> 0.25
      expect(audio2.playLevelUpCue(0.35)).toBe(true); // future duck at 2.35..3.35
      ctx2.advanceTime(0.005); // t = 2.005

      audio2.stopAllSfx();
      expect(bus2.ambienceGain.gain.evaluateAt(2.005 - 1e-6)).toBeCloseTo(expectedAtMid, 4);
      expect(bus2.ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(expectedAtMid, 6);
      expect(bus2.ambienceGain.gain.evaluateAt(2.005 + 1e-6)).toBeCloseTo(expectedAtMid, 4);
      expect(bus2.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(fullBase, 6);
      expect(bus2.ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(fullBase, 6);
      audio2.dispose();
    },
  );

  it('anchors analytically when AudioParam.value lags or returns NaN mid-ramp/mid-duck, handles same-timestamp toggles, and isolates AudioParam faults in volume setters', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
    const origBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

    // 1. Mid-ramp setAmbienceVolume & setSfxVolume with NaN param.value use exact analytical mid-ramp fallback, NOT prevBase (0).
    audio.setAmbienceVolume(0.0); // [2.0, 2.015]: 0.25 -> 0.0
    audio.setSfxVolume(0.0); // [2.0, 2.015]: 0.7 -> 0.0
    mockCtx.advanceTime(0.0075); // t = 2.0075 -> analytical gains = 0.125 and 0.35
    ambienceGain.gain.valueReadOverride = () => Number.NaN;
    sfxGain.gain.valueReadOverride = () => Number.NaN;
    audio.setAmbienceVolume(0.8); // [2.0075, 2.0225]: 0.125 -> 0.20
    audio.setSfxVolume(0.8); // [2.0075, 2.0225]: 0.35 -> 0.56
    ambienceGain.gain.valueReadOverride = null;
    sfxGain.gain.valueReadOverride = null;

    expect(ambienceGain.gain.evaluateAt(2.0075)).toBeCloseTo(origBase * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(2.0225)).toBeCloseTo(origBase * 0.8, 6);
    expect(sfxGain.gain.evaluateAt(2.0075)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
    expect(sfxGain.gain.evaluateAt(2.0225)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.8, 6);

    // 2. Lagging/stale param.value mid-duck (stuck at 0.25 while duck is at 0.10): must anchor at analytical 0.10!
    mockCtx.advanceTime(0.1); // t = 2.1075 (settled at 0.20)
    expect(audio.playCue('boss-gong')).toBe(true); // 0.20 -> 0.10 at 2.3075 -> 0.20 at 3.1075
    mockCtx.advanceTime(0.2); // t = 2.3075 (at trough 0.10)
    ambienceGain.gain.valueReadOverride = () => origBase; // simulate stale/stubbed AudioParam stuck at 0.25
    audio.setAmbienceVolume(0.2); // nextBase = 0.05 over [2.3075, 2.3225]
    ambienceGain.gain.valueReadOverride = null;

    expect(ambienceGain.gain.evaluateAt(2.3075)).toBeCloseTo(origBase * 0.8 * 0.5, 6); // 0.10, NOT stale 0.25
    expect(ambienceGain.gain.evaluateAt(2.3225)).toBeCloseTo(origBase * 0.2, 6);

    // 3. Same-timestamp rapid toggle sequence: setAmbienceVolume(0.6) -> setAmbienceVolume(0.8) -> boss-gong at identical t.
    // Anchors at settled 0.05 (NOT intermediate 0.15!), holds deeper 0.05 floor during boss-gong attack, then recovers to 0.20.
    mockCtx.advanceTime(0.1); // t = 2.4075 (settled at 0.05)
    ambienceGain.gain.valueReadOverride = () => Number.NaN;
    audio.setAmbienceVolume(0.6); // 0.05 -> 0.15
    audio.setAmbienceVolume(0.8); // 0.05 -> 0.20 (same timestamp!)
    ambienceGain.gain.valueReadOverride = null;
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(2.4075)).toBeCloseTo(origBase * 0.2, 6);
    expect(ambienceGain.gain.evaluateAt(2.6075)).toBeCloseTo(origBase * 0.2, 6);
    expect(ambienceGain.gain.evaluateAt(3.4075)).toBeCloseTo(origBase * 0.8, 6);

    // 4. Fault-injected AudioParam methods throwing synchronously must NOT throw out of setSfxVolume / setAmbienceVolume.
    mockCtx.advanceTime(2.0); // t = 4.4075
    const origSfxCancel = sfxGain.gain.cancelAndHoldAtTime;
    const origAmbCancel = ambienceGain.gain.cancelAndHoldAtTime;
    sfxGain.gain.cancelAndHoldAtTime = () => {
      throw new Error('Injected sfxGain param fault');
    };
    ambienceGain.gain.cancelAndHoldAtTime = () => {
      throw new Error('Injected ambienceGain param fault');
    };

    expect(() => audio.setSfxVolume(0.35)).not.toThrow();
    expect(() => audio.setAmbienceVolume(0.45)).not.toThrow();
    expect(audio.getSfxVolume()).toBe(0.35);
    expect(audio.getAmbienceVolume()).toBe(0.45);

    sfxGain.gain.cancelAndHoldAtTime = origSfxCancel;
    ambienceGain.gain.cancelAndHoldAtTime = origAmbCancel;

    audio.setSfxVolume(0.5);
    audio.setAmbienceVolume(0.5);
    mockCtx.advanceTime(0.02);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.5, 6);

    audio.dispose();
  });

  it('tracks volume ramps and preserves multi-duck recovery tails cleanly at ultra-tiny positive ambienceVolume (1e-6)', () => {
    const tinyVol = 1e-6;
    const tinyBase = AUDIO_GAIN_DEFAULTS.ambience * tinyVol; // 2.5e-7

    // 1. Mid-ramp duck continuity from 0 -> tinyVol (delta = 2.5e-7 < 1e-6!).
    const ctx1 = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio1 = new NightcodexAudio({
      createContext: () => ctx1.asAudioContext(),
      ambienceVolume: 0,
    });
    expect(audio1.unlock()).toBe(true);
    const bus1 = ctx1.getBusNodes();

    audio1.setAmbienceVolume(tinyVol); // [2.0, 2.015]: 0 -> 2.5e-7
    ctx1.advanceTime(0.005); // t = 2.005 -> gain is tinyBase / 3
    expect(audio1.playCue('boss-gong')).toBe(true);
    expect(bus1.ambienceGain.gain.evaluateAt(2.005)).toBeCloseTo(tinyBase / 3, 12);
    expect(bus1.ambienceGain.gain.evaluateAt(3.005)).toBeCloseTo(tinyBase, 12);
    audio1.dispose();

    // 2. Overlapping future duck recovery tail preservation at tinyVol (must not truncate recovery at 2.6!).
    const ctx2 = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio2 = new NightcodexAudio({
      createContext: () => ctx2.asAudioContext(),
      ambienceVolume: tinyVol,
    });
    expect(audio2.unlock()).toBe(true);
    const bus2 = ctx2.getBusNodes();

    expect(audio2.playCue('boss-gong')).toBe(true); // 2.0..3.0
    expect(audio2.playLevelUpCue(0.4)).toBe(true); // 2.4..3.4
    ctx2.advanceTime(0.05); // t = 2.05
    expect(audio2.playCue('shield-break')).toBe(true); // earlier overlapping duck at 2.05; must preserve tail to 3.4!

    expect(bus2.ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(tinyBase * 0.5, 12);
    expect(bus2.ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(tinyBase * 0.75, 12);
    expect(bus2.ambienceGain.gain.evaluateAt(3.4)).toBeCloseTo(tinyBase, 12);
    audio2.dispose();
  });

  it.each([false, true])(
    'anchors setSfxVolume analytically under lagging/stale finite AudioParam.value mid-ramp and same-timestamp toggles (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = mockCtx.getBusNodes();
      const fullSfx = AUDIO_GAIN_DEFAULTS.sfx; // 0.7

      // 1. Mid-ramp interruption at t = 2.0075 (true gain = 0.35) while browser AudioParam.value lags 5ms at 0.583333.
      audio.setSfxVolume(0.0); // [2.0, 2.015]: 0.7 -> 0.0
      mockCtx.advanceTime(0.0075); // t = 2.0075
      sfxGain.gain.valueReadOverride = () => fullSfx * (1 - 0.0025 / 0.015); // 5ms lag = 0.583333
      audio.setSfxVolume(0.8); // target = 0.56 over [2.0075, 2.0225]
      sfxGain.gain.valueReadOverride = null;

      expect(sfxGain.gain.evaluateAt(2.0075)).toBeCloseTo(fullSfx * 0.5, 6);
      expect(sfxGain.gain.evaluateAt(2.015)).toBeCloseTo((fullSfx * 0.5 + fullSfx * 0.8) * 0.5, 6);
      expect(sfxGain.gain.evaluateAt(2.0225)).toBeCloseTo(fullSfx * 0.8, 6);

      // 2. Same-timestamp rapid toggle with stale param.value stuck at old 0.7 -> must anchor at settled 0.56.
      mockCtx.advanceTime(0.1); // t = 2.1075 (settled at 0.56)
      sfxGain.gain.valueReadOverride = () => fullSfx;
      audio.setSfxVolume(0.2);
      audio.setSfxVolume(0.4);
      sfxGain.gain.valueReadOverride = null;

      expect(sfxGain.gain.evaluateAt(2.1075)).toBeCloseTo(fullSfx * 0.8, 6);
      expect(sfxGain.gain.evaluateAt(2.1225)).toBeCloseTo(fullSfx * 0.4, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'anchors setAmbienceVolume analytically under lagging finite AudioParam.value after ramp prune and stopAllSfx (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const origBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const settledBase = origBase * 0.4; // 0.10

      // Ramp 0.25 -> 0.10 over [2.000, 2.015], then at 2.016 prune ramp via delayed cue + stopAllSfx.
      audio.setAmbienceVolume(0.4);
      mockCtx.advanceTime(0.016); // t = 2.016 (1ms post-ramp, true gain = 0.10)
      expect(audio.playCue('boss-gong', { delaySec: 0.2 })).toBe(true);
      audio.stopAllSfx();

      // Simulate 5ms render-quantum lag on AudioParam.value (still reads 0.14 instead of 0.10).
      ambienceGain.gain.valueReadOverride = () => 0.14;
      audio.setAmbienceVolume(0.0); // must ramp smoothly 0.10 -> 0.0 over [2.016, 2.031] with zero upward step click!
      ambienceGain.gain.valueReadOverride = null;

      expect(ambienceGain.gain.evaluateAt(2.016)).toBeCloseTo(settledBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.0235)).toBeCloseTo(settledBase * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(2.031)).toBeCloseTo(0, 6);

      audio.dispose();
    },
  );

  it('never throws from stopAllSfx, setSfxVolume, or setAmbienceVolume if ctx.currentTime getter throws, and still clears transient queues', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();

    expect(audio.playCue('boss-gong')).toBe(true);

    let throwClock = true;
    let timeBacking = 2.1;
    Object.defineProperty(mockCtx, 'currentTime', {
      configurable: true,
      get() {
        if (throwClock) {
          throw new Error('Injected AudioContext.currentTime getter fault');
        }
        return timeBacking;
      },
      set(v: number) {
        timeBacking = v;
      },
    });

    expect(() => audio.stopAllSfx()).not.toThrow();
    expect(() => audio.setSfxVolume(0.35)).not.toThrow();
    expect(() => audio.setAmbienceVolume(0.45)).not.toThrow();
    expect(audio.getSfxVolume()).toBe(0.35);
    expect(audio.getAmbienceVolume()).toBe(0.45);

    // Restore clock and confirm transient queues (throttle + ducking) were cleared by stopAllSfx(),
    // AND immediate duckAmbience recovery anchors at live param.value (0.1875) with zero step click!
    throwClock = false;
    timeBacking = 2.1;
    expect(audio.playCue('boss-gong')).toBe(true); // would be throttled if lastCueTime was not cleared!
    expect(ambienceGain.gain.evaluateAt(2.1 - 1e-6)).toBeCloseTo(0.1875, 4);
    expect(ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(0.1875, 6);
    expect(ambienceGain.gain.evaluateAt(2.3)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.45 * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(3.1)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.45, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'recovers continuously from AudioParam/clock faults across sfxGain, future duckAmbience, and pruneFutureScheduledStateAfter (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      // 1. sfxGainDesynced recovery -> live param.value resync -> restored analytical anchoring under lag.
      const ctxSfx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioSfx = new NightcodexAudio({ createContext: () => ctxSfx.asAudioContext() });
      expect(audioSfx.unlock()).toBe(true);
      const busSfx = ctxSfx.getBusNodes();
      const fullSfx = AUDIO_GAIN_DEFAULTS.sfx; // 0.7

      const origSetValue = busSfx.sfxGain.gain.setValueAtTime.bind(busSfx.sfxGain.gain);
      busSfx.sfxGain.gain.setValueAtTime = () => {
        throw new Error('Injected sfx fault');
      };
      audioSfx.setSfxVolume(0.2); // fails to schedule; live sfxGain stays at 0.7; sfxGainDesynced = true
      busSfx.sfxGain.gain.setValueAtTime = origSetValue;

      // Next call must read live 0.7 (not stale analytical 0.14!), ramp 0.7 -> 0.35, and clear sfxGainDesynced.
      audioSfx.setSfxVolume(0.5);
      expect(busSfx.sfxGain.gain.evaluateAt(2.0)).toBeCloseTo(fullSfx, 6);
      expect(busSfx.sfxGain.gain.evaluateAt(2.0075)).toBeCloseTo((fullSfx + fullSfx * 0.5) * 0.5, 6);

      // Now mid-ramp at 2.0075 (true = 0.525) with lagging param.value = 0.7, analytical anchoring is restored!
      ctxSfx.advanceTime(0.0075);
      busSfx.sfxGain.gain.valueReadOverride = () => fullSfx;
      audioSfx.setSfxVolume(0.0);
      busSfx.sfxGain.gain.valueReadOverride = null;
      expect(busSfx.sfxGain.gain.evaluateAt(2.0075)).toBeCloseTo(fullSfx * 0.75, 6);
      expect(busSfx.sfxGain.gain.evaluateAt(2.0225)).toBeCloseTo(0, 6);
      audioSfx.dispose();

      // 2. ambienceGainDesynced -> future duckAmbience resyncs smoothly from ctxNow using live param.value.
      const ctxFut = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioFut = new NightcodexAudio({ createContext: () => ctxFut.asAudioContext() });
      expect(audioFut.unlock()).toBe(true);
      const busFut = ctxFut.getBusNodes();

      expect(audioFut.playCue('boss-gong')).toBe(true); // [2.0, 2.2]: 0.25 -> 0.125
      ctxFut.advanceTime(0.1); // t = 2.1, live gain = 0.1875

      const origAmbSet = busFut.ambienceGain.gain.setValueAtTime.bind(busFut.ambienceGain.gain);
      busFut.ambienceGain.gain.setValueAtTime = () => {
        throw new Error('Injected amb fault');
      };
      audioFut.setAmbienceVolume(0.4); // target base = 0.10, fails to schedule -> ambienceGainDesynced = true
      busFut.ambienceGain.gain.setValueAtTime = origAmbSet;
      const liveAfterFault = busFut.ambienceGain.gain.value; // 0.1875 (Chrome) or 0.25 (Safari after cancelScheduledValues)

      // Delayed duck at +0.3s (2.4): must smoothly ramp liveAfterFault -> 0.10 over [2.1, 2.115],
      // stay continuous across 2.1 and 2.4, then duck 0.10 -> 0.05 -> 0.10 and clear ambienceGainDesynced!
      expect(audioFut.playCue('boss-gong', { delaySec: 0.3 })).toBe(true);
      expect(busFut.ambienceGain.gain.evaluateAt(2.1 - 1e-6)).toBeCloseTo(liveAfterFault, 4);
      expect(busFut.ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(liveAfterFault, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(2.115)).toBeCloseTo(0.1, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(2.4)).toBeCloseTo(0.1, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(0.05, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(3.4)).toBeCloseTo(0.1, 6);
      audioFut.dispose();

      // 3. pruneFutureScheduledStateAfter (hasActiveImmediateDuck + ambienceGainDesynced) MUST run full
      //    live-gain resync from nowCtx, preserve surviving immediate duck knots, recover cleanly to base,
      //    and clear ambienceGainDesynced = false.
      const ctxPrune = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioPrune = new NightcodexAudio({
        createContext: () => ctxPrune.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioPrune.unlock()).toBe(true);
      const busPrune = ctxPrune.getBusNodes();

      expect(audioPrune.playCue('boss-gong')).toBe(true); // immediate at 2.0..3.0
      expect(audioPrune.playLevelUpCue(0.35)).toBe(true); // future at 2.35..3.35
      // Inject fault on a second future duck (outside recent deep-duck dedupe window) so ambienceGainDesynced
      // becomes true while immediate duck knots remain intact.
      let duckFaultHit = false;
      const origPruneLin = busPrune.ambienceGain.gain.linearRampToValueAtTime.bind(
        busPrune.ambienceGain.gain,
      );
      busPrune.ambienceGain.gain.linearRampToValueAtTime = () => {
        duckFaultHit = true;
        throw new Error('Injected duck fault');
      };
      audioPrune.playCue('shield-break', { delaySec: 0.65 }); // caught internally, sets ambienceGainDesynced = true
      busPrune.ambienceGain.gain.linearRampToValueAtTime = origPruneLin;
      expect(duckFaultHit).toBe(true);

      // Simulate hardware value drifting/holding at 0.22 when pruning future duck at 2.35:
      // setReducedStimulus(true) must anchor from live 0.22 at 2.05, preserve surviving knot 2.2 @ 0.125,
      // strip the pruned future duck at 2.35..3.35, recover cleanly to 0.25 at 2.65, and clear ambienceGainDesynced.
      ctxPrune.advanceTime(0.05); // t = 2.05
      busPrune.ambienceGain.gain.valueReadOverride = () => 0.22;
      audioPrune.setReducedStimulus(true);
      busPrune.ambienceGain.gain.valueReadOverride = null;

      expect(busPrune.ambienceGain.gain.evaluateAt(2.05)).toBeCloseTo(0.22, 6);
      expect(busPrune.ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(0.125, 6);
      expect(busPrune.ambienceGain.gain.evaluateAt(2.65)).toBeCloseTo(0.25, 6);

      // Verify ambienceGainDesynced was cleared: mid-ramp [2.05 @ 0.22 -> 2.2 @ 0.125] at t = 2.125
      // (true analytical gain = 0.1725), a subsequent setAmbienceVolume(0.2) under lagging param.value = 0.24
      // must anchor analytically at 0.1725 instead of snapping to lagging 0.24.
      ctxPrune.advanceTime(0.075); // t = 2.125
      busPrune.ambienceGain.gain.valueReadOverride = () => 0.24;
      audioPrune.setAmbienceVolume(0.2);
      busPrune.ambienceGain.gain.valueReadOverride = null;
      expect(busPrune.ambienceGain.gain.evaluateAt(2.125)).toBeCloseTo(0.1725, 6);
      expect(busPrune.ambienceGain.gain.evaluateAt(2.14)).toBeCloseTo(0.05, 6);
      audioPrune.dispose();
    },
  );

  it.each([false, true])(
    'preserves an active immediate duck during a downward setAmbienceVolume ramp when setReducedStimulus(true) prunes a future duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const nextBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

      audio.setAmbienceVolume(0.4); // [2.000, 2.015]: 0.25 -> 0.10
      mockCtx.advanceTime(0.005); // t = 2.005 (live gain = 0.20)

      // Immediate boss-gong (ramps 0.20 -> 0.05 over [2.005, 2.205]) + future crit at +50ms (2.055).
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'heavy',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.05,
        }),
      ).toBe(true);

      // At t = 2.005, gain(2.005)=0.20 > 0.10 and gain(2.055)=0.1625 > 0.10; setReducedStimulus(true)
      // MUST still classify the immediate boss-gong duck as active and preserve [2.005, 2.055]
      // instead of snapping down to 0.10 over 15ms!
      audio.setReducedStimulus(true);

      const expectedAt2020 = 0.2 + (0.05 - 0.2) * (0.015 / 0.2); // 0.18875
      expect(ambienceGain.gain.evaluateAt(2.02)).toBeCloseTo(expectedAt2020, 4);
      expect(ambienceGain.gain.evaluateAt(2.055)).toBeCloseTo(0.1625, 4);
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(nextBase, 6);

      audio.dispose();
    },
  );

  it('resyncs setSfxVolume and setAmbienceVolume when retrying the exact same volume after a transient fault (P1-3)', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();

    // 1. sfxGain transient fault on setSfxVolume(0.2) -> retry same 0.2 MUST resync from live 0.7 to 0.14.
    const origSfxSet = sfxGain.gain.setValueAtTime.bind(sfxGain.gain);
    sfxGain.gain.setValueAtTime = () => {
      throw new Error('Injected sfx fault');
    };
    audio.setSfxVolume(0.2);
    sfxGain.gain.setValueAtTime = origSfxSet;
    expect(audio.getSfxVolume()).toBe(0.2);
    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx, 6);

    audio.setSfxVolume(0.2);
    expect(sfxGain.gain.evaluateAt(2.0)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx, 6);
    expect(sfxGain.gain.evaluateAt(2.015)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.2, 6);

    // 2. ambienceGain transient fault on setAmbienceVolume(0.4) -> retry same 0.4 MUST resync from live 0.25 to 0.10.
    const origAmbSet = ambienceGain.gain.setValueAtTime.bind(ambienceGain.gain);
    ambienceGain.gain.setValueAtTime = () => {
      throw new Error('Injected ambience fault');
    };
    audio.setAmbienceVolume(0.4);
    ambienceGain.gain.setValueAtTime = origAmbSet;
    expect(audio.getAmbienceVolume()).toBe(0.4);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);

    audio.setAmbienceVolume(0.4);
    expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);
    expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.4, 6);

    audio.dispose();
  });

  it('forces full resync on stopAllSfx and setReducedStimulus(true) when ambienceGainDesynced during an active volume ramp (P1-4)', () => {
    for (const mode of ['stopAllSfx', 'prune'] as const) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const targetBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

      // Start ramp [2.0, 2.015], schedule valid future duck at 2.5.
      audio.setAmbienceVolume(0.4);
      mockCtx.advanceTime(0.004); // t = 2.004
      expect(audio.playCue('boss-gong', { delaySec: 0.496 })).toBe(true); // future duck at 2.5

      // Inject fault on an earlier future duck at 2.2 that writes an orphan event then throws.
      mockCtx.advanceTime(0.001); // t = 2.005
      const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      let callCount = 0;
      ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
        callCount += 1;
        origLin(val, t);
        if (callCount === 1) {
          throw new Error('Injected mid-duck fault');
        }
        return ambienceGain.gain;
      };
      audio.playCue('shield-break', { delaySec: 0.195 }); // mutates at 2.2..2.4 then throws -> ambienceGainDesynced = true
      ambienceGain.gain.linearRampToValueAtTime = origLin;

      mockCtx.advanceTime(0.001); // t = 2.006 (still inside [2.0, 2.015])
      if (mode === 'stopAllSfx') {
        audio.stopAllSfx();
      } else {
        audio.setReducedStimulus(true);
      }

      // Full resync must cancel the dirty orphan automation at 2.2..2.4 and settle cleanly at targetBase (0.10).
      expect(ambienceGain.gain.evaluateAt(2.021)).toBeCloseTo(targetBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.25)).toBeCloseTo(targetBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.4)).toBeCloseTo(targetBase, 6);
      expect(ambienceGain.gain.evaluateAt(2.7)).toBeCloseTo(targetBase, 6);

      audio.dispose();
    }
  });

  it('keeps duckAmbience desync prefix knots strictly monotonic near ctxNow + 0.015 (P2-1)', () => {
    for (const delaySec of [0.0149995, 0.015, 0.0150005, 0.01501]) {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();

      const origSet = ambienceGain.gain.setValueAtTime.bind(ambienceGain.gain);
      ambienceGain.gain.setValueAtTime = () => {
        throw new Error('Injected fault');
      };
      audio.setAmbienceVolume(0.4); // target base = 0.10, desynced while live = 0.25
      ambienceGain.gain.setValueAtTime = origSet;

      expect(audio.playCue('boss-gong', { delaySec })).toBe(true);
      // Events scheduled after cancel must have non-decreasing timestamps and valid final duck curve.
      const scheduled = ambienceGain.gain.events.filter(
        (e) => e.kind === 'setValueAtTime' || e.kind === 'linearRampToValueAtTime',
      );
      for (let i = 1; i < scheduled.length; i += 1) {
        expect(scheduled[i]!.time).toBeGreaterThanOrEqual(scheduled[i - 1]!.time - 1e-12);
      }
      expect(ambienceGain.gain.evaluateAt(2.0 + delaySec + 0.2)).toBeCloseTo(0.05, 5);
      expect(ambienceGain.gain.evaluateAt(2.0 + delaySec + 1.0)).toBeCloseTo(0.1, 5);

      audio.dispose();
    }
  });

  it.each([false, true])(
    'resyncs ambienceGain on stopAllSfx when ambienceGainDesynced is true with empty ambienceDuckKnots (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      // 1. First future duck writes an orphan dip then throws -> ambienceGainDesynced = true, ambienceDuckKnots = [].
      const ctxOrphan = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioOrphan = new NightcodexAudio({ createContext: () => ctxOrphan.asAudioContext() });
      expect(audioOrphan.unlock()).toBe(true);
      const busOrphan = ctxOrphan.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      const origLin = busOrphan.ambienceGain.gain.linearRampToValueAtTime.bind(
        busOrphan.ambienceGain.gain,
      );
      let rampCalls = 0;
      busOrphan.ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
        rampCalls += 1;
        origLin(val, t);
        if (rampCalls === 1) {
          throw new Error('Injected orphan future duck fault');
        }
        return busOrphan.ambienceGain.gain;
      };
      expect(audioOrphan.playCue('boss-gong', { delaySec: 0.3 })).toBe(true);
      busOrphan.ambienceGain.gain.linearRampToValueAtTime = origLin;

      // Confirm orphan ramp to 0.125 at t = 2.5 is present before stopAllSfx().
      expect(busOrphan.ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base * 0.5, 6);

      // stopAllSfx() must cancel the orphan automation and settle cleanly at base (0.25).
      audioOrphan.stopAllSfx();
      expect(busOrphan.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base, 6);
      expect(busOrphan.ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 6);
      expect(busOrphan.ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(base, 6);

      // Once resynced (no active duck, not desynced), a subsequent stopAllSfx() must NOT touch an in-flight volume ramp.
      ctxOrphan.advanceTime(0.1); // t = 2.1
      audioOrphan.setAmbienceVolume(0.4); // [2.1, 2.115]: 0.25 -> 0.10
      const eventsBeforeCleanStop = busOrphan.ambienceGain.gain.events.length;
      ctxOrphan.advanceTime(0.005); // t = 2.105
      audioOrphan.stopAllSfx();
      expect(busOrphan.ambienceGain.gain.events).toHaveLength(eventsBeforeCleanStop);
      expect(busOrphan.ambienceGain.gain.evaluateAt(2.115)).toBeCloseTo(base * 0.4, 6);
      audioOrphan.dispose();

      // 2. Desynced setAmbienceVolume(0.4) with empty ambienceDuckKnots -> stopAllSfx() resyncs live 0.25 -> 0.10 cleanly.
      const ctxVol = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioVol = new NightcodexAudio({ createContext: () => ctxVol.asAudioContext() });
      expect(audioVol.unlock()).toBe(true);
      const busVol = ctxVol.getBusNodes();

      const origSet = busVol.ambienceGain.gain.setValueAtTime.bind(busVol.ambienceGain.gain);
      busVol.ambienceGain.gain.setValueAtTime = () => {
        throw new Error('Injected setAmbienceVolume fault');
      };
      audioVol.setAmbienceVolume(0.4); // target = 0.10, live stays 0.25, ambienceGainDesynced = true
      busVol.ambienceGain.gain.setValueAtTime = origSet;
      expect(busVol.ambienceGain.gain.value).toBeCloseTo(base, 6);

      audioVol.stopAllSfx();
      expect(busVol.ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(base, 6);
      expect(busVol.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base * 0.4, 6);
      audioVol.dispose();
    },
  );

  it('reads ctx.currentTime once per getSafeCurrentTime call and isolates applyMasterGain faults', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const { masterGain } = mockCtx.getBusNodes();

    // Verify getSafeCurrentTime caches ctx.currentTime (single read prevents torn value across finite/non-negative checks).
    let reads = 0;
    let timeBacking = 2.0;
    Object.defineProperty(mockCtx, 'currentTime', {
      configurable: true,
      get() {
        reads += 1;
        if (reads === 2) {
          throw new Error('Unexpected second currentTime read inside single getSafeCurrentTime');
        }
        return timeBacking;
      },
      set(v: number) {
        timeBacking = v;
      },
    });
    // Use omit-read path via valueReadOverride so MockAudioParam.value doesn't invoke ctx.currentTime.
    masterGain.gain.valueReadOverride = () => AUDIO_GAIN_DEFAULTS.master;
    expect(() => audio.setMasterVolume(0.4)).not.toThrow();
    expect(reads).toBe(1);
    expect(masterGain.gain.evaluateAt(2.015)).toBeCloseTo(0.4, 6);
    masterGain.gain.valueReadOverride = null;

    // Persistent clock throw must not crash setMasterVolume / setMuted / toggleMuted.
    reads = 1; // next read will be #2 and throw
    expect(() => audio.setMasterVolume(0.3)).not.toThrow();
    expect(audio.getMasterVolume()).toBe(0.3);
    reads = 1;
    expect(() => audio.setMuted(true)).not.toThrow();
    expect(audio.isMuted()).toBe(true);
    reads = 1;
    expect(() => audio.toggleMuted()).not.toThrow();
    expect(audio.isMuted()).toBe(false);

    audio.dispose();
  });

  it.each([false, true])(
    'anchors masterGain analytically under lagging AudioParam.value and resyncs same-state/volume retries after a fault (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { masterGain } = mockCtx.getBusNodes();
      const defaultMaster = AUDIO_GAIN_DEFAULTS.master; // 0.55

      // 1. Mid-ramp analytical anchoring on setMuted under lagging AudioParam.value (zero step click).
      audio.setMuted(true); // [2.0, 2.015]: 0.55 -> 0
      mockCtx.advanceTime(0.0075); // t = 2.0075 (true gain = 0.275)
      masterGain.gain.valueReadOverride = () => defaultMaster; // stale/lagging param.value
      audio.setMuted(false); // must anchor at 0.275 and ramp 0.275 -> 0.55 over [2.0075, 2.0225]
      masterGain.gain.valueReadOverride = null;

      expect(masterGain.gain.evaluateAt(2.0075)).toBeCloseTo(defaultMaster * 0.5, 6);
      expect(masterGain.gain.evaluateAt(2.015)).toBeCloseTo(defaultMaster * 0.75, 6);
      expect(masterGain.gain.evaluateAt(2.0225)).toBeCloseTo(defaultMaster, 6);

      // Mid-ramp analytical anchoring on setMasterVolume under lagging AudioParam.value.
      mockCtx.advanceTime(0.05); // t = 2.0575 (settled at 0.55)
      audio.setMasterVolume(0.15); // [2.0575, 2.0725]: 0.55 -> 0.15
      mockCtx.advanceTime(0.0075); // t = 2.065 (true gain = 0.35)
      masterGain.gain.valueReadOverride = () => defaultMaster; // stale
      audio.setMasterVolume(0.75); // must anchor at 0.35 and ramp 0.35 -> 0.75 over [2.065, 2.080]
      masterGain.gain.valueReadOverride = null;

      expect(masterGain.gain.evaluateAt(2.065)).toBeCloseTo(0.35, 6);
      expect(masterGain.gain.evaluateAt(2.0725)).toBeCloseTo(0.55, 6);
      expect(masterGain.gain.evaluateAt(2.08)).toBeCloseTo(0.75, 6);

      // 2. Transient fault on setMuted(true) -> retrying exact same setMuted(true) MUST resync hardware 0.75 -> 0.
      mockCtx.advanceTime(0.05); // t = 2.115 (settled at 0.75)
      const origSetValue = masterGain.gain.setValueAtTime.bind(masterGain.gain);
      masterGain.gain.setValueAtTime = () => {
        throw new Error('Injected masterGain mute fault');
      };
      audio.setMuted(true); // fails; muted=true, live gain stays 0.75, masterGainDesynced=true
      masterGain.gain.setValueAtTime = origSetValue;
      expect(audio.isMuted()).toBe(true);
      expect(masterGain.gain.value).toBeCloseTo(0.75, 6);

      audio.setMuted(true); // same-value retry must resync 0.75 -> 0!
      expect(masterGain.gain.evaluateAt(2.115)).toBeCloseTo(0.75, 6);
      expect(masterGain.gain.evaluateAt(2.13)).toBeCloseTo(0, 6);

      // Redundant setMuted(true) once synced must be a no-op.
      const eventsAfterMuteSync = masterGain.gain.events.length;
      audio.setMuted(true);
      expect(masterGain.gain.events).toHaveLength(eventsAfterMuteSync);

      // 3. Transient fault on setMasterVolume(0.25) -> retrying exact same 0.25 MUST resync hardware 0.75 -> 0.25.
      mockCtx.advanceTime(0.05); // t = 2.165 (settled at 0)
      audio.setMuted(false);
      mockCtx.advanceTime(0.05); // t = 2.215 (settled at 0.75)

      masterGain.gain.setValueAtTime = () => {
        throw new Error('Injected masterGain volume fault');
      };
      audio.setMasterVolume(0.25); // fails; masterVolume=0.25, live gain stays 0.75, masterGainDesynced=true
      masterGain.gain.setValueAtTime = origSetValue;
      expect(audio.getMasterVolume()).toBe(0.25);
      expect(masterGain.gain.value).toBeCloseTo(0.75, 6);

      audio.setMasterVolume(0.25); // same-value retry must resync 0.75 -> 0.25!
      expect(masterGain.gain.evaluateAt(2.215)).toBeCloseTo(0.75, 6);
      expect(masterGain.gain.evaluateAt(2.23)).toBeCloseTo(0.25, 6);

      // Redundant setMasterVolume(0.25) once synced must be a no-op.
      const eventsAfterVolSync = masterGain.gain.events.length;
      audio.setMasterVolume(0.25);
      expect(masterGain.gain.events).toHaveLength(eventsAfterVolSync);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'preserves disjoint and chained delayed event-voice ambience ducks when an earlier cue ducks first (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      // 1. Disjoint future duck [3.5, 4.5] (delaySec: 1.5) preserved when earlier cue ducks [2.0, 3.0].
      const ctxDisjoint = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioDisjoint = new NightcodexAudio({
        createContext: () => ctxDisjoint.asAudioContext(),
      });
      expect(audioDisjoint.unlock()).toBe(true);
      const busDisjoint = ctxDisjoint.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      expect(audioDisjoint.playVictoryFanfare({ isFinalBoss: true, delaySec: 1.5 })).toBe(true); // [3.5, 4.5], ratio 0.35
      expect(audioDisjoint.playCue('boss-gong')).toBe(true); // [2.0, 3.0], ratio 0.5

      expect(busDisjoint.ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
      expect(busDisjoint.ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
      expect(busDisjoint.ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(base, 6);
      expect(busDisjoint.ambienceGain.gain.evaluateAt(3.7)).toBeCloseTo(base * 0.35, 6);
      expect(busDisjoint.ambienceGain.gain.evaluateAt(4.5)).toBeCloseTo(base, 6);
      audioDisjoint.dispose();

      // 2. Chained overlapping tail ([2.9, 3.9] overlapped by [3.85, 4.85]) preserved when earlier cue fires at 2.0.
      const ctxChain = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audioChain = new NightcodexAudio({ createContext: () => ctxChain.asAudioContext() });
      expect(audioChain.unlock()).toBe(true);
      const busChain = ctxChain.getBusNodes();

      expect(audioChain.playCue('boss-gong', { delaySec: 0.9 })).toBe(true); // [2.9, 3.9], ratio 0.5
      expect(audioChain.playVictoryFanfare({ isFinalBoss: true, delaySec: 1.85 })).toBe(true); // [3.85, 4.85], ratio 0.35
      expect(audioChain.playCue('shield-break')).toBe(true); // [2.0, ...], merges chain across 3.85..4.85

      expect(busChain.ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.35, 6);
      expect(busChain.ambienceGain.gain.evaluateAt(4.05)).toBeCloseTo(base * 0.35, 6);
      expect(busChain.ambienceGain.gain.evaluateAt(4.85)).toBeCloseTo(base, 6);
      audioChain.dispose();
    },
  );

  it.each([false, true])(
    'resyncs ambienceGain on setReducedStimulus(true) when ambienceGainDesynced is true with empty ambienceDuckKnots (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 2.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // First future duck writes an orphan dip to 0.125 at 2.5 then throws -> ambienceGainDesynced = true, ambienceDuckKnots = [].
      const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      let rampCalls = 0;
      ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
        rampCalls += 1;
        origLin(val, t);
        if (rampCalls === 1) {
          throw new Error('Injected orphan future duck fault');
        }
        return ambienceGain.gain;
      };
      expect(audio.playCue('boss-gong', { delaySec: 0.3 })).toBe(true);
      ambienceGain.gain.linearRampToValueAtTime = origLin;

      // Confirm orphan dip to 0.125 is present on the AudioParam before setReducedStimulus(true).
      expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base * 0.5, 6);

      // setReducedStimulus(true) cancels the unstarted delayed voice AND must resync ambienceGain back to base (never stuck at 0.125).
      audio.setReducedStimulus(true);
      expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(3.5)).toBeCloseTo(base, 6);

      audio.dispose();
    },
  );

  it('suppresses phantom ambience ducking when sfxVolume === 0 (ambience-only mixer mode) and restores ducking when SFX is audible or desynced', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      sfxVolume: 0,
      ambienceVolume: 1,
    });
    expect(audio.unlock()).toBe(true);
    const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

    const eventsBefore = ambienceGain.gain.events.length;
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playCue('shield-break')).toBe(true);
    expect(audio.playCue('unit-defeat')).toBe(true);
    expect(audio.playVictoryFanfare({ isFinalBoss: true })).toBe(true);
    expect(audio.playBossInterruptPayoffSfx({ element: 'wood' })).toBe(true);

    // Zero phantom ambience dips when sfxVolume === 0 and sfxGain is synced.
    expect(ambienceGain.gain.events).toHaveLength(eventsBefore);
    expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base, 6);

    // Restoring audible sfxVolume > 0 re-enables normal ambience ducking.
    mockCtx.advanceTime(1.5); // t = 3.5
    audio.setSfxVolume(0.5);
    mockCtx.advanceTime(0.05); // t = 3.55
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(3.75)).toBeCloseTo(base * 0.5, 6);
    expect(ambienceGain.gain.evaluateAt(4.55)).toBeCloseTo(base, 6);

    // If setSfxVolume(0) faults on sfxGain (sfxGainDesynced = true, hardware SFX still audible), ducking still runs.
    mockCtx.advanceTime(1.5); // t = 5.05
    const origSfxSet = sfxGain.gain.setValueAtTime.bind(sfxGain.gain);
    sfxGain.gain.setValueAtTime = () => {
      throw new Error('Injected sfxGain fault');
    };
    audio.setSfxVolume(0);
    sfxGain.gain.setValueAtTime = origSfxSet;
    expect(audio.getSfxVolume()).toBe(0);
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(ambienceGain.gain.evaluateAt(5.25)).toBeCloseTo(base * 0.5, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'preserves an active hold-plateau trough without a false full-volume pumping swell when a mid-plateau duck fires (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25
      const deepFloor = base * 0.35; // 0.0875

      // Build a 1.7s hold plateau [10.2..11.9 @ 0.0875 -> 12.7 @ 0.25] from overlapping event ducks.
      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 1.7 })).toBe(true); // 11.7..12.7
      expect(audio.playDefeatStinger({ delaySec: 0.8 })).toBe(true); // 10.8 absorbs 11.9
      expect(audio.playEncounterStartSfx({ tier: 'boss', delaySec: 0 })).toBe(true); // 10.0 -> [10.2..11.9 @ 0.0875]

      // Mid-plateau duck at t = 10.5 must absorb the spanning plateau end (11.9) and recovery (12.7)
      // instead of swelling back to 0.25 at t = 11.5 and plunging back to 0.0875 at t = 11.9.
      expect(audio.playBossChargeSfx({ delaySec: 0.5 })).toBe(true);

      expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(10.5)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(10.7)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(11.5)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(11.9)).toBeCloseTo(deepFloor, 6);
      expect(ambienceGain.gain.evaluateAt(12.3)).toBeCloseTo((deepFloor + base) * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(12.7)).toBeCloseTo(base, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'preserves an active immediate duck and clears ambienceGainDesynced on setReducedStimulus(true) when no future duck was recorded after a faulted future duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Active immediate boss-gong duck: [10.0 -> 10.2 @ 0.125 -> 11.0 @ 0.25].
      expect(audio.playCue('boss-gong')).toBe(true);

      // 2. At t = 10.01, future victory fanfare cancels/holds at 10.51 then faults on linearRampToValueAtTime.
      mockCtx.advanceTime(0.01); // t = 10.01
      const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      let faultTriggered = false;
      ambienceGain.gain.linearRampToValueAtTime = () => {
        faultTriggered = true;
        throw new Error('Injected future duck fault');
      };
      expect(audio.playVictoryFanfare({ delaySec: 0.5 })).toBe(true);
      ambienceGain.gain.linearRampToValueAtTime = origLin;
      expect(faultTriggered).toBe(true);

      // 3. At t = 10.02, setReducedStimulus(true) sees earliestPrunedDuckSec === null, ambienceGainDesynced === true,
      //    and hasActiveImmediateDuck === true. It must anchor live gain at 10.02, cancel corrupt 10.51 automation,
      //    preserve the active boss-gong curve [10.02 -> 10.2 @ 0.125 -> 11.0 @ 0.25], and clear ambienceGainDesynced!
      mockCtx.advanceTime(0.01); // t = 10.02
      audio.setReducedStimulus(true);

      expect(ambienceGain.gain.evaluateAt(10.02)).toBeCloseTo(0.2375, 6);
      expect(ambienceGain.gain.evaluateAt(10.04)).toBeCloseTo(0.225, 6);
      expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(10.51)).toBeCloseTo(
        base * 0.5 + (base - base * 0.5) * (0.31 / 0.8),
        6,
      );
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 6);

      // Verify ambienceGainDesynced was genuinely cleared: a subsequent volume change at t = 10.1
      // must anchor analytically at 0.1875 instead of reading stale/lagging param.value (0.24).
      mockCtx.advanceTime(0.08); // t = 10.10 (analytical boss-gong curve = 0.1875)
      ambienceGain.gain.valueReadOverride = () => 0.24;
      audio.setAmbienceVolume(0.4); // target = 0.10
      ambienceGain.gain.valueReadOverride = null;

      expect(ambienceGain.gain.evaluateAt(10.1)).toBeCloseTo(0.1875, 6);
      expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base * 0.4, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'cancels already-scheduled future and active SFX ambience ducks on setSfxVolume(0) while preserving in-flight ambience volume ramps (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Future duck [10.6..11.6] cancelled when setSfxVolume(0) runs at t = 10.05.
      const ctxFut = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioFut = new NightcodexAudio({
        createContext: () => ctxFut.asAudioContext(),
        sfxVolume: 1.0,
        ambienceVolume: 1.0,
      });
      expect(audioFut.unlock()).toBe(true);
      const busFut = ctxFut.getBusNodes();

      expect(audioFut.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
      expect(busFut.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

      ctxFut.advanceTime(0.05); // t = 10.05
      audioFut.setSfxVolume(0);

      expect(busFut.sfxGain.gain.evaluateAt(10.065)).toBeCloseTo(0, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(10.065)).toBeCloseTo(base, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);
      audioFut.dispose();

      // 2. Active mid-duck [10.0..11.0] smoothly recovers to base over 15ms when setSfxVolume(0) runs at t = 10.1.
      const ctxAct = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioAct = new NightcodexAudio({
        createContext: () => ctxAct.asAudioContext(),
        sfxVolume: 1.0,
        ambienceVolume: 1.0,
      });
      expect(audioAct.unlock()).toBe(true);
      const busAct = ctxAct.getBusNodes();

      expect(audioAct.playCue('boss-gong')).toBe(true); // [10.0, 10.2]: 0.25 -> 0.125
      ctxAct.advanceTime(0.1); // t = 10.1, live gain = 0.1875
      audioAct.setSfxVolume(0);

      expect(busAct.ambienceGain.gain.evaluateAt(10.1)).toBeCloseTo(0.1875, 6);
      expect(busAct.ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base, 6);
      expect(busAct.ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base, 6);
      audioAct.dispose();

      // 3. In-flight ambience volume ramp finishing before earliest future duck stays intact while future duck cancels.
      const ctxRamp = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioRamp = new NightcodexAudio({
        createContext: () => ctxRamp.asAudioContext(),
        sfxVolume: 1.0,
        ambienceVolume: 1.0,
      });
      expect(audioRamp.unlock()).toBe(true);
      const busRamp = ctxRamp.getBusNodes();
      const targetBase = base * 0.4; // 0.10

      audioRamp.setAmbienceVolume(0.4); // [10.0, 10.015]: 0.25 -> 0.10
      ctxRamp.advanceTime(0.004); // t = 10.004
      expect(audioRamp.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true); // [10.604..11.604]
      ctxRamp.advanceTime(0.002); // t = 10.006 (still inside volume ramp)
      audioRamp.setSfxVolume(0);

      expect(busRamp.ambienceGain.gain.evaluateAt(10.0075)).toBeCloseTo(0.175, 6);
      expect(busRamp.ambienceGain.gain.evaluateAt(10.015)).toBeCloseTo(targetBase, 6);
      expect(busRamp.ambienceGain.gain.evaluateAt(10.804)).toBeCloseTo(targetBase, 6);
      audioRamp.dispose();
    },
  );

  it.each([false, true])(
    'wipes an earlier faulted orphan future duck dip (t1 < t2) and clears ambienceGainDesynced when setReducedStimulus(true) prunes a later recorded future duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Active immediate boss-gong duck at 10.0 ([10.0 -> 10.2 @ 0.125 -> 11.0 @ 0.25]).
      expect(audio.playCue('boss-gong')).toBe(true);
      // 2. Recorded future duck at t2 = 10.8 (victoryFanfare).
      expect(audio.playVictoryFanfare({ delaySec: 0.8 })).toBe(true);

      // 3. At t = 10.01, earlier future duck at t1 = 10.41 (bossCharge) writes orphan dip 0.125 at 10.61
      //    then faults -> ambienceGainDesynced = true, while 10.41 is NOT recorded (earliestPrunedDuckSec = 10.8).
      mockCtx.advanceTime(0.01); // t = 10.01
      const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      let orphanFaultTriggered = false;
      ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
        origLin(val, t);
        if (Math.abs(t - 10.61) < 1e-4) {
          orphanFaultTriggered = true;
          throw new Error('Injected mid-duck orphan fault at 10.61');
        }
        return ambienceGain.gain;
      };
      expect(audio.playBossChargeSfx({ delaySec: 0.4 })).toBe(true);
      ambienceGain.gain.linearRampToValueAtTime = origLin;
      expect(orphanFaultTriggered).toBe(true);

      // Confirm phantom orphan dip to 0.125 at t = 10.61 is present before setReducedStimulus(true).
      expect(ambienceGain.gain.evaluateAt(10.61)).toBeCloseTo(base * 0.5, 6);

      // 4. At t = 10.02, setReducedStimulus(true) must run full live-gain resync from 10.02,
      //    wipe the 10.61 phantom orphan dip, preserve the immediate boss-gong trough at 10.2,
      //    recover cleanly to base by 10.85, and clear ambienceGainDesynced = false.
      mockCtx.advanceTime(0.01); // t = 10.02
      audio.setReducedStimulus(true);

      expect(ambienceGain.gain.evaluateAt(10.02)).toBeCloseTo(0.2375, 6);
      expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 6);
      const expectedAt1041 = base * 0.5 + (base - base * 0.5) * ((10.41 - 10.2) / (10.85 - 10.2));
      const expectedAt1061 = base * 0.5 + (base - base * 0.5) * ((10.61 - 10.2) / (10.85 - 10.2));
      expect(ambienceGain.gain.evaluateAt(10.41)).toBeCloseTo(expectedAt1041, 6);
      expect(ambienceGain.gain.evaluateAt(10.61)).toBeCloseTo(expectedAt1061, 6);
      expect(ambienceGain.gain.evaluateAt(10.61)).toBeGreaterThan(
        ambienceGain.gain.evaluateAt(10.41),
      );
      expect(ambienceGain.gain.evaluateAt(10.85)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 6);

      // Verify ambienceGainDesynced was cleared: at t = 10.10 (analytical curve = 0.1875),
      // setAmbienceVolume(0.4) anchors analytically at 0.1875 despite lagging param.value = 0.24.
      mockCtx.advanceTime(0.08); // t = 10.10
      ambienceGain.gain.valueReadOverride = () => 0.24;
      audio.setAmbienceVolume(0.4);
      ambienceGain.gain.valueReadOverride = null;
      expect(ambienceGain.gain.evaluateAt(10.1)).toBeCloseTo(0.1875, 6);
      expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base * 0.4, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'recovers ambienceGain when retrying setSfxVolume(0) after a transient ambienceGain fault (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Active mid-duck: sfxGain syncs to 0 while ambienceGain recovery faults -> retry setSfxVolume(0) recovers smoothly.
      const ctxAct = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioAct = new NightcodexAudio({
        createContext: () => ctxAct.asAudioContext(),
        sfxVolume: 1.0,
        ambienceVolume: 1.0,
      });
      expect(audioAct.unlock()).toBe(true);
      const busAct = ctxAct.getBusNodes();

      expect(audioAct.playCue('boss-gong')).toBe(true); // [10.0, 10.2]: 0.25 -> 0.125
      ctxAct.advanceTime(0.1); // t = 10.1, live gain = 0.1875

      const origAmbLin = busAct.ambienceGain.gain.linearRampToValueAtTime.bind(
        busAct.ambienceGain.gain,
      );
      busAct.ambienceGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected transient ambienceGain recovery fault');
      };
      audioAct.setSfxVolume(0); // sfxGain syncs 0.7 -> 0, ambienceGain stays stuck at 0.1875 (desynced)
      busAct.ambienceGain.gain.linearRampToValueAtTime = origAmbLin;

      expect(audioAct.getSfxVolume()).toBe(0);
      expect(busAct.sfxGain.gain.evaluateAt(10.115)).toBeCloseTo(0, 6);
      expect(busAct.ambienceGain.gain.evaluateAt(10.5)).toBeCloseTo(0.1875, 6);

      // Retry same setSfxVolume(0): must NOT re-schedule sfxGain, MUST recover ambienceGain 0.1875 -> 0.25!
      const sfxEventsBeforeRetry = busAct.sfxGain.gain.events.length;
      ctxAct.advanceTime(0.02); // t = 10.12
      audioAct.setSfxVolume(0);
      expect(busAct.sfxGain.gain.events).toHaveLength(sfxEventsBeforeRetry);
      expect(busAct.ambienceGain.gain.evaluateAt(10.12)).toBeCloseTo(0.1875, 6);
      expect(busAct.ambienceGain.gain.evaluateAt(10.135)).toBeCloseTo(base, 6);
      expect(busAct.ambienceGain.gain.evaluateAt(10.5)).toBeCloseTo(base, 6);

      // Once recovered, a third redundant setSfxVolume(0) is a strict no-op on both buses.
      const ambEventsAfterRecover = busAct.ambienceGain.gain.events.length;
      audioAct.setSfxVolume(0);
      expect(busAct.sfxGain.gain.events).toHaveLength(sfxEventsBeforeRetry);
      expect(busAct.ambienceGain.gain.events).toHaveLength(ambEventsAfterRecover);
      audioAct.dispose();

      // 2. Scheduled future duck: cancel fault during setSfxVolume(0) leaves future dip intact -> retry setSfxVolume(0) cancels it.
      const ctxFut = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioFut = new NightcodexAudio({
        createContext: () => ctxFut.asAudioContext(),
        sfxVolume: 1.0,
        ambienceVolume: 1.0,
      });
      expect(audioFut.unlock()).toBe(true);
      const busFut = ctxFut.getBusNodes();

      expect(audioFut.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true); // dip 0.0875 at 10.8
      ctxFut.advanceTime(0.05); // t = 10.05

      const origAmbCancelHold = busFut.ambienceGain.gain.cancelAndHoldAtTime;
      const origAmbCancelSched = busFut.ambienceGain.gain.cancelScheduledValues.bind(
        busFut.ambienceGain.gain,
      );
      if (origAmbCancelHold !== undefined) {
        (
          busFut.ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
        ).cancelAndHoldAtTime = () => {
          throw new Error('Injected transient cancelAndHoldAtTime fault');
        };
      }
      busFut.ambienceGain.gain.cancelScheduledValues = () => {
        throw new Error('Injected transient cancelScheduledValues fault');
      };

      audioFut.setSfxVolume(0);

      if (origAmbCancelHold !== undefined) {
        (
          busFut.ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
        ).cancelAndHoldAtTime = origAmbCancelHold;
      }
      busFut.ambienceGain.gain.cancelScheduledValues = origAmbCancelSched;

      // Future dip is still present on the AudioParam before retry.
      expect(busFut.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

      const sfxFutEventsBeforeRetry = busFut.sfxGain.gain.events.length;
      audioFut.setSfxVolume(0);
      expect(busFut.sfxGain.gain.events).toHaveLength(sfxFutEventsBeforeRetry);
      expect(busFut.ambienceGain.gain.evaluateAt(10.065)).toBeCloseTo(base, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      expect(busFut.ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

      const ambFutEventsAfterRecover = busFut.ambienceGain.gain.events.length;
      audioFut.setSfxVolume(0);
      expect(busFut.ambienceGain.gain.events).toHaveLength(ambFutEventsAfterRecover);
      audioFut.dispose();
    },
  );

  it.each([false, true])(
    'never resurrects a cancelled future duck on retry if desynced pruneFutureScheduledStateAfter throws transiently (R6 #5, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Immediate boss-gong [10.0..11.0] + recorded future victory fanfare [10.8..11.8] (deepFloor 0.0875)
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 })).toBe(true);

      // 2. Trigger a transient fault on another duck so ambienceGainDesynced becomes true
      mockCtx.advanceTime(0.01); // t = 10.01
      const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
      ambienceGain.gain.linearRampToValueAtTime = () => {
        throw new Error('Injected desync fault');
      };
      audio.playCue('shield-break', { delaySec: 0.4 });
      ambienceGain.gain.linearRampToValueAtTime = origLin;

      // 3. Inject transient cancel fault during first setReducedStimulus(true) prune at t = 10.02
      mockCtx.advanceTime(0.01); // t = 10.02
      const origCancelHold = ambienceGain.gain.cancelAndHoldAtTime;
      const origCancelSched = ambienceGain.gain.cancelScheduledValues.bind(ambienceGain.gain);
      if (origCancelHold !== undefined) {
        (
          ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
        ).cancelAndHoldAtTime = () => {
          throw new Error('Injected transient cancelAndHold fault');
        };
      }
      ambienceGain.gain.cancelScheduledValues = () => {
        throw new Error('Injected transient cancelScheduledValues fault');
      };
      audio.setReducedStimulus(true);

      // Restore AudioParam methods
      if (origCancelHold !== undefined) {
        (
          ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
        ).cancelAndHoldAtTime = origCancelHold;
      }
      ambienceGain.gain.cancelScheduledValues = origCancelSched;

      // 4. Retry toggle off -> on at t = 10.03: cancelled 10.8s victory duck MUST NOT resurrect!
      mockCtx.advanceTime(0.01); // t = 10.03
      audio.setReducedStimulus(false);
      audio.setReducedStimulus(true);

      // At t = 11.0 (where the cancelled 10.8s victory duck used to dip to 0.0875), ambience must be at/near base (0.25)
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 4);
      expect(ambienceGain.gain.evaluateAt(11.3)).toBeCloseTo(base, 6);
      audio.dispose();
    },
  );

  it.each([false, true])(
    'recovers ambienceGain on direct same-value setReducedStimulus(true) retry after transient prune fault while preserving active immediate duck (R7 #2, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      for (const preDesync of [true, false]) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: false,
        });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = mockCtx.getBusNodes();

        // 1. Immediate boss-gong [10.0..11.0] (trough 0.125 at 10.2) + future victory fanfare [10.8..11.8] (deepFloor 0.0875 at 11.0)
        expect(audio.playCue('boss-gong')).toBe(true);
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 })).toBe(true);

        if (preDesync) {
          // Optionally pre-desync ambienceGain before first setReducedStimulus(true)
          mockCtx.advanceTime(0.01); // t = 10.01
          const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
          ambienceGain.gain.linearRampToValueAtTime = () => {
            throw new Error('Injected desync fault');
          };
          audio.playCue('shield-break', { delaySec: 0.4 });
          ambienceGain.gain.linearRampToValueAtTime = origLin;
        }

        // 2. Inject transient cancel fault during first setReducedStimulus(true) prune at t = 10.02
        mockCtx.currentTime = 10.02;
        const origCancelHold = ambienceGain.gain.cancelAndHoldAtTime;
        const origCancelSched = ambienceGain.gain.cancelScheduledValues.bind(ambienceGain.gain);
        if (origCancelHold !== undefined) {
          (
            ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
          ).cancelAndHoldAtTime = () => {
            throw new Error('Injected transient cancelAndHold fault');
          };
        }
        ambienceGain.gain.cancelScheduledValues = () => {
          throw new Error('Injected transient cancelScheduledValues fault');
        };
        audio.setReducedStimulus(true);

        // Restore AudioParam methods
        if (origCancelHold !== undefined) {
          (
            ambienceGain.gain as { cancelAndHoldAtTime?: (t: number) => unknown }
          ).cancelAndHoldAtTime = origCancelHold;
        }
        ambienceGain.gain.cancelScheduledValues = origCancelSched;

        // Live AudioParam is still stuck depressed below base at t = 11.0 before retry
        expect(audio.isReducedStimulus()).toBe(true);
        expect(ambienceGain.gain.evaluateAt(11.0)).toBeLessThan(base - 0.05);

        // 3. Direct same-value retry setReducedStimulus(true) WITHOUT toggling false -> true
        mockCtx.advanceTime(0.01); // t = 10.03
        audio.setReducedStimulus(true);

        // Immediate boss-gong duck at t = 10.2 (< base) MUST be preserved while stale 10.8s victory duck at t = 11.0 recovers to base
        expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(10.2)).toBeLessThan(base);
        expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(11.3)).toBeCloseTo(base, 6);

        // Once recovered, a subsequent redundant setReducedStimulus(true) is a strict no-op
        const eventsAfterRecover = ambienceGain.gain.events.length;
        audio.setReducedStimulus(true);
        expect(ambienceGain.gain.events).toHaveLength(eventsAfterRecover);

        audio.dispose();
      }
    },
  );

  it('preserves live delayed calm-mode voice throttle AND ambience duck across a desynced same-value setReducedStimulus(true) retry (R7 Synth Verifier Blocking Fix)', () => {
    const mockCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 10.0,
      omitCancelAndHold: false,
    });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

    // 1. Schedule legitimate delayed calm-mode cues:
    //    - footstep at t = 10.5 (45ms throttle)
    //    - final-boss victory fanfare at t = 10.8 (deep ambience duck trough 0.0875 at t = 11.0)
    expect(audio.playCue('footstep', { delaySec: 0.5 })).toBe(true);
    expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 })).toBe(true);
    expect(ambienceGain.gain.evaluateAt(11.0)).toBeLessThan(base * 0.5);

    // 2. Inject a transient duck fault on another cue so ambienceGainDesynced becomes true
    mockCtx.advanceTime(0.01); // t = 10.01
    const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
    ambienceGain.gain.linearRampToValueAtTime = () => {
      throw new Error('Injected transient duck fault');
    };
    audio.playCue('shield-break', { delaySec: 0.4 });
    ambienceGain.gain.linearRampToValueAtTime = origLin;

    // 3. Same-value setReducedStimulus(true) retry resyncs ambienceGain WITHOUT wiping live calm-mode voices' throttle or committed future duck!
    mockCtx.advanceTime(0.01); // t = 10.02
    audio.setReducedStimulus(true);

    // 3a. Live footstep at t = 10.5 (delaySec = 0.48 from t = 10.02) MUST still be throttled!
    expect(audio.playCue('footstep', { delaySec: 0.48 })).toBe(false);

    // 3b. Live calm-mode final-boss victory duck at t = 11.0 MUST still duck ambienceGain (not cancelled!)
    expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base * 0.35, 4);
    expect(ambienceGain.gain.evaluateAt(12.2)).toBeCloseTo(base, 6);

    audio.dispose();
  });

  it.each([false, true])(
    'resyncs desynced ambienceGain on same-value setReducedStimulus(false) retry AND true -> false toggle without losing committed immediate duck (R8 #2a, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      for (const initialReduced of [false, true]) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = mockCtx.getBusNodes();

        // 1. Committed immediate boss-gong duck [10.0 -> 10.2 @ 0.125 -> 11.0 @ 0.25]
        expect(audio.playCue('boss-gong')).toBe(true);

        // 2. Inject transient fault during future final-boss duck at 10.45 that leaves an orphan 0.0875 dip at 10.65
        mockCtx.advanceTime(0.05); // t = 10.05
        const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        let orphanFaulted = false;
        ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
          origLin(val, t);
          if (Math.abs(t - 10.65) < 1e-4) {
            orphanFaulted = true;
            throw new Error('Injected transient orphan duck fault at 10.65');
          }
          return ambienceGain.gain;
        };
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.4 })).toBe(true);
        ambienceGain.gain.linearRampToValueAtTime = origLin;
        expect(orphanFaulted).toBe(true);

        // Confirm live AudioParam is stuck at orphan 0.0875 beyond recovery time before resync
        expect(ambienceGain.gain.evaluateAt(11.5)).toBeCloseTo(base * 0.35, 6);

        // 3. Call setReducedStimulus(false): same-value retry when initialReduced=false, or true -> false toggle
        mockCtx.advanceTime(0.01); // t = 10.06
        audio.setReducedStimulus(false);

        expect(audio.isReducedStimulus()).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(11.5)).toBeCloseTo(base, 6);

        // Subsequent redundant setReducedStimulus(false) is now a strict no-op
        const eventsAfterResync = ambienceGain.gain.events.length;
        audio.setReducedStimulus(false);
        expect(ambienceGain.gain.events).toHaveLength(eventsAfterResync);

        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'updates lastDuckCtxSec and clears stale duck dedupe state during clock-regressed setReducedStimulus(true) across both false -> true and true -> true paths (R8 #2b + R9 #2, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      for (const initialReduced of [false, true]) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = mockCtx.getBusNodes();
        const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

        // Establish lastDuckCtxSec = 10.05, recent deep + elemental ducks, and ambienceGainDesynced = true
        expect(audio.playCue('boss-gong')).toBe(true);
        expect(
          audio.playElementalCombatSfx({
            element: 'water',
            tier: 'ultimate',
            delaySec: 0.1,
          }),
        ).toBe(true);
        mockCtx.advanceTime(0.05); // t = 10.05
        const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        ambienceGain.gain.linearRampToValueAtTime = () => {
          throw new Error('Injected transient duck fault');
        };
        audio.playCue('shield-break', { delaySec: 0.4 });
        ambienceGain.gain.linearRampToValueAtTime = origLin;

        // Regress AudioContext clock to t = 1.0 while AudioParam holds a depressed gain of 0.125
        ambienceGain.gain.setValueAtTime(0.125, 0.5);
        mockCtx.currentTime = 1.0;

        // Resync / prune creates a fresh 15ms ramp [1.0, 1.015]: 0.125 -> 0.25, clears stale duck dedupe arrays,
        // and MUST update lastDuckCtxSec = 1.0 on both false -> true and true -> true paths
        audio.setReducedStimulus(true);
        expect(ambienceGain.gain.evaluateAt(1.0)).toBeCloseTo(0.125, 6);
        expect(ambienceGain.gain.evaluateAt(1.0075)).toBeCloseTo(0.1875, 6);
        expect(ambienceGain.gain.evaluateAt(1.015)).toBeCloseTo(base, 6);

        const internals = audio as unknown as {
          readonly recentDeepDuckTimesSec: readonly number[];
          readonly recentDeepDuckRatios: readonly number[];
          readonly recentElementalDuckTimesSec: readonly number[];
        };
        expect(internals.recentDeepDuckTimesSec).toHaveLength(0);
        expect(internals.recentDeepDuckRatios).toHaveLength(0);
        expect(internals.recentElementalDuckTimesSec).toHaveLength(0);

        // Follow-up duck mid-ramp at t = 1.0075 (within 15ms): MUST NOT falsely re-trigger clock regression
        // and wipe the active ramp (which would cause an instant vertical step jump up to base = 0.25).
        mockCtx.advanceTime(0.0075); // t = 1.0075
        expect(audio.playCue('boss-gong')).toBe(true);
        expect(ambienceGain.gain.evaluateAt(1.0075)).toBeCloseTo(0.1875, 6);
        expect(ambienceGain.gain.evaluateAt(1.2075)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.0075)).toBeCloseTo(base, 6);

        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'ramps linearly into firstFuture set knot within <= 15ms and caps replayed knots at 128 across both false -> true and true -> true setReducedStimulus(true) paths (R8 #2c + R9 #2, omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      for (const initialReduced of [false, true]) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(audio.unlock()).toBe(true);
        const { ambienceGain } = mockCtx.getBusNodes();
        const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

        // 1. Committed future duck starting with a 'set' knot at t = 10.04:
        //    [ { time: 10.04, value: 0.25, kind: 'set' }, { time: 10.24, value: 0.125, kind: 'linear' }, { time: 11.04, value: 0.25, kind: 'linear' } ]
        expect(audio.playCue('boss-gong', { delaySec: 0.04 })).toBe(true);

        // 2. At t = 10.01, fault an immediate elemental crit duck AFTER it schedules the attack ramp
        //    10.01 (0.25) -> 10.21 (0.125) so live gain diverges below base while ambienceGainDesynced = true
        //    and ambienceDuckKnots still starts with the committed 10.04 'set' knot.
        mockCtx.advanceTime(0.01); // t = 10.01
        const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        let faultCount = 0;
        ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
          faultCount += 1;
          if (faultCount === 1) {
            return origLin(val, t);
          }
          throw new Error('Injected mid-duck fault after attack ramp');
        };
        expect(
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'heavy',
            relation: 'advantage',
            isCrit: true,
          }),
        ).toBe(true);
        ambienceGain.gain.linearRampToValueAtTime = origLin;

        // 3. At t = 10.03, live gain is 0.2375 and firstFuture ('set', 0.25) is at 10.04 = nowCtx + 0.01 (<= 15ms!)
        mockCtx.advanceTime(0.02); // t = 10.03
        const expectedHeld = 0.25 + (0.125 - 0.25) * (0.02 / 0.2); // 0.2375
        expect(ambienceGain.gain.evaluateAt(10.03)).toBeCloseTo(expectedHeld, 6);

        const eventsBeforeResync = ambienceGain.gain.events.length;
        audio.setReducedStimulus(true);
        const resyncEvents = ambienceGain.gain.events.slice(eventsBeforeResync);

        // MUST ramp linearly to 0.25 at 10.04 with ZERO setValueAtTime step jump at 10.04
        expect(
          resyncEvents.some(
            (ev) => ev.kind === 'setValueAtTime' && Math.abs(ev.time - 10.04) < 1e-6,
          ),
        ).toBe(false);
        expect(
          resyncEvents.some(
            (ev) =>
              ev.kind === 'linearRampToValueAtTime' &&
              Math.abs(ev.time - 10.04) < 1e-6 &&
              ev.value !== null &&
              Math.abs(ev.value - base) < 1e-6,
          ),
        ).toBe(true);

        // Verify smooth linear interpolation at midpoint 10.035 and intact future duck trough at 10.24
        expect(ambienceGain.gain.evaluateAt(10.035)).toBeCloseTo((expectedHeld + base) / 2, 6);
        expect(ambienceGain.gain.evaluateAt(10.04)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.24)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(11.04)).toBeCloseTo(base, 6);

        // 4. Verify 128-knot cap holds on replayDesyncedDuckKnots across both paths when 128 future knots are present
        //    WITHOUT evicting the index-0 nowCtx anchor (so mid-ramp re-ducks stay click-free).
        const capCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const capAudio = new NightcodexAudio({
          createContext: () => capCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(capAudio.unlock()).toBe(true);
        const capBus = capCtx.getBusNodes();
        const capInternals = capAudio as unknown as {
          ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
          ambienceGainDesynced: boolean;
          recentDeepDuckTimesSec: number[];
          recentDeepDuckRatios: number[];
          lastDuckCtxSec: number;
        };
        capInternals.ambienceDuckKnots.push({ time: 10.01, value: base * 0.5, kind: 'linear' });
        for (let k = 1; k < 128; k += 1) {
          capInternals.ambienceDuckKnots.push({
            time: 10.01 + k * 0.005,
            value: base * 0.5,
            kind: 'linear',
          });
        }
        // Onset at 9.9 is still active at t = 10.0 (9.9 <= 10.02 and 9.9 + 1.0 > 10.0) while
        // outside the 90ms dedupe window at t = 10.005 so follow-up boss-gong genuinely ducks.
        capInternals.recentDeepDuckTimesSec.push(9.9);
        capInternals.recentDeepDuckRatios.push(0.5);
        capInternals.lastDuckCtxSec = 10.0;
        capInternals.ambienceGainDesynced = true;
        capAudio.setReducedStimulus(true);
        expect(capInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
        expect(capInternals.ambienceGainDesynced).toBe(false);
        expect(capInternals.ambienceDuckKnots[0]!.time).toBe(10.0);

        // Advance mid-ramp to t = 10.005 (halfway from 0.25 -> 0.125 = 0.1875) and fire boss-gong:
        // must anchor & ramp continuously from 0.1875 with ZERO vertical step-jump click up to base (0.25).
        const expectedMidGain = (base + base * 0.5) / 2;
        capCtx.advanceTime(0.005); // t = 10.005
        expect(capBus.ambienceGain.gain.evaluateAt(10.005)).toBeCloseTo(expectedMidGain, 6);
        const eventsBeforeGong = capBus.ambienceGain.gain.events.length;
        expect(capAudio.playCue('boss-gong')).toBe(true);
        const eventsAfterGong = capBus.ambienceGain.gain.events.slice(eventsBeforeGong);
        expect(eventsAfterGong.length).toBeGreaterThan(0);
        expect(
          eventsAfterGong.some(
            (ev) =>
              (ev.kind === 'setValueAtTime' || ev.kind === 'linearRampToValueAtTime') &&
              Math.abs(ev.time - 10.005) < 1e-6 &&
              ev.value !== null &&
              Math.abs(ev.value - base) < 1e-4,
          ),
        ).toBe(false);
        expect(capBus.ambienceGain.gain.evaluateAt(10.005)).toBeCloseTo(expectedMidGain, 6);
        expect(capBus.ambienceGain.gain.evaluateAt(10.205)).toBeCloseTo(base * 0.5, 6);
        capAudio.dispose();

        audio.dispose();
      }
    },
  );

  it.each(['stopAllSfx', 'backgroundSuspend'] as const)(
    'isolates a throwing SFX onended setter during %s so remaining SFX voices, secret-reveal voices, queues, and ambience duck recovery still complete (R9 #3)',
    (mode) => {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. First active SFX voice (boss-gong: 5 oscillators + deep ambience duck [2.0 -> 2.2 @ 0.125 -> 3.0 @ 0.25])
      const v1OscStart = mockCtx.oscillators.length;
      expect(audio.playCue('boss-gong')).toBe(true);
      const v1Oscs = mockCtx.oscillators.slice(v1OscStart);
      expect(v1Oscs.length).toBeGreaterThanOrEqual(2);
      const hostileOsc = requireDefined(v1Oscs[0], 'first active SFX oscillator');

      // 2. Second active SFX voice (bind-cast) + throttled footstep + active secret-reveal voice
      const v2OscStart = mockCtx.oscillators.length;
      expect(audio.playCue('bind-cast')).toBe(true);
      const v2Oscs = mockCtx.oscillators.slice(v2OscStart);
      expect(v2Oscs.length).toBeGreaterThanOrEqual(2);

      expect(audio.playCue('footstep')).toBe(true);
      expect(audio.playCue('footstep')).toBe(false); // throttled while queue populated

      const revealOscStart = mockCtx.oscillators.length;
      expect(audio.playSecretRevealSfx({ delaySec: 0.15 })).toBe(true);
      const revealOscs = mockCtx.oscillators.slice(revealOscStart);
      expect(revealOscs.length).toBeGreaterThanOrEqual(2);

      // 3. Inject hostile throwing onended setter on the first active SFX oscillator
      Object.defineProperty(hostileOsc, 'onended', {
        configurable: true,
        get: () => null,
        set: () => {
          throw new Error('Injected hostile SFX onended setter fault');
        },
      });

      // Advance mid-duck (t = 2.1, ambience gain = 0.1875)
      mockCtx.advanceTime(0.1);
      expect(ambienceGain.gain.value).toBeCloseTo(base * 0.75, 6);

      if (mode === 'stopAllSfx') {
        expect(() => audio.stopAllSfx()).not.toThrow();
      } else {
        let suspended = false;
        expect(() => {
          suspended = audio.setBackgroundSuspended(true);
        }).not.toThrow();
        expect(suspended).toBe(true);
        expect(mockCtx.suspendCallCount).toBe(1);
        expect(mockCtx.state).toBe('suspended');
      }

      // 4. First voice's sibling oscillators, second SFX voice, and secret-reveal voice were all stopped & disconnected
      for (const osc of [...v1Oscs.slice(1), ...v2Oscs, ...revealOscs]) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(osc.activeConnections.size).toBe(0);
        expect(osc.onended).toBeNull();
      }
      // Hostile oscillator itself was still stopped & disconnected despite throwing onended setter
      expect(hostileOsc.immediateStopCount).toBeGreaterThanOrEqual(1);
      expect(hostileOsc.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(hostileOsc.activeConnections.size).toBe(0);

      const internals = audio as unknown as {
        readonly activeVoices: ReadonlySet<unknown>;
        readonly activeSecretRevealEntries: readonly unknown[];
        readonly ambienceDuckKnots: readonly unknown[];
        readonly cueStackEntries: ReadonlyMap<string, readonly unknown[]>;
        readonly lastCueTime: ReadonlyMap<string, readonly unknown[]>;
      };
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.activeSecretRevealEntries).toHaveLength(0);
      expect(internals.ambienceDuckKnots).toHaveLength(0);
      expect(internals.cueStackEntries.size).toBe(0);
      expect(internals.lastCueTime.size).toBe(0);

      // 5. cancelAmbienceDucksAndRecover() ran smoothly: 0.1875 -> 0.25 over [2.1, 2.115]
      expect(ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(base * 0.75, 6);
      expect(ambienceGain.gain.evaluateAt(2.115)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base, 6);

      // 6. Throttle queue was genuinely cleared: footstep immediately allowed again (after resume if suspended)
      if (mode === 'backgroundSuspend') {
        expect(audio.setBackgroundSuspended(false)).toBe(true);
      }
      expect(audio.playCue('footstep')).toBe(true);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'cancels orphaned future ambience volume and stopAllSfx recovery ramps on clock-regressed setReducedStimulus(true) when ambienceDuckKnots is empty (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. setAmbienceVolume(0.4) at t=10.0 (knots=[], ambienceVolumeRamp=[10.0..10.015]) -> clock regresses to t=2.0
      const ctxVol = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioVol = new NightcodexAudio({
        createContext: () => ctxVol.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioVol.unlock()).toBe(true);
      const busVol = ctxVol.getBusNodes();

      audioVol.setAmbienceVolume(0.4); // [10.0, 10.015]: 0.25 -> 0.10
      expect(busVol.ambienceGain.gain.evaluateAt(10.015)).toBeCloseTo(base * 0.4, 6);

      // Clock regresses to t = 2.0 (before the 10.0 ramp, so live gain is still 0.25)
      ctxVol.currentTime = 2.0;
      expect(busVol.ambienceGain.gain.value).toBeCloseTo(base, 6);

      // setReducedStimulus(true) must cancel stale [10.0..10.015] automation and smoothly ramp live 0.25 -> 0.10 over [2.0, 2.015]
      audioVol.setReducedStimulus(true);
      expect(busVol.ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(base, 6);
      expect(busVol.ambienceGain.gain.evaluateAt(2.0075)).toBeCloseTo(0.175, 6);
      expect(busVol.ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base * 0.4, 6);

      // Follow-up setAmbienceVolume(0.8) at t=2.1 ramps cleanly 0.10 -> 0.20 with zero step click and no orphaned drop at t=10.015
      ctxVol.advanceTime(0.1); // t = 2.1
      audioVol.setAmbienceVolume(0.8);
      expect(busVol.ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(base * 0.4, 6);
      expect(busVol.ambienceGain.gain.evaluateAt(2.115)).toBeCloseTo(base * 0.8, 6);
      expect(busVol.ambienceGain.gain.evaluateAt(10.015)).toBeCloseTo(base * 0.8, 6);
      audioVol.dispose();

      // 2. stopAllSfx() recovery ramp [8.2, 8.215]: 0.125 -> 0.25 (knots=[]) -> clock regresses to t=4.0
      const ctxStop = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 8.0,
        omitCancelAndHold,
      });
      const audioStop = new NightcodexAudio({
        createContext: () => ctxStop.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioStop.unlock()).toBe(true);
      const busStop = ctxStop.getBusNodes();

      expect(audioStop.playCue('boss-gong')).toBe(true); // [8.0, 8.2]: 0.25 -> 0.125
      ctxStop.advanceTime(0.2); // t = 8.2 (gain = 0.125)
      audioStop.stopAllSfx(); // cancels duck and schedules [8.2, 8.215]: 0.125 -> 0.25, knots = []
      expect(busStop.ambienceGain.gain.evaluateAt(8.2)).toBeCloseTo(base * 0.5, 6);
      expect(busStop.ambienceGain.gain.evaluateAt(8.215)).toBeCloseTo(base, 6);

      // Regress clock to t = 4.0 while AudioParam has orphaned dip/ramp scheduled at t = 8.2
      ctxStop.currentTime = 4.0;
      audioStop.setReducedStimulus(true);
      // Orphaned [8.2, 8.215] ramp must be cancelled so gain never drops back to 0.125 at t = 8.2
      expect(busStop.ambienceGain.gain.evaluateAt(4.015)).toBeCloseTo(base, 6);
      expect(busStop.ambienceGain.gain.evaluateAt(8.2)).toBeCloseTo(base, 6);
      expect(busStop.ambienceGain.gain.evaluateAt(8.215)).toBeCloseTo(base, 6);
      audioStop.dispose();
    },
  );

  it('isolates a throwing delayed SFX onended setter during setReducedStimulus(true) so remaining delayed voices and duck pruning still complete (R9 #3)', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(audio.unlock()).toBe(true);
    const { ambienceGain } = mockCtx.getBusNodes();
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    // Schedule two delayed (> 0.08s cutoff) SFX voices so setReducedStimulus(true) cancels both
    const v1OscStart = mockCtx.oscillators.length;
    expect(audio.playCue('boss-gong', { delaySec: 0.3 })).toBe(true);
    const v1Oscs = mockCtx.oscillators.slice(v1OscStart);
    const hostileOsc = requireDefined(v1Oscs[0], 'first delayed SFX oscillator');

    const v2OscStart = mockCtx.oscillators.length;
    expect(audio.playCue('bind-cast', { delaySec: 0.4 })).toBe(true);
    const v2Oscs = mockCtx.oscillators.slice(v2OscStart);

    Object.defineProperty(hostileOsc, 'onended', {
      configurable: true,
      get: () => null,
      set: () => {
        throw new Error('Injected hostile delayed SFX onended setter fault');
      },
    });

    expect(() => audio.setReducedStimulus(true)).not.toThrow();

    for (const osc of [...v1Oscs.slice(1), ...v2Oscs]) {
      expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
      expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(osc.activeConnections.size).toBe(0);
    }
    expect(hostileOsc.immediateStopCount).toBeGreaterThanOrEqual(1);
    expect(hostileOsc.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(hostileOsc.activeConnections.size).toBe(0);

    // Delayed boss-gong future duck at t=2.5 must have been pruned cleanly to base
    expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base, 6);
    expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 6);

    const internals = audio as unknown as {
      readonly activeVoices: ReadonlySet<unknown>;
      readonly ambienceDuckKnots: readonly unknown[];
    };
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.ambienceDuckKnots).toHaveLength(0);

    audio.dispose();
  });

  it.each([false, true])(
    'preserves the index-0 immediate duck anchor when queueing 40+ staggered future ducks exceeding 128 knots (omitCancelAndHold=%s) (R10 #2)',
    (omitCancelAndHold) => {
      const mockCtx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({
        createContext: () => mockCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain } = mockCtx.getBusNodes();
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      const internals = audio as unknown as {
        readonly ambienceDuckKnots: ReadonlyArray<{
          readonly time: number;
          readonly value: number;
          readonly kind: 'set' | 'linear';
        }>;
        duckAmbience(now: number, duckRatio?: number): boolean;
        evaluateTrackedDuckState(timeSec: number, base: number): { readonly gain: number };
      };

      // Active immediate duck at t = 0 ([0.0 -> 0.2 @ 0.125 -> 1.0 @ 0.25])
      expect(audio.playCue('boss-gong')).toBe(true);

      // Queue 45 staggered non-overlapping future ducks (> 128 raw knots):
      // Ducks 1..41 fit within 128 knots (42*3 = 126); ducks 42..45 exceed capacity and must be skipped on BOTH param & knots!
      for (let i = 1; i <= 45; i += 1) {
        expect(internals.duckAmbience(i * 1.5, 0.5)).toBe(i <= 41);
      }

      expect(internals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      expect(internals.ambienceDuckKnots[0]!.time).toBeLessThanOrEqual(1e-6);
      for (let i = 1; i < internals.ambienceDuckKnots.length; i += 1) {
        expect(internals.ambienceDuckKnots[i]!.time).toBeGreaterThanOrEqual(
          internals.ambienceDuckKnots[i - 1]!.time,
        );
      }
      const lastKnot = internals.ambienceDuckKnots[internals.ambienceDuckKnots.length - 1]!;
      expect(lastKnot.kind).toBe('linear');
      expect(lastKnot.value).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(0.2)).toBeCloseTo(base * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(1.0)).toBeCloseTo(base, 6);

      // Strict 1:1 hardware AudioParam vs ambienceDuckKnots tail parity (R11 A-1 [P1]):
      // Duck #41 at t=61.5 dips to 0.125, while capped ducks #42..#45 (63.0..67.5) MUST stay at base on BOTH param & knots!
      for (const probeSec of [61.7, 63.1, 63.2, 64.7, 67.7]) {
        expect(ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          internals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      expect(ambienceGain.gain.evaluateAt(61.7)).toBeCloseTo(base * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(63.2)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(64.7)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(67.7)).toBeCloseTo(base, 6);

      // Entering reducedStimulus must preserve the active immediate duck while pruning future ducks.
      audio.setReducedStimulus(true);
      expect(ambienceGain.gain.evaluateAt(0.2)).toBeCloseTo(base * 0.5, 6);
      expect(ambienceGain.gain.evaluateAt(1.0)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(1.7)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(3.2)).toBeCloseTo(base, 6);

      audio.dispose();
    },
  );

  it.each([false, true])(
    'keeps 1:1 AudioParam parity on trailingKnots truncation, non-desynced prune cap, and bounds truncated recovery to +0.8s (R11 A-1 [P1] + A-2 [P2], omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Inserting an earlier immediate duck at t=0.0 before 42 already-queued future ducks (t=1.5..63.0, 126 knots):
      //    total = 3 + 126 = 129 > 128 -> trailingKnots MUST be tail-capped BEFORE writing to param so hardware & knots match 1:1!
      const ctxTrail = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audioTrail = new NightcodexAudio({
        createContext: () => ctxTrail.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioTrail.unlock()).toBe(true);
      const busTrail = ctxTrail.getBusNodes();
      const trailInternals = audioTrail as unknown as {
        readonly ambienceDuckKnots: ReadonlyArray<{ time: number; value: number; kind: 'set' | 'linear' }>;
        duckAmbience(now: number, duckRatio?: number): boolean;
        evaluateTrackedDuckState(timeSec: number, baseGain: number): { readonly gain: number };
      };
      for (let i = 1; i <= 42; i += 1) {
        expect(trailInternals.duckAmbience(i * 1.5, 0.5)).toBe(true);
      }
      expect(trailInternals.ambienceDuckKnots).toHaveLength(126);
      // Now fire an immediate duck at t=0.0 (would be 129 knots uncapped)
      expect(audioTrail.playCue('boss-gong')).toBe(true);
      expect(trailInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      expect(busTrail.ambienceGain.gain.evaluateAt(0.2)).toBeCloseTo(base * 0.5, 6);
      expect(busTrail.ambienceGain.gain.evaluateAt(1.0)).toBeCloseTo(base, 6);
      // Hardware AudioParam and tracked knots MUST agree 1:1 across the truncated tail (63.1, 63.2, 64.0)
      for (const probeSec of [61.7, 63.0, 63.1, 63.2, 64.0]) {
        expect(busTrail.ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          trailInternals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      expect(busTrail.ambienceGain.gain.evaluateAt(63.2)).toBeCloseTo(base, 6);
      audioTrail.dispose();

      // 2. Part A-2 [P2]: capAmbienceDuckKnots on a trough at index 126 (t=61.7, value=0.125) with far-future last knot at t=100.0
      //    MUST recover cleanly in +0.8s (by t=62.5), NOT stretch into a 38.3-second duck ramp to t=100.0!
      const ctxBound = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioBound = new NightcodexAudio({
        createContext: () => ctxBound.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audioBound.unlock()).toBe(true);
      const busBound = ctxBound.getBusNodes();
      const boundInternals = audioBound as unknown as {
        ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
        ambienceGainDesynced: boolean;
        lastDuckCtxSec: number;
      };
      // Build 128 future knots ending with index 125 (after prepending anchor@10.0 => index 126) as a trough at t=61.7 (0.125),
      // followed by far-future knots out to t=100.0.
      for (let k = 0; k < 125; k += 1) {
        boundInternals.ambienceDuckKnots.push({
          time: 10.1 + k * 0.4,
          value: base * 0.5,
          kind: 'linear',
        });
      }
      boundInternals.ambienceDuckKnots.push(
        { time: 61.7, value: base * 0.5, kind: 'linear' }, // index 126 after anchor prepend
        { time: 99.2, value: base * 0.5, kind: 'linear' },
        { time: 100.0, value: base, kind: 'linear' },
      );
      boundInternals.lastDuckCtxSec = 10.0;
      boundInternals.ambienceGainDesynced = true;

      audioBound.setReducedStimulus(true);
      expect(boundInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      const finalKnot = boundInternals.ambienceDuckKnots[boundInternals.ambienceDuckKnots.length - 1]!;
      expect(finalKnot.kind).toBe('linear');
      expect(finalKnot.value).toBeCloseTo(base, 6);
      expect(finalKnot.time).toBeCloseTo(61.7 + 0.8, 6); // 62.5s, NOT 100.0s!
      expect(busBound.ambienceGain.gain.evaluateAt(62.5)).toBeCloseTo(base, 6);
      audioBound.dispose();

      // 3. Non-desynced pruneFutureScheduledStateAfter when >= 127 kept knots precede effectivePruneSec:
      //    AudioParam & ambienceDuckKnots MUST stay <= 128 and 1:1 identical!
      const ctxPrune = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audioPrune = new NightcodexAudio({
        createContext: () => ctxPrune.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioPrune.unlock()).toBe(true);
      const busPrune = ctxPrune.getBusNodes();
      const pruneInternals = audioPrune as unknown as {
        ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
        recentDeepDuckTimesSec: number[];
        recentDeepDuckRatios: number[];
        lastDuckCtxSec: number;
        evaluateTrackedDuckState(timeSec: number, baseGain: number): { readonly gain: number };
      };
      // Populate 127 knots at t=0.0..0.63 (strictly before effectivePruneSec=0.80) + 1 future knot at t=0.80..1.80
      busPrune.ambienceGain.gain.setValueAtTime(base, 0.0);
      pruneInternals.ambienceDuckKnots.push({ time: 0.0, value: base, kind: 'set' });
      for (let k = 1; k < 127; k += 1) {
        const kt = k * 0.005;
        const val = k % 2 === 1 ? base * 0.5 : base * 0.6;
        busPrune.ambienceGain.gain.linearRampToValueAtTime(val, kt);
        pruneInternals.ambienceDuckKnots.push({ time: kt, value: val, kind: 'linear' });
      }
      busPrune.ambienceGain.gain.linearRampToValueAtTime(base * 0.5, 0.8);
      busPrune.ambienceGain.gain.linearRampToValueAtTime(base, 1.8);
      pruneInternals.ambienceDuckKnots.push(
        { time: 0.8, value: base * 0.5, kind: 'linear' },
        { time: 1.8, value: base, kind: 'linear' },
      );
      pruneInternals.recentDeepDuckTimesSec.push(0.0, 0.8);
      pruneInternals.recentDeepDuckRatios.push(0.5, 0.5);
      pruneInternals.lastDuckCtxSec = 0.0;

      audioPrune.setReducedStimulus(true);
      expect(pruneInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      for (const probeSec of [0.625, 0.63, 0.8, 1.2, 1.8]) {
        expect(busPrune.ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          pruneInternals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      audioPrune.dispose();
    },
  );

  it('rolls back activeVoices and ambienceVoices when source.onended setter throws during trackVoice on SFX cues and ambience guqin harmonics (R10 #3)', () => {
    vi.useFakeTimers();
    try {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const internals = audio as unknown as {
        readonly activeVoices: ReadonlySet<unknown>;
        readonly ambienceVoices: ReadonlySet<unknown>;
      };

      const origCreateOscillator = mockCtx.createOscillator.bind(mockCtx);
      let throwOnNthOsc = -1;
      let createdOscIndex = 0;
      mockCtx.createOscillator = (): MockOscillatorNode => {
        const osc = origCreateOscillator();
        createdOscIndex += 1;
        if (createdOscIndex === throwOnNthOsc) {
          Object.defineProperty(osc, 'onended', {
            configurable: true,
            get: () => null,
            set: () => {
              throw new Error('Injected trackVoice onended setter fault');
            },
          });
        }
        return osc;
      };

      // (a) SFX cue (`boss-gong`, 5 oscillators): throw on 2nd oscillator's `onended` setter
      // so 1st oscillator already wired `onended` and must also be rolled back cleanly.
      const sfxOscStart = mockCtx.oscillators.length;
      const sfxGainStart = mockCtx.gains.length;
      const sfxFilterStart = mockCtx.biquadFilters.length;
      createdOscIndex = 0;
      throwOnNthOsc = 2;
      expect(audio.playCue('boss-gong')).toBe(false);

      const failedSfxOscs = mockCtx.oscillators.slice(sfxOscStart);
      const failedSfxGains = mockCtx.gains.slice(sfxGainStart);
      const failedSfxFilters = mockCtx.biquadFilters.slice(sfxFilterStart);
      expect(failedSfxOscs.length).toBeGreaterThanOrEqual(2);
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.ambienceVoices.size).toBe(0);
      for (const osc of failedSfxOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(osc.activeConnections.size).toBe(0);
      }
      expect(failedSfxOscs[0]!.onended).toBeNull();
      for (const node of [...failedSfxGains, ...failedSfxFilters]) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Subsequent valid SFX cue works cleanly and cleans up onended
      throwOnNthOsc = -1;
      const validSfxOscStart = mockCtx.oscillators.length;
      expect(audio.playCue('boss-gong')).toBe(true);
      expect(internals.activeVoices.size).toBe(1);
      for (const osc of mockCtx.oscillators.slice(validSfxOscStart)) {
        osc.onended?.call(osc as unknown as AudioScheduledSourceNode, new Event('ended'));
      }
      expect(internals.activeVoices.size).toBe(0);

      // (b) Ambience guqin harmonic via startAmbience('normal') + vi.advanceTimersToNextTimer()
      expect(audio.startAmbience('normal')).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      const guqinOscStart = mockCtx.oscillators.length;
      const guqinGainStart = mockCtx.gains.length;
      const guqinFilterStart = mockCtx.biquadFilters.length;
      createdOscIndex = 0;
      throwOnNthOsc = 2;
      expect(() => vi.advanceTimersToNextTimer()).not.toThrow();

      const failedGuqinOscs = mockCtx.oscillators.slice(guqinOscStart);
      const failedGuqinGains = mockCtx.gains.slice(guqinGainStart);
      const failedGuqinFilters = mockCtx.biquadFilters.slice(guqinFilterStart);
      expect(failedGuqinOscs).toHaveLength(2);
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.ambienceVoices.size).toBe(0);
      for (const osc of failedGuqinOscs) {
        expect(osc.immediateStopCount).toBeGreaterThanOrEqual(1);
        expect(osc.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(osc.activeConnections.size).toBe(0);
      }
      expect(failedGuqinOscs[0]!.onended).toBeNull();
      for (const node of [...failedGuqinGains, ...failedGuqinFilters]) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Ambient harmonic timer loop continues and next valid guqin harmonic succeeds cleanly
      expect(vi.getTimerCount()).toBe(1);
      throwOnNthOsc = -1;
      const validGuqinOscStart = mockCtx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const validGuqinOscs = mockCtx.oscillators.slice(validGuqinOscStart);
      expect(validGuqinOscs).toHaveLength(2);
      expect(internals.activeVoices.size).toBe(1);
      expect(internals.ambienceVoices.size).toBe(1);
      for (const osc of validGuqinOscs) {
        expect(osc.onended).not.toBeNull();
        expect(osc.activeConnections.size).toBeGreaterThan(0);
      }

      audio.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])(
    'cancels scheduled ambience ducks on setMuted(true) and retries on same-value setMuted(true) after transient ambienceGain fault without phantom dips on unmute (omitCancelAndHold=%s) (R10 #4b)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Normal mute -> unmute clears future deep duck cleanly
      const ctx = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { ambienceGain, masterGain } = ctx.getBusNodes();
      const internals = audio as unknown as {
        readonly ambienceDuckKnots: readonly unknown[];
        readonly ambienceGainDesynced: boolean;
      };

      expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
      expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

      ctx.advanceTime(0.1); // t = 10.1
      audio.setMuted(true);
      expect(internals.ambienceDuckKnots).toHaveLength(0);
      expect(internals.ambienceGainDesynced).toBe(false);
      expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

      // Unmute at t = 10.5 -> must NOT suffer a phantom 35% dip at t = 10.8
      ctx.advanceTime(0.4); // t = 10.5
      audio.setMuted(false);
      expect(masterGain.gain.evaluateAt(10.515)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);
      expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      audio.dispose();

      // 2. Transient ambienceGain fault during setMuted(true) -> same-value setMuted(true) retry recovers cleanly
      const ctxFault = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 10.0,
        omitCancelAndHold,
      });
      const audioFault = new NightcodexAudio({ createContext: () => ctxFault.asAudioContext() });
      expect(audioFault.unlock()).toBe(true);
      const busFault = ctxFault.getBusNodes();
      const internalsFault = audioFault as unknown as {
        readonly ambienceDuckKnots: readonly unknown[];
        readonly ambienceGainDesynced: boolean;
      };

      expect(audioFault.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
      expect(busFault.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

      ctxFault.advanceTime(0.1); // t = 10.1
      const origCancelAndHold = busFault.ambienceGain.gain.cancelAndHoldAtTime;
      const origCancelScheduled = busFault.ambienceGain.gain.cancelScheduledValues.bind(
        busFault.ambienceGain.gain,
      );
      if (origCancelAndHold !== undefined) {
        busFault.ambienceGain.gain.cancelAndHoldAtTime = () => {
          throw new Error('Injected transient ambienceGain cancelAndHold fault');
        };
      }
      busFault.ambienceGain.gain.cancelScheduledValues = () => {
        throw new Error('Injected transient ambienceGain cancelScheduledValues fault');
      };

      expect(() => audioFault.setMuted(true)).not.toThrow();
      expect(internalsFault.ambienceGainDesynced).toBe(true);
      // Hardware AudioParam still has the orphaned deep duck dip before retry
      expect(busFault.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

      // Clear transient fault and retry exact same setMuted(true) at t = 10.2
      if (origCancelAndHold !== undefined) {
        busFault.ambienceGain.gain.cancelAndHoldAtTime = origCancelAndHold;
      }
      busFault.ambienceGain.gain.cancelScheduledValues = origCancelScheduled;
      ctxFault.advanceTime(0.1); // t = 10.2
      audioFault.setMuted(true);
      expect(internalsFault.ambienceGainDesynced).toBe(false);
      expect(internalsFault.ambienceDuckKnots).toHaveLength(0);
      expect(busFault.ambienceGain.gain.evaluateAt(10.215)).toBeCloseTo(base, 6);
      expect(busFault.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);

      // Unmute at t = 10.5 -> zero phantom dip at t = 10.8
      ctxFault.advanceTime(0.3); // t = 10.5
      audioFault.setMuted(false);
      expect(busFault.ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
      audioFault.dispose();
    },
  );

  it.each([false, true])(
    'recovers ambienceGainDesynced when unmuting or restoring master/SFX volume after a transient ambienceGain fault, including safe retry after ctx.currentTime throw (omitCancelAndHold=%s) (R13 #3)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      const injectAmbienceGainFault = (
        param: MockAudioParam,
      ): (() => void) => {
        const origCancelAndHold = param.cancelAndHoldAtTime;
        const origCancelScheduled = param.cancelScheduledValues.bind(param);
        if (origCancelAndHold !== undefined) {
          param.cancelAndHoldAtTime = () => {
            throw new Error('Injected transient ambienceGain cancelAndHold fault');
          };
        }
        param.cancelScheduledValues = () => {
          throw new Error('Injected transient ambienceGain cancelScheduledValues fault');
        };
        return () => {
          if (origCancelAndHold !== undefined) {
            param.cancelAndHoldAtTime = origCancelAndHold;
          }
          param.cancelScheduledValues = origCancelScheduled;
        };
      };

      const runToggleBackPath = (mode: 'mute' | 'master' | 'sfx'): void => {
        const ctx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const { ambienceGain, masterGain, sfxGain } = ctx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
        };

        // Schedule delayed deep duck at t = 10.6 -> trough 0.35 * base at t = 10.8 -> recover at t = 11.6
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        // Inject 1-shot fault on ambienceGain.gain and silence via mute / master=0 / sfx=0
        ctx.advanceTime(0.1); // t = 10.1
        const restoreParam = injectAmbienceGainFault(ambienceGain.gain);
        if (mode === 'mute') {
          expect(() => audio.setMuted(true)).not.toThrow();
        } else if (mode === 'master') {
          expect(() => audio.setMasterVolume(0)).not.toThrow();
        } else {
          expect(() => audio.setSfxVolume(0)).not.toThrow();
        }
        restoreParam();

        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.ambienceGainDesynced).toBe(true);
        // Hardware still has the orphaned future deep duck before toggle-back recovery
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        // Clear fault and toggle back / restore volume at t = 10.4 -> must recover cleanly with zero phantom dip at t = 10.8
        ctx.advanceTime(0.3); // t = 10.4
        if (mode === 'mute') {
          audio.setMuted(false);
          expect(masterGain.gain.evaluateAt(10.415)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);
        } else if (mode === 'master') {
          audio.setMasterVolume(0.5);
          expect(masterGain.gain.evaluateAt(10.415)).toBeCloseTo(0.5, 6);
        } else {
          audio.setSfxVolume(0.5);
          expect(sfxGain.gain.evaluateAt(10.415)).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx * 0.5, 6);
        }

        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(ambienceGain.gain.evaluateAt(10.415)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);

        audio.dispose();
      };

      runToggleBackPath('mute');
      runToggleBackPath('master');
      runToggleBackPath('sfx');

      // 4. Safe no-throw if ctx.currentTime throws during recovery (both change branch and same-value early-return branch),
      //    keeping ambienceGainDesynced = true and recovering on the next non-throwing call.
      for (const mode of ['mute', 'master', 'sfx'] as const) {
        const ctxClock = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audioClock = new NightcodexAudio({
          createContext: () => ctxClock.asAudioContext(),
        });
        expect(audioClock.unlock()).toBe(true);
        const { ambienceGain } = ctxClock.getBusNodes();
        const internals = audioClock as unknown as {
          readonly ambienceGainDesynced: boolean;
        };

        expect(audioClock.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        ctxClock.advanceTime(0.1); // t = 10.1
        const restoreParam = injectAmbienceGainFault(ambienceGain.gain);
        if (mode === 'mute') {
          audioClock.setMuted(true);
        } else if (mode === 'master') {
          audioClock.setMasterVolume(0);
        } else {
          audioClock.setSfxVolume(0);
        }
        restoreParam();
        expect(internals.ambienceGainDesynced).toBe(true);

        // Allow read #1 (applyMasterGain/applySfxGain) to succeed so bus gain syncs, then throw on read #2
        // (resyncDesyncedAmbienceGainSafe) and also on read #3 (same-value early-return retry).
        let storedTime = 10.2;
        let readCount = 0;
        Object.defineProperty(ctxClock, 'currentTime', {
          configurable: true,
          get: () => {
            readCount += 1;
            if (readCount === 2 || readCount === 3) {
              throw new Error('Injected ctx.currentTime fault during ambience resync');
            }
            return storedTime;
          },
          set: (val: number) => {
            storedTime = val;
          },
        });

        const restoreToggle = (): void => {
          if (mode === 'mute') {
            audioClock.setMuted(false);
          } else if (mode === 'master') {
            audioClock.setMasterVolume(0.5);
          } else {
            audioClock.setSfxVolume(0.5);
          }
        };

        // Call 1 (state-change path): resync catches ctx.currentTime throw (read #2) cleanly; flag stays true
        expect(() => restoreToggle()).not.toThrow();
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        // Call 2 (same-value early-return path): resync catches ctx.currentTime throw (read #3) cleanly; flag stays true
        storedTime = 10.3;
        expect(() => restoreToggle()).not.toThrow();
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        // Call 3 (same-value early-return path, non-throwing read #4): recovers cleanly!
        storedTime = 10.4;
        expect(() => restoreToggle()).not.toThrow();
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.415)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);

        audioClock.dispose();
      }
    },
  );

  it.each([false, true])(
    'maintains 1:1 AudioParam vs tracked-knot parity on non-desynced pruneFutureScheduledStateAfter when knot #126 is a set knot, duplicates #125 timestamp, or cuts a flat plateau before a future set (omitCancelAndHold=%s) (R13 #4)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Knot #126 is a `'set'` knot at t = 0.630 (`setValueAtTime(base, 0.630)`) after knot #125 at (0.625, base * 0.5)
      //    plus a future duck at 0.80..1.80. Under W3C §1.13.3, `'set'` at pruneCutoffSec is cancelled and NOT held,
      //    so BOTH hardware AudioParam and ambienceDuckKnots must hold pre-step `base * 0.5` through 0.630 and recover smoothly to `base` at 1.075.
      const ctxSet = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audioSet = new NightcodexAudio({
        createContext: () => ctxSet.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioSet.unlock()).toBe(true);
      const busSet = ctxSet.getBusNodes();
      const setInternals = audioSet as unknown as {
        ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
        recentDeepDuckTimesSec: number[];
        recentDeepDuckRatios: number[];
        lastDuckCtxSec: number;
        evaluateTrackedDuckState(timeSec: number, baseGain: number): { readonly gain: number };
      };

      busSet.ambienceGain.gain.setValueAtTime(base, 0.0);
      setInternals.ambienceDuckKnots.push({ time: 0.0, value: base, kind: 'set' });
      for (let k = 1; k < 126; k += 1) {
        const kt = k * 0.005;
        const val = k % 2 === 1 ? base * 0.5 : base * 0.6;
        busSet.ambienceGain.gain.linearRampToValueAtTime(val, kt);
        setInternals.ambienceDuckKnots.push({ time: kt, value: val, kind: 'linear' });
      }
      // Knot #125 is (0.625, base * 0.5, 'linear'); knot #126 is (0.630, base, 'set')
      busSet.ambienceGain.gain.setValueAtTime(base, 0.63);
      setInternals.ambienceDuckKnots.push({ time: 0.63, value: base, kind: 'set' });
      // Future duck at 0.80..1.80
      busSet.ambienceGain.gain.linearRampToValueAtTime(base * 0.5, 0.8);
      busSet.ambienceGain.gain.linearRampToValueAtTime(base, 1.8);
      setInternals.ambienceDuckKnots.push(
        { time: 0.8, value: base * 0.5, kind: 'linear' },
        { time: 1.8, value: base, kind: 'linear' },
      );
      setInternals.recentDeepDuckTimesSec.push(0.0, 0.8);
      setInternals.recentDeepDuckRatios.push(0.5, 0.5);
      setInternals.lastDuckCtxSec = 0.0;

      audioSet.setReducedStimulus(true);
      expect(setInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      // Pre-step value held cleanly across [0.625, 0.630] (cancelled `'set'` at 0.630 MUST NOT jump to base!)
      expect(busSet.ambienceGain.gain.evaluateAt(0.6275)).toBeCloseTo(base * 0.5, 6);
      expect(busSet.ambienceGain.gain.evaluateAt(0.63)).toBeCloseTo(base * 0.5, 6);
      expect(busSet.ambienceGain.gain.evaluateAt(1.075)).toBeCloseTo(base, 6);
      for (const probeSec of [0.625, 0.6275, 0.63, 0.7, 0.85, 1.075, 1.2, 1.8]) {
        expect(busSet.ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          setInternals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      audioSet.dispose();

      // 2. Duplicate timestamp at knot #125 (linear 0.5 * base) & knot #126 (set base) at t = 0.625:
      //    `keptBeforePrune` must pop #125 at pruneCutoffSec, hold linear #125's value (0.5 * base),
      //    never emit duplicate-time knots, and maintain 1:1 parity across both engines.
      const ctxDup = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audioDup = new NightcodexAudio({
        createContext: () => ctxDup.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioDup.unlock()).toBe(true);
      const busDup = ctxDup.getBusNodes();
      const dupInternals = audioDup as unknown as {
        ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
        recentDeepDuckTimesSec: number[];
        recentDeepDuckRatios: number[];
        lastDuckCtxSec: number;
        evaluateTrackedDuckState(timeSec: number, baseGain: number): { readonly gain: number };
      };

      busDup.ambienceGain.gain.setValueAtTime(base, 0.0);
      dupInternals.ambienceDuckKnots.push({ time: 0.0, value: base, kind: 'set' });
      for (let k = 1; k < 125; k += 1) {
        const kt = k * 0.005;
        const val = k % 2 === 1 ? base * 0.5 : base * 0.6;
        busDup.ambienceGain.gain.linearRampToValueAtTime(val, kt);
        dupInternals.ambienceDuckKnots.push({ time: kt, value: val, kind: 'linear' });
      }
      // Knot #124 = (0.620, base * 0.6); knot #125 = (0.625, base * 0.5, 'linear'); knot #126 = (0.625, base, 'set')
      busDup.ambienceGain.gain.linearRampToValueAtTime(base * 0.5, 0.625);
      busDup.ambienceGain.gain.setValueAtTime(base, 0.625);
      dupInternals.ambienceDuckKnots.push(
        { time: 0.625, value: base * 0.5, kind: 'linear' },
        { time: 0.625, value: base, kind: 'set' },
      );
      busDup.ambienceGain.gain.linearRampToValueAtTime(base * 0.5, 0.8);
      busDup.ambienceGain.gain.linearRampToValueAtTime(base, 1.8);
      dupInternals.ambienceDuckKnots.push(
        { time: 0.8, value: base * 0.5, kind: 'linear' },
        { time: 1.8, value: base, kind: 'linear' },
      );
      dupInternals.recentDeepDuckTimesSec.push(0.0, 0.8);
      dupInternals.recentDeepDuckRatios.push(0.5, 0.5);
      dupInternals.lastDuckCtxSec = 0.0;

      audioDup.setReducedStimulus(true);
      expect(dupInternals.ambienceDuckKnots.length).toBeLessThanOrEqual(128);
      // No duplicate timestamp at pruneCutoffSec (0.625)
      const knotsAtCutoff = dupInternals.ambienceDuckKnots.filter(
        (k) => Math.abs(k.time - 0.625) <= 1e-6,
      );
      expect(knotsAtCutoff).toHaveLength(1);
      expect(knotsAtCutoff[0]!.value).toBeCloseTo(base * 0.5, 6);
      // Ramp from #124 (0.620, 0.6*base) -> #125 (0.625, 0.5*base) stays intact at midpoint 0.6225 (0.55*base)
      expect(busDup.ambienceGain.gain.evaluateAt(0.6225)).toBeCloseTo(base * 0.55, 6);
      expect(busDup.ambienceGain.gain.evaluateAt(0.625)).toBeCloseTo(base * 0.5, 6);
      for (const probeSec of [0.62, 0.6225, 0.625, 0.7, 0.85, 1.07, 1.2, 1.8]) {
        expect(busDup.ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          dupInternals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      audioDup.dispose();

      // 3. Flat plateau before a future `'set'` (no spanning linear ramp across pruneCutoffSec = 0.6):
      //    On Chrome, `cancelAndHoldAtTime(0.6)` leaves no anchor at 0.6, so explicit anchoring is required
      //    to prevent `linearRampParam(base, recoverEndSec)` from ramping prematurely starting at t = 0.2.
      const ctxFlat = new MockAudioContext({
        initialState: 'running',
        initialTimeSec: 0.0,
        omitCancelAndHold,
      });
      const audioFlat = new NightcodexAudio({
        createContext: () => ctxFlat.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audioFlat.unlock()).toBe(true);
      const busFlat = ctxFlat.getBusNodes();
      const flatInternals = audioFlat as unknown as {
        ambienceDuckKnots: Array<{ time: number; value: number; kind: 'set' | 'linear' }>;
        recentDeepDuckTimesSec: number[];
        recentDeepDuckRatios: number[];
        lastDuckCtxSec: number;
        evaluateTrackedDuckState(timeSec: number, baseGain: number): { readonly gain: number };
      };

      busFlat.ambienceGain.gain.setValueAtTime(base, 0.0);
      busFlat.ambienceGain.gain.linearRampToValueAtTime(base * 0.5, 0.2);
      busFlat.ambienceGain.gain.setValueAtTime(base, 1.0);
      flatInternals.ambienceDuckKnots.push(
        { time: 0.0, value: base, kind: 'set' },
        { time: 0.2, value: base * 0.5, kind: 'linear' },
        { time: 1.0, value: base, kind: 'set' },
      );
      flatInternals.recentDeepDuckTimesSec.push(0.0, 0.6);
      flatInternals.recentDeepDuckRatios.push(0.5, 0.5);
      flatInternals.lastDuckCtxSec = 0.0;

      audioFlat.setReducedStimulus(true);
      expect(busFlat.ambienceGain.gain.evaluateAt(0.4)).toBeCloseTo(base * 0.5, 6);
      expect(busFlat.ambienceGain.gain.evaluateAt(0.6)).toBeCloseTo(base * 0.5, 6);
      expect(busFlat.ambienceGain.gain.evaluateAt(0.65)).toBeCloseTo(base, 6);
      for (const probeSec of [0.2, 0.4, 0.6, 0.625, 0.65, 1.0]) {
        expect(busFlat.ambienceGain.gain.evaluateAt(probeSec)).toBeCloseTo(
          flatInternals.evaluateTrackedDuckState(probeSec, base).gain,
          6,
        );
      }
      audioFlat.dispose();
    },
  );

  it.each([false, true])(
    'recovers ambienceGainDesynced on setBackgroundSuspended(false)/retry and cancels uncancelled ducks on cross-flag mute/masterVolume masterGain recovery (omitCancelAndHold=%s) (R14-T1 P1/P2)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. setBackgroundSuspended(true) transient ambienceGain fault -> setBackgroundSuspended(false) clears desync & orphaned dip
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as { ambienceGainDesynced: boolean };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        mockCtx.currentTime = 10.1;
        const origCancelHold = ambienceGain.gain.cancelAndHoldAtTime;
        const origCancelSched = ambienceGain.gain.cancelScheduledValues;
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('transient bg-suspend fault');
          };
        } else {
          ambienceGain.gain.cancelScheduledValues = () => {
            throw new Error('transient bg-suspend fault');
          };
        }
        expect(audio.setBackgroundSuspended(true)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = origCancelHold;
        } else {
          ambienceGain.gain.cancelScheduledValues = origCancelSched;
        }
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        mockCtx.currentTime = 10.2;
        expect(audio.setBackgroundSuspended(false)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.215)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }

      // 2. setBackgroundSuspended(false) ctx.currentTime throw + same-value retry recovery,
      //    plus same-value setBackgroundSuspended(true) retry recovery when already suspended
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as { ambienceGainDesynced: boolean };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        mockCtx.currentTime = 10.1;
        const origCancelHold = ambienceGain.gain.cancelAndHoldAtTime;
        const origCancelSched = ambienceGain.gain.cancelScheduledValues;
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('transient bg-suspend fault 2');
          };
        } else {
          ambienceGain.gain.cancelScheduledValues = () => {
            throw new Error('transient bg-suspend fault 2');
          };
        }
        expect(audio.setBackgroundSuspended(true)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = origCancelHold;
        } else {
          ambienceGain.gain.cancelScheduledValues = origCancelSched;
        }

        // Same-value retry while suspended clears desync & orphaned dip
        mockCtx.currentTime = 10.15;
        expect(audio.setBackgroundSuspended(true)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);

        // Now test resume with throwing currentTime on state-change and first retry, then clean second retry
        expect(audio.setBackgroundSuspended(false)).toBe(true);
        mockCtx.currentTime = 20.0;
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(ambienceGain.gain.evaluateAt(20.8)).toBeCloseTo(base * 0.35, 6);
        mockCtx.currentTime = 20.1;
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('transient bg-suspend fault 3');
          };
        } else {
          ambienceGain.gain.cancelScheduledValues = () => {
            throw new Error('transient bg-suspend fault 3');
          };
        }
        expect(audio.setBackgroundSuspended(true)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        if (origCancelHold) {
          ambienceGain.gain.cancelAndHoldAtTime = origCancelHold;
        } else {
          ambienceGain.gain.cancelScheduledValues = origCancelSched;
        }

        let storedTime = 20.2;
        let failClockReads = true;
        Object.defineProperty(mockCtx, 'currentTime', {
          configurable: true,
          get: () => {
            if (failClockReads) {
              throw new Error('transient clock fault on resume');
            }
            return storedTime;
          },
        });
        expect(() => audio.setBackgroundSuspended(false)).not.toThrow();
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(ambienceGain.gain.evaluateAt(20.8)).toBeCloseTo(base * 0.35, 6);

        storedTime = 20.3;
        failClockReads = false;
        expect(audio.setBackgroundSuspended(false)).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(20.315)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(20.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }

      // 3. Cross-flag masterGainDesynced recovery (genuine public fault seam, zero private field mutation):
      //    (a) setMuted(true) faults on masterGain -> setMasterVolume(0.5) recovers masterGain while STILL muted
      //        must cancel uncancelled ducks instead of replaying them!
      //    (b) setMasterVolume(0) faults on masterGain -> setMuted(false) recovers masterGain while masterVolume === 0
      //        must cancel uncancelled ducks instead of replaying them!
      for (const variant of ['muted-then-master', 'master-zero-then-unmute'] as const) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { masterGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly masterGainDesynced: boolean;
          readonly ambienceGainDesynced: boolean;
          readonly ambienceDuckKnots: readonly unknown[];
        };

        // Schedule a future deep duck while audible, then trigger a genuine 1-shot ambienceGain fault
        // via an overlapping ducking SFX so ambienceGainDesynced becomes true with live future knots.
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        mockCtx.currentTime = 10.05;
        const origAmbLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        let ambFaulted = false;
        ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
          if (!ambFaulted) {
            ambFaulted = true;
            throw new Error('Injected 1-shot overlapping duck ambienceGain fault');
          }
          return origAmbLin(val, t);
        };
        expect(audio.playDefeatStinger({ delaySec: 0.25 })).toBe(true);
        ambienceGain.gain.linearRampToValueAtTime = origAmbLin;
        expect(ambFaulted).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        mockCtx.currentTime = 10.1;
        const origMasterCancelHold = masterGain.gain.cancelAndHoldAtTime;
        const origMasterCancelSched = masterGain.gain.cancelScheduledValues.bind(masterGain.gain);
        let masterFaulted = false;
        if (origMasterCancelHold !== undefined) {
          masterGain.gain.cancelAndHoldAtTime = (t: number) => {
            if (!masterFaulted) {
              masterFaulted = true;
              throw new Error('transient master fault');
            }
            return origMasterCancelHold.call(masterGain.gain, t);
          };
        } else {
          masterGain.gain.cancelScheduledValues = (t: number) => {
            if (!masterFaulted) {
              masterFaulted = true;
              throw new Error('transient master fault');
            }
            return origMasterCancelSched(t);
          };
        }

        if (variant === 'muted-then-master') {
          audio.setMuted(true);
        } else {
          audio.setMasterVolume(0);
        }
        if (origMasterCancelHold !== undefined) {
          masterGain.gain.cancelAndHoldAtTime = origMasterCancelHold;
        } else {
          masterGain.gain.cancelScheduledValues = origMasterCancelSched;
        }
        expect(masterFaulted).toBe(true);
        expect(internals.masterGainDesynced).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        mockCtx.currentTime = 10.2;
        if (variant === 'muted-then-master') {
          audio.setMasterVolume(0.5);
        } else {
          audio.setMuted(false);
        }
        expect(internals.masterGainDesynced).toBe(false);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.ambienceDuckKnots.length).toBe(0);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'cancels future and immediate ambience ducks instead of replaying them when sfxVolume === 0 (sfxGain fault) and another setter runs (omitCancelAndHold=%s) (R15 #1/#7a)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      const runSfxZeroCase = (
        setterKind:
          | 'setMuted-false'
          | 'setMasterVolume-0.5'
          | 'setBackgroundSuspended-false'
          | 'setReducedStimulus-same-false'
          | 'setReducedStimulus-true-to-false'
          | 'setReducedStimulus-false-to-true-immediate',
      ): void => {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const initialReduced = setterKind === 'setReducedStimulus-true-to-false';
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly sfxGainDesynced: boolean;
          readonly ambienceGainDesynced: boolean;
          readonly ambienceDuckKnots: readonly unknown[];
        };

        if (setterKind === 'setReducedStimulus-false-to-true-immediate') {
          expect(audio.playCue('boss-gong')).toBe(true);
          expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base * 0.5, 6);
        } else {
          expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
          expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);
        }
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Trigger genuine 1-shot ambienceGain fault during an overlapping ducking SFX
        mockCtx.currentTime = 10.05;
        const origAmbLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        let ambFaulted = false;
        ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
          if (!ambFaulted) {
            ambFaulted = true;
            throw new Error('Injected 1-shot overlapping duck ambienceGain fault');
          }
          return origAmbLin(val, t);
        };
        if (setterKind === 'setReducedStimulus-false-to-true-immediate') {
          expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        } else {
          expect(audio.playDefeatStinger({ delaySec: 0.25 })).toBe(true);
        }
        ambienceGain.gain.linearRampToValueAtTime = origAmbLin;
        expect(ambFaulted).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Silence SFX with a genuine 1-shot sfxGain fault so ducks remain uncancelled
        mockCtx.currentTime = 10.1;
        const origSfxHold = sfxGain.gain.cancelAndHoldAtTime;
        const origSfxSched = sfxGain.gain.cancelScheduledValues.bind(sfxGain.gain);
        let sfxFaulted = false;
        if (origSfxHold !== undefined) {
          sfxGain.gain.cancelAndHoldAtTime = (t: number) => {
            if (!sfxFaulted) {
              sfxFaulted = true;
              throw new Error('Injected 1-shot sfxGain fault');
            }
            return origSfxHold.call(sfxGain.gain, t);
          };
        } else {
          sfxGain.gain.cancelScheduledValues = (t: number) => {
            if (!sfxFaulted) {
              sfxFaulted = true;
              throw new Error('Injected 1-shot sfxGain fault');
            }
            return origSfxSched(t);
          };
        }
        audio.setSfxVolume(0);
        if (origSfxHold !== undefined) {
          sfxGain.gain.cancelAndHoldAtTime = origSfxHold;
        } else {
          sfxGain.gain.cancelScheduledValues = origSfxSched;
        }
        expect(sfxFaulted).toBe(true);
        expect(audio.getSfxVolume()).toBe(0);
        expect(internals.sfxGainDesynced).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Calling another setter while sfxVolume === 0 MUST cancel ducks, never replay them
        mockCtx.currentTime = 10.12;
        if (setterKind === 'setMuted-false') {
          audio.setMuted(false);
        } else if (setterKind === 'setMasterVolume-0.5') {
          audio.setMasterVolume(0.5);
        } else if (setterKind === 'setBackgroundSuspended-false') {
          expect(audio.setBackgroundSuspended(false)).toBe(true);
        } else if (setterKind === 'setReducedStimulus-false-to-true-immediate') {
          audio.setReducedStimulus(true);
        } else {
          audio.setReducedStimulus(false);
        }

        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.2)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);
        audio.dispose();
      };

      runSfxZeroCase('setMuted-false');
      runSfxZeroCase('setMasterVolume-0.5');
      runSfxZeroCase('setBackgroundSuspended-false');
      runSfxZeroCase('setReducedStimulus-same-false');
      runSfxZeroCase('setReducedStimulus-true-to-false');
      runSfxZeroCase('setReducedStimulus-false-to-true-immediate');
    },
  );

  it.each([false, true])(
    'cancels future ambience ducks instead of replaying them when muted === true or masterVolume === 0 (masterGain fault) and setSfxVolume or setReducedStimulus runs (omitCancelAndHold=%s) (R15 #1/#7a)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      for (const silenceMode of ['muted', 'master-zero'] as const) {
        for (const setterKind of [
          'setSfxVolume-0.5',
          'setSfxVolume-1',
          'setReducedStimulus-same-false',
          'setReducedStimulus-true-to-false',
        ] as const) {
          const mockCtx = new MockAudioContext({
            initialState: 'running',
            initialTimeSec: 10.0,
            omitCancelAndHold,
          });
          const initialReduced = setterKind === 'setReducedStimulus-true-to-false';
          const audio = new NightcodexAudio({
            createContext: () => mockCtx.asAudioContext(),
            reducedStimulus: initialReduced,
          });
          expect(audio.unlock()).toBe(true);
          expect(audio.startAmbience('normal')).toBe(true);
          const { masterGain, ambienceGain } = mockCtx.getBusNodes();
          const internals = audio as unknown as {
            readonly masterGainDesynced: boolean;
            readonly ambienceGainDesynced: boolean;
            readonly ambienceDuckKnots: readonly unknown[];
          };

          // Schedule genuine future deep duck at 10.6..11.6, then desync ambienceGain via overlapping duck fault
          expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
          expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

          mockCtx.currentTime = 10.05;
          const origAmbLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
          let ambFaulted = false;
          ambienceGain.gain.linearRampToValueAtTime = (val: number, t: number) => {
            if (!ambFaulted) {
              ambFaulted = true;
              throw new Error('Injected 1-shot overlapping duck ambienceGain fault');
            }
            return origAmbLin(val, t);
          };
          expect(audio.playDefeatStinger({ delaySec: 0.25 })).toBe(true);
          ambienceGain.gain.linearRampToValueAtTime = origAmbLin;
          expect(ambFaulted).toBe(true);
          expect(internals.ambienceGainDesynced).toBe(true);
          expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

          // Silence master bus with a genuine 1-shot masterGain fault so ducks remain uncancelled
          mockCtx.currentTime = 10.1;
          const origMasterHold = masterGain.gain.cancelAndHoldAtTime;
          const origMasterSched = masterGain.gain.cancelScheduledValues.bind(masterGain.gain);
          let masterFaulted = false;
          if (origMasterHold !== undefined) {
            masterGain.gain.cancelAndHoldAtTime = (t: number) => {
              if (!masterFaulted) {
                masterFaulted = true;
                throw new Error('Injected 1-shot masterGain fault');
              }
              return origMasterHold.call(masterGain.gain, t);
            };
          } else {
            masterGain.gain.cancelScheduledValues = (t: number) => {
              if (!masterFaulted) {
                masterFaulted = true;
                throw new Error('Injected 1-shot masterGain fault');
              }
              return origMasterSched(t);
            };
          }
          if (silenceMode === 'muted') {
            audio.setMuted(true);
          } else {
            audio.setMasterVolume(0);
          }
          if (origMasterHold !== undefined) {
            masterGain.gain.cancelAndHoldAtTime = origMasterHold;
          } else {
            masterGain.gain.cancelScheduledValues = origMasterSched;
          }
          expect(masterFaulted).toBe(true);
          expect(internals.masterGainDesynced).toBe(true);
          expect(internals.ambienceGainDesynced).toBe(true);
          expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

          // Calling setSfxVolume or setReducedStimulus while muted / masterVolume === 0 MUST cancel ducks
          mockCtx.currentTime = 10.2;
          if (setterKind === 'setSfxVolume-0.5') {
            audio.setSfxVolume(0.5);
          } else if (setterKind === 'setSfxVolume-1') {
            audio.setSfxVolume(1);
          } else {
            audio.setReducedStimulus(false);
          }

          expect(internals.ambienceDuckKnots).toHaveLength(0);
          expect(internals.ambienceGainDesynced).toBe(false);
          expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
          expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);
          audio.dispose();
        }
      }
    },
  );

  it.each([false, true])(
    'cancels orphaned ambience ducks via duck-cancellation recovery when backgroundSuspended === true or resuming while sfxVolume === 0 (omitCancelAndHold=%s) (R15 #1/#7a)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      for (const setterKind of [
        'setMuted-false',
        'setMasterVolume-0.5',
        'setSfxVolume-0.5',
        'setReducedStimulus-same-false',
        'setReducedStimulus-true-to-false',
        'resume-while-sfx-zero',
      ] as const) {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const initialReduced = setterKind === 'setReducedStimulus-true-to-false';
        const audio = new NightcodexAudio({
          createContext: () => mockCtx.asAudioContext(),
          reducedStimulus: initialReduced,
        });
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceGainDesynced: boolean;
          readonly ambienceDuckKnots: readonly unknown[];
          readonly lastDuckCtxSec: number;
        };

        // Schedule genuine future deep duck at 10.6..11.6
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        // Background-suspend with a genuine 1-shot ambienceGain fault so orphaned hardware dip remains
        mockCtx.currentTime = 10.1;
        const origAmbHold = ambienceGain.gain.cancelAndHoldAtTime;
        const origAmbSched = ambienceGain.gain.cancelScheduledValues.bind(ambienceGain.gain);
        let ambFaulted = false;
        if (origAmbHold !== undefined) {
          ambienceGain.gain.cancelAndHoldAtTime = (t: number) => {
            if (!ambFaulted) {
              ambFaulted = true;
              throw new Error('Injected 1-shot bg-suspend ambienceGain fault');
            }
            return origAmbHold.call(ambienceGain.gain, t);
          };
        } else {
          ambienceGain.gain.cancelScheduledValues = (t: number) => {
            if (!ambFaulted) {
              ambFaulted = true;
              throw new Error('Injected 1-shot bg-suspend ambienceGain fault');
            }
            return origAmbSched(t);
          };
        }
        expect(audio.setBackgroundSuspended(true)).toBe(true);
        if (origAmbHold !== undefined) {
          ambienceGain.gain.cancelAndHoldAtTime = origAmbHold;
        } else {
          ambienceGain.gain.cancelScheduledValues = origAmbSched;
        }
        expect(ambFaulted).toBe(true);
        expect(audio.isBackgroundSuspended()).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.lastDuckCtxSec).toBe(0);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        if (setterKind === 'resume-while-sfx-zero') {
          mockCtx.currentTime = 10.15;
          const origSfxHold = sfxGain.gain.cancelAndHoldAtTime;
          const origSfxSched = sfxGain.gain.cancelScheduledValues.bind(sfxGain.gain);
          let sfxFaulted = false;
          if (origSfxHold !== undefined) {
            sfxGain.gain.cancelAndHoldAtTime = (t: number) => {
              if (!sfxFaulted) {
                sfxFaulted = true;
                throw new Error('Injected 1-shot sfxGain fault during suspend');
              }
              return origSfxHold.call(sfxGain.gain, t);
            };
          } else {
            sfxGain.gain.cancelScheduledValues = (t: number) => {
              if (!sfxFaulted) {
                sfxFaulted = true;
                throw new Error('Injected 1-shot sfxGain fault during suspend');
              }
              return origSfxSched(t);
            };
          }
          audio.setSfxVolume(0);
          if (origSfxHold !== undefined) {
            sfxGain.gain.cancelAndHoldAtTime = origSfxHold;
          } else {
            sfxGain.gain.cancelScheduledValues = origSfxSched;
          }
          expect(sfxFaulted).toBe(true);
          expect(internals.ambienceGainDesynced).toBe(true);
        }

        // Calling any setter while suspended (or resuming foreground while sfxVolume === 0)
        // MUST route through duck cancellation recovery (never duck-replay resync)
        mockCtx.currentTime = 10.2;
        if (setterKind === 'setMuted-false') {
          audio.setMuted(false);
        } else if (setterKind === 'setMasterVolume-0.5') {
          audio.setMasterVolume(0.5);
        } else if (setterKind === 'setSfxVolume-0.5') {
          audio.setSfxVolume(0.5);
        } else if (setterKind === 'resume-while-sfx-zero') {
          expect(audio.setBackgroundSuspended(false)).toBe(true);
        } else {
          audio.setReducedStimulus(false);
        }

        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.lastDuckCtxSec).toBe(0);
        expect(ambienceGain.gain.evaluateAt(10.215)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'cancels orphaned hardware duck/ramp on clock-regressed or clock-throwing setReducedStimulus(true) while !canSfxDuckAmbience() (omitCancelAndHold=%s) (R15-V P1/P2)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. P1 Scenario A: future deep duck + sfxVolume(0) fault on sfxGain -> clock regresses (10.0 -> 5.0)
      //    -> setReducedStimulus(true) MUST cancel hardware ambienceGain duck & reset lastDuckCtxSec!
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
          readonly lastDuckCtxSec: number;
        };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        mockCtx.currentTime = 10.1;
        const origSfxHold = sfxGain.gain.cancelAndHoldAtTime;
        const origSfxSched = sfxGain.gain.cancelScheduledValues;
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('1-shot sfxGain fault');
          };
        } else {
          sfxGain.gain.cancelScheduledValues = () => {
            throw new Error('1-shot sfxGain fault');
          };
        }
        audio.setSfxVolume(0);
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = origSfxHold;
        } else {
          sfxGain.gain.cancelScheduledValues = origSfxSched;
        }
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(internals.ambienceGainDesynced).toBe(false);

        // Regress clock (10.0 -> 5.0) and enter calm mode
        mockCtx.currentTime = 5.0;
        audio.setReducedStimulus(true);
        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.lastDuckCtxSec).toBe(0);
        expect(ambienceGain.gain.evaluateAt(5.015)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }

      // 2. P1 Scenario B: knots empty + active future ambienceVolumeRamp (t=10.1) + sfxVolume(0)
      //    -> clock regresses (10.1 -> 5.0) -> setReducedStimulus(true) MUST cancel future hardware ramp!
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.1,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
        };

        audio.setSfxVolume(0);
        audio.setAmbienceVolume(0.4); // schedules ramp at 10.1..10.115 to 0.10
        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base * 0.4, 6);

        mockCtx.currentTime = 5.0;
        audio.setReducedStimulus(true);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(5.015)).toBeCloseTo(base * 0.4, 6);
        expect(ambienceGain.gain.evaluateAt(10.115)).toBeCloseTo(base * 0.4, 6);
        audio.dispose();
      }

      // 3. P2: ctx.currentTime throws during setReducedStimulus(true) (false -> true) while !canSfxDuckAmbience()
      //    MUST clear duck queues and mark ambienceGainDesynced = true so subsequent volume restore cancels cleanly!
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
          readonly lastDuckCtxSec: number;
        };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        mockCtx.currentTime = 10.1;
        const origSfxHold = sfxGain.gain.cancelAndHoldAtTime;
        const origSfxSched = sfxGain.gain.cancelScheduledValues;
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('1-shot sfxGain fault');
          };
        } else {
          sfxGain.gain.cancelScheduledValues = () => {
            throw new Error('1-shot sfxGain fault');
          };
        }
        audio.setSfxVolume(0);
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = origSfxHold;
        } else {
          sfxGain.gain.cancelScheduledValues = origSfxSched;
        }
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Inject clock throw during false -> true setReducedStimulus(true)
        let storedTime = 10.2;
        let failClock = true;
        Object.defineProperty(mockCtx, 'currentTime', {
          configurable: true,
          get: () => {
            if (failClock) {
              throw new Error('transient clock throw in setReducedStimulus');
            }
            return storedTime;
          },
        });
        expect(() => audio.setReducedStimulus(true)).not.toThrow();
        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.lastDuckCtxSec).toBe(0);
        expect(internals.ambienceGainDesynced).toBe(true);

        // Once clock recovers and user restores sfxVolume(0.5), orphaned hardware dip MUST be wiped cleanly!
        failClock = false;
        storedTime = 10.3;
        audio.setSfxVolume(0.5);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(10.315)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'maintains syncDesyncedAmbienceForDuckEligibility parity on same-value setAmbienceVolume() (cancels when !canSfxDuckAmbience and replays live duck when audible) (omitCancelAndHold=%s) (R17 #4)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. !canSfxDuckAmbience() (sfxVolume === 0 after sfxGain fault leaving live knots):
      //    same-value setAmbienceVolume(1.0) MUST cancel orphaned ducks cleanly!
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { sfxGain, ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
          readonly lastDuckCtxSec: number;
        };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);

        mockCtx.currentTime = 10.1;
        const origSfxHold = sfxGain.gain.cancelAndHoldAtTime;
        const origSfxSched = sfxGain.gain.cancelScheduledValues;
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('1-shot sfxGain fault');
          };
        } else {
          sfxGain.gain.cancelScheduledValues = () => {
            throw new Error('1-shot sfxGain fault');
          };
        }
        audio.setSfxVolume(0);
        if (origSfxHold) {
          sfxGain.gain.cancelAndHoldAtTime = origSfxHold;
        } else {
          sfxGain.gain.cancelScheduledValues = origSfxSched;
        }
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(internals.ambienceGainDesynced).toBe(false);

        mockCtx.currentTime = 10.2;
        audio.setAmbienceVolume(1.0); // same-value call
        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.lastDuckCtxSec).toBe(0);
        expect(ambienceGain.gain.evaluateAt(10.215)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base, 6);
        audio.dispose();
      }

      // 2. canSfxDuckAmbience() === true + ambienceGainDesynced === true with valid live duck:
      //    same-value setAmbienceVolume(1.0) MUST replay the valid live duck instead of flattening/wiping it!
      {
        const mockCtx = new MockAudioContext({
          initialState: 'running',
          initialTimeSec: 10.0,
          omitCancelAndHold,
        });
        const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        audio.startAmbience('normal');
        const { ambienceGain } = mockCtx.getBusNodes();
        const internals = audio as unknown as {
          readonly ambienceDuckKnots: readonly unknown[];
          readonly ambienceGainDesynced: boolean;
        };

        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 });
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Trigger genuine 1-shot ambienceGain fault during an overlapping duck so ambienceGainDesynced becomes true
        mockCtx.currentTime = 10.05;
        const origLinear = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        let faulted = false;
        ambienceGain.gain.linearRampToValueAtTime = (v: number, t: number) => {
          if (!faulted) {
            faulted = true;
            throw new Error('1-shot overlapping duck fault');
          }
          return origLinear(v, t);
        };
        audio.playDefeatStinger({ delaySec: 0.25 });
        ambienceGain.gain.linearRampToValueAtTime = origLinear;
        expect(faulted).toBe(true);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        mockCtx.currentTime = 10.1;
        audio.setAmbienceVolume(1.0); // same-value call while audible & desynced
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);
        expect(ambienceGain.gain.evaluateAt(10.8)).toBeCloseTo(base * 0.35, 6);
        expect(ambienceGain.gain.evaluateAt(11.6)).toBeCloseTo(base, 6);
        audio.dispose();
      }
    },
  );
});
