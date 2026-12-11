import { describe, expect, it } from 'vitest';
import { NightcodexAudio, PENTATONIC_D_HZ } from '../src/audio/synth';
import {
  buildElementalCombatVoice,
  type ElementalCombatSfxParams,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const BURST_DETUNE_SLOTS: readonly number[] = [1.0, 1.014, 0.986, 1.021, 0.979];
const MAX_ELEMENTAL_VOICE_PEAK_CAP = 0.296;
const AOE_MICRO_DETUNE_SCALE = 0.35;
const AOE_MICRO_DETUNE_CAP = 0.007;

interface ParamEvent {
  readonly kind: 'set' | 'lin' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public value: number;
  public readonly events: ParamEvent[] = [];

  constructor(defaultValue: number) {
    this.value = defaultValue;
  }

  public setValueAtTime(value: number, time: number): this {
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): this {
    this.events.push({ kind: 'lin', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`Invalid exponentialRampToValueAtTime value: ${value}`);
    }
    this.events.push({ kind: 'exp', value, time });
    return this;
  }

  public cancelScheduledValues(time: number): this {
    const kept = this.events.filter((ev) => ev.time < time);
    this.events.length = 0;
    this.events.push(...kept);
    return this;
  }

  public cancelAndHoldAtTime(time: number): this {
    const held = this.evaluateAt(time);
    this.cancelScheduledValues(time);
    this.events.push({ kind: 'set', value: held, time });
    return this;
  }

  public evaluateAt(time: number): number {
    let val = this.value;
    let lastTime = 0;
    for (const ev of this.events) {
      if (time < ev.time) {
        const dt = ev.time - lastTime;
        if (ev.kind === 'lin') {
          if (dt <= 0) return ev.value;
          const frac = Math.max(0, Math.min(1, (time - lastTime) / dt));
          return val + (ev.value - val) * frac;
        }
        if (ev.kind === 'exp') {
          if (dt <= 0) return ev.value;
          const frac = Math.max(0, Math.min(1, (time - lastTime) / dt));
          if (val <= 0 || ev.value <= 0) return ev.value;
          return val * Math.pow(ev.value / val, frac);
        }
        return val;
      }
      val = ev.value;
      lastTime = ev.time;
    }
    return val;
  }
}

class MockNode {
  public readonly connections: MockNode[] = [];

  public connect(dest: MockNode): MockNode {
    this.connections.push(dest);
    return dest;
  }

  public disconnect(): void {
    // no-op for graph recording
  }
}

class MockGain extends MockNode {
  public readonly gain = new MockAudioParam(1);
}

class MockFilter extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam(350);
  public readonly Q = new MockAudioParam(1);
}

class MockCompressor extends MockNode {
  public readonly threshold = new MockAudioParam(-24);
  public readonly knee = new MockAudioParam(30);
  public readonly ratio = new MockAudioParam(12);
  public readonly attack = new MockAudioParam(0.003);
  public readonly release = new MockAudioParam(0.25);
}

class MockOscillator extends MockNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when?: number): void {
    this.stopTime = when ?? this.startTime ?? 0;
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
    const data = this.channels[channel];
    if (data === undefined) {
      throw new RangeError(`Channel ${channel} out of bounds`);
    }
    return data;
  }
}

class MockBufferSource extends MockNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;

  public start(when = 0, _offset = 0, duration?: number): void {
    this.startTime = when;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    this.stopTime = when ?? this.startTime ?? 0;
  }
}

type MockSource = MockOscillator | MockBufferSource;

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockNode();

  public readonly gains: MockGain[] = [];
  public readonly compressors: MockCompressor[] = [];
  public readonly filters: MockFilter[] = [];
  public readonly oscillators: MockOscillator[] = [];
  public readonly bufferSources: MockBufferSource[] = [];

  constructor(options?: { readonly initialTimeSec?: number; readonly sampleRate?: number }) {
    this.currentTime = options?.initialTimeSec ?? 2.0;
    this.sampleRate = options?.sampleRate ?? 44100;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): MockGain {
    const node = new MockGain();
    this.gains.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockCompressor {
    const node = new MockCompressor();
    this.compressors.push(node);
    return node;
  }

  public createBiquadFilter(): MockFilter {
    const node = new MockFilter();
    this.filters.push(node);
    return node;
  }

  public createOscillator(): MockOscillator {
    const node = new MockOscillator();
    this.oscillators.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public createBufferSource(): MockBufferSource {
    const node = new MockBufferSource();
    this.bufferSources.push(node);
    return node;
  }

  public getSfxGain(): MockGain {
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterGain = requireDefined(
      this.gains.find((g) => g.connections.includes(compressor)),
      'masterGain',
    );
    const feeders = this.gains.filter((g) => g !== masterGain && g.connections.includes(masterGain));
    return requireDefined(feeders[0], 'sfxGain');
  }
}

interface VoiceCapture {
  readonly oscs: readonly MockOscillator[];
  readonly bufs: readonly MockBufferSource[];
  readonly sources: readonly MockSource[];
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function captureDirectVoice(
  mockCtx: MockAudioContext,
  dest: MockGain,
  params: ElementalCombatSfxParams,
  options?: {
    readonly startTimeSec?: number;
    readonly gainScale?: number;
    readonly pitchDetuneRatio?: number;
    readonly withBuffers?: boolean;
  },
): VoiceCapture {
  const oscStart = mockCtx.oscillators.length;
  const bufStart = mockCtx.bufferSources.length;
  const white =
    options?.withBuffers === true
      ? (mockCtx.createBuffer(1, Math.floor(mockCtx.sampleRate * 1.5), mockCtx.sampleRate) as unknown as AudioBuffer)
      : null;
  const pink =
    options?.withBuffers === true
      ? (mockCtx.createBuffer(1, Math.floor(mockCtx.sampleRate * 1.5), mockCtx.sampleRate) as unknown as AudioBuffer)
      : null;

  buildElementalCombatVoice({
    ctx: mockCtx.asAudioContext(),
    dest: dest as unknown as GainNode,
    startTimeSec: options?.startTimeSec ?? 1.0,
    whiteNoiseBuffer: white,
    pinkNoiseBuffer: pink,
    rng: () => 0.5,
    sources: [],
    nodes: [],
    params,
    ...(options?.gainScale !== undefined ? { gainScale: options.gainScale } : {}),
    ...(options?.pitchDetuneRatio !== undefined
      ? { pitchDetuneRatio: options.pitchDetuneRatio }
      : {}),
  });

  const oscs = mockCtx.oscillators.slice(oscStart);
  const bufs = mockCtx.bufferSources.slice(bufStart);
  return { oscs, bufs, sources: [...oscs, ...bufs] };
}

function primaryOscStartFreq(capture: VoiceCapture, label: string): number {
  const osc = requireDefined(capture.oscs[0], `${label} primary osc`);
  const start = requireDefined(osc.startTime, `${label} primary osc startTime`);
  return osc.frequency.evaluateAt(start);
}

function collectGainChainsToTarget(source: MockNode, target: MockNode): readonly (readonly MockGain[])[] {
  const chains: MockGain[][] = [];
  const walk = (node: MockNode, gains: MockGain[], visited: Set<MockNode>): void => {
    if (node === target) {
      chains.push([...gains]);
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    const nextGains = node instanceof MockGain ? [...gains, node] : gains;
    for (const next of node.connections) {
      walk(next, nextGains, visited);
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockNode>());
  return chains;
}

function measureSummedPeakIntoTarget(
  captures: readonly VoiceCapture[],
  target: MockNode,
): number {
  interface Branch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGain[];
  }
  const branches: Branch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const cap of captures) {
    for (const src of cap.sources) {
      const start = src.startTime ?? 0;
      const end =
        src instanceof MockBufferSource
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
  if (branches.length === 0 || !Number.isFinite(minStart)) {
    return 0;
  }
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }
  let peak = 0;
  for (const t of sampleTimes) {
    let sum = 0;
    for (const br of branches) {
      if (t < br.start || t > br.end) continue;
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      sum += prod;
    }
    if (sum > peak) {
      peak = sum;
    }
  }
  return peak;
}

function expectedAoeMicroDetune(baseRatio: number): number {
  const offset = Math.max(
    -AOE_MICRO_DETUNE_CAP,
    Math.min(AOE_MICRO_DETUNE_CAP, (baseRatio - 1) * AOE_MICRO_DETUNE_SCALE),
  );
  return 1 + offset;
}

describe('[R38-5][P1] Multi-hit AoE bounded micro-detune preserves phase-unlocking & ascending cadence', () => {
  it('breaks coherent phase-locking across 3 concurrent AoE targets on wave 0, wave 1, and wave 2 for all 5 elements via NightcodexAudio', () => {
    const waveDelays = [0, 0.2, 0.4] as const;

    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialTimeSec: 2.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const waveFreqs: number[][] = [];
      const allCaptures: VoiceCapture[] = [];

      for (let waveIdx = 0; waveIdx < 3; waveIdx++) {
        const delaySec = requireDefined(waveDelays[waveIdx], `wave ${waveIdx} delay`);
        const freqsInWave: number[] = [];

        for (let targetIdx = 0; targetIdx < 3; targetIdx++) {
          const oscStart = mockCtx.oscillators.length;
          const bufStart = mockCtx.bufferSources.length;
          const played = audio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            multiHitIndex: waveIdx,
            multiHitTotal: 3,
            delaySec,
          });
          expect(played, `${element} wave=${waveIdx} target=${targetIdx}`).toBe(true);

          const oscs = mockCtx.oscillators.slice(oscStart);
          const bufs = mockCtx.bufferSources.slice(bufStart);
          const cap: VoiceCapture = { oscs, bufs, sources: [...oscs, ...bufs] };
          allCaptures.push(cap);
          freqsInWave.push(primaryOscStartFreq(cap, `${element}:w${waveIdx}:t${targetIdx}`));
        }

        const f0 = requireDefined(freqsInWave[0], `${element} w${waveIdx} f0`);
        const f1 = requireDefined(freqsInWave[1], `${element} w${waveIdx} f1`);
        const f2 = requireDefined(freqsInWave[2], `${element} w${waveIdx} f2`);

        // All 3 concurrent targets on EVERY wave (including follow-up waves 1 & 2) MUST be distinct!
        expect(f1, `${element} w${waveIdx}: target 1 detuned above target 0`).toBeGreaterThan(
          f0 * 1.004,
        );
        expect(f2, `${element} w${waveIdx}: target 2 detuned below target 0`).toBeLessThan(
          f0 * 0.996,
        );
        expect(Math.abs(f1 - f0) / f0, `${element} w${waveIdx}: f1-f0 spread`).toBeGreaterThan(
          0.004,
        );
        expect(Math.abs(f2 - f0) / f0, `${element} w${waveIdx}: f2-f0 spread`).toBeGreaterThan(
          0.004,
        );
        expect(Math.abs(f1 - f2) / f0, `${element} w${waveIdx}: f1-f2 spread`).toBeGreaterThan(
          0.008,
        );

        waveFreqs.push(freqsInWave);
      }

      // Strictly ascending wave bands across all targets: max(wave k) < min(wave k+1)
      const w0 = requireDefined(waveFreqs[0], 'w0');
      const w1 = requireDefined(waveFreqs[1], 'w1');
      const w2 = requireDefined(waveFreqs[2], 'w2');
      expect(Math.max(...w0), `${element} max(w0) < min(w1)`).toBeLessThan(Math.min(...w1));
      expect(Math.max(...w1), `${element} max(w1) < min(w2)`).toBeLessThan(Math.min(...w2));

      // End-to-end 3x3 AoE burst peak entering sfxGain stays cleanly bounded < 0.75
      const busPeak = measureSummedPeakIntoTarget(allCaptures, mockCtx.getSfxGain());
      expect(busPeak, `${element} 3x3 AoE summed peak`).toBeLessThan(0.75);

      audio.dispose();
    }
  });

  it('detunes 2 simultaneous normal-priority AoE targets on follow-up waves without collapsing pitch', () => {
    const waveDelays = [0, 0.2, 0.4] as const;

    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialTimeSec: 3.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const waveFreqs: number[][] = [];
      for (let waveIdx = 0; waveIdx < 3; waveIdx++) {
        const delaySec = requireDefined(waveDelays[waveIdx], `delay ${waveIdx}`);
        const freqsInWave: number[] = [];
        for (let targetIdx = 0; targetIdx < 2; targetIdx++) {
          const oscStart = mockCtx.oscillators.length;
          const played = audio.playElementalCombatSfx({
            element,
            tier: 'light',
            relation: 'neutral',
            isCrit: false,
            isAoe: true,
            multiHitIndex: waveIdx,
            multiHitTotal: 3,
            delaySec,
          });
          expect(played, `${element} normal w${waveIdx} t${targetIdx}`).toBe(true);
          const oscs = mockCtx.oscillators.slice(oscStart);
          freqsInWave.push(
            primaryOscStartFreq({ oscs, bufs: [], sources: oscs }, `${element}:n:w${waveIdx}:t${targetIdx}`),
          );
        }

        const f0 = requireDefined(freqsInWave[0], 'f0');
        const f1 = requireDefined(freqsInWave[1], 'f1');
        expect(f1, `${element} normal w${waveIdx} target 1 > target 0`).toBeGreaterThan(f0 * 1.004);
        waveFreqs.push(freqsInWave);
      }

      expect(Math.max(...requireDefined(waveFreqs[0], 'w0'))).toBeLessThan(
        Math.min(...requireDefined(waveFreqs[1], 'w1')),
      );
      expect(Math.max(...requireDefined(waveFreqs[1], 'w1'))).toBeLessThan(
        Math.min(...requireDefined(waveFreqs[2], 'w2')),
      );

      audio.dispose();
    }
  });

  it('maps all 5 CombatBurstLimiter detune slots to 5 distinct bounded micro-detunes per wave with strictly disjoint ascending wave bands (idx 0..3 + clamp at 4)', () => {
    const mockCtx = new MockAudioContext({ initialTimeSec: 1.0 });
    const dest = mockCtx.createGain();
    dest.connect(mockCtx.destination);

    const expectedWaveMults = [1.0, 1.022, 1.044, 1.066, 1.066] as const;
    const waveMinMax: { readonly min: number; readonly max: number }[] = [];

    for (let idx = 0; idx < expectedWaveMults.length; idx++) {
      const waveMult = requireDefined(expectedWaveMults[idx], `waveMult ${idx}`);
      const slotFreqs: number[] = [];

      for (const baseDetune of BURST_DETUNE_SLOTS) {
        const cap = captureDirectVoice(
          mockCtx,
          dest,
          {
            element: 'metal',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            multiHitIndex: idx,
            multiHitTotal: 5,
          },
          { pitchDetuneRatio: baseDetune },
        );

        const expectedRatio = waveMult * expectedAoeMicroDetune(baseDetune);
        const primaryFreq = primaryOscStartFreq(cap, `metal:idx=${idx}:det=${baseDetune}`);
        expect(primaryFreq).toBeCloseTo(PENTATONIC_D_HZ.D5 * expectedRatio, 4);

        // Verify overtones & crit oscillators also follow the exact same ratio (no harmonic drift)
        expect(cap.oscs.length).toBeGreaterThanOrEqual(4);
        const overtone1 = requireDefined(cap.oscs[1], 'metal overtone 1');
        expect(overtone1.frequency.evaluateAt(1.0)).toBeCloseTo(
          PENTATONIC_D_HZ.D5 * 2.42 * expectedRatio,
          3,
        );

        slotFreqs.push(primaryFreq);
      }

      // All 5 detune slots must yield 5 strictly distinct frequencies on every wave
      const uniqueRounded = new Set(slotFreqs.map((f) => Number(f.toFixed(3))));
      expect(uniqueRounded.size, `idx=${idx} must preserve all 5 distinct detune slots`).toBe(5);

      waveMinMax.push({ min: Math.min(...slotFreqs), max: Math.max(...slotFreqs) });
    }

    // Strictly ascending disjoint bands across waves 0 -> 1 -> 2 -> 3
    expect(waveMinMax[0]!.max).toBeLessThan(waveMinMax[1]!.min);
    expect(waveMinMax[1]!.max).toBeLessThan(waveMinMax[2]!.min);
    expect(waveMinMax[2]!.max).toBeLessThan(waveMinMax[3]!.min);
    // idx=4 clamps cleanly to idx=3
    expect(waveMinMax[4]!.min).toBeCloseTo(waveMinMax[3]!.min, 6);
    expect(waveMinMax[4]!.max).toBeCloseTo(waveMinMax[3]!.max, 6);
  });

  it('preserves exact single-target multi-hit cadence (isAoe false/omitted) and exact single-hit AoE burst detune (multiHitTotal <= 1)', () => {
    const mockCtx = new MockAudioContext({ initialTimeSec: 1.0 });
    const dest = mockCtx.createGain();
    dest.connect(mockCtx.destination);

    // 1. Single-target multi-hit follow-ups ignore burst jitter to keep exact 1.022 / 1.044 / 1.066 cadence
    for (const isAoeFlag of [undefined, false] as const) {
      for (const idx of [1, 2, 3] as const) {
        const expectedMult = 1 + idx * 0.022;
        for (const baseDetune of BURST_DETUNE_SLOTS) {
          const cap = captureDirectVoice(
            mockCtx,
            dest,
            {
              element: 'metal',
              tier: 'light',
              relation: 'neutral',
              multiHitIndex: idx,
              multiHitTotal: 4,
              ...(isAoeFlag !== undefined ? { isAoe: isAoeFlag } : {}),
            },
            { pitchDetuneRatio: baseDetune },
          );
          expect(primaryOscStartFreq(cap, `st:idx=${idx}:det=${baseDetune}`)).toBeCloseTo(
            PENTATONIC_D_HZ.D5 * expectedMult,
            5,
          );
        }
      }
    }

    // 2. Single-hit AoE (multiHitTotal omitted or <= 1) preserves full CombatBurstLimiter detune
    for (const total of [undefined, 1, 0] as const) {
      for (const baseDetune of BURST_DETUNE_SLOTS) {
        const cap = captureDirectVoice(
          mockCtx,
          dest,
          {
            element: 'metal',
            tier: 'light',
            relation: 'neutral',
            isAoe: true,
            multiHitIndex: 2,
            ...(total !== undefined ? { multiHitTotal: total } : {}),
          },
          { pitchDetuneRatio: baseDetune },
        );
        expect(primaryOscStartFreq(cap, `single-aoe:tot=${String(total)}:det=${baseDetune}`)).toBeCloseTo(
          PENTATONIC_D_HZ.D5 * baseDetune,
          5,
        );
      }
    }
  });

  it('safely handles non-finite, zero, negative, and extreme pitchDetuneRatio / multiHitIndex inputs and enforces Nyquist ceiling', () => {
    for (const sampleRate of [44100, 8000, 4000] as const) {
      const mockCtx = new MockAudioContext({ initialTimeSec: 1.0, sampleRate });
      const dest = mockCtx.createGain();
      dest.connect(mockCtx.destination);
      const nyquistCap = Math.min(18000, sampleRate * 0.45);

      const fallbackInputs: readonly (number | undefined)[] = [
        undefined,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -2.5,
        0,
      ];

      for (const badRatio of fallbackInputs) {
        const cap = captureDirectVoice(
          mockCtx,
          dest,
          {
            element: 'metal',
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            multiHitIndex: 2,
            multiHitTotal: 3,
          },
          { pitchDetuneRatio: badRatio },
        );
        const expectedPrimary = Math.min(nyquistCap, PENTATONIC_D_HZ.D5 * 1.044);
        expect(primaryOscStartFreq(cap, `bad:${String(badRatio)}@${sampleRate}`)).toBeCloseTo(
          expectedPrimary,
          4,
        );
        for (const osc of cap.oscs) {
          const f = osc.frequency.evaluateAt(osc.startTime ?? 1.0);
          expect(Number.isFinite(f)).toBe(true);
          expect(f).toBeGreaterThan(0);
          expect(f).toBeLessThanOrEqual(nyquistCap + 1e-6);
        }
      }

      // Extreme low/high positive ratios clamp cleanly to ±0.7% around multiHitPitchMult (clamped at idx=3)
      const lowCap = captureDirectVoice(
        mockCtx,
        dest,
        {
          element: 'metal',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          isAoe: true,
          multiHitIndex: 99,
          multiHitTotal: 5,
        },
        { pitchDetuneRatio: 0.5 },
      );
      expect(primaryOscStartFreq(lowCap, `extreme-low@${sampleRate}`)).toBeCloseTo(
        Math.min(nyquistCap, PENTATONIC_D_HZ.D5 * 1.066 * (1 - AOE_MICRO_DETUNE_CAP)),
        4,
      );

      const highCap = captureDirectVoice(
        mockCtx,
        dest,
        {
          element: 'metal',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          isAoe: true,
          multiHitIndex: 99,
          multiHitTotal: 5,
        },
        { pitchDetuneRatio: 1e6 },
      );
      expect(primaryOscStartFreq(highCap, `extreme-high@${sampleRate}`)).toBeCloseTo(
        Math.min(nyquistCap, PENTATONIC_D_HZ.D5 * 1.066 * (1 + AOE_MICRO_DETUNE_CAP)),
        4,
      );
      for (const osc of highCap.oscs) {
        const f = osc.frequency.evaluateAt(osc.startTime ?? 1.0);
        expect(Number.isFinite(f)).toBe(true);
        expect(f).toBeGreaterThan(0);
        expect(f).toBeLessThanOrEqual(nyquistCap + 1e-6);
      }

      // Non-finite / negative multiHitIndex never yields NaN or invalid frequencies
      for (const badIdx of [Number.NaN, Number.POSITIVE_INFINITY, -3] as const) {
        const cap = captureDirectVoice(
          mockCtx,
          dest,
          {
            element: 'metal',
            tier: 'light',
            relation: 'neutral',
            isAoe: true,
            multiHitIndex: badIdx,
            multiHitTotal: 3,
          },
          { pitchDetuneRatio: 1.014 },
        );
        expect(primaryOscStartFreq(cap, `badIdx:${String(badIdx)}@${sampleRate}`)).toBeCloseTo(
          Math.min(nyquistCap, PENTATONIC_D_HZ.D5 * expectedAoeMicroDetune(1.014)),
          4,
        );
      }
    }
  });

  it('keeps single-voice peak headroom invariant (<= MAX_ELEMENTAL_VOICE_PEAK_CAP 0.296) across all 5 elements, waves, shield flags, and detune slots', () => {
    for (const element of ALL_ELEMENTS) {
      const mockCtx = new MockAudioContext({ initialTimeSec: 1.0 });
      const dest = mockCtx.createGain();
      dest.connect(mockCtx.destination);

      for (const multiHitIndex of [0, 1, 2] as const) {
        for (const extra of [{}, { piercesShield: true as const }, { shieldAbsorbed: true as const }]) {
          const baseParams: ElementalCombatSfxParams = {
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            isAoe: true,
            multiHitIndex,
            multiHitTotal: 3,
            ...extra,
          };

          const unityCap = captureDirectVoice(mockCtx, dest, baseParams, {
            pitchDetuneRatio: 1.0,
            withBuffers: true,
          });
          const unityPeak = measureSummedPeakIntoTarget([unityCap], dest);
          expect(unityPeak, `${element} idx=${multiHitIndex} unity peak cap`).toBeLessThanOrEqual(
            MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6,
          );

          for (const baseDetune of BURST_DETUNE_SLOTS) {
            const detCap = captureDirectVoice(mockCtx, dest, baseParams, {
              pitchDetuneRatio: baseDetune,
              withBuffers: true,
            });
            const detPeak = measureSummedPeakIntoTarget([detCap], dest);
            expect(detPeak, `${element} idx=${multiHitIndex} det=${baseDetune} peak cap`).toBeLessThanOrEqual(
              MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6,
            );
            expect(detPeak, `${element} idx=${multiHitIndex} det=${baseDetune} headroom invariance`).toBeCloseTo(
              unityPeak,
              6,
            );
          }
        }
      }
    }
  });
});
