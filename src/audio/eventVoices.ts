/**
 * Procedural WebAudio event & climax voice builders (Track 2.3 + Track 3)
 * for Nightcodex (夜谱 · 表现组).
 *
 * Sonic direction:
 * - 100% procedural WebAudio API synthesis; zero external assets or `src/sim` imports.
 * - Nocturnal Eastern acoustic craft: warm sine/triangle tonal bodies, D-minor &
 *   A-minor Chinese pentatonic intervals, inharmonic bronze/jade/chime overtones,
 *   and bandpass/lowpass filtered noise transients — zero square or sawtooth buzz.
 * - Strictly positive finite frequencies, Q values, and exponential ramp floors
 *   (`MIN_EXP_GAIN = 0.0001`), with Nyquist-safe filter & oscillator clamping.
 * - Every created processing node is registered immediately into `resources.nodes`
 *   and every scheduled source into `resources.sources` BEFORE starting, ensuring
 *   leak-free `onended` cleanup, mid-voice error rollback, and `dispose()` teardown.
 */

import type { ElementId } from '../render/palette';
import { isValidElementId, type ProceduralVoiceResources } from './elementSfx';

// =============================================================================
// Public Return & Option Types
// =============================================================================

export interface EventVoiceResult {
  readonly endTimeSec: number;
}

export interface StandaloneEventVoiceResult extends EventVoiceResult {
  readonly sources: readonly AudioScheduledSourceNode[];
  readonly nodes: readonly AudioNode[];
}

export type StaticFilterGetter = (
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
) => BiquadFilterNode;

export interface VictoryFanfareVoiceOptions {
  readonly isFinalBoss?: boolean;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface DefeatStingerVoiceOptions {
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface ShieldGainVoiceOptions {
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BuffGainVoiceOptions {
  readonly statusId?: string;
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BossChargeVoiceOptions {
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BossElementShiftVoiceOptions {
  readonly toElement?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BossInterruptPayoffVoiceOptions {
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BlockedThudVoiceOptions {
  readonly kind?: 'wall' | 'rejected';
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface EncounterStartVoiceOptions {
  readonly tier?: 'normal' | 'elite' | 'boss';
  readonly initiatedBy?: 'player' | 'enemy';
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface VaultAlarmVoiceOptions {
  readonly kind?: 'plunder' | 'chase';
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface CorrodeTideSurgeVoiceOptions {
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface WaitSettleVoiceOptions {
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export type TrapTriggerKind = 'spike_plate' | 'ember_vent' | 'corrode_snare';

export interface TrapTriggerVoiceOptions {
  readonly kind?: TrapTriggerKind;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface EvadeWhooshVoiceOptions {
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export type LandmarkRitualKind =
  | 'sanctuary_enter'
  | 'sanctuary_kindle'
  | 'sanctuary_meditate'
  | 'vault_enter'
  | 'altar_enter'
  | 'altar_blood_pact';

export interface LandmarkRitualVoiceOptions {
  readonly kind?: LandmarkRitualKind;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface LoreVaultChimeVoiceOptions {
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface BossSummonVoiceOptions {
  readonly element?: ElementId;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface SteleBrazierIgniteVoiceOptions {
  readonly alertedEnemies?: boolean;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export interface FloorDescendVoiceOptions {
  readonly floor?: number;
  readonly isBossFloor?: boolean;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export type EliteTrialVoiceKind = 'enter' | 'accept' | 'decline';

export interface EliteTrialVoiceOptions {
  readonly kind?: EliteTrialVoiceKind;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
}

export type RelicSynergyTierKind = 'resonance' | 'peak';

export interface RelicSynergyVoiceOptions {
  readonly tier?: 2 | 3 | number;
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
  readonly getStaticFilter?: StaticFilterGetter;
  readonly acquireDynamicFilter?: () => BiquadFilterNode;
}

export interface RunRelightVoiceOptions {
  readonly reducedStimulus?: boolean;
  readonly gainScale?: number;
  readonly getStaticFilter?: StaticFilterGetter;
  readonly acquireDynamicFilter?: () => BiquadFilterNode;
}

export interface EncounterDispersedVoiceOptions {
  readonly count?: number;
  readonly gainScale?: number;
  readonly reducedStimulus?: boolean;
  readonly acquireDynamicFilter?: () => BiquadFilterNode;
}

// =============================================================================
// Musical Tuning & WuXing Spectral Profiles
// =============================================================================

/** Safe positive gain floor for WebAudio exponential ramps (-80 dB). */
const MIN_EXP_GAIN = 0.0001;
const MIN_FREQ_HZ = 20;
const MAX_FREQ_HZ = 18000;

/** Calm (`reducedStimulus`) shaping constants (gentler peak ~0.60x–0.66x, warmer LP, softer transients). */
const CALM_GAIN_MUL = 0.65;
const CALM_FILTER_MUL = 0.68;
const CALM_NOISE_GAIN_MUL = 0.85;
const CALM_NOISE_DUR_MUL = 0.78;
const CALM_HIGH_HARM_MUL = 0.78;

/** Stop padding after envelope reaches -80 dB and tail margin before `endTimeSec`. */
const OSC_STOP_PAD_SEC = 0.008;
const VOICE_END_MARGIN_SEC = 0.006;

/** D-minor Chinese pentatonic (D 羽调式: D, F, G, A, C), A4 = 440Hz. */
const PENTA_D = Object.freeze({
  A2: 110.0,
  D3: 146.83,
  F3: 174.61,
  G3: 196.0,
  A3: 220.0,
  C4: 261.63,
  D4: 293.66,
  F4: 349.23,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  D5: 587.33,
  F5: 698.46,
  A5: 880.0,
});

/** A-minor Chinese pentatonic (A 羽调式, Boss/Deep-Floor modulation: A, C, D, E, G), A4 = 440Hz. */
const PENTA_A = Object.freeze({
  A2: 110.0,
  C3: 130.81,
  D3: 146.83,
  E3: 164.81,
  G3: 196.0,
  A3: 220.0,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  E5: 659.26,
});

interface WuXingSpectralProfile {
  readonly anchorHz: number;
  readonly lowHz: number;
  readonly wardRootHz: number;
  readonly interruptRootHz: number;
  readonly buffTriadHz: readonly [number, number, number];
  readonly overtoneRatio: number;
  readonly filterBias: number;
  readonly resonanceBpHz: number;
  readonly resonanceQ: number;
}

const DEFAULT_NEUTRAL_PROFILE: WuXingSpectralProfile = Object.freeze({
  anchorHz: PENTA_D.A4,
  lowHz: PENTA_A.A3,
  wardRootHz: PENTA_D.D4,
  interruptRootHz: PENTA_D.A4,
  buffTriadHz: Object.freeze([PENTA_D.D4, PENTA_D.G4, PENTA_D.A4] as const),
  overtoneRatio: 2.0,
  filterBias: 1.0,
  resonanceBpHz: 1850,
  resonanceQ: 2.6,
});

const WUXING_SPECTRAL_PROFILES: Readonly<Record<ElementId, WuXingSpectralProfile>> = Object.freeze({
  metal: Object.freeze({
    anchorHz: PENTA_D.D5,
    lowHz: PENTA_D.C4,
    wardRootHz: PENTA_D.A4,
    interruptRootHz: PENTA_D.C5,
    buffTriadHz: Object.freeze([PENTA_D.G4, PENTA_D.A4, PENTA_D.D5] as const),
    overtoneRatio: 2.42,
    filterBias: 1.22,
    resonanceBpHz: 2850,
    resonanceQ: 3.2,
  }),
  wood: Object.freeze({
    anchorHz: PENTA_D.G4,
    lowHz: PENTA_D.G3,
    wardRootHz: PENTA_D.F4,
    interruptRootHz: PENTA_D.F4,
    buffTriadHz: Object.freeze([PENTA_D.D4, PENTA_D.G4, PENTA_D.C5] as const),
    overtoneRatio: 1.5,
    filterBias: 1.0,
    resonanceBpHz: 1560,
    resonanceQ: 2.4,
  }),
  water: Object.freeze({
    anchorHz: PENTA_D.C5,
    lowHz: PENTA_D.A3,
    wardRootHz: PENTA_D.C4,
    interruptRootHz: PENTA_D.A4,
    buffTriadHz: Object.freeze([PENTA_D.F4, PENTA_D.G4, PENTA_D.C5] as const),
    overtoneRatio: 2.01,
    filterBias: 1.08,
    resonanceBpHz: 2100,
    resonanceQ: 3.8,
  }),
  fire: Object.freeze({
    anchorHz: PENTA_D.A4,
    lowHz: PENTA_D.F3,
    wardRootHz: PENTA_D.G4,
    interruptRootHz: PENTA_D.G4,
    buffTriadHz: Object.freeze([PENTA_D.F4, PENTA_D.A4, PENTA_D.D5] as const),
    overtoneRatio: 1.98,
    filterBias: 1.14,
    resonanceBpHz: 1820,
    resonanceQ: 2.0,
  }),
  earth: Object.freeze({
    anchorHz: PENTA_D.D4,
    lowHz: PENTA_D.D3,
    wardRootHz: PENTA_D.D4,
    interruptRootHz: PENTA_D.D4,
    buffTriadHz: Object.freeze([PENTA_D.D4, PENTA_D.F4, PENTA_D.A4] as const),
    overtoneRatio: 1.41,
    filterBias: 0.78,
    resonanceBpHz: 740,
    resonanceQ: 1.8,
  }),
});

function resolveWuXingProfile(element: ElementId | undefined): WuXingSpectralProfile {
  return isValidElementId(element) ? WUXING_SPECTRAL_PROFILES[element] : DEFAULT_NEUTRAL_PROFILE;
}

const EVADE_ELEMENT_BIAS: Readonly<Record<ElementId, number>> = Object.freeze({
  metal: 1.12,
  fire: 1.06,
  water: 1.02,
  wood: 0.96,
  earth: 0.88,
});

function resolveEvadeElementBias(element: ElementId | undefined): number {
  return isValidElementId(element) ? EVADE_ELEMENT_BIAS[element] : 1.0;
}

function resolveTrapTriggerKind(kind: TrapTriggerKind | undefined): TrapTriggerKind {
  if (kind === 'ember_vent' || kind === 'corrode_snare') {
    return kind;
  }
  return 'spike_plate';
}

function resolveLandmarkRitualKind(kind: LandmarkRitualKind | undefined): LandmarkRitualKind {
  if (
    kind === 'sanctuary_kindle' ||
    kind === 'sanctuary_meditate' ||
    kind === 'vault_enter' ||
    kind === 'altar_enter' ||
    kind === 'altar_blood_pact'
  ) {
    return kind;
  }
  return 'sanctuary_enter';
}

function resolveFloorDescendLevel(floor: number | undefined): number {
  if (floor === undefined || !Number.isFinite(floor)) {
    return 2;
  }
  return Math.max(2, Math.min(5, Math.round(floor)));
}

function resolveEliteTrialKind(kind: EliteTrialVoiceKind | undefined): EliteTrialVoiceKind {
  if (kind === 'accept' || kind === 'decline') {
    return kind;
  }
  return 'enter';
}

const FALLBACK_UNIT_RNG = (): number => 0.5;

function readSafeProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (obj === null || typeof obj !== 'object') {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function isUsableVoiceCtx(ctx: unknown): ctx is AudioContext {
  return (
    typeof readSafeProp(ctx, 'createOscillator') === 'function' &&
    typeof readSafeProp(ctx, 'createGain') === 'function' &&
    typeof readSafeProp(ctx, 'createBiquadFilter') === 'function'
  );
}

function isUsableDest(dest: unknown): dest is GainNode {
  return typeof readSafeProp(dest, 'connect') === 'function';
}

function isUsableArray<T>(val: unknown): val is T[] {
  if (val === null || typeof val !== 'object') {
    return false;
  }
  try {
    return Array.isArray(val) && typeof (val as T[]).push === 'function';
  } catch {
    return false;
  }
}

function extractSafeVoiceResources(raw: unknown): ProceduralVoiceResources | null {
  const ctx = readSafeProp(raw, 'ctx');
  const dest = readSafeProp(raw, 'dest');
  const sources = readSafeProp(raw, 'sources');
  const nodes = readSafeProp(raw, 'nodes');
  if (
    !isUsableVoiceCtx(ctx) ||
    !isUsableDest(dest) ||
    !isUsableArray<AudioScheduledSourceNode>(sources) ||
    !isUsableArray<AudioNode>(nodes)
  ) {
    return null;
  }
  const rawStart = readSafeProp(raw, 'startTimeSec');
  const startTimeSec = sanitizeTime(typeof rawStart === 'number' ? rawStart : 0);
  const rawWhite = readSafeProp<AudioBuffer | null>(raw, 'whiteNoiseBuffer');
  const rawPink = readSafeProp<AudioBuffer | null>(raw, 'pinkNoiseBuffer');
  const rawRng = readSafeProp(raw, 'rng');
  const rawStatic = readSafeProp(raw, 'getStaticFilter');
  const acquireDynamicFilter = readAcquireDynamicFilter(raw);
  return {
    ctx,
    dest,
    startTimeSec,
    whiteNoiseBuffer: hasUsableBuffer(rawWhite) ? rawWhite : null,
    pinkNoiseBuffer: hasUsableBuffer(rawPink) ? rawPink : null,
    rng: typeof rawRng === 'function' ? (rawRng as () => number) : FALLBACK_UNIT_RNG,
    sources,
    nodes,
    ...(typeof rawStatic === 'function' ? { getStaticFilter: rawStatic as StaticFilterGetter } : {}),
    ...(acquireDynamicFilter !== undefined ? { acquireDynamicFilter } : {}),
  };
}

function isPlainOptionRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function readOwnOption<T>(opts: unknown, key: string): T | undefined {
  if (!isPlainOptionRecord(opts)) {
    return undefined;
  }
  try {
    if (!Object.prototype.hasOwnProperty.call(opts, key)) {
      return undefined;
    }
    return opts[key] as T;
  } catch {
    return undefined;
  }
}

function resolveRelicSynergyTier(rawTier: unknown): RelicSynergyTierKind {
  if (typeof rawTier === 'number' && Number.isFinite(rawTier) && rawTier >= 3) {
    return 'peak';
  }
  return 'resonance';
}

function readStaticFilterGetter(opts: unknown): StaticFilterGetter | undefined {
  const candidate = readOwnOption<unknown>(opts, 'getStaticFilter');
  return typeof candidate === 'function' ? (candidate as StaticFilterGetter) : undefined;
}

function readAcquireDynamicFilter(
  source: unknown,
): (() => BiquadFilterNode) | undefined {
  const candidate = readOwnOption<unknown>(source, 'acquireDynamicFilter');
  return typeof candidate === 'function' ? (candidate as () => BiquadFilterNode) : undefined;
}

function createStaticOutputFilter(
  ctx: AudioContext,
  dest: AudioNode,
  nodes: AudioNode[],
  getStaticFilter: StaticFilterGetter | undefined,
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
  acquireDynamicFilter?: () => BiquadFilterNode,
): BiquadFilterNode {
  const safeHz = sanitizeFrequency(frequencyHz, ctx.sampleRate);
  const safeQ = sanitizeQ(q);
  if (getStaticFilter !== undefined) {
    return getStaticFilter(type, safeHz, safeQ, t);
  }
  const filter = createTrackedFilter(ctx, nodes, type, safeHz, safeQ, t, acquireDynamicFilter);
  filter.connect(dest);
  return filter;
}

function createResourceStaticOutputFilter(
  resources: ProceduralVoiceResources,
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
): BiquadFilterNode {
  return createStaticOutputFilter(
    resources.ctx,
    resources.dest,
    resources.nodes,
    resources.getStaticFilter,
    type,
    frequencyHz,
    q,
    t,
    readAcquireDynamicFilter(resources),
  );
}

function rollbackStandaloneVoice(
  sources: readonly AudioScheduledSourceNode[],
  nodes: readonly AudioNode[],
): void {
  for (const source of sources) {
    try {
      source.onended = null;
    } catch {
      // Ignore readonly/mock teardown errors.
    }
    try {
      source.stop();
    } catch {
      // Source may not have started or already stopped.
    }
    try {
      source.disconnect();
    } catch {
      // Ignore already-disconnected teardown errors.
    }
  }
  for (const node of nodes) {
    try {
      node.disconnect();
    } catch {
      // Ignore already-disconnected teardown errors.
    }
  }
}

interface StandaloneNoiseLayerConfig {
  readonly ctx: AudioContext;
  readonly dest: AudioNode;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  readonly getStaticFilter: StaticFilterGetter | undefined;
  readonly acquireDynamicFilter?: () => BiquadFilterNode;
  readonly buffer: AudioBuffer | null;
  readonly startSec: number;
  readonly filterType: 'bandpass' | 'highpass' | 'lowpass';
  readonly freqHz: number;
  readonly q: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly peakGain: number;
}

const MIN_STANDALONE_NOISE_SEC = 0.001;

/**
 * Schedules a post-envelope filtered noise layer (`BufferSource -> GainNode -> StaticOutputFilter`),
 * ensuring zero direct source-to-cached-static-filter connections and deterministic offset (`0`, zero RNG).
 */
function scheduleStandaloneNoiseLayer(config: StandaloneNoiseLayerConfig): number {
  if (!hasUsableBuffer(config.buffer)) {
    return sanitizeTime(config.startSec);
  }
  const { ctx, dest, sources, nodes, getStaticFilter, acquireDynamicFilter } = config;
  const tStart = sanitizeTime(config.startSec);
  const rawAtk = Math.max(0.001, Number.isFinite(config.attackSec) ? config.attackSec : 0.003);
  const rawDec = Math.max(0.006, Number.isFinite(config.decaySec) ? config.decaySec : 0.03);
  const desiredDur = rawAtk + rawDec + 0.006;

  const bufDur = config.buffer.duration;
  const duration = Math.min(desiredDur, bufDur);
  if (duration < MIN_STANDALONE_NOISE_SEC) {
    return tStart;
  }

  const outputFilter = createStaticOutputFilter(
    ctx,
    dest,
    nodes,
    getStaticFilter,
    config.filterType,
    config.freqHz,
    config.q,
    tStart,
    acquireDynamicFilter,
  );

  const source = ctx.createBufferSource();
  sources.push(source);
  source.buffer = config.buffer;

  const safeAtk = Math.min(rawAtk, Math.max(0.0005, duration * 0.35));
  const safeDec = Math.max(0.0005, Math.min(rawDec, duration - safeAtk));
  const envEnd = tStart + safeAtk + safeDec;

  const gainNode = ctx.createGain();
  nodes.push(gainNode);
  const safePeak = Math.max(
    MIN_EXP_GAIN * 2,
    Number.isFinite(config.peakGain) ? config.peakGain : MIN_EXP_GAIN * 2,
  );
  gainNode.gain.value = MIN_EXP_GAIN;
  setParamValue(gainNode.gain, MIN_EXP_GAIN, tStart);
  linearRampParam(gainNode.gain, safePeak, tStart + safeAtk);
  expRampParam(gainNode.gain, MIN_EXP_GAIN, envEnd);

  source.connect(gainNode);
  gainNode.connect(outputFilter);
  source.start(tStart, 0, duration);

  return tStart + duration;
}

// =============================================================================
// Internal Safe WebAudio Scheduling & Tracking Helpers
// =============================================================================

function sanitizeTime(timeSec: number): number {
  return Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
}

function sanitizeFrequency(hz: number, sampleRate: number): number {
  const nyquistCap =
    Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.min(MAX_FREQ_HZ, sampleRate * 0.45)
      : MAX_FREQ_HZ;
  const finiteHz = Number.isFinite(hz) && hz > 0 ? hz : 440;
  const clamped = Math.min(nyquistCap, Math.max(MIN_FREQ_HZ, finiteHz));
  return nyquistCap <= MIN_EXP_GAIN
    ? Math.max(Number.MIN_VALUE, nyquistCap)
    : Math.max(MIN_EXP_GAIN, clamped);
}

function sanitizeQ(q: number): number {
  if (!Number.isFinite(q) || q <= 0) {
    return 0.707;
  }
  return Math.min(20, Math.max(0.1, q));
}

function sanitizeGainScale(gainScale: number | undefined): number {
  if (gainScale === undefined || !Number.isFinite(gainScale)) {
    return 1.0;
  }
  return Math.max(0.05, Math.min(1.0, gainScale));
}

function safeUnitRandom(rng: () => number): number {
  if (typeof rng !== 'function') {
    return 0.5;
  }
  let value: unknown;
  try {
    value = rng();
  } catch {
    return 0.5;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 0.999999;
  }
  return value;
}

function hasUsableBuffer(buffer: AudioBuffer | null | undefined): buffer is AudioBuffer {
  const dur = readSafeProp<number>(buffer, 'duration');
  const len = readSafeProp<number>(buffer, 'length');
  return (
    typeof dur === 'number' &&
    Number.isFinite(dur) &&
    dur > 0 &&
    typeof len === 'number' &&
    Number.isFinite(len) &&
    len > 0
  );
}

function pickUsableBuffer(
  primary: AudioBuffer | null | undefined,
  secondary?: AudioBuffer | null | undefined,
): AudioBuffer | null {
  return hasUsableBuffer(primary) ? primary : hasUsableBuffer(secondary) ? secondary : null;
}

function setParamValue(param: AudioParam, value: number, time: number): void {
  if (!Number.isFinite(value) || !Number.isFinite(time)) {
    return;
  }
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, time);
  } else {
    param.value = value;
  }
}

function linearRampParam(param: AudioParam, value: number, endTime: number): void {
  if (!Number.isFinite(value) || !Number.isFinite(endTime)) {
    return;
  }
  if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(value, endTime);
  } else {
    param.value = value;
  }
}

function expRampParam(param: AudioParam, value: number, endTime: number): void {
  if (!Number.isFinite(value) || !Number.isFinite(endTime)) {
    return;
  }
  const safeVal = value > 0 ? value : MIN_EXP_GAIN;
  if (typeof param.exponentialRampToValueAtTime === 'function') {
    param.exponentialRampToValueAtTime(safeVal, endTime);
  } else {
    param.value = safeVal;
  }
}

function createTrackedFilter(
  ctx: AudioContext,
  nodes: AudioNode[],
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
  acquireDynamicFilter?: () => BiquadFilterNode,
): BiquadFilterNode {
  const filter =
    typeof acquireDynamicFilter === 'function'
      ? acquireDynamicFilter()
      : ctx.createBiquadFilter();
  nodes.push(filter);
  filter.type = type;
  const safeHz = sanitizeFrequency(frequencyHz, ctx.sampleRate);
  filter.frequency.value = safeHz;
  setParamValue(filter.frequency, safeHz, t);
  filter.Q.value = sanitizeQ(q);
  return filter;
}

function createResourceTrackedFilter(
  resources: ProceduralVoiceResources,
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
): BiquadFilterNode {
  return createTrackedFilter(
    resources.ctx,
    resources.nodes,
    type,
    frequencyHz,
    q,
    t,
    readAcquireDynamicFilter(resources),
  );
}

function createTrackedEnvelopeGain(
  ctx: AudioContext,
  nodes: AudioNode[],
  tStart: number,
  attackSec: number,
  decaySec: number,
  peakGain: number,
): { readonly gainNode: GainNode; readonly peakTime: number; readonly endTime: number } {
  const gainNode = ctx.createGain();
  nodes.push(gainNode);
  const safeAtk = Math.max(0.001, Number.isFinite(attackSec) ? attackSec : 0.004);
  const safeDec = Math.max(0.006, Number.isFinite(decaySec) ? decaySec : 0.04);
  const safePeak = Math.max(
    MIN_EXP_GAIN * 2,
    Number.isFinite(peakGain) ? peakGain : MIN_EXP_GAIN * 2,
  );
  const peakTime = tStart + safeAtk;
  const endTime = peakTime + safeDec;

  gainNode.gain.value = MIN_EXP_GAIN;
  setParamValue(gainNode.gain, MIN_EXP_GAIN, tStart);
  linearRampParam(gainNode.gain, safePeak, peakTime);
  expRampParam(gainNode.gain, MIN_EXP_GAIN, endTime);

  return { gainNode, peakTime, endTime };
}

interface ToneLayerConfig {
  readonly type: 'sine' | 'triangle';
  readonly startSec: number;
  readonly freqHz: number;
  readonly endFreqHz?: number;
  readonly freqRampSec?: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly peakGain: number;
  readonly output: AudioNode;
}

/**
 * Schedules a tracked warm sine/triangle oscillator with safe Nyquist clamping,
 * strictly positive exponential envelope, and immediate registration into `sources`/`nodes`.
 * Returns the scheduled stop time of the oscillator.
 */
function scheduleToneLayer(
  resources: ProceduralVoiceResources,
  config: ToneLayerConfig,
): number {
  const { ctx, sources, nodes } = resources;
  const tStart = sanitizeTime(config.startSec);
  const startHz = sanitizeFrequency(config.freqHz, ctx.sampleRate);

  const osc = ctx.createOscillator();
  sources.push(osc);
  osc.type = config.type;
  osc.frequency.value = startHz;
  setParamValue(osc.frequency, startHz, tStart);

  const { gainNode, endTime } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    tStart,
    config.attackSec,
    config.decaySec,
    config.peakGain,
  );

  if (config.endFreqHz !== undefined) {
    const endHz = sanitizeFrequency(config.endFreqHz, ctx.sampleRate);
    const rampDur =
      config.freqRampSec !== undefined && Number.isFinite(config.freqRampSec) && config.freqRampSec > 0
        ? config.freqRampSec
        : Math.max(0.006, endTime - tStart);
    expRampParam(osc.frequency, endHz, tStart + rampDur);
  }

  const stopTime = endTime + OSC_STOP_PAD_SEC;
  osc.connect(gainNode);
  gainNode.connect(config.output);
  osc.start(tStart);
  osc.stop(stopTime);

  return stopTime;
}

interface NoiseLayerConfig {
  readonly buffer: AudioBuffer | null;
  readonly startSec: number;
  readonly filterType?: 'bandpass' | 'highpass' | 'lowpass';
  readonly bpStartHz: number;
  readonly bpMidHz?: number;
  readonly bpMidTimeOffsetSec?: number;
  readonly bpEndHz?: number;
  readonly q: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly peakGain: number;
  readonly output: AudioNode;
}

/**
 * Schedules a bounded bandpass/highpass/lowpass-filtered noise layer, safely clamping playback duration
 * and envelope timing to the buffer length. No-ops gracefully when `buffer` is null.
 * Returns the scheduled end time (`startSec + duration`) or `startSec` if skipped.
 */
function scheduleFilteredNoiseLayer(
  resources: ProceduralVoiceResources,
  config: NoiseLayerConfig,
): number {
  if (!hasUsableBuffer(config.buffer)) {
    return sanitizeTime(config.startSec);
  }
  const { ctx, rng, sources, nodes } = resources;
  const tStart = sanitizeTime(config.startSec);
  const rawAtk = Math.max(0.001, Number.isFinite(config.attackSec) ? config.attackSec : 0.003);
  const rawDec = Math.max(0.006, Number.isFinite(config.decaySec) ? config.decaySec : 0.03);
  const desiredDur = rawAtk + rawDec + 0.006;

  const bufDur = config.buffer.duration;
  const duration = Math.min(desiredDur, bufDur);
  if (duration < MIN_STANDALONE_NOISE_SEC) {
    return tStart;
  }

  const maxOffset = Math.max(0, bufDur - duration - 0.01);
  const rawOffset = maxOffset > 0 ? safeUnitRandom(rng) * maxOffset : 0;
  const offset = Math.max(0, Math.min(rawOffset, Math.max(0, bufDur - duration)));

  const source = ctx.createBufferSource();
  sources.push(source);
  source.buffer = config.buffer;

  const safeAtk = Math.min(rawAtk, Math.max(0.0005, duration * 0.35));
  const safeDec = Math.max(0.0005, Math.min(rawDec, duration - safeAtk));
  const envEnd = Math.min(tStart + duration, tStart + safeAtk + safeDec);
  const safePeak = Math.max(
    MIN_EXP_GAIN * 2,
    Number.isFinite(config.peakGain) ? config.peakGain : MIN_EXP_GAIN * 2,
  );

  const filter = createResourceTrackedFilter(
    resources,
    config.filterType ?? 'bandpass',
    config.bpStartHz,
    config.q,
    tStart,
  );

  if (
    config.bpMidHz !== undefined &&
    config.bpMidTimeOffsetSec !== undefined &&
    Number.isFinite(config.bpMidTimeOffsetSec) &&
    config.bpMidTimeOffsetSec > 0.002 &&
    duration > 0.001
  ) {
    const midTime = Math.min(
      tStart + duration,
      tStart + Math.min(config.bpMidTimeOffsetSec, Math.max(0.0005, duration * 0.5)),
    );
    if (midTime > tStart + 0.0004) {
      expRampParam(filter.frequency, sanitizeFrequency(config.bpMidHz, ctx.sampleRate), midTime);
      if (config.bpEndHz !== undefined && envEnd > midTime + 0.0004) {
        expRampParam(filter.frequency, sanitizeFrequency(config.bpEndHz, ctx.sampleRate), envEnd);
      }
    }
  } else if (config.bpEndHz !== undefined) {
    const sweepEnd = Math.min(tStart + duration, Math.max(tStart + 0.0005, envEnd));
    if (sweepEnd > tStart + 0.0004) {
      expRampParam(filter.frequency, sanitizeFrequency(config.bpEndHz, ctx.sampleRate), sweepEnd);
    }
  }

  const gainNode = ctx.createGain();
  nodes.push(gainNode);
  gainNode.gain.value = MIN_EXP_GAIN;
  setParamValue(gainNode.gain, MIN_EXP_GAIN, tStart);
  linearRampParam(gainNode.gain, safePeak, tStart + safeAtk);
  expRampParam(gainNode.gain, MIN_EXP_GAIN, envEnd);

  source.connect(filter);
  filter.connect(gainNode);
  gainNode.connect(config.output);
  source.start(tStart, offset, duration);

  return tStart + duration;
}

function resolveCalmEnvelope(
  reducedStimulus: boolean | undefined,
  gainScale: number | undefined,
): {
  readonly isCalm: boolean;
  readonly effGain: number;
  readonly filterMul: number;
  readonly noiseGainMul: number;
  readonly noiseDurMul: number;
  readonly highHarmMul: number;
  readonly atkPad: number;
} {
  const isCalm = reducedStimulus === true;
  const clampedScale = sanitizeGainScale(gainScale);
  return {
    isCalm,
    effGain: clampedScale * (isCalm ? CALM_GAIN_MUL : 1.0),
    filterMul: isCalm ? CALM_FILTER_MUL : 1.0,
    noiseGainMul: isCalm ? CALM_NOISE_GAIN_MUL : 1.0,
    noiseDurMul: isCalm ? CALM_NOISE_DUR_MUL : 1.0,
    highHarmMul: isCalm ? CALM_HIGH_HARM_MUL : 1.0,
    atkPad: isCalm ? 0.003 : 0,
  };
}

function resolveCalmEnvelopeFromOpts(opts: unknown): ReturnType<typeof resolveCalmEnvelope> {
  const rawReduced = readOwnOption<unknown>(opts, 'reducedStimulus') === true;
  const rawGainScale = readOwnOption<unknown>(opts, 'gainScale');
  return resolveCalmEnvelope(
    rawReduced,
    typeof rawGainScale === 'number' ? rawGainScale : undefined,
  );
}

// =============================================================================
// 1. Victory Fanfare (`buildVictoryFanfareVoice`)
// =============================================================================

/**
 * 凯旋清韵 (Victory Fanfare):
 * - Normal victory: uplifting 4-note nocturnal D-minor pentatonic jade-chime + guqin
 *   arpeggio (`D4 → F4 → A4 → D5`) over a warm open-string `D3` anchor (~1.44s).
 * - Final boss victory (`isFinalBoss: true`): richer 5-note harmonic bloom
 *   (`D4 → F4 → A4 → C5 → D5` + `A5` jade crown) + warm bronze resonance swell
 *   (`D3`, `A3`, inharmonic `2.13×`) finishing cleanly within ~1.76s.
 * - Summed peak strictly bounded `<= 0.34`.
 */
export function buildVictoryFanfareVoice(
  resources: ProceduralVoiceResources,
  opts?: VictoryFanfareVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const isFinalBoss = readOwnOption<unknown>(opts, 'isFinalBoss') === true;
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const strikeBuf = pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer);
  const shimmerBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);

  const masterLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    (isFinalBoss ? 3600 : 3300) * filterMul,
    isCalm ? 0.78 : 0.88,
    t,
  );
  if (isFinalBoss) {
    expRampParam(masterLp.frequency, sanitizeFrequency(4100 * filterMul, ctx.sampleRate), t + 0.38);
    expRampParam(masterLp.frequency, sanitizeFrequency(1650 * filterMul, ctx.sampleRate), t + 1.72);
  } else {
    expRampParam(masterLp.frequency, sanitizeFrequency(1850 * filterMul, ctx.sampleRate), t + 1.4);
  }
  masterLp.connect(dest);

  let maxEnd = t;

  if (!isFinalBoss) {
    // Open-string guqin bass anchor (D3)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_D.D3,
        attackSec: 0.022 + atkPad,
        decaySec: 1.2,
        peakGain: 0.046 * effGain,
        output: masterLp,
      }),
    );

    const arpNotes: readonly {
      readonly freq: number;
      readonly offset: number;
      readonly type: 'sine' | 'triangle';
      readonly peak: number;
      readonly harmPeak: number;
      readonly decay: number;
      readonly addStrike: boolean;
    }[] = [
      { freq: PENTA_D.D4, offset: 0.0, type: 'triangle', peak: 0.066, harmPeak: 0.016, decay: 0.56, addStrike: true },
      { freq: PENTA_D.F4, offset: 0.11, type: 'triangle', peak: 0.07, harmPeak: 0.017, decay: 0.6, addStrike: false },
      { freq: PENTA_D.A4, offset: 0.22, type: 'sine', peak: 0.076, harmPeak: 0.018, decay: 0.72, addStrike: false },
      { freq: PENTA_D.D5, offset: 0.34, type: 'sine', peak: 0.09, harmPeak: 0.02, decay: 1.06, addStrike: true },
    ];

    for (const note of arpNotes) {
      const ti = t + note.offset;
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: note.type,
          startSec: ti,
          freqHz: note.freq,
          attackSec: 0.008 + atkPad,
          decaySec: note.decay,
          peakGain: note.peak * effGain,
          output: masterLp,
        }),
      );
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: ti,
          freqHz: note.freq * 2,
          attackSec: 0.006 + atkPad,
          decaySec: note.decay * 0.58,
          peakGain: note.harmPeak * effGain * highHarmMul,
          output: masterLp,
        }),
      );
      if (note.addStrike) {
        maxEnd = Math.max(
          maxEnd,
          scheduleFilteredNoiseLayer(resources, {
            buffer: strikeBuf,
            startSec: ti,
            bpStartHz: note.freq * 4.8 * filterMul,
            q: 2.8,
            attackSec: 0.002 + atkPad * 0.5,
            decaySec: 0.018 * noiseDurMul,
            peakGain: 0.015 * effGain * noiseGainMul,
            output: masterLp,
          }),
        );
      }
    }
  } else {
    // Final boss climax: warm bronze resonance swell (D3 + A3 + inharmonic 2.13x)
    const bronzePartials: readonly { readonly freq: number; readonly peak: number; readonly decay: number }[] = [
      { freq: PENTA_D.D3, peak: 0.042, decay: 1.5 },
      { freq: PENTA_D.A3, peak: 0.026, decay: 1.38 },
      { freq: PENTA_D.D3 * 2.13, peak: 0.015 * highHarmMul, decay: 1.15 },
    ];
    for (const partial of bronzePartials) {
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t,
          freqHz: partial.freq,
          attackSec: 0.14,
          decaySec: partial.decay,
          peakGain: partial.peak * effGain,
          output: masterLp,
        }),
      );
    }

    // 5-note harmonic bloom arpeggio (D4 -> F4 -> A4 -> C5 -> D5)
    const climaxNotes: readonly {
      readonly freq: number;
      readonly offset: number;
      readonly type: 'sine' | 'triangle';
      readonly peak: number;
      readonly harmPeak: number;
      readonly decay: number;
    }[] = [
      { freq: PENTA_D.D4, offset: 0.0, type: 'triangle', peak: 0.052, harmPeak: 0.012, decay: 0.7 },
      { freq: PENTA_D.F4, offset: 0.095, type: 'triangle', peak: 0.054, harmPeak: 0.013, decay: 0.78 },
      { freq: PENTA_D.A4, offset: 0.19, type: 'sine', peak: 0.058, harmPeak: 0.014, decay: 0.88 },
      { freq: PENTA_D.C5, offset: 0.285, type: 'sine', peak: 0.06, harmPeak: 0.014, decay: 1.0 },
      { freq: PENTA_D.D5, offset: 0.38, type: 'sine', peak: 0.078, harmPeak: 0.018, decay: 1.32 },
    ];

    for (const note of climaxNotes) {
      const ti = t + note.offset;
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: note.type,
          startSec: ti,
          freqHz: note.freq,
          attackSec: 0.01 + atkPad,
          decaySec: note.decay,
          peakGain: note.peak * effGain,
          output: masterLp,
        }),
      );
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: ti,
          freqHz: note.freq * 2,
          attackSec: 0.008 + atkPad,
          decaySec: note.decay * 0.56,
          peakGain: note.harmPeak * effGain * highHarmMul,
          output: masterLp,
        }),
      );
    }

    // Jade harmonic crown on the final bloom (A5)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.4,
        freqHz: PENTA_D.A5,
        attackSec: 0.036,
        decaySec: 0.92,
        peakGain: 0.02 * effGain * highHarmMul,
        output: masterLp,
      }),
    );

    // Subtle silk-chime air bloom
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: shimmerBuf,
        startSec: t + 0.08,
        bpStartHz: 1700 * filterMul,
        bpEndHz: 2650 * filterMul,
        q: 2.2,
        attackSec: 0.08,
        decaySec: 0.48 * noiseDurMul,
        peakGain: 0.015 * effGain * noiseGainMul,
        output: masterLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 2. Defeat Stinger (`buildDefeatStingerVoice`)
// =============================================================================

/**
 * 黯钟低叹 (Defeat Stinger):
 * Solemn descending nocturnal bronze chime (`D4 → C4 → A3`) + muted low stone toll
 * (`A2`), veiled through a darkening lowpass filter (`1250Hz → 480Hz`), ~1.2s.
 */
export function buildDefeatStingerVoice(
  resources: ProceduralVoiceResources,
  opts?: DefeatStingerVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const veilLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    1250 * filterMul,
    isCalm ? 0.78 : 0.9,
    t,
  );
  expRampParam(veilLp.frequency, sanitizeFrequency(480 * filterMul, ctx.sampleRate), t + 1.14);
  veilLp.connect(dest);

  let maxEnd = t;

  const descentNotes: readonly {
    readonly freq: number;
    readonly sagHz: number;
    readonly offset: number;
    readonly type: 'sine' | 'triangle';
    readonly peak: number;
    readonly partialRatio: number;
    readonly partialPeak: number;
    readonly decay: number;
  }[] = [
    {
      freq: PENTA_D.D4,
      sagHz: 290.0,
      offset: 0.0,
      type: 'triangle',
      peak: 0.072,
      partialRatio: 2.02,
      partialPeak: 0.016,
      decay: 0.42,
    },
    {
      freq: PENTA_D.C4,
      sagHz: 258.4,
      offset: 0.18,
      type: 'triangle',
      peak: 0.074,
      partialRatio: 2.02,
      partialPeak: 0.015,
      decay: 0.48,
    },
    {
      freq: PENTA_D.A3,
      sagHz: 215.5,
      offset: 0.38,
      type: 'sine',
      peak: 0.088,
      partialRatio: 1.5,
      partialPeak: 0.015,
      decay: 0.78,
    },
  ];

  for (const note of descentNotes) {
    const ti = t + note.offset;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: note.type,
        startSec: ti,
        freqHz: note.freq,
        endFreqHz: note.sagHz,
        freqRampSec: note.decay,
        attackSec: 0.014 + atkPad,
        decaySec: note.decay,
        peakGain: note.peak * effGain,
        output: veilLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: ti,
        freqHz: note.freq * note.partialRatio,
        attackSec: 0.012 + atkPad,
        decaySec: note.decay * 0.56,
        peakGain: note.partialPeak * effGain * highHarmMul,
        output: veilLp,
      }),
    );
  }

  // Muted low stone toll (A2) settling beneath the final A3 chime
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.36,
      freqHz: PENTA_D.A2,
      endFreqHz: 104.0,
      freqRampSec: 0.76,
      attackSec: 0.024,
      decaySec: 0.78,
      peakGain: 0.082 * effGain,
      output: veilLp,
    }),
  );

  // Soft veiled stone brush on the final toll
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t + 0.36,
      bpStartHz: 360 * filterMul,
      bpEndHz: 220 * filterMul,
      q: 1.3,
      attackSec: 0.016,
      decaySec: 0.24 * noiseDurMul,
      peakGain: 0.026 * effGain * noiseGainMul,
      output: veilLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 3. Shield Gain (`buildShieldGainVoice`)
// =============================================================================

/**
 * 玉漆结盾 (Shield Gain):
 * WuXing-tinted lacquer/jade ward crystallization — warm rising perfect fifth
 * (`wardRootHz → wardRootHz × 1.5`) + crisp filtered jade shimmer (~0.28s).
 * Clearly distinct from `heal` (`F4→A4` major third) and `shield-break` (descending shatter).
 */
export function buildShieldGainVoice(
  resources: ProceduralVoiceResources,
  opts?: ShieldGainVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const profile = resolveWuXingProfile(readOwnOption<ElementId>(opts, 'element'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = Math.min(4200, 3000 * profile.filterBias) * filterMul;
  const wardLp = createResourceTrackedFilter(resources, 'lowpass', lpStartHz, isCalm ? 0.85 : 1.08, t);
  expRampParam(wardLp.frequency, sanitizeFrequency(lpStartHz * 0.76, ctx.sampleRate), t + 0.26);
  wardLp.connect(dest);

  let maxEnd = t;

  // Lacquer ward root foundation
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t,
      freqHz: profile.wardRootHz,
      attackSec: 0.005 + atkPad,
      decaySec: 0.16,
      peakGain: 0.07 * effGain,
      output: wardLp,
    }),
  );

  // Rising perfect fifth lock-in (3:2 ratio)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.048,
      freqHz: profile.wardRootHz * 1.5,
      attackSec: 0.006 + atkPad,
      decaySec: 0.205,
      peakGain: 0.084 * effGain,
      output: wardLp,
    }),
  );

  // WuXing jade crystallization overtone
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.052,
      freqHz: profile.wardRootHz * profile.overtoneRatio,
      attackSec: 0.005 + atkPad,
      decaySec: 0.13,
      peakGain: 0.026 * effGain * highHarmMul,
      output: wardLp,
    }),
  );

  // Crisp WuXing-tuned lacquer shimmer sweep
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
      startSec: t + 0.02,
      bpStartHz: profile.resonanceBpHz * 0.85 * filterMul,
      bpEndHz: profile.resonanceBpHz * 1.25 * filterMul,
      q: isCalm ? Math.max(1.4, profile.resonanceQ * 0.7) : profile.resonanceQ,
      attackSec: 0.006 + atkPad * 0.5,
      decaySec: 0.135 * noiseDurMul,
      peakGain: 0.04 * effGain * noiseGainMul,
      output: wardLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 4. Buff Gain (`buildBuffGainVoice`)
// =============================================================================

/**
 * 温烬升鸣 (Buff Gain):
 * Warm ascending 3-step hearth-chime for positive self-buffs (`ember` `烬 +N`, etc.),
 * distinctly bright and ascending (completely opposite of downcast `weakness-add`), ~0.26s.
 */
export function buildBuffGainVoice(
  resources: ProceduralVoiceResources,
  opts?: BuffGainVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const element = readOwnOption<ElementId>(opts, 'element');
  const hasExplicitElement = isValidElementId(element);
  const profile = resolveWuXingProfile(element);
  const isEmberBuff = readOwnOption<unknown>(opts, 'statusId') === 'ember';
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const triad: readonly [number, number, number] =
    !hasExplicitElement && isEmberBuff
      ? [PENTA_D.F4, PENTA_D.A4, PENTA_D.D5]
      : profile.buffTriadHz;

  const baseLpHz = Math.min(3400, (isEmberBuff ? 2550 : 2350) * profile.filterBias) * filterMul;
  const hearthLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    baseLpHz * 0.8,
    isCalm ? 0.8 : 0.95,
    t,
  );
  expRampParam(hearthLp.frequency, sanitizeFrequency(baseLpHz, ctx.sampleRate), t + 0.095);
  hearthLp.connect(dest);

  let maxEnd = t;

  const steps: readonly {
    readonly freq: number;
    readonly offset: number;
    readonly type: 'sine' | 'triangle';
    readonly peak: number;
    readonly decay: number;
  }[] = [
    { freq: triad[0], offset: 0.0, type: 'triangle', peak: 0.056, decay: 0.11 },
    { freq: triad[1], offset: 0.045, type: 'sine', peak: 0.064, decay: 0.125 },
    { freq: triad[2], offset: 0.095, type: 'sine', peak: 0.078, decay: 0.148 },
  ];

  for (const step of steps) {
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: step.type,
        startSec: t + step.offset,
        freqHz: step.freq,
        attackSec: 0.005 + atkPad,
        decaySec: step.decay,
        peakGain: step.peak * effGain,
        output: hearthLp,
      }),
    );
  }

  // Gentle warm harmonic glow crowning the top ascending note
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.098,
      freqHz: triad[2] * 2,
      attackSec: 0.008 + atkPad,
      decaySec: 0.11,
      peakGain: 0.018 * effGain * highHarmMul,
      output: hearthLp,
    }),
  );

  // Subtle kindling hearth breath / ember sparkle
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t + 0.01,
      bpStartHz: profile.resonanceBpHz * 0.72 * filterMul,
      bpEndHz: profile.resonanceBpHz * 1.06 * filterMul,
      q: isCalm ? 1.5 : 2.1,
      attackSec: 0.01,
      decaySec: 0.09 * noiseDurMul,
      peakGain: (isEmberBuff ? 0.032 : 0.022) * effGain * noiseGainMul,
      output: hearthLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 5. Boss Charge (`buildBossChargeVoice`)
// =============================================================================

/**
 * 蓄势弓弦 (Boss Charge):
 * Taut bronze-bow tension swell with WuXing bandpass resonance (~0.55s).
 * Sits cleanly in the mid/upper-mid tension band so it layers smoothly alongside
 * or independent of low `D2` `boss-gong`.
 */
export function buildBossChargeVoice(
  resources: ProceduralVoiceResources,
  opts?: BossChargeVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const profile = resolveWuXingProfile(readOwnOption<ElementId>(opts, 'element'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = 440 * profile.filterBias * filterMul;
  const lpPeakHz = Math.min(3200, 1960 * profile.filterBias) * filterMul;
  const tensionLp = createResourceTrackedFilter(resources, 'lowpass', lpStartHz, isCalm ? 0.95 : 1.28, t);
  expRampParam(tensionLp.frequency, sanitizeFrequency(lpPeakHz, ctx.sampleRate), t + 0.44);
  tensionLp.connect(dest);

  let maxEnd = t;

  // Taut bronze bow rising body (minor-third/fourth tension pull)
  const bowStartHz = profile.lowHz * 0.92;
  const bowEndHz = profile.lowHz * 1.24;
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t,
      freqHz: bowStartHz,
      endFreqHz: bowEndHz,
      freqRampSec: 0.47,
      attackSec: 0.28,
      decaySec: 0.24,
      peakGain: 0.092 * effGain,
      output: tensionLp,
    }),
  );

  // Tense inharmonic bronze upper partial
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.02,
      freqHz: bowStartHz * profile.overtoneRatio,
      endFreqHz: bowEndHz * profile.overtoneRatio,
      freqRampSec: 0.45,
      attackSec: 0.3,
      decaySec: 0.2,
      peakGain: 0.052 * effGain * highHarmMul,
      output: tensionLp,
    }),
  );

  // WuXing bandpass bow-rosin / wind-tension resonance
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t,
      bpStartHz: profile.resonanceBpHz * 0.55 * filterMul,
      bpEndHz: profile.resonanceBpHz * 1.15 * filterMul,
      q: isCalm ? Math.max(1.8, profile.resonanceQ * 0.85) : Math.min(5.0, profile.resonanceQ * 1.3),
      attackSec: 0.25,
      decaySec: 0.24 * noiseDurMul,
      peakGain: 0.068 * effGain * noiseGainMul,
      output: tensionLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 6. Boss Element Shift (`buildBossElementShiftVoice`)
// =============================================================================

/**
 * 五行移相 (Boss Element Shift):
 * Distinct tonal harmonic pivot + elemental shimmer tuned to `toElement`'s WuXing
 * spectral profile (~0.42s), designed to layer cleanly alongside `boss-gong`.
 */
export function buildBossElementShiftVoice(
  resources: ProceduralVoiceResources,
  opts?: BossElementShiftVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const toElement = readOwnOption<ElementId>(opts, 'toElement');
  const profile = resolveWuXingProfile(toElement);
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = Math.min(4400, 2900 * profile.filterBias) * filterMul;
  const shiftLp = createResourceTrackedFilter(resources, 'lowpass', lpStartHz, isCalm ? 0.85 : 1.05, t);
  expRampParam(shiftLp.frequency, sanitizeFrequency(lpStartHz * 0.68, ctx.sampleRate), t + 0.39);
  shiftLp.connect(dest);

  let maxEnd = t;

  // Harmonic pivot glide from neutral A-minor center into target element's WuXing anchor
  const pivotFromHz = toElement === 'earth' ? PENTA_A.G4 : PENTA_A.E4;
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t,
      freqHz: pivotFromHz,
      endFreqHz: profile.anchorHz,
      freqRampSec: 0.11,
      attackSec: 0.015 + atkPad,
      decaySec: 0.38,
      peakGain: 0.088 * effGain,
      output: shiftLp,
    }),
  );

  // Elemental harmonic lock-in overtone
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.085,
      freqHz: profile.anchorHz * profile.overtoneRatio,
      attackSec: 0.014 + atkPad,
      decaySec: 0.295,
      peakGain: 0.048 * effGain * highHarmMul,
      output: shiftLp,
    }),
  );

  // WuXing elemental shimmer sweep
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
      startSec: t + 0.04,
      bpStartHz: profile.resonanceBpHz * 0.72 * filterMul,
      bpEndHz: profile.resonanceBpHz * 1.32 * filterMul,
      q: isCalm ? Math.max(1.5, profile.resonanceQ * 0.72) : profile.resonanceQ,
      attackSec: 0.024,
      decaySec: 0.26 * noiseDurMul,
      peakGain: 0.048 * effGain * noiseGainMul,
      output: shiftLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 7. Boss Interrupt Payoff (`buildBossInterruptPayoffVoice`)
// =============================================================================

/**
 * 破势清磬 (Boss Interrupt Payoff):
 * Crisp ascending crystalline resonance chime designed as triumphant counter-motion
 * layering cleanly with `shield-break` on `boss_charge_interrupted` (~0.45s).
 */
export function buildBossInterruptPayoffVoice(
  resources: ProceduralVoiceResources,
  opts?: BossInterruptPayoffVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const profile = resolveWuXingProfile(readOwnOption<ElementId>(opts, 'element'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = Math.min(4800, 3600 * profile.filterBias) * filterMul;
  const payoffLp = createResourceTrackedFilter(resources, 'lowpass', lpStartHz, isCalm ? 0.8 : 0.95, t);
  expRampParam(payoffLp.frequency, sanitizeFrequency(lpStartHz * 0.62, ctx.sampleRate), t + 0.42);
  payoffLp.connect(dest);

  let maxEnd = t;

  const step1Hz = profile.interruptRootHz;
  const step2Hz = step1Hz * 1.5;

  // Step 1: crisp upward pivot chime
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t,
      freqHz: step1Hz,
      attackSec: 0.004 + atkPad,
      decaySec: 0.26,
      peakGain: 0.072 * effGain,
      output: payoffLp,
    }),
  );

  // Step 2: triumphant ascending fifth crystal bell
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.065,
      freqHz: step2Hz,
      attackSec: 0.005 + atkPad,
      decaySec: 0.36,
      peakGain: 0.092 * effGain,
      output: payoffLp,
    }),
  );

  // Crystalline 2nd harmonic shimmer
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.065,
      freqHz: step2Hz * 2,
      attackSec: 0.006 + atkPad,
      decaySec: 0.23,
      peakGain: 0.028 * effGain * highHarmMul,
      output: payoffLp,
    }),
  );

  // WuXing chime overtone color
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.072,
      freqHz: step1Hz * profile.overtoneRatio,
      attackSec: 0.008 + atkPad,
      decaySec: 0.18,
      peakGain: 0.022 * effGain * highHarmMul,
      output: payoffLp,
    }),
  );

  // Crisp crystalline strike transient
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
      startSec: t + 0.062,
      bpStartHz: profile.resonanceBpHz * 1.15 * filterMul,
      q: isCalm ? 2.4 : 4.0,
      attackSec: 0.002 + atkPad * 0.5,
      decaySec: 0.055 * noiseDurMul,
      peakGain: 0.036 * effGain * noiseGainMul,
      output: payoffLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 8. Blocked Thud (`buildBlockedThudVoice`)
// =============================================================================

/**
 * 轻石阻步 (Blocked Thud):
 * Short, soft low-frequency stone/wood muffled thud:
 * - `wall`: drier flagstone tap (~0.09s).
 * - `rejected`: subtle muted double-tap (~0.12s).
 * Gentle peak gain strictly `<= 0.14` so repeated bumps never fatigue the ear.
 */
export function buildBlockedThudVoice(
  resources: ProceduralVoiceResources,
  opts?: BlockedThudVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const isRejected = readOwnOption<unknown>(opts, 'kind') === 'rejected';
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const thudBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);
  const lpHz = (isRejected ? 460 : 380) * filterMul;
  const thudLp = createResourceStaticOutputFilter(
    resources,
    'lowpass',
    lpHz,
    isCalm ? 0.75 : 0.88,
    t,
  );

  let maxEnd = t;

  if (!isRejected) {
    // Drier single flagstone bump (~0.09s)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: 132,
        endFreqHz: 72,
        freqRampSec: 0.068,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: 0.072,
        peakGain: 0.088 * effGain,
        output: thudLp,
      }),
    );

    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: thudBuf,
        startSec: t,
        bpStartHz: 460 * filterMul,
        q: 1.8,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.028 * noiseDurMul,
        peakGain: 0.03 * effGain * noiseGainMul,
        output: thudLp,
      }),
    );
  } else {
    // Subtle muted wood/stone double-tap (~0.12s)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: 165,
        endFreqHz: 126,
        freqRampSec: 0.036,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: 0.038,
        peakGain: 0.066 * effGain,
        output: thudLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: thudBuf,
        startSec: t,
        bpStartHz: 560 * filterMul,
        q: 2.0,
        attackSec: 0.002,
        decaySec: 0.02 * noiseDurMul,
        peakGain: 0.022 * effGain * noiseGainMul,
        output: thudLp,
      }),
    );

    const tSecond = t + 0.044;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: tSecond,
        freqHz: 130,
        endFreqHz: 94,
        freqRampSec: 0.056,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: 0.058,
        peakGain: 0.076 * effGain,
        output: thudLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: thudBuf,
        startSec: tSecond,
        bpStartHz: 480 * filterMul,
        q: 1.9,
        attackSec: 0.002,
        decaySec: 0.022 * noiseDurMul,
        peakGain: 0.022 * effGain * noiseGainMul,
        output: thudLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 9. Encounter Start (`buildEncounterStartVoice`)
// =============================================================================

/**
 * 墨鼓惊弦 (Encounter Start):
 * Distinct ink-drum + plucked guqin/pipa tension stinger:
 * - `normal`: focused crisp draw (~0.26s).
 * - `elite`: deeper drum + resonant bronze accent (~0.36s).
 * - `boss`: monumental ritual drum + A-minor bronze swell (~0.42s).
 * - `initiatedBy: 'enemy'`: sharper urgent double-pulse ambush cadence (~0.32s–0.38s).
 */
export function buildEncounterStartVoice(
  resources: ProceduralVoiceResources,
  opts?: EncounterStartVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const rawTier = readOwnOption<unknown>(opts, 'tier');
  const tier: 'normal' | 'elite' | 'boss' =
    rawTier === 'elite' || rawTier === 'boss' ? rawTier : 'normal';
  const isAmbush = readOwnOption<unknown>(opts, 'initiatedBy') === 'enemy';
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const snapBuf = pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer);
  const ambushBright = isAmbush ? 1.12 : 1.0;
  const baseLpHz =
    (tier === 'boss' ? 1680 : tier === 'elite' ? 1960 : 2400) * ambushBright * filterMul;
  const tailLpHz =
    (tier === 'boss' ? 740 : tier === 'elite' ? 920 : 1280) * filterMul;
  const lpDur = tier === 'boss' ? 0.39 : tier === 'elite' ? 0.34 : isAmbush ? 0.3 : 0.24;

  const stingerLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    baseLpHz,
    isCalm ? 0.85 : 1.05,
    t,
  );
  expRampParam(stingerLp.frequency, sanitizeFrequency(tailLpHz, ctx.sampleRate), t + lpDur);
  stingerLp.connect(dest);

  let maxEnd = t;

  if (isAmbush) {
    // Urgent double-pulse ink-drum + tense minor-third double-pluck
    const firstDrumHz = tier === 'boss' ? 132 : tier === 'elite' ? 164 : 192;
    const secondDrumHz = tier === 'boss' ? 110 : tier === 'elite' ? 142 : 168;
    const secondOffset = 0.085;

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: firstDrumHz,
        endFreqHz: firstDrumHz * 0.56,
        freqRampSec: 0.068,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.072,
        peakGain: 0.092 * effGain,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: snapBuf,
        startSec: t,
        bpStartHz: 1650 * filterMul,
        q: 2.4,
        attackSec: 0.002,
        decaySec: 0.026 * noiseDurMul,
        peakGain: 0.038 * effGain * noiseGainMul,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.006,
        freqHz: PENTA_D.C5,
        endFreqHz: PENTA_D.C5 * 0.985,
        freqRampSec: 0.08,
        attackSec: 0.003 + atkPad,
        decaySec: 0.09,
        peakGain: 0.054 * effGain,
        output: stingerLp,
      }),
    );

    // Second harder urgent pulse
    const t2 = t + secondOffset;
    const secondDecay = tier === 'boss' ? 0.29 : tier === 'elite' ? 0.25 : 0.21;
    const secondDrumPeak = tier === 'normal' ? 0.112 : 0.094;
    const secondPluckPeak = tier === 'normal' ? 0.072 : 0.062;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t2,
        freqHz: secondDrumHz,
        endFreqHz: secondDrumHz * 0.46,
        freqRampSec: 0.14,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: secondDecay,
        peakGain: secondDrumPeak * effGain,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: snapBuf,
        startSec: t2,
        bpStartHz: 1480 * filterMul,
        q: 2.2,
        attackSec: 0.002,
        decaySec: 0.032 * noiseDurMul,
        peakGain: 0.038 * effGain * noiseGainMul,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t2 + 0.008,
        freqHz: PENTA_D.A4,
        endFreqHz: PENTA_D.A4 * 0.988,
        freqRampSec: secondDecay,
        attackSec: 0.003 + atkPad,
        decaySec: secondDecay,
        peakGain: secondPluckPeak * effGain,
        output: stingerLp,
      }),
    );
  } else {
    // Player-initiated focused ink-drum strike
    const drumStartHz = tier === 'boss' ? PENTA_A.A2 : tier === 'elite' ? PENTA_D.D3 : 168;
    const drumEndHz = tier === 'boss' ? 56 : tier === 'elite' ? 68 : 82;
    const drumDecay = tier === 'boss' ? 0.28 : tier === 'elite' ? 0.22 : 0.15;

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: drumStartHz,
        endFreqHz: drumEndHz,
        freqRampSec: drumDecay * 0.85,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: drumDecay,
        peakGain: (tier === 'normal' ? 0.106 : 0.118) * effGain,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: snapBuf,
        startSec: t,
        bpStartHz: (tier === 'normal' ? 1450 : 1220) * filterMul,
        q: 2.2,
        attackSec: 0.002,
        decaySec: 0.032 * noiseDurMul,
        peakGain: 0.04 * effGain * noiseGainMul,
        output: stingerLp,
      }),
    );

    // Focused plucked guqin string tension
    const pluckHz = tier === 'boss' ? PENTA_A.E4 : PENTA_D.A4;
    const pluckDecay = tier === 'boss' ? 0.36 : tier === 'elite' ? 0.31 : 0.22;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.018,
        freqHz: pluckHz,
        endFreqHz: pluckHz * 0.986,
        freqRampSec: pluckDecay,
        attackSec: 0.003 + atkPad,
        decaySec: pluckDecay,
        peakGain: (tier === 'normal' ? 0.078 : 0.064) * effGain,
        output: stingerLp,
      }),
    );
  }

  // Deeper bronze ritual accent for `elite` and `boss` tiers
  if (tier === 'elite' || tier === 'boss') {
    const bronzeStart = t + (isAmbush ? 0.088 : 0.012);
    const bronzeRoot = tier === 'boss' ? PENTA_A.A2 : PENTA_D.D3;
    const bronzeDecay = tier === 'boss' ? 0.38 : 0.32;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: bronzeStart,
        freqHz: bronzeRoot,
        attackSec: 0.008 + atkPad,
        decaySec: bronzeDecay,
        peakGain: (tier === 'boss' ? 0.066 : 0.06) * effGain,
        output: stingerLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: bronzeStart,
        freqHz: bronzeRoot * 2.13,
        attackSec: 0.008 + atkPad,
        decaySec: bronzeDecay * 0.78,
        peakGain: 0.034 * effGain * highHarmMul,
        output: stingerLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 10. Vault Alarm (`buildVaultAlarmVoice`)
// =============================================================================

/**
 * 幽灯警铃 (Vault Alarm):
 * Subtle echoing lantern-bell warning pulse:
 * - `plunder`: resonant double bronze warning (`E4 → A4` + bronze partial, ~0.42s).
 * - `chase`: taut high alert ping (`E5` + shadow echo, ~0.24s).
 */
export function buildVaultAlarmVoice(
  resources: ProceduralVoiceResources,
  opts?: VaultAlarmVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const isChase = readOwnOption<unknown>(opts, 'kind') === 'chase';
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const clapperBuf = pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer);
  const lpStartHz = (isChase ? 3100 : 2600) * filterMul;
  const lpEndHz = (isChase ? 1550 : 1200) * filterMul;
  const bellLp = createResourceTrackedFilter(resources, 'lowpass', lpStartHz, isCalm ? 0.85 : 1.12, t);
  expRampParam(bellLp.frequency, sanitizeFrequency(lpEndHz, ctx.sampleRate), t + (isChase ? 0.22 : 0.4));
  bellLp.connect(dest);

  let maxEnd = t;

  if (!isChase) {
    // `plunder`: resonant double bronze lantern-bell warning (~0.42s)
    const pulses: readonly {
      readonly freq: number;
      readonly offset: number;
      readonly peak: number;
      readonly overPeak: number;
      readonly decay: number;
    }[] = [
      { freq: PENTA_A.E4, offset: 0.0, peak: 0.074, overPeak: 0.024, decay: 0.23 },
      { freq: PENTA_A.A4, offset: 0.145, peak: 0.088, overPeak: 0.03, decay: 0.245 },
    ];

    for (const pulse of pulses) {
      const ti = t + pulse.offset;
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: ti,
          freqHz: pulse.freq,
          attackSec: 0.005 + atkPad,
          decaySec: pulse.decay,
          peakGain: pulse.peak * effGain,
          output: bellLp,
        }),
      );
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: ti,
          freqHz: pulse.freq * 2.71,
          attackSec: 0.004 + atkPad,
          decaySec: pulse.decay * 0.56,
          peakGain: pulse.overPeak * effGain * highHarmMul,
          output: bellLp,
        }),
      );
      maxEnd = Math.max(
        maxEnd,
        scheduleFilteredNoiseLayer(resources, {
          buffer: clapperBuf,
          startSec: ti,
          bpStartHz: 2200 * filterMul,
          q: isCalm ? 2.2 : 3.4,
          attackSec: 0.002,
          decaySec: 0.02 * noiseDurMul,
          peakGain: 0.02 * effGain * noiseGainMul,
          output: bellLp,
        }),
      );
    }
  } else {
    // `chase`: taut alert ping + echoing lantern shadow (~0.24s)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_A.E5,
        attackSec: 0.003 + atkPad,
        decaySec: 0.205,
        peakGain: 0.084 * effGain,
        output: bellLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_A.E5 * 2.41,
        attackSec: 0.002 + atkPad,
        decaySec: 0.09,
        peakGain: 0.022 * effGain * highHarmMul,
        output: bellLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.072,
        freqHz: PENTA_A.E5,
        attackSec: 0.004 + atkPad,
        decaySec: 0.145,
        peakGain: 0.038 * effGain,
        output: bellLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: clapperBuf,
        startSec: t,
        bpStartHz: 2650 * filterMul,
        q: isCalm ? 2.4 : 3.8,
        attackSec: 0.002,
        decaySec: 0.016 * noiseDurMul,
        peakGain: 0.018 * effGain * noiseGainMul,
        output: bellLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 11. Corrode Tide Surge (`buildCorrodeTideSurgeVoice`)
// =============================================================================

/**
 * 蚀渊涌潮 (Corrode Tide Surge):
 * Wet, dark sweeping bandpass pink-noise surge (`280Hz → 1080Hz → 340Hz`) paired with
 * a low drooping water-bell undertone (`D3 → 134Hz`) and cresting liquid glint (~0.45s).
 */
export function buildCorrodeTideSurgeVoice(
  resources: ProceduralVoiceResources,
  opts?: CorrodeTideSurgeVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const tideLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    1380 * filterMul,
    isCalm ? 0.9 : 1.25,
    t,
  );
  expRampParam(tideLp.frequency, sanitizeFrequency(560 * filterMul, ctx.sampleRate), t + 0.43);
  tideLp.connect(dest);

  let maxEnd = t;

  // Wet sweeping bandpass pink-noise tide crest & ebb
  const tideBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);
  if (hasUsableBuffer(tideBuf)) {
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: tideBuf,
        startSec: t,
        bpStartHz: 280 * filterMul,
        bpMidHz: 1080 * filterMul,
        bpMidTimeOffsetSec: 0.16,
        bpEndHz: 340 * filterMul,
        q: isCalm ? 2.0 : 2.8,
        attackSec: 0.085,
        decaySec: 0.33 * noiseDurMul,
        peakGain: 0.1 * effGain * noiseGainMul,
        output: tideLp,
      }),
    );
  } else {
    // Graceful tonal tide-swell fallback when both noise buffers are unavailable
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: PENTA_D.F3,
        endFreqHz: PENTA_D.D3,
        freqRampSec: 0.36,
        attackSec: 0.085,
        decaySec: 0.3,
        peakGain: 0.062 * effGain,
        output: tideLp,
      }),
    );
  }

  // Low abyssal water-bell undertone
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.015,
      freqHz: PENTA_D.D3,
      endFreqHz: 134.0,
      freqRampSec: 0.39,
      attackSec: 0.026,
      decaySec: 0.39,
      peakGain: 0.088 * effGain,
      output: tideLp,
    }),
  );

  // Dampened hollow water-bell partial
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.036,
      freqHz: PENTA_D.F3 * 2.04,
      endFreqHz: 332.0,
      freqRampSec: 0.28,
      attackSec: 0.034,
      decaySec: 0.27,
      peakGain: 0.036 * effGain * highHarmMul,
      output: tideLp,
    }),
  );

  // Liquid bubble/droplet glint at tide crest
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.11,
      freqHz: 420,
      endFreqHz: 620,
      freqRampSec: 0.055,
      attackSec: 0.005 + atkPad,
      decaySec: 0.064,
      peakGain: 0.026 * effGain * highHarmMul,
      output: tideLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 12. Wait Settle (`buildWaitSettleVoice`)
// =============================================================================

/**
 * 息石静候 (Wait Settle):
 * Ultra-subtle, calm stone/breath settle cue for `waited` (~0.10s, peak gain `<= 0.08`).
 */
export function buildWaitSettleVoice(
  resources: ProceduralVoiceResources,
  opts?: WaitSettleVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const { effGain, filterMul, noiseGainMul, noiseDurMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const settleLp = createResourceStaticOutputFilter(
    resources,
    'lowpass',
    720 * filterMul,
    0.75,
    t,
  );

  let maxEnd = t;

  // Calm low stone settle
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t,
      freqHz: PENTA_D.D3,
      endFreqHz: 138.0,
      freqRampSec: 0.072,
      attackSec: 0.008 + atkPad * 0.5,
      decaySec: 0.074,
      peakGain: 0.044 * effGain,
      output: settleLp,
    }),
  );

  // Soft meditative breath
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t,
      bpStartHz: 420 * filterMul,
      q: 1.3,
      attackSec: 0.012,
      decaySec: 0.068 * noiseDurMul,
      peakGain: 0.024 * effGain * noiseGainMul,
      output: settleLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 13. Trap Trigger (`buildTrapTriggerVoice`)
// =============================================================================

/**
 * 机关触鸣 (Trap Trigger):
 * Distinct procedural dungeon-trap acoustic silhouettes:
 * - `spike_plate` (default): crisp iron-spring mechanical snap — highpass short metallic
 *   transient burst + bronze/iron fundamental (~1180Hz) & inharmonic overtone (~3120Hz), ~0.21s.
 * - `ember_vent`: pressurized hot cinder jet — warm low-mid pressure thump (170 -> 78Hz)
 *   + sweeping bandpass noise burst (1500 -> 480Hz), ~0.275s.
 * - `corrode_snare`: wet corrosive snare clamp — downward triangle snap (310 -> 155Hz)
 *   + acidic tight-Q bandpass noise hiss (980 -> 420Hz), ~0.243s.
 */
export function buildTrapTriggerVoice(
  resources: ProceduralVoiceResources,
  opts?: TrapTriggerVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const kind = resolveTrapTriggerKind(readOwnOption<TrapTriggerKind>(opts, 'kind'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  let maxEnd = t;

  if (kind === 'spike_plate') {
    const trapLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      4200 * filterMul,
      isCalm ? 0.85 : 1.05,
      t,
    );
    expRampParam(trapLp.frequency, sanitizeFrequency(2100 * filterMul, ctx.sampleRate), t + 0.19);
    trapLp.connect(dest);

    // Highpass short iron-spring transient burst
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
        startSec: t,
        filterType: 'highpass',
        bpStartHz: isCalm ? 1850 : 2400,
        q: isCalm ? 0.9 : 1.3,
        attackSec: 0.001 + atkPad * 0.5,
        decaySec: 0.028 * noiseDurMul,
        peakGain: 0.044 * effGain * noiseGainMul,
        output: trapLp,
      }),
    );

    // Mechanical plate-spring strike impulse body
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: 230,
        endFreqHz: 118,
        freqRampSec: 0.055,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.068,
        peakGain: 0.064 * effGain,
        output: trapLp,
      }),
    );

    // Sharp bronze/iron fundamental (~1180Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.002,
        freqHz: 1180,
        endFreqHz: 1148,
        freqRampSec: 0.185,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.195,
        peakGain: 0.074 * effGain,
        output: trapLp,
      }),
    );

    // Inharmonic metallic overtone (~3120Hz, trimmed deeply under reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.002,
        freqHz: 3120,
        endFreqHz: 3040,
        freqRampSec: 0.11,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: isCalm ? 0.075 : 0.125,
        peakGain: 0.036 * effGain * (isCalm ? 0.55 : 1.0),
        output: trapLp,
      }),
    );
  } else if (kind === 'ember_vent') {
    const ventLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2400 * filterMul,
      isCalm ? 0.85 : 1.05,
      t,
    );
    expRampParam(ventLp.frequency, sanitizeFrequency(920 * filterMul, ctx.sampleRate), t + 0.26);
    ventLp.connect(dest);

    // Warm low-mid pressure thump (170 -> 78Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: 170,
        endFreqHz: 78,
        freqRampSec: 0.145,
        attackSec: 0.004 + atkPad,
        decaySec: 0.185,
        peakGain: 0.104 * effGain,
        output: ventLp,
      }),
    );

    // Warm hearth-vent pressure body undertone
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.012,
        freqHz: 255,
        endFreqHz: 142,
        freqRampSec: 0.19,
        attackSec: 0.01 + atkPad,
        decaySec: 0.22,
        peakGain: 0.046 * effGain * highHarmMul,
        output: ventLp,
      }),
    );

    // Sweeping bandpass hot cinder jet (1500 -> 480Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.004,
        bpStartHz: 1500 * filterMul,
        bpEndHz: 480 * filterMul,
        q: isCalm ? 1.5 : 2.1,
        attackSec: 0.014 + atkPad,
        decaySec: 0.245 * noiseDurMul,
        peakGain: 0.088 * effGain * noiseGainMul,
        output: ventLp,
      }),
    );
  } else {
    // `corrode_snare`: wet corrosive snare clamp
    const snareLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      1950 * filterMul,
      isCalm ? 0.88 : 1.15,
      t,
    );
    expRampParam(snareLp.frequency, sanitizeFrequency(760 * filterMul, ctx.sampleRate), t + 0.23);
    snareLp.connect(dest);

    // Downward bending triangle snare snap (310 -> 155Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: 310,
        endFreqHz: 155,
        freqRampSec: 0.145,
        attackSec: 0.004 + atkPad,
        decaySec: 0.175,
        peakGain: 0.094 * effGain,
        output: snareLp,
      }),
    );

    // Wet hollow snare clamp partial
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.018,
        freqHz: 518,
        endFreqHz: 268,
        freqRampSec: 0.18,
        attackSec: 0.006 + atkPad,
        decaySec: 0.205,
        peakGain: 0.042 * effGain * highHarmMul,
        output: snareLp,
      }),
    );

    // Acidic tight-Q bandpass noise hiss (980 -> 420Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.006,
        bpStartHz: 980 * filterMul,
        bpEndHz: 420 * filterMul,
        q: isCalm ? 2.6 : 4.2,
        attackSec: 0.01 + atkPad,
        decaySec: 0.215 * noiseDurMul,
        peakGain: 0.082 * effGain * noiseGainMul,
        output: snareLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 14. Evade Whoosh (`buildEvadeWhooshVoice`)
// =============================================================================

/**
 * 掠风避锋 (Evade Whoosh):
 * Crisp nocturnal silk/air breeze whiff for dodged or missed combat attacks (~0.115s):
 * - Normal: bandpass-filtered noise sweeping smoothly downward (920 -> 360Hz, subtly
 *   biased by `element` when valid) + whisper-soft sine air body (420 -> 260Hz).
 * - `reducedStimulus: true`: softer gain, every filter cutoff <= 650Hz, single calm air layer
 *   (gracefully falling back to a single ultra-soft sine air body if noise buffers are null).
 */
export function buildEvadeWhooshVoice(
  resources: ProceduralVoiceResources,
  opts?: EvadeWhooshVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const elementBias = resolveEvadeElementBias(readOwnOption<ElementId>(opts, 'element'));
  const { isCalm, effGain } = resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = isCalm ? Math.min(645, 570 * elementBias) : 1600 * elementBias;
  const lpEndHz = isCalm ? Math.min(360, 320 * elementBias) : 720 * elementBias;
  const whooshLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    lpStartHz,
    isCalm ? 0.78 : 0.92,
    t,
  );
  expRampParam(
    whooshLp.frequency,
    sanitizeFrequency(lpEndHz, ctx.sampleRate),
    t + (isCalm ? 0.095 : 0.105),
  );
  whooshLp.connect(dest);

  const breezeBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);
  let maxEnd = t;

  if (isCalm) {
    if (hasUsableBuffer(breezeBuf)) {
      // Single calm air breeze layer (cutoff strictly <= 650Hz)
      maxEnd = Math.max(
        maxEnd,
        scheduleFilteredNoiseLayer(resources, {
          buffer: breezeBuf,
          startSec: t,
          bpStartHz: Math.min(620, 540 * elementBias),
          bpEndHz: Math.min(280, 235 * elementBias),
          q: 1.25,
          attackSec: 0.014,
          decaySec: 0.088,
          peakGain: 0.092 * effGain,
          output: whooshLp,
        }),
      );
    } else {
      // Graceful single-layer tonal air fallback when noise buffers are unavailable
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t,
          freqHz: 340 * elementBias,
          endFreqHz: 220 * elementBias,
          freqRampSec: 0.088,
          attackSec: 0.016,
          decaySec: 0.082,
          peakGain: 0.024 * effGain,
          output: whooshLp,
        }),
      );
    }
  } else {
    // Silk/air bandpass breeze sweeping downward (920 -> 360Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: breezeBuf,
        startSec: t,
        bpStartHz: 920 * elementBias,
        bpEndHz: 360 * elementBias,
        q: 1.6,
        attackSec: 0.012,
        decaySec: 0.092,
        peakGain: 0.082 * effGain,
        output: whooshLp,
      }),
    );

    // Whisper-soft sine air body (420 -> 260Hz, low gain so it never reads as a hit)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.004,
        freqHz: 420 * elementBias,
        endFreqHz: 260 * elementBias,
        freqRampSec: 0.092,
        attackSec: 0.014,
        decaySec: 0.084,
        peakGain: 0.022 * effGain,
        output: whooshLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 15. Landmark Ritual (`buildLandmarkRitualVoice`)
// =============================================================================

/**
 * 秘境仪韵 (Landmark Ritual):
 * Six distinct nocturnal Eastern landmark & ritual identities (pure sine/triangle +
 * filtered noise, D-minor/A-minor pentatonic intervals, zero square/sawtooth):
 * - `sanctuary_enter` (default): warm inviting lantern chime (D4 -> A4 glow, ~340ms).
 * - `sanctuary_kindle`: rising hearth ignition warmth (cinder puff + D4 -> F4 -> A4 triad, ~420ms).
 * - `sanctuary_meditate`: serene deep singing-bowl resonance (A4 -> D4 settling overtone, ~520ms).
 * - `vault_enter`: heavy bronze vault-seal latch & deep jade hum (latch + D3 146.8Hz + A3, ~360ms).
 * - `altar_enter`: solemn low crimson-stone resonance (A2 110Hz + dim minor overtone, ~400ms).
 * - `altar_blood_pact`: dark weighty blood-ritual pulse (98 -> 73Hz sub + bronze shimmer, ~460ms).
 */
export function buildLandmarkRitualVoice(
  resources: ProceduralVoiceResources,
  opts?: LandmarkRitualVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const kind = resolveLandmarkRitualKind(readOwnOption<LandmarkRitualKind>(opts, 'kind'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  let maxEnd = t;

  if (kind === 'sanctuary_enter') {
    const lanternLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2750 * filterMul,
      isCalm ? 0.78 : 0.9,
      t,
    );
    expRampParam(lanternLp.frequency, sanitizeFrequency(1450 * filterMul, ctx.sampleRate), t + 0.31);
    lanternLp.connect(dest);

    // Warm D4 lantern base
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: PENTA_D.D4,
        attackSec: 0.012 + atkPad,
        decaySec: 0.24,
        peakGain: 0.072 * effGain,
        output: lanternLp,
      }),
    );

    // Inviting A4 harmonic fifth glow
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.068,
        freqHz: PENTA_D.A4,
        attackSec: 0.014 + atkPad,
        decaySec: 0.245,
        peakGain: 0.084 * effGain,
        output: lanternLp,
      }),
    );

    // Soft A5 octave halo shimmer
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.072,
        freqHz: PENTA_D.A5,
        attackSec: 0.014 + atkPad,
        decaySec: 0.165,
        peakGain: 0.022 * effGain * highHarmMul * (isCalm ? 0.7 : 1.0),
        output: lanternLp,
      }),
    );

    // Gentle lantern-silk breeze
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t,
        bpStartHz: 1280 * filterMul,
        bpEndHz: 1680 * filterMul,
        q: 1.9,
        attackSec: 0.014,
        decaySec: 0.11 * noiseDurMul,
        peakGain: 0.022 * effGain * noiseGainMul,
        output: lanternLp,
      }),
    );
  } else if (kind === 'sanctuary_kindle') {
    const hearthLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2950 * filterMul,
      isCalm ? 0.8 : 0.94,
      t,
    );
    expRampParam(hearthLp.frequency, sanitizeFrequency(1720 * filterMul, ctx.sampleRate), t + 0.39);
    hearthLp.connect(dest);

    // Soft cinder ignition breath
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t,
        bpStartHz: 680 * filterMul,
        bpEndHz: 1620 * filterMul,
        q: 1.7,
        attackSec: 0.016,
        decaySec: 0.16 * noiseDurMul,
        peakGain: 0.044 * effGain * noiseGainMul,
        output: hearthLp,
      }),
    );

    // Ascending D4 -> F4 -> A4 triad glow
    const triadNotes: readonly {
      readonly freq: number;
      readonly offset: number;
      readonly type: 'sine' | 'triangle';
      readonly peak: number;
      readonly decay: number;
    }[] = [
      { freq: PENTA_D.D4, offset: 0.012, type: 'triangle', peak: 0.062, decay: 0.26 },
      { freq: PENTA_D.F4, offset: 0.076, type: 'triangle', peak: 0.068, decay: 0.27 },
      { freq: PENTA_D.A4, offset: 0.14, type: 'sine', peak: 0.082, decay: 0.255 },
    ];
    for (const note of triadNotes) {
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: note.type,
          startSec: t + note.offset,
          freqHz: note.freq,
          attackSec: 0.012 + atkPad,
          decaySec: note.decay,
          peakGain: note.peak * effGain,
          output: hearthLp,
        }),
      );
    }

    // Warm D5 hearth overtone shimmer
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.145,
        freqHz: PENTA_D.D5,
        attackSec: 0.016 + atkPad,
        decaySec: 0.195,
        peakGain: 0.024 * effGain * highHarmMul * (isCalm ? 0.68 : 1.0),
        output: hearthLp,
      }),
    );
  } else if (kind === 'sanctuary_meditate') {
    const bowlLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2100 * filterMul,
      isCalm ? 0.76 : 0.88,
      t,
    );
    expRampParam(bowlLp.frequency, sanitizeFrequency(980 * filterMul, ctx.sampleRate), t + 0.49);
    bowlLp.connect(dest);

    // Deep singing-bowl D3 anchor hum
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_D.D3,
        attackSec: 0.042 + atkPad,
        decaySec: 0.46,
        peakGain: 0.066 * effGain,
        output: bowlLp,
      }),
    );

    // Gentle A4 bowl rim tone settling downward toward D4
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_D.A4,
        endFreqHz: 437.5,
        freqRampSec: 0.36,
        attackSec: 0.024 + atkPad,
        decaySec: 0.36,
        peakGain: 0.068 * effGain,
        output: bowlLp,
      }),
    );

    // Settling D4 heart resonance
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.105,
        freqHz: PENTA_D.D4,
        attackSec: 0.026 + atkPad,
        decaySec: 0.375,
        peakGain: 0.082 * effGain,
        output: bowlLp,
      }),
    );

    // Delicate singing-bowl inharmonic rim shimmer
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.108,
        freqHz: PENTA_D.D4 * 2.74,
        attackSec: 0.028 + atkPad,
        decaySec: 0.25,
        peakGain: 0.02 * effGain * highHarmMul * (isCalm ? 0.6 : 1.0),
        output: bowlLp,
      }),
    );

    // Soft incense breath bed
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.01,
        bpStartHz: 620 * filterMul,
        bpEndHz: 440 * filterMul,
        q: 1.5,
        attackSec: 0.045,
        decaySec: 0.24 * noiseDurMul,
        peakGain: 0.018 * effGain * noiseGainMul,
        output: bowlLp,
      }),
    );
  } else if (kind === 'vault_enter') {
    const vaultLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2350 * filterMul,
      isCalm ? 0.82 : 1.04,
      t,
    );
    expRampParam(vaultLp.frequency, sanitizeFrequency(1060 * filterMul, ctx.sampleRate), t + 0.34);
    vaultLp.connect(dest);

    // Short metallic bronze vault-latch click
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
        startSec: t,
        bpStartHz: 2150 * filterMul,
        bpEndHz: 1180 * filterMul,
        q: isCalm ? 2.1 : 3.2,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.03 * noiseDurMul,
        peakGain: 0.048 * effGain * noiseGainMul,
        output: vaultLp,
      }),
    );

    // Heavy mechanical latch bolt clunk
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: 420,
        endFreqHz: 196,
        freqRampSec: 0.032,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.042,
        peakGain: 0.056 * effGain,
        output: vaultLp,
      }),
    );

    // Low bronze D3 (146.83Hz) vault seal hum
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.028,
        freqHz: PENTA_D.D3,
        attackSec: 0.018 + atkPad,
        decaySec: 0.3,
        peakGain: 0.094 * effGain,
        output: vaultLp,
      }),
    );

    // Deep jade fifth resonance (A3 220Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.034,
        freqHz: PENTA_D.A3,
        attackSec: 0.022 + atkPad,
        decaySec: 0.285,
        peakGain: 0.062 * effGain,
        output: vaultLp,
      }),
    );

    // Subtle bronze upper partial
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.034,
        freqHz: PENTA_D.D3 * 2.71,
        attackSec: 0.016 + atkPad,
        decaySec: 0.19,
        peakGain: 0.024 * effGain * highHarmMul * (isCalm ? 0.6 : 1.0),
        output: vaultLp,
      }),
    );
  } else if (kind === 'altar_enter') {
    const altarLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      1320 * filterMul,
      isCalm ? 0.82 : 1.02,
      t,
    );
    expRampParam(altarLp.frequency, sanitizeFrequency(560 * filterMul, ctx.sampleRate), t + 0.38);
    altarLp.connect(dest);

    // Solemn low crimson-stone fundamental (A2 110Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_A.A2,
        endFreqHz: 107.0,
        freqRampSec: 0.36,
        attackSec: 0.024 + atkPad,
        decaySec: 0.362,
        peakGain: 0.104 * effGain,
        output: altarLp,
      }),
    );

    // Dim minor-third stone overtone (C3 130.81Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.022,
        freqHz: PENTA_A.C3,
        endFreqHz: 128.5,
        freqRampSec: 0.32,
        attackSec: 0.028 + atkPad,
        decaySec: 0.33,
        peakGain: 0.058 * effGain,
        output: altarLp,
      }),
    );

    // Veiled upper minor shimmer (C4 261.63Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.03,
        freqHz: PENTA_A.C4,
        attackSec: 0.03 + atkPad,
        decaySec: 0.24,
        peakGain: 0.026 * effGain * highHarmMul * (isCalm ? 0.6 : 1.0),
        output: altarLp,
      }),
    );

    // Stone-chamber crimson hush
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t,
        bpStartHz: 420 * filterMul,
        bpEndHz: 250 * filterMul,
        q: 1.6,
        attackSec: 0.026,
        decaySec: 0.22 * noiseDurMul,
        peakGain: 0.032 * effGain * noiseGainMul,
        output: altarLp,
      }),
    );
  } else {
    // `altar_blood_pact`: dark weighty blood-ritual pulse (distinct from bright unlock-chime)
    const pactLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      1620 * filterMul,
      isCalm ? 0.85 : 1.15,
      t,
    );
    expRampParam(pactLp.frequency, sanitizeFrequency(520 * filterMul, ctx.sampleRate), t + 0.44);
    pactLp.connect(dest);

    // Deep sub-body blood pulse (98 -> 73Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: 98,
        endFreqHz: 73,
        freqRampSec: 0.34,
        attackSec: 0.016 + atkPad,
        decaySec: 0.43,
        peakGain: 0.112 * effGain,
        output: pactLp,
      }),
    );

    // Weighty dark ritual harmonic pulse
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.032,
        freqHz: 155.56,
        endFreqHz: 146.83,
        freqRampSec: 0.28,
        attackSec: 0.022 + atkPad,
        decaySec: 0.35,
        peakGain: 0.056 * effGain,
        output: pactLp,
      }),
    );

    // Tense dark metallic bronze shimmer partials (distinctly darker than D5/A5/D6 unlock-chime)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.048,
        freqHz: 453,
        endFreqHz: 438,
        freqRampSec: 0.3,
        attackSec: 0.024 + atkPad,
        decaySec: 0.32,
        peakGain: 0.034 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
        output: pactLp,
      }),
    );
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.056,
        freqHz: 730,
        endFreqHz: 695,
        freqRampSec: 0.24,
        attackSec: 0.022 + atkPad,
        decaySec: 0.25,
        peakGain: 0.022 * effGain * highHarmMul * (isCalm ? 0.5 : 1.0),
        output: pactLp,
      }),
    );

    // Dark crimson bronze brush hiss
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.01,
        bpStartHz: 1180 * filterMul,
        bpEndHz: 380 * filterMul,
        q: isCalm ? 2.0 : 3.1,
        attackSec: 0.028,
        decaySec: 0.28 * noiseDurMul,
        peakGain: 0.04 * effGain * noiseGainMul,
        output: pactLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 16. Lore Vault Chime (`buildLoreVaultChimeVoice`)
// =============================================================================

/**
 * 秘卷玉音 (Lore Vault Chime):
 * Mystical jade-whisper + ancient scroll chime for hidden `secret_room_claimed` (`lore_vault`)
 * moments (~455ms, distinctly warmer and more veiled than bright loot `unlock-chime` and plain `ui-click`):
 * - Soft parchment/silk rustle (`pinkNoiseBuffer`, subtle bandpass `1150 -> 580Hz`, low gain).
 * - Serene D-pentatonic jade harmonic interval (`D5` `587.33Hz` -> `A5` `880Hz`) over a warm
 *   `A4` (`440Hz`) triangle undertone with gentle resonant tail.
 * - `reducedStimulus: true`: softens gain (`0.55x-0.70x`), lowers LP cutoff (`< 0.8x`), and
 *   trims the upper `A5` overtone (`< 0.5x`) and parchment noise burst cleanly.
 */
export function buildLoreVaultChimeVoice(
  resources: ProceduralVoiceResources,
  opts?: LoreVaultChimeVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const jadeLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    2450 * filterMul,
    isCalm ? 0.78 : 0.92,
    t,
  );
  expRampParam(jadeLp.frequency, sanitizeFrequency(1320 * filterMul, ctx.sampleRate), t + 0.42);
  jadeLp.connect(dest);

  let maxEnd = t;

  // Soft parchment / ancient scroll silk rustle (pinkNoise preferred, BP 1150 -> 580Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t,
      filterType: 'bandpass',
      bpStartHz: 1150 * filterMul,
      bpEndHz: 580 * filterMul,
      q: isCalm ? 1.45 : 1.85,
      attackSec: 0.016 + atkPad,
      decaySec: 0.14 * noiseDurMul,
      peakGain: 0.032 * effGain * noiseGainMul * (isCalm ? 0.8 : 1.0),
      output: jadeLp,
    }),
  );

  // Warm A4 (440Hz) jade undertone anchoring the scroll reveal
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.018,
      freqHz: PENTA_D.A4,
      attackSec: 0.018 + atkPad,
      decaySec: 0.36,
      peakGain: 0.068 * effGain,
      output: jadeLp,
    }),
  );

  // Serene D5 (587.33Hz) jade chime body
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.024,
      freqHz: PENTA_D.D5,
      attackSec: 0.012 + atkPad,
      decaySec: 0.38,
      peakGain: 0.082 * effGain,
      output: jadeLp,
    }),
  );

  // Gentle staggered A5 (880Hz) jade fifth harmonic bloom (deeply trimmed in reducedStimulus)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.095,
      freqHz: PENTA_D.A5,
      attackSec: 0.016 + atkPad,
      decaySec: 0.33,
      peakGain: 0.044 * effGain * highHarmMul * (isCalm ? 0.68 : 1.0),
      output: jadeLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 17. Boss Summon (`buildBossSummonVoice`)
// =============================================================================

/**
 * 妖将召临 (Boss Summon):
 * Ominous nocturnal bronze arrival weight for `boss_summoned` reinforcements (~462ms),
 * designed with restrained headroom (`<= 0.24`) and low-mid spectral placement to layer
 * cleanly alongside locked `unit-swap` without clipping or overlapping mud:
 * - Deep bronze summoning rumble (`110 -> 82.4Hz`, A2 -> E2 sine drop).
 * - Short shadowy air surge (`pinkNoiseBuffer`, lowpass `680 -> 240Hz`, subtly WuXing-tinted).
 * - Ominous minor-sixth / fifth dark metallic chime (`A3` `220Hz` + `F4` `349.23Hz`) plus
 *   WuXing-tinted upper metallic overtone (`resolveWuXingProfile(opts?.element)`).
 * - `reducedStimulus: true`: softens gain, lowers LP cutoff, and attenuates the upper metallic
 *   overtone (`< 0.5x`) while preserving the ominous rumble and dark interval identity.
 */
export function buildBossSummonVoice(
  resources: ProceduralVoiceResources,
  opts?: BossSummonVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const profile = resolveWuXingProfile(readOwnOption<ElementId>(opts, 'element'));
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = Math.min(2400, 1520 * profile.filterBias) * filterMul;
  const lpEndHz = Math.min(1000, 620 * profile.filterBias) * filterMul;
  const summonLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    lpStartHz,
    isCalm ? 0.84 : 1.06,
    t,
  );
  expRampParam(summonLp.frequency, sanitizeFrequency(lpEndHz, ctx.sampleRate), t + 0.44);
  summonLp.connect(dest);

  let maxEnd = t;

  // Deep nocturnal bronze summoning rumble (A2 110Hz -> E2 82.4Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t,
      freqHz: PENTA_A.A2,
      endFreqHz: 82.4,
      freqRampSec: 0.36,
      attackSec: 0.018 + atkPad,
      decaySec: 0.43,
      peakGain: 0.092 * effGain,
      output: summonLp,
    }),
  );

  // Short shadowy air surge (pinkNoise preferred, LP 680 -> 240Hz with subtle WuXing filter bias)
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t + 0.006,
      filterType: 'lowpass',
      bpStartHz: 680 * profile.filterBias * filterMul,
      bpEndHz: 240 * profile.filterBias * filterMul,
      q: isCalm ? 0.85 : 1.15,
      attackSec: 0.022 + atkPad,
      decaySec: 0.21 * noiseDurMul,
      peakGain: 0.038 * effGain * noiseGainMul,
      output: summonLp,
    }),
  );

  // Ominous dark metallic chime lower body (A3 220Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.032,
      freqHz: PENTA_A.A3,
      endFreqHz: 216.0,
      freqRampSec: 0.34,
      attackSec: 0.016 + atkPad,
      decaySec: 0.38,
      peakGain: 0.056 * effGain,
      output: summonLp,
    }),
  );

  // Ominous minor-sixth dark chime (F4 349.23Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.056,
      freqHz: PENTA_D.F4,
      endFreqHz: 344.0,
      freqRampSec: 0.32,
      attackSec: 0.018 + atkPad,
      decaySec: 0.37,
      peakGain: 0.05 * effGain,
      output: summonLp,
    }),
  );

  // WuXing-tinted upper dark metallic overtone (cleanly attenuated in reducedStimulus)
  const overtoneHz = PENTA_D.F4 * profile.overtoneRatio;
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.062,
      freqHz: overtoneHz,
      endFreqHz: overtoneHz * 0.985,
      freqRampSec: 0.28,
      attackSec: 0.014 + atkPad,
      decaySec: 0.29,
      peakGain: 0.028 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
      output: summonLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 18. Stele Brazier Ignite (`buildSteleBrazierIgniteVoice`)
// =============================================================================

/**
 * 残碑引雾灯 (2F Stele Mist-Brazier Ignition):
 * Nocturnal Eastern stone-hearth ignition & mist-clearing jade-lantern chime for
 * `stele_brazier_ignited` (~455ms quiet / ~473ms alerted, restrained headroom `<= 0.25`):
 * - Quiet (`alertedEnemies: false`): soft cinder-flare bandpass noise burst
 *   (`pinkNoiseBuffer` preferred, sweeping `1320 -> 520Hz`, ~160ms), warm stone-hearth
 *   rising low-mid triangle bloom (`D3 146.83Hz -> A3 220Hz`), and mist-clearing
 *   D-pentatonic jade-lantern chime (`D4 293.66Hz` + `A4 440Hz` + subtle `D5 587.33Hz` air).
 * - Alerted (`alertedEnemies: true`): adds a brighter flame flare (`1520 -> 580Hz` BP & brighter
 *   master LP), a low `A2` (`110Hz`) resonant patrol-tension pulse, and a minor-second-free dark
 *   bronze warning shimmer (`E4 329.63Hz` + `E5 659.26Hz`) for immediate tactical contrast.
 * - `reducedStimulus: true`: softens peak gain (`0.55x–0.70x`), lowers master LP (`< 0.8x`),
 *   deeply trims upper `D5` and bronze warning overtones (`< 0.5x`), and attenuates cinder-flare
 *   noise while preserving clear quiet-vs-alerted distinction.
 */
export function buildSteleBrazierIgniteVoice(
  resources: ProceduralVoiceResources,
  opts?: SteleBrazierIgniteVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const alertedEnemies = readOwnOption<unknown>(opts, 'alertedEnemies') === true;
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const brazierLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    (alertedEnemies ? 2920 : 2550) * filterMul,
    isCalm ? (alertedEnemies ? 0.82 : 0.78) : alertedEnemies ? 1.04 : 0.94,
    t,
  );
  expRampParam(
    brazierLp.frequency,
    sanitizeFrequency((alertedEnemies ? 1420 : 1280) * filterMul, ctx.sampleRate),
    t + (alertedEnemies ? 0.45 : 0.43),
  );
  brazierLp.connect(dest);

  let maxEnd = t;

  // Soft cinder-flare bandpass noise burst (pinkNoise preferred, 1320 -> 520Hz quiet / 1520 -> 580Hz alerted, ~160ms)
  maxEnd = Math.max(
    maxEnd,
    scheduleFilteredNoiseLayer(resources, {
      buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
      startSec: t,
      filterType: 'bandpass',
      bpStartHz: (alertedEnemies ? 1520 : 1320) * filterMul,
      bpEndHz: (alertedEnemies ? 580 : 520) * filterMul,
      q: isCalm ? (alertedEnemies ? 1.55 : 1.45) : alertedEnemies ? 2.05 : 1.85,
      attackSec: (alertedEnemies ? 0.01 : 0.012) + atkPad,
      decaySec: (alertedEnemies ? 0.148 : 0.142) * noiseDurMul,
      peakGain: (alertedEnemies ? 0.058 : 0.052) * effGain * noiseGainMul * (isCalm ? 0.82 : 1.0),
      output: brazierLp,
    }),
  );

  // Warm stone-hearth rising low-mid triangle bloom (D3 146.83Hz -> A3 220Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.008,
      freqHz: PENTA_D.D3,
      endFreqHz: PENTA_D.A3,
      freqRampSec: 0.24,
      attackSec: 0.024 + atkPad,
      decaySec: 0.34,
      peakGain: (alertedEnemies ? 0.072 : 0.084) * effGain,
      output: brazierLp,
    }),
  );

  if (alertedEnemies) {
    // Low A2 (110Hz) resonant bronze patrol-tension pulse
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.026,
        freqHz: PENTA_A.A2,
        endFreqHz: 106.5,
        freqRampSec: 0.36,
        attackSec: 0.024 + atkPad,
        decaySec: 0.385,
        peakGain: 0.068 * effGain,
        output: brazierLp,
      }),
    );
  }

  // Mist-clearing D-pentatonic jade-lantern chime: D4 (293.66Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.048,
      freqHz: PENTA_D.D4,
      attackSec: 0.014 + atkPad,
      decaySec: 0.35,
      peakGain: (alertedEnemies ? 0.072 : 0.084) * effGain,
      output: brazierLp,
    }),
  );

  // Mist-clearing jade-lantern fifth: A4 (440Hz)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.092,
      freqHz: PENTA_D.A4,
      attackSec: 0.014 + atkPad,
      decaySec: 0.335,
      peakGain: (alertedEnemies ? 0.078 : 0.092) * effGain,
      output: brazierLp,
    }),
  );

  // Subtle D5 (587.33Hz) mist-clearing air overtone (deeply trimmed in reducedStimulus)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.132,
      freqHz: PENTA_D.D5,
      attackSec: 0.018 + atkPad,
      decaySec: 0.285,
      peakGain: (alertedEnemies ? 0.034 : 0.044) * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
      output: brazierLp,
    }),
  );

  if (alertedEnemies) {
    // Dark bronze warning shimmer lower partial (E4 329.63Hz, minor-second-free)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.118,
        freqHz: PENTA_A.E4,
        endFreqHz: 326.0,
        freqRampSec: 0.31,
        attackSec: 0.018 + atkPad,
        decaySec: 0.32,
        peakGain: 0.044 * effGain * (isCalm ? 0.72 : 1.0),
        output: brazierLp,
      }),
    );

    // Eerie A-minor bronze warning upper partial (E5 659.26Hz, deeply trimmed in reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.148,
        freqHz: PENTA_A.E5,
        endFreqHz: 651.0,
        freqRampSec: 0.28,
        attackSec: 0.016 + atkPad,
        decaySec: 0.295,
        peakGain: 0.034 * effGain * highHarmMul * (isCalm ? 0.62 : 1.0),
        output: brazierLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 19. Floor Descend (`buildFloorDescendVoice`)
// =============================================================================

const FLOOR_DESCEND_NORMAL_CHORDS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([PENTA_D.D4, PENTA_D.A4, PENTA_D.D5] as const),
  Object.freeze([PENTA_D.C4, PENTA_D.G4, PENTA_D.C5] as const),
  Object.freeze([PENTA_D.A3, PENTA_D.F4, PENTA_D.A4] as const),
  Object.freeze([PENTA_D.G3, PENTA_D.D4, PENTA_D.G4] as const),
]);

const FLOOR_DESCEND_BOSS_CHORDS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([PENTA_A.A3, PENTA_A.E4, PENTA_A.A3 * 2.14] as const),
  Object.freeze([PENTA_A.G3, PENTA_A.D4, PENTA_A.G3 * 2.14] as const),
  Object.freeze([PENTA_A.E3, PENTA_A.C4, PENTA_A.E3 * 2.14] as const),
  Object.freeze([PENTA_A.D3, PENTA_A.A3, PENTA_A.D3 * 2.14] as const),
]);

const FLOOR_DESCEND_STEPS: readonly {
  readonly offset: number;
  readonly startHz: number;
  readonly endHz: number;
  readonly decay: number;
  readonly peak: number;
}[] = Object.freeze([
  Object.freeze({ offset: 0.0, startHz: 960, endHz: 440, decay: 0.044, peak: 0.048 }),
  Object.freeze({ offset: 0.072, startHz: 740, endHz: 340, decay: 0.05, peak: 0.044 }),
  Object.freeze({ offset: 0.144, startHz: 560, endHz: 250, decay: 0.056, peak: 0.052 }),
]);

/**
 * 石阶下行 (Floor Descent & Theme Arrival):
 * Nocturnal flagstone staircase descent into deeper pagoda chambers (~456ms normal / ~470ms boss,
 * summed peak strictly bounded `<= 0.25`):
 * - 3 quick descending nocturnal flagstone steps (`0ms`, `+72ms`, `+144ms`): short muted bandpass
 *   stone taps (`pinkNoiseBuffer` preferred, sweeping progressively darker/deeper per step and floor).
 * - Warm low resonant stone chamber pulse (`165Hz -> 124Hz` on F2, deepening progressively across
 *   floors 2..5, and settling strictly deeper onto `A2 110Hz` on `isBossFloor: true`).
 * - Subtle floor-tuned arrival harmonic shimmer (`+160ms`): D-pentatonic (`PENTA_D`) on normal
 *   floors vs darker A-minor bronze resonance (`PENTA_A` + `2.14x` inharmonic partial) on boss floors,
 *   stepping deeper in pitch center as `floor` advances `2 -> 5`.
 * - `reducedStimulus: true`: softens peak (`0.55x–0.70x`), lowers LP cutoff (`< 0.8x`), trims
 *   upper shimmer (`< 0.5x`), and softens noise taps cleanly.
 */
export function buildFloorDescendVoice(
  resources: ProceduralVoiceResources,
  opts?: FloorDescendVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const rawFloor = readOwnOption<unknown>(opts, 'floor');
  const floorLevel = resolveFloorDescendLevel(typeof rawFloor === 'number' ? rawFloor : undefined);
  const depthStep = floorLevel - 2;
  const isBossFloor = readOwnOption<unknown>(opts, 'isBossFloor') === true;
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  const lpStartHz = (isBossFloor ? 1920 - depthStep * 110 : 2480 - depthStep * 140) * filterMul;
  const lpEndHz = (isBossFloor ? 820 - depthStep * 50 : 1160 - depthStep * 70) * filterMul;
  const descendLp = createResourceTrackedFilter(
    resources,
    'lowpass',
    lpStartHz,
    isCalm ? 0.8 : isBossFloor ? 1.04 : 0.92,
    t,
  );
  expRampParam(
    descendLp.frequency,
    sanitizeFrequency(lpEndHz, ctx.sampleRate),
    t + (isBossFloor ? 0.455 : 0.44),
  );
  descendLp.connect(dest);

  let maxEnd = t;

  // 3 quick descending nocturnal flagstone steps (0ms, +72ms, +144ms), progressively darker
  const stepBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);
  const stepFilterScale = (1 - depthStep * 0.055) * (isBossFloor ? 0.88 : 1.0);
  for (const step of FLOOR_DESCEND_STEPS) {
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: stepBuf,
        startSec: t + step.offset,
        filterType: 'bandpass',
        bpStartHz: step.startHz * stepFilterScale * filterMul,
        bpEndHz: step.endHz * stepFilterScale * filterMul,
        q: isCalm ? 1.55 : 2.1,
        attackSec: 0.003 + atkPad * 0.5,
        decaySec: step.decay * noiseDurMul,
        peakGain: step.peak * effGain * noiseGainMul * (isCalm ? 0.82 : 1.0),
        output: descendLp,
      }),
    );
  }

  // Warm low resonant stone chamber pulse (165 -> 124Hz normal F2, deepening F2..F5; deeper boss A2 110Hz)
  const pulseDepthMul = 1 - depthStep * 0.03;
  const pulseStartHz = isBossFloor ? 138 * (1 - depthStep * 0.025) : 165 * pulseDepthMul;
  const pulseEndHz = isBossFloor ? PENTA_A.A2 : 124 * pulseDepthMul;
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.012,
      freqHz: pulseStartHz,
      endFreqHz: pulseEndHz,
      freqRampSec: 0.34,
      attackSec: 0.026 + atkPad,
      decaySec: isBossFloor ? 0.416 : 0.402,
      peakGain: (isBossFloor ? 0.098 : 0.092) * effGain,
      output: descendLp,
    }),
  );

  // Subtle floor-tuned arrival harmonic shimmer (+160ms, D-pentatonic normal vs A-minor bronze boss)
  const chord = isBossFloor
    ? FLOOR_DESCEND_BOSS_CHORDS[depthStep]!
    : FLOOR_DESCEND_NORMAL_CHORDS[depthStep]!;
  const [arrivalRoot, arrivalMid, arrivalUpper] = chord;

  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'triangle',
      startSec: t + 0.16,
      freqHz: arrivalRoot,
      ...(isBossFloor ? { endFreqHz: arrivalRoot * 0.99, freqRampSec: 0.24 } : {}),
      attackSec: 0.018 + atkPad,
      decaySec: isBossFloor ? 0.278 : 0.264,
      peakGain: (isBossFloor ? 0.082 : 0.078) * effGain,
      output: descendLp,
    }),
  );

  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.178,
      freqHz: arrivalMid,
      ...(isBossFloor ? { endFreqHz: arrivalMid * 0.99, freqRampSec: 0.22 } : {}),
      attackSec: 0.016 + atkPad,
      decaySec: isBossFloor ? 0.258 : 0.246,
      peakGain: (isBossFloor ? 0.064 : 0.066) * effGain,
      output: descendLp,
    }),
  );

  // Upper floor arrival shimmer / bronze inharmonic partial (deeply trimmed < 0.5x in reducedStimulus)
  maxEnd = Math.max(
    maxEnd,
    scheduleToneLayer(resources, {
      type: 'sine',
      startSec: t + 0.194,
      freqHz: arrivalUpper,
      ...(isBossFloor ? { endFreqHz: arrivalUpper * 0.985, freqRampSec: 0.2 } : {}),
      attackSec: 0.018 + atkPad,
      decaySec: isBossFloor ? 0.24 : 0.228,
      peakGain: (isBossFloor ? 0.036 : 0.038) * effGain * highHarmMul * (isCalm ? 0.68 : 1.0),
      output: descendLp,
    }),
  );

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 20. Elite Trial Ritual Bell (`buildEliteTrialVoice`)
// =============================================================================

/**
 * 精锐试炼 (Elite Gauntlet Ritual Bell):
 * Three distinct nocturnal Eastern bronze/stone cues for the Elite Trial chamber (~442–460ms,
 * summed peak strictly bounded `<= 0.25`):
 * - `enter` (default): solemn bronze gauntlet bell (`A3 220Hz` + inharmonic bronze partial `2.14x`
 *   + `A2 110Hz` anchor + subtle warm chamber brush) signaling high-stakes chamber entry.
 * - `accept`: resolute ascending bronze fifth strike (`D4 -> A4` + upper `2.14x` bronze crown +
 *   crisp metallic air strike) signaling gauntlet commitment.
 * - `decline`: restrained low muted stone-bow settle (`E3 -> D3` soft triangle/sine + veiled
 *   `D4` harmonic whisper + soft stone-air hush) signaling cautious bypass.
 * - `reducedStimulus: true`: softens peak (`0.55x–0.70x`), lowers LP cutoff (`< 0.8x`), and trims
 *   upper harmonics (`< 0.5x`) cleanly across all 3 variants.
 */
export function buildEliteTrialVoice(
  resources: ProceduralVoiceResources,
  opts?: EliteTrialVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, nodes, whiteNoiseBuffer, pinkNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const rawKind = readOwnOption<unknown>(opts, 'kind');
  const kind = resolveEliteTrialKind(
    typeof rawKind === 'string' ? (rawKind as EliteTrialVoiceKind) : undefined,
  );
  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);

  let maxEnd = t;

  if (kind === 'accept') {
    const trialLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2850 * filterMul,
      isCalm ? 0.84 : 1.08,
      t,
    );
    expRampParam(trialLp.frequency, sanitizeFrequency(1480 * filterMul, ctx.sampleRate), t + 0.445);
    trialLp.connect(dest);

    // Crisp metallic air strike (whiteNoise preferred)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(whiteNoiseBuffer, pinkNoiseBuffer),
        startSec: t,
        filterType: 'bandpass',
        bpStartHz: 2650 * filterMul,
        bpEndHz: 1380 * filterMul,
        q: isCalm ? 2.1 : 3.2,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.042 * noiseDurMul,
        peakGain: 0.036 * effGain * noiseGainMul * (isCalm ? 0.8 : 1.0),
        output: trialLp,
      }),
    );

    // Low resolute bronze root anchor (D3 146.83Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t,
        freqHz: PENTA_D.D3,
        attackSec: 0.012 + atkPad,
        decaySec: 0.39,
        peakGain: 0.056 * effGain,
        output: trialLp,
      }),
    );

    // Resolute ascending bronze fifth: D4 (293.66Hz) -> A4 (440Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.004,
        freqHz: PENTA_D.D4,
        attackSec: 0.006 + atkPad,
        decaySec: 0.36,
        peakGain: 0.088 * effGain,
        output: trialLp,
      }),
    );

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.084,
        freqHz: PENTA_D.A4,
        attackSec: 0.008 + atkPad,
        decaySec: 0.354,
        peakGain: 0.098 * effGain,
        output: trialLp,
      }),
    );

    // Upper metallic bronze crown partial (A4 * 2.14, deeply trimmed in reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.086,
        freqHz: PENTA_D.A4 * 2.14,
        attackSec: 0.006 + atkPad,
        decaySec: 0.24,
        peakGain: 0.03 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
        output: trialLp,
      }),
    );
  } else if (kind === 'decline') {
    const trialLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      1280 * filterMul,
      isCalm ? 0.74 : 0.84,
      t,
    );
    expRampParam(trialLp.frequency, sanitizeFrequency(580 * filterMul, ctx.sampleRate), t + 0.425);
    trialLp.connect(dest);

    // Soft muted stone-air hush (pinkNoise preferred)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.008,
        filterType: 'lowpass',
        bpStartHz: 520 * filterMul,
        bpEndHz: 260 * filterMul,
        q: isCalm ? 0.75 : 0.95,
        attackSec: 0.026 + atkPad,
        decaySec: 0.16 * noiseDurMul,
        peakGain: 0.02 * effGain * noiseGainMul * (isCalm ? 0.8 : 1.0),
        output: trialLp,
      }),
    );

    // Restrained low muted stone-bow settle: E3 (164.81Hz) -> D3 (146.83Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: PENTA_A.E3,
        endFreqHz: 162.0,
        freqRampSec: 0.22,
        attackSec: 0.022 + atkPad,
        decaySec: 0.25,
        peakGain: 0.076 * effGain,
        output: trialLp,
      }),
    );

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.092,
        freqHz: PENTA_D.D3,
        endFreqHz: 145.0,
        freqRampSec: 0.3,
        attackSec: 0.024 + atkPad,
        decaySec: 0.312,
        peakGain: 0.088 * effGain,
        output: trialLp,
      }),
    );

    // Veiled muted octave whisper (D4, deeply trimmed in reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.098,
        freqHz: PENTA_D.D4,
        attackSec: 0.026 + atkPad,
        decaySec: 0.22,
        peakGain: 0.02 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
        output: trialLp,
      }),
    );
  } else {
    // `enter`: solemn bronze gauntlet bell (A3 220Hz + 2.14x inharmonic partial + warm chamber brush)
    const trialLp = createResourceTrackedFilter(
      resources,
      'lowpass',
      2150 * filterMul,
      isCalm ? 0.84 : 1.06,
      t,
    );
    expRampParam(trialLp.frequency, sanitizeFrequency(960 * filterMul, ctx.sampleRate), t + 0.445);
    trialLp.connect(dest);

    // Subtle warm chamber brush (pinkNoise preferred)
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(resources, {
        buffer: pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer),
        startSec: t + 0.024,
        filterType: 'bandpass',
        bpStartHz: 780 * filterMul,
        bpEndHz: 340 * filterMul,
        q: isCalm ? 1.45 : 1.85,
        attackSec: 0.032 + atkPad,
        decaySec: 0.175 * noiseDurMul,
        peakGain: 0.026 * effGain * noiseGainMul * (isCalm ? 0.82 : 1.0),
        output: trialLp,
      }),
    );

    // Deep bronze resonance foundation (A2 110Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.008,
        freqHz: PENTA_A.A2,
        endFreqHz: 108.0,
        freqRampSec: 0.36,
        attackSec: 0.018 + atkPad,
        decaySec: 0.414,
        peakGain: 0.064 * effGain,
        output: trialLp,
      }),
    );

    // Solemn bronze gauntlet bell fundamental (A3 220Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.004,
        freqHz: PENTA_A.A3,
        endFreqHz: 218.2,
        freqRampSec: 0.38,
        attackSec: 0.008 + atkPad,
        decaySec: 0.422,
        peakGain: 0.094 * effGain,
        output: trialLp,
      }),
    );

    // Inharmonic bronze bell partial (A3 * 2.14 = 470.8Hz, deeply trimmed in reducedStimulus)
    const partialHz = PENTA_A.A3 * 2.14;
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.006,
        freqHz: partialHz,
        endFreqHz: partialHz * 0.99,
        freqRampSec: 0.32,
        attackSec: 0.006 + atkPad,
        decaySec: 0.34,
        peakGain: 0.032 * effGain * highHarmMul * (isCalm ? 0.68 : 1.0),
        output: trialLp,
      }),
    );

    // Subtle high bronze rim shimmer (A3 * 3.18 = 699.6Hz, deeply trimmed in reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.008,
        freqHz: PENTA_A.A3 * 3.18,
        attackSec: 0.005 + atkPad,
        decaySec: 0.21,
        peakGain: 0.016 * effGain * highHarmMul * (isCalm ? 0.62 : 1.0),
        output: trialLp,
      }),
    );
  }

  return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
}

// =============================================================================
// 21. Relic Synergy Resonance / Peak (`buildRelicSynergyVoice`)
// =============================================================================

/** E6 (A4 = 440Hz, perfect fifth above A5 880Hz) for 3-piece Relic Peak bell shimmer. */
const NOTE_E6_HZ = 1318.51;

/**
 * 圣物共鸣 / 极鸣 (Relic Synergy Resonance & Peak):
 * Nocturnal jade/bronze harmonic chime for 2-piece (`resonance`) and 3-piece (`peak`) relic
 * synergy activations, with strictly post-envelope optional `getStaticFilter` routing and atomic
 * zero-leak rollback on any mid-voice throw:
 * - `tier: 2` (共鸣, `~0.42s`): crisp ascending fifth bronze-jade chime (`D5 -> A5`) + subtle
 *   bronze upper sheen + post-envelope filtered lantern shimmer.
 * - `tier: 3` (极鸣, `~0.62s`): fuller 3-voice harmonic bloom (`D5 -> A5 -> E6` bell shimmer +
 *   warm `D4` resonance undertone + bronze overtone + brighter lantern shimmer), strictly bounded
 *   peak `< 0.28 * gainScale`.
 * - `reducedStimulus: true`: softens brightness (`< 0.8x` LP/BP, `< 0.5x` upper shimmer), lowers
 *   peak (`0.55x–0.70x`), and tightens duration cleanly.
 */
export function buildRelicSynergyVoice(
  ctx: AudioContext,
  dest: GainNode,
  noiseBuf: AudioBuffer | null,
  startSec: number,
  opts?: RelicSynergyVoiceOptions,
): StandaloneEventVoiceResult {
  if (!isUsableVoiceCtx(ctx) || !isUsableDest(dest)) {
    return { endTimeSec: 0, sources: [], nodes: [] };
  }
  const t = sanitizeTime(typeof startSec === 'number' ? startSec : 0);
  const tierKind = resolveRelicSynergyTier(readOwnOption<unknown>(opts, 'tier'));
  const isPeakTier = tierKind === 'peak';
  const getStaticFilter = readStaticFilterGetter(opts);
  const acquireDynamicFilter = readAcquireDynamicFilter(opts);

  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);
  const durMul = isCalm ? 0.8 : 1.0;
  const staggerMul = isCalm ? 0.88 : 1.0;
  const safeNoiseBuf = pickUsableBuffer(noiseBuf);

  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  const resources: ProceduralVoiceResources = {
    ctx,
    dest,
    startTimeSec: t,
    whiteNoiseBuffer: safeNoiseBuf,
    pinkNoiseBuffer: safeNoiseBuf,
    rng: () => 0,
    sources,
    nodes,
  };

  try {
    const outputLp = createStaticOutputFilter(
      ctx,
      dest,
      nodes,
      getStaticFilter,
      'lowpass',
      (isPeakTier ? 4400 : 3200) * filterMul,
      isCalm ? (isPeakTier ? 0.8 : 0.78) : isPeakTier ? 0.92 : 0.85,
      t,
      acquireDynamicFilter,
    );

    let maxEnd = t;

    if (isPeakTier) {
      // Warm D4 (293.66Hz) resonance undertone anchoring the 3-piece peak bloom
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'triangle',
          startSec: t,
          freqHz: PENTA_D.D4,
          attackSec: 0.022 + atkPad,
          decaySec: 0.56 * durMul,
          peakGain: 0.068 * effGain,
          output: outputLp,
        }),
      );

      // Bloom voice 1: D5 (587.33Hz)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'triangle',
          startSec: t + 0.004,
          freqHz: PENTA_D.D5,
          attackSec: 0.008 + atkPad,
          decaySec: 0.42 * durMul,
          peakGain: 0.082 * effGain,
          output: outputLp,
        }),
      );

      // Subtle bronze bell overtone on D5 (D5 * 2.14 = 1256.89Hz)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t + 0.008,
          freqHz: PENTA_D.D5 * 2.14,
          attackSec: 0.006 + atkPad,
          decaySec: 0.24 * durMul,
          peakGain: 0.024 * effGain * highHarmMul * (isCalm ? 0.62 : 1.0),
          output: outputLp,
        }),
      );

      // Bloom voice 2: A5 (880Hz) ascending fifth
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t + 0.088 * staggerMul,
          freqHz: PENTA_D.A5,
          attackSec: 0.008 + atkPad,
          decaySec: 0.44 * durMul,
          peakGain: 0.088 * effGain,
          output: outputLp,
        }),
      );

      // Bloom voice 3: E6 (1318.51Hz) crystalline bell shimmer (softened < 0.5x in reducedStimulus)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t + 0.176 * staggerMul,
          freqHz: NOTE_E6_HZ,
          attackSec: 0.01 + atkPad,
          decaySec: 0.42 * durMul,
          peakGain: 0.074 * effGain * highHarmMul * (isCalm ? 0.78 : 1.0),
          output: outputLp,
        }),
      );

      // Filtered lantern shimmer routed strictly post-envelope into static bandpass
      maxEnd = Math.max(
        maxEnd,
        scheduleStandaloneNoiseLayer({
          ctx,
          dest,
          sources,
          nodes,
          getStaticFilter,
          ...(acquireDynamicFilter !== undefined ? { acquireDynamicFilter } : {}),
          buffer: safeNoiseBuf,
          startSec: t + 0.02,
          filterType: 'bandpass',
          freqHz: 3400 * filterMul,
          q: isCalm ? 1.8 : 2.6,
          attackSec: 0.022 + atkPad,
          decaySec: 0.24 * durMul * noiseDurMul,
          peakGain: 0.032 * effGain * noiseGainMul * (isCalm ? 0.78 : 1.0),
        }),
      );
    } else {
      // Tier 2 (共鸣): crisp ascending fifth bronze-jade chime (D5 -> A5, ~0.42s)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'triangle',
          startSec: t,
          freqHz: PENTA_D.D5,
          attackSec: 0.008 + atkPad,
          decaySec: 0.3 * durMul,
          peakGain: 0.092 * effGain,
          output: outputLp,
        }),
      );

      // Subtle bronze upper chime sheen (D5 * 2.14, trimmed < 0.5x in reducedStimulus)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t + 0.004,
          freqHz: PENTA_D.D5 * 2.14,
          attackSec: 0.006 + atkPad,
          decaySec: 0.18 * durMul,
          peakGain: 0.024 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
          output: outputLp,
        }),
      );

      // Ascending fifth crown: A5 (880Hz)
      maxEnd = Math.max(
        maxEnd,
        scheduleToneLayer(resources, {
          type: 'sine',
          startSec: t + 0.088 * staggerMul,
          freqHz: PENTA_D.A5,
          attackSec: 0.008 + atkPad,
          decaySec: 0.31 * durMul,
          peakGain: 0.098 * effGain,
          output: outputLp,
        }),
      );

      // Subtle post-envelope filtered lantern shimmer
      maxEnd = Math.max(
        maxEnd,
        scheduleStandaloneNoiseLayer({
          ctx,
          dest,
          sources,
          nodes,
          getStaticFilter,
          ...(acquireDynamicFilter !== undefined ? { acquireDynamicFilter } : {}),
          buffer: safeNoiseBuf,
          startSec: t + 0.016,
          filterType: 'bandpass',
          freqHz: 2600 * filterMul,
          q: isCalm ? 1.7 : 2.4,
          attackSec: 0.018 + atkPad,
          decaySec: 0.16 * durMul * noiseDurMul,
          peakGain: 0.028 * effGain * noiseGainMul * (isCalm ? 0.8 : 1.0),
        }),
      );
    }

    return {
      endTimeSec: maxEnd + VOICE_END_MARGIN_SEC,
      sources,
      nodes,
    };
  } catch (error) {
    rollbackStandaloneVoice(sources, nodes);
    throw error;
  }
}

// =============================================================================
// 22. Run Relight Ignition (`buildRunRelightVoice`)
// =============================================================================

/**
 * 重燃残灯 (Run Relight Ignition & Amber Lantern Bloom):
 * Tactile nocturnal flint-ignition spark + warm amber lantern bloom (~0.38s), with strictly
 * post-envelope optional `getStaticFilter` routing, graceful `noiseBuf === null` fallback, and
 * atomic zero-leak rollback on any mid-voice throw:
 * - Short filtered flint-ignition noise spark (skipped cleanly when `noiseBuf === null`) +
 *   crisp striker micro-body click (`640 -> 294Hz`).
 * - Warm amber lantern low-mid rise (`D3 146.83Hz -> A3 220Hz`) + soft `D4` (`293.66Hz`) lantern
 *   tone + delicate `D5` lantern glow.
 * - `reducedStimulus: true`: softens transient & peak (`0.55x–0.70x`), lowers LP/BP cutoff, and
 *   shortens tail cleanly.
 */
export function buildRunRelightVoice(
  ctx: AudioContext,
  dest: GainNode,
  noiseBuf: AudioBuffer | null,
  startSec: number,
  opts?: RunRelightVoiceOptions,
): StandaloneEventVoiceResult {
  if (!isUsableVoiceCtx(ctx) || !isUsableDest(dest)) {
    return { endTimeSec: 0, sources: [], nodes: [] };
  }
  const t = sanitizeTime(typeof startSec === 'number' ? startSec : 0);
  const getStaticFilter = readStaticFilterGetter(opts);
  const acquireDynamicFilter = readAcquireDynamicFilter(opts);

  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);
  const durMul = isCalm ? 0.78 : 1.0;
  const staggerMul = isCalm ? 0.88 : 1.0;
  const safeNoiseBuf = pickUsableBuffer(noiseBuf);

  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  const resources: ProceduralVoiceResources = {
    ctx,
    dest,
    startTimeSec: t,
    whiteNoiseBuffer: safeNoiseBuf,
    pinkNoiseBuffer: safeNoiseBuf,
    rng: () => 0,
    sources,
    nodes,
  };

  try {
    const outputLp = createStaticOutputFilter(
      ctx,
      dest,
      nodes,
      getStaticFilter,
      'lowpass',
      2400 * filterMul,
      isCalm ? 0.78 : 0.86,
      t,
      acquireDynamicFilter,
    );

    let maxEnd = t;

    // Tactile flint-ignition noise spark (post-envelope -> static BP; no-ops cleanly when noiseBuf is null)
    maxEnd = Math.max(
      maxEnd,
      scheduleStandaloneNoiseLayer({
        ctx,
        dest,
        sources,
        nodes,
        getStaticFilter,
        ...(acquireDynamicFilter !== undefined ? { acquireDynamicFilter } : {}),
        buffer: safeNoiseBuf,
        startSec: t,
        filterType: 'bandpass',
        freqHz: 2450 * filterMul,
        q: isCalm ? 1.7 : 2.5,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.044 * durMul * noiseDurMul,
        peakGain: 0.068 * effGain * noiseGainMul * (isCalm ? 0.78 : 1.0),
      }),
    );

    // Tactile flint striker micro-body click (preserves ignition attack even when noiseBuf === null)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t,
        freqHz: 640,
        endFreqHz: PENTA_D.D4,
        freqRampSec: 0.026,
        attackSec: 0.002 + atkPad * 0.5,
        decaySec: 0.036 * durMul,
        peakGain: 0.044 * effGain * (isCalm ? 0.82 : 1.0),
        output: outputLp,
      }),
    );

    // Warm amber lantern low-mid rise (D3 146.83Hz -> A3 220Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'triangle',
        startSec: t + 0.016,
        freqHz: PENTA_D.D3,
        endFreqHz: PENTA_D.A3,
        freqRampSec: 0.22 * durMul,
        attackSec: 0.028 + atkPad,
        decaySec: 0.305 * durMul,
        peakGain: 0.088 * effGain,
        output: outputLp,
      }),
    );

    // Soft D4 (293.66Hz) amber lantern bloom tone
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.036 * staggerMul,
        freqHz: PENTA_D.D4,
        attackSec: 0.024 + atkPad,
        decaySec: 0.306 * durMul,
        peakGain: 0.094 * effGain,
        output: outputLp,
      }),
    );

    // Delicate warm lantern octave glow (D5 587.33Hz, deeply trimmed in reducedStimulus)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(resources, {
        type: 'sine',
        startSec: t + 0.048 * staggerMul,
        freqHz: PENTA_D.D5,
        attackSec: 0.026 + atkPad,
        decaySec: 0.24 * durMul,
        peakGain: 0.026 * effGain * highHarmMul * (isCalm ? 0.65 : 1.0),
        output: outputLp,
      }),
    );

    return {
      endTimeSec: maxEnd + VOICE_END_MARGIN_SEC,
      sources,
      nodes,
    };
  } catch (error) {
    rollbackStandaloneVoice(sources, nodes);
    throw error;
  }
}

// =============================================================================
// 23. 5F Finale Encounter Dispersal (`buildEncounterDispersedVoice`)
// =============================================================================

function resolveEncounterDispersedCount(rawCount: unknown): number {
  if (typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0) {
    return Math.max(1, Math.floor(rawCount));
  }
  return 1;
}

/**
 * 余孽散尽 (5F Finale Encounters Dispersed):
 * Serene nocturnal mist-clearing jade-chime release chord (~0.46s normal, shorter in calm mode,
 * instantaneous peak strictly `< 0.24`), using strictly dynamic filters (0 static filters) with
 * optional `acquireDynamicFilter` pool participation and atomic zero-leak rollback on mid-voice
 * throws:
 * - Soft downward-swept breeze noise (`pinkNoiseBuffer` preferred, `whiteNoiseBuffer` fallback,
 *   skipped cleanly when unusable/null).
 * - Warm `D3` (146.83Hz) grounding cushion + descending D-minor pentatonic jade-chime release
 *   (`A4 440Hz -> G4 392Hz -> D4 293.66Hz`) + delicate `D5` (587.33Hz) jade air halo.
 * - `count >= 3`: gently brightens mist-breeze & air halo while keeping peak strictly `< 0.24`.
 * - `reducedStimulus: true`: softens peak (`~0.55x–0.70x`), lowers cutoff (`< 0.8x`), deeply trims
 *   `D5` halo (`< 0.5x`), and shortens total tail duration cleanly.
 */
export function buildEncounterDispersedVoice(
  resources: ProceduralVoiceResources,
  opts?: EncounterDispersedVoiceOptions,
): EventVoiceResult {
  const safeRes = extractSafeVoiceResources(resources);
  if (safeRes === null) {
    return { endTimeSec: 0 };
  }
  resources = safeRes;
  const { ctx, dest, pinkNoiseBuffer, whiteNoiseBuffer } = resources;
  const t = sanitizeTime(resources.startTimeSec);
  const count = resolveEncounterDispersedCount(readOwnOption<unknown>(opts, 'count'));
  const isLargeDispersal = count >= 3;
  const optAcquireDynamicFilter = readAcquireDynamicFilter(opts);
  const effectiveAcquireDynamicFilter =
    optAcquireDynamicFilter ?? readAcquireDynamicFilter(resources);

  const { isCalm, effGain, filterMul, noiseGainMul, noiseDurMul, highHarmMul, atkPad } =
    resolveCalmEnvelopeFromOpts(opts);
  const durMul = isCalm ? 0.8 : 1.0;
  const staggerMul = isCalm ? 0.88 : 1.0;

  const localSources: AudioScheduledSourceNode[] = [];
  const localNodes: AudioNode[] = [];
  const voiceResources: ProceduralVoiceResources = {
    ctx,
    dest,
    startTimeSec: t,
    whiteNoiseBuffer,
    pinkNoiseBuffer,
    rng: resources.rng,
    sources: localSources,
    nodes: localNodes,
    ...(effectiveAcquireDynamicFilter !== undefined
      ? { acquireDynamicFilter: effectiveAcquireDynamicFilter }
      : {}),
  };

  try {
    const lpStartHz = (isLargeDispersal ? 2550 : 2150) * filterMul;
    const lpEndHz = (isLargeDispersal ? 1050 : 880) * filterMul;
    const dispersedLp = createResourceTrackedFilter(
      voiceResources,
      'lowpass',
      lpStartHz,
      isCalm ? 0.76 : isLargeDispersal ? 0.94 : 0.86,
      t,
    );
    expRampParam(dispersedLp.frequency, sanitizeFrequency(lpEndHz, ctx.sampleRate), t + 0.44 * durMul);
    dispersedLp.connect(dest);

    let maxEnd = t;

    // Soft downward-swept mist-clearing breeze (pinkNoiseBuffer preferred, graceful null fallback)
    const breezeBuf = pickUsableBuffer(pinkNoiseBuffer, whiteNoiseBuffer);
    maxEnd = Math.max(
      maxEnd,
      scheduleFilteredNoiseLayer(voiceResources, {
        buffer: breezeBuf,
        startSec: t,
        filterType: 'bandpass',
        bpStartHz: (isLargeDispersal ? 1680 : 1380) * filterMul,
        bpEndHz: (isLargeDispersal ? 460 : 380) * filterMul,
        q: isCalm ? 1.35 : 1.75,
        attackSec: 0.022 + atkPad,
        decaySec: (isLargeDispersal ? 0.24 : 0.21) * durMul * noiseDurMul,
        peakGain: (isLargeDispersal ? 0.04 : 0.03) * effGain * noiseGainMul * (isCalm ? 0.78 : 1.0),
        output: dispersedLp,
      }),
    );

    // Warm D3 (146.83Hz) grounding cushion
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(voiceResources, {
        type: 'sine',
        startSec: t + 0.012,
        freqHz: PENTA_D.D3,
        attackSec: 0.028 + atkPad,
        decaySec: 0.38 * durMul,
        peakGain: 0.048 * effGain,
        output: dispersedLp,
      }),
    );

    // Descending D-minor pentatonic jade-chime release: A4 (440Hz) -> G4 (392Hz) -> D4 (293.66Hz)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(voiceResources, {
        type: 'triangle',
        startSec: t + 0.004,
        freqHz: PENTA_D.A4,
        attackSec: 0.01 + atkPad,
        decaySec: 0.24 * durMul,
        peakGain: 0.068 * effGain,
        output: dispersedLp,
      }),
    );

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(voiceResources, {
        type: 'sine',
        startSec: t + 0.078 * staggerMul,
        freqHz: PENTA_D.G4,
        attackSec: 0.012 + atkPad,
        decaySec: 0.27 * durMul,
        peakGain: 0.072 * effGain,
        output: dispersedLp,
      }),
    );

    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(voiceResources, {
        type: 'triangle',
        startSec: t + 0.156 * staggerMul,
        freqHz: PENTA_D.D4,
        attackSec: 0.016 + atkPad,
        decaySec: 0.274 * durMul,
        peakGain: 0.076 * effGain,
        output: dispersedLp,
      }),
    );

    // Delicate D5 (587.33Hz) jade air halo (slightly brighter on count >= 3, deeply trimmed in calm)
    maxEnd = Math.max(
      maxEnd,
      scheduleToneLayer(voiceResources, {
        type: 'sine',
        startSec: t + 0.008,
        freqHz: PENTA_D.D5,
        attackSec: 0.014 + atkPad,
        decaySec: (isLargeDispersal ? 0.25 : 0.2) * durMul,
        peakGain:
          (isLargeDispersal ? 0.03 : 0.02) * effGain * highHarmMul * (isCalm ? 0.62 : 1.0),
        output: dispersedLp,
      }),
    );

    for (let i = 0; i < localSources.length; i += 1) {
      const src = localSources[i];
      if (src !== undefined) {
        resources.sources.push(src);
      }
    }
    for (let i = 0; i < localNodes.length; i += 1) {
      const node = localNodes[i];
      if (node !== undefined) {
        resources.nodes.push(node);
      }
    }

    return { endTimeSec: maxEnd + VOICE_END_MARGIN_SEC };
  } catch (error) {
    rollbackStandaloneVoice(localSources, localNodes);
    throw error;
  }
}
