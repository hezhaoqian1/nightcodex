import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildElementalCombatVoice, buildLevelUpVoice } from '../src/audio/elementSfx';
import { NightcodexAudio } from '../src/audio/synth';
import { findForbiddenTerm } from '../src/data/index';
import type { ElementId } from '../src/render/palette';
import type { BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight WebAudio Mock for Noise Parity, Fresh-Filter & onended Guard Tests
// =============================================================================

class TestAudioParam {
  public value: number;
  public readonly events: string[] = [];

  constructor(initialValue: number) {
    this.value = initialValue;
  }

  public setValueAtTime(value: number): TestAudioParam {
    this.value = value;
    this.events.push('set');
    return this;
  }

  public linearRampToValueAtTime(value: number): TestAudioParam {
    this.value = value;
    this.events.push('linear');
    return this;
  }

  public exponentialRampToValueAtTime(value: number): TestAudioParam {
    this.value = value;
    this.events.push('exp');
    return this;
  }

  public cancelScheduledValues(): TestAudioParam {
    return this;
  }

  public cancelAndHoldAtTime(): TestAudioParam {
    return this;
  }
}

class TestAudioNode {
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

class TestGainNode extends TestAudioNode {
  public readonly gain = new TestAudioParam(1);

  constructor() {
    super('gain');
  }
}

class TestBiquadFilterNode extends TestAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new TestAudioParam(350);
  public readonly Q = new TestAudioParam(1);
  public readonly gain = new TestAudioParam(0);
  public readonly detune = new TestAudioParam(0);

  constructor() {
    super('biquadFilter');
  }
}

class TestCompressorNode extends TestAudioNode {
  public readonly threshold = new TestAudioParam(-24);
  public readonly knee = new TestAudioParam(30);
  public readonly ratio = new TestAudioParam(12);
  public readonly attack = new TestAudioParam(0.003);
  public readonly release = new TestAudioParam(0.25);

  constructor() {
    super('compressor');
  }
}

interface EndedSourceNode extends TestAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  invokeHandler(handler: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null): void;
  triggerEnded(): void;
}

class TestOscillatorNode extends TestAudioNode implements EndedSourceNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new TestAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  constructor() {
    super('oscillator');
  }

  public start(): void {
    // no-op
  }

  public stop(): void {
    // no-op
  }

  public invokeHandler(
    handler: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null,
  ): void {
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }

  public triggerEnded(): void {
    this.invokeHandler(this.onended);
  }
}

class TestBufferSourceNode extends TestAudioNode implements EndedSourceNode {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  constructor() {
    super('bufferSource');
  }

  public start(): void {
    // no-op
  }

  public stop(): void {
    // no-op
  }

  public invokeHandler(
    handler: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null,
  ): void {
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }

  public triggerEnded(): void {
    this.invokeHandler(this.onended);
  }
}

class TestAudioBuffer {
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
    for (let i = 0; i < channels; i++) {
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

class TestAudioContext {
  public state: AudioContextState = 'running';
  public sampleRate: number;
  public currentTime: number;
  public readonly destination = new TestAudioNode('destination');
  public readonly filters: TestBiquadFilterNode[] = [];
  public readonly oscillators: TestOscillatorNode[] = [];
  public readonly bufferSources: TestBufferSourceNode[] = [];
  public readonly sources: EndedSourceNode[] = [];
  public readonly gains: TestGainNode[] = [];
  public failOscillatorAfter: number | null = null;
  public onCreateOscillator: (() => void) | null = null;

  constructor(sampleRate = 48000, initialTimeSec = 1.0) {
    this.sampleRate = sampleRate;
    this.currentTime = initialTimeSec;
  }

  public advanceTime(dtSec: number): void {
    this.currentTime += dtSec;
  }

  public resume(): Promise<void> {
    if (this.state === 'suspended') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    return new TestAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
  }

  public createGain(): GainNode {
    const g = new TestGainNode();
    this.gains.push(g);
    return g as unknown as GainNode;
  }

  public createDynamicsCompressor(): DynamicsCompressorNode {
    return new TestCompressorNode() as unknown as DynamicsCompressorNode;
  }

  public createBiquadFilter(): BiquadFilterNode {
    const f = new TestBiquadFilterNode();
    this.filters.push(f);
    return f as unknown as BiquadFilterNode;
  }

  public createOscillator(): OscillatorNode {
    if (this.onCreateOscillator !== null) {
      this.onCreateOscillator();
    }
    if (this.failOscillatorAfter !== null) {
      if (this.failOscillatorAfter <= 0) {
        this.failOscillatorAfter = null;
        throw new Error('Injected oscillator failure');
      }
      this.failOscillatorAfter -= 1;
    }
    const o = new TestOscillatorNode();
    this.oscillators.push(o);
    this.sources.push(o);
    return o as unknown as OscillatorNode;
  }

  public createBufferSource(): AudioBufferSourceNode {
    const b = new TestBufferSourceNode();
    this.bufferSources.push(b);
    this.sources.push(b);
    return b as unknown as AudioBufferSourceNode;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

interface TrackedVoiceInternalsView {
  readonly borrowedStaticFilter0?: BiquadFilterNode;
  readonly borrowedStaticFilter1?: BiquadFilterNode;
  readonly borrowedStaticFilter2?: BiquadFilterNode;
  readonly borrowedStaticFilter3?: BiquadFilterNode;
  readonly borrowedStaticFiltersRest?: BiquadFilterNode[];
}

interface SynthInternalsView {
  readonly activeVoices: ReadonlySet<TrackedVoiceInternalsView>;
  readonly whiteNoiseBuffer: AudioBuffer | null;
  readonly pinkNoiseBuffer: AudioBuffer | null;
  readonly staticSfxFilters?: Map<string, BiquadFilterNode>;
  readonly staticSfxFilterSeenKeys?: ReadonlySet<string>;
  readonly staticSfxFilterInUse?: Map<BiquadFilterNode, number>;
  readonly pendingStaticFilterPromotions?: ReadonlyArray<{
    readonly key: string;
    readonly filter: BiquadFilterNode;
  }> | null;
  readonly pendingStaticFilterSeenKeys?: readonly string[] | null;
  readonly staticFilterTxDepth?: number;
  ctx: AudioContext | null;
  sfxGain: GainNode | null;
}

function makeTestBattleEvent(
  kind: BattleEventView['kind'],
  label = '',
): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> & { readonly label: string } {
  return {
    kind,
    value: 25,
    effectiveness: 'neutral',
    label,
  };
}

function viewInternals(audio: NightcodexAudio): SynthInternalsView {
  return audio as unknown as SynthInternalsView;
}

// =============================================================================
// Bit-Exact Pre-Optimization Reference Noise Generators
// =============================================================================

function referenceRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function referenceWhiteNoise(sampleRate: number, durationSec: number): Float32Array {
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const channel = new Float32Array(length);
  const rng = referenceRng(0x57484954);
  for (let i = 0; i < channel.length; i++) {
    channel[i] = rng() * 2 - 1;
  }
  return channel;
}

function referencePinkNoise(sampleRate: number, durationSec: number): Float32Array {
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const channel = new Float32Array(length);
  const fadeLen = Math.min(2048, Math.floor(length / 8));
  const rng = referenceRng(0x50494e4b);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  const nextPink = (): number => {
    const white = rng() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    return out;
  };

  for (let i = 0; i < 256; i++) {
    nextPink();
  }
  for (let i = 0; i < channel.length; i++) {
    channel[i] = nextPink();
  }
  const tail = new Float32Array(fadeLen);
  for (let i = 0; i < fadeLen; i++) {
    tail[i] = nextPink();
  }
  for (let i = 0; i < fadeLen; i++) {
    const phase = fadeLen > 1 ? (i / (fadeLen - 1)) * (Math.PI * 0.5) : Math.PI * 0.5;
    channel[i] = (channel[i] ?? 0) * Math.sin(phase) + (tail[i] ?? 0) * Math.cos(phase);
  }
  let sum = 0;
  for (let i = 0; i < channel.length; i++) {
    sum += channel[i] ?? 0;
  }
  const mean = channel.length > 0 ? sum / channel.length : 0;
  let peak = 0;
  for (let i = 0; i < channel.length; i++) {
    const centered = (channel[i] ?? 0) - mean;
    channel[i] = centered;
    const absVal = Math.abs(centered);
    if (absVal > peak) {
      peak = absVal;
    }
  }
  const normScale = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < channel.length; i++) {
    channel[i] = (channel[i] ?? 0) * normScale;
  }
  return channel;
}

// =============================================================================
// 1. Bit-Exact Noise Buffer Parity Across All fadeLen Regimes
// =============================================================================

describe('R6-A Audio Synth — bit-exact white & pink noise buffer parity', () => {
  const sampleRateCases: ReadonlyArray<{
    readonly sampleRate: number;
    readonly expectedFadeLen: number;
    readonly regime: string;
  }> = [
    { sampleRate: 1, expectedFadeLen: 0, regime: 'fadeLen=0 (length=4)' },
    { sampleRate: 2, expectedFadeLen: 1, regime: 'fadeLen=1 (length=8, single-sample crossfade)' },
    { sampleRate: 100, expectedFadeLen: 50, regime: '0 < fadeLen < 2048 (length=400)' },
    { sampleRate: 8000, expectedFadeLen: 2048, regime: 'fadeLen=2048 cap (8kHz Bluetooth HFP)' },
    { sampleRate: 44100, expectedFadeLen: 2048, regime: 'fadeLen=2048 cap (44.1kHz standard)' },
    { sampleRate: 48000, expectedFadeLen: 2048, regime: 'fadeLen=2048 cap (48kHz standard)' },
  ];

  it.each(sampleRateCases)(
    'generates bit-for-bit identical white (1.5s) and pink (4.0s) buffers at $sampleRate Hz [$regime]',
    ({ sampleRate, expectedFadeLen }) => {
      const expectedPinkLen = Math.max(1, Math.round(sampleRate * 4.0));
      expect(Math.min(2048, Math.floor(expectedPinkLen / 8))).toBe(expectedFadeLen);

      const ctx = new TestAudioContext(sampleRate, 0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.prewarm()).toBe(true);

      const internals = viewInternals(audio);
      const whiteBuf = internals.whiteNoiseBuffer;
      const pinkBuf = internals.pinkNoiseBuffer;
      expect(whiteBuf).not.toBeNull();
      expect(pinkBuf).not.toBeNull();

      // White noise bitwise Float32 equality
      const actualWhite = whiteBuf!.getChannelData(0);
      const expectedWhite = referenceWhiteNoise(sampleRate, 1.5);
      expect(actualWhite.length).toBe(expectedWhite.length);
      const actualWhiteBits = new Uint32Array(
        actualWhite.buffer,
        actualWhite.byteOffset,
        actualWhite.length,
      );
      const expectedWhiteBits = new Uint32Array(
        expectedWhite.buffer,
        expectedWhite.byteOffset,
        expectedWhite.length,
      );
      let whiteDiffs = 0;
      for (let i = 0; i < actualWhiteBits.length; i++) {
        if (actualWhiteBits[i] !== expectedWhiteBits[i]) {
          whiteDiffs += 1;
        }
      }
      expect(whiteDiffs).toBe(0);

      // Pink noise bitwise Float32 equality + DC balance & amplitude bounds
      const actualPink = pinkBuf!.getChannelData(0);
      const expectedPink = referencePinkNoise(sampleRate, 4.0);
      expect(actualPink.length).toBe(expectedPink.length);
      const actualPinkBits = new Uint32Array(
        actualPink.buffer,
        actualPink.byteOffset,
        actualPink.length,
      );
      const expectedPinkBits = new Uint32Array(
        expectedPink.buffer,
        expectedPink.byteOffset,
        expectedPink.length,
      );
      let pinkDiffs = 0;
      let nonFiniteCount = 0;
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < actualPinkBits.length; i++) {
        if (actualPinkBits[i] !== expectedPinkBits[i]) {
          pinkDiffs += 1;
        }
        const sample = actualPink[i] ?? 0;
        if (!Number.isFinite(sample)) {
          nonFiniteCount += 1;
        }
        sum += sample;
        const abs = Math.abs(sample);
        if (abs > peak) {
          peak = abs;
        }
      }
      expect(pinkDiffs).toBe(0);
      expect(nonFiniteCount).toBe(0);
      expect(Math.abs(sum / actualPink.length)).toBeLessThan(1e-4);
      expect(peak).toBeCloseTo(0.9, 5);

      audio.dispose();
    },
  );
});

// =============================================================================
// 2. Per-Source onended Idempotency Guard (Multi-Source Voices)
// =============================================================================

describe('R6-A Audio Synth — per-source onended idempotency guard', () => {
  it('ignores duplicate onended invocations on a 5-source boss-gong voice without disconnecting live siblings', () => {
    const ctx = new TestAudioContext(48000, 2.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const oscStart = ctx.oscillators.length;
    const filterStart = ctx.filters.length;
    const gainStart = ctx.gains.length;
    expect(audio.playCue('boss-gong')).toBe(true);

    const oscs = ctx.oscillators.slice(oscStart);
    const gongLp = ctx.filters[filterStart]!;
    const gains = ctx.gains.slice(gainStart);
    expect(oscs).toHaveLength(5);
    expect(viewInternals(audio).activeVoices.size).toBe(1);

    // Capture the original onended handler on osc[0] and fire it 6 times (simulating duplicate delivery)
    const firstOsc = oscs[0]!;
    const cachedHandler = firstOsc.onended;
    expect(cachedHandler).not.toBeNull();
    for (let i = 0; i < 6; i++) {
      firstOsc.invokeHandler(cachedHandler);
    }

    // Sibling oscillators and shared gongLp/gains must remain untouched and live!
    expect(firstOsc.onended).toBeNull();
    expect(firstOsc.disconnectCount).toBe(1);
    expect(gongLp.disconnectCount).toBe(0);
    expect(gongLp.connections.size).toBeGreaterThan(0);
    expect(viewInternals(audio).activeVoices.size).toBe(1);
    for (let i = 1; i < oscs.length; i++) {
      const sibling = oscs[i]!;
      expect(sibling.onended).not.toBeNull();
      expect(sibling.disconnectCount).toBe(0);
      expect(sibling.connections.size).toBeGreaterThan(0);
    }

    // Fire duplicate callbacks on osc[1..3] as well; voice must stay alive until osc[4] ends
    for (let i = 1; i < oscs.length - 1; i++) {
      const osc = oscs[i]!;
      const cb = osc.onended;
      osc.invokeHandler(cb);
      osc.invokeHandler(cb);
      expect(gongLp.disconnectCount).toBe(0);
      expect(viewInternals(audio).activeVoices.size).toBe(1);
    }

    // Final distinct source ends -> voice tears down cleanly once
    const lastOsc = oscs[oscs.length - 1]!;
    const lastCb = lastOsc.onended;
    lastOsc.invokeHandler(lastCb);
    expect(gongLp.disconnectCount).toBe(1);
    expect(gongLp.connections.size).toBe(0);
    for (const g of gains) {
      expect(g.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(g.connections.size).toBe(0);
    }
    expect(viewInternals(audio).activeVoices.size).toBe(0);

    // Post-completion duplicate callback on lastOsc is also a clean no-op
    lastOsc.invokeHandler(lastCb);
    expect(gongLp.disconnectCount).toBe(1);
    expect(viewInternals(audio).activeVoices.size).toBe(0);

    audio.dispose();
  });

  it('guards mixed buffer+oscillator voices (hit-crit) and post-stopAllSfx stale callbacks cleanly', () => {
    const ctx = new TestAudioContext(48000, 3.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Mixed source voice (hit-crit: drum osc + pink noise buffer + fundamental + overtone = 4 sources)
    const srcStart = ctx.sources.length;
    const filterStart = ctx.filters.length;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    const sources = ctx.sources.slice(srcStart);
    const filters = ctx.filters.slice(filterStart);
    expect(sources).toHaveLength(4);
    expect(filters).toHaveLength(2);

    // Fire buffer source handler 4 times; remaining 3 oscillators & shared chimeLp must stay connected
    const noiseSrc = sources.find((s) => s.kind === 'bufferSource')!;
    const noiseCb = noiseSrc.onended;
    expect(noiseCb).not.toBeNull();
    for (let i = 0; i < 4; i++) {
      noiseSrc.invokeHandler(noiseCb);
    }
    for (const f of filters) {
      expect(f.disconnectCount).toBe(0);
    }
    expect(viewInternals(audio).activeVoices.size).toBe(1);

    // Complete remaining 3 oscillators -> all filters disconnect cleanly
    for (const s of sources) {
      if (s !== noiseSrc) {
        s.triggerEnded();
      }
    }
    for (const f of filters) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
    expect(viewInternals(audio).activeVoices.size).toBe(0);

    // 2. Stale captured callback invoked after stopAllSfx() must be a safe no-op
    ctx.advanceTime(0.5);
    const s2Start = ctx.sources.length;
    expect(audio.playCue('footstep')).toBe(true);
    const staleSrc = ctx.sources[s2Start]!;
    const staleCb = staleSrc.onended;
    audio.stopAllSfx();
    expect(viewInternals(audio).activeVoices.size).toBe(0);
    const discBefore = staleSrc.disconnectCount;
    staleSrc.invokeHandler(staleCb);
    expect(staleSrc.disconnectCount).toBe(discBefore + 1); // first invocation disconnects source, skips voice decrement
    staleSrc.invokeHandler(staleCb);
    expect(staleSrc.disconnectCount).toBe(discBefore + 1); // second invocation blocked by `handled`

    audio.dispose();
  });
});

// =============================================================================
// 3. Swept & Pre-Envelope BiquadFilterNode Isolation (Zero Sweep Cross-Talk / IIR Click)
// =============================================================================

describe('R6-A Audio Synth — swept & pre-envelope BiquadFilterNode isolation past two-hit promotion', () => {
  it('always allocates fresh BiquadFilterNode instances on call 3+ for swept and pre-envelope cues, and guarantees 0 AudioParam automation events on cached static buses', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(audio.unlock()).toBe(true);

    const seenTransientFilters = new Set<TestBiquadFilterNode>();
    interface CallSnapshot {
      readonly created: readonly TestBiquadFilterNode[];
      readonly freshNonCached: readonly TestBiquadFilterNode[];
      readonly sources: readonly EndedSourceNode[];
      readonly oscillators: readonly TestOscillatorNode[];
      readonly bufferSources: readonly TestBufferSourceNode[];
      readonly cachedSet: ReadonlySet<unknown>;
    }
    const playCueRepeatedly = (
      label: string,
      play: () => boolean,
      repeatCount: number,
      verifyFinalCall?: (snap: CallSnapshot) => void,
    ): void => {
      for (let i = 0; i < repeatCount; i += 1) {
        ctx.advanceTime(0.35);
        const srcStart = ctx.sources.length;
        const oscStart = ctx.oscillators.length;
        const bufStart = ctx.bufferSources.length;
        const fltStart = ctx.filters.length;
        expect(play(), `${label} call #${i + 1} must play`).toBe(true);
        const created = ctx.filters.slice(fltStart);
        // Every swept/pre-envelope cue must STILL allocate >= 1 fresh filter even on call 3+ (past 2-hit promotion!)
        expect(
          created.length,
          `${label} call #${i + 1} must allocate a fresh swept/pre-envelope BiquadFilterNode`,
        ).toBeGreaterThan(0);
        const cachedSet = new Set<unknown>(viewInternals(audio).staticSfxFilters?.values() ?? []);
        // At least one newly allocated filter on call 3+ must be a fresh non-cached transient filter
        const freshNonCached = created.filter((f) => !cachedSet.has(f));
        expect(
          freshNonCached.length,
          `${label} call #${i + 1} must keep swept/pre-envelope filter outside staticSfxFilters`,
        ).toBeGreaterThan(0);
        for (const f of freshNonCached) {
          expect(seenTransientFilters.has(f)).toBe(false);
          seenTransientFilters.add(f);
        }
        const callSources = ctx.sources.slice(srcStart);
        if (i === repeatCount - 1 && verifyFinalCall !== undefined) {
          verifyFinalCall({
            created,
            freshNonCached,
            sources: callSources,
            oscillators: ctx.oscillators.slice(oscStart),
            bufferSources: ctx.bufferSources.slice(bufStart),
            cachedSet,
          });
        }
        for (const s of callSources) {
          s.triggerEnded();
        }
      }
    };

    // Invoke every swept & pre-envelope cue 4 times (well past the 2-hit promotion threshold),
    // and assert on call 4 WHICH exact filter node stayed non-cached + its live source wiring:
    // - hit-light (normal mode): swept triLp (lowpass, exp sweep, direct from triangle osc) + jittered clickBp (bandpass, direct from noise)
    // - clan-corrode & clan-echo: swept clan lp (lowpass, exp sweep)
    // - bind-fail: pre-envelope sawPreLp (lowpass, direct from sawtooth osc) while post-envelope strictLp caches
    // - card-flip: swept clickBp (bandpass, exp sweep, direct from noise) while post-envelope bodyLp caches
    // - shield-break: pre-envelope hp (highpass, direct from noise) while post-envelope softCap caches
    // - hit-light (reducedStimulus: true): jittered clickBp (bandpass, direct from noise) while post-envelope triLp caches
    // - playElementalCombatSfx (reducedStimulus calmLp): dedicated voice filter
    playCueRepeatedly(
      'hit-light(normal)',
      () => audio.playCue('hit-light', { element: 'fire' }),
      4,
      (snap) => {
        expect(snap.freshNonCached).toHaveLength(2);
        const sweptTriLp = snap.freshNonCached.find(
          (f) => f.type === 'lowpass' && f.frequency.events.includes('exp'),
        );
        const jitteredClickBp = snap.freshNonCached.find((f) => f.type === 'bandpass');
        expect(sweptTriLp, 'hit-light(normal) call 4 must keep swept triLp non-cached').toBeDefined();
        expect(sweptTriLp!.frequency.events.length).toBeGreaterThan(1);
        expect(
          jitteredClickBp,
          'hit-light(normal) call 4 must keep jittered clickBp non-cached',
        ).toBeDefined();
        const triOsc = snap.oscillators.find((o) => o.type === 'triangle');
        expect(triOsc?.connections.has(sweptTriLp)).toBe(true);
        expect(snap.bufferSources.some((b) => b.connections.has(jitteredClickBp))).toBe(true);
      },
    );
    playCueRepeatedly(
      'clan-corrode',
      () =>
        audio.playBattleEvent(
          {
            kind: 'corrode_tick',
            value: 4,
            effectiveness: 'neutral',
            label: '蚀',
          },
          'water',
        ),
      4,
      (snap) => {
        const sweptLp = snap.freshNonCached.find(
          (f) => f.type === 'lowpass' && f.frequency.events.includes('exp'),
        );
        expect(sweptLp, 'clan-corrode call 4 must keep swept lowpass non-cached').toBeDefined();
      },
    );
    playCueRepeatedly(
      'clan-echo',
      () =>
        audio.playBattleEvent(
          {
            kind: 'echo_discharge',
            value: 6,
            effectiveness: 'neutral',
            label: '鸣',
          },
          'metal',
        ),
      4,
      (snap) => {
        const sweptLp = snap.freshNonCached.find(
          (f) => f.type === 'lowpass' && f.frequency.events.includes('exp'),
        );
        expect(sweptLp, 'clan-echo call 4 must keep swept lowpass non-cached').toBeDefined();
      },
    );
    playCueRepeatedly('bind-fail', () => audio.playCue('bind-fail'), 4, (snap) => {
      // strictLp (lowpass|480|1.5) is cached; ONLY sawPreLp stays fresh on call 4
      expect(snap.created).toHaveLength(1);
      expect(snap.freshNonCached).toHaveLength(1);
      const sawPreLp = snap.freshNonCached[0]!;
      expect(sawPreLp.type).toBe('lowpass');
      expect(sawPreLp.Q.value).toBeCloseTo(0.707, 3);
      expect(sawPreLp.frequency.events.length).toBeGreaterThan(0);
      const sawOsc = snap.oscillators.find((o) => o.type === 'sawtooth');
      expect(sawOsc, 'bind-fail must create a sawtooth oscillator').toBeDefined();
      expect(sawOsc!.connections.has(sawPreLp)).toBe(true);
      expect(viewInternals(audio).staticSfxFilters?.has('lowpass|480|1.5')).toBe(true);
    });
    playCueRepeatedly('card-flip', () => audio.playCue('card-flip'), 4, (snap) => {
      // bodyLp (lowpass|1650|0.8) is cached; ONLY swept clickBp stays fresh on call 4
      expect(snap.created).toHaveLength(1);
      expect(snap.freshNonCached).toHaveLength(1);
      const clickBp = snap.freshNonCached[0]!;
      expect(clickBp.type).toBe('bandpass');
      expect(clickBp.frequency.events.length).toBeGreaterThan(1);
      expect(clickBp.frequency.events).toContain('exp');
      expect(snap.bufferSources.some((b) => b.connections.has(clickBp))).toBe(true);
      expect(viewInternals(audio).staticSfxFilters?.has('lowpass|1650|0.8')).toBe(true);
    });
    playCueRepeatedly('shield-break', () => audio.playCue('shield-break', { element: 'earth' }), 4, (snap) => {
      // softCap is cached; ONLY pre-envelope highpass stays fresh on call 4
      expect(snap.created).toHaveLength(1);
      expect(snap.freshNonCached).toHaveLength(1);
      const preHp = snap.freshNonCached[0]!;
      expect(preHp.type).toBe('highpass');
      expect(snap.bufferSources.some((b) => b.connections.has(preHp))).toBe(true);
      const hasCachedSoftCap = [...(viewInternals(audio).staticSfxFilters?.keys() ?? [])].some(
        (key) => key.startsWith('lowpass|') && key.endsWith('|0.7'),
      );
      expect(hasCachedSoftCap).toBe(true);
    });

    // Test reducedStimulus: true mode — hit-light keeps jittered clickBp non-cached on call 4
    // while its static post-envelope triLp caches cleanly, and playElementalCombatSfx keeps calmLp fresh.
    audio.setReducedStimulus(true);
    const cachedKeysBeforeCalmHitLight = new Set<string>(
      viewInternals(audio).staticSfxFilters?.keys() ?? [],
    );
    playCueRepeatedly(
      'hit-light(reducedStimulus)',
      () => audio.playCue('hit-light', { element: 'fire' }),
      4,
      (snap) => {
        // Static post-envelope triLp is cached; ONLY jittered clickBp (bandpass) stays fresh on call 4
        expect(snap.created).toHaveLength(1);
        expect(snap.freshNonCached).toHaveLength(1);
        const clickBp = snap.freshNonCached[0]!;
        expect(clickBp.type).toBe('bandpass');
        expect(snap.bufferSources.some((b) => b.connections.has(clickBp))).toBe(true);

        // Verify a new static lowpass triLp (Q=0.7) was promoted to staticSfxFilters and wired post-envelope
        const newlyCachedKeys = [...(viewInternals(audio).staticSfxFilters?.keys() ?? [])].filter(
          (k) => !cachedKeysBeforeCalmHitLight.has(k),
        );
        expect(newlyCachedKeys.some((k) => k.startsWith('lowpass|') && k.endsWith('|0.7'))).toBe(
          true,
        );
        const cachedTriLpKey = newlyCachedKeys.find(
          (k) => k.startsWith('lowpass|') && k.endsWith('|0.7'),
        )!;
        const cachedTriLp = viewInternals(audio).staticSfxFilters!.get(cachedTriLpKey);
        const triOsc = snap.oscillators.find((o) => o.type === 'triangle')!;
        expect(triOsc.connections.has(cachedTriLp)).toBe(false);
        const triEnvelopes = [...triOsc.connections].filter((n) => n instanceof TestGainNode);
        expect(triEnvelopes.some((g) => g.connections.has(cachedTriLp))).toBe(true);
      },
    );
    playCueRepeatedly(
      'playElementalCombatSfx(calm)',
      () => audio.playElementalCombatSfx({ element: 'water', tier: 'heavy', relation: 'neutral' }),
      4,
    );

    // Trigger several repeated static-bus cues to promote staticSfxFilters, then assert:
    // 1) ZERO AudioParam automation events on every cached static filter
    // 2) Core post-envelope invariant: ZERO AudioScheduledSourceNode in ctx.sources EVER connects
    //    directly into any cached filter in staticSfxFilters!
    for (let i = 0; i < 6; i += 1) {
      ctx.advanceTime(0.35);
      const srcStart = ctx.sources.length;
      audio.playCue('footstep');
      audio.playCue('hit-heavy', { element: 'fire' });
      audio.playCue('hit-crit', { element: 'fire' });
      audio.playCue('unit-defeat');
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    }

    const cachedFilters = [
      ...(viewInternals(audio).staticSfxFilters?.values() ?? []),
    ] as unknown as TestBiquadFilterNode[];
    const cachedFilterSet = new Set<unknown>(cachedFilters);
    expect(cachedFilters.length).toBeGreaterThan(0);
    for (const cached of cachedFilters) {
      expect(cached.frequency.events).toHaveLength(0);
      expect(cached.Q.events).toHaveLength(0);
      expect(cached.disconnectCount).toBe(0);
    }
    expect(ctx.sources.length).toBeGreaterThan(0);
    for (const source of ctx.sources) {
      for (const dest of source.everConnectedTo) {
        expect(
          cachedFilterSet.has(dest),
          `AudioScheduledSourceNode (${source.kind}) must never connect directly to a cached static filter`,
        ).toBe(false);
      }
    }

    audio.dispose();
  });
});

// =============================================================================
// 3b. Bounded Static SFX Filter Bus Cache (Allocation Churn Reduction)
// =============================================================================

describe('R6-B Audio Synth — bounded per-context static SFX filter bus cache', () => {
  it('slashes createBiquadFilter() calls across repeated hot gameplay cues (60x footstep + 60x ui-click + 40x combat hit/crit)', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };

    // 60x footsteps
    for (let i = 0; i < 60; i++) {
      ctx.advanceTime(0.15);
      const srcStart = ctx.sources.length;
      expect(audio.playCue('footstep')).toBe(true);
      flushEnded(srcStart);
    }

    // 60x ui-click (30 focus + 30 confirm)
    for (let i = 0; i < 60; i++) {
      ctx.advanceTime(0.15);
      const srcStart = ctx.sources.length;
      expect(audio.playCue('ui-click', { variant: i % 2 === 0 ? 'focus' : 'confirm' })).toBe(true);
      flushEnded(srcStart);
    }

    // 40x combat hit-heavy / hit-crit (20 heavy + 20 crit)
    for (let i = 0; i < 20; i++) {
      ctx.advanceTime(0.25);
      const srcStart = ctx.sources.length;
      expect(audio.playCue('hit-heavy')).toBe(true);
      flushEnded(srcStart);
    }
    for (let i = 0; i < 20; i++) {
      ctx.advanceTime(0.25);
      const srcStart = ctx.sources.length;
      expect(audio.playCue('hit-crit')).toBe(true);
      flushEnded(srcStart);
    }

    // Uncached baseline allocates 60 (footstep) + 0 (ui-click) + 20 (hit-heavy) + 40 (hit-crit) = 120 filters.
    // With bounded static filter bus reuse (4 footstep bands x 2 + hit-heavy lp x 2 + hit-crit chimeLp x 2),
    // total allocations drop from 120 to <= 12 (90% reduction!).
    expect(ctx.filters.length).toBeLessThanOrEqual(12);

    // Steady-state check: 20 more footsteps + 20 more hit-heavy + 20 more hit-crit (baseline: +80 filters)
    // allocate 0 new static filters (total across full run: 12 vs 200 baseline = 94% reduction!).
    const steadyFilterStart = ctx.filters.length;
    for (let i = 0; i < 20; i++) {
      ctx.advanceTime(0.25);
      const s0 = ctx.sources.length;
      expect(audio.playCue('footstep')).toBe(true);
      flushEnded(s0);

      ctx.advanceTime(0.25);
      const s1 = ctx.sources.length;
      expect(audio.playCue('hit-heavy')).toBe(true);
      flushEnded(s1);

      ctx.advanceTime(0.25);
      const s2 = ctx.sources.length;
      expect(audio.playCue('hit-crit')).toBe(true);
      flushEnded(s2);
    }
    expect(ctx.filters.length - steadyFilterStart).toBe(0);

    // Secondary static cues (unit-defeat, bind-fail strictLp, card-flip bodyLp, shield-break softCap,
    // clan-ember lp, clan-seal lp, calm hit-light triLp) also reach steady-state reuse cleanly.
    const warmAndCheckStaticReuse = (
      play: () => boolean,
      expectedPerCallStaticSavings: number,
    ): void => {
      for (let i = 0; i < 2; i++) {
        ctx.advanceTime(0.4);
        const s0 = ctx.sources.length;
        expect(play()).toBe(true);
        flushEnded(s0);
      }
      const fBefore = ctx.filters.length;
      ctx.advanceTime(0.4);
      const s1 = ctx.sources.length;
      expect(play()).toBe(true);
      flushEnded(s1);
      expect(ctx.filters.length - fBefore).toBe(expectedPerCallStaticSavings);
    };

    warmAndCheckStaticReuse(() => audio.playCue('unit-defeat'), 0); // 0 new (was 1)
    warmAndCheckStaticReuse(() => audio.playCue('bind-fail'), 1); // only transient sawPreLp (was 2)
    warmAndCheckStaticReuse(() => audio.playCue('card-flip'), 1); // only swept clickBp (was 2)
    warmAndCheckStaticReuse(() => audio.playCue('shield-break'), 1); // only pre-envelope hp (was 2)
    const staticBeforeClanEmber = viewInternals(audio).staticSfxFilters!.size;
    warmAndCheckStaticReuse(
      () => audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6')),
      0,
    ); // static lp cached + dynamic noise bp recycled via R113-Play-1 (was 2)
    expect(viewInternals(audio).staticSfxFilters!.size).toBe(staticBeforeClanEmber + 1);
    const staticBeforeClanSeal = viewInternals(audio).staticSfxFilters!.size;
    warmAndCheckStaticReuse(
      () => audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1')),
      0,
    ); // static lp cached + dynamic noise bp recycled via R113-Play-1 (was 2)
    expect(viewInternals(audio).staticSfxFilters!.size).toBe(staticBeforeClanSeal + 1);
    audio.setReducedStimulus(true);
    warmAndCheckStaticReuse(() => audio.playCue('hit-light'), 1); // only jittered clickBp (was 2)

    audio.dispose();
  });

  it('disconnects transient voice nodes on onended without disconnecting cached static filters, and cleans up 100% on dispose or context/dest swap', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    // Warm & promote hit-crit static filters (lp + chimeLp) across first 2 calls
    for (let i = 0; i < 2; i++) {
      ctx.advanceTime(0.4);
      const s0 = ctx.sources.length;
      expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
      for (const s of ctx.sources.slice(s0)) {
        s.triggerEnded();
      }
    }

    expect(internals.staticSfxFilters).toBeDefined();
    const cachedFilters = [...internals.staticSfxFilters!.values()] as unknown as TestBiquadFilterNode[];
    expect(cachedFilters).toHaveLength(2);
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(0);
      expect(f.connections.size).toBe(1);
    }

    // 3rd call hits cache: 0 new filters allocated; transient sources & gains disconnect on onended,
    // while shared cached static filters remain untouched and connected to sfxGain.
    ctx.advanceTime(0.4);
    const fltBefore3 = ctx.filters.length;
    const srcBefore3 = ctx.sources.length;
    const gainBefore3 = ctx.gains.length;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    expect(ctx.filters.length).toBe(fltBefore3);

    const voice3Sources = ctx.sources.slice(srcBefore3);
    const voice3Gains = ctx.gains.slice(gainBefore3);
    expect(voice3Sources).toHaveLength(4);
    expect(voice3Gains.length).toBeGreaterThan(0);

    for (const s of voice3Sources) {
      s.triggerEnded();
    }
    for (const s of voice3Sources) {
      expect(s.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(s.connections.size).toBe(0);
    }
    for (const g of voice3Gains) {
      expect(g.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(g.connections.size).toBe(0);
    }
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(0);
      expect(f.connections.size).toBe(1);
    }

    // stopAllSfx() tears down active transient voice without disconnecting shared cached filters
    ctx.advanceTime(0.4);
    const srcBefore4 = ctx.sources.length;
    const gainBefore4 = ctx.gains.length;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    audio.stopAllSfx();
    for (const s of ctx.sources.slice(srcBefore4)) {
      expect(s.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(s.connections.size).toBe(0);
    }
    for (const g of ctx.gains.slice(gainBefore4)) {
      expect(g.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(g.connections.size).toBe(0);
    }
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(0);
      expect(f.connections.size).toBe(1);
    }

    // Ambience bus isolation: ambience bed filter must never enter staticSfxFilters
    expect(audio.startAmbience('normal')).toBe(true);
    expect(internals.staticSfxFilters!.size).toBe(2);
    audio.stopAmbience();

    // Mid-voice fault during a 2nd-call promotion rolls back newly promoted static filter cleanly
    ctx.advanceTime(0.4);
    const sDefeat1 = ctx.sources.length;
    expect(audio.playCue('unit-defeat')).toBe(true);
    for (const s of ctx.sources.slice(sDefeat1)) {
      s.triggerEnded();
    }
    expect(internals.staticSfxFilters!.size).toBe(2); // 1st call was transient

    ctx.advanceTime(0.4);
    const fltBeforeFault = ctx.filters.length;
    ctx.failOscillatorAfter = 1; // 2nd toll osc throws AFTER unit-defeat lp was promoted
    expect(audio.playCue('unit-defeat')).toBe(false);
    expect(internals.staticSfxFilters!.size).toBe(2); // rolled back from cache!
    const rolledBackFilters = ctx.filters.slice(fltBeforeFault);
    expect(rolledBackFilters).toHaveLength(1);
    expect(rolledBackFilters[0]!.disconnectCount).toBe(1);
    expect(rolledBackFilters[0]!.connections.size).toBe(0);
    // Previously cached hit-crit filters remain intact & connected
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(0);
      expect(f.connections.size).toBe(1);
    }

    // Context / destination swap disconnects stale cached filters and clears map cleanly
    const ctx2 = new TestAudioContext(48000, 5.0);
    const newSfxGain = ctx2.createGain();
    internals.ctx = ctx2.asAudioContext();
    internals.sfxGain = newSfxGain;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    for (const oldFilter of cachedFilters) {
      expect(oldFilter.disconnectCount).toBe(1);
      expect(oldFilter.connections.size).toBe(0);
    }
    expect(internals.staticSfxFilters!.size).toBe(0);

    // Promote again on ctx2, then verify dispose() disconnects & clears all cached filters
    ctx2.advanceTime(0.4);
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    const ctx2Cached = [...internals.staticSfxFilters!.values()] as unknown as TestBiquadFilterNode[];
    expect(ctx2Cached).toHaveLength(2);

    audio.dispose();
    expect(internals.staticSfxFilters!.size).toBe(0);
    for (const f of ctx2Cached) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
  });

  it('enforces the <= 32 static filter cache cap with transient overflow fallback and creates 0 nodes when locked, muted, or disposed', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    const internals = viewInternals(audio);

    // 1. Locked -> 0 nodes, 0 filters
    expect(audio.playCue('footstep')).toBe(false);
    expect(audio.playCue('hit-heavy')).toBe(false);
    expect(audio.playCue('hit-crit')).toBe(false);
    expect(ctx.filters).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.sources).toHaveLength(0);

    expect(audio.unlock()).toBe(true);

    // 2. Muted -> 0 new nodes, 0 filters
    audio.setMuted(true);
    const filtersBeforeMuted = ctx.filters.length;
    const gainsBeforeMuted = ctx.gains.length;
    const sourcesBeforeMuted = ctx.sources.length;
    expect(audio.playCue('footstep')).toBe(false);
    expect(audio.playCue('hit-heavy')).toBe(false);
    expect(audio.playCue('hit-crit')).toBe(false);
    expect(
      audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
    ).toBe(false);
    expect(ctx.filters.length).toBe(filtersBeforeMuted);
    expect(ctx.gains.length).toBe(gainsBeforeMuted);
    expect(ctx.sources.length).toBe(sourcesBeforeMuted);
    audio.setMuted(false);

    // 3. Cap (<= 32) enforcement across >40 distinct static filter keys
    const elements: ReadonlyArray<ElementId | undefined> = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    const playTwiceAndFinish = (play: () => boolean): void => {
      for (let rep = 0; rep < 2; rep++) {
        ctx.advanceTime(0.35);
        const s0 = ctx.sources.length;
        expect(play()).toBe(true);
        for (const s of ctx.sources.slice(s0)) {
          s.triggerEnded();
        }
      }
    };

    for (const reducedStimulus of [false, true]) {
      audio.setReducedStimulus(reducedStimulus);
      for (const element of elements) {
        const opts = element !== undefined ? { element } : undefined;
        playTwiceAndFinish(() => audio.playCue('hit-heavy', opts));
        playTwiceAndFinish(() => audio.playCue('hit-crit', opts));
        playTwiceAndFinish(() => audio.playCue('shield-break', opts));
        playTwiceAndFinish(() =>
          audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6'), element),
        );
        playTwiceAndFinish(() =>
          audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1'), element),
        );
      }
      playTwiceAndFinish(() => audio.playCue('unit-defeat'));
      playTwiceAndFinish(() => audio.playCue('bind-fail'));
      playTwiceAndFinish(() => audio.playCue('card-flip'));
    }

    expect(internals.staticSfxFilters).toBeDefined();
    expect(internals.staticSfxFilters!.size).toBe(32);

    // Overflow key after cap is reached falls back to transient filter & disconnects cleanly on onended
    audio.setReducedStimulus(false);
    for (let rep = 0; rep < 3; rep++) {
      const fltBeforeOverflow = ctx.filters.length;
      const srcBeforeOverflow = ctx.sources.length;
      ctx.advanceTime(0.2);
      expect(audio.playCue('footstep')).toBe(true);
      expect(internals.staticSfxFilters!.size).toBe(32);
      const overflowFilters = ctx.filters.slice(fltBeforeOverflow);
      expect(overflowFilters).toHaveLength(1);
      for (const s of ctx.sources.slice(srcBeforeOverflow)) {
        s.triggerEnded();
      }
      for (const f of overflowFilters) {
        expect(f.disconnectCount).toBe(1);
        expect(f.connections.size).toBe(0);
      }
    }

    // 4. Dispose disconnects all 32 cached filters & blocks further allocation
    const allCached = [...internals.staticSfxFilters!.values()] as unknown as TestBiquadFilterNode[];
    audio.dispose();
    expect(internals.staticSfxFilters!.size).toBe(0);
    for (const f of allCached) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
    const fltAfterDispose = ctx.filters.length;
    const srcAfterDispose = ctx.sources.length;
    expect(audio.playCue('footstep')).toBe(false);
    expect(audio.playCue('hit-crit')).toBe(false);
    expect(ctx.filters.length).toBe(fltAfterDispose);
    expect(ctx.sources.length).toBe(srcAfterDispose);
  });

  it('allocates zero pending transaction arrays on 0-filter / steady-state cache-hit calls and rolls back depth-0 & nested throwing voices with zero leaks (A7)', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };

    // 1. 0-filter cue (ui-click) must NOT allocate pendingStaticFilterPromotions / pendingStaticFilterSeenKeys
    const uiClickPromotionsSnapshots: unknown[] = [];
    const uiClickSeenKeysSnapshots: unknown[] = [];
    ctx.onCreateOscillator = () => {
      uiClickPromotionsSnapshots.push(internals.pendingStaticFilterPromotions);
      uiClickSeenKeysSnapshots.push(internals.pendingStaticFilterSeenKeys);
    };
    const sUi = ctx.sources.length;
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    ctx.onCreateOscillator = null;
    flushEnded(sUi);
    expect(uiClickPromotionsSnapshots).toHaveLength(2);
    expect(uiClickPromotionsSnapshots).toEqual([null, null]);
    expect(uiClickSeenKeysSnapshots).toEqual([null, null]);

    // 2. Steady-state 100% cache-hit cue (3rd+ call of unit-defeat) must also leave both pending pointers null
    for (let i = 0; i < 2; i += 1) {
      ctx.advanceTime(0.4);
      const s = ctx.sources.length;
      expect(audio.playCue('unit-defeat')).toBe(true);
      flushEnded(s);
    }
    expect(internals.staticSfxFilters?.has('lowpass|620|1.1')).toBe(true);

    const steadyPromotionsSnapshots: unknown[] = [];
    const steadySeenKeysSnapshots: unknown[] = [];
    ctx.advanceTime(0.4);
    ctx.onCreateOscillator = () => {
      steadyPromotionsSnapshots.push(internals.pendingStaticFilterPromotions);
      steadySeenKeysSnapshots.push(internals.pendingStaticFilterSeenKeys);
    };
    const sSteady = ctx.sources.length;
    expect(audio.playCue('unit-defeat')).toBe(true);
    ctx.onCreateOscillator = null;
    flushEnded(sSteady);
    expect(steadyPromotionsSnapshots).toHaveLength(3);
    expect(steadyPromotionsSnapshots).toEqual([null, null, null]);
    expect(steadySeenKeysSnapshots).toEqual([null, null, null]);

    // 3. Depth-0 throw on 1st-hit voice (bind-fail) must NOT leak seenKey into staticSfxFilterSeenKeys
    ctx.advanceTime(0.4);
    ctx.failOscillatorAfter = 0; // throws AFTER getOrCreateStaticSfxFilter records pending seenKey
    expect(audio.playCue('bind-fail')).toBe(false);
    expect(internals.staticSfxFilterSeenKeys?.has('lowpass|480|1.5')).toBe(false);
    expect(internals.staticSfxFilters?.has('lowpass|480|1.5')).toBe(false);
    expect(internals.pendingStaticFilterPromotions).toBeNull();
    expect(internals.pendingStaticFilterSeenKeys).toBeNull();
    expect(internals.staticFilterTxDepth).toBe(0);

    // 1st call succeeds -> seenKey commits cleanly; 2nd call throws -> promoted filter rolls back & disconnects
    ctx.advanceTime(0.4);
    const sBind1 = ctx.sources.length;
    expect(audio.playCue('bind-fail')).toBe(true);
    flushEnded(sBind1);
    expect(internals.staticSfxFilterSeenKeys?.has('lowpass|480|1.5')).toBe(true);
    expect(internals.staticSfxFilters?.has('lowpass|480|1.5')).toBe(false);

    ctx.advanceTime(0.4);
    const fltBeforeBindFail2 = ctx.filters.length;
    ctx.failOscillatorAfter = 0;
    expect(audio.playCue('bind-fail')).toBe(false);
    expect(internals.staticSfxFilters?.has('lowpass|480|1.5')).toBe(false);
    const rolledBackBindFilter = ctx.filters.slice(fltBeforeBindFail2);
    expect(rolledBackBindFilter).toHaveLength(1);
    expect(rolledBackBindFilter[0]!.disconnectCount).toBe(1);
    expect(rolledBackBindFilter[0]!.connections.size).toBe(0);
    expect(internals.pendingStaticFilterPromotions).toBeNull();
    expect(internals.pendingStaticFilterSeenKeys).toBeNull();
    expect(internals.staticFilterTxDepth).toBe(0);

    // 4. Nested depth-1 re-entrant rollback tests (outer vs inner isolation)
    // 4a. Outer promotes bind-fail (lowpass|480|1.5); nested inner 1st-hit card-flip throws ->
    //     inner seenKey (lowpass|1650|0.8) must NOT leak, while outer promotion still succeeds!
    ctx.advanceTime(0.4);
    let inner4aResult: boolean | null = null;
    ctx.onCreateOscillator = () => {
      if (inner4aResult !== null) {
        return;
      }
      ctx.onCreateOscillator = null;
      ctx.failOscillatorAfter = 0; // inner card-flip throws AFTER buffering bodyLp seenKey
      inner4aResult = audio.playCue('card-flip');
    };
    const sOuter4a = ctx.sources.length;
    expect(audio.playCue('bind-fail')).toBe(true);
    ctx.onCreateOscillator = null;
    flushEnded(sOuter4a);
    expect(inner4aResult).toBe(false);
    expect(internals.staticSfxFilters?.has('lowpass|480|1.5')).toBe(true);
    expect(internals.staticSfxFilterSeenKeys?.has('lowpass|1650|0.8')).toBe(false);
    expect(internals.pendingStaticFilterPromotions).toBeNull();
    expect(internals.pendingStaticFilterSeenKeys).toBeNull();
    expect(internals.staticFilterTxDepth).toBe(0);

    // 4b. Fresh synth: both outer (unit-defeat) and inner (bind-fail) promote on 2nd call,
    //     inner throws (rolls back bind-fail) AND outer also throws (rolls back unit-defeat) -> 0 leaked filters!
    const ctxNested = new TestAudioContext(48000, 1.0);
    const audioNested = new NightcodexAudio({ createContext: () => ctxNested.asAudioContext() });
    expect(audioNested.unlock()).toBe(true);
    const nestedInternals = viewInternals(audioNested);
    for (const cue of ['unit-defeat', 'bind-fail'] as const) {
      ctxNested.advanceTime(0.4);
      const s = ctxNested.sources.length;
      expect(audioNested.playCue(cue)).toBe(true);
      for (const src of ctxNested.sources.slice(s)) {
        src.triggerEnded();
      }
    }
    expect(nestedInternals.staticSfxFilters?.size).toBe(0);
    expect(nestedInternals.staticSfxFilterSeenKeys?.size).toBe(2);

    ctxNested.advanceTime(0.4);
    const fltBeforeNestedDoubleFault = ctxNested.filters.length;
    let inner4bResult: boolean | null = null;
    ctxNested.onCreateOscillator = () => {
      if (inner4bResult !== null) {
        return;
      }
      ctxNested.onCreateOscillator = null;
      ctxNested.failOscillatorAfter = 0; // inner bind-fail throws after promoting lowpass|480|1.5
      inner4bResult = audioNested.playCue('bind-fail');
      // Now force outer unit-defeat's oscillator to throw as well
      ctxNested.failOscillatorAfter = 0;
    };
    expect(audioNested.playCue('unit-defeat')).toBe(false);
    ctxNested.onCreateOscillator = null;
    expect(inner4bResult).toBe(false);
    expect(nestedInternals.staticSfxFilters?.size).toBe(0);
    const rolledBackBoth = ctxNested.filters.slice(fltBeforeNestedDoubleFault);
    expect(rolledBackBoth).toHaveLength(2);
    for (const f of rolledBackBoth) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
    expect(nestedInternals.pendingStaticFilterPromotions).toBeNull();
    expect(nestedInternals.pendingStaticFilterSeenKeys).toBeNull();
    expect(nestedInternals.staticFilterTxDepth).toBe(0);

    // 4c. Nested inner succeeds (promotes bind-fail), then outer (unit-defeat) throws ->
    //     ONLY outer rolls back; inner's live promoted filter remains cached & connected!
    ctxNested.advanceTime(0.4);
    let inner4cResult: boolean | null = null;
    ctxNested.onCreateOscillator = () => {
      if (inner4cResult !== null) {
        return;
      }
      ctxNested.onCreateOscillator = null;
      inner4cResult = audioNested.playCue('bind-fail');
      ctxNested.failOscillatorAfter = 0; // outer unit-defeat throws after inner committed
    };
    expect(audioNested.playCue('unit-defeat')).toBe(false);
    ctxNested.onCreateOscillator = null;
    expect(inner4cResult).toBe(true);
    expect(nestedInternals.staticSfxFilters?.has('lowpass|480|1.5')).toBe(true);
    expect(nestedInternals.staticSfxFilters?.has('lowpass|620|1.1')).toBe(false);
    const survivingInnerFilter = nestedInternals.staticSfxFilters!.get(
      'lowpass|480|1.5',
    ) as unknown as TestBiquadFilterNode;
    expect(survivingInnerFilter.disconnectCount).toBe(0);
    expect(survivingInnerFilter.connections.size).toBe(1);
    expect(nestedInternals.pendingStaticFilterPromotions).toBeNull();
    expect(nestedInternals.pendingStaticFilterSeenKeys).toBeNull();
    expect(nestedInternals.staticFilterTxDepth).toBe(0);

    audioNested.dispose();
    audio.dispose();
  });

  it('R102-Play-3: routes static post-envelope elementSfx.ts filters through staticSfxFilters cache, slashing steady-state 5-element combat filter allocations with zero direct-source wiring or leaks', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };

    const warmAndMeasureSteadyFilters = (
      params: Parameters<NightcodexAudio['playElementalCombatSfx']>[0],
      expectedSteadyFilters: number,
      label: string,
    ): void => {
      // 2 calls promote static filters (1st transient, 2nd promotes); 3rd call measures steady state.
      for (let i = 0; i < 2; i += 1) {
        ctx.advanceTime(0.45);
        const s0 = ctx.sources.length;
        expect(audio.playElementalCombatSfx(params), `${label} warm #${i + 1}`).toBe(true);
        flushEnded(s0);
      }
      ctx.advanceTime(0.45);
      const fltBefore = ctx.filters.length;
      const srcBefore = ctx.sources.length;
      expect(audio.playElementalCombatSfx(params), `${label} steady #3`).toBe(true);
      const steadyDelta = ctx.filters.length - fltBefore;
      expect(steadyDelta, `${label} steady-state new BiquadFilterNode count`).toBe(
        expectedSteadyFilters,
      );
      flushEnded(srcBefore);
    };

    // Earth heavy neutral: stoneLp + crunchLp BOTH static -> drops from 2 filters/hit to 0!
    warmAndMeasureSteadyFilters(
      { element: 'earth', tier: 'heavy', relation: 'neutral' },
      0,
      'earth heavy neutral',
    );
    // Fire heavy neutral: hearthLp + 3x crackleBp static + swept flameLp dynamic-recycled -> drops from 5 filters/hit to 0!
    warmAndMeasureSteadyFilters(
      { element: 'fire', tier: 'heavy', relation: 'neutral' },
      0,
      'fire heavy neutral',
    );
    // Metal heavy advantage + crit: masterLp + bloomLp + critLp static + scrapeHp/scrapeBp dynamic-recycled -> drops from 5 to 0!
    warmAndMeasureSteadyFilters(
      { element: 'metal', tier: 'heavy', relation: 'advantage', isCrit: true },
      0,
      'metal heavy advantage crit',
    );
    // Wood heavy neutral + shieldAbsorbed: woodLp + deflectBp + sparkleLp static + whipBp dynamic-recycled -> drops from 4 to 0!
    warmAndMeasureSteadyFilters(
      { element: 'wood', tier: 'heavy', relation: 'neutral', shieldAbsorbed: true },
      0,
      'wood heavy shieldAbsorbed',
    );
    // Water heavy advantage + piercesShield: bloomLp + pierceLp static + waveBp/foamHp/foamLp dynamic-recycled -> drops from 5 to 0!
    warmAndMeasureSteadyFilters(
      { element: 'water', tier: 'heavy', relation: 'advantage', piercesShield: true },
      0,
      'water heavy advantage pierce',
    );

    // Core invariants on every promoted elementSfx static filter:
    // 1) Bounded <= 32, 0 AudioParam automation events, 0 disconnects while live
    // 2) ZERO AudioScheduledSourceNode ever connected directly into any cached filter
    const cachedFilters = [
      ...(internals.staticSfxFilters?.values() ?? []),
    ] as unknown as TestBiquadFilterNode[];
    expect(cachedFilters.length).toBeGreaterThanOrEqual(10);
    expect(cachedFilters.length).toBeLessThanOrEqual(32);
    const cachedSet = new Set<unknown>(cachedFilters);
    for (const f of cachedFilters) {
      expect(f.frequency.events).toHaveLength(0);
      expect(f.Q.events).toHaveLength(0);
      expect(f.disconnectCount).toBe(0);
    }
    for (const s of ctx.sources) {
      for (const d of s.everConnectedTo) {
        expect(
          cachedSet.has(d),
          `AudioScheduledSourceNode (${s.kind}) must never connect directly to cached elementSfx filter`,
        ).toBe(false);
      }
    }

    // Disadvantage hits (postOnsetLpDampMul < 1.0) MUST keep damped LPs transient (never pollute cached filter params)
    ctx.advanceTime(0.45);
    const srcDis = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'disadvantage' }),
    ).toBe(true);
    flushEnded(srcDis);
    for (const f of cachedFilters) {
      expect(f.frequency.events).toHaveLength(0);
    }

    // Dispose disconnects & clears 100% of cached elementSfx static filters
    audio.dispose();
    expect(internals.staticSfxFilters!.size).toBe(0);
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
  });

  it('R19 #1: idle-safe LRU eviction prevents permanent cache starvation after 32 keys across mixed 5F cues, calm toggles, active-voice protection, and throwing rollbacks', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };
    const playTwiceAndFinish = (play: () => boolean): void => {
      for (let rep = 0; rep < 2; rep += 1) {
        ctx.advanceTime(0.4);
        const s0 = ctx.sources.length;
        expect(play()).toBe(true);
        flushEnded(s0);
      }
    };

    // 1. Fill all 32 slots with mixed normal-mode synth cues (excluding earth/fire elementSfx)
    const elements: ReadonlyArray<ElementId | undefined> = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    for (const element of elements) {
      const opts = element !== undefined ? { element } : undefined;
      playTwiceAndFinish(() => audio.playCue('hit-heavy', opts));
      playTwiceAndFinish(() => audio.playCue('hit-crit', opts));
      playTwiceAndFinish(() => audio.playCue('shield-break', opts));
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6'), element),
      );
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1'), element),
      );
    }
    playTwiceAndFinish(() => audio.playCue('unit-defeat'));
    playTwiceAndFinish(() => audio.playCue('bind-fail'));
    playTwiceAndFinish(() => audio.playCue('card-flip'));
    playTwiceAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
    );
    playTwiceAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'wood', tier: 'heavy', relation: 'neutral' }),
    );
    expect(internals.staticSfxFilters!.size).toBe(32);

    // 2. Now repeatedly hit earth heavy neutral (2 static filters) & fire heavy neutral (4 static filters + 1 swept)
    //    After warming past the overflow eviction threshold (3 hits), 4th hit MUST hit cache (0 for earth, 1 for fire)
    //    while keeping staticSfxFilters.size strictly bounded at 32!
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(
        audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
      ).toBe(true);
      flushEnded(s0);
    }
    expect(internals.staticSfxFilters!.size).toBe(32);
    ctx.advanceTime(0.45);
    const fltBeforeEarthSteady = ctx.filters.length;
    const srcEarthSteady = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
    ).toBe(true);
    expect(
      ctx.filters.length - fltBeforeEarthSteady,
      'earth heavy neutral must reach 0 steady-state filter allocs after 32-slot LRU eviction',
    ).toBe(0);
    flushEnded(srcEarthSteady);

    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
      ).toBe(true);
      flushEnded(s0);
    }
    expect(internals.staticSfxFilters!.size).toBe(32);
    ctx.advanceTime(0.45);
    const fltBeforeFireSteady = ctx.filters.length;
    const srcFireSteady = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
    ).toBe(true);
    expect(
      ctx.filters.length - fltBeforeFireSteady,
      'fire heavy neutral must reach 0 steady-state filter allocs (static LRU-promoted + dynamic flameLp recycled)',
    ).toBe(0);
    expect(internals.staticSfxFilters!.has('lowpass|520|0.9')).toBe(true);
    flushEnded(srcFireSteady);

    // 3. Active-voice protection: keep an earth voice RINGING (do not triggerEnded) while triggering LRU evictions
    //    via calm-mode toggle -> the active earth static filters MUST NOT be disconnected while ringing!
    ctx.advanceTime(0.45);
    const srcRinging = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
    ).toBe(true);
    const ringingSources = ctx.sources.slice(srcRinging);
    const activeEarthFilter = internals.staticSfxFilters!.get(
      'lowpass|360|1',
    ) as unknown as TestBiquadFilterNode | undefined;
    expect(activeEarthFilter).toBeDefined();

    audio.setReducedStimulus(true);
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
      flushEnded(s0);
    }
    expect(activeEarthFilter!.disconnectCount).toBe(0);
    expect(activeEarthFilter!.connections.size).toBe(1);

    // 4th calm hit-heavy (metal) must now hit cache with 0 new filters!
    ctx.advanceTime(0.45);
    const fltBeforeCalmSteady = ctx.filters.length;
    const srcCalmSteady = ctx.sources.length;
    expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
    expect(
      ctx.filters.length - fltBeforeCalmSteady,
      'calm hit-heavy must promote via idle LRU eviction after flipping reducedStimulus(true)',
    ).toBe(0);
    flushEnded(srcCalmSteady);

    for (const s of ringingSources) {
      s.triggerEnded();
    }

    // 4. Mid-voice throw during an evicting promotion MUST roll back cleanly (victim stays connected, new filter disconnected)
    audio.setReducedStimulus(true);
    for (let rep = 0; rep < 2; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playCue('shield-break', { element: 'fire' })).toBe(true);
      flushEnded(s0);
    }
    const oldestKeyBeforeFault = internals.staticSfxFilters!.keys().next().value as string;
    const oldestFilterBeforeFault = internals.staticSfxFilters!.get(
      oldestKeyBeforeFault,
    ) as unknown as TestBiquadFilterNode;
    const fltBeforeEvictFault = ctx.filters.length;
    ctx.advanceTime(0.45);
    ctx.failOscillatorAfter = 0; // throws on 1st chime osc AFTER evicting softCap promotion runs
    expect(audio.playCue('shield-break', { element: 'fire' })).toBe(false);
    expect(internals.staticSfxFilters!.size).toBe(32);
    expect(internals.staticSfxFilters!.get(oldestKeyBeforeFault)).toBe(oldestFilterBeforeFault);
    expect(
      internals.staticSfxFilters!.keys().next().value,
      'R21-4: rolled-back victim must be restored at LRU head, not promoted to MRU tail',
    ).toBe(oldestKeyBeforeFault);
    expect(oldestFilterBeforeFault.disconnectCount).toBe(0);
    expect(oldestFilterBeforeFault.connections.size).toBe(1);
    const rolledBackFilters = ctx.filters.slice(fltBeforeEvictFault);
    expect(rolledBackFilters).toHaveLength(2); // transient hp + rolled-back promoted softCap
    for (const f of rolledBackFilters) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }

    // 5. Dispose cleans up all 32 surviving filters cleanly
    const finalCached = [...internals.staticSfxFilters!.values()] as unknown as TestBiquadFilterNode[];
    expect(finalCached).toHaveLength(32);
    audio.dispose();
    expect(internals.staticSfxFilters!.size).toBe(0);
    for (const f of finalCached) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
  });

  it('R21-3/4/5: skips active LRU-head filter on eviction & falls back when all 32 are busy, preserves live nested filter on outer rollback, and avoids per-hit borrow array & MRU-tail Map churn', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };
    const playTwiceAndFinish = (play: () => boolean): void => {
      for (let rep = 0; rep < 2; rep += 1) {
        ctx.advanceTime(0.4);
        const s0 = ctx.sources.length;
        expect(play()).toBe(true);
        flushEnded(s0);
      }
    };

    // --- R21-3 (P1): Pin an active ringing voice specifically on slot #0 (LRU head!) ---
    // Warm unit-defeat once and finish, then play 2nd call WITHOUT ending so 'lowpass|620|1.1' enters at slot #0 with inUse === 1
    ctx.advanceTime(0.4);
    const sWarm = ctx.sources.length;
    expect(audio.playCue('unit-defeat')).toBe(true);
    flushEnded(sWarm);
    ctx.advanceTime(0.4);
    const sLruPin = ctx.sources.length;
    expect(audio.playCue('unit-defeat')).toBe(true);
    const lruHeadSources = ctx.sources.slice(sLruPin);
    expect(internals.staticSfxFilters!.keys().next().value).toBe('lowpass|620|1.1');
    const lruHeadFilter = internals.staticSfxFilters!.get(
      'lowpass|620|1.1',
    ) as unknown as TestBiquadFilterNode;
    expect(internals.staticSfxFilterInUse!.get(lruHeadFilter as unknown as BiquadFilterNode)).toBe(1);

    // Fill the remaining 31 cache slots (without touching unit-defeat) so 'lowpass|620|1.1' stays at EXACT LRU head (slot #0)
    const elements: ReadonlyArray<ElementId | undefined> = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    for (const element of elements) {
      const opts = element !== undefined ? { element } : undefined;
      playTwiceAndFinish(() => audio.playCue('hit-heavy', opts));
      playTwiceAndFinish(() => audio.playCue('hit-crit', opts));
      playTwiceAndFinish(() => audio.playCue('shield-break', opts));
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6'), element),
      );
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1'), element),
      );
    }
    playTwiceAndFinish(() => audio.playCue('bind-fail'));
    playTwiceAndFinish(() => audio.playCue('card-flip'));
    playTwiceAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
    );
    playTwiceAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'wood', tier: 'heavy', relation: 'neutral' }),
    );
    playTwiceAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'water', tier: 'heavy', relation: 'neutral' }),
    );
    expect(internals.staticSfxFilters!.size).toBe(32);

    const keysBeforeEvict = [...internals.staticSfxFilters!.keys()];
    expect(keysBeforeEvict[0], 'slot #0 must still be the active ringing LRU head').toBe(
      'lowpass|620|1.1',
    );
    const secondOldestKey = keysBeforeEvict[1]!;
    const secondOldestFilter = internals.staticSfxFilters!.get(
      secondOldestKey,
    ) as unknown as TestBiquadFilterNode;
    expect(
      internals.staticSfxFilterInUse!.get(secondOldestFilter as unknown as BiquadFilterNode) ?? 0,
    ).toBe(0);

    // Trigger an evicting promotion via calm hit-heavy (3x): MUST skip busy slot #0 and evict idle slot #1!
    audio.setReducedStimulus(true);
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playCue('hit-heavy', { element: 'metal' })).toBe(true);
      flushEnded(s0);
    }
    expect(internals.staticSfxFilters!.size).toBe(32);
    expect(
      internals.staticSfxFilters!.has('lowpass|620|1.1'),
      'busy LRU-head slot #0 must stay cached',
    ).toBe(true);
    expect(lruHeadFilter.disconnectCount).toBe(0);
    expect(lruHeadFilter.connections.size).toBe(1);
    expect(
      internals.staticSfxFilters!.has(secondOldestKey),
      'idle slot #1 must be evicted when slot #0 is actively borrowed',
    ).toBe(false);
    expect(secondOldestFilter.disconnectCount).toBe(1);

    // All-32-in-use fallback: when every cached filter has inUse > 0, overflow promotion falls back to transient
    const syntheticPinned: BiquadFilterNode[] = [];
    for (const f of internals.staticSfxFilters!.values()) {
      if ((internals.staticSfxFilterInUse!.get(f) ?? 0) === 0) {
        internals.staticSfxFilterInUse!.set(f, 1);
        syntheticPinned.push(f);
      }
    }
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      const flt0 = ctx.filters.length;
      expect(audio.playCue('hit-heavy', { element: 'earth' })).toBe(true);
      flushEnded(s0);
      // 3rd call cannot evict because all 32 slots are busy -> stays transient and disconnects cleanly on end
      if (rep === 2) {
        const transientCreated = ctx.filters.slice(flt0);
        expect(transientCreated.length).toBeGreaterThanOrEqual(1);
        for (const f of transientCreated) {
          expect(f.disconnectCount).toBe(1);
          expect(f.connections.size).toBe(0);
        }
      }
    }
    expect(internals.staticSfxFilters!.size).toBe(32);
    for (const f of internals.staticSfxFilters!.values()) {
      expect((f as unknown as TestBiquadFilterNode).disconnectCount).toBe(0);
    }
    for (const f of syntheticPinned) {
      internals.staticSfxFilterInUse!.delete(f);
    }
    for (const s of lruHeadSources) {
      s.triggerEnded();
    }
    expect(internals.staticSfxFilterInUse!.size).toBe(0);

    // --- R21-5 (P2): Zero borrowedStaticFiltersRest heap alloc on multi-filter steady-state combat SFX + MRU-tail skip ---
    audio.setReducedStimulus(false);
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(
        audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
      ).toBe(true);
      flushEnded(s0);
    }
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
      ).toBe(true);
      flushEnded(s0);
    }
    ctx.advanceTime(0.45);
    const sEarthAlloc = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
    ).toBe(true);
    ctx.advanceTime(0.45);
    const sFireAlloc = ctx.sources.length;
    expect(
      audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', relation: 'neutral' }),
    ).toBe(true);
    expect(internals.activeVoices.size).toBe(2);
    const activeVoiceList = [...internals.activeVoices];
    const earthVoice = activeVoiceList[0]!;
    const fireVoice = activeVoiceList[1]!;
    expect(
      earthVoice.borrowedStaticFilter0,
      'R22-6: steady-state 2-filter earth voice must populate borrowedStaticFilter0',
    ).toBeDefined();
    expect(
      earthVoice.borrowedStaticFilter1,
      'R22-6: steady-state 2-filter earth voice must populate borrowedStaticFilter1',
    ).toBeDefined();
    expect(earthVoice.borrowedStaticFilter2).toBeUndefined();
    expect(earthVoice.borrowedStaticFilter3).toBeUndefined();
    expect(
      fireVoice.borrowedStaticFilter0,
      'R22-6: steady-state 4-filter fire voice must populate borrowedStaticFilter0',
    ).toBeDefined();
    expect(
      fireVoice.borrowedStaticFilter1,
      'R22-6: steady-state 4-filter fire voice must populate borrowedStaticFilter1',
    ).toBeDefined();
    expect(
      fireVoice.borrowedStaticFilter2,
      'R22-6: steady-state 4-filter fire voice must populate borrowedStaticFilter2',
    ).toBeDefined();
    expect(
      fireVoice.borrowedStaticFilter3,
      'R22-6: steady-state 4-filter fire voice must populate borrowedStaticFilter3',
    ).toBeDefined();
    expect(
      internals.staticSfxFilterInUse!.size,
      'R22-6: all 6 distinct borrowed filters across active earth + fire voices must be tracked inUse',
    ).toBe(6);
    for (const voice of activeVoiceList) {
      expect(
        voice.borrowedStaticFiltersRest,
        'R21-5: steady-state earth (2-filter) & fire (4-filter) voices must allocate zero borrowedStaticFiltersRest arrays',
      ).toBeUndefined();
    }
    flushEnded(sEarthAlloc);
    flushEnded(sFireAlloc);

    // MRU-tail skip: prime unit-defeat into cache & MRU tail first, then verify 4 repeated hits cause 0 Map.delete+set churn
    for (let rep = 0; rep < 3; rep += 1) {
      ctx.advanceTime(0.45);
      const sMruPrime = ctx.sources.length;
      expect(audio.playCue('unit-defeat')).toBe(true);
      flushEnded(sMruPrime);
    }
    expect(internals.staticSfxFilters!.has('lowpass|620|1.1')).toBe(true);
    const deleteSpy = vi.spyOn(internals.staticSfxFilters!, 'delete');
    for (let rep = 0; rep < 4; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playCue('unit-defeat')).toBe(true);
      flushEnded(s0);
    }
    expect(
      deleteSpy,
      'R21-5: repeated hits on already-MRU-tail filter must skip Map.delete+set churn',
    ).not.toHaveBeenCalled();
    deleteSpy.mockRestore();

    audio.dispose();

    // --- R21-4 (P1): Nested inner voice commits on outer's newly promoted filter, then outer throws ---
    // Outer rollback MUST NOT disconnect the live filter out from under the committed inner voice!
    const ctxNested = new TestAudioContext(48000, 1.0);
    const audioNested = new NightcodexAudio({ createContext: () => ctxNested.asAudioContext() });
    expect(audioNested.unlock()).toBe(true);
    const nestedInternals = viewInternals(audioNested);

    // Warm unit-defeat once so next call promotes 'lowpass|620|1.1'
    ctxNested.advanceTime(0.4);
    const sN0 = ctxNested.sources.length;
    expect(audioNested.playCue('unit-defeat')).toBe(true);
    for (const s of ctxNested.sources.slice(sN0)) {
      s.triggerEnded();
    }
    expect(nestedInternals.staticSfxFilters!.size).toBe(0);

    ctxNested.advanceTime(0.4);
    let innerCommitted: boolean | null = null;
    let innerSources: EndedSourceNode[] = [];
    ctxNested.onCreateOscillator = () => {
      if (innerCommitted !== null) {
        return;
      }
      ctxNested.onCreateOscillator = null;
      // Outer has JUST promoted 'lowpass|620|1.1' into staticSfxFilters; inner now hits & borrows it!
      ctxNested.advanceTime(0.15);
      const innerStart = ctxNested.sources.length;
      innerCommitted = audioNested.playCue('unit-defeat');
      innerSources = ctxNested.sources.slice(innerStart);
      // Now force outer to throw after inner has committed!
      ctxNested.failOscillatorAfter = 0;
    };
    expect(audioNested.playCue('unit-defeat')).toBe(false);
    ctxNested.onCreateOscillator = null;
    expect(innerCommitted).toBe(true);
    expect(innerSources.length).toBeGreaterThan(0);

    const survivingFilter = nestedInternals.staticSfxFilters!.get(
      'lowpass|620|1.1',
    ) as unknown as TestBiquadFilterNode | undefined;
    expect(
      survivingFilter,
      'R21-4: filter still borrowed by committed inner voice must remain cached after outer rollback',
    ).toBeDefined();
    expect(survivingFilter!.disconnectCount).toBe(0);
    expect(survivingFilter!.connections.size).toBe(1);
    expect(
      nestedInternals.staticSfxFilterInUse!.get(survivingFilter as unknown as BiquadFilterNode),
    ).toBe(1);

    for (const s of innerSources) {
      s.triggerEnded();
    }
    expect(nestedInternals.staticSfxFilterInUse!.size).toBe(0);
    audioNested.dispose();
  });

  it('R22-1 (P1): rollback after re-entrant victim re-promotion never orphans newer filter or shrinks/corrupts cache', () => {
    // --- R22-1 (P1): Re-entrant victim re-promotion during outer evicting rollback ---
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (startIdx: number): void => {
      for (const s of ctx.sources.slice(startIdx)) {
        s.triggerEnded();
      }
    };
    const playTwiceAndFinish = (fn: () => boolean): void => {
      for (let i = 0; i < 2; i += 1) {
        ctx.advanceTime(0.45);
        const s0 = ctx.sources.length;
        expect(fn()).toBe(true);
        flushEnded(s0);
      }
    };

    // 1. Prime bind-fail FIRST so its static filter sits at LRU head (slot #0)
    playTwiceAndFinish(() => audio.playCue('bind-fail'));
    expect(internals.staticSfxFilters!.size).toBe(1);
    const initialHead = internals.staticSfxFilters!.entries().next().value as
      | [string, BiquadFilterNode]
      | undefined;
    expect(initialHead).toBeDefined();
    const [kVictim, fVictimRaw] = initialHead!;
    const fVictim = fVictimRaw as unknown as TestBiquadFilterNode;

    // 2. Fill remaining 31 slots without touching bind-fail or unit-defeat
    const elements: ReadonlyArray<ElementId | undefined> = [
      undefined,
      'metal',
      'wood',
      'water',
      'fire',
      'earth',
    ];
    for (const element of elements) {
      if (internals.staticSfxFilters!.size >= 32) {
        break;
      }
      const opts = element !== undefined ? { element } : undefined;
      playTwiceAndFinish(() => audio.playCue('hit-heavy', opts));
      if (internals.staticSfxFilters!.size >= 32) break;
      playTwiceAndFinish(() => audio.playCue('hit-crit', opts));
      if (internals.staticSfxFilters!.size >= 32) break;
      playTwiceAndFinish(() => audio.playCue('shield-break', opts));
      if (internals.staticSfxFilters!.size >= 32) break;
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6'), element),
      );
      if (internals.staticSfxFilters!.size >= 32) break;
      playTwiceAndFinish(() =>
        audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1'), element),
      );
    }
    if (internals.staticSfxFilters!.size < 32) {
      playTwiceAndFinish(() => audio.playCue('card-flip'));
    }
    if (internals.staticSfxFilters!.size < 32) {
      playTwiceAndFinish(() =>
        audio.playElementalCombatSfx({ element: 'metal', tier: 'heavy', relation: 'neutral' }),
      );
    }
    if (internals.staticSfxFilters!.size < 32) {
      playTwiceAndFinish(() =>
        audio.playElementalCombatSfx({ element: 'wood', tier: 'heavy', relation: 'neutral' }),
      );
    }
    if (internals.staticSfxFilters!.size < 32) {
      playTwiceAndFinish(() => audio.playCue('ui-click'));
    }
    if (internals.staticSfxFilters!.size < 32) {
      playTwiceAndFinish(() =>
        audio.playElementalCombatSfx({ element: 'earth', tier: 'heavy', relation: 'neutral' }),
      );
    }
    expect(internals.staticSfxFilters!.size).toBe(32);
    expect(internals.staticSfxFilterInUse!.size).toBe(0);
    expect(internals.staticSfxFilters!.has('lowpass|620|1.1')).toBe(false);
    expect(internals.staticSfxFilters!.entries().next().value?.[0]).toBe(kVictim);

    // 3. Warm unit-defeat ('lowpass|620|1.1') to overflowHits === 2 (non-evicting)
    for (let rep = 0; rep < 2; rep += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playCue('unit-defeat')).toBe(true);
      flushEnded(s0);
    }
    expect(internals.staticSfxFilters!.has('lowpass|620|1.1')).toBe(false);
    expect(internals.staticSfxFilters!.entries().next().value?.[0]).toBe(kVictim);

    // 4. Outer unit-defeat promotes 'lowpass|620|1.1' (evicting kVictim/fVictim).
    //    Inside outer's build(), nested bind-fail fires 3x to re-promote kVictim -> fVictimNew (active!),
    //    then outer throws!
    let innerNewFilter: TestBiquadFilterNode | undefined;
    let innerActiveSources: EndedSourceNode[] = [];
    ctx.advanceTime(0.45);
    ctx.onCreateOscillator = () => {
      ctx.onCreateOscillator = null;
      expect(internals.staticSfxFilters!.has('lowpass|620|1.1')).toBe(true);
      expect(internals.staticSfxFilters!.has(kVictim)).toBe(false);
      // 3x bind-fail: 1st & 2nd bump overflowHits (0->1->2), 3rd re-promotes kVictim -> fVictimNew
      for (let i = 0; i < 3; i += 1) {
        ctx.advanceTime(0.45);
        const s0 = ctx.sources.length;
        expect(audio.playCue('bind-fail')).toBe(true);
        if (i < 2) {
          flushEnded(s0);
        } else {
          innerActiveSources = ctx.sources.slice(s0);
        }
      }
      innerNewFilter = internals.staticSfxFilters!.get(kVictim) as unknown as
        | TestBiquadFilterNode
        | undefined;
      expect(innerNewFilter).toBeDefined();
      expect(innerNewFilter).not.toBe(fVictim);
      ctx.failOscillatorAfter = 0;
    };
    expect(audio.playCue('unit-defeat')).toBe(false);
    ctx.onCreateOscillator = null;
    ctx.failOscillatorAfter = null;

    expect(
      internals.staticSfxFilters!.get(kVictim),
      'R22-1: rollback must NOT overwrite newer re-promoted kVictim filter with stale fVictim',
    ).toBe(innerNewFilter as unknown as BiquadFilterNode);
    expect(innerNewFilter!.disconnectCount).toBe(0);
    expect(innerNewFilter!.connections.size).toBe(1);
    expect(
      fVictim.connections.size,
      'R22-1: stale deferred-evict fVictim must be cleanly disconnected when kVictim was re-promoted',
    ).toBe(0);
    expect(fVictim.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(internals.staticSfxFilters!.size).toBe(31);

    for (const s of innerActiveSources) {
      s.triggerEnded();
    }
    expect(internals.staticSfxFilterInUse!.size).toBe(0);
    audio.dispose();
    for (const f of ctx.filters) {
      expect(
        f.connections.size,
        'R22-1: zero BiquadFilterNode leaks may survive audio.dispose()',
      ).toBe(0);
    }
  });

  it('R22-5 (P2): re-entrant audio.dispose() during build() returning normally never leaks activeVoices or connected nodes', () => {
    // --- R22-5 (P2): Re-entrant audio.dispose() inside build() when build() returns without throwing ---
    const ctxDisp = new TestAudioContext(48000, 1.0);
    const audioDisp = new NightcodexAudio({ createContext: () => ctxDisp.asAudioContext() });
    expect(audioDisp.unlock()).toBe(true);
    const dispInternals = viewInternals(audioDisp);

    ctxDisp.advanceTime(0.45);
    ctxDisp.onCreateOscillator = () => {
      ctxDisp.onCreateOscillator = null;
      audioDisp.dispose();
    };
    expect(
      audioDisp.playCue('unit-defeat'),
      'R22-5: playCue must return false when audio.dispose() ran re-entrantly during voice construction',
    ).toBe(false);
    expect(
      dispInternals.activeVoices.size,
      'R22-5: disposed engine must never register a leaked activeVoice',
    ).toBe(0);
    expect(dispInternals.staticSfxFilterInUse!.size).toBe(0);
    for (const s of ctxDisp.sources) {
      expect(s.connections.size, 'R22-5: all mid-build sources must be disconnected').toBe(0);
    }
    for (const f of ctxDisp.filters) {
      expect(f.connections.size, 'R22-5: all mid-build filters must be disconnected').toBe(0);
    }
    for (const g of ctxDisp.gains) {
      expect(g.connections.size, 'R22-5: all mid-build gains must be disconnected').toBe(0);
    }
  });

  it('R23-2 (P1): re-entrant audio.dispose() triggered by victim eviction inside trackVoice() never leaks the 25th activeVoice', () => {
    const ctxEvict = new TestAudioContext(48000, 1.0);
    const audioEvict = new NightcodexAudio({ createContext: () => ctxEvict.asAudioContext() });
    expect(audioEvict.unlock()).toBe(true);
    const evictInternals = viewInternals(audioEvict);

    // Fill activeVoices to exact MAX_ACTIVE_VOICES (24) without ending any voice
    for (let i = 0; i < 24; i += 1) {
      ctxEvict.advanceTime(0.45);
      expect(audioEvict.playCue('unit-defeat')).toBe(true);
    }
    expect(evictInternals.activeVoices.size).toBe(24);

    // Sabotage oldest active voice's first oscillator stop() to invoke audioEvict.dispose() re-entrantly
    const oldestOsc = ctxEvict.oscillators[0]!;
    let triggeredDispose = false;
    oldestOsc.stop = () => {
      if (!triggeredDispose) {
        triggeredDispose = true;
        audioEvict.dispose();
      }
    };

    // 25th voice triggers trackVoice() eviction of oldest voice -> re-entrant dispose()
    ctxEvict.advanceTime(0.45);
    expect(
      audioEvict.playCue('unit-defeat'),
      'R23-2: 25th voice must return false when victim eviction triggers re-entrant audio.dispose()',
    ).toBe(false);
    expect(triggeredDispose).toBe(true);
    expect(
      evictInternals.activeVoices.size,
      'R23-2: disposed engine must never add the 25th voice into activeVoices',
    ).toBe(0);
    expect(evictInternals.staticSfxFilterInUse!.size).toBe(0);
    for (const s of ctxEvict.sources) {
      expect(s.connections.size, 'R23-2: every source must be disconnected after re-entrant dispose').toBe(0);
    }
    for (const f of ctxEvict.filters) {
      expect(f.connections.size, 'R23-2: every filter must be disconnected after re-entrant dispose').toBe(0);
    }
    for (const g of ctxEvict.gains) {
      expect(g.connections.size, 'R23-2: every gain must be disconnected after re-entrant dispose').toBe(0);
    }
  });

  it('R108-Play-2: pools static post-envelope eventVoices (blocked-thud, wait-settle) and secret-reveal (slabLp) filters into staticSfxFilters with zero direct-source wiring or param automation', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const flushEnded = (srcStart: number): void => {
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };

    const warmAndMeasureSteady = (
      label: string,
      play: () => boolean,
      expectedFirstCallFilters: number,
      expectedSteadyFilters: number,
    ): void => {
      let firstDelta = -1;
      for (let i = 0; i < 2; i += 1) {
        ctx.advanceTime(0.45);
        const f0 = ctx.filters.length;
        const s0 = ctx.sources.length;
        expect(play(), `${label} warm #${i + 1}`).toBe(true);
        if (i === 0) {
          firstDelta = ctx.filters.length - f0;
        }
        flushEnded(s0);
      }
      expect(firstDelta, `${label} uncached 1st-call filter count`).toBe(expectedFirstCallFilters);

      ctx.advanceTime(0.45);
      const fSteady = ctx.filters.length;
      const sSteady = ctx.sources.length;
      expect(play(), `${label} steady #3`).toBe(true);
      expect(
        ctx.filters.length - fSteady,
        `${label} steady-state new BiquadFilterNode count (1 pooled static filter saved)`,
      ).toBe(expectedSteadyFilters);
      flushEnded(sSteady);
    };

    // Blocked thud (wall): thudLp static + bp dynamic-recycled -> steady drops from 2 filters to 0!
    warmAndMeasureSteady(
      'blocked-thud(wall)',
      () => audio.playBlockedThudSfx({ kind: 'wall' }),
      2,
      0,
    );
    // Blocked thud (rejected): 1st call reuses 1 idle bp (2 new); steady drops from 3 filters to 0!
    warmAndMeasureSteady(
      'blocked-thud(rejected)',
      () => audio.playBlockedThudSfx({ kind: 'rejected' }),
      2,
      0,
    );
    // Wait settle: 1st call reuses 1 idle bp (1 new); steady drops from 2 filters to 0!
    warmAndMeasureSteady('wait-settle', () => audio.playWaitSettleSfx(), 1, 0);
    // Secret reveal: 1st call reuses 2 idle dynamic filters (1 new slabLp); steady drops from 3 filters to 0!
    warmAndMeasureSteady('secret-reveal', () => audio.playSecretRevealSfx(), 1, 0);

    // Swept eventVoices (e.g. shield-gain) MUST keep swept master LP outside staticSfxFilters
    ctx.advanceTime(0.45);
    const cachedBeforeShield = internals.staticSfxFilters!.size;
    for (let i = 0; i < 3; i += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playShieldGainSfx({ element: 'wood' })).toBe(true);
      flushEnded(s0);
    }
    expect(internals.staticSfxFilters!.size).toBe(cachedBeforeShield);

    // Core invariants across all promoted cached filters:
    // 0 AudioParam automation events, 0 disconnects while live, bounded <= 32, 0 direct source connections
    const cachedFilters = [
      ...(internals.staticSfxFilters?.values() ?? []),
    ] as unknown as TestBiquadFilterNode[];
    expect(cachedFilters.length).toBeGreaterThanOrEqual(4);
    expect(cachedFilters.length).toBeLessThanOrEqual(32);
    const cachedSet = new Set<unknown>(cachedFilters);
    for (const f of cachedFilters) {
      expect(f.frequency.events).toHaveLength(0);
      expect(f.Q.events).toHaveLength(0);
      expect(f.disconnectCount).toBe(0);
    }
    for (const src of ctx.sources) {
      for (const dst of src.everConnectedTo) {
        expect(
          cachedSet.has(dst),
          `AudioScheduledSourceNode (${src.kind}) must never connect directly to a cached static filter`,
        ).toBe(false);
      }
    }

    // Aggregate steady-state allocation savings across 20x each cue (baseline: 200 -> static+dynamic pooled: 0, -100%)
    const fltBeforeRun = ctx.filters.length;
    for (let i = 0; i < 20; i += 1) {
      ctx.advanceTime(0.45);
      const s0 = ctx.sources.length;
      expect(audio.playBlockedThudSfx({ kind: 'wall' })).toBe(true);
      flushEnded(s0);
      ctx.advanceTime(0.45);
      const s1 = ctx.sources.length;
      expect(audio.playBlockedThudSfx({ kind: 'rejected' })).toBe(true);
      flushEnded(s1);
      ctx.advanceTime(0.45);
      const s2 = ctx.sources.length;
      expect(audio.playWaitSettleSfx()).toBe(true);
      flushEnded(s2);
      ctx.advanceTime(0.45);
      const s3 = ctx.sources.length;
      expect(audio.playSecretRevealSfx()).toBe(true);
      flushEnded(s3);
    }
    expect(ctx.filters.length - fltBeforeRun).toBe(0);

    audio.dispose();
    expect(internals.staticSfxFilters!.size).toBe(0);
    for (const f of cachedFilters) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
  });

  it('R24-2 (P1): re-entrant stopAllSfx() or dispose() during trackVoice() source.onended binding never binds onended onto subsequent disposed sources', () => {
    // Case A: s0.onended setter triggers stopAllSfx() (this.disposed stays false, voice.disposed flips true)
    const ctxStop = new TestAudioContext(48000, 1.0);
    const audioStop = new NightcodexAudio({ createContext: () => ctxStop.asAudioContext() });
    expect(audioStop.unlock()).toBe(true);
    const stopInternals = viewInternals(audioStop);

    const origCreateOsc = ctxStop.createOscillator.bind(ctxStop);
    let createdOscIdx = 0;
    let s1OnendedSets = 0;
    let triggeredStopAll = false;
    ctxStop.createOscillator = () => {
      const osc = origCreateOsc();
      const idx = createdOscIdx;
      createdOscIdx += 1;
      if (idx === 0) {
        let backing: (() => void) | null = null;
        Object.defineProperty(osc, 'onended', {
          get: () => backing,
          set: (fn: (() => void) | null) => {
            backing = fn;
            if (fn !== null && !triggeredStopAll) {
              triggeredStopAll = true;
              audioStop.stopAllSfx();
            }
          },
          configurable: true,
        });
      } else if (idx === 1) {
        let backing: (() => void) | null = null;
        Object.defineProperty(osc, 'onended', {
          get: () => backing,
          set: (fn: (() => void) | null) => {
            if (fn !== null) {
              s1OnendedSets += 1;
            }
            backing = fn;
          },
          configurable: true,
        });
      }
      return osc;
    };

    expect(audioStop.playCue('unit-defeat')).toBe(true);
    expect(triggeredStopAll).toBe(true);
    expect(stopInternals.activeVoices.size).toBe(0);
    expect(
      s1OnendedSets,
      'R24-2 Case A: trackVoice must stop binding onended to s1 after re-entrant stopAllSfx() disposed voice',
    ).toBe(0);
    for (const s of ctxStop.sources) {
      expect(s.onended, 'R24-2 Case A: zero leaked onended closures after re-entrant stopAllSfx()').toBeNull();
      expect(s.connections.size).toBe(0);
    }
    audioStop.dispose();

    // Case B: s0.onended setter triggers audio.dispose() (both this.disposed and voice.disposed flip true)
    const ctxDisp = new TestAudioContext(48000, 1.0);
    const audioDisp = new NightcodexAudio({ createContext: () => ctxDisp.asAudioContext() });
    expect(audioDisp.unlock()).toBe(true);
    const dispInternals = viewInternals(audioDisp);

    const origCreateOsc2 = ctxDisp.createOscillator.bind(ctxDisp);
    let createdOscIdx2 = 0;
    let s1OnendedSets2 = 0;
    let triggeredDispose = false;
    ctxDisp.createOscillator = () => {
      const osc = origCreateOsc2();
      const idx = createdOscIdx2;
      createdOscIdx2 += 1;
      if (idx === 0) {
        let backing: (() => void) | null = null;
        Object.defineProperty(osc, 'onended', {
          get: () => backing,
          set: (fn: (() => void) | null) => {
            backing = fn;
            if (fn !== null && !triggeredDispose) {
              triggeredDispose = true;
              audioDisp.dispose();
            }
          },
          configurable: true,
        });
      } else if (idx === 1) {
        let backing: (() => void) | null = null;
        Object.defineProperty(osc, 'onended', {
          get: () => backing,
          set: (fn: (() => void) | null) => {
            if (fn !== null) {
              s1OnendedSets2 += 1;
            }
            backing = fn;
          },
          configurable: true,
        });
      }
      return osc;
    };

    expect(audioDisp.playCue('unit-defeat')).toBe(false);
    expect(triggeredDispose).toBe(true);
    expect(dispInternals.activeVoices.size).toBe(0);
    expect(dispInternals.staticSfxFilterInUse!.size).toBe(0);
    expect(
      s1OnendedSets2,
      'R24-2 Case B: trackVoice must not mutate s1.onended after re-entrant audio.dispose()',
    ).toBe(0);
    for (const s of ctxDisp.sources) {
      expect(s.onended, 'R24-2 Case B: zero leaked onended closures after re-entrant dispose()').toBeNull();
      expect(s.connections.size).toBe(0);
    }
  });
});

// =============================================================================
// 4. Static Hygiene Guard
// =============================================================================

describe('R6-A Audio Synth — static hygiene', () => {
  it('contains zero forbidden type escapes, lint suppressions, unseeded random, TS parameter properties, or forbidden terms', () => {
    const files = [
      path.resolve(process.cwd(), 'src/audio/synth.ts'),
      path.resolve(process.cwd(), 'tests/perf-r6-audio-synth.test.ts'),
    ];
    const forbidden: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
      { label: 'untyped annotation', re: new RegExp(':\\s*an' + 'y\\b') },
      { label: 'untyped cast', re: new RegExp('\\bas\\s+an' + 'y\\b') },
      { label: 'ts ignore directive', re: new RegExp('@ts' + '-ignore') },
      { label: 'ts expect-error directive', re: new RegExp('@ts' + '-expect-error') },
      { label: 'eslint suppression', re: new RegExp('eslint' + '-disable') },
      { label: 'unseeded Math random', re: new RegExp('\\bMath\\.' + 'random\\s*\\(') },
      {
        label: 'TS constructor parameter property',
        re: new RegExp(
          'constructor\\s*\\([^)]*\\b(?:pub' + 'lic|pri' + 'vate|pro' + 'tected)\\s+(?:readonly\\s+)?\\w+\\s*:',
        ),
      },
    ];

    for (const filePath of files) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(src), `${path.basename(filePath)} must not contain forbidden terms`).toBeNull();
      for (const rule of forbidden) {
        expect(rule.re.test(src), `${path.basename(filePath)} must not contain ${rule.label}`).toBe(
          false,
        );
      }
    }
  });
});

// =============================================================================
// 5. R113-Play-1 — Bounded Exclusive Recyclable Dynamic BiquadFilterNode Free-List
// =============================================================================

interface R113DynamicPoolInternalsView extends SynthInternalsView {
  readonly idleDynamicSfxFilters?: readonly BiquadFilterNode[];
  readonly idleDynamicSfxFilterSet?: ReadonlySet<BiquadFilterNode>;
  dynamicSfxFilterCtx?: AudioContext | null;
  acquireDynamicSfxFilter?: (ctx: AudioContext) => BiquadFilterNode;
  runTrackedVoice?: (
    build: (sources: AudioScheduledSourceNode[], nodes: AudioNode[]) => void,
    isAmbience?: boolean,
    startSec?: number,
  ) => unknown;
}

function viewR113Internals(audio: NightcodexAudio): R113DynamicPoolInternalsView {
  return audio as unknown as R113DynamicPoolInternalsView;
}

describe('R113-Play-1 Audio Synth — bounded exclusive recyclable dynamic BiquadFilterNode free-list', () => {
  it('slashes createBiquadFilter() allocations by >= 75% across a mixed 18-round combat + event workload while capping idleDynamicSfxFilters <= 32', () => {
    const runMixedWorkload = (recycleNaturally: boolean): {
      readonly totalFilters: number;
      readonly idlePoolLen: number;
      readonly staticCacheSize: number;
      readonly lastRoundNewFilters: number;
    } => {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const finishCall = (srcStart: number): void => {
        if (recycleNaturally) {
          for (const s of ctx.sources.slice(srcStart)) {
            s.triggerEnded();
          }
        } else {
          audio.stopAllSfx();
        }
      };

      const step = (label: string, invoke: () => boolean): void => {
        ctx.advanceTime(0.5);
        const s0 = ctx.sources.length;
        expect(invoke(), label).toBe(true);
        finishCall(s0);
      };

      const rounds = 18;
      let lastRoundNewFilters = 0;

      for (let r = 0; r < rounds; r += 1) {
        const fltRoundStart = ctx.filters.length;

        // 5-element combat voices (including advantage/crit/pierce/absorb/disadvantage)
        step(`r${r}: metal`, () =>
          audio.playElementalCombatSfx({
            element: 'metal',
            tier: 'heavy',
            relation: 'advantage',
            isCrit: true,
          }),
        );
        step(`r${r}: wood`, () =>
          audio.playElementalCombatSfx({
            element: 'wood',
            tier: 'heavy',
            relation: 'neutral',
            shieldAbsorbed: true,
          }),
        );
        step(`r${r}: water`, () =>
          audio.playElementalCombatSfx({
            element: 'water',
            tier: 'heavy',
            relation: 'advantage',
            piercesShield: true,
          }),
        );
        step(`r${r}: fire`, () =>
          audio.playElementalCombatSfx({
            element: 'fire',
            tier: 'heavy',
            relation: 'neutral',
          }),
        );
        step(`r${r}: earth-disadv`, () =>
          audio.playElementalCombatSfx({
            element: 'earth',
            tier: 'heavy',
            relation: 'disadvantage',
          }),
        );

        // High-frequency synth cues & clan payoffs
        step(`r${r}: heal`, () => audio.playCue('heal', { element: 'wood' }));
        step(`r${r}: weakness-add`, () => audio.playCue('weakness-add', { element: 'earth' }));
        step(`r${r}: clan-ember`, () =>
          audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6'), 'fire'),
        );
        step(`r${r}: clan-seal`, () =>
          audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1'), 'earth'),
        );
        step(`r${r}: clan-echo`, () =>
          audio.playBattleEvent(makeTestBattleEvent('echo_discharge', '回声 8'), 'metal'),
        );
        step(`r${r}: clan-corrode`, () =>
          audio.playBattleEvent(makeTestBattleEvent('corrode_tick', '蚀 -4'), 'water'),
        );
        step(`r${r}: unit-swap`, () => audio.playCue('unit-swap', { element: 'water' }));
        step(`r${r}: bind-cast`, () => audio.playCue('bind-cast'));
        step(`r${r}: bind-success`, () => audio.playCue('bind-success', { element: 'metal' }));
        step(`r${r}: unlock-chime`, () => audio.playCue('unlock-chime'));
        step(`r${r}: boss-gong`, () => audio.playCue('boss-gong'));
        step(`r${r}: secret-reveal`, () => audio.playSecretRevealSfx());
        step(`r${r}: level-up`, () => audio.playLevelUpCue());

        // High-frequency eventVoices (shield-gain, buff-gain, evade, trap, encounter, floor, trial, blocked, wait)
        step(`r${r}: shield-gain`, () => audio.playShieldGainSfx({ element: 'earth' }));
        step(`r${r}: buff-gain`, () => audio.playBuffGainSfx({ element: 'wood' }));
        step(`r${r}: evade-whoosh`, () => audio.playEvadeWhooshSfx({ element: 'water' }));
        step(`r${r}: trap-trigger`, () => audio.playTrapTriggerSfx({ kind: 'spike_plate' }));
        step(`r${r}: encounter-start`, () => audio.playEncounterStartSfx({ tier: 'normal' }));
        step(`r${r}: floor-descend`, () => audio.playFloorDescendSfx({ floor: 2 }));
        step(`r${r}: elite-trial`, () => audio.playEliteTrialSfx({ kind: 'enter' }));
        step(`r${r}: blocked-thud`, () => audio.playBlockedThudSfx({ kind: 'wall' }));
        step(`r${r}: wait-settle`, () => audio.playWaitSettleSfx());

        lastRoundNewFilters = ctx.filters.length - fltRoundStart;
        expect(internals.idleDynamicSfxFilters?.length ?? 0).toBeLessThanOrEqual(32);
      }

      const idlePoolLen = internals.idleDynamicSfxFilters?.length ?? 0;
      const staticCacheSize = internals.staticSfxFilters?.size ?? 0;
      const totalFilters = ctx.filters.length;
      audio.dispose();
      expect(internals.idleDynamicSfxFilters?.length ?? 0).toBe(0);
      return { totalFilters, idlePoolLen, staticCacheSize, lastRoundNewFilters };
    };

    const baseline = runMixedWorkload(false);
    const pooled = runMixedWorkload(true);

    const reductionRatio = (baseline.totalFilters - pooled.totalFilters) / baseline.totalFilters;
    expect(baseline.totalFilters).toBeGreaterThan(500);
    expect(
      reductionRatio,
      `Expected >= 75% filter allocation drop (baseline=${baseline.totalFilters}, pooled=${pooled.totalFilters}, drop=${(reductionRatio * 100).toFixed(1)}%)`,
    ).toBeGreaterThanOrEqual(0.75);
    expect(pooled.idlePoolLen).toBeGreaterThan(0);
    expect(pooled.idlePoolLen).toBeLessThanOrEqual(32);
    expect(pooled.staticCacheSize).toBeLessThanOrEqual(32);
    // Steady-state last round allocates ONLY the 2 R6-A locked swept clan filters (clan-echo lp + clan-corrode lp)
    expect(pooled.lastRoundNewFilters).toBeLessThanOrEqual(2);
  });

  it('enforces strict per-voice exclusivity for 3 concurrent overlapping voices, resets params cleanly on natural onended, reuses with 0 new allocations, and caps idle pool at 32', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewR113Internals(audio);

    // 1. Start 3 concurrent overlapping `heal` voices (2 dynamic filters each: healLp lowpass + shimmerBp bandpass)
    const wave1SourceStart = ctx.sources.length;
    const wave1FilterStart = ctx.filters.length;
    for (let i = 0; i < 3; i += 1) {
      ctx.advanceTime(0.25);
      expect(audio.playCue('heal', { element: 'fire' })).toBe(true);
    }
    expect(internals.activeVoices.size).toBe(3);
    const wave1Filters = ctx.filters.slice(wave1FilterStart);
    expect(wave1Filters).toHaveLength(6);
    expect(new Set(wave1Filters).size).toBe(6);
    expect(internals.idleDynamicSfxFilters?.length ?? 0).toBe(0);

    // Spy on cancelScheduledValues across frequency, Q, gain, detune for all 6 filters
    const cancelSpies = wave1Filters.map((f) => ({
      freq: vi.spyOn(f.frequency, 'cancelScheduledValues'),
      q: vi.spyOn(f.Q, 'cancelScheduledValues'),
      gain: vi.spyOn(f.gain, 'cancelScheduledValues'),
      detune: vi.spyOn(f.detune, 'cancelScheduledValues'),
    }));

    // 2. Naturally end all 3 voices -> all 6 filters disconnect, reset cleanly, and enter idleDynamicSfxFilters
    for (const s of ctx.sources.slice(wave1SourceStart)) {
      s.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.idleDynamicSfxFilters).toHaveLength(6);
    for (let i = 0; i < wave1Filters.length; i += 1) {
      const f = wave1Filters[i]!;
      const spy = cancelSpies[i]!;
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
      expect(spy.freq).toHaveBeenCalledWith(0);
      expect(spy.q).toHaveBeenCalledWith(0);
      expect(spy.gain).toHaveBeenCalledWith(0);
      expect(spy.detune).toHaveBeenCalledWith(0);
      expect(f.type).toBe('lowpass');
      expect(f.frequency.value).toBe(350);
      expect(f.Q.value).toBe(1);
      expect(f.gain.value).toBe(0);
      expect(f.detune.value).toBe(0);
    }

    // 3. Next wave of 3 concurrent overlapping `heal` voices allocates 0 new BiquadFilterNodes
    const fltBeforeWave2 = ctx.filters.length;
    const wave2SourceStart = ctx.sources.length;
    for (let i = 0; i < 3; i += 1) {
      ctx.advanceTime(0.25);
      expect(audio.playCue('heal', { element: 'water' })).toBe(true);
    }
    expect(ctx.filters.length).toBe(fltBeforeWave2);
    expect(internals.activeVoices.size).toBe(3);
    expect(internals.idleDynamicSfxFilters).toHaveLength(0);
    for (const s of ctx.sources.slice(wave2SourceStart)) {
      s.triggerEnded();
    }
    expect(internals.idleDynamicSfxFilters).toHaveLength(6);

    // 4. Hard cap <= 32: 20 concurrent `heal` voices (40 dynamic filters) all naturally end -> cap stops at 32
    const capSourceStart = ctx.sources.length;
    for (let i = 0; i < 20; i += 1) {
      ctx.advanceTime(0.25);
      expect(audio.playCue('heal', { element: 'earth' })).toBe(true);
    }
    expect(internals.activeVoices.size).toBe(20);
    for (const s of ctx.sources.slice(capSourceStart)) {
      s.triggerEnded();
    }
    expect(internals.activeVoices.size).toBe(0);
    expect(internals.idleDynamicSfxFilters).toHaveLength(32);

    audio.dispose();
    expect(internals.idleDynamicSfxFilters).toHaveLength(0);
  });

  it('never recycles on stopAllSfx, MAX_ACTIVE_VOICES eviction, mid-build throw rollback, minimal/throwing mocks, ambience, or cross-AudioContext swap, and clears 100% on dispose', () => {
    // 1. stopAllSfx() must NEVER recycle active voice filters
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const fltStart = ctx.filters.length;
      expect(audio.playCue('heal')).toBe(true);
      expect(ctx.filters.length - fltStart).toBe(2);
      audio.stopAllSfx();
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      for (const f of ctx.filters.slice(fltStart)) {
        expect(f.connections.size).toBe(0);
      }
      audio.dispose();
    }

    // 2. Exceeding MAX_ACTIVE_VOICES (24) evicts oldest voice via disposeVoice -> NEVER recycled
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      for (let i = 0; i < 25; i += 1) {
        ctx.advanceTime(0.3);
        expect(audio.playCue('weakness-add')).toBe(true);
      }
      expect(internals.activeVoices.size).toBe(24);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      audio.dispose();
    }

    // 3. Mid-build throw rollback discards popped dynamic filters (never returns them to idle pool)
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const s0 = ctx.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      for (const s of ctx.sources.slice(s0)) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      const poppedFilters = [...internals.idleDynamicSfxFilters!];

      ctx.advanceTime(0.4);
      ctx.failOscillatorAfter = 0; // throws AFTER healLp + shimmerBp were popped from idle pool
      expect(audio.playCue('heal')).toBe(false);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      for (const f of poppedFilters) {
        expect((f as unknown as TestBiquadFilterNode).connections.size).toBe(0);
      }
      audio.dispose();
    }

    // 4. Minimal mock missing cancelScheduledValues (and missing gain) fails closed without throwing
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const origCreateFilter = ctx.createBiquadFilter.bind(ctx);
      let callIdx = 0;
      ctx.createBiquadFilter = () => {
        const f = origCreateFilter();
        callIdx += 1;
        if (callIdx === 1) {
          Object.defineProperty(f.frequency, 'cancelScheduledValues', {
            value: undefined,
            configurable: true,
          });
        } else {
          Object.defineProperty(f, 'gain', {
            value: undefined,
            configurable: true,
          });
        }
        return f;
      };
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const s0 = ctx.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      expect(() => {
        for (const s of ctx.sources.slice(s0)) {
          s.triggerEnded();
        }
      }).not.toThrow();
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      audio.dispose();
    }

    // 5. cancelScheduledValues throwing during reset fails closed without throwing or pooling
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const s0 = ctx.sources.length;
      const f0 = ctx.filters.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const lp = ctx.filters[f0]!;
      lp.frequency.cancelScheduledValues = () => {
        throw new Error('Injected cancelScheduledValues fault');
      };
      expect(() => {
        for (const s of ctx.sources.slice(s0)) {
          s.triggerEnded();
        }
      }).not.toThrow();
      expect(internals.activeVoices.size).toBe(0);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      audio.dispose();
    }

    // 6. dispose() disconnects and empties idle pool to 0
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const s0 = ctx.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      for (const s of ctx.sources.slice(s0)) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      const idleSnapshot = [...internals.idleDynamicSfxFilters!] as unknown as TestBiquadFilterNode[];
      audio.dispose();
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);
      for (const f of idleSnapshot) {
        expect(f.disconnectCount).toBeGreaterThanOrEqual(2);
        expect(f.connections.size).toBe(0);
      }
    }

    // 7. Cross-AudioContext isolation (both post-swap natural onended and pre-swap pooled purge)
    {
      const ctx1 = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      // 7a: Natural end of ctx1 voice after ctx swapped to ctx2 must NOT enter pool
      const sInFlight = ctx1.sources.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const inFlightSources = ctx1.sources.slice(sInFlight);

      // 7b: Also pool 2 idle filters on ctx1 BEFORE swapping to ctx2
      ctx1.advanceTime(0.35);
      const sPooled = ctx1.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      for (const s of ctx1.sources.slice(sPooled)) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      const staleCtx1Filters = [
        ...internals.idleDynamicSfxFilters!,
      ] as unknown as TestBiquadFilterNode[];

      const ctx2 = new TestAudioContext(48000, 5.0);
      const sfxGain2 = ctx2.createGain();
      internals.ctx = ctx2.asAudioContext();
      internals.sfxGain = sfxGain2;

      // Ending ctx1's in-flight voice must NOT push into pool
      for (const s of inFlightSources) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters).toHaveLength(2); // still untouched stale ctx1 list until purged

      // Acquiring on ctx2 must purge stale ctx1 filters and allocate fresh on ctx2
      const sCtx2 = ctx2.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      expect(ctx2.filters).toHaveLength(2);
      for (const stale of staleCtx1Filters) {
        expect(stale.disconnectCount).toBeGreaterThanOrEqual(2);
        expect(stale.connections.size).toBe(0);
      }
      for (const s of ctx2.sources.slice(sCtx2)) {
        s.triggerEnded();
      }
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      for (const f of internals.idleDynamicSfxFilters!) {
        expect(ctx2.filters).toContain(f as unknown as TestBiquadFilterNode);
      }
      audio.dispose();
    }

    // 8. Ambience guqin harmonic filters must NEVER enter idleDynamicSfxFilters
    {
      vi.useFakeTimers();
      try {
        const ctx = new TestAudioContext(48000, 1.0);
        const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
        expect(audio.unlock()).toBe(true);
        const internals = viewR113Internals(audio);
        expect(audio.startAmbience('normal')).toBe(true);
        const srcBeforeGuqin = ctx.sources.length;
        vi.advanceTimersByTime(15000);
        const guqinSources = ctx.sources.slice(srcBeforeGuqin);
        expect(guqinSources.length).toBeGreaterThan(0);
        for (const s of guqinSources) {
          s.triggerEnded();
        }
        expect(internals.idleDynamicSfxFilters).toHaveLength(0);
        audio.dispose();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('[R113-AUD P1-1..4 / P2-1..2] preserves pool on foreign ctx, avoids activeVoices stranding/reentrancy loops, pins per-tx ctx, catches hostile elementSfx getters, uses O(1) Set + inline slots, and fails closed on stripped detune', () => {
    // 1. P1-1: foreign ctx !== this.ctx must NEVER wipe this.ctx's valid idleDynamicSfxFilters
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const foreignCtx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const s0 = ctx.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      for (const s of ctx.sources.slice(s0)) s.triggerEnded();
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      const savedPool = [...internals.idleDynamicSfxFilters!];

      // Foreign ctx call must allocate on foreignCtx and leave ctx's pool 100% intact
      const foreignFilter = internals.acquireDynamicSfxFilter!(foreignCtx.asAudioContext());
      expect(foreignCtx.filters).toContain(foreignFilter as unknown as TestBiquadFilterNode);
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      expect(internals.idleDynamicSfxFilters![0]).toBe(savedPool[0]);
      expect(internals.idleDynamicSfxFilters![1]).toBe(savedPool[1]);
      for (const f of savedPool as unknown as TestBiquadFilterNode[]) {
        expect(f.disconnectCount).toBe(1); // NOT wiped/re-disconnected by foreign call
      }

      // Non-transaction / ambience call on same ctx must NOT drain SFX idle pool
      const nonTxFilter = internals.acquireDynamicSfxFilter!(ctx.asAudioContext());
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      expect(savedPool).not.toContain(nonTxFilter);
      audio.dispose();
    }

    // 2. P1-2: throwing ctx.state getter & reentrant tryResetDynamicFilter must NOT strand voice in activeVoices or corrupt pool
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const s0 = ctx.sources.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const weakSources = ctx.sources.slice(s0);
      expect(internals.activeVoices!.size).toBe(1);

      // Make ctx.state throw right before natural onended
      Object.defineProperty(ctx, 'state', {
        get() {
          throw new Error('detached AudioContext state');
        },
        configurable: true,
      });
      expect(() => {
        for (const s of weakSources) s.triggerEnded();
      }).not.toThrow();
      expect(
        internals.activeVoices!.size,
        'P1-2: voice must be removed from activeVoices even if ctx.state throws during cleanup',
      ).toBe(0);
      expect(internals.idleDynamicSfxFilters).toHaveLength(0);

      // Restore normal state and verify reentrant clear/swap inside cancelScheduledValues cannot push stale filter
      Object.defineProperty(ctx, 'state', {
        value: 'running',
        writable: true,
        configurable: true,
      });
      ctx.advanceTime(0.4);
      const s1 = ctx.sources.length;
      const f1Start = ctx.filters.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const reentrantFilter = ctx.filters[f1Start]!;
      const origCancel = reentrantFilter.frequency.cancelScheduledValues.bind(
        reentrantFilter.frequency,
      );
      let sawActiveDuringReset = true;
      reentrantFilter.frequency.cancelScheduledValues = () => {
        sawActiveDuringReset = internals.activeVoices!.size > 0;
        // Reentrantly swap ctx -> ctxOther and clear pool mid-reset, then swap back to ctx
        const ctxOther = new TestAudioContext(48000, 2.0);
        internals.ctx = ctxOther.asAudioContext();
        audio.playCue('heal'); // clears/binds dynamicSfxFilterCtx to ctxOther
        internals.ctx = ctx.asAudioContext();
        return origCancel();
      };
      for (const s of ctx.sources.slice(s1)) s.triggerEnded();
      expect(
        sawActiveDuringReset,
        'P1-2: voice must already be removed from activeVoices before tryResetDynamicFilter runs',
      ).toBe(false);
      expect(
        internals.idleDynamicSfxFilters!.includes(reentrantFilter as unknown as BiquadFilterNode),
        'P1-2: filter whose dynamicSfxFilterCtx drifted during reset must NOT be pushed into foreign pool',
      ).toBe(false);
      audio.dispose();
    }

    // 3. P1-3: mid-build this.ctx swap must NOT stamp old-ctx filter onto new ctx2 pool
    {
      const ctx1 = new TestAudioContext(48000, 1.0);
      const ctx2 = new TestAudioContext(48000, 5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      let capturedFilter: BiquadFilterNode | null = null;
      const srcStart = ctx1.sources.length;
      internals.runTrackedVoice!(
        (sources, nodes) => {
          capturedFilter = internals.acquireDynamicSfxFilter!(ctx1.asAudioContext());
          nodes.push(capturedFilter);
          const osc = ctx1.createOscillator();
          sources.push(osc);
          osc.start(1.0);
          osc.stop(1.1);
          // Reentrantly swap this.ctx to ctx2 BEFORE runTrackedVoice commits voice.ctx!
          internals.ctx = ctx2.asAudioContext();
          internals.sfxGain = ctx2.createGain();
        },
        false,
        1.0,
      );
      expect(capturedFilter).not.toBeNull();
      for (const s of ctx1.sources.slice(srcStart)) s.triggerEnded();
      expect(
        internals.idleDynamicSfxFilters!.includes(capturedFilter!),
        'P1-3: filter created on ctx1 before mid-build swap to ctx2 must NEVER enter ctx2 idle pool',
      ).toBe(false);
      audio.dispose();
    }

    // 4. P1-4: hostile own getter / Proxy on acquireDynamicFilter in elementSfx degrades safely
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const dest = ctx.createGain();
      const baseResources = {
        ctx: ctx.asAudioContext(),
        dest,
        startTimeSec: 1.0,
        whiteNoiseBuffer: null,
        pinkNoiseBuffer: null,
        rng: () => 0.5,
        sources: [] as AudioScheduledSourceNode[],
        nodes: [] as AudioNode[],
      };

      const throwingInput = {
        ...baseResources,
        sources: [] as AudioScheduledSourceNode[],
        nodes: [] as AudioNode[],
        params: { element: 'fire' as const, tier: 'heavy' as const, relation: 'neutral' as const },
      };
      Object.defineProperty(throwingInput, 'acquireDynamicFilter', {
        enumerable: true,
        get() {
          throw new Error('hostile acquireDynamicFilter getter');
        },
      });
      expect(() => buildElementalCombatVoice(throwingInput)).not.toThrow();
      expect(throwingInput.sources.length).toBeGreaterThan(0);

      const throwingLevelUp = {
        ...baseResources,
        sources: [] as AudioScheduledSourceNode[],
        nodes: [] as AudioNode[],
      };
      Object.defineProperty(throwingLevelUp, 'acquireDynamicFilter', {
        enumerable: true,
        get() {
          throw new Error('hostile levelUp acquireDynamicFilter getter');
        },
      });
      expect(() => buildLevelUpVoice(throwingLevelUp)).not.toThrow();
      expect(throwingLevelUp.sources.length).toBeGreaterThan(0);

      const proxyInput = new Proxy(
        {
          ...baseResources,
          sources: [] as AudioScheduledSourceNode[],
          nodes: [] as AudioNode[],
          params: { element: 'metal' as const, tier: 'light' as const, relation: 'neutral' as const },
        },
        {
          getOwnPropertyDescriptor(target, prop) {
            if (prop === 'acquireDynamicFilter') {
              throw new Error('hostile proxy trap');
            }
            return Reflect.getOwnPropertyDescriptor(target, prop);
          },
        },
      );
      expect(() => buildElementalCombatVoice(proxyInput)).not.toThrow();
    }

    // 5. P2-1 + P2-2: O(1) idleDynamicSfxFilterSet stays in sync & detune object missing cancelScheduledValues fails closed
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const s0 = ctx.sources.length;
      const f0 = ctx.filters.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const filterWithBrokenDetune = ctx.filters[f0]!;
      // Present detune object WITHOUT cancelScheduledValues -> MUST fail closed (not recycle!)
      (filterWithBrokenDetune as unknown as { detune: unknown }).detune = { value: 25 };
      for (const s of ctx.sources.slice(s0)) s.triggerEnded();
      expect(
        internals.idleDynamicSfxFilters,
        'P2-2: present detune param missing cancelScheduledValues must fail closed and discard filter',
      ).toHaveLength(0);

      // Normal filter recycles cleanly and keeps idleDynamicSfxFilterSet in lockstep with idleDynamicSfxFilters
      ctx.advanceTime(0.4);
      const s1 = ctx.sources.length;
      expect(audio.playCue('heal')).toBe(true);
      for (const s of ctx.sources.slice(s1)) s.triggerEnded();
      expect(internals.idleDynamicSfxFilters).toHaveLength(2);
      expect(internals.idleDynamicSfxFilterSet?.size).toBe(2);
      for (const f of internals.idleDynamicSfxFilters!) {
        expect(internals.idleDynamicSfxFilterSet?.has(f)).toBe(true);
      }
      audio.dispose();
      expect(internals.idleDynamicSfxFilterSet?.size).toBe(0);
    }
  });

  it('[R27-1..3] resists reentrant createBiquadFilter/disconnect ctx poisoning, dispose leak, infinite clear recursion, throwing/untracked disconnect recycling, and post-dispose multi-slot reset', () => {
    // 1. R27-1a: reentrant createBiquadFilter swapping ctx1 -> ctx2 (populating pool) -> ctx1 MUST NOT relabel ctx2 filters as ctx1
    {
      const ctx1 = new TestAudioContext(48000, 1.0);
      const ctx2 = new TestAudioContext(48000, 5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const origSfxGain1 = internals.sfxGain;
      const sfxGain2 = ctx2.createGain();
      const origCreate1 = ctx1.createBiquadFilter.bind(ctx1);
      let injected = false;
      ctx1.createBiquadFilter = () => {
        const f = origCreate1();
        if (!injected) {
          injected = true;
          internals.ctx = ctx2.asAudioContext();
          internals.sfxGain = sfxGain2;
          const s2 = ctx2.sources.length;
          expect(audio.playCue('weakness-add')).toBe(true);
          for (const s of ctx2.sources.slice(s2)) s.triggerEnded();
          expect(internals.idleDynamicSfxFilters).toHaveLength(1);
          // Swap back to ctx1 before returning from ctx1.createBiquadFilter()
          internals.ctx = ctx1.asAudioContext();
          internals.sfxGain = origSfxGain1;
        }
        return f;
      };

      const s1 = ctx1.sources.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      // Next ctx1 cue MUST NOT pop ctx2's filter!
      ctx1.advanceTime(0.4);
      const ctx1FilterCountBeforeSecond = ctx1.filters.length;
      const s1b = ctx1.sources.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      expect(
        ctx1.filters.length,
        'R27-1a: ctx1 must allocate a fresh ctx1 filter instead of popping a mislabeled ctx2 filter',
      ).toBeGreaterThan(ctx1FilterCountBeforeSecond);
      for (const s of ctx1.sources.slice(s1)) s.triggerEnded();
      for (const s of ctx1.sources.slice(s1b)) s.triggerEnded();
      audio.dispose();
    }

    // 2. R27-1b: reentrant audio.dispose() inside createBiquadFilter MUST NOT leak disposed ctx in dynamicSfxFilterCtx
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);
      const origCreate = ctx.createBiquadFilter.bind(ctx);
      let disposedOnce = false;
      ctx.createBiquadFilter = () => {
        const f = origCreate();
        if (!disposedOnce) {
          disposedOnce = true;
          audio.dispose();
        }
        return f;
      };
      audio.playCue('weakness-add');
      expect(
        internals.dynamicSfxFilterCtx,
        'R27-1b: dynamicSfxFilterCtx must remain null after reentrant audio.dispose()',
      ).toBeNull();
    }

    // 3. R27-2: reentrant disconnect() during clearIdleDynamicSfxFilters() MUST NOT infinitely recurse or wipe new ctx2 pool
    {
      const ctx1 = new TestAudioContext(48000, 1.0);
      const ctx2 = new TestAudioContext(48000, 5.0);
      const audio = new NightcodexAudio({ createContext: () => ctx1.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      const s1 = ctx1.sources.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      for (const s of ctx1.sources.slice(s1)) s.triggerEnded();
      expect(internals.idleDynamicSfxFilters).toHaveLength(1);
      const staleCtx1Filter = internals.idleDynamicSfxFilters![0] as unknown as TestBiquadFilterNode;

      // Switch to ctx2 and make staleCtx1Filter.disconnect() reentrantly play & finish a ctx2 cue!
      internals.ctx = ctx2.asAudioContext();
      internals.sfxGain = ctx2.createGain();
      const origDisconnect = staleCtx1Filter.disconnect.bind(staleCtx1Filter);
      let reenterCount = 0;
      staleCtx1Filter.disconnect = () => {
        origDisconnect();
        reenterCount += 1;
        if (reenterCount === 1) {
          const sInner = ctx2.sources.length;
          expect(audio.playCue('weakness-add')).toBe(true);
          for (const s of ctx2.sources.slice(sInner)) s.triggerEnded();
        }
      };

      const sOuter = ctx2.sources.length;
      expect(() => audio.playCue('heal')).not.toThrow();
      expect(reenterCount).toBe(1);
      // Outer clearIdleDynamicSfxFilters() must NOT have wiped the ctx2 filter pooled by the inner cue!
      expect(
        internals.dynamicSfxFilterCtx,
        'R27-2: outer clearIdleDynamicSfxFilters must not clear ctx2 dynamicSfxFilterCtx established during reentrant disconnect',
      ).toBe(ctx2.asAudioContext());
      for (const s of ctx2.sources.slice(sOuter)) s.triggerEnded();
      expect(internals.idleDynamicSfxFilters!.length).toBeGreaterThanOrEqual(2);
      audio.dispose();
    }

    // 4. R27-3a & R27-3b: throwing disconnect() OR untracked recyclable filter MUST NOT enter idleDynamicSfxFilters
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewR113Internals(audio);

      // 4a: throwing disconnect()
      const s0 = ctx.sources.length;
      const f0 = ctx.filters.length;
      expect(audio.playCue('weakness-add')).toBe(true);
      const badFilter = ctx.filters[f0]!;
      badFilter.disconnect = () => {
        throw new Error('disconnect failed');
      };
      for (const s of ctx.sources.slice(s0)) s.triggerEnded();
      expect(
        internals.idleDynamicSfxFilters,
        'R27-3a: filter whose disconnect() threw must NOT be recycled into idle pool',
      ).toHaveLength(0);

      // 4b: filter acquired via acquireDynamicSfxFilter but NOT pushed to voice.nodes
      ctx.advanceTime(0.4);
      let untrackedFilter: TestBiquadFilterNode | null = null;
      const s1 = ctx.sources.length;
      internals.runTrackedVoice!(
        (sources, _nodes) => {
          untrackedFilter = internals.acquireDynamicSfxFilter!(
            ctx.asAudioContext(),
          ) as unknown as TestBiquadFilterNode;
          const osc = ctx.createOscillator();
          sources.push(osc);
          osc.start(1.4);
          osc.stop(1.5);
        },
        false,
        1.4,
      );
      for (const s of ctx.sources.slice(s1)) s.triggerEnded();
      expect(untrackedFilter).not.toBeNull();
      expect(untrackedFilter!.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(
        internals.idleDynamicSfxFilters,
        'R27-3b: filter omitted from voice.nodes must be disconnected defensively and NOT recycled',
      ).toHaveLength(0);
      audio.dispose();
    }

    // 5. R27-3c: multi-filter voice (heal, 2 filters) stops resetting rec1 immediately when rec0 reset disposes audio
    {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const s0 = ctx.sources.length;
      const fStart = ctx.filters.length;
      expect(audio.playCue('heal')).toBe(true);
      expect(ctx.filters.length - fStart).toBe(2);
      const rec0 = ctx.filters[fStart]!;
      const rec1 = ctx.filters[fStart + 1]!;
      const origCancel0 = rec0.frequency.cancelScheduledValues.bind(rec0.frequency);
      let rec1CancelCalls = 0;
      rec0.frequency.cancelScheduledValues = () => {
        audio.dispose();
        return origCancel0();
      };
      rec1.frequency.cancelScheduledValues = () => {
        rec1CancelCalls += 1;
        return rec1.frequency;
      };
      for (const s of ctx.sources.slice(s0)) s.triggerEnded();
      expect(
        rec1CancelCalls,
        'R27-3c: cleanupVoiceNodes must abort remaining recyclable slots immediately after rec0 reset disposes audio',
      ).toBe(0);
    }
  });
});
