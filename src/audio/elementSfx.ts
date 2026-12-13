/**
 * Elemental procedural combat audio synthesis & burst concurrency rate-limiter
 * for Nightcodex (夜谱 · 表现组).
 *
 * Sonic direction:
 * - 100% procedural WebAudio API synthesis; zero external assets.
 * - Nocturnal Eastern acoustic craft: filtered noise transients, sine/triangle
 *   tonal bodies, inharmonic bronze/steel overtones, and D-minor pentatonic
 *   harmonic bloom — zero unfiltered harsh square/sawtooth buzz.
 * - Strictly positive finite frequencies, Q values, and exponential ramp floors.
 * - Every created node is registered immediately into `sources`/`nodes` for
 *   leak-free `onended` cleanup, mid-voice error rollback, and `dispose()` teardown.
 */

import type { ElementId } from '../render/palette';

export type CombatAudioTier = 'light' | 'heavy' | 'ultimate';
export type CombatAudioRelation = 'advantage' | 'neutral' | 'disadvantage';
export type CombatBurstPriority = 'normal' | 'high';

export interface ElementalCombatSfxParams {
  readonly element: ElementId;
  readonly tier?: CombatAudioTier;
  readonly relation?: CombatAudioRelation;
  readonly isCrit?: boolean;
  readonly delaySec?: number;
  /** True when an unbroken defender shield absorbed part or all of the hit. */
  readonly shieldAbsorbed?: boolean;
  /** True when a shield-piercing skill bypassed an active defender shield. */
  readonly piercesShield?: boolean;
  /** 0-based hit index in a multi-hit skill cast. */
  readonly multiHitIndex?: number;
  /** Total hits in this cast; multi-hit cadence activates when `> 1`. */
  readonly multiHitTotal?: number;
  /** True when part of a multi-target AoE sweep. */
  readonly isAoe?: boolean;
}

export interface CombatBurstLimiterConfig {
  readonly windowSec: number;
  readonly maxSameElementInWindow: number;
  readonly maxTotalCombatInWindow: number;
}

export interface CombatBurstAcquisition {
  readonly allowed: boolean;
  readonly gainScale: number;
  readonly pitchDetuneRatio: number;
}

export interface ProceduralVoiceResources {
  readonly ctx: AudioContext;
  readonly dest: GainNode;
  readonly startTimeSec: number;
  readonly whiteNoiseBuffer: AudioBuffer | null;
  readonly pinkNoiseBuffer: AudioBuffer | null;
  readonly rng: () => number;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
}

export interface ElementalCombatVoiceInput extends ProceduralVoiceResources {
  readonly params: ElementalCombatSfxParams;
  readonly gainScale?: number;
  readonly pitchDetuneRatio?: number;
  readonly reducedStimulus?: boolean;
}

export interface LevelUpVoiceOptions {
  readonly gainScale?: number;
  readonly detuneRatio?: number;
  readonly reducedStimulus?: boolean;
}

export type LevelUpVoiceInput = ProceduralVoiceResources;

export const DEFAULT_COMBAT_BURST_LIMITER_CONFIG: CombatBurstLimiterConfig = Object.freeze({
  windowSec: 0.085,
  maxSameElementInWindow: 2,
  maxTotalCombatInWindow: 4,
});

/** Safe positive gain floor for WebAudio exponential ramps (-80 dB). */
const MIN_EXP_GAIN = 0.0001;

/** Minimum usable noise buffer duration (1ms attack + 2ms decay floor). */
const MIN_NOISE_BUFFER_SEC = 0.003;
const MIN_NOISE_ATTACK_SEC = 0.001;
const MIN_NOISE_DECAY_SEC = 0.002;

/** Clock regression tolerance before resetting the burst window (seconds). */
const CLOCK_RESET_TOLERANCE_SEC = 0.5;

/** Floating-point boundary epsilon for window expiration checks (seconds). */
const WINDOW_EPSILON_SEC = 1e-6;

/** Smooth concurrent gain-ducking clamp bounds. */
const MIN_BURST_GAIN_SCALE = 0.45;
const MIN_HIGH_BURST_GAIN_SCALE = 0.28;
const MAX_BURST_GAIN_SCALE = 1.0;

/** Coordination window for high-energy combat accents (shield-break / unit-defeat) overlapping elemental voices. */
const ACCENT_COORDINATION_WINDOW_SEC = 0.18;

/**
 * Deterministic alternating micro-detune ratios for overlapping burst voices.
 * Index 0 is exact unity (1.0) so uncontended single hits preserve 100% pure canonical pitch,
 * while overlapping voices alternate gentle ±1.4% / ±2.1% detune to break phase-locking.
 */
const BURST_PITCH_DETUNE_RATIOS: readonly number[] = Object.freeze([
  1.0,
  1.014,
  0.986,
  1.021,
  0.979,
]);
const MIN_PITCH_DETUNE_RATIO = 0.95;
const MAX_PITCH_DETUNE_RATIO = 1.05;
/** Bounded micro-detune blending for concurrent multi-hit AoE waves (preserves ascending wave bands). */
const AOE_MULTIHIT_MICRO_DETUNE_SCALE = 0.35;
const AOE_MULTIHIT_MICRO_DETUNE_CAP = 0.007;

/** Local D-minor pentatonic frequencies (equal-temperament A4 = 440Hz). */
const PENTA_D_HZ = Object.freeze({
  D3: 146.83,
  G3: 196.0,
  D4: 293.66,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  D5: 587.33,
});

/** Element-tailored D-minor pentatonic harmonic bloom note for `ultimate` / `advantage`. */
const ELEMENT_BLOOM_HZ: Readonly<Record<ElementId, number>> = Object.freeze({
  metal: PENTA_D_HZ.D5,
  wood: PENTA_D_HZ.A4,
  water: PENTA_D_HZ.C5,
  fire: PENTA_D_HZ.G4,
  earth: PENTA_D_HZ.D4,
});

/** Crystalline bronze crit overtone ratio (A4 440Hz × 2.76 = 1214.40Hz). */
const CRIT_BRONZE_OVERTONE_RATIO = 2.76;

/** Valid WuXing elements supported by procedural combat synthesis. */
const VALID_ELEMENTS: ReadonlySet<string> = new Set<ElementId>([
  'metal',
  'wood',
  'water',
  'fire',
  'earth',
]);

/** Runtime type guard for `ElementId` (protects JS/untyped callers from invalid strings). */
export function isValidElementId(value: unknown): value is ElementId {
  return typeof value === 'string' && VALID_ELEMENTS.has(value);
}

/**
 * Base element peak budgets (core parallel layers of each element sum cleanly to `<= 1.00 × basePeak`).
 * Combined with optional pentatonic bloom and crit accents, true summed voice peaks match the dynamic
 * targets (~0.08, ~0.115, ~0.155, ~0.195, ~0.23, max ~0.296) while staying strictly below hero accents (0.34–0.40).
 */
const NON_CRIT_BASE_PEAK_TABLE: Readonly<
  Record<CombatAudioRelation, Readonly<Record<CombatAudioTier, number>>>
> = Object.freeze({
  disadvantage: Object.freeze({ light: 0.082, heavy: 0.114, ultimate: 0.146 }),
  neutral: Object.freeze({ light: 0.118, heavy: 0.158, ultimate: 0.192 }),
  advantage: Object.freeze({ light: 0.182, heavy: 0.19, ultimate: 0.198 }),
});

/** Crit base element peak budgets (paired with crystalline bronze crit accent budget). */
const CRIT_BASE_PEAK_TABLE: Readonly<
  Record<CombatAudioRelation, Readonly<Record<CombatAudioTier, number>>>
> = Object.freeze({
  disadvantage: Object.freeze({ light: 0.154, heavy: 0.168, ultimate: 0.18 }),
  neutral: Object.freeze({ light: 0.194, heavy: 0.197, ultimate: 0.2 }),
  advantage: Object.freeze({ light: 0.197, heavy: 0.2, ultimate: 0.203 }),
});

/** Pentatonic harmonic bloom additive envelope budget for `ultimate` / `advantage` sustain tail. */
function resolveBloomPeakBudget(tier: CombatAudioTier, relation: CombatAudioRelation): number {
  if (tier !== 'ultimate' && relation !== 'advantage') {
    return 0;
  }
  if (relation === 'disadvantage') {
    return 0.02;
  }
  if (tier === 'ultimate') {
    return relation === 'advantage' ? 0.022 : 0.021;
  }
  return tier === 'heavy' ? 0.02 : 0.018;
}

/** Crystalline bronze crit overtone + snap additive peak budget for `isCrit` hits. */
function resolveCritPeakBudget(relation: CombatAudioRelation, isCrit: boolean): number {
  if (!isCrit) {
    return 0;
  }
  if (relation === 'disadvantage') {
    return 0.036;
  }
  if (relation === 'neutral') {
    return 0.038;
  }
  return 0.04;
}

function sanitizeTier(tier: CombatAudioTier | undefined): CombatAudioTier {
  if (tier === 'heavy' || tier === 'ultimate' || tier === 'light') {
    return tier;
  }
  return 'light';
}

function sanitizeRelation(relation: CombatAudioRelation | undefined): CombatAudioRelation {
  if (relation === 'advantage' || relation === 'disadvantage' || relation === 'neutral') {
    return relation;
  }
  return 'neutral';
}

const TIER_DECAY_MULTIPLIER: Readonly<Record<CombatAudioTier, number>> = Object.freeze({
  light: 1.0,
  heavy: 1.22,
  ultimate: 1.48,
});

interface RelationAudioModifier {
  readonly cutoffMul: number;
  readonly decayMul: number;
  readonly bodyScale: number;
  readonly postOnsetLpDampMul: number;
}

/**
 * Relation-specific acoustic shaping.
 * Resisted (`disadvantage`) hits keep the canonical 0.72x onset LP cutoff while adding deeper
 * post-onset lowpass damping and rebalancing body energy into a blunt damped stone-deflect tap.
 */
const RELATION_MODIFIERS: Readonly<Record<CombatAudioRelation, RelationAudioModifier>> =
  Object.freeze({
    disadvantage: Object.freeze({
      cutoffMul: 0.72,
      decayMul: 0.75,
      bodyScale: 0.8,
      postOnsetLpDampMul: 0.55,
    }),
    neutral: Object.freeze({
      cutoffMul: 1.0,
      decayMul: 1.0,
      bodyScale: 1.0,
      postOnsetLpDampMul: 1.0,
    }),
    advantage: Object.freeze({
      cutoffMul: 1.0,
      decayMul: 1.0,
      bodyScale: 1.0,
      postOnsetLpDampMul: 1.0,
    }),
  });

interface BurstEntry {
  readonly element: ElementId;
  readonly scheduledSec: number;
  readonly requestedSec: number;
  readonly priority: CombatBurstPriority;
}

/**
 * Pure, deterministic concurrency limiter for rapid elemental combat audio bursts.
 * Prevents muddying and clipping during AoE / multi-hit chains while prioritizing
 * crits, ultimates, and elemental advantages over routine hits.
 */
export class CombatBurstLimiter {
  public readonly windowSec: number;
  public readonly maxSameElementInWindow: number;
  public readonly maxTotalCombatInWindow: number;

  private readonly entries: BurstEntry[] = [];
  private readonly accentEntries: number[] = [];
  private lastSeenSec: number | null = null;

  constructor(config?: Partial<CombatBurstLimiterConfig>) {
    const rawWindow = config?.windowSec;
    this.windowSec =
      rawWindow !== undefined && Number.isFinite(rawWindow) && rawWindow > 0
        ? rawWindow
        : DEFAULT_COMBAT_BURST_LIMITER_CONFIG.windowSec;

    const rawSame = config?.maxSameElementInWindow;
    this.maxSameElementInWindow =
      rawSame !== undefined && Number.isFinite(rawSame) && rawSame >= 1
        ? Math.floor(rawSame)
        : DEFAULT_COMBAT_BURST_LIMITER_CONFIG.maxSameElementInWindow;

    const rawTotal = config?.maxTotalCombatInWindow;
    this.maxTotalCombatInWindow =
      rawTotal !== undefined && Number.isFinite(rawTotal) && rawTotal >= 1
        ? Math.floor(rawTotal)
        : DEFAULT_COMBAT_BURST_LIMITER_CONFIG.maxTotalCombatInWindow;
  }

  private syncClockAndPrune(safeSec: number, clockSec: number): number {
    const pruneRefSec = Math.min(safeSec, clockSec);
    const accentWindowSec = Math.max(this.windowSec, ACCENT_COORDINATION_WINDOW_SEC);

    // Resilient to AudioContext clock resets or restarts
    if (this.lastSeenSec !== null && clockSec < this.lastSeenSec - CLOCK_RESET_TOLERANCE_SEC) {
      this.entries.length = 0;
      this.accentEntries.length = 0;
      this.lastSeenSec = clockSec;
    } else {
      this.lastSeenSec =
        this.lastSeenSec === null ? clockSec : Math.max(this.lastSeenSec, clockSec);
    }

    // Prune elemental entries older than accentWindowSec (>= windowSec) relative to pruneRefSec so accent coordination sees the full 180ms window
    let writeIdx = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry === undefined) {
        continue;
      }
      const latestEntrySec = Math.max(entry.scheduledSec, entry.requestedSec);
      if (pruneRefSec - latestEntrySec + WINDOW_EPSILON_SEC < accentWindowSec) {
        this.entries[writeIdx] = entry;
        writeIdx += 1;
      }
    }
    this.entries.length = writeIdx;

    // Prune coordinated combat accent timestamps outside accentWindowSec
    let accentWriteIdx = 0;
    for (let i = 0; i < this.accentEntries.length; i++) {
      const ts = this.accentEntries[i];
      if (ts === undefined) {
        continue;
      }
      if (pruneRefSec - ts + WINDOW_EPSILON_SEC < accentWindowSec) {
        this.accentEntries[accentWriteIdx] = ts;
        accentWriteIdx += 1;
      }
    }
    this.accentEntries.length = accentWriteIdx;

    return accentWindowSec;
  }

  public tryAcquire(
    element: ElementId,
    scheduledSec: number,
    priority: CombatBurstPriority,
    baseClockSec?: number,
    requestedSec?: number,
  ): CombatBurstAcquisition {
    const safeSec = sanitizeTime(scheduledSec);
    const safeReqSec = requestedSec !== undefined ? sanitizeTime(requestedSec) : safeSec;
    const clockSec = baseClockSec !== undefined ? sanitizeTime(baseClockSec) : safeSec;
    const accentWindowSec = this.syncClockAndPrune(Math.min(safeSec, safeReqSec), clockSec);

    // Count prior elemental voices active within `windowSec` of either post-stagger playback onset
    // (`safeSec`) or same-burst requested beat (`safeReqSec`) so micro-staggered bursts cannot slide
    // past the per-window cap while follow-up waves still see post-stagger voices accurately.
    let concurrentTotal = 0;
    let concurrentSameElement = 0;
    let concurrentHigh = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry === undefined) {
        continue;
      }
      const deltaSec = Math.min(
        Math.abs(safeSec - entry.scheduledSec),
        Math.abs(safeReqSec - entry.requestedSec),
      );
      if (deltaSec + WINDOW_EPSILON_SEC < this.windowSec) {
        concurrentTotal += 1;
        if (entry.element === element) {
          concurrentSameElement += 1;
        }
        if (entry.priority === 'high') {
          concurrentHigh += 1;
        }
      }
    }

    // Count active high-energy playCue combat accents overlapping either post-stagger playback
    // onset (`safeSec`) or pre-stagger requested beat (`safeReqSec`)
    let concurrentAccents = 0;
    for (let i = 0; i < this.accentEntries.length; i++) {
      const ts = this.accentEntries[i];
      if (
        ts !== undefined &&
        Math.min(Math.abs(safeSec - ts), Math.abs(safeReqSec - ts)) + WINDOW_EPSILON_SEC <
          accentWindowSec
      ) {
        concurrentAccents += 1;
      }
    }

    if (priority === 'high') {
      if (
        concurrentSameElement >= this.maxSameElementInWindow + 1 ||
        concurrentTotal >= this.maxTotalCombatInWindow + 1
      ) {
        return { allowed: false, gainScale: 0, pitchDetuneRatio: 1.0 };
      }
    } else {
      if (
        concurrentSameElement >= this.maxSameElementInWindow ||
        concurrentTotal >= this.maxTotalCombatInWindow
      ) {
        return { allowed: false, gainScale: 0, pitchDetuneRatio: 1.0 };
      }
    }

    const effectiveOverlap = concurrentTotal + Math.max(0, concurrentSameElement - 1) * 0.5;
    // Apply concurrent high-priority burst pressure to follow-up normal voices too so routine hits
    // never invert above concurrent crits/ultimates or overload the master bus while pure-normal windows stay unchanged.
    const extraHighPressure =
      priority === 'high' || concurrentHigh > 0
        ? concurrentHigh * 1.65 + (concurrentSameElement > 0 ? 0.55 : 0)
        : 0;
    const accentPressure = concurrentAccents * 1.45;
    const totalPressure = effectiveOverlap * 0.75 + extraHighPressure + accentPressure;
    const minScale =
      extraHighPressure > 0 || accentPressure > 0
        ? MIN_HIGH_BURST_GAIN_SCALE
        : MIN_BURST_GAIN_SCALE;
    const rawScale = 1 / Math.sqrt(1 + totalPressure);
    const gainScale = Math.max(minScale, Math.min(MAX_BURST_GAIN_SCALE, rawScale));
    const pitchDetuneRatio = resolveBurstPitchDetune(concurrentTotal);

    this.entries.push({ element, scheduledSec: safeSec, requestedSec: safeReqSec, priority });

    // Hard memory safety bound while comfortably holding a full 0.85s multi-wave AoE schedule
    const maxRetained = Math.max(64, (this.maxTotalCombatInWindow + 2) * 16);
    if (this.entries.length > maxRetained) {
      this.entries.splice(0, this.entries.length - maxRetained);
    }

    return { allowed: true, gainScale, pitchDetuneRatio };
  }

  /**
   * Computes smooth headroom gain scaling for a high-energy `playCue` combat accent
   * (`hit-heavy`, `hit-crit`, `shield-break`, `unit-defeat`) relative to active elemental
   * voices and sibling combat accents in the shared burst window.
   * Returns exact `1.0` when completely uncontended.
   */
  public getAccentGainScale(scheduledSec: number, baseClockSec?: number): number {
    const safeSec = sanitizeTime(scheduledSec);
    const clockSec = baseClockSec !== undefined ? sanitizeTime(baseClockSec) : safeSec;
    const accentWindowSec = this.syncClockAndPrune(safeSec, clockSec);

    let activeCount = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (
        entry !== undefined &&
        Math.min(Math.abs(safeSec - entry.scheduledSec), Math.abs(safeSec - entry.requestedSec)) +
          WINDOW_EPSILON_SEC <
          accentWindowSec
      ) {
        activeCount += 1;
      }
    }
    for (let i = 0; i < this.accentEntries.length; i++) {
      const ts = this.accentEntries[i];
      if (ts !== undefined && Math.abs(safeSec - ts) + WINDOW_EPSILON_SEC < accentWindowSec) {
        activeCount += 1;
      }
    }

    if (activeCount <= 0) {
      return 1.0;
    }
    const rawScale = 1 / Math.sqrt(1 + activeCount * 1.65);
    return Math.max(MIN_HIGH_BURST_GAIN_SCALE, Math.min(MAX_BURST_GAIN_SCALE, rawScale));
  }

  /**
   * Registers a successfully scheduled high-energy `playCue` combat accent in the shared
   * burst budget so subsequent same-beat elemental voices and accents attenuate cleanly.
   */
  public recordAccent(scheduledSec: number, baseClockSec?: number): void {
    const safeSec = sanitizeTime(scheduledSec);
    const clockSec = baseClockSec !== undefined ? sanitizeTime(baseClockSec) : safeSec;
    this.syncClockAndPrune(safeSec, clockSec);
    this.accentEntries.push(safeSec);
    if (this.accentEntries.length > 128) {
      this.accentEntries.splice(0, this.accentEntries.length - 128);
    }
  }

  /**
   * Removes the most recent matching acquisition entry if downstream synthesis fails
   * mid-voice, preventing transient WebAudio errors from consuming burst quota.
   */
  public rollbackLast(element: ElementId, scheduledSec: number): void {
    const safeSec = sanitizeTime(scheduledSec);
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (
        entry !== undefined &&
        entry.element === element &&
        Math.abs(entry.scheduledSec - safeSec) <= 1e-9
      ) {
        this.entries.splice(i, 1);
        return;
      }
    }
  }

  public pruneAfter(cutoffSec: number): void {
    if (
      typeof cutoffSec !== 'number' ||
      Number.isNaN(cutoffSec) ||
      cutoffSec === Number.POSITIVE_INFINITY
    ) {
      return;
    }
    if (cutoffSec < 0) {
      this.entries.length = 0;
      this.accentEntries.length = 0;
      this.lastSeenSec = null;
      return;
    }
    const keepCutoffSec = cutoffSec + WINDOW_EPSILON_SEC;
    let maxRemainingSec: number | null = null;

    let entryWrite = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry !== undefined && entry.scheduledSec <= keepCutoffSec) {
        this.entries[entryWrite] = entry;
        entryWrite += 1;
        if (maxRemainingSec === null || entry.scheduledSec > maxRemainingSec) {
          maxRemainingSec = entry.scheduledSec;
        }
      }
    }
    this.entries.length = entryWrite;

    let accentWrite = 0;
    for (let i = 0; i < this.accentEntries.length; i++) {
      const ts = this.accentEntries[i];
      if (ts !== undefined && ts <= keepCutoffSec) {
        this.accentEntries[accentWrite] = ts;
        accentWrite += 1;
        if (maxRemainingSec === null || ts > maxRemainingSec) {
          maxRemainingSec = ts;
        }
      }
    }
    this.accentEntries.length = accentWrite;

    if (this.lastSeenSec !== null && this.lastSeenSec > keepCutoffSec) {
      this.lastSeenSec = maxRemainingSec;
    }
  }

  public reset(): void {
    this.entries.length = 0;
    this.accentEntries.length = 0;
    this.lastSeenSec = null;
  }
}

export function resolveCombatPriority(params: ElementalCombatSfxParams): CombatBurstPriority {
  const tier = sanitizeTier(params.tier);
  const relation = sanitizeRelation(params.relation);
  if (params.isCrit === true || tier === 'ultimate' || relation === 'advantage') {
    return 'high';
  }
  return 'normal';
}

// =============================================================================
// Internal Safe AudioParam & Node Scheduling Helpers
// =============================================================================

function sanitizeTime(timeSec: number): number {
  return Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
}

function sanitizeFrequency(hz: number, sampleRate: number): number {
  const nyquistCap =
    Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.min(18000, sampleRate * 0.45)
      : 18000;
  const finiteHz = Number.isFinite(hz) && hz > 0 ? hz : 440;
  const clamped = Math.min(nyquistCap, Math.max(20, finiteHz));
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

function resolveBurstPitchDetune(concurrentTotal: number): number {
  if (concurrentTotal <= 0) {
    return 1.0;
  }
  const nonUnityCount = BURST_PITCH_DETUNE_RATIOS.length - 1;
  const idx = 1 + ((concurrentTotal - 1) % nonUnityCount);
  return BURST_PITCH_DETUNE_RATIOS[idx] ?? 1.014;
}

function sanitizePitchDetuneRatio(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
    return 1.0;
  }
  return Math.max(MIN_PITCH_DETUNE_RATIO, Math.min(MAX_PITCH_DETUNE_RATIO, ratio));
}

function detuneFreq(hz: number, pitchDetuneRatio: number, sampleRate: number): number {
  return sanitizeFrequency(pitchDetuneRatio === 1.0 ? hz : hz * pitchDetuneRatio, sampleRate);
}

function safeUnitRandom(rng: () => number): number {
  const value = rng();
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 0.999999;
  }
  return value;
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

function createTrackedOscillator(
  ctx: AudioContext,
  sources: AudioScheduledSourceNode[],
  type: OscillatorType,
): OscillatorNode {
  const osc = ctx.createOscillator();
  sources.push(osc);
  osc.type = type;
  return osc;
}

function createTrackedFilter(
  ctx: AudioContext,
  nodes: AudioNode[],
  type: BiquadFilterType,
  frequencyHz: number,
  q: number,
  t: number,
): BiquadFilterNode {
  const filter = ctx.createBiquadFilter();
  nodes.push(filter);
  filter.type = type;
  const safeHz = sanitizeFrequency(frequencyHz, ctx.sampleRate);
  filter.frequency.value = safeHz;
  setParamValue(filter.frequency, safeHz, t);
  filter.Q.value = sanitizeQ(q);
  return filter;
}

function createTrackedEnvelopeGain(
  ctx: AudioContext,
  nodes: AudioNode[],
  tStart: number,
  attackSec: number,
  decaySec: number,
  peakGain: number,
  minDecaySec = 0.008,
): { readonly gainNode: GainNode; readonly endTime: number } {
  const gainNode = ctx.createGain();
  nodes.push(gainNode);
  const safeAtk = Math.max(0.001, Number.isFinite(attackSec) ? attackSec : 0.003);
  const safeDec = Math.max(minDecaySec, Number.isFinite(decaySec) ? decaySec : 0.05);
  const safePeak = Math.max(MIN_EXP_GAIN * 2, Number.isFinite(peakGain) ? peakGain : MIN_EXP_GAIN * 2);
  const peakTime = tStart + safeAtk;
  const endTime = peakTime + safeDec;

  // Initialize intrinsic gain to -80 dB so delayed sub-layers can never leak a pre-start unity click
  gainNode.gain.value = MIN_EXP_GAIN;
  setParamValue(gainNode.gain, MIN_EXP_GAIN, tStart);
  linearRampParam(gainNode.gain, safePeak, peakTime);
  expRampParam(gainNode.gain, MIN_EXP_GAIN, endTime);

  return { gainNode, endTime };
}

function clampNoiseTiming(
  rawAtk: number,
  rawDec: number,
  sourceDur: number,
): { readonly safeAtk: number; readonly safeDec: number; readonly envDur: number } {
  const clampedAtk = Math.max(MIN_NOISE_ATTACK_SEC, Number.isFinite(rawAtk) ? rawAtk : 0.002);
  const clampedDec = Math.max(MIN_NOISE_DECAY_SEC, Number.isFinite(rawDec) ? rawDec : 0.01);
  const safeDur = Math.max(
    MIN_NOISE_BUFFER_SEC,
    Number.isFinite(sourceDur) ? sourceDur : MIN_NOISE_BUFFER_SEC,
  );
  if (clampedAtk + clampedDec <= safeDur) {
    return { safeAtk: clampedAtk, safeDec: clampedDec, envDur: clampedAtk + clampedDec };
  }
  const safeAtk = Math.min(
    clampedAtk,
    Math.max(MIN_NOISE_ATTACK_SEC, Math.min(safeDur - MIN_NOISE_DECAY_SEC, safeDur * 0.35)),
  );
  const safeDec = Math.max(MIN_NOISE_DECAY_SEC, Math.min(clampedDec, safeDur - safeAtk));
  return { safeAtk, safeDec, envDur: safeAtk + safeDec };
}

function createBoundedNoiseSource(
  ctx: AudioContext,
  sources: AudioScheduledSourceNode[],
  buffer: AudioBuffer,
  desiredDurationSec: number,
  rng: () => number,
): { readonly source: AudioBufferSourceNode; readonly offset: number; readonly duration: number } {
  const source = ctx.createBufferSource();
  sources.push(source);
  source.buffer = buffer;

  const bufDur = Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : 0.01;
  const clampedDesired = Math.max(0.004, Number.isFinite(desiredDurationSec) ? desiredDurationSec : 0.02);
  const duration = Math.min(clampedDesired, bufDur);
  const maxOffset = Math.max(0, bufDur - duration - 0.01);
  const rawOffset = maxOffset > 0 ? safeUnitRandom(rng) * maxOffset : 0;
  const offset = Math.max(0, Math.min(rawOffset, Math.max(0, bufDur - duration)));

  return { source, offset, duration };
}

function hasUsableBuffer(buffer: AudioBuffer | null | undefined): buffer is AudioBuffer {
  return (
    buffer != null &&
    Number.isFinite(buffer.duration) &&
    buffer.duration >= MIN_NOISE_BUFFER_SEC &&
    Number.isFinite(buffer.length) &&
    buffer.length > 0
  );
}

// =============================================================================
// 5-Element Procedural Combat Voice Builders
// =============================================================================

interface ElementBuildContext {
  readonly ctx: AudioContext;
  readonly dest: GainNode;
  readonly t: number;
  readonly tier: CombatAudioTier;
  readonly relation: CombatAudioRelation;
  readonly isCrit: boolean;
  readonly effectiveBasePeak: number;
  readonly effectiveBloomPeak: number;
  readonly effectiveCritPeak: number;
  readonly cutoffMul: number;
  readonly decayMul: number;
  readonly tierDecayMul: number;
  readonly postOnsetLpDampMul: number;
  readonly reducedStimulus: boolean;
  readonly pitchDetuneRatio: number;
  readonly whiteNoiseBuffer: AudioBuffer | null;
  readonly pinkNoiseBuffer: AudioBuffer | null;
  readonly rng: () => number;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
}

/**
 * 金 (`metal`) — 锋刃金鸣 (Blade Draw + Inharmonic Steel Ring):
 * - White-noise HP + narrow BP metallic scrape (3200Hz → 4800Hz, Q=3.5, 45ms)
 * - Twin inharmonic bright sine blade partials (D5 587.33Hz + 2.42x = 1421.3Hz;
 *   `ultimate`/`isCrit` adds 3.71x = 2179Hz shimmer)
 * - Capped cleanly through a 5400Hz lowpass (zero ear-piercing harshness).
 */
function buildMetalVoice(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveBasePeak, cutoffMul, decayMul, tierDecayMul, sources, nodes } = b;
  const hasShimmer = b.tier === 'ultimate' || b.isCrit;
  // Core layer weights sum strictly <= 1.00× basePeak while holding primary partial fixed at 0.49
  const scrapeWeight = hasShimmer ? 0.22 : 0.23;
  const fundWeight = 0.49;
  const overWeight = hasShimmer ? 0.22 : 0.23;
  const shimmerWeight = 0.07;
  const transientAtk = hasShimmer ? 0.003 : 0.002;

  const masterLpStartHz = Math.min(5400, 5400 * cutoffMul);
  const masterLp = createTrackedFilter(ctx, nodes, 'lowpass', masterLpStartHz, 0.85, t);
  if (b.postOnsetLpDampMul < 1.0) {
    expRampParam(
      masterLp.frequency,
      sanitizeFrequency(masterLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
      t + 0.055,
    );
  }
  masterLp.connect(dest);

  if (hasUsableBuffer(b.whiteNoiseBuffer)) {
    const scrapeDur = 0.045 * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.whiteNoiseBuffer,
      scrapeDur + 0.01,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(transientAtk, scrapeDur, duration);

    const scrapeHp = createTrackedFilter(ctx, nodes, 'highpass', 2200 * cutoffMul, 0.9, t);
    const scrapeBp = createTrackedFilter(ctx, nodes, 'bandpass', 3200 * cutoffMul, 3.5, t);
    expRampParam(
      scrapeBp.frequency,
      sanitizeFrequency(4800 * cutoffMul, ctx.sampleRate),
      t + Math.min(scrapeDur, envDur),
    );

    const { gainNode: scrapeGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      effectiveBasePeak * scrapeWeight,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(scrapeHp);
    scrapeHp.connect(scrapeBp);
    scrapeBp.connect(scrapeGain);
    scrapeGain.connect(masterLp);
    source.start(t, offset, duration);
  }

  // Primary steel blade fundamental (D5 587.33Hz)
  const bladeFund = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(bladeFund.frequency, detuneFreq(PENTA_D_HZ.D5, b.pitchDetuneRatio, ctx.sampleRate), t);
  const { gainNode: fundGain, endTime: fundEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.003,
    0.165 * tierDecayMul * decayMul,
    effectiveBasePeak * fundWeight,
  );
  bladeFund.connect(fundGain);
  fundGain.connect(masterLp);
  bladeFund.start(t);
  bladeFund.stop(fundEnd + 0.006);

  // Inharmonic 2.42x steel overtone (~1421.3Hz)
  const bladeOver = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(
    bladeOver.frequency,
    detuneFreq(PENTA_D_HZ.D5 * 2.42, b.pitchDetuneRatio, ctx.sampleRate),
    t,
  );
  const { gainNode: overGain, endTime: overEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    transientAtk,
    0.135 * tierDecayMul * decayMul,
    effectiveBasePeak * overWeight,
  );
  bladeOver.connect(overGain);
  overGain.connect(masterLp);
  bladeOver.start(t);
  bladeOver.stop(overEnd + 0.006);

  // `ultimate` or `isCrit` adds crystalline 3.71x (~2179Hz) blade shimmer
  if (hasShimmer) {
    const shimmer = createTrackedOscillator(ctx, sources, 'sine');
    setParamValue(
      shimmer.frequency,
      detuneFreq(PENTA_D_HZ.D5 * 3.71, b.pitchDetuneRatio, ctx.sampleRate),
      t,
    );
    const { gainNode: shimmerGain, endTime: shimmerEnd } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t + 0.004,
      0.003,
      0.19 * (b.tier === 'ultimate' ? 1.2 : 1.0) * decayMul,
      effectiveBasePeak * shimmerWeight,
    );
    shimmer.connect(shimmerGain);
    shimmerGain.connect(masterLp);
    shimmer.start(t + 0.004);
    shimmer.stop(shimmerEnd + 0.006);
  }
}

/**
 * 木 (`wood`) — 惊竹荆鞭 (Hollow Bamboo Whip + Dry Wood Knock):
 * - Rapid upward-then-downward pink-noise bamboo whip swoosh (BP 520Hz → 1650Hz → 720Hz, Q=2.6, 85ms)
 * - Dual hollow woody triangle/sine marimba knocks (G3 196Hz → D3 146.83Hz & resonant D4 293.66Hz 55ms)
 * - Warm wood lowpass cap at 1600Hz.
 */
function buildWoodVoice(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveBasePeak, cutoffMul, decayMul, tierDecayMul, sources, nodes } = b;

  const woodLpStartHz = 1600 * cutoffMul;
  const woodLp = createTrackedFilter(ctx, nodes, 'lowpass', woodLpStartHz, 0.9, t);
  if (b.postOnsetLpDampMul < 1.0) {
    expRampParam(
      woodLp.frequency,
      sanitizeFrequency(woodLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
      t + 0.05,
    );
  }
  woodLp.connect(dest);

  if (hasUsableBuffer(b.pinkNoiseBuffer)) {
    const whipDur = 0.085 * tierDecayMul * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.pinkNoiseBuffer,
      whipDur + 0.015,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(0.01, whipDur, duration);
    const whipSweepDur = Math.min(whipDur, envDur);

    const whipBp = createTrackedFilter(ctx, nodes, 'bandpass', 520 * cutoffMul, 2.6, t);
    expRampParam(
      whipBp.frequency,
      sanitizeFrequency(1650 * cutoffMul, ctx.sampleRate),
      t + whipSweepDur * 0.58,
    );
    expRampParam(
      whipBp.frequency,
      sanitizeFrequency(720 * cutoffMul, ctx.sampleRate),
      t + whipSweepDur,
    );

    const { gainNode: whipGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      effectiveBasePeak * 0.26,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(whipBp);
    whipBp.connect(whipGain);
    whipGain.connect(woodLp);
    source.start(t, offset, duration);
  }

  // Primary hollow bamboo/wood body knock (triangle G3 196Hz → D3 146.83Hz)
  const bodyKnock = createTrackedOscillator(ctx, sources, 'triangle');
  const bodyDecay = 0.085 * tierDecayMul * decayMul;
  setParamValue(
    bodyKnock.frequency,
    detuneFreq(PENTA_D_HZ.G3, b.pitchDetuneRatio, ctx.sampleRate),
    t,
  );
  expRampParam(
    bodyKnock.frequency,
    detuneFreq(PENTA_D_HZ.D3, b.pitchDetuneRatio, ctx.sampleRate),
    t + bodyDecay * 0.85,
  );

  const { gainNode: bodyGain, endTime: bodyEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.009,
    bodyDecay,
    effectiveBasePeak * 0.48,
  );
  bodyKnock.connect(bodyGain);
  bodyGain.connect(woodLp);
  bodyKnock.start(t);
  bodyKnock.stop(bodyEnd + 0.006);

  // Secondary resonant marimba-wood knock (sine D4 293.66Hz, crisp 55ms core)
  const tRes = t + 0.008;
  const resKnock = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(
    resKnock.frequency,
    detuneFreq(PENTA_D_HZ.D4, b.pitchDetuneRatio, ctx.sampleRate),
    tRes,
  );

  const { gainNode: resGain, endTime: resEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    tRes,
    0.002,
    0.055 * tierDecayMul * decayMul,
    effectiveBasePeak * 0.26,
  );
  resKnock.connect(resGain);
  resGain.connect(woodLp);
  resKnock.start(tRes);
  resKnock.stop(resEnd + 0.006);
}

/**
 * 水 (`water`) — 沧浪飞沫 (Resonant Liquid Droplet Sweep + Wave Splash):
 * - High-Q resonant liquid bubble sweep (sine 290Hz → 640Hz → 360Hz over 120ms)
 * - Resonant bandpass pink-noise wave sweep (400Hz → 1350Hz → 480Hz, Q=3.2)
 * - Trailing soft high-passed white-noise spray foam (HP 1800Hz + LP 4800Hz, 150ms).
 */
function buildWaterVoice(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveBasePeak, cutoffMul, decayMul, tierDecayMul, sources, nodes } = b;

  // Resonant liquid droplet pitch arch (sine 290 → 640 → 360Hz)
  const bubbleDur = 0.12 * tierDecayMul * decayMul;
  const bubbleOsc = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(bubbleOsc.frequency, detuneFreq(290, b.pitchDetuneRatio, ctx.sampleRate), t);
  expRampParam(
    bubbleOsc.frequency,
    detuneFreq(640, b.pitchDetuneRatio, ctx.sampleRate),
    t + bubbleDur * 0.45,
  );
  expRampParam(
    bubbleOsc.frequency,
    detuneFreq(360, b.pitchDetuneRatio, ctx.sampleRate),
    t + bubbleDur,
  );

  const { gainNode: bubbleGain, endTime: bubbleEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.006,
    bubbleDur + 0.015,
    effectiveBasePeak * 0.52,
  );
  bubbleOsc.connect(bubbleGain);
  bubbleGain.connect(dest);
  bubbleOsc.start(t);
  bubbleOsc.stop(bubbleEnd + 0.006);

  // Resonant bandpass pink-noise wave splash (400 → 1350 → 480Hz, Q=3.2)
  if (hasUsableBuffer(b.pinkNoiseBuffer)) {
    const waveDur = 0.145 * tierDecayMul * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.pinkNoiseBuffer,
      waveDur + 0.015,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(0.006, waveDur, duration);
    const waveSweepDur = Math.min(waveDur, envDur);

    const waveBp = createTrackedFilter(ctx, nodes, 'bandpass', 400 * cutoffMul, 3.2, t);
    expRampParam(
      waveBp.frequency,
      sanitizeFrequency(1350 * cutoffMul, ctx.sampleRate),
      t + waveSweepDur * 0.36,
    );
    expRampParam(
      waveBp.frequency,
      sanitizeFrequency(480 * cutoffMul, ctx.sampleRate),
      t + waveSweepDur,
    );

    const { gainNode: waveGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      effectiveBasePeak * 0.39,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(waveBp);
    waveBp.connect(waveGain);
    waveGain.connect(dest);
    source.start(t, offset, duration);
  }

  // Trailing soft spray foam (white noise, HP 1800Hz + LP 4800Hz, 150ms)
  if (hasUsableBuffer(b.whiteNoiseBuffer)) {
    const tFoam = t + 0.024;
    const foamDur = 0.15 * tierDecayMul * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.whiteNoiseBuffer,
      foamDur + 0.02,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(0.016, foamDur, duration);

    const foamHp = createTrackedFilter(ctx, nodes, 'highpass', 1800, 0.85, tFoam);
    const foamLpStartHz = Math.min(4800, 4800 * cutoffMul);
    const foamLp = createTrackedFilter(ctx, nodes, 'lowpass', foamLpStartHz, 0.75, tFoam);
    if (b.postOnsetLpDampMul < 1.0) {
      expRampParam(
        foamLp.frequency,
        sanitizeFrequency(foamLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
        tFoam + Math.min(0.055, envDur),
      );
    }

    const { gainNode: foamGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      tFoam,
      safeAtk,
      safeDec,
      effectiveBasePeak * 0.09,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(foamHp);
    foamHp.connect(foamLp);
    foamLp.connect(foamGain);
    foamGain.connect(dest);
    source.start(tFoam, offset, duration);
  }
}

/**
 * 火 (`fire`) — 炽焰爆燃 (Roaring Flame Swell + Staggered Ember Crackles):
 * - Warm surging pink-noise flame whoosh through resonant lowpass sweep (220Hz → 980Hz → 260Hz, Q=1.4, 170ms)
 * - Low hearth triangle rumble (145Hz → 62Hz)
 * - 2–3 staggered crisp white-noise ember crackle pops (BP 2600Hz, 18ms each, spaced 22ms apart).
 */
function buildFireVoice(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveBasePeak, cutoffMul, decayMul, tierDecayMul, sources, nodes } = b;
  // Core layer weights sum strictly <= 1.00× basePeak across both `light` (2 crackles: 0.973)
  // and `heavy`/`ultimate` (3 crackles: 0.40 + 0.50 + 0.040 + 0.033 + 0.026 = 0.999), holding
  // primary hearth rumble fixed at 0.50 and surging flame whoosh fixed at 0.40 for monotonic onset.
  const flameWeight = 0.4;
  const hearthWeight = 0.5;
  const crackleBaseWeight = 0.04;
  const crackleStepWeight = 0.007;

  // Surging flame whoosh (pink noise, resonant LP 220 → 980 → 260Hz, Q=1.4)
  if (hasUsableBuffer(b.pinkNoiseBuffer)) {
    const flameDur = 0.17 * tierDecayMul * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.pinkNoiseBuffer,
      flameDur + 0.02,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(0.006, flameDur, duration);
    const flameSweepDur = Math.min(flameDur, envDur);

    const flameLp = createTrackedFilter(ctx, nodes, 'lowpass', 220 * cutoffMul, 1.4, t);
    expRampParam(
      flameLp.frequency,
      sanitizeFrequency(980 * cutoffMul, ctx.sampleRate),
      t + flameSweepDur * 0.28,
    );
    expRampParam(
      flameLp.frequency,
      sanitizeFrequency(260 * cutoffMul, ctx.sampleRate),
      t + flameSweepDur,
    );

    const { gainNode: flameGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      effectiveBasePeak * flameWeight,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(flameLp);
    flameLp.connect(flameGain);
    flameGain.connect(dest);
    source.start(t, offset, duration);
  }

  // Low hearth triangle rumble (145Hz → 62Hz)
  const hearthDur = 0.155 * tierDecayMul * decayMul;
  const hearthOsc = createTrackedOscillator(ctx, sources, 'triangle');
  setParamValue(hearthOsc.frequency, detuneFreq(145, b.pitchDetuneRatio, ctx.sampleRate), t);
  expRampParam(
    hearthOsc.frequency,
    detuneFreq(62, b.pitchDetuneRatio, ctx.sampleRate),
    t + hearthDur * 0.92,
  );

  const hearthLpStartHz = 520 * cutoffMul;
  const hearthLp = createTrackedFilter(ctx, nodes, 'lowpass', hearthLpStartHz, 0.9, t);
  if (b.postOnsetLpDampMul < 1.0) {
    expRampParam(
      hearthLp.frequency,
      sanitizeFrequency(hearthLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
      t + 0.055,
    );
  }
  const { gainNode: hearthGain, endTime: hearthEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.006,
    hearthDur,
    effectiveBasePeak * hearthWeight,
  );
  hearthOsc.connect(hearthLp);
  hearthLp.connect(hearthGain);
  hearthGain.connect(dest);
  hearthOsc.start(t);
  hearthOsc.stop(hearthEnd + 0.006);

  // 2–3 staggered crisp white-noise ember crackle pops (BP ~2600Hz, 18ms each, 22ms spacing)
  if (hasUsableBuffer(b.whiteNoiseBuffer)) {
    const crackleCount = b.tier === 'light' ? 2 : 3;
    const crackleDec = 0.018 * decayMul;

    for (let i = 0; i < crackleCount; i++) {
      const ti = t + 0.016 + i * 0.022;
      const { source, offset, duration } = createBoundedNoiseSource(
        ctx,
        sources,
        b.whiteNoiseBuffer,
        crackleDec + 0.008,
        b.rng,
      );
      const { safeAtk, safeDec } = clampNoiseTiming(0.0015, crackleDec, duration);

      const crackleBp = createTrackedFilter(
        ctx,
        nodes,
        'bandpass',
        2600 * cutoffMul * (1 + i * 0.06),
        3.0,
        ti,
      );

      const { gainNode: crackleGain } = createTrackedEnvelopeGain(
        ctx,
        nodes,
        ti,
        safeAtk,
        safeDec,
        effectiveBasePeak * (crackleBaseWeight - i * crackleStepWeight),
        MIN_NOISE_DECAY_SEC,
      );

      source.connect(crackleBp);
      crackleBp.connect(crackleGain);
      crackleGain.connect(dest);
      source.start(ti, offset, duration);
    }
  }
}

/**
 * 土 (`earth`) — 裂岩重锤 (Seismic Basalt Slam + Gravel Crunch):
 * - Heavy sub-bass seismic drop (sine 135Hz → 38Hz over 190ms)
 * - Heavy stone impact body (triangle 92Hz → 44Hz, LP 360Hz)
 * - Gritty low-passed pink-noise basalt crunch (LP 520Hz, Q=1.2, 165ms;
 *   `ultimate` adds a delayed secondary rock-fall rumble at +65ms).
 */
function buildEarthVoice(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveBasePeak, cutoffMul, decayMul, tierDecayMul, sources, nodes } = b;
  // Core layer weights sum strictly <= 1.00× basePeak even when `ultimate` adds the +65ms
  // rock-fall rumble (0.48 + 0.25 + 0.17 + 0.10 = 1.00), holding primary sub-bass fixed at 0.48.
  const subWeight = 0.48;
  const stoneWeight = 0.25;
  const crunchWeight = 0.17;
  const rockFallWeight = 0.1;

  // Heavy sub-bass seismic drop (sine 135Hz → 38Hz over 190ms)
  const subDur = 0.19 * tierDecayMul * decayMul;
  const subOsc = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(subOsc.frequency, detuneFreq(135, b.pitchDetuneRatio, ctx.sampleRate), t);
  expRampParam(
    subOsc.frequency,
    detuneFreq(38, b.pitchDetuneRatio, ctx.sampleRate),
    t + subDur * 0.92,
  );

  const { gainNode: subGain, endTime: subEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.004,
    subDur,
    effectiveBasePeak * subWeight,
  );
  subOsc.connect(subGain);
  subGain.connect(dest);
  subOsc.start(t);
  subOsc.stop(subEnd + 0.006);

  // Heavy stone impact body (triangle 92Hz → 44Hz through 360Hz LP)
  const stoneDur = 0.15 * tierDecayMul * decayMul;
  const stoneOsc = createTrackedOscillator(ctx, sources, 'triangle');
  setParamValue(stoneOsc.frequency, detuneFreq(92, b.pitchDetuneRatio, ctx.sampleRate), t);
  expRampParam(
    stoneOsc.frequency,
    detuneFreq(44, b.pitchDetuneRatio, ctx.sampleRate),
    t + stoneDur * 0.9,
  );

  const stoneLpStartHz = 360 * cutoffMul;
  const stoneLp = createTrackedFilter(ctx, nodes, 'lowpass', stoneLpStartHz, 1.0, t);
  if (b.postOnsetLpDampMul < 1.0) {
    expRampParam(
      stoneLp.frequency,
      sanitizeFrequency(stoneLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
      t + 0.055,
    );
  }
  const { gainNode: stoneGain, endTime: stoneEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.004,
    stoneDur,
    effectiveBasePeak * stoneWeight,
  );
  stoneOsc.connect(stoneLp);
  stoneLp.connect(stoneGain);
  stoneGain.connect(dest);
  stoneOsc.start(t);
  stoneOsc.stop(stoneEnd + 0.006);

  // Gritty low-passed pink-noise basalt crunch (LP 520Hz, Q=1.2, 165ms)
  if (hasUsableBuffer(b.pinkNoiseBuffer)) {
    const crunchDur = 0.165 * tierDecayMul * decayMul;
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      b.pinkNoiseBuffer,
      crunchDur + 0.015,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(0.004, crunchDur, duration);

    const crunchLpStartHz = 520 * cutoffMul;
    const crunchLp = createTrackedFilter(ctx, nodes, 'lowpass', crunchLpStartHz, 1.2, t);
    if (b.postOnsetLpDampMul < 1.0) {
      expRampParam(
        crunchLp.frequency,
        sanitizeFrequency(crunchLpStartHz * b.postOnsetLpDampMul, ctx.sampleRate),
        t + Math.min(0.055, envDur),
      );
    }
    const { gainNode: crunchGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      effectiveBasePeak * crunchWeight,
      MIN_NOISE_DECAY_SEC,
    );

    source.connect(crunchLp);
    crunchLp.connect(crunchGain);
    crunchGain.connect(dest);
    source.start(t, offset, duration);

    // `ultimate` adds a delayed secondary rock-fall rumble at +65ms (budgeted within 1.00× basePeak)
    if (b.tier === 'ultimate') {
      const tRock = t + 0.065;
      const rockDur = 0.21 * decayMul;
      const rock = createBoundedNoiseSource(
        ctx,
        sources,
        b.pinkNoiseBuffer,
        rockDur + 0.02,
        b.rng,
      );
      const { safeAtk: rockAtk, safeDec: rockDec } = clampNoiseTiming(0.012, rockDur, rock.duration);

      const rockLp = createTrackedFilter(ctx, nodes, 'lowpass', 380 * cutoffMul, 1.3, tRock);
      const { gainNode: rockGain } = createTrackedEnvelopeGain(
        ctx,
        nodes,
        tRock,
        rockAtk,
        rockDec,
        effectiveBasePeak * rockFallWeight,
        MIN_NOISE_DECAY_SEC,
      );

      rock.source.connect(rockLp);
      rockLp.connect(rockGain);
      rockGain.connect(dest);
      rock.source.start(tRock, rock.offset, rock.duration);
    }
  }
}

/**
 * Adds a D-minor pentatonic harmonic bloom layer for `ultimate` / `advantage` hits.
 */
function appendPentatonicBloomLayer(b: ElementBuildContext, element: ElementId): void {
  const { ctx, dest, t, effectiveBloomPeak, cutoffMul, decayMul, sources, nodes } = b;
  const bloomHz = ELEMENT_BLOOM_HZ[element];
  const tBloom = t + 0.014;
  const hasOctave = b.tier === 'ultimate';
  const fundWeight = hasOctave ? 0.72 : 1.0;
  const octWeight = 0.28;

  const bloomLp = createTrackedFilter(ctx, nodes, 'lowpass', 2200 * cutoffMul, 0.8, tBloom);
  bloomLp.connect(dest);

  const bloomOsc = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(bloomOsc.frequency, detuneFreq(bloomHz, b.pitchDetuneRatio, ctx.sampleRate), tBloom);
  const bloomDec = (hasOctave ? 0.32 : 0.25) * decayMul;
  const { gainNode: bloomGain, endTime: bloomEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    tBloom,
    0.012,
    bloomDec,
    effectiveBloomPeak * fundWeight,
  );
  bloomOsc.connect(bloomGain);
  bloomGain.connect(bloomLp);
  bloomOsc.start(tBloom);
  bloomOsc.stop(bloomEnd + 0.006);

  // Ultimate adds a subtle warm octave bloom shimmer for extra ceremonial weight
  if (hasOctave) {
    const octOsc = createTrackedOscillator(ctx, sources, 'sine');
    setParamValue(
      octOsc.frequency,
      detuneFreq(bloomHz * 2, b.pitchDetuneRatio, ctx.sampleRate),
      tBloom,
    );
    const { gainNode: octGain, endTime: octEnd } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      tBloom,
      0.01,
      0.22 * decayMul,
      effectiveBloomPeak * octWeight,
    );
    octOsc.connect(octGain);
    octGain.connect(bloomLp);
    octOsc.start(tBloom);
    octOsc.stop(octEnd + 0.006);
  }
}

/**
 * Adds a crystalline bronze crit overtone (`A4 440Hz + 2.76x = 1214.4Hz`) + extra impact snap.
 */
function appendCritAccentLayer(b: ElementBuildContext): void {
  const { ctx, dest, t, effectiveCritPeak, cutoffMul, decayMul, sources, nodes } = b;

  const critLp = createTrackedFilter(
    ctx,
    nodes,
    'lowpass',
    Math.min(2600, 2600 * cutoffMul),
    0.85,
    t,
  );
  critLp.connect(dest);

  // Extra percussive impact snap (crisp triangle pitch drop)
  const snapOsc = createTrackedOscillator(ctx, sources, 'triangle');
  setParamValue(snapOsc.frequency, detuneFreq(340, b.pitchDetuneRatio, ctx.sampleRate), t);
  expRampParam(snapOsc.frequency, detuneFreq(110, b.pitchDetuneRatio, ctx.sampleRate), t + 0.032);
  const { gainNode: snapGain, endTime: snapEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.0015,
    0.036 * decayMul,
    effectiveCritPeak * 0.25,
  );
  snapOsc.connect(snapGain);
  snapGain.connect(critLp);
  snapOsc.start(t);
  snapOsc.stop(snapEnd + 0.005);

  // Crystalline bronze fundamental (A4 440Hz)
  const bronzeFund = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(
    bronzeFund.frequency,
    detuneFreq(PENTA_D_HZ.A4, b.pitchDetuneRatio, ctx.sampleRate),
    t,
  );
  const { gainNode: fundGain, endTime: fundEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.003,
    0.3 * decayMul,
    effectiveCritPeak * 0.48,
  );
  bronzeFund.connect(fundGain);
  fundGain.connect(critLp);
  bronzeFund.start(t);
  bronzeFund.stop(fundEnd + 0.006);

  // Crystalline bronze 2.76x overtone (1214.40Hz)
  const bronzeOver = createTrackedOscillator(ctx, sources, 'sine');
  setParamValue(
    bronzeOver.frequency,
    detuneFreq(PENTA_D_HZ.A4 * CRIT_BRONZE_OVERTONE_RATIO, b.pitchDetuneRatio, ctx.sampleRate),
    t,
  );
  const { gainNode: overGain, endTime: overEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.002,
    0.22 * decayMul,
    effectiveCritPeak * 0.27,
  );
  bronzeOver.connect(overGain);
  overGain.connect(critLp);
  bronzeOver.start(t);
  bronzeOver.stop(overEnd + 0.006);
}

/** Combined elemental voice peak ceiling relative to `gainScale` (strictly below hero accents 0.34–0.40). */
const MAX_ELEMENTAL_VOICE_PEAK_CAP = 0.296;
const SHIELD_ABSORB_DEFLECT_PEAK = 0.028;
const SHIELD_ABSORB_SPARKLE_PEAK = 0.012;
const SHIELD_PIERCE_PEAK = 0.024;
const RESISTED_DEFLECT_PEAK = 0.018;
const RESISTED_LP_START_HZ = 320;
const RESISTED_LP_END_HZ = 165;
const RESISTED_CALM_FILTER_SCALE = 0.72;
const MICRO_LAYER_CALM_FILTER_SCALE = 0.72;
const MICRO_LAYER_CALM_GAIN_SCALE = 0.78;
const MICRO_LAYER_CALM_MAX_Q = 1.8;
const MICRO_LAYER_CALM_MIN_ATTACK_SEC = 0.004;
const MICRO_LAYER_MIN_CUTOFF_MUL = 0.1;
const SHIELD_ABSORB_CALM_SPARKLE_GAIN_MUL = 0.5;
const SHIELD_ABSORB_CALM_SPARKLE_HZ = 1318.5;
const SHIELD_PIERCE_CALM_START_HZ = 1046.5;
const SHIELD_PIERCE_CALM_APEX_HZ = 1318.5;
const SHIELD_PIERCE_CALM_TAIL_HZ = 880.0;

function resolveMicroLayerFilterScale(cutoffMul: number, reducedStimulus: boolean): number {
  const safeCutoffMul =
    Number.isFinite(cutoffMul) && cutoffMul > 0
      ? Math.max(MICRO_LAYER_MIN_CUTOFF_MUL, cutoffMul)
      : 1.0;
  return safeCutoffMul * (reducedStimulus ? MICRO_LAYER_CALM_FILTER_SCALE : 1.0);
}

/**
 * Blunt damped stone-deflect tactile micro-layer for resisted (`relation === 'disadvantage'`) hits:
 * brief muted downward-pitched triangle tap (`185Hz -> 82Hz`, 44ms) routed through a tight
 * sanitized lowpass filter (`320Hz -> 165Hz`, Q=1.15; softened by 0.72x under `reducedStimulus`).
 */
function appendResistedDeflectLayer(b: ElementBuildContext, peakGain: number): void {
  const { ctx, dest, t, pitchDetuneRatio, reducedStimulus, sources, nodes } = b;
  const calmFilterMul = reducedStimulus ? RESISTED_CALM_FILTER_SCALE : 1.0;
  const lpStartHz = sanitizeFrequency(RESISTED_LP_START_HZ * calmFilterMul, ctx.sampleRate);
  const lpEndHz = sanitizeFrequency(RESISTED_LP_END_HZ * calmFilterMul, ctx.sampleRate);

  const resistedLp = createTrackedFilter(ctx, nodes, 'lowpass', lpStartHz, 1.15, t);
  expRampParam(resistedLp.frequency, lpEndHz, t + 0.048);
  resistedLp.connect(dest);

  const startHz = sanitizeFrequency(
    detuneFreq(185, pitchDetuneRatio, ctx.sampleRate),
    ctx.sampleRate,
  );
  const endHz = sanitizeFrequency(
    detuneFreq(82, pitchDetuneRatio, ctx.sampleRate),
    ctx.sampleRate,
  );

  const deflectOsc = createTrackedOscillator(ctx, sources, 'triangle');
  deflectOsc.frequency.value = startHz;
  setParamValue(deflectOsc.frequency, startHz, t);
  expRampParam(deflectOsc.frequency, endHz, t + 0.044);

  const { gainNode: deflectGain, endTime: deflectEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    0.002,
    0.046,
    peakGain,
  );
  deflectOsc.connect(deflectGain);
  deflectGain.connect(resistedLp);
  deflectOsc.start(t);
  deflectOsc.stop(deflectEnd + 0.006);
}

/**
 * Tactile jade-armor deflection micro-layer when an unbroken shield absorbs a hit:
 * crisp triangle ping (1046.5Hz C6 -> 880Hz A5 through BP 1150Hz) + delicate jade sparkle (1760Hz A6);
 * scales BP/LP by `cutoffMul * (reducedStimulus ? 0.72 : 1)` and softens Q, attack, gain, and sparkle under `reducedStimulus`.
 */
function appendShieldAbsorbLayer(c: ElementBuildContext, gainScale: number): void {
  const { ctx, dest, t, cutoffMul, reducedStimulus, pitchDetuneRatio, sources, nodes } = c;
  const filterScale = resolveMicroLayerFilterScale(cutoffMul, reducedStimulus);
  const calmGainMul = reducedStimulus ? MICRO_LAYER_CALM_GAIN_SCALE : 1.0;
  const attackSec = reducedStimulus ? Math.max(0.002, MICRO_LAYER_CALM_MIN_ATTACK_SEC) : 0.002;
  const deflectQ = reducedStimulus ? Math.min(2.4, MICRO_LAYER_CALM_MAX_Q) : 2.4;
  const startHz = detuneFreq(1046.5, pitchDetuneRatio, ctx.sampleRate);
  const endHz = detuneFreq(880.0, pitchDetuneRatio, ctx.sampleRate);
  const sparkleHz = detuneFreq(
    reducedStimulus ? SHIELD_ABSORB_CALM_SPARKLE_HZ : 1760.0,
    pitchDetuneRatio,
    ctx.sampleRate,
  );
  const sparkleGainMul =
    calmGainMul * (reducedStimulus ? SHIELD_ABSORB_CALM_SPARKLE_GAIN_MUL : 1.0);

  const deflectBp = createTrackedFilter(ctx, nodes, 'bandpass', 1150 * filterScale, deflectQ, t);
  deflectBp.connect(dest);

  const deflectOsc = createTrackedOscillator(ctx, sources, 'triangle');
  deflectOsc.frequency.value = startHz;
  setParamValue(deflectOsc.frequency, startHz, t);
  expRampParam(deflectOsc.frequency, endHz, t + 0.052);
  const { gainNode: deflectGain, endTime: deflectEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    attackSec,
    0.056,
    SHIELD_ABSORB_DEFLECT_PEAK * calmGainMul * gainScale,
  );
  deflectOsc.connect(deflectGain);
  deflectGain.connect(deflectBp);
  deflectOsc.start(t);
  deflectOsc.stop(deflectEnd + 0.006);

  const sparkleLp = createTrackedFilter(ctx, nodes, 'lowpass', 3200 * filterScale, 0.8, t);
  sparkleLp.connect(dest);

  const sparkleOsc = createTrackedOscillator(ctx, sources, 'sine');
  sparkleOsc.frequency.value = sparkleHz;
  setParamValue(sparkleOsc.frequency, sparkleHz, t);
  const { gainNode: sparkleGain, endTime: sparkleEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    attackSec,
    0.032,
    SHIELD_ABSORB_SPARKLE_PEAK * sparkleGainMul * gainScale,
  );
  sparkleOsc.connect(sparkleGain);
  sparkleGain.connect(sparkleLp);
  sparkleOsc.start(t);
  sparkleOsc.stop(sparkleEnd + 0.006);
}

/**
 * High-speed needle-through-jade pierce glint when a `pierceShield` skill bypasses an active shield:
 * sine sweep (1318.5Hz E6 -> 1760Hz A6 -> 987.8Hz B5 through LP 3600Hz);
 * scales LP by `cutoffMul * (reducedStimulus ? 0.72 : 1)` and softens attack, gain, and HF sweep under `reducedStimulus`.
 */
function appendShieldPierceLayer(c: ElementBuildContext, gainScale: number): void {
  const { ctx, dest, t, cutoffMul, reducedStimulus, pitchDetuneRatio, sources, nodes } = c;
  const filterScale = resolveMicroLayerFilterScale(cutoffMul, reducedStimulus);
  const calmGainMul = reducedStimulus ? MICRO_LAYER_CALM_GAIN_SCALE : 1.0;
  const attackSec = reducedStimulus ? Math.max(0.002, MICRO_LAYER_CALM_MIN_ATTACK_SEC) : 0.002;
  const startHz = detuneFreq(
    reducedStimulus ? SHIELD_PIERCE_CALM_START_HZ : 1318.5,
    pitchDetuneRatio,
    ctx.sampleRate,
  );
  const apexHz = detuneFreq(
    reducedStimulus ? SHIELD_PIERCE_CALM_APEX_HZ : 1760.0,
    pitchDetuneRatio,
    ctx.sampleRate,
  );
  const tailHz = detuneFreq(
    reducedStimulus ? SHIELD_PIERCE_CALM_TAIL_HZ : 987.8,
    pitchDetuneRatio,
    ctx.sampleRate,
  );

  const pierceLp = createTrackedFilter(ctx, nodes, 'lowpass', 3600 * filterScale, 0.9, t);
  pierceLp.connect(dest);

  const pierceOsc = createTrackedOscillator(ctx, sources, 'sine');
  pierceOsc.frequency.value = startHz;
  setParamValue(pierceOsc.frequency, startHz, t);
  expRampParam(pierceOsc.frequency, apexHz, t + 0.018);
  expRampParam(pierceOsc.frequency, tailHz, t + 0.072);
  const { gainNode: pierceGain, endTime: pierceEnd } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    attackSec,
    0.068,
    SHIELD_PIERCE_PEAK * calmGainMul * gainScale,
  );
  pierceOsc.connect(pierceGain);
  pierceGain.connect(pierceLp);
  pierceOsc.start(t);
  pierceOsc.stop(pierceEnd + 0.006);
}

interface AoeSweepProfile {
  readonly useWhiteNoise: boolean;
  readonly startHz: number;
  readonly apexHz: number;
  readonly endHz: number;
  readonly q: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly peak: number;
  readonly fallbackToneHz: number;
}

/** Element-tailored subtle AoE wide-sweep bandpass air/whoosh profiles (140–180ms, peak <= 0.04). */
const ELEMENT_AOE_SWEEP_PROFILES: Readonly<Record<ElementId, AoeSweepProfile>> = Object.freeze({
  metal: Object.freeze({
    useWhiteNoise: true,
    startHz: 1400,
    apexHz: 3400,
    endHz: 1700,
    q: 2.2,
    attackSec: 0.024,
    decaySec: 0.136,
    peak: 0.019,
    fallbackToneHz: PENTA_D_HZ.D5,
  }),
  wood: Object.freeze({
    useWhiteNoise: false,
    startHz: 420,
    apexHz: 1450,
    endHz: 560,
    q: 2.0,
    attackSec: 0.026,
    decaySec: 0.134,
    peak: 0.02,
    fallbackToneHz: PENTA_D_HZ.A4,
  }),
  water: Object.freeze({
    useWhiteNoise: false,
    startHz: 520,
    apexHz: 1850,
    endHz: 680,
    q: 2.6,
    attackSec: 0.026,
    decaySec: 0.144,
    peak: 0.02,
    fallbackToneHz: PENTA_D_HZ.C5,
  }),
  fire: Object.freeze({
    useWhiteNoise: false,
    startHz: 340,
    apexHz: 1300,
    endHz: 420,
    q: 1.7,
    attackSec: 0.024,
    decaySec: 0.146,
    peak: 0.021,
    fallbackToneHz: PENTA_D_HZ.G4,
  }),
  earth: Object.freeze({
    useWhiteNoise: false,
    startHz: 260,
    apexHz: 780,
    endHz: 310,
    q: 1.6,
    attackSec: 0.026,
    decaySec: 0.144,
    peak: 0.02,
    fallbackToneHz: PENTA_D_HZ.D4,
  }),
});

/**
 * Subtle wide-sweep air/whoosh shimmer micro-layer for `isAoe === true`
 * (applied only on single hits or hit 0 of a multi-hit cast so rapid cascades stay clean).
 */
function appendAoeSweepLayer(
  b: ElementBuildContext,
  element: ElementId,
  gainScale: number,
): void {
  const { ctx, dest, t, cutoffMul, reducedStimulus, pitchDetuneRatio, sources, nodes } = b;
  const profile = ELEMENT_AOE_SWEEP_PROFILES[element];
  const filterScale = resolveMicroLayerFilterScale(cutoffMul, reducedStimulus);
  const calmGainMul = reducedStimulus ? MICRO_LAYER_CALM_GAIN_SCALE : 1.0;
  const sweepQ = reducedStimulus ? Math.min(profile.q, MICRO_LAYER_CALM_MAX_Q) : profile.q;
  const sweepAttackSec = reducedStimulus
    ? Math.max(profile.attackSec, MICRO_LAYER_CALM_MIN_ATTACK_SEC)
    : profile.attackSec;
  const sweepDecay = profile.decaySec * (b.relation === 'disadvantage' ? 0.85 : 1.0);
  const totalSweepSec = sweepAttackSec + sweepDecay;

  const sweepBp = createTrackedFilter(
    ctx,
    nodes,
    'bandpass',
    profile.startHz * filterScale,
    sweepQ,
    t,
  );

  const preferWhiteNoise = profile.useWhiteNoise && !reducedStimulus;
  const noiseBuffer = preferWhiteNoise
    ? hasUsableBuffer(b.whiteNoiseBuffer)
      ? b.whiteNoiseBuffer
      : hasUsableBuffer(b.pinkNoiseBuffer)
        ? b.pinkNoiseBuffer
        : null
    : hasUsableBuffer(b.pinkNoiseBuffer)
      ? b.pinkNoiseBuffer
      : hasUsableBuffer(b.whiteNoiseBuffer)
        ? b.whiteNoiseBuffer
        : null;

  if (noiseBuffer !== null) {
    const { source, offset, duration } = createBoundedNoiseSource(
      ctx,
      sources,
      noiseBuffer,
      totalSweepSec + 0.01,
      b.rng,
    );
    const { safeAtk, safeDec, envDur } = clampNoiseTiming(sweepAttackSec, sweepDecay, duration);
    const sweepBpDur = Math.min(totalSweepSec, envDur);
    expRampParam(
      sweepBp.frequency,
      sanitizeFrequency(profile.apexHz * filterScale, ctx.sampleRate),
      t + sweepBpDur * 0.42,
    );
    expRampParam(
      sweepBp.frequency,
      sanitizeFrequency(profile.endHz * filterScale, ctx.sampleRate),
      t + sweepBpDur,
    );
    const { gainNode: sweepGain } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      t,
      safeAtk,
      safeDec,
      profile.peak * calmGainMul * gainScale,
      MIN_NOISE_DECAY_SEC,
    );
    source.connect(sweepBp);
    sweepBp.connect(sweepGain);
    sweepGain.connect(dest);
    source.start(t, offset, duration);
    return;
  }

  // Graceful null-buffer fallback: soft sweeping sine resonance through the same bandpass
  expRampParam(
    sweepBp.frequency,
    sanitizeFrequency(profile.apexHz * filterScale, ctx.sampleRate),
    t + totalSweepSec * 0.42,
  );
  expRampParam(
    sweepBp.frequency,
    sanitizeFrequency(profile.endHz * filterScale, ctx.sampleRate),
    t + totalSweepSec,
  );
  const fallbackOsc = createTrackedOscillator(ctx, sources, 'sine');
  const startTone = detuneFreq(profile.fallbackToneHz * 0.85, pitchDetuneRatio, ctx.sampleRate);
  const apexTone = detuneFreq(profile.fallbackToneHz * 1.15, pitchDetuneRatio, ctx.sampleRate);
  const endTone = detuneFreq(profile.fallbackToneHz * 0.95, pitchDetuneRatio, ctx.sampleRate);
  fallbackOsc.frequency.value = startTone;
  setParamValue(fallbackOsc.frequency, startTone, t);
  expRampParam(fallbackOsc.frequency, apexTone, t + totalSweepSec * 0.42);
  expRampParam(fallbackOsc.frequency, endTone, t + totalSweepSec);

  const { gainNode: sweepGain, endTime } = createTrackedEnvelopeGain(
    ctx,
    nodes,
    t,
    sweepAttackSec,
    sweepDecay,
    profile.peak * 0.65 * calmGainMul * gainScale,
  );
  fallbackOsc.connect(sweepBp);
  sweepBp.connect(sweepGain);
  sweepGain.connect(dest);
  fallbackOsc.start(t);
  fallbackOsc.stop(endTime + 0.006);
}

/**
 * Synthesizes an unmistakable 5-element procedural combat impact voice into `input.dest` (`sfxGain`).
 * Every node is pushed immediately into `input.sources`/`input.nodes` for atomic tracking & rollback.
 */
export function buildElementalCombatVoice(input: ElementalCombatVoiceInput): void {
  const tier = sanitizeTier(input.params.tier);
  const relation = sanitizeRelation(input.params.relation);
  const isCrit = input.params.isCrit === true;
  const piercesShield = input.params.piercesShield === true;
  const shieldAbsorbed = !piercesShield && input.params.shieldAbsorbed === true;
  const gainScale = sanitizeGainScale(input.gainScale);
  const basePitchDetuneRatio = sanitizePitchDetuneRatio(input.pitchDetuneRatio);

  const rawMultiHitTotal = input.params.multiHitTotal;
  const multiHitTotal =
    rawMultiHitTotal !== undefined && Number.isFinite(rawMultiHitTotal)
      ? Math.floor(rawMultiHitTotal)
      : 1;
  const isMultiHit = multiHitTotal > 1;
  const rawMultiHitIndex = input.params.multiHitIndex;
  const rawFloorIdx =
    rawMultiHitIndex !== undefined && Number.isFinite(rawMultiHitIndex)
      ? Math.floor(rawMultiHitIndex)
      : 0;
  const clampedIdx = Math.max(0, Math.min(3, rawFloorIdx));
  const multiHitPitchMult = isMultiHit ? 1 + clampedIdx * 0.022 : 1.0;

  const normalizedHitIdx = Math.max(0, rawFloorIdx);
  let multiHitBodyScale = 1.0;
  if (isMultiHit && normalizedHitIdx > 0) {
    multiHitBodyScale = normalizedHitIdx >= multiHitTotal - 1 ? 0.94 : 0.88;
  }

  const isAoe = input.params.isAoe === true;
  // Apply clean musical pitch step on multi-hit follow-ups (> 1.021 max burst detune so single-target
  // cadence stays strictly ascending across rapid 45ms/90ms staggers). For multi-hit AoE waves, blend
  // a bounded ±0.7% micro-detune from CombatBurstLimiter so simultaneous targets stay phase-unlocked
  // while every wave band remains strictly ascending (max(wave k) < min(wave k+1) even for 4–5 targets).
  let pitchDetuneRatio: number;
  if (isMultiHit && isAoe) {
    const aoeMicroOffset = Math.max(
      -AOE_MULTIHIT_MICRO_DETUNE_CAP,
      Math.min(
        AOE_MULTIHIT_MICRO_DETUNE_CAP,
        (basePitchDetuneRatio - 1) * AOE_MULTIHIT_MICRO_DETUNE_SCALE,
      ),
    );
    pitchDetuneRatio = multiHitPitchMult * (1 + aoeMicroOffset);
  } else if (isMultiHit && clampedIdx > 0) {
    pitchDetuneRatio = multiHitPitchMult;
  } else {
    pitchDetuneRatio = basePitchDetuneRatio;
  }

  const isFirstOrSingleHit = !isMultiHit || rawFloorIdx <= 0;
  const shouldAddAoeSweep = isAoe && isFirstOrSingleHit;

  const element = input.params.element;
  if (!isValidElementId(element)) {
    throw new Error(`Unsupported element: ${String(element)}`);
  }

  const basePeak = isCrit
    ? CRIT_BASE_PEAK_TABLE[relation][tier]
    : NON_CRIT_BASE_PEAK_TABLE[relation][tier];
  const bloomPeak = resolveBloomPeakBudget(tier, relation);
  const critPeak = resolveCritPeakBudget(relation, isCrit);
  const relMod = RELATION_MODIFIERS[relation];
  const isResisted = relation === 'disadvantage';
  const reducedStimulus = input.reducedStimulus === true;
  const calmMicroGainMul = reducedStimulus ? MICRO_LAYER_CALM_GAIN_SCALE : 1.0;

  const bodyScale =
    (shieldAbsorbed ? 0.86 : piercesShield ? 0.93 : 1.0) * relMod.bodyScale * multiHitBodyScale;
  const rawBasePeak = basePeak * gainScale * bodyScale;
  const rawBloomPeak = bloomPeak * gainScale * (shieldAbsorbed ? 0.85 : 1.0);
  const rawCritPeak = critPeak * gainScale;
  const shieldExtra = piercesShield
    ? SHIELD_PIERCE_PEAK * calmMicroGainMul * gainScale
    : shieldAbsorbed
      ? (SHIELD_ABSORB_DEFLECT_PEAK +
          SHIELD_ABSORB_SPARKLE_PEAK *
            (reducedStimulus ? SHIELD_ABSORB_CALM_SPARKLE_GAIN_MUL : 1.0)) *
        calmMicroGainMul *
        gainScale
      : 0;
  const shouldAddResistedDeflect = isResisted && !shieldAbsorbed && !piercesShield;
  const resistedExtra = shouldAddResistedDeflect
    ? RESISTED_DEFLECT_PEAK * multiHitBodyScale * gainScale
    : 0;
  const aoeExtra = shouldAddAoeSweep
    ? ELEMENT_AOE_SWEEP_PROFILES[element].peak * calmMicroGainMul * gainScale
    : 0;
  const rawPeakSum =
    rawBasePeak + rawBloomPeak + rawCritPeak + shieldExtra + resistedExtra + aoeExtra;
  const peakCapBudget = MAX_ELEMENTAL_VOICE_PEAK_CAP * gainScale;
  const peakCapScale = rawPeakSum > peakCapBudget ? peakCapBudget / rawPeakSum : 1.0;

  const effectiveBasePeak = rawBasePeak * peakCapScale;
  const effectiveBloomPeak = rawBloomPeak * peakCapScale;
  const effectiveCritPeak = rawCritPeak * peakCapScale;
  const effectiveResistedPeak = resistedExtra * peakCapScale;
  const microLayerGainScale = gainScale * peakCapScale;
  const cutoffMul = relMod.cutoffMul;
  const decayMul = relMod.decayMul;
  const tierDecayMul = TIER_DECAY_MULTIPLIER[tier];

  const buildCtx: ElementBuildContext = {
    ctx: input.ctx,
    dest: input.dest,
    t: sanitizeTime(input.startTimeSec),
    tier,
    relation,
    isCrit,
    effectiveBasePeak,
    effectiveBloomPeak,
    effectiveCritPeak,
    cutoffMul,
    decayMul,
    tierDecayMul,
    postOnsetLpDampMul: relMod.postOnsetLpDampMul,
    reducedStimulus,
    pitchDetuneRatio,
    whiteNoiseBuffer: input.whiteNoiseBuffer,
    pinkNoiseBuffer: input.pinkNoiseBuffer,
    rng: input.rng,
    sources: input.sources,
    nodes: input.nodes,
  };

  switch (element) {
    case 'metal':
      buildMetalVoice(buildCtx);
      break;
    case 'wood':
      buildWoodVoice(buildCtx);
      break;
    case 'water':
      buildWaterVoice(buildCtx);
      break;
    case 'fire':
      buildFireVoice(buildCtx);
      break;
    case 'earth':
      buildEarthVoice(buildCtx);
      break;
    default: {
      const exhaustiveCheck: never = element;
      void exhaustiveCheck;
      throw new Error(`Unsupported element: ${String(element)}`);
    }
  }

  if (effectiveBloomPeak > 0) {
    appendPentatonicBloomLayer(buildCtx, element);
  }

  if (effectiveCritPeak > 0) {
    appendCritAccentLayer(buildCtx);
  }

  if (piercesShield) {
    appendShieldPierceLayer(buildCtx, microLayerGainScale);
  } else if (shieldAbsorbed) {
    appendShieldAbsorbLayer(buildCtx, microLayerGainScale);
  }

  if (effectiveResistedPeak > 0) {
    appendResistedDeflectLayer(buildCtx, effectiveResistedPeak);
  }

  if (shouldAddAoeSweep) {
    appendAoeSweepLayer(buildCtx, element, microLayerGainScale);
  }
}

// =============================================================================
// Level-Up Pentatonic Jade-Bell Fanfare (`buildLevelUpVoice`)
// =============================================================================

/**
 * 升级短音 (Level-Up Pentatonic Jade-Bell Fanfare):
 * Celebratory 3-note ascending D-minor pentatonic chime (`D4 293.66Hz → A4 440.00Hz → D5 587.33Hz`,
 * spaced 70ms) with subtle warm 2nd harmonic shimmer + soft breathy chime strike,
 * smooth lowpass 3200Hz → 1800Hz, total tail ~680ms, summed peak ~0.24.
 */
export function buildLevelUpVoice(
  input: LevelUpVoiceInput,
  options?: LevelUpVoiceOptions,
): void {
  const { ctx, dest, whiteNoiseBuffer, rng, sources, nodes } = input;
  const t = sanitizeTime(input.startTimeSec);
  const isCalm = options?.reducedStimulus === true;
  const gainScale = sanitizeGainScale(options?.gainScale) * (isCalm ? 0.78 : 1.0);
  const filterCalmMul = isCalm ? 0.72 : 1.0;
  const detuneRatio = sanitizePitchDetuneRatio(options?.detuneRatio);

  const fanfareLp = createTrackedFilter(ctx, nodes, 'lowpass', 3200 * filterCalmMul, 0.85, t);
  expRampParam(fanfareLp.frequency, sanitizeFrequency(1800 * filterCalmMul, ctx.sampleRate), t + 0.68);
  fanfareLp.connect(dest);

  const notes: readonly {
    readonly freq: number;
    readonly offset: number;
    readonly peak: number;
    readonly decay: number;
  }[] = [
    { freq: PENTA_D_HZ.D4, offset: 0.0, peak: 0.105, decay: 0.48 },
    { freq: PENTA_D_HZ.A4, offset: 0.07, peak: 0.12, decay: 0.51 },
    { freq: PENTA_D_HZ.D5, offset: 0.14, peak: 0.142, decay: 0.535 },
  ];

  for (const note of notes) {
    const ti = t + note.offset;
    const noteFreq = detuneFreq(note.freq, detuneRatio, ctx.sampleRate);

    // Pure jade-bell fundamental
    const fund = createTrackedOscillator(ctx, sources, 'sine');
    setParamValue(fund.frequency, noteFreq, ti);
    const { gainNode: fundGain, endTime: fundEnd } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      ti,
      0.006,
      note.decay,
      note.peak * gainScale,
    );
    fund.connect(fundGain);
    fundGain.connect(fanfareLp);
    fund.start(ti);
    fund.stop(fundEnd + 0.006);

    // Subtle warm 2nd harmonic shimmer
    const harm = createTrackedOscillator(ctx, sources, 'sine');
    setParamValue(harm.frequency, detuneFreq(note.freq * 2, detuneRatio, ctx.sampleRate), ti);
    const { gainNode: harmGain, endTime: harmEnd } = createTrackedEnvelopeGain(
      ctx,
      nodes,
      ti,
      0.005,
      note.decay * 0.62,
      note.peak * 0.24 * gainScale,
    );
    harm.connect(harmGain);
    harmGain.connect(fanfareLp);
    harm.start(ti);
    harm.stop(harmEnd + 0.006);

    // Soft breathy chime strike transient
    if (hasUsableBuffer(whiteNoiseBuffer)) {
      const { source, offset, duration } = createBoundedNoiseSource(
        ctx,
        sources,
        whiteNoiseBuffer,
        0.022,
        rng,
      );
      const { safeAtk, safeDec } = clampNoiseTiming(0.002, 0.016, duration);

      const strikeBp = createTrackedFilter(ctx, nodes, 'bandpass', noteFreq * 3.2 * filterCalmMul, 2.8, ti);
      const { gainNode: strikeGain } = createTrackedEnvelopeGain(
        ctx,
        nodes,
        ti,
        safeAtk,
        safeDec,
        note.peak * 0.14 * gainScale,
        MIN_NOISE_DECAY_SEC,
      );

      source.connect(strikeBp);
      strikeBp.connect(strikeGain);
      strikeGain.connect(fanfareLp);
      source.start(ti, offset, duration);
    }
  }
}
