import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import {
  buildElementalCombatVoice,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Strict Deterministic WebAudio Test Harness (zero `any`, strict param checks)
// =============================================================================

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
const ALL_RELATIONS: readonly CombatAudioRelation[] = ['disadvantage', 'neutral', 'advantage'];
const MAX_ELEMENTAL_VOICE_PEAK_CAP = 0.296;
const DISADVANTAGE_CUTOFF_MUL = 0.72;
const CALM_FILTER_MUL = 0.72;
const CALM_GAIN_MUL = 0.78;

interface ParamEvent {
  readonly kind: 'set' | 'linear' | 'exp' | 'cancel';
  readonly value: number | null;
  readonly time: number;
}

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class StrictMockAudioParam {
  public readonly name: string;
  public readonly events: ParamEvent[] = [];
  public readonly writtenValues: number[] = [];

  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];
  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;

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
    if (!Number.isFinite(next)) {
      const msg = `Non-finite AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
  }

  public setValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(time)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'set', value, time });
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      const msg = `Invalid linearRampToValueAtTime(${String(value)}, ${String(time)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'linear', value, time });
    this.events.push({ kind: 'linear', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(time) || time < 0) {
      const msg = `Invalid exponentialRampToValueAtTime(${String(value)}, ${String(time)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const prev = this.getPrecedingValueBefore(time);
    if (prev <= 0) {
      const msg = `exponentialRampToValueAtTime(${value}, ${time}) requires positive preceding value, got ${prev}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'exp', value, time });
    this.events.push({ kind: 'exp', value, time });
    return this;
  }

  public cancelScheduledValues(time: number): this {
    if (!Number.isFinite(time) || time < 0) {
      const msg = `Invalid cancelScheduledValues(${String(time)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.schedule = this.schedule.filter((pt) => pt.time < time);
    this.events.push({ kind: 'cancel', value: null, time });
    return this;
  }

  public cancelAndHoldAtTime(time: number): this {
    const held = this.evaluateAt(time);
    this.schedule = this.schedule.filter((pt) => pt.time <= time);
    this.insertPoint({ kind: 'set', value: held, time });
    this.events.push({ kind: 'cancel', value: null, time });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    const safeTime = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
    let prevVal = this.intrinsicValue;
    let prevTime = 0;

    for (const pt of this.schedule) {
      if (pt.time <= safeTime) {
        prevVal = pt.value;
        prevTime = pt.time;
        continue;
      }
      const dt = pt.time - prevTime;
      if (pt.kind === 'linear') {
        if (dt <= 0) return pt.value;
        const frac = (safeTime - prevTime) / dt;
        return prevVal + (pt.value - prevVal) * frac;
      }
      if (pt.kind === 'exp') {
        if (dt <= 0 || prevVal <= 0 || pt.value <= 0) return pt.value;
        const frac = (safeTime - prevTime) / dt;
        return prevVal * Math.pow(pt.value / prevVal, frac);
      }
      return prevVal;
    }
    return prevVal;
  }

  public peakScheduledValue(): number {
    let best = 0;
    for (const ev of this.events) {
      if (ev.value !== null && ev.value > best) {
        best = ev.value;
      }
    }
    return best;
  }

  public maxWrittenValue(): number {
    let best = Number.NEGATIVE_INFINITY;
    for (const v of this.writtenValues) {
      if (v > best) {
        best = v;
      }
    }
    return best;
  }

  private getPrecedingValueBefore(time: number): number {
    let prev = this.intrinsicValue;
    for (const pt of this.schedule) {
      if (pt.time <= time) {
        prev = pt.value;
      } else {
        break;
      }
    }
    return prev;
  }

  private insertPoint(pt: ScheduledPoint): void {
    this.schedule.push(pt);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

class MockNode {
  public readonly kind: string;
  public readonly activeConnections = new Set<MockNode>();
  public readonly connectionHistory: MockNode[] = [];
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect<T extends MockNode>(dest: T): T {
    this.activeConnections.add(dest);
    this.connectionHistory.push(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockGainNode extends MockNode {
  public readonly gain: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictMockAudioParam('gain', 1, getCurrentTime, onViolation);
  }
}

class MockFilterNode extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictMockAudioParam;
  public readonly Q: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('filter');
    this.frequency = new StrictMockAudioParam('frequency', 350, getCurrentTime, onViolation);
    this.Q = new StrictMockAudioParam('Q', 1, getCurrentTime, onViolation);
  }
}

class MockCompressorNode extends MockNode {
  public readonly threshold: StrictMockAudioParam;
  public readonly knee: StrictMockAudioParam;
  public readonly ratio: StrictMockAudioParam;
  public readonly attack: StrictMockAudioParam;
  public readonly release: StrictMockAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('compressor');
    this.threshold = new StrictMockAudioParam('threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictMockAudioParam('knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictMockAudioParam('ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictMockAudioParam('attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictMockAudioParam('release', 0.25, getCurrentTime, onViolation);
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

  public getChannelData(ch: number): Float32Array {
    return this.channels[ch]!;
  }
}

interface MockScheduledSource extends MockNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly startTime: number | null;
  readonly endTime: number;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictMockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  private ended = false;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('oscillator');
    this.frequency = new StrictMockAudioParam('frequency', 440, getCurrentTime, onViolation);
  }

  public get endTime(): number {
    return this.stopTime ?? this.startTime ?? 0;
  }

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when?: number): void {
    this.stopTime = when ?? this.startTime ?? 0;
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

class MockBufferSourceNode extends MockNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  private ended = false;

  constructor() {
    super('bufferSource');
  }

  public get endTime(): number {
    const start = this.startTime ?? 0;
    const dur =
      this.startDuration ??
      (this.buffer !== null ? Math.max(0, this.buffer.duration - (this.startOffset ?? 0)) : 0);
    return this.stopTime !== null ? Math.min(this.stopTime, start + dur) : start + dur;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    this.stopTime = when ?? this.startTime ?? 0;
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

class StrictMockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly filters: MockFilterNode[] = [];
  public readonly compressors: MockCompressorNode[] = [];
  public readonly oscs: MockOscillatorNode[] = [];
  public readonly bufs: MockBufferSourceNode[] = [];
  public readonly allNodes: MockNode[] = [];
  public readonly paramViolations: string[] = [];

  private readonly recordViolation = (msg: string): void => {
    this.paramViolations.push(msg);
  };

  constructor(sampleRate = 44100, initialTimeSec = 2.0) {
    this.sampleRate = sampleRate;
    this.currentTime = initialTimeSec;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): MockGainNode {
    const g = new MockGainNode(() => this.currentTime, this.recordViolation);
    this.gains.push(g);
    this.allNodes.push(g);
    return g;
  }

  public createBiquadFilter(): MockFilterNode {
    const f = new MockFilterNode(() => this.currentTime, this.recordViolation);
    this.filters.push(f);
    this.allNodes.push(f);
    return f;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const c = new MockCompressorNode(() => this.currentTime, this.recordViolation);
    this.compressors.push(c);
    this.allNodes.push(c);
    return c;
  }

  public createOscillator(): MockOscillatorNode {
    const o = new MockOscillatorNode(() => this.currentTime, this.recordViolation);
    this.oscs.push(o);
    this.allNodes.push(o);
    return o;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public createBufferSource(): MockBufferSourceNode {
    const b = new MockBufferSourceNode();
    this.bufs.push(b);
    this.allNodes.push(b);
    return b;
  }

  public getSfxGain(): MockGainNode {
    const comp = this.compressors[0]!;
    const master = this.gains.find((g) => g.connectionHistory.includes(comp))!;
    const feeders = this.gains.filter((g) => g !== master && g.connectionHistory.includes(master));
    return feeders.find((g) => Math.abs(g.gain.evaluateAt(0) - 0.7) < 0.05)!;
  }
}

interface DirectVoiceCapture {
  readonly ctx: StrictMockAudioContext;
  readonly dest: MockGainNode;
  readonly white: MockAudioBuffer | null;
  readonly pink: MockAudioBuffer | null;
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufs: readonly MockBufferSourceNode[];
  readonly filters: readonly MockFilterNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly nodes: readonly AudioNode[];
  readonly startTimeSec: number;
}

function buildDirectVoice(
  params: ElementalCombatSfxParams,
  options?: {
    readonly reducedStimulus?: boolean;
    readonly gainScale?: number;
    readonly pitchDetuneRatio?: number;
    readonly sampleRate?: number;
    readonly startTimeSec?: number;
    readonly whiteDurationSec?: number | null;
    readonly pinkDurationSec?: number | null;
  },
): DirectVoiceCapture {
  const sr = options?.sampleRate ?? 44100;
  const startTimeSec = options?.startTimeSec ?? 2.0;
  const ctx = new StrictMockAudioContext(sr, startTimeSec);
  const dest = ctx.createGain();
  dest.connect(ctx.destination);
  const whiteDur = options?.whiteDurationSec === undefined ? 1.5 : options.whiteDurationSec;
  const pinkDur = options?.pinkDurationSec === undefined ? 1.5 : options.pinkDurationSec;
  const white =
    whiteDur !== null ? ctx.createBuffer(1, Math.max(1, Math.round(sr * whiteDur)), sr) : null;
  const pink =
    pinkDur !== null ? ctx.createBuffer(1, Math.max(1, Math.round(sr * pinkDur)), sr) : null;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];

  const o0 = ctx.oscs.length;
  const b0 = ctx.bufs.length;
  const f0 = ctx.filters.length;
  const g0 = ctx.gains.length;

  buildElementalCombatVoice({
    ctx: ctx.asAudioContext(),
    dest: dest as unknown as GainNode,
    startTimeSec,
    whiteNoiseBuffer: white as unknown as AudioBuffer | null,
    pinkNoiseBuffer: pink as unknown as AudioBuffer | null,
    rng: () => 0.25,
    sources,
    nodes,
    params,
    gainScale: options?.gainScale ?? 1.0,
    pitchDetuneRatio: options?.pitchDetuneRatio ?? 1.0,
    reducedStimulus: options?.reducedStimulus ?? false,
  });

  return {
    ctx,
    dest,
    white,
    pink,
    oscs: ctx.oscs.slice(o0),
    bufs: ctx.bufs.slice(b0),
    filters: ctx.filters.slice(f0),
    gains: ctx.gains.slice(g0),
    sources,
    nodes,
    startTimeSec,
  };
}

function collectGainChains(source: MockNode, target: MockNode): MockGainNode[][] {
  const chains: MockGainNode[][] = [];
  const walk = (node: MockNode, gains: MockGainNode[], visited: Set<MockNode>): void => {
    if (node === target) {
      chains.push([...gains]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    const nextGains = node instanceof MockGainNode ? [...gains, node] : gains;
    for (const next of node.connectionHistory) {
      walk(next, nextGains, visited);
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockNode>());
  return chains;
}

function measureVoicePeaks(
  sources: readonly MockScheduledSource[],
  target: MockNode,
  startSec: number,
): { readonly instantaneousPeak: number; readonly allNodePeakSum: number } {
  interface Branch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
    readonly peak: number;
  }
  const branches: Branch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = startSec;
  let maxEnd = startSec + 0.2;

  for (const src of sources) {
    const start = src.startTime ?? startSec;
    const end = src.endTime;
    if (end <= start) continue;
    minStart = Math.min(minStart, start);
    maxEnd = Math.max(maxEnd, end);
    for (const gains of collectGainChains(src, target)) {
      const peak = gains.reduce((acc, g) => acc * g.gain.peakScheduledValue(), 1);
      branches.push({ start, end, gains, peak });
      sampleTimes.add(start);
      sampleTimes.add(end);
      for (const g of gains) {
        for (const ev of g.gain.events) {
          if (ev.time >= start - 1e-9 && ev.time <= end + 1e-9) {
            sampleTimes.add(ev.time);
          }
        }
      }
    }
  }
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }

  let instantaneousPeak = 0;
  for (const t of sampleTimes) {
    let sum = 0;
    for (const br of branches) {
      if (t < br.start - 1e-9 || t > br.end + 1e-9) continue;
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      sum += prod;
    }
    if (sum > instantaneousPeak) instantaneousPeak = sum;
  }

  const allNodePeakSum = branches.reduce((acc, br) => acc + br.peak, 0);
  return { instantaneousPeak, allNodePeakSum };
}

function extractAttackSec(gain: MockGainNode): number {
  const setEv = gain.gain.events.find((e) => e.kind === 'set');
  const linEv = gain.gain.events.find((e) => e.kind === 'linear');
  expect(setEv, 'envelope set event').toBeDefined();
  expect(linEv, 'envelope linear attack event').toBeDefined();
  return linEv!.time - setEv!.time;
}

function getOscBranch(
  osc: MockOscillatorNode,
): { readonly gain: MockGainNode; readonly filter: MockFilterNode } {
  const gain = osc.connectionHistory.find((n): n is MockGainNode => n instanceof MockGainNode);
  expect(gain, 'osc -> gain').toBeDefined();
  const filter = gain!.connectionHistory.find(
    (n): n is MockFilterNode => n instanceof MockFilterNode,
  );
  expect(filter, 'gain -> filter').toBeDefined();
  return { gain: gain!, filter: filter! };
}

function getBufBranch(
  buf: MockBufferSourceNode,
): { readonly filter: MockFilterNode; readonly gain: MockGainNode } {
  const filter = buf.connectionHistory.find(
    (n): n is MockFilterNode => n instanceof MockFilterNode,
  );
  expect(filter, 'buf -> filter').toBeDefined();
  const gain = filter!.connectionHistory.find((n): n is MockGainNode => n instanceof MockGainNode);
  expect(gain, 'filter -> gain').toBeDefined();
  return { filter: filter!, gain: gain! };
}

// =============================================================================
// 1. appendShieldAbsorbLayer: reducedStimulus + cutoffMul + normal zero-regression
// =============================================================================

describe('[R43-3][P1] appendShieldAbsorbLayer reducedStimulus & cutoffMul shaping', () => {
  it('preserves bit-identical neutral normal behavior while scaling BP/LP by cutoffMul * (calm ? 0.72 : 1), softening Q <= 1.8, attack >= 4ms, gain 0.78x, and sparkle in calm mode across all 5 elements', () => {
    for (const element of ALL_ELEMENTS) {
      const baseNormal = buildDirectVoice({
        element,
        tier: 'light',
        relation: 'neutral',
        shieldAbsorbed: false,
      });
      const normNeu = buildDirectVoice(
        { element, tier: 'light', relation: 'neutral', shieldAbsorbed: true },
        { reducedStimulus: false },
      );
      const normDis = buildDirectVoice(
        { element, tier: 'light', relation: 'disadvantage', shieldAbsorbed: true },
        { reducedStimulus: false },
      );
      const calmNeu = buildDirectVoice(
        { element, tier: 'light', relation: 'neutral', shieldAbsorbed: true },
        { reducedStimulus: true },
      );
      const calmDis = buildDirectVoice(
        { element, tier: 'light', relation: 'disadvantage', shieldAbsorbed: true },
        { reducedStimulus: true },
      );

      for (const cap of [normNeu, normDis, calmNeu, calmDis]) {
        expect(cap.ctx.paramViolations, `${element}: zero AudioParam violations`).toEqual([]);
        expect(cap.oscs.length, `${element}: +2 shield absorb oscs`).toBe(baseNormal.oscs.length + 2);
      }

      const inspectAbsorb = (cap: DirectVoiceCapture) => {
        const deflectOsc = cap.oscs[cap.oscs.length - 2]!;
        const sparkleOsc = cap.oscs[cap.oscs.length - 1]!;
        const deflect = getOscBranch(deflectOsc);
        const sparkle = getOscBranch(sparkleOsc);
        const t = cap.startTimeSec;
        return {
          deflectOsc,
          sparkleOsc,
          deflectBpHz: deflect.filter.frequency.evaluateAt(t),
          deflectQ: deflect.filter.Q.value,
          deflectAtk: extractAttackSec(deflect.gain),
          deflectPeak: deflect.gain.gain.peakScheduledValue(),
          sparkleLpHz: sparkle.filter.frequency.evaluateAt(t),
          sparkleQ: sparkle.filter.Q.value,
          sparkleAtk: extractAttackSec(sparkle.gain),
          sparklePeak: sparkle.gain.gain.peakScheduledValue(),
          sparkleHz: sparkleOsc.frequency.evaluateAt(t),
        };
      };

      const nn = inspectAbsorb(normNeu);
      const nd = inspectAbsorb(normDis);
      const cn = inspectAbsorb(calmNeu);
      const cd = inspectAbsorb(calmDis);

      // Normal neutral zero-regression
      expect(nn.deflectBpHz, `${element} normNeu BP`).toBeCloseTo(1150, 4);
      expect(nn.deflectQ, `${element} normNeu Q`).toBeCloseTo(2.4, 4);
      expect(nn.deflectAtk, `${element} normNeu atk`).toBeCloseTo(0.002, 6);
      expect(nn.deflectPeak, `${element} normNeu deflectPeak`).toBeCloseTo(0.028, 6);
      expect(nn.sparkleLpHz, `${element} normNeu sparkleLP`).toBeCloseTo(3200, 4);
      expect(nn.sparkleAtk, `${element} normNeu sparkleAtk`).toBeCloseTo(0.002, 6);
      expect(nn.sparklePeak, `${element} normNeu sparklePeak`).toBeCloseTo(0.012, 6);
      expect(nn.sparkleHz, `${element} normNeu sparkleHz`).toBeCloseTo(1760, 4);

      // Resisted normal (`cutoffMul = 0.72`, `reducedStimulus = false`)
      expect(nd.deflectBpHz, `${element} normDis BP * 0.72`).toBeCloseTo(
        1150 * DISADVANTAGE_CUTOFF_MUL,
        4,
      );
      expect(nd.sparkleLpHz, `${element} normDis LP * 0.72`).toBeCloseTo(
        3200 * DISADVANTAGE_CUTOFF_MUL,
        4,
      );
      expect(nd.deflectQ, `${element} normDis keeps normal Q`).toBeCloseTo(2.4, 4);

      // Calm neutral (`cutoffMul = 1.0`, `reducedStimulus = true`)
      expect(cn.deflectBpHz, `${element} calmNeu BP * 0.72`).toBeCloseTo(
        1150 * CALM_FILTER_MUL,
        4,
      );
      expect(cn.sparkleLpHz, `${element} calmNeu LP * 0.72`).toBeCloseTo(
        3200 * CALM_FILTER_MUL,
        4,
      );
      expect(cn.deflectQ, `${element} calmNeu Q <= 1.8`).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cn.sparkleQ, `${element} calmNeu sparkleQ <= 1.8`).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cn.deflectAtk, `${element} calmNeu deflectAtk >= 4ms`).toBeGreaterThanOrEqual(
        0.004 - 1e-9,
      );
      expect(cn.sparkleAtk, `${element} calmNeu sparkleAtk >= 4ms`).toBeGreaterThanOrEqual(
        0.004 - 1e-9,
      );
      expect(cn.deflectPeak / nn.deflectPeak, `${element} calmNeu deflect gain 0.78x`).toBeCloseTo(
        CALM_GAIN_MUL,
        4,
      );
      // Sparkle is softened in calm mode (lower frequency and reduced gain, yet remains audible)
      expect(cn.sparkleHz, `${element} calmNeu sparkleHz lowered from 1760Hz`).toBeLessThan(1600);
      expect(cn.sparkleHz, `${element} calmNeu sparkleHz still bright jade ping`).toBeGreaterThan(
        1100,
      );
      expect(
        cn.sparklePeak,
        `${element} calmNeu sparklePeak softened <= 0.5 * 0.78x normal`,
      ).toBeLessThanOrEqual(nn.sparklePeak * CALM_GAIN_MUL * 0.5 + 1e-6);
      expect(cn.sparklePeak, `${element} calmNeu sparkle still audible`).toBeGreaterThan(0.002);

      // Calm resisted (`cutoffMul = 0.72` * `calm = 0.72` = 0.5184)
      const compoundMul = DISADVANTAGE_CUTOFF_MUL * CALM_FILTER_MUL;
      expect(cd.deflectBpHz, `${element} calmDis BP compounds 0.72*0.72`).toBeCloseTo(
        1150 * compoundMul,
        4,
      );
      expect(cd.sparkleLpHz, `${element} calmDis LP compounds 0.72*0.72`).toBeCloseTo(
        3200 * compoundMul,
        4,
      );
      expect(cd.deflectBpHz).toBeGreaterThanOrEqual(20);
      expect(cd.sparkleLpHz).toBeGreaterThanOrEqual(20);
      expect(cd.deflectQ).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cd.deflectAtk).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(cd.sparkleAtk).toBeGreaterThanOrEqual(0.004 - 1e-9);
    }
  });
});

// =============================================================================
// 2. appendShieldPierceLayer: reducedStimulus + cutoffMul + normal zero-regression
// =============================================================================

describe('[R43-3][P1] appendShieldPierceLayer reducedStimulus & cutoffMul shaping', () => {
  it('preserves bit-identical neutral normal behavior while scaling LP by cutoffMul * (calm ? 0.72 : 1), softening attack >= 4ms, gain 0.78x, and converging high sine sweep in calm mode', () => {
    for (const element of ALL_ELEMENTS) {
      const baseNormal = buildDirectVoice({
        element,
        tier: 'heavy',
        relation: 'neutral',
        piercesShield: false,
      });
      const normNeu = buildDirectVoice(
        { element, tier: 'heavy', relation: 'neutral', piercesShield: true },
        { reducedStimulus: false },
      );
      const normDis = buildDirectVoice(
        { element, tier: 'heavy', relation: 'disadvantage', piercesShield: true },
        { reducedStimulus: false },
      );
      const calmNeu = buildDirectVoice(
        { element, tier: 'heavy', relation: 'neutral', piercesShield: true },
        { reducedStimulus: true },
      );
      const calmDis = buildDirectVoice(
        { element, tier: 'heavy', relation: 'disadvantage', piercesShield: true },
        { reducedStimulus: true },
      );

      for (const cap of [normNeu, normDis, calmNeu, calmDis]) {
        expect(cap.ctx.paramViolations, `${element}: zero AudioParam violations`).toEqual([]);
        expect(cap.oscs.length, `${element}: +1 shield pierce osc`).toBe(baseNormal.oscs.length + 1);
      }

      const inspectPierce = (cap: DirectVoiceCapture) => {
        const osc = cap.oscs[cap.oscs.length - 1]!;
        const br = getOscBranch(osc);
        const t = cap.startTimeSec;
        return {
          lpHz: br.filter.frequency.evaluateAt(t),
          lpQ: br.filter.Q.value,
          atk: extractAttackSec(br.gain),
          peak: br.gain.gain.peakScheduledValue(),
          startHz: osc.frequency.evaluateAt(t),
          apexHz: osc.frequency.evaluateAt(t + 0.018),
          tailHz: osc.frequency.evaluateAt(t + 0.072),
        };
      };

      const nn = inspectPierce(normNeu);
      const nd = inspectPierce(normDis);
      const cn = inspectPierce(calmNeu);
      const cd = inspectPierce(calmDis);

      // Normal neutral zero-regression
      expect(nn.lpHz, `${element} normNeu LP`).toBeCloseTo(3600, 4);
      expect(nn.lpQ, `${element} normNeu Q`).toBeCloseTo(0.9, 4);
      expect(nn.atk, `${element} normNeu atk`).toBeCloseTo(0.002, 6);
      expect(nn.peak, `${element} normNeu peak`).toBeCloseTo(0.024, 6);
      expect(nn.startHz, `${element} normNeu startHz`).toBeCloseTo(1318.5, 4);
      expect(nn.apexHz, `${element} normNeu apexHz`).toBeCloseTo(1760.0, 4);
      expect(nn.tailHz, `${element} normNeu tailHz`).toBeCloseTo(987.8, 4);

      // Resisted normal (`cutoffMul = 0.72`)
      expect(nd.lpHz, `${element} normDis LP * 0.72`).toBeCloseTo(
        3600 * DISADVANTAGE_CUTOFF_MUL,
        4,
      );

      // Calm neutral (`reducedStimulus = true`)
      expect(cn.lpHz, `${element} calmNeu LP * 0.72`).toBeCloseTo(3600 * CALM_FILTER_MUL, 4);
      expect(cn.lpQ, `${element} calmNeu Q <= 1.8`).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cn.atk, `${element} calmNeu atk >= 4ms`).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(cn.peak / nn.peak, `${element} calmNeu gain 0.78x`).toBeCloseTo(CALM_GAIN_MUL, 4);
      // Converged sine glint avoids piercing 1760Hz apex while preserving unmistakable rise-then-drop contour
      expect(cn.startHz, `${element} calmNeu startHz < normal`).toBeLessThan(nn.startHz);
      expect(cn.apexHz, `${element} calmNeu apexHz < 1600Hz`).toBeLessThan(1600);
      expect(cn.tailHz, `${element} calmNeu tailHz < normal`).toBeLessThan(nn.tailHz);
      expect(cn.apexHz, `${element} calmNeu rises to clear apex`).toBeGreaterThan(cn.startHz * 1.15);
      expect(cn.tailHz, `${element} calmNeu drops below start`).toBeLessThan(cn.startHz);

      // Calm resisted (`cutoffMul = 0.72` * `calm = 0.72` = 0.5184)
      expect(cd.lpHz, `${element} calmDis LP compounds 0.72*0.72`).toBeCloseTo(
        3600 * DISADVANTAGE_CUTOFF_MUL * CALM_FILTER_MUL,
        4,
      );
      expect(cd.atk).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(cd.peak / nn.peak).toBeCloseTo(CALM_GAIN_MUL, 4);
    }
  });
});

// =============================================================================
// 3. appendAoeSweepLayer: reducedStimulus + cutoffMul across all 5 elements
// =============================================================================

describe('[R43-3][P1] appendAoeSweepLayer reducedStimulus & cutoffMul shaping', () => {
  const EXPECTED_AOE_BASE: Readonly<
    Record<
      ElementId,
      {
        readonly startHz: number;
        readonly apexHz: number;
        readonly endHz: number;
        readonly q: number;
        readonly peak: number;
        readonly attackSec: number;
        readonly decaySec: number;
      }
    >
  > = {
    metal: { startHz: 1400, apexHz: 3400, endHz: 1700, q: 2.2, peak: 0.019, attackSec: 0.024, decaySec: 0.136 },
    wood: { startHz: 420, apexHz: 1450, endHz: 560, q: 2.0, peak: 0.02, attackSec: 0.026, decaySec: 0.134 },
    water: { startHz: 520, apexHz: 1850, endHz: 680, q: 2.6, peak: 0.02, attackSec: 0.026, decaySec: 0.144 },
    fire: { startHz: 340, apexHz: 1300, endHz: 420, q: 1.7, peak: 0.021, attackSec: 0.024, decaySec: 0.146 },
    earth: { startHz: 260, apexHz: 780, endHz: 310, q: 1.6, peak: 0.02, attackSec: 0.026, decaySec: 0.144 },
  };

  it('scales AoE bandpass sweep start/apex/end by cutoffMul * (calm ? 0.72 : 1), clamps Q <= 1.8, keeps attack >= 4ms, attenuates gain by 0.78x, and softens metal noise texture in calm mode', () => {
    for (const element of ALL_ELEMENTS) {
      const spec = EXPECTED_AOE_BASE[element];
      const normNeu = buildDirectVoice(
        { element, tier: 'light', relation: 'neutral', isAoe: true },
        { reducedStimulus: false },
      );
      const normDis = buildDirectVoice(
        { element, tier: 'light', relation: 'disadvantage', isAoe: true },
        { reducedStimulus: false },
      );
      const calmNeu = buildDirectVoice(
        { element, tier: 'light', relation: 'neutral', isAoe: true },
        { reducedStimulus: true },
      );
      const calmDis = buildDirectVoice(
        { element, tier: 'light', relation: 'disadvantage', isAoe: true },
        { reducedStimulus: true },
      );

      const inspectAoe = (cap: DirectVoiceCapture, relation: CombatAudioRelation) => {
        expect(cap.ctx.paramViolations).toEqual([]);
        const buf = cap.bufs[cap.bufs.length - 1]!;
        const br = getBufBranch(buf);
        const t = cap.startTimeSec;
        const totalDur = spec.attackSec + spec.decaySec * (relation === 'disadvantage' ? 0.85 : 1.0);
        return {
          buffer: buf.buffer,
          startHz: br.filter.frequency.evaluateAt(t),
          apexHz: br.filter.frequency.evaluateAt(t + totalDur * 0.42),
          endHz: br.filter.frequency.evaluateAt(t + totalDur),
          q: br.filter.Q.value,
          atk: extractAttackSec(br.gain),
          peak: br.gain.gain.peakScheduledValue(),
        };
      };

      const nn = inspectAoe(normNeu, 'neutral');
      const nd = inspectAoe(normDis, 'disadvantage');
      const cn = inspectAoe(calmNeu, 'neutral');
      const cd = inspectAoe(calmDis, 'disadvantage');

      // Normal neutral zero-regression
      expect(nn.startHz, `${element} normNeu startHz`).toBeCloseTo(spec.startHz, 3);
      expect(nn.apexHz, `${element} normNeu apexHz`).toBeCloseTo(spec.apexHz, 3);
      expect(nn.endHz, `${element} normNeu endHz`).toBeCloseTo(spec.endHz, 3);
      expect(nn.q, `${element} normNeu Q`).toBeCloseTo(spec.q, 4);
      expect(nn.peak, `${element} normNeu peak`).toBeCloseTo(spec.peak, 6);
      if (element === 'metal') {
        expect(nn.buffer, 'metal normal AoE uses whiteNoiseBuffer').toBe(normNeu.white);
      }

      // Resisted normal (`cutoffMul = 0.72`)
      expect(nd.startHz, `${element} normDis startHz`).toBeCloseTo(
        spec.startHz * DISADVANTAGE_CUTOFF_MUL,
        3,
      );
      expect(nd.apexHz, `${element} normDis apexHz`).toBeCloseTo(
        spec.apexHz * DISADVANTAGE_CUTOFF_MUL,
        3,
      );
      expect(nd.endHz, `${element} normDis endHz`).toBeCloseTo(
        spec.endHz * DISADVANTAGE_CUTOFF_MUL,
        3,
      );

      // Calm neutral (`reducedStimulus = true`)
      expect(cn.startHz, `${element} calmNeu startHz * 0.72`).toBeCloseTo(
        spec.startHz * CALM_FILTER_MUL,
        3,
      );
      expect(cn.apexHz, `${element} calmNeu apexHz * 0.72`).toBeCloseTo(
        spec.apexHz * CALM_FILTER_MUL,
        3,
      );
      expect(cn.endHz, `${element} calmNeu endHz * 0.72`).toBeCloseTo(
        spec.endHz * CALM_FILTER_MUL,
        3,
      );
      expect(cn.q, `${element} calmNeu Q <= 1.8`).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cn.atk, `${element} calmNeu atk >= 4ms`).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(cn.peak / nn.peak, `${element} calmNeu peak 0.78x`).toBeCloseTo(CALM_GAIN_MUL, 4);
      if (element === 'metal') {
        // Metal calm AoE softens to pink noise when available and caps apex well below 3400Hz
        expect(cn.buffer, 'metal calm AoE prefers gentler pinkNoiseBuffer').toBe(calmNeu.pink);
        expect(cn.apexHz, 'metal calm apex stays <= 2500Hz').toBeLessThanOrEqual(2500);
      }

      // Calm resisted (`cutoffMul = 0.72` * `calm = 0.72` = 0.5184)
      const compoundMul = DISADVANTAGE_CUTOFF_MUL * CALM_FILTER_MUL;
      expect(cd.startHz, `${element} calmDis startHz`).toBeCloseTo(spec.startHz * compoundMul, 3);
      expect(cd.apexHz, `${element} calmDis apexHz`).toBeCloseTo(spec.apexHz * compoundMul, 3);
      expect(cd.endHz, `${element} calmDis endHz`).toBeCloseTo(spec.endHz * compoundMul, 3);
      expect(cd.q, `${element} calmDis Q <= 1.8`).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(cd.atk, `${element} calmDis atk >= 4ms`).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(cd.peak / nn.peak, `${element} calmDis peak 0.78x`).toBeCloseTo(CALM_GAIN_MUL, 4);
    }

    // Metal calm AoE still falls back cleanly to whiteNoiseBuffer when pinkNoiseBuffer is null
    const metalCalmWhiteOnly = buildDirectVoice(
      { element: 'metal', tier: 'light', relation: 'neutral', isAoe: true },
      { reducedStimulus: true, whiteDurationSec: 1.5, pinkDurationSec: null },
    );
    const fallbackBuf = metalCalmWhiteOnly.bufs[metalCalmWhiteOnly.bufs.length - 1]!;
    expect(fallbackBuf.buffer).toBe(metalCalmWhiteOnly.white);
    const fbBr = getBufBranch(fallbackBuf);
    expect(fbBr.filter.Q.value).toBeLessThanOrEqual(1.8 + 1e-6);
    expect(fbBr.filter.frequency.evaluateAt(metalCalmWhiteOnly.startTimeSec)).toBeCloseTo(
      1400 * CALM_FILTER_MUL,
      3,
    );
  });

  it('applies identical calm/resisted filter, Q, attack, and 0.78x gain shaping to the null-buffer AoE tonal fallback and keeps tight short buffers strictly bounded', () => {
    for (const element of ALL_ELEMENTS) {
      const spec = EXPECTED_AOE_BASE[element];
      const normNull = buildDirectVoice(
        { element, tier: 'heavy', relation: 'neutral', isAoe: true },
        { reducedStimulus: false, whiteDurationSec: null, pinkDurationSec: null },
      );
      const calmNull = buildDirectVoice(
        { element, tier: 'heavy', relation: 'disadvantage', isAoe: true },
        { reducedStimulus: true, whiteDurationSec: null, pinkDurationSec: null },
      );
      expect(calmNull.ctx.paramViolations).toEqual([]);
      expect(calmNull.bufs).toHaveLength(0);

      const normOsc = normNull.oscs[normNull.oscs.length - 1]!;
      const calmOsc = calmNull.oscs[calmNull.oscs.length - 1]!;
      const normBp = normOsc.connectionHistory.find(
        (n): n is MockFilterNode => n instanceof MockFilterNode,
      )!;
      const calmBp = calmOsc.connectionHistory.find(
        (n): n is MockFilterNode => n instanceof MockFilterNode,
      )!;
      const normGain = normBp.connectionHistory.find(
        (n): n is MockGainNode => n instanceof MockGainNode,
      )!;
      const calmGain = calmBp.connectionHistory.find(
        (n): n is MockGainNode => n instanceof MockGainNode,
      )!;

      expect(calmBp.type).toBe('bandpass');
      expect(calmBp.Q.value).toBeLessThanOrEqual(1.8 + 1e-6);
      expect(calmBp.frequency.evaluateAt(calmNull.startTimeSec)).toBeCloseTo(
        spec.startHz * DISADVANTAGE_CUTOFF_MUL * CALM_FILTER_MUL,
        3,
      );
      expect(extractAttackSec(calmGain)).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(
        calmGain.gain.peakScheduledValue() / normGain.gain.peakScheduledValue(),
        `${element} null-buffer fallback calm gain 0.78x`,
      ).toBeCloseTo(CALM_GAIN_MUL, 4);

      // Short 6ms buffer under calm + AoE stays bounded within source duration
      const shortCalm = buildDirectVoice(
        { element, tier: 'light', relation: 'disadvantage', isAoe: true },
        { reducedStimulus: true, whiteDurationSec: 0.006, pinkDurationSec: 0.006 },
      );
      expect(shortCalm.ctx.paramViolations).toEqual([]);
      const aoeBuf = shortCalm.bufs[shortCalm.bufs.length - 1]!;
      const aoeBr = getBufBranch(aoeBuf);
      const srcEnd = aoeBuf.startTime! + aoeBuf.startDuration!;
      for (const ev of aoeBr.gain.gain.events) {
        expect(ev.time).toBeLessThanOrEqual(srcEnd + 1e-9);
      }
      for (const ev of aoeBr.filter.frequency.events) {
        expect(ev.time).toBeLessThanOrEqual(srcEnd + 1e-9);
      }
    }
  });
});

// =============================================================================
// 4. Peak Cap, Single<=AoE Monotonicity, Nyquist Safety, NightcodexAudio Cleanup
// =============================================================================

describe('[R43-3][P1] MAX_ELEMENTAL_VOICE_PEAK_CAP, Nyquist clamping, and NightcodexAudio calm lifecycle', () => {
  it('enforces <= 0.296 * gainScale, Single <= AoE monotonicity, and 100% node/source tracking across the full calm & normal overlay matrix', () => {
    const shieldStates: ReadonlyArray<Partial<ElementalCombatSfxParams>> = [
      {},
      { shieldAbsorbed: true },
      { piercesShield: true },
    ];

    for (const gainScale of [1.0, 0.78, 0.05] as const) {
      const cap = MAX_ELEMENTAL_VOICE_PEAK_CAP * gainScale + 1e-6;
      for (const reducedStimulus of [false, true]) {
        for (const element of ALL_ELEMENTS) {
          for (const relation of ALL_RELATIONS) {
            for (const tier of ALL_TIERS) {
              for (const isCrit of [false, true]) {
                for (const shieldState of shieldStates) {
                  const tag = `${element}/${tier}/${relation}/crit=${isCrit}/${JSON.stringify(shieldState)}/calm=${reducedStimulus}/gs=${gainScale}`;
                  const single = buildDirectVoice(
                    { element, tier, relation, isCrit, ...shieldState, isAoe: false },
                    { reducedStimulus, gainScale },
                  );
                  const aoe = buildDirectVoice(
                    { element, tier, relation, isCrit, ...shieldState, isAoe: true },
                    { reducedStimulus, gainScale },
                  );

                  // 100% node/source tracking (zero orphan nodes)
                  expect(single.sources.length, `${tag} single sources tracked`).toBe(
                    single.oscs.length + single.bufs.length,
                  );
                  expect(single.nodes.length, `${tag} single nodes tracked`).toBe(
                    single.filters.length + single.gains.length,
                  );
                  expect(aoe.sources.length, `${tag} aoe sources tracked`).toBe(
                    aoe.oscs.length + aoe.bufs.length,
                  );
                  expect(aoe.nodes.length, `${tag} aoe nodes tracked`).toBe(
                    aoe.filters.length + aoe.gains.length,
                  );

                  const singlePeaks = measureVoicePeaks(
                    [...single.oscs, ...single.bufs],
                    single.dest,
                    single.startTimeSec,
                  );
                  const aoePeaks = measureVoicePeaks(
                    [...aoe.oscs, ...aoe.bufs],
                    aoe.dest,
                    aoe.startTimeSec,
                  );

                  expect(singlePeaks.allNodePeakSum, `${tag} single allNode <= cap`).toBeLessThanOrEqual(cap);
                  expect(singlePeaks.instantaneousPeak, `${tag} single inst <= cap`).toBeLessThanOrEqual(cap);
                  expect(aoePeaks.allNodePeakSum, `${tag} aoe allNode <= cap`).toBeLessThanOrEqual(cap);
                  expect(aoePeaks.instantaneousPeak, `${tag} aoe inst <= cap`).toBeLessThanOrEqual(cap);

                  expect(singlePeaks.allNodePeakSum, `${tag} single <= aoe allNode`).toBeLessThanOrEqual(
                    aoePeaks.allNodePeakSum + 1e-6,
                  );
                  expect(singlePeaks.instantaneousPeak, `${tag} single <= aoe inst`).toBeLessThanOrEqual(
                    aoePeaks.instantaneousPeak + 1e-6,
                  );
                }
              }
            }
          }
        }
      }
    }
  });

  it('clamps all micro-layer frequencies <= Nyquist on 8kHz / 16kHz / 1200Hz contexts and releases 100% of nodes via NightcodexAudio onended & dispose', () => {
    // 1. Low sample-rate Nyquist safety
    for (const sr of [8000, 16000, 1200] as const) {
      const nyqCap = sr * 0.45;
      for (const reducedStimulus of [false, true]) {
        for (const overlay of [
          { shieldAbsorbed: true, isAoe: true },
          { piercesShield: true, isAoe: true },
        ] as const) {
          const cap = buildDirectVoice(
            {
              element: 'metal',
              tier: 'ultimate',
              relation: 'disadvantage',
              isCrit: true,
              ...overlay,
            },
            { reducedStimulus, sampleRate: sr },
          );
          expect(cap.ctx.paramViolations, `sr=${sr} calm=${reducedStimulus} zero violations`).toEqual([]);
          for (const f of cap.filters) {
            expect(
              f.frequency.maxWrittenValue(),
              `sr=${sr} calm=${reducedStimulus} ${f.type} <= ${nyqCap}`,
            ).toBeLessThanOrEqual(nyqCap + 1e-6);
            expect(f.frequency.evaluateAt(cap.startTimeSec)).toBeGreaterThan(0);
          }
          for (const o of cap.oscs) {
            expect(
              o.frequency.maxWrittenValue(),
              `sr=${sr} calm=${reducedStimulus} osc <= ${nyqCap}`,
            ).toBeLessThanOrEqual(nyqCap + 1e-6);
          }
        }
      }
    }

    // 2. End-to-end NightcodexAudio calm vs normal + 100% onended & dispose teardown
    const overlays: ReadonlyArray<{ readonly label: string; readonly params: ElementalCombatSfxParams }> = [
      {
        label: 'metal shieldAbsorbed',
        params: { element: 'metal', tier: 'heavy', relation: 'neutral', shieldAbsorbed: true },
      },
      {
        label: 'fire piercesShield',
        params: { element: 'fire', tier: 'heavy', relation: 'neutral', piercesShield: true },
      },
      {
        label: 'metal AoE sweep',
        params: { element: 'metal', tier: 'heavy', relation: 'neutral', isAoe: true },
      },
      {
        label: 'earth resisted shieldAbsorbed + AoE',
        params: {
          element: 'earth',
          tier: 'ultimate',
          relation: 'disadvantage',
          shieldAbsorbed: true,
          isAoe: true,
        },
      },
    ];

    for (const item of overlays) {
      const runAudio = (reducedStimulus: boolean) => {
        const ctx = new StrictMockAudioContext(44100, 2.0);
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus,
        });
        expect(audio.unlock()).toBe(true);
        const sfxGain = ctx.getSfxGain();
        const n0 = ctx.allNodes.length;
        const o0 = ctx.oscs.length;
        const b0 = ctx.bufs.length;
        const f0 = ctx.filters.length;

        const played = audio.playElementalCombatSfx(item.params);
        expect(played, `${item.label} calm=${reducedStimulus} played`).toBe(true);
        expect(ctx.paramViolations).toEqual([]);

        const voiceNodes = ctx.allNodes.slice(n0);
        const voiceSources: MockScheduledSource[] = [...ctx.oscs.slice(o0), ...ctx.bufs.slice(b0)];
        const voiceFilters = ctx.filters.slice(f0);
        const peaks = measureVoicePeaks(voiceSources, sfxGain, 2.0);
        const maxFilterHz = Math.max(0, ...voiceFilters.map((f) => f.frequency.maxWrittenValue()));

        // Trigger onended on every scheduled source and verify 100% cleanup
        for (const src of voiceSources) {
          expect(src.onended).not.toBeNull();
          src.triggerEnded();
        }
        for (const node of voiceNodes) {
          expect(node.disconnectCount, `${item.label} node disconnected on onended`).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size, `${item.label} node has 0 active connections`).toBe(0);
        }

        audio.dispose();
        for (const node of ctx.allNodes) {
          expect(node.disconnectCount, `${item.label} dispose disconnected all nodes`).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size, `${item.label} dispose left 0 connections`).toBe(0);
        }
        return { peaks, maxFilterHz };
      };

      const full = runAudio(false);
      const calm = runAudio(true);

      // Calm peak strictly below full * 0.78 by a real margin (calmGain + micro-layer softening)
      expect(
        calm.peaks.allNodePeakSum,
        `${item.label}: calm allNodePeakSum strictly < full * 0.78 - 0.002`,
      ).toBeLessThan(full.peaks.allNodePeakSum * CALM_GAIN_MUL - 0.002);
      expect(
        calm.peaks.instantaneousPeak,
        `${item.label}: calm instantaneousPeak <= full * 0.78`,
      ).toBeLessThanOrEqual(full.peaks.instantaneousPeak * CALM_GAIN_MUL + 1e-6);
      expect(
        calm.peaks.allNodePeakSum,
        `${item.label}: calm peak stays <= 0.296 * 0.78`,
      ).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP * CALM_GAIN_MUL + 1e-6);
    }
  });
});
