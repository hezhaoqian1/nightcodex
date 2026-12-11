import { describe, expect, it } from 'vitest';
import {
  buildBossChargeVoice,
  buildCorrodeTideSurgeVoice,
  buildEncounterStartVoice,
  buildShieldGainVoice,
  buildVictoryFanfareVoice,
} from '../src/audio/eventVoices';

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
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }
  public linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }
  public exponentialRampToValueAtTime(value: number, time: number): this {
    if (value <= 0) {
      throw new RangeError(`Invalid exp ramp value ${value}`);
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

function createHarness(white: AudioBuffer | null, pink: AudioBuffer | null, startTimeSec = 2.0) {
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
      rng: () => 0.3,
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

function assertZeroNoiseResidue(h: ReturnType<typeof createHarness>, label: string): void {
  expect(h.bufferSources.length, `${label}: 0 BufferSource nodes`).toBe(0);
  const bandpassFilters = h.filters.filter((f) => f.type === 'bandpass');
  expect(bandpassFilters.length, `${label}: 0 bandpass filter nodes`).toBe(0);
  // Every oscillator creates exactly one tone envelope gain; 0 extra noise gain nodes may remain.
  expect(h.gains.length, `${label}: 0 noise gain nodes`).toBe(h.oscillators.length);
  expect(h.resources.nodes.length, `${label}: tracked nodes match created filters+gains`).toBe(
    h.filters.length + h.gains.length,
  );
  expect(h.resources.sources.length, `${label}: tracked sources match created oscillators`).toBe(
    h.oscillators.length,
  );
}

function assertAllNoiseEnvelopesWithinSourceDuration(
  h: ReturnType<typeof createHarness>,
  voiceEndTimeSec: number,
  label: string,
): void {
  for (const src of h.bufferSources) {
    expect(src.startTime, `${label}: startTime`).not.toBeNull();
    expect(src.startDuration, `${label}: startDuration`).not.toBeNull();
    const srcStart = src.startTime!;
    const srcEnd = srcStart + src.startDuration!;
    expect(voiceEndTimeSec, `${label}: voice endTimeSec covers source`).toBeGreaterThanOrEqual(
      srcEnd - 1e-9,
    );

    const bp = src.outputs[0];
    expect(bp, `${label}: connected filter`).toBeInstanceOf(TrackingFilterNode);
    const filter = bp as TrackingFilterNode;
    expect(filter.type, `${label}: noise filter is bandpass`).toBe('bandpass');
    assertStrictMonotonicParamEvents(filter.frequency.events, `${label}: filter.frequency`);
    for (const ev of filter.frequency.events) {
      expect(ev.time, `${label}: filter sweep ${ev.time} <= srcEnd ${srcEnd}`).toBeLessThanOrEqual(
        srcEnd + 1e-9,
      );
      expect(ev.time, `${label}: filter sweep >= srcStart`).toBeGreaterThanOrEqual(
        srcStart - 1e-9,
      );
    }

    const gainNode = filter.outputs[0];
    expect(gainNode, `${label}: connected gain`).toBeInstanceOf(TrackingGainNode);
    const gain = gainNode as TrackingGainNode;
    assertStrictMonotonicParamEvents(gain.gain.events, `${label}: gain.gain`);
    expect(gain.gain.events.length, `${label}: gain envelope events`).toBeGreaterThanOrEqual(3);
    expect(gain.gain.events[1]!.kind, `${label}: attack ramp is linear`).toBe('linear');
    for (const ev of gain.gain.events) {
      expect(ev.time, `${label}: gain event ${ev.time} <= srcEnd ${srcEnd}`).toBeLessThanOrEqual(
        srcEnd + 1e-9,
      );
      expect(ev.time, `${label}: gain event >= srcStart`).toBeGreaterThanOrEqual(srcStart - 1e-9);
    }
    const lastGainEv = gain.gain.events[gain.gain.events.length - 1]!;
    expect(
      lastGainEv.time,
      `${label}: gain decay end ${lastGainEv.time} <= srcEnd ${srcEnd}`,
    ).toBeLessThanOrEqual(srcEnd + 1e-9);
    expect(lastGainEv.kind, `${label}: final ramp is decay to floor`).toBe('exp');
    expect(lastGainEv.value, `${label}: final ramp reaches floor`).toBeLessThanOrEqual(0.001);
  }
}

describe('[R31-4][P1] eventVoices scheduleFilteredNoiseLayer short-buffer envelope & sweep bounds', () => {
  it('skips sub-3ms ultra-short noise buffers cleanly without click/pop, post-stop ramps, or orphan bandpass/gain nodes', () => {
    const sub3msDurations = [0.0005, 0.001, 0.002, 0.0029, 0.002999];

    const tideNullH = createHarness(null, null);
    buildCorrodeTideSurgeVoice(tideNullH.resources);
    const shieldNullH = createHarness(null, null);
    buildShieldGainVoice(shieldNullH.resources, { element: 'metal' });
    const vicNullH = createHarness(null, null);
    buildVictoryFanfareVoice(vicNullH.resources, { isFinalBoss: true });
    const chargeNullH = createHarness(null, null);
    buildBossChargeVoice(chargeNullH.resources, { element: 'fire' });
    const encNullH = createHarness(null, null);
    buildEncounterStartVoice(encNullH.resources, { tier: 'boss', initiatedBy: 'enemy' });

    for (const dur of sub3msDurations) {
      const buf = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));

      const tideH = createHarness(buf, buf);
      const tideRes = buildCorrodeTideSurgeVoice(tideH.resources);
      assertZeroNoiseResidue(tideH, `tide dur=${dur}`);
      expect(tideH.filters.length).toBe(tideNullH.filters.length);
      expect(tideH.gains.length).toBe(tideNullH.gains.length);
      expect(tideRes.endTimeSec).toBeGreaterThan(2.0);

      const shieldH = createHarness(buf, buf);
      const shieldRes = buildShieldGainVoice(shieldH.resources, { element: 'metal' });
      assertZeroNoiseResidue(shieldH, `shield dur=${dur}`);
      expect(shieldH.filters.length).toBe(shieldNullH.filters.length);
      expect(shieldH.gains.length).toBe(shieldNullH.gains.length);
      expect(shieldRes.endTimeSec).toBeGreaterThan(2.0);

      const vicH = createHarness(buf, buf);
      const vicRes = buildVictoryFanfareVoice(vicH.resources, { isFinalBoss: true });
      assertZeroNoiseResidue(vicH, `victory dur=${dur}`);
      expect(vicH.filters.length).toBe(vicNullH.filters.length);
      expect(vicH.gains.length).toBe(vicNullH.gains.length);
      expect(vicRes.endTimeSec).toBeGreaterThan(2.0);

      const chargeH = createHarness(buf, buf);
      const chargeRes = buildBossChargeVoice(chargeH.resources, { element: 'fire' });
      assertZeroNoiseResidue(chargeH, `bossCharge dur=${dur}`);
      expect(chargeH.filters.length).toBe(chargeNullH.filters.length);
      expect(chargeH.gains.length).toBe(chargeNullH.gains.length);
      expect(chargeRes.endTimeSec).toBeGreaterThan(2.0);

      const encH = createHarness(buf, buf);
      const encRes = buildEncounterStartVoice(encH.resources, {
        tier: 'boss',
        initiatedBy: 'enemy',
      });
      assertZeroNoiseResidue(encH, `encounter dur=${dur}`);
      expect(encH.filters.length).toBe(encNullH.filters.length);
      expect(encH.gains.length).toBe(encNullH.gains.length);
      expect(encRes.endTimeSec).toBeGreaterThan(2.0);
    }
  });

  it('bounds gain decay and filter sweeps strictly within source duration with monotonic ramps for tight short buffers (3ms..25ms)', () => {
    const tightDurations = [0.003, 0.00304, 0.00308, 0.0035, 0.004, 0.005, 0.008, 0.015, 0.025];
    for (const dur of tightDurations) {
      const buf = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));

      for (const reducedStimulus of [false, true]) {
        const tideH = createHarness(buf, buf);
        const tideRes = buildCorrodeTideSurgeVoice(tideH.resources, { reducedStimulus });
        expect(
          tideH.bufferSources.length,
          `tide calm=${reducedStimulus} dur=${dur} plays bounded noise`,
        ).toBe(1);
        assertAllNoiseEnvelopesWithinSourceDuration(
          tideH,
          tideRes.endTimeSec,
          `tide calm=${reducedStimulus} dur=${dur}`,
        );
        // Verify 3-point BP crest-and-ebb sweep (start -> mid -> end) has no dead zone dropping bpEndHz
        const tideBp = tideH.bufferSources[0]!.outputs[0] as TrackingFilterNode;
        expect(
          tideBp.frequency.events.length,
          `tide calm=${reducedStimulus} dur=${dur}: full 3-point BP sweep`,
        ).toBe(3);
      }

      const encH = createHarness(buf, buf);
      const encRes = buildEncounterStartVoice(encH.resources, {
        tier: 'boss',
        initiatedBy: 'enemy',
      });
      expect(encH.bufferSources.length, `encounter dur=${dur} plays bounded noise`).toBeGreaterThan(
        0,
      );
      assertAllNoiseEnvelopesWithinSourceDuration(encH, encRes.endTimeSec, `encounter dur=${dur}`);

      const shieldH = createHarness(buf, buf);
      const shieldRes = buildShieldGainVoice(shieldH.resources, { element: 'water' });
      expect(shieldH.bufferSources.length, `shield dur=${dur} plays bounded noise`).toBe(1);
      assertAllNoiseEnvelopesWithinSourceDuration(
        shieldH,
        shieldRes.endTimeSec,
        `shield dur=${dur}`,
      );

      for (const reducedStimulus of [false, true]) {
        const chargeH = createHarness(buf, buf);
        const chargeRes = buildBossChargeVoice(chargeH.resources, {
          element: 'fire',
          reducedStimulus,
        });
        expect(
          chargeH.bufferSources.length,
          `bossCharge calm=${reducedStimulus} dur=${dur} plays bounded noise`,
        ).toBe(1);
        assertAllNoiseEnvelopesWithinSourceDuration(
          chargeH,
          chargeRes.endTimeSec,
          `bossCharge calm=${reducedStimulus} dur=${dur}`,
        );
      }
    }
  });

  it('preserves exact normal/calm 2.0s long-buffer attack & sweep timing on buildBossChargeVoice (0.1736s / 0.1551s zero regression)', () => {
    const longBuf = makeBuffer(2.0, 88200);
    const startTimeSec = 2.0;

    // Normal mode: rawAtk=0.25, rawDec=0.24, desiredDur=0.496 -> safeAtk=0.496*0.35=0.1736, envEnd=+0.4136
    const normalH = createHarness(longBuf, longBuf, startTimeSec);
    const normalRes = buildBossChargeVoice(normalH.resources, {
      element: 'fire',
      reducedStimulus: false,
    });
    expect(normalH.bufferSources.length).toBe(1);
    assertAllNoiseEnvelopesWithinSourceDuration(normalH, normalRes.endTimeSec, 'bossCharge normal');
    const normalSrc = normalH.bufferSources[0]!;
    const normalBp = normalSrc.outputs[0] as TrackingFilterNode;
    const normalGain = normalBp.outputs[0] as TrackingGainNode;
    expect(normalSrc.startDuration!).toBeCloseTo(0.496, 6);
    expect(normalGain.gain.events[1]!.time - normalSrc.startTime!).toBeCloseTo(0.1736, 6);
    expect(normalGain.gain.events[2]!.time - normalSrc.startTime!).toBeCloseTo(0.4136, 6);
    expect(normalBp.frequency.events.length).toBe(2);
    expect(normalBp.frequency.events[0]!.time).toBeCloseTo(normalSrc.startTime!, 6);
    expect(normalBp.frequency.events[1]!.time - normalSrc.startTime!).toBeCloseTo(0.4136, 6);

    // Calm mode (reducedStimulus: true): rawAtk=0.25, rawDec=0.24*0.78=0.1872, desiredDur=0.4432
    // -> safeAtk=0.4432*0.35=0.15512 (~0.1551s), envEnd=+0.34232
    const calmH = createHarness(longBuf, longBuf, startTimeSec);
    const calmRes = buildBossChargeVoice(calmH.resources, {
      element: 'fire',
      reducedStimulus: true,
    });
    expect(calmH.bufferSources.length).toBe(1);
    assertAllNoiseEnvelopesWithinSourceDuration(calmH, calmRes.endTimeSec, 'bossCharge calm');
    const calmSrc = calmH.bufferSources[0]!;
    const calmBp = calmSrc.outputs[0] as TrackingFilterNode;
    const calmGain = calmBp.outputs[0] as TrackingGainNode;
    expect(calmSrc.startDuration!).toBeCloseTo(0.4432, 6);
    expect(calmGain.gain.events[1]!.time - calmSrc.startTime!).toBeCloseTo(0.15512, 6);
    expect(calmGain.gain.events[1]!.time - calmSrc.startTime!).toBeCloseTo(0.1551, 4);
    expect(calmGain.gain.events[2]!.time - calmSrc.startTime!).toBeCloseTo(0.34232, 6);
    expect(calmBp.frequency.events.length).toBe(2);
    expect(calmBp.frequency.events[0]!.time).toBeCloseTo(calmSrc.startTime!, 6);
    expect(calmBp.frequency.events[1]!.time - calmSrc.startTime!).toBeCloseTo(0.34232, 6);

    // Corrode tide normal & calm 2.0s buffers keep exact 0.16s mid crest & 0.415s / 0.3424s sweep end
    const tideLongH = createHarness(longBuf, longBuf, startTimeSec);
    const tideLongRes = buildCorrodeTideSurgeVoice(tideLongH.resources);
    expect(tideLongH.bufferSources.length).toBe(1);
    assertAllNoiseEnvelopesWithinSourceDuration(tideLongH, tideLongRes.endTimeSec, 'tide long');
    const tideSrc = tideLongH.bufferSources[0]!;
    const tideBp = tideSrc.outputs[0] as TrackingFilterNode;
    expect(tideBp.frequency.events.length).toBe(3);
    expect(tideBp.frequency.events[1]!.time - tideSrc.startTime!).toBeCloseTo(0.16, 6);
    expect(tideBp.frequency.events[2]!.time - tideSrc.startTime!).toBeCloseTo(0.415, 6);

    const tideCalmLongH = createHarness(longBuf, longBuf, startTimeSec);
    const tideCalmLongRes = buildCorrodeTideSurgeVoice(tideCalmLongH.resources, {
      reducedStimulus: true,
    });
    expect(tideCalmLongH.bufferSources.length).toBe(1);
    assertAllNoiseEnvelopesWithinSourceDuration(
      tideCalmLongH,
      tideCalmLongRes.endTimeSec,
      'tide calm long',
    );
    const tideCalmSrc = tideCalmLongH.bufferSources[0]!;
    const tideCalmBp = tideCalmSrc.outputs[0] as TrackingFilterNode;
    expect(tideCalmBp.frequency.events.length).toBe(3);
    expect(tideCalmBp.frequency.events[1]!.time - tideCalmSrc.startTime!).toBeCloseTo(0.16, 6);
    expect(tideCalmBp.frequency.events[2]!.time - tideCalmSrc.startTime!).toBeCloseTo(0.3424, 6);
  });

  it('falls back to valid secondary buffer when primary is <3ms, and triggers tonal tide-swell fallback on dual <3ms buffers', () => {
    const sub3msDurations = [0.0005, 0.001, 0.002, 0.0029];
    const validSecondary = makeBuffer(1.5, 66150);

    // Baseline normal corrode tide (noise path) vs null-buffer (tonal fallback path)
    const normalTideH = createHarness(validSecondary, validSecondary);
    buildCorrodeTideSurgeVoice(normalTideH.resources);
    expect(normalTideH.bufferSources.length).toBe(1);

    const nullTideH = createHarness(null, null);
    buildCorrodeTideSurgeVoice(nullTideH.resources);
    expect(nullTideH.bufferSources.length).toBe(0);
    expect(nullTideH.oscillators.length).toBe(normalTideH.oscillators.length + 1);

    for (const dur of sub3msDurations) {
      const tooShort = makeBuffer(dur, Math.max(1, Math.round(dur * 44100)));

      // buildShieldGainVoice: primary=white(<3ms) + secondary=pink(1.5s) -> falls back to pink
      const shieldH = createHarness(tooShort, validSecondary);
      const shieldRes = buildShieldGainVoice(shieldH.resources, { element: 'metal' });
      expect(shieldH.bufferSources.length, `shield fallback dur=${dur}`).toBe(1);
      expect(shieldH.bufferSources[0]!.buffer, `shield uses secondary pink dur=${dur}`).toBe(
        validSecondary,
      );
      assertAllNoiseEnvelopesWithinSourceDuration(
        shieldH,
        shieldRes.endTimeSec,
        `shield fallback dur=${dur}`,
      );

      // buildCorrodeTideSurgeVoice: primary=pink(<3ms) + secondary=white(1.5s) -> falls back to white
      const tideFallbackBufH = createHarness(validSecondary, tooShort);
      const tideFallbackBufRes = buildCorrodeTideSurgeVoice(tideFallbackBufH.resources);
      expect(tideFallbackBufH.bufferSources.length, `tide buf fallback dur=${dur}`).toBe(1);
      expect(
        tideFallbackBufH.bufferSources[0]!.buffer,
        `tide uses secondary white dur=${dur}`,
      ).toBe(validSecondary);
      assertAllNoiseEnvelopesWithinSourceDuration(
        tideFallbackBufH,
        tideFallbackBufRes.endTimeSec,
        `tide buf fallback dur=${dur}`,
      );

      // buildCorrodeTideSurgeVoice: dual <3ms buffers -> tonal tide-swell fallback (+1 osc, 0 BufferSource)
      const tideTonalH = createHarness(tooShort, tooShort);
      const tideTonalRes = buildCorrodeTideSurgeVoice(tideTonalH.resources);
      assertZeroNoiseResidue(tideTonalH, `tide dual <3ms dur=${dur}`);
      expect(
        tideTonalH.oscillators.length,
        `tide dual <3ms dur=${dur}: oscillator count increases via tonal tide-swell fallback`,
      ).toBe(normalTideH.oscillators.length + 1);
      expect(tideTonalH.oscillators.length).toBe(nullTideH.oscillators.length);
      expect(tideTonalH.oscillators[0]!.type).toBe('triangle');
      expect(tideTonalH.oscillators[0]!.frequency.events[0]!.value).toBeCloseTo(174.61, 2);
      expect(tideTonalRes.endTimeSec).toBeGreaterThan(2.0);
    }

    // Zero-length buffer with duration >= 3ms is still rejected and falls back to secondary
    const zeroLen3ms = makeBuffer(0.003, 0);
    const zeroLenShieldH = createHarness(zeroLen3ms, validSecondary);
    const zeroLenShieldRes = buildShieldGainVoice(zeroLenShieldH.resources, { element: 'metal' });
    expect(zeroLenShieldH.bufferSources.length).toBe(1);
    expect(zeroLenShieldH.bufferSources[0]!.buffer).toBe(validSecondary);
    assertAllNoiseEnvelopesWithinSourceDuration(
      zeroLenShieldH,
      zeroLenShieldRes.endTimeSec,
      'shield zero-len 3ms fallback',
    );
  });
});
