import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProceduralVoiceResources } from '../src/audio/elementSfx';
import {
  buildBlockedThudVoice,
  buildBossChargeVoice,
  buildBossElementShiftVoice,
  buildBossInterruptPayoffVoice,
  buildBossSummonVoice,
  buildBuffGainVoice,
  buildCorrodeTideSurgeVoice,
  buildDefeatStingerVoice,
  buildEliteTrialVoice,
  buildEncounterStartVoice,
  buildEvadeWhooshVoice,
  buildFloorDescendVoice,
  buildLandmarkRitualVoice,
  buildLoreVaultChimeVoice,
  buildRelicSynergyVoice,
  buildRunRelightVoice,
  buildShieldGainVoice,
  buildSteleBrazierIgniteVoice,
  buildTrapTriggerVoice,
  buildVaultAlarmVoice,
  buildVictoryFanfareVoice,
  buildWaitSettleVoice,
  type EliteTrialVoiceKind,
  type EliteTrialVoiceOptions,
  type EventVoiceResult,
  type FloorDescendVoiceOptions,
  type LandmarkRitualKind,
  type RelicSynergyVoiceOptions,
  type RunRelightVoiceOptions,
  type StandaloneEventVoiceResult,
  type StaticFilterGetter,
  type TrapTriggerKind,
} from '../src/audio/eventVoices';
import { findForbiddenTerm } from '../src/data/index';
import type { ElementId } from '../src/render/palette';

// =============================================================================
// Spec-Checked Mock WebAudio Harness
// =============================================================================

type ParamEventKind =
  | 'setValueAtTime'
  | 'linearRampToValueAtTime'
  | 'exponentialRampToValueAtTime';

interface RecordedParamEvent {
  readonly kind: ParamEventKind;
  readonly value: number;
  readonly time: number;
}

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  private readonly enforceStrictlyPositive: boolean;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(name: string, defaultValue: number, enforceStrictlyPositive = false) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.enforceStrictlyPositive = enforceStrictlyPositive;
  }

  public get value(): number {
    return this.intrinsicValue;
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Non-finite AudioParam.value (${next}) on ${this.name}`);
    }
    if (this.enforceStrictlyPositive && next <= 0) {
      throw new RangeError(`Non-positive AudioParam.value (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      throw new RangeError(`Invalid setValueAtTime(${value}, ${startTime}) on ${this.name}`);
    }
    if (this.enforceStrictlyPositive && value <= 0) {
      throw new RangeError(`Non-positive setValueAtTime(${value}, ${startTime}) on ${this.name}`);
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
    if (this.enforceStrictlyPositive && value <= 0) {
      throw new RangeError(
        `Non-positive linearRampToValueAtTime(${value}, ${endTime}) on ${this.name}`,
      );
    }
    this.requirePrecedingPointForRamp('linearRampToValueAtTime', value, endTime);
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
    const prev = this.requirePrecedingPointForRamp('exponentialRampToValueAtTime', value, endTime);
    if (!Number.isFinite(prev.value) || prev.value <= 0) {
      throw new RangeError(
        `exponentialRampToValueAtTime(${value}, ${endTime}) on ${this.name} requires strictly positive preceding value, got ${prev.value}`,
      );
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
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

  public getAllScheduledValues(): number[] {
    const out: number[] = [this.intrinsicValue];
    for (const ev of this.events) {
      out.push(ev.value);
    }
    return out;
  }

  private requirePrecedingPointForRamp(
    methodName: string,
    value: number,
    endTime: number,
  ): ScheduledPoint {
    if (this.schedule.length === 0) {
      throw new RangeError(
        `${methodName}(${value}, ${endTime}) on ${this.name} requires a preceding scheduled event`,
      );
    }
    const prev = this.schedule[this.schedule.length - 1]!;
    if (!(prev.time < endTime)) {
      throw new RangeError(
        `${methodName}(${value}, ${endTime}) on ${this.name} requires strictly earlier preceding event time (${prev.time})`,
      );
    }
    return prev;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

type MockNodeKind = 'gain' | 'biquadFilter' | 'oscillator' | 'bufferSource';

type BeforeConnectHook = (source: MockAudioNode, destination: MockAudioNode) => void;

class MockAudioNode {
  public readonly nodeKind: MockNodeKind;
  public readonly connections: MockAudioNode[] = [];
  public disconnectCount = 0;
  private readonly onBeforeConnect: BeforeConnectHook | undefined;

  constructor(nodeKind: MockNodeKind, onBeforeConnect?: BeforeConnectHook) {
    this.nodeKind = nodeKind;
    this.onBeforeConnect = onBeforeConnect;
  }

  public connect<T extends MockAudioNode>(destination: T): T {
    this.onBeforeConnect?.(this, destination);
    this.connections.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.connections.length = 0;
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain = new MockAudioParam('gain', 1, false);

  constructor(onBeforeConnect?: BeforeConnectHook) {
    super('gain', onBeforeConnect);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam('frequency', 350, true);
  public readonly Q = new MockAudioParam('Q', 1, true);

  constructor(onBeforeConnect?: BeforeConnectHook) {
    super('biquadFilter', onBeforeConnect);
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  public readonly label: string;

  constructor(
    durationSec: number,
    sampleRate: number,
    label = 'noise',
    explicitLength?: number,
  ) {
    this.numberOfChannels = 1;
    this.sampleRate = sampleRate;
    if (explicitLength !== undefined) {
      this.length = explicitLength;
      this.duration = durationSec;
    } else if (!Number.isFinite(durationSec) || durationSec <= 0) {
      this.length = 0;
      this.duration = durationSec;
    } else {
      this.length = Math.max(1, Math.round(durationSec * sampleRate));
      this.duration = this.length / sampleRate;
    }
    this.label = label;
  }
}

type BeforeStartHook = (source: MockOscillatorNode | MockAudioBufferSourceNode) => void;
type BeforeStopHook = (source: MockOscillatorNode | MockAudioBufferSourceNode) => void;

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockAudioParam('frequency', 440, true);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public stoppedImmediately = false;
  public stopCallCount = 0;
  private readonly onBeforeStart: BeforeStartHook | undefined;
  private readonly onBeforeStop: BeforeStopHook | undefined;

  constructor(
    onBeforeStart?: BeforeStartHook,
    onBeforeConnect?: BeforeConnectHook,
    onBeforeStop?: BeforeStopHook,
  ) {
    super('oscillator', onBeforeConnect);
    this.onBeforeStart = onBeforeStart;
    this.onBeforeStop = onBeforeStop;
  }

  public start(when = 0): void {
    this.onBeforeStart?.(this);
    if (this.started) {
      throw new Error('OscillatorNode cannot be started twice');
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator start(${when})`);
    }
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    this.onBeforeStop?.(this);
    if (!this.started) {
      throw new Error('OscillatorNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.stoppedImmediately = true;
      this.stopCallCount += 1;
      return;
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid oscillator stop(${String(when)})`);
    }
    if (this.startTime !== null && when <= this.startTime) {
      throw new RangeError(
        `OscillatorNode stop(${when}) must be strictly greater than start(${this.startTime})`,
      );
    }
    this.stopTime = when;
    this.stopCallCount += 1;
  }

  public get effectiveStopTime(): number | null {
    return this.stopTime;
  }
}

class MockAudioBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | null = null;
  public stopTime: number | null = null;
  public stoppedImmediately = false;
  public stopCallCount = 0;
  private readonly onBeforeStart: BeforeStartHook | undefined;
  private readonly onBeforeStop: BeforeStopHook | undefined;

  constructor(
    onBeforeStart?: BeforeStartHook,
    onBeforeConnect?: BeforeConnectHook,
    onBeforeStop?: BeforeStopHook,
  ) {
    super('bufferSource', onBeforeConnect);
    this.onBeforeStart = onBeforeStart;
    this.onBeforeStop = onBeforeStop;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    this.onBeforeStart?.(this);
    if (this.started) {
      throw new Error('AudioBufferSourceNode cannot be started twice');
    }
    if (this.buffer === null) {
      throw new Error('AudioBufferSourceNode started with null buffer');
    }
    if (!Number.isFinite(this.buffer.length) || this.buffer.length <= 0) {
      throw new RangeError(
        `AudioBufferSourceNode started with unusable buffer.length=${this.buffer.length}`,
      );
    }
    if (!Number.isFinite(this.buffer.duration) || this.buffer.duration <= 0) {
      throw new RangeError(
        `AudioBufferSourceNode started with unusable buffer.duration=${this.buffer.duration}`,
      );
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource start when=${when}`);
    }
    if (!Number.isFinite(offset) || offset < 0) {
      throw new RangeError(`Invalid bufferSource start offset=${offset}`);
    }
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) {
      throw new RangeError(`Invalid bufferSource start duration=${String(duration)}`);
    }
    if (offset + duration > this.buffer.duration + 1e-9) {
      throw new RangeError(
        `bufferSource slice [${offset}, ${offset + duration}] exceeds buffer.duration (${this.buffer.duration})`,
      );
    }
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    this.onBeforeStop?.(this);
    if (!this.started) {
      throw new Error('AudioBufferSourceNode cannot be stopped before start');
    }
    if (when === undefined) {
      this.stoppedImmediately = true;
      this.stopCallCount += 1;
      return;
    }
    if (!Number.isFinite(when) || when < 0) {
      throw new RangeError(`Invalid bufferSource stop(${when})`);
    }
    this.stopTime = when;
    this.stopCallCount += 1;
  }

  public get effectiveStopTime(): number | null {
    if (this.stopTime !== null) {
      return this.stopTime;
    }
    if (this.startTime !== null && this.startDuration !== null) {
      return this.startTime + this.startDuration;
    }
    return null;
  }
}

interface MockAudioContextOptions {
  readonly sampleRate?: number;
  readonly trackedSources?: readonly AudioScheduledSourceNode[];
  readonly failOnGainIndex?: number;
  readonly failOnFilterIndex?: number;
  readonly failOnOscIndex?: number;
  readonly failOnBufferSourceIndex?: number;
  readonly failOnStartIndex?: number;
  readonly failOnOscStartIndex?: number;
  readonly failOnBufferSourceStartIndex?: number;
  readonly failOnConnectIndex?: number;
  readonly failOnStopIndex?: number;
}

class MockAudioContext {
  public readonly sampleRate: number;
  public currentTime = 0;
  public readonly createdGains: MockGainNode[] = [];
  public readonly createdFilters: MockBiquadFilterNode[] = [];
  public readonly createdOscillators: MockOscillatorNode[] = [];
  public readonly createdBufferSources: MockAudioBufferSourceNode[] = [];
  public connectCount = 0;
  public stopCount = 0;
  private readonly trackedSources: readonly AudioScheduledSourceNode[] | undefined;
  private readonly failOnGainIndex: number | undefined;
  private readonly failOnFilterIndex: number | undefined;
  private readonly failOnOscIndex: number | undefined;
  private readonly failOnBufferSourceIndex: number | undefined;
  private readonly failOnStartIndex: number | undefined;
  private readonly failOnOscStartIndex: number | undefined;
  private readonly failOnBufferSourceStartIndex: number | undefined;
  private readonly failOnConnectIndex: number | undefined;
  private readonly failOnStopIndex: number | undefined;
  private gainCounter = 0;
  private filterCounter = 0;
  private oscCounter = 0;
  private bufferSourceCounter = 0;
  private startCounter = 0;
  private oscStartCounter = 0;
  private bufferSourceStartCounter = 0;

  constructor(opts?: MockAudioContextOptions) {
    this.sampleRate = opts?.sampleRate ?? 44100;
    this.trackedSources = opts?.trackedSources;
    this.failOnGainIndex = opts?.failOnGainIndex;
    this.failOnFilterIndex = opts?.failOnFilterIndex;
    this.failOnOscIndex = opts?.failOnOscIndex;
    this.failOnBufferSourceIndex = opts?.failOnBufferSourceIndex;
    this.failOnStartIndex = opts?.failOnStartIndex;
    this.failOnOscStartIndex = opts?.failOnOscStartIndex;
    this.failOnBufferSourceStartIndex = opts?.failOnBufferSourceStartIndex;
    this.failOnConnectIndex = opts?.failOnConnectIndex;
    this.failOnStopIndex = opts?.failOnStopIndex;
  }

  public createGain(): MockGainNode {
    this.gainCounter += 1;
    if (this.failOnGainIndex !== undefined && this.gainCounter === this.failOnGainIndex) {
      throw new Error(`Injected createGain failure #${this.gainCounter}`);
    }
    const node = new MockGainNode((src, dst) => this.handleBeforeConnect(src, dst));
    this.createdGains.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    this.filterCounter += 1;
    if (this.failOnFilterIndex !== undefined && this.filterCounter === this.failOnFilterIndex) {
      throw new Error(`Injected createBiquadFilter failure #${this.filterCounter}`);
    }
    const node = new MockBiquadFilterNode((src, dst) => this.handleBeforeConnect(src, dst));
    this.createdFilters.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    this.oscCounter += 1;
    if (this.failOnOscIndex !== undefined && this.oscCounter === this.failOnOscIndex) {
      throw new Error(`Injected createOscillator failure #${this.oscCounter}`);
    }
    const osc = new MockOscillatorNode(
      (src) => this.handleBeforeSourceStart(src),
      (src, dst) => this.handleBeforeConnect(src, dst),
      (src) => this.handleBeforeSourceStop(src),
    );
    this.createdOscillators.push(osc);
    return osc;
  }

  public createBufferSource(): MockAudioBufferSourceNode {
    this.bufferSourceCounter += 1;
    if (
      this.failOnBufferSourceIndex !== undefined &&
      this.bufferSourceCounter === this.failOnBufferSourceIndex
    ) {
      throw new Error(`Injected createBufferSource failure #${this.bufferSourceCounter}`);
    }
    const src = new MockAudioBufferSourceNode(
      (s) => this.handleBeforeSourceStart(s),
      (s, dst) => this.handleBeforeConnect(s, dst),
      (s) => this.handleBeforeSourceStop(s),
    );
    this.createdBufferSources.push(src);
    return src;
  }

  private handleBeforeConnect(_source: MockAudioNode, _dest: MockAudioNode): void {
    this.connectCount += 1;
    if (this.failOnConnectIndex !== undefined && this.connectCount === this.failOnConnectIndex) {
      throw new Error(`Injected connect failure #${this.connectCount}`);
    }
  }

  private handleBeforeSourceStop(_source: MockOscillatorNode | MockAudioBufferSourceNode): void {
    this.stopCount += 1;
    if (this.failOnStopIndex !== undefined && this.stopCount === this.failOnStopIndex) {
      throw new Error(`Injected stop failure #${this.stopCount}`);
    }
  }

  private handleBeforeSourceStart(source: MockOscillatorNode | MockAudioBufferSourceNode): void {
    if (
      this.trackedSources !== undefined &&
      !this.trackedSources.includes(source as unknown as AudioScheduledSourceNode)
    ) {
      throw new Error(
        `${source.nodeKind}.start() called before source was registered in resources.sources`,
      );
    }
    this.startCounter += 1;
    if (this.failOnStartIndex !== undefined && this.startCounter === this.failOnStartIndex) {
      throw new Error(`Injected start failure #${this.startCounter}`);
    }
    if (source instanceof MockOscillatorNode) {
      this.oscStartCounter += 1;
      if (
        this.failOnOscStartIndex !== undefined &&
        this.oscStartCounter === this.failOnOscStartIndex
      ) {
        throw new Error(`Injected oscillator start failure #${this.oscStartCounter}`);
      }
    } else {
      this.bufferSourceStartCounter += 1;
      if (
        this.failOnBufferSourceStartIndex !== undefined &&
        this.bufferSourceStartCounter === this.failOnBufferSourceStartIndex
      ) {
        throw new Error(
          `Injected bufferSource start failure #${this.bufferSourceStartCounter}`,
        );
      }
    }
  }
}

interface HarnessOptions {
  readonly sampleRate?: number;
  readonly startTimeSec?: number;
  readonly whiteNoiseDurationSec?: number | null;
  readonly pinkNoiseDurationSec?: number | null;
  readonly whiteNoiseBuffer?: MockAudioBuffer | null | undefined;
  readonly pinkNoiseBuffer?: MockAudioBuffer | null | undefined;
  readonly rng?: () => number;
  readonly failOnGainIndex?: number;
  readonly failOnFilterIndex?: number;
  readonly failOnOscIndex?: number;
  readonly failOnBufferSourceIndex?: number;
  readonly failOnStartIndex?: number;
  readonly failOnOscStartIndex?: number;
  readonly failOnBufferSourceStartIndex?: number;
}

interface VoiceHarness {
  readonly ctx: MockAudioContext;
  readonly dest: MockGainNode;
  readonly resources: ProceduralVoiceResources;
  readonly whiteNoiseBuffer: MockAudioBuffer | null | undefined;
  readonly pinkNoiseBuffer: MockAudioBuffer | null | undefined;
}

function createHarness(opts?: HarnessOptions): VoiceHarness {
  const sampleRate = opts?.sampleRate ?? 44100;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];

  const ctx = new MockAudioContext({
    sampleRate,
    trackedSources: sources,
    failOnGainIndex: opts?.failOnGainIndex,
    failOnFilterIndex: opts?.failOnFilterIndex,
    failOnOscIndex: opts?.failOnOscIndex,
    failOnBufferSourceIndex: opts?.failOnBufferSourceIndex,
    failOnStartIndex: opts?.failOnStartIndex,
    failOnOscStartIndex: opts?.failOnOscStartIndex,
    failOnBufferSourceStartIndex: opts?.failOnBufferSourceStartIndex,
  });
  // Create shared destination bus outside tracked voice gains
  const dest = new MockGainNode();
  const safeBufferSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const whiteDur = opts?.whiteNoiseDurationSec === undefined ? 1.5 : opts.whiteNoiseDurationSec;
  const pinkDur = opts?.pinkNoiseDurationSec === undefined ? 2.0 : opts.pinkNoiseDurationSec;
  const whiteNoiseBuffer =
    opts && 'whiteNoiseBuffer' in opts
      ? opts.whiteNoiseBuffer
      : whiteDur !== null
        ? new MockAudioBuffer(whiteDur, safeBufferSr, 'white')
        : null;
  const pinkNoiseBuffer =
    opts && 'pinkNoiseBuffer' in opts
      ? opts.pinkNoiseBuffer
      : pinkDur !== null
        ? new MockAudioBuffer(pinkDur, safeBufferSr, 'pink')
        : null;

  const resources: ProceduralVoiceResources = {
    ctx: ctx as unknown as AudioContext,
    dest: dest as unknown as GainNode,
    startTimeSec: opts?.startTimeSec ?? 1.25,
    whiteNoiseBuffer: whiteNoiseBuffer as unknown as AudioBuffer | null,
    pinkNoiseBuffer: pinkNoiseBuffer as unknown as AudioBuffer | null,
    rng: opts?.rng ?? (() => 0.37),
    sources,
    nodes,
  };

  return { ctx, dest, resources, whiteNoiseBuffer, pinkNoiseBuffer };
}

// =============================================================================
// Graph Analysis & Spec Assertion Helpers
// =============================================================================

function collectSourcePathsToDest(
  node: MockAudioNode,
  dest: MockGainNode,
  pathGains: MockGainNode[],
  out: MockGainNode[][],
  visited = new Set<MockAudioNode>(),
): void {
  if (node === dest) {
    out.push([...pathGains]);
    return;
  }
  if (visited.has(node)) {
    return;
  }
  visited.add(node);
  const nextGains = node instanceof MockGainNode ? [...pathGains, node] : pathGains;
  for (const next of node.connections) {
    collectSourcePathsToDest(next, dest, nextGains, out, visited);
  }
  visited.delete(node);
}

/**
 * Evaluates the exact summed instantaneous envelope amplitude across all concurrent
 * audio paths reaching `dest` over `[startSec, endTimeSec]`, sampling BOTH a fine
 * time grid AND every exact `AudioParam` event timestamp so narrow off-grid peaks
 * are never under-sampled.
 */
function computeInstantaneousPeakGain(
  harness: VoiceHarness,
  startSec: number,
  endTimeSec: number,
  stepSec = 0.001,
): number {
  const allSources: (MockOscillatorNode | MockAudioBufferSourceNode)[] = [
    ...harness.ctx.createdOscillators,
    ...harness.ctx.createdBufferSources,
  ];
  const sourceChains = allSources.map((src) => {
    const paths: MockGainNode[][] = [];
    collectSourcePathsToDest(src, harness.dest, [], paths);
    return {
      start: src.startTime ?? 0,
      stop: src.effectiveStopTime ?? 0,
      paths,
    };
  });

  const safeStart = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0;
  const safeEnd = Math.max(safeStart + stepSec, endTimeSec);

  const sampleTimes = new Set<number>();
  for (let tau = safeStart; tau <= safeEnd + 1e-9; tau += stepSec) {
    sampleTimes.add(tau);
  }
  sampleTimes.add(safeEnd);

  for (const gain of harness.ctx.createdGains) {
    for (const ev of gain.gain.events) {
      if (
        Number.isFinite(ev.time) &&
        ev.time >= safeStart - 1e-9 &&
        ev.time <= safeEnd + 1e-9
      ) {
        sampleTimes.add(ev.time);
      }
    }
  }
  for (const chain of sourceChains) {
    if (
      Number.isFinite(chain.start) &&
      chain.start >= safeStart - 1e-9 &&
      chain.start <= safeEnd + 1e-9
    ) {
      sampleTimes.add(chain.start);
    }
    if (
      Number.isFinite(chain.stop) &&
      chain.stop >= safeStart - 1e-9 &&
      chain.stop <= safeEnd + 1e-9
    ) {
      sampleTimes.add(chain.stop);
    }
  }

  let maxSum = 0;
  for (const tau of sampleTimes) {
    let sum = 0;
    for (const chain of sourceChains) {
      if (tau < chain.start - 1e-9 || tau > chain.stop + 1e-9) {
        continue;
      }
      for (const gains of chain.paths) {
        let branchGain = 1.0;
        for (const g of gains) {
          branchGain *= g.gain.evaluateAt(tau);
        }
        sum += branchGain;
      }
    }
    if (sum > maxSum) {
      maxSum = sum;
    }
  }

  return maxSum;
}

function assertMonotonicParamSchedule(param: MockAudioParam): void {
  const events = param.events;
  expect(events.length).toBeGreaterThan(0);
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    expect(Number.isFinite(ev.time)).toBe(true);
    expect(ev.time).toBeGreaterThanOrEqual(0);
    if (i === 0) {
      expect(ev.kind).toBe('setValueAtTime');
    } else {
      const prev = events[i - 1]!;
      if (
        ev.kind === 'linearRampToValueAtTime' ||
        ev.kind === 'exponentialRampToValueAtTime'
      ) {
        expect(ev.time).toBeGreaterThan(prev.time);
      } else {
        expect(ev.time).toBeGreaterThanOrEqual(prev.time);
      }
    }
  }
}

function assertAllCreatedResourcesTracked(harness: VoiceHarness): void {
  const createdNodes: MockAudioNode[] = [
    ...harness.ctx.createdGains,
    ...harness.ctx.createdFilters,
  ];
  const createdSources: MockAudioNode[] = [
    ...harness.ctx.createdOscillators,
    ...harness.ctx.createdBufferSources,
  ];

  expect(harness.resources.nodes.length).toBe(createdNodes.length);
  const nodeSet = new Set<unknown>(harness.resources.nodes);
  expect(nodeSet.size).toBe(createdNodes.length);
  expect(nodeSet.has(harness.dest)).toBe(false);
  for (const node of createdNodes) {
    expect(nodeSet.has(node)).toBe(true);
  }

  expect(harness.resources.sources.length).toBe(createdSources.length);
  const sourceSet = new Set<unknown>(harness.resources.sources);
  expect(sourceSet.size).toBe(createdSources.length);
  for (const src of createdSources) {
    expect(sourceSet.has(src)).toBe(true);
  }
}

function getMasterLowpassInitialHz(harness: VoiceHarness): number {
  const masterLp = harness.ctx.createdFilters.find(
    (f) => f.type === 'lowpass' && f.connections.includes(harness.dest),
  );
  if (masterLp === undefined) {
    throw new Error('Expected a master lowpass filter connected directly to dest');
  }
  return masterLp.frequency.value;
}

function assertVoiceSpecCompliance(
  harness: VoiceHarness,
  result: EventVoiceResult,
  maxPeakGain: number,
): void {
  const { ctx, dest, resources } = harness;
  const sr = ctx.sampleRate;
  const nyquistCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;

  // 1. Finite positive endTimeSec
  expect(Number.isFinite(result.endTimeSec)).toBe(true);
  const safeStart =
    Number.isFinite(resources.startTimeSec) && resources.startTimeSec >= 0
      ? resources.startTimeSec
      : 0;
  expect(result.endTimeSec).toBeGreaterThan(safeStart);

  // 2. Exact node registration: every created GainNode/BiquadFilterNode is in `nodes` (no dest, no duplicates)
  const createdProcessingNodes: MockAudioNode[] = [...ctx.createdGains, ...ctx.createdFilters];
  expect(resources.nodes.length).toBe(createdProcessingNodes.length);
  const nodeSet = new Set<unknown>(resources.nodes);
  expect(nodeSet.size).toBe(resources.nodes.length);
  expect(nodeSet.has(dest)).toBe(false);
  for (const node of createdProcessingNodes) {
    expect(nodeSet.has(node)).toBe(true);
  }

  // 3. Exact source registration: every created OscillatorNode/BufferSourceNode is in `sources`
  const createdSources: (MockOscillatorNode | MockAudioBufferSourceNode)[] = [
    ...ctx.createdOscillators,
    ...ctx.createdBufferSources,
  ];
  expect(createdSources.length).toBeGreaterThan(0);
  expect(resources.sources.length).toBe(createdSources.length);
  const sourceSet = new Set<unknown>(resources.sources);
  expect(sourceSet.size).toBe(resources.sources.length);
  for (const src of createdSources) {
    expect(sourceSet.has(src)).toBe(true);
  }

  // 4. Every source is started, stops strictly after startTime and strictly before endTimeSec, and reaches dest
  for (const src of createdSources) {
    expect(src.started).toBe(true);
    expect(src.startTime).not.toBeNull();
    expect(src.startTime!).toBeGreaterThanOrEqual(0);
    const stop = src.effectiveStopTime;
    expect(stop).not.toBeNull();
    expect(stop!).toBeGreaterThan(src.startTime!);
    expect(stop!).toBeLessThan(result.endTimeSec);

    const paths: MockGainNode[][] = [];
    collectSourcePathsToDest(src, dest, [], paths);
    expect(paths.length).toBeGreaterThan(0);
  }

  // 5. Aesthetic craft: zero square/sawtooth oscillators; strictly positive Nyquist-safe frequencies & monotonic ramps
  for (const osc of ctx.createdOscillators) {
    expect(osc.type === 'sine' || osc.type === 'triangle').toBe(true);
    assertMonotonicParamSchedule(osc.frequency);
    for (const hz of osc.frequency.getAllScheduledValues()) {
      expect(Number.isFinite(hz)).toBe(true);
      expect(hz).toBeGreaterThan(0);
      expect(hz).toBeLessThanOrEqual(nyquistCap + 1e-6);
      if (nyquistCap >= 20) {
        expect(hz).toBeGreaterThanOrEqual(20 - 1e-6);
      }
    }
  }

  // 6. Strictly positive Nyquist-safe filter frequencies, monotonic ramps & positive finite Q
  for (const filter of ctx.createdFilters) {
    assertMonotonicParamSchedule(filter.frequency);
    for (const hz of filter.frequency.getAllScheduledValues()) {
      expect(Number.isFinite(hz)).toBe(true);
      expect(hz).toBeGreaterThan(0);
      expect(hz).toBeLessThanOrEqual(nyquistCap + 1e-6);
      if (nyquistCap >= 20) {
        expect(hz).toBeGreaterThanOrEqual(20 - 1e-6);
      }
    }
    for (const q of filter.Q.getAllScheduledValues()) {
      expect(Number.isFinite(q)).toBe(true);
      expect(q).toBeGreaterThan(0);
      expect(q).toBeLessThanOrEqual(20);
    }
  }

  // 7. Exponential ramp floor >= MIN_EXP_GAIN (0.0001) & monotonic schedule on all gains
  for (const gain of ctx.createdGains) {
    assertMonotonicParamSchedule(gain.gain);
    for (const ev of gain.gain.events) {
      if (ev.kind === 'exponentialRampToValueAtTime') {
        expect(ev.value).toBeGreaterThanOrEqual(0.0001);
      }
    }
  }

  // 8. Peak gain strictly bounded within headroom ceiling
  const peak = computeInstantaneousPeakGain(harness, safeStart, result.endTimeSec);
  expect(peak).toBeGreaterThan(0.001);
  expect(peak).toBeLessThanOrEqual(maxPeakGain);
}

// =============================================================================
// Parameterized Registry of All Event Voice Builders
// =============================================================================

interface VoiceBuilderEntry {
  readonly name: string;
  readonly maxPeakGain: number;
  readonly minDurSec: number;
  readonly maxDurSec: number;
  readonly invoke: (
    resources: ProceduralVoiceResources,
    opts?: { reducedStimulus?: boolean; gainScale?: number },
  ) => EventVoiceResult;
}

const ALL_EVENT_VOICE_BUILDERS: readonly VoiceBuilderEntry[] = [
  {
    name: 'buildVictoryFanfareVoice (normal)',
    maxPeakGain: 0.34,
    minDurSec: 1.35,
    maxDurSec: 1.6,
    invoke: (r, o) => buildVictoryFanfareVoice(r, { isFinalBoss: false, ...o }),
  },
  {
    name: 'buildVictoryFanfareVoice (isFinalBoss)',
    maxPeakGain: 0.34,
    minDurSec: 1.55,
    maxDurSec: 1.85,
    invoke: (r, o) => buildVictoryFanfareVoice(r, { isFinalBoss: true, ...o }),
  },
  {
    name: 'buildDefeatStingerVoice',
    maxPeakGain: 0.3,
    minDurSec: 1.1,
    maxDurSec: 1.35,
    invoke: (r, o) => buildDefeatStingerVoice(r, o),
  },
  {
    name: 'buildShieldGainVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.22,
    maxDurSec: 0.34,
    invoke: (r, o) => buildShieldGainVoice(r, { element: 'wood', ...o }),
  },
  {
    name: 'buildBuffGainVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.2,
    maxDurSec: 0.32,
    invoke: (r, o) => buildBuffGainVoice(r, { statusId: 'ember', ...o }),
  },
  {
    name: 'buildBossChargeVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.48,
    maxDurSec: 0.62,
    invoke: (r, o) => buildBossChargeVoice(r, { element: 'fire', ...o }),
  },
  {
    name: 'buildBossElementShiftVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.35,
    maxDurSec: 0.48,
    invoke: (r, o) => buildBossElementShiftVoice(r, { toElement: 'water', ...o }),
  },
  {
    name: 'buildBossInterruptPayoffVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.38,
    maxDurSec: 0.52,
    invoke: (r, o) => buildBossInterruptPayoffVoice(r, { element: 'metal', ...o }),
  },
  {
    name: 'buildBlockedThudVoice (wall)',
    maxPeakGain: 0.14,
    minDurSec: 0.06,
    maxDurSec: 0.13,
    invoke: (r, o) => buildBlockedThudVoice(r, { kind: 'wall', ...o }),
  },
  {
    name: 'buildBlockedThudVoice (rejected)',
    maxPeakGain: 0.14,
    minDurSec: 0.09,
    maxDurSec: 0.16,
    invoke: (r, o) => buildBlockedThudVoice(r, { kind: 'rejected', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (normal)',
    maxPeakGain: 0.3,
    minDurSec: 0.2,
    maxDurSec: 0.32,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'normal', initiatedBy: 'player', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (elite)',
    maxPeakGain: 0.3,
    minDurSec: 0.3,
    maxDurSec: 0.42,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'elite', initiatedBy: 'player', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (elite ambush)',
    maxPeakGain: 0.3,
    minDurSec: 0.36,
    maxDurSec: 0.48,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'elite', initiatedBy: 'enemy', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (enemy ambush)',
    maxPeakGain: 0.3,
    minDurSec: 0.26,
    maxDurSec: 0.38,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'normal', initiatedBy: 'enemy', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (boss player)',
    maxPeakGain: 0.3,
    minDurSec: 0.36,
    maxDurSec: 0.48,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'boss', initiatedBy: 'player', ...o }),
  },
  {
    name: 'buildEncounterStartVoice (boss ambush)',
    maxPeakGain: 0.3,
    minDurSec: 0.4,
    maxDurSec: 0.56,
    invoke: (r, o) => buildEncounterStartVoice(r, { tier: 'boss', initiatedBy: 'enemy', ...o }),
  },
  {
    name: 'buildVaultAlarmVoice (plunder)',
    maxPeakGain: 0.3,
    minDurSec: 0.35,
    maxDurSec: 0.48,
    invoke: (r, o) => buildVaultAlarmVoice(r, { kind: 'plunder', ...o }),
  },
  {
    name: 'buildVaultAlarmVoice (chase)',
    maxPeakGain: 0.3,
    minDurSec: 0.19,
    maxDurSec: 0.3,
    invoke: (r, o) => buildVaultAlarmVoice(r, { kind: 'chase', ...o }),
  },
  {
    name: 'buildCorrodeTideSurgeVoice',
    maxPeakGain: 0.3,
    minDurSec: 0.38,
    maxDurSec: 0.52,
    invoke: (r, o) => buildCorrodeTideSurgeVoice(r, o),
  },
  {
    name: 'buildWaitSettleVoice',
    maxPeakGain: 0.08,
    minDurSec: 0.07,
    maxDurSec: 0.14,
    invoke: (r, o) => buildWaitSettleVoice(r, o),
  },
  {
    name: 'buildTrapTriggerVoice (spike_plate)',
    maxPeakGain: 0.3,
    minDurSec: 0.18,
    maxDurSec: 0.24,
    invoke: (r, o) => buildTrapTriggerVoice(r, { kind: 'spike_plate', ...o }),
  },
  {
    name: 'buildTrapTriggerVoice (ember_vent)',
    maxPeakGain: 0.3,
    minDurSec: 0.24,
    maxDurSec: 0.32,
    invoke: (r, o) => buildTrapTriggerVoice(r, { kind: 'ember_vent', ...o }),
  },
  {
    name: 'buildTrapTriggerVoice (corrode_snare)',
    maxPeakGain: 0.3,
    minDurSec: 0.22,
    maxDurSec: 0.28,
    invoke: (r, o) => buildTrapTriggerVoice(r, { kind: 'corrode_snare', ...o }),
  },
  {
    name: 'buildEvadeWhooshVoice (neutral)',
    maxPeakGain: 0.14,
    minDurSec: 0.095,
    maxDurSec: 0.135,
    invoke: (r, o) => buildEvadeWhooshVoice(r, o),
  },
  {
    name: 'buildLandmarkRitualVoice (sanctuary_enter)',
    maxPeakGain: 0.28,
    minDurSec: 0.3,
    maxDurSec: 0.39,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'sanctuary_enter', ...o }),
  },
  {
    name: 'buildLandmarkRitualVoice (sanctuary_kindle)',
    maxPeakGain: 0.28,
    minDurSec: 0.38,
    maxDurSec: 0.47,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'sanctuary_kindle', ...o }),
  },
  {
    name: 'buildLandmarkRitualVoice (sanctuary_meditate)',
    maxPeakGain: 0.28,
    minDurSec: 0.47,
    maxDurSec: 0.57,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'sanctuary_meditate', ...o }),
  },
  {
    name: 'buildLandmarkRitualVoice (vault_enter)',
    maxPeakGain: 0.28,
    minDurSec: 0.32,
    maxDurSec: 0.41,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'vault_enter', ...o }),
  },
  {
    name: 'buildLandmarkRitualVoice (altar_enter)',
    maxPeakGain: 0.28,
    minDurSec: 0.36,
    maxDurSec: 0.45,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'altar_enter', ...o }),
  },
  {
    name: 'buildLandmarkRitualVoice (altar_blood_pact)',
    maxPeakGain: 0.28,
    minDurSec: 0.42,
    maxDurSec: 0.51,
    invoke: (r, o) => buildLandmarkRitualVoice(r, { kind: 'altar_blood_pact', ...o }),
  },
  {
    name: 'buildLoreVaultChimeVoice',
    maxPeakGain: 0.24,
    minDurSec: 0.42,
    maxDurSec: 0.48,
    invoke: (r, o) => buildLoreVaultChimeVoice(r, o),
  },
  {
    name: 'buildBossSummonVoice (neutral)',
    maxPeakGain: 0.24,
    minDurSec: 0.42,
    maxDurSec: 0.5,
    invoke: (r, o) => buildBossSummonVoice(r, o),
  },
  {
    name: 'buildBossSummonVoice (fire)',
    maxPeakGain: 0.24,
    minDurSec: 0.42,
    maxDurSec: 0.5,
    invoke: (r, o) => buildBossSummonVoice(r, { element: 'fire', ...o }),
  },
  {
    name: 'buildSteleBrazierIgniteVoice (quiet)',
    maxPeakGain: 0.25,
    minDurSec: 0.43,
    maxDurSec: 0.49,
    invoke: (r, o) => buildSteleBrazierIgniteVoice(r, { alertedEnemies: false, ...o }),
  },
  {
    name: 'buildSteleBrazierIgniteVoice (alerted)',
    maxPeakGain: 0.25,
    minDurSec: 0.43,
    maxDurSec: 0.49,
    invoke: (r, o) => buildSteleBrazierIgniteVoice(r, { alertedEnemies: true, ...o }),
  },
  {
    name: 'buildFloorDescendVoice (normal F2)',
    maxPeakGain: 0.25,
    minDurSec: 0.44,
    maxDurSec: 0.48,
    invoke: (r, o) => buildFloorDescendVoice(r, { floor: 2, isBossFloor: false, ...o }),
  },
  {
    name: 'buildFloorDescendVoice (boss F5)',
    maxPeakGain: 0.25,
    minDurSec: 0.44,
    maxDurSec: 0.48,
    invoke: (r, o) => buildFloorDescendVoice(r, { floor: 5, isBossFloor: true, ...o }),
  },
  {
    name: 'buildEliteTrialVoice (enter)',
    maxPeakGain: 0.25,
    minDurSec: 0.43,
    maxDurSec: 0.47,
    invoke: (r, o) => buildEliteTrialVoice(r, { kind: 'enter', ...o }),
  },
  {
    name: 'buildEliteTrialVoice (accept)',
    maxPeakGain: 0.25,
    minDurSec: 0.43,
    maxDurSec: 0.47,
    invoke: (r, o) => buildEliteTrialVoice(r, { kind: 'accept', ...o }),
  },
  {
    name: 'buildEliteTrialVoice (decline)',
    maxPeakGain: 0.25,
    minDurSec: 0.43,
    maxDurSec: 0.47,
    invoke: (r, o) => buildEliteTrialVoice(r, { kind: 'decline', ...o }),
  },
];

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TRAP_KINDS: readonly TrapTriggerKind[] = ['spike_plate', 'ember_vent', 'corrode_snare'];
const ALL_LANDMARK_KINDS: readonly LandmarkRitualKind[] = [
  'sanctuary_enter',
  'sanctuary_kindle',
  'sanctuary_meditate',
  'vault_enter',
  'altar_enter',
  'altar_blood_pact',
];
const ALL_ELITE_TRIAL_KINDS: readonly EliteTrialVoiceKind[] = ['enter', 'accept', 'decline'];

// =============================================================================
// Test Suites
// =============================================================================

describe('Procedural Event Voice Builders (Track 2.3 + Track 3)', () => {
  describe('Universal WebAudio spec, registration, timing & headroom invariants', () => {
    for (const entry of ALL_EVENT_VOICE_BUILDERS) {
      it(`${entry.name}: passes normal-mode spec, registration, duration & headroom checks at 44100Hz`, () => {
        const harness = createHarness({ sampleRate: 44100, startTimeSec: 2.5 });
        const result = entry.invoke(harness.resources);

        assertVoiceSpecCompliance(harness, result, entry.maxPeakGain);

        const duration = result.endTimeSec - harness.resources.startTimeSec;
        expect(duration).toBeGreaterThanOrEqual(entry.minDurSec);
        expect(duration).toBeLessThanOrEqual(entry.maxDurSec);
      });

      it(`${entry.name}: enforces Nyquist bounds at low 8000Hz and extreme sampleRates (0, -1, 96000, NaN)`, () => {
        for (const sr of [8000, 0, -1, 96000, Number.NaN]) {
          const harness = createHarness({ sampleRate: sr, startTimeSec: 0.5 });
          const result = entry.invoke(harness.resources);

          assertVoiceSpecCompliance(harness, result, entry.maxPeakGain);
        }
      });

      it(`${entry.name}: supports reducedStimulus with gentler peak gain (~0.55x–0.70x) & warmer LP filter`, () => {
        const normalHarness = createHarness({ sampleRate: 44100, startTimeSec: 1.0 });
        const normalResult = entry.invoke(normalHarness.resources, { reducedStimulus: false });
        const normalPeak = computeInstantaneousPeakGain(
          normalHarness,
          1.0,
          normalResult.endTimeSec,
        );
        const normalLpHz = getMasterLowpassInitialHz(normalHarness);

        const calmHarness = createHarness({ sampleRate: 44100, startTimeSec: 1.0 });
        const calmResult = entry.invoke(calmHarness.resources, { reducedStimulus: true });
        assertVoiceSpecCompliance(calmHarness, calmResult, entry.maxPeakGain);

        const calmPeak = computeInstantaneousPeakGain(calmHarness, 1.0, calmResult.endTimeSec);
        const calmLpHz = getMasterLowpassInitialHz(calmHarness);

        expect(calmPeak).toBeLessThanOrEqual(normalPeak * 0.7);
        expect(calmPeak).toBeGreaterThanOrEqual(normalPeak * 0.54);
        expect(calmLpHz).toBeLessThan(normalLpHz * 0.8);

        // Verify gainScale attenuation (~0.5x instantaneous peak; slight >0.5x on overlapping tails decaying to fixed -80dB floor)
        const halfHarness = createHarness({ sampleRate: 44100, startTimeSec: 1.0 });
        const halfResult = entry.invoke(halfHarness.resources, { gainScale: 0.5 });
        assertVoiceSpecCompliance(halfHarness, halfResult, entry.maxPeakGain);
        const halfPeak = computeInstantaneousPeakGain(halfHarness, 1.0, halfResult.endTimeSec);
        expect(halfPeak / normalPeak).toBeGreaterThanOrEqual(0.49);
        expect(halfPeak / normalPeak).toBeLessThanOrEqual(0.54);
      });

      it(`${entry.name}: degrades gracefully with null, undefined, 0-duration, 0-length, and ultra-short noise buffers`, () => {
        const nullHarness = createHarness({
          whiteNoiseDurationSec: null,
          pinkNoiseDurationSec: null,
          startTimeSec: 0.25,
        });
        const nullResult = entry.invoke(nullHarness.resources);
        assertVoiceSpecCompliance(nullHarness, nullResult, entry.maxPeakGain);
        expect(nullHarness.ctx.createdBufferSources.length).toBe(0);
        expect(nullHarness.ctx.createdOscillators.length).toBeGreaterThan(0);

        const undefinedHarness = createHarness({
          whiteNoiseBuffer: undefined,
          pinkNoiseBuffer: undefined,
          startTimeSec: 0.25,
        });
        const undefinedResult = entry.invoke(undefinedHarness.resources);
        assertVoiceSpecCompliance(undefinedHarness, undefinedResult, entry.maxPeakGain);
        expect(undefinedHarness.ctx.createdBufferSources.length).toBe(0);

        const zeroDurHarness = createHarness({
          whiteNoiseBuffer: new MockAudioBuffer(0, 44100, 'white-zero-dur'),
          pinkNoiseBuffer: new MockAudioBuffer(0, 44100, 'pink-zero-dur'),
          startTimeSec: 0.25,
        });
        const zeroDurResult = entry.invoke(zeroDurHarness.resources);
        assertVoiceSpecCompliance(zeroDurHarness, zeroDurResult, entry.maxPeakGain);
        expect(zeroDurHarness.ctx.createdBufferSources.length).toBe(0);

        const zeroLenPosDurHarness = createHarness({
          whiteNoiseBuffer: new MockAudioBuffer(1.0, 44100, 'white-zero-len', 0),
          pinkNoiseBuffer: new MockAudioBuffer(1.0, 44100, 'pink-zero-len', 0),
          startTimeSec: 0.25,
        });
        const zeroLenPosDurResult = entry.invoke(zeroLenPosDurHarness.resources);
        assertVoiceSpecCompliance(zeroLenPosDurHarness, zeroLenPosDurResult, entry.maxPeakGain);
        expect(zeroLenPosDurHarness.ctx.createdBufferSources.length).toBe(0);

        // Primary unusable (0-duration or 0-length) falls back to valid secondary buffer
        const fallbackCases: readonly {
          readonly white: MockAudioBuffer | null | undefined;
          readonly pink: MockAudioBuffer | null | undefined;
          readonly expectedLabel: string;
        }[] = [
          {
            white: new MockAudioBuffer(0, 44100, 'white-zero-dur'),
            pink: new MockAudioBuffer(1.5, 44100, 'pink-valid'),
            expectedLabel: 'pink-valid',
          },
          {
            white: new MockAudioBuffer(1.0, 44100, 'white-zero-len', 0),
            pink: new MockAudioBuffer(1.5, 44100, 'pink-valid'),
            expectedLabel: 'pink-valid',
          },
          {
            white: new MockAudioBuffer(1.5, 44100, 'white-valid'),
            pink: new MockAudioBuffer(0, 44100, 'pink-zero-dur'),
            expectedLabel: 'white-valid',
          },
          {
            white: new MockAudioBuffer(1.5, 44100, 'white-valid'),
            pink: new MockAudioBuffer(1.0, 44100, 'pink-zero-len', 0),
            expectedLabel: 'white-valid',
          },
        ];
        for (const fc of fallbackCases) {
          const fbHarness = createHarness({
            whiteNoiseBuffer: fc.white,
            pinkNoiseBuffer: fc.pink,
            startTimeSec: 0.25,
          });
          const fbResult = entry.invoke(fbHarness.resources);
          assertVoiceSpecCompliance(fbHarness, fbResult, entry.maxPeakGain);
          expect(fbHarness.ctx.createdBufferSources.length).toBeGreaterThan(0);
          for (const src of fbHarness.ctx.createdBufferSources) {
            expect(src.buffer?.label).toBe(fc.expectedLabel);
          }
        }

        const shortHarness = createHarness({
          whiteNoiseDurationSec: 0.015,
          pinkNoiseDurationSec: 0.015,
          startTimeSec: 0.25,
        });
        const shortResult = entry.invoke(shortHarness.resources);
        assertVoiceSpecCompliance(shortHarness, shortResult, entry.maxPeakGain);

        // R24-3: sub-1ms buffers must skip noise allocation entirely; 2ms buffers must keep envelopes <= start + dur
        const sub1msHarness = createHarness({
          whiteNoiseDurationSec: 0.0005,
          pinkNoiseDurationSec: 0.0005,
          startTimeSec: 0.25,
        });
        const sub1msResult = entry.invoke(sub1msHarness.resources);
        assertVoiceSpecCompliance(sub1msHarness, sub1msResult, entry.maxPeakGain);
        expect(
          sub1msHarness.ctx.createdBufferSources,
          `${entry.name} R24-3: sub-1ms noise buffers must allocate 0 buffer sources`,
        ).toHaveLength(0);

        const twoMsHarness = createHarness({
          whiteNoiseDurationSec: 0.002,
          pinkNoiseDurationSec: 0.002,
          startTimeSec: 0.25,
        });
        const twoMsResult = entry.invoke(twoMsHarness.resources);
        assertVoiceSpecCompliance(twoMsHarness, twoMsResult, entry.maxPeakGain);
        if (shortHarness.ctx.createdBufferSources.length > 0) {
          expect(
            twoMsHarness.ctx.createdBufferSources.length,
            `${entry.name} R25-7: 2ms buffer must actually allocate noise sources when 15ms buffer does`,
          ).toBeGreaterThan(0);
        }
        let checkedGainEvents = 0;
        let checkedFilterEvents = 0;
        for (const bufSrc of twoMsHarness.ctx.createdBufferSources) {
          const bufEnd = (bufSrc.startTime ?? 0.25) + (bufSrc.startDuration ?? 0.002) + 1e-6;
          for (const target of bufSrc.connections) {
            if (target instanceof MockBiquadFilterNode) {
              for (const ev of target.frequency.events) {
                checkedFilterEvents += 1;
                expect(
                  ev.time,
                  `${entry.name} R24-3: 2ms buffer filter sweep must not exceed buffer end`,
                ).toBeLessThanOrEqual(bufEnd);
              }
              for (const gainTarget of target.connections) {
                if (gainTarget instanceof MockGainNode) {
                  for (const ev of gainTarget.gain.events) {
                    checkedGainEvents += 1;
                    expect(
                      ev.time,
                      `${entry.name} R24-3: 2ms buffer gain ramp must not exceed buffer end`,
                    ).toBeLessThanOrEqual(bufEnd);
                  }
                }
              }
            } else if (target instanceof MockGainNode) {
              for (const ev of target.gain.events) {
                checkedGainEvents += 1;
                expect(
                  ev.time,
                  `${entry.name} R24-3: 2ms buffer direct gain ramp must not exceed buffer end`,
                ).toBeLessThanOrEqual(bufEnd);
              }
              for (const filterTarget of target.connections) {
                if (filterTarget instanceof MockBiquadFilterNode) {
                  for (const ev of filterTarget.frequency.events) {
                    checkedFilterEvents += 1;
                    expect(
                      ev.time,
                      `${entry.name} R24-3: 2ms buffer post-gain filter sweep must not exceed buffer end`,
                    ).toBeLessThanOrEqual(bufEnd);
                  }
                }
              }
            }
          }
        }
        if (twoMsHarness.ctx.createdBufferSources.length > 0) {
          expect(
            checkedGainEvents,
            `${entry.name} R25-7: 2ms buffer verification must inspect >= 1 gain envelope event (no vacuous pass)`,
          ).toBeGreaterThan(0);
          expect(
            checkedFilterEvents,
            `${entry.name} R25-7: 2ms buffer verification must inspect >= 1 filter frequency event (no vacuous pass)`,
          ).toBeGreaterThan(0);
        }
      });

      it(`${entry.name}: sanitizes non-finite gainScale, -0, startTimeSec, and extreme rng values safely`, () => {
        const badGainValues = [
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          -3,
          -0,
          0,
          12,
        ];
        for (const badGain of badGainValues) {
          const harness = createHarness({
            startTimeSec: Number.NaN,
            rng: () => Number.NaN,
          });
          const result = entry.invoke(harness.resources, { gainScale: badGain });
          assertVoiceSpecCompliance(harness, result, entry.maxPeakGain);
        }

        const badRngs: readonly (() => number)[] = [
          () => -1,
          () => Number.POSITIVE_INFINITY,
          () => Number.NEGATIVE_INFINITY,
          () => 5.5,
        ];
        for (const badRng of badRngs) {
          const harness = createHarness({
            startTimeSec: 0.5,
            rng: badRng,
          });
          const result = entry.invoke(harness.resources, { gainScale: 0.5 });
          assertVoiceSpecCompliance(harness, result, entry.maxPeakGain);
          for (const src of harness.ctx.createdBufferSources) {
            expect(src.startOffset).not.toBeNull();
            expect(src.startOffset!).toBeGreaterThanOrEqual(0);
          }
        }

        const badTimes = [-5, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
        for (const badTime of badTimes) {
          const harness = createHarness({
            startTimeSec: badTime,
            rng: () => 5.5,
          });
          const result = entry.invoke(harness.resources, { gainScale: 0.5 });
          assertVoiceSpecCompliance(harness, result, entry.maxPeakGain);
          for (const osc of harness.ctx.createdOscillators) {
            expect(osc.startTime).toBeGreaterThanOrEqual(0);
          }
        }
      });
    }
  });

  describe('WuXing 5-Element Spectral Distinctiveness', () => {
    const elementBuilders: readonly {
      readonly name: string;
      readonly build: (resources: ProceduralVoiceResources, element: ElementId) => EventVoiceResult;
    }[] = [
      {
        name: 'buildShieldGainVoice',
        build: (r, el) => buildShieldGainVoice(r, { element: el }),
      },
      {
        name: 'buildBuffGainVoice',
        build: (r, el) => buildBuffGainVoice(r, { element: el }),
      },
      {
        name: 'buildBossChargeVoice',
        build: (r, el) => buildBossChargeVoice(r, { element: el }),
      },
      {
        name: 'buildBossElementShiftVoice',
        build: (r, el) => buildBossElementShiftVoice(r, { toElement: el }),
      },
      {
        name: 'buildBossInterruptPayoffVoice',
        build: (r, el) => buildBossInterruptPayoffVoice(r, { element: el }),
      },
      {
        name: 'buildEvadeWhooshVoice',
        build: (r, el) => buildEvadeWhooshVoice(r, { element: el }),
      },
      {
        name: 'buildBossSummonVoice',
        build: (r, el) => buildBossSummonVoice(r, { element: el }),
      },
    ];

    for (const builder of elementBuilders) {
      it(`${builder.name}: produces 5 pairwise-distinct WuXing spectral signatures across all 5 ElementIds`, () => {
        const signatures = new Set<string>();
        const oscSignatures = new Set<string>();
        const filterSignatures = new Set<string>();

        for (const el of ALL_ELEMENTS) {
          const harness = createHarness({ sampleRate: 44100, startTimeSec: 0 });
          const result = builder.build(harness.resources, el);
          assertVoiceSpecCompliance(harness, result, 0.3);

          const oscKey = harness.ctx.createdOscillators
            .map((o) => o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->'))
            .join('|');
          const filterKey = harness.ctx.createdFilters
            .map((f) => `${f.type}:${Math.round(f.frequency.value)}`)
            .join('|');

          oscSignatures.add(oscKey);
          filterSignatures.add(filterKey);
          signatures.add(`${oscKey}##${filterKey}`);
        }

        expect(signatures.size).toBe(5);
        expect(oscSignatures.size).toBe(5);
        expect(filterSignatures.size).toBe(5);
      });

      it(`${builder.name}: safely falls back when element is omitted, invalid, or prototype-polluted at runtime`, () => {
        const omittedHarness = createHarness({ startTimeSec: 0 });
        const omittedRes = builder.build(
          omittedHarness.resources,
          undefined as unknown as ElementId,
        );
        assertVoiceSpecCompliance(omittedHarness, omittedRes, 0.3);
        const neutralOscFreqs = omittedHarness.ctx.createdOscillators.map((o) => o.frequency.value);

        const invalidInputs = ['invalid-element', '__proto__', 'constructor', 'toString'];
        for (const rawInput of invalidInputs) {
          const invalidHarness = createHarness({ startTimeSec: 0 });
          const invalidRes = builder.build(
            invalidHarness.resources,
            rawInput as unknown as ElementId,
          );
          assertVoiceSpecCompliance(invalidHarness, invalidRes, 0.3);
          expect(invalidHarness.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
            neutralOscFreqs,
          );
        }
      });
    }
  });

  describe('Acoustic Craft & Variant Distinctions', () => {
    it('buildVictoryFanfareVoice: normal D4->F4->A4->D5 arpeggio vs richer isFinalBoss 5-note harmonic bloom + bronze swell', () => {
      const normalH = createHarness({ startTimeSec: 0 });
      const normalRes = buildVictoryFanfareVoice(normalH.resources, { isFinalBoss: false });
      const normalFreqs = normalH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));

      // Contains D4 (294), F4 (349), A4 (440), D5 (587)
      expect(normalFreqs).toContain(294);
      expect(normalFreqs).toContain(349);
      expect(normalFreqs).toContain(440);
      expect(normalFreqs).toContain(587);

      const finalH = createHarness({ startTimeSec: 0 });
      const finalRes = buildVictoryFanfareVoice(finalH.resources, { isFinalBoss: true });
      const finalFreqs = finalH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));

      // Final boss adds C5 (523), bronze swell partials (D3 147, A3 220, ~313), and A5 (880) crown
      expect(finalFreqs).toContain(523);
      expect(finalFreqs).toContain(147);
      expect(finalFreqs).toContain(220);
      expect(finalFreqs).toContain(880);
      expect(finalH.ctx.createdOscillators.length).toBeGreaterThan(
        normalH.ctx.createdOscillators.length,
      );
      expect(finalRes.endTimeSec).toBeGreaterThan(normalRes.endTimeSec);
      expect(finalRes.endTimeSec).toBeLessThanOrEqual(1.85);
    });

    it('buildDefeatStingerVoice: solemn descending D4->C4->A3 + low A2 toll under dark LP veil', () => {
      const h = createHarness({ startTimeSec: 0 });
      const res = buildDefeatStingerVoice(h.resources);
      const freqs = h.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));

      expect(freqs).toContain(294); // D4
      expect(freqs).toContain(262); // C4
      expect(freqs).toContain(220); // A3
      expect(freqs).toContain(110); // A2 muted low stone toll
      expect(getMasterLowpassInitialHz(h)).toBeLessThanOrEqual(1300);
      expect(res.endTimeSec).toBeGreaterThanOrEqual(1.1);
      expect(res.endTimeSec).toBeLessThanOrEqual(1.3);
    });

    it('buildShieldGainVoice: warm rising perfect fifth (3:2 ratio) + filtered shimmer', () => {
      const h = createHarness({ startTimeSec: 0 });
      buildShieldGainVoice(h.resources);
      const rootHz = h.ctx.createdOscillators[0]!.frequency.value;
      const fifthHz = h.ctx.createdOscillators[1]!.frequency.value;

      expect(fifthHz / rootHz).toBeCloseTo(1.5, 2);
      expect(h.ctx.createdOscillators[1]!.startTime!).toBeGreaterThan(
        h.ctx.createdOscillators[0]!.startTime!,
      );
      expect(h.ctx.createdBufferSources.length).toBe(1);
    });

    it('buildBuffGainVoice: clearly ascending 3-step hearth-chime distinct from downcast weakness-add', () => {
      const h = createHarness({ startTimeSec: 0 });
      buildBuffGainVoice(h.resources, { statusId: 'ember' });

      const stepOscs = h.ctx.createdOscillators.slice(0, 3);
      expect(stepOscs.length).toBe(3);
      expect(stepOscs[1]!.frequency.value).toBeGreaterThan(stepOscs[0]!.frequency.value);
      expect(stepOscs[2]!.frequency.value).toBeGreaterThan(stepOscs[1]!.frequency.value);
      expect(stepOscs[1]!.startTime!).toBeGreaterThan(stepOscs[0]!.startTime!);
      expect(stepOscs[2]!.startTime!).toBeGreaterThan(stepOscs[1]!.startTime!);
      // Significantly warmer/brighter than weakness-add's dark 700Hz LP cap
      expect(getMasterLowpassInitialHz(h)).toBeGreaterThan(1500);

      // Default positive buff vs ember buff both ascend cleanly with distinct hearth tuning
      const genericH = createHarness({ startTimeSec: 0 });
      buildBuffGainVoice(genericH.resources);
      const genericOscs = genericH.ctx.createdOscillators.slice(0, 3);
      expect(genericOscs[1]!.frequency.value).toBeGreaterThan(genericOscs[0]!.frequency.value);
      expect(genericOscs[2]!.frequency.value).toBeGreaterThan(genericOscs[1]!.frequency.value);
      expect(genericOscs[0]!.frequency.value).not.toBe(stepOscs[0]!.frequency.value);
    });

    it('buildBossChargeVoice: rising pitch bow tension + rising LP filter + WuXing BP resonance', () => {
      const h = createHarness({ startTimeSec: 0 });
      buildBossChargeVoice(h.resources, { element: 'fire' });

      const bowOsc = h.ctx.createdOscillators[0]!;
      const bowVals = bowOsc.frequency.getAllScheduledValues();
      expect(bowVals[bowVals.length - 1]!).toBeGreaterThan(bowOsc.frequency.value);

      const masterLp = h.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
      const lpVals = masterLp.frequency.getAllScheduledValues();
      expect(lpVals[lpVals.length - 1]!).toBeGreaterThan(masterLp.frequency.value);

      const bp = h.ctx.createdFilters.find((f) => f.type === 'bandpass');
      expect(bp).toBeDefined();
    });

    it('buildBossElementShiftVoice: glides into target element anchor frequency', () => {
      const metalH = createHarness({ startTimeSec: 0 });
      buildBossElementShiftVoice(metalH.resources, { toElement: 'metal' });
      const metalPivotVals = metalH.ctx.createdOscillators[0]!.frequency.getAllScheduledValues();
      expect(Math.round(metalPivotVals[metalPivotVals.length - 1]!)).toBe(587); // D5

      const earthH = createHarness({ startTimeSec: 0 });
      buildBossElementShiftVoice(earthH.resources, { toElement: 'earth' });
      const earthPivotVals = earthH.ctx.createdOscillators[0]!.frequency.getAllScheduledValues();
      expect(Math.round(earthPivotVals[earthPivotVals.length - 1]!)).toBe(294); // D4
    });

    it('buildBossInterruptPayoffVoice: ascending triumphant crystalline fifth interval', () => {
      const h = createHarness({ startTimeSec: 0 });
      buildBossInterruptPayoffVoice(h.resources, { element: 'water' });
      const step1 = h.ctx.createdOscillators[0]!;
      const step2 = h.ctx.createdOscillators[1]!;

      expect(step2.startTime!).toBeGreaterThan(step1.startTime!);
      expect(step2.frequency.value / step1.frequency.value).toBeCloseTo(1.5, 2);
    });

    it('buildBlockedThudVoice: wall single tap (~0.09s) vs rejected double-tap (~0.12s), both <= 0.14 peak', () => {
      const wallH = createHarness({ startTimeSec: 0 });
      const wallRes = buildBlockedThudVoice(wallH.resources, { kind: 'wall' });
      const wallPeak = computeInstantaneousPeakGain(wallH, 0, wallRes.endTimeSec);

      const rejH = createHarness({ startTimeSec: 0 });
      const rejRes = buildBlockedThudVoice(rejH.resources, { kind: 'rejected' });
      const rejPeak = computeInstantaneousPeakGain(rejH, 0, rejRes.endTimeSec);

      expect(wallH.ctx.createdOscillators.length).toBe(1);
      expect(rejH.ctx.createdOscillators.length).toBe(2);
      expect(rejH.ctx.createdOscillators[1]!.startTime!).toBeGreaterThan(
        rejH.ctx.createdOscillators[0]!.startTime!,
      );
      expect(rejRes.endTimeSec).toBeGreaterThan(wallRes.endTimeSec);
      expect(wallPeak).toBeLessThanOrEqual(0.14);
      expect(rejPeak).toBeLessThanOrEqual(0.14);
    });

    it('buildEncounterStartVoice: distinct normal, elite bronze accent, boss, and enemy ambush double-pulse', () => {
      const normalH = createHarness({ startTimeSec: 0 });
      const normalRes = buildEncounterStartVoice(normalH.resources, {
        tier: 'normal',
        initiatedBy: 'player',
      });

      const eliteH = createHarness({ startTimeSec: 0 });
      const eliteRes = buildEncounterStartVoice(eliteH.resources, {
        tier: 'elite',
        initiatedBy: 'player',
      });

      const ambushH = createHarness({ startTimeSec: 0 });
      const ambushRes = buildEncounterStartVoice(ambushH.resources, {
        tier: 'normal',
        initiatedBy: 'enemy',
      });

      // Elite has deeper bronze accent oscillators and longer sustain than normal
      expect(eliteH.ctx.createdOscillators.length).toBeGreaterThan(
        normalH.ctx.createdOscillators.length,
      );
      expect(eliteRes.endTimeSec).toBeGreaterThan(normalRes.endTimeSec);
      expect(eliteH.ctx.createdOscillators[0]!.frequency.value).toBeLessThan(
        normalH.ctx.createdOscillators[0]!.frequency.value,
      );

      // Enemy ambush has urgent double-pulse (2 noise snaps + staggered drum hits)
      expect(ambushH.ctx.createdBufferSources.length).toBe(2);
      expect(ambushH.ctx.createdBufferSources[1]!.startTime!).toBeGreaterThan(
        ambushH.ctx.createdBufferSources[0]!.startTime!,
      );
      expect(ambushRes.endTimeSec).toBeGreaterThan(normalRes.endTimeSec);

      // Elite enemy ambush combines urgent double-pulse with deeper bronze ritual accent
      const eliteAmbushH = createHarness({ startTimeSec: 0 });
      const eliteAmbushRes = buildEncounterStartVoice(eliteAmbushH.resources, {
        tier: 'elite',
        initiatedBy: 'enemy',
      });
      assertVoiceSpecCompliance(eliteAmbushH, eliteAmbushRes, 0.3);
      expect(eliteAmbushH.ctx.createdBufferSources.length).toBe(2);
      expect(eliteAmbushH.ctx.createdOscillators.length).toBeGreaterThan(
        ambushH.ctx.createdOscillators.length,
      );
      expect(eliteAmbushRes.endTimeSec).toBeGreaterThan(ambushRes.endTimeSec);
    });

    it('buildVaultAlarmVoice: plunder resonant double bronze warning (~0.42s) vs chase taut alert ping (~0.24s)', () => {
      const plunderH = createHarness({ startTimeSec: 0 });
      const plunderRes = buildVaultAlarmVoice(plunderH.resources, { kind: 'plunder' });

      const chaseH = createHarness({ startTimeSec: 0 });
      const chaseRes = buildVaultAlarmVoice(chaseH.resources, { kind: 'chase' });

      expect(plunderRes.endTimeSec).toBeGreaterThan(chaseRes.endTimeSec);
      expect(plunderH.ctx.createdBufferSources.length).toBe(2);
      expect(chaseH.ctx.createdBufferSources.length).toBe(1);
      expect(chaseH.ctx.createdOscillators[0]!.frequency.value).toBeGreaterThan(
        plunderH.ctx.createdOscillators[0]!.frequency.value,
      );
    });

    it('buildCorrodeTideSurgeVoice: prioritizes pinkNoiseBuffer with crest-and-ebb BP sweep + low water-bell', () => {
      const h = createHarness({ startTimeSec: 0 });
      buildCorrodeTideSurgeVoice(h.resources);

      expect(h.ctx.createdBufferSources.length).toBe(1);
      expect(h.ctx.createdBufferSources[0]!.buffer).toBe(h.pinkNoiseBuffer);

      const bp = h.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      const bpVals = bp.frequency.getAllScheduledValues();
      // Sweeps up from ~280Hz to crest ~1080Hz then ebbs down to ~340Hz
      const maxBp = Math.max(...bpVals);
      expect(maxBp).toBeGreaterThan(bp.frequency.value * 2);
      expect(bpVals[bpVals.length - 1]!).toBeLessThan(maxBp);

      // Low water-bell undertone around D3 (147Hz)
      const oscFreqs = h.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(oscFreqs).toContain(147);

      // Falls back to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFallbackH = createHarness({
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const whiteFallbackRes = buildCorrodeTideSurgeVoice(whiteFallbackH.resources);
      assertVoiceSpecCompliance(whiteFallbackH, whiteFallbackRes, 0.3);
      expect(whiteFallbackH.ctx.createdBufferSources.length).toBe(1);
      expect(whiteFallbackH.ctx.createdBufferSources[0]!.buffer).toBe(
        whiteFallbackH.whiteNoiseBuffer,
      );
    });

    it('buildWaitSettleVoice: ultra-subtle calm stone/breath settle (~0.10s, peak <= 0.08)', () => {
      const h = createHarness({ startTimeSec: 0 });
      const res = buildWaitSettleVoice(h.resources);
      const peak = computeInstantaneousPeakGain(h, 0, res.endTimeSec);

      expect(res.endTimeSec).toBeGreaterThanOrEqual(0.08);
      expect(res.endTimeSec).toBeLessThanOrEqual(0.13);
      expect(peak).toBeLessThanOrEqual(0.08);
    });

    it('primary 0-duration, 0-length, or undefined noise buffer falls back to valid secondary buffer on buildShieldGainVoice and buildCorrodeTideSurgeVoice', () => {
      const badBuffers: readonly (MockAudioBuffer | undefined)[] = [
        new MockAudioBuffer(0, 44100, 'zero-dur'),
        new MockAudioBuffer(1.0, 44100, 'zero-len-pos-dur', 0),
        undefined,
      ];

      for (const badPrimary of badBuffers) {
        // buildShieldGainVoice prefers whiteNoiseBuffer, falls back to pinkNoiseBuffer
        const validPink = new MockAudioBuffer(1.5, 44100, 'valid-pink');
        const shieldH = createHarness({
          startTimeSec: 0,
          whiteNoiseBuffer: badPrimary,
          pinkNoiseBuffer: validPink,
        });
        const shieldRes = buildShieldGainVoice(shieldH.resources, { element: 'metal' });
        assertVoiceSpecCompliance(shieldH, shieldRes, 0.3);
        expect(shieldH.ctx.createdBufferSources.length).toBe(1);
        expect(shieldH.ctx.createdBufferSources[0]!.buffer).toBe(validPink);

        // buildCorrodeTideSurgeVoice prefers pinkNoiseBuffer, falls back to whiteNoiseBuffer
        const validWhite = new MockAudioBuffer(1.5, 44100, 'valid-white');
        const tideH = createHarness({
          startTimeSec: 0,
          pinkNoiseBuffer: badPrimary,
          whiteNoiseBuffer: validWhite,
        });
        const tideRes = buildCorrodeTideSurgeVoice(tideH.resources);
        assertVoiceSpecCompliance(tideH, tideRes, 0.3);
        expect(tideH.ctx.createdBufferSources.length).toBe(1);
        expect(tideH.ctx.createdBufferSources[0]!.buffer).toBe(validWhite);
      }
    });

    it('handles prototype-polluted and invalid runtime option strings safely across statusId, tier, kind, and initiatedBy', () => {
      const poisonedStrings = ['__proto__', 'constructor', 'toString', 'unexpected-value'];

      for (const bad of poisonedStrings) {
        const buffH = createHarness({ startTimeSec: 0 });
        const buffRes = buildBuffGainVoice(buffH.resources, {
          statusId: bad,
          element: bad as unknown as ElementId,
        });
        assertVoiceSpecCompliance(buffH, buffRes, 0.3);

        const encounterH = createHarness({ startTimeSec: 0 });
        const encounterRes = buildEncounterStartVoice(encounterH.resources, {
          tier: bad as unknown as 'normal',
          initiatedBy: bad as unknown as 'player',
        });
        assertVoiceSpecCompliance(encounterH, encounterRes, 0.3);

        const thudH = createHarness({ startTimeSec: 0 });
        const thudRes = buildBlockedThudVoice(thudH.resources, {
          kind: bad as unknown as 'wall',
        });
        assertVoiceSpecCompliance(thudH, thudRes, 0.14);

        const alarmH = createHarness({ startTimeSec: 0 });
        const alarmRes = buildVaultAlarmVoice(alarmH.resources, {
          kind: bad as unknown as 'plunder',
        });
        assertVoiceSpecCompliance(alarmH, alarmRes, 0.3);

        const trapH = createHarness({ startTimeSec: 0 });
        const trapRes = buildTrapTriggerVoice(trapH.resources, {
          kind: bad as unknown as TrapTriggerKind,
        });
        assertVoiceSpecCompliance(trapH, trapRes, 0.3);

        const landmarkH = createHarness({ startTimeSec: 0 });
        const landmarkRes = buildLandmarkRitualVoice(landmarkH.resources, {
          kind: bad as unknown as LandmarkRitualKind,
        });
        assertVoiceSpecCompliance(landmarkH, landmarkRes, 0.28);

        const summonH = createHarness({ startTimeSec: 0 });
        const summonRes = buildBossSummonVoice(summonH.resources, {
          element: bad as unknown as ElementId,
        });
        assertVoiceSpecCompliance(summonH, summonRes, 0.24);
      }
    });

    it('buildTrapTriggerVoice: 3 pairwise-distinct acoustic silhouettes (spike_plate, ember_vent, corrode_snare) in normal & calm modes', () => {
      const normalOscSigs = new Set<string>();
      const normalFilterSigs = new Set<string>();
      const calmOscSigs = new Set<string>();
      const calmFilterSigs = new Set<string>();

      for (const kind of ALL_TRAP_KINDS) {
        const normalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const normalRes = buildTrapTriggerVoice(normalH.resources, { kind });
        assertVoiceSpecCompliance(normalH, normalRes, 0.3);

        normalOscSigs.add(
          normalH.ctx.createdOscillators
            .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
        normalFilterSigs.add(
          normalH.ctx.createdFilters
            .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );

        const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const calmRes = buildTrapTriggerVoice(calmH.resources, { kind, reducedStimulus: true });
        assertVoiceSpecCompliance(calmH, calmRes, 0.3);

        calmOscSigs.add(
          calmH.ctx.createdOscillators
            .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
        calmFilterSigs.add(
          calmH.ctx.createdFilters
            .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
      }

      expect(normalOscSigs.size).toBe(3);
      expect(normalFilterSigs.size).toBe(3);
      expect(calmOscSigs.size).toBe(3);
      expect(calmFilterSigs.size).toBe(3);

      // spike_plate: highpass metallic burst + ~1180Hz fundamental + ~3120Hz inharmonic overtone
      const spikeH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const spikeRes = buildTrapTriggerVoice(spikeH.resources, { kind: 'spike_plate' });
      expect(spikeH.ctx.createdFilters.some((f) => f.type === 'highpass')).toBe(true);
      const spikeFreqs = spikeH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(spikeFreqs).toContain(1180);
      expect(spikeFreqs).toContain(3120);
      expect(spikeRes.endTimeSec).toBeGreaterThanOrEqual(0.18);
      expect(spikeRes.endTimeSec).toBeLessThanOrEqual(0.24);

      // spike_plate reducedStimulus trims harsh 3120Hz overtone gain more deeply than fundamental
      const spikeCalmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      buildTrapTriggerVoice(spikeCalmH.resources, { kind: 'spike_plate', reducedStimulus: true });
      const normalOvertoneOsc = spikeH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 3120,
      )!;
      const calmOvertoneOsc = spikeCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 3120,
      )!;
      expect(normalOvertoneOsc).toBeDefined();
      expect(calmOvertoneOsc).toBeDefined();
      const normalOvertoneGain = Math.max(
        ...(normalOvertoneOsc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      const calmOvertoneGain = Math.max(
        ...(calmOvertoneOsc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmOvertoneGain).toBeLessThan(normalOvertoneGain * 0.5);

      // ember_vent: warm low-mid thump 170->78Hz + sweeping bandpass noise 1500->480Hz
      const emberH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const emberRes = buildTrapTriggerVoice(emberH.resources, { kind: 'ember_vent' });
      const emberThump = emberH.ctx.createdOscillators[0]!;
      const emberThumpVals = emberThump.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(emberThumpVals[0]).toBe(170);
      expect(emberThumpVals[emberThumpVals.length - 1]).toBe(78);
      const emberBp = emberH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      const emberBpVals = emberBp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(emberBpVals[0]).toBe(1500);
      expect(emberBpVals[emberBpVals.length - 1]).toBe(480);
      expect(emberRes.endTimeSec).toBeGreaterThanOrEqual(0.24);
      expect(emberRes.endTimeSec).toBeLessThanOrEqual(0.32);

      // corrode_snare: downward triangle snap 310->155Hz + tight-Q bandpass hiss 980->420Hz
      const snareH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const snareRes = buildTrapTriggerVoice(snareH.resources, { kind: 'corrode_snare' });
      const snareTri = snareH.ctx.createdOscillators.find((o) => o.type === 'triangle')!;
      const snareTriVals = snareTri.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(snareTriVals[0]).toBe(310);
      expect(snareTriVals[snareTriVals.length - 1]).toBe(155);
      const snareBp = snareH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      const snareBpVals = snareBp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(snareBpVals[0]).toBe(980);
      expect(snareBpVals[snareBpVals.length - 1]).toBe(420);
      expect(snareBp.Q.value).toBeGreaterThanOrEqual(3.0);
      expect(snareRes.endTimeSec).toBeGreaterThanOrEqual(0.22);
      expect(snareRes.endTimeSec).toBeLessThanOrEqual(0.28);

      // Unknown / omitted kind falls back cleanly to spike_plate
      const omittedH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      buildTrapTriggerVoice(omittedH.resources);
      const unknownH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      buildTrapTriggerVoice(unknownH.resources, {
        kind: 'invalid_trap' as unknown as TrapTriggerKind,
      });
      expect(omittedH.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
        spikeH.ctx.createdOscillators.map((o) => o.frequency.value),
      );
      expect(unknownH.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
        spikeH.ctx.createdOscillators.map((o) => o.frequency.value),
      );
    });

    it('buildEvadeWhooshVoice: silk breeze BP sweep (920->360Hz) + whisper sine (420->260Hz), <= 0.25s, single calm layer <= 650Hz', () => {
      const normalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const normalRes = buildEvadeWhooshVoice(normalH.resources);
      assertVoiceSpecCompliance(normalH, normalRes, 0.14);

      expect(normalRes.endTimeSec).toBeGreaterThanOrEqual(0.095);
      expect(normalRes.endTimeSec).toBeLessThanOrEqual(0.25);
      expect(normalRes.endTimeSec).toBeLessThanOrEqual(0.135);

      const bp = normalH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      const bpVals = bp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(bpVals[0]).toBe(920);
      expect(bpVals[bpVals.length - 1]).toBe(360);

      expect(normalH.ctx.createdOscillators.length).toBe(1);
      const airSine = normalH.ctx.createdOscillators[0]!;
      expect(airSine.type).toBe('sine');
      const sineVals = airSine.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(sineVals[0]).toBe(420);
      expect(sineVals[sineVals.length - 1]).toBe(260);

      // Whisper-soft sine body never sounds like a combat hit (low gain <= 0.03)
      const sineGain = airSine.connections[0] as MockGainNode;
      const sinePeak = Math.max(...sineGain.gain.getAllScheduledValues());
      expect(sinePeak).toBeLessThanOrEqual(0.03);

      // reducedStimulus: softer gain, EVERY filter cutoff <= 650Hz, single calm air layer
      const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const calmRes = buildEvadeWhooshVoice(calmH.resources, { reducedStimulus: true });
      assertVoiceSpecCompliance(calmH, calmRes, 0.14);
      expect(calmH.ctx.createdBufferSources.length).toBe(1);
      expect(calmH.ctx.createdOscillators.length).toBe(0);
      for (const filter of calmH.ctx.createdFilters) {
        for (const hz of filter.frequency.getAllScheduledValues()) {
          expect(hz).toBeLessThanOrEqual(650);
        }
      }

      // reducedStimulus across all 5 elements keeps every filter cutoff <= 650Hz
      for (const el of ALL_ELEMENTS) {
        const elCalmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const elCalmRes = buildEvadeWhooshVoice(elCalmH.resources, {
          element: el,
          reducedStimulus: true,
        });
        assertVoiceSpecCompliance(elCalmH, elCalmRes, 0.14);
        for (const filter of elCalmH.ctx.createdFilters) {
          for (const hz of filter.frequency.getAllScheduledValues()) {
            expect(hz).toBeLessThanOrEqual(650);
          }
        }
      }

      // reducedStimulus with null noise buffers degrades safely to a single calm whisper sine
      const calmNullH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        whiteNoiseDurationSec: null,
        pinkNoiseDurationSec: null,
      });
      const calmNullRes = buildEvadeWhooshVoice(calmNullH.resources, { reducedStimulus: true });
      assertVoiceSpecCompliance(calmNullH, calmNullRes, 0.14);
      expect(calmNullH.ctx.createdBufferSources.length).toBe(0);
      expect(calmNullH.ctx.createdOscillators.length).toBe(1);
    });

    it('buildLandmarkRitualVoice: 6 pairwise-distinct landmark/ritual voices in normal & calm modes + acoustic identity checks', () => {
      const normalOscSigs = new Set<string>();
      const normalFilterSigs = new Set<string>();
      const calmOscSigs = new Set<string>();
      const calmFilterSigs = new Set<string>();

      for (const kind of ALL_LANDMARK_KINDS) {
        const normalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const normalRes = buildLandmarkRitualVoice(normalH.resources, { kind });
        assertVoiceSpecCompliance(normalH, normalRes, 0.28);

        normalOscSigs.add(
          normalH.ctx.createdOscillators
            .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
        normalFilterSigs.add(
          normalH.ctx.createdFilters
            .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );

        const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const calmRes = buildLandmarkRitualVoice(calmH.resources, { kind, reducedStimulus: true });
        assertVoiceSpecCompliance(calmH, calmRes, 0.28);

        calmOscSigs.add(
          calmH.ctx.createdOscillators
            .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
        calmFilterSigs.add(
          calmH.ctx.createdFilters
            .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
            .join('|'),
        );
      }

      expect(normalOscSigs.size).toBe(6);
      expect(normalFilterSigs.size).toBe(6);
      expect(calmOscSigs.size).toBe(6);
      expect(calmFilterSigs.size).toBe(6);

      // sanctuary_enter (default): soft D4 (294) -> A4 (440) lantern chime (~340ms)
      const sancEnterH = createHarness({ startTimeSec: 0 });
      const sancEnterRes = buildLandmarkRitualVoice(sancEnterH.resources, {
        kind: 'sanctuary_enter',
      });
      const sancEnterFreqs = sancEnterH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(sancEnterFreqs).toContain(294);
      expect(sancEnterFreqs).toContain(440);
      expect(sancEnterRes.endTimeSec).toBeGreaterThanOrEqual(0.3);
      expect(sancEnterRes.endTimeSec).toBeLessThanOrEqual(0.39);

      // sanctuary_kindle: ascending D4 -> F4 -> A4 triad glow (~420ms)
      const kindleH = createHarness({ startTimeSec: 0 });
      const kindleRes = buildLandmarkRitualVoice(kindleH.resources, { kind: 'sanctuary_kindle' });
      const kindleFreqs = kindleH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(kindleFreqs).toContain(294);
      expect(kindleFreqs).toContain(349);
      expect(kindleFreqs).toContain(440);
      expect(kindleH.ctx.createdBufferSources.length).toBe(1);
      expect(kindleRes.endTimeSec).toBeGreaterThanOrEqual(0.38);
      expect(kindleRes.endTimeSec).toBeLessThanOrEqual(0.47);

      // sanctuary_meditate: gentle A4 -> D4 settling singing-bowl (~520ms)
      const medH = createHarness({ startTimeSec: 0 });
      const medRes = buildLandmarkRitualVoice(medH.resources, { kind: 'sanctuary_meditate' });
      const medA4 = medH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 440)!;
      const medD4 = medH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 294)!;
      expect(medA4).toBeDefined();
      expect(medD4).toBeDefined();
      expect(medD4.startTime!).toBeGreaterThan(medA4.startTime!);
      expect(medRes.endTimeSec).toBeGreaterThanOrEqual(0.47);
      expect(medRes.endTimeSec).toBeLessThanOrEqual(0.57);

      // vault_enter: short metallic latch click + low bronze 146.8Hz (147) + fifth 220Hz (~360ms)
      const vaultH = createHarness({ startTimeSec: 0 });
      const vaultRes = buildLandmarkRitualVoice(vaultH.resources, { kind: 'vault_enter' });
      const vaultFreqs = vaultH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(vaultFreqs).toContain(147);
      expect(vaultFreqs).toContain(220);
      expect(vaultH.ctx.createdBufferSources.length).toBe(1);
      expect(vaultRes.endTimeSec).toBeGreaterThanOrEqual(0.32);
      expect(vaultRes.endTimeSec).toBeLessThanOrEqual(0.41);

      // altar_enter: solemn low crimson-stone 110Hz + dim minor overtone (~400ms)
      const altarH = createHarness({ startTimeSec: 0 });
      const altarRes = buildLandmarkRitualVoice(altarH.resources, { kind: 'altar_enter' });
      const altarFreqs = altarH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      expect(altarFreqs).toContain(110);
      expect(altarFreqs).toContain(131);
      expect(getMasterLowpassInitialHz(altarH)).toBeLessThanOrEqual(1400);
      expect(altarRes.endTimeSec).toBeGreaterThanOrEqual(0.36);
      expect(altarRes.endTimeSec).toBeLessThanOrEqual(0.45);

      // altar_blood_pact: dark weighty sub-body 98->73Hz + tense bronze shimmer (~460ms, dark LP)
      const pactH = createHarness({ startTimeSec: 0 });
      const pactRes = buildLandmarkRitualVoice(pactH.resources, { kind: 'altar_blood_pact' });
      const subOsc = pactH.ctx.createdOscillators[0]!;
      const subVals = subOsc.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(subVals[0]).toBe(98);
      expect(subVals[subVals.length - 1]).toBe(73);
      expect(getMasterLowpassInitialHz(pactH)).toBeLessThanOrEqual(1700);
      expect(Math.max(...pactH.ctx.createdOscillators.map((o) => o.frequency.value))).toBeLessThan(800);
      expect(pactRes.endTimeSec).toBeGreaterThanOrEqual(0.42);
      expect(pactRes.endTimeSec).toBeLessThanOrEqual(0.51);

      // reducedStimulus reduces shimmer harmonic peak deeper than overall calm ratio
      const pactCalmH = createHarness({ startTimeSec: 0 });
      buildLandmarkRitualVoice(pactCalmH.resources, {
        kind: 'altar_blood_pact',
        reducedStimulus: true,
      });
      const normalShimmerOsc = pactH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 730,
      )!;
      const calmShimmerOsc = pactCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 730,
      )!;
      const normalShimmerPeak = Math.max(
        ...(normalShimmerOsc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      const calmShimmerPeak = Math.max(
        ...(calmShimmerOsc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmShimmerPeak).toBeLessThan(normalShimmerPeak * 0.45);

      // Unknown / omitted kind falls back cleanly to sanctuary_enter
      const omittedH = createHarness({ startTimeSec: 0 });
      buildLandmarkRitualVoice(omittedH.resources);
      const unknownH = createHarness({ startTimeSec: 0 });
      buildLandmarkRitualVoice(unknownH.resources, {
        kind: 'invalid_landmark' as unknown as LandmarkRitualKind,
      });
      expect(omittedH.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
        sancEnterH.ctx.createdOscillators.map((o) => o.frequency.value),
      );
      expect(unknownH.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
        sancEnterH.ctx.createdOscillators.map((o) => o.frequency.value),
      );
    });

    it('buildLoreVaultChimeVoice: parchment silk rustle (pinkNoise BP 1150->580Hz) + serene D5->A5 jade interval with A4 undertone (~420-480ms) & calm trimming', () => {
      const normalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const normalRes = buildLoreVaultChimeVoice(normalH.resources);
      assertVoiceSpecCompliance(normalH, normalRes, 0.24);

      expect(normalRes.endTimeSec).toBeGreaterThanOrEqual(0.42);
      expect(normalRes.endTimeSec).toBeLessThanOrEqual(0.48);

      // Soft parchment/silk rustle prefers pinkNoiseBuffer through BP 1150 -> 580Hz at low gain
      expect(normalH.ctx.createdBufferSources.length).toBe(1);
      expect(normalH.ctx.createdBufferSources[0]!.buffer).toBe(normalH.pinkNoiseBuffer);
      const bp = normalH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      expect(bp).toBeDefined();
      const bpVals = bp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(bpVals[0]).toBe(1150);
      expect(bpVals[bpVals.length - 1]).toBe(580);
      const normalNoiseGain = Math.max(
        ...(bp.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(normalNoiseGain).toBeLessThanOrEqual(0.045);

      // Serene D-pentatonic jade harmonic interval: A4 (440) undertone + D5 (587) -> A5 (880), no bright D6 (>=1100Hz)
      const normalOscs = normalH.ctx.createdOscillators;
      const a4Osc = normalOscs.find((o) => Math.round(o.frequency.value) === 440);
      const d5Osc = normalOscs.find((o) => Math.round(o.frequency.value) === 587);
      const a5Osc = normalOscs.find((o) => Math.round(o.frequency.value) === 880);
      expect(a4Osc).toBeDefined();
      expect(d5Osc).toBeDefined();
      expect(a5Osc).toBeDefined();
      expect(a5Osc!.startTime!).toBeGreaterThan(d5Osc!.startTime!);
      expect(Math.max(...normalOscs.map((o) => o.frequency.value))).toBeLessThan(1000);

      // Falls back to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const whiteFbRes = buildLoreVaultChimeVoice(whiteFbH.resources);
      assertVoiceSpecCompliance(whiteFbH, whiteFbRes, 0.24);
      expect(whiteFbH.ctx.createdBufferSources.length).toBe(1);
      expect(whiteFbH.ctx.createdBufferSources[0]!.buffer).toBe(whiteFbH.whiteNoiseBuffer);

      // reducedStimulus: softens gain (0.55x-0.70x), lowers LP (< 0.8x), trims A5 (< 0.5x) & noise burst
      const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const calmRes = buildLoreVaultChimeVoice(calmH.resources, { reducedStimulus: true });
      assertVoiceSpecCompliance(calmH, calmRes, 0.24);

      const normalPeak = computeInstantaneousPeakGain(normalH, 0, normalRes.endTimeSec);
      const calmPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
      expect(calmPeak).toBeGreaterThanOrEqual(normalPeak * 0.55);
      expect(calmPeak).toBeLessThanOrEqual(normalPeak * 0.7);
      expect(getMasterLowpassInitialHz(calmH)).toBeLessThan(getMasterLowpassInitialHz(normalH) * 0.8);

      const calmA5Osc = calmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 880,
      )!;
      expect(calmA5Osc).toBeDefined();
      const normalA5Peak = Math.max(
        ...(a5Osc!.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      const calmA5Peak = Math.max(
        ...(calmA5Osc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmA5Peak).toBeLessThan(normalA5Peak * 0.5);

      const calmBp = calmH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      const calmNoiseGain = Math.max(
        ...(calmBp.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmNoiseGain).toBeLessThan(normalNoiseGain * 0.65);
      expect(calmH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThan(
        normalH.ctx.createdBufferSources[0]!.startDuration!,
      );
    });

    it('buildBossSummonVoice: deep A2->E2 bronze rumble + A3/F4 dark chime + WuXing tint + pinkNoise LP 680->240Hz (~420-500ms) & calm/fallback checks', () => {
      const normalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const normalRes = buildBossSummonVoice(normalH.resources);
      assertVoiceSpecCompliance(normalH, normalRes, 0.24);

      expect(normalRes.endTimeSec).toBeGreaterThanOrEqual(0.42);
      expect(normalRes.endTimeSec).toBeLessThanOrEqual(0.5);

      // Deep nocturnal bronze summoning rumble: 110 -> 82.4Hz (A2 -> E2)
      const rumbleOsc = normalH.ctx.createdOscillators[0]!;
      const rumbleVals = rumbleOsc.frequency.getAllScheduledValues();
      expect(rumbleVals[0]).toBeCloseTo(110, 1);
      expect(rumbleVals[rumbleVals.length - 1]).toBeCloseTo(82.4, 1);

      // Ominous minor-sixth dark metallic chime: A3 (220Hz) + F4 (349.23Hz) + upper metallic overtone (> 450Hz)
      const a3Osc = normalH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 220,
      );
      const f4Osc = normalH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 349,
      );
      const upperOvertoneOsc = normalH.ctx.createdOscillators.find((o) => o.frequency.value > 450);
      expect(a3Osc).toBeDefined();
      expect(f4Osc).toBeDefined();
      expect(upperOvertoneOsc).toBeDefined();
      expect(f4Osc!.startTime!).toBeGreaterThan(a3Osc!.startTime!);

      // Short shadowy air surge: pinkNoiseBuffer through dedicated lowpass 680 -> 240Hz
      expect(normalH.ctx.createdBufferSources.length).toBe(1);
      expect(normalH.ctx.createdBufferSources[0]!.buffer).toBe(normalH.pinkNoiseBuffer);
      const noiseLp = normalH.ctx.createdFilters.find(
        (f) => f.type === 'lowpass' && !f.connections.includes(normalH.dest),
      )!;
      expect(noiseLp).toBeDefined();
      const noiseLpVals = noiseLp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(noiseLpVals[0]).toBe(680);
      expect(noiseLpVals[noiseLpVals.length - 1]).toBe(240);

      // Falls back to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const whiteFbRes = buildBossSummonVoice(whiteFbH.resources, { element: 'metal' });
      assertVoiceSpecCompliance(whiteFbH, whiteFbRes, 0.24);
      expect(whiteFbH.ctx.createdBufferSources.length).toBe(1);
      expect(whiteFbH.ctx.createdBufferSources[0]!.buffer).toBe(whiteFbH.whiteNoiseBuffer);

      // reducedStimulus: softens gain, lowers master LP, attenuates upper metallic overtone (< 0.5x) while retaining ominous rumble + A3/F4
      const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const calmRes = buildBossSummonVoice(calmH.resources, { reducedStimulus: true });
      assertVoiceSpecCompliance(calmH, calmRes, 0.24);

      const normalPeak = computeInstantaneousPeakGain(normalH, 0, normalRes.endTimeSec);
      const calmPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
      expect(calmPeak).toBeGreaterThanOrEqual(normalPeak * 0.55);
      expect(calmPeak).toBeLessThanOrEqual(normalPeak * 0.7);
      expect(getMasterLowpassInitialHz(calmH)).toBeLessThan(getMasterLowpassInitialHz(normalH) * 0.8);

      // Ominous rumble & minor-sixth remain present in calm mode
      expect(calmH.ctx.createdOscillators[0]!.frequency.value).toBeCloseTo(110, 1);
      expect(
        calmH.ctx.createdOscillators.some((o) => Math.round(o.frequency.value) === 220),
      ).toBe(true);
      expect(
        calmH.ctx.createdOscillators.some((o) => Math.round(o.frequency.value) === 349),
      ).toBe(true);

      const calmUpperOvertoneOsc = calmH.ctx.createdOscillators.find(
        (o) => o.frequency.value > 450,
      )!;
      expect(calmUpperOvertoneOsc).toBeDefined();
      const normalOvertonePeak = Math.max(
        ...(upperOvertoneOsc!.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      const calmOvertonePeak = Math.max(
        ...(calmUpperOvertoneOsc.connections[0] as MockGainNode).gain.getAllScheduledValues(),
      );
      expect(calmOvertonePeak).toBeLessThan(normalOvertonePeak * 0.5);

      // All 5 WuXing elements remain pairwise distinct in calm mode as well
      const calmElOscSigs = new Set<string>();
      const calmElFilterSigs = new Set<string>();
      for (const el of ALL_ELEMENTS) {
        const elH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const elRes = buildBossSummonVoice(elH.resources, { element: el, reducedStimulus: true });
        assertVoiceSpecCompliance(elH, elRes, 0.24);
        calmElOscSigs.add(
          elH.ctx.createdOscillators
            .map((o) => o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->'))
            .join('|'),
        );
        calmElFilterSigs.add(
          elH.ctx.createdFilters.map((f) => `${f.type}:${Math.round(f.frequency.value)}`).join('|'),
        );
      }
      expect(calmElOscSigs.size).toBe(5);
      expect(calmElFilterSigs.size).toBe(5);

      // Prototype-polluted elements match neutral oscillators AND filters identically
      const neutralFilterFreqs = normalH.ctx.createdFilters.map((f) => f.frequency.value);
      for (const poisoned of ['__proto__', 'constructor', 'toString']) {
        const badH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const badRes = buildBossSummonVoice(badH.resources, {
          element: poisoned as unknown as ElementId,
        });
        assertVoiceSpecCompliance(badH, badRes, 0.24);
        expect(badH.ctx.createdOscillators.map((o) => o.frequency.value)).toEqual(
          normalH.ctx.createdOscillators.map((o) => o.frequency.value),
        );
        expect(badH.ctx.createdFilters.map((f) => f.frequency.value)).toEqual(neutralFilterFreqs);
      }
    });

    it('buildSteleBrazierIgniteVoice: warm amber hearth & D-pentatonic lantern chime vs alerted bronze warning shimmer in normal & calm modes', () => {
      // Quiet variant (alertedEnemies: false)
      const quietH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const quietRes = buildSteleBrazierIgniteVoice(quietH.resources, { alertedEnemies: false });
      assertVoiceSpecCompliance(quietH, quietRes, 0.25);
      expect(quietRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(quietRes.endTimeSec).toBeLessThanOrEqual(0.49);

      // Soft cinder-flare prefers pinkNoiseBuffer through BP 1320 -> 520Hz (~160ms)
      expect(quietH.ctx.createdBufferSources.length).toBe(1);
      expect(quietH.ctx.createdBufferSources[0]!.buffer).toBe(quietH.pinkNoiseBuffer);
      expect(quietH.ctx.createdBufferSources[0]!.startDuration!).toBeGreaterThanOrEqual(0.14);
      expect(quietH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThanOrEqual(0.18);
      const quietBp = quietH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      expect(quietBp).toBeDefined();
      const quietBpVals = quietBp.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(quietBpVals[0]).toBe(1320);
      expect(quietBpVals[quietBpVals.length - 1]).toBe(520);

      // Warm stone-hearth rising triangle bloom: D3 (147Hz) -> A3 (220Hz)
      const hearthOsc = quietH.ctx.createdOscillators.find(
        (o) => o.type === 'triangle' && Math.round(o.frequency.value) === 147,
      )!;
      expect(hearthOsc).toBeDefined();
      const hearthVals = hearthOsc.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(hearthVals[0]).toBe(147);
      expect(hearthVals[hearthVals.length - 1]).toBe(220);

      // Mist-clearing D-pentatonic jade-lantern chime: D4 (294) + A4 (440) + D5 (587)
      const quietD4 = quietH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 294)!;
      const quietA4 = quietH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 440)!;
      const quietD5 = quietH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 587)!;
      expect(quietD4).toBeDefined();
      expect(quietA4).toBeDefined();
      expect(quietD5).toBeDefined();
      expect(quietA4.startTime!).toBeGreaterThan(quietD4.startTime!);
      expect(quietD5.startTime!).toBeGreaterThan(quietA4.startTime!);

      // Falls back to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const whiteFbRes = buildSteleBrazierIgniteVoice(whiteFbH.resources);
      assertVoiceSpecCompliance(whiteFbH, whiteFbRes, 0.25);
      expect(whiteFbH.ctx.createdBufferSources.length).toBe(1);
      expect(whiteFbH.ctx.createdBufferSources[0]!.buffer).toBe(whiteFbH.whiteNoiseBuffer);

      // Alerted variant (alertedEnemies: true): adds A2 (110Hz) tension pulse, dark bronze E4 (330) + E5 (659) shimmer & brighter flame flare
      const alertedH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const alertedRes = buildSteleBrazierIgniteVoice(alertedH.resources, { alertedEnemies: true });
      assertVoiceSpecCompliance(alertedH, alertedRes, 0.25);
      expect(alertedRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(alertedRes.endTimeSec).toBeLessThanOrEqual(0.49);

      const alertedA2 = alertedH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 110,
      )!;
      const alertedE4 = alertedH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 330,
      )!;
      const alertedE5 = alertedH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 659,
      )!;
      const alertedD5 = alertedH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 587,
      )!;
      expect(alertedA2).toBeDefined();
      expect(alertedE4).toBeDefined();
      expect(alertedE5).toBeDefined();
      expect(alertedD5).toBeDefined();
      expect(alertedH.ctx.createdOscillators.length).toBeGreaterThan(
        quietH.ctx.createdOscillators.length,
      );

      const alertedBp = alertedH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
      expect(alertedBp).toBeDefined();
      expect(alertedBp.frequency.value).toBeGreaterThan(quietBp.frequency.value);
      expect(getMasterLowpassInitialHz(alertedH)).toBeGreaterThan(
        getMasterLowpassInitialHz(quietH),
      );

      // Pairwise distinct spectral signatures (oscillators & filters) in normal mode
      const oscSig = (h: VoiceHarness): string =>
        h.ctx.createdOscillators
          .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');
      const filterSig = (h: VoiceHarness): string =>
        h.ctx.createdFilters
          .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');

      expect(oscSig(alertedH)).not.toBe(oscSig(quietH));
      expect(filterSig(alertedH)).not.toBe(filterSig(quietH));

      // reducedStimulus: softens peak (0.55x-0.70x), lowers master LP (< 0.8x), deeply trims D5 & warning overtones (< 0.5x), attenuates noise, keeps quiet vs alerted distinct
      const quietCalmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const quietCalmRes = buildSteleBrazierIgniteVoice(quietCalmH.resources, {
        alertedEnemies: false,
        reducedStimulus: true,
      });
      assertVoiceSpecCompliance(quietCalmH, quietCalmRes, 0.25);

      const alertedCalmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const alertedCalmRes = buildSteleBrazierIgniteVoice(alertedCalmH.resources, {
        alertedEnemies: true,
        reducedStimulus: true,
      });
      assertVoiceSpecCompliance(alertedCalmH, alertedCalmRes, 0.25);

      expect(oscSig(alertedCalmH)).not.toBe(oscSig(quietCalmH));
      expect(filterSig(alertedCalmH)).not.toBe(filterSig(quietCalmH));

      // Check peak gain ratio & master LP ratio for both quiet & alerted in calm mode
      for (const [normH, normRes, calmH, calmRes] of [
        [quietH, quietRes, quietCalmH, quietCalmRes],
        [alertedH, alertedRes, alertedCalmH, alertedCalmRes],
      ] as const) {
        const normPeak = computeInstantaneousPeakGain(normH, 0, normRes.endTimeSec);
        const calmPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
        expect(calmPeak).toBeGreaterThanOrEqual(normPeak * 0.55);
        expect(calmPeak).toBeLessThanOrEqual(normPeak * 0.7);
        expect(getMasterLowpassInitialHz(calmH)).toBeLessThan(
          getMasterLowpassInitialHz(normH) * 0.8,
        );

        const normNoiseBp = normH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
        const calmNoiseBp = calmH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
        const normNoiseGain = Math.max(
          ...(normNoiseBp.connections[0] as MockGainNode).gain.getAllScheduledValues(),
        );
        const calmNoiseGain = Math.max(
          ...(calmNoiseBp.connections[0] as MockGainNode).gain.getAllScheduledValues(),
        );
        expect(calmNoiseGain).toBeLessThan(normNoiseGain * 0.65);
        expect(calmH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThan(
          normH.ctx.createdBufferSources[0]!.startDuration!,
        );
      }

      // Deeply trims upper D5 overtone (< 0.5x) in quiet mode
      const quietCalmD5 = quietCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 587,
      )!;
      expect(quietCalmD5).toBeDefined();
      const oscPeakGain = (osc: MockOscillatorNode): number =>
        Math.max(...(osc.connections[0] as MockGainNode).gain.getAllScheduledValues());
      expect(oscPeakGain(quietCalmD5)).toBeLessThan(oscPeakGain(quietD5) * 0.5);

      // Deeply trims D5 & bronze warning overtones (E4, E5) (< 0.5x) in alerted calm mode
      const alertedCalmD5 = alertedCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 587,
      )!;
      const alertedCalmE4 = alertedCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 330,
      )!;
      const alertedCalmE5 = alertedCalmH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 659,
      )!;
      expect(alertedCalmD5).toBeDefined();
      expect(alertedCalmE4).toBeDefined();
      expect(alertedCalmE5).toBeDefined();
      expect(oscPeakGain(alertedCalmD5)).toBeLessThan(oscPeakGain(alertedD5) * 0.5);
      expect(oscPeakGain(alertedCalmE4)).toBeLessThan(oscPeakGain(alertedE4) * 0.5);
      expect(oscPeakGain(alertedCalmE5)).toBeLessThan(oscPeakGain(alertedE5) * 0.5);

      // Omitted options or non-boolean runtime alertedEnemies safely defaults to quiet variant
      const omittedH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const omittedRes = buildSteleBrazierIgniteVoice(omittedH.resources);
      assertVoiceSpecCompliance(omittedH, omittedRes, 0.25);
      expect(oscSig(omittedH)).toBe(oscSig(quietH));
      expect(filterSig(omittedH)).toBe(filterSig(quietH));

      const nonBoolH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const nonBoolRes = buildSteleBrazierIgniteVoice(nonBoolH.resources, {
        alertedEnemies: 'true' as unknown as boolean,
      });
      assertVoiceSpecCompliance(nonBoolH, nonBoolRes, 0.25);
      expect(oscSig(nonBoolH)).toBe(oscSig(quietH));
      expect(filterSig(nonBoolH)).toBe(filterSig(quietH));
    });

    it('buildFloorDescendVoice: 3 descending flagstone steps (0/+72/+144ms), chamber pulse (165->124Hz vs boss A2 110Hz), floor 2..5 progression & calm shaping', () => {
      const oscSig = (h: VoiceHarness): string =>
        h.ctx.createdOscillators
          .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');
      const filterSig = (h: VoiceHarness): string =>
        h.ctx.createdFilters
          .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');
      const oscPeakGain = (osc: MockOscillatorNode): number =>
        Math.max(...(osc.connections[0] as MockGainNode).gain.getAllScheduledValues());

      // Normal floor 2 (default): ~440-480ms, headroom <= 0.25 (< 0.28)
      const f2H = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const f2Res = buildFloorDescendVoice(f2H.resources, { floor: 2, isBossFloor: false });
      assertVoiceSpecCompliance(f2H, f2Res, 0.25);
      expect(f2Res.endTimeSec).toBeGreaterThanOrEqual(0.44);
      expect(f2Res.endTimeSec).toBeLessThanOrEqual(0.48);

      // 3 quick descending nocturnal flagstone steps at 0ms, +72ms, +144ms preferring pinkNoiseBuffer
      expect(f2H.ctx.createdBufferSources.length).toBe(3);
      expect(f2H.ctx.createdBufferSources[0]!.startTime!).toBeCloseTo(0, 3);
      expect(f2H.ctx.createdBufferSources[1]!.startTime!).toBeCloseTo(0.072, 3);
      expect(f2H.ctx.createdBufferSources[2]!.startTime!).toBeCloseTo(0.144, 3);
      for (const src of f2H.ctx.createdBufferSources) {
        expect(src.buffer).toBe(f2H.pinkNoiseBuffer);
      }

      // Bandpass stone taps sweep progressively darker/deeper step 0 -> 1 -> 2
      const f2Bps = f2H.ctx.createdFilters.filter((f) => f.type === 'bandpass');
      expect(f2Bps.length).toBe(3);
      const stepStarts = f2Bps.map((bp) => bp.frequency.getAllScheduledValues()[0]!);
      const stepEnds = f2Bps.map((bp) => {
        const vals = bp.frequency.getAllScheduledValues();
        return vals[vals.length - 1]!;
      });
      expect(stepStarts[0]!).toBeGreaterThan(stepStarts[1]!);
      expect(stepStarts[1]!).toBeGreaterThan(stepStarts[2]!);
      expect(stepEnds[0]!).toBeGreaterThan(stepEnds[1]!);
      expect(stepEnds[1]!).toBeGreaterThan(stepEnds[2]!);
      for (let i = 0; i < 3; i += 1) {
        expect(stepStarts[i]!).toBeGreaterThan(stepEnds[i]!);
      }

      // Warm low resonant stone chamber pulse: 165Hz -> 124Hz on floor 2
      const f2Pulse = f2H.ctx.createdOscillators[0]!;
      const f2PulseVals = f2Pulse.frequency.getAllScheduledValues();
      expect(f2PulseVals[0]!).toBeCloseTo(165, 1);
      expect(f2PulseVals[f2PulseVals.length - 1]!).toBeCloseTo(124, 1);

      // Floor-tuned arrival harmonic shimmer starts at +160ms with D-pentatonic tuning (D4/A4/D5 on F2)
      const f2ArrivalOscs = f2H.ctx.createdOscillators.slice(1);
      expect(f2ArrivalOscs.length).toBe(3);
      expect(f2ArrivalOscs[0]!.startTime!).toBeCloseTo(0.16, 3);
      expect(Math.round(f2ArrivalOscs[0]!.frequency.value)).toBe(294); // D4
      expect(Math.round(f2ArrivalOscs[1]!.frequency.value)).toBe(440); // A4
      expect(Math.round(f2ArrivalOscs[2]!.frequency.value)).toBe(587); // D5

      // Fallback to whiteNoiseBuffer when pinkNoiseBuffer is null
      const whiteFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const whiteFbRes = buildFloorDescendVoice(whiteFbH.resources, { floor: 3 });
      assertVoiceSpecCompliance(whiteFbH, whiteFbRes, 0.25);
      expect(whiteFbH.ctx.createdBufferSources.length).toBe(3);
      for (const src of whiteFbH.ctx.createdBufferSources) {
        expect(src.buffer).toBe(whiteFbH.whiteNoiseBuffer);
      }

      // Floors 2..5 progression: 4 pairwise-distinct signatures with monotonically deeper pitch center & LP
      const normalOscSigs = new Set<string>();
      const normalFilterSigs = new Set<string>();
      const normalPulseStarts: number[] = [];
      const normalArrivalRoots: number[] = [];
      const normalLpCutoffs: number[] = [];

      const bossOscSigs = new Set<string>();
      const bossFilterSigs = new Set<string>();
      const bossArrivalRoots: number[] = [];
      const bossLpCutoffs: number[] = [];

      for (const floor of [2, 3, 4, 5]) {
        const nh = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const nres = buildFloorDescendVoice(nh.resources, { floor, isBossFloor: false });
        assertVoiceSpecCompliance(nh, nres, 0.25);
        expect(nres.endTimeSec).toBeGreaterThanOrEqual(0.44);
        expect(nres.endTimeSec).toBeLessThanOrEqual(0.48);

        normalOscSigs.add(oscSig(nh));
        normalFilterSigs.add(filterSig(nh));
        normalPulseStarts.push(nh.ctx.createdOscillators[0]!.frequency.value);
        normalArrivalRoots.push(nh.ctx.createdOscillators[1]!.frequency.value);
        normalLpCutoffs.push(getMasterLowpassInitialHz(nh));

        const bh = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const bres = buildFloorDescendVoice(bh.resources, { floor, isBossFloor: true });
        assertVoiceSpecCompliance(bh, bres, 0.25);
        expect(bres.endTimeSec).toBeGreaterThanOrEqual(0.44);
        expect(bres.endTimeSec).toBeLessThanOrEqual(0.48);

        bossOscSigs.add(oscSig(bh));
        bossFilterSigs.add(filterSig(bh));
        bossArrivalRoots.push(bh.ctx.createdOscillators[1]!.frequency.value);
        bossLpCutoffs.push(getMasterLowpassInitialHz(bh));

        // Boss floor pulse settles to A2 (110Hz), strictly deeper than normal floor at every floor
        const bPulseVals = bh.ctx.createdOscillators[0]!.frequency.getAllScheduledValues();
        const nPulseVals = nh.ctx.createdOscillators[0]!.frequency.getAllScheduledValues();
        expect(bPulseVals[bPulseVals.length - 1]!).toBeCloseTo(110, 1);
        expect(bPulseVals[bPulseVals.length - 1]!).toBeLessThan(nPulseVals[nPulseVals.length - 1]!);
        expect(bPulseVals[0]!).toBeLessThan(nPulseVals[0]!);

        // Boss floor arrival harmonic is darker A-minor bronze resonance (lower arrival root & LP + 2.14x bronze partial)
        const bArrivalRoot = bh.ctx.createdOscillators[1]!.frequency.value;
        const bBronzeUpper = bh.ctx.createdOscillators[3]!.frequency.value;
        expect(bArrivalRoot).toBeLessThan(nh.ctx.createdOscillators[1]!.frequency.value);
        expect(bBronzeUpper / bArrivalRoot).toBeCloseTo(2.14, 2);
        expect(getMasterLowpassInitialHz(bh)).toBeLessThan(getMasterLowpassInitialHz(nh));
        expect(oscSig(bh)).not.toBe(oscSig(nh));
        expect(filterSig(bh)).not.toBe(filterSig(nh));
      }

      expect(normalOscSigs.size).toBe(4);
      expect(normalFilterSigs.size).toBe(4);
      expect(bossOscSigs.size).toBe(4);
      expect(bossFilterSigs.size).toBe(4);

      for (let i = 0; i < 3; i += 1) {
        expect(normalPulseStarts[i + 1]!).toBeLessThan(normalPulseStarts[i]!);
        expect(normalArrivalRoots[i + 1]!).toBeLessThan(normalArrivalRoots[i]!);
        expect(normalLpCutoffs[i + 1]!).toBeLessThan(normalLpCutoffs[i]!);
        expect(bossArrivalRoots[i + 1]!).toBeLessThan(bossArrivalRoots[i]!);
        expect(bossLpCutoffs[i + 1]!).toBeLessThan(bossLpCutoffs[i]!);
      }

      // reducedStimulus: softens peak (0.55x-0.70x), lowers LP (< 0.8x), trims upper shimmer (< 0.5x) & softens noise taps
      const calmNormalOscSigs = new Set<string>();
      const calmBossOscSigs = new Set<string>();
      for (const floor of [2, 3, 4, 5]) {
        for (const isBossFloor of [false, true]) {
          const normH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
          const normRes = buildFloorDescendVoice(normH.resources, {
            floor,
            isBossFloor,
            reducedStimulus: false,
          });
          const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
          const calmRes = buildFloorDescendVoice(calmH.resources, {
            floor,
            isBossFloor,
            reducedStimulus: true,
          });
          assertVoiceSpecCompliance(calmH, calmRes, 0.25);
          expect(calmRes.endTimeSec).toBeGreaterThanOrEqual(0.44);
          expect(calmRes.endTimeSec).toBeLessThanOrEqual(0.48);

          if (isBossFloor) {
            calmBossOscSigs.add(oscSig(calmH));
          } else {
            calmNormalOscSigs.add(oscSig(calmH));
          }

          const normPeak = computeInstantaneousPeakGain(normH, 0, normRes.endTimeSec);
          const calmPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
          expect(calmPeak).toBeGreaterThanOrEqual(normPeak * 0.55);
          expect(calmPeak).toBeLessThanOrEqual(normPeak * 0.7);
          expect(getMasterLowpassInitialHz(calmH)).toBeLessThan(
            getMasterLowpassInitialHz(normH) * 0.8,
          );

          // Upper shimmer oscillator (4th oscillator, index 3) trimmed < 0.5x
          const normShimmer = normH.ctx.createdOscillators[3]!;
          const calmShimmer = calmH.ctx.createdOscillators[3]!;
          expect(oscPeakGain(calmShimmer)).toBeLessThan(oscPeakGain(normShimmer) * 0.5);

          // All 3 noise taps softened in gain (< 0.65x) and duration
          const normBps = normH.ctx.createdFilters.filter((f) => f.type === 'bandpass');
          const calmBps = calmH.ctx.createdFilters.filter((f) => f.type === 'bandpass');
          expect(calmBps.length).toBe(3);
          for (let i = 0; i < 3; i += 1) {
            const normTapGain = Math.max(
              ...(normBps[i]!.connections[0] as MockGainNode).gain.getAllScheduledValues(),
            );
            const calmTapGain = Math.max(
              ...(calmBps[i]!.connections[0] as MockGainNode).gain.getAllScheduledValues(),
            );
            expect(calmTapGain).toBeLessThan(normTapGain * 0.65);
            expect(calmH.ctx.createdBufferSources[i]!.startDuration!).toBeLessThan(
              normH.ctx.createdBufferSources[i]!.startDuration!,
            );
          }
        }
      }
      expect(calmNormalOscSigs.size).toBe(4);
      expect(calmBossOscSigs.size).toBe(4);

      // Sanitization: omitted options, non-finite/out-of-range floors, and non-boolean isBossFloor
      const omittedH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const omittedRes = buildFloorDescendVoice(omittedH.resources);
      assertVoiceSpecCompliance(omittedH, omittedRes, 0.25);
      expect(oscSig(omittedH)).toBe(oscSig(f2H));
      expect(filterSig(omittedH)).toBe(filterSig(f2H));

      for (const badFloor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -2, 0, 1]) {
        const h = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const r = buildFloorDescendVoice(h.resources, { floor: badFloor });
        assertVoiceSpecCompliance(h, r, 0.25);
        expect(oscSig(h)).toBe(oscSig(f2H));
        expect(filterSig(h)).toBe(filterSig(f2H));
      }

      const f5NormalH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      buildFloorDescendVoice(f5NormalH.resources, { floor: 5, isBossFloor: false });
      const highFloorH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const highFloorRes = buildFloorDescendVoice(highFloorH.resources, { floor: 12 });
      assertVoiceSpecCompliance(highFloorH, highFloorRes, 0.25);
      expect(oscSig(highFloorH)).toBe(oscSig(f5NormalH));
      expect(filterSig(highFloorH)).toBe(filterSig(f5NormalH));

      const nonBoolBossH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const nonBoolBossRes = buildFloorDescendVoice(nonBoolBossH.resources, {
        floor: 2,
        isBossFloor: 'true' as unknown as boolean,
      });
      assertVoiceSpecCompliance(nonBoolBossH, nonBoolBossRes, 0.25);
      expect(oscSig(nonBoolBossH)).toBe(oscSig(f2H));
      expect(filterSig(nonBoolBossH)).toBe(filterSig(f2H));
    });

    it('buildEliteTrialVoice: solemn bronze enter bell, resolute D4->A4 fifth accept, restrained E3->D3 decline, prototype safety & calm shaping', () => {
      const oscSig = (h: VoiceHarness): string =>
        h.ctx.createdOscillators
          .map((o) => `${o.type}:${o.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');
      const filterSig = (h: VoiceHarness): string =>
        h.ctx.createdFilters
          .map((f) => `${f.type}:${f.frequency.getAllScheduledValues().map((v) => Math.round(v)).join('->')}`)
          .join('|');
      const oscPeakGain = (osc: MockOscillatorNode): number =>
        Math.max(...(osc.connections[0] as MockGainNode).gain.getAllScheduledValues());

      // 1. enter: solemn bronze gauntlet bell (A3 220Hz + inharmonic 2.14x + warm chamber brush)
      const enterH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const enterRes = buildEliteTrialVoice(enterH.resources, { kind: 'enter' });
      assertVoiceSpecCompliance(enterH, enterRes, 0.25);
      expect(enterRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(enterRes.endTimeSec).toBeLessThanOrEqual(0.47);

      const enterA3 = enterH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 220)!;
      const enterPartial = enterH.ctx.createdOscillators.find(
        (o) => Math.abs(o.frequency.value / 220 - 2.14) < 0.02,
      )!;
      expect(enterA3).toBeDefined();
      expect(enterPartial).toBeDefined();
      expect(enterH.ctx.createdBufferSources.length).toBe(1);
      expect(enterH.ctx.createdBufferSources[0]!.buffer).toBe(enterH.pinkNoiseBuffer);

      // 2. accept: resolute ascending bronze fifth strike (D4 -> A4 + crisp metallic air strike)
      const acceptH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const acceptRes = buildEliteTrialVoice(acceptH.resources, { kind: 'accept' });
      assertVoiceSpecCompliance(acceptH, acceptRes, 0.25);
      expect(acceptRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(acceptRes.endTimeSec).toBeLessThanOrEqual(0.47);

      const acceptD4 = acceptH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 294,
      )!;
      const acceptA4 = acceptH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 440,
      )!;
      expect(acceptD4).toBeDefined();
      expect(acceptA4).toBeDefined();
      expect(acceptA4.frequency.value / acceptD4.frequency.value).toBeCloseTo(1.5, 2);
      expect(acceptA4.startTime!).toBeGreaterThan(acceptD4.startTime!);
      expect(acceptH.ctx.createdBufferSources.length).toBe(1);
      expect(acceptH.ctx.createdBufferSources[0]!.buffer).toBe(acceptH.whiteNoiseBuffer);

      // 3. decline: restrained low muted stone-bow settle (E3 -> D3 soft sine/triangle)
      const declineH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const declineRes = buildEliteTrialVoice(declineH.resources, { kind: 'decline' });
      assertVoiceSpecCompliance(declineH, declineRes, 0.25);
      expect(declineRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
      expect(declineRes.endTimeSec).toBeLessThanOrEqual(0.47);

      const declineE3 = declineH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 165,
      )!;
      const declineD3 = declineH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 147,
      )!;
      expect(declineE3).toBeDefined();
      expect(declineD3).toBeDefined();
      expect(declineD3.startTime!).toBeGreaterThan(declineE3.startTime!);

      // Spectral & dynamic contrast across the 3 variants: accept brightest, decline darkest & most restrained
      expect(getMasterLowpassInitialHz(acceptH)).toBeGreaterThan(getMasterLowpassInitialHz(enterH));
      expect(getMasterLowpassInitialHz(enterH)).toBeGreaterThan(
        getMasterLowpassInitialHz(declineH),
      );
      const enterPeak = computeInstantaneousPeakGain(enterH, 0, enterRes.endTimeSec);
      const acceptPeak = computeInstantaneousPeakGain(acceptH, 0, acceptRes.endTimeSec);
      const declinePeak = computeInstantaneousPeakGain(declineH, 0, declineRes.endTimeSec);
      expect(declinePeak).toBeLessThan(enterPeak);
      expect(declinePeak).toBeLessThan(acceptPeak);

      expect(new Set([oscSig(enterH), oscSig(acceptH), oscSig(declineH)]).size).toBe(3);
      expect(new Set([filterSig(enterH), filterSig(acceptH), filterSig(declineH)]).size).toBe(3);

      // Prototype-safe option normalization: omitted, undefined, invalid, __proto__, constructor, toString -> 'enter'
      const omittedH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
      const omittedRes = buildEliteTrialVoice(omittedH.resources);
      assertVoiceSpecCompliance(omittedH, omittedRes, 0.25);
      expect(oscSig(omittedH)).toBe(oscSig(enterH));
      expect(filterSig(omittedH)).toBe(filterSig(enterH));

      for (const badKind of [undefined, 'invalid', '__proto__', 'constructor', 'toString']) {
        const badH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const badRes = buildEliteTrialVoice(badH.resources, {
          kind: badKind as unknown as EliteTrialVoiceKind,
        });
        assertVoiceSpecCompliance(badH, badRes, 0.25);
        expect(oscSig(badH)).toBe(oscSig(enterH));
        expect(filterSig(badH)).toBe(filterSig(enterH));
      }

      // reducedStimulus across all 3 variants: softens peak (0.55x-0.70x), lowers LP (< 0.8x), trims high harmonics (< 0.5x) & stays pairwise distinct
      const calmOscSigs = new Set<string>();
      const calmFilterSigs = new Set<string>();
      for (const kind of ALL_ELITE_TRIAL_KINDS) {
        const normH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const normRes = buildEliteTrialVoice(normH.resources, { kind, reducedStimulus: false });
        const calmH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const calmRes = buildEliteTrialVoice(calmH.resources, { kind, reducedStimulus: true });
        assertVoiceSpecCompliance(calmH, calmRes, 0.25);
        expect(calmRes.endTimeSec).toBeGreaterThanOrEqual(0.43);
        expect(calmRes.endTimeSec).toBeLessThanOrEqual(0.47);

        calmOscSigs.add(oscSig(calmH));
        calmFilterSigs.add(filterSig(calmH));

        const nPeak = computeInstantaneousPeakGain(normH, 0, normRes.endTimeSec);
        const cPeak = computeInstantaneousPeakGain(calmH, 0, calmRes.endTimeSec);
        expect(cPeak).toBeGreaterThanOrEqual(nPeak * 0.55);
        expect(cPeak).toBeLessThanOrEqual(nPeak * 0.7);
        expect(getMasterLowpassInitialHz(calmH)).toBeLessThan(
          getMasterLowpassInitialHz(normH) * 0.8,
        );

        // Highest-frequency oscillator (upper harmonic / partial) trimmed strictly < 0.5x
        const highestOsc = (h: VoiceHarness): MockOscillatorNode =>
          h.ctx.createdOscillators.reduce((best, cur) =>
            cur.frequency.value > best.frequency.value ? cur : best,
          );
        expect(oscPeakGain(highestOsc(calmH))).toBeLessThan(oscPeakGain(highestOsc(normH)) * 0.5);

        // For `enter`, also verify the 2.14x bronze partial specifically trims < 0.5x
        if (kind === 'enter') {
          const normBronzePartial = normH.ctx.createdOscillators.find(
            (o) => Math.abs(o.frequency.value / 220 - 2.14) < 0.02,
          )!;
          const calmBronzePartial = calmH.ctx.createdOscillators.find(
            (o) => Math.abs(o.frequency.value / 220 - 2.14) < 0.02,
          )!;
          expect(oscPeakGain(calmBronzePartial)).toBeLessThan(
            oscPeakGain(normBronzePartial) * 0.5,
          );
        }

        // Noise burst attenuated cleanly in both gain (< 0.65x) and duration
        const noiseGainOf = (h: VoiceHarness): number => {
          const noiseFilter = h.ctx.createdBufferSources[0]!.connections[0] as MockBiquadFilterNode;
          const noiseGain = noiseFilter.connections[0] as MockGainNode;
          return Math.max(...noiseGain.gain.getAllScheduledValues());
        };
        expect(noiseGainOf(calmH)).toBeLessThan(noiseGainOf(normH) * 0.65);
        expect(calmH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThan(
          normH.ctx.createdBufferSources[0]!.startDuration!,
        );
      }
      expect(calmOscSigs.size).toBe(3);
      expect(calmFilterSigs.size).toBe(3);

      // Noise buffer fallback: enter/decline fall back to white when pink is null; accept falls back to pink when white is null
      const enterFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const enterFbRes = buildEliteTrialVoice(enterFbH.resources, { kind: 'enter' });
      assertVoiceSpecCompliance(enterFbH, enterFbRes, 0.25);
      expect(enterFbH.ctx.createdBufferSources[0]!.buffer).toBe(enterFbH.whiteNoiseBuffer);

      const acceptFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        whiteNoiseDurationSec: null,
        pinkNoiseDurationSec: 1.5,
      });
      const acceptFbRes = buildEliteTrialVoice(acceptFbH.resources, { kind: 'accept' });
      assertVoiceSpecCompliance(acceptFbH, acceptFbRes, 0.25);
      expect(acceptFbH.ctx.createdBufferSources[0]!.buffer).toBe(acceptFbH.pinkNoiseBuffer);

      const declineFbH = createHarness({
        sampleRate: 44100,
        startTimeSec: 0,
        pinkNoiseDurationSec: null,
        whiteNoiseDurationSec: 1.5,
      });
      const declineFbRes = buildEliteTrialVoice(declineFbH.resources, { kind: 'decline' });
      assertVoiceSpecCompliance(declineFbH, declineFbRes, 0.25);
      expect(declineFbH.ctx.createdBufferSources[0]!.buffer).toBe(declineFbH.whiteNoiseBuffer);
    });

    it('never calls Math.random across trap, evade, landmark, lore vault, boss summon, stele brazier, floor descend, and elite trial voice builders', () => {
      const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
        throw new Error('Math.random must never be called by procedural voice builders');
      });
      try {
        for (const kind of ALL_TRAP_KINDS) {
          const h = createHarness({ startTimeSec: 0 });
          const res = buildTrapTriggerVoice(h.resources, { kind });
          assertVoiceSpecCompliance(h, res, 0.3);
        }
        for (const element of [undefined, ...ALL_ELEMENTS]) {
          const h = createHarness({ startTimeSec: 0 });
          const res = buildEvadeWhooshVoice(h.resources, element ? { element } : undefined);
          assertVoiceSpecCompliance(h, res, 0.14);
        }
        for (const kind of ALL_LANDMARK_KINDS) {
          const h = createHarness({ startTimeSec: 0 });
          const res = buildLandmarkRitualVoice(h.resources, { kind });
          assertVoiceSpecCompliance(h, res, 0.28);
        }
        for (const reducedStimulus of [false, true]) {
          const loreH = createHarness({ startTimeSec: 0 });
          const loreRes = buildLoreVaultChimeVoice(loreH.resources, { reducedStimulus });
          assertVoiceSpecCompliance(loreH, loreRes, 0.24);
        }
        for (const element of [undefined, ...ALL_ELEMENTS]) {
          for (const reducedStimulus of [false, true]) {
            const summonH = createHarness({ startTimeSec: 0 });
            const summonRes = buildBossSummonVoice(summonH.resources, {
              ...(element ? { element } : {}),
              reducedStimulus,
            });
            assertVoiceSpecCompliance(summonH, summonRes, 0.24);
          }
        }
        for (const alertedEnemies of [false, true]) {
          for (const reducedStimulus of [false, true]) {
            const brazierH = createHarness({ startTimeSec: 0 });
            const brazierRes = buildSteleBrazierIgniteVoice(brazierH.resources, {
              alertedEnemies,
              reducedStimulus,
            });
            assertVoiceSpecCompliance(brazierH, brazierRes, 0.25);
          }
        }
        for (const floor of [2, 3, 4, 5]) {
          for (const isBossFloor of [false, true]) {
            for (const reducedStimulus of [false, true]) {
              const descendH = createHarness({ startTimeSec: 0 });
              const descendRes = buildFloorDescendVoice(descendH.resources, {
                floor,
                isBossFloor,
                reducedStimulus,
              });
              assertVoiceSpecCompliance(descendH, descendRes, 0.25);
            }
          }
        }
        for (const kind of ALL_ELITE_TRIAL_KINDS) {
          for (const reducedStimulus of [false, true]) {
            const trialH = createHarness({ startTimeSec: 0 });
            const trialRes = buildEliteTrialVoice(trialH.resources, {
              kind,
              reducedStimulus,
            });
            assertVoiceSpecCompliance(trialH, trialRes, 0.25);
          }
        }
        expect(randomSpy).not.toHaveBeenCalled();
      } finally {
        randomSpy.mockRestore();
      }
    });

    it('enforces static source hygiene on eventVoices.ts (zero Math.random, zero forbidden terms, zero pure hex, zero shadowBlur, zero star glyph)', () => {
      const voiceSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/audio/eventVoices.ts'),
        'utf8',
      );
      const testSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'tests/audio-event-voices.test.ts'),
        'utf8',
      );

      const starGlyph = String.fromCharCode(0x2605);
      const pureHexRe = new RegExp('#(?:' + 'fff|' + 'fff' + 'fff|' + '000|' + '000' + '000)\\b', 'i');
      expect(findForbiddenTerm(voiceSrc)).toBeNull();
      expect(findForbiddenTerm(testSrc)).toBeNull();
      expect(voiceSrc).not.toContain('Math.' + 'random');
      expect(voiceSrc).not.toContain('shadow' + 'Blur');
      expect(voiceSrc).not.toMatch(pureHexRe);
      expect(voiceSrc).not.toContain(starGlyph);
      expect(testSrc).not.toContain(starGlyph);
      expect(testSrc).not.toMatch(pureHexRe);
    });
  });

  describe('Spec Harness Invariants & Mid-voice Rollback Guarantees', () => {
    it('enforces strict AudioParam anchor & monotonic ramp timing in MockAudioParam', () => {
      const unanchoredLinear = new MockAudioParam('gain', 1, false);
      expect(() => unanchoredLinear.linearRampToValueAtTime(0.5, 0.1)).toThrow(RangeError);

      const unanchoredExp = new MockAudioParam('gain', 1, false);
      expect(() => unanchoredExp.exponentialRampToValueAtTime(0.5, 0.1)).toThrow(RangeError);

      const equalTimeLinear = new MockAudioParam('gain', 1, false);
      equalTimeLinear.setValueAtTime(0.2, 1.0);
      expect(() => equalTimeLinear.linearRampToValueAtTime(0.5, 1.0)).toThrow(RangeError);
      expect(() => equalTimeLinear.linearRampToValueAtTime(0.5, 0.5)).toThrow(RangeError);

      const equalTimeExp = new MockAudioParam('frequency', 440, true);
      equalTimeExp.setValueAtTime(440, 1.0);
      expect(() => equalTimeExp.exponentialRampToValueAtTime(220, 1.0)).toThrow(RangeError);
      expect(() => equalTimeExp.exponentialRampToValueAtTime(220, 0.5)).toThrow(RangeError);

      const zeroAnchorExp = new MockAudioParam('gain', 0, false);
      zeroAnchorExp.setValueAtTime(0, 0.0);
      expect(() => zeroAnchorExp.exponentialRampToValueAtTime(0.5, 0.1)).toThrow(RangeError);
    });

    it('rejects starting an OscillatorNode or AudioBufferSourceNode before registration in resources.sources', () => {
      const h = createHarness({ startTimeSec: 0 });
      const unregisteredOsc = h.ctx.createOscillator();
      expect(() => unregisteredOsc.start(0)).toThrow(/registered in resources\.sources/);

      const unregisteredBufSrc = h.ctx.createBufferSource();
      unregisteredBufSrc.buffer = new MockAudioBuffer(1.0, 44100, 'test');
      expect(() => unregisteredBufSrc.start(0, 0, 0.1)).toThrow(
        /registered in resources\.sources/,
      );
    });

    it('computeInstantaneousPeakGain captures narrow off-grid AudioParam event peaks accurately', () => {
      const h = createHarness({ startTimeSec: 0 });
      const osc = h.ctx.createOscillator();
      h.resources.sources.push(osc as unknown as AudioScheduledSourceNode);
      const gain = h.ctx.createGain();
      h.resources.nodes.push(gain as unknown as AudioNode);

      // Peak sits at t = 0.0005, strictly between the 0.000 and 0.001 grid ticks
      gain.gain.setValueAtTime(0.0001, 0.0);
      gain.gain.linearRampToValueAtTime(0.8, 0.0005);
      gain.gain.linearRampToValueAtTime(0.0001, 0.001);
      osc.connect(gain);
      gain.connect(h.dest);
      osc.start(0);
      osc.stop(0.01);

      const peak = computeInstantaneousPeakGain(h, 0, 0.01, 0.001);
      expect(peak).toBeCloseTo(0.8, 5);
    });

    it('registers every previously created node & source before throwing on createOscillator failure (tonal path)', () => {
      const h = createHarness({ failOnOscIndex: 3, startTimeSec: 0 });
      expect(() => buildVictoryFanfareVoice(h.resources, { isFinalBoss: true })).toThrow(
        /Injected createOscillator failure #3/,
      );

      expect(h.ctx.createdGains.length + h.ctx.createdFilters.length).toBeGreaterThan(0);
      expect(h.ctx.createdOscillators.length).toBeGreaterThan(0);
      assertAllCreatedResourcesTracked(h);
    });

    it('registers every previously created node & source before throwing on createGain failure (tonal & filtered-noise paths)', () => {
      // Tonal path: createGain fails after osc #2 has been created and registered
      const tonalH = createHarness({ failOnGainIndex: 2, startTimeSec: 0 });
      expect(() => buildVictoryFanfareVoice(tonalH.resources, { isFinalBoss: true })).toThrow(
        /Injected createGain failure #2/,
      );
      expect(tonalH.ctx.createdOscillators.length).toBe(2);
      assertAllCreatedResourcesTracked(tonalH);

      // Filtered-noise path (noise first): createGain #1 fails after master LP, bufferSource, and BP filter
      const noiseFirstH = createHarness({ failOnGainIndex: 1, startTimeSec: 0 });
      expect(() => buildCorrodeTideSurgeVoice(noiseFirstH.resources)).toThrow(
        /Injected createGain failure #1/,
      );
      expect(noiseFirstH.ctx.createdBufferSources.length).toBe(1);
      expect(noiseFirstH.ctx.createdFilters.length).toBe(2);
      assertAllCreatedResourcesTracked(noiseFirstH);

      // Filtered-noise path (after tonal layers): createGain #4 fails inside shield shimmer noise layer
      const noiseAfterTonalH = createHarness({ failOnGainIndex: 4, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(noiseAfterTonalH.resources, { element: 'wood' })).toThrow(
        /Injected createGain failure #4/,
      );
      expect(noiseAfterTonalH.ctx.createdOscillators.length).toBe(3);
      expect(noiseAfterTonalH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(noiseAfterTonalH);
    });

    it('registers every previously created node & source before throwing on createBiquadFilter failure (tonal & filtered-noise paths)', () => {
      // Master filter failure (#1): zero nodes or sources leaked
      const masterFailH = createHarness({ failOnFilterIndex: 1, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(masterFailH.resources, { element: 'water' })).toThrow(
        /Injected createBiquadFilter failure #1/,
      );
      expect(masterFailH.ctx.createdFilters.length).toBe(0);
      assertAllCreatedResourcesTracked(masterFailH);

      // Noise bandpass filter failure (#2) on noise-first voice: bufferSource already registered
      const noiseBpH = createHarness({ failOnFilterIndex: 2, startTimeSec: 0 });
      expect(() => buildCorrodeTideSurgeVoice(noiseBpH.resources)).toThrow(
        /Injected createBiquadFilter failure #2/,
      );
      expect(noiseBpH.ctx.createdFilters.length).toBe(1);
      expect(noiseBpH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(noiseBpH);

      // Noise bandpass filter failure (#2) after tonal layers: all prior tonal layers + bufferSource registered
      const shieldBpH = createHarness({ failOnFilterIndex: 2, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(shieldBpH.resources, { element: 'fire' })).toThrow(
        /Injected createBiquadFilter failure #2/,
      );
      expect(shieldBpH.ctx.createdOscillators.length).toBe(3);
      expect(shieldBpH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(shieldBpH);
    });

    it('registers every previously created node & source before throwing on createBufferSource failure', () => {
      const tideH = createHarness({ failOnBufferSourceIndex: 1, startTimeSec: 0 });
      expect(() => buildCorrodeTideSurgeVoice(tideH.resources)).toThrow(
        /Injected createBufferSource failure #1/,
      );
      expect(tideH.ctx.createdFilters.length).toBe(1);
      expect(tideH.ctx.createdBufferSources.length).toBe(0);
      assertAllCreatedResourcesTracked(tideH);

      const shieldH = createHarness({ failOnBufferSourceIndex: 1, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(shieldH.resources, { element: 'earth' })).toThrow(
        /Injected createBufferSource failure #1/,
      );
      expect(shieldH.ctx.createdOscillators.length).toBe(3);
      expect(shieldH.ctx.createdBufferSources.length).toBe(0);
      assertAllCreatedResourcesTracked(shieldH);
    });

    it('registers every previously created node & source before throwing on source start() failure (oscillator & bufferSource)', () => {
      // Oscillator start() failure on tonal path
      const oscStartH = createHarness({ failOnOscStartIndex: 2, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(oscStartH.resources, { element: 'metal' })).toThrow(
        /Injected oscillator start failure #2/,
      );
      expect(oscStartH.ctx.createdOscillators.length).toBe(2);
      expect(oscStartH.ctx.createdGains.length).toBe(2);
      assertAllCreatedResourcesTracked(oscStartH);

      // BufferSource start() failure on noise-first path
      const tideStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildCorrodeTideSurgeVoice(tideStartH.resources)).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(tideStartH.ctx.createdBufferSources.length).toBe(1);
      expect(tideStartH.ctx.createdFilters.length).toBe(2);
      expect(tideStartH.ctx.createdGains.length).toBe(1);
      assertAllCreatedResourcesTracked(tideStartH);

      // BufferSource start() failure after tonal layers
      const shieldStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildShieldGainVoice(shieldStartH.resources, { element: 'water' })).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(shieldStartH.ctx.createdOscillators.length).toBe(3);
      expect(shieldStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(shieldStartH);

      // Generic start() failure on mixed climax voice
      const mixedStartH = createHarness({ failOnStartIndex: 4, startTimeSec: 0 });
      expect(() => buildVictoryFanfareVoice(mixedStartH.resources, { isFinalBoss: false })).toThrow(
        /Injected start failure #4/,
      );
      expect(mixedStartH.resources.sources.length).toBe(4);
      assertAllCreatedResourcesTracked(mixedStartH);
    });

    it('registers every previously created node & source before mid-voice throws on trap, evade, and landmark builders', () => {
      // Trap (spike_plate): throw on 2nd oscillator creation after highpass noise & spring body
      const trapOscH = createHarness({ failOnOscIndex: 2, startTimeSec: 0 });
      expect(() => buildTrapTriggerVoice(trapOscH.resources, { kind: 'spike_plate' })).toThrow(
        /Injected createOscillator failure #2/,
      );
      expect(trapOscH.ctx.createdBufferSources.length).toBe(1);
      expect(trapOscH.ctx.createdOscillators.length).toBe(1);
      assertAllCreatedResourcesTracked(trapOscH);

      // Trap (corrode_snare): throw on bufferSource start after tonal layers
      const trapStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildTrapTriggerVoice(trapStartH.resources, { kind: 'corrode_snare' })).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(trapStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(trapStartH);

      // Evade whoosh: throw on bandpass filter creation
      const evadeFilterH = createHarness({ failOnFilterIndex: 2, startTimeSec: 0 });
      expect(() => buildEvadeWhooshVoice(evadeFilterH.resources, { element: 'water' })).toThrow(
        /Injected createBiquadFilter failure #2/,
      );
      expect(evadeFilterH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(evadeFilterH);

      // Evade whoosh: throw on oscillator start after noise layer
      const evadeOscStartH = createHarness({ failOnOscStartIndex: 1, startTimeSec: 0 });
      expect(() => buildEvadeWhooshVoice(evadeOscStartH.resources)).toThrow(
        /Injected oscillator start failure #1/,
      );
      expect(evadeOscStartH.ctx.createdBufferSources.length).toBe(1);
      expect(evadeOscStartH.ctx.createdOscillators.length).toBe(1);
      assertAllCreatedResourcesTracked(evadeOscStartH);

      // Landmark ritual (altar_blood_pact): throw on 3rd gain creation
      const landmarkGainH = createHarness({ failOnGainIndex: 3, startTimeSec: 0 });
      expect(() =>
        buildLandmarkRitualVoice(landmarkGainH.resources, { kind: 'altar_blood_pact' }),
      ).toThrow(/Injected createGain failure #3/);
      expect(landmarkGainH.ctx.createdOscillators.length).toBeGreaterThanOrEqual(2);
      assertAllCreatedResourcesTracked(landmarkGainH);

      // Landmark ritual (vault_enter): throw on bufferSource start
      const landmarkStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildLandmarkRitualVoice(landmarkStartH.resources, { kind: 'vault_enter' })).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(landmarkStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(landmarkStartH);
    });

    it('registers every previously created node & source before mid-voice throws on lore vault and boss summon builders', () => {
      // Lore vault: throw on bufferSource start (parchment rustle layer)
      const loreBufStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildLoreVaultChimeVoice(loreBufStartH.resources)).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(loreBufStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(loreBufStartH);

      // Lore vault: throw on 2nd oscillator creation after parchment noise & A4 undertone
      const loreOscH = createHarness({ failOnOscIndex: 2, startTimeSec: 0 });
      expect(() => buildLoreVaultChimeVoice(loreOscH.resources)).toThrow(
        /Injected createOscillator failure #2/,
      );
      expect(loreOscH.ctx.createdBufferSources.length).toBe(1);
      expect(loreOscH.ctx.createdOscillators.length).toBe(1);
      assertAllCreatedResourcesTracked(loreOscH);

      // Lore vault: throw on 3rd oscillator start (A5 harmonic layer)
      const loreOscStartH = createHarness({ failOnOscStartIndex: 3, startTimeSec: 0 });
      expect(() => buildLoreVaultChimeVoice(loreOscStartH.resources)).toThrow(
        /Injected oscillator start failure #3/,
      );
      expect(loreOscStartH.ctx.createdOscillators.length).toBe(3);
      assertAllCreatedResourcesTracked(loreOscStartH);

      // Boss summon: throw on noise LP filter creation (#2) after master LP, rumble & bufferSource
      const summonFilterH = createHarness({ failOnFilterIndex: 2, startTimeSec: 0 });
      expect(() => buildBossSummonVoice(summonFilterH.resources, { element: 'fire' })).toThrow(
        /Injected createBiquadFilter failure #2/,
      );
      expect(summonFilterH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(summonFilterH);

      // Boss summon: throw on bufferSource start (shadowy air surge)
      const summonBufStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() => buildBossSummonVoice(summonBufStartH.resources, { element: 'earth' })).toThrow(
        /Injected bufferSource start failure #1/,
      );
      expect(summonBufStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(summonBufStartH);

      // Boss summon: throw on 4th gain creation mid-chime
      const summonGainH = createHarness({ failOnGainIndex: 4, startTimeSec: 0 });
      expect(() => buildBossSummonVoice(summonGainH.resources, { element: 'metal' })).toThrow(
        /Injected createGain failure #4/,
      );
      expect(summonGainH.ctx.createdOscillators.length).toBeGreaterThanOrEqual(2);
      assertAllCreatedResourcesTracked(summonGainH);

      // Boss summon: throw on 3rd oscillator start (F4 dark chime)
      const summonOscStartH = createHarness({ failOnOscStartIndex: 3, startTimeSec: 0 });
      expect(() => buildBossSummonVoice(summonOscStartH.resources, { element: 'water' })).toThrow(
        /Injected oscillator start failure #3/,
      );
      expect(summonOscStartH.ctx.createdOscillators.length).toBe(3);
      assertAllCreatedResourcesTracked(summonOscStartH);
    });

    it('registers every previously created node & source before mid-voice throws on stele brazier ignite builder', () => {
      // Quiet: throw on bandpass filter creation (#2) after master LP & cinder bufferSource
      const quietFilterH = createHarness({ failOnFilterIndex: 2, startTimeSec: 0 });
      expect(() =>
        buildSteleBrazierIgniteVoice(quietFilterH.resources, { alertedEnemies: false }),
      ).toThrow(/Injected createBiquadFilter failure #2/);
      expect(quietFilterH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(quietFilterH);

      // Quiet: throw on bufferSource start (cinder-flare burst)
      const quietBufStartH = createHarness({ failOnBufferSourceStartIndex: 1, startTimeSec: 0 });
      expect(() =>
        buildSteleBrazierIgniteVoice(quietBufStartH.resources, { alertedEnemies: false }),
      ).toThrow(/Injected bufferSource start failure #1/);
      expect(quietBufStartH.ctx.createdBufferSources.length).toBe(1);
      assertAllCreatedResourcesTracked(quietBufStartH);

      // Quiet: throw on 3rd oscillator creation (A4 lantern chime)
      const quietOscH = createHarness({ failOnOscIndex: 3, startTimeSec: 0 });
      expect(() =>
        buildSteleBrazierIgniteVoice(quietOscH.resources, { alertedEnemies: false }),
      ).toThrow(/Injected createOscillator failure #3/);
      expect(quietOscH.ctx.createdBufferSources.length).toBe(1);
      expect(quietOscH.ctx.createdOscillators.length).toBe(2);
      assertAllCreatedResourcesTracked(quietOscH);

      // Alerted: throw on 4th gain creation mid-voice
      const alertedGainH = createHarness({ failOnGainIndex: 4, startTimeSec: 0 });
      expect(() =>
        buildSteleBrazierIgniteVoice(alertedGainH.resources, { alertedEnemies: true }),
      ).toThrow(/Injected createGain failure #4/);
      expect(alertedGainH.ctx.createdBufferSources.length).toBe(1);
      expect(alertedGainH.ctx.createdOscillators.length).toBeGreaterThanOrEqual(2);
      assertAllCreatedResourcesTracked(alertedGainH);

      // Alerted: throw on 6th oscillator start (dark bronze warning shimmer)
      const alertedOscStartH = createHarness({ failOnOscStartIndex: 6, startTimeSec: 0 });
      expect(() =>
        buildSteleBrazierIgniteVoice(alertedOscStartH.resources, { alertedEnemies: true }),
      ).toThrow(/Injected oscillator start failure #6/);
      expect(alertedOscStartH.ctx.createdOscillators.length).toBe(6);
      assertAllCreatedResourcesTracked(alertedOscStartH);
    });

    it('registers every previously created node & source before mid-voice throws at EVERY throw point on buildFloorDescendVoice and buildEliteTrialVoice', () => {
      const cases: readonly {
        readonly label: string;
        readonly run: (resources: ProceduralVoiceResources) => EventVoiceResult;
      }[] = [
        {
          label: 'buildFloorDescendVoice (normal F2)',
          run: (r) => buildFloorDescendVoice(r, { floor: 2, isBossFloor: false }),
        },
        {
          label: 'buildFloorDescendVoice (boss F5)',
          run: (r) => buildFloorDescendVoice(r, { floor: 5, isBossFloor: true }),
        },
        {
          label: 'buildEliteTrialVoice (enter)',
          run: (r) => buildEliteTrialVoice(r, { kind: 'enter' }),
        },
        {
          label: 'buildEliteTrialVoice (accept)',
          run: (r) => buildEliteTrialVoice(r, { kind: 'accept' }),
        },
        {
          label: 'buildEliteTrialVoice (decline)',
          run: (r) => buildEliteTrialVoice(r, { kind: 'decline' }),
        },
      ];

      for (const c of cases) {
        // Measure exact node/source counts on a clean run
        const baseH = createHarness({ sampleRate: 44100, startTimeSec: 0 });
        const baseRes = c.run(baseH.resources);
        assertVoiceSpecCompliance(baseH, baseRes, 0.25);

        const filterCount = baseH.ctx.createdFilters.length;
        const gainCount = baseH.ctx.createdGains.length;
        const oscCount = baseH.ctx.createdOscillators.length;
        const bufCount = baseH.ctx.createdBufferSources.length;
        const totalStartCount = oscCount + bufCount;

        for (let idx = 1; idx <= filterCount; idx += 1) {
          const h = createHarness({ failOnFilterIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnFilterIndex=${idx}`).toThrow(
            new RegExp(`Injected createBiquadFilter failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= gainCount; idx += 1) {
          const h = createHarness({ failOnGainIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnGainIndex=${idx}`).toThrow(
            new RegExp(`Injected createGain failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= oscCount; idx += 1) {
          const h = createHarness({ failOnOscIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnOscIndex=${idx}`).toThrow(
            new RegExp(`Injected createOscillator failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= bufCount; idx += 1) {
          const h = createHarness({ failOnBufferSourceIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnBufferSourceIndex=${idx}`).toThrow(
            new RegExp(`Injected createBufferSource failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= oscCount; idx += 1) {
          const h = createHarness({ failOnOscStartIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnOscStartIndex=${idx}`).toThrow(
            new RegExp(`Injected oscillator start failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= bufCount; idx += 1) {
          const h = createHarness({ failOnBufferSourceStartIndex: idx, startTimeSec: 0 });
          expect(
            () => c.run(h.resources),
            `${c.label} failOnBufferSourceStartIndex=${idx}`,
          ).toThrow(new RegExp(`Injected bufferSource start failure #${idx}`));
          assertAllCreatedResourcesTracked(h);
        }

        for (let idx = 1; idx <= totalStartCount; idx += 1) {
          const h = createHarness({ failOnStartIndex: idx, startTimeSec: 0 });
          expect(() => c.run(h.resources), `${c.label} failOnStartIndex=${idx}`).toThrow(
            new RegExp(`Injected start failure #${idx}`),
          );
          assertAllCreatedResourcesTracked(h);
        }
      }
    });

    it('handles extreme AudioContext sampleRates (0, -1, 96000, NaN) with full spec compliance', () => {
      for (const sampleRate of [0, -1, 96000, Number.NaN]) {
        const h = createHarness({ sampleRate, startTimeSec: 0 });
        const res = buildShieldGainVoice(h.resources, { element: 'metal' });
        assertVoiceSpecCompliance(h, res, 0.3);
      }
    });
  });

  describe('Standalone Post-Envelope Event Voice Builders (Relic Synergy & Run Relight)', () => {
    interface StandaloneHarnessOptions {
      readonly sampleRate?: number;
      readonly noiseDurationSec?: number | null;
      readonly noiseBuffer?: MockAudioBuffer | null | undefined;
      readonly failOnGainIndex?: number;
      readonly failOnFilterIndex?: number;
      readonly failOnOscIndex?: number;
      readonly failOnBufferSourceIndex?: number;
      readonly failOnStartIndex?: number;
      readonly failOnOscStartIndex?: number;
      readonly failOnBufferSourceStartIndex?: number;
      readonly failOnConnectIndex?: number;
      readonly failOnStopIndex?: number;
    }

    interface StandaloneHarness {
      readonly ctx: MockAudioContext;
      readonly dest: MockGainNode;
      readonly noiseBuf: MockAudioBuffer | null | undefined;
      readonly audioCtx: AudioContext;
      readonly audioDest: GainNode;
      readonly audioNoiseBuf: AudioBuffer | null;
    }

    function createStandaloneHarness(opts?: StandaloneHarnessOptions): StandaloneHarness {
      const sampleRate = opts?.sampleRate ?? 44100;
      const ctx = new MockAudioContext({
        sampleRate,
        failOnGainIndex: opts?.failOnGainIndex,
        failOnFilterIndex: opts?.failOnFilterIndex,
        failOnOscIndex: opts?.failOnOscIndex,
        failOnBufferSourceIndex: opts?.failOnBufferSourceIndex,
        failOnStartIndex: opts?.failOnStartIndex,
        failOnOscStartIndex: opts?.failOnOscStartIndex,
        failOnBufferSourceStartIndex: opts?.failOnBufferSourceStartIndex,
        failOnConnectIndex: opts?.failOnConnectIndex,
        failOnStopIndex: opts?.failOnStopIndex,
      });
      const dest = new MockGainNode();
      const safeSr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
      const noiseDur = opts?.noiseDurationSec === undefined ? 1.5 : opts.noiseDurationSec;
      const noiseBuf =
        opts && 'noiseBuffer' in opts
          ? opts.noiseBuffer
          : noiseDur !== null
            ? new MockAudioBuffer(noiseDur, safeSr, 'noise')
            : null;
      return {
        ctx,
        dest,
        noiseBuf,
        audioCtx: ctx as unknown as AudioContext,
        audioDest: dest as unknown as GainNode,
        audioNoiseBuf: noiseBuf as unknown as AudioBuffer | null,
      };
    }

    function toVoiceHarnessView(h: StandaloneHarness, startSec: number): VoiceHarness {
      return {
        ctx: h.ctx,
        dest: h.dest,
        whiteNoiseBuffer: h.noiseBuf,
        pinkNoiseBuffer: h.noiseBuf,
        resources: {
          ctx: h.audioCtx,
          dest: h.audioDest,
          startTimeSec: startSec,
          whiteNoiseBuffer: h.audioNoiseBuf,
          pinkNoiseBuffer: h.audioNoiseBuf,
          rng: () => 0.37,
          sources: [],
          nodes: [],
        },
      };
    }

    function createStaticFilterCache(
      dest: MockGainNode,
      failOnCallIndex?: number,
    ): {
      readonly getStaticFilter: StaticFilterGetter;
      readonly filtersByKey: Map<string, MockBiquadFilterNode>;
      readonly calls: { type: BiquadFilterType; hz: number; q: number; t: number }[];
    } {
      const filtersByKey = new Map<string, MockBiquadFilterNode>();
      const calls: { type: BiquadFilterType; hz: number; q: number; t: number }[] = [];
      let callIndex = 0;

      const getStaticFilter: StaticFilterGetter = (type, frequencyHz, q, t) => {
        callIndex += 1;
        calls.push({ type, hz: frequencyHz, q, t });
        if (failOnCallIndex !== undefined && callIndex === failOnCallIndex) {
          throw new Error(`Injected getStaticFilter failure #${callIndex}`);
        }
        const key = `${type}|${frequencyHz}|${q}`;
        let filter = filtersByKey.get(key);
        if (filter === undefined) {
          filter = new MockBiquadFilterNode();
          filter.type = type;
          filter.frequency.value = frequencyHz;
          filter.Q.value = q;
          filter.connect(dest);
          filtersByKey.set(key, filter);
        }
        return filter as unknown as BiquadFilterNode;
      };

      return { getStaticFilter, filtersByKey, calls };
    }

    function assertStandaloneVoiceCompliance(
      h: StandaloneHarness,
      startSec: number,
      result: StandaloneEventVoiceResult,
      maxPeakGain: number,
      cachedStaticFilters: readonly MockBiquadFilterNode[] = [],
    ): number {
      const safeStart = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0;
      const sr = h.ctx.sampleRate;
      const nyquistCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;
      const cachedSet = new Set<unknown>(cachedStaticFilters);

      expect(Number.isFinite(result.endTimeSec)).toBe(true);
      expect(result.endTimeSec).toBeGreaterThan(safeStart);

      // Every created per-voice source is returned in result.sources
      const createdSources: (MockOscillatorNode | MockAudioBufferSourceNode)[] = [
        ...h.ctx.createdOscillators,
        ...h.ctx.createdBufferSources,
      ];
      expect(createdSources.length).toBeGreaterThan(0);
      expect(result.sources.length).toBe(createdSources.length);
      const sourceSet = new Set<unknown>(result.sources);
      expect(sourceSet.size).toBe(createdSources.length);
      for (const src of createdSources) {
        expect(sourceSet.has(src)).toBe(true);
        expect(src.started).toBe(true);
        expect(src.startTime).not.toBeNull();
        expect(src.startTime!).toBeGreaterThanOrEqual(0);
        const stop = src.effectiveStopTime;
        expect(stop).not.toBeNull();
        expect(stop!).toBeGreaterThan(src.startTime!);
        expect(stop!).toBeLessThan(result.endTimeSec);

        // Every source routes through a per-voice GainNode FIRST (never directly to a filter)
        expect(src.connections.length).toBeGreaterThan(0);
        for (const dst of src.connections) {
          expect(dst.nodeKind).toBe('gain');
          expect(cachedSet.has(dst)).toBe(false);
        }

        const paths: MockGainNode[][] = [];
        collectSourcePathsToDest(src, h.dest, [], paths);
        expect(paths.length).toBeGreaterThan(0);
      }

      // Every created per-voice processing node (excluding cached static filters & dest) is returned in result.nodes
      const createdPerVoiceNodes: MockAudioNode[] = [
        ...h.ctx.createdGains,
        ...h.ctx.createdFilters.filter((f) => !cachedSet.has(f)),
      ];
      expect(result.nodes.length).toBe(createdPerVoiceNodes.length);
      const nodeSet = new Set<unknown>(result.nodes);
      expect(nodeSet.size).toBe(createdPerVoiceNodes.length);
      expect(nodeSet.has(h.dest)).toBe(false);
      for (const cached of cachedStaticFilters) {
        expect(nodeSet.has(cached)).toBe(false);
      }
      for (const node of createdPerVoiceNodes) {
        expect(nodeSet.has(node)).toBe(true);
      }

      // Aesthetic & WebAudio spec checks
      for (const osc of h.ctx.createdOscillators) {
        expect(osc.type === 'sine' || osc.type === 'triangle').toBe(true);
        assertMonotonicParamSchedule(osc.frequency);
        for (const hz of osc.frequency.getAllScheduledValues()) {
          expect(Number.isFinite(hz)).toBe(true);
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyquistCap + 1e-6);
          if (nyquistCap >= 20) {
            expect(hz).toBeGreaterThanOrEqual(20 - 1e-6);
          }
        }
      }
      for (const filter of [...h.ctx.createdFilters, ...cachedStaticFilters]) {
        for (const hz of filter.frequency.getAllScheduledValues()) {
          expect(Number.isFinite(hz)).toBe(true);
          expect(hz).toBeGreaterThan(0);
          expect(hz).toBeLessThanOrEqual(nyquistCap + 1e-6);
        }
        for (const q of filter.Q.getAllScheduledValues()) {
          expect(Number.isFinite(q)).toBe(true);
          expect(q).toBeGreaterThan(0);
          expect(q).toBeLessThanOrEqual(20);
        }
      }
      for (const gain of h.ctx.createdGains) {
        assertMonotonicParamSchedule(gain.gain);
        for (const ev of gain.gain.events) {
          if (ev.kind === 'exponentialRampToValueAtTime') {
            expect(ev.value).toBeGreaterThanOrEqual(0.0001);
          }
        }
      }

      const peak = computeInstantaneousPeakGain(
        toVoiceHarnessView(h, safeStart),
        safeStart,
        result.endTimeSec,
      );
      expect(peak).toBeGreaterThan(0.001);
      expect(peak).toBeLessThan(maxPeakGain);
      return peak;
    }

    function assertStandaloneZeroLeaks(
      h: StandaloneHarness,
      cachedStaticFilters: readonly MockBiquadFilterNode[] = [],
    ): void {
      const cachedSet = new Set<MockAudioNode>(cachedStaticFilters);
      const perVoiceNodes: MockAudioNode[] = [
        ...h.ctx.createdGains,
        ...h.ctx.createdFilters.filter((f) => !cachedSet.has(f)),
        ...h.ctx.createdOscillators,
        ...h.ctx.createdBufferSources,
      ];
      for (const node of perVoiceNodes) {
        expect(node.connections.length).toBe(0);
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      }
      for (const src of [...h.ctx.createdOscillators, ...h.ctx.createdBufferSources]) {
        expect(src.onended).toBeNull();
        if (src.started) {
          expect(src.stopCallCount).toBeGreaterThanOrEqual(1);
          expect(src.stoppedImmediately).toBe(true);
        }
      }
      for (const cached of cachedStaticFilters) {
        expect(cached.disconnectCount).toBe(0);
        expect(cached.connections).toEqual([h.dest]);
      }
    }

    it('buildRelicSynergyVoice: differentiates tier 2 (D5->A5, ~0.42s) vs tier 3 (D4 undertone + D5->A5->E6 bloom, ~0.62s) with bounded peak < 0.28', () => {
      const t2H = createStandaloneHarness();
      const t2Res = buildRelicSynergyVoice(t2H.audioCtx, t2H.audioDest, t2H.audioNoiseBuf, 1.0, {
        tier: 2,
      });
      const t2Peak = assertStandaloneVoiceCompliance(t2H, 1.0, t2Res, 0.28);
      const t2Dur = t2Res.endTimeSec - 1.0;
      expect(t2Dur).toBeGreaterThanOrEqual(0.39);
      expect(t2Dur).toBeLessThanOrEqual(0.45);

      // Tier 2: ascending fifth D5 (587Hz) -> A5 (880Hz) + filtered lantern shimmer
      const t2D5 = t2H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 587)!;
      const t2A5 = t2H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 880)!;
      expect(t2D5).toBeDefined();
      expect(t2A5).toBeDefined();
      expect(t2A5.frequency.value / t2D5.frequency.value).toBeCloseTo(1.5, 2);
      expect(t2A5.startTime!).toBeGreaterThan(t2D5.startTime!);
      expect(t2H.ctx.createdBufferSources.length).toBe(1);

      const t3H = createStandaloneHarness();
      const t3Res = buildRelicSynergyVoice(t3H.audioCtx, t3H.audioDest, t3H.audioNoiseBuf, 1.0, {
        tier: 3,
      });
      const t3Peak = assertStandaloneVoiceCompliance(t3H, 1.0, t3Res, 0.28);
      const t3Dur = t3Res.endTimeSec - 1.0;
      expect(t3Dur).toBeGreaterThanOrEqual(0.59);
      expect(t3Dur).toBeLessThanOrEqual(0.66);

      // Tier 3: warm D4 (294Hz) undertone + 3-voice harmonic bloom D5 (587Hz) -> A5 (880Hz) -> E6 (1319Hz)
      const t3D4 = t3H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 294)!;
      const t3D5 = t3H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 587)!;
      const t3A5 = t3H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 880)!;
      const t3E6 = t3H.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 1319)!;
      expect(t3D4).toBeDefined();
      expect(t3D5).toBeDefined();
      expect(t3A5).toBeDefined();
      expect(t3E6).toBeDefined();
      expect(t3A5.startTime!).toBeGreaterThan(t3D5.startTime!);
      expect(t3E6.startTime!).toBeGreaterThan(t3A5.startTime!);

      // Tier 3 is distinctly richer, brighter, and longer than tier 2
      expect(t3H.ctx.createdOscillators.length).toBeGreaterThan(t2H.ctx.createdOscillators.length);
      expect(t3Dur).toBeGreaterThan(t2Dur + 0.15);
      expect(t3Peak).toBeGreaterThan(t2Peak);
      const t2Lp = t2H.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
      const t3Lp = t3H.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
      expect(t3Lp.frequency.value).toBeGreaterThan(t2Lp.frequency.value);

      // tier >= 3 (e.g. 4, 99) normalizes identically to tier 3 ('peak')
      for (const highTier of [4, 99]) {
        const hiH = createStandaloneHarness();
        const hiRes = buildRelicSynergyVoice(hiH.audioCtx, hiH.audioDest, hiH.audioNoiseBuf, 1.0, {
          tier: highTier,
        });
        assertStandaloneVoiceCompliance(hiH, 1.0, hiRes, 0.28);
        expect(hiH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value))).toEqual(
          t3H.ctx.createdOscillators.map((o) => Math.round(o.frequency.value)),
        );
        expect(hiRes.endTimeSec).toBeCloseTo(t3Res.endTimeSec, 5);
      }
    });

    it('buildRelicSynergyVoice: reducedStimulus softens brightness, lowers peak, and tightens duration across tier 2 and tier 3', () => {
      for (const tier of [2, 3] as const) {
        const normH = createStandaloneHarness();
        const normRes = buildRelicSynergyVoice(
          normH.audioCtx,
          normH.audioDest,
          normH.audioNoiseBuf,
          0.5,
          { tier, reducedStimulus: false },
        );
        const normPeak = assertStandaloneVoiceCompliance(normH, 0.5, normRes, 0.28);

        const calmH = createStandaloneHarness();
        const calmRes = buildRelicSynergyVoice(
          calmH.audioCtx,
          calmH.audioDest,
          calmH.audioNoiseBuf,
          0.5,
          { tier, reducedStimulus: true },
        );
        const calmPeak = assertStandaloneVoiceCompliance(calmH, 0.5, calmRes, 0.28);

        expect(calmPeak).toBeGreaterThanOrEqual(normPeak * 0.55);
        expect(calmPeak).toBeLessThanOrEqual(normPeak * 0.7);
        expect(calmRes.endTimeSec).toBeLessThan(normRes.endTimeSec - 0.04);

        const normLp = normH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
        const calmLp = calmH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
        expect(calmLp.frequency.value).toBeLessThan(normLp.frequency.value * 0.8);

        const normBp = normH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
        const calmBp = calmH.ctx.createdFilters.find((f) => f.type === 'bandpass')!;
        expect(calmBp.frequency.value).toBeLessThan(normBp.frequency.value * 0.8);

        // Highest-frequency shimmer oscillator trimmed < 0.5x
        const highestOsc = (h: StandaloneHarness): MockOscillatorNode =>
          h.ctx.createdOscillators.reduce((best, cur) =>
            cur.frequency.value > best.frequency.value ? cur : best,
          );
        const oscPeak = (osc: MockOscillatorNode): number =>
          Math.max(...(osc.connections[0] as MockGainNode).gain.getAllScheduledValues());
        expect(oscPeak(highestOsc(calmH))).toBeLessThan(oscPeak(highestOsc(normH)) * 0.5);
      }
    });

    it('buildRelicSynergyVoice: honors gainScale (< 0.28 * gainScale), noiseBuf === null, extreme sampleRate/startSec, and hostile/prototype-polluted opts', () => {
      // gainScale scaling
      const fullH = createStandaloneHarness();
      const fullRes = buildRelicSynergyVoice(
        fullH.audioCtx,
        fullH.audioDest,
        fullH.audioNoiseBuf,
        0,
        { tier: 3, gainScale: 1.0 },
      );
      const fullPeak = assertStandaloneVoiceCompliance(fullH, 0, fullRes, 0.28);

      for (const scale of [0.5, 0.25]) {
        const scH = createStandaloneHarness();
        const scRes = buildRelicSynergyVoice(scH.audioCtx, scH.audioDest, scH.audioNoiseBuf, 0, {
          tier: 3,
          gainScale: scale,
        });
        const scPeak = assertStandaloneVoiceCompliance(scH, 0, scRes, 0.28 * scale);
        expect(scPeak / fullPeak).toBeGreaterThanOrEqual(scale * 0.95);
        expect(scPeak / fullPeak).toBeLessThanOrEqual(scale * 1.08);
      }

      // noiseBuf === null, undefined, 0-duration, 0-length, ultra-short
      for (const buf of [
        null,
        undefined,
        new MockAudioBuffer(0, 44100, 'zero-dur'),
        new MockAudioBuffer(1.0, 44100, 'zero-len', 0),
      ]) {
        const h = createStandaloneHarness({ noiseBuffer: buf });
        const res = buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0.2, {
          tier: 3,
        });
        assertStandaloneVoiceCompliance(h, 0.2, res, 0.28);
        expect(h.ctx.createdBufferSources.length).toBe(0);
      }
      const shortH = createStandaloneHarness({ noiseDurationSec: 0.012 });
      const shortRes = buildRelicSynergyVoice(
        shortH.audioCtx,
        shortH.audioDest,
        shortH.audioNoiseBuf,
        0.2,
        { tier: 2 },
      );
      assertStandaloneVoiceCompliance(shortH, 0.2, shortRes, 0.28);

      // Extreme sampleRates & bad startSec
      for (const sr of [8000, 0, -1, 96000, Number.NaN]) {
        const h = createStandaloneHarness({ sampleRate: sr });
        const res = buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, Number.NaN, {
          tier: 3,
          gainScale: Number.POSITIVE_INFINITY,
        });
        assertStandaloneVoiceCompliance(h, 0, res, 0.28);
      }

      // Hostile, non-object, NaN/Infinity/negative, and prototype-polluted opts normalize safely to tier 2 normal
      const baselineH = createStandaloneHarness();
      const baselineRes = buildRelicSynergyVoice(
        baselineH.audioCtx,
        baselineH.audioDest,
        baselineH.audioNoiseBuf,
        0,
        { tier: 2 },
      );
      const baseOscFreqs = baselineH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value));
      const baseFilterFreqs = baselineH.ctx.createdFilters.map((f) => Math.round(f.frequency.value));

      const poisonedGetStaticFilter = vi.fn(() => {
        throw new Error('Inherited prototype getStaticFilter must never be invoked');
      });
      const protoPolluted = Object.create({
        tier: 3,
        reducedStimulus: true,
        gainScale: 0.1,
        getStaticFilter: poisonedGetStaticFilter,
      });
      const jsonProtoPolluted = JSON.parse(
        '{"__proto__":{"tier":3,"reducedStimulus":true,"gainScale":0.2}}',
      );

      const hostileOpts: readonly unknown[] = [
        undefined,
        null,
        42,
        'peak',
        true,
        [],
        Object.create(null),
        { tier: Number.NaN },
        { tier: Number.POSITIVE_INFINITY },
        { tier: Number.NEGATIVE_INFINITY },
        { tier: -5 },
        { tier: 0 },
        { tier: 1 },
        { tier: 2.99 },
        { tier: '3', reducedStimulus: 'true', gainScale: '0.1', getStaticFilter: 123 },
        protoPolluted,
        jsonProtoPolluted,
      ];

      for (const rawOpt of hostileOpts) {
        const h = createStandaloneHarness();
        const res = buildRelicSynergyVoice(
          h.audioCtx,
          h.audioDest,
          h.audioNoiseBuf,
          0,
          rawOpt as RelicSynergyVoiceOptions,
        );
        assertStandaloneVoiceCompliance(h, 0, res, 0.28);
        expect(h.ctx.createdOscillators.map((o) => Math.round(o.frequency.value))).toEqual(
          baseOscFreqs,
        );
        expect(h.ctx.createdFilters.map((f) => Math.round(f.frequency.value))).toEqual(
          baseFilterFreqs,
        );
        expect(res.endTimeSec).toBeCloseTo(baselineRes.endTimeSec, 5);
      }
      expect(poisonedGetStaticFilter).not.toHaveBeenCalled();
    });

    it('buildRunRelightVoice: flint spark transient + warm amber D3->A3/D4 lantern bloom (~0.38s), reducedStimulus tightening, noiseBuf === null & hostile opts', () => {
      const normH = createStandaloneHarness();
      const normRes = buildRunRelightVoice(normH.audioCtx, normH.audioDest, normH.audioNoiseBuf, 1.0);
      const normPeak = assertStandaloneVoiceCompliance(normH, 1.0, normRes, 0.28);
      const normDur = normRes.endTimeSec - 1.0;
      expect(normDur).toBeGreaterThanOrEqual(0.35);
      expect(normDur).toBeLessThanOrEqual(0.41);

      // Tactile flint-ignition noise spark starts at startSec with short duration
      expect(normH.ctx.createdBufferSources.length).toBe(1);
      expect(normH.ctx.createdBufferSources[0]!.startTime!).toBeCloseTo(1.0, 3);
      expect(normH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThanOrEqual(0.065);

      // Warm amber low-mid rise (D3 147Hz -> A3 220Hz) + soft D4 (294Hz) lantern bloom
      const riseOsc = normH.ctx.createdOscillators.find(
        (o) => Math.round(o.frequency.value) === 147,
      )!;
      const d4Osc = normH.ctx.createdOscillators.find((o) => Math.round(o.frequency.value) === 294)!;
      expect(riseOsc).toBeDefined();
      expect(d4Osc).toBeDefined();
      const riseVals = riseOsc.frequency.getAllScheduledValues().map((v) => Math.round(v));
      expect(riseVals[0]).toBe(147);
      expect(riseVals[riseVals.length - 1]).toBe(220);

      // reducedStimulus: softens spark transient, lowers overall peak (0.55x-0.70x), lowers LP (< 0.8x), and shortens tail
      const calmH = createStandaloneHarness();
      const calmRes = buildRunRelightVoice(
        calmH.audioCtx,
        calmH.audioDest,
        calmH.audioNoiseBuf,
        1.0,
        { reducedStimulus: true },
      );
      const calmPeak = assertStandaloneVoiceCompliance(calmH, 1.0, calmRes, 0.28);
      expect(calmPeak).toBeGreaterThanOrEqual(normPeak * 0.55);
      expect(calmPeak).toBeLessThanOrEqual(normPeak * 0.7);
      expect(calmRes.endTimeSec).toBeLessThan(normRes.endTimeSec - 0.04);

      const normLp = normH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
      const calmLp = calmH.ctx.createdFilters.find((f) => f.type === 'lowpass')!;
      expect(calmLp.frequency.value).toBeLessThan(normLp.frequency.value * 0.8);

      const sparkGain = (h: StandaloneHarness): number =>
        Math.max(
          ...(h.ctx.createdBufferSources[0]!.connections[0] as MockGainNode).gain.getAllScheduledValues(),
        );
      expect(sparkGain(calmH)).toBeLessThan(sparkGain(normH) * 0.55);
      expect(calmH.ctx.createdBufferSources[0]!.startDuration!).toBeLessThan(
        normH.ctx.createdBufferSources[0]!.startDuration!,
      );

      // Safe when noiseBuf === null (in both normal and reducedStimulus modes)
      const nullNormH = createStandaloneHarness({ noiseBuffer: null });
      const nullNormRes = buildRunRelightVoice(nullNormH.audioCtx, nullNormH.audioDest, null, 0.5);
      const nullNormPeak = assertStandaloneVoiceCompliance(nullNormH, 0.5, nullNormRes, 0.28);
      expect(nullNormH.ctx.createdBufferSources.length).toBe(0);

      const nullCalmH = createStandaloneHarness({ noiseBuffer: null });
      const nullCalmRes = buildRunRelightVoice(nullCalmH.audioCtx, nullCalmH.audioDest, null, 0.5, {
        reducedStimulus: true,
      });
      const nullCalmPeak = assertStandaloneVoiceCompliance(nullCalmH, 0.5, nullCalmRes, 0.28);
      expect(nullCalmH.ctx.createdBufferSources.length).toBe(0);
      expect(nullCalmPeak).toBeLessThanOrEqual(nullNormPeak * 0.7);
      expect(nullCalmRes.endTimeSec).toBeLessThan(nullNormRes.endTimeSec - 0.04);

      // gainScale (< 0.28 * gainScale) with explicit ~0.5x ratio verification
      const halfH = createStandaloneHarness();
      const halfRes = buildRunRelightVoice(halfH.audioCtx, halfH.audioDest, halfH.audioNoiseBuf, 0, {
        gainScale: 0.5,
      });
      const halfPeak = assertStandaloneVoiceCompliance(halfH, 0, halfRes, 0.28 * 0.5);
      expect(halfPeak / normPeak).toBeGreaterThanOrEqual(0.5 * 0.95);
      expect(halfPeak / normPeak).toBeLessThanOrEqual(0.5 * 1.08);

      // Hostile / prototype-polluted opts & extreme sampleRates
      const poisonedGetter = vi.fn(() => {
        throw new Error('Inherited prototype getStaticFilter must never be invoked');
      });
      const protoPolluted = Object.create({
        reducedStimulus: true,
        gainScale: 0.1,
        getStaticFilter: poisonedGetter,
      });
      for (const rawOpt of [undefined, null, 'bad', 123, [], Object.create(null), protoPolluted]) {
        const h = createStandaloneHarness({ sampleRate: 8000 });
        const res = buildRunRelightVoice(
          h.audioCtx,
          h.audioDest,
          h.audioNoiseBuf,
          -10,
          rawOpt as RunRelightVoiceOptions,
        );
        assertStandaloneVoiceCompliance(h, 0, res, 0.28);
      }
      expect(poisonedGetter).not.toHaveBeenCalled();
    });

    it('uses optional getStaticFilter strictly post-envelope (zero direct source-to-static-filter connection, zero param mutation, reusable across calls)', () => {
      const runners: readonly {
        readonly label: string;
        readonly run: (
          h: StandaloneHarness,
          getStaticFilter: StaticFilterGetter,
        ) => StandaloneEventVoiceResult;
      }[] = [
        {
          label: 'buildRelicSynergyVoice (tier 2)',
          run: (h, getStaticFilter) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, {
              tier: 2,
              getStaticFilter,
            }),
        },
        {
          label: 'buildRelicSynergyVoice (tier 3, calm)',
          run: (h, getStaticFilter) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, {
              tier: 3,
              reducedStimulus: true,
              getStaticFilter,
            }),
        },
        {
          label: 'buildRunRelightVoice (normal)',
          run: (h, getStaticFilter) =>
            buildRunRelightVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, {
              getStaticFilter,
            }),
        },
        {
          label: 'buildRunRelightVoice (calm, null noise)',
          run: (h, getStaticFilter) =>
            buildRunRelightVoice(h.audioCtx, h.audioDest, null, 0, {
              reducedStimulus: true,
              getStaticFilter,
            }),
        },
      ];

      for (const r of runners) {
        const h = createStandaloneHarness();
        const cache = createStaticFilterCache(h.dest);

        const res1 = r.run(h, cache.getStaticFilter);
        const cachedFiltersAfter1 = [...cache.filtersByKey.values()];
        expect(cachedFiltersAfter1.length).toBeGreaterThan(0);
        // Zero transient filters allocated when getStaticFilter is provided
        expect(h.ctx.createdFilters.length).toBe(0);
        assertStandaloneVoiceCompliance(h, 0, res1, 0.28, cachedFiltersAfter1);

        // Verify ZERO direct source connection into any cached static filter & zero param automation/re-connect
        const cachedSet = new Set<MockAudioNode>(cachedFiltersAfter1);
        for (const src of [...h.ctx.createdOscillators, ...h.ctx.createdBufferSources]) {
          for (const dst of src.connections) {
            expect(cachedSet.has(dst), `${r.label}: source connected directly to static filter`).toBe(
              false,
            );
            expect(dst.nodeKind).toBe('gain');
          }
        }
        for (const cached of cachedFiltersAfter1) {
          expect(cached.frequency.events.length).toBe(0);
          expect(cached.Q.events.length).toBe(0);
          expect(cached.connections).toEqual([h.dest]);
          expect(res1.nodes).not.toContain(cached);
        }

        // Second call reuses the exact same cached static filters without allocating new ones
        const countAfter1 = cache.filtersByKey.size;
        r.run(h, cache.getStaticFilter);
        expect(cache.filtersByKey.size).toBe(countAfter1);
        expect(h.ctx.createdFilters.length).toBe(0);
      }
    });

    it('never calls Math.random across buildRelicSynergyVoice and buildRunRelightVoice', () => {
      const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
        throw new Error('Math.random must never be called by procedural voice builders');
      });
      try {
        for (const tier of [2, 3] as const) {
          for (const reducedStimulus of [false, true]) {
            for (const hasNoise of [true, false]) {
              const h = createStandaloneHarness({ noiseDurationSec: hasNoise ? 1.5 : null });
              const res = buildRelicSynergyVoice(
                h.audioCtx,
                h.audioDest,
                hasNoise ? h.audioNoiseBuf : null,
                0,
                { tier, reducedStimulus },
              );
              assertStandaloneVoiceCompliance(h, 0, res, 0.28);
            }
          }
        }
        for (const reducedStimulus of [false, true]) {
          for (const hasNoise of [true, false]) {
            const h = createStandaloneHarness({ noiseDurationSec: hasNoise ? 1.5 : null });
            const res = buildRunRelightVoice(
              h.audioCtx,
              h.audioDest,
              hasNoise ? h.audioNoiseBuf : null,
              0,
              { reducedStimulus },
            );
            assertStandaloneVoiceCompliance(h, 0, res, 0.28);
          }
        }
        expect(randomSpy).not.toHaveBeenCalled();
      } finally {
        randomSpy.mockRestore();
      }
    });

    it('rolls back with ZERO leaked live nodes on fault-injection throw at EVERY creation, getStaticFilter, connect, start, and stop point', () => {
      const cases: readonly {
        readonly label: string;
        readonly useStaticFilter: boolean;
        readonly run: (
          h: StandaloneHarness,
          getStaticFilter?: StaticFilterGetter,
        ) => StandaloneEventVoiceResult;
      }[] = [
        {
          label: 'buildRelicSynergyVoice (tier 2, transient filters)',
          useStaticFilter: false,
          run: (h) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, { tier: 2 }),
        },
        {
          label: 'buildRelicSynergyVoice (tier 3, transient filters)',
          useStaticFilter: false,
          run: (h) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, { tier: 3 }),
        },
        {
          label: 'buildRelicSynergyVoice (tier 3, cached getStaticFilter)',
          useStaticFilter: true,
          run: (h, getStaticFilter) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, {
              tier: 3,
              getStaticFilter,
            }),
        },
        {
          label: 'buildRunRelightVoice (transient filters)',
          useStaticFilter: false,
          run: (h) => buildRunRelightVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0),
        },
        {
          label: 'buildRunRelightVoice (cached getStaticFilter)',
          useStaticFilter: true,
          run: (h, getStaticFilter) =>
            buildRunRelightVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0, {
              getStaticFilter,
            }),
        },
      ];

      for (const c of cases) {
        const baseH = createStandaloneHarness();
        const baseCache = c.useStaticFilter ? createStaticFilterCache(baseH.dest) : null;
        const baseRes = c.run(baseH, baseCache?.getStaticFilter);
        assertStandaloneVoiceCompliance(
          baseH,
          0,
          baseRes,
          0.28,
          baseCache ? [...baseCache.filtersByKey.values()] : [],
        );

        const filterCount = baseH.ctx.createdFilters.length;
        const gainCount = baseH.ctx.createdGains.length;
        const oscCount = baseH.ctx.createdOscillators.length;
        const bufCount = baseH.ctx.createdBufferSources.length;
        const connectCount = baseH.ctx.connectCount;
        const startCount = oscCount + bufCount;
        const stopCount = baseH.ctx.stopCount;
        const staticCallsCount = baseCache ? baseCache.calls.length : 0;

        for (let idx = 1; idx <= filterCount; idx += 1) {
          const h = createStandaloneHarness({ failOnFilterIndex: idx });
          expect(() => c.run(h), `${c.label} failOnFilterIndex=${idx}`).toThrow(
            new RegExp(`Injected createBiquadFilter failure #${idx}`),
          );
          assertStandaloneZeroLeaks(h);
        }

        for (let idx = 1; idx <= staticCallsCount; idx += 1) {
          const h = createStandaloneHarness();
          const cache = createStaticFilterCache(h.dest, idx);
          expect(
            () => c.run(h, cache.getStaticFilter),
            `${c.label} failOnStaticFilter=${idx}`,
          ).toThrow(new RegExp(`Injected getStaticFilter failure #${idx}`));
          assertStandaloneZeroLeaks(h, [...cache.filtersByKey.values()]);
        }

        for (let idx = 1; idx <= gainCount; idx += 1) {
          const h = createStandaloneHarness({ failOnGainIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(() => c.run(h, cache?.getStaticFilter), `${c.label} failOnGainIndex=${idx}`).toThrow(
            new RegExp(`Injected createGain failure #${idx}`),
          );
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }

        for (let idx = 1; idx <= oscCount; idx += 1) {
          const h = createStandaloneHarness({ failOnOscIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(() => c.run(h, cache?.getStaticFilter), `${c.label} failOnOscIndex=${idx}`).toThrow(
            new RegExp(`Injected createOscillator failure #${idx}`),
          );
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }

        for (let idx = 1; idx <= bufCount; idx += 1) {
          const h = createStandaloneHarness({ failOnBufferSourceIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(
            () => c.run(h, cache?.getStaticFilter),
            `${c.label} failOnBufferSourceIndex=${idx}`,
          ).toThrow(new RegExp(`Injected createBufferSource failure #${idx}`));
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }

        for (let idx = 1; idx <= connectCount; idx += 1) {
          const h = createStandaloneHarness({ failOnConnectIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(
            () => c.run(h, cache?.getStaticFilter),
            `${c.label} failOnConnectIndex=${idx}`,
          ).toThrow(new RegExp(`Injected connect failure #${idx}`));
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }

        for (let idx = 1; idx <= startCount; idx += 1) {
          const h = createStandaloneHarness({ failOnStartIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(
            () => c.run(h, cache?.getStaticFilter),
            `${c.label} failOnStartIndex=${idx}`,
          ).toThrow(new RegExp(`Injected start failure #${idx}`));
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }

        for (let idx = 1; idx <= stopCount; idx += 1) {
          const h = createStandaloneHarness({ failOnStopIndex: idx });
          const cache = c.useStaticFilter ? createStaticFilterCache(h.dest) : null;
          expect(
            () => c.run(h, cache?.getStaticFilter),
            `${c.label} failOnStopIndex=${idx}`,
          ).toThrow(new RegExp(`Injected stop failure #${idx}`));
          assertStandaloneZeroLeaks(h, cache ? [...cache.filtersByKey.values()] : []);
        }
      }
    });

    it('R108-Play-2 Scope 1: routes static post-envelope thudLp & settleLp through resources.getStaticFilter without tracking or direct source connections', () => {
      const staticCases: readonly {
        readonly label: string;
        readonly invoke: (r: ProceduralVoiceResources) => EventVoiceResult;
      }[] = [
        { label: 'buildBlockedThudVoice (wall)', invoke: (r) => buildBlockedThudVoice(r, { kind: 'wall' }) },
        {
          label: 'buildBlockedThudVoice (rejected)',
          invoke: (r) => buildBlockedThudVoice(r, { kind: 'rejected' }),
        },
        { label: 'buildWaitSettleVoice', invoke: (r) => buildWaitSettleVoice(r) },
      ];

      for (const tc of staticCases) {
        const h = createHarness();
        const cache = createStaticFilterCache(h.dest);
        const resourcesWithStatic: ProceduralVoiceResources = {
          ...h.resources,
          getStaticFilter: cache.getStaticFilter,
        };

        const res1 = tc.invoke(resourcesWithStatic);
        expect(res1.endTimeSec).toBeGreaterThan(h.resources.startTimeSec);
        expect(cache.filtersByKey.size).toBe(1);
        const cached = [...cache.filtersByKey.values()][0]!;
        expect(cached.type).toBe('lowpass');
        expect(cached.frequency.events).toHaveLength(0);
        expect(cached.Q.events).toHaveLength(0);
        expect(cached.connections).toEqual([h.dest]);
        expect(h.resources.nodes).not.toContain(cached);
        // Zero direct AudioScheduledSourceNode -> cached static filter connection
        for (const src of [...h.ctx.createdOscillators, ...h.ctx.createdBufferSources]) {
          expect(src.connections).not.toContain(cached);
        }

        // Second call reuses the exact same cached static filter without growing cache
        const filtersAfter1 = h.ctx.createdFilters.length;
        tc.invoke(resourcesWithStatic);
        expect(cache.filtersByKey.size).toBe(1);
        // Transient inner noise BP still allocates per call, but the shared LP is reused
        expect(h.ctx.createdFilters.length).toBeGreaterThan(filtersAfter1);
        expect(cached.frequency.events).toHaveLength(0);
        expect(cached.Q.events).toHaveLength(0);
      }
    });

    it('cad6b44a P2-1/2/4: guards sub-1ms standalone noise, enforces readOwnOption on floorDescend/eliteTrial, and verifies full boundary matrix for standalone builders', () => {
      // P2-1: Sub-1ms noiseBuf (< 0.001s) must be skipped BEFORE allocating filter/source/gain
      const subMsCases: readonly {
        readonly label: string;
        readonly run: (h: StandaloneHarness, getStaticFilter?: StaticFilterGetter) => StandaloneEventVoiceResult;
      }[] = [
        {
          label: 'buildRelicSynergyVoice (tier 2)',
          run: (h, getStaticFilter) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0.5, {
              tier: 2,
              ...(getStaticFilter !== undefined ? { getStaticFilter } : {}),
            }),
        },
        {
          label: 'buildRelicSynergyVoice (tier 3)',
          run: (h, getStaticFilter) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0.5, {
              tier: 3,
              ...(getStaticFilter !== undefined ? { getStaticFilter } : {}),
            }),
        },
        {
          label: 'buildRunRelightVoice',
          run: (h, getStaticFilter) =>
            buildRunRelightVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, 0.5, {
              ...(getStaticFilter !== undefined ? { getStaticFilter } : {}),
            }),
        },
      ];

      for (const sc of subMsCases) {
        const subMsBuf = new MockAudioBuffer(0.0005, 48000, 'sub-1ms', 24);
        const h = createStandaloneHarness({ noiseBuffer: subMsBuf });
        const cache = createStaticFilterCache(h.dest);
        const res = sc.run(h, cache.getStaticFilter);
        assertStandaloneVoiceCompliance(h, 0.5, res, 0.28, [...cache.filtersByKey.values()]);
        expect(h.ctx.createdBufferSources, `${sc.label} sub-1ms skips bufferSource`).toHaveLength(0);
        expect(
          [...cache.filtersByKey.values()].filter((f) => f.type === 'bandpass'),
          `${sc.label} sub-1ms skips bandpass filter allocation`,
        ).toHaveLength(0);
      }

      // P2-2: readOwnOption parity on buildFloorDescendVoice & buildEliteTrialVoice (ignore inherited prototype props)
      const baseFloorH = createHarness();
      const baseFloorRes = buildFloorDescendVoice(baseFloorH.resources);
      const protoFloorOpts = Object.create({
        floor: 5,
        isBossFloor: true,
        reducedStimulus: true,
        gainScale: 0.1,
      }) as FloorDescendVoiceOptions;
      const protoFloorH = createHarness();
      const protoFloorRes = buildFloorDescendVoice(protoFloorH.resources, protoFloorOpts);
      expect(protoFloorRes.endTimeSec).toBeCloseTo(baseFloorRes.endTimeSec, 5);
      expect(protoFloorH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value))).toEqual(
        baseFloorH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value)),
      );
      expect(protoFloorH.ctx.createdFilters.map((f) => Math.round(f.frequency.value))).toEqual(
        baseFloorH.ctx.createdFilters.map((f) => Math.round(f.frequency.value)),
      );

      const baseTrialH = createHarness();
      const baseTrialRes = buildEliteTrialVoice(baseTrialH.resources);
      const protoTrialOpts = Object.create({
        kind: 'accept',
        reducedStimulus: true,
        gainScale: 0.1,
      }) as EliteTrialVoiceOptions;
      const protoTrialH = createHarness();
      const protoTrialRes = buildEliteTrialVoice(protoTrialH.resources, protoTrialOpts);
      expect(protoTrialRes.endTimeSec).toBeCloseTo(baseTrialRes.endTimeSec, 5);
      expect(protoTrialH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value))).toEqual(
        baseTrialH.ctx.createdOscillators.map((o) => Math.round(o.frequency.value)),
      );
      expect(protoTrialH.ctx.createdFilters.map((f) => Math.round(f.frequency.value))).toEqual(
        baseTrialH.ctx.createdFilters.map((f) => Math.round(f.frequency.value)),
      );

      // P2-4: Shared boundary matrix (sampleRate, startSec, gainScale, unusable/sub-1ms noiseBuf)
      // across buildRelicSynergyVoice (tier 2 & 3) and buildRunRelightVoice
      const extremeSampleRates: readonly number[] = [0, -1, 8000, 96000, Number.NaN];
      const extremeStartSecs: readonly number[] = [
        -10,
        Number.NaN,
        Number.NEGATIVE_INFINITY,
        Number.POSITIVE_INFINITY,
      ];
      const extremeGainScales: readonly number[] = [
        Number.NaN,
        Number.NEGATIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        -3,
        0,
        12,
      ];
      const unusableNoiseBufs: readonly (MockAudioBuffer | null | undefined)[] = [
        null,
        undefined,
        new MockAudioBuffer(0, 48000, 'zero-dur'),
        new MockAudioBuffer(1.0, 48000, 'zero-len', 0),
        new MockAudioBuffer(0.0005, 48000, 'sub-1ms', 24),
      ];

      for (const builder of [
        {
          label: 'buildRelicSynergyVoice(tier2)',
          invoke: (
            h: StandaloneHarness,
            startSec: number,
            opts?: { readonly gainScale?: number; readonly getStaticFilter?: StaticFilterGetter },
          ) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, startSec, {
              tier: 2,
              ...opts,
            }),
        },
        {
          label: 'buildRelicSynergyVoice(tier3)',
          invoke: (
            h: StandaloneHarness,
            startSec: number,
            opts?: { readonly gainScale?: number; readonly getStaticFilter?: StaticFilterGetter },
          ) =>
            buildRelicSynergyVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, startSec, {
              tier: 3,
              ...opts,
            }),
        },
        {
          label: 'buildRunRelightVoice',
          invoke: (
            h: StandaloneHarness,
            startSec: number,
            opts?: { readonly gainScale?: number; readonly getStaticFilter?: StaticFilterGetter },
          ) => buildRunRelightVoice(h.audioCtx, h.audioDest, h.audioNoiseBuf, startSec, opts),
        },
      ]) {
        for (const sr of extremeSampleRates) {
          const h = createStandaloneHarness({ sampleRate: sr });
          const requestedHz: number[] = [];
          const cache = createStaticFilterCache(h.dest);
          const wrappedGetter: StaticFilterGetter = (type, frequencyHz, q, t) => {
            requestedHz.push(frequencyHz);
            return cache.getStaticFilter(type, frequencyHz, q, t);
          };
          const res = builder.invoke(h, 0.25, { getStaticFilter: wrappedGetter });
          assertStandaloneVoiceCompliance(h, 0.25, res, 0.28, [...cache.filtersByKey.values()]);
          if (sr === 8000) {
            expect(requestedHz.length).toBeGreaterThan(0);
            for (const hz of requestedHz) {
              expect(hz, `${builder.label} 8kHz getStaticFilter Nyquist <= 3600Hz`).toBeLessThanOrEqual(
                3600,
              );
            }
          }
        }
        for (const badStart of extremeStartSecs) {
          const h = createStandaloneHarness();
          const res = builder.invoke(h, badStart);
          assertStandaloneVoiceCompliance(h, 0, res, 0.28);
        }
        for (const badScale of extremeGainScales) {
          const h = createStandaloneHarness();
          const res = builder.invoke(h, 0.1, { gainScale: badScale });
          const strictCap =
            Number.isFinite(badScale) && badScale <= 0 ? 0.28 * 0.08 : 0.28;
          assertStandaloneVoiceCompliance(h, 0.1, res, strictCap);
        }
        for (const badBuf of unusableNoiseBufs) {
          const h = createStandaloneHarness({ noiseBuffer: badBuf });
          const res = builder.invoke(h, 0.1);
          assertStandaloneVoiceCompliance(h, 0.1, res, 0.28);
          expect(h.ctx.createdBufferSources).toHaveLength(0);
        }
      }
    });

    it('[R26-2] degrades safely without throwing when direct voice builders receive throwing own getters or hostile Proxy opts', () => {
      const throwingOpts: Record<string, unknown> = {};
      for (const prop of [
        'floor',
        'isBossFloor',
        'kind',
        'tier',
        'gainScale',
        'reducedStimulus',
        'getStaticFilter',
      ]) {
        Object.defineProperty(throwingOpts, prop, {
          enumerable: true,
          get() {
            throw new Error(`hostile getter on ${prop}`);
          },
        });
      }
      const throwingProxy = new Proxy(
        {},
        {
          getOwnPropertyDescriptor() {
            throw new Error('hostile proxy getOwnPropertyDescriptor');
          },
          get() {
            throw new Error('hostile proxy get');
          },
        },
      );

      for (const hostile of [throwingOpts, throwingProxy]) {
        const h1 = createHarness({ startTimeSec: 0.25 });
        const r1 = buildFloorDescendVoice(
          h1.resources,
          hostile as unknown as Parameters<typeof buildFloorDescendVoice>[1],
        );
        assertVoiceSpecCompliance(h1, r1, 0.28);

        const h2 = createHarness({ startTimeSec: 0.25 });
        const r2 = buildEliteTrialVoice(
          h2.resources,
          hostile as unknown as Parameters<typeof buildEliteTrialVoice>[1],
        );
        assertVoiceSpecCompliance(h2, r2, 0.28);

        const h3 = createStandaloneHarness();
        const r3 = buildRelicSynergyVoice(
          h3.audioCtx,
          h3.audioDest,
          h3.audioNoiseBuf,
          0.25,
          hostile as unknown as Parameters<typeof buildRelicSynergyVoice>[4],
        );
        assertStandaloneVoiceCompliance(h3, 0.25, r3, 0.28);

        const h4 = createStandaloneHarness();
        const r4 = buildRunRelightVoice(
          h4.audioCtx,
          h4.audioDest,
          h4.audioNoiseBuf,
          0.25,
          hostile as unknown as Parameters<typeof buildRunRelightVoice>[4],
        );
        assertStandaloneVoiceCompliance(h4, 0.25, r4, 0.28);
      }
    });
  });
});
