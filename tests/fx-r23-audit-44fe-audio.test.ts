import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NightcodexAudio,
  PENTATONIC_A_HZ,
  PENTATONIC_D_HZ,
  type SfxCueId,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Strict Nyquist-Enforcing WebAudio Harness (zero `any`, zero ctor param props)
// - Enforces finite positive frequency writes AND throws RangeError whenever
//   any OscillatorNode.frequency or BiquadFilterNode.frequency write exceeds
//   `sampleRate * 0.45` (mirroring strict low-sample-rate WebAudio validators).
// =============================================================================

type ParamEventKind =
  | 'valueSet'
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

interface FrequencyConstraint {
  readonly label: string;
  readonly getNyquistCap: () => number;
}

class StrictNyquistAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly writtenValues: number[] = [];

  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;
  private readonly freqConstraint: FrequencyConstraint | null;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    freqConstraint: FrequencyConstraint | null = null,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
    this.onViolation = onViolation;
    this.freqConstraint = freqConstraint;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (typeof next !== 'number' || !Number.isFinite(next)) {
      const msg = `Non-finite WebIDL float write AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.validateFrequency('valueSet', next);
    this.intrinsicValue = next;
    this.writtenValues.push(next);
    this.events.push({ kind: 'valueSet', value: next, time: this.getCurrentTime() });
  }

  public get rawIntrinsicValue(): number {
    return this.intrinsicValue;
  }

  public setValueAtTime(value: number, startTime: number): StrictNyquistAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.validateFrequency('setValueAtTime', value);
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): StrictNyquistAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid linearRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.validateFrequency('linearRampToValueAtTime', value);
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictNyquistAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid exponentialRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const prevValue = this.getPrecedingValueBefore(endTime);
    if (prevValue <= 0) {
      const msg = `exponentialRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name} requires positive preceding value, got ${String(prevValue)}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.validateFrequency('exponentialRampToValueAtTime', value);
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): StrictNyquistAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelAndHoldAtTime(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const held = this.evaluateAt(cancelTime);
    this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
    this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
    this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): StrictNyquistAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelScheduledValues(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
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
        if (point.time <= prevTime) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp') {
        if (point.time <= prevTime || prevValue <= 0 || point.value <= 0) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }
      return prevValue;
    }
    return prevValue;
  }

  private validateFrequency(op: string, hz: number): void {
    if (this.freqConstraint === null) {
      return;
    }
    const cap = this.freqConstraint.getNyquistCap();
    if (hz <= 0 || hz > cap + 1e-12) {
      const msg = `${this.freqConstraint.label} ${op}(${hz}Hz) exceeded Nyquist cap ${cap}Hz`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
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

type ConnectionTarget = MockAudioNode | StrictNyquistAudioParam;

class MockAudioNode {
  public readonly nodeKind: string;
  public readonly activeConnections = new Set<ConnectionTarget>();
  public readonly connectionHistory: ConnectionTarget[] = [];
  public disconnectCount = 0;

  constructor(nodeKind: string) {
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

class MockGainNode extends MockAudioNode {
  public readonly gain: StrictNyquistAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictNyquistAudioParam('gain', 1, getCurrentTime, onViolation);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictNyquistAudioParam;
  public readonly Q: StrictNyquistAudioParam;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    freqConstraint: FrequencyConstraint | null,
  ) {
    super('biquadFilter');
    this.frequency = new StrictNyquistAudioParam(
      'filter.frequency',
      350,
      getCurrentTime,
      onViolation,
      freqConstraint,
    );
    this.Q = new StrictNyquistAudioParam('filter.Q', 1, getCurrentTime, onViolation);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictNyquistAudioParam;
  public readonly knee: StrictNyquistAudioParam;
  public readonly ratio: StrictNyquistAudioParam;
  public readonly attack: StrictNyquistAudioParam;
  public readonly release: StrictNyquistAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('compressor');
    this.threshold = new StrictNyquistAudioParam('threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictNyquistAudioParam('knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictNyquistAudioParam('ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictNyquistAudioParam('attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictNyquistAudioParam('release', 0.25, getCurrentTime, onViolation);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictNyquistAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  private ended = false;
  private readonly getCurrentTime: () => number;

  constructor(
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
    freqConstraint: FrequencyConstraint | null,
  ) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new StrictNyquistAudioParam(
      'osc.frequency',
      440,
      getCurrentTime,
      onViolation,
      freqConstraint,
    );
  }

  public start(when = 0): void {
    if (this.started) throw new Error('Oscillator started twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid osc start(${when})`);
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('Oscillator stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid osc stop(${when})`);
    }
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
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
    this.channels = [];
    for (let i = 0; i < numberOfChannels; i++) {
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

class MockBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  private ended = false;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, offset?: number, duration?: number): void {
    if (this.started) throw new Error('BufferSource started twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid buffer start(${when})`);
    if (offset !== undefined && (!Number.isFinite(offset) || offset < 0)) {
      throw new RangeError(`Invalid buffer offset(${offset})`);
    }
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid buffer duration(${duration})`);
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid buffer stop(${when})`);
    }
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class StrictNyquistAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly violations: string[] = [];

  private readonly enforceNyquist: boolean;

  constructor(options?: {
    readonly initialTimeSec?: number;
    readonly sampleRate?: number;
    readonly enforceNyquist?: boolean;
  }) {
    this.currentTime = options?.initialTimeSec ?? 1.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.enforceNyquist = options?.enforceNyquist ?? true;
  }

  private getNyquistCap(): number {
    return Math.min(18000, this.sampleRate * 0.45);
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const constraint: FrequencyConstraint | null = this.enforceNyquist
      ? {
          label: `BiquadFilterNode[${this.biquadFilters.length}]`,
          getNyquistCap: () => this.getNyquistCap(),
        }
      : null;
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      constraint,
    );
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const constraint: FrequencyConstraint | null = this.enforceNyquist
      ? {
          label: `OscillatorNode[${this.oscillators.length}]`,
          getNyquistCap: () => this.getNyquistCap(),
        }
      : null;
    const node = new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
      constraint,
    );
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const node = new MockCompressorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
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

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

interface CapturedVoice {
  readonly played: boolean;
  readonly oscs: MockOscillatorNode[];
  readonly filters: MockBiquadFilterNode[];
  readonly gains: MockGainNode[];
}

function captureVoice(ctx: StrictNyquistAudioContext, invoke: () => boolean): CapturedVoice {
  const o0 = ctx.oscillators.length;
  const f0 = ctx.biquadFilters.length;
  const g0 = ctx.gains.length;
  const played = invoke();
  return {
    played,
    oscs: ctx.oscillators.slice(o0),
    filters: ctx.biquadFilters.slice(f0),
    gains: ctx.gains.slice(g0),
  };
}

const ALL_CUES: readonly SfxCueId[] = [
  'footstep',
  'ui-click',
  'hit-light',
  'hit-heavy',
  'hit-crit',
  'shield-break',
  'weakness-add',
  'heal',
  'unit-swap',
  'unit-defeat',
  'bind-cast',
  'bind-success',
  'bind-fail',
  'boss-gong',
  'card-flip',
  'unlock-chime',
];

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// 1. AUD-F3 [P1]: Clamp ALL OscillatorNode.frequency writes in src/audio/synth.ts
// =============================================================================

describe('AUD-F3 [P1]: Nyquist clamping of every OscillatorNode.frequency write in synth.ts', () => {
  it('succeeds with ZERO throws and every frequency <= 1080Hz under strict 2400Hz validator across all 16 cues, overlapping detunes, clan payoffs, level-up, secret reveal, and elemental SFX', () => {
    const sampleRate = 2400;
    const nyqCap = sampleRate * 0.45; // 1080Hz

    for (const reducedStimulus of [false, true]) {
      const ctx = new StrictNyquistAudioContext({
        initialTimeSec: 1.0,
        sampleRate,
        enforceNyquist: true,
      });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);

      // 1. Every SfxCueId (including focus/confirm variants and high-bias metal element)
      for (const cue of ALL_CUES) {
        if (cue === 'ui-click') {
          for (const variant of ['focus', 'confirm'] as const) {
            ctx.advanceTime(0.4);
            expect(
              audio.playCue('ui-click', { variant }),
              `ui-click(${variant}) sr=${sampleRate} calm=${String(reducedStimulus)}`,
            ).toBe(true);
          }
          continue;
        }
        ctx.advanceTime(0.5);
        expect(
          audio.playCue(cue, { element: 'metal' }),
          `cue=${cue} sr=${sampleRate} calm=${String(reducedStimulus)}`,
        ).toBe(true);
      }

      // 2. Overlapping anti-stack burst on high-frequency cues (exercises detuneRatio = 1.014)
      for (const highCue of ['hit-crit', 'shield-break', 'bind-success', 'unlock-chime'] as const) {
        ctx.advanceTime(1.5);
        expect(audio.playCue(highCue, { element: 'metal' }), `${highCue}#1`).toBe(true);
        expect(audio.playCue(highCue, { element: 'metal' }), `${highCue}#2 detuned`).toBe(true);
      }

      // 3. All 4 clan payoff battle events (echo, ember, corrode, seal)
      const clanEvents = [
        { kind: 'echo_discharge' as const, effectiveness: null, value: 9 },
        { kind: 'ember_recoil' as const, effectiveness: null, value: 6 },
        { kind: 'corrode_tick' as const, effectiveness: null, value: 5 },
        { kind: 'weakness_add' as const, effectiveness: null, value: 1, label: '印·破' },
      ];
      for (const ev of clanEvents) {
        ctx.advanceTime(0.5);
        expect(audio.playBattleEvent(ev, 'metal'), `clan=${ev.kind}`).toBe(true);
      }

      // 4. Level-up fanfare, secret reveal, and all 5 elemental combat SFX
      ctx.advanceTime(1.0);
      expect(audio.playLevelUpCue()).toBe(true);
      ctx.advanceTime(1.0);
      expect(audio.playSecretRevealSfx()).toBe(true);
      for (const element of ALL_ELEMENTS) {
        ctx.advanceTime(0.5);
        expect(
          audio.playElementalCombatSfx({ element, tier: 'heavy', relation: 'advantage', isCrit: true }),
          `elemental=${element}`,
        ).toBe(true);
      }

      expect(ctx.violations).toEqual([]);
      expect(ctx.oscillators.length).toBeGreaterThan(40);
      for (let i = 0; i < ctx.oscillators.length; i++) {
        const osc = requireDefined(ctx.oscillators[i], `osc[${i}]`);
        expect(osc.frequency.writtenValues.length, `osc[${i}] must write frequency`).toBeGreaterThan(0);
        for (const hz of osc.frequency.writtenValues) {
          expect(Number.isFinite(hz)).toBe(true);
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyqCap + 1e-12);
        }
      }

      audio.dispose();
    }

    // Verify specific previously-unclamped high partials clamp cleanly to 1080Hz at sr=2400Hz
    const probeCtx = new StrictNyquistAudioContext({
      initialTimeSec: 2.0,
      sampleRate,
      enforceNyquist: true,
    });
    const probeAudio = new NightcodexAudio({ createContext: () => probeCtx.asAudioContext() });
    expect(probeAudio.unlock()).toBe(true);

    const crit = captureVoice(probeCtx, () => probeAudio.playCue('hit-crit', { element: 'metal' }));
    expect(crit.played).toBe(true);
    expect(
      crit.oscs.some((o) => o.frequency.writtenValues.some((hz) => Math.abs(hz - nyqCap) < 1e-6)),
      'hit-crit 1214.4Hz overtone must clamp cleanly to 1080Hz at sr=2400Hz',
    ).toBe(true);

    probeCtx.advanceTime(1.0);
    const unlock = captureVoice(probeCtx, () => probeAudio.playCue('unlock-chime'));
    expect(unlock.played).toBe(true);
    expect(
      unlock.oscs.some((o) => o.frequency.writtenValues.some((hz) => Math.abs(hz - nyqCap) < 1e-6)),
      'unlock-chime D6 (1174.66Hz) partial must clamp cleanly to 1080Hz at sr=2400Hz',
    ).toBe(true);

    expect(probeCtx.violations).toEqual([]);
    probeAudio.dispose();
  });

  it('clamps boss & normal ambience guqin harmonics (including E5*2=1318.52Hz & D5*2=1174.66Hz) <= 1080Hz at 2400Hz while keeping LFO intact at 1/14 Hz (never bumped to 20Hz)', () => {
    vi.useFakeTimers();

    for (const mode of ['normal', 'boss'] as const) {
      const ctx = new StrictNyquistAudioContext({
        initialTimeSec: 1.0,
        sampleRate: 2400,
        enforceNyquist: true,
      });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience(mode)).toBe(true);

      // LFO oscillator (index 0) MUST preserve its 14-second sub-20Hz modulation frequency (1 / 14 Hz)
      const lfo = requireDefined(ctx.oscillators[0], `${mode} ambience LFO`);
      expect(lfo.frequency.rawIntrinsicValue).toBeCloseTo(1 / 14, 10);
      expect(lfo.frequency.evaluateAt(1.0)).toBeCloseTo(1 / 14, 10);
      expect(lfo.frequency.evaluateAt(1.0)).toBeLessThan(1);

      // Advance 30 guqin harmonic ticks so every note in the 8-note pool (including D5 / E5) fires
      for (let tick = 0; tick < 30; tick++) {
        ctx.advanceTime(8.0);
        vi.advanceTimersToNextTimer();
      }

      expect(ctx.violations).toEqual([]);
      // 1 LFO + 30 * 2 (fundamental + 2nd harmonic) = 61 oscillators
      expect(ctx.oscillators.length).toBe(61);

      const guqinOscs = ctx.oscillators.slice(1);
      // Verify at least one high-register 2nd harmonic hit the 1080Hz Nyquist clamp
      expect(
        guqinOscs.some((o) => o.frequency.writtenValues.some((hz) => Math.abs(hz - 1080) < 1e-6)),
        `${mode} ambience must exercise high-note 2nd harmonic clamping at 1080Hz`,
      ).toBe(true);

      for (const osc of ctx.oscillators) {
        for (const hz of osc.frequency.writtenValues) {
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(1080 + 1e-12);
        }
      }

      audio.dispose();
    }
  });

  it('clamps every oscillator (including ambience LFO & guqin harmonics) and filter strictly <= sampleRate * 0.45 even on degenerate 20Hz & 0.0001Hz sample rates', () => {
    vi.useFakeTimers();

    for (const sampleRate of [20, 0.0001] as const) {
      const nyqCap = sampleRate * 0.45;
      const ctx = new StrictNyquistAudioContext({
        initialTimeSec: 1.0,
        sampleRate,
        enforceNyquist: true,
      });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(audio.unlock()).toBe(true);

      // Ambience bed + boss guqin harmonic
      expect(audio.startAmbience('boss')).toBe(true);
      ctx.advanceTime(8.0);
      vi.advanceTimersToNextTimer();

      // Every SfxCueId
      for (const cue of ALL_CUES) {
        ctx.advanceTime(0.5);
        expect(
          audio.playCue(cue, {
            element: 'metal',
            ...(cue === 'ui-click' ? { variant: 'confirm' as const } : {}),
          }),
          `cue=${cue} sr=${sampleRate}`,
        ).toBe(true);
      }

      // Clan payoffs + level-up + secret reveal
      for (const ev of [
        { kind: 'echo_discharge' as const, effectiveness: null, value: 8 },
        { kind: 'ember_recoil' as const, effectiveness: null, value: 6 },
        { kind: 'corrode_tick' as const, effectiveness: null, value: 5 },
        { kind: 'weakness_add' as const, effectiveness: null, value: 1, label: '印·破' },
      ]) {
        ctx.advanceTime(0.5);
        expect(audio.playBattleEvent(ev, 'metal')).toBe(true);
      }
      ctx.advanceTime(1.0);
      expect(audio.playLevelUpCue()).toBe(true);
      ctx.advanceTime(1.0);
      expect(audio.playSecretRevealSfx()).toBe(true);

      expect(ctx.violations).toEqual([]);
      expect(ctx.oscillators.length).toBeGreaterThan(30);
      for (const osc of ctx.oscillators) {
        expect(osc.frequency.writtenValues.length).toBeGreaterThan(0);
        for (const hz of osc.frequency.writtenValues) {
          expect(Number.isFinite(hz)).toBe(true);
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyqCap + 1e-12);
        }
      }
      for (const f of ctx.biquadFilters) {
        for (const hz of f.frequency.writtenValues) {
          expect(Number.isFinite(hz)).toBe(true);
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyqCap + 1e-12);
        }
      }

      audio.dispose();
    }
  });

  it('preserves bit-identical oscillator frequencies across 44100Hz, 48000Hz, and 96000Hz (including LFO 1/14Hz and boss E5*2=1318.52Hz)', () => {
    vi.useFakeTimers();

    for (const sampleRate of [44100, 48000, 96000] as const) {
      const ctx = new StrictNyquistAudioContext({
        initialTimeSec: 2.0,
        sampleRate,
        enforceNyquist: true,
      });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      // 1. hit-crit: A4 (440) + overtone (1214.4)
      const crit = captureVoice(ctx, () => audio.playCue('hit-crit', { element: 'metal' }));
      expect(crit.played).toBe(true);
      const critStartFreqs = crit.oscs.map((o) => o.frequency.evaluateAt(2.0));
      expect(critStartFreqs).toEqual([160, PENTATONIC_D_HZ.A4, 1214.4]);

      // 2. shield-break: D5/C5/A4 + 2x harmonics (1174.66, 1046.5, 880)
      ctx.advanceTime(1.0);
      const shield = captureVoice(ctx, () => audio.playCue('shield-break', { element: 'metal' }));
      expect(shield.played).toBe(true);
      const shieldFreqs = shield.oscs.map((o) => o.frequency.evaluateAt(requireDefined(o.startTime, 'shield start')));
      expect(shieldFreqs).toEqual([
        PENTATONIC_D_HZ.D5,
        PENTATONIC_D_HZ.D5 * 2,
        PENTATONIC_D_HZ.C5,
        PENTATONIC_D_HZ.C5 * 2,
        PENTATONIC_D_HZ.A4,
        PENTATONIC_D_HZ.A4 * 2,
      ]);

      // 3. bind-success: D4/G4/A4/D5 + 2x harmonics
      ctx.advanceTime(1.0);
      const bind = captureVoice(ctx, () => audio.playCue('bind-success', { element: 'metal' }));
      expect(bind.played).toBe(true);
      const bindFreqs = bind.oscs.map((o) => o.frequency.evaluateAt(requireDefined(o.startTime, 'bind start')));
      expect(bindFreqs).toEqual([
        PENTATONIC_D_HZ.D4,
        PENTATONIC_D_HZ.D4 * 2,
        PENTATONIC_D_HZ.G4,
        PENTATONIC_D_HZ.G4 * 2,
        PENTATONIC_D_HZ.A4,
        PENTATONIC_D_HZ.A4 * 2,
        PENTATONIC_D_HZ.D5,
        PENTATONIC_D_HZ.D5 * 2,
      ]);

      // 4. unlock-chime: D5 (587.33), A5 (880), D6 (1174.66)
      ctx.advanceTime(1.0);
      const unlock = captureVoice(ctx, () => audio.playCue('unlock-chime'));
      expect(unlock.played).toBe(true);
      const unlockFreqs = unlock.oscs.map((o) => o.frequency.evaluateAt(ctx.currentTime));
      expect(unlockFreqs).toEqual([587.33, 880.0, 1174.66]);

      // 5. unit-swap (metal): slide G4 -> G4*1.12, land D5 -> D5*0.992
      ctx.advanceTime(1.0);
      const tSwap = ctx.currentTime;
      const swap = captureVoice(ctx, () => audio.playCue('unit-swap', { element: 'metal' }));
      expect(swap.played).toBe(true);
      const slideOsc = requireDefined(swap.oscs[0], 'slideOsc');
      const landOsc = requireDefined(swap.oscs[1], 'landOsc');
      expect(slideOsc.frequency.evaluateAt(tSwap + 0.028)).toBe(PENTATONIC_D_HZ.G4);
      expect(slideOsc.frequency.evaluateAt(tSwap + 0.028 + 0.044)).toBe(PENTATONIC_D_HZ.G4 * 1.12);
      expect(landOsc.frequency.evaluateAt(tSwap + 0.055)).toBe(PENTATONIC_D_HZ.D5);
      expect(landOsc.frequency.evaluateAt(tSwap + 0.055 + 0.058)).toBe(PENTATONIC_D_HZ.D5 * 0.992);

      // 6. Boss ambience LFO (exact 1 / 14 Hz) + guqin E5 2nd harmonic (exact 1318.52Hz)
      const oscBase = ctx.oscillators.length;
      expect(audio.startAmbience('boss')).toBe(true);
      const lfo = requireDefined(ctx.oscillators[oscBase], 'boss LFO');
      expect(lfo.frequency.rawIntrinsicValue).toBe(1 / 14);
      expect(lfo.frequency.evaluateAt(ctx.currentTime)).toBe(1 / 14);

      for (let tick = 0; tick < 30; tick++) {
        ctx.advanceTime(8.0);
        vi.advanceTimersToNextTimer();
      }
      const bossGuqinFreqs = ctx.oscillators
        .slice(oscBase + 1)
        .flatMap((o) => o.frequency.writtenValues);
      expect(bossGuqinFreqs).toContain(PENTATONIC_A_HZ.E5);
      expect(bossGuqinFreqs).toContain(PENTATONIC_A_HZ.E5 * 2);
      expect(ctx.violations).toEqual([]);

      audio.dispose();
    }
  });
});

// =============================================================================
// 2. AUD-F4 [P2]: playUnitSwap Stage 1a CALM_COMBAT_FILTER_SCALE (0.72)
// =============================================================================

describe('AUD-F4 [P2]: playUnitSwap Stage 1a bandpass whoosh scales by CALM_COMBAT_FILTER_SCALE (0.72) under reducedStimulus', () => {
  const EXPECTED_STAGE1A_SWEEP: ReadonlyArray<{
    readonly element: ElementId | undefined;
    readonly fullStart: number;
    readonly fullEnd: number;
    readonly calmStart: number;
    readonly calmEnd: number;
  }> = [
    { element: 'metal', fullStart: 352, fullEnd: 1078, calmStart: 253, calmEnd: 776 },
    { element: 'fire', fullStart: 342, fullEnd: 1049, calmStart: 247, calmEnd: 755 },
    { element: 'wood', fullStart: 326, fullEnd: 1000, calmStart: 235, calmEnd: 720 },
    { element: undefined, fullStart: 320, fullEnd: 980, calmStart: 230, calmEnd: 706 },
    { element: 'water', fullStart: 307, fullEnd: 941, calmStart: 221, calmEnd: 677 },
    { element: 'earth', fullStart: 285, fullEnd: 872, calmStart: 205, calmEnd: 628 },
  ];

  it('keeps full mode bit-identical and scales Stage 1a start & end by 0.72 across all 5 elements + untyped (engine-level, live toggle, and per-call reducedStimulus)', () => {
    for (const row of EXPECTED_STAGE1A_SWEEP) {
      const label = row.element ?? 'untyped';

      // Full mode
      const fullCtx = new StrictNyquistAudioContext({ initialTimeSec: 3.0, sampleRate: 44100 });
      const fullAudio = new NightcodexAudio({
        createContext: () => fullCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(fullAudio.unlock()).toBe(true);
      const fullVoice = captureVoice(fullCtx, () =>
        fullAudio.playCue('unit-swap', row.element !== undefined ? { element: row.element } : undefined),
      );
      expect(fullVoice.played, `full ${label}`).toBe(true);
      const fullBp = requireDefined(
        fullVoice.filters.find((f) => f.type === 'bandpass' && f.Q.rawIntrinsicValue < 4),
        `full Stage 1a bp (${label})`,
      );
      expect(fullBp.Q.rawIntrinsicValue).toBeCloseTo(2.2, 6);
      expect(fullBp.frequency.rawIntrinsicValue).toBe(row.fullStart);
      expect(fullBp.frequency.evaluateAt(3.0)).toBe(row.fullStart);
      expect(fullBp.frequency.evaluateAt(3.072)).toBe(row.fullEnd);

      // Calm mode via engine constructor reducedStimulus: true
      const calmCtx = new StrictNyquistAudioContext({ initialTimeSec: 3.0, sampleRate: 44100 });
      const calmAudio = new NightcodexAudio({
        createContext: () => calmCtx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(calmAudio.unlock()).toBe(true);
      const calmVoice = captureVoice(calmCtx, () =>
        calmAudio.playCue('unit-swap', row.element !== undefined ? { element: row.element } : undefined),
      );
      expect(calmVoice.played, `calm ${label}`).toBe(true);
      const calmBp = requireDefined(
        calmVoice.filters.find((f) => f.type === 'bandpass'),
        `calm Stage 1a bp (${label})`,
      );
      expect(calmBp.Q.rawIntrinsicValue).toBeCloseTo(1.6, 6);
      expect(calmBp.frequency.rawIntrinsicValue).toBe(row.calmStart);
      expect(calmBp.frequency.evaluateAt(3.0)).toBe(row.calmStart);
      expect(calmBp.frequency.evaluateAt(3.072)).toBe(row.calmEnd);
      expect(calmBp.frequency.evaluateAt(3.0)).toBeLessThan(fullBp.frequency.evaluateAt(3.0));
      expect(calmBp.frequency.evaluateAt(3.072)).toBeLessThan(fullBp.frequency.evaluateAt(3.072));
      // Stage 2b high-Q tick remains omitted in calm mode
      expect(calmVoice.filters.filter((f) => f.type === 'bandpass')).toHaveLength(1);

      // Calm mode via per-call reducedStimulus: true on a full-mode engine
      fullCtx.advanceTime(0.6);
      const tPerCall = fullCtx.currentTime;
      const perCallCalm = captureVoice(fullCtx, () =>
        fullAudio.playCue('unit-swap', {
          ...(row.element !== undefined ? { element: row.element } : {}),
          reducedStimulus: true,
        }),
      );
      expect(perCallCalm.played, `per-call calm ${label}`).toBe(true);
      const perCallBp = requireDefined(
        perCallCalm.filters.find((f) => f.type === 'bandpass'),
        `per-call Stage 1a bp (${label})`,
      );
      expect(perCallBp.frequency.evaluateAt(tPerCall)).toBe(row.calmStart);
      expect(perCallBp.frequency.evaluateAt(tPerCall + 0.072)).toBe(row.calmEnd);

      // Calm mode via live setReducedStimulus(true)
      fullCtx.advanceTime(0.6);
      const tLive = fullCtx.currentTime;
      fullAudio.setReducedStimulus(true);
      const liveCalm = captureVoice(fullCtx, () =>
        fullAudio.playCue('unit-swap', row.element !== undefined ? { element: row.element } : undefined),
      );
      expect(liveCalm.played, `live calm ${label}`).toBe(true);
      const liveBp = requireDefined(
        liveCalm.filters.find((f) => f.type === 'bandpass'),
        `live Stage 1a bp (${label})`,
      );
      expect(liveBp.frequency.evaluateAt(tLive)).toBe(row.calmStart);
      expect(liveBp.frequency.evaluateAt(tLive + 0.072)).toBe(row.calmEnd);

      expect(fullCtx.violations).toEqual([]);
      expect(calmCtx.violations).toEqual([]);
      fullAudio.dispose();
      calmAudio.dispose();
    }
  });

  it('keeps playUnitSwap Stage 1a calm whoosh and Stage 1b/2a oscillators strictly <= Nyquist at 1200Hz and 0.0001Hz', () => {
    for (const sampleRate of [1200, 0.0001] as const) {
      const nyqCap = sampleRate * 0.45;
      for (const reducedStimulus of [false, true]) {
        const ctx = new StrictNyquistAudioContext({
          initialTimeSec: 1.0,
          sampleRate,
          enforceNyquist: true,
        });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus,
        });
        expect(audio.unlock()).toBe(true);
        const voice = captureVoice(ctx, () => audio.playCue('unit-swap', { element: 'metal' }));
        expect(voice.played).toBe(true);
        expect(ctx.violations).toEqual([]);
        for (const osc of voice.oscs) {
          for (const hz of osc.frequency.writtenValues) {
            expect(hz).toBeGreaterThan(0);
            expect(hz).toBeLessThanOrEqual(nyqCap + 1e-12);
          }
        }
        for (const f of voice.filters) {
          for (const hz of f.frequency.writtenValues) {
            expect(hz).toBeGreaterThan(0);
            expect(hz).toBeLessThanOrEqual(nyqCap + 1e-12);
          }
        }
        audio.dispose();
      }
    }
  });
});
