import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_A_HZ,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
  type SfxCueId,
} from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

type ParamEventKind =
  | 'setValueAtTime'
  | 'linearRampToValueAtTime'
  | 'exponentialRampToValueAtTime'
  | 'cancelAndHoldAtTime'
  | 'cancelScheduledValues';

interface RecordedParamEvent {
  readonly kind: ParamEventKind;
  readonly value: number | null;
  readonly time: number;
}

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  public readonly cancelAndHoldAtTime?: (cancelTime: number) => MockAudioParam;

  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    omitCancelAndHold = false,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;

    if (!omitCancelAndHold) {
      this.cancelAndHoldAtTime = (cancelTime: number): MockAudioParam => {
        if (!Number.isFinite(cancelTime) || cancelTime < 0) {
          throw new RangeError(`Invalid cancelAndHoldAtTime(${cancelTime}) on ${this.name}`);
        }
        const held = this.evaluateAt(cancelTime);
        this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
        this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
        this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
        return this;
      };
    }
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Invalid AudioParam.value assignment (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      throw new RangeError(
        `Invalid exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    const prevValue = this.getPrecedingValueBefore(endTime);
    if (prevValue <= 0) {
      throw new RangeError(
        `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires a strictly positive preceding value, got ${prevValue}`,
      );
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      throw new RangeError(`Invalid cancelScheduledValues(${cancelTime}) on ${this.name}`);
    }
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    const safeTime = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
    let prevValue = this.intrinsicValue;
    let prevTime = 0;

    for (const point of this.schedule) {
      if (point.time <= safeTime) {
        prevValue = point.value;
        prevTime = point.time;
        continue;
      }

      if (point.kind === 'linear') {
        if (point.time <= prevTime) {
          return point.value;
        }
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }

      if (point.kind === 'exp') {
        if (point.time <= prevTime || prevValue <= 0 || point.value <= 0) {
          return point.value;
        }
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }

      return prevValue;
    }

    return prevValue;
  }

  private getPrecedingValueBefore(endTime: number): number {
    let prevValue = this.intrinsicValue;
    for (const point of this.schedule) {
      if (point.time <= endTime) {
        prevValue = point.value;
      } else {
        break;
      }
    }
    return prevValue;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

type ConnectionTarget = MockAudioNode | MockAudioParam;
type MockNodeKind =
  | 'destination'
  | 'gain'
  | 'compressor'
  | 'biquadFilter'
  | 'oscillator'
  | 'bufferSource';

class MockAudioNode {
  public readonly nodeKind: MockNodeKind;
  public readonly activeConnections = new Set<ConnectionTarget>();
  public readonly connectionHistory: ConnectionTarget[] = [];
  public disconnectCount = 0;
  public throwOnDisconnect = false;

  constructor(nodeKind: MockNodeKind) {
    this.nodeKind = nodeKind;
  }

  public connect<T extends ConnectionTarget>(destination: T): T {
    this.activeConnections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
    if (this.throwOnDisconnect) {
      throw new Error(`Mock ${this.nodeKind}.disconnect() error`);
    }
  }
}

class MockDestinationNode extends MockAudioNode {
  constructor() {
    super('destination');
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('gain');
    this.gain = new MockAudioParam('gain', 1, getCurrentTime, omitCancelAndHold);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('compressor');
    this.threshold = new MockAudioParam('threshold', -24, getCurrentTime, omitCancelAndHold);
    this.knee = new MockAudioParam('knee', 30, getCurrentTime, omitCancelAndHold);
    this.ratio = new MockAudioParam('ratio', 12, getCurrentTime, omitCancelAndHold);
    this.attack = new MockAudioParam('attack', 0.003, getCurrentTime, omitCancelAndHold);
    this.release = new MockAudioParam('release', 0.25, getCurrentTime, omitCancelAndHold);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('biquadFilter');
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime, omitCancelAndHold);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime, omitCancelAndHold);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  readonly stopCallCount: number;
  readonly ended: boolean;
  throwOnStop: boolean;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  public ended = false;
  public throwOnStop = false;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number, omitCancelAndHold: boolean) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime, omitCancelAndHold);
  }

  public start(when = 0): void {
    if (this.started) {
      throw new Error('MockOscillatorNode cannot be started more than once');
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator start(${when})`);
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockOscillatorNode cannot be stopped before start');
    }
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid oscillator stop(${when})`);
    }
    this.stopCallCount += 1;
    if (this.throwOnStop) {
      throw new Error('MockOscillatorNode.stop() error');
    }
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    const handler = this.onended;
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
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
    if (numberOfChannels < 1 || length < 1 || sampleRate <= 0) {
      throw new RangeError(
        `Invalid AudioBuffer(${numberOfChannels}, ${length}, ${sampleRate})`,
      );
    }
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (data === undefined) {
      throw new RangeError(`Channel index ${channel} out of bounds`);
    }
    return data;
  }
}

class MockAudioBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  public stopCallCount = 0;
  public ended = false;
  public throwOnStop = false;

  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('bufferSource');
    this.getCurrentTime = getCurrentTime;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    if (this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be started more than once');
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start when=${when}`);
    }
    if (!Number.isFinite(offset) || offset < 0) {
      throw new RangeError(`Invalid bufferSource start offset=${offset}`);
    }
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw new RangeError(`Invalid bufferSource start duration=${duration}`);
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (!this.started) {
      throw new Error('MockAudioBufferSourceNode cannot be stopped before start');
    }
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) {
      throw new RangeError(`Invalid bufferSource stop(${when})`);
    }
    this.stopCallCount += 1;
    if (this.throwOnStop) {
      throw new Error('MockAudioBufferSourceNode.stop() error');
    }
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    const handler = this.onended;
    if (handler !== null) {
      handler.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

type MockContextState = AudioContextState | 'interrupted';

interface MockAudioContextOptions {
  readonly initialState?: MockContextState;
  readonly initialTimeSec?: number;
  readonly sampleRate?: number;
  readonly omitCancelAndHold?: boolean;
  readonly resumeBehavior?: 'resolve' | 'reject' | 'throw' | 'pending';
  readonly closeBehavior?: 'resolve' | 'reject' | 'throw';
  readonly failOnCreateCompressor?: boolean;
}

interface BusNodes {
  readonly sfxGain: MockGainNode;
  readonly ambienceGain: MockGainNode;
  readonly masterGain: MockGainNode;
  readonly compressor: MockDynamicsCompressorNode;
}

class MockAudioContext {
  public state: MockContextState;
  public currentTime: number;
  public readonly sampleRate: number;
  public readonly destination = new MockDestinationNode();

  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public readonly buffers: MockAudioBuffer[] = [];
  public readonly allNodes: MockAudioNode[] = [];

  public resumeCallCount = 0;
  public closeCallCount = 0;
  public failNextOscillatorCalls = 0;
  public failOscillatorAfter = -1;
  public failNextFilterCalls = 0;

  private readonly omitCancelAndHold: boolean;
  private readonly resumeBehavior: 'resolve' | 'reject' | 'throw' | 'pending';
  private readonly closeBehavior: 'resolve' | 'reject' | 'throw';
  private readonly failOnCreateCompressor: boolean;

  constructor(options?: MockAudioContextOptions) {
    this.state = options?.initialState ?? 'suspended';
    this.currentTime = options?.initialTimeSec ?? 1.0;
    this.sampleRate = options?.sampleRate ?? 44100;
    this.omitCancelAndHold = options?.omitCancelAndHold ?? false;
    this.resumeBehavior = options?.resumeBehavior ?? 'resolve';
    this.closeBehavior = options?.closeBehavior ?? 'resolve';
    this.failOnCreateCompressor = options?.failOnCreateCompressor ?? false;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    this.resumeCallCount += 1;
    if (this.resumeBehavior === 'throw') {
      throw new Error('Mock resume() synchronous failure');
    }
    if (this.resumeBehavior === 'reject') {
      return Promise.reject(new Error('Mock resume() rejected'));
    }
    if (this.resumeBehavior === 'pending') {
      return new Promise<void>(() => {
        // Intentionally never resolves so suspended anti-pileup can be exercised.
      });
    }
    if (this.resumeBehavior === 'resolve' && this.state !== 'closed') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.closeCallCount += 1;
    this.state = 'closed';
    if (this.closeBehavior === 'throw') {
      throw new Error('Mock close() synchronous failure');
    }
    if (this.closeBehavior === 'reject') {
      return Promise.reject(new Error('Mock close() rejected'));
    }
    return Promise.resolve();
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(() => this.currentTime, this.omitCancelAndHold);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    if (this.failOnCreateCompressor) {
      throw new Error('Mock createDynamicsCompressor() failure');
    }
    const node = new MockDynamicsCompressorNode(() => this.currentTime, this.omitCancelAndHold);
    this.compressors.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    if (this.failNextFilterCalls > 0) {
      this.failNextFilterCalls -= 1;
      throw new Error('Mock createBiquadFilter() injected failure');
    }
    const node = new MockBiquadFilterNode(() => this.currentTime, this.omitCancelAndHold);
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    if (this.failNextOscillatorCalls > 0) {
      this.failNextOscillatorCalls -= 1;
      throw new Error('Mock createOscillator() injected failure');
    }
    if (this.failOscillatorAfter === 0) {
      this.failOscillatorAfter = -1;
      throw new Error('Mock createOscillator() mid-voice injected failure');
    }
    if (this.failOscillatorAfter > 0) {
      this.failOscillatorAfter -= 1;
    }
    const node = new MockOscillatorNode(() => this.currentTime, this.omitCancelAndHold);
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): MockAudioBuffer {
    const buffer = new MockAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  public createBufferSource(): MockAudioBufferSourceNode {
    const node = new MockAudioBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public getBusNodes(): BusNodes {
    expect(this.compressors).toHaveLength(1);
    const compressor = requireDefined(this.compressors[0], 'compressor');
    const masterFeeders = this.gains.filter((g) => g.connectionHistory.includes(compressor));
    expect(masterFeeders).toHaveLength(1);
    const masterGain = requireDefined(masterFeeders[0], 'masterGain');

    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    expect(busFeeders).toHaveLength(2);

    const sfxGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6),
      'sfxGain',
    );
    const ambienceGain = requireDefined(
      busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.ambience) < 1e-6),
      'ambienceGain',
    );
    expect(sfxGain).not.toBe(ambienceGain);
    return { sfxGain, ambienceGain, masterGain, compressor };
  }
}

class MockOfflineAudioContext extends MockAudioContext {
  public startRendering(): Promise<MockAudioBuffer> {
    return Promise.resolve(new MockAudioBuffer(1, 128, this.sampleRate));
  }
}

function requireDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function assertFiniteParamSchedule(
  param: MockAudioParam,
  options?: { readonly strictlyPositive?: boolean; readonly nonNegative?: boolean },
): void {
  expect(Number.isFinite(param.value)).toBe(true);
  if (options?.strictlyPositive) {
    expect(param.value).toBeGreaterThan(0);
  }
  if (options?.nonNegative) {
    expect(param.value).toBeGreaterThanOrEqual(0);
  }
  for (const event of param.events) {
    expect(Number.isFinite(event.time)).toBe(true);
    expect(event.time).toBeGreaterThanOrEqual(0);
    if (event.value !== null) {
      expect(Number.isFinite(event.value)).toBe(true);
      if (event.kind === 'exponentialRampToValueAtTime' || options?.strictlyPositive) {
        expect(event.value).toBeGreaterThan(0);
      }
      if (options?.nonNegative) {
        expect(event.value).toBeGreaterThanOrEqual(0);
      }
    }
  }
}

/**
 * Verifies every spawned source has a directed audio path through `voiceNodes` to `targetBus`,
 * and zero nodes in `voiceNodes` bypass directly into any `forbiddenTargets`.
 */
function assertAllSourcesRouteToBus(
  sources: readonly MockScheduledSource[],
  voiceNodes: readonly MockAudioNode[],
  targetBus: MockAudioNode,
  forbiddenTargets: readonly MockAudioNode[],
): void {
  for (const node of voiceNodes) {
    for (const forbidden of forbiddenTargets) {
      expect(node.connectionHistory.includes(forbidden)).toBe(false);
    }
  }

  for (const source of sources) {
    const visited = new Set<MockAudioNode>();
    const queue: MockAudioNode[] = [source];
    let reachesTarget = false;

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);

      for (const next of current.connectionHistory) {
        if (next === targetBus) {
          reachesTarget = true;
          break;
        }
        if (next instanceof MockAudioNode && !visited.has(next)) {
          queue.push(next);
        }
      }
      if (reachesTarget) {
        break;
      }
    }

    expect(reachesTarget).toBe(true);
  }
}

const SFX_CUE_REGISTRY: Readonly<Record<SfxCueId, true>> = {
  footstep: true,
  'ui-click': true,
  'hit-light': true,
  'hit-heavy': true,
  'hit-crit': true,
  'shield-break': true,
  'weakness-add': true,
  heal: true,
  'unit-swap': true,
  'unit-defeat': true,
  'bind-cast': true,
  'bind-success': true,
  'bind-fail': true,
  'boss-gong': true,
  'card-flip': true,
  'unlock-chime': true,
};

const ALL_SFX_CUES: readonly SfxCueId[] = Object.keys(SFX_CUE_REGISTRY) as SfxCueId[];

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function makeEvent(
  kind: BattleEventKind,
  overrides?: Partial<Pick<BattleEventView, 'effectiveness' | 'value'>>,
): Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> {
  return {
    kind,
    effectiveness: overrides?.effectiveness ?? null,
    value: overrides?.value ?? null,
  };
}

interface GlobalAudioHost {
  AudioContext?: unknown;
  webkitAudioContext?: unknown;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('1. Headless and pre-unlock safety', () => {
  it('behaves as a clean no-op when AudioContext is unavailable via createContext: () => null', () => {
    const audio = new NightcodexAudio({ createContext: () => null });

    expect(audio.isUnlocked()).toBe(false);
    expect(audio.unlock()).toBe(false);
    expect(audio.isUnlocked()).toBe(false);
    expect(audio.playCue('ui-click')).toBe(false);
    expect(audio.playCue('boss-gong')).toBe(false);
    expect(audio.playBattleEvent(makeEvent('crit', { value: 30 }))).toBe(false);
    expect(audio.startAmbience('normal')).toBe(false);
    expect(audio.isAmbienceRunning()).toBe(false);

    expect(() => audio.stopAmbience()).not.toThrow();
    expect(() => audio.dispose()).not.toThrow();
    expect(() => audio.dispose()).not.toThrow();
    expect(audio.isUnlocked()).toBe(false);
  });

  it('handles headless default environment, throwing factory, already-closed contexts, and global AudioContext / webkitAudioContext resolution', () => {
    const defaultHeadless = new NightcodexAudio();
    expect(defaultHeadless.unlock()).toBe(false);
    expect(defaultHeadless.isUnlocked()).toBe(false);
    defaultHeadless.dispose();

    const throwingAudio = new NightcodexAudio({
      createContext: () => {
        throw new Error('Audio hardware unavailable');
      },
    });
    expect(throwingAudio.unlock()).toBe(false);
    expect(throwingAudio.isUnlocked()).toBe(false);
    throwingAudio.dispose();

    const closedCtx = new MockAudioContext({ initialState: 'closed' });
    const closedAudio = new NightcodexAudio({
      createContext: () => closedCtx.asAudioContext(),
    });
    expect(closedAudio.unlock()).toBe(false);
    expect(closedAudio.isUnlocked()).toBe(false);
    expect(closedCtx.gains).toHaveLength(0);
    closedAudio.dispose();

    // Global constructor fallback: webkitAudioContext when AudioContext is absent, and throwing global ctor.
    const host = globalThis as unknown as GlobalAudioHost;
    const origAudioCtx = host.AudioContext;
    const origWebkitAudioCtx = host.webkitAudioContext;
    try {
      const constructed: MockAudioContext[] = [];
      host.AudioContext = undefined;
      host.webkitAudioContext = class WebkitFallbackContext extends MockAudioContext {
        constructor() {
          super({ initialState: 'suspended', initialTimeSec: 0.25 });
          constructed.push(this);
        }
      };

      const webkitAudio = new NightcodexAudio();
      expect(webkitAudio.unlock()).toBe(true);
      expect(webkitAudio.isUnlocked()).toBe(true);
      const webkitCtx = requireDefined(constructed[0], 'constructed webkitAudioContext');
      expect(webkitCtx.resumeCallCount).toBe(1);
      webkitAudio.dispose();

      host.AudioContext = class ThrowingGlobalContext {
        constructor() {
          throw new Error('Blocked by autoplay policy');
        }
      };
      const blockedAudio = new NightcodexAudio();
      expect(blockedAudio.unlock()).toBe(false);
      expect(blockedAudio.isUnlocked()).toBe(false);
      blockedAudio.dispose();
    } finally {
      if (origAudioCtx === undefined) {
        delete host.AudioContext;
      } else {
        host.AudioContext = origAudioCtx;
      }
      if (origWebkitAudioCtx === undefined) {
        delete host.webkitAudioContext;
      } else {
        host.webkitAudioContext = origWebkitAudioCtx;
      }
    }
  });

  it('never constructs an AudioContext before unlock() is explicitly invoked', () => {
    const createContext = vi.fn(() => new MockAudioContext().asAudioContext());
    const audio = new NightcodexAudio({ createContext });

    expect(audio.isUnlocked()).toBe(false);
    expect(audio.playCue('footstep')).toBe(false);
    expect(audio.playCue('hit-heavy')).toBe(false);
    expect(audio.playBattleEvent(makeEvent('shield_break'))).toBe(false);
    expect(audio.startAmbience('normal')).toBe(false);
    expect(audio.startAmbience('boss')).toBe(false);
    expect(audio.isAmbienceRunning()).toBe(false);

    // Pre-unlock control updates mutate state without touching AudioContext.
    audio.setMasterVolume(0.8);
    expect(audio.getMasterVolume()).toBe(0.8);
    expect(audio.toggleMuted()).toBe(true);
    expect(audio.isMuted()).toBe(true);
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);

    expect(createContext).not.toHaveBeenCalled();

    audio.stopAmbience();
    expect(createContext).not.toHaveBeenCalled();

    audio.dispose();
    expect(createContext).not.toHaveBeenCalled();
  });
});

describe('2. Graph construction, gain defaults, mute, and volume controls', () => {
  it('constructs sfxGain/ambienceGain -> masterGain -> compressor -> destination, applies defaults, verifies bus routing operationally, and resumes suspended context', () => {
    const mockCtx = new MockAudioContext({ initialState: 'suspended', initialTimeSec: 0.5 });
    const createContext = vi.fn(() => mockCtx.asAudioContext());
    const audio = new NightcodexAudio({ createContext });

    expect(audio.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);
    expect(audio.isMuted()).toBe(false);

    expect(audio.unlock()).toBe(true);
    expect(audio.isUnlocked()).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mockCtx.resumeCallCount).toBe(1);
    expect(mockCtx.state).toBe('running');

    // Second unlock reuses the existing AudioContext instead of recreating it or calling resume again.
    expect(audio.unlock()).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mockCtx.resumeCallCount).toBe(1);

    expect(mockCtx.gains).toHaveLength(3);
    expect(mockCtx.compressors).toHaveLength(1);
    expect(mockCtx.buffers).toHaveLength(2);

    const { sfxGain, ambienceGain, masterGain, compressor } = mockCtx.getBusNodes();
    expect(sfxGain.activeConnections.has(masterGain)).toBe(true);
    expect(ambienceGain.activeConnections.has(masterGain)).toBe(true);
    expect(masterGain.activeConnections.has(compressor)).toBe(true);
    expect(compressor.activeConnections.has(mockCtx.destination)).toBe(true);

    expect(sfxGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.sfx, 6);
    expect(ambienceGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience, 6);
    expect(masterGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);

    expect(compressor.threshold.value).toBe(-12);
    expect(compressor.knee.value).toBe(18);
    expect(compressor.ratio.value).toBe(4);
    expect(compressor.attack.value).toBe(0.005);
    expect(compressor.release.value).toBe(0.15);

    // Operationally confirm SFX traffic actually enters the 0.7 sfxGain bus and ambience enters the 0.25 ambienceGain bus.
    const gainIdxBeforeCue = mockCtx.gains.length;
    expect(audio.playCue('ui-click')).toBe(true);
    const cueGains = mockCtx.gains.slice(gainIdxBeforeCue);
    expect(cueGains.some((g) => g.connectionHistory.includes(sfxGain))).toBe(true);
    expect(cueGains.some((g) => g.connectionHistory.includes(ambienceGain))).toBe(false);

    const gainIdxBeforeAmb = mockCtx.gains.length;
    expect(audio.startAmbience('normal')).toBe(true);
    const ambGains = mockCtx.gains.slice(gainIdxBeforeAmb);
    expect(ambGains.some((g) => g.connectionHistory.includes(ambienceGain))).toBe(true);
    expect(ambGains.some((g) => g.connectionHistory.includes(sfxGain))).toBe(false);

    // Verify white-noise buffer (first cached buffer, 1.5s) is finite and bounded in [-1, 1].
    const whiteBuffer = requireDefined(mockCtx.buffers[0], 'whiteNoiseBuffer');
    expect(whiteBuffer.length).toBe(Math.round(mockCtx.sampleRate * 1.5));
    const whiteSamples = whiteBuffer.getChannelData(0);
    let minW = Number.POSITIVE_INFINITY;
    let maxW = Number.NEGATIVE_INFINITY;
    let nonFiniteWhite = 0;
    for (let i = 0; i < whiteSamples.length; i++) {
      const sample = whiteSamples[i] ?? 0;
      if (!Number.isFinite(sample)) {
        nonFiniteWhite += 1;
        continue;
      }
      if (sample < minW) minW = sample;
      if (sample > maxW) maxW = sample;
    }
    expect(nonFiniteWhite).toBe(0);
    expect(minW).toBeGreaterThanOrEqual(-1);
    expect(maxW).toBeLessThanOrEqual(1);
    expect(maxW - minW).toBeGreaterThan(1.5);

    audio.dispose();
  });

  it('handles graph init failures, async/sync resume errors, OfflineAudioContext, re-resume after suspend, and invalid sampleRate fallback', async () => {
    const failingCtx = new MockAudioContext({ failOnCreateCompressor: true });
    const failingAudio = new NightcodexAudio({
      createContext: () => failingCtx.asAudioContext(),
    });
    expect(failingAudio.unlock()).toBe(false);
    expect(failingAudio.isUnlocked()).toBe(false);
    expect(failingCtx.closeCallCount).toBe(1);
    expect(failingCtx.state).toBe('closed');
    expect(failingCtx.gains).toHaveLength(3);
    for (const gain of failingCtx.gains) {
      expect(gain.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(gain.activeConnections.size).toBe(0);
    }
    failingAudio.dispose();

    vi.useFakeTimers();
    const rejectingCtx = new MockAudioContext({
      initialState: 'suspended',
      resumeBehavior: 'reject',
    });
    const rejectingAudio = new NightcodexAudio({
      createContext: () => rejectingCtx.asAudioContext(),
    });
    expect(rejectingAudio.unlock()).toBe(true);
    expect(rejectingAudio.startAmbience('normal')).toBe(true);
    expect(rejectingAudio.isAmbienceRunning()).toBe(true);
    const nodesBeforeReject = rejectingCtx.allNodes.slice(4);
    await Promise.resolve();
    expect(rejectingAudio.isUnlocked()).toBe(false);
    expect(rejectingAudio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    for (const node of nodesBeforeReject) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    rejectingAudio.dispose();
    vi.useRealTimers();

    const syncThrowCtx = new MockAudioContext({
      initialState: 'suspended',
      resumeBehavior: 'throw',
    });
    const syncThrowAudio = new NightcodexAudio({
      createContext: () => syncThrowCtx.asAudioContext(),
    });
    expect(syncThrowAudio.unlock()).toBe(false);
    expect(syncThrowAudio.isUnlocked()).toBe(false);
    syncThrowAudio.dispose();

    // OfflineAudioContext ('startRendering' in ctx) unlocks without invoking resume().
    const offlineCtx = new MockOfflineAudioContext({
      initialState: 'suspended',
    });
    const offlineAudio = new NightcodexAudio({
      createContext: () => offlineCtx.asAudioContext(),
    });
    expect(offlineAudio.unlock()).toBe(true);
    expect(offlineAudio.isUnlocked()).toBe(true);
    expect(offlineCtx.resumeCallCount).toBe(0);
    expect(offlineAudio.playCue('heal')).toBe(true);
    expect(offlineCtx.resumeCallCount).toBe(0);
    offlineAudio.dispose();

    // If a live context returns to 'suspended' after unlock, playCue/startAmbience attempt resume().
    const liveCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const liveAudio = new NightcodexAudio({ createContext: () => liveCtx.asAudioContext() });
    expect(liveAudio.unlock()).toBe(true);
    expect(liveCtx.resumeCallCount).toBe(0);
    liveCtx.state = 'suspended';
    expect(liveAudio.playCue('heal')).toBe(true);
    expect(liveCtx.resumeCallCount).toBe(1);
    expect(liveCtx.state).toBe('running');
    liveCtx.state = 'suspended';
    expect(liveAudio.startAmbience('normal')).toBe(true);
    expect(liveCtx.resumeCallCount).toBe(2);
    expect(liveCtx.state).toBe('running');
    liveAudio.dispose();

    // Degenerate sampleRate (0 / NaN) falls back safely to 44100 Hz during noise buffer generation.
    const badRateCtx = new MockAudioContext({ initialState: 'running', sampleRate: 0 });
    const badRateAudio = new NightcodexAudio({ createContext: () => badRateCtx.asAudioContext() });
    expect(badRateAudio.unlock()).toBe(true);
    expect(badRateCtx.buffers).toHaveLength(2);
    expect(requireDefined(badRateCtx.buffers[0], 'fallback white buffer').sampleRate).toBe(44100);
    expect(requireDefined(badRateCtx.buffers[1], 'fallback pink buffer').sampleRate).toBe(44100);
    badRateAudio.dispose();
  });

  it('ramps master gain smoothly with anchored automation (including mid-ramp interruption) on setMuted/toggleMuted and blocks playback while muted', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const { masterGain } = mockCtx.getBusNodes();
    expect(masterGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);

    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);

    expect(masterGain.gain.events).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 2.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 2.015 },
    ]);

    // Redundant setMuted(true) does not schedule duplicate automation.
    audio.setMuted(true);
    expect(masterGain.gain.events).toHaveLength(3);

    mockCtx.advanceTime(0.02);
    expect(masterGain.gain.value).toBeCloseTo(0, 6);

    const oscCountBeforeMutedCue = mockCtx.oscillators.length;
    const bufCountBeforeMutedCue = mockCtx.bufferSources.length;
    expect(audio.playCue('ui-click')).toBe(false);
    expect(audio.playCue('hit-heavy')).toBe(false);
    expect(mockCtx.oscillators.length).toBe(oscCountBeforeMutedCue);
    expect(mockCtx.bufferSources.length).toBe(bufCountBeforeMutedCue);

    // Unmuting via toggleMuted restores smooth ramp back to masterVolume and re-enables cues.
    expect(audio.toggleMuted()).toBe(false);
    expect(audio.isMuted()).toBe(false);
    expect(masterGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.02 },
      { kind: 'setValueAtTime', value: 0, time: 2.02 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 2.035 },
    ]);

    // Mid-ramp interruption halfway through the 15ms unmute ramp (+0.0075s):
    // must hold/anchor the exact in-flight value (0.275) instead of clicking to 0 or 0.55.
    mockCtx.advanceTime(0.0075);
    const inFlightGain = masterGain.gain.value;
    expect(inFlightGain).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master * 0.5, 6);
    expect(audio.toggleMuted()).toBe(true);
    expect(masterGain.gain.events.slice(6)).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: 2.0275 },
      { kind: 'setValueAtTime', value: inFlightGain, time: 2.0275 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 2.0425 },
    ]);
    expect(audio.playCue('hit-heavy')).toBe(false);

    // Unmute to completion and verify cue playback resumes.
    mockCtx.advanceTime(0.02);
    expect(masterGain.gain.value).toBeCloseTo(0, 6);
    expect(audio.toggleMuted()).toBe(false);
    mockCtx.advanceTime(0.02);
    expect(masterGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);
    expect(audio.playCue('ui-click')).toBe(true);
    expect(mockCtx.oscillators.length).toBeGreaterThan(oscCountBeforeMutedCue);

    audio.dispose();
  });

  it('uses cancelScheduledValues + setValueAtTime fallback safely (including mid-ramp interruption) when cancelAndHoldAtTime is absent', () => {
    const mockCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 3.0,
      omitCancelAndHold: true,
    });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const { masterGain } = mockCtx.getBusNodes();
    expect(masterGain.gain.cancelAndHoldAtTime).toBeUndefined();

    expect(() => audio.setMuted(true)).not.toThrow();
    expect(masterGain.gain.events).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0 },
      { kind: 'setValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 3.0 },
      { kind: 'linearRampToValueAtTime', value: 0, time: 3.015 },
    ]);

    // Interrupt mid-ramp at +0.0075s on fallback path: anchors at current interpolated gain.
    mockCtx.advanceTime(0.0075);
    const midGain = masterGain.gain.value;
    expect(midGain).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master * 0.5, 6);
    expect(() => audio.setMuted(false)).not.toThrow();
    expect(masterGain.gain.events.slice(3)).toEqual([
      { kind: 'cancelScheduledValues', value: null, time: 3.0075 },
      { kind: 'setValueAtTime', value: midGain, time: 3.0075 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.master, time: 3.0225 },
    ]);

    mockCtx.advanceTime(0.02);
    expect(masterGain.gain.value).toBeCloseTo(AUDIO_GAIN_DEFAULTS.master, 6);

    audio.dispose();
  });

  it('clamps setMasterVolume to [0, 1], ignores NaN/Infinity, and respects mute while updating volume', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({
      createContext: () => mockCtx.asAudioContext(),
      masterVolume: 2.5,
      muted: true,
    });

    // Constructor clamps out-of-range initial masterVolume and honors initial muted flag.
    expect(audio.getMasterVolume()).toBe(1);
    expect(audio.isMuted()).toBe(true);
    expect(audio.unlock()).toBe(true);

    const { masterGain } = mockCtx.getBusNodes();
    expect(masterGain.gain.value).toBe(0);

    // Updating master volume while muted stores volume without lifting mute gain above 0.
    audio.setMasterVolume(0.75);
    expect(audio.getMasterVolume()).toBe(0.75);
    const mutedRamp = masterGain.gain.events.at(-1);
    expect(mutedRamp).toEqual({ kind: 'linearRampToValueAtTime', value: 0, time: 1.015 });

    // Unmuting ramps to the stored 0.75 volume.
    mockCtx.advanceTime(0.05);
    audio.setMuted(false);
    mockCtx.advanceTime(0.05);
    expect(masterGain.gain.value).toBeCloseTo(0.75, 6);

    // Clamping lower and upper bounds.
    audio.setMasterVolume(-0.4);
    expect(audio.getMasterVolume()).toBe(0);
    mockCtx.advanceTime(0.05);
    expect(masterGain.gain.value).toBeCloseTo(0, 6);

    audio.setMasterVolume(42);
    expect(audio.getMasterVolume()).toBe(1);
    mockCtx.advanceTime(0.05);
    expect(masterGain.gain.value).toBeCloseTo(1, 6);

    audio.setMasterVolume(0.4);
    expect(audio.getMasterVolume()).toBe(0.4);
    const eventCountBeforeInvalid = masterGain.gain.events.length;

    // Non-finite inputs must be ignored without altering gain or scheduling automation.
    audio.setMasterVolume(Number.NaN);
    audio.setMasterVolume(Number.POSITIVE_INFINITY);
    audio.setMasterVolume(Number.NEGATIVE_INFINITY);
    expect(audio.getMasterVolume()).toBe(0.4);
    expect(masterGain.gain.events.length).toBe(eventCountBeforeInvalid);

    // Constructor also falls back to default on non-finite and clamps negative masterVolume.
    const nanAudio = new NightcodexAudio({
      createContext: () => null,
      masterVolume: Number.NaN,
    });
    expect(nanAudio.getMasterVolume()).toBe(AUDIO_GAIN_DEFAULTS.master);
    const negAudio = new NightcodexAudio({
      createContext: () => null,
      masterVolume: -0.25,
    });
    expect(negAudio.getMasterVolume()).toBe(0);

    audio.dispose();
    nanAudio.dispose();
    negAudio.dispose();
  });
});

describe('3. Exhaustive mapBattleEventToSfx and all 13 procedural SfxCueIds', () => {
  it('maps every BattleEventKind exhaustively with exact hit effectiveness and damage threshold rules', () => {
    const simpleMappings: Record<Exclude<BattleEventKind, 'hit'>, SfxCueId | null> = {
      crit: 'hit-crit',
      miss: null,
      shield_break: 'shield-break',
      weakness_add: 'weakness-add',
      corrode_tick: 'weakness-add',
      echo_discharge: 'hit-light',
      ember_recoil: 'hit-light',
      heal: 'heal',
      bind_attempt: 'bind-cast',
      bind_success: 'bind-success',
      bind_fail_rage: 'bind-fail',
      swap: 'unit-swap',
      boss_intro: 'boss-gong',
      faint: null,
    };

    for (const [kind, expectedCue] of Object.entries(simpleMappings) as [
      Exclude<BattleEventKind, 'hit'>,
      SfxCueId | null,
    ][]) {
      expect(mapBattleEventToSfx(makeEvent(kind))).toBe(expectedCue);
    }

    // Crit remains hit-crit regardless of effectiveness or small value.
    expect(
      mapBattleEventToSfx(makeEvent('crit', { effectiveness: 'disadvantage', value: 5 })),
    ).toBe('hit-crit');

    // Hit with advantage -> hit-crit regardless of value.
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'advantage', value: 1 })),
    ).toBe('hit-crit');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'advantage', value: null })),
    ).toBe('hit-crit');

    // Hit with disadvantage -> hit-light even when value >= 20.
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'disadvantage', value: 45 })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'disadvantage', value: 20 })),
    ).toBe('hit-light');

    // Hit neutral (or null effectiveness) threshold at value >= 20.
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 20 })),
    ).toBe('hit-heavy');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 38 })),
    ).toBe('hit-heavy');
    expect(mapBattleEventToSfx(makeEvent('hit', { effectiveness: null, value: 20 }))).toBe(
      'hit-heavy',
    );

    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 19.99 })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 19 })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: 0 })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: -10 })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: null })),
    ).toBe('hit-light');
    expect(mapBattleEventToSfx(makeEvent('hit', { effectiveness: null, value: null }))).toBe(
      'hit-light',
    );
    expect(
      mapBattleEventToSfx(makeEvent('hit', { effectiveness: 'neutral', value: Number.NaN })),
    ).toBe('hit-light');
    expect(
      mapBattleEventToSfx(
        makeEvent('hit', { effectiveness: 'neutral', value: Number.POSITIVE_INFINITY }),
      ),
    ).toBe('hit-light');
  });

  it('playBattleEvent forwards element bias to the mapped cue and returns false without spawning nodes for silent miss events', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const nodesBeforeMiss = mockCtx.allNodes.length;
    expect(audio.playBattleEvent(makeEvent('miss'))).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesBeforeMiss);

    const defaultFilterIdx = mockCtx.biquadFilters.length;
    expect(
      audio.playBattleEvent(makeEvent('hit', { effectiveness: 'neutral', value: 25 })),
    ).toBe(true);
    const defaultLp = requireDefined(mockCtx.biquadFilters[defaultFilterIdx], 'default hit-heavy lp');
    expect(defaultLp.frequency.evaluateAt(1.0)).toBeCloseTo(650, 4);

    const fireFilterIdx = mockCtx.biquadFilters.length;
    expect(
      audio.playBattleEvent(makeEvent('hit', { effectiveness: 'neutral', value: 25 }), 'fire'),
    ).toBe(true);
    const fireLp = requireDefined(mockCtx.biquadFilters[fireFilterIdx], 'fire hit-heavy lp');
    expect(fireLp.frequency.evaluateAt(1.0)).toBeCloseTo(650 * 1.07, 4);
    expect(fireLp.frequency.evaluateAt(1.0)).toBeGreaterThan(defaultLp.frequency.evaluateAt(1.0));

    audio.dispose();
  });

  it.each(ALL_SFX_CUES)(
    'synthesizes cue "%s" with valid routing, finite timings/frequencies, and leak-free onended cleanup',
    (cue) => {
      const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 4.0 });
      const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
      expect(audio.unlock()).toBe(true);

      const bus = mockCtx.getBusNodes();
      const baseNodes = mockCtx.allNodes.length;
      const baseOscs = mockCtx.oscillators.length;
      const baseBufs = mockCtx.bufferSources.length;
      const baseFilters = mockCtx.biquadFilters.length;
      const baseGains = mockCtx.gains.length;

      expect(audio.playCue(cue)).toBe(true);

      const newNodes = mockCtx.allNodes.slice(baseNodes);
      const newOscs = mockCtx.oscillators.slice(baseOscs);
      const newBufs = mockCtx.bufferSources.slice(baseBufs);
      const newFilters = mockCtx.biquadFilters.slice(baseFilters);
      const newGains = mockCtx.gains.slice(baseGains);
      const newSources: MockScheduledSource[] = [...newOscs, ...newBufs];

      expect(newSources.length).toBeGreaterThan(0);
      expect(newGains.length).toBeGreaterThan(0);

      // Every single source must reach sfxGain and zero cue nodes may bypass into master/ambience/compressor/destination.
      assertAllSourcesRouteToBus(newSources, newNodes, bus.sfxGain, [
        bus.ambienceGain,
        bus.masterGain,
        bus.compressor,
        mockCtx.destination,
      ]);

      // Verify every oscillator has valid start/stop and positive finite frequencies.
      for (const osc of newOscs) {
        expect(osc.started).toBe(true);
        const startTime = requireDefined(osc.startTime, `${cue} osc.startTime`);
        const stopTime = requireDefined(osc.stopTime, `${cue} osc.stopTime`);
        expect(startTime).toBeGreaterThanOrEqual(4.0);
        expect(stopTime).toBeGreaterThan(startTime);
        assertFiniteParamSchedule(osc.frequency, { strictlyPositive: true });
      }

      // Verify every buffer source has valid buffer, start offset, and finite duration within bounds.
      for (const src of newBufs) {
        expect(src.started).toBe(true);
        const buffer = requireDefined(src.buffer, `${cue} src.buffer`);
        const startTime = requireDefined(src.startTime, `${cue} src.startTime`);
        const startOffset = requireDefined(src.startOffset, `${cue} src.startOffset`);
        const startDuration = requireDefined(src.startDuration, `${cue} src.startDuration`);
        expect(startTime).toBeGreaterThanOrEqual(4.0);
        expect(startOffset).toBeGreaterThanOrEqual(0);
        expect(startDuration).toBeGreaterThan(0);
        expect(startOffset + startDuration).toBeLessThanOrEqual(buffer.duration);
      }

      // Verify every filter & gain param schedule is finite and valid.
      for (const filter of newFilters) {
        assertFiniteParamSchedule(filter.frequency, { strictlyPositive: true });
        assertFiniteParamSchedule(filter.Q, { strictlyPositive: true });
      }
      for (const gain of newGains) {
        assertFiniteParamSchedule(gain.gain, { nonNegative: true });
      }

      // Trigger onended for every source in the cue and assert zero leaked voice nodes.
      for (const src of newSources) {
        expect(src.onended).not.toBeNull();
        src.triggerEnded();
      }

      for (const src of newSources) {
        expect(src.onended).toBeNull();
        expect(src.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(src.activeConnections.size).toBe(0);
      }
      for (const node of newNodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      // Persistent bus nodes must remain intact and connected.
      expect(bus.sfxGain.activeConnections.has(bus.masterGain)).toBe(true);
      expect(bus.ambienceGain.activeConnections.has(bus.masterGain)).toBe(true);
      expect(bus.masterGain.activeConnections.has(bus.compressor)).toBe(true);
      expect(bus.compressor.activeConnections.has(mockCtx.destination)).toBe(true);

      audio.dispose();
    },
  );

  it('verifies ui-click variants & cleanup, WuXing biases & hard caps across element cues, recipe pitches, and overlapping ambience ducking', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. ui-click default & focus (1 oscillator, D4 ±3%) vs confirm (2 oscillators: D4 then A4 +35ms, full cleanup)
    expect(audio.playCue('ui-click', { variant: 'focus' })).toBe(true);
    expect(mockCtx.oscillators).toHaveLength(1);
    const focusOsc = requireDefined(mockCtx.oscillators[0], 'focusOsc');
    expect(focusOsc.frequency.evaluateAt(1.0)).toBeGreaterThanOrEqual(PENTATONIC_D_HZ.D4 * 0.97);
    expect(focusOsc.frequency.evaluateAt(1.0)).toBeLessThanOrEqual(PENTATONIC_D_HZ.D4 * 1.03);

    mockCtx.advanceTime(0.1);
    const confirmNodeStart = mockCtx.allNodes.length;
    const confirmOscStart = mockCtx.oscillators.length;
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    const confirmNodes = mockCtx.allNodes.slice(confirmNodeStart);
    const confirmOscs = mockCtx.oscillators.slice(confirmOscStart);
    expect(confirmOscs).toHaveLength(2);
    const confirmFirst = requireDefined(confirmOscs[0], 'confirmFirst');
    const confirmSecond = requireDefined(confirmOscs[1], 'confirmSecond');
    const confirmFirstStart = requireDefined(confirmFirst.startTime, 'confirmFirst.startTime');
    const confirmSecondStart = requireDefined(confirmSecond.startTime, 'confirmSecond.startTime');
    expect(confirmSecondStart - confirmFirstStart).toBeCloseTo(0.035, 6);
    expect(confirmSecond.frequency.evaluateAt(confirmSecondStart)).toBeGreaterThanOrEqual(
      PENTATONIC_D_HZ.A4 * 0.97,
    );
    expect(confirmSecond.frequency.evaluateAt(confirmSecondStart)).toBeLessThanOrEqual(
      PENTATONIC_D_HZ.A4 * 1.03,
    );
    // Partial onended disconnects only the finished source; final onended cleans up every confirm node.
    confirmFirst.triggerEnded();
    expect(confirmFirst.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(confirmSecond.disconnectCount).toBe(0);
    confirmSecond.triggerEnded();
    for (const node of confirmNodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 2. WuXing element filter biases across all 5 elements on hit-heavy
    const heavyFilterByElement = new Map<ElementId, number>();
    for (const element of ALL_ELEMENTS) {
      const filterStart = mockCtx.biquadFilters.length;
      expect(audio.playCue('hit-heavy', { element })).toBe(true);
      const lp = requireDefined(mockCtx.biquadFilters[filterStart], `hit-heavy lp (${element})`);
      heavyFilterByElement.set(element, lp.frequency.evaluateAt(mockCtx.currentTime));
    }
    expect(requireDefined(heavyFilterByElement.get('metal'), 'metal')).toBeGreaterThan(
      requireDefined(heavyFilterByElement.get('fire'), 'fire'),
    );
    expect(requireDefined(heavyFilterByElement.get('fire'), 'fire')).toBeGreaterThan(
      requireDefined(heavyFilterByElement.get('wood'), 'wood'),
    );
    expect(requireDefined(heavyFilterByElement.get('wood'), 'wood')).toBeGreaterThan(
      requireDefined(heavyFilterByElement.get('water'), 'water'),
    );
    expect(requireDefined(heavyFilterByElement.get('water'), 'water')).toBeGreaterThan(
      requireDefined(heavyFilterByElement.get('earth'), 'earth'),
    );

    // Hard lowpass caps remain enforced for brightest ('metal' = 1.1x) while darkest ('earth' = 0.89x) shifts below cap.
    const weakMetalIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('weakness-add', { element: 'metal' })).toBe(true);
    const weakMetalLp = requireDefined(mockCtx.biquadFilters[weakMetalIdx], 'weakness-add metal lp');
    const weakEarthIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('weakness-add', { element: 'earth' })).toBe(true);
    const weakEarthLp = requireDefined(mockCtx.biquadFilters[weakEarthIdx], 'weakness-add earth lp');
    expect(weakMetalLp.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(700, 4);
    expect(weakEarthLp.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(700 * 0.89, 4);

    const critMetalIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(true);
    const critMetalChimeLp = requireDefined(
      mockCtx.biquadFilters[critMetalIdx + 1],
      'hit-crit metal chimeLp',
    );
    const critEarthIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('hit-crit', { element: 'earth' })).toBe(true);
    const critEarthChimeLp = requireDefined(
      mockCtx.biquadFilters[critEarthIdx + 1],
      'hit-crit earth chimeLp',
    );
    expect(critMetalChimeLp.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(1800, 4);
    expect(critEarthChimeLp.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(1800 * 0.89, 4);

    // hit-light element bias on both lowpass and bandpass filters
    const lightMetalFilterIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('hit-light', { element: 'metal' })).toBe(true);
    const lightMetalLp = requireDefined(mockCtx.biquadFilters[lightMetalFilterIdx], 'hit-light metal lp');
    const lightMetalBp = requireDefined(mockCtx.biquadFilters[lightMetalFilterIdx + 1], 'hit-light metal bp');
    mockCtx.advanceTime(0.06);
    const lightEarthFilterIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('hit-light', { element: 'earth' })).toBe(true);
    const lightEarthLp = requireDefined(mockCtx.biquadFilters[lightEarthFilterIdx], 'hit-light earth lp');
    const lightEarthBp = requireDefined(mockCtx.biquadFilters[lightEarthFilterIdx + 1], 'hit-light earth bp');
    expect(lightMetalLp.frequency.evaluateAt(mockCtx.currentTime)).toBeGreaterThan(
      lightEarthLp.frequency.evaluateAt(mockCtx.currentTime),
    );
    expect(lightMetalBp.frequency.evaluateAt(mockCtx.currentTime)).toBeGreaterThan(
      lightEarthBp.frequency.evaluateAt(mockCtx.currentTime),
    );

    // 3. Key procedural recipes: heal (F4->A4), bind-cast (D4+A4), bind-success (D4->G4->A4->D5), bind-fail (dual 480Hz LP tritone)
    const healOscStart = mockCtx.oscillators.length;
    expect(audio.playCue('heal')).toBe(true);
    const healOscs = mockCtx.oscillators.slice(healOscStart);
    expect(healOscs.map((o) => o.frequency.evaluateAt(requireDefined(o.startTime, 'heal start')))).toEqual([
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.A4,
    ]);

    const castOscStart = mockCtx.oscillators.length;
    expect(audio.playCue('bind-cast')).toBe(true);
    const castOscs = mockCtx.oscillators.slice(castOscStart);
    expect(castOscs.map((o) => o.frequency.evaluateAt(mockCtx.currentTime))).toEqual([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.A4,
    ]);

    const successOscStart = mockCtx.oscillators.length;
    const successBufStart = mockCtx.bufferSources.length;
    expect(audio.playCue('bind-success')).toBe(true);
    const successOscs = mockCtx.oscillators.slice(successOscStart);
    const successBufs = mockCtx.bufferSources.slice(successBufStart);
    expect(successOscs).toHaveLength(8);
    expect(successBufs).toHaveLength(4);
    const successFundamentals = [0, 2, 4, 6].map((idx) => {
      const osc = requireDefined(successOscs[idx], `bind-success fund ${idx}`);
      return osc.frequency.evaluateAt(requireDefined(osc.startTime, `bind-success start ${idx}`));
    });
    expect(successFundamentals).toEqual([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.D5,
    ]);

    const failFilterStart = mockCtx.biquadFilters.length;
    const failOscStart = mockCtx.oscillators.length;
    expect(audio.playCue('bind-fail')).toBe(true);
    const failFilters = mockCtx.biquadFilters.slice(failFilterStart);
    expect(failFilters).toHaveLength(2);
    for (const f of failFilters) {
      expect(f.type).toBe('lowpass');
      expect(f.frequency.evaluateAt(mockCtx.currentTime)).toBeLessThanOrEqual(480);
    }
    const failOscs = mockCtx.oscillators.slice(failOscStart);
    expect(failOscs.map((o) => o.frequency.evaluateAt(mockCtx.currentTime))).toEqual([110, 155.56]);

    // 3b. unit-defeat: weighty key-moment toll (G3->D3->A2 muted bronze descent + ducking)
    mockCtx.advanceTime(1.5);
    const defeatOscStart = mockCtx.oscillators.length;
    const defeatFilterStart = mockCtx.biquadFilters.length;
    const defeatGainStart = mockCtx.gains.length;
    expect(audio.playCue('unit-defeat')).toBe(true);
    const defeatFilters = mockCtx.biquadFilters.slice(defeatFilterStart);
    expect(defeatFilters.length).toBeGreaterThanOrEqual(1);
    expect(defeatFilters[0]?.type).toBe('lowpass');
    expect(defeatFilters[0]?.frequency.evaluateAt(mockCtx.currentTime)).toBeLessThanOrEqual(620);
    const defeatOscs = mockCtx.oscillators.slice(defeatOscStart);
    expect(defeatOscs).toHaveLength(3);
    expect(
      defeatOscs.map((o) =>
        o.frequency.evaluateAt(requireDefined(o.startTime, 'unit-defeat start')),
      ),
    ).toEqual([PENTATONIC_D_HZ.G3, PENTATONIC_D_HZ.D3, PENTATONIC_D_HZ.A2]);
    const defeatPeakGain = Math.max(
      ...mockCtx.gains
        .slice(defeatGainStart)
        .flatMap((g) => g.gain.events.map((e) => e.value ?? 0)),
    );

    // Verify dynamic mix hierarchy: routine cues (footstep, hit-light, hit-heavy, unit-swap) stay whisper-quiet,
    // reserving full ceremonial weight exclusively for the three hero accents (bind-success, unit-defeat, boss-gong).
    const measureMaxRampGain = (cue: SfxCueId): number => {
      mockCtx.advanceTime(1.5);
      const startIdx = mockCtx.gains.length;
      expect(audio.playCue(cue)).toBe(true);
      return Math.max(
        ...mockCtx.gains
          .slice(startIdx)
          .flatMap((g) => g.gain.events.map((e) => e.value ?? 0)),
      );
    };

    const footstepPeak = measureMaxRampGain('footstep');
    const uiClickFocusPeak = measureMaxRampGain('ui-click');
    mockCtx.advanceTime(0.1);
    const uiConfirmGainStart = mockCtx.gains.length;
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
    const uiClickConfirmPeak = Math.max(
      ...mockCtx.gains
        .slice(uiConfirmGainStart)
        .flatMap((g) => g.gain.events.map((e) => e.value ?? 0)),
    );
    const routineLightPeak = measureMaxRampGain('hit-light');
    const routineHeavyPeak = measureMaxRampGain('hit-heavy');
    const swapPeak = measureMaxRampGain('unit-swap');
    const bindSuccessPeak = measureMaxRampGain('bind-success');
    const bossGongPeak = measureMaxRampGain('boss-gong');

    expect(footstepPeak).toBeLessThan(0.04);
    expect(uiClickFocusPeak).toBeLessThan(0.07);
    expect(uiClickConfirmPeak).toBeLessThan(0.07);
    expect(routineLightPeak).toBeLessThan(0.05);
    expect(routineHeavyPeak).toBeLessThan(0.06);
    expect(swapPeak).toBeLessThan(0.06);
    expect(bindSuccessPeak).toBeGreaterThan(routineHeavyPeak * 3);
    expect(bindSuccessPeak).toBeGreaterThan(uiClickConfirmPeak * 2.5);
    expect(defeatPeakGain).toBeGreaterThan(routineHeavyPeak * 3.5);
    expect(bossGongPeak).toBeGreaterThan(routineHeavyPeak * 6);

    // 4. shield-break (element bias + hard cap <= 8200Hz + ambience ducking) overlapped mid-duck by boss-gong
    mockCtx.advanceTime(1.5);
    const { ambienceGain } = mockCtx.getBusNodes();
    const shieldMetalFilterIdx = mockCtx.biquadFilters.length;
    const shieldTime = mockCtx.currentTime;
    expect(audio.playCue('shield-break', { element: 'metal' })).toBe(true);
    const shieldMetalSoftCap = requireDefined(
      mockCtx.biquadFilters[shieldMetalFilterIdx + 1],
      'shield-break metal softCap',
    );
    expect(shieldMetalSoftCap.type).toBe('lowpass');
    expect(shieldMetalSoftCap.frequency.evaluateAt(shieldTime)).toBeCloseTo(7200 * 1.1, 4);
    expect(shieldMetalSoftCap.frequency.evaluateAt(shieldTime)).toBeLessThanOrEqual(8200);

    // Advance halfway into shield-break's 200ms duck ramp (+0.1s), then trigger boss-gong:
    // overlapping duck must anchor smoothly at the in-flight gain (0.1875) rather than snapping to 0.25.
    mockCtx.advanceTime(0.1);
    const midDuckGain = ambienceGain.gain.value;
    expect(midDuckGain).toBeCloseTo(AUDIO_GAIN_DEFAULTS.ambience * 0.75, 6);

    const gongTime = mockCtx.currentTime;
    const gongOscStart = mockCtx.oscillators.length;
    const gongFilterStart = mockCtx.biquadFilters.length;
    const duckEventsBeforeGong = ambienceGain.gain.events.length;

    expect(audio.playCue('boss-gong')).toBe(true);
    const gongOscs = mockCtx.oscillators.slice(gongOscStart);
    expect(gongOscs).toHaveLength(5);
    const expectedRatios = [1.0, 1.41, 2.13, 2.91, 3.85];
    for (let i = 0; i < expectedRatios.length; i++) {
      const osc = requireDefined(gongOscs[i], `gong partial ${i}`);
      const ratio = requireDefined(expectedRatios[i], `gong ratio ${i}`);
      expect(osc.frequency.evaluateAt(gongTime)).toBeCloseTo(PENTATONIC_D_HZ.D2 * ratio, 4);
    }

    const gongDuckEvents = ambienceGain.gain.events.slice(duckEventsBeforeGong);
    expect(gongDuckEvents).toEqual([
      { kind: 'cancelAndHoldAtTime', value: null, time: gongTime },
      { kind: 'setValueAtTime', value: midDuckGain, time: gongTime },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience * 0.5, time: gongTime + 0.2 },
      { kind: 'linearRampToValueAtTime', value: AUDIO_GAIN_DEFAULTS.ambience, time: gongTime + 1.0 },
    ]);

    // Reference-counted multi-source voice cleanup: shared gongLp stays connected until final partial ends.
    const gongLp = requireDefined(mockCtx.biquadFilters[gongFilterStart], 'gongLp');
    for (let i = 0; i < gongOscs.length - 1; i++) {
      requireDefined(gongOscs[i], `gongOsc ${i}`).triggerEnded();
      expect(gongLp.disconnectCount).toBe(0);
    }
    requireDefined(gongOscs[gongOscs.length - 1], 'last gongOsc').triggerEnded();
    expect(gongLp.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(gongLp.activeConnections.size).toBe(0);

    // Confirm earth element lowers shield-break softCap relative to metal.
    const shieldEarthFilterIdx = mockCtx.biquadFilters.length;
    expect(audio.playCue('shield-break', { element: 'earth' })).toBe(true);
    const shieldEarthSoftCap = requireDefined(
      mockCtx.biquadFilters[shieldEarthFilterIdx + 1],
      'shield-break earth softCap',
    );
    expect(shieldEarthSoftCap.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(7200 * 0.89, 4);
    expect(shieldMetalSoftCap.frequency.evaluateAt(shieldTime)).toBeGreaterThan(
      shieldEarthSoftCap.frequency.evaluateAt(mockCtx.currentTime),
    );

    audio.dispose();
  });

  it('returns false cleanly on transient cue synthesis error without polluting the throttle timestamp', () => {
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    mockCtx.failNextOscillatorCalls = 1;
    expect(audio.playCue('ui-click')).toBe(false);

    // Immediate retry at identical timestamp succeeds because the failed attempt did not record throttle time.
    expect(audio.playCue('ui-click')).toBe(true);

    audio.dispose();
  });
});

describe('4. 45ms rapid-cue throttling', () => {
  it('throttles footstep, hit-light, and ui-click within <45ms, reopens at >= 45ms/0.05s, and handles wall-clock fallback and abnormal currentTime safely', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 10.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const throttledCues: readonly SfxCueId[] = ['footstep', 'hit-light', 'ui-click'];

    // First call for each distinct throttled cue succeeds independently at the same timestamp.
    for (const cue of throttledCues) {
      expect(audio.playCue(cue)).toBe(true);
    }

    // Immediate back-to-back call at identical timestamp (0ms elapsed) is throttled and creates no nodes.
    const nodesAfterFirstWave = mockCtx.allNodes.length;
    for (const cue of throttledCues) {
      expect(audio.playCue(cue)).toBe(false);
    }
    expect(mockCtx.allNodes.length).toBe(nodesAfterFirstWave);

    // Still throttled at 44ms (< 45ms).
    mockCtx.advanceTime(0.044);
    for (const cue of throttledCues) {
      expect(audio.playCue(cue)).toBe(false);
    }
    expect(mockCtx.allNodes.length).toBe(nodesAfterFirstWave);

    // Once currentTime advances >= 0.05s from the first wave (total +0.05s), every throttled cue succeeds again.
    mockCtx.advanceTime(0.006);
    for (const cue of throttledCues) {
      expect(audio.playCue(cue)).toBe(true);
    }
    expect(mockCtx.allNodes.length).toBeGreaterThan(nodesAfterFirstWave);

    // Exact 45ms boundary check: 44ms blocked, 45ms allowed.
    expect(audio.playCue('footstep')).toBe(false);
    mockCtx.advanceTime(0.044);
    expect(audio.playCue('footstep')).toBe(false);
    mockCtx.advanceTime(0.001);
    expect(audio.playCue('footstep')).toBe(true);

    // Wall-clock fallback when AudioContext.currentTime stays frozen between rapid calls.
    expect(audio.playCue('ui-click')).toBe(true);
    expect(audio.playCue('ui-click')).toBe(false);
    vi.advanceTimersByTime(44);
    expect(audio.playCue('ui-click')).toBe(false);
    vi.advanceTimersByTime(6);
    expect(audio.playCue('ui-click')).toBe(true);

    // Backwards AudioContext.currentTime jump does not permanently lock out throttled cues.
    mockCtx.currentTime = 2.0;
    expect(audio.playCue('hit-light')).toBe(true);

    // Negative and NaN currentTime values fall back safely to 0 without throwing RangeError.
    mockCtx.currentTime = -5;
    expect(audio.playCue('footstep')).toBe(true);
    mockCtx.currentTime = Number.NaN;
    expect(audio.playCue('heal')).toBe(true);

    audio.dispose();
  });

  it('never throttles non-throttled cues back-to-back at the same timestamp', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 5.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const nonThrottledCues: readonly SfxCueId[] = [
      'hit-heavy',
      'hit-crit',
      'shield-break',
      'weakness-add',
      'heal',
      'unit-swap',
      'unit-defeat',
      'bind-cast',
      'bind-success',
      'bind-fail',
      'boss-gong',
    ];

    for (const cue of nonThrottledCues) {
      const beforeFirst = mockCtx.allNodes.length;
      expect(audio.playCue(cue)).toBe(true);
      const afterFirst = mockCtx.allNodes.length;
      expect(afterFirst).toBeGreaterThan(beforeFirst);

      // Immediate second invocation at the exact same currentTime and wall clock must succeed.
      expect(audio.playCue(cue)).toBe(true);
      expect(mockCtx.allNodes.length).toBeGreaterThan(afterFirst);
    }

    audio.dispose();
  });
});

describe('5. Pentatonic tables and nocturnal ambience', () => {
  it('exposes frozen, strictly positive, ascending PENTATONIC_D_HZ and PENTATONIC_A_HZ tables aligned to A4 = 440Hz', () => {
    expect(Object.isFrozen(PENTATONIC_D_HZ)).toBe(true);
    expect(Object.isFrozen(PENTATONIC_A_HZ)).toBe(true);

    const dExpectedSemitones: readonly (readonly [keyof typeof PENTATONIC_D_HZ, number])[] = [
      ['D2', -31],
      ['A2', -24],
      ['D3', -19],
      ['F3', -16],
      ['G3', -14],
      ['A3', -12],
      ['C4', -9],
      ['D4', -7],
      ['F4', -4],
      ['G4', -2],
      ['A4', 0],
      ['C5', 3],
      ['D5', 5],
    ];

    const aExpectedSemitones: readonly (readonly [keyof typeof PENTATONIC_A_HZ, number])[] = [
      ['A3', -12],
      ['C4', -9],
      ['D4', -7],
      ['E4', -5],
      ['G4', -2],
      ['A4', 0],
      ['C5', 3],
      ['E5', 7],
    ];

    expect(Object.keys(PENTATONIC_D_HZ)).toEqual(dExpectedSemitones.map(([note]) => note));
    expect(Object.keys(PENTATONIC_A_HZ)).toEqual(aExpectedSemitones.map(([note]) => note));
    expect(PENTATONIC_D_HZ.A4).toBe(440.0);
    expect(PENTATONIC_A_HZ.A4).toBe(440.0);

    let prevD = 0;
    for (const [note, semitoneOffset] of dExpectedSemitones) {
      const hz = PENTATONIC_D_HZ[note];
      const equalTempHz = 440 * Math.pow(2, semitoneOffset / 12);
      expect(Number.isFinite(hz)).toBe(true);
      expect(hz).toBeGreaterThan(prevD);
      expect(Math.abs(hz - equalTempHz)).toBeLessThan(0.01);
      prevD = hz;
    }

    let prevA = 0;
    for (const [note, semitoneOffset] of aExpectedSemitones) {
      const hz = PENTATONIC_A_HZ[note];
      const equalTempHz = 440 * Math.pow(2, semitoneOffset / 12);
      expect(Number.isFinite(hz)).toBe(true);
      expect(hz).toBeGreaterThan(prevA);
      expect(Math.abs(hz - equalTempHz)).toBeLessThan(0.01);
      prevA = hz;
    }
  });

  it('generates a DC-balanced, amplitude-bounded pink-noise buffer and runs looping breeze + LFO + guqin harmonics with clean mode switching and stop', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const bus = mockCtx.getBusNodes();
    const { ambienceGain } = bus;
    const nodeCountBeforeAmbience = mockCtx.allNodes.length;

    expect(audio.startAmbience('normal')).toBe(true);
    expect(audio.isAmbienceRunning()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    // Bed architecture: 1 looping pink-noise source -> bandpass(300Hz, Q=1.4) -> bedGain -> ambienceGain,
    // modulated by 1/14 Hz sine LFO -> lfoGain(120) -> filter.frequency.
    expect(mockCtx.bufferSources).toHaveLength(1);
    expect(mockCtx.oscillators).toHaveLength(1);
    expect(mockCtx.biquadFilters).toHaveLength(1);

    const noiseSource = requireDefined(mockCtx.bufferSources[0], 'ambience noiseSource');
    const lfo = requireDefined(mockCtx.oscillators[0], 'ambience lfo');
    const bedFilter = requireDefined(mockCtx.biquadFilters[0], 'ambience filter');
    const bedGains = mockCtx.gains.slice(3);
    expect(bedGains).toHaveLength(2);
    const lfoGain = requireDefined(
      bedGains.find((g) => g.activeConnections.has(bedFilter.frequency)),
      'lfoGain',
    );
    const bedGain = requireDefined(
      bedGains.find((g) => g.activeConnections.has(ambienceGain)),
      'bedGain',
    );

    expect(noiseSource.loop).toBe(true);
    expect(noiseSource.started).toBe(true);
    expect(noiseSource.activeConnections.has(bedFilter)).toBe(true);
    expect(bedFilter.type).toBe('bandpass');
    expect(bedFilter.Q.value).toBeCloseTo(1.4, 6);
    expect(bedFilter.frequency.evaluateAt(2.0)).toBe(300);
    expect(bedFilter.activeConnections.has(bedGain)).toBe(true);

    expect(lfo.type).toBe('sine');
    expect(lfo.started).toBe(true);
    expect(lfo.frequency.evaluateAt(2.0)).toBeCloseTo(1 / 14, 8);
    expect(lfo.activeConnections.has(lfoGain)).toBe(true);
    expect(lfoGain.gain.evaluateAt(2.0)).toBe(120);

    // Verify pink-noise buffer DC mean and bounded peak amplitude directly from the ambience buffer.
    const pinkBuffer = requireDefined(noiseSource.buffer, 'pinkNoiseBuffer');
    expect(pinkBuffer.length).toBe(Math.round(mockCtx.sampleRate * 4.0));
    const samples = pinkBuffer.getChannelData(0);
    let sum = 0;
    let peak = 0;
    let nonFiniteCount = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i] ?? 0;
      if (!Number.isFinite(s)) {
        nonFiniteCount += 1;
      }
      sum += s;
      const abs = Math.abs(s);
      if (abs > peak) {
        peak = abs;
      }
    }
    expect(nonFiniteCount).toBe(0);
    const mean = sum / samples.length;
    expect(Math.abs(mean)).toBeLessThan(0.01);
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(0.91);

    // Advance normal-mode guqin harmonics and verify pitch pool (D minor pentatonic upper register),
    // routing into ambienceGain, 6-14s cadence, and leak-free node cleanup on onended.
    const normalPool = new Set<number>([
      PENTATONIC_D_HZ.A3,
      PENTATONIC_D_HZ.C4,
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.C5,
      PENTATONIC_D_HZ.D5,
    ]);
    const normalNotes: number[] = [];

    for (let i = 0; i < 6; i++) {
      const wallBefore = Date.now();
      const oscBefore = mockCtx.oscillators.length;
      const nodesBefore = mockCtx.allNodes.length;
      vi.advanceTimersToNextTimer();
      const elapsedMs = Date.now() - wallBefore;
      expect(elapsedMs).toBeGreaterThanOrEqual(6000);
      expect(elapsedMs).toBeLessThanOrEqual(14000);

      const spawnedOscs = mockCtx.oscillators.slice(oscBefore);
      const spawnedNodes = mockCtx.allNodes.slice(nodesBefore);
      expect(spawnedOscs).toHaveLength(2);
      assertAllSourcesRouteToBus(spawnedOscs, spawnedNodes, ambienceGain, [
        bus.sfxGain,
        bus.masterGain,
        bus.compressor,
        mockCtx.destination,
      ]);

      const fund = requireDefined(spawnedOscs[0], 'normal guqin fund');
      const harm = requireDefined(spawnedOscs[1], 'normal guqin harm');
      const noteHz = fund.frequency.evaluateAt(mockCtx.currentTime);
      expect(normalPool.has(noteHz)).toBe(true);
      expect(harm.frequency.evaluateAt(mockCtx.currentTime)).toBeCloseTo(noteHz * 2, 4);
      normalNotes.push(noteHz);

      // End harmonic voices cleanly on cycles 0..4 and confirm ALL nodes (including LP filter & gains) disconnect.
      if (i < 5) {
        fund.triggerEnded();
        harm.triggerEnded();
        for (const node of spawnedNodes) {
          expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
          expect(node.activeConnections.size).toBe(0);
        }
      }
      mockCtx.advanceTime(2.0);
    }

    // No two consecutive guqin harmonics repeat the exact same frequency.
    for (let i = 1; i < normalNotes.length; i++) {
      expect(normalNotes[i]).not.toBe(normalNotes[i - 1]);
    }

    // Switching to 'boss' mode updates scale without duplicating the looping noise bed or LFO.
    const bedBufCountBeforeSwitch = mockCtx.bufferSources.length;
    const oscCountBeforeSwitch = mockCtx.oscillators.length;
    expect(audio.startAmbience('boss')).toBe(true);
    expect(mockCtx.bufferSources.length).toBe(bedBufCountBeforeSwitch);
    expect(mockCtx.oscillators.length).toBe(oscCountBeforeSwitch);

    const bossPool = new Set<number>(Object.values(PENTATONIC_A_HZ));
    const bossNotes: number[] = [];
    for (let i = 0; i < 24; i++) {
      const oscBefore = mockCtx.oscillators.length;
      vi.advanceTimersToNextTimer();
      const spawnedOscs = mockCtx.oscillators.slice(oscBefore);
      expect(spawnedOscs).toHaveLength(2);
      const fund = requireDefined(spawnedOscs[0], 'boss guqin fund');
      const harm = requireDefined(spawnedOscs[1], 'boss guqin harm');
      const noteHz = fund.frequency.evaluateAt(mockCtx.currentTime);
      expect(bossPool.has(noteHz)).toBe(true);
      // Normal-only pitches (F4, D5) never appear in boss mode.
      expect(noteHz).not.toBe(PENTATONIC_D_HZ.F4);
      expect(noteHz).not.toBe(PENTATONIC_D_HZ.D5);
      bossNotes.push(noteHz);

      // Keep the final 2 boss harmonics active so stopAmbience() tears down live voices.
      if (i < 22) {
        fund.triggerEnded();
        harm.triggerEnded();
      }
      mockCtx.advanceTime(2.0);
    }

    for (let i = 1; i < bossNotes.length; i++) {
      expect(bossNotes[i]).not.toBe(bossNotes[i - 1]);
    }
    expect(
      bossNotes.some((hz) => hz === PENTATONIC_A_HZ.E4 || hz === PENTATONIC_A_HZ.E5),
    ).toBe(true);

    // Muting skips spawning new guqin harmonics while keeping the ambience bed/timer intact.
    audio.setMuted(true);
    const oscCountWhileMuted = mockCtx.oscillators.length;
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscCountWhileMuted);
    audio.setMuted(false);

    // Track active un-ended guqin oscillators and their stop counts before stopAmbience().
    const activeGuqinOscs = mockCtx.oscillators.slice(1).filter((o) => !o.ended);
    expect(activeGuqinOscs.length).toBeGreaterThan(0);
    const stopCountsBeforeStop = new Map<MockOscillatorNode, number>(
      activeGuqinOscs.map((o) => [o, o.stopCallCount]),
    );

    audio.stopAmbience();
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // All 5 bed nodes are stopped and disconnected cleanly.
    expect(noiseSource.stopCallCount).toBeGreaterThanOrEqual(1);
    expect(lfo.stopCallCount).toBeGreaterThanOrEqual(1);
    for (const node of [noiseSource, lfo, lfoGain, bedFilter, bedGain]) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // Active guqin voices were actively stopped AND every ambience-spawned node (including filters/gains) was disconnected.
    for (const osc of activeGuqinOscs) {
      expect(osc.stopCallCount).toBeGreaterThan(stopCountsBeforeStop.get(osc) ?? 0);
      expect(osc.onended).toBeNull();
    }
    for (const node of mockCtx.allNodes.slice(nodeCountBeforeAmbience)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // Advancing time well past max guqin interval spawns zero new nodes.
    const nodesAfterStop = mockCtx.allNodes.length;
    vi.advanceTimersByTime(60_000);
    expect(mockCtx.allNodes.length).toBe(nodesAfterStop);

    // Ambience can be restarted cleanly after stopAmbience() and torn down again.
    expect(audio.startAmbience('boss')).toBe(true);
    expect(audio.isAmbienceRunning()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    audio.stopAmbience();
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    audio.dispose();
  });

  it('pauses guqin harmonics on interrupted/background-suspended states, recovers from single harmonic failure, cleans up on start failure, and auto-stops on external close', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    // 1. Mid-start failure cleans up partial bed nodes and returns false.
    const nodesBeforeFailedStart = mockCtx.allNodes.length;
    mockCtx.failNextFilterCalls = 1;
    expect(audio.startAmbience('normal')).toBe(false);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    for (const node of mockCtx.allNodes.slice(nodesBeforeFailedStart)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 2. Normal start succeeds and observes 'running'.
    expect(audio.startAmbience('normal')).toBe(true);
    expect(audio.isAmbienceRunning()).toBe(true);

    // 3. 'interrupted' (iOS backgrounding) pauses guqin spawning while keeping timer alive.
    mockCtx.state = 'interrupted';
    const oscBeforeInterrupted = mockCtx.oscillators.length;
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscBeforeInterrupted);
    expect(vi.getTimerCount()).toBe(1);

    // 4. Returning to 'suspended' after having observed 'running' also pauses guqin spawning.
    mockCtx.state = 'suspended';
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscBeforeInterrupted);
    expect(vi.getTimerCount()).toBe(1);

    // 5. Returning to 'running' resumes guqin spawning.
    mockCtx.state = 'running';
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscBeforeInterrupted + 2);

    // 6. Mid-voice failure in guqin harmonic (2nd osc throws) rolls back 1st started osc + LP cleanly without killing loop.
    const nodesBeforeMidGuqin = mockCtx.allNodes.length;
    const oscBeforeMidGuqin = mockCtx.oscillators.length;
    mockCtx.failOscillatorAfter = 1;
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscBeforeMidGuqin + 1);
    const leakedGuqinOsc = requireDefined(mockCtx.oscillators[oscBeforeMidGuqin], '1st guqin osc');
    expect(leakedGuqinOsc.stopCallCount).toBeGreaterThanOrEqual(2); // initial scheduled stop + rollback stop
    for (const node of mockCtx.allNodes.slice(nodesBeforeMidGuqin)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersToNextTimer();
    expect(mockCtx.oscillators.length).toBe(oscBeforeMidGuqin + 3);

    // 7. If AudioContext closes externally while timer is pending, the callback auto-stops ambience and stops rescheduling.
    const bedSource = requireDefined(mockCtx.bufferSources.at(-1), 'active ambience bed source');
    mockCtx.state = 'closed';
    vi.advanceTimersToNextTimer();
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(bedSource.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(bedSource.activeConnections.size).toBe(0);

    audio.dispose();
  });

  it('rolls back partial nodes/sources on mid-voice SFX faults without ducking ambience, and caps queued harmonics when suspended', () => {
    vi.useFakeTimers();
    const mockCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 2.0 });
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const bus = mockCtx.getBusNodes();

    // 1. Mid-voice fault on ui-click('confirm') (2nd osc throws): 1st osc stopped & all nodes disconnected.
    const nodesBeforeConfirm = mockCtx.allNodes.length;
    const oscBeforeConfirm = mockCtx.oscillators.length;
    mockCtx.failOscillatorAfter = 1;
    expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(false);
    expect(mockCtx.oscillators.length).toBe(oscBeforeConfirm + 1);
    const rolledBackClick = requireDefined(mockCtx.oscillators[oscBeforeConfirm], 'rolled back click osc');
    expect(rolledBackClick.stopCallCount).toBeGreaterThanOrEqual(2);
    for (const node of mockCtx.allNodes.slice(nodesBeforeConfirm)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 2. Mid-voice fault on hit-crit (chime osc throws after heavy drum starts): entire atomic voice rolls back.
    const nodesBeforeCrit = mockCtx.allNodes.length;
    const srcBeforeCrit = mockCtx.bufferSources.length;
    mockCtx.failOscillatorAfter = 1;
    expect(audio.playCue('hit-crit', { element: 'metal' })).toBe(false);
    expect(mockCtx.bufferSources.length).toBe(srcBeforeCrit + 1);
    const rolledBackNoise = requireDefined(mockCtx.bufferSources[srcBeforeCrit], 'rolled back crit noise');
    expect(rolledBackNoise.stopCallCount).toBeGreaterThanOrEqual(1);
    for (const node of mockCtx.allNodes.slice(nodesBeforeCrit)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // 3. Mid-voice fault on shield-break (2nd chime osc throws): rolls back cleanly AND does NOT duck ambience.
    const duckEventsBefore = bus.ambienceGain.gain.events.length;
    const nodesBeforeBreak = mockCtx.allNodes.length;
    mockCtx.failOscillatorAfter = 1;
    expect(audio.playCue('shield-break', { element: 'water' })).toBe(false);
    expect(bus.ambienceGain.gain.events.length).toBe(duckEventsBefore);
    for (const node of mockCtx.allNodes.slice(nodesBeforeBreak)) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    audio.dispose();

    // 4. Never-running suspended context anti-pileup cap: at most 1 guqin voice queued across multiple timer ticks.
    const pendingCtx = new MockAudioContext({
      initialState: 'suspended',
      resumeBehavior: 'pending',
    });
    const pendingAudio = new NightcodexAudio({ createContext: () => pendingCtx.asAudioContext() });
    expect(pendingAudio.unlock()).toBe(true);
    expect(pendingAudio.startAmbience('normal')).toBe(true);
    const oscAfterBed = pendingCtx.oscillators.length;
    vi.advanceTimersToNextTimer();
    expect(pendingCtx.oscillators.length).toBe(oscAfterBed + 2);
    // Subsequent ticks while still suspended and first harmonic still queued must NOT pile up more voices.
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    expect(pendingCtx.oscillators.length).toBe(oscAfterBed + 2);
    pendingAudio.dispose();
  });
});

describe('6. Clean disposal and lifecycle teardown', () => {
  it('stops ambience, stops and disconnects active voices and bus nodes, closes AudioContext, and permanently disables playback', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const mockCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 1.0,
      closeBehavior: 'reject',
    });
    const createContext = vi.fn(() => mockCtx.asAudioContext());
    const audio = new NightcodexAudio({ createContext });

    expect(audio.unlock()).toBe(true);
    const bus = mockCtx.getBusNodes();

    // Start ambience, let one guqin harmonic start (kept active), and trigger active multi-source SFX cues.
    expect(audio.startAmbience('normal')).toBe(true);
    vi.advanceTimersToNextTimer();
    expect(audio.playCue('boss-gong')).toBe(true);
    expect(audio.playCue('hit-heavy')).toBe(true);

    const activeSourcesBeforeDispose: MockScheduledSource[] = [
      ...mockCtx.oscillators,
      ...mockCtx.bufferSources,
    ];
    const stopCountsBeforeDispose = new Map<MockScheduledSource, number>(
      activeSourcesBeforeDispose.map((src) => [src, src.stopCallCount]),
    );

    expect(vi.getTimerCount()).toBe(1);
    audio.dispose();

    expect(audio.isUnlocked()).toBe(false);
    expect(audio.isAmbienceRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(mockCtx.closeCallCount).toBe(1);
    expect(mockCtx.state).toBe('closed');

    // Every active source (ambience bed, guqin harmonic, and SFX voices) was stopped and disconnected.
    for (const src of activeSourcesBeforeDispose) {
      const prevStops = stopCountsBeforeDispose.get(src) ?? 0;
      expect(src.stopCallCount).toBeGreaterThan(prevStops);
      expect(src.onended).toBeNull();
      expect(src.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(src.activeConnections.size).toBe(0);
    }

    // Every persistent bus node and ephemeral node is disconnected with zero remaining edges.
    for (const node of [bus.sfxGain, bus.ambienceGain, bus.masterGain, bus.compressor]) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }
    for (const node of mockCtx.allNodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    // Advancing timers spawns nothing after disposal.
    const nodesAfterDispose = mockCtx.allNodes.length;
    vi.advanceTimersByTime(60_000);
    expect(mockCtx.allNodes.length).toBe(nodesAfterDispose);

    // Subsequent unlock/playCue/playBattleEvent/startAmbience all return false and never recreate a context.
    expect(audio.unlock()).toBe(false);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(audio.playCue('ui-click')).toBe(false);
    expect(audio.playBattleEvent(makeEvent('crit', { value: 40 }))).toBe(false);
    expect(audio.startAmbience('normal')).toBe(false);
    expect(audio.startAmbience('boss')).toBe(false);
    expect(mockCtx.allNodes.length).toBe(nodesAfterDispose);

    // Repeated dispose() is a clean idempotent no-op.
    expect(() => audio.dispose()).not.toThrow();
    expect(mockCtx.closeCallCount).toBe(1);
  });

  it('survives synchronous close/stop/disconnect errors during dispose and blocks playback if AudioContext closes externally', () => {
    const throwingCtx = new MockAudioContext({
      initialState: 'running',
      initialTimeSec: 1.0,
      closeBehavior: 'throw',
    });
    const throwingAudio = new NightcodexAudio({
      createContext: () => throwingCtx.asAudioContext(),
    });
    expect(throwingAudio.unlock()).toBe(true);
    expect(throwingAudio.playCue('heal')).toBe(true);
    const osc = requireDefined(throwingCtx.oscillators[0], 'heal osc');
    osc.throwOnStop = true;
    osc.throwOnDisconnect = true;

    expect(() => throwingAudio.dispose()).not.toThrow();
    expect(throwingAudio.isUnlocked()).toBe(false);
    expect(throwingAudio.playCue('ui-click')).toBe(false);
    expect(throwingAudio.unlock()).toBe(false);

    const externalCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const externalAudio = new NightcodexAudio({
      createContext: () => externalCtx.asAudioContext(),
    });
    expect(externalAudio.unlock()).toBe(true);
    expect(externalAudio.isUnlocked()).toBe(true);

    externalCtx.state = 'closed';
    expect(externalAudio.isUnlocked()).toBe(false);
    expect(externalAudio.playCue('ui-click')).toBe(false);
    expect(externalAudio.startAmbience('normal')).toBe(false);
    expect(externalAudio.unlock()).toBe(false);

    externalAudio.dispose();
  });

  it('prevents voice pileup/audio blast when AudioContext remains suspended/interrupted and caps active polyphony', () => {
    // 1. Suspended pending-resume context must NOT schedule queued voices on frozen currentTime
    const pendingCtx = new MockAudioContext({
      initialState: 'suspended',
      initialTimeSec: 1.0,
      resumeBehavior: 'pending',
    });
    const pendingAudio = new NightcodexAudio({
      createContext: () => pendingCtx.asAudioContext(),
    });
    expect(pendingAudio.unlock()).toBe(true);
    const nodesBefore = pendingCtx.allNodes.length;
    for (let i = 0; i < 15; i += 1) {
      expect(pendingAudio.playCue('heal')).toBe(false);
    }
    expect(pendingCtx.allNodes.length).toBe(nodesBefore);
    pendingCtx.state = 'interrupted';
    expect(pendingAudio.playCue('hit-heavy')).toBe(false);
    expect(pendingCtx.allNodes.length).toBe(nodesBefore);
    pendingAudio.dispose();

    // 2. Active voice polyphony cap (24) evicts oldest voices cleanly without unbounded leaks
    const busyCtx = new MockAudioContext({ initialState: 'running', initialTimeSec: 1.0 });
    const busyAudio = new NightcodexAudio({
      createContext: () => busyCtx.asAudioContext(),
    });
    expect(busyAudio.unlock()).toBe(true);
    for (let i = 0; i < 40; i += 1) {
      busyCtx.currentTime += 0.1;
      expect(busyAudio.playCue('heal')).toBe(true);
    }
    // Oldest voices beyond cap (40 - 24 = 16) must have been evicted (stop() called a second time during disposeVoice)
    const evictedOscCount = busyCtx.oscillators.filter((o) => o.stopCallCount >= 2).length;
    expect(evictedOscCount).toBeGreaterThanOrEqual(16);
    busyAudio.dispose();
  });

  it('prewarm() builds AudioContext and noise buffers without resuming or unlocking, and unlock() reuses it', () => {
    const mockCtx = new MockAudioContext({ initialState: 'suspended', initialTimeSec: 0.5 });
    const createContext = vi.fn(() => mockCtx.asAudioContext());
    const audio = new NightcodexAudio({ createContext });

    expect(audio.prewarm()).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mockCtx.resumeCallCount).toBe(0);
    expect(audio.isUnlocked()).toBe(false);
    // Calling prewarm() again is a cheap idempotent no-op
    expect(audio.prewarm()).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);

    // First user gesture unlock() reuses the already-built AudioContext & buffers and only calls resume()
    expect(audio.unlock()).toBe(true);
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mockCtx.resumeCallCount).toBe(1);
    expect(audio.isUnlocked()).toBe(true);
    audio.dispose();
    expect(audio.prewarm()).toBe(false);
  });
});
