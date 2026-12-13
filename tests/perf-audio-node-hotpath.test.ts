import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Element as ElementId } from '../src/data/types';
import { NightcodexAudio, PENTATONIC_D_HZ, type SfxCueId } from '../src/audio/synth';
import { findForbiddenTerm } from '../src/data/index';

// =============================================================================
// High-Precision Deterministic WebAudio Mock (Strict TS, Zero `any`)
// =============================================================================

interface ParamEvent {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public value: number;
  public readonly events: ParamEvent[] = [];

  constructor(initialValue: number) {
    this.value = initialValue;
  }

  public setValueAtTime(value: number, time: number): MockAudioParam {
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): MockAudioParam {
    this.events.push({ kind: 'linear', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): MockAudioParam {
    this.events.push({ kind: 'exp', value, time });
    return this;
  }

  public cancelScheduledValues(startTime: number): MockAudioParam {
    let keepCount = 0;
    for (let i = 0; i < this.events.length; i += 1) {
      const ev = this.events[i];
      if (ev !== undefined && ev.time < startTime) {
        this.events[keepCount] = ev;
        keepCount += 1;
      }
    }
    this.events.length = keepCount;
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    const held = this.evaluateAt(cancelTime);
    this.cancelScheduledValues(cancelTime);
    this.events.push({ kind: 'set', value: held, time: cancelTime });
    return this;
  }

  public evaluateAt(time: number): number {
    if (this.events.length === 0) {
      return this.value;
    }
    let curVal = this.value;
    let curTime = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.events.length; i += 1) {
      const ev = this.events[i];
      if (ev === undefined) {
        continue;
      }
      if (ev.kind === 'set') {
        if (time < ev.time) {
          return curVal;
        }
        curVal = ev.value;
        curTime = ev.time;
      } else {
        if (time <= ev.time) {
          if (!Number.isFinite(curTime) || ev.time <= curTime) {
            return ev.value;
          }
          const ratio = Math.max(0, Math.min(1, (time - curTime) / (ev.time - curTime)));
          if (ev.kind === 'linear') {
            return curVal + (ev.value - curVal) * ratio;
          }
          if (curVal > 0 && ev.value > 0) {
            return curVal * Math.pow(ev.value / curVal, ratio);
          }
          return curVal + (ev.value - curVal) * ratio;
        }
        curVal = ev.value;
        curTime = ev.time;
      }
    }
    return curVal;
  }
}

class MockAudioNode {
  public readonly kind: string;
  public readonly connections = new Set<unknown>();
  public readonly everConnectedTo = new Set<unknown>();
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect<T>(dest: T): T {
    this.connections.add(dest);
    this.everConnectedTo.add(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.connections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam(1);

  constructor() {
    super('gain');
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam(350);
  public readonly Q = new MockAudioParam(1);
  public readonly gain = new MockAudioParam(0);
  public readonly detune = new MockAudioParam(0);

  constructor() {
    super('biquadFilter');
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold = new MockAudioParam(-24);
  public readonly knee = new MockAudioParam(30);
  public readonly ratio = new MockAudioParam(12);
  public readonly attack = new MockAudioParam(0.003);
  public readonly release = new MockAudioParam(0.25);

  constructor() {
    super('compressor');
  }
}

interface EndedSource extends MockAudioNode {
  startTime: number | null;
  stopTime: number | null;
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements EndedSource {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam(440);
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  constructor() {
    super('oscillator');
  }

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when = 0): void {
    this.stopTime = when;
  }

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockBufferSourceNode extends MockAudioNode implements EndedSource {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, _offset?: number, duration?: number): void {
    this.startTime = when;
    if (duration !== undefined) {
      this.stopTime = when + duration;
    }
  }

  public stop(when = 0): void {
    this.stopTime = when;
  }

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockAudioBuffer {
  public readonly sampleRate: number;
  public readonly length: number;
  public readonly duration: number;
  public readonly numberOfChannels: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = [];
    for (let i = 0; i < channels; i += 1) {
      this.channels.push(new Float32Array(length));
    }
  }

  public getChannelData(idx: number): Float32Array {
    const ch = this.channels[idx];
    if (ch === undefined) {
      throw new RangeError(`Channel ${idx} out of range`);
    }
    return ch;
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public sampleRate: number;
  public currentTime: number;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly filters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly sources: EndedSource[] = [];
  public readonly buffers: MockAudioBuffer[] = [];
  public closeCalls = 0;
  public failOscillatorAfter: number | null = null;
  public failCompressor = false;

  constructor(sampleRate = 48000, initialTimeSec = 1.0) {
    this.sampleRate = sampleRate;
    this.currentTime = initialTimeSec;
  }

  public advanceTime(dtSec: number): void {
    this.currentTime += dtSec;
  }

  public createGain(): GainNode {
    const node = new MockGainNode();
    this.gains.push(node);
    return node as unknown as GainNode;
  }

  public createBiquadFilter(): BiquadFilterNode {
    const node = new MockBiquadFilterNode();
    this.filters.push(node);
    return node as unknown as BiquadFilterNode;
  }

  public createDynamicsCompressor(): DynamicsCompressorNode {
    if (this.failCompressor) {
      throw new Error('Injected compressor creation failure');
    }
    return new MockCompressorNode() as unknown as DynamicsCompressorNode;
  }

  public createOscillator(): OscillatorNode {
    if (this.failOscillatorAfter !== null) {
      if (this.failOscillatorAfter <= 0) {
        throw new Error('Injected oscillator creation failure');
      }
      this.failOscillatorAfter -= 1;
    }
    const node = new MockOscillatorNode();
    this.oscillators.push(node);
    this.sources.push(node);
    return node as unknown as OscillatorNode;
  }

  public createBufferSource(): AudioBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    this.sources.push(node);
    return node as unknown as AudioBufferSourceNode;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const buf = new MockAudioBuffer(channels, length, sampleRate);
    this.buffers.push(buf);
    return buf as unknown as AudioBuffer;
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public flushEndedFrom(startIndex: number): void {
    for (let i = startIndex; i < this.sources.length; i += 1) {
      this.sources[i]?.triggerEnded();
    }
  }
}

interface SynthInternalsView {
  readonly whiteNoiseBuffer: AudioBuffer | null;
  readonly pinkNoiseBuffer: AudioBuffer | null;
  readonly sfxGain: GainNode | null;
  readonly staticSfxFilters: ReadonlyMap<string, BiquadFilterNode>;
  readonly staticSfxFilterSeenKeys: ReadonlySet<string>;
  readonly onsetScratch?: { effectiveSec: number; collided: boolean };
  readonly activeElementalCtx?: AudioContext | null;
  readonly activeElementalDest?: GainNode | null;
  readonly activeElementalNodes?: AudioNode[] | null;
  readonly boundAcquireElementalStaticFilter?: (
    type: BiquadFilterType,
    freqHz: number,
    q: number,
    filterStartSec?: number,
  ) => BiquadFilterNode;
  readonly resolveCombatOnsetMicroStagger: (
    scheduledSec: number,
    nowCtx: number,
  ) => { effectiveSec: number; collided: boolean };
  readonly planCueAntiStack: (
    cue: string,
    scheduledSec: number,
    nowCtx: number,
    element: ElementId | undefined,
  ) => unknown;
}

function viewInternals(audio: NightcodexAudio): SynthInternalsView {
  return audio as unknown as SynthInternalsView;
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

// =============================================================================
// Audio Node & Allocation Hotpath Optimization Verification Suite
// =============================================================================

describe('Audio Synth WebAudio Node & Hotpath Allocation Optimization', () => {
  it('reuses deterministic white/pink noise buffers per AudioContext via WeakMap, invalidates on sampleRate change, and evicts on dispose() / init failure', () => {
    const sharedCtx = new MockAudioContext(48000, 1.0);

    // 1. First unlock generates 1.5s white + 4.0s pink buffers (2 createBuffer calls)
    const audioA = new NightcodexAudio({ createContext: () => sharedCtx.asAudioContext() });
    expect(audioA.unlock()).toBe(true);
    expect(sharedCtx.buffers).toHaveLength(2);
    const internalsA = viewInternals(audioA);
    const whiteA = requireDefined(internalsA.whiteNoiseBuffer, 'audioA whiteNoiseBuffer');
    const pinkA = requireDefined(internalsA.pinkNoiseBuffer, 'audioA pinkNoiseBuffer');
    expect(whiteA.length).toBe(Math.round(48000 * 1.5));
    expect(pinkA.length).toBe(Math.round(48000 * 4.0));

    // 2. Second instance on the same live AudioContext hits WeakMap cache with 0 createBuffer() calls
    const audioB = new NightcodexAudio({ createContext: () => sharedCtx.asAudioContext() });
    expect(audioB.unlock()).toBe(true);
    expect(sharedCtx.buffers).toHaveLength(2);
    const internalsB = viewInternals(audioB);
    expect(internalsB.whiteNoiseBuffer).toBe(whiteA);
    expect(internalsB.pinkNoiseBuffer).toBe(pinkA);

    // 3. Changing sampleRate on a live context invalidates cache cleanly and sizes buffers accurately
    sharedCtx.sampleRate = 44100;
    const audioRateChange = new NightcodexAudio({
      createContext: () => sharedCtx.asAudioContext(),
    });
    expect(audioRateChange.unlock()).toBe(true);
    expect(sharedCtx.buffers).toHaveLength(4);
    const internalsRate = viewInternals(audioRateChange);
    expect(internalsRate.whiteNoiseBuffer).not.toBe(whiteA);
    expect(internalsRate.whiteNoiseBuffer?.length).toBe(Math.round(44100 * 1.5));
    expect(internalsRate.pinkNoiseBuffer?.length).toBe(Math.round(44100 * 4.0));

    // 4. dispose() explicitly evicts the WeakMap entry so subsequent unlock regenerates fresh buffers
    audioA.dispose();
    sharedCtx.state = 'running';
    const audioAfterDispose = new NightcodexAudio({
      createContext: () => sharedCtx.asAudioContext(),
    });
    expect(audioAfterDispose.unlock()).toBe(true);
    expect(sharedCtx.buffers).toHaveLength(6);

    audioB.dispose();
    audioRateChange.dispose();
    audioAfterDispose.dispose();

    // 5. Mid-initializeGraph failure rolls back cleanly without retaining buffers or leaking context
    const failCtx = new MockAudioContext(48000, 1.0);
    failCtx.failCompressor = true;
    const audioFail = new NightcodexAudio({ createContext: () => failCtx.asAudioContext() });
    expect(audioFail.unlock()).toBe(false);
    expect(failCtx.closeCalls).toBe(1);
    expect(failCtx.buffers).toHaveLength(0);
    audioFail.dispose();
  });

  it('reduces bind-cast GainNode count from 3 to 2 via exact linear factorization with bit-equivalent gain curves across normal, delayed, and calm modes', () => {
    const ctx = new MockAudioContext(48000, 2.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const sfxGain = requireDefined(viewInternals(audio).sfxGain, 'sfxGain') as unknown as MockGainNode;

    // 1. Normal mode: exactly 2 oscillators, 1 swept lowpass filter, 2 GainNodes (down from 3)
    const t0 = ctx.currentTime;
    const o0 = ctx.oscillators.length;
    const f0 = ctx.filters.length;
    const g0 = ctx.gains.length;
    const s0 = ctx.sources.length;
    expect(audio.playCue('bind-cast')).toBe(true);

    const oscs = ctx.oscillators.slice(o0);
    const filters = ctx.filters.slice(f0);
    const gains = ctx.gains.slice(g0);
    expect(oscs).toHaveLength(2);
    expect(filters).toHaveLength(1);
    expect(gains).toHaveLength(2);

    const lp = requireDefined(filters[0], 'bind-cast lp');
    const swellGain = requireDefined(gains[0], 'bind-cast swellGain');
    const secondaryMixGain = requireDefined(gains[1], 'bind-cast secondaryMixGain');
    const primaryOsc = requireDefined(oscs[0], 'bind-cast primary D4 osc');
    const secondaryOsc = requireDefined(oscs[1], 'bind-cast secondary A4 osc');

    // Exact graph topology: primary D4 connects directly to lp; secondary A4 routes through secondaryMixGain -> lp
    expect(primaryOsc.frequency.evaluateAt(t0)).toBeCloseTo(PENTATONIC_D_HZ.D4, 6);
    expect(secondaryOsc.frequency.evaluateAt(t0)).toBeCloseTo(PENTATONIC_D_HZ.A4, 6);
    expect(primaryOsc.connections.has(lp)).toBe(true);
    expect(primaryOsc.connections.has(secondaryMixGain)).toBe(false);
    expect(secondaryOsc.connections.has(secondaryMixGain)).toBe(true);
    expect(secondaryMixGain.connections.has(lp)).toBe(true);
    expect(lp.connections.has(swellGain)).toBe(true);
    expect(swellGain.connections.has(sfxGain)).toBe(true);

    // Exact linear equivalence at peak (t0 + 0.34) and mid-ramp:
    // Legacy: D4 * 0.56 * swell(t) + A4 * 0.44 * swell(t) where peak swell = 0.095
    // Factored: (D4 * 1.0 + A4 * (0.44/0.56)) * (0.56 * swell(t))
    const samplePeakT = t0 + 0.34;
    const d4Peak = swellGain.gain.evaluateAt(samplePeakT);
    const a4Peak = secondaryMixGain.gain.evaluateAt(samplePeakT) * d4Peak;
    expect(d4Peak).toBeCloseTo(0.56 * 0.095, 9);
    expect(a4Peak).toBeCloseTo(0.44 * 0.095, 9);
    expect(d4Peak + a4Peak).toBeCloseTo(0.095, 9);

    // Verify exact ratio AND exact exponential tail parity across [t0, t0 + 0.425] (including [Audit-L2] -80dB floor)
    for (const dt of [0.05, 0.17, 0.34, 0.38, 0.425]) {
      const ts = t0 + dt;
      const gPrimary = swellGain.gain.evaluateAt(ts);
      const gSecondary = secondaryMixGain.gain.evaluateAt(ts) * gPrimary;
      expect(gSecondary / gPrimary).toBeCloseTo(0.44 / 0.56, 9);
    }
    const gTailPrimary = swellGain.gain.evaluateAt(t0 + 0.425);
    const gTailSecondary = secondaryMixGain.gain.evaluateAt(t0 + 0.425) * gTailPrimary;
    expect(
      gTailPrimary + gTailSecondary,
      '[L2] bind-cast -80dB tail combined gain must equal MIN_EXP_GAIN (0.0001)',
    ).toBeCloseTo(0.0001, 9);
    const midDecayFrac = (0.38 - 0.34) / (0.425 - 0.34);
    const expectedLegacyMidDecay = 0.095 * (0.0001 / 0.095) ** midDecayFrac;
    const gMidPrimary = swellGain.gain.evaluateAt(t0 + 0.38);
    const gMidSecondary = secondaryMixGain.gain.evaluateAt(t0 + 0.38) * gMidPrimary;
    expect(
      gMidPrimary + gMidSecondary,
      '[L2] bind-cast mid-decay combined gain must match legacy curve within 1e-9',
    ).toBeCloseTo(expectedLegacyMidDecay, 9);

    // Verify LP sweep stays untouched (300Hz -> 1400Hz)
    expect(lp.frequency.evaluateAt(t0)).toBeCloseTo(300, 4);
    expect(lp.frequency.evaluateAt(t0 + 0.42)).toBeCloseTo(1400, 4);

    // Clean onended teardown disconnects all 5 nodes
    ctx.flushEndedFrom(s0);
    for (const node of [...oscs, ...filters, ...gains]) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.connections.size).toBe(0);
    }

    // 2. Delayed + reducedStimulus mode: preserves MIN_EXP_GAIN pre-start floor and 0.78x gain / 0.72x LP calm scaling
    ctx.advanceTime(1.0);
    const tCalm = ctx.currentTime + 0.3;
    const fCalm0 = ctx.filters.length;
    const gCalm0 = ctx.gains.length;
    const sCalm0 = ctx.sources.length;
    expect(audio.playCue('bind-cast', { delaySec: 0.3, reducedStimulus: true })).toBe(true);
    const calmGains = ctx.gains.slice(gCalm0);
    const calmLp = requireDefined(ctx.filters[fCalm0], 'calm bind-cast lp');
    expect(calmGains).toHaveLength(2);
    for (const g of calmGains) {
      expect(g.gain.value).toBeCloseTo(0.0001, 6);
    }
    const calmSwell = requireDefined(calmGains[0], 'calm swellGain');
    const calmSec = requireDefined(calmGains[1], 'calm secondaryMixGain');
    const calmD4Peak = calmSwell.gain.evaluateAt(tCalm + 0.34);
    const calmA4Peak = calmSec.gain.evaluateAt(tCalm + 0.34) * calmD4Peak;
    expect(calmD4Peak + calmA4Peak).toBeCloseTo(0.095 * 0.78, 9);
    expect(calmLp.frequency.evaluateAt(tCalm)).toBeCloseTo(300 * 0.72, 4);
    expect(calmLp.frequency.evaluateAt(tCalm + 0.42)).toBeCloseTo(1400 * 0.72, 4);
    ctx.flushEndedFrom(sCalm0);

    audio.dispose();
  });

  it('short-circuits all 5 SFX entry points with 0 WebAudio node allocations when masterVolume <= 0 and recovers immediately when raised', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    audio.setMasterVolume(0);
    expect(audio.getMasterVolume()).toBe(0);

    const o0 = ctx.oscillators.length;
    const b0 = ctx.bufferSources.length;
    const f0 = ctx.filters.length;
    const g0 = ctx.gains.length;

    expect(audio.playCue('hit-heavy', { element: 'fire' })).toBe(false);
    expect(audio.playCue('bind-cast')).toBe(false);
    expect(
      audio.playBattleEvent({ kind: 'weakness_add', effectiveness: null, value: 1 }, 'metal'),
    ).toBe(false);
    expect(
      audio.playBattleEvent(
        { kind: 'ember_recoil', effectiveness: null, value: 6, label: '燃血 -6' },
        'fire',
      ),
    ).toBe(false);
    expect(audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy' })).toBe(false);
    expect(audio.playLevelUpCue()).toBe(false);
    expect(audio.playSecretRevealSfx()).toBe(false);

    expect(ctx.oscillators.length).toBe(o0);
    expect(ctx.bufferSources.length).toBe(b0);
    expect(ctx.filters.length).toBe(f0);
    expect(ctx.gains.length).toBe(g0);

    // [Audit-N4] Ambience guqin harmonic loop must also allocate 0 WebAudio nodes when masterVolume <= 0
    vi.useFakeTimers();
    try {
      audio.startAmbience('normal');
      const ambO0 = ctx.oscillators.length;
      const ambF0 = ctx.filters.length;
      const ambG0 = ctx.gains.length;
      vi.advanceTimersByTime(30_000);
      expect(
        ctx.oscillators.length,
        '[N4] ambience guqin timer must allocate 0 oscillators when masterVolume <= 0',
      ).toBe(ambO0);
      expect(ctx.filters.length).toBe(ambF0);
      expect(ctx.gains.length).toBe(ambG0);
    } finally {
      audio.stopAmbience();
      vi.useRealTimers();
    }

    // Restoring masterVolume > 0 resumes normal audio scheduling immediately
    audio.setMasterVolume(0.75);
    expect(audio.playCue('bind-cast')).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'metal', tier: 'light' })).toBe(true);
    expect(audio.playLevelUpCue()).toBe(true);
    expect(audio.playSecretRevealSfx()).toBe(true);
    expect(ctx.oscillators.length).toBeGreaterThan(o0);
    expect(ctx.gains.length).toBeGreaterThan(g0);

    audio.dispose();
  });

  it('reuses a single pre-allocated onsetScratch object across resolveCombatOnsetMicroStagger paths without aliasing combat stagger or horizon attenuation', () => {
    const ctx = new MockAudioContext(48000, 3.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);
    expect(internals.onsetScratch).toBeDefined();

    // 1. Direct identity verification across non-colliding, staggered, and horizon-collided paths
    const r1 = internals.resolveCombatOnsetMicroStagger(3.0, 3.0);
    expect(r1).toBe(internals.onsetScratch);
    expect(r1.effectiveSec).toBeCloseTo(3.0, 6);
    expect(r1.collided).toBe(false);

    // Seed an onset at 3.0s via elemental hit, then resolve another at 3.0s -> staggered by +22ms
    expect(audio.playElementalCombatSfx({ element: 'water', tier: 'light', delaySec: 0 })).toBe(
      true,
    );
    const r2 = internals.resolveCombatOnsetMicroStagger(3.0, 3.0);
    expect(r2).toBe(r1);
    expect(r2.effectiveSec).toBeCloseTo(3.022, 6);
    expect(r2.collided).toBe(false);

    // Horizon collision at MAX_SFX_DELAY_SEC = 0.85s returns exact same scratch with collided = true
    expect(audio.playElementalCombatSfx({ element: 'wood', tier: 'light', delaySec: 0.85 })).toBe(
      true,
    );
    const r3 = internals.resolveCombatOnsetMicroStagger(3.85, 3.0);
    expect(r3).toBe(r1);
    expect(r3.effectiveSec).toBeCloseTo(3.85, 6);
    expect(r3.collided).toBe(true);

    // 2. End-to-end hit-light horizon collision attenuates peak by exact 0.7x without scratch corruption
    ctx.advanceTime(2.0);
    const gSoloStart = ctx.gains.length;
    expect(audio.playCue('hit-light', { element: 'earth', delaySec: 0 })).toBe(true);
    const soloPeak = Math.max(
      ...ctx.gains.slice(gSoloStart).flatMap((g) => g.gain.events.map((e) => e.value)),
    );

    ctx.advanceTime(2.0);
    expect(audio.playElementalCombatSfx({ element: 'fire', tier: 'light', delaySec: 0.85 })).toBe(
      true,
    );
    const gColStart = ctx.gains.length;
    expect(audio.playCue('hit-light', { element: 'earth', delaySec: 0.85 })).toBe(true);
    const collidedPeak = Math.max(
      ...ctx.gains.slice(gColStart).flatMap((g) => g.gain.events.map((e) => e.value)),
    );
    expect(collidedPeak / soloPeak).toBeCloseTo(0.7, 2);

    audio.dispose();
  });

  it('uses pre-bound static filter acquirer in elemental combat with clean error rollback, while keeping calmGain/calmLp and slabLp strictly transient', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    // Pre-bound acquirer function is allocated once on the instance
    const acquirerRef = requireDefined(
      internals.boundAcquireElementalStaticFilter,
      'boundAcquireElementalStaticFilter',
    );
    expect(typeof acquirerRef).toBe('function');

    // Outside an active transaction, active elemental state pointers stay null
    expect(internals.activeElementalCtx).toBeNull();
    expect(internals.activeElementalDest).toBeNull();
    expect(internals.activeElementalNodes).toBeNull();
    expect(() => acquirerRef('lowpass', 1200, 0.8)).toThrow();

    // Warm up metal heavy advantage + crit + shieldAbsorbed (7 filters -> 3 steady-state = -57.1%)
    const filterCounts: number[] = [];
    for (let rep = 0; rep < 4; rep += 1) {
      ctx.advanceTime(0.4);
      const fStart = ctx.filters.length;
      const sStart = ctx.sources.length;
      expect(
        audio.playElementalCombatSfx({
          element: 'metal',
          tier: 'heavy',
          relation: 'advantage',
          isCrit: true,
          shieldAbsorbed: true,
        }),
      ).toBe(true);
      filterCounts.push(ctx.filters.length - fStart);
      ctx.flushEndedFrom(sStart);
    }
    const metalWarmFilters = requireDefined(filterCounts[0], 'hit 1 filters');
    const metalSteadyFilters = requireDefined(filterCounts[2], 'hit 3 filters');
    expect(metalWarmFilters).toBe(7);
    expect(metalSteadyFilters).toBe(3);
    expect(filterCounts[3]).toBe(3);
    expect(internals.boundAcquireElementalStaticFilter).toBe(acquirerRef);

    // Mid-voice oscillator throw rolls back transaction cleanly AND restores activeElemental* fields to null
    ctx.advanceTime(0.4);
    const sFail = ctx.sources.length;
    const fFail = ctx.filters.length;
    const gFail = ctx.gains.length;
    ctx.failOscillatorAfter = 1;
    expect(audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy' })).toBe(false);
    ctx.failOscillatorAfter = null;
    expect(internals.activeElementalCtx).toBeNull();
    expect(internals.activeElementalDest).toBeNull();
    expect(internals.activeElementalNodes).toBeNull();
    for (const node of [
      ...ctx.sources.slice(sFail),
      ...ctx.filters.slice(fFail),
      ...ctx.gains.slice(gFail),
    ]) {
      expect(node.connections.size).toBe(0);
    }

    // Calm mode keeps calmGain & calmLp strictly transient (never promoted to staticSfxFilters)
    audio.setReducedStimulus(true);
    const cachedBeforeCalm = internals.staticSfxFilters.size;
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.4);
      const fCalm = ctx.filters.length;
      const gCalm = ctx.gains.length;
      const sCalm = ctx.sources.length;
      expect(audio.playElementalCombatSfx({ element: 'fire', tier: 'light' })).toBe(true);
      const newFilters = ctx.filters.slice(fCalm);
      const newGains = ctx.gains.slice(gCalm);
      expect(newFilters.length).toBeGreaterThanOrEqual(1);
      expect(newGains.length).toBeGreaterThanOrEqual(1);
      ctx.flushEndedFrom(sCalm);
      for (const node of [...newFilters, ...newGains]) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.connections.size).toBe(0);
      }
    }
    expect(internals.staticSfxFilters.size).toBe(cachedBeforeCalm);

    // secret-reveal keeps slabLp strictly transient across repeated calls
    audio.setReducedStimulus(false);
    const cachedBeforeSecret = internals.staticSfxFilters.size;
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.5);
      const fSec = ctx.filters.length;
      const sSec = ctx.sources.length;
      expect(audio.playSecretRevealSfx()).toBe(true);
      const secFilters = ctx.filters.slice(fSec);
      expect(secFilters).toHaveLength(3); // crunchBp, slabLp, shimmerLp
      ctx.flushEndedFrom(sSec);
      for (const flt of secFilters) {
        expect(flt.disconnectCount).toBe(1);
        expect(flt.connections.size).toBe(0);
      }
    }
    expect(internals.staticSfxFilters.size).toBe(cachedBeforeSecret);

    audio.dispose();
  });

  it('skips anti-stack allocation on non-policy cues, preserves playBattleEvent->playCue spy delegation, and enforces bounded MAX_STATIC_SFX_FILTERS === 32 savings', () => {
    const ctx = new MockAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    // 1. Non-policy cues ('footstep', 'ui-click') skip planCueAntiStack completely
    const antiStackSpy = vi.spyOn(
      audio as unknown as { planCueAntiStack: SynthInternalsView['planCueAntiStack'] },
      'planCueAntiStack',
    );
    const sNonPolicy = ctx.sources.length;
    expect(audio.playCue('footstep')).toBe(true);
    ctx.advanceTime(0.15);
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    expect(antiStackSpy).not.toHaveBeenCalled();
    ctx.flushEndedFrom(sNonPolicy);

    // Policy cue ('hit-heavy') DOES invoke planCueAntiStack
    ctx.advanceTime(0.2);
    const sPolicy = ctx.sources.length;
    expect(audio.playCue('hit-heavy', { element: 'water' })).toBe(true);
    expect(antiStackSpy).toHaveBeenCalledTimes(1);
    ctx.flushEndedFrom(sPolicy);
    antiStackSpy.mockRestore();

    // 2. playBattleEvent delegates cleanly to playCue across all argument combinations
    const playCueSpy = vi.spyOn(audio, 'playCue');
    ctx.advanceTime(0.5);
    expect(audio.playBattleEvent({ kind: 'swap', effectiveness: null, value: 1 }, 'fire', 0.2)).toBe(
      true,
    );
    expect(playCueSpy).toHaveBeenLastCalledWith('unit-swap', { element: 'fire', delaySec: 0.2 });

    ctx.advanceTime(0.5);
    expect(audio.playBattleEvent({ kind: 'swap', effectiveness: null, value: 1 }, 'wood')).toBe(
      true,
    );
    expect(playCueSpy).toHaveBeenLastCalledWith('unit-swap', { element: 'wood' });

    ctx.advanceTime(0.5);
    expect(
      audio.playBattleEvent({ kind: 'shield_break', effectiveness: null, value: 0 }, undefined, 0.1),
    ).toBe(true);
    expect(playCueSpy).toHaveBeenLastCalledWith('shield-break', { delaySec: 0.1 });

    ctx.advanceTime(0.5);
    expect(audio.playBattleEvent({ kind: 'heal', effectiveness: null, value: 12 })).toBe(true);
    expect(playCueSpy).toHaveBeenLastCalledWith('heal', undefined);
    playCueSpy.mockRestore();

    // 3. Steady-state static filter pool savings & hard cap === 32 across sustained multi-cue burst
    const pooledCues: readonly { readonly cue: SfxCueId; readonly element?: ElementId }[] = [
      { cue: 'hit-heavy', element: 'metal' },
      { cue: 'hit-crit', element: 'fire' },
      { cue: 'unit-defeat' },
      { cue: 'bind-fail' },
      { cue: 'card-flip' },
    ];
    for (const entry of pooledCues) {
      // Warm up 2 calls so static bus filter promotes
      for (let rep = 0; rep < 2; rep += 1) {
        ctx.advanceTime(0.5);
        const s0 = ctx.sources.length;
        expect(
          audio.playCue(
            entry.cue,
            entry.element !== undefined ? { element: entry.element } : undefined,
          ),
        ).toBe(true);
        ctx.flushEndedFrom(s0);
      }
      // 3rd call (steady state) must create strictly fewer BiquadFilterNodes than 1st call
      ctx.advanceTime(0.5);
      const fSteady = ctx.filters.length;
      const sSteady = ctx.sources.length;
      expect(
        audio.playCue(
          entry.cue,
          entry.element !== undefined ? { element: entry.element } : undefined,
        ),
      ).toBe(true);
      const steadyDelta = ctx.filters.length - fSteady;
      if (entry.cue === 'hit-heavy' || entry.cue === 'hit-crit' || entry.cue === 'unit-defeat') {
        expect(steadyDelta, `${entry.cue} steady-state static filters === 0`).toBe(0);
      } else {
        // bind-fail keeps transient sawPreLp (1); card-flip keeps swept clickBp (1)
        expect(steadyDelta, `${entry.cue} steady-state transient-only filters === 1`).toBe(1);
      }
      ctx.flushEndedFrom(sSteady);
    }

    // Saturate cache across elements + calm/normal and verify cap never exceeds 32
    const allElements: readonly (ElementId | undefined)[] = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    for (const calm of [false, true]) {
      audio.setReducedStimulus(calm);
      for (const element of allElements) {
        for (let rep = 0; rep < 2; rep += 1) {
          ctx.advanceTime(0.4);
          const s0 = ctx.sources.length;
          audio.playCue('hit-heavy', element !== undefined ? { element } : undefined);
          audio.playCue('hit-crit', element !== undefined ? { element } : undefined);
          audio.playCue('shield-break', element !== undefined ? { element } : undefined);
          ctx.flushEndedFrom(s0);
        }
      }
    }
    expect(internals.staticSfxFilters.size).toBeLessThanOrEqual(32);

    audio.dispose();
    expect(internals.staticSfxFilters.size).toBe(0);
  });

  it('enforces hoisted frozen note tables, zero wrapper noise helper, and full redline compliance across synth.ts and this test suite', () => {
    const synthPath = path.resolve(__dirname, '../src/audio/synth.ts');
    const selfPath = path.resolve(__dirname, './perf-audio-node-hotpath.test.ts');
    const synthSrc = fs.readFileSync(synthPath, 'utf8');
    const selfSrc = fs.readFileSync(selfPath, 'utf8');

    // Hoisted frozen tables & optimization symbols must exist in src/audio/synth.ts
    const requiredSymbols = [
      'SHIELD_BREAK_CHIMES_HZ',
      'WEAKNESS_ADD_STEPS',
      'HEAL_NOTES',
      'UNIT_DEFEAT_TOLL_NOTES',
      'BIND_CAST_PRIMARY_MIX',
      'BIND_CAST_SECONDARY_MIX_RATIO',
      'BIND_SUCCESS_ARPEGGIO',
      'CARD_FLIP_TONES',
      'UNLOCK_CHIME_PARTIALS',
      'SECRET_REVEAL_SHIMMER_NOTES',
      'CONTEXT_NOISE_BUFFERS',
      'createNoiseBufferSource',
      'nextNoiseOffset',
      'onsetScratch',
      'boundAcquireElementalStaticFilter',
      'MAX_STATIC_SFX_FILTERS = 32',
    ] as const;
    for (const sym of requiredSymbols) {
      expect(synthSrc, `synth.ts must contain ${sym}`).toContain(sym);
    }

    // Legacy wrapper noise helper and clan inner closure must be eliminated
    expect(synthSrc).not.toContain('createNoiseSource(');
    expect(synthSrc).not.toContain('const attachFilteredNoise =');
    expect(synthSrc).not.toContain('const dronePairs:');

    // Strict redlines on BOTH src/audio/synth.ts and tests/perf-audio-node-hotpath.test.ts
    const anyTypeRe = new RegExp(':\\s*a' + 'ny\\b');
    const asAnyRe = new RegExp('\\bas\\s+a' + 'ny\\b');
    const tsIgnoreTag = '@' + 'ts-ignore';
    const tsExpectErrTag = '@' + 'ts-expect-error';
    const mathRandomCall = 'Math.' + 'random(';
    for (const [label, src] of [
      ['src/audio/synth.ts', synthSrc],
      ['tests/perf-audio-node-hotpath.test.ts', selfSrc],
    ] as const) {
      expect(src, `${label}: no explicit any type annotation`).not.toMatch(anyTypeRe);
      expect(src, `${label}: no unsafe any cast`).not.toMatch(asAnyRe);
      expect(src, `${label}: no ts-ignore directive`).not.toContain(tsIgnoreTag);
      expect(src, `${label}: no ts-expect-error directive`).not.toContain(tsExpectErrTag);
      expect(src, `${label}: no Math random call`).not.toContain(mathRandomCall);
      expect(findForbiddenTerm(src), `${label}: no forbidden terms`).toBeNull();
    }
  });
});
