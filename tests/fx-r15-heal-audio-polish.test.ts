import { describe, expect, it } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
} from '../src/audio/synth';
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

  public maxScheduledValue(): number {
    let best = this.intrinsicValue;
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
  public readonly sampleRate = 44100;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly paramViolations: string[] = [];
  public failOscillatorAfter = -1;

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

  public getSfxGain(): MockGainNode {
    const compressor = this.compressors[0]!;
    const masterGain = this.gains.find((g) => g.connectionHistory.includes(compressor))!;
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    return busFeeders.find(
      (g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6,
    )!;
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
}

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const n0 = ctx.allNodes.length;
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const f0 = ctx.biquadFilters.length;
  const g0 = ctx.gains.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufs = ctx.bufferSources.slice(b0);
  return {
    played,
    nodes: ctx.allNodes.slice(n0),
    oscs,
    bufs,
    filters: ctx.biquadFilters.slice(f0),
    gains: ctx.gains.slice(g0),
    sources: [...oscs, ...bufs],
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

function measureSummedPeakIntoBus(
  ctx: StrictMockAudioContext,
  voices: CapturedVoice | readonly CapturedVoice[],
): number {
  const list = Array.isArray(voices) ? voices : [voices];
  const sfxGain = ctx.getSfxGain();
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

function measureStaticSummedBranchPeak(gains: readonly MockGainNode[]): number {
  let total = 0;
  for (const g of gains) {
    let localPeak = 0;
    for (const ev of g.gain.events) {
      if (ev.value !== null && ev.value > localPeak) {
        localPeak = ev.value;
      }
    }
    total += localPeak;
  }
  return total;
}

function makeHealEvent(value = 24): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> {
  return {
    kind: 'heal',
    effectiveness: null,
    value,
  };
}

// =============================================================================
// R15 Track B — WuXing-Tinted D-Minor Pentatonic Heal Voice Polish
// =============================================================================

describe('R15 Track B — WuXing-tinted D-minor pentatonic heal audio polish', () => {
  it('differentiates heal lowpass cutoff across all 5 WuXing elements via getElementFilterMultiplier, forwards element/delaySec from playBattleEvent, and falls back safely to 1.0 on malformed elements', () => {
    // Locked SfxCueId mapping stays strictly unchanged
    expect(mapBattleEventToSfx(makeHealEvent(24))).toBe('heal');

    const sampleLpCutoff = (element?: ElementId): {
      readonly cutoffHz: number;
      readonly voice: CapturedVoice;
      readonly violations: readonly string[];
    } => {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        audio.playCue('heal', element !== undefined ? { element } : undefined),
      );
      expect(voice.played).toBe(true);
      const lp = voice.filters.find((f) => f.type === 'lowpass');
      expect(lp, `heal(${String(element)}) must route through a lowpass filter`).toBeDefined();
      const cutoffHz = lp!.frequency.evaluateAt(ctx.currentTime);
      const violations = [...ctx.paramViolations];
      audio.dispose();
      return { cutoffHz, voice, violations };
    };

    const baseline = sampleLpCutoff(undefined);
    const metal = sampleLpCutoff('metal');
    const fire = sampleLpCutoff('fire');
    const wood = sampleLpCutoff('wood');
    const water = sampleLpCutoff('water');
    const earth = sampleLpCutoff('earth');

    // Strict WuXing ordering: metal (1.10) > fire (1.07) > wood (1.02) > default (1.00) > water (0.96) > earth (0.89)
    expect(metal.cutoffHz).toBeGreaterThan(fire.cutoffHz);
    expect(fire.cutoffHz).toBeGreaterThan(wood.cutoffHz);
    expect(wood.cutoffHz).toBeGreaterThan(baseline.cutoffHz);
    expect(baseline.cutoffHz).toBeGreaterThan(water.cutoffHz);
    expect(water.cutoffHz).toBeGreaterThan(earth.cutoffHz);

    // Exact getElementFilterMultiplier ratios
    expect(metal.cutoffHz / baseline.cutoffHz).toBeCloseTo(1.1, 4);
    expect(fire.cutoffHz / baseline.cutoffHz).toBeCloseTo(1.07, 4);
    expect(wood.cutoffHz / baseline.cutoffHz).toBeCloseTo(1.02, 4);
    expect(water.cutoffHz / baseline.cutoffHz).toBeCloseTo(0.96, 4);
    expect(earth.cutoffHz / baseline.cutoffHz).toBeCloseTo(0.89, 4);

    // Malformed / prototype-key element strings must safely fall back to 1.0x with zero NaN AudioParam violations
    const malformed = ['__proto__', 'constructor', 'void', ''] as unknown as ElementId[];
    for (const badEl of malformed) {
      const res = sampleLpCutoff(badEl);
      expect(res.violations, `zero non-finite AudioParam writes for '${String(badEl)}'`).toEqual([]);
      expect(res.voice.oscs.length).toBe(2);
      expect(res.cutoffHz).toBeCloseTo(baseline.cutoffHz, 4);
    }

    // playBattleEvent({ kind: 'heal' }, element, delaySec) forwards BOTH element and clamped delaySec cleanly
    const evCtx = new StrictMockAudioContext();
    const evAudio = new NightcodexAudio({ createContext: () => evCtx.asAudioContext() });
    expect(evAudio.unlock()).toBe(true);

    const metalEv = captureVoice(evCtx, () =>
      evAudio.playBattleEvent(makeHealEvent(28), 'metal', 0.25),
    );
    expect(metalEv.played).toBe(true);
    expect(metalEv.oscs[0]?.startTime).toBeCloseTo(2.25, 5);
    const metalEvLp = metalEv.filters.find((f) => f.type === 'lowpass');
    expect(metalEvLp).toBeDefined();
    expect(metalEvLp!.frequency.evaluateAt(2.25)).toBeCloseTo(metal.cutoffHz, 4);

    evCtx.advanceTime(1.0);
    const earthEv = captureVoice(evCtx, () =>
      evAudio.playBattleEvent(makeHealEvent(18), 'earth', 5.0),
    );
    expect(earthEv.played).toBe(true);
    // Delay clamped cleanly to <= MAX_SFX_DELAY_SEC (0.85s)
    expect(earthEv.oscs[0]?.startTime).toBeCloseTo(3.0 + 0.85, 5);
    const earthEvLp = earthEv.filters.find((f) => f.type === 'lowpass');
    expect(earthEvLp).toBeDefined();
    expect(earthEvLp!.frequency.evaluateAt(3.85)).toBeCloseTo(earth.cutoffHz, 4);

    // NaN / negative delaySec falls back cleanly to currentTime with zero param violations
    evCtx.advanceTime(1.0);
    const nanDelayEv = captureVoice(evCtx, () =>
      evAudio.playBattleEvent(makeHealEvent(14), 'water', Number.NaN),
    );
    expect(nanDelayEv.played).toBe(true);
    expect(nanDelayEv.oscs[0]?.startTime).toBeCloseTo(4.0, 5);
    expect(evCtx.paramViolations).toEqual([]);
    evAudio.dispose();
  });

  it('builds a 2-stage ascending D-minor pentatonic jade-bell bloom (F4 -> A4) with filtered canopy shimmer routed through voice LP and summed peak <= 0.10', () => {
    const ctx = new StrictMockAudioContext();
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const sfxGain = ctx.getSfxGain();

    const voice = captureVoice(ctx, () => audio.playCue('heal', { element: 'wood' }));
    expect(voice.played).toBe(true);
    expect(ctx.paramViolations).toEqual([]);

    // Canonical 2-oscillator ascending F4 -> A4 dyad preserved (matches locked audio-synth contract)
    expect(voice.oscs).toHaveLength(2);
    const osc1 = voice.oscs[0]!;
    const osc2 = voice.oscs[1]!;
    expect(osc1.startTime).toBeCloseTo(2.0, 5);
    expect(osc2.startTime).toBeGreaterThanOrEqual(2.0 + 0.045);
    expect(osc1.frequency.evaluateAt(osc1.startTime!)).toBeCloseTo(PENTATONIC_D_HZ.F4, 4);
    expect(osc2.frequency.evaluateAt(osc2.startTime!)).toBeCloseTo(PENTATONIC_D_HZ.A4, 4);
    expect(osc2.frequency.evaluateAt(osc2.startTime!)).toBeGreaterThan(
      osc1.frequency.evaluateAt(osc1.startTime!),
    );
    // Warm harmonic triangle bell timbre (not bare unfiltered sine)
    expect(osc1.type).toBe('triangle');
    expect(osc2.type).toBe('triangle');

    // Shared voice lowpass filter connects into sfxGain and mellows gently over the decay tail
    const lp = voice.filters.find((f) => f.type === 'lowpass');
    expect(lp).toBeDefined();
    expect(lp!.connectionHistory).toContain(sfxGain);
    const lpStartHz = lp!.frequency.evaluateAt(2.0);
    const lpTailHz = lp!.frequency.evaluateAt(2.47);
    expect(lpStartHz).toBeGreaterThan(1500);
    expect(lpStartHz).toBeLessThanOrEqual(2200);
    expect(lpTailHz).toBeGreaterThan(0);
    expect(lpTailHz).toBeLessThan(lpStartHz);

    // Gentle ascending jade-canopy filtered noise shimmer connects through voice LP (no direct sfxGain bypass)
    expect(voice.bufs).toHaveLength(1);
    const bp = voice.filters.find((f) => f.type === 'bandpass');
    expect(bp).toBeDefined();
    const bpStartHz = bp!.frequency.evaluateAt(voice.bufs[0]!.startTime!);
    const bpEndHz = bp!.frequency.evaluateAt(voice.bufs[0]!.startTime! + 0.16);
    expect(bpEndHz).toBeGreaterThan(bpStartHz);

    // Every branch gain connects into `lp`, NEVER directly bypassing `lp` into `sfxGain`
    for (const g of voice.gains) {
      expect(g.connectionHistory).toContain(lp);
      expect(g.connectionHistory).not.toContain(sfxGain);
    }

    // Both time-domain simultaneous peak AND static sum of parallel branch peaks stay low-fatigue <= 0.10
    const timeDomainPeak = measureSummedPeakIntoBus(ctx, voice);
    const staticSumPeak = measureStaticSummedBranchPeak(voice.gains);
    expect(timeDomainPeak).toBeGreaterThan(0.04);
    expect(timeDomainPeak).toBeLessThanOrEqual(0.1);
    expect(staticSumPeak).toBeLessThanOrEqual(0.1 + 1e-6);

    audio.dispose();
  });

  it('softens peak gain (<= 0.80x) and both LP/BP filter cutoffs (<= 0.75x) under reducedStimulus via constructor, per-call option, and playBattleEvent', () => {
    const sampleMode = (
      reducedStimulus: boolean,
      element: ElementId,
      viaBattleEvent = false,
      perCallCalm = false,
    ) => {
      const ctx = new StrictMockAudioContext();
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus,
      });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        viaBattleEvent
          ? audio.playBattleEvent(makeHealEvent(26), element)
          : audio.playCue('heal', {
              element,
              ...(perCallCalm ? { reducedStimulus: true } : {}),
            }),
      );
      expect(voice.played).toBe(true);
      expect(ctx.paramViolations).toEqual([]);
      const timePeak = measureSummedPeakIntoBus(ctx, voice);
      const staticPeak = measureStaticSummedBranchPeak(voice.gains);
      const lp = voice.filters.find((f) => f.type === 'lowpass')!;
      const bp = voice.filters.find((f) => f.type === 'bandpass')!;
      const lpHz = lp.frequency.evaluateAt(ctx.currentTime);
      const bpHz = bp.frequency.evaluateAt(voice.bufs[0]!.startTime!);
      audio.dispose();
      return { timePeak, staticPeak, lpHz, bpHz };
    };

    // 1. Constructor reducedStimulus on playCue('heal', { element: 'metal' })
    const fullMetal = sampleMode(false, 'metal');
    const calmMetal = sampleMode(true, 'metal');
    expect(calmMetal.timePeak).toBeLessThanOrEqual(fullMetal.timePeak * 0.8 + 1e-6);
    expect(calmMetal.staticPeak).toBeLessThanOrEqual(fullMetal.staticPeak * 0.8 + 1e-6);
    expect(calmMetal.staticPeak / fullMetal.staticPeak).toBeCloseTo(0.78, 4);
    expect(calmMetal.lpHz).toBeLessThanOrEqual(fullMetal.lpHz * 0.75 + 1e-6);
    expect(calmMetal.lpHz / fullMetal.lpHz).toBeCloseTo(0.72, 4);
    expect(calmMetal.bpHz).toBeLessThanOrEqual(fullMetal.bpHz * 0.75 + 1e-6);
    expect(calmMetal.bpHz / fullMetal.bpHz).toBeCloseTo(0.72, 4);

    // 2. Per-call options.reducedStimulus=true on a normal-mode engine
    const perCallCalm = sampleMode(false, 'metal', false, true);
    expect(perCallCalm.timePeak).toBeLessThanOrEqual(fullMetal.timePeak * 0.8 + 1e-6);
    expect(perCallCalm.lpHz).toBeLessThanOrEqual(fullMetal.lpHz * 0.75 + 1e-6);

    // 3. Constructor reducedStimulus via playBattleEvent({ kind: 'heal' }, 'fire')
    const fullFireEv = sampleMode(false, 'fire', true);
    const calmFireEv = sampleMode(true, 'fire', true);
    expect(calmFireEv.timePeak).toBeLessThanOrEqual(fullFireEv.timePeak * 0.8 + 1e-6);
    expect(calmFireEv.lpHz).toBeLessThanOrEqual(fullFireEv.lpHz * 0.75 + 1e-6);
  });

  it('preserves heal anti-stacking, cross-cue micro-stagger, mid-voice error rollback, and leak-free onended/dispose cleanup', () => {
    // 1. Multi-heal burst anti-stacking: cap at 3 voices in 180ms, +50ms stagger, non-unity detune, bounded peak
    const burstCtx = new StrictMockAudioContext();
    const burstAudio = new NightcodexAudio({ createContext: () => burstCtx.asAudioContext() });
    expect(burstAudio.unlock()).toBe(true);

    const accepted: CapturedVoice[] = [];
    const results: boolean[] = [];
    for (let i = 0; i < 4; i += 1) {
      const nodesBefore = burstCtx.allNodes.length;
      const v = captureVoice(burstCtx, () =>
        burstAudio.playBattleEvent(makeHealEvent(16), 'wood'),
      );
      results.push(v.played);
      if (v.played) {
        accepted.push(v);
      } else {
        expect(burstCtx.allNodes.length).toBe(nodesBefore);
      }
    }
    expect(results).toEqual([true, true, true, false]);
    expect(accepted).toHaveLength(3);
    expect(accepted[0]!.oscs[0]!.startTime).toBeCloseTo(2.0, 5);
    expect(accepted[1]!.oscs[0]!.startTime).toBeCloseTo(2.05, 5);
    expect(accepted[2]!.oscs[0]!.startTime).toBeCloseTo(2.1, 5);

    const f0 = accepted[0]!.oscs[0]!.frequency.evaluateAt(2.0);
    const f1 = accepted[1]!.oscs[0]!.frequency.evaluateAt(2.05);
    const f2 = accepted[2]!.oscs[0]!.frequency.evaluateAt(2.1);
    expect(f1 / f0).not.toBeCloseTo(1.0, 4);
    expect(f2 / f0).not.toBeCloseTo(1.0, 4);

    // Combined 3-heal burst peak stays strictly low-fatigue (<= 0.25)
    expect(measureSummedPeakIntoBus(burstCtx, accepted)).toBeLessThanOrEqual(0.25);

    // Triggering onended on every source of voice 0 disconnects 100% of its nodes
    for (const src of accepted[0]!.sources) {
      expect(src.onended).not.toBeNull();
      src.triggerEnded();
    }
    for (const node of accepted[0]!.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 2. Cross-cue onset micro-stagger & CombatBurstLimiter attenuation after elemental strike
    burstCtx.advanceTime(1.0);
    const elemVoice = captureVoice(burstCtx, () =>
      burstAudio.playElementalCombatSfx({
        element: 'fire',
        tier: 'heavy',
        relation: 'neutral',
      }),
    );
    const followHeal = captureVoice(burstCtx, () =>
      burstAudio.playBattleEvent(makeHealEvent(20), 'water'),
    );
    expect(elemVoice.played).toBe(true);
    expect(followHeal.played).toBe(true);
    const elemStart = Math.min(...elemVoice.sources.map((s) => s.startTime ?? Infinity));
    const healStart = Math.min(...followHeal.sources.map((s) => s.startTime ?? Infinity));
    expect(healStart - elemStart).toBeGreaterThanOrEqual(0.02 - 1e-6);

    // 3. Mid-voice fault rollback: zero leaked active connections if 2nd oscillator throws
    burstCtx.advanceTime(1.0);
    const faultNodesBefore = burstCtx.allNodes.length;
    burstCtx.failOscillatorAfter = 1;
    expect(burstAudio.playCue('heal', { element: 'earth' })).toBe(false);
    for (const node of burstCtx.allNodes.slice(faultNodesBefore)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 4. Rapid 30-heal stress + dispose() leaves zero leaked connections & zero param violations
    for (let i = 0; i < 30; i += 1) {
      burstCtx.advanceTime(0.22);
      expect(burstAudio.playBattleEvent(makeHealEvent(12), 'wood')).toBe(true);
    }
    burstAudio.dispose();
    for (const node of burstCtx.allNodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    expect(burstCtx.paramViolations).toEqual([]);
  });
});
