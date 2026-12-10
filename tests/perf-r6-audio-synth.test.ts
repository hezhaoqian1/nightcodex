import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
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
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect<T>(dest: T): T {
    this.connections.add(dest);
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

interface SynthInternalsView {
  readonly activeVoices: ReadonlySet<unknown>;
  readonly whiteNoiseBuffer: AudioBuffer | null;
  readonly pinkNoiseBuffer: AudioBuffer | null;
  readonly staticSfxFilters?: ReadonlyMap<string, BiquadFilterNode>;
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
    const playCueRepeatedly = (label: string, play: () => boolean, repeatCount: number): void => {
      for (let i = 0; i < repeatCount; i += 1) {
        ctx.advanceTime(0.35);
        const srcStart = ctx.sources.length;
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
        for (const s of ctx.sources.slice(srcStart)) {
          s.triggerEnded();
        }
      }
    };

    // Invoke every swept & pre-envelope cue 4 times (well past the 2-hit promotion threshold):
    // - hit-light (normal mode): swept triLp + jittered clickBp
    // - clan-corrode & clan-echo: swept clan lp
    // - bind-fail: pre-envelope sawPreLp (while post-envelope strictLp caches on call 2)
    // - card-flip: swept clickBp (while post-envelope bodyLp caches on call 2)
    // - shield-break: pre-envelope hp (while post-envelope softCap caches on call 2)
    // - playElementalCombatSfx (reducedStimulus calmLp): dedicated voice filter
    playCueRepeatedly('hit-light(normal)', () => audio.playCue('hit-light', { element: 'fire' }), 4);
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
    );
    playCueRepeatedly('bind-fail', () => audio.playCue('bind-fail'), 4);
    playCueRepeatedly('card-flip', () => audio.playCue('card-flip'), 4);
    playCueRepeatedly('shield-break', () => audio.playCue('shield-break', { element: 'earth' }), 4);

    // Also test playElementalCombatSfx in reducedStimulus mode (calmLp stays fresh across 4 calls)
    audio.setReducedStimulus(true);
    playCueRepeatedly(
      'playElementalCombatSfx(calm)',
      () => audio.playElementalCombatSfx({ element: 'water', tier: 'heavy', relation: 'neutral' }),
      4,
    );

    // Trigger several repeated static-bus cues to promote staticSfxFilters, then assert ZERO AudioParam automation on every cached filter!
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
    expect(cachedFilters.length).toBeGreaterThan(0);
    for (const cached of cachedFilters) {
      expect(cached.frequency.events).toHaveLength(0);
      expect(cached.Q.events).toHaveLength(0);
      expect(cached.disconnectCount).toBe(0);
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
    warmAndCheckStaticReuse(
      () => audio.playBattleEvent(makeTestBattleEvent('ember_recoil', '燃血 -6')),
      1,
    ); // only transient noise bp (was 2)
    warmAndCheckStaticReuse(
      () => audio.playBattleEvent(makeTestBattleEvent('weakness_add', '印 +1')),
      1,
    ); // only transient noise bp (was 2)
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
