import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import {
  buildElementalCombatVoice,
  type CombatAudioRelation,
  type CombatAudioTier,
  type ElementalCombatSfxParams,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
const ALL_RELATIONS: readonly CombatAudioRelation[] = ['disadvantage', 'neutral', 'advantage'];
const MAX_ELEMENTAL_VOICE_PEAK_CAP = 0.296;
const CALM_COMBAT_GAIN_SCALE = 0.78;

interface ParamEvent {
  readonly kind: 'set' | 'lin' | 'exp';
  readonly value: number;
  readonly time: number;
}

class EnvelopeAudioParam {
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

  public peakScheduledValue(): number {
    let maxVal = 0;
    for (const ev of this.events) {
      if (ev.value > maxVal) {
        maxVal = ev.value;
      }
    }
    return maxVal;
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
  public readonly gain = new EnvelopeAudioParam(1);
}

class MockFilter extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new EnvelopeAudioParam(350);
  public readonly Q = new EnvelopeAudioParam(1);
}

class MockCompressor extends MockNode {
  public readonly threshold = new EnvelopeAudioParam(-24);
  public readonly knee = new EnvelopeAudioParam(30);
  public readonly ratio = new EnvelopeAudioParam(12);
  public readonly attack = new EnvelopeAudioParam(0.003);
  public readonly release = new EnvelopeAudioParam(0.25);
}

class MockAudioBuf {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly data: Float32Array;

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.data = new Float32Array(length);
  }

  public getChannelData(_channel: number): Float32Array {
    return this.data;
  }
}

class MockSource extends MockNode {
  public startTime = 0;
  public endTime = 0;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
}

class MockOsc extends MockSource {
  public type: OscillatorType = 'sine';
  public readonly frequency = new EnvelopeAudioParam(440);

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when = 0): void {
    this.endTime = when;
  }
}

class MockBufSrc extends MockSource {
  public buffer: MockAudioBuf | null = null;
  public startOffset = 0;
  public startDuration = 0;

  public start(when = 0, offset = 0, duration?: number): void {
    this.startTime = when;
    this.startOffset = offset;
    const dur = duration ?? (this.buffer !== null ? Math.max(0, this.buffer.duration - offset) : 0);
    this.startDuration = dur;
    this.endTime = when + dur;
  }

  public stop(when = 0): void {
    this.endTime = Math.min(this.endTime || when, when);
  }
}

class EnvelopeAudioCtx {
  public state: AudioContextState = 'running';
  public currentTime = 1.0;
  public readonly sampleRate = 44100;
  public readonly destination = new MockNode();
  public readonly gains: MockGain[] = [];
  public readonly filters: MockFilter[] = [];
  public readonly sources: MockSource[] = [];
  public readonly oscs: MockOsc[] = [];
  public readonly bufSources: MockBufSrc[] = [];
  public readonly buffers: MockAudioBuf[] = [];
  public readonly compressors: MockCompressor[] = [];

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
    const g = new MockGain();
    this.gains.push(g);
    return g;
  }

  public createBiquadFilter(): MockFilter {
    const f = new MockFilter();
    this.filters.push(f);
    return f;
  }

  public createDynamicsCompressor(): MockCompressor {
    const c = new MockCompressor();
    this.compressors.push(c);
    return c;
  }

  public createOscillator(): MockOsc {
    const o = new MockOsc();
    this.sources.push(o);
    this.oscs.push(o);
    return o;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuf {
    const b = new MockAudioBuf(channels, length, sampleRate);
    this.buffers.push(b);
    return b;
  }

  public createBufferSource(): MockBufSrc {
    const b = new MockBufSrc();
    this.sources.push(b);
    this.bufSources.push(b);
    return b;
  }

  public getSfxGain(): MockGain {
    const compressor = this.compressors[0];
    if (!compressor) throw new Error('Expected compressor');
    const master = this.gains.find((g) => g.connections.includes(compressor));
    if (!master) throw new Error('Expected masterGain');
    const feeders = this.gains.filter((g) => g !== master && g.connections.includes(master));
    const sfx = feeders.find((g) => Math.abs(g.gain.evaluateAt(0) - 0.7) < 0.05);
    if (!sfx) throw new Error('Expected sfxGain');
    return sfx;
  }
}

function collectGainChains(source: MockNode, target: MockNode): MockGain[][] {
  const out: MockGain[][] = [];
  const walk = (node: MockNode, gains: MockGain[], visited: Set<MockNode>): void => {
    if (node === target) {
      out.push([...gains]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    const nextGains = node instanceof MockGain ? [...gains, node] : gains;
    for (const next of node.connections) {
      walk(next, nextGains, visited);
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockNode>());
  return out;
}

interface VoiceEnvelopeMetrics {
  /** Max true time-domain evaluated gain envelope sum at any t >= voiceStartSec. */
  readonly instantaneousPeak: number;
  /** Timestamp (relative to voiceStartSec) where instantaneousPeak occurs. */
  readonly instantaneousPeakOffsetSec: number;
  /** Max sum of peak gains across all branches whose envelope window is simultaneously active at t. */
  readonly envConcurrentPeakSum: number;
  /** Max sum of peak gains across all branches whose audio source is simultaneously live [start, end] at t. */
  readonly sourceConcurrentPeakSum: number;
  /** Unconditional sum of ALL scheduled layer peaks across the entire voice. */
  readonly allNodePeakSum: number;
  /** Largest single-branch scheduled peak gain (e.g. primary body partial). */
  readonly maxSingleBranchPeak: number;
}

function measureVoiceSources(
  sources: readonly MockSource[],
  target: MockNode,
  voiceStartSec: number,
): VoiceEnvelopeMetrics {
  interface Branch {
    readonly start: number;
    readonly end: number;
    readonly envStart: number;
    readonly envEnd: number;
    readonly gains: readonly MockGain[];
    readonly peak: number;
  }

  const branches: Branch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = voiceStartSec;
  let maxEnd = voiceStartSec + 0.16;

  for (const src of sources) {
    if (src.endTime <= src.startTime) continue;
    minStart = Math.min(minStart, src.startTime);
    maxEnd = Math.max(maxEnd, src.endTime);
    for (const gains of collectGainChains(src, target)) {
      const peak = gains.reduce((p, g) => p * g.gain.peakScheduledValue(), 1);
      let envStart = src.startTime;
      let envEnd = src.endTime;
      for (const g of gains) {
        if (g.gain.events.length > 0) {
          const firstT = g.gain.events[0]!.time;
          const lastT = g.gain.events[g.gain.events.length - 1]!.time;
          envStart = Math.max(envStart, firstT);
          envEnd = Math.min(envEnd, lastT);
        }
      }
      branches.push({ start: src.startTime, end: src.endTime, envStart, envEnd, gains, peak });
      sampleTimes.add(src.startTime);
      sampleTimes.add(src.endTime);
      for (const g of gains) {
        for (const ev of g.gain.events) {
          if (ev.time >= src.startTime - 1e-9 && ev.time <= src.endTime + 1e-9) {
            sampleTimes.add(ev.time);
          }
        }
      }
    }
  }

  // Dense 0.5ms grid across full voice lifetime (covering 0..160ms+ and all critical Fire crackle/onset windows)
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }
  // Explicit Fire critical timestamps: onset peak (+6ms) and every crackle onset/peak (+16, +17.5, +38, +39.5, +60, +61.5ms)
  for (const offset of [0, 0.002, 0.003, 0.004, 0.006, 0.016, 0.0175, 0.026, 0.038, 0.0395, 0.06, 0.0615, 0.077]) {
    sampleTimes.add(voiceStartSec + offset);
  }

  let instantaneousPeak = 0;
  let instantaneousPeakOffsetSec = 0;
  let envConcurrentPeakSum = 0;
  let sourceConcurrentPeakSum = 0;

  for (const t of sampleTimes) {
    let instSum = 0;
    let envPeakSum = 0;
    let srcPeakSum = 0;

    for (const br of branches) {
      if (t < br.start - 1e-9 || t > br.end + 1e-9) continue;
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      instSum += prod;
      srcPeakSum += br.peak;
      if (t >= br.envStart - 1e-9 && t <= br.envEnd + 1e-9) {
        envPeakSum += br.peak;
      }
    }

    if (instSum > instantaneousPeak) {
      instantaneousPeak = instSum;
      instantaneousPeakOffsetSec = t - voiceStartSec;
    }
    if (envPeakSum > envConcurrentPeakSum) {
      envConcurrentPeakSum = envPeakSum;
    }
    if (srcPeakSum > sourceConcurrentPeakSum) {
      sourceConcurrentPeakSum = srcPeakSum;
    }
  }

  const allNodePeakSum = branches.reduce((acc, br) => acc + br.peak, 0);
  const maxSingleBranchPeak = branches.reduce((acc, br) => Math.max(acc, br.peak), 0);

  return {
    instantaneousPeak,
    instantaneousPeakOffsetSec,
    envConcurrentPeakSum,
    sourceConcurrentPeakSum,
    allNodePeakSum,
    maxSingleBranchPeak,
  };
}

function measureDirectVoice(
  params: ElementalCombatSfxParams,
  options?: {
    readonly gainScale?: number;
    readonly reducedStimulus?: boolean;
    readonly whiteNull?: boolean;
    readonly pinkNull?: boolean;
  },
): {
  readonly metrics: VoiceEnvelopeMetrics;
  readonly ctx: EnvelopeAudioCtx;
  readonly white: MockAudioBuf;
  readonly pink: MockAudioBuf;
} {
  const ctx = new EnvelopeAudioCtx();
  const dest = ctx.createGain();
  dest.connect(ctx.destination);
  const white = ctx.createBuffer(1, 44100, 44100);
  const pink = ctx.createBuffer(1, 44100, 44100);
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];

  buildElementalCombatVoice({
    ctx: ctx.asAudioContext(),
    dest: dest as unknown as GainNode,
    startTimeSec: 1.0,
    whiteNoiseBuffer: options?.whiteNull ? null : (white as unknown as AudioBuffer),
    pinkNoiseBuffer: options?.pinkNull ? null : (pink as unknown as AudioBuffer),
    rng: () => 0.25,
    sources,
    nodes,
    params,
    gainScale: options?.gainScale ?? 1.0,
    reducedStimulus: options?.reducedStimulus ?? false,
  });

  return {
    metrics: measureVoiceSources(ctx.sources, dest, 1.0),
    ctx,
    white,
    pink,
  };
}

describe('[R34-F1][P1] buildFireVoice core layer peak budget <= 1.00x effectiveBasePeak and <= 0.296 * gainScale cap', () => {
  it('budgets Fire core layer weights strictly <= 1.00x effectiveBasePeak (eliminates 1.075x light and 1.135x heavy/ultimate oversubscription)', () => {
    // Direct core weight sum verification on un-stacked Fire voices:
    //   light neutral (basePeak = 0.118, no bloom/crit): previously 1.075x!
    //   heavy neutral (basePeak = 0.158, no bloom/crit): previously 1.135x!
    //   ultimate neutral (basePeak = 0.192, bloom = 0.021): core previously 1.135x!
    const fireLightNeu = measureDirectVoice({ element: 'fire', tier: 'light', relation: 'neutral' }).metrics;
    const fireHeavyNeu = measureDirectVoice({ element: 'fire', tier: 'heavy', relation: 'neutral' }).metrics;
    const fireUltNeu = measureDirectVoice({ element: 'fire', tier: 'ultimate', relation: 'neutral' }).metrics;

    expect(
      fireLightNeu.allNodePeakSum / 0.118,
      `fire/light/neutral core weight ratio (${(fireLightNeu.allNodePeakSum / 0.118).toFixed(4)}) must be <= 1.00`,
    ).toBeLessThanOrEqual(1.0 + 1e-6);
    expect(
      fireHeavyNeu.allNodePeakSum / 0.158,
      `fire/heavy/neutral core weight ratio (${(fireHeavyNeu.allNodePeakSum / 0.158).toFixed(4)}) must be <= 1.00`,
    ).toBeLessThanOrEqual(1.0 + 1e-6);
    expect(
      (fireUltNeu.allNodePeakSum - 0.021) / 0.192,
      `fire/ultimate/neutral core weight ratio (${((fireUltNeu.allNodePeakSum - 0.021) / 0.192).toFixed(4)}) must be <= 1.00`,
    ).toBeLessThanOrEqual(1.0 + 1e-6);
  });

  it('enforces MAX_ELEMENTAL_VOICE_PEAK_CAP (0.296 * gainScale) on Fire worst-case ultimate/heavy/light crit stacks across allNode, source-concurrent, envelope-concurrent, and instantaneous sums', () => {
    // Headline worst-case breaches that previously exceeded 0.296:
    //   - fire/ultimate/advantage/crit + piercesShield + isAoe: previously allNode=0.3213, srcConcurrent=0.3099!
    //   - fire/ultimate/advantage/crit + shieldAbsorbed + isAoe: previously allNode=0.3178, srcConcurrent=0.3074!
    //   - fire/ultimate/advantage/crit + isAoe: previously allNode=0.3134, srcConcurrent=0.3012!
    //   - fire/ultimate/advantage/crit + piercesShield (single): previously allNode=0.3003!
    //   - fire/light/advantage/crit + piercesShield + isAoe: previously allNode=0.3000!
    const headlineCases: ReadonlyArray<{ readonly label: string; readonly params: ElementalCombatSfxParams }> = [
      {
        label: 'fire/ultimate/advantage/crit/piercesShield/aoe',
        params: {
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          piercesShield: true,
          isAoe: true,
        },
      },
      {
        label: 'fire/ultimate/advantage/crit/shieldAbsorbed/aoe',
        params: {
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          shieldAbsorbed: true,
          isAoe: true,
        },
      },
      {
        label: 'fire/ultimate/advantage/crit/aoe',
        params: {
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          isAoe: true,
        },
      },
      {
        label: 'fire/ultimate/advantage/crit/piercesShield/single',
        params: {
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          piercesShield: true,
          isAoe: false,
        },
      },
      {
        label: 'fire/light/advantage/crit/piercesShield/aoe',
        params: {
          element: 'fire',
          tier: 'light',
          relation: 'advantage',
          isCrit: true,
          piercesShield: true,
          isAoe: true,
        },
      },
    ];

    for (const c of headlineCases) {
      for (const gainScale of [1.0, 0.78, 0.05] as const) {
        const cap = MAX_ELEMENTAL_VOICE_PEAK_CAP * gainScale + 1e-6;
        const m = measureDirectVoice(c.params, { gainScale }).metrics;
        expect(
          m.allNodePeakSum,
          `${c.label}/gs=${gainScale} allNodePeakSum (${m.allNodePeakSum.toFixed(5)}) must be <= ${cap.toFixed(5)}`,
        ).toBeLessThanOrEqual(cap);
        expect(
          m.sourceConcurrentPeakSum,
          `${c.label}/gs=${gainScale} sourceConcurrentPeakSum (${m.sourceConcurrentPeakSum.toFixed(5)}) must be <= ${cap.toFixed(5)}`,
        ).toBeLessThanOrEqual(cap);
        expect(
          m.envConcurrentPeakSum,
          `${c.label}/gs=${gainScale} envConcurrentPeakSum (${m.envConcurrentPeakSum.toFixed(5)}) must be <= ${cap.toFixed(5)}`,
        ).toBeLessThanOrEqual(cap);
        expect(
          m.instantaneousPeak,
          `${c.label}/gs=${gainScale} instantaneousPeak (${m.instantaneousPeak.toFixed(5)}) must be <= ${cap.toFixed(5)}`,
        ).toBeLessThanOrEqual(cap);
      }
    }
  });

  it('audits ALL 5 element voice builders across tiers, relations, crits, shield states, AoE, calm/full, multiHit, and gainScales so zero layers ever exceed 1.00x basePeak or 0.296 * gainScale', () => {
    // Verify core weight ratio <= 1.00x for ALL 5 elements across all 3 tiers
    for (const element of ALL_ELEMENTS) {
      const lightNeu = measureDirectVoice({ element, tier: 'light', relation: 'neutral' }).metrics;
      const heavyNeu = measureDirectVoice({ element, tier: 'heavy', relation: 'neutral' }).metrics;
      const ultNeu = measureDirectVoice({ element, tier: 'ultimate', relation: 'neutral' }).metrics;

      expect(
        lightNeu.allNodePeakSum / 0.118,
        `${element}/light/neutral core weight ratio <= 1.00`,
      ).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(
        heavyNeu.allNodePeakSum / 0.158,
        `${element}/heavy/neutral core weight ratio <= 1.00`,
      ).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(
        (ultNeu.allNodePeakSum - 0.021) / 0.192,
        `${element}/ultimate/neutral core weight ratio <= 1.00`,
      ).toBeLessThanOrEqual(1.0 + 1e-6);
    }

    const shieldStates: ReadonlyArray<Partial<ElementalCombatSfxParams>> = [
      {},
      { shieldAbsorbed: true },
      { piercesShield: true },
    ];

    // Full matrix across all 5 elements x 3 tiers x 3 relations x 2 crits x 3 shield states x 2 calm modes x 3 gainScales
    for (const gainScale of [1.0, 0.78, 0.45] as const) {
      const cap = MAX_ELEMENTAL_VOICE_PEAK_CAP * gainScale + 1e-6;
      for (const reducedStimulus of [false, true]) {
        for (const element of ALL_ELEMENTS) {
          for (const relation of ALL_RELATIONS) {
            for (const tier of ALL_TIERS) {
              for (const isCrit of [false, true]) {
                for (const shieldState of shieldStates) {
                  const tag = `${element}/${tier}/${relation}/crit=${isCrit}/${JSON.stringify(shieldState)}/calm=${reducedStimulus}/gs=${gainScale}`;
                  const single = measureDirectVoice(
                    { element, tier, relation, isCrit, ...shieldState, isAoe: false },
                    { gainScale, reducedStimulus },
                  ).metrics;
                  const aoe = measureDirectVoice(
                    { element, tier, relation, isCrit, ...shieldState, isAoe: true },
                    { gainScale, reducedStimulus },
                  ).metrics;

                  expect(single.allNodePeakSum, `${tag} single allNode <= cap`).toBeLessThanOrEqual(cap);
                  expect(single.sourceConcurrentPeakSum, `${tag} single srcConc <= cap`).toBeLessThanOrEqual(cap);
                  expect(single.envConcurrentPeakSum, `${tag} single envConc <= cap`).toBeLessThanOrEqual(cap);
                  expect(single.instantaneousPeak, `${tag} single inst <= cap`).toBeLessThanOrEqual(cap);

                  expect(aoe.allNodePeakSum, `${tag} aoe allNode <= cap`).toBeLessThanOrEqual(cap);
                  expect(aoe.sourceConcurrentPeakSum, `${tag} aoe srcConc <= cap`).toBeLessThanOrEqual(cap);
                  expect(aoe.envConcurrentPeakSum, `${tag} aoe envConc <= cap`).toBeLessThanOrEqual(cap);
                  expect(aoe.instantaneousPeak, `${tag} aoe inst <= cap`).toBeLessThanOrEqual(cap);

                  // Preserve strict Single <= AoE monotonicity across every metric
                  expect(single.allNodePeakSum, `${tag} single <= aoe allNode`).toBeLessThanOrEqual(
                    aoe.allNodePeakSum + 1e-6,
                  );
                  expect(single.instantaneousPeak, `${tag} single <= aoe inst`).toBeLessThanOrEqual(
                    aoe.instantaneousPeak + 1e-6,
                  );
                }
              }
            }
          }
        }
      }
    }

    // Multi-hit cadence hits (0/1/2 of 3) across all 5 elements stay strictly <= 0.296
    for (const element of ALL_ELEMENTS) {
      for (const multiHitIndex of [0, 1, 2]) {
        const mh = measureDirectVoice({
          element,
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          piercesShield: true,
          isAoe: true,
          multiHitIndex,
          multiHitTotal: 3,
        }).metrics;
        const tag = `${element}/multiHit[${multiHitIndex}/3]`;
        expect(mh.allNodePeakSum, `${tag} allNode <= cap`).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6);
        expect(mh.sourceConcurrentPeakSum, `${tag} srcConc <= cap`).toBeLessThanOrEqual(
          MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6,
        );
        expect(mh.instantaneousPeak, `${tag} inst <= cap`).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6);
      }
    }

    // End-to-end NightcodexAudio check in both full and calm (reducedStimulus) modes across all 5 elements
    for (const calm of [false, true]) {
      const ctx = new EnvelopeAudioCtx();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      audio.setReducedStimulus(calm);
      const sfxGain = ctx.getSfxGain();
      const expectedCap = MAX_ELEMENTAL_VOICE_PEAK_CAP * (calm ? CALM_COMBAT_GAIN_SCALE : 1.0) + 1e-6;

      for (const element of ALL_ELEMENTS) {
        for (const overlay of [
          { isAoe: false },
          { isAoe: true },
          { piercesShield: true, isAoe: true },
          { shieldAbsorbed: true, isAoe: true },
        ] as const) {
          ctx.currentTime += 0.6;
          const startT = ctx.currentTime;
          const before = ctx.sources.length;
          const played = audio.playElementalCombatSfx({
            element,
            tier: 'ultimate',
            relation: 'advantage',
            isCrit: true,
            ...overlay,
          });
          expect(played).toBe(true);
          const m = measureVoiceSources(ctx.sources.slice(before), sfxGain, startT);
          const tag = `NightcodexAudio calm=${calm} ${element} ${JSON.stringify(overlay)}`;
          expect(m.allNodePeakSum, `${tag} allNode <= cap`).toBeLessThanOrEqual(expectedCap);
          expect(m.sourceConcurrentPeakSum, `${tag} srcConc <= cap`).toBeLessThanOrEqual(expectedCap);
          expect(m.instantaneousPeak, `${tag} inst <= cap`).toBeLessThanOrEqual(expectedCap);
        }
      }

      audio.dispose();
    }
  });

  it('preserves Fire sizzling flame whoosh, hearth rumble, staggered 2/3 ember crackle character, and strict tier/relation/crit/Single<=AoE hierarchy', () => {
    // 1. Acoustic topology & audibility check on Fire light (2 pops) and Fire ultimate (3 pops)
    for (const tier of ['light', 'heavy', 'ultimate'] as const) {
      const expectedCrackles = tier === 'light' ? 2 : 3;
      const { ctx, white, pink, metrics } = measureDirectVoice({
        element: 'fire',
        tier,
        relation: 'neutral',
      });

      // Pink-noise surging flame whoosh (LP 220 -> 980 -> 260Hz, Q=1.4)
      const pinkBufs = ctx.bufSources.filter((b) => b.buffer === pink);
      expect(pinkBufs).toHaveLength(1);
      const flameLp = pinkBufs[0]!.connections.find((n): n is MockFilter => n instanceof MockFilter);
      expect(flameLp?.type).toBe('lowpass');
      expect(flameLp?.Q.value).toBeCloseTo(1.4, 4);
      expect(flameLp?.frequency.evaluateAt(1.0)).toBeCloseTo(220, 1);

      // Low hearth triangle rumble (145 -> 62Hz) remains the dominant core body
      expect(ctx.oscs.length).toBeGreaterThanOrEqual(1);
      const hearthOsc = ctx.oscs[0]!;
      expect(hearthOsc.type).toBe('triangle');
      expect(hearthOsc.frequency.evaluateAt(1.0)).toBeCloseTo(145, 1);

      // 2-3 staggered crisp white-noise ember crackle pops (BP 2600Hz+, Q=3.0, 22ms spacing)
      const crackleBufs = ctx.bufSources.filter((b) => b.buffer === white);
      expect(crackleBufs).toHaveLength(expectedCrackles);

      const cracklePeaks: number[] = [];
      for (let i = 0; i < expectedCrackles; i += 1) {
        const src = crackleBufs[i]!;
        expect(src.startTime).toBeCloseTo(1.016 + i * 0.022, 6);
        const bp = src.connections.find((n): n is MockFilter => n instanceof MockFilter);
        expect(bp?.type).toBe('bandpass');
        expect(bp?.Q.value).toBeCloseTo(3.0, 4);
        expect(bp?.frequency.evaluateAt(src.startTime)).toBeCloseTo(2600 * (1 + i * 0.06), 1);
        const gain = bp!.connections.find((n): n is MockGain => n instanceof MockGain);
        expect(gain).toBeDefined();
        const peak = gain!.gain.peakScheduledValue();
        // Clearly audible sizzling ember crackle pop (never muted or collapsed)
        expect(peak, `fire/${tier} crackle[${i}] peak must stay audible`).toBeGreaterThan(0.003);
        cracklePeaks.push(peak);
      }

      // Strictly descending pop cascade (pop0 > pop1 > pop2)
      for (let i = 1; i < cracklePeaks.length; i += 1) {
        expect(cracklePeaks[i]!, `fire/${tier} crackle[${i}] < crackle[${i - 1}]`).toBeLessThan(
          cracklePeaks[i - 1]!,
        );
      }

      expect(metrics.allNodePeakSum).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6);
    }

    // 2. Strict hierarchy ladders on Fire: light < heavy < ultimate & dis < neu < adv < neuCrit < advCrit
    for (const isAoe of [false, true]) {
      for (const relation of ALL_RELATIONS) {
        for (const isCrit of [false, true]) {
          const mLight = measureDirectVoice({ element: 'fire', tier: 'light', relation, isCrit, isAoe }).metrics;
          const mHeavy = measureDirectVoice({ element: 'fire', tier: 'heavy', relation, isCrit, isAoe }).metrics;
          const mUlt = measureDirectVoice({ element: 'fire', tier: 'ultimate', relation, isCrit, isAoe }).metrics;
          const tag = `fire/${relation}/crit=${isCrit}/aoe=${isAoe}`;

          expect(mLight.instantaneousPeak, `${tag} inst light < heavy`).toBeLessThan(mHeavy.instantaneousPeak);
          expect(mHeavy.instantaneousPeak, `${tag} inst heavy < ult`).toBeLessThan(mUlt.instantaneousPeak);
          expect(mLight.allNodePeakSum, `${tag} allNode light < heavy`).toBeLessThan(mHeavy.allNodePeakSum);
          expect(mHeavy.allNodePeakSum, `${tag} allNode heavy < ult`).toBeLessThan(mUlt.allNodePeakSum);
          expect(mLight.maxSingleBranchPeak, `${tag} maxNode light < heavy`).toBeLessThan(mHeavy.maxSingleBranchPeak);
          expect(mHeavy.maxSingleBranchPeak, `${tag} maxNode heavy < ult`).toBeLessThan(mUlt.maxSingleBranchPeak);
        }
      }

      for (const tier of ALL_TIERS) {
        const mDis = measureDirectVoice({ element: 'fire', tier, relation: 'disadvantage', isCrit: false, isAoe }).metrics;
        const mNeu = measureDirectVoice({ element: 'fire', tier, relation: 'neutral', isCrit: false, isAoe }).metrics;
        const mAdv = measureDirectVoice({ element: 'fire', tier, relation: 'advantage', isCrit: false, isAoe }).metrics;
        const mNeuCrit = measureDirectVoice({ element: 'fire', tier, relation: 'neutral', isCrit: true, isAoe }).metrics;
        const mAdvCrit = measureDirectVoice({ element: 'fire', tier, relation: 'advantage', isCrit: true, isAoe }).metrics;
        const tag = `fire/${tier}/aoe=${isAoe}`;

        expect(mDis.instantaneousPeak, `${tag} dis < neu`).toBeLessThan(mNeu.instantaneousPeak);
        expect(mNeu.instantaneousPeak, `${tag} neu < adv`).toBeLessThan(mAdv.instantaneousPeak);
        expect(mAdv.instantaneousPeak, `${tag} adv < neuCrit`).toBeLessThan(mNeuCrit.instantaneousPeak);
        expect(mNeuCrit.instantaneousPeak, `${tag} neuCrit < advCrit`).toBeLessThan(mAdvCrit.instantaneousPeak);
      }
    }

    // 3. Null-buffer graceful degradation on Fire ultimate + AoE
    const nullFire = measureDirectVoice(
      { element: 'fire', tier: 'ultimate', relation: 'advantage', isCrit: true, isAoe: true },
      { whiteNull: true, pinkNull: true },
    ).metrics;
    expect(nullFire.allNodePeakSum).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6);
    expect(nullFire.instantaneousPeak).toBeLessThanOrEqual(MAX_ELEMENTAL_VOICE_PEAK_CAP + 1e-6);
  });
});
