import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildElementalCombatVoice, type ElementalCombatSfxParams } from '../src/audio/elementSfx';
import { NightcodexAudio } from '../src/audio/synth';
import { findForbiddenTerm } from '../src/data/index';

// =============================================================================
// Lightweight WebAudio Mock for Elemental Combat Static Filter Reuse Tests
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

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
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

  public triggerEnded(): void {
    if (this.onended !== null) {
      this.onended.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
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
  readonly staticSfxFilters?: ReadonlyMap<string, BiquadFilterNode>;
  readonly staticSfxFilterSeenKeys?: ReadonlySet<string>;
  readonly sfxGain: GainNode | null;
  readonly activeVoices: ReadonlySet<unknown>;
  readonly pendingStaticFilterPromotions?: ReadonlyArray<unknown> | null;
  readonly pendingStaticFilterSeenKeys?: readonly string[] | null;
  readonly staticFilterTxDepth?: number;
}

function viewInternals(audio: NightcodexAudio): SynthInternalsView {
  return audio as unknown as SynthInternalsView;
}

function playAndFlush(
  ctx: TestAudioContext,
  audio: NightcodexAudio,
  params: ElementalCombatSfxParams,
): {
  readonly filtersCreated: readonly TestBiquadFilterNode[];
  readonly sourcesCreated: readonly EndedSourceNode[];
  readonly gainsCreated: readonly TestGainNode[];
} {
  ctx.advanceTime(0.4);
  const fltStart = ctx.filters.length;
  const srcStart = ctx.sources.length;
  const gainStart = ctx.gains.length;
  expect(audio.playElementalCombatSfx(params)).toBe(true);
  const filtersCreated = ctx.filters.slice(fltStart);
  const sourcesCreated = ctx.sources.slice(srcStart);
  const gainsCreated = ctx.gains.slice(gainStart);
  for (const s of sourcesCreated) {
    s.triggerEnded();
  }
  return { filtersCreated, sourcesCreated, gainsCreated };
}

// =============================================================================
// 1. Steady-State Static Post-Envelope Biquad Reuse Across All 5 Elements
// =============================================================================

describe('ElementSfx static post-envelope BiquadFilter reuse', () => {
  interface ScenarioExpectation {
    readonly label: string;
    readonly params: ElementalCombatSfxParams;
    readonly call1Filters: number;
    readonly steadyFilters: number;
    readonly expectedStaticKeys: readonly string[];
  }

  const scenarios: readonly ScenarioExpectation[] = [
    {
      label: 'metal light neutral (masterLp stays transient per r6-multihit-aoe-audio teardown contract)',
      params: { element: 'metal', tier: 'light', relation: 'neutral' },
      call1Filters: 3,
      steadyFilters: 3,
      expectedStaticKeys: [],
    },
    {
      label: 'metal light advantage (bloomLp cached: 4 -> 3)',
      params: { element: 'metal', tier: 'light', relation: 'advantage' },
      call1Filters: 4,
      steadyFilters: 3,
      expectedStaticKeys: ['lowpass|2200|0.8'],
    },
    {
      label: 'metal heavy advantage + crit (bloomLp + critLp cached: 5 -> 3 = -40%)',
      params: { element: 'metal', tier: 'heavy', relation: 'advantage', isCrit: true },
      call1Filters: 5,
      steadyFilters: 3,
      expectedStaticKeys: ['lowpass|2200|0.8', 'lowpass|2600|0.85'],
    },
    {
      label: 'metal light shieldAbsorbed (deflectBp + sparkleLp cached: 5 -> 3 = -40%)',
      params: { element: 'metal', tier: 'light', relation: 'neutral', shieldAbsorbed: true },
      call1Filters: 5,
      steadyFilters: 3,
      expectedStaticKeys: ['bandpass|1150|2.4', 'lowpass|3200|0.8'],
    },
    {
      label: 'metal heavy advantage + crit + shieldAbsorbed (4 static accents cached: 7 -> 3 = -57.1%)',
      params: {
        element: 'metal',
        tier: 'heavy',
        relation: 'advantage',
        isCrit: true,
        shieldAbsorbed: true,
      },
      call1Filters: 7,
      steadyFilters: 3,
      expectedStaticKeys: [
        'lowpass|2200|0.8',
        'lowpass|2600|0.85',
        'bandpass|1150|2.4',
        'lowpass|3200|0.8',
      ],
    },
    {
      label: 'metal light piercesShield (pierceLp cached: 4 -> 3)',
      params: { element: 'metal', tier: 'light', relation: 'neutral', piercesShield: true },
      call1Filters: 4,
      steadyFilters: 3,
      expectedStaticKeys: ['lowpass|3600|0.9'],
    },
    {
      label: 'wood light neutral (woodLp stays transient per r6-multihit-aoe-audio teardown contract)',
      params: { element: 'wood', tier: 'light', relation: 'neutral' },
      call1Filters: 2,
      steadyFilters: 2,
      expectedStaticKeys: [],
    },
    {
      label: 'wood heavy advantage + crit (bloomLp + critLp cached: 4 -> 2 = -50%)',
      params: { element: 'wood', tier: 'heavy', relation: 'advantage', isCrit: true },
      call1Filters: 4,
      steadyFilters: 2,
      expectedStaticKeys: ['lowpass|2200|0.8', 'lowpass|2600|0.85'],
    },
    {
      label: 'wood light shieldAbsorbed (deflectBp + sparkleLp cached: 4 -> 2 = -50%)',
      params: { element: 'wood', tier: 'light', relation: 'neutral', shieldAbsorbed: true },
      call1Filters: 4,
      steadyFilters: 2,
      expectedStaticKeys: ['bandpass|1150|2.4', 'lowpass|3200|0.8'],
    },
    {
      label: 'wood heavy advantage + crit + piercesShield (3 static accents cached: 5 -> 2 = -60%)',
      params: {
        element: 'wood',
        tier: 'heavy',
        relation: 'advantage',
        isCrit: true,
        piercesShield: true,
      },
      call1Filters: 5,
      steadyFilters: 2,
      expectedStaticKeys: ['lowpass|2200|0.8', 'lowpass|2600|0.85', 'lowpass|3600|0.9'],
    },
    {
      label: 'water heavy advantage + crit (bloomLp + critLp cached: 5 -> 3 = -40%)',
      params: { element: 'water', tier: 'heavy', relation: 'advantage', isCrit: true },
      call1Filters: 5,
      steadyFilters: 3,
      expectedStaticKeys: ['lowpass|2200|0.8', 'lowpass|2600|0.85'],
    },
    {
      label: 'fire light advantage + crit + shieldAbsorbed (4 static accents cached: 8 -> 4 = -50%)',
      params: {
        element: 'fire',
        tier: 'light',
        relation: 'advantage',
        isCrit: true,
        shieldAbsorbed: true,
      },
      call1Filters: 8,
      steadyFilters: 4,
      expectedStaticKeys: [
        'lowpass|2200|0.8',
        'lowpass|2600|0.85',
        'bandpass|1150|2.4',
        'lowpass|3200|0.8',
      ],
    },
    {
      label: 'earth light advantage + crit (bloomLp + critLp cached: 4 -> 2 = -50%)',
      params: { element: 'earth', tier: 'light', relation: 'advantage', isCrit: true },
      call1Filters: 4,
      steadyFilters: 2,
      expectedStaticKeys: ['lowpass|2200|0.8', 'lowpass|2600|0.85'],
    },
    {
      label: 'metal light resisted (damped masterLp + swept resistedLp stay 100% transient)',
      params: { element: 'metal', tier: 'light', relation: 'disadvantage' },
      call1Filters: 4,
      steadyFilters: 4,
      expectedStaticKeys: [],
    },
    {
      label: 'wood light resisted (damped woodLp + swept resistedLp stay 100% transient)',
      params: { element: 'wood', tier: 'light', relation: 'disadvantage' },
      call1Filters: 3,
      steadyFilters: 3,
      expectedStaticKeys: [],
    },
    {
      label: 'metal ultimate resisted + crit (damped masterLp & resistedLp stay transient; bloomLp & critLp cache)',
      params: { element: 'metal', tier: 'ultimate', relation: 'disadvantage', isCrit: true },
      call1Filters: 6,
      steadyFilters: 4,
      expectedStaticKeys: ['lowpass|1584|0.8', 'lowpass|1872|0.85'],
    },
  ];

  it.each(scenarios)(
    'reuses static post-envelope filters on 3rd+ call for $label',
    ({ params, call1Filters, steadyFilters, expectedStaticKeys }) => {
      const ctx = new TestAudioContext(48000, 1.0);
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      const internals = viewInternals(audio);

      // Call #1: all filters transient (two-hit promotion hygiene)
      const call1 = playAndFlush(ctx, audio, params);
      expect(call1.filtersCreated).toHaveLength(call1Filters);
      expect(internals.staticSfxFilters?.size).toBe(0);
      for (const f of call1.filtersCreated) {
        expect(f.disconnectCount).toBe(1);
        expect(f.connections.size).toBe(0);
      }

      // Call #2: promotes static post-envelope filters into staticSfxFilters
      const call2 = playAndFlush(ctx, audio, params);
      expect(call2.filtersCreated).toHaveLength(call1Filters);
      expect(internals.staticSfxFilters?.size).toBe(expectedStaticKeys.length);
      for (const key of expectedStaticKeys) {
        expect(internals.staticSfxFilters?.has(key), `expected static filter key ${key}`).toBe(true);
      }

      // Calls #3 and #4: steady-state cache hits allocate ONLY transient swept/pre-envelope filters
      for (let rep = 3; rep <= 4; rep += 1) {
        const steady = playAndFlush(ctx, audio, params);
        expect(steady.filtersCreated).toHaveLength(steadyFilters);
        for (const f of steady.filtersCreated) {
          expect(f.disconnectCount).toBe(1);
          expect(f.connections.size).toBe(0);
        }
      }

      // Invariants on cached filters: 0 AudioParam events, connected once to sfxGain, never connected directly from a source
      const cachedFilters = [
        ...(internals.staticSfxFilters?.values() ?? []),
      ] as unknown as TestBiquadFilterNode[];
      const cachedSet = new Set<unknown>(cachedFilters);
      for (const cached of cachedFilters) {
        expect(cached.frequency.events).toHaveLength(0);
        expect(cached.Q.events).toHaveLength(0);
        expect(cached.disconnectCount).toBe(0);
        expect(cached.connections.size).toBe(1);
        expect(cached.connections.has(internals.sfxGain)).toBe(true);
      }
      for (const src of ctx.sources) {
        for (const target of src.everConnectedTo) {
          expect(
            cachedSet.has(target),
            `AudioScheduledSourceNode (${src.kind}) must never connect directly into cached static filter`,
          ).toBe(false);
        }
      }

      // dispose() disconnects 100% of cached static filters and clears the cache
      audio.dispose();
      expect(internals.staticSfxFilters?.size).toBe(0);
      for (const cached of cachedFilters) {
        expect(cached.disconnectCount).toBe(1);
        expect(cached.connections.size).toBe(0);
      }
    },
  );

  it('cuts aggregate createBiquadFilter() allocations by >= 45% across repeated accented combat hits while keeping <= 5 neutral/advantage elemental cache slots', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const workload: readonly ElementalCombatSfxParams[] = [
      { element: 'metal', tier: 'heavy', relation: 'advantage', isCrit: true, shieldAbsorbed: true },
      { element: 'wood', tier: 'heavy', relation: 'advantage', isCrit: true, piercesShield: true },
      { element: 'wood', tier: 'light', relation: 'neutral', shieldAbsorbed: true },
      { element: 'water', tier: 'heavy', relation: 'advantage', isCrit: true },
      { element: 'earth', tier: 'light', relation: 'advantage', isCrit: true, shieldAbsorbed: true },
      { element: 'fire', tier: 'light', relation: 'advantage', isCrit: true, shieldAbsorbed: true },
    ];
    // Per-cycle uncached baseline = 7 + 5 + 4 + 5 + 6 + 8 = 35 filters/cycle.
    // Steady-state cached = 3 + 2 + 2 + 3 + 2 + 4 = 16 filters/cycle (54.3% reduction!).

    // Warm 2 cycles to promote all 5 neutral/advantage static accent keys
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const params of workload) {
        playAndFlush(ctx, audio, params);
      }
    }
    expect(internals.staticSfxFilters?.size).toBe(5);

    // Measure 10 steady-state cycles (60 combat hits)
    const steadyStart = ctx.filters.length;
    for (let cycle = 0; cycle < 10; cycle += 1) {
      for (const params of workload) {
        playAndFlush(ctx, audio, params);
      }
    }
    const steadyAllocated = ctx.filters.length - steadyStart;
    const uncachedBaseline = 35 * 10;
    expect(steadyAllocated).toBe(160);
    expect(steadyAllocated).toBeLessThanOrEqual(uncachedBaseline * 0.5);

    audio.dispose();
    expect(internals.staticSfxFilters?.size).toBe(0);
  });
});

// =============================================================================
// 2. Calm Mode Isolation, Rollback Safety & Standalone Backwards Compatibility
// =============================================================================

describe('ElementSfx static filter isolation, rollback, and backwards compatibility', () => {
  it('keeps calm mode (reducedStimulus: true, dest === calmGain) 100% transient with zero cache entries and complete teardown', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);

    const calmVoices: Array<readonly TestBiquadFilterNode[]> = [];
    for (let i = 0; i < 6; i += 1) {
      const res = playAndFlush(ctx, audio, {
        element: i % 2 === 0 ? 'metal' : 'wood',
        tier: 'heavy',
        relation: 'advantage',
        isCrit: true,
        shieldAbsorbed: true,
      });
      calmVoices.push(res.filtersCreated);
      // Every calm voice creates its own calmLp + full elemental filters with zero static caching
      expect(internals.staticSfxFilters?.size).toBe(0);
      expect(internals.staticSfxFilterSeenKeys?.size).toBe(0);
      for (const f of res.filtersCreated) {
        expect(f.disconnectCount).toBe(1);
        expect(f.connections.size).toBe(0);
      }
    }

    // All calm filters across repeated calls are strictly distinct instances
    const flatCalmFilters = calmVoices.flat();
    expect(new Set(flatCalmFilters).size).toBe(flatCalmFilters.length);

    audio.dispose();
  });

  it('rolls back mid-voice faults on 1st-hit seenKey and 2nd-hit promotion without leaking cached filters', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const internals = viewInternals(audio);
    const faultParams: ElementalCombatSfxParams = {
      element: 'wood',
      tier: 'light',
      relation: 'advantage',
    };

    // 1. Mid-voice throw on 1st call (wood has 2 core oscs -> fail on bloomOsc #3 after bloomLp records seenKey)
    ctx.advanceTime(0.4);
    ctx.failOscillatorAfter = 2;
    expect(audio.playElementalCombatSfx(faultParams)).toBe(false);
    expect(internals.staticSfxFilterSeenKeys?.has('lowpass|2200|0.8')).toBe(false);
    expect(internals.staticSfxFilters?.has('lowpass|2200|0.8')).toBe(false);
    expect(internals.staticFilterTxDepth).toBe(0);
    expect(internals.pendingStaticFilterPromotions).toBeNull();
    expect(internals.pendingStaticFilterSeenKeys).toBeNull();

    // 2. 1st clean call records seenKey; 2nd call throws after promoting bloomLp -> rolled back & disconnected
    playAndFlush(ctx, audio, faultParams);
    expect(internals.staticSfxFilterSeenKeys?.has('lowpass|2200|0.8')).toBe(true);
    expect(internals.staticSfxFilters?.has('lowpass|2200|0.8')).toBe(false);

    ctx.advanceTime(0.4);
    const fltBeforeFault = ctx.filters.length;
    ctx.failOscillatorAfter = 2; // throws in appendPentatonicBloomLayer right after bloomLp promotion
    expect(audio.playElementalCombatSfx(faultParams)).toBe(false);
    expect(internals.staticSfxFilters?.has('lowpass|2200|0.8')).toBe(false);
    const faultFilters = ctx.filters.slice(fltBeforeFault);
    expect(faultFilters).toHaveLength(3); // woodLp + whipBp + promoted bloomLp (all rolled back)
    for (const f of faultFilters) {
      expect(f.disconnectCount).toBe(1);
      expect(f.connections.size).toBe(0);
    }
    expect(internals.staticFilterTxDepth).toBe(0);

    // 3. Subsequent clean 2nd call promotes cleanly and stopAllSfx preserves cached static filter
    playAndFlush(ctx, audio, faultParams);
    const cachedBloomLp = internals.staticSfxFilters?.get(
      'lowpass|2200|0.8',
    ) as unknown as TestBiquadFilterNode | undefined;
    expect(cachedBloomLp).toBeDefined();

    ctx.advanceTime(0.4);
    const srcStart = ctx.sources.length;
    expect(audio.playElementalCombatSfx(faultParams)).toBe(true);
    audio.stopAllSfx();
    for (const s of ctx.sources.slice(srcStart)) {
      expect(s.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(s.connections.size).toBe(0);
    }
    expect(cachedBloomLp!.disconnectCount).toBe(0);
    expect(cachedBloomLp!.connections.size).toBe(1);

    audio.dispose();
    expect(cachedBloomLp!.disconnectCount).toBe(1);
    expect(cachedBloomLp!.connections.size).toBe(0);
  });

  it('remains 100% backwards compatible when buildElementalCombatVoice is invoked standalone without acquireStaticFilter', () => {
    const ctx = new TestAudioContext(48000, 1.0);
    const dest = ctx.createGain();
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];

    buildElementalCombatVoice({
      ctx: ctx.asAudioContext(),
      dest,
      startTimeSec: 1.0,
      whiteNoiseBuffer: ctx.createBuffer(1, 4800, 48000),
      pinkNoiseBuffer: ctx.createBuffer(1, 4800, 48000),
      rng: () => 0.25,
      sources,
      nodes,
      params: {
        element: 'metal',
        tier: 'heavy',
        relation: 'advantage',
        isCrit: true,
        shieldAbsorbed: true,
      },
    });

    // Standalone call creates all filters as tracked transient nodes connected to dest
    expect(ctx.filters).toHaveLength(7);
    for (const f of ctx.filters) {
      expect(nodes.includes(f as unknown as AudioNode)).toBe(true);
    }
    const postEnvelopeFilters = ctx.filters.filter((f) => f.connections.has(dest));
    expect(postEnvelopeFilters).toHaveLength(5); // masterLp, bloomLp, critLp, deflectBp, sparkleLp
  });
});

// =============================================================================
// 3. Static Hygiene Guard
// =============================================================================

describe('ElementSfx static filter optimization — static hygiene', () => {
  it('contains zero forbidden type escapes, lint suppressions, unseeded random, or forbidden terms', () => {
    const files = [
      path.resolve(process.cwd(), 'src/audio/elementSfx.ts'),
      path.resolve(process.cwd(), 'src/audio/synth.ts'),
      path.resolve(process.cwd(), 'tests/perf-element-sfx-static-filter.test.ts'),
    ];
    const forbidden: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
      { label: 'untyped annotation', re: new RegExp(':\\s*an' + 'y\\b') },
      { label: 'untyped cast', re: new RegExp('\\bas\\s+an' + 'y\\b') },
      { label: 'ts ignore directive', re: new RegExp('@ts' + '-ignore') },
      { label: 'ts expect-error directive', re: new RegExp('@ts' + '-expect-error') },
      { label: 'eslint suppression', re: new RegExp('eslint' + '-disable') },
      { label: 'unseeded Math random', re: new RegExp('\\bMath\\.' + 'random\\s*\\(') },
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
