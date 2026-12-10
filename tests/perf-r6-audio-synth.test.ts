import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import { findForbiddenTerm } from '../src/data/index';

// =============================================================================
// Lightweight WebAudio Mock for Noise Parity, Fresh-Filter & onended Guard Tests
// =============================================================================

class TestAudioParam {
  public value: number;

  constructor(initialValue: number) {
    this.value = initialValue;
  }

  public setValueAtTime(value: number): TestAudioParam {
    this.value = value;
    return this;
  }

  public linearRampToValueAtTime(value: number): TestAudioParam {
    this.value = value;
    return this;
  }

  public exponentialRampToValueAtTime(value: number): TestAudioParam {
    this.value = value;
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
// 3. Fresh BiquadFilterNode Per Voice (Zero IIR Delay-Line Cross-Talk)
// =============================================================================

describe('R6-A Audio Synth — fresh BiquadFilterNode allocation per voice (zero IIR click risk)', () => {
  it('never reuses BiquadFilterNode instances between pre-envelope noise/sawtooth cues and direct-to-bus cues', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(audio.unlock()).toBe(true);

    const seenFilters = new Set<TestBiquadFilterNode>();
    const playAndFinish = (play: () => boolean): void => {
      ctx.advanceTime(0.3);
      const srcStart = ctx.sources.length;
      const fltStart = ctx.filters.length;
      expect(play()).toBe(true);
      const created = ctx.filters.slice(fltStart);
      expect(created.length).toBeGreaterThan(0);
      for (const f of created) {
        expect(seenFilters.has(f)).toBe(false);
        seenFilters.add(f);
      }
      for (const s of ctx.sources.slice(srcStart)) {
        s.triggerEnded();
      }
    };

    // Pre-envelope full-scale noise / sawtooth cues followed by direct-to-bus cues
    playAndFinish(() => audio.playCue('footstep'));
    playAndFinish(() => audio.playCue('bind-fail'));
    playAndFinish(() => audio.playCue('unit-defeat'));
    playAndFinish(() => audio.playCue('card-flip'));
    playAndFinish(() =>
      audio.playElementalCombatSfx({ element: 'water', tier: 'heavy', relation: 'neutral' }),
    );
    playAndFinish(() => audio.playCue('footstep'));

    expect(seenFilters.size).toBe(ctx.filters.length);
    audio.dispose();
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
