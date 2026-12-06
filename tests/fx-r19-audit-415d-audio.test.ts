import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NightcodexAudio,
  PENTATONIC_D_HZ,
} from '../src/audio/synth';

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
      const msg = `Non-finite AudioParam.value=${String(next)} on ${this.name}`;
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
    let best = Number.NEGATIVE_INFINITY;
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
  public startDuration: number | undefined = undefined;
  public stopCallCount = 0;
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
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid buffer stop(${when})`);
    }
    this.stopCallCount += 1;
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
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];
  public readonly violations: string[] = [];
  public failOscillatorAfter = -1;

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
      throw new Error('Injected mid-voice oscillator failure');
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

  public createBuffer(numberOfChannels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(numberOfChannels, length, sampleRate);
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
    const sfxGain = requireDefined(this.gains[0], 'sfxGain');
    const ambienceGain = requireDefined(this.gains[1], 'ambienceGain');
    const masterGain = requireDefined(this.gains[2], 'masterGain');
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
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufSources: readonly MockBufferSourceNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly gains: readonly MockGainNode[];
  readonly filters: readonly MockBiquadFilterNode[];
  readonly nodes: readonly MockAudioNode[];
}

function captureVoice(ctx: StrictMockAudioContext, invoke: () => boolean): CapturedVoice {
  const o0 = ctx.oscillators.length;
  const b0 = ctx.bufferSources.length;
  const g0 = ctx.gains.length;
  const f0 = ctx.biquadFilters.length;
  const n0 = ctx.allNodes.length;
  const played = invoke();
  const oscs = ctx.oscillators.slice(o0);
  const bufSources = ctx.bufferSources.slice(b0);
  return {
    played,
    oscs,
    bufSources,
    sources: [...oscs, ...bufSources],
    gains: ctx.gains.slice(g0),
    filters: ctx.biquadFilters.slice(f0),
    nodes: ctx.allNodes.slice(n0),
  };
}

function earliestStartTime(sources: readonly MockScheduledSource[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const s of sources) {
    if (s.startTime !== null && s.startTime < min) {
      min = s.startTime;
    }
  }
  return min;
}

function maxGainPeak(gains: readonly MockGainNode[]): number {
  let best = 0;
  for (const g of gains) {
    const peak = g.gain.maxWrittenValue();
    if (peak > best) {
      best = peak;
    }
  }
  return best;
}

/**
 * Returns every directed path of MockAudioNodes from `start` to `target` using connectionHistory.
 */
function collectPathsToTarget(
  start: MockAudioNode,
  target: MockAudioNode,
): readonly (readonly MockAudioNode[])[] {
  const paths: MockAudioNode[][] = [];
  const walk = (node: MockAudioNode, path: MockAudioNode[], visited: Set<MockAudioNode>): void => {
    if (node === target) {
      paths.push([...path, node]);
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    for (const dest of node.connectionHistory) {
      if (dest instanceof MockAudioNode) {
        walk(dest, [...path, node], visited);
      }
    }
    visited.delete(node);
  };
  walk(start, [], new Set<MockAudioNode>());
  return paths;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// Finding #2 [P1]: Include 'unit-defeat' in multi-hero cross-attenuation (0.72x)
// =============================================================================

describe('[415d-#2][P1] Multi-hero cross-attenuation includes unit-defeat (0.72x)', () => {
  it('applies exact 0.72x 3-hero attenuation when unit-defeat + unlock-chime precede level-up (boss slay + level-up)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Baseline: 2 non-hero combat accents (hit-heavy + shield-break) + level-up (same burst accent count, 0 other hero cues)
    expect(audio.playCue('hit-heavy', { element: 'fire' })).toBe(true);
    expect(audio.playCue('shield-break')).toBe(true);
    const baselineLvl = captureVoice(ctx, () => audio.playLevelUpCue(0));
    expect(baselineLvl.played).toBe(true);
    const baselinePeak = maxGainPeak(baselineLvl.gains);

    // 3-hero cluster: unit-defeat + unlock-chime + level-up (same burst accent count, 2 concurrent hero cues)
    ctx.advanceTime(3.0);
    expect(audio.playCue('unit-defeat')).toBe(true);
    expect(audio.playCue('unlock-chime')).toBe(true);
    const threeHeroLvl = captureVoice(ctx, () => audio.playLevelUpCue(0));
    expect(threeHeroLvl.played).toBe(true);
    const threeHeroPeak = maxGainPeak(threeHeroLvl.gains);

    expect(threeHeroPeak / baselinePeak).toBeCloseTo(0.72, 5);
    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('applies exact 0.72x 3-hero attenuation when unit-defeat itself is the 3rd concurrent hero cue', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Baseline: 2 non-hero combat accents + unit-defeat (0 other hero cues)
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(audio.playCue('shield-break')).toBe(true);
    const baselineDefeat = captureVoice(ctx, () => audio.playCue('unit-defeat'));
    expect(baselineDefeat.played).toBe(true);
    const baselinePeak = maxGainPeak(baselineDefeat.gains);

    // 3-hero ending in unit-defeat: boss-gong + level-up + unit-defeat
    ctx.advanceTime(3.0);
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playLevelUpCue(0)).toBe(true);
    const threeHeroDefeat = captureVoice(ctx, () => audio.playCue('unit-defeat'));
    expect(threeHeroDefeat.played).toBe(true);
    const threeHeroPeak = maxGainPeak(threeHeroDefeat.gains);

    expect(threeHeroPeak / baselinePeak).toBeCloseTo(0.72, 5);

    // 2-hero control: unit-defeat + level-up (only 1 other hero cue < 2 -> NO 0.72x trim)
    ctx.advanceTime(3.0);
    expect(audio.playCue('hit-heavy', { element: 'earth' })).toBe(true);
    const singleAccentLvl = captureVoice(ctx, () => audio.playLevelUpCue(0));
    expect(singleAccentLvl.played).toBe(true);

    ctx.advanceTime(3.0);
    expect(audio.playCue('unit-defeat')).toBe(true);
    const twoHeroLvl = captureVoice(ctx, () => audio.playLevelUpCue(0));
    expect(twoHeroLvl.played).toBe(true);

    expect(maxGainPeak(twoHeroLvl.gains) / maxGainPeak(singleAccentLvl.gains)).toBeCloseTo(1.0, 5);
    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });
});

// =============================================================================
// Finding #3 [P1]: Record post-stagger onset.effectiveSec for hit-light throttle
// =============================================================================

describe('[415d-#3][P1] hit-light throttle records post-stagger onset.effectiveSec', () => {
  it('throttles a follow-up hit-light arriving 45ms after pre-stagger timestamp when first hit-light staggered +44ms (only 1ms gap)', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Occupy 5.000 and 5.022 so hit-light #1 staggers by 2 steps (+44ms) to 5.044
    expect(audio.playCue('weakness-add', { element: 'metal' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);

    const firstHit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'metal' }));
    expect(firstHit.played).toBe(true);
    const firstOnset = earliestStartTime(firstHit.sources);
    expect(firstOnset).toBeCloseTo(5.044, 6);

    // Advance 45ms from pre-stagger 5.000 -> 5.045 (only 1ms after actual staggered onset 5.044!)
    ctx.advanceTime(0.045);
    const nodesBeforeSecond = ctx.allNodes.length;
    const secondHit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'metal' }));
    expect(
      secondHit.played,
      'hit-light arriving only 1ms after staggered onset 5.044 must be throttled',
    ).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesBeforeSecond);

    // Still throttled at 5.088 (44ms after staggered onset 5.044)
    ctx.currentTime = 5.088;
    expect(audio.playCue('hit-light', { element: 'metal' })).toBe(false);

    // Reopens cleanly at 5.089 (exact 45ms after staggered onset 5.044)
    ctx.currentTime = 5.089;
    const reopenedHit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'metal' }));
    expect(reopenedHit.played).toBe(true);
    expect(earliestStartTime(reopenedHit.sources)).toBeCloseTo(5.089, 6);

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('throttles follow-up after single-step (+22ms) staggered hit-light and preserves standalone 45ms boundary', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 8.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Single-step stagger: weakness-add at 8.000 pushes hit-light to 8.022
    expect(audio.playCue('weakness-add', { element: 'fire' })).toBe(true);
    const staggeredHit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'fire' }));
    expect(staggeredHit.played).toBe(true);
    expect(earliestStartTime(staggeredHit.sources)).toBeCloseTo(8.022, 6);

    // At 8.045 (45ms after pre-stagger 8.000, only 23ms after 8.022): MUST be throttled
    ctx.currentTime = 8.045;
    expect(audio.playCue('hit-light', { element: 'fire' })).toBe(false);

    // At 8.067 (45ms after staggered onset 8.022): MUST succeed
    ctx.currentTime = 8.067;
    const afterStaggerWindow = captureVoice(ctx, () =>
      audio.playCue('hit-light', { element: 'fire' }),
    );
    expect(afterStaggerWindow.played).toBe(true);
    expect(earliestStartTime(afterStaggerWindow.sources)).toBeCloseTo(8.067, 6);

    // Standalone uncontended hit-light keeps exact 44ms blocked / 45ms allowed boundary
    ctx.currentTime = 10.0;
    const solo = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(solo.played).toBe(true);
    expect(earliestStartTime(solo.sources)).toBeCloseTo(10.0, 6);

    ctx.currentTime = 10.044;
    expect(audio.playCue('hit-light')).toBe(false);

    ctx.currentTime = 10.045;
    const soloNext = captureVoice(ctx, () => audio.playCue('hit-light'));
    expect(soloNext.played).toBe(true);
    expect(earliestStartTime(soloNext.sources)).toBeCloseTo(10.045, 6);

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });

  it('blocks post-stagger collisions on >=3 prior-cue same-beat bursts (+66ms), +16ms live-clock follow-ups, and reverse-order delayed calls', () => {
    const ctx = new StrictMockAudioContext({ initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // Scenario A: 3 prior combat cues (5.000, 5.022, 5.044) push hit-light #1 +66ms to 5.066.
    // Immediate same-beat follow-up hit-light calls MUST be throttled (0 extra nodes, no +22ms cascade).
    expect(audio.playCue('weakness-add', { element: 'metal' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
    const firstBurstHit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'metal' }));
    expect(firstBurstHit.played).toBe(true);
    expect(earliestStartTime(firstBurstHit.sources)).toBeCloseTo(5.066, 6);

    const nodesAfterFirstBurst = ctx.allNodes.length;
    for (let i = 0; i < 4; i++) {
      expect(
        audio.playCue('hit-light', { element: 'metal' }),
        `Same-beat burst follow-up #${i + 1} must be throttled post-stagger`,
      ).toBe(false);
    }
    expect(ctx.allNodes.length).toBe(nodesAfterFirstBurst);

    // Scenario B: Live advancing AudioContext (+16ms next frame -> 10.016) after 3 prior cues at 10.000
    ctx.currentTime = 10.0;
    expect(audio.playCue('weakness-add', { element: 'fire' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'fire' })).toBe(true);
    expect(audio.playCue('shield-break', { element: 'fire' })).toBe(true);
    const frame0Hit = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'fire' }));
    expect(frame0Hit.played).toBe(true);
    expect(earliestStartTime(frame0Hit.sources)).toBeCloseTo(10.066, 6);

    ctx.currentTime = 10.016;
    const nodesBeforeNextFrame = ctx.allNodes.length;
    expect(
      audio.playCue('hit-light', { element: 'fire' }),
      'Next-frame (+16ms) hit-light staggering to 10.104 (38ms < 45ms after 10.066) must be throttled',
    ).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesBeforeNextFrame);

    // Reopens cleanly at 10.111 (exact 45ms after staggered onset 10.066)
    ctx.currentTime = 10.111;
    const frameReopen = captureVoice(ctx, () => audio.playCue('hit-light', { element: 'fire' }));
    expect(frameReopen.played).toBe(true);
    expect(earliestStartTime(frameReopen.sources)).toBeCloseTo(10.111, 6);

    // Scenario C: Reverse-order delayed hit-light (delaySec: 0.05 -> 15.050) + immediate hit-light (15.000)
    // with 2 prior cues (15.000, 15.022) so immediate hit-light staggers into <45ms of 15.050
    ctx.currentTime = 15.0;
    expect(audio.playCue('weakness-add', { element: 'water' })).toBe(true);
    expect(audio.playCue('hit-heavy', { element: 'water' })).toBe(true);
    const delayedHit = captureVoice(ctx, () =>
      audio.playCue('hit-light', { element: 'water', delaySec: 0.05 }),
    );
    expect(delayedHit.played).toBe(true);
    expect(earliestStartTime(delayedHit.sources)).toBeCloseTo(15.05, 6);

    const nodesBeforeReverse = ctx.allNodes.length;
    expect(
      audio.playCue('hit-light', { element: 'water' }),
      'Reverse-order immediate hit-light staggering into 38ms of 15.050 must be throttled',
    ).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesBeforeReverse);

    expect(ctx.violations).toEqual([]);
    audio.dispose();
  });
});

// =============================================================================
// Finding #4a [P1]: Calm-mode (reducedStimulus) hygiene on playShieldBreak
// =============================================================================

describe('[415d-#4a][P1] playShieldBreak calm-mode hygiene (shimmer guard + softCap chime routing)', () => {
  it('omits 2nd-harmonic D6/C6/A5 shimmer oscillators and routes fundamental chimes through softCap lowpass under reducedStimulus', () => {
    // 1. Normal mode baseline (unchanged: 6 oscillators = 3 fundamentals + 3 2nd harmonics)
    const normalCtx = new StrictMockAudioContext({ initialTimeSec: 2.0, sampleRate: 48000 });
    const normalAudio = new NightcodexAudio({
      createContext: () => normalCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(normalAudio.unlock()).toBe(true);
    const normalVoice = captureVoice(normalCtx, () =>
      normalAudio.playCue('shield-break', { element: 'metal' }),
    );
    expect(normalVoice.played).toBe(true);
    expect(normalVoice.oscs).toHaveLength(6);
    expect(normalVoice.filters[0]?.type).toBe('highpass');
    expect(normalVoice.filters[1]?.type).toBe('lowpass');
    expect(normalVoice.filters[1]?.frequency.evaluateAt(2.0)).toBeCloseTo(7200 * 1.1, 4);
    normalAudio.dispose();

    // 2. Calm mode (both engine-level reducedStimulus=true and per-call option reducedStimulus=true)
    for (const mode of ['engine-calm', 'per-call-calm'] as const) {
      const ctx = new StrictMockAudioContext({ initialTimeSec: 2.0, sampleRate: 48000 });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: mode === 'engine-calm',
      });
      expect(audio.unlock()).toBe(true);
      const { sfxGain } = ctx.getBusNodes();

      const calmVoice = captureVoice(ctx, () =>
        audio.playCue('shield-break', {
          element: 'metal',
          ...(mode === 'per-call-calm' ? { reducedStimulus: true } : {}),
        }),
      );
      expect(calmVoice.played, `${mode} played`).toBe(true);

      // Strictly 3 fundamental chime oscillators (D5, C5, A4); ZERO 2nd-harmonic shimmer (D6/C6/A5)
      expect(calmVoice.oscs, `${mode} must omit 2nd-harmonic shimmer oscs`).toHaveLength(3);
      const freqs = calmVoice.oscs.map((o) =>
        o.frequency.evaluateAt(requireDefined(o.startTime, `${mode} osc start`)),
      );
      expect(freqs[0]).toBeCloseTo(PENTATONIC_D_HZ.D5, 4);
      expect(freqs[1]).toBeCloseTo(PENTATONIC_D_HZ.C5, 4);
      expect(freqs[2]).toBeCloseTo(PENTATONIC_D_HZ.A4, 4);
      for (const hz of freqs) {
        expect(hz, `${mode} must emit zero high-harmonic >= 800Hz oscs`).toBeLessThan(800);
      }

      // softCap lowpass exists with softened cutoff (7200 * 1.1 * 0.55 = 4356Hz < 7920Hz)
      const hp = requireDefined(calmVoice.filters[0], `${mode} hp`);
      const softCap = requireDefined(calmVoice.filters[1], `${mode} softCap`);
      expect(hp.type).toBe('highpass');
      expect(softCap.type).toBe('lowpass');
      expect(softCap.frequency.evaluateAt(2.0)).toBeCloseTo(7200 * 1.1 * 0.55, 4);

      const shatterGain = requireDefined(calmVoice.gains[0], `${mode} shatterGain`);

      // Every fundamental chime oscillator must route through softCap lowpass to sfxGain, NOT through shatterGain!
      for (let i = 0; i < calmVoice.oscs.length; i++) {
        const osc = requireDefined(calmVoice.oscs[i], `${mode} chime osc ${i}`);
        const paths = collectPathsToTarget(osc, sfxGain);
        expect(paths.length, `${mode} chime ${i} reaches sfxGain`).toBeGreaterThan(0);
        for (const path of paths) {
          expect(
            path.includes(softCap),
            `${mode} chime ${i} must pass through softCap lowpass`,
          ).toBe(true);
          expect(
            path.includes(shatterGain),
            `${mode} chime ${i} must NOT be gated by 93ms shatterGain`,
          ).toBe(false);
        }
      }

      // Shatter noise source must also route through hp -> shatterGain -> softCap -> sfxGain
      const noiseSrc = requireDefined(calmVoice.bufSources[0], `${mode} noiseSrc`);
      const noisePaths = collectPathsToTarget(noiseSrc, sfxGain);
      expect(noisePaths.length).toBeGreaterThan(0);
      expect(noisePaths[0]?.includes(hp)).toBe(true);
      expect(noisePaths[0]?.includes(shatterGain)).toBe(true);
      expect(noisePaths[0]?.includes(softCap)).toBe(true);

      // Reference-counted onended cleanup: ending the short 100ms noise source MUST keep shared softCap alive for chimes
      noiseSrc.triggerEnded();
      expect(softCap.disconnectCount).toBe(0);
      expect(softCap.activeConnections.has(sfxGain)).toBe(true);

      calmVoice.oscs[0]?.triggerEnded();
      calmVoice.oscs[1]?.triggerEnded();
      expect(softCap.disconnectCount).toBe(0);

      // Once final chime ends, every voice node disconnects cleanly
      calmVoice.oscs[2]?.triggerEnded();
      for (const node of calmVoice.nodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      expect(ctx.violations).toEqual([]);
      audio.dispose();
    }
  });

  it('rolls back all calm shield-break nodes cleanly on mid-voice fault and clamps filters below Nyquist at 3k/4.8k/8kHz', () => {
    // 1. Mid-voice fault rollback in calm mode (2nd chime throws)
    const faultCtx = new StrictMockAudioContext({ initialTimeSec: 3.0, sampleRate: 48000 });
    const faultAudio = new NightcodexAudio({
      createContext: () => faultCtx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(faultAudio.unlock()).toBe(true);
    const { ambienceGain } = faultCtx.getBusNodes();
    const duckEventsBefore = ambienceGain.gain.events.length;
    const nodesBefore = faultCtx.allNodes.length;

    faultCtx.failOscillatorAfter = 1;
    expect(faultAudio.playCue('shield-break', { element: 'water' })).toBe(false);
    expect(ambienceGain.gain.events.length).toBe(duckEventsBefore);
    for (const node of faultCtx.allNodes.slice(nodesBefore)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    expect(faultCtx.violations).toEqual([]);
    faultAudio.dispose();

    // 2. Low sample rates: Nyquist clamp <= sampleRate * 0.45 on every filter write in calm mode
    for (const sampleRate of [3000, 4800, 8000] as const) {
      const nyqCap = sampleRate * 0.45;
      const ctx = new StrictMockAudioContext({ initialTimeSec: 1.0, sampleRate });
      const audio = new NightcodexAudio({
        createContext: () => ctx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(audio.unlock()).toBe(true);
      const voice = captureVoice(ctx, () =>
        audio.playCue('shield-break', { element: 'metal' }),
      );
      expect(voice.played).toBe(true);
      expect(voice.oscs).toHaveLength(3);
      for (const f of voice.filters) {
        for (const hz of f.frequency.writtenValues) {
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyqCap + 1e-6);
        }
      }
      expect(ctx.violations).toEqual([]);
      audio.dispose();
    }
  });
});
