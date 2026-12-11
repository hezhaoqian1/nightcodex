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
const VOICE_PEAK_CAP = 0.296;
const HERO_ACCENT_HEADROOM = 0.34;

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

interface VoicePeakMetrics {
  readonly instantaneousPeak: number;
  readonly peakAt77ms: number;
  readonly concurrentPeakSum: number;
  readonly nominalPeakSum: number;
  readonly allNodePeakSum: number;
}

function measureVoiceSources(
  sources: readonly MockSource[],
  target: MockNode,
  voiceStartSec: number,
): VoicePeakMetrics {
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
  let maxEnd = voiceStartSec + 0.4;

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
      for (const g of gains) {
        for (const ev of g.gain.events) {
          if (ev.time >= src.startTime && ev.time <= src.endTime) {
            sampleTimes.add(ev.time);
          }
        }
      }
    }
  }

  // Fine 0.5ms grid across full voice lifetime (at least 0..400ms) + exact Earth rockfall timestamps
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.0005) {
    sampleTimes.add(t);
  }
  sampleTimes.add(voiceStartSec + 0.065);
  sampleTimes.add(voiceStartSec + 0.077);

  let instantaneousPeak = 0;
  let concurrentPeakSum = 0;

  for (const t of sampleTimes) {
    let instSum = 0;
    let concPeakSum = 0;
    for (const br of branches) {
      if (t < br.start - 1e-9 || t > br.end + 1e-9) continue;
      let prod = 1;
      for (const g of br.gains) {
        prod *= Math.max(0, g.gain.evaluateAt(t));
      }
      instSum += prod;
      if (t >= br.envStart - 1e-9 && t <= br.envEnd + 1e-9) {
        concPeakSum += br.peak;
      }
    }
    if (instSum > instantaneousPeak) instantaneousPeak = instSum;
    if (concPeakSum > concurrentPeakSum) concurrentPeakSum = concPeakSum;
  }

  let peakAt77ms = 0;
  const t77 = voiceStartSec + 0.077;
  for (const br of branches) {
    if (t77 < br.start - 1e-9 || t77 > br.end + 1e-9) continue;
    let prod = 1;
    for (const g of br.gains) {
      prod *= Math.max(0, g.gain.evaluateAt(t77));
    }
    peakAt77ms += prod;
  }

  const nominalPeakSum = branches.reduce(
    (acc, br) => (br.start >= voiceStartSec + 0.035 ? acc : acc + br.peak),
    0,
  );
  const allNodePeakSum = branches.reduce((acc, br) => acc + br.peak, 0);

  return {
    instantaneousPeak,
    peakAt77ms,
    concurrentPeakSum,
    nominalPeakSum,
    allNodePeakSum,
  };
}

function measureDirectVoice(
  params: ElementalCombatSfxParams,
  gainScale = 1.0,
): {
  readonly metrics: VoicePeakMetrics;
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
    whiteNoiseBuffer: white as unknown as AudioBuffer,
    pinkNoiseBuffer: pink as unknown as AudioBuffer,
    rng: () => 0.25,
    sources,
    nodes,
    params,
    gainScale,
  });

  return {
    metrics: measureVoiceSources(ctx.sources, dest, 1.0),
    ctx,
    white,
    pink,
  };
}

describe('[R32-3][P1] Unconditional MAX_ELEMENTAL_VOICE_PEAK_CAP & Earth +65ms rockfall headroom budgeting', () => {
  it('enforces MAX_ELEMENTAL_VOICE_PEAK_CAP (0.296 * gainScale) unconditionally and eliminates single-target vs AoE inversion across all 5 elements, tiers, relations, crits, and shield states', () => {
    // Explicit headline regression guard: single-target ultimate advantage crit vs AoE across all 5 elements
    for (const element of ALL_ELEMENTS) {
      const singleUlt = measureDirectVoice({
        element,
        tier: 'ultimate',
        relation: 'advantage',
        isCrit: true,
        isAoe: false,
      }).metrics;
      const aoeUlt = measureDirectVoice({
        element,
        tier: 'ultimate',
        relation: 'advantage',
        isCrit: true,
        isAoe: true,
      }).metrics;

      expect(
        singleUlt.nominalPeakSum,
        `${element} single ultimate advantage crit nominal must not bypass 0.296 cap`,
      ).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
      expect(
        singleUlt.nominalPeakSum,
        `${element} single ultimate crit nominal must not exceed AoE nominal`,
      ).toBeLessThanOrEqual(aoeUlt.nominalPeakSum + 1e-6);
      expect(
        singleUlt.instantaneousPeak,
        `${element} single ultimate crit inst peak must not exceed AoE inst peak`,
      ).toBeLessThanOrEqual(aoeUlt.instantaneousPeak + 1e-6);
    }

    const shieldStates: ReadonlyArray<Partial<ElementalCombatSfxParams>> = [
      {},
      { shieldAbsorbed: true },
      { piercesShield: true },
    ];

    for (const gainScale of [1.0, 0.78, 0.65] as const) {
      const cap = VOICE_PEAK_CAP * gainScale + 1e-6;
      const heroCap = HERO_ACCENT_HEADROOM * gainScale;

      for (const element of ALL_ELEMENTS) {
        for (const relation of ALL_RELATIONS) {
          for (const tier of ALL_TIERS) {
            for (const isCrit of [false, true]) {
              for (const shieldState of shieldStates) {
                const label = `${element}/${tier}/${relation}/crit=${isCrit}/${JSON.stringify(shieldState)}/gs=${gainScale}`;
                const single = measureDirectVoice(
                  { element, tier, relation, isCrit, ...shieldState, isAoe: false },
                  gainScale,
                ).metrics;
                const aoe = measureDirectVoice(
                  { element, tier, relation, isCrit, ...shieldState, isAoe: true },
                  gainScale,
                ).metrics;

                // 1. Unconditional cap <= 0.296 * gainScale on BOTH single-target and AoE
                expect(single.instantaneousPeak, `${label} single inst <= cap`).toBeLessThanOrEqual(cap);
                expect(single.nominalPeakSum, `${label} single nominal <= cap`).toBeLessThanOrEqual(cap);
                expect(single.concurrentPeakSum, `${label} single concurrent <= cap`).toBeLessThanOrEqual(cap);
                expect(aoe.instantaneousPeak, `${label} aoe inst <= cap`).toBeLessThanOrEqual(cap);
                expect(aoe.nominalPeakSum, `${label} aoe nominal <= cap`).toBeLessThanOrEqual(cap);
                expect(aoe.concurrentPeakSum, `${label} aoe concurrent <= cap`).toBeLessThanOrEqual(cap);

                // 2. All spawned nodes sum strictly below hero accent headroom (< 0.34 * gainScale)
                expect(single.allNodePeakSum, `${label} single allNodes < 0.34*gs`).toBeLessThan(heroCap);
                expect(aoe.allNodePeakSum, `${label} aoe allNodes < 0.34*gs`).toBeLessThan(heroCap);

                // 3. Single-target peak must NEVER exceed AoE peak (eliminates 0.324 > 0.296 & onset inversion)
                expect(
                  single.instantaneousPeak,
                  `${label} single inst (${single.instantaneousPeak.toFixed(4)}) must not exceed AoE inst (${aoe.instantaneousPeak.toFixed(4)})`,
                ).toBeLessThanOrEqual(aoe.instantaneousPeak + 1e-6);
                expect(
                  single.nominalPeakSum,
                  `${label} single nominal (${single.nominalPeakSum.toFixed(4)}) must not exceed AoE nominal (${aoe.nominalPeakSum.toFixed(4)})`,
                ).toBeLessThanOrEqual(aoe.nominalPeakSum + 1e-6);
                expect(
                  single.allNodePeakSum,
                  `${label} single allNodes (${single.allNodePeakSum.toFixed(4)}) must not exceed AoE allNodes (${aoe.allNodePeakSum.toFixed(4)})`,
                ).toBeLessThanOrEqual(aoe.allNodePeakSum + 1e-6);
              }
            }
          }
        }
      }
    }
  });

  it('budgets Earth ultimate +65ms rockfall cleanly within <= 0.296 * gainScale total/concurrent/time-sampled peak while preserving its unmistakable +65ms pink-noise rumble', () => {
    // Explicit headline regression guard: Earth ultimate advantage crit worst-case (previously 0.3778 > 0.34!)
    const worstEarth = measureDirectVoice({
      element: 'earth',
      tier: 'ultimate',
      relation: 'advantage',
      isCrit: true,
    }).metrics;
    expect(
      worstEarth.allNodePeakSum,
      'earth ultimate advantage crit all-node sum (incl +65ms rockfall) must stay < 0.34 hero headroom',
    ).toBeLessThan(HERO_ACCENT_HEADROOM);
    expect(
      worstEarth.concurrentPeakSum,
      'earth ultimate advantage crit concurrent peak sum must stay <= 0.296',
    ).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);

    const overlays: ReadonlyArray<Partial<ElementalCombatSfxParams>> = [
      {},
      { isAoe: true },
      { piercesShield: true },
      { shieldAbsorbed: true },
      { piercesShield: true, isAoe: true },
      { shieldAbsorbed: true, isAoe: true },
    ];

    for (const relation of ALL_RELATIONS) {
      for (const isCrit of [false, true]) {
        for (const overlay of overlays) {
          const label = `earth/ultimate/${relation}/crit=${isCrit}/${JSON.stringify(overlay)}`;
          const { metrics, ctx, pink } = measureDirectVoice({
            element: 'earth',
            tier: 'ultimate',
            relation,
            isCrit,
            ...overlay,
          });

          // Every Earth ultimate metric (including +65ms rockfall!) stays <= 0.296 and strictly < 0.34
          expect(metrics.instantaneousPeak, `${label} inst <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
          expect(metrics.peakAt77ms, `${label} +77ms rockfall envelope <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
          expect(metrics.concurrentPeakSum, `${label} concurrent peak sum <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
          expect(metrics.allNodePeakSum, `${label} all-node sum incl rockfall <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
          expect(metrics.allNodePeakSum, `${label} all-node sum < 0.34 hero headroom`).toBeLessThan(HERO_ACCENT_HEADROOM);

          // Preserves Earth's unmistakable +65ms delayed pink-noise rockfall rumble (LP 380*cutoff, Q=1.3)
          const rockBufs = ctx.bufSources.filter(
            (b) => b.buffer === pink && Math.abs(b.startTime - 1.065) < 1e-4,
          );
          expect(rockBufs, `${label} must emit +65ms pink-noise rockfall`).toHaveLength(1);
          const rockSrc = rockBufs[0]!;
          const rockLp = rockSrc.connections.find((n): n is MockFilter => n instanceof MockFilter);
          expect(rockLp, `${label} rockfall LP filter`).toBeDefined();
          expect(rockLp!.type).toBe('lowpass');
          expect(rockLp!.Q.value).toBeCloseTo(1.3, 4);
          const expectedCutoff = 380 * (relation === 'disadvantage' ? 0.72 : 1.0);
          expect(rockLp!.frequency.evaluateAt(1.065)).toBeCloseTo(expectedCutoff, 1);

          const rockGain = rockLp!.connections.find((n): n is MockGain => n instanceof MockGain);
          expect(rockGain, `${label} rockfall envelope gain`).toBeDefined();
          const rockPeak = rockGain!.gain.peakScheduledValue();
          // Clearly audible secondary rumble (never muted or zeroed out)
          expect(rockPeak, `${label} rockfall peak audible`).toBeGreaterThan(0.008);
          if (relation === 'advantage' && isCrit && Object.keys(overlay).length === 0) {
            expect(rockPeak, 'earth advantage ultimate crit rockfall peak >= 0.018').toBeGreaterThanOrEqual(0.018);
            expect(metrics.peakAt77ms, 'earth rockfall lifts +77ms rumble cleanly').toBeGreaterThan(0.04);
          }
        }
      }
    }
  });

  it('preserves strict light < heavy < ultimate and disadvantage < neutral < advantage < neutral-crit < advantage-crit ladders on BOTH single-target and AoE through NightcodexAudio', () => {
    for (const element of ALL_ELEMENTS) {
      const ctx = new EnvelopeAudioCtx();
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const sfxGain = ctx.getSfxGain();

      const sample = (
        tier: CombatAudioTier,
        relation: CombatAudioRelation,
        isCrit: boolean,
        isAoe: boolean,
      ): VoicePeakMetrics => {
        ctx.currentTime += 0.6;
        const startT = ctx.currentTime;
        const before = ctx.sources.length;
        const played = audio.playElementalCombatSfx({ element, tier, relation, isCrit, isAoe });
        expect(played).toBe(true);
        return measureVoiceSources(ctx.sources.slice(before), sfxGain, startT);
      };

      for (const isAoe of [false, true]) {
        // Tier ladder: light < heavy < ultimate <= 0.296
        for (const relation of ALL_RELATIONS) {
          for (const isCrit of [false, true]) {
            const pLight = sample('light', relation, isCrit, isAoe);
            const pHeavy = sample('heavy', relation, isCrit, isAoe);
            const pUlt = sample('ultimate', relation, isCrit, isAoe);
            const tag = `${element}/${relation}/crit=${isCrit}/aoe=${isAoe}`;
            expect(pLight.instantaneousPeak, `${tag}: light < heavy`).toBeLessThan(pHeavy.instantaneousPeak);
            expect(pHeavy.instantaneousPeak, `${tag}: heavy < ultimate`).toBeLessThan(pUlt.instantaneousPeak);
            expect(pUlt.instantaneousPeak, `${tag}: ult <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
            expect(pUlt.concurrentPeakSum, `${tag}: ult concurrent <= 0.296`).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
          }
        }

        // Relation + crit ladder: dis < neu < adv < neuCrit < advCrit
        for (const tier of ALL_TIERS) {
          const pDis = sample(tier, 'disadvantage', false, isAoe);
          const pNeu = sample(tier, 'neutral', false, isAoe);
          const pAdv = sample(tier, 'advantage', false, isAoe);
          const pNeuCrit = sample(tier, 'neutral', true, isAoe);
          const pAdvCrit = sample(tier, 'advantage', true, isAoe);
          const tag = `${element}/${tier}/aoe=${isAoe}`;
          expect(pDis.instantaneousPeak, `${tag}: dis < neu`).toBeLessThan(pNeu.instantaneousPeak);
          expect(pNeu.instantaneousPeak, `${tag}: neu < adv`).toBeLessThan(pAdv.instantaneousPeak);
          expect(pAdv.instantaneousPeak, `${tag}: adv < neuCrit`).toBeLessThan(pNeuCrit.instantaneousPeak);
          expect(pNeuCrit.instantaneousPeak, `${tag}: neuCrit < advCrit`).toBeLessThan(pAdvCrit.instantaneousPeak);
        }
      }

      // Single-target vs AoE direct check through NightcodexAudio on ultimate + advantage + crit
      const singleUltCrit = sample('ultimate', 'advantage', true, false);
      const aoeUltCrit = sample('ultimate', 'advantage', true, true);
      expect(
        singleUltCrit.instantaneousPeak,
        `${element} NightcodexAudio single ultimate crit must not exceed AoE`,
      ).toBeLessThanOrEqual(aoeUltCrit.instantaneousPeak + 1e-6);
      expect(
        singleUltCrit.nominalPeakSum,
        `${element} NightcodexAudio single nominal must not exceed AoE`,
      ).toBeLessThanOrEqual(aoeUltCrit.nominalPeakSum + 1e-6);

      audio.dispose();
    }

    // Null-buffer graceful degradation on Earth ultimate + AoE stays cleanly bounded with zero throws
    const nullCtx = new EnvelopeAudioCtx();
    const dest = nullCtx.createGain();
    dest.connect(nullCtx.destination);
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];
    expect(() =>
      buildElementalCombatVoice({
        ctx: nullCtx.asAudioContext(),
        dest: dest as unknown as GainNode,
        startTimeSec: 1.0,
        whiteNoiseBuffer: null,
        pinkNoiseBuffer: null,
        rng: () => 0.25,
        sources,
        nodes,
        params: {
          element: 'earth',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          isAoe: true,
        },
      }),
    ).not.toThrow();
    const nullMetrics = measureVoiceSources(nullCtx.sources, dest, 1.0);
    expect(nullMetrics.instantaneousPeak).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
    expect(nullMetrics.allNodePeakSum).toBeLessThanOrEqual(VOICE_PEAK_CAP + 1e-6);
  });
});
