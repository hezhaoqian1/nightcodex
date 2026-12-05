import { describe, expect, it } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/synth';
import { buildElementalCombatVoice } from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';
import type { BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Strict WebIDL-Compliant Mock WebAudio Harness (finite getter/setter checks)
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

class StrictMockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];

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
      const msg = `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires positive preceding value, got ${prevValue}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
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

  public cancelScheduledValues(cancelTime: number): StrictMockAudioParam {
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

  public maxWrittenValue(): number {
    let best = 0;
    for (const ev of this.events) {
      if (ev.value !== null && ev.value > best) {
        best = ev.value;
      }
    }
    return best;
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

type ConnectionTarget = MockAudioNode | StrictMockAudioParam;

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
  public readonly gain: StrictMockAudioParam;
  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictMockAudioParam('gain', 1, getCurrentTime, onViolation);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictMockAudioParam;
  public readonly Q: StrictMockAudioParam;
  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('biquadFilter');
    this.frequency = new StrictMockAudioParam('frequency', 350, getCurrentTime, onViolation);
    this.Q = new StrictMockAudioParam('Q', 1, getCurrentTime, onViolation);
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
    this.threshold = new StrictMockAudioParam('threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictMockAudioParam('knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictMockAudioParam('ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictMockAudioParam('attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictMockAudioParam('release', 0.25, getCurrentTime, onViolation);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  readonly stopCallCount: number;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictMockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  private ended = false;
  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new StrictMockAudioParam('frequency', 440, getCurrentTime, onViolation);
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
    this.stopCallCount += 1;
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
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(ch: number): Float32Array {
    return this.channels[ch]!;
  }
}

class MockBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  private ended = false;
  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('bufferSource');
    this.getCurrentTime = getCurrentTime;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    if (this.started) throw new Error('BufferSource started twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid buf start(${when})`);
    if (!Number.isFinite(offset) || offset < 0) throw new RangeError(`Invalid buf offset(${offset})`);
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid buf duration(${duration})`);
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid buf stop(${when})`);
    }
    this.stopCallCount += 1;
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

class StrictMockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime = 2.0;
  public readonly sampleRate: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly paramViolations: string[] = [];
  public failOscillatorAfter = -1;
  public failFilterAfter = -1;

  constructor(sampleRate = 44100) {
    this.sampleRate = sampleRate;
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

  private readonly recordViolation = (msg: string): void => {
    this.paramViolations.push(msg);
  };

  public createGain(): MockGainNode {
    const node = new MockGainNode(() => this.currentTime, this.recordViolation);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const node = new MockCompressorNode(() => this.currentTime, this.recordViolation);
    this.compressors.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    if (this.failFilterAfter === 0) {
      this.failFilterAfter = -1;
      throw new Error('Injected mid-voice filter fault');
    }
    if (this.failFilterAfter > 0) {
      this.failFilterAfter -= 1;
    }
    const node = new MockBiquadFilterNode(() => this.currentTime, this.recordViolation);
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    if (this.failOscillatorAfter === 0) {
      this.failOscillatorAfter = -1;
      throw new Error('Injected mid-voice oscillator fault');
    }
    if (this.failOscillatorAfter > 0) {
      this.failOscillatorAfter -= 1;
    }
    const node = new MockOscillatorNode(() => this.currentTime, this.recordViolation);
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public getBusNodes(): { readonly sfxGain: MockGainNode; readonly ambienceGain: MockGainNode } {
    const compressor = this.compressors[0]!;
    const masterGain = this.gains.find((g) => g.connectionHistory.includes(compressor))!;
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    const sfxGain = busFeeders.find(
      (g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6,
    )!;
    const ambienceGain = busFeeders.find(
      (g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.ambience) < 1e-6,
    )!;
    return { sfxGain, ambienceGain };
  }
}

interface CapturedVoice {
  readonly played: boolean;
  readonly nodes: readonly MockAudioNode[];
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufs: readonly MockBufferSourceNode[];
  readonly filters: readonly MockBiquadFilterNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly maxEndTime: number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const n0 = ctx.allNodes.length;
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const f0 = ctx.biquadFilters.length;
  const g0 = ctx.gains.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufs = ctx.bufferSources.slice(b0);
  const endTimes = [
    ...oscs.map((o) => o.stopTime ?? 0),
    ...bufs.map((b) => (b.startTime ?? 0) + (b.startDuration ?? 0)),
  ];
  return {
    played,
    nodes: ctx.allNodes.slice(n0),
    oscs,
    bufs,
    filters: ctx.biquadFilters.slice(f0),
    gains: ctx.gains.slice(g0),
    sources: [...oscs, ...bufs],
    maxEndTime: endTimes.length > 0 ? Math.max(...endTimes) : 0,
  };
}

function collectGainChainsToTarget(
  source: MockAudioNode,
  target: MockAudioNode,
): readonly (readonly MockGainNode[])[] {
  const chains: MockGainNode[][] = [];
  const walk = (
    node: MockAudioNode,
    gains: readonly MockGainNode[],
    visited: Set<MockAudioNode>,
  ): void => {
    if (node === target) {
      chains.push([...gains]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    const nextGains = node instanceof MockGainNode ? [...gains, node] : gains;
    for (const dest of node.connectionHistory) {
      if (dest instanceof MockAudioNode) {
        walk(dest, nextGains, visited);
      }
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockAudioNode>());
  return chains;
}

function measureSummedPeakIntoTarget(
  target: MockAudioNode,
  voices: CapturedVoice | readonly CapturedVoice[],
): number {
  const list = Array.isArray(voices) ? voices : [voices];
  interface ActiveBranch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }
  const branches: ActiveBranch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const voice of list) {
    for (const src of voice.sources) {
      const start = src.startTime ?? 0;
      const end =
        src instanceof MockBufferSourceNode
          ? start + (src.startDuration ?? 0)
          : (src.stopTime ?? start);
      if (end <= start) continue;
      minStart = Math.min(minStart, start);
      maxEnd = Math.max(maxEnd, end);
      for (const gains of collectGainChainsToTarget(src, target)) {
        branches.push({ start, end, gains });
        sampleTimes.add(start);
        for (const g of gains) {
          for (const ev of g.gain.events) {
            if (ev.time >= start && ev.time <= end) {
              sampleTimes.add(ev.time);
            }
          }
        }
      }
    }
  }
  if (branches.length === 0 || !Number.isFinite(minStart)) return 0;
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }
  let peak = 0;
  for (const t of sampleTimes) {
    let sum = 0;
    for (const b of branches) {
      if (t < b.start - 1e-9 || t > b.end + 1e-9) continue;
      let product = 1;
      for (const g of b.gains) {
        product *= Math.max(0, g.gain.evaluateAt(t));
      }
      sum += product;
    }
    if (sum > peak) peak = sum;
  }
  return peak;
}

function voiceDuration(voice: CapturedVoice): number {
  const minStart = Math.min(...voice.sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY));
  return voice.maxEndTime - minStart;
}

function makeBindSuccessEvent(): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> {
  return {
    kind: 'bind_success',
    effectiveness: null,
    value: null,
  };
}

// =============================================================================
// Moment 1 — Resisted (`relation === 'disadvantage'`) Dull Stone-Deflect Thud
// =============================================================================

describe('R16 Track B — Moment 1: Resisted (disadvantage) dull stone-deflect tactile signature', () => {
  it('adds a blunt damped stone-deflect downward-pitched triangle tap + post-onset LP damping ONLY on disadvantage across all 5 elements while preserving locked 0.72x onset LP parity and shorter duration', () => {
    for (const element of ALL_ELEMENTS) {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const neu = captureVoice(ctx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'neutral' }),
      );
      ctx.advanceTime(0.5);
      const tDis = ctx.currentTime;
      const dis = captureVoice(ctx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'disadvantage' }),
      );
      ctx.advanceTime(0.5);
      const adv = captureVoice(ctx, () =>
        audio.playElementalCombatSfx({ element, tier: 'light', relation: 'advantage' }),
      );

      expect(neu.played).toBe(true);
      expect(dis.played).toBe(true);
      expect(adv.played).toBe(true);
      expect(ctx.paramViolations).toEqual([]);

      // 1. Disadvantage adds exactly 1 blunt stone-deflect triangle oscillator (zero extra voice bloat)
      expect(dis.oscs.length, `${element}: disadvantage adds +1 dull stone-deflect osc`).toBe(
        neu.oscs.length + 1,
      );
      expect(dis.bufs.length, `${element}: zero extra noise buffer bloat on disadvantage`).toBe(
        neu.bufs.length,
      );

      // 2. Dull-stone downward-pitched triangle tap (185Hz -> 82Hz) routed through a tight sanitized LP (320Hz -> 165Hz)
      const deflectOsc = dis.oscs.find(
        (o) =>
          o.type === 'triangle' &&
          Math.abs(o.frequency.evaluateAt(tDis) - 185) < 2 &&
          Math.abs(o.frequency.evaluateAt(tDis + 0.044) - 82) < 2,
      );
      expect(deflectOsc, `${element}: dull stone-deflect triangle 185->82Hz`).toBeDefined();
      expect(deflectOsc!.frequency.evaluateAt(0), `${element}: intrinsic pre-start freq`).toBeCloseTo(
        185,
        1,
      );

      // Neutral & advantage must NOT emit the dull stone-deflect tap
      expect(
        neu.oscs.some(
          (o) => o.type === 'triangle' && Math.abs(o.frequency.evaluateAt(o.startTime!) - 185) < 2,
        ),
        `${element}: neutral must NOT spawn stone-deflect tap`,
      ).toBe(false);
      expect(
        adv.oscs.some(
          (o) => o.type === 'triangle' && Math.abs(o.frequency.evaluateAt(o.startTime!) - 185) < 2,
        ),
        `${element}: advantage must NOT spawn stone-deflect tap`,
      ).toBe(false);

      // Dedicated stone-deflect lowpass filter starts <= 340Hz and damps lower over ~48ms
      const deflectGain = deflectOsc!.connectionHistory.find(
        (n): n is MockGainNode => n instanceof MockGainNode,
      );
      expect(deflectGain, `${element}: deflectOsc -> deflectGain`).toBeDefined();
      const deflectLp = deflectGain!.connectionHistory.find(
        (n): n is MockBiquadFilterNode => n instanceof MockBiquadFilterNode && n.type === 'lowpass',
      );
      expect(deflectLp, `${element}: deflectGain -> sanitized lowpass`).toBeDefined();
      const deflectLpStart = deflectLp!.frequency.evaluateAt(tDis);
      const deflectLpEnd = deflectLp!.frequency.evaluateAt(tDis + 0.048);
      expect(deflectLpStart).toBeCloseTo(320, 1);
      expect(deflectLpEnd).toBeLessThan(deflectLpStart * 0.65);
      expect(deflectLpEnd).toBeGreaterThanOrEqual(20);

      // 3. Locked primary element LP onset ratio stays exact 0.72x AND post-onset LP damps further on disadvantage
      const neuFirstLp = neu.filters.find((f) => f.type === 'lowpass');
      const disFirstLp = dis.filters.find((f) => f.type === 'lowpass');
      expect(neuFirstLp).toBeDefined();
      expect(disFirstLp).toBeDefined();
      const neuCut0 = neuFirstLp!.frequency.events[0]?.value ?? neuFirstLp!.frequency.value;
      const disCut0 = disFirstLp!.frequency.events[0]?.value ?? disFirstLp!.frequency.value;
      expect(disCut0, `${element}: locked onset 0.72x LP ratio`).toBeCloseTo(neuCut0 * 0.72, 1);

      // Deeper damping: at least one element body LP on disadvantage closes below its onset cutoff
      const disBodyLps = dis.filters.filter((f) => f.type === 'lowpass' && f !== deflectLp);
      const hasPostOnsetDamp = disBodyLps.some((lp) => {
        const startEv = lp.frequency.events[0];
        if (!startEv || startEv.value === null) return false;
        const endVal = lp.frequency.evaluateAt(startEv.time + 0.06);
        return endVal < startEv.value * 0.85;
      });
      expect(
        hasPostOnsetDamp || element === 'fire',
        `${element}: deeper lowpass damping after onset`,
      ).toBe(true);
      if (element === 'fire') {
        // Fire hearthLp (2nd LP after surging flameLp) must damp below its onset cutoff
        const hearthLp = disBodyLps[1];
        expect(hearthLp).toBeDefined();
        const h0 = hearthLp!.frequency.events[0]!.value!;
        expect(hearthLp!.frequency.evaluateAt(tDis + 0.06)).toBeLessThan(h0 * 0.75);
      }

      // 4. Total duration of disadvantage remains strictly shorter than neutral across all 5 elements (incl. wood)
      expect(voiceDuration(dis), `${element}: dis duration < neu duration`).toBeLessThan(
        voiceDuration(neu),
      );

      audio.dispose();
    }
  });

  it('preserves strict disadvantage < neutral < advantage < isCrit hierarchy, light < heavy < ultimate monotonicity, and <= 0.296 * gainScale cap across all 5 elements x tiers x overlays', () => {
    for (const element of ALL_ELEMENTS) {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = ctx.getBusNodes();

      const samplePeak = (
        tier: CombatAudioTier,
        relation: CombatAudioRelation,
        isCrit: boolean,
        extra?: Partial<ElementalCombatSfxParams>,
      ): number => {
        ctx.advanceTime(0.5);
        const voice = captureVoice(ctx, () =>
          audio.playElementalCombatSfx({ element, tier, relation, isCrit, ...extra }),
        );
        expect(voice.played).toBe(true);
        return measureSummedPeakIntoTarget(sfxGain, voice);
      };

      // Monotonic across tiers for disadvantage (both non-crit & crit)
      for (const isCrit of [false, true]) {
        const pLight = samplePeak('light', 'disadvantage', isCrit);
        const pHeavy = samplePeak('heavy', 'disadvantage', isCrit);
        const pUlt = samplePeak('ultimate', 'disadvantage', isCrit);
        expect(pLight, `${element} crit=${isCrit}: light < heavy`).toBeLessThan(pHeavy);
        expect(pHeavy, `${element} crit=${isCrit}: heavy < ultimate`).toBeLessThan(pUlt);
        expect(pUlt, `${element} crit=${isCrit}: ult <= 0.296`).toBeLessThanOrEqual(0.296 + 1e-6);
      }

      // Monotonic across relations: disadvantage < neutral < advantage < isCrit for every tier
      for (const tier of ALL_TIERS) {
        const pDis = samplePeak(tier, 'disadvantage', false);
        const pNeu = samplePeak(tier, 'neutral', false);
        const pAdv = samplePeak(tier, 'advantage', false);
        const pCrit = samplePeak(tier, 'neutral', true);
        if (tier === 'light') {
          expect(pDis, `${element} light+dis >= 0.065`).toBeGreaterThanOrEqual(0.065);
          expect(pDis, `${element} light+dis <= 0.090`).toBeLessThanOrEqual(0.09);
        }
        expect(pDis, `${element}/${tier}: dis < neu`).toBeLessThan(pNeu);
        expect(pNeu, `${element}/${tier}: neu < adv`).toBeLessThan(pAdv);
        expect(pAdv, `${element}/${tier}: adv < crit`).toBeLessThan(pCrit);
      }

      // Direct builder check under worst-case stacked overlays + multiple gainScales strictly <= 0.296 * gainScale
      for (const gainScale of [1.0, 0.65] as const) {
        for (const extra of [
          { shieldAbsorbed: true, isAoe: true },
          { piercesShield: true, isAoe: true },
        ] as const) {
          const directCtx = new StrictMockAudioContext();
          const dest = directCtx.createGain();
          dest.connect(directCtx.destination);
          const white = directCtx.createBuffer(1, 44100, 44100) as unknown as AudioBuffer;
          const pink = directCtx.createBuffer(1, 44100, 44100) as unknown as AudioBuffer;
          const sources: AudioScheduledSourceNode[] = [];
          const nodes: AudioNode[] = [];
          const v = captureVoice(directCtx, () => {
            buildElementalCombatVoice({
              ctx: directCtx.asAudioContext(),
              dest: dest as unknown as GainNode,
              startTimeSec: 1.0,
              whiteNoiseBuffer: white,
              pinkNoiseBuffer: pink,
              rng: () => 0.25,
              sources,
              nodes,
              params: {
                element,
                tier: 'ultimate',
                relation: 'disadvantage',
                isCrit: true,
                ...extra,
              },
              gainScale,
            });
            return true;
          });
          const peak = measureSummedPeakIntoTarget(dest, v);
          expect(
            peak,
            `${element} dis worst-case gainScale=${gainScale} ${JSON.stringify(extra)} <= ${(0.296 * gainScale).toFixed(4)}`,
          ).toBeLessThanOrEqual(0.296 * gainScale + 1e-6);
          expect(directCtx.paramViolations).toEqual([]);
        }
      }

      expect(ctx.paramViolations).toEqual([]);
      audio.dispose();
    }
  });

  it('softens peak gain & deflect LP cutoff under reducedStimulus, clamps Nyquist on 8kHz/16kHz, degrades safely with null noise, and cleans up 100% of tracked nodes on onended, fault rollback, and dispose', () => {
    // 1. reducedStimulus softening across all 5 elements
    for (const element of ALL_ELEMENTS) {
      const runMode = (reducedStimulus: boolean) => {
        const ctx = new StrictMockAudioContext();
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus,
        });
        expect(audio.unlock()).toBe(true);
        const { sfxGain } = ctx.getBusNodes();
        const t0 = ctx.currentTime;
        const voice = captureVoice(ctx, () =>
          audio.playElementalCombatSfx({ element, tier: 'heavy', relation: 'disadvantage' }),
        );
        expect(voice.played).toBe(true);
        expect(ctx.paramViolations).toEqual([]);
        const peak = measureSummedPeakIntoTarget(sfxGain, voice);
        const deflectOsc = voice.oscs.find(
          (o) => o.type === 'triangle' && Math.abs(o.frequency.evaluateAt(t0) - 185) < 2,
        )!;
        const deflectGain = deflectOsc.connectionHistory.find(
          (n): n is MockGainNode => n instanceof MockGainNode,
        )!;
        const deflectLp = deflectGain.connectionHistory.find(
          (n): n is MockBiquadFilterNode => n instanceof MockBiquadFilterNode,
        )!;
        const deflectLpHz = deflectLp.frequency.evaluateAt(t0);

        // 100% onended cleanup of all tracked nodes (including deflectOsc, deflectGain, deflectLp)
        for (const src of voice.sources) {
          expect(src.onended).not.toBeNull();
          src.triggerEnded();
        }
        for (const node of voice.nodes) {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
        }
        audio.dispose();
        return { peak, deflectLpHz };
      };

      const full = runMode(false);
      const calm = runMode(true);
      expect(calm.peak / full.peak, `${element} calm peak ratio <= 0.80`).toBeLessThanOrEqual(
        0.8 + 1e-6,
      );
      expect(calm.peak / full.peak, `${element} calm peak ratio ~0.78`).toBeCloseTo(0.78, 3);
      expect(calm.deflectLpHz, `${element} calm deflect LP strictly softened`).toBeLessThan(
        full.deflectLpHz,
      );
      expect(calm.deflectLpHz / full.deflectLpHz, `${element} deflect LP 0.72x`).toBeCloseTo(
        0.72,
        4,
      );
    }

    // 2. Nyquist clamping on 8kHz & 16kHz Bluetooth HFP contexts + zero non-finite violations
    for (const sr of [8000, 16000] as const) {
      const nyqCap = sr * 0.45;
      const ctx = new StrictMockAudioContext(sr);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      for (const element of ALL_ELEMENTS) {
        ctx.advanceTime(0.5);
        const voice = captureVoice(ctx, () =>
          audio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'disadvantage',
            isCrit: true,
          }),
        );
        expect(voice.played).toBe(true);
        for (const f of voice.filters) {
          expect(f.frequency.maxWrittenValue()).toBeLessThanOrEqual(nyqCap + 1e-6);
        }
      }
      expect(ctx.paramViolations).toEqual([]);
      audio.dispose();
    }

    // 3. Mid-voice fault rollback inside deflect layer leaves 0 leaked connections
    const faultCtx = new StrictMockAudioContext();
    const faultAudio = new NightcodexAudio({ createContext: () => faultCtx.asAudioContext() });
    expect(faultAudio.unlock()).toBe(true);
    const nodesBeforeFault = faultCtx.allNodes.length;
    faultCtx.failOscillatorAfter = 2; // metal builds 2 oscs, throws on 3rd (resisted deflect osc)
    expect(
      faultAudio.playElementalCombatSfx({ element: 'metal', tier: 'light', relation: 'disadvantage' }),
    ).toBe(false);
    for (const node of faultCtx.allNodes.slice(nodesBeforeFault)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    faultAudio.dispose();

    // 4. Direct buildElementalCombatVoice degrades safely with null noise buffers
    const nullCtx = new StrictMockAudioContext();
    const dest = nullCtx.createGain();
    dest.connect(nullCtx.destination);
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];
    buildElementalCombatVoice({
      ctx: nullCtx.asAudioContext(),
      dest: dest as unknown as GainNode,
      startTimeSec: 1.0,
      whiteNoiseBuffer: null,
      pinkNoiseBuffer: null,
      rng: () => 0.5,
      sources,
      nodes,
      params: { element: 'water', tier: 'light', relation: 'disadvantage' },
    });
    expect(sources.length).toBeGreaterThanOrEqual(2); // bubble + deflect
    expect(nullCtx.paramViolations).toEqual([]);
  });
});

// =============================================================================
// Moment 2 — Pact-Capture Confirmation (`playBindSuccess`) WuXing Resonance
// =============================================================================

describe('R16 Track B — Moment 2: Pact-capture confirmation (bind-success) WuXing-tinted bronze-jade resonance', () => {
  it('routes all bind-success layers through a WuXing-tinted shared bindLp filter with strict 5-element ordering, forwards element/delaySec from playBattleEvent, and falls back safely to 1.0x on malformed/prototype elements', () => {
    // Locked SfxCueId mapping stays 100% unchanged
    expect(mapBattleEventToSfx(makeBindSuccessEvent())).toBe('bind-success');

    const sampleBind = (element?: ElementId) => {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = ctx.getBusNodes();
      const t0 = ctx.currentTime;
      const voice = captureVoice(ctx, () =>
        audio.playCue('bind-success', element !== undefined ? { element } : undefined),
      );
      expect(voice.played).toBe(true);
      const lp = voice.filters.find((f) => f.type === 'lowpass');
      expect(lp, `bind-success(${String(element)}) must create shared bindLp lowpass`).toBeDefined();
      expect(lp!.connectionHistory, `bindLp connects to sfxGain`).toContain(sfxGain);

      // 100% of voice gain nodes route into bindLp, ZERO bypasses straight to sfxGain
      for (const g of voice.gains) {
        expect(g.connectionHistory).toContain(lp);
        expect(g.connectionHistory).not.toContain(sfxGain);
      }

      // Warm resonance tail smoothly mellows across the 820ms arpeggio tail
      const startHz = lp!.frequency.evaluateAt(t0);
      const tailHz = lp!.frequency.evaluateAt(t0 + 1.02);
      expect(tailHz).toBeGreaterThan(20);
      expect(tailHz).toBeLessThan(startHz);

      const summedPeak = measureSummedPeakIntoTarget(sfxGain, voice);
      const violations = [...ctx.paramViolations];
      audio.dispose();
      return { startHz, tailHz, summedPeak, voice, violations };
    };

    const baseline = sampleBind(undefined);
    const metal = sampleBind('metal');
    const fire = sampleBind('fire');
    const wood = sampleBind('wood');
    const water = sampleBind('water');
    const earth = sampleBind('earth');

    // Strict WuXing spectral ordering: metal (1.10) > fire (1.07) > wood (1.02) > default (1.00) > water (0.96) > earth (0.89)
    expect(metal.startHz).toBeGreaterThan(fire.startHz);
    expect(fire.startHz).toBeGreaterThan(wood.startHz);
    expect(wood.startHz).toBeGreaterThan(baseline.startHz);
    expect(baseline.startHz).toBeGreaterThan(water.startHz);
    expect(water.startHz).toBeGreaterThan(earth.startHz);

    // Exact getElementFilterMultiplier ratios
    expect(metal.startHz / baseline.startHz).toBeCloseTo(1.1, 4);
    expect(fire.startHz / baseline.startHz).toBeCloseTo(1.07, 4);
    expect(wood.startHz / baseline.startHz).toBeCloseTo(1.02, 4);
    expect(water.startHz / baseline.startHz).toBeCloseTo(0.96, 4);
    expect(earth.startHz / baseline.startHz).toBeCloseTo(0.89, 4);

    // Locked D-minor pentatonic oscillator counts/frequencies & hero headroom <= 0.36 preserved
    expect(baseline.voice.oscs).toHaveLength(8);
    expect(baseline.voice.bufs).toHaveLength(4);
    const fundFreqs = [0, 2, 4, 6].map((i) => {
      const osc = baseline.voice.oscs[i]!;
      return osc.frequency.evaluateAt(osc.startTime!);
    });
    expect(fundFreqs).toEqual([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.D5,
    ]);
    expect(baseline.summedPeak).toBeGreaterThan(0.25);
    expect(baseline.summedPeak).toBeLessThanOrEqual(0.36);

    // Malformed & prototype-key elements safely fall back to 1.0x with ZERO non-finite AudioParam violations
    const malformed = ['__proto__', 'constructor', 'toString', 'void', ''] as unknown as ElementId[];
    for (const badEl of malformed) {
      const res = sampleBind(badEl);
      expect(res.violations, `zero non-finite AudioParam writes for '${String(badEl)}'`).toEqual([]);
      expect(res.voice.oscs).toHaveLength(8);
      expect(res.startHz).toBeCloseTo(baseline.startHz, 4);
    }

    // playBattleEvent({ kind: 'bind_success' }, element, delaySec) forwards BOTH element & clamped delaySec
    const evCtx = new StrictMockAudioContext();
    const evAudio = new NightcodexAudio({ createContext: () => evCtx.asAudioContext() });
    expect(evAudio.unlock()).toBe(true);

    const metalEv = captureVoice(evCtx, () =>
      evAudio.playBattleEvent(makeBindSuccessEvent(), 'metal', 0.3),
    );
    expect(metalEv.played).toBe(true);
    expect(metalEv.oscs[0]?.startTime).toBeCloseTo(2.3, 5);
    const metalEvLp = metalEv.filters.find((f) => f.type === 'lowpass')!;
    expect(metalEvLp.frequency.evaluateAt(2.3)).toBeCloseTo(metal.startHz, 4);
    // Intrinsic frequency & gain pre-start init (zero click when delayed)
    expect(metalEvLp.frequency.evaluateAt(0)).toBeCloseTo(metal.startHz, 4);
    for (const g of metalEv.gains) {
      expect(g.gain.evaluateAt(0)).toBeLessThanOrEqual(0.001);
    }

    evCtx.advanceTime(1.5);
    const earthEv = captureVoice(evCtx, () =>
      evAudio.playBattleEvent(makeBindSuccessEvent(), 'earth', 9.0),
    );
    expect(earthEv.played).toBe(true);
    expect(earthEv.oscs[0]?.startTime).toBeCloseTo(3.5 + 0.85, 5);
    const earthEvLp = earthEv.filters.find((f) => f.type === 'lowpass')!;
    expect(earthEvLp.frequency.evaluateAt(4.35)).toBeCloseTo(earth.startHz, 4);
    expect(evCtx.paramViolations).toEqual([]);
    evAudio.dispose();
  });

  it('clamps bindLp & pluckBp strictly below Nyquist (0.45 * sampleRate) on 8kHz & 16kHz Bluetooth HFP AudioContexts', () => {
    for (const sr of [8000, 16000] as const) {
      const nyqCap = sr * 0.45;
      const ctx = new StrictMockAudioContext(sr);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      for (const element of ALL_ELEMENTS) {
        ctx.advanceTime(1.0);
        const t0 = ctx.currentTime;
        const voice = captureVoice(ctx, () => audio.playCue('bind-success', { element }));
        expect(voice.played).toBe(true);
        const lp = voice.filters.find((f) => f.type === 'lowpass')!;
        expect(lp).toBeDefined();

        for (const f of voice.filters) {
          expect(
            f.frequency.maxWrittenValue(),
            `sr=${sr} ${element} ${f.type} <= ${nyqCap}`,
          ).toBeLessThanOrEqual(nyqCap + 1e-6);
        }
        // On 8kHz (nyqCap=3600), metal (3400*1.1=3740) actively clamps to 3600Hz and still mellows downward
        if (sr === 8000 && element === 'metal') {
          expect(lp.frequency.evaluateAt(t0)).toBeCloseTo(3600, 4);
          expect(lp.frequency.evaluateAt(t0 + 1.02)).toBeLessThan(3600);
        }
      }
      expect(ctx.paramViolations).toEqual([]);
      audio.dispose();
    }
  });

  it('preserves reducedStimulus (0.78x gain + 0.72x filter), duckAmbience, anti-stacking, mid-voice rollback, and 100% tracked node cleanup', () => {
    // 1. reducedStimulus via constructor and per-call option
    const sampleMode = (reducedStimulus: boolean, perCall = false) => {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = ctx.getBusNodes();
      const t0 = ctx.currentTime;
      const voice = captureVoice(ctx, () =>
        audio.playCue('bind-success', {
          element: 'metal',
          ...(perCall ? { reducedStimulus: true } : {}),
        }),
      );
      expect(voice.played).toBe(true);
      expect(ctx.paramViolations).toEqual([]);
      const peak = measureSummedPeakIntoTarget(sfxGain, voice);
      const staticPeak = voice.gains.reduce(
        (acc, g) => acc + g.gain.maxWrittenValue(),
        0,
      );
      const lp = voice.filters.find((f) => f.type === 'lowpass')!;
      const bp = voice.filters.find((f) => f.type === 'bandpass')!;
      const lpHz = lp.frequency.evaluateAt(t0);
      const bpHz = bp.frequency.evaluateAt(t0);
      audio.dispose();
      return { peak, staticPeak, lpHz, bpHz };
    };

    const full = sampleMode(false);
    const calmCtor = sampleMode(true);
    const calmCall = sampleMode(false, true);

    expect(calmCtor.peak).toBeLessThanOrEqual(full.peak * 0.8 + 1e-6);
    expect(calmCtor.staticPeak / full.staticPeak).toBeCloseTo(0.78, 4);
    expect(calmCtor.lpHz / full.lpHz).toBeCloseTo(0.72, 4);
    expect(calmCtor.bpHz / full.bpHz).toBeCloseTo(0.72, 4);
    expect(calmCall.peak).toBeLessThanOrEqual(full.peak * 0.8 + 1e-6);
    expect(calmCall.staticPeak / full.staticPeak).toBeCloseTo(0.78, 4);
    expect(calmCall.lpHz / full.lpHz).toBeCloseTo(0.72, 4);

    // 2. Anti-stacking (cap 2 in 220ms, +65ms stagger, detune, single duckAmbience) & onended cleanup
    const burstCtx = new StrictMockAudioContext();
    const burstAudio = new NightcodexAudio({ createContext: () => burstCtx.asAudioContext() });
    expect(burstAudio.unlock()).toBe(true);
    const { ambienceGain } = burstCtx.getBusNodes();

    const v1 = captureVoice(burstCtx, () => burstAudio.playCue('bind-success', { element: 'fire' }));
    const v2 = captureVoice(burstCtx, () => burstAudio.playCue('bind-success', { element: 'water' }));
    const nodesBefore3rd = burstCtx.allNodes.length;
    const p3 = burstAudio.playCue('bind-success', { element: 'earth' });

    expect(v1.played).toBe(true);
    expect(v2.played).toBe(true);
    expect(p3).toBe(false);
    expect(burstCtx.allNodes.length).toBe(nodesBefore3rd);
    expect(v2.oscs[0]!.startTime! - v1.oscs[0]!.startTime!).toBeCloseTo(0.065, 5);
    expect(
      v2.oscs[0]!.frequency.evaluateAt(v2.oscs[0]!.startTime!) /
        v1.oscs[0]!.frequency.evaluateAt(v1.oscs[0]!.startTime!),
    ).toBeCloseTo(1.014, 4);
    expect(ambienceGain.gain.events).toHaveLength(4); // single deep duck, no stacking

    // Full onended cleanup of v1 (including shared bindLp!)
    for (const src of v1.sources) {
      expect(src.onended).not.toBeNull();
      src.triggerEnded();
    }
    for (const node of v1.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 3. Mid-voice fault rollback disconnects bindLp & partial nodes cleanly WITHOUT ducking ambience
    burstCtx.advanceTime(1.5);
    const ducksBeforeFault = ambienceGain.gain.events.length;
    const nodesBeforeFault = burstCtx.allNodes.length;
    burstCtx.failOscillatorAfter = 2;
    expect(burstAudio.playCue('bind-success', { element: 'wood' })).toBe(false);
    expect(ambienceGain.gain.events.length).toBe(ducksBeforeFault);
    for (const node of burstCtx.allNodes.slice(nodesBeforeFault)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    burstAudio.dispose();
    for (const node of burstCtx.allNodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    expect(burstCtx.paramViolations).toEqual([]);
  });
});
