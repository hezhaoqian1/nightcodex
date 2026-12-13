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
        const nextPoint = this.schedule.find((pt) => pt.time > cancelTime);
        const held = this.evaluateAt(cancelTime);
        this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
        const heldKind: ScheduledPoint['kind'] =
          nextPoint?.kind === 'linear'
            ? 'linear'
            : nextPoint?.kind === 'exp'
              ? 'exp'
              : 'hold';
        this.insertPoint({ kind: heldKind, value: held, time: cancelTime });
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
    this.currentTime = options?.initialTimeSec ?? 1.0;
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

interface AmbienceDuckKnotView {
  readonly time: number;
  readonly value: number;
  readonly kind: 'set' | 'linear';
  readonly isVolumeRampAnchor?: boolean;
}

interface CueStackEntryView {
  readonly requestedSec: number;
  readonly scheduledSec: number;
  readonly elementKey: string;
}

interface EventVoiceStackEntryView {
  readonly requestedSec: number;
  readonly scheduledSec: number;
}

interface SynthInternals {
  readonly ambienceGain: MockGainNode | null;
  readonly sfxGain: MockGainNode | null;
  readonly activeVoices: Set<TrackedVoiceView>;
  readonly ambienceDuckKnots: AmbienceDuckKnotView[];
  readonly ambienceVolumeRamp: VolumeRampView | null;
  readonly recentDeepDuckTimesSec: number[];
  readonly recentDeepDuckRatios: number[];
  readonly cueStackEntries: Map<string, CueStackEntryView[]>;
  readonly eventVoiceStackEntries: Map<string, EventVoiceStackEntryView[]>;
  ambienceGainDesynced: boolean;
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

function getLatestUnlockChimeMetrics(
  ctx: StrictMockAudioContext,
  startOscIndex: number,
): { readonly startSec: number; readonly firstPartialPeak: number } {
  const addedOscs = ctx.oscillators.slice(startOscIndex);
  expect(addedOscs.length).toBeGreaterThanOrEqual(3);
  const firstOsc = addedOscs[0]!;
  expect(firstOsc.startTime).not.toBeNull();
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
  return {
    startSec: firstOsc.startTime!,
    firstPartialPeak: linearAttack.value,
  };
}

function getLatestBindSuccessFirstNotePeak(
  ctx: StrictMockAudioContext,
  startOscIndex: number,
): number {
  const addedOscs = ctx.oscillators.slice(startOscIndex);
  expect(addedOscs.length).toBeGreaterThanOrEqual(4);
  const firstOsc = addedOscs[0]!;
  const gainNode = firstOsc.recordedConnections.find(
    (node): node is MockGainNode => node instanceof MockGainNode,
  );
  if (gainNode === undefined) {
    throw new Error('Expected bind-success oscillator to connect to a GainNode');
  }
  const linearAttack = gainNode.gain.events.find((ev) => ev.kind === 'linearRampToValueAtTime');
  if (linearAttack === undefined || linearAttack.value === null) {
    throw new Error('Expected bind-success partial gain linear attack ramp');
  }
  return linearAttack.value;
}

function getEventVoiceWrapperGainScale(
  voice: TrackedVoiceView,
  sfxGain: MockGainNode,
): number {
  const firstNode = voice.nodes[0] as unknown as MockAudioNode | undefined;
  if (firstNode instanceof MockGainNode && firstNode.recordedConnections.includes(sfxGain)) {
    return firstNode.gain.evaluateAt(voice.startSec);
  }
  return 1.0;
}

// =============================================================================
// [R45-3] Hero cue & climax hero event self-pruning retains >= 0.26s window
//         while strictly keeping same-key cap/overlap checks at policy.capWindowSec
// =============================================================================

describe('[R45-3] Hero self-queue retention preserves 0.26s paired stagger & 3-hero attenuation without inflating same-key capWindowSec', () => {
  it('retains t=0.00 bind-success across a t=0.23 delayed same-key plan so t=0.24 unlock-chime still paired-staggers to +0.26s with 0.85x gain', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // t = 1.00: Hero 1 bind-success
      expect(audio.playCue('bind-success')).toBe(true);

      // t = 1.23 (+0.23s in [0.22s, 0.26s)): delayed same-key bind-success scheduled far out at 1.73s.
      // Self-prune runs with pruneRefSec = 1.23; must retain t = 1.00 entry for 0.26s hero coordination.
      ctx.currentTime = 1.23;
      expect(audio.playCue('bind-success', { delaySec: 0.5 })).toBe(true);

      const bindEntries = internals.cueStackEntries.get('bind-success') ?? [];
      expect(bindEntries.length).toBe(2);
      expect(bindEntries[0]!.scheduledSec).toBeCloseTo(1.0, 6);
      expect(bindEntries[1]!.scheduledSec).toBeCloseTo(1.73, 6);

      // t = 1.24 (+0.24s after t = 1.00, 0.49s before 1.73): unlock-chime must see t = 1.00
      // and paired-stagger to 1.00 + 0.26 = 1.26 with 0.85x paired attenuation.
      ctx.currentTime = 1.24;
      const oscIndexBefore = ctx.oscillators.length;
      expect(audio.playCue('unlock-chime')).toBe(true);

      const metrics = getLatestUnlockChimeMetrics(ctx, oscIndexBefore);
      expect(metrics.startSec).toBeCloseTo(1.26, 5);
      expect(metrics.firstPartialPeak).toBeCloseTo(0.145 * 0.85, 6);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('retains t=0.00 bind-success across a t=0.23 self-prune so t=0.24 unlock-chime with boss-gong applies both 0.85x paired stagger and 0.72x 3-hero attenuation', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // Hero 1: bind-success at t = 1.000
      expect(audio.playCue('bind-success')).toBe(true);
      // Hero 2: boss-gong at t = 1.022
      expect(audio.playCue('boss-gong', { delaySec: 0.022 })).toBe(true);

      // t = 1.23: delayed same-key bind-success at 1.73 triggers bind-success self-prune
      ctx.currentTime = 1.23;
      expect(audio.playCue('bind-success', { delaySec: 0.5 })).toBe(true);
      expect((internals.cueStackEntries.get('bind-success') ?? []).length).toBe(2);

      // t = 1.24: Hero 3 unlock-chime sees both bind-success (1.000) & boss-gong (1.022)
      ctx.currentTime = 1.24;
      const oscIndexBefore = ctx.oscillators.length;
      expect(audio.playCue('unlock-chime')).toBe(true);

      const metrics = getLatestUnlockChimeMetrics(ctx, oscIndexBefore);
      expect(metrics.startSec).toBeCloseTo(1.26, 5);
      expect(metrics.firstPartialPeak).toBeCloseTo(0.145 * 0.85 * 0.72, 6);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('does NOT falsely block or attenuate same-key bind-success at delta=0.23s > policy.capWindowSec (0.22s)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);

      // First verify cap-2 does not miscount an entry at 0.23s > 0.22s:
      expect(audio.playCue('bind-success')).toBe(true); // t = 1.00
      ctx.currentTime = 1.05;
      expect(audio.playCue('bind-success')).toBe(true); // t = 1.05 (2 in 0.22s window)
      ctx.currentTime = 1.1;
      expect(audio.playCue('bind-success')).toBe(false); // blocked by maxVoicesInWindow = 2

      // At t = 1.23, t = 1.00 is 0.23s old (> 0.22s capWindowSec) so only t = 1.05 counts in capWindowSec:
      ctx.currentTime = 1.23;
      expect(audio.playCue('bind-success')).toBe(true);

      // Verify single repeat at 0.23s gets full unity gain (no 0.62x overlap attenuation) while retaining prior entry:
      ctx.currentTime = 3.0;
      expect(audio.playCue('bind-success')).toBe(true); // t = 3.00
      ctx.currentTime = 3.23;
      const oscIndexBefore = ctx.oscillators.length;
      expect(audio.playCue('bind-success')).toBe(true); // t = 3.23 (> 0.22s)

      const firstNotePeak = getLatestBindSuccessFirstNotePeak(ctx, oscIndexBefore);
      expect(firstNotePeak).toBeCloseTo(0.103, 6);
      const entries = internals.cueStackEntries.get('bind-success') ?? [];
      expect(entries.length).toBe(2);
      expect(entries[0]!.scheduledSec).toBeCloseTo(3.0, 6);
      expect(entries[1]!.scheduledSec).toBeCloseTo(3.23, 6);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('retains climax hero event boss-charge across [0.22s, 0.26s) self-prune for 3-hero 0.72x boss-interrupt-payoff while preserving 0.22s same-key cap/unity gain', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);

    try {
      expect(audio.unlock()).toBe(true);
      const sfxGain = internals.sfxGain!;

      // Hero 1 (climax event): boss-charge at t = 1.00
      expect(audio.playBossChargeSfx()).toBe(true);
      // Hero 2 (hero cue): boss-gong at t = 1.03
      ctx.currentTime = 1.03;
      expect(audio.playCue('boss-gong')).toBe(true);

      // t = 1.23 (+0.23s in [0.22s, 0.26s)): delayed same-key boss-charge at 1.83 triggers self-prune
      ctx.currentTime = 1.23;
      expect(audio.playBossChargeSfx({ delaySec: 0.6 })).toBe(true);

      const chargeEntries = internals.eventVoiceStackEntries.get('boss-charge') ?? [];
      expect(chargeEntries.length).toBe(2);
      expect(chargeEntries[0]!.scheduledSec).toBeCloseTo(1.0, 6);
      expect(chargeEntries[1]!.scheduledSec).toBeCloseTo(1.83, 6);

      // t = 1.24: Hero 3 boss-interrupt-payoff sees both boss-charge (1.00) & boss-gong (1.03) -> 0.72x
      ctx.currentTime = 1.24;
      const payoffVoice = captureNewestVoice(audio, () => audio.playBossInterruptPayoffSfx());
      expect(getEventVoiceWrapperGainScale(payoffVoice, sfxGain)).toBeCloseTo(0.72, 6);

      // Verify same-key boss-charge cap (capWindowSec = 0.22, maxVoicesInWindow = 2) is NOT inflated:
      ctx.currentTime = 4.0;
      expect(audio.playBossChargeSfx()).toBe(true); // t = 4.00
      ctx.currentTime = 4.05;
      expect(audio.playBossChargeSfx()).toBe(true); // t = 4.05
      ctx.currentTime = 4.1;
      expect(audio.playBossChargeSfx()).toBe(false); // capped within 0.22s
      ctx.currentTime = 4.23;
      expect(audio.playBossChargeSfx()).toBe(true); // allowed because 4.00 is > 0.22s old

      // Single boss-charge repeat at +0.23s gets unity gain (no 0.64x same-key overlap cut):
      ctx.currentTime = 6.0;
      expect(audio.playBossChargeSfx()).toBe(true);
      ctx.currentTime = 6.23;
      const repeatVoice = captureNewestVoice(audio, () => audio.playBossChargeSfx());
      expect(getEventVoiceWrapperGainScale(repeatVoice, sfxGain)).toBeCloseTo(1.0, 6);

      // Stale > 0.27s boss-charge entry IS still pruned cleanly:
      ctx.currentTime = 8.0;
      expect(audio.playBossChargeSfx()).toBe(true);
      ctx.currentTime = 8.28;
      expect(audio.playBossChargeSfx({ delaySec: 0.5 })).toBe(true);
      const prunedEntries = internals.eventVoiceStackEntries.get('boss-charge') ?? [];
      expect(prunedEntries.length).toBe(1);
      expect(prunedEntries[0]!.scheduledSec).toBeCloseTo(8.78, 6);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});

// =============================================================================
// [R45-4] Spliced upward ambienceVolumeRamp anchor must NOT be treated as active
//         immediate duck on future voice eviction (Chrome + Safari dual path)
// =============================================================================

describe('[R45-4] cancelEvictedFutureVoiceDuck skips spliced volume-ramp anchor so upward ramp finishes in 15ms instead of 450ms', () => {
  it.each([false, true])(
    'reaches full 0.25 by t=1.025 (never 450ms) when evicting a future ducking voice spliced mid-ramp (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0, omitCancelAndHold });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        ambienceVolume: 0.2,
      });
      const internals = getInternals(audio);
      const targetBase = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;
        expect(ambienceGain.gain.evaluateAt(1.0)).toBeCloseTo(targetBase * 0.2, 6); // 0.05

        // t = 1.000: upward volume ramp 0.05 -> 0.25 over 15ms (1.000..1.015)
        audio.setAmbienceVolume(1.0);
        expect(internals.ambienceVolumeRamp).not.toBeNull();
        expect(internals.ambienceVolumeRamp!.endSec).toBeCloseTo(1.015, 6);

        // t = 1.005: schedule future ducking voice with delaySec = 0.005 (startSec = 1.010),
        // which splices ambienceVolumeRamp start (t=1.000, 0.05) into ambienceDuckKnots[0].
        ctx.currentTime = 1.005;
        const splicedFutureDuckVoice = captureNewestVoice(audio, () =>
          audio.playCue('shield-break', { delaySec: 0.005 }),
        );
        expect(splicedFutureDuckVoice.startSec).toBeCloseTo(1.01, 6);
        expect(internals.ambienceVolumeRamp).toBeNull();
        expect(internals.ambienceDuckKnots.length).toBeGreaterThanOrEqual(4);
        expect(internals.ambienceDuckKnots[0]!.time).toBeCloseTo(1.0, 6);
        expect(internals.ambienceDuckKnots[0]!.isVolumeRampAnchor).toBe(true);

        // Fill remaining 23 voice slots with later non-ducking normal future voices (startSec >= 1.20)
        scheduleFutureNormalVoices(audio, 23, 0.2, 1.9);
        expect(internals.activeVoices.size).toBe(24);

        // t = 1.006: still before 1.010 - 1e-3, so 25th voice evicts splicedFutureDuckVoice!
        ctx.currentTime = 1.006;
        const expectedGainAt1006 = 0.05 + (0.25 - 0.05) * (0.006 / 0.015); // 0.13
        expect(ambienceGain.gain.evaluateAt(1.006)).toBeCloseTo(expectedGainAt1006, 6);

        captureNewestVoice(audio, () => audio.playBuffGainSfx({ delaySec: 1.95 }));
        expect(splicedFutureDuckVoice.disposed).toBe(true);
        expect(internals.activeVoices.size).toBe(24);

        // Continuous anchor at eviction moment (zero step click)
        expect(ambienceGain.gain.evaluateAt(1.006)).toBeCloseTo(expectedGainAt1006, 6);
        // Short 15ms ramp completes by t = 1.021 -> at t = 1.025 gain is already exact 0.25!
        expect(ambienceGain.gain.evaluateAt(1.021)).toBeCloseTo(targetBase, 6);
        expect(ambienceGain.gain.evaluateAt(1.025)).toBeCloseTo(targetBase, 6);
        // Evicted shield-break duck at 1.010..1.210 must not dip ambience
        expect(ambienceGain.gain.evaluateAt(1.21)).toBeCloseTo(targetBase, 6);
        expect(internals.ambienceDuckKnots.length).toBe(0);
        expect(internals.ambienceVolumeRamp).not.toBeNull();
        expect(internals.ambienceVolumeRamp!.endSec).toBeCloseTo(1.021, 6);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );

  it.each([false, true])(
    'keeps genuine active immediate duck on smooth 450ms recovery (not 15ms snap) when a future ducking voice is evicted (omitCancelAndHold=%s)',
    (omitCancelAndHold) => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0, omitCancelAndHold });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      const internals = getInternals(audio);
      const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

      try {
        expect(audio.unlock()).toBe(true);
        expect(audio.startAmbience('normal')).toBe(true);
        const ambienceGain = internals.ambienceGain!;

        // t = 1.000: genuine immediate hero duck (boss-gong: Tier 1 started hero, 0.5x duck 1.0->1.2->2.0)
        const activeHeroDuck = captureNewestVoice(audio, () => audio.playCue('boss-gong'));
        expect(activeHeroDuck.priority).toBe('hero');

        // Advance to t = 1.300 (mid-recovery of genuine immediate duck, live gain ~ 0.140625)
        ctx.currentTime = 1.3;
        // Clear tracker arrays to prove the real immediate duck knot itself (not isVolumeRampAnchor)
        // triggers the 450ms smooth recovery branch.
        internals.recentDeepDuckTimesSec.length = 0;
        internals.recentDeepDuckRatios.length = 0;

        // Fill remaining 23 slots with future normal voices, earliest being future shield-break (+0.40s -> 1.70)
        const futureShieldBreak = captureNewestVoice(audio, () =>
          audio.playCue('shield-break', { delaySec: 0.4 }),
        );
        scheduleFutureNormalVoices(audio, 22, 0.55, 1.95);
        expect(internals.activeVoices.size).toBe(24);

        // Evict futureShieldBreak (Tier 2 normal future; activeHeroDuck is Tier 1 started hero, wait:
        // Tier 1 is evicted before Tier 2! To evict futureShieldBreak while keeping activeHeroDuck alive,
        // dispose activeHeroDuck's voice or let it finish before t=1.300 while its ambience duck tail
        // is still recovering at t=1.300!).
        // Simulate activeHeroDuck finishing at t = 1.300 via onended while its 1.0s ambience duck tail is active:
        internals.activeVoices.delete(activeHeroDuck);
        // Refill 24th slot with another later normal future voice
        captureNewestVoice(audio, () => audio.playBuffGainSfx({ delaySec: 1.96 }));
        expect(internals.activeVoices.size).toBe(24);

        // 25th voice evicts futureShieldBreak (Tier 2 earliest future normal at t = 1.70)
        captureNewestVoice(audio, () => audio.playBuffGainSfx({ delaySec: 1.98 }));
        expect(futureShieldBreak.disposed).toBe(true);

        // Smooth 450ms recovery from t = 1.300 -> t = 1.750:
        // At t = 1.325 (+25ms), gain MUST still be recovering well below base (NOT snapped to 0.25 in 15ms!).
        const gainAt1300 = base * (0.5 + 0.5 * (0.1 / 0.8)); // 0.140625
        const expectedAt1325 = gainAt1300 + (base - gainAt1300) * (0.025 / 0.45);
        expect(ambienceGain.gain.evaluateAt(1.325)).toBeCloseTo(expectedAt1325, 5);
        expect(ambienceGain.gain.evaluateAt(1.325)).toBeLessThan(base * 0.7);
        expect(ambienceGain.gain.evaluateAt(1.75)).toBeCloseTo(base, 5);
        expect(ctx.violations).toEqual([]);
      } finally {
        audio.dispose();
      }
    },
  );
});

// =============================================================================
// [R42-6 P2-A] Clock regression clears activeVoices duck metadata across all 3
//              hasAmbienceClockRegressed paths so old-epoch future victory-fanfare
//              never resurrects a ghost 0.35x duck on 24-voice eviction
// =============================================================================

describe('[R42-6 P2-A] hasAmbienceClockRegressed clears activeVoices duck metadata to prevent ghost 0.35x duck resurrection', () => {
  it('prevents ghost 0.35x victory-fanfare duck resurrection after clock regression handled in duckAmbience', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience; // 0.25

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      // Old clock epoch (t = 10.0): schedule future victory-fanfare (+0.80s -> 10.80, 0.35x)
      // plus 22 later normal future voices (10.95..11.95). Total 23 active voices.
      const oldEpochVictory = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
      );
      expect(oldEpochVictory.duckStartSec).toBeCloseTo(10.8, 6);
      expect(oldEpochVictory.duckRatio).toBeCloseTo(0.35, 6);
      scheduleFutureNormalVoices(audio, 22, 0.95, 1.95);
      expect(internals.activeVoices.size).toBe(23);

      // Clock regresses to new epoch (t = 2.0 < 10.0 - 0.5)
      ctx.currentTime = 2.0;

      // Schedule fresh new-epoch future ducking voice (shield-break +0.30s -> 2.30, 0.50x).
      // duckAmbience detects hasAmbienceClockRegressed(2.0), resets knots, and must wipe oldEpochVictory metadata!
      const freshShieldBreak = captureNewestVoice(audio, () =>
        audio.playCue('shield-break', { delaySec: 0.3 }),
      );
      expect(internals.activeVoices.size).toBe(24);
      expect(oldEpochVictory.duckStartSec).toBeUndefined();
      expect(oldEpochVictory.duckRatio).toBeUndefined();
      expect(freshShieldBreak.duckStartSec).toBeCloseTo(2.3, 6);

      // 25th voice evicts freshShieldBreak (Tier 2 earliest normal future at 2.30; oldEpochVictory is Tier 3 hero)
      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(freshShieldBreak.disposed).toBe(true);
      expect(oldEpochVictory.disposed).toBe(false);

      // Neither evicted freshShieldBreak (2.50) nor old-epoch victory-fanfare (11.00) may resurrect a duck!
      expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 5);
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('prevents ghost 0.35x victory-fanfare duck resurrection after clock regression handled in resyncDesyncedAmbienceGain', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      // Old epoch (t = 10.0): future victory-fanfare (10.80, 0.35x) + 22 later normal future voices
      const oldEpochVictory = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.8 }),
      );
      scheduleFutureNormalVoices(audio, 22, 0.95, 1.95);
      expect(internals.activeVoices.size).toBe(23);

      // Simulate desynced ambienceGain, then regress clock to t = 2.0 and trigger resyncDesyncedAmbienceGain
      internals.ambienceGainDesynced = true;
      ctx.currentTime = 2.0;
      audio.setReducedStimulus(false);

      expect(oldEpochVictory.duckStartSec).toBeUndefined();
      expect(oldEpochVictory.duckRatio).toBeUndefined();

      // New-epoch future ducking voice evicted by 25th voice must NOT resurrect old-epoch 0.35x duck
      const freshShieldBreak = captureNewestVoice(audio, () =>
        audio.playCue('shield-break', { delaySec: 0.3 }),
      );
      expect(internals.activeVoices.size).toBe(24);
      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(freshShieldBreak.disposed).toBe(true);
      expect(oldEpochVictory.disposed).toBe(false);

      expect(ambienceGain.gain.evaluateAt(2.5)).toBeCloseTo(base, 5);
      expect(ambienceGain.gain.evaluateAt(11.0)).toBeCloseTo(base, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('prevents ghost 0.35x victory-fanfare duck resurrection after clock regression handled in pruneFutureScheduledStateAfter', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = getInternals(audio);
    const base = AUDIO_GAIN_DEFAULTS.ambience;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      const ambienceGain = internals.ambienceGain!;

      // Schedule victory-fanfare at t = 2.00 (startSec = 2.00, duckStartSec = 2.00, duckRatio = 0.35)
      const oldEpochVictory = captureNewestVoice(audio, () =>
        audio.playVictoryFanfare({ isFinalBoss: true }),
      );
      expect(oldEpochVictory.duckStartSec).toBeCloseTo(2.0, 6);

      // Advance clock to t = 10.0 and duck ambience so lastDuckCtxSec = 10.0
      ctx.currentTime = 10.0;
      expect(audio.playCue('shield-break')).toBe(true);

      // Clock regresses to t = 1.99 (< 10.0 - 0.5 -> clockRegressed = true; cancelCutoffSec = 2.01 keeps
      // oldEpochVictory at startSec = 2.00 alive, while 2.00 > 1.99 + 1e-3 would otherwise be seen as future!)
      ctx.currentTime = 1.99;
      audio.setReducedStimulus(true);

      expect(oldEpochVictory.disposed).toBe(false);
      expect(oldEpochVictory.duckStartSec).toBeUndefined();
      expect(oldEpochVictory.duckRatio).toBeUndefined();

      // Re-enable normal mode at t = 1.99, fill 24 voices with a new-epoch future shield-break at 2.29,
      // then evict it via 25th voice.
      audio.setReducedStimulus(false);
      const freshShieldBreak = captureNewestVoice(audio, () =>
        audio.playCue('shield-break', { delaySec: 0.3 }),
      );
      scheduleFutureNormalVoices(audio, 22, 0.45, 1.95);
      expect(internals.activeVoices.size).toBe(24);

      captureNewestVoice(audio, () => audio.playCue('hit-heavy', { delaySec: 0.85 }));
      expect(freshShieldBreak.disposed).toBe(true);
      expect(oldEpochVictory.disposed).toBe(false);

      // Old-epoch victory-fanfare trough at t = 2.20 must NOT resurrect a 0.35x ghost duck!
      expect(ambienceGain.gain.evaluateAt(2.2)).toBeCloseTo(base, 5);
      expect(ambienceGain.gain.evaluateAt(2.49)).toBeCloseTo(base, 5);
      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });
});
