import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NightcodexAudio,
  type ElementalCombatSfxParams,
  type EliteTrialVoiceOptions,
  type EncounterDispersedVoiceOptions,
  type FloorDescendVoiceOptions,
  type MixerAuditionOptions,
  type RelicSynergyVoiceOptions,
  type RunRelightVoiceOptions,
} from '../src/audio/synth';

// =============================================================================
// Minimal Spec-Checked Mock WebAudio / OfflineAudioContext Harness
// =============================================================================

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(defaultValue: number, getCurrentTime: () => number) {
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    this.insertPoint({ kind: 'set', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    this.insertPoint({ kind: 'linear', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (value <= 0) {
      throw new RangeError(`Invalid exponentialRamp value ${value}`);
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    const held = this.evaluateAt(cancelTime);
    const hasAt = this.schedule.some((pt) => pt.time === cancelTime);
    const next = this.schedule.find((pt) => pt.time > cancelTime);
    const spansRamp = !hasAt && next !== undefined && (next.kind === 'linear' || next.kind === 'exp');
    this.schedule = this.schedule.filter(
      (pt) => pt.time < cancelTime || (pt.time === cancelTime && (pt.kind === 'linear' || pt.kind === 'exp')),
    );
    if (spansRamp && next !== undefined) {
      this.insertPoint({ kind: next.kind, value: held, time: cancelTime });
    }
    return this;
  }

  public evaluateAt(timeSec: number): number {
    if (this.schedule.length === 0) {
      return this.intrinsicValue;
    }
    let prev: ScheduledPoint | null = null;
    for (let i = 0; i < this.schedule.length; i += 1) {
      const pt = this.schedule[i];
      if (pt === undefined) {
        continue;
      }
      if (pt.time <= timeSec) {
        prev = pt;
        continue;
      }
      if (pt.kind === 'linear' && prev !== null && pt.time > prev.time) {
        const frac = (timeSec - prev.time) / (pt.time - prev.time);
        return prev.value + (pt.value - prev.value) * frac;
      }
      if (pt.kind === 'exp' && prev !== null && pt.time > prev.time && prev.value > 0 && pt.value > 0) {
        const frac = (timeSec - prev.time) / (pt.time - prev.time);
        return prev.value * Math.pow(pt.value / prev.value, frac);
      }
      break;
    }
    return prev !== null ? prev.value : this.intrinsicValue;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

class MockAudioNode {
  public readonly activeConnections = new Set<MockAudioNode>();
  public disconnectCount = 0;
  private readonly onDisconnect: (node: MockAudioNode) => void;

  constructor(onDisconnect: (node: MockAudioNode) => void) {
    this.onDisconnect = onDisconnect;
  }

  public connect(dest: MockAudioNode | MockAudioParam): MockAudioNode | void {
    if (dest instanceof MockAudioNode) {
      this.activeConnections.add(dest);
      return dest;
    }
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
    this.onDisconnect(this);
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number, onDisconnect: (node: MockAudioNode) => void) {
    super(onDisconnect);
    this.gain = new MockAudioParam(1, getCurrentTime);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number, onDisconnect: (node: MockAudioNode) => void) {
    super(onDisconnect);
    this.frequency = new MockAudioParam(350, getCurrentTime);
    this.Q = new MockAudioParam(1, getCurrentTime);
    this.gain = new MockAudioParam(0, getCurrentTime);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(getCurrentTime: () => number, onDisconnect: (node: MockAudioNode) => void) {
    super(onDisconnect);
    this.threshold = new MockAudioParam(-24, getCurrentTime);
    this.knee = new MockAudioParam(30, getCurrentTime);
    this.ratio = new MockAudioParam(12, getCurrentTime);
    this.attack = new MockAudioParam(0.003, getCurrentTime);
    this.release = new MockAudioParam(0.25, getCurrentTime);
  }
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: ((ev: Event) => void) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  private readonly onStart: (src: MockOscillatorNode) => void;
  private readonly onStop: (src: MockOscillatorNode) => void;

  constructor(
    getCurrentTime: () => number,
    onDisconnect: (node: MockAudioNode) => void,
    onStart: (src: MockOscillatorNode) => void,
    onStop: (src: MockOscillatorNode) => void,
  ) {
    super(onDisconnect);
    this.frequency = new MockAudioParam(440, getCurrentTime);
    this.onStart = onStart;
    this.onStop = onStop;
  }

  public start(when = 0): void {
    this.startTime = when;
    this.onStart(this);
  }

  public stop(when?: number): void {
    this.stopCallCount += 1;
    if (when !== undefined) {
      this.stopTime = when;
    } else {
      this.onStop(this);
    }
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? new Float32Array(this.length);
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((ev: Event) => void) | null = null;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopCallCount = 0;
  private readonly onStart: (src: MockBufferSourceNode) => void;
  private readonly onStop: (src: MockBufferSourceNode) => void;

  constructor(
    onDisconnect: (node: MockAudioNode) => void,
    onStart: (src: MockBufferSourceNode) => void,
    onStop: (src: MockBufferSourceNode) => void,
  ) {
    super(onDisconnect);
    this.onStart = onStart;
    this.onStop = onStop;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
    this.onStart(this);
  }

  public stop(when?: number): void {
    this.stopCallCount += 1;
    if (when === undefined) {
      this.onStop(this);
    }
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 48000;
  public readonly destination: MockAudioNode;
  public readonly allNodes: MockAudioNode[] = [];
  public readonly liveNodes = new Set<MockAudioNode>();
  public readonly runningSources = new Set<MockOscillatorNode | MockBufferSourceNode>();
  public readonly gains: MockGainNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public onCreateOscillatorHook: ((index: number) => void) | null = null;

  constructor(initialTimeSec = 1.0, initialState: AudioContextState = 'running') {
    this.currentTime = initialTimeSec;
    this.state = initialState;
    this.destination = new MockAudioNode(() => {});
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      (n) => this.liveNodes.delete(n),
    );
    this.allNodes.push(node);
    this.liveNodes.add(node);
    this.gains.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      (n) => this.liveNodes.delete(n),
    );
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(
      () => this.currentTime,
      (n) => this.liveNodes.delete(n),
    );
    this.allNodes.push(node);
    this.liveNodes.add(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const idx = this.oscillators.length;
    if (this.onCreateOscillatorHook !== null) {
      this.onCreateOscillatorHook(idx);
    }
    const node = new MockOscillatorNode(
      () => this.currentTime,
      (n) => this.liveNodes.delete(n),
      (src) => this.runningSources.add(src),
      (src) => this.runningSources.delete(src),
    );
    this.allNodes.push(node);
    this.liveNodes.add(node);
    this.oscillators.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode(
      (n) => this.liveNodes.delete(n),
      (src) => this.runningSources.add(src),
      (src) => this.runningSources.delete(src),
    );
    this.allNodes.push(node);
    this.liveNodes.add(node);
    this.bufferSources.push(node);
    return node;
  }

  public resume(): Promise<void> {
    if (this.state !== 'closed') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public suspend(): Promise<void> {
    if (this.state !== 'closed') {
      this.state = 'suspended';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

class MockOfflineAudioContext extends MockAudioContext {
  public startRendering(): Promise<MockAudioBuffer> {
    return Promise.resolve(new MockAudioBuffer(2, this.sampleRate, this.sampleRate));
  }
}

function makeRevokedProxy<T extends object>(): T {
  const revocable = Proxy.revocable<T>({} as T, {});
  revocable.revoke();
  return revocable.proxy;
}

function makeThrowingProxy<T extends object>(): T {
  return new Proxy({} as T, {
    getOwnPropertyDescriptor() {
      throw new Error('hostile proxy getOwnPropertyDescriptor');
    },
    get() {
      throw new Error('hostile proxy get');
    },
    has() {
      throw new Error('hostile proxy has');
    },
  });
}

function makeAllThrowingGettersObject(onAccess?: (key: string) => void): Record<string, unknown> {
  const keys = [
    'element',
    'toElement',
    'tier',
    'relation',
    'isCrit',
    'delaySec',
    'shieldAbsorbed',
    'piercesShield',
    'multiHitIndex',
    'multiHitTotal',
    'isAoe',
    'kind',
    'effectiveness',
    'value',
    'label',
    'variant',
    'reducedStimulus',
    'floorTheme',
    'channel',
    'normalizedLevel',
    'isFinalBoss',
    'statusId',
    'initiatedBy',
    'alertedEnemies',
    'floor',
    'isBossFloor',
    'gainScale',
    'getStaticFilter',
    'count',
  ];
  const obj: Record<string, unknown> = {};
  for (const key of keys) {
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        onAccess?.(key);
        throw new Error(`hostile getter for ${key}`);
      },
    });
  }
  return obj;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// =============================================================================
// 1. [R157-1][P1] OfflineAudioContext Ambience Determinism (Zero Wall-Clock Timers)
// =============================================================================

describe('[R157-1] OfflineAudioContext ambience determinism (0 wall-clock timers, deterministic RNG & voices)', () => {
  it('arms 0 wall-clock setTimeout timers across startAmbience, mode/theme morphs, mute remounts, and fadeOutAmbience on OfflineAudioContext', () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    const offlineCtx = new MockOfflineAudioContext(1.0, 'running');
    const audio = new NightcodexAudio({ createContext: () => offlineCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. startAmbience('normal') mounts bed deterministically with 0 timers
    expect(audio.startAmbience('normal')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    const oscAfterStart = offlineCtx.oscillators.length;
    expect(oscAfterStart).toBe(1); // Only the bed LFO oscillator

    // 2. Mode switch, floor theme change, and mute/unmute remount still arm 0 timers
    offlineCtx.advanceTime(1.0); // t = 2.0
    expect(audio.startAmbience('boss')).toBe(true);
    audio.setAmbienceFloorTheme('stele_mist');
    audio.setMuted(true);
    audio.setMuted(false); // remounts bed via mountAmbienceBed()
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    const oscAfterRemount = offlineCtx.oscillators.length;
    expect(oscAfterRemount).toBe(2); // Old LFO + remounted LFO, zero guqin harmonics

    // 3. Advancing host wall clock by 60s MUST NOT inject any guqin harmonic oscillators
    vi.advanceTimersByTime(60_000);
    expect(offlineCtx.oscillators.length).toBe(oscAfterRemount);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    // 4. fadeOutAmbience(0.4) schedules smooth bedGain ramp to 0 WITHOUT arming any wall-clock setTimeout
    offlineCtx.advanceTime(1.0); // t = 3.0 (bed settled)
    const bedGain = offlineCtx.gains[offlineCtx.gains.length - 1]!;
    const preFadeGain = bedGain.gain.evaluateAt(3.0);
    expect(preFadeGain).toBeGreaterThan(0.01);

    audio.fadeOutAmbience(0.4);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(bedGain.gain.evaluateAt(3.0)).toBeCloseTo(preFadeGain, 5);
    expect(bedGain.gain.evaluateAt(3.2)).toBeCloseTo(preFadeGain * 0.5, 5);
    expect(bedGain.gain.evaluateAt(3.4)).toBeCloseTo(0, 6);

    // Mid-fade cancellation via startAmbience('normal') ramps smoothly back up with 0 timers
    offlineCtx.advanceTime(0.2); // t = 3.2
    expect(audio.startAmbience('normal')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(bedGain.gain.evaluateAt(3.2 + 0.95)).toBeGreaterThan(0.01);

    // Second fadeOutAmbience + 10s host timer advance still arms 0 timers
    offlineCtx.advanceTime(1.5);
    audio.fadeOutAmbience(0.35);
    vi.advanceTimersByTime(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    // Explicit dispose() tears down all bed & bus nodes cleanly
    audio.dispose();
    expect(offlineCtx.liveNodes.size).toBe(0);
    expect(offlineCtx.runningSources.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps OfflineAudioContext RNG state and scheduled oscillator/noise voices 100% bit-identical across arbitrary host wall-clock delays', () => {
    vi.useFakeTimers();

    const runOfflineSession = (wallClockPauseMsBetweenSteps: number) => {
      const ctx = new MockOfflineAudioContext(0.0, 'running');
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);
      if (wallClockPauseMsBetweenSteps > 0) {
        vi.advanceTimersByTime(wallClockPauseMsBetweenSteps);
      }

      expect(audio.playCue('footstep', { delaySec: 0.1 })).toBe(true);
      if (wallClockPauseMsBetweenSteps > 0) {
        vi.advanceTimersByTime(wallClockPauseMsBetweenSteps);
      }

      expect(
        audio.playElementalCombatSfx({ element: 'fire', tier: 'heavy', delaySec: 0.25 }),
      ).toBe(true);
      if (wallClockPauseMsBetweenSteps > 0) {
        vi.advanceTimersByTime(wallClockPauseMsBetweenSteps);
      }

      audio.fadeOutAmbience(0.4);
      if (wallClockPauseMsBetweenSteps > 0) {
        vi.advanceTimersByTime(wallClockPauseMsBetweenSteps);
      }

      expect(audio.playCue('footstep', { delaySec: 0.5 })).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      const snapshot = {
        oscCount: ctx.oscillators.length,
        oscFreqs: ctx.oscillators.map((o) => o.frequency.value),
        oscStarts: ctx.oscillators.map((o) => o.startTime),
        bufCount: ctx.bufferSources.length,
        bufOffsets: ctx.bufferSources.map((b) => b.startOffset),
      };
      audio.dispose();
      return snapshot;
    };

    const fastRender = runOfflineSession(0);
    const slowHostRender = runOfflineSession(25_000);

    expect(slowHostRender).toEqual(fastRender);
  });

  it('preserves live (non-offline) AudioContext guqin harmonic & fadeOutAmbience cleanup timers', () => {
    vi.useFakeTimers();
    const liveCtx = new MockAudioContext(1.0, 'running');
    const audio = new NightcodexAudio({ createContext: () => liveCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    expect(audio.startAmbience('normal')).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // live guqin timer armed

    liveCtx.advanceTime(1.0);
    audio.fadeOutAmbience(0.35);
    expect(vi.getTimerCount()).toBe(1); // live fadeOut cleanup timer armed

    vi.advanceTimersByTime(500);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    audio.dispose();
  });
});

// =============================================================================
// 2. [R157-4][P1] Fail-Closed Proxy / Throwing-Getter / Null Hardening for ALL play* Methods
// =============================================================================

interface PlayMethodCase {
  readonly name: string;
  readonly invoke: (audio: NightcodexAudio, hostile: unknown) => boolean;
  readonly expectsFalseWhenUnlockedOnHostile: boolean;
}

const ALL_PLAY_METHOD_CASES: readonly PlayMethodCase[] = [
  {
    name: 'playCue',
    invoke: (a, h) => a.playCue('footstep', h as Parameters<NightcodexAudio['playCue']>[1]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBattleEvent',
    invoke: (a, h) => a.playBattleEvent(h as Parameters<NightcodexAudio['playBattleEvent']>[0]),
    expectsFalseWhenUnlockedOnHostile: true,
  },
  {
    name: 'playElementalCombatSfx',
    invoke: (a, h) => a.playElementalCombatSfx(h as ElementalCombatSfxParams),
    expectsFalseWhenUnlockedOnHostile: true,
  },
  {
    name: 'playLevelUpCue',
    invoke: (a, h) => a.playLevelUpCue(h as number | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playSecretRevealSfx',
    invoke: (a, h) => a.playSecretRevealSfx(h as { readonly delaySec?: number } | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playMixerAuditionSfx',
    invoke: (a, h) => a.playMixerAuditionSfx(h as MixerAuditionOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playVictoryFanfare',
    invoke: (a, h) => a.playVictoryFanfare(h as Parameters<NightcodexAudio['playVictoryFanfare']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playDefeatStinger',
    invoke: (a, h) => a.playDefeatStinger(h as Parameters<NightcodexAudio['playDefeatStinger']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playShieldGainSfx',
    invoke: (a, h) => a.playShieldGainSfx(h as Parameters<NightcodexAudio['playShieldGainSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBuffGainSfx',
    invoke: (a, h) => a.playBuffGainSfx(h as Parameters<NightcodexAudio['playBuffGainSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBossChargeSfx',
    invoke: (a, h) => a.playBossChargeSfx(h as Parameters<NightcodexAudio['playBossChargeSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBossElementShiftSfx',
    invoke: (a, h) =>
      a.playBossElementShiftSfx(h as Parameters<NightcodexAudio['playBossElementShiftSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBossInterruptPayoffSfx',
    invoke: (a, h) =>
      a.playBossInterruptPayoffSfx(
        h as Parameters<NightcodexAudio['playBossInterruptPayoffSfx']>[0],
      ),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBlockedThudSfx',
    invoke: (a, h) => a.playBlockedThudSfx(h as Parameters<NightcodexAudio['playBlockedThudSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playEncounterStartSfx',
    invoke: (a, h) =>
      a.playEncounterStartSfx(h as Parameters<NightcodexAudio['playEncounterStartSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playVaultAlarmSfx',
    invoke: (a, h) => a.playVaultAlarmSfx(h as Parameters<NightcodexAudio['playVaultAlarmSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playCorrodeTideSurgeSfx',
    invoke: (a, h) =>
      a.playCorrodeTideSurgeSfx(h as Parameters<NightcodexAudio['playCorrodeTideSurgeSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playWaitSettleSfx',
    invoke: (a, h) => a.playWaitSettleSfx(h as Parameters<NightcodexAudio['playWaitSettleSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playTrapTriggerSfx',
    invoke: (a, h) => a.playTrapTriggerSfx(h as Parameters<NightcodexAudio['playTrapTriggerSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playEvadeWhooshSfx',
    invoke: (a, h) => a.playEvadeWhooshSfx(h as Parameters<NightcodexAudio['playEvadeWhooshSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playLandmarkRitualSfx',
    invoke: (a, h) =>
      a.playLandmarkRitualSfx(h as Parameters<NightcodexAudio['playLandmarkRitualSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playLoreVaultChimeSfx',
    invoke: (a, h) =>
      a.playLoreVaultChimeSfx(h as Parameters<NightcodexAudio['playLoreVaultChimeSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playBossSummonSfx',
    invoke: (a, h) => a.playBossSummonSfx(h as Parameters<NightcodexAudio['playBossSummonSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playSteleBrazierIgniteSfx',
    invoke: (a, h) =>
      a.playSteleBrazierIgniteSfx(h as Parameters<NightcodexAudio['playSteleBrazierIgniteSfx']>[0]),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playFloorDescendSfx',
    invoke: (a, h) => a.playFloorDescendSfx(h as FloorDescendVoiceOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playEliteTrialSfx',
    invoke: (a, h) => a.playEliteTrialSfx(h as EliteTrialVoiceOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playRelicSynergySfx',
    invoke: (a, h) => a.playRelicSynergySfx(h as RelicSynergyVoiceOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playRunRelightSfx',
    invoke: (a, h) => a.playRunRelightSfx(h as RunRelightVoiceOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
  {
    name: 'playEncounterDispersedSfx',
    invoke: (a, h) =>
      a.playEncounterDispersedSfx(h as EncounterDispersedVoiceOptions | undefined),
    expectsFalseWhenUnlockedOnHostile: false,
  },
];

describe('[R157-4] All NightcodexAudio play* methods fail closed on revoked Proxy / throwing getters / null', () => {
  it.each(['locked', 'muted', 'backgroundSuspended', 'disposed'] as const)(
    'gates before reading options when %s across all 29 play* methods (0 getter calls, 0 throws, returns false)',
    (lifecycleState) => {
      const ctx = new MockAudioContext(1.0, 'running');
      const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
      if (lifecycleState !== 'locked') {
        expect(audio.unlock()).toBe(true);
      }
      if (lifecycleState === 'muted') {
        audio.setMuted(true);
      } else if (lifecycleState === 'backgroundSuspended') {
        audio.setBackgroundSuspended(true);
      } else if (lifecycleState === 'disposed') {
        audio.dispose();
      }

      const nodesBefore = ctx.allNodes.length;
      const directGettersAccessed: string[] = [];
      const revoked = makeRevokedProxy<Record<string, unknown>>();
      const throwingProxy = makeThrowingProxy<Record<string, unknown>>();

      for (const tc of ALL_PLAY_METHOD_CASES) {
        const throwingObj = makeAllThrowingGettersObject((key) => {
          // playBattleEvent intentionally maps via safe readOwnOptionValue and delegates to playCue
          // (so headless scene spies on playCue still observe mapped cues); all 28 direct schedulers
          // must gate before touching any option property.
          if (tc.name !== 'playBattleEvent') {
            directGettersAccessed.push(`${tc.name}.${key}`);
          }
        });
        for (const hostile of [revoked, throwingProxy, throwingObj, null, undefined]) {
          let result = true;
          expect(() => {
            result = tc.invoke(audio, hostile);
          }, `${tc.name} threw while ${lifecycleState}`).not.toThrow();
          expect(result, `${tc.name} should return false while ${lifecycleState}`).toBe(false);
        }
      }

      expect(directGettersAccessed).toEqual([]);
      expect(ctx.allNodes.length).toBe(nodesBefore);
      audio.dispose();
    },
  );

  it('survives revoked Proxy, throwing Proxy, throwing getters, null, and undefined while unlocked & running across all 29 play* methods', () => {
    const ctx = new MockAudioContext(1.0, 'running');
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const revoked = makeRevokedProxy<Record<string, unknown>>();
    const throwingProxy = makeThrowingProxy<Record<string, unknown>>();
    const throwingObj = makeAllThrowingGettersObject();

    for (const tc of ALL_PLAY_METHOD_CASES) {
      for (const hostile of [revoked, throwingProxy, throwingObj, null, undefined]) {
        ctx.advanceTime(1.0);
        const nodesBefore = ctx.allNodes.length;
        let result: boolean | undefined;
        expect(() => {
          result = tc.invoke(audio, hostile);
        }, `${tc.name} threw while unlocked`).not.toThrow();

        if (tc.expectsFalseWhenUnlockedOnHostile) {
          expect(result, `${tc.name} should fail closed to false on hostile input`).toBe(false);
          expect(ctx.allNodes.length).toBe(nodesBefore);
        } else {
          expect(typeof result).toBe('boolean');
        }
      }
    }

    audio.dispose();
  });

  it('playElementalCombatSfx captures element once and NEVER re-reads params.element in catch rollback or post-voice ducking', () => {
    const ctx = new MockAudioContext(2.0, 'running');
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Revocable Proxy revoked mid-synthesis right before throwing -> catch rollback MUST NOT throw & MUST release burst limiter slot!
    let proxyElementGets = 0;
    const revocable = Proxy.revocable<ElementalCombatSfxParams>(
      { element: 'metal', tier: 'ultimate', isCrit: true },
      {
        get(target, prop, receiver) {
          if (prop === 'element') {
            proxyElementGets += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );

    ctx.onCreateOscillatorHook = () => {
      revocable.revoke();
      ctx.onCreateOscillatorHook = null;
      throw new Error('Injected mid-voice oscillator creation fault');
    };

    let faultResult = true;
    expect(() => {
      faultResult = audio.playElementalCombatSfx(revocable.proxy);
    }).not.toThrow();
    expect(faultResult).toBe(false);
    expect(proxyElementGets).toBe(1);

    // Verify burst limiter slot for 'metal' at t=2.0 was rolled back cleanly (2 fresh metal hits BOTH succeed)
    expect(audio.playElementalCombatSfx({ element: 'metal', tier: 'light' })).toBe(true);
    expect(audio.playElementalCombatSfx({ element: 'metal', tier: 'light' })).toBe(true);

    // 2. One-shot element getter (throws on 2nd read) succeeds under reducedStimulus + ultimate/crit ducking
    ctx.advanceTime(1.0);
    audio.setReducedStimulus(true);
    let elementReadCount = 0;
    const oneShotParams = {} as Record<string, unknown>;
    Object.defineProperty(oneShotParams, 'element', {
      enumerable: true,
      get() {
        elementReadCount += 1;
        if (elementReadCount > 1) {
          throw new Error('params.element must never be read more than once');
        }
        return 'water';
      },
    });
    for (const optKey of [
      'tier',
      'relation',
      'isCrit',
      'delaySec',
      'shieldAbsorbed',
      'piercesShield',
      'multiHitIndex',
      'multiHitTotal',
      'isAoe',
    ]) {
      Object.defineProperty(oneShotParams, optKey, {
        enumerable: true,
        get() {
          throw new Error(`hostile optional getter ${optKey}`);
        },
      });
    }

    let oneShotResult = false;
    expect(() => {
      oneShotResult = audio.playElementalCombatSfx(
        oneShotParams as unknown as ElementalCombatSfxParams,
      );
    }).not.toThrow();
    expect(oneShotResult).toBe(true);
    expect(elementReadCount).toBe(1);

    // 3. One-shot element getter + synthesis fault -> catch rollback still does NOT re-read element!
    ctx.advanceTime(1.0);
    let faultElementReads = 0;
    const oneShotFaultParams = {} as Record<string, unknown>;
    Object.defineProperty(oneShotFaultParams, 'element', {
      enumerable: true,
      get() {
        faultElementReads += 1;
        if (faultElementReads > 1) {
          throw new Error('rollback re-read params.element!');
        }
        return 'earth';
      },
    });
    ctx.onCreateOscillatorHook = () => {
      ctx.onCreateOscillatorHook = null;
      throw new Error('Injected fault');
    };
    expect(() => {
      expect(
        audio.playElementalCombatSfx(oneShotFaultParams as unknown as ElementalCombatSfxParams),
      ).toBe(false);
    }).not.toThrow();
    expect(faultElementReads).toBe(1);

    audio.dispose();
  });

  it('aborts with 0 allocated nodes when a hostile getter mutes/disposes audio and ignores Object.prototype pollution', () => {
    const ctx = new MockAudioContext(1.0, 'running');
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const proto = Object.prototype as Record<string, unknown>;
    try {
      // 1. Re-entrant getter calling setMuted(true) on playElementalCombatSfx, playSecretRevealSfx, and event-voice wrappers
      const mutatingElemental: Record<string, unknown> = { element: 'fire' };
      Object.defineProperty(mutatingElemental, 'delaySec', {
        enumerable: true,
        get() {
          audio.setMuted(true);
          return 0;
        },
      });
      const nodesBeforeElem = ctx.allNodes.length;
      expect(
        audio.playElementalCombatSfx(mutatingElemental as unknown as ElementalCombatSfxParams),
      ).toBe(false);
      expect(ctx.allNodes.length).toBe(nodesBeforeElem);
      audio.setMuted(false);

      const mutatingSecret: Record<string, unknown> = {};
      Object.defineProperty(mutatingSecret, 'delaySec', {
        enumerable: true,
        get() {
          audio.setMuted(true);
          return 0;
        },
      });
      const nodesBeforeSecret = ctx.allNodes.length;
      expect(
        audio.playSecretRevealSfx(mutatingSecret as unknown as { readonly delaySec?: number }),
      ).toBe(false);
      expect(ctx.allNodes.length).toBe(nodesBeforeSecret);
      audio.setMuted(false);

      const mutatingVictory: Record<string, unknown> = {};
      Object.defineProperty(mutatingVictory, 'isFinalBoss', {
        enumerable: true,
        get() {
          audio.setMuted(true);
          return true;
        },
      });
      const nodesBeforeVictory = ctx.allNodes.length;
      expect(
        audio.playVictoryFanfare(
          mutatingVictory as unknown as Parameters<NightcodexAudio['playVictoryFanfare']>[0],
        ),
      ).toBe(false);
      expect(ctx.allNodes.length).toBe(nodesBeforeVictory);
      audio.setMuted(false);

      // 2. Prototype pollution must NOT inject element into playElementalCombatSfx or delaySec into playSecretRevealSfx / wrappers
      proto.element = 'fire';
      proto.delaySec = 0.5;
      proto.isFinalBoss = true;
      proto.alertedEnemies = true;

      const nodesBeforeProto = ctx.allNodes.length;
      expect(audio.playElementalCombatSfx({} as unknown as ElementalCombatSfxParams)).toBe(false);
      expect(ctx.allNodes.length).toBe(nodesBeforeProto);

      ctx.advanceTime(1.0);
      const tSecret = ctx.currentTime;
      const oscBeforeSecret = ctx.oscillators.length;
      expect(audio.playSecretRevealSfx({})).toBe(true);
      const secretOscs = ctx.oscillators.slice(oscBeforeSecret);
      expect(secretOscs.length).toBeGreaterThan(0);
      // Must start immediately at tSecret (NOT delayed by polluted Object.prototype.delaySec = 0.5)
      expect(secretOscs[0]!.startTime).toBeLessThan(tSecret + 0.1);

      ctx.advanceTime(1.0);
      const tStele = ctx.currentTime;
      const oscBeforeStele = ctx.oscillators.length;
      expect(audio.playSteleBrazierIgniteSfx({})).toBe(true);
      const steleOscs = ctx.oscillators.slice(oscBeforeStele);
      expect(steleOscs.length).toBeGreaterThan(0);
      expect(steleOscs[0]!.startTime).toBeLessThan(tStele + 0.1);
    } finally {
      delete proto.element;
      delete proto.delaySec;
      delete proto.isFinalBoss;
      delete proto.alertedEnemies;
      audio.dispose();
    }
  });
});
