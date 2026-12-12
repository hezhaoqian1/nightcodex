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

interface TrackedVoiceView {
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly nodes: readonly AudioNode[];
  readonly startSec: number;
  readonly priority: 'normal' | 'hero';
  duckStartSec: number | undefined;
  duckRatio: number | undefined;
  duckIsElemental: boolean;
  remainingSources: number;
  disposed: boolean;
}

interface VolumeRampView {
  readonly startSec: number;
  readonly startGain: number;
  readonly endSec: number;
  readonly endGain: number;
}

interface CueStackEntryView {
  readonly requestedSec: number;
  readonly scheduledSec: number;
  readonly elementKey: string;
}

interface SynthInternals {
  readonly ambienceGain: MockGainNode | null;
  readonly activeVoices: Set<TrackedVoiceView>;
  readonly ambienceVoices: Set<TrackedVoiceView>;
  readonly ambienceDuckKnots: { readonly time: number; readonly value: number; readonly kind: 'set' | 'linear' }[];
  readonly ambienceVolumeRamp: VolumeRampView | null;
  readonly recentDeepDuckTimesSec: number[];
  readonly recentDeepDuckRatios: number[];
  readonly recentElementalDuckTimesSec: number[];
  readonly cueStackEntries: Map<string, CueStackEntryView[]>;
  ambienceGainDesynced: boolean;
  playAmbienceGuqinHarmonic(ctx: AudioContext, dest: GainNode): void;
}

function getInternals(audio: NightcodexAudio): SynthInternals {
  return audio as unknown as SynthInternals;
}

function captureNewestVoice(
  audio: NightcodexAudio,
  schedule: () => boolean,
): TrackedVoiceView {
  const internals = getInternals(audio);
  const before = new Set(internals.activeVoices);
  expect(schedule()).toBe(true);
  const added = [...internals.activeVoices].filter((v) => !before.has(v));
  expect(added.length).toBe(1);
  return added[0]!;
}

/**
 * Schedules `count` non-ducking normal voices strictly in the future within
 * `[minDelaySec, maxDelaySec]` (up to 2.0s), without hitting anti-stack caps.
 */
function scheduleFutureNormalVoices(
  audio: NightcodexAudio,
  count: number,
  minDelaySec: number,
  maxDelaySec = 1.98,
): TrackedVoiceView[] {
  const voices: TrackedVoiceView[] = [];
  const step = count > 1 ? (maxDelaySec - minDelaySec) / (count - 1) : 0;
  for (let i = 0; i < count; i += 1) {
    const delaySec = minDelaySec + step * i;
    const voice = captureNewestVoice(audio, () => {
      const slot = i % 3;
      if (slot === 0) {
        return audio.playShieldGainSfx({ delaySec });
      }
      if (slot === 1) {
        return audio.playBuffGainSfx({ delaySec });
      }
      if (delaySec <= 0.85) {
        return audio.playCue('card-flip', { delaySec });
      }
      return audio.playEncounterStartSfx({ tier: 'normal', delaySec });
    });
    voices.push(voice);
  }
  return voices;
}

/**
 * Schedules `count` future hero voices across `[minDelaySec, maxDelaySec]` (up to 1.98s)
 * using the 5 climax hero event keys so no single key's capWindowSec is exceeded.
 */
function scheduleFutureHeroVoices(
  audio: NightcodexAudio,
  count: number,
  minDelaySec: number,
  maxDelaySec = 1.96,
): TrackedVoiceView[] {
  const voices: TrackedVoiceView[] = [];
  const step = count > 1 ? (maxDelaySec - minDelaySec) / (count - 1) : 0;
  for (let i = 0; i < count; i += 1) {
    const delaySec = minDelaySec + step * i;
    const voice = captureNewestVoice(audio, () => {
      switch (i % 5) {
        case 0:
          return audio.playBossChargeSfx({ delaySec });
        case 1:
          return audio.playBossElementShiftSfx({ delaySec });
        case 2:
          return audio.playBossInterruptPayoffSfx({ delaySec });
        case 3:
          return audio.playVictoryFanfare({ delaySec });
        default:
          return audio.playDefeatStinger({ delaySec });
      }
    });
    voices.push(voice);
  }
  return voices;
}

function getLatestUnlockChimeFirstPartialPeak(ctx: StrictMockAudioContext, startOscIndex: number): number {
  const addedOscs = ctx.oscillators.slice(startOscIndex);
  expect(addedOscs.length).toBeGreaterThanOrEqual(3);
  const firstOsc = addedOscs[0]!;
  const gainNode = firstOsc.recordedConnections.find(
    (node): node is MockGainNode => node instanceof MockGainNode,
  );
  if (gainNode === undefined) {
    throw new Error('Expected unlock-chime oscillator to connect to a GainNode');
  }
  const linearAttack = gainNode.gain.events.find((ev) => ev.kind === 'linearRampToValueAtTime');
  if (linearAttack === undefined || linearAttack.value === null) {
    throw new Error('Expected unlock-chime partial gain linear attack ramp');
  }
  return linearAttack.value;
}

// =============================================================================
// [R42-6] Core 5-tier priority voice eviction (MAX_ACTIVE_VOICES = 24)
// =============================================================================

describe('[R42-6] 5-tier priority voice eviction protects future hero & ambience voices', () => {
  it('preserves future level-up, victory-fanfare, and unit-defeat hero voices under 24+ normal voices', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      const levelUpVoice = captureNewestVoice(audio, () => audio.playLevelUpCue(0.15));
      const victoryVoice = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.45 }),
      );
      const unitDefeatVoice = captureNewestVoice(audio, () =>
        audio.playCue('unit-defeat', { delaySec: 0.72 }),
      );

      // Fill remaining 21 slots + 6 overflow normal voices (total 30 voices scheduled)
      scheduleFutureNormalVoices(audio, 27, 0.25, 1.95);

      expect(internals.activeVoices.size).toBe(24);
      expect(levelUpVoice.disposed).toBe(false);
      expect(victoryVoice.disposed).toBe(false);
      expect(unitDefeatVoice.disposed).toBe(false);
      expect(internals.activeVoices.has(levelUpVoice)).toBe(true);
      expect(internals.activeVoices.has(victoryVoice)).toBe(true);
      expect(internals.activeVoices.has(unitDefeatVoice)).toBe(true);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('evicts already-started older normal voices (Tier 0) before future normal voices (Tier 2)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // Create 4 already-started normal voices at t = 2.00, 2.08, 2.16, 2.24
      const startedNormals: TrackedVoiceView[] = [];
      for (let i = 0; i < 4; i += 1) {
        ctx.currentTime = 2.0 + i * 0.08;
        startedNormals.push(
          captureNewestVoice(audio, () => audio.playCue('ui-click', { variant: 'focus' })),
        );
      }

      // Now at t = 2.24, add 20 future normal voices to reach cap 24
      const futureNormals = scheduleFutureNormalVoices(audio, 20, 0.12, 1.9);
      expect(internals.activeVoices.size).toBe(24);

      // Adding 2 more future normal voices must evict the 2 earliest already-started normal voices
      scheduleFutureNormalVoices(audio, 2, 1.92, 1.98);
      expect(internals.activeVoices.size).toBe(24);
      expect(startedNormals[0]!.disposed).toBe(true);
      expect(startedNormals[1]!.disposed).toBe(true);
      expect(startedNormals[2]!.disposed).toBe(false);
      expect(startedNormals[3]!.disposed).toBe(false);
      for (const fv of futureNormals) {
        expect(fv.disposed).toBe(false);
      }
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('protects already-started hero voices (Tier 1) over already-started normal voices (Tier 0)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // Earliest started voice is a hero (t = 2.00)
      const startedHero = captureNewestVoice(audio, () => audio.playCue('boss-gong'));
      // Later started normal voice (t = 2.10)
      ctx.currentTime = 2.1;
      const startedNormal = captureNewestVoice(audio, () =>
        audio.playCue('ui-click', { variant: 'confirm' }),
      );

      // Fill remaining 22 slots with future normal voices
      scheduleFutureNormalVoices(audio, 22, 0.15, 1.9);
      expect(internals.activeVoices.size).toBe(24);

      // 25th voice must evict Tier 0 (startedNormal at 2.10) rather than Tier 1 (startedHero at 2.00)
      captureNewestVoice(audio, () => audio.playShieldGainSfx({ delaySec: 1.95 }));
      expect(internals.activeVoices.size).toBe(24);
      expect(startedNormal.disposed).toBe(true);
      expect(startedHero.disposed).toBe(false);
      expect(internals.activeVoices.has(startedHero)).toBe(true);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it.each([false, true])(
    'evicts future normal voices (Tier 2) before future hero voices (Tier 3) and cancels evicted duck cleanly (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience;

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // Earliest future voice is a hero (startSec = 2.15)
        const futureHero = captureNewestVoice(audio, () =>
          audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.15 }),
        );
        // Earliest future normal voice is a ducking shield-break (startSec = 2.50, duckRatio = 0.50)
        const futureNormalDuck = captureNewestVoice(audio, () =>
          audio.playCue('shield-break', { delaySec: 0.5 }),
        );
        // Remaining 22 slots filled with later future normal voices (startSec >= 2.75)
        scheduleFutureNormalVoices(audio, 22, 0.75, 1.95);
        expect(internals.activeVoices.size).toBe(24);

        // 25th voice evicts futureNormalDuck (Tier 2), NOT futureHero (Tier 3)
        captureNewestVoice(audio, () => audio.playBuffGainSfx({ delaySec: 1.98 }));
        expect(internals.activeVoices.size).toBe(24);
        expect(futureNormalDuck.disposed).toBe(true);
        expect(futureHero.disposed).toBe(false);
        expect(internals.activeVoices.has(futureHero)).toBe(true);

        // Surviving victory-fanfare duck (2.15..2.35 -> 0.35x, recover by 3.15) stays intact,
        // while evicted shield-break at 2.50 no longer re-pins the trough at 2.70 or extends recovery to 3.50.
        expect(ambienceGain.gain.evaluateAt(2.35)).toBeCloseTo(base * 0.35, 5);
        expect(ambienceGain.gain.evaluateAt(3.15)).toBeCloseTo(base, 5);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it('strictly bounds activeVoices.size <= 24 under 24+ hero voices while protecting ambience voices (Tier 4)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      // Register an active ambience guqin voice (Tier 4)
      internals.playAmbienceGuqinHarmonic(
        ctx.asAudioContext(),
        internals.ambienceGain as unknown as GainNode,
      );
      expect(internals.ambienceVoices.size).toBe(1);
      const ambienceVoice = [...internals.ambienceVoices][0]!;

      // Schedule 24 future hero voices -> cap 24 reached; earliest hero is evicted, ambience voice survives
      const heroVoices = scheduleFutureHeroVoices(audio, 24, 0.08, 1.96);
      expect(internals.activeVoices.size).toBeLessThanOrEqual(24);
      expect(internals.activeVoices.size).toBe(24);
      expect(ambienceVoice.disposed).toBe(false);
      expect(internals.ambienceVoices.has(ambienceVoice)).toBe(true);
      expect(heroVoices[0]!.disposed).toBe(true);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [P1-1] Upward setAmbienceVolume 15ms ramp must not be misclassified as immediate duck
// =============================================================================

describe('[P1-1] Upward setAmbienceVolume 15ms ramp is preserved when evicting a future ducking voice', () => {
  it.each([false, true])(
    'keeps ambienceVolumeRamp intact and reaches exact 0.25 at t=2.015 instead of stretching to 450ms (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        ambienceVolume: 0.4,
      });
      const internals = getInternals(audio);
      const targetBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;
        expect(ambienceGain.gain.evaluateAt(2.0)).toBeCloseTo(targetBase * 0.4, 6);

        // 15ms upward volume ramp: 2.000 (0.10) -> 2.015 (0.25)
        audio.setAmbienceVolume(1.0);
        expect(internals.ambienceVolumeRamp).not.toBeNull();
        expect(internals.ambienceVolumeRamp!.startSec).toBeCloseTo(2.0, 6);
        expect(internals.ambienceVolumeRamp!.endSec).toBeCloseTo(2.015, 6);
        expect(internals.ambienceVolumeRamp!.endGain).toBeCloseTo(targetBase, 6);

        // Advance 5ms mid-ramp: t = 2.005 (live gain 0.15 < 0.25, NOT an immediate duck!)
        ctx.advanceTime(0.005);

        // Fill 24 future voices with earliest Tier 2 voice = shield-break (+0.40s -> 2.405s)
        const shieldBreakVoice = captureNewestVoice(audio, () =>
          audio.playCue('shield-break', { delaySec: 0.4 }),
        );
        scheduleFutureNormalVoices(audio, 23, 0.55, 1.95);
        expect(internals.activeVoices.size).toBe(24);

        // 25th future voice evicts shield-break (+0.40s)
        captureNewestVoice(audio, () => audio.playBuffGainSfx({ delaySec: 1.98 }));
        expect(shieldBreakVoice.disposed).toBe(true);
        expect(internals.activeVoices.size).toBe(24);

        // ambienceVolumeRamp MUST remain intact (NOT cleared by a false-positive immediate-duck recovery)
        expect(internals.ambienceVolumeRamp).not.toBeNull();
        expect(internals.ambienceVolumeRamp!.startSec).toBeCloseTo(2.0, 6);
        expect(internals.ambienceVolumeRamp!.endSec).toBeCloseTo(2.015, 6);
        expect(internals.ambienceVolumeRamp!.endGain).toBeCloseTo(targetBase, 6);

        // At t = 2.015, gain must reach exact 0.25 (never dragged out to t = 2.455!)
        expect(ambienceGain.gain.evaluateAt(2.015)).toBeCloseTo(targetBase, 6);
        // Evicted shield-break duck at 2.405..2.605 must not dip ambience
        expect(ambienceGain.gain.evaluateAt(2.605)).toBeCloseTo(targetBase, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );
});

// =============================================================================
// [P1-2] Cancelled ducks must never resurrect on later eviction (guarding [R36-6])
// =============================================================================

describe('[P1-2] Post setMuted/setAmbienceVolume/setSfxVolume(0) voice eviction never resurrects old 0.35x deep duck', () => {
  it.each([false, true])(
    'does not resurrect cancelled victory-fanfare 0.35x deep duck after setMuted(true)->setMuted(false) (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // Fill 24 future voices at t = 2.00:
        // shield-break (+0.30s -> 2.30), shield-break (+0.55s -> 2.55), victory-fanfare (+0.80s -> 2.80, 0.35x)
        // + 21 later normal future voices (>= 2.95)
        const sb1 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.3 }));
        const sb2 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.55 }));
        const vf = captureNewestVoice(audio, () =>
          audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
        );
        scheduleFutureNormalVoices(audio, 21, 0.95, 1.95);
        expect(internals.activeVoices.size).toBe(24);
        expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base * 0.35, 5);

        // t = 2.05: mute cancels all scheduled ducks
        ctx.currentTime = 2.05;
        audio.setMuted(true);

        // t = 2.10: unmute, then boss-charge (+0.05s -> 2.15, evicts sb1) and hit-heavy (+0.85s, evicts sb2)
        ctx.currentTime = 2.1;
        audio.setMuted(false);
        expect(audio.playBossChargeSfx({ delaySec: 0.05 })).toBe(true);
        expect(sb1.disposed).toBe(true);
        expect(audio.playCue('hit-heavy', { delaySec: 0.85 })).toBe(true);
        expect(sb2.disposed).toBe(true);
        expect(vf.disposed).toBe(false);

        // At t = 3.00, boss-charge (trough 0.50x at 2.35, recover to base by 3.15) is recovering smoothly
        // (~0.90625 * base); cancelled victory-fanfare 0.35x duck MUST NOT resurrect!
        const gainAt3 = ambienceGain.gain.evaluateAt(3.0);
        expect(gainAt3).toBeGreaterThan(base * 0.8);
        expect(gainAt3).toBeCloseTo(base * (0.5 + 0.5 * (0.65 / 0.8)), 4);
        expect(ambienceGain.gain.evaluateAt(3.15)).toBeCloseTo(base, 5);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'does not resurrect cancelled victory-fanfare 0.35x deep duck after setAmbienceVolume(0.4) (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      const scaledBase = AUDIO_GAIN_DEFAULTS.ambience * 0.4; // 0.10

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        const sb1 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.3 }));
        const sb2 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.55 }));
        const vf = captureNewestVoice(audio, () =>
          audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
        );
        scheduleFutureNormalVoices(audio, 21, 0.95, 1.95);
        expect(internals.activeVoices.size).toBe(24);

        // t = 2.05: changing ambience volume cancels all scheduled ducks
        ctx.currentTime = 2.05;
        audio.setAmbienceVolume(0.4);

        // t = 2.10: boss-charge (+0.05s) + hit-heavy (+0.85s) evicts both shield-breaks
        ctx.currentTime = 2.1;
        expect(audio.playBossChargeSfx({ delaySec: 0.05 })).toBe(true);
        expect(sb1.disposed).toBe(true);
        expect(audio.playCue('hit-heavy', { delaySec: 0.85 })).toBe(true);
        expect(sb2.disposed).toBe(true);
        expect(vf.disposed).toBe(false);

        const gainAt3 = ambienceGain.gain.evaluateAt(3.0);
        expect(gainAt3).toBeGreaterThan(scaledBase * 0.8);
        expect(gainAt3).toBeCloseTo(scaledBase * (0.5 + 0.5 * (0.65 / 0.8)), 4);
        expect(ambienceGain.gain.evaluateAt(3.15)).toBeCloseTo(scaledBase, 5);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it('does not resurrect cancelled victory-fanfare 0.35x deep duck after setSfxVolume(0)->setSfxVolume(1)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      const sb1 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.3 }));
      const sb2 = captureNewestVoice(audio, () => audio.playCue('shield-break', { delaySec: 0.55 }));
      const vf = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
      );
      scheduleFutureNormalVoices(audio, 21, 0.95, 1.95);
      expect(internals.activeVoices.size).toBe(24);

      ctx.currentTime = 2.05;
      audio.setSfxVolume(0);

      ctx.currentTime = 2.1;
      audio.setSfxVolume(1);
      expect(audio.playBossChargeSfx({ delaySec: 0.05 })).toBe(true);
      expect(sb1.disposed).toBe(true);
      expect(audio.playCue('hit-heavy', { delaySec: 0.85 })).toBe(true);
      expect(sb2.disposed).toBe(true);
      expect(vf.disposed).toBe(false);

      const gainAt3 = ambienceGain.gain.evaluateAt(3.0);
      expect(gainAt3).toBeGreaterThan(base * 0.8);
      expect(gainAt3).toBeCloseTo(base * (0.5 + 0.5 * (0.65 / 0.8)), 4);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('does not resurrect pre-mute victory-fanfare 0.35x deep duck even when evicting a newly scheduled post-unmute ducking voice', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      // Pre-mute victory-fanfare (+0.80s -> 2.80, 0.35x) + 22 later normal voices (>= 2.95)
      const vf = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
      );
      scheduleFutureNormalVoices(audio, 22, 0.95, 1.95);
      expect(internals.activeVoices.size).toBe(23);

      // Mute clears all scheduled ducks and active voice duck metadata
      ctx.currentTime = 2.05;
      audio.setMuted(true);
      expect(vf.duckStartSec).toBeUndefined();
      expect(vf.duckRatio).toBeUndefined();

      // Unmute and schedule a fresh post-unmute shield-break (+0.30s -> 2.40, 0.50x) as the 24th voice
      ctx.currentTime = 2.1;
      audio.setMuted(false);
      const freshShieldBreak = captureNewestVoice(audio, () =>
        audio.playCue('shield-break', { delaySec: 0.3 }),
      );
      expect(internals.activeVoices.size).toBe(24);

      // 25th voice evicts freshShieldBreak (whose duckStartSec=2.40 IS valid, forcing full cancelEvictedFutureVoiceDuck rebuild)
      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(freshShieldBreak.disposed).toBe(true);
      expect(vf.disposed).toBe(false);

      // Neither freshShieldBreak (2.40..2.60) nor pre-mute victory-fanfare (2.80..3.00) may dip ambience
      expect(ambienceGain.gain.evaluateAt(2.6)).toBeCloseTo(base, 5);
      expect(ambienceGain.gain.evaluateAt(3.0)).toBeCloseTo(base, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [P1-3] [R41-5b] Exact 0.26s boundary preserves 3-hero 0.72x anti-stack attenuation
// =============================================================================

describe('[P1-3] [R41-5b] pairedHeroEntries prune window preserves 0.26s boundary 3-hero 0.72x anti-stack while pruning stale > 0.27s entries', () => {
  it.each([0.26, 0.2599995])(
    'keeps bind-success at delta=%ss so countConcurrentOtherHeroVoices=2 applies exact 0.72x attenuation to unlock-chime',
    (deltaSec) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);

      try {
        expect(audio.unlock()).toBe(true);

        // Hero 1: bind-success at t = 1.000
        expect(audio.playCue('bind-success')).toBe(true);
        // Hero 2: boss-gong at t = 1.022 (staggered or explicitly scheduled at +0.022s)
        expect(audio.playCue('boss-gong', { delaySec: 0.022 })).toBe(true);

        // Advance to exact 0.26s (or 0.2599995s) boundary after bind-success
        ctx.advanceTime(deltaSec);

        const oscCountBefore = ctx.oscillators.length;
        expect(audio.playCue('unlock-chime')).toBe(true);

        // bind-success entry MUST NOT have been pruned before countConcurrentOtherHeroVoices
        const bindEntries = internals.cueStackEntries.get('bind-success') ?? [];
        expect(bindEntries.length).toBe(1);

        // First partial of unlock-chime has nominal peak 0.145; 3-hero anti-stack applies exact 0.72x
        const peak = getLatestUnlockChimeFirstPartialPeak(ctx, oscCountBefore);
        expect(peak).toBeCloseTo(0.145 * 0.72, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it('prunes stale historical bind-success entries with delta > 0.27s before paired-hero scan', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // Historical bind-success at t = 1.000 and boss-gong at t = 1.022
      expect(audio.playCue('bind-success')).toBe(true);
      expect(audio.playCue('boss-gong', { delaySec: 0.022 })).toBe(true);

      // Advance > 0.27s (t = 1.28): bind-success is stale (delta = 0.28s > 0.26s)
      ctx.advanceTime(0.28);

      const oscCountBefore = ctx.oscillators.length;
      expect(audio.playCue('unlock-chime')).toBe(true);

      // Stale bind-success entries must be completely pruned to 0 before scanning
      const bindEntries = internals.cueStackEntries.get('bind-success') ?? [];
      expect(bindEntries.length).toBe(0);

      // Only boss-gong (delta = 0.258s) remains concurrent (< 2 other heroes), so no 0.72x cut
      const peak = getLatestUnlockChimeFirstPartialPeak(ctx, oscCountBefore);
      expect(peak).toBeCloseTo(0.145, 6);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [P2-1] playUnitDefeat carries 'hero' priority (Tier 3 protection)
// =============================================================================

describe('[P2-1] playUnitDefeat carries hero priority during all-future 24-voice eviction', () => {
  it('protects an earlier future unit-defeat (Tier 3) while evicting a later future normal voice (Tier 2)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // Earliest future voice is unit-defeat at t = 2.10
      const unitDefeatVoice = captureNewestVoice(audio, () =>
        audio.playCue('unit-defeat', { delaySec: 0.1 }),
      );

      // 23 later future normal voices starting at t = 2.25..3.95
      const normalVoices = scheduleFutureNormalVoices(audio, 23, 0.25, 1.95);
      expect(internals.activeVoices.size).toBe(24);

      // 25th future normal voice must evict normalVoices[0] (Tier 2, t = 2.25), NOT unitDefeatVoice (Tier 3, t = 2.10)
      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(internals.activeVoices.size).toBe(24);
      expect(unitDefeatVoice.priority).toBe('hero');
      expect(unitDefeatVoice.disposed).toBe(false);
      expect(internals.activeVoices.has(unitDefeatVoice)).toBe(true);
      expect(normalVoices[0]!.disposed).toBe(true);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [P2-2] Same-timestamp different-duckRatio eviction preserves surviving deep-duck record
// =============================================================================

describe('[P2-2] removeTrackedDuckRecord never deletes a surviving voice deep-duck record with a different ratio at the same timestamp', () => {
  it('preserves surviving 0.35x deep-duck record at the same timestamp when evicting a 0.50x voice whose own entry is absent', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      // Both clamp to the 2.0s event horizon (startSec = 4.00) with distinct duck ratios (0.50 vs 0.35)
      const vaultAlarm = captureNewestVoice(audio, () => audio.playVaultAlarmSfx({ delaySec: 2.0 }));
      const victoryFanfare = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 2.0 }),
      );
      expect(vaultAlarm.startSec).toBeCloseTo(4.0, 6);
      expect(vaultAlarm.duckRatio).toBeCloseTo(0.5, 6);
      expect(victoryFanfare.startSec).toBeCloseTo(4.0, 6);
      expect(victoryFanfare.duckRatio).toBeCloseTo(0.35, 6);

      // Advance time by 1.4s (t = 3.40) so 4.00 is still future (+0.60s) and 22 subsequent normal voices
      // spread cleanly across delaySec 0.65..1.98 (startSec 4.05..5.38 > 4.00) without cap collisions.
      ctx.advanceTime(1.4);
      scheduleFutureNormalVoices(audio, 22, 0.65, 1.98);
      expect(internals.activeVoices.size).toBe(24);

      // Simulate the 0.50x entry already having rolled out of recentDeepDuckTimesSec while the
      // surviving victory-fanfare's (4.00, 0.35) entry remains tracked at the exact same timestamp.
      const idx50 = internals.recentDeepDuckRatios.findIndex((r) => Math.abs(r - 0.5) <= 1e-6);
      expect(idx50).toBeGreaterThanOrEqual(0);
      internals.recentDeepDuckTimesSec.splice(idx50, 1);
      internals.recentDeepDuckRatios.splice(idx50, 1);
      expect(internals.recentDeepDuckTimesSec).toEqual([4.0]);
      expect(internals.recentDeepDuckRatios).toEqual([0.35]);

      // Evict vault-alarm (4.00, 0.50): MUST NOT delete the surviving (4.00, 0.35) deep-duck record!
      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(vaultAlarm.disposed).toBe(true);
      expect(victoryFanfare.disposed).toBe(false);

      expect(internals.recentDeepDuckTimesSec.length).toBe(1);
      expect(internals.recentDeepDuckTimesSec[0]).toBeCloseTo(4.0, 6);
      expect(internals.recentDeepDuckRatios[0]).toBeCloseTo(0.35, 6);
      expect(ambienceGain.gain.evaluateAt(4.2)).toBeCloseTo(base * 0.35, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});
