import { describe, expect, it } from 'vitest';
import {
  buildElementalCombatVoice,
  buildLevelUpVoice,
} from '../src/audio/elementSfx';
import type { ElementId } from '../src/render/palette';

class MinimalAudioParam {
  public value: number;
  constructor(defaultValue: number) {
    this.value = defaultValue;
  }
  public setValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    return this;
  }
  public linearRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid linearRampToValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    return this;
  }
  public exponentialRampToValueAtTime(value: number, time: number): this {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid exponentialRampToValueAtTime(${value}, ${time})`);
    }
    this.value = value;
    return this;
  }
  public cancelScheduledValues(time: number): this {
    if (!Number.isFinite(time) || time < 0) {
      throw new RangeError(`Invalid cancelScheduledValues(${time})`);
    }
    return this;
  }
}

class MinimalAudioNode {
  public connect(dest: unknown): unknown {
    return dest;
  }
  public disconnect(): void {
    // no-op
  }
}

class MinimalGainNode extends MinimalAudioNode {
  public readonly gain = new MinimalAudioParam(1);
}

class MinimalBiquadFilterNode extends MinimalAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MinimalAudioParam(350);
  public readonly Q = new MinimalAudioParam(1);
}

class MinimalOscillatorNode extends MinimalAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MinimalAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public start(_when?: number): void {
    // no-op
  }
  public stop(_when?: number): void {
    // no-op
  }
}

interface FakeAudioBuffer {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly tag: string;
}

class MinimalBufferSourceNode extends MinimalAudioNode {
  public buffer: AudioBuffer | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public start(_when?: number, _offset?: number, _duration?: number): void {
    // no-op
  }
  public stop(_when?: number): void {
    // no-op
  }
}

function makeFakeBuffer(duration: number, length: number, tag: string): AudioBuffer {
  const buf: FakeAudioBuffer = {
    duration,
    length,
    sampleRate: 44100,
    numberOfChannels: 1,
    tag,
  };
  return buf as unknown as AudioBuffer;
}

function createHarness() {
  const createdBufferSources: MinimalBufferSourceNode[] = [];
  const dest = new MinimalGainNode();
  const ctx = {
    currentTime: 2.0,
    sampleRate: 44100,
    state: 'running' as AudioContextState,
    createGain: () => new MinimalGainNode(),
    createBiquadFilter: () => new MinimalBiquadFilterNode(),
    createOscillator: () => new MinimalOscillatorNode(),
    createBufferSource: () => {
      const src = new MinimalBufferSourceNode();
      createdBufferSources.push(src);
      return src;
    },
  };
  return {
    ctx: ctx as unknown as AudioContext,
    dest: dest as unknown as GainNode,
    createdBufferSources,
  };
}

describe('[R30-F6][P2] elementSfx hasUsableBuffer rejects zero/non-finite-length AudioBuffers', () => {
  it('skips noise BufferSources across all 5 elements when white/pink buffers have positive duration but length <= 0 or NaN', () => {
    const degenerateBuffers: readonly AudioBuffer[] = [
      makeFakeBuffer(1.0, 0, 'zero-len-pos-dur'),
      makeFakeBuffer(1.0, -64, 'neg-len-pos-dur'),
      makeFakeBuffer(1.0, Number.NaN, 'nan-len-pos-dur'),
      makeFakeBuffer(1.0, Number.POSITIVE_INFINITY, 'inf-len-pos-dur'),
    ];
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

    for (const badBuf of degenerateBuffers) {
      for (const element of elements) {
        const h = createHarness();
        const sources: AudioScheduledSourceNode[] = [];
        const nodes: AudioNode[] = [];
        buildElementalCombatVoice({
          ctx: h.ctx,
          dest: h.dest,
          startTimeSec: 2.0,
          whiteNoiseBuffer: badBuf,
          pinkNoiseBuffer: badBuf,
          rng: () => 0.35,
          sources,
          nodes,
          params: { element, tier: 'ultimate', relation: 'advantage', isCrit: true },
        });
        expect(sources.length).toBeGreaterThan(0);
        expect(
          h.createdBufferSources.length,
          `${element} must not create BufferSource from degenerate buffer (${(badBuf as unknown as FakeAudioBuffer).tag})`,
        ).toBe(0);
      }
    }
  });

  it('falls back to valid secondary buffer in buildElementalCombatVoice when primary buffer has duration > 0 but length === 0', () => {
    const zeroLenWhite = makeFakeBuffer(1.5, 0, 'zero-len-white');
    const validPink = makeFakeBuffer(1.5, 66150, 'valid-pink');
    const zeroLenPink = makeFakeBuffer(1.5, 0, 'zero-len-pink');
    const validWhite = makeFakeBuffer(1.5, 66150, 'valid-white');

    // Metal AoE / noise uses whiteNoiseBuffer primarily, falling back to pinkNoiseBuffer when primary is unusable
    const metalH = createHarness();
    const metalSources: AudioScheduledSourceNode[] = [];
    const metalNodes: AudioNode[] = [];
    buildElementalCombatVoice({
      ctx: metalH.ctx,
      dest: metalH.dest,
      startTimeSec: 2.0,
      whiteNoiseBuffer: zeroLenWhite,
      pinkNoiseBuffer: validPink,
      rng: () => 0.4,
      sources: metalSources,
      nodes: metalNodes,
      params: { element: 'metal', tier: 'heavy', isAoe: true },
    });
    expect(metalH.createdBufferSources.length).toBeGreaterThanOrEqual(1);
    for (const src of metalH.createdBufferSources) {
      expect(src.buffer).toBe(validPink);
    }

    // Earth AoE prefers pinkNoiseBuffer, falling back to whiteNoiseBuffer when pink has length === 0
    const earthH = createHarness();
    const earthSources: AudioScheduledSourceNode[] = [];
    const earthNodes: AudioNode[] = [];
    buildElementalCombatVoice({
      ctx: earthH.ctx,
      dest: earthH.dest,
      startTimeSec: 2.0,
      whiteNoiseBuffer: validWhite,
      pinkNoiseBuffer: zeroLenPink,
      rng: () => 0.4,
      sources: earthSources,
      nodes: earthNodes,
      params: { element: 'earth', tier: 'heavy', isAoe: true },
    });
    expect(earthH.createdBufferSources.length).toBeGreaterThanOrEqual(1);
    for (const src of earthH.createdBufferSources) {
      expect(src.buffer).toBe(validWhite);
    }
  });

  it('keeps buildLevelUpVoice and valid positive-length buffers working with zero regression', () => {
    const validWhite = makeFakeBuffer(1.2, 52920, 'valid-white');
    const validPink = makeFakeBuffer(1.2, 52920, 'valid-pink');
    const h = createHarness();
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];
    buildElementalCombatVoice({
      ctx: h.ctx,
      dest: h.dest,
      startTimeSec: 2.0,
      whiteNoiseBuffer: validWhite,
      pinkNoiseBuffer: validPink,
      rng: () => 0.5,
      sources,
      nodes,
      params: { element: 'fire', tier: 'heavy', isCrit: true },
    });
    expect(sources.length).toBeGreaterThan(0);
    expect(h.createdBufferSources.length).toBeGreaterThanOrEqual(1);

    const lvlH = createHarness();
    const lvlSources: AudioScheduledSourceNode[] = [];
    buildLevelUpVoice({
      ctx: lvlH.ctx,
      dest: lvlH.dest,
      startTimeSec: 2.0,
      whiteNoiseBuffer: makeFakeBuffer(1.0, 0, 'zero-len'),
      pinkNoiseBuffer: makeFakeBuffer(1.0, 0, 'zero-len'),
      rng: () => 0.5,
      sources: lvlSources,
      nodes: [],
    });
    expect(lvlSources.length).toBeGreaterThan(0);
    expect(lvlH.createdBufferSources.length).toBe(0);
  });
});
