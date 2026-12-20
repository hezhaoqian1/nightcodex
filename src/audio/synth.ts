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
  type ProceduralVoiceResources,
} from './elementSfx';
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
  buildEncounterDispersedVoice,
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
  type BlockedThudVoiceOptions,
  type BossChargeVoiceOptions,
  type BossElementShiftVoiceOptions,
  type BossInterruptPayoffVoiceOptions,
  type BossSummonVoiceOptions,
  type BuffGainVoiceOptions,
  type CorrodeTideSurgeVoiceOptions,
  type DefeatStingerVoiceOptions,
  type EliteTrialVoiceKind,
  type EliteTrialVoiceOptions,
  type EncounterDispersedVoiceOptions,
  type EncounterStartVoiceOptions,
  type EvadeWhooshVoiceOptions,
  type EventVoiceResult,
  type FloorDescendVoiceOptions,
  type LandmarkRitualKind,
  type LandmarkRitualVoiceOptions,
  type LoreVaultChimeVoiceOptions,
  type RelicSynergyTierKind,
  type RelicSynergyVoiceOptions,
  type RunRelightVoiceOptions,
  type ShieldGainVoiceOptions,
  type StaticFilterGetter,
  type SteleBrazierIgniteVoiceOptions,
  type TrapTriggerKind,
  type TrapTriggerVoiceOptions,
  type VaultAlarmVoiceOptions,
  type VictoryFanfareVoiceOptions,
  type WaitSettleVoiceOptions,
} from './eventVoices';

export {
  CombatBurstLimiter,
  type BlockedThudVoiceOptions,
  type BossChargeVoiceOptions,
  type BossElementShiftVoiceOptions,
  type BossInterruptPayoffVoiceOptions,
  type BossSummonVoiceOptions,
  type BuffGainVoiceOptions,
  type CombatAudioRelation,
  type CombatAudioTier,
  type CombatBurstLimiterConfig,
  type CorrodeTideSurgeVoiceOptions,
  type DefeatStingerVoiceOptions,
  type ElementalCombatSfxParams,
  type EliteTrialVoiceKind,
  type EliteTrialVoiceOptions,
  type EncounterDispersedVoiceOptions,
  type EncounterStartVoiceOptions,
  type EvadeWhooshVoiceOptions,
  type EventVoiceResult,
  type FloorDescendVoiceOptions,
  type LandmarkRitualKind,
  type LandmarkRitualVoiceOptions,
  type LoreVaultChimeVoiceOptions,
  type RelicSynergyTierKind,
  type RelicSynergyVoiceOptions,
  type RunRelightVoiceOptions,
  type ShieldGainVoiceOptions,
  type SteleBrazierIgniteVoiceOptions,
  type TrapTriggerKind,
  type TrapTriggerVoiceOptions,
  type VaultAlarmVoiceOptions,
  type VictoryFanfareVoiceOptions,
  type WaitSettleVoiceOptions,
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

export type AmbienceFloorTheme =
  | 'standard_lantern'
  | 'stele_mist'
  | 'patrol_lantern'
  | 'corrode_tide'
  | 'bell_echo';

export const AMBIENCE_FLOOR_THEMES: readonly AmbienceFloorTheme[] = Object.freeze([
  'standard_lantern',
  'stele_mist',
  'patrol_lantern',
  'corrode_tide',
  'bell_echo',
]);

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

export const AUDIO_GAIN_DEFAULTS = Object.freeze({
  master: 0.55,
  sfx: 0.7,
  ambience: 0.25,
  throttleMs: 45,
} as const);

export interface AudioEngineOptions {
  readonly masterVolume?: number;
  readonly sfxVolume?: number;
  readonly ambienceVolume?: number;
  readonly muted?: boolean;
  readonly reducedStimulus?: boolean;
  readonly createContext?: () => AudioContext | null;
}

export interface MixerAuditionOptions {
  readonly channel?: 'master' | 'sfx';
  readonly normalizedLevel?: number;
  readonly reducedStimulus?: boolean;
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

/** Real-time mixer slider audition throttle, ramp alignment, pitch span (C5 -> G5), and soft jade-chime envelope. */
const MIXER_AUDITION_MIN_GAP_SEC = 0.13;
const MIXER_AUDITION_CLOCK_REGRESS_RESET_SEC = 0.5;
const MIXER_AUDITION_RAMP_ALIGN_DELAY_SEC = 0.015;
const MIXER_AUDITION_MIN_HZ = PENTATONIC_D_HZ.C5; // 523.25Hz (C5)
const MIXER_AUDITION_MAX_HZ = 783.99; // G5
const MIXER_AUDITION_DEFAULT_HZ = PENTATONIC_D_HZ.D5; // 587.33Hz (D5)
const MIXER_AUDITION_MASTER_PITCH_SCALE = 0.92;
const MIXER_AUDITION_ATTACK_SEC = 0.004;
const MIXER_AUDITION_FUND_DECAY_SEC = 0.075;
const MIXER_AUDITION_FUND_STOP_SEC = 0.084;
const MIXER_AUDITION_FUND_PEAK = 0.03; // <= 0.036 normal; * CALM_COMBAT_GAIN_SCALE (0.78) = 0.0234 <= 0.024 calm
const MIXER_AUDITION_HARM_DECAY_SEC = 0.042;
const MIXER_AUDITION_HARM_STOP_SEC = 0.046;
const MIXER_AUDITION_HARM_PEAK = 0.008; // <= 0.009 non-calm soft 2x harmonic

/** Shared cross-cue & elemental combat onset collision window and deterministic micro-stagger step (seconds). */
const COMBAT_ONSET_COLLISION_SEC = 0.02;
const COMBAT_ONSET_STAGGER_STEP_SEC = 0.022;
const MAX_COMBAT_ONSET_ENTRIES = 96;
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

type ClanPayoffCueKey =
  | 'clan-echo'
  | 'clan-ember'
  | 'clan-corrode'
  | 'clan-seal'
  | 'status-echo'
  | 'status-corrode'
  | 'status-charge-lock';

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
}[] = [
  { ratio: 1.0, weight: 0.36, endFactor: 0.65, decaySec: 1.8 },
  { ratio: 1.41, weight: 0.26, endFactor: 0.42, decaySec: 1.65 },
  { ratio: 2.13, weight: 0.18, endFactor: 0.22, decaySec: 1.45 },
  { ratio: 2.91, weight: 0.12, endFactor: 0.12, decaySec: 1.2 },
  { ratio: 3.85, weight: 0.08, endFactor: 0.06, decaySec: 0.95 },
];

/** Ambient guqin harmonic note pools (clear & upper-mid nocturnal registers). */
const AMBIENCE_NOTES_NORMAL_HZ: readonly number[] = Object.freeze([
  PENTATONIC_D_HZ.A3,
  PENTATONIC_D_HZ.C4,
  PENTATONIC_D_HZ.D4,
  PENTATONIC_D_HZ.F4,
  PENTATONIC_D_HZ.G4,
  PENTATONIC_D_HZ.A4,
  PENTATONIC_D_HZ.C5,
  PENTATONIC_D_HZ.D5,
]);

const AMBIENCE_NOTES_BOSS_HZ: readonly number[] = Object.freeze([
  PENTATONIC_A_HZ.A3,
  PENTATONIC_A_HZ.C4,
  PENTATONIC_A_HZ.D4,
  PENTATONIC_A_HZ.E4,
  PENTATONIC_A_HZ.G4,
  PENTATONIC_A_HZ.A4,
  PENTATONIC_A_HZ.C5,
  PENTATONIC_A_HZ.E5,
]);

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
const AMBIENCE_FILTER_BASE_Q = 1.4;
const AMBIENCE_LFO_BASE_HZ = 1 / 14;
const AMBIENCE_BED_GAIN_NORMAL = 0.035;
const AMBIENCE_BED_GAIN_CALM = 0.015;
const AMBIENCE_LFO_DEPTH_NORMAL_HZ = 120;
const AMBIENCE_LFO_DEPTH_CALM_HZ = 0;
const AMBIENCE_GUQIN_LP_NORMAL_HZ = 1800;
const AMBIENCE_GUQIN_FUND_GAIN_NORMAL = 0.043;
const AMBIENCE_GUQIN_HARM_GAIN_NORMAL = 0.007;
const AMBIENCE_GUQIN_CALM_GAIN_SCALE = 0.45;
const AMBIENCE_CALM_RAMP_SEC = 0.25;
const AMBIENCE_MODE_MORPH_SEC = 0.95;
const AMBIENCE_THEME_MORPH_SEC = 0.75;
const AMBIENCE_FADE_OUT_DEFAULT_SEC = 0.35;
const AMBIENCE_FADE_OUT_MIN_SEC = 0.02;
const AMBIENCE_FADE_OUT_MAX_SEC = 2.0;
const AMBIENCE_FADE_OUT_CLEANUP_PAD_MS = 20;

interface AmbienceAcousticMultipliers {
  readonly filterFreqMul: number;
  readonly filterQMul: number;
  readonly lfoFreqMul: number;
  readonly lfoDepthMul: number;
  readonly bedGainMul: number;
}

const AMBIENCE_MODE_MULTIPLIERS: Readonly<Record<AmbienceMode, AmbienceAcousticMultipliers>> =
  Object.freeze({
    normal: Object.freeze({
      filterFreqMul: 1.0,
      filterQMul: 1.0,
      lfoFreqMul: 1.0,
      lfoDepthMul: 1.0,
      bedGainMul: 1.0,
    }),
    boss: Object.freeze({
      filterFreqMul: 0.78,
      filterQMul: 1.35,
      // Keep unity LFO rate on standard_lantern so AUD-F3 locked boss LFO 1/14Hz contract holds verbatim.
      lfoFreqMul: 1.0,
      lfoDepthMul: 0.8,
      bedGainMul: 1.18,
    }),
  });

/**
 * Floor-theme acoustic texture profiles.
 * `standard_lantern` uses exact unity multipliers so default `startAmbience('normal')`
 * bed parameters match the baseline nocturnal courtyard contract identically.
 */
const AMBIENCE_FLOOR_THEME_PROFILES: Readonly<
  Record<AmbienceFloorTheme, AmbienceAcousticMultipliers>
> = Object.freeze({
  standard_lantern: Object.freeze({
    filterFreqMul: 1.0,
    filterQMul: 1.0,
    lfoFreqMul: 1.0,
    lfoDepthMul: 1.0,
    bedGainMul: 1.0,
  }),
  stele_mist: Object.freeze({
    filterFreqMul: 1.28,
    filterQMul: 0.85,
    lfoFreqMul: 0.82,
    lfoDepthMul: 1.15,
    bedGainMul: 0.92,
  }),
  patrol_lantern: Object.freeze({
    filterFreqMul: 1.08,
    filterQMul: 1.25,
    lfoFreqMul: 1.45,
    lfoDepthMul: 0.92,
    bedGainMul: 1.05,
  }),
  corrode_tide: Object.freeze({
    filterFreqMul: 0.72,
    filterQMul: 1.15,
    lfoFreqMul: 0.75,
    lfoDepthMul: 0.72,
    bedGainMul: 1.08,
  }),
  bell_echo: Object.freeze({
    filterFreqMul: 0.92,
    filterQMul: 1.55,
    lfoFreqMul: 0.9,
    lfoDepthMul: 0.78,
    bedGainMul: 0.96,
  }),
});

interface AmbienceFloorGuqinProfile {
  readonly notePoolHz: readonly number[];
  readonly lpHz: number;
  readonly decaySec: number;
  readonly harmGainMul: number;
  readonly harmEndSec: number;
  readonly minDelayMs: number;
  readonly maxDelayMs: number;
}

/**
 * Per-floor nocturnal guqin voicing & timbre profiles (zero extra AudioNodes).
 * - `standard_lantern` preserves exact baseline parameters (`AMBIENCE_NOTES_NORMAL_HZ`,
 *   LP 1800Hz, decay 1.40s, 2nd harmonic 0.007 / 0.85s, cadence 6000–14000ms).
 * - Every normal-mode pitch pool is a strict subset of `AMBIENCE_NOTES_NORMAL_HZ`
 *   and every cadence stays within [6000, 14000]ms.
 */
const AMBIENCE_FLOOR_GUQIN_PROFILES: Readonly<
  Record<AmbienceFloorTheme, AmbienceFloorGuqinProfile>
> = Object.freeze({
  standard_lantern: Object.freeze({
    notePoolHz: AMBIENCE_NOTES_NORMAL_HZ,
    lpHz: AMBIENCE_GUQIN_LP_NORMAL_HZ,
    decaySec: 1.4,
    harmGainMul: 1.0,
    harmEndSec: 0.85,
    minDelayMs: 6000,
    maxDelayMs: 14000,
  }),
  stele_mist: Object.freeze({
    notePoolHz: Object.freeze([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.C5,
      PENTATONIC_D_HZ.D5,
    ]),
    lpHz: 2050,
    decaySec: 1.75,
    harmGainMul: 1.18,
    harmEndSec: 1.08,
    minDelayMs: 7000,
    maxDelayMs: 14000,
  }),
  patrol_lantern: Object.freeze({
    notePoolHz: Object.freeze([
      PENTATONIC_D_HZ.A3,
      PENTATONIC_D_HZ.C4,
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.G4,
    ]),
    lpHz: 1250,
    decaySec: 1.05,
    harmGainMul: 0.85,
    harmEndSec: 0.62,
    minDelayMs: 6000,
    maxDelayMs: 11500,
  }),
  corrode_tide: Object.freeze({
    notePoolHz: Object.freeze([
      PENTATONIC_D_HZ.A3,
      PENTATONIC_D_HZ.C4,
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
    ]),
    lpHz: 980,
    decaySec: 1.55,
    harmGainMul: 0.65,
    harmEndSec: 0.72,
    minDelayMs: 6500,
    maxDelayMs: 13500,
  }),
  bell_echo: Object.freeze({
    notePoolHz: Object.freeze([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.C5,
      PENTATONIC_D_HZ.D5,
    ]),
    lpHz: 2250,
    decaySec: 1.95,
    harmGainMul: 1.3,
    harmEndSec: 1.25,
    minDelayMs: 6500,
    maxDelayMs: 13500,
  }),
});

type NonStandardFootstepFloorTheme = Exclude<AmbienceFloorTheme, 'standard_lantern'>;

interface FootstepFloorProfile {
  readonly bpHz: number;
  readonly bpQ: number;
  readonly noiseAttackSec: number;
  readonly noiseDecaySec: number;
  readonly noiseDurationSec: number;
  readonly noisePeak: number;
  readonly thudStartHz: number;
  readonly thudEndHz: number;
  readonly thudSweepSec: number;
  readonly thudDecaySec: number;
  readonly thudStopSec: number;
  readonly thudPeak: number;
  readonly chimeHz?: number;
  readonly chimePeak?: number;
  readonly chimeAttackSec?: number;
  readonly chimeDecaySec?: number;
  readonly chimeStopSec?: number;
}

/**
 * Ground-material acoustic texture profiles for 2F–5F `footstep` cues.
 * 1F (`standard_lantern`) keeps the original 4-band flagstone recipe untouched (zero regression).
 * Each non-standard floor uses exactly 1 post-envelope static bandpass slot (+4 total).
 */
const FOOTSTEP_FLOOR_PROFILES: Readonly<
  Record<NonStandardFootstepFloorTheme, FootstepFloorProfile>
> = Object.freeze({
  stele_mist: Object.freeze({
    bpHz: 330,
    bpQ: 1.6,
    noiseAttackSec: 0.004,
    noiseDecaySec: 0.044,
    noiseDurationSec: 0.049,
    noisePeak: 0.025,
    thudStartHz: 92,
    thudEndHz: 54,
    thudSweepSec: 0.032,
    thudDecaySec: 0.032,
    thudStopSec: 0.036,
    thudPeak: 0.022,
  }),
  patrol_lantern: Object.freeze({
    bpHz: 780,
    bpQ: 2.8,
    noiseAttackSec: 0.0025,
    noiseDecaySec: 0.026,
    noiseDurationSec: 0.031,
    noisePeak: 0.026,
    thudStartHz: 132,
    thudEndHz: 76,
    thudSweepSec: 0.02,
    thudDecaySec: 0.02,
    thudStopSec: 0.024,
    thudPeak: 0.02,
  }),
  corrode_tide: Object.freeze({
    bpHz: 960,
    bpQ: 1.4,
    noiseAttackSec: 0.005,
    noiseDecaySec: 0.048,
    noiseDurationSec: 0.053,
    noisePeak: 0.026,
    thudStartHz: 84,
    thudEndHz: 50,
    thudSweepSec: 0.034,
    thudDecaySec: 0.034,
    thudStopSec: 0.038,
    thudPeak: 0.019,
  }),
  bell_echo: Object.freeze({
    bpHz: 640,
    bpQ: 3.4,
    noiseAttackSec: 0.003,
    noiseDecaySec: 0.036,
    noiseDurationSec: 0.041,
    noisePeak: 0.024,
    thudStartHz: 118,
    thudEndHz: 68,
    thudSweepSec: 0.028,
    thudDecaySec: 0.028,
    thudStopSec: 0.032,
    thudPeak: 0.02,
    chimeHz: PENTATONIC_D_HZ.D5,
    chimePeak: 0.0075,
    chimeAttackSec: 0.004,
    chimeDecaySec: 0.055,
    chimeStopSec: 0.06,
  }),
});

type EventThrottleKey =
  | 'blocked-thud'
  | 'corrode-tide-surge'
  | 'wait-settle'
  | 'trap-trigger'
  | 'evade-whoosh'
  | 'landmark-ritual'
  | 'lore-vault-chime'
  | 'boss-summon'
  | 'stele-brazier-ignite'
  | 'floor-descend'
  | 'elite-trial'
  | 'relic-synergy'
  | 'run-relight'
  | 'encounter-dispersed';

type EventAntiStackKey =
  | 'victory-fanfare'
  | 'defeat-stinger'
  | 'shield-gain'
  | 'buff-gain'
  | 'boss-charge'
  | 'boss-element-shift'
  | 'boss-interrupt-payoff'
  | 'boss-summon'
  | 'encounter-start'
  | 'vault-alarm'
  | 'corrode-tide-surge'
  | 'trap-trigger'
  | 'evade-whoosh'
  | 'landmark-ritual'
  | 'lore-vault-chime'
  | 'stele-brazier-ignite'
  | 'floor-descend'
  | 'elite-trial'
  | 'relic-synergy'
  | 'run-relight'
  | 'encounter-dispersed';

interface EventVoiceAntiStackPolicy {
  readonly collisionWindowSec: number;
  readonly capWindowSec: number;
  readonly staggerStepSec: number;
  readonly maxVoicesInWindow: number;
  readonly overlapGainScales: readonly number[];
  readonly participatesInCrossCueStagger: boolean;
  readonly registersCombatAccent: boolean;
  readonly suppressesDuplicateDuck: boolean;
}

interface EventVoiceStackEntry {
  readonly requestedSec: number;
  readonly scheduledSec: number;
}

interface EventVoiceAntiStackPlan {
  readonly allowed: boolean;
  readonly requestedSec: number;
  readonly effectiveSec: number;
  readonly gainScale: number;
  readonly shouldDuck: boolean;
  readonly policy: EventVoiceAntiStackPolicy | undefined;
}

const MAX_EVENT_VOICE_DELAY_SEC = 2.0;
const MAX_EVENT_ONSET_STAGGER_STEPS = Math.max(
  MAX_ONSET_STAGGER_STEPS,
  Math.ceil(MAX_EVENT_VOICE_DELAY_SEC / COMBAT_ONSET_STAGGER_STEP_SEC),
);
const MIN_EVENT_VOICE_GAIN_SCALE = 0.25;
const EVENT_DUCK_DEEP_RATIO = 0.35;
const EVENT_DUCK_NORMAL_RATIO = 0.5;
const EVENT_DUCK_GENTLE_RATIO = 0.65;

const EVENT_THROTTLE_MS: Readonly<Record<EventThrottleKey, number>> = Object.freeze({
  'blocked-thud': 75,
  'corrode-tide-surge': 90,
  'wait-settle': 90,
  'trap-trigger': 60,
  'evade-whoosh': 45,
  'landmark-ritual': 65,
  'lore-vault-chime': 65,
  'boss-summon': 60,
  'stele-brazier-ignite': 65,
  'floor-descend': 65,
  'elite-trial': 65,
  'relic-synergy': 65,
  'run-relight': 65,
  'encounter-dispersed': 65,
});

const REPEATABLE_BATTLE_EVENT_POLICY: EventVoiceAntiStackPolicy = Object.freeze({
  collisionWindowSec: 0.042,
  capWindowSec: 0.14,
  staggerStepSec: 0.044,
  maxVoicesInWindow: 3,
  overlapGainScales: Object.freeze([1.0, 0.72, 0.56]),
  participatesInCrossCueStagger: true,
  registersCombatAccent: true,
  suppressesDuplicateDuck: false,
});

const CLIMAX_BATTLE_EVENT_POLICY: EventVoiceAntiStackPolicy = Object.freeze({
  collisionWindowSec: 0.042,
  capWindowSec: 0.22,
  staggerStepSec: 0.044,
  maxVoicesInWindow: 2,
  overlapGainScales: Object.freeze([1.0, 0.64]),
  participatesInCrossCueStagger: true,
  registersCombatAccent: true,
  suppressesDuplicateDuck: true,
});

const CORRODE_TIDE_SURGE_EVENT_POLICY: EventVoiceAntiStackPolicy = Object.freeze({
  collisionWindowSec: 0.042,
  capWindowSec: 0.28,
  staggerStepSec: 0.044,
  maxVoicesInWindow: 2,
  overlapGainScales: Object.freeze([1.0, 0.62]),
  participatesInCrossCueStagger: true,
  registersCombatAccent: true,
  suppressesDuplicateDuck: false,
});

/**
 * Cross-cue coordinated cap-2 explore/transition policy (`vault-alarm`, `encounter-start`):
 * keeps the cap-2 / 0.22s / duck-dedupe envelope while opting into shared onset micro-stagger
 * and burst-limiter accent tracking so same-tick `vault-alarm` and `encounter-start` cues
 * coordinate cleanly with `boss-gong`, `unlock-chime`, `heal`, and each other without 0ms hard stacking.
 */
const COORDINATED_EXPLORE_EVENT_POLICY: EventVoiceAntiStackPolicy = Object.freeze({
  collisionWindowSec: 0.042,
  capWindowSec: 0.22,
  staggerStepSec: 0.044,
  maxVoicesInWindow: 2,
  overlapGainScales: Object.freeze([1.0, 0.64]),
  participatesInCrossCueStagger: true,
  registersCombatAccent: true,
  suppressesDuplicateDuck: true,
});

/**
 * Deterministic anti-stacking policies for event & climax procedural voices.
 * Uncontended single calls keep unity gain (1.0), direct `sfxGain` routing, and zero stagger;
 * overlapping bursts cap concurrency, micro-stagger onsets, attenuate via tracked wrapper GainNode,
 * coordinate with combat onset/burst-limiter state, and suppress redundant deep ambience ducks.
 */
const EVENT_VOICE_ANTI_STACK_POLICIES: Readonly<
  Record<EventAntiStackKey, EventVoiceAntiStackPolicy>
> = Object.freeze({
  'shield-gain': REPEATABLE_BATTLE_EVENT_POLICY,
  'buff-gain': REPEATABLE_BATTLE_EVENT_POLICY,
  'boss-charge': CLIMAX_BATTLE_EVENT_POLICY,
  'boss-element-shift': CLIMAX_BATTLE_EVENT_POLICY,
  'boss-interrupt-payoff': CLIMAX_BATTLE_EVENT_POLICY,
  'boss-summon': CLIMAX_BATTLE_EVENT_POLICY,
  'victory-fanfare': CLIMAX_BATTLE_EVENT_POLICY,
  'defeat-stinger': CLIMAX_BATTLE_EVENT_POLICY,
  'encounter-start': COORDINATED_EXPLORE_EVENT_POLICY,
  'vault-alarm': COORDINATED_EXPLORE_EVENT_POLICY,
  'corrode-tide-surge': CORRODE_TIDE_SURGE_EVENT_POLICY,
  'trap-trigger': CORRODE_TIDE_SURGE_EVENT_POLICY,
  'evade-whoosh': REPEATABLE_BATTLE_EVENT_POLICY,
  'landmark-ritual': COORDINATED_EXPLORE_EVENT_POLICY,
  'lore-vault-chime': COORDINATED_EXPLORE_EVENT_POLICY,
  'stele-brazier-ignite': COORDINATED_EXPLORE_EVENT_POLICY,
  'floor-descend': COORDINATED_EXPLORE_EVENT_POLICY,
  'elite-trial': COORDINATED_EXPLORE_EVENT_POLICY,
  'relic-synergy': COORDINATED_EXPLORE_EVENT_POLICY,
  'run-relight': COORDINATED_EXPLORE_EVENT_POLICY,
  'encounter-dispersed': COORDINATED_EXPLORE_EVENT_POLICY,
});

const CLIMAX_HERO_EVENT_KEYS: readonly EventAntiStackKey[] = Object.freeze([
  'boss-charge',
  'boss-element-shift',
  'boss-interrupt-payoff',
  'boss-summon',
  'victory-fanfare',
  'defeat-stinger',
]);

function normalizeAmbienceFloorTheme(theme: string | null | undefined): AmbienceFloorTheme {
  if (
    typeof theme === 'string' &&
    Object.prototype.hasOwnProperty.call(AMBIENCE_FLOOR_THEME_PROFILES, theme)
  ) {
    return theme as AmbienceFloorTheme;
  }
  return 'standard_lantern';
}

function readOwnOptionValue<T>(options: unknown, key: string): T | undefined {
  if (typeof options !== 'object' || options === null) {
    return undefined;
  }
  try {
    if (Array.isArray(options) || !Object.prototype.hasOwnProperty.call(options, key)) {
      return undefined;
    }
    return (options as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function readOwnDelaySec(options: unknown): number | undefined {
  const raw = readOwnOptionValue<unknown>(options, 'delaySec');
  return typeof raw === 'number' ? raw : undefined;
}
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
/** WuXing-tinted lowpass base cutoffs & hard ceilings for status-application voices (鸣 / 蚀 / 封能). */
const STATUS_ECHO_BASE_LP_HZ = 1850;
const STATUS_ECHO_MAX_LP_HZ = 2250;
const STATUS_CORRODE_BASE_LP_HZ = 860;
const STATUS_CORRODE_MAX_LP_HZ = 1050;
const STATUS_CHARGE_LOCK_BASE_LP_HZ = 640;
const STATUS_CHARGE_LOCK_MAX_LP_HZ = 780;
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
  ctx?: AudioContext;
  recyclableDynamicFilter0?: BiquadFilterNode;
  recyclableDynamicFilter1?: BiquadFilterNode;
  recyclableDynamicFilter2?: BiquadFilterNode;
  recyclableDynamicFiltersRest?: BiquadFilterNode[];
  borrowedStaticFilter0?: BiquadFilterNode;
  borrowedStaticFilter1?: BiquadFilterNode;
  borrowedStaticFilter2?: BiquadFilterNode;
  borrowedStaticFilter3?: BiquadFilterNode;
  borrowedStaticFiltersRest?: BiquadFilterNode[];
}

interface ActiveSecretRevealEntry {
  readonly voice: TrackedVoice;
  readonly startSec: number;
  readonly endSec: number;
}

interface ParamRampState {
  readonly startSec: number;
  readonly startValue: number;
  readonly endSec: number;
  readonly endValue: number;
}

interface AmbienceBedNodes {
  readonly noiseSource: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly lfo: OscillatorNode;
  readonly lfoGain: GainNode;
  readonly bedGain: GainNode;
  filterFreqRamp: ParamRampState;
  filterQRamp: ParamRampState;
  lfoFreqRamp: ParamRampState;
  lfoDepthRamp: ParamRampState;
  bedGainRamp: ParamRampState;
  desynced: boolean;
}

interface AmbienceDuckKnot {
  readonly time: number;
  readonly value: number;
  readonly kind: 'set' | 'linear';
}

interface BusVolumeRamp {
  readonly startSec: number;
  readonly startGain: number;
  readonly endSec: number;
  readonly endGain: number;
}

function getGainEps(scale: number): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 0;
  return Math.min(1e-6, Math.max(1e-12, safeScale * 1e-4));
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

function tryDisconnect(node: AudioNode): boolean {
  try {
    node.disconnect();
    return true;
  } catch {
    return false;
  }
}

function safeDisconnect(node: AudioNode): void {
  tryDisconnect(node);
}

function safeStop(source: AudioScheduledSourceNode): void {
  try {
    source.stop();
  } catch {
    // Source was not started, already stopped, or context closed.
  }
}

function safeClearOnEnded(source: AudioScheduledSourceNode): void {
  try {
    source.onended = null;
  } catch {
    // Source handler setter failed or context closed.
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

function safeSuspendContext(ctx: AudioContext): void {
  if (
    ctx.state === 'closed' ||
    ctx.state === 'suspended' ||
    'startRendering' in ctx ||
    typeof ctx.suspend !== 'function'
  ) {
    return;
  }
  try {
    const suspendResult = ctx.suspend();
    if (suspendResult !== undefined && typeof suspendResult.catch === 'function') {
      suspendResult.catch(() => {
        // Ignore async suspend errors when backgrounding or in restricted browsers.
      });
    }
  } catch {
    // Ignore synchronous suspend errors.
  }
}

function evaluateBedParamAt(ramp: ParamRampState, now: number, param: AudioParam): number {
  if (now < ramp.startSec - 1e-6) {
    return Number.isFinite(param.value) && param.value >= 0 ? param.value : ramp.endValue;
  }
  if (now <= ramp.startSec + 1e-6) {
    return ramp.startValue;
  }
  if (now < ramp.endSec - 1e-6 && ramp.endSec > ramp.startSec + 1e-6) {
    const frac = (now - ramp.startSec) / (ramp.endSec - ramp.startSec);
    return ramp.startValue + (ramp.endValue - ramp.startValue) * frac;
  }
  return ramp.endValue;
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
function anchorAndCancelParam(
  param: AudioParam,
  now: number,
  fallback: number,
  analyticalCurrent?: number,
): number {
  const resolved =
    analyticalCurrent !== undefined && Number.isFinite(analyticalCurrent)
      ? Math.max(0, analyticalCurrent)
      : undefined;
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(now);
    const held =
      resolved !== undefined
        ? resolved
        : Number.isFinite(param.value)
          ? Math.max(0, param.value)
          : fallback;
    setParamValue(param, held, now);
    return held;
  } else {
    const current =
      resolved !== undefined
        ? resolved
        : Number.isFinite(param.value)
          ? Math.max(0, param.value)
          : fallback;
    if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(now);
    }
    setParamValue(param, current, now);
    return current;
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

/**
 * Upper-bound-only Nyquist clamp for sub-20Hz modulation LFOs so slow ambient sweeps
 * (e.g. `1/14 Hz`) are never pushed up to the 20Hz audio floor while still staying
 * strictly `<= sampleRate * 0.45` even on degenerate ultra-low sample rates.
 */
function clampLfoHz(ctx: AudioContext, hz: number): number {
  const sr = ctx.sampleRate;
  const nyqCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;
  const safeHz = Number.isFinite(hz) && hz > 0 ? hz : 1 / 14;
  return Math.max(Number.MIN_VALUE, Math.min(nyqCap, safeHz));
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

/**
 * Pure presentation mapper from immutable `BattleEventView` telemetry to a procedural `SfxCueId`.
 * Returns `null` for silent events (e.g. `miss`).
 */
export function mapBattleEventToSfx(
  event: Pick<BattleEventView, 'kind' | 'effectiveness' | 'value'>,
): SfxCueId | null {
  const rawKind = readOwnOptionValue<unknown>(event, 'kind');
  if (typeof rawKind !== 'string') {
    return null;
  }
  const kind = rawKind as BattleEventKind;
  switch (kind) {
    case 'crit':
      return 'hit-crit';
    case 'hit': {
      const effectiveness = readOwnOptionValue<BattleEventView['effectiveness']>(
        event,
        'effectiveness',
      );
      if (effectiveness === 'advantage') {
        return 'hit-crit';
      }
      if (effectiveness === 'disadvantage') {
        return 'hit-light';
      }
      const value = readOwnOptionValue<BattleEventView['value']>(event, 'value');
      if (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= HEAVY_HIT_VALUE_THRESHOLD
      ) {
        return 'hit-heavy';
      }
      return 'hit-light';
    }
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
    case 'faint':
      return null;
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
  const rawKind = readOwnOptionValue<unknown>(event, 'kind');
  if (typeof rawKind !== 'string') {
    return null;
  }
  switch (rawKind as BattleEventView['kind']) {
    case 'echo_discharge':
      return 'clan-echo';
    case 'ember_recoil':
      return 'clan-ember';
    case 'corrode_tick':
      return 'clan-corrode';
    case 'weakness_add': {
      const label = readOwnOptionValue<unknown>(event, 'label');
      if (typeof label !== 'string') {
        return null;
      }
      const trimmed = label.trimStart();
      if (trimmed.startsWith('印')) {
        return 'clan-seal';
      }
      if (trimmed.startsWith('鸣')) {
        return 'status-echo';
      }
      if (trimmed.startsWith('蚀')) {
        return 'status-corrode';
      }
      if (trimmed.startsWith('封能')) {
        return 'status-charge-lock';
      }
      return null;
    }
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
  private static readonly MAX_IDLE_DYNAMIC_SFX_FILTERS = 32;

  private ctx: AudioContext | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private staticSfxFilterCtx: AudioContext | null = null;
  private staticSfxFilterDest: GainNode | null = null;
  private staticSfxFilterMruKey: string | null = null;
  private readonly staticSfxFilters = new Map<string, BiquadFilterNode>();
  private readonly staticSfxFilterSeenKeys = new Set<string>();
  private readonly staticSfxFilterOverflowHits = new Map<string, number>();
  private readonly staticSfxFilterInUse = new Map<BiquadFilterNode, number>();
  private pendingStaticFilterPromotions: Array<{
    readonly key: string;
    readonly filter: BiquadFilterNode;
    readonly evictedKey?: string;
    readonly evictedFilter?: BiquadFilterNode;
  }> | null = null;
  private pendingStaticFilterSeenKeys: string[] | null = null;
  private pendingStaticFilterOverflowKeys: string[] | null = null;
  private pendingBorrowedStaticFilter0: BiquadFilterNode | null = null;
  private pendingBorrowedStaticFilter1: BiquadFilterNode | null = null;
  private pendingBorrowedStaticFilter2: BiquadFilterNode | null = null;
  private pendingBorrowedStaticFilter3: BiquadFilterNode | null = null;
  private pendingBorrowedStaticFiltersRest: BiquadFilterNode[] | null = null;
  private staticFilterTxDepth = 0;
  private dynamicSfxFilterCtx: AudioContext | null = null;
  private readonly idleDynamicSfxFilters: BiquadFilterNode[] = [];
  private readonly idleDynamicSfxFilterSet = new Set<BiquadFilterNode>();
  private pendingRecyclableDynamicFilter0: BiquadFilterNode | null = null;
  private pendingRecyclableDynamicFilter1: BiquadFilterNode | null = null;
  private pendingRecyclableDynamicFilter2: BiquadFilterNode | null = null;
  private pendingRecyclableDynamicFiltersRest: BiquadFilterNode[] | null = null;
  private pendingRecyclableDynamicFilterCtx: AudioContext | null = null;
  private pendingRecyclableDynamicFilterCtxInvalid = false;
  private currentTxIsAmbience = false;

  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  private unlocked = false;
  private disposed = false;
  private hasObservedRunning = false;
  private backgroundSuspended = false;
  private muted: boolean;
  private reducedStimulus: boolean;
  private masterVolume: number;
  private sfxVolume: number;
  private ambienceVolume: number;

  private readonly lastCueTime = new Map<SfxCueId, ThrottleStamp[]>();
  private readonly lastEventTime = new Map<EventThrottleKey, ThrottleStamp[]>();
  private readonly cueStackEntries = new Map<AntiStackCueKey, CueStackEntry[]>();
  private lastCueStackCtxSec = 0;
  private readonly eventVoiceStackEntries = new Map<EventAntiStackKey, EventVoiceStackEntry[]>();
  private lastEventStackCtxSec = 0;
  private readonly combatOnsetTimesSec: number[] = [];
  private readonly elementalOnsetTimesSec: number[] = [];
  private lastCombatOnsetCtxSec = 0;
  private readonly recentElementalDuckTimesSec: number[] = [];
  private readonly recentDeepDuckTimesSec: number[] = [];
  private readonly recentDeepDuckRatios: number[] = [];
  private readonly activeVoices = new Set<TrackedVoice>();
  private readonly combatLimiter = new CombatBurstLimiter();
  private readonly ambienceDuckKnots: AmbienceDuckKnot[] = [];
  private masterVolumeRamp: BusVolumeRamp | null = null;
  private sfxVolumeRamp: BusVolumeRamp | null = null;
  private ambienceVolumeRamp: BusVolumeRamp | null = null;
  private masterGainDesynced = false;
  private sfxGainDesynced = false;
  private ambienceGainDesynced = false;
  private lastDuckCtxSec = 0;

  private readonly recentSecretRevealTimesSec: number[] = [];
  private lastSecretRevealCtxSec = 0;
  private readonly activeSecretRevealEntries: ActiveSecretRevealEntry[] = [];
  private lastMixerAuditionCtxSec = -Infinity;
  private lastMixerAuditionWallMs = -Infinity;

  private ambienceRunning = false;
  private ambienceDesired = false;
  private ambienceFadingOut = false;
  private ambienceMode: AmbienceMode = 'normal';
  private ambienceFloorTheme: AmbienceFloorTheme = 'standard_lantern';
  private ambienceSessionId = 0;
  private ambienceBed: AmbienceBedNodes | null = null;
  private ambienceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private ambienceFadeOutTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private readonly ambienceVoices = new Set<TrackedVoice>();
  private lastAmbienceNoteHz: number | null = null;

  constructor(options?: AudioEngineOptions) {
    const rawCreateContext = readOwnOptionValue<unknown>(options, 'createContext');
    this.createContextFn =
      typeof rawCreateContext === 'function'
        ? (rawCreateContext as () => AudioContext | null)
        : undefined;
    this.rng = createPresentationRng(0x4e434155);
    const initialVol = readOwnOptionValue<unknown>(options, 'masterVolume');
    this.masterVolume =
      typeof initialVol === 'number' && Number.isFinite(initialVol)
        ? clampUnit(initialVol)
        : AUDIO_GAIN_DEFAULTS.master;
    const initialSfxVol = readOwnOptionValue<unknown>(options, 'sfxVolume');
    this.sfxVolume =
      typeof initialSfxVol === 'number' && Number.isFinite(initialSfxVol)
        ? clampUnit(initialSfxVol)
        : 1.0;
    const initialAmbienceVol = readOwnOptionValue<unknown>(options, 'ambienceVolume');
    this.ambienceVolume =
      typeof initialAmbienceVol === 'number' && Number.isFinite(initialAmbienceVol)
        ? clampUnit(initialAmbienceVol)
        : 1.0;
    const initialMuted = readOwnOptionValue<unknown>(options, 'muted');
    this.muted = typeof initialMuted === 'boolean' ? initialMuted : false;
    const initialReducedStimulus = readOwnOptionValue<unknown>(options, 'reducedStimulus');
    this.reducedStimulus =
      typeof initialReducedStimulus === 'boolean' ? initialReducedStimulus : false;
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
    if (this.muted === next && !this.masterGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
      return;
    }
    const prevTarget = this.muted ? 0 : this.masterVolume;
    this.muted = next;
    this.applyMasterGain(prevTarget);
    if (!this.masterGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
    }
    this.syncAmbienceBedLifecycle();
  }

  public toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public isBackgroundSuspended(): boolean {
    return this.backgroundSuspended;
  }

  public suspendForBackground(): boolean {
    return this.setBackgroundSuspended(true);
  }

  public resumeFromBackground(): boolean {
    return this.setBackgroundSuspended(false);
  }

  public setBackgroundSuspended(hidden: boolean): boolean {
    if (this.disposed) {
      return false;
    }
    const next = Boolean(hidden);
    if (this.backgroundSuspended === next) {
      this.syncDesyncedAmbienceForDuckEligibility();
      return true;
    }
    this.backgroundSuspended = next;

    if (next) {
      this.syncAmbienceBedLifecycle();
      try {
        this.disposeAmbienceVoices();
      } catch {
        // Non-fatal: still reclaim SFX and suspend the AudioContext if ambience voice teardown faults.
      }
      try {
        this.stopAllSfx();
      } catch {
        // Non-fatal: still suspend the AudioContext even if SFX teardown faults.
      }
      if (this.ctx !== null) {
        safeSuspendContext(this.ctx);
      }
      return true;
    }

    if (this.isUnlocked() && this.ctx !== null) {
      this.attemptResume(this.ctx, false);
    }
    this.syncDesyncedAmbienceForDuckEligibility();
    this.syncAmbienceBedLifecycle();
    return true;
  }

  public getAmbienceFloorTheme(): AmbienceFloorTheme {
    return this.ambienceFloorTheme;
  }

  public setAmbienceFloorTheme(theme: string | null | undefined): AmbienceFloorTheme {
    const nextTheme = normalizeAmbienceFloorTheme(theme);
    const needsResync = this.ambienceBed?.desynced === true && !this.ambienceFadingOut;
    if (nextTheme === this.ambienceFloorTheme && !needsResync) {
      return nextTheme;
    }
    this.ambienceFloorTheme = nextTheme;
    if (this.ambienceBed !== null && !this.ambienceFadingOut) {
      this.morphAmbienceBed(AMBIENCE_THEME_MORPH_SEC);
    }
    return nextTheme;
  }

  public setMasterVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    const clamped = clampUnit(volume);
    if (clamped === this.masterVolume && !this.masterGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
      return;
    }
    const prevTarget = this.muted ? 0 : this.masterVolume;
    this.masterVolume = clamped;
    this.applyMasterGain(prevTarget);
    if (!this.masterGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
    }
    this.syncAmbienceBedLifecycle();
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public setSfxVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    const clamped = clampUnit(volume);
    if (clamped === this.sfxVolume && !this.sfxGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
      return;
    }
    const prevGain = this.getEffectiveSfxGain();
    this.sfxVolume = clamped;
    this.applySfxGain(prevGain);
    if (!this.sfxGainDesynced) {
      this.syncDesyncedAmbienceForDuckEligibility();
    }
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public setAmbienceVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    const clamped = clampUnit(volume);
    if (clamped === this.ambienceVolume) {
      this.syncDesyncedAmbienceForDuckEligibility();
      return;
    }
    const prevBase = this.getEffectiveAmbienceBaseGain();
    this.ambienceVolume = clamped;
    this.applyAmbienceGain(prevBase);
    this.syncAmbienceBedLifecycle();
  }

  public getAmbienceVolume(): number {
    return this.ambienceVolume;
  }

  public setReducedStimulus(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.reducedStimulus === next) {
      this.syncDesyncedAmbienceForDuckEligibility();
      if (this.ambienceBed?.desynced === true && !this.ambienceFadingOut) {
        this.applyAmbienceReducedStimulus();
      }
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
      try {
        const nowCtx = this.getSafeCurrentTime(this.ctx);
        const cancelCutoffSec = nowCtx + 0.02;
        for (const voice of [...this.activeVoices]) {
          if (this.ambienceVoices.has(voice)) {
            continue;
          }
          if (Number.isFinite(voice.startSec) && voice.startSec > cancelCutoffSec + 1e-6) {
            try {
              this.disposeVoice(voice);
            } catch {
              // Non-fatal: still dispose remaining future voices and prune scheduled state.
            }
            this.activeVoices.delete(voice);
            this.removeSecretRevealEntry(voice);
          }
        }
        this.pruneSecretRevealEntries(nowCtx);
        this.pruneFutureScheduledStateAfter(nowCtx, cancelCutoffSec);
      } catch {
        if (
          !this.canSfxDuckAmbience() &&
          (this.ambienceDuckKnots.length > 0 || this.ambienceGainDesynced)
        ) {
          this.recentElementalDuckTimesSec.length = 0;
          this.clearRecentDeepDucks();
          this.ambienceDuckKnots.length = 0;
          this.lastDuckCtxSec = 0;
          this.ambienceVolumeRamp = null;
          if (this.ambienceGain !== null) {
            this.ambienceGainDesynced = true;
          }
        }
        // Non-fatal: still apply reducedStimulus to ambience even if ctx.currentTime throws.
      }
    } else if (wasReduced && !this.reducedStimulus) {
      this.syncDesyncedAmbienceForDuckEligibility();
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
      readonly floorTheme?: AmbienceFloorTheme;
    },
  ): boolean {
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.backgroundSuspended ||
      this.ctx === null ||
      this.sfxGain === null
    ) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const isOfflineContext = 'startRendering' in ctx;
    if (ctx.state !== 'running') {
      this.attemptResume(ctx, false);
      if ((ctx.state as string) !== 'running' && !isOfflineContext) {
        return false;
      }
    } else {
      this.hasObservedRunning = true;
    }

    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const rawDelay = readOwnOptionValue<unknown>(options, 'delaySec');
    const delaySec =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, rawDelay))
        : 0;
    const rawElement = readOwnOptionValue<unknown>(options, 'element');
    const element: ElementId | undefined = isValidElementId(rawElement) ? rawElement : undefined;
    const rawVariant = readOwnOptionValue<unknown>(options, 'variant');
    const variant: 'focus' | 'confirm' = rawVariant === 'confirm' ? 'confirm' : 'focus';
    const rawReducedStimulus = readOwnOptionValue<unknown>(options, 'reducedStimulus');
    const rawFloorTheme =
      cue === 'footstep' ? readOwnOptionValue<unknown>(options, 'floorTheme') : undefined;

    // Re-verify mutable engine & AudioContext state in case any hostile own option getter
    // muted, suspended, disposed, or swapped the audio graph.
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.backgroundSuspended ||
      this.ctx !== ctx ||
      this.sfxGain !== sfxGain ||
      ((ctx.state as string) !== 'running' && !isOfflineContext)
    ) {
      return false;
    }

    const scheduledSec = nowCtx + delaySec;
    const shouldThrottle = THROTTLED_CUES.has(cue);
    if (shouldThrottle && this.isCueThrottled(cue, scheduledSec, nowCtx)) {
      return false;
    }

    const isCalm = this.reducedStimulus || rawReducedStimulus === true;
    const stackPlan = this.planCueAntiStack(cue, scheduledSec, nowCtx, element);
    if (!stackPlan.allowed) {
      return false;
    }
    const effectiveSec = stackPlan.effectiveSec;
    let recordedThrottleSec = scheduledSec;

    try {
      switch (cue) {
        case 'footstep': {
          const footstepFloorTheme: AmbienceFloorTheme =
            typeof rawFloorTheme === 'string' &&
            Object.prototype.hasOwnProperty.call(AMBIENCE_FLOOR_THEME_PROFILES, rawFloorTheme)
              ? normalizeAmbienceFloorTheme(rawFloorTheme)
              : this.ambienceFloorTheme;
          this.playFootstep(ctx, sfxGain, effectiveSec, isCalm, footstepFloorTheme);
          break;
        }
        case 'ui-click':
          this.playUiClick(ctx, sfxGain, effectiveSec, variant, isCalm);
          break;
        case 'hit-light': {
          const onset = this.resolveCombatOnsetMicroStagger(effectiveSec, nowCtx);
          if (shouldThrottle && this.isCueThrottled(cue, onset.effectiveSec, nowCtx)) {
            return false;
          }
          recordedThrottleSec = onset.effectiveSec;
          const hitLightGainScale = onset.collided
            ? stackPlan.gainScale * HORIZON_COLLISION_GAIN_SCALE
            : stackPlan.gainScale;
          this.playHitLight(
            ctx,
            sfxGain,
            onset.effectiveSec,
            element,
            hitLightGainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          this.recordCombatCueOnset(onset.effectiveSec, nowCtx);
          break;
        }
        case 'hit-heavy':
          this.playHitHeavy(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            element,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'hit-crit':
          this.playHitCrit(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'shield-break':
          this.playShieldBreak(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            stackPlan.shouldDuck,
            isCalm,
          );
          break;
        case 'weakness-add':
          this.playWeaknessAdd(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'heal':
          this.playHeal(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'unit-swap':
          this.playUnitSwap(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            element,
            isCalm,
          );
          break;
        case 'unit-defeat':
          this.playUnitDefeat(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            stackPlan.shouldDuck,
            isCalm,
          );
          break;
        case 'bind-cast':
          this.playBindCast(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'bind-success':
          this.playBindSuccess(
            ctx,
            sfxGain,
            effectiveSec,
            element,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            stackPlan.shouldDuck,
            isCalm,
          );
          break;
        case 'bind-fail':
          this.playBindFail(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'boss-gong':
          this.playBossGong(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            stackPlan.shouldDuck,
            isCalm,
          );
          break;
        case 'card-flip':
          this.playCardFlip(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            isCalm,
          );
          break;
        case 'unlock-chime':
          this.playUnlockChime(
            ctx,
            sfxGain,
            effectiveSec,
            stackPlan.gainScale,
            stackPlan.detuneRatio,
            stackPlan.shouldDuck,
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
      if (stackPlan.policy !== undefined) {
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
    return this.playCue(
      cue,
      element !== undefined || delaySec !== undefined
        ? {
            ...(element !== undefined ? { element } : {}),
            ...(delaySec !== undefined ? { delaySec } : {}),
          }
        : undefined,
    );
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
    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const safeDelay =
      typeof delaySec === 'number' && Number.isFinite(delaySec)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, delaySec))
        : 0;
    const scheduledSec = nowCtx + safeDelay;

    const stackPlan = this.planCueAntiStack('clan-payoff', scheduledSec, nowCtx, element);
    if (!stackPlan.allowed) {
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
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const isOfflineContext = 'startRendering' in ctx;
    const rawElement = readOwnOptionValue<unknown>(params, 'element');
    if (!isValidElementId(rawElement)) {
      return false;
    }
    const element: ElementId = rawElement;

    const rawDelay = readOwnOptionValue<unknown>(params, 'delaySec');
    const rawTier = readOwnOptionValue<unknown>(params, 'tier');
    const rawRelation = readOwnOptionValue<unknown>(params, 'relation');
    const rawIsCrit = readOwnOptionValue<unknown>(params, 'isCrit');
    const rawShieldAbsorbed = readOwnOptionValue<unknown>(params, 'shieldAbsorbed');
    const rawPiercesShield = readOwnOptionValue<unknown>(params, 'piercesShield');
    const rawMultiHitIndex = readOwnOptionValue<unknown>(params, 'multiHitIndex');
    const rawMultiHitTotal = readOwnOptionValue<unknown>(params, 'multiHitTotal');
    const rawIsAoe = readOwnOptionValue<unknown>(params, 'isAoe');

    // Re-verify mutable engine & AudioContext state in case any hostile own param getter
    // muted, suspended, disposed, or swapped the audio graph.
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.backgroundSuspended ||
      this.ctx !== ctx ||
      this.sfxGain !== sfxGain ||
      ((ctx.state as string) !== 'running' && !isOfflineContext)
    ) {
      return false;
    }

    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const delaySec =
      typeof rawDelay === 'number' && Number.isFinite(rawDelay)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, rawDelay))
        : 0;
    const tier: CombatAudioTier | undefined =
      rawTier === 'light' || rawTier === 'heavy' || rawTier === 'ultimate' ? rawTier : undefined;
    const relation: CombatAudioRelation | undefined =
      rawRelation === 'advantage' || rawRelation === 'disadvantage' || rawRelation === 'neutral'
        ? rawRelation
        : undefined;
    const isCrit = rawIsCrit === true;
    const safeParams: ElementalCombatSfxParams = {
      element,
      ...(tier !== undefined ? { tier } : {}),
      ...(relation !== undefined ? { relation } : {}),
      ...(isCrit ? { isCrit: true } : {}),
      ...(typeof rawDelay === 'number' ? { delaySec: rawDelay } : {}),
      ...(rawShieldAbsorbed === true ? { shieldAbsorbed: true } : {}),
      ...(rawPiercesShield === true ? { piercesShield: true } : {}),
      ...(typeof rawMultiHitIndex === 'number' ? { multiHitIndex: rawMultiHitIndex } : {}),
      ...(typeof rawMultiHitTotal === 'number' ? { multiHitTotal: rawMultiHitTotal } : {}),
      ...(rawIsAoe === true ? { isAoe: true } : {}),
    };
    const scheduledSec = nowCtx + delaySec;

    const stagger = this.resolveCombatOnsetMicroStagger(scheduledSec, nowCtx);
    const effectiveSec = stagger.effectiveSec;
    const priority = resolveCombatPriority(safeParams);
    const acquisition = this.combatLimiter.tryAcquire(
      element,
      effectiveSec,
      priority,
      nowCtx,
      scheduledSec,
    );
    if (!acquisition.allowed) {
      return false;
    }

    const isCalm = this.reducedStimulus;
    const effectiveGainScale = stagger.collided
      ? acquisition.gainScale * HORIZON_COLLISION_GAIN_SCALE
      : acquisition.gainScale;

    try {
      this.runTrackedVoice((sources, nodes) => {
        let voiceDest: GainNode = sfxGain;
        if (isCalm) {
          const calmGain = ctx.createGain();
          const calmLp = ctx.createBiquadFilter();
          nodes.push(calmGain, calmLp);
          calmGain.gain.value = CALM_COMBAT_GAIN_SCALE;
          setParamValue(calmGain.gain, CALM_COMBAT_GAIN_SCALE, effectiveSec);
          calmLp.type = 'lowpass';
          const calmCutoffHz = clampFilterHz(ctx, CALM_ELEMENTAL_LOWPASS_HZ[element]);
          calmLp.frequency.value = calmCutoffHz;
          setParamValue(calmLp.frequency, calmCutoffHz, effectiveSec);
          calmLp.Q.value = 0.707;
          calmGain.connect(calmLp);
          calmLp.connect(sfxGain);
          voiceDest = calmGain;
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
          getStaticFilter: (type, frequencyHz, q, t) =>
            this.getOrCreateStaticSfxFilter(ctx, voiceDest, type, frequencyHz, q, t, nodes),
          acquireDynamicFilter: () => this.acquireDynamicSfxFilter(ctx),
          params: safeParams,
          gainScale: effectiveGainScale,
          pitchDetuneRatio: acquisition.pitchDetuneRatio,
          ...(isCalm ? { reducedStimulus: true } : {}),
        });
      }, false, effectiveSec);
    } catch {
      this.combatLimiter.rollbackLast(element, effectiveSec);
      return false;
    }

    this.recordElementalOnset(effectiveSec, nowCtx);

    if (
      (tier === 'ultimate' || isCrit) &&
      !this.shouldSuppressElementalDuck(scheduledSec, effectiveSec, nowCtx)
    ) {
      try {
        if (this.duckAmbience(effectiveSec, 0.72)) {
          this.recordElementalDuckTime(effectiveSec, nowCtx);
        }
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
    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const safeDelay =
      typeof delaySec === 'number' && Number.isFinite(delaySec)
        ? Math.max(0, Math.min(MAX_SFX_DELAY_SEC, delaySec))
        : 0;
    const scheduledSec = nowCtx + safeDelay;

    const stackPlan = this.planCueAntiStack('level-up', scheduledSec, nowCtx, undefined);
    if (!stackPlan.allowed) {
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
            acquireDynamicFilter: () => this.acquireDynamicSfxFilter(ctx),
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
    const isOfflineContext = 'startRendering' in ctx;
    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const rawDelay = readOwnOptionValue<unknown>(options, 'delaySec');

    // Re-verify mutable engine & AudioContext state in case a hostile delaySec getter mutated state.
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.backgroundSuspended ||
      this.ctx !== ctx ||
      this.sfxGain !== sfxGain ||
      ((ctx.state as string) !== 'running' && !isOfflineContext)
    ) {
      return false;
    }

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
   * Plays a gentle, zero-filter jade-chime (玉磬) live audition ping when dragging or
   * arrow-stepping the Master or SFX mixer sliders.
   *
   * - Short-circuits before reading options or allocating nodes when locked, muted,
   *   background-suspended, disposed, or when `masterVolume <= 0` / `sfxVolume <= 0`.
   * - Independently throttled (`0.13s` minimum gap; resets if AudioContext clock regresses >0.5s).
   * - Onset aligned to `nowCtx + 0.015` (the 15ms bus gain ramp target) so players hear the
   *   newly adjusted loudness immediately.
   * - Allocates 0 static filters and 0 dynamic filters; cleans up all nodes on `onended`.
   */
  public playMixerAuditionSfx(options?: MixerAuditionOptions): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    if (
      this.masterVolume <= 0 ||
      this.sfxVolume <= 0 ||
      this.ctx === null ||
      this.sfxGain === null
    ) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    const isOfflineContext = 'startRendering' in ctx;
    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const nowWallMs = isOfflineContext ? Number.NaN : Date.now();

    if (Number.isFinite(this.lastMixerAuditionCtxSec)) {
      if (this.lastMixerAuditionCtxSec - nowCtx > MIXER_AUDITION_CLOCK_REGRESS_RESET_SEC) {
        this.lastMixerAuditionCtxSec = -Infinity;
        this.lastMixerAuditionWallMs = -Infinity;
      } else if (nowCtx - this.lastMixerAuditionCtxSec < MIXER_AUDITION_MIN_GAP_SEC - 1e-6) {
        const frozenClockWallElapsed =
          !isOfflineContext &&
          Number.isFinite(nowWallMs) &&
          Math.abs(nowCtx - this.lastMixerAuditionCtxSec) <= 1e-6 &&
          Number.isFinite(this.lastMixerAuditionWallMs) &&
          nowWallMs - this.lastMixerAuditionWallMs + 1e-6 >= MIXER_AUDITION_MIN_GAP_SEC * 1000;
        if (!frozenClockWallElapsed) {
          return false;
        }
      }
    }

    const rawChannel = readOwnOptionValue<unknown>(options, 'channel');
    const rawLevel = readOwnOptionValue<unknown>(options, 'normalizedLevel');
    const ownReducedStimulus = readOwnOptionValue<unknown>(options, 'reducedStimulus');

    // Re-verify mutable engine & AudioContext state in case a hostile own getter mutated audio state.
    if (
      this.disposed ||
      this.muted ||
      this.backgroundSuspended ||
      this.masterVolume <= 0 ||
      this.sfxVolume <= 0 ||
      this.ctx !== ctx ||
      this.sfxGain !== sfxGain ||
      !this.isUnlocked() ||
      ((ctx.state as string) !== 'running' && !isOfflineContext)
    ) {
      return false;
    }
    if (
      Number.isFinite(this.lastMixerAuditionCtxSec) &&
      nowCtx - this.lastMixerAuditionCtxSec < MIXER_AUDITION_MIN_GAP_SEC - 1e-6
    ) {
      const frozenClockWallElapsed =
        !isOfflineContext &&
        Number.isFinite(nowWallMs) &&
        Math.abs(nowCtx - this.lastMixerAuditionCtxSec) <= 1e-6 &&
        Number.isFinite(this.lastMixerAuditionWallMs) &&
        nowWallMs - this.lastMixerAuditionWallMs + 1e-6 >= MIXER_AUDITION_MIN_GAP_SEC * 1000;
      if (!frozenClockWallElapsed) {
        return false;
      }
    }

    const channel: 'master' | 'sfx' = rawChannel === 'master' ? 'master' : 'sfx';
    const baseHz =
      typeof rawLevel === 'number' && Number.isFinite(rawLevel)
        ? MIXER_AUDITION_MIN_HZ +
          clampUnit(rawLevel) * (MIXER_AUDITION_MAX_HZ - MIXER_AUDITION_MIN_HZ)
        : MIXER_AUDITION_DEFAULT_HZ;
    const effectiveReducedStimulus =
      typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus;

    const pitchScale = channel === 'master' ? MIXER_AUDITION_MASTER_PITCH_SCALE : 1.0;
    const fundHz = clampFilterHz(ctx, baseHz * pitchScale);
    const fundPeak = effectiveReducedStimulus
      ? MIXER_AUDITION_FUND_PEAK * CALM_COMBAT_GAIN_SCALE
      : MIXER_AUDITION_FUND_PEAK;
    const t = nowCtx + MIXER_AUDITION_RAMP_ALIGN_DELAY_SEC;

    try {
      this.runTrackedVoice(
        (sources, nodes) => {
          const fund = ctx.createOscillator();
          sources.push(fund);
          fund.type = 'sine';
          fund.frequency.value = fundHz;
          setParamValue(fund.frequency, fundHz, t);

          const fundGain = ctx.createGain();
          nodes.push(fundGain);
          fundGain.gain.value = MIN_EXP_GAIN;
          setParamValue(fundGain.gain, MIN_EXP_GAIN, t);
          linearRampParam(fundGain.gain, fundPeak, t + MIXER_AUDITION_ATTACK_SEC);
          expRampParam(
            fundGain.gain,
            MIN_EXP_GAIN,
            t + MIXER_AUDITION_ATTACK_SEC + MIXER_AUDITION_FUND_DECAY_SEC,
          );

          fund.connect(fundGain);
          fundGain.connect(sfxGain);
          fund.start(t);
          fund.stop(t + MIXER_AUDITION_FUND_STOP_SEC);

          if (!effectiveReducedStimulus) {
            const harm = ctx.createOscillator();
            sources.push(harm);
            harm.type = 'sine';
            const harmHz = clampFilterHz(ctx, fundHz * 2);
            harm.frequency.value = harmHz;
            setParamValue(harm.frequency, harmHz, t);

            const harmGain = ctx.createGain();
            nodes.push(harmGain);
            harmGain.gain.value = MIN_EXP_GAIN;
            setParamValue(harmGain.gain, MIN_EXP_GAIN, t);
            linearRampParam(harmGain.gain, MIXER_AUDITION_HARM_PEAK, t + MIXER_AUDITION_ATTACK_SEC);
            expRampParam(harmGain.gain, MIN_EXP_GAIN, t + MIXER_AUDITION_HARM_DECAY_SEC);

            harm.connect(harmGain);
            harmGain.connect(sfxGain);
            harm.start(t);
            harm.stop(t + MIXER_AUDITION_HARM_STOP_SEC);
          }
        },
        false,
        t,
      );
    } catch {
      return false;
    }

    this.lastMixerAuditionCtxSec = nowCtx;
    this.lastMixerAuditionWallMs =
      isOfflineContext || !Number.isFinite(nowWallMs) ? -Infinity : nowWallMs;
    return true;
  }

  // =========================================================================
  // Event & Climax Procedural Voices (Track 2.3 + Track 3)
  // =========================================================================

  /** Plays the victory fanfare (deep ambience duck on final boss, normal duck otherwise). */
  public playVictoryFanfare(options?: {
    readonly isFinalBoss?: boolean;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const isFinalBoss = readOwnOptionValue<unknown>(options, 'isFinalBoss') === true;
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: VictoryFanfareVoiceOptions = {
      isFinalBoss,
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildVictoryFanfareVoice(resources, voiceOpts),
      {
        antiStackKey: 'victory-fanfare',
        duckRatio: isFinalBoss ? EVENT_DUCK_DEEP_RATIO : EVENT_DUCK_NORMAL_RATIO,
      },
    );
  }

  /** Plays the solemn descending nocturnal defeat stinger and ducks ambience. */
  public playDefeatStinger(options?: { readonly delaySec?: number }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: DefeatStingerVoiceOptions = {
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildDefeatStingerVoice(resources, voiceOpts),
      { antiStackKey: 'defeat-stinger', duckRatio: EVENT_DUCK_NORMAL_RATIO },
    );
  }

  /** Plays the WuXing-tinted lacquer/jade ward crystallization cue on shield gain. */
  public playShieldGainSfx(options?: {
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: ShieldGainVoiceOptions = {
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildShieldGainVoice(resources, voiceOpts),
      { antiStackKey: 'shield-gain' },
    );
  }

  /** Plays the warm ascending 3-step hearth-chime cue on positive self-buff gain. */
  public playBuffGainSfx(options?: {
    readonly statusId?: string;
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownStatusId = readOwnOptionValue<string>(options, 'statusId');
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BuffGainVoiceOptions = {
      ...(ownStatusId !== undefined ? { statusId: ownStatusId } : {}),
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBuffGainVoice(resources, voiceOpts),
      { antiStackKey: 'buff-gain' },
    );
  }

  /** Plays the taut bronze-bow tension swell for boss charge telegraphs and ducks ambience. */
  public playBossChargeSfx(options?: {
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BossChargeVoiceOptions = {
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBossChargeVoice(resources, voiceOpts),
      { antiStackKey: 'boss-charge', duckRatio: EVENT_DUCK_NORMAL_RATIO },
    );
  }

  /** Plays the WuXing harmonic pivot & shimmer for boss element phase shifts and ducks ambience. */
  public playBossElementShiftSfx(options?: {
    readonly toElement?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownToElement = readOwnOptionValue<ElementId>(options, 'toElement');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BossElementShiftVoiceOptions = {
      ...(ownToElement !== undefined ? { toElement: ownToElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBossElementShiftVoice(resources, voiceOpts),
      { antiStackKey: 'boss-element-shift', duckRatio: EVENT_DUCK_NORMAL_RATIO },
    );
  }

  /** Plays the triumphant crystalline counter-motion payoff on boss charge interrupt and deeply ducks ambience. */
  public playBossInterruptPayoffSfx(options?: {
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BossInterruptPayoffVoiceOptions = {
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBossInterruptPayoffVoice(resources, voiceOpts),
      { antiStackKey: 'boss-interrupt-payoff', duckRatio: EVENT_DUCK_DEEP_RATIO },
    );
  }

  /** Plays the soft stone/wood muffled thud on blocked movement/input (throttled 75ms). */
  public playBlockedThudSfx(options?: {
    readonly kind?: 'wall' | 'rejected';
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownKind = readOwnOptionValue<'wall' | 'rejected'>(options, 'kind');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BlockedThudVoiceOptions = {
      ...(ownKind !== undefined ? { kind: ownKind } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBlockedThudVoice(resources, voiceOpts),
      { throttleKey: 'blocked-thud' },
    );
  }

  /** Plays the ink-drum + plucked guqin encounter-start stinger (ducks ambience on elite/boss). */
  public playEncounterStartSfx(options?: {
    readonly tier?: 'normal' | 'elite' | 'boss';
    readonly initiatedBy?: 'player' | 'enemy';
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const rawTier = readOwnOptionValue<unknown>(options, 'tier');
    const tier: 'normal' | 'elite' | 'boss' | undefined =
      rawTier === 'normal' || rawTier === 'elite' || rawTier === 'boss' ? rawTier : undefined;
    const ownInitiatedBy = readOwnOptionValue<'player' | 'enemy'>(options, 'initiatedBy');
    const delaySec = readOwnDelaySec(options);
    const duckRatio =
      tier === 'boss'
        ? EVENT_DUCK_NORMAL_RATIO
        : tier === 'elite'
          ? EVENT_DUCK_GENTLE_RATIO
          : undefined;
    const voiceOpts: EncounterStartVoiceOptions = {
      ...(tier !== undefined ? { tier } : {}),
      ...(ownInitiatedBy !== undefined ? { initiatedBy: ownInitiatedBy } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildEncounterStartVoice(resources, voiceOpts),
      {
        antiStackKey: 'encounter-start',
        ...(duckRatio !== undefined ? { duckRatio } : {}),
      },
    );
  }

  /** Plays the echoing lantern-bell vault alarm warning and ducks ambience. */
  public playVaultAlarmSfx(options?: {
    readonly kind?: 'plunder' | 'chase';
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownKind = readOwnOptionValue<'plunder' | 'chase'>(options, 'kind');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: VaultAlarmVoiceOptions = {
      ...(ownKind !== undefined ? { kind: ownKind } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildVaultAlarmVoice(resources, voiceOpts),
      { antiStackKey: 'vault-alarm', duckRatio: EVENT_DUCK_NORMAL_RATIO },
    );
  }

  /** Plays the dark wet sweeping corrode tide surge cue (throttled 90ms + anti-stacked). */
  public playCorrodeTideSurgeSfx(options?: { readonly delaySec?: number }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: CorrodeTideSurgeVoiceOptions = {
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildCorrodeTideSurgeVoice(resources, voiceOpts),
      { throttleKey: 'corrode-tide-surge', antiStackKey: 'corrode-tide-surge' },
    );
  }

  /** Plays the subtle calm stone/breath settle cue for waited turns (throttled 90ms). */
  public playWaitSettleSfx(options?: { readonly delaySec?: number }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: WaitSettleVoiceOptions = {
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildWaitSettleVoice(resources, voiceOpts),
      { throttleKey: 'wait-settle' },
    );
  }

  /** Plays the dungeon-trap trigger silhouette (spike_plate / ember_vent / corrode_snare; throttled 60ms + anti-stacked). */
  public playTrapTriggerSfx(options?: {
    readonly kind?: TrapTriggerKind;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownKind = readOwnOptionValue<TrapTriggerKind>(options, 'kind');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: TrapTriggerVoiceOptions = {
      ...(ownKind !== undefined ? { kind: ownKind } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildTrapTriggerVoice(resources, voiceOpts),
      { throttleKey: 'trap-trigger', antiStackKey: 'trap-trigger' },
    );
  }

  /** Plays the nocturnal silk/air evade whoosh for missed combat attacks (throttled 45ms + anti-stacked). */
  public playEvadeWhooshSfx(options?: {
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: EvadeWhooshVoiceOptions = {
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildEvadeWhooshVoice(resources, voiceOpts),
      { throttleKey: 'evade-whoosh', antiStackKey: 'evade-whoosh' },
    );
  }

  /** Plays the nocturnal landmark entry or ritual voice (sanctuary / vault / altar; throttled 65ms + anti-stacked). */
  public playLandmarkRitualSfx(options?: {
    readonly kind?: LandmarkRitualKind;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownKind = readOwnOptionValue<LandmarkRitualKind>(options, 'kind');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: LandmarkRitualVoiceOptions = {
      ...(ownKind !== undefined ? { kind: ownKind } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildLandmarkRitualVoice(resources, voiceOpts),
      { throttleKey: 'landmark-ritual', antiStackKey: 'landmark-ritual' },
    );
  }

  /** Plays the mystical jade-whisper + ancient scroll chime for hidden `lore_vault` claims (throttled 65ms + anti-stacked). */
  public playLoreVaultChimeSfx(options?: { readonly delaySec?: number }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: LoreVaultChimeVoiceOptions = {
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildLoreVaultChimeVoice(resources, voiceOpts),
      { throttleKey: 'lore-vault-chime', antiStackKey: 'lore-vault-chime' },
    );
  }

  /** Plays the nocturnal bronze arrival weight for `boss_summoned` reinforcements (throttled 60ms + anti-stacked). */
  public playBossSummonSfx(options?: {
    readonly element?: ElementId;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownElement = readOwnOptionValue<ElementId>(options, 'element');
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: BossSummonVoiceOptions = {
      ...(ownElement !== undefined ? { element: ownElement } : {}),
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildBossSummonVoice(resources, voiceOpts),
      { throttleKey: 'boss-summon', antiStackKey: 'boss-summon' },
    );
  }

  /** Plays the 2F Stele Mist-Brazier ignition voice (quiet amber lantern vs alerted patrol-tension bronze shimmer; throttled 65ms + anti-stacked). */
  public playSteleBrazierIgniteSfx(options?: {
    readonly alertedEnemies?: boolean;
    readonly delaySec?: number;
  }): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const alertedEnemies = readOwnOptionValue<unknown>(options, 'alertedEnemies') === true;
    const delaySec = readOwnDelaySec(options);
    const voiceOpts: SteleBrazierIgniteVoiceOptions = {
      alertedEnemies,
      reducedStimulus: this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildSteleBrazierIgniteVoice(resources, voiceOpts),
      { throttleKey: 'stele-brazier-ignite', antiStackKey: 'stele-brazier-ignite' },
    );
  }

  /** Plays the nocturnal flagstone staircase descent & deeper-chamber arrival cue (throttled 65ms + anti-stacked + gentle duck). */
  public playFloorDescendSfx(options?: FloorDescendVoiceOptions, delaySec?: number): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownFloor = readOwnOptionValue<FloorDescendVoiceOptions['floor']>(options, 'floor');
    const ownIsBossFloor = readOwnOptionValue<FloorDescendVoiceOptions['isBossFloor']>(
      options,
      'isBossFloor',
    );
    const ownGainScale = readOwnOptionValue<FloorDescendVoiceOptions['gainScale']>(
      options,
      'gainScale',
    );
    const ownReducedStimulus = readOwnOptionValue<FloorDescendVoiceOptions['reducedStimulus']>(
      options,
      'reducedStimulus',
    );
    const voiceOpts: FloorDescendVoiceOptions = {
      ...(ownFloor !== undefined ? { floor: ownFloor } : {}),
      ...(ownIsBossFloor !== undefined ? { isBossFloor: ownIsBossFloor } : {}),
      ...(ownGainScale !== undefined ? { gainScale: ownGainScale } : {}),
      reducedStimulus:
        typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildFloorDescendVoice(resources, voiceOpts),
      {
        throttleKey: 'floor-descend',
        antiStackKey: 'floor-descend',
        duckRatio: EVENT_DUCK_GENTLE_RATIO,
      },
    );
  }

  /** Plays the nocturnal bronze gauntlet ritual bell for Elite Trial enter/accept/decline cues (throttled 65ms + anti-stacked + gentle duck). */
  public playEliteTrialSfx(options?: EliteTrialVoiceOptions, delaySec?: number): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownKind = readOwnOptionValue<EliteTrialVoiceOptions['kind']>(options, 'kind');
    const ownGainScale = readOwnOptionValue<EliteTrialVoiceOptions['gainScale']>(
      options,
      'gainScale',
    );
    const ownReducedStimulus = readOwnOptionValue<EliteTrialVoiceOptions['reducedStimulus']>(
      options,
      'reducedStimulus',
    );
    const voiceOpts: EliteTrialVoiceOptions = {
      ...(ownKind !== undefined ? { kind: ownKind } : {}),
      ...(ownGainScale !== undefined ? { gainScale: ownGainScale } : {}),
      reducedStimulus:
        typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => buildEliteTrialVoice(resources, voiceOpts),
      {
        throttleKey: 'elite-trial',
        antiStackKey: 'elite-trial',
        duckRatio: EVENT_DUCK_GENTLE_RATIO,
      },
    );
  }

  /** Plays the jade/bronze Relic Synergy resonance (2-piece) or peak (3-piece) harmonic chime with static filter cache reuse. */
  public playRelicSynergySfx(options?: RelicSynergyVoiceOptions, delaySec?: number): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownTier = readOwnOptionValue<RelicSynergyVoiceOptions['tier']>(options, 'tier');
    const ownGainScale = readOwnOptionValue<RelicSynergyVoiceOptions['gainScale']>(
      options,
      'gainScale',
    );
    const ownReducedStimulus = readOwnOptionValue<RelicSynergyVoiceOptions['reducedStimulus']>(
      options,
      'reducedStimulus',
    );
    const rawGetStaticFilter = readOwnOptionValue<unknown>(options, 'getStaticFilter');
    const ownGetStaticFilter: StaticFilterGetter | undefined =
      typeof rawGetStaticFilter === 'function'
        ? (rawGetStaticFilter as StaticFilterGetter)
        : undefined;
    const voiceOpts: RelicSynergyVoiceOptions = {
      ...(ownTier !== undefined ? { tier: ownTier } : {}),
      ...(ownGainScale !== undefined ? { gainScale: ownGainScale } : {}),
      reducedStimulus:
        typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => {
        const staticFilterGetter: StaticFilterGetter | undefined =
          ownGetStaticFilter !== undefined && resources.dest === this.sfxGain
            ? ownGetStaticFilter
            : resources.getStaticFilter;
        const result = buildRelicSynergyVoice(
          resources.ctx,
          resources.dest,
          resources.whiteNoiseBuffer ?? resources.pinkNoiseBuffer,
          resources.startTimeSec,
          {
            ...voiceOpts,
            ...(staticFilterGetter !== undefined ? { getStaticFilter: staticFilterGetter } : {}),
            ...(resources.acquireDynamicFilter !== undefined
              ? { acquireDynamicFilter: resources.acquireDynamicFilter }
              : {}),
          },
        );
        for (let i = 0; i < result.sources.length; i += 1) {
          const src = result.sources[i];
          if (src !== undefined) {
            resources.sources.push(src);
          }
        }
        for (let i = 0; i < result.nodes.length; i += 1) {
          const node = result.nodes[i];
          if (node !== undefined) {
            resources.nodes.push(node);
          }
        }
        return { endTimeSec: result.endTimeSec };
      },
      {
        throttleKey: 'relic-synergy',
        antiStackKey: 'relic-synergy',
        duckRatio: EVENT_DUCK_GENTLE_RATIO,
      },
    );
  }

  /** Plays the tactile flint-ignition & warm amber lantern bloom on run restart/relight with static filter cache reuse. */
  public playRunRelightSfx(options?: RunRelightVoiceOptions, delaySec?: number): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownGainScale = readOwnOptionValue<RunRelightVoiceOptions['gainScale']>(
      options,
      'gainScale',
    );
    const ownReducedStimulus = readOwnOptionValue<RunRelightVoiceOptions['reducedStimulus']>(
      options,
      'reducedStimulus',
    );
    const rawGetStaticFilter = readOwnOptionValue<unknown>(options, 'getStaticFilter');
    const ownGetStaticFilter: StaticFilterGetter | undefined =
      typeof rawGetStaticFilter === 'function'
        ? (rawGetStaticFilter as StaticFilterGetter)
        : undefined;
    const voiceOpts: RunRelightVoiceOptions = {
      ...(ownGainScale !== undefined ? { gainScale: ownGainScale } : {}),
      reducedStimulus:
        typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) => {
        const staticFilterGetter: StaticFilterGetter | undefined =
          ownGetStaticFilter !== undefined && resources.dest === this.sfxGain
            ? ownGetStaticFilter
            : resources.getStaticFilter;
        const result = buildRunRelightVoice(
          resources.ctx,
          resources.dest,
          resources.whiteNoiseBuffer ?? resources.pinkNoiseBuffer,
          resources.startTimeSec,
          {
            ...voiceOpts,
            ...(staticFilterGetter !== undefined ? { getStaticFilter: staticFilterGetter } : {}),
            ...(resources.acquireDynamicFilter !== undefined
              ? { acquireDynamicFilter: resources.acquireDynamicFilter }
              : {}),
          },
        );
        for (let i = 0; i < result.sources.length; i += 1) {
          const src = result.sources[i];
          if (src !== undefined) {
            resources.sources.push(src);
          }
        }
        for (let i = 0; i < result.nodes.length; i += 1) {
          const node = result.nodes[i];
          if (node !== undefined) {
            resources.nodes.push(node);
          }
        }
        return { endTimeSec: result.endTimeSec };
      },
      {
        throttleKey: 'run-relight',
        antiStackKey: 'run-relight',
        duckRatio: EVENT_DUCK_GENTLE_RATIO,
      },
    );
  }

  /** Plays the 5F finale mist-clearing jade-chime chord when remaining wild encounters disperse (throttled 65ms + anti-stacked + gentle duck + dynamic filter pool). */
  public playEncounterDispersedSfx(
    options?: EncounterDispersedVoiceOptions,
    delaySec?: number,
  ): boolean {
    if (!this.canScheduleSfxNow()) {
      return false;
    }
    const ownCount = readOwnOptionValue<EncounterDispersedVoiceOptions['count']>(options, 'count');
    const ownGainScale = readOwnOptionValue<EncounterDispersedVoiceOptions['gainScale']>(
      options,
      'gainScale',
    );
    const ownReducedStimulus = readOwnOptionValue<
      EncounterDispersedVoiceOptions['reducedStimulus']
    >(options, 'reducedStimulus');
    const voiceOpts: EncounterDispersedVoiceOptions = {
      ...(ownCount !== undefined ? { count: ownCount } : {}),
      ...(ownGainScale !== undefined ? { gainScale: ownGainScale } : {}),
      reducedStimulus:
        typeof ownReducedStimulus === 'boolean' ? ownReducedStimulus : this.reducedStimulus,
    };
    return this.playEventVoice(
      delaySec,
      (resources) =>
        buildEncounterDispersedVoice(resources, {
          ...voiceOpts,
          ...(resources.acquireDynamicFilter !== undefined
            ? { acquireDynamicFilter: resources.acquireDynamicFilter }
            : {}),
        }),
      {
        throttleKey: 'encounter-dispersed',
        antiStackKey: 'encounter-dispersed',
        duckRatio: EVENT_DUCK_GENTLE_RATIO,
      },
    );
  }

  private playEventVoice(
    delaySec: number | undefined,
    build: (resources: ProceduralVoiceResources) => EventVoiceResult,
    config?: {
      readonly throttleKey?: EventThrottleKey;
      readonly antiStackKey?: EventAntiStackKey;
      readonly duckRatio?: number;
    },
  ): boolean {
    if (!this.canScheduleSfxNow() || this.ctx === null || this.sfxGain === null) {
      return false;
    }

    const ctx = this.ctx;
    const sfxGain = this.sfxGain;
    let nowCtx: number;
    try {
      nowCtx = this.getSafeCurrentTime(ctx);
    } catch {
      return false;
    }
    const safeDelay =
      typeof delaySec === 'number' && Number.isFinite(delaySec)
        ? Math.max(0, Math.min(MAX_EVENT_VOICE_DELAY_SEC, delaySec))
        : 0;
    const scheduledSec = nowCtx + safeDelay;

    const throttleKey = config?.throttleKey;
    const throttleMs = throttleKey !== undefined ? EVENT_THROTTLE_MS[throttleKey] : 0;
    if (
      throttleKey !== undefined &&
      this.isEventVoiceThrottled(throttleKey, scheduledSec, nowCtx, throttleMs)
    ) {
      return false;
    }

    const antiStackKey = config?.antiStackKey;
    const stackPlan =
      antiStackKey !== undefined
        ? this.planEventVoiceAntiStack(antiStackKey, scheduledSec, nowCtx, config?.duckRatio)
        : null;
    if (stackPlan !== null && !stackPlan.allowed) {
      return false;
    }
    const effectiveSec = stackPlan !== null ? stackPlan.effectiveSec : scheduledSec;
    if (
      throttleKey !== undefined &&
      effectiveSec > scheduledSec + 1e-6 &&
      this.isEventVoiceThrottled(throttleKey, effectiveSec, nowCtx, throttleMs)
    ) {
      return false;
    }
    const gainScale = stackPlan !== null ? stackPlan.gainScale : 1.0;
    const shouldDuck = stackPlan !== null ? stackPlan.shouldDuck : true;

    try {
      this.runTrackedVoice((sources, nodes) => {
        let voiceDest: GainNode = sfxGain;
        if (gainScale < 1 - 1e-6) {
          const attenuateGain = ctx.createGain();
          nodes.push(attenuateGain);
          attenuateGain.gain.value = gainScale;
          setParamValue(attenuateGain.gain, gainScale, effectiveSec);
          attenuateGain.connect(sfxGain);
          voiceDest = attenuateGain;
        }
        build({
          ctx,
          dest: voiceDest,
          startTimeSec: effectiveSec,
          whiteNoiseBuffer: this.whiteNoiseBuffer,
          pinkNoiseBuffer: this.pinkNoiseBuffer,
          rng: this.rng,
          sources,
          nodes,
          getStaticFilter: (type, frequencyHz, q, t) =>
            this.getOrCreateStaticSfxFilter(ctx, voiceDest, type, frequencyHz, q, t, nodes),
          acquireDynamicFilter: () => this.acquireDynamicSfxFilter(ctx),
        });
      }, false, effectiveSec);
    } catch {
      return false;
    }

    if (throttleKey !== undefined) {
      this.recordEventVoiceTime(throttleKey, effectiveSec, nowCtx, throttleMs);
    }
    if (antiStackKey !== undefined && stackPlan !== null) {
      this.commitEventVoiceAntiStack(antiStackKey, stackPlan, nowCtx);
    }

    const duckRatio = config?.duckRatio;
    if (duckRatio !== undefined && shouldDuck) {
      try {
        this.duckAmbience(effectiveSec, duckRatio);
      } catch {
        // Non-fatal: the event voice itself has already started cleanly.
      }
    }

    return true;
  }

  /**
   * Starts (or smoothly crossfades mode / cancels an in-flight fade-out of) the nocturnal
   * courtyard ambience: pink-noise LFO breeze + sparse guqin pentatonic harmonics (6–14s).
   * Releases idle DSP bed nodes while muted, zero master/ambience volume, or background-suspended
   * and seamlessly restores them once audible again.
   */
  public startAmbience(mode: AmbienceMode = 'normal'): boolean {
    if (!this.isUnlocked() || this.ctx === null || this.ambienceGain === null) {
      return false;
    }
    if (this.pinkNoiseBuffer === null) {
      return false;
    }

    const nextMode: AmbienceMode = mode === 'boss' ? 'boss' : 'normal';

    if (!this.backgroundSuspended) {
      if (this.ctx.state !== 'running') {
        this.attemptResume(this.ctx, false);
      } else {
        this.hasObservedRunning = true;
      }
    }

    const prevMode = this.ambienceMode;
    this.ambienceMode = nextMode;
    this.ambienceDesired = true;

    if (
      this.muted ||
      this.masterVolume <= 0 ||
      this.ambienceVolume <= 0 ||
      this.backgroundSuspended
    ) {
      if (this.ambienceFadingOut) {
        this.clearAmbienceFadeOutTimer();
      }
      if (this.ambienceBed !== null || this.ambienceTimer !== null) {
        this.releaseAmbienceBed();
      }
      this.ambienceRunning = true;
      return true;
    }

    if (this.ambienceBed !== null) {
      const wasFadingOut = this.ambienceFadingOut;
      if (wasFadingOut) {
        this.clearAmbienceFadeOutTimer();
      }
      this.ambienceRunning = true;
      if (wasFadingOut || prevMode !== nextMode || this.ambienceBed.desynced) {
        const morphed = this.morphAmbienceBed(AMBIENCE_MODE_MORPH_SEC);
        if (wasFadingOut && !morphed) {
          this.releaseAmbienceBed();
          if (!this.mountAmbienceBed()) {
            this.stopAmbience();
            return false;
          }
          return true;
        }
      }
      if (this.ambienceTimer === null && !this.isOfflineContextActive()) {
        this.ambienceSessionId += 1;
        this.scheduleNextGuqinHarmonic(this.ambienceSessionId);
      }
      return true;
    }

    if (!this.mountAmbienceBed()) {
      this.stopAmbience();
      return false;
    }
    return true;
  }

  /**
   * Click-free ambience fade-out: immediately halts guqin harmonic scheduling,
   * smoothly ramps `bedGain` to 0 over `durationSec` (clamped to `[0.02, 2.0]`),
   * and releases bed nodes once the fade completes. Falls back to synchronous
   * `stopAmbience()` when not running, non-positive/invalid duration, or silent.
   */
  public fadeOutAmbience(durationSec: number = AMBIENCE_FADE_OUT_DEFAULT_SEC): void {
    if (this.disposed) {
      return;
    }

    this.ambienceDesired = false;
    this.clearAmbienceGuqinTimer();

    if (
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      !this.ambienceRunning ||
      this.ambienceBed === null ||
      this.ctx === null ||
      this.ctx.state === 'closed' ||
      this.muted ||
      this.masterVolume <= 0 ||
      this.ambienceVolume <= 0 ||
      this.backgroundSuspended
    ) {
      this.stopAmbience();
      return;
    }

    const safeDurationSec = Math.max(
      AMBIENCE_FADE_OUT_MIN_SEC,
      Math.min(AMBIENCE_FADE_OUT_MAX_SEC, durationSec),
    );
    const bed = this.ambienceBed;

    this.clearAmbienceFadeOutTimer();
    this.ambienceSessionId += 1;
    const fadeSessionId = this.ambienceSessionId;
    this.ambienceFadingOut = true;

    try {
      const now = this.getSafeCurrentTime(this.ctx);
      const curBedGain = Math.max(
        0,
        evaluateBedParamAt(bed.bedGainRamp, now, bed.bedGain.gain),
      );
      const heldBedGain = anchorAndCancelParam(
        bed.bedGain.gain,
        now,
        curBedGain,
        bed.desynced ? undefined : curBedGain,
      );
      linearRampParam(bed.bedGain.gain, 0, now + safeDurationSec);
      bed.bedGainRamp = {
        startSec: now,
        startValue: heldBedGain,
        endSec: now + safeDurationSec,
        endValue: 0,
      };
    } catch {
      this.stopAmbience();
      return;
    }

    // Never arm a host wall-clock timer on OfflineAudioContext so offline rendering
    // remains 100% deterministic while preserving the scheduled smooth bedGain fade ramp.
    if (this.isOfflineContextActive()) {
      return;
    }

    const cleanupDelayMs =
      Math.ceil(safeDurationSec * 1000) + AMBIENCE_FADE_OUT_CLEANUP_PAD_MS;
    this.ambienceFadeOutTimer = globalThis.setTimeout(() => {
      this.ambienceFadeOutTimer = null;
      if (!this.ambienceFadingOut || this.ambienceSessionId !== fadeSessionId) {
        return;
      }
      this.stopAmbience();
    }, cleanupDelayMs);
  }

  public stopAmbience(): void {
    this.ambienceDesired = false;
    this.ambienceRunning = false;
    this.clearAmbienceFadeOutTimer();
    this.releaseAmbienceBed();
    this.disposeAmbienceVoices();
  }

  public isAmbienceRunning(): boolean {
    return (
      (this.ambienceRunning || this.ambienceDesired) &&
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

    const clockRegressed = this.hasAmbienceClockRegressed(nowCtx);
    const knots = this.ambienceDuckKnots;
    const hadKnotsBeforeClockReset = knots.length > 0;
    if (clockRegressed) {
      knots.length = 0;
      this.ambienceVolumeRamp = null;
      this.clearRecentDeepDucks();
      this.recentElementalDuckTimesSec.length = 0;
    }

    const prunedDeepDuckSec = this.pruneRecentDeepDucksAfter(cancelCutoffSec);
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

    for (const [eventKey, entries] of this.eventVoiceStackEntries.entries()) {
      let writeIdx = 0;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry !== undefined && entry.scheduledSec <= cancelCutoffSec + 1e-6) {
          entries[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      if (writeIdx === 0) {
        this.eventVoiceStackEntries.delete(eventKey);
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

    for (const [eventKey, stamps] of this.lastEventTime.entries()) {
      let writeIdx = 0;
      for (let i = 0; i < stamps.length; i++) {
        const stamp = stamps[i];
        if (stamp !== undefined && stamp.ctxTimeSec <= cancelCutoffSec + 1e-6) {
          stamps[writeIdx] = stamp;
          writeIdx += 1;
        }
      }
      if (writeIdx === 0) {
        this.lastEventTime.delete(eventKey);
      } else {
        stamps.length = writeIdx;
      }
    }

    if (!this.canSfxDuckAmbience()) {
      if (hadKnotsBeforeClockReset || this.ambienceGainDesynced || clockRegressed) {
        if (clockRegressed && this.ambienceGain !== null) {
          this.ambienceGainDesynced = true;
        }
        this.cancelAmbienceDucksAndRecover();
      }
      return;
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

    if (earliestPrunedDuckSec === null && !this.ambienceGainDesynced && !clockRegressed) {
      return;
    }
    const effectivePruneSec = earliestPrunedDuckSec ?? cancelCutoffSec;

    const base = this.getEffectiveAmbienceBaseGain();
    const duckDetectEps = Math.min(1e-4, base * 0.01);
    const probeImmediateSec = Math.min(effectivePruneSec, nowCtx + 0.2);
    const hasSurvivingImmediateDuckOnset =
      this.recentDeepDuckTimesSec.some(
        (t) => t <= cancelCutoffSec + 1e-6 && t + 1.0 > nowCtx + 1e-6,
      ) ||
      this.recentElementalDuckTimesSec.some(
        (t) => t <= cancelCutoffSec + 1e-6 && t + 1.0 > nowCtx + 1e-6,
      );
    const hasActiveImmediateDuck =
      hasImmediateKnot &&
      (hasSurvivingImmediateDuckOnset ||
        this.evaluateTrackedDuckState(nowCtx, base).gain < base - duckDetectEps ||
        this.evaluateTrackedDuckState(probeImmediateSec, base).gain < base - duckDetectEps);

    if (!hasActiveImmediateDuck) {
      const activeRamp = this.ambienceVolumeRamp;
      const rampBeforePrunedDuck =
        !this.ambienceGainDesynced &&
        activeRamp !== null &&
        nowCtx <= activeRamp.endSec + 1e-6 &&
        effectivePruneSec > activeRamp.endSec + 1e-6;
      const hasTrackedEnvelope = !clockRegressed && (knots.length > 0 || activeRamp !== null);
      const trackedCurrent = hasTrackedEnvelope
        ? this.evaluateTrackedDuckState(nowCtx, base).gain
        : base;

      knots.length = 0;
      if (this.ambienceGain !== null) {
        try {
          const param = this.ambienceGain.gain;
          if (rampBeforePrunedDuck) {
            if (typeof param.cancelAndHoldAtTime === 'function') {
              param.cancelAndHoldAtTime(effectivePruneSec);
            } else if (typeof param.cancelScheduledValues === 'function') {
              param.cancelScheduledValues(effectivePruneSec);
            }
          } else {
            const held = anchorAndCancelParam(
              param,
              nowCtx,
              trackedCurrent,
              !clockRegressed && !this.ambienceGainDesynced ? trackedCurrent : undefined,
            );
            linearRampParam(param, base, nowCtx + 0.015);
            this.ambienceGainDesynced = false;
            const gainEps = getGainEps(Math.max(held, base));
            this.ambienceVolumeRamp =
              Math.abs(held - base) > gainEps
                ? { startSec: nowCtx, startGain: held, endSec: nowCtx + 0.015, endGain: base }
                : null;
          }
          this.lastDuckCtxSec = nowCtx;
        } catch {
          this.ambienceGainDesynced = true;
          if (!rampBeforePrunedDuck) {
            this.ambienceVolumeRamp = null;
          }
          // Non-fatal: future duck knots already cleared.
        }
      } else if (clockRegressed) {
        this.lastDuckCtxSec = nowCtx;
      }
      return;
    }

    if (this.ambienceGainDesynced) {
      const survivingKnots: AmbienceDuckKnot[] = [];
      let lastKeptTime = nowCtx;
      for (let i = 0; i < knots.length; i++) {
        const knot = knots[i];
        if (knot === undefined) {
          continue;
        }
        if (earliestPrunedDuckSec !== null) {
          if (knot.time < effectivePruneSec - 1e-6) {
            if (knot.time > lastKeptTime) {
              lastKeptTime = knot.time;
            }
            if (knot.time > nowCtx + 1e-6) {
              survivingKnots.push(knot);
            }
          }
        } else if (knot.time > nowCtx + 1e-6) {
          survivingKnots.push(knot);
        }
      }
      const gainEps = getGainEps(base);
      const lastSurviving = survivingKnots[survivingKnots.length - 1];
      if (
        lastSurviving === undefined ||
        lastSurviving.kind !== 'linear' ||
        Math.abs(lastSurviving.value - base) > gainEps
      ) {
        if (earliestPrunedDuckSec !== null) {
          const recoverEndSec = Math.max(
            nowCtx + 0.015,
            effectivePruneSec + 0.05,
            lastKeptTime + 0.45,
          );
          survivingKnots.push({
            time: recoverEndSec,
            value: base,
            kind: 'linear',
          });
        } else {
          const lastTime = lastSurviving !== undefined ? lastSurviving.time : nowCtx;
          survivingKnots.push({
            time: Math.max(nowCtx + 0.015, lastTime + 0.8),
            value: base,
            kind: 'linear',
          });
        }
      }
      const fallbackNowGain = clockRegressed
        ? base
        : this.evaluateTrackedDuckState(nowCtx, base).gain;
      if (this.ambienceGain !== null) {
        try {
          this.replayDesyncedDuckKnots(this.ambienceGain.gain, nowCtx, base, survivingKnots);
        } catch {
          this.ambienceGainDesynced = true;
          if (earliestPrunedDuckSec !== null) {
            knots.length = 0;
            knots.push({ time: nowCtx, value: fallbackNowGain, kind: 'set' }, ...survivingKnots);
            this.capAmbienceDuckKnots(knots, nowCtx, base);
            this.ambienceVolumeRamp = null;
          }
          // Non-fatal: keep ambienceGainDesynced true if resync replay throws,
          // while still committing pruned knots so cancelled future ducks cannot resurrect.
        }
      } else if (earliestPrunedDuckSec !== null) {
        knots.length = 0;
        knots.push({ time: nowCtx, value: fallbackNowGain, kind: 'set' }, ...survivingKnots);
        this.capAmbienceDuckKnots(knots, nowCtx, base);
        this.ambienceVolumeRamp = null;
      }
      return;
    }

    // Immediate duck (<= cancelCutoffSec) is still playing; preserve it while stripping
    // cancelled future re-dips starting at pruneCutoffSec and recovering cleanly to base.
    // Enforce the 128-knot cap BEFORE mutating AudioParam so hardware & tracked knots stay 1:1.
    const maxKnots = NightcodexAudio.MAX_AMBIENCE_DUCK_KNOTS;
    const keptBeforePrune: AmbienceDuckKnot[] = [];
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time < effectivePruneSec - 1e-6) {
        keptBeforePrune.push(knot);
      }
    }
    // Drop strictly expired historical knots (< nowCtx - 1e-6) while keeping latest anchor <= nowCtx + 1e-6.
    let latestKeptAnchorIdx = -1;
    for (let i = 0; i < keptBeforePrune.length; i++) {
      if (keptBeforePrune[i]!.time <= nowCtx + 1e-6) {
        latestKeptAnchorIdx = i;
      } else {
        break;
      }
    }
    if (latestKeptAnchorIdx > 0) {
      let dropCount = 0;
      while (
        dropCount < latestKeptAnchorIdx &&
        keptBeforePrune[dropCount]!.time < nowCtx - 1e-6
      ) {
        dropCount += 1;
      }
      if (dropCount > 0) {
        keptBeforePrune.splice(0, dropCount);
      }
    }
    let pruneCutoffSec = effectivePruneSec;
    if (keptBeforePrune.length > maxKnots - 2) {
      pruneCutoffSec = keptBeforePrune[maxKnots - 2]!.time;
      keptBeforePrune.length = maxKnots - 2;
      while (
        keptBeforePrune.length > 0 &&
        keptBeforePrune[keptBeforePrune.length - 1]!.time >= pruneCutoffSec - 1e-6
      ) {
        keptBeforePrune.pop();
      }
    }

    // Compute exact continuous pre-step value approaching `pruneCutoffSec` (matching W3C §1.13.3
    // `cancelAndHoldAtTime(pruneCutoffSec)` before any non-ramp `'set'` event at `pruneCutoffSec`).
    let prevBefore: AmbienceDuckKnot | undefined;
    let lastLinearAtCutoff: AmbienceDuckKnot | undefined;
    let hasAnyAtCutoff = false;
    let firstAfter: AmbienceDuckKnot | undefined;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot === undefined) {
        continue;
      }
      if (knot.time < pruneCutoffSec - 1e-6) {
        prevBefore = knot;
      } else if (Math.abs(knot.time - pruneCutoffSec) <= 1e-6) {
        hasAnyAtCutoff = true;
        if (knot.kind === 'linear') {
          lastLinearAtCutoff = knot;
        }
      } else {
        firstAfter = knot;
        break;
      }
    }

    let heldAtPrune: number;
    if (lastLinearAtCutoff !== undefined) {
      heldAtPrune = lastLinearAtCutoff.value;
    } else if (
      !hasAnyAtCutoff &&
      prevBefore !== undefined &&
      firstAfter !== undefined &&
      firstAfter.kind === 'linear' &&
      firstAfter.time > prevBefore.time + 1e-6
    ) {
      const frac = (pruneCutoffSec - prevBefore.time) / (firstAfter.time - prevBefore.time);
      heldAtPrune = prevBefore.value + (firstAfter.value - prevBefore.value) * frac;
    } else if (prevBefore !== undefined) {
      heldAtPrune = prevBefore.value;
    } else if (this.ambienceVolumeRamp !== null) {
      const ramp = this.ambienceVolumeRamp;
      if (pruneCutoffSec < ramp.startSec - 1e-6) {
        heldAtPrune = base;
      } else if (Math.abs(pruneCutoffSec - ramp.startSec) <= 1e-6) {
        heldAtPrune = ramp.startGain;
      } else if (pruneCutoffSec < ramp.endSec - 1e-6 && ramp.endSec > ramp.startSec + 1e-6) {
        const frac = (pruneCutoffSec - ramp.startSec) / (ramp.endSec - ramp.startSec);
        heldAtPrune = ramp.startGain + (ramp.endGain - ramp.startGain) * frac;
      } else if (Math.abs(pruneCutoffSec - ramp.endSec) <= 1e-6) {
        heldAtPrune = ramp.endGain;
      } else {
        heldAtPrune = base;
      }
    } else {
      heldAtPrune = base;
    }
    heldAtPrune = Number.isFinite(heldAtPrune) ? Math.max(0, heldAtPrune) : base;

    const anchorKind: 'set' | 'linear' =
      keptBeforePrune.length === 0 && pruneCutoffSec <= nowCtx + 1e-6 ? 'set' : 'linear';
    const lastKeptTime =
      keptBeforePrune.length > 0
        ? Math.max(nowCtx, keptBeforePrune[keptBeforePrune.length - 1]!.time)
        : nowCtx;
    const recoverEndSec = Math.max(pruneCutoffSec + 0.05, lastKeptTime + 0.45);
    if (this.ambienceGain !== null) {
      try {
        const param = this.ambienceGain.gain;
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(pruneCutoffSec);
        } else if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(pruneCutoffSec);
        }
        if (anchorKind === 'set') {
          setParamValue(param, heldAtPrune, pruneCutoffSec);
        } else {
          linearRampParam(param, heldAtPrune, pruneCutoffSec);
        }
        linearRampParam(param, base, recoverEndSec);
      } catch {
        this.ambienceGainDesynced = true;
        // Non-fatal: keep tracked knots consistent even on stubbed AudioParams.
      }
    }
    knots.length = 0;
    knots.push(
      ...keptBeforePrune,
      { time: pruneCutoffSec, value: heldAtPrune, kind: anchorKind },
      { time: recoverEndSec, value: base, kind: 'linear' },
    );
  }

  private static readonly MAX_AMBIENCE_DUCK_KNOTS = 128;

  private capAmbienceDuckKnots(
    knots: AmbienceDuckKnot[],
    nowCtx: number,
    base: number,
  ): void {
    if (knots.length === 0) {
      return;
    }

    // 1. Drop strictly expired historical knots (< nowCtx - 1e-6) while keeping the latest
    //    anchor knot <= nowCtx + 1e-6 as knots[0] so active ramps never lose their origin.
    let latestAnchorIdx = -1;
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time <= nowCtx + 1e-6) {
        latestAnchorIdx = i;
      } else {
        break;
      }
    }
    if (latestAnchorIdx > 0) {
      let dropCount = 0;
      while (dropCount < latestAnchorIdx) {
        const knot = knots[dropCount];
        if (knot !== undefined && knot.time < nowCtx - 1e-6) {
          dropCount += 1;
        } else {
          break;
        }
      }
      if (dropCount > 0) {
        knots.splice(0, dropCount);
      }
    }

    // 2. If still over the cap, truncate from the far-future tail (never evicting index 0)
    //    and append a single bounded linear recovery knot to `base` if needed.
    const maxKnots = NightcodexAudio.MAX_AMBIENCE_DUCK_KNOTS;
    if (knots.length > maxKnots) {
      knots.length = maxKnots - 1;
      const lastKept = knots[knots.length - 1]!;
      const gainEps = getGainEps(base);
      if (lastKept.kind !== 'linear' || Math.abs(lastKept.value - base) > gainEps) {
        knots.push({
          time: lastKept.time + (Math.abs(lastKept.value - base) <= gainEps ? 0.05 : 0.8),
          value: base,
          kind: 'linear',
        });
      }
    }
  }

  private replayDesyncedDuckKnots(
    param: AudioParam,
    nowCtx: number,
    base: number,
    futureKnots: readonly AmbienceDuckKnot[],
  ): void {
    const heldAtNow = anchorAndCancelParam(param, nowCtx, base, undefined);
    const anchoredKnots: AmbienceDuckKnot[] = [
      { time: nowCtx, value: heldAtNow, kind: 'set' },
    ];
    const firstFuture = futureKnots[0];
    let startIndex = 0;
    if (firstFuture !== undefined) {
      const holdEps = getGainEps(Math.max(heldAtNow, firstFuture.value, base));
      if (firstFuture.kind === 'set' && Math.abs(heldAtNow - firstFuture.value) > holdEps) {
        if (firstFuture.time > nowCtx + 0.015 + 1e-6) {
          anchoredKnots.push({
            time: nowCtx + 0.015,
            value: firstFuture.value,
            kind: 'linear',
          });
        } else {
          anchoredKnots.push({
            time: firstFuture.time,
            value: firstFuture.value,
            kind: 'linear',
          });
          startIndex = 1;
        }
      }
    }
    for (let i = startIndex; i < futureKnots.length; i++) {
      const knot = futureKnots[i];
      if (knot !== undefined) {
        anchoredKnots.push(knot);
      }
    }
    this.capAmbienceDuckKnots(anchoredKnots, nowCtx, base);
    for (let i = 1; i < anchoredKnots.length; i++) {
      const knot = anchoredKnots[i]!;
      if (knot.kind === 'set') {
        setParamValue(param, knot.value, knot.time);
      } else {
        linearRampParam(param, knot.value, knot.time);
      }
    }
    const knots = this.ambienceDuckKnots;
    knots.length = 0;
    knots.push(...anchoredKnots);
    this.ambienceVolumeRamp = null;
    this.lastDuckCtxSec = nowCtx;
    this.ambienceGainDesynced = false;
  }

  private canSfxDuckAmbience(): boolean {
    return (
      !this.muted &&
      this.masterVolume > 0 &&
      this.sfxVolume > 0 &&
      !this.backgroundSuspended
    );
  }

  private syncDesyncedAmbienceForDuckEligibility(): void {
    if (!this.canSfxDuckAmbience()) {
      if (this.ambienceDuckKnots.length > 0 || this.ambienceGainDesynced) {
        this.cancelAmbienceDucksAndRecover();
      }
    } else if (this.ambienceGainDesynced) {
      this.resyncDesyncedAmbienceGainSafe();
    }
  }

  private resyncDesyncedAmbienceGainSafe(): void {
    if (
      !this.ambienceGainDesynced ||
      this.disposed ||
      this.ctx === null ||
      this.ctx.state === 'closed' ||
      this.ambienceGain === null
    ) {
      return;
    }
    try {
      const nowCtx = this.getSafeCurrentTime(this.ctx);
      this.resyncDesyncedAmbienceGain(nowCtx);
    } catch {
      this.ambienceGainDesynced = true;
      // Non-fatal: keep ambienceGainDesynced true if ctx.currentTime throws so a future call can retry.
    }
  }

  /**
   * Re-synchronizes a desynced `ambienceGain` AudioParam against already-committed
   * `ambienceDuckKnots` without pruning throttle/anti-stack/limiter/duck state of
   * still-live calm-mode delayed voices.
   */
  private resyncDesyncedAmbienceGain(nowCtx: number): void {
    if (!this.ambienceGainDesynced || this.ambienceGain === null) {
      return;
    }
    const base = this.getEffectiveAmbienceBaseGain();
    const knots = this.ambienceDuckKnots;
    const clockRegressed = this.hasAmbienceClockRegressed(nowCtx);
    if (clockRegressed) {
      knots.length = 0;
      this.ambienceVolumeRamp = null;
      this.clearRecentDeepDucks();
      this.recentElementalDuckTimesSec.length = 0;
    }

    const futureKnots: AmbienceDuckKnot[] = [];
    for (let i = 0; i < knots.length; i++) {
      const knot = knots[i];
      if (knot !== undefined && knot.time > nowCtx + 1e-6) {
        futureKnots.push(knot);
      }
    }

    const gainEps = getGainEps(base);
    if (futureKnots.length === 0) {
      try {
        const param = this.ambienceGain.gain;
        const heldAtNow = anchorAndCancelParam(param, nowCtx, base, undefined);
        linearRampParam(param, base, nowCtx + 0.015);
        knots.length = 0;
        const rampEps = getGainEps(Math.max(heldAtNow, base));
        this.ambienceVolumeRamp =
          Math.abs(heldAtNow - base) > rampEps
            ? { startSec: nowCtx, startGain: heldAtNow, endSec: nowCtx + 0.015, endGain: base }
            : null;
        this.lastDuckCtxSec = nowCtx;
        this.ambienceGainDesynced = false;
      } catch {
        this.ambienceGainDesynced = true;
      }
      return;
    }

    const lastFuture = futureKnots[futureKnots.length - 1]!;
    if (lastFuture.kind !== 'linear' || Math.abs(lastFuture.value - base) > gainEps) {
      futureKnots.push({
        time: Math.max(nowCtx + 0.015, lastFuture.time + 0.8),
        value: base,
        kind: 'linear',
      });
    }

    try {
      this.replayDesyncedDuckKnots(this.ambienceGain.gain, nowCtx, base, futureKnots);
    } catch {
      this.ambienceGainDesynced = true;
    }
  }

  private cancelAmbienceDucksAndRecover(): void {
    const hadAmbienceDucking = this.ambienceDuckKnots.length > 0;
    const needsAmbienceResync = hadAmbienceDucking || this.ambienceGainDesynced;
    const earliestDuckKnotSec = hadAmbienceDucking
      ? (this.ambienceDuckKnots[0]?.time ?? null)
      : null;

    let preStopTrackedGain: number | null = null;
    let stopNowSec: number | null = null;
    let rampBeforeFutureDuck = false;
    if (
      needsAmbienceResync &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed' &&
      this.ambienceGain !== null
    ) {
      try {
        stopNowSec = this.getSafeCurrentTime(this.ctx);
        const clockRegressed = this.hasAmbienceClockRegressed(stopNowSec);
        if (clockRegressed) {
          this.ambienceVolumeRamp = null;
        }
        const base = this.getEffectiveAmbienceBaseGain();
        const activeRamp = this.ambienceVolumeRamp;
        rampBeforeFutureDuck =
          !this.ambienceGainDesynced &&
          activeRamp !== null &&
          earliestDuckKnotSec !== null &&
          stopNowSec <= activeRamp.endSec + 1e-6 &&
          earliestDuckKnotSec > activeRamp.endSec + 1e-6;
        if (!clockRegressed && !this.ambienceGainDesynced) {
          preStopTrackedGain = this.evaluateTrackedDuckState(stopNowSec, base).gain;
        }
      } catch {
        stopNowSec = null;
        preStopTrackedGain = null;
        rampBeforeFutureDuck = false;
        this.ambienceVolumeRamp = null;
        this.ambienceGainDesynced = true;
      }
    }

    this.recentElementalDuckTimesSec.length = 0;
    this.clearRecentDeepDucks();
    this.ambienceDuckKnots.length = 0;
    this.lastDuckCtxSec = 0;

    if (this.disposed || this.ctx === null || this.ctx.state === 'closed') {
      this.ambienceVolumeRamp = null;
    }

    if (
      needsAmbienceResync &&
      stopNowSec !== null &&
      !this.disposed &&
      this.ctx !== null &&
      this.ctx.state !== 'closed' &&
      this.ambienceGain !== null
    ) {
      try {
        const param = this.ambienceGain.gain;
        if (rampBeforeFutureDuck && earliestDuckKnotSec !== null) {
          if (typeof param.cancelAndHoldAtTime === 'function') {
            param.cancelAndHoldAtTime(earliestDuckKnotSec);
          } else if (typeof param.cancelScheduledValues === 'function') {
            param.cancelScheduledValues(earliestDuckKnotSec);
          }
        } else {
          const base = this.getEffectiveAmbienceBaseGain();
          const fallback = preStopTrackedGain ?? base;
          const held = anchorAndCancelParam(
            param,
            stopNowSec,
            fallback,
            preStopTrackedGain ?? undefined,
          );
          linearRampParam(param, base, stopNowSec + 0.015);
          this.ambienceGainDesynced = false;
          const gainEps = getGainEps(Math.max(held, base));
          this.ambienceVolumeRamp =
            Math.abs(held - base) > gainEps
              ? {
                  startSec: stopNowSec,
                  startGain: held,
                  endSec: stopNowSec + 0.015,
                  endGain: base,
                }
              : null;
        }
      } catch {
        this.ambienceGainDesynced = true;
        if (!rampBeforeFutureDuck) {
          this.ambienceVolumeRamp = null;
        }
        // Non-fatal: transient queues are already cleared; never throw during teardown.
      }
    }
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
      try {
        this.disposeVoice(voice);
      } catch {
        // Non-fatal: still reclaim remaining SFX voices, queues, and ambience ducks.
      }
      this.activeVoices.delete(voice);
      this.removeSecretRevealEntry(voice);
    }
    this.disposeAllSecretRevealVoices();

    this.lastCueTime.clear();
    this.lastEventTime.clear();
    this.cueStackEntries.clear();
    this.lastCueStackCtxSec = 0;
    this.eventVoiceStackEntries.clear();
    this.lastEventStackCtxSec = 0;
    this.combatOnsetTimesSec.length = 0;
    this.elementalOnsetTimesSec.length = 0;
    this.lastCombatOnsetCtxSec = 0;
    this.combatLimiter.reset();
    this.recentSecretRevealTimesSec.length = 0;
    this.lastSecretRevealCtxSec = 0;
    this.lastMixerAuditionCtxSec = -Infinity;
    this.lastMixerAuditionWallMs = -Infinity;

    this.cancelAmbienceDucksAndRecover();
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
    this.lastMixerAuditionCtxSec = -Infinity;
    this.lastMixerAuditionWallMs = -Infinity;

    this.stopAmbience();
    this.stopAllSfx();

    this.teardownGraph();

    if (this.ctx !== null) {
      const ctxToClose = this.ctx;
      this.ctx = null;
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
    this.clearIdleDynamicSfxFilters();
    let sfxGain: GainNode | null = null;
    let ambienceGain: GainNode | null = null;
    let masterGain: GainNode | null = null;
    let compressor: DynamicsCompressorNode | null = null;

    try {
      sfxGain = ctx.createGain();
      ambienceGain = ctx.createGain();
      masterGain = ctx.createGain();
      compressor = ctx.createDynamicsCompressor();

      sfxGain.gain.value = this.getEffectiveSfxGain();
      ambienceGain.gain.value = this.getEffectiveAmbienceBaseGain();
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

      this.whiteNoiseBuffer = generateWhiteNoiseBuffer(ctx, 1.5);
      this.pinkNoiseBuffer = generatePinkNoiseBuffer(ctx, 4.0);

      this.sfxGain = sfxGain;
      this.ambienceGain = ambienceGain;
      this.masterGain = masterGain;
      this.compressor = compressor;
      this.masterVolumeRamp = null;
      this.sfxVolumeRamp = null;
      this.ambienceVolumeRamp = null;
      this.masterGainDesynced = false;
      this.sfxGainDesynced = false;
      this.ambienceGainDesynced = false;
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
    this.clearIdleDynamicSfxFilters();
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
    this.masterVolumeRamp = null;
    this.sfxVolumeRamp = null;
    this.ambienceVolumeRamp = null;
    this.masterGainDesynced = false;
    this.sfxGainDesynced = false;
    this.ambienceGainDesynced = false;
    this.lastMixerAuditionCtxSec = -Infinity;
    this.lastMixerAuditionWallMs = -Infinity;
  }

  private getEffectiveSfxGain(): number {
    return AUDIO_GAIN_DEFAULTS.sfx * this.sfxVolume;
  }

  private getEffectiveAmbienceBaseGain(): number {
    return AUDIO_GAIN_DEFAULTS.ambience * this.ambienceVolume;
  }

  private applyMasterGain(fallbackGain: number): void {
    if (
      this.disposed ||
      this.ctx === null ||
      this.masterGain === null ||
      this.ctx.state === 'closed'
    ) {
      this.masterVolumeRamp = null;
      return;
    }
    try {
      const now = this.getSafeCurrentTime(this.ctx);
      let rampFallback = fallbackGain;
      const activeRamp = this.masterVolumeRamp;
      let clockRegressed = false;
      if (activeRamp !== null) {
        if (now < activeRamp.startSec - 1e-6) {
          clockRegressed = true;
          this.masterVolumeRamp = null;
        } else if (now <= activeRamp.startSec + 1e-6) {
          rampFallback = activeRamp.startGain;
        } else if (
          now < activeRamp.endSec - 1e-6 &&
          activeRamp.endSec > activeRamp.startSec + 1e-6
        ) {
          const frac = (now - activeRamp.startSec) / (activeRamp.endSec - activeRamp.startSec);
          rampFallback =
            activeRamp.startGain + (activeRamp.endGain - activeRamp.startGain) * frac;
        } else {
          rampFallback = activeRamp.endGain;
        }
      }
      const target = this.muted ? 0 : this.masterVolume;
      const param = this.masterGain.gain;

      const held = anchorAndCancelParam(
        param,
        now,
        rampFallback,
        !clockRegressed && !this.masterGainDesynced ? rampFallback : undefined,
      );
      linearRampParam(param, target, now + 0.015);
      this.masterGainDesynced = false;
      const gainEps = getGainEps(Math.max(held, target));
      this.masterVolumeRamp =
        Math.abs(held - target) > gainEps
          ? { startSec: now, startGain: held, endSec: now + 0.015, endGain: target }
          : null;
    } catch {
      this.masterVolumeRamp = null;
      this.masterGainDesynced = true;
      // Non-fatal: keep muted/masterVolume updated and allow lifecycle sync even on faulting AudioParam or clock.
    }
  }

  private hasAmbienceClockRegressed(ctxNow: number): boolean {
    if (ctxNow < this.lastDuckCtxSec - 0.5) {
      return true;
    }
    if (this.ambienceVolumeRamp !== null && ctxNow < this.ambienceVolumeRamp.startSec - 1e-6) {
      return true;
    }
    return false;
  }

  private applySfxGain(fallbackGain: number): void {
    if (this.disposed || this.ctx === null || this.sfxGain === null || this.ctx.state === 'closed') {
      this.sfxVolumeRamp = null;
      return;
    }

    try {
      const now = this.getSafeCurrentTime(this.ctx);
      let rampFallback = fallbackGain;
      const activeRamp = this.sfxVolumeRamp;
      let clockRegressed = false;
      if (activeRamp !== null) {
        if (now < activeRamp.startSec - 1e-6) {
          clockRegressed = true;
          this.sfxVolumeRamp = null;
        } else if (now <= activeRamp.startSec + 1e-6) {
          rampFallback = activeRamp.startGain;
        } else if (now < activeRamp.endSec - 1e-6 && activeRamp.endSec > activeRamp.startSec + 1e-6) {
          const frac = (now - activeRamp.startSec) / (activeRamp.endSec - activeRamp.startSec);
          rampFallback = activeRamp.startGain + (activeRamp.endGain - activeRamp.startGain) * frac;
        } else {
          rampFallback = activeRamp.endGain;
        }
      }
      const target = this.getEffectiveSfxGain();
      const param = this.sfxGain.gain;

      const held = anchorAndCancelParam(
        param,
        now,
        rampFallback,
        !clockRegressed && !this.sfxGainDesynced ? rampFallback : undefined,
      );
      linearRampParam(param, target, now + 0.015);
      this.sfxGainDesynced = false;
      const gainEps = getGainEps(Math.max(held, target));
      this.sfxVolumeRamp =
        Math.abs(held - target) > gainEps
          ? { startSec: now, startGain: held, endSec: now + 0.015, endGain: target }
          : null;
    } catch {
      this.sfxVolumeRamp = null;
      this.sfxGainDesynced = true;
      // Non-fatal: keep sfxVolume updated even if a stubbed/faulting AudioParam or clock throws.
    }
  }

  private applyAmbienceGain(fallbackGain: number): void {
    if (
      this.disposed ||
      this.ctx === null ||
      this.ambienceGain === null ||
      this.ctx.state === 'closed'
    ) {
      this.ambienceDuckKnots.length = 0;
      this.recentElementalDuckTimesSec.length = 0;
      this.clearRecentDeepDucks();
      this.ambienceVolumeRamp = null;
      return;
    }

    try {
      const now = this.getSafeCurrentTime(this.ctx);
      const clockRegressed = this.hasAmbienceClockRegressed(now);
      if (clockRegressed) {
        this.ambienceDuckKnots.length = 0;
        this.ambienceVolumeRamp = null;
      }
      this.lastDuckCtxSec = now;

      const hasTrackedEnvelope =
        this.ambienceDuckKnots.length > 0 || this.ambienceVolumeRamp !== null;
      const trackedGain = hasTrackedEnvelope
        ? this.evaluateTrackedDuckState(now, fallbackGain).gain
        : fallbackGain;

      this.ambienceDuckKnots.length = 0;
      this.recentElementalDuckTimesSec.length = 0;
      this.clearRecentDeepDucks();
      this.ambienceVolumeRamp = null;

      const nextBase = this.getEffectiveAmbienceBaseGain();
      const param = this.ambienceGain.gain;

      const held = anchorAndCancelParam(
        param,
        now,
        trackedGain,
        !clockRegressed && !this.ambienceGainDesynced ? trackedGain : undefined,
      );
      linearRampParam(param, nextBase, now + 0.015);
      this.ambienceGainDesynced = false;
      const gainEps = getGainEps(Math.max(held, nextBase));
      if (Math.abs(held - nextBase) > gainEps) {
        this.ambienceVolumeRamp = {
          startSec: now,
          startGain: held,
          endSec: now + 0.015,
          endGain: nextBase,
        };
      }
    } catch {
      this.ambienceDuckKnots.length = 0;
      this.recentElementalDuckTimesSec.length = 0;
      this.clearRecentDeepDucks();
      this.ambienceVolumeRamp = null;
      this.ambienceGainDesynced = true;
      // Non-fatal: keep ambienceVolume updated and stale duck queues cleared even on faulting AudioParams or clock.
    }
  }

  private resolveAmbienceLfoDepthHz(
    ctx: AudioContext,
    bedCenterHz: number,
    desiredDepthHz: number = AMBIENCE_LFO_DEPTH_NORMAL_HZ,
  ): number {
    if (this.reducedStimulus) {
      return AMBIENCE_LFO_DEPTH_CALM_HZ;
    }
    const sr = ctx.sampleRate;
    const nyqCap = Number.isFinite(sr) && sr > 0 ? Math.min(18000, sr * 0.45) : 18000;
    const maxSafeSwing = Math.max(0, Math.min(bedCenterHz - 20, nyqCap - bedCenterHz));
    const safeDesired = Number.isFinite(desiredDepthHz) && desiredDepthHz > 0 ? desiredDepthHz : 0;
    return Math.min(safeDesired, maxSafeSwing);
  }

  private resolveAmbienceBedTargets(ctx: AudioContext): {
    readonly filterFreqHz: number;
    readonly filterQ: number;
    readonly lfoFreqHz: number;
    readonly lfoDepthHz: number;
    readonly bedGain: number;
  } {
    const modeProfile = AMBIENCE_MODE_MULTIPLIERS[this.ambienceMode];
    const themeProfile = AMBIENCE_FLOOR_THEME_PROFILES[this.ambienceFloorTheme];
    const filterFreqHz = clampFilterHz(
      ctx,
      AMBIENCE_FILTER_CENTER_HZ * modeProfile.filterFreqMul * themeProfile.filterFreqMul,
    );
    const filterQ = Math.min(
      20,
      Math.max(0.1, AMBIENCE_FILTER_BASE_Q * modeProfile.filterQMul * themeProfile.filterQMul),
    );
    const rawLfoHz = AMBIENCE_LFO_BASE_HZ * modeProfile.lfoFreqMul * themeProfile.lfoFreqMul;
    const lfoFreqHz = clampLfoHz(ctx, rawLfoHz);
    const desiredDepthHz =
      AMBIENCE_LFO_DEPTH_NORMAL_HZ * modeProfile.lfoDepthMul * themeProfile.lfoDepthMul;
    const lfoDepthHz = this.resolveAmbienceLfoDepthHz(ctx, filterFreqHz, desiredDepthHz);
    const baseBedGain = this.reducedStimulus
      ? AMBIENCE_BED_GAIN_CALM
      : AMBIENCE_BED_GAIN_NORMAL;
    const bedGain = Math.min(
      1,
      Math.max(0, baseBedGain * modeProfile.bedGainMul * themeProfile.bedGainMul),
    );
    return { filterFreqHz, filterQ, lfoFreqHz, lfoDepthHz, bedGain };
  }

  private canMountAmbienceBed(): boolean {
    return (
      !this.disposed &&
      this.unlocked &&
      !this.muted &&
      !this.backgroundSuspended &&
      this.masterVolume > 0 &&
      this.ambienceVolume > 0 &&
      this.ctx !== null &&
      this.ctx.state !== 'closed' &&
      this.ambienceGain !== null &&
      this.pinkNoiseBuffer !== null
    );
  }

  private clearAmbienceFadeOutTimer(): void {
    if (this.ambienceFadeOutTimer !== null) {
      globalThis.clearTimeout(this.ambienceFadeOutTimer);
      this.ambienceFadeOutTimer = null;
    }
    this.ambienceFadingOut = false;
  }

  private clearAmbienceGuqinTimer(): void {
    if (this.ambienceTimer !== null) {
      globalThis.clearTimeout(this.ambienceTimer);
      this.ambienceTimer = null;
    }
  }

  private releaseAmbienceBed(): void {
    this.ambienceSessionId += 1;
    this.clearAmbienceGuqinTimer();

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
  }

  private disposeAmbienceVoices(): void {
    for (const voice of [...this.ambienceVoices]) {
      try {
        this.disposeVoice(voice);
      } catch {
        // Non-fatal: still reclaim remaining ambience voices and continue teardown.
      }
      this.activeVoices.delete(voice);
      this.ambienceVoices.delete(voice);
    }
    this.ambienceVoices.clear();
  }

  private mountAmbienceBed(): boolean {
    if (!this.canMountAmbienceBed() || this.ctx === null || this.ambienceGain === null) {
      return false;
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
      const targets = this.resolveAmbienceBedTargets(ctx);

      noiseSource = ctx.createBufferSource();
      noiseSource.buffer = pinkBuffer;
      noiseSource.loop = true;

      filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = targets.filterQ;
      setParamValue(filter.Q, targets.filterQ, now);
      filter.frequency.value = targets.filterFreqHz;
      setParamValue(filter.frequency, targets.filterFreqHz, now);

      // Slow sine LFO sweeping bandpass cleanly (300 ± 120Hz in normal standard_lantern);
      // dampened to 0Hz under reducedStimulus to eliminate continuous filter wobble.
      lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = targets.lfoFreqHz;
      setParamValue(lfo.frequency, targets.lfoFreqHz, now);

      lfoGain = ctx.createGain();
      lfoGain.gain.value = targets.lfoDepthHz;
      setParamValue(lfoGain.gain, targets.lfoDepthHz, now);

      bedGain = ctx.createGain();
      bedGain.gain.value = MIN_EXP_GAIN;
      setParamValue(bedGain.gain, MIN_EXP_GAIN, now);
      linearRampParam(bedGain.gain, targets.bedGain, now + 0.6);

      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      noiseSource.connect(filter);
      filter.connect(bedGain);
      bedGain.connect(bus);

      noiseSource.start(now);
      lfo.start(now);

      this.ambienceBed = {
        noiseSource,
        filter,
        lfo,
        lfoGain,
        bedGain,
        filterFreqRamp: {
          startSec: now,
          startValue: targets.filterFreqHz,
          endSec: now,
          endValue: targets.filterFreqHz,
        },
        filterQRamp: {
          startSec: now,
          startValue: targets.filterQ,
          endSec: now,
          endValue: targets.filterQ,
        },
        lfoFreqRamp: {
          startSec: now,
          startValue: targets.lfoFreqHz,
          endSec: now,
          endValue: targets.lfoFreqHz,
        },
        lfoDepthRamp: {
          startSec: now,
          startValue: targets.lfoDepthHz,
          endSec: now,
          endValue: targets.lfoDepthHz,
        },
        bedGainRamp: {
          startSec: now,
          startValue: MIN_EXP_GAIN,
          endSec: now + 0.6,
          endValue: targets.bedGain,
        },
        desynced: false,
      };
      this.ambienceRunning = true;
      this.ambienceSessionId += 1;
      if (!this.isOfflineContextActive()) {
        this.scheduleNextGuqinHarmonic(this.ambienceSessionId);
      }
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
      this.releaseAmbienceBed();
      return false;
    }
  }

  private syncAmbienceBedLifecycle(): void {
    if (this.disposed) {
      return;
    }
    const shouldSilence =
      this.muted ||
      this.masterVolume <= 0 ||
      this.ambienceVolume <= 0 ||
      this.backgroundSuspended;
    if (shouldSilence) {
      if (this.ambienceFadingOut) {
        this.stopAmbience();
      } else if (this.ambienceBed !== null || this.ambienceTimer !== null) {
        this.releaseAmbienceBed();
      }
      if (this.masterVolume <= 0 || this.backgroundSuspended) {
        try {
          this.disposeAmbienceVoices();
        } catch {
          // Non-fatal: keep lifecycle sync resilient even if ambience voice teardown faults.
        }
      }
      return;
    }

    if (this.ambienceDesired && this.ambienceBed === null && this.canMountAmbienceBed()) {
      if (!this.mountAmbienceBed()) {
        this.stopAmbience();
      }
    }
  }

  private morphAmbienceBed(
    durationSec: number,
    options?: { readonly bedGainAndLfoOnly?: boolean },
  ): boolean {
    const bed = this.ambienceBed;
    if (
      bed === null ||
      this.ctx === null ||
      this.ctx.state === 'closed' ||
      this.disposed
    ) {
      return false;
    }

    try {
      const now = this.getSafeCurrentTime(this.ctx);
      const endSec = now + Math.max(0.01, durationSec);
      const targets = this.resolveAmbienceBedTargets(this.ctx);
      const wasDesynced = bed.desynced;
      const bedGainAndLfoOnly = !wasDesynced && options?.bedGainAndLfoOnly === true;
      if (!bedGainAndLfoOnly) {
        const curFreq = clampFilterHz(
          this.ctx,
          evaluateBedParamAt(bed.filterFreqRamp, now, bed.filter.frequency),
        );
        const heldFreq = anchorAndCancelParam(
          bed.filter.frequency,
          now,
          curFreq,
          wasDesynced ? undefined : curFreq,
        );
        linearRampParam(bed.filter.frequency, targets.filterFreqHz, endSec);
        bed.filterFreqRamp = {
          startSec: now,
          startValue: heldFreq,
          endSec,
          endValue: targets.filterFreqHz,
        };

        const curQ = Math.min(
          20,
          Math.max(0.1, evaluateBedParamAt(bed.filterQRamp, now, bed.filter.Q)),
        );
        const heldQ = anchorAndCancelParam(
          bed.filter.Q,
          now,
          curQ,
          wasDesynced ? undefined : curQ,
        );
        linearRampParam(bed.filter.Q, targets.filterQ, endSec);
        bed.filterQRamp = {
          startSec: now,
          startValue: heldQ,
          endSec,
          endValue: targets.filterQ,
        };

        const curLfoFreq = clampLfoHz(
          this.ctx,
          evaluateBedParamAt(bed.lfoFreqRamp, now, bed.lfo.frequency),
        );
        const heldLfoFreq = anchorAndCancelParam(
          bed.lfo.frequency,
          now,
          curLfoFreq,
          wasDesynced ? undefined : curLfoFreq,
        );
        linearRampParam(bed.lfo.frequency, targets.lfoFreqHz, endSec);
        bed.lfoFreqRamp = {
          startSec: now,
          startValue: heldLfoFreq,
          endSec,
          endValue: targets.lfoFreqHz,
        };
      }

      const curBedGain = Math.max(
        0,
        evaluateBedParamAt(bed.bedGainRamp, now, bed.bedGain.gain),
      );
      const heldBedGain = anchorAndCancelParam(
        bed.bedGain.gain,
        now,
        curBedGain,
        wasDesynced ? undefined : curBedGain,
      );
      linearRampParam(bed.bedGain.gain, targets.bedGain, endSec);
      bed.bedGainRamp = {
        startSec: now,
        startValue: heldBedGain,
        endSec,
        endValue: targets.bedGain,
      };

      const curLfoDepth = Math.max(
        0,
        evaluateBedParamAt(bed.lfoDepthRamp, now, bed.lfoGain.gain),
      );
      const heldLfoDepth = anchorAndCancelParam(
        bed.lfoGain.gain,
        now,
        curLfoDepth,
        wasDesynced ? undefined : curLfoDepth,
      );
      const filterRampActive =
        bedGainAndLfoOnly &&
        now >= bed.filterFreqRamp.startSec - 1e-6 &&
        bed.filterFreqRamp.endSec > now + 1e-6;
      const lfoEndSec = filterRampActive
        ? targets.lfoDepthHz > curLfoDepth
          ? Math.max(endSec, bed.filterFreqRamp.endSec)
          : targets.lfoDepthHz < curLfoDepth
            ? Math.min(endSec, bed.filterFreqRamp.endSec)
            : endSec
        : endSec;
      linearRampParam(bed.lfoGain.gain, targets.lfoDepthHz, lfoEndSec);
      bed.lfoDepthRamp = {
        startSec: now,
        startValue: heldLfoDepth,
        endSec: lfoEndSec,
        endValue: targets.lfoDepthHz,
      };
      bed.desynced = false;
      return true;
    } catch {
      bed.desynced = true;
      // Non-fatal: keep mode/theme/reducedStimulus flags updated even if param automation fails.
      return false;
    }
  }

  private applyAmbienceReducedStimulus(): void {
    if (
      !this.ambienceRunning ||
      this.ambienceFadingOut ||
      this.ambienceBed === null ||
      this.ctx === null ||
      this.ctx.state === 'closed'
    ) {
      return;
    }
    this.morphAmbienceBed(AMBIENCE_CALM_RAMP_SEC, { bedGainAndLfoOnly: true });
  }

  private canScheduleSfxNow(): boolean {
    if (
      !this.isUnlocked() ||
      this.muted ||
      this.backgroundSuspended ||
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
    if (this.ambienceVolumeRamp !== null && pruneBeforeSec > this.ambienceVolumeRamp.endSec + 1e-6) {
      this.ambienceVolumeRamp = null;
    }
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
    const gainEps = getGainEps(base);
    if (
      lastAtOrBefore === knots.length - 1 &&
      anchor !== undefined &&
      anchor.time < pruneBeforeSec - 1e-6 &&
      Math.abs(anchor.value - base) <= gainEps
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
    const gainEps = getGainEps(base);
    const monoEps = Math.min(1e-9, Math.max(1e-15, base * 1e-6));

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
    } else if (this.ambienceVolumeRamp !== null) {
      const ramp = this.ambienceVolumeRamp;
      if (atSec < ramp.startSec - eps) {
        gain = base;
      } else if (Math.abs(atSec - ramp.startSec) <= eps) {
        gain = ramp.startGain;
      } else if (atSec < ramp.endSec - eps && ramp.endSec > ramp.startSec + eps) {
        const frac = (atSec - ramp.startSec) / (ramp.endSec - ramp.startSec);
        gain = ramp.startGain + (ramp.endGain - ramp.startGain) * frac;
        needsLinearBridge = true;
      } else if (Math.abs(atSec - ramp.endSec) <= eps) {
        gain = ramp.endGain;
        needsLinearBridge = true;
      } else {
        gain = base;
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
          if (knot === undefined || knot.kind !== 'linear' || knot.value > descendingFloor + monoEps) {
            break;
          }
          descendingFloor = knot.value;
          if (descendingFloor < activeFloor) {
            activeFloor = descendingFloor;
          }
        }
      }

      const troughEps = Math.min(1e-4, base * 0.01);
      let prevVal = gain;
      for (let i = nextIdx; i < knots.length; i++) {
        const knot = knots[i];
        if (knot === undefined) {
          continue;
        }
        const effectiveEndSec = Math.max(
          atSec + 1.0,
          preservedEndSec,
          preservedHoldUntilSec + 0.8,
        );
        const isSpanningActiveTrough =
          i === nextIdx &&
          prev !== undefined &&
          knot.kind === 'linear' &&
          knot.value < base - troughEps &&
          knot.value <= gain + gainEps;
        if (!isSpanningActiveTrough && knot.time > effectiveEndSec + 0.2 + eps) {
          break;
        }
        if (knot.value < base - troughEps && knot.kind === 'linear' && knot.value <= prevVal + gainEps) {
          if (knot.value < activeFloor) {
            activeFloor = knot.value;
          }
          if (knot.time > preservedHoldUntilSec) {
            preservedHoldUntilSec = knot.time;
          }
          let recPrevVal = knot.value;
          for (let j = i + 1; j < knots.length; j++) {
            const rec = knots[j];
            if (rec === undefined || rec.kind !== 'linear' || rec.value < recPrevVal - monoEps) {
              break;
            }
            if (rec.time > preservedEndSec) {
              preservedEndSec = rec.time;
            }
            recPrevVal = rec.value;
            if (rec.value >= base - gainEps) {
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

  private duckAmbience(now: number, duckRatio = 0.5): boolean {
    if (this.ctx === null || this.ambienceGain === null || this.ctx.state === 'closed') {
      return false;
    }
    const base = this.getEffectiveAmbienceBaseGain();
    if (
      base <= 0 ||
      (this.sfxVolume <= 0 && !this.sfxGainDesynced) ||
      (this.masterVolume <= 0 && !this.masterGainDesynced)
    ) {
      return false;
    }
    const safeRatio = Number.isFinite(duckRatio) ? clampUnit(duckRatio) : 0.5;
    const ducked = base * safeRatio;
    const param = this.ambienceGain.gain;
    const ctxNow = this.getSafeCurrentTime(this.ctx);
    const safeNow = Number.isFinite(now) && now >= 0 ? now : ctxNow;

    // Reset tracked envelope only on true AudioContext clock regression (never on delayed ducks).
    if (this.hasAmbienceClockRegressed(ctxNow)) {
      this.ambienceDuckKnots.length = 0;
      this.ambienceVolumeRamp = null;
    }
    this.lastDuckCtxSec = ctxNow;

    this.pruneAmbienceDuckKnots(Math.min(ctxNow, safeNow), base);

    const wasDesynced = this.ambienceGainDesynced;
    const tracked = this.evaluateTrackedDuckState(safeNow, base);
    const isFuture = safeNow > ctxNow + 1e-6;
    let holdUntilSec = tracked.preservedHoldUntilSec;
    let recoveryEndSec = tracked.preservedEndSec;
    let hasHoldPlateau = holdUntilSec > safeNow + 0.2 + 1e-6;

    let anchorGain: number;
    let targetDuck: number;
    let anchorKind: 'set' | 'linear';
    const desyncPrefixKnots: AmbienceDuckKnot[] = [];
    const trailingKnots: AmbienceDuckKnot[] = [];
    if (!wasDesynced) {
      const gainEps = getGainEps(base);
      let prefixCount = 0;
      for (let i = 0; i < this.ambienceDuckKnots.length; i++) {
        const knot = this.ambienceDuckKnots[i];
        if (knot === undefined) {
          continue;
        }
        if (knot.time < safeNow - 1e-6) {
          prefixCount += 1;
          continue;
        }
        if (knot.time <= recoveryEndSec + 1e-6) {
          continue;
        }
        if (
          trailingKnots.length === 0 &&
          knot.kind !== 'set' &&
          Math.abs(knot.value - base) > gainEps
        ) {
          continue;
        }
        trailingKnots.push(knot);
      }
      const splicedRamp = this.ambienceVolumeRamp;
      const splicedPrefixExtra =
        prefixCount === 0 &&
        splicedRamp !== null &&
        safeNow <= splicedRamp.endSec + 1e-6 &&
        safeNow > splicedRamp.startSec + 1e-6
          ? 1
          : 0;
      const duckSlotCost = hasHoldPlateau ? 4 : 3;
      const maxKnots = NightcodexAudio.MAX_AMBIENCE_DUCK_KNOTS;
      const requiredSlots = prefixCount + splicedPrefixExtra + duckSlotCost;
      // Enforce the 128-knot horizon BEFORE mutating AudioParam so hardware & tracked knots stay 1:1.
      if (requiredSlots > maxKnots) {
        return false;
      }
      const maxTrailing = maxKnots - requiredSlots;
      if (trailingKnots.length > maxTrailing) {
        if (maxTrailing <= 1) {
          trailingKnots.length = 0;
        } else {
          trailingKnots.length = maxTrailing - 1;
          while (
            trailingKnots.length > 0 &&
            trailingKnots[trailingKnots.length - 1]!.kind === 'set' &&
            Math.abs(trailingKnots[trailingKnots.length - 1]!.value - base) <= gainEps
          ) {
            trailingKnots.pop();
          }
          const lastTrailing = trailingKnots[trailingKnots.length - 1];
          if (
            lastTrailing !== undefined &&
            (lastTrailing.kind !== 'linear' || Math.abs(lastTrailing.value - base) > gainEps)
          ) {
            trailingKnots.push({
              time:
                lastTrailing.time +
                (Math.abs(lastTrailing.value - base) <= gainEps ? 0.05 : 0.8),
              value: base,
              kind: 'linear',
            });
          }
        }
      }
    }

    try {
      if (wasDesynced) {
        holdUntilSec = safeNow + 0.2;
        recoveryEndSec = safeNow + 1.0;
        hasHoldPlateau = false;
        if (isFuture) {
          const heldAtNow = anchorAndCancelParam(param, ctxNow, base, undefined);
          const resyncEndSec = ctxNow + 0.015;
          if (safeNow > resyncEndSec + 1e-6) {
            linearRampParam(param, base, resyncEndSec);
            setParamValue(param, base, safeNow);
            anchorGain = base;
            anchorKind = 'set';
            desyncPrefixKnots.push(
              { time: ctxNow, value: heldAtNow, kind: 'set' },
              { time: resyncEndSec, value: base, kind: 'linear' },
            );
          } else {
            const frac = Math.min(1, Math.max(0, (safeNow - ctxNow) / 0.015));
            const midGain = heldAtNow + (base - heldAtNow) * frac;
            linearRampParam(param, midGain, safeNow);
            anchorGain = midGain;
            anchorKind = 'linear';
            desyncPrefixKnots.push({ time: ctxNow, value: heldAtNow, kind: 'set' });
          }
          targetDuck = anchorGain > 0 && anchorGain < ducked ? anchorGain : ducked;
          linearRampParam(param, targetDuck, safeNow + 0.2);
          linearRampParam(param, base, recoveryEndSec);
        } else {
          const heldAtNow = anchorAndCancelParam(param, safeNow, tracked.gain, undefined);
          anchorGain = heldAtNow;
          anchorKind = 'set';
          targetDuck = anchorGain > 0 && anchorGain < ducked ? anchorGain : ducked;
          linearRampParam(param, targetDuck, safeNow + 0.2);
          linearRampParam(param, base, recoveryEndSec);
        }
      } else if (isFuture) {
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
      if (!wasDesynced) {
        for (const trailing of trailingKnots) {
          if (trailing.kind === 'set') {
            setParamValue(param, trailing.value, trailing.time);
          } else {
            linearRampParam(param, trailing.value, trailing.time);
          }
        }
      }
      this.ambienceGainDesynced = false;
    } catch (error) {
      this.ambienceGainDesynced = true;
      throw error;
    }

    // Commit tracked knots only after all AudioParam mutations succeed.
    if (wasDesynced) {
      this.ambienceDuckKnots.length = 0;
      this.ambienceVolumeRamp = null;
      for (const prefixKnot of desyncPrefixKnots) {
        this.ambienceDuckKnots.push(prefixKnot);
      }
    } else {
      let keepCount = 0;
      for (let i = 0; i < this.ambienceDuckKnots.length; i++) {
        const knot = this.ambienceDuckKnots[i];
        if (knot !== undefined && knot.time < safeNow - 1e-6) {
          this.ambienceDuckKnots[keepCount] = knot;
          keepCount += 1;
        }
      }
      this.ambienceDuckKnots.length = keepCount;
      const splicedRamp = this.ambienceVolumeRamp;
      if (splicedRamp !== null && safeNow <= splicedRamp.endSec + 1e-6) {
        if (keepCount === 0 && safeNow > splicedRamp.startSec + 1e-6) {
          this.ambienceDuckKnots.push({
            time: splicedRamp.startSec,
            value: splicedRamp.startGain,
            kind: 'set',
          });
        }
        this.ambienceVolumeRamp = null;
      }
    }
    this.ambienceDuckKnots.push(
      { time: safeNow, value: anchorGain, kind: anchorKind },
      { time: safeNow + 0.2, value: targetDuck, kind: 'linear' },
    );
    if (hasHoldPlateau) {
      this.ambienceDuckKnots.push({ time: holdUntilSec, value: targetDuck, kind: 'linear' });
    }
    this.ambienceDuckKnots.push({ time: recoveryEndSec, value: base, kind: 'linear' });
    for (const trailing of trailingKnots) {
      this.ambienceDuckKnots.push(trailing);
    }
    this.capAmbienceDuckKnots(this.ambienceDuckKnots, Math.min(ctxNow, safeNow), base);
    if (safeRatio < 0.72) {
      this.recordDeepDuck(safeNow, safeRatio, ctxNow);
    }
    return true;
  }

  // =========================================================================
  // Throttling, Pitch Variation & Voice Tracking
  // =========================================================================

  private getSafeCurrentTime(ctx: AudioContext): number {
    const t = ctx.currentTime;
    return Number.isFinite(t) && t >= 0 ? t : 0;
  }

  private isOfflineContextActive(): boolean {
    return this.ctx !== null && 'startRendering' in this.ctx;
  }

  private pruneThrottleStamps(
    stamps: ThrottleStamp[],
    currentCtxSec: number,
    nowWallMs: number,
    throttleMs: number = AUDIO_GAIN_DEFAULTS.throttleMs,
    isOffline: boolean = false,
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
      if ((currentCtxSec - stamp.ctxTimeSec) * 1000 + 1e-6 >= throttleMs) {
        continue;
      }
      // Frozen real-time clock: expire non-future stamps once wall clock advances past the throttle window.
      // Never use host wall clock on OfflineAudioContext so offline rendering remains 100% deterministic.
      if (
        !isOffline &&
        currentCtxSec === stamp.baseCtxSec &&
        stamp.ctxTimeSec <= currentCtxSec + 1e-6 &&
        nowWallMs - stamp.wallTimeMs + 1e-6 >= throttleMs
      ) {
        continue;
      }
      stamps[writeIdx] = stamp;
      writeIdx += 1;
    }
    stamps.length = writeIdx;
  }

  private isThrottleStampsBlocked(
    stamps: ThrottleStamp[] | undefined,
    scheduledCtxSec: number,
    currentCtxSec: number,
    throttleMs: number,
  ): boolean {
    if (stamps === undefined || stamps.length === 0) {
      return false;
    }
    const isOffline = this.isOfflineContextActive();
    const nowWallMs = isOffline ? 0 : Date.now();
    this.pruneThrottleStamps(stamps, currentCtxSec, nowWallMs, throttleMs, isOffline);

    for (let i = 0; i < stamps.length; i++) {
      const prev = stamps[i];
      if (prev === undefined) {
        continue;
      }
      const absDeltaCtxMs = Math.abs(scheduledCtxSec - prev.ctxTimeSec) * 1000;
      // OfflineAudioContext and live advancing AudioContext clocks are authoritative (zero wall-clock jitter).
      if (isOffline || currentCtxSec > prev.baseCtxSec) {
        if (absDeltaCtxMs + 1e-6 < throttleMs) {
          return true;
        }
        continue;
      }
      // Frozen real-time AudioContext clock (stalled audio thread): combine
      // absolute scheduled separation with wall-clock elapsed time so staggered cues neither overlap nor lock out.
      const wallElapsedMs = Math.max(0, nowWallMs - prev.wallTimeMs);
      const effectiveDeltaMs = absDeltaCtxMs + wallElapsedMs;
      if (effectiveDeltaMs + 1e-6 < throttleMs) {
        return true;
      }
    }
    return false;
  }

  private recordThrottleStamp<K>(
    map: Map<K, ThrottleStamp[]>,
    key: K,
    scheduledCtxSec: number,
    currentCtxSec: number,
    throttleMs: number,
  ): void {
    const isOffline = this.isOfflineContextActive();
    const nowWallMs = isOffline ? 0 : Date.now();
    let stamps = map.get(key);
    if (stamps === undefined) {
      stamps = [];
      map.set(key, stamps);
    } else {
      this.pruneThrottleStamps(stamps, currentCtxSec, nowWallMs, throttleMs, isOffline);
    }
    stamps.push({
      ctxTimeSec: scheduledCtxSec,
      baseCtxSec: currentCtxSec,
      wallTimeMs: nowWallMs,
    });
    if (stamps.length > 64) {
      stamps.splice(0, stamps.length - 64);
    }
  }

  private isCueThrottled(
    cue: SfxCueId,
    scheduledCtxSec: number,
    currentCtxSec: number,
  ): boolean {
    return this.isThrottleStampsBlocked(
      this.lastCueTime.get(cue),
      scheduledCtxSec,
      currentCtxSec,
      AUDIO_GAIN_DEFAULTS.throttleMs,
    );
  }

  private recordCueTime(
    cue: SfxCueId,
    scheduledCtxSec: number,
    currentCtxSec: number,
  ): void {
    this.recordThrottleStamp(
      this.lastCueTime,
      cue,
      scheduledCtxSec,
      currentCtxSec,
      AUDIO_GAIN_DEFAULTS.throttleMs,
    );
  }

  private isEventVoiceThrottled(
    key: EventThrottleKey,
    scheduledCtxSec: number,
    currentCtxSec: number,
    throttleMs: number,
  ): boolean {
    return this.isThrottleStampsBlocked(
      this.lastEventTime.get(key),
      scheduledCtxSec,
      currentCtxSec,
      throttleMs,
    );
  }

  private recordEventVoiceTime(
    key: EventThrottleKey,
    scheduledCtxSec: number,
    currentCtxSec: number,
    throttleMs: number,
  ): void {
    this.recordThrottleStamp(
      this.lastEventTime,
      key,
      scheduledCtxSec,
      currentCtxSec,
      throttleMs,
    );
  }

  private syncAndPruneCombatOnsets(nowCtx: number, refSec: number): void {
    if (nowCtx < this.lastCombatOnsetCtxSec - 0.5) {
      this.combatOnsetTimesSec.length = 0;
      this.elementalOnsetTimesSec.length = 0;
      this.recentElementalDuckTimesSec.length = 0;
      this.clearRecentDeepDucks();
    }
    this.lastCombatOnsetCtxSec = nowCtx;

    const pruneRef = Math.min(nowCtx, refSec);
    pruneTimestampListInPlace(this.combatOnsetTimesSec, pruneRef, 0.5);
    pruneTimestampListInPlace(this.elementalOnsetTimesSec, pruneRef, 0.5);
    pruneTimestampListInPlace(this.recentElementalDuckTimesSec, pruneRef, 0.5);
    this.pruneRecentDeepDucksOlderThan(pruneRef, 0.5);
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

    for (let step = 0; step < MAX_ONSET_STAGGER_STEPS; step++) {
      const collided =
        this.hasOnsetCollision(this.elementalOnsetTimesSec, candidate, COMBAT_ONSET_COLLISION_SEC) ||
        this.hasOnsetCollision(this.combatOnsetTimesSec, candidate, COMBAT_ONSET_COLLISION_SEC);
      if (!collided) {
        return { effectiveSec: candidate, collided: false };
      }
      const nextCandidate = candidate + COMBAT_ONSET_STAGGER_STEP_SEC;
      if (nextCandidate > maxHorizonSec) {
        return { effectiveSec: scheduledSec, collided: true };
      }
      candidate = nextCandidate;
    }
    return { effectiveSec: scheduledSec, collided: true };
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
      this.hasDeepDuckCollision(requestedSec, SAME_BEAT_DUCK_DEDUPE_WINDOW_SEC, 0.72) ||
      this.hasDeepDuckCollision(effectiveSec, SAME_BEAT_DUCK_DEDUPE_WINDOW_SEC, 0.72)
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

  private clearRecentDeepDucks(): void {
    this.recentDeepDuckTimesSec.length = 0;
    this.recentDeepDuckRatios.length = 0;
  }

  private pruneRecentDeepDucksOlderThan(pruneRef: number, maxAgeSec: number): void {
    let writeIdx = 0;
    for (let i = 0; i < this.recentDeepDuckTimesSec.length; i++) {
      const ts = this.recentDeepDuckTimesSec[i];
      if (ts !== undefined && pruneRef - ts + 1e-6 < maxAgeSec) {
        this.recentDeepDuckTimesSec[writeIdx] = ts;
        this.recentDeepDuckRatios[writeIdx] = this.recentDeepDuckRatios[i] ?? 0.5;
        writeIdx += 1;
      }
    }
    this.recentDeepDuckTimesSec.length = writeIdx;
    this.recentDeepDuckRatios.length = writeIdx;
  }

  private pruneRecentDeepDucksAfter(cutoffSec: number): number | null {
    let writeIdx = 0;
    let earliestPruned: number | null = null;
    for (let i = 0; i < this.recentDeepDuckTimesSec.length; i++) {
      const ts = this.recentDeepDuckTimesSec[i];
      if (ts === undefined) {
        continue;
      }
      if (ts > cutoffSec + 1e-6) {
        if (earliestPruned === null || ts < earliestPruned) {
          earliestPruned = ts;
        }
        continue;
      }
      this.recentDeepDuckTimesSec[writeIdx] = ts;
      this.recentDeepDuckRatios[writeIdx] = this.recentDeepDuckRatios[i] ?? 0.5;
      writeIdx += 1;
    }
    this.recentDeepDuckTimesSec.length = writeIdx;
    this.recentDeepDuckRatios.length = writeIdx;
    return earliestPruned;
  }

  private hasDeepDuckCollision(
    candidateSec: number,
    windowSec: number,
    maxRatio: number,
  ): boolean {
    for (let i = 0; i < this.recentDeepDuckTimesSec.length; i++) {
      const ts = this.recentDeepDuckTimesSec[i];
      const ratio = this.recentDeepDuckRatios[i] ?? 0.5;
      if (
        ts !== undefined &&
        ratio <= maxRatio + 1e-6 &&
        Math.abs(candidateSec - ts) + 1e-6 < windowSec
      ) {
        return true;
      }
    }
    return false;
  }

  private hasPrecedingDeepDuckInWindow(
    candidateSec: number,
    windowSec: number,
    maxRatio: number,
  ): boolean {
    for (let i = 0; i < this.recentDeepDuckTimesSec.length; i++) {
      const ts = this.recentDeepDuckTimesSec[i];
      const ratio = this.recentDeepDuckRatios[i] ?? 0.5;
      if (
        ts !== undefined &&
        ratio <= maxRatio + 1e-6 &&
        candidateSec >= ts - 1e-6 &&
        candidateSec - ts + 1e-6 < windowSec
      ) {
        return true;
      }
    }
    return false;
  }

  private hasRecentDeepDuck(
    requestedSec: number,
    effectiveSec: number,
    nowCtx: number,
    requestedDuckRatio = 0.5,
  ): boolean {
    const safeRequestedRatio = Number.isFinite(requestedDuckRatio)
      ? clampUnit(requestedDuckRatio)
      : 0.5;
    this.syncAndPruneCombatOnsets(nowCtx, Math.min(requestedSec, effectiveSec));
    if (
      this.hasDeepDuckCollision(
        requestedSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
        safeRequestedRatio,
      ) ||
      this.hasDeepDuckCollision(
        effectiveSec,
        ELEMENTAL_DUCK_DEDUPE_WINDOW_SEC,
        safeRequestedRatio,
      )
    ) {
      return true;
    }
    // Deduplicate future/lookahead-scheduled deep ducks (e.g. playLevelUpCue(0.16..0.20)
    // after boss-gong) across the full 0.20s deep-duck attack ramp while preserving live
    // real-time (!isFuture) mid-ramp re-ducks once AudioContext time advances — and never
    // suppress a strictly deeper climax duck (e.g. 0.35 after a 0.50 duck).
    if (requestedSec > nowCtx + 1e-6 || effectiveSec > nowCtx + 1e-6) {
      return (
        this.hasPrecedingDeepDuckInWindow(
          requestedSec,
          DEEP_DUCK_DEDUPE_WINDOW_SEC,
          safeRequestedRatio,
        ) ||
        this.hasPrecedingDeepDuckInWindow(
          effectiveSec,
          DEEP_DUCK_DEDUPE_WINDOW_SEC,
          safeRequestedRatio,
        )
      );
    }
    return false;
  }

  private recordDeepDuck(duckSec: number, duckRatio: number, nowCtx: number): void {
    this.syncAndPruneCombatOnsets(nowCtx, duckSec);
    const safeRatio = Number.isFinite(duckRatio) ? clampUnit(duckRatio) : 0.5;
    this.recentDeepDuckTimesSec.push(duckSec);
    this.recentDeepDuckRatios.push(safeRatio);
    if (this.recentDeepDuckTimesSec.length > MAX_COMBAT_ONSET_ENTRIES) {
      const excess = this.recentDeepDuckTimesSec.length - MAX_COMBAT_ONSET_ENTRIES;
      this.recentDeepDuckTimesSec.splice(0, excess);
      this.recentDeepDuckRatios.splice(0, excess);
    }
  }

  private countConcurrentOtherHeroVoices(
    excludeCue: AntiStackCueKey | null,
    excludeEventKey: EventAntiStackKey | null,
    scheduledSec: number,
    effectiveSec: number,
    nowCtx: number,
  ): number {
    if (nowCtx < this.lastCueStackCtxSec - 0.5) {
      this.cueStackEntries.clear();
      this.lastCueStackCtxSec = nowCtx;
    }
    if (nowCtx < this.lastEventStackCtxSec - 0.5) {
      this.eventVoiceStackEntries.clear();
      this.lastEventStackCtxSec = nowCtx;
    }

    let concurrentOtherHeroCount = 0;
    for (let hk = 0; hk < HERO_ANTI_STACK_KEYS.length; hk++) {
      const otherKey = HERO_ANTI_STACK_KEYS[hk]!;
      if (otherKey === excludeCue) {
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

    for (let ek = 0; ek < CLIMAX_HERO_EVENT_KEYS.length; ek++) {
      const otherEventKey = CLIMAX_HERO_EVENT_KEYS[ek]!;
      if (otherEventKey === excludeEventKey) {
        continue;
      }
      const otherEntries = this.eventVoiceStackEntries.get(otherEventKey);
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

    return concurrentOtherHeroCount;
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
  ): CueAntiStackPlan {
    const policy =
      typeof cue === 'string' &&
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

    let effTotalInWindow = totalInWindow;
    if (effectiveSec > scheduledSec + 1e-6 && entries !== undefined) {
      effTotalInWindow = 0;
      let effSameElementInWindow = 0;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) {
          continue;
        }
        const deltaSec = Math.min(
          Math.abs(effectiveSec - entry.requestedSec),
          Math.abs(effectiveSec - entry.scheduledSec),
        );
        if (deltaSec + 1e-6 < policy.capWindowSec) {
          effTotalInWindow += 1;
          if (entry.elementKey === elementKey) {
            effSameElementInWindow += 1;
          }
        }
      }
      if (
        effTotalInWindow >= policy.maxDistinctElementVoicesInWindow ||
        effSameElementInWindow >= policy.maxVoicesInWindow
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
    }

    const overlapCount = Math.max(totalInWindow, effTotalInWindow);
    const overlapIdx = Math.min(overlapCount, policy.overlapGainScales.length - 1);
    const cueGainScale = policy.overlapGainScales[overlapIdx] ?? 0.5;
    const detuneIdx = Math.min(overlapCount, policy.detuneRatios.length - 1);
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
      if (
        this.countConcurrentOtherHeroVoices(cue, null, scheduledSec, effectiveSec, nowCtx) >= 2
      ) {
        gainScale *= 0.72;
      }
    }
    if (horizonCollided) {
      gainScale *= HORIZON_COLLISION_GAIN_SCALE;
    }

    const shouldDuck =
      !policy.suppressesDuplicateDuck ||
      (overlapCount === 0 && !this.hasRecentDeepDuck(scheduledSec, effectiveSec, nowCtx, 0.5));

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
    if (entries.length > MAX_COMBAT_ONSET_ENTRIES) {
      entries.splice(0, entries.length - MAX_COMBAT_ONSET_ENTRIES);
    }
    if (policy.participatesInCrossCueStagger) {
      this.recordCombatCueOnset(plan.effectiveSec, nowCtx);
    }
    if (policy.registersCombatAccent) {
      this.combatLimiter.recordAccent(plan.effectiveSec, nowCtx);
    }
  }

  private pruneEventVoiceStackEntries(
    entries: EventVoiceStackEntry[],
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

  private planEventVoiceAntiStack(
    key: EventAntiStackKey,
    scheduledSec: number,
    nowCtx: number,
    duckRatio?: number,
  ): EventVoiceAntiStackPlan {
    const policy = Object.prototype.hasOwnProperty.call(EVENT_VOICE_ANTI_STACK_POLICIES, key)
      ? EVENT_VOICE_ANTI_STACK_POLICIES[key]
      : undefined;
    if (policy === undefined) {
      return {
        allowed: true,
        requestedSec: scheduledSec,
        effectiveSec: scheduledSec,
        gainScale: 1.0,
        shouldDuck: true,
        policy: undefined,
      };
    }

    if (nowCtx < this.lastEventStackCtxSec - 0.5) {
      this.eventVoiceStackEntries.clear();
    }
    this.lastEventStackCtxSec = nowCtx;
    this.syncAndPruneCombatOnsets(nowCtx, scheduledSec);

    const entries = this.eventVoiceStackEntries.get(key);
    if (entries !== undefined) {
      this.pruneEventVoiceStackEntries(entries, Math.min(scheduledSec, nowCtx), policy.capWindowSec);
    }

    let totalInWindow = 0;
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
        }
      }
    }

    if (totalInWindow >= policy.maxVoicesInWindow) {
      return {
        allowed: false,
        requestedSec: scheduledSec,
        effectiveSec: scheduledSec,
        gainScale: 0,
        shouldDuck: false,
        policy,
      };
    }

    const maxHorizonSec = nowCtx + MAX_EVENT_VOICE_DELAY_SEC + 1e-6;
    let effectiveSec = scheduledSec;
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
          effectiveSec = scheduledSec;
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
          shouldDuck: false,
          policy,
        };
      }
    }

    if (
      policy.participatesInCrossCueStagger &&
      (this.combatOnsetTimesSec.length > 0 || this.elementalOnsetTimesSec.length > 0)
    ) {
      let candidate = effectiveSec;
      let resolvedCrossCue = false;
      for (let step = 0; step < MAX_EVENT_ONSET_STAGGER_STEPS; step++) {
        let sameKeyCollided = false;
        if (entries !== undefined) {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (
              entry !== undefined &&
              Math.abs(candidate - entry.scheduledSec) + 1e-6 < policy.collisionWindowSec
            ) {
              sameKeyCollided = true;
              break;
            }
          }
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
        if (!sameKeyCollided && !crossCueCollided) {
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
      if (!resolvedCrossCue) {
        horizonCollided = true;
      }
    }

    let effTotalInWindow = totalInWindow;
    if (effectiveSec > scheduledSec + 1e-6 && entries !== undefined) {
      effTotalInWindow = 0;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) {
          continue;
        }
        const deltaSec = Math.min(
          Math.abs(effectiveSec - entry.requestedSec),
          Math.abs(effectiveSec - entry.scheduledSec),
        );
        if (deltaSec + 1e-6 < policy.capWindowSec) {
          effTotalInWindow += 1;
        }
      }
      if (effTotalInWindow >= policy.maxVoicesInWindow) {
        return {
          allowed: false,
          requestedSec: scheduledSec,
          effectiveSec: scheduledSec,
          gainScale: 0,
          shouldDuck: false,
          policy,
        };
      }
    }

    const overlapCount = Math.max(totalInWindow, effTotalInWindow);
    const overlapIdx = Math.min(overlapCount, policy.overlapGainScales.length - 1);
    const sameKeyScale = policy.overlapGainScales[overlapIdx] ?? 0.56;
    let gainScale = sameKeyScale;

    if (policy.registersCombatAccent) {
      const burstScale =
        effectiveSec > scheduledSec + 1e-6
          ? Math.min(
              this.combatLimiter.getAccentGainScale(scheduledSec, nowCtx),
              this.combatLimiter.getAccentGainScale(effectiveSec, nowCtx),
            )
          : this.combatLimiter.getAccentGainScale(effectiveSec, nowCtx);
      gainScale = Math.min(sameKeyScale, burstScale);
    }
    if (
      key === 'boss-charge' ||
      key === 'boss-element-shift' ||
      key === 'boss-interrupt-payoff' ||
      key === 'boss-summon' ||
      key === 'victory-fanfare' ||
      key === 'defeat-stinger'
    ) {
      if (
        this.countConcurrentOtherHeroVoices(null, key, scheduledSec, effectiveSec, nowCtx) >= 2
      ) {
        gainScale *= 0.72;
      }
    }
    if (horizonCollided) {
      gainScale *= HORIZON_COLLISION_GAIN_SCALE;
    }
    if (gainScale < 1 - 1e-6) {
      gainScale = Math.max(MIN_EVENT_VOICE_GAIN_SCALE, Math.min(1.0, gainScale));
    } else {
      gainScale = 1.0;
    }

    const requestedDuckRatio =
      typeof duckRatio === 'number' && Number.isFinite(duckRatio)
        ? clampUnit(duckRatio)
        : undefined;
    let shouldDuck: boolean;
    if (requestedDuckRatio === undefined) {
      shouldDuck = false;
    } else if (!policy.suppressesDuplicateDuck) {
      shouldDuck = true;
    } else {
      const hasEqualOrDeeperDuck = this.hasRecentDeepDuck(
        scheduledSec,
        effectiveSec,
        nowCtx,
        requestedDuckRatio,
      );
      const hasSameKeyEqualOrDeeperDuck =
        overlapCount > 0 &&
        (requestedDuckRatio >= 0.72 ||
          this.hasDeepDuckCollision(scheduledSec, policy.capWindowSec, requestedDuckRatio) ||
          this.hasDeepDuckCollision(effectiveSec, policy.capWindowSec, requestedDuckRatio));
      shouldDuck = !hasEqualOrDeeperDuck && !hasSameKeyEqualOrDeeperDuck;
    }

    return {
      allowed: true,
      requestedSec: scheduledSec,
      effectiveSec,
      gainScale,
      shouldDuck,
      policy,
    };
  }

  private commitEventVoiceAntiStack(
    key: EventAntiStackKey,
    plan: EventVoiceAntiStackPlan,
    nowCtx: number,
  ): void {
    const policy = plan.policy;
    if (policy === undefined) {
      return;
    }
    let entries = this.eventVoiceStackEntries.get(key);
    if (entries === undefined) {
      entries = [];
      this.eventVoiceStackEntries.set(key, entries);
    } else {
      this.pruneEventVoiceStackEntries(
        entries,
        Math.min(plan.requestedSec, plan.effectiveSec, nowCtx),
        policy.capWindowSec,
      );
    }
    entries.push({
      requestedSec: plan.requestedSec,
      scheduledSec: plan.effectiveSec,
    });
    if (entries.length > MAX_COMBAT_ONSET_ENTRIES) {
      entries.splice(0, entries.length - MAX_COMBAT_ONSET_ENTRIES);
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
    for (const filter of this.staticSfxFilters.values()) {
      safeDisconnect(filter);
    }
    this.staticSfxFilters.clear();
    this.staticSfxFilterSeenKeys.clear();
    this.staticSfxFilterOverflowHits.clear();
    this.staticSfxFilterInUse.clear();
    if (this.pendingStaticFilterPromotions !== null) {
      for (let i = 0; i < this.pendingStaticFilterPromotions.length; i++) {
        const entry = this.pendingStaticFilterPromotions[i];
        if (entry?.evictedFilter !== undefined) {
          safeDisconnect(entry.evictedFilter);
        }
      }
      this.pendingStaticFilterPromotions.length = 0;
    }
    if (this.pendingStaticFilterSeenKeys !== null) {
      this.pendingStaticFilterSeenKeys.length = 0;
    }
    if (this.pendingStaticFilterOverflowKeys !== null) {
      this.pendingStaticFilterOverflowKeys.length = 0;
    }
    this.staticSfxFilterCtx = null;
    this.staticSfxFilterDest = null;
    this.staticSfxFilterMruKey = null;
  }

  private clearIdleDynamicSfxFilters(): void {
    this.dynamicSfxFilterCtx = null;
    if (this.idleDynamicSfxFilters.length === 0) {
      this.idleDynamicSfxFilterSet.clear();
      return;
    }
    const stale = this.idleDynamicSfxFilters.splice(0);
    this.idleDynamicSfxFilterSet.clear();
    for (let i = 0; i < stale.length; i++) {
      const filter = stale[i];
      if (filter !== undefined) {
        safeDisconnect(filter);
      }
    }
  }

  private isContextOpen(ctx: AudioContext): boolean {
    try {
      return ctx.state !== 'closed';
    } catch {
      return false;
    }
  }

  private getPendingRecyclableDynamicFilter0(): BiquadFilterNode | null {
    return this.pendingRecyclableDynamicFilter0;
  }

  private getPendingRecyclableDynamicFilter1(): BiquadFilterNode | null {
    return this.pendingRecyclableDynamicFilter1;
  }

  private getPendingRecyclableDynamicFilter2(): BiquadFilterNode | null {
    return this.pendingRecyclableDynamicFilter2;
  }

  private getPendingRecyclableDynamicFiltersRest(): BiquadFilterNode[] | null {
    return this.pendingRecyclableDynamicFiltersRest;
  }

  private getPendingRecyclableDynamicFilterCtx(): AudioContext | null {
    return this.pendingRecyclableDynamicFilterCtx;
  }

  private isPendingRecyclableDynamicFilterCtxInvalid(): boolean {
    return this.pendingRecyclableDynamicFilterCtxInvalid;
  }

  private acquireDynamicSfxFilter(ctx: AudioContext): BiquadFilterNode {
    if (
      this.disposed ||
      ctx !== this.ctx ||
      this.currentTxIsAmbience ||
      this.staticFilterTxDepth <= 0
    ) {
      return ctx.createBiquadFilter();
    }
    if (this.dynamicSfxFilterCtx !== null && this.dynamicSfxFilterCtx !== ctx) {
      this.clearIdleDynamicSfxFilters();
      if (
        this.disposed ||
        ctx !== this.ctx ||
        this.currentTxIsAmbience ||
        this.staticFilterTxDepth <= 0
      ) {
        return ctx.createBiquadFilter();
      }
    }
    let filter: BiquadFilterNode;
    if (this.dynamicSfxFilterCtx === ctx && this.idleDynamicSfxFilters.length > 0) {
      const reused = this.idleDynamicSfxFilters.pop();
      if (reused !== undefined) {
        this.idleDynamicSfxFilterSet.delete(reused);
        filter = reused;
      } else {
        filter = ctx.createBiquadFilter();
      }
    } else {
      filter = ctx.createBiquadFilter();
    }
    if (
      this.disposed ||
      ctx !== this.ctx ||
      this.currentTxIsAmbience ||
      this.staticFilterTxDepth <= 0
    ) {
      return filter;
    }
    if (
      this.dynamicSfxFilterCtx !== null &&
      this.dynamicSfxFilterCtx !== ctx &&
      this.idleDynamicSfxFilters.length > 0
    ) {
      return filter;
    }
    this.dynamicSfxFilterCtx = ctx;
    if (!this.pendingRecyclableDynamicFilterCtxInvalid) {
      if (this.pendingRecyclableDynamicFilterCtx === null) {
        this.pendingRecyclableDynamicFilterCtx = ctx;
      } else if (this.pendingRecyclableDynamicFilterCtx !== ctx) {
        this.pendingRecyclableDynamicFilterCtxInvalid = true;
        this.pendingRecyclableDynamicFilterCtx = null;
        this.pendingRecyclableDynamicFilter0 = null;
        this.pendingRecyclableDynamicFilter1 = null;
        this.pendingRecyclableDynamicFilter2 = null;
        this.pendingRecyclableDynamicFiltersRest = null;
        return filter;
      }
      if (this.pendingRecyclableDynamicFilter0 === null) {
        this.pendingRecyclableDynamicFilter0 = filter;
      } else if (this.pendingRecyclableDynamicFilter1 === null) {
        this.pendingRecyclableDynamicFilter1 = filter;
      } else if (this.pendingRecyclableDynamicFilter2 === null) {
        this.pendingRecyclableDynamicFilter2 = filter;
      } else {
        if (this.pendingRecyclableDynamicFiltersRest === null) {
          this.pendingRecyclableDynamicFiltersRest = [];
        }
        this.pendingRecyclableDynamicFiltersRest.push(filter);
      }
    }
    return filter;
  }

  private acquireTrackedDynamicSfxFilter(
    ctx: AudioContext,
    nodes: AudioNode[],
  ): BiquadFilterNode {
    const filter = this.acquireDynamicSfxFilter(ctx);
    nodes.push(filter);
    return filter;
  }

  private tryResetDynamicFilter(filter: BiquadFilterNode): boolean {
    try {
      const freq = filter.frequency as AudioParam | undefined;
      const q = filter.Q as AudioParam | undefined;
      const gain = filter.gain as AudioParam | undefined;
      if (
        freq == null ||
        q == null ||
        gain == null ||
        typeof freq.cancelScheduledValues !== 'function' ||
        typeof q.cancelScheduledValues !== 'function' ||
        typeof gain.cancelScheduledValues !== 'function'
      ) {
        return false;
      }
      freq.cancelScheduledValues(0);
      freq.value = 350;
      q.cancelScheduledValues(0);
      q.value = 1;
      gain.cancelScheduledValues(0);
      gain.value = 0;
      const detune = filter.detune as AudioParam | undefined;
      if (detune != null) {
        if (typeof detune.cancelScheduledValues !== 'function') {
          return false;
        }
        detune.cancelScheduledValues(0);
        detune.value = 0;
      }
      filter.type = 'lowpass';
      return true;
    } catch {
      return false;
    }
  }

  private tryRecycleDynamicFilter(filter: BiquadFilterNode, voiceCtx: AudioContext): boolean {
    if (
      this.disposed ||
      this.ctx !== voiceCtx ||
      this.dynamicSfxFilterCtx !== voiceCtx ||
      !this.isContextOpen(voiceCtx) ||
      this.idleDynamicSfxFilters.length >= NightcodexAudio.MAX_IDLE_DYNAMIC_SFX_FILTERS
    ) {
      return false;
    }
    if (!this.idleDynamicSfxFilterSet.has(filter)) {
      const resetOk = this.tryResetDynamicFilter(filter);
      if (
        this.disposed ||
        this.ctx !== voiceCtx ||
        this.dynamicSfxFilterCtx !== voiceCtx ||
        !this.isContextOpen(voiceCtx)
      ) {
        return false;
      }
      if (
        resetOk &&
        this.idleDynamicSfxFilters.length < NightcodexAudio.MAX_IDLE_DYNAMIC_SFX_FILTERS &&
        !this.idleDynamicSfxFilterSet.has(filter)
      ) {
        this.idleDynamicSfxFilterSet.add(filter);
        this.idleDynamicSfxFilters.push(filter);
      }
    }
    return (
      !this.disposed &&
      this.ctx === voiceCtx &&
      this.dynamicSfxFilterCtx === voiceCtx &&
      this.idleDynamicSfxFilters.length < NightcodexAudio.MAX_IDLE_DYNAMIC_SFX_FILTERS
    );
  }

  private recordPendingStaticFilterPromotion(
    key: string,
    filter: BiquadFilterNode,
    evictedKey?: string,
    evictedFilter?: BiquadFilterNode,
  ): void {
    if (this.staticFilterTxDepth <= 0) {
      if (evictedFilter !== undefined) {
        safeDisconnect(evictedFilter);
      }
      this.staticSfxFilterOverflowHits.delete(key);
      if (evictedKey !== undefined) {
        this.recordStaticFilterOverflowHit(evictedKey, 1);
      }
      return;
    }
    if (this.pendingStaticFilterPromotions === null) {
      this.pendingStaticFilterPromotions = [];
    }
    this.pendingStaticFilterPromotions.push(
      evictedKey !== undefined && evictedFilter !== undefined
        ? { key, filter, evictedKey, evictedFilter }
        : { key, filter },
    );
  }

  private recordPendingStaticFilterSeenKey(key: string): void {
    if (this.staticFilterTxDepth <= 0) {
      this.staticSfxFilterSeenKeys.add(key);
      return;
    }
    if (this.pendingStaticFilterSeenKeys === null) {
      this.pendingStaticFilterSeenKeys = [];
    }
    this.pendingStaticFilterSeenKeys.push(key);
  }

  private recordStaticFilterOverflowHit(key: string, nextCount: number): void {
    if (this.staticSfxFilterOverflowHits.has(key)) {
      this.staticSfxFilterOverflowHits.delete(key);
    } else if (
      this.staticSfxFilterOverflowHits.size >= NightcodexAudio.MAX_STATIC_SFX_FILTER_SEEN_KEYS
    ) {
      const oldestKey = this.staticSfxFilterOverflowHits.keys().next().value;
      if (oldestKey !== undefined) {
        this.staticSfxFilterOverflowHits.delete(oldestKey);
      }
    }
    this.staticSfxFilterOverflowHits.set(key, nextCount);
  }

  private recordPendingStaticFilterOverflowKey(key: string): void {
    if (this.staticFilterTxDepth <= 0) {
      const prev = this.staticSfxFilterOverflowHits.get(key) ?? 0;
      this.recordStaticFilterOverflowHit(key, Math.min(3, prev + 1));
      return;
    }
    if (this.pendingStaticFilterOverflowKeys === null) {
      this.pendingStaticFilterOverflowKeys = [];
    }
    this.pendingStaticFilterOverflowKeys.push(key);
  }

  private borrowStaticSfxFilter(filter: BiquadFilterNode): void {
    if (this.staticFilterTxDepth <= 0) {
      return;
    }
    if (
      this.pendingBorrowedStaticFilter0 === filter ||
      this.pendingBorrowedStaticFilter1 === filter ||
      this.pendingBorrowedStaticFilter2 === filter ||
      this.pendingBorrowedStaticFilter3 === filter
    ) {
      return;
    }
    if (
      this.pendingBorrowedStaticFiltersRest !== null &&
      this.pendingBorrowedStaticFiltersRest.includes(filter)
    ) {
      return;
    }
    this.staticSfxFilterInUse.set(filter, (this.staticSfxFilterInUse.get(filter) ?? 0) + 1);
    if (this.pendingBorrowedStaticFilter0 === null) {
      this.pendingBorrowedStaticFilter0 = filter;
    } else if (this.pendingBorrowedStaticFilter1 === null) {
      this.pendingBorrowedStaticFilter1 = filter;
    } else if (this.pendingBorrowedStaticFilter2 === null) {
      this.pendingBorrowedStaticFilter2 = filter;
    } else if (this.pendingBorrowedStaticFilter3 === null) {
      this.pendingBorrowedStaticFilter3 = filter;
    } else {
      if (this.pendingBorrowedStaticFiltersRest === null) {
        this.pendingBorrowedStaticFiltersRest = [];
      }
      this.pendingBorrowedStaticFiltersRest.push(filter);
    }
  }

  private restoreStaticSfxFilterAtLruHead(evictedKey: string, evictedFilter: BiquadFilterNode): void {
    if (this.staticSfxFilters.has(evictedKey)) {
      return;
    }
    const existingEntries = Array.from(this.staticSfxFilters.entries());
    this.staticSfxFilters.clear();
    this.staticSfxFilters.set(evictedKey, evictedFilter);
    let tailKey = evictedKey;
    for (let i = 0; i < existingEntries.length; i++) {
      const pair = existingEntries[i];
      if (pair !== undefined && pair[0] !== evictedKey) {
        this.staticSfxFilters.set(pair[0], pair[1]);
        tailKey = pair[0];
      }
    }
    this.staticSfxFilterMruKey = tailKey;
  }

  private releaseStaticSfxFilter(filter: BiquadFilterNode): void {
    const prev = this.staticSfxFilterInUse.get(filter);
    if (prev === undefined) {
      return;
    }
    if (prev <= 1) {
      this.staticSfxFilterInUse.delete(filter);
    } else {
      this.staticSfxFilterInUse.set(filter, prev - 1);
    }
  }

  private findIdleLruStaticSfxFilter(): {
    readonly key: string;
    readonly filter: BiquadFilterNode;
  } | null {
    for (const [candidateKey, candidateFilter] of this.staticSfxFilters) {
      if ((this.staticSfxFilterInUse.get(candidateFilter) ?? 0) <= 0) {
        return { key: candidateKey, filter: candidateFilter };
      }
    }
    return null;
  }

  private getPendingStaticFilterPromotions(): Array<{
    readonly key: string;
    readonly filter: BiquadFilterNode;
    readonly evictedKey?: string;
    readonly evictedFilter?: BiquadFilterNode;
  }> | null {
    return this.pendingStaticFilterPromotions;
  }

  private getPendingStaticFilterSeenKeys(): string[] | null {
    return this.pendingStaticFilterSeenKeys;
  }

  private getPendingStaticFilterOverflowKeys(): string[] | null {
    return this.pendingStaticFilterOverflowKeys;
  }

  private getPendingBorrowedStaticFilter0(): BiquadFilterNode | null {
    return this.pendingBorrowedStaticFilter0;
  }

  private getPendingBorrowedStaticFilter1(): BiquadFilterNode | null {
    return this.pendingBorrowedStaticFilter1;
  }

  private getPendingBorrowedStaticFilter2(): BiquadFilterNode | null {
    return this.pendingBorrowedStaticFilter2;
  }

  private getPendingBorrowedStaticFilter3(): BiquadFilterNode | null {
    return this.pendingBorrowedStaticFilter3;
  }

  private getPendingBorrowedStaticFiltersRest(): BiquadFilterNode[] | null {
    return this.pendingBorrowedStaticFiltersRest;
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
   * Uses two-hit promotion while slots are available, and idle-safe LRU eviction (3rd hit while
   * full, evicting only the oldest unused `inUse === 0` entry) so hot keys never permanently starve
   * across multi-floor runs or mode toggles while active ringing voices are never interrupted.
   * Never caches non-`sfxGain` destinations.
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
      // Refresh LRU recency in O(1) only when not already at the MRU tail.
      if (key !== this.staticSfxFilterMruKey) {
        this.staticSfxFilters.delete(key);
        this.staticSfxFilters.set(key, cached);
        this.staticSfxFilterMruKey = key;
      }
      this.borrowStaticSfxFilter(cached);
      return cached;
    }

    if (this.staticSfxFilters.size < NightcodexAudio.MAX_STATIC_SFX_FILTERS) {
      if (this.staticSfxFilterSeenKeys.has(key)) {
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
        this.staticSfxFilterMruKey = key;
        this.recordPendingStaticFilterPromotion(key, filter);
        this.borrowStaticSfxFilter(filter);
        return filter;
      }

      const transient = this.createTransientStaticFilter(ctx, dest, type, safeFreq, safeQ, t, nodes);
      if (this.staticSfxFilterSeenKeys.size < NightcodexAudio.MAX_STATIC_SFX_FILTER_SEEN_KEYS) {
        this.recordPendingStaticFilterSeenKey(key);
      }
      return transient;
    }

    // Cache is full (size === MAX_STATIC_SFX_FILTERS): require 3 hits (prevOverflowHits >= 2)
    // before promoting via idle-safe LRU eviction so transient overflow bursts stay non-evicting
    // while genuinely hot later-floor or post-toggle keys reclaim cold idle slots cleanly.
    const prevOverflowHits = this.staticSfxFilterOverflowHits.get(key) ?? 0;
    if (prevOverflowHits >= 2) {
      const victim = this.findIdleLruStaticSfxFilter();
      if (victim !== null) {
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
        this.staticSfxFilters.delete(victim.key);
        this.staticSfxFilters.set(key, filter);
        this.staticSfxFilterMruKey = key;
        this.recordPendingStaticFilterPromotion(key, filter, victim.key, victim.filter);
        this.borrowStaticSfxFilter(filter);
        return filter;
      }
    } else {
      this.recordPendingStaticFilterOverflowKey(key);
    }

    return this.createTransientStaticFilter(ctx, dest, type, safeFreq, safeQ, t, nodes);
  }

  private createNoiseSource(
    ctx: AudioContext,
    buffer: AudioBuffer,
    durationSec: number,
  ): { readonly source: AudioBufferSourceNode; readonly offset: number } {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const bufDur = Number.isFinite(buffer.duration) ? buffer.duration : 0;
    const maxOffset = Math.max(0, bufDur - durationSec - 0.02);
    const offset = maxOffset > 0 ? this.rng() * maxOffset : 0;
    return { source, offset };
  }

  private static readonly MAX_ACTIVE_VOICES = 24;

  private trackVoice(
    sources: readonly AudioScheduledSourceNode[],
    nodes: readonly AudioNode[],
    isAmbience = false,
    startSec = 0,
  ): TrackedVoice {
    const safeStartSec = Number.isFinite(startSec) ? startSec : 0;
    const voice: TrackedVoice = {
      sources: [...sources],
      nodes: [...nodes],
      startSec: safeStartSec,
      remainingSources: sources.length,
      disposed: false,
    };

    if (voice.sources.length === 0) {
      this.cleanupVoiceNodes(voice, false);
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

    if (this.disposed) {
      this.disposeVoice(voice);
      throw new Error('NightcodexAudio disposed during voice tracking');
    }

    this.activeVoices.add(voice);
    if (isAmbience) {
      this.ambienceVoices.add(voice);
    }

    try {
      for (const source of voice.sources) {
        if (this.disposed || voice.disposed) {
          break;
        }
        let handled = false;
        source.onended = () => {
          if (handled) {
            return;
          }
          handled = true;
          safeClearOnEnded(source);
          safeDisconnect(source);
          if (voice.disposed) {
            return;
          }
          voice.remainingSources -= 1;
          if (voice.remainingSources <= 0) {
            this.cleanupVoiceNodes(voice, true);
          }
        };
        if (this.disposed || voice.disposed) {
          safeClearOnEnded(source);
          break;
        }
      }
    } catch (error) {
      this.disposeVoice(voice);
      throw error;
    }

    if (this.disposed) {
      this.disposeVoice(voice);
      throw new Error('NightcodexAudio disposed during voice tracking');
    }

    return voice;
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
    const prevOverflowKeys = this.pendingStaticFilterOverflowKeys;
    const prevBorrowed0 = this.pendingBorrowedStaticFilter0;
    const prevBorrowed1 = this.pendingBorrowedStaticFilter1;
    const prevBorrowed2 = this.pendingBorrowedStaticFilter2;
    const prevBorrowed3 = this.pendingBorrowedStaticFilter3;
    const prevBorrowedRest = this.pendingBorrowedStaticFiltersRest;
    const prevRecyclable0 = this.pendingRecyclableDynamicFilter0;
    const prevRecyclable1 = this.pendingRecyclableDynamicFilter1;
    const prevRecyclable2 = this.pendingRecyclableDynamicFilter2;
    const prevRecyclableRest = this.pendingRecyclableDynamicFiltersRest;
    const prevRecyclableCtx = this.pendingRecyclableDynamicFilterCtx;
    const prevRecyclableCtxInvalid = this.pendingRecyclableDynamicFilterCtxInvalid;
    const prevTxIsAmbience = this.currentTxIsAmbience;
    this.pendingStaticFilterPromotions = null;
    this.pendingStaticFilterSeenKeys = null;
    this.pendingStaticFilterOverflowKeys = null;
    this.pendingBorrowedStaticFilter0 = null;
    this.pendingBorrowedStaticFilter1 = null;
    this.pendingBorrowedStaticFilter2 = null;
    this.pendingBorrowedStaticFilter3 = null;
    this.pendingBorrowedStaticFiltersRest = null;
    this.pendingRecyclableDynamicFilter0 = null;
    this.pendingRecyclableDynamicFilter1 = null;
    this.pendingRecyclableDynamicFilter2 = null;
    this.pendingRecyclableDynamicFiltersRest = null;
    this.pendingRecyclableDynamicFilterCtx = null;
    this.pendingRecyclableDynamicFilterCtxInvalid = false;
    this.currentTxIsAmbience = isAmbience;
    this.staticFilterTxDepth += 1;
    try {
      build(sources, nodes);
      if (this.disposed) {
        throw new Error('NightcodexAudio disposed during voice construction');
      }
      const voice = this.trackVoice(sources, nodes, isAmbience, startSec);
      const borrowed0 = this.getPendingBorrowedStaticFilter0();
      const borrowed1 = this.getPendingBorrowedStaticFilter1();
      const borrowed2 = this.getPendingBorrowedStaticFilter2();
      const borrowed3 = this.getPendingBorrowedStaticFilter3();
      const borrowedRest = this.getPendingBorrowedStaticFiltersRest();
      const recyclable0 = this.getPendingRecyclableDynamicFilter0();
      const recyclable1 = this.getPendingRecyclableDynamicFilter1();
      const recyclable2 = this.getPendingRecyclableDynamicFilter2();
      const recyclableRest = this.getPendingRecyclableDynamicFiltersRest();
      const recyclableCtx = this.getPendingRecyclableDynamicFilterCtx();
      const recyclableCtxInvalid = this.isPendingRecyclableDynamicFilterCtxInvalid();
      this.pendingBorrowedStaticFilter0 = null;
      this.pendingBorrowedStaticFilter1 = null;
      this.pendingBorrowedStaticFilter2 = null;
      this.pendingBorrowedStaticFilter3 = null;
      this.pendingBorrowedStaticFiltersRest = null;
      this.pendingRecyclableDynamicFilter0 = null;
      this.pendingRecyclableDynamicFilter1 = null;
      this.pendingRecyclableDynamicFilter2 = null;
      this.pendingRecyclableDynamicFiltersRest = null;
      this.pendingRecyclableDynamicFilterCtx = null;
      this.pendingRecyclableDynamicFilterCtxInvalid = false;
      if (voice.disposed) {
        if (borrowed0 !== null) {
          this.releaseStaticSfxFilter(borrowed0);
        }
        if (borrowed1 !== null) {
          this.releaseStaticSfxFilter(borrowed1);
        }
        if (borrowed2 !== null) {
          this.releaseStaticSfxFilter(borrowed2);
        }
        if (borrowed3 !== null) {
          this.releaseStaticSfxFilter(borrowed3);
        }
        if (borrowedRest !== null) {
          for (let i = 0; i < borrowedRest.length; i++) {
            const f = borrowedRest[i];
            if (f !== undefined) {
              this.releaseStaticSfxFilter(f);
            }
          }
        }
      } else {
        if (borrowed0 !== null) {
          voice.borrowedStaticFilter0 = borrowed0;
        }
        if (borrowed1 !== null) {
          voice.borrowedStaticFilter1 = borrowed1;
        }
        if (borrowed2 !== null) {
          voice.borrowedStaticFilter2 = borrowed2;
        }
        if (borrowed3 !== null) {
          voice.borrowedStaticFilter3 = borrowed3;
        }
        if (borrowedRest !== null) {
          voice.borrowedStaticFiltersRest = borrowedRest;
        }
        if (
          !this.disposed &&
          !isAmbience &&
          !recyclableCtxInvalid &&
          recyclableCtx !== null &&
          recyclableCtx === this.ctx &&
          (recyclable0 !== null ||
            recyclable1 !== null ||
            recyclable2 !== null ||
            recyclableRest !== null)
        ) {
          if (recyclable0 !== null) {
            voice.recyclableDynamicFilter0 = recyclable0;
          }
          if (recyclable1 !== null) {
            voice.recyclableDynamicFilter1 = recyclable1;
          }
          if (recyclable2 !== null) {
            voice.recyclableDynamicFilter2 = recyclable2;
          }
          if (recyclableRest !== null) {
            voice.recyclableDynamicFiltersRest = recyclableRest;
          }
          voice.ctx = recyclableCtx;
        }
      }
      const promotions = this.getPendingStaticFilterPromotions();
      if (promotions !== null) {
        for (let i = 0; i < promotions.length; i++) {
          const entry = promotions[i];
          if (entry === undefined) {
            continue;
          }
          if (entry.evictedFilter !== undefined) {
            safeDisconnect(entry.evictedFilter);
          }
          if (!this.disposed) {
            this.staticSfxFilterOverflowHits.delete(entry.key);
            if (entry.evictedKey !== undefined) {
              this.recordStaticFilterOverflowHit(entry.evictedKey, 1);
            }
          }
        }
      }
      const seenKeys = this.getPendingStaticFilterSeenKeys();
      if (!this.disposed && seenKeys !== null) {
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
      const overflowKeys = this.getPendingStaticFilterOverflowKeys();
      if (!this.disposed && overflowKeys !== null) {
        for (let i = 0; i < overflowKeys.length; i++) {
          const key = overflowKeys[i];
          if (key !== undefined && !this.staticSfxFilters.has(key)) {
            const prev = this.staticSfxFilterOverflowHits.get(key) ?? 0;
            this.recordStaticFilterOverflowHit(key, Math.min(3, prev + 1));
          }
        }
      }
      return voice;
    } catch (error) {
      const borrowed0 = this.getPendingBorrowedStaticFilter0();
      const borrowed1 = this.getPendingBorrowedStaticFilter1();
      const borrowed2 = this.getPendingBorrowedStaticFilter2();
      const borrowed3 = this.getPendingBorrowedStaticFilter3();
      const borrowedRest = this.getPendingBorrowedStaticFiltersRest();
      this.pendingBorrowedStaticFilter0 = null;
      this.pendingBorrowedStaticFilter1 = null;
      this.pendingBorrowedStaticFilter2 = null;
      this.pendingBorrowedStaticFilter3 = null;
      this.pendingBorrowedStaticFiltersRest = null;
      this.pendingRecyclableDynamicFilter0 = null;
      this.pendingRecyclableDynamicFilter1 = null;
      this.pendingRecyclableDynamicFilter2 = null;
      this.pendingRecyclableDynamicFiltersRest = null;
      this.pendingRecyclableDynamicFilterCtx = null;
      this.pendingRecyclableDynamicFilterCtxInvalid = false;
      if (borrowed0 !== null) {
        this.releaseStaticSfxFilter(borrowed0);
      }
      if (borrowed1 !== null) {
        this.releaseStaticSfxFilter(borrowed1);
      }
      if (borrowed2 !== null) {
        this.releaseStaticSfxFilter(borrowed2);
      }
      if (borrowed3 !== null) {
        this.releaseStaticSfxFilter(borrowed3);
      }
      if (borrowedRest !== null) {
        for (let i = 0; i < borrowedRest.length; i++) {
          const f = borrowedRest[i];
          if (f !== undefined) {
            this.releaseStaticSfxFilter(f);
          }
        }
      }
      const promotions = this.getPendingStaticFilterPromotions();
      if (promotions !== null) {
        for (let i = promotions.length - 1; i >= 0; i--) {
          const entry = promotions[i];
          if (entry === undefined) {
            continue;
          }
          if (this.staticSfxFilters.get(entry.key) === entry.filter) {
            if ((this.staticSfxFilterInUse.get(entry.filter) ?? 0) > 0) {
              // A committed nested voice is actively routing through entry.filter: keep it live
              // and finalize the deferred eviction disconnect instead of silencing the inner voice.
              if (entry.evictedFilter !== undefined) {
                safeDisconnect(entry.evictedFilter);
              }
              if (!this.disposed) {
                this.staticSfxFilterOverflowHits.delete(entry.key);
                if (entry.evictedKey !== undefined) {
                  this.recordStaticFilterOverflowHit(entry.evictedKey, 1);
                }
              }
            } else {
              this.staticSfxFilters.delete(entry.key);
              if (this.staticSfxFilterMruKey === entry.key) {
                this.staticSfxFilterMruKey = null;
              }
              safeDisconnect(entry.filter);
              if (entry.evictedKey !== undefined && entry.evictedFilter !== undefined) {
                if (
                  !this.disposed &&
                  !this.staticSfxFilters.has(entry.evictedKey) &&
                  this.staticSfxFilters.size < NightcodexAudio.MAX_STATIC_SFX_FILTERS
                ) {
                  this.restoreStaticSfxFilterAtLruHead(entry.evictedKey, entry.evictedFilter);
                } else if (this.staticSfxFilters.get(entry.evictedKey) !== entry.evictedFilter) {
                  safeDisconnect(entry.evictedFilter);
                }
              }
            }
          } else if (
            entry.evictedFilter !== undefined &&
            (entry.evictedKey === undefined ||
              this.staticSfxFilters.get(entry.evictedKey) !== entry.evictedFilter)
          ) {
            safeDisconnect(entry.evictedFilter);
          }
        }
      }
      for (const source of sources) {
        safeClearOnEnded(source);
        safeStop(source);
        safeDisconnect(source);
      }
      for (const node of nodes) {
        safeDisconnect(node);
      }
      throw error;
    } finally {
      this.staticFilterTxDepth -= 1;
      this.pendingStaticFilterPromotions = prevPromotions;
      this.pendingStaticFilterSeenKeys = prevSeenKeys;
      this.pendingStaticFilterOverflowKeys = prevOverflowKeys;
      this.pendingBorrowedStaticFilter0 = prevBorrowed0;
      this.pendingBorrowedStaticFilter1 = prevBorrowed1;
      this.pendingBorrowedStaticFilter2 = prevBorrowed2;
      this.pendingBorrowedStaticFilter3 = prevBorrowed3;
      this.pendingBorrowedStaticFiltersRest = prevBorrowedRest;
      this.pendingRecyclableDynamicFilter0 = prevRecyclable0;
      this.pendingRecyclableDynamicFilter1 = prevRecyclable1;
      this.pendingRecyclableDynamicFilter2 = prevRecyclable2;
      this.pendingRecyclableDynamicFiltersRest = prevRecyclableRest;
      this.pendingRecyclableDynamicFilterCtx = prevRecyclableCtx;
      this.pendingRecyclableDynamicFilterCtxInvalid = prevRecyclableCtxInvalid;
      this.currentTxIsAmbience = prevTxIsAmbience;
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
      if (entry !== undefined) {
        if (!entry.voice.disposed) {
          try {
            this.disposeVoice(entry.voice);
          } catch {
            // Non-fatal: still reclaim remaining secret-reveal voices.
          }
        }
        this.activeVoices.delete(entry.voice);
      }
    }
  }

  private cleanupVoiceNodes(voice: TrackedVoice, naturalEnded = false): void {
    if (voice.disposed) {
      return;
    }
    voice.disposed = true;
    const wasAmbience = this.ambienceVoices.has(voice);
    this.activeVoices.delete(voice);
    this.ambienceVoices.delete(voice);
    this.removeSecretRevealEntry(voice);
    const rec0 = voice.recyclableDynamicFilter0;
    const rec1 = voice.recyclableDynamicFilter1;
    const rec2 = voice.recyclableDynamicFilter2;
    const recRest = voice.recyclableDynamicFiltersRest;
    const voiceCtx = voice.ctx;
    voice.recyclableDynamicFilter0 = undefined;
    voice.recyclableDynamicFilter1 = undefined;
    voice.recyclableDynamicFilter2 = undefined;
    voice.recyclableDynamicFiltersRest = undefined;
    voice.ctx = undefined;
    for (const source of voice.sources) {
      safeClearOnEnded(source);
      safeDisconnect(source);
    }
    let rec0Seen = false;
    let rec0Clean = false;
    let rec1Seen = false;
    let rec1Clean = false;
    let rec2Seen = false;
    let rec2Clean = false;
    let recRestSeen: Set<BiquadFilterNode> | null = null;
    let recRestClean: Set<BiquadFilterNode> | null = null;
    const hasRecRest = recRest !== undefined && recRest.length > 0;
    for (const node of voice.nodes) {
      const ok = tryDisconnect(node);
      if (rec0 !== undefined && node === rec0) {
        rec0Seen = true;
        rec0Clean = ok;
      } else if (rec1 !== undefined && node === rec1) {
        rec1Seen = true;
        rec1Clean = ok;
      } else if (rec2 !== undefined && node === rec2) {
        rec2Seen = true;
        rec2Clean = ok;
      } else if (hasRecRest) {
        for (let i = 0; i < recRest.length; i++) {
          if (recRest[i] === node) {
            if (recRestSeen === null) {
              recRestSeen = new Set<BiquadFilterNode>();
            }
            recRestSeen.add(node as BiquadFilterNode);
            if (ok) {
              if (recRestClean === null) {
                recRestClean = new Set<BiquadFilterNode>();
              }
              recRestClean.add(node as BiquadFilterNode);
            }
            break;
          }
        }
      }
    }
    if (rec0 !== undefined && !rec0Seen) {
      safeDisconnect(rec0);
    }
    if (rec1 !== undefined && !rec1Seen) {
      safeDisconnect(rec1);
    }
    if (rec2 !== undefined && !rec2Seen) {
      safeDisconnect(rec2);
    }
    if (hasRecRest) {
      for (let i = 0; i < recRest.length; i++) {
        const f = recRest[i];
        if (f !== undefined && (recRestSeen === null || !recRestSeen.has(f))) {
          safeDisconnect(f);
        }
      }
    }
    if (voice.borrowedStaticFilter0 !== undefined) {
      this.releaseStaticSfxFilter(voice.borrowedStaticFilter0);
      voice.borrowedStaticFilter0 = undefined;
    }
    if (voice.borrowedStaticFilter1 !== undefined) {
      this.releaseStaticSfxFilter(voice.borrowedStaticFilter1);
      voice.borrowedStaticFilter1 = undefined;
    }
    if (voice.borrowedStaticFilter2 !== undefined) {
      this.releaseStaticSfxFilter(voice.borrowedStaticFilter2);
      voice.borrowedStaticFilter2 = undefined;
    }
    if (voice.borrowedStaticFilter3 !== undefined) {
      this.releaseStaticSfxFilter(voice.borrowedStaticFilter3);
      voice.borrowedStaticFilter3 = undefined;
    }
    if (voice.borrowedStaticFiltersRest !== undefined) {
      for (let i = 0; i < voice.borrowedStaticFiltersRest.length; i++) {
        const f = voice.borrowedStaticFiltersRest[i];
        if (f !== undefined) {
          this.releaseStaticSfxFilter(f);
        }
      }
      voice.borrowedStaticFiltersRest = undefined;
    }
    if (
      naturalEnded &&
      !this.disposed &&
      !wasAmbience &&
      (rec0Clean || rec1Clean || rec2Clean || (recRestClean !== null && recRestClean.size > 0)) &&
      this.ctx !== null &&
      voiceCtx === this.ctx &&
      this.isContextOpen(voiceCtx)
    ) {
      if (this.dynamicSfxFilterCtx !== null && this.dynamicSfxFilterCtx !== voiceCtx) {
        this.clearIdleDynamicSfxFilters();
        if (
          this.disposed ||
          this.ctx !== voiceCtx ||
          !this.isContextOpen(voiceCtx) ||
          (this.dynamicSfxFilterCtx !== null && this.dynamicSfxFilterCtx !== voiceCtx)
        ) {
          return;
        }
      }
      this.dynamicSfxFilterCtx = voiceCtx;
      let hasRoom = true;
      if (hasRoom && rec0Clean && rec0 !== undefined) {
        hasRoom = this.tryRecycleDynamicFilter(rec0, voiceCtx);
      }
      if (hasRoom && rec1Clean && rec1 !== undefined) {
        hasRoom = this.tryRecycleDynamicFilter(rec1, voiceCtx);
      }
      if (hasRoom && rec2Clean && rec2 !== undefined) {
        hasRoom = this.tryRecycleDynamicFilter(rec2, voiceCtx);
      }
      if (hasRoom && recRest !== undefined && recRestClean !== null && recRestClean.size > 0) {
        for (let i = 0; i < recRest.length; i++) {
          const filter = recRest[i];
          if (
            filter !== undefined &&
            recRestClean.has(filter) &&
            !this.tryRecycleDynamicFilter(filter, voiceCtx)
          ) {
            break;
          }
        }
      }
    }
  }

  private disposeVoice(voice: TrackedVoice): void {
    if (voice.disposed) {
      return;
    }
    for (const source of voice.sources) {
      safeClearOnEnded(source);
      safeStop(source);
    }
    this.cleanupVoiceNodes(voice, false);
  }

  // =========================================================================
  // Procedural Synthesis Recipes (`docs/ART.md` §8.3 — All 14 Cues)
  // =========================================================================

  /** 1. `footstep`: whisper-quiet floor-differentiated step (1F flagstone BP 420–680Hz Q=2.2; 2F–5F material profiles), peak < 0.032 */
  private playFootstep(
    ctx: AudioContext,
    dest: GainNode,
    t: number,
    reducedStimulus = false,
    floorTheme: AmbienceFloorTheme = 'standard_lantern',
  ): void {
    const pitch = this.nextPitchJitter();
    const effectiveGainScale = reducedStimulus ? CALM_COMBAT_GAIN_SCALE : 1.0;
    const profile =
      floorTheme !== 'standard_lantern' &&
      Object.prototype.hasOwnProperty.call(FOOTSTEP_FLOOR_PROFILES, floorTheme)
        ? FOOTSTEP_FLOOR_PROFILES[floorTheme]
        : undefined;

    if (profile === undefined) {
      this.runTrackedVoice((sources, nodes) => {
        if (this.whiteNoiseBuffer !== null) {
          const { source, offset } = this.createNoiseSource(ctx, this.whiteNoiseBuffer, 0.04);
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
        const footStartHz = clampFilterHz(ctx, 110 * pitch);
        const footEndHz = clampFilterHz(ctx, 65 * pitch);
        osc.frequency.value = footStartHz;
        setParamValue(osc.frequency, footStartHz, t);
        expRampParam(osc.frequency, footEndHz, t + 0.025);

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
      return;
    }

    this.runTrackedVoice((sources, nodes) => {
      if (this.whiteNoiseBuffer !== null) {
        const { source, offset } = this.createNoiseSource(
          ctx,
          this.whiteNoiseBuffer,
          profile.noiseDurationSec,
        );
        sources.push(source);
        const bp = this.getOrCreateStaticSfxFilter(
          ctx,
          dest,
          'bandpass',
          profile.bpHz,
          profile.bpQ,
          t,
          nodes,
        );

        const noiseGain = ctx.createGain();
        nodes.push(noiseGain);
        noiseGain.gain.value = MIN_EXP_GAIN;
        setParamValue(noiseGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(
          noiseGain.gain,
          profile.noisePeak * effectiveGainScale,
          t + profile.noiseAttackSec,
        );
        expRampParam(noiseGain.gain, MIN_EXP_GAIN, t + profile.noiseDecaySec);

        source.connect(noiseGain);
        noiseGain.connect(bp);
        source.start(t, offset, profile.noiseDurationSec);
      }

      const osc = ctx.createOscillator();
      sources.push(osc);
      osc.type = 'sine';
      const footStartHz = clampFilterHz(ctx, profile.thudStartHz * pitch);
      const footEndHz = clampFilterHz(ctx, profile.thudEndHz * pitch);
      osc.frequency.value = footStartHz;
      setParamValue(osc.frequency, footStartHz, t);
      expRampParam(osc.frequency, footEndHz, t + profile.thudSweepSec);

      const oscGain = ctx.createGain();
      nodes.push(oscGain);
      oscGain.gain.value = MIN_EXP_GAIN;
      setParamValue(oscGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(oscGain.gain, profile.thudPeak * effectiveGainScale, t + 0.003);
      expRampParam(oscGain.gain, MIN_EXP_GAIN, t + profile.thudDecaySec);

      osc.connect(oscGain);
      oscGain.connect(dest);
      osc.start(t);
      osc.stop(t + profile.thudStopSec);

      if (
        !reducedStimulus &&
        profile.chimeHz !== undefined &&
        profile.chimePeak !== undefined &&
        profile.chimeAttackSec !== undefined &&
        profile.chimeDecaySec !== undefined &&
        profile.chimeStopSec !== undefined
      ) {
        const chimeOsc = ctx.createOscillator();
        sources.push(chimeOsc);
        chimeOsc.type = 'sine';
        const chimeFreq = clampFilterHz(ctx, profile.chimeHz * pitch);
        chimeOsc.frequency.value = chimeFreq;
        setParamValue(chimeOsc.frequency, chimeFreq, t);

        const chimeGain = ctx.createGain();
        nodes.push(chimeGain);
        chimeGain.gain.value = MIN_EXP_GAIN;
        setParamValue(chimeGain.gain, MIN_EXP_GAIN, t);
        linearRampParam(
          chimeGain.gain,
          profile.chimePeak * effectiveGainScale,
          t + profile.chimeAttackSec,
        );
        expRampParam(chimeGain.gain, MIN_EXP_GAIN, t + profile.chimeDecaySec);

        chimeOsc.connect(chimeGain);
        chimeGain.connect(dest);
        chimeOsc.start(t);
        chimeOsc.stop(t + profile.chimeStopSec);
      }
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
      const firstHz = clampFilterHz(ctx, PENTATONIC_D_HZ.D4 * pitch);
      firstOsc.frequency.value = firstHz;
      setParamValue(firstOsc.frequency, firstHz, t);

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
        const secondHz = clampFilterHz(ctx, PENTATONIC_D_HZ.A4 * pitch);
        secondOsc.frequency.value = secondHz;
        setParamValue(secondOsc.frequency, secondHz, t2);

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
        const { source, offset } = this.createNoiseSource(
          ctx,
          this.whiteNoiseBuffer,
          clickDurationSec,
        );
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
    const drumStartHz = clampFilterHz(ctx, 160 * detuneRatio);
    const drumEndHz = clampFilterHz(ctx, 48 * detuneRatio);
    drum.frequency.value = drumStartHz;
    setParamValue(drum.frequency, drumStartHz, t);
    expRampParam(drum.frequency, drumEndHz, t + 0.125);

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
      const { source, offset } = this.createNoiseSource(ctx, this.pinkNoiseBuffer, 0.135);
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
      const fundHz = clampFilterHz(ctx, PENTATONIC_D_HZ.A4 * detuneRatio);
      fundamental.frequency.value = fundHz;
      setParamValue(fundamental.frequency, fundHz, t);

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
      const overHz = clampFilterHz(ctx, 1214.4 * detuneRatio); // 440.00 * 2.76
      overtone.frequency.value = overHz;
      setParamValue(overtone.frequency, overHz, t);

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
        const { source, offset } = this.createNoiseSource(ctx, this.whiteNoiseBuffer, 0.1);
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

      const chimes: readonly number[] = [
        PENTATONIC_D_HZ.D5,
        PENTATONIC_D_HZ.C5,
        PENTATONIC_D_HZ.A4,
      ];

      for (let i = 0; i < chimes.length; i++) {
        const freq = chimes[i];
        if (freq === undefined) {
          continue;
        }
        const ti = t + i * 0.028;

        const fund = ctx.createOscillator();
        sources.push(fund);
        fund.type = 'sine';
        const fundHz = clampFilterHz(ctx, freq * detuneRatio);
        fund.frequency.value = fundHz;
        setParamValue(fund.frequency, fundHz, ti);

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
          const harmHz = clampFilterHz(ctx, freq * 2 * detuneRatio);
          harm.frequency.value = harmHz;
          setParamValue(harm.frequency, harmHz, ti);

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
      const lp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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

      const steps: readonly { readonly freq: number; readonly offset: number; readonly peak: number; readonly decay: number }[] = [
        { freq: PENTATONIC_D_HZ.G3, offset: 0, peak: 0.042, decay: 0.11 },
        { freq: PENTATONIC_D_HZ.D3, offset: 0.055, peak: 0.05, decay: 0.15 },
      ];

      for (const step of steps) {
        const ti = t + step.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        const stepFreq = clampFilterHz(ctx, step.freq * detuneRatio);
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
        clanKey === 'clan-corrode' || clanKey === 'status-corrode'
          ? reducedStimulus
            ? 0.85
            : 1.1
          : clanKey === 'clan-echo'
            ? reducedStimulus
              ? 0.78
              : 0.9
            : clanKey === 'status-echo'
              ? reducedStimulus
                ? 0.8
                : 1.0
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
      } else if (
        clanKey === 'status-echo' ||
        clanKey === 'status-corrode' ||
        clanKey === 'status-charge-lock'
      ) {
        lp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
        lp.type = 'lowpass';
        lp.Q.value = lpQ;
        lp.connect(dest);
      } else {
        lp = ctx.createBiquadFilter();
        nodes.push(lp);
        lp.type = 'lowpass';
        lp.Q.value = lpQ;
        lp.connect(dest);
      }

      const attachFilteredNoise = (
        buffer: AudioBuffer | null,
        bpFreqHz: number,
        q: number,
        durSec: number,
        peak: number,
      ): void => {
        if (buffer === null) return;
        const rawPlayDur = durSec + 0.01;
        const bufDur =
          Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : rawPlayDur;
        const playDur = Math.min(rawPlayDur, bufDur);
        const { source, offset } = this.createNoiseSource(ctx, buffer, playDur);
        sources.push(source);
        const bp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
      };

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
          const primaryFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.A4 * detuneRatio);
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
          const echoFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D5 * detuneRatio);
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
            const { source, offset } = this.createNoiseSource(ctx, shimmerBuf, shimmerDur);
            sources.push(source);

            const shimmerBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
          attachFilteredNoise(this.whiteNoiseBuffer ?? this.pinkNoiseBuffer, 1150, 1.8, 0.028, 0.044);

          const osc = ctx.createOscillator();
          sources.push(osc);
          const gain = ctx.createGain();
          nodes.push(gain);
          osc.type = 'triangle';
          const emberStartFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.F3 * detuneRatio);
          const emberEndFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D3 * detuneRatio);
          osc.frequency.value = emberStartFreq;
          setParamValue(osc.frequency, emberStartFreq, t);
          expRampParam(osc.frequency, emberEndFreq, t + 0.11);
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

          attachFilteredNoise(this.pinkNoiseBuffer ?? this.whiteNoiseBuffer, 880, 1.6, 0.048, 0.042);

          const tDrop = t + 0.014;
          const osc = ctx.createOscillator();
          sources.push(osc);
          const gain = ctx.createGain();
          nodes.push(gain);
          osc.type = 'triangle';
          const corrodeStartFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.G3 * detuneRatio);
          const corrodeEndFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D3 * detuneRatio);
          osc.frequency.value = corrodeStartFreq;
          setParamValue(osc.frequency, corrodeStartFreq, tDrop);
          expRampParam(osc.frequency, corrodeEndFreq, tDrop + 0.12);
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
          attachFilteredNoise(this.whiteNoiseBuffer ?? this.pinkNoiseBuffer, 980, 2.0, 0.018, 0.036);

          const thock = ctx.createOscillator();
          sources.push(thock);
          const tGain = ctx.createGain();
          nodes.push(tGain);
          thock.type = 'triangle';
          const thockFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D3 * detuneRatio);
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
          const overtoneFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.A3 * detuneRatio);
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
        case 'status-echo': {
          // Light bronze-overtone resonance mark (`鸣 +N`): D5 -> A4 gentle chime + optional D6 shimmer.
          // Static parallel peak sum: 0.046 + 0.026 + 0.011 = 0.083 <= 0.095.
          const baseLpFreq = Math.min(STATUS_ECHO_MAX_LP_HZ, STATUS_ECHO_BASE_LP_HZ * elMul);
          const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
          const lpTailFreq = clampFilterHz(ctx, lpFreq * 0.62);
          lp.frequency.value = lpFreq;
          setParamValue(lp.frequency, lpFreq, t);
          setParamValue(lp.frequency, lpFreq, t + 0.028);
          expRampParam(lp.frequency, lpTailFreq, t + 0.145);

          const mark = ctx.createOscillator();
          sources.push(mark);
          const mGain = ctx.createGain();
          nodes.push(mGain);
          mark.type = 'sine';
          const markFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D5 * detuneRatio);
          mark.frequency.value = markFreq;
          setParamValue(mark.frequency, markFreq, t);
          mGain.gain.value = MIN_EXP_GAIN;
          setParamValue(mGain.gain, MIN_EXP_GAIN, t);
          linearRampParam(
            mGain.gain,
            Math.max(MIN_EXP_GAIN, 0.046 * effectiveGainScale),
            t + 0.003,
          );
          expRampParam(mGain.gain, MIN_EXP_GAIN, t + 0.095);
          mark.connect(mGain);
          mGain.connect(lp);
          mark.start(t);
          mark.stop(t + 0.105);

          const tTail = t + 0.028;
          const tailOsc = ctx.createOscillator();
          sources.push(tailOsc);
          const tailGain = ctx.createGain();
          nodes.push(tailGain);
          tailOsc.type = 'sine';
          const tailFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.A4 * detuneRatio);
          tailOsc.frequency.value = tailFreq;
          setParamValue(tailOsc.frequency, tailFreq, tTail);
          tailGain.gain.value = MIN_EXP_GAIN;
          setParamValue(tailGain.gain, MIN_EXP_GAIN, tTail);
          linearRampParam(
            tailGain.gain,
            Math.max(MIN_EXP_GAIN, 0.026 * effectiveGainScale),
            tTail + 0.004,
          );
          expRampParam(tailGain.gain, MIN_EXP_GAIN, tTail + 0.11);
          tailOsc.connect(tailGain);
          tailGain.connect(lp);
          tailOsc.start(tTail);
          tailOsc.stop(tTail + 0.12);

          const shimmerBuf = this.whiteNoiseBuffer ?? this.pinkNoiseBuffer;
          if (!reducedStimulus && shimmerBuf !== null) {
            const bufDur =
              Number.isFinite(shimmerBuf.duration) && shimmerBuf.duration > 0
                ? shimmerBuf.duration
                : 0.075;
            const shimmerDur = Math.min(0.075, bufDur);
            const tShimmer = t + 0.024;
            const { source, offset } = this.createNoiseSource(ctx, shimmerBuf, shimmerDur);
            sources.push(source);

            const shimmerBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
            const shimmerGain = ctx.createGain();
            nodes.push(shimmerGain);

            shimmerBp.type = 'bandpass';
            shimmerBp.Q.value = 7;
            const shimmerBpHz = clampFilterHz(
              ctx,
              UNLOCK_CHIME_D6_HZ * detuneRatio * elMul * filterCalmMul,
            );
            shimmerBp.frequency.value = shimmerBpHz;
            setParamValue(shimmerBp.frequency, shimmerBpHz, tShimmer);

            const shimmerAttackSec = Math.min(0.006, shimmerDur * 0.25);
            const shimmerReleaseSec = Math.max(shimmerAttackSec + 0.01, shimmerDur - 0.006);
            shimmerGain.gain.value = MIN_EXP_GAIN;
            setParamValue(shimmerGain.gain, MIN_EXP_GAIN, tShimmer);
            linearRampParam(
              shimmerGain.gain,
              Math.max(MIN_EXP_GAIN, 0.011 * effectiveGainScale),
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
        case 'status-corrode': {
          // Damp acid-stain brush (`蚀 +N`): pink-noise 760Hz BP + F3 -> D3 damp triangle seep.
          // Static parallel peak sum: 0.032 + 0.044 = 0.076 <= 0.095.
          const baseLpFreq = Math.min(STATUS_CORRODE_MAX_LP_HZ, STATUS_CORRODE_BASE_LP_HZ * elMul);
          const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
          lp.frequency.value = lpFreq;
          setParamValue(lp.frequency, lpFreq, t);

          attachFilteredNoise(this.pinkNoiseBuffer ?? this.whiteNoiseBuffer, 760, 1.9, 0.038, 0.032);

          const tSeep = t + 0.008;
          const osc = ctx.createOscillator();
          sources.push(osc);
          const gain = ctx.createGain();
          nodes.push(gain);
          osc.type = 'triangle';
          const startFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.F3 * detuneRatio);
          const endFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D3 * detuneRatio);
          osc.frequency.value = startFreq;
          setParamValue(osc.frequency, startFreq, tSeep);
          expRampParam(osc.frequency, endFreq, tSeep + 0.095);
          gain.gain.value = MIN_EXP_GAIN;
          setParamValue(gain.gain, MIN_EXP_GAIN, tSeep);
          linearRampParam(
            gain.gain,
            Math.max(MIN_EXP_GAIN, 0.044 * effectiveGainScale),
            tSeep + 0.004,
          );
          expRampParam(gain.gain, MIN_EXP_GAIN, tSeep + 0.105);
          osc.connect(gain);
          gain.connect(lp);
          osc.start(tSeep);
          osc.stop(tSeep + 0.115);
          break;
        }
        case 'status-charge-lock': {
          // Heavy bronze deadbolt latch (`封能 +N`): 520Hz dry click + D3 triangle + A2 sine lock-down.
          // Static parallel peak sum: 0.020 + 0.044 + 0.030 = 0.094 <= 0.095.
          const baseLpFreq = Math.min(
            STATUS_CHARGE_LOCK_MAX_LP_HZ,
            STATUS_CHARGE_LOCK_BASE_LP_HZ * elMul,
          );
          const lpFreq = clampFilterHz(ctx, baseLpFreq * filterCalmMul);
          lp.frequency.value = lpFreq;
          setParamValue(lp.frequency, lpFreq, t);

          attachFilteredNoise(this.whiteNoiseBuffer ?? this.pinkNoiseBuffer, 520, 2.2, 0.018, 0.02);

          const latch = ctx.createOscillator();
          sources.push(latch);
          const lGain = ctx.createGain();
          nodes.push(lGain);
          latch.type = 'triangle';
          const latchFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D3 * detuneRatio);
          latch.frequency.value = latchFreq;
          setParamValue(latch.frequency, latchFreq, t);
          lGain.gain.value = MIN_EXP_GAIN;
          setParamValue(lGain.gain, MIN_EXP_GAIN, t);
          linearRampParam(
            lGain.gain,
            Math.max(MIN_EXP_GAIN, 0.044 * effectiveGainScale),
            t + 0.003,
          );
          expRampParam(lGain.gain, MIN_EXP_GAIN, t + 0.095);
          latch.connect(lGain);
          lGain.connect(lp);
          latch.start(t);
          latch.stop(t + 0.105);

          const tBolt = t + 0.018;
          const bolt = ctx.createOscillator();
          sources.push(bolt);
          const bGain = ctx.createGain();
          nodes.push(bGain);
          bolt.type = 'sine';
          const boltFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.A2 * detuneRatio);
          bolt.frequency.value = boltFreq;
          setParamValue(bolt.frequency, boltFreq, tBolt);
          bGain.gain.value = MIN_EXP_GAIN;
          setParamValue(bGain.gain, MIN_EXP_GAIN, tBolt);
          linearRampParam(
            bGain.gain,
            Math.max(MIN_EXP_GAIN, 0.03 * effectiveGainScale),
            tBolt + 0.004,
          );
          expRampParam(bGain.gain, MIN_EXP_GAIN, tBolt + 0.11);
          bolt.connect(bGain);
          bGain.connect(lp);
          bolt.start(tBolt);
          bolt.stop(tBolt + 0.12);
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
      const healLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
        const { source, offset } = this.createNoiseSource(ctx, shimmerBuf, shimmerDur);
        sources.push(source);

        const shimmerBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
        const shimmerGain = ctx.createGain();
        nodes.push(shimmerGain);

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
      const notes: readonly {
        readonly freq: number;
        readonly offset: number;
        readonly attackSec: number;
        readonly decaySec: number;
        readonly peak: number;
      }[] = [
        { freq: PENTATONIC_D_HZ.F4, offset: 0, attackSec: 0.012, decaySec: 0.36, peak: 0.04 },
        { freq: PENTATONIC_D_HZ.A4, offset: 0.055, attackSec: 0.014, decaySec: 0.41, peak: 0.046 },
      ];

      for (let i = 0; i < notes.length; i++) {
        const note = notes[i];
        if (note === undefined) {
          continue;
        }
        const ti = t + note.offset;

        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        const noteFreq = clampFilterHz(ctx, note.freq * detuneRatio);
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
    const filterCalmMul = reducedStimulus ? CALM_COMBAT_FILTER_SCALE : 1.0;

    this.runTrackedVoice((sources, nodes) => {
      // Stage 1a: quick restrained bandpass cloth/air whoosh (t + 0ms, ~75ms envelope)
      if (this.pinkNoiseBuffer !== null) {
        const { source, offset } = this.createNoiseSource(ctx, this.pinkNoiseBuffer, 0.08);
        sources.push(source);
        const bp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
        bp.type = 'bandpass';
        bp.Q.value = reducedStimulus ? 1.6 : 2.2;
        const sweepStartHz = clampFilterHz(ctx, Math.round(320 * filterBias * filterCalmMul));
        const sweepEndHz = clampFilterHz(ctx, Math.round(980 * filterBias * filterCalmMul));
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
      const rawSlideStartHz = PENTATONIC_D_HZ.G4 * detuneRatio;
      const slideStartHz = clampFilterHz(ctx, rawSlideStartHz);
      const slideGlideRatio =
        validElement === 'earth' ? 0.94 : validElement === 'metal' ? 1.12 : 1.06;
      const slideEndHz = clampFilterHz(ctx, rawSlideStartHz * slideGlideRatio);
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
      const landFreq = clampFilterHz(ctx, landBaseHz * detuneRatio);
      const landEndFreq = clampFilterHz(ctx, landFreq * 0.992);

      const landOsc = ctx.createOscillator();
      sources.push(landOsc);
      landOsc.type = 'triangle';
      landOsc.frequency.value = landFreq;
      setParamValue(landOsc.frequency, landFreq, tLand);
      expRampParam(landOsc.frequency, landEndFreq, tLand + 0.058);

      const landLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
        const { source: tickSrc, offset: tickOffset } = this.createNoiseSource(
          ctx,
          this.whiteNoiseBuffer,
          0.03,
        );
        sources.push(tickSrc);
        const tickBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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

      const tollNotes: readonly { readonly freq: number; readonly offset: number; readonly peak: number; readonly decay: number }[] = [
        { freq: PENTATONIC_D_HZ.G3, offset: 0, peak: 0.125, decay: 0.28 },
        { freq: PENTATONIC_D_HZ.D3, offset: 0.075, peak: 0.15, decay: 0.42 },
        { freq: PENTATONIC_D_HZ.A2, offset: 0.16, peak: 0.22, decay: 0.68 },
      ];

      for (const note of tollNotes) {
        const ti = t + note.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'triangle';
        const noteStartHz = clampFilterHz(ctx, note.freq * detuneRatio);
        const noteEndHz = clampFilterHz(ctx, note.freq * 0.94 * detuneRatio);
        osc.frequency.value = noteStartHz;
        setParamValue(osc.frequency, noteStartHz, ti);
        expRampParam(osc.frequency, noteEndHz, ti + note.decay);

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
        const { source, offset } = this.createNoiseSource(ctx, this.pinkNoiseBuffer, 0.34);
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
      const lp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
      setParamValue(swellGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(swellGain.gain, 0.095 * effectiveGainScale, t + 0.34);
      expRampParam(swellGain.gain, MIN_EXP_GAIN, t + 0.425);

      lp.connect(swellGain);
      swellGain.connect(dest);

      const dronePairs: readonly { readonly freq: number; readonly mix: number }[] = [
        { freq: PENTATONIC_D_HZ.D4, mix: 0.56 },
        { freq: PENTATONIC_D_HZ.A4, mix: 0.44 },
      ];

      for (const pair of dronePairs) {
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const castFreq = clampFilterHz(ctx, pair.freq * detuneRatio);
        osc.frequency.value = castFreq;
        setParamValue(osc.frequency, castFreq, t);

        const mixGain = ctx.createGain();
        nodes.push(mixGain);
        mixGain.gain.value = MIN_EXP_GAIN;
        setParamValue(mixGain.gain, pair.mix, t);

        osc.connect(mixGain);
        mixGain.connect(lp);
        osc.start(t);
        osc.stop(t + 0.432);
      }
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
      const bindLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
      bindLp.type = 'lowpass';
      bindLp.Q.value = reducedStimulus ? 0.8 : 1.05;
      bindLp.frequency.value = lpStartHz;
      setParamValue(bindLp.frequency, lpStartHz, t);
      setParamValue(bindLp.frequency, lpStartHz, t + 0.195);
      expRampParam(bindLp.frequency, lpTailHz, t + 1.02);
      bindLp.connect(dest);

      const arpeggio: readonly { readonly freq: number; readonly amp: number }[] = [
        { freq: PENTATONIC_D_HZ.D4, amp: 0.103 },
        { freq: PENTATONIC_D_HZ.G4, amp: 0.116 },
        { freq: PENTATONIC_D_HZ.A4, amp: 0.13 },
        { freq: PENTATONIC_D_HZ.D5, amp: 0.154 },
      ];

      for (let i = 0; i < arpeggio.length; i++) {
        const note = arpeggio[i];
        if (note === undefined) {
          continue;
        }
        const ti = t + i * 0.065;

        // Fundamental sine
        const fund = ctx.createOscillator();
        sources.push(fund);
        fund.type = 'sine';
        const fundFreq = clampFilterHz(ctx, note.freq * detuneRatio);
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
        const harmFreq = clampFilterHz(ctx, note.freq * 2 * detuneRatio);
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
          const { source, offset } = this.createNoiseSource(ctx, this.whiteNoiseBuffer, 0.014);
          sources.push(source);
          const pluckBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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
      const lowFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.A2 * detuneRatio);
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
      const tritoneFreq = clampFilterHz(ctx, TRITONE_EB3_HZ * detuneRatio);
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
        const { source, offset } = this.createNoiseSource(ctx, this.pinkNoiseBuffer, 0.2);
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
      const gongLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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

      for (const partial of BOSS_GONG_PARTIALS) {
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const partialFreq = clampFilterHz(ctx, PENTATONIC_D_HZ.D2 * partial.ratio * detuneRatio);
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
        const { source, offset } = this.createNoiseSource(ctx, this.whiteNoiseBuffer, 0.036);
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

      const tones: readonly { readonly freq: number; readonly offset: number; readonly peak: number; readonly decay: number }[] = [
        { freq: PENTATONIC_D_HZ.D4, offset: 0, peak: 0.048, decay: 0.092 },
        { freq: PENTATONIC_D_HZ.A4, offset: 0.018, peak: 0.042, decay: 0.092 },
      ];

      for (const tone of tones) {
        const ti = t + tone.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const toneFreq = clampFilterHz(ctx, tone.freq * detuneRatio);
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
      const chimeLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
      chimeLp.type = 'lowpass';
      chimeLp.Q.value = 0.9;
      const chimeStartHz = clampFilterHz(ctx, 3400 * filterCalmMul);
      const chimeEndHz = clampFilterHz(ctx, 2100 * filterCalmMul);
      chimeLp.frequency.value = chimeStartHz;
      setParamValue(chimeLp.frequency, chimeStartHz, t);
      expRampParam(chimeLp.frequency, chimeEndHz, t + 0.72);
      chimeLp.connect(dest);

      if (this.whiteNoiseBuffer !== null) {
        const { source, offset } = this.createNoiseSource(ctx, this.whiteNoiseBuffer, 0.018);
        sources.push(source);

        const strikeBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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

      const partials: readonly {
        readonly freq: number;
        readonly offset: number;
        readonly peak: number;
        readonly decaySec: number;
      }[] = [
        { freq: UNLOCK_CHIME_D5_HZ, offset: 0, peak: 0.145, decaySec: 0.72 },
        { freq: UNLOCK_CHIME_A5_HZ, offset: 0.008, peak: 0.095, decaySec: 0.65 },
        { freq: UNLOCK_CHIME_D6_HZ, offset: 0.004, peak: 0.068, decaySec: 0.56 },
      ];

      for (const partial of partials) {
        const ti = t + partial.offset;
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const partialHz = clampFilterHz(ctx, partial.freq * detuneRatio);
        osc.frequency.value = partialHz;
        setParamValue(osc.frequency, partialHz, t);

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
        const { source, offset } = this.createNoiseSource(ctx, noiseBuf, crunchDur);
        sources.push(source);

        const crunchBp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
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

      // 2. Muted low stone-slab thump (155Hz -> 72Hz triangle, ~120ms through warm 420Hz static LP)
      const slabLp = this.getOrCreateStaticSfxFilter(
        ctx,
        dest,
        'lowpass',
        420 * filterCalmMul,
        0.9,
        t,
        nodes,
      );

      const slabOsc = ctx.createOscillator();
      sources.push(slabOsc);
      slabOsc.type = 'triangle';
      const slabStartHz = clampFilterHz(ctx, 155);
      const slabEndHz = clampFilterHz(ctx, 72);
      slabOsc.frequency.value = slabStartHz;
      setParamValue(slabOsc.frequency, slabStartHz, t);
      expRampParam(slabOsc.frequency, slabEndHz, t + 0.115);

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

      const shimmerLp = this.acquireTrackedDynamicSfxFilter(ctx, nodes);
      shimmerLp.type = 'lowpass';
      const shimmerStartHz = clampFilterHz(ctx, 2600 * filterCalmMul);
      const shimmerEndHz = clampFilterHz(ctx, 1600 * filterCalmMul);
      shimmerLp.frequency.value = shimmerStartHz;
      setParamValue(shimmerLp.frequency, shimmerStartHz, tShimmer1);
      expRampParam(shimmerLp.frequency, shimmerEndHz, tShimmer2 + 0.285);
      shimmerLp.Q.value = 0.85;
      shimmerLp.connect(dest);

      const shimmerNotes: readonly {
        readonly freq: number;
        readonly start: number;
        readonly attack: number;
        readonly peak: number;
      }[] = [
        { freq: PENTATONIC_D_HZ.D5, start: tShimmer1, attack: 0.01, peak: 0.062 },
        { freq: UNLOCK_CHIME_A5_HZ, start: tShimmer2, attack: 0.012, peak: 0.05 },
      ];

      for (const note of shimmerNotes) {
        const osc = ctx.createOscillator();
        sources.push(osc);
        osc.type = 'sine';
        const noteHz = clampFilterHz(ctx, note.freq);
        osc.frequency.value = noteHz;
        setParamValue(osc.frequency, noteHz, note.start);

        const gain = ctx.createGain();
        nodes.push(gain);
        gain.gain.value = MIN_EXP_GAIN;
        setParamValue(gain.gain, MIN_EXP_GAIN, note.start);
        linearRampParam(gain.gain, note.peak * effectiveGainScale, note.start + note.attack);
        expRampParam(gain.gain, MIN_EXP_GAIN, note.start + note.attack + 0.28);

        osc.connect(gain);
        gain.connect(shimmerLp);
        osc.start(note.start);
        osc.stop(note.start + note.attack + 0.286);
      }
    }, false, t);
  }

  // =========================================================================
  // 14. `ambience-night`: Sparse Guqin Pentatonic Harmonics (6–14s)
  // =========================================================================

  private scheduleNextGuqinHarmonic(sessionId: number): void {
    if (this.isOfflineContextActive()) {
      this.clearAmbienceGuqinTimer();
      return;
    }
    if (
      !this.ambienceRunning ||
      !this.ambienceDesired ||
      this.ambienceFadingOut ||
      this.ambienceBed === null ||
      this.muted ||
      this.masterVolume <= 0 ||
      this.ambienceVolume <= 0 ||
      this.backgroundSuspended ||
      this.disposed ||
      this.ambienceSessionId !== sessionId
    ) {
      return;
    }

    const guqinProfile = AMBIENCE_FLOOR_GUQIN_PROFILES[this.ambienceFloorTheme];
    const delaySpanMs = guqinProfile.maxDelayMs - guqinProfile.minDelayMs;
    const delayMs = Math.round(guqinProfile.minDelayMs + this.rng() * delaySpanMs);
    this.ambienceTimer = globalThis.setTimeout(() => {
      this.ambienceTimer = null;
      if (
        !this.unlocked ||
        !this.ambienceRunning ||
        !this.ambienceDesired ||
        this.ambienceFadingOut ||
        this.ambienceBed === null ||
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
        !this.backgroundSuspended &&
        this.masterVolume > 0 &&
        this.ambienceVolume > 0 &&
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
      this.ambienceMode === 'boss'
        ? AMBIENCE_NOTES_BOSS_HZ
        : AMBIENCE_FLOOR_GUQIN_PROFILES[this.ambienceFloorTheme].notePoolHz;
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

  /** Sparse nocturnal guqin harmonic with per-floor voicing/timbre (softened & fundamental-only under reducedStimulus) */
  private playAmbienceGuqinHarmonic(ctx: AudioContext, dest: GainNode): void {
    const t = this.getSafeCurrentTime(ctx);
    const freq = this.pickAmbienceNoteHz();
    const profile = AMBIENCE_FLOOR_GUQIN_PROFILES[this.ambienceFloorTheme];
    const isCalm = this.reducedStimulus;
    const lpHz = clampFilterHz(
      ctx,
      isCalm ? profile.lpHz * CALM_COMBAT_FILTER_SCALE : profile.lpHz,
    );
    const gainScale = isCalm ? AMBIENCE_GUQIN_CALM_GAIN_SCALE : 1.0;
    const attackSec = isCalm ? 0.05 : 0.03;
    const fundDecayEnd = t + attackSec + profile.decaySec;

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
      const fundHz = clampFilterHz(ctx, freq);
      fund.frequency.value = fundHz;
      setParamValue(fund.frequency, fundHz, t);

      const fundGain = ctx.createGain();
      nodes.push(fundGain);
      fundGain.gain.value = MIN_EXP_GAIN;
      setParamValue(fundGain.gain, MIN_EXP_GAIN, t);
      linearRampParam(fundGain.gain, AMBIENCE_GUQIN_FUND_GAIN_NORMAL * gainScale, t + attackSec);
      expRampParam(fundGain.gain, MIN_EXP_GAIN, fundDecayEnd);

      fund.connect(fundGain);
      fundGain.connect(lp);
      fund.start(t);
      fund.stop(fundDecayEnd + 0.01);

      // Delicate 2nd harmonic bloom (guqin 泛音 shimmer) — omitted in reducedStimulus calm mode
      if (!isCalm) {
        const harm = ctx.createOscillator();
        sources.push(harm);
        harm.type = 'sine';
        const harmHz = clampFilterHz(ctx, freq * 2);
        harm.frequency.value = harmHz;
        setParamValue(harm.frequency, harmHz, t);

        const harmGain = ctx.createGain();
        nodes.push(harmGain);
        harmGain.gain.value = MIN_EXP_GAIN;
        setParamValue(harmGain.gain, MIN_EXP_GAIN, t);
        const harmDecayEnd = t + profile.harmEndSec;
        linearRampParam(harmGain.gain, AMBIENCE_GUQIN_HARM_GAIN_NORMAL * profile.harmGainMul, t + 0.03);
        expRampParam(harmGain.gain, MIN_EXP_GAIN, harmDecayEnd);

        harm.connect(harmGain);
        harmGain.connect(lp);
        harm.start(t);
        harm.stop(harmDecayEnd + 0.01);
      }
    }, true, t);
  }
}
