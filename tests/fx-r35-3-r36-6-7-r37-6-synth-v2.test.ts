import { describe, expect, it } from 'vitest';

import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';

// =============================================================================
// Strict Mock WebAudio Harness (strict TS, zero `any`)
// =============================================================================

interface ParamEvent {
  readonly kind:
    | 'setValueAtTime'
    | 'linearRampToValueAtTime'
    | 'exponentialRampToValueAtTime'
    | 'cancelAndHoldAtTime'
    | 'cancelScheduledValues';
  readonly value: number | null;
  readonly time: number;
}

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class StrictMockAudioParam {
  public readonly name: string;
  public readonly events: ParamEvent[] = [];
  public valueReadOverride: (() => number) | null = null;
  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  public cancelAndHoldAtTime?: (cancelTime: number) => StrictMockAudioParam;

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    omitCancelAndHold = false,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
    this.onViolation = onViolation;
    if (!omitCancelAndHold) {
      this.cancelAndHoldAtTime = (cancelTime: number): StrictMockAudioParam => {
        if (!Number.isFinite(cancelTime) || cancelTime < 0) {
          const msg = `Invalid cancelAndHoldAtTime(${String(cancelTime)}) on ${this.name}`;
          this.onViolation(msg);
          throw new RangeError(msg);
        }
        this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
        const held = this.evaluateAt(cancelTime);
        this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
        this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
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
      const msg = `Non-finite AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    this.insertPoint({ kind: 'set', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid linearRamp(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    this.insertPoint({ kind: 'linear', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid expRamp(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    this.insertPoint({ kind: 'exp', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): StrictMockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelScheduledValues(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    return this;
  }

  public evaluateAt(timeSec: number): number {
    let prevValue = this.intrinsicValue;
    let prevTime = 0;
    for (const point of this.schedule) {
      if (point.time <= timeSec) {
        prevValue = point.value;
        prevTime = point.time;
        continue;
      }
      if (point.kind === 'linear' && point.time > prevTime) {
        const frac = (timeSec - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp' && point.time > prevTime && prevValue > 0 && point.value > 0) {
        const frac = (timeSec - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }
      return prevValue;
    }
    return prevValue;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

class MockAudioNode {
  public readonly kind: string;
  public readonly activeConnections = new Set<MockAudioNode>();
  public readonly recordedConnections: MockAudioNode[] = [];
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect(dest: MockAudioNode): MockAudioNode {
    this.activeConnections.add(dest);
    this.recordedConnections.push(dest);
    return dest;
  }

  public disconnect(dest?: MockAudioNode): void {
    this.disconnectCount += 1;
    if (dest === undefined) {
      this.activeConnections.clear();
    } else {
      this.activeConnections.delete(dest);
    }
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: StrictMockAudioParam;
  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    omitCancelAndHold: boolean,
  ) {
    super('gain');
    this.gain = new StrictMockAudioParam(
      'gain',
      1,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictMockAudioParam;
  public readonly Q: StrictMockAudioParam;
  public readonly gain: StrictMockAudioParam;
  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    omitCancelAndHold: boolean,
  ) {
    super('biquadFilter');
    this.frequency = new StrictMockAudioParam(
      'frequency',
      350,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
    this.Q = new StrictMockAudioParam('Q', 1, getCurrentTime, onViolation, omitCancelAndHold);
    this.gain = new StrictMockAudioParam(
      'filter.gain',
      0,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictMockAudioParam;
  public readonly knee: StrictMockAudioParam;
  public readonly ratio: StrictMockAudioParam;
  public readonly attack: StrictMockAudioParam;
  public readonly release: StrictMockAudioParam;
  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    omitCancelAndHold: boolean,
  ) {
    super('compressor');
    this.threshold = new StrictMockAudioParam(
      'threshold',
      -24,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
    this.knee = new StrictMockAudioParam('knee', 30, getCurrentTime, onViolation, omitCancelAndHold);
    this.ratio = new StrictMockAudioParam(
      'ratio',
      12,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
    this.attack = new StrictMockAudioParam(
      'attack',
      0.003,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
    this.release = new StrictMockAudioParam(
      'release',
      0.25,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
  }
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictMockAudioParam;
  public readonly detune: StrictMockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    omitCancelAndHold: boolean,
  ) {
    super('oscillator');
    this.frequency = new StrictMockAudioParam(
      'osc.frequency',
      440,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
    this.detune = new StrictMockAudioParam(
      'osc.detune',
      0,
      getCurrentTime,
      onViolation,
      omitCancelAndHold,
    );
  }

  public start(when = 0): void {
    if (this.started) throw new Error('Oscillator started twice');
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('Oscillator stopped before start');
    this.stopCallCount += 1;
    this.stopTime = when ?? null;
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
    this.channels = [];
    for (let i = 0; i < numberOfChannels; i += 1) {
      this.channels.push(new Float32Array(length));
    }
  }

  public getChannelData(channel: number): Float32Array {
    const ch = this.channels[channel];
    if (ch === undefined) {
      throw new RangeError(`Invalid channel ${channel}`);
    }
    return ch;
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startWhen: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | null = null;
  public stopCallCount = 0;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, offset?: number, duration?: number): void {
    if (this.started) throw new Error('BufferSource started twice');
    this.started = true;
    this.startWhen = when;
    this.startOffset = offset ?? null;
    this.startDuration = duration ?? null;
  }

  public stop(_when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    this.stopCallCount += 1;
  }
}

class StrictMockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 48000;
  public readonly destination = new MockAudioNode('destination');
  public readonly violations: string[] = [];
  public readonly gainNodes: MockGainNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  private readonly omitCancelAndHold: boolean;

  constructor(options?: { readonly initialTimeSec?: number; readonly omitCancelAndHold?: boolean }) {
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.omitCancelAndHold = options?.omitCancelAndHold ?? false;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.omitCancelAndHold,
    );
    this.gainNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    return new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.omitCancelAndHold,
    );
  }

  public createOscillator(): MockOscillatorNode {
    const osc = new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.omitCancelAndHold,
    );
    this.oscillators.push(osc);
    return osc;
  }

  public createBufferSource(): MockBufferSourceNode {
    const src = new MockBufferSourceNode();
    this.bufferSources.push(src);
    return src;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    return new MockCompressorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      this.omitCancelAndHold,
    );
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

interface DuckKnotView {
  readonly time: number;
  readonly value: number;
  readonly kind: 'set' | 'linear';
}

interface SynthInternals {
  readonly masterGain: MockGainNode | null;
  readonly sfxGain: MockGainNode | null;
  readonly ambienceGain: MockGainNode | null;
  readonly ambienceDuckKnots: DuckKnotView[];
  readonly recentDeepDuckTimesSec: number[];
  readonly recentDeepDuckRatios: number[];
  readonly recentElementalDuckTimesSec: number[];
  ambienceGainDesynced: boolean;
  whiteNoiseBuffer: AudioBuffer | null;
  pinkNoiseBuffer: AudioBuffer | null;
}

function getInternals(audio: NightcodexAudio): SynthInternals {
  return audio as unknown as SynthInternals;
}

function findConnectedFilterAndGain(source: MockBufferSourceNode): {
  readonly filter: MockBiquadFilterNode;
  readonly gain: MockGainNode;
} {
  const filter = source.recordedConnections.find(
    (node): node is MockBiquadFilterNode => node instanceof MockBiquadFilterNode,
  );
  if (filter === undefined) {
    throw new Error('Expected BufferSource to connect to a BiquadFilterNode');
  }
  const gain = filter.recordedConnections.find(
    (node): node is MockGainNode => node instanceof MockGainNode,
  );
  if (gain === undefined) {
    throw new Error('Expected BiquadFilterNode to connect to a GainNode');
  }
  return { filter, gain };
}

function assertNoiseEnvelopeAndFilterBounded(
  source: MockBufferSourceNode,
  label: string,
): {
  readonly tStart: number;
  readonly playDur: number;
  readonly attackEnd: number;
  readonly releaseEnd: number;
  readonly sweepEnd: number | null;
} {
  expect(source.started, `${label}: buffer source must be started`).toBe(true);
  expect(source.startWhen, `${label}: startWhen must be set`).not.toBeNull();
  expect(source.startDuration, `${label}: startDuration must be set`).not.toBeNull();
  const tStart = source.startWhen!;
  const playDur = source.startDuration!;
  const sourceEnd = tStart + playDur;

  const { filter, gain } = findConnectedFilterAndGain(source);

  const linearAttack = gain.gain.events.find((ev) => ev.kind === 'linearRampToValueAtTime');
  const expRelease = gain.gain.events.find((ev) => ev.kind === 'exponentialRampToValueAtTime');
  expect(linearAttack, `${label}: missing attack ramp`).toBeDefined();
  expect(expRelease, `${label}: missing release ramp`).toBeDefined();

  const attackEnd = linearAttack!.time;
  const releaseEnd = expRelease!.time;

  expect(attackEnd, `${label}: attackEnd must be > tStart`).toBeGreaterThan(tStart);
  expect(releaseEnd, `${label}: releaseEnd must be > attackEnd`).toBeGreaterThan(attackEnd);
  expect(
    releaseEnd,
    `${label}: releaseEnd (${releaseEnd - tStart}s) must not exceed playDur (${playDur}s)`,
  ).toBeLessThanOrEqual(sourceEnd + 1e-9);

  const filterExpRamps = filter.frequency.events.filter(
    (ev) => ev.kind === 'exponentialRampToValueAtTime',
  );
  let sweepEnd: number | null = null;
  for (const ramp of filterExpRamps) {
    expect(ramp.time, `${label}: filter sweep end must be > tStart`).toBeGreaterThan(tStart);
    expect(
      ramp.time,
      `${label}: filter sweep end (${ramp.time - tStart}s) must not exceed playDur (${playDur}s)`,
    ).toBeLessThanOrEqual(sourceEnd + 1e-9);
    sweepEnd = ramp.time;
  }

  return { tStart, playDur, attackEnd, releaseEnd, sweepEnd };
}

// =============================================================================
// [R35-3][P1]: pruneFutureScheduledStateAfter preserves surviving immediate ducks
// =============================================================================

describe('[R35-3][P1] pruneFutureScheduledStateAfter preserves surviving immediate boss-gong/shield-break duck when pruning a deeper lookahead climax duck', () => {
  it.each([false, true])(
    'completes surviving immediate boss-gong dip and recovery when pruning a deeper lookahead climax duck inside the 0.20s attack window (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // 1. Immediate boss-gong (t = 2.00s, ratio = 0.50 -> trough 0.125 at 2.20s, recover 0.25 at 3.00s)
        expect(audio.playCue('boss-gong')).toBe(true);
        // 2. Deeper lookahead climax duck inside the 0.20s attack window (t = 2.08s, ratio = 0.35 -> overwrites 2.20s trough)
        expect(audio.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.08 })).toBe(true);
        expect(ambienceGain.gain.evaluateAt(2.28)).toBeCloseTo(base * 0.35, 6);

        // 3. Live calm toggle at t = 2.00s prunes the 2.08s future climax duck while boss-gong survives
        audio.setReducedStimulus(true);

        // Surviving immediate boss-gong MUST NOT abort at t = 2.08s: must reach full 0.50x trough (0.125) at t = 2.20s,
        // must never plunge to cancelled 0.35x (0.0875), and must recover cleanly to base by t = 2.55s..3.00s.
        expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.08)).toBeCloseTo(base * 0.8, 6);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.28)).toBeGreaterThan(base * 0.5);
        expect(ambienceGain.gain.evaluateAt(2.375)).toBeCloseTo(base * 0.75, 6);
        expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);

        // ambienceDuckKnots must stay 100% consistent with ambienceGain.gain: mid-recovery setAmbienceVolume
        // under lagging param.value anchors analytically at exact live gain (0.1875 at t = 2.375s).
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThanOrEqual(2);
        ctx.currentTime = 2.375;
        ambienceGain.gain.valueReadOverride = () => base;
        audio.setAmbienceVolume(0.4); // target = 0.10
        ambienceGain.gain.valueReadOverride = null;
        expect(ambienceGain.gain.evaluateAt(2.375)).toBeCloseTo(base * 0.75, 6);
        expect(ambienceGain.gain.evaluateAt(2.39)).toBeCloseTo(base * 0.4, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'preserves mid-attack shield-break duck continuity (zero step click) when pruning a deeper lookahead victory fanfare at t = 2.05s (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // Immediate shield-break at t = 2.00s (0.50x -> 0.125 at 2.20s)
        expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
        // Advance 50ms into shield-break's attack ramp (t = 2.05s, live gain = 0.21875)
        ctx.advanceTime(0.05);
        // Schedule deeper lookahead final-boss victory fanfare at t = 2.12s (delaySec = 0.07)
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.07 })).toBe(true);

        // Toggle calm at t = 2.05s: cancels 2.12s victory fanfare while preserving live shield-break duck
        audio.setReducedStimulus(true);

        expect(ambienceGain.gain.evaluateAt(2.05)).toBeCloseTo(base * 0.875, 6);
        expect(ambienceGain.gain.evaluateAt(2.12)).toBeCloseTo(base * 0.7, 6);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.375)).toBeCloseTo(base * 0.75, 6);
        expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'strips cancelled deeper climax depth and phantom hold plateau when future climax duck was scheduled before immediate boss-gong (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Deeper future climax duck (0.35x at t = 2.30s) scheduled FIRST, immediate boss-gong (0.50x at t = 2.00s) SECOND
      const ctxDeep = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioDeep = new NightcodexAudio({
        createContext: () => ctxDeep.asAudioContext(),
        reducedStimulus: false,
      });
      try {
        expect(audioDeep.unlock()).toBe(true);
        const ambienceGain = getInternals(audioDeep).ambienceGain!;

        expect(audioDeep.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.3 })).toBe(true);
        expect(audioDeep.playCue('boss-gong')).toBe(true);
        // Before calm toggle, boss-gong absorbed the future 0.35x floor (0.0875)
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.35, 6);

        audioDeep.setReducedStimulus(true);

        // After cancelling the 2.30s climax duck, surviving boss-gong dips strictly to its own 0.50x (0.125),
        // NOT the cancelled 0.35x (0.0875), and recovers smoothly to base by 3.00s.
        expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.3)).toBeGreaterThan(base * 0.5 + 0.01);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
        expect(ctxDeep.violations).toEqual([]);
      } finally {
        audioDeep.dispose();
      }

      // 2. Same-ratio future duck (0.50x at t = 2.80s) scheduled FIRST, immediate boss-gong (0.50x at t = 2.00s) SECOND:
      //    cancelling 2.80s must strip the 600ms flat hold plateau [2.20..2.80] so recovery begins right after 2.20s.
      const ctxPlateau = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioPlateau = new NightcodexAudio({
        createContext: () => ctxPlateau.asAudioContext(),
        reducedStimulus: false,
      });
      try {
        expect(audioPlateau.unlock()).toBe(true);
        const ambienceGain = getInternals(audioPlateau).ambienceGain!;

        expect(audioPlateau.playVictoryFanfare({ isFinalBoss: false, delaySec: 0.8 })).toBe(true);
        expect(audioPlateau.playCue('boss-gong')).toBe(true);
        expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base * 0.5, 6);

        audioPlateau.setReducedStimulus(true);

        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.375)).toBeCloseTo(base * 0.75, 6);
        expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
        expect(ctxPlateau.violations).toEqual([]);
      } finally {
        audioPlateau.dispose();
      }
    },
  );

  it.each([false, true])(
    'preserves surviving immediate boss-gong duck across desynced prune and transient fault retry when pruning lookahead climax ducks at +0.08s and +0.20s (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      for (const futureDelaySec of [0.08, 0.2]) {
        const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus: false,
        });
        const internals = getInternals(audio);
        try {
          expect(audio.unlock()).toBe(true);
          const ambienceGain = internals.ambienceGain!;

          expect(audio.playCue('boss-gong')).toBe(true);
          expect(
            audio.playVictoryFanfare({ isFinalBoss: true, delaySec: futureDelaySec }),
          ).toBe(true);

          // Force ambienceGainDesynced = true via a transient fault on a third cue
          const origLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
          ambienceGain.gain.linearRampToValueAtTime = () => {
            throw new Error('Injected transient desync fault');
          };
          audio.playCue('shield-break', { delaySec: 0.45 });
          ambienceGain.gain.linearRampToValueAtTime = origLin;
          expect(internals.ambienceGainDesynced).toBe(true);

          audio.setReducedStimulus(true);

          expect(internals.ambienceGainDesynced).toBe(false);
          expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
          expect(ambienceGain.gain.evaluateAt(2.375)).toBeCloseTo(base * 0.75, 6);
          expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
          expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
          expect(ctx.violations).toEqual([]);
        } finally {
          audio.dispose();
        }
      }

      // Also verify delayed-but-immediate boss-gong (delaySec = 0.015 <= 0.02 cutoff) + deeper climax at +0.08s
      const ctxImmDelay = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioImmDelay = new NightcodexAudio({
        createContext: () => ctxImmDelay.asAudioContext(),
        reducedStimulus: false,
      });
      try {
        expect(audioImmDelay.unlock()).toBe(true);
        const ambienceGain = getInternals(audioImmDelay).ambienceGain!;

        expect(audioImmDelay.playCue('boss-gong', { delaySec: 0.015 })).toBe(true);
        expect(
          audioImmDelay.playBossInterruptPayoffSfx({ element: 'water', delaySec: 0.08 }),
        ).toBe(true);

        audioImmDelay.setReducedStimulus(true);

        expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.215)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.565)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(3.015)).toBeCloseTo(base, 6);
        expect(ctxImmDelay.violations).toEqual([]);
      } finally {
        audioImmDelay.dispose();
      }

      // Transient AudioParam cancel fault during clean rebuild -> same-value retry setReducedStimulus(true)
      // must recover cleanly without resurrecting the cancelled 0.35x future climax duck.
      const ctxFault = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioFault = new NightcodexAudio({
        createContext: () => ctxFault.asAudioContext(),
        reducedStimulus: false,
      });
      const faultInternals = getInternals(audioFault);
      try {
        expect(audioFault.unlock()).toBe(true);
        const ambienceGain = faultInternals.ambienceGain!;
        expect(audioFault.playCue('boss-gong')).toBe(true);
        expect(audioFault.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.08 })).toBe(
          true,
        );

        const origCancelHold = ambienceGain.gain.cancelAndHoldAtTime;
        const origCancelSched = ambienceGain.gain.cancelScheduledValues.bind(ambienceGain.gain);
        if (origCancelHold !== undefined) {
          ambienceGain.gain.cancelAndHoldAtTime = () => {
            throw new Error('Injected transient cancelAndHold fault');
          };
        }
        ambienceGain.gain.cancelScheduledValues = () => {
          throw new Error('Injected transient cancelScheduledValues fault');
        };
        audioFault.setReducedStimulus(true);
        ambienceGain.gain.cancelAndHoldAtTime = origCancelHold;
        ambienceGain.gain.cancelScheduledValues = origCancelSched;

        expect(faultInternals.ambienceGainDesynced).toBe(true);
        ctxFault.advanceTime(0.01); // t = 2.01
        audioFault.setReducedStimulus(true);

        expect(faultInternals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.28)).toBeGreaterThan(base * 0.5);
        expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
        expect(ctxFault.violations).toEqual([]);
      } finally {
        audioFault.dispose();
      }
    },
  );

  it.each([false, true])(
    '[Red-Team 3d56496d P1 — Repro A] does not let an already-recovering past 0.35x deep duck (ts + 0.2 <= nowCtx < ts + 0.5) poison survivingFloorGain for a fresh boss-gong duck (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // Repro A: t=2.00 playBossInterruptPayoffSfx (0.35x trough at 2.20, recovering at 2.45),
      // then at t=2.45 immediate boss-gong (0.50x -> 0.125 at 2.65) + lookahead victory fanfare (delay=0.08 -> 2.53).
      // Live calm toggle at t=2.45 MUST rebuild boss-gong to 0.125 at t=2.65 (NOT poisoned 0.0875!).
      const ctxA = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioA = new NightcodexAudio({
        createContext: () => ctxA.asAudioContext(),
        reducedStimulus: false,
      });
      try {
        expect(audioA.unlock()).toBe(true);
        expect(audioA.startAmbience('normal')).toBe(true);
        const ambienceGain = getInternals(audioA).ambienceGain!;

        expect(audioA.playBossInterruptPayoffSfx({ element: 'fire' })).toBe(true);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.35, 6);

        ctxA.advanceTime(0.45); // t = 2.45: past trough (2.20), recovering at 0.13828125
        const expectedLiveAt245 = base * 0.35 + (base - base * 0.35) * ((2.45 - 2.2) / 0.8);
        expect(ambienceGain.gain.evaluateAt(2.45)).toBeCloseTo(expectedLiveAt245, 6);

        expect(audioA.playCue('boss-gong')).toBe(true);
        expect(audioA.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.08 })).toBe(true);

        audioA.setReducedStimulus(true);

        expect(ambienceGain.gain.evaluateAt(2.45)).toBeCloseTo(expectedLiveAt245, 6);
        expect(ambienceGain.gain.evaluateAt(2.65)).toBeCloseTo(base * 0.5, 6); // 0.125, NOT 0.0875
        expect(ambienceGain.gain.evaluateAt(2.65)).toBeGreaterThan(base * 0.35 + 0.03);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
        expect(ctxA.violations).toEqual([]);
      } finally {
        audioA.dispose();
      }
    },
  );

  it.each([false, true])(
    '[Red-Team 3d56496d P1 — Repro B] does not let an already-recovering past 0.35x deep duck plunge a fresh elemental duck (water ultimate + wood heavy crit delay=0.10) back down to 0.0875 (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // Repro B: t=2.00 playBossInterruptPayoffSfx (0.35x trough at 2.20, recovering at 2.45 -> 0.13828125),
      // then at t=2.45 water ultimate (0.72x elemental duck) + wood heavy crit (delay=0.10 -> 2.55).
      // Live calm toggle at t=2.45 MUST hold at live 0.13828125 through 2.65 and recover cleanly, NEVER plunging to 0.0875!
      const ctxB = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audioB = new NightcodexAudio({
        createContext: () => ctxB.asAudioContext(),
        reducedStimulus: false,
      });
      try {
        expect(audioB.unlock()).toBe(true);
        expect(audioB.startAmbience('normal')).toBe(true);
        const ambienceGain = getInternals(audioB).ambienceGain!;

        expect(audioB.playBossInterruptPayoffSfx({ element: 'fire' })).toBe(true);
        ctxB.advanceTime(0.45); // t = 2.45
        const expectedLiveAt245 = base * 0.35 + (base - base * 0.35) * ((2.45 - 2.2) / 0.8);
        expect(ambienceGain.gain.evaluateAt(2.45)).toBeCloseTo(expectedLiveAt245, 6);

        expect(audioB.playElementalCombatSfx({ element: 'water', tier: 'ultimate' })).toBe(true);
        expect(
          audioB.playElementalCombatSfx({
            element: 'wood',
            tier: 'heavy',
            isCrit: true,
            delaySec: 0.1,
          }),
        ).toBe(true);

        audioB.setReducedStimulus(true);

        expect(ambienceGain.gain.evaluateAt(2.45)).toBeCloseTo(expectedLiveAt245, 6);
        expect(ambienceGain.gain.evaluateAt(2.65)).toBeCloseTo(expectedLiveAt245, 6);
        expect(ambienceGain.gain.evaluateAt(2.65)).toBeGreaterThan(base * 0.35 + 0.04);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 6);
        expect(ctxB.violations).toEqual([]);
      } finally {
        audioB.dispose();
      }
    },
  );

  it.each([false, true])(
    '[Red-Team 3d56496d P2] rises cleanly to survivingFloorGain (0.125) instead of pinning at 0 when pruning at the 0 -> base ambienceVolume ramp origin (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        ambienceVolume: 0,
        reducedStimulus: false,
      });
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        const ambienceGain = getInternals(audio).ambienceGain!;
        expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(0, 6);

        // Raise ambience volume 0 -> 1.0 at t=2.00 alongside immediate boss-gong + future climax duck (delay=0.08)
        audio.setAmbienceVolume(1.0);
        expect(audio.playCue('boss-gong')).toBe(true);
        expect(audio.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.08 })).toBe(true);

        audio.setReducedStimulus(true);

        // Must rise smoothly from 0 -> 0.125 at t=2.20 -> 0.25 at t=2.55 (NOT pinned silent at 0!)
        expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(0, 6);
        expect(ambienceGain.gain.evaluateAt(2.1)).toBeCloseTo(base * 0.25, 6);
        expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base * 0.5, 6);
        expect(ambienceGain.gain.evaluateAt(2.55)).toBeCloseTo(base, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );
});

// =============================================================================
// [R36-6][P2]: setMuted(true) cancels scheduled/active ambience ducks cleanly
// =============================================================================

describe('[R36-6][P2] setMuted(true) calls cancelAmbienceDucksAndRecover() matching setMasterVolume(0) and setSfxVolume(0)', () => {
  it.each([false, true])(
    'cancels pre-mute future deep ducks so unmuting later never plays a stale 0.35x dip (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // Schedule future deep duck (t = 2.40..3.40, trough 0.0875 at t = 2.60)
        expect(audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.4 })).toBe(true);
        expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base * 0.35, 6);
        expect(internals.ambienceDuckKnots.length).toBeGreaterThan(0);

        // Mute at t = 2.05s -> must cancel future ambience ducks and clear knots/deep-duck trackers
        ctx.advanceTime(0.05); // t = 2.05
        audio.setMuted(true);

        expect(internals.ambienceDuckKnots).toHaveLength(0);
        expect(internals.recentDeepDuckTimesSec).toHaveLength(0);
        expect(ambienceGain.gain.evaluateAt(2.065)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base, 6);

        // Unmute at t = 2.45s -> ambience remains cleanly at base (zero stale pre-mute 0.35x dip)
        ctx.advanceTime(0.4); // t = 2.45
        audio.setMuted(false);

        expect(ambienceGain.gain.evaluateAt(2.45)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(3.4)).toBeCloseTo(base, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'recovers active mid-duck ambienceGain smoothly on toggleMuted(true), preserves in-flight volume ramps, and retries ambienceGain recovery on repeated setMuted(true) without touching masterGain (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      // 1. Active mid-duck recovery + retry after transient ambienceGain fault
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      try {
        expect(audio.unlock()).toBe(true);
        const masterGain = internals.masterGain!;
        const ambienceGain = internals.ambienceGain!;

        expect(audio.playCue('boss-gong')).toBe(true); // [2.0, 2.2]: 0.25 -> 0.125
        ctx.advanceTime(0.1); // t = 2.1, live ambienceGain = 0.1875

        const origAmbLin = ambienceGain.gain.linearRampToValueAtTime.bind(ambienceGain.gain);
        ambienceGain.gain.linearRampToValueAtTime = () => {
          throw new Error('Injected transient ambienceGain recovery fault');
        };
        expect(audio.toggleMuted()).toBe(true); // masterGain ramps to 0; ambienceGain stays stuck at 0.1875 (desynced)
        ambienceGain.gain.linearRampToValueAtTime = origAmbLin;

        expect(audio.isMuted()).toBe(true);
        expect(masterGain.gain.evaluateAt(2.115)).toBeCloseTo(0, 6);
        expect(internals.ambienceGainDesynced).toBe(true);
        expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(0.1875, 6);

        // Retry same setMuted(true): must NOT re-schedule masterGain, MUST smoothly recover ambienceGain 0.1875 -> 0.25
        const masterEventsBeforeRetry = masterGain.gain.events.length;
        ctx.advanceTime(0.02); // t = 2.12
        audio.setMuted(true);

        expect(masterGain.gain.events).toHaveLength(masterEventsBeforeRetry);
        expect(internals.ambienceGainDesynced).toBe(false);
        expect(ambienceGain.gain.evaluateAt(2.12)).toBeCloseTo(0.1875, 6);
        expect(ambienceGain.gain.evaluateAt(2.135)).toBeCloseTo(base, 6);
        expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 6);

        // Third redundant setMuted(true) once synced is a strict no-op on both buses
        const ambEventsAfterRecover = ambienceGain.gain.events.length;
        audio.setMuted(true);
        expect(masterGain.gain.events).toHaveLength(masterEventsBeforeRetry);
        expect(ambienceGain.gain.events).toHaveLength(ambEventsAfterRecover);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }

      // 2. In-flight ambience volume ramp finishing before future duck stays intact when setMuted(true) cancels the future duck
      const ctxRamp = new StrictMockAudioContext({ initialTimeSec: 10.0, omitCancelAndHold });
      const audioRamp = new NightcodexAudio({ createContext: () => ctxRamp.asAudioContext() });
      try {
        expect(audioRamp.unlock()).toBe(true);
        const ambienceGain = getInternals(audioRamp).ambienceGain!;
        const targetBase = base * 0.4; // 0.10

        audioRamp.setAmbienceVolume(0.4); // [10.0, 10.015]: 0.25 -> 0.10
        ctxRamp.advanceTime(0.004); // t = 10.004
        expect(audioRamp.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.6 })).toBe(true);
        ctxRamp.advanceTime(0.002); // t = 10.006 (mid volume ramp)
        audioRamp.setMuted(true);

        expect(ambienceGain.gain.evaluateAt(10.0075)).toBeCloseTo(0.175, 6);
        expect(ambienceGain.gain.evaluateAt(10.015)).toBeCloseTo(targetBase, 6);
        expect(ambienceGain.gain.evaluateAt(10.804)).toBeCloseTo(targetBase, 6);
        expect(ctxRamp.violations).toEqual([]);
      } finally {
        audioRamp.dispose();
      }
    },
  );
});

// =============================================================================
// [R36-7][P2]: Short-buffer noise envelope & filter ramp clamping across 4 sites
// =============================================================================

describe('[R36-7][P2] Short-buffer noise envelope and filter ramp clamping in all 4 synth.ts noise layers', () => {
  it.each([0.003, 0.004, 0.01, 0.04, 0.08])(
    'clamps attackSec, releaseSec, and filter sweep strictly within playDur for short %ss noise buffers across clan payoffs, clan-echo shimmer, playHeal shimmer, and secretReveal crunch',
    (shortBufSec) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      const internals = getInternals(audio);

      try {
        expect(audio.unlock()).toBe(true);
        const shortSamples = Math.max(1, Math.round(ctx.sampleRate * shortBufSec));
        internals.whiteNoiseBuffer = ctx.createBuffer(
          1,
          shortSamples,
          ctx.sampleRate,
        ) as unknown as AudioBuffer;
        internals.pinkNoiseBuffer = ctx.createBuffer(
          1,
          shortSamples,
          ctx.sampleRate,
        ) as unknown as AudioBuffer;

        // 1. playClanPayoffVoice -> attachFilteredNoise (clan-ember, clan-corrode, clan-seal)
        const clanPayoffEvents: ReadonlyArray<{
          readonly event: {
            readonly kind: 'ember_recoil' | 'corrode_tick' | 'weakness_add';
            readonly value: null;
            readonly effectiveness: null;
            readonly label?: string;
          };
          readonly label: string;
        }> = [
          { event: { kind: 'ember_recoil', value: null, effectiveness: null }, label: 'clan-ember' },
          {
            event: { kind: 'corrode_tick', value: null, effectiveness: null },
            label: 'clan-corrode',
          },
          {
            event: { kind: 'weakness_add', value: null, effectiveness: null, label: '印' },
            label: 'clan-seal',
          },
        ];
        for (const { event, label } of clanPayoffEvents) {
          const before = ctx.bufferSources.length;
          expect(audio.playBattleEvent(event, 'fire')).toBe(true);
          const spawned = ctx.bufferSources.slice(before);
          expect(spawned).toHaveLength(1);
          assertNoiseEnvelopeAndFilterBounded(spawned[0]!, `${label}(${shortBufSec}s)`);
          ctx.advanceTime(0.3);
        }

        // 2. clan-echo shimmer
        {
          const before = ctx.bufferSources.length;
          expect(
            audio.playBattleEvent(
              { kind: 'echo_discharge', value: null, effectiveness: null },
              'metal',
            ),
          ).toBe(true);
          const spawned = ctx.bufferSources.slice(before);
          expect(spawned).toHaveLength(1);
          assertNoiseEnvelopeAndFilterBounded(spawned[0]!, `clan-echo-shimmer(${shortBufSec}s)`);
          ctx.advanceTime(0.3);
        }

        // 3. playHeal shimmer (both gain envelope AND bandpass frequency sweep)
        {
          const before = ctx.bufferSources.length;
          expect(audio.playCue('heal', { element: 'wood' })).toBe(true);
          const spawned = ctx.bufferSources.slice(before);
          expect(spawned).toHaveLength(1);
          const timing = assertNoiseEnvelopeAndFilterBounded(
            spawned[0]!,
            `playHeal-shimmer(${shortBufSec}s)`,
          );
          expect(timing.sweepEnd).not.toBeNull();
          ctx.advanceTime(0.3);
        }

        // 4. synthesizeSecretRevealVoice crunch (both gain envelope AND bandpass frequency sweep)
        {
          const before = ctx.bufferSources.length;
          expect(audio.playSecretRevealSfx()).toBe(true);
          const spawned = ctx.bufferSources.slice(before);
          expect(spawned).toHaveLength(1);
          const timing = assertNoiseEnvelopeAndFilterBounded(
            spawned[0]!,
            `secretReveal-crunch(${shortBufSec}s)`,
          );
          expect(timing.sweepEnd).not.toBeNull();
        }

        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it('preserves exact nominal attack, release, and filter sweep timings for standard 1.5s/4.0s noise buffers across all 4 sites', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: false,
    });

    try {
      expect(audio.unlock()).toBe(true);

      // 1. attachFilteredNoise nominal timings
      const nominalClanEvents: ReadonlyArray<{
        readonly event: {
          readonly kind: 'ember_recoil' | 'corrode_tick' | 'weakness_add';
          readonly value: null;
          readonly effectiveness: null;
          readonly label?: string;
        };
        readonly label: string;
        readonly expectedDur: number;
      }> = [
        {
          event: { kind: 'ember_recoil', value: null, effectiveness: null },
          label: 'clan-ember',
          expectedDur: 0.028,
        },
        {
          event: { kind: 'corrode_tick', value: null, effectiveness: null },
          label: 'clan-corrode',
          expectedDur: 0.048,
        },
        {
          event: { kind: 'weakness_add', value: null, effectiveness: null, label: '印' },
          label: 'clan-seal',
          expectedDur: 0.018,
        },
      ];
      for (const { event, label, expectedDur } of nominalClanEvents) {
        const before = ctx.bufferSources.length;
        expect(audio.playBattleEvent(event, 'fire')).toBe(true);
        const timing = assertNoiseEnvelopeAndFilterBounded(ctx.bufferSources[before]!, label);
        expect(timing.attackEnd - timing.tStart).toBeCloseTo(0.003, 6);
        expect(timing.releaseEnd - timing.tStart).toBeCloseTo(expectedDur, 6);
        ctx.advanceTime(0.3);
      }

      // 2. clan-echo shimmer nominal timings: attack 0.008s, release 0.132s
      {
        const before = ctx.bufferSources.length;
        expect(
          audio.playBattleEvent(
            { kind: 'echo_discharge', value: null, effectiveness: null },
            'metal',
          ),
        ).toBe(true);
        const timing = assertNoiseEnvelopeAndFilterBounded(
          ctx.bufferSources[before]!,
          'clan-echo-nominal',
        );
        expect(timing.attackEnd - timing.tStart).toBeCloseTo(0.008, 6);
        expect(timing.releaseEnd - timing.tStart).toBeCloseTo(0.132, 6);
        ctx.advanceTime(0.3);
      }

      // 3. playHeal shimmer nominal timings: attack 0.026s, release 0.18s, sweep 0.16s
      {
        const before = ctx.bufferSources.length;
        expect(audio.playCue('heal', { element: 'wood' })).toBe(true);
        const timing = assertNoiseEnvelopeAndFilterBounded(
          ctx.bufferSources[before]!,
          'playHeal-nominal',
        );
        expect(timing.attackEnd - timing.tStart).toBeCloseTo(0.026, 6);
        expect(timing.releaseEnd - timing.tStart).toBeCloseTo(0.18, 6);
        expect(timing.sweepEnd! - timing.tStart).toBeCloseTo(0.16, 6);
        ctx.advanceTime(0.3);
      }

      // 4. synthesizeSecretRevealVoice crunch nominal timings: attack 0.004s, release 0.094s, sweep 0.09s
      {
        const before = ctx.bufferSources.length;
        expect(audio.playSecretRevealSfx()).toBe(true);
        const timing = assertNoiseEnvelopeAndFilterBounded(
          ctx.bufferSources[before]!,
          'secretReveal-nominal',
        );
        expect(timing.attackEnd - timing.tStart).toBeCloseTo(0.004, 6);
        expect(timing.releaseEnd - timing.tStart).toBeCloseTo(0.094, 6);
        expect(timing.sweepEnd! - timing.tStart).toBeCloseTo(0.09, 6);
      }

      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [R37-6][P1]: planCueAntiStack horizon collision attenuation for paired hero cues
// =============================================================================

describe('[R37-6][P1] planCueAntiStack applies HORIZON_COLLISION_GAIN_SCALE (0.70) when horizon-clamped bind-success + unlock-chime collapse inside [-0.25, +0.25)', () => {
  const ONE_ACCENT_BURST_SCALE = 1 / Math.sqrt(1 + 1.65);
  const BIND_STAGGER_SCALE = 0.85;
  const HORIZON_COLLISION_GAIN_SCALE = 0.7;

  function captureCueCall(
    ctx: StrictMockAudioContext,
    invoke: () => boolean,
  ): {
    readonly played: boolean;
    readonly earliestStart: number | null;
    readonly maxLinearPeak: number;
  } {
    const baseGains = ctx.gainNodes.length;
    const baseOscs = ctx.oscillators.length;
    const played = invoke();
    const newGains = ctx.gainNodes.slice(baseGains);
    const newOscs = ctx.oscillators.slice(baseOscs);
    const earliestStart =
      newOscs.length > 0
        ? Math.min(...newOscs.map((osc) => osc.startTime ?? Number.POSITIVE_INFINITY))
        : null;
    let maxLinearPeak = 0;
    for (const gainNode of newGains) {
      for (const ev of gainNode.gain.events) {
        if (ev.kind === 'linearRampToValueAtTime' && ev.value !== null && ev.value > maxLinearPeak) {
          maxLinearPeak = ev.value;
        }
      }
    }
    return { played, earliestStart, maxLinearPeak };
  }

  function measureSoloCuePeak(cue: 'bind-success' | 'unlock-chime'): number {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: false,
    });
    try {
      expect(audio.unlock()).toBe(true);
      const solo = captureCueCall(ctx, () => audio.playCue(cue));
      expect(solo.played).toBe(true);
      expect(solo.maxLinearPeak).toBeGreaterThan(0);
      return solo.maxLinearPeak;
    } finally {
      audio.dispose();
    }
  }

  const pairOrders: ReadonlyArray<
    readonly ['bind-success' | 'unlock-chime', 'bind-success' | 'unlock-chime']
  > = [
    ['bind-success', 'unlock-chime'],
    ['unlock-chime', 'bind-success'],
  ];

  it.each(pairOrders)(
    'applies 0.70x horizon collision scale for %s -> %s at delaySec=0.65 and 0.80 while keeping non-clamped delaySec=0.50 (and exact boundary 0.59) at 1.0x',
    (firstCue, secondCue) => {
      const secondSoloPeak = measureSoloCuePeak(secondCue);

      // 1. Non-clamped delaySec=0.50 (1.50 -> 1.76 <= 1.85) & exact boundary delaySec=0.59 (1.59 -> 1.85 <= 1.85):
      //    MUST keep 1.0x horizon multiplier (no 0.70x attenuation).
      for (const safeDelaySec of [0.5, 0.59]) {
        const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus: false,
        });
        try {
          expect(audio.unlock()).toBe(true);
          const first = captureCueCall(ctx, () =>
            audio.playCue(firstCue, { delaySec: safeDelaySec }),
          );
          const second = captureCueCall(ctx, () =>
            audio.playCue(secondCue, { delaySec: safeDelaySec }),
          );
          expect(first.played).toBe(true);
          expect(second.played).toBe(true);
          expect(first.earliestStart).toBeCloseTo(1.0 + safeDelaySec, 6);
          expect(second.earliestStart).toBeCloseTo(1.0 + safeDelaySec + 0.26, 6);

          const expectedUncollidedScale = ONE_ACCENT_BURST_SCALE * BIND_STAGGER_SCALE;
          expect(second.maxLinearPeak / secondSoloPeak).toBeCloseTo(expectedUncollidedScale, 5);
          expect(ctx.violations).toEqual([]);
        } finally {
          audio.dispose();
        }
      }

      // 2. Horizon-clamped delaySec=0.65 (1.65 vs 1.85 = 200ms) and delaySec=0.80 (1.80 vs 1.85 = 50ms):
      //    MUST clamp to 1.85 AND apply HORIZON_COLLISION_GAIN_SCALE (0.70x).
      for (const clampedDelaySec of [0.65, 0.8]) {
        const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus: false,
        });
        try {
          expect(audio.unlock()).toBe(true);
          const first = captureCueCall(ctx, () =>
            audio.playCue(firstCue, { delaySec: clampedDelaySec }),
          );
          const second = captureCueCall(ctx, () =>
            audio.playCue(secondCue, { delaySec: clampedDelaySec }),
          );
          expect(first.played).toBe(true);
          expect(second.played).toBe(true);
          expect(first.earliestStart).toBeCloseTo(1.0 + clampedDelaySec, 6);
          expect(second.earliestStart).toBeCloseTo(1.85, 6);

          const expectedCollidedScale =
            ONE_ACCENT_BURST_SCALE * BIND_STAGGER_SCALE * HORIZON_COLLISION_GAIN_SCALE;
          expect(second.maxLinearPeak / secondSoloPeak).toBeCloseTo(expectedCollidedScale, 5);
          expect(ctx.violations).toEqual([]);
        } finally {
          audio.dispose();
        }
      }
    },
  );

  it('also applies 0.70x horizon collision scale when cross-cue micro-stagger pushes a paired hero into a near-horizon partner', () => {
    const unlockSoloPeak = measureSoloCuePeak('unlock-chime');
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: false,
    });
    try {
      expect(audio.unlock()).toBe(true);
      // bind-success at 1.80, non-accent weakness-add at 1.54 (0.26s before bind-success -> outside initial [-0.25, +0.25))
      expect(audio.playCue('bind-success', { delaySec: 0.8 })).toBe(true);
      expect(audio.playCue('weakness-add', { delaySec: 0.54 })).toBe(true);

      // unlock-chime requested at 1.54 gets cross-cue nudged to 1.562 (-0.238s of bind-success),
      // then paired-hero jump clamps to 1.85 (only 50ms after bind-success at 1.80).
      const unlock = captureCueCall(ctx, () => audio.playCue('unlock-chime', { delaySec: 0.54 }));
      expect(unlock.played).toBe(true);
      expect(unlock.earliestStart).toBeCloseTo(1.85, 6);

      const expectedCollidedScale =
        ONE_ACCENT_BURST_SCALE * BIND_STAGGER_SCALE * HORIZON_COLLISION_GAIN_SCALE;
      expect(unlock.maxLinearPeak / unlockSoloPeak).toBeCloseTo(expectedCollidedScale, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});
