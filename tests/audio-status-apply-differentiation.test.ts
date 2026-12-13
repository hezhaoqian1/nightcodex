import { describe, expect, it, vi } from 'vitest';
import {
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import type { BattleEventView } from '../src/ui/viewModel';

interface RampEvent {
  readonly op: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockParam {
  public value: number;
  public readonly events: RampEvent[] = [];

  public constructor(initial: number) {
    this.value = initial;
  }

  public setValueAtTime(v: number, t: number): void {
    this.value = v;
    this.events.push({ op: 'set', value: v, time: t });
  }

  public linearRampToValueAtTime(v: number, t: number): void {
    this.value = v;
    this.events.push({ op: 'linear', value: v, time: t });
  }

  public exponentialRampToValueAtTime(v: number, t: number): void {
    this.value = v;
    this.events.push({ op: 'exp', value: v, time: t });
  }

  public cancelScheduledValues(): void {}

  public maxValue(): number {
    let best = this.value;
    for (const ev of this.events) {
      if (ev.value > best) best = ev.value;
    }
    return best;
  }
}

class MockNode {
  public disconnected = false;
  public readonly connections: MockNode[] = [];

  public connect(dest: MockNode): MockNode {
    this.connections.push(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnected = true;
    this.connections.length = 0;
  }
}

class MockGainNode extends MockNode {
  public readonly gain = new MockParam(1);
}

class MockFilterNode extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockParam(1000);
  public readonly Q = new MockParam(1);
  public readonly detune = new MockParam(0);
  public readonly gain = new MockParam(0);
}

class MockCompressorNode extends MockNode {
  public readonly threshold = new MockParam(-18);
  public readonly knee = new MockParam(12);
  public readonly ratio = new MockParam(4);
  public readonly attack = new MockParam(0.005);
  public readonly release = new MockParam(0.15);
}

class MockOscillatorNode extends MockNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockParam(440);
  public startedAt: number | null = null;
  public stoppedAt: number | null = null;
  public onended: (() => void) | null = null;

  public start(when = 0): void {
    this.startedAt = when;
  }

  public stop(when = 0): void {
    this.stoppedAt = when;
  }
}

class MockBufferSourceNode extends MockNode {
  public buffer: AudioBuffer | null = null;
  public startedAt: number | null = null;
  public stoppedAt: number | null = null;
  public onended: (() => void) | null = null;

  public start(when = 0): void {
    this.startedAt = when;
  }

  public stop(when = 0): void {
    this.stoppedAt = when;
  }
}

interface MockAudioRig {
  readonly ctx: AudioContext;
  readonly oscillators: MockOscillatorNode[];
  readonly bufferSources: MockBufferSourceNode[];
  readonly gains: MockGainNode[];
  readonly filters: MockFilterNode[];
  setCurrentTime(t: number): void;
  flushAllSources(): void;
}

function createMockAudioRig(sampleRate = 44100): MockAudioRig {
  let currentTime = 1.0;
  const oscillators: MockOscillatorNode[] = [];
  const bufferSources: MockBufferSourceNode[] = [];
  const gains: MockGainNode[] = [];
  const filters: MockFilterNode[] = [];
  const destination = new MockNode();

  const ctx = {
    sampleRate,
    destination,
    state: 'running' as AudioContextState,
    get currentTime(): number {
      return currentTime;
    },
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    close: () => Promise.resolve(),
    createGain: () => {
      const n = new MockGainNode();
      gains.push(n);
      return n;
    },
    createBiquadFilter: () => {
      const n = new MockFilterNode();
      filters.push(n);
      return n;
    },
    createDynamicsCompressor: () => new MockCompressorNode(),
    createOscillator: () => {
      const n = new MockOscillatorNode();
      oscillators.push(n);
      return n;
    },
    createBufferSource: () => {
      const n = new MockBufferSourceNode();
      bufferSources.push(n);
      return n;
    },
    createBuffer: (channels: number, length: number, sr: number) => {
      const channelData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => channelData[c]!,
      };
    },
  } as unknown as AudioContext;

  return {
    ctx,
    oscillators,
    bufferSources,
    gains,
    filters,
    setCurrentTime(t: number) {
      currentTime = t;
    },
    flushAllSources() {
      for (const osc of oscillators) {
        if (osc.onended) {
          const cb = osc.onended;
          osc.onended = null;
          cb();
        }
      }
      for (const src of bufferSources) {
        if (src.onended) {
          const cb = src.onended;
          src.onended = null;
          cb();
        }
      }
    },
  };
}

interface CapturedEventAudio {
  readonly played: boolean;
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufs: readonly MockBufferSourceNode[];
  readonly gains: readonly MockGainNode[];
  readonly filters: readonly MockFilterNode[];
  readonly summedPeak: number;
}

function makeWeaknessEvent(
  label: string | null | undefined,
  kind: BattleEventView['kind'] = 'weakness_add',
): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> & { readonly label?: string | null } {
  return {
    kind,
    effectiveness: null,
    value: 1,
    ...(label !== undefined ? { label } : {}),
  };
}

function captureEvent(
  rig: MockAudioRig,
  audio: NightcodexAudio,
  t: number,
  event: Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> & {
    readonly label?: string | null;
  },
  element?: ElementId,
): CapturedEventAudio {
  rig.setCurrentTime(t);
  const o0 = rig.oscillators.length;
  const b0 = rig.bufferSources.length;
  const g0 = rig.gains.length;
  const f0 = rig.filters.length;
  const played = audio.playBattleEvent(event, element);
  const oscs = rig.oscillators.slice(o0);
  const bufs = rig.bufferSources.slice(b0);
  const gains = rig.gains.slice(g0);
  const filters = rig.filters.slice(f0);
  let summedPeak = 0;
  for (const g of gains) {
    summedPeak += g.gain.maxValue();
  }
  return { played, oscs, bufs, gains, filters, summedPeak };
}

interface SynthPoolInternals {
  staticSfxFilters: Map<string, BiquadFilterNode>;
  idleDynamicSfxFilters: BiquadFilterNode[];
  whiteNoiseBuffer: AudioBuffer | null;
  pinkNoiseBuffer: AudioBuffer | null;
}

describe('Top 1: Battle Status-Application Acoustic Differentiation (鸣 / 蚀 / 封能)', () => {
  it('renders pairwise-distinct acoustic signatures for 鸣 (status-echo), 蚀 (status-corrode), and 封能 (status-charge-lock) while preserving 易伤/虚弱/回声/印/引爆/跳伤 unchanged', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random');
    const rig = createMockAudioRig();
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });
    try {
      expect(audio.unlock()).toBe(true);

      // 1. 鸣 +1 (status-echo): bright D5 -> A4 sine resonance mark + swept dynamic LP + high-Q D6 shimmer
      const echoApply = captureEvent(rig, audio, 1.0, makeWeaknessEvent('鸣 +1'), 'metal');
      expect(echoApply.played).toBe(true);
      expect(echoApply.oscs).toHaveLength(2);
      expect(echoApply.oscs[0]!.type).toBe('sine');
      expect(echoApply.oscs[0]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);
      expect(echoApply.oscs[1]!.type).toBe('sine');
      expect(echoApply.oscs[1]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.A4, 2);
      expect(echoApply.bufs).toHaveLength(1);
      const echoLp = echoApply.filters.find((f) => f.type === 'lowpass');
      const echoBp = echoApply.filters.find((f) => f.type === 'bandpass');
      expect(echoLp).toBeDefined();
      expect(echoLp!.frequency.events.some((e) => e.op === 'exp')).toBe(true);
      expect(echoBp).toBeDefined();
      expect(echoBp!.Q.value).toBeGreaterThanOrEqual(6);
      expect(echoApply.summedPeak).toBeLessThanOrEqual(0.095);
      rig.flushAllSources();

      // 2. 蚀 +1 (status-corrode): damp acid brush (pink noise BP ~760Hz) + F3 -> D3 triangle seep
      const corrodeApply = captureEvent(rig, audio, 2.0, makeWeaknessEvent('蚀 +1'), 'wood');
      expect(corrodeApply.played).toBe(true);
      expect(corrodeApply.oscs).toHaveLength(1);
      expect(corrodeApply.oscs[0]!.type).toBe('triangle');
      expect(corrodeApply.oscs[0]!.frequency.events[0]!.value).toBeCloseTo(PENTATONIC_D_HZ.F3, 2);
      expect(corrodeApply.oscs[0]!.frequency.events.at(-1)!.value).toBeCloseTo(
        PENTATONIC_D_HZ.D3,
        2,
      );
      expect(corrodeApply.bufs).toHaveLength(1);
      expect(corrodeApply.summedPeak).toBeLessThanOrEqual(0.095);
      rig.flushAllSources();

      // 3. 封能 +1 (status-charge-lock): heavy bronze deadbolt latch D3 triangle + A2 sine + 520Hz click noise
      const lockApply = captureEvent(rig, audio, 3.0, makeWeaknessEvent('封能 +1'), 'earth');
      expect(lockApply.played).toBe(true);
      expect(lockApply.oscs).toHaveLength(2);
      expect(lockApply.oscs[0]!.type).toBe('triangle');
      expect(lockApply.oscs[0]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D3, 2);
      expect(lockApply.oscs[1]!.type).toBe('sine');
      expect(lockApply.oscs[1]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.A2, 2);
      expect(lockApply.bufs).toHaveLength(1);
      expect(lockApply.summedPeak).toBeLessThanOrEqual(0.095);
      rig.flushAllSources();

      // 4. Distinct from existing clan payoffs (echo_discharge A4->D5, corrode_tick G3->D3, 印 D3+A3)
      const echoDischarge = captureEvent(
        rig,
        audio,
        4.0,
        makeWeaknessEvent('余响 12', 'echo_discharge'),
        'metal',
      );
      expect(echoDischarge.oscs[0]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.A4, 2);
      expect(echoDischarge.oscs[0]!.frequency.value).not.toBeCloseTo(
        echoApply.oscs[0]!.frequency.value,
        1,
      );
      rig.flushAllSources();

      const sealApply = captureEvent(rig, audio, 5.0, makeWeaknessEvent('印 +1'), 'earth');
      expect(sealApply.oscs[1]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.A3, 2);
      expect(sealApply.oscs[1]!.frequency.value).not.toBeCloseTo(
        lockApply.oscs[1]!.frequency.value,
        1,
      );
      rig.flushAllSources();

      // 5. Locked plain weakness-add labels ('易伤 +1', '虚弱 +1', '回声 +1') MUST remain untouched G3->D3 0-noise
      for (const [idx, plainLabel] of (['易伤 +1', '虚弱 +1', '回声 +1'] as const).entries()) {
        const plain = captureEvent(rig, audio, 6.0 + idx, makeWeaknessEvent(plainLabel));
        expect(plain.played).toBe(true);
        expect(plain.bufs).toHaveLength(0);
        expect(plain.oscs.map((o) => o.frequency.value)).toEqual([
          PENTATONIC_D_HZ.G3,
          PENTATONIC_D_HZ.D3,
        ]);
        rig.flushAllSources();
      }

      // mapBattleEventToSfx contract stays 100% locked
      expect(mapBattleEventToSfx(makeWeaknessEvent('鸣 +1'))).toBe('weakness-add');
      expect(mapBattleEventToSfx(makeWeaknessEvent('蚀 +1'))).toBe('weakness-add');
      expect(mapBattleEventToSfx(makeWeaknessEvent('封能 +1'))).toBe('weakness-add');
      expect(mathRandomSpy).not.toHaveBeenCalled();
    } finally {
      audio.dispose();
      mathRandomSpy.mockRestore();
    }
  });

  it('uses ZERO static filter cache slots and recycles all dynamic filters via R113 pool with 0 steady-state filter allocations', () => {
    const rig = createMockAudioRig();
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });
    const internals = audio as unknown as SynthPoolInternals;
    try {
      expect(audio.unlock()).toBe(true);

      // Warm up all 3 new status-apply cues once and recycle via onended
      let t = 1.0;
      for (const label of ['鸣 +1', '蚀 +1', '封能 +1'] as const) {
        expect(captureEvent(rig, audio, t, makeWeaknessEvent(label), 'water').played).toBe(true);
        rig.flushAllSources();
        t += 0.5;
      }
      expect(internals.staticSfxFilters.size).toBe(0);
      expect(internals.idleDynamicSfxFilters.length).toBeGreaterThanOrEqual(2);
      const filtersAfterWarmup = rig.filters.length;

      // 20 full steady-state rounds across all 5 elements -> ZERO new BiquadFilterNode allocations!
      const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
      for (let round = 0; round < 20; round += 1) {
        const el = elements[round % elements.length]!;
        for (const label of ['鸣 +2', '蚀 +2', '封能 +1'] as const) {
          expect(captureEvent(rig, audio, t, makeWeaknessEvent(label), el).played).toBe(true);
          rig.flushAllSources();
          t += 0.5;
        }
      }
      expect(rig.filters.length).toBe(filtersAfterWarmup);
      expect(internals.staticSfxFilters.size).toBe(0);
    } finally {
      audio.dispose();
    }
  });

  it('enforces peak <= 0.095 across all 5 elements, applies Calm attenuation & omits 鸣 shimmer in Calm mode', () => {
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const labels = ['鸣 +1', '蚀 +1', '封能 +1'] as const;

    for (const label of labels) {
      const fullRig = createMockAudioRig();
      const calmRig = createMockAudioRig();
      const fullAudio = new NightcodexAudio({
        createContext: () => fullRig.ctx,
        reducedStimulus: false,
      });
      const calmAudio = new NightcodexAudio({
        createContext: () => calmRig.ctx,
        reducedStimulus: true,
      });
      try {
        expect(fullAudio.unlock()).toBe(true);
        expect(calmAudio.unlock()).toBe(true);
        let t = 1.0;
        for (const el of elements) {
          const full = captureEvent(fullRig, fullAudio, t, makeWeaknessEvent(label), el);
          const calm = captureEvent(calmRig, calmAudio, t, makeWeaknessEvent(label), el);
          expect(full.played).toBe(true);
          expect(calm.played).toBe(true);
          expect(full.summedPeak).toBeLessThanOrEqual(0.095);
          expect(calm.summedPeak).toBeLessThanOrEqual(full.summedPeak * 0.8 + 1e-4);

          if (label === '鸣 +1') {
            expect(full.bufs).toHaveLength(1);
            expect(calm.bufs).toHaveLength(0);
          }

          fullRig.flushAllSources();
          calmRig.flushAllSources();
          t += 0.5;
        }
      } finally {
        fullAudio.dispose();
        calmAudio.dispose();
      }
    }
  });

  it('handles whitespace labels, null noise buffers, low sampleRate (8000Hz) Nyquist clamping, and hostile/revoked Proxy events without throwing', () => {
    const rig = createMockAudioRig(8000);
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });
    const internals = audio as unknown as SynthPoolInternals;
    try {
      expect(audio.unlock()).toBe(true);

      // Leading whitespace still routes properly & all filter frequencies clamp below Nyquist (3600Hz)
      const padded = captureEvent(rig, audio, 1.0, makeWeaknessEvent('  鸣 +3'), 'metal');
      expect(padded.played).toBe(true);
      expect(padded.oscs[0]!.frequency.value).toBeCloseTo(PENTATONIC_D_HZ.D5, 2);
      for (const f of padded.filters) {
        expect(f.frequency.value).toBeLessThanOrEqual(3600);
      }
      rig.flushAllSources();

      // Null noise buffers degrade cleanly on all 3 cues without throwing
      internals.whiteNoiseBuffer = null;
      internals.pinkNoiseBuffer = null;
      let t = 2.0;
      for (const label of ['鸣 +1', '蚀 +1', '封能 +1'] as const) {
        const noNoise = captureEvent(rig, audio, t, makeWeaknessEvent(label), 'fire');
        expect(noNoise.played).toBe(true);
        expect(noNoise.bufs).toHaveLength(0);
        expect(noNoise.oscs.length).toBeGreaterThanOrEqual(1);
        rig.flushAllSources();
        t += 0.5;
      }

      // Hostile throwing getter & revoked Proxy passed to playBattleEvent never throw,
      // return exact expected booleans, allocate 0 nodes on revoked Proxy, and degrade cleanly on throwing label.
      const revocable = Proxy.revocable<Record<string, unknown>>(
        { kind: 'weakness_add', label: '鸣 +1' },
        {},
      );
      revocable.revoke();
      rig.setCurrentTime(5.0);
      const oscBeforeRevoked = rig.oscillators.length;
      const bufBeforeRevoked = rig.bufferSources.length;
      const fltBeforeRevoked = rig.filters.length;
      let revokedRes = true;
      expect(() => {
        revokedRes = audio.playBattleEvent(
          revocable.proxy as unknown as Parameters<NightcodexAudio['playBattleEvent']>[0],
        );
      }).not.toThrow();
      expect(revokedRes).toBe(false);
      expect(rig.oscillators.length).toBe(oscBeforeRevoked);
      expect(rig.bufferSources.length).toBe(bufBeforeRevoked);
      expect(rig.filters.length).toBe(fltBeforeRevoked);

      const throwingEv: Record<string, unknown> = { kind: 'weakness_add' };
      Object.defineProperty(throwingEv, 'label', {
        enumerable: true,
        get() {
          throw new Error('hostile label getter');
        },
      });
      const degraded = captureEvent(
        rig,
        audio,
        6.0,
        throwingEv as unknown as Parameters<NightcodexAudio['playBattleEvent']>[0],
      );
      expect(degraded.played).toBe(true);
      expect(degraded.bufs).toHaveLength(0);
      expect(degraded.oscs.map((o) => o.frequency.value)).toEqual([
        PENTATONIC_D_HZ.G3,
        PENTATONIC_D_HZ.D3,
      ]);
      rig.flushAllSources();

      // TOP1-2: Prototype pollution immunity on label / kind / effectiveness,
      // and non-hit events do NOT eagerly read throwing effectiveness/value getters.
      const proto = Object.prototype as Record<string, unknown>;
      try {
        proto.label = '鸣 +1';
        proto.kind = 'crit';
        proto.effectiveness = 'advantage';

        const plainNoLabel = captureEvent(rig, audio, 7.0, {
          kind: 'weakness_add',
          effectiveness: null,
          value: 1,
        });
        expect(plainNoLabel.played).toBe(true);
        expect(plainNoLabel.bufs).toHaveLength(0);
        expect(
          plainNoLabel.oscs.map((o) => o.frequency.value),
          'TOP1-2: Object.prototype.label must NOT hijack plain weakness_add into status-echo',
        ).toEqual([PENTATONIC_D_HZ.G3, PENTATONIC_D_HZ.D3]);
        rig.flushAllSources();

        expect(
          mapBattleEventToSfx({} as unknown as Parameters<typeof mapBattleEventToSfx>[0]),
        ).toBeNull();
        expect(
          mapBattleEventToSfx(
            { kind: 'hit', value: 10 } as unknown as Parameters<typeof mapBattleEventToSfx>[0],
          ),
        ).toBe('hit-light');
      } finally {
        delete proto.label;
        delete proto.kind;
        delete proto.effectiveness;
      }

      const healWithHostileHitFields: Record<string, unknown> = { kind: 'heal' };
      Object.defineProperty(healWithHostileHitFields, 'effectiveness', {
        enumerable: true,
        get() {
          throw new Error('should not read effectiveness on heal');
        },
      });
      Object.defineProperty(healWithHostileHitFields, 'value', {
        enumerable: true,
        get() {
          throw new Error('should not read value on heal');
        },
      });
      expect(
        mapBattleEventToSfx(
          healWithHostileHitFields as unknown as Parameters<typeof mapBattleEventToSfx>[0],
        ),
      ).toBe('heal');

      // TOP1-3: Mid-voice throw inside status-echo rolls back and disconnects all nodes with 0 active voice leaks
      const origCreateOsc = rig.ctx.createOscillator;
      let oscCreateCount = 0;
      (rig.ctx as unknown as { createOscillator: () => OscillatorNode }).createOscillator = () => {
        oscCreateCount += 1;
        if (oscCreateCount === 2) {
          throw new Error('mid-voice oscillator failure');
        }
        return origCreateOsc.call(rig.ctx);
      };
      try {
        const oscBeforeThrow = rig.oscillators.length;
        const gainBeforeThrow = rig.gains.length;
        rig.setCurrentTime(8.0);
        expect(audio.playBattleEvent(makeWeaknessEvent('鸣 +1'), 'metal')).toBe(false);
        const createdOscs = rig.oscillators.slice(oscBeforeThrow);
        const createdGains = rig.gains.slice(gainBeforeThrow);
        expect(createdOscs.length).toBeGreaterThan(0);
        for (const n of [...createdOscs, ...createdGains]) {
          expect(n.disconnected).toBe(true);
        }
        expect((audio as unknown as { activeVoices: Set<unknown> }).activeVoices.size).toBe(0);
      } finally {
        (rig.ctx as unknown as { createOscillator: () => OscillatorNode }).createOscillator =
          origCreateOsc;
      }
    } finally {
      audio.dispose();
    }
  });
});
