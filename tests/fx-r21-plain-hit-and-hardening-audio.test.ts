import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  mapBattleEventToSfx,
  type SfxCueId,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Strict WebIDL-Compliant Mock WebAudio Harness (zero `any`, zero ctor param props)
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

class StrictMockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly writtenValues: number[] = [];

  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
    this.onViolation = onViolation;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (typeof next !== 'number' || !Number.isFinite(next)) {
      const msg = `Non-finite AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
    this.events.push({ kind: 'valueSet', value: next, time: this.getCurrentTime() });
  }

  public get rawIntrinsicValue(): number {
    return this.intrinsicValue;
  }

  public setValueAtTime(value: number, startTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid linearRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid exponentialRampToValueAtTime(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const prevValue = this.getPrecedingValueBefore(endTime);
    if (prevValue <= 0) {
      const msg = `exponentialRampToValueAtTime(${String(value)}, ${String(endTime)}) requires positive preceding value on ${this.name}, got ${String(prevValue)}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): StrictMockAudioParam {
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

  public cancelScheduledValues(startTime: number): StrictMockAudioParam {
    if (!Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid cancelScheduledValues(${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.schedule = this.schedule.filter((pt) => pt.time < startTime);
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: startTime });
    return this;
  }

  public maxRampValue(): number {
    let max = 0;
    for (const ev of this.events) {
      if (ev.kind === 'linearRampToValueAtTime' && ev.value !== null && ev.value > max) {
        max = ev.value;
      }
    }
    return max;
  }

  public evaluateAt(time: number): number {
    if (this.schedule.length === 0) {
      return this.intrinsicValue;
    }
    let prevTime = 0;
    let prevValue = this.intrinsicValue;
    for (const pt of this.schedule) {
      if (time < pt.time) {
        if (pt.kind === 'linear') {
          const span = pt.time - prevTime;
          if (span <= 0) {
            return pt.value;
          }
          const frac = Math.max(0, Math.min(1, (time - prevTime) / span));
          return prevValue + (pt.value - prevValue) * frac;
        }
        if (pt.kind === 'exp') {
          const span = pt.time - prevTime;
          if (span <= 0 || prevValue <= 0 || pt.value <= 0) {
            return pt.value;
          }
          const frac = Math.max(0, Math.min(1, (time - prevTime) / span));
          return prevValue * Math.pow(pt.value / prevValue, frac);
        }
        return prevValue;
      }
      prevTime = pt.time;
      prevValue = pt.value;
    }
    return prevValue;
  }

  private getPrecedingValueBefore(endTime: number): number {
    let prev = this.intrinsicValue;
    for (const pt of this.schedule) {
      if (pt.time <= endTime) {
        prev = pt.value;
      } else {
        break;
      }
    }
    return prev;
  }

  private insertPoint(point: ScheduledPoint): void {
    let idx = this.schedule.length;
    for (let i = 0; i < this.schedule.length; i++) {
      const existing = this.schedule[i];
      if (existing !== undefined && existing.time > point.time) {
        idx = i;
        break;
      }
    }
    this.schedule.splice(idx, 0, point);
  }
}

class MockAudioNode {
  public readonly kind: string;
  public readonly activeConnections = new Set<object>();
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect(dest: object): object {
    this.activeConnections.add(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictMockAudioParam('gain.gain', 1.0, getCurrentTime, onViolation);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictMockAudioParam;
  public readonly Q: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('biquadFilter');
    this.frequency = new StrictMockAudioParam(
      'filter.frequency',
      350,
      getCurrentTime,
      onViolation,
    );
    this.Q = new StrictMockAudioParam('filter.Q', 1.0, getCurrentTime, onViolation);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictMockAudioParam;
  public readonly knee: StrictMockAudioParam;
  public readonly ratio: StrictMockAudioParam;
  public readonly attack: StrictMockAudioParam;
  public readonly release: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('compressor');
    this.threshold = new StrictMockAudioParam('comp.threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictMockAudioParam('comp.knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictMockAudioParam('comp.ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictMockAudioParam('comp.attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictMockAudioParam('comp.release', 0.25, getCurrentTime, onViolation);
  }
}

class MockScheduledSource extends MockAudioNode {
  public onended: (() => void) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;

  constructor(kind: string) {
    super(kind);
  }

  public stop(when?: number): void {
    this.stopCallCount += 1;
    if (when !== undefined) {
      this.stopTime = when;
    }
  }

  public triggerEnded(): void {
    const handler = this.onended;
    if (handler !== null) {
      handler();
    }
  }
}

class MockOscillatorNode extends MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('oscillator');
    this.frequency = new StrictMockAudioParam(
      'osc.frequency',
      440,
      getCurrentTime,
      onViolation,
    );
  }

  public start(when = 0): void {
    this.started = true;
    this.startTime = when;
  }
}

class MockBufferSourceNode extends MockScheduledSource {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public startOffset: number | null = null;
  public startDuration: number | null = null;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, offset = 0, duration?: number): void {
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration ?? null;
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
    return this.channels[channel] ?? new Float32Array(this.length);
  }
}

class StrictMockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly allNodes: MockAudioNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly gains: MockGainNode[] = [];
  public readonly violations: string[] = [];
  public throwOnNextFilter = false;

  constructor(options?: { readonly initialTimeSec?: number; readonly sampleRate?: number }) {
    this.currentTime = options?.initialTimeSec ?? 1.0;
    this.sampleRate = options?.sampleRate ?? 48000;
  }

  private readonly getTime = (): number => this.currentTime;
  private readonly recordViolation = (msg: string): void => {
    this.violations.push(msg);
  };

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(this.getTime, this.recordViolation);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    if (this.throwOnNextFilter) {
      this.throwOnNextFilter = false;
      throw new Error('Injected mid-voice filter fault');
    }
    const node = new MockBiquadFilterNode(this.getTime, this.recordViolation);
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const node = new MockCompressorNode(this.getTime, this.recordViolation);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(this.getTime, this.recordViolation);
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

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
  }

  public resume(): Promise<void> {
    this.state = 'running';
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
  readonly sources: MockScheduledSource[];
  readonly nodes: MockAudioNode[];
  readonly startSec: number;
  readonly disposed: boolean;
}

interface AudioInternalsView {
  readonly activeVoices: Set<TrackedVoiceView>;
  readonly ambienceVoices: Set<TrackedVoiceView>;
  readonly activeSecretRevealEntries: ReadonlyArray<{ readonly voice: TrackedVoiceView }>;
  readonly ambienceGain: { readonly gain: StrictMockAudioParam } | null;
  readonly ambienceDuckKnots: ReadonlyArray<{ readonly time: number; readonly value: number }>;
  readonly lastCueTime: Map<string, ReadonlyArray<{ readonly ctxTimeSec: number }>>;
  readonly cueStackEntries: Map<string, ReadonlyArray<{ readonly scheduledSec: number }>>;
  whiteNoiseBuffer: AudioBuffer | null;
}

interface CapturedVoice {
  readonly played: boolean;
  readonly oscs: MockOscillatorNode[];
  readonly bufs: MockBufferSourceNode[];
  readonly filters: MockBiquadFilterNode[];
  readonly gains: MockGainNode[];
  readonly nodes: MockAudioNode[];
  readonly sources: MockScheduledSource[];
}

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const f0 = ctx.biquadFilters.length;
  const g0 = ctx.gains.length;
  const n0 = ctx.allNodes.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufs = ctx.bufferSources.slice(b0);
  const filters = ctx.biquadFilters.slice(f0);
  const gains = ctx.gains.slice(g0);
  const nodes = ctx.allNodes.slice(n0);
  return {
    played,
    oscs,
    bufs,
    filters,
    gains,
    nodes,
    sources: [...oscs, ...bufs],
  };
}

function makeEvent(
  kind: BattleEventKind,
  overrides?: Partial<Pick<BattleEventView, 'effectiveness' | 'value'>>,
): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> {
  return {
    kind,
    effectiveness: overrides?.effectiveness ?? null,
    value: overrides?.value ?? null,
  };
}

function requireDefined<T>(val: T | undefined | null, label: string): T {
  if (val === undefined || val === null) {
    throw new Error(`Expected defined value for ${label}`);
  }
  return val;
}

// =============================================================================
// 1. [R69-8][P2] mapBattleEventToSfx null / undefined / primitive guard
// =============================================================================

describe('[R69-8][P2] mapBattleEventToSfx runtime guard against null, undefined, and primitives', () => {
  it('returns null without throwing for null, undefined, primitives, and malformed objects', () => {
    type MapperArg = Parameters<typeof mapBattleEventToSfx>[0];
    const malformedInputs: readonly unknown[] = [
      null,
      undefined,
      'hit',
      '',
      123,
      0,
      Number.NaN,
      true,
      false,
      Symbol('hit'),
      {},
      [],
      { kind: 'nonexistent_kind', effectiveness: null, value: 10 },
    ];

    for (const input of malformedInputs) {
      expect(() => mapBattleEventToSfx(input as MapperArg)).not.toThrow();
      expect(mapBattleEventToSfx(input as MapperArg)).toBeNull();
    }
  });

  it('preserves all valid BattleEventKind mappings after adding the null/primitive guard', () => {
    expect(mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 12 }))).toBe(
      'hit-light',
    );
    expect(mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 20 }))).toBe(
      'hit-heavy',
    );
    expect(mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'advantage', value: 5 }))).toBe(
      'hit-crit',
    );
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'disadvantage', value: 99 })),
    ).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent('crit'))).toBe('hit-crit');
    expect(mapBattleEventToSfx(makeEvent('miss'))).toBeNull();
    expect(mapBattleEventToSfx(makeEvent('shield_break'))).toBe('shield-break');
    expect(mapBattleEventToSfx(makeEvent('weakness_add'))).toBe('weakness-add');
    expect(mapBattleEventToSfx(makeEvent('corrode_tick'))).toBe('weakness-add');
    expect(mapBattleEventToSfx(makeEvent('echo_discharge'))).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent('ember_recoil'))).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent('heal', { value: 15 }))).toBe('heal');
    expect(mapBattleEventToSfx(makeEvent('bind_attempt'))).toBe('bind-cast');
    expect(mapBattleEventToSfx(makeEvent('bind_success'))).toBe('bind-success');
    expect(mapBattleEventToSfx(makeEvent('bind_fail_rage'))).toBe('bind-fail');
    expect(mapBattleEventToSfx(makeEvent('swap'))).toBe('unit-swap');
    expect(mapBattleEventToSfx(makeEvent('boss_intro'))).toBe('boss-gong');
  });
});

// =============================================================================
// 2. 4843986f R2 nits: cancelCutoffSec + 1e-6 parity & stopAllSfx JSDoc placement
// =============================================================================

describe('[R21 4843986f R2 nits] setReducedStimulus 1us boundary parity & JSDoc placement', () => {
  it('keeps voices and their scheduled state together inside (cancelCutoffSec, cancelCutoffSec + 1e-6] and cancels both strictly beyond +1e-6', () => {
    // Sub-case A: explicit startSec = cancelCutoffSec + 0.5us (2.0200005 <= 2.02 + 1e-6)
    const ctxKeep = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audioKeep = new NightcodexAudio({
      createContext: () => ctxKeep.asAudioContext(),
      reducedStimulus: false,
    });
    const intKeep = audioKeep as unknown as AudioInternalsView;
    try {
      expect(audioKeep.unlock()).toBe(true);
      expect(audioKeep.startAmbience('normal')).toBe(true);

      const insideEpsDelay = 0.02 + 5e-7; // 2.0200005: > 2.02, <= 2.02 + 1e-6
      expect(audioKeep.playCue('hit-light', { delaySec: insideEpsDelay })).toBe(true);
      expect(audioKeep.playSecretRevealSfx({ delaySec: insideEpsDelay })).toBe(true);

      const keptVoices = [...intKeep.activeVoices].filter((v) => !intKeep.ambienceVoices.has(v));
      expect(keptVoices).toHaveLength(2);
      for (const v of keptVoices) {
        expect(v.startSec).toBeGreaterThan(2.02);
        expect(v.startSec).toBeLessThanOrEqual(2.02 + 1e-6);
      }

      audioKeep.setReducedStimulus(true);

      // Both voice disposal and scheduling-state pruning MUST agree: keep the voices and their state.
      for (const v of keptVoices) {
        expect(
          v.disposed,
          'voice within [cancelCutoffSec, cancelCutoffSec + 1e-6] must survive so it matches pruneFutureScheduledStateAfter',
        ).toBe(false);
        expect(intKeep.activeVoices.has(v)).toBe(true);
      }
      expect(intKeep.activeSecretRevealEntries).toHaveLength(1);
      expect(intKeep.lastCueTime.get('hit-light')?.length).toBe(1);
      // Throttle stamp still guards the surviving voice at 2.0200005
      expect(audioKeep.playCue('hit-light', { delaySec: 0.02 })).toBe(false);
      expect(ctxKeep.violations).toEqual([]);
    } finally {
      audioKeep.dispose();
    }

    // Sub-case B: realistic IEEE-754 rounding drift (0.2 + 0.4 = 0.6000000000000001 > 0.58 + 0.02 = 0.6)
    const ctxDrift = new StrictMockAudioContext({ initialTimeSec: 0.2 });
    const audioDrift = new NightcodexAudio({
      createContext: () => ctxDrift.asAudioContext(),
      reducedStimulus: false,
    });
    const intDrift = audioDrift as unknown as AudioInternalsView;
    try {
      expect(audioDrift.unlock()).toBe(true);
      expect(audioDrift.playCue('unlock-chime', { delaySec: 0.4 })).toBe(true);
      const driftVoice = requireDefined([...intDrift.activeVoices][0], 'drift voice');
      expect(driftVoice.startSec).toBeGreaterThan(0.58 + 0.02);
      expect(driftVoice.startSec - (0.58 + 0.02)).toBeLessThan(1e-6);

      ctxDrift.currentTime = 0.58;
      audioDrift.setReducedStimulus(true);
      expect(driftVoice.disposed, 'IEEE-754 1-ULP drift at cutoff must NOT dispose voice').toBe(
        false,
      );
      expect(intDrift.cueStackEntries.get('unlock-chime')?.length).toBe(1);
    } finally {
      audioDrift.dispose();
    }

    // Sub-case C: strictly beyond cancelCutoffSec + 1e-6 (delaySec = 0.02 + 2e-6 -> 2.020002)
    const ctxPrune = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audioPrune = new NightcodexAudio({
      createContext: () => ctxPrune.asAudioContext(),
      reducedStimulus: false,
    });
    const intPrune = audioPrune as unknown as AudioInternalsView;
    try {
      expect(audioPrune.unlock()).toBe(true);
      expect(audioPrune.startAmbience('normal')).toBe(true);

      const beyondEpsDelay = 0.02 + 2e-6; // 2.020002 > 2.020001
      expect(audioPrune.playCue('hit-light', { delaySec: beyondEpsDelay })).toBe(true);
      expect(audioPrune.playSecretRevealSfx({ delaySec: beyondEpsDelay })).toBe(true);

      const prunedVoices = [...intPrune.activeVoices].filter(
        (v) => !intPrune.ambienceVoices.has(v),
      );
      expect(prunedVoices).toHaveLength(2);

      audioPrune.setReducedStimulus(true);

      for (const v of prunedVoices) {
        expect(v.disposed, 'voice strictly beyond cancelCutoffSec + 1e-6 must be disposed').toBe(
          true,
        );
        expect(intPrune.activeVoices.has(v)).toBe(false);
        for (const src of v.sources) {
          expect(src.activeConnections.size).toBe(0);
          expect(src.onended).toBeNull();
        }
      }
      expect(intPrune.activeSecretRevealEntries).toHaveLength(0);
      expect(intPrune.lastCueTime.get('hit-light')).toBeUndefined();
      // Subsequent calm cues re-schedule cleanly because both voice and queues were pruned together
      expect(audioPrune.playCue('hit-light', { delaySec: 0.02 })).toBe(true);
      expect(audioPrune.playSecretRevealSfx({ delaySec: 0.02 })).toBe(true);
      expect(intPrune.ambienceGain!.gain.evaluateAt(2.5)).toBeCloseTo(
        AUDIO_GAIN_DEFAULTS.ambience,
        4,
      );
      expect(ctxPrune.violations).toEqual([]);
    } finally {
      audioPrune.dispose();
    }
  });

  it('places stopAllSfx JSDoc directly above public stopAllSfx() and gives pruneFutureScheduledStateAfter its own private JSDoc', () => {
    const synthSrc = readFileSync(resolve('src/audio/synth.ts'), 'utf8');
    const normalized = synthSrc.replace(/\r\n/g, '\n');

    expect(
      /\/\*\*(?:(?!\*\/)[\s\S])*?Immediately stops and disconnects all active SFX and secret-reveal voices(?:(?!\*\/)[\s\S])*?\*\/\n  public stopAllSfx\(\): void \{/.test(
        normalized,
      ),
      'stopAllSfx JSDoc block must sit directly above public stopAllSfx()',
    ).toBe(true);
    expect(
      /\/\*\*(?:(?!\*\/)[\s\S])*?Immediately stops and disconnects all active SFX and secret-reveal voices(?:(?!\*\/)[\s\S])*?\*\/\n  private pruneFutureScheduledStateAfter\(/.test(
        normalized,
      ),
      'stopAllSfx JSDoc block must NOT sit above private pruneFutureScheduledStateAfter()',
    ).toBe(false);
    expect(
      /\/\*\*(?:(?!\*\/)[\s\S])*?prunes(?:(?!\*\/)[\s\S])*?\*\/\n  private pruneFutureScheduledStateAfter\(/i.test(
        normalized,
      ),
      'private pruneFutureScheduledStateAfter() must have its own dedicated JSDoc comment',
    ).toBe(true);
  });
});

// =============================================================================
// 3. Subtle Neutral playHitLight Wood-Stone Body Definition
// =============================================================================

describe('[R21 Track B] Neutral playHitLight subtle wood-stone body polish', () => {
  it('sharpens full-mode tactile wood-stone definition while keeping exact node counts and calm attenuation/softening', () => {
    const sample = (opts: {
      readonly engineCalm: boolean;
      readonly callCalm?: boolean;
      readonly element?: ElementId;
      readonly delaySec?: number;
    }): { readonly voice: CapturedVoice; readonly ctx: StrictMockAudioContext } => {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 3.0, sampleRate: 48000 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: opts.engineCalm,
      });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        audio.playCue('hit-light', {
          ...(opts.element !== undefined ? { element: opts.element } : {}),
          ...(opts.delaySec !== undefined ? { delaySec: opts.delaySec } : {}),
          ...(opts.callCalm !== undefined ? { reducedStimulus: opts.callCalm } : {}),
        }),
      );
      expect(voice.played).toBe(true);
      expect(ctx.violations).toEqual([]);
      audio.dispose();
      return { voice, ctx };
    };

    const full = sample({ engineCalm: false }).voice;
    const calmEngine = sample({ engineCalm: true }).voice;
    const calmPerCall = sample({ engineCalm: false, callCalm: true }).voice;

    // Exact node counts preserved in both full and calm modes
    for (const v of [full, calmEngine, calmPerCall]) {
      expect(v.oscs).toHaveLength(1);
      expect(v.bufs).toHaveLength(1);
      expect(v.filters).toHaveLength(2);
      expect(v.gains).toHaveLength(2);
      expect(v.oscs[0]?.type).toBe('triangle');
      expect(v.filters[0]?.type).toBe('lowpass');
      expect(v.filters[1]?.type).toBe('bandpass');
    }

    // Full mode pitched wood-stone thud drop ratio (310 -> 82Hz, ~3.78x in 56ms) vs calm (280 -> 95Hz, ~2.95x in 65ms)
    const fullOsc = requireDefined(full.oscs[0], 'full osc');
    const calmOsc = requireDefined(calmEngine.oscs[0], 'calm osc');
    const fullStartEv = requireDefined(
      fullOsc.frequency.events.find((e) => e.kind === 'setValueAtTime'),
      'full osc start freq',
    );
    const fullEndEv = requireDefined(
      fullOsc.frequency.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
      'full osc end freq',
    );
    const calmStartEv = requireDefined(
      calmOsc.frequency.events.find((e) => e.kind === 'setValueAtTime'),
      'calm osc start freq',
    );
    const calmEndEv = requireDefined(
      calmOsc.frequency.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
      'calm osc end freq',
    );
    const fullDropRatio = requireDefined(fullStartEv.value, 'fullStart') / requireDefined(fullEndEv.value, 'fullEnd');
    const calmDropRatio = requireDefined(calmStartEv.value, 'calmStart') / requireDefined(calmEndEv.value, 'calmEnd');

    expect(fullDropRatio).toBeCloseTo(310 / 82, 4);
    expect(calmDropRatio).toBeCloseTo(280 / 95, 4);
    expect(fullDropRatio).toBeGreaterThan(calmDropRatio + 0.5);
    expect(fullEndEv.time - fullStartEv.time).toBeCloseTo(0.056, 5);
    expect(calmEndEv.time - calmStartEv.time).toBeCloseTo(0.065, 5);

    // Full mode tighter 2.5ms body snap & tighter dry noise click transient
    const fullTriGain = requireDefined(full.gains[0], 'full triGain');
    const fullTriAtk = requireDefined(
      fullTriGain.gain.events.find((e) => e.kind === 'linearRampToValueAtTime'),
      'full triGain atk',
    );
    expect(fullTriAtk.time - 3.0).toBeCloseTo(0.0025, 5);
    expect(fullTriAtk.value).toBeCloseTo(0.036, 5);

    const fullClickGain = requireDefined(full.gains[1], 'full clickGain');
    const fullClickAtk = requireDefined(
      fullClickGain.gain.events.find((e) => e.kind === 'linearRampToValueAtTime'),
      'full clickGain atk',
    );
    const fullClickDec = requireDefined(
      fullClickGain.gain.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
      'full clickGain dec',
    );
    expect(fullClickAtk.value).toBeCloseTo(0.02, 5);
    expect(fullClickDec.time - 3.0).toBeCloseTo(0.016, 5);
    expect(full.bufs[0]?.startDuration).toBeCloseTo(0.018, 5);
    expect(calmEngine.bufs[0]?.startDuration).toBeCloseTo(0.022, 5);

    // Full mode warm LP body damping sweep + crisper BP transient resonance vs calm softening
    const fullLp = requireDefined(full.filters[0], 'full lp');
    const fullBp = requireDefined(full.filters[1], 'full bp');
    const calmLp = requireDefined(calmEngine.filters[0], 'calm lp');
    const calmBp = requireDefined(calmEngine.filters[1], 'calm bp');
    const fullLpEnd = fullLp.frequency.events.find((e) => e.kind === 'exponentialRampToValueAtTime');
    expect(fullLpEnd).toBeDefined();
    expect(fullLp.frequency.evaluateAt(3.0)).toBeCloseTo(2150, 3);
    expect(fullLpEnd?.value).toBeCloseTo(880, 3);
    expect(fullLp.Q.rawIntrinsicValue).toBeGreaterThan(calmLp.Q.rawIntrinsicValue);
    expect(fullBp.Q.rawIntrinsicValue).toBeGreaterThan(calmBp.Q.rawIntrinsicValue);
    expect(fullBp.Q.rawIntrinsicValue).toBeCloseTo(3.8, 4);
    expect(calmBp.Q.rawIntrinsicValue).toBeCloseTo(3.0, 4);
    expect(calmLp.frequency.evaluateAt(3.0)).toBeLessThan(fullLp.frequency.evaluateAt(3.0));
    expect(calmBp.frequency.evaluateAt(3.0)).toBeLessThan(fullBp.frequency.evaluateAt(3.0));
    expect(
      calmLp.frequency.events.find((e) => e.kind === 'exponentialRampToValueAtTime'),
    ).toBeUndefined();

    // Calm attenuation (<= 0.80x full) and engine-calm === per-call-calm parity
    const fullMaxSingle = Math.max(...full.gains.map((g) => g.gain.maxRampValue()));
    const calmEngineMaxSingle = Math.max(...calmEngine.gains.map((g) => g.gain.maxRampValue()));
    const calmPerCallMaxSingle = Math.max(...calmPerCall.gains.map((g) => g.gain.maxRampValue()));
    expect(calmEngineMaxSingle).toBeLessThanOrEqual(fullMaxSingle * 0.8 + 1e-6);
    expect(calmPerCallMaxSingle).toBeCloseTo(calmEngineMaxSingle, 6);
    expect(calmPerCall.filters[1]?.Q.rawIntrinsicValue).toBeCloseTo(3.0, 4);
  });

  it('initializes pre-start intrinsic osc.frequency, filter.frequency, and gain.value when delayed in both full and calm modes', () => {
    for (const reducedStimulus of [false, true]) {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, sampleRate: 48000 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);

      const v = captureVoice(ctx, () => audio.playCue('hit-light', { delaySec: 0.3 }));
      expect(v.played).toBe(true);

      const osc = requireDefined(v.oscs[0], 'delayed osc');
      const oscSet = requireDefined(
        osc.frequency.events.find((e) => e.kind === 'setValueAtTime'),
        'delayed osc setValueAtTime',
      );
      expect(
        osc.frequency.rawIntrinsicValue,
        `calm=${String(reducedStimulus)} osc.frequency.value must be pre-initialized before delayed start`,
      ).toBeCloseTo(requireDefined(oscSet.value, 'oscSet.value'), 4);
      expect(osc.frequency.value).toBeCloseTo(requireDefined(oscSet.value, 'oscSet.value'), 4);

      for (let i = 0; i < v.filters.length; i++) {
        const filter = requireDefined(v.filters[i], `filter[${i}]`);
        const fSet = requireDefined(
          filter.frequency.events.find((e) => e.kind === 'setValueAtTime'),
          `filter[${i}] setValueAtTime`,
        );
        expect(filter.frequency.rawIntrinsicValue).toBeCloseTo(
          requireDefined(fSet.value, 'fSet.value'),
          4,
        );
      }
      for (let i = 0; i < v.gains.length; i++) {
        const gain = requireDefined(v.gains[i], `gain[${i}]`);
        expect(gain.gain.rawIntrinsicValue).toBeCloseTo(0.0001, 6);
      }

      expect(ctx.violations).toEqual([]);
      audio.dispose();
    }
  });

  it('preserves strict mix hierarchy (footstep < hit-light < hit-heavy << hero accents) and WuXing filter ordering', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate: 48000 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const measure = (cue: SfxCueId): { readonly maxSingle: number; readonly summed: number } => {
      ctx.advanceTime(1.5);
      const v = captureVoice(ctx, () => audio.playCue(cue));
      expect(v.played).toBe(true);
      const peaks = v.gains.map((g) => g.gain.maxRampValue());
      return {
        maxSingle: Math.max(...peaks),
        summed: peaks.reduce((acc, p) => acc + p, 0),
      };
    };

    const footstep = measure('footstep');
    const hitLight = measure('hit-light');
    const hitHeavy = measure('hit-heavy');
    const hitCrit = measure('hit-crit');
    const bindSuccess = measure('bind-success');
    const bossGong = measure('boss-gong');

    expect(hitLight.maxSingle).toBeGreaterThan(footstep.maxSingle);
    expect(hitLight.maxSingle).toBeLessThan(hitHeavy.maxSingle);
    expect(hitLight.maxSingle).toBeLessThan(0.05);
    expect(hitLight.summed).toBeLessThan(hitHeavy.summed);
    expect(hitHeavy.summed).toBeLessThan(hitCrit.summed);
    expect(bindSuccess.maxSingle).toBeGreaterThan(hitLight.maxSingle * 3.5);
    expect(bossGong.maxSingle).toBeGreaterThan(hitLight.maxSingle * 6);

    // WuXing filter ordering: earth < water < neutral < wood < fire < metal
    const order: ReadonlyArray<ElementId | undefined> = [
      'earth',
      'water',
      undefined,
      'wood',
      'fire',
      'metal',
    ];
    const lpStarts: number[] = [];
    for (const element of order) {
      ctx.advanceTime(0.1);
      const v = captureVoice(ctx, () =>
        audio.playCue('hit-light', element !== undefined ? { element } : undefined),
      );
      expect(v.played).toBe(true);
      lpStarts.push(requireDefined(v.filters[0], 'lp').frequency.evaluateAt(ctx.currentTime));
    }
    for (let i = 1; i < lpStarts.length; i++) {
      expect(lpStarts[i]!).toBeGreaterThan(lpStarts[i - 1]!);
    }

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('clamps every oscillator and filter frequency strictly <= Nyquist across 3k / 4.8k / 48kHz and degenerate 0.0001Hz', () => {
    const sampleRates = [3000, 4800, 48000, 0.0001] as const;
    for (const sampleRate of sampleRates) {
      const nyqCap = Math.min(18000, sampleRate * 0.45);
      for (const reducedStimulus of [false, true]) {
        for (const element of [undefined, 'metal', 'earth'] as const) {
          const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate });
          const audio = new NightcodexAudio({
            createContext: () => ctx.asAudioContext(),
            reducedStimulus,
          });
          expect(audio.unlock()).toBe(true);

          const v = captureVoice(ctx, () =>
            audio.playCue('hit-light', element !== undefined ? { element } : undefined),
          );
          expect(v.played).toBe(true);
          expect(ctx.violations).toEqual([]);

          for (const osc of v.oscs) {
            expect(osc.frequency.writtenValues.length).toBeGreaterThan(0);
            for (const hz of osc.frequency.writtenValues) {
              expect(Number.isFinite(hz)).toBe(true);
              expect(hz).toBeGreaterThan(0);
              expect(
                hz,
                `sr=${sampleRate} calm=${String(reducedStimulus)} el=${String(element)} osc wrote ${hz} > ${nyqCap}`,
              ).toBeLessThanOrEqual(nyqCap + 1e-12);
            }
          }
          for (const filter of v.filters) {
            expect(filter.frequency.writtenValues.length).toBeGreaterThan(0);
            for (const hz of filter.frequency.writtenValues) {
              expect(Number.isFinite(hz)).toBe(true);
              expect(hz).toBeGreaterThan(0);
              expect(
                hz,
                `sr=${sampleRate} calm=${String(reducedStimulus)} el=${String(element)} ${filter.type} wrote ${hz} > ${nyqCap}`,
              ).toBeLessThanOrEqual(nyqCap + 1e-12);
            }
          }
          audio.dispose();
        }
      }
    }
  });

  it('cleans up cleanly on onended, handles null whiteNoiseBuffer, and rolls back on mid-voice fault without polluting throttle', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 4.0, sampleRate: 48000 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = audio as unknown as AudioInternalsView;
    expect(audio.unlock()).toBe(true);

    // 1. Standard voice onended cleanup
    const normal = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(normal.played).toBe(true);
    expect(internals.activeVoices.size).toBe(1);
    for (const src of normal.sources) {
      expect(src.onended).not.toBeNull();
      src.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    for (const n of normal.nodes) {
      expect(n.activeConnections.size).toBe(0);
      expect(n.disconnectCount).toBeGreaterThanOrEqual(1);
    }

    // 2. Mid-voice fault rollback leaves 0 active connections and does not pollute 45ms throttle
    ctx.advanceTime(0.1);
    ctx.throwOnNextFilter = true;
    const faulted = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(faulted.played).toBe(false);
    expect(internals.activeVoices.size).toBe(0);
    for (const n of faulted.nodes) {
      expect(n.activeConnections.size).toBe(0);
    }
    // Immediate retry at same timestamp succeeds because faulted voice did not record throttle
    const recovered = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(recovered.played).toBe(true);
    for (const src of recovered.sources) {
      src.triggerEnded();
    }

    // 3. whiteNoiseBuffer === null keeps exact 1 osc / 0 buf / 1 filter / 1 gain count and cleans up
    ctx.advanceTime(0.1);
    internals.whiteNoiseBuffer = null;
    const noNoise = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(noNoise.played).toBe(true);
    expect(noNoise.oscs).toHaveLength(1);
    expect(noNoise.bufs).toHaveLength(0);
    expect(noNoise.filters).toHaveLength(1);
    expect(noNoise.gains).toHaveLength(1);
    for (const src of noNoise.sources) {
      src.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });
});
