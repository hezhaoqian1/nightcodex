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
  MAX_META_UNLOCK_NOTICES,
  MAX_RELICS,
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
  safeNonNegInt,
} from './chronicleCore';
import {
  KNOWN_AFFIX_IDS,
  KNOWN_RELIC_IDS,
  KNOWN_SPECIES_IDS,
  META_HASH_HEX_REGEX,
  cloneChronicleEntries,
  cloneDifficultyRecords,
  importMetaBackupCode,
  importMetaBackupCodeWithLazyValidatedSets,
  isConsistentDifficultyRecords,
  isConsistentHubLastRunSummary,
  isConsistentMetaUnlockNotice,
  isConsistentRunChronicle,
  isValidCodexSnapshot,
  isValidCustomContentPackStructure,
  isValidDifficultyRecords,
  isValidHubLastRunSummary,
  isValidMetaProgress,
  isValidMetaProgressWithValidatedSets,
  isValidMetaUnlockNotice,
  isValidMetaUnlockNotices,
  isValidRunChronicle,
  isValidatedMetaKnownSets,
  mergeMetaProgressMonotonicWithValidatedSets,
  normalizeValidatedMetaProgress,
  resolveValidatedMetaKnownSets,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  type DifficultyRecordsMap,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaBackupImportOptions,
  type RunChronicleEntry,
  type ValidatedMetaKnownSets,
} from './chronicle';
import {
  SETTLEMENT_TXN_STORAGE_KEY,
  atomicWriteWithShadowBackup,
  classifyStandardLoadResult,
  computeSettlementFingerprint,
  executeTransactionalSettlement,
  getBackupStorageKey,
  loadWithShadowBackupFallback,
  parseSettlementTxn,
  recoverPendingSettlementTxn,
  removeSlotWithBackup,
  safeGetStorageItem,
  safeRemoveStorageItem,
  type MetaInspection,
  type OptionalQuotaReclaimTarget,
  type PendingMetaValidationResult,
  type RunInspection,
  type SettlementRecoveryResult,
} from './atomicStorage';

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
export const META_BACKUP_STORAGE_KEY = getBackupStorageKey(META_STORAGE_KEY);
export const RUN_BACKUP_STORAGE_KEY = getBackupStorageKey(RUN_STORAGE_KEY);
export { SETTLEMENT_TXN_STORAGE_KEY, type SettlementRecoveryResult };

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
  readonly runCleared?: boolean;
  readonly txnCleared?: boolean;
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
  | {
      readonly status: 'ok';
      readonly data: T;
      readonly recoveredFromBackup?: true;
      readonly primaryCorruptionReason?: string;
    }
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
  readonly reclaimedReplayOnQuota?: true;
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
  'patrolLanterns',
  'corrodeTide',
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
      phaseThresholdsBp: [6500, 3500],
      maxSummonsByPhase: { 1: 0, 2: 1, 3: 1 },
      summonSpeciesId: 'corrode_moss',
      summonScaleBp: 4800,
      phaseElements: { 1: 'fire', 2: 'water', 3: 'wood' },
      phaseTransitions: {
        2: {
          shieldGain: 28,
          spdDelta: 2,
          defDelta: 10,
          fallbackAllShield: 10,
          phaseSkillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma'],
        },
        3: {
          shieldGain: 24,
          spdDelta: 2,
          defDelta: 6,
          phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
        },
      },
      phaseCharges: {
        1: {
          ultimateId: 'abyss_fume_cataclysm',
          element: 'fire',
          targetRow: 'back',
          basePower: 340,
          pierceShield: false,
          chargeTurns: 2,
          chargeShieldGain: 48,
          chargeCadenceTurns: 2,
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
          chargeShieldGain: 92,
          chargeCadenceTurns: 1,
          interruptKinds: ['counter_element', 'shield_break'],
          backlashDamageBp: 1400,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 2,
          applyWeakness: 1,
        },
        3: {
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          targetRow: 'all',
          basePower: 440,
          pierceShield: true,
          chargeTurns: 2,
          chargeShieldGain: 44,
          chargeCadenceTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
          backlashDamageBp: 600,
          backlashWeakness: 2,
          backlashVulnerable: 2,
          applyCorrode: 3,
          applyVulnerable: 2,
        },
      },
    },
  };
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
    // Mirror sim/index.ts `enterBattle` slotless branch (`resolvePartnerSelection` ->
    // `resolveMatchedEncounterEntryWithoutSlots`) so slotless `allowEvade: false`
    // custom-pack encounters cannot be bypassed by stripping `battle.allowEvade`.
    const exactPartnerEntries: FloorEncounterEntry[] = [];
    const fallbackPartnerEntries: FloorEncounterEntry[] = [];
    for (const entry of encounters) {
      if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax) {
        continue;
      }
      const speciesId = entry.speciesId.trim();
      if (speciesId.length === 0 || clampEncounterEntryWeightForSave(entry.weight) <= 0) {
        continue;
      }
      const candidatePartner = entry.partnerSpeciesId?.trim();
      if (
        candidatePartner !== undefined &&
        candidatePartner.length > 0 &&
        speciesId === leadSpeciesId
      ) {
        if (entry.tier === encounter.tier) {
          exactPartnerEntries.push(entry);
        } else {
          fallbackPartnerEntries.push(entry);
        }
      }
    }

    let slotlessMatched: FloorEncounterEntry | undefined;
    if (exactPartnerEntries.length > 0) {
      const chosen = pickWeightedEncounterEntryForSave(
        exactPartnerEntries,
        seed,
        floor,
        encounter.id,
        encounter.tier,
      );
      const chosenPartner = chosen?.partnerSpeciesId?.trim();
      if (chosenPartner !== undefined && chosenPartner.length > 0) {
        slotlessMatched = chosen;
      }
    }
    if (slotlessMatched === undefined && fallbackPartnerEntries.length > 0) {
      const chosen = pickWeightedEncounterEntryForSave(
        fallbackPartnerEntries,
        seed,
        floor,
        encounter.id,
        encounter.tier,
      );
      const chosenPartner = chosen?.partnerSpeciesId?.trim();
      if (chosenPartner !== undefined && chosenPartner.length > 0) {
        slotlessMatched = chosen;
      }
    }
    if (slotlessMatched === undefined) {
      const activeNoSlotEntries = encounters.filter(
        (entry) =>
          entry.floorMin <= effectiveFloor &&
          effectiveFloor <= entry.floorMax &&
          entry.speciesId.trim() === leadSpeciesId &&
          clampEncounterEntryWeightForSave(entry.weight) > 0,
      );
      const pickTierNoSlot = (tier: string): FloorEncounterEntry | undefined => {
        const tierEntries = activeNoSlotEntries.filter((entry) => entry.tier === tier);
        return pickWeightedEncounterEntryForSave(tierEntries, seed, floor, encounter.id, tier);
      };
      slotlessMatched = pickTierNoSlot(encounter.tier);
      if (slotlessMatched === undefined && encounter.tier === 'boss') {
        slotlessMatched = pickTierNoSlot('elite');
        if (slotlessMatched === undefined) {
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
                clampEncounterEntryWeightForSave(entry.weight) > 0,
            );
            slotlessMatched = pickWeightedEncounterEntryForSave(
              clampedBossEntries,
              seed,
              floor,
              encounter.id,
              'boss',
            );
          }
        }
        if (slotlessMatched === undefined) {
          slotlessMatched = pickTierNoSlot('common');
        }
      }
    }
    return slotlessMatched?.allowEvade === false;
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

declare const VALIDATED_RUN_CONTENT_LOOKUPS_BRAND: unique symbol;

export interface ValidatedRunContentLookups {
  readonly [VALIDATED_RUN_CONTENT_LOOKUPS_BRAND]: true;
  readonly totalSpeciesCount: number;
}

const VALIDATED_RUN_CONTENT_LOOKUPS_STORE = new WeakMap<
  ValidatedRunContentLookups,
  ContentLookupContext
>();

export function resolveValidatedRunContentLookups(
  content?: ContentPack,
): ValidatedRunContentLookups | null {
  const lookups = resolveContentLookupContext(content);
  if (lookups === null) {
    return null;
  }
  const token = Object.freeze({
    totalSpeciesCount: lookups.pack.species.length,
  }) as ValidatedRunContentLookups;
  VALIDATED_RUN_CONTENT_LOOKUPS_STORE.set(token, lookups);
  return token;
}

function readValidatedRunContentLookups(value: unknown): ContentLookupContext | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  return VALIDATED_RUN_CONTENT_LOOKUPS_STORE.get(value as ValidatedRunContentLookups) ?? null;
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
      .filter((id) => knownRelicIds.has(id)),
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

function feedCanonicalMetaValue(
  value: unknown,
  hasher: Fnv1a64Hasher,
  ancestors: Set<object>,
): void {
  if (value === null) {
    hasher.updateAscii('N;');
    return;
  }
  switch (typeof value) {
    case 'undefined':
      hasher.updateAscii('U;');
      return;
    case 'boolean':
      hasher.updateAscii(value ? 'B1;' : 'B0;');
      return;
    case 'number': {
      const normalized = !Number.isFinite(value) || Object.is(value, -0) ? 0 : value;
      hasher.updateAscii(`D${String(normalized)};`);
      return;
    }
    case 'string':
      hasher.updateAscii(`S${String(value.length)}:`);
      hasher.updateUtf16(value);
      hasher.updateAscii(';');
      return;
    case 'object': {
      if (ancestors.has(value)) {
        throw new TypeError('computeMetaHash encountered a circular reference');
      }
      ancestors.add(value);
      try {
        if (Array.isArray(value)) {
          hasher.updateAscii(`A${String(value.length)}[`);
          for (let i = 0; i < value.length; i += 1) {
            feedCanonicalMetaValue(value[i], hasher, ancestors);
            hasher.updateAscii(',');
          }
          hasher.updateAscii(']');
          return;
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record)
          .filter((k) => Object.prototype.hasOwnProperty.call(record, k) && record[k] !== undefined)
          .sort(compareCodeUnits);
        hasher.updateAscii(`O${String(keys.length)}{`);
        for (const key of keys) {
          hasher.updateAscii(`K${String(key.length)}:`);
          hasher.updateUtf16(key);
          hasher.updateAscii('=');
          feedCanonicalMetaValue(record[key], hasher, ancestors);
          hasher.updateAscii(',');
        }
        hasher.updateAscii('}');
        return;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      hasher.updateAscii('X;');
      return;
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

function computeMetaHashInternal(meta: MetaHashInput, canonicalizeUnlockedRelics: boolean): string {
  const unlockedRelicIds =
    canonicalizeUnlockedRelics && Array.isArray(meta.unlockedRelicIds)
      ? [...meta.unlockedRelicIds].sort(compareCodeUnits)
      : meta.unlockedRelicIds;
  const canonicalBody = {
    schemaVersion: META_SCHEMA_VERSION,
    codex: meta.codex,
    unlockedRelicIds,
    bestFloor: meta.bestFloor,
    runsCompleted: meta.runsCompleted,
    runsAttempted: meta.runsAttempted,
    unlockedStarterIds: meta.unlockedStarterIds,
    unlockedStartingRelicIds: meta.unlockedStartingRelicIds,
    unlockedDifficultyIds: meta.unlockedDifficultyIds,
    unlockedRuleIds: meta.unlockedRuleIds,
    selectedStarterIds: meta.selectedStarterIds,
    selectedStartingRelicId: meta.selectedStartingRelicId,
    selectedDifficultyId: meta.selectedDifficultyId,
    lastRunSummary: meta.lastRunSummary,
    lastRunUnlocks: meta.lastRunUnlocks,
    ...(meta.chronicle !== undefined ? { chronicle: meta.chronicle } : {}),
    ...(meta.difficultyRecords !== undefined
      ? { difficultyRecords: meta.difficultyRecords }
      : {}),
  };
  const hasher = new Fnv1a64Hasher();
  feedCanonicalMetaValue(canonicalBody, hasher, new Set<object>());
  return hasher.digestHex();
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
    enemies[0]?.uid !== bossUid ||
    (maxPhases !== 2 && maxPhases !== 3) ||
    !isBoundedPositiveInt(phase, maxPhases) ||
    !Array.isArray(phaseThresholdsBp) ||
    phaseThresholdsBp.length !== maxPhases - 1 ||
    !isBoundedNonNegInt(turnsSinceCharge, MAX_BOSS_COUNTER_SAVE) ||
    turnsSinceCharge >= battleTurn ||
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
  const bossEnemy = enemies[0];
  if (
    !bossSaveSpecMatchesFloor(spec, floor) ||
    bossEnemy === undefined ||
    !spec.leadSpeciesIds.includes(bossEnemy.speciesId) ||
    maxPhases !== spec.maxPhases ||
    phaseThresholdsBp.length !== spec.phaseThresholdsBp.length ||
    !spec.phaseThresholdsBp.every((expectedBp, idx) => phaseThresholdsBp[idx] === expectedBp)
  ) {
    return false;
  }

  if (
    bossPacted !== undefined &&
    (bossPacted !== true || bossEnemy.hp !== 0 || bossEnemy.shield !== 0)
  ) {
    return false;
  }

  const expectedPhaseElement = spec.phaseElements?.[phase as 1 | 2 | 3];
  if (expectedPhaseElement !== undefined && bossEnemy.element !== expectedPhaseElement) {
    return false;
  }

  const activePhaseTr = phase >= 2 ? spec.phaseTransitions?.[phase as 2 | 3] : undefined;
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
  const summonSpeciesAvailable =
    spec.summonSpeciesId !== undefined && speciesById.has(spec.summonSpeciesId);
  if (
    phase >= 2 &&
    maxAllowedSummons >= 1 &&
    summonSpeciesAvailable &&
    nonSummonEnemyCount < 3 &&
    summonCount === 0
  ) {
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
  // At Turn 1 start, a registered boss can only have transitioned to Phase 2 if battle-entry
  // hooks (e.g. `on_enter` passives) legitimately pushed it over the threshold and emitted a
  // matching `boss_phase_changed` event — or if the player immediately followed that entry with a
  // single non-advancing Turn-1 input (`flee` on boss or `action_ignored`) while all Phase-2 boss
  // invariants (shield >= shieldGain, HP <= thresholdHp, stat deltas, summons, element) still hold.
  if (battleTurn === 1 && phase > 1) {
    if (phase !== 2) {
      return false;
    }
    const turn1Phase2Tr = spec.phaseTransitions?.[2];
    if (turn1Phase2Tr !== undefined && bossEnemy.shield < turn1Phase2Tr.shieldGain) {
      return false;
    }
    const hasMatchingTurn1PhaseChange =
      Array.isArray(rawLastEvents) &&
      rawLastEvents.some(
        (ev) =>
          isPlainRecord(ev) &&
          ev['type'] === 'boss_phase_changed' &&
          ev['archetypeId'] === archetypeId &&
          ev['bossUid'] === bossUid &&
          ev['fromPhase'] === 1 &&
          ev['toPhase'] === 2,
      );
    const singleEv =
      Array.isArray(rawLastEvents) && rawLastEvents.length === 1 ? rawLastEvents[0] : undefined;
    const isTurn1NonAdvancingBossEvent =
      isPlainRecord(singleEv) &&
      ((singleEv['type'] === 'fled' &&
        singleEv['succeeded'] === false &&
        singleEv['hostilityDelta'] === 0) ||
        singleEv['type'] === 'action_ignored');
    if (!hasMatchingTurn1PhaseChange && !isTurn1NonAdvancingBossEvent) {
      return false;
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
    const minStartTurn = expectedChargeSpec.firstChargeTurn ?? 1;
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
    if (battleTurn === 2) {
      // Turn 1 EOT always initiates first charge when firstChargeTurn === 1 (cannot be interrupted on Turn 1).
      if (currentChargeSpec !== undefined && (currentChargeSpec.firstChargeTurn ?? 1) === 1) {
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

function triggeredEffectCanCauseTurn1EotDamage(
  trig: RelicDef['effects'][number],
  source: 'relic' | 'affix',
): boolean {
  if (
    trig.op.op !== 'apply_status' ||
    typeof trig.op.stacks !== 'number' ||
    trig.op.stacks <= 0 ||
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
      if (affix.effects?.some((trig) => triggeredEffectCanCauseTurn1EotDamage(trig, 'affix')) === true) {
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
    if (relicDef.effects.some((trig) => triggeredEffectCanCauseTurn1EotDamage(trig, 'relic'))) {
      return true;
    }
    if (
      relicDef.downside !== undefined &&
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

function isValidFloorThemeRuntimeState(
  value: unknown,
  floor: number,
  stepsTaken: number,
  width: number,
  height: number,
  tiles: readonly unknown[],
  reachable: Uint8Array,
  roomCount: number,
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
    const totalEffects = relicDef.effects.length + (relicDef.downside !== undefined ? 1 : 0);
    if (effectIdx < 0 || effectIdx >= totalEffects) {
      return false;
    }
    const trig = effectIdx < relicDef.effects.length ? relicDef.effects[effectIdx] : relicDef.downside;
    return trig?.oncePerBattle === true;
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
    if (affixDef?.effects === undefined) {
      return false;
    }
    const effectIdx = Number(idxStr);
    if (effectIdx < 0 || effectIdx >= affixDef.effects.length) {
      return false;
    }
    return affixDef.effects[effectIdx]?.oncePerBattle === true;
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
  for (const relic of relics) {
    if (!relic.active) {
      continue;
    }
    const delta = relicsById.get(relic.id)?.dungeonMod?.visionRadiusDelta;
    if (delta !== undefined && Number.isFinite(delta)) {
      const clampedSingle = Math.max(-3, Math.min(3, Math.floor(delta)));
      relicVisionDelta += clampedSingle;
    }
  }
  relicVisionDelta = Math.max(-2, Math.min(3, relicVisionDelta));
  let usedSightAltars = 0;
  if (altarMode && Array.isArray(altars)) {
    for (const altar of altars as readonly { readonly used?: unknown; readonly kind?: unknown }[]) {
      if (altar.used === true && altar.kind === 'sight_pact') {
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
    rawPreviewMembers.every((member) => {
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
    !tiles.every((t) => typeof t === 'string' && VALID_TILE_KINDS.has(t)) ||
    !explored.every((v) => typeof v === 'boolean') ||
    !visible.every((v, idx) => typeof v === 'boolean' && (!v || explored[idx] === true)) ||
    !Array.isArray(dungeon['rooms']) ||
    dungeon['rooms'].length < 1 ||
    dungeon['rooms'].length > MAX_ROOMS ||
    !dungeon['rooms'].every((r) => isValidRoom(r, width, height)) ||
    !Array.isArray(dungeon['encounters']) ||
    dungeon['encounters'].length > MAX_ENCOUNTERS ||
    !dungeon['encounters'].every((e) =>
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
    !dungeon['shrines'].every((s) =>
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
    readonly pos: { readonly x: number; readonly y: number };
  }[];
  const seenEncounterIds = new Set<string>();
  const seenUnresolvedEncPos = new Set<number>();
  let hasKnownEncounterSpecies = false;
  let hasFallbackEncounterSpecies = false;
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
      if (
        phase === 'explore' &&
        encounter.pos.x === playerPos.x &&
        encounter.pos.y === playerPos.y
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
    !relics.every((r) =>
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
    if (
      isPlainRecord(battle) &&
      battle['isBoss'] === true &&
      isPlainRecord(battle['bossState'])
    ) {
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
      !battle['enemies'].every((enemy, idx) =>
        isValidCreatureInstance(
          enemy,
          false,
          allowFallbackBattleEnemies,
          idx === 0 ? leadBossAllowedElements : undefined,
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
    }[];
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
        battle['isBoss'] !== (matchedEnc.tier === 'boss')
      ) {
        return false;
      }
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
      if (findRequiredBossSpecForBattle(battleFloor, validatedEnemies[0]?.speciesId) !== undefined) {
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
      validatedBossSpeciesId = validatedEnemies[0]?.speciesId;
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
      !battle['enemyIntents'].every((intent) =>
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

    const battleTurn = battle['turn'] as number;
    const enemyShieldBroken = battle['enemyShieldBroken'] as boolean;
    const enemyAdvantageHits = battle['enemyAdvantageHits'] as number;
    const brokenEnemyUids = battle['brokenEnemyUids'] as readonly string[] | undefined;
    const enemyAdvantageHitsByUid = battle['enemyAdvantageHitsByUid'] as
      | Readonly<Record<string, number>>
      | undefined;

    if (enemyAdvantageHits > battleTurn * 30 * validatedEnemies.length) {
      return false;
    }
    if (battleTurn === 1) {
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
      for (const enemy of validatedEnemies) {
        const enemySpec = effectiveSpeciesById.get(enemy.speciesId);
        const isBossLead = battle['isBoss'] === true && validatedEnemies[0]?.uid === enemy.uid;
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
    const isBossTarget =
      battle['isBoss'] === true && validatedEnemies[0]?.uid === pactTargetEnemy.uid;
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
    if (
      !isPlainRecord(battle) ||
      (battle['pactAttempts'] as number) < 1 ||
      (stats['pactsSucceeded'] as number) < 1 ||
      pactedBossEntry === undefined ||
      pactedBossEntry.pactedCount < 1
    ) {
      return false;
    }
  }

  if (
    !Array.isArray(value['lastEvents']) ||
    value['lastEvents'].length > MAX_LAST_EVENTS ||
    !value['lastEvents'].every((ev) =>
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
        dungeonRooms.length,
      )
    ) {
      return false;
    }
    validatedFloorTheme = rawFloorTheme;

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
  let battleRewardEventCount = 0;
  let bossDefeatedCount = 0;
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
    const activeBossEnemy = validatedBattleEnemies?.[0];
    const battleTurnNow = battle['turn'] as number;
    const singleBossEv = rawLastEvents.length === 1 ? rawLastEvents[0] : undefined;
    const isNonAdvancingBossEv =
      singleBossEv !== undefined &&
      ((singleBossEv['type'] === 'fled' &&
        singleBossEv['succeeded'] === false &&
        singleBossEv['hostilityDelta'] === 0) ||
        singleBossEv['type'] === 'action_ignored');
    if (battleTurnNow === 1 && validatedBossState.phase > 1) {
      const hasT1PhaseChangeEv = rawLastEvents.some(
        (ev) =>
          ev['type'] === 'boss_phase_changed' &&
          ev['bossUid'] === validatedBossState.bossUid &&
          ev['archetypeId'] === validatedBossState.archetypeId &&
          ev['fromPhase'] === 1 &&
          ev['toPhase'] === 2,
      );
      const expectedT1Tr = activeBossSpec.phaseTransitions?.[2];
      const hasT1BossDamageEv = rawLastEvents.some(
        (ev) =>
          (ev['type'] === 'attack_resolved' || ev['type'] === 'status_damage') &&
          ev['targetUid'] === validatedBossState.bossUid &&
          typeof ev['damage'] === 'number' &&
          ev['damage'] > 0,
      );
      const p1El = activeBossSpec.phaseElements?.[1];
      const p2El = activeBossSpec.phaseElements?.[2];
      const needsP2Shift = p1El !== undefined && p2El !== undefined && p1El !== p2El;
      const hasP2ShiftEv =
        !needsP2Shift ||
        rawLastEvents.some(
          (ev) =>
            ev['type'] === 'boss_element_shifted' &&
            ev['bossUid'] === validatedBossState.bossUid &&
            ev['phase'] === 2,
        );
      const nonSummonLivingCount = (validatedBattleEnemies ?? []).filter(
        (e) => !e.uid.startsWith('enemy_summon_') && e.hp > 0,
      ).length;
      const needsP2SummonEv =
        (activeBossSpec.maxSummonsByPhase[2] ?? 0) >= 1 &&
        activeBossSpec.summonSpeciesId !== undefined &&
        effectiveSpeciesById.has(activeBossSpec.summonSpeciesId) &&
        nonSummonLivingCount < 3;
      let hasValidP2SummonEv = !needsP2SummonEv;
      if (needsP2SummonEv) {
        const summonEvIdx = rawLastEvents.findIndex(
          (ev) =>
            ev['type'] === 'boss_summoned' &&
            ev['bossUid'] === validatedBossState.bossUid &&
            typeof ev['summonedUid'] === 'string',
        );
        if (summonEvIdx >= 0) {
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
      if (
        validatedBossState.phase !== 2 ||
        !partyCanDamageOnEnter(
          members as readonly ValidatedCreatureShape[],
          validatedBattleEnemies ?? [],
          effectiveSkillsById,
        ) ||
        (stats['damageDealt'] as number) <= 0 ||
        activeBossEnemy === undefined ||
        (expectedT1Tr !== undefined && activeBossEnemy.shield < expectedT1Tr.shieldGain) ||
        (!isNonAdvancingBossEv &&
          (!hasT1PhaseChangeEv || !hasT1BossDamageEv || !hasP2ShiftEv || !hasValidP2SummonEv))
      ) {
        return false;
      }
    }
    if (battleTurnNow === 2 && validatedBossState.phase === 3) {
      if (isNonAdvancingBossEv) {
        const p3ThresholdBp = activeBossSpec.phaseThresholdsBp[1];
        const p3ThresholdHp =
          activeBossEnemy !== undefined && p3ThresholdBp !== undefined && activeBossEnemy.maxHp > 1
            ? Math.max(
                1,
                Math.floor((Math.min(1_000_000, activeBossEnemy.maxHp) * p3ThresholdBp) / 10000),
              )
            : null;
        const minPhase3DamageDealt =
          activeBossEnemy !== undefined
            ? Math.max(
                1,
                activeBossEnemy.maxHp - activeBossEnemy.hp,
                p3ThresholdHp !== null ? activeBossEnemy.maxHp - p3ThresholdHp : 1,
              )
            : 1;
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
        const bossSpeciesForP2 =
          activeBossEnemy !== undefined
            ? effectiveSpeciesById.get(activeBossEnemy.speciesId)
            : undefined;
        const bossP2SkillIds =
          activeBossSpec.phaseTransitions?.[2]?.phaseSkillIds ??
          bossSpeciesForP2?.skillIds ??
          [];
        const bossP2HasHpPctSkill = bossP2SkillIds.some((skillId) => {
          const skill = effectiveSkillsById.get(skillId);
          return skill !== undefined && skill.cost.type === 'hp_pct' && skill.cost.amount > 0;
        });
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
        const hadPossiblePartyReplacement =
          validatedMembersForP3.length === 3 &&
          hasPactedDeadAdd &&
          (battle['pactAttempts'] as number) === 1 &&
          (stats['pactsSucceeded'] as number) >= 1 &&
          (battle['enemyEnrageStacks'] as number) === 0 &&
          (stats['damageTaken'] as number) > 0;
        let codexHasPassivePierceShield = false;
        let codexHasPassiveMultiPhase = false;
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
            if (codexHasPassivePierceShield && codexHasPassiveMultiPhase) {
              break;
            }
          }
        }
        const requiresP2ShieldBreak =
          p2ShieldGain > 0 &&
          !(hadPossiblePartyReplacement && codexHasPassivePierceShield) &&
          !partyHasPierceShieldDamage &&
          !bossP2HasHpPctSkill;
        if (
          activeBossEnemy === undefined ||
          (stats['damageDealt'] as number) < minPhase3DamageDealt ||
          (requiresP2ShieldBreak && !bossShieldWasBroken) ||
          (!bossP2HasHpPctSkill &&
            !(hadPossiblePartyReplacement && codexHasPassiveMultiPhase) &&
            !partyCanTriggerMultiBossPhaseOnTurn1(
              validatedMembersForP3,
              validatedBattleEnemies ?? [],
              effectiveSkillsById,
              validatedRelicsForP3,
              effectiveRelicsById,
              effectiveAffixesById,
            ))
        ) {
          return false;
        }
      } else {
        const hasT2P3PhaseChangeEv = rawLastEvents.some(
          (ev) =>
            ev['type'] === 'boss_phase_changed' &&
            ev['bossUid'] === validatedBossState.bossUid &&
            ev['archetypeId'] === validatedBossState.archetypeId &&
            ev['fromPhase'] === 2 &&
            ev['toPhase'] === 3,
        );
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
        if (!hasT2P3PhaseChangeEv || !hasP3ShiftEv) {
          return false;
        }
      }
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
      for (const enemy of validatedBattleEnemies) {
        if (enemy.uid.startsWith('enemy_summon_') && enemy.hp <= 0) {
          const hasSummonFaintedEv = rawLastEvents.some(
            (ev) =>
              ev['type'] === 'unit_fainted' &&
              ev['side'] === 'enemy' &&
              ev['uid'] === enemy.uid,
          );
          if (!hasSummonFaintedEv && !allowT2NonAdvancingDeadSummon) {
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
  for (let evIdx = 0; evIdx < rawLastEvents.length; evIdx += 1) {
    const ev = rawLastEvents[evIdx]!;
    const evType = ev['type'];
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
                  validatedBattleEnemies?.[0]?.powerScaleBp,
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
              if (
                (battle['turn'] as number) < (c.firstChargeTurn ?? 1) + 1 ||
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
        const isBattleTurnCheck = phase === 'battle' && isPlainRecord(battle);
        const battleTurnForUlt = isBattleTurnCheck ? (battle['turn'] as number) : undefined;
        if (isBattleTurnCheck && validatedBossState !== undefined && validatedBossState.charge !== null) {
          const hasLaterChargeStart = rawLastEvents
            .slice(evIdx + 1)
            .some(
              (laterEv) =>
                laterEv['type'] === 'boss_charge_started' &&
                laterEv['bossUid'] === validatedBossState.bossUid,
            );
          if (!hasLaterChargeStart) {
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
          const matchedCharge =
            pinnedBossSpec !== undefined
              ? pinnedBossSpec.phaseCharges[evPhase]
              : floorBossSpecs.find((spec) => spec.phaseCharges[evPhase]?.ultimateId === ev['ultimateId'])
                  ?.phaseCharges[evPhase];
          if (
            matchedCharge === undefined ||
            matchedCharge.ultimateId !== ev['ultimateId'] ||
            matchedCharge.element !== ev['element'] ||
            (evTargetRow !== undefined && matchedCharge.targetRow !== evTargetRow) ||
            (battleTurnForUlt !== undefined &&
              battleTurnForUlt < (matchedCharge.firstChargeTurn ?? 1) + matchedCharge.chargeTurns + 1)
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
                  battleTurnForUlt >= (c.firstChargeTurn ?? 1) + c.chargeTurns + 1)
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
          ev['reason'] === 'clear_adds' &&
          phase === 'battle' &&
          validatedBossState !== undefined &&
          validatedBattleEnemies !== undefined
        ) {
          const codexRecordForClearAdds = value['codex'] as {
            readonly entries: Readonly<Record<string, { readonly pactedCount: number }>>;
          };
          const codexEntriesForClearAdds = codexRecordForClearAdds.entries;
          const precedingBossEvents = rawLastEvents.slice(0, evIdx);
          const hasPrecedingAddCleared = precedingBossEvents.some(
            (prevEv, prevIdx) =>
              (prevEv['type'] === 'unit_fainted' &&
                prevEv['side'] === 'enemy' &&
                typeof prevEv['uid'] === 'string' &&
                prevEv['uid'] !== validatedBossState.bossUid &&
                validatedBattleEnemies.some(
                  (enemy) => enemy.uid === prevEv['uid'] && enemy.hp === 0,
                )) ||
              (prevEv['type'] === 'pact_resolved' &&
                prevEv['succeeded'] === true &&
                prevEv['enraged'] === false &&
                validatedBossState.bossPacted !== true &&
                (stats['pactsSucceeded'] as number) >= 1 &&
                (stats['pactsAttempted'] as number) >= 1 &&
                isPlainRecord(battle) &&
                (battle['pactAttempts'] as number) >= 1 &&
                (battle['enemyEnrageStacks'] as number) < (battle['pactAttempts'] as number) &&
                typeof prevEv['speciesId'] === 'string' &&
                Object.prototype.hasOwnProperty.call(
                  codexEntriesForClearAdds,
                  prevEv['speciesId'],
                ) &&
                (codexEntriesForClearAdds[prevEv['speciesId']]?.pactedCount ?? 0) >= 1 &&
                validatedBattleEnemies.some((enemy) => {
                  if (
                    enemy.uid === validatedBossState.bossUid ||
                    enemy.hp !== 0 ||
                    enemy.shield !== 0 ||
                    enemy.speciesId !== prevEv['speciesId'] ||
                    prevIdx <= 0
                  ) {
                    return false;
                  }
                  const attEv = precedingBossEvents[prevIdx - 1];
                  return (
                    attEv !== undefined &&
                    attEv['type'] === 'pact_attempted' &&
                    attEv['speciesId'] === prevEv['speciesId'] &&
                    attEv['targetUid'] === enemy.uid &&
                    attEv['chanceBp'] === prevEv['chanceBp']
                  );
                })),
          );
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
              enemy.uid !== validatedBossState.bossUid &&
              enemy.hp > 0 &&
              !laterSummonedUids.has(enemy.uid),
          );
          if (hasLivingNonSummonedAdd) {
            return false;
          }
        }
        if (
          phase === 'battle' &&
          isPlainRecord(battle) &&
          validatedBossState !== undefined &&
          validatedBossState.charge !== null
        ) {
          const hasLaterChargeStart = rawLastEvents
            .slice(evIdx + 1)
            .some(
              (laterEv) =>
                laterEv['type'] === 'boss_charge_started' &&
                laterEv['bossUid'] === validatedBossState.bossUid,
            );
          if (!hasLaterChargeStart) {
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
          phase === 'battle' ? validatedBattleEnemies?.[0] : undefined;
        const matchesInterruptCharge = (c: RegisteredBossPhaseChargeSaveSpec): boolean => {
          if (
            c.ultimateId !== ev['ultimateId'] ||
            !c.interruptKinds.includes(ev['reason'] as BossInterruptKind) ||
            (ev['weaknessApplied'] as number) > c.backlashWeakness ||
            (ev['vulnerableApplied'] as number) > c.backlashVulnerable
          ) {
            return false;
          }
          if (phase === 'battle' && isPlainRecord(battle)) {
            const minInterruptTurn =
              validatedBossState !== undefined && validatedBossState.charge !== null
                ? (c.firstChargeTurn ?? 1) + 2
                : (c.firstChargeTurn ?? 1) + 1;
            if ((battle['turn'] as number) < minInterruptTurn) {
              return false;
            }
          }
          if (bossEnemyForBacklash !== undefined) {
            const maxBacklash = Math.floor(
              (Math.min(1_000_000, bossEnemyForBacklash.maxHp) * c.backlashDamageBp) / 10000,
            );
            if ((ev['selfDamage'] as number) > maxBacklash) {
              return false;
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
          const matchedCharge =
            pinnedBossSpec !== undefined
              ? pinnedBossSpec.phaseCharges[evPhase]
              : floorBossSpecs.find(
                  (spec) =>
                    spec.phaseCharges[evPhase] !== undefined &&
                    matchesInterruptCharge(spec.phaseCharges[evPhase]!),
                )?.phaseCharges[evPhase];
          if (matchedCharge === undefined || !matchesInterruptCharge(matchedCharge)) {
            return false;
          }
        } else {
          const matchesAnyInterruptPhase = (
            spec: RegisteredBossSaveSpec,
            maxPhaseLimit?: number,
          ): boolean =>
            Object.entries(spec.phaseCharges).some(([phaseKey, c]) => {
              const pNum = Number(phaseKey);
              return (
                c !== undefined &&
                (maxPhaseLimit === undefined || pNum <= maxPhaseLimit) &&
                matchesInterruptCharge(c)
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
          lookups.knownRelicIds.has(id) &&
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
        VALID_RUN_PHASES.has(value['to'])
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
    case 'sanctuary_resolved':
      return (
        isValidNonEmptyId(value['sanctuaryId']) &&
        typeof value['choice'] === 'string' &&
        VALID_SANCTUARY_CHOICES.has(value['choice']) &&
        isSafeInt(value['hostilityDelta']) &&
        value['hostilityDelta'] >= -MAX_BOUNDED_RUN_INT &&
        value['hostilityDelta'] <= MAX_BOUNDED_RUN_INT
      );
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
    case 'waited':
      return isNonNegSafeInt(value['tick']);
    case 'interacted':
      return isPositiveSafeInt(value['floor']) && isValidPoint(value['pos']);
    case 'floor_descended':
      return isPositiveSafeInt(value['floor']) && typeof value['isBossFloor'] === 'boolean';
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
      return isBoundedNonNegInt(value['fromIndex'], 2) && isBoundedNonNegInt(value['toIndex'], 2);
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

const RUN_HASH_TOKEN_REGEX = /^[a-zA-Z0-9:._-]{1,128}$/;

function isValidRunHashToken(value: unknown): value is string {
  return typeof value === 'string' && RUN_HASH_TOKEN_REGEX.test(value) && !isUnsafeKey(value);
}

function makeExistingMetaPrimaryValidator(
  knownSpeciesIds?: ReadonlySet<string>,
  knownAffixIds: ReadonlySet<string> = KNOWN_AFFIX_IDS,
  knownRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): (raw: string) => boolean {
  return (raw: string): boolean =>
    isValidExistingMetaPrimaryForBackup(raw, knownSpeciesIds, knownAffixIds, knownRelicIds);
}

function isValidExistingMetaPrimaryForBackup(
  raw: string,
  knownSpeciesIds?: ReadonlySet<string>,
  knownAffixIds: ReadonlySet<string> = KNOWN_AFFIX_IDS,
  knownRelicIds: ReadonlySet<string> = KNOWN_RELIC_IDS,
): boolean {
  if (raw.length === 0 || raw.length > MAX_META_SAVE_CHARS || raw.trim().length === 0) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return false;
  }
  if (!isPlainRecord(parsed)) {
    return false;
  }
  const version = parsed['schemaVersion'];
  if (version !== SAVE_SCHEMA_VERSION && version !== META_SCHEMA_VERSION) {
    return false;
  }
  const codex = parsed['codex'];
  const unlockedRelicIds = parsed['unlockedRelicIds'];
  const bestFloor = parsed['bestFloor'];
  const runsCompleted = parsed['runsCompleted'];
  const runsAttempted = parsed['runsAttempted'];
  if (
    !isNonNegSafeInt(parsed['savedAt']) ||
    !isBoundedNonNegInt(bestFloor, 1000) ||
    !isBoundedNonNegInt(runsCompleted) ||
    !isBoundedNonNegInt(runsAttempted) ||
    runsCompleted > runsAttempted ||
    !isValidSafeIdArray(unlockedRelicIds, true) ||
    !unlockedRelicIds.every((id) => knownRelicIds.has(id)) ||
    !isValidCodexSnapshot(codex, knownSpeciesIds, knownAffixIds)
  ) {
    return false;
  }
  if (version === META_SCHEMA_VERSION) {
    const expectedHash = parsed['metaHash'];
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
      typeof expectedHash !== 'string' ||
      !META_HASH_HEX_REGEX.test(expectedHash) ||
      !isValidSafeIdArray(unlockedStarterIds, true) ||
      !isValidSafeIdArray(unlockedStartingRelicIds, true) ||
      !isValidSafeIdArray(unlockedDifficultyIds, true) ||
      !isValidSafeIdArray(unlockedRuleIds, true) ||
      !isValidSafeIdArray(selectedStarterIds, true) ||
      selectedStarterIds.length < 1 ||
      selectedStarterIds.length > 3 ||
      (selectedStartingRelicId !== null && !isValidNonEmptyId(selectedStartingRelicId)) ||
      !isValidNonEmptyId(selectedDifficultyId) ||
      !Object.prototype.hasOwnProperty.call(parsed, 'lastRunSummary') ||
      (lastRunSummary !== null && !isValidHubLastRunSummary(lastRunSummary)) ||
      !isValidMetaUnlockNotices(lastRunUnlocks) ||
      (chronicle !== undefined && !isValidRunChronicle(chronicle)) ||
      (difficultyRecords !== undefined && !isValidDifficultyRecords(difficultyRecords))
    ) {
      return false;
    }
    if (containsUnsafeOwnKey(parsed)) {
      return false;
    }
    try {
      const hashInput: MetaHashInput = {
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
      // Mirror `parseMetaSavePayloadRaw`: accept both canonical sorted and legacy unsorted v2 hashes.
      return (
        computeMetaHash(hashInput) === expectedHash ||
        computeMetaHashInternal(hashInput, false) === expectedHash
      );
    } catch {
      return false;
    }
  }
  return !containsUnsafeOwnKey(parsed);
}

function isValidExistingRunPrimaryForBackup(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_RUN_SAVE_CHARS || raw.trim().length === 0) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return false;
  }
  if (!isPlainRecord(parsed)) {
    return false;
  }
  // Check O(1) top-level fields BEFORE deep `containsUnsafeOwnKey` / `stateHash` traversal.
  const expectedHash = parsed['stateHash'];
  if (
    parsed['schemaVersion'] !== SAVE_SCHEMA_VERSION ||
    !isNonNegSafeInt(parsed['savedAt']) ||
    !isValidRunHashToken(expectedHash)
  ) {
    return false;
  }
  const st = parsed['state'];
  if (
    !isPlainRecord(st) ||
    st['version'] !== 1 ||
    typeof st['phase'] !== 'string' ||
    !isResumablePhase(st['phase'] as RunPhase) ||
    !isPlainRecord(st['party']) ||
    !Array.isArray(st['party']['members']) ||
    st['party']['members'].length < 1 ||
    !isPlainRecord(st['dungeon']) ||
    !isPlainRecord(st['codex']) ||
    !isPlainRecord(st['stats']) ||
    !Array.isArray(st['rngState'])
  ) {
    return false;
  }
  const rawMembers = st['party']['members'];
  let hasLivingMember = false;
  for (let i = 0; i < rawMembers.length; i += 1) {
    const member = rawMembers[i];
    if (
      !Object.prototype.hasOwnProperty.call(rawMembers, i) ||
      !isPlainRecord(member) ||
      typeof member['hp'] !== 'number' ||
      !Number.isFinite(member['hp'])
    ) {
      return false;
    }
    if (member['hp'] > 0) {
      hasLivingMember = true;
    }
  }
  if (!hasLivingMember || containsUnsafeOwnKey(parsed)) {
    return false;
  }
  try {
    if (stateHash(st as unknown as RunState) !== expectedHash) {
      return false;
    }
    const rawBaseline = parsed['preRunBaseline'];
    if (rawBaseline !== undefined) {
      const rawBaselineHash = parsed['baselineHash'];
      if (
        !isPlainRecord(rawBaseline) ||
        typeof rawBaselineHash !== 'string' ||
        computePreRunBaselineHash(expectedHash, rawBaseline as unknown as RunPreRunBaseline) !==
          rawBaselineHash
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function clearRunSaveWithStatus(storage?: StorageLike | null): boolean {
  const target = getStorage(storage);
  if (target === null) {
    return false;
  }
  return removeSlotWithBackup(target, RUN_STORAGE_KEY).primaryRemoved;
}

export function clearSettlementTxnWithStatus(storage?: StorageLike | null): boolean {
  const target = getStorage(storage);
  if (target === null) {
    return false;
  }
  const read = safeGetStorageItem(target, SETTLEMENT_TXN_STORAGE_KEY);
  if (!read.ok) {
    return false;
  }
  if (read.value === null) {
    return true;
  }
  const parsed = parseSettlementTxn(read.value);
  if (parsed.status === 'version_mismatch') {
    // Never delete a future-schema transaction journal.
    return false;
  }
  return safeRemoveStorageItem(target, SETTLEMENT_TXN_STORAGE_KEY);
}

export function clearRunSave(storage?: StorageLike | null): void {
  const target = getStorage(storage);
  if (target === null) {
    return;
  }
  removeSlotWithBackup(target, RUN_STORAGE_KEY);
}

type BuildMetaPayloadResult =
  | {
      readonly ok: true;
      readonly serialized: string;
      readonly metaHash: string;
      readonly lookups: ContentLookupContext;
    }
  | { readonly ok: false; readonly reason: 'invalid_meta_fields' };

function buildSerializedMetaPayload(
  meta: MetaProgress,
  now?: () => number,
  options?: { readonly content?: ContentPack; readonly preResolvedLookups?: ContentLookupContext },
): BuildMetaPayloadResult {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    return { ok: false, reason: 'invalid_meta_fields' };
  }
  const lookups = options?.preResolvedLookups ?? resolveContentLookupContext(options?.content);
  if (lookups === null) {
    return { ok: false, reason: 'invalid_meta_fields' };
  }
  const pack = lookups.pack;
  const effectiveKnownSpeciesIds = lookups.knownSpeciesIds;
  const effectiveKnownAffixIds = lookups.knownAffixIds;
  const effectiveKnownRelicIds = lookups.knownRelicIds;

  const unlockedRelicIds: string[] = [];
  if (Array.isArray(meta.unlockedRelicIds)) {
    for (const raw of meta.unlockedRelicIds) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        !isUnsafeKey(trimmed) &&
        effectiveKnownRelicIds.has(trimmed) &&
        !unlockedRelicIds.includes(trimmed)
      ) {
        unlockedRelicIds.push(trimmed);
        if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
          break;
        }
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

  const hasSanitizableCodex =
    meta.codex !== null &&
    typeof meta.codex === 'object' &&
    !Array.isArray(meta.codex) &&
    meta.codex.entries !== null &&
    typeof meta.codex.entries === 'object' &&
    !Array.isArray(meta.codex.entries) &&
    typeof meta.codex.totalSpeciesCount === 'number' &&
    Number.isFinite(meta.codex.totalSpeciesCount) &&
    meta.codex.totalSpeciesCount >= 1;
  if (!hasSanitizableCodex) {
    return { ok: false, reason: 'invalid_meta_fields' };
  }
  const normalizedTotalSpecies = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.floor(meta.codex.totalSpeciesCount),
  );
  let sanitizedCodex: CodexSnapshot = mergeCodexMonotonic(
    undefined,
    meta.codex,
    normalizedTotalSpecies,
    {
      knownAffixIds: effectiveKnownAffixIds,
    },
  );
  if (!isValidCodexSnapshot(sanitizedCodex, effectiveKnownSpeciesIds, effectiveKnownAffixIds)) {
    sanitizedCodex = mergeCodexMonotonic(undefined, meta.codex, normalizedTotalSpecies, {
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
  let evaluated: MetaEvaluationResult;
  let defaultStarters: readonly string[];
  try {
    evaluated = evaluateMetaProgress(sanitizedForEval, pack);
    defaultStarters = resolveDefaultStarterSpeciesIds(pack);
  } catch {
    return { ok: false, reason: 'invalid_meta_fields' };
  }
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedStartingRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const unlockedRuleById = buildUnlockedRuleMap(evaluated);

  const selectedStarterIds = resolveValidSelectedStarterIds(
    meta.selectedStarterIds,
    unlockedStarterSet,
    defaultStarters,
  );
  const selectedStartingRelicId =
    typeof meta.selectedStartingRelicId === 'string' &&
    isValidNonEmptyId(meta.selectedStartingRelicId) &&
    unlockedStartingRelicSet.has(meta.selectedStartingRelicId)
      ? meta.selectedStartingRelicId
      : null;
  const selectedDifficultyId =
    typeof meta.selectedDifficultyId === 'string' &&
    isValidNonEmptyId(meta.selectedDifficultyId) &&
    unlockedDifficultySet.has(meta.selectedDifficultyId)
      ? meta.selectedDifficultyId
      : 'standard';

  const lastRunSummary =
    meta.lastRunSummary !== undefined &&
    meta.lastRunSummary !== null &&
    isValidHubLastRunSummary(meta.lastRunSummary) &&
    isConsistentHubLastRunSummary(
      meta.lastRunSummary,
      sanitizedCodex,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedDifficultySet,
    )
      ? cloneHubLastRunSummary(meta.lastRunSummary)
      : null;

  const filteredUnlocks: MetaUnlockNotice[] = [];
  if (Array.isArray(meta.lastRunUnlocks)) {
    const seenNoticeIds = new Set<string>();
    for (const notice of meta.lastRunUnlocks) {
      if (
        filteredUnlocks.length >= MAX_META_UNLOCK_NOTICES ||
        !isValidMetaUnlockNotice(notice) ||
        seenNoticeIds.has(notice.id) ||
        !isConsistentMetaUnlockNotice(
          notice,
          unlockedRuleById,
          unlockedStarterSet,
          unlockedStartingRelicSet,
          unlockedDifficultySet,
        )
      ) {
        continue;
      }
      seenNoticeIds.add(notice.id);
      filteredUnlocks.push(notice);
    }
  }
  const lastRunUnlocks = cloneMetaUnlockNotices(filteredUnlocks);
  const sanitizedChronicle = sanitizeChronicleForMeta(
    meta.chronicle,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );
  const sanitizedDifficultyRecords = sanitizeDifficultyRecordsForMeta(
    meta.difficultyRecords,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );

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

  try {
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
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_META_SAVE_CHARS) {
      return { ok: false, reason: 'invalid_meta_fields' };
    }
    return { ok: true, serialized, metaHash, lookups };
  } catch {
    return { ok: false, reason: 'invalid_meta_fields' };
  }
}

const REPLAY_QUOTA_RECLAIM_KEY = 'nightcodex.replay.v1' as const;

const OPTIONAL_REPLAY_QUOTA_RECLAIM_TARGETS: readonly OptionalQuotaReclaimTarget[] = Object.freeze([
  Object.freeze({
    key: REPLAY_QUOTA_RECLAIM_KEY,
    // Only reclaim current-version or malformed replay sidecars; NEVER delete future-version `NCR2+` replays!
    canReclaim: (raw: string): boolean => !/^\s*NCR([2-9]|\d{2,})-/i.test(raw),
  }),
]);

function buildSuccessfulSaveWriteResult(
  reclaimedOptionalKeysOnQuota?: readonly string[],
): SaveWriteResult {
  if (
    reclaimedOptionalKeysOnQuota !== undefined &&
    reclaimedOptionalKeysOnQuota.includes(REPLAY_QUOTA_RECLAIM_KEY)
  ) {
    return { ok: true, reclaimedReplayOnQuota: true };
  }
  return { ok: true };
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
  const built = buildSerializedMetaPayload(meta, now, options);
  if (!built.ok) {
    return { ok: false, reason: built.reason };
  }
  const writeRes = atomicWriteWithShadowBackup({
    storage: target,
    primaryKey: META_STORAGE_KEY,
    nextPayload: built.serialized,
    validateExistingPrimary: makeExistingMetaPrimaryValidator(
      built.lookups.knownSpeciesIds,
      built.lookups.knownAffixIds,
      built.lookups.knownRelicIds,
    ),
    reclaimBackupOnQuota: true,
    reclaimOptionalKeysOnQuota: OPTIONAL_REPLAY_QUOTA_RECLAIM_TARGETS,
  });
  return writeRes.ok
    ? buildSuccessfulSaveWriteResult(writeRes.reclaimedOptionalKeysOnQuota)
    : { ok: false, reason: 'quota_or_write_error' };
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
    readonly healPrimaryOnRecovery?: boolean;
    readonly validatedKnown?: ValidatedMetaKnownSets;
  },
): LoadResult<MetaSavePayload> {
  const healPrimaryOnRecovery = options?.healPrimaryOnRecovery !== false;
  let cachedKnown: ValidatedMetaKnownSets | null | undefined;
  const resolveKnownOnce = (): ValidatedMetaKnownSets | null => {
    if (cachedKnown === undefined) {
      try {
        const providedValidatedKnown = options?.validatedKnown;
        cachedKnown =
          providedValidatedKnown !== undefined
            ? isValidatedMetaKnownSets(providedValidatedKnown)
              ? providedValidatedKnown
              : null
            : resolveValidatedMetaKnownSets(options);
      } catch {
        cachedKnown = null;
      }
    }
    return cachedKnown;
  };
  return loadMetaSaveInternal(storage, resolveKnownOnce, healPrimaryOnRecovery);
}

function loadMetaSaveWithValidatedSets(
  storage: StorageLike | null | undefined,
  validatedKnown: ValidatedMetaKnownSets,
): LoadResult<MetaSavePayload> {
  return loadMetaSaveInternal(storage, () => validatedKnown, true);
}

function loadMetaSaveInternal(
  storage: StorageLike | null | undefined,
  resolveKnown: () => ValidatedMetaKnownSets | null,
  healPrimaryOnRecovery = true,
): LoadResult<MetaSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const outcome = loadWithShadowBackupFallback<LoadResult<MetaSavePayload>>({
    storage: target,
    primaryKey: META_STORAGE_KEY,
    maxPayloadChars: MAX_META_SAVE_CHARS,
    parseAndValidate: (raw) => parseMetaSavePayloadRaw(raw, resolveKnown),
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    oversizedResult: { status: 'corrupted', reason: 'oversized_payload' },
    parseErrorResult: { status: 'corrupted', reason: 'invalid_meta_fields' },
    healPrimaryOnRecovery,
  });
  if (outcome.recoveredFromBackup && outcome.result.status === 'ok') {
    return {
      ...outcome.result,
      recoveredFromBackup: true,
      ...(outcome.primaryCorruptionReason !== undefined
        ? { primaryCorruptionReason: outcome.primaryCorruptionReason }
        : {}),
    };
  }
  return outcome.result;
}

function parseMetaSavePayloadRaw(
  raw: string,
  resolveKnown: () => ValidatedMetaKnownSets | null,
): LoadResult<MetaSavePayload> {
  if (raw.length > MAX_META_SAVE_CHARS) {
    return { status: 'corrupted', reason: 'oversized_payload' };
  }
  if (raw.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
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

  const resolvedKnown = resolveKnown();
  if (resolvedKnown === null) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }
  const pack = resolvedKnown.pack;
  const effectiveKnownSpeciesIds = resolvedKnown.knownSpeciesIds;
  const effectiveKnownAffixIds = resolvedKnown.knownAffixIds;
  const effectiveKnownRelicIds = resolvedKnown.knownRelicIds;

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
    !unlockedRelicIds.every((id) => effectiveKnownRelicIds.has(id)) ||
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

function extractValidRunHashAndTerminal(
  raw: string,
): { readonly stateHash: string; readonly isTerminal: boolean } | null {
  if (raw.length === 0 || raw.length > MAX_RUN_SAVE_CHARS || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (isPlainRecord(parsed) && isValidRunHashToken(parsed['stateHash'])) {
      const st = parsed['state'];
      const phase = isPlainRecord(st) ? st['phase'] : undefined;
      return {
        stateHash: parsed['stateHash'],
        isTerminal: phase === 'victory' || phase === 'gameover',
      };
    }
  } catch {
    // Torn or non-JSON run payload
  }
  return null;
}

function readPersistedRunStateHash(storage: StorageLike): string | null {
  const primaryRes = safeGetItem(storage, RUN_STORAGE_KEY);
  if (primaryRes.ok && primaryRes.value !== null) {
    const extracted = extractValidRunHashAndTerminal(primaryRes.value);
    if (extracted !== null) {
      return extracted.stateHash;
    }
  }
  // If primary is absent, blank, torn, or holds an invalid hash token, fall back to `.bak`
  // so WAL recovery can still match and clean up a lingering shadow backup.
  const bakRes = safeGetItem(storage, RUN_BACKUP_STORAGE_KEY);
  if (bakRes.ok && bakRes.value !== null) {
    const extractedBak = extractValidRunHashAndTerminal(bakRes.value);
    if (extractedBak !== null) {
      return extractedBak.stateHash;
    }
  }
  return null;
}

export function recoverPendingSettlementInStorage(
  storage?: StorageLike | null,
  options?: { readonly content?: ContentPack },
): SettlementRecoveryResult {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'none', reason: 'storage_unavailable' };
  }
  let cachedKnown: ValidatedMetaKnownSets | null | undefined;
  const resolveKnownOnce = (): ValidatedMetaKnownSets | null => {
    if (cachedKnown === undefined) {
      try {
        cachedKnown = resolveValidatedMetaKnownSets({ content: options?.content });
      } catch {
        cachedKnown = null;
      }
    }
    return cachedKnown;
  };

  // Inspect primary `META_STORAGE_KEY` directly WITHOUT `.bak` fallback or primary healing:
  // a torn primary alongside an older `.bak` MUST report `recoverable_corrupted` so Case C
  // rolls forward `pendingMetaPayload`, and Case D stale-WAL cleanup preserves `.bak` notice.
  const inspectCurrentMeta = (): MetaInspection => {
    const rawRes = safeGetItem(target, META_STORAGE_KEY);
    if (!rawRes.ok) {
      return { status: 'unreadable' };
    }
    if (rawRes.value === null) {
      return { status: 'empty' };
    }
    const parsed = parseMetaSavePayloadRaw(rawRes.value, resolveKnownOnce);
    if (parsed.status === 'ok') {
      return { status: 'ok', metaHash: parsed.data.metaHash };
    }
    if (parsed.status === 'version_mismatch') {
      return { status: 'version_mismatch' };
    }
    if (parsed.status === 'empty') {
      return { status: 'empty' };
    }
    if (parsed.reason === 'invalid_json' || parsed.reason === 'non_object_payload') {
      return { status: 'recoverable_corrupted' };
    }
    return { status: 'unreadable' };
  };

  const inspectCurrentRun = (): RunInspection => {
    const rawRes = safeGetItem(target, RUN_STORAGE_KEY);
    if (!rawRes.ok) {
      throw new Error('run_storage_unreadable');
    }
    // When primary is absent (e.g. Stage 2d early run eviction), report `exists: false` so
    // `cleanupLingeringRunSlot` unconditionally cleans up any orphaned `RUN_BACKUP_STORAGE_KEY`.
    if (rawRes.value === null) {
      return { exists: false, stateHash: null };
    }
    const extracted = extractValidRunHashAndTerminal(rawRes.value);
    if (extracted !== null) {
      return {
        exists: true,
        stateHash: extracted.stateHash,
        isTerminal: extracted.isTerminal,
      };
    }
    // Primary is torn, blank, or has an invalid hash token: inspect `.bak` so a valid `.bak`
    // matching `txn.runStateHash` still triggers full cleanup of both primary and `.bak`.
    const bakRes = safeGetItem(target, RUN_BACKUP_STORAGE_KEY);
    if (!bakRes.ok) {
      throw new Error('run_backup_storage_unreadable');
    }
    if (bakRes.value !== null) {
      const extractedBak = extractValidRunHashAndTerminal(bakRes.value);
      if (extractedBak !== null) {
        return {
          exists: true,
          stateHash: extractedBak.stateHash,
          isTerminal: extractedBak.isTerminal,
        };
      }
    }
    return { exists: true, stateHash: null };
  };

  const validatePendingMetaPayload = (rawMetaPayload: string): PendingMetaValidationResult => {
    const parsed = parseMetaSavePayloadRaw(rawMetaPayload, resolveKnownOnce);
    if (parsed.status === 'ok') {
      return { ok: true, metaHash: parsed.data.metaHash };
    }
    return { ok: false };
  };

  return recoverPendingSettlementTxn({
    storage: target,
    metaKey: META_STORAGE_KEY,
    runKey: RUN_STORAGE_KEY,
    txnKey: SETTLEMENT_TXN_STORAGE_KEY,
    inspectCurrentMeta,
    inspectCurrentRun,
    validatePendingMetaPayload,
    validateExistingMeta: (raw: string): boolean => {
      const known = resolveKnownOnce();
      if (known === null) {
        return false;
      }
      return isValidExistingMetaPrimaryForBackup(
        raw,
        known.knownSpeciesIds,
        known.knownAffixIds,
        known.knownRelicIds,
      );
    },
  });
}

export function commitSettledRunToStorage(
  prevMeta: MetaProgress | null,
  terminalState: RunState,
  content?: ContentPack,
  storage?: StorageLike | null,
  now?: () => number,
  options?: {
    readonly alreadyCountedAttempt?: boolean;
    readonly useTransactionLog?: boolean;
    readonly clearRun?: boolean;
  },
): CommitSettledRunResult {
  const lookups = resolveContentLookupContext(content);
  if (lookups === null) {
    return {
      meta: prevMeta !== null && isPlainRecord(prevMeta) ? prevMeta : createDefaultMetaProgress(),
      metaWrite: { ok: false, reason: 'invalid_meta_fields' },
    };
  }
  let terminalPhase: unknown;
  try {
    terminalPhase = isPlainRecord(terminalState) ? terminalState.phase : undefined;
  } catch {
    return {
      meta:
        prevMeta !== null && isPlainRecord(prevMeta)
          ? prevMeta
          : createDefaultMetaProgress(lookups.pack),
      metaWrite: { ok: false, reason: 'invalid_phase' },
    };
  }
  if (terminalPhase !== 'victory' && terminalPhase !== 'gameover') {
    let normalizedPrevMeta: MetaProgress;
    try {
      normalizedPrevMeta = settleRunToMeta(prevMeta, terminalState, lookups.pack, options);
    } catch {
      normalizedPrevMeta =
        prevMeta !== null && isPlainRecord(prevMeta)
          ? prevMeta
          : createDefaultMetaProgress(lookups.pack);
    }
    return {
      meta: normalizedPrevMeta,
      metaWrite: { ok: false, reason: 'invalid_phase' },
    };
  }
  let settled: MetaProgress;
  try {
    settled = settleRunToMeta(prevMeta, terminalState, lookups.pack, options);
  } catch {
    return {
      meta:
        prevMeta !== null && isPlainRecord(prevMeta)
          ? prevMeta
          : createDefaultMetaProgress(lookups.pack),
      metaWrite: { ok: false, reason: 'invalid_meta_fields' },
    };
  }
  const shouldClearRun = options?.clearRun !== false;
  if (options?.useTransactionLog === true) {
    const target = getStorage(storage);
    if (target === null) {
      return {
        meta: settled,
        metaWrite: { ok: false, reason: 'unavailable' },
      };
    }
    const built = buildSerializedMetaPayload(settled, now, { preResolvedLookups: lookups });
    if (!built.ok) {
      return {
        meta: settled,
        metaWrite: { ok: false, reason: built.reason },
      };
    }
    let cachedKnown: ValidatedMetaKnownSets | null | undefined;
    const resolveKnownOnce = (): ValidatedMetaKnownSets | null => {
      if (cachedKnown === undefined) {
        cachedKnown = resolveValidatedMetaKnownSets({ content: lookups.pack });
      }
      return cachedKnown;
    };
    // Read-only pre-WAL inspection of primary `META_STORAGE_KEY` ONLY (never trigger `.bak`
    // fallback or primary healing writes before writing `SETTLEMENT_TXN_STORAGE_KEY`).
    const primaryMetaRead = safeGetItem(target, META_STORAGE_KEY);
    let metaHashBefore: string | null = null;
    if (primaryMetaRead.ok && primaryMetaRead.value !== null) {
      const parsedPrimary = parseMetaSavePayloadRaw(primaryMetaRead.value, resolveKnownOnce);
      if (parsedPrimary.status === 'ok') {
        metaHashBefore = parsedPrimary.data.metaHash;
      }
    }
    let runStateHash = readPersistedRunStateHash(target);
    let seed: number;
    let floor: number;
    let tick: number;
    try {
      if (runStateHash === null) {
        runStateHash = stateHash(terminalState);
      }
      seed = terminalState.seed;
      floor = terminalState.floor;
      tick = terminalState.tick;
    } catch {
      return {
        meta: settled,
        metaWrite: { ok: false, reason: 'invalid_run_fields' },
      };
    }
    const txnId = computeSettlementFingerprint({
      runStateHash,
      seed,
      floor,
      phase: terminalPhase,
      tick,
      metaHashAfter: built.metaHash,
    });
    const txnRes = executeTransactionalSettlement({
      storage: target,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      txnKey: SETTLEMENT_TXN_STORAGE_KEY,
      txnId,
      runStateHash,
      metaHashBefore,
      metaHashAfter: built.metaHash,
      metaPayload: built.serialized,
      createdAt: safeTimestamp(now),
      validateExistingMeta: makeExistingMetaPrimaryValidator(
        lookups.knownSpeciesIds,
        lookups.knownAffixIds,
        lookups.knownRelicIds,
      ),
      reclaimOptionalKeysOnQuota: OPTIONAL_REPLAY_QUOTA_RECLAIM_TARGETS,
      meta: settled,
    });
    return {
      meta: settled,
      metaWrite: txnRes.ok
        ? buildSuccessfulSaveWriteResult(txnRes.reclaimedOptionalKeysOnQuota)
        : {
            ok: false,
            reason: txnRes.reason === 'unavailable' ? 'unavailable' : 'quota_or_write_error',
          },
      runCleared: txnRes.runCleared,
      txnCleared: txnRes.txnCleared,
    };
  }
  const target = getStorage(storage);
  if (target === null) {
    return {
      meta: settled,
      metaWrite: { ok: false, reason: 'unavailable' },
    };
  }
  const built = buildSerializedMetaPayload(settled, now, { preResolvedLookups: lookups });
  if (!built.ok) {
    return {
      meta: settled,
      metaWrite: { ok: false, reason: built.reason },
    };
  }
  const validateExistingMeta = makeExistingMetaPrimaryValidator(
    lookups.knownSpeciesIds,
    lookups.knownAffixIds,
    lookups.knownRelicIds,
  );
  const writeMetaOnce = (): SaveWriteResult => {
    const wr = atomicWriteWithShadowBackup({
      storage: target,
      primaryKey: META_STORAGE_KEY,
      nextPayload: built.serialized,
      validateExistingPrimary: validateExistingMeta,
      reclaimBackupOnQuota: true,
      reclaimOptionalKeysOnQuota: OPTIONAL_REPLAY_QUOTA_RECLAIM_TARGETS,
    });
    return wr.ok
      ? buildSuccessfulSaveWriteResult(wr.reclaimedOptionalKeysOnQuota)
      : { ok: false, reason: 'quota_or_write_error' };
  };
  let metaWrite = writeMetaOnce();
  if (!metaWrite.ok && metaWrite.reason === 'quota_or_write_error' && shouldClearRun) {
    clearRunSave(target);
    metaWrite = writeMetaOnce();
  } else if (metaWrite.ok && shouldClearRun) {
    clearRunSave(target);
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
  const hasher = new Fnv1a64Hasher();
  feedCanonicalMetaValue(
    {
      schemaVersion: SAVE_SCHEMA_VERSION,
      stateHash: runStateHash,
      bestFloor: preRunBaseline.bestFloor,
      unlockedRelicIds: preRunBaseline.unlockedRelicIds,
      unboundStarterIds: preRunBaseline.unboundStarterIds,
    },
    hasher,
    new Set<object>(),
  );
  return hasher.digestHex();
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
  if (baseline === undefined || !isPlainRecord(baseline)) {
    return undefined;
  }
  const bestFloor = Math.min(1000, safeNonNegInt(baseline.bestFloor));
  const unlockedRelicIds: string[] = [];
  if (Array.isArray(baseline.unlockedRelicIds)) {
    for (const raw of baseline.unlockedRelicIds) {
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
  const codexEntries = state.codex?.entries;
  const unboundStarterIds: string[] = [];
  if (Array.isArray(baseline.unboundStarterIds)) {
    for (const raw of baseline.unboundStarterIds) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        !isUnsafeKey(trimmed) &&
        (allowedSpeciesById.has(trimmed) || FALLBACK_STARTER_SPECIES_IDS.has(trimmed)) &&
        codexEntries !== undefined &&
        Object.prototype.hasOwnProperty.call(codexEntries, trimmed) &&
        (codexEntries[trimmed]?.pactedCount ?? 0) >= 1 &&
        !unboundStarterIds.includes(trimmed) &&
        unboundStarterIds.length < 3
      ) {
        unboundStarterIds.push(trimmed);
      }
    }
  }
  return {
    bestFloor,
    unlockedRelicIds,
    unboundStarterIds,
  };
}

export function saveRunState(
  state: RunState,
  storage?: StorageLike | null,
  now?: () => number,
  options?: { readonly preRunBaseline?: RunPreRunBaseline; readonly content?: ContentPack },
): SaveWriteResult {
  const target = getStorage(storage);
  let lookups: ContentLookupContext | null;
  let hasLivingMember: boolean;
  try {
    if (
      !isPlainRecord(state) ||
      !hasOnlyAllowedKeys(state, VALID_RUN_STATE_KEYS) ||
      state['version'] !== 1 ||
      typeof state['phase'] !== 'string' ||
      !VALID_RUN_PHASES.has(state['phase']) ||
      !isPlainRecord(state['party']) ||
      !Array.isArray(state['party']['members']) ||
      !isPlainRecord(state['dungeon']) ||
      !isPlainRecord(state['codex']) ||
      !isPlainRecord(state['stats']) ||
      !Array.isArray(state['rngState'])
    ) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    const rawMembers = state['party']['members'];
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
    lookups = resolveContentLookupContext(options?.content);
    if (lookups === null) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    if (
      !isValidRunStateShape(state, {
        requireExplicitPactBonusBp: true,
        allowAllFaintedMembers: true,
        lookups,
      })
    ) {
      return { ok: false, reason: 'invalid_run_fields' };
    }
    hasLivingMember =
      state.party.members.length >= 1 &&
      state.party.members.some((member) => member.hp > 0);
  } catch {
    return { ok: false, reason: 'invalid_run_fields' };
  }
  if (!isResumablePhase(state.phase) || !hasLivingMember) {
    if (target !== null) {
      removeSlotWithBackup(target, RUN_STORAGE_KEY);
    }
    return { ok: false, reason: 'invalid_phase' };
  }
  if (target === null) {
    return { ok: false, reason: 'unavailable' };
  }
  try {
    const hash = stateHash(state);
    const cleanBaseline =
      options?.preRunBaseline !== undefined
        ? sanitizeRunPreRunBaseline(
            options.preRunBaseline,
            state,
            lookups.knownRelicIds,
            lookups.speciesById,
          )
        : undefined;
    const payload: RunSavePayload = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: safeTimestamp(now),
      stateHash: hash,
      state,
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
    const writeRes = atomicWriteWithShadowBackup({
      storage: target,
      primaryKey: RUN_STORAGE_KEY,
      nextPayload: serialized,
      validateExistingPrimary: isValidExistingRunPrimaryForBackup,
      reclaimBackupOnQuota: true,
      reclaimOptionalKeysOnQuota: OPTIONAL_REPLAY_QUOTA_RECLAIM_TARGETS,
    });
    return writeRes.ok
      ? buildSuccessfulSaveWriteResult(writeRes.reclaimedOptionalKeysOnQuota)
      : { ok: false, reason: 'quota_or_write_error' };
  } catch {
    return { ok: false, reason: 'quota_or_write_error' };
  }
}

function parseRunSavePayloadRaw(
  raw: string,
  resolveLookups: () => { readonly ok: true; readonly lookups: ContentLookupContext } | { readonly ok: false },
): { readonly result: LoadResult<RunSavePayload>; readonly skipCleanup?: boolean } {
  if (raw.length > MAX_RUN_SAVE_CHARS) {
    return { result: { status: 'corrupted', reason: 'oversized_payload' } };
  }
  if (raw.trim().length === 0) {
    return { result: { status: 'empty', reason: 'not_found' } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { result: { status: 'corrupted', reason: 'invalid_json' } };
  }

  if (!isPlainRecord(parsed)) {
    return { result: { status: 'corrupted', reason: 'non_object_payload' } };
  }

  const version = parsed['schemaVersion'];
  if (version !== SAVE_SCHEMA_VERSION) {
    if (typeof version === 'number' || typeof version === 'string') {
      return { result: { status: 'version_mismatch', foundVersion: version } };
    }
    return { result: { status: 'corrupted', reason: 'missing_schema_version' } };
  }

  if (containsUnsafeOwnKey(parsed)) {
    return { result: { status: 'corrupted', reason: 'invalid_run_fields' } };
  }

  const resolvedLookups = resolveLookups();
  if (!resolvedLookups.ok) {
    return { result: { status: 'corrupted', reason: 'invalid_run_fields' }, skipCleanup: true };
  }
  const lookups = resolvedLookups.lookups;

  const savedAt = parsed['savedAt'];
  const expectedHash = parsed['stateHash'];
  const rawState = parsed['state'];
  const rawBaseline = parsed['preRunBaseline'];
  const rawBaselineHash = parsed['baselineHash'];
  let shapeValid: boolean;
  try {
    shapeValid =
      isNonNegSafeInt(savedAt) &&
      typeof expectedHash === 'string' &&
      expectedHash.length > 0 &&
      isValidRunStateShape(rawState, { lookups }) &&
      (rawBaseline !== undefined || rawBaselineHash === undefined) &&
      (rawBaseline === undefined ||
        (isValidRunPreRunBaseline(
          rawBaseline,
          rawState,
          lookups.knownRelicIds,
          lookups.speciesById,
        ) &&
          typeof rawBaselineHash === 'string' &&
          rawBaselineHash.length > 0));
  } catch {
    return {
      result: { status: 'corrupted', reason: 'invalid_run_fields' },
      skipCleanup: lookups.isCustom,
    };
  }
  if (!shapeValid) {
    return { result: { status: 'corrupted', reason: 'invalid_run_fields' } };
  }
  const validatedState = rawState as RunState;
  const validatedBaseline = rawBaseline as RunPreRunBaseline | undefined;

  let computedHash: string;
  try {
    computedHash = stateHash(validatedState);
  } catch {
    return { result: { status: 'corrupted', reason: 'state_hash_error' } };
  }

  if (computedHash !== expectedHash) {
    return { result: { status: 'corrupted', reason: 'state_hash_mismatch' } };
  }

  if (validatedBaseline !== undefined) {
    const expectedBaselineHash = computePreRunBaselineHash(computedHash, validatedBaseline);
    if (rawBaselineHash !== expectedBaselineHash) {
      return { result: { status: 'corrupted', reason: 'baseline_hash_mismatch' } };
    }
  }

  if (!isResumablePhase(validatedState.phase)) {
    return { result: { status: 'empty', reason: 'terminal_phase' } };
  }

  let resultState: RunState = validatedState;
  let resultHash = expectedHash;
  let resultBaselineHash = rawBaselineHash as string | undefined;
  let migratedLegacyFields: readonly string[] | undefined;

  if (
    validatedState.phase === 'battle' &&
    validatedState.battle !== null &&
    validatedState.battle.pactFactors.breakdown.bonusBp === undefined
  ) {
    try {
      const activeMember = validatedState.party.members[validatedState.party.activeIndex];
      const eliteTrialPactBonusBp =
        validatedState.battle.eliteTrialRewardKind === 'high_bond_sigil'
          ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP_SAVE
          : 0;
      const expectedPactBonusBp = clampSaveInt(
        computeExpectedPactBonusBp(
          validatedState.relics,
          activeMember,
          validatedState.relicSynergyMode === true,
          lookups.relicsById,
          lookups.affixesById,
        ) + eliteTrialPactBonusBp,
        -MAX_PACT_BONUS_BP_SAVE,
        MAX_PACT_BONUS_BP_SAVE,
      );
      if (expectedPactBonusBp !== 0) {
        const upgradedState: RunState = {
          ...validatedState,
          battle: {
            ...validatedState.battle,
            pactFactors: {
              ...validatedState.battle.pactFactors,
              breakdown: {
                ...validatedState.battle.pactFactors.breakdown,
                bonusBp: expectedPactBonusBp,
              },
            },
          },
        };
        const upgradedHash = stateHash(upgradedState);
        resultState = upgradedState;
        resultHash = upgradedHash;
        if (validatedBaseline !== undefined) {
          resultBaselineHash = computePreRunBaselineHash(upgradedHash, validatedBaseline);
        }
        migratedLegacyFields = ['pact_bonus_bp'];
      }
    } catch {
      return {
        result: { status: 'corrupted', reason: 'invalid_run_fields' },
        skipCleanup: lookups.isCustom,
      };
    }
  }

  return {
    result: {
      status: 'ok',
      data: {
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: savedAt as number,
        stateHash: resultHash,
        state: resultState,
        ...(validatedBaseline !== undefined
          ? {
              preRunBaseline: {
                bestFloor: validatedBaseline.bestFloor,
                unlockedRelicIds: [...validatedBaseline.unlockedRelicIds],
                unboundStarterIds: [...validatedBaseline.unboundStarterIds],
              },
              baselineHash: resultBaselineHash as string,
            }
          : {}),
        ...(migratedLegacyFields !== undefined ? { migratedLegacyFields } : {}),
      },
    },
  };
}

export function loadRunSave(
  storage?: StorageLike | null,
  options?: {
    readonly content?: ContentPack;
    readonly healPrimaryOnRecovery?: boolean;
    readonly cleanupOnError?: boolean;
    readonly validatedLookups?: ValidatedRunContentLookups;
  },
): LoadResult<RunSavePayload> {
  const target = getStorage(storage);
  if (target === null) {
    return { status: 'empty', reason: 'storage_unavailable' };
  }
  const healPrimaryOnRecovery = options?.healPrimaryOnRecovery !== false;
  const cleanupOnError = options?.cleanupOnError !== false;
  let cachedLookups:
    | { readonly ok: true; readonly lookups: ContentLookupContext }
    | { readonly ok: false }
    | undefined;
  const resolveLookupsOnce = ():
    | { readonly ok: true; readonly lookups: ContentLookupContext }
    | { readonly ok: false } => {
    if (cachedLookups === undefined) {
      try {
        const providedValidatedLookups = options?.validatedLookups;
        if (providedValidatedLookups !== undefined) {
          const branded = readValidatedRunContentLookups(providedValidatedLookups);
          cachedLookups = branded !== null ? { ok: true, lookups: branded } : { ok: false };
        } else {
          const lookups = resolveContentLookupContext(options?.content);
          cachedLookups = lookups !== null ? { ok: true, lookups } : { ok: false };
        }
      } catch {
        cachedLookups = { ok: false };
      }
    }
    return cachedLookups;
  };
  let skipCleanup = !cleanupOnError;
  const outcome = loadWithShadowBackupFallback<LoadResult<RunSavePayload>>({
    storage: target,
    primaryKey: RUN_STORAGE_KEY,
    maxPayloadChars: MAX_RUN_SAVE_CHARS,
    parseAndValidate: (raw) => {
      try {
        const parsed = parseRunSavePayloadRaw(raw, resolveLookupsOnce);
        if (parsed.skipCleanup === true) {
          skipCleanup = true;
        }
        return parsed.result;
      } catch {
        skipCleanup = true;
        return { status: 'corrupted', reason: 'invalid_run_fields' };
      }
    },
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    oversizedResult: { status: 'corrupted', reason: 'oversized_payload' },
    parseErrorResult: { status: 'corrupted', reason: 'invalid_run_fields' },
    healPrimaryOnRecovery,
  });
  if (outcome.recoveredFromBackup && outcome.result.status === 'ok') {
    return {
      ...outcome.result,
      recoveredFromBackup: true,
      ...(outcome.primaryCorruptionReason !== undefined
        ? { primaryCorruptionReason: outcome.primaryCorruptionReason }
        : {}),
    };
  }
  const finalResult = outcome.result;
  if (
    !skipCleanup &&
    (finalResult.status === 'corrupted' ||
      finalResult.status === 'version_mismatch' ||
      (finalResult.status === 'empty' && finalResult.reason === 'terminal_phase'))
  ) {
    removeSlotWithBackup(target, RUN_STORAGE_KEY);
  }
  return finalResult;
}

export function hasCodexChanged(prev: CodexSnapshot, next: CodexSnapshot): boolean {
  if (
    prev.pactedSpeciesCount !== next.pactedSpeciesCount ||
    prev.totalSpeciesCount !== next.totalSpeciesCount ||
    prev.globalBonusBp !== next.globalBonusBp
  ) {
    return true;
  }
  const prevKeys = Object.keys(prev.entries);
  const nextKeys = Object.keys(next.entries);
  if (prevKeys.length !== nextKeys.length) {
    return true;
  }
  for (const key of nextKeys) {
    const p = Object.prototype.hasOwnProperty.call(prev.entries, key)
      ? prev.entries[key]
      : undefined;
    const n = next.entries[key];
    if (p === undefined || n === undefined) {
      return true;
    }
    if (
      p.seenCount !== n.seenCount ||
      p.pactedCount !== n.pactedCount ||
      p.discoveredAffixes.length !== n.discoveredAffixes.length
    ) {
      return true;
    }
    for (let i = 0; i < n.discoveredAffixes.length; i += 1) {
      if (p.discoveredAffixes[i] !== n.discoveredAffixes[i]) {
        return true;
      }
    }
  }
  return false;
}

export function hasNewRelics(meta: MetaProgress | null, state: RunState): boolean {
  if (!Array.isArray(state.relics) || state.relics.length === 0) {
    return false;
  }
  const held = new Set(Array.isArray(meta?.unlockedRelicIds) ? meta.unlockedRelicIds : []);
  return state.relics.some((relic) => !held.has(relic.id));
}

function codexHasExpandedRosterEvidence(
  codex: CodexSnapshot,
  authoritativeTotal: number,
  knownSpeciesLookup: ReadonlyMap<string, SpeciesDef> | ReadonlySet<string> | null,
): boolean {
  const pacted = isNonNegSafeInt(codex.pactedSpeciesCount) ? codex.pactedSpeciesCount : 0;
  if (pacted > authoritativeTotal) {
    return true;
  }
  if (!isPlainRecord(codex.entries)) {
    return false;
  }
  const entryKeys = Object.keys(codex.entries);
  if (entryKeys.length > authoritativeTotal) {
    return true;
  }
  if (knownSpeciesLookup !== null) {
    for (let i = 0; i < entryKeys.length; i += 1) {
      if (!knownSpeciesLookup.has(entryKeys[i]!)) {
        return true;
      }
    }
  }
  return false;
}

function normalizeCodexTotal(
  codex: CodexSnapshot,
  authoritativeTotal: number | null,
  options?: {
    readonly preserveHigherTotal?: boolean;
    readonly knownSpeciesLookup?: ReadonlyMap<string, SpeciesDef> | ReadonlySet<string> | null;
  },
): CodexSnapshot {
  if (authoritativeTotal === null) {
    return codex;
  }
  const pacted = isNonNegSafeInt(codex.pactedSpeciesCount) ? codex.pactedSpeciesCount : 0;
  const prevTotal = isNonNegSafeInt(codex.totalSpeciesCount) ? codex.totalSpeciesCount : 0;
  const preserveExpandedTotal =
    prevTotal > authoritativeTotal &&
    (options?.preserveHigherTotal === true ||
      codexHasExpandedRosterEvidence(
        codex,
        authoritativeTotal,
        options?.knownSpeciesLookup ?? null,
      ));
  const totalSpeciesCount = preserveExpandedTotal
    ? Math.max(prevTotal, authoritativeTotal, pacted)
    : Math.max(authoritativeTotal, pacted);
  const globalBonusBp =
    totalSpeciesCount > 0 ? Math.min(1000, Math.floor((pacted * 1000) / totalSpeciesCount)) : 0;
  if (codex.totalSpeciesCount === totalSpeciesCount && codex.globalBonusBp === globalBonusBp) {
    return codex;
  }
  return {
    ...codex,
    totalSpeciesCount,
    globalBonusBp,
  };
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
  const unlockedRelicIds: string[] = [];
  if (Array.isArray(prev?.unlockedRelicIds)) {
    for (const raw of prev.unlockedRelicIds) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (trimmed.length > 0 && !isUnsafeKey(trimmed) && !unlockedRelicIds.includes(trimmed)) {
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  const safeState = isPlainRecord(state) ? state : null;
  if (safeState !== null && Array.isArray(safeState['relics'])) {
    for (const relic of safeState['relics']) {
      const trimmed =
        isPlainRecord(relic) && typeof relic['id'] === 'string' ? relic['id'].trim() : '';
      if (trimmed.length > 0 && !isUnsafeKey(trimmed) && !unlockedRelicIds.includes(trimmed)) {
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);

  const authoritativeTotal =
    options?.authoritativeTotalSpecies !== undefined &&
    isPositiveSafeInt(options.authoritativeTotalSpecies)
      ? options.authoritativeTotalSpecies
      : null;

  const stateCodex: CodexSnapshot =
    safeState !== null && isPlainRecord(safeState['codex'])
      ? (safeState['codex'] as unknown as CodexSnapshot)
      : {
          entries: {},
          pactedSpeciesCount: 0,
          totalSpeciesCount: authoritativeTotal ?? 0,
          globalBonusBp: 0,
        };
  const stateStats =
    safeState !== null && isPlainRecord(safeState['stats']) ? safeState['stats'] : null;
  const mergedCodex = mergeCodexMonotonic(prev?.codex, stateCodex, authoritativeTotal);
  const nextBestFloor = Math.min(
    1000,
    Math.max(
      safeNonNegInt(prev?.bestFloor ?? 0),
      safeNonNegInt(stateStats !== null ? stateStats['maxFloorReached'] : 0),
      safeNonNegInt(safeState !== null ? safeState['floor'] : 0),
    ),
  );
  const prevCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prev?.runsCompleted ?? 0));
  const prevAttempted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prev?.runsAttempted ?? 0));
  const nextRunsCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    prevCompleted + (options?.incrementCompleted ? 1 : 0),
  );
  const nextRunsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(nextRunsCompleted, prevAttempted + (options?.incrementAttempted ? 1 : 0)),
  );

  const mergedBase: MetaProgress = {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor: nextBestFloor,
    runsCompleted: nextRunsCompleted,
    runsAttempted: nextRunsAttempted,
  };

  const hasV2UnlockFields =
    prev?.unlockedStarterIds !== undefined ||
    prev?.unlockedStartingRelicIds !== undefined ||
    prev?.unlockedDifficultyIds !== undefined ||
    prev?.unlockedRuleIds !== undefined;
  const evaluated = hasV2UnlockFields ? evaluateMetaProgress(mergedBase, options?.content) : null;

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
    ...(Array.isArray(prev?.selectedStarterIds)
      ? { selectedStarterIds: [...prev.selectedStarterIds] }
      : {}),
    ...(prev?.selectedStartingRelicId !== undefined
      ? { selectedStartingRelicId: prev.selectedStartingRelicId }
      : {}),
    ...(prev?.selectedDifficultyId !== undefined
      ? { selectedDifficultyId: prev.selectedDifficultyId }
      : {}),
    ...(prev?.lastRunSummary !== undefined ? { lastRunSummary: prev.lastRunSummary } : {}),
    ...(Array.isArray(prev?.lastRunUnlocks) ? { lastRunUnlocks: [...prev.lastRunUnlocks] } : {}),
    ...(isValidRunChronicle(prev?.chronicle)
      ? { chronicle: cloneChronicleEntries(prev.chronicle) }
      : {}),
    ...(isValidDifficultyRecords(prev?.difficultyRecords)
      ? { difficultyRecords: cloneDifficultyRecords(prev.difficultyRecords) }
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

function isRunStateUnlockedByMeta(
  state: RunState,
  metaResult: LoadResult<MetaProgress>,
  content?: ContentPack,
): boolean {
  const hasNonStandardDifficulty = state.difficultyId !== undefined;
  const startingRelics = state.startingRelicIds;
  const hasStartingRelics = Array.isArray(startingRelics) && startingRelics.length > 0;
  if (!hasNonStandardDifficulty && !hasStartingRelics) {
    return true;
  }
  const baselineMeta =
    metaResult.status === 'ok' ? metaResult.data : createDefaultMetaProgress(content);
  const evaluated = evaluateMetaProgress(baselineMeta, content);
  if (
    hasNonStandardDifficulty &&
    !evaluated.unlockedDifficultyIds.includes(state.difficultyId!)
  ) {
    return false;
  }
  if (hasStartingRelics) {
    const unlockedStartingRelicSet = new Set(evaluated.unlockedStartingRelicIds);
    for (const relicId of startingRelics) {
      if (!unlockedStartingRelicSet.has(relicId)) {
        return false;
      }
    }
  }
  return true;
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
  const effectiveStorage = storage !== undefined ? storage : defaults.storage;
  const rawMetaData = !query.freshMeta && metaResult.status === 'ok' ? metaResult.data : null;
  const authoritativeTotal =
    defaults.authoritativeTotalSpecies !== undefined &&
    isPositiveSafeInt(defaults.authoritativeTotalSpecies)
      ? defaults.authoritativeTotalSpecies
      : null;
  const knownSpeciesLookup: ReadonlyMap<string, SpeciesDef> | ReadonlySet<string> | null =
    defaults.content !== undefined
      ? defaults.content === CONTENT_PACK
        ? KNOWN_SPECIES_BY_ID
        : new Set(defaults.content.species.map((sp) => sp.id))
      : authoritativeTotal === CONTENT_PACK.species.length
        ? KNOWN_SPECIES_BY_ID
        : null;
  const healedInitialCodex: CodexSnapshot | undefined =
    rawMetaData === null
      ? undefined
      : normalizeCodexTotal(rawMetaData.codex, authoritativeTotal, {
          preserveHigherTotal: true,
          knownSpeciesLookup,
        });
  const metaSupportsHigherTotal = (runTotal: number): boolean =>
    rawMetaData !== null &&
    isPositiveSafeInt(rawMetaData.codex.totalSpeciesCount) &&
    rawMetaData.codex.totalSpeciesCount >= runTotal;
  const healResumedRun = (state: RunState): RunState => {
    const normalizedCodex = normalizeCodexTotal(state.codex, authoritativeTotal, {
      preserveHigherTotal: metaSupportsHigherTotal(state.codex.totalSpeciesCount),
      knownSpeciesLookup,
    });
    return normalizedCodex === state.codex ? state : { ...state, codex: normalizedCodex };
  };
  const metaData = rawMetaData;
  const isSeedIsolated = query.explicitSeed !== null && !query.forceResume;
  const isFreshIsolated = query.freshMeta && !query.forceResume;
  const persistRun = !isSeedIsolated && !isFreshIsolated;
  const metaAuthoritativelyVerified =
    metaResult.status === 'ok' ||
    (metaResult.status === 'empty' && metaResult.reason === 'not_found');
  const metaUnreadable =
    metaResult.status === 'version_mismatch' ||
    metaResult.status === 'corrupted' ||
    (metaResult.status === 'empty' && metaResult.reason === 'storage_unavailable');
  const persistMeta = !isSeedIsolated && !query.freshMeta && !metaUnreadable;

  let crossSlotRunDegraded = false;
  let protectUnverifiedRun = false;
  const tryResumeRun = (): BootPlan | null => {
    if (runResult.status !== 'ok') {
      return null;
    }
    if (!isRunStateUnlockedByMeta(runResult.data.state, metaResult, defaults.content)) {
      if (metaAuthoritativelyVerified) {
        if (effectiveStorage !== undefined && effectiveStorage !== null) {
          clearRunSave(effectiveStorage);
        }
      } else {
        protectUnverifiedRun = true;
      }
      crossSlotRunDegraded = true;
      return null;
    }
    const resumedState = healResumedRun(runResult.data.state);
    return {
      mode: 'resume',
      resumedState,
      seed: resumedState.seed,
      maxFloors: resumedState.maxFloors,
      initialCodex: undefined,
      initialUnlockedRelicIds: undefined,
      metaLoaded: metaData !== null,
      persistRun,
      persistMeta,
      notice: 'resumed',
    };
  };

  // Explicit `?resume=1` resumes any valid saved run (healing stale codex totals when authoritativeTotalSpecies is provided).
  if (query.forceResume && runResult.status === 'ok') {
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
      seed: query.explicitSeed ?? defaults.defaultSeed,
      maxFloors: query.explicitFloors ?? defaults.defaultFloors,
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
    runResult.status === 'ok' &&
    (query.explicitFloors === null || runResult.data.state.maxFloors === query.explicitFloors)
  ) {
    const resumedPlan = tryResumeRun();
    if (resumedPlan !== null) {
      return resumedPlan;
    }
  }

  const runDegraded =
    crossSlotRunDegraded ||
    runResult.status === 'corrupted' ||
    runResult.status === 'version_mismatch';
  const notice: BootSaveNotice = runDegraded
    ? 'run_degraded'
    : metaData !== null
      ? 'meta_loaded'
      : 'none';

  return {
    mode: 'fresh',
    resumedState: null,
    seed: query.explicitSeed ?? defaults.defaultSeed,
    maxFloors: query.explicitFloors ?? defaults.defaultFloors,
    initialCodex: healedInitialCodex,
    initialUnlockedRelicIds: metaData?.unlockedRelicIds,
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
  // Lazily validate & cache custom ContentPack / known ID sets ONCE after backup framing,
  // length, version, checksum, UTF-8, and JSON parsing pass (matching `importMetaBackupCode`
  // error-reason parity and avoiding wasted pack scans on malformed codes).
  let cachedKnown: ValidatedMetaKnownSets | null | undefined;
  const resolveKnownOnce = (): ValidatedMetaKnownSets | null => {
    if (cachedKnown === undefined) {
      try {
        cachedKnown = resolveValidatedMetaKnownSets(options);
      } catch {
        cachedKnown = null;
      }
    }
    return cachedKnown;
  };
  // Pre-validate & decode backup code ONCE before touching storage at all
  const precheck = importMetaBackupCodeWithLazyValidatedSets(
    code,
    undefined,
    resolveKnownOnce,
    'replace',
  );
  if (!precheck.ok) {
    return { ok: false, reason: precheck.reason };
  }
  const validatedKnown = resolveKnownOnce();
  if (validatedKnown === null) {
    return { ok: false, reason: 'invalid_meta' };
  }

  const target = getStorage(storage);
  if (target === null) {
    return { ok: false, reason: 'storage_unavailable' };
  }

  let mode: MetaBackupImportMode = 'merge';
  let nowClock: (() => number) | undefined;
  try {
    mode = options?.mode === 'replace' ? 'replace' : 'merge';
    nowClock = options?.now;
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
  let existingMeta: MetaProgress | undefined;

  if (mode === 'merge') {
    const loadedExisting = loadMetaSaveWithValidatedSets(target, validatedKnown);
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

  let normalized: MetaProgress;
  try {
    if (mode === 'merge' && existingMeta !== undefined) {
      const normalizedExisting = normalizeValidatedMetaProgress(existingMeta, validatedKnown.pack);
      normalized = mergeMetaProgressMonotonicWithValidatedSets(
        normalizedExisting,
        precheck.meta,
        validatedKnown,
      );
    } else {
      normalized = precheck.meta;
    }
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  // Authoritative final validator guard (same validator family as `loadMetaSave`):
  // guarantees a backup import can NEVER write an invalid `MetaProgress` into `localStorage`.
  if (!isValidMetaProgressWithValidatedSets(normalized, validatedKnown, false)) {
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
      savedAt: safeTimestamp(nowClock),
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

  const writeRes = atomicWriteWithShadowBackup({
    storage: target,
    primaryKey: META_STORAGE_KEY,
    nextPayload: serialized,
    validateExistingPrimary: makeExistingMetaPrimaryValidator(
      validatedKnown.knownSpeciesIds,
      validatedKnown.knownAffixIds,
      validatedKnown.knownRelicIds,
    ),
    reclaimBackupOnQuota: true,
  });
  if (!writeRes.ok) {
    return { ok: false, reason: 'quota_or_write_error' };
  }
  return { ok: true, mode, meta: normalized };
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
  inspectMetaBackupCode,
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
  resolveValidatedMetaKnownSets,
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
  type MetaBackupInspectResult,
  type MetaBackupProgressSnapshot,
  type MetaChronicleSummary,
  type RunChronicleEntry,
  type RunChronicleOutcome,
  type ValidateMetaProgressOptions,
  type ValidatedMetaKnownSets,
} from './chronicle';
