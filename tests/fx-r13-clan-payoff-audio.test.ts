import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
} from '../src/audio/synth';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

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
  }
}

class MockGainNode extends MockNode {
  public readonly gain = new MockParam(1);
}

class MockFilterNode extends MockNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockParam(1000);
  public readonly Q = new MockParam(1);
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
  setState(s: AudioContextState): void;
}

function createMockAudioRig(): MockAudioRig {
  let currentTime = 1.0;
  let state: AudioContextState = 'running';
  const oscillators: MockOscillatorNode[] = [];
  const bufferSources: MockBufferSourceNode[] = [];
  const gains: MockGainNode[] = [];
  const filters: MockFilterNode[] = [];
  const destination = new MockNode();

  const ctx = {
    get currentTime(): number {
      return currentTime;
    },
    get state(): AudioContextState {
      return state;
    },
    sampleRate: 44100,
    destination,
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
    createGain(): MockGainNode {
      const n = new MockGainNode();
      gains.push(n);
      return n;
    },
    createBiquadFilter(): MockFilterNode {
      const n = new MockFilterNode();
      filters.push(n);
      return n;
    },
    createDynamicsCompressor(): MockCompressorNode {
      return new MockCompressorNode();
    },
    createOscillator(): MockOscillatorNode {
      const n = new MockOscillatorNode();
      oscillators.push(n);
      return n;
    },
    createBufferSource(): MockBufferSourceNode {
      const n = new MockBufferSourceNode();
      bufferSources.push(n);
      return n;
    },
    createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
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
    setState(s: AudioContextState) {
      state = s;
    },
  };
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id ?? `ev_${overrides.kind}`,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 14,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function getPeakGain(gains: readonly MockGainNode[]): number {
  let max = 0;
  for (const g of gains) {
    for (const ev of g.gain.events) {
      if (ev.value > max) max = ev.value;
    }
  }
  return max;
}

function getSummedParallelPeak(gains: readonly MockGainNode[]): number {
  let sum = 0;
  for (const g of gains) {
    let localMax = 0;
    for (const ev of g.gain.events) {
      if (ev.value > localMax) localMax = ev.value;
    }
    sum += localMax;
  }
  return sum;
}

function getOscFrequencies(oscs: readonly MockOscillatorNode[]): number[] {
  const freqs: number[] = [];
  for (const osc of oscs) {
    const first = osc.frequency.events[0]?.value ?? osc.frequency.value;
    freqs.push(Math.round(first * 100) / 100);
  }
  return freqs;
}

function getMinLpCutoff(filters: readonly MockFilterNode[]): number {
  const lps = filters
    .filter((f) => f.type === 'lowpass')
    .map((f) => f.frequency.events[0]?.value ?? f.frequency.value);
  return lps.length > 0 ? Math.min(...lps) : Infinity;
}

describe('R13 Track B — Four-clan payoff procedural audio (echo, ember, corrode, seal)', () => {
  it('synthesizes 4 acoustically distinct nocturnal D-minor voices in playBattleEvent while preserving mapBattleEventToSfx and plain weakness_add parity', () => {
    // Locked mapBattleEventToSfx contract stays 100% unchanged
    expect(mapBattleEventToSfx(makeEvent({ kind: 'echo_discharge' }))).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent({ kind: 'ember_recoil' }))).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent({ kind: 'corrode_tick' }))).toBe('weakness-add');
    expect(mapBattleEventToSfx(makeEvent({ kind: 'weakness_add', label: '印 +2' }))).toBe('weakness-add');

    const sampleVoice = (ev: BattleEventView) => {
      const rig = createMockAudioRig();
      const audio = new NightcodexAudio({ createContext: () => rig.ctx });
      expect(audio.unlock()).toBe(true);
      const baseOsc = rig.oscillators.length;
      const baseBuf = rig.bufferSources.length;
      const baseGain = rig.gains.length;
      const baseFlt = rig.filters.length;

      expect(audio.playBattleEvent(ev)).toBe(true);

      const oscs = rig.oscillators.slice(baseOsc);
      const bufs = rig.bufferSources.slice(baseBuf);
      const gains = rig.gains.slice(baseGain);
      const filters = rig.filters.slice(baseFlt);
      audio.dispose();
      return { oscs, bufs, gains, filters };
    };

    const echoVoice = sampleVoice(makeEvent({ kind: 'echo_discharge', value: 16, label: '回声 16' }));
    const emberVoice = sampleVoice(makeEvent({ kind: 'ember_recoil', value: 8, label: '燃血 -8' }));
    const corrodeVoice = sampleVoice(makeEvent({ kind: 'corrode_tick', value: 9, label: '蚀 -9' }));
    const sealVoice = sampleVoice(makeEvent({ kind: 'weakness_add', value: 2, label: '印 +2' }));
    const plainWeakness = sampleVoice(makeEvent({ kind: 'weakness_add', value: 1, label: '易伤 +1' }));
    const plainLightHit = sampleVoice(makeEvent({ kind: 'hit', value: 12, effectiveness: 'neutral' }));

    // 1. Echo discharge: twin-tap D-minor pentatonic bronze chime (A4 -> delayed D5)
    const echoFreqs = getOscFrequencies(echoVoice.oscs);
    expect(echoFreqs).toContain(PENTATONIC_D_HZ.A4);
    expect(echoFreqs).toContain(PENTATONIC_D_HZ.D5);
    expect(echoVoice.oscs.length).toBe(2);
    expect(echoVoice.oscs[1]!.startedAt!).toBeGreaterThan(echoVoice.oscs[0]!.startedAt! + 0.03);
    expect(echoFreqs).not.toEqual(getOscFrequencies(plainLightHit.oscs));

    // 2. Ember recoil: bandpassed crackle noise + warm descending F3->D3 ember sear
    expect(emberVoice.bufs.length).toBeGreaterThanOrEqual(1);
    expect(emberVoice.filters.some((f) => f.type === 'bandpass')).toBe(true);
    expect(getOscFrequencies(emberVoice.oscs)).toContain(PENTATONIC_D_HZ.F3);
    expect(emberVoice.oscs[0]!.frequency.events.some((e) => Math.abs(e.value - PENTATONIC_D_HZ.D3) < 0.1)).toBe(true);

    // 3. Corrode tick: filtered acid hiss noise + damped descending G3->D3 stone drop
    expect(corrodeVoice.bufs.length).toBeGreaterThanOrEqual(1);
    expect(corrodeVoice.filters.some((f) => f.type === 'bandpass')).toBe(true);
    expect(getOscFrequencies(corrodeVoice.oscs)).toContain(PENTATONIC_D_HZ.G3);
    expect(corrodeVoice.bufs.length).toBeGreaterThan(plainWeakness.bufs.length);

    // 4. Seal stamp ('印' label): stone click noise + grounded D3 + fifth A3 overtone
    expect(sealVoice.bufs.length).toBeGreaterThanOrEqual(1);
    const sealFreqs = getOscFrequencies(sealVoice.oscs);
    expect(sealFreqs).toContain(PENTATONIC_D_HZ.D3);
    expect(sealFreqs).toContain(PENTATONIC_D_HZ.A3);

    // Plain weakness_add without '印' stays unchanged (2 triangle taps G3->D3, 0 noise sources)
    expect(plainWeakness.bufs.length).toBe(0);
    expect(getOscFrequencies(plainWeakness.oscs)).toEqual([PENTATONIC_D_HZ.G3, PENTATONIC_D_HZ.D3]);

    // Every clan voice stays strictly low-fatigue & bounded (peak <= 0.12)
    for (const [label, v] of [
      ['echo', echoVoice],
      ['ember', emberVoice],
      ['corrode', corrodeVoice],
      ['seal', sealVoice],
    ] as const) {
      const peak = getPeakGain(v.gains);
      expect(peak, `${label} peak > 0.03`).toBeGreaterThan(0.03);
      expect(peak, `${label} peak <= 0.12`).toBeLessThanOrEqual(0.12);
    }
  });

  it('applies anti-stacking attenuation, onset micro-stagger, and bounded voice eviction on simultaneous clan bursts', () => {
    const rig = createMockAudioRig();
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });
    expect(audio.unlock()).toBe(true);

    const starts: number[] = [];
    const peaks: number[] = [];
    for (let i = 0; i < 4; i++) {
      const prevOsc = rig.oscillators.length;
      const prevGain = rig.gains.length;
      const played = audio.playBattleEvent(
        makeEvent({ id: `burst_echo_${i}`, kind: 'echo_discharge', value: 15, label: '回声 15' }),
      );
      if (played) {
        const addedOscs = rig.oscillators.slice(prevOsc);
        const addedGains = rig.gains.slice(prevGain);
        starts.push(addedOscs[0]!.startedAt!);
        peaks.push(getPeakGain(addedGains));
      }
    }

    // Policy caps burst to 3 voices in 180ms window (4th cleanly dropped, no stack explosion)
    expect(starts.length).toBe(3);
    // Strict micro-stagger between successive simultaneous voices (>= 0.04s)
    expect(starts[1]!).toBeGreaterThanOrEqual(starts[0]! + 0.04);
    expect(starts[2]!).toBeGreaterThanOrEqual(starts[1]! + 0.04);
    // Strict peak attenuation on overlapping voices
    expect(peaks[1]!).toBeLessThan(peaks[0]! * 0.85);
    expect(peaks[2]!).toBeLessThan(peaks[1]! * 0.9);
    for (const p of peaks) {
      expect(p).toBeLessThanOrEqual(0.12);
    }

    // Rapid 30-event stress test stays strictly bounded and dispose() cleans up 100% of nodes
    for (let i = 0; i < 30; i++) {
      rig.setCurrentTime(2.0 + i * 0.25);
      audio.playBattleEvent(
        makeEvent({ id: `stress_${i}`, kind: i % 2 === 0 ? 'corrode_tick' : 'ember_recoil' }),
      );
    }
    audio.dispose();
    for (const g of rig.gains) {
      expect(g.disconnected).toBe(true);
    }
    for (const f of rig.filters) {
      expect(f.disconnected).toBe(true);
    }
  });

  it('softens both peak gain (<= 0.80x) and filter cutoffs under reducedStimulus across all 4 clan payoff voices', () => {
    const cases: readonly BattleEventView[] = [
      makeEvent({ kind: 'echo_discharge', label: '回声 14' }),
      makeEvent({ kind: 'ember_recoil', label: '燃血 -8' }),
      makeEvent({ kind: 'corrode_tick', label: '蚀 -9' }),
      makeEvent({ kind: 'weakness_add', label: '印 +2' }),
    ];

    for (const ev of cases) {
      const run = (reducedStimulus: boolean) => {
        const rig = createMockAudioRig();
        const audio = new NightcodexAudio({
          createContext: () => rig.ctx,
          reducedStimulus,
        });
        audio.unlock();
        const baseGain = rig.gains.length;
        const baseFlt = rig.filters.length;
        expect(audio.playBattleEvent(ev, 'fire')).toBe(true);
        const peak = getPeakGain(rig.gains.slice(baseGain));
        const minLp = getMinLpCutoff(rig.filters.slice(baseFlt));
        audio.dispose();
        return { peak, minLp };
      };

      const full = run(false);
      const calm = run(true);
      expect(calm.peak, `${ev.kind} calm peak <= 0.80x full`).toBeLessThanOrEqual(full.peak * 0.8 + 1e-6);
      expect(calm.minLp, `${ev.kind} calm LP strictly lower than full`).toBeLessThan(full.minLp);
    }
  });

  it('returns false with 0 nodes when locked, muted, suspended, or disposed, and clamps extreme/NaN delays', () => {
    const rig = createMockAudioRig();
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });

    // Locked -> 0 nodes
    expect(audio.playBattleEvent(makeEvent({ kind: 'echo_discharge' }))).toBe(false);
    expect(rig.oscillators.length).toBe(0);

    audio.unlock();
    audio.setMuted(true);
    expect(audio.playBattleEvent(makeEvent({ kind: 'ember_recoil' }))).toBe(false);
    expect(rig.oscillators.length).toBe(0);

    audio.setMuted(false);
    rig.setState('suspended');
    expect(audio.playBattleEvent(makeEvent({ kind: 'corrode_tick' }))).toBe(false);
    expect(rig.oscillators.length).toBe(0);

    rig.setState('running');
    // Delay clamping: huge delay clamped to <= currentTime + 0.85s, NaN -> 0
    const beforeClamp = rig.oscillators.length;
    expect(audio.playBattleEvent(makeEvent({ kind: 'echo_discharge' }), undefined, 99)).toBe(true);
    expect(rig.oscillators[beforeClamp]!.startedAt!).toBeLessThanOrEqual(1.0 + 0.85 + 1e-4);

    rig.setCurrentTime(3.0);
    const beforeNan = rig.oscillators.length;
    expect(audio.playBattleEvent(makeEvent({ kind: 'weakness_add', label: '印 +1' }), undefined, Number.NaN)).toBe(true);
    expect(rig.oscillators[beforeNan]!.startedAt!).toBeCloseTo(3.0, 4);

    // Silent miss stays false
    expect(audio.playBattleEvent(makeEvent({ kind: 'miss' }))).toBe(false);

    // Disposed -> false with 0 new nodes
    audio.dispose();
    const afterDisposeOsc = rig.oscillators.length;
    expect(audio.playBattleEvent(makeEvent({ kind: 'echo_discharge' }))).toBe(false);
    expect(rig.oscillators.length).toBe(afterDisposeOsc);
  });

  it('[5-Cat P1-6] keeps true summed parallel peak <= 0.11, routes noise through voice LP, shares one combined 3-voice clan burst cap, and coordinates with CombatBurstLimiter', () => {
    // 1. Summed parallel gain <= 0.11 & bandpass noise connects through LP (not straight to sfxGain)
    const clanEvents: readonly BattleEventView[] = [
      makeEvent({ kind: 'ember_recoil', label: '燃血 -8' }),
      makeEvent({ kind: 'corrode_tick', label: '蚀 -9' }),
      makeEvent({ kind: 'weakness_add', label: '印 +2' }),
    ];
    for (const ev of clanEvents) {
      const rig = createMockAudioRig();
      const audio = new NightcodexAudio({ createContext: () => rig.ctx });
      audio.unlock();
      const baseGain = rig.gains.length;
      const baseFlt = rig.filters.length;
      expect(audio.playBattleEvent(ev)).toBe(true);
      const gains = rig.gains.slice(baseGain);
      const filters = rig.filters.slice(baseFlt);
      expect(
        getSummedParallelPeak(gains),
        `${ev.kind} true summed parallel peak must stay <= 0.11`,
      ).toBeLessThanOrEqual(0.11 + 1e-4);
      const lp = filters.find((f) => f.type === 'lowpass');
      const bp = filters.find((f) => f.type === 'bandpass');
      expect(lp).toBeDefined();
      expect(bp).toBeDefined();
      // Noise gain fed by bp must connect into lp (NOT directly to sfxGain)
      const noiseGain = bp!.connections[0] as MockGainNode | undefined;
      expect(noiseGain).toBeDefined();
      expect(noiseGain!.connections).toContain(lp);
      audio.dispose();
    }

    // 2. Shared combined clan bucket caps 4 distinct simultaneous clan procs to 3 voices (not 4 or 12)
    const mixRig = createMockAudioRig();
    const mixAudio = new NightcodexAudio({ createContext: () => mixRig.ctx });
    mixAudio.unlock();
    const mixed: readonly BattleEventView[] = [
      makeEvent({ id: 'm1', kind: 'echo_discharge', label: '回声 14' }),
      makeEvent({ id: 'm2', kind: 'ember_recoil', label: '燃血 -8' }),
      makeEvent({ id: 'm3', kind: 'corrode_tick', label: '蚀 -9' }),
      makeEvent({ id: 'm4', kind: 'weakness_add', label: '印 +2' }),
    ];
    const results = mixed.map((ev) => mixAudio.playBattleEvent(ev));
    expect(results.filter(Boolean).length).toBe(3);
    mixAudio.dispose();

    // 3. Registers & ducks via CombatBurstLimiter during saturated combat burst
    const isoRig = createMockAudioRig();
    const isoAudio = new NightcodexAudio({ createContext: () => isoRig.ctx });
    isoAudio.unlock();
    const isoBase = isoRig.gains.length;
    isoAudio.playBattleEvent(makeEvent({ kind: 'echo_discharge' }));
    const soloPeak = getPeakGain(isoRig.gains.slice(isoBase));
    isoAudio.dispose();

    const busyRig = createMockAudioRig();
    const busyAudio = new NightcodexAudio({ createContext: () => busyRig.ctx });
    busyAudio.unlock();
    busyAudio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate', relation: 'advantage', isCrit: true });
    busyAudio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral', isCrit: false });
    busyAudio.playCue('shield-break', { element: 'water' });
    const busyBase = busyRig.gains.length;
    expect(busyAudio.playBattleEvent(makeEvent({ kind: 'echo_discharge' }))).toBe(true);
    const busyPeak = getPeakGain(busyRig.gains.slice(busyBase));
    expect(busyPeak).toBeLessThan(soloPeak * 0.96);
    busyAudio.dispose();
  });

  it('[5-Cat P1-3] softens peak gain (<= 0.80x) and filter cutoffs under reducedStimulus across all 9 remaining cues', () => {
    const cues: ReadonlyArray<{
      readonly name: string;
      readonly invoke: (a: NightcodexAudio) => boolean;
      readonly hasFilter: boolean;
    }> = [
      { name: 'hit-light', invoke: (a) => a.playCue('hit-light', { element: 'fire' }), hasFilter: true },
      { name: 'heal', invoke: (a) => a.playCue('heal'), hasFilter: false },
      { name: 'bind-cast', invoke: (a) => a.playCue('bind-cast'), hasFilter: true },
      { name: 'bind-success', invoke: (a) => a.playCue('bind-success'), hasFilter: true },
      { name: 'bind-fail', invoke: (a) => a.playCue('bind-fail'), hasFilter: true },
      { name: 'card-flip', invoke: (a) => a.playCue('card-flip'), hasFilter: true },
      { name: 'unlock-chime', invoke: (a) => a.playCue('unlock-chime'), hasFilter: true },
      { name: 'level-up', invoke: (a) => a.playLevelUpCue(), hasFilter: true },
      { name: 'secret-reveal', invoke: (a) => a.playSecretRevealSfx(), hasFilter: true },
    ];

    for (const c of cues) {
      const sample = (reducedStimulus: boolean) => {
        const rig = createMockAudioRig();
        const audio = new NightcodexAudio({ createContext: () => rig.ctx, reducedStimulus });
        audio.unlock();
        const g0 = rig.gains.length;
        const f0 = rig.filters.length;
        expect(c.invoke(audio), `${c.name}(calm=${reducedStimulus}) plays`).toBe(true);
        const gains = rig.gains.slice(g0);
        const filters = rig.filters.slice(f0);
        // Ignore fixed internal mix gains (like bind-cast 0.56/0.44 constant mix inputs) by reading ramp peaks
        let maxRampPeak = 0;
        for (const g of gains) {
          for (const ev of g.gain.events) {
            if (ev.op === 'linear' && ev.value > maxRampPeak) {
              maxRampPeak = ev.value;
            }
          }
        }
        const maxFilterFreq = filters.reduce((acc, f) => {
          const v = f.frequency.events[0]?.value ?? f.frequency.value;
          return Math.max(acc, v);
        }, 0);
        audio.dispose();
        return { maxRampPeak, maxFilterFreq };
      };

      const full = sample(false);
      const calm = sample(true);
      expect(calm.maxRampPeak, `${c.name}: calm peak <= 0.80x full`).toBeLessThanOrEqual(
        full.maxRampPeak * 0.8 + 1e-6,
      );
      if (c.hasFilter) {
        expect(calm.maxFilterFreq, `${c.name}: calm filter cutoff strictly softened`).toBeLessThan(
          full.maxFilterFreq,
        );
      }
    }
  });

  it('[5-Cat P2-3] applies cross-cue onset micro-stagger when bind-fail collides with an elemental combat hit', () => {
    const rig = createMockAudioRig();
    const audio = new NightcodexAudio({ createContext: () => rig.ctx });
    audio.unlock();

    expect(
      audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral', isCrit: false }),
    ).toBe(true);
    const prevOsc = rig.oscillators.length;
    expect(audio.playCue('bind-fail')).toBe(true);
    const bindFailStart = rig.oscillators[prevOsc]!.startedAt!;
    // Must micro-stagger past currentTime (1.0s) by >= 0.02s instead of sample-colliding at 1.0s
    expect(bindFailStart).toBeGreaterThanOrEqual(1.0 + 0.02);
    audio.dispose();
  });

  it('[5-Cat P1-5] separates Seal-clan weakness_add ("印") from plain weakness_add in ExploreScene beat-dedup key', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const idx = sceneSrc.indexOf("mappedCue === 'weakness-add'");
    expect(idx).toBeGreaterThan(0);
    const slice = sceneSrc.slice(idx, idx + 420);
    expect(slice).toContain("'印'");
    expect(slice).toContain('clan_seal');
  });
});
