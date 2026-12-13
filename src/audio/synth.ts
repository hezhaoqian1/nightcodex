/**
 * Procedural WebAudio synthesizer for Nightcodex (夜谱).
 *
 * Sonic direction (`docs/ART.md` §8):
 * - 100% procedural synthesis; zero external audio assets.
 * - Cool, restrained, spacious nocturnal Eastern stone courtyard:
 *   flagstone, bamboo/wood, bronze chimes (青铜磬), guqin harmonics (古琴散音),
 *   and gentle night breeze.
 * - Strictly filtered envelopes and dynamics compression to prevent ear fatigue
 *   or clipping across multi-hour sessions.
 * - Safe lazy unlock on first user interaction; clean no-op in headless Node/Vitest
 *   or prior to user gesture.
 */

import type { ElementId } from '../render/palette';
import type { BattleEventKind, BattleEventView } from '../ui/viewModel';
import {
  CombatBurstLimiter,
  buildElementalCombatVoice,
  buildLevelUpVoice,
  isValidElementId,
  resolveCombatPriority,
  type CombatAudioRelation,
  type CombatAudioTier,
  type CombatBurstLimiterConfig,
  type ElementalCombatSfxParams,
} from './elementSfx';

export {
  CombatBurstLimiter,
  type CombatAudioRelation,
  type CombatAudioTier,
  type CombatBurstLimiterConfig,
  type ElementalCombatSfxParams,
};

export type SfxCueId =
  | 'footstep'
  | 'ui-click'
  | 'hit-light'
  | 'hit-heavy'
  | 'hit-crit'
  | 'shield-break'
  | 'weakness-add'
  | 'heal'
  | 'unit-swap'
  | 'unit-defeat'
  | 'bind-cast'
  | 'bind-success'
  | 'bind-fail'
  | 'boss-gong'
  | 'card-flip'
  | 'unlock-chime';

export type AmbienceMode = 'normal' | 'boss';

export interface PentatonicDTable {
  readonly D2: number;
  readonly A2: number;
  readonly D3: number;
  readonly F3: number;
  readonly G3: number;
  readonly A3: number;
  readonly C4: number;
  readonly D4: number;
  readonly F4: number;
  readonly G4: number;
  readonly A4: number;
  readonly C5: number;
  readonly D5: number;
}

export interface PentatonicATable {
  readonly A3: number;
  readonly C4: number;
  readonly D4: number;
  readonly E4: number;
  readonly G4: number;
  readonly A4: number;
  readonly C5: number;
  readonly E5: number;
}

/**
 * Primary Nocturnal Key — D minor pentatonic (D 羽调式, F 宫系统: D, F, G, A, C),
 * equal-temperament A4 = 440Hz.
 */
export const PENTATONIC_D_HZ: PentatonicDTable = Object.freeze({
  D2: 73.42,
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
});

/**
 * Boss / Deep-Floor Modulation Key — A minor pentatonic (A 羽调式, C 宫系统: A, C, D, E, G),
 * equal-temperament A4 = 440Hz.
 */
export const PENTATONIC_A_HZ: PentatonicATable = Object.freeze({
  A3: 220.0,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  E5: 659.26,
});

export const AUDIO_GAIN_DEFAULTS = {
  master: 0.55,
  sfx: 0.7,
  ambience: 0.25,
  throttleMs: 45,
} as const;

export interface AudioEngineOptions {
  readonly masterVolume?: number;
  readonly muted?: boolean;
  readonly reducedStimulus?: boolean;
  readonly createContext?: () => AudioContext | null;
}

/** Deliberate tritone partner for `bind-fail` (A2 110.00Hz + Eb3 155.56Hz), strictly lowpassed. */
const TRITONE_EB3_HZ = 155.56;

/** Upper D-minor pentatonic harmonics for the crystalline bronze-jade `unlock-chime` ("叮"). */
const UNLOCK_CHIME_D5_HZ = PENTATONIC_D_HZ.D5; // 587.33Hz fundamental
const UNLOCK_CHIME_A5_HZ = 880.0; // A5 fifth (A4 * 2)
const UNLOCK_CHIME_D6_HZ = 1174.66; // D6 crystalline bell overtone (D5 * 2)

/** Safe positive gain floor for exponential WebAudio ramps (-80 dB). */
const MIN_EXP_GAIN = 0.0001;

/** Heavy damage threshold used to differentiate `hit-heavy` from `hit-light` on neutral hits. */
const HEAVY_HIT_VALUE_THRESHOLD = 20;

/** Maximum allowed delay horizon for scheduled SFX cues & elemental voices (seconds). */
const MAX_SFX_DELAY_SEC = 0.85;

/** Delay horizon, anti-spam minimum gap, and nominal voice span for `playSecretRevealSfx` (seconds). */
const MAX_SECRET_REVEAL_DELAY_SEC = 1.5;
const SECRET_REVEAL_MIN_GAP_SEC = 0.16;
const SECRET_REVEAL_TOTAL_DURATION_SEC = 0.405;
const MAX_ACTIVE_SECRET_REVEAL_ENTRIES = 8;

/** Shared cross-cue & elemental combat onset collision window and deterministic micro-stagger step (seconds). */
const COMBAT_ONSET_COLLISION_SEC = 0.02;
const COMBAT_ONSET_STAGGER_STEP_SEC = 0.022;
const MAX_COMBAT_ONSET_ENTRIES = 32;
const MAX_ONSET_STAGGER_STEPS = Math.ceil(MAX_SFX_DELAY_SEC / COMBAT_ONSET_STAGGER_STEP_SEC);
/** Extra attenuation applied when onset micro-stagger hits MAX_SFX_DELAY_SEC and must collide. */
const HORIZON_COLLISION_GAIN_SCALE = 0.7;

function pruneTimestampListInPlace(list: number[], pruneRef: number, maxAgeSec: number): void {
  let writeIdx = 0;
  for (let i = 0; i < list.length; i++) {
    const ts = list[i];
    if (ts !== undefined && pruneRef - ts + 1e-6 < maxAgeSec) {
      list[writeIdx] = ts;
      writeIdx += 1;
    }
  }
  list.length = writeIdx;
}

/** Deduplication windows suppressing redundant `duckAmbience` ramps on overlapping elemental AoE bursts. */
const ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC = 0.09;
/** Mid-ramp deduplication window covering the 0.20s deep-duck attack ramp for lookahead/staggered hero cues. */
const DEEP_DUCK_DEDUPE_WINDOW_SEC = 0.22;
const SAME_BEAT_DUCK_DEDUPE_WINDOW_SEC = 0.02;

/** Rapid cues subjected to 45ms throttle and subtle ±3% pitch variation. */
const THROTTLED_CUES: ReadonlySet<SfxCueId> = new Set([
  'footstep',
  'hit-light',
  'ui-click',
]);

interface CueAntiStackPolicy {
  readonly collisionWindowSec: number;
  readonly capWindowSec: number;
  readonly staggerStepSec: number;
  readonly maxVoicesInWindow: number;
  readonly maxDistinctElementVoicesInWindow: number;
  readonly overlapGainScales: readonly number[];
  readonly detuneRatios: readonly number[];
  readonly registersCombatAccent: boolean;
  readonly suppressesDuplicateDuck: boolean;
  readonly participatesInCrossCueStagger: boolean;
}

type ClanPayoffCueKey = 'clan-echo' | 'clan-ember' | 'clan-corrode' | 'clan-seal';

type AntiStackCueKey = SfxCueId | 'level-up' | 'clan-payoff';

const HERO_ANTI_STACK_KEYS: readonly AntiStackCueKey[] = Object.freeze([
  'boss-gong',
  'level-up',
  'bind-success',
  'unlock-chime',
  'unit-defeat',
]);

const CLAN_PAYOFF_ANTI_STACK_POLICY: CueAntiStackPolicy = Object.freeze({
  collisionWindowSec: 0.045,
  capWindowSec: 0.18,
  staggerStepSec: 0.048,
  maxVoicesInWindow: 3,
  maxDistinctElementVoicesInWindow: 3,
  overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
  detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
  registersCombatAccent: true,
  suppressesDuplicateDuck: false,
  participatesInCrossCueStagger: true,
});

/**
 * Deterministic anti-stacking policies for high-impact combat, status, healing & hero cues.
 * Uncontended single calls keep unity gain (1.0), unity pitch (1.0), and zero stagger;
 * same-sample or <45ms overlapping calls micro-stagger, gently attenuate, and micro-detune
 * to prevent phase-locked clipping and redundant ambience ducking ramps.
 */
const CUE_ANTI_STACK_POLICIES: Readonly<Partial<Record<AntiStackCueKey, CueAntiStackPolicy>>> =
  Object.freeze({
    'unit-defeat': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.065,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.66, 0.5]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'hit-crit': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.18,
      staggerStepSec: 0.05,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'hit-heavy': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.18,
      staggerStepSec: 0.05,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 5,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56, 0.48, 0.42]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986, 1.021, 0.979]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'shield-break': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.18,
      staggerStepSec: 0.05,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'weakness-add': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.18,
      staggerStepSec: 0.05,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: false,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    heal: Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.18,
      staggerStepSec: 0.05,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'unit-swap': Object.freeze({
      collisionWindowSec: 0.04,
      capWindowSec: 0.22,
      staggerStepSec: 0.045,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: false,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'bind-success': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.065,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.62]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'boss-gong': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.25,
      staggerStepSec: 0.075,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.58]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'unlock-chime': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.06,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.64]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'level-up': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.065,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.62]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: true,
      participatesInCrossCueStagger: true,
    }),
    'bind-cast': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.055,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.68]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'bind-fail': Object.freeze({
      collisionWindowSec: 0.045,
      capWindowSec: 0.22,
      staggerStepSec: 0.055,
      maxVoicesInWindow: 2,
      maxDistinctElementVoicesInWindow: 2,
      overlapGainScales: Object.freeze([1.0, 0.68]),
      detuneRatios: Object.freeze([1.0, 1.014]),
      registersCombatAccent: true,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: true,
    }),
    'clan-payoff': CLAN_PAYOFF_ANTI_STACK_POLICY,
    'card-flip': Object.freeze({
      collisionWindowSec: 0.04,
      capWindowSec: 0.16,
      staggerStepSec: 0.045,
      maxVoicesInWindow: 3,
      maxDistinctElementVoicesInWindow: 3,
      overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
      detuneRatios: Object.freeze([1.0, 1.014, 0.986]),
      registersCombatAccent: false,
      suppressesDuplicateDuck: false,
      participatesInCrossCueStagger: false,
    }),
  });

interface CueStackEntry {
  readonly requestedSec: number;
  readonly scheduledSec: number;
  readonly elementKey: string;
}

interface CueAntiStackPlan {
  readonly allowed: boolean;
  readonly requestedSec: number;
  readonly effectiveSec: number;
  readonly gainScale: number;
  readonly detuneRatio: number;
  readonly shouldDuck: boolean;
  readonly policy: CueAntiStackPolicy | undefined;
  readonly elementKey: string;
}

/** 5-partial inharmonic bronze temple gong ratios (`docs/ART.md` §8.3). */
const BOSS_GONG_PARTIALS: readonly {
  readonly ratio: number;
  readonly weight: number;
  readonly endFactor: number;
  readonly decaySec: number;
}[] = Object.freeze([
  Object.freeze({ ratio: 1.0, weight: 0.36, endFactor: 0.65, decaySec: 1.8 }),
  Object.freeze({ ratio: 1.41, weight: 0.26, endFactor: 0.42, decaySec: 1.65 }),
  Object.freeze({ ratio: 2.13, weight: 0.18, endFactor: 0.22, decaySec: 1.45 }),
  Object.freeze({ ratio: 2.91, weight: 0.12, endFactor: 0.12, decaySec: 1.2 }),
  Object.freeze({ ratio: 3.85, weight: 0.08, endFactor: 0.06, decaySec: 0.95 }),
]);

/** Hoisted immutable note/partial tables eliminating per-cue array & descriptor allocations. */
const SHIELD_BREAK_CHIMES_HZ: readonly number[] = Object.freeze([
  PENTATONIC_D_HZ.D5,
  PENTATONIC_D_HZ.C5,
  PENTATONIC_D_HZ.A4,
]);

const WEAKNESS_ADD_STEPS: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly peak: number;
  readonly decay: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.G3, offset: 0, peak: 0.042, decay: 0.11 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.D3, offset: 0.055, peak: 0.05, decay: 0.15 }),
]);

const HEAL_NOTES: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly peak: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.F4, offset: 0, attackSec: 0.012, decaySec: 0.36, peak: 0.04 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.A4, offset: 0.055, attackSec: 0.014, decaySec: 0.41, peak: 0.046 }),
]);

const UNIT_DEFEAT_TOLL_NOTES: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly peak: number;
  readonly decay: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.G3, offset: 0, peak: 0.125, decay: 0.28 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.D3, offset: 0.075, peak: 0.15, decay: 0.42 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.A2, offset: 0.16, peak: 0.22, decay: 0.68 }),
]);

/**
 * Exact linear factorization constants for `bind-cast` (0.56*D4 + 0.44*A4 -> 0.56*(D4 + (0.44/0.56)*A4)):
 * folds the primary static mix GainNode into `swellGain` with mathematically identical gain curves.
 */
const BIND_CAST_PRIMARY_MIX = 0.56;
const BIND_CAST_SECONDARY_MIX_RATIO = 0.44 / BIND_CAST_PRIMARY_MIX;
const BIND_CAST_MIN_EXP_GAIN = MIN_EXP_GAIN * BIND_CAST_PRIMARY_MIX;

const BIND_SUCCESS_ARPEGGIO: readonly {
  readonly freq: number;
  readonly amp: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.D4, amp: 0.103 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.G4, amp: 0.116 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.A4, amp: 0.13 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.D5, amp: 0.154 }),
]);

const CARD_FLIP_TONES: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly peak: number;
  readonly decay: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.D4, offset: 0, peak: 0.048, decay: 0.092 }),
  Object.freeze({ freq: PENTATONIC_D_HZ.A4, offset: 0.018, peak: 0.042, decay: 0.092 }),
]);

const UNLOCK_CHIME_PARTIALS: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly peak: number;
  readonly decaySec: number;
}[] = Object.freeze([
  Object.freeze({ freq: UNLOCK_CHIME_D5_HZ, offset: 0, peak: 0.145, decaySec: 0.72 }),
  Object.freeze({ freq: UNLOCK_CHIME_A5_HZ, offset: 0.008, peak: 0.095, decaySec: 0.65 }),
  Object.freeze({ freq: UNLOCK_CHIME_D6_HZ, offset: 0.004, peak: 0.068, decaySec: 0.56 }),
]);

const SECRET_REVEAL_SHIMMER_NOTES: readonly {
  readonly freq: number;
  readonly offset: number;
  readonly attack: number;
  readonly peak: number;
}[] = Object.freeze([
  Object.freeze({ freq: PENTATONIC_D_HZ.D5, offset: 0.045, attack: 0.01, peak: 0.062 }),
  Object.freeze({ freq: UNLOCK_CHIME_A5_HZ, offset: 0.105, attack: 0.012, peak: 0.05 }),
]);

/** Ambient guqin harmonic note pools (clear & upper-mid nocturnal registers). */
const AMBIENCE_NOTES_NORMAL_HZ: readonly number[] = [
  PENTATONIC_D_HZ.A3,
  PENTATONIC_D_HZ.C4,
  PENTATONIC_D_HZ.D4,
  PENTATONIC_D_HZ.F4,
  PENTATONIC_D_HZ.G4,
  PENTATONIC_D_HZ.A4,
  PENTATONIC_D_HZ.C5,
  PENTATONIC_D_HZ.D5,
];

const AMBIENCE_NOTES_BOSS_HZ: readonly number[] = [
  PENTATONIC_A_HZ.A3,
  PENTATONIC_A_HZ.C4,
  PENTATONIC_A_HZ.D4,
  PENTATONIC_A_HZ.E4,
  PENTATONIC_A_HZ.G4,
  PENTATONIC_A_HZ.A4,
  PENTATONIC_A_HZ.C5,
  PENTATONIC_A_HZ.E5,
];

/** Subtle pure-presentation WuXing filter bias (never alters pentatonic pitch or hard lowpass caps). */
const ELEMENT_FILTER_BIAS: Readonly<Record<ElementId, number>> = {
  metal: 1.1,
  wood: 1.02,
  water: 0.96,
  fire: 1.07,
  earth: 0.89,
};

/**
 * Stage-2 tactical `unit-swap` jade-stone landing chime pitches in D minor pentatonic:
 * `earth` lowest/most grounded (D4) < `water` (F4) < `wood` (G4) < `fire` (A4) < `metal` crispest/highest (D5).
 */
const UNIT_SWAP_LANDING_PITCH_HZ: Readonly<Record<ElementId, number>> = Object.freeze({
  earth: PENTATONIC_D_HZ.D4,
  water: PENTATONIC_D_HZ.F4,
  wood: PENTATONIC_D_HZ.G4,
  fire: PENTATONIC_D_HZ.A4,
  metal: PENTATONIC_D_HZ.D5,
});

/** Crisp high-Q jade/stone landing tick bandpass center frequencies (Hz) by element. */
const UNIT_SWAP_TICK_FREQ_HZ: Readonly<Record<ElementId, number>> = Object.freeze({
  earth: 1520,
  water: 1960,
  wood: 2240,
  fire: 2560,
  metal: 3180,
});

/** Calm (`reducedStimulus`) peak gain attenuation & HF lowpass softening for combat audio. */
const CALM_COMBAT_GAIN_SCALE = 0.78;
const CALM_COMBAT_FILTER_SCALE = 0.72;
const CALM_SHIELD_BREAK_LP_SCALE = 0.55;
/** Nocturnal ambience bed & guqin harmonic targets for normal vs calm (`reducedStimulus`) mode. */
const AMBIENCE_FILTER_CENTER_HZ = 300;
const AMBIENCE_BED_GAIN_NORMAL = 0.035;
const AMBIENCE_BED_GAIN_CALM = 0.015;
const AMBIENCE_LFO_DEPTH_NORMAL_HZ = 120;
const AMBIENCE_LFO_DEPTH_CALM_HZ = 0;
const AMBIENCE_GUQIN_LP_NORMAL_HZ = 1800;
const AMBIENCE_GUQIN_CALM_GAIN_SCALE = 0.45;
const AMBIENCE_CALM_RAMP_SEC = 0.25;
/** WuXing-tinted jade-bell lowpass base cutoff and hard ceiling for `heal` (Hz). */
const HEAL_BASE_LP_HZ = 1800;
const HEAL_MAX_LP_HZ = 2200;
/** WuXing-tinted bronze-jade resonance lowpass base cutoff and hard ceiling for `bind-success` (Hz). */
const BIND_SUCCESS_BASE_LP_HZ = 3400;
const BIND_SUCCESS_MAX_LP_HZ = 3800;
/** WuXing-tinted lowpass base cutoffs & hard ceilings for the 4 clan payoff voices (Hz). */
const CLAN_ECHO_BASE_LP_HZ = 2200;
const CLAN_ECHO_MAX_LP_HZ = 2500;
const CLAN_EMBER_BASE_LP_HZ = 1250;
const CLAN_EMBER_MAX_LP_HZ = 1450;
const CLAN_CORRODE_BASE_LP_HZ = 980;
const CLAN_CORRODE_MAX_LP_HZ = 1150;
const CLAN_SEAL_BASE_LP_HZ = 1100;
const CLAN_SEAL_MAX_LP_HZ = 1280;
const CALM_ELEMENTAL_LOWPASS_HZ: Readonly<Record<ElementId, number>> = Object.freeze({
  metal: 2400,
  wood: 1150,
  water: 2200,
  fire: 1400,
  earth: 420,
});

interface AudioContextConstructorHost {
  readonly AudioContext?: new () => AudioContext;
  readonly webkitAudioContext?: new () => AudioContext;
}

interface ThrottleStamp {
  readonly ctxTimeSec: number;
  readonly baseCtxSec: number;
  readonly wallTimeMs: number;
}

interface TrackedVoice {
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  readonly startSec: number;
  remainingSources: number;
  disposed: boolean;
}

interface ActiveSecretRevealEntry {
  readonly voice: TrackedVoice;
  readonly startSec: number;
  readonly endSec: number;
}

interface AmbienceBedNodes {
  readonly noiseSource: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly lfo: OscillatorNode;
  readonly lfoGain: GainNode;
  readonly bedGain: GainNode;
}

interface AmbienceDuckKnot {
  readonly time: number;
  readonly value: number;
  readonly kind: 'set' | 'linear';
}

function clampUnit(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function createPresentationRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Node was already disconnected or context closed.
  }
}

function safeStop(source: AudioScheduledSourceNode): void {
  try {
    source.stop();
  } catch {
    // Source was not started, already stopped, or context closed.
  }
}

function safeCloseContext(ctx: AudioContext): void {
  if (ctx.state === 'closed' || typeof ctx.close !== 'function') {
    return;
  }
  try {
    const closeResult = ctx.close();
    if (closeResult !== undefined && typeof closeResult.catch === 'function') {
      closeResult.catch(() => {
        // Ignore async close errors during shutdown or failed init rollback.
      });
    }
  } catch {
    // Ignore synchronous close errors.
  }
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

/**
 * Cancels future automation on `param` and explicitly anchors the current held value at `now`.
 * Without an explicit `setValueAtTime` anchor after `cancelAndHoldAtTime`, WebAudio starts any
 * subsequent `linearRampToValueAtTime` from `t = 0` or the end of the previous finished ramp
 * whenever no automation curve spans across `now`, producing an audible single-sample step click.
 */
function anchorAndCancelParam(param: AudioParam, now: number, fallback: number): void {
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(now);
    const held = Number.isFinite(param.value) ? Math.max(0, param.value) : fallback;
    setParamValue(param, held, now);
  } else {
    const current = Number.isFinite(param.value) ? Math.max(0, param.value) : fallback;
    if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(now);
    }
    setParamValue(param, current, now);
  }
}

function getElementFilterMultiplier(element: ElementId | undefined): number {
  if (!isValidElementId(element)) {
    return 1.0;
  }
  return ELEMENT_FILTER_BIAS[element];
}

function clampFilterHz(ctx: AudioContext, hz: number): number {
  const sr = ctx.sampleRate;
  const nyqCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;
  const safeHz = Number.isFinite(hz) && hz > 0 ? hz : 1000;
  const clamped = Math.min(nyqCap, Math.max(20, safeHz));
  return nyqCap <= MIN_EXP_GAIN
    ? Math.max(Number.MIN_VALUE, nyqCap)
    : Math.max(MIN_EXP_GAIN, clamped);
}

function createDefaultAudioContext(): AudioContext | null {
  if (typeof globalThis === 'undefined') {
    return null;
  }
  const host = globalThis as unknown as AudioContextConstructorHost;
  const Ctor = host.AudioContext ?? host.webkitAudioContext;
  if (typeof Ctor !== 'function') {
    return null;
  }
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function generateWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const sampleRate =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  if (typeof buffer.getChannelData === 'function') {
    const channel = buffer.getChannelData(0);
    let state = 0x57484954 >>> 0;
    const n = channel.length;
    for (let i = 0; i < n; i++) {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      channel[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    }
  }
  return buffer;
}

/**
 * Generates a seamless loopable mono pink-noise buffer using Paul Kellet's
 * 7-pole -3dB/octave filter with cosine crossfade loop boundaries.
 */
function generatePinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const sampleRate =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
  const length = Math.max(1, Math.round(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  if (typeof buffer.getChannelData !== 'function') {
    return buffer;
  }

  const channel = buffer.getChannelData(0);
  const n = channel.length;
  const fadeLen = Math.min(2048, Math.floor(length / 8));
  let state = 0x50494e4b >>> 0;

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  // Warm up filter state to eliminate startup transient
  for (let i = 0; i < 256; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const white = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    b6 = white * 0.115926;
  }

  for (let i = 0; i < n; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const white = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    channel[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
  }

  // Generate overlap tail inline and apply equal-power cosine/sine crossfade for click-free looping
  let sum = 0;
  const fadeDenom = fadeLen - 1;
  for (let i = 0; i < fadeLen; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const white = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const tailSample = Math.fround(b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362);
    b6 = white * 0.115926;
    const phase = fadeLen > 1 ? (i / fadeDenom) * (Math.PI * 0.5) : Math.PI * 0.5;
    channel[i] = (channel[i] ?? 0) * Math.sin(phase) + tailSample * Math.cos(phase);
    if (i < n) {
      sum += channel[i] ?? 0;
    }
  }

  // Compute post-crossfade DC mean, remove DC offset, and normalize safely inside [-0.9, 0.9]
  for (let i = fadeLen; i < n; i++) {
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

  return buffer;
}

interface CachedContextNoiseBuffers {
  readonly sampleRate: number;
  readonly whiteNoiseBuffer: AudioBuffer;
  readonly pinkNoiseBuffer: AudioBuffer;
}

/**
 * Per-`AudioContext` WeakMap cache for deterministic white (1.5s) and pink (4.0s) noise buffers.
 * Automatically GC-collectable when a context is dropped and explicitly evicted on `dispose()`.
 */
const CONTEXT_NOISE_BUFFERS = new WeakMap<AudioContext, CachedContextNoiseBuffers>();

function getOrCreateContextNoiseBuffers(ctx: AudioContext): CachedContextNoiseBuffers {
  const sampleRate =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
  const cached = CONTEXT_NOISE_BUFFERS.get(ctx);
  if (cached !== undefined && cached.sampleRate === sampleRate) {
    return cached;
  }
  const created: CachedContextNoiseBuffers = {
    sampleRate,
    whiteNoiseBuffer: generateWhiteNoiseBuffer(ctx, 1.5),
    pinkNoiseBuffer: generatePinkNoiseBuffer(ctx, 4.0),
  };
  CONTEXT_NOISE_BUFFERS.set(ctx, created);
  return created;
}

function evictContextNoiseBuffers(ctx: AudioContext): void {
  CONTEXT_NOISE_BUFFERS.delete(ctx);
}

/**
 * Pure presentation mapper from immutable `BattleEventView` telemetry to a procedural `SfxCueId`.
 * Returns `null` for silent events (e.g. `miss`).
 */
export function mapBattleEventToSfx(
  event: Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'>,
): SfxCueId | null {
  if (event == null || typeof event !== 'object') {
    return null;
  }
  const kind: BattleEventKind = event.kind;
  switch (kind) {
    case 'crit':
      return 'hit-crit';
    case 'hit':
      if (event.effectiveness === 'advantage') {
        return 'hit-crit';
      }
      if (event.effectiveness === 'disadvantage') {
        return 'hit-light';
      }
      if (
        event.value !== null &&
        Number.isFinite(event.value) &&
        event.value >= HEAVY_HIT_VALUE_THRESHOLD
      ) {
        return 'hit-heavy';
      }
      return 'hit-light';
    case 'miss':
      return null;
    case 'shield_break':
      return 'shield-break';
    case 'weakness_add':
    case 'corrode_tick':
      return 'weakness-add';
    case 'echo_discharge':
    case 'ember_recoil':
      return 'hit-light';
    case 'heal':
      return 'heal';
    case 'bind_attempt':
      return 'bind-cast';
    case 'bind_success':
      return 'bind-success';
    case 'bind_fail_rage':
      return 'bind-fail';
    case 'swap':
      return 'unit-swap';
    case 'boss_intro':
      return 'boss-gong';
    default: {
      const exhaustiveCheck: never = kind;
      void exhaustiveCheck;
      return null;
    }
  }
}

function resolveClanPayoffCueKey(
  event: (Pick<BattleEventView, 'kind'> & { readonly label?: string | null }) | null | undefined,
): ClanPayoffCueKey | null {
  if (event == null || typeof event !== 'object') {
    return null;
  }
  switch (event.kind) {
    case 'echo_discharge':
      return 'clan-echo';
    case 'ember_recoil':
      return 'clan-ember';
    case 'corrode_tick':
      return 'clan-corrode';
    case 'weakness_add':
      return typeof event.label === 'string' && event.label.trimStart().startsWith('印')
        ? 'clan-seal'
        : null;
    default:
      return null;
  }
}

/**
 * Procedural WebAudio engine for Nightcodex (夜谱).
 * Manages lazy unlocking, bus gain staging, compressor protection, cue throttling,
 * ambience ducking, cached noise buffers, and leak-free node disposal.
 */
export class NightcodexAudio {
  private readonly createContextFn: (() => AudioContext | null) | undefined;
  private readonly rng: () => number;

  private static readonly MAX_STATIC_SFX_FILTERS = 32;
  private static readonly MAX_STATIC_SFX_FILTER_SEEN_KEYS = 128;

  private ctx: AudioContext | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private staticSfxFilterCtx: AudioContext | null = null;
  private staticSfxFilterDest: GainNode | null = null;
  private readonly staticSfxFilters = new Map<string, BiquadFilterNode>();
  private readonly staticSfxFilterSeenKeys = new Set<string>();
  private pendingStaticFilterPromotions: Array<{
    readonly key: string;
    readonly filter: BiquadFilterNode;
  }> | null = null;
  private pendingStaticFilterSeenKeys: string[] | null = null;
  private pendingStaticFilterSeenEpoch = 0;
  private staticFilterTxDepth = 0;
  private staticFilterEpoch = 0;

  private readonly onsetScratch: { effectiveSec: number; collided: boolean } = {
    effectiveSec: 0,
    collided: false,
  };
  private activeElementalCtx: AudioContext | null = null;
  private activeElementalDest: GainNode | null = null;
  private activeElementalNodes: AudioNode[] | null = null;
  private activeElementalStartSec = 0;
  private readonly boundAcquireElementalStaticFilter = (
    type: BiquadFilterType,
    freqHz: number,
    q: number,
    filterStartSec?: number,
  ): BiquadFilterNode => {
    const ctx = this.activeElementalCtx;
    const dest = this.activeElementalDest;
    const nodes = this.activeElementalNodes;
    if (ctx === null || dest === null || nodes === null) {
      throw new Error('Elemental static filter requested outside active voice transaction');
    }
    return this.getOrCreateStaticSfxFilter(
      ctx,
      dest,
      type,
      freqHz,
      q,
      filterStartSec ?? this.activeElementalStartSec,
      nodes,
    );
  };

  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  private unlocked = false;
  private disposed = false;
  private hasObservedRunning = false;
  private muted: boolean;
  private reducedStimulus: boolean;
  private masterVolume: number;

  private readonly lastCueTime = new Map<SfxCueId, ThrottleStamp[]>();
  private readonly cueStackEntries = new Map<AntiStackCueKey, CueStackEntry[]>();
  private lastCueStackCtxSec = 0;
  private readonly combatOnsetTimesSec: number[] = [];
  private readonly elementalOnsetTimesSec: number[] = [];
  private lastCombatOnsetCtxSec = 0;
  private readonly recentElementalDuckTimesSec: number[] = [];
  private readonly recentDeepDuckTimesSec: number[] = [];
  private readonly activeVoices = new Set<TrackedVoice>();
  private readonly combatLimiter = new CombatBurstLimiter();
  private readonly ambienceDuckKnots: AmbienceDuckKnot[] = [];
  private lastDuckCtxSec = 0;

  private readonly recentSecretRevealTimesSec: number[] = [];
  private lastSecretRevealCtxSec = 0;
  private readonly activeSecretRevealEntries: ActiveSecretRevealEntry[] = [];

  private ambienceRunning = false;
  private ambienceMode: AmbienceMode = 'normal';
  private ambienceSessionId = 0;
  private ambienceBed: AmbienceBedNodes | null = null;
  private ambienceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private readonly ambienceVoices = new Set<TrackedVoice>();
  private lastAmbienceNoteHz: number | null = null;

  constructor(options?: AudioEngineOptions) {
    this.createContextFn = options?.createContext;
    this.rng = createPresentationRng(0x4e434155);
    const initialVol = options?.masterVolume;
    this.masterVolume =
      initialVol !== undefined && Number.isFinite(initialVol)
        ? clampUnit(initialVol)
        : AUDIO_GAIN_DEFAULTS.master;
    this.muted = Boolean(options?.muted ?? false);
    this.reducedStimulus = Boolean(options?.reducedStimulus ?? false);
  }

  /**
   * Pre-creates the underlying `AudioContext`, master mixing graph, and deterministic
   * white/pink noise buffers during scene/floor initialization without calling `resume()`
   * or starting playback, so the player's first keypress never stalls on audio init.
   */
  public prewarm(): boolean {
    if (this.disposed) {
      return false;
    }

    if (this.ctx !== null) {
      return this.ctx.state !== 'closed';
    }

    const created = this.resolveContext();
    if (created === null || created.state === 'closed') {
      return false;
    }

    try {
      this.initializeGraph(created);
    } catch {
      evictContextNoiseBuffers(created);
      safeCloseContext(created);
      return false;
    }
    this.ctx = created;
    return true;
  }

  /**
   * Lazily constructs and unlocks the underlying `AudioContext` and master mixing graph.
   * Must be invoked from a user interaction handler in browsers; safely returns `false`
   * in headless environments where `AudioContext` is unavailable.
   */
  public unlock(): boolean {
    if (this.disposed) {
      return false;
    }

    if (this.ctx === null && !this.prewarm()) {
      return false;
    }

    if (this.ctx === null || this.ctx.state === 'closed') {
      this.unlocked = false;
      return false;
    }

    if (!this.attemptResume(this.ctx, true)) {
      this.unlocked = false;
      return false;
    }

    this.unlocked = true;
    return true;
  }

  public isUnlocked(): boolean {
    return (
      this.unlocked &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed'
    );
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    const next = Boolean(muted);
    if (this.muted === next) {
      return;
    }
    this.muted = next;
    this.applyMasterGain();
  }

  public toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public setMasterVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    this.masterVolume = clampUnit(volume);
    this.applyMasterGain();
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public setReducedStimulus(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.reducedStimulus === next) {
      return;
    }
    const wasReduced = this.reducedStimulus;
    this.reducedStimulus = next;
    if (
      !wasReduced &&
      this.reducedStimulus &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed'
    ) {
      const nowCtx = this.getSafeCurrentTime(this.ctx);
      const cancelCutoffSec = nowCtx + 0.02;
      for (const voice of [...this.activeVoices]) {
        if (this.ambienceVoices.has(voice)) {
          continue;
        }
        if (Number.isFinite(voice.startSec) && voice.startSec > cancelCutoffSec + 1e-6) {
          this.disposeVoice(voice);
        }
      }
      this.pruneSecretRevealEntries(nowCtx);
      this.pruneFutureScheduledStateAfter(nowCtx, cancelCutoffSec);
    }
    this.applyAmbienceReducedStimulus();
  }

  public isReducedStimulus(): boolean {
    return this.reducedStimulus;
  }

  /**
   * Plays a procedural SFX cue through the `sfxGain -> masterGain -> compressor -> destination` chain.
   * Returns `false` if locked, disposed, muted, or throttled.
   */
  public playCue(
    cue: SfxCueId,
    options?: {
      readonly element?: ElementId;
      readonly variant?: 'focus' | 'confirm';
      readonly delaySec?: number;
      readonly reducedStimulus?: boolean;
    },
  ): boolean {
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const nowCtx = this.getSafeCurrentTime(ctx);
    const rawDelay = options?.delaySec;
    const delaySec =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, rawDelay))
        : 0;
    const scheduledSec = nowCtx + delaySec;
    const shouldThrottle = THROTTLED_CUES.has(cue);
    if (shouldThrottle && this.isCueThrottled(cue, scheduledSec, nowCtx)) {
      return false;
    }

    const element = options?.element;
    const variant = options?.variant ?? 'focus';
    const isCalm = this.reducedStimulus || options?.reducedStimulus === true;
    const policy =
      typeof cue === 'string' &&
      Object.prototype.hasOwnProperty.call(CUE_ANTI_STACK_POLICIES, cue)
        ? CUE_ANTI_STACK_POLICIES[cue]
        : undefined;
    let stackPlan: CueAntiStackPlan | null = null;
    let effectiveSec = scheduledSec;
    let gainScale = 1.0;
    let detuneRatio = 1.0;
    let shouldDuck = true;
    if (policy !== undefined) {
      stackPlan = this.planCueAntiStack(cue, scheduledSec, nowCtx, element, policy);
      if (!stackPlan.allowed || stackPlan.gainScale <= 0) {
        return false;
      }
      effectiveSec = stackPlan.effectiveSec;
      gainScale = stackPlan.gainScale;
      detuneRatio = stackPlan.detuneRatio;
      shouldDuck = stackPlan.shouldDuck;
    }
    let recordedThrottleSec = scheduledSec;

    try {
      switch (cue) {
        case 'footstep':
          this.playFootstep(ctx, sfxGain, effectiveSec, isCalm);
          break;
        case 'ui-click':
          this.playUiClick(ctx, sfxGain, effectiveSec, variant, isCalm);
          break;
        case 'hit-light': {
          const onset = this.resolveCombatOnsetMicroStagger(effectiveSec, nowCtx);
          const hitLightSec = onset.effectiveSec;
          const hitLightCollided = onset.collided;
          if (shouldThrottle && this.isCueThrottled(cue, hitLightSec, nowCtx)) {
            return false;
          }
          recordedThrottleSec = hitLightSec;
          const hitLightGainScale = hitLightCollided
            ? gainScale * HORIZON_COLLISION_GAIN_SCALE
            : gainScale;
          if (hitLightGainScale <= 0) {
            return false;
          }
          this.playHitLight(
            ctx,
            sfxGain,
            hitLightSec,
            element,
            hitLightGainScale,
            detuneRatio,
            isCalm,
          );
          this.recordCombatCueOnset(hitLightSec, nowCtx);
          break;
        }
        case 'hit-heavy':
          this.playHitHeavy(ctx, sfxGain, effectiveSec, gainScale, element, detuneRatio, isCalm);
          break;
        case 'hit-crit':
          this.playHitCrit(ctx, sfxGain, effectiveSec, element, gainScale, detuneRatio, isCalm);
          break;
        case 'shield-break':
          this.playShieldBreak(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            gainScale,
            detuneRatio,
            shouldDuck,
            isCalm,
          );
          break;
        case 'weakness-add':
          this.playWeaknessAdd(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            gainScale,
            detuneRatio,
            isCalm,
          );
          break;
        case 'heal':
          this.playHeal(ctx, sfxGain, effectiveSec, element, gainScale, detuneRatio, isCalm);
          break;
        case 'unit-swap':
          this.playUnitSwap(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, element, isCalm);
          break;
        case 'unit-defeat':
          this.playUnitDefeat(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, shouldDuck, isCalm);
          break;
        case 'bind-cast':
          this.playBindCast(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, isCalm);
          break;
        case 'bind-success':
          this.playBindSuccess(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            gainScale,
            detuneRatio,
            shouldDuck,
            isCalm,
          );
          break;
        case 'bind-fail':
          this.playBindFail(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, isCalm);
          break;
        case 'boss-gong':
          this.playBossGong(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, shouldDuck, isCalm);
          break;
        case 'card-flip':
          this.playCardFlip(ctx, sfxGain, effectiveSec, gainScale, detuneRatio, isCalm);
          break;
        case 'unlock-chime':
          this.playUnlockChime(
            ctx,
            sfxGain,
            effectiveSec,
            gainScale,
            detuneRatio,
            shouldDuck,
            isCalm,
          );
          break;
        default: {
          const exhaustiveCheck: never = cue;
          void exhaustiveCheck;
          return false;
        }
      }
      if (shouldThrottle) {
        this.recordCueTime(cue, recordedThrottleSec, nowCtx);
      }
      if (stackPlan !== null && stackPlan.policy !== undefined) {
        this.commitCueAntiStack(cue, stackPlan, nowCtx);
      }
      return true;
    } catch {
      return false;
    }
  }

  public playBattleEvent(
    event: Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'> & {
      readonly label?: string | null;
    },
    element?: ElementId,
    delaySec?: number,
  ): boolean {
    if (event == null || typeof event !== 'object') {
      return false;
    }
    const clanKey = resolveClanPayoffCueKey(event);
    if (clanKey !== null) {
      return this.playClanPayoffCue(clanKey, element, delaySec);
    }
    const cue = mapBattleEventToSfx(event);
    if (cue === null) {
      return false;
    }
    if (element !== undefined && delaySec !== undefined) {
      return this.playCue(cue, { element, delaySec });
    }
    if (element !== undefined) {
      return this.playCue(cue, { element });
    }
    if (delaySec !== undefined) {
      return this.playCue(cue, { delaySec });
    }
    return this.playCue(cue, undefined);
  }

  private playClanPayoffCue(
    clanKey: ClanPayoffCueKey,
    element?: ElementId,
    delaySec?: number,
  ): boolean {
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const nowCtx = this.getSafeCurrentTime(ctx);
    const safeDelay =
      typeof delaySec === 'number' && Number.isFinite(delaySec)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, delaySec))
        : 0;
    const scheduledSec = nowCtx + safeDelay;

    const stackPlan = this.planCueAntiStack(
      'clan-payoff',
      scheduledSec,
      nowCtx,
      element,
      CLAN_PAYOFF_ANTI_STACK_POLICY,
    );
    if (!stackPlan.allowed || stackPlan.gainScale <= 0) {
      return false;
    }
    const effectiveSec = stackPlan.effectiveSec;
    const isCalm = this.reducedStimulus;

    try {
      this.playClanPayoffVoice(
        ctx,
        sfxGain,
        clanKey,
        effectiveSec,
        element,
        stackPlan.gainScale,
        stackPlan.detuneRatio,
        isCalm,
      );
      this.commitCueAntiStack('clan-payoff', stackPlan, nowCtx);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Plays a procedural 5-element combat audio voice (`metal`, `wood`, `water`, `fire`, `earth`)
   * with burst concurrency rate-limiting and smooth overlapping gain scaling.
   * Returns `false` cleanly (spawning 0 nodes) when locked, muted, suspended, disposed,
   * rate-limited, or on synthesis error.
   */
  public playElementalCombatSfx(params: ElementalCombatSfxParams): boolean {
    if (
      params === null ||
      params === undefined ||
      !isValidElementId(params.element) ||
      !this.canScheduleSfxNow() ||
      this.ctx === null ||
      this.sfxGain === null
    ) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const nowCtx = this.getSafeCurrentTime(ctx);
    const rawDelay = params.delaySec;
    const delaySec =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, rawDelay))
        : 0;
    const scheduledSec = nowCtx + delaySec;

    const stagger = this.resolveCombatOnsetMicroStagger(scheduledSec, nowCtx);
    const effectiveSec = stagger.effectiveSec;
    const staggerCollided = stagger.collided;
    const priority = resolveCombatPriority(params);
    const acquisition = this.combatLimiter.tryAcquire(
      params.element,
      effectiveSec,
      priority,
      nowCtx,
      scheduledSec,
    );
    if (!acquisition.allowed) {
      return false;
    }

    const isCalm = this.reducedStimulus;
    const effectiveGainScale = staggerCollided
      ? acquisition.gainScale * HORIZON_COLLISION_GAIN_SCALE
      : acquisition.gainScale;
    if (effectiveGainScale <= 0) {
      this.combatLimiter.rollbackLast(params.element, effectiveSec);
      return false;
    }

    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];
    const prevPromotions = this.pendingStaticFilterPromotions;
    const prevSeenKeys = this.pendingStaticFilterSeenKeys;
    const prevSeenEpoch = this.pendingStaticFilterSeenEpoch;
    const prevElCtx = this.activeElementalCtx;
    const prevElDest = this.activeElementalDest;
    const prevElNodes = this.activeElementalNodes;
    const prevElStartSec = this.activeElementalStartSec;
    this.pendingStaticFilterPromotions = null;
    this.pendingStaticFilterSeenKeys = null;
    this.pendingStaticFilterSeenEpoch = this.staticFilterEpoch;
    this.staticFilterTxDepth += 1;
    try {
      let voiceDest: GainNode = sfxGain;
      if (isCalm) {
        const calmGain = ctx.createGain();
        const calmLp = ctx.createBiquadFilter();
        nodes.push(calmGain, calmLp);
        calmGain.gain.value = CALM_COMBAT_GAIN_SCALE;
        setParamValue(calmGain.gain, CALM_COMBAT_GAIN_SCALE, effectiveSec);
        calmLp.type = 'lowpass';
        const calmCutoffHz = clampFilterHz(ctx, CALM_ELEMENTAL_LOWPASS_HZ[params.element]);
        calmLp.frequency.value = calmCutoffHz;
        setParamValue(calmLp.frequency, calmCutoffHz, effectiveSec);
        calmLp.Q.value = 0.707;
        calmGain.connect(calmLp);
        calmLp.connect(sfxGain);
        voiceDest = calmGain;
      } else {
        this.activeElementalCtx = ctx;
        this.activeElementalDest = voiceDest;
        this.activeElementalNodes = nodes;
        this.activeElementalStartSec = effectiveSec;
      }
      buildElementalCombatVoice({
        ctx,
        dest: voiceDest,
        startTimeSec: effectiveSec,
        whiteNoiseBuffer: this.whiteNoiseBuffer,
        pinkNoiseBuffer: this.pinkNoiseBuffer,
        rng: this.rng,
        sources,
        nodes,
        params,
        gainScale: effectiveGainScale,
        pitchDetuneRatio: acquisition.pitchDetuneRatio,
        ...(isCalm
          ? { reducedStimulus: true }
          : { acquireStaticFilter: this.boundAcquireElementalStaticFilter }),
      });
      this.commitVoiceTx(sources, nodes, false, effectiveSec);
    } catch {
      this.rollbackVoiceTx(sources, nodes);
      this.combatLimiter.rollbackLast(params.element, effectiveSec);
      return false;
    } finally {
      this.activeElementalCtx = prevElCtx;
      this.activeElementalDest = prevElDest;
      this.activeElementalNodes = prevElNodes;
      this.activeElementalStartSec = prevElStartSec;
      this.staticFilterTxDepth -= 1;
      this.pendingStaticFilterPromotions = prevPromotions;
      this.pendingStaticFilterSeenKeys = prevSeenKeys;
      this.pendingStaticFilterSeenEpoch = prevSeenEpoch;
    }

    this.recordElementalOnset(effectiveSec, nowCtx);

    if (
      (params.tier === 'ultimate' || params.isCrit === true) &&
      !this.shouldSuppressElementalDuck(scheduledSec, effectiveSec, nowCtx)
    ) {
      try {
        this.duckAmbience(effectiveSec, 0.72);
        this.recordElementalDuckTime(effectiveSec, nowCtx);
      } catch {
        // Non-fatal: the combat voice itself has already started cleanly.
      }
    }
    return true;
  }

  /**
   * Plays the celebratory 3-note ascending D-minor pentatonic level-up fanfare
   * (`D4 → A4 → D5`) and gently ducks the ambience bed.
   */
  public playLevelUpCue(delaySec?: number): boolean {
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const nowCtx = this.getSafeCurrentTime(ctx);
    const safeDelay =
      typeof delaySec === 'number' && Number.isFinite(delaySec)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, delaySec))
        : 0;
    const scheduledSec = nowCtx + safeDelay;

    const stackPlan = this.planCueAntiStack(
      'level-up',
      scheduledSec,
      nowCtx,
      undefined,
      CUE_ANTI_STACK_POLICIES['level-up'],
    );
    if (!stackPlan.allowed || stackPlan.gainScale <= 0) {
      return false;
    }
    const effectiveSec = stackPlan.effectiveSec;

    try {
      this.runTrackedVoice((sources, nodes) => {
        buildLevelUpVoice(
          {
            ctx,
            dest: sfxGain,
            startTimeSec: effectiveSec,
            whiteNoiseBuffer: this.whiteNoiseBuffer,
            pinkNoiseBuffer: this.pinkNoiseBuffer,
            rng: this.rng,
            sources,
            nodes,
          },
          {
            gainScale: stackPlan.gainScale,
            detuneRatio: stackPlan.detuneRatio,
            reducedStimulus: this.reducedStimulus,
          },
        );
      }, false, effectiveSec);
    } catch {
      return false;
    }

    this.commitCueAntiStack('level-up', stackPlan, nowCtx);

    if (stackPlan.shouldDuck) {
      try {
        this.duckAmbience(effectiveSec);
      } catch {
        // Non-fatal: the level-up fanfare has already started cleanly.
      }
    }
    return true;
  }

  /**
   * Plays the procedural secret-room crack-wall stone-crumble & hollow-chamber discovery reveal:
   * 1. Crisp bandpass-filtered stone fracture noise crunch (~90ms, swept 1100Hz -> 380Hz);
   * 2. Muted low stone-slab thump (155Hz -> 72Hz triangle, ~120ms);
   * 3. Soft hollow-chamber D-minor pentatonic discovery shimmer (D5 587.33Hz -> A5 880Hz, ~280ms).
   * Total summed peak entering `sfxGain` stays strictly < 0.30; spam-gated (`minGapSec = 0.16s`)
   * with single-active-voice protection so repeated wall bumps never stack.
   */
  public playSecretRevealSfx(options?: { readonly delaySec?: number }): boolean {
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const nowCtx = this.getSafeCurrentTime(ctx);
    const rawDelay = options?.delaySec;
    const delaySec =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(0, Math.min(MAX_SECRET_REVEAL_DELAY_SEC, rawDelay))
        : 0;
    const scheduledSec = nowCtx + delaySec;

    if (nowCtx + 1e-6 < this.lastSecretRevealCtxSec) {
      this.disposeAllSecretRevealVoices();
      this.recentSecretRevealTimesSec.length = 0;
    }
    this.lastSecretRevealCtxSec = nowCtx;
    this.pruneSecretRevealEntries(nowCtx);
    pruneTimestampListInPlace(
      this.recentSecretRevealTimesSec,
      Math.min(nowCtx, scheduledSec),
      SECRET_REVEAL_MIN_GAP_SEC + MAX_SECRET_REVEAL_DELAY_SEC,
    );

    if (
      this.hasOnsetCollision(
        this.recentSecretRevealTimesSec,
        scheduledSec,
        SECRET_REVEAL_MIN_GAP_SEC,
      )
    ) {
      return false;
    }

    let nextVoice: TrackedVoice;
    try {
      nextVoice = this.synthesizeSecretRevealVoice(
        ctx,
        sfxGain,
        scheduledSec,
        this.reducedStimulus,
      );
    } catch {
      return false;
    }

    const nextEndSec = scheduledSec + SECRET_REVEAL_TOTAL_DURATION_SEC;

    // Single-active-voice protection: stop & disconnect every active prior reveal whose
    // [startSec, endSec) interval overlaps [scheduledSec, nextEndSec), regardless of delaySec order.
    for (let i = this.activeSecretRevealEntries.length - 1; i >= 0; i--) {
      const entry = this.activeSecretRevealEntries[i];
      if (entry === undefined) {
        this.activeSecretRevealEntries.splice(i, 1);
        continue;
      }
      if (entry.voice.disposed || entry.endSec <= nowCtx - 1e-6) {
        this.activeSecretRevealEntries.splice(i, 1);
        continue;
      }
      if (scheduledSec < entry.endSec - 1e-6 && entry.startSec < nextEndSec - 1e-6) {
        this.activeSecretRevealEntries.splice(i, 1);
        this.disposeVoice(entry.voice);
      }
    }

    if (!nextVoice.disposed) {
      while (this.activeSecretRevealEntries.length >= MAX_ACTIVE_SECRET_REVEAL_ENTRIES) {
        const evicted = this.activeSecretRevealEntries.shift();
        if (evicted !== undefined && !evicted.voice.disposed) {
          this.disposeVoice(evicted.voice);
        }
      }
      this.activeSecretRevealEntries.push({
        voice: nextVoice,
        startSec: scheduledSec,
        endSec: nextEndSec,
      });
    }

    this.recentSecretRevealTimesSec.push(scheduledSec);
    if (this.recentSecretRevealTimesSec.length > 16) {
      this.recentSecretRevealTimesSec.splice(0, this.recentSecretRevealTimesSec.length - 16);
    }
    return true;
  }

  /**
   * Starts (or smoothly switches scale mode of) the nocturnal courtyard ambience:
   * pink-noise LFO breeze (180–420Hz, 14s cycle) + sparse guqin pentatonic harmonics (6–14s).
   */
  public startAmbience(mode: AmbienceMode = 'normal'): boolean {
    if (!this.isUnlocked() || this.ctx === null || this.ambienceGain === null) {
      return false;
    }

    if (this.ctx.state !== 'running') {
      this.attemptResume(this.ctx, false);
    } else {
      this.hasObservedRunning = true;
    }

    if (this.ambienceRunning) {
      this.ambienceMode = mode;
      return true;
    }

    const ctx = this.ctx;
    const bus = this.ambienceGain;
    const pinkBuffer = this.pinkNoiseBuffer;
    if (pinkBuffer === null) {
      return false;
    }

    let noiseSource: AudioBufferSourceNode | null = null;
    let filter: BiquadFilterNode | null = null;
    let lfo: OscillatorNode | null = null;
    let lfoGain: GainNode | null = null;
    let bedGain: GainNode | null = null;

    try {
      const now = this.getSafeCurrentTime(ctx);
      noiseSource = ctx.createBufferSource();
      noiseSource.buffer = pinkBuffer;
      noiseSource.loop = true;

      filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.4;
      const bedCenterHz = clampFilterHz(ctx, AMBIENCE_FILTER_CENTER_HZ);
      filter.frequency.value = bedCenterHz;
      setParamValue(filter.frequency, bedCenterHz, now);

      // 14-second slow sine LFO sweeping bandpass cleanly across 180–420Hz (300 ± 120Hz);
      // dampened to 0Hz under reducedStimulus to eliminate continuous filter wobble.
      lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 1 / 14;
      setParamValue(lfo.frequency, 1 / 14, now);

      const lfoDepthHz = this.resolveAmbienceLfoDepthHz(ctx, bedCenterHz);
      lfoGain = ctx.createGain();
      lfoGain.gain.value = lfoDepthHz;
      setParamValue(lfoGain.gain, lfoDepthHz, now);

      const targetBedGain = this.reducedStimulus
        ? AMBIENCE_BED_GAIN_CALM
        : AMBIENCE_BED_GAIN_NORMAL;
      bedGain = ctx.createGain();
      bedGain.gain.value = MIN_EXP_GAIN;
      setParamValue(bedGain.gain, MIN_EXP_GAIN, now);
      linearRampParam(bedGain.gain, targetBedGain, now + 0.6);

      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      noiseSource.connect(filter);
      filter.connect(bedGain);
      bedGain.connect(bus);

      noiseSource.start(now);
      lfo.start(now);

      this.ambienceBed = { noiseSource, filter, lfo, lfoGain, bedGain };
      this.ambienceMode = mode;
      this.ambienceRunning = true;
      this.ambienceSessionId += 1;
      this.scheduleNextGuqinHarmonic(this.ambienceSessionId);
      return true;
    } catch {
      if (noiseSource !== null) {
        safeStop(noiseSource);
        safeDisconnect(noiseSource);
      }
      if (lfo !== null) {
        safeStop(lfo);
        safeDisconnect(lfo);
      }
      if (lfoGain !== null) {
        safeDisconnect(lfoGain);
      }
      if (filter !== null) {
        safeDisconnect(filter);
      }
      if (bedGain !== null) {
        safeDisconnect(bedGain);
      }
      this.stopAmbience();
      return false;
    }
  }

  public stopAmbience(): void {
    this.ambienceRunning = false;
    this.ambienceSessionId += 1;

    if (this.ambienceTimer !== null) {
      globalThis.clearTimeout(this.ambienceTimer);
      this.ambienceTimer = null;
    }

    if (this.ambienceBed !== null) {
      const { noiseSource, filter, lfo, lfoGain, bedGain } = this.ambienceBed;
      this.ambienceBed = null;
      safeStop(noiseSource);
      safeStop(lfo);
      safeDisconnect(noiseSource);
      safeDisconnect(lfo);
      safeDisconnect(lfoGain);
      safeDisconnect(filter);
      safeDisconnect(bedGain);
    }

    for (const voice of this.ambienceVoices) {
      this.disposeVoice(voice);
    }
    this.ambienceVoices.clear();
  }

  public isAmbienceRunning(): boolean {
    return (
      this.ambienceRunning &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed'
    );
  }

  /**
   * Prunes scheduled onset, burst-limiter, anti-stack, throttle, and ambience-ducking
   * state strictly beyond `cancelCutoffSec + 1e-6`, preserving active immediate ducks.
   */
  private pruneFutureScheduledStateAfter(nowCtx: number, cancelCutoffSec: number): void {
    const pruneTimesAfter = (times: number[]): number | null => {
      let writeIdx = 0;
      let earliestPruned: number | null = null;
      for (let i = 0; i < times.length; i++) {
        const ts = times[i];
        if (ts === undefined) {
          continue;
        }
        if (ts > cancelCutoffSec + 1e-6) {
          if (earliestPruned === null || ts < earliestPruned) {
            earliestPruned = ts;
          }
          continue;
        }
        times[writeIdx] = ts;
        writeIdx += 1;
      }
      times.length = writeIdx;
      return earliestPruned;
    };

    pruneTimesAfter(this.combatOnsetTimesSec);
    pruneTimesAfter(this.elementalOnsetTimesSec);
    pruneTimesAfter(this.recentSecretRevealTimesSec);
    const prunedDeepDuckSec = pruneTimesAfter(this.recentDeepDuckTimesSec);
    const prunedElementalDuckSec = pruneTimesAfter(this.recentElementalDuckTimesSec);
    this.combatLimiter.pruneAfter(cancelCutoffSec);

    for (const [key, entries] of this.cueStackEntries.entries()) {
      let writeIdx = 0;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry !== undefined && entry.scheduledSec <= cancelCutoffSec + 1e-6) {
          entries[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      if (writeIdx === 0) {
        this.cueStackEntries.delete(key);
      } else {
        entries.length = writeIdx;
      }
    }

    for (const [cueKey, stamps] of this.lastCueTime.entries()) {
      let writeIdx = 0;
      for (let i = 0; i < stamps.length; i++) {
        const stamp = stamps[i];
        if (stamp !== undefined && stamp.ctxTimeSec <= cancelCutoffSec + 1e-6) {
          stamps[writeIdx] = stamp;
          writeIdx += 1;
        }
      }
      if (writeIdx === 0) {
        this.lastCueTime.delete(cueKey);
      } else {
        stamps.length = writeIdx;
      }
    }

    let earliestPrunedDuckSec: number | null = null;
    if (prunedDeepDuckSec !== null) {
      earliestPrunedDuckSec = prunedDeepDuckSec;
    }
    if (
      prunedElementalDuckSec !== null &&
      (earliestPrunedDuckSec === null || prunedElementalDuckSec < earliestPrunedDuckSec)
    ) {
      earliestPrunedDuckSec = prunedElementalDuckSec;
    }

    const knots = this.ambienceDuckKnots;
    let hasImmediateKnot = false;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time <= cancelCutoffSec + 1e-6) {
        hasImmediateKnot = true;
        break;
      }
    }
    if (earliestPrunedDuckSec === null && knots.length > 0 && !hasImmediateKnot) {
      earliestPrunedDuckSec = knots[0]!.time;
    }

    if (earliestPrunedDuckSec === null) {
      return;
    }

    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const probeImmediateSec = Math.min(earliestPrunedDuckSec, nowCtx + 0.2);
    const hasActiveImmediateDuck =
      hasImmediateKnot &&
      (this.evaluateTrackedDuckState(nowCtx, base).gain < base - 1e-4 ||
        this.evaluateTrackedDuckState(probeImmediateSec, base).gain < base - 1e-4);

    if (!hasActiveImmediateDuck) {
      knots.length = 0;
      if (this.ambienceGain !== null) {
        try {
          anchorAndCancelParam(this.ambienceGain.gain, nowCtx, base);
          linearRampParam(this.ambienceGain.gain, base, nowCtx + 0.015);
        } catch {
          // Non-fatal: future duck knots already cleared.
        }
      }
      return;
    }

    // Immediate duck (<= cancelCutoffSec) is still playing; preserve it while stripping
    // cancelled future re-dips starting at earliestPrunedDuckSec and recovering cleanly to base.
    const trackedAtPrune = this.evaluateTrackedDuckState(earliestPrunedDuckSec, base);
    let keepCount = 0;
    let lastKeptTime = nowCtx;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time < earliestPrunedDuckSec - 1e-6) {
        knots[keepCount] = knot;
        lastKeptTime = knot.time;
        keepCount += 1;
      }
    }
    knots.length = keepCount;
    const recoverEndSec = Math.max(earliestPrunedDuckSec + 0.05, lastKeptTime + 0.45);
    if (this.ambienceGain !== null) {
      try {
        const param = this.ambienceGain.gain;
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(earliestPrunedDuckSec);
        } else if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(earliestPrunedDuckSec);
          linearRampParam(param, trackedAtPrune.gain, earliestPrunedDuckSec);
        }
        linearRampParam(param, base, recoverEndSec);
      } catch {
        // Non-fatal: keep tracked knots consistent even on stubbed AudioParams.
      }
    }
    knots.push(
      { time: earliestPrunedDuckSec, value: trackedAtPrune.gain, kind: 'linear' },
      { time: recoverEndSec, value: base, kind: 'linear' },
    );
  }

  /**
   * Immediately stops and disconnects all active SFX and secret-reveal voices and resets
   * transient burst, onset, throttle, anti-stack, and ambience-ducking lookahead queues
   * without disturbing persistent ambience managed by `stopAmbience()`.
   * Safe and idempotent across null, closed, or disposed contexts.
   */
  public stopAllSfx(): void {
    for (const voice of [...this.activeVoices]) {
      if (this.ambienceVoices.has(voice)) {
        continue;
      }
      this.disposeVoice(voice);
      this.activeVoices.delete(voice);
    }
    this.disposeAllSecretRevealVoices();

    const hadAmbienceDucking = this.ambienceDuckKnots.length > 0;
    this.lastCueTime.clear();
    this.cueStackEntries.clear();
    this.lastCueStackCtxSec = 0;
    this.combatOnsetTimesSec.length = 0;
    this.elementalOnsetTimesSec.length = 0;
    this.lastCombatOnsetCtxSec = 0;
    this.recentElementalDuckTimesSec.length = 0;
    this.recentDeepDuckTimesSec.length = 0;
    this.combatLimiter.reset();
    this.ambienceDuckKnots.length = 0;
    this.lastDuckCtxSec = 0;
    this.recentSecretRevealTimesSec.length = 0;
    this.lastSecretRevealCtxSec = 0;

    if (
      hadAmbienceDucking &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed' &&
      this.ambienceGain !== null
    ) {
      try {
        const now = this.getSafeCurrentTime(this.ctx);
        const base = AUDIO_GAIN_DEFAULTS.ambience;
        anchorAndCancelParam(this.ambienceGain.gain, now, base);
        linearRampParam(this.ambienceGain.gain, base, now + 0.015);
      } catch {
        // Non-fatal: transient queues are already cleared; never throw during teardown.
      }
    }
  }

  /**
   * Stops all running ambience timers/nodes, disconnects all active ephemeral voices
   * and persistent bus nodes, and closes the underlying `AudioContext`.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unlocked = false;

    this.stopAmbience();
    this.stopAllSfx();

    this.teardownGraph();

    if (this.ctx !== null) {
      const ctxToClose = this.ctx;
      this.ctx = null;
      evictContextNoiseBuffers(ctxToClose);
      safeCloseContext(ctxToClose);
    }
  }

  // =========================================================================
  // Graph Initialization & Bus Controls
  // =========================================================================

  private resolveContext(): AudioContext | null {
    if (this.createContextFn !== undefined) {
      try {
        return this.createContextFn() ?? null;
      } catch {
        return null;
      }
    }
    return createDefaultAudioContext();
  }

  private attemptResume(ctx: AudioContext, updateUnlockOnReject: boolean): boolean {
    if (ctx.state === 'closed') {
      return false;
    }
    if (ctx.state === 'running') {
      this.hasObservedRunning = true;
      return true;
    }
    // Never call `resume()` on an `OfflineAudioContext` (its suspend/resume is controlled by rendering callers).
    if ('startRendering' in ctx) {
      return true;
    }
    if (typeof ctx.resume === 'function') {
      try {
        const resumeResult = ctx.resume();
        if (resumeResult !== undefined && typeof resumeResult.then === 'function') {
          resumeResult.then(
            () => {
              if (this.ctx === ctx && ctx.state === 'running') {
                this.hasObservedRunning = true;
              }
            },
            () => {
              if (updateUnlockOnReject && this.ctx === ctx && ctx.state !== 'running') {
                this.unlocked = false;
                this.stopAmbience();
              }
            },
          );
        }
      } catch {
        return false;
      }
    }
    return true;
  }

  private initializeGraph(ctx: AudioContext): void {
    this.clearStaticSfxFilters();
    let sfxGain: GainNode | null = null;
    let ambienceGain: GainNode | null = null;
    let masterGain: GainNode | null = null;
    let compressor: DynamicsCompressorNode | null = null;

    try {
      sfxGain = ctx.createGain();
      ambienceGain = ctx.createGain();
      masterGain = ctx.createGain();
      compressor = ctx.createDynamicsCompressor();

      sfxGain.gain.value = AUDIO_GAIN_DEFAULTS.sfx;
      ambienceGain.gain.value = AUDIO_GAIN_DEFAULTS.ambience;
      masterGain.gain.value = this.muted ? 0 : this.masterVolume;

      compressor.threshold.value = -12;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.15;

      sfxGain.connect(masterGain);
      ambienceGain.connect(masterGain);
      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      const noiseBuffers = getOrCreateContextNoiseBuffers(ctx);
      this.whiteNoiseBuffer = noiseBuffers.whiteNoiseBuffer;
      this.pinkNoiseBuffer = noiseBuffers.pinkNoiseBuffer;

      this.sfxGain = sfxGain;
      this.ambienceGain = ambienceGain;
      this.masterGain = masterGain;
      this.compressor = compressor;
    } catch (error) {
      if (sfxGain !== null) safeDisconnect(sfxGain);
      if (ambienceGain !== null) safeDisconnect(ambienceGain);
      if (masterGain !== null) safeDisconnect(masterGain);
      if (compressor !== null) safeDisconnect(compressor);
      this.teardownGraph();
      throw error;
    }
  }

  private teardownGraph(): void {
    this.clearStaticSfxFilters();
    if (this.sfxGain !== null) {
      safeDisconnect(this.sfxGain);
      this.sfxGain = null;
    }
    if (this.ambienceGain !== null) {
      safeDisconnect(this.ambienceGain);
      this.ambienceGain = null;
    }
    if (this.masterGain !== null) {
      safeDisconnect(this.masterGain);
      this.masterGain = null;
    }
    if (this.compressor !== null) {
      safeDisconnect(this.compressor);
      this.compressor = null;
    }
    this.whiteNoiseBuffer = null;
    this.pinkNoiseBuffer = null;
  }

  private applyMasterGain(): void {
    if (this.ctx === null || this.masterGain === null || this.ctx.state === 'closed') {
      return;
    }
    const now = this.getSafeCurrentTime(this.ctx);
    const target = this.muted ? 0 : this.masterVolume;
    const param = this.masterGain.gain;

    anchorAndCancelParam(param, now, target);
    linearRampParam(param, target, now + 0.015);
  }

  private resolveAmbienceLfoDepthHz(ctx: AudioContext, bedCenterHz: number): number {
    if (this.reducedStimulus) {
      return AMBIENCE_LFO_DEPTH_CALM_HZ;
    }
    const sr = ctx.sampleRate;
    const nyqCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;
    const maxSafeSwing = Math.max(0, Math.min(bedCenterHz - 20, nyqCap - bedCenterHz));
    return Math.min(AMBIENCE_LFO_DEPTH_NORMAL_HZ, maxSafeSwing);
  }

  private applyAmbienceReducedStimulus(): void {
    if (
      !this.ambienceRunning ||
      this.ambienceBed === null ||
      this.ctx === null ||
      this.ctx.state === 'closed'
    ) {
      return;
    }
    const now = this.getSafeCurrentTime(this.ctx);
    const targetBedGain = this.reducedStimulus
      ? AMBIENCE_BED_GAIN_CALM
      : AMBIENCE_BED_GAIN_NORMAL;
    const bedCenterHz = clampFilterHz(this.ctx, AMBIENCE_FILTER_CENTER_HZ);
    const targetLfoDepth = this.resolveAmbienceLfoDepthHz(this.ctx, bedCenterHz);

    try {
      anchorAndCancelParam(this.ambienceBed.bedGain.gain, now, targetBedGain);
      linearRampParam(this.ambienceBed.bedGain.gain, targetBedGain, now + AMBIENCE_CALM_RAMP_SEC);

      anchorAndCancelParam(this.ambienceBed.lfoGain.gain, now, targetLfoDepth);
      linearRampParam(this.ambienceBed.lfoGain.gain, targetLfoDepth, now + AMBIENCE_CALM_RAMP_SEC);
    } catch {
      // Non-fatal: keep reducedStimulus flag updated even if param automation fails.
    }
  }

  private canScheduleSfxNow(): boolean {
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.masterVolume <= 0 ||
      this.ctx === null ||
      this.sfxGain === null
    ) {
      return false;
    }

    const isOfflineContext = 'startRendering' in this.ctx;
    if (this.ctx.state !== 'running') {
      this.attemptResume(this.ctx, false);
      if ((this.ctx.state as string) !== 'running' && !isOfflineContext) {
        return false;
      }
    } else {
      this.hasObservedRunning = true;
    }

    return true;
  }

  private pruneAmbienceDuckKnots(pruneBeforeSec: number, base: number): void {
    const knots = this.ambienceDuckKnots;
    if (knots.length === 0) {
      return;
    }
    let lastAtOrBefore = -1;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time <= pruneBeforeSec) {
        lastAtOrBefore = i;
      } else {
        break;
      }
    }
    if (lastAtOrBefore < 0) {
      return;
    }
    const anchor = knots[lastAtOrBefore];
    if (
      lastAtOrBefore === knots.length - 1 &&
      anchor !== undefined &&
      anchor.time < pruneBeforeSec - 1e-6 &&
      Math.abs(anchor.value - base) <= 1e-6
    ) {
      knots.length = 0;
      return;
    }
    if (lastAtOrBefore > 0) {
      knots.splice(0, lastAtOrBefore);
    }
  }

  private evaluateTrackedDuckState(
    atSec: number,
    base: number,
  ): {
    readonly gain: number;
    readonly activeFloor: number;
    readonly preservedHoldUntilSec: number;
    readonly preservedEndSec: number;
    readonly needsLinearBridge: boolean;
  } {
    const knots = this.ambienceDuckKnots;
    const eps = 1e-6;

    let prevIdx = -1;
    let nextIdx = -1;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot === undefined) {
        continue;
      }
      if (knot.time <= atSec + eps) {
        prevIdx = i;
      } else {
        nextIdx = i;
        break;
      }
    }

    const prev = prevIdx >= 0 ? knots[prevIdx] : undefined;
    const next = nextIdx >= 0 ? knots[nextIdx] : undefined;

    let gain = base;
    let needsLinearBridge = false;

    if (prev !== undefined) {
      const atPrevBoundary = Math.abs(atSec - prev.time) <= eps;
      if (atPrevBoundary) {
        gain = prev.value;
        // If a linear ramp ended right at `atSec`, `cancelScheduledValues(atSec)` removes that
        // ramp-end event; the Safari/WebKit fallback must re-bridge it linearly to avoid a step click.
        needsLinearBridge = prev.kind === 'linear';
      } else if (next !== undefined && next.kind === 'linear' && next.time > prev.time + eps) {
        const frac = (atSec - prev.time) / (next.time - prev.time);
        gain = prev.value + (next.value - prev.value) * frac;
        needsLinearBridge = true;
      } else {
        gain = prev.value;
      }
    }

    // Preserve the deepest active or upcoming overlapping descent floor along with any future
    // overlapping trough (including shallower troughs such as a Beat-2 crit scheduled prior to
    // a deeper Beat-0 unit-defeat) so earlier ducks never erase later recovery tails.
    let activeFloor = gain;
    let preservedHoldUntilSec = atSec + 0.2;
    let preservedEndSec = atSec + 1.0;

    if (nextIdx >= 0) {
      if (prev !== undefined) {
        let descendingFloor = gain;
        for (let i = nextIdx; i < knots.length; i++) {
          const knot = knots[i];
          if (knot === undefined || knot.kind !== 'linear' || knot.value > descendingFloor + 1e-9) {
            break;
          }
          descendingFloor = knot.value;
          if (descendingFloor < activeFloor) {
            activeFloor = descendingFloor;
          }
        }
      }

      const overlapTroughCutoffSec = atSec + 1.2 + eps;
      let prevVal = gain;
      for (let i = nextIdx; i < knots.length; i++) {
        const knot = knots[i];
        if (knot === undefined) {
          continue;
        }
        if (knot.time > overlapTroughCutoffSec) {
          break;
        }
        if (knot.value < base - 1e-4 && knot.kind === 'linear' && knot.value <= prevVal + eps) {
          if (knot.value < activeFloor) {
            activeFloor = knot.value;
          }
          if (knot.time > preservedHoldUntilSec) {
            preservedHoldUntilSec = knot.time;
          }
          let recPrevVal = knot.value;
          for (let j = i + 1; j < knots.length; j++) {
            const rec = knots[j];
            if (rec === undefined || rec.kind !== 'linear' || rec.value < recPrevVal - 1e-9) {
              break;
            }
            if (rec.time > preservedEndSec) {
              preservedEndSec = rec.time;
            }
            recPrevVal = rec.value;
            if (rec.value >= base - eps) {
              break;
            }
          }
        }
        prevVal = knot.value;
      }
    }

    const safeHoldUntilSec = Math.max(atSec + 0.2, preservedHoldUntilSec);
    const safeEndSec = Math.max(atSec + 1.0, preservedEndSec, safeHoldUntilSec + 0.8);

    return {
      gain: Number.isFinite(gain) ? Math.max(0, gain) : base,
      activeFloor: Number.isFinite(activeFloor) ? Math.max(0, activeFloor) : base,
      preservedHoldUntilSec: safeHoldUntilSec,
      preservedEndSec: safeEndSec,
      needsLinearBridge,
    };
  }

  private duckAmbience(now: number, duckRatio = 0.5): void {
    if (this.ctx === null || this.ambienceGain === null || this.ctx.state === 'closed') {
      return;
    }
    const base = AUDIO_GAIN_DEFAULTS.ambience;
    const safeRatio = Number.isFinite(duckRatio) ? clampUnit(duckRatio) : 0.5;
    const ducked = base * safeRatio;
    const param = this.ambienceGain.gain;
    const ctxNow = this.getSafeCurrentTime(this.ctx);
    const safeNow = Number.isFinite(now) && now >= 0 ? now : ctxNow;

    // Reset tracked envelope only on true AudioContext clock regression (never on delayed ducks).
    if (ctxNow < this.lastDuckCtxSec - 0.5) {
      this.ambienceDuckKnots.length = 0;
    }
    this.lastDuckCtxSec = ctxNow;

    this.pruneAmbienceDuckKnots(Math.min(ctxNow, safeNow), base);

    const tracked = this.evaluateTrackedDuckState(safeNow, base);
    const isFuture = safeNow > ctxNow + 1e-6;
    const holdUntilSec = tracked.preservedHoldUntilSec;
    const recoveryEndSec = tracked.preservedEndSec;
    const hasHoldPlateau = holdUntilSec > safeNow + 0.2 + 1e-6;

    let anchorGain: number;
    let targetDuck: number;
    let anchorKind: 'set' | 'linear';

    if (isFuture) {
      // Never read stale `param.value` (evaluated at `ctxNow`) when scheduling at future `safeNow`.
      anchorGain = tracked.gain;
      const activeFloor = tracked.activeFloor;
      targetDuck = activeFloor > 0 && activeFloor < ducked ? activeFloor : ducked;

      if (tracked.needsLinearBridge) {
        anchorKind = 'linear';
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(safeNow);
        } else {
          if (typeof param.cancelScheduledValues === 'function') {
            param.cancelScheduledValues(safeNow);
          }
          linearRampParam(param, anchorGain, safeNow);
        }
      } else {
        anchorKind = 'set';
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(safeNow);
        } else if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(safeNow);
        }
        setParamValue(param, anchorGain, safeNow);
      }

      linearRampParam(param, targetDuck, safeNow + 0.2);
      if (hasHoldPlateau) {
        linearRampParam(param, targetDuck, holdUntilSec);
      }
      linearRampParam(param, base, recoveryEndSec);
    } else {
      // Never read potentially lagging `param.value`; anchor analytically from `tracked.gain`
      // so mid-ramp re-ducks stay continuous (zero vertical step click) in both Chrome & Safari.
      anchorGain = tracked.gain;
      const activeFloor = Math.min(anchorGain, tracked.activeFloor);
      targetDuck = activeFloor > 0 && activeFloor < ducked ? activeFloor : ducked;

      if (typeof param.cancelAndHoldAtTime === 'function') {
        anchorKind = tracked.needsLinearBridge ? 'linear' : 'set';
        param.cancelAndHoldAtTime(safeNow);
        setParamValue(param, anchorGain, safeNow);
      } else {
        if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(safeNow);
        }
        if (tracked.needsLinearBridge) {
          anchorKind = 'linear';
          linearRampParam(param, anchorGain, safeNow);
        } else {
          anchorKind = 'set';
          setParamValue(param, anchorGain, safeNow);
        }
      }

      linearRampParam(param, targetDuck, safeNow + 0.2);
      if (hasHoldPlateau) {
        linearRampParam(param, targetDuck, holdUntilSec);
      }
      linearRampParam(param, base, recoveryEndSec);
    }

    // Commit tracked knots only after all AudioParam mutations succeed.
    let keepCount = 0;
    for (let i = 0; i < this.ambienceDuckKnots.length; i++) {
      const knot = this.ambienceDuckKnots[i];
      if (knot !== undefined && knot.time < safeNow - 1e-6) {
        this.ambienceDuckKnots[keepCount] = knot;
        keepCount += 1;
      }
    }
    this.ambienceDuckKnots.length = keepCount;
    this.ambienceDuckKnots.push(
      { time: safeNow, value: anchorGain, kind: anchorKind },
      { time: safeNow + 0.2, value: targetDuck, kind: 'linear' },
    );
    if (hasHoldPlateau) {
      this.ambienceDuckKnots.push({ time: holdUntilSec, value: targetDuck, kind: 'linear' });
    }
    this.ambienceDuckKnots.push({ time: recoveryEndSec, value: base, kind: 'linear' });
    if (this.ambienceDuckKnots.length > 128) {
      this.ambienceDuckKnots.splice(0, this.ambienceDuckKnots.length - 128);
    }
    if (safeRatio < 0.72) {
      this.recordDeepDuckTime(safeNow, ctxNow);
    }
  }

  // =========================================================================
  // Throttling, Pitch Variation & Voice Tracking
  // =========================================================================

  private getSafeCurrentTime(ctx: AudioContext): number {
    return Number.isFinite(ctx.currentTime) && ctx.currentTime >= 0 ? ctx.currentTime : 0;
  }

  private pruneThrottleStamps(
    stamps: ThrottleStamp[],
    currentCtxSec: number,
    nowWallMs: number,
  ): void {
    let writeIdx = 0;
    for (let i = 0; i < stamps.length; i++) {
      const stamp = stamps[i];
      if (stamp === undefined) {
        continue;
      }
      // Only treat as a clock reset when the underlying AudioContext clock itself regresses.
      if (currentCtxSec < stamp.baseCtxSec) {
        continue;
      }
      // Already past the throttle window relative to live currentTime (future scheduledSec >= currentCtxSec).
      if ((currentCtxSec - stamp.ctxTimeSec) * 1000 + 1e-6 >= AUDIO_GAIN_DEFAULTS.throttleMs) {
        continue;
      }
      // Frozen clock: expire non-future stamps once wall clock advances past the throttle window.
      if (
        currentCtxSec === stamp.baseCtxSec &&
        stamp.ctxTimeSec <= currentCtxSec + 1e-6 &&
        nowWallMs - stamp.wallTimeMs + 1e-6 >= AUDIO_GAIN_DEFAULTS.throttleMs
      ) {
        continue;
      }
      stamps[writeIdx] = stamp;
      writeIdx += 1;
    }
    stamps.length = writeIdx;
  }

  private isCueThrottled(
    cue: SfxCueId,
    scheduledCtxSec: number,
    currentCtxSec: number,
  ): boolean {
    const stamps = this.lastCueTime.get(cue);
    if (stamps === undefined || stamps.length === 0) {
      return false;
    }
    const nowWallMs = Date.now();
    this.pruneThrottleStamps(stamps, currentCtxSec, nowWallMs);

    for (let i = 0; i < stamps.length; i++) {
      const prev = stamps[i];
      if (prev === undefined) {
        continue;
      }
      const absDeltaCtxMs = Math.abs(scheduledCtxSec - prev.ctxTimeSec) * 1000;
      // Live advancing AudioContext clock is authoritative (never fall back to wall clock on 0ms collisions).
      if (currentCtxSec > prev.baseCtxSec) {
        if (absDeltaCtxMs + 1e-6 < AUDIO_GAIN_DEFAULTS.throttleMs) {
          return true;
        }
        continue;
      }
      // Frozen AudioContext clock (e.g. OfflineAudioContext / stalled audio thread): combine
      // absolute scheduled separation with wall-clock elapsed time so staggered cues neither overlap nor lock out.
      const wallElapsedMs = Math.max(0, nowWallMs - prev.wallTimeMs);
      const effectiveDeltaMs = absDeltaCtxMs + wallElapsedMs;
      if (effectiveDeltaMs + 1e-6 < AUDIO_GAIN_DEFAULTS.throttleMs) {
        return true;
      }
    }
    return false;
  }

  private recordCueTime(
    cue: SfxCueId,
    scheduledCtxSec: number,
    currentCtxSec: number,
  ): void {
    const nowWallMs = Date.now();
    let stamps = this.lastCueTime.get(cue);
    if (stamps === undefined) {
      stamps = [];
      this.lastCueTime.set(cue, stamps);
    } else {
      this.pruneThrottleStamps(stamps, currentCtxSec, nowWallMs);
    }
    stamps.push({
      ctxTimeSec: scheduledCtxSec,
      baseCtxSec: currentCtxSec,
      wallTimeMs: nowWallMs,
    });
    if (stamps.length > 16) {
      stamps.splice(0, stamps.length - 16);
    }
  }

  private syncAndPruneCombatOnsets(nowCtx: number, refSec: number): void {
    if (nowCtx < this.lastCombatOnsetCtxSec - 0.5) {
      this.combatOnsetTimesSec.length = 0;
      this.elementalOnsetTimesSec.length = 0;
      this.recentElementalDuckTimesSec.length = 0;
      this.recentDeepDuckTimesSec.length = 0;
    }
    this.lastCombatOnsetCtxSec = nowCtx;

    const pruneRef = Math.min(nowCtx, refSec);
    pruneTimestampListInPlace(this.combatOnsetTimesSec, pruneRef, 0.5);
    pruneTimestampListInPlace(this.elementalOnsetTimesSec, pruneRef, 0.5);
    pruneTimestampListInPlace(this.recentElementalDuckTimesSec, pruneRef, 0.5);
    pruneTimestampListInPlace(this.recentDeepDuckTimesSec, pruneRef, 0.5);
  }

  private hasOnsetCollision(list: readonly number[], candidateSec: number, windowSec: number): boolean {
    for (let i = 0; i < list.length; i++) {
      const ts = list[i];
      if (ts !== undefined && Math.abs(candidateSec - ts) + 1e-6 < windowSec) {
        return true;
      }
    }
    return false;
  }

  private resolveCombatOnsetMicroStagger(
    scheduledSec: number,
    nowCtx: number,
  ): { readonly effectiveSec: number; readonly collided: boolean } {
    this.syncAndPruneCombatOnsets(nowCtx, scheduledSec);
    const maxHorizonSec = nowCtx + MAX_SFX_DELAY_SEC + 1e-6;
    let candidate = scheduledSec;

    const scratch = this.onsetScratch;
    for (let step = 0; step < MAX_ONSET_STAGGER_STEPS; step++) {
      const collided =
        this.hasOnsetCollision(this.elementalOnsetTimesSec, candidate, COMBAT_ONSET_COLLISION_SEC) ||
        this.hasOnsetCollision(this.combatOnsetTimesSec, candidate, COMBAT_ONSET_COLLISION_SEC);
      if (!collided) {
        scratch.effectiveSec = candidate;
        scratch.collided = false;
        return scratch;
      }
      const nextCandidate = candidate + COMBAT_ONSET_STAGGER_STEP_SEC;
      if (nextCandidate > maxHorizonSec) {
        scratch.effectiveSec = scheduledSec;
        scratch.collided = true;
        return scratch;
      }
      candidate = nextCandidate;
    }
    scratch.effectiveSec = scheduledSec;
    scratch.collided = true;
    return scratch;
  }

  private recordElementalOnset(effectiveSec: number, nowCtx: number): void {
    this.syncAndPruneCombatOnsets(nowCtx, effectiveSec);
    this.elementalOnsetTimesSec.push(effectiveSec);
    if (this.elementalOnsetTimesSec.length > MAX_COMBAT_ONSET_ENTRIES) {
      this.elementalOnsetTimesSec.splice(
        0,
        this.elementalOnsetTimesSec.length - MAX_COMBAT_ONSET_ENTRIES,
      );
    }
  }

  private recordCombatCueOnset(effectiveSec: number, nowCtx: number): void {
    this.syncAndPruneCombatOnsets(nowCtx, effectiveSec);
    this.combatOnsetTimesSec.push(effectiveSec);
    if (this.combatOnsetTimesSec.length > MAX_COMBAT_ONSET_ENTRIES) {
      this.combatOnsetTimesSec.splice(
        0,
        this.combatOnsetTimesSec.length - MAX_COMBAT_ONSET_ENTRIES,
      );
    }
  }

  private shouldSuppressElementalDuck(
    requestedSec: number,
    effectiveSec: number,
    nowCtx: number,
  ): boolean {
    this.syncAndPruneCombatOnsets(nowCtx, Math.min(requestedSec, effectiveSec));
    if (
      this.hasOnsetCollision(
        this.recentElementalDuckTimesSec,
        requestedSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
      ) ||
      this.hasOnsetCollision(
        this.recentElementalDuckTimesSec,
        effectiveSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
      )
    ) {
      return true;
    }
    return (
      this.hasOnsetCollision(
        this.recentDeepDuckTimesSec,
        requestedSec,
        SAME_BEAT_DUCK_DEDUPE_WINDOW_SEC,
      ) ||
      this.hasOnsetCollision(
        this.recentDeepDuckTimesSec,
        effectiveSec,
        SAME_BEAT_DUCK_DEDUPE_WINDOW_SEC,
      )
    );
  }

  private recordElementalDuckTime(duckSec: number, nowCtx: number): void {
    this.syncAndPruneCombatOnsets(nowCtx, duckSec);
    this.recentElementalDuckTimesSec.push(duckSec);
    if (this.recentElementalDuckTimesSec.length > MAX_COMBAT_ONSET_ENTRIES) {
      this.recentElementalDuckTimesSec.splice(
        0,
        this.recentElementalDuckTimesSec.length - MAX_COMBAT_ONSET_ENTRIES,
      );
    }
  }

  private hasPrecedingDeepDuckInWindow(candidateSec: number, windowSec: number): boolean {
    for (let i = 0; i < this.recentDeepDuckTimesSec.length; i++) {
      const ts = this.recentDeepDuckTimesSec[i];
      if (ts !== undefined && candidateSec >= ts - 1e-6 && candidateSec - ts + 1e-6 < windowSec) {
        return true;
      }
    }
    return false;
  }

  private hasRecentDeepDuck(
    requestedSec: number,
    effectiveSec: number,
    nowCtx: number,
  ): boolean {
    this.syncAndPruneCombatOnsets(nowCtx, Math.min(requestedSec, effectiveSec));
    if (
      this.hasOnsetCollision(
        this.recentDeepDuckTimesSec,
        requestedSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
      ) ||
      this.hasOnsetCollision(
        this.recentDeepDuckTimesSec,
        effectiveSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
      )
    ) {
      return true;
    }
    // Deduplicate future/lookahead-scheduled deep ducks (e.g. playLevelUpCue(0.16..0.20)
    // after boss-gong) across the full 0.20s deep-duck attack ramp while preserving live
    // real-time (!isFuture) mid-ramp re-ducks once AudioContext time advances.
    if (requestedSec > nowCtx + 1e-6 || effectiveSec > nowCtx + 1e-6) {
      return (
        this.hasPrecedingDeepDuckInWindow(requestedSec, DEEP_DUCK_DEDUPE_WINDOW_SEC) ||
        this.hasPrecedingDeepDuckInWindow(effectiveSec, DEEP_DUCK_DEDUPE_WINDOW_SEC)
      );
    }
    return false;
  }

  private recordDeepDuckTime(duckSec: number, nowCtx: number): void {
    this.syncAndPruneCombatOnsets(nowCtx, duckSec);
    this.recentDeepDuckTimesSec.push(duckSec);
    if (this.recentDeepDuckTimesSec.length > MAX_COMBAT_ONSET_ENTRIES) {
      this.recentDeepDuckTimesSec.splice(
        0,
        this.recentDeepDuckTimesSec.length - MAX_COMBAT_ONSET_ENTRIES,
      );
    }
  }

  private pruneCueStackEntries(
    entries: CueStackEntry[],
    pruneRefSec: number,
    capWindowSec: number,
  ): void {
    let writeIdx = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry === undefined) {
        continue;
      }
      const latestSec = Math.max(entry.requestedSec, entry.scheduledSec);
      if (pruneRefSec - latestSec + 1e-6 < capWindowSec) {
        entries[writeIdx] = entry;
        writeIdx += 1;
      }
    }
    entries.length = writeIdx;
  }

  private planCueAntiStack(
    cue: AntiStackCueKey,
    scheduledSec: number,
    nowCtx: number,
    element: ElementId | undefined,
    preResolvedPolicy?: CueAntiStackPolicy,
  ): CueAntiStackPlan {
    const policy =
      preResolvedPolicy !== undefined
        ? preResolvedPolicy
        : typeof cue === 'string' &&
            Object.prototype.hasOwnProperty.call(CUE_ANTI_STACK_POLICIES, cue)
          ? CUE_ANTI_STACK_POLICIES[cue]
          : undefined;
    const elementKey = isValidElementId(element) ? element : 'none';
    if (policy === undefined) {
      return {
        allowed: true,
        requestedSec: scheduledSec,
        effectiveSec: scheduledSec,
        gainScale: 1.0,
        detuneRatio: 1.0,
        shouldDuck: true,
        policy: undefined,
        elementKey,
      };
    }

    if (nowCtx < this.lastCueStackCtxSec - 0.5) {
      this.cueStackEntries.clear();
    }
    this.lastCueStackCtxSec = nowCtx;
    this.syncAndPruneCombatOnsets(nowCtx, scheduledSec);

    const entries = this.cueStackEntries.get(cue);
    if (entries !== undefined) {
      this.pruneCueStackEntries(entries, Math.min(scheduledSec, nowCtx), policy.capWindowSec);
    }

    let totalInWindow = 0;
    let sameElementInWindow = 0;
    if (entries !== undefined) {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) {
          continue;
        }
        const deltaSec = Math.min(
          Math.abs(scheduledSec - entry.requestedSec),
          Math.abs(scheduledSec - entry.scheduledSec),
        );
        if (deltaSec + 1e-6 < policy.capWindowSec) {
          totalInWindow += 1;
          if (entry.elementKey === elementKey) {
            sameElementInWindow += 1;
          }
        }
      }
    }

    if (
      sameElementInWindow >= policy.maxVoicesInWindow ||
      totalInWindow >= policy.maxDistinctElementVoicesInWindow
    ) {
      return {
        allowed: false,
        requestedSec: scheduledSec,
        effectiveSec: scheduledSec,
        gainScale: 0,
        detuneRatio: 1.0,
        shouldDuck: false,
        policy,
        elementKey,
      };
    }

    const maxHorizonSec = nowCtx + MAX_SFX_DELAY_SEC + 1e-6;
    let effectiveSec = scheduledSec;
    let bindStaggered = false;
    const pairedHeroKey: AntiStackCueKey | null =
      cue === 'unlock-chime'
        ? 'bind-success'
        : cue === 'bind-success'
          ? 'unlock-chime'
          : null;
    const pairedHeroEntries =
      pairedHeroKey !== null ? this.cueStackEntries.get(pairedHeroKey) : undefined;
    if (pairedHeroEntries !== undefined && pairedHeroEntries.length > 0) {
      let maxPairedTargetSec = effectiveSec;
      let advanced = true;
      for (let pass = 0; pass < pairedHeroEntries.length && advanced; pass++) {
        advanced = false;
        for (let i = 0; i < pairedHeroEntries.length; i++) {
          const pairedEntry = pairedHeroEntries[i];
          if (pairedEntry === undefined) {
            continue;
          }
          const deltaReqSched = scheduledSec - pairedEntry.scheduledSec;
          const deltaReqOrig = scheduledSec - pairedEntry.requestedSec;
          const deltaCur = maxPairedTargetSec - pairedEntry.scheduledSec;
          if (
            (deltaReqSched >= -0.25 && deltaReqSched < 0.25) ||
            (deltaReqOrig >= -0.25 && deltaReqOrig < 0.25) ||
            (deltaCur >= -0.25 && deltaCur < 0.25)
          ) {
            const staggeredSec = Math.min(
              nowCtx + MAX_SFX_DELAY_SEC,
              pairedEntry.scheduledSec + 0.26,
            );
            if (staggeredSec > maxPairedTargetSec + 1e-6) {
              maxPairedTargetSec = staggeredSec;
              advanced = true;
            }
            bindStaggered = true;
          }
        }
      }
      effectiveSec = maxPairedTargetSec;
    }
    const baseEffectiveSec = effectiveSec;
    let horizonCollided = false;
    if (entries !== undefined && entries.length > 0) {
      let resolved = false;
      for (let step = 0; step < 8; step++) {
        let collided = false;
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (
            entry !== undefined &&
            Math.abs(effectiveSec - entry.scheduledSec) + 1e-6 < policy.collisionWindowSec
          ) {
            collided = true;
            break;
          }
        }
        if (!collided) {
          resolved = true;
          break;
        }
        const nextEffective = effectiveSec + policy.staggerStepSec;
        if (nextEffective > maxHorizonSec) {
          effectiveSec = baseEffectiveSec;
          horizonCollided = true;
          resolved = true;
          break;
        }
        effectiveSec = nextEffective;
      }
      if (!resolved) {
        return {
          allowed: false,
          requestedSec: scheduledSec,
          effectiveSec: scheduledSec,
          gainScale: 0,
          detuneRatio: 1.0,
          shouldDuck: false,
          policy,
          elementKey,
        };
      }
    }

    // Gentle deterministic cross-cue micro-stagger (+22ms) when distinct combat/hero cues
    // land within <20ms of another combat or elemental cue onset (bounded within the 0.85s delay horizon).
    if (
      policy.participatesInCrossCueStagger &&
      (this.combatOnsetTimesSec.length > 0 || this.elementalOnsetTimesSec.length > 0)
    ) {
      let candidate = effectiveSec;
      let resolvedCrossCue = false;
      for (let step = 0; step < MAX_ONSET_STAGGER_STEPS; step++) {
        let sameCueCollided = false;
        if (entries !== undefined) {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (
              entry !== undefined &&
              Math.abs(candidate - entry.scheduledSec) + 1e-6 < policy.collisionWindowSec
            ) {
              sameCueCollided = true;
              break;
            }
          }
        }
        let pairedHeroCollided = false;
        if (pairedHeroEntries !== undefined) {
          for (let i = 0; i < pairedHeroEntries.length; i++) {
            const pairedEntry = pairedHeroEntries[i];
            if (pairedEntry === undefined) {
              continue;
            }
            const deltaCand = candidate - pairedEntry.scheduledSec;
            if (deltaCand >= -0.25 && deltaCand < 0.25) {
              const jumped = Math.min(nowCtx + MAX_SFX_DELAY_SEC, pairedEntry.scheduledSec + 0.26);
              if (jumped > candidate + 1e-6) {
                candidate = jumped;
                bindStaggered = true;
                pairedHeroCollided = true;
                break;
              }
            }
          }
        }
        if (pairedHeroCollided) {
          continue;
        }
        const crossCueCollided =
          this.hasOnsetCollision(
            this.combatOnsetTimesSec,
            candidate,
            COMBAT_ONSET_COLLISION_SEC,
          ) ||
          this.hasOnsetCollision(
            this.elementalOnsetTimesSec,
            candidate,
            COMBAT_ONSET_COLLISION_SEC,
          );
        if (!sameCueCollided && !crossCueCollided) {
          effectiveSec = candidate;
          resolvedCrossCue = true;
          break;
        }
        const nextCandidate = candidate + COMBAT_ONSET_STAGGER_STEP_SEC;
        if (nextCandidate > maxHorizonSec) {
          break;
        }
        candidate = nextCandidate;
      }
      horizonCollided = !resolvedCrossCue;
    }

    const overlapIdx = Math.min(totalInWindow, policy.overlapGainScales.length - 1);
    const cueGainScale = policy.overlapGainScales[overlapIdx] ?? 0.5;
    const detuneIdx = Math.min(totalInWindow, policy.detuneRatios.length - 1);
    const detuneRatio = policy.detuneRatios[detuneIdx] ?? 1.0;

    let gainScale = cueGainScale;
    if (policy.registersCombatAccent) {
      const burstScale = bindStaggered
        ? Math.min(
            this.combatLimiter.getAccentGainScale(scheduledSec, nowCtx),
            this.combatLimiter.getAccentGainScale(effectiveSec, nowCtx),
          )
        : this.combatLimiter.getAccentGainScale(effectiveSec, nowCtx);
      gainScale =
        cue === 'level-up' ? cueGainScale * burstScale : Math.min(cueGainScale, burstScale);
    }
    if (bindStaggered) {
      gainScale *= 0.85;
    }
    if (
      cue === 'boss-gong' ||
      cue === 'level-up' ||
      cue === 'bind-success' ||
      cue === 'unlock-chime' ||
      cue === 'unit-defeat'
    ) {
      let concurrentOtherHeroCount = 0;
      for (let hk = 0; hk < HERO_ANTI_STACK_KEYS.length; hk++) {
        const otherKey = HERO_ANTI_STACK_KEYS[hk]!;
        if (otherKey === cue) {
          continue;
        }
        const otherEntries = this.cueStackEntries.get(otherKey);
        if (otherEntries === undefined) {
          continue;
        }
        for (let i = 0; i < otherEntries.length; i++) {
          const oe = otherEntries[i];
          if (
            oe !== undefined &&
            Math.min(
              Math.abs(effectiveSec - oe.scheduledSec),
              Math.abs(scheduledSec - oe.requestedSec),
            ) <
              0.26 + 1e-6
          ) {
            concurrentOtherHeroCount += 1;
            break;
          }
        }
      }
      if (concurrentOtherHeroCount >= 2) {
        gainScale *= 0.72;
      }
    }
    if (horizonCollided) {
      gainScale *= HORIZON_COLLISION_GAIN_SCALE;
    }

    const shouldDuck =
      !policy.suppressesDuplicateDuck ||
      (totalInWindow === 0 && !this.hasRecentDeepDuck(scheduledSec, effectiveSec, nowCtx));

    return {
      allowed: true,
      requestedSec: scheduledSec,
      effectiveSec,
      gainScale,
      detuneRatio,
      shouldDuck,
      policy,
      elementKey,
    };
  }

  private commitCueAntiStack(
    cue: AntiStackCueKey,
    plan: CueAntiStackPlan,
    nowCtx: number,
  ): void {
    const policy = plan.policy;
    if (policy === undefined) {
      return;
    }
    let entries = this.cueStackEntries.get(cue);
    if (entries === undefined) {
      entries = [];
      this.cueStackEntries.set(cue, entries);
    } else {
      this.pruneCueStackEntries(
        entries,
        Math.min(plan.requestedSec, plan.effectiveSec, nowCtx),
        policy.capWindowSec,
      );
    }
    entries.push({
      requestedSec: plan.requestedSec,
      scheduledSec: plan.effectiveSec,
      elementKey: plan.elementKey,
    });
    if (entries.length > 32) {
      entries.splice(0, entries.length - 32);
    }
    if (policy.participatesInCrossCueStagger) {
      this.recordCombatCueOnset(plan.effectiveSec, nowCtx);
    }
    if (policy.registersCombatAccent) {
      this.combatLimiter.recordAccent(plan.effectiveSec, nowCtx);
    }
  }

  /** Subtle ±3% pitch variation for rapid repeated cues (pure presentation). */
  private nextPitchJitter(): number {
    return 0.97 + this.rng() * 0.06;
  }

  private clearStaticSfxFilters(): void {
    this.staticFilterEpoch += 1;
    for (const filter of this.staticSfxFilters.values()) {
      safeDisconnect(filter);
    }
    this.staticSfxFilters.clear();
    this.staticSfxFilterSeenKeys.clear();
    if (this.pendingStaticFilterSeenKeys !== null) {
      this.pendingStaticFilterSeenKeys.length = 0;
    }
    this.staticSfxFilterCtx = null;
    this.staticSfxFilterDest = null;
  }

  private recordPendingStaticFilterPromotion(key: string, filter: BiquadFilterNode): void {
    if (this.staticFilterTxDepth <= 0) {
      return;
    }
    if (this.pendingStaticFilterPromotions === null) {
      this.pendingStaticFilterPromotions = [];
    }
    this.pendingStaticFilterPromotions.push({ key, filter });
  }

  private recordPendingStaticFilterSeenKey(key: string): void {
    if (this.staticFilterTxDepth <= 0) {
      this.staticSfxFilterSeenKeys.add(key);
      return;
    }
    if (this.pendingStaticFilterSeenKeys === null) {
      this.pendingStaticFilterSeenKeys = [];
      this.pendingStaticFilterSeenEpoch = this.staticFilterEpoch;
    } else if (this.pendingStaticFilterSeenEpoch !== this.staticFilterEpoch) {
      this.pendingStaticFilterSeenKeys.length = 0;
      this.pendingStaticFilterSeenEpoch = this.staticFilterEpoch;
    }
    this.pendingStaticFilterSeenKeys.push(key);
  }

  private getPendingStaticFilterPromotions(): Array<{
    readonly key: string;
    readonly filter: BiquadFilterNode;
  }> | null {
    return this.pendingStaticFilterPromotions;
  }

  private getPendingStaticFilterSeenKeys(): string[] | null {
    return this.pendingStaticFilterSeenKeys;
  }

  private createTransientStaticFilter(
    ctx: AudioContext,
    dest: GainNode,
    type: BiquadFilterType,
    safeFreq: number,
    safeQ: number,
    t: number,
    nodes: AudioNode[],
  ): BiquadFilterNode {
    const filter = ctx.createBiquadFilter();
    nodes.push(filter);
    filter.type = type;
    filter.frequency.value = safeFreq;
    setParamValue(filter.frequency, safeFreq, t);
    filter.Q.value = safeQ;
    filter.connect(dest);
    return filter;
  }

  /**
   * Returns a shared, strictly static (constant type/frequency/Q, zero AudioParam automation)
   * `BiquadFilterNode` bus connected once to `this.sfxGain`, bounded at `MAX_STATIC_SFX_FILTERS`.
   *
   * Uses two-hit promotion: first use of a key uses a transient per-voice filter (preserving
   * one-shot voice teardown & cache slot hygiene), second use promotes a persistent static bus
   * filter, and 3rd+ uses hit the cache with zero `createBiquadFilter()` allocations.
   * Never caches non-`sfxGain` destinations or overflow keys beyond the cap.
   */
  private getOrCreateStaticSfxFilter(
    ctx: AudioContext,
    dest: GainNode,
    type: BiquadFilterType,
    freqHz: number,
    q: number | undefined,
    t: number,
    nodes: AudioNode[],
  ): BiquadFilterNode {
    const safeFreq = clampFilterHz(ctx, freqHz);
    const safeQ = q !== undefined && Number.isFinite(q) && q > 0 ? q : 1.0;

    if (dest !== this.sfxGain || ctx !== this.ctx) {
      return this.createTransientStaticFilter(ctx, dest, type, safeFreq, safeQ, t, nodes);
    }

    if (this.staticSfxFilterCtx !== ctx || this.staticSfxFilterDest !== dest) {
      this.clearStaticSfxFilters();
      this.staticSfxFilterCtx = ctx;
      this.staticSfxFilterDest = dest;
    }

    const key = `${type}|${safeFreq}|${safeQ}`;
    const cached = this.staticSfxFilters.get(key);
    if (cached !== undefined) {
      return cached;
    }

    if (
      this.staticSfxFilterSeenKeys.has(key) &&
      this.staticSfxFilters.size < NightcodexAudio.MAX_STATIC_SFX_FILTERS
    ) {
      const filter = ctx.createBiquadFilter();
      try {
        filter.type = type;
        filter.frequency.value = safeFreq;
        filter.Q.value = safeQ;
        filter.connect(dest);
      } catch (error) {
        safeDisconnect(filter);
        throw error;
      }
      this.staticSfxFilters.set(key, filter);
      this.recordPendingStaticFilterPromotion(key, filter);
      return filter;
    }

    const transient = this.createTransientStaticFilter(ctx, dest, type, safeFreq, safeQ, t, nodes);
    if (
      this.staticSfxFilters.size < NightcodexAudio.MAX_STATIC_SFX_FILTERS &&
      this.staticSfxFilterSeenKeys.size < NightcodexAudio.MAX_STATIC_SFX_FILTER_SEEN_KEYS
    ) {
      this.recordPendingStaticFilterSeenKey(key);
    }
    return transient;
  }

  private createNoiseBufferSource(ctx: AudioContext, buffer: AudioBuffer): AudioBufferSourceNode {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    return source;
  }

  private nextNoiseOffset(buffer: AudioBuffer, durationSec: number): number {
    const bufDur = Number.isFinite(buffer.duration) ? buffer.duration : 0;
    const maxOffset = Math.max(0, bufDur - durationSec - 0.02);
    return maxOffset > 0 ? this.rng() * maxOffset : 0;
  }

  private static readonly MAX_ACTIVE_VOICES = 24;

  private trackVoice(
    sources: AudioScheduledSourceNode[],
    nodes: AudioNode[],
    isAmbience = false,
    startSec = 0,
  ): TrackedVoice {
    const safeStartSec = Number.isFinite(startSec) ? startSec : 0;
    const voice: TrackedVoice = {
      sources,
      nodes,
      startSec: safeStartSec,
      remainingSources: sources.length,
      disposed: false,
    };

    if (voice.sources.length === 0) {
      this.cleanupVoiceNodes(voice);
      return voice;
    }

    while (this.activeVoices.size >= NightcodexAudio.MAX_ACTIVE_VOICES) {
      let victim: TrackedVoice | undefined;
      for (const candidate of this.activeVoices) {
        if (!this.ambienceVoices.has(candidate)) {
          victim = candidate;
          break;
        }
      }
      if (victim === undefined) {
        victim = this.activeVoices.values().next().value;
      }
      if (victim === undefined) {
        break;
      }
      this.disposeVoice(victim);
    }

    this.activeVoices.add(voice);
    if (isAmbience) {
      this.ambienceVoices.add(voice);
    }

    for (let i = 0; i < voice.sources.length; i++) {
      const source = voice.sources[i];
      if (source === undefined) {
        continue;
      }
      let handled = false;
      source.onended = () => {
        if (handled) {
          return;
        }
        handled = true;
        source.onended = null;
        safeDisconnect(source);
        if (voice.disposed) {
          return;
        }
        voice.remainingSources -= 1;
        if (voice.remainingSources <= 0) {
          this.cleanupVoiceNodes(voice);
        }
      };
    }

    return voice;
  }

  private commitVoiceTx(
    sources: AudioScheduledSourceNode[],
    nodes: AudioNode[],
    isAmbience: boolean,
    startSec: number,
  ): TrackedVoice {
    const voice = this.trackVoice(sources, nodes, isAmbience, startSec);
    const seenKeys = this.getPendingStaticFilterSeenKeys();
    if (
      !this.disposed &&
      seenKeys !== null &&
      this.staticFilterEpoch === this.pendingStaticFilterSeenEpoch
    ) {
      for (let i = 0; i < seenKeys.length; i++) {
        const key = seenKeys[i];
        if (
          key !== undefined &&
          this.staticSfxFilters.size < NightcodexAudio.MAX_STATIC_SFX_FILTERS &&
          this.staticSfxFilterSeenKeys.size < NightcodexAudio.MAX_STATIC_SFX_FILTER_SEEN_KEYS
        ) {
          this.staticSfxFilterSeenKeys.add(key);
        }
      }
    }
    return voice;
  }

  private rollbackVoiceTx(
    sources: readonly AudioScheduledSourceNode[],
    nodes: readonly AudioNode[],
  ): void {
    const promotions = this.getPendingStaticFilterPromotions();
    if (promotions !== null) {
      for (let i = promotions.length - 1; i >= 0; i--) {
        const entry = promotions[i];
        if (entry !== undefined && this.staticSfxFilters.get(entry.key) === entry.filter) {
          this.staticSfxFilters.delete(entry.key);
          safeDisconnect(entry.filter);
        }
      }
    }
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      if (source !== undefined) {
        source.onended = null;
        safeStop(source);
        safeDisconnect(source);
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node !== undefined) {
        safeDisconnect(node);
      }
    }
  }

  /**
   * Executes a multi-node voice builder atomically: if any WebAudio call throws
   * mid-voice, every previously created/started source and intermediate node is
   * stopped and disconnected cleanly before propagating the error.
   */
  private runTrackedVoice(
    build: (sources: AudioScheduledSourceNode[], nodes: AudioNode[]) => void,
    isAmbience = false,
    startSec = 0,
  ): TrackedVoice {
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [];
    const prevPromotions = this.pendingStaticFilterPromotions;
    const prevSeenKeys = this.pendingStaticFilterSeenKeys;
    const prevSeenEpoch = this.pendingStaticFilterSeenEpoch;
    this.pendingStaticFilterPromotions = null;
    this.pendingStaticFilterSeenKeys = null;
    this.pendingStaticFilterSeenEpoch = this.staticFilterEpoch;
    this.staticFilterTxDepth += 1;
    try {
      build(sources, nodes);
      return this.commitVoiceTx(sources, nodes, isAmbience, startSec);
    } catch (error) {
      this.rollbackVoiceTx(sources, nodes);
      throw error;
    } finally {
      this.staticFilterTxDepth -= 1;
      this.pendingStaticFilterPromotions = prevPromotions;
      this.pendingStaticFilterSeenKeys = prevSeenKeys;
      this.pendingStaticFilterSeenEpoch = prevSeenEpoch;
    }
  }

  private pruneSecretRevealEntries(nowCtx: number): void {
    const entries = this.activeSecretRevealEntries;
    if (entries.length === 0) {
      return;
    }
    let writeIdx = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry !== undefined && !entry.voice.disposed && entry.endSec > nowCtx - 1e-6) {
        entries[writeIdx] = entry;
        writeIdx += 1;
      }
    }
    entries.length = writeIdx;
  }

  private removeSecretRevealEntry(voice: TrackedVoice): void {
    const entries = this.activeSecretRevealEntries;
    if (entries.length === 0) {
      return;
    }
    let writeIdx = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry !== undefined && entry.voice !== voice && !entry.voice.disposed) {
        entries[writeIdx] = entry;
        writeIdx += 1;
      }
    }
    entries.length = writeIdx;
  }

  private disposeAllSecretRevealVoices(): void {
    while (this.activeSecretRevealEntries.length > 0) {
      const entry = this.activeSecretRevealEntries.pop();
      if (entry !== undefined && !entry.voice.disposed) {
        this.disposeVoice(entry.voice);
      }
    }
  }

  private cleanupVoiceNodes(voice: TrackedVoice): void {
    if (voice.disposed) {
      return;
    }
    voice.disposed = true;
    for (const source of voice.sources) {
      source.onended = null;
      safeDisconnect(source);
    }
    for (const node of voice.nodes) {
      safeDisconnect(node);
    }
    this.activeVoices.delete(voice);
    this.ambienceVoices.delete(voice);
    this.removeSecretRevealEntry(voice);
  }

  private disposeVoice(voice: TrackedVoice): void {
    if (voice.disposed) {
      return;
    }
    for (const source of voice.sources) {
      source.onended = null;
      safeStop(source);
    }
    this.cleanupVoiceNodes(voice);
  }

  // =========================================================================
  // Procedural Synthesis Recipes (`docs/ART.md` §8.3 — All 14 Cues)
  // =========================================================================

  /** 1. `footstep`: whisper-quiet flagstone step (BP 420–680Hz, Q=2.2, 35ms) + soft sine core (110→65Hz, 25ms), peak ~0.03 */
  private playFootstep(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    reducedStimulus = false,
  ): void {
    const pitch = this.nextPitchJitter();
    const effectiveGainScale = reducedStimulus ? CALM_COMBAT_GAIN_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      if (this.whiteNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.04);
        sources.push(source);
        const rawBpCenter = Math.min(680, Math.max(420, (435 + this.rng() * 225) * pitch));
        // Quantize onto 4 discrete flagstone bands (420 / 505 / 590 / 675Hz) so post-envelope
        // static bandpass buses can be shared across footsteps with bounded cache cardinality.
        const quantizedBpCenter = 420 + Math.round(((rawBpCenter - 420) / 260) * 3) * 85;
        const bp = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'bandpass',
          quantizedBpCenter,
          2.2,
          t,
          nodes,
        );

        const noiseGain = ctx.createGain();
        nodes.push(noiseGain);
        noiseGain.gain.value = MIN_EXP_GAIN;
        setParamValue(noiseGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(noiseGain.gain, 0.028 * effectiveGainScale, t + 0.003);
        expRampParam(noiseGain.gain, MIN_EXP_GAIN, t + 0.035);

        source.connect(noiseGain);
        noiseGain.connect(bp);
        source.start(t, offset, 0.04);
      }

      const osc = ctx.createOscillator();
      sources.push(osc);
      osc.type = 'sine';
      setParamValue(osc.frequency, 110 * pitch, t);
      expRampParam(osc.frequency, 65 * pitch, t + 0.025);

      const oscGain = ctx.createGain();
      nodes.push(oscGain);
      oscGain.gain.value = MIN_EXP_GAIN;
      setParamValue(oscGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(oscGain.gain, 0.022 * effectiveGainScale, t + 0.003);
      expRampParam(oscGain.gain, MIN_EXP_GAIN, t + 0.026);

      osc.connect(oscGain);
      oscGain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.029);
    }, false, t);
  }

  /** 2. `ui-click`: tactile restrained jade tap sine (D4 293.66Hz; confirm adds A4 440.00Hz +35ms), atk 4ms, dec 45–85ms, peak ~0.06 */
  private playUiClick(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    variant: 'focus' | 'confirm',
    reducedStimulus = false,
  ): void {
    const pitch = this.nextPitchJitter();
    const effectiveGainScale = reducedStimulus ? CALM_COMBAT_GAIN_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      const firstOsc = ctx.createOscillator();
      sources.push(firstOsc);
      firstOsc.type = 'sine';
      setParamValue(firstOsc.frequency, PENTATONIC_D_HZ.D4 * pitch, t);

      const firstDecay = variant === 'confirm' ? 0.055 : 0.045;
      const firstPeak = (variant === 'confirm' ? 0.048 : 0.052) * effectiveGainScale;

      const firstGain = ctx.createGain();
      nodes.push(firstGain);
      firstGain.gain.value = MIN_EXP_GAIN;
      setParamValue(firstGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(firstGain.gain, firstPeak, t + 0.004);
      expRampParam(firstGain.gain, MIN_EXP_GAIN, t + 0.004 + firstDecay);

      firstOsc.connect(firstGain);
      firstGain.connect(dest);
      firstOsc.start(t);
      firstOsc.stop(t + 0.008 + firstDecay);

      if (variant === 'confirm') {
        const t2 = t + 0.035;
        const secondOsc = ctx.createOscillator();
        sources.push(secondOsc);
        secondOsc.type = 'sine';
        setParamValue(secondOsc.frequency, PENTATONIC_D_HZ.A4 * pitch, t2);

        const secondGain = ctx.createGain();
        nodes.push(secondGain);
        secondGain.gain.value = MIN_EXP_GAIN;
        setParamValue(secondGain.gain, MIN_EXP_GAIN, t2);
        linearRampParam(secondGain.gain, 0.058 * effectiveGainScale, t2 + 0.004);
        expRampParam(secondGain.gain, MIN_EXP_GAIN, t2 + 0.088);

        secondOsc.connect(secondGain);
        secondGain.connect(dest);
        secondOsc.start(t2);
        secondOsc.stop(t2 + 0.092);
      }
    }, false, t);
  }

  /** 3. `hit-light`: restrained tactile wood/stone hit (full 310→82Hz, LP 2150→880Hz + tight BP 1420Hz Q=3.8; calm 280→95Hz), peak ~0.036 */
  private playHitLight(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const pitch = this.nextPitchJitter() * detuneRatio;
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      const tri = ctx.createOscillator();
      sources.push(tri);
      tri.type = 'triangle';
      const triStartHz = clampFilterHz(ctx, (reducedStimulus ? 280 : 310) * pitch);
      const triEndHz = clampFilterHz(ctx, (reducedStimulus ? 95 : 82) * pitch);
      const triPitchDropSec = reducedStimulus ? 0.065 : 0.056;
      tri.frequency.value = triStartHz;
      setParamValue(tri.frequency, triStartHz, t);
      expRampParam(tri.frequency, triEndHz, t + triPitchDropSec);

      const triLpStartHz = clampFilterHz(
        ctx,
        (reducedStimulus ? 1900 : 2150) * elMul * filterCalmMul,
      );
      const triLpQ = reducedStimulus ? 0.7 : 0.85;
      const triLp = reducedStimulus
        ? this.getOrCreateStaticSfxFilter(ctx, dest, 'lowpass', triLpStartHz, triLpQ, t, nodes)
        : ctx.createBiquadFilter();
      if (!reducedStimulus) {
        nodes.push(triLp);
        triLp.type = 'lowpass';
        triLp.frequency.value = triLpStartHz;
        setParamValue(triLp.frequency, triLpStartHz, t);
        const triLpEndHz = clampFilterHz(ctx, 880 * elMul);
        if (triLpEndHz < triLpStartHz) {
          expRampParam(triLp.frequency, triLpEndHz, t + 0.062);
        }
        triLp.Q.value = triLpQ;
      }

      const triGain = ctx.createGain();
      nodes.push(triGain);
      triGain.gain.value = MIN_EXP_GAIN;
      setParamValue(triGain.gain, MIN_EXP_GAIN, t);
      const triPeak = (reducedStimulus ? 0.032 : 0.036) * effectiveGainScale;
      const triAttackSec = reducedStimulus ? 0.002 : 0.0025;
      linearRampParam(triGain.gain, triPeak, t + triAttackSec);
      expRampParam(triGain.gain, MIN_EXP_GAIN, t + 0.068);

      if (reducedStimulus) {
        tri.connect(triGain);
        triGain.connect(triLp);
      } else {
        tri.connect(triLp);
        triLp.connect(triGain);
        triGain.connect(dest);
      }
      tri.start(t);
      tri.stop(t + 0.072);

      if (this.whiteNoiseBuffer !== null) {
        const clickDurationSec = reducedStimulus ? 0.022 : 0.018;
        const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, clickDurationSec);
        sources.push(source);
        const clickBp = ctx.createBiquadFilter();
        nodes.push(clickBp);
        clickBp.type = 'bandpass';
        const clickBpFreq = clampFilterHz(
          ctx,
          (reducedStimulus ? 1200 : 1420) * pitch * elMul * filterCalmMul,
        );
        clickBp.frequency.value = clickBpFreq;
        setParamValue(clickBp.frequency, clickBpFreq, t);
        clickBp.Q.value = reducedStimulus ? 3.0 : 3.8;

        const clickGain = ctx.createGain();
        nodes.push(clickGain);
        clickGain.gain.value = MIN_EXP_GAIN;
        setParamValue(clickGain.gain, MIN_EXP_GAIN, t);
        const clickPeak = (reducedStimulus ? 0.018 : 0.02) * effectiveGainScale;
        const clickDecaySec = reducedStimulus ? 0.02 : 0.016;
        linearRampParam(clickGain.gain, clickPeak, t + 0.002);
        expRampParam(clickGain.gain, MIN_EXP_GAIN, t + clickDecaySec);

        source.connect(clickBp);
        clickBp.connect(clickGain);
        clickGain.connect(dest);
        source.start(t, offset, clickDurationSec);
      }
    }, false, t);
  }

  private appendHitHeavyLayers(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    scale: number,
    element: ElementId | undefined,
    sources: AudioScheduledSourceNode[],
    nodes: AudioNode[],
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveScale = reducedStimulus ? scale * CALM_COMBAT_GAIN_SCALE : scale;

    const drum = ctx.createOscillator();
    sources.push(drum);
    drum.type = 'sine';
    setParamValue(drum.frequency, 160 * detuneRatio, t);
    expRampParam(drum.frequency, 48 * detuneRatio, t + 0.125);

    const drumGain = ctx.createGain();
    nodes.push(drumGain);
    drumGain.gain.value = MIN_EXP_GAIN;
    setParamValue(drumGain.gain, MIN_EXP_GAIN, t);
    linearRampParam(drumGain.gain, 0.045 * effectiveScale, t + 0.003);
    expRampParam(drumGain.gain, MIN_EXP_GAIN, t + 0.129);

    drum.connect(drumGain);
    drumGain.connect(dest);
    drum.start(t);
    drum.stop(t + 0.135);

    if (this.pinkNoiseBuffer !== null) {
      const source = this.createNoiseBufferSource(ctx, this.pinkNoiseBuffer);
      const offset = this.nextNoiseOffset(this.pinkNoiseBuffer, 0.135);
      sources.push(source);
      const baseLpFreq = 650 * elMul;
      const lpFreq = reducedStimulus ? baseLpFreq * CALM_COMBAT_FILTER_SCALE : baseLpFreq;
      const lp = this.getOrCreateStaticSfxFilter(ctx, dest, 'lowpass', lpFreq, 0.9, t, nodes);

      const noiseGain = ctx.createGain();
      nodes.push(noiseGain);
      noiseGain.gain.value = MIN_EXP_GAIN;
      setParamValue(noiseGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(noiseGain.gain, 0.022 * effectiveScale, t + 0.002);
      expRampParam(noiseGain.gain, MIN_EXP_GAIN, t + 0.128);

      source.connect(noiseGain);
      noiseGain.connect(lp);
      source.start(t, offset, 0.135);
    }
  }

  /** 4. `hit-heavy`: whisper-restrained routine impact (160→48Hz + LP 650Hz pink noise), peak ~0.06 */
  private playHitHeavy(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    scale: number,
    element: ElementId | undefined,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    this.runTrackedVoice((sources, nodes) => {
      this.appendHitHeavyLayers(
        ctx,
        dest,
        t,
        scale,
        element,
        sources,
        nodes,
        detuneRatio,
        reducedStimulus,
      );
    }, false, t);
  }

  /** 5. `hit-crit`: light impact + delicate bronze chime (A4 440Hz + 1214.40Hz [2.76x]), LP 1800Hz, dec 320ms, peak ~0.09 */
  private playHitCrit(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const chimeGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    this.runTrackedVoice((sources, nodes) => {
      // Scaled heavy impact body so impact + bronze chime sums cleanly around ~0.09 in one atomic voice
      this.appendHitHeavyLayers(
        ctx,
        dest,
        t,
        0.72 * gainScale,
        element,
        sources,
        nodes,
        detuneRatio,
        reducedStimulus,
      );

      const baseChimeLpFreq = Math.min(1800, 1800 * elMul);
      const chimeLpFreq = reducedStimulus
        ? baseChimeLpFreq * CALM_COMBAT_FILTER_SCALE
        : baseChimeLpFreq;
      const chimeLp = this.getOrCreateStaticSfxFilter(
        ctx,
        dest,
        'lowpass',
        chimeLpFreq,
        0.8,
        t,
        nodes,
      );

      const fundamental = ctx.createOscillator();
      sources.push(fundamental);
      fundamental.type = 'sine';
      setParamValue(fundamental.frequency, PENTATONIC_D_HZ.A4 * detuneRatio, t);

      const fundGain = ctx.createGain();
      nodes.push(fundGain);
      fundGain.gain.value = MIN_EXP_GAIN;
      setParamValue(fundGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(fundGain.gain, 0.045 * chimeGainScale, t + 0.004);
      expRampParam(fundGain.gain, MIN_EXP_GAIN, t + 0.324);

      fundamental.connect(fundGain);
      fundGain.connect(chimeLp);
      fundamental.start(t);
      fundamental.stop(t + 0.33);

      const overtone = ctx.createOscillator();
      sources.push(overtone);
      overtone.type = 'sine';
      setParamValue(overtone.frequency, 1214.4 * detuneRatio, t); // 440.00 * 2.76

      const overGain = ctx.createGain();
      nodes.push(overGain);
      overGain.gain.value = MIN_EXP_GAIN;
      setParamValue(overGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(overGain.gain, 0.016 * chimeGainScale, t + 0.004);
      expRampParam(overGain.gain, MIN_EXP_GAIN, t + 0.24);

      overtone.connect(overGain);
      overGain.connect(chimeLp);
      overtone.start(t);
      overtone.stop(t + 0.246);
    }, false, t);
  }

  /** 6. `shield-break`: restrained HP shatter + 3 soft descending jade chimes (D5→C5→A4) + ducking, peak ~0.12 */
  private playShieldBreak(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    shouldDuck = true,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    this.runTrackedVoice((sources, nodes) => {
      let chimeDest: AudioNode = dest;
      const baseSoftCapFreq = Math.min(8200, 7200 * elMul);
      const softCapFreq = clampFilterHz(
        ctx,
        reducedStimulus ? baseSoftCapFreq * CALM_SHIELD_BREAK_LP_SCALE : baseSoftCapFreq,
      );

      if (this.whiteNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.1);
        sources.push(source);
        const hp = ctx.createBiquadFilter();
        nodes.push(hp);
        hp.type = 'highpass';
        const hpFreq = clampFilterHz(ctx, 2400);
        hp.frequency.value = hpFreq;
        setParamValue(hp.frequency, hpFreq, t);
        hp.Q.value = 1.0;

        const softCap = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'lowpass',
          softCapFreq,
          0.7,
          t,
          nodes,
        );

        const shatterGain = ctx.createGain();
        nodes.push(shatterGain);
        shatterGain.gain.value = MIN_EXP_GAIN;
        setParamValue(shatterGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(shatterGain.gain, 0.065 * effectiveGainScale, t + 0.003);
        expRampParam(shatterGain.gain, MIN_EXP_GAIN, t + 0.093);

        source.connect(hp);
        hp.connect(shatterGain);
        shatterGain.connect(softCap);
        if (reducedStimulus) {
          chimeDest = softCap;
        }
        source.start(t, offset, 0.1);
      } else if (reducedStimulus) {
        const softCap = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'lowpass',
          softCapFreq,
          0.7,
          t,
          nodes,
        );
        chimeDest = softCap;
      }

      for (let i = 0; i < SHIELD_BREAK_CHIMES_HZ.length; i++) {
        const freq = SHIELD_BREAK_CHIMES_HZ[i];
        if (freq === undefined) {
          continue;
        }
        const ti = t + i * 0.028;

        const fund = ctx.createOscillator();
        sources.push(fund);
        fund.type = 'sine';
        setParamValue(fund.frequency, freq * detuneRatio, ti);

        const fundGain = ctx.createGain();
        nodes.push(fundGain);
        fundGain.gain.value = MIN_EXP_GAIN;
        setParamValue(fundGain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(fundGain.gain, 0.032 * effectiveGainScale, ti + 0.004);
        expRampParam(fundGain.gain, MIN_EXP_GAIN, ti + 0.364);

        fund.connect(fundGain);
        fundGain.connect(chimeDest);
        fund.start(ti);
        fund.stop(ti + 0.37);

        // Subtle 2nd harmonic for jade shimmer — omitted in reducedStimulus calm mode
        if (!reducedStimulus) {
          const harm = ctx.createOscillator();
          sources.push(harm);
          harm.type = 'sine';
          setParamValue(harm.frequency, freq * 2 * detuneRatio, ti);

          const harmGain = ctx.createGain();
          nodes.push(harmGain);
          harmGain.gain.value = MIN_EXP_GAIN;
          setParamValue(harmGain.gain, MIN_EXP_GAIN, ti);
          linearRampParam(harmGain.gain, 0.008 * effectiveGainScale, ti + 0.004);
          expRampParam(harmGain.gain, MIN_EXP_GAIN, ti + 0.21);

          harm.connect(harmGain);
          harmGain.connect(dest);
          harm.start(ti);
          harm.stop(ti + 0.216);
        }
      }
    }, false, t);
    if (shouldDuck) {
      try {
        this.duckAmbience(t);
      } catch {
        // Non-fatal ambience ducking failure must not invalidate an already-started voice
      }
    }
  }

  /** 7. `weakness-add`: whisper-quiet descending stone tap (G3→D3, triangle, LP 700Hz hard cap + stone-settle tail rolloff), peak ~0.05 */
  private playWeaknessAdd(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    this.runTrackedVoice((sources, nodes) => {
      const lp = ctx.createBiquadFilter();
      nodes.push(lp);
      lp.type = 'lowpass';
      const baseLpFreq = Math.min(700, 700 * elMul);
      const lpFreq = clampFilterHz(
        ctx,
        reducedStimulus ? baseLpFreq * CALM_COMBAT_FILTER_SCALE : baseLpFreq,
      );
      const lpTailFreq = clampFilterHz(ctx, lpFreq * 0.72);
      lp.frequency.value = lpFreq;
      setParamValue(lp.frequency, lpFreq, t);
      setParamValue(lp.frequency, lpFreq, t + 0.055);
      expRampParam(lp.frequency, lpTailFreq, t + 0.215);
      lp.Q.value = reducedStimulus ? 0.8 : 1.0;
      lp.connect(dest);

      for (let i = 0; i < WEAKNESS_ADD_STEPS.length; i++) {
        const step = WEAKNESS_ADD_STEPS[i];
        if (step === undefined) {
          continue;
        }
        const ti = t + step.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        const stepFreq = step.freq * detuneRatio;
        osc.frequency.value = stepFreq;
        setParamValue(osc.frequency, stepFreq, ti);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(
          gain.gain,
          Math.max(MIN_EXP_GAIN, step.peak * effectiveGainScale),
          ti + 0.004,
        );
        expRampParam(gain.gain, MIN_EXP_GAIN, ti + 0.004 + step.decay);

        osc.connect(gain);
        gain.connect(lp);
        osc.start(ti);
        osc.stop(ti + 0.01 + step.decay);
      }
    }, false, t);
  }

  private appendClanFilteredNoise(
    ctx: AudioContext,
    lp: BiquadFilterNode,
    t: number,
    elMul: number,
    filterCalmMul: number,
    effectiveGainScale: number,
    sources: AudioScheduledSourceNode[],
    nodes: AudioNode[],
    buffer: AudioBuffer | null,
    bpFreqHz: number,
    q: number,
    durSec: number,
    peak: number,
  ): void {
    if (buffer === null) return;
    const rawPlayDur = durSec + 0.01;
    const bufDur =
      Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : rawPlayDur;
    const playDur = Math.min(rawPlayDur, bufDur);
    const source = this.createNoiseBufferSource(ctx, buffer);
    const offset = this.nextNoiseOffset(buffer, playDur);
    sources.push(source);
    const bp = ctx.createBiquadFilter();
    nodes.push(bp);
    const ng = ctx.createGain();
    nodes.push(ng);
    bp.type = 'bandpass';
    const scaledBp = clampFilterHz(ctx, bpFreqHz * elMul * filterCalmMul);
    bp.frequency.value = scaledBp;
    setParamValue(bp.frequency, scaledBp, t);
    bp.Q.value = q;
    const attackSec = Math.min(0.003, playDur * 0.25);
    const releaseSec = Math.max(attackSec + 0.006, Math.min(durSec, playDur));
    ng.gain.value = MIN_EXP_GAIN;
    setParamValue(ng.gain, MIN_EXP_GAIN, t);
    linearRampParam(
      ng.gain,
      Math.max(MIN_EXP_GAIN, peak * effectiveGainScale),
      t + attackSec,
    );
    expRampParam(ng.gain, MIN_EXP_GAIN, t + releaseSec);
    source.connect(bp);
    bp.connect(ng);
    ng.connect(lp);
    source.start(t, offset, playDur);
  }

  /**
   * 7b. Four-clan payoff voices (`clan-echo`, `clan-ember`, `clan-corrode`, `clan-seal`):
   * Distinct WuXing-tinted nocturnal D-minor pentatonic / filtered-noise cues routed from
   * `playBattleEvent` without expanding locked `SfxCueId`; summed parallel peak strictly <= 0.11,
   * Nyquist-clamped via `clampFilterHz`, and calm-softened under `reducedStimulus`.
   */
  private playClanPayoffVoice(
    ctx: AudioContext,
    dest: GainNode,
    clanKey: ClanPayoffCueKey,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;

    this.runTrackedVoice((sources, nodes) => {
      const lpQ =
        clanKey === 'clan-corrode'
          ? reducedStimulus
            ? 0.85
            : 1.1
          : clanKey === 'clan-echo'
            ? reducedStimulus
              ? 0.78
              : 0.9
            : reducedStimulus
              ? 0.82
              : 1.0;
      let lp: BiquadFilterNode;
      if (clanKey === 'clan-ember') {
        const baseLpFreq = Math.min(CLAN_EMBER_MAX_LP_HZ, CLAN_EMBER_BASE_LP_HZ * elMul);
        lp = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'lowpass',
          baseLpFreq * filterCalmMul,
          lpQ,
          t,
          nodes,
        );
      } else if (clanKey === 'clan-seal') {
        const baseLpFreq = Math.min(CLAN_SEAL_MAX_LP_HZ, CLAN_SEAL_BASE_LP_HZ * elMul);
        lp = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'lowpass',
          baseLpFreq * filterCalmMul,
          lpQ,
          t,
          nodes,
        );
      } else {
        lp = ctx.createBiquadFilter();
        nodes.push(lp);
        lp.type = 'lowpass';
        lp.Q.value = lpQ;
        lp.connect(dest);
      }

      switch (clanKey) {
        case 'clan-echo': {
          const baseLpFreq = Math.min(CLAN_ECHO_MAX_LP_HZ, CLAN_ECHO_BASE_LP_HZ * elMul);
          const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
          const lpTailFreq = clampFilterHz(ctx, lpFreq * 0.72);
          lp.frequency.value = lpFreq;
          setParamValue(lp.frequency, lpFreq, t);
          setParamValue(lp.frequency, lpFreq, t + 0.056);
          expRampParam(lp.frequency, lpTailFreq, t + 0.223);

          const primary = ctx.createOscillator();
          sources.push(primary);
          const pGain = ctx.createGain();
          nodes.push(pGain);
          primary.type = 'sine';
          const primaryFreq = PENTATONIC_D_HZ.A4 * detuneRatio;
          primary.frequency.value = primaryFreq;
          setParamValue(primary.frequency, primaryFreq, t);
          pGain.gain.value = MIN_EXP_GAIN;
          setParamValue(pGain.gain, MIN_EXP_GAIN, t);
          linearRampParam(
            pGain.gain,
            Math.max(MIN_EXP_GAIN, 0.06 * effectiveGainScale),
            t + 0.004,
          );
          expRampParam(pGain.gain, MIN_EXP_GAIN, t + 0.135);
          primary.connect(pGain);
          pGain.connect(lp);
          primary.start(t);
          primary.stop(t + 0.145);

          const tEcho = t + 0.048;
          const echoOsc = ctx.createOscillator();
          sources.push(echoOsc);
          const eGain = ctx.createGain();
          nodes.push(eGain);
          echoOsc.type = 'triangle';
          const echoFreq = PENTATONIC_D_HZ.D5 * detuneRatio;
          echoOsc.frequency.value = echoFreq;
          setParamValue(echoOsc.frequency, echoFreq, tEcho);
          eGain.gain.value = MIN_EXP_GAIN;
          setParamValue(eGain.gain, MIN_EXP_GAIN, tEcho);
          linearRampParam(
            eGain.gain,
            Math.max(MIN_EXP_GAIN, 0.036 * effectiveGainScale),
            tEcho + 0.005,
          );
          expRampParam(eGain.gain, MIN_EXP_GAIN, tEcho + 0.165);
          echoOsc.connect(eGain);
          eGain.connect(lp);
          echoOsc.start(tEcho);
          echoOsc.stop(tEcho + 0.175);

          // Delayed (+52ms) narrow high-Q D6 bronze-chime resonance shimmer (routed through shared `lp`,
          // omitted under `reducedStimulus`; static parallel sum 0.060 + 0.036 + 0.014 = 0.110 <= 0.11)
          const shimmerBuf = this.whiteNoiseBuffer ?? this.pinkNoiseBuffer;
          if (!reducedStimulus && shimmerBuf !== null) {
            const bufDur =
              Number.isFinite(shimmerBuf.duration) && shimmerBuf.duration > 0
                ? shimmerBuf.duration
                : 0.14;
            const shimmerDur = Math.min(0.14, bufDur);
            const tShimmer = t + 0.052;
            const source = this.createNoiseBufferSource(ctx, shimmerBuf);
            const offset = this.nextNoiseOffset(shimmerBuf, shimmerDur);
            sources.push(source);

            const shimmerBp = ctx.createBiquadFilter();
            nodes.push(shimmerBp);
            const shimmerGain = ctx.createGain();
            nodes.push(shimmerGain);

            shimmerBp.type = 'bandpass';
            shimmerBp.Q.value = 10;
            const shimmerBpHz = clampFilterHz(
              ctx,
              UNLOCK_CHIME_D6_HZ * detuneRatio * elMul * filterCalmMul,
            );
            shimmerBp.frequency.value = shimmerBpHz;
            setParamValue(shimmerBp.frequency, shimmerBpHz, tShimmer);

            const shimmerAttackSec = Math.min(0.008, shimmerDur * 0.25);
            const shimmerReleaseSec = Math.max(shimmerAttackSec + 0.01, shimmerDur - 0.008);
            shimmerGain.gain.value = MIN_EXP_GAIN;
            setParamValue(shimmerGain.gain, MIN_EXP_GAIN, tShimmer);
            linearRampParam(
              shimmerGain.gain,
              Math.max(MIN_EXP_GAIN, 0.014 * effectiveGainScale),
              tShimmer + shimmerAttackSec,
            );
            expRampParam(shimmerGain.gain, MIN_EXP_GAIN, tShimmer + shimmerReleaseSec);

            source.connect(shimmerBp);
            shimmerBp.connect(shimmerGain);
            shimmerGain.connect(lp);
            source.start(tShimmer, offset, shimmerDur);
          }
          break;
        }
        case 'clan-ember': {
          this.appendClanFilteredNoise(
            ctx,
            lp,
            t,
            elMul,
            filterCalmMul,
            effectiveGainScale,
            sources,
            nodes,
            this.whiteNoiseBuffer ?? this.pinkNoiseBuffer,
            1150,
            1.8,
            0.028,
            0.044,
          );

          const osc = ctx.createOscillator();
          sources.push(osc);
          const gain = ctx.createGain();
          nodes.push(gain);
          osc.type = 'triangle';
          const emberStartFreq = PENTATONIC_D_HZ.F3 * detuneRatio;
          osc.frequency.value = emberStartFreq;
          setParamValue(osc.frequency, emberStartFreq, t);
          expRampParam(osc.frequency, PENTATONIC_D_HZ.D3 * detuneRatio, t + 0.11);
          gain.gain.value = MIN_EXP_GAIN;
          setParamValue(gain.gain, MIN_EXP_GAIN, t);
          linearRampParam(
            gain.gain,
            Math.max(MIN_EXP_GAIN, 0.056 * effectiveGainScale),
            t + 0.004,
          );
          expRampParam(gain.gain, MIN_EXP_GAIN, t + 0.13);
          osc.connect(gain);
          gain.connect(lp);
          osc.start(t);
          osc.stop(t + 0.14);
          break;
        }
        case 'clan-corrode': {
          const baseLpFreq = Math.min(CLAN_CORRODE_MAX_LP_HZ, CLAN_CORRODE_BASE_LP_HZ * elMul);
          const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
          const lpTailFreq = clampFilterHz(ctx, lpFreq * 0.58);
          lp.frequency.value = lpFreq;
          setParamValue(lp.frequency, lpFreq, t);
          setParamValue(lp.frequency, lpFreq, t + 0.018);
          expRampParam(lp.frequency, lpTailFreq, t + 0.164);

          this.appendClanFilteredNoise(
            ctx,
            lp,
            t,
            elMul,
            filterCalmMul,
            effectiveGainScale,
            sources,
            nodes,
            this.pinkNoiseBuffer ?? this.whiteNoiseBuffer,
            880,
            1.6,
            0.048,
            0.042,
          );

          const tDrop = t + 0.014;
          const osc = ctx.createOscillator();
          sources.push(osc);
          const gain = ctx.createGain();
          nodes.push(gain);
          osc.type = 'triangle';
          const corrodeStartFreq = PENTATONIC_D_HZ.G3 * detuneRatio;
          osc.frequency.value = corrodeStartFreq;
          setParamValue(osc.frequency, corrodeStartFreq, tDrop);
          expRampParam(osc.frequency, PENTATONIC_D_HZ.D3 * detuneRatio, tDrop + 0.12);
          gain.gain.value = MIN_EXP_GAIN;
          setParamValue(gain.gain, MIN_EXP_GAIN, tDrop);
          linearRampParam(
            gain.gain,
            Math.max(MIN_EXP_GAIN, 0.05 * effectiveGainScale),
            tDrop + 0.005,
          );
          expRampParam(gain.gain, MIN_EXP_GAIN, tDrop + 0.14);
          osc.connect(gain);
          gain.connect(lp);
          osc.start(tDrop);
          osc.stop(tDrop + 0.15);
          break;
        }
        case 'clan-seal': {
          this.appendClanFilteredNoise(
            ctx,
            lp,
            t,
            elMul,
            filterCalmMul,
            effectiveGainScale,
            sources,
            nodes,
            this.whiteNoiseBuffer ?? this.pinkNoiseBuffer,
            980,
            2.0,
            0.018,
            0.036,
          );

          const thock = ctx.createOscillator();
          sources.push(thock);
          const tGain = ctx.createGain();
          nodes.push(tGain);
          thock.type = 'triangle';
          const thockFreq = PENTATONIC_D_HZ.D3 * detuneRatio;
          thock.frequency.value = thockFreq;
          setParamValue(thock.frequency, thockFreq, t);
          tGain.gain.value = MIN_EXP_GAIN;
          setParamValue(tGain.gain, MIN_EXP_GAIN, t);
          linearRampParam(
            tGain.gain,
            Math.max(MIN_EXP_GAIN, 0.052 * effectiveGainScale),
            t + 0.003,
          );
          expRampParam(tGain.gain, MIN_EXP_GAIN, t + 0.115);
          thock.connect(tGain);
          tGain.connect(lp);
          thock.start(t);
          thock.stop(t + 0.125);

          const tOver = t + 0.01;
          const overtone = ctx.createOscillator();
          sources.push(overtone);
          const oGain = ctx.createGain();
          nodes.push(oGain);
          overtone.type = 'sine';
          const overtoneFreq = PENTATONIC_D_HZ.A3 * detuneRatio;
          overtone.frequency.value = overtoneFreq;
          setParamValue(overtone.frequency, overtoneFreq, tOver);
          oGain.gain.value = MIN_EXP_GAIN;
          setParamValue(oGain.gain, MIN_EXP_GAIN, tOver);
          linearRampParam(
            oGain.gain,
            Math.max(MIN_EXP_GAIN, 0.02 * effectiveGainScale),
            tOver + 0.004,
          );
          expRampParam(oGain.gain, MIN_EXP_GAIN, tOver + 0.09);
          overtone.connect(oGain);
          oGain.connect(lp);
          overtone.start(tOver);
          overtone.stop(tOver + 0.1);
          break;
        }
        default: {
          const exhaustiveCheck: never = clanKey;
          void exhaustiveCheck;
          break;
        }
      }
    }, false, t);
  }

  /**
   * 8. `heal`: WuXing-tinted ascending D-minor pentatonic jade-bell 2-stage bloom (F4→A4)
   * with gentle ascending jade-canopy filtered shimmer routed through a shared voice lowpass
   * filter (`HEAL_BASE_LP_HZ * getElementFilterMultiplier(element)`), summed peak <= 0.10.
   */
  private playHeal(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    const baseLpFreq = Math.min(HEAL_MAX_LP_HZ, HEAL_BASE_LP_HZ * elMul);
    const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
    const lpTailFreq = clampFilterHz(ctx, lpFreq * 0.68);

    this.runTrackedVoice((sources, nodes) => {
      const healLp = ctx.createBiquadFilter();
      nodes.push(healLp);
      healLp.type = 'lowpass';
      healLp.Q.value = reducedStimulus ? 0.78 : 1.05;
      healLp.frequency.value = lpFreq;
      setParamValue(healLp.frequency, lpFreq, t);
      setParamValue(healLp.frequency, lpFreq, t + 0.068);
      expRampParam(healLp.frequency, lpTailFreq, t + 0.47);
      healLp.connect(dest);

      // Gentle ascending jade-canopy vitality shimmer routed strictly through `healLp`
      const shimmerBuf = this.pinkNoiseBuffer ?? this.whiteNoiseBuffer;
      if (shimmerBuf !== null) {
        const bufDur =
          Number.isFinite(shimmerBuf.duration) && shimmerBuf.duration > 0
            ? shimmerBuf.duration
            : 0.19;
        const shimmerDur = Math.min(0.19, bufDur);
        const tShimmer = t + 0.01;
        const source = this.createNoiseBufferSource(ctx, shimmerBuf);
        const offset = this.nextNoiseOffset(shimmerBuf, shimmerDur);
        sources.push(source);

        const shimmerBp = ctx.createBiquadFilter();
        const shimmerGain = ctx.createGain();
        nodes.push(shimmerBp, shimmerGain);

        shimmerBp.type = 'bandpass';
        shimmerBp.Q.value = reducedStimulus ? 1.4 : 1.9;
        const shimmerStartHz = clampFilterHz(ctx, 1180 * elMul * filterCalmMul);
        const shimmerEndHz = clampFilterHz(ctx, 1760 * elMul * filterCalmMul);
        shimmerBp.frequency.value = shimmerStartHz;
        setParamValue(shimmerBp.frequency, shimmerStartHz, tShimmer);
        expRampParam(
          shimmerBp.frequency,
          shimmerEndHz,
          tShimmer + Math.max(0.01, Math.min(0.16, shimmerDur * 0.85)),
        );

        const shimmerAttackSec = Math.min(0.026, shimmerDur * 0.25);
        const shimmerReleaseSec = Math.max(shimmerAttackSec + 0.01, shimmerDur - 0.01);
        const shimmerPeak = Math.max(MIN_EXP_GAIN, 0.012 * effectiveGainScale);
        shimmerGain.gain.value = MIN_EXP_GAIN;
        setParamValue(shimmerGain.gain, MIN_EXP_GAIN, tShimmer);
        linearRampParam(shimmerGain.gain, shimmerPeak, tShimmer + shimmerAttackSec);
        expRampParam(shimmerGain.gain, MIN_EXP_GAIN, tShimmer + shimmerReleaseSec);

        source.connect(shimmerBp);
        shimmerBp.connect(shimmerGain);
        shimmerGain.connect(healLp);
        source.start(tShimmer, offset, shimmerDur);
      }

      // Two-stage D-minor pentatonic ascending jade-bell bloom (F4 -> A4), static peak sum <= 0.098
      for (let i = 0; i < HEAL_NOTES.length; i++) {
        const note = HEAL_NOTES[i];
        if (note === undefined) {
          continue;
        }
        const ti = t + note.offset;

        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        const noteFreq = note.freq * detuneRatio;
        osc.frequency.value = noteFreq;
        setParamValue(osc.frequency, noteFreq, ti);

        const gain = ctx.createGain();
        nodes.push(gain);
        const notePeak = Math.max(MIN_EXP_GAIN, note.peak * effectiveGainScale);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(gain.gain, notePeak, ti + note.attackSec);
        expRampParam(gain.gain, MIN_EXP_GAIN, ti + note.attackSec + note.decaySec);

        osc.connect(gain);
        gain.connect(healLp);
        osc.start(ti);
        osc.stop(ti + note.attackSec + note.decaySec + 0.008);
      }
    }, false, t);
  }

  /**
   * 9. `unit-swap`: crisp two-stage tactical cue (total span 120ms <= 180ms, combined peak <= 0.11 <= 0.26):
   * - Stage 1 (`t + 0ms`, ~75ms): restrained bandpass cloth/air whoosh (peak <= 0.036) + rising jade slide (`G4`).
   * - Stage 2 (`t + 55ms`, 65ms): grounded tactile jade-stone landing (`triangle` chime + crisp high-Q tick,
   *   subtly pitch-tinted across the 5 WuXing elements; softened & tick-free under `reducedStimulus`).
   */
  private playUnitSwap(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    element?: ElementId,
    reducedStimulus = false,
  ): void {
    const validElement = isValidElementId(element) ? element : undefined;
    const filterBias = getElementFilterMultiplier(validElement);
    const calmScale = reducedStimulus ? 0.62 : 1.0;

    this.runTrackedVoice((sources, nodes) => {
      // Stage 1a: quick restrained bandpass cloth/air whoosh (t + 0ms, ~75ms envelope)
      if (this.pinkNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.pinkNoiseBuffer);
        const offset = this.nextNoiseOffset(this.pinkNoiseBuffer, 0.08);
        sources.push(source);
        const bp = ctx.createBiquadFilter();
        nodes.push(bp);
        bp.type = 'bandpass';
        bp.Q.value = reducedStimulus ? 1.6 : 2.2;
        const sweepStartHz = clampFilterHz(ctx, Math.round(320 * filterBias));
        const sweepEndHz = clampFilterHz(ctx, Math.round(980 * filterBias));
        bp.frequency.value = sweepStartHz;
        setParamValue(bp.frequency, sweepStartHz, t);
        expRampParam(bp.frequency, sweepEndHz, t + 0.072);

        const sweepGain = ctx.createGain();
        nodes.push(sweepGain);
        sweepGain.gain.value = MIN_EXP_GAIN;
        setParamValue(sweepGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(sweepGain.gain, 0.036 * gainScale * calmScale, t + 0.022);
        expRampParam(sweepGain.gain, MIN_EXP_GAIN, t + 0.075);

        source.connect(bp);
        bp.connect(sweepGain);
        sweepGain.connect(dest);
        source.start(t, offset, 0.08);
      }

      // Stage 1b: rising wood/jade slide bridge (t + 28ms -> t + 80ms)
      const tSlide = t + 0.028;
      const slideOsc = ctx.createOscillator();
      sources.push(slideOsc);
      slideOsc.type = 'sine';
      const slideStartHz = PENTATONIC_D_HZ.G4 * detuneRatio;
      const slideGlideRatio =
        validElement === 'earth' ? 0.94 : validElement === 'metal' ? 1.12 : 1.06;
      const slideEndHz = slideStartHz * slideGlideRatio;
      slideOsc.frequency.value = slideStartHz;
      setParamValue(slideOsc.frequency, slideStartHz, tSlide);
      expRampParam(slideOsc.frequency, slideEndHz, tSlide + 0.044);

      const slideGain = ctx.createGain();
      nodes.push(slideGain);
      slideGain.gain.value = MIN_EXP_GAIN;
      setParamValue(slideGain.gain, MIN_EXP_GAIN, tSlide);
      linearRampParam(slideGain.gain, 0.042 * gainScale * calmScale, tSlide + 0.005);
      expRampParam(slideGain.gain, MIN_EXP_GAIN, tSlide + 0.047);

      slideOsc.connect(slideGain);
      slideGain.connect(dest);
      slideOsc.start(tSlide);
      slideOsc.stop(tSlide + 0.052);

      // Stage 2a: grounded tactile jade-stone landing triangle chime (t + 55ms, 65ms duration)
      const tLand = t + 0.055;
      const landBaseHz =
        validElement !== undefined ? UNIT_SWAP_LANDING_PITCH_HZ[validElement] : PENTATONIC_D_HZ.A4;
      const landFreq = landBaseHz * detuneRatio;

      const landOsc = ctx.createOscillator();
      sources.push(landOsc);
      landOsc.type = 'triangle';
      landOsc.frequency.value = landFreq;
      setParamValue(landOsc.frequency, landFreq, tLand);
      expRampParam(landOsc.frequency, landFreq * 0.992, tLand + 0.058);

      const landLp = ctx.createBiquadFilter();
      nodes.push(landLp);
      landLp.type = 'lowpass';
      landLp.Q.value = 1.0;
      const landCutoff = clampFilterHz(
        ctx,
        Math.min(3400, Math.round((reducedStimulus ? 1450 : 2150) * filterBias)),
      );
      landLp.frequency.value = landCutoff;
      setParamValue(landLp.frequency, landCutoff, tLand);

      const landGain = ctx.createGain();
      nodes.push(landGain);
      landGain.gain.value = MIN_EXP_GAIN;
      setParamValue(landGain.gain, MIN_EXP_GAIN, tLand);
      linearRampParam(landGain.gain, 0.04 * gainScale * calmScale, tLand + 0.004);
      expRampParam(landGain.gain, MIN_EXP_GAIN, tLand + 0.062);

      landOsc.connect(landLp);
      landLp.connect(landGain);
      landGain.connect(dest);
      landOsc.start(tLand);
      landOsc.stop(tLand + 0.065);

      // Stage 2b: crisp high-Q jade/stone landing tick (omitted in reducedStimulus calm mode)
      if (!reducedStimulus && this.whiteNoiseBuffer !== null) {
        const tickSrc = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const tickOffset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.03);
        sources.push(tickSrc);
        const tickBp = ctx.createBiquadFilter();
        nodes.push(tickBp);
        tickBp.type = 'bandpass';
        tickBp.Q.value = 6.5;
        const tickFreq = clampFilterHz(
          ctx,
          (validElement !== undefined ? UNIT_SWAP_TICK_FREQ_HZ[validElement] : 2240) * detuneRatio,
        );
        tickBp.frequency.value = tickFreq;
        setParamValue(tickBp.frequency, tickFreq, tLand);

        const tickGain = ctx.createGain();
        nodes.push(tickGain);
        tickGain.gain.value = MIN_EXP_GAIN;
        setParamValue(tickGain.gain, MIN_EXP_GAIN, tLand);
        linearRampParam(tickGain.gain, 0.032 * gainScale, tLand + 0.002);
        expRampParam(tickGain.gain, MIN_EXP_GAIN, tLand + 0.025);

        tickSrc.connect(tickBp);
        tickBp.connect(tickGain);
        tickGain.connect(dest);
        tickSrc.start(tLand, tickOffset, 0.03);
      }
    }, false, t);
  }

  /** 9b. `unit-defeat`: hero accent toll for a fallen beast (G3→D3→A2 muted bronze descent + dark lowpass breath + ducking), peak ~0.34 */
  private playUnitDefeat(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    shouldDuck = true,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    this.runTrackedVoice((sources, nodes) => {
      const lpFreq = reducedStimulus ? 620 * CALM_COMBAT_FILTER_SCALE : 620;
      const lp = this.getOrCreateStaticSfxFilter(ctx, dest, 'lowpass', lpFreq, 1.1, t, nodes);

      for (let i = 0; i < UNIT_DEFEAT_TOLL_NOTES.length; i++) {
        const note = UNIT_DEFEAT_TOLL_NOTES[i];
        if (note === undefined) {
          continue;
        }
        const ti = t + note.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        setParamValue(osc.frequency, note.freq * detuneRatio, ti);
        expRampParam(osc.frequency, note.freq * 0.94 * detuneRatio, ti + note.decay);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(gain.gain, note.peak * effectiveGainScale, ti + 0.012);
        expRampParam(gain.gain, MIN_EXP_GAIN, ti + 0.012 + note.decay);

        osc.connect(gain);
        gain.connect(lp);
        osc.start(ti);
        osc.stop(ti + 0.02 + note.decay);
      }

      if (this.pinkNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.pinkNoiseBuffer);
        const offset = this.nextNoiseOffset(this.pinkNoiseBuffer, 0.34);
        sources.push(source);
        const breathGain = ctx.createGain();
        nodes.push(breathGain);
        breathGain.gain.value = MIN_EXP_GAIN;
        setParamValue(breathGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(breathGain.gain, 0.11 * effectiveGainScale, t + 0.025);
        expRampParam(breathGain.gain, MIN_EXP_GAIN, t + 0.33);

        source.connect(breathGain);
        breathGain.connect(lp);
        source.start(t, offset, 0.34);
      }
    }, false, t);
    if (shouldDuck) {
      try {
        this.duckAmbience(t);
      } catch {
        // Non-fatal ambience ducking failure must not invalidate an already-started voice
      }
    }
  }

  /** 10. `bind-cast`: subtle fifth drone swell (D4 293.66Hz + A4 440Hz), LP 300→1400Hz over 420ms, peak ~0.09 */
  private playBindCast(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      const lp = ctx.createBiquadFilter();
      nodes.push(lp);
      lp.type = 'lowpass';
      lp.Q.value = 1.05;
      const lpStartHz = clampFilterHz(ctx, 300 * filterCalmMul);
      const lpEndHz = clampFilterHz(ctx, 1400 * filterCalmMul);
      lp.frequency.value = lpStartHz;
      setParamValue(lp.frequency, lpStartHz, t);
      expRampParam(lp.frequency, lpEndHz, t + 0.42);

      const swellGain = ctx.createGain();
      nodes.push(swellGain);
      swellGain.gain.value = MIN_EXP_GAIN;
      setParamValue(swellGain.gain, BIND_CAST_MIN_EXP_GAIN, t);
      linearRampParam(
        swellGain.gain,
        Math.max(BIND_CAST_MIN_EXP_GAIN, 0.095 * BIND_CAST_PRIMARY_MIX * effectiveGainScale),
        t + 0.34,
      );
      expRampParam(swellGain.gain, BIND_CAST_MIN_EXP_GAIN, t + 0.425);

      lp.connect(swellGain);
      swellGain.connect(dest);

      // Exact linear factorization: 0.56*D4 + 0.44*A4 = 0.56*(D4 + (0.44/0.56)*A4).
      // Primary D4 connects directly to `lp`; only A4 uses a static ratio GainNode.
      const primaryOsc = ctx.createOscillator();
      sources.push(primaryOsc);
      primaryOsc.type = 'sine';
      const primaryFreq = PENTATONIC_D_HZ.D4 * detuneRatio;
      primaryOsc.frequency.value = primaryFreq;
      setParamValue(primaryOsc.frequency, primaryFreq, t);
      primaryOsc.connect(lp);
      primaryOsc.start(t);
      primaryOsc.stop(t + 0.432);

      const secondaryOsc = ctx.createOscillator();
      sources.push(secondaryOsc);
      secondaryOsc.type = 'sine';
      const secondaryFreq = PENTATONIC_D_HZ.A4 * detuneRatio;
      secondaryOsc.frequency.value = secondaryFreq;
      setParamValue(secondaryOsc.frequency, secondaryFreq, t);

      const secondaryMixGain = ctx.createGain();
      nodes.push(secondaryMixGain);
      secondaryMixGain.gain.value = MIN_EXP_GAIN;
      setParamValue(secondaryMixGain.gain, BIND_CAST_SECONDARY_MIX_RATIO, t);

      secondaryOsc.connect(secondaryMixGain);
      secondaryMixGain.connect(lp);
      secondaryOsc.start(t);
      secondaryOsc.stop(t + 0.432);
    }, false, t);
  }

  /** 11. `bind-success`: hero accent WuXing-tinted bronze-jade 4-note ascending pentatonic guqin arpeggio (D4→G4→A4→D5, shared `bindLp` resonance tail 820ms + ducking), peak ~0.36 */
  private playBindSuccess(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    element: ElementId | undefined,
    gainScale = 1.0,
    detuneRatio = 1.0,
    shouldDuck = true,
    reducedStimulus = false,
  ): void {
    const elMul = getElementFilterMultiplier(element);
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    const rawLpStartHz =
      Math.min(BIND_SUCCESS_MAX_LP_HZ, BIND_SUCCESS_BASE_LP_HZ * elMul) * filterCalmMul;
    const lpStartHz = clampFilterHz(ctx, rawLpStartHz);
    const lpTailHz = clampFilterHz(ctx, lpStartHz * 0.62);

    this.runTrackedVoice((sources, nodes) => {
      const bindLp = ctx.createBiquadFilter();
      nodes.push(bindLp);
      bindLp.type = 'lowpass';
      bindLp.Q.value = reducedStimulus ? 0.8 : 1.05;
      bindLp.frequency.value = lpStartHz;
      setParamValue(bindLp.frequency, lpStartHz, t);
      setParamValue(bindLp.frequency, lpStartHz, t + 0.195);
      expRampParam(bindLp.frequency, lpTailHz, t + 1.02);
      bindLp.connect(dest);

      for (let i = 0; i < BIND_SUCCESS_ARPEGGIO.length; i++) {
        const note = BIND_SUCCESS_ARPEGGIO[i];
        if (note === undefined) {
          continue;
        }
        const ti = t + i * 0.065;

        // Fundamental sine
        const fund = ctx.createOscillator();
        sources.push(fund);
        fund.type = 'sine';
        const fundFreq = note.freq * detuneRatio;
        fund.frequency.value = fundFreq;
        setParamValue(fund.frequency, fundFreq, ti);

        const fundGain = ctx.createGain();
        nodes.push(fundGain);
        fundGain.gain.value = MIN_EXP_GAIN;
        setParamValue(fundGain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(fundGain.gain, note.amp * effectiveGainScale, ti + 0.006);
        expRampParam(fundGain.gain, MIN_EXP_GAIN, ti + 0.826);

        fund.connect(fundGain);
        fundGain.connect(bindLp);
        fund.start(ti);
        fund.stop(ti + 0.834);

        // 0.3x 2nd harmonic
        const harm = ctx.createOscillator();
        sources.push(harm);
        harm.type = 'sine';
        const harmFreq = note.freq * 2 * detuneRatio;
        harm.frequency.value = harmFreq;
        setParamValue(harm.frequency, harmFreq, ti);

        const harmGain = ctx.createGain();
        nodes.push(harmGain);
        harmGain.gain.value = MIN_EXP_GAIN;
        setParamValue(harmGain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(harmGain.gain, note.amp * 0.3 * effectiveGainScale, ti + 0.005);
        expRampParam(harmGain.gain, MIN_EXP_GAIN, ti + 0.45);

        harm.connect(harmGain);
        harmGain.connect(bindLp);
        harm.start(ti);
        harm.stop(ti + 0.456);

        // 8ms soft pluck transient
        if (this.whiteNoiseBuffer !== null) {
          const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
          const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.014);
          sources.push(source);
          const pluckBp = ctx.createBiquadFilter();
          nodes.push(pluckBp);
          pluckBp.type = 'bandpass';
          const pluckFreq = clampFilterHz(ctx, note.freq * 2.5 * elMul * filterCalmMul);
          pluckBp.frequency.value = pluckFreq;
          setParamValue(pluckBp.frequency, pluckFreq, ti);
          pluckBp.Q.value = 2.0;

          const pluckGain = ctx.createGain();
          nodes.push(pluckGain);
          pluckGain.gain.value = MIN_EXP_GAIN;
          setParamValue(pluckGain.gain, MIN_EXP_GAIN, ti);
          linearRampParam(pluckGain.gain, note.amp * 0.24 * effectiveGainScale, ti + 0.0015);
          expRampParam(pluckGain.gain, MIN_EXP_GAIN, ti + 0.0095);

          source.connect(pluckBp);
          pluckBp.connect(pluckGain);
          pluckGain.connect(bindLp);
          source.start(ti, offset, 0.014);
        }
      }
    }, false, t);
    if (shouldDuck) {
      try {
        this.duckAmbience(t);
      } catch {
        // Non-fatal ambience ducking failure must not invalidate an already-started voice
      }
    }
  }

  /** 12. `bind-fail`: restrained lowpass tritone bronze rumble (A2 110Hz + Eb3 155.56Hz, LP 480Hz, Q=1.5), dec 380ms, peak ~0.16 */
  private playBindFail(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    const lpFreq = clampFilterHz(ctx, 480 * filterCalmMul);
    this.runTrackedVoice((sources, nodes) => {
      // Strict Lowpass 480Hz (Q=1.5) ensures zero harsh highs survive
      const strictLp = this.getOrCreateStaticSfxFilter(ctx, dest, 'lowpass', lpFreq, 1.5, t, nodes);

      const lowTone = ctx.createOscillator();
      sources.push(lowTone);
      lowTone.type = 'triangle';
      const lowFreq = PENTATONIC_D_HZ.A2 * detuneRatio;
      lowTone.frequency.value = lowFreq;
      setParamValue(lowTone.frequency, lowFreq, t);

      const lowGain = ctx.createGain();
      nodes.push(lowGain);
      lowGain.gain.value = MIN_EXP_GAIN;
      setParamValue(lowGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(lowGain.gain, 0.095 * effectiveGainScale, t + 0.008);
      expRampParam(lowGain.gain, MIN_EXP_GAIN, t + 0.388);

      lowTone.connect(lowGain);
      lowGain.connect(strictLp);
      lowTone.start(t);
      lowTone.stop(t + 0.395);

      // Pre-filter the sawtooth at 480Hz (Q=0.707) before `strictLp` (480Hz, Q=1.5)
      // for a clean 24dB/oct heavy rolloff so zero buzzy upper harmonics survive.
      const sawPreLp = ctx.createBiquadFilter();
      nodes.push(sawPreLp);
      sawPreLp.type = 'lowpass';
      sawPreLp.frequency.value = lpFreq;
      setParamValue(sawPreLp.frequency, lpFreq, t);
      sawPreLp.Q.value = 0.707;

      const tritone = ctx.createOscillator();
      sources.push(tritone);
      tritone.type = 'sawtooth';
      const tritoneFreq = TRITONE_EB3_HZ * detuneRatio;
      tritone.frequency.value = tritoneFreq;
      setParamValue(tritone.frequency, tritoneFreq, t);

      const tritoneGain = ctx.createGain();
      nodes.push(tritoneGain);
      tritoneGain.gain.value = MIN_EXP_GAIN;
      setParamValue(tritoneGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(tritoneGain.gain, 0.065 * effectiveGainScale, t + 0.008);
      expRampParam(tritoneGain.gain, MIN_EXP_GAIN, t + 0.388);

      tritone.connect(sawPreLp);
      sawPreLp.connect(tritoneGain);
      tritoneGain.connect(strictLp);
      tritone.start(t);
      tritone.stop(t + 0.395);

      if (this.pinkNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.pinkNoiseBuffer);
        const offset = this.nextNoiseOffset(this.pinkNoiseBuffer, 0.2);
        sources.push(source);
        const gritGain = ctx.createGain();
        nodes.push(gritGain);
        gritGain.gain.value = MIN_EXP_GAIN;
        setParamValue(gritGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(gritGain.gain, 0.055 * effectiveGainScale, t + 0.004);
        expRampParam(gritGain.gain, MIN_EXP_GAIN, t + 0.19);

        source.connect(gritGain);
        gritGain.connect(strictLp);
        source.start(t, offset, 0.2);
      }
    }, false, t);
  }

  /** 13. `boss-gong`: monumental 5-partial inharmonic bronze gong (D2 73.42Hz × [1, 1.41, 2.13, 2.91, 3.85]), atk 45ms, LP 240→1100→320Hz, tail 1800ms + ducking, peak 0.40 */
  private playBossGong(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    shouldDuck = true,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const lpStartHz = clampFilterHz(ctx, reducedStimulus ? 200 : 240);
    const lpPeakHz = clampFilterHz(ctx, reducedStimulus ? 760 : 1100);
    const lpTailHz = clampFilterHz(ctx, reducedStimulus ? 240 : 320);
    this.runTrackedVoice((sources, nodes) => {
      const gongLp = ctx.createBiquadFilter();
      nodes.push(gongLp);
      gongLp.type = 'lowpass';
      gongLp.Q.value = 1.2;
      gongLp.frequency.value = lpStartHz;
      setParamValue(gongLp.frequency, lpStartHz, t);
      expRampParam(gongLp.frequency, lpPeakHz, t + 0.14);
      expRampParam(gongLp.frequency, lpTailHz, t + 1.845);

      const gongGain = ctx.createGain();
      nodes.push(gongGain);
      gongGain.gain.value = MIN_EXP_GAIN;
      setParamValue(gongGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(gongGain.gain, 0.4 * effectiveGainScale, t + 0.045);
      // RT60 (-60dB) tail calibrated cleanly across the full 1800ms temple gong resonance
      expRampParam(gongGain.gain, 0.0005, t + 1.845);
      linearRampParam(gongGain.gain, 0, t + 1.88);

      gongLp.connect(gongGain);
      gongGain.connect(dest);

      for (let i = 0; i < BOSS_GONG_PARTIALS.length; i++) {
        const partial = BOSS_GONG_PARTIALS[i];
        if (partial === undefined) {
          continue;
        }
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const partialFreq = PENTATONIC_D_HZ.D2 * partial.ratio * detuneRatio;
        osc.frequency.value = partialFreq;
        setParamValue(osc.frequency, partialFreq, t);

        const partialGain = ctx.createGain();
        nodes.push(partialGain);
        partialGain.gain.value = partial.weight;
        setParamValue(partialGain.gain, partial.weight, t);
        expRampParam(
          partialGain.gain,
          Math.max(MIN_EXP_GAIN, partial.weight * partial.endFactor),
          t + 0.045 + partial.decaySec,
        );

        osc.connect(partialGain);
        partialGain.connect(gongLp);
        osc.start(t);
        osc.stop(t + 1.89);
      }
    }, false, t);
    if (shouldDuck) {
      try {
        this.duckAmbience(t);
      } catch {
        // Non-fatal ambience ducking failure must not invalidate an already-started voice
      }
    }
  }

  /** 13b. `card-flip`: crisp nocturnal parchment/ink-tablet unseal click + gentle D4/A4 subtle resonance (~110ms, filtered, low fatigue), peak ~0.09 */
  private playCardFlip(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      if (this.whiteNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.036);
        sources.push(source);

        const clickBp = ctx.createBiquadFilter();
        nodes.push(clickBp);
        clickBp.type = 'bandpass';
        clickBp.Q.value = 2.4;
        const clickStartHz = clampFilterHz(ctx, 1500 * filterCalmMul);
        const clickEndHz = clampFilterHz(ctx, 2400 * filterCalmMul);
        clickBp.frequency.value = clickStartHz;
        setParamValue(clickBp.frequency, clickStartHz, t);
        expRampParam(clickBp.frequency, clickEndHz, t + 0.028);

        const noiseGain = ctx.createGain();
        nodes.push(noiseGain);
        noiseGain.gain.value = MIN_EXP_GAIN;
        setParamValue(noiseGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(noiseGain.gain, 0.036 * effectiveGainScale, t + 0.003);
        expRampParam(noiseGain.gain, MIN_EXP_GAIN, t + 0.032);

        source.connect(clickBp);
        clickBp.connect(noiseGain);
        noiseGain.connect(dest);
        source.start(t, offset, 0.036);
      }

      const bodyLpHz = 1650 * filterCalmMul;
      const bodyLp = this.getOrCreateStaticSfxFilter(ctx, dest, 'lowpass', bodyLpHz, 0.8, t, nodes);

      for (let i = 0; i < CARD_FLIP_TONES.length; i++) {
        const tone = CARD_FLIP_TONES[i];
        if (tone === undefined) {
          continue;
        }
        const ti = t + tone.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const toneFreq = tone.freq * detuneRatio;
        osc.frequency.value = toneFreq;
        setParamValue(osc.frequency, toneFreq, t);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(gain.gain, tone.peak * effectiveGainScale, ti + 0.005);
        expRampParam(gain.gain, MIN_EXP_GAIN, ti + 0.005 + tone.decay);

        osc.connect(gain);
        gain.connect(bodyLp);
        osc.start(ti);
        osc.stop(ti + 0.01 + tone.decay);
      }
    }, false, t);
  }

  /** 13c. `unlock-chime`: crystalline bronze-jade "叮" highlight in D-minor pentatonic (D5 587.33Hz + A5 880.00Hz + D6 1174.66Hz, ~720ms clean exponential decay), peak ~0.32 */
  private playUnlockChime(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    gainScale = 1.0,
    detuneRatio = 1.0,
    shouldDuck = true,
    reducedStimulus = false,
  ): void {
    const effectiveGainScale = reducedStimulus ? gainScale * CALM_COMBAT_GAIN_SCALE : gainScale;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    this.runTrackedVoice((sources, nodes) => {
      const chimeLp = ctx.createBiquadFilter();
      nodes.push(chimeLp);
      chimeLp.type = 'lowpass';
      chimeLp.Q.value = 0.9;
      const chimeStartHz = clampFilterHz(ctx, 3400 * filterCalmMul);
      const chimeEndHz = clampFilterHz(ctx, 2100 * filterCalmMul);
      chimeLp.frequency.value = chimeStartHz;
      setParamValue(chimeLp.frequency, chimeStartHz, t);
      expRampParam(chimeLp.frequency, chimeEndHz, t + 0.72);
      chimeLp.connect(dest);

      if (this.whiteNoiseBuffer !== null) {
        const source = this.createNoiseBufferSource(ctx, this.whiteNoiseBuffer);
        const offset = this.nextNoiseOffset(this.whiteNoiseBuffer, 0.018);
        sources.push(source);

        const strikeBp = ctx.createBiquadFilter();
        nodes.push(strikeBp);
        strikeBp.type = 'bandpass';
        const strikeBpHz = clampFilterHz(ctx, 2350 * filterCalmMul);
        strikeBp.frequency.value = strikeBpHz;
        setParamValue(strikeBp.frequency, strikeBpHz, t);
        strikeBp.Q.value = 3.2;

        const strikeGain = ctx.createGain();
        nodes.push(strikeGain);
        strikeGain.gain.value = MIN_EXP_GAIN;
        setParamValue(strikeGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(strikeGain.gain, 0.026 * effectiveGainScale, t + 0.002);
        expRampParam(strikeGain.gain, MIN_EXP_GAIN, t + 0.015);

        source.connect(strikeBp);
        strikeBp.connect(strikeGain);
        strikeGain.connect(chimeLp);
        source.start(t, offset, 0.018);
      }

      for (let i = 0; i < UNLOCK_CHIME_PARTIALS.length; i++) {
        const partial = UNLOCK_CHIME_PARTIALS[i];
        if (partial === undefined) {
          continue;
        }
        const ti = t + partial.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        setParamValue(osc.frequency, partial.freq * detuneRatio, t);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, ti);
        linearRampParam(gain.gain, partial.peak * effectiveGainScale, ti + 0.004);
        expRampParam(gain.gain, MIN_EXP_GAIN, ti + 0.004 + partial.decaySec);

        osc.connect(gain);
        gain.connect(chimeLp);
        osc.start(ti);
        osc.stop(ti + 0.012 + partial.decaySec);
      }
    }, false, t);
    if (shouldDuck) {
      try {
        this.duckAmbience(t);
      } catch {
        // Non-fatal ambience ducking failure must not invalidate an already-started voice
      }
    }
  }

  /** Secret room crack-wall stone-crumble & hollow-chamber discovery shimmer (< 0.30 summed peak). */
  private synthesizeSecretRevealVoice(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    reducedStimulus = false,
  ): TrackedVoice {
    const effectiveGainScale = reducedStimulus ? CALM_COMBAT_GAIN_SCALE : 1.0;
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;
    return this.runTrackedVoice((sources, nodes) => {
      // 1. Crisp bandpass-filtered stone fracture noise crunch (~90ms, swept 1100Hz -> 380Hz)
      const noiseBuf = this.pinkNoiseBuffer ?? this.whiteNoiseBuffer;
      if (noiseBuf !== null) {
        const bufDur =
          Number.isFinite(noiseBuf.duration) && noiseBuf.duration > 0 ? noiseBuf.duration : 0.1;
        const crunchDur = Math.min(0.1, bufDur);
        const source = this.createNoiseBufferSource(ctx, noiseBuf);
        const offset = this.nextNoiseOffset(noiseBuf, crunchDur);
        sources.push(source);

        const crunchBp = ctx.createBiquadFilter();
        nodes.push(crunchBp);
        crunchBp.type = 'bandpass';
        crunchBp.Q.value = 1.8;
        const crunchStartHz = clampFilterHz(ctx, 1100 * filterCalmMul);
        const crunchEndHz = clampFilterHz(ctx, 380 * filterCalmMul);
        crunchBp.frequency.value = crunchStartHz;
        setParamValue(crunchBp.frequency, crunchStartHz, t);
        expRampParam(crunchBp.frequency, crunchEndHz, t + 0.09);

        const crunchGain = ctx.createGain();
        nodes.push(crunchGain);
        crunchGain.gain.value = MIN_EXP_GAIN;
        setParamValue(crunchGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(crunchGain.gain, 0.072 * effectiveGainScale, t + 0.004);
        expRampParam(crunchGain.gain, MIN_EXP_GAIN, t + 0.094);

        source.connect(crunchBp);
        crunchBp.connect(crunchGain);
        crunchGain.connect(dest);
        source.start(t, offset, crunchDur);
      }

      // 2. Muted low stone-slab thump (155Hz -> 72Hz triangle, ~120ms through warm 420Hz LP)
      const slabLp = ctx.createBiquadFilter();
      nodes.push(slabLp);
      slabLp.type = 'lowpass';
      const slabLpHz = clampFilterHz(ctx, 420 * filterCalmMul);
      slabLp.frequency.value = slabLpHz;
      setParamValue(slabLp.frequency, slabLpHz, t);
      slabLp.Q.value = 0.9;
      slabLp.connect(dest);

      const slabOsc = ctx.createOscillator();
      sources.push(slabOsc);
      slabOsc.type = 'triangle';
      slabOsc.frequency.value = 155;
      setParamValue(slabOsc.frequency, 155, t);
      expRampParam(slabOsc.frequency, 72, t + 0.115);

      const slabGain = ctx.createGain();
      nodes.push(slabGain);
      slabGain.gain.value = MIN_EXP_GAIN;
      setParamValue(slabGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(slabGain.gain, 0.092 * effectiveGainScale, t + 0.005);
      expRampParam(slabGain.gain, MIN_EXP_GAIN, t + 0.125);

      slabOsc.connect(slabGain);
      slabGain.connect(slabLp);
      slabOsc.start(t);
      slabOsc.stop(t + 0.132);

      // 3. Soft hollow-chamber D-minor pentatonic discovery shimmer (D5 587.33Hz -> A5 880Hz, ~280ms)
      const tShimmer1 = t + 0.045;
      const tShimmer2 = t + 0.105;

      const shimmerLp = ctx.createBiquadFilter();
      nodes.push(shimmerLp);
      shimmerLp.type = 'lowpass';
      const shimmerStartHz = clampFilterHz(ctx, 2600 * filterCalmMul);
      const shimmerEndHz = clampFilterHz(ctx, 1600 * filterCalmMul);
      shimmerLp.frequency.value = shimmerStartHz;
      setParamValue(shimmerLp.frequency, shimmerStartHz, tShimmer1);
      expRampParam(shimmerLp.frequency, shimmerEndHz, tShimmer2 + 0.285);
      shimmerLp.Q.value = 0.85;
      shimmerLp.connect(dest);

      for (let i = 0; i < SECRET_REVEAL_SHIMMER_NOTES.length; i++) {
        const note = SECRET_REVEAL_SHIMMER_NOTES[i];
        if (note === undefined) {
          continue;
        }
        const noteStart = t + note.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        osc.frequency.value = note.freq;
        setParamValue(osc.frequency, note.freq, noteStart);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, noteStart);
        linearRampParam(gain.gain, note.peak * effectiveGainScale, noteStart + note.attack);
        expRampParam(gain.gain, MIN_EXP_GAIN, noteStart + note.attack + 0.28);

        osc.connect(gain);
        gain.connect(shimmerLp);
        osc.start(noteStart);
        osc.stop(noteStart + note.attack + 0.286);
      }
    }, false, t);
  }

  // =========================================================================
  // 14. `ambience-night`: Sparse Guqin Pentatonic Harmonics (6–14s)
  // =========================================================================

  private scheduleNextGuqinHarmonic(sessionId: number): void {
    if (!this.ambienceRunning || this.disposed || this.ambienceSessionId !== sessionId) {
      return;
    }

    const delayMs = Math.round(6000 + this.rng() * 8000);
    this.ambienceTimer = globalThis.setTimeout(() => {
      this.ambienceTimer = null;
      if (
        !this.unlocked ||
        !this.ambienceRunning ||
        this.disposed ||
        this.ambienceSessionId !== sessionId
      ) {
        return;
      }

      if (this.ctx === null || this.ctx.state === 'closed') {
        this.stopAmbience();
        return;
      }

      const ctxState = this.ctx.state as string;
      if (ctxState === 'running') {
        this.hasObservedRunning = true;
      }

      const isPausedForPlayback =
        ctxState === 'interrupted' ||
        (ctxState !== 'running' && (this.hasObservedRunning || this.ambienceVoices.size >= 1));

      if (
        this.unlocked &&
        !this.muted &&
        this.masterVolume > 0 &&
        !isPausedForPlayback &&
        this.ambienceGain !== null
      ) {
        try {
          this.playAmbienceGuqinHarmonic(this.ctx, this.ambienceGain);
        } catch {
          // Keep ambient loop resilient even if a single harmonic fails.
        }
      }

      this.scheduleNextGuqinHarmonic(sessionId);
    }, delayMs);
  }

  private pickAmbienceNoteHz(): number {
    const pool =
      this.ambienceMode === 'boss' ? AMBIENCE_NOTES_BOSS_HZ : AMBIENCE_NOTES_NORMAL_HZ;
    if (pool.length === 0) {
      return PENTATONIC_D_HZ.D4;
    }

    let idx = Math.floor(this.rng() * pool.length);
    let chosen = pool[idx] ?? PENTATONIC_D_HZ.D4;
    if (pool.length > 1 && chosen === this.lastAmbienceNoteHz) {
      idx = (idx + 1) % pool.length;
      chosen = pool[idx] ?? PENTATONIC_D_HZ.D4;
    }
    this.lastAmbienceNoteHz = chosen;
    return chosen;
  }

  /** Sparse nocturnal guqin harmonic: attack 30ms, decay 1400ms, gain 0.05 (softened & fundamental-only under reducedStimulus) */
  private playAmbienceGuqinHarmonic(ctx: AudioContext, dest: GainNode): void {
    const t = this.getSafeCurrentTime(ctx);
    const freq = this.pickAmbienceNoteHz();
    const isCalm = this.reducedStimulus;
    const lpHz = clampFilterHz(
      ctx,
      isCalm
        ? AMBIENCE_GUQIN_LP_NORMAL_HZ * CALM_COMBAT_FILTER_SCALE
        : AMBIENCE_GUQIN_LP_NORMAL_HZ,
    );
    const gainScale = isCalm ? AMBIENCE_GUQIN_CALM_GAIN_SCALE : 1.0;
    const attackSec = isCalm ? 0.05 : 0.03;

    this.runTrackedVoice((sources, nodes) => {
      const lp = ctx.createBiquadFilter();
      nodes.push(lp);
      lp.type = 'lowpass';
      lp.frequency.value = lpHz;
      setParamValue(lp.frequency, lpHz, t);
      lp.Q.value = 0.7;
      lp.connect(dest);

      const fund = ctx.createOscillator();
      sources.push(fund);
      fund.type = 'sine';
      fund.frequency.value = freq;
      setParamValue(fund.frequency, freq, t);

      const fundGain = ctx.createGain();
      nodes.push(fundGain);
      fundGain.gain.value = MIN_EXP_GAIN;
      setParamValue(fundGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(fundGain.gain, 0.043 * gainScale, t + attackSec);
      expRampParam(fundGain.gain, MIN_EXP_GAIN, t + attackSec + 1.4);

      fund.connect(fundGain);
      fundGain.connect(lp);
      fund.start(t);
      fund.stop(t + attackSec + 1.41);

      // Delicate 2nd harmonic bloom (guqin 泛音 shimmer) — omitted in reducedStimulus calm mode
      if (!isCalm) {
        const harm = ctx.createOscillator();
        sources.push(harm);
        harm.type = 'sine';
        harm.frequency.value = freq * 2;
        setParamValue(harm.frequency, freq * 2, t);

        const harmGain = ctx.createGain();
        nodes.push(harmGain);
        harmGain.gain.value = MIN_EXP_GAIN;
        setParamValue(harmGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(harmGain.gain, 0.007, t + 0.03);
        expRampParam(harmGain.gain, MIN_EXP_GAIN, t + 0.85);

        harm.connect(harmGain);
        harmGain.connect(lp);
        harm.start(t);
        harm.stop(t + 0.86);
      }
    }, true, t);
  }
}
