import { describe, expect, it } from 'vitest';
import {
  buildElementalCombatVoice,
  buildLevelUpVoice,
  type CombatAudioRelation,
  type CombatAudioTier,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly CombatAudioTier[] = ['light', 'heavy', 'ultimate'];
const ALL_RELATIONS: readonly CombatAudioRelation[] = ['disadvantage', 'neutral', 'advantage'];

interface ParamEvent {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class TrackingAudioParam {
  public value: number;
  public readonly events: ParamEvent[] = [];

  constructor(initial: number) {
    this.value = initial;
  }

  public setValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid linearRampToValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid exponentialRampToValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    this.events.push({ kind: 'exp', value, time });
    return this;
  }

  public cancelScheduledValues(_time: number): this {
    return this;
  }
}

class TrackingNode {
  public readonly outputs: TrackingNode[] = [];

  public connect(dest: unknown): unknown {
    if (dest instanceof TrackingNode) {
      this.outputs.push(dest);
    }
    return dest;
  }

  public disconnect(): void {
    // no-op
  }
}

class TrackingGainNode extends TrackingNode {
  public readonly gain = new TrackingAudioParam(1);
}

class TrackingFilterNode extends TrackingNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new TrackingAudioParam(350);
  public readonly Q = new TrackingAudioParam(1);
}

class TrackingOscNode extends TrackingNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new TrackingAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when?: number): void {
    this.stopTime = when ?? null;
  }
}

class TrackingBufferSourceNode extends TrackingNode {
  public buffer: AudioBuffer | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | null = null;

  public start(when = 0, offset = 0, duration?: number): void {
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration ?? null;
  }

  public stop(_when?: number): void {
    // no-op
  }
}

function makeBuffer(duration: number, length: number): AudioBuffer {
  return {
    duration,
    length,
    sampleRate: 44100,
    numberOfChannels: 1,
  } as unknown as AudioBuffer;
}

function createHarness(
  white: AudioBuffer | null,
  pink: AudioBuffer | null,
  startTimeSec = 2.0,
  rngValue = 0.35,
) {
  const bufferSources: TrackingBufferSourceNode[] = [];
  const oscillators: TrackingOscNode[] = [];
  const filters: TrackingFilterNode[] = [];
  const gains: TrackingGainNode[] = [];
  const dest = new TrackingGainNode();
  const ctx = {
    currentTime: startTimeSec,
    sampleRate: 44100,
    state: 'running' as AudioContextState,
    createGain: () => {
      const g = new TrackingGainNode();
      gains.push(g);
      return g;
    },
    createBiquadFilter: () => {
      const f = new TrackingFilterNode();
      filters.push(f);
      return f;
    },
    createOscillator: () => {
      const osc = new TrackingOscNode();
      oscillators.push(osc);
      return osc;
    },
    createBufferSource: () => {
      const s = new TrackingBufferSourceNode();
      bufferSources.push(s);
      return s;
    },
  };
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  return {
    resources: {
      ctx: ctx as unknown as AudioContext,
      dest: dest as unknown as GainNode,
      startTimeSec,
      whiteNoiseBuffer: white,
      pinkNoiseBuffer: pink,
      rng: () => rngValue,
      sources,
      nodes,
    },
    bufferSources,
    oscillators,
    filters,
    gains,
  };
}

function assertStrictMonotonicParamEvents(events: readonly ParamEvent[], label: string): void {
  expect(events.length, `${label}: non-empty param events`).toBeGreaterThan(0);
  expect(events[0]!.kind, `${label}: first event must anchor with setValueAtTime`).toBe('set');
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1]!;
    const curr = events[i]!;
    expect(
      curr.kind === 'linear' || curr.kind === 'exp',
      `${label}: event[${i}] is ramp (${curr.kind})`,
    ).toBe(true);
    expect(
      curr.time,
      `${label}: ramp event[${i}] time ${curr.time} > prev time ${prev.time}`,
    ).toBeGreaterThan(prev.time);
  }
}

interface NoiseBranchNodes {
  readonly filters: readonly TrackingFilterNode[];
  readonly gain: TrackingGainNode;
}

/**
 * Walks a noise BufferSource's serial processing chain up to its branch envelope GainNode
 * (stopping before any shared post-gain master lowpass such as Metal masterLp, Wood woodLp, or LevelUp fanfareLp).
 */
function extractNoiseBranch(src: TrackingBufferSourceNode, label: string): NoiseBranchNodes {
  const filters: TrackingFilterNode[] = [];
  let current: TrackingNode = src;
  for (let depth = 0; depth < 8; depth += 1) {
    expect(current.outputs.length, `${label}: serial node output at depth=${depth}`).toBe(1);
    const next = current.outputs[0]!;
    if (next instanceof TrackingFilterNode) {
      filters.push(next);
      current = next;
      continue;
    }
    if (next instanceof TrackingGainNode) {
      return { filters, gain: next };
    }
    throw new Error(`${label}: unexpected node type in noise branch at depth=${depth}`);
  }
  throw new Error(`${label}: exceeded max noise branch depth without reaching GainNode`);
}

function assertAllNoiseBranchesStrictlyBounded(
  h: ReturnType<typeof createHarness>,
  label: string,
): void {
  expect(h.resources.sources.length, `${label}: tracked sources match created sources`).toBe(
    h.oscillators.length + h.bufferSources.length,
  );
  expect(h.resources.nodes.length, `${label}: tracked nodes match filters + gains`).toBe(
    h.filters.length + h.gains.length,
  );

  for (let idx = 0; idx < h.bufferSources.length; idx += 1) {
    const src = h.bufferSources[idx]!;
    const srcLabel = `${label}[src#${idx}]`;
    expect(src.buffer, `${srcLabel}: buffer attached`).not.toBeNull();
    expect(src.startTime, `${srcLabel}: startTime`).not.toBeNull();
    expect(src.startOffset, `${srcLabel}: startOffset`).not.toBeNull();
    expect(src.startDuration, `${srcLabel}: startDuration`).not.toBeNull();

    const buf = src.buffer!;
    const srcStart = src.startTime!;
    const srcOffset = src.startOffset!;
    const srcDuration = src.startDuration!;
    const srcEnd = srcStart + srcDuration;

    expect(srcOffset, `${srcLabel}: startOffset >= 0`).toBeGreaterThanOrEqual(0);
    expect(srcDuration, `${srcLabel}: startDuration >= 0.003`).toBeGreaterThanOrEqual(
      0.003 - 1e-9,
    );
    expect(
      srcOffset + srcDuration,
      `${srcLabel}: offset + duration <= buffer.duration`,
    ).toBeLessThanOrEqual(buf.duration + 1e-9);

    const branch = extractNoiseBranch(src, srcLabel);
    expect(branch.filters.length, `${srcLabel}: at least 1 noise filter`).toBeGreaterThanOrEqual(1);

    for (let fIdx = 0; fIdx < branch.filters.length; fIdx += 1) {
      const filter = branch.filters[fIdx]!;
      const fLabel = `${srcLabel}.filter[${fIdx}](${filter.type})`;
      assertStrictMonotonicParamEvents(filter.frequency.events, fLabel);
      for (const ev of filter.frequency.events) {
        expect(ev.time, `${fLabel}: event time >= srcStart`).toBeGreaterThanOrEqual(
          srcStart - 1e-9,
        );
        expect(
          ev.time,
          `${fLabel}: event time ${ev.time} <= srcEnd ${srcEnd}`,
        ).toBeLessThanOrEqual(srcEnd + 1e-9);
      }
    }

    const gainEvents = branch.gain.gain.events;
    assertStrictMonotonicParamEvents(gainEvents, `${srcLabel}.gain`);
    expect(gainEvents.length, `${srcLabel}.gain: exact 3-point set->linear->exp envelope`).toBe(3);
    expect(gainEvents[0]!.time, `${srcLabel}.gain: anchor at srcStart`).toBeCloseTo(srcStart, 9);
    expect(gainEvents[1]!.kind, `${srcLabel}.gain: attack ramp is linear`).toBe('linear');
    expect(gainEvents[2]!.kind, `${srcLabel}.gain: decay ramp is exp`).toBe('exp');
    expect(gainEvents[2]!.value, `${srcLabel}.gain: decays to -80 dB floor`).toBeLessThanOrEqual(
      0.0001 + 1e-9,
    );
    for (const ev of gainEvents) {
      expect(ev.time, `${srcLabel}.gain: event time >= srcStart`).toBeGreaterThanOrEqual(
        srcStart - 1e-9,
      );
      expect(
        ev.time,
        `${srcLabel}.gain: event time ${ev.time} <= srcEnd ${srcEnd}`,
      ).toBeLessThanOrEqual(srcEnd + 1e-9);
    }
  }
}

describe('[R31-4 Part 2][P1] elementSfx short noise buffer rejection (<3ms) & bounded envelope/sweep clamping', () => {
  it('skips sub-3ms buffers with 0 BufferSources and 0 orphan noise filters/gains across all 5 elements, AoE sweep, and buildLevelUpVoice', () => {
    const sub3msDurations = [0.0005, 0.001, 0.002, 0.0029, 0.002999];

    for (const element of ALL_ELEMENTS) {
      for (const isAoe of [false, true]) {
        const nullH = createHarness(null, null);
        buildElementalCombatVoice({
          ...nullH.resources,
          params: {
            element,
            tier: 'ultimate',
            relation: 'disadvantage',
            isCrit: true,
            isAoe,
          },
        });
        expect(nullH.bufferSources.length).toBe(0);

        for (const dur of sub3msDurations) {
          const tinyBuf = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));
          const h = createHarness(tinyBuf, tinyBuf);
          buildElementalCombatVoice({
            ...h.resources,
            params: {
              element,
              tier: 'ultimate',
              relation: 'disadvantage',
              isCrit: true,
              isAoe,
            },
          });

          const label = `${element} isAoe=${isAoe} dur=${dur}`;
          expect(h.bufferSources.length, `${label}: 0 BufferSources`).toBe(0);
          expect(h.oscillators.length, `${label}: exact oscillator count matches null baseline`).toBe(
            nullH.oscillators.length,
          );
          expect(h.filters.length, `${label}: 0 orphan noise filters`).toBe(nullH.filters.length);
          expect(h.gains.length, `${label}: 0 orphan noise gains`).toBe(nullH.gains.length);
          expect(h.resources.sources.length, `${label}: tracked sources match oscillators`).toBe(
            h.oscillators.length,
          );
          expect(h.resources.nodes.length, `${label}: tracked nodes match filters+gains`).toBe(
            h.filters.length + h.gains.length,
          );
        }
      }
    }

    // buildLevelUpVoice (normal + reducedStimulus)
    for (const reducedStimulus of [false, true]) {
      const nullLvlH = createHarness(null, null);
      buildLevelUpVoice(nullLvlH.resources, { reducedStimulus });
      expect(nullLvlH.bufferSources.length).toBe(0);

      for (const dur of sub3msDurations) {
        const tinyBuf = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));
        const lvlH = createHarness(tinyBuf, tinyBuf);
        buildLevelUpVoice(lvlH.resources, { reducedStimulus });

        const label = `levelUp calm=${reducedStimulus} dur=${dur}`;
        expect(lvlH.bufferSources.length, `${label}: 0 BufferSources`).toBe(0);
        expect(lvlH.oscillators.length, `${label}: exact oscillator count`).toBe(
          nullLvlH.oscillators.length,
        );
        expect(lvlH.filters.length, `${label}: 0 orphan strikeBp filters`).toBe(
          nullLvlH.filters.length,
        );
        expect(lvlH.gains.length, `${label}: 0 orphan strikeGain nodes`).toBe(nullLvlH.gains.length);
      }
    }
  });

  it('triggers secondary-buffer fallback or tonal sine fallback in appendAoeSweepLayer when primary or both buffers are <3ms', () => {
    const sub3msDurations = [0.0005, 0.001, 0.002, 0.0029];
    const longSecondary = makeBuffer(1.5, 66150);
    const shortSecondary = makeBuffer(0.005, 221);

    for (const dur of sub3msDurations) {
      const tooShort = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));

      // Metal AoE prefers white -> white <3ms falls back cleanly to usable pink (both long & tight 5ms)
      for (const secBuf of [longSecondary, shortSecondary]) {
        const metalH = createHarness(tooShort, secBuf);
        buildElementalCombatVoice({
          ...metalH.resources,
          params: { element: 'metal', tier: 'heavy', isAoe: true },
        });
        expect(
          metalH.bufferSources.length,
          `metal AoE white=${dur} pink=${secBuf.duration}: exactly 1 AoE fallback BufferSource`,
        ).toBe(1);
        expect(metalH.bufferSources[0]!.buffer).toBe(secBuf);
        assertAllNoiseBranchesStrictlyBounded(
          metalH,
          `metal AoE fallback white=${dur} pink=${secBuf.duration}`,
        );
      }

      // Earth AoE prefers pink -> pink <3ms falls back cleanly to usable white (both long & tight 5ms)
      for (const secBuf of [longSecondary, shortSecondary]) {
        const earthH = createHarness(secBuf, tooShort);
        buildElementalCombatVoice({
          ...earthH.resources,
          params: { element: 'earth', tier: 'heavy', isAoe: true },
        });
        expect(
          earthH.bufferSources.length,
          `earth AoE white=${secBuf.duration} pink=${dur}: exactly 1 AoE fallback BufferSource`,
        ).toBe(1);
        expect(earthH.bufferSources[0]!.buffer).toBe(secBuf);
        assertAllNoiseBranchesStrictlyBounded(
          earthH,
          `earth AoE fallback white=${secBuf.duration} pink=${dur}`,
        );
      }

      // Dual <3ms buffers on AoE -> tonal sine sweep fallback (+1 oscillator vs isAoe: false, 0 BufferSource)
      for (const element of ALL_ELEMENTS) {
        const nonAoeH = createHarness(tooShort, tooShort);
        buildElementalCombatVoice({
          ...nonAoeH.resources,
          params: { element, tier: 'heavy', isAoe: false },
        });
        const aoeH = createHarness(tooShort, tooShort);
        buildElementalCombatVoice({
          ...aoeH.resources,
          params: { element, tier: 'heavy', isAoe: true },
        });
        expect(aoeH.bufferSources.length, `${element} dual <3ms AoE: 0 BufferSources`).toBe(0);
        expect(
          aoeH.oscillators.length,
          `${element} dual <3ms AoE: +1 tonal fallback sine oscillator`,
        ).toBe(nonAoeH.oscillators.length + 1);
      }
    }

    // Zero-length buffer with duration >= 3ms is still rejected and triggers secondary fallback
    const zeroLen3ms = makeBuffer(0.003, 0);
    const metalZeroLenH = createHarness(zeroLen3ms, longSecondary);
    buildElementalCombatVoice({
      ...metalZeroLenH.resources,
      params: { element: 'metal', tier: 'heavy', isAoe: true },
    });
    expect(metalZeroLenH.bufferSources.length).toBe(1);
    expect(metalZeroLenH.bufferSources[0]!.buffer).toBe(longSecondary);
  });

  it('strictly bounds every noise envelope and noise-branch filter sweep within source duration for tight short buffers (3ms..60ms)', () => {
    const tightDurations = [
      0.003,
      0.00304,
      0.00308,
      0.004,
      0.005,
      0.01,
      0.015,
      0.025,
      0.03,
      0.045,
      0.06,
    ];

    for (const dur of tightDurations) {
      const buf = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));

      for (const element of ALL_ELEMENTS) {
        for (const tier of ALL_TIERS) {
          for (const relation of ALL_RELATIONS) {
            for (const isAoe of [false, true]) {
              const h = createHarness(buf, buf, 2.0, 0.999);
              buildElementalCombatVoice({
                ...h.resources,
                params: {
                  element,
                  tier,
                  relation,
                  isCrit: tier === 'ultimate',
                  isAoe,
                },
              });

              const label = `${element}/${tier}/${relation}/aoe=${isAoe}/dur=${dur}`;
              expect(
                h.bufferSources.length,
                `${label}: spawns expected noise BufferSources`,
              ).toBeGreaterThanOrEqual(1);

              // Verify specific multi-source layer counts
              if (element === 'earth' && tier === 'ultimate' && !isAoe) {
                // Primary basalt crunch + delayed +65ms rockfall rumble
                expect(h.bufferSources.length, `${label}: crunch + rockfall`).toBe(2);
                expect(h.bufferSources[1]!.startTime).toBeCloseTo(2.065, 6);
              }
              if (element === 'fire' && tier !== 'light' && !isAoe) {
                // Flame roar + 3 staggered ember crackles
                expect(h.bufferSources.length, `${label}: flame + 3 crackles`).toBe(4);
              }

              assertAllNoiseBranchesStrictlyBounded(h, label);

              // Verify multi-point filter sweeps retain full crest-and-ebb curves (no collapsed points)
              if (element === 'wood') {
                const whipBranch = extractNoiseBranch(h.bufferSources[0]!, `${label}:whip`);
                expect(whipBranch.filters[0]!.frequency.events.length).toBe(3);
              }
              if (element === 'water') {
                const waveBranch = extractNoiseBranch(h.bufferSources[0]!, `${label}:wave`);
                expect(waveBranch.filters[0]!.frequency.events.length).toBe(3);
                if (relation === 'disadvantage') {
                  const foamBranch = extractNoiseBranch(h.bufferSources[1]!, `${label}:foam`);
                  expect(foamBranch.filters[1]!.frequency.events.length).toBe(2);
                }
              }
              if (element === 'fire') {
                const flameBranch = extractNoiseBranch(h.bufferSources[0]!, `${label}:flame`);
                expect(flameBranch.filters[0]!.frequency.events.length).toBe(3);
              }
              if (element === 'earth' && relation === 'disadvantage') {
                const crunchBranch = extractNoiseBranch(h.bufferSources[0]!, `${label}:crunch`);
                expect(crunchBranch.filters[0]!.frequency.events.length).toBe(2);
              }
              if (isAoe) {
                const aoeSrc = h.bufferSources[h.bufferSources.length - 1]!;
                const aoeBranch = extractNoiseBranch(aoeSrc, `${label}:aoe`);
                expect(aoeBranch.filters[0]!.frequency.events.length).toBe(3);
              }
            }
          }
        }
      }

      // buildLevelUpVoice (3 breathy chime strike transients)
      for (const reducedStimulus of [false, true]) {
        const lvlH = createHarness(buf, buf, 2.0, 0.999);
        buildLevelUpVoice(lvlH.resources, { reducedStimulus });
        const label = `levelUp/calm=${reducedStimulus}/dur=${dur}`;
        expect(lvlH.bufferSources.length, `${label}: 3 strike BufferSources`).toBe(3);
        assertAllNoiseBranchesStrictlyBounded(lvlH, label);
      }
    }
  });

  it('preserves bit-identical noise attack, decay, source duration, and filter sweep timings on standard 1.5s / 4.0s buffers', () => {
    const whiteLong = makeBuffer(1.5, 66150);
    const pinkLong = makeBuffer(4.0, 176400);
    const t0 = 2.0;

    // 1. Metal neutral light + AoE
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildElementalCombatVoice({
        ...h.resources,
        params: { element: 'metal', tier: 'light', relation: 'neutral', isAoe: true },
      });
      expect(h.bufferSources.length).toBe(2);
      assertAllNoiseBranchesStrictlyBounded(h, 'long metal light aoe');

      const scrapeSrc = h.bufferSources[0]!;
      const scrapeBr = extractNoiseBranch(scrapeSrc, 'long metal scrape');
      expect(scrapeSrc.startDuration!).toBeCloseTo(0.055, 9);
      expect(scrapeBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.002, 9);
      expect(scrapeBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.047, 9);
      expect(scrapeBr.filters[1]!.frequency.events.length).toBe(2);
      expect(scrapeBr.filters[1]!.frequency.events[1]!.time - t0).toBeCloseTo(0.045, 9);

      const aoeSrc = h.bufferSources[1]!;
      const aoeBr = extractNoiseBranch(aoeSrc, 'long metal aoe');
      expect(aoeSrc.startDuration!).toBeCloseTo(0.17, 9);
      expect(aoeBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.024, 9);
      expect(aoeBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.16, 9);
      expect(aoeBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(0.16 * 0.42, 9);
      expect(aoeBr.filters[0]!.frequency.events[2]!.time - t0).toBeCloseTo(0.16, 9);
    }

    // 2. Wood neutral heavy
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildElementalCombatVoice({
        ...h.resources,
        params: { element: 'wood', tier: 'heavy', relation: 'neutral' },
      });
      expect(h.bufferSources.length).toBe(1);
      const whipDur = 0.085 * 1.22;
      const whipSrc = h.bufferSources[0]!;
      const whipBr = extractNoiseBranch(whipSrc, 'long wood whip');
      expect(whipSrc.startDuration!).toBeCloseTo(whipDur + 0.015, 9);
      expect(whipBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.01, 9);
      expect(whipBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.01 + whipDur, 9);
      expect(whipBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(whipDur * 0.58, 9);
      expect(whipBr.filters[0]!.frequency.events[2]!.time - t0).toBeCloseTo(whipDur, 9);
    }

    // 3. Water disadvantage light (wave + foam with postOnsetLpDampMul)
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildElementalCombatVoice({
        ...h.resources,
        params: { element: 'water', tier: 'light', relation: 'disadvantage' },
      });
      expect(h.bufferSources.length).toBe(2);
      const waveDur = 0.145 * 0.75;
      const waveSrc = h.bufferSources[0]!;
      const waveBr = extractNoiseBranch(waveSrc, 'long water wave');
      expect(waveSrc.startDuration!).toBeCloseTo(waveDur + 0.015, 9);
      expect(waveBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.006, 9);
      expect(waveBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.006 + waveDur, 9);
      expect(waveBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(waveDur * 0.36, 9);
      expect(waveBr.filters[0]!.frequency.events[2]!.time - t0).toBeCloseTo(waveDur, 9);

      const tFoam = t0 + 0.024;
      const foamDur = 0.15 * 0.75;
      const foamSrc = h.bufferSources[1]!;
      const foamBr = extractNoiseBranch(foamSrc, 'long water foam');
      expect(foamSrc.startTime!).toBeCloseTo(tFoam, 9);
      expect(foamSrc.startDuration!).toBeCloseTo(foamDur + 0.02, 9);
      expect(foamBr.gain.gain.events[1]!.time - tFoam).toBeCloseTo(0.016, 9);
      expect(foamBr.gain.gain.events[2]!.time - tFoam).toBeCloseTo(0.016 + foamDur, 9);
      expect(foamBr.filters[1]!.frequency.events[1]!.time - tFoam).toBeCloseTo(0.055, 9);
    }

    // 4. Fire neutral heavy (flame + 3 crackles)
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildElementalCombatVoice({
        ...h.resources,
        params: { element: 'fire', tier: 'heavy', relation: 'neutral' },
      });
      expect(h.bufferSources.length).toBe(4);
      const flameDur = 0.17 * 1.22;
      const flameSrc = h.bufferSources[0]!;
      const flameBr = extractNoiseBranch(flameSrc, 'long fire flame');
      expect(flameSrc.startDuration!).toBeCloseTo(flameDur + 0.02, 9);
      expect(flameBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.006, 9);
      expect(flameBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.006 + flameDur, 9);
      expect(flameBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(flameDur * 0.28, 9);
      expect(flameBr.filters[0]!.frequency.events[2]!.time - t0).toBeCloseTo(flameDur, 9);

      for (let i = 0; i < 3; i += 1) {
        const ti = t0 + 0.016 + i * 0.022;
        const cSrc = h.bufferSources[1 + i]!;
        const cBr = extractNoiseBranch(cSrc, `long fire crackle[${i}]`);
        expect(cSrc.startTime!).toBeCloseTo(ti, 9);
        expect(cSrc.startDuration!).toBeCloseTo(0.026, 9);
        expect(cBr.gain.gain.events[1]!.time - ti).toBeCloseTo(0.0015, 9);
        expect(cBr.gain.gain.events[2]!.time - ti).toBeCloseTo(0.0195, 9);
      }
    }

    // 5. Earth disadvantage ultimate + AoE (crunch + rockfall + AoE sweep)
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildElementalCombatVoice({
        ...h.resources,
        params: { element: 'earth', tier: 'ultimate', relation: 'disadvantage', isAoe: true },
      });
      expect(h.bufferSources.length).toBe(3);
      const crunchDur = 0.165 * 1.48 * 0.75;
      const crunchSrc = h.bufferSources[0]!;
      const crunchBr = extractNoiseBranch(crunchSrc, 'long earth crunch');
      expect(crunchSrc.startDuration!).toBeCloseTo(crunchDur + 0.015, 9);
      expect(crunchBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.004, 9);
      expect(crunchBr.gain.gain.events[2]!.time - t0).toBeCloseTo(0.004 + crunchDur, 9);
      expect(crunchBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(0.055, 9);

      const tRock = t0 + 0.065;
      const rockDur = 0.21 * 0.75;
      const rockSrc = h.bufferSources[1]!;
      const rockBr = extractNoiseBranch(rockSrc, 'long earth rockfall');
      expect(rockSrc.startTime!).toBeCloseTo(tRock, 9);
      expect(rockSrc.startDuration!).toBeCloseTo(rockDur + 0.02, 9);
      expect(rockBr.gain.gain.events[1]!.time - tRock).toBeCloseTo(0.012, 9);
      expect(rockBr.gain.gain.events[2]!.time - tRock).toBeCloseTo(0.012 + rockDur, 9);

      const aoeDecay = 0.144 * 0.85;
      const aoeTotal = 0.026 + aoeDecay;
      const aoeSrc = h.bufferSources[2]!;
      const aoeBr = extractNoiseBranch(aoeSrc, 'long earth aoe');
      expect(aoeSrc.startDuration!).toBeCloseTo(aoeTotal + 0.01, 9);
      expect(aoeBr.gain.gain.events[1]!.time - t0).toBeCloseTo(0.026, 9);
      expect(aoeBr.gain.gain.events[2]!.time - t0).toBeCloseTo(aoeTotal, 9);
      expect(aoeBr.filters[0]!.frequency.events[1]!.time - t0).toBeCloseTo(aoeTotal * 0.42, 9);
      expect(aoeBr.filters[0]!.frequency.events[2]!.time - t0).toBeCloseTo(aoeTotal, 9);
    }

    // 6. buildLevelUpVoice (3 chime strikes)
    {
      const h = createHarness(whiteLong, pinkLong, t0);
      buildLevelUpVoice(h.resources);
      expect(h.bufferSources.length).toBe(3);
      const offsets = [0.0, 0.07, 0.14];
      for (let i = 0; i < 3; i += 1) {
        const ti = t0 + offsets[i]!;
        const sSrc = h.bufferSources[i]!;
        const sBr = extractNoiseBranch(sSrc, `long levelUp strike[${i}]`);
        expect(sSrc.startTime!).toBeCloseTo(ti, 9);
        expect(sSrc.startDuration!).toBeCloseTo(0.022, 9);
        expect(sBr.gain.gain.events[1]!.time - ti).toBeCloseTo(0.002, 9);
        expect(sBr.gain.gain.events[2]!.time - ti).toBeCloseTo(0.018, 9);
      }
    }
  });
});
