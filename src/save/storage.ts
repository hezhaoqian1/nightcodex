/**
 * Dual-slot browser localStorage persistence for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**` (wall-clock `savedAt` lives ONLY in save wrappers, never in `RunState`).
 * - Imports `stateHash` and types strictly from `../sim/index`.
 * - Two isolated slots:
 *   1. `nightcodex.meta.v1`: persistent codex (兽谱), unlocked relics, and career totals.
 *   2. `nightcodex.run.v1`: active in-progress `RunState` guarded by `schemaVersion` + `stateHash`.
 * - Every read/write/remove degrades gracefully under missing `localStorage`, private mode,
 *   quota exhaustion, schema mismatch, JSON corruption, or tampered `stateHash`.
 */

import { CONTENT_PACK } from '../data/content-pack';
import {
  stateHash,
  type AffixDef,
  type AltarKind,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
  type BossInterruptKind,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type CorrodeTidePhase,
  type CorrodeTideTileState,
  type CourtyardHearthNode,
  type Element,
  type EliteTrialKind,
  type EliteTrialRewardKind,
  type FloorEncounterEntry,
  type FloorRuleId,
  type FloorThemeRuntimeState,
  type PactConditionDef,
  type PactFactors,
  type PatrolLanternNode,
  type RelicDef,
  type RunPhase,
  type RunState,
  type SecretRoomKind,
  type SkillDef,
  type SpeciesDef,
  type SteleBrazierNode,
  type TrapKind,
  type UnlockRuleDef,
} from '../sim/index';
import {
  DEFAULT_DIFFICULTIES,
  DEFAULT_STARTER_SPECIES_IDS,
  DEFAULT_UNLOCK_RULES,
  buildHubRunLoadout,
  buildUnlockedRuleMap,
  cloneHubLastRunSummary,
  cloneMetaUnlockNotices,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  mergeCodexMonotonic,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  resolveValidSelectedStarterIds,
  settleRunToMeta,
  updateHubSelection,
  type EvaluatedUnlockRule,
  type HubLastRunSummary,
  type HubRunLoadoutOptions,
  type HubSelectionInput,
  type HubSelectionResult,
  type MetaEvaluationResult,
  type MetaProgress,
  type MetaUnlockNotice,
} from './progression';
import {
  MAX_BOUNDED_RUN_INT,
  MAX_CODEX_ENTRIES,
  MAX_ID_ARRAY_LEN,
  MAX_ID_LENGTH,
  MAX_META_UNLOCK_NOTICES,
  MAX_RELICS,
  MAX_SAFE_ID_LIST_SCAN,
  MAX_SAFE_JSON_SCAN_DEPTH,
  MAX_SAFE_META_ARRAY_SCAN,
  compareCodeUnits,
  containsUnsafeOwnKey,
  hasOnlyAllowedKeys,
  isBoundedNonNegInt,
  isBoundedPositiveInt,
  isNonNegSafeInt,
  isPlainRecord,
  isPositiveSafeInt,
  isSafeInt,
  isUnsafeKey,
  isValidNonEmptyId,
  isValidSafeIdArray,
  readBoundedArrayLength,
  safeNonNegInt,
  snapshotPlainMetaValue,
} from './chronicleCore';
import {
  KNOWN_AFFIX_IDS,
  KNOWN_RELIC_IDS,
  KNOWN_SPECIES_IDS,
  META_HASH_HEX_REGEX,
  cloneChronicleEntries,
  cloneDifficultyRecords,
  importMetaBackupCode,
  isConsistentDifficultyRecords,
  isConsistentHubLastRunSummary,
  isConsistentMetaUnlockNotice,
  isConsistentRunChronicle,
  isValidCodexSnapshot,
  isValidCustomContentPackStructure,
  isValidDifficultyRecords,
  isValidHubLastRunSummary,
  isValidMetaProgress,
  isValidMetaUnlockNotice,
  isValidMetaUnlockNotices,
  isValidRunChronicle,
  normalizeValidatedMetaProgress,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  type DifficultyRecordsMap,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaBackupImportOptions,
  type RunChronicleEntry,
} from './chronicle';

export {
  DEFAULT_DIFFICULTIES,
  DEFAULT_STARTER_SPECIES_IDS,
  DEFAULT_UNLOCK_RULES,
  buildHubRunLoadout,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  settleRunToMeta,
  updateHubSelection,
  type EvaluatedUnlockRule,
  type HubLastRunSummary,
  type HubRunLoadoutOptions,
  type HubSelectionInput,
  type HubSelectionResult,
  type MetaEvaluationResult,
  type MetaProgress,
  type MetaUnlockNotice,
};

export const SAVE_SCHEMA_VERSION = 1 as const;
export const META_SCHEMA_VERSION = 2 as const;
export const META_STORAGE_KEY = 'nightcodex.meta.v1';
export const RUN_STORAGE_KEY = 'nightcodex.run.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MetaSavePayload extends MetaProgress {
  readonly schemaVersion: typeof META_SCHEMA_VERSION;
  readonly savedAt: number;
  readonly metaHash: string;
  readonly migratedFromVersion?: 1;
  readonly unlockedStarterIds: readonly string[];
  readonly unlockedStartingRelicIds: readonly string[];
  readonly unlockedDifficultyIds: readonly string[];
  readonly unlockedRuleIds: readonly string[];
  readonly selectedStarterIds: readonly string[];
  readonly selectedStartingRelicId: string | null;
  readonly selectedDifficultyId: string;
  readonly lastRunSummary: HubLastRunSummary | null;
  readonly lastRunUnlocks: readonly MetaUnlockNotice[];
}

export interface CommitSettledRunResult {
  readonly meta: MetaProgress;
  readonly metaWrite: SaveWriteResult;
}

export interface RunPreRunBaseline {
  readonly bestFloor: number;
  readonly unlockedRelicIds: readonly string[];
  readonly unboundStarterIds: readonly string[];
}

export interface RunSavePayload {
  readonly schemaVersion: typeof SAVE_SCHEMA_VERSION;
  readonly savedAt: number;
  readonly stateHash: string;
  readonly state: RunState;
  readonly preRunBaseline?: RunPreRunBaseline;
  readonly baselineHash?: string;
  readonly migratedLegacyFields?: readonly string[];
}

export type LoadResult<T> =
  | { readonly status: 'ok'; readonly data: T }
  | {
      readonly status: 'empty';
      readonly reason?: 'not_found' | 'storage_unavailable' | 'terminal_phase';
    }
  | { readonly status: 'version_mismatch'; readonly foundVersion: unknown }
  | { readonly status: 'corrupted'; readonly reason: string };

export interface SaveWriteResult {
  readonly ok: boolean;
  readonly reason?:
    | 'unavailable'
    | 'quota_or_write_error'
    | 'invalid_phase'
    | 'invalid_meta_fields'
    | 'invalid_run_fields';
}

export interface BootQueryOptions {
  readonly explicitSeed: number | null;
  readonly explicitFloors: number | null;
  readonly forceResume: boolean;
  readonly freshMeta: boolean;
}

export type BootSaveNotice = 'resumed' | 'meta_loaded' | 'run_degraded' | 'none';

export interface BootPlan {
  readonly mode: 'resume' | 'fresh';
  readonly resumedState: RunState | null;
  readonly seed: number;
  readonly maxFloors: number;
  readonly initialCodex: CodexSnapshot | undefined;
  readonly initialUnlockedRelicIds: readonly string[] | undefined;
  readonly metaLoaded: boolean;
  readonly persistRun: boolean;
  readonly persistMeta: boolean;
  readonly notice: BootSaveNotice;
}

const VALID_RUN_PHASES: ReadonlySet<string> = new Set<RunPhase>([
  'explore',
  'battle',
  'reward',
  'gameover',
  'victory',
]);

const VALID_ELEMENTS: ReadonlySet<string> = new Set(['metal', 'wood', 'water', 'fire', 'earth']);
const VALID_CLANS: ReadonlySet<string> = new Set(['corrode', 'seal', 'echo', 'ember']);
const VALID_ROWS: ReadonlySet<string> = new Set(['front', 'back']);
const VALID_TILE_KINDS: ReadonlySet<string> = new Set(['wall', 'floor', 'corridor', 'stairs_down']);
const VALID_ROOM_KINDS: ReadonlySet<string> = new Set([
  'spawn',
  'normal',
  'shrine',
  'stairs',
  'vault',
  'altar',
  'elite',
]);
const VALID_ENCOUNTER_TIERS: ReadonlySet<string> = new Set(['common', 'elite', 'boss']);
const VALID_AI_STATES: ReadonlySet<string> = new Set(['idle', 'chasing']);
const VALID_BOND_CONDITION_KINDS: ReadonlySet<string> = new Set([
  'none',
  'shield_broken',
  'min_weakness',
  'clear_adds',
  'advantage_hits',
  'hp_below_pct',
]);
const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);
const VALID_RELATIONS: ReadonlySet<string> = new Set(['advantage', 'disadvantage', 'neutral']);
const VALID_SIDES: ReadonlySet<string> = new Set(['player', 'enemy']);
const VALID_INPUT_TYPES: ReadonlySet<string> = new Set([
  'move',
  'wait',
  'interact',
  'use_skill',
  'switch_active',
  'attempt_pact',
  'flee',
  'choose_reward',
  'choose_sanctuary',
  'choose_vault',
  'choose_altar',
  'choose_elite_trial',
  'descend',
  'restart',
]);
const VALID_SANCTUARY_CHOICES: ReadonlySet<string> = new Set(['kindle', 'meditate', 'leave']);
const VALID_VAULT_CHOICES: ReadonlySet<string> = new Set(['plunder', 'skim', 'leave']);
const VALID_ALTAR_CHOICES: ReadonlySet<string> = new Set(['offer', 'leave']);
const VALID_ALTAR_KINDS: ReadonlySet<string> = new Set([
  'vitality_pact',
  'charge_pact',
  'sight_pact',
]);
const VALID_ALTAR_EFFECTS: ReadonlySet<string> = new Set([
  'left',
  'vitality_boost',
  'charge_and_relic',
  'charge_and_atk',
  'sight_reveal',
]);
const VALID_ALTAR_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'kind',
  'used',
  'hpCostPct',
]);
const VALID_ALTAR_ENTERED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'altarId',
  'kind',
  'pos',
  'hpCostPct',
]);
const VALID_ALTAR_RESOLVED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'altarId',
  'kind',
  'choice',
  'hpSacrificed',
  'effect',
  'relicId',
  'maxHpBonus',
  'atkBonus',
  'visionRadius',
  'revealedTraps',
  'revealedNodes',
]);
const VALID_ELITE_TRIAL_CHOICES: ReadonlySet<string> = new Set(['accept', 'leave']);
const VALID_ELITE_TRIAL_KINDS: ReadonlySet<string> = new Set([
  'iron_gauntlet',
  'ember_crucible',
  'echo_duel',
]);
const VALID_ELITE_TRIAL_REWARD_KINDS: ReadonlySet<string> = new Set([
  'rare_relic',
  'high_bond_sigil',
]);
const VALID_ELITE_TRIAL_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'kind',
  'rewardKind',
  'resolved',
]);
const VALID_ELITE_TRIAL_ENTERED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'eliteTrialId',
  'kind',
  'rewardKind',
  'pos',
]);
const VALID_ELITE_TRIAL_RESOLVED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'eliteTrialId',
  'kind',
  'rewardKind',
  'choice',
  'relicId',
  'healed',
  'hostilityDelta',
]);
const VALID_SECRET_ROOM_KINDS: ReadonlySet<string> = new Set<SecretRoomKind>([
  'relic_cache',
  'shrine_alcove',
  'lore_vault',
]);
const VALID_SECRET_ROOM_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'crackedWallPos',
  'pos',
  'chamberTiles',
  'kind',
  'revealed',
  'claimed',
]);
const VALID_SECRET_ROOM_REVEALED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'secretRoomId',
  'kind',
  'crackedWallPos',
  'pos',
]);
const VALID_SECRET_ROOM_CLAIMED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'secretRoomId',
  'kind',
  'pos',
  'relicId',
  'healAmount',
  'hostilityDelta',
]);
const VALID_TRAP_KINDS: ReadonlySet<string> = new Set([
  'spike_plate',
  'ember_vent',
  'corrode_snare',
]);
const VALID_TRAP_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'kind',
  'triggered',
  'disarmed',
  'visible',
]);
const VALID_TRAP_TRIGGERED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'trapId',
  'kind',
  'pos',
  'actorUid',
  'damage',
  'chargeGained',
  'hostilityDelta',
]);
const VALID_FLOOR_RULE_IDS: ReadonlySet<string> = new Set([
  'standard_lantern',
  'stele_mist',
  'patrol_lantern',
  'corrode_tide',
  'bell_echo',
]);
const VALID_FLOOR_THEME_KEYS: ReadonlySet<string> = new Set([
  'ruleId',
  'turn',
  'courtyardHearths',
  'steleBraziers',
  'patrolLanterns',
  'corrodeTide',
]);
const VALID_COURTYARD_HEARTH_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'roomId',
  'state',
  'turnsRemaining',
  'kindledRadius',
  'emberRadius',
]);
const VALID_COURTYARD_HEARTH_STATES: ReadonlySet<string> = new Set(['dim', 'kindled', 'embers']);
const VALID_COURTYARD_HEARTH_KINDLED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'hearthId',
  'pos',
  'kindledRadius',
  'emberRadius',
  'durationTurns',
  'bankedHearthId',
  'newlyRevealedTiles',
  'revealedCrackedWallIds',
  'floorTurn',
]);
const VALID_STELE_BRAZIER_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'roomId',
  'state',
  'turnsRemaining',
  'lightRadius',
  'alertRadius',
]);
const VALID_STELE_BRAZIER_STATES: ReadonlySet<string> = new Set(['unlit', 'lit', 'spent']);
const VALID_STELE_BRAZIER_IGNITED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'brazierId',
  'pos',
  'lightRadius',
  'durationTurns',
  'alertedEncounterIds',
  'floorTurn',
]);
const VALID_PATROL_LANTERN_KEYS: ReadonlySet<string> = new Set([
  'id',
  'route',
  'routeIndex',
  'lightRadius',
]);
const VALID_CORRODE_TIDE_KEYS: ReadonlySet<string> = new Set([
  'period',
  'turn',
  'phase',
  'floodedMask',
]);
const VALID_CORRODE_TIDE_PHASES: ReadonlySet<string> = new Set(['calm', 'warning', 'surge']);
const VALID_CORRODE_TIDE_SURGE_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'pos',
  'actorUid',
  'damage',
  'floorTurn',
]);
const VALID_BOSS_ARCHETYPE_IDS: ReadonlySet<string> = new Set<BossArchetypeId>([
  'f3_abyss',
  'f3_kiln',
  'f3_fume',
  'f5_warden_brazier',
  'f5_abyss_fume',
]);
const VALID_BOSS_INTERRUPT_KINDS: ReadonlySet<string> = new Set<BossInterruptKind>([
  'shield_break',
  'counter_element',
  'min_weakness',
  'charge_lock',
  'clear_adds',
]);
const VALID_BOSS_STATE_KEYS: ReadonlySet<string> = new Set([
  'archetypeId',
  'bossUid',
  'phase',
  'maxPhases',
  'phaseThresholdsBp',
  'turnsSinceCharge',
  'summonCount',
  'charge',
  'bossPacted',
]);
const VALID_BOSS_CHARGE_KEYS: ReadonlySet<string> = new Set([
  'ultimateId',
  'element',
  'targetRow',
  'basePower',
  'pierceShield',
  'remainingTurns',
  'totalTurns',
  'interruptKinds',
  'interruptMinWeakness',
  'backlashDamageBp',
  'backlashWeakness',
  'backlashVulnerable',
  'applyCorrode',
  'applySeal',
  'applyWeakness',
  'applyVulnerable',
  'applySelfEmber',
]);
const VALID_BOSS_PHASE_CHANGED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'archetypeId',
  'fromPhase',
  'toPhase',
  'shieldGained',
  'spdDelta',
]);
const VALID_BOSS_CHARGE_STARTED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'ultimateId',
  'element',
  'remainingTurns',
  'shieldGained',
  'interruptKinds',
]);
const VALID_BOSS_CHARGE_INTERRUPTED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'ultimateId',
  'reason',
  'selfDamage',
  'weaknessApplied',
  'vulnerableApplied',
  'phase',
]);
const VALID_BOSS_ULTIMATE_UNLEASHED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'ultimateId',
  'element',
  'totalDamage',
  'targetsHit',
  'phase',
  'targetRow',
]);
const VALID_BOSS_SUMMONED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'summonedUid',
  'speciesId',
  'row',
  'scaleBp',
]);
const VALID_BOSS_ELEMENT_SHIFTED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'fromElement',
  'toElement',
  'phase',
]);
const VALID_BOSS_DEFEATED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'bossUid',
  'archetypeId',
  'floor',
  'finalPhase',
  'outcome',
  'partyHealAmount',
  'relicRewardGranted',
  'relicId',
]);
const VALID_ENCOUNTERS_DISPERSED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'floor',
  'count',
  'encounterIds',
]);
const BOSS_COMPACT_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_BOSS_CHARGE_TURNS_SAVE = 20;
const MAX_BOSS_BASE_POWER_SAVE = 10_000;
const MAX_BOSS_COUNTER_SAVE = 100_000;
const MAX_BOSS_SUMMON_COUNT_SAVE = 16;
const MAX_BOSS_POWER_SCALE_BP_SAVE = 100_000;
const MAX_BOSS_ID_LEN_SAVE = 64;

interface RegisteredBossPhaseChargeSaveSpec {
  readonly ultimateId: string;
  readonly element: string;
  readonly targetRow: 'front' | 'back' | 'all';
  readonly basePower: number;
  readonly pierceShield: boolean;
  readonly chargeTurns: number;
  readonly chargeShieldGain: number;
  readonly chargeCadenceTurns: number;
  readonly firstChargeTurn?: number;
  readonly interruptKinds: readonly BossInterruptKind[];
  readonly interruptMinWeakness?: number;
  readonly backlashDamageBp: number;
  readonly backlashWeakness: number;
  readonly backlashVulnerable: number;
  readonly applyCorrode?: number;
  readonly applySeal?: number;
  readonly applyWeakness?: number;
  readonly applyVulnerable?: number;
  readonly applySelfEmber?: number;
}

interface RegisteredBossPhaseTransitionSaveSpec {
  readonly shieldGain: number;
  readonly spdDelta: number;
  readonly defDelta?: number;
  readonly fallbackAllShield?: number;
  readonly phaseSkillIds?: readonly string[];
  readonly maxSelfEmber?: number;
  readonly chargeOnEnter?: boolean;
}

interface RegisteredBossSaveSpec {
  readonly floor: number;
  readonly minFloor?: number;
  readonly minPowerScaleBp: number;
  readonly leadSpeciesIds: readonly string[];
  readonly maxPhases: 2 | 3;
  readonly phaseThresholdsBp: readonly number[];
  readonly maxSummonsByPhase: Readonly<Partial<Record<1 | 2 | 3, number>>>;
  readonly summonSpeciesId?: string;
  readonly summonScaleBp?: number;
  readonly phaseElements?: Readonly<Partial<Record<1 | 2 | 3, Element>>>;
  readonly phaseTransitions?: Readonly<Partial<Record<2 | 3, RegisteredBossPhaseTransitionSaveSpec>>>;
  readonly phaseCharges: Readonly<Partial<Record<1 | 2 | 3, RegisteredBossPhaseChargeSaveSpec>>>;
}

const REGISTERED_BOSS_SAVE_SPECS: Readonly<Partial<Record<BossArchetypeId, RegisteredBossSaveSpec>>> =
  {
    f3_abyss: {
      floor: 3,
      minPowerScaleBp: 5900,
      leadSpeciesIds: ['corrode_abyss'],
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      maxSummonsByPhase: { 1: 0, 2: 1 },
      summonSpeciesId: 'corrode_silt',
      summonScaleBp: 7200,
      phaseTransitions: {
        2: { shieldGain: 84, spdDelta: 1, defDelta: 16, fallbackAllShield: 10 },
      },
      phaseCharges: {
        1: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 150,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 46,
          chargeCadenceTurns: 3,
          firstChargeTurn: 1,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyWeakness: 1,
        },
        2: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 210,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 30,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
          backlashDamageBp: 2000,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyWeakness: 1,
        },
      },
    },
    f3_kiln: {
      floor: 3,
      minPowerScaleBp: 5900,
      leadSpeciesIds: ['ember_kiln'],
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      maxSummonsByPhase: { 1: 0, 2: 0 },
      phaseElements: { 1: 'earth', 2: 'fire' },
      phaseTransitions: {
        2: { shieldGain: 22, spdDelta: 9, defDelta: 24 },
      },
      phaseCharges: {
        1: {
          ultimateId: 'kiln_inferno',
          element: 'earth',
          targetRow: 'all',
          basePower: 240,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 46,
          chargeCadenceTurns: 3,
          firstChargeTurn: 1,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyVulnerable: 2,
          applySelfEmber: 2,
        },
        2: {
          ultimateId: 'kiln_inferno',
          element: 'fire',
          targetRow: 'all',
          basePower: 360,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 36,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyVulnerable: 2,
          applySelfEmber: 2,
        },
      },
    },
    f3_fume: {
      floor: 3,
      minPowerScaleBp: 6000,
      leadSpeciesIds: ['corrode_fume'],
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      maxSummonsByPhase: { 1: 0, 2: 1 },
      summonSpeciesId: 'corrode_moss',
      summonScaleBp: 7200,
      phaseTransitions: {
        2: { shieldGain: 58, spdDelta: 1, defDelta: 8, fallbackAllShield: 10 },
      },
      phaseCharges: {
        1: {
          ultimateId: 'fume_blight',
          element: 'fire',
          targetRow: 'back',
          basePower: 140,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 30,
          chargeCadenceTurns: 3,
          firstChargeTurn: 1,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 1200,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyVulnerable: 2,
        },
        2: {
          ultimateId: 'fume_blight',
          element: 'fire',
          targetRow: 'all',
          basePower: 280,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 32,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 1400,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyVulnerable: 2,
        },
      },
    },
    f5_warden_brazier: {
      floor: 5,
      minFloor: 5,
      minPowerScaleBp: 6100,
      leadSpeciesIds: ['ember_brazier'],
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      maxSummonsByPhase: { 1: 0, 2: 1, 3: 1 },
      summonSpeciesId: 'ember_candle',
      summonScaleBp: 5400,
      phaseElements: { 1: 'metal', 2: 'fire', 3: 'earth' },
      phaseTransitions: {
        2: { shieldGain: 40, spdDelta: 7, defDelta: 10, fallbackAllShield: 10 },
        3: {
          shieldGain: 36,
          spdDelta: 2,
          defDelta: 24,
          phaseSkillIds: ['ember_mound_pack', 'ember_smoke', 'ember_stoke'],
          maxSelfEmber: 5,
        },
      },
      phaseCharges: {
        1: {
          ultimateId: 'brazier_cataclysm',
          element: 'metal',
          targetRow: 'all',
          basePower: 220,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 56,
          chargeCadenceTurns: 3,
          firstChargeTurn: 1,
          interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
          applyVulnerable: 2,
          applySelfEmber: 1,
        },
        2: {
          ultimateId: 'brazier_cataclysm',
          element: 'fire',
          targetRow: 'all',
          basePower: 280,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 36,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
          interruptMinWeakness: 2,
          backlashDamageBp: 1200,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyVulnerable: 2,
          applySelfEmber: 2,
        },
        3: {
          ultimateId: 'brazier_cataclysm',
          element: 'earth',
          targetRow: 'all',
          basePower: 360,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 90,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
          backlashDamageBp: 300,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyVulnerable: 2,
          applySelfEmber: 2,
        },
      },
    },
    f5_abyss_fume: {
      floor: 5,
      minFloor: 5,
      minPowerScaleBp: 6100,
      leadSpeciesIds: ['corrode_fume'],
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      maxSummonsByPhase: { 1: 0, 2: 1, 3: 1 },
      summonSpeciesId: 'corrode_moss',
      summonScaleBp: 4800,
      phaseElements: { 1: 'fire', 2: 'water', 3: 'wood' },
      phaseTransitions: {
        2: {
          shieldGain: 40,
          spdDelta: 2,
          defDelta: 10,
          fallbackAllShield: 10,
          phaseSkillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma'],
        },
        3: {
          shieldGain: 24,
          spdDelta: 2,
          defDelta: 18,
          phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
          chargeOnEnter: true,
        },
      },
      phaseCharges: {
        1: {
          ultimateId: 'abyss_fume_cataclysm',
          element: 'fire',
          targetRow: 'back',
          basePower: 480,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 56,
          chargeCadenceTurns: 2,
          firstChargeTurn: 1,
          interruptKinds: ['clear_adds', 'counter_element'],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyVulnerable: 2,
        },
        2: {
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          targetRow: 'all',
          basePower: 480,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 52,
          chargeCadenceTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
          backlashDamageBp: 1400,
          backlashWeakness: 2,
          backlashVulnerable: 0,
          applyCorrode: 2,
          applyWeakness: 1,
        },
        3: {
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          targetRow: 'all',
          basePower: 500,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 68,
          chargeCadenceTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
          backlashDamageBp: 750,
          backlashWeakness: 2,
          backlashVulnerable: 0,
          applyCorrode: 3,
          applyVulnerable: 2,
        },
      },
    },
  };

function getEarliestFreshBossChargeStartTurnForSave(
  spec: RegisteredBossSaveSpec,
  phaseNum: 1 | 2 | 3,
  chargeSpec: RegisteredBossPhaseChargeSaveSpec,
): number {
  if (chargeSpec.firstChargeTurn !== undefined) {
    return chargeSpec.firstChargeTurn;
  }
  if ((phaseNum === 2 || phaseNum === 3) && spec.phaseTransitions?.[phaseNum]?.chargeOnEnter === true) {
    return 1;
  }
  return chargeSpec.chargeCadenceTurns;
}

function getEarliestReachableBossChargeStartTurnForSave(
  spec: RegisteredBossSaveSpec,
  phaseNum: 1 | 2 | 3,
): number {
  let earliest = Number.POSITIVE_INFINITY;
  for (const p of [1, 2, 3] as const) {
    if (p > phaseNum) {
      break;
    }
    const c = spec.phaseCharges[p];
    if (c !== undefined) {
      earliest = Math.min(earliest, getEarliestFreshBossChargeStartTurnForSave(spec, p, c));
    }
  }
  return Number.isFinite(earliest) ? earliest : 1;
}
const VALID_PACT_BREAKDOWN_KEYS: ReadonlySet<string> = new Set([
  'baseBp',
  'weaknessBp',
  'sameClanBp',
  'hostilityPenaltyBp',
  'bonusBp',
]);
const VALID_RUN_STATE_KEYS: ReadonlySet<string> = new Set([
  'version',
  'seed',
  'tick',
  'fixedStepMs',
  'rngState',
  'phase',
  'floor',
  'maxFloors',
  'floorHostility',
  'dungeon',
  'party',
  'relics',
  'codex',
  'battle',
  'stats',
  'lastEvents',
  'shrineChoiceMode',
  'pendingShrineOffer',
  'sanctuaryMode',
  'pendingSanctuaryId',
  'vaultMode',
  'pendingVaultId',
  'altarMode',
  'pendingAltarId',
  'eliteTrialMode',
  'pendingEliteTrialId',
  'secretRoomMode',
  'trapMode',
  'floorThemeMode',
  'floorTheme',
  'dedupeFloorEncounters',
  'battleRewardMode',
  'pendingBattleReward',
  'relicSynergyMode',
  'difficultyId',
  'startingRelicIds',
]);
const VALID_DUNGEON_KEYS: ReadonlySet<string> = new Set([
  'width',
  'height',
  'floorIndex',
  'isBossFloor',
  'stairsUnlocked',
  'tiles',
  'rooms',
  'playerPos',
  'stairsPos',
  'encounters',
  'shrines',
  'sanctuaries',
  'vaults',
  'altars',
  'eliteTrials',
  'traps',
  'secretRooms',
  'visionRadius',
  'visible',
  'explored',
]);
const VALID_BATTLE_REWARD_SOURCES: ReadonlySet<string> = new Set(['elite', 'boss']);
const VALID_BATTLE_REWARD_OFFER_KEYS: ReadonlySet<string> = new Set([
  'encounterId',
  'source',
  'relicIds',
]);
const VALID_BATTLE_REWARD_OFFERED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'encounterId',
  'source',
  'relicIds',
]);
const VALID_BATTLE_REWARD_CLAIMED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'encounterId',
  'source',
  'relicId',
]);
const VALID_BATTLE_REWARD_SKIPPED_EVENT_KEYS: ReadonlySet<string> = new Set([
  'type',
  'encounterId',
  'source',
]);
const VALID_PARTY_KEYS: ReadonlySet<string> = new Set(['members', 'activeIndex', 'maxSize']);
const VALID_CREATURE_KEYS: ReadonlySet<string> = new Set([
  'uid',
  'speciesId',
  'element',
  'clan',
  'row',
  'level',
  'hp',
  'maxHp',
  'shield',
  'atk',
  'def',
  'spd',
  'charge',
  'maxCharge',
  'weakness',
  'hostility',
  'skillIds',
  'affixes',
  'statuses',
  'powerScaleBp',
]);
const VALID_STATUS_EFFECT_KEYS: ReadonlySet<string> = new Set(['id', 'stacks', 'duration']);
const VALID_RELIC_INSTANCE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'active',
  'charges',
  'maxCharges',
  'triggeredCount',
]);
const VALID_BATTLE_KEYS: ReadonlySet<string> = new Set([
  'turn',
  'encounterId',
  'enemies',
  'enemyIntents',
  'enemyEnrageStacks',
  'enemyShieldBroken',
  'enemyAdvantageHits',
  'skillCooldowns',
  'pactAttempts',
  'maxPactAttempts',
  'pactTargetUid',
  'pactFactors',
  'awaitingAction',
  'isBoss',
  'triggeredOnceKeys',
  'brokenEnemyUids',
  'enemyAdvantageHitsByUid',
  'hostilityReliefByUid',
  'bossState',
  'eliteTrialId',
  'eliteTrialKind',
  'eliteTrialRewardKind',
  'allowEvade',
]);
const VALID_ENEMY_INTENT_KEYS: ReadonlySet<string> = new Set([
  'actorUid',
  'skillId',
  'targetSide',
  'targetRow',
  'estimatedDamage',
]);
const VALID_PACT_FACTORS_KEYS: ReadonlySet<string> = new Set([
  'weakness',
  'sameClanCount',
  'hostility',
  'chanceBp',
  'breakdown',
  'bondCondition',
  'conditionMet',
]);
const VALID_BOND_CONDITION_KEYS: ReadonlySet<string> = new Set(['kind', 'value']);
const VALID_RUN_STATS_KEYS: ReadonlySet<string> = new Set([
  'stepsTaken',
  'battlesWon',
  'pactsAttempted',
  'pactsSucceeded',
  'newlyPactedSpeciesIds',
  'encountersAvoided',
  'creaturesLost',
  'damageDealt',
  'damageTaken',
  'maxFloorReached',
  'deathFloor',
  'deathCause',
]);
const VALID_ROOM_KEYS: ReadonlySet<string> = new Set([
  'id',
  'x',
  'y',
  'width',
  'height',
  'center',
  'kind',
]);
const VALID_ENCOUNTER_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'speciesId',
  'pos',
  'tier',
  'aiState',
  'aggroRadius',
  'resolved',
  'disengageGraceSteps',
]);
const VALID_SHRINE_NODE_KEYS: ReadonlySet<string> = new Set(['id', 'pos', 'claimed']);
const VALID_SANCTUARY_NODE_KEYS: ReadonlySet<string> = new Set(['id', 'pos', 'used']);
const VALID_VAULT_NODE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'pos',
  'opened',
  'alertRadius',
]);
const VALID_SHRINE_OFFER_KEYS: ReadonlySet<string> = new Set(['shrineId', 'relicIds']);
const VALID_SIM_EVENT_KEYS_BY_TYPE: Readonly<Record<string, ReadonlySet<string>>> = {
  run_started: new Set(['type', 'seed', 'starterSpeciesIds']),
  run_restarted: new Set(['type', 'seed']),
  phase_changed: new Set(['type', 'from', 'to']),
  moved: new Set(['type', 'dir', 'from', 'to', 'floor']),
  move_blocked: new Set(['type', 'dir', 'pos']),
  encounter_moved: new Set(['type', 'encounterId', 'from', 'to', 'aiState']),
  encounter_triggered: new Set(['type', 'encounterId', 'speciesId', 'tier', 'initiatedBy']),
  encounters_dispersed: VALID_ENCOUNTERS_DISPERSED_EVENT_KEYS,
  shrine_claimed: new Set(['type', 'shrineId', 'pos']),
  sanctuary_entered: new Set(['type', 'sanctuaryId', 'pos']),
  sanctuary_resolved: new Set(['type', 'sanctuaryId', 'choice', 'hostilityDelta']),
  vault_entered: new Set(['type', 'vaultId', 'pos', 'alertRadius']),
  vault_resolved: new Set([
    'type',
    'vaultId',
    'choice',
    'relicId',
    'healed',
    'hostilityDelta',
    'alertedEncounterIds',
  ]),
  altar_entered: VALID_ALTAR_ENTERED_EVENT_KEYS,
  altar_resolved: VALID_ALTAR_RESOLVED_EVENT_KEYS,
  elite_trial_entered: VALID_ELITE_TRIAL_ENTERED_EVENT_KEYS,
  elite_trial_resolved: VALID_ELITE_TRIAL_RESOLVED_EVENT_KEYS,
  secret_room_revealed: VALID_SECRET_ROOM_REVEALED_EVENT_KEYS,
  secret_room_claimed: VALID_SECRET_ROOM_CLAIMED_EVENT_KEYS,
  trap_triggered: VALID_TRAP_TRIGGERED_EVENT_KEYS,
  corrode_tide_surge: VALID_CORRODE_TIDE_SURGE_EVENT_KEYS,
  stele_brazier_ignited: VALID_STELE_BRAZIER_IGNITED_EVENT_KEYS,
  courtyard_hearth_kindled: VALID_COURTYARD_HEARTH_KINDLED_EVENT_KEYS,
  waited: new Set(['type', 'tick']),
  interacted: new Set(['type', 'floor', 'pos']),
  floor_descended: new Set(['type', 'floor', 'isBossFloor']),
  boss_appeared: new Set(['type', 'encounterId', 'speciesId', 'floor']),
  attack_resolved: new Set([
    'type',
    'actorUid',
    'targetUid',
    'skillId',
    'damage',
    'relation',
    'isCrit',
    'blockedByShield',
  ]),
  heal_resolved: new Set(['type', 'actorUid', 'targetUid', 'amount', 'resultingHp']),
  attack_missed: new Set(['type', 'actorUid', 'targetUid', 'skillId']),
  shield_broken: new Set(['type', 'targetUid']),
  weakness_applied: new Set(['type', 'targetUid', 'stacks', 'totalWeakness']),
  status_applied: new Set(['type', 'targetUid', 'statusId', 'stacks']),
  status_damage: new Set([
    'type',
    'targetUid',
    'statusId',
    'damage',
    'blockedByShield',
    'remainingHp',
    'stacks',
  ]),
  active_switched: new Set(['type', 'fromIndex', 'toIndex']),
  pact_attempted: new Set(['type', 'speciesId', 'targetUid', 'chanceBp']),
  pact_resolved: new Set(['type', 'speciesId', 'succeeded', 'chanceBp', 'enraged']),
  unit_fainted: new Set(['type', 'uid', 'side']),
  fled: new Set(['type', 'succeeded', 'hostilityDelta']),
  battle_reward_offered: VALID_BATTLE_REWARD_OFFERED_EVENT_KEYS,
  battle_reward_claimed: VALID_BATTLE_REWARD_CLAIMED_EVENT_KEYS,
  battle_reward_skipped: VALID_BATTLE_REWARD_SKIPPED_EVENT_KEYS,
  reward_chosen: new Set(['type', 'optionIndex']),
  action_ignored: new Set(['type', 'inputType', 'reason']),
  boss_phase_changed: VALID_BOSS_PHASE_CHANGED_EVENT_KEYS,
  boss_charge_started: VALID_BOSS_CHARGE_STARTED_EVENT_KEYS,
  boss_charge_interrupted: VALID_BOSS_CHARGE_INTERRUPTED_EVENT_KEYS,
  boss_ultimate_unleashed: VALID_BOSS_ULTIMATE_UNLEASHED_EVENT_KEYS,
  boss_summoned: VALID_BOSS_SUMMONED_EVENT_KEYS,
  boss_element_shifted: VALID_BOSS_ELEMENT_SHIFTED_EVENT_KEYS,
  boss_defeated: VALID_BOSS_DEFEATED_EVENT_KEYS,
};

const MAX_BOUNDED_UNIT_STAT = 100_000_000;
const MAX_DEATH_CAUSE_LENGTH = 160;

function isValidPoint(value: unknown): value is { readonly x: number; readonly y: number } {
  return (
    isPlainRecord(value) &&
    Object.keys(value).length === 2 &&
    isSafeInt(value['x']) &&
    isSafeInt(value['y'])
  );
}

function isPointInBounds(value: unknown, width: number, height: number): boolean {
  return (
    isValidPoint(value) &&
    value.x >= 0 &&
    value.x < width &&
    value.y >= 0 &&
    value.y < height
  );
}

function isInteriorPointInBounds(
  value: unknown,
  width: number,
  height: number,
): value is { readonly x: number; readonly y: number } {
  return (
    isValidPoint(value) &&
    value.x >= 1 &&
    value.x <= width - 2 &&
    value.y >= 1 &&
    value.y <= height - 2
  );
}

const MAX_META_SAVE_CHARS = 256 * 1024;
const MAX_RUN_SAVE_CHARS = 1024 * 1024;
const MAX_DUNGEON_DIM = 128;
const MAX_ROOMS = 256;
const MAX_ENCOUNTERS = 256;
const MAX_ENCOUNTER_DISENGAGE_GRACE_STEPS_SAVE = 3;
const MAX_SHRINES = 256;
const MAX_SANCTUARIES = 64;
const MAX_VAULTS = 4;
const MAX_VAULT_ALERT_RADIUS = 64;
const MAX_VAULT_PLUNDER_HOSTILITY_DELTA = 8;
const MAX_ALTARS = 4;
const MIN_ALTAR_HP_COST_PCT = 10;
const MAX_ALTAR_HP_COST_PCT = 40;
const MAX_ALTAR_VISION_RADIUS_SAVE = 10;
const MAX_ELITE_TRIALS = 4;
const ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_SAVE = 1500;
const MAX_ELITE_TRIAL_HOSTILITY_RELIEF_SAVE = 15;
const MAX_SECRET_ROOMS = 4;
const MAX_SECRET_ROOM_CHAMBER_TILES = 64;
const MAX_SECRET_ROOM_HOSTILITY_RELIEF_SAVE = 15;
const MAX_SECRET_ROOM_LORE_HOSTILITY_RELIEF_SAVE = 10;
const MAX_TRAPS = 16;
const MAX_TRAP_DAMAGE = 20;
const MAX_TRAP_CHARGE_GAINED = 1;
const MAX_TRAP_HOSTILITY_DELTA = 10;
const MAX_FLOOR_THEME_TURN = 1_000_000;
const MAX_COURTYARD_HEARTHS = 3;
const COURTYARD_HEARTH_KINDLED_RADIUS_SAVE = 5;
const COURTYARD_HEARTH_EMBER_RADIUS_SAVE = 2;
const COURTYARD_HEARTH_KINDLED_TURNS_SAVE = 8;
const MAX_STELE_BRAZIERS = 3;
const STELE_BRAZIER_LIGHT_RADIUS_SAVE = 6;
const STELE_BRAZIER_ALERT_RADIUS_SAVE = 7;
const STELE_BRAZIER_DURATION_TURNS_SAVE = 6;
const MAX_PATROL_LANTERNS = 2;
const PATROL_LANTERN_LIGHT_RADIUS = 3;
const CORRODE_TIDE_PERIOD = 4;
const MAX_CORRODE_TIDE_SURGE_DAMAGE = 10;
const MAX_BATTLE_ENEMIES = 16;
const MAX_STARTING_RELICS = 4;
const MAX_LAST_EVENTS = 512;
const MAX_UNIT_STATUSES = 32;
const MAX_STATUS_STACKS_SAVE = 99;
const MAX_PENDING_ECHO_STACKS_SAVE = 1_000_000;
const MAX_SKILL_COOLDOWNS = 64;
const MAX_ONCE_KEYS = 256;
const DEFAULT_BASE_PACT_BP_SAVE = 2500;
const WEAKNESS_PACT_BP_SAVE = 800;
const SAME_CLAN_PACT_BP_SAVE = 800;
const HOSTILITY_PENALTY_BP_SAVE = 50;
const MIN_PACT_BP_SAVE = 500;
const MAX_PACT_BP_SAVE = 9500;
const MAX_PACT_BONUS_BP_SAVE = 5000;

const KNOWN_SPECIES_BY_ID: ReadonlyMap<string, SpeciesDef> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp]),
);
const KNOWN_RELICS_BY_ID: ReadonlyMap<string, RelicDef> = new Map(
  CONTENT_PACK.relics.map((r) => [r.id, r]),
);
const KNOWN_AFFIXES_BY_ID: ReadonlyMap<string, AffixDef> = new Map(
  CONTENT_PACK.affixes.map((a) => [a.id, a]),
);
const KNOWN_SKILLS_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);
const MAX_ENCOUNTER_ENTRY_WEIGHT_SAVE = 200;

function clampEncounterEntryWeightForSave(weight: number): number {
  if (!Number.isFinite(weight) || weight <= 0) {
    return 0;
  }
  return Math.max(1, Math.min(MAX_ENCOUNTER_ENTRY_WEIGHT_SAVE, Math.floor(weight)));
}

function resolveContentPackEffectiveEncounterFloorForSave(
  floorIndex: number,
  tierFilter?: string,
  encounters: readonly FloorEncounterEntry[] = CONTENT_PACK.encounters,
): number {
  let maxEncounterFloor = -Infinity;
  for (const entry of encounters) {
    if (tierFilter !== undefined && entry.tier !== tierFilter) {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    if (
      speciesId.length === 0 ||
      !Number.isFinite(entry.weight) ||
      entry.weight <= 0 ||
      !Number.isFinite(entry.floorMin) ||
      !Number.isFinite(entry.floorMax)
    ) {
      continue;
    }
    if (floorIndex >= entry.floorMin && floorIndex <= entry.floorMax) {
      return floorIndex;
    }
    if (entry.floorMax > maxEncounterFloor) {
      maxEncounterFloor = entry.floorMax;
    }
  }
  return Number.isFinite(maxEncounterFloor)
    ? Math.min(floorIndex, maxEncounterFloor)
    : floorIndex;
}

function hashEncounterSelectionUint32ForSave(
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): number {
  let h = 0x811c9dc5;
  const mixUint32 = (value: number): void => {
    const u = value >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 24) & 0xff), 0x01000193) >>> 0;
  };
  const mixString = (text: string): void => {
    mixUint32(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
      h = Math.imul(h ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
    }
  };
  mixUint32(Number.isFinite(seed) ? (seed | 0) >>> 0 : 0);
  mixUint32(Number.isFinite(floor) ? (floor | 0) >>> 0 : 0);
  mixString(encounterId);
  mixString(tier);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function encounterEntryCanonicalKeyForSave(entry: FloorEncounterEntry): string {
  const slotsKey =
    entry.enemySlots !== undefined && entry.enemySlots.length > 0
      ? entry.enemySlots
          .map(
            (slot) =>
              `${slot.speciesId.trim()}:${slot.row}:${String(Math.floor(slot.levelScaleBp ?? 0))}:${String(Math.floor(slot.extraShield ?? 0))}`,
          )
          .join(',')
      : '';
  const floorMinKey = String(Math.max(0, Math.floor(entry.floorMin))).padStart(6, '0');
  const floorMaxKey = String(Math.max(0, Math.floor(entry.floorMax))).padStart(6, '0');
  const weightKey = String(clampEncounterEntryWeightForSave(entry.weight)).padStart(6, '0');
  const allowEvadeKey = entry.allowEvade === false ? '0' : '1';
  return [
    floorMinKey,
    floorMaxKey,
    entry.speciesId.trim(),
    entry.tier,
    entry.encounterId?.trim() ?? '',
    slotsKey,
    entry.partnerSpeciesId?.trim() ?? '',
    weightKey,
    allowEvadeKey,
  ].join('\u0000');
}

function pickWeightedEncounterEntryForSave(
  entries: readonly FloorEncounterEntry[],
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): FloorEncounterEntry | undefined {
  if (entries.length === 0) {
    return undefined;
  }
  const weighted: Array<{
    readonly entry: FloorEncounterEntry;
    readonly weight: number;
    readonly key: string;
  }> = [];
  let totalWeight = 0;
  for (const entry of entries) {
    const weight = clampEncounterEntryWeightForSave(entry.weight);
    if (weight <= 0) {
      continue;
    }
    weighted.push({ entry, weight, key: encounterEntryCanonicalKeyForSave(entry) });
    totalWeight += weight;
  }
  if (weighted.length === 0 || totalWeight <= 0) {
    return undefined;
  }
  if (weighted.length === 1) {
    return weighted[0]!.entry;
  }
  weighted.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const roll = hashEncounterSelectionUint32ForSave(seed, floor, encounterId, tier) % totalWeight;
  let cumulative = 0;
  for (const item of weighted) {
    cumulative += item.weight;
    if (roll < cumulative) {
      return item.entry;
    }
  }
  return weighted[weighted.length - 1]!.entry;
}

function speciesMultisetKey(speciesIds: readonly string[]): string {
  return [...speciesIds]
    .map((id) => id.trim())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join('\u0000');
}

/**
 * Mirrors `src/sim/index.ts` (`resolveEncounterWithSlots` / `enterBattle`) against `CONTENT_PACK`
 * to determine whether a regular map battle MUST carry `allowEvade: false`.
 * Intentionally one-way: blocks cheat-stripping on mandatory `CONTENT_PACK` encounters while preserving
 * custom `ContentPack` `allowEvade: false` saves (locked by `tests/r44-allow-evade-contract.test.ts:283`).
 */
function doesContentPackEncounterRequireNoEvade(
  floor: number,
  seed: number,
  encounter: { readonly id: string; readonly speciesId: string; readonly tier: string },
  enemies: readonly { readonly uid: string; readonly speciesId: string }[],
  encounters: readonly FloorEncounterEntry[] = CONTENT_PACK.encounters,
): boolean {
  const leadSpeciesId = encounter.speciesId.trim();
  const effectiveFloor = resolveContentPackEffectiveEncounterFloorForSave(
    floor,
    undefined,
    encounters,
  );
  const activeWithSlots = encounters.filter(
    (entry) =>
      entry.floorMin <= effectiveFloor &&
      effectiveFloor <= entry.floorMax &&
      entry.speciesId.trim() === leadSpeciesId &&
      clampEncounterEntryWeightForSave(entry.weight) > 0 &&
      entry.enemySlots !== undefined &&
      entry.enemySlots.length > 0,
  );

  let matchedTier = encounter.tier;
  let matchingEntries = activeWithSlots.filter((entry) => entry.tier === encounter.tier);
  if (matchingEntries.length === 0 && encounter.tier === 'boss') {
    const eliteFallback = activeWithSlots.filter((entry) => entry.tier === 'elite');
    if (eliteFallback.length > 0) {
      matchedTier = 'elite';
      matchingEntries = eliteFallback;
    } else {
      const clampedBossFloor = resolveContentPackEffectiveEncounterFloorForSave(
        floor,
        'boss',
        encounters,
      );
      if (clampedBossFloor !== effectiveFloor) {
        const clampedBossEntries = encounters.filter(
          (entry) =>
            entry.tier === 'boss' &&
            entry.floorMin <= clampedBossFloor &&
            clampedBossFloor <= entry.floorMax &&
            entry.speciesId.trim() === leadSpeciesId &&
            clampEncounterEntryWeightForSave(entry.weight) > 0 &&
            entry.enemySlots !== undefined &&
            entry.enemySlots.length > 0,
        );
        if (clampedBossEntries.length > 0) {
          matchedTier = 'boss';
          matchingEntries = clampedBossEntries;
        }
      }
      if (matchingEntries.length === 0) {
        const commonFallback = activeWithSlots.filter((entry) => entry.tier === 'common');
        if (commonFallback.length > 0) {
          matchedTier = 'common';
          matchingEntries = commonFallback;
        }
      }
    }
  }

  if (matchingEntries.length === 0) {
    return false;
  }
  if (matchingEntries.every((entry) => entry.allowEvade === false)) {
    return true;
  }
  if (!matchingEntries.some((entry) => entry.allowEvade === false)) {
    return false;
  }

  // Mixed pool (e.g. Floor 5 common species appearing in both pure-F5 `allowEvade: false` and F4..5 evadable entries):
  // verify both the spawned non-summon enemy slots and the deterministic `(seed, floor, encounterId, tier)` selection.
  const nonSummonEnemyKey = speciesMultisetKey(
    enemies.filter((e) => !e.uid.startsWith('enemy_summon_')).map((e) => e.speciesId),
  );
  const slotMatched = matchingEntries.filter(
    (entry) =>
      entry.enemySlots !== undefined &&
      speciesMultisetKey(entry.enemySlots.map((slot) => slot.speciesId)) === nonSummonEnemyKey,
  );
  if (slotMatched.length > 0 && slotMatched.every((entry) => entry.allowEvade === false)) {
    return true;
  }

  const deterministicEntry = pickWeightedEncounterEntryForSave(
    matchingEntries,
    seed,
    floor,
    encounter.id,
    matchedTier,
  );
  return deterministicEntry?.allowEvade === false;
}
const KNOWN_NON_STANDARD_DIFFICULTY_IDS: ReadonlySet<string> = new Set(
  resolvePackDifficulties(CONTENT_PACK)
    .map((d) => d.id)
    .filter((id) => id !== 'standard'),
);
const KNOWN_STARTING_RELIC_IDS: ReadonlySet<string> = new Set(
  [...resolvePackUnlockRules(CONTENT_PACK), ...DEFAULT_UNLOCK_RULES]
    .filter(
      (
        rule,
      ): rule is UnlockRuleDef & {
        readonly reward: { readonly kind: 'starting_relic'; readonly relicId: string };
      } => rule.reward.kind === 'starting_relic',
    )
    .map((rule) => rule.reward.relicId)
    .filter((id) => KNOWN_RELICS_BY_ID.has(id)),
);

interface ContentLookupContext {
  readonly isCustom: boolean;
  readonly pack: ContentPack;
  readonly skillsById: ReadonlyMap<string, SkillDef>;
  readonly relicsById: ReadonlyMap<string, RelicDef>;
  readonly affixesById: ReadonlyMap<string, AffixDef>;
  readonly speciesById: ReadonlyMap<string, SpeciesDef>;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
  readonly knownBattleRewardRelicIds: ReadonlySet<string>;
  readonly relicsList: readonly RelicDef[];
  readonly encountersList: readonly FloorEncounterEntry[];
  readonly startingRelicIds: ReadonlySet<string>;
  readonly nonStandardDifficultyIds: ReadonlySet<string>;
}

const DEFAULT_CONTENT_LOOKUPS: ContentLookupContext = {
  isCustom: false,
  pack: CONTENT_PACK,
  skillsById: KNOWN_SKILLS_BY_ID,
  relicsById: KNOWN_RELICS_BY_ID,
  affixesById: KNOWN_AFFIXES_BY_ID,
  speciesById: KNOWN_SPECIES_BY_ID,
  knownSpeciesIds: undefined,
  knownAffixIds: KNOWN_AFFIX_IDS,
  knownRelicIds: KNOWN_RELIC_IDS,
  knownBattleRewardRelicIds: KNOWN_RELIC_IDS,
  relicsList: CONTENT_PACK.relics,
  encountersList: CONTENT_PACK.encounters,
  startingRelicIds: KNOWN_STARTING_RELIC_IDS,
  nonStandardDifficultyIds: KNOWN_NON_STANDARD_DIFFICULTY_IDS,
};

function buildSafeIdMap<T extends { readonly id: string }>(
  rawList: readonly T[],
): ReadonlyMap<string, T> {
  const map = new Map<string, T>();
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i]!;
    // Match sim/progression first-wins parity on duplicate IDs
    if (isValidNonEmptyId(item.id) && !map.has(item.id)) {
      map.set(item.id, item);
    }
  }
  return map;
}

function resolveContentLookupContext(content?: ContentPack): ContentLookupContext | null {
  if (content === undefined || content === CONTENT_PACK) {
    return DEFAULT_CONTENT_LOOKUPS;
  }
  try {
    return resolveCustomContentLookupContext(content);
  } catch {
    return null;
  }
}

function resolveCustomContentLookupContext(content: ContentPack): ContentLookupContext | null {
  // Single-source structural validation shared with chronicle.ts (zero validator drift)
  if (!isValidCustomContentPackStructure(content)) {
    return null;
  }
  const skillsById = buildSafeIdMap<SkillDef>(content.skills);
  const relicsById = buildSafeIdMap<RelicDef>(content.relics);
  const affixesById = buildSafeIdMap<AffixDef>(content.affixes);
  const speciesById = buildSafeIdMap<SpeciesDef>(content.species);

  const knownSpeciesIds = new Set(speciesById.keys());
  const knownAffixIds = new Set(affixesById.keys());
  // Mirror sim/index.ts buildBattleRewardRelicIds (.trim() + highest-rarity-wins on raw content.relics)
  const knownBattleRewardRelicIds = new Set<string>();
  for (const relic of content.relics) {
    const trimmed = relic.id.trim();
    if (trimmed.length > 0 && !isUnsafeKey(trimmed)) {
      knownBattleRewardRelicIds.add(trimmed);
    }
  }
  const knownRelicIds = new Set<string>(relicsById.keys());
  for (const id of knownBattleRewardRelicIds) {
    knownRelicIds.add(id);
  }
  const startingRelicIds = new Set(
    [...resolvePackUnlockRules(content), ...DEFAULT_UNLOCK_RULES]
      .filter(
        (
          rule,
        ): rule is UnlockRuleDef & {
          readonly reward: { readonly kind: 'starting_relic'; readonly relicId: string };
        } => rule.reward.kind === 'starting_relic',
      )
      .map((rule) => rule.reward.relicId)
      .filter((id) => relicsById.has(id)),
  );
  const nonStandardDifficultyIds = new Set(
    resolvePackDifficulties(content)
      .map((d) => d.id)
      .filter((id) => id !== 'standard'),
  );

  return {
    isCustom: true,
    pack: content,
    skillsById,
    relicsById,
    affixesById,
    speciesById,
    knownSpeciesIds,
    knownAffixIds,
    knownRelicIds,
    knownBattleRewardRelicIds,
    relicsList: content.relics,
    encountersList: content.encounters,
    startingRelicIds,
    nonStandardDifficultyIds,
  };
}
const FALLBACK_STARTER_SPECIES_IDS: ReadonlySet<string> = new Set([
  'starter_echo',
  'starter_corrode',
  'starter_ember',
  'starter_seal',
]);
const FALLBACK_ENCOUNTER_SPECIES_IDS: ReadonlySet<string> = new Set([
  'wild_corrode_01',
  'wild_seal_01',
  'wild_echo_01',
  'wild_ember_01',
  'boss_ruin_warden',
]);
const VALID_STATUS_IDS: ReadonlySet<string> = new Set([
  'corrode',
  'seal',
  'echo',
  'ember',
  'vulnerable',
  'charge_lock',
  'pending_echo',
  'weakness',
]);
const WUXING_ADVANTAGE_TARGET_SAVE: Readonly<Record<string, string>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const FNV1A64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A64_PRIME = 0x100000001b3n;
const FNV1A64_MASK = 0xffffffffffffffffn;

class Fnv1a64Hasher {
  private hash = FNV1A64_OFFSET_BASIS;

  private updateByte(byte: number): void {
    this.hash = ((this.hash ^ BigInt(byte & 0xff)) * FNV1A64_PRIME) & FNV1A64_MASK;
  }

  public updateAscii(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      this.updateByte(text.charCodeAt(i) & 0xff);
    }
  }

  public updateUtf16(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      this.updateByte(code & 0xff);
      this.updateByte((code >>> 8) & 0xff);
    }
  }

  public digestHex(): string {
    return this.hash.toString(16).padStart(16, '0');
  }
}

const HASH_READ_FAILED = Symbol('meta_hash_read_failed');
const MAX_META_HASH_DEPTH = 64;
const MAX_META_HASH_ARRAY_LEN = 65536;
const MAX_META_HASH_OBJECT_KEYS = 8192;
const MAX_META_HASH_NODES = 200_000;

function safeReadHashProp(obj: unknown, key: string): unknown {
  if (obj == null || typeof obj !== 'object') {
    return HASH_READ_FAILED;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return HASH_READ_FAILED;
  }
}

function feedCanonicalMetaValue(
  value: unknown,
  hasher: Fnv1a64Hasher,
  ancestors: Set<object>,
  depth: number,
  budget: { nodes: number },
): boolean {
  if (depth > MAX_META_HASH_DEPTH) {
    return false;
  }
  budget.nodes += 1;
  if (budget.nodes > MAX_META_HASH_NODES) {
    return false;
  }
  if (value === null) {
    hasher.updateAscii('N;');
    return true;
  }
  switch (typeof value) {
    case 'undefined':
      hasher.updateAscii('U;');
      return true;
    case 'boolean':
      hasher.updateAscii(value ? 'B1;' : 'B0;');
      return true;
    case 'number': {
      const normalized = !Number.isFinite(value) || Object.is(value, -0) ? 0 : value;
      hasher.updateAscii(`D${String(normalized)};`);
      return true;
    }
    case 'string':
      hasher.updateAscii(`S${String(value.length)}:`);
      hasher.updateUtf16(value);
      hasher.updateAscii(';');
      return true;
    case 'object': {
      if (ancestors.has(value)) {
        return false;
      }
      ancestors.add(value);
      try {
        let isArr: boolean;
        try {
          isArr = Array.isArray(value);
        } catch {
          return false;
        }
        if (isArr) {
          const arr = value as readonly unknown[];
          let len: unknown;
          try {
            len = arr.length;
          } catch {
            return false;
          }
          if (
            typeof len !== 'number' ||
            !Number.isSafeInteger(len) ||
            len < 0 ||
            len > MAX_META_HASH_ARRAY_LEN
          ) {
            return false;
          }
          hasher.updateAscii(`A${String(len)}[`);
          for (let i = 0; i < len; i += 1) {
            let elem: unknown;
            try {
              elem = Object.prototype.hasOwnProperty.call(arr, i) ? arr[i] : undefined;
            } catch {
              return false;
            }
            if (!feedCanonicalMetaValue(elem, hasher, ancestors, depth + 1, budget)) {
              return false;
            }
            hasher.updateAscii(',');
          }
          hasher.updateAscii(']');
          return true;
        }
        const record = value as Record<string, unknown>;
        let rawKeys: string[];
        try {
          rawKeys = Object.keys(record);
        } catch {
          return false;
        }
        if (rawKeys.length > MAX_META_HASH_OBJECT_KEYS) {
          return false;
        }
        rawKeys.sort(compareCodeUnits);
        const entries: Array<readonly [string, unknown]> = [];
        for (let i = 0; i < rawKeys.length; i += 1) {
          const key = rawKeys[i]!;
          let propVal: unknown;
          try {
            if (!Object.prototype.hasOwnProperty.call(record, key)) {
              continue;
            }
            propVal = record[key];
          } catch {
            return false;
          }
          if (propVal !== undefined) {
            entries.push([key, propVal]);
          }
        }
        hasher.updateAscii(`O${String(entries.length)}{`);
        for (let i = 0; i < entries.length; i += 1) {
          const [key, propVal] = entries[i]!;
          hasher.updateAscii(`K${String(key.length)}:`);
          hasher.updateUtf16(key);
          hasher.updateAscii('=');
          if (!feedCanonicalMetaValue(propVal, hasher, ancestors, depth + 1, budget)) {
            return false;
          }
          hasher.updateAscii(',');
        }
        hasher.updateAscii('}');
        return true;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      hasher.updateAscii('X;');
      return true;
  }
}

export interface MetaHashInput {
  readonly schemaVersion?: number;
  readonly codex: CodexSnapshot;
  readonly unlockedRelicIds: readonly string[];
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
  readonly unlockedStarterIds: readonly string[];
  readonly unlockedStartingRelicIds: readonly string[];
  readonly unlockedDifficultyIds: readonly string[];
  readonly unlockedRuleIds: readonly string[];
  readonly selectedStarterIds: readonly string[];
  readonly selectedStartingRelicId: string | null;
  readonly selectedDifficultyId: string;
  readonly lastRunSummary: HubLastRunSummary | null;
  readonly lastRunUnlocks: readonly MetaUnlockNotice[];
  readonly chronicle?: readonly RunChronicleEntry[];
  readonly difficultyRecords?: DifficultyRecordsMap;
}

function isSortedCodeUnits(list: readonly string[]): boolean {
  for (let i = 1; i < list.length; i += 1) {
    if (compareCodeUnits(list[i - 1]!, list[i]!) > 0) {
      return false;
    }
  }
  return true;
}

function canonicalizeUnlockedRelicsForHash(
  raw: unknown,
  canonicalize: boolean,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (!canonicalize) {
    return { ok: true, value: raw };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(raw);
  } catch {
    return { ok: false };
  }
  if (!isArr) {
    return { ok: true, value: raw };
  }
  let len: unknown;
  try {
    len = (raw as readonly unknown[]).length;
  } catch {
    return { ok: false };
  }
  if (
    typeof len !== 'number' ||
    !Number.isSafeInteger(len) ||
    len < 0 ||
    len > MAX_META_HASH_ARRAY_LEN
  ) {
    return { ok: false };
  }
  const copy: unknown[] = [];
  let allStrings = true;
  for (let i = 0; i < len; i += 1) {
    let elem: unknown;
    try {
      elem = Object.prototype.hasOwnProperty.call(raw, i)
        ? (raw as readonly unknown[])[i]
        : undefined;
    } catch {
      return { ok: false };
    }
    if (typeof elem !== 'string') {
      allStrings = false;
    }
    copy.push(elem);
  }
  if (allStrings) {
    (copy as string[]).sort(compareCodeUnits);
  }
  return { ok: true, value: copy };
}

function computeMetaHashInternal(meta: MetaHashInput, canonicalizeUnlockedRelics: boolean): string {
  if (meta == null || typeof meta !== 'object') {
    return '';
  }
  const rawCodex = safeReadHashProp(meta, 'codex');
  const rawUnlockedRelicIds = safeReadHashProp(meta, 'unlockedRelicIds');
  const rawBestFloor = safeReadHashProp(meta, 'bestFloor');
  const rawRunsCompleted = safeReadHashProp(meta, 'runsCompleted');
  const rawRunsAttempted = safeReadHashProp(meta, 'runsAttempted');
  const rawUnlockedStarterIds = safeReadHashProp(meta, 'unlockedStarterIds');
  const rawUnlockedStartingRelicIds = safeReadHashProp(meta, 'unlockedStartingRelicIds');
  const rawUnlockedDifficultyIds = safeReadHashProp(meta, 'unlockedDifficultyIds');
  const rawUnlockedRuleIds = safeReadHashProp(meta, 'unlockedRuleIds');
  const rawSelectedStarterIds = safeReadHashProp(meta, 'selectedStarterIds');
  const rawSelectedStartingRelicId = safeReadHashProp(meta, 'selectedStartingRelicId');
  const rawSelectedDifficultyId = safeReadHashProp(meta, 'selectedDifficultyId');
  const rawLastRunSummary = safeReadHashProp(meta, 'lastRunSummary');
  const rawLastRunUnlocks = safeReadHashProp(meta, 'lastRunUnlocks');
  const rawChronicle = safeReadHashProp(meta, 'chronicle');
  const rawDifficultyRecords = safeReadHashProp(meta, 'difficultyRecords');
  if (
    rawCodex === HASH_READ_FAILED ||
    rawUnlockedRelicIds === HASH_READ_FAILED ||
    rawBestFloor === HASH_READ_FAILED ||
    rawRunsCompleted === HASH_READ_FAILED ||
    rawRunsAttempted === HASH_READ_FAILED ||
    rawUnlockedStarterIds === HASH_READ_FAILED ||
    rawUnlockedStartingRelicIds === HASH_READ_FAILED ||
    rawUnlockedDifficultyIds === HASH_READ_FAILED ||
    rawUnlockedRuleIds === HASH_READ_FAILED ||
    rawSelectedStarterIds === HASH_READ_FAILED ||
    rawSelectedStartingRelicId === HASH_READ_FAILED ||
    rawSelectedDifficultyId === HASH_READ_FAILED ||
    rawLastRunSummary === HASH_READ_FAILED ||
    rawLastRunUnlocks === HASH_READ_FAILED ||
    rawChronicle === HASH_READ_FAILED ||
    rawDifficultyRecords === HASH_READ_FAILED
  ) {
    return '';
  }
  const relicsCanonical = canonicalizeUnlockedRelicsForHash(
    rawUnlockedRelicIds,
    canonicalizeUnlockedRelics,
  );
  if (!relicsCanonical.ok) {
    return '';
  }
  const canonicalBody = {
    schemaVersion: META_SCHEMA_VERSION,
    codex: rawCodex,
    unlockedRelicIds: relicsCanonical.value,
    bestFloor: rawBestFloor,
    runsCompleted: rawRunsCompleted,
    runsAttempted: rawRunsAttempted,
    unlockedStarterIds: rawUnlockedStarterIds,
    unlockedStartingRelicIds: rawUnlockedStartingRelicIds,
    unlockedDifficultyIds: rawUnlockedDifficultyIds,
    unlockedRuleIds: rawUnlockedRuleIds,
    selectedStarterIds: rawSelectedStarterIds,
    selectedStartingRelicId: rawSelectedStartingRelicId,
    selectedDifficultyId: rawSelectedDifficultyId,
    lastRunSummary: rawLastRunSummary,
    lastRunUnlocks: rawLastRunUnlocks,
    ...(rawChronicle !== undefined ? { chronicle: rawChronicle } : {}),
    ...(rawDifficultyRecords !== undefined ? { difficultyRecords: rawDifficultyRecords } : {}),
  };
  const hasher = new Fnv1a64Hasher();
  const ok = feedCanonicalMetaValue(canonicalBody, hasher, new Set<object>(), 0, { nodes: 0 });
  return ok ? hasher.digestHex() : '';
}

export function computeMetaHash(meta: MetaHashInput): string {
  return computeMetaHashInternal(meta, true);
}

function isValidStatusEffect(value: unknown): value is { readonly id: string } {
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_STATUS_EFFECT_KEYS) ||
    !isValidNonEmptyId(value['id']) ||
    !VALID_STATUS_IDS.has(value['id'])
  ) {
    return false;
  }
  const maxStacks =
    value['id'] === 'pending_echo' ? MAX_PENDING_ECHO_STACKS_SAVE : MAX_STATUS_STACKS_SAVE;
  return (
    isBoundedPositiveInt(value['stacks'], maxStacks) &&
    isBoundedNonNegInt(value['duration'], MAX_STATUS_STACKS_SAVE)
  );
}

interface ValidatedCreatureShape {
  readonly uid: string;
  readonly speciesId: string;
  readonly element: string;
  readonly clan: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
  readonly row: string;
  readonly level: number;
  readonly weakness: number;
  readonly hostility: number;
  readonly skillIds: readonly string[];
  readonly affixes: readonly string[];
  readonly statuses: readonly { readonly id: string; readonly stacks: number; readonly duration: number }[];
  readonly powerScaleBp?: number;
}

function isValidCreatureInstance(
  value: unknown,
  allowFallbackStarters = false,
  allowFallbackEncounters = false,
  allowedElements?: ReadonlySet<string>,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
  speciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
  affixesById: ReadonlyMap<string, AffixDef> = KNOWN_AFFIXES_BY_ID,
): value is ValidatedCreatureShape {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_CREATURE_KEYS)) {
    return false;
  }
  const speciesId = value['speciesId'];
  const hp = value['hp'];
  const maxHp = value['maxHp'];
  const charge = value['charge'];
  const maxCharge = value['maxCharge'];
  const weakness = value['weakness'];
  const powerScaleBp = value['powerScaleBp'];
  const isFallbackStarter =
    allowFallbackStarters &&
    typeof speciesId === 'string' &&
    FALLBACK_STARTER_SPECIES_IDS.has(speciesId);
  const isFallbackEncounter =
    allowFallbackEncounters &&
    typeof speciesId === 'string' &&
    FALLBACK_ENCOUNTER_SPECIES_IDS.has(speciesId);
  if (
    !isValidNonEmptyId(value['uid']) ||
    !isValidNonEmptyId(speciesId) ||
    (!speciesById.has(speciesId) && !isFallbackStarter && !isFallbackEncounter) ||
    typeof value['element'] !== 'string' ||
    !VALID_ELEMENTS.has(value['element']) ||
    typeof value['clan'] !== 'string' ||
    !VALID_CLANS.has(value['clan']) ||
    typeof value['row'] !== 'string' ||
    !VALID_ROWS.has(value['row']) ||
    !isBoundedPositiveInt(value['level'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedNonNegInt(hp, MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedPositiveInt(maxHp, MAX_BOUNDED_UNIT_STAT) ||
    hp > maxHp ||
    !isBoundedNonNegInt(value['shield'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedPositiveInt(value['atk'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedNonNegInt(value['def'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedPositiveInt(value['spd'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedNonNegInt(charge, MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedPositiveInt(maxCharge, MAX_BOUNDED_UNIT_STAT) ||
    charge > maxCharge ||
    !isNonNegSafeInt(weakness) ||
    weakness > 5 ||
    !isBoundedNonNegInt(value['hostility'], MAX_BOUNDED_UNIT_STAT) ||
    !isValidSafeIdArray(value['skillIds'], false) ||
    (isFallbackStarter
      ? value['skillIds'].length !== 0
      : isFallbackEncounter
        ? value['skillIds'].length > 1 ||
          !value['skillIds'].every((id) => id === 'basic_strike')
        : value['skillIds'].length < 1 ||
          value['skillIds'].length > 8 ||
          !value['skillIds'].every((id) => id === 'basic_strike' || skillsById.has(id))) ||
    !isValidSafeIdArray(value['affixes'], true) ||
    (isFallbackEncounter && value['affixes'].length !== 0) ||
    !value['affixes'].every((id) => affixesById.has(id)) ||
    !Array.isArray(value['statuses']) ||
    value['statuses'].length > MAX_UNIT_STATUSES
  ) {
    return false;
  }
  const knownSpec = speciesById.get(speciesId);
  if (knownSpec !== undefined) {
    const element = value['element'];
    const elementAllowed =
      element === knownSpec.element ||
      (allowedElements !== undefined && allowedElements.has(element));
    if (!elementAllowed || value['clan'] !== knownSpec.clan) {
      return false;
    }
  }
  const seenStatusIds = new Set<string>();
  for (const status of value['statuses']) {
    if (!isValidStatusEffect(status) || seenStatusIds.has(status.id)) {
      return false;
    }
    seenStatusIds.add(status.id);
  }
  if (powerScaleBp !== undefined && !isBoundedPositiveInt(powerScaleBp, MAX_BOUNDED_UNIT_STAT)) {
    return false;
  }
  return true;
}

function isValidEnemyIntent(
  value: unknown,
  allowedBossUltimate?: {
    readonly bossUid: string;
    readonly ultimateId: string;
    readonly targetRow: 'front' | 'back' | 'all';
    readonly remainingTurns: number;
  },
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_ENEMY_INTENT_KEYS)) {
    return false;
  }
  const actorUid = value['actorUid'];
  const skillId = value['skillId'];
  const targetSide = value['targetSide'];
  const targetRow = value['targetRow'];
  if (allowedBossUltimate !== undefined && actorUid === allowedBossUltimate.bossUid) {
    const validEst =
      allowedBossUltimate.remainingTurns === 1
        ? isBoundedPositiveInt(value['estimatedDamage'])
        : value['estimatedDamage'] === 0;
    return (
      skillId === allowedBossUltimate.ultimateId &&
      targetSide === 'player' &&
      targetRow === allowedBossUltimate.targetRow &&
      validEst
    );
  }
  return (
    isValidNonEmptyId(actorUid) &&
    isValidNonEmptyId(skillId) &&
    (skillId === 'basic_strike' || skillsById.has(skillId)) &&
    (targetSide === 'player' || targetSide === 'enemy') &&
    (targetRow === 'front' || targetRow === 'back' || targetRow === 'all') &&
    isBoundedNonNegInt(value['estimatedDamage'])
  );
}

function hasOnlyAllowedRecordKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(record)) {
    if (isUnsafeKey(key) || !allowed.has(key) || record[key] === undefined) {
      return false;
    }
  }
  return true;
}

function hasExactRecordKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(record);
  return keys.length === allowed.size && hasOnlyAllowedRecordKeys(record, allowed);
}

function isValidCompactBossId(value: unknown): value is string {
  return (
    isValidNonEmptyId(value) &&
    value.length <= MAX_BOSS_ID_LEN_SAVE &&
    BOSS_COMPACT_ID_REGEX.test(value)
  );
}

function isValidBossInterruptKindList(value: unknown): value is readonly BossInterruptKind[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > VALID_BOSS_INTERRUPT_KINDS.size
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const kind of value) {
    if (typeof kind !== 'string' || !VALID_BOSS_INTERRUPT_KINDS.has(kind) || seen.has(kind)) {
      return false;
    }
    seen.add(kind);
  }
  return true;
}

function isValidBossChargeStateForSave(
  value: unknown,
  expectedSpec: RegisteredBossPhaseChargeSaveSpec,
): value is BossChargeState {
  if (!isPlainRecord(value) || !hasOnlyAllowedRecordKeys(value, VALID_BOSS_CHARGE_KEYS)) {
    return false;
  }
  const ultimateId = value['ultimateId'];
  const element = value['element'];
  const targetRow = value['targetRow'];
  const basePower = value['basePower'];
  const pierceShield = value['pierceShield'];
  const remainingTurns = value['remainingTurns'];
  const totalTurns = value['totalTurns'];
  const interruptKinds = value['interruptKinds'];
  const interruptMinWeakness = value['interruptMinWeakness'];
  const backlashDamageBp = value['backlashDamageBp'];
  const backlashWeakness = value['backlashWeakness'];
  const backlashVulnerable = value['backlashVulnerable'];
  const applyCorrode = value['applyCorrode'];
  const applySeal = value['applySeal'];
  const applyWeakness = value['applyWeakness'];
  const applyVulnerable = value['applyVulnerable'];
  const applySelfEmber = value['applySelfEmber'];

  if (
    !isValidCompactBossId(ultimateId) ||
    typeof element !== 'string' ||
    !VALID_ELEMENTS.has(element) ||
    (targetRow !== 'front' && targetRow !== 'back' && targetRow !== 'all') ||
    !isBoundedPositiveInt(basePower, MAX_BOSS_BASE_POWER_SAVE) ||
    typeof pierceShield !== 'boolean' ||
    !isBoundedPositiveInt(remainingTurns, MAX_BOSS_CHARGE_TURNS_SAVE) ||
    !isBoundedPositiveInt(totalTurns, MAX_BOSS_CHARGE_TURNS_SAVE) ||
    remainingTurns > totalTurns ||
    !isValidBossInterruptKindList(interruptKinds) ||
    !isBoundedNonNegInt(backlashDamageBp, 10000) ||
    !isBoundedNonNegInt(backlashWeakness, 5) ||
    !isBoundedNonNegInt(backlashVulnerable, MAX_STATUS_STACKS_SAVE)
  ) {
    return false;
  }

  const hasMinWeaknessKind = interruptKinds.includes('min_weakness');
  if (hasMinWeaknessKind) {
    if (!isBoundedPositiveInt(interruptMinWeakness, 5)) {
      return false;
    }
  } else if (interruptMinWeakness !== undefined) {
    return false;
  }
  if (applyCorrode !== undefined && !isBoundedPositiveInt(applyCorrode, MAX_STATUS_STACKS_SAVE)) {
    return false;
  }
  if (applySeal !== undefined && !isBoundedPositiveInt(applySeal, MAX_STATUS_STACKS_SAVE)) {
    return false;
  }
  if (applyWeakness !== undefined && !isBoundedPositiveInt(applyWeakness, 5)) {
    return false;
  }
  if (
    applyVulnerable !== undefined &&
    !isBoundedPositiveInt(applyVulnerable, MAX_STATUS_STACKS_SAVE)
  ) {
    return false;
  }
  if (
    applySelfEmber !== undefined &&
    !isBoundedPositiveInt(applySelfEmber, MAX_STATUS_STACKS_SAVE)
  ) {
    return false;
  }

  return (
    ultimateId === expectedSpec.ultimateId &&
    element === expectedSpec.element &&
    targetRow === expectedSpec.targetRow &&
    basePower === expectedSpec.basePower &&
    pierceShield === expectedSpec.pierceShield &&
    totalTurns === expectedSpec.chargeTurns &&
    interruptKinds.length === expectedSpec.interruptKinds.length &&
    expectedSpec.interruptKinds.every((expectedKind, idx) => interruptKinds[idx] === expectedKind) &&
    interruptMinWeakness === expectedSpec.interruptMinWeakness &&
    backlashDamageBp === expectedSpec.backlashDamageBp &&
    backlashWeakness === expectedSpec.backlashWeakness &&
    backlashVulnerable === expectedSpec.backlashVulnerable &&
    applyCorrode === expectedSpec.applyCorrode &&
    applySeal === expectedSpec.applySeal &&
    applyWeakness === expectedSpec.applyWeakness &&
    applyVulnerable === expectedSpec.applyVulnerable &&
    applySelfEmber === expectedSpec.applySelfEmber
  );
}

function getRegisteredBossSaveSpec(archetypeId: unknown): RegisteredBossSaveSpec | undefined {
  if (typeof archetypeId !== 'string' || !VALID_BOSS_ARCHETYPE_IDS.has(archetypeId)) {
    return undefined;
  }
  return Object.prototype.hasOwnProperty.call(REGISTERED_BOSS_SAVE_SPECS, archetypeId)
    ? REGISTERED_BOSS_SAVE_SPECS[archetypeId as BossArchetypeId]
    : undefined;
}

function bossSaveSpecMatchesFloor(spec: RegisteredBossSaveSpec, floor: number): boolean {
  return spec.minFloor !== undefined ? floor >= spec.minFloor : floor === spec.floor;
}

function findRequiredBossSpecForBattle(
  floor: number,
  leadSpeciesId: string | undefined,
): RegisteredBossSaveSpec | undefined {
  if (leadSpeciesId === undefined) {
    return undefined;
  }
  for (const key of Object.keys(REGISTERED_BOSS_SAVE_SPECS)) {
    const spec = REGISTERED_BOSS_SAVE_SPECS[key as BossArchetypeId];
    if (spec !== undefined && bossSaveSpecMatchesFloor(spec, floor) && spec.leadSpeciesIds.includes(leadSpeciesId)) {
      return spec;
    }
  }
  return undefined;
}

function getRegisteredBossSpecsForFloor(floor: number): readonly RegisteredBossSaveSpec[] {
  const matched: RegisteredBossSaveSpec[] = [];
  for (const key of Object.keys(REGISTERED_BOSS_SAVE_SPECS)) {
    const spec = REGISTERED_BOSS_SAVE_SPECS[key as BossArchetypeId];
    if (spec !== undefined && bossSaveSpecMatchesFloor(spec, floor)) {
      matched.push(spec);
    }
  }
  return matched;
}

function isValidBossElementShiftForSpec(
  spec: RegisteredBossSaveSpec,
  ev: Record<string, unknown>,
): boolean {
  const phaseElements = spec.phaseElements;
  if (phaseElements === undefined) {
    return false;
  }
  const toPhase = ev['phase'];
  if (toPhase !== 2 && toPhase !== 3) {
    return false;
  }
  const fromPhase: 1 | 2 = toPhase === 2 ? 1 : 2;
  const expectedFrom = phaseElements[fromPhase];
  const expectedTo = phaseElements[toPhase];
  return (
    expectedFrom !== undefined &&
    expectedTo !== undefined &&
    expectedFrom !== expectedTo &&
    ev['fromElement'] === expectedFrom &&
    ev['toElement'] === expectedTo
  );
}

function bossSpecHasUltimateId(spec: RegisteredBossSaveSpec, ultimateId: string): boolean {
  for (const phaseCharge of Object.values(spec.phaseCharges)) {
    if (phaseCharge !== undefined && phaseCharge.ultimateId === ultimateId) {
      return true;
    }
  }
  return false;
}

function bossSpecHasInterruptReason(spec: RegisteredBossSaveSpec, reason: unknown): boolean {
  if (typeof reason !== 'string' || !VALID_BOSS_INTERRUPT_KINDS.has(reason)) {
    return false;
  }
  for (const phaseCharge of Object.values(spec.phaseCharges)) {
    if (
      phaseCharge !== undefined &&
      phaseCharge.interruptKinds.includes(reason as BossInterruptKind)
    ) {
      return true;
    }
  }
  return false;
}

function hasValidChargeOnEnterTransitionForSave(
  ev: Record<string, unknown>,
  laterEvents: readonly Record<string, unknown>[],
  chargeStartRelIdx: number,
  bossUid: string,
  activePhaseNum: number,
  pinnedBossSpec: RegisteredBossSaveSpec | undefined,
): boolean {
  if (chargeStartRelIdx <= 0 || (activePhaseNum !== 2 && activePhaseNum !== 3)) {
    return false;
  }
  const activePhaseTransition = pinnedBossSpec?.phaseTransitions?.[activePhaseNum];
  if (activePhaseTransition?.chargeOnEnter !== true) {
    return false;
  }
  const evPhase = ev['phase'];
  if (evPhase !== undefined && (typeof evPhase !== 'number' || evPhase >= activePhaseNum)) {
    return false;
  }
  const betweenEvents = laterEvents.slice(0, chargeStartRelIdx);
  const phaseChangeIdx = betweenEvents.findIndex(
    (midEv) =>
      midEv['type'] === 'boss_phase_changed' &&
      midEv['bossUid'] === bossUid &&
      midEv['fromPhase'] === activePhaseNum - 1 &&
      midEv['toPhase'] === activePhaseNum,
  );
  if (phaseChangeIdx < 0) {
    return false;
  }
  const prevPhaseNum: 1 | 2 = activePhaseNum === 3 ? 2 : 1;
  const prevEl = pinnedBossSpec?.phaseElements?.[prevPhaseNum];
  const nextEl = pinnedBossSpec?.phaseElements?.[activePhaseNum];
  if (prevEl !== undefined && nextEl !== undefined && prevEl !== nextEl) {
    const hasShift = betweenEvents
      .slice(phaseChangeIdx + 1)
      .some(
        (midEv) =>
          midEv['type'] === 'boss_element_shifted' &&
          midEv['bossUid'] === bossUid &&
          midEv['fromElement'] === prevEl &&
          midEv['toElement'] === nextEl &&
          midEv['phase'] === activePhaseNum,
      );
    if (!hasShift) {
      return false;
    }
  }
  return true;
}

function skillCanAttemptWeaknessOnBossForSave(
  skill: SkillDef,
  targetUid: unknown,
  bossUid: string,
): boolean {
  if (skill.trigger !== 'active') {
    return false;
  }
  const bossTargeted = skill.target === 'enemy_all' || targetUid === bossUid;
  if (Array.isArray(skill.effects) && skill.effects.length > 0) {
    for (const eff of skill.effects) {
      if (eff.kind === 'apply_status' && eff.statusId === 'weakness' && eff.stacks > 0) {
        if (eff.target === 'enemy_all') {
          return true;
        }
        if (eff.target !== 'self' && eff.target !== 'ally_all' && bossTargeted) {
          return true;
        }
      } else if (
        eff.kind === 'detonate_status' &&
        eff.bonusEffect === 'weakness' &&
        bossTargeted
      ) {
        return true;
      }
    }
    return false;
  }
  return (
    bossTargeted &&
    (skill.effect === 'apply_weakness' ||
      (typeof skill.weaknessStacks === 'number' && skill.weaknessStacks > 0))
  );
}

function skillCanAttemptWeaknessWithoutAttackEventForSave(skill: SkillDef): boolean {
  if (skill.trigger !== 'active') {
    return false;
  }
  if (Array.isArray(skill.effects) && skill.effects.length > 0) {
    const hasUnconditionalDamage = skill.effects.some(
      (eff) => eff.kind === 'damage' && eff.power > 0,
    );
    if (hasUnconditionalDamage) {
      return false;
    }
    return skill.effects.some(
      (eff) =>
        (eff.kind === 'apply_status' &&
          eff.statusId === 'weakness' &&
          eff.stacks > 0 &&
          eff.target !== 'self' &&
          eff.target !== 'ally_all') ||
        (eff.kind === 'detonate_status' &&
          eff.bonusEffect === 'weakness' &&
          !(eff.powerPerStack > 0)),
    );
  }
  if (skill.effect === 'damage' && skill.power > 0) {
    return false;
  }
  return (
    skill.effect === 'apply_weakness' ||
    (typeof skill.weaknessStacks === 'number' && skill.weaknessStacks > 0)
  );
}

function memberHasPassiveWeaknessTriggerForSave(
  memberSkillIds: readonly unknown[],
  trigger: 'on_break' | 'on_enter' | 'on_turn_end',
  effectiveSkillsById: ReadonlyMap<string, SkillDef>,
): boolean {
  for (const sid of memberSkillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const pDef = effectiveSkillsById.get(sid);
    if (
      pDef === undefined ||
      pDef.trigger !== trigger ||
      !Array.isArray(pDef.effects) ||
      pDef.effects.length === 0
    ) {
      continue;
    }
    for (const eff of pDef.effects) {
      if (
        eff.kind === 'apply_status' &&
        eff.statusId === 'weakness' &&
        eff.stacks > 0 &&
        eff.target !== 'self' &&
        eff.target !== 'ally_all'
      ) {
        return true;
      }
    }
  }
  return false;
}

function memberHasOnHitWeaknessPassiveAgainstBossForSave(
  memberSkillIds: readonly unknown[],
  hitByBoss: boolean,
  effectiveSkillsById: ReadonlyMap<string, SkillDef>,
): boolean {
  for (const sid of memberSkillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const pDef = effectiveSkillsById.get(sid);
    if (
      pDef === undefined ||
      pDef.trigger !== 'on_hit' ||
      !Array.isArray(pDef.effects) ||
      pDef.effects.length === 0
    ) {
      continue;
    }
    for (const eff of pDef.effects) {
      if (
        eff.kind === 'apply_status' &&
        eff.statusId === 'weakness' &&
        eff.stacks > 0 &&
        eff.target !== 'self' &&
        eff.target !== 'ally_all'
      ) {
        if (hitByBoss || pDef.target === 'enemy_all' || eff.target === 'enemy_all') {
          return true;
        }
      }
    }
    if (pDef.cost.type === 'none') {
      break;
    }
  }
  return false;
}

function memberHasPureStripShieldSkillForSave(
  skillIds: readonly unknown[],
  allowedTriggers: readonly SkillDef['trigger'][],
  effectiveSkillsById: ReadonlyMap<string, SkillDef>,
): boolean {
  for (const sid of skillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const def = effectiveSkillsById.get(sid);
    if (def === undefined || !allowedTriggers.includes(def.trigger)) {
      continue;
    }
    const hasStrip =
      def.effect === 'strip_shield' ||
      (Array.isArray(def.effects) && def.effects.some((eff) => eff.kind === 'strip_shield'));
    const hasDamage =
      Array.isArray(def.effects) && def.effects.some((eff) => eff.kind === 'damage');
    if (hasStrip && !hasDamage) {
      return true;
    }
  }
  return false;
}

function memberHasUnconditionalOnHitPassiveForSave(
  memberSkillIds: readonly unknown[],
  effectiveSkillsById: ReadonlyMap<string, SkillDef>,
): boolean {
  for (const sid of memberSkillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const pDef = effectiveSkillsById.get(sid);
    if (
      pDef !== undefined &&
      pDef.trigger === 'on_hit' &&
      Array.isArray(pDef.effects) &&
      pDef.effects.length > 0 &&
      pDef.cost.type === 'none'
    ) {
      return true;
    }
  }
  return false;
}

function memberHasOnHitPureStripAgainstBossForSave(
  memberSkillIds: readonly unknown[],
  hitByBoss: boolean,
  effectiveSkillsById: ReadonlyMap<string, SkillDef>,
): boolean {
  for (const sid of memberSkillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const pDef = effectiveSkillsById.get(sid);
    if (
      pDef === undefined ||
      pDef.trigger !== 'on_hit' ||
      !Array.isArray(pDef.effects) ||
      pDef.effects.length === 0
    ) {
      continue;
    }
    const hasStrip =
      pDef.effect === 'strip_shield' || pDef.effects.some((eff) => eff.kind === 'strip_shield');
    const hasDamage = pDef.effects.some((eff) => eff.kind === 'damage');
    if (hasStrip && !hasDamage && (hitByBoss || pDef.target === 'enemy_all')) {
      return true;
    }
    if (pDef.cost.type === 'none') {
      break;
    }
  }
  return false;
}

function hasCappedMinWeaknessEvidenceForSave(params: {
  readonly bossUid: string;
  readonly enemyShieldBroken: boolean;
  readonly brokenEnemyUids: readonly unknown[] | undefined;
  readonly priorEvents: readonly Record<string, unknown>[];
  readonly allEvents: readonly Record<string, unknown>[];
  readonly partyMembers: readonly unknown[];
  readonly activeIndex: number;
  readonly relics: readonly unknown[];
  readonly relicSynergyMode: boolean;
  readonly effectiveSkillsById: ReadonlyMap<string, SkillDef>;
  readonly effectiveRelicsById: ReadonlyMap<string, RelicDef>;
  readonly effectiveAffixesById: ReadonlyMap<string, AffixDef>;
  readonly bossUltimateIds?: ReadonlySet<string>;
}): boolean {
  const {
    bossUid,
    enemyShieldBroken,
    brokenEnemyUids,
    priorEvents,
    allEvents,
    partyMembers,
    activeIndex,
    relics,
    relicSynergyMode,
    effectiveSkillsById,
    effectiveRelicsById,
    effectiveAffixesById,
    bossUltimateIds,
  } = params;
  const memberRecords = partyMembers.filter((m): m is Record<string, unknown> => isPlainRecord(m));
  const partyUidSet = new Set<string>();
  const memberByUid = new Map<string, Record<string, unknown>>();
  for (const m of memberRecords) {
    if (typeof m['uid'] === 'string') {
      partyUidSet.add(m['uid']);
      memberByUid.set(m['uid'], m);
    }
  }

  // Classify prior switches once: a prior active_switched is a forced replacement ONLY if its
  // switched-out fromIndex member fainted before that switch.
  const priorSwitches: Array<{ readonly index: number; readonly event: Record<string, unknown> }> = [];
  let hasVoluntarySwitch = false;
  for (let i = 0; i < priorEvents.length; i += 1) {
    const swEv = priorEvents[i];
    if (swEv === undefined || swEv['type'] !== 'active_switched') {
      continue;
    }
    priorSwitches.push({ index: i, event: swEv });
    const fromIdx = swEv['fromIndex'];
    const fromRec =
      typeof fromIdx === 'number' && Number.isInteger(fromIdx) ? partyMembers[fromIdx] : undefined;
    const fromUid =
      isPlainRecord(fromRec) && typeof fromRec['uid'] === 'string' ? fromRec['uid'] : undefined;
    const fromFaintedBeforeSwitch =
      fromUid !== undefined &&
      priorEvents
        .slice(0, i)
        .some(
          (fEv) =>
            fEv['type'] === 'unit_fainted' && fEv['side'] === 'player' && fEv['uid'] === fromUid,
        );
    if (!fromFaintedBeforeSwitch) {
      hasVoluntarySwitch = true;
    }
  }
  const hasPriorPactAttempt = priorEvents.some((prevEv) => prevEv['type'] === 'pact_attempted');

  // Reconstruct the exact active party member AT THE MOMENT OF INTERRUPT: if any active_switched
  // occurred in postInterruptEvents, the first such switch's fromIndex was active when the
  // interrupt fired (NOT end-of-turn activeIndex). Voluntary post-interrupt switches also prove
  // the player's own turn action had not yet occurred (so the interrupt was not at Player EOT).
  const postInterruptEvents = allEvents.slice(priorEvents.length + 1);
  let firstPostSwitchFromUid: string | undefined;
  let hasPostInterruptVoluntarySwitch = false;
  for (let pIdx = 0; pIdx < postInterruptEvents.length; pIdx += 1) {
    const postEv = postInterruptEvents[pIdx];
    if (
      postEv === undefined ||
      postEv['type'] !== 'active_switched' ||
      typeof postEv['fromIndex'] !== 'number' ||
      !Number.isInteger(postEv['fromIndex'])
    ) {
      continue;
    }
    const prevRec = partyMembers[postEv['fromIndex']];
    const prevUid =
      isPlainRecord(prevRec) && typeof prevRec['uid'] === 'string' ? prevRec['uid'] : undefined;
    if (firstPostSwitchFromUid === undefined && prevUid !== undefined) {
      firstPostSwitchFromUid = prevUid;
    }
    const absIdx = priorEvents.length + 1 + pIdx;
    const prevFaintedBeforeSwitch =
      prevUid !== undefined &&
      allEvents
        .slice(0, absIdx)
        .some(
          (fEv) =>
            fEv['type'] === 'unit_fainted' && fEv['side'] === 'player' && fEv['uid'] === prevUid,
        );
    if (!prevFaintedBeforeSwitch) {
      hasPostInterruptVoluntarySwitch = true;
    }
  }
  const activeRec = partyMembers[activeIndex];
  const endActiveUid =
    isPlainRecord(activeRec) && typeof activeRec['uid'] === 'string' ? activeRec['uid'] : undefined;
  const interruptActiveUid = firstPostSwitchFromUid ?? endActiveUid;
  const interruptActiveRec =
    interruptActiveUid !== undefined ? memberByUid.get(interruptActiveUid) : undefined;
  const interruptActiveFaintedBeforeInterrupt =
    interruptActiveUid !== undefined &&
    priorEvents.some(
      (fEv) =>
        fEv['type'] === 'unit_fainted' &&
        fEv['side'] === 'player' &&
        fEv['uid'] === interruptActiveUid,
    );
  const hasPostInterruptPlayerTurnAction =
    hasPostInterruptVoluntarySwitch ||
    postInterruptEvents.some((postEv) => {
      const postType = postEv['type'];
      if (postType === 'pact_attempted') {
        return true;
      }
      if (
        postType === 'attack_resolved' &&
        typeof postEv['actorUid'] === 'string' &&
        partyUidSet.has(postEv['actorUid']) &&
        typeof postEv['skillId'] === 'string'
      ) {
        const sid = postEv['skillId'];
        return sid === 'basic_strike' || effectiveSkillsById.get(sid)?.trigger === 'active';
      }
      return false;
    });
  const hasPostInterruptMainTurnEnemyAction = postInterruptEvents.some((postEv) => {
    const postType = postEv['type'];
    if (postType === 'boss_ultimate_unleashed') {
      return true;
    }
    if (
      postType === 'attack_resolved' &&
      typeof postEv['actorUid'] === 'string' &&
      !partyUidSet.has(postEv['actorUid']) &&
      typeof postEv['skillId'] === 'string'
    ) {
      const sid = postEv['skillId'];
      if (sid === 'basic_strike') {
        return true;
      }
      if (bossUltimateIds !== undefined && bossUltimateIds.has(sid)) {
        return true;
      }
      return effectiveSkillsById.get(sid)?.trigger === 'active';
    }
    return false;
  });
  const hasPriorEnemyEotEvent = priorEvents.some((prevEv) => {
    const t = prevEv['type'];
    if (
      t === 'status_damage' &&
      prevEv['statusId'] === 'corrode' &&
      typeof prevEv['targetUid'] === 'string' &&
      !partyUidSet.has(prevEv['targetUid'])
    ) {
      return true;
    }
    if (
      t === 'attack_resolved' &&
      typeof prevEv['actorUid'] === 'string' &&
      !partyUidSet.has(prevEv['actorUid']) &&
      typeof prevEv['skillId'] === 'string'
    ) {
      const sid = prevEv['skillId'];
      return sid === 'echo_discharge' || effectiveSkillsById.get(sid)?.trigger === 'on_turn_end';
    }
    return false;
  });
  const hasPriorAnyCorrode = priorEvents.some(
    (prevEv) => prevEv['type'] === 'status_damage' && prevEv['statusId'] === 'corrode',
  );
  const hasPriorNonActivePlayerCorrode = priorEvents.some(
    (prevEv) =>
      prevEv['type'] === 'status_damage' &&
      prevEv['statusId'] === 'corrode' &&
      typeof prevEv['targetUid'] === 'string' &&
      partyUidSet.has(prevEv['targetUid']) &&
      prevEv['targetUid'] !== interruptActiveUid,
  );
  const hasPriorFatalActiveCorrode =
    interruptActiveUid !== undefined &&
    priorEvents.some(
      (prevEv) =>
        prevEv['type'] === 'status_damage' &&
        prevEv['statusId'] === 'corrode' &&
        prevEv['targetUid'] === interruptActiveUid &&
        typeof prevEv['remainingHp'] === 'number' &&
        prevEv['remainingHp'] <= 0,
    );
  const hasPostInterruptActiveCorrode =
    interruptActiveUid !== undefined &&
    postInterruptEvents.some(
      (postEv) =>
        postEv['type'] === 'status_damage' &&
        postEv['statusId'] === 'corrode' &&
        postEv['targetUid'] === interruptActiveUid,
    );
  const postInterruptActiveFaintIdx =
    interruptActiveUid !== undefined
      ? postInterruptEvents.findIndex(
          (postEv) =>
            postEv['type'] === 'unit_fainted' &&
            postEv['side'] === 'player' &&
            postEv['uid'] === interruptActiveUid,
        )
      : -1;
  const postInterruptEventsBeforeActiveFaint =
    postInterruptActiveFaintIdx >= 0
      ? postInterruptEvents.slice(0, postInterruptActiveFaintIdx)
      : [];
  const hasPostInterruptEnemyHitBeforeActiveFaint =
    interruptActiveUid !== undefined &&
    postInterruptEventsBeforeActiveFaint.some(
      (postEv) =>
        postEv['type'] === 'attack_resolved' &&
        typeof postEv['actorUid'] === 'string' &&
        !partyUidSet.has(postEv['actorUid']) &&
        postEv['targetUid'] === interruptActiveUid &&
        typeof postEv['damage'] === 'number' &&
        postEv['damage'] > 0,
    );
  const hasPostInterruptStatusDamageBeforeActiveFaint =
    interruptActiveUid !== undefined &&
    postInterruptEventsBeforeActiveFaint.some(
      (postEv) =>
        postEv['type'] === 'status_damage' &&
        postEv['targetUid'] === interruptActiveUid &&
        typeof postEv['damage'] === 'number' &&
        postEv['damage'] > 0,
    );
  const hasOrphanedPostInterruptActiveFaintForActiveSkill =
    postInterruptActiveFaintIdx >= 0 &&
    !hasPostInterruptEnemyHitBeforeActiveFaint &&
    !hasPostInterruptStatusDamageBeforeActiveFaint;
  const hasOrphanedPostInterruptActiveFaintForEot =
    postInterruptActiveFaintIdx >= 0 && !hasPostInterruptEnemyHitBeforeActiveFaint;
  const playerActiveAttacks = priorEvents.filter((prevEv) => {
    if (
      prevEv['type'] !== 'attack_resolved' ||
      typeof prevEv['actorUid'] !== 'string' ||
      !partyUidSet.has(prevEv['actorUid']) ||
      typeof prevEv['skillId'] !== 'string'
    ) {
      return false;
    }
    const sid = prevEv['skillId'];
    if (sid === 'basic_strike') {
      return true;
    }
    return effectiveSkillsById.get(sid)?.trigger === 'active';
  });
  // Per combat.ts:2115-2120, if any switch (voluntary or forced death replacement) occurred before
  // the interrupt, the newly active member never receives a player active turn on that turn, and
  // player active actions strictly precede EOT corrode / enemy EOT ticks and cannot be wedged
  // between a prior lethal enemy hit and its synchronous unit_fainted.
  const canInterruptActiveUseActiveSkill =
    priorSwitches.length === 0 &&
    !hasVoluntarySwitch &&
    !hasPriorPactAttempt &&
    !hasPostInterruptPlayerTurnAction &&
    !hasPriorEnemyEotEvent &&
    !hasPriorAnyCorrode &&
    !hasOrphanedPostInterruptActiveFaintForActiveSkill &&
    playerActiveAttacks.length === 0 &&
    interruptActiveUid !== undefined &&
    interruptActiveRec !== undefined &&
    !interruptActiveFaintedBeforeInterrupt;
  // Per combat.ts:3403-3570, Player EOT runs strictly after all main-turn enemy active actions /
  // boss ultimates and active corrode tick, strictly before Enemy EOT / Bench EOT, is skipped if
  // corrodeTick KOs the active unit (remainingHp <= 0), and cannot be wedged between a prior
  // lethal event and its synchronous unit_fainted.
  const canInterruptActiveTriggerPlayerEot =
    !hasPostInterruptPlayerTurnAction &&
    !hasPostInterruptMainTurnEnemyAction &&
    !hasPriorEnemyEotEvent &&
    !hasPriorNonActivePlayerCorrode &&
    !hasPriorFatalActiveCorrode &&
    !hasPostInterruptActiveCorrode &&
    !hasOrphanedPostInterruptActiveFaintForEot &&
    interruptActiveUid !== undefined &&
    interruptActiveRec !== undefined &&
    !interruptActiveFaintedBeforeInterrupt;

  const hasScopedUnscopedOnHitWeaknessForSave = (
    actorRec: Record<string, unknown>,
    skillElement: unknown,
  ): boolean => {
    const actorClan = typeof actorRec['clan'] === 'string' ? actorRec['clan'] : undefined;
    const resolvedSkillElement =
      typeof skillElement === 'string'
        ? skillElement
        : typeof actorRec['element'] === 'string'
          ? actorRec['element']
          : undefined;
    const matchesTrigger = (trig: {
      readonly hook: string;
      readonly triggerStatusId?: string;
      readonly clanFilter?: string;
      readonly elementFilter?: string;
      readonly op: {
        readonly op: string;
        readonly target?: string;
        readonly statusId?: string;
        readonly stacks?: number;
      };
    }): boolean =>
      trig.hook === 'on_hit' &&
      (trig.triggerStatusId === undefined || trig.triggerStatusId.trim().length === 0) &&
      (trig.clanFilter === undefined || trig.clanFilter === actorClan) &&
      (trig.elementFilter === undefined || trig.elementFilter === resolvedSkillElement) &&
      trig.op.target === 'enemy' &&
      typeof trig.op.stacks === 'number' &&
      trig.op.stacks > 0 &&
      (trig.op.op === 'apply_weakness' ||
        (trig.op.op === 'apply_status' &&
          typeof trig.op.statusId === 'string' &&
          trig.op.statusId.trim() === 'weakness'));

    for (const r of relics) {
      if (!isPlainRecord(r) || r['active'] !== true || typeof r['id'] !== 'string') {
        continue;
      }
      const def = effectiveRelicsById.get(r['id']);
      if (def === undefined) {
        continue;
      }
      const relicTriggers = [
        ...def.effects,
        ...(def.downside !== undefined ? [def.downside] : []),
      ];
      if (relicTriggers.some((eff) => matchesTrigger(eff))) {
        return true;
      }
    }
    const actorAffixes = actorRec['affixes'];
    if (Array.isArray(actorAffixes)) {
      for (const afId of actorAffixes) {
        if (typeof afId !== 'string') {
          continue;
        }
        const afDef = effectiveAffixesById.get(afId);
        if (afDef?.effects === undefined) {
          continue;
        }
        if (afDef.effects.some((eff) => matchesTrigger(eff))) {
          return true;
        }
      }
    }
    return false;
  };

  // Chronologically collect surviving enemy hits before the interrupt that can legally trigger
  // player on_hit passives (respecting once-per-turn onHitTriggeredUids and excluding echo_discharge
  // as well as Boss ultimates, which clear charge=null before player on_hit fires).
  const spentOnHitUids = new Set<string>();
  const validOnHitEvents: Array<{
    readonly index: number;
    readonly targetUid: string;
    readonly targetSkillIds: readonly unknown[];
    readonly hitByBoss: boolean;
  }> = [];
  for (let i = 0; i < priorEvents.length; i += 1) {
    const atkEv = priorEvents[i];
    if (
      atkEv === undefined ||
      atkEv['type'] !== 'attack_resolved' ||
      typeof atkEv['actorUid'] !== 'string' ||
      partyUidSet.has(atkEv['actorUid']) ||
      atkEv['skillId'] === 'echo_discharge' ||
      typeof atkEv['targetUid'] !== 'string' ||
      !partyUidSet.has(atkEv['targetUid']) ||
      typeof atkEv['damage'] !== 'number' ||
      atkEv['damage'] <= 0
    ) {
      continue;
    }
    const targetUid = atkEv['targetUid'];
    if (spentOnHitUids.has(targetUid)) {
      continue;
    }
    const targetFaintedBeforeHit = priorEvents
      .slice(0, i)
      .some(
        (fEv) => fEv['type'] === 'unit_fainted' && fEv['side'] === 'player' && fEv['uid'] === targetUid,
      );
    if (targetFaintedBeforeHit) {
      continue;
    }
    let targetFaintedFromThisHit = false;
    for (let j = i + 1; j < priorEvents.length; j += 1) {
      const nextEv = priorEvents[j];
      if (nextEv === undefined) {
        continue;
      }
      const nextType = nextEv['type'];
      if (nextType === 'unit_fainted' && nextEv['side'] === 'player' && nextEv['uid'] === targetUid) {
        targetFaintedFromThisHit = true;
        break;
      }
      if (
        nextType !== 'shield_broken' &&
        nextType !== 'weakness_applied' &&
        nextType !== 'status_applied'
      ) {
        break;
      }
    }
    if (targetFaintedFromThisHit) {
      continue;
    }
    const targetRec = memberByUid.get(targetUid);
    const targetSkillIds =
      targetRec !== undefined && Array.isArray(targetRec['skillIds'])
        ? targetRec['skillIds']
        : undefined;
    if (targetSkillIds === undefined) {
      continue;
    }
    const isBossUltimateHit =
      typeof atkEv['skillId'] === 'string' &&
      bossUltimateIds !== undefined &&
      bossUltimateIds.has(atkEv['skillId']);
    if (!isBossUltimateHit) {
      validOnHitEvents.push({
        index: i,
        targetUid,
        targetSkillIds,
        hitByBoss: atkEv['actorUid'] === bossUid,
      });
    }
    if (memberHasUnconditionalOnHitPassiveForSave(targetSkillIds, effectiveSkillsById)) {
      spentOnHitUids.add(targetUid);
    }
  }

  // (A) Preceding player-triggered boss shield break (requiring battle.enemyShieldBroken & brokenEnemyUids parity,
  //     excluding enemy EOT corrode status_damage breaks) with a break-weakness relic, breaker synergy, or the
  //     actual breaking ally's on_break weakness passive.
  const hasBattleBossBreakFlag =
    enemyShieldBroken && (brokenEnemyUids === undefined || brokenEnemyUids.includes(bossUid));
  const validPlayerBossBreakIndices: number[] = [];
  if (hasBattleBossBreakFlag) {
    for (let i = 0; i < priorEvents.length; i += 1) {
      const prevEv = priorEvents[i];
      if (prevEv === undefined || prevEv['type'] !== 'shield_broken' || prevEv['targetUid'] !== bossUid) {
        continue;
      }
      const causeEv = i > 0 ? priorEvents[i - 1] : undefined;
      if (causeEv !== undefined && causeEv['type'] === 'status_damage' && causeEv['targetUid'] === bossUid) {
        continue;
      }
      validPlayerBossBreakIndices.push(i);
    }
  }
  if (validPlayerBossBreakIndices.length > 0) {
    const breakerActorUids = new Set<string>();
    let sawAttackBreak = false;
    let sawNonAttackBreak = false;
    let maxNonAttackBreakIdx = -1;
    for (const brIdx of validPlayerBossBreakIndices) {
      const prevEv = brIdx > 0 ? priorEvents[brIdx - 1] : undefined;
      if (
        prevEv !== undefined &&
        prevEv['type'] === 'attack_resolved' &&
        prevEv['targetUid'] === bossUid &&
        typeof prevEv['actorUid'] === 'string' &&
        partyUidSet.has(prevEv['actorUid'])
      ) {
        sawAttackBreak = true;
        breakerActorUids.add(prevEv['actorUid']);
        continue;
      }
      // Bounded forward scan for composite strip_shield + damage skills (e.g. seal_sear AoE or seal_engrave +
      // onImmediateBreakOrHit cascades) where intervening break/status events occur before boss attack_resolved.
      let matchedCompositeStrip = false;
      for (let j = brIdx + 1; j < priorEvents.length; j += 1) {
        const candEv = priorEvents[j];
        if (candEv === undefined) {
          continue;
        }
        const candType = candEv['type'];
        if (
          candType === 'active_switched' ||
          candType === 'pact_attempted' ||
          (candType === 'status_damage' && candEv['statusId'] === 'corrode')
        ) {
          break;
        }
        if (candType === 'attack_resolved') {
          const candActor = candEv['actorUid'];
          if (typeof candActor !== 'string' || !partyUidSet.has(candActor)) {
            break;
          }
          if (candEv['targetUid'] === bossUid) {
            const candSkillId = candEv['skillId'];
            const candSkillDef =
              typeof candSkillId === 'string' ? effectiveSkillsById.get(candSkillId) : undefined;
            const actorRec = memberByUid.get(candActor);
            const hasStripEffect =
              candSkillDef !== undefined &&
              (candSkillDef.effect === 'strip_shield' ||
                (Array.isArray(candSkillDef.effects) &&
                  candSkillDef.effects.some((eff) => eff.kind === 'strip_shield')));
            const actorOwnsSkill =
              actorRec !== undefined &&
              Array.isArray(actorRec['skillIds']) &&
              typeof candSkillId === 'string' &&
              actorRec['skillIds'].includes(candSkillId);
            if (hasStripEffect && actorOwnsSkill) {
              matchedCompositeStrip = true;
              sawAttackBreak = true;
              breakerActorUids.add(candActor);
              break;
            }
            // Damage-dealing on_break passives (e.g. uni_root_crack, echo_knell_ring, corrode_niter_flare)
            // execute via onImmediateBreakOrHit before the composite strip_shield+damage active skill's damage hit.
            if (candSkillDef !== undefined && candSkillDef.trigger === 'on_break' && actorOwnsSkill) {
              continue;
            }
            break;
          }
        }
      }
      if (!matchedCompositeStrip) {
        sawNonAttackBreak = true;
        if (brIdx > maxNonAttackBreakIdx) {
          maxNonAttackBreakIdx = brIdx;
        }
      }
    }
    let hasLegitNonAttackStrip = false;
    if (sawNonAttackBreak) {
      for (const sw of priorSwitches) {
        if (sw.index >= maxNonAttackBreakIdx) {
          continue;
        }
        const toIdx = sw.event['toIndex'];
        const enteredRec =
          typeof toIdx === 'number' && Number.isInteger(toIdx) ? partyMembers[toIdx] : undefined;
        if (
          isPlainRecord(enteredRec) &&
          typeof enteredRec['uid'] === 'string' &&
          Array.isArray(enteredRec['skillIds']) &&
          memberHasPureStripShieldSkillForSave(enteredRec['skillIds'], ['on_enter'], effectiveSkillsById)
        ) {
          hasLegitNonAttackStrip = true;
          breakerActorUids.add(enteredRec['uid']);
        }
      }
      if (
        canInterruptActiveUseActiveSkill &&
        Array.isArray(interruptActiveRec['skillIds']) &&
        memberHasPureStripShieldSkillForSave(
          interruptActiveRec['skillIds'],
          ['active'],
          effectiveSkillsById,
        )
      ) {
        hasLegitNonAttackStrip = true;
        breakerActorUids.add(interruptActiveUid);
      }
      for (const hitEv of validOnHitEvents) {
        if (hitEv.index >= maxNonAttackBreakIdx) {
          continue;
        }
        if (
          memberHasOnHitPureStripAgainstBossForSave(
            hitEv.targetSkillIds,
            hitEv.hitByBoss,
            effectiveSkillsById,
          )
        ) {
          hasLegitNonAttackStrip = true;
          breakerActorUids.add(hitEv.targetUid);
        }
      }
      if (
        canInterruptActiveTriggerPlayerEot &&
        Array.isArray(interruptActiveRec['skillIds']) &&
        memberHasPureStripShieldSkillForSave(
          interruptActiveRec['skillIds'],
          ['on_turn_end'],
          effectiveSkillsById,
        )
      ) {
        hasLegitNonAttackStrip = true;
        breakerActorUids.add(interruptActiveUid);
      }
    }
    if (sawAttackBreak || hasLegitNonAttackStrip) {
      const seenBreakerRelicIds = new Set<string>();
      for (const r of relics) {
        if (!isPlainRecord(r) || r['active'] !== true || typeof r['id'] !== 'string') {
          continue;
        }
        const def = effectiveRelicsById.get(r['id']);
        if (def === undefined) {
          continue;
        }
        if (
          def.effects.some(
            (eff) =>
              eff.hook === 'on_break' &&
              eff.op.op === 'apply_weakness' &&
              eff.op.target === 'enemy' &&
              eff.op.stacks > 0,
          )
        ) {
          return true;
        }
        if (
          relicSynergyMode &&
          !seenBreakerRelicIds.has(r['id']) &&
          def.synergyTags.includes('breaker')
        ) {
          seenBreakerRelicIds.add(r['id']);
          if (seenBreakerRelicIds.size >= 2) {
            return true;
          }
        }
      }
      for (const m of memberRecords) {
        if (
          typeof m['uid'] === 'string' &&
          breakerActorUids.has(m['uid']) &&
          Array.isArray(m['skillIds']) &&
          memberHasPassiveWeaknessTriggerForSave(m['skillIds'], 'on_break', effectiveSkillsById)
        ) {
          return true;
        }
      }
    }
  }

  // (B) Preceding switch / forced replacement with an on_enter weakness passive on the entered member
  if (priorSwitches.length > 0) {
    for (const sw of priorSwitches) {
      const toIdx = sw.event['toIndex'];
      if (typeof toIdx !== 'number' || !Number.isInteger(toIdx)) {
        continue;
      }
      const enteredRec = partyMembers[toIdx];
      if (
        isPlainRecord(enteredRec) &&
        Array.isArray(enteredRec['skillIds']) &&
        memberHasPassiveWeaknessTriggerForSave(enteredRec['skillIds'], 'on_enter', effectiveSkillsById)
      ) {
        return true;
      }
    }
  }

  // (D) Preceding eligible enemy attack (respecting spentOnHitUids and excluding echo_discharge
  //     and boss ultimates) that damaged a surviving party member owning an on_hit weakness passive
  //     capable of hitting bossUid (e.g. live uni_rubble_ward).
  for (const hitEv of validOnHitEvents) {
    if (
      memberHasOnHitWeaknessPassiveAgainstBossForSave(
        hitEv.targetSkillIds,
        hitEv.hitByBoss,
        effectiveSkillsById,
      )
    ) {
      return true;
    }
  }

  // (E) Player end-of-turn on_turn_end weakness passive on the exact active member at Player EOT.
  if (
    canInterruptActiveTriggerPlayerEot &&
    Array.isArray(interruptActiveRec['skillIds']) &&
    memberHasPassiveWeaknessTriggerForSave(
      interruptActiveRec['skillIds'],
      'on_turn_end',
      effectiveSkillsById,
    )
  ) {
    return true;
  }

  // (C) Player active skill check mirroring combat.ts execution-time weaknessAttemptedUids
  if (playerActiveAttacks.length > 0) {
    if (
      playerActiveAttacks.some((atkEv) => {
        const sid = atkEv['skillId'];
        if (typeof sid !== 'string' || sid === 'basic_strike') {
          return false;
        }
        const sk = effectiveSkillsById.get(sid);
        return sk !== undefined && skillCanAttemptWeaknessOnBossForSave(sk, atkEv['targetUid'], bossUid);
      })
    ) {
      return true;
    }
    // Unscoped on_hit apply_weakness / apply_status(weakness) relics & attacker affixes
    // executed via applyPlayerOnHitRelicAndAffixHooks when an active player attack hits bossUid,
    // honoring exact clanFilter & elementFilter scopes.
    for (const atkEv of playerActiveAttacks) {
      if (atkEv['targetUid'] !== bossUid || typeof atkEv['actorUid'] !== 'string') {
        continue;
      }
      const actorUid = atkEv['actorUid'];
      const actorFaintedBeforeInterrupt = priorEvents.some(
        (fEv) =>
          fEv['type'] === 'unit_fainted' && fEv['side'] === 'player' && fEv['uid'] === actorUid,
      );
      if (actorFaintedBeforeInterrupt) {
        continue;
      }
      const actorRec = memberByUid.get(actorUid);
      if (actorRec === undefined) {
        continue;
      }
      const sid = atkEv['skillId'];
      const skillEl =
        sid === 'basic_strike'
          ? actorRec['element']
          : typeof sid === 'string'
            ? (effectiveSkillsById.get(sid)?.element ?? actorRec['element'])
            : actorRec['element'];
      if (hasScopedUnscopedOnHitWeaknessForSave(actorRec, skillEl)) {
        return true;
      }
    }
    return false;
  }

  // Zero active attack_resolved events before interrupt: must NOT have had any prior switch, pact,
  // or post-interrupt player action, and the exact active member must own either a zero-attack
  // weakness active skill OR a pure strip_shield active skill paired with a scope-matching
  // unscoped on_hit enemy weakness relic/affix (per effects.ts:1066 recordHitTargetUid).
  if (!canInterruptActiveUseActiveSkill) {
    return false;
  }
  const activeSkillIds = interruptActiveRec['skillIds'];
  if (!Array.isArray(activeSkillIds)) {
    return false;
  }
  for (const sid of activeSkillIds) {
    if (typeof sid !== 'string') {
      continue;
    }
    const sk = effectiveSkillsById.get(sid);
    if (sk === undefined) {
      continue;
    }
    if (skillCanAttemptWeaknessWithoutAttackEventForSave(sk)) {
      return true;
    }
    const isPureActiveStrip =
      sk.trigger === 'active' &&
      (sk.effect === 'strip_shield' ||
        (Array.isArray(sk.effects) && sk.effects.some((eff) => eff.kind === 'strip_shield'))) &&
      !(Array.isArray(sk.effects) && sk.effects.some((eff) => eff.kind === 'damage'));
    if (
      isPureActiveStrip &&
      hasScopedUnscopedOnHitWeaknessForSave(interruptActiveRec, sk.element ?? interruptActiveRec['element'])
    ) {
      return true;
    }
  }
  return false;
}

function computeExpectedBossSummonScaleBp(
  bossPowerScaleBp: number | undefined,
  summonScaleBp: number,
): number {
  const safeBossScaleBp =
    bossPowerScaleBp !== undefined && bossPowerScaleBp > 0
      ? Math.min(MAX_BOSS_POWER_SCALE_BP_SAVE, bossPowerScaleBp)
      : 10000;
  return Math.max(
    2500,
    Math.min(
      MAX_BOSS_POWER_SCALE_BP_SAVE,
      Math.floor((safeBossScaleBp * summonScaleBp + 5000) / 10000),
    ),
  );
}

function bossSpecCanSummon(spec: RegisteredBossSaveSpec, maxPhase: number): boolean {
  for (let p = 1; p <= maxPhase && p <= 3; p += 1) {
    if ((spec.maxSummonsByPhase[p as 1 | 2 | 3] ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

function findBossEnemyForSave(
  enemies: readonly ValidatedCreatureShape[] | undefined,
  bossUid?: string | null,
): ValidatedCreatureShape | undefined {
  if (enemies === undefined || enemies.length === 0) {
    return undefined;
  }
  if (bossUid !== undefined && bossUid !== null) {
    if (!isValidNonEmptyId(bossUid)) {
      return undefined;
    }
    for (let i = 0; i < enemies.length; i += 1) {
      const candidate = enemies[i];
      if (candidate != null && candidate.uid === bossUid) {
        return candidate;
      }
    }
    return undefined;
  }
  return enemies[0];
}

function isValidBossBattleStateForSave(
  value: unknown,
  enemyUidSet: ReadonlySet<string>,
  enemies: readonly ValidatedCreatureShape[],
  floor: number,
  battleTurn: number,
  rawLastEvents?: unknown,
  hasCustomContent = false,
  speciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
): value is BossBattleState {
  if (!isPlainRecord(value) || !hasOnlyAllowedRecordKeys(value, VALID_BOSS_STATE_KEYS)) {
    return false;
  }
  const archetypeId = value['archetypeId'];
  const bossUid = value['bossUid'];
  const phase = value['phase'];
  const maxPhases = value['maxPhases'];
  const phaseThresholdsBp = value['phaseThresholdsBp'];
  const turnsSinceCharge = value['turnsSinceCharge'];
  const summonCount = value['summonCount'];
  const charge = value['charge'];
  const bossPacted = value['bossPacted'];

  if (
    typeof archetypeId !== 'string' ||
    !VALID_BOSS_ARCHETYPE_IDS.has(archetypeId) ||
    !isValidNonEmptyId(bossUid) ||
    bossUid.length > MAX_BOSS_ID_LEN_SAVE ||
    bossUid.startsWith('enemy_summon_') ||
    !enemyUidSet.has(bossUid) ||
    (maxPhases !== 2 && maxPhases !== 3) ||
    !isBoundedPositiveInt(phase, maxPhases) ||
    !Array.isArray(phaseThresholdsBp) ||
    phaseThresholdsBp.length !== maxPhases - 1 ||
    !isBoundedNonNegInt(turnsSinceCharge, MAX_BOSS_COUNTER_SAVE) ||
    !isBoundedNonNegInt(summonCount, MAX_BOSS_SUMMON_COUNT_SAVE)
  ) {
    return false;
  }

  let prevThreshold = 10000;
  for (const bp of phaseThresholdsBp) {
    if (!isBoundedPositiveInt(bp, 9999) || bp >= prevThreshold) {
      return false;
    }
    prevThreshold = bp;
  }

  const spec = getRegisteredBossSaveSpec(archetypeId);
  if (spec === undefined) {
    return false;
  }
  const bossEnemy = findBossEnemyForSave(enemies, bossUid);
  if (
    !bossSaveSpecMatchesFloor(spec, floor) ||
    bossEnemy === undefined ||
    bossEnemy.uid !== bossUid ||
    !spec.leadSpeciesIds.includes(bossEnemy.speciesId) ||
    maxPhases !== spec.maxPhases ||
    phaseThresholdsBp.length !== spec.phaseThresholdsBp.length ||
    !spec.phaseThresholdsBp.every((expectedBp, idx) => phaseThresholdsBp[idx] === expectedBp)
  ) {
    return false;
  }

  if (
    bossPacted !== undefined &&
    (bossPacted !== true ||
      phase !== maxPhases ||
      battleTurn < 2 ||
      turnsSinceCharge !== 0 ||
      charge !== null ||
      bossEnemy.hp !== 0 ||
      bossEnemy.shield !== 0)
  ) {
    return false;
  }

  const expectedPhaseElement = spec.phaseElements?.[phase as 1 | 2 | 3];
  if (expectedPhaseElement !== undefined && bossEnemy.element !== expectedPhaseElement) {
    return false;
  }

  const activePhaseTr = phase >= 2 ? spec.phaseTransitions?.[phase as 2 | 3] : undefined;
  const activePhaseChargeSpec = spec.phaseCharges[phase as 1 | 2 | 3];
  const expectedTurn1ChargeOnEnterCounter =
    battleTurn === 1 &&
    activePhaseTr?.chargeOnEnter === true &&
    activePhaseChargeSpec !== undefined
      ? Math.max(0, activePhaseChargeSpec.chargeCadenceTurns - 1)
      : null;
  if (expectedTurn1ChargeOnEnterCounter !== null) {
    if (turnsSinceCharge !== expectedTurn1ChargeOnEnterCounter) {
      return false;
    }
  } else if (turnsSinceCharge >= battleTurn) {
    return false;
  }
  const bossSpeciesDef = speciesById.get(bossEnemy.speciesId);
  let overriddenPhaseSkillIds: readonly string[] | undefined;
  for (let p = phase; p >= 2; p -= 1) {
    const trSkills = spec.phaseTransitions?.[p as 2 | 3]?.phaseSkillIds;
    if (trSkills !== undefined && trSkills.length > 0) {
      overriddenPhaseSkillIds = trSkills;
      break;
    }
  }
  if (bossPacted !== true) {
    if (overriddenPhaseSkillIds !== undefined) {
      if (
        bossEnemy.skillIds.length !== overriddenPhaseSkillIds.length ||
        !overriddenPhaseSkillIds.every((id, idx) => bossEnemy.skillIds[idx] === id)
      ) {
        return false;
      }
    } else if (!hasCustomContent && bossSpeciesDef !== undefined && bossSpeciesDef.skillIds.length > 0) {
      if (phase === 1) {
        if (
          bossEnemy.skillIds.length !== bossSpeciesDef.skillIds.length ||
          !bossSpeciesDef.skillIds.every((id, idx) => bossEnemy.skillIds[idx] === id)
        ) {
          return false;
        }
      } else {
        const allowedBaseSkills = new Set(bossSpeciesDef.skillIds);
        const seenBossSkills = new Set<string>();
        if (
          bossEnemy.skillIds.length < 1 ||
          bossEnemy.skillIds.length > bossSpeciesDef.skillIds.length ||
          !bossEnemy.skillIds.every((id) => {
            if (!allowedBaseSkills.has(id) || seenBossSkills.has(id)) {
              return false;
            }
            seenBossSkills.add(id);
            return true;
          })
        ) {
          return false;
        }
      }
    }
  }
  if (
    bossPacted !== true &&
    bossEnemy.hp > 0 &&
    activePhaseTr?.maxSelfEmber !== undefined
  ) {
    const emberEntry = bossEnemy.statuses.find((st) => st.id === 'ember');
    if (emberEntry !== undefined && emberEntry.stacks > activePhaseTr.maxSelfEmber) {
      return false;
    }
  }

  const maxAllowedSummons = spec.maxSummonsByPhase[phase as 1 | 2 | 3] ?? 0;
  const expectedSummonScaleBp =
    spec.summonScaleBp !== undefined
      ? computeExpectedBossSummonScaleBp(bossEnemy.powerScaleBp, spec.summonScaleBp)
      : undefined;
  let actualSummonCount = 0;
  for (const enemy of enemies) {
    if (enemy.uid !== bossUid && enemy.uid.startsWith('enemy_summon_')) {
      actualSummonCount += 1;
      if (spec.summonSpeciesId !== undefined && enemy.speciesId !== spec.summonSpeciesId) {
        return false;
      }
      if (expectedSummonScaleBp !== undefined && enemy.powerScaleBp !== expectedSummonScaleBp) {
        return false;
      }
    }
  }
  if (summonCount > maxAllowedSummons || summonCount !== actualSummonCount) {
    return false;
  }
  const nonSummonEnemyCount = enemies.length - actualSummonCount;
  if (phase >= 2 && maxAllowedSummons >= 1 && nonSummonEnemyCount < 3 && summonCount === 0) {
    return false;
  }

  let cumulativeSpdDelta = 0;
  let cumulativeDefDelta = 0;
  for (let p = 2; p <= phase; p += 1) {
    cumulativeSpdDelta += spec.phaseTransitions?.[p as 2 | 3]?.spdDelta ?? 0;
    cumulativeDefDelta += spec.phaseTransitions?.[p as 2 | 3]?.defDelta ?? 0;
  }
  if (bossPacted !== true && bossSpeciesDef !== undefined) {
    const rawPowerScaleBp = bossEnemy.powerScaleBp ?? 10000;
    if (!hasCustomContent && rawPowerScaleBp < spec.minPowerScaleBp) {
      return false;
    }
    const clampedScale = Math.min(10000, Math.max(1000, rawPowerScaleBp));
    if (!hasCustomContent && Number.isFinite(bossSpeciesDef.baseStats.maxHp)) {
      const baseMaxHp = Math.max(1, Math.floor(bossSpeciesDef.baseStats.maxHp));
      const minSpawnMaxHp = Math.max(20, Math.floor((baseMaxHp * clampedScale + 5000) / 10000));
      if (bossEnemy.maxHp < minSpawnMaxHp) {
        return false;
      }
    }
    if (!hasCustomContent && Number.isFinite(bossSpeciesDef.baseStats.atk)) {
      const baseAtk = Math.max(1, Math.floor(bossSpeciesDef.baseStats.atk));
      const minSpawnAtk = Math.max(4, Math.floor((baseAtk * clampedScale + 5000) / 10000));
      if (bossEnemy.atk < minSpawnAtk) {
        return false;
      }
    }
    if ((cumulativeSpdDelta > 0 || !hasCustomContent) && Number.isFinite(bossSpeciesDef.baseStats.spd)) {
      const baseSpd = Math.max(1, Math.floor(bossSpeciesDef.baseStats.spd));
      const minSpawnSpd = Math.min(
        baseSpd,
        Math.max(2, Math.floor((baseSpd * (9000 + Math.floor(clampedScale / 10)) + 5000) / 10000)),
      );
      if (bossEnemy.spd < minSpawnSpd + cumulativeSpdDelta) {
        return false;
      }
    }
    if ((cumulativeDefDelta > 0 || !hasCustomContent) && Number.isFinite(bossSpeciesDef.baseStats.def)) {
      const baseDef = Math.max(0, Math.floor(bossSpeciesDef.baseStats.def));
      const minSpawnDef = Math.max(
        2,
        Math.floor((baseDef * clampedScale + 5000) / 10000),
      );
      if (bossEnemy.def < minSpawnDef + cumulativeDefDelta) {
        return false;
      }
    }
  }

  const safeMaxHp = Math.min(1_000_000, bossEnemy.maxHp);
  const firstThresholdBp = spec.phaseThresholdsBp[0];
  const firstThresholdHp =
    firstThresholdBp !== undefined && safeMaxHp > 1
      ? Math.max(1, Math.floor((safeMaxHp * firstThresholdBp) / 10000))
      : null;
  const nextThresholdBp = spec.phaseThresholdsBp[(phase as number) - 1];
  const nextThresholdHp =
    nextThresholdBp !== undefined && safeMaxHp > 1
      ? Math.max(1, Math.floor((safeMaxHp * nextThresholdBp) / 10000))
      : null;
  // At Turn 1 start, a registered boss can only have transitioned to Phase 2 (or Phase 3 via
  // chained `enterBattle()` replacement promotion on 3-phase bosses) if battle-entry hooks
  // legitimately pushed it over each threshold and emitted matching `boss_phase_changed` events —
  // or if the player immediately followed that entry with a single non-advancing Turn-1 input
  // (`flee` on boss or `action_ignored`) while all phase invariants still hold.
  if (battleTurn === 1 && phase > 1) {
    if (phase !== 2 && phase !== 3) {
      return false;
    }
    const boundedRawLastEvents =
      Array.isArray(rawLastEvents) && rawLastEvents.length <= MAX_LAST_EVENTS
        ? rawLastEvents
        : null;
    const singleEv =
      boundedRawLastEvents !== null && boundedRawLastEvents.length === 1
        ? boundedRawLastEvents[0]
        : undefined;
    const isTurn1NonAdvancingBossEvent =
      isPlainRecord(singleEv) &&
      ((singleEv['type'] === 'fled' &&
        singleEv['succeeded'] === false &&
        singleEv['hostilityDelta'] === 0) ||
        singleEv['type'] === 'action_ignored');
    const p1ToP2Idx =
      boundedRawLastEvents !== null
        ? boundedRawLastEvents.findIndex(
            (ev) =>
              isPlainRecord(ev) &&
              ev['type'] === 'boss_phase_changed' &&
              ev['archetypeId'] === archetypeId &&
              ev['bossUid'] === bossUid &&
              ev['fromPhase'] === 1 &&
              ev['toPhase'] === 2,
          )
        : -1;
    let p2ToP3Idx = -1;
    if (phase === 3 && p1ToP2Idx >= 0 && boundedRawLastEvents !== null) {
      const relIdx = boundedRawLastEvents
        .slice(p1ToP2Idx + 1)
        .findIndex(
          (ev) =>
            isPlainRecord(ev) &&
            ev['type'] === 'boss_phase_changed' &&
            ev['archetypeId'] === archetypeId &&
            ev['bossUid'] === bossUid &&
            ev['fromPhase'] === 2 &&
            ev['toPhase'] === 3,
        );
      if (relIdx >= 0) {
        p2ToP3Idx = p1ToP2Idx + 1 + relIdx;
      }
    }
    const hasMatchingTurn1PhaseChange =
      phase === 3 ? p1ToP2Idx >= 0 && p2ToP3Idx > p1ToP2Idx : p1ToP2Idx >= 0;
    if (!hasMatchingTurn1PhaseChange && !isTurn1NonAdvancingBossEvent) {
      return false;
    }
    const finalPhaseChangeIdx = phase === 3 ? p2ToP3Idx : p1ToP2Idx;
    const postPhaseEvents =
      !isTurn1NonAdvancingBossEvent && finalPhaseChangeIdx >= 0 && boundedRawLastEvents !== null
        ? boundedRawLastEvents.slice(finalPhaseChangeIdx + 1)
        : [];
    let hadPostPhaseShieldBreak = false;
    let hadPostPhaseActiveSwitch = false;
    for (const ev of postPhaseEvents) {
      if (!isPlainRecord(ev)) continue;
      if (ev['type'] === 'shield_broken' && ev['targetUid'] === bossUid) {
        hadPostPhaseShieldBreak = true;
      } else if (ev['type'] === 'active_switched') {
        hadPostPhaseActiveSwitch = true;
      }
    }
    if (
      activePhaseTr !== undefined &&
      activePhaseTr.shieldGain > 0 &&
      !isTurn1NonAdvancingBossEvent &&
      bossEnemy.shield < activePhaseTr.shieldGain
    ) {
      if (!hadPostPhaseActiveSwitch) {
        return false;
      }
      if (bossEnemy.shield === 0 && !hadPostPhaseShieldBreak) {
        return false;
      }
    }
  }
  if (firstThresholdHp !== null) {
    if (phase < maxPhases && bossPacted === true) {
      return false;
    }
  }
  if (nextThresholdHp !== null) {
    if (bossEnemy.hp === 0 && bossPacted !== true) {
      return false;
    }
    if (bossEnemy.hp !== 0 && bossEnemy.hp <= nextThresholdHp) {
      return false;
    }
  }
  if (firstThresholdHp !== null) {
    // Enforce Phase 2 HP <= firstThresholdHp for bosses with no self/ally healing,
    // and bound ember_kindle self-healing (+8 HP per resolved turn) on f3_kiln & f5_warden_brazier.
    if (
      (archetypeId === 'f3_abyss' || archetypeId === 'f3_fume' || archetypeId === 'f5_abyss_fume') &&
      phase === 2 &&
      bossEnemy.hp > firstThresholdHp
    ) {
      return false;
    }
    if (
      (archetypeId === 'f3_kiln' || archetypeId === 'f5_warden_brazier') &&
      phase === 2 &&
      bossEnemy.hp > firstThresholdHp + 8 * Math.max(0, battleTurn - 1)
    ) {
      return false;
    }
  }
  if ((archetypeId === 'f5_warden_brazier' || archetypeId === 'f5_abyss_fume') && phase === 3) {
    const secondThresholdBp = spec.phaseThresholdsBp[1];
    const secondThresholdHp =
      secondThresholdBp !== undefined && safeMaxHp > 1
        ? Math.max(1, Math.floor((safeMaxHp * secondThresholdBp) / 10000))
        : null;
    if (secondThresholdHp !== null && bossEnemy.hp > secondThresholdHp) {
      return false;
    }
  }

  if (charge !== null) {
    if (battleTurn < 2 || turnsSinceCharge !== 0 || bossEnemy.hp <= 0) {
      return false;
    }
    const expectedChargeSpec = spec.phaseCharges[phase as 1 | 2 | 3];
    if (
      expectedChargeSpec === undefined ||
      !isValidBossChargeStateForSave(charge, expectedChargeSpec)
    ) {
      return false;
    }
    const phaseKey = phase as 1 | 2 | 3;
    const minStartTurn =
      charge.remainingTurns === expectedChargeSpec.chargeTurns
        ? getEarliestFreshBossChargeStartTurnForSave(spec, phaseKey, expectedChargeSpec)
        : getEarliestReachableBossChargeStartTurnForSave(spec, phaseKey);
    const minTurnForRemaining =
      minStartTurn + 1 + (expectedChargeSpec.chargeTurns - charge.remainingTurns);
    if (battleTurn < minTurnForRemaining) {
      return false;
    }
    // Fresh charge starts at end of previous turn (advanceBossTurnEnd is the final step), so shield >= chargeShieldGain.
    if (
      charge.remainingTurns === expectedChargeSpec.chargeTurns &&
      bossEnemy.shield < expectedChargeSpec.chargeShieldGain
    ) {
      return false;
    }
    // Any action reducing boss shield to 0 while a shield_break-interruptible charge is active
    // immediately interrupts the charge (setting charge = null), so shield <= 0 is unreachable.
    if (expectedChargeSpec.interruptKinds.includes('shield_break') && bossEnemy.shield <= 0) {
      return false;
    }
  } else if (bossEnemy.hp > 0 && bossPacted !== true) {
    const currentChargeSpec = spec.phaseCharges[phase as 1 | 2 | 3];
    if (battleTurn === 2 && currentChargeSpec !== undefined) {
      // Turn 1 EOT always initiates charge when earliest fresh charge start is Turn 1
      // (explicit firstChargeTurn === 1 or phaseTransitions[phase].chargeOnEnter === true).
      if (
        getEarliestFreshBossChargeStartTurnForSave(spec, phase as 1 | 2 | 3, currentChargeSpec) <= 1
      ) {
        return false;
      }
      // Otherwise Turn 1 EOT incremented turnsSinceCharge from 0 -> 1 (< chargeCadenceTurns).
      if (turnsSinceCharge < 1 || turnsSinceCharge >= currentChargeSpec.chargeCadenceTurns) {
        return false;
      }
    } else if (battleTurn >= 3 && currentChargeSpec !== undefined) {
      // After any resolved turn with living boss and charge===null, advanceBossTurnEnd always increments
      // turnsSinceCharge to >= 1 (including after boss_ultimate_unleashed) and keeps it < chargeCadenceTurns.
      if (turnsSinceCharge < 1 || turnsSinceCharge >= currentChargeSpec.chargeCadenceTurns) {
        return false;
      }
    }
  }
  return true;
}

function isValidPactFactors(value: unknown): value is PactFactors {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_PACT_FACTORS_KEYS)) {
    return false;
  }
  const breakdown = value['breakdown'];
  if (
    !isBoundedNonNegInt(value['weakness'], 5) ||
    !isBoundedNonNegInt(value['sameClanCount'], 3) ||
    !isBoundedNonNegInt(value['hostility'], MAX_BOUNDED_UNIT_STAT) ||
    !isBoundedNonNegInt(value['chanceBp'], 10000) ||
    typeof value['conditionMet'] !== 'boolean' ||
    !isPlainRecord(breakdown) ||
    !hasOnlyAllowedKeys(breakdown, VALID_PACT_BREAKDOWN_KEYS) ||
    !isBoundedNonNegInt(breakdown['baseBp'], 10000) ||
    !isBoundedNonNegInt(breakdown['weaknessBp'], 10000) ||
    !isBoundedNonNegInt(breakdown['sameClanBp'], 10000) ||
    !isBoundedNonNegInt(breakdown['hostilityPenaltyBp'], MAX_BOUNDED_UNIT_STAT)
  ) {
    return false;
  }
  if (breakdown['bonusBp'] !== undefined) {
    const bonusBp = breakdown['bonusBp'];
    if (
      typeof bonusBp !== 'number' ||
      !Number.isInteger(bonusBp) ||
      bonusBp === 0 ||
      bonusBp < -MAX_PACT_BONUS_BP_SAVE ||
      bonusBp > MAX_PACT_BONUS_BP_SAVE
    ) {
      return false;
    }
  }
  const bondCondition = value['bondCondition'];
  if (bondCondition !== null) {
    if (
      !isPlainRecord(bondCondition) ||
      !hasOnlyAllowedKeys(bondCondition, VALID_BOND_CONDITION_KEYS) ||
      typeof bondCondition['kind'] !== 'string' ||
      !VALID_BOND_CONDITION_KINDS.has(bondCondition['kind'])
    ) {
      return false;
    }
    if (
      bondCondition['value'] !== undefined &&
      !isBoundedNonNegInt(bondCondition['value'], MAX_BOUNDED_UNIT_STAT)
    ) {
      return false;
    }
  }
  return true;
}

function clampSaveInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

const BOND_SYNERGY_2PC_PACT_BP_SAVE = 700;
const BOND_SYNERGY_3PC_PACT_BP_SAVE = 1400;
const BOND_SYNERGY_3PC_HOSTILITY_DELTA_SAVE = -8;
const MAX_HOSTILITY_RELIEF_SAVE = 1000;
const MAX_CALM_HOSTILITY_TOTAL_SAVE = MAX_BOUNDED_UNIT_STAT + MAX_HOSTILITY_RELIEF_SAVE;

function computeExpectedBattleStartHostilityDelta(
  relics: readonly { readonly id: string; readonly active: boolean }[],
  relicSynergyMode = false,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
): number {
  let delta = 0;
  const seenActiveRelicIds = new Set<string>();
  let bondTagCount = 0;
  for (const relic of relics) {
    if (!relic.active) {
      continue;
    }
    const def = relicsById.get(relic.id);
    if (def === undefined) {
      continue;
    }
    if (!seenActiveRelicIds.has(relic.id)) {
      seenActiveRelicIds.add(relic.id);
      if (Array.isArray(def.synergyTags) && def.synergyTags.includes('bond')) {
        bondTagCount += 1;
      }
    }
    const triggers = def.downside !== undefined ? [...def.effects, def.downside] : def.effects;
    for (const trig of triggers) {
      if (trig.hook === 'on_battle_start' && trig.op.op === 'modify_hostility') {
        delta += clampSaveInt(
          trig.op.delta,
          -MAX_HOSTILITY_RELIEF_SAVE,
          MAX_HOSTILITY_RELIEF_SAVE,
        );
      }
    }
  }
  if (relicSynergyMode && bondTagCount >= 3) {
    delta += BOND_SYNERGY_3PC_HOSTILITY_DELTA_SAVE;
  }
  return clampSaveInt(delta, -MAX_HOSTILITY_RELIEF_SAVE, MAX_HOSTILITY_RELIEF_SAVE);
}

function countSkillCalmHostility(skill: SkillDef): number {
  let total = 0;
  for (const eff of skill.effects ?? []) {
    if (eff.kind === 'calm_hostility' && Number.isFinite(eff.delta)) {
      total += clampSaveInt(Math.abs(eff.delta), 0, MAX_HOSTILITY_RELIEF_SAVE);
    }
  }
  return clampSaveInt(total, 0, MAX_CALM_HOSTILITY_TOTAL_SAVE);
}

function partyHasCalmHostilityCapability(
  members: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  for (const member of members) {
    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill !== undefined && countSkillCalmHostility(skill) > 0) {
        return true;
      }
    }
  }
  return false;
}

function computeExpectedPactBonusBp(
  relics: readonly { readonly id: string; readonly active: boolean }[],
  activeMember: { readonly hp: number; readonly affixes: readonly string[] } | undefined,
  relicSynergyMode = false,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  affixesById: ReadonlyMap<string, AffixDef> = KNOWN_AFFIXES_BY_ID,
): number {
  let pactBonusBp = 0;
  if (activeMember !== undefined && activeMember.hp > 0) {
    for (const affixId of activeMember.affixes) {
      const bonus = affixesById.get(affixId)?.statMod?.pactBonusBp;
      if (bonus !== undefined && Number.isFinite(bonus)) {
        pactBonusBp += clampSaveInt(bonus, -MAX_PACT_BONUS_BP_SAVE, MAX_PACT_BONUS_BP_SAVE);
      }
    }
  }
  const seenActiveRelicIds = new Set<string>();
  let bondTagCount = 0;
  for (const relic of relics) {
    if (!relic.active) {
      continue;
    }
    const def = relicsById.get(relic.id);
    if (def === undefined) {
      continue;
    }
    if (!seenActiveRelicIds.has(relic.id)) {
      seenActiveRelicIds.add(relic.id);
      if (Array.isArray(def.synergyTags) && def.synergyTags.includes('bond')) {
        bondTagCount += 1;
      }
    }
    const triggers = def.downside !== undefined ? [...def.effects, def.downside] : def.effects;
    for (const trig of triggers) {
      if (trig.hook === 'on_pact_calc' && trig.op.op === 'modify_pact_bp') {
        pactBonusBp += clampSaveInt(trig.op.value, -MAX_PACT_BONUS_BP_SAVE, MAX_PACT_BONUS_BP_SAVE);
      }
    }
  }
  if (relicSynergyMode) {
    if (bondTagCount >= 3) {
      pactBonusBp += BOND_SYNERGY_3PC_PACT_BP_SAVE;
    } else if (bondTagCount >= 2) {
      pactBonusBp += BOND_SYNERGY_2PC_PACT_BP_SAVE;
    }
  }
  return clampSaveInt(pactBonusBp, -MAX_PACT_BONUS_BP_SAVE, MAX_PACT_BONUS_BP_SAVE);
}

function bondConditionsEqual(
  actual: PactConditionDef | null,
  expected: PactConditionDef | null,
): boolean {
  if (actual === null || expected === null) {
    return actual === expected;
  }
  if (actual.kind !== expected.kind) {
    return false;
  }
  const expectedVal =
    expected.value !== undefined && Number.isFinite(expected.value)
      ? Math.floor(expected.value)
      : undefined;
  return actual.value === expectedVal;
}

function evaluateExpectedBondCondition(
  condition: PactConditionDef | null,
  targetEnemy: ValidatedCreatureShape,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  enemyAdvantageHits: number,
  brokenEnemyUids: readonly string[] | undefined,
  enemyAdvantageHitsByUid: Readonly<Record<string, number>> | undefined,
): boolean {
  if (condition === null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    if (brokenEnemyUids !== undefined) {
      return brokenEnemyUids.includes(targetEnemy.uid);
    }
    return enemyShieldBroken;
  }
  if (condition.kind === 'min_weakness') {
    return targetEnemy.weakness >= Math.max(1, Math.floor(condition.value ?? 1));
  }
  if (condition.kind === 'clear_adds') {
    return livingEnemyCount <= 1;
  }
  if (condition.kind === 'advantage_hits') {
    const required =
      condition.value !== undefined && Number.isFinite(condition.value)
        ? Math.max(1, Math.floor(condition.value))
        : 1;
    if (enemyAdvantageHitsByUid !== undefined) {
      const rawPerEnemy = Object.prototype.hasOwnProperty.call(
        enemyAdvantageHitsByUid,
        targetEnemy.uid,
      )
        ? enemyAdvantageHitsByUid[targetEnemy.uid]
        : 0;
      const safePerEnemy =
        typeof rawPerEnemy === 'number' && Number.isFinite(rawPerEnemy)
          ? Math.max(0, Math.floor(rawPerEnemy))
          : 0;
      return safePerEnemy >= required;
    }
    return Math.max(0, Math.floor(enemyAdvantageHits)) >= required;
  }
  if (condition.kind === 'hp_below_pct') {
    if (targetEnemy.maxHp <= 0) {
      return false;
    }
    return targetEnemy.hp * 100 < targetEnemy.maxHp * (condition.value ?? 50);
  }
  return false;
}

function isWuXingAdvantageSave(attackerEl: string, defenderEl: string): boolean {
  return (
    typeof attackerEl === 'string' &&
    Object.prototype.hasOwnProperty.call(WUXING_ADVANTAGE_TARGET_SAVE, attackerEl) &&
    WUXING_ADVANTAGE_TARGET_SAVE[attackerEl] === defenderEl
  );
}

function skillCanBreakShield(skill: SkillDef): boolean {
  const effects = skill.effects ?? [];
  return effects.some(
    (eff) =>
      eff.kind === 'strip_shield' ||
      (eff.kind === 'damage' && eff.pierceShield !== true) ||
      (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'),
  );
}

function skillCanDealHpDamage(skill: SkillDef): boolean {
  const effects = skill.effects ?? [];
  return effects.some(
    (eff) =>
      eff.kind === 'damage' ||
      (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'),
  );
}

function countSkillAdvantageHits(skill: SkillDef, targetElement: string): number {
  if (!isWuXingAdvantageSave(skill.element, targetElement)) {
    return 0;
  }
  let hits = 0;
  for (const eff of skill.effects ?? []) {
    if (eff.kind === 'damage') {
      hits +=
        eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 1
          ? Math.min(10, Math.floor(eff.hits))
          : 1;
    } else if (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield') {
      hits += 1;
    }
  }
  return hits;
}

function anyEnemyCanDamagePartyOnEnter(
  enemies: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  for (const enemy of enemies) {
    for (const skillId of enemy.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill !== undefined && skill.trigger === 'on_enter' && skillCanDealHpDamage(skill)) {
        return true;
      }
    }
  }
  return false;
}

function anyEnemyCanDamagePartyAtDepth1(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  // Path B: enemy `on_enter` breaks a party member's shield (depth 0) -> same enemy's `on_break` deals HP damage (depth 1)
  for (const enemy of enemies) {
    let hasOnEnterBreak = false;
    let hasOnBreakDamage = false;
    for (const skillId of enemy.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (skill.trigger === 'on_enter' && skillCanBreakShield(skill)) {
        hasOnEnterBreak = true;
      }
      if (skill.trigger === 'on_break' && skillCanDealHpDamage(skill)) {
        hasOnBreakDamage = true;
      }
    }
    if (hasOnEnterBreak && hasOnBreakDamage) {
      return true;
    }
  }

  // Path C: party `on_enter` deals HP damage to an enemy (depth 0) -> enemy `on_hit` deals HP damage back (depth 1)
  const partyHasDirectOnEnterDamage = partyMembers.some((member) =>
    member.skillIds.some((skillId) => {
      const skill = skillsById.get(skillId);
      return skill !== undefined && skill.trigger === 'on_enter' && skillCanDealHpDamage(skill);
    }),
  );
  if (partyHasDirectOnEnterDamage) {
    for (const enemy of enemies) {
      for (const skillId of enemy.skillIds) {
        const skill = skillsById.get(skillId);
        if (skill !== undefined && skill.trigger === 'on_hit' && skillCanDealHpDamage(skill)) {
          return true;
        }
      }
    }
  }

  return false;
}

function partyCanBreakShieldOnEnter(
  members: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[] = [],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  for (const member of members) {
    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill !== undefined && skill.trigger === 'on_enter' && skillCanBreakShield(skill)) {
        return true;
      }
    }
  }
  const partyCanTriggerOnHit =
    anyEnemyCanDamagePartyOnEnter(enemies, skillsById) ||
    anyEnemyCanDamagePartyAtDepth1(members, enemies, skillsById);
  if (partyCanTriggerOnHit) {
    for (const member of members) {
      for (const skillId of member.skillIds) {
        const skill = skillsById.get(skillId);
        if (skill !== undefined && skill.trigger === 'on_hit' && skillCanBreakShield(skill)) {
          return true;
        }
      }
    }
  }
  return false;
}

function partyCanDamageOnEnter(
  members: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[] = [],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  const partyOnHitAtDepth1 = anyEnemyCanDamagePartyOnEnter(enemies, skillsById);
  const partyCanTriggerOnHit =
    partyOnHitAtDepth1 || anyEnemyCanDamagePartyAtDepth1(members, enemies, skillsById);
  for (const member of members) {
    let hasOnEnterBreak = false;
    let hasDepth1OnHitBreak = false;
    let hasOnBreakDamage = false;
    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (skill.trigger === 'on_enter') {
        if (skillCanDealHpDamage(skill)) {
          return true;
        }
        if (skillCanBreakShield(skill)) {
          hasOnEnterBreak = true;
        }
      } else if (partyCanTriggerOnHit && skill.trigger === 'on_hit') {
        if (skillCanDealHpDamage(skill)) {
          return true;
        }
        if (partyOnHitAtDepth1 && skillCanBreakShield(skill)) {
          hasDepth1OnHitBreak = true;
        }
      } else if (skill.trigger === 'on_break' && skillCanDealHpDamage(skill)) {
        hasOnBreakDamage = true;
      }
    }
    if ((hasOnEnterBreak || hasDepth1OnHitBreak) && hasOnBreakDamage) {
      return true;
    }
  }
  return false;
}

function enemySkillPoolsCanDamagePartyDuringEnter(
  enterSkillIds: readonly string[],
  reactiveSkillIds: readonly string[],
  skillsById: ReadonlyMap<string, SkillDef>,
  aoeOnly = false,
): boolean {
  let hasReachableBreak = false;
  let hasOnBreakDamage = false;
  const matchesTargetScope = (skill: SkillDef): boolean =>
    !aoeOnly ||
    skill.target === 'enemy_all' ||
    (skill.effects ?? []).some((eff) => 'target' in eff && eff.target === 'enemy_all');
  for (const skillId of enterSkillIds) {
    const skill = skillsById.get(skillId);
    if (skill === undefined || skill.trigger !== 'on_enter') continue;
    if (skillCanDealHpDamage(skill) && matchesTargetScope(skill)) {
      return true;
    }
    if (skillCanBreakShield(skill)) {
      hasReachableBreak = true;
    }
  }
  for (const skillId of reactiveSkillIds) {
    const skill = skillsById.get(skillId);
    if (skill === undefined) continue;
    if (skill.trigger === 'on_hit') {
      if (skillCanDealHpDamage(skill) && matchesTargetScope(skill)) {
        return true;
      }
      if (skillCanBreakShield(skill)) {
        hasReachableBreak = true;
      }
    } else if (skill.trigger === 'on_break' && skillCanDealHpDamage(skill) && matchesTargetScope(skill)) {
      hasOnBreakDamage = true;
    }
  }
  return hasReachableBreak && hasOnBreakDamage;
}

function anyBossEncounterEnemyCanDamagePartyDuringEnter(
  enemies: readonly ValidatedCreatureShape[],
  bossUid: string,
  bossSpec: NonNullable<ReturnType<typeof getRegisteredBossSaveSpec>>,
  bossSpeciesId: string,
  speciesById: ReadonlyMap<string, SpeciesDef>,
  skillsById: ReadonlyMap<string, SkillDef>,
  aoeOnly = false,
): boolean {
  const bossSpecies = speciesById.get(bossSpeciesId);
  const p2Skills = bossSpec.phaseTransitions?.[2]?.phaseSkillIds ?? [];
  const p3Skills = bossSpec.phaseTransitions?.[3]?.phaseSkillIds ?? [];
  let checkedBoss = false;
  for (const enemy of enemies) {
    if (enemy.uid === bossUid) {
      checkedBoss = true;
      const bossEnterSkills = [
        ...(bossSpecies !== undefined && bossSpecies.skillIds.length > 0
          ? bossSpecies.skillIds
          : enemy.skillIds),
        ...p2Skills,
      ];
      const bossReactiveSkills = [
        ...enemy.skillIds,
        ...(bossSpecies?.skillIds ?? []),
        ...p2Skills,
        ...p3Skills,
      ];
      if (
        enemySkillPoolsCanDamagePartyDuringEnter(
          bossEnterSkills,
          bossReactiveSkills,
          skillsById,
          aoeOnly,
        )
      ) {
        return true;
      }
    } else if (enemy.uid.startsWith('enemy_summon_')) {
      // Summoned reinforcements never run `on_enter` during `enterBattle()` (initialEnemyUids only).
      if (enemySkillPoolsCanDamagePartyDuringEnter([], enemy.skillIds, skillsById, aoeOnly)) {
        return true;
      }
    } else {
      if (
        enemySkillPoolsCanDamagePartyDuringEnter(
          enemy.skillIds,
          enemy.skillIds,
          skillsById,
          aoeOnly,
        )
      ) {
        return true;
      }
    }
  }
  if (!checkedBoss && bossSpecies !== undefined) {
    const bossEnterSkills = [...bossSpecies.skillIds, ...p2Skills];
    const bossReactiveSkills = [...bossSpecies.skillIds, ...p2Skills, ...p3Skills];
    if (
      enemySkillPoolsCanDamagePartyDuringEnter(
        bossEnterSkills,
        bossReactiveSkills,
        skillsById,
        aoeOnly,
      )
    ) {
      return true;
    }
  }
  if (bossSpec.summonSpeciesId !== undefined) {
    const summonSpecies = speciesById.get(bossSpec.summonSpeciesId);
    if (
      summonSpecies !== undefined &&
      enemySkillPoolsCanDamagePartyDuringEnter([], summonSpecies.skillIds, skillsById, aoeOnly)
    ) {
      return true;
    }
  }
  return false;
}

function buildEnemiesWithBossEarlySkillsForEnter(
  enemies: readonly ValidatedCreatureShape[],
  bossUid: string,
  bossSpec: NonNullable<ReturnType<typeof getRegisteredBossSaveSpec>>,
  speciesById: ReadonlyMap<string, SpeciesDef>,
): readonly ValidatedCreatureShape[] {
  const bossEnemy = enemies.find((e) => e.uid === bossUid);
  if (bossEnemy === undefined) {
    return enemies;
  }
  const extraBossSkills = new Set<string>(bossEnemy.skillIds);
  const bossSp = speciesById.get(bossEnemy.speciesId);
  if (bossSp !== undefined) {
    for (const sid of bossSp.skillIds) {
      extraBossSkills.add(sid);
    }
  }
  const p2Tr = bossSpec.phaseTransitions?.[2];
  if (p2Tr?.phaseSkillIds !== undefined) {
    for (const sid of p2Tr.phaseSkillIds) {
      extraBossSkills.add(sid);
    }
  }
  const enrichedBoss: ValidatedCreatureShape = {
    ...bossEnemy,
    skillIds: Array.from(extraBossSkills),
  };
  return enemies.map((e) => (e.uid === bossUid ? enrichedBoss : e));
}

function skillHasPassiveShieldBlockedDamage(skill: SkillDef | undefined): boolean {
  if (
    skill === undefined ||
    (skill.trigger !== 'on_enter' && skill.trigger !== 'on_hit' && skill.trigger !== 'on_break') ||
    !Array.isArray(skill.effects) ||
    skill.effects.length === 0
  ) {
    return false;
  }
  return skill.effects.some(
    (eff) =>
      (eff.kind === 'damage' && eff.pierceShield !== true && eff.power > 0) ||
      (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'),
  );
}

interface MemberPostPhaseShieldProfile {
  readonly canBreakShield: boolean;
  readonly hasNonPierceDamage: boolean;
  readonly hasUnboundedStrip: boolean;
  readonly maxFixedStrip: number;
}

function computeMemberPostPhaseShieldProfile(
  member: ValidatedCreatureShape,
  skillsById: ReadonlyMap<string, SkillDef>,
  reactiveRepeatCount: number,
  allowOnEnter: boolean,
  allowOnHit: boolean,
): MemberPostPhaseShieldProfile {
  let canBreakShield = false;
  let hasNonPierceDamage = false;
  let hasUnboundedStrip = false;
  let maxFixedStrip = 0;
  let memberCanTriggerOwnOnBreak = false;
  const repeatMult = Math.max(1, reactiveRepeatCount);
  const scaleBp =
    member.powerScaleBp !== undefined &&
    Number.isFinite(member.powerScaleBp) &&
    member.powerScaleBp > 0
      ? Math.max(1, Math.min(100000, Math.floor(member.powerScaleBp)))
      : 10000;

  for (const skillId of member.skillIds) {
    const skill = skillsById.get(skillId);
    if (
      skill === undefined ||
      !Array.isArray(skill.effects) ||
      skill.effects.length === 0
    ) {
      continue;
    }
    if (
      ((allowOnEnter && skill.trigger === 'on_enter') ||
        (allowOnHit && skill.trigger === 'on_hit')) &&
      skillCanBreakShield(skill)
    ) {
      memberCanTriggerOwnOnBreak = true;
      canBreakShield = true;
    }
  }

  for (const skillId of member.skillIds) {
    const skill = skillsById.get(skillId);
    if (
      skill === undefined ||
      !Array.isArray(skill.effects) ||
      skill.effects.length === 0
    ) {
      continue;
    }
    let mult = 0;
    if (skill.trigger === 'on_enter' && allowOnEnter) {
      mult = 1;
    } else if (skill.trigger === 'on_hit' && allowOnHit) {
      // `passives.ts:159` enforces `onHitTriggeredUids` strictly once per unit per turn.
      mult = 1;
    } else if (skill.trigger === 'on_break' && memberCanTriggerOwnOnBreak) {
      mult = repeatMult;
    } else {
      continue;
    }
    if (skillCanBreakShield(skill)) {
      canBreakShield = true;
    }
    if (skillHasPassiveShieldBlockedDamage(skill)) {
      hasNonPierceDamage = true;
    }
    for (const eff of skill.effects) {
      if (eff.kind !== 'strip_shield') continue;
      if (eff.power === undefined) {
        hasUnboundedStrip = true;
      } else if (Number.isFinite(eff.power) && eff.power > 0) {
        const safePower = Math.floor(eff.power);
        const scaled =
          scaleBp === 10000
            ? safePower
            : Math.max(1, Math.floor((safePower * scaleBp + 5000) / 10000));
        maxFixedStrip += scaled * mult;
      }
    }
  }

  return {
    canBreakShield,
    hasNonPierceDamage,
    hasUnboundedStrip,
    maxFixedStrip,
  };
}

function isValidTriggeredEffectForSave(
  trig: unknown,
): trig is RelicDef['effects'][number] {
  if (trig === null || trig === undefined || typeof trig !== 'object' || Array.isArray(trig)) {
    return false;
  }
  const op = (trig as { readonly op?: unknown }).op;
  return op !== null && op !== undefined && typeof op === 'object' && !Array.isArray(op);
}

function triggeredEffectCanCauseTurn1EotDamage(
  trig: unknown,
  source: 'relic' | 'affix',
): boolean {
  if (!isValidTriggeredEffectForSave(trig)) {
    return false;
  }
  if (
    trig.op.op !== 'apply_status' ||
    typeof trig.op.stacks !== 'number' ||
    !Number.isFinite(trig.op.stacks) ||
    Math.floor(trig.op.stacks) <= 0 ||
    typeof trig.op.statusId !== 'string'
  ) {
    return false;
  }
  const isUnconditionalOnHit =
    trig.hook === 'on_hit' &&
    (trig.triggerStatusId === undefined ||
      (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length === 0));
  const isBattleStartRelic = source === 'relic' && trig.hook === 'on_battle_start';
  if (!isUnconditionalOnHit && !isBattleStartRelic) {
    return false;
  }
  const statusId = trig.op.statusId.trim();
  if (statusId === 'corrode' && trig.op.target === 'enemy') {
    return true;
  }
  if (statusId === 'pending_echo' && trig.op.target === 'self') {
    return true;
  }
  return false;
}

function skillCanTriggerTurn1EotDamage(skill: SkillDef): boolean {
  const effects = skill.effects;
  if (effects !== undefined && effects.length > 0) {
    for (const eff of effects) {
      if (eff.kind === 'damage' && typeof eff.echoRatioBp === 'number' && eff.echoRatioBp > 0) {
        return true;
      }
      if (
        eff.kind === 'apply_status' &&
        typeof eff.stacks === 'number' &&
        eff.stacks > 0 &&
        typeof eff.statusId === 'string'
      ) {
        if (
          eff.statusId === 'corrode' &&
          (eff.target === 'target' || eff.target === 'enemy_all')
        ) {
          return true;
        }
        if (
          eff.statusId === 'pending_echo' &&
          (eff.target === 'self' || eff.target === 'ally_all')
        ) {
          return true;
        }
      }
    }
    return false;
  }
  if (
    skill.effect === 'apply_status' &&
    typeof skill.statusStacks === 'number' &&
    skill.statusStacks > 0 &&
    typeof skill.statusId === 'string'
  ) {
    if (
      skill.statusId === 'corrode' &&
      skill.target !== 'self' &&
      skill.target !== 'ally_all' &&
      skill.target !== 'ally_active'
    ) {
      return true;
    }
    if (
      skill.statusId === 'pending_echo' &&
      (skill.target === 'self' || skill.target === 'ally_all' || skill.target === 'ally_active')
    ) {
      return true;
    }
  }
  return false;
}

function partyCanTriggerMultiBossPhaseOnTurn1(
  members: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[] = [],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
  relics: readonly { readonly id: string; readonly active: boolean }[] = [],
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  affixesById: ReadonlyMap<string, AffixDef> = KNOWN_AFFIXES_BY_ID,
): boolean {
  if (partyCanDamageOnEnter(members, enemies, skillsById)) {
    return true;
  }
  for (const member of members) {
    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (
        (skill.trigger === 'on_turn_end' ||
          skill.trigger === 'on_hit' ||
          skill.trigger === 'on_break') &&
        skillCanDealHpDamage(skill)
      ) {
        return true;
      }
      if (skillCanTriggerTurn1EotDamage(skill)) {
        return true;
      }
    }
    for (const affixId of member.affixes) {
      const affix = affixesById.get(affixId);
      if (affix === undefined) {
        continue;
      }
      if (
        Array.isArray(affix.effects) &&
        affix.effects.some((trig) => triggeredEffectCanCauseTurn1EotDamage(trig, 'affix'))
      ) {
        return true;
      }
    }
  }
  for (const relic of relics) {
    if (!relic.active) {
      continue;
    }
    const relicDef = relicsById.get(relic.id);
    if (relicDef === undefined) {
      continue;
    }
    if (
      Array.isArray(relicDef.effects) &&
      relicDef.effects.some((trig) => triggeredEffectCanCauseTurn1EotDamage(trig, 'relic'))
    ) {
      return true;
    }
    if (
      isValidTriggeredEffectForSave(relicDef.downside) &&
      triggeredEffectCanCauseTurn1EotDamage(relicDef.downside, 'relic')
    ) {
      return true;
    }
  }
  return false;
}

function skillGrantsShield(skill: SkillDef): boolean {
  if (skill.effect === 'shield') {
    return true;
  }
  const effects = skill.effects ?? [];
  return effects.some(
    (eff) =>
      eff.kind === 'shield' ||
      (eff.kind === 'detonate_status' && eff.bonusEffect === 'shield'),
  );
}

function skillGrantsAllyAllShield(skill: SkillDef): boolean {
  if (skill.target !== 'ally_all') {
    return false;
  }
  if (skill.effect === 'shield') {
    return true;
  }
  const effects = skill.effects ?? [];
  return effects.some((eff) => eff.kind === 'shield');
}

function partyCanDamageEnemyAtDepth0(
  partyMembers: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  return partyMembers.some((member) =>
    member.skillIds.some((skillId) => {
      const skill = skillsById.get(skillId);
      return skill !== undefined && skill.trigger === 'on_enter' && skillCanDealHpDamage(skill);
    }),
  );
}

/**
 * Returns true iff the party can deal HP damage to an enemy at passive depth 0 or 1 on Turn 1,
 * which is required for an enemy's `on_hit` passive to trigger within `MAX_PASSIVE_DEPTH = 2`.
 */
function partyCanTriggerEnemyOnHitOnTurn1(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  if (partyCanDamageEnemyAtDepth0(partyMembers, skillsById)) {
    return true;
  }
  const partyOnHitAtDepth1 = anyEnemyCanDamagePartyOnEnter(enemies, skillsById);
  for (const member of partyMembers) {
    let hasOnEnterBreak = false;
    let hasOnBreakDamage = false;
    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (skill.trigger === 'on_enter' && skillCanBreakShield(skill)) {
        hasOnEnterBreak = true;
      } else if (partyOnHitAtDepth1 && skill.trigger === 'on_hit' && skillCanDealHpDamage(skill)) {
        return true;
      } else if (skill.trigger === 'on_break' && skillCanDealHpDamage(skill)) {
        hasOnBreakDamage = true;
      }
    }
    if (hasOnEnterBreak && hasOnBreakDamage) {
      return true;
    }
  }
  return false;
}

function enemyHasTurn1ShieldBreakPassive(
  enemy: ValidatedCreatureShape,
  canTriggerEnemyOnHitAtDepth1: boolean,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  for (const skillId of enemy.skillIds) {
    const skill = skillsById.get(skillId);
    if (skill === undefined || !skillCanBreakShield(skill)) {
      continue;
    }
    if (skill.trigger === 'on_enter') {
      return true;
    }
    if (canTriggerEnemyOnHitAtDepth1 && skill.trigger === 'on_hit') {
      return true;
    }
  }
  return false;
}

function enemyCanRegainShieldOnTurn1(
  enemy: ValidatedCreatureShape,
  allEnemies: readonly ValidatedCreatureShape[],
  partyMembers: readonly ValidatedCreatureShape[] = [],
  bossState?: BossBattleState,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): boolean {
  if (bossState !== undefined && bossState.phase >= 2) {
    return true;
  }
  const partyDamagesAtDepth0 = partyCanDamageEnemyAtDepth0(partyMembers, skillsById);
  const partyCanTriggerEnemyOnHit = partyCanTriggerEnemyOnHitOnTurn1(
    partyMembers,
    allEnemies,
    skillsById,
  );
  let hasOnBreakShield = false;
  for (const skillId of enemy.skillIds) {
    const skill = skillsById.get(skillId);
    if (skill === undefined) {
      continue;
    }
    if (skill.trigger === 'on_enter' && skillGrantsShield(skill)) {
      return true;
    }
    if (partyCanTriggerEnemyOnHit && skill.trigger === 'on_hit' && skillGrantsShield(skill)) {
      return true;
    }
    if (skill.trigger === 'on_break' && skillGrantsShield(skill)) {
      hasOnBreakShield = true;
    }
  }
  if (
    hasOnBreakShield &&
    enemyHasTurn1ShieldBreakPassive(enemy, partyDamagesAtDepth0, skillsById)
  ) {
    return true;
  }
  for (const ally of allEnemies) {
    if (ally.uid === enemy.uid) {
      continue;
    }
    let allyHasOnBreakAllyShield = false;
    for (const skillId of ally.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined || !skillGrantsAllyAllShield(skill)) {
        continue;
      }
      if (skill.trigger === 'on_enter') {
        return true;
      }
      if (partyCanTriggerEnemyOnHit && skill.trigger === 'on_hit') {
        return true;
      }
      if (skill.trigger === 'on_break') {
        allyHasOnBreakAllyShield = true;
      }
    }
    if (
      allyHasOnBreakAllyShield &&
      enemyHasTurn1ShieldBreakPassive(ally, partyDamagesAtDepth0, skillsById)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Counts the maximum additional enemy shields that can be granted during Turn-1 passives
 * (before post-enter boss transitions) and re-broken within `MAX_PASSIVE_DEPTH = 2`.
 */
function computeExtraTurn1PassiveEnemyShields(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  canBreakAfterEnemyOnEnter: boolean,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): number {
  const enemyCount = Math.max(1, enemies.length);
  const partyCount = Math.max(1, partyMembers.length);
  const partyDamagesAtDepth0 = partyCanDamageEnemyAtDepth0(partyMembers, skillsById);
  const partyCanTriggerEnemyOnHit = partyCanTriggerEnemyOnHitOnTurn1(
    partyMembers,
    enemies,
    skillsById,
  );
  let extraShields = 0;

  for (const enemy of enemies) {
    let onHitAllyAll = false;
    let onHitSelf = false;
    let onEnterAllyAll = false;
    let onEnterSelf = false;
    let onBreakAllyAll = false;
    let onBreakSelf = false;

    for (const skillId of enemy.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined || !skillGrantsShield(skill)) {
        continue;
      }
      const isAllyAll = skillGrantsAllyAllShield(skill);
      if (skill.trigger === 'on_hit') {
        if (isAllyAll) onHitAllyAll = true;
        else onHitSelf = true;
      } else if (skill.trigger === 'on_enter') {
        if (isAllyAll) onEnterAllyAll = true;
        else onEnterSelf = true;
      } else if (skill.trigger === 'on_break') {
        if (isAllyAll) onBreakAllyAll = true;
        else onBreakSelf = true;
      }
    }

    // Enemy `on_hit` fires at most once per enemy on Turn 1 (`onHitTriggeredUids`).
    if (partyCanTriggerEnemyOnHit) {
      if (onHitAllyAll) {
        extraShields += enemyCount;
      } else if (onHitSelf) {
        extraShields += 1;
      }
    }

    // Enemy `on_enter` shields run AFTER active party `on_enter`, so they only create
    // re-breakable shields when a party member can still break shields after enemy `on_enter`.
    if (canBreakAfterEnemyOnEnter) {
      if (onEnterAllyAll) {
        extraShields += enemyCount;
      } else if (onEnterSelf) {
        extraShields += 1;
      }
    }

    // Enemy `on_break` shields require that enemy to break a party shield on Turn 1.
    const enemyCanBreakPartyForReBreak =
      (canBreakAfterEnemyOnEnter &&
        enemyHasTurn1ShieldBreakPassive(enemy, partyDamagesAtDepth0, skillsById)) ||
      (partyDamagesAtDepth0 &&
        enemy.skillIds.some((skillId) => {
          const skill = skillsById.get(skillId);
          return skill !== undefined && skill.trigger === 'on_hit' && skillCanBreakShield(skill);
        }));
    if (enemyCanBreakPartyForReBreak) {
      if (onBreakAllyAll) {
        extraShields += enemyCount * partyCount;
      } else if (onBreakSelf) {
        extraShields += partyCount;
      }
    }
  }

  return extraShields;
}

function computeMaxTurn1AdvantageHits(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  targetEnemy: ValidatedCreatureShape,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): number {
  const partyOnHitAtDepth1 = anyEnemyCanDamagePartyOnEnter(enemies, skillsById);
  const partyCanTriggerOnHit =
    partyOnHitAtDepth1 || anyEnemyCanDamagePartyAtDepth1(partyMembers, enemies, skillsById);
  const baseBreakScale = Math.max(1, enemies.length);
  let maxHits = 0;

  for (const member of partyMembers) {
    let memberCanBreakForOnBreak = false;
    let bestOnHitAdvHits = 0;
    let onHitCanBreakForOnBreak = false;

    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (skill.trigger === 'on_enter') {
        if (skillCanBreakShield(skill)) {
          memberCanBreakForOnBreak = true;
        }
        maxHits += countSkillAdvantageHits(skill, targetEnemy.element);
      } else if (partyCanTriggerOnHit && skill.trigger === 'on_hit') {
        // Per-unit once-per-turn `on_hit` guardrail (`passives.ts` `onHitTriggeredUids`):
        // at most one `on_hit` skill can fire per party member on Turn 1.
        const advHits = countSkillAdvantageHits(skill, targetEnemy.element);
        if (advHits > bestOnHitAdvHits) {
          bestOnHitAdvHits = advHits;
        }
        // Only depth-1 `on_hit` breaks can cascade into `on_break` at depth 2 (MAX_PASSIVE_DEPTH = 2).
        if (partyOnHitAtDepth1 && skillCanBreakShield(skill)) {
          onHitCanBreakForOnBreak = true;
        }
      }
    }

    maxHits += bestOnHitAdvHits;

    if (memberCanBreakForOnBreak || onHitCanBreakForOnBreak) {
      const memberCanBreakAfterEnemyOnEnter =
        onHitCanBreakForOnBreak ||
        (partyMembers.length > 1 && partyCanTriggerOnHit && memberCanBreakForOnBreak);
      const memberBreakScale =
        baseBreakScale +
        computeExtraTurn1PassiveEnemyShields(
          partyMembers,
          enemies,
          memberCanBreakAfterEnemyOnEnter,
          skillsById,
        );
      for (const skillId of member.skillIds) {
        const skill = skillsById.get(skillId);
        if (skill === undefined || skill.trigger !== 'on_break') {
          continue;
        }
        maxHits += countSkillAdvantageHits(skill, targetEnemy.element) * memberBreakScale;
      }
    }
  }

  return maxHits;
}

function computeMaxTurn1PartyCalmHostility(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): number {
  const partyOnHitAtDepth1 = anyEnemyCanDamagePartyOnEnter(enemies, skillsById);
  const partyCanTriggerOnHit =
    partyOnHitAtDepth1 || anyEnemyCanDamagePartyAtDepth1(partyMembers, enemies, skillsById);
  const baseBreakScale = Math.max(1, enemies.length);
  let maxCalm = 0;

  for (const member of partyMembers) {
    let memberCanBreakForOnBreak = false;
    let bestOnHitCalm = 0;
    let onHitCanBreakForOnBreak = false;

    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      if (skill.trigger === 'on_enter') {
        if (skillCanBreakShield(skill)) {
          memberCanBreakForOnBreak = true;
        }
        maxCalm += countSkillCalmHostility(skill);
      } else if (partyCanTriggerOnHit && skill.trigger === 'on_hit') {
        const calm = countSkillCalmHostility(skill);
        if (calm > bestOnHitCalm) {
          bestOnHitCalm = calm;
        }
        if (partyOnHitAtDepth1 && skillCanBreakShield(skill)) {
          onHitCanBreakForOnBreak = true;
        }
      }
    }

    maxCalm += bestOnHitCalm;

    if (memberCanBreakForOnBreak || onHitCanBreakForOnBreak) {
      const memberCanBreakAfterEnemyOnEnter =
        onHitCanBreakForOnBreak ||
        (partyMembers.length > 1 && partyCanTriggerOnHit && memberCanBreakForOnBreak);
      const memberBreakScale =
        baseBreakScale +
        computeExtraTurn1PassiveEnemyShields(
          partyMembers,
          enemies,
          memberCanBreakAfterEnemyOnEnter,
          skillsById,
        );
      for (const skillId of member.skillIds) {
        const skill = skillsById.get(skillId);
        if (skill === undefined || skill.trigger !== 'on_break') {
          continue;
        }
        maxCalm += countSkillCalmHostility(skill) * memberBreakScale;
      }
    }
  }

  return clampSaveInt(maxCalm, 0, MAX_CALM_HOSTILITY_TOTAL_SAVE);
}

/**
 * Computes a sound per-turn upper bound on `calm_hostility` reduction that the party can apply to
 * any single enemy during one completed battle turn (`active` skill + `on_enter` switch/KO
 * promotion + `on_turn_end` + per-member once-per-turn `on_hit` + `on_break` scaled by
 * breakable enemy shields in the turn).
 */
function computeMaxPerTurnPartyCalmHostility(
  partyMembers: readonly ValidatedCreatureShape[],
  enemies: readonly ValidatedCreatureShape[],
  isBoss: boolean,
  skillsById: ReadonlyMap<string, SkillDef> = KNOWN_SKILLS_BY_ID,
): number {
  let maxActiveCalm = 0;
  let sumOnEnterCalm = 0;
  let maxMemberOnTurnEndCalm = 0;
  let sumOnHitCalm = 0;
  let maxMemberOnBreakCalm = 0;

  for (const member of partyMembers) {
    let memberOnEnterCalm = 0;
    let memberOnTurnEndCalm = 0;
    let memberBestOnHitCalm = 0;
    let memberOnBreakCalm = 0;

    for (const skillId of member.skillIds) {
      const skill = skillsById.get(skillId);
      if (skill === undefined) {
        continue;
      }
      const calm = countSkillCalmHostility(skill);
      if (calm <= 0) {
        continue;
      }
      if (skill.trigger === 'active') {
        if (calm > maxActiveCalm) {
          maxActiveCalm = calm;
        }
      } else if (skill.trigger === 'on_enter') {
        memberOnEnterCalm += calm;
      } else if (skill.trigger === 'on_turn_end') {
        memberOnTurnEndCalm += calm;
      } else if (skill.trigger === 'on_hit') {
        // Per-unit once-per-turn `on_hit` guardrail (`passives.ts` `onHitTriggeredUids`)
        if (calm > memberBestOnHitCalm) {
          memberBestOnHitCalm = calm;
        }
      } else if (skill.trigger === 'on_break') {
        memberOnBreakCalm += calm;
      }
    }

    sumOnEnterCalm += memberOnEnterCalm;
    if (memberOnTurnEndCalm > maxMemberOnTurnEndCalm) {
      maxMemberOnTurnEndCalm = memberOnTurnEndCalm;
    }
    sumOnHitCalm += memberBestOnHitCalm;
    if (memberOnBreakCalm > maxMemberOnBreakCalm) {
      maxMemberOnBreakCalm = memberOnBreakCalm;
    }
  }

  let maxOnBreakPerTurn = 0;
  if (maxMemberOnBreakCalm > 0) {
    const enemyCount = Math.max(1, enemies.length);
    const partyCount = Math.max(1, partyMembers.length);
    let maxEnemyShieldsBreakable = enemyCount;

    for (const enemy of enemies) {
      let activeAllyAll = false;
      let activeSelf = false;
      let onHitAllyAll = false;
      let onHitSelf = false;

      for (const skillId of enemy.skillIds) {
        const skill = skillsById.get(skillId);
        if (skill === undefined || !skillGrantsShield(skill)) {
          continue;
        }
        const isAllyAll = skillGrantsAllyAllShield(skill);
        if (skill.trigger === 'active') {
          if (isAllyAll) activeAllyAll = true;
          else activeSelf = true;
        } else if (skill.trigger === 'on_hit') {
          if (isAllyAll) onHitAllyAll = true;
          else onHitSelf = true;
        } else if (skill.trigger === 'on_turn_end') {
          maxEnemyShieldsBreakable += isAllyAll ? enemyCount : 1;
        } else if (skill.trigger === 'on_break') {
          maxEnemyShieldsBreakable += isAllyAll ? enemyCount * partyCount : partyCount;
        }
      }

      if (activeAllyAll) maxEnemyShieldsBreakable += enemyCount;
      else if (activeSelf) maxEnemyShieldsBreakable += 1;

      if (onHitAllyAll) maxEnemyShieldsBreakable += enemyCount;
      else if (onHitSelf) maxEnemyShieldsBreakable += 1;
    }

    if (isBoss) {
      // Conservative allowance for boss phase transitions / summons / ultimate shield grants
      maxEnemyShieldsBreakable += Math.max(enemyCount, MAX_BATTLE_ENEMIES) * 3 + 1;
    }

    maxOnBreakPerTurn = Math.min(
      MAX_CALM_HOSTILITY_TOTAL_SAVE,
      maxMemberOnBreakCalm * maxEnemyShieldsBreakable,
    );
  }

  // Voluntary `switch_active` and mid-turn KO promotion can only fire `on_enter` with >= 2 party members.
  const perTurnOnEnter = partyMembers.length > 1 ? sumOnEnterCalm : 0;

  return clampSaveInt(
    maxActiveCalm + perTurnOnEnter + maxMemberOnTurnEndCalm + sumOnHitCalm + maxOnBreakPerTurn,
    0,
    MAX_CALM_HOSTILITY_TOTAL_SAVE,
  );
}

function computeEnemySignedHostilityAfterStart(
  enemy: ValidatedCreatureShape,
  battleStartHostilityDelta: number,
  speciesById: ReadonlyMap<string, SpeciesDef>,
  bossState?: BossBattleState,
): number {
  const enemySpec = speciesById.get(enemy.speciesId);
  const initialEnemyHostility =
    enemySpec !== undefined && Number.isFinite(enemySpec.baseHostility)
      ? Math.max(0, Math.floor(enemySpec.baseHostility))
      : 0;
  // Boss-summoned reinforcements spawn mid-battle via `createSummonedReinforcement` after
  // `applyBattleStartRelicAndAffixHooks`, so they NEVER receive `battleStartHostilityDelta`
  // (neither positive nor negative).
  const isBossSummon =
    bossState !== undefined &&
    bossState.summonCount > 0 &&
    enemy.uid.startsWith('enemy_summon_');
  const effectiveStartHostilityDelta = isBossSummon ? 0 : battleStartHostilityDelta;
  // Mirror live sim (`relics.ts:1631` skips `applyEnemyHostilityDelta` when delta === 0):
  // only clamp `initialEnemyHostility` to `MAX_HOSTILITY_RELIEF_SAVE` when a non-zero
  // battle-start hostility delta actually invokes `applyEnemyHostilityDelta(..., MAX_HOSTILITY_DELTA)`.
  if (effectiveStartHostilityDelta === 0) {
    return Math.min(
      isBossSummon ? 1_000_000 : MAX_BOUNDED_UNIT_STAT,
      initialEnemyHostility,
    );
  }
  const clampedInitialHostility = Math.min(MAX_HOSTILITY_RELIEF_SAVE, initialEnemyHostility);
  return Math.min(
    MAX_HOSTILITY_RELIEF_SAVE,
    clampedInitialHostility + effectiveStartHostilityDelta,
  );
}

function isValidRelicInstance(
  value: unknown,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  knownBattleRewardRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): boolean {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_RELIC_INSTANCE_KEYS)) {
    return false;
  }
  const id = value['id'];
  const maxCharges = value['maxCharges'];
  return (
    isValidNonEmptyId(id) &&
    (relicsById.has(id) || knownBattleRewardRelicIds.has(id)) &&
    typeof value['active'] === 'boolean' &&
    isBoundedNonNegInt(value['charges']) &&
    (maxCharges === null || isBoundedNonNegInt(maxCharges)) &&
    isBoundedNonNegInt(value['triggeredCount'])
  );
}

interface ValidatedRoomShape {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly center: { readonly x: number; readonly y: number };
  readonly kind: string;
}

function isPointInValidatedRoom(
  point: { readonly x: number; readonly y: number },
  room: ValidatedRoomShape,
): boolean {
  return (
    point.x >= room.x &&
    point.x < room.x + room.width &&
    point.y >= room.y &&
    point.y < room.y + room.height
  );
}

function isValidRoom(value: unknown, width: number, height: number): boolean {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_ROOM_KEYS)) {
    return false;
  }
  const rx = value['x'];
  const ry = value['y'];
  const rw = value['width'];
  const rh = value['height'];
  const center = value['center'];
  return (
    isBoundedNonNegInt(value['id']) &&
    isBoundedNonNegInt(rx) &&
    isBoundedNonNegInt(ry) &&
    isBoundedPositiveInt(rw) &&
    isBoundedPositiveInt(rh) &&
    rx + rw <= width &&
    ry + rh <= height &&
    isPointInBounds(center, width, height) &&
    isValidPoint(center) &&
    center.x >= rx &&
    center.x < rx + rw &&
    center.y >= ry &&
    center.y < ry + rh &&
    typeof value['kind'] === 'string' &&
    VALID_ROOM_KINDS.has(value['kind'])
  );
}

function isValidEncounterNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly string[],
  allowFallbackEncounters = false,
  speciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
): boolean {
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_ENCOUNTER_NODE_KEYS) ||
    !isValidNonEmptyId(value['id']) ||
    !isValidNonEmptyId(value['speciesId']) ||
    (!speciesById.has(value['speciesId']) &&
      (!allowFallbackEncounters || !FALLBACK_ENCOUNTER_SPECIES_IDS.has(value['speciesId']))) ||
    !isPointInBounds(value['pos'], width, height) ||
    typeof value['tier'] !== 'string' ||
    !VALID_ENCOUNTER_TIERS.has(value['tier']) ||
    typeof value['aiState'] !== 'string' ||
    !VALID_AI_STATES.has(value['aiState']) ||
    !isBoundedNonNegInt(value['aggroRadius']) ||
    typeof value['resolved'] !== 'boolean'
  ) {
    return false;
  }
  const rawDisengageGraceSteps = value['disengageGraceSteps'];
  if (
    rawDisengageGraceSteps !== undefined &&
    (!isBoundedPositiveInt(rawDisengageGraceSteps, MAX_ENCOUNTER_DISENGAGE_GRACE_STEPS_SAVE) ||
      value['resolved'] !== false ||
      value['tier'] === 'boss' ||
      value['aiState'] !== 'idle')
  ) {
    return false;
  }
  const pos = value['pos'] as { readonly x: number; readonly y: number };
  return tiles[pos.y * width + pos.x] !== 'wall';
}

function isValidShrineNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly string[],
): boolean {
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_SHRINE_NODE_KEYS) ||
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(value['pos'], width, height) ||
    typeof value['claimed'] !== 'boolean'
  ) {
    return false;
  }
  const pos = value['pos'] as { readonly x: number; readonly y: number };
  return tiles[pos.y * width + pos.x] !== 'wall';
}

function isValidSanctuaryNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is { readonly id: string; readonly pos: { readonly x: number; readonly y: number }; readonly used: boolean } {
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_SANCTUARY_NODE_KEYS) ||
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(value['pos'], width, height) ||
    typeof value['used'] !== 'boolean'
  ) {
    return false;
  }
  const pos = value['pos'] as { readonly x: number; readonly y: number };
  return tiles[pos.y * width + pos.x] !== 'wall';
}

function isValidVaultNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is {
  readonly id: string;
  readonly pos: { readonly x: number; readonly y: number };
  readonly opened: boolean;
  readonly alertRadius: number;
} {
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_VAULT_NODE_KEYS) ||
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(value['pos'], width, height) ||
    typeof value['opened'] !== 'boolean' ||
    !isBoundedPositiveInt(value['alertRadius'], MAX_VAULT_ALERT_RADIUS)
  ) {
    return false;
  }
  const pos = value['pos'] as { readonly x: number; readonly y: number };
  return tiles[pos.y * width + pos.x] !== 'wall';
}

function isValidAltarNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is {
  readonly id: string;
  readonly pos: { readonly x: number; readonly y: number };
  readonly kind: AltarKind;
  readonly used: boolean;
  readonly hpCostPct: number;
} {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_ALTAR_NODE_KEYS.size ||
    !keys.every((k) => VALID_ALTAR_NODE_KEYS.has(k))
  ) {
    return false;
  }
  const pos = value['pos'];
  const kind = value['kind'];
  const hpCostPct = value['hpCostPct'];
  if (
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(pos, width, height) ||
    !isPlainRecord(pos) ||
    Object.keys(pos).length !== 2 ||
    typeof kind !== 'string' ||
    !VALID_ALTAR_KINDS.has(kind) ||
    typeof value['used'] !== 'boolean' ||
    !isSafeInt(hpCostPct) ||
    hpCostPct < MIN_ALTAR_HP_COST_PCT ||
    hpCostPct > MAX_ALTAR_HP_COST_PCT
  ) {
    return false;
  }
  const typedPos = pos as { readonly x: number; readonly y: number };
  const tile = tiles[typedPos.y * width + typedPos.x];
  return tile !== 'wall' && tile !== 'stairs_down';
}

function isValidEliteTrialNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is {
  readonly id: string;
  readonly pos: { readonly x: number; readonly y: number };
  readonly kind: EliteTrialKind;
  readonly rewardKind: EliteTrialRewardKind;
  readonly resolved: boolean;
} {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_ELITE_TRIAL_NODE_KEYS.size ||
    !keys.every((k) => VALID_ELITE_TRIAL_NODE_KEYS.has(k))
  ) {
    return false;
  }
  const pos = value['pos'];
  const kind = value['kind'];
  const rewardKind = value['rewardKind'];
  if (
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(pos, width, height) ||
    !isPlainRecord(pos) ||
    Object.keys(pos).length !== 2 ||
    typeof kind !== 'string' ||
    !VALID_ELITE_TRIAL_KINDS.has(kind) ||
    typeof rewardKind !== 'string' ||
    !VALID_ELITE_TRIAL_REWARD_KINDS.has(rewardKind) ||
    typeof value['resolved'] !== 'boolean'
  ) {
    return false;
  }
  const typedPos = pos as { readonly x: number; readonly y: number };
  const tile = tiles[typedPos.y * width + typedPos.x];
  return tile !== 'wall' && tile !== 'stairs_down';
}

function isValidTrapNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is {
  readonly id: string;
  readonly pos: { readonly x: number; readonly y: number };
  readonly kind: TrapKind;
  readonly triggered: boolean;
  readonly disarmed: boolean;
  readonly visible: boolean;
} {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== VALID_TRAP_NODE_KEYS.size || !keys.every((k) => VALID_TRAP_NODE_KEYS.has(k))) {
    return false;
  }
  const pos = value['pos'];
  const kind = value['kind'];
  if (
    !isValidNonEmptyId(value['id']) ||
    !isPointInBounds(pos, width, height) ||
    !isPlainRecord(pos) ||
    Object.keys(pos).length !== 2 ||
    typeof kind !== 'string' ||
    !VALID_TRAP_KINDS.has(kind) ||
    typeof value['triggered'] !== 'boolean' ||
    typeof value['disarmed'] !== 'boolean' ||
    typeof value['visible'] !== 'boolean' ||
    (value['triggered'] && value['disarmed']) ||
    ((value['triggered'] || value['disarmed']) && !value['visible'])
  ) {
    return false;
  }
  const typedPos = pos as { readonly x: number; readonly y: number };
  const tile = tiles[typedPos.y * width + typedPos.x];
  return tile !== 'wall' && tile !== 'stairs_down';
}

interface ValidatedSecretRoomShape {
  readonly id: string;
  readonly crackedWallPos: { readonly x: number; readonly y: number };
  readonly pos: { readonly x: number; readonly y: number };
  readonly chamberTiles: readonly { readonly x: number; readonly y: number }[];
  readonly chamberIndices: ReadonlySet<number>;
  readonly kind: SecretRoomKind;
  readonly revealed: boolean;
  readonly claimed: boolean;
}

function validateSecretRoomNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
): ValidatedSecretRoomShape | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_SECRET_ROOM_NODE_KEYS.size ||
    !keys.every((k) => VALID_SECRET_ROOM_NODE_KEYS.has(k))
  ) {
    return null;
  }
  const id = value['id'];
  const crackedWallPos = value['crackedWallPos'];
  const pos = value['pos'];
  const chamberTiles = value['chamberTiles'];
  const kind = value['kind'];
  const revealed = value['revealed'];
  const claimed = value['claimed'];
  if (
    !isValidNonEmptyId(id) ||
    !isInteriorPointInBounds(crackedWallPos, width, height) ||
    !isInteriorPointInBounds(pos, width, height) ||
    typeof kind !== 'string' ||
    !VALID_SECRET_ROOM_KINDS.has(kind) ||
    typeof revealed !== 'boolean' ||
    typeof claimed !== 'boolean' ||
    (claimed && !revealed) ||
    !Array.isArray(chamberTiles) ||
    chamberTiles.length < 1 ||
    chamberTiles.length > MAX_SECRET_ROOM_CHAMBER_TILES
  ) {
    return null;
  }

  const cwIdx = crackedWallPos.y * width + crackedWallPos.x;
  const posIdx = pos.y * width + pos.x;
  if (cwIdx === posIdx) {
    return null;
  }

  const cwTile = tiles[cwIdx];
  if (!revealed) {
    if (cwTile !== 'wall') {
      return null;
    }
  } else if ((cwTile !== 'floor' && cwTile !== 'corridor') || reachable[cwIdx] !== 1) {
    return null;
  }

  if (tiles[posIdx] !== 'floor') {
    return null;
  }
  if (revealed ? reachable[posIdx] !== 1 : reachable[posIdx] === 1) {
    return null;
  }

  const chamberIndices = new Set<number>();
  const validChamberTiles: { readonly x: number; readonly y: number }[] = [];
  let posInChamber = false;
  for (const rawTile of chamberTiles) {
    if (!isInteriorPointInBounds(rawTile, width, height)) {
      return null;
    }
    const ctIdx = rawTile.y * width + rawTile.x;
    if (ctIdx === cwIdx || chamberIndices.has(ctIdx)) {
      return null;
    }
    if (tiles[ctIdx] !== 'floor') {
      return null;
    }
    if (revealed ? reachable[ctIdx] !== 1 : reachable[ctIdx] === 1) {
      return null;
    }
    if (ctIdx === posIdx) {
      posInChamber = true;
    }
    chamberIndices.add(ctIdx);
    validChamberTiles.push({ x: rawTile.x, y: rawTile.y });
  }
  if (!posInChamber) {
    return null;
  }

  // Verify crackedWallPos borders chamberTiles and all chamberTiles form one 4-connected component.
  const cardinalDx = [0, 1, 0, -1];
  const cardinalDy = [-1, 0, 1, 0];
  const visited = new Set<number>();
  const queue: number[] = [];
  for (let d = 0; d < 4; d += 1) {
    const nx = crackedWallPos.x + cardinalDx[d]!;
    const ny = crackedWallPos.y + cardinalDy[d]!;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    if (chamberIndices.has(nIdx) && !visited.has(nIdx)) {
      visited.add(nIdx);
      queue.push(nIdx);
    }
  }
  if (queue.length === 0) {
    return null;
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = Math.floor(cur / width);
    for (let d = 0; d < 4; d += 1) {
      const nx = cx + cardinalDx[d]!;
      const ny = cy + cardinalDy[d]!;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (chamberIndices.has(nIdx) && !visited.has(nIdx)) {
        visited.add(nIdx);
        queue.push(nIdx);
      }
    }
  }
  if (visited.size !== chamberIndices.size) {
    return null;
  }

  return {
    id,
    crackedWallPos: { x: crackedWallPos.x, y: crackedWallPos.y },
    pos: { x: pos.x, y: pos.y },
    chamberTiles: validChamberTiles,
    chamberIndices,
    kind: kind as SecretRoomKind,
    revealed,
    claimed,
  };
}

function expectedFloorRuleIdForFloor(floor: number): FloorRuleId {
  if (floor <= 1) return 'standard_lantern';
  if (floor === 2) return 'stele_mist';
  if (floor === 3) return 'patrol_lantern';
  if (floor === 4) return 'corrode_tide';
  return 'bell_echo';
}

function computeExpectedCorrodeTidePhase(turn: number, period: number): CorrodeTidePhase {
  const mod = ((turn % period) + period) % period;
  if (mod === period - 1) return 'surge';
  if (mod === period - 2) return 'warning';
  return 'calm';
}

function isValidPatrolLanternNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
): value is PatrolLanternNode {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_PATROL_LANTERN_KEYS.size ||
    !keys.every((k) => VALID_PATROL_LANTERN_KEYS.has(k))
  ) {
    return false;
  }
  const id = value['id'];
  const route = value['route'];
  const routeIndex = value['routeIndex'];
  const lightRadius = value['lightRadius'];
  if (
    !isValidNonEmptyId(id) ||
    !Array.isArray(route) ||
    route.length < 2 ||
    route.length > width * height * 2 ||
    !isBoundedNonNegInt(routeIndex, route.length - 1) ||
    lightRadius !== PATROL_LANTERN_LIGHT_RADIUS
  ) {
    return false;
  }
  const typedRoute: { readonly x: number; readonly y: number }[] = [];
  for (const pt of route) {
    if (!isPointInBounds(pt, width, height) || !isPlainRecord(pt) || Object.keys(pt).length !== 2) {
      return false;
    }
    const typedPt = pt as { readonly x: number; readonly y: number };
    const ptIdx = typedPt.y * width + typedPt.x;
    const tile = tiles[ptIdx];
    if (tile === undefined || tile === 'wall' || reachable[ptIdx] !== 1) {
      return false;
    }
    typedRoute.push(typedPt);
  }
  for (let i = 0; i < typedRoute.length; i += 1) {
    const cur = typedRoute[i]!;
    const next = typedRoute[(i + 1) % typedRoute.length]!;
    if (Math.abs(cur.x - next.x) + Math.abs(cur.y - next.y) !== 1) {
      return false;
    }
  }
  return true;
}

function isValidCorrodeTideState(
  value: unknown,
  expectedTurn: number,
  width: number,
  height: number,
  tiles: readonly unknown[],
): value is CorrodeTideTileState {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_CORRODE_TIDE_KEYS.size ||
    !keys.every((k) => VALID_CORRODE_TIDE_KEYS.has(k))
  ) {
    return false;
  }
  const period = value['period'];
  const turn = value['turn'];
  const phase = value['phase'];
  const floodedMask = value['floodedMask'];
  if (
    period !== CORRODE_TIDE_PERIOD ||
    turn !== expectedTurn ||
    typeof phase !== 'string' ||
    !VALID_CORRODE_TIDE_PHASES.has(phase) ||
    phase !== computeExpectedCorrodeTidePhase(expectedTurn, CORRODE_TIDE_PERIOD) ||
    !Array.isArray(floodedMask) ||
    floodedMask.length !== width * height
  ) {
    return false;
  }
  for (let i = 0; i < floodedMask.length; i += 1) {
    const cell = floodedMask[i];
    if (typeof cell !== 'boolean') {
      return false;
    }
    if (cell) {
      const tile = tiles[i];
      if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
        return false;
      }
    }
  }
  return true;
}

function isValidSteleBrazierNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
  roomsById: ReadonlyMap<number, ValidatedRoomShape>,
): value is SteleBrazierNode {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_STELE_BRAZIER_KEYS.size ||
    !keys.every((k) => VALID_STELE_BRAZIER_KEYS.has(k))
  ) {
    return false;
  }
  const id = value['id'];
  const pos = value['pos'];
  const roomId = value['roomId'];
  const brazierState = value['state'];
  const turnsRemaining = value['turnsRemaining'];
  const lightRadius = value['lightRadius'];
  const alertRadius = value['alertRadius'];
  if (
    !isValidNonEmptyId(id) ||
    !isPlainRecord(pos) ||
    Object.keys(pos).length !== 2 ||
    !isPointInBounds(pos, width, height) ||
    !isNonNegSafeInt(roomId) ||
    typeof brazierState !== 'string' ||
    !VALID_STELE_BRAZIER_STATES.has(brazierState) ||
    lightRadius !== STELE_BRAZIER_LIGHT_RADIUS_SAVE ||
    alertRadius !== STELE_BRAZIER_ALERT_RADIUS_SAVE
  ) {
    return false;
  }
  if (brazierState === 'lit') {
    if (!isBoundedPositiveInt(turnsRemaining, STELE_BRAZIER_DURATION_TURNS_SAVE)) {
      return false;
    }
  } else if (turnsRemaining !== 0) {
    return false;
  }
  const typedPos = pos as { readonly x: number; readonly y: number };
  const idx = typedPos.y * width + typedPos.x;
  if (tiles[idx] !== 'floor' || reachable[idx] !== 1) {
    return false;
  }
  const matchedRoom = roomsById.get(roomId);
  if (
    matchedRoom === undefined ||
    matchedRoom.kind === 'spawn' ||
    matchedRoom.kind === 'stairs' ||
    !isPointInValidatedRoom(typedPos, matchedRoom)
  ) {
    return false;
  }
  return true;
}

interface ValidatedCourtyardHearthSnapshot {
  readonly id: string;
  readonly tileIdx: number;
  readonly roomId: number;
  readonly state: CourtyardHearthNode['state'];
  readonly turnsRemaining: number;
}

function parseValidCourtyardHearthNode(
  value: unknown,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
  roomsById: ReadonlyMap<number, ValidatedRoomShape>,
): ValidatedCourtyardHearthSnapshot | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_COURTYARD_HEARTH_KEYS.size ||
    !keys.every((k) => VALID_COURTYARD_HEARTH_KEYS.has(k))
  ) {
    return null;
  }
  const id = value['id'];
  const pos = value['pos'];
  const roomId = value['roomId'];
  const hearthState = value['state'];
  const turnsRemaining = value['turnsRemaining'];
  const kindledRadius = value['kindledRadius'];
  const emberRadius = value['emberRadius'];
  if (
    !isValidNonEmptyId(id) ||
    !isPlainRecord(pos) ||
    Object.keys(pos).length !== 2 ||
    !isPointInBounds(pos, width, height) ||
    !isNonNegSafeInt(roomId) ||
    typeof hearthState !== 'string' ||
    !VALID_COURTYARD_HEARTH_STATES.has(hearthState) ||
    kindledRadius !== COURTYARD_HEARTH_KINDLED_RADIUS_SAVE ||
    emberRadius !== COURTYARD_HEARTH_EMBER_RADIUS_SAVE
  ) {
    return null;
  }
  if (hearthState === 'kindled') {
    if (!isBoundedPositiveInt(turnsRemaining, COURTYARD_HEARTH_KINDLED_TURNS_SAVE)) {
      return null;
    }
  } else if (turnsRemaining !== 0 || Object.is(turnsRemaining, -0)) {
    return null;
  }
  const typedPos = pos as { readonly x: number; readonly y: number };
  const tileIdx = typedPos.y * width + typedPos.x;
  if (tiles[tileIdx] !== 'floor' || reachable[tileIdx] !== 1) {
    return null;
  }
  const matchedRoom = roomsById.get(roomId);
  if (
    matchedRoom === undefined ||
    matchedRoom.kind === 'spawn' ||
    matchedRoom.kind === 'stairs' ||
    !isPointInValidatedRoom(typedPos, matchedRoom)
  ) {
    return null;
  }
  return {
    id,
    tileIdx,
    roomId,
    state: hearthState as CourtyardHearthNode['state'],
    turnsRemaining: turnsRemaining as number,
  };
}

function isValidFloorThemeRuntimeState(
  value: unknown,
  floor: number,
  stepsTaken: number,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
  dungeonRooms: readonly ValidatedRoomShape[],
): value is FloorThemeRuntimeState {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (!keys.every((k) => VALID_FLOOR_THEME_KEYS.has(k))) {
    return false;
  }
  const ruleId = value['ruleId'];
  const turn = value['turn'];
  const courtyardHearths = value['courtyardHearths'];
  const steleBraziers = value['steleBraziers'];
  const patrolLanterns = value['patrolLanterns'];
  const corrodeTide = value['corrodeTide'];
  if (
    typeof ruleId !== 'string' ||
    !VALID_FLOOR_RULE_IDS.has(ruleId) ||
    ruleId !== expectedFloorRuleIdForFloor(floor) ||
    !isBoundedNonNegInt(turn, MAX_FLOOR_THEME_TURN) ||
    turn > stepsTaken
  ) {
    return false;
  }
  const roomCount = dungeonRooms.length;
  if (ruleId === 'standard_lantern') {
    if (
      steleBraziers !== undefined ||
      patrolLanterns !== undefined ||
      corrodeTide !== undefined
    ) {
      return false;
    }
    if (courtyardHearths === undefined) {
      return true;
    }
    if (
      !Array.isArray(courtyardHearths) ||
      courtyardHearths.length < 1 ||
      courtyardHearths.length > MAX_COURTYARD_HEARTHS
    ) {
      return false;
    }
    const roomsById = new Map<number, ValidatedRoomShape>();
    for (const room of dungeonRooms) {
      roomsById.set(room.id, room);
    }
    const seenHearthIds = new Set<string>();
    const seenHearthTiles = new Set<number>();
    const seenHearthRooms = new Set<number>();
    let kindledCount = 0;
    let kindledTurnsRemaining = 0;
    let emberCount = 0;
    for (const rawNode of courtyardHearths) {
      const snap = parseValidCourtyardHearthNode(
        rawNode,
        width,
        height,
        tiles,
        reachable,
        roomsById,
      );
      if (snap === null) {
        return false;
      }
      if (
        seenHearthIds.has(snap.id) ||
        seenHearthTiles.has(snap.tileIdx) ||
        seenHearthRooms.has(snap.roomId)
      ) {
        return false;
      }
      seenHearthIds.add(snap.id);
      seenHearthTiles.add(snap.tileIdx);
      seenHearthRooms.add(snap.roomId);
      if (snap.state === 'kindled') {
        kindledCount += 1;
        if (kindledCount > 1) {
          return false;
        }
        kindledTurnsRemaining = snap.turnsRemaining;
      } else if (snap.state === 'embers') {
        emberCount += 1;
      }
    }
    if (kindledCount === 1) {
      const minTurn =
        emberCount + (COURTYARD_HEARTH_KINDLED_TURNS_SAVE - kindledTurnsRemaining + 1);
      if (turn < minTurn) {
        return false;
      }
    } else if (emberCount > 0) {
      const minTurn = emberCount + COURTYARD_HEARTH_KINDLED_TURNS_SAVE;
      if (turn < minTurn) {
        return false;
      }
    }
    return true;
  }
  if (courtyardHearths !== undefined) {
    return false;
  }
  if (ruleId === 'stele_mist') {
    if (patrolLanterns !== undefined || corrodeTide !== undefined) {
      return false;
    }
    if (steleBraziers === undefined) {
      return true;
    }
    if (
      !Array.isArray(steleBraziers) ||
      steleBraziers.length < 1 ||
      steleBraziers.length > MAX_STELE_BRAZIERS
    ) {
      return false;
    }
    const roomsById = new Map<number, ValidatedRoomShape>();
    for (const room of dungeonRooms) {
      roomsById.set(room.id, room);
    }
    const seenBrazierIds = new Set<string>();
    const seenBrazierTiles = new Set<number>();
    const seenBrazierRooms = new Set<number>();
    const seenLitTurns = new Set<number>();
    for (const node of steleBraziers) {
      if (!isValidSteleBrazierNode(node, width, height, tiles, reachable, roomsById)) {
        return false;
      }
      if (node.state === 'lit') {
        const minTurnForLit = STELE_BRAZIER_DURATION_TURNS_SAVE - node.turnsRemaining + 1;
        if (turn < minTurnForLit || seenLitTurns.has(node.turnsRemaining)) {
          return false;
        }
        seenLitTurns.add(node.turnsRemaining);
      } else if (node.state === 'spent' && turn <= STELE_BRAZIER_DURATION_TURNS_SAVE) {
        return false;
      }
      const tileIdx = node.pos.y * width + node.pos.x;
      if (
        seenBrazierIds.has(node.id) ||
        seenBrazierTiles.has(tileIdx) ||
        seenBrazierRooms.has(node.roomId)
      ) {
        return false;
      }
      seenBrazierIds.add(node.id);
      seenBrazierTiles.add(tileIdx);
      seenBrazierRooms.add(node.roomId);
    }
    return true;
  }
  if (steleBraziers !== undefined) {
    return false;
  }
  if (ruleId === 'patrol_lantern') {
    if (
      corrodeTide !== undefined ||
      !Array.isArray(patrolLanterns) ||
      patrolLanterns.length > MAX_PATROL_LANTERNS ||
      (roomCount >= 2 && patrolLanterns.length < 1)
    ) {
      return false;
    }
    const seenLanternIds = new Set<string>();
    for (const node of patrolLanterns) {
      if (!isValidPatrolLanternNode(node, width, height, tiles, reachable)) {
        return false;
      }
      if (seenLanternIds.has(node.id)) {
        return false;
      }
      seenLanternIds.add(node.id);
    }
    return true;
  }
  if (ruleId === 'corrode_tide') {
    if (patrolLanterns !== undefined) {
      return false;
    }
    return isValidCorrodeTideState(corrodeTide, turn, width, height, tiles);
  }
  return patrolLanterns === undefined && corrodeTide === undefined;
}

function isValidRngState(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 4) {
    return false;
  }
  let combined = 0;
  for (let i = 0; i < 4; i += 1) {
    const lane = value[i];
    if (!isNonNegSafeInt(lane) || lane > 0xffffffff) {
      return false;
    }
    combined |= lane >>> 0;
  }
  return combined !== 0;
}

const MAX_VISION_RADIUS_SAVE = 10;
const MAX_SKILL_COOLDOWN_TURNS = 20;
const CANONICAL_ONCE_EFFECT_INDEX_RE = /^(0|[1-9]\d?)$/;

function isValidCanonicalOnceKeyEntry(
  key: string,
  heldRelicIds: ReadonlySet<string>,
  participantAffixesByUid: ReadonlyMap<string, ReadonlySet<string>>,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  affixesById: ReadonlyMap<string, AffixDef> = KNOWN_AFFIXES_BY_ID,
): boolean {
  const parts = key.split(':');
  if (parts.length === 3) {
    const relicId = parts[1]!;
    const idxStr = parts[2]!;
    if (
      parts[0] !== 'relic' ||
      !isValidNonEmptyId(relicId) ||
      !CANONICAL_ONCE_EFFECT_INDEX_RE.test(idxStr) ||
      !heldRelicIds.has(relicId)
    ) {
      return false;
    }
    const relicDef = relicsById.get(relicId);
    if (relicDef === undefined) {
      return false;
    }
    const effectIdx = Number(idxStr);
    const validRelicEffects = Array.isArray(relicDef.effects)
      ? relicDef.effects.filter(isValidTriggeredEffectForSave)
      : [];
    const hasDownside = isValidTriggeredEffectForSave(relicDef.downside);
    const totalEffects = validRelicEffects.length + (hasDownside ? 1 : 0);
    if (effectIdx < 0 || effectIdx >= totalEffects) {
      return false;
    }
    const trig =
      effectIdx < validRelicEffects.length ? validRelicEffects[effectIdx] : relicDef.downside;
    return isValidTriggeredEffectForSave(trig) && trig.oncePerBattle === true;
  }
  if (parts.length === 4) {
    const actorUid = parts[0]!;
    const affixId = parts[2]!;
    const idxStr = parts[3]!;
    if (
      !isValidNonEmptyId(actorUid) ||
      parts[1] !== 'affix' ||
      !isValidNonEmptyId(affixId) ||
      !CANONICAL_ONCE_EFFECT_INDEX_RE.test(idxStr)
    ) {
      return false;
    }
    const ownedAffixes = participantAffixesByUid.get(actorUid);
    if (ownedAffixes === undefined || !ownedAffixes.has(affixId)) {
      return false;
    }
    const affixDef = affixesById.get(affixId);
    if (!Array.isArray(affixDef?.effects)) {
      return false;
    }
    const effectIdx = Number(idxStr);
    if (effectIdx < 0 || effectIdx >= affixDef.effects.length) {
      return false;
    }
    const trig = affixDef.effects[effectIdx];
    return isValidTriggeredEffectForSave(trig) && trig.oncePerBattle === true;
  }
  return false;
}

function isValidCanonicalOnceKeys(
  value: unknown,
  heldRelicIds: ReadonlySet<string>,
  participantAffixesByUid: ReadonlyMap<string, ReadonlySet<string>>,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  affixesById: ReadonlyMap<string, AffixDef> = KNOWN_AFFIXES_BY_ID,
): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ONCE_KEYS) {
    return false;
  }
  let prev = '';
  for (let i = 0; i < value.length; i += 1) {
    const key = value[i];
    if (
      !isValidNonEmptyId(key) ||
      !isValidCanonicalOnceKeyEntry(
        key,
        heldRelicIds,
        participantAffixesByUid,
        relicsById,
        affixesById,
      )
    ) {
      return false;
    }
    if (i > 0 && !(prev < key)) {
      return false;
    }
    prev = key;
  }
  return true;
}

function everyDenseElement<T>(
  list: readonly T[],
  predicate: (item: T, index: number) => boolean,
): boolean {
  for (let i = 0; i < list.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(list, i) || !predicate(list[i] as T, i)) {
      return false;
    }
  }
  return true;
}

function computeExpectedMaxVisionRadiusForSave(
  floor: number,
  floorThemeMode: boolean,
  altarMode: boolean,
  relics: readonly { readonly id: string; readonly active: boolean }[],
  altars: unknown,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
): number {
  const baseVision = floorThemeMode && floor === 2 ? 5 : 7;
  let relicVisionDelta = 0;
  if (Array.isArray(relics) && relics.length <= MAX_RELICS) {
    for (let i = 0; i < relics.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(relics, i)) {
        continue;
      }
      const relic: unknown = relics[i];
      if (!isPlainRecord(relic) || relic['active'] !== true || typeof relic['id'] !== 'string') {
        continue;
      }
      const delta = relicsById.get(relic['id'])?.dungeonMod?.visionRadiusDelta;
      if (delta !== undefined && Number.isFinite(delta)) {
        const clampedSingle = Math.max(-3, Math.min(3, Math.floor(delta)));
        relicVisionDelta += clampedSingle;
      }
    }
  }
  relicVisionDelta = Math.max(-2, Math.min(3, relicVisionDelta));
  let usedSightAltars = 0;
  if (altarMode && Array.isArray(altars) && altars.length <= MAX_ALTARS) {
    for (let i = 0; i < altars.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(altars, i)) {
        continue;
      }
      const altar: unknown = altars[i];
      if (isPlainRecord(altar) && altar['used'] === true && altar['kind'] === 'sight_pact') {
        usedSightAltars += 1;
      }
    }
  }
  return Math.max(3, Math.min(MAX_VISION_RADIUS_SAVE, baseVision + relicVisionDelta + usedSightAltars * 2));
}

function isValidPendingShrineOffer(
  value: unknown,
  shrines: readonly {
    readonly id: string;
    readonly claimed: boolean;
    readonly pos: { readonly x: number; readonly y: number };
  }[],
  playerPos: { readonly x: number; readonly y: number },
  heldRelicIds: ReadonlySet<string>,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  knownBattleRewardRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): boolean {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_SHRINE_OFFER_KEYS)) {
    return false;
  }
  const shrineId = value['shrineId'];
  const relicIds = value['relicIds'];
  if (
    typeof shrineId !== 'string' ||
    shrineId.length === 0 ||
    shrineId !== shrineId.trim() ||
    isUnsafeKey(shrineId)
  ) {
    return false;
  }
  const matchedShrine = shrines.find((s) => s.id === shrineId);
  if (
    matchedShrine === undefined ||
    !matchedShrine.claimed ||
    matchedShrine.pos.x !== playerPos.x ||
    matchedShrine.pos.y !== playerPos.y
  ) {
    return false;
  }
  if (!isValidSafeIdArray(relicIds, true) || relicIds.length < 1 || relicIds.length > 3) {
    return false;
  }
  for (const id of relicIds) {
    if (heldRelicIds.has(id) || (!relicsById.has(id) && !knownBattleRewardRelicIds.has(id))) {
      return false;
    }
  }
  return true;
}

function hashBattleRewardSelectionUint32(
  seed: number,
  floor: number,
  encounterId: string,
  tag: string,
): number {
  let h = 0x811c9dc5;
  const mixUint32 = (value: number): void => {
    const u = value >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 24) & 0xff), 0x01000193) >>> 0;
  };
  const mixString = (text: string): void => {
    mixUint32(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
      h = Math.imul(h ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
    }
  };
  mixUint32(Number.isFinite(seed) ? (seed | 0) >>> 0 : 0);
  mixUint32(Number.isFinite(floor) ? (floor | 0) >>> 0 : 0);
  mixString(encounterId);
  mixString(tag);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function battleRewardRarityRankSave(rarity: RelicDef['rarity']): number {
  switch (rarity) {
    case 'boss':
      return 3;
    case 'rare':
      return 2;
    case 'uncommon':
      return 1;
    case 'common':
    default:
      return 0;
  }
}

function deriveExpectedBattleRewardRelicIds(
  seed: number,
  floor: number,
  encounterId: string,
  source: 'elite' | 'boss',
  heldRelicIds: ReadonlySet<string>,
  rarePreferred = false,
  relicsList: readonly RelicDef[] = CONTENT_PACK.relics,
): readonly string[] {
  const rawEntries: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  for (const relic of relicsList) {
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeKey(trimmed) || heldRelicIds.has(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: relic.rarity });
  }
  if (rawEntries.length === 0) {
    return [];
  }
  rawEntries.sort((a, b) => {
    const idCmp = compareCodeUnits(a.id, b.id);
    if (idCmp !== 0) {
      return idCmp;
    }
    return battleRewardRarityRankSave(b.rarity) - battleRewardRarityRankSave(a.rarity);
  });
  const uniqueUnowned: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      uniqueUnowned.push(entry);
    }
  }
  const targetCount = source === 'boss' ? 3 : 2;
  const buckets: readonly (readonly string[])[] =
    source === 'boss' || rarePreferred
      ? [
          uniqueUnowned
            .filter((r) => r.rarity === 'rare' || r.rarity === 'boss')
            .map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'common').map((r) => r.id),
        ]
      : [
          uniqueUnowned
            .filter((r) => r.rarity === 'uncommon' || r.rarity === 'rare' || r.rarity === 'boss')
            .map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'common').map((r) => r.id),
        ];

  const selected: string[] = [];
  for (const bucket of buckets) {
    const needed = targetCount - selected.length;
    if (needed <= 0) {
      break;
    }
    if (bucket.length === 0) {
      continue;
    }
    const pool = [...bucket];
    const take = Math.min(needed, pool.length);
    for (let i = 0; i < take; i += 1) {
      const h = hashBattleRewardSelectionUint32(
        seed,
        floor,
        `${encounterId}:battle_reward:${String(selected.length)}`,
        'battle_reward',
      );
      const remaining = pool.length - i;
      const pickIdx = i + (h % remaining);
      const chosen = pool[pickIdx];
      const atI = pool[i];
      if (chosen !== undefined && atI !== undefined) {
        pool[pickIdx] = atI;
        pool[i] = chosen;
        selected.push(chosen);
      }
    }
  }
  return selected;
}

function isValidPendingBattleReward(
  value: unknown,
  seed: number,
  floor: number,
  maxFloors: number,
  encounters: readonly {
    readonly id: string;
    readonly tier: string;
    readonly resolved: boolean;
  }[],
  heldRelicIds: ReadonlySet<string>,
  eliteTrialMode = false,
  eliteTrials?: readonly {
    readonly id: string;
    readonly rewardKind: EliteTrialRewardKind;
    readonly resolved: boolean;
  }[],
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  relicsList: readonly RelicDef[] = CONTENT_PACK.relics,
  knownBattleRewardRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): value is {
  readonly encounterId: string;
  readonly source: 'elite' | 'boss';
  readonly relicIds: readonly string[];
} {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (
    keys.length !== VALID_BATTLE_REWARD_OFFER_KEYS.size ||
    !keys.every((k) => VALID_BATTLE_REWARD_OFFER_KEYS.has(k))
  ) {
    return false;
  }
  const encounterId = value['encounterId'];
  const source = value['source'];
  const relicIds = value['relicIds'];
  if (
    !isValidNonEmptyId(encounterId) ||
    typeof source !== 'string' ||
    !VALID_BATTLE_REWARD_SOURCES.has(source)
  ) {
    return false;
  }
  const typedSource = source as 'elite' | 'boss';
  const matchedEnc = encounters.find((e) => e.id === encounterId);
  let rarePreferred = false;
  if (matchedEnc !== undefined) {
    if (
      !matchedEnc.resolved ||
      matchedEnc.tier !== typedSource ||
      (typedSource === 'boss' && floor >= maxFloors)
    ) {
      return false;
    }
  } else if (eliteTrialMode && typedSource === 'elite' && eliteTrials !== undefined) {
    const matchedTrial = eliteTrials.find((t) => t.id === encounterId);
    if (
      matchedTrial === undefined ||
      !matchedTrial.resolved ||
      matchedTrial.rewardKind !== 'rare_relic'
    ) {
      return false;
    }
    rarePreferred = true;
  } else {
    return false;
  }
  const maxChoices = typedSource === 'boss' ? 3 : 2;
  if (
    !isValidSafeIdArray(relicIds, true) ||
    relicIds.length < 1 ||
    relicIds.length > maxChoices
  ) {
    return false;
  }
  for (const id of relicIds) {
    if (heldRelicIds.has(id) || (!relicsById.has(id) && !knownBattleRewardRelicIds.has(id))) {
      return false;
    }
  }
  const expected = deriveExpectedBattleRewardRelicIds(
    seed,
    floor,
    encounterId,
    typedSource,
    heldRelicIds,
    rarePreferred,
    relicsList,
  );
  if (expected.length !== relicIds.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] !== relicIds[i]) {
      return false;
    }
  }
  return true;
}

function isValidBrokenEnemyUids(
  value: unknown,
  validEnemyUids: ReadonlySet<string>,
): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BATTLE_ENEMIES) {
    return false;
  }
  let prev = '';
  for (let i = 0; i < value.length; i += 1) {
    const uid = value[i];
    if (
      typeof uid !== 'string' ||
      uid.length === 0 ||
      uid !== uid.trim() ||
      isUnsafeKey(uid) ||
      !validEnemyUids.has(uid)
    ) {
      return false;
    }
    if (i > 0 && !(prev < uid)) {
      return false;
    }
    prev = uid;
  }
  return true;
}

function isValidEnemyAdvantageHitsByUid(
  value: unknown,
  totalAdvantageHits: number,
  validEnemyUids: ReadonlySet<string>,
): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.length > MAX_BATTLE_ENEMIES) {
    return false;
  }
  let sum = 0;
  let prev = '';
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (
      key.length === 0 ||
      key !== key.trim() ||
      isUnsafeKey(key) ||
      !validEnemyUids.has(key)
    ) {
      return false;
    }
    if (i > 0 && !(prev < key)) {
      return false;
    }
    prev = key;
    const count = value[key];
    if (!isPositiveSafeInt(count)) {
      return false;
    }
    sum += count;
    if (sum > totalAdvantageHits) {
      return false;
    }
  }
  return sum === totalAdvantageHits;
}

const MAX_CANONICAL_ARRAY_INDEX_SAVE = 4294967294;

function parseCanonicalArrayIndex(key: string): number {
  const len = key.length;
  if (len === 0 || len > 10) {
    return -1;
  }
  if (len > 1 && key.charCodeAt(0) === 48) {
    return -1;
  }
  let value = 0;
  for (let i = 0; i < len; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) {
      return -1;
    }
    value = value * 10 + (code - 48);
  }
  return value <= MAX_CANONICAL_ARRAY_INDEX_SAVE ? value : -1;
}

function compareCanonicalObjectKeys(a: string, b: string): number {
  const aIdx = parseCanonicalArrayIndex(a);
  const bIdx = parseCanonicalArrayIndex(b);
  if (aIdx !== -1 && bIdx !== -1) {
    return aIdx - bIdx;
  }
  if (aIdx !== -1) {
    return -1;
  }
  if (bIdx !== -1) {
    return 1;
  }
  return compareCodeUnits(a, b);
}

function isValidHostilityReliefByUid(
  value: unknown,
  validatedEnemies: readonly ValidatedCreatureShape[],
): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.length > MAX_BATTLE_ENEMIES) {
    return false;
  }
  const livingZeroHostilityUids = new Set<string>();
  for (const enemy of validatedEnemies) {
    if (enemy.hp > 0 && enemy.hostility === 0) {
      livingZeroHostilityUids.add(enemy.uid);
    }
  }
  let prev = '';
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (
      key.length === 0 ||
      key !== key.trim() ||
      isUnsafeKey(key) ||
      !livingZeroHostilityUids.has(key)
    ) {
      return false;
    }
    if (i > 0 && compareCanonicalObjectKeys(prev, key) >= 0) {
      return false;
    }
    prev = key;
    const credit = value[key];
    if (!isPositiveSafeInt(credit) || credit > MAX_HOSTILITY_RELIEF_SAVE) {
      return false;
    }
  }
  return true;
}

function computeReachableTileMask(
  tiles: readonly string[],
  width: number,
  height: number,
  start: { readonly x: number; readonly y: number },
  blockedMask?: Uint8Array,
): Uint8Array {
  const total = width * height;
  const visited = new Uint8Array(total);
  const startIdx = start.y * width + start.x;
  if (
    startIdx < 0 ||
    startIdx >= total ||
    tiles[startIdx] === 'wall' ||
    (blockedMask !== undefined && blockedMask[startIdx] === 1)
  ) {
    return visited;
  }
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    if (cx > 0) {
      const ni = cur - 1;
      if (
        visited[ni] === 0 &&
        tiles[ni] !== 'wall' &&
        (blockedMask === undefined || blockedMask[ni] === 0)
      ) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (cx + 1 < width) {
      const ni = cur + 1;
      if (
        visited[ni] === 0 &&
        tiles[ni] !== 'wall' &&
        (blockedMask === undefined || blockedMask[ni] === 0)
      ) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (cy > 0) {
      const ni = cur - width;
      if (
        visited[ni] === 0 &&
        tiles[ni] !== 'wall' &&
        (blockedMask === undefined || blockedMask[ni] === 0)
      ) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (cy + 1 < height) {
      const ni = cur + width;
      if (
        visited[ni] === 0 &&
        tiles[ni] !== 'wall' &&
        (blockedMask === undefined || blockedMask[ni] === 0)
      ) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }
  return visited;
}

function isValidRunStateShape(
  value: unknown,
  options?: {
    readonly requireExplicitPactBonusBp?: boolean;
    readonly allowAllFaintedMembers?: boolean;
    readonly content?: ContentPack;
    readonly lookups?: ContentLookupContext;
  },
): value is RunState {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_RUN_STATE_KEYS)) {
    return false;
  }
  const lookups = options?.lookups ?? resolveContentLookupContext(options?.content);
  if (lookups === null) {
    return false;
  }
  const hasCustomContent = lookups.isCustom;
  const effectiveSkillsById = lookups.skillsById;
  const effectiveRelicsById = lookups.relicsById;
  const effectiveAffixesById = lookups.affixesById;
  const effectiveSpeciesById = lookups.speciesById;
  const effectiveKnownSpeciesIds = lookups.knownSpeciesIds;
  const effectiveKnownAffixIds: ReadonlySet<string> | undefined = hasCustomContent
    ? lookups.knownAffixIds
    : undefined;
  const effectiveRelicsList = lookups.relicsList;
  const effectiveStartingRelicIds = lookups.startingRelicIds;
  if (
    value['version'] !== 1 ||
    !isNonNegSafeInt(value['seed']) ||
    !isBoundedNonNegInt(value['tick']) ||
    !isBoundedPositiveInt(value['fixedStepMs']) ||
    !isBoundedPositiveInt(value['floor']) ||
    !isBoundedPositiveInt(value['maxFloors']) ||
    value['floor'] > value['maxFloors'] ||
    !isBoundedNonNegInt(value['floorHostility'])
  ) {
    return false;
  }

  const phase = value['phase'];
  if (typeof phase !== 'string' || !VALID_RUN_PHASES.has(phase) || phase === 'reward') {
    return false;
  }

  if (!isValidRngState(value['rngState'])) {
    return false;
  }

  const rawPartyPreview = value['party'];
  const rawPreviewMembers =
    isPlainRecord(rawPartyPreview) && Array.isArray(rawPartyPreview['members'])
      ? rawPartyPreview['members']
      : null;
  const partyFallbackStarterIds = new Set<string>();
  const partyFallbackEncounterIds = new Set<string>();
  const isPureFallbackParty =
    rawPreviewMembers !== null &&
    rawPreviewMembers.length >= 1 &&
    rawPreviewMembers.length <= 3 &&
    everyDenseElement(rawPreviewMembers, (member) => {
      if (
        !isPlainRecord(member) ||
        typeof member['speciesId'] !== 'string' ||
        !Array.isArray(member['skillIds']) ||
        member['skillIds'].length !== 0
      ) {
        return false;
      }
      const sid = member['speciesId'];
      if (FALLBACK_STARTER_SPECIES_IDS.has(sid)) {
        partyFallbackStarterIds.add(sid);
        return true;
      }
      if (
        FALLBACK_ENCOUNTER_SPECIES_IDS.has(sid) &&
        Array.isArray(member['affixes']) &&
        member['affixes'].length === 0
      ) {
        partyFallbackEncounterIds.add(sid);
        return true;
      }
      return false;
    });
  if (!isPureFallbackParty) {
    partyFallbackStarterIds.clear();
    partyFallbackEncounterIds.clear();
  }
  const rawRelicsPreview = value['relics'];
  const allowFallbackEncounters =
    isPureFallbackParty &&
    value['difficultyId'] === undefined &&
    value['startingRelicIds'] === undefined &&
    Array.isArray(rawRelicsPreview) &&
    rawRelicsPreview.length === 0;

  const dungeon = value['dungeon'];
  if (!isPlainRecord(dungeon) || !hasOnlyAllowedKeys(dungeon, VALID_DUNGEON_KEYS)) {
    return false;
  }
  const width = dungeon['width'];
  const height = dungeon['height'];
  const tiles = dungeon['tiles'];
  const visible = dungeon['visible'];
  const explored = dungeon['explored'];
  if (
    !isPositiveSafeInt(width) ||
    !isPositiveSafeInt(height) ||
    width > MAX_DUNGEON_DIM ||
    height > MAX_DUNGEON_DIM ||
    !isPositiveSafeInt(dungeon['floorIndex']) ||
    dungeon['floorIndex'] !== value['floor'] ||
    typeof dungeon['isBossFloor'] !== 'boolean' ||
    typeof dungeon['stairsUnlocked'] !== 'boolean' ||
    !isPositiveSafeInt(dungeon['visionRadius']) ||
    (dungeon['visionRadius'] as number) > MAX_VISION_RADIUS_SAVE ||
    !Array.isArray(tiles) ||
    !Array.isArray(visible) ||
    !Array.isArray(explored) ||
    tiles.length !== width * height ||
    visible.length !== width * height ||
    explored.length !== width * height ||
    !everyDenseElement(tiles, (t) => typeof t === 'string' && VALID_TILE_KINDS.has(t)) ||
    !everyDenseElement(explored, (v) => typeof v === 'boolean') ||
    !everyDenseElement(visible, (v, idx) => typeof v === 'boolean' && (!v || explored[idx] === true)) ||
    !Array.isArray(dungeon['rooms']) ||
    dungeon['rooms'].length < 1 ||
    dungeon['rooms'].length > MAX_ROOMS ||
    !everyDenseElement(dungeon['rooms'], (r) => isValidRoom(r, width, height)) ||
    !Array.isArray(dungeon['encounters']) ||
    dungeon['encounters'].length > MAX_ENCOUNTERS ||
    !everyDenseElement(dungeon['encounters'], (e) =>
      isValidEncounterNode(
        e,
        width,
        height,
        tiles as readonly string[],
        allowFallbackEncounters,
        effectiveSpeciesById,
      ),
    ) ||
    !Array.isArray(dungeon['shrines']) ||
    dungeon['shrines'].length > MAX_SHRINES ||
    !everyDenseElement(dungeon['shrines'], (s) =>
      isValidShrineNode(s, width, height, tiles as readonly string[]),
    ) ||
    !isPointInBounds(dungeon['playerPos'], width, height) ||
    !isPointInBounds(dungeon['stairsPos'], width, height)
  ) {
    return false;
  }
  const playerPos = dungeon['playerPos'] as { readonly x: number; readonly y: number };
  const stairsPos = dungeon['stairsPos'] as { readonly x: number; readonly y: number };
  const playerTileIdx = playerPos.y * width + playerPos.x;
  if (
    tiles[playerTileIdx] === 'wall' ||
    tiles[stairsPos.y * width + stairsPos.x] !== 'stairs_down'
  ) {
    return false;
  }
  if (!(visible as readonly boolean[]).some((v) => v)) {
    return false;
  }
  if (
    phase === 'explore' &&
    (visible[playerTileIdx] !== true || explored[playerTileIdx] !== true)
  ) {
    return false;
  }
  const reachable = computeReachableTileMask(tiles as readonly string[], width, height, playerPos);
  if (reachable[stairsPos.y * width + stairsPos.x] !== 1) {
    return false;
  }
  const encounters = dungeon['encounters'] as readonly {
    readonly id: string;
    readonly speciesId: string;
    readonly tier: string;
    readonly aiState: string;
    readonly resolved: boolean;
    readonly disengageGraceSteps?: number;
    readonly pos: { readonly x: number; readonly y: number };
  }[];
  const seenEncounterIds = new Set<string>();
  const seenUnresolvedEncPos = new Set<number>();
  let hasKnownEncounterSpecies = false;
  let hasFallbackEncounterSpecies = false;
  let disengagedEncounterCount = 0;
  for (const encounter of encounters) {
    if (effectiveSpeciesById.has(encounter.speciesId)) {
      hasKnownEncounterSpecies = true;
    } else if (FALLBACK_ENCOUNTER_SPECIES_IDS.has(encounter.speciesId)) {
      hasFallbackEncounterSpecies = true;
    }
    if (seenEncounterIds.has(encounter.id)) {
      return false;
    }
    seenEncounterIds.add(encounter.id);
    if (!encounter.resolved) {
      const encIdx = encounter.pos.y * width + encounter.pos.x;
      if (seenUnresolvedEncPos.has(encIdx)) {
        return false;
      }
      seenUnresolvedEncPos.add(encIdx);
      if (encounter.disengageGraceSteps !== undefined) {
        disengagedEncounterCount += 1;
      }
      if (
        phase === 'explore' &&
        encounter.pos.x === playerPos.x &&
        encounter.pos.y === playerPos.y &&
        encounter.disengageGraceSteps === undefined
      ) {
        return false;
      }
    }
  }
  if (hasKnownEncounterSpecies && hasFallbackEncounterSpecies) {
    return false;
  }
  const shrines = dungeon['shrines'] as readonly {
    readonly id: string;
    readonly claimed: boolean;
    readonly pos: { readonly x: number; readonly y: number };
  }[];
  const seenShrineIds = new Set<string>();
  for (const shrine of shrines) {
    if (seenShrineIds.has(shrine.id)) {
      return false;
    }
    seenShrineIds.add(shrine.id);
  }
  if (dungeon['stairsUnlocked'] === false) {
    const hasReachableUnresolvedBoss = encounters.some(
      (e) => e.tier === 'boss' && !e.resolved && reachable[e.pos.y * width + e.pos.x] === 1,
    );
    if (dungeon['isBossFloor'] !== true || !hasReachableUnresolvedBoss) {
      return false;
    }
  } else if (encounters.some((e) => e.tier === 'boss' && !e.resolved)) {
    return false;
  }

  const party = value['party'];
  if (!isPlainRecord(party) || !hasOnlyAllowedKeys(party, VALID_PARTY_KEYS)) {
    return false;
  }
  const allowAllFaintedMembers = options?.allowAllFaintedMembers === true;
  const members = party['members'];
  const activeIndex = party['activeIndex'];
  if (
    !Array.isArray(members) ||
    members.length < 1 ||
    members.length > 3 ||
    !isNonNegSafeInt(activeIndex) ||
    activeIndex >= members.length ||
    party['maxSize'] !== 3
  ) {
    return false;
  }
  const allowFallbackEncountersInParty = allowFallbackEncounters && !hasKnownEncounterSpecies;
  const seenPartyUids = new Set<string>();
  for (const member of members) {
    if (
      !isValidCreatureInstance(
        member,
        isPureFallbackParty,
        allowFallbackEncountersInParty,
        undefined,
        effectiveSkillsById,
        effectiveSpeciesById,
        effectiveAffixesById,
      )
    ) {
      return false;
    }
    if (seenPartyUids.has(member.uid)) {
      return false;
    }
    seenPartyUids.add(member.uid);
  }
  const hasAnyLivingPartyMember = (members as readonly { readonly hp: number }[]).some(
    (member) => member.hp > 0,
  );
  if (
    isResumablePhase(phase as RunPhase) &&
    (!allowAllFaintedMembers || hasAnyLivingPartyMember)
  ) {
    const activeMember = members[activeIndex] as { readonly hp: number; readonly row: string } | undefined;
    if (activeMember === undefined || activeMember.hp <= 0 || activeMember.row !== 'front') {
      return false;
    }
    let frontCount = 0;
    for (const member of members as readonly { readonly row: string }[]) {
      if (member.row === 'front') {
        frontCount += 1;
      }
    }
    if (frontCount !== 1) {
      return false;
    }
  }

  const rawStatsPreview = value['stats'];
  const previewPactsSucceeded =
    isPlainRecord(rawStatsPreview) && isBoundedNonNegInt(rawStatsPreview['pactsSucceeded'])
      ? rawStatsPreview['pactsSucceeded']
      : 0;
  const previewNewlyPactedIds =
    isPlainRecord(rawStatsPreview) &&
    isValidSafeIdArray(rawStatsPreview['newlyPactedSpeciesIds'], true) &&
    rawStatsPreview['newlyPactedSpeciesIds'].length <= previewPactsSucceeded
      ? rawStatsPreview['newlyPactedSpeciesIds']
      : [];
  const allowedPactedFallbackSpeciesIds: ReadonlySet<string> | undefined = isPureFallbackParty
    ? (() => {
        const allowed = new Set<string>(partyFallbackStarterIds);
        if (allowFallbackEncountersInParty) {
          for (const sid of partyFallbackEncounterIds) {
            allowed.add(sid);
          }
          for (const sid of previewNewlyPactedIds) {
            if (FALLBACK_ENCOUNTER_SPECIES_IDS.has(sid)) {
              allowed.add(sid);
            }
          }
          if (partyFallbackEncounterIds.size > 0 || previewPactsSucceeded > 0) {
            for (const sid of FALLBACK_STARTER_SPECIES_IDS) {
              allowed.add(sid);
            }
          }
          if (members.length === 3 && partyFallbackEncounterIds.size > 0) {
            for (const sid of FALLBACK_ENCOUNTER_SPECIES_IDS) {
              allowed.add(sid);
            }
          }
        }
        return allowed;
      })()
    : undefined;

  const relics = value['relics'];
  if (
    !Array.isArray(relics) ||
    relics.length > MAX_RELICS ||
    !everyDenseElement(relics, (r) =>
      isValidRelicInstance(r, effectiveRelicsById, lookups.knownBattleRewardRelicIds),
    ) ||
    !isValidCodexSnapshot(
      value['codex'],
      effectiveKnownSpeciesIds,
      effectiveKnownAffixIds,
      allowedPactedFallbackSpeciesIds,
      allowFallbackEncountersInParty ? FALLBACK_ENCOUNTER_SPECIES_IDS : undefined,
    )
  ) {
    return false;
  }
  const seenRelicIds = new Set<string>();
  for (const relic of relics as readonly { readonly id: string; readonly active: boolean }[]) {
    if (seenRelicIds.has(relic.id)) {
      return false;
    }
    seenRelicIds.add(relic.id);
  }
  const expectedMaxVisionRadius = computeExpectedMaxVisionRadiusForSave(
    value['floor'] as number,
    value['floorThemeMode'] === true,
    value['altarMode'] === true,
    relics as readonly { readonly id: string; readonly active: boolean }[],
    dungeon['altars'],
    effectiveRelicsById,
  );
  if ((dungeon['visionRadius'] as number) > expectedMaxVisionRadius) {
    return false;
  }

  const battle = value['battle'];
  let validatedBossState: BossBattleState | undefined;
  let validatedBossSpeciesId: string | undefined;
  let validatedBattleEnemyUids: ReadonlySet<string> | undefined;
  let validatedBattleEnemies: readonly ValidatedCreatureShape[] | undefined;
  let validatedBattleEliteTrial:
    | {
        readonly id: string;
        readonly kind: EliteTrialKind;
        readonly rewardKind: EliteTrialRewardKind;
      }
    | undefined;
  if (phase === 'battle') {
    const allowFallbackBattleEnemies =
      allowFallbackEncounters && hasFallbackEncounterSpecies && !hasKnownEncounterSpecies;
    const battleFloor = value['floor'] as number;
    let leadBossAllowedElements: ReadonlySet<string> | undefined;
    let leadBossUidForElements: string | undefined;
    if (
      isPlainRecord(battle) &&
      battle['isBoss'] === true &&
      isPlainRecord(battle['bossState'])
    ) {
      const rawBossUidForElements = battle['bossState']['bossUid'];
      if (isValidNonEmptyId(rawBossUidForElements)) {
        leadBossUidForElements = rawBossUidForElements;
      }
      const leadSpec = getRegisteredBossSaveSpec(battle['bossState']['archetypeId']);
      if (
        leadSpec !== undefined &&
        bossSaveSpecMatchesFloor(leadSpec, battleFloor) &&
        leadSpec.phaseElements !== undefined
      ) {
        const elems = new Set<string>();
        for (const el of Object.values(leadSpec.phaseElements)) {
          if (el !== undefined) {
            elems.add(el);
          }
        }
        if (elems.size > 0) {
          leadBossAllowedElements = elems;
        }
      }
    }
    if (
      !isPlainRecord(battle) ||
      !hasOnlyAllowedKeys(battle, VALID_BATTLE_KEYS) ||
      !isBoundedPositiveInt(battle['turn']) ||
      !isValidNonEmptyId(battle['encounterId']) ||
      !Array.isArray(battle['enemies']) ||
      battle['enemies'].length < 1 ||
      battle['enemies'].length > MAX_BATTLE_ENEMIES ||
      !everyDenseElement(battle['enemies'], (enemy) =>
        isValidCreatureInstance(
          enemy,
          false,
          allowFallbackBattleEnemies,
          leadBossAllowedElements !== undefined &&
            leadBossUidForElements !== undefined &&
            isPlainRecord(enemy) &&
            enemy['uid'] === leadBossUidForElements
            ? leadBossAllowedElements
            : undefined,
          effectiveSkillsById,
          effectiveSpeciesById,
          effectiveAffixesById,
        ),
      ) ||
      !(battle['enemies'] as readonly { readonly hp: number }[]).some((e) => e.hp > 0) ||
      !Array.isArray(battle['enemyIntents']) ||
      battle['enemyIntents'].length > MAX_BATTLE_ENEMIES ||
      !isBoundedNonNegInt(battle['enemyEnrageStacks']) ||
      typeof battle['enemyShieldBroken'] !== 'boolean' ||
      !isBoundedNonNegInt(battle['enemyAdvantageHits']) ||
      !isPlainRecord(battle['skillCooldowns']) ||
      !isBoundedNonNegInt(battle['pactAttempts']) ||
      !isBoundedPositiveInt(battle['maxPactAttempts']) ||
      (battle['pactAttempts'] as number) > (battle['maxPactAttempts'] as number) ||
      (battle['pactTargetUid'] !== null && !isValidNonEmptyId(battle['pactTargetUid'])) ||
      !isValidPactFactors(battle['pactFactors']) ||
      battle['awaitingAction'] !== 'player' ||
      typeof battle['isBoss'] !== 'boolean' ||
      (battle['allowEvade'] !== undefined && battle['allowEvade'] !== false)
    ) {
      return false;
    }
    const validatedEnemies = battle['enemies'] as readonly ValidatedCreatureShape[];
    const enemyUidSet = new Set<string>();
    const livingEnemyUidSet = new Set<string>();
    let livingFrontEnemyCount = 0;
    let pactTargetEnemy: ValidatedCreatureShape | undefined;
    for (const enemy of validatedEnemies) {
      if (allowFallbackBattleEnemies && !FALLBACK_ENCOUNTER_SPECIES_IDS.has(enemy.speciesId)) {
        return false;
      }
      if (enemyUidSet.has(enemy.uid) || seenPartyUids.has(enemy.uid)) {
        return false;
      }
      enemyUidSet.add(enemy.uid);
      if (enemy.hp > 0) {
        livingEnemyUidSet.add(enemy.uid);
        if (enemy.row === 'front') {
          livingFrontEnemyCount += 1;
        }
        if (enemy.uid === battle['pactTargetUid']) {
          pactTargetEnemy = enemy;
        }
      }
    }
    if (livingFrontEnemyCount !== 1) {
      return false;
    }
    if (battle['triggeredOnceKeys'] !== undefined) {
      const participantAffixesByUid = new Map<string, ReadonlySet<string>>();
      for (const member of members as readonly ValidatedCreatureShape[]) {
        participantAffixesByUid.set(member.uid, new Set(member.affixes));
      }
      for (const enemy of validatedEnemies) {
        participantAffixesByUid.set(enemy.uid, new Set(enemy.affixes));
      }
      if (
        !isValidCanonicalOnceKeys(
          battle['triggeredOnceKeys'],
          seenRelicIds,
          participantAffixesByUid,
          effectiveRelicsById,
          effectiveAffixesById,
        )
      ) {
        return false;
      }
    }
    const rawBattleEliteTrialId = battle['eliteTrialId'];
    const rawBattleEliteTrialKind = battle['eliteTrialKind'];
    const rawBattleEliteTrialRewardKind = battle['eliteTrialRewardKind'];
    const encList = dungeon['encounters'] as readonly {
      readonly id: string;
      readonly speciesId: string;
      readonly resolved: boolean;
      readonly tier: string;
      readonly disengageGraceSteps?: number;
    }[];
    let matchedBattleEncounter:
      | {
          readonly id: string;
          readonly speciesId: string;
          readonly resolved: boolean;
          readonly tier: string;
        }
      | undefined;
    if (rawBattleEliteTrialId !== undefined) {
      if (
        value['eliteTrialMode'] !== true ||
        battle['isBoss'] !== false ||
        battle['allowEvade'] !== undefined ||
        !isValidNonEmptyId(rawBattleEliteTrialId) ||
        battle['encounterId'] !== rawBattleEliteTrialId ||
        typeof rawBattleEliteTrialKind !== 'string' ||
        !VALID_ELITE_TRIAL_KINDS.has(rawBattleEliteTrialKind) ||
        typeof rawBattleEliteTrialRewardKind !== 'string' ||
        !VALID_ELITE_TRIAL_REWARD_KINDS.has(rawBattleEliteTrialRewardKind)
      ) {
        return false;
      }
      validatedBattleEliteTrial = {
        id: rawBattleEliteTrialId,
        kind: rawBattleEliteTrialKind as EliteTrialKind,
        rewardKind: rawBattleEliteTrialRewardKind as EliteTrialRewardKind,
      };
    } else {
      if (rawBattleEliteTrialKind !== undefined || rawBattleEliteTrialRewardKind !== undefined) {
        return false;
      }
      const matchedEnc = encList.find((e) => e.id === battle['encounterId']);
      if (
        matchedEnc === undefined ||
        matchedEnc.resolved ||
        matchedEnc.disengageGraceSteps !== undefined ||
        battle['isBoss'] !== (matchedEnc.tier === 'boss')
      ) {
        return false;
      }
      matchedBattleEncounter = matchedEnc;
      if (
        battle['allowEvade'] !== false &&
        doesContentPackEncounterRequireNoEvade(
          battleFloor,
          value['seed'] as number,
          matchedEnc,
          validatedEnemies,
          lookups.encountersList,
        )
      ) {
        return false;
      }
    }
    const rawBossState = battle['bossState'];
    if (battle['isBoss'] === false) {
      if (rawBossState !== undefined) {
        return false;
      }
    } else if (rawBossState === undefined) {
      if (
        findRequiredBossSpecForBattle(battleFloor, matchedBattleEncounter?.speciesId) !==
          undefined ||
        validatedEnemies.some(
          (enemy) => findRequiredBossSpecForBattle(battleFloor, enemy.speciesId) !== undefined,
        )
      ) {
        return false;
      }
    } else {
      if (
        !isValidBossBattleStateForSave(
          rawBossState,
          enemyUidSet,
          validatedEnemies,
          battleFloor,
          battle['turn'] as number,
          value['lastEvents'],
          hasCustomContent,
          effectiveSpeciesById,
        )
      ) {
        return false;
      }
      validatedBossState = rawBossState;
      validatedBossSpeciesId = findBossEnemyForSave(
        validatedEnemies,
        validatedBossState.bossUid,
      )?.speciesId;
    }
    validatedBattleEnemyUids = enemyUidSet;
    validatedBattleEnemies = validatedEnemies;
    const allowedBossUltimate =
      validatedBossState !== undefined && validatedBossState.charge !== null
        ? {
            bossUid: validatedBossState.bossUid,
            ultimateId: validatedBossState.charge.ultimateId,
            targetRow: validatedBossState.charge.targetRow,
            remainingTurns: validatedBossState.charge.remainingTurns,
          }
        : undefined;
    if (
      !everyDenseElement(battle['enemyIntents'], (intent) =>
        isValidEnemyIntent(intent, allowedBossUltimate, effectiveSkillsById),
      )
    ) {
      return false;
    }
    const seenIntentActors = new Set<string>();
    for (const intent of battle['enemyIntents'] as readonly { readonly actorUid: string }[]) {
      if (!livingEnemyUidSet.has(intent.actorUid) || seenIntentActors.has(intent.actorUid)) {
        return false;
      }
      seenIntentActors.add(intent.actorUid);
    }
    if (
      battle['pactTargetUid'] === null ||
      pactTargetEnemy === undefined ||
      !livingEnemyUidSet.has(battle['pactTargetUid'] as string)
    ) {
      return false;
    }
    if (seenIntentActors.size !== livingEnemyUidSet.size) {
      return false;
    }
    const validatedPartyMembers = members as readonly ValidatedCreatureShape[];
    const activeBattleMember = validatedPartyMembers[activeIndex];
    if (activeBattleMember?.row !== 'front') {
      return false;
    }
    if (
      battle['brokenEnemyUids'] !== undefined &&
      (!battle['enemyShieldBroken'] ||
        !isValidBrokenEnemyUids(battle['brokenEnemyUids'], enemyUidSet))
    ) {
      return false;
    }
    if (
      battle['enemyAdvantageHitsByUid'] !== undefined &&
      !isValidEnemyAdvantageHitsByUid(
        battle['enemyAdvantageHitsByUid'],
        battle['enemyAdvantageHits'] as number,
        enemyUidSet,
      )
    ) {
      return false;
    }
    if (
      battle['hostilityReliefByUid'] !== undefined &&
      !isValidHostilityReliefByUid(battle['hostilityReliefByUid'], validatedEnemies)
    ) {
      return false;
    }

    const battleTurn = battle['turn'] as number;
    const enemyShieldBroken = battle['enemyShieldBroken'] as boolean;
    const enemyAdvantageHits = battle['enemyAdvantageHits'] as number;
    const brokenEnemyUids = battle['brokenEnemyUids'] as readonly string[] | undefined;
    const enemyAdvantageHitsByUid = battle['enemyAdvantageHitsByUid'] as
      | Readonly<Record<string, number>>
      | undefined;
    const hostilityReliefByUid = battle['hostilityReliefByUid'] as
      | Readonly<Record<string, number>>
      | undefined;

    if (hostilityReliefByUid !== undefined) {
      const battleStartHostilityDelta = computeExpectedBattleStartHostilityDelta(
        relics as readonly { readonly id: string; readonly active: boolean }[],
        value['relicSynergyMode'] === true,
        effectiveRelicsById,
      );
      const partyHasCalmSkill = partyHasCalmHostilityCapability(
        validatedPartyMembers,
        effectiveSkillsById,
      );
      const hadPossiblePactReplacement =
        (battle['pactAttempts'] as number) > (battle['enemyEnrageStacks'] as number);
      const enemyByUid = new Map<string, ValidatedCreatureShape>();
      for (const enemy of validatedEnemies) {
        enemyByUid.set(enemy.uid, enemy);
      }

      if (!hadPossiblePactReplacement && !partyHasCalmSkill) {
        if (battleStartHostilityDelta >= 0) {
          return false;
        }
        for (const [uid, credit] of Object.entries(hostilityReliefByUid)) {
          const enemy = enemyByUid.get(uid);
          if (enemy === undefined) {
            return false;
          }
          const signedAfterStart = computeEnemySignedHostilityAfterStart(
            enemy,
            battleStartHostilityDelta,
            effectiveSpeciesById,
            validatedBossState,
          );
          const maxReliefWithoutCalm = Math.min(
            MAX_HOSTILITY_RELIEF_SAVE,
            Math.max(0, -signedAfterStart),
          );
          if (credit > maxReliefWithoutCalm) {
            return false;
          }
        }
      }

      if (battleTurn === 1) {
        // Every turn-consuming battle action (use_skill / attempt_pact / voluntary switch) advances battle.turn >= 2.
        // While battle.turn === 1, relief can come ONLY from battle-start relics/synergy and Turn-1 passives.
        const maxTurn1PassiveCalm = computeMaxTurn1PartyCalmHostility(
          validatedPartyMembers,
          validatedEnemies,
          effectiveSkillsById,
        );
        for (const [uid, credit] of Object.entries(hostilityReliefByUid)) {
          const enemy = enemyByUid.get(uid);
          if (enemy === undefined) {
            return false;
          }
          const signedAfterStart = computeEnemySignedHostilityAfterStart(
            enemy,
            battleStartHostilityDelta,
            effectiveSpeciesById,
            validatedBossState,
          );
          const maxTurn1Relief = Math.min(
            MAX_HOSTILITY_RELIEF_SAVE,
            Math.max(0, maxTurn1PassiveCalm - signedAfterStart),
          );
          if (credit > maxTurn1Relief) {
            return false;
          }
        }
      } else if (!hadPossiblePactReplacement && partyHasCalmSkill) {
        // On Turn 2+ without a pact-driven party replacement, bound banked relief by Turn-1 passives
        // plus `(battleTurn - 1)` completed turns of maximum party per-turn `calm_hostility` output.
        const maxTurn1PassiveCalm = computeMaxTurn1PartyCalmHostility(
          validatedPartyMembers,
          validatedEnemies,
          effectiveSkillsById,
        );
        const maxPerTurnPartyCalm = computeMaxPerTurnPartyCalmHostility(
          validatedPartyMembers,
          validatedEnemies,
          battle['isBoss'] === true,
          effectiveSkillsById,
        );
        const completedTurns = battleTurn - 1;
        const calmCeiling = MAX_CALM_HOSTILITY_TOTAL_SAVE;
        const turnScaledCalm =
          maxPerTurnPartyCalm > 0
            ? completedTurns >= Math.ceil(calmCeiling / maxPerTurnPartyCalm)
              ? calmCeiling
              : Math.min(calmCeiling, completedTurns * maxPerTurnPartyCalm)
            : 0;
        const totalPossibleCalm = Math.min(calmCeiling, maxTurn1PassiveCalm + turnScaledCalm);
        for (const [uid, credit] of Object.entries(hostilityReliefByUid)) {
          const enemy = enemyByUid.get(uid);
          if (enemy === undefined) {
            return false;
          }
          const signedAfterStart = computeEnemySignedHostilityAfterStart(
            enemy,
            battleStartHostilityDelta,
            effectiveSpeciesById,
            validatedBossState,
          );
          const maxTurnScaledRelief = Math.min(
            MAX_HOSTILITY_RELIEF_SAVE,
            Math.max(0, totalPossibleCalm - signedAfterStart),
          );
          if (credit > maxTurnScaledRelief) {
            return false;
          }
        }
      }
    }

    if (enemyAdvantageHits > battleTurn * 30 * validatedEnemies.length) {
      return false;
    }
    if (battleTurn === 1) {
      if ((battle['pactAttempts'] as number) > 0) {
        return false;
      }
      if (enemyShieldBroken && brokenEnemyUids === undefined) {
        return false;
      }
      if (enemyAdvantageHits > 0 && enemyAdvantageHitsByUid === undefined) {
        return false;
      }
      const maxTotalTurn1Hits = validatedEnemies.reduce(
        (sum, enemy) =>
          sum +
          computeMaxTurn1AdvantageHits(
            validatedPartyMembers,
            validatedEnemies,
            enemy,
            effectiveSkillsById,
          ),
        0,
      );
      if (enemyAdvantageHits > Math.max(4, maxTotalTurn1Hits)) {
        return false;
      }
      const canBreakOnEnter = partyCanBreakShieldOnEnter(
        validatedPartyMembers,
        validatedEnemies,
        effectiveSkillsById,
      );
      const bossEnemyForTurn1 =
        battle['isBoss'] === true
          ? findBossEnemyForSave(validatedEnemies, validatedBossState?.bossUid)
          : undefined;
      for (const enemy of validatedEnemies) {
        const enemySpec = effectiveSpeciesById.get(enemy.speciesId);
        const isBossLead = battle['isBoss'] === true && bossEnemyForTurn1?.uid === enemy.uid;
        const enemyBondCond: PactConditionDef | null =
          enemySpec?.bondCondition !== undefined
            ? enemySpec.bondCondition
            : isBossLead
              ? { kind: 'shield_broken' }
              : null;
        if (
          enemyBondCond?.kind === 'shield_broken' &&
          brokenEnemyUids !== undefined &&
          brokenEnemyUids.includes(enemy.uid)
        ) {
          if (
            !canBreakOnEnter ||
            (enemy.shield > 0 &&
              !enemyCanRegainShieldOnTurn1(
                enemy,
                validatedEnemies,
                validatedPartyMembers,
                validatedBossState,
                effectiveSkillsById,
              ))
          ) {
            return false;
          }
        }
        if (enemyBondCond?.kind === 'advantage_hits') {
          const perEnemyHits =
            enemyAdvantageHitsByUid !== undefined &&
            Object.prototype.hasOwnProperty.call(enemyAdvantageHitsByUid, enemy.uid)
              ? (enemyAdvantageHitsByUid[enemy.uid] ?? 0)
              : 0;
          if (
            perEnemyHits >
            computeMaxTurn1AdvantageHits(
              validatedPartyMembers,
              validatedEnemies,
              enemy,
              effectiveSkillsById,
            )
          ) {
            return false;
          }
        }
      }
    }

    // Verify battle.pactFactors consistency against target enemy, party, hostility, relics, and bondCondition
    const pactFactors = battle['pactFactors'] as PactFactors;
    const livingSameClanCount = validatedPartyMembers.reduce(
      (acc, member) => (member.hp > 0 && member.clan === pactTargetEnemy!.clan ? acc + 1 : acc),
      0,
    );
    const expectedHostility = (value['floorHostility'] as number) + pactTargetEnemy.hostility;
    if (
      pactFactors.weakness !== pactTargetEnemy.weakness ||
      pactFactors.sameClanCount !== livingSameClanCount ||
      pactFactors.hostility !== expectedHostility ||
      pactFactors.breakdown.weaknessBp !== pactFactors.weakness * WEAKNESS_PACT_BP_SAVE ||
      pactFactors.breakdown.sameClanBp !== pactFactors.sameClanCount * SAME_CLAN_PACT_BP_SAVE ||
      pactFactors.breakdown.hostilityPenaltyBp !== pactFactors.hostility * HOSTILITY_PENALTY_BP_SAVE
    ) {
      return false;
    }
    const knownTargetSpecies = effectiveSpeciesById.get(pactTargetEnemy.speciesId);
    const isAllowedFallbackTarget =
      knownTargetSpecies === undefined &&
      allowFallbackBattleEnemies &&
      FALLBACK_ENCOUNTER_SPECIES_IDS.has(pactTargetEnemy.speciesId);
    if (knownTargetSpecies === undefined && !isAllowedFallbackTarget) {
      return false;
    }
    const expectedBaseBp =
      knownTargetSpecies?.basePactBp !== undefined &&
      Number.isFinite(knownTargetSpecies.basePactBp)
        ? Math.max(0, Math.floor(knownTargetSpecies.basePactBp))
        : DEFAULT_BASE_PACT_BP_SAVE;
    if (pactFactors.breakdown.baseBp !== expectedBaseBp) {
      return false;
    }
    const bossTargetEnemy =
      battle['isBoss'] === true
        ? findBossEnemyForSave(validatedEnemies, validatedBossState?.bossUid)
        : undefined;
    const isBossTarget =
      battle['isBoss'] === true && bossTargetEnemy?.uid === pactTargetEnemy.uid;
    const expectedBondCondition: PactConditionDef | null =
      knownTargetSpecies?.bondCondition !== undefined
        ? knownTargetSpecies.bondCondition
        : isBossTarget
          ? { kind: 'shield_broken' }
          : null;
    if (!bondConditionsEqual(pactFactors.bondCondition, expectedBondCondition)) {
      return false;
    }
    const validatedRelics = relics as readonly { readonly id: string; readonly active: boolean }[];
    const eliteTrialPactBonusBp =
      validatedBattleEliteTrial?.rewardKind === 'high_bond_sigil'
        ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_SAVE
        : 0;
    const expectedPactBonusBp = clampSaveInt(
      computeExpectedPactBonusBp(
        validatedRelics,
        activeBattleMember,
        value['relicSynergyMode'] === true,
        effectiveRelicsById,
        effectiveAffixesById,
      ) + eliteTrialPactBonusBp,
      -MAX_PACT_BONUS_BP_SAVE,
      MAX_PACT_BONUS_BP_SAVE,
    );
    if (pactFactors.breakdown.bonusBp !== undefined) {
      if (pactFactors.breakdown.bonusBp !== expectedPactBonusBp) {
        return false;
      }
    } else if (options?.requireExplicitPactBonusBp === true && expectedPactBonusBp !== 0) {
      return false;
    }
    const rawExpectedChanceBp =
      pactFactors.breakdown.baseBp +
      pactFactors.breakdown.weaknessBp +
      pactFactors.breakdown.sameClanBp -
      pactFactors.breakdown.hostilityPenaltyBp +
      expectedPactBonusBp;
    const expectedChanceBp = clampSaveInt(rawExpectedChanceBp, MIN_PACT_BP_SAVE, MAX_PACT_BP_SAVE);
    if (pactFactors.chanceBp !== expectedChanceBp) {
      return false;
    }
    const isBossPhaseLockedForSave =
      validatedBossState !== undefined &&
      validatedBossState.bossUid === pactTargetEnemy.uid &&
      validatedBossState.phase < validatedBossState.maxPhases;
    const expectedConditionMet =
      !isBossPhaseLockedForSave &&
      evaluateExpectedBondCondition(
        pactFactors.bondCondition,
        pactTargetEnemy,
        battle['enemyShieldBroken'] as boolean,
        livingEnemyUidSet.size,
        battle['enemyAdvantageHits'] as number,
        battle['brokenEnemyUids'] as readonly string[] | undefined,
        battle['enemyAdvantageHitsByUid'] as Readonly<Record<string, number>> | undefined,
      );
    if (pactFactors.conditionMet !== expectedConditionMet) {
      return false;
    }
    const cooldowns = battle['skillCooldowns'];
    const cooldownKeys = Object.keys(cooldowns);
    if (cooldownKeys.length > MAX_SKILL_COOLDOWNS) {
      return false;
    }
    const participantUids = new Set<string>();
    for (const member of validatedPartyMembers) {
      participantUids.add(member.uid);
    }
    for (const enemy of validatedEnemies) {
      participantUids.add(enemy.uid);
    }
    for (const key of cooldownKeys) {
      if (!isValidNonEmptyId(key)) {
        return false;
      }
      const sepIdx = key.indexOf(':');
      if (sepIdx <= 0 || sepIdx !== key.lastIndexOf(':')) {
        return false;
      }
      const actorUid = key.slice(0, sepIdx);
      const skillId = key.slice(sepIdx + 1);
      const cdVal = cooldowns[key];
      if (
        !participantUids.has(actorUid) ||
        !(skillId === 'basic_strike' || effectiveSkillsById.has(skillId)) ||
        !isPositiveSafeInt(cdVal) ||
        cdVal > MAX_SKILL_COOLDOWN_TURNS
      ) {
        return false;
      }
    }
  } else if (battle !== null) {
    return false;
  }

  const stats = value['stats'];
  if (
    !isPlainRecord(stats) ||
    !hasOnlyAllowedKeys(stats, VALID_RUN_STATS_KEYS) ||
    !isBoundedNonNegInt(stats['stepsTaken']) ||
    !isBoundedNonNegInt(stats['battlesWon']) ||
    !isBoundedNonNegInt(stats['pactsAttempted']) ||
    !isBoundedNonNegInt(stats['pactsSucceeded']) ||
    stats['pactsSucceeded'] > stats['pactsAttempted'] ||
    !isValidSafeIdArray(stats['newlyPactedSpeciesIds'], true) ||
    stats['newlyPactedSpeciesIds'].length > stats['pactsSucceeded'] ||
    !isBoundedNonNegInt(stats['encountersAvoided']) ||
    disengagedEncounterCount > stats['encountersAvoided'] ||
    !isBoundedNonNegInt(stats['creaturesLost']) ||
    !isBoundedNonNegInt(stats['damageDealt']) ||
    !isBoundedNonNegInt(stats['damageTaken']) ||
    !isBoundedPositiveInt(stats['maxFloorReached']) ||
    stats['maxFloorReached'] < value['floor'] ||
    stats['maxFloorReached'] > value['maxFloors'] ||
    (stats['deathFloor'] !== null &&
      (isResumablePhase(phase as RunPhase) || !isBoundedPositiveInt(stats['deathFloor']))) ||
    (stats['deathCause'] !== null &&
      (isResumablePhase(phase as RunPhase) ||
        typeof stats['deathCause'] !== 'string' ||
        stats['deathCause'].trim().length === 0 ||
        stats['deathCause'].length > MAX_DEATH_CAUSE_LENGTH ||
        isUnsafeKey(stats['deathCause'])))
  ) {
    return false;
  }

  if (validatedBossState?.bossPacted === true) {
    const codexRecord = value['codex'] as {
      readonly entries: Readonly<Record<string, { readonly pactedCount: number }>>;
    };
    const pactedBossEntry =
      validatedBossSpeciesId !== undefined
        ? codexRecord.entries[validatedBossSpeciesId]
        : undefined;
    const pactedBossEnemy = findBossEnemyForSave(
      validatedBattleEnemies ?? [],
      validatedBossState.bossUid,
    );
    const pactedBossSpecies =
      pactedBossEnemy !== undefined
        ? effectiveSpeciesById.get(pactedBossEnemy.speciesId)
        : undefined;
    const pactedBossBondCond: PactConditionDef | null =
      pactedBossSpecies?.bondCondition !== undefined
        ? pactedBossSpecies.bondCondition
        : { kind: 'shield_broken' };
    if (
      !isPlainRecord(battle) ||
      (battle['turn'] as number) < 2 ||
      (battle['pactAttempts'] as number) < 1 ||
      (battle['enemyEnrageStacks'] as number) >= (battle['pactAttempts'] as number) ||
      (stats['pactsSucceeded'] as number) < 1 ||
      pactedBossEntry === undefined ||
      pactedBossEntry.pactedCount < 1 ||
      pactedBossEnemy === undefined
    ) {
      return false;
    }
    if (pactedBossBondCond?.kind === 'clear_adds') {
      return false;
    }
    if (pactedBossBondCond?.kind === 'shield_broken') {
      const brokenUids = battle['brokenEnemyUids'] as readonly string[] | undefined;
      if (
        battle['enemyShieldBroken'] !== true ||
        (brokenUids !== undefined && !brokenUids.includes(validatedBossState.bossUid))
      ) {
        return false;
      }
    } else if (pactedBossBondCond?.kind === 'min_weakness') {
      const reqWeak = Math.max(1, Math.floor(pactedBossBondCond.value ?? 1));
      if (pactedBossEnemy.weakness < reqWeak) {
        return false;
      }
    } else if (pactedBossBondCond?.kind === 'advantage_hits') {
      const reqAdv = Math.max(1, Math.floor(pactedBossBondCond.value ?? 1));
      const advByUid = battle['enemyAdvantageHitsByUid'] as
        | Readonly<Record<string, number>>
        | undefined;
      const bossAdvHits =
        advByUid !== undefined
          ? Object.prototype.hasOwnProperty.call(advByUid, validatedBossState.bossUid)
            ? (advByUid[validatedBossState.bossUid] ?? 0)
            : 0
          : (battle['enemyAdvantageHits'] as number);
      if (bossAdvHits < reqAdv) {
        return false;
      }
    }
  }

  if (
    !Array.isArray(value['lastEvents']) ||
    value['lastEvents'].length > MAX_LAST_EVENTS ||
    !everyDenseElement(value['lastEvents'], (ev) =>
      isValidSimEvent(
        ev,
        effectiveRelicsById,
        effectiveSpeciesById,
        lookups.knownBattleRewardRelicIds,
      ),
    )
  ) {
    return false;
  }

  const shrineChoiceMode = value['shrineChoiceMode'];
  if (shrineChoiceMode !== undefined && shrineChoiceMode !== true) {
    return false;
  }

  const pendingShrineOffer = value['pendingShrineOffer'];
  if (pendingShrineOffer !== undefined) {
    if (shrineChoiceMode !== true || pendingShrineOffer === null || phase !== 'explore') {
      return false;
    }
    const heldRelicIds = new Set(
      (relics as readonly { readonly id: string }[]).map((r) => r.id),
    );
    if (
      !isValidPendingShrineOffer(
        pendingShrineOffer,
        shrines,
        playerPos,
        heldRelicIds,
        effectiveRelicsById,
        lookups.knownBattleRewardRelicIds,
      )
    ) {
      return false;
    }
  }

  const sanctuaryMode = value['sanctuaryMode'];
  if (sanctuaryMode !== undefined && sanctuaryMode !== true) {
    return false;
  }

  const sanctuaries = dungeon['sanctuaries'];
  if (sanctuaryMode === true && (dungeon['floorIndex'] as number) >= 2 && sanctuaries === undefined) {
    return false;
  }
  let validSanctuaries:
    | readonly {
        readonly id: string;
        readonly used: boolean;
        readonly pos: { readonly x: number; readonly y: number };
      }[]
    | undefined;
  if (sanctuaries !== undefined) {
    if (sanctuaryMode !== true || !Array.isArray(sanctuaries) || sanctuaries.length > MAX_SANCTUARIES) {
      return false;
    }
    const seenSanctuaryIds = new Set<string>();
    const checked: {
      readonly id: string;
      readonly used: boolean;
      readonly pos: { readonly x: number; readonly y: number };
    }[] = [];
    for (const node of sanctuaries) {
      if (!isValidSanctuaryNode(node, width, height, tiles)) {
        return false;
      }
      if (seenSanctuaryIds.has(node.id)) {
        return false;
      }
      if (node.pos.x === stairsPos.x && node.pos.y === stairsPos.y) {
        return false;
      }
      if (shrines.some((sh) => !sh.claimed && sh.pos.x === node.pos.x && sh.pos.y === node.pos.y)) {
        return false;
      }
      seenSanctuaryIds.add(node.id);
      checked.push({ id: node.id, used: node.used, pos: node.pos });
    }
    validSanctuaries = checked;
  }

  const pendingSanctuaryId = value['pendingSanctuaryId'];
  if (pendingSanctuaryId !== undefined) {
    if (
      sanctuaryMode !== true ||
      phase !== 'explore' ||
      (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
      !isValidNonEmptyId(pendingSanctuaryId) ||
      validSanctuaries === undefined
    ) {
      return false;
    }
    const matchedSanctuary = validSanctuaries.find((s) => s.id === pendingSanctuaryId);
    if (
      matchedSanctuary === undefined ||
      matchedSanctuary.used ||
      matchedSanctuary.pos.x !== playerPos.x ||
      matchedSanctuary.pos.y !== playerPos.y
    ) {
      return false;
    }
  }

  const vaultMode = value['vaultMode'];
  if (vaultMode !== undefined && vaultMode !== true) {
    return false;
  }

  const vaults = dungeon['vaults'];
  if (vaultMode === true && vaults === undefined) {
    return false;
  }
  let validVaults:
    | readonly {
        readonly id: string;
        readonly opened: boolean;
        readonly pos: { readonly x: number; readonly y: number };
        readonly alertRadius: number;
      }[]
    | undefined;
  if (vaults !== undefined) {
    if (vaultMode !== true || !Array.isArray(vaults) || vaults.length > MAX_VAULTS) {
      return false;
    }
    const seenVaultIds = new Set<string>();
    const seenVaultPos = new Set<number>();
    const checked: {
      readonly id: string;
      readonly opened: boolean;
      readonly pos: { readonly x: number; readonly y: number };
      readonly alertRadius: number;
    }[] = [];
    for (const node of vaults) {
      if (!isValidVaultNode(node, width, height, tiles)) {
        return false;
      }
      if (seenVaultIds.has(node.id)) {
        return false;
      }
      const vIdx = node.pos.y * width + node.pos.x;
      if (seenVaultPos.has(vIdx) || reachable[vIdx] !== 1) {
        return false;
      }
      if (
        (node.pos.x === stairsPos.x && node.pos.y === stairsPos.y) ||
        tiles[vIdx] === 'stairs_down'
      ) {
        return false;
      }
      if (shrines.some((sh) => sh.pos.x === node.pos.x && sh.pos.y === node.pos.y)) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => s.pos.x === node.pos.x && s.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        encounters.some(
          (enc) =>
            !enc.resolved &&
            enc.aiState === 'idle' &&
            ((!node.opened && (stats['encountersAvoided'] as number) === 0) ||
              enc.tier === 'boss') &&
            enc.pos.x === node.pos.x &&
            enc.pos.y === node.pos.y,
        )
      ) {
        return false;
      }
      seenVaultIds.add(node.id);
      seenVaultPos.add(vIdx);
      checked.push({
        id: node.id,
        opened: node.opened,
        pos: node.pos,
        alertRadius: node.alertRadius,
      });
    }
    validVaults = checked;
  }

  const dungeonRooms = dungeon['rooms'] as readonly ValidatedRoomShape[];
  if (vaultMode !== true) {
    if (dungeonRooms.some((r) => r.kind === 'vault')) {
      return false;
    }
  } else {
    const vaultRooms = dungeonRooms.filter((r) => r.kind === 'vault');
    const spawnRooms = dungeonRooms.filter((r) => r.kind === 'spawn');
    const checkedVaults = validVaults ?? [];
    for (const vaultRoom of vaultRooms) {
      if (!checkedVaults.some((v) => isPointInValidatedRoom(v.pos, vaultRoom))) {
        return false;
      }
    }
    for (const vaultNode of checkedVaults) {
      if (spawnRooms.some((sr) => isPointInValidatedRoom(vaultNode.pos, sr))) {
        return false;
      }
      if (!vaultRooms.some((vr) => isPointInValidatedRoom(vaultNode.pos, vr))) {
        return false;
      }
    }
  }

  const pendingVaultId = value['pendingVaultId'];
  if (pendingVaultId !== undefined) {
    if (
      vaultMode !== true ||
      phase !== 'explore' ||
      (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
      pendingSanctuaryId !== undefined ||
      !isValidNonEmptyId(pendingVaultId) ||
      validVaults === undefined
    ) {
      return false;
    }
    const matchedVault = validVaults.find((v) => v.id === pendingVaultId);
    if (
      matchedVault === undefined ||
      matchedVault.opened ||
      matchedVault.pos.x !== playerPos.x ||
      matchedVault.pos.y !== playerPos.y
    ) {
      return false;
    }
  }

  const altarMode = value['altarMode'];
  if (altarMode !== undefined && altarMode !== true) {
    return false;
  }

  const altars = dungeon['altars'];
  if (altarMode === true && altars === undefined) {
    return false;
  }
  let validAltars:
    | readonly {
        readonly id: string;
        readonly kind: AltarKind;
        readonly used: boolean;
        readonly pos: { readonly x: number; readonly y: number };
        readonly hpCostPct: number;
      }[]
    | undefined;
  if (altars !== undefined) {
    if (altarMode !== true || !Array.isArray(altars) || altars.length > MAX_ALTARS) {
      return false;
    }
    const seenAltarIds = new Set<string>();
    const seenAltarPos = new Set<number>();
    const checked: {
      readonly id: string;
      readonly kind: AltarKind;
      readonly used: boolean;
      readonly pos: { readonly x: number; readonly y: number };
      readonly hpCostPct: number;
    }[] = [];
    for (const node of altars) {
      if (!isValidAltarNode(node, width, height, tiles)) {
        return false;
      }
      if (seenAltarIds.has(node.id)) {
        return false;
      }
      const aIdx = node.pos.y * width + node.pos.x;
      if (seenAltarPos.has(aIdx) || reachable[aIdx] !== 1) {
        return false;
      }
      if (
        (node.pos.x === stairsPos.x && node.pos.y === stairsPos.y) ||
        tiles[aIdx] === 'stairs_down'
      ) {
        return false;
      }
      if (shrines.some((sh) => sh.pos.x === node.pos.x && sh.pos.y === node.pos.y)) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => s.pos.x === node.pos.x && s.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => v.pos.x === node.pos.x && v.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        encounters.some(
          (enc) =>
            !enc.resolved &&
            enc.aiState === 'idle' &&
            ((!node.used && (stats['encountersAvoided'] as number) === 0) ||
              enc.tier === 'boss') &&
            enc.pos.x === node.pos.x &&
            enc.pos.y === node.pos.y,
        )
      ) {
        return false;
      }
      seenAltarIds.add(node.id);
      seenAltarPos.add(aIdx);
      checked.push({
        id: node.id,
        kind: node.kind,
        used: node.used,
        pos: node.pos,
        hpCostPct: node.hpCostPct,
      });
    }
    validAltars = checked;
  }

  if (altarMode !== true) {
    if (dungeonRooms.some((r) => r.kind === 'altar')) {
      return false;
    }
  } else {
    const altarRooms = dungeonRooms.filter((r) => r.kind === 'altar');
    const spawnRoomsForAltar = dungeonRooms.filter((r) => r.kind === 'spawn');
    const stairsRoomsForAltar = dungeonRooms.filter((r) => r.kind === 'stairs');
    const checkedAltars = validAltars ?? [];
    for (const altarRoom of altarRooms) {
      if (!checkedAltars.some((a) => isPointInValidatedRoom(a.pos, altarRoom))) {
        return false;
      }
    }
    for (const altarNode of checkedAltars) {
      if (
        dungeonRooms.length >= 2 &&
        (spawnRoomsForAltar.some((sr) => isPointInValidatedRoom(altarNode.pos, sr)) ||
          stairsRoomsForAltar.some((sr) => isPointInValidatedRoom(altarNode.pos, sr)))
      ) {
        return false;
      }
      if (!altarRooms.some((ar) => isPointInValidatedRoom(altarNode.pos, ar))) {
        return false;
      }
    }
  }

  const pendingAltarId = value['pendingAltarId'];
  let validatedPendingAltar:
    | {
        readonly id: string;
        readonly kind: AltarKind;
        readonly used: boolean;
        readonly pos: { readonly x: number; readonly y: number };
        readonly hpCostPct: number;
      }
    | undefined;
  if (pendingAltarId !== undefined) {
    if (
      altarMode !== true ||
      phase !== 'explore' ||
      (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
      pendingSanctuaryId !== undefined ||
      pendingVaultId !== undefined ||
      !isValidNonEmptyId(pendingAltarId) ||
      validAltars === undefined
    ) {
      return false;
    }
    const matchedAltar = validAltars.find((a) => a.id === pendingAltarId);
    if (
      matchedAltar === undefined ||
      matchedAltar.used ||
      matchedAltar.pos.x !== playerPos.x ||
      matchedAltar.pos.y !== playerPos.y
    ) {
      return false;
    }
    validatedPendingAltar = matchedAltar;
  }

  const eliteTrialMode = value['eliteTrialMode'];
  if (eliteTrialMode !== undefined && eliteTrialMode !== true) {
    return false;
  }

  const eliteTrials = dungeon['eliteTrials'];
  if (eliteTrialMode === true && eliteTrials === undefined) {
    return false;
  }
  let validEliteTrials:
    | readonly {
        readonly id: string;
        readonly pos: { readonly x: number; readonly y: number };
        readonly kind: EliteTrialKind;
        readonly rewardKind: EliteTrialRewardKind;
        readonly resolved: boolean;
      }[]
    | undefined;
  if (eliteTrials !== undefined) {
    if (
      eliteTrialMode !== true ||
      !Array.isArray(eliteTrials) ||
      eliteTrials.length > MAX_ELITE_TRIALS
    ) {
      return false;
    }
    const seenEliteTrialIds = new Set<string>();
    const seenEliteTrialPos = new Set<number>();
    const checked: {
      readonly id: string;
      readonly pos: { readonly x: number; readonly y: number };
      readonly kind: EliteTrialKind;
      readonly rewardKind: EliteTrialRewardKind;
      readonly resolved: boolean;
    }[] = [];
    for (const node of eliteTrials) {
      if (!isValidEliteTrialNode(node, width, height, tiles)) {
        return false;
      }
      if (seenEliteTrialIds.has(node.id) || seenEncounterIds.has(node.id)) {
        return false;
      }
      const etIdx = node.pos.y * width + node.pos.x;
      if (seenEliteTrialPos.has(etIdx) || reachable[etIdx] !== 1) {
        return false;
      }
      if (
        (node.pos.x === stairsPos.x && node.pos.y === stairsPos.y) ||
        tiles[etIdx] === 'stairs_down'
      ) {
        return false;
      }
      if (shrines.some((sh) => sh.pos.x === node.pos.x && sh.pos.y === node.pos.y)) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => s.pos.x === node.pos.x && s.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => v.pos.x === node.pos.x && v.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => a.pos.x === node.pos.x && a.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        encounters.some(
          (enc) =>
            !enc.resolved &&
            enc.aiState === 'idle' &&
            ((!node.resolved && (stats['encountersAvoided'] as number) === 0) ||
              enc.tier === 'boss') &&
            enc.pos.x === node.pos.x &&
            enc.pos.y === node.pos.y,
        )
      ) {
        return false;
      }
      seenEliteTrialIds.add(node.id);
      seenEliteTrialPos.add(etIdx);
      checked.push({
        id: node.id,
        pos: node.pos,
        kind: node.kind,
        rewardKind: node.rewardKind,
        resolved: node.resolved,
      });
    }
    validEliteTrials = checked;
  }

  if (eliteTrialMode !== true) {
    if (dungeonRooms.some((r) => r.kind === 'elite')) {
      return false;
    }
  } else {
    const eliteRooms = dungeonRooms.filter((r) => r.kind === 'elite');
    const spawnRoomsForElite = dungeonRooms.filter((r) => r.kind === 'spawn');
    const stairsRoomsForElite = dungeonRooms.filter((r) => r.kind === 'stairs');
    const checkedEliteTrials = validEliteTrials ?? [];
    for (const eliteRoom of eliteRooms) {
      if (!checkedEliteTrials.some((t) => isPointInValidatedRoom(t.pos, eliteRoom))) {
        return false;
      }
    }
    for (const trialNode of checkedEliteTrials) {
      if (
        dungeonRooms.length >= 2 &&
        (spawnRoomsForElite.some((sr) => isPointInValidatedRoom(trialNode.pos, sr)) ||
          stairsRoomsForElite.some((sr) => isPointInValidatedRoom(trialNode.pos, sr)))
      ) {
        return false;
      }
      if (!eliteRooms.some((er) => isPointInValidatedRoom(trialNode.pos, er))) {
        return false;
      }
    }
  }

  const pendingEliteTrialId = value['pendingEliteTrialId'];
  let validatedPendingEliteTrial:
    | {
        readonly id: string;
        readonly pos: { readonly x: number; readonly y: number };
        readonly kind: EliteTrialKind;
        readonly rewardKind: EliteTrialRewardKind;
        readonly resolved: boolean;
      }
    | undefined;
  if (pendingEliteTrialId !== undefined) {
    if (
      eliteTrialMode !== true ||
      phase !== 'explore' ||
      (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
      pendingSanctuaryId !== undefined ||
      pendingVaultId !== undefined ||
      pendingAltarId !== undefined ||
      !isValidNonEmptyId(pendingEliteTrialId) ||
      validEliteTrials === undefined
    ) {
      return false;
    }
    const matchedTrial = validEliteTrials.find((t) => t.id === pendingEliteTrialId);
    if (
      matchedTrial === undefined ||
      matchedTrial.resolved ||
      matchedTrial.pos.x !== playerPos.x ||
      matchedTrial.pos.y !== playerPos.y
    ) {
      return false;
    }
    validatedPendingEliteTrial = matchedTrial;
  }

  if (validatedBattleEliteTrial !== undefined) {
    if (eliteTrialMode !== true || phase !== 'battle' || validEliteTrials === undefined) {
      return false;
    }
    const matchedBattleTrial = validEliteTrials.find((t) => t.id === validatedBattleEliteTrial!.id);
    if (
      matchedBattleTrial === undefined ||
      matchedBattleTrial.resolved ||
      matchedBattleTrial.kind !== validatedBattleEliteTrial.kind ||
      matchedBattleTrial.rewardKind !== validatedBattleEliteTrial.rewardKind ||
      matchedBattleTrial.pos.x !== playerPos.x ||
      matchedBattleTrial.pos.y !== playerPos.y
    ) {
      return false;
    }
  }

  const trapMode = value['trapMode'];
  if (trapMode !== undefined && trapMode !== true) {
    return false;
  }

  const traps = dungeon['traps'];
  if (trapMode === true && traps === undefined) {
    return false;
  }
  let validTraps:
    | readonly {
        readonly id: string;
        readonly pos: { readonly x: number; readonly y: number };
        readonly kind: TrapKind;
        readonly triggered: boolean;
        readonly disarmed: boolean;
        readonly visible: boolean;
      }[]
    | undefined;
  let retainedTrapFreeReachable: Uint8Array | undefined;
  if (traps !== undefined) {
    if (trapMode !== true || !Array.isArray(traps) || traps.length > MAX_TRAPS) {
      return false;
    }
    const seenTrapIds = new Set<string>();
    const seenTrapPos = new Set<number>();
    const spawnRooms = dungeonRooms.filter((r) => r.kind === 'spawn');
    const stairsRooms = dungeonRooms.filter((r) => r.kind === 'stairs');
    const checked: {
      readonly id: string;
      readonly pos: { readonly x: number; readonly y: number };
      readonly kind: TrapKind;
      readonly triggered: boolean;
      readonly disarmed: boolean;
      readonly visible: boolean;
    }[] = [];
    const activeTrapMask = new Uint8Array(width * height);
    let activeTrapCount = 0;

    for (const node of traps) {
      if (!isValidTrapNode(node, width, height, tiles)) {
        return false;
      }
      if (seenTrapIds.has(node.id)) {
        return false;
      }
      const tIdx = node.pos.y * width + node.pos.x;
      if (seenTrapPos.has(tIdx) || reachable[tIdx] !== 1) {
        return false;
      }
      if (
        (node.pos.x === stairsPos.x && node.pos.y === stairsPos.y) ||
        tiles[tIdx] === 'stairs_down'
      ) {
        return false;
      }
      if (shrines.some((sh) => sh.pos.x === node.pos.x && sh.pos.y === node.pos.y)) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => s.pos.x === node.pos.x && s.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => v.pos.x === node.pos.x && v.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => a.pos.x === node.pos.x && a.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        validEliteTrials !== undefined &&
        validEliteTrials.some((t) => t.pos.x === node.pos.x && t.pos.y === node.pos.y)
      ) {
        return false;
      }
      if (
        encounters.some(
          (enc) =>
            !enc.resolved &&
            enc.aiState === 'idle' &&
            ((!node.triggered &&
              !node.disarmed &&
              (stats['encountersAvoided'] as number) === 0) ||
              enc.tier === 'boss') &&
            enc.pos.x === node.pos.x &&
            enc.pos.y === node.pos.y,
        )
      ) {
        return false;
      }
      if (
        spawnRooms.some(
          (sr) =>
            (sr.center.x === node.pos.x && sr.center.y === node.pos.y) ||
            (dungeonRooms.length >= 2 && isPointInValidatedRoom(node.pos, sr)),
        )
      ) {
        return false;
      }
      if (
        dungeonRooms.length >= 2 &&
        stairsRooms.some((sr) => isPointInValidatedRoom(node.pos, sr))
      ) {
        return false;
      }
      if (
        !node.triggered &&
        !node.disarmed &&
        node.pos.x === playerPos.x &&
        node.pos.y === playerPos.y
      ) {
        return false;
      }
      seenTrapIds.add(node.id);
      seenTrapPos.add(tIdx);
      if (!node.triggered && !node.disarmed) {
        activeTrapMask[tIdx] = 1;
        activeTrapCount += 1;
      }
      checked.push({
        id: node.id,
        pos: node.pos,
        kind: node.kind,
        triggered: node.triggered,
        disarmed: node.disarmed,
        visible: node.visible,
      });
    }

    if (activeTrapCount > 0) {
      const trapFreeReachable = computeReachableTileMask(
        tiles as readonly string[],
        width,
        height,
        playerPos,
        activeTrapMask,
      );
      retainedTrapFreeReachable = trapFreeReachable;
      if (trapFreeReachable[stairsPos.y * width + stairsPos.x] !== 1) {
        return false;
      }
      if (
        shrines.some((sh) => {
          const idx = sh.pos.y * width + sh.pos.x;
          return reachable[idx] === 1 && trapFreeReachable[idx] !== 1;
        })
      ) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => {
          const idx = s.pos.y * width + s.pos.x;
          return reachable[idx] === 1 && trapFreeReachable[idx] !== 1;
        })
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => {
          const idx = v.pos.y * width + v.pos.x;
          return reachable[idx] === 1 && trapFreeReachable[idx] !== 1;
        })
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => {
          if (a.used) {
            return false;
          }
          const idx = a.pos.y * width + a.pos.x;
          return reachable[idx] === 1 && trapFreeReachable[idx] !== 1;
        })
      ) {
        return false;
      }
      if (
        validEliteTrials !== undefined &&
        validEliteTrials.some((t) => {
          if (t.resolved) {
            return false;
          }
          const idx = t.pos.y * width + t.pos.x;
          return reachable[idx] === 1 && trapFreeReachable[idx] !== 1;
        })
      ) {
        return false;
      }
      if (
        encounters.some((enc) => {
          if (enc.tier !== 'boss' || enc.resolved) {
            return false;
          }
          const idx = enc.pos.y * width + enc.pos.x;
          if (reachable[idx] !== 1 || trapFreeReachable[idx] === 1) {
            return false;
          }
          if (enc.aiState === 'chasing' && activeTrapMask[idx] === 1) {
            const ex = enc.pos.x;
            const ey = enc.pos.y;
            const hasTrapFreeNeighbor =
              (ey > 0 && trapFreeReachable[(ey - 1) * width + ex] === 1) ||
              (ey + 1 < height && trapFreeReachable[(ey + 1) * width + ex] === 1) ||
              (ex > 0 && trapFreeReachable[ey * width + (ex - 1)] === 1) ||
              (ex + 1 < width && trapFreeReachable[ey * width + (ex + 1)] === 1);
            if (hasTrapFreeNeighbor) {
              return false;
            }
          }
          return true;
        })
      ) {
        return false;
      }
      for (const room of dungeonRooms) {
        const cx = room.center.x;
        const cy = room.center.y;
        const cIdx = cy * width + cx;
        if (
          cx >= 0 &&
          cy >= 0 &&
          cx < width &&
          cy < height &&
          tiles[cIdx] !== 'wall' &&
          activeTrapMask[cIdx] === 0
        ) {
          if (reachable[cIdx] === 1 && trapFreeReachable[cIdx] !== 1) {
            return false;
          }
        } else {
          const x0 = Math.max(0, room.x);
          const y0 = Math.max(0, room.y);
          const x1 = Math.min(width, room.x + room.width);
          const y1 = Math.min(height, room.y + room.height);
          let hasReachableWalkable = false;
          let hasTrapFreeWalkable = false;
          for (let ry = y0; ry < y1; ry += 1) {
            const roomRowOffset: number = ry * width;
            for (let rx = x0; rx < x1; rx += 1) {
              const rIdx: number = roomRowOffset + rx;
              if (tiles[rIdx] !== 'wall' && reachable[rIdx] === 1) {
                hasReachableWalkable = true;
                if (trapFreeReachable[rIdx] === 1) {
                  hasTrapFreeWalkable = true;
                  break;
                }
              }
            }
            if (hasTrapFreeWalkable) {
              break;
            }
          }
          if (hasReachableWalkable && !hasTrapFreeWalkable) {
            return false;
          }
        }
      }
    }

    validTraps = checked;
  }

  const secretRoomMode = value['secretRoomMode'];
  if (secretRoomMode !== undefined && secretRoomMode !== true) {
    return false;
  }

  const secretRooms = dungeon['secretRooms'];
  let validSecretRooms: readonly ValidatedSecretRoomShape[] | undefined;
  if (secretRooms !== undefined) {
    if (
      secretRoomMode !== true ||
      !Array.isArray(secretRooms) ||
      secretRooms.length > MAX_SECRET_ROOMS
    ) {
      return false;
    }
    const seenSecretRoomIds = new Set<string>();
    const seenSecretCrackedWallPos = new Set<number>();
    const secretChamberOwner = new Int32Array(width * height);
    secretChamberOwner.fill(-1);
    const secretCrackedWallOwner = new Int32Array(width * height);
    secretCrackedWallOwner.fill(-1);
    const checked: ValidatedSecretRoomShape[] = [];

    const staticOccupiedIndices = new Set<number>();
    staticOccupiedIndices.add(stairsPos.y * width + stairsPos.x);
    for (const sh of shrines) {
      staticOccupiedIndices.add(sh.pos.y * width + sh.pos.x);
    }
    if (validSanctuaries !== undefined) {
      for (const s of validSanctuaries) {
        staticOccupiedIndices.add(s.pos.y * width + s.pos.x);
      }
    }
    if (validVaults !== undefined) {
      for (const v of validVaults) {
        staticOccupiedIndices.add(v.pos.y * width + v.pos.x);
      }
    }
    if (validAltars !== undefined) {
      for (const a of validAltars) {
        staticOccupiedIndices.add(a.pos.y * width + a.pos.x);
      }
    }
    if (validEliteTrials !== undefined) {
      for (const t of validEliteTrials) {
        staticOccupiedIndices.add(t.pos.y * width + t.pos.x);
      }
    }
    if (validTraps !== undefined) {
      for (const tr of validTraps) {
        staticOccupiedIndices.add(tr.pos.y * width + tr.pos.x);
      }
    }

    for (let si = 0; si < secretRooms.length; si += 1) {
      const parsed = validateSecretRoomNode(secretRooms[si], width, height, tiles, reachable);
      if (parsed === null) {
        return false;
      }
      if (seenSecretRoomIds.has(parsed.id)) {
        return false;
      }
      const cwIdx = parsed.crackedWallPos.y * width + parsed.crackedWallPos.x;
      if (seenSecretCrackedWallPos.has(cwIdx) || staticOccupiedIndices.has(cwIdx)) {
        return false;
      }
      if (dungeonRooms.some((room) => isPointInValidatedRoom(parsed.crackedWallPos, room))) {
        return false;
      }
      for (const ct of parsed.chamberTiles) {
        const ctIdx = ct.y * width + ct.x;
        if (staticOccupiedIndices.has(ctIdx)) {
          return false;
        }
        if (dungeonRooms.some((room) => isPointInValidatedRoom(ct, room))) {
          return false;
        }
        if (!parsed.revealed && (visible[ctIdx] === true || explored[ctIdx] === true)) {
          return false;
        }
        if (
          (!parsed.revealed ||
            (ct.x === parsed.pos.x && ct.y === parsed.pos.y && !parsed.claimed)) &&
          encounters.some((enc) => !enc.resolved && enc.pos.x === ct.x && enc.pos.y === ct.y)
        ) {
          return false;
        }
        if (secretChamberOwner[ctIdx] !== -1) {
          return false;
        }
        secretChamberOwner[ctIdx] = si;
      }
      seenSecretRoomIds.add(parsed.id);
      seenSecretCrackedWallPos.add(cwIdx);
      secretCrackedWallOwner[cwIdx] = si;
      checked.push(parsed);
    }

    const srCardinalDx: readonly number[] = [0, 1, 0, -1];
    const srCardinalDy: readonly number[] = [-1, 0, 1, 0];
    const srOctileDx: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1];
    const srOctileDy: readonly number[] = [-1, -1, 0, 1, 1, 1, 0, -1];
    for (let si = 0; si < checked.length; si += 1) {
      const secretEntry: ValidatedSecretRoomShape = checked[si]!;
      const cwIdx: number = secretEntry.crackedWallPos.y * width + secretEntry.crackedWallPos.x;
      if (secretChamberOwner[cwIdx] !== -1) {
        return false;
      }
      let hasMainReachableNeighbor = false;
      for (let d = 0; d < 8; d += 1) {
        const dx: number = srOctileDx[d] ?? 0;
        const dy: number = srOctileDy[d] ?? 0;
        const adjX: number = secretEntry.crackedWallPos.x + dx;
        const adjY: number = secretEntry.crackedWallPos.y + dy;
        if (adjX < 0 || adjX >= width || adjY < 0 || adjY >= height) {
          continue;
        }
        const nIdx: number = adjY * width + adjX;
        const adjChamberOwner = secretChamberOwner[nIdx] ?? -1;
        if (adjChamberOwner !== -1 && adjChamberOwner !== si) {
          return false;
        }
        if (
          (dx === 0 || dy === 0) &&
          adjChamberOwner === -1 &&
          (secretCrackedWallOwner[nIdx] ?? -1) === -1 &&
          reachable[nIdx] === 1
        ) {
          hasMainReachableNeighbor = true;
        }
      }
      if (!hasMainReachableNeighbor) {
        return false;
      }

      for (const secretTile of secretEntry.chamberTiles) {
        for (let d = 0; d < 8; d += 1) {
          const adjX: number = secretTile.x + (srOctileDx[d] ?? 0);
          const adjY: number = secretTile.y + (srOctileDy[d] ?? 0);
          if (adjX < 0 || adjX >= width || adjY < 0 || adjY >= height) {
            continue;
          }
          const nIdx: number = adjY * width + adjX;
          if (secretEntry.chamberIndices.has(nIdx) || nIdx === cwIdx) {
            continue;
          }
          if ((secretChamberOwner[nIdx] ?? -1) !== -1 || (secretCrackedWallOwner[nIdx] ?? -1) !== -1) {
            return false;
          }
          if (tiles[nIdx] !== 'wall') {
            return false;
          }
        }
      }
    }

    if (retainedTrapFreeReachable !== undefined) {
      for (let si = 0; si < checked.length; si += 1) {
        const secretEntry: ValidatedSecretRoomShape = checked[si]!;
        if (secretEntry.claimed) {
          continue;
        }
        if (secretEntry.revealed) {
          const posIdx: number = secretEntry.pos.y * width + secretEntry.pos.x;
          if (reachable[posIdx] === 1 && retainedTrapFreeReachable[posIdx] !== 1) {
            return false;
          }
        } else {
          let hasTrapFreeMainNeighbor = false;
          for (let d = 0; d < 4; d += 1) {
            const adjX: number = secretEntry.crackedWallPos.x + (srCardinalDx[d] ?? 0);
            const adjY: number = secretEntry.crackedWallPos.y + (srCardinalDy[d] ?? 0);
            if (adjX < 0 || adjX >= width || adjY < 0 || adjY >= height) {
              continue;
            }
            const nIdx: number = adjY * width + adjX;
            if (
              (secretChamberOwner[nIdx] ?? -1) === -1 &&
              (secretCrackedWallOwner[nIdx] ?? -1) === -1 &&
              reachable[nIdx] === 1 &&
              retainedTrapFreeReachable[nIdx] === 1
            ) {
              hasTrapFreeMainNeighbor = true;
              break;
            }
          }
          if (!hasTrapFreeMainNeighbor) {
            return false;
          }
        }
      }
    }

    validSecretRooms = checked;
  }

  const floorThemeMode = value['floorThemeMode'];
  if (floorThemeMode !== undefined && floorThemeMode !== true) {
    return false;
  }

  const dedupeFloorEncounters = value['dedupeFloorEncounters'];
  if (dedupeFloorEncounters !== undefined && dedupeFloorEncounters !== true) {
    return false;
  }

  const battleRewardMode = value['battleRewardMode'];
  if (battleRewardMode !== undefined && battleRewardMode !== true) {
    return false;
  }

  const relicSynergyMode = value['relicSynergyMode'];
  if (relicSynergyMode !== undefined && relicSynergyMode !== true) {
    return false;
  }

  const pendingBattleReward = value['pendingBattleReward'];
  let validatedPendingBattleReward:
    | {
        readonly encounterId: string;
        readonly source: 'elite' | 'boss';
        readonly relicIds: readonly string[];
      }
    | undefined;
  if (pendingBattleReward !== undefined) {
    if (
      battleRewardMode !== true ||
      phase !== 'explore' ||
      (stats['battlesWon'] as number) < 1 ||
      (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
      pendingSanctuaryId !== undefined ||
      pendingVaultId !== undefined ||
      pendingAltarId !== undefined ||
      pendingEliteTrialId !== undefined ||
      !isValidPendingBattleReward(
        pendingBattleReward,
        value['seed'] as number,
        value['floor'] as number,
        value['maxFloors'] as number,
        encounters,
        seenRelicIds,
        eliteTrialMode === true,
        validEliteTrials,
        effectiveRelicsById,
        effectiveRelicsList,
        lookups.knownBattleRewardRelicIds,
      )
    ) {
      return false;
    }
    validatedPendingBattleReward = pendingBattleReward;
  }

  const rawFloorTheme = value['floorTheme'];
  let validatedFloorTheme: FloorThemeRuntimeState | undefined;
  if (floorThemeMode === true) {
    if (
      !isValidFloorThemeRuntimeState(
        rawFloorTheme,
        value['floor'] as number,
        stats['stepsTaken'] as number,
        width,
        height,
        tiles,
        reachable,
        dungeonRooms,
      )
    ) {
      return false;
    }
    validatedFloorTheme = rawFloorTheme;

    if (
      validatedFloorTheme.ruleId === 'standard_lantern' &&
      validatedFloorTheme.courtyardHearths !== undefined
    ) {
      const hearthTileSet = new Set<number>();
      for (const h of validatedFloorTheme.courtyardHearths) {
        hearthTileSet.add(h.pos.y * width + h.pos.x);
      }
      if (hearthTileSet.has(stairsPos.y * width + stairsPos.x)) {
        return false;
      }
      if (shrines.some((sh) => hearthTileSet.has(sh.pos.y * width + sh.pos.x))) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => hearthTileSet.has(s.pos.y * width + s.pos.x))
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => hearthTileSet.has(v.pos.y * width + v.pos.x))
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => hearthTileSet.has(a.pos.y * width + a.pos.x))
      ) {
        return false;
      }
      if (
        validEliteTrials !== undefined &&
        validEliteTrials.some((t) => hearthTileSet.has(t.pos.y * width + t.pos.x))
      ) {
        return false;
      }
      if (
        validTraps !== undefined &&
        validTraps.some((t) => hearthTileSet.has(t.pos.y * width + t.pos.x))
      ) {
        return false;
      }
      if (
        validSecretRooms !== undefined &&
        validSecretRooms.some(
          (sr) =>
            hearthTileSet.has(sr.pos.y * width + sr.pos.x) ||
            hearthTileSet.has(sr.crackedWallPos.y * width + sr.crackedWallPos.x) ||
            sr.chamberTiles.some((ct) => hearthTileSet.has(ct.y * width + ct.x)),
        )
      ) {
        return false;
      }
    }

    if (
      validatedFloorTheme.ruleId === 'stele_mist' &&
      validatedFloorTheme.steleBraziers !== undefined
    ) {
      const brazierTileSet = new Set<number>();
      for (const b of validatedFloorTheme.steleBraziers) {
        brazierTileSet.add(b.pos.y * width + b.pos.x);
      }
      if (brazierTileSet.has(stairsPos.y * width + stairsPos.x)) {
        return false;
      }
      if (shrines.some((sh) => brazierTileSet.has(sh.pos.y * width + sh.pos.x))) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => brazierTileSet.has(s.pos.y * width + s.pos.x))
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => brazierTileSet.has(v.pos.y * width + v.pos.x))
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => brazierTileSet.has(a.pos.y * width + a.pos.x))
      ) {
        return false;
      }
      if (
        validEliteTrials !== undefined &&
        validEliteTrials.some((t) => brazierTileSet.has(t.pos.y * width + t.pos.x))
      ) {
        return false;
      }
      if (
        validTraps !== undefined &&
        validTraps.some((t) => brazierTileSet.has(t.pos.y * width + t.pos.x))
      ) {
        return false;
      }
      if (
        validSecretRooms !== undefined &&
        validSecretRooms.some(
          (sr) =>
            brazierTileSet.has(sr.pos.y * width + sr.pos.x) ||
            brazierTileSet.has(sr.crackedWallPos.y * width + sr.crackedWallPos.x) ||
            sr.chamberTiles.some((ct) => brazierTileSet.has(ct.y * width + ct.x)),
        )
      ) {
        return false;
      }
    }

    if (
      validatedFloorTheme.ruleId === 'corrode_tide' &&
      validatedFloorTheme.corrodeTide !== undefined
    ) {
      const floodedMask = validatedFloorTheme.corrodeTide.floodedMask;
      const floodBlockMask = new Uint8Array(width * height);
      let floodedCount = 0;
      for (let i = 0; i < floodedMask.length; i += 1) {
        if (floodedMask[i]) {
          floodBlockMask[i] = 1;
          floodedCount += 1;
        }
      }
      if (dungeonRooms.length >= 2 && floodedCount === 0) {
        return false;
      }
      if (shrines.some((sh) => floodBlockMask[sh.pos.y * width + sh.pos.x] === 1)) {
        return false;
      }
      if (
        validSanctuaries !== undefined &&
        validSanctuaries.some((s) => floodBlockMask[s.pos.y * width + s.pos.x] === 1)
      ) {
        return false;
      }
      if (
        validVaults !== undefined &&
        validVaults.some((v) => floodBlockMask[v.pos.y * width + v.pos.x] === 1)
      ) {
        return false;
      }
      if (
        validAltars !== undefined &&
        validAltars.some((a) => floodBlockMask[a.pos.y * width + a.pos.x] === 1)
      ) {
        return false;
      }
      if (
        validEliteTrials !== undefined &&
        validEliteTrials.some((t) => floodBlockMask[t.pos.y * width + t.pos.x] === 1)
      ) {
        return false;
      }
      if (
        validSecretRooms !== undefined &&
        validSecretRooms.some(
          (sr) =>
            floodBlockMask[sr.pos.y * width + sr.pos.x] === 1 ||
            floodBlockMask[sr.crackedWallPos.y * width + sr.crackedWallPos.x] === 1 ||
            sr.chamberTiles.some((ct) => floodBlockMask[ct.y * width + ct.x] === 1),
        )
      ) {
        return false;
      }
      let activeTrapCountForTide = 0;
      if (validTraps !== undefined) {
        for (const t of validTraps) {
          if (!t.triggered && !t.disarmed) {
            activeTrapCountForTide += 1;
            if (floodBlockMask[t.pos.y * width + t.pos.x] === 1) {
              return false;
            }
          }
        }
      }
      const verifyDryConnectivity = (
        blockMask: Uint8Array,
        dryMask: Uint8Array,
        ignoreClaimedSecrets = false,
      ): boolean => {
        if (shrines.some((sh) => {
          const idx = sh.pos.y * width + sh.pos.x;
          return reachable[idx] === 1 && dryMask[idx] !== 1;
        })) {
          return false;
        }
        if (
          validSanctuaries !== undefined &&
          validSanctuaries.some((s) => {
            const idx = s.pos.y * width + s.pos.x;
            return reachable[idx] === 1 && dryMask[idx] !== 1;
          })
        ) {
          return false;
        }
        if (
          validVaults !== undefined &&
          validVaults.some((v) => {
            const idx = v.pos.y * width + v.pos.x;
            return reachable[idx] === 1 && dryMask[idx] !== 1;
          })
        ) {
          return false;
        }
        if (
          validAltars !== undefined &&
          validAltars.some((a) => {
            const idx = a.pos.y * width + a.pos.x;
            return reachable[idx] === 1 && dryMask[idx] !== 1;
          })
        ) {
          return false;
        }
        if (
          validEliteTrials !== undefined &&
          validEliteTrials.some((t) => {
            const idx = t.pos.y * width + t.pos.x;
            return reachable[idx] === 1 && dryMask[idx] !== 1;
          })
        ) {
          return false;
        }
        if (
          validSecretRooms !== undefined &&
          validSecretRooms.some((sr) => {
            if (ignoreClaimedSecrets && sr.claimed) {
              return false;
            }
            if (sr.revealed) {
              const idx = sr.pos.y * width + sr.pos.x;
              return reachable[idx] === 1 && dryMask[idx] !== 1;
            }
            const cwX = sr.crackedWallPos.x;
            const cwY = sr.crackedWallPos.y;
            let hasDryMainNeighbor = false;
            for (let d = 0; d < 4; d += 1) {
              const adjX = cwX + (d === 1 ? 1 : d === 3 ? -1 : 0);
              const adjY = cwY + (d === 0 ? -1 : d === 2 ? 1 : 0);
              if (adjX < 0 || adjX >= width || adjY < 0 || adjY >= height) {
                continue;
              }
              const nIdx = adjY * width + adjX;
              if (
                !validSecretRooms.some(
                  (other) =>
                    other.chamberIndices.has(nIdx) ||
                    other.crackedWallPos.y * width + other.crackedWallPos.x === nIdx,
                ) &&
                reachable[nIdx] === 1 &&
                dryMask[nIdx] === 1
              ) {
                hasDryMainNeighbor = true;
                break;
              }
            }
            return !hasDryMainNeighbor;
          })
        ) {
          return false;
        }
        if (
          encounters.some((enc) => {
            if (enc.tier !== 'boss' || enc.resolved) {
              return false;
            }
            const idx = enc.pos.y * width + enc.pos.x;
            if (reachable[idx] !== 1 || dryMask[idx] === 1) {
              return false;
            }
            if (enc.aiState === 'chasing' && blockMask[idx] === 1) {
              const ex = enc.pos.x;
              const ey = enc.pos.y;
              const hasDryNeighbor =
                (ey > 0 && dryMask[(ey - 1) * width + ex] === 1) ||
                (ey + 1 < height && dryMask[(ey + 1) * width + ex] === 1) ||
                (ex > 0 && dryMask[ey * width + (ex - 1)] === 1) ||
                (ex + 1 < width && dryMask[ey * width + (ex + 1)] === 1);
              if (hasDryNeighbor) {
                return false;
              }
            }
            return true;
          })
        ) {
          return false;
        }
        for (const room of dungeonRooms) {
          const cx = room.center.x;
          const cy = room.center.y;
          const cIdx = cy * width + cx;
          if (
            cx >= 0 &&
            cy >= 0 &&
            cx < width &&
            cy < height &&
            tiles[cIdx] !== 'wall' &&
            blockMask[cIdx] === 0 &&
            reachable[cIdx] === 1 &&
            dryMask[cIdx] === 1
          ) {
            continue;
          }
          const x0 = Math.max(0, room.x);
          const y0 = Math.max(0, room.y);
          const x1 = Math.min(width, room.x + room.width);
          const y1 = Math.min(height, room.y + room.height);
          let hasReachableWalkable = false;
          let hasDryWalkable = false;
          for (let ry = y0; ry < y1; ry += 1) {
            const tideRowOffset: number = ry * width;
            for (let rx = x0; rx < x1; rx += 1) {
              const rIdx: number = tideRowOffset + rx;
              if (tiles[rIdx] !== 'wall' && reachable[rIdx] === 1) {
                hasReachableWalkable = true;
                if (dryMask[rIdx] === 1) {
                  hasDryWalkable = true;
                  break;
                }
              }
            }
            if (hasDryWalkable) {
              break;
            }
          }
          if (hasReachableWalkable && !hasDryWalkable) {
            return false;
          }
        }
        return true;
      };

      const dryReachable = computeReachableTileMask(
        tiles as readonly string[],
        width,
        height,
        stairsPos,
        floodBlockMask,
      );
      if (!verifyDryConnectivity(floodBlockMask, dryReachable)) {
        return false;
      }
      if (activeTrapCountForTide > 0 && validTraps !== undefined) {
        const dryTrapBlockMask = new Uint8Array(floodBlockMask);
        for (const t of validTraps) {
          if (!t.triggered && !t.disarmed) {
            dryTrapBlockMask[t.pos.y * width + t.pos.x] = 1;
          }
        }
        const dryTrapReachable = computeReachableTileMask(
          tiles as readonly string[],
          width,
          height,
          stairsPos,
          dryTrapBlockMask,
        );
        if (!verifyDryConnectivity(dryTrapBlockMask, dryTrapReachable, true)) {
          return false;
        }
      }
    }
  } else if (rawFloorTheme !== undefined) {
    return false;
  }

  let altarEventCount = 0;
  let eliteTrialEventCount = 0;
  let secretRoomRevealedCount = 0;
  let secretRoomClaimedCount = 0;
  let trapTriggeredCount = 0;
  let corrodeTideSurgeCount = 0;
  let steleBrazierIgnitedCount = 0;
  let courtyardHearthKindledCount = 0;
  let battleRewardEventCount = 0;
  let bossDefeatedCount = 0;
  let encountersDispersedCount = 0;
  let pactAttemptedCount = 0;
  let pactResolvedCount = 0;
  let lastPactAttemptedEv: Record<string, unknown> | undefined;
  let lastPactAttemptedIdx = -1;
  let turnHazardDamage = 0;
  const runFloor = value['floor'] as number;
  const floorBossSpecs = getRegisteredBossSpecsForFloor(runFloor);
  const floorBossUltimateIds = new Set<string>();
  for (const floorSpec of floorBossSpecs) {
    for (const phaseCharge of Object.values(floorSpec.phaseCharges)) {
      if (phaseCharge !== undefined) {
        floorBossUltimateIds.add(phaseCharge.ultimateId);
      }
    }
  }
  const defeatedBossByUid = new Map<
    string,
    { readonly archetypeId: BossArchetypeId; readonly finalPhase: number }
  >();
  const rawLastEvents = value['lastEvents'] as readonly Record<string, unknown>[];
  let sameTurnAmbushRewardTriggerIdx = -1;
  let sameTurnAmbushEnterBattleIdx = -1;
  let sameTurnAmbushExitBattleIdx = -1;
  let sameTurnAmbushRewardOfferedIdx = -1;
  for (let evIdx = 0; evIdx < rawLastEvents.length; evIdx += 1) {
    const ev = rawLastEvents[evIdx]!;
    if (
      ev['type'] === 'action_ignored' &&
      ev['reason'] === 'cannot_flee_encounter' &&
      (ev['inputType'] !== 'flee' ||
        phase !== 'battle' ||
        !isPlainRecord(battle) ||
        battle['allowEvade'] !== false ||
        battle['isBoss'] !== false ||
        validatedBattleEliteTrial !== undefined)
    ) {
      return false;
    }
    if (
      ev['type'] === 'action_ignored' &&
      ev['reason'] === 'cannot_flee_elite_trial' &&
      (ev['inputType'] !== 'flee' ||
        phase !== 'battle' ||
        !isPlainRecord(battle) ||
        battle['isBoss'] !== false ||
        validatedBattleEliteTrial === undefined ||
        value['eliteTrialMode'] !== true)
    ) {
      return false;
    }
    if (
      ev['type'] === 'boss_defeated' &&
      typeof ev['bossUid'] === 'string' &&
      typeof ev['archetypeId'] === 'string' &&
      VALID_BOSS_ARCHETYPE_IDS.has(ev['archetypeId']) &&
      typeof ev['finalPhase'] === 'number'
    ) {
      defeatedBossByUid.set(ev['bossUid'], {
        archetypeId: ev['archetypeId'] as BossArchetypeId,
        finalPhase: ev['finalPhase'],
      });
    }
    if (validatedPendingBattleReward !== undefined) {
      if (
        sameTurnAmbushRewardTriggerIdx === -1 &&
        ev['type'] === 'encounter_triggered' &&
        ev['encounterId'] === validatedPendingBattleReward.encounterId &&
        ev['tier'] === validatedPendingBattleReward.source &&
        ev['initiatedBy'] === 'enemy'
      ) {
        sameTurnAmbushRewardTriggerIdx = evIdx;
      } else if (
        sameTurnAmbushRewardTriggerIdx !== -1 &&
        sameTurnAmbushEnterBattleIdx === -1 &&
        ev['type'] === 'phase_changed' &&
        ev['from'] === 'explore' &&
        ev['to'] === 'battle'
      ) {
        sameTurnAmbushEnterBattleIdx = evIdx;
      } else if (
        sameTurnAmbushEnterBattleIdx !== -1 &&
        sameTurnAmbushExitBattleIdx === -1 &&
        ev['type'] === 'phase_changed' &&
        ev['from'] === 'battle' &&
        ev['to'] === 'explore'
      ) {
        sameTurnAmbushExitBattleIdx = evIdx;
      } else if (
        sameTurnAmbushExitBattleIdx !== -1 &&
        sameTurnAmbushRewardOfferedIdx === -1 &&
        ev['type'] === 'battle_reward_offered' &&
        ev['encounterId'] === validatedPendingBattleReward.encounterId &&
        ev['source'] === validatedPendingBattleReward.source
      ) {
        sameTurnAmbushRewardOfferedIdx = evIdx;
      }
    }
  }
  const activeBossSpec =
    validatedBossState !== undefined
      ? getRegisteredBossSaveSpec(validatedBossState.archetypeId)
      : undefined;
  if (
    phase === 'battle' &&
    isPlainRecord(battle) &&
    validatedBossState !== undefined &&
    activeBossSpec !== undefined
  ) {
    const activeBossEnemy = findBossEnemyForSave(
      validatedBattleEnemies,
      validatedBossState.bossUid,
    );
    const battleTurnNow = battle['turn'] as number;
    const singleBossEv = rawLastEvents.length === 1 ? rawLastEvents[0] : undefined;
    const isNonAdvancingBossEv =
      singleBossEv !== undefined &&
      ((singleBossEv['type'] === 'fled' &&
        singleBossEv['succeeded'] === false &&
        singleBossEv['hostilityDelta'] === 0) ||
        singleBossEv['type'] === 'action_ignored');
    if (battleTurnNow === 1 && validatedBossState.phase > 1) {
      const t1Phase = validatedBossState.phase;
      const validatedMembersT1 = members as readonly ValidatedCreatureShape[];
      const faintedPartyCountT1 = validatedMembersT1.filter((m) => m.hp === 0).length;
      const isPositiveT1BossDamageEv = (ev: Record<string, unknown>): boolean =>
        (ev['type'] === 'attack_resolved' || ev['type'] === 'status_damage') &&
        ev['targetUid'] === validatedBossState.bossUid &&
        typeof ev['damage'] === 'number' &&
        ev['damage'] > 0;
      const p1ToP2Idx = rawLastEvents.findIndex(
        (ev) =>
          ev['type'] === 'boss_phase_changed' &&
          ev['bossUid'] === validatedBossState.bossUid &&
          ev['archetypeId'] === validatedBossState.archetypeId &&
          ev['fromPhase'] === 1 &&
          ev['toPhase'] === 2,
      );
      let p2ToP3Idx = -1;
      if (t1Phase === 3 && p1ToP2Idx >= 0) {
        const relIdx = rawLastEvents
          .slice(p1ToP2Idx + 1)
          .findIndex(
            (ev) =>
              ev['type'] === 'boss_phase_changed' &&
              ev['bossUid'] === validatedBossState.bossUid &&
              ev['archetypeId'] === validatedBossState.archetypeId &&
              ev['fromPhase'] === 2 &&
              ev['toPhase'] === 3,
          );
        if (relIdx >= 0) {
          p2ToP3Idx = p1ToP2Idx + 1 + relIdx;
        }
      }
      const hasT1PhaseChangeEv =
        t1Phase === 3 ? p1ToP2Idx >= 0 && p2ToP3Idx > p1ToP2Idx : p1ToP2Idx >= 0;
      const expectedT1Tr = activeBossSpec.phaseTransitions?.[t1Phase as 2 | 3];
      const hasT1BossDamageEv =
        p1ToP2Idx >= 0 && rawLastEvents.slice(0, p1ToP2Idx).some(isPositiveT1BossDamageEv);
      const hasPlayerFaintBeforeP2 =
        p1ToP2Idx >= 0 &&
        rawLastEvents
          .slice(0, p1ToP2Idx)
          .some((ev) => ev['type'] === 'unit_fainted' && ev['side'] === 'player');
      const betweenP2AndP3 =
        t1Phase === 3 && p1ToP2Idx >= 0 && p2ToP3Idx > p1ToP2Idx
          ? rawLastEvents.slice(p1ToP2Idx + 1, p2ToP3Idx)
          : [];
      const p2SwitchRelIdx = betweenP2AndP3.findIndex((ev) => ev['type'] === 'active_switched');
      const hasP2ToP3CausalityEv =
        t1Phase !== 3 ||
        (hasPlayerFaintBeforeP2 &&
          p2SwitchRelIdx >= 0 &&
          betweenP2AndP3.slice(p2SwitchRelIdx + 1).some(isPositiveT1BossDamageEv));
      const p1El = activeBossSpec.phaseElements?.[1];
      const p2El = activeBossSpec.phaseElements?.[2];
      const p3El = activeBossSpec.phaseElements?.[3];
      const needsP2Shift = p1El !== undefined && p2El !== undefined && p1El !== p2El;
      const hasP2ShiftEv =
        !needsP2Shift ||
        (t1Phase === 3
          ? p2SwitchRelIdx >= 0 &&
            betweenP2AndP3
              .slice(0, p2SwitchRelIdx)
              .some(
                (ev) =>
                  ev['type'] === 'boss_element_shifted' &&
                  ev['bossUid'] === validatedBossState.bossUid &&
                  ev['phase'] === 2,
              )
          : p1ToP2Idx >= 0 &&
            rawLastEvents
              .slice(p1ToP2Idx + 1)
              .some(
                (ev) =>
                  ev['type'] === 'boss_element_shifted' &&
                  ev['bossUid'] === validatedBossState.bossUid &&
                  ev['phase'] === 2,
              ));
      const needsP3Shift =
        t1Phase === 3 && p2El !== undefined && p3El !== undefined && p2El !== p3El;
      const hasP3ShiftEv =
        !needsP3Shift ||
        (p2ToP3Idx >= 0 &&
          rawLastEvents
            .slice(p2ToP3Idx + 1)
            .some(
              (ev) =>
                ev['type'] === 'boss_element_shifted' &&
                ev['bossUid'] === validatedBossState.bossUid &&
                ev['phase'] === 3,
            ));
      const nonSummonLivingCount = (validatedBattleEnemies ?? []).filter(
        (e) => !e.uid.startsWith('enemy_summon_') && e.hp > 0,
      ).length;
      const needsP2SummonEv =
        (activeBossSpec.maxSummonsByPhase[2] ?? 0) >= 1 && nonSummonLivingCount < 3;
      let hasValidP2SummonEv = !needsP2SummonEv;
      if (needsP2SummonEv && p1ToP2Idx >= 0) {
        const summonSearchEnd =
          t1Phase === 3
            ? p2SwitchRelIdx >= 0
              ? p1ToP2Idx + 1 + p2SwitchRelIdx
              : p1ToP2Idx + 1
            : rawLastEvents.length;
        const summonRelIdx = rawLastEvents
          .slice(p1ToP2Idx + 1, summonSearchEnd)
          .findIndex(
            (ev) =>
              ev['type'] === 'boss_summoned' &&
              ev['bossUid'] === validatedBossState.bossUid &&
              typeof ev['summonedUid'] === 'string',
          );
        if (summonRelIdx >= 0) {
          const summonEvIdx = p1ToP2Idx + 1 + summonRelIdx;
          const summonedUid = rawLastEvents[summonEvIdx]!['summonedUid'] as string;
          const summonedEnemy = validatedBattleEnemies?.find((e) => e.uid === summonedUid);
          if (summonedEnemy !== undefined) {
            if (summonedEnemy.hp > 0) {
              hasValidP2SummonEv = true;
            } else {
              hasValidP2SummonEv = rawLastEvents
                .slice(summonEvIdx + 1)
                .some(
                  (ev) =>
                    ev['type'] === 'unit_fainted' &&
                    ev['side'] === 'enemy' &&
                    ev['uid'] === summonedUid,
                );
            }
          }
        }
      }
      const enemiesForT1EnterCheck = buildEnemiesWithBossEarlySkillsForEnter(
        validatedBattleEnemies ?? [],
        validatedBossState.bossUid,
        activeBossSpec,
        effectiveSpeciesById,
      );
      const enemyCanDamageDuringT1Enter =
        activeBossEnemy !== undefined &&
        anyBossEncounterEnemyCanDamagePartyDuringEnter(
          validatedBattleEnemies ?? [],
          validatedBossState.bossUid,
          activeBossSpec,
          activeBossEnemy.speciesId,
          effectiveSpeciesById,
          effectiveSkillsById,
        );
      const enemyCanAoeDamageDuringT1Enter =
        activeBossEnemy !== undefined &&
        anyBossEncounterEnemyCanDamagePartyDuringEnter(
          validatedBattleEnemies ?? [],
          validatedBossState.bossUid,
          activeBossSpec,
          activeBossEnemy.speciesId,
          effectiveSpeciesById,
          effectiveSkillsById,
          true,
        );
      const finalPhaseChangeIdx = t1Phase === 3 ? p2ToP3Idx : p1ToP2Idx;
      const preFinalPhaseEvents =
        !isNonAdvancingBossEv && finalPhaseChangeIdx >= 0
          ? rawLastEvents.slice(0, finalPhaseChangeIdx)
          : [];
      const postFinalPhaseEvents =
        !isNonAdvancingBossEv && finalPhaseChangeIdx >= 0
          ? rawLastEvents.slice(finalPhaseChangeIdx + 1)
          : [];
      const memberIdxByUidT1 = new Map<string, number>();
      for (let i = 0; i < validatedMembersT1.length; i += 1) {
        memberIdxByUidT1.set(validatedMembersT1[i]!.uid, i);
      }
      const faintedBeforeFinalPhaseUids = new Set<string>();
      const priorPromotedIndices = new Set<number>();
      const usedSwitchFromIndices = new Set<number>();
      let lastPrePhaseSwitchToIdx = -1;
      let invalidPostPhaseSwitchOrder = false;
      for (const ev of preFinalPhaseEvents) {
        if (
          ev['type'] === 'unit_fainted' &&
          ev['side'] === 'player' &&
          typeof ev['uid'] === 'string'
        ) {
          const faintedIdx = memberIdxByUidT1.get(ev['uid']);
          if (faintedIdx === undefined || validatedMembersT1[faintedIdx]!.hp !== 0) {
            invalidPostPhaseSwitchOrder = true;
          } else {
            faintedBeforeFinalPhaseUids.add(ev['uid']);
          }
        } else if (
          ev['type'] === 'active_switched' &&
          typeof ev['fromIndex'] === 'number' &&
          Number.isInteger(ev['fromIndex']) &&
          typeof ev['toIndex'] === 'number' &&
          Number.isInteger(ev['toIndex'])
        ) {
          usedSwitchFromIndices.add(ev['fromIndex']);
          priorPromotedIndices.add(ev['toIndex']);
          lastPrePhaseSwitchToIdx = ev['toIndex'];
        }
      }
      const faintedSoFarUids = new Set<string>(faintedBeforeFinalPhaseUids);
      const postPhaseEnteredIndices = new Set<number>();
      let lastPostPhaseSwitchToIdx = -1;
      let postFinalPhaseBlockedSum = 0;
      let hadPostFinalPhaseShieldBreak = false;
      for (const ev of postFinalPhaseEvents) {
        if (
          ev['type'] === 'unit_fainted' &&
          ev['side'] === 'player' &&
          typeof ev['uid'] === 'string'
        ) {
          const faintedIdx = memberIdxByUidT1.get(ev['uid']);
          if (faintedIdx === undefined || validatedMembersT1[faintedIdx]!.hp !== 0) {
            invalidPostPhaseSwitchOrder = true;
          } else {
            faintedSoFarUids.add(ev['uid']);
          }
        } else if (ev['type'] === 'active_switched') {
          const fromIdx = ev['fromIndex'];
          const toIdx = ev['toIndex'];
          const fromMem =
            typeof fromIdx === 'number' && Number.isInteger(fromIdx)
              ? validatedMembersT1[fromIdx]
              : undefined;
          const toMem =
            typeof toIdx === 'number' && Number.isInteger(toIdx)
              ? validatedMembersT1[toIdx]
              : undefined;
          const expectedPrevActiveIdx =
            lastPostPhaseSwitchToIdx !== -1 ? lastPostPhaseSwitchToIdx : lastPrePhaseSwitchToIdx;
          if (
            fromMem === undefined ||
            toMem === undefined ||
            fromMem.hp !== 0 ||
            !faintedSoFarUids.has(fromMem.uid) ||
            faintedSoFarUids.has(toMem.uid) ||
            usedSwitchFromIndices.has(fromIdx as number) ||
            (expectedPrevActiveIdx !== -1 && fromIdx !== expectedPrevActiveIdx) ||
            postPhaseEnteredIndices.has(toIdx as number) ||
            priorPromotedIndices.has(toIdx as number)
          ) {
            invalidPostPhaseSwitchOrder = true;
          } else {
            usedSwitchFromIndices.add(fromIdx as number);
            postPhaseEnteredIndices.add(toIdx as number);
            lastPostPhaseSwitchToIdx = toIdx as number;
          }
        } else if (
          ev['type'] === 'attack_resolved' &&
          ev['targetUid'] === validatedBossState.bossUid &&
          typeof ev['blockedByShield'] === 'number' &&
          Number.isFinite(ev['blockedByShield']) &&
          ev['blockedByShield'] > 0 &&
          typeof ev['actorUid'] === 'string' &&
          typeof ev['skillId'] === 'string'
        ) {
          const actorIdx = memberIdxByUidT1.get(ev['actorUid']);
          const actorMem = actorIdx !== undefined ? validatedMembersT1[actorIdx] : undefined;
          const skillDef = effectiveSkillsById.get(ev['skillId']);
          if (
            actorIdx !== undefined &&
            actorMem !== undefined &&
            !faintedSoFarUids.has(actorMem.uid) &&
            actorMem.skillIds.includes(ev['skillId']) &&
            skillHasPassiveShieldBlockedDamage(skillDef)
          ) {
            const enteredPostPhase = postPhaseEnteredIndices.has(actorIdx);
            const triggerAllowed =
              skillDef!.trigger === 'on_enter'
                ? enteredPostPhase
                : skillDef!.trigger === 'on_hit'
                  ? enemyCanDamageDuringT1Enter &&
                    (enteredPostPhase || enemyCanAoeDamageDuringT1Enter)
                  : enteredPostPhase || enemyCanAoeDamageDuringT1Enter;
            if (triggerAllowed) {
              postFinalPhaseBlockedSum += Math.floor(ev['blockedByShield']);
            }
          }
        } else if (
          ev['type'] === 'shield_broken' &&
          ev['targetUid'] === validatedBossState.bossUid
        ) {
          hadPostFinalPhaseShieldBreak = true;
        }
      }
      if (postPhaseEnteredIndices.size > 0 && lastPostPhaseSwitchToIdx !== activeIndex) {
        invalidPostPhaseSwitchOrder = true;
      }
      const hadPlayerFaintBeforeFinalPhase = faintedBeforeFinalPhaseUids.size > 0;
      const canHavePostFinalPhaseAttack =
        faintedPartyCountT1 >= (t1Phase === 3 ? 2 : 1) &&
        (stats['creaturesLost'] as number) >= (t1Phase === 3 ? 2 : 1) &&
        (stats['damageTaken'] as number) > 0 &&
        enemyCanDamageDuringT1Enter;
      const bossShieldBrokenT1 =
        battle['enemyShieldBroken'] === true &&
        (battle['brokenEnemyUids'] === undefined ||
          (Array.isArray(battle['brokenEnemyUids']) &&
            battle['brokenEnemyUids'].includes(validatedBossState.bossUid)));
      const reactiveRepeatCountT1 = Math.max(1, (validatedBattleEnemies ?? []).length);

      let postPhaseCanBreakShield = false;
      let postPhaseHasNonPierceDmg = false;
      let postPhaseHasUnboundedStrip = false;
      let postPhaseMaxFixedStrip = 0;

      if (!isNonAdvancingBossEv) {
        for (let i = 0; i < validatedMembersT1.length; i += 1) {
          const member = validatedMembersT1[i]!;
          const enteredPostPhase = postPhaseEnteredIndices.has(i);
          const allowOnEnter = enteredPostPhase;
          const allowOnHit =
            enemyCanDamageDuringT1Enter &&
            (enteredPostPhase ||
              (enemyCanAoeDamageDuringT1Enter && !faintedBeforeFinalPhaseUids.has(member.uid)));
          if (!allowOnEnter && !allowOnHit) continue;
          const profile = computeMemberPostPhaseShieldProfile(
            member,
            effectiveSkillsById,
            reactiveRepeatCountT1,
            allowOnEnter,
            allowOnHit,
          );
          if (profile.canBreakShield) postPhaseCanBreakShield = true;
          if (profile.hasNonPierceDamage) postPhaseHasNonPierceDmg = true;
          if (profile.hasUnboundedStrip) postPhaseHasUnboundedStrip = true;
          postPhaseMaxFixedStrip += profile.maxFixedStrip;
        }
      } else {
        const activeMem = validatedMembersT1[activeIndex];
        if (activeMem !== undefined) {
          const activeProf = computeMemberPostPhaseShieldProfile(
            activeMem,
            effectiveSkillsById,
            reactiveRepeatCountT1,
            true,
            enemyCanDamageDuringT1Enter,
          );
          if (activeProf.canBreakShield) postPhaseCanBreakShield = true;
          if (activeProf.hasNonPierceDamage) postPhaseHasNonPierceDmg = true;
          if (activeProf.hasUnboundedStrip) postPhaseHasUnboundedStrip = true;
          postPhaseMaxFixedStrip += activeProf.maxFixedStrip;
        }
        if (t1Phase === 2) {
          if (faintedPartyCountT1 === 1) {
            if (enemyCanAoeDamageDuringT1Enter) {
              for (let i = 0; i < validatedMembersT1.length; i += 1) {
                if (i === activeIndex) continue;
                const benchMem = validatedMembersT1[i]!;
                if (benchMem.hp <= 0) continue;
                const benchProf = computeMemberPostPhaseShieldProfile(
                  benchMem,
                  effectiveSkillsById,
                  reactiveRepeatCountT1,
                  false,
                  true,
                );
                if (benchProf.canBreakShield) postPhaseCanBreakShield = true;
                if (benchProf.hasNonPierceDamage) postPhaseHasNonPierceDmg = true;
                if (benchProf.hasUnboundedStrip) postPhaseHasUnboundedStrip = true;
                postPhaseMaxFixedStrip += benchProf.maxFixedStrip;
              }
            }
          } else if (faintedPartyCountT1 >= 2) {
            // At least one fainted member died before P2; at most one other dead member could have entered post-P2.
            let bestExtraDeadStrip = 0;
            for (let i = 0; i < validatedMembersT1.length; i += 1) {
              if (i === activeIndex) continue;
              const deadMem = validatedMembersT1[i]!;
              if (deadMem.hp > 0) continue;
              const deadProf = computeMemberPostPhaseShieldProfile(
                deadMem,
                effectiveSkillsById,
                reactiveRepeatCountT1,
                true,
                enemyCanDamageDuringT1Enter,
              );
              if (deadProf.canBreakShield) postPhaseCanBreakShield = true;
              if (deadProf.hasNonPierceDamage) postPhaseHasNonPierceDmg = true;
              if (deadProf.hasUnboundedStrip) postPhaseHasUnboundedStrip = true;
              if (deadProf.maxFixedStrip > bestExtraDeadStrip) {
                bestExtraDeadStrip = deadProf.maxFixedStrip;
              }
            }
            postPhaseMaxFixedStrip += bestExtraDeadStrip;
          }
        }
      }

      const maxJustifiedPostPhaseShieldLoss =
        postFinalPhaseBlockedSum +
        (postPhaseHasUnboundedStrip
          ? (expectedT1Tr?.shieldGain ?? 0)
          : postPhaseMaxFixedStrip);
      const minNonAdvancingRemainingShield =
        expectedT1Tr !== undefined && !postPhaseHasNonPierceDmg && !postPhaseHasUnboundedStrip
          ? Math.max(0, expectedT1Tr.shieldGain - postPhaseMaxFixedStrip)
          : 0;
      const invalidTurn1PhaseShield =
        expectedT1Tr !== undefined &&
        expectedT1Tr.shieldGain > 0 &&
        activeBossEnemy !== undefined &&
        activeBossEnemy.shield < expectedT1Tr.shieldGain &&
        (!canHavePostFinalPhaseAttack ||
          !postPhaseCanBreakShield ||
          (activeBossEnemy.shield === 0 && !bossShieldBrokenT1) ||
          (isNonAdvancingBossEv
            ? activeBossEnemy.shield < minNonAdvancingRemainingShield
            : !hadPlayerFaintBeforeFinalPhase ||
              invalidPostPhaseSwitchOrder ||
              postPhaseEnteredIndices.size === 0 ||
              (activeBossEnemy.shield === 0 &&
                (!hadPostFinalPhaseShieldBreak ||
                  maxJustifiedPostPhaseShieldLoss < expectedT1Tr.shieldGain)) ||
              activeBossEnemy.shield < expectedT1Tr.shieldGain - maxJustifiedPostPhaseShieldLoss));
      const p3ThresholdBpT1 = activeBossSpec.phaseThresholdsBp[1];
      const p3ThresholdHpT1 =
        activeBossEnemy !== undefined &&
        p3ThresholdBpT1 !== undefined &&
        activeBossEnemy.maxHp > 1
          ? Math.max(1, Math.floor((activeBossEnemy.maxHp * p3ThresholdBpT1) / 10000))
          : null;
      const bossHasPassiveHpCostRecoilT1 = (() => {
        if (activeBossEnemy === undefined) return false;
        const skillPool = new Set<string>(activeBossEnemy.skillIds);
        const bossSp = effectiveSpeciesById.get(activeBossEnemy.speciesId);
        if (bossSp !== undefined) {
          for (const sid of bossSp.skillIds) skillPool.add(sid);
        }
        for (const sid of activeBossSpec.phaseTransitions?.[2]?.phaseSkillIds ?? []) {
          skillPool.add(sid);
        }
        for (const sid of skillPool) {
          const sk = effectiveSkillsById.get(sid);
          if (
            sk !== undefined &&
            (sk.trigger === 'on_enter' || sk.trigger === 'on_hit' || sk.trigger === 'on_break') &&
            sk.cost.type === 'hp_pct' &&
            sk.cost.amount > 0
          ) {
            return true;
          }
        }
        return false;
      })();
      const invalidTurn1Phase3Prereqs =
        t1Phase === 3 &&
        (activeBossSpec.maxPhases < 3 ||
          validatedMembersT1.length < 2 ||
          faintedPartyCountT1 < 1 ||
          (stats['creaturesLost'] as number) < 1 ||
          (stats['damageTaken'] as number) <= 0 ||
          !enemyCanDamageDuringT1Enter ||
          (p3ThresholdHpT1 !== null &&
            !bossHasPassiveHpCostRecoilT1 &&
            activeBossEnemy !== undefined &&
            (stats['damageDealt'] as number) < Math.max(1, activeBossEnemy.maxHp - p3ThresholdHpT1)));
      if (
        (t1Phase !== 2 && t1Phase !== 3) ||
        invalidTurn1Phase3Prereqs ||
        !partyCanDamageOnEnter(
          validatedMembersT1,
          enemiesForT1EnterCheck,
          effectiveSkillsById,
        ) ||
        (stats['damageDealt'] as number) <= 0 ||
        activeBossEnemy === undefined ||
        invalidTurn1PhaseShield ||
        (!isNonAdvancingBossEv &&
          (!hasT1PhaseChangeEv ||
            !hasT1BossDamageEv ||
            !hasP2ToP3CausalityEv ||
            !hasP2ShiftEv ||
            !hasP3ShiftEv ||
            !hasValidP2SummonEv))
      ) {
        return false;
      }
    }
    if (battleTurnNow === 2 && validatedBossState.bossPacted === true) {
      if (
        activeBossEnemy === undefined ||
        (battle['pactAttempts'] as number) !== 1 ||
        (battle['enemyEnrageStacks'] as number) !== 0
      ) {
        return false;
      }
      if (!isNonAdvancingBossEv) {
        const hasBossPactedEventPair = rawLastEvents.some((ev, evIdx) => {
          if (
            ev['type'] !== 'pact_attempted' ||
            ev['targetUid'] !== validatedBossState.bossUid ||
            ev['speciesId'] !== activeBossEnemy.speciesId
          ) {
            return false;
          }
          const nextEv = rawLastEvents[evIdx + 1];
          return (
            nextEv !== undefined &&
            nextEv['type'] === 'pact_resolved' &&
            nextEv['speciesId'] === activeBossEnemy.speciesId &&
            nextEv['chanceBp'] === ev['chanceBp'] &&
            nextEv['succeeded'] === true &&
            nextEv['enraged'] === false
          );
        });
        if (!hasBossPactedEventPair) {
          return false;
        }
      }
    }
    if (battleTurnNow === 2 && validatedBossState.phase === 3) {
      const p2ThresholdBp = activeBossSpec.phaseThresholdsBp[0];
      const p2ThresholdHp =
        activeBossEnemy !== undefined && p2ThresholdBp !== undefined && activeBossEnemy.maxHp > 1
          ? Math.max(
              1,
              Math.floor((Math.min(1_000_000, activeBossEnemy.maxHp) * p2ThresholdBp) / 10000),
            )
          : null;
      const p3ThresholdBp = activeBossSpec.phaseThresholdsBp[1];
      const p3ThresholdHp =
        activeBossEnemy !== undefined && p3ThresholdBp !== undefined && activeBossEnemy.maxHp > 1
          ? Math.max(
              1,
              Math.floor((Math.min(1_000_000, activeBossEnemy.maxHp) * p3ThresholdBp) / 10000),
            )
          : null;
      const bossSpeciesForP2 =
        activeBossEnemy !== undefined
          ? effectiveSpeciesById.get(activeBossEnemy.speciesId)
          : undefined;
      // Resolve P1 -> P2 -> P3 phaseSkillIds cumulatively (mechanics.ts:699-704 & storage.ts:2222-2229).
      const bossP1SkillIds =
        Array.isArray(bossSpeciesForP2?.skillIds) && bossSpeciesForP2.skillIds.length > 0
          ? bossSpeciesForP2.skillIds
          : [];
      const rawP2Ids = activeBossSpec.phaseTransitions?.[2]?.phaseSkillIds;
      const bossP2SkillIds =
        Array.isArray(rawP2Ids) && rawP2Ids.length > 0 ? rawP2Ids : bossP1SkillIds;
      const rawP3Ids = activeBossSpec.phaseTransitions?.[3]?.phaseSkillIds;
      const bossP3SkillIds =
        Array.isArray(rawP3Ids) && rawP3Ids.length > 0 ? rawP3Ids : bossP2SkillIds;
      const p2ToP3Gap =
        p2ThresholdHp !== null && p3ThresholdHp !== null
          ? Math.max(0, p2ThresholdHp - p3ThresholdHp)
          : 0;
      const validatedMembersForP3 = members as readonly ValidatedCreatureShape[];
      const validatedRelicsForP3 = relics as readonly {
        readonly id: string;
        readonly active: boolean;
      }[];
      const p2ShieldGain = activeBossSpec.phaseTransitions?.[2]?.shieldGain ?? 0;
      const bossShieldWasBroken =
        battle['enemyShieldBroken'] === true &&
        (battle['brokenEnemyUids'] === undefined ||
          (Array.isArray(battle['brokenEnemyUids']) &&
            battle['brokenEnemyUids'].includes(validatedBossState.bossUid)));
      const partyHasPierceShieldDamage = validatedMembersForP3.some((member) =>
        member.skillIds.some((skillId) => {
          const skill = effectiveSkillsById.get(skillId);
          return (
            skill !== undefined &&
            (skill.effects ?? []).some(
              (eff) => eff.kind === 'damage' && eff.pierceShield === true,
            )
          );
        }),
      );
      const codexRecordForP3 = value['codex'] as {
        readonly entries: Readonly<
          Record<
            string,
            { readonly pactedCount: number; readonly discoveredAffixes?: readonly string[] }
          >
        >;
      };
      const codexEntriesForP3 = codexRecordForP3.entries;
      const currentFloorForP3 = value['floor'] as number;
      const hasPactedDeadAdd =
        validatedBattleEnemies !== undefined &&
        validatedBattleEnemies.some(
          (enemy) =>
            enemy != null &&
            enemy.uid !== validatedBossState.bossUid &&
            enemy.hp === 0 &&
            enemy.shield === 0 &&
            Object.prototype.hasOwnProperty.call(codexEntriesForP3, enemy.speciesId) &&
            (codexEntriesForP3[enemy.speciesId]?.pactedCount ?? 0) >= 1 &&
            validatedMembersForP3.some(
              (member) =>
                member.speciesId === enemy.speciesId &&
                member.level === currentFloorForP3 &&
                member.hostility === 0 &&
                /^beast_[0-9a-f]{8}$/.test(member.uid),
            ),
        );
      const hasPactedBossRecruitInParty =
        validatedBossState.bossPacted === true &&
        activeBossEnemy !== undefined &&
        activeBossEnemy.hp === 0 &&
        activeBossEnemy.shield === 0 &&
        Object.prototype.hasOwnProperty.call(codexEntriesForP3, activeBossEnemy.speciesId) &&
        (codexEntriesForP3[activeBossEnemy.speciesId]?.pactedCount ?? 0) >= 1 &&
        validatedMembersForP3.some(
          (member) =>
            member.speciesId === activeBossEnemy.speciesId &&
            member.level === currentFloorForP3 &&
            member.hostility === 0 &&
            /^beast_[0-9a-f]{8}$/.test(member.uid),
        );
      const hadPossiblePartyReplacement =
        validatedMembersForP3.length === 3 &&
        ((validatedBossState.bossPacted !== true && hasPactedDeadAdd) ||
          hasPactedBossRecruitInParty) &&
        (battle['pactAttempts'] as number) === 1 &&
        (stats['pactsSucceeded'] as number) >= 1 &&
        (battle['enemyEnrageStacks'] as number) === 0 &&
        (stats['damageTaken'] as number) > 0;
      let codexHasPassivePierceShield = false;
      let codexHasPassiveMultiPhase = false;
      let codexHasOnEnterDamage = false;
      const hadCreatureLost = (stats['creaturesLost'] as number) >= 1;
      if (hadPossiblePartyReplacement) {
        for (const spId of Object.keys(codexEntriesForP3)) {
          const entry = codexEntriesForP3[spId];
          if (entry === undefined || entry.pactedCount < 1) {
            continue;
          }
          const spDef = effectiveSpeciesById.get(spId);
          if (spDef !== undefined) {
            // When creaturesLost === 0, only a living bench member can be replaced by attempt_pact;
            // it could never have fired on_enter or on_turn_end on Turn 1 (only on_hit, or on_break
            // cascaded from its own on_hit shield-breaker).
            const speciesHasOnHitBreak =
              hadCreatureLost ||
              spDef.skillIds.some((skillId) => {
                const sk = effectiveSkillsById.get(skillId);
                return sk !== undefined && sk.trigger === 'on_hit' && skillCanBreakShield(sk);
              });
            for (const skillId of spDef.skillIds) {
              const skill = effectiveSkillsById.get(skillId);
              if (skill === undefined || skill.trigger === 'active') {
                continue;
              }
              if (
                !hadCreatureLost &&
                skill.trigger !== 'on_hit' &&
                !(skill.trigger === 'on_break' && speciesHasOnHitBreak)
              ) {
                continue;
              }
              if (hadCreatureLost && skill.trigger === 'on_enter' && skillCanDealHpDamage(skill)) {
                codexHasOnEnterDamage = true;
              }
              const skillEffects = skill.effects ?? [];
              if (skillEffects.some((eff) => eff.kind === 'damage' && eff.pierceShield === true)) {
                codexHasPassivePierceShield = true;
                codexHasPassiveMultiPhase = true;
              }
              if (
                !codexHasPassiveMultiPhase &&
                (skillCanTriggerTurn1EotDamage(skill) ||
                  skill.effect === 'damage' ||
                  skillEffects.some((eff) => eff.kind === 'damage' && eff.power > 0))
              ) {
                codexHasPassiveMultiPhase = true;
              }
            }
          }
          if (hadCreatureLost && !codexHasPassiveMultiPhase && Array.isArray(entry.discoveredAffixes)) {
            for (const affixId of entry.discoveredAffixes) {
              const affixDef = effectiveAffixesById.get(affixId);
              if (affixDef === undefined) {
                continue;
              }
              const affixTriggers = [
                ...(affixDef.effects ?? []),
                ...(affixDef.downside !== undefined ? [affixDef.downside] : []),
              ];
              if (
                affixTriggers.some((trig) =>
                  triggeredEffectCanCauseTurn1EotDamage(trig, 'affix'),
                )
              ) {
                codexHasPassiveMultiPhase = true;
                break;
              }
            }
          }
          if (
            codexHasPassivePierceShield &&
            codexHasPassiveMultiPhase &&
            (!hadCreatureLost || codexHasOnEnterDamage)
          ) {
            break;
          }
        }
      }
      if (activeBossEnemy === undefined) return false;
      const safeBossMaxHp = Math.max(1, Math.min(1_000_000, Math.floor(activeBossEnemy.maxHp)));
      const p1ToP2Gap = p2ThresholdHp !== null ? Math.max(0, safeBossMaxHp - p2ThresholdHp) : 0;
      const enemiesForT2EnterCheck = buildEnemiesWithBossEarlySkillsForEnter(
        validatedBattleEnemies ?? [],
        validatedBossState.bossUid,
        activeBossSpec,
        effectiveSpeciesById,
      );
      const partyCanEnterDmg = partyCanDamageOnEnter(
        validatedMembersForP3,
        enemiesForT2EnterCheck,
        effectiveSkillsById,
      );
      const partyCanMulti =
        partyCanEnterDmg ||
        (hadPossiblePartyReplacement && codexHasPassiveMultiPhase) ||
        partyCanTriggerMultiBossPhaseOnTurn1(
          validatedMembersForP3,
          enemiesForT2EnterCheck,
          effectiveSkillsById,
          validatedRelicsForP3,
          effectiveRelicsById,
          effectiveAffixesById,
        );
      const partyCnt = Math.max(1, Math.min(3, validatedMembersForP3.length));
      const dmgDealtNow = stats['damageDealt'] as number;
      const enemyCanDamageDuringEnterT2 = anyBossEncounterEnemyCanDamagePartyDuringEnter(
        validatedBattleEnemies ?? [],
        validatedBossState.bossUid,
        activeBossSpec,
        activeBossEnemy.speciesId,
        effectiveSpeciesById,
        effectiveSkillsById,
      );
      const meetsTurn1P3EntryPrereqs =
        (partyCanEnterDmg || (hadPossiblePartyReplacement && codexHasOnEnterDamage)) &&
        validatedMembersForP3.length >= 2 &&
        (validatedMembersForP3.some((m) => m.hp === 0) ||
          hadPossiblePartyReplacement ||
          validatedBossState.bossPacted === true) &&
        hadCreatureLost &&
        (stats['damageTaken'] as number) > 0 &&
        enemyCanDamageDuringEnterT2 &&
        dmgDealtNow >= (p3ThresholdHp !== null ? Math.max(1, safeBossMaxHp - p3ThresholdHp) : 1);
      if (validatedBossState.bossPacted === true && !meetsTurn1P3EntryPrereqs) {
        return false;
      }

      // Advancing-branch event sequence validation (R14 P0 + Turn-1 P1->P2->P3 causality).
      let hasBossDamageBeforeP2 = true;
      let hasBossDamageInP2BeforeP3 = true;
      let hasT1ToP2BeforeP3 = true;
      if (!isNonAdvancingBossEv) {
        const p2ToP3Idx = rawLastEvents.findIndex(
          (ev) =>
            ev['type'] === 'boss_phase_changed' &&
            ev['bossUid'] === validatedBossState.bossUid &&
            ev['archetypeId'] === validatedBossState.archetypeId &&
            ev['fromPhase'] === 2 &&
            ev['toPhase'] === 3,
        );
        const hasT2P3PhaseChangeEv = p2ToP3Idx >= 0;
        const p2El = activeBossSpec.phaseElements?.[2];
        const p3El = activeBossSpec.phaseElements?.[3];
        const needsP3Shift = p2El !== undefined && p3El !== undefined && p2El !== p3El;
        const hasP3ShiftEv =
          !needsP3Shift ||
          rawLastEvents.some(
            (ev) =>
              ev['type'] === 'boss_element_shifted' &&
              ev['bossUid'] === validatedBossState.bossUid &&
              ev['phase'] === 3,
          );
        const hadAnyBossTransitionOrShiftOrSummonEv = rawLastEvents.some(
          (ev) =>
            (ev['type'] === 'boss_phase_changed' ||
              ev['type'] === 'boss_element_shifted' ||
              ev['type'] === 'boss_summoned') &&
            ev['bossUid'] === validatedBossState.bossUid,
        );
        if (validatedBossState.bossPacted === true && hadAnyBossTransitionOrShiftOrSummonEv) {
          return false;
        }
        const canHaveEnteredP3AtTurn1Start =
          !hadAnyBossTransitionOrShiftOrSummonEv &&
          rawLastEvents.length > 0 &&
          meetsTurn1P3EntryPrereqs;
        if (!canHaveEnteredP3AtTurn1Start && (!hasT2P3PhaseChangeEv || !hasP3ShiftEv)) {
          return false;
        }
        if (canHaveEnteredP3AtTurn1Start) {
          hasT1ToP2BeforeP3 = false;
          hasBossDamageBeforeP2 = true;
          hasBossDamageInP2BeforeP3 = true;
        } else {
          const priorBeforeP3 = p2ToP3Idx > 0 ? rawLastEvents.slice(0, p2ToP3Idx) : [];
          const p1ToP2Idx = priorBeforeP3.findIndex(
            (ev) =>
              ev['type'] === 'boss_phase_changed' &&
              ev['bossUid'] === validatedBossState.bossUid &&
              ev['archetypeId'] === validatedBossState.archetypeId &&
              ev['fromPhase'] === 1 &&
              ev['toPhase'] === 2,
          );
          hasT1ToP2BeforeP3 = p1ToP2Idx >= 0;
          const isPositiveBossDamageEv = (ev: Record<string, unknown>): boolean =>
            (ev['type'] === 'attack_resolved' || ev['type'] === 'status_damage') &&
            ev['targetUid'] === validatedBossState.bossUid &&
            typeof ev['damage'] === 'number' &&
            ev['damage'] > 0;
          hasBossDamageBeforeP2 =
            !hasT1ToP2BeforeP3 || priorBeforeP3.slice(0, p1ToP2Idx).some(isPositiveBossDamageEv);
          hasBossDamageInP2BeforeP3 = priorBeforeP3
            .slice(hasT1ToP2BeforeP3 ? p1ToP2Idx + 1 : 0)
            .some(isPositiveBossDamageEv);
        }
      }

      // Compute actual battle-start shielded party units from species startingShield,
      // affix `on_battle_start` `add_shield`, and active relic / seal-synergy battle-start shields,
      // plus any custom-pack relic/affix `add_shield` triggers on combat hooks (`on_enter`/`on_hit`/`on_damaged`/`on_break`/`on_turn_end`).
      const hasShieldTriggerMatching = (
        triggers: RelicDef['effects'] | undefined,
        hookPred: (hook: string) => boolean,
      ): boolean =>
        Array.isArray(triggers) &&
        triggers.some(
          (tr) =>
            hookPred(tr.hook) &&
            tr.op.op === 'add_shield' &&
            Number.isFinite(tr.op.amount) &&
            Math.floor(tr.op.amount) > 0,
        );
      const isBattleStartHook = (hook: string): boolean => hook === 'on_battle_start';
      const isPassiveCombatShieldHook = (hook: string): boolean =>
        hook === 'on_enter' || hook === 'on_turn_end';
      const isReactiveCombatShieldHook = (hook: string): boolean =>
        hook === 'on_hit' || hook === 'on_damaged' || hook === 'on_break';
      let baseShieldedPartyCnt = 0;
      let extraRelicAffixShields = 0;
      let relicOrAffixReactShield = false;
      for (const member of validatedMembersForP3) {
        const sp = effectiveSpeciesById.get(member.speciesId);
        const speciesShielded =
          sp?.startingShield !== undefined &&
          Number.isFinite(sp.startingShield) &&
          Math.floor(sp.startingShield) > 0;
        let affixBattleStartShield = false;
        let affixPassiveShield = false;
        let affixReactiveShield = false;
        for (const affixId of member.affixes) {
          const af = effectiveAffixesById.get(affixId);
          if (af === undefined) continue;
          const afDownside = af.downside !== undefined ? [af.downside] : undefined;
          if (
            hasShieldTriggerMatching(af.effects, isBattleStartHook) ||
            hasShieldTriggerMatching(afDownside, isBattleStartHook)
          ) {
            affixBattleStartShield = true;
          }
          if (
            hasShieldTriggerMatching(af.effects, isPassiveCombatShieldHook) ||
            hasShieldTriggerMatching(afDownside, isPassiveCombatShieldHook)
          ) {
            affixPassiveShield = true;
          }
          if (
            hasShieldTriggerMatching(af.effects, isReactiveCombatShieldHook) ||
            hasShieldTriggerMatching(afDownside, isReactiveCombatShieldHook)
          ) {
            affixReactiveShield = true;
          }
        }
        if (speciesShielded || affixBattleStartShield) {
          baseShieldedPartyCnt += 1;
        }
        if (affixPassiveShield) {
          extraRelicAffixShields += 1;
        }
        if (affixReactiveShield) {
          extraRelicAffixShields += 2;
          relicOrAffixReactShield = true;
        }
      }
      let relicBattleStartShieldActive = false;
      let relicPassiveShieldActive = false;
      let relicReactiveShieldActive = false;
      const seenShieldRelicIds = new Set<string>();
      let sealSynergyRelicCnt = 0;
      for (const relic of validatedRelicsForP3) {
        if (!relic.active) continue;
        const def = effectiveRelicsById.get(relic.id);
        if (def === undefined) continue;
        if (!seenShieldRelicIds.has(relic.id)) {
          seenShieldRelicIds.add(relic.id);
          if (def.synergyTags.includes('seal')) {
            sealSynergyRelicCnt += 1;
          }
        }
        const defDownside = def.downside !== undefined ? [def.downside] : undefined;
        if (
          hasShieldTriggerMatching(def.effects, isBattleStartHook) ||
          hasShieldTriggerMatching(defDownside, isBattleStartHook)
        ) {
          relicBattleStartShieldActive = true;
        }
        if (
          hasShieldTriggerMatching(def.effects, isPassiveCombatShieldHook) ||
          hasShieldTriggerMatching(defDownside, isPassiveCombatShieldHook)
        ) {
          relicPassiveShieldActive = true;
        }
        if (
          hasShieldTriggerMatching(def.effects, isReactiveCombatShieldHook) ||
          hasShieldTriggerMatching(defDownside, isReactiveCombatShieldHook)
        ) {
          relicReactiveShieldActive = true;
          relicOrAffixReactShield = true;
        }
      }
      // Multiple active relics on the same combat hook fire simultaneously and stack into one
      // shield pool per party member rather than creating N independent breakable shields.
      if (relicPassiveShieldActive) {
        extraRelicAffixShields += partyCnt;
      }
      if (relicReactiveShieldActive) {
        extraRelicAffixShields += partyCnt * 2;
      }
      if (relicSynergyMode === true && sealSynergyRelicCnt >= 2) {
        relicBattleStartShieldActive = true;
      }
      const startingShieldedPartyCnt = Math.min(
        partyCnt,
        baseShieldedPartyCnt + (relicBattleStartShieldActive ? 1 : 0),
      );
      const countPartyShieldGrants = (fn: (t: SkillDef['trigger']) => boolean): number => {
        let total = 0;
        for (const member of validatedMembersForP3) {
          let memberMax = 0;
          for (const id of member.skillIds) {
            const sk = effectiveSkillsById.get(id);
            if (sk !== undefined && skillGrantsShield(sk) && fn(sk.trigger)) {
              const perCast = skillGrantsAllyAllShield(sk) ? partyCnt : 1;
              if (perCast > memberMax) memberMax = perCast;
            }
          }
          total += memberMax;
        }
        return total;
      };
      let partyActiveShields = 0;
      for (const member of validatedMembersForP3) {
        for (const id of member.skillIds) {
          const sk = effectiveSkillsById.get(id);
          if (sk !== undefined && sk.trigger === 'active' && skillGrantsShield(sk)) {
            const perCast = skillGrantsAllyAllShield(sk) ? partyCnt : 1;
            if (perCast > partyActiveShields) partyActiveShields = perCast;
          }
        }
      }
      const partyEnterShields = countPartyShieldGrants((t) => t === 'on_enter');
      const partyEotShields = countPartyShieldGrants((t) => t === 'on_turn_end');
      const partyReactShieldGrants = countPartyShieldGrants(
        (t) => t === 'on_hit' || t === 'on_break',
      );
      const pReactSh =
        partyReactShieldGrants > 0 || relicOrAffixReactShield || hadPossiblePartyReplacement;
      // Sim-faithful Turn-1 ceiling (combat.ts + passives.ts MAX_PASSIVE_DEPTH=2 + relics.ts):
      // party <= 3 -> battle-start + initial active on_enter(3) + up to 2 KO promotions(6)
      // + 1 player Turn-1 action (active / switch / pact, 3) + active-only EOT(3)
      // + once-per-turn on_hit(9) + depth-<=2 on_break(12) = 36 max breakable shields.
      const MAX_TURN1_BOSS_BREAKS = 36;
      const maxBreaks = Math.min(
        MAX_TURN1_BOSS_BREAKS,
        startingShieldedPartyCnt +
          (hadPossiblePartyReplacement ? partyCnt : 0) +
          partyEnterShields +
          partyActiveShields +
          partyEotShields +
          (partyReactShieldGrants > 0 ? partyReactShieldGrants * 2 : 0) +
          extraRelicAffixShields,
      );

      // Compute concrete bounded heals matching effects.ts scaleSupportAmount & combat.ts legacy heal.
      const scaleSupportAmt = (power: number, scaleBp: number | undefined): number => {
        const safePower = clampSaveInt(power, 1, 1_000_000);
        const effectiveScale =
          scaleBp !== undefined && Number.isFinite(scaleBp) && scaleBp > 0
            ? clampSaveInt(scaleBp, 1, 100000)
            : 10000;
        return effectiveScale === 10000
          ? safePower
          : Math.max(
              1,
              clampSaveInt(
                Math.floor((safePower * effectiveScale + 5000) / 10000),
                1,
                1_000_000,
              ),
            );
      };
      const computeSkillHealToBoss = (
        sk: SkillDef,
        isBoss: boolean,
        casterScaleBp: number | undefined,
      ): number => {
        if (!isBoss && sk.target !== 'ally_all') return 0;
        if (Array.isArray(sk.effects) && sk.effects.length > 0) {
          let total = 0;
          for (const eff of sk.effects) {
            if (eff.kind === 'heal') {
              total = Math.min(safeBossMaxHp, total + scaleSupportAmt(eff.power, casterScaleBp));
            }
          }
          return total;
        }
        if (sk.trigger === 'active' && sk.effect === 'heal') {
          const rawPower =
            Number.isFinite(sk.power) && sk.power >= 0 ? Math.floor(sk.power) : 0;
          return Math.min(safeBossMaxHp, Math.max(1, rawPower));
        }
        return 0;
      };
      const computeHpPctCost = (sk: SkillDef): number => {
        if (sk.cost.type !== 'hp_pct' || !Number.isFinite(sk.cost.amount)) return 0;
        const bp = Math.min(10000, Math.floor(sk.cost.amount));
        if (bp <= 0) return 0;
        return Math.max(1, Math.floor((safeBossMaxHp * bp) / 10000));
      };
      const skillCanBreakForTrigger = (sk: SkillDef, isPassive: boolean): boolean => {
        const hasEff = Array.isArray(sk.effects) && sk.effects.length > 0;
        if (hasEff) return skillCanBreakShield(sk);
        if (isPassive) return false;
        return (
          sk.effect === 'damage' ||
          sk.effect === 'strip_shield' ||
          (sk.effect !== 'shield' &&
            sk.effect !== 'heal' &&
            sk.effect !== 'apply_weakness' &&
            sk.effect !== 'apply_status' &&
            Number.isFinite(sk.power) &&
            sk.power > 0)
        );
      };
      const skillBreakCap = (sk: SkillDef, isPassive: boolean): number => {
        if (!skillCanBreakForTrigger(sk, isPassive) || maxBreaks <= 0) return 0;
        const targetsHit = sk.target === 'enemy_all' ? partyCnt : 1;
        if (!pReactSh) return Math.min(maxBreaks, targetsHit);
        const hasEff = Array.isArray(sk.effects) && sk.effects.length > 0;
        let breakHits = 1;
        if (hasEff) {
          breakHits = 0;
          for (const eff of sk.effects!) {
            if (
              eff.kind === 'strip_shield' ||
              (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield')
            ) {
              breakHits += 1;
            } else if (eff.kind === 'damage' && eff.pierceShield !== true) {
              breakHits += clampSaveInt(eff.hits ?? 1, 1, 10);
            }
          }
          if (breakHits < 1) breakHits = 1;
        }
        return Math.min(maxBreaks, targetsHit * breakHits);
      };

      const partyHasOnHitDamage = validatedMembersForP3.some((member) =>
        member.skillIds.some((skillId) => {
          const sk = effectiveSkillsById.get(skillId);
          return sk !== undefined && sk.trigger === 'on_hit' && skillCanDealHpDamage(sk);
        }),
      );
      const partyHasActiveAoeDamage = validatedMembersForP3.some((member) =>
        member.skillIds.some((skillId) => {
          const sk = effectiveSkillsById.get(skillId);
          return (
            sk !== undefined &&
            sk.trigger === 'active' &&
            sk.target === 'enemy_all' &&
            skillCanDealHpDamage(sk)
          );
        }),
      );
      interface SummonHealProfile {
        readonly actHeal: number;
        readonly onHitHeal: number;
        readonly onTurnEndHeal: number;
        readonly breakHealCap: number;
        readonly actCanBreak: boolean;
        readonly onHitCanBreak: boolean;
        readonly onTurnEndCanBreak: boolean;
        readonly eotCanCounterBoss: boolean;
      }
      let nonSummonAddsHealMax = 0;
      const summonHealProfiles: SummonHealProfile[] = [];
      for (const ally of validatedBattleEnemies ?? []) {
        if (ally.uid === activeBossEnemy.uid) continue;
        const isSummon = ally.uid.startsWith('enemy_summon_');
        let maxActAllyHeal = 0;
        let onEnterAllyHeal = 0;
        let onHitAllyHeal = 0;
        let onTurnEndAllyHeal = 0;
        let onBreakAllyHeal = 0;
        let actCanBreak = false;
        let onEnterCanBreak = false;
        let onHitCanBreak = false;
        let onTurnEndCanBreak = false;
        let onTurnEndCanDmg = false;
        let onBreakCanDmg = false;
        for (const sid of ally.skillIds) {
          const sk = effectiveSkillsById.get(sid);
          if (sk === undefined) continue;
          const h = computeSkillHealToBoss(sk, false, ally.powerScaleBp);
          if (sk.trigger === 'active') {
            if (h > maxActAllyHeal) maxActAllyHeal = h;
            if (skillCanBreakForTrigger(sk, false)) actCanBreak = true;
          } else if (Array.isArray(sk.effects) && sk.effects.length > 0) {
            const brk = skillCanBreakForTrigger(sk, true);
            if (sk.trigger === 'on_break') {
              onBreakAllyHeal = Math.min(safeBossMaxHp, onBreakAllyHeal + h);
              if (skillCanDealHpDamage(sk)) onBreakCanDmg = true;
            } else if (sk.trigger === 'on_enter') {
              onEnterAllyHeal = Math.min(safeBossMaxHp, onEnterAllyHeal + h);
              if (brk) onEnterCanBreak = true;
            } else if (sk.trigger === 'on_hit') {
              onHitAllyHeal = Math.min(safeBossMaxHp, onHitAllyHeal + h);
              if (brk) onHitCanBreak = true;
            } else if (sk.trigger === 'on_turn_end') {
              onTurnEndAllyHeal = Math.min(safeBossMaxHp, onTurnEndAllyHeal + h);
              if (brk) onTurnEndCanBreak = true;
              if (skillCanDealHpDamage(sk)) onTurnEndCanDmg = true;
            }
          }
        }
        const breakHealCap =
          maxBreaks > 0 ? Math.min(safeBossMaxHp, onBreakAllyHeal * maxBreaks) : 0;
        if (!isSummon) {
          const allyCanBreak =
            actCanBreak || onEnterCanBreak || onHitCanBreak || onTurnEndCanBreak;
          const allyTotal =
            maxActAllyHeal +
            onEnterAllyHeal +
            onHitAllyHeal +
            onTurnEndAllyHeal +
            (allyCanBreak ? breakHealCap : 0);
          nonSummonAddsHealMax = Math.min(safeBossMaxHp, nonSummonAddsHealMax + allyTotal);
        } else {
          // Mid-battle P2 summons (`enemy_summon_*`) never fire `on_enter` (mechanics.ts:738-757,
          // index.ts:5374-5420) and only join Turn 1's frozen turnQueue (combat.ts:2022) if P1->P2
          // occurred during enterBattle. Because summons are appended after all initial enemies,
          // their `on_turn_end` executes strictly after Boss completes its own `on_turn_end` and
          // echo (combat.ts:3621-3730), so it can only pre-heal a depth-2 Boss `on_hit` triggered
          // via a damaging party `on_hit` counter.
          summonHealProfiles.push({
            actHeal: maxActAllyHeal,
            onHitHeal: onHitAllyHeal,
            onTurnEndHeal: onTurnEndAllyHeal,
            breakHealCap,
            actCanBreak,
            onHitCanBreak,
            onTurnEndCanBreak,
            eotCanCounterBoss: onTurnEndCanDmg || (onTurnEndCanBreak && onBreakCanDmg),
          });
        }
      }
      const computeSummonPreBossHealBudget = (
        canJoinQueue: boolean,
        canBeHit: boolean,
      ): number => {
        let total = 0;
        for (const sp of summonHealProfiles) {
          let heal = 0;
          let canBreak = false;
          if (canJoinQueue) {
            heal += sp.actHeal;
            if (sp.actCanBreak) canBreak = true;
          }
          if (canBeHit) {
            heal += sp.onHitHeal;
            if (sp.onHitCanBreak) canBreak = true;
          }
          if (canBreak) {
            heal += sp.breakHealCap;
          }
          total = Math.min(safeBossMaxHp, total + heal);
        }
        return total;
      };
      const computeSummonPostEotHealBudget = (
        canJoinQueue: boolean,
        canBeHit: boolean,
      ): number => {
        let total = 0;
        for (const sp of summonHealProfiles) {
          if (!sp.eotCanCounterBoss) continue;
          let heal = sp.onTurnEndHeal;
          const alreadyCountedBreak =
            (canJoinQueue && sp.actCanBreak) || (canBeHit && sp.onHitCanBreak);
          if (sp.onTurnEndCanBreak && !alreadyCountedBreak) {
            heal += sp.breakHealCap;
          }
          total = Math.min(safeBossMaxHp, total + heal);
        }
        return total;
      };
      const hasSummonOnHitHeal = summonHealProfiles.some(
        (sp) => sp.onHitHeal > 0 || (sp.onHitCanBreak && sp.breakHealCap > 0),
      );
      const hasSummonEotCounter = summonHealProfiles.some((sp) => sp.eotCanCounterBoss);

      interface BossActiveOpt {
        readonly hpCost: number;
        readonly healPower: number;
        readonly breakCap: number;
        readonly hasEcho: boolean;
      }
      interface BossPassiveOpt {
        readonly hpCost: number;
        readonly healPower: number;
        readonly breakCap: number;
        readonly hasEcho: boolean;
        readonly alwaysLegal: boolean;
      }
      interface BossBreakRun {
        readonly hpCost: number;
        readonly healPower: number;
        readonly hasEcho: boolean;
        readonly count: number;
      }
      interface BossPhaseProfile {
        readonly activeOptions: readonly BossActiveOpt[];
        readonly onEnterSkills: readonly BossPassiveOpt[];
        readonly onHitOptions: readonly BossPassiveOpt[];
        readonly onTurnEndSkills: readonly BossPassiveOpt[];
        readonly onBreakSkills: readonly BossPassiveOpt[];
        readonly onBreakRuns: readonly BossBreakRun[];
        readonly onBreakCanCascade: boolean;
        readonly onBreakEcho: boolean;
        readonly onBreakHasEffect: boolean;
        readonly onBreakAllFree: boolean;
        readonly onBreakPureBudgetGain: number;
        readonly onBreakPureRecoil: boolean;
        readonly onBreakCycleNetDrop: number;
        readonly onBreakCycleRecoilPeak: number;
        readonly onBreakCycleNetHealPeak: number;
        readonly onBreakCycleHasEcho: boolean;
        readonly maxActiveHpCost: number;
        readonly maxOnHitHpCost: number;
        readonly maxOnBreakHpCost: number;
        readonly onTurnEndSumHpCost: number;
        readonly onTurnEndSumHealPower: number;
        readonly onBreakSumHpCost: number;
        readonly activeHpCosts: readonly number[];
        readonly onHitHpCosts: readonly number[];
      }
      const analyzeBossPhase = (skillIds: readonly string[]): BossPhaseProfile => {
        const activeOptions: BossActiveOpt[] = [];
        const onEnterSkills: BossPassiveOpt[] = [];
        const onHitOptions: BossPassiveOpt[] = [];
        const onTurnEndSkills: BossPassiveOpt[] = [];
        const onBreakSkills: BossPassiveOpt[] = [];
        const seenActiveKeys = new Set<string>();
        const seenOnHitKeys = new Set<string>();
        const maxChargeHealOnHitIdxByKey = new Map<string, number>();
        const activeHpCostSet = new Set<number>();
        const onHitHpCostSet = new Set<number>();
        let hasGuaranteedFreeActive = false;
        let onBreakCanCascade = false;
        let onBreakEcho = false;
        let onBreakHasEffect = false;
        let maxActiveHpCost = 0;
        let maxOnHitHpCost = 0;
        let onTurnEndSumHpCost = 0;
        let onTurnEndSumHealPower = 0;
        let onBreakSumHpCost = 0;
        for (const skillId of skillIds) {
          const sk = effectiveSkillsById.get(skillId);
          if (sk === undefined) continue;
          const hasEff = Array.isArray(sk.effects) && sk.effects.length > 0;
          const hpCost = computeHpPctCost(sk);
          // Unpayable hp_pct skill (hp <= safeBossMaxHp <= hpCost always fails affordability).
          if (hpCost >= safeBossMaxHp) continue;
          const healPower = computeSkillHealToBoss(sk, true, activeBossEnemy.powerScaleBp);
          const hasEcho =
            hasEff &&
            sk.effects!.some(
              (e) =>
                (e.kind === 'damage' && (e.echoRatioBp ?? 0) > 0) ||
                (e.kind === 'apply_status' && e.statusId === 'pending_echo' && e.stacks > 0),
            );
          const alwaysLegal = sk.cost.type === 'none' || sk.cost.type === 'cooldown';
          if (sk.trigger === 'active') {
            const brkCap = skillBreakCap(sk, false);
            const activeKey = `${hpCost}|${healPower}|${brkCap}|${hasEcho ? 1 : 0}`;
            if (!seenActiveKeys.has(activeKey)) {
              seenActiveKeys.add(activeKey);
              activeOptions.push({
                hpCost,
                healPower,
                breakCap: brkCap,
                hasEcho,
              });
              if (hpCost > 0) {
                activeHpCostSet.add(hpCost);
                if (hpCost > maxActiveHpCost) maxActiveHpCost = hpCost;
              }
            }
            if (alwaysLegal) hasGuaranteedFreeActive = true;
          } else if (hasEff) {
            const brkCap = skillBreakCap(sk, true);
            if (sk.trigger === 'on_enter') {
              onEnterSkills.push({ hpCost, healPower, breakCap: brkCap, hasEcho, alwaysLegal });
            } else if (sk.trigger === 'on_hit') {
              if (hpCost === 0 && !alwaysLegal) {
                // Non-alwaysLegal hpCost===0 on_hit only adds healPower to optional budget;
                // keep solely the maximum healPower per (breakCap, hasEcho).
                const chKey = `${brkCap}|${hasEcho ? 1 : 0}`;
                const prevIdx = maxChargeHealOnHitIdxByKey.get(chKey);
                if (prevIdx === undefined) {
                  maxChargeHealOnHitIdxByKey.set(chKey, onHitOptions.length);
                  onHitOptions.push({ hpCost, healPower, breakCap: brkCap, hasEcho, alwaysLegal });
                } else if (healPower > onHitOptions[prevIdx]!.healPower) {
                  onHitOptions[prevIdx] = {
                    hpCost,
                    healPower,
                    breakCap: brkCap,
                    hasEcho,
                    alwaysLegal,
                  };
                }
              } else {
                const onHitKey = `${hpCost}|${healPower}|${brkCap}|${hasEcho ? 1 : 0}|${alwaysLegal ? 1 : 0}`;
                if (!seenOnHitKeys.has(onHitKey)) {
                  seenOnHitKeys.add(onHitKey);
                  onHitOptions.push({ hpCost, healPower, breakCap: brkCap, hasEcho, alwaysLegal });
                  if (hpCost > 0) {
                    onHitHpCostSet.add(hpCost);
                    if (hpCost > maxOnHitHpCost) maxOnHitHpCost = hpCost;
                  }
                }
              }
            } else if (sk.trigger === 'on_turn_end') {
              onTurnEndSkills.push({ hpCost, healPower, breakCap: brkCap, hasEcho, alwaysLegal });
              onTurnEndSumHpCost += hpCost;
              onTurnEndSumHealPower = Math.min(safeBossMaxHp, onTurnEndSumHealPower + healPower);
            } else if (sk.trigger === 'on_break') {
              onBreakCanCascade ||= brkCap > 0;
              // Pure no-op on_break skills never change hp, budget, or echoApplied.
              if (hpCost === 0 && healPower === 0 && !hasEcho) continue;
              onBreakEcho ||= hasEcho;
              onBreakHasEffect = true;
              onBreakSkills.push({ hpCost, healPower, breakCap: brkCap, hasEcho, alwaysLegal });
              onBreakSumHpCost += hpCost;
            }
          }
        }
        if (!hasGuaranteedFreeActive) {
          const fallbackBreakCap = Math.min(maxBreaks, 1);
          const fallbackKey = `0|0|${fallbackBreakCap}|0`;
          if (!seenActiveKeys.has(fallbackKey)) {
            seenActiveKeys.add(fallbackKey);
            activeOptions.push({
              hpCost: 0,
              healPower: 0,
              breakCap: fallbackBreakCap,
              hasEcho: false,
            });
          }
        }
        let onBreakAllFree = onBreakSkills.length > 0;
        let onBreakPureBudgetGain = 0;
        const onBreakCanLinearJump = onBreakSkills.length > 0;
        let onBreakCycleNetDrop = 0;
        let onBreakCycleRecoilPeak = 0;
        let onBreakCycleNetHealPeak = 0;
        let onBreakCycleHasEcho = false;
        let maxOnBreakHpCost = 0;
        for (const sk of onBreakSkills) {
          if (sk.hasEcho) onBreakCycleHasEcho = true;
          if (sk.hpCost === 0) {
            onBreakPureBudgetGain += sk.healPower;
          } else {
            onBreakAllFree = false;
            if (sk.hpCost > maxOnBreakHpCost) maxOnBreakHpCost = sk.hpCost;
            const margin = onBreakCycleNetDrop + sk.hpCost;
            if (sk.healPower > sk.hpCost) {
              if (margin > onBreakCycleNetHealPeak) onBreakCycleNetHealPeak = margin;
              onBreakPureBudgetGain += sk.healPower - sk.hpCost;
            } else {
              if (margin > onBreakCycleRecoilPeak) onBreakCycleRecoilPeak = margin;
              onBreakCycleNetDrop += sk.hpCost - sk.healPower;
            }
          }
        }
        const onBreakRuns: BossBreakRun[] = [];
        for (const sk of onBreakSkills) {
          const last = onBreakRuns[onBreakRuns.length - 1];
          if (
            last !== undefined &&
            last.hpCost === sk.hpCost &&
            last.healPower === sk.healPower &&
            last.hasEcho === sk.hasEcho
          ) {
            onBreakRuns[onBreakRuns.length - 1] = {
              hpCost: last.hpCost,
              healPower: last.healPower,
              hasEcho: last.hasEcho,
              count: last.count + 1,
            };
          } else {
            onBreakRuns.push({
              hpCost: sk.hpCost,
              healPower: sk.healPower,
              hasEcho: sk.hasEcho,
              count: 1,
            });
          }
        }
        const activeHpCosts = Array.from(activeHpCostSet).sort((a, b) => a - b);
        const onHitHpCosts = Array.from(onHitHpCostSet).sort((a, b) => a - b);
        return {
          activeOptions,
          onEnterSkills,
          onHitOptions,
          onTurnEndSkills,
          onBreakSkills,
          onBreakRuns,
          onBreakCanCascade,
          onBreakEcho,
          onBreakHasEffect,
          onBreakAllFree,
          onBreakPureBudgetGain,
          onBreakPureRecoil: onBreakCanLinearJump,
          onBreakCycleNetDrop,
          onBreakCycleRecoilPeak,
          onBreakCycleNetHealPeak,
          onBreakCycleHasEcho,
          maxActiveHpCost,
          maxOnHitHpCost,
          maxOnBreakHpCost,
          onTurnEndSumHpCost,
          onTurnEndSumHealPower,
          onBreakSumHpCost,
          activeHpCosts,
          onHitHpCosts,
        };
      };

      const p1Prof = analyzeBossPhase(bossP1SkillIds);
      const p2Prof = analyzeBossPhase(bossP2SkillIds);
      const p3Prof = analyzeBossPhase(bossP3SkillIds);

      interface SimPhaseState {
        minHp: number;
        remBudget: number;
        budgetGained: number;
        remBreaksLeft: number;
        breakEchoApplied: boolean;
        onEnterEcho: boolean;
        feasible: boolean;
      }
      const p1Out: SimPhaseState = {
        minHp: 0,
        remBudget: 0,
        budgetGained: 0,
        remBreaksLeft: 0,
        breakEchoApplied: false,
        onEnterEcho: false,
        feasible: false,
      };

      const applyRecoilToSim = (
        out: SimPhaseState,
        hpCost: number,
        healPower: number,
        hpFloor: number,
      ): boolean => {
        let hp = out.minHp;
        let budget = out.remBudget;
        if (hpCost > 0) {
          if (hp <= hpCost) {
            const maxReachable = Math.min(safeBossMaxHp, hp + budget);
            if (maxReachable <= hpCost) {
              return false;
            }
            const need = hpCost + 1 - hp;
            hp += need;
            budget -= need;
          }
          const recoilFloor = hp >= hpFloor ? hpFloor : 1;
          hp = Math.max(1, recoilFloor, hp - hpCost);
        }
        if (healPower > 0) {
          hp = Math.min(safeBossMaxHp, hp + healPower);
        }
        out.minHp = hp;
        out.remBudget = budget;
        return true;
      };

      const applyBreaksToSim = (
        out: SimPhaseState,
        prof: BossPhaseProfile,
        hpFloor: number,
        rawBreakCap: number,
      ): void => {
        const breaksLeft = out.remBreaksLeft;
        const onBreakSkills = prof.onBreakSkills;
        if (rawBreakCap <= 0 || breaksLeft <= 0 || onBreakSkills.length === 0) return;
        const breakCount = prof.onBreakCanCascade
          ? breaksLeft
          : Math.min(breaksLeft, rawBreakCap);
        if (breakCount <= 0) return;
        let hp = out.minHp;
        let budget = out.remBudget;
        let budgetGained = 0;
        let triggersUsed = 0;
        let echoApplied = false;
        if (prof.onBreakAllFree) {
          if (prof.onBreakPureBudgetGain > 0) {
            if (budget < safeBossMaxHp) {
              const needed = Math.ceil((safeBossMaxHp - budget) / prof.onBreakPureBudgetGain);
              const used = Math.min(breakCount, needed);
              const gain = prof.onBreakPureBudgetGain * used;
              budget = Math.min(safeBossMaxHp, budget + gain);
              budgetGained = Math.min(safeBossMaxHp, budgetGained + gain);
              triggersUsed = used;
              if (prof.onBreakCycleHasEcho) echoApplied = true;
            } else {
              budgetGained = Math.min(
                safeBossMaxHp,
                budgetGained + prof.onBreakPureBudgetGain * breakCount,
              );
              if (prof.onBreakCycleHasEcho) {
                echoApplied = true;
                triggersUsed = 1;
              }
            }
          } else if (prof.onBreakCycleHasEcho) {
            echoApplied = true;
            triggersUsed = 1;
          }
          out.minHp = hp;
          out.remBudget = budget;
          if (budgetGained > 0) {
            out.budgetGained = Math.min(safeBossMaxHp, out.budgetGained + budgetGained);
          }
          if (triggersUsed > 0) out.remBreaksLeft = Math.max(0, breaksLeft - triggersUsed);
          if (echoApplied) out.breakEchoApplied = true;
          return;
        }
        if (onBreakSkills.length === 1) {
          const sk = onBreakSkills[0]!;
          if (sk.healPower > sk.hpCost) {
            if (hp > sk.hpCost || Math.min(safeBossMaxHp, hp + budget) > sk.hpCost) {
              const netGain = sk.healPower - sk.hpCost;
              if (budget < safeBossMaxHp) {
                const needed = Math.ceil((safeBossMaxHp - budget) / netGain);
                const used = Math.min(breakCount, needed);
                const gain = netGain * used;
                budget = Math.min(safeBossMaxHp, budget + gain);
                budgetGained = Math.min(safeBossMaxHp, budgetGained + gain);
                triggersUsed = used;
                if (sk.hasEcho) echoApplied = true;
              } else {
                budgetGained = Math.min(safeBossMaxHp, budgetGained + netGain * breakCount);
                if (sk.hasEcho) {
                  echoApplied = true;
                  triggersUsed = 1;
                }
              }
            }
            out.minHp = hp;
            out.remBudget = budget;
            if (budgetGained > 0) {
              out.budgetGained = Math.min(safeBossMaxHp, out.budgetGained + budgetGained);
            }
            if (triggersUsed > 0) out.remBreaksLeft = Math.max(0, breaksLeft - triggersUsed);
            if (echoApplied) out.breakEchoApplied = true;
            return;
          }
        }
        // Generalized O(1) direct-HP/budget linear cycle jump for any B >= 1 on_break skills
        // (including mixed hpCost > 0 && healPower > hpCost): net-heal skills only require
        // hp > onBreakCycleNetHealPeak (never touching recoilFloor), while recoil skills require
        // hp > max(1, recoilFloor) + onBreakCycleRecoilPeak; remaining edge cycles fall through.
        if (
          prof.onBreakPureRecoil &&
          (prof.onBreakCycleNetDrop > 0 || prof.onBreakPureBudgetGain > 0) &&
          hp <= safeBossMaxHp
        ) {
          const recoilFloor = hp >= hpFloor ? hpFloor : 1;
          const recoilThreshold =
            prof.onBreakCycleRecoilPeak > 0
              ? Math.max(1, recoilFloor) + prof.onBreakCycleRecoilPeak
              : 0;
          const safeThreshold = Math.max(
            recoilThreshold,
            prof.onBreakCycleNetHealPeak - budget,
          );
          if (hp > safeThreshold) {
            const fullHpCycles =
              prof.onBreakCycleNetDrop > 0
                ? Math.floor((hp - safeThreshold) / prof.onBreakCycleNetDrop)
                : breakCount;
            const fullBudgetCycles =
              prof.onBreakCycleNetDrop === 0 && prof.onBreakPureBudgetGain > 0
                ? budget < safeBossMaxHp
                  ? Math.ceil((safeBossMaxHp - budget) / prof.onBreakPureBudgetGain)
                  : prof.onBreakCycleHasEcho && !echoApplied
                    ? 1
                    : 0
                : breakCount;
            const skipCycles = Math.min(breakCount, fullHpCycles, fullBudgetCycles);
            if (skipCycles > 0) {
              hp -= skipCycles * prof.onBreakCycleNetDrop;
              const rawGain = skipCycles * prof.onBreakPureBudgetGain;
              if (rawGain > 0) {
                budget = Math.min(safeBossMaxHp, budget + rawGain);
                budgetGained = Math.min(safeBossMaxHp, budgetGained + rawGain);
              }
              triggersUsed = skipCycles;
              if (prof.onBreakCycleHasEcho) echoApplied = true;
            }
          }
        }
        const onBreakRuns = prof.onBreakRuns;
        for (let b = triggersUsed; b < breakCount; b += 1) {
          const prevHp = hp;
          const prevBudget = budget;
          const prevEcho: boolean = echoApplied;
          let spentRecoilBudget = false;
          let minUnpaidGap = Infinity;
          let cycleRawGain = 0;
          let cycleCanLinearDrop = true;
          let cycleMinMargin = Infinity;
          for (const run of onBreakRuns) {
            if (run.hpCost === 0) {
              if (run.healPower > 0) {
                cycleCanLinearDrop = false;
                const gain = run.healPower * run.count;
                budget = Math.min(safeBossMaxHp, budget + gain);
                cycleRawGain = Math.min(safeBossMaxHp, cycleRawGain + gain);
              }
              if (run.hasEcho && !echoApplied) {
                echoApplied = true;
              }
              continue;
            }
            if (run.healPower > run.hpCost) {
              if (hp > run.hpCost || Math.min(safeBossMaxHp, hp + budget) > run.hpCost) {
                cycleCanLinearDrop = false;
                const gain = (run.healPower - run.hpCost) * run.count;
                budget = Math.min(safeBossMaxHp, budget + gain);
                cycleRawGain = Math.min(safeBossMaxHp, cycleRawGain + gain);
                if (run.hasEcho && !echoApplied) {
                  echoApplied = true;
                }
              } else {
                const gap = run.hpCost - (hp + budget);
                if (gap < minUnpaidGap) minUnpaidGap = gap;
              }
              continue;
            }
            if (run.count > 1 && run.healPower === 0 && hp > run.hpCost) {
              const recoilFloor = hp >= hpFloor ? hpFloor : 1;
              const stopFloor = Math.max(1, recoilFloor);
              if (stopFloor > run.hpCost) {
                const margin = hp - (stopFloor + run.hpCost * run.count);
                if (margin < cycleMinMargin) cycleMinMargin = margin;
                if (margin <= 0) cycleCanLinearDrop = false;
                hp = Math.max(stopFloor, hp - run.hpCost * run.count);
                if (run.hasEcho && !echoApplied) {
                  echoApplied = true;
                }
                continue;
              }
            }
            for (let r = 0; r < run.count; r += 1) {
              let paid = true;
              if (hp <= run.hpCost) {
                const maxReachable = Math.min(safeBossMaxHp, hp + budget);
                if (maxReachable <= run.hpCost) {
                  paid = false;
                  const gap = run.hpCost - (hp + budget);
                  if (gap < minUnpaidGap) minUnpaidGap = gap;
                } else {
                  spentRecoilBudget = true;
                  cycleCanLinearDrop = false;
                  const need = run.hpCost + 1 - hp;
                  hp += need;
                  budget -= need;
                }
              }
              if (paid) {
                const recoilFloor = hp >= hpFloor ? hpFloor : 1;
                const stopFloor = Math.max(1, recoilFloor);
                const margin = hp - (stopFloor + run.hpCost);
                if (margin < cycleMinMargin) cycleMinMargin = margin;
                if (margin <= 0) cycleCanLinearDrop = false;
                hp = Math.max(stopFloor, hp - run.hpCost);
                if (run.healPower > 0) {
                  if (hp + run.healPower >= safeBossMaxHp) cycleCanLinearDrop = false;
                  hp = Math.min(safeBossMaxHp, hp + run.healPower);
                }
                if (run.hasEcho && !echoApplied) {
                  echoApplied = true;
                }
              } else {
                break;
              }
            }
          }
          if (cycleRawGain > 0) {
            budgetGained = Math.min(safeBossMaxHp, budgetGained + cycleRawGain);
          }
          if (hp === prevHp && budget === prevBudget && echoApplied === prevEcho) {
            if (cycleRawGain > 0 && budget >= safeBossMaxHp) {
              const remCycles = breakCount - (b + 1);
              if (remCycles > 0) {
                budgetGained = Math.min(safeBossMaxHp, budgetGained + remCycles * cycleRawGain);
              }
            }
            break;
          }
          triggersUsed += 1;
          // Exact O(1) constant-drop recoil cycle jump: when hp drops strictly with unchanged
          // budget and every executed recoil step stays strictly above stopFloor + hpCost
          // (while any unaffordable skill stays unaffordable as hp decreases).
          if (
            cycleCanLinearDrop &&
            hp < prevHp &&
            budget === prevBudget &&
            cycleMinMargin > 1 &&
            Number.isFinite(cycleMinMargin)
          ) {
            const deltaHp = prevHp - hp;
            const remCycles = breakCount - (b + 1);
            const jump = Math.min(remCycles, Math.floor((cycleMinMargin - 1) / deltaHp));
            if (jump > 0) {
              hp -= jump * deltaHp;
              triggersUsed += jump;
              b += jump;
            }
          }
          // Exact O(1) HP-fixed-point budget jump: when hp returned to prevHp without any
          // recoil spending budget, paid net-heal skills remain paid as budget grows, and each
          // unpaid skill stays unpaid while budget grows by <= its exact per-skill deficit gap.
          if (hp === prevHp && !spentRecoilBudget && budget > prevBudget) {
            const remCycles = breakCount - (b + 1);
            if (remCycles > 0) {
              const deltaBudget = budget - prevBudget;
              if (minUnpaidGap === Infinity) {
                if (budget < safeBossMaxHp) {
                  const needed = Math.ceil((safeBossMaxHp - budget) / deltaBudget);
                  const jump = Math.min(remCycles, needed);
                  budget = Math.min(safeBossMaxHp, budget + jump * deltaBudget);
                  triggersUsed += jump;
                }
                if (cycleRawGain > 0) {
                  budgetGained = Math.min(safeBossMaxHp, budgetGained + remCycles * cycleRawGain);
                }
                break;
              }
              if (minUnpaidGap >= deltaBudget) {
                const jump = Math.min(remCycles, Math.floor(minUnpaidGap / deltaBudget));
                if (jump > 0) {
                  budget = Math.min(safeBossMaxHp, budget + jump * deltaBudget);
                  if (cycleRawGain > 0) {
                    budgetGained = Math.min(safeBossMaxHp, budgetGained + jump * cycleRawGain);
                  }
                  triggersUsed += jump;
                  b += jump;
                }
              }
            } else {
              break;
            }
          }
        }
        out.minHp = hp;
        out.remBudget = budget;
        if (budgetGained > 0) {
          out.budgetGained = Math.min(safeBossMaxHp, out.budgetGained + budgetGained);
        }
        if (triggersUsed > 0) out.remBreaksLeft = Math.max(0, breaksLeft - triggersUsed);
        if (echoApplied) out.breakEchoApplied = true;
      };

      const applyHitToSim = (
        out: SimPhaseState,
        prof: BossPhaseProfile,
        hpFloor: number,
        opt: BossPassiveOpt | null,
        allowBreakCascade: boolean,
      ): boolean => {
        if (opt === null) return true;
        if (opt.hpCost === 0) {
          if (opt.healPower > 0) {
            if (opt.alwaysLegal) {
              out.minHp = Math.min(safeBossMaxHp, out.minHp + opt.healPower);
            } else {
              out.remBudget = Math.min(safeBossMaxHp, out.remBudget + opt.healPower);
              out.budgetGained = Math.min(safeBossMaxHp, out.budgetGained + opt.healPower);
            }
          }
          if (allowBreakCascade) applyBreaksToSim(out, prof, hpFloor, opt.breakCap);
          return true;
        }
        if (!applyRecoilToSim(out, opt.hpCost, opt.healPower, hpFloor)) return false;
        if (allowBreakCascade) applyBreaksToSim(out, prof, hpFloor, opt.breakCap);
        return true;
      };

      const simulatePhase = (
        out: SimPhaseState,
        startHp: number,
        startBudget: number,
        startBreaksLeft: number,
        hpFloor: number,
        prof: BossPhaseProfile,
        actOpt: BossActiveOpt | null,
        hitOpt: BossPassiveOpt | null,
        runOrder: 'act_then_hit' | 'hit_then_act' | 'eot_then_hit',
        enterHitOpt: BossPassiveOpt | null,
        runEnter: boolean,
        runEot: boolean,
        branchHasEcho: boolean,
        postEotSummonHeal = 0,
      ): SimPhaseState => {
        out.minHp = startHp;
        out.remBudget = startBudget;
        out.remBreaksLeft = startBreaksLeft;
        out.breakEchoApplied = false;
        out.onEnterEcho = false;
        out.feasible = false;

        if (runEnter) {
          if (enterHitOpt !== null && !applyHitToSim(out, prof, hpFloor, enterHitOpt, true)) {
            return out;
          }
          for (const enterSk of prof.onEnterSkills) {
            if (enterSk.hpCost === 0) {
              if (enterSk.healPower > 0) {
                if (enterSk.alwaysLegal) {
                  out.minHp = Math.min(safeBossMaxHp, out.minHp + enterSk.healPower);
                } else {
                  out.remBudget = Math.min(safeBossMaxHp, out.remBudget + enterSk.healPower);
                }
              }
              if (enterSk.hasEcho) out.onEnterEcho = true;
              applyBreaksToSim(out, prof, hpFloor, enterSk.breakCap);
            } else if (applyRecoilToSim(out, enterSk.hpCost, enterSk.healPower, hpFloor)) {
              if (enterSk.hasEcho) out.onEnterEcho = true;
              applyBreaksToSim(out, prof, hpFloor, enterSk.breakCap);
            }
          }
        }
        if (runOrder === 'hit_then_act') {
          if (!applyHitToSim(out, prof, hpFloor, hitOpt, true)) return out;
          if (actOpt !== null) {
            if (!applyRecoilToSim(out, actOpt.hpCost, actOpt.healPower, hpFloor)) return out;
            applyBreaksToSim(out, prof, hpFloor, actOpt.breakCap);
          }
        } else if (runOrder === 'eot_then_hit') {
          if (actOpt !== null) {
            if (!applyRecoilToSim(out, actOpt.hpCost, actOpt.healPower, hpFloor)) return out;
            applyBreaksToSim(out, prof, hpFloor, actOpt.breakCap);
          }
        } else {
          if (actOpt !== null) {
            if (!applyRecoilToSim(out, actOpt.hpCost, actOpt.healPower, hpFloor)) return out;
            applyBreaksToSim(out, prof, hpFloor, actOpt.breakCap);
          }
          if (!applyHitToSim(out, prof, hpFloor, hitOpt, true)) return out;
        }
        if (runEot) {
          let eotEchoEarned = branchHasEcho;
          for (const eotSk of prof.onTurnEndSkills) {
            if (eotSk.hpCost === 0) {
              if (eotSk.healPower > 0) {
                if (eotSk.alwaysLegal) {
                  out.minHp = Math.min(safeBossMaxHp, out.minHp + eotSk.healPower);
                } else {
                  out.remBudget = Math.min(safeBossMaxHp, out.remBudget + eotSk.healPower);
                }
              }
              if (eotSk.hasEcho) eotEchoEarned = true;
              applyBreaksToSim(out, prof, hpFloor, eotSk.breakCap);
            } else if (applyRecoilToSim(out, eotSk.hpCost, eotSk.healPower, hpFloor)) {
              if (eotSk.hasEcho) eotEchoEarned = true;
              applyBreaksToSim(out, prof, hpFloor, eotSk.breakCap);
            }
          }
          if (out.breakEchoApplied) {
            eotEchoEarned = true;
          }
          if (eotEchoEarned) {
            applyBreaksToSim(out, prof, hpFloor, 1);
          }
          // Summon `on_turn_end` executes at i >= 1 strictly AFTER Boss (i = 0) finishes its
          // own `on_turn_end` and `dischargePendingEcho` (combat.ts:3621-3730), so its heal can
          // only unlock a post-EOT depth-2 Boss `on_hit` (no depth-3 `on_break` cascade).
          if (runOrder === 'eot_then_hit') {
            if (postEotSummonHeal > 0) {
              out.remBudget = Math.min(safeBossMaxHp, out.remBudget + postEotSummonHeal);
            }
            if (!applyHitToSim(out, prof, hpFloor, hitOpt, false)) return out;
          }
        }
        out.feasible = true;
        return out;
      };

      const p2Floor = p2ThresholdHp ?? 1;
      const p3Floor = p3ThresholdHp ?? 1;
      const p1EnterHitChoices: readonly (BossPassiveOpt | null)[] = partyCanEnterDmg
        ? [null, ...p1Prof.onHitOptions]
        : [null];
      const p1UsesBreaks = p1Prof.onBreakHasEffect;
      const p2UsesBreaks = p2Prof.onBreakHasEffect;
      const p1EnterOnlyRes = simulatePhase(
        p1Out,
        safeBossMaxHp,
        0,
        p1UsesBreaks ? maxBreaks : 0,
        p2Floor,
        p1Prof,
        null,
        null,
        'act_then_hit',
        null,
        true,
        false,
        false,
      );
      const p1EnterSoloP2 =
        p1EnterOnlyRes.feasible &&
        p2ThresholdHp !== null &&
        p1ToP2Gap > 0 &&
        p1EnterOnlyRes.minHp <= p2ThresholdHp;
      if (
        !isNonAdvancingBossEv &&
        !hasT1ToP2BeforeP3 &&
        !p1EnterSoloP2 &&
        !(hadPossiblePartyReplacement && codexHasOnEnterDamage) &&
        !partyCanEnterDmg
      ) {
        return false;
      }
      let hasLegalP3Branch = false;
      // Evaluate mutually exclusive Turn-1 boss timelines (1 active skill, 1 EOT phase, 1 Turn-1 on_hit),
      // factored by phase (Stage 1 P1 -> Stage 2 P2 -> Stage 3 P3 -> exact join) with exact mid-phase
      // dominance & state deduplication so custom packs with many distinct active/on_hit/on_break skills
      // run in O((A + H) * maxBreaks) instead of Cartesian O(A * H^2 * maxBreaks^2).
      interface PhaseMidState {
        hp: number;
        budget: number;
        maxExitBudget: number;
        readonly remBreaksLeft: number;
        readonly breaksUsed: number;
        readonly flags: number;
      }
      interface P1ExitState {
        readonly actInP1: boolean;
        readonly hitInP1: boolean;
        readonly p1Echo: boolean;
        readonly p1SoloP2: boolean;
        readonly d1Pos: number;
        readonly remBudget: number;
        readonly afterP1Breaks: number;
        readonly isFullP1Cap: boolean;
        minD1: number;
      }
      interface P2ExitState {
        readonly p2Cap: number;
        readonly breaksUsed: number;
        readonly p2Echo: boolean;
        readonly p2SoloP3: boolean;
        readonly d2Pos: number;
        readonly remBudget: number;
        minD2: number;
      }

      const EMPTY_HP_COSTS: readonly number[] = [];
      const MAX_PARETO_PER_META = 8;
      const MAX_EXACT_PER_META = 16;

      const pruneParetoBuckets = <T extends { readonly remBudget: number }>(
        buckets: Map<number, T[]>,
        getD: (item: T) => number,
        makeMerged: (hiBudget: T, loD: T) => T,
      ): T[] => {
        const out: T[] = [];
        for (const list of buckets.values()) {
          if (list.length === 1) {
            out.push(list[0]!);
            continue;
          }
          list.sort((a, b) => b.remBudget - a.remBudget || getD(a) - getD(b));
          const frontier: T[] = [];
          let bestD = Infinity;
          for (const item of list) {
            const d = getD(item);
            if (d < bestD) {
              frontier.push(item);
              bestD = d;
            }
          }
          if (frontier.length <= MAX_PARETO_PER_META) {
            for (const item of frontier) out.push(item);
          } else {
            // Conservatively merge contiguous Pareto chunks into MAX_PARETO_PER_META envelopes
            // (max remBudget, min d within each slice) — zero false rejections.
            const n = frontier.length;
            for (let g = 0; g < MAX_PARETO_PER_META; g += 1) {
              const start = Math.floor((g * n) / MAX_PARETO_PER_META);
              const end = Math.floor(((g + 1) * n) / MAX_PARETO_PER_META) - 1;
              out.push(
                start === end ? frontier[start]! : makeMerged(frontier[start]!, frontier[end]!),
              );
            }
          }
        }
        return out;
      };

      const collectPrunedMidStates = (
        hpFloor: number,
        remainingActionDrop: number,
        prof: BossPhaseProfile,
        allowRemainingBreaks: boolean,
        nextStepThresholds: readonly number[] | null,
        emit: (
          push: (
            hp: number,
            budget: number,
            maxExitBudget: number,
            remBreaksLeft: number,
            breaksUsed: number,
            flags: number,
          ) => void,
        ) => void,
        nextStepExtraBudget = 0,
      ): PhaseMidState[] => {
        const domMap = new Map<number, PhaseMidState>();
        const domIntervalMap = new Map<string, PhaseMidState>();
        const exactByHpMap = new Map<number, PhaseMidState>();
        const exactBuckets = new Map<number, PhaseMidState[]>();
        const outList: PhaseMidState[] = [];
        const brkCycleCost = allowRemainingBreaks ? prof.onBreakSumHpCost : 0;
        const floorWithBreaks = Math.max(1, hpFloor) + remainingActionDrop;
        const push = (
          hp: number,
          budget: number,
          rawMaxExitBudget: number,
          remBreaksLeft: number,
          breaksUsed: number,
          flags: number,
        ): void => {
          const maxExitBudget = Math.min(budget, rawMaxExitBudget);
          const meta = (remBreaksLeft << 9) | (breaksUsed << 3) | flags;
          const hasRemainingBreakCost = remBreaksLeft > 0 && brkCycleCost > 0;
          const breaksInvariantAboveFloor = hp >= hpFloor && hpFloor > prof.maxOnBreakHpCost;
          if ((!hasRemainingBreakCost || breaksInvariantAboveFloor) && nextStepThresholds !== null) {
            // Exact affordability-interval dominance for single remaining step:
            // binary-search smallest threshold >= hp; if budget + extra cannot bridge that
            // threshold, every hp in this interval has the exact same affordable subset & zero
            // budget spend, and applyRecoilToSim (plus invariant breaks above hpFloor) is
            // monotonically non-decreasing in hp.
            let lo = 0;
            let hi = nextStepThresholds.length;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (nextStepThresholds[mid]! < hp) {
                lo = mid + 1;
              } else {
                hi = mid;
              }
            }
            const canBridgeWithBudget =
              lo < nextStepThresholds.length &&
              nextStepThresholds[lo]! < Math.min(safeBossMaxHp, hp + budget + nextStepExtraBudget);
            if (!canBridgeWithBudget) {
              if (lo === nextStepThresholds.length) {
                const domKey = budget * 32768 + meta;
                const prev = domMap.get(domKey);
                if (prev === undefined) {
                  const st: PhaseMidState = {
                    hp,
                    budget,
                    maxExitBudget,
                    remBreaksLeft,
                    breaksUsed,
                    flags,
                  };
                  domMap.set(domKey, st);
                  outList.push(st);
                } else {
                  if (hp < prev.hp) prev.hp = hp;
                  if (maxExitBudget > prev.maxExitBudget) prev.maxExitBudget = maxExitBudget;
                }
              } else {
                const ivKey = `${budget}|${lo}|${meta}`;
                const prev = domIntervalMap.get(ivKey);
                if (prev === undefined) {
                  const st: PhaseMidState = {
                    hp,
                    budget,
                    maxExitBudget,
                    remBreaksLeft,
                    breaksUsed,
                    flags,
                  };
                  domIntervalMap.set(ivKey, st);
                  outList.push(st);
                } else {
                  if (hp < prev.hp) prev.hp = hp;
                  if (maxExitBudget > prev.maxExitBudget) prev.maxExitBudget = maxExitBudget;
                }
              }
              return;
            }
          } else {
            // Without remaining break cost, applyRecoilToSim is monotonic across hpFloor so
            // hp > remainingActionDrop guarantees zero affordability failures / zero budget spend.
            const safeDomThreshold = hasRemainingBreakCost
              ? floorWithBreaks + remBreaksLeft * brkCycleCost
              : remainingActionDrop;
            if (hp > safeDomThreshold) {
              const domKey = budget * 32768 + meta;
              const prev = domMap.get(domKey);
              if (prev === undefined) {
                const st: PhaseMidState = {
                  hp,
                  budget,
                  maxExitBudget,
                  remBreaksLeft,
                  breaksUsed,
                  flags,
                };
                domMap.set(domKey, st);
                outList.push(st);
              } else {
                if (hp < prev.hp) prev.hp = hp;
                if (maxExitBudget > prev.maxExitBudget) prev.maxExitBudget = maxExitBudget;
              }
              return;
            }
          }
          // Deduplicate exact states by (hp, meta, hpFloorSide) keeping max(budget, maxExitBudget),
          // then bound per-(meta, hpFloorSide) bucket via conservative same-side envelope merging.
          const bucketKey = (meta << 1) | (hp >= hpFloor ? 1 : 0);
          const hpKey = hp * 65536 + bucketKey;
          const prevExact = exactByHpMap.get(hpKey);
          if (prevExact === undefined) {
            const st: PhaseMidState = {
              hp,
              budget,
              maxExitBudget,
              remBreaksLeft,
              breaksUsed,
              flags,
            };
            exactByHpMap.set(hpKey, st);
            let bucket = exactBuckets.get(bucketKey);
            if (bucket === undefined) {
              bucket = [];
              exactBuckets.set(bucketKey, bucket);
            }
            bucket.push(st);
          } else {
            if (budget > prevExact.budget) prevExact.budget = budget;
            if (maxExitBudget > prevExact.maxExitBudget) prevExact.maxExitBudget = maxExitBudget;
          }
        };
        emit(push);
        for (const list of exactBuckets.values()) {
          if (list.length <= MAX_EXACT_PER_META) {
            for (const st of list) outList.push(st);
            continue;
          }
          list.sort((a, b) => a.hp - b.hp);
          const n = list.length;
          for (let g = 0; g < MAX_EXACT_PER_META; g += 1) {
            const start = Math.floor((g * n) / MAX_EXACT_PER_META);
            const end = Math.floor(((g + 1) * n) / MAX_EXACT_PER_META) - 1;
            const first = list[start]!;
            if (start === end) {
              outList.push(first);
              continue;
            }
            const hpLo = first.hp;
            let maxBudget = first.budget;
            let maxExitBudget = first.maxExitBudget;
            let maxReach = Math.min(safeBossMaxHp, hpLo + first.budget);
            for (let k = start + 1; k <= end; k += 1) {
              const item = list[k]!;
              if (item.budget > maxBudget) maxBudget = item.budget;
              if (item.maxExitBudget > maxExitBudget) maxExitBudget = item.maxExitBudget;
              const reach = Math.min(safeBossMaxHp, item.hp + item.budget);
              if (reach > maxReach) maxReach = reach;
            }
            // Within-phase envelope keeps hpLo (never inflates d1/d2) and conservative intra-phase
            // budget covering maxReach, while maxExitBudget strictly clamps any synthetic delta
            // before leaving this phase.
            const envBudget = Math.min(safeBossMaxHp, Math.max(maxBudget, maxReach - hpLo));
            outList.push({
              hp: hpLo,
              budget: envBudget,
              maxExitBudget,
              remBreaksLeft: first.remBreaksLeft,
              breaksUsed: first.breaksUsed,
              flags: first.flags,
            });
          }
        }
        return outList;
      };

      const applyEotToSim = (
        out: SimPhaseState,
        prof: BossPhaseProfile,
        hpFloor: number,
        branchHasEcho: boolean,
      ): void => {
        let eotEchoEarned = branchHasEcho;
        for (const eotSk of prof.onTurnEndSkills) {
          if (eotSk.hpCost === 0) {
            if (eotSk.healPower > 0) {
              if (eotSk.alwaysLegal) {
                out.minHp = Math.min(safeBossMaxHp, out.minHp + eotSk.healPower);
              } else {
                out.remBudget = Math.min(safeBossMaxHp, out.remBudget + eotSk.healPower);
                out.budgetGained = Math.min(safeBossMaxHp, out.budgetGained + eotSk.healPower);
              }
            }
            if (eotSk.hasEcho) eotEchoEarned = true;
            applyBreaksToSim(out, prof, hpFloor, eotSk.breakCap);
          } else if (applyRecoilToSim(out, eotSk.hpCost, eotSk.healPower, hpFloor)) {
            if (eotSk.hasEcho) eotEchoEarned = true;
            applyBreaksToSim(out, prof, hpFloor, eotSk.breakCap);
          }
        }
        if (out.breakEchoApplied) {
          eotEchoEarned = true;
        }
        if (eotEchoEarned) {
          applyBreaksToSim(out, prof, hpFloor, 1);
        }
      };

      let phaseCapHitZeroBreaks = false;

      const stepActStates = (
        states: readonly PhaseMidState[],
        prof: BossPhaseProfile,
        hpFloor: number,
        remainingActionDropAfter: number,
        keepBreakEcho: boolean,
        allowRemainingBreaksAfter: boolean,
        nextStepThresholds: readonly number[] | null,
        nextStepExtraBudget = 0,
      ): PhaseMidState[] =>
        collectPrunedMidStates(
          hpFloor,
          remainingActionDropAfter,
          prof,
          allowRemainingBreaksAfter,
          nextStepThresholds,
          (push) => {
            for (const s of states) {
              for (const actOpt of prof.activeOptions) {
                p1Out.minHp = s.hp;
                p1Out.remBudget = s.budget;
                p1Out.budgetGained = 0;
                p1Out.remBreaksLeft = s.remBreaksLeft;
                p1Out.breakEchoApplied = (s.flags & 2) !== 0;
                if (!applyRecoilToSim(p1Out, actOpt.hpCost, actOpt.healPower, hpFloor)) {
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  continue;
                }
                applyBreaksToSim(p1Out, prof, hpFloor, actOpt.breakCap);
                if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
                const nextFlags =
                  (s.flags & ~2) |
                  (actOpt.hasEcho ? 1 : 0) |
                  (keepBreakEcho && p1Out.breakEchoApplied ? 2 : 0);
                const nextMaxExitBudget = Math.min(
                  p1Out.remBudget,
                  s.maxExitBudget + p1Out.budgetGained,
                );
                push(
                  p1Out.minHp,
                  p1Out.remBudget,
                  nextMaxExitBudget,
                  p1Out.remBreaksLeft,
                  nextBreaksUsed,
                  nextFlags,
                );
              }
            }
          },
          nextStepExtraBudget,
        );

      const stepHitStates = (
        states: readonly PhaseMidState[],
        prof: BossPhaseProfile,
        hpFloor: number,
        hitChoices: readonly (BossPassiveOpt | null)[],
        allowBreakCascade: boolean,
        remainingActionDropAfter: number,
        keepBreakEcho: boolean,
        addHitEcho: boolean,
        allowRemainingBreaksAfter: boolean,
        nextStepThresholds: readonly number[] | null,
      ): PhaseMidState[] =>
        collectPrunedMidStates(
          hpFloor,
          remainingActionDropAfter,
          prof,
          allowRemainingBreaksAfter,
          nextStepThresholds,
          (push) => {
            for (const s of states) {
              for (const hitOpt of hitChoices) {
                p1Out.minHp = s.hp;
                p1Out.remBudget = s.budget;
                p1Out.budgetGained = 0;
                p1Out.remBreaksLeft = s.remBreaksLeft;
                p1Out.breakEchoApplied = (s.flags & 2) !== 0;
                if (!applyHitToSim(p1Out, prof, hpFloor, hitOpt, allowBreakCascade)) {
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  continue;
                }
                if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
                const nextFlags =
                  (s.flags & ~2) |
                  (addHitEcho && (hitOpt?.hasEcho ?? false) ? 1 : 0) |
                  (keepBreakEcho && p1Out.breakEchoApplied ? 2 : 0);
                const nextMaxExitBudget = Math.min(
                  p1Out.remBudget,
                  s.maxExitBudget + p1Out.budgetGained,
                );
                push(
                  p1Out.minHp,
                  p1Out.remBudget,
                  nextMaxExitBudget,
                  p1Out.remBreaksLeft,
                  nextBreaksUsed,
                  nextFlags,
                );
              }
            }
          },
        );

      // Stage 1 (P1): precompute minimal-d1 exit states across all 4 (actInP1, hitInP1) modes,
      // iterating p1Cap with exact global saturation exit once no path reaches remBreaksLeft === 0.
      const p1SplitBreaksPossible =
        p1UsesBreaks && (p2UsesBreaks || p3Prof.onBreakHasEffect);
      const p1CapStart = p1SplitBreaksPossible ? 0 : p1UsesBreaks ? maxBreaks : 0;
      const p1CapEnd = p1UsesBreaks ? maxBreaks : 0;
      const hasExactPhaseThresholds = p2ThresholdHp !== null && p3ThresholdHp !== null;
      const p1ExitMap = new Map<number, P1ExitState>();
      const p1ExitByMeta = new Map<number, P1ExitState[]>();
      const p1HitChoicesAll: readonly (BossPassiveOpt | null)[] = [null, ...p1Prof.onHitOptions];

      const recordP1ExitWithFullCap = (
        actInP1: boolean,
        hitInP1: boolean,
        hp: number,
        budget: number,
        breaksUsed: number,
        flags: number,
        isFullP1Cap: boolean,
      ): void => {
        const p1PlayerHit = hitInP1 || (flags & 4) !== 0;
        const p1SoloP2 =
          !p1PlayerHit &&
          p2ThresholdHp !== null &&
          p1ToP2Gap > 0 &&
          hp <= p2ThresholdHp;
        if (!isNonAdvancingBossEv && !hasBossDamageBeforeP2 && !p1SoloP2) {
          return;
        }
        const d1Raw = p2ThresholdHp !== null ? Math.max(0, hp - p2ThresholdHp) : 0;
        const d1 = p1PlayerHit ? Math.max(1, d1Raw) : d1Raw;
        if (hasExactPhaseThresholds && d1 > dmgDealtNow) {
          return;
        }
        const afterP1Breaks = Math.max(0, maxBreaks - breaksUsed);
        const p1Echo = (flags & 1) !== 0;
        const d1Pos = d1 > 0 ? 1 : 0;
        const meta =
          (afterP1Breaks << 6) |
          (actInP1 ? 32 : 0) |
          (hitInP1 ? 16 : 0) |
          (p1Echo ? 8 : 0) |
          (p1SoloP2 ? 4 : 0) |
          (d1Pos << 1) |
          (isFullP1Cap ? 1 : 0);
        const key = budget * 4096 + meta;
        const prev = p1ExitMap.get(key);
        if (prev === undefined) {
          const entry: P1ExitState = {
            actInP1,
            hitInP1,
            p1Echo,
            p1SoloP2,
            d1Pos,
            remBudget: budget,
            afterP1Breaks,
            isFullP1Cap,
            minD1: d1,
          };
          p1ExitMap.set(key, entry);
          let bucket = p1ExitByMeta.get(meta);
          if (bucket === undefined) {
            bucket = [];
            p1ExitByMeta.set(meta, bucket);
          }
          bucket.push(entry);
        } else if (d1 < prev.minD1) {
          prev.minD1 = d1;
        }
      };

      for (let p1Cap = p1CapStart; p1Cap <= p1CapEnd; p1Cap += 1) {
        phaseCapHitZeroBreaks = p1Cap === 0;
        const capExitMap = new Map<
          number,
          {
            readonly actInP1: boolean;
            readonly hitInP1: boolean;
            hp: number;
            readonly budget: number;
            readonly breaksUsed: number;
            readonly flags: number;
          }
        >();
        const pushCapExit = (
          actInP1: boolean,
          hitInP1: boolean,
          hp: number,
          budget: number,
          breaksUsed: number,
          remBreaksLeft: number,
          flags: number,
        ): void => {
          if (remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
          const capMeta =
            (breaksUsed << 5) | (flags << 2) | (actInP1 ? 2 : 0) | (hitInP1 ? 1 : 0);
          const capKey = budget * 2048 + capMeta;
          const prev = capExitMap.get(capKey);
          if (prev === undefined) {
            capExitMap.set(capKey, { actInP1, hitInP1, hp, budget, breaksUsed, flags });
          } else if (hp < prev.hp) {
            prev.hp = hp;
          }
        };

        const p1PostEnterStates = collectPrunedMidStates(
          p2Floor,
          p1Prof.maxActiveHpCost + p1Prof.maxOnHitHpCost,
          p1Prof,
          true,
          null,
          (push) => {
            for (const enterHitOpt of p1EnterHitChoices) {
              const enterHitFlag = enterHitOpt !== null ? 4 : 0;
              const enterHitEchoFlag = enterHitOpt?.hasEcho === true ? 1 : 0;
              p1Out.minHp = safeBossMaxHp;
              p1Out.remBudget = nonSummonAddsHealMax;
              p1Out.budgetGained = 0;
              p1Out.remBreaksLeft = p1Cap;
              p1Out.breakEchoApplied = false;
              p1Out.onEnterEcho = false;
              if (
                enterHitOpt !== null &&
                !applyHitToSim(p1Out, p1Prof, p2Floor, enterHitOpt, true)
              ) {
                if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                continue;
              }
              for (const enterSk of p1Prof.onEnterSkills) {
                if (enterSk.hpCost === 0) {
                  if (enterSk.healPower > 0) {
                    if (enterSk.alwaysLegal) {
                      p1Out.minHp = Math.min(safeBossMaxHp, p1Out.minHp + enterSk.healPower);
                    } else {
                      p1Out.remBudget = Math.min(
                        safeBossMaxHp,
                        p1Out.remBudget + enterSk.healPower,
                      );
                    }
                  }
                  if (enterSk.hasEcho) p1Out.onEnterEcho = true;
                  applyBreaksToSim(p1Out, p1Prof, p2Floor, enterSk.breakCap);
                } else if (applyRecoilToSim(p1Out, enterSk.hpCost, enterSk.healPower, p2Floor)) {
                  if (enterSk.hasEcho) p1Out.onEnterEcho = true;
                  applyBreaksToSim(p1Out, p1Prof, p2Floor, enterSk.breakCap);
                }
              }
              if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
              const breaksUsed = p1Cap - p1Out.remBreaksLeft;
              const flags = enterHitFlag | enterHitEchoFlag | (p1Out.onEnterEcho ? 1 : 0);
              push(
                p1Out.minHp,
                p1Out.remBudget,
                p1Out.remBudget,
                p1Out.remBreaksLeft,
                breaksUsed,
                flags,
              );
            }
          },
        );

        for (const s of p1PostEnterStates) {
          pushCapExit(false, false, s.hp, s.maxExitBudget, s.breaksUsed, s.remBreaksLeft, s.flags);
        }
        const p1AfterActStates = stepActStates(
          p1PostEnterStates,
          p1Prof,
          p2Floor,
          p1Prof.maxOnHitHpCost,
          false,
          true,
          p1Prof.onHitHpCosts,
        );
        for (const s of p1AfterActStates) {
          pushCapExit(true, false, s.hp, s.maxExitBudget, s.breaksUsed, s.remBreaksLeft, s.flags);
        }
        const p1AfterHitStates = stepHitStates(
          p1PostEnterStates,
          p1Prof,
          p2Floor,
          p1HitChoicesAll,
          true,
          p1Prof.maxActiveHpCost,
          false,
          true,
          true,
          p1Prof.activeHpCosts,
        );
        for (const s of p1AfterHitStates) {
          pushCapExit(false, true, s.hp, s.maxExitBudget, s.breaksUsed, s.remBreaksLeft, s.flags);
        }
        for (const s of p1AfterActStates) {
          for (const hitOpt of p1HitChoicesAll) {
            p1Out.minHp = s.hp;
            p1Out.remBudget = s.budget;
            p1Out.budgetGained = 0;
            p1Out.remBreaksLeft = s.remBreaksLeft;
            p1Out.breakEchoApplied = false;
            if (!applyHitToSim(p1Out, p1Prof, p2Floor, hitOpt, true)) {
              if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
              continue;
            }
            const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
            const nextFlags = s.flags | (hitOpt?.hasEcho === true ? 1 : 0);
            const exitBudget = Math.min(p1Out.remBudget, s.maxExitBudget + p1Out.budgetGained);
            pushCapExit(
              true,
              true,
              p1Out.minHp,
              exitBudget,
              nextBreaksUsed,
              p1Out.remBreaksLeft,
              nextFlags,
            );
          }
        }
        for (const s of p1AfterHitStates) {
          for (const actOpt of p1Prof.activeOptions) {
            p1Out.minHp = s.hp;
            p1Out.remBudget = s.budget;
            p1Out.budgetGained = 0;
            p1Out.remBreaksLeft = s.remBreaksLeft;
            p1Out.breakEchoApplied = false;
            if (!applyRecoilToSim(p1Out, actOpt.hpCost, actOpt.healPower, p2Floor)) {
              if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
              continue;
            }
            applyBreaksToSim(p1Out, p1Prof, p2Floor, actOpt.breakCap);
            const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
            const nextFlags = s.flags | (actOpt.hasEcho ? 1 : 0);
            const exitBudget = Math.min(p1Out.remBudget, s.maxExitBudget + p1Out.budgetGained);
            pushCapExit(
              true,
              true,
              p1Out.minHp,
              exitBudget,
              nextBreaksUsed,
              p1Out.remBreaksLeft,
              nextFlags,
            );
          }
        }
        const saturatedForAllHigherCaps = p1Cap > p1CapStart && !phaseCapHitZeroBreaks;
        const isFullCap = p1Cap === p1CapEnd || saturatedForAllHigherCaps;
        for (const ex of capExitMap.values()) {
          recordP1ExitWithFullCap(
            ex.actInP1,
            ex.hitInP1,
            ex.hp,
            ex.budget,
            ex.breaksUsed,
            ex.flags,
            isFullCap,
          );
        }
        if (saturatedForAllHigherCaps) break;
      }
      const p1ExitList = pruneParetoBuckets(
        p1ExitByMeta,
        (e) => e.minD1,
        (hi, lo) => ({ ...hi, minD1: lo.minD1 }),
      );

      // Stage 2 (P2) memoized transition builder per (p2StartBudget, p2EotSummonHeal, actInP2, hitInP2, eotInP2, p1Echo),
      // iterating p2Cap with exact global saturation exit and indexing directly by p2Cap (0..p2CapUpper).
      const p2StartHp = p2ThresholdHp ?? safeBossMaxHp;
      const p2CapUpper = p2UsesBreaks ? maxBreaks : 0;
      const p2HitChoicesAll: readonly (BossPassiveOpt | null)[] = [null, ...p2Prof.onHitOptions];
      const p2EotHitChoices: readonly BossPassiveOpt[] = p2Prof.onHitOptions.filter(
        (opt) => opt.hpCost > 0,
      );
      interface P2CapCacheEntry {
        readonly byCap: (readonly P2ExitState[])[];
        computedUpTo: number;
      }
      const p2Cache = new Map<string, P2CapCacheEntry>();

      const getP2ExitsByCap = (
        p2StartBudget: number,
        p2EotSummonHeal: number,
        actInP2: boolean,
        hitInP2: boolean,
        eotInP2: boolean,
        p1EchoForEot: boolean,
        maxCapNeeded: number,
      ): readonly (readonly P2ExitState[])[] => {
        const targetCap = Math.min(p2CapUpper, Math.max(0, maxCapNeeded));
        const effP1Echo = eotInP2 && p1EchoForEot;
        const allowEotThenHit =
          eotInP2 &&
          hitInP2 &&
          partyHasOnHitDamage &&
          hasSummonEotCounter &&
          p2EotHitChoices.length > 0;
        const effPostEotHeal = allowEotThenHit ? p2EotSummonHeal : 0;
        const cacheKey = `${p2StartBudget}|${effPostEotHeal}|${actInP2 ? 1 : 0}|${hitInP2 ? 1 : 0}|${eotInP2 ? 1 : 0}|${effP1Echo ? 1 : 0}`;
        let entry = p2Cache.get(cacheKey);
        if (entry !== undefined && entry.computedUpTo >= targetCap) return entry.byCap;
        if (entry === undefined) {
          entry = { byCap: new Array(p2CapUpper + 1), computedUpTo: -1 };
          p2Cache.set(cacheKey, entry);
        }
        const byCap = entry.byCap;

        const eotDrop = eotInP2 ? p2Prof.onTurnEndSumHpCost : 0;
        const p2EotNextThresholds =
          !eotInP2 || p2Prof.onTurnEndSkills.length === 0 ? EMPTY_HP_COSTS : null;

        for (let p2Cap = entry.computedUpTo + 1; p2Cap <= targetCap; p2Cap += 1) {
          phaseCapHitZeroBreaks = p2Cap === 0;
          const initStates: readonly PhaseMidState[] = [
            {
              hp: p2StartHp,
              budget: p2StartBudget,
              maxExitBudget: p2StartBudget,
              remBreaksLeft: p2Cap,
              breaksUsed: 0,
              flags: 0,
            },
          ];

          const p2ExitMap = new Map<number, P2ExitState>();
          const p2ExitByMeta = new Map<number, P2ExitState[]>();
          const recordP2Exit = (
            hp: number,
            budget: number,
            breaksUsed: number,
            remBreaksLeft: number,
            p2Echo: boolean,
          ): void => {
            if (remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
            const p2SoloP3 =
              !hitInP2 &&
              p3ThresholdHp !== null &&
              p2ToP3Gap > 0 &&
              hp <= p3ThresholdHp;
            if (!isNonAdvancingBossEv && !hasBossDamageInP2BeforeP3 && !p2SoloP3) {
              return;
            }
            const d2Raw = p3ThresholdHp !== null ? Math.max(0, hp - p3ThresholdHp) : 0;
            const d2 = hitInP2 ? Math.max(1, d2Raw) : d2Raw;
            if (hasExactPhaseThresholds && d2 > dmgDealtNow) {
              return;
            }
            const d2Pos = d2 > 0 ? 1 : 0;
            const outP2Echo = !eotInP2 && p2Echo;
            const meta =
              (breaksUsed << 3) |
              (outP2Echo ? 4 : 0) |
              (p2SoloP3 ? 2 : 0) |
              d2Pos;
            const key = budget * 512 + meta;
            const prev = p2ExitMap.get(key);
            if (prev === undefined) {
              const entry: P2ExitState = {
                p2Cap,
                breaksUsed,
                p2Echo: outP2Echo,
                p2SoloP3,
                d2Pos,
                remBudget: budget,
                minD2: d2,
              };
              p2ExitMap.set(key, entry);
              let bucket = p2ExitByMeta.get(meta);
              if (bucket === undefined) {
                bucket = [];
                p2ExitByMeta.set(meta, bucket);
              }
              bucket.push(entry);
            } else if (d2 < prev.minD2) {
              prev.minD2 = d2;
            }
          };

          const finalizeNormalP2States = (states: readonly PhaseMidState[]): void => {
            for (const s of states) {
              if (!eotInP2) {
                recordP2Exit(
                  s.hp,
                  s.maxExitBudget,
                  s.breaksUsed,
                  s.remBreaksLeft,
                  (s.flags & 1) !== 0,
                );
                continue;
              }
              p1Out.minHp = s.hp;
              p1Out.remBudget = s.budget;
              p1Out.budgetGained = 0;
              p1Out.remBreaksLeft = s.remBreaksLeft;
              p1Out.breakEchoApplied = (s.flags & 2) !== 0;
              applyEotToSim(p1Out, p2Prof, p3Floor, effP1Echo || (s.flags & 1) !== 0);
              const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
              const exitBudget = Math.min(p1Out.remBudget, s.maxExitBudget + p1Out.budgetGained);
              recordP2Exit(
                p1Out.minHp,
                exitBudget,
                nextBreaksUsed,
                p1Out.remBreaksLeft,
                false,
              );
            }
          };

          let afterActForP2: readonly PhaseMidState[] = initStates;
          if (actInP2 && hitInP2) {
            afterActForP2 = stepActStates(
              initStates,
              p2Prof,
              p3Floor,
              p2Prof.maxOnHitHpCost + eotDrop,
              eotInP2,
              true,
              eotDrop === 0 ? p2Prof.onHitHpCosts : null,
              allowEotThenHit
                ? Math.min(
                    safeBossMaxHp,
                    effPostEotHeal +
                      p2Prof.onTurnEndSumHealPower +
                      (p2Cap > 0 ? p2Cap * p2Prof.onBreakPureBudgetGain : 0),
                  )
                : 0,
            );
            const afterActThenHit = stepHitStates(
              afterActForP2,
              p2Prof,
              p3Floor,
              p2HitChoicesAll,
              true,
              eotDrop,
              eotInP2,
              true,
              true,
              p2EotNextThresholds,
            );
            finalizeNormalP2States(afterActThenHit);

            const afterHit = stepHitStates(
              initStates,
              p2Prof,
              p3Floor,
              p2HitChoicesAll,
              true,
              p2Prof.maxActiveHpCost + eotDrop,
              eotInP2,
              true,
              true,
              eotDrop === 0 ? p2Prof.activeHpCosts : null,
            );
            const afterHitThenAct = stepActStates(
              afterHit,
              p2Prof,
              p3Floor,
              eotDrop,
              eotInP2,
              true,
              p2EotNextThresholds,
            );
            finalizeNormalP2States(afterHitThenAct);
          } else if (actInP2) {
            afterActForP2 = stepActStates(
              initStates,
              p2Prof,
              p3Floor,
              eotDrop,
              eotInP2,
              true,
              p2EotNextThresholds,
            );
            finalizeNormalP2States(afterActForP2);
          } else if (hitInP2) {
            const afterHit = stepHitStates(
              initStates,
              p2Prof,
              p3Floor,
              p2HitChoicesAll,
              true,
              eotDrop,
              eotInP2,
              true,
              true,
              p2EotNextThresholds,
            );
            finalizeNormalP2States(afterHit);
          } else {
            finalizeNormalP2States(initStates);
          }

          if (allowEotThenHit) {
            const postEotStates = collectPrunedMidStates(
              p3Floor,
              p2Prof.maxOnHitHpCost,
              p2Prof,
              false,
              p2Prof.onHitHpCosts,
              (push) => {
                for (const s of afterActForP2) {
                  p1Out.minHp = s.hp;
                  p1Out.remBudget = s.budget;
                  p1Out.budgetGained = 0;
                  p1Out.remBreaksLeft = s.remBreaksLeft;
                  p1Out.breakEchoApplied = (s.flags & 2) !== 0;
                  applyEotToSim(p1Out, p2Prof, p3Floor, effP1Echo || (s.flags & 1) !== 0);
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
                  const nextBudget =
                    effPostEotHeal > 0
                      ? Math.min(safeBossMaxHp, p1Out.remBudget + effPostEotHeal)
                      : p1Out.remBudget;
                  const nextMaxExitBudget = Math.min(
                    nextBudget,
                    s.maxExitBudget + p1Out.budgetGained + effPostEotHeal,
                  );
                  push(
                    p1Out.minHp,
                    nextBudget,
                    nextMaxExitBudget,
                    p1Out.remBreaksLeft,
                    nextBreaksUsed,
                    0,
                  );
                }
              },
            );
            for (const s of postEotStates) {
              for (const hitOpt of p2EotHitChoices) {
                p1Out.minHp = s.hp;
                p1Out.remBudget = s.budget;
                p1Out.budgetGained = 0;
                p1Out.remBreaksLeft = s.remBreaksLeft;
                p1Out.breakEchoApplied = false;
                if (!applyHitToSim(p1Out, p2Prof, p3Floor, hitOpt, false)) {
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  continue;
                }
                const exitBudget = Math.min(p1Out.remBudget, s.maxExitBudget + p1Out.budgetGained);
                recordP2Exit(p1Out.minHp, exitBudget, s.breaksUsed, s.remBreaksLeft, false);
              }
            }
          }

          const prunedCap = pruneParetoBuckets(
            p2ExitByMeta,
            (e) => e.minD2,
            (hi, lo) => ({ ...hi, minD2: lo.minD2 }),
          );
          byCap[p2Cap] = prunedCap;
          entry.computedUpTo = p2Cap;
          if (p2Cap > 0 && !phaseCapHitZeroBreaks) {
            for (let c = p2Cap + 1; c <= p2CapUpper; c += 1) {
              byCap[c] = prunedCap;
            }
            entry.computedUpTo = p2CapUpper;
            break;
          }
        }
        return byCap;
      };

      // Stage 3 (P3) memoized min-HP table per (p3StartBudget, p3EotSummonHeal, actInP3, hitInP3, priorEcho) -> Int32Array[p3Cap],
      // iterating p3Cap with exact global saturation exit.
      const p3StartHp = p3ThresholdHp ?? safeBossMaxHp;
      const p3CapUpper = p3Prof.onBreakHasEffect ? maxBreaks : 0;
      const p3HitChoicesAll: readonly (BossPassiveOpt | null)[] = [null, ...p3Prof.onHitOptions];
      const p3EotHitChoices: readonly BossPassiveOpt[] = p3Prof.onHitOptions.filter(
        (opt) => opt.hpCost > 0,
      );
      interface P3CapCacheEntry {
        readonly minHpByCap: Int32Array;
        computedUpTo: number;
      }
      const p3Cache = new Map<string, P3CapCacheEntry>();

      const getP3MinHpTable = (
        p3StartBudget: number,
        p3EotSummonHeal: number,
        actInP3: boolean,
        hitInP3: boolean,
        priorEcho: boolean,
        maxCapNeeded: number,
      ): Int32Array => {
        const targetCap = Math.min(p3CapUpper, Math.max(0, maxCapNeeded));
        const allowEotThenHit =
          hitInP3 && partyHasOnHitDamage && hasSummonEotCounter && p3EotHitChoices.length > 0;
        const effPostEotHeal = allowEotThenHit ? p3EotSummonHeal : 0;
        const cacheKey = `${p3StartBudget}|${effPostEotHeal}|${actInP3 ? 1 : 0}|${hitInP3 ? 1 : 0}|${priorEcho ? 1 : 0}`;
        let entry = p3Cache.get(cacheKey);
        if (entry !== undefined && entry.computedUpTo >= targetCap) return entry.minHpByCap;
        if (entry === undefined) {
          const minHpByCap = new Int32Array(p3CapUpper + 1);
          minHpByCap.fill(-1);
          entry = { minHpByCap, computedUpTo: -1 };
          p3Cache.set(cacheKey, entry);
        }
        const minHpByCap = entry.minHpByCap;
        const eotDrop = p3Prof.onTurnEndSumHpCost;
        const p3EotNextThresholds = p3Prof.onTurnEndSkills.length === 0 ? EMPTY_HP_COSTS : null;

        for (let p3Cap = entry.computedUpTo + 1; p3Cap <= targetCap; p3Cap += 1) {
          phaseCapHitZeroBreaks = p3Cap === 0;
          let capMinHp = -1;
          const recordCapHp = (hp: number, remBreaksLeft: number): void => {
            if (remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
            if (capMinHp === -1 || hp < capMinHp) {
              capMinHp = hp;
            }
          };

          const initStates: readonly PhaseMidState[] = [
            {
              hp: p3StartHp,
              budget: p3StartBudget,
              maxExitBudget: p3StartBudget,
              remBreaksLeft: p3Cap,
              breaksUsed: 0,
              flags: 0,
            },
          ];
          const finalizeNormalP3States = (states: readonly PhaseMidState[]): void => {
            for (const s of states) {
              p1Out.minHp = s.hp;
              p1Out.remBudget = s.budget;
              p1Out.budgetGained = 0;
              p1Out.remBreaksLeft = s.remBreaksLeft;
              p1Out.breakEchoApplied = (s.flags & 2) !== 0;
              applyEotToSim(p1Out, p3Prof, 1, priorEcho || (s.flags & 1) !== 0);
              recordCapHp(p1Out.minHp, p1Out.remBreaksLeft);
            }
          };

          let afterActForP3: readonly PhaseMidState[] = initStates;
          if (actInP3 && hitInP3) {
            afterActForP3 = stepActStates(
              initStates,
              p3Prof,
              1,
              p3Prof.maxOnHitHpCost + eotDrop,
              true,
              true,
              eotDrop === 0 ? p3Prof.onHitHpCosts : null,
              allowEotThenHit
                ? Math.min(
                    safeBossMaxHp,
                    effPostEotHeal +
                      p3Prof.onTurnEndSumHealPower +
                      (p3Cap > 0 ? p3Cap * p3Prof.onBreakPureBudgetGain : 0),
                  )
                : 0,
            );
            const afterActThenHit = stepHitStates(
              afterActForP3,
              p3Prof,
              1,
              p3HitChoicesAll,
              true,
              eotDrop,
              true,
              true,
              true,
              p3EotNextThresholds,
            );
            finalizeNormalP3States(afterActThenHit);

            const afterHit = stepHitStates(
              initStates,
              p3Prof,
              1,
              p3HitChoicesAll,
              true,
              p3Prof.maxActiveHpCost + eotDrop,
              true,
              true,
              true,
              eotDrop === 0 ? p3Prof.activeHpCosts : null,
            );
            const afterHitThenAct = stepActStates(
              afterHit,
              p3Prof,
              1,
              eotDrop,
              true,
              true,
              p3EotNextThresholds,
            );
            finalizeNormalP3States(afterHitThenAct);
          } else if (actInP3) {
            afterActForP3 = stepActStates(
              initStates,
              p3Prof,
              1,
              eotDrop,
              true,
              true,
              p3EotNextThresholds,
            );
            finalizeNormalP3States(afterActForP3);
          } else if (hitInP3) {
            const afterHit = stepHitStates(
              initStates,
              p3Prof,
              1,
              p3HitChoicesAll,
              true,
              eotDrop,
              true,
              true,
              true,
              p3EotNextThresholds,
            );
            finalizeNormalP3States(afterHit);
          } else {
            finalizeNormalP3States(initStates);
          }

          if (allowEotThenHit) {
            const postEotStates = collectPrunedMidStates(
              1,
              p3Prof.maxOnHitHpCost,
              p3Prof,
              false,
              p3Prof.onHitHpCosts,
              (push) => {
                for (const s of afterActForP3) {
                  p1Out.minHp = s.hp;
                  p1Out.remBudget = s.budget;
                  p1Out.budgetGained = 0;
                  p1Out.remBreaksLeft = s.remBreaksLeft;
                  p1Out.breakEchoApplied = (s.flags & 2) !== 0;
                  applyEotToSim(p1Out, p3Prof, 1, priorEcho || (s.flags & 1) !== 0);
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  const nextBreaksUsed = s.breaksUsed + (s.remBreaksLeft - p1Out.remBreaksLeft);
                  const nextBudget =
                    effPostEotHeal > 0
                      ? Math.min(safeBossMaxHp, p1Out.remBudget + effPostEotHeal)
                      : p1Out.remBudget;
                  const nextMaxExitBudget = Math.min(
                    nextBudget,
                    s.maxExitBudget + p1Out.budgetGained + effPostEotHeal,
                  );
                  push(
                    p1Out.minHp,
                    nextBudget,
                    nextMaxExitBudget,
                    p1Out.remBreaksLeft,
                    nextBreaksUsed,
                    0,
                  );
                }
              },
            );
            for (const s of postEotStates) {
              for (const hitOpt of p3EotHitChoices) {
                p1Out.minHp = s.hp;
                p1Out.remBudget = s.budget;
                p1Out.budgetGained = 0;
                p1Out.remBreaksLeft = s.remBreaksLeft;
                p1Out.breakEchoApplied = false;
                if (!applyHitToSim(p1Out, p3Prof, 1, hitOpt, false)) {
                  if (p1Out.remBreaksLeft === 0) phaseCapHitZeroBreaks = true;
                  continue;
                }
                recordCapHp(p1Out.minHp, s.remBreaksLeft);
              }
            }
          }

          minHpByCap[p3Cap] = capMinHp;
          entry.computedUpTo = p3Cap;
          if (p3Cap > 0 && !phaseCapHitZeroBreaks) {
            for (let c = p3Cap + 1; c <= p3CapUpper; c += 1) {
              minHpByCap[c] = capMinHp;
            }
            entry.computedUpTo = p3CapUpper;
            break;
          }
        }

        return minHpByCap;
      };

      // Stage 4: exact join over P1 exits -> P2 cached transitions -> P3 O(1) lookup.
      const allowEotP2 = !(p3ThresholdHp !== null && activeBossEnemy.hp < p3ThresholdHp);
      outer: for (const p1 of p1ExitList) {
        const summonCanJoinT1Queue =
          (partyCanEnterDmg || p1EnterSoloP2) &&
          (activeBossSpec.maxSummonsByPhase[2] ?? 0) >= 1 &&
          !p1.actInP1 &&
          !p1.hitInP1;
        for (const eotP of [2, 3] as const) {
          if (eotP === 2 && !allowEotP2) continue;
          const p3UsesBreaks = eotP === 3 && p3Prof.onBreakHasEffect;
          if (p1UsesBreaks && !(p2UsesBreaks || p3UsesBreaks) && !p1.isFullP1Cap) continue;
          const actPCandidates: readonly (1 | 2 | 3)[] = p1.actInP1
            ? [1]
            : eotP === 2
              ? [2]
              : partyCanMulti || p1EnterSoloP2
                ? [2, 3]
                : [2];
          for (const actP of actPCandidates) {
            const hitPCandidates: readonly (0 | 1 | 2 | 3)[] = p1.hitInP1
              ? [1]
              : eotP === 2
                ? [0, 2]
                : partyCanMulti || (p1EnterSoloP2 && actP === 2)
                  ? [0, 2, 3]
                  : [0, 2];
            for (const hitP of hitPCandidates) {
              const summonHitModes: readonly (
                | 'none'
                | 'p2_only_summon'
                | 'p2_aoe'
                | 'p3_aoe'
              )[] = !hasSummonOnHitHeal
                ? ['none']
                : partyCanMulti
                  ? ['p2_aoe']
                  : partyHasActiveAoeDamage
                    ? p1.p1SoloP2
                      ? actP === 2 && eotP === 3
                        ? ['none', 'p2_aoe', 'p3_aoe']
                        : ['none', 'p2_aoe']
                      : ['none']
                    : p1.p1SoloP2 && hitP === 0
                      ? ['none', 'p2_only_summon']
                      : ['none'];

              const p2CapMinReq =
                p2UsesBreaks && p3UsesBreaks
                  ? 0
                  : p2UsesBreaks
                    ? p1.afterP1Breaks
                    : 0;
              const p2CapMaxReq = p2UsesBreaks ? p1.afterP1Breaks : 0;

              for (const summonHitMode of summonHitModes) {
                const summonHitInP2 =
                  summonHitMode === 'p2_aoe' || summonHitMode === 'p2_only_summon';
                const summonHitInP3 = summonHitMode === 'p3_aoe';
                const p2SummonHealBudget = computeSummonPreBossHealBudget(
                  summonCanJoinT1Queue,
                  summonHitInP2,
                );
                const p2StartBudget = Math.min(
                  safeBossMaxHp,
                  p1.remBudget + p2SummonHealBudget,
                );
                const p2PostEotSummonHeal =
                  eotP === 2 && hitP === 2 && partyHasOnHitDamage && hasSummonEotCounter
                    ? computeSummonPostEotHealBudget(summonCanJoinT1Queue, summonHitInP2)
                    : 0;
                const p3SummonAddonHeal = summonHitInP3
                  ? Math.max(
                      0,
                      computeSummonPreBossHealBudget(summonCanJoinT1Queue, true) -
                        p2SummonHealBudget,
                    )
                  : 0;
                const p3PostEotSummonHeal =
                  eotP === 3 && hitP === 3 && partyHasOnHitDamage && hasSummonEotCounter
                    ? computeSummonPostEotHealBudget(
                        summonCanJoinT1Queue,
                        summonHitInP2 || summonHitInP3,
                      )
                    : 0;

                const p2ExitsByCap = getP2ExitsByCap(
                  p2StartBudget,
                  p2PostEotSummonHeal,
                  actP === 2,
                  hitP === 2,
                  eotP === 2,
                  p1.p1Echo,
                  p2CapMaxReq,
                );
                for (let cap = p2CapMinReq; cap <= p2CapMaxReq; cap += 1) {
                  const p2Exits = p2ExitsByCap[cap]!;
                  for (const p2 of p2Exits) {
                    if (hasExactPhaseThresholds && p1.minD1 + p2.minD2 > dmgDealtNow) {
                      continue;
                    }
                    if (
                      (!p1.p1SoloP2 && !p2.p2SoloP3 && !partyCanMulti) ||
                      (p2ShieldGain > 0 &&
                        !(hadPossiblePartyReplacement && codexHasPassivePierceShield) &&
                        !partyHasPierceShieldDamage &&
                        !p2.p2SoloP3 &&
                        !bossShieldWasBroken)
                    ) {
                      continue;
                    }

                    let p3MinHp = p3StartHp;
                    if (eotP === 3) {
                      const afterP2Breaks = Math.max(0, p1.afterP1Breaks - p2.breaksUsed);
                      const p3StartBudget = Math.min(
                        safeBossMaxHp,
                        p2.remBudget + p3SummonAddonHeal,
                      );
                      const p3CapNeeded = p3UsesBreaks ? afterP2Breaks : 0;
                      const p3Table = getP3MinHpTable(
                        p3StartBudget,
                        p3PostEotSummonHeal,
                        actP === 3,
                        hitP === 3,
                        p1.p1Echo || p2.p2Echo,
                        p3CapNeeded,
                      );
                      const lookedUpHp = p3Table[p3CapNeeded]!;
                      if (lookedUpHp === -1) continue;
                      p3MinHp = lookedUpHp;
                    }

                    const d3Gap =
                      p3ThresholdHp !== null &&
                      !(validatedBossState.bossPacted === true && activeBossEnemy.hp === 0)
                        ? Math.max(0, p3MinHp - activeBossEnemy.hp)
                        : 0;
                    const d3 = hitP === 3 ? Math.max(1, d3Gap) : d3Gap;
                    const playerHitPhaseCount = p1.d1Pos + p2.d2Pos + (d3 > 0 ? 1 : 0);
                    const canSingleHitP3 =
                      p1EnterSoloP2 && p1.p1SoloP2 && p2.p2SoloP3 && actP === 2 && eotP === 3;
                    if (!partyCanMulti) {
                      if (summonHitMode === 'p2_only_summon') {
                        if (
                          hitP !== 0 ||
                          playerHitPhaseCount > 0 ||
                          p1.minD1 > 0 ||
                          p2.minD2 > 0 ||
                          d3 > 0
                        ) {
                          continue;
                        }
                      } else if (summonHitMode === 'p2_aoe') {
                        if (hitP === 3 || d3 > 0 || playerHitPhaseCount > 1) {
                          continue;
                        }
                      } else if (summonHitMode === 'p3_aoe') {
                        if (
                          !canSingleHitP3 ||
                          p1.minD1 > 0 ||
                          p2.minD2 > 0 ||
                          playerHitPhaseCount > 1
                        ) {
                          continue;
                        }
                      } else if ((d3 > 0 && !canSingleHitP3) || playerHitPhaseCount > 1) {
                        continue;
                      }
                    }
                    const summonWasHitBySingleHitParty =
                      !partyCanMulti && summonHitMode !== 'none';
                    const minDmg =
                      p2ThresholdHp !== null && p3ThresholdHp !== null
                        ? p1.p1SoloP2 && p2.p2SoloP3 && hitP === 0
                          ? summonWasHitBySingleHitParty
                            ? Math.max(1, d3)
                            : d3
                          : Math.max(1, p1.minD1 + p2.minD2 + d3)
                        : Math.max(1, safeBossMaxHp - activeBossEnemy.hp);
                    if (dmgDealtNow >= minDmg) {
                      hasLegalP3Branch = true;
                      break outer;
                    }
                  }
                }
              }
            }
          }
        }
      }
      if (!hasLegalP3Branch) return false;
    }
    if (
      battleTurnNow <= 2 &&
      validatedBattleEnemies !== undefined &&
      activeBossEnemy !== undefined &&
      activeBossEnemy.hp > 0 &&
      validatedBossState.bossPacted !== true
    ) {
      const allowT2NonAdvancingDeadSummon =
        battleTurnNow === 2 && isNonAdvancingBossEv && (stats['damageDealt'] as number) > 0;
      const codexEntriesForSummonPact = (
        value['codex'] as {
          readonly entries: Readonly<Record<string, { readonly pactedCount: number }>>;
        }
      ).entries;
      for (const enemy of validatedBattleEnemies) {
        if (enemy.uid.startsWith('enemy_summon_') && enemy.hp <= 0) {
          const hasSummonFaintedEv = rawLastEvents.some(
            (ev) =>
              ev['type'] === 'unit_fainted' &&
              ev['side'] === 'enemy' &&
              ev['uid'] === enemy.uid,
          );
          const hasSummonPactedEv =
            battleTurnNow === 2 &&
            enemy.hp === 0 &&
            enemy.shield === 0 &&
            (stats['pactsSucceeded'] as number) >= 1 &&
            (battle['pactAttempts'] as number) >= 1 &&
            (battle['enemyEnrageStacks'] as number) < (battle['pactAttempts'] as number) &&
            Object.prototype.hasOwnProperty.call(codexEntriesForSummonPact, enemy.speciesId) &&
            (codexEntriesForSummonPact[enemy.speciesId]?.pactedCount ?? 0) >= 1 &&
            !rawLastEvents.some(
              (ev) => ev['type'] === 'boss_summoned' && ev['summonedUid'] === enemy.uid,
            ) &&
            rawLastEvents.some((ev, evIdx) => {
              if (
                ev['type'] !== 'pact_attempted' ||
                ev['targetUid'] !== enemy.uid ||
                ev['speciesId'] !== enemy.speciesId
              ) {
                return false;
              }
              const nextEv = rawLastEvents[evIdx + 1];
              return (
                nextEv !== undefined &&
                nextEv['type'] === 'pact_resolved' &&
                nextEv['speciesId'] === enemy.speciesId &&
                nextEv['chanceBp'] === ev['chanceBp'] &&
                nextEv['succeeded'] === true &&
                nextEv['enraged'] === false
              );
            });
          if (!hasSummonFaintedEv && !hasSummonPactedEv && !allowT2NonAdvancingDeadSummon) {
            return false;
          }
        }
      }
    }
    if (activeBossEnemy !== undefined && activeBossEnemy.hp > 0) {
      let lastPhaseShieldEvIdx = -1;
      for (let i = rawLastEvents.length - 1; i >= 0; i -= 1) {
        const ev = rawLastEvents[i]!;
        if (
          ev['type'] === 'boss_phase_changed' &&
          ev['bossUid'] === validatedBossState.bossUid &&
          typeof ev['shieldGained'] === 'number' &&
          ev['shieldGained'] > 0
        ) {
          lastPhaseShieldEvIdx = i;
          break;
        }
      }
      if (lastPhaseShieldEvIdx >= 0) {
        const bossShieldBrokenAfterPhase = rawLastEvents
          .slice(lastPhaseShieldEvIdx + 1)
          .some(
            (ev) => ev['type'] === 'shield_broken' && ev['targetUid'] === validatedBossState.bossUid,
          );
        if (!bossShieldBrokenAfterPhase && activeBossEnemy.shield <= 0) {
          return false;
        }
      }
    }
  }
  const isKnownPactSpecies = (sid: unknown): sid is string =>
    typeof sid === 'string' &&
    (effectiveSpeciesById.has(sid) ||
      (allowFallbackEncounters && FALLBACK_ENCOUNTER_SPECIES_IDS.has(sid)));
  for (let evIdx = 0; evIdx < rawLastEvents.length; evIdx += 1) {
    const ev = rawLastEvents[evIdx]!;
    const evType = ev['type'];
    if (evType === 'pact_attempted') {
      pactAttemptedCount += 1;
      const evSpeciesId = ev['speciesId'];
      if (
        pactAttemptedCount > 1 ||
        (stats['pactsAttempted'] as number) < 1 ||
        (phase === 'battle' && isPlainRecord(battle) && (battle['pactAttempts'] as number) < 1) ||
        !isKnownPactSpecies(evSpeciesId)
      ) {
        return false;
      }
      lastPactAttemptedEv = ev;
      lastPactAttemptedIdx = evIdx;
    }
    if (evType === 'pact_resolved') {
      pactResolvedCount += 1;
      const evSpeciesId = ev['speciesId'];
      const matchedAttemptEv =
        lastPactAttemptedEv !== undefined &&
        lastPactAttemptedIdx === evIdx - 1 &&
        lastPactAttemptedEv['speciesId'] === evSpeciesId &&
        lastPactAttemptedEv['chanceBp'] === ev['chanceBp']
          ? lastPactAttemptedEv
          : undefined;
      if (
        pactResolvedCount > 1 ||
        (stats['pactsAttempted'] as number) < 1 ||
        (phase === 'battle' && isPlainRecord(battle) && (battle['pactAttempts'] as number) < 1) ||
        !isKnownPactSpecies(evSpeciesId) ||
        matchedAttemptEv === undefined
      ) {
        return false;
      }
      if (ev['succeeded'] === true) {
        const codexRecordForPact = value['codex'] as {
          readonly entries: Readonly<Record<string, { readonly pactedCount: number }>>;
        };
        const codexEntriesForPact = codexRecordForPact.entries;
        if (
          ev['enraged'] === true ||
          (stats['pactsSucceeded'] as number) < 1 ||
          !Object.prototype.hasOwnProperty.call(codexEntriesForPact, evSpeciesId) ||
          (codexEntriesForPact[evSpeciesId]?.pactedCount ?? 0) < 1
        ) {
          return false;
        }
      } else if (
        ev['enraged'] !== true ||
        (phase === 'battle' &&
          isPlainRecord(battle) &&
          (battle['enemyEnrageStacks'] as number) < 1)
      ) {
        return false;
      }
      if (phase === 'battle') {
        const evTargetUid = matchedAttemptEv['targetUid'];
        const matchedPactEnemy =
          typeof evTargetUid === 'string' && validatedBattleEnemies !== undefined
            ? validatedBattleEnemies.find(
                (enemy) => enemy.uid === evTargetUid && enemy.speciesId === evSpeciesId,
              )
            : undefined;
        if (matchedPactEnemy === undefined) {
          return false;
        }
        if (
          ev['succeeded'] === true &&
          (matchedPactEnemy.hp !== 0 ||
            matchedPactEnemy.shield !== 0 ||
            !isPlainRecord(battle) ||
            (battle['enemyEnrageStacks'] as number) >= (battle['pactAttempts'] as number))
        ) {
          return false;
        }
      } else {
        const hasPostPactPhaseExit = rawLastEvents
          .slice(evIdx + 1)
          .some(
            (laterEv) =>
              laterEv['type'] === 'phase_changed' &&
              laterEv['from'] === 'battle' &&
              laterEv['to'] === phase,
          );
        if (!hasPostPactPhaseExit) {
          return false;
        }
        if (
          (phase === 'explore' || phase === 'victory') &&
          (stats['battlesWon'] as number) < 1
        ) {
          return false;
        }
      }
    }
    if (evType === 'boss_defeated') {
      bossDefeatedCount += 1;
      if (
        bossDefeatedCount > 1 ||
        (phase !== 'explore' && phase !== 'victory') ||
        (stats['battlesWon'] as number) < 1
      ) {
        return false;
      }
      const evSpec = getRegisteredBossSaveSpec(ev['archetypeId']);
      if (
        evSpec === undefined ||
        ev['floor'] !== runFloor ||
        !bossSaveSpecMatchesFloor(evSpec, runFloor) ||
        (ev['finalPhase'] as number) > evSpec.maxPhases ||
        (ev['outcome'] === 'pacted' &&
          ((stats['pactsSucceeded'] as number) < 1 || (stats['pactsAttempted'] as number) < 1)) ||
        (evSpec.maxPhases > 1 && (ev['finalPhase'] as number) < evSpec.maxPhases) ||
        dungeon['stairsUnlocked'] !== true ||
        !encounters.some(
          (enc) =>
            enc.tier === 'boss' &&
            enc.resolved === true &&
            evSpec.leadSpeciesIds.includes(enc.speciesId),
        )
      ) {
        return false;
      }
      const evRelicGranted = ev['relicRewardGranted'];
      const evRelicId = ev['relicId'];
      if (evRelicGranted === true) {
        if (
          battleRewardMode === true ||
          runFloor >= (value['maxFloors'] as number) ||
          typeof evRelicId !== 'string' ||
          (!effectiveRelicsById.has(evRelicId) &&
            !lookups.knownBattleRewardRelicIds.has(evRelicId)) ||
          !seenRelicIds.has(evRelicId)
        ) {
          return false;
        }
      } else if (evRelicId !== undefined) {
        return false;
      }
    }
    if (evType === 'encounters_dispersed') {
      encountersDispersedCount += 1;
      const evEncounterIds = ev['encounterIds'];
      const battleExitIdx = rawLastEvents.findIndex(
        (other, idx) =>
          idx < evIdx &&
          other['type'] === 'phase_changed' &&
          other['from'] === 'battle' &&
          other['to'] === 'explore',
      );
      const hasFledEvent = rawLastEvents.some((other) => other['type'] === 'fled');
      const hasResolvedBoss = encounters.some(
        (enc) => enc.tier === 'boss' && enc.resolved === true,
      );
      const hasRegisteredResolvedBoss = encounters.some(
        (enc) =>
          enc.tier === 'boss' &&
          enc.resolved === true &&
          floorBossSpecs.some((spec) => spec.leadSpeciesIds.includes(enc.speciesId)),
      );
      const hasPriorBossDefeated =
        battleExitIdx >= 0 &&
        rawLastEvents.some(
          (other, idx) => idx < battleExitIdx && other['type'] === 'boss_defeated',
        );
      const hasUnresolvedAny = encounters.some((enc) => !enc.resolved);
      if (
        encountersDispersedCount > 1 ||
        phase !== 'explore' ||
        (stats['battlesWon'] as number) < 1 ||
        runFloor < (value['maxFloors'] as number) ||
        ev['floor'] !== runFloor ||
        dungeon['isBossFloor'] !== true ||
        dungeon['stairsUnlocked'] !== true ||
        battleExitIdx < 0 ||
        hasFledEvent ||
        !hasResolvedBoss ||
        (hasRegisteredResolvedBoss && !hasPriorBossDefeated) ||
        hasUnresolvedAny ||
        !Array.isArray(evEncounterIds) ||
        evEncounterIds.length !== ev['count'] ||
        !evEncounterIds.every((id) => {
          if (typeof id !== 'string') {
            return false;
          }
          const matched = encounters.find((enc) => enc.id === id);
          return (
            matched !== undefined &&
            matched.tier !== 'boss' &&
            matched.resolved === true &&
            matched.aiState === 'idle'
          );
        })
      ) {
        return false;
      }
    }
    if (
      evType === 'boss_phase_changed' ||
      evType === 'boss_charge_started' ||
      evType === 'boss_charge_interrupted' ||
      evType === 'boss_ultimate_unleashed' ||
      evType === 'boss_summoned' ||
      evType === 'boss_element_shifted'
    ) {
      if (floorBossSpecs.length === 0) {
        return false;
      }
      const evBossUid = ev['bossUid'];
      let pinnedBossSpec: RegisteredBossSaveSpec | undefined;
      let pinnedMaxPhase: number | undefined;
      if (phase === 'battle') {
        if (
          validatedBossState === undefined ||
          activeBossSpec === undefined ||
          evBossUid !== validatedBossState.bossUid
        ) {
          return false;
        }
        pinnedBossSpec = activeBossSpec;
        pinnedMaxPhase = validatedBossState.phase;
        if (evType === 'boss_phase_changed' && ev['archetypeId'] !== validatedBossState.archetypeId) {
          return false;
        }
        if (evType === 'boss_summoned') {
          const summonedUid = ev['summonedUid'];
          const summonedEnemy =
            typeof summonedUid === 'string'
              ? validatedBattleEnemies?.find((enemy) => enemy.uid === summonedUid)
              : undefined;
          const expectedSummonScaleBp =
            activeBossSpec.summonScaleBp !== undefined
              ? computeExpectedBossSummonScaleBp(
                  findBossEnemyForSave(validatedBattleEnemies, validatedBossState.bossUid)
                    ?.powerScaleBp,
                  activeBossSpec.summonScaleBp,
                )
              : undefined;
          if (
            typeof summonedUid !== 'string' ||
            validatedBattleEnemyUids === undefined ||
            !validatedBattleEnemyUids.has(summonedUid) ||
            summonedEnemy === undefined ||
            !summonedEnemy.uid.startsWith('enemy_summon_') ||
            !bossSpecCanSummon(activeBossSpec, validatedBossState.phase) ||
            (activeBossSpec.summonSpeciesId !== undefined &&
              ev['speciesId'] !== activeBossSpec.summonSpeciesId) ||
            summonedEnemy.speciesId !== ev['speciesId'] ||
            (expectedSummonScaleBp !== undefined && ev['scaleBp'] !== expectedSummonScaleBp)
          ) {
            return false;
          }
        }
      } else if (phase === 'explore' || phase === 'victory') {
        const defeatedInfo =
          typeof evBossUid === 'string' ? defeatedBossByUid.get(evBossUid) : undefined;
        const defeatedSpec =
          defeatedInfo !== undefined ? getRegisteredBossSaveSpec(defeatedInfo.archetypeId) : undefined;
        if (defeatedInfo === undefined || defeatedSpec === undefined) {
          return false;
        }
        pinnedBossSpec = defeatedSpec;
        pinnedMaxPhase = defeatedInfo.finalPhase;
        if (evType === 'boss_phase_changed' && ev['archetypeId'] !== defeatedInfo.archetypeId) {
          return false;
        }
        if (
          evType === 'boss_summoned' &&
          (!bossSpecCanSummon(defeatedSpec, defeatedInfo.finalPhase) ||
            (defeatedSpec.summonSpeciesId !== undefined &&
              ev['speciesId'] !== defeatedSpec.summonSpeciesId))
        ) {
          return false;
        }
      }
      if (evType === 'boss_summoned' && pinnedBossSpec === undefined) {
        if (
          !floorBossSpecs.some(
            (spec) =>
              bossSpecCanSummon(spec, spec.maxPhases) &&
              (spec.summonSpeciesId === undefined || spec.summonSpeciesId === ev['speciesId']),
          )
        ) {
          return false;
        }
      }
      if (evType === 'boss_element_shifted') {
        const shiftPhase = ev['phase'] as number;
        if (pinnedBossSpec !== undefined) {
          if (
            (pinnedMaxPhase !== undefined && shiftPhase > pinnedMaxPhase) ||
            !isValidBossElementShiftForSpec(pinnedBossSpec, ev)
          ) {
            return false;
          }
        } else if (!floorBossSpecs.some((spec) => isValidBossElementShiftForSpec(spec, ev))) {
          return false;
        }
      }
      if (evType === 'boss_phase_changed') {
        const evSpec = getRegisteredBossSaveSpec(ev['archetypeId']);
        const toPhase = ev['toPhase'] as number;
        const expectedTr =
          evSpec?.phaseTransitions?.[toPhase as 2 | 3];
        if (
          evSpec === undefined ||
          !bossSaveSpecMatchesFloor(evSpec, runFloor) ||
          toPhase > evSpec.maxPhases ||
          (pinnedMaxPhase !== undefined && toPhase > pinnedMaxPhase) ||
          (expectedTr !== undefined &&
            ((ev['shieldGained'] as number) >
              expectedTr.shieldGain + (expectedTr.fallbackAllShield ?? 0) ||
              (ev['spdDelta'] as number) !== expectedTr.spdDelta))
        ) {
          return false;
        }
      }
      if (
        (evType === 'boss_charge_started' ||
          evType === 'boss_charge_interrupted' ||
          evType === 'boss_ultimate_unleashed') &&
        (typeof ev['ultimateId'] !== 'string' ||
          (pinnedBossSpec !== undefined
            ? !bossSpecHasUltimateId(pinnedBossSpec, ev['ultimateId'])
            : !floorBossUltimateIds.has(ev['ultimateId'])))
      ) {
        return false;
      }
      if (evType === 'boss_charge_started') {
        if (phase !== 'battle' || !isPlainRecord(battle)) {
          return false;
        }
        const evKinds = ev['interruptKinds'] as readonly BossInterruptKind[];
        const activeBossPhase =
          phase === 'battle' && isPlainRecord(battle) ? validatedBossState?.phase : undefined;
        const matchesChargeStartSpec = (
          spec: RegisteredBossSaveSpec,
          maxPhaseLimit?: number,
        ): boolean => {
          for (const [phaseKey, c] of Object.entries(spec.phaseCharges)) {
            const pNum = Number(phaseKey);
            if (
              c === undefined ||
              (activeBossPhase !== undefined
                ? pNum !== activeBossPhase
                : maxPhaseLimit !== undefined && pNum > maxPhaseLimit) ||
              c.ultimateId !== ev['ultimateId'] ||
              c.element !== ev['element'] ||
              (ev['remainingTurns'] as number) !== c.chargeTurns ||
              (ev['shieldGained'] as number) > c.chargeShieldGain ||
              evKinds.length !== c.interruptKinds.length ||
              !evKinds.every((k, idx) => k === c.interruptKinds[idx])
            ) {
              continue;
            }
            if (phase === 'battle' && isPlainRecord(battle)) {
              const activeCharge = validatedBossState?.charge;
              const minChargeStartTurn =
                getEarliestFreshBossChargeStartTurnForSave(spec, pNum as 1 | 2 | 3, c) + 1;
              if (
                (battle['turn'] as number) < minChargeStartTurn ||
                activeCharge == null ||
                activeCharge.ultimateId !== ev['ultimateId'] ||
                activeCharge.element !== ev['element'] ||
                activeCharge.remainingTurns !== c.chargeTurns ||
                activeCharge.interruptKinds.length !== evKinds.length ||
                !activeCharge.interruptKinds.every((k, idx) => k === evKinds[idx])
              ) {
                continue;
              }
            }
            return true;
          }
          return false;
        };
        if (
          pinnedBossSpec !== undefined
            ? !matchesChargeStartSpec(pinnedBossSpec, pinnedMaxPhase)
            : !floorBossSpecs.some((spec) => matchesChargeStartSpec(spec))
        ) {
          return false;
        }
      }
      if (evType === 'boss_ultimate_unleashed') {
        if (
          (phase === 'explore' || phase === 'victory') &&
          (ev['totalDamage'] as number) > (stats['damageTaken'] as number)
        ) {
          return false;
        }
        const isBattleTurnCheck = phase === 'battle' && isPlainRecord(battle);
        const battleTurnForUlt = isBattleTurnCheck ? (battle['turn'] as number) : undefined;
        if (isBattleTurnCheck && validatedBossState !== undefined && validatedBossState.charge !== null) {
          const activePhaseChargeSpec =
            pinnedBossSpec?.phaseCharges[validatedBossState.phase];
          const laterEvents = rawLastEvents.slice(evIdx + 1);
          const chargeStartRelIdx = laterEvents.findIndex(
            (laterEv) =>
              laterEv['type'] === 'boss_charge_started' &&
              laterEv['bossUid'] === validatedBossState.bossUid,
          );
          const hasChargeOnEnterTransition = hasValidChargeOnEnterTransitionForSave(
            ev,
            laterEvents,
            chargeStartRelIdx,
            validatedBossState.bossUid,
            validatedBossState.phase,
            pinnedBossSpec,
          );
          if (
            chargeStartRelIdx < 0 ||
            (activePhaseChargeSpec?.chargeCadenceTurns !== 1 && !hasChargeOnEnterTransition)
          ) {
            return false;
          }
        }
        const evPhase = ev['phase'];
        const evTargetRow = ev['targetRow'];
        if (evPhase !== undefined) {
          if (
            (evPhase !== 1 && evPhase !== 2 && evPhase !== 3) ||
            (pinnedMaxPhase !== undefined && evPhase > pinnedMaxPhase)
          ) {
            return false;
          }
          const matchedSpec =
            pinnedBossSpec !== undefined
              ? pinnedBossSpec
              : floorBossSpecs.find((spec) => spec.phaseCharges[evPhase]?.ultimateId === ev['ultimateId']);
          const matchedCharge = matchedSpec?.phaseCharges[evPhase];
          if (
            matchedSpec === undefined ||
            matchedCharge === undefined ||
            matchedCharge.ultimateId !== ev['ultimateId'] ||
            matchedCharge.element !== ev['element'] ||
            (evTargetRow !== undefined && matchedCharge.targetRow !== evTargetRow) ||
            (battleTurnForUlt !== undefined &&
              battleTurnForUlt <
                getEarliestReachableBossChargeStartTurnForSave(matchedSpec, evPhase) +
                  matchedCharge.chargeTurns +
                  1)
          ) {
            return false;
          }
        } else {
          const matchesAnyUnleashPhase = (
            spec: RegisteredBossSaveSpec,
            maxPhaseLimit?: number,
          ): boolean =>
            Object.entries(spec.phaseCharges).some(([phaseKey, c]) => {
              const pNum = Number(phaseKey);
              const maxAllowedPhase = Math.min(spec.maxPhases, maxPhaseLimit ?? spec.maxPhases);
              return (
                c !== undefined &&
                pNum <= maxAllowedPhase &&
                c.ultimateId === ev['ultimateId'] &&
                c.element === ev['element'] &&
                (evTargetRow === undefined || c.targetRow === evTargetRow) &&
                (battleTurnForUlt === undefined ||
                  battleTurnForUlt >=
                    getEarliestReachableBossChargeStartTurnForSave(spec, pNum as 1 | 2 | 3) +
                      c.chargeTurns +
                      1)
              );
            });
          if (
            pinnedBossSpec !== undefined
              ? !matchesAnyUnleashPhase(pinnedBossSpec, pinnedMaxPhase)
              : !floorBossSpecs.some((spec) => matchesAnyUnleashPhase(spec, pinnedMaxPhase))
          ) {
            return false;
          }
        }
      }
      if (evType === 'boss_charge_interrupted') {
        if (
          phase === 'battle' &&
          isPlainRecord(battle) &&
          validatedBossState !== undefined &&
          validatedBattleEnemies !== undefined
        ) {
          const bossUidForInt = validatedBossState.bossUid;
          const activeBossEnemy = validatedBattleEnemies.find((enemy) => enemy.uid === bossUidForInt);
          const priorEvents = rawLastEvents.slice(0, evIdx);
          const intReason = ev['reason'];
          if (intReason === 'shield_break') {
            const brokenEnemyUids = Array.isArray(battle['brokenEnemyUids'])
              ? (battle['brokenEnemyUids'] as unknown[])
              : undefined;
            const hasPrecedingBossShieldBreak = priorEvents.some(
              (prevEv) =>
                prevEv['type'] === 'shield_broken' && prevEv['targetUid'] === bossUidForInt,
            );
            if (
              battle['enemyShieldBroken'] !== true ||
              (brokenEnemyUids !== undefined && !brokenEnemyUids.includes(bossUidForInt)) ||
              !hasPrecedingBossShieldBreak
            ) {
              return false;
            }
          } else if (intReason === 'counter_element') {
            const advHitsTotal = battle['enemyAdvantageHits'];
            const advByUid = isPlainRecord(battle['enemyAdvantageHitsByUid'])
              ? (battle['enemyAdvantageHitsByUid'] as Record<string, unknown>)
              : undefined;
            const hasPrecedingAdvantageHit = priorEvents.some(
              (prevEv) =>
                prevEv['type'] === 'attack_resolved' &&
                prevEv['targetUid'] === bossUidForInt &&
                prevEv['relation'] === 'advantage',
            );
            if (
              typeof advHitsTotal !== 'number' ||
              advHitsTotal < 1 ||
              (advByUid !== undefined &&
                (typeof advByUid[bossUidForInt] !== 'number' ||
                  (advByUid[bossUidForInt] as number) < 1)) ||
              !hasPrecedingAdvantageHit
            ) {
              return false;
            }
          } else if (intReason === 'min_weakness') {
            const evPhaseForWeak = ev['phase'];
            const minWeakSpec =
              pinnedBossSpec !== undefined &&
              (evPhaseForWeak === 1 || evPhaseForWeak === 2 || evPhaseForWeak === 3)
                ? (pinnedBossSpec.phaseCharges[evPhaseForWeak]?.interruptMinWeakness ?? 2)
                : 2;
            const bossUltimateIds = new Set<string>();
            if (pinnedBossSpec !== undefined) {
              for (const phaseKey of [1, 2, 3] as const) {
                const specCharge = pinnedBossSpec.phaseCharges[phaseKey];
                if (specCharge !== undefined) {
                  bossUltimateIds.add(specCharge.ultimateId);
                }
              }
            }
            const hasPrecedingWeaknessEvidence =
              priorEvents.some(
                (prevEv) =>
                  prevEv['type'] === 'weakness_applied' &&
                  prevEv['targetUid'] === bossUidForInt &&
                  typeof prevEv['totalWeakness'] === 'number' &&
                  prevEv['totalWeakness'] >= minWeakSpec,
              ) ||
              (activeBossEnemy !== undefined &&
                activeBossEnemy.weakness >= 5 &&
                hasCappedMinWeaknessEvidenceForSave({
                  bossUid: bossUidForInt,
                  enemyShieldBroken: battle['enemyShieldBroken'] === true,
                  brokenEnemyUids: Array.isArray(battle['brokenEnemyUids'])
                    ? (battle['brokenEnemyUids'] as unknown[])
                    : undefined,
                  priorEvents,
                  allEvents: rawLastEvents,
                  partyMembers: members,
                  activeIndex,
                  relics,
                  relicSynergyMode: value['relicSynergyMode'] === true,
                  effectiveSkillsById,
                  effectiveRelicsById,
                  effectiveAffixesById,
                  bossUltimateIds,
                }));
            const minPostInterruptWeakness = Math.min(
              5,
              minWeakSpec + (ev['weaknessApplied'] as number),
            );
            if (
              activeBossEnemy === undefined ||
              activeBossEnemy.weakness < minPostInterruptWeakness ||
              !hasPrecedingWeaknessEvidence
            ) {
              return false;
            }
          } else if (intReason === 'charge_lock') {
            const hasPrecedingChargeLock = priorEvents.some(
              (prevEv) =>
                prevEv['type'] === 'status_applied' &&
                prevEv['targetUid'] === bossUidForInt &&
                prevEv['statusId'] === 'charge_lock',
            );
            if (!hasPrecedingChargeLock) {
              return false;
            }
          } else if (intReason === 'clear_adds') {
            const rawCodex = value['codex'];
            const codexEntries =
              isPlainRecord(rawCodex) && isPlainRecord(rawCodex['entries'])
                ? (rawCodex['entries'] as Record<string, unknown>)
                : undefined;
            const hasPrecedingAddCleared = priorEvents.some((prevEv, prevIdx) => {
              if (
                prevEv['type'] === 'unit_fainted' &&
                prevEv['side'] === 'enemy' &&
                typeof prevEv['uid'] === 'string' &&
                prevEv['uid'] !== bossUidForInt &&
                validatedBattleEnemies.some(
                  (enemy) => enemy.uid === prevEv['uid'] && enemy.hp === 0,
                )
              ) {
                const addUid = prevEv['uid'];
                const hasPriorDamageOnAdd = priorEvents
                  .slice(0, prevIdx)
                  .some(
                    (dmgEv) =>
                      (dmgEv['type'] === 'attack_resolved' ||
                        (dmgEv['type'] === 'status_damage' &&
                          dmgEv['statusId'] !== 'ember_recoil')) &&
                      dmgEv['targetUid'] === addUid &&
                      typeof dmgEv['damage'] === 'number' &&
                      dmgEv['damage'] > 0,
                  );
                return (stats['damageDealt'] as number) > 0 && hasPriorDamageOnAdd;
              }
              if (
                prevEv['type'] === 'pact_resolved' &&
                prevEv['succeeded'] === true &&
                prevEv['enraged'] === false &&
                validatedBossState.bossPacted !== true &&
                (stats['pactsSucceeded'] as number) >= 1 &&
                (stats['pactsAttempted'] as number) >= 1 &&
                (battle['pactAttempts'] as number) >= 1 &&
                (battle['enemyEnrageStacks'] as number) < (battle['pactAttempts'] as number) &&
                typeof prevEv['speciesId'] === 'string' &&
                validatedBattleEnemies.some((enemy) => {
                  if (
                    enemy.uid === bossUidForInt ||
                    enemy.hp !== 0 ||
                    enemy.shield !== 0 ||
                    enemy.speciesId !== prevEv['speciesId'] ||
                    prevIdx <= 0
                  ) {
                    return false;
                  }
                  const attEv = priorEvents[prevIdx - 1];
                  return (
                    attEv !== undefined &&
                    attEv['type'] === 'pact_attempted' &&
                    attEv['speciesId'] === prevEv['speciesId'] &&
                    attEv['targetUid'] === enemy.uid &&
                    attEv['chanceBp'] === prevEv['chanceBp']
                  );
                })
              ) {
                const spId = prevEv['speciesId'];
                const codexEntry =
                  codexEntries !== undefined &&
                  Object.prototype.hasOwnProperty.call(codexEntries, spId) &&
                  isPlainRecord(codexEntries[spId])
                    ? (codexEntries[spId] as Record<string, unknown>)
                    : undefined;
                const pactedCount =
                  codexEntry !== undefined && typeof codexEntry['pactedCount'] === 'number'
                    ? (codexEntry['pactedCount'] as number)
                    : 0;
                return pactedCount >= 1;
              }
              return false;
            });
            if (!hasPrecedingAddCleared) {
              return false;
            }
            const laterSummonedUids = new Set<string>();
            for (const laterEv of rawLastEvents.slice(evIdx + 1)) {
              if (laterEv['type'] === 'boss_summoned' && typeof laterEv['summonedUid'] === 'string') {
                laterSummonedUids.add(laterEv['summonedUid']);
              }
            }
            const hasLivingNonSummonedAdd = validatedBattleEnemies.some(
              (enemy) =>
                enemy.uid !== bossUidForInt &&
                enemy.hp > 0 &&
                !laterSummonedUids.has(enemy.uid),
            );
            if (hasLivingNonSummonedAdd) {
              return false;
            }
          }
        }
        if (
          phase === 'battle' &&
          isPlainRecord(battle) &&
          validatedBossState !== undefined &&
          validatedBossState.charge !== null
        ) {
          const activePhaseChargeSpec =
            pinnedBossSpec?.phaseCharges[validatedBossState.phase];
          const laterEvents = rawLastEvents.slice(evIdx + 1);
          const chargeStartRelIdx = laterEvents.findIndex(
            (laterEv) =>
              laterEv['type'] === 'boss_charge_started' &&
              laterEv['bossUid'] === validatedBossState.bossUid,
          );
          const hasChargeOnEnterTransition = hasValidChargeOnEnterTransitionForSave(
            ev,
            laterEvents,
            chargeStartRelIdx,
            validatedBossState.bossUid,
            validatedBossState.phase,
            pinnedBossSpec,
          );
          if (
            chargeStartRelIdx < 0 ||
            (activePhaseChargeSpec?.chargeCadenceTurns !== 1 && !hasChargeOnEnterTransition)
          ) {
            return false;
          }
        }
        if (
          pinnedBossSpec !== undefined
            ? !bossSpecHasInterruptReason(pinnedBossSpec, ev['reason'])
            : !floorBossSpecs.some((spec) => bossSpecHasInterruptReason(spec, ev['reason']))
        ) {
          return false;
        }
        const evPhase = ev['phase'];
        const bossEnemyForBacklash =
          phase === 'battle'
            ? findBossEnemyForSave(validatedBattleEnemies, validatedBossState?.bossUid)
            : undefined;
        const matchesInterruptCharge = (
          spec: RegisteredBossSaveSpec,
          pNum: 1 | 2 | 3,
          c: RegisteredBossPhaseChargeSaveSpec,
        ): boolean => {
          if (
            c.ultimateId !== ev['ultimateId'] ||
            !c.interruptKinds.includes(ev['reason'] as BossInterruptKind) ||
            (ev['weaknessApplied'] as number) > c.backlashWeakness ||
            (ev['vulnerableApplied'] as number) > c.backlashVulnerable
          ) {
            return false;
          }
          if (phase === 'battle' && isPlainRecord(battle)) {
            // Earliest legal interrupt executes on Turn (earliestStart + 1), whose EOT increments battle.turn to earliestStart + 2
            // regardless of whether bossState.charge is null or a new charge opened at EOT.
            const minInterruptTurn =
              getEarliestReachableBossChargeStartTurnForSave(spec, pNum) + 2;
            if ((battle['turn'] as number) < minInterruptTurn) {
              return false;
            }
          }
          if ((ev['selfDamage'] as number) > (stats['damageDealt'] as number)) {
            return false;
          }
          if (bossEnemyForBacklash !== undefined) {
            const maxBacklash =
              c.backlashDamageBp > 0
                ? Math.max(
                    1,
                    Math.floor(
                      (Math.min(1_000_000, bossEnemyForBacklash.maxHp) * c.backlashDamageBp) /
                        10000,
                    ),
                  )
                : 0;
            if ((ev['selfDamage'] as number) > maxBacklash) {
              return false;
            }
          } else if (c.backlashDamageBp <= 0) {
            if ((ev['selfDamage'] as number) > 0) {
              return false;
            }
          } else {
            let maxLeadBaseHp = 0;
            for (const leadId of spec.leadSpeciesIds) {
              const leadSp = effectiveSpeciesById.get(leadId);
              if (leadSp !== undefined && leadSp.baseStats.maxHp > maxLeadBaseHp) {
                maxLeadBaseHp = leadSp.baseStats.maxHp;
              }
            }
            if (maxLeadBaseHp > 0) {
              // Align with createEnemyCreatureFromSlot's max 50000 bp (5x) levelScaleBp ceiling so high-floor
              // (?floors=10..12) and custom ContentPack bosses never false-reject while forged thousands still fail.
              const maxPossibleBossHp = Math.min(
                1_000_000,
                Math.max(20, Math.floor((maxLeadBaseHp * 50000 + 5000) / 10000)),
              );
              const maxPostBattleBacklash = Math.max(
                1,
                Math.floor((maxPossibleBossHp * c.backlashDamageBp) / 10000),
              );
              if ((ev['selfDamage'] as number) > maxPostBattleBacklash) {
                return false;
              }
            }
          }
          return true;
        };
        if (evPhase !== undefined) {
          if (
            (evPhase !== 1 && evPhase !== 2 && evPhase !== 3) ||
            (pinnedMaxPhase !== undefined && evPhase > pinnedMaxPhase)
          ) {
            return false;
          }
          const matchedSpec =
            pinnedBossSpec !== undefined
              ? pinnedBossSpec
              : floorBossSpecs.find(
                  (spec) =>
                    spec.phaseCharges[evPhase] !== undefined &&
                    matchesInterruptCharge(spec, evPhase, spec.phaseCharges[evPhase]!),
                );
          const matchedCharge = matchedSpec?.phaseCharges[evPhase];
          if (
            matchedSpec === undefined ||
            matchedCharge === undefined ||
            !matchesInterruptCharge(matchedSpec, evPhase, matchedCharge)
          ) {
            return false;
          }
        } else {
          const matchesAnyInterruptPhase = (
            spec: RegisteredBossSaveSpec,
            maxPhaseLimit?: number,
          ): boolean =>
            Object.entries(spec.phaseCharges).some(([phaseKey, c]) => {
              const pNum = Number(phaseKey) as 1 | 2 | 3;
              return (
                c !== undefined &&
                (maxPhaseLimit === undefined || pNum <= maxPhaseLimit) &&
                matchesInterruptCharge(spec, pNum, c)
              );
            });
          if (
            pinnedBossSpec !== undefined
              ? !matchesAnyInterruptPhase(pinnedBossSpec, pinnedMaxPhase)
              : !floorBossSpecs.some((spec) => matchesAnyInterruptPhase(spec))
          ) {
            return false;
          }
        }
      }
    }
    if (
      evType === 'floor_descended' &&
      (ev['floor'] !== value['floor'] || ev['isBossFloor'] !== dungeon['isBossFloor'])
    ) {
      return false;
    }
    if (evType === 'sanctuary_entered' || evType === 'sanctuary_resolved') {
      if (sanctuaryMode !== true) {
        return false;
      }
      const evSanctuaryId = ev['sanctuaryId'];
      const matchedSanctuary =
        validSanctuaries !== undefined && typeof evSanctuaryId === 'string'
          ? validSanctuaries.find((s) => s.id === evSanctuaryId)
          : undefined;
      if (matchedSanctuary === undefined) {
        return false;
      }
      if (evType === 'sanctuary_entered') {
        if (
          phase !== 'explore' ||
          matchedSanctuary.used ||
          pendingSanctuaryId !== matchedSanctuary.id ||
          !isPointInBounds(ev['pos'], width, height) ||
          (ev['pos'] as { readonly x: number; readonly y: number }).x !== matchedSanctuary.pos.x ||
          (ev['pos'] as { readonly x: number; readonly y: number }).y !== matchedSanctuary.pos.y ||
          playerPos.x !== matchedSanctuary.pos.x ||
          playerPos.y !== matchedSanctuary.pos.y
        ) {
          return false;
        }
      } else {
        if (
          phase !== 'explore' ||
          pendingSanctuaryId !== undefined ||
          playerPos.x !== matchedSanctuary.pos.x ||
          playerPos.y !== matchedSanctuary.pos.y
        ) {
          return false;
        }
        const evChoice = ev['choice'];
        if (evChoice === 'leave') {
          if (matchedSanctuary.used) {
            return false;
          }
        } else if (!matchedSanctuary.used) {
          return false;
        }
      }
    }
    if (evType === 'vault_entered' || evType === 'vault_resolved') {
      if (vaultMode !== true) {
        return false;
      }
      const evVaultId = ev['vaultId'];
      if (
        validVaults === undefined ||
        typeof evVaultId !== 'string' ||
        !validVaults.some((v) => v.id === evVaultId)
      ) {
        return false;
      }
      if (evType === 'vault_resolved') {
        const alertedIds = ev['alertedEncounterIds'];
        if (
          Array.isArray(alertedIds) &&
          !alertedIds.every((id) => typeof id === 'string' && seenEncounterIds.has(id))
        ) {
          return false;
        }
      }
    }
    if (evType === 'altar_entered' || evType === 'altar_resolved') {
      altarEventCount += 1;
      if (altarEventCount > 1 || altarMode !== true || validAltars === undefined) {
        return false;
      }
      const evAltarId = ev['altarId'];
      const matchedAltar =
        typeof evAltarId === 'string'
          ? validAltars.find((a) => a.id === evAltarId)
          : undefined;
      if (matchedAltar === undefined || ev['kind'] !== matchedAltar.kind) {
        return false;
      }
      if (evType === 'altar_entered') {
        if (
          phase !== 'explore' ||
          matchedAltar.used ||
          validatedPendingAltar === undefined ||
          validatedPendingAltar.id !== matchedAltar.id ||
          ev['hpCostPct'] !== matchedAltar.hpCostPct ||
          !isPointInBounds(ev['pos'], width, height) ||
          (ev['pos'] as { readonly x: number; readonly y: number }).x !== matchedAltar.pos.x ||
          (ev['pos'] as { readonly x: number; readonly y: number }).y !== matchedAltar.pos.y ||
          playerPos.x !== matchedAltar.pos.x ||
          playerPos.y !== matchedAltar.pos.y
        ) {
          return false;
        }
      } else {
        if (
          phase !== 'explore' ||
          validatedPendingAltar !== undefined ||
          playerPos.x !== matchedAltar.pos.x ||
          playerPos.y !== matchedAltar.pos.y
        ) {
          return false;
        }
        const evChoice = ev['choice'];
        const evHpSacrificed = ev['hpSacrificed'] as number;
        if (evChoice === 'leave') {
          if (matchedAltar.used || evHpSacrificed !== 0) {
            return false;
          }
        } else {
          if (!matchedAltar.used || evHpSacrificed > (stats['damageTaken'] as number)) {
            return false;
          }
          if (ev['effect'] === 'charge_and_relic') {
            const evRelicId = ev['relicId'];
            if (typeof evRelicId !== 'string' || !seenRelicIds.has(evRelicId)) {
              return false;
            }
          }
          if (
            ev['effect'] === 'sight_reveal' &&
            ev['visionRadius'] !== dungeon['visionRadius']
          ) {
            return false;
          }
        }
      }
    }
    if (evType === 'elite_trial_entered' || evType === 'elite_trial_resolved') {
      eliteTrialEventCount += 1;
      if (eliteTrialEventCount > 1 || eliteTrialMode !== true || validEliteTrials === undefined) {
        return false;
      }
      const evTrialId = ev['eliteTrialId'];
      const matchedTrial =
        typeof evTrialId === 'string'
          ? validEliteTrials.find((t) => t.id === evTrialId)
          : undefined;
      if (
        matchedTrial === undefined ||
        ev['kind'] !== matchedTrial.kind ||
        ev['rewardKind'] !== matchedTrial.rewardKind
      ) {
        return false;
      }
      if (evType === 'elite_trial_entered') {
        if (
          phase !== 'explore' ||
          matchedTrial.resolved ||
          validatedPendingEliteTrial === undefined ||
          validatedPendingEliteTrial.id !== matchedTrial.id ||
          !isPointInBounds(ev['pos'], width, height) ||
          (ev['pos'] as { readonly x: number; readonly y: number }).x !== matchedTrial.pos.x ||
          (ev['pos'] as { readonly x: number; readonly y: number }).y !== matchedTrial.pos.y ||
          playerPos.x !== matchedTrial.pos.x ||
          playerPos.y !== matchedTrial.pos.y
        ) {
          return false;
        }
      } else {
        if (phase !== 'explore' || validatedPendingEliteTrial !== undefined) {
          return false;
        }
        const evChoice = ev['choice'];
        if (evChoice === 'leave') {
          if (
            matchedTrial.resolved ||
            playerPos.x !== matchedTrial.pos.x ||
            playerPos.y !== matchedTrial.pos.y ||
            ev['relicId'] !== undefined ||
            ev['healed'] !== undefined ||
            ev['hostilityDelta'] !== undefined
          ) {
            return false;
          }
        } else {
          if (!matchedTrial.resolved || (stats['battlesWon'] as number) < 1) {
            return false;
          }
          if (matchedTrial.rewardKind === 'rare_relic') {
            if (ev['healed'] !== undefined || ev['hostilityDelta'] !== undefined) {
              return false;
            }
            const evRelicId = ev['relicId'];
            if (evRelicId !== undefined) {
              if (
                battleRewardMode === true ||
                typeof evRelicId !== 'string' ||
                (!effectiveRelicsById.has(evRelicId) &&
                  !lookups.knownBattleRewardRelicIds.has(evRelicId)) ||
                !seenRelicIds.has(evRelicId)
              ) {
                return false;
              }
            }
          } else {
            const evHealed = ev['healed'];
            const evHostilityDelta = ev['hostilityDelta'];
            if (
              ev['relicId'] !== undefined ||
              !isBoundedNonNegInt(evHealed, MAX_BOUNDED_UNIT_STAT) ||
              !isSafeInt(evHostilityDelta) ||
              evHostilityDelta < -MAX_ELITE_TRIAL_HOSTILITY_RELIEF_SAVE ||
              evHostilityDelta > 0
            ) {
              return false;
            }
          }
        }
      }
    }
    if (evType === 'secret_room_revealed') {
      secretRoomRevealedCount += 1;
      const allowSameTurnPendingBattleReward =
        pendingBattleReward !== undefined &&
        battleRewardMode === true &&
        phase === 'explore' &&
        validatedPendingBattleReward !== undefined &&
        sameTurnAmbushRewardTriggerIdx > evIdx &&
        sameTurnAmbushRewardOfferedIdx > sameTurnAmbushExitBattleIdx;
      const hasPendingExploreOffer =
        (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
        pendingSanctuaryId !== undefined ||
        pendingVaultId !== undefined ||
        pendingAltarId !== undefined ||
        pendingEliteTrialId !== undefined ||
        (pendingBattleReward !== undefined && !allowSameTurnPendingBattleReward);
      if (
        secretRoomRevealedCount > 1 ||
        secretRoomClaimedCount > 0 ||
        secretRoomMode !== true ||
        validSecretRooms === undefined ||
        hasPendingExploreOffer ||
        (phase === 'battle' && (!isPlainRecord(battle) || battle['turn'] !== 1))
      ) {
        return false;
      }
      const evSecretRoomId = ev['secretRoomId'];
      const matchedSecret =
        typeof evSecretRoomId === 'string'
          ? validSecretRooms.find((s) => s.id === evSecretRoomId)
          : undefined;
      if (
        matchedSecret === undefined ||
        !matchedSecret.revealed ||
        matchedSecret.claimed ||
        matchedSecret.chamberIndices.has(playerTileIdx) ||
        ev['kind'] !== matchedSecret.kind ||
        !isPointInBounds(ev['crackedWallPos'], width, height) ||
        !isPointInBounds(ev['pos'], width, height)
      ) {
        return false;
      }
      const evWallPos = ev['crackedWallPos'] as { readonly x: number; readonly y: number };
      const evPos = ev['pos'] as { readonly x: number; readonly y: number };
      const distToWall =
        Math.abs(playerPos.x - matchedSecret.crackedWallPos.x) +
        Math.abs(playerPos.y - matchedSecret.crackedWallPos.y);
      if (
        evWallPos.x !== matchedSecret.crackedWallPos.x ||
        evWallPos.y !== matchedSecret.crackedWallPos.y ||
        evPos.x !== matchedSecret.pos.x ||
        evPos.y !== matchedSecret.pos.y ||
        distToWall !== 1
      ) {
        return false;
      }
    }
    if (evType === 'secret_room_claimed') {
      secretRoomClaimedCount += 1;
      const allowSameTurnPendingBattleReward =
        pendingBattleReward !== undefined &&
        battleRewardMode === true &&
        phase === 'explore' &&
        validatedPendingBattleReward !== undefined &&
        sameTurnAmbushRewardTriggerIdx > evIdx &&
        sameTurnAmbushRewardOfferedIdx > sameTurnAmbushExitBattleIdx;
      const hasPendingExploreOffer =
        (pendingShrineOffer !== undefined && pendingShrineOffer !== null) ||
        pendingSanctuaryId !== undefined ||
        pendingVaultId !== undefined ||
        pendingAltarId !== undefined ||
        pendingEliteTrialId !== undefined ||
        (pendingBattleReward !== undefined && !allowSameTurnPendingBattleReward);
      if (
        secretRoomClaimedCount > 1 ||
        secretRoomRevealedCount > 0 ||
        secretRoomMode !== true ||
        validSecretRooms === undefined ||
        hasPendingExploreOffer ||
        (phase === 'battle' && (!isPlainRecord(battle) || battle['turn'] !== 1))
      ) {
        return false;
      }
      const evSecretRoomId = ev['secretRoomId'];
      const matchedSecret =
        typeof evSecretRoomId === 'string'
          ? validSecretRooms.find((s) => s.id === evSecretRoomId)
          : undefined;
      if (
        matchedSecret === undefined ||
        !matchedSecret.revealed ||
        !matchedSecret.claimed ||
        ev['kind'] !== matchedSecret.kind ||
        !isPointInBounds(ev['pos'], width, height)
      ) {
        return false;
      }
      const evPos = ev['pos'] as { readonly x: number; readonly y: number };
      if (
        evPos.x !== matchedSecret.pos.x ||
        evPos.y !== matchedSecret.pos.y ||
        playerPos.x !== matchedSecret.pos.x ||
        playerPos.y !== matchedSecret.pos.y
      ) {
        return false;
      }
      const evRelicId = ev['relicId'];
      if (evRelicId !== undefined && (typeof evRelicId !== 'string' || !seenRelicIds.has(evRelicId))) {
        return false;
      }
    }
    if (evType === 'trap_triggered') {
      trapTriggeredCount += 1;
      if (trapTriggeredCount > 1 || trapMode !== true || validTraps === undefined) {
        return false;
      }
      const evTrapId = ev['trapId'];
      const matchedTrap =
        typeof evTrapId === 'string'
          ? validTraps.find((t) => t.id === evTrapId)
          : undefined;
      if (
        matchedTrap === undefined ||
        !matchedTrap.triggered ||
        matchedTrap.disarmed ||
        ev['kind'] !== matchedTrap.kind ||
        !isPointInBounds(ev['pos'], width, height) ||
        (ev['pos'] as { readonly x: number; readonly y: number }).x !== matchedTrap.pos.x ||
        (ev['pos'] as { readonly x: number; readonly y: number }).y !== matchedTrap.pos.y ||
        playerPos.x !== matchedTrap.pos.x ||
        playerPos.y !== matchedTrap.pos.y
      ) {
        return false;
      }
      const evActorUid = ev['actorUid'];
      if (
        (evActorUid === null && isResumablePhase(phase as RunPhase)) ||
        (typeof evActorUid === 'string' && !seenPartyUids.has(evActorUid))
      ) {
        return false;
      }
      const currentFloor = value['floor'] as number;
      const evDamage = ev['damage'] as number;
      const evHostilityDelta = ev['hostilityDelta'] as number;
      const maxFloorDamage =
        matchedTrap.kind === 'spike_plate'
          ? clampSaveInt(4 + currentFloor * 2, 1, MAX_TRAP_DAMAGE)
          : matchedTrap.kind === 'ember_vent'
            ? clampSaveInt(2 + currentFloor, 1, 12)
            : clampSaveInt(2 + currentFloor, 1, 10);
      const maxFloorHostilityDelta =
        matchedTrap.kind === 'corrode_snare'
          ? clampSaveInt(3 + currentFloor, 1, MAX_TRAP_HOSTILITY_DELTA)
          : 0;
      turnHazardDamage += evDamage;
      if (
        evDamage > maxFloorDamage ||
        turnHazardDamage > (stats['damageTaken'] as number) ||
        evHostilityDelta > maxFloorHostilityDelta ||
        evHostilityDelta > (value['floorHostility'] as number)
      ) {
        return false;
      }
    }
    if (evType === 'corrode_tide_surge') {
      corrodeTideSurgeCount += 1;
      if (
        corrodeTideSurgeCount > 1 ||
        floorThemeMode !== true ||
        validatedFloorTheme === undefined ||
        validatedFloorTheme.ruleId !== 'corrode_tide' ||
        validatedFloorTheme.corrodeTide === undefined ||
        validatedFloorTheme.corrodeTide.phase !== 'surge'
      ) {
        return false;
      }
      if (!isPointInBounds(ev['pos'], width, height)) {
        return false;
      }
      const evPos = ev['pos'] as { readonly x: number; readonly y: number };
      if (
        evPos.x !== playerPos.x ||
        evPos.y !== playerPos.y ||
        validatedFloorTheme.corrodeTide.floodedMask[evPos.y * width + evPos.x] !== true ||
        ev['floorTurn'] !== validatedFloorTheme.turn
      ) {
        return false;
      }
      const evActorUid = ev['actorUid'];
      if (
        (evActorUid === null && isResumablePhase(phase as RunPhase)) ||
        (typeof evActorUid === 'string' && !seenPartyUids.has(evActorUid))
      ) {
        return false;
      }
      const currentFloor = value['floor'] as number;
      const evDamage = ev['damage'] as number;
      const maxSurgeDamage = clampSaveInt(2 + currentFloor, 1, MAX_CORRODE_TIDE_SURGE_DAMAGE);
      turnHazardDamage += evDamage;
      if (evDamage > maxSurgeDamage || turnHazardDamage > (stats['damageTaken'] as number)) {
        return false;
      }
    }
    if (evType === 'stele_brazier_ignited') {
      steleBrazierIgnitedCount += 1;
      if (
        steleBrazierIgnitedCount > 1 ||
        floorThemeMode !== true ||
        validatedFloorTheme === undefined ||
        validatedFloorTheme.ruleId !== 'stele_mist' ||
        !Array.isArray(validatedFloorTheme.steleBraziers)
      ) {
        return false;
      }
      if (!isPointInBounds(ev['pos'], width, height)) {
        return false;
      }
      const evPos = ev['pos'] as { readonly x: number; readonly y: number };
      const evBrazierId = ev['brazierId'];
      const matchedBrazier =
        typeof evBrazierId === 'string'
          ? validatedFloorTheme.steleBraziers.find((b) => b.id === evBrazierId)
          : undefined;
      if (
        matchedBrazier === undefined ||
        matchedBrazier.state !== 'lit' ||
        matchedBrazier.turnsRemaining !== STELE_BRAZIER_DURATION_TURNS_SAVE ||
        matchedBrazier.pos.x !== evPos.x ||
        matchedBrazier.pos.y !== evPos.y ||
        evPos.x !== playerPos.x ||
        evPos.y !== playerPos.y ||
        ev['lightRadius'] !== STELE_BRAZIER_LIGHT_RADIUS_SAVE ||
        ev['durationTurns'] !== STELE_BRAZIER_DURATION_TURNS_SAVE ||
        ev['floorTurn'] !== validatedFloorTheme.turn
      ) {
        return false;
      }
      const alertedIds = ev['alertedEncounterIds'];
      if (
        !Array.isArray(alertedIds) ||
        !alertedIds.every((id) => typeof id === 'string' && seenEncounterIds.has(id))
      ) {
        return false;
      }
    }
    if (evType === 'courtyard_hearth_kindled') {
      courtyardHearthKindledCount += 1;
      if (
        courtyardHearthKindledCount > 1 ||
        floorThemeMode !== true ||
        validatedFloorTheme === undefined ||
        validatedFloorTheme.ruleId !== 'standard_lantern' ||
        !Array.isArray(validatedFloorTheme.courtyardHearths)
      ) {
        return false;
      }
      if (!isPointInBounds(ev['pos'], width, height)) {
        return false;
      }
      const evPos = ev['pos'] as { readonly x: number; readonly y: number };
      const evHearthId = ev['hearthId'];
      const matchedHearth =
        typeof evHearthId === 'string'
          ? validatedFloorTheme.courtyardHearths.find((h) => h.id === evHearthId)
          : undefined;
      if (
        matchedHearth === undefined ||
        matchedHearth.state !== 'kindled' ||
        matchedHearth.turnsRemaining !== COURTYARD_HEARTH_KINDLED_TURNS_SAVE ||
        matchedHearth.pos.x !== evPos.x ||
        matchedHearth.pos.y !== evPos.y ||
        evPos.x !== playerPos.x ||
        evPos.y !== playerPos.y ||
        ev['kindledRadius'] !== COURTYARD_HEARTH_KINDLED_RADIUS_SAVE ||
        ev['emberRadius'] !== COURTYARD_HEARTH_EMBER_RADIUS_SAVE ||
        ev['durationTurns'] !== COURTYARD_HEARTH_KINDLED_TURNS_SAVE ||
        !isBoundedNonNegInt(ev['newlyRevealedTiles'], width * height) ||
        ev['floorTurn'] !== validatedFloorTheme.turn
      ) {
        return false;
      }
      const evBankedId = ev['bankedHearthId'];
      if (evBankedId !== undefined) {
        const matchedBanked =
          typeof evBankedId === 'string'
            ? validatedFloorTheme.courtyardHearths.find((h) => h.id === evBankedId)
            : undefined;
        if (
          matchedBanked === undefined ||
          matchedBanked.id === matchedHearth.id ||
          matchedBanked.state !== 'embers' ||
          matchedBanked.turnsRemaining !== 0
        ) {
          return false;
        }
      }
      const wallIds = ev['revealedCrackedWallIds'];
      if (
        !Array.isArray(wallIds) ||
        (wallIds.length > 0 &&
          (validSecretRooms === undefined ||
            !wallIds.every(
              (id) =>
                typeof id === 'string' &&
                validSecretRooms.some((sr) => sr.id === id && !sr.revealed),
            )))
      ) {
        return false;
      }
    }
    if (
      evType === 'battle_reward_offered' ||
      evType === 'battle_reward_claimed' ||
      evType === 'battle_reward_skipped'
    ) {
      battleRewardEventCount += 1;
      if (
        battleRewardEventCount > 1 ||
        battleRewardMode !== true ||
        phase !== 'explore' ||
        (stats['battlesWon'] as number) < 1
      ) {
        return false;
      }
      const evEncounterId = ev['encounterId'];
      const evSource = ev['source'];
      if (
        typeof evEncounterId !== 'string' ||
        (evSource !== 'elite' && evSource !== 'boss')
      ) {
        return false;
      }
      const matchedEnc = encounters.find((e) => e.id === evEncounterId);
      let isRarePreferredTrialReward = false;
      if (matchedEnc !== undefined) {
        if (
          !matchedEnc.resolved ||
          matchedEnc.tier !== evSource ||
          (evSource === 'boss' && (value['floor'] as number) >= (value['maxFloors'] as number))
        ) {
          return false;
        }
      } else if (eliteTrialMode === true && evSource === 'elite' && validEliteTrials !== undefined) {
        const matchedTrial = validEliteTrials.find((t) => t.id === evEncounterId);
        if (
          matchedTrial === undefined ||
          !matchedTrial.resolved ||
          matchedTrial.rewardKind !== 'rare_relic'
        ) {
          return false;
        }
        isRarePreferredTrialReward = true;
      } else {
        return false;
      }
      if (evType === 'battle_reward_offered') {
        const evRelicIds = ev['relicIds'];
        if (
          validatedPendingBattleReward === undefined ||
          validatedPendingBattleReward.encounterId !== evEncounterId ||
          validatedPendingBattleReward.source !== evSource ||
          !Array.isArray(evRelicIds) ||
          evRelicIds.length !== validatedPendingBattleReward.relicIds.length ||
          !evRelicIds.every((id, idx) => id === validatedPendingBattleReward.relicIds[idx])
        ) {
          return false;
        }
      } else if (evType === 'battle_reward_claimed') {
        const evRelicId = ev['relicId'];
        if (
          validatedPendingBattleReward !== undefined ||
          typeof evRelicId !== 'string' ||
          !seenRelicIds.has(evRelicId)
        ) {
          return false;
        }
        const priorHeldRelicIds = new Set<string>();
        for (const id of seenRelicIds) {
          if (id !== evRelicId) {
            priorHeldRelicIds.add(id);
          }
        }
        const expectedBeforeClaim = deriveExpectedBattleRewardRelicIds(
          value['seed'] as number,
          value['floor'] as number,
          evEncounterId,
          evSource,
          priorHeldRelicIds,
          isRarePreferredTrialReward,
          effectiveRelicsList,
        );
        if (!expectedBeforeClaim.includes(evRelicId)) {
          return false;
        }
      } else if (validatedPendingBattleReward !== undefined) {
        return false;
      }
    }
  }
  if (pactAttemptedCount !== pactResolvedCount) {
    return false;
  }

  const difficultyId = value['difficultyId'];
  if (
    difficultyId !== undefined &&
    (!isValidNonEmptyId(difficultyId) || !lookups.nonStandardDifficultyIds.has(difficultyId))
  ) {
    return false;
  }

  const startingRelicIds = value['startingRelicIds'];
  if (startingRelicIds !== undefined) {
    if (
      !isValidSafeIdArray(startingRelicIds, true) ||
      startingRelicIds.length < 1 ||
      startingRelicIds.length > MAX_STARTING_RELICS ||
      !startingRelicIds.every(
        (id) =>
          effectiveRelicsById.has(id) &&
          effectiveStartingRelicIds.has(id) &&
          seenRelicIds.has(id),
      )
    ) {
      return false;
    }
  }

  return true;
}

function isValidSimEvent(
  value: unknown,
  relicsById: ReadonlyMap<string, RelicDef> = KNOWN_RELICS_BY_ID,
  speciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
  knownBattleRewardRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): boolean {
  if (!isPlainRecord(value) || typeof value['type'] !== 'string') {
    return false;
  }
  const eventType = value['type'];
  if (!Object.prototype.hasOwnProperty.call(VALID_SIM_EVENT_KEYS_BY_TYPE, eventType)) {
    return false;
  }
  const allowedKeys = VALID_SIM_EVENT_KEYS_BY_TYPE[eventType];
  if (allowedKeys === undefined || !hasOnlyAllowedKeys(value, allowedKeys)) {
    return false;
  }
  switch (eventType) {
    case 'run_started':
      return (
        isNonNegSafeInt(value['seed']) &&
        isValidSafeIdArray(value['starterSpeciesIds'], false) &&
        value['starterSpeciesIds'].length >= 1 &&
        value['starterSpeciesIds'].length <= 3
      );
    case 'run_restarted':
      return isNonNegSafeInt(value['seed']);
    case 'phase_changed':
      return (
        typeof value['from'] === 'string' &&
        VALID_RUN_PHASES.has(value['from']) &&
        typeof value['to'] === 'string' &&
        VALID_RUN_PHASES.has(value['to']) &&
        value['from'] !== value['to']
      );
    case 'moved':
      return (
        typeof value['dir'] === 'string' &&
        VALID_DIRECTIONS.has(value['dir']) &&
        isValidPoint(value['from']) &&
        isValidPoint(value['to']) &&
        isPositiveSafeInt(value['floor'])
      );
    case 'move_blocked':
      return (
        typeof value['dir'] === 'string' &&
        VALID_DIRECTIONS.has(value['dir']) &&
        isValidPoint(value['pos'])
      );
    case 'encounter_moved':
      return (
        isValidNonEmptyId(value['encounterId']) &&
        isValidPoint(value['from']) &&
        isValidPoint(value['to']) &&
        typeof value['aiState'] === 'string' &&
        VALID_AI_STATES.has(value['aiState'])
      );
    case 'encounter_triggered':
      return (
        isValidNonEmptyId(value['encounterId']) &&
        isValidNonEmptyId(value['speciesId']) &&
        typeof value['tier'] === 'string' &&
        VALID_ENCOUNTER_TIERS.has(value['tier']) &&
        typeof value['initiatedBy'] === 'string' &&
        VALID_SIDES.has(value['initiatedBy'])
      );
    case 'shrine_claimed':
      return isValidNonEmptyId(value['shrineId']) && isValidPoint(value['pos']);
    case 'sanctuary_entered':
      return isValidNonEmptyId(value['sanctuaryId']) && isValidPoint(value['pos']);
    case 'sanctuary_resolved': {
      const choice = value['choice'];
      const hostilityDelta = value['hostilityDelta'];
      if (
        !isValidNonEmptyId(value['sanctuaryId']) ||
        typeof choice !== 'string' ||
        !VALID_SANCTUARY_CHOICES.has(choice) ||
        !isSafeInt(hostilityDelta)
      ) {
        return false;
      }
      if (choice === 'leave') {
        return hostilityDelta === 0;
      }
      if (choice === 'kindle') {
        return hostilityDelta === 10;
      }
      return hostilityDelta >= -15 && hostilityDelta <= 0;
    }
    case 'vault_entered':
      return (
        isValidNonEmptyId(value['vaultId']) &&
        isValidPoint(value['pos']) &&
        isBoundedPositiveInt(value['alertRadius'], MAX_VAULT_ALERT_RADIUS)
      );
    case 'vault_resolved': {
      const choice = value['choice'];
      if (
        !isValidNonEmptyId(value['vaultId']) ||
        typeof choice !== 'string' ||
        !VALID_VAULT_CHOICES.has(choice)
      ) {
        return false;
      }
      const relicId = value['relicId'];
      if (
        relicId !== undefined &&
        (!isValidNonEmptyId(relicId) ||
          (!relicsById.has(relicId) && !knownBattleRewardRelicIds.has(relicId)))
      ) {
        return false;
      }
      const healed = value['healed'];
      if (healed !== undefined && !isBoundedNonNegInt(healed, MAX_BOUNDED_UNIT_STAT)) {
        return false;
      }
      const hostilityDelta = value['hostilityDelta'];
      if (
        hostilityDelta !== undefined &&
        (!isSafeInt(hostilityDelta) ||
          hostilityDelta < -MAX_BOUNDED_RUN_INT ||
          hostilityDelta > MAX_BOUNDED_RUN_INT)
      ) {
        return false;
      }
      const alertedEncounterIds = value['alertedEncounterIds'];
      if (alertedEncounterIds !== undefined && !isValidSafeIdArray(alertedEncounterIds, true)) {
        return false;
      }
      if (choice === 'leave') {
        if (
          relicId !== undefined ||
          healed !== undefined ||
          (hostilityDelta !== undefined && hostilityDelta !== 0) ||
          (alertedEncounterIds !== undefined && alertedEncounterIds.length > 0)
        ) {
          return false;
        }
      } else if (choice === 'skim') {
        if (
          (relicId !== undefined) === (healed !== undefined) ||
          (hostilityDelta !== undefined && hostilityDelta !== 0) ||
          (alertedEncounterIds !== undefined && alertedEncounterIds.length > 0)
        ) {
          return false;
        }
      } else if (
        (relicId !== undefined) === (healed !== undefined) ||
        (hostilityDelta !== undefined &&
          (hostilityDelta < 0 || hostilityDelta > MAX_VAULT_PLUNDER_HOSTILITY_DELTA))
      ) {
        return false;
      }
      return true;
    }
    case 'altar_entered': {
      const keys = Object.keys(value);
      const pos = value['pos'];
      const kind = value['kind'];
      const hpCostPct = value['hpCostPct'];
      return (
        keys.length === VALID_ALTAR_ENTERED_EVENT_KEYS.size &&
        keys.every((k) => VALID_ALTAR_ENTERED_EVENT_KEYS.has(k)) &&
        isValidNonEmptyId(value['altarId']) &&
        typeof kind === 'string' &&
        VALID_ALTAR_KINDS.has(kind) &&
        isValidPoint(pos) &&
        Object.keys(pos).length === 2 &&
        isSafeInt(hpCostPct) &&
        hpCostPct >= MIN_ALTAR_HP_COST_PCT &&
        hpCostPct <= MAX_ALTAR_HP_COST_PCT
      );
    }
    case 'altar_resolved': {
      const kind = value['kind'];
      const choice = value['choice'];
      const hpSacrificed = value['hpSacrificed'];
      const effect = value['effect'];
      if (
        !isValidNonEmptyId(value['altarId']) ||
        typeof kind !== 'string' ||
        !VALID_ALTAR_KINDS.has(kind) ||
        typeof choice !== 'string' ||
        !VALID_ALTAR_CHOICES.has(choice) ||
        !isBoundedNonNegInt(hpSacrificed, MAX_BOUNDED_UNIT_STAT) ||
        typeof effect !== 'string' ||
        !VALID_ALTAR_EFFECTS.has(effect)
      ) {
        return false;
      }
      const relicId = value['relicId'];
      const maxHpBonus = value['maxHpBonus'];
      const atkBonus = value['atkBonus'];
      const visionRadius = value['visionRadius'];
      const revealedTraps = value['revealedTraps'];
      const revealedNodes = value['revealedNodes'];

      if (choice === 'leave') {
        return (
          effect === 'left' &&
          hpSacrificed === 0 &&
          relicId === undefined &&
          maxHpBonus === undefined &&
          atkBonus === undefined &&
          visionRadius === undefined &&
          revealedTraps === undefined &&
          revealedNodes === undefined
        );
      }
      if (kind === 'vitality_pact') {
        return (
          effect === 'vitality_boost' &&
          relicId === undefined &&
          isBoundedNonNegInt(maxHpBonus, MAX_BOUNDED_UNIT_STAT) &&
          isBoundedNonNegInt(atkBonus, 3) &&
          visionRadius === undefined &&
          revealedTraps === undefined &&
          revealedNodes === undefined
        );
      }
      if (kind === 'charge_pact') {
        if (effect === 'charge_and_relic') {
          return (
            isValidNonEmptyId(relicId) &&
            (relicsById.has(relicId) || knownBattleRewardRelicIds.has(relicId)) &&
            maxHpBonus === undefined &&
            atkBonus === undefined &&
            visionRadius === undefined &&
            revealedTraps === undefined &&
            revealedNodes === undefined
          );
        }
        if (effect === 'charge_and_atk') {
          return (
            relicId === undefined &&
            maxHpBonus === undefined &&
            isBoundedNonNegInt(atkBonus, 6) &&
            visionRadius === undefined &&
            revealedTraps === undefined &&
            revealedNodes === undefined
          );
        }
        return false;
      }
      return (
        effect === 'sight_reveal' &&
        relicId === undefined &&
        maxHpBonus === undefined &&
        atkBonus === undefined &&
        isBoundedPositiveInt(visionRadius, MAX_ALTAR_VISION_RADIUS_SAVE) &&
        isBoundedNonNegInt(revealedTraps, MAX_TRAPS) &&
        isBoundedNonNegInt(revealedNodes, MAX_DUNGEON_DIM * MAX_DUNGEON_DIM)
      );
    }
    case 'elite_trial_entered': {
      const keys = Object.keys(value);
      const pos = value['pos'];
      const kind = value['kind'];
      const rewardKind = value['rewardKind'];
      return (
        keys.length === VALID_ELITE_TRIAL_ENTERED_EVENT_KEYS.size &&
        keys.every((k) => VALID_ELITE_TRIAL_ENTERED_EVENT_KEYS.has(k)) &&
        isValidNonEmptyId(value['eliteTrialId']) &&
        typeof kind === 'string' &&
        VALID_ELITE_TRIAL_KINDS.has(kind) &&
        typeof rewardKind === 'string' &&
        VALID_ELITE_TRIAL_REWARD_KINDS.has(rewardKind) &&
        isValidPoint(pos) &&
        Object.keys(pos).length === 2
      );
    }
    case 'elite_trial_resolved': {
      const kind = value['kind'];
      const rewardKind = value['rewardKind'];
      const choice = value['choice'];
      if (
        !isValidNonEmptyId(value['eliteTrialId']) ||
        typeof kind !== 'string' ||
        !VALID_ELITE_TRIAL_KINDS.has(kind) ||
        typeof rewardKind !== 'string' ||
        !VALID_ELITE_TRIAL_REWARD_KINDS.has(rewardKind) ||
        typeof choice !== 'string' ||
        !VALID_ELITE_TRIAL_CHOICES.has(choice)
      ) {
        return false;
      }
      const relicId = value['relicId'];
      const healed = value['healed'];
      const hostilityDelta = value['hostilityDelta'];
      if (choice === 'leave') {
        return relicId === undefined && healed === undefined && hostilityDelta === undefined;
      }
      if (rewardKind === 'rare_relic') {
        if (healed !== undefined || hostilityDelta !== undefined) {
          return false;
        }
        return (
          relicId === undefined ||
          (isValidNonEmptyId(relicId) &&
            (relicsById.has(relicId) || knownBattleRewardRelicIds.has(relicId)))
        );
      }
      return (
        relicId === undefined &&
        isBoundedNonNegInt(healed, MAX_BOUNDED_UNIT_STAT) &&
        isSafeInt(hostilityDelta) &&
        hostilityDelta >= -MAX_ELITE_TRIAL_HOSTILITY_RELIEF_SAVE &&
        hostilityDelta <= 0
      );
    }
    case 'secret_room_revealed': {
      const keys = Object.keys(value);
      const kind = value['kind'];
      const crackedWallPos = value['crackedWallPos'];
      const pos = value['pos'];
      return (
        keys.length === VALID_SECRET_ROOM_REVEALED_EVENT_KEYS.size &&
        keys.every((k) => VALID_SECRET_ROOM_REVEALED_EVENT_KEYS.has(k)) &&
        isValidNonEmptyId(value['secretRoomId']) &&
        typeof kind === 'string' &&
        VALID_SECRET_ROOM_KINDS.has(kind) &&
        isValidPoint(crackedWallPos) &&
        isValidPoint(pos) &&
        (crackedWallPos.x !== pos.x || crackedWallPos.y !== pos.y)
      );
    }
    case 'secret_room_claimed': {
      const kind = value['kind'];
      const pos = value['pos'];
      if (
        !isValidNonEmptyId(value['secretRoomId']) ||
        typeof kind !== 'string' ||
        !VALID_SECRET_ROOM_KINDS.has(kind) ||
        !isValidPoint(pos)
      ) {
        return false;
      }
      const relicId = value['relicId'];
      const healAmount = value['healAmount'];
      const hostilityDelta = value['hostilityDelta'];
      if (
        relicId !== undefined &&
        (!isValidNonEmptyId(relicId) ||
          (!relicsById.has(relicId) && !knownBattleRewardRelicIds.has(relicId)))
      ) {
        return false;
      }
      if (healAmount !== undefined && !isBoundedNonNegInt(healAmount, MAX_BOUNDED_UNIT_STAT)) {
        return false;
      }
      if (
        hostilityDelta !== undefined &&
        (!isSafeInt(hostilityDelta) ||
          hostilityDelta < -MAX_SECRET_ROOM_HOSTILITY_RELIEF_SAVE ||
          hostilityDelta > 0)
      ) {
        return false;
      }
      if (kind === 'relic_cache') {
        return (relicId !== undefined) !== (healAmount !== undefined) && hostilityDelta === undefined;
      }
      if (kind === 'shrine_alcove') {
        return relicId === undefined && healAmount !== undefined && hostilityDelta !== undefined;
      }
      return (
        (relicId !== undefined) !== (healAmount !== undefined) &&
        hostilityDelta !== undefined &&
        hostilityDelta >= -MAX_SECRET_ROOM_LORE_HOSTILITY_RELIEF_SAVE &&
        hostilityDelta <= 0
      );
    }
    case 'trap_triggered': {
      const keys = Object.keys(value);
      const kind = value['kind'];
      const pos = value['pos'];
      const actorUid = value['actorUid'];
      const damage = value['damage'];
      const chargeGained = value['chargeGained'];
      const hostilityDelta = value['hostilityDelta'];
      if (
        keys.length !== VALID_TRAP_TRIGGERED_EVENT_KEYS.size ||
        !keys.every((k) => VALID_TRAP_TRIGGERED_EVENT_KEYS.has(k)) ||
        !isValidNonEmptyId(value['trapId']) ||
        typeof kind !== 'string' ||
        !VALID_TRAP_KINDS.has(kind) ||
        !isValidPoint(pos) ||
        Object.keys(pos).length !== 2 ||
        (actorUid !== null && !isValidNonEmptyId(actorUid)) ||
        !isBoundedNonNegInt(damage, MAX_TRAP_DAMAGE) ||
        !isBoundedNonNegInt(chargeGained, MAX_TRAP_CHARGE_GAINED) ||
        !isBoundedNonNegInt(hostilityDelta, MAX_TRAP_HOSTILITY_DELTA)
      ) {
        return false;
      }
      if (actorUid === null && (damage > 0 || chargeGained > 0)) {
        return false;
      }
      if (kind === 'spike_plate') {
        return chargeGained === 0 && hostilityDelta === 0;
      }
      if (kind === 'ember_vent') {
        return damage <= 12 && hostilityDelta === 0;
      }
      return damage <= 10 && chargeGained === 0;
    }
    case 'corrode_tide_surge': {
      const keys = Object.keys(value);
      const pos = value['pos'];
      const actorUid = value['actorUid'];
      const damage = value['damage'];
      const floorTurn = value['floorTurn'];
      if (
        keys.length !== VALID_CORRODE_TIDE_SURGE_EVENT_KEYS.size ||
        !keys.every((k) => VALID_CORRODE_TIDE_SURGE_EVENT_KEYS.has(k)) ||
        !isValidPoint(pos) ||
        Object.keys(pos).length !== 2 ||
        (actorUid !== null && !isValidNonEmptyId(actorUid)) ||
        !isBoundedNonNegInt(damage, MAX_CORRODE_TIDE_SURGE_DAMAGE) ||
        !isBoundedPositiveInt(floorTurn, MAX_FLOOR_THEME_TURN)
      ) {
        return false;
      }
      if (actorUid === null && damage > 0) {
        return false;
      }
      return true;
    }
    case 'stele_brazier_ignited': {
      const keys = Object.keys(value);
      const brazierId = value['brazierId'];
      const pos = value['pos'];
      const lightRadius = value['lightRadius'];
      const durationTurns = value['durationTurns'];
      const alertedEncounterIds = value['alertedEncounterIds'];
      const floorTurn = value['floorTurn'];
      if (
        keys.length !== VALID_STELE_BRAZIER_IGNITED_EVENT_KEYS.size ||
        !keys.every((k) => VALID_STELE_BRAZIER_IGNITED_EVENT_KEYS.has(k)) ||
        !isValidNonEmptyId(brazierId) ||
        !isValidPoint(pos) ||
        Object.keys(pos).length !== 2 ||
        lightRadius !== STELE_BRAZIER_LIGHT_RADIUS_SAVE ||
        durationTurns !== STELE_BRAZIER_DURATION_TURNS_SAVE ||
        !isBoundedPositiveInt(floorTurn, MAX_FLOOR_THEME_TURN) ||
        !Array.isArray(alertedEncounterIds) ||
        alertedEncounterIds.length > MAX_ID_ARRAY_LEN
      ) {
        return false;
      }
      const seenAlerted = new Set<string>();
      for (const id of alertedEncounterIds) {
        if (!isValidNonEmptyId(id) || seenAlerted.has(id)) {
          return false;
        }
        seenAlerted.add(id);
      }
      return true;
    }
    case 'courtyard_hearth_kindled': {
      const keys = Object.keys(value);
      const hearthId = value['hearthId'];
      const pos = value['pos'];
      const kindledRadius = value['kindledRadius'];
      const emberRadius = value['emberRadius'];
      const durationTurns = value['durationTurns'];
      const bankedHearthId = value['bankedHearthId'];
      const newlyRevealedTiles = value['newlyRevealedTiles'];
      const revealedCrackedWallIds = value['revealedCrackedWallIds'];
      const floorTurn = value['floorTurn'];
      const hasBanked = bankedHearthId !== undefined;
      const expectedKeyCount = hasBanked
        ? VALID_COURTYARD_HEARTH_KINDLED_EVENT_KEYS.size
        : VALID_COURTYARD_HEARTH_KINDLED_EVENT_KEYS.size - 1;
      if (
        keys.length !== expectedKeyCount ||
        !keys.every((k) => VALID_COURTYARD_HEARTH_KINDLED_EVENT_KEYS.has(k)) ||
        !isValidNonEmptyId(hearthId) ||
        !isValidPoint(pos) ||
        Object.keys(pos).length !== 2 ||
        kindledRadius !== COURTYARD_HEARTH_KINDLED_RADIUS_SAVE ||
        emberRadius !== COURTYARD_HEARTH_EMBER_RADIUS_SAVE ||
        durationTurns !== COURTYARD_HEARTH_KINDLED_TURNS_SAVE ||
        (hasBanked && (!isValidNonEmptyId(bankedHearthId) || bankedHearthId === hearthId)) ||
        !isBoundedNonNegInt(newlyRevealedTiles, MAX_DUNGEON_DIM * MAX_DUNGEON_DIM) ||
        !isBoundedPositiveInt(floorTurn, MAX_FLOOR_THEME_TURN) ||
        !Array.isArray(revealedCrackedWallIds) ||
        revealedCrackedWallIds.length > MAX_SECRET_ROOMS
      ) {
        return false;
      }
      const seenWallIds = new Set<string>();
      for (const id of revealedCrackedWallIds) {
        if (!isValidNonEmptyId(id) || seenWallIds.has(id)) {
          return false;
        }
        seenWallIds.add(id);
      }
      return true;
    }
    case 'waited':
      return isNonNegSafeInt(value['tick']);
    case 'interacted':
      return isPositiveSafeInt(value['floor']) && isValidPoint(value['pos']);
    case 'floor_descended':
      return (
        isPositiveSafeInt(value['floor']) &&
        value['floor'] >= 2 &&
        typeof value['isBossFloor'] === 'boolean'
      );
    case 'boss_appeared':
      return (
        isValidNonEmptyId(value['encounterId']) &&
        isValidNonEmptyId(value['speciesId']) &&
        isPositiveSafeInt(value['floor'])
      );
    case 'attack_resolved':
      return (
        isValidNonEmptyId(value['actorUid']) &&
        isValidNonEmptyId(value['targetUid']) &&
        isValidNonEmptyId(value['skillId']) &&
        isBoundedNonNegInt(value['damage']) &&
        typeof value['relation'] === 'string' &&
        VALID_RELATIONS.has(value['relation']) &&
        typeof value['isCrit'] === 'boolean' &&
        isBoundedNonNegInt(value['blockedByShield'])
      );
    case 'heal_resolved':
      return (
        isValidNonEmptyId(value['actorUid']) &&
        isValidNonEmptyId(value['targetUid']) &&
        isBoundedNonNegInt(value['amount']) &&
        isBoundedNonNegInt(value['resultingHp'])
      );
    case 'attack_missed':
      return (
        isValidNonEmptyId(value['actorUid']) &&
        isValidNonEmptyId(value['targetUid']) &&
        isValidNonEmptyId(value['skillId'])
      );
    case 'shield_broken':
      return isValidNonEmptyId(value['targetUid']);
    case 'weakness_applied':
      return (
        isValidNonEmptyId(value['targetUid']) &&
        isBoundedNonNegInt(value['stacks'], 5) &&
        isBoundedNonNegInt(value['totalWeakness'], 5)
      );
    case 'status_applied':
      return (
        isValidNonEmptyId(value['targetUid']) &&
        isValidNonEmptyId(value['statusId']) &&
        VALID_STATUS_IDS.has(value['statusId']) &&
        isBoundedNonNegInt(value['stacks'], MAX_PENDING_ECHO_STACKS_SAVE)
      );
    case 'status_damage':
      return (
        isValidNonEmptyId(value['targetUid']) &&
        (value['statusId'] === 'corrode' || value['statusId'] === 'ember_recoil') &&
        isBoundedNonNegInt(value['damage']) &&
        isBoundedNonNegInt(value['blockedByShield']) &&
        isBoundedNonNegInt(value['remainingHp']) &&
        isBoundedNonNegInt(value['stacks'], MAX_PENDING_ECHO_STACKS_SAVE)
      );
    case 'active_switched':
      return (
        isBoundedNonNegInt(value['fromIndex'], 2) &&
        isBoundedNonNegInt(value['toIndex'], 2) &&
        value['fromIndex'] !== value['toIndex']
      );
    case 'pact_attempted':
      return (
        isValidNonEmptyId(value['speciesId']) &&
        isValidNonEmptyId(value['targetUid']) &&
        isBoundedNonNegInt(value['chanceBp'], 10000)
      );
    case 'pact_resolved':
      return (
        isValidNonEmptyId(value['speciesId']) &&
        typeof value['succeeded'] === 'boolean' &&
        isBoundedNonNegInt(value['chanceBp'], 10000) &&
        typeof value['enraged'] === 'boolean' &&
        !(value['succeeded'] === true && value['enraged'] === true)
      );
    case 'unit_fainted':
      return (
        isValidNonEmptyId(value['uid']) &&
        typeof value['side'] === 'string' &&
        VALID_SIDES.has(value['side'])
      );
    case 'fled':
      return typeof value['succeeded'] === 'boolean' && isBoundedNonNegInt(value['hostilityDelta']);
    case 'battle_reward_offered': {
      const keys = Object.keys(value);
      const source = value['source'];
      const relicIds = value['relicIds'];
      if (
        keys.length !== VALID_BATTLE_REWARD_OFFERED_EVENT_KEYS.size ||
        !keys.every((k) => VALID_BATTLE_REWARD_OFFERED_EVENT_KEYS.has(k)) ||
        !isValidNonEmptyId(value['encounterId']) ||
        typeof source !== 'string' ||
        !VALID_BATTLE_REWARD_SOURCES.has(source)
      ) {
        return false;
      }
      const maxChoices = source === 'boss' ? 3 : 2;
      return (
        isValidSafeIdArray(relicIds, true) &&
        relicIds.length >= 1 &&
        relicIds.length <= maxChoices &&
        relicIds.every((id) => relicsById.has(id) || knownBattleRewardRelicIds.has(id))
      );
    }
    case 'battle_reward_claimed': {
      const keys = Object.keys(value);
      const source = value['source'];
      const relicId = value['relicId'];
      return (
        keys.length === VALID_BATTLE_REWARD_CLAIMED_EVENT_KEYS.size &&
        keys.every((k) => VALID_BATTLE_REWARD_CLAIMED_EVENT_KEYS.has(k)) &&
        isValidNonEmptyId(value['encounterId']) &&
        typeof source === 'string' &&
        VALID_BATTLE_REWARD_SOURCES.has(source) &&
        isValidNonEmptyId(relicId) &&
        (relicsById.has(relicId) || knownBattleRewardRelicIds.has(relicId))
      );
    }
    case 'battle_reward_skipped': {
      const keys = Object.keys(value);
      const source = value['source'];
      return (
        keys.length === VALID_BATTLE_REWARD_SKIPPED_EVENT_KEYS.size &&
        keys.every((k) => VALID_BATTLE_REWARD_SKIPPED_EVENT_KEYS.has(k)) &&
        isValidNonEmptyId(value['encounterId']) &&
        typeof source === 'string' &&
        VALID_BATTLE_REWARD_SOURCES.has(source)
      );
    }
    case 'reward_chosen':
      return value['optionIndex'] === -1 || isNonNegSafeInt(value['optionIndex']);
    case 'action_ignored':
      return (
        typeof value['inputType'] === 'string' &&
        VALID_INPUT_TYPES.has(value['inputType']) &&
        isValidNonEmptyId(value['reason'])
      );
    case 'boss_phase_changed': {
      const fromPhase = value['fromPhase'];
      const toPhase = value['toPhase'];
      return (
        hasExactRecordKeys(value, VALID_BOSS_PHASE_CHANGED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        getRegisteredBossSaveSpec(value['archetypeId']) !== undefined &&
        ((fromPhase === 1 && toPhase === 2) || (fromPhase === 2 && toPhase === 3)) &&
        isBoundedNonNegInt(value['shieldGained'], MAX_BOUNDED_UNIT_STAT) &&
        isBoundedNonNegInt(value['spdDelta'], MAX_BOUNDED_UNIT_STAT)
      );
    }
    case 'boss_charge_started':
      return (
        hasExactRecordKeys(value, VALID_BOSS_CHARGE_STARTED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        isValidCompactBossId(value['ultimateId']) &&
        typeof value['element'] === 'string' &&
        VALID_ELEMENTS.has(value['element']) &&
        isBoundedPositiveInt(value['remainingTurns'], MAX_BOSS_CHARGE_TURNS_SAVE) &&
        isBoundedNonNegInt(value['shieldGained'], MAX_BOUNDED_UNIT_STAT) &&
        isValidBossInterruptKindList(value['interruptKinds'])
      );
    case 'boss_charge_interrupted':
      return (
        hasOnlyAllowedRecordKeys(value, VALID_BOSS_CHARGE_INTERRUPTED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        isValidCompactBossId(value['ultimateId']) &&
        typeof value['reason'] === 'string' &&
        VALID_BOSS_INTERRUPT_KINDS.has(value['reason']) &&
        isBoundedNonNegInt(value['selfDamage'], MAX_BOUNDED_UNIT_STAT) &&
        isBoundedNonNegInt(value['weaknessApplied'], 5) &&
        isBoundedNonNegInt(value['vulnerableApplied'], MAX_STATUS_STACKS_SAVE) &&
        (value['phase'] === undefined ||
          value['phase'] === 1 ||
          value['phase'] === 2 ||
          value['phase'] === 3)
      );
    case 'boss_ultimate_unleashed':
      return (
        hasOnlyAllowedRecordKeys(value, VALID_BOSS_ULTIMATE_UNLEASHED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        isValidCompactBossId(value['ultimateId']) &&
        typeof value['element'] === 'string' &&
        VALID_ELEMENTS.has(value['element']) &&
        isBoundedNonNegInt(value['totalDamage'], MAX_BOUNDED_UNIT_STAT) &&
        isBoundedPositiveInt(value['targetsHit'], 3) &&
        (value['phase'] === undefined ||
          value['phase'] === 1 ||
          value['phase'] === 2 ||
          value['phase'] === 3) &&
        (value['targetRow'] === undefined ||
          value['targetRow'] === 'front' ||
          value['targetRow'] === 'back' ||
          value['targetRow'] === 'all')
      );
    case 'boss_summoned':
      return (
        hasExactRecordKeys(value, VALID_BOSS_SUMMONED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        isValidNonEmptyId(value['summonedUid']) &&
        isValidNonEmptyId(value['speciesId']) &&
        speciesById.has(value['speciesId']) &&
        value['row'] === 'back' &&
        isBoundedPositiveInt(value['scaleBp'], MAX_BOSS_POWER_SCALE_BP_SAVE)
      );
    case 'boss_element_shifted':
      return (
        hasExactRecordKeys(value, VALID_BOSS_ELEMENT_SHIFTED_EVENT_KEYS) &&
        isValidNonEmptyId(value['bossUid']) &&
        typeof value['fromElement'] === 'string' &&
        VALID_ELEMENTS.has(value['fromElement']) &&
        typeof value['toElement'] === 'string' &&
        VALID_ELEMENTS.has(value['toElement']) &&
        value['fromElement'] !== value['toElement'] &&
        (value['phase'] === 2 || value['phase'] === 3)
      );
    case 'boss_defeated': {
      const relicRewardGranted = value['relicRewardGranted'];
      const relicId = value['relicId'];
      if (
        !hasOnlyAllowedRecordKeys(value, VALID_BOSS_DEFEATED_EVENT_KEYS) ||
        !isValidNonEmptyId(value['bossUid']) ||
        getRegisteredBossSaveSpec(value['archetypeId']) === undefined ||
        !isBoundedPositiveInt(value['floor'], 1000) ||
        (value['finalPhase'] !== 1 && value['finalPhase'] !== 2 && value['finalPhase'] !== 3) ||
        (value['outcome'] !== 'slain' && value['outcome'] !== 'pacted') ||
        !isBoundedNonNegInt(value['partyHealAmount'], MAX_BOUNDED_UNIT_STAT) ||
        typeof relicRewardGranted !== 'boolean'
      ) {
        return false;
      }
      if (relicRewardGranted) {
        return (
          isValidNonEmptyId(relicId) &&
          (relicsById.has(relicId) || knownBattleRewardRelicIds.has(relicId))
        );
      }
      return relicId === undefined;
    }
    case 'encounters_dispersed': {
      const ids = value['encounterIds'];
      return (
        hasExactRecordKeys(value, VALID_ENCOUNTERS_DISPERSED_EVENT_KEYS) &&
        isBoundedPositiveInt(value['floor'], 1000) &&
        isBoundedPositiveInt(value['count'], MAX_ENCOUNTERS) &&
        isValidSafeIdArray(ids, true) &&
        ids.length === value['count'] &&
        ids.length <= MAX_ENCOUNTERS
      );
    }
    default:
      return false;
  }
}

export function isResumablePhase(phase: RunPhase): boolean {
  return phase === 'explore' || phase === 'battle';
}

export function resolveDefaultStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { readonly localStorage?: unknown }).localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return candidate as StorageLike;
    }
    return null;
  } catch {
    return null;
  }
}

function getStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) {
    return override;
  }
  return resolveDefaultStorage();
}

function safeGetItem(storage: StorageLike, key: string): { readonly ok: boolean; readonly value: string | null } {
  try {
    const raw: unknown = storage.getItem(key);
    return { ok: true, value: typeof raw === 'string' ? raw : null };
  } catch {
    return { ok: false, value: null };
  }
}

function safeRemoveItem(storage: StorageLike, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors in restricted environments.
  }
}

function safeTimestamp(now?: () => number): number {
  try {
    const raw = (now ?? Date.now)();
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw))
      : 0;
  } catch {
    return 0;
  }
}

const SET_PROTOTYPE_HAS = Set.prototype.has;
const SET_PROTOTYPE_SIZE_GET = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get;

function safeReadOptionProp<T>(
  options: unknown,
  key: string,
): { readonly ok: true; readonly value: T | undefined } | { readonly ok: false } {
  if (options === undefined || options === null) {
    return { ok: true, value: undefined };
  }
  if (typeof options !== 'object') {
    return { ok: false };
  }
  try {
    if (Array.isArray(options)) {
      return { ok: false };
    }
    return { ok: true, value: (options as Record<string, unknown>)[key] as T | undefined };
  } catch {
    return { ok: false };
  }
}

function isSafeStringSet(value: unknown): value is ReadonlySet<string> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    // Validate genuine [[SetData]] internal slot and intrinsic size without invoking arbitrary prototype getters/methods.
    if (typeof SET_PROTOTYPE_HAS.call(value, '') !== 'boolean') {
      return false;
    }
    if (SET_PROTOTYPE_SIZE_GET === undefined) {
      return false;
    }
    const size = SET_PROTOTYPE_SIZE_GET.call(value);
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      return false;
    }
    if (
      Object.prototype.hasOwnProperty.call(value, 'has') ||
      Object.prototype.hasOwnProperty.call(value, 'size')
    ) {
      return false;
    }
    if (
      Object.getPrototypeOf(value) !== Set.prototype ||
      Object.getOwnPropertyDescriptor(Set.prototype, 'has')?.value !== SET_PROTOTYPE_HAS ||
      Set.prototype.has !== SET_PROTOTYPE_HAS ||
      Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get !== SET_PROTOTYPE_SIZE_GET
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function safeStringSetHas(set: ReadonlySet<string>, value: string): boolean {
  try {
    return SET_PROTOTYPE_HAS.call(set, value) === true;
  } catch {
    return false;
  }
}

export function clearRunSave(storage?: StorageLike | null): void {
  const target = getStorage(storage);
  if (target === null) {
    return;
  }
  safeRemoveItem(target, RUN_STORAGE_KEY);
}

export function saveMetaProgress(
  meta: MetaProgress,
  storage?: StorageLike | null,
  now?: () => number,
  options?: { readonly content?: ContentPack },
): SaveWriteResult {
  const target = getStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'unavailable' };
  }

  let serialized: string;
  try {
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
    const rawContent = options !== undefined && options !== null ? options.content : undefined;
    const lookups = resolveContentLookupContext(rawContent);
    if (lookups === null) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
    const pack = lookups.pack;
    const effectiveKnownSpeciesIds = lookups.knownSpeciesIds;
    const effectiveKnownAffixIds = lookups.knownAffixIds;
    const effectiveKnownRelicIds = lookups.knownRelicIds;

    const unlockedRelicIds: string[] = [];
    const rawUnlockedRelicIds = meta.unlockedRelicIds;
    const rawUnlockedRelicIdsLen = readBoundedArrayLength(
      rawUnlockedRelicIds,
      MAX_SAFE_META_ARRAY_SCAN,
    );
    if (rawUnlockedRelicIdsLen !== null) {
      const relicList = rawUnlockedRelicIds as readonly unknown[];
      const seenRelicIds = new Set<string>();
      for (let i = 0; i < rawUnlockedRelicIdsLen; i += 1) {
        if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
          break;
        }
        if (!Object.prototype.hasOwnProperty.call(relicList, i)) {
          continue;
        }
        const raw = relicList[i];
        if (typeof raw !== 'string') {
          continue;
        }
        const trimmed = raw.trim();
        if (
          trimmed.length > 0 &&
          trimmed.length <= MAX_ID_LENGTH &&
          !isUnsafeKey(trimmed) &&
          effectiveKnownRelicIds.has(trimmed) &&
          !seenRelicIds.has(trimmed)
        ) {
          seenRelicIds.add(trimmed);
          unlockedRelicIds.push(trimmed);
        }
      }
    }
    unlockedRelicIds.sort(compareCodeUnits);

    const bestFloor = Math.min(1000, safeNonNegInt(meta.bestFloor));
    const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(meta.runsCompleted));
    const runsAttempted = Math.min(
      MAX_BOUNDED_RUN_INT,
      Math.max(runsCompleted, safeNonNegInt(meta.runsAttempted)),
    );

    const rawCodex = meta.codex;
    const rawCodexEntries =
      rawCodex !== null && typeof rawCodex === 'object' && !Array.isArray(rawCodex)
        ? rawCodex.entries
        : null;
    const rawTotalSpeciesCount =
      rawCodex !== null && typeof rawCodex === 'object' && !Array.isArray(rawCodex)
        ? rawCodex.totalSpeciesCount
        : Number.NaN;
    const hasSanitizableCodex =
      rawCodex !== null &&
      typeof rawCodex === 'object' &&
      !Array.isArray(rawCodex) &&
      rawCodexEntries !== null &&
      typeof rawCodexEntries === 'object' &&
      !Array.isArray(rawCodexEntries) &&
      typeof rawTotalSpeciesCount === 'number' &&
      Number.isFinite(rawTotalSpeciesCount) &&
      rawTotalSpeciesCount >= 1;
    if (!hasSanitizableCodex) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
    const normalizedTotalSpecies = Math.min(
      MAX_BOUNDED_RUN_INT,
      Math.floor(rawTotalSpeciesCount),
    );
    let sanitizedCodex: CodexSnapshot = mergeCodexMonotonic(
      undefined,
      rawCodex,
      normalizedTotalSpecies,
      {
        knownAffixIds: effectiveKnownAffixIds,
      },
    );
    if (!isValidCodexSnapshot(sanitizedCodex, effectiveKnownSpeciesIds, effectiveKnownAffixIds)) {
      sanitizedCodex = mergeCodexMonotonic(undefined, rawCodex, normalizedTotalSpecies, {
        knownSpeciesIds: effectiveKnownSpeciesIds ?? KNOWN_SPECIES_IDS,
        knownAffixIds: effectiveKnownAffixIds,
      });
    }
    if (!isValidCodexSnapshot(sanitizedCodex, effectiveKnownSpeciesIds, effectiveKnownAffixIds)) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }

    const sanitizedForEval: MetaProgress = {
      codex: sanitizedCodex,
      unlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
    };
    const evaluated: MetaEvaluationResult = evaluateMetaProgress(sanitizedForEval, pack);
    const defaultStarters: readonly string[] = resolveDefaultStarterSpeciesIds(pack);
    const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
    const unlockedStartingRelicSet = new Set(evaluated.unlockedStartingRelicIds);
    const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
    const unlockedRuleById = buildUnlockedRuleMap(evaluated);

    const selectedStarterIds = resolveValidSelectedStarterIds(
      meta.selectedStarterIds,
      unlockedStarterSet,
      defaultStarters,
    );
    const rawSelectedStartingRelicId = meta.selectedStartingRelicId;
    const selectedStartingRelicId =
      typeof rawSelectedStartingRelicId === 'string' &&
      isValidNonEmptyId(rawSelectedStartingRelicId) &&
      unlockedStartingRelicSet.has(rawSelectedStartingRelicId)
        ? rawSelectedStartingRelicId
        : null;
    const rawSelectedDifficultyId = meta.selectedDifficultyId;
    const selectedDifficultyId =
      typeof rawSelectedDifficultyId === 'string' &&
      isValidNonEmptyId(rawSelectedDifficultyId) &&
      unlockedDifficultySet.has(rawSelectedDifficultyId)
        ? rawSelectedDifficultyId
        : 'standard';

    const rawLastRunSummary = meta.lastRunSummary;
    let lastRunSummary: HubLastRunSummary | null = null;
    if (
      rawLastRunSummary !== undefined &&
      rawLastRunSummary !== null &&
      isValidHubLastRunSummary(rawLastRunSummary)
    ) {
      const clonedSummary = cloneHubLastRunSummary(rawLastRunSummary);
      if (
        isValidHubLastRunSummary(clonedSummary) &&
        isConsistentHubLastRunSummary(
          clonedSummary,
          sanitizedCodex,
          bestFloor,
          runsCompleted,
          runsAttempted,
          unlockedDifficultySet,
        )
      ) {
        lastRunSummary = clonedSummary;
      }
    }

    const filteredUnlocks: MetaUnlockNotice[] = [];
    const rawLastRunUnlocks = meta.lastRunUnlocks;
    const rawLastRunUnlocksLen = readBoundedArrayLength(
      rawLastRunUnlocks,
      MAX_SAFE_META_ARRAY_SCAN,
    );
    if (rawLastRunUnlocksLen !== null) {
      const unlockList = rawLastRunUnlocks as readonly unknown[];
      const seenNoticeIds = new Set<string>();
      for (let i = 0; i < rawLastRunUnlocksLen; i += 1) {
        if (filteredUnlocks.length >= MAX_META_UNLOCK_NOTICES) {
          break;
        }
        if (!Object.prototype.hasOwnProperty.call(unlockList, i)) {
          continue;
        }
        const notice = unlockList[i];
        if (!isValidMetaUnlockNotice(notice)) {
          continue;
        }
        const clonedNotice = cloneMetaUnlockNotices([notice])[0];
        if (
          clonedNotice === undefined ||
          !isValidMetaUnlockNotice(clonedNotice) ||
          seenNoticeIds.has(clonedNotice.id) ||
          !isConsistentMetaUnlockNotice(
            clonedNotice,
            unlockedRuleById,
            unlockedStarterSet,
            unlockedStartingRelicSet,
            unlockedDifficultySet,
          )
        ) {
          continue;
        }
        seenNoticeIds.add(clonedNotice.id);
        filteredUnlocks.push(clonedNotice);
      }
    }
    const lastRunUnlocks: readonly MetaUnlockNotice[] = filteredUnlocks;
    const rawChronicle = meta.chronicle;
    const firstPassChronicle = sanitizeChronicleForMeta(
      rawChronicle,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedDifficultySet,
    );
    const reSanitizedChronicle =
      firstPassChronicle !== undefined
        ? sanitizeChronicleForMeta(
            firstPassChronicle,
            bestFloor,
            runsCompleted,
            runsAttempted,
            unlockedDifficultySet,
          )
        : undefined;
    const sanitizedChronicle =
      reSanitizedChronicle !== undefined &&
      !containsUnsafeOwnKey(reSanitizedChronicle) &&
      isValidRunChronicle(reSanitizedChronicle) &&
      isConsistentRunChronicle(
        reSanitizedChronicle,
        bestFloor,
        runsCompleted,
        runsAttempted,
      ) &&
      isConsistentRunChronicle(
        reSanitizedChronicle,
        bestFloor,
        runsCompleted,
        runsAttempted,
        unlockedDifficultySet,
      )
        ? reSanitizedChronicle
        : undefined;
    const firstPassDifficultyRecords = sanitizeDifficultyRecordsForMeta(
      meta.difficultyRecords,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedDifficultySet,
    );
    const reSanitizedDifficultyRecords =
      firstPassDifficultyRecords !== undefined
        ? sanitizeDifficultyRecordsForMeta(
            firstPassDifficultyRecords,
            bestFloor,
            runsCompleted,
            runsAttempted,
            unlockedDifficultySet,
          )
        : undefined;
    const sanitizedDifficultyRecords =
      reSanitizedDifficultyRecords !== undefined &&
      !containsUnsafeOwnKey(reSanitizedDifficultyRecords) &&
      isValidDifficultyRecords(reSanitizedDifficultyRecords) &&
      isConsistentDifficultyRecords(
        reSanitizedDifficultyRecords,
        bestFloor,
        runsCompleted,
        runsAttempted,
      ) &&
      isConsistentDifficultyRecords(
        reSanitizedDifficultyRecords,
        bestFloor,
        runsCompleted,
        runsAttempted,
        unlockedDifficultySet,
      )
        ? reSanitizedDifficultyRecords
        : undefined;

    if (
      !isValidSafeIdArray(unlockedRelicIds, true) ||
      !unlockedRelicIds.every((id) => effectiveKnownRelicIds.has(id)) ||
      !isValidSafeIdArray(evaluated.unlockedStarterIds, true) ||
      !isValidSafeIdArray(evaluated.unlockedStartingRelicIds, true) ||
      !isValidSafeIdArray(evaluated.unlockedDifficultyIds, true) ||
      !isValidSafeIdArray(evaluated.unlockedRuleIds, true) ||
      !isValidSafeIdArray(selectedStarterIds, true) ||
      selectedStarterIds.length < 1 ||
      selectedStarterIds.length > 3 ||
      !selectedStarterIds.every((id) => unlockedStarterSet.has(id))
    ) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }

    const hashBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: sanitizedCodex,
      unlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedStarterIds: evaluated.unlockedStarterIds,
      unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
      unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
      unlockedRuleIds: evaluated.unlockedRuleIds,
      selectedStarterIds,
      selectedStartingRelicId,
      selectedDifficultyId,
      lastRunSummary,
      lastRunUnlocks,
      ...(sanitizedChronicle !== undefined ? { chronicle: sanitizedChronicle } : {}),
      ...(sanitizedDifficultyRecords !== undefined
        ? { difficultyRecords: sanitizedDifficultyRecords }
        : {}),
    };
    const metaHash = computeMetaHash(hashBody);
    const payload: MetaSavePayload = {
      schemaVersion: META_SCHEMA_VERSION,
      savedAt: safeTimestamp(now),
      metaHash,
      codex: sanitizedCodex,
      unlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedStarterIds: evaluated.unlockedStarterIds,
      unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
      unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
      unlockedRuleIds: evaluated.unlockedRuleIds,
      selectedStarterIds,
      selectedStartingRelicId,
      selectedDifficultyId,
      lastRunSummary,
      lastRunUnlocks,
      ...(sanitizedChronicle !== undefined ? { chronicle: sanitizedChronicle } : {}),
      ...(sanitizedDifficultyRecords !== undefined
        ? { difficultyRecords: sanitizedDifficultyRecords }
        : {}),
    };
    if (containsUnsafeOwnKey(payload)) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
    serialized = JSON.stringify(payload);
    if (serialized.length > MAX_META_SAVE_CHARS) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
  } catch {
    return { ok: false, reason: 'invalid_meta_fields' };
  }

  try {
    target.setItem(META_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

function canonicalizeCodexEntriesPreservingTotals(codex: CodexSnapshot): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  const sortedKeys = Object.keys(codex.entries).sort(compareCodeUnits);
  for (const key of sortedKeys) {
    const entry = Object.prototype.hasOwnProperty.call(codex.entries, key)
      ? codex.entries[key]
      : undefined;
    if (entry === undefined) {
      continue;
    }
    entries[key] = {
      speciesId: entry.speciesId,
      seenCount: entry.seenCount,
      pactedCount: entry.pactedCount,
      discoveredAffixes: [...entry.discoveredAffixes].sort(compareCodeUnits),
    };
  }
  return {
    entries,
    pactedSpeciesCount: codex.pactedSpeciesCount,
    totalSpeciesCount: codex.totalSpeciesCount,
    globalBonusBp: codex.globalBonusBp,
  };
}

export function loadMetaSave(
  storage?: StorageLike | null,
  options?: {
    readonly knownSpeciesIds?: ReadonlySet<string>;
    readonly knownAffixIds?: ReadonlySet<string>;
    readonly knownRelicIds?: ReadonlySet<string>;
    readonly content?: ContentPack;
  },
): LoadResult<MetaSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const rawRes = safeGetItem(target, META_STORAGE_KEY);
  if (!rawRes.ok) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  if (rawRes.value === null) {
    return { status: 'empty', reason: 'not_found' };
  }
  if (rawRes.value.length > MAX_META_SAVE_CHARS) {
    return { status: 'corrupted', reason: 'oversized_payload' };
  }
  if (rawRes.value.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawRes.value) as unknown;
  } catch {
    return { status: 'corrupted', reason: 'invalid_json' };
  }

  if (!isPlainRecord(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  const version = parsed['schemaVersion'];
  if (typeof version === 'string') {
    return { status: 'version_mismatch', foundVersion: version };
  }
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    Object.is(version, -0) ||
    version < 1
  ) {
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }
  if (version > META_SCHEMA_VERSION) {
    return { status: 'version_mismatch', foundVersion: version };
  }

  if (containsUnsafeOwnKey(parsed)) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  const contentRead = safeReadOptionProp<ContentPack>(options, 'content');
  const knownSpeciesRead = safeReadOptionProp<ReadonlySet<string>>(options, 'knownSpeciesIds');
  const knownAffixRead = safeReadOptionProp<ReadonlySet<string>>(options, 'knownAffixIds');
  const knownRelicRead = safeReadOptionProp<ReadonlySet<string>>(options, 'knownRelicIds');
  if (!contentRead.ok || !knownSpeciesRead.ok || !knownAffixRead.ok || !knownRelicRead.ok) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }
  if (
    (knownSpeciesRead.value !== undefined && !isSafeStringSet(knownSpeciesRead.value)) ||
    (knownAffixRead.value !== undefined && !isSafeStringSet(knownAffixRead.value)) ||
    (knownRelicRead.value !== undefined && !isSafeStringSet(knownRelicRead.value))
  ) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  const lookups = resolveContentLookupContext(contentRead.value);
  if (lookups === null) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }
  const pack = lookups.pack;
  const effectiveKnownSpeciesIds: ReadonlySet<string> | undefined =
    knownSpeciesRead.value !== undefined ? knownSpeciesRead.value : lookups.knownSpeciesIds;
  const effectiveKnownAffixIds: ReadonlySet<string> =
    knownAffixRead.value !== undefined ? knownAffixRead.value : lookups.knownAffixIds;
  const effectiveKnownRelicIds: ReadonlySet<string> =
    knownRelicRead.value !== undefined ? knownRelicRead.value : lookups.knownRelicIds;

  const savedAt = parsed['savedAt'];
  const codex = parsed['codex'];
  const unlockedRelicIds = parsed['unlockedRelicIds'];
  const bestFloor = parsed['bestFloor'];
  const runsCompleted = parsed['runsCompleted'];
  const runsAttempted = parsed['runsAttempted'];

  if (
    !isNonNegSafeInt(savedAt) ||
    !isValidCodexSnapshot(codex, effectiveKnownSpeciesIds, effectiveKnownAffixIds) ||
    !isValidSafeIdArray(unlockedRelicIds, true) ||
    !unlockedRelicIds.every((id) => safeStringSetHas(effectiveKnownRelicIds, id)) ||
    !isBoundedNonNegInt(bestFloor) ||
    bestFloor > 1000 ||
    !isBoundedNonNegInt(runsCompleted) ||
    !isBoundedNonNegInt(runsAttempted) ||
    runsCompleted > runsAttempted
  ) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  const canonicalUnlockedRelicIds = [...unlockedRelicIds].sort(compareCodeUnits);
  const baseMeta: MetaProgress = {
    codex,
    unlockedRelicIds: canonicalUnlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  let authoritative: MetaEvaluationResult;
  try {
    authoritative = evaluateMetaProgress(baseMeta, pack);
  } catch {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  // Legacy v1 -> v2 lossless migration (preserves 100% of v1 progress and derives all earned unlocks)
  if (version === SAVE_SCHEMA_VERSION) {
    const canonicalCodex = canonicalizeCodexEntriesPreservingTotals(codex);
    let defaultStarters: readonly string[];
    try {
      defaultStarters = resolveDefaultStarterSpeciesIds(pack);
    } catch {
      return { status: 'corrupted', reason: 'invalid_meta_fields' };
    }
    const migratedBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: canonicalCodex,
      unlockedRelicIds: canonicalUnlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedStarterIds: authoritative.unlockedStarterIds,
      unlockedStartingRelicIds: authoritative.unlockedStartingRelicIds,
      unlockedDifficultyIds: authoritative.unlockedDifficultyIds,
      unlockedRuleIds: authoritative.unlockedRuleIds,
      selectedStarterIds: [...defaultStarters],
      selectedStartingRelicId: null,
      selectedDifficultyId: 'standard',
      lastRunSummary: null,
      lastRunUnlocks: [],
    };
    return {
      status: 'ok',
      data: {
        schemaVersion: META_SCHEMA_VERSION,
        savedAt,
        metaHash: computeMetaHash(migratedBody),
        migratedFromVersion: 1,
        codex: canonicalCodex,
        unlockedRelicIds: canonicalUnlockedRelicIds,
        bestFloor,
        runsCompleted,
        runsAttempted,
        unlockedStarterIds: migratedBody.unlockedStarterIds,
        unlockedStartingRelicIds: migratedBody.unlockedStartingRelicIds,
        unlockedDifficultyIds: migratedBody.unlockedDifficultyIds,
        unlockedRuleIds: migratedBody.unlockedRuleIds,
        selectedStarterIds: migratedBody.selectedStarterIds,
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary: null,
        lastRunUnlocks: [],
      },
    };
  }

  // Current v2 strict validation + FNV-1a 64-bit integrity + semantic anti-tamper check
  const savedMetaHash = parsed['metaHash'];
  const unlockedStarterIds = parsed['unlockedStarterIds'];
  const unlockedStartingRelicIds = parsed['unlockedStartingRelicIds'];
  const unlockedDifficultyIds = parsed['unlockedDifficultyIds'];
  const unlockedRuleIds = parsed['unlockedRuleIds'];
  const selectedStarterIds = parsed['selectedStarterIds'];
  const selectedStartingRelicId = parsed['selectedStartingRelicId'];
  const selectedDifficultyId = parsed['selectedDifficultyId'];
  const lastRunSummary = parsed['lastRunSummary'];
  const lastRunUnlocks = parsed['lastRunUnlocks'];
  const chronicle = parsed['chronicle'];
  const difficultyRecords = parsed['difficultyRecords'];

  if (
    typeof savedMetaHash !== 'string' ||
    !META_HASH_HEX_REGEX.test(savedMetaHash) ||
    !isValidSafeIdArray(unlockedStarterIds, true) ||
    !isValidSafeIdArray(unlockedStartingRelicIds, true) ||
    !isValidSafeIdArray(unlockedDifficultyIds, true) ||
    !isValidSafeIdArray(unlockedRuleIds, true) ||
    !isValidSafeIdArray(selectedStarterIds, true) ||
    selectedStarterIds.length < 1 ||
    selectedStarterIds.length > 3 ||
    (selectedStartingRelicId !== null && !isValidNonEmptyId(selectedStartingRelicId)) ||
    !isValidNonEmptyId(selectedDifficultyId) ||
    (lastRunSummary !== null && !isValidHubLastRunSummary(lastRunSummary)) ||
    !isValidMetaUnlockNotices(lastRunUnlocks) ||
    (chronicle !== undefined &&
      (!isValidRunChronicle(chronicle) ||
        !isConsistentRunChronicle(chronicle, bestFloor, runsCompleted, runsAttempted))) ||
    (difficultyRecords !== undefined &&
      (!isValidDifficultyRecords(difficultyRecords) ||
        !isConsistentDifficultyRecords(difficultyRecords, bestFloor, runsCompleted, runsAttempted)))
  ) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }

  const parsedHashBody: MetaHashInput = {
    schemaVersion: META_SCHEMA_VERSION,
    codex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedStarterIds,
    unlockedStartingRelicIds,
    unlockedDifficultyIds,
    unlockedRuleIds,
    selectedStarterIds,
    selectedStartingRelicId,
    selectedDifficultyId,
    lastRunSummary,
    lastRunUnlocks,
    ...(chronicle !== undefined ? { chronicle } : {}),
    ...(difficultyRecords !== undefined ? { difficultyRecords } : {}),
  };
  let expectedHash: string;
  let legacyRawHash: string | null = null;
  try {
    expectedHash = computeMetaHash(parsedHashBody);
    if (expectedHash !== savedMetaHash && !isSortedCodeUnits(unlockedRelicIds)) {
      legacyRawHash = computeMetaHashInternal(parsedHashBody, false);
    }
  } catch {
    return { status: 'corrupted', reason: 'meta_hash_mismatch' };
  }
  if (expectedHash !== savedMetaHash && legacyRawHash !== savedMetaHash) {
    return { status: 'corrupted', reason: 'meta_hash_mismatch' };
  }

  // Semantic anti-tamper check: every saved unlock & selection MUST be earned per authoritative evaluation!
  const authStarterSet = new Set(authoritative.unlockedStarterIds);
  const authRelicSet = new Set(authoritative.unlockedStartingRelicIds);
  const authDifficultySet = new Set(authoritative.unlockedDifficultyIds);
  const authRuleSet = new Set(authoritative.unlockedRuleIds);
  const authRuleById = buildUnlockedRuleMap(authoritative);

  const hasForgedUnlock =
    unlockedStarterIds.some((id) => !authStarterSet.has(id)) ||
    unlockedStartingRelicIds.some((id) => !authRelicSet.has(id)) ||
    unlockedDifficultyIds.some((id) => !authDifficultySet.has(id)) ||
    unlockedRuleIds.some((id) => !authRuleSet.has(id)) ||
    selectedStarterIds.some((id) => !authStarterSet.has(id)) ||
    (selectedStartingRelicId !== null && !authRelicSet.has(selectedStartingRelicId)) ||
    !authDifficultySet.has(selectedDifficultyId) ||
    (lastRunSummary !== null &&
      !isConsistentHubLastRunSummary(
        lastRunSummary,
        codex,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      )) ||
    lastRunUnlocks.some(
      (notice) =>
        !isConsistentMetaUnlockNotice(
          notice,
          authRuleById,
          authStarterSet,
          authRelicSet,
          authDifficultySet,
        ),
    ) ||
    (chronicle !== undefined &&
      !isConsistentRunChronicle(
        chronicle,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      )) ||
    (difficultyRecords !== undefined &&
      !isConsistentDifficultyRecords(
        difficultyRecords,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      ));

  if (hasForgedUnlock) {
    return { status: 'corrupted', reason: 'tampered_meta_unlocks' };
  }

  // Authoritative monotonic union (future content patches adding qualifying rules auto-unlock cleanly)
  const cleanSummary = lastRunSummary === null ? null : cloneHubLastRunSummary(lastRunSummary);
  const cleanUnlocks = cloneMetaUnlockNotices(lastRunUnlocks);
  const cleanChronicle = chronicle !== undefined ? cloneChronicleEntries(chronicle) : undefined;
  const cleanDifficultyRecords =
    difficultyRecords !== undefined ? cloneDifficultyRecords(difficultyRecords) : undefined;
  const resultBody: MetaHashInput = {
    schemaVersion: META_SCHEMA_VERSION,
    codex,
    unlockedRelicIds: canonicalUnlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedStarterIds: authoritative.unlockedStarterIds,
    unlockedStartingRelicIds: authoritative.unlockedStartingRelicIds,
    unlockedDifficultyIds: authoritative.unlockedDifficultyIds,
    unlockedRuleIds: authoritative.unlockedRuleIds,
    selectedStarterIds: [...selectedStarterIds],
    selectedStartingRelicId,
    selectedDifficultyId,
    lastRunSummary: cleanSummary,
    lastRunUnlocks: cleanUnlocks,
    ...(cleanChronicle !== undefined ? { chronicle: cleanChronicle } : {}),
    ...(cleanDifficultyRecords !== undefined ? { difficultyRecords: cleanDifficultyRecords } : {}),
  };

  return {
    status: 'ok',
    data: {
      schemaVersion: META_SCHEMA_VERSION,
      savedAt,
      metaHash: computeMetaHash(resultBody),
      codex,
      unlockedRelicIds: canonicalUnlockedRelicIds,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedStarterIds: resultBody.unlockedStarterIds,
      unlockedStartingRelicIds: resultBody.unlockedStartingRelicIds,
      unlockedDifficultyIds: resultBody.unlockedDifficultyIds,
      unlockedRuleIds: resultBody.unlockedRuleIds,
      selectedStarterIds: resultBody.selectedStarterIds,
      selectedStartingRelicId: resultBody.selectedStartingRelicId,
      selectedDifficultyId: resultBody.selectedDifficultyId,
      lastRunSummary: resultBody.lastRunSummary,
      lastRunUnlocks: resultBody.lastRunUnlocks,
      ...(cleanChronicle !== undefined ? { chronicle: cleanChronicle } : {}),
      ...(cleanDifficultyRecords !== undefined ? { difficultyRecords: cleanDifficultyRecords } : {}),
    },
  };
}

export function commitSettledRunToStorage(
  prevMeta: MetaProgress | null,
  terminalState: RunState,
  content?: ContentPack,
  storage?: StorageLike | null,
  now?: () => number,
  options?: { readonly alreadyCountedAttempt?: boolean },
): CommitSettledRunResult {
  let prevMetaSnapshot: MetaProgress | null = null;
  if (prevMeta !== null && prevMeta !== undefined) {
    const prevSnap = snapshotPlainMetaValue(prevMeta);
    if (!prevSnap.ok || !isPlainRecord(prevSnap.value)) {
      return {
        meta: createDefaultMetaProgress(CONTENT_PACK),
        metaWrite: { ok: false, reason: 'invalid_meta_fields' },
      };
    }
    prevMetaSnapshot = prevSnap.value as unknown as MetaProgress;
  }

  let safeOptions: { readonly alreadyCountedAttempt?: boolean } | undefined;
  if (options !== undefined && options !== null) {
    if (!isPlainRecord(options)) {
      return {
        meta: prevMetaSnapshot ?? createDefaultMetaProgress(CONTENT_PACK),
        metaWrite: { ok: false, reason: 'invalid_meta_fields' },
      };
    }
    try {
      const alreadyCountedAttempt = options['alreadyCountedAttempt'];
      if (alreadyCountedAttempt !== undefined && typeof alreadyCountedAttempt !== 'boolean') {
        return {
          meta: prevMetaSnapshot ?? createDefaultMetaProgress(CONTENT_PACK),
          metaWrite: { ok: false, reason: 'invalid_meta_fields' },
        };
      }
      safeOptions =
        alreadyCountedAttempt !== undefined ? { alreadyCountedAttempt } : {};
    } catch {
      return {
        meta: prevMetaSnapshot ?? createDefaultMetaProgress(CONTENT_PACK),
        metaWrite: { ok: false, reason: 'invalid_meta_fields' },
      };
    }
  }

  const safeFallbackPrevMeta = (): MetaProgress => {
    try {
      return settleRunToMeta(prevMetaSnapshot, null as unknown as RunState, content, safeOptions);
    } catch {
      return createDefaultMetaProgress(CONTENT_PACK);
    }
  };

  if (terminalState === null || terminalState === undefined) {
    return {
      meta: safeFallbackPrevMeta(),
      metaWrite: { ok: false, reason: 'invalid_phase' },
    };
  }
  const snappedTerminal = snapshotRunStateForSave(terminalState);
  if (snappedTerminal === null) {
    return {
      meta: safeFallbackPrevMeta(),
      metaWrite: { ok: false, reason: 'invalid_run_fields' },
    };
  }
  const phase = snappedTerminal['phase'];
  if (phase !== 'victory' && phase !== 'gameover') {
    return {
      meta: safeFallbackPrevMeta(),
      metaWrite: { ok: false, reason: 'invalid_phase' },
    };
  }
  const terminalSnapshot = snappedTerminal as unknown as RunState;

  let settled: MetaProgress;
  try {
    settled = settleRunToMeta(prevMetaSnapshot, terminalSnapshot, content, safeOptions);
  } catch {
    return {
      meta: safeFallbackPrevMeta(),
      metaWrite: { ok: false, reason: 'invalid_meta_fields' },
    };
  }
  let metaWrite = saveMetaProgress(settled, storage, now, { content });
  if (!metaWrite.ok && metaWrite.reason === 'quota_or_write_error') {
    clearRunSave(storage);
    metaWrite = saveMetaProgress(settled, storage, now, { content });
  } else if (metaWrite.ok) {
    clearRunSave(storage);
  }
  return {
    meta: settled,
    metaWrite,
  };
}

export function computePreRunBaselineHash(
  runStateHash: string,
  preRunBaseline: RunPreRunBaseline,
): string {
  if (
    typeof runStateHash !== 'string' ||
    !isSafeNonArrayRecord(preRunBaseline)
  ) {
    return '';
  }
  const bestFloorRead = safeReadOptionProp<unknown>(preRunBaseline, 'bestFloor');
  const unlockedRelicsRead = safeReadOptionProp<unknown>(preRunBaseline, 'unlockedRelicIds');
  const unboundStartersRead = safeReadOptionProp<unknown>(preRunBaseline, 'unboundStarterIds');
  if (
    !bestFloorRead.ok ||
    !unlockedRelicsRead.ok ||
    !unboundStartersRead.ok ||
    typeof bestFloorRead.value !== 'number'
  ) {
    return '';
  }

  const copySafeStringArray = (raw: unknown): string[] | null => {
    const len = readBoundedArrayLength(raw, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return null;
    }
    const arr = raw as readonly unknown[];
    const out: string[] = [];
    for (let i = 0; i < len; i += 1) {
      try {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return null;
        }
        const item = arr[i];
        if (typeof item !== 'string') {
          return null;
        }
        out.push(item);
      } catch {
        return null;
      }
    }
    return out;
  };

  const unlockedRelicIds = copySafeStringArray(unlockedRelicsRead.value);
  const unboundStarterIds = copySafeStringArray(unboundStartersRead.value);
  if (unlockedRelicIds === null || unboundStarterIds === null) {
    return '';
  }

  try {
    const hasher = new Fnv1a64Hasher();
    const ok = feedCanonicalMetaValue(
      {
        schemaVersion: SAVE_SCHEMA_VERSION,
        stateHash: runStateHash,
        bestFloor: bestFloorRead.value,
        unlockedRelicIds,
        unboundStarterIds,
      },
      hasher,
      new Set<object>(),
      0,
      { nodes: 0 },
    );
    return ok ? hasher.digestHex() : '';
  } catch {
    return '';
  }
}

const VALID_PRE_RUN_BASELINE_KEYS = new Set([
  'bestFloor',
  'unlockedRelicIds',
  'unboundStarterIds',
]);

function isValidRunPreRunBaseline(
  value: unknown,
  state: RunState,
  allowedRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
  allowedSpeciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
): value is RunPreRunBaseline {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!VALID_PRE_RUN_BASELINE_KEYS.has(key)) {
      return false;
    }
  }
  const bestFloor = value['bestFloor'];
  const unlockedRelicIds = value['unlockedRelicIds'];
  const unboundStarterIds = value['unboundStarterIds'];
  if (
    !isBoundedNonNegInt(bestFloor, 1000) ||
    !isValidSafeIdArray(unlockedRelicIds, true) ||
    unlockedRelicIds.length > MAX_RELICS ||
    !isValidSafeIdArray(unboundStarterIds, true) ||
    unboundStarterIds.length > 3
  ) {
    return false;
  }
  if (!unlockedRelicIds.every((id) => allowedRelicIds.has(id))) {
    return false;
  }
  const codexEntries = state.codex.entries;
  return unboundStarterIds.every((sid) => {
    if (!allowedSpeciesById.has(sid) && !FALLBACK_STARTER_SPECIES_IDS.has(sid)) {
      return false;
    }
    const entry = Object.prototype.hasOwnProperty.call(codexEntries, sid)
      ? codexEntries[sid]
      : undefined;
    return entry !== undefined && entry.pactedCount >= 1;
  });
}

function sanitizeRunPreRunBaseline(
  baseline: RunPreRunBaseline | undefined,
  state: RunState,
  allowedRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
  allowedSpeciesById: ReadonlyMap<string, SpeciesDef> = KNOWN_SPECIES_BY_ID,
): RunPreRunBaseline | undefined {
  try {
    if (baseline === undefined || !isPlainRecord(baseline)) {
      return undefined;
    }
    const rawBestFloor: unknown = baseline.bestFloor;
    const rawUnlockedRelics: unknown = baseline.unlockedRelicIds;
    const rawUnboundStarters: unknown = baseline.unboundStarterIds;
    const bestFloor = Math.min(1000, safeNonNegInt(rawBestFloor));
    const unlockedRelicIds: string[] = [];
    if (Array.isArray(rawUnlockedRelics)) {
      const relicLen = rawUnlockedRelics.length;
      if (Number.isSafeInteger(relicLen) && relicLen >= 0 && relicLen <= MAX_RELICS) {
        for (let i = 0; i < relicLen; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(rawUnlockedRelics, i)) continue;
          const raw: unknown = rawUnlockedRelics[i];
          if (typeof raw !== 'string') continue;
          const trimmed = raw.trim();
          if (
            trimmed.length > 0 &&
            !isUnsafeKey(trimmed) &&
            allowedRelicIds.has(trimmed) &&
            !unlockedRelicIds.includes(trimmed) &&
            unlockedRelicIds.length < MAX_RELICS
          ) {
            unlockedRelicIds.push(trimmed);
          }
        }
      }
    }
    const codexEntries = state.codex?.entries;
    const unboundStarterIds: string[] = [];
    if (Array.isArray(rawUnboundStarters)) {
      const starterLen = rawUnboundStarters.length;
      if (Number.isSafeInteger(starterLen) && starterLen >= 0 && starterLen <= MAX_ID_ARRAY_LEN) {
        for (let i = 0; i < starterLen; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(rawUnboundStarters, i)) continue;
          const raw: unknown = rawUnboundStarters[i];
          if (typeof raw !== 'string') continue;
          const trimmed = raw.trim();
          if (
            trimmed.length > 0 &&
            !isUnsafeKey(trimmed) &&
            (allowedSpeciesById.has(trimmed) || FALLBACK_STARTER_SPECIES_IDS.has(trimmed)) &&
            codexEntries !== undefined &&
            Object.prototype.hasOwnProperty.call(codexEntries, trimmed)
          ) {
            const codexEntry = codexEntries[trimmed];
            if (
              (codexEntry?.pactedCount ?? 0) >= 1 &&
              !unboundStarterIds.includes(trimmed) &&
              unboundStarterIds.length < 3
            ) {
              unboundStarterIds.push(trimmed);
            }
          }
        }
      }
    }
    return {
      bestFloor,
      unlockedRelicIds,
      unboundStarterIds,
    };
  } catch {
    return undefined;
  }
}

const MAX_RUN_SNAPSHOT_NODES = 524_288;

function snapshotPlainRunValue(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  budget: { nodes: number },
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (value === null) {
    return { ok: true, value: null };
  }
  const t = typeof value;
  if (t === 'boolean') {
    return { ok: true, value };
  }
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false };
    }
    return { ok: true, value };
  }
  if (t === 'string') {
    if ((value as string).length > MAX_RUN_SAVE_CHARS) {
      return { ok: false };
    }
    return { ok: true, value };
  }
  if (t !== 'object') {
    return { ok: false };
  }
  if (depth > MAX_SAFE_JSON_SCAN_DEPTH) {
    return { ok: false };
  }
  const obj = value as object;
  if (ancestors.has(obj)) {
    return { ok: false };
  }
  let isArr: boolean;
  try {
    if (
      Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
      Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
      Object.prototype.hasOwnProperty.call(obj, 'prototype')
    ) {
      return { ok: false };
    }
    isArr = Array.isArray(obj);
    if (isArr && Object.getPrototypeOf(obj) !== Array.prototype) {
      return { ok: false };
    }
  } catch {
    return { ok: false };
  }
  if (isArr) {
    const len = readBoundedArrayLength(obj, MAX_RUN_SNAPSHOT_NODES);
    if (len === null) {
      return { ok: false };
    }
    budget.nodes += len + 1;
    if (budget.nodes > MAX_RUN_SNAPSHOT_NODES) {
      return { ok: false };
    }
    let ownNames: string[];
    try {
      ownNames = Object.getOwnPropertyNames(obj);
    } catch {
      return { ok: false };
    }
    if (ownNames.length !== len + 1) {
      return { ok: false };
    }
    for (let i = 0; i < ownNames.length; i += 1) {
      const k = ownNames[i]!;
      if (k === 'length') {
        continue;
      }
      if (!/^(0|[1-9]\d*)$/.test(k)) {
        return { ok: false };
      }
      const idx = Number(k);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= len) {
        return { ok: false };
      }
    }
    ancestors.add(obj);
    try {
      const out = new Array<unknown>(len);
      for (let i = 0; i < len; i += 1) {
        let desc: PropertyDescriptor | undefined;
        try {
          desc = Object.getOwnPropertyDescriptor(obj, i);
        } catch {
          return { ok: false };
        }
        if (
          desc === undefined ||
          desc.get !== undefined ||
          desc.set !== undefined ||
          desc.enumerable !== true
        ) {
          return { ok: false };
        }
        let elem: unknown;
        try {
          elem = (obj as readonly unknown[])[i];
        } catch {
          return { ok: false };
        }
        if (!Object.is(elem, desc.value)) {
          return { ok: false };
        }
        const snap = snapshotPlainRunValue(elem, depth + 1, ancestors, budget);
        if (!snap.ok) {
          return { ok: false };
        }
        out[i] = snap.value;
      }
      return { ok: true, value: out };
    } finally {
      ancestors.delete(obj);
    }
  }
  if (!isPlainRecord(obj)) {
    return { ok: false };
  }
  let keys: string[];
  try {
    keys = Object.getOwnPropertyNames(obj);
  } catch {
    return { ok: false };
  }
  if (keys.length > MAX_RUN_SNAPSHOT_NODES) {
    return { ok: false };
  }
  budget.nodes += keys.length + 1;
  if (budget.nodes > MAX_RUN_SNAPSHOT_NODES) {
    return { ok: false };
  }
  ancestors.add(obj);
  try {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      if (isUnsafeKey(key)) {
        return { ok: false };
      }
      let desc: PropertyDescriptor | undefined;
      try {
        desc = Object.getOwnPropertyDescriptor(obj, key);
      } catch {
        return { ok: false };
      }
      if (
        desc === undefined ||
        desc.enumerable !== true ||
        (desc.set !== undefined && desc.get === undefined)
      ) {
        return { ok: false };
      }
      let propVal: unknown;
      try {
        propVal = (obj as Record<string, unknown>)[key];
      } catch {
        return { ok: false };
      }
      if (desc.get === undefined && desc.set === undefined && !Object.is(propVal, desc.value)) {
        return { ok: false };
      }
      if (propVal === undefined) {
        out[key] = undefined;
        continue;
      }
      const snap = snapshotPlainRunValue(propVal, depth + 1, ancestors, budget);
      if (!snap.ok) {
        return { ok: false };
      }
      out[key] = snap.value;
    }
    return { ok: true, value: out };
  } finally {
    ancestors.delete(obj);
  }
}

function snapshotRunStateForSave(rawState: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(rawState)) {
    return null;
  }
  const snap = snapshotPlainRunValue(rawState, 0, new Set<object>(), { nodes: 0 });
  if (!snap.ok || !isPlainRecord(snap.value)) {
    return null;
  }
  return snap.value;
}

export function saveRunState(
  state: RunState,
  storage?: StorageLike | null,
  now?: () => number,
  options?: { readonly preRunBaseline?: RunPreRunBaseline; readonly content?: ContentPack },
): SaveWriteResult {
  const target = getStorage(storage);
  let snapshot: RunState;
  let lookups: ContentLookupContext | null;
  try {
    const snap = snapshotRunStateForSave(state);
    if (
      snap === null ||
      !hasOnlyAllowedKeys(snap, VALID_RUN_STATE_KEYS) ||
      snap['version'] !== 1 ||
      typeof snap['phase'] !== 'string' ||
      !VALID_RUN_PHASES.has(snap['phase']) ||
      !isPlainRecord(snap['party']) ||
      !Array.isArray(snap['party']['members']) ||
      !isPlainRecord(snap['dungeon']) ||
      !isPlainRecord(snap['codex']) ||
      !isPlainRecord(snap['stats']) ||
      !Array.isArray(snap['rngState'])
    ) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    const rawMembers = snap['party']['members'];
    if (rawMembers.length < 1 || rawMembers.length > 3) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    for (let i = 0; i < rawMembers.length; i += 1) {
      const member = rawMembers[i];
      if (
        !Object.prototype.hasOwnProperty.call(rawMembers, i) ||
        !isPlainRecord(member) ||
        typeof member['hp'] !== 'number' ||
        !Number.isFinite(member['hp'])
      ) {
        return { ok: false, reason: 'invalid_run_fields' };
      }
    }
    const rawContent = options !== undefined && options !== null ? options.content : undefined;
    lookups = resolveContentLookupContext(rawContent);
    if (lookups === null) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    if (
      !isValidRunStateShape(snap, {
        requireExplicitPactBonusBp: true,
        allowAllFaintedMembers: true,
        lookups,
      })
    ) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    snapshot = snap;
  } catch {
    return { ok: false, reason: 'invalid_run_fields' };
  }
  const hasLivingMember =
    snapshot.party.members.length >= 1 &&
    snapshot.party.members.some((member) => member.hp > 0);
  if (!isResumablePhase(snapshot.phase) || !hasLivingMember) {
    if (target !== null) {
      safeRemoveItem(target, RUN_STORAGE_KEY);
    }
    return { ok: false, reason: 'invalid_phase' };
  }
  if (target === null) {
    return { ok: false, reason: 'unavailable' };
  }
  try {
    const hash = stateHash(snapshot);
    let rawPreRunBaseline: RunPreRunBaseline | undefined;
    try {
      rawPreRunBaseline = options?.preRunBaseline;
    } catch {
      rawPreRunBaseline = undefined;
    }
    const cleanBaseline =
      rawPreRunBaseline !== undefined
        ? sanitizeRunPreRunBaseline(
            rawPreRunBaseline,
            snapshot,
            lookups.knownRelicIds,
            lookups.speciesById,
          )
        : undefined;
    const payload: RunSavePayload = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: safeTimestamp(now),
      stateHash: hash,
      state: snapshot,
      ...(cleanBaseline !== undefined
        ? {
            preRunBaseline: cleanBaseline,
            baselineHash: computePreRunBaselineHash(hash, cleanBaseline),
          }
        : {}),
    };
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_RUN_SAVE_CHARS) {
      return { ok: false, reason: 'quota_or_write_error' };
    }
    target.setItem(RUN_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

export function loadRunSave(
  storage?: StorageLike | null,
  options?: { readonly content?: ContentPack },
): LoadResult<RunSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const rawRes = safeGetItem(target, RUN_STORAGE_KEY);
  if (!rawRes.ok) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  if (rawRes.value === null) {
    return { status: 'empty', reason: 'not_found' };
  }

  const contentRead = safeReadOptionProp<ContentPack>(options, 'content');
  if (!contentRead.ok) {
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }
  const lookups = resolveContentLookupContext(contentRead.value);
  if (lookups === null) {
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }

  if (rawRes.value.length > MAX_RUN_SAVE_CHARS) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'oversized_payload' };
  }
  if (rawRes.value.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawRes.value) as unknown;
  } catch {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'invalid_json' };
  }

  if (!isPlainRecord(parsed)) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'non_object_payload' };
  }

  const version = parsed['schemaVersion'];
  if (version !== SAVE_SCHEMA_VERSION) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    if (typeof version === 'number' || typeof version === 'string') {
      return { status: 'version_mismatch', foundVersion: version };
    }
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }

  if (containsUnsafeOwnKey(parsed)) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }

  const savedAt = parsed['savedAt'];
  const expectedHash = parsed['stateHash'];
  const rawState = parsed['state'];
  const rawBaseline = parsed['preRunBaseline'];
  const rawBaselineHash = parsed['baselineHash'];
  if (
    !isNonNegSafeInt(savedAt) ||
    typeof expectedHash !== 'string' ||
    expectedHash.length === 0 ||
    !isValidRunStateShape(rawState, { lookups }) ||
    (rawBaseline === undefined && rawBaselineHash !== undefined) ||
    (rawBaseline !== undefined &&
      (!isValidRunPreRunBaseline(
        rawBaseline,
        rawState,
        lookups.knownRelicIds,
        lookups.speciesById,
      ) ||
        typeof rawBaselineHash !== 'string' ||
        rawBaselineHash.length === 0))
  ) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }

  let computedHash: string;
  try {
    computedHash = stateHash(rawState);
  } catch {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'state_hash_error' };
  }

  if (computedHash !== expectedHash) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'corrupted', reason: 'state_hash_mismatch' };
  }

  if (rawBaseline !== undefined) {
    const expectedBaselineHash = computePreRunBaselineHash(computedHash, rawBaseline);
    if (rawBaselineHash !== expectedBaselineHash) {
      safeRemoveItem(target, RUN_STORAGE_KEY);
      return { status: 'corrupted', reason: 'baseline_hash_mismatch' };
    }
  }

  if (!isResumablePhase(rawState.phase)) {
    safeRemoveItem(target, RUN_STORAGE_KEY);
    return { status: 'empty', reason: 'terminal_phase' };
  }

  let resultState: RunState = rawState;
  let resultHash = expectedHash;
  let resultBaselineHash = rawBaselineHash as string | undefined;
  let migratedLegacyFields: readonly string[] | undefined;

  if (
    rawState.phase === 'battle' &&
    rawState.battle !== null &&
    rawState.battle.pactFactors.breakdown.bonusBp === undefined
  ) {
    const activeMember = rawState.party.members[rawState.party.activeIndex];
    const eliteTrialPactBonusBp =
      rawState.battle.eliteTrialRewardKind === 'high_bond_sigil'
        ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_SAVE
        : 0;
    const expectedPactBonusBp = clampSaveInt(
      computeExpectedPactBonusBp(
        rawState.relics,
        activeMember,
        rawState.relicSynergyMode === true,
        lookups.relicsById,
        lookups.affixesById,
      ) + eliteTrialPactBonusBp,
      -MAX_PACT_BONUS_BP_SAVE,
      MAX_PACT_BONUS_BP_SAVE,
    );
    if (expectedPactBonusBp !== 0) {
      const upgradedState: RunState = {
        ...rawState,
        battle: {
          ...rawState.battle,
          pactFactors: {
            ...rawState.battle.pactFactors,
            breakdown: {
              ...rawState.battle.pactFactors.breakdown,
              bonusBp: expectedPactBonusBp,
            },
          },
        },
      };
      const upgradedHash = stateHash(upgradedState);
      resultState = upgradedState;
      resultHash = upgradedHash;
      if (rawBaseline !== undefined) {
        resultBaselineHash = computePreRunBaselineHash(upgradedHash, rawBaseline);
      }
      migratedLegacyFields = ['pact_bonus_bp'];
    }
  }

  return {
    status: 'ok',
    data: {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt,
      stateHash: resultHash,
      state: resultState,
      ...(rawBaseline !== undefined
        ? {
            preRunBaseline: {
              bestFloor: rawBaseline.bestFloor,
              unlockedRelicIds: [...rawBaseline.unlockedRelicIds],
              unboundStarterIds: [...rawBaseline.unboundStarterIds],
            },
            baselineHash: resultBaselineHash as string,
          }
        : {}),
      ...(migratedLegacyFields !== undefined ? { migratedLegacyFields } : {}),
    },
  };
}

export function hasCodexChanged(prev: CodexSnapshot, next: CodexSnapshot): boolean {
  if (prev === next) {
    return false;
  }
  try {
    const prevIsObj = isPlainRecord(prev);
    const nextIsObj = isPlainRecord(next);
    if (!prevIsObj || !nextIsObj) {
      return prevIsObj !== nextIsObj;
    }
    if (
      prev['pactedSpeciesCount'] !== next['pactedSpeciesCount'] ||
      prev['totalSpeciesCount'] !== next['totalSpeciesCount'] ||
      prev['globalBonusBp'] !== next['globalBonusBp']
    ) {
      return true;
    }
    const prevEntriesRaw = prev['entries'];
    const nextEntriesRaw = next['entries'];
    const prevEntriesIsObj = isPlainRecord(prevEntriesRaw);
    const nextEntriesIsObj = isPlainRecord(nextEntriesRaw);
    if (!prevEntriesIsObj || !nextEntriesIsObj) {
      return prevEntriesIsObj !== nextEntriesIsObj;
    }
    const prevKeys = Object.keys(prevEntriesRaw);
    const nextKeys = Object.keys(nextEntriesRaw);
    if (prevKeys.length !== nextKeys.length) {
      return true;
    }
    for (const key of nextKeys) {
      if (!Object.prototype.hasOwnProperty.call(prevEntriesRaw, key)) {
        return true;
      }
      const p = prevEntriesRaw[key];
      const n = nextEntriesRaw[key];
      if (p === n) {
        continue;
      }
      if (!isPlainRecord(p) || !isPlainRecord(n)) {
        return true;
      }
      const pRawAffixes = p['discoveredAffixes'];
      const nRawAffixes = n['discoveredAffixes'];
      const pIsArr = Array.isArray(pRawAffixes);
      const nIsArr = Array.isArray(nRawAffixes);
      if (
        p['seenCount'] !== n['seenCount'] ||
        p['pactedCount'] !== n['pactedCount'] ||
        pIsArr !== nIsArr
      ) {
        return true;
      }
      if (pIsArr && nIsArr) {
        if (pRawAffixes === nRawAffixes) {
          if (readBoundedArrayLength(pRawAffixes, MAX_SAFE_ID_LIST_SCAN) === null) {
            return true;
          }
          continue;
        }
        const pLen = readBoundedArrayLength(pRawAffixes, MAX_SAFE_ID_LIST_SCAN);
        const nLen = readBoundedArrayLength(nRawAffixes, MAX_SAFE_ID_LIST_SCAN);
        if (pLen === null || nLen === null || pLen !== nLen) {
          return true;
        }
        const pList = pRawAffixes as readonly unknown[];
        const nList = nRawAffixes as readonly unknown[];
        for (let i = 0; i < nLen; i += 1) {
          const pHas = Object.prototype.hasOwnProperty.call(pList, i);
          const nHas = Object.prototype.hasOwnProperty.call(nList, i);
          if (pHas !== nHas) {
            return true;
          }
          if (pHas && pList[i] !== nList[i]) {
            return true;
          }
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}

export function hasNewRelics(meta: MetaProgress | null, state: RunState): boolean {
  if (!isPlainRecord(state)) {
    return false;
  }
  try {
    const rawStateRelics = state['relics'];
    const stateRelicsLen = readBoundedArrayLength(rawStateRelics, MAX_SAFE_META_ARRAY_SCAN);
    if (stateRelicsLen === null || stateRelicsLen === 0) {
      return false;
    }
    const held = new Set<string>();
    if (isPlainRecord(meta)) {
      let rawUnlocked: unknown;
      try {
        rawUnlocked = meta['unlockedRelicIds'];
      } catch {
        rawUnlocked = undefined;
      }
      const unlockedLen = readBoundedArrayLength(rawUnlocked, MAX_SAFE_META_ARRAY_SCAN);
      if (unlockedLen !== null) {
        const unlockedList = rawUnlocked as readonly unknown[];
        for (let i = 0; i < unlockedLen; i += 1) {
          let raw: unknown;
          try {
            if (!Object.prototype.hasOwnProperty.call(unlockedList, i)) {
              continue;
            }
            raw = unlockedList[i];
          } catch {
            continue;
          }
          if (typeof raw !== 'string') {
            continue;
          }
          const trimmed = raw.trim();
          if (trimmed.length > 0 && !isUnsafeKey(trimmed)) {
            held.add(trimmed);
          }
        }
      }
    }
    const stateRelicList = rawStateRelics as readonly unknown[];
    for (let i = 0; i < stateRelicsLen; i += 1) {
      let relic: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(stateRelicList, i)) {
          continue;
        }
        relic = stateRelicList[i];
      } catch {
        continue;
      }
      if (!isPlainRecord(relic)) {
        continue;
      }
      let rawId: unknown;
      try {
        rawId = relic['id'];
      } catch {
        continue;
      }
      const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
      if (trimmed.length > 0 && !isUnsafeKey(trimmed) && !held.has(trimmed)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeCodexTotal(
  codex: CodexSnapshot,
  authoritativeTotal: number | null,
): CodexSnapshot {
  if (authoritativeTotal === null || codex === null || codex === undefined || typeof codex !== 'object') {
    return codex;
  }
  const totalRead = safeReadOptionProp<unknown>(codex, 'totalSpeciesCount');
  if (!totalRead.ok || totalRead.value === authoritativeTotal) {
    return codex;
  }
  const pactedRead = safeReadOptionProp<unknown>(codex, 'pactedSpeciesCount');
  if (!pactedRead.ok) {
    return codex;
  }
  const pacted = isNonNegSafeInt(pactedRead.value) ? pactedRead.value : 0;
  const totalSpeciesCount = Math.max(authoritativeTotal, pacted);
  const globalBonusBp =
    totalSpeciesCount > 0 ? Math.min(1000, Math.floor((pacted * 1000) / totalSpeciesCount)) : 0;
  try {
    return {
      ...codex,
      totalSpeciesCount,
      globalBonusBp,
    };
  } catch {
    return codex;
  }
}

export function mergeMetaFromRun(
  prev: MetaProgress | null,
  state: RunState,
  options?: {
    readonly incrementCompleted?: boolean;
    readonly incrementAttempted?: boolean;
    readonly authoritativeTotalSpecies?: number;
    readonly content?: ContentPack;
  },
): MetaProgress {
  const safeProp = (obj: unknown, key: string): unknown => {
    if (obj === null || typeof obj !== 'object') {
      return undefined;
    }
    try {
      return (obj as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  };
  const safeOwnIndex = (list: readonly unknown[], idx: number): { readonly ok: boolean; readonly val: unknown } => {
    try {
      if (!Object.prototype.hasOwnProperty.call(list, idx)) {
        return { ok: false, val: undefined };
      }
      return { ok: true, val: list[idx] };
    } catch {
      return { ok: false, val: undefined };
    }
  };

  const unlockedRelicIds: string[] = [];
  const seenUnlockedRelics = new Set<string>();
  const rawPrevUnlocked = safeProp(prev, 'unlockedRelicIds');
  const prevUnlockedLen = readBoundedArrayLength(rawPrevUnlocked, MAX_SAFE_META_ARRAY_SCAN);
  if (prevUnlockedLen !== null) {
    const relicList = rawPrevUnlocked as readonly unknown[];
    for (let i = 0; i < prevUnlockedLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const elem = safeOwnIndex(relicList, i);
      if (!elem.ok || typeof elem.val !== 'string') {
        continue;
      }
      const trimmed = elem.val.trim();
      if (trimmed.length > 0 && !isUnsafeKey(trimmed) && !seenUnlockedRelics.has(trimmed)) {
        seenUnlockedRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  const safeState = isPlainRecord(state) ? state : null;
  const rawStateRelics = safeState !== null ? safeProp(safeState, 'relics') : undefined;
  const stateRelicsLen = readBoundedArrayLength(rawStateRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (stateRelicsLen !== null) {
    const stateRelicList = rawStateRelics as readonly unknown[];
    for (let i = 0; i < stateRelicsLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const elem = safeOwnIndex(stateRelicList, i);
      if (!elem.ok) {
        continue;
      }
      const relic = elem.val;
      const rawId = isPlainRecord(relic) ? safeProp(relic, 'id') : undefined;
      const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
      if (trimmed.length > 0 && !isUnsafeKey(trimmed) && !seenUnlockedRelics.has(trimmed)) {
        seenUnlockedRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);

  const rawAuthTotal = safeProp(options, 'authoritativeTotalSpecies');
  const authoritativeTotal = isPositiveSafeInt(rawAuthTotal) ? rawAuthTotal : null;
  const optIncrementCompleted = safeProp(options, 'incrementCompleted') === true;
  const optIncrementAttempted = safeProp(options, 'incrementAttempted') === true;
  const optContent = safeProp(options, 'content') as ContentPack | undefined;

  const rawStateCodex = safeState !== null ? safeProp(safeState, 'codex') : undefined;
  const stateCodex: CodexSnapshot = isPlainRecord(rawStateCodex)
    ? (rawStateCodex as unknown as CodexSnapshot)
    : {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: authoritativeTotal ?? 0,
        globalBonusBp: 0,
      };
  const rawStateStats = safeState !== null ? safeProp(safeState, 'stats') : undefined;
  const stateStats = isPlainRecord(rawStateStats) ? rawStateStats : null;
  const mergedCodex = mergeCodexMonotonic(
    safeProp(prev, 'codex') as CodexSnapshot | undefined,
    stateCodex,
    authoritativeTotal,
  );
  const nextBestFloor = Math.min(
    1000,
    Math.max(
      safeNonNegInt(safeProp(prev, 'bestFloor') ?? 0),
      safeNonNegInt(stateStats !== null ? safeProp(stateStats, 'maxFloorReached') : 0),
      safeNonNegInt(safeState !== null ? safeProp(safeState, 'floor') : 0),
    ),
  );
  const prevCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeProp(prev, 'runsCompleted') ?? 0),
  );
  const prevAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeProp(prev, 'runsAttempted') ?? 0),
  );
  const nextRunsCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    prevCompleted + (optIncrementCompleted ? 1 : 0),
  );
  const nextRunsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(nextRunsCompleted, prevAttempted + (optIncrementAttempted ? 1 : 0)),
  );

  const mergedBase: MetaProgress = {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor: nextBestFloor,
    runsCompleted: nextRunsCompleted,
    runsAttempted: nextRunsAttempted,
  };

  const hasV2UnlockFields =
    safeProp(prev, 'unlockedStarterIds') !== undefined ||
    safeProp(prev, 'unlockedStartingRelicIds') !== undefined ||
    safeProp(prev, 'unlockedDifficultyIds') !== undefined ||
    safeProp(prev, 'unlockedRuleIds') !== undefined;
  const evaluated = hasV2UnlockFields ? evaluateMetaProgress(mergedBase, optContent) : null;

  const rawPrevSelectedStarters = safeProp(prev, 'selectedStarterIds');
  const prevSelectedStartersLen = readBoundedArrayLength(
    rawPrevSelectedStarters,
    MAX_SAFE_META_ARRAY_SCAN,
  );
  let preservedSelectedStarters: string[] | undefined;
  if (prevSelectedStartersLen !== null) {
    preservedSelectedStarters = [];
    const seenStarters = new Set<string>();
    const list = rawPrevSelectedStarters as readonly unknown[];
    const limit = Math.min(prevSelectedStartersLen, MAX_ID_ARRAY_LEN);
    for (let i = 0; i < limit; i += 1) {
      const elem = safeOwnIndex(list, i);
      if (!elem.ok || typeof elem.val !== 'string') {
        continue;
      }
      const trimmed = elem.val.trim();
      if (isValidNonEmptyId(trimmed) && !seenStarters.has(trimmed)) {
        seenStarters.add(trimmed);
        preservedSelectedStarters.push(trimmed);
      }
    }
  }

  const rawPrevLastRunUnlocks = safeProp(prev, 'lastRunUnlocks');
  const prevLastRunUnlocksLen = readBoundedArrayLength(
    rawPrevLastRunUnlocks,
    MAX_SAFE_META_ARRAY_SCAN,
  );
  let preservedLastRunUnlocks: MetaUnlockNotice[] | undefined;
  if (prevLastRunUnlocksLen !== null) {
    preservedLastRunUnlocks = [];
    const seenNoticeIds = new Set<string>();
    const clonedNotices = cloneMetaUnlockNotices(
      rawPrevLastRunUnlocks as readonly MetaUnlockNotice[],
    );
    for (let i = 0; i < clonedNotices.length; i += 1) {
      const notice = clonedNotices[i]!;
      if (isValidMetaUnlockNotice(notice) && !seenNoticeIds.has(notice.id)) {
        seenNoticeIds.add(notice.id);
        preservedLastRunUnlocks.push(notice);
      }
    }
  }

  let preservedChronicle: readonly RunChronicleEntry[] | undefined;
  try {
    const rawPrevChronicle = prev?.chronicle;
    if (isValidRunChronicle(rawPrevChronicle)) {
      const clonedChronicle = cloneChronicleEntries(rawPrevChronicle);
      if (isValidRunChronicle(clonedChronicle)) {
        preservedChronicle = clonedChronicle;
      }
    }
  } catch {
    preservedChronicle = undefined;
  }

  let preservedDifficultyRecords: DifficultyRecordsMap | undefined;
  try {
    const rawPrevDiffRecords = prev?.difficultyRecords;
    if (isValidDifficultyRecords(rawPrevDiffRecords)) {
      const clonedDiffRecords = cloneDifficultyRecords(rawPrevDiffRecords);
      if (isValidDifficultyRecords(clonedDiffRecords)) {
        preservedDifficultyRecords = clonedDiffRecords;
      }
    }
  } catch {
    preservedDifficultyRecords = undefined;
  }

  const rawPrevSelectedStartingRelicId = safeProp(prev, 'selectedStartingRelicId');
  const prevSelectedStartingRelicId: string | null | undefined =
    rawPrevSelectedStartingRelicId === null
      ? null
      : isValidNonEmptyId(rawPrevSelectedStartingRelicId)
        ? rawPrevSelectedStartingRelicId
        : undefined;
  const rawPrevSelectedDifficultyId = safeProp(prev, 'selectedDifficultyId');
  const prevSelectedDifficultyId: string | undefined = isValidNonEmptyId(
    rawPrevSelectedDifficultyId,
  )
    ? rawPrevSelectedDifficultyId
    : undefined;
  const rawPrevLastRunSummary = safeProp(prev, 'lastRunSummary');
  let prevLastRunSummary: HubLastRunSummary | null | undefined;
  if (rawPrevLastRunSummary === null) {
    prevLastRunSummary = null;
  } else if (rawPrevLastRunSummary !== undefined) {
    const clonedSummary = cloneHubLastRunSummary(
      rawPrevLastRunSummary as unknown as HubLastRunSummary,
    );
    prevLastRunSummary = isValidHubLastRunSummary(clonedSummary) ? clonedSummary : null;
  }

  return {
    ...mergedBase,
    ...(evaluated !== null
      ? {
          unlockedStarterIds: evaluated.unlockedStarterIds,
          unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
          unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
          unlockedRuleIds: evaluated.unlockedRuleIds,
        }
      : {}),
    ...(preservedSelectedStarters !== undefined
      ? { selectedStarterIds: preservedSelectedStarters }
      : {}),
    ...(prevSelectedStartingRelicId !== undefined
      ? { selectedStartingRelicId: prevSelectedStartingRelicId }
      : {}),
    ...(prevSelectedDifficultyId !== undefined
      ? { selectedDifficultyId: prevSelectedDifficultyId }
      : {}),
    ...(prevLastRunSummary !== undefined ? { lastRunSummary: prevLastRunSummary } : {}),
    ...(preservedLastRunUnlocks !== undefined ? { lastRunUnlocks: preservedLastRunUnlocks } : {}),
    ...(preservedChronicle !== undefined ? { chronicle: preservedChronicle } : {}),
    ...(preservedDifficultyRecords !== undefined
      ? { difficultyRecords: preservedDifficultyRecords }
      : {}),
  };
}

export function parseBootQuery(search: string): BootQueryOptions {
  const safeSearch = typeof search === 'string' ? search : '';
  const withoutHash = safeSearch.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(rawQuery);

  let explicitSeed: number | null = null;
  const rawSeed = params.get('seed')?.trim();
  if (rawSeed !== undefined && /^-?\d+$/.test(rawSeed)) {
    const parsed = Number(rawSeed);
    if (Number.isSafeInteger(parsed)) {
      explicitSeed = parsed;
    }
  }

  let explicitFloors: number | null = null;
  const rawFloors = params.get('floors')?.trim();
  if (rawFloors !== undefined && /^\d+$/.test(rawFloors)) {
    const parsed = Number(rawFloors);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) {
      explicitFloors = parsed;
    }
  }

  const rawResume = params.get('resume')?.trim().toLowerCase();
  const forceResume = rawResume === '1' || rawResume === 'true';
  const rawFresh = params.get('fresh')?.trim().toLowerCase();
  const freshMeta = rawFresh === '1' || rawFresh === 'true';

  return {
    explicitSeed,
    explicitFloors,
    forceResume,
    freshMeta,
  };
}

function isSafeNonArrayRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function isRunStateUnlockedByMeta(
  difficultyId: unknown,
  startingRelics: unknown,
  metaDataForUnlock: MetaProgress | null,
  content?: ContentPack,
): boolean {
  const hasNonStandardDifficulty = difficultyId !== undefined;
  if (hasNonStandardDifficulty && typeof difficultyId !== 'string') {
    return false;
  }
  let safeStartingRelics: string[] = [];
  if (startingRelics !== undefined) {
    const len = readBoundedArrayLength(startingRelics, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return false;
    }
    const arr = startingRelics as readonly unknown[];
    safeStartingRelics = [];
    for (let i = 0; i < len; i += 1) {
      try {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return false;
        }
        const relicId = arr[i];
        if (typeof relicId !== 'string') {
          return false;
        }
        safeStartingRelics.push(relicId);
      } catch {
        return false;
      }
    }
  }
  const hasStartingRelics = safeStartingRelics.length > 0;
  if (!hasNonStandardDifficulty && !hasStartingRelics) {
    return true;
  }
  try {
    const baselineMeta = metaDataForUnlock ?? createDefaultMetaProgress(content);
    const evaluated = evaluateMetaProgress(baselineMeta, content);
    if (
      hasNonStandardDifficulty &&
      !evaluated.unlockedDifficultyIds.includes(difficultyId as string)
    ) {
      return false;
    }
    if (hasStartingRelics) {
      const unlockedStartingRelicSet = new Set(evaluated.unlockedStartingRelicIds);
      for (const relicId of safeStartingRelics) {
        if (!unlockedStartingRelicSet.has(relicId)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveBootPlan(
  query: BootQueryOptions,
  metaResult: LoadResult<MetaProgress>,
  runResult: LoadResult<RunSavePayload>,
  defaults: {
    readonly defaultSeed: number;
    readonly defaultFloors: number;
    readonly authoritativeTotalSpecies?: number;
    readonly content?: ContentPack;
    readonly storage?: StorageLike | null;
  },
  storage?: StorageLike | null,
): BootPlan {
  const defaultsIsObj = isSafeNonArrayRecord(defaults);
  const defaultSeedRead = defaultsIsObj
    ? safeReadOptionProp<unknown>(defaults, 'defaultSeed')
    : { ok: false as const };
  const defaultFloorsRead = defaultsIsObj
    ? safeReadOptionProp<unknown>(defaults, 'defaultFloors')
    : { ok: false as const };
  const authTotalRead = defaultsIsObj
    ? safeReadOptionProp<unknown>(defaults, 'authoritativeTotalSpecies')
    : { ok: false as const };
  const contentRead = defaultsIsObj
    ? safeReadOptionProp<unknown>(defaults, 'content')
    : { ok: false as const };
  const defaultsStorageRead = defaultsIsObj
    ? safeReadOptionProp<StorageLike | null>(defaults, 'storage')
    : { ok: false as const };
  const defaultsOk =
    defaultsIsObj &&
    defaultSeedRead.ok &&
    defaultFloorsRead.ok &&
    authTotalRead.ok &&
    contentRead.ok &&
    defaultsStorageRead.ok;

  const safeDefaultSeed =
    defaultsOk && isSafeInt(defaultSeedRead.value) ? defaultSeedRead.value : 1;
  const safeDefaultFloors =
    defaultsOk && isPositiveSafeInt(defaultFloorsRead.value) ? defaultFloorsRead.value : 5;
  const authoritativeTotal =
    defaultsOk && isPositiveSafeInt(authTotalRead.value) ? authTotalRead.value : null;
  const contentHostile =
    defaultsOk && contentRead.value !== undefined && !isSafeNonArrayRecord(contentRead.value);
  const contentOpt =
    defaultsOk && isSafeNonArrayRecord(contentRead.value)
      ? (contentRead.value as unknown as ContentPack)
      : undefined;
  const effectiveStorage =
    storage !== undefined ? storage : defaultsOk ? defaultsStorageRead.value : undefined;

  const queryIsObj = isSafeNonArrayRecord(query);
  const explicitSeedRead = queryIsObj
    ? safeReadOptionProp<unknown>(query, 'explicitSeed')
    : { ok: false as const };
  const explicitFloorsRead = queryIsObj
    ? safeReadOptionProp<unknown>(query, 'explicitFloors')
    : { ok: false as const };
  const forceResumeRead = queryIsObj
    ? safeReadOptionProp<unknown>(query, 'forceResume')
    : { ok: false as const };
  const freshMetaRead = queryIsObj
    ? safeReadOptionProp<unknown>(query, 'freshMeta')
    : { ok: false as const };
  const queryOk =
    queryIsObj &&
    explicitSeedRead.ok &&
    explicitFloorsRead.ok &&
    forceResumeRead.ok &&
    freshMetaRead.ok;

  const inputsHostile = !queryOk || !defaultsOk || contentHostile;
  if (inputsHostile) {
    return {
      mode: 'fresh',
      resumedState: null,
      seed: safeDefaultSeed,
      maxFloors: safeDefaultFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: false,
      persistRun: false,
      persistMeta: false,
      notice: 'none',
    };
  }

  const explicitSeed = isSafeInt(explicitSeedRead.value) ? explicitSeedRead.value : null;
  const explicitFloors = isPositiveSafeInt(explicitFloorsRead.value)
    ? explicitFloorsRead.value
    : null;
  const forceResume = forceResumeRead.value === true;
  const freshMeta = freshMetaRead.value === true;

  const metaIsObj = isSafeNonArrayRecord(metaResult);
  const metaStatusRead = metaIsObj
    ? safeReadOptionProp<unknown>(metaResult, 'status')
    : { ok: false as const };
  const metaReasonRead = metaIsObj
    ? safeReadOptionProp<unknown>(metaResult, 'reason')
    : { ok: false as const };
  const metaDataRead = metaIsObj
    ? safeReadOptionProp<unknown>(metaResult, 'data')
    : { ok: false as const };
  const metaReadsOk = metaIsObj && metaStatusRead.ok && metaReasonRead.ok && metaDataRead.ok;
  const metaStatus = metaReadsOk && metaStatusRead.ok ? metaStatusRead.value : 'invalid';
  const metaReason = metaReadsOk && metaReasonRead.ok ? metaReasonRead.value : undefined;
  const metaDataCandidate = metaReadsOk && metaDataRead.ok ? metaDataRead.value : undefined;

  let metaDataValid = false;
  let metaDataForUnlock: MetaProgress | null = null;
  let metaCodex: CodexSnapshot | null = null;
  let metaUnlockedRelicIds: readonly string[] | undefined;
  if (metaStatus === 'ok' && isSafeNonArrayRecord(metaDataCandidate)) {
    const codexRead = safeReadOptionProp<unknown>(metaDataCandidate, 'codex');
    const unlockedRelicsRead = safeReadOptionProp<unknown>(metaDataCandidate, 'unlockedRelicIds');
    if (codexRead.ok && isSafeNonArrayRecord(codexRead.value) && unlockedRelicsRead.ok) {
      let relicsValid = false;
      if (unlockedRelicsRead.value === undefined) {
        relicsValid = true;
      } else {
        try {
          relicsValid = Array.isArray(unlockedRelicsRead.value);
        } catch {
          relicsValid = false;
        }
      }
      if (relicsValid) {
        metaDataValid = true;
        metaDataForUnlock = metaDataCandidate as unknown as MetaProgress;
        metaCodex = codexRead.value as unknown as CodexSnapshot;
        metaUnlockedRelicIds = unlockedRelicsRead.value as readonly string[] | undefined;
      }
    }
  }

  const rawMetaData = !freshMeta && metaStatus === 'ok' && metaDataValid ? metaDataForUnlock : null;
  const healedInitialCodex: CodexSnapshot | undefined =
    rawMetaData === null || metaCodex === null
      ? undefined
      : normalizeCodexTotal(metaCodex, authoritativeTotal);
  const healResumedRun = (state: RunState, stateCodex: CodexSnapshot): RunState | null => {
    const normalizedCodex = normalizeCodexTotal(stateCodex, authoritativeTotal);
    if (normalizedCodex === stateCodex) {
      return state;
    }
    try {
      return { ...state, codex: normalizedCodex };
    } catch {
      return null;
    }
  };
  const metaData = rawMetaData;
  const isSeedIsolated = explicitSeed !== null && !forceResume;
  const isFreshIsolated = freshMeta && !forceResume;
  const persistRun = !isSeedIsolated && !isFreshIsolated;
  const metaAuthoritativelyVerified =
    (metaStatus === 'ok' && metaDataValid) ||
    (metaStatus === 'empty' && metaReason === 'not_found');
  const metaUnreadable =
    !metaReadsOk ||
    (metaStatus === 'ok' && !metaDataValid) ||
    metaStatus === 'version_mismatch' ||
    metaStatus === 'corrupted' ||
    (metaStatus === 'empty' && metaReason === 'storage_unavailable') ||
    (metaStatus !== 'ok' && metaStatus !== 'empty');
  const persistMeta = !isSeedIsolated && !freshMeta && !metaUnreadable;

  const runIsObj = isSafeNonArrayRecord(runResult);
  const runStatusRead = runIsObj
    ? safeReadOptionProp<unknown>(runResult, 'status')
    : { ok: false as const };
  const runDataRead = runIsObj
    ? safeReadOptionProp<unknown>(runResult, 'data')
    : { ok: false as const };
  const runReadsOk = runIsObj && runStatusRead.ok && runDataRead.ok;
  const runStatus = runReadsOk && runStatusRead.ok ? runStatusRead.value : 'invalid';
  const runDataCandidate = runReadsOk && runDataRead.ok ? runDataRead.value : undefined;

  let runStateValid = false;
  let runStateObj: RunState | null = null;
  let runStateSeed = safeDefaultSeed;
  let runStateMaxFloors = safeDefaultFloors;
  let runStateCodex: CodexSnapshot | null = null;
  let runStateDifficultyId: unknown;
  let runStateStartingRelics: unknown;

  if (runStatus === 'ok' && isSafeNonArrayRecord(runDataCandidate)) {
    const stateRead = safeReadOptionProp<unknown>(runDataCandidate, 'state');
    if (stateRead.ok && isSafeNonArrayRecord(stateRead.value)) {
      const seedRead = safeReadOptionProp<unknown>(stateRead.value, 'seed');
      const maxFloorsRead = safeReadOptionProp<unknown>(stateRead.value, 'maxFloors');
      const codexRead = safeReadOptionProp<unknown>(stateRead.value, 'codex');
      const difficultyRead = safeReadOptionProp<unknown>(stateRead.value, 'difficultyId');
      const startingRelicsRead = safeReadOptionProp<unknown>(stateRead.value, 'startingRelicIds');
      if (
        seedRead.ok &&
        maxFloorsRead.ok &&
        codexRead.ok &&
        difficultyRead.ok &&
        startingRelicsRead.ok &&
        isSafeInt(seedRead.value) &&
        isPositiveSafeInt(maxFloorsRead.value) &&
        isSafeNonArrayRecord(codexRead.value)
      ) {
        runStateValid = true;
        runStateObj = stateRead.value as unknown as RunState;
        runStateSeed = seedRead.value;
        runStateMaxFloors = maxFloorsRead.value;
        runStateCodex = codexRead.value as unknown as CodexSnapshot;
        runStateDifficultyId = difficultyRead.value;
        runStateStartingRelics = startingRelicsRead.value;
      }
    }
  }

  const runHostile =
    !runReadsOk ||
    (runStatus === 'ok' && !runStateValid) ||
    (runStatus !== 'ok' &&
      runStatus !== 'empty' &&
      runStatus !== 'corrupted' &&
      runStatus !== 'version_mismatch');

  let crossSlotRunDegraded = false;
  let protectUnverifiedRun = runHostile;
  const tryResumeRun = (): BootPlan | null => {
    if (runStatus !== 'ok' || !runStateValid || runStateObj === null || runStateCodex === null) {
      return null;
    }
    if (
      !isRunStateUnlockedByMeta(
        runStateDifficultyId,
        runStateStartingRelics,
        metaDataForUnlock,
        contentOpt,
      )
    ) {
      if (metaAuthoritativelyVerified) {
        if (effectiveStorage !== undefined && effectiveStorage !== null) {
          try {
            clearRunSave(effectiveStorage);
          } catch {
            // ignore hostile storage
          }
        }
      } else {
        protectUnverifiedRun = true;
      }
      crossSlotRunDegraded = true;
      return null;
    }
    const resumedState = healResumedRun(runStateObj, runStateCodex);
    if (resumedState === null) {
      protectUnverifiedRun = true;
      crossSlotRunDegraded = true;
      return null;
    }
    return {
      mode: 'resume',
      resumedState,
      seed: runStateSeed,
      maxFloors: runStateMaxFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: metaData !== null,
      persistRun,
      persistMeta,
      notice: 'resumed',
    };
  };

  // Explicit `?resume=1` resumes any valid saved run (healing stale codex totals when authoritativeTotalSpecies is provided).
  if (forceResume && runStatus === 'ok' && runStateValid) {
    const resumedPlan = tryResumeRun();
    if (resumedPlan !== null) {
      return resumedPlan;
    }
  }

  // Explicit `?seed=` or `?fresh=1` (without `?resume=1`) launches an isolated fresh run without modifying saved slots.
  if (isSeedIsolated || isFreshIsolated) {
    return {
      mode: 'fresh',
      resumedState: null,
      seed: explicitSeed ?? safeDefaultSeed,
      maxFloors: explicitFloors ?? safeDefaultFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: false,
      persistRun: false,
      persistMeta: false,
      notice: 'none',
    };
  }

  // Default URL (or matching `?floors=`): resume saved active run (healing stale codex totals when authoritativeTotalSpecies is provided).
  if (
    !crossSlotRunDegraded &&
    runStatus === 'ok' &&
    runStateValid &&
    (explicitFloors === null || runStateMaxFloors === explicitFloors)
  ) {
    const resumedPlan = tryResumeRun();
    if (resumedPlan !== null) {
      return resumedPlan;
    }
  }

  const runDegraded =
    crossSlotRunDegraded ||
    runHostile ||
    runStatus === 'corrupted' ||
    runStatus === 'version_mismatch';
  const notice: BootSaveNotice = runDegraded
    ? 'run_degraded'
    : metaData !== null
      ? 'meta_loaded'
      : 'none';

  return {
    mode: 'fresh',
    resumedState: null,
    seed: explicitSeed ?? safeDefaultSeed,
    maxFloors: explicitFloors ?? safeDefaultFloors,
    initialCodex: healedInitialCodex,
    initialUnlockedRelicIds: rawMetaData !== null ? metaUnlockedRelicIds : undefined,
    metaLoaded: metaData !== null,
    persistRun: persistRun && !protectUnverifiedRun,
    persistMeta,
    notice,
  };
}

export interface MetaBackupStorageImportOptions extends MetaBackupImportOptions {
  readonly now?: () => number;
}

export type MetaBackupStorageImportErrorReason =
  | MetaBackupImportErrorReason
  | 'storage_unavailable'
  | 'existing_meta_unreadable'
  | 'quota_or_write_error';

export type MetaBackupStorageImportResult =
  | {
      readonly ok: true;
      readonly mode: MetaBackupImportMode;
      readonly meta: MetaProgress;
    }
  | {
      readonly ok: false;
      readonly reason: MetaBackupStorageImportErrorReason;
    };

export function importMetaBackupToStorage(
  code: string,
  storage?: StorageLike | null,
  options?: MetaBackupStorageImportOptions,
): MetaBackupStorageImportResult {
  const contentRead = safeReadOptionProp<ContentPack>(options, 'content');
  const modeRead = safeReadOptionProp<unknown>(options, 'mode');
  const nowRead = safeReadOptionProp<(() => number) | undefined>(options, 'now');
  if (!contentRead.ok || !modeRead.ok || !nowRead.ok) {
    return { ok: false, reason: 'invalid_meta' };
  }
  const contentOpt = contentRead.value;
  const nowOpt = nowRead.value;
  if (contentOpt !== undefined && resolveContentLookupContext(contentOpt) === null) {
    return { ok: false, reason: 'invalid_meta' };
  }
  // Pre-validate backup code before touching storage at all
  const precheck = importMetaBackupCode(code, undefined, {
    mode: 'replace',
    content: contentOpt,
  });
  if (!precheck.ok) {
    return { ok: false, reason: precheck.reason };
  }

  const target = getStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  const mode: MetaBackupImportMode = modeRead.value === 'replace' ? 'replace' : 'merge';
  let existingMeta: MetaProgress | undefined;

  if (mode === 'merge') {
    const loadedExisting = loadMetaSave(target, { content: contentOpt });
    if (loadedExisting.status === 'ok') {
      existingMeta = loadedExisting.data;
    } else if (loadedExisting.status === 'empty') {
      if (loadedExisting.reason === 'storage_unavailable') {
        return { ok: false, reason: 'storage_unavailable' };
      }
    } else {
      return { ok: false, reason: 'existing_meta_unreadable' };
    }
  }

  const imported = importMetaBackupCode(code, existingMeta, {
    mode,
    content: contentOpt,
  });
  if (!imported.ok) {
    return { ok: false, reason: imported.reason };
  }

  let normalized: MetaProgress;
  try {
    normalized = normalizeValidatedMetaProgress(imported.meta, contentOpt);
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  // Authoritative final validator guard (same validator family as `loadMetaSave`):
  // guarantees a backup import can NEVER write an invalid `MetaProgress` into `localStorage`.
  if (
    !isValidMetaProgress(normalized, {
      content: contentOpt,
      allowSavePayloadWrapper: false,
    })
  ) {
    return { ok: false, reason: 'invalid_meta' };
  }

  let serialized: string;
  try {
    const hashBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: normalized.codex,
      unlockedRelicIds: normalized.unlockedRelicIds,
      bestFloor: normalized.bestFloor,
      runsCompleted: normalized.runsCompleted,
      runsAttempted: normalized.runsAttempted,
      unlockedStarterIds: normalized.unlockedStarterIds!,
      unlockedStartingRelicIds: normalized.unlockedStartingRelicIds!,
      unlockedDifficultyIds: normalized.unlockedDifficultyIds!,
      unlockedRuleIds: normalized.unlockedRuleIds!,
      selectedStarterIds: normalized.selectedStarterIds!,
      selectedStartingRelicId: normalized.selectedStartingRelicId ?? null,
      selectedDifficultyId: normalized.selectedDifficultyId ?? 'standard',
      lastRunSummary: normalized.lastRunSummary ?? null,
      lastRunUnlocks: normalized.lastRunUnlocks ?? [],
      ...(normalized.chronicle !== undefined ? { chronicle: normalized.chronicle } : {}),
      ...(normalized.difficultyRecords !== undefined
        ? { difficultyRecords: normalized.difficultyRecords }
        : {}),
    };
    const metaHash = computeMetaHash(hashBody);
    const payload: MetaSavePayload = {
      schemaVersion: META_SCHEMA_VERSION,
      savedAt: safeTimestamp(nowOpt),
      metaHash,
      codex: hashBody.codex,
      unlockedRelicIds: hashBody.unlockedRelicIds,
      bestFloor: hashBody.bestFloor,
      runsCompleted: hashBody.runsCompleted,
      runsAttempted: hashBody.runsAttempted,
      unlockedStarterIds: hashBody.unlockedStarterIds,
      unlockedStartingRelicIds: hashBody.unlockedStartingRelicIds,
      unlockedDifficultyIds: hashBody.unlockedDifficultyIds,
      unlockedRuleIds: hashBody.unlockedRuleIds,
      selectedStarterIds: hashBody.selectedStarterIds,
      selectedStartingRelicId: hashBody.selectedStartingRelicId,
      selectedDifficultyId: hashBody.selectedDifficultyId,
      lastRunSummary: hashBody.lastRunSummary,
      lastRunUnlocks: hashBody.lastRunUnlocks,
      ...(hashBody.chronicle !== undefined ? { chronicle: hashBody.chronicle } : {}),
      ...(hashBody.difficultyRecords !== undefined
        ? { difficultyRecords: hashBody.difficultyRecords }
        : {}),
    };
    if (containsUnsafeOwnKey(payload)) {
      return { ok: false, reason: 'invalid_meta' };
    }
    serialized = JSON.stringify(payload);
    if (serialized.length > MAX_META_SAVE_CHARS) {
      return { ok: false, reason: 'oversized' };
    }
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  try {
    target.setItem(META_STORAGE_KEY, serialized);
    return { ok: true, mode, meta: normalized };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

export {
  BACKUP_CODE_PREFIX,
  BACKUP_CODE_VERSION,
  DIFFICULTY_IDS,
  MAX_BACKUP_CODE_CHARS,
  MAX_CHRONICLE_ENTRIES,
  MAX_CHRONICLE_FLOOR,
  MAX_CHRONICLE_ID_LEN,
  MAX_CHRONICLE_PARTY_LEN,
  MAX_CHRONICLE_RELICS_LEN,
  buildChronicleEntryFromRunState,
  cloneChronicleEntries,
  cloneChronicleEntry,
  cloneDifficultyClearRecord,
  cloneDifficultyRecords,
  compareChronicleNewestFirst,
  computeBackupChecksum,
  exportMetaBackupCode,
  importMetaBackupCode,
  isConsistentDifficultyRecords,
  isConsistentRunChronicle,
  isValidChronicleEntry,
  isValidDifficultyClearRecord,
  isValidDifficultyId,
  isValidDifficultyRecords,
  isValidMetaProgress,
  isValidRunChronicle,
  mergeChronicleEntries,
  mergeDifficultyRecords,
  mergeMetaProgressMonotonic,
  recordRunChronicleEntry,
  summarizeMetaChronicle,
  updateDifficultyRecords,
  type DifficultyClearRecord,
  type DifficultyId,
  type DifficultyRecordsMap,
  type DifficultySummaryItem,
  type MetaBackupExportResult,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaBackupImportOptions,
  type MetaBackupImportResult,
  type MetaChronicleSummary,
  type RunChronicleEntry,
  type RunChronicleOutcome,
  type ValidateMetaProgressOptions,
} from './chronicle';
