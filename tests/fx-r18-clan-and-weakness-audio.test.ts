import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Strict WebIDL-Compliant Mock WebAudio Harness
// - Enforces WebIDL float getter/setter on AudioParam.value (rejects NaN/Inf)
// - Records EVERY direct .value write and automation call for Nyquist audits
// - Supports configurable sampleRate and mid-voice fault injection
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

class StrictWebIdlAudioParam {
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
      const msg = `Non-finite WebIDL float write AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
    this.writtenValues.push(next);
    this.events.push({ kind: 'valueSet', value: next, time: this.getCurrentTime() });
  }

  public setValueAtTime(value: number, startTime: number): StrictWebIdlAudioParam {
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

  public linearRampToValueAtTime(value: number, endTime: number): StrictWebIdlAudioParam {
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

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictWebIdlAudioParam {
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
    this.writtenValues.push(value);
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): StrictWebIdlAudioParam {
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

  public cancelScheduledValues(cancelTime: number): StrictWebIdlAudioParam {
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
    for (const v of this.writtenValues) {
      if (v > best) {
        best = v;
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

type ConnectionTarget = MockAudioNode | StrictWebIdlAudioParam;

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
  public readonly gain: StrictWebIdlAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictWebIdlAudioParam('gain', 1, getCurrentTime, onViolation);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictWebIdlAudioParam;
  public readonly Q: StrictWebIdlAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('biquadFilter');
    this.frequency = new StrictWebIdlAudioParam('frequency', 350, getCurrentTime, onViolation);
    this.Q = new StrictWebIdlAudioParam('Q', 1, getCurrentTime, onViolation);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictWebIdlAudioParam;
  public readonly knee: StrictWebIdlAudioParam;
  public readonly ratio: StrictWebIdlAudioParam;
  public readonly attack: StrictWebIdlAudioParam;
  public readonly release: StrictWebIdlAudioParam;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('compressor');
    this.threshold = new StrictWebIdlAudioParam('threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictWebIdlAudioParam('knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictWebIdlAudioParam('ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictWebIdlAudioParam('attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictWebIdlAudioParam('release', 0.25, getCurrentTime, onViolation);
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
  public readonly frequency: StrictWebIdlAudioParam;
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
    this.frequency = new StrictWebIdlAudioParam('frequency', 440, getCurrentTime, onViolation);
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
    if (!Number.isFinite(when) || when < 0) throw new RangeError(`Invalid buffer start(${when})`);
    if (!Number.isFinite(offset) || offset < 0) {
      throw new RangeError(`Invalid buffer offset(${offset})`);
    }
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid buffer duration(${duration})`);
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid buffer stop(${when})`);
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
  public state: AudioContextState;
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly violations: string[] = [];

  public failOscillatorAfter = -1;
  public failFilterAfter = -1;

  constructor(options?: {
    readonly initialState?: AudioContextState;
    readonly initialTimeSec?: number;
    readonly sampleRate?: number;
  }) {
    this.state = options?.initialState ?? 'running';
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 48000;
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
    if (this.failFilterAfter === 0) {
      this.failFilterAfter = -1;
      throw new Error('Injected mid-voice filter fault');
    }
    if (this.failFilterAfter > 0) {
      this.failFilterAfter -= 1;
    }
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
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
    const node = new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressorNode {
    const node = new MockCompressorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.compressors.push(node);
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

  public getBusNodes(): {
    readonly sfxGain: MockGainNode;
    readonly ambienceGain: MockGainNode;
    readonly masterGain: MockGainNode;
  } {
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterGain = requireDefined(
      this.gains.find((g) => g.connectionHistory.includes(compressor)),
      'masterGain',
    );
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    const sfxGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6),
      'sfxGain',
    );
    const ambienceGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.ambience) < 1e-6),
      'ambienceGain',
    );
    return { sfxGain, ambienceGain, masterGain };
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
  readonly bufs: MockBufferSourceNode[];
  readonly sources: MockScheduledSource[];
  readonly gains: MockGainNode[];
  readonly filters: MockBiquadFilterNode[];
  readonly nodes: MockAudioNode[];
}

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const g0 = ctx.gains.length;
  const f0 = ctx.biquadFilters.length;
  const n0 = ctx.allNodes.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufs = ctx.bufferSources.slice(b0);
  return {
    played,
    oscs,
    bufs,
    sources: [...oscs, ...bufs],
    gains: ctx.gains.slice(g0),
    filters: ctx.biquadFilters.slice(f0),
    nodes: ctx.allNodes.slice(n0),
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

function measureInstantaneousSummedPeak(
  ctx: StrictMockAudioContext,
  voice: CapturedVoice,
): number {
  const { sfxGain } = ctx.getBusNodes();
  interface ActiveBranch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }
  const branches: ActiveBranch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const src of voice.sources) {
    const start = src.startTime ?? 0;
    const end =
      src instanceof MockBufferSourceNode
        ? start + (src.startDuration ?? 0)
        : (src.stopTime ?? start);
    if (end <= start) continue;
    minStart = Math.min(minStart, start);
    maxEnd = Math.max(maxEnd, end);
    for (const gains of collectGainChainsToTarget(src, sfxGain)) {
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
  if (branches.length === 0 || !Number.isFinite(minStart)) return 0;
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.002) {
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

function measureStaticSummedPeak(gains: readonly MockGainNode[]): number {
  let total = 0;
  for (const g of gains) {
    total += g.gain.maxWrittenValue();
  }
  return total;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id ?? `r18_${overrides.kind}`,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 14,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const MALFORMED_ELEMENTS = [
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'void',
  '',
] as unknown as readonly ElementId[];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// 1. All 4 Clan Payoff Voices — WuXing Spectral Tinting & Prototype Safety
// =============================================================================

describe('R18 Track B — Clan payoff WuXing spectral tinting & prototype-safe fallback', () => {
  const CLAN_CASES: ReadonlyArray<{
    readonly name: string;
    readonly event: BattleEventView;
    readonly expectedBaseLpHz: number;
    readonly expectedBaseBpHz: number;
  }> = [
    {
      name: 'clan-echo',
      event: makeEvent({ kind: 'echo_discharge', value: 16, label: '回声 16' }),
      expectedBaseLpHz: 2200,
      expectedBaseBpHz: 1174.66,
    },
    {
      name: 'clan-ember',
      event: makeEvent({ kind: 'ember_recoil', value: 8, label: '燃血 -8' }),
      expectedBaseLpHz: 1250,
      expectedBaseBpHz: 1150,
    },
    {
      name: 'clan-corrode',
      event: makeEvent({ kind: 'corrode_tick', value: 9, label: '蚀 -9' }),
      expectedBaseLpHz: 980,
      expectedBaseBpHz: 880,
    },
    {
      name: 'clan-seal',
      event: makeEvent({ kind: 'weakness_add', value: 2, label: '印 +2' }),
      expectedBaseLpHz: 1100,
      expectedBaseBpHz: 980,
    },
  ];

  it('orders LP and bandpass filter cutoffs strictly as metal > fire > wood > default > water > earth across all 4 clan payoffs with prototype-safe 1.0x fallback', () => {
    for (const clan of CLAN_CASES) {
      const sample = (element?: ElementId) => {
        const ctx = new StrictMockAudioContext({ sampleRate: 48000, initialTimeSec: 2.0 });
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const voice = captureVoice(ctx, () => audio.playBattleEvent(clan.event, element));
        expect(voice.played, `${clan.name}(${String(element)}) must play`).toBe(true);
        const lp = requireDefined(
          voice.filters.find((f) => f.type === 'lowpass'),
          `${clan.name} LP`,
        );
        const bp = requireDefined(
          voice.filters.find((f) => f.type === 'bandpass'),
          `${clan.name} BP`,
        );
        const lpHz = lp.frequency.evaluateAt(2.0);
        const bpHz = bp.frequency.evaluateAt(2.06);
        const violations = [...ctx.violations];
        audio.dispose();
        return { lpHz, bpHz, voice, violations };
      };

      const baseline = sample(undefined);
      const metal = sample('metal');
      const fire = sample('fire');
      const wood = sample('wood');
      const water = sample('water');
      const earth = sample('earth');

      // Exact untinted 1.0x baseline parity
      expect(baseline.lpHz, `${clan.name} default LP`).toBeCloseTo(clan.expectedBaseLpHz, 3);
      expect(baseline.bpHz, `${clan.name} default BP`).toBeCloseTo(clan.expectedBaseBpHz, 2);

      // Strict 5-element WuXing ordering on shared LP
      expect(metal.lpHz, `${clan.name} LP metal > fire`).toBeGreaterThan(fire.lpHz);
      expect(fire.lpHz, `${clan.name} LP fire > wood`).toBeGreaterThan(wood.lpHz);
      expect(wood.lpHz, `${clan.name} LP wood > default`).toBeGreaterThan(baseline.lpHz);
      expect(baseline.lpHz, `${clan.name} LP default > water`).toBeGreaterThan(water.lpHz);
      expect(water.lpHz, `${clan.name} LP water > earth`).toBeGreaterThan(earth.lpHz);

      // Exact getElementFilterMultiplier ratios on shared LP
      expect(metal.lpHz / baseline.lpHz).toBeCloseTo(1.1, 4);
      expect(fire.lpHz / baseline.lpHz).toBeCloseTo(1.07, 4);
      expect(wood.lpHz / baseline.lpHz).toBeCloseTo(1.02, 4);
      expect(water.lpHz / baseline.lpHz).toBeCloseTo(0.96, 4);
      expect(earth.lpHz / baseline.lpHz).toBeCloseTo(0.89, 4);

      // Strict 5-element WuXing ordering on noise / shimmer bandpass filter
      expect(metal.bpHz, `${clan.name} BP metal > fire`).toBeGreaterThan(fire.bpHz);
      expect(fire.bpHz, `${clan.name} BP fire > wood`).toBeGreaterThan(wood.bpHz);
      expect(wood.bpHz, `${clan.name} BP wood > default`).toBeGreaterThan(baseline.bpHz);
      expect(baseline.bpHz, `${clan.name} BP default > water`).toBeGreaterThan(water.bpHz);
      expect(water.bpHz, `${clan.name} BP water > earth`).toBeGreaterThan(earth.bpHz);

      expect(metal.bpHz / baseline.bpHz).toBeCloseTo(1.1, 4);
      expect(earth.bpHz / baseline.bpHz).toBeCloseTo(0.89, 4);

      // Prototype-safe 1.0x fallback on malformed / prototype-key element strings
      for (const badEl of MALFORMED_ELEMENTS) {
        const res = sample(badEl);
        expect(res.violations, `${clan.name} zero violations on ${String(badEl)}`).toEqual([]);
        expect(res.lpHz, `${clan.name} LP fallback on ${String(badEl)}`).toBeCloseTo(
          baseline.lpHz,
          4,
        );
        expect(res.bpHz, `${clan.name} BP fallback on ${String(badEl)}`).toBeCloseTo(
          baseline.bpHz,
          4,
        );
      }
    }
  });

  it('pre-initializes intrinsic oscillator frequencies before delayed start across all 4 clan payoffs (no 440Hz default glitch)', () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly event: BattleEventView;
      readonly expectedFreqs: readonly number[];
    }> = [
      {
        name: 'clan-echo',
        event: makeEvent({ kind: 'echo_discharge', label: '回声 15' }),
        expectedFreqs: [PENTATONIC_D_HZ.A4, PENTATONIC_D_HZ.D5],
      },
      {
        name: 'clan-ember',
        event: makeEvent({ kind: 'ember_recoil', label: '燃血 -7' }),
        expectedFreqs: [PENTATONIC_D_HZ.F3],
      },
      {
        name: 'clan-corrode',
        event: makeEvent({ kind: 'corrode_tick', label: '蚀 -8' }),
        expectedFreqs: [PENTATONIC_D_HZ.G3],
      },
      {
        name: 'clan-seal',
        event: makeEvent({ kind: 'weakness_add', label: '印 +1' }),
        expectedFreqs: [PENTATONIC_D_HZ.D3, PENTATONIC_D_HZ.A3],
      },
    ];

    for (const c of cases) {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () => audio.playBattleEvent(c.event, 'fire', 0.25));
      expect(voice.played).toBe(true);
      expect(voice.oscs.length).toBe(c.expectedFreqs.length);
      for (let i = 0; i < c.expectedFreqs.length; i += 1) {
        const osc = requireDefined(voice.oscs[i], `${c.name} osc[${i}]`);
        const expected = requireDefined(c.expectedFreqs[i], `${c.name} expected[${i}]`);
        // Intrinsic pre-start value at t=0 must match scheduled note pitch (NOT default 440Hz)
        expect(osc.frequency.evaluateAt(0), `${c.name} osc[${i}] pre-start freq`).toBeCloseTo(
          expected,
          3,
        );
        expect(osc.startTime).toBeGreaterThanOrEqual(2.25 - 1e-6);
      }
      expect(ctx.violations).toEqual([]);
      audio.dispose();
    }
  });
});

// =============================================================================
// 2. clan-echo Delayed +52ms Shimmer & clan-corrode Downward LP Dissolve
// =============================================================================

describe('R18 Track B — clan-echo delayed +52ms resonant shimmer & clan-corrode LP dissolve', () => {
  it('enriches clan-echo with a +52ms Q=10 D6 bronze-chime shimmer through shared LP while preserving oscs.length===2, <=0.11 summed peak, LP tail mellowing, and calm omission', () => {
    const runEcho = (reducedStimulus: boolean, element?: ElementId) => {
      const ctx = new StrictMockAudioContext({ sampleRate: 48000, initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = ctx.getBusNodes();
      const voice = captureVoice(ctx, () =>
        audio.playBattleEvent(
          makeEvent({ kind: 'echo_discharge', value: 18, label: '回声 18' }),
          element,
        ),
      );
      expect(voice.played).toBe(true);
      const lp = requireDefined(
        voice.filters.find((f) => f.type === 'lowpass'),
        'clan-echo lp',
      );
      const bp = voice.filters.find((f) => f.type === 'bandpass');
      const staticPeak = measureStaticSummedPeak(voice.gains);
      const instantPeak = measureInstantaneousSummedPeak(ctx, voice);
      const lpStartHz = lp.frequency.evaluateAt(3.0);
      const lpHoldHz = lp.frequency.evaluateAt(3.056);
      const lpTailHz = lp.frequency.evaluateAt(3.223);
      const lpQ = lp.Q.evaluateAt(3.0);
      const violations = [...ctx.violations];
      audio.dispose();
      return {
        voice,
        lp,
        bp,
        sfxGain,
        staticPeak,
        instantPeak,
        lpStartHz,
        lpHoldHz,
        lpTailHz,
        lpQ,
        violations,
      };
    };

    const full = runEcho(false, 'metal');
    const calm = runEcho(true, 'metal');

    // Locked twin oscillator contract preserved (A4 at t + D5 at t+48ms)
    expect(full.voice.oscs).toHaveLength(2);
    expect(full.voice.oscs[0]!.startTime).toBeCloseTo(3.0, 5);
    expect(full.voice.oscs[1]!.startTime).toBeCloseTo(3.048, 5);

    // Delayed (+52ms) narrow Q=10 D6 resonant chime shimmer in full mode, routed strictly through lp
    expect(full.voice.bufs).toHaveLength(1);
    const shimmerSrc = requireDefined(full.voice.bufs[0], 'shimmerSrc');
    expect(shimmerSrc.startTime).toBeCloseTo(3.052, 5);
    expect(full.bp).toBeDefined();
    expect(full.bp!.Q.evaluateAt(3.052)).toBeCloseTo(10, 4);
    expect(full.bp!.frequency.evaluateAt(3.052)).toBeCloseTo(1174.66 * 1.1, 2);
    // Shimmer gain strictly <= 0.018 and routed into shared lp (never directly to sfxGain)
    const shimmerGain = requireDefined(
      full.bp!.connectionHistory.find((n): n is MockGainNode => n instanceof MockGainNode),
      'shimmerGain',
    );
    expect(shimmerGain.gain.maxWrittenValue()).toBeLessThanOrEqual(0.018);
    expect(shimmerGain.gain.maxWrittenValue()).toBeGreaterThan(0.008);
    expect(shimmerGain.connectionHistory).toContain(full.lp);
    expect(shimmerGain.connectionHistory).not.toContain(full.sfxGain);

    // Zero direct bypasses to sfxGain across all voice gains
    for (const g of full.voice.gains) {
      expect(g.connectionHistory).toContain(full.lp);
      expect(g.connectionHistory).not.toContain(full.sfxGain);
    }

    // Strictly <= 0.11 summed peak (both static branch sum and instantaneous waveform sum)
    expect(full.staticPeak).toBeLessThanOrEqual(0.11 + 1e-6);
    expect(full.instantPeak).toBeLessThanOrEqual(0.11 + 1e-6);

    // Warm LP tail mellowing across the echo decay
    expect(full.lpHoldHz).toBeCloseTo(full.lpStartHz, 4);
    expect(full.lpTailHz).toBeGreaterThan(20);
    expect(full.lpTailHz).toBeLessThan(full.lpStartHz);
    expect(full.lpTailHz / full.lpStartHz).toBeCloseTo(0.72, 4);

    // reducedStimulus omits shimmer, softens gain (<= 0.80x), LP cutoff (0.72x), and Q
    expect(calm.voice.oscs).toHaveLength(2);
    expect(calm.voice.bufs).toHaveLength(0);
    expect(calm.bp).toBeUndefined();
    expect(calm.staticPeak).toBeLessThanOrEqual(full.staticPeak * 0.8 + 1e-6);
    expect(calm.instantPeak).toBeLessThanOrEqual(full.instantPeak * 0.8 + 1e-6);
    expect(calm.lpStartHz / full.lpStartHz).toBeCloseTo(0.72, 4);
    expect(calm.lpTailHz).toBeLessThan(calm.lpStartHz);
    expect(calm.lpQ).toBeLessThan(full.lpQ);
    expect(full.violations).toEqual([]);
    expect(calm.violations).toEqual([]);
  });

  it('gives clan-corrode a downward acid-dissolve LP sweep with <= 0.11 summed peak and calm softening', () => {
    const runCorrode = (reducedStimulus: boolean, element: ElementId) => {
      const ctx = new StrictMockAudioContext({ sampleRate: 48000, initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        audio.playBattleEvent(
          makeEvent({ kind: 'corrode_tick', value: 9, label: '蚀 -9' }),
          element,
        ),
      );
      expect(voice.played).toBe(true);
      const lp = requireDefined(
        voice.filters.find((f) => f.type === 'lowpass'),
        'corrode lp',
      );
      const lpStartHz = lp.frequency.evaluateAt(2.0);
      const lpTailHz = lp.frequency.evaluateAt(2.164);
      const staticPeak = measureStaticSummedPeak(voice.gains);
      const instantPeak = measureInstantaneousSummedPeak(ctx, voice);
      const lpQ = lp.Q.evaluateAt(2.0);
      const violations = [...ctx.violations];
      audio.dispose();
      return { lpStartHz, lpTailHz, staticPeak, instantPeak, lpQ, violations };
    };

    const full = runCorrode(false, 'wood');
    const calm = runCorrode(true, 'wood');

    expect(full.lpStartHz).toBeCloseTo(980 * 1.02, 3);
    expect(full.lpTailHz).toBeLessThan(full.lpStartHz);
    expect(full.lpTailHz / full.lpStartHz).toBeCloseTo(0.58, 4);
    expect(full.staticPeak).toBeLessThanOrEqual(0.11 + 1e-6);
    expect(full.instantPeak).toBeLessThanOrEqual(0.11 + 1e-6);

    expect(calm.lpStartHz / full.lpStartHz).toBeCloseTo(0.72, 4);
    expect(calm.lpTailHz).toBeLessThan(calm.lpStartHz);
    expect(calm.staticPeak / full.staticPeak).toBeCloseTo(0.78, 4);
    expect(calm.lpQ).toBeLessThan(full.lpQ);
    expect(full.violations).toEqual([]);
    expect(calm.violations).toEqual([]);
  });
});

// =============================================================================
// 3. playWeaknessAdd — Locked 700Hz Cap, Stone-Settle LP Tail & Calm Softening
// =============================================================================

describe('R18 Track B — playWeaknessAdd locked cap, stone-settle LP rolloff, pre-start freq & calm', () => {
  it('preserves locked 700Hz hard cap & 0-noise [G3, D3] recipe while adding post-t stone-settle LP rolloff, pre-start intrinsic freqs, prototype-safe fallback, and calm softening', () => {
    expect(mapBattleEventToSfx(makeEvent({ kind: 'weakness_add', label: '易伤 +1' }))).toBe(
      'weakness-add',
    );

    const sampleWeakness = (
      element?: ElementId,
      options?: { readonly reducedStimulus?: boolean; readonly perCallCalm?: boolean; readonly delaySec?: number },
    ) => {
      const ctx = new StrictMockAudioContext({ sampleRate: 48000, initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: options?.reducedStimulus ?? false,
      });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        audio.playCue('weakness-add', {
          ...(element !== undefined ? { element } : {}),
          ...(options?.perCallCalm ? { reducedStimulus: true } : {}),
          ...(options?.delaySec !== undefined ? { delaySec: options.delaySec } : {}),
        }),
      );
      expect(voice.played).toBe(true);
      const tStart = requireDefined(voice.oscs[0]?.startTime, 'weakness startTime');
      const lp = requireDefined(
        voice.filters.find((f) => f.type === 'lowpass'),
        'weakness lp',
      );
      const lpStartHz = lp.frequency.evaluateAt(tStart);
      const lpHoldHz = lp.frequency.evaluateAt(tStart + 0.055);
      const lpTailHz = lp.frequency.evaluateAt(tStart + 0.215);
      const lpQ = lp.Q.evaluateAt(tStart);
      const staticPeak = measureStaticSummedPeak(voice.gains);
      const instantPeak = measureInstantaneousSummedPeak(ctx, voice);
      const violations = [...ctx.violations];
      audio.dispose();
      return {
        voice,
        tStart,
        lpStartHz,
        lpHoldHz,
        lpTailHz,
        lpQ,
        staticPeak,
        instantPeak,
        violations,
      };
    };

    const untinted = sampleWeakness(undefined);
    const metal = sampleWeakness('metal');
    const fire = sampleWeakness('fire');
    const wood = sampleWeakness('wood');
    const water = sampleWeakness('water');
    const earth = sampleWeakness('earth');

    // Locked hard-cap contract (audio-synth.test.ts:1451-1452) and plain [G3, D3] 0-noise contract
    expect(metal.lpStartHz).toBeCloseTo(700, 4);
    expect(fire.lpStartHz).toBeCloseTo(700, 4);
    expect(wood.lpStartHz).toBeCloseTo(700, 4);
    expect(untinted.lpStartHz).toBeCloseTo(700, 4);
    expect(water.lpStartHz).toBeCloseTo(700 * 0.96, 4);
    expect(earth.lpStartHz).toBeCloseTo(700 * 0.89, 4);
    expect(metal.lpStartHz).toBeGreaterThan(water.lpStartHz);
    expect(water.lpStartHz).toBeGreaterThan(earth.lpStartHz);

    expect(untinted.voice.bufs).toHaveLength(0);
    expect(untinted.voice.oscs).toHaveLength(2);
    expect(untinted.voice.oscs[0]!.frequency.evaluateAt(untinted.tStart)).toBeCloseTo(
      PENTATONIC_D_HZ.G3,
      4,
    );
    expect(untinted.voice.oscs[1]!.frequency.evaluateAt(untinted.tStart + 0.055)).toBeCloseTo(
      PENTATONIC_D_HZ.D3,
      4,
    );

    // Post-t stone-settle LP tail rolloff: crisp through 2nd tap onset, softens smoothly across D3 tail
    for (const res of [untinted, metal, water, earth]) {
      expect(res.lpHoldHz).toBeCloseTo(res.lpStartHz, 4);
      expect(res.lpTailHz).toBeGreaterThan(20);
      expect(res.lpTailHz).toBeLessThan(res.lpStartHz);
      expect(res.lpTailHz / res.lpStartHz).toBeCloseTo(0.72, 4);
      expect(res.violations).toEqual([]);
    }

    // Pre-start intrinsic oscillator frequencies on delayed playback (no 440Hz default jump)
    const delayed = sampleWeakness('water', { delaySec: 0.25 });
    expect(delayed.tStart).toBeCloseTo(2.25, 5);
    expect(delayed.voice.oscs[0]!.frequency.evaluateAt(0)).toBeCloseTo(PENTATONIC_D_HZ.G3, 4);
    expect(delayed.voice.oscs[1]!.frequency.evaluateAt(0)).toBeCloseTo(PENTATONIC_D_HZ.D3, 4);
    expect(delayed.violations).toEqual([]);

    // Prototype-safe 1.0x fallback on malformed / prototype-key element strings
    for (const badEl of MALFORMED_ELEMENTS) {
      const res = sampleWeakness(badEl);
      expect(res.violations, `weakness-add zero violations on ${String(badEl)}`).toEqual([]);
      expect(res.lpStartHz).toBeCloseTo(700, 4);
      expect(res.voice.bufs).toHaveLength(0);
    }

    // reducedStimulus softening (constructor & per-call option)
    const calmCtor = sampleWeakness('earth', { reducedStimulus: true });
    const calmCall = sampleWeakness('earth', { perCallCalm: true });
    for (const calm of [calmCtor, calmCall]) {
      expect(calm.lpStartHz / earth.lpStartHz).toBeCloseTo(0.72, 4);
      expect(calm.lpTailHz / earth.lpTailHz).toBeCloseTo(0.72, 4);
      expect(calm.staticPeak / earth.staticPeak).toBeCloseTo(0.78, 4);
      expect(calm.instantPeak).toBeLessThanOrEqual(earth.instantPeak * 0.8 + 1e-6);
      expect(calm.lpQ).toBeLessThan(earth.lpQ);
      expect(calm.violations).toEqual([]);
    }
  });
});

// =============================================================================
// 4. Nyquist Safety Across 3000 / 4800 / 8000 / 16000 / 48000Hz Sample Rates
// =============================================================================

describe('R18 Track B — Strict Nyquist safety across 3k / 4.8k / 8k / 16k / 48kHz sample rates', () => {
  const SAMPLE_RATES = [3000, 4800, 8000, 16000, 48000] as const;

  it('clamps every BiquadFilterNode frequency write strictly within (0, sampleRate * 0.45] with zero WebIDL violations across all elements, calm modes, weakness-add, and all 4 clan payoffs', () => {
    const clanEvents: readonly BattleEventView[] = [
      makeEvent({ kind: 'echo_discharge', label: '回声 15' }),
      makeEvent({ kind: 'ember_recoil', label: '燃血 -7' }),
      makeEvent({ kind: 'corrode_tick', label: '蚀 -8' }),
      makeEvent({ kind: 'weakness_add', label: '印 +2' }),
    ];

    for (const sampleRate of SAMPLE_RATES) {
      const nyqCap = Math.min(18000, sampleRate * 0.45);
      for (const reducedStimulus of [false, true]) {
        const ctx = new StrictMockAudioContext({ sampleRate, initialTimeSec: 1.0 });
        const audio = new NightcodexAudio({
          createContext: () => ctx.asAudioContext(),
          reducedStimulus,
        });
        expect(audio.unlock()).toBe(true);

        for (const element of ALL_ELEMENTS) {
          ctx.advanceTime(0.4);
          expect(audio.playCue('weakness-add', { element })).toBe(true);
          for (const ev of clanEvents) {
            ctx.advanceTime(0.4);
            expect(audio.playBattleEvent(ev, element)).toBe(true);
          }
        }

        expect(ctx.violations, `sr=${sampleRate} calm=${reducedStimulus}`).toEqual([]);
        expect(ctx.biquadFilters.length).toBeGreaterThanOrEqual(25);
        for (let i = 0; i < ctx.biquadFilters.length; i += 1) {
          const filter = requireDefined(ctx.biquadFilters[i], `filter[${i}]`);
          expect(filter.frequency.writtenValues.length).toBeGreaterThan(0);
          for (const hz of filter.frequency.writtenValues) {
            expect(Number.isFinite(hz)).toBe(true);
            expect(hz).toBeGreaterThan(0);
            expect(
              hz,
              `sr=${sampleRate} calm=${reducedStimulus} ${filter.type} wrote ${hz} > ${nyqCap}`,
            ).toBeLessThanOrEqual(nyqCap + 1e-6);
          }
        }
        audio.dispose();
      }
    }

    // Active clamp check at 3000Hz (nyqCap = 1350Hz): clan-echo metal clamps to 1350Hz and still mellows downward
    const lowCtx = new StrictMockAudioContext({ sampleRate: 3000, initialTimeSec: 2.0 });
    const lowAudio = new NightcodexAudio({ createContext: () => lowCtx.asAudioContext() });
    expect(lowAudio.unlock()).toBe(true);
    const lowEcho = captureVoice(lowCtx, () =>
      lowAudio.playBattleEvent(makeEvent({ kind: 'echo_discharge', label: '回声 14' }), 'metal'),
    );
    expect(lowEcho.played).toBe(true);
    const lowLp = requireDefined(
      lowEcho.filters.find((f) => f.type === 'lowpass'),
      '3kHz echo lp',
    );
    expect(lowLp.frequency.evaluateAt(2.0)).toBeCloseTo(1350, 4);
    expect(lowLp.frequency.evaluateAt(2.223)).toBeLessThan(1350);
    expect(lowLp.frequency.evaluateAt(2.223)).toBeCloseTo(1350 * 0.72, 4);
    expect(lowCtx.violations).toEqual([]);
    lowAudio.dispose();
  });
});

// =============================================================================
// 5. Leak-Free Cleanup (onended / stopAllSfx / dispose / fault rollback)
// =============================================================================

describe('R18 Track B — Leak-free cleanup across onended, stopAllSfx(), dispose(), and fault rollback', () => {
  it('cleans up 100% of clan-echo, clan-corrode, and weakness-add nodes via reference-counted onended, stopAllSfx(), dispose(), and mid-voice fault rollback', () => {
    // 1. Reference-counted onended cleanup for clan-echo (2 oscs + 1 shimmer buf -> shared lp stays alive until final source ends)
    const ctx = new StrictMockAudioContext({ sampleRate: 48000, initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const echoVoice = captureVoice(ctx, () =>
      audio.playBattleEvent(makeEvent({ kind: 'echo_discharge', label: '回声 15' }), 'metal'),
    );
    expect(echoVoice.played).toBe(true);
    expect(echoVoice.sources).toHaveLength(3);
    const echoLp = requireDefined(
      echoVoice.filters.find((f) => f.type === 'lowpass'),
      'echo lp',
    );

    echoVoice.sources[0]!.triggerEnded();
    echoVoice.sources[1]!.triggerEnded();
    expect(echoLp.disconnectCount).toBe(0);
    echoVoice.sources[2]!.triggerEnded();
    for (const src of echoVoice.sources) {
      expect(src.onended).toBeNull();
    }
    for (const node of echoVoice.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 2. stopAllSfx() stops & disconnects active/delayed clan & weakness voices while preserving ambience
    vi.useFakeTimers();
    expect(audio.startAmbience('normal')).toBe(true);
    const ambNoise = requireDefined(ctx.bufferSources.at(-1), 'ambience noise');

    ctx.advanceTime(0.5);
    const activeEcho = captureVoice(ctx, () =>
      audio.playBattleEvent(makeEvent({ kind: 'echo_discharge', label: '回声 12' }), 'fire', 0.2),
    );
    const activeCorrode = captureVoice(ctx, () =>
      audio.playBattleEvent(makeEvent({ kind: 'corrode_tick', label: '蚀 -7' }), 'water', 0.25),
    );
    const activeWeak = captureVoice(ctx, () =>
      audio.playCue('weakness-add', { element: 'earth', delaySec: 0.3 }),
    );
    expect(activeEcho.played).toBe(true);
    expect(activeCorrode.played).toBe(true);
    expect(activeWeak.played).toBe(true);

    const tracked = [activeEcho, activeCorrode, activeWeak];
    const stopsBefore = new Map<MockScheduledSource, number>();
    for (const v of tracked) {
      for (const s of v.sources) {
        stopsBefore.set(s, s.stopCallCount);
      }
    }

    audio.stopAllSfx();

    for (const v of tracked) {
      for (const s of v.sources) {
        expect(s.stopCallCount).toBeGreaterThan(stopsBefore.get(s) ?? 0);
        expect(s.onended).toBeNull();
      }
      for (const n of v.nodes) {
        expect(n.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(n.activeConnections.size).toBe(0);
      }
    }
    expect(audio.isAmbienceRunning()).toBe(true);
    expect(ambNoise.stopCallCount).toBe(0);

    // 3. Mid-voice fault rollback inside clan-echo shimmer (createBiquadFilter throws on 2nd filter = shimmerBp)
    ctx.advanceTime(0.5);
    const nodesBeforeFault = ctx.allNodes.length;
    ctx.failFilterAfter = 1; // shared lp succeeds, shimmerBp throws after 2 oscs started
    expect(
      audio.playBattleEvent(makeEvent({ kind: 'echo_discharge', label: '回声 16' }), 'metal'),
    ).toBe(false);
    for (const n of ctx.allNodes.slice(nodesBeforeFault)) {
      expect(n.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(n.activeConnections.size).toBe(0);
    }

    // 4. dispose() disconnects 100% of remaining nodes cleanly with zero violations
    audio.dispose();
    for (const n of ctx.allNodes) {
      expect(n.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(n.activeConnections.size).toBe(0);
    }
    expect(ctx.violations).toEqual([]);
  });
});

// =============================================================================
// 6. Static Hygiene Guard
// =============================================================================

describe('R18 Track B — Static hygiene', () => {
  it('contains zero forbidden type escapes, lint suppressions, unseeded random calls, or TS constructor parameter properties in synth.ts and this test', () => {
    const files = [
      path.resolve(process.cwd(), 'src/audio/synth.ts'),
      path.resolve(process.cwd(), 'tests/fx-r18-clan-and-weakness-audio.test.ts'),
    ];
    const forbidden: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
      { label: 'untyped annotation', re: new RegExp(':\\s*an' + 'y\\b') },
      { label: 'untyped cast', re: new RegExp('\\bas\\s+an' + 'y\\b') },
      { label: 'ts ignore directive', re: new RegExp('@ts' + '-ignore') },
      { label: 'ts expect-error directive', re: new RegExp('@ts' + '-expect-error') },
      { label: 'eslint suppression', re: new RegExp('eslint' + '-disable') },
      { label: 'unseeded Math random', re: new RegExp('\\bMath\\.' + 'random\\s*\\(') },
      {
        label: 'TS constructor parameter property',
        re: new RegExp(
          'constructor\\s*\\([^)]*\\b(?:pub' + 'lic|pri' + 'vate|pro' + 'tected)\\s+(?:readonly\\s+)?\\w+\\s*:',
        ),
      },
    ];

    for (const filePath of files) {
      const src = fs.readFileSync(filePath, 'utf8');
      for (const rule of forbidden) {
        expect(rule.re.test(src), `${path.basename(filePath)} must not contain ${rule.label}`).toBe(
          false,
        );
      }
    }
  });
});
