/**
 * Run Chronicle (夜行志) Summary, Authoritative `MetaProgress` Validation,
 * Monotonic Cross-Device Merge, & Anti-Tamper Portable Backup Code (`NC1-...`)
 * for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**`; strictly acyclic DAG:
 *   `chronicleCore.ts` -> `progression.ts` -> `chronicle.ts` -> `storage.ts`.
 * - Single source of truth for strict `MetaProgress` / `CodexSnapshot` / `HubLastRunSummary` /
 *   `MetaUnlockNotice` validation shared by both portable backup codes and `storage.ts`.
 * - Pure integer evaluation: zero floating-point math, zero non-deterministic RNG, code-unit sorting only.
 * - Pure browser + Node portable runtime: self-contained UTF-8 + base64url + dual-domain
 *   64-bit deterministic checksum with zero Node-only built-ins.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type {
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  UnlockRuleDef,
} from '../sim/index';
import {
  DIFFICULTY_IDS,
  MAX_BEST_FLOOR,
  MAX_BOUNDED_RUN_INT,
  MAX_CHRONICLE_ENTRIES,
  MAX_CODEX_ENTRIES,
  MAX_DEATH_CAUSE_LEN,
  MAX_ID_ARRAY_LEN,
  MAX_META_UNLOCK_NOTICES,
  MAX_NOTICE_DETAIL_LEN,
  MAX_NOTICE_TITLE_LEN,
  MAX_RELICS,
  MIN_VALID_CODEX_TOTAL_SPECIES,
  cloneChronicleEntries,
  cloneChronicleEntry,
  cloneDifficultyRecords,
  compareCodeUnits,
  containsUnsafeOwnKey,
  hasOnlyAllowedKeys,
  isBoundedNonNegInt,
  isBoundedPositiveInt,
  isConsistentDifficultyRecords,
  isConsistentRunChronicle,
  isNonNegSafeInt,
  isPlainRecord,
  isPositiveSafeInt,
  isUnsafeKey,
  isValidBoundedId,
  isValidChronicleEntry,
  isValidDifficultyClearRecord,
  isValidDifficultyRecords,
  isValidNonEmptyId,
  isValidRunChronicle,
  isValidSafeIdArray,
  mergeChronicleEntries,
  mergeDifficultyRecords,
  safeNonNegInt,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  type DifficultyId,
  type RunChronicleEntry,
} from './chronicleCore';
import {
  buildUnlockedRuleMap,
  cloneHubLastRunSummary,
  cloneMetaUnlockNotices,
  evaluateMetaProgress,
  mergeCodexMonotonic,
  resolveDefaultStarterSpeciesIds,
  resolveValidSelectedDifficultyId,
  resolveValidSelectedStarterIds,
  resolveValidSelectedStartingRelicId,
  type HubLastRunSummary,
  type MetaProgress,
  type MetaUnlockNotice,
} from './progression';

export {
  DIFFICULTY_IDS,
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
  isConsistentDifficultyRecords,
  isConsistentRunChronicle,
  isValidChronicleEntry,
  isValidDifficultyClearRecord,
  isValidDifficultyId,
  isValidDifficultyRecords,
  isValidRunChronicle,
  mergeChronicleEntries,
  mergeDifficultyRecords,
  recordRunChronicleEntry,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  updateDifficultyRecords,
  type DifficultyClearRecord,
  type DifficultyId,
  type DifficultyRecordsMap,
  type RunChronicleEntry,
  type RunChronicleOutcome,
} from './chronicleCore';

export const BACKUP_CODE_VERSION = 1 as const;
export const BACKUP_CODE_PREFIX = 'NC1' as const;
export const MAX_BACKUP_JSON_CHARS = 262144 as const;
export const MAX_BACKUP_CODE_CHARS = 589824 as const;

export interface DifficultySummaryItem {
  readonly difficulty: DifficultyId;
  readonly unlocked: boolean;
  readonly cleared: boolean;
  readonly runs: number;
  readonly victories: number;
  readonly winRateBp: number;
  readonly currentStreak: number;
  readonly bestStreak: number;
  readonly bestFloor: number;
  readonly fastestVictoryTurns: number | null;
}

export interface MetaChronicleSummary {
  readonly totalRuns: number;
  readonly totalVictories: number;
  readonly winRateBp: number;
  readonly bestFloor: number;
  readonly bestWinStreak: number;
  readonly currentBestStreak: number;
  readonly fastestVictoryTurns: number | null;
  readonly clearedDifficultyCount: number;
  readonly totalDifficultyCount: number;
  readonly difficulties: readonly DifficultySummaryItem[];
  readonly recentRuns: readonly RunChronicleEntry[];
}

export type MetaBackupExportResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: 'invalid_meta' | 'oversized' };

export type MetaBackupImportMode = 'replace' | 'merge';

export interface MetaBackupImportOptions {
  readonly mode?: MetaBackupImportMode;
  readonly content?: ContentPack;
  readonly knownSpeciesIds?: ReadonlySet<string>;
  readonly knownAffixIds?: ReadonlySet<string>;
  readonly knownRelicIds?: ReadonlySet<string>;
}

export type MetaBackupImportErrorReason =
  | 'oversized'
  | 'invalid_format'
  | 'unsupported_version'
  | 'checksum_mismatch'
  | 'invalid_payload'
  | 'invalid_meta';

export type MetaBackupImportResult =
  | {
      readonly ok: true;
      readonly mode: MetaBackupImportMode;
      readonly meta: MetaProgress;
    }
  | {
      readonly ok: false;
      readonly reason: MetaBackupImportErrorReason;
    };

export interface MetaBackupProgressSnapshot {
  readonly runsAttempted: number;
  readonly runsCompleted: number;
  readonly bestFloor: number;
  readonly boundSpeciesCount: number;
  readonly totalSpeciesCount: number;
  readonly clearedDifficultyCount: number;
}

export type MetaBackupDowngradeReason =
  | 'bound_species'
  | 'seen_species'
  | 'codex_affixes'
  | 'best_floor'
  | 'runs_completed'
  | 'runs_attempted'
  | 'cleared_difficulties'
  | 'unlocked_difficulties'
  | 'unlocked_relics'
  | 'unlocked_starters'
  | 'unlocked_rules';

export type MetaBackupInspectResult =
  | {
      readonly ok: true;
      readonly incoming: MetaBackupProgressSnapshot;
      readonly current: MetaBackupProgressSnapshot | null;
      readonly isDowngradeVsCurrent: boolean;
      readonly downgradeReasons?: readonly MetaBackupDowngradeReason[];
    }
  | {
      readonly ok: false;
      readonly reason: MetaBackupImportErrorReason;
    };

export interface ValidateMetaProgressOptions {
  readonly content?: ContentPack;
  readonly knownSpeciesIds?: ReadonlySet<string>;
  readonly knownAffixIds?: ReadonlySet<string>;
  readonly knownRelicIds?: ReadonlySet<string>;
  readonly allowSavePayloadWrapper?: boolean;
}

declare const VALIDATED_META_KNOWN_SETS_BRAND: unique symbol;

export interface ValidatedMetaKnownSets {
  readonly [VALIDATED_META_KNOWN_SETS_BRAND]: true;
  readonly pack: ContentPack;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
}

interface InternalValidatedMetaKnownSets {
  readonly pack: ContentPack;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
}

const VALIDATED_META_KNOWN_SETS_STORE = new WeakMap<
  ValidatedMetaKnownSets,
  InternalValidatedMetaKnownSets
>();

const READONLY_SET_VIEW_STORE = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
const SET_SIZE_GETTER = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get;
const MAX_CALLER_KNOWN_ID_SET_SIZE = 4096 as const;

function cloneKnownIdSetSnapshot(source: ReadonlySet<string>): ReadonlySet<string> {
  if (source === KNOWN_SPECIES_IDS || source === KNOWN_AFFIX_IDS || source === KNOWN_RELIC_IDS) {
    return source;
  }
  if (source === null || typeof source !== 'object') {
    throw new TypeError('known ID set must be a Set');
  }
  const existingViewBacking = READONLY_SET_VIEW_STORE.get(source);
  if (existingViewBacking !== undefined) {
    return existingViewBacking;
  }
  if (SET_SIZE_GETTER !== undefined) {
    const size = SET_SIZE_GETTER.call(source) as unknown;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size > MAX_CALLER_KNOWN_ID_SET_SIZE) {
      throw new RangeError('known ID set exceeds maximum supported size');
    }
  }
  const iter = Set.prototype.values.call(source);
  const cloned = new Set<string>();
  while (true) {
    const step = iter.next();
    if (step.done) {
      break;
    }
    if (typeof step.value === 'string') {
      cloned.add(step.value);
      if (cloned.size > MAX_CALLER_KNOWN_ID_SET_SIZE) {
        throw new RangeError('known ID set exceeds maximum supported size');
      }
    }
  }
  return cloned;
}

function createReadOnlySetView(backing: ReadonlySet<string>): ReadonlySet<string> {
  const view: ReadonlySet<string> = Object.freeze({
    get size() {
      return backing.size;
    },
    has(value: string) {
      return backing.has(value);
    },
    forEach(
      callbackfn: (value: string, value2: string, set: ReadonlySet<string>) => void,
      thisArg?: unknown,
    ) {
      backing.forEach((v) => callbackfn.call(thisArg, v, v, view));
    },
    entries() {
      return backing.entries();
    },
    keys() {
      return backing.keys();
    },
    values() {
      return backing.values();
    },
    [Symbol.iterator]() {
      return backing[Symbol.iterator]();
    },
  });
  READONLY_SET_VIEW_STORE.set(view, backing);
  return view;
}

const SAVE_SCHEMA_VERSION_SUPPORTED = 1 as const;
const META_SCHEMA_VERSION_SUPPORTED = 2 as const;

export const VALID_CODEX_KEYS: ReadonlySet<string> = new Set([
  'entries',
  'pactedSpeciesCount',
  'totalSpeciesCount',
  'globalBonusBp',
]);

export const VALID_CODEX_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'speciesId',
  'seenCount',
  'pactedCount',
  'discoveredAffixes',
]);

export const VALID_LAST_RUN_SUMMARY_KEYS: ReadonlySet<string> = new Set([
  'outcome',
  'floorReached',
  'maxFloors',
  'newlyPactedSpeciesIds',
  'battlesWon',
  'difficultyId',
  'deathCause',
  'relicsCollected',
  'codexBoundBefore',
]);

export const VALID_META_UNLOCK_NOTICE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'kind',
  'title',
  'detail',
  'speciesId',
  'relicId',
  'difficultyId',
]);

export const VALID_META_PROGRESS_KEYS: ReadonlySet<string> = new Set([
  'codex',
  'unlockedRelicIds',
  'bestFloor',
  'runsCompleted',
  'runsAttempted',
  'unlockedStarterIds',
  'unlockedStartingRelicIds',
  'unlockedDifficultyIds',
  'unlockedRuleIds',
  'selectedStarterIds',
  'selectedStartingRelicId',
  'selectedDifficultyId',
  'lastRunSummary',
  'lastRunUnlocks',
  'chronicle',
  'difficultyRecords',
]);

const VALID_META_SAVE_WRAPPER_KEYS: ReadonlySet<string> = new Set([
  ...VALID_META_PROGRESS_KEYS,
  'schemaVersion',
  'savedAt',
  'metaHash',
  'migratedFromVersion',
]);

export const KNOWN_SPECIES_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.species.map((sp) => sp.id),
);
export const KNOWN_RELIC_IDS: ReadonlySet<string> = new Set(CONTENT_PACK.relics.map((r) => r.id));
export const KNOWN_AFFIX_IDS: ReadonlySet<string> = new Set(CONTENT_PACK.affixes.map((a) => a.id));

export const META_HASH_HEX_REGEX = /^[0-9a-f]{16}$/;
const BACKUP_PREFIX_REGEX = /^NC(\d+)$/;

const TRANSFER_CODE_IGNORABLE_CHAR_REGEX = /[\s\u200B-\u200D\uFEFF\u2060\u00AD]/;
const TRANSFER_CODE_IGNORABLE_GLOBAL_REGEX = /[\s\u200B-\u200D\uFEFF\u2060\u00AD]+/g;
const TRANSFER_CODE_FENCE_INFO_REGEX =
  /^[ \t\u200B-\u200D\uFEFF\u2060\u00AD]*([A-Za-z0-9_+-]{1,16})[ \t\u200B-\u200D\uFEFF\u2060\u00AD]*\r?\n/;
const TRANSFER_CODE_WRAPPER_PAIRS: ReadonlyMap<string, string> = new Map<string, string>([
  ['`', '`'],
  ['"', '"'],
  ["'", "'"],
  ['\u201c', '\u201d'],
  ['\u2018', '\u2019'],
  ['\u300c', '\u300d'],
  ['\u300e', '\u300f'],
  ['\u3010', '\u3011'],
  ['<', '>'],
]);

function trimTransferCodeEdges(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && TRANSFER_CODE_IGNORABLE_CHAR_REGEX.test(value[start]!)) {
    start += 1;
  }
  while (end > start && TRANSFER_CODE_IGNORABLE_CHAR_REGEX.test(value[end - 1]!)) {
    end -= 1;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/**
 * Pure, deterministic normalizer for portable transfer codes (`NC1-...` backup codes and
 * `NCR1-...` replay codes) copied through chat apps, Markdown fences, smart quotes, or notes.
 *
 * Callers MUST enforce hard DoS length limits BEFORE calling this helper.
 */
export function normalizeTransferCodeInput(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    return '';
  }

  let current = trimTransferCodeEdges(raw);
  if (current.length === 0) {
    return '';
  }

  for (let layer = 0; layer < 2 && current.length >= 2; layer += 1) {
    if (current.length >= 6 && current.startsWith('```') && current.endsWith('```')) {
      let inner = current.slice(3, -3);
      const infoMatch = TRANSFER_CODE_FENCE_INFO_REGEX.exec(inner);
      if (infoMatch !== null) {
        const tag = infoMatch[1]!;
        if (!tag.toUpperCase().startsWith('NC')) {
          inner = inner.slice(infoMatch[0].length);
        }
      }
      current = trimTransferCodeEdges(inner);
      continue;
    }

    const expectedClose = TRANSFER_CODE_WRAPPER_PAIRS.get(current[0]!);
    if (expectedClose !== undefined && current[current.length - 1] === expectedClose) {
      current = trimTransferCodeEdges(current.slice(1, -1));
      continue;
    }

    break;
  }

  if (current.length === 0) {
    return '';
  }

  return current.replace(TRANSFER_CODE_IGNORABLE_GLOBAL_REGEX, '');
}

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_DECODE_TABLE: Readonly<Int16Array> = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

// ---------------------------------------------------------------------------
// Chronicle Summary View
// ---------------------------------------------------------------------------

export function summarizeMetaChronicle(
  meta: MetaProgress | null | undefined,
  content?: ContentPack,
): MetaChronicleSummary {
  const safeMeta = isPlainRecord(meta) ? (meta as unknown as MetaProgress) : null;
  let unlockedDifficultySet: ReadonlySet<string>;
  try {
    const resolved = tryResolveEffectiveKnownSets({ content });
    if (resolved === null) {
      unlockedDifficultySet = new Set<string>(['standard']);
    } else {
      const evaluated = evaluateMetaProgress(safeMeta, resolved.pack);
      unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
    }
  } catch {
    unlockedDifficultySet = new Set<string>(['standard']);
  }

  const totalRuns = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(safeMeta?.runsAttempted));
  const totalVictories = Math.min(totalRuns, safeNonNegInt(safeMeta?.runsCompleted));
  const winRateBp =
    totalRuns > 0 ? Math.min(10000, Math.floor((totalVictories * 10000) / totalRuns)) : 0;
  const bestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(safeMeta?.bestFloor));

  const rawRecords =
    safeMeta?.difficultyRecords !== undefined && isPlainRecord(safeMeta.difficultyRecords)
      ? safeMeta.difficultyRecords
      : null;

  let bestWinStreak = 0;
  let currentBestStreak = 0;
  let fastestVictoryTurns: number | null = null;
  let clearedDifficultyCount = 0;
  const difficulties: DifficultySummaryItem[] = [];

  for (const diff of DIFFICULTY_IDS) {
    const unlocked = unlockedDifficultySet.has(diff);
    const candidate =
      rawRecords !== null && unlocked && Object.prototype.hasOwnProperty.call(rawRecords, diff)
        ? rawRecords[diff]
        : undefined;
    const rec = isValidDifficultyClearRecord(candidate) ? candidate : undefined;
    const runs = rec?.runs ?? 0;
    const victories = rec?.victories ?? 0;
    const diffWinRateBp =
      runs > 0 ? Math.min(10000, Math.floor((victories * 10000) / runs)) : 0;
    const currentStreak = rec?.currentStreak ?? 0;
    const bestStreak = rec?.bestStreak ?? 0;
    const diffBestFloor = rec !== undefined ? rec.bestFloor : 0;
    const diffFastest =
      rec !== undefined && rec.victories > 0 && rec.fastestVictoryTurns !== undefined
        ? rec.fastestVictoryTurns
        : null;
    const cleared = victories > 0;
    if (cleared) {
      clearedDifficultyCount += 1;
    }
    if (bestStreak > bestWinStreak) {
      bestWinStreak = bestStreak;
    }
    if (currentStreak > currentBestStreak) {
      currentBestStreak = currentStreak;
    }
    if (diffFastest !== null && (fastestVictoryTurns === null || diffFastest < fastestVictoryTurns)) {
      fastestVictoryTurns = diffFastest;
    }
    difficulties.push({
      difficulty: diff,
      unlocked,
      cleared,
      runs,
      victories,
      winRateBp: diffWinRateBp,
      currentStreak,
      bestStreak,
      bestFloor: diffBestFloor,
      fastestVictoryTurns: diffFastest,
    });
  }

  const recentRuns: RunChronicleEntry[] = [];
  if (Array.isArray(safeMeta?.chronicle)) {
    for (
      let i = 0;
      i < safeMeta.chronicle.length && recentRuns.length < MAX_CHRONICLE_ENTRIES;
      i += 1
    ) {
      const entry = safeMeta.chronicle[i];
      if (isValidChronicleEntry(entry) && unlockedDifficultySet.has(entry.difficulty)) {
        recentRuns.push(cloneChronicleEntry(entry));
      }
    }
  }

  return {
    totalRuns,
    totalVictories,
    winRateBp,
    bestFloor,
    bestWinStreak,
    currentBestStreak,
    fastestVictoryTurns,
    clearedDifficultyCount,
    totalDifficultyCount: DIFFICULTY_IDS.length,
    difficulties,
    recentRuns,
  };
}

// ---------------------------------------------------------------------------
// Single-Source Strict Meta & Codex Validators (Shared by Backup + Storage)
// ---------------------------------------------------------------------------

const VALID_CLAN_SET_FOR_META: ReadonlySet<string> = new Set(['corrode', 'seal', 'echo', 'ember']);
const VALID_ELEMENT_SET_FOR_META: ReadonlySet<string> = new Set([
  'wood',
  'fire',
  'earth',
  'metal',
  'water',
]);

const MAX_PACK_TOP_SECTION_LEN = 4096 as const;
const MAX_PACK_NESTED_ARRAY_LEN = 64 as const;

function isDenseArrayForPack(
  value: unknown,
  maxLen: number = MAX_PACK_TOP_SECTION_LEN,
): value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > maxLen) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      return false;
    }
  }
  return true;
}

function isValidTriggeredEffectForPack(raw: unknown): boolean {
  if (
    !isPlainRecord(raw) ||
    typeof raw['hook'] !== 'string' ||
    (raw['triggerStatusId'] !== undefined && typeof raw['triggerStatusId'] !== 'string') ||
    !isPlainRecord(raw['op']) ||
    typeof raw['op']['op'] !== 'string'
  ) {
    return false;
  }
  const op = raw['op'];
  if (op['op'] === 'apply_status') {
    if (
      typeof op['statusId'] !== 'string' ||
      typeof op['stacks'] !== 'number' ||
      !Number.isFinite(op['stacks']) ||
      typeof op['target'] !== 'string'
    ) {
      return false;
    }
  } else if (op['op'] === 'modify_pact_bp') {
    if (typeof op['value'] !== 'number' || !Number.isFinite(op['value'])) {
      return false;
    }
  }
  return true;
}

export function isValidCustomContentPackStructure(pack: unknown): pack is ContentPack {
  if (!isPlainRecord(pack)) {
    return false;
  }
  const rawSpecies = pack['species'];
  const rawSkills = pack['skills'];
  const rawRelics = pack['relics'];
  const rawAffixes = pack['affixes'];
  const rawEncounters = pack['encounters'];
  if (
    !isDenseArrayForPack(rawSpecies) ||
    rawSpecies.length === 0 ||
    !isDenseArrayForPack(rawSkills) ||
    !isDenseArrayForPack(rawRelics) ||
    !isDenseArrayForPack(rawAffixes) ||
    !isDenseArrayForPack(rawEncounters)
  ) {
    return false;
  }
  for (const sp of rawSpecies) {
    if (!isPlainRecord(sp) || typeof sp['id'] !== 'string') {
      return false;
    }
    const baseStats = sp['baseStats'];
    if (
      typeof sp['clan'] !== 'string' ||
      !VALID_CLAN_SET_FOR_META.has(sp['clan']) ||
      !isPlainRecord(baseStats) ||
      typeof baseStats['maxHp'] !== 'number' ||
      !Number.isFinite(baseStats['maxHp']) ||
      typeof baseStats['atk'] !== 'number' ||
      !Number.isFinite(baseStats['atk']) ||
      typeof baseStats['def'] !== 'number' ||
      !Number.isFinite(baseStats['def']) ||
      typeof baseStats['spd'] !== 'number' ||
      !Number.isFinite(baseStats['spd']) ||
      (sp['basePactBp'] !== undefined &&
        (typeof sp['basePactBp'] !== 'number' || !Number.isFinite(sp['basePactBp']))) ||
      !isDenseArrayForPack(sp['skillIds'], MAX_PACK_NESTED_ARRAY_LEN)
    ) {
      return false;
    }
    if (sp['bondCondition'] !== undefined) {
      const bc = sp['bondCondition'];
      if (
        !isPlainRecord(bc) ||
        typeof bc['kind'] !== 'string' ||
        (bc['value'] !== undefined && (typeof bc['value'] !== 'number' || !Number.isFinite(bc['value'])))
      ) {
        return false;
      }
    }
    for (const skillId of sp['skillIds']) {
      if (typeof skillId !== 'string') {
        return false;
      }
    }
  }
  for (const skill of rawSkills) {
    if (!isPlainRecord(skill) || typeof skill['id'] !== 'string') {
      return false;
    }
    const cost = skill['cost'];
    if (
      typeof skill['element'] !== 'string' ||
      !VALID_ELEMENT_SET_FOR_META.has(skill['element']) ||
      typeof skill['trigger'] !== 'string' ||
      !isPlainRecord(cost) ||
      typeof cost['type'] !== 'string' ||
      typeof cost['amount'] !== 'number' ||
      !Number.isFinite(cost['amount']) ||
      (skill['statusStacks'] !== undefined &&
        (typeof skill['statusStacks'] !== 'number' || !Number.isFinite(skill['statusStacks']))) ||
      (skill['statusId'] !== undefined && typeof skill['statusId'] !== 'string')
    ) {
      return false;
    }
    if (skill['effects'] !== undefined) {
      if (!isDenseArrayForPack(skill['effects'], MAX_PACK_NESTED_ARRAY_LEN)) {
        return false;
      }
      for (const eff of skill['effects']) {
        if (!isPlainRecord(eff) || typeof eff['kind'] !== 'string') {
          return false;
        }
        if (eff['kind'] === 'apply_status') {
          if (
            typeof eff['statusId'] !== 'string' ||
            typeof eff['stacks'] !== 'number' ||
            !Number.isFinite(eff['stacks']) ||
            typeof eff['target'] !== 'string'
          ) {
            return false;
          }
        } else if (eff['kind'] === 'damage') {
          if (
            (eff['power'] !== undefined &&
              (typeof eff['power'] !== 'number' || !Number.isFinite(eff['power']))) ||
            (eff['echoRatioBp'] !== undefined &&
              (typeof eff['echoRatioBp'] !== 'number' || !Number.isFinite(eff['echoRatioBp'])))
          ) {
            return false;
          }
        }
      }
    }
  }
  for (const relic of rawRelics) {
    if (
      !isPlainRecord(relic) ||
      typeof relic['id'] !== 'string' ||
      !isDenseArrayForPack(relic['effects'], MAX_PACK_NESTED_ARRAY_LEN) ||
      !isDenseArrayForPack(relic['synergyTags'], MAX_PACK_NESTED_ARRAY_LEN)
    ) {
      return false;
    }
    for (const eff of relic['effects']) {
      if (!isValidTriggeredEffectForPack(eff)) {
        return false;
      }
    }
    for (const tag of relic['synergyTags']) {
      if (typeof tag !== 'string') {
        return false;
      }
    }
    if (relic['downside'] !== undefined && !isValidTriggeredEffectForPack(relic['downside'])) {
      return false;
    }
    if (relic['dungeonMod'] !== undefined) {
      const dm = relic['dungeonMod'];
      if (
        !isPlainRecord(dm) ||
        (dm['visionRadiusDelta'] !== undefined &&
          (typeof dm['visionRadiusDelta'] !== 'number' ||
            !Number.isFinite(dm['visionRadiusDelta']))) ||
        (dm['extraShrines'] !== undefined &&
          (typeof dm['extraShrines'] !== 'number' || !Number.isFinite(dm['extraShrines']))) ||
        (dm['floorHostilityDelta'] !== undefined &&
          (typeof dm['floorHostilityDelta'] !== 'number' ||
            !Number.isFinite(dm['floorHostilityDelta']))) ||
        (dm['revealStairsOnEnter'] !== undefined && typeof dm['revealStairsOnEnter'] !== 'boolean')
      ) {
        return false;
      }
    }
  }
  for (const affix of rawAffixes) {
    if (!isPlainRecord(affix) || typeof affix['id'] !== 'string') {
      return false;
    }
    if (affix['effects'] !== undefined) {
      if (!isDenseArrayForPack(affix['effects'], MAX_PACK_NESTED_ARRAY_LEN)) {
        return false;
      }
      for (const eff of affix['effects']) {
        if (!isValidTriggeredEffectForPack(eff)) {
          return false;
        }
      }
    }
    if (affix['downside'] !== undefined && !isValidTriggeredEffectForPack(affix['downside'])) {
      return false;
    }
    if (affix['statMod'] !== undefined) {
      const sm = affix['statMod'];
      if (
        !isPlainRecord(sm) ||
        (sm['maxHpBp'] !== undefined &&
          (typeof sm['maxHpBp'] !== 'number' || !Number.isFinite(sm['maxHpBp']))) ||
        (sm['atkBp'] !== undefined &&
          (typeof sm['atkBp'] !== 'number' || !Number.isFinite(sm['atkBp']))) ||
        (sm['defBp'] !== undefined &&
          (typeof sm['defBp'] !== 'number' || !Number.isFinite(sm['defBp']))) ||
        (sm['hpFlat'] !== undefined &&
          (typeof sm['hpFlat'] !== 'number' || !Number.isFinite(sm['hpFlat']))) ||
        (sm['atkFlat'] !== undefined &&
          (typeof sm['atkFlat'] !== 'number' || !Number.isFinite(sm['atkFlat']))) ||
        (sm['defFlat'] !== undefined &&
          (typeof sm['defFlat'] !== 'number' || !Number.isFinite(sm['defFlat']))) ||
        (sm['spdFlat'] !== undefined &&
          (typeof sm['spdFlat'] !== 'number' || !Number.isFinite(sm['spdFlat']))) ||
        (sm['pactBonusBp'] !== undefined &&
          (typeof sm['pactBonusBp'] !== 'number' || !Number.isFinite(sm['pactBonusBp'])))
      ) {
        return false;
      }
    }
  }
  for (const enc of rawEncounters) {
    if (
      !isPlainRecord(enc) ||
      typeof enc['speciesId'] !== 'string' ||
      typeof enc['floorMin'] !== 'number' ||
      !Number.isFinite(enc['floorMin']) ||
      typeof enc['floorMax'] !== 'number' ||
      !Number.isFinite(enc['floorMax']) ||
      typeof enc['weight'] !== 'number' ||
      !Number.isFinite(enc['weight']) ||
      typeof enc['tier'] !== 'string' ||
      (enc['encounterId'] !== undefined && typeof enc['encounterId'] !== 'string') ||
      (enc['partnerSpeciesId'] !== undefined && typeof enc['partnerSpeciesId'] !== 'string') ||
      (enc['allowEvade'] !== undefined && typeof enc['allowEvade'] !== 'boolean')
    ) {
      return false;
    }
    if (enc['enemySlots'] !== undefined) {
      if (!isDenseArrayForPack(enc['enemySlots'], MAX_PACK_NESTED_ARRAY_LEN)) {
        return false;
      }
      for (const slot of enc['enemySlots']) {
        if (
          !isPlainRecord(slot) ||
          typeof slot['speciesId'] !== 'string' ||
          typeof slot['row'] !== 'string' ||
          (slot['levelScaleBp'] !== undefined &&
            (typeof slot['levelScaleBp'] !== 'number' || !Number.isFinite(slot['levelScaleBp']))) ||
          (slot['extraShield'] !== undefined &&
            (typeof slot['extraShield'] !== 'number' || !Number.isFinite(slot['extraShield'])))
        ) {
          return false;
        }
      }
    }
  }
  if (pack['difficulties'] !== undefined) {
    if (!isDenseArrayForPack(pack['difficulties'])) {
      return false;
    }
    for (const diff of pack['difficulties']) {
      if (!isPlainRecord(diff) || typeof diff['id'] !== 'string') {
        return false;
      }
    }
  }
  if (pack['unlockRules'] !== undefined) {
    if (!isDenseArrayForPack(pack['unlockRules'])) {
      return false;
    }
    for (const rule of pack['unlockRules']) {
      if (
        !isPlainRecord(rule) ||
        typeof rule['id'] !== 'string' ||
        !isPlainRecord(rule['reward']) ||
        typeof rule['reward']['kind'] !== 'string' ||
        !isPlainRecord(rule['condition']) ||
        typeof rule['condition']['kind'] !== 'string'
      ) {
        return false;
      }
      const kind = rule['condition']['kind'];
      if (
        (kind === 'clan_bound_count' || kind === 'clan_complete') &&
        (typeof rule['condition']['clan'] !== 'string' ||
          !VALID_CLAN_SET_FOR_META.has(rule['condition']['clan']))
      ) {
        return false;
      }
    }
  }
  if (pack['defaultStarterSpeciesIds'] !== undefined) {
    if (!isDenseArrayForPack(pack['defaultStarterSpeciesIds'], MAX_PACK_NESTED_ARRAY_LEN)) {
      return false;
    }
    for (const starterId of pack['defaultStarterSpeciesIds']) {
      if (typeof starterId !== 'string') {
        return false;
      }
    }
  }
  return true;
}

export function resolveValidatedMetaKnownSets(
  options?: ValidateMetaProgressOptions,
): ValidatedMetaKnownSets | null {
  try {
    if (options?.content !== undefined && options.content !== CONTENT_PACK) {
      if (!isValidCustomContentPackStructure(options.content)) {
        return null;
      }
    }
    const resolved = resolveEffectiveKnownSets(options);
    const knownSpeciesIds =
      resolved.knownSpeciesIds !== undefined
        ? cloneKnownIdSetSnapshot(resolved.knownSpeciesIds)
        : undefined;
    const knownAffixIds = cloneKnownIdSetSnapshot(resolved.knownAffixIds);
    const knownRelicIds = cloneKnownIdSetSnapshot(resolved.knownRelicIds);

    const internal: InternalValidatedMetaKnownSets = {
      pack: resolved.pack,
      knownSpeciesIds,
      knownAffixIds,
      knownRelicIds,
    };
    const token = Object.freeze({
      pack: internal.pack,
      knownSpeciesIds:
        internal.knownSpeciesIds !== undefined
          ? createReadOnlySetView(internal.knownSpeciesIds)
          : undefined,
      knownAffixIds: createReadOnlySetView(internal.knownAffixIds),
      knownRelicIds: createReadOnlySetView(internal.knownRelicIds),
    }) as ValidatedMetaKnownSets;
    VALIDATED_META_KNOWN_SETS_STORE.set(token, internal);
    return token;
  } catch {
    return null;
  }
}

function readValidatedMetaKnownSets(value: unknown): InternalValidatedMetaKnownSets | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  return VALIDATED_META_KNOWN_SETS_STORE.get(value as ValidatedMetaKnownSets) ?? null;
}

export function isValidatedMetaKnownSets(value: unknown): value is ValidatedMetaKnownSets {
  return readValidatedMetaKnownSets(value) !== null;
}

function tryResolveEffectiveKnownSets(options?: ValidateMetaProgressOptions): ValidatedMetaKnownSets | null {
  return resolveValidatedMetaKnownSets(options);
}

export function resolveEffectiveKnownSets(options?: ValidateMetaProgressOptions): {
  readonly pack: ContentPack;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
} {
  const pack = options?.content ?? CONTENT_PACK;
  const hasCustomContent = options?.content !== undefined && options.content !== CONTENT_PACK;
  const knownSpeciesIds: ReadonlySet<string> | undefined =
    options?.knownSpeciesIds !== undefined
      ? options.knownSpeciesIds
      : hasCustomContent
        ? (() => {
            const set = new Set<string>();
            for (const s of pack.species) {
              if (isValidNonEmptyId(s.id)) {
                set.add(s.id);
              }
            }
            return set;
          })()
        : undefined;
  const knownAffixIds: ReadonlySet<string> =
    options?.knownAffixIds !== undefined
      ? options.knownAffixIds
      : hasCustomContent
        ? (() => {
            const set = new Set<string>();
            for (const a of pack.affixes) {
              if (isValidNonEmptyId(a.id)) {
                set.add(a.id);
              }
            }
            return set;
          })()
        : KNOWN_AFFIX_IDS;
  const knownRelicIds: ReadonlySet<string> =
    options?.knownRelicIds !== undefined
      ? options.knownRelicIds
      : hasCustomContent
        ? (() => {
            const set = new Set<string>();
            for (const r of pack.relics) {
              const trimmed = r.id.trim();
              if (trimmed.length > 0 && !isUnsafeKey(trimmed)) {
                set.add(trimmed);
              }
            }
            return set;
          })()
        : KNOWN_RELIC_IDS;
  return { pack, knownSpeciesIds, knownAffixIds, knownRelicIds };
}

export function isValidCodexSnapshot(
  value: unknown,
  knownSpeciesIds?: ReadonlySet<string>,
  knownAffixIds?: ReadonlySet<string>,
  extraAllowedSpeciesIds?: ReadonlySet<string>,
  extraSeenOnlySpeciesIds?: ReadonlySet<string>,
): value is CodexSnapshot {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_CODEX_KEYS)) {
    return false;
  }
  const entries = value['entries'];
  if (!isPlainRecord(entries)) {
    return false;
  }
  const pactedSpeciesCount = value['pactedSpeciesCount'];
  const totalSpeciesCount = value['totalSpeciesCount'];
  const globalBonusBp = value['globalBonusBp'];
  const minAllowedTotal =
    knownSpeciesIds !== undefined
      ? Math.max(1, Math.min(MIN_VALID_CODEX_TOTAL_SPECIES, knownSpeciesIds.size))
      : MIN_VALID_CODEX_TOTAL_SPECIES;
  if (
    !isNonNegSafeInt(pactedSpeciesCount) ||
    !isPositiveSafeInt(totalSpeciesCount) ||
    totalSpeciesCount < minAllowedTotal ||
    pactedSpeciesCount > totalSpeciesCount ||
    !isNonNegSafeInt(globalBonusBp) ||
    globalBonusBp > 1000
  ) {
    return false;
  }

  const entryKeys = Object.keys(entries);
  if (entryKeys.length > MAX_CODEX_ENTRIES) {
    return false;
  }

  const effectiveKnown = knownSpeciesIds ?? KNOWN_SPECIES_IDS;
  const effectiveKnownAffixes = knownAffixIds ?? KNOWN_AFFIX_IDS;
  let countedPacted = 0;
  let knownPactedCount = 0;
  let unknownEntryCount = 0;

  for (let i = 0; i < entryKeys.length; i += 1) {
    const key = entryKeys[i]!;
    if (!isValidNonEmptyId(key)) {
      return false;
    }
    const entry = Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
    if (!isPlainRecord(entry) || !hasOnlyAllowedKeys(entry, VALID_CODEX_ENTRY_KEYS)) {
      return false;
    }
    if (
      entry['speciesId'] !== key ||
      !isBoundedNonNegInt(entry['seenCount']) ||
      !isBoundedNonNegInt(entry['pactedCount']) ||
      entry['pactedCount'] > entry['seenCount'] ||
      !isValidSafeIdArray(entry['discoveredAffixes'], true) ||
      !entry['discoveredAffixes'].every((affixId) => effectiveKnownAffixes.has(affixId))
    ) {
      return false;
    }
    const isBaseKnown = effectiveKnown.has(key);
    const isExtraAllowed =
      extraAllowedSpeciesIds !== undefined && extraAllowedSpeciesIds.has(key);
    const isExtraSeenOnly =
      extraSeenOnlySpeciesIds !== undefined &&
      extraSeenOnlySpeciesIds.has(key) &&
      entry['pactedCount'] === 0;
    if (!isBaseKnown && !isExtraAllowed && !isExtraSeenOnly) {
      unknownEntryCount += 1;
    }
    if (entry['pactedCount'] > 0) {
      countedPacted += 1;
      if (isBaseKnown) {
        knownPactedCount += 1;
      }
    }
  }

  if (unknownEntryCount > 0) {
    if (knownSpeciesIds !== undefined) {
      return false;
    }
    // Only permit forward-compatible expanded-roster entries when the full base roster is already
    // pacted (so unknown species can never inject unearned globalBonusBp stat bonuses).
    if (
      totalSpeciesCount <= KNOWN_SPECIES_IDS.size ||
      unknownEntryCount > totalSpeciesCount - KNOWN_SPECIES_IDS.size ||
      knownPactedCount < KNOWN_SPECIES_IDS.size
    ) {
      return false;
    }
  }
  if (pactedSpeciesCount !== countedPacted) {
    return false;
  }
  const expectedBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((countedPacted * 1000) / totalSpeciesCount))
      : 0;
  return globalBonusBp === expectedBonusBp;
}

export function isValidHubLastRunSummary(value: unknown): value is HubLastRunSummary {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_LAST_RUN_SUMMARY_KEYS)) {
    return false;
  }
  const outcome = value['outcome'];
  const floorReached = value['floorReached'];
  const maxFloors = value['maxFloors'];
  const newlyPactedSpeciesIds = value['newlyPactedSpeciesIds'];
  const battlesWon = value['battlesWon'];
  const difficultyId = value['difficultyId'];
  const deathCause = value['deathCause'];
  const relicsCollected = value['relicsCollected'];
  const codexBoundBefore = value['codexBoundBefore'];
  return (
    (outcome === 'victory' || outcome === 'gameover') &&
    isBoundedPositiveInt(floorReached, MAX_BEST_FLOOR) &&
    isBoundedPositiveInt(maxFloors, MAX_BEST_FLOOR) &&
    floorReached <= maxFloors &&
    isValidSafeIdArray(newlyPactedSpeciesIds, true) &&
    isBoundedNonNegInt(battlesWon) &&
    isValidNonEmptyId(difficultyId) &&
    (deathCause === null || isValidBoundedId(deathCause, MAX_DEATH_CAUSE_LEN)) &&
    (relicsCollected === undefined || isBoundedNonNegInt(relicsCollected, MAX_RELICS)) &&
    (codexBoundBefore === undefined || isBoundedNonNegInt(codexBoundBefore, MAX_CODEX_ENTRIES))
  );
}

export function isConsistentHubLastRunSummary(
  summary: HubLastRunSummary,
  codex: CodexSnapshot,
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet: ReadonlySet<string>,
): boolean {
  if (runsAttempted < 1) {
    return false;
  }
  if (summary.outcome === 'victory' && (runsCompleted < 1 || summary.deathCause !== null)) {
    return false;
  }
  if (summary.floorReached > bestFloor) {
    return false;
  }
  if (!authDifficultySet.has(summary.difficultyId)) {
    return false;
  }
  const entries = codex?.entries;
  if (!isPlainRecord(entries)) {
    return false;
  }
  for (let i = 0; i < summary.newlyPactedSpeciesIds.length; i += 1) {
    const speciesId = summary.newlyPactedSpeciesIds[i]!;
    const entry = Object.prototype.hasOwnProperty.call(entries, speciesId)
      ? entries[speciesId]
      : undefined;
    if (entry === undefined || !isPlainRecord(entry) || safeNonNegInt(entry['pactedCount']) < 1) {
      return false;
    }
  }
  if (
    summary.codexBoundBefore !== undefined &&
    summary.codexBoundBefore >
      Math.max(0, safeNonNegInt(codex.pactedSpeciesCount) - summary.newlyPactedSpeciesIds.length)
  ) {
    return false;
  }
  return true;
}

export function isValidMetaUnlockNotice(value: unknown): value is MetaUnlockNotice {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_META_UNLOCK_NOTICE_KEYS)) {
    return false;
  }
  const id = value['id'];
  const kind = value['kind'];
  const title = value['title'];
  const detail = value['detail'];
  const speciesId = value['speciesId'];
  const relicId = value['relicId'];
  const difficultyId = value['difficultyId'];

  if (
    !isValidNonEmptyId(id) ||
    (kind !== 'starter_species' && kind !== 'starting_relic' && kind !== 'difficulty') ||
    typeof title !== 'string' ||
    title.length === 0 ||
    title.length > MAX_NOTICE_TITLE_LEN ||
    typeof detail !== 'string' ||
    detail.length === 0 ||
    detail.length > MAX_NOTICE_DETAIL_LEN
  ) {
    return false;
  }
  if (kind === 'starter_species') {
    return isValidNonEmptyId(speciesId) && relicId === undefined && difficultyId === undefined;
  }
  if (kind === 'starting_relic') {
    return isValidNonEmptyId(relicId) && speciesId === undefined && difficultyId === undefined;
  }
  return isValidNonEmptyId(difficultyId) && speciesId === undefined && relicId === undefined;
}

export function isValidMetaUnlockNotices(value: unknown): value is readonly MetaUnlockNotice[] {
  if (!Array.isArray(value) || value.length > MAX_META_UNLOCK_NOTICES) {
    return false;
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      return false;
    }
    const item = value[i];
    if (!isValidMetaUnlockNotice(item) || seenIds.has(item.id)) {
      return false;
    }
    seenIds.add(item.id);
  }
  return true;
}

export function isConsistentMetaUnlockNotice(
  notice: MetaUnlockNotice,
  authRuleById: ReadonlyMap<string, UnlockRuleDef>,
  authStarterSet: ReadonlySet<string>,
  authRelicSet: ReadonlySet<string>,
  authDifficultySet: ReadonlySet<string>,
): boolean {
  const matchedRule = authRuleById.get(notice.id);
  if (matchedRule === undefined || matchedRule.reward.kind !== notice.kind) {
    return false;
  }
  if (notice.kind === 'starter_species' && matchedRule.reward.kind === 'starter_species') {
    return (
      notice.speciesId === matchedRule.reward.speciesId && authStarterSet.has(notice.speciesId)
    );
  }
  if (notice.kind === 'starting_relic' && matchedRule.reward.kind === 'starting_relic') {
    return notice.relicId === matchedRule.reward.relicId && authRelicSet.has(notice.relicId);
  }
  if (notice.kind === 'difficulty' && matchedRule.reward.kind === 'difficulty') {
    return (
      notice.difficultyId === matchedRule.reward.difficultyId &&
      authDifficultySet.has(notice.difficultyId)
    );
  }
  return false;
}

export function isValidMetaProgress(
  value: unknown,
  options?: ValidateMetaProgressOptions,
): value is MetaProgress {
  const resolvedKnown = tryResolveEffectiveKnownSets(options);
  if (resolvedKnown === null) {
    return false;
  }
  return isValidMetaProgressWithValidatedSets(
    value,
    resolvedKnown,
    options?.allowSavePayloadWrapper === true,
  );
}

export function isValidMetaProgressWithValidatedSets(
  value: unknown,
  validatedKnown: ValidatedMetaKnownSets,
  allowSavePayloadWrapper = false,
): value is MetaProgress {
  const internalKnown = readValidatedMetaKnownSets(validatedKnown);
  if (internalKnown === null) {
    return false;
  }
  if (!isPlainRecord(value) || containsUnsafeOwnKey(value)) {
    return false;
  }
  const allowedKeys = allowSavePayloadWrapper
    ? VALID_META_SAVE_WRAPPER_KEYS
    : VALID_META_PROGRESS_KEYS;
  if (!hasOnlyAllowedKeys(value, allowedKeys)) {
    return false;
  }
  if (allowSavePayloadWrapper) {
    const schemaVersion = value['schemaVersion'];
    const savedAt = value['savedAt'];
    const metaHash = value['metaHash'];
    const migratedFromVersion = value['migratedFromVersion'];
    if (
      (schemaVersion !== undefined &&
        schemaVersion !== SAVE_SCHEMA_VERSION_SUPPORTED &&
        schemaVersion !== META_SCHEMA_VERSION_SUPPORTED) ||
      (savedAt !== undefined && !isNonNegSafeInt(savedAt)) ||
      (metaHash !== undefined &&
        (typeof metaHash !== 'string' || !META_HASH_HEX_REGEX.test(metaHash))) ||
      (migratedFromVersion !== undefined && migratedFromVersion !== SAVE_SCHEMA_VERSION_SUPPORTED)
    ) {
      return false;
    }
  }

  const { pack, knownSpeciesIds, knownAffixIds, knownRelicIds } = internalKnown;
  const codex = value['codex'];
  const unlockedRelicIds = value['unlockedRelicIds'];
  const bestFloor = value['bestFloor'];
  const runsCompleted = value['runsCompleted'];
  const runsAttempted = value['runsAttempted'];

  if (
    !isValidCodexSnapshot(codex, knownSpeciesIds, knownAffixIds) ||
    !isValidSafeIdArray(unlockedRelicIds, true) ||
    !unlockedRelicIds.every((id) => knownRelicIds.has(id)) ||
    !isBoundedNonNegInt(bestFloor, MAX_BEST_FLOOR) ||
    !isBoundedNonNegInt(runsCompleted) ||
    !isBoundedNonNegInt(runsAttempted) ||
    runsCompleted > runsAttempted
  ) {
    return false;
  }

  const baseMeta: MetaProgress = {
    codex,
    unlockedRelicIds: [...unlockedRelicIds].sort(compareCodeUnits),
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  let authoritative: ReturnType<typeof evaluateMetaProgress>;
  try {
    authoritative = evaluateMetaProgress(baseMeta, pack);
  } catch {
    return false;
  }
  const authStarterSet = new Set(authoritative.unlockedStarterIds);
  const authRelicSet = new Set(authoritative.unlockedStartingRelicIds);
  const authDifficultySet = new Set(authoritative.unlockedDifficultyIds);
  const authRuleSet = new Set(authoritative.unlockedRuleIds);
  const authRuleById = buildUnlockedRuleMap(authoritative);

  const unlockedStarterIds = value['unlockedStarterIds'];
  if (unlockedStarterIds !== undefined) {
    if (
      !isValidSafeIdArray(unlockedStarterIds, true) ||
      unlockedStarterIds.some((id) => !authStarterSet.has(id))
    ) {
      return false;
    }
  }
  const unlockedStartingRelicIds = value['unlockedStartingRelicIds'];
  if (unlockedStartingRelicIds !== undefined) {
    if (
      !isValidSafeIdArray(unlockedStartingRelicIds, true) ||
      unlockedStartingRelicIds.some((id) => !authRelicSet.has(id))
    ) {
      return false;
    }
  }
  const unlockedDifficultyIds = value['unlockedDifficultyIds'];
  if (unlockedDifficultyIds !== undefined) {
    if (
      !isValidSafeIdArray(unlockedDifficultyIds, true) ||
      unlockedDifficultyIds.some((id) => !authDifficultySet.has(id))
    ) {
      return false;
    }
  }
  const unlockedRuleIds = value['unlockedRuleIds'];
  if (unlockedRuleIds !== undefined) {
    if (
      !isValidSafeIdArray(unlockedRuleIds, true) ||
      unlockedRuleIds.some((id) => !authRuleSet.has(id))
    ) {
      return false;
    }
  }

  const selectedStarterIds = value['selectedStarterIds'];
  if (selectedStarterIds !== undefined) {
    if (
      !isValidSafeIdArray(selectedStarterIds, true) ||
      selectedStarterIds.length < 1 ||
      selectedStarterIds.length > 3 ||
      selectedStarterIds.some((id) => !authStarterSet.has(id))
    ) {
      return false;
    }
  }
  const selectedStartingRelicId = value['selectedStartingRelicId'];
  if (selectedStartingRelicId !== undefined && selectedStartingRelicId !== null) {
    if (!isValidNonEmptyId(selectedStartingRelicId) || !authRelicSet.has(selectedStartingRelicId)) {
      return false;
    }
  }
  const selectedDifficultyId = value['selectedDifficultyId'];
  if (selectedDifficultyId !== undefined) {
    if (!isValidNonEmptyId(selectedDifficultyId) || !authDifficultySet.has(selectedDifficultyId)) {
      return false;
    }
  }

  const lastRunSummary = value['lastRunSummary'];
  if (lastRunSummary !== undefined && lastRunSummary !== null) {
    if (
      !isValidHubLastRunSummary(lastRunSummary) ||
      !isConsistentHubLastRunSummary(
        lastRunSummary,
        codex,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      )
    ) {
      return false;
    }
  }

  const lastRunUnlocks = value['lastRunUnlocks'];
  if (lastRunUnlocks !== undefined) {
    if (
      !isValidMetaUnlockNotices(lastRunUnlocks) ||
      lastRunUnlocks.some(
        (notice) =>
          !isConsistentMetaUnlockNotice(
            notice,
            authRuleById,
            authStarterSet,
            authRelicSet,
            authDifficultySet,
          ),
      )
    ) {
      return false;
    }
  }

  const chronicle = value['chronicle'];
  if (chronicle !== undefined) {
    if (
      !isValidRunChronicle(chronicle) ||
      !isConsistentRunChronicle(chronicle, bestFloor, runsCompleted, runsAttempted, authDifficultySet)
    ) {
      return false;
    }
  }

  const difficultyRecords = value['difficultyRecords'];
  if (difficultyRecords !== undefined) {
    if (
      !isValidDifficultyRecords(difficultyRecords) ||
      !isConsistentDifficultyRecords(
        difficultyRecords,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      )
    ) {
      return false;
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Canonical Normalization & Monotonic Merge (`replace` / `merge`)
// ---------------------------------------------------------------------------

function cloneCodexSnapshotCanonical(
  codex: CodexSnapshot,
  authoritativeMinTotalSpecies = 0,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  const keys = Object.keys(codex.entries).sort(compareCodeUnits);
  let pactedSpeciesCount = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    const entry = codex.entries[key];
    if (entry !== undefined) {
      const cleanEntry: CodexEntry = {
        speciesId: entry.speciesId,
        seenCount: entry.seenCount,
        pactedCount: entry.pactedCount,
        discoveredAffixes: [...entry.discoveredAffixes].sort(compareCodeUnits),
      };
      entries[key] = cleanEntry;
      if (cleanEntry.pactedCount > 0) {
        pactedSpeciesCount += 1;
      }
    }
  }
  const totalSpeciesCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      safeNonNegInt(authoritativeMinTotalSpecies),
      safeNonNegInt(codex.totalSpeciesCount),
      pactedSpeciesCount,
    ),
  );
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function compareUnknownCodexPriority(a: CodexEntry, b: CodexEntry): number {
  const aPacted = a.pactedCount > 0 ? 1 : 0;
  const bPacted = b.pactedCount > 0 ? 1 : 0;
  if (aPacted !== bPacted) {
    return aPacted > bPacted ? -1 : 1;
  }
  if (a.pactedCount !== b.pactedCount) {
    return a.pactedCount > b.pactedCount ? -1 : 1;
  }
  if (a.seenCount !== b.seenCount) {
    return a.seenCount > b.seenCount ? -1 : 1;
  }
  if (a.discoveredAffixes.length !== b.discoveredAffixes.length) {
    return a.discoveredAffixes.length > b.discoveredAffixes.length ? -1 : 1;
  }
  return compareCodeUnits(a.speciesId, b.speciesId);
}

/**
 * Enforces `isValidCodexSnapshot` forward-compat unknown entry limits and `MAX_CODEX_ENTRIES = 512`
 * deterministically (commutative & idempotent) after cross-device codex union.
 */
function finalizeMergedCodexSnapshot(
  merged: CodexSnapshot,
  authoritativeTotal: number,
  effectiveKnownSpecies: ReadonlySet<string>,
  allowForwardCompatUnknown: boolean,
): CodexSnapshot {
  const sortedKeys = Object.keys(merged.entries).sort(compareCodeUnits);
  const knownEntries: CodexEntry[] = [];
  const unknownEntries: CodexEntry[] = [];

  for (let i = 0; i < sortedKeys.length; i += 1) {
    const key = sortedKeys[i]!;
    const raw = merged.entries[key];
    if (raw === undefined) {
      continue;
    }
    const cleanEntry: CodexEntry = {
      speciesId: raw.speciesId,
      seenCount: raw.seenCount,
      pactedCount: raw.pactedCount,
      discoveredAffixes: [...raw.discoveredAffixes].sort(compareCodeUnits),
    };
    if (effectiveKnownSpecies.has(key)) {
      if (knownEntries.length < MAX_CODEX_ENTRIES) {
        knownEntries.push(cleanEntry);
      }
    } else {
      unknownEntries.push(cleanEntry);
    }
  }

  let knownPactedCount = 0;
  for (let i = 0; i < knownEntries.length; i += 1) {
    if (knownEntries[i]!.pactedCount > 0) {
      knownPactedCount += 1;
    }
  }

  let maxAllowedUnknown = 0;
  if (
    allowForwardCompatUnknown &&
    knownPactedCount >= effectiveKnownSpecies.size &&
    authoritativeTotal > effectiveKnownSpecies.size
  ) {
    const slotsFromTotal = Math.max(0, authoritativeTotal - effectiveKnownSpecies.size);
    const slotsFromCap = Math.max(0, MAX_CODEX_ENTRIES - knownEntries.length);
    maxAllowedUnknown = Math.min(slotsFromTotal, slotsFromCap);
  }

  unknownEntries.sort(compareUnknownCodexPriority);
  const keptUnknown = unknownEntries.slice(0, maxAllowedUnknown);

  const finalList = [...knownEntries, ...keptUnknown].sort((a, b) =>
    compareCodeUnits(a.speciesId, b.speciesId),
  );
  const finalEntries: Record<string, CodexEntry> = {};
  let pactedSpeciesCount = 0;
  for (let i = 0; i < finalList.length; i += 1) {
    const entry = finalList[i]!;
    finalEntries[entry.speciesId] = entry;
    if (entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }

  const totalSpeciesCount = Math.max(authoritativeTotal, pactedSpeciesCount);
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries: finalEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

export function normalizeValidatedMetaProgress(
  meta: MetaProgress,
  content?: ContentPack,
): MetaProgress {
  const pack = content ?? CONTENT_PACK;
  const codex = cloneCodexSnapshotCanonical(meta.codex, pack.species.length);
  const unlockedRelicIds = [...meta.unlockedRelicIds].sort(compareCodeUnits);
  const bestFloor = meta.bestFloor;
  const runsCompleted = meta.runsCompleted;
  const runsAttempted = meta.runsAttempted;

  const base: MetaProgress = {
    codex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const defaultStarters = resolveDefaultStarterSpeciesIds(pack);

  const selectedStarterIds = resolveValidSelectedStarterIds(
    meta.selectedStarterIds,
    unlockedStarterSet,
    defaultStarters,
  );
  const selectedStartingRelicId = resolveValidSelectedStartingRelicId(
    meta.selectedStartingRelicId,
    unlockedRelicSet,
  );
  const selectedDifficultyId = resolveValidSelectedDifficultyId(
    meta.selectedDifficultyId,
    unlockedDifficultySet,
  );
  const lastRunSummary =
    meta.lastRunSummary !== undefined && meta.lastRunSummary !== null
      ? cloneHubLastRunSummary(meta.lastRunSummary)
      : null;
  const lastRunUnlocks = Array.isArray(meta.lastRunUnlocks)
    ? cloneMetaUnlockNotices(meta.lastRunUnlocks)
    : [];

  return {
    codex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedStarterIds: [...evaluated.unlockedStarterIds],
    unlockedStartingRelicIds: [...evaluated.unlockedStartingRelicIds],
    unlockedDifficultyIds: [...evaluated.unlockedDifficultyIds],
    unlockedRuleIds: [...evaluated.unlockedRuleIds],
    selectedStarterIds,
    selectedStartingRelicId,
    selectedDifficultyId,
    lastRunSummary,
    lastRunUnlocks,
    ...(meta.chronicle !== undefined ? { chronicle: cloneChronicleEntries(meta.chronicle) } : {}),
    ...(meta.difficultyRecords !== undefined
      ? { difficultyRecords: cloneDifficultyRecords(meta.difficultyRecords) }
      : {}),
  };
}

export function mergeMetaProgressMonotonic(
  existing: MetaProgress,
  incoming: MetaProgress,
  content?: ContentPack,
): MetaProgress {
  const pack = content ?? CONTENT_PACK;
  const { knownSpeciesIds, knownAffixIds, knownRelicIds } = resolveEffectiveKnownSets({ content });
  return mergeMetaProgressMonotonicCore(
    existing,
    incoming,
    pack,
    knownSpeciesIds,
    knownAffixIds,
    knownRelicIds,
  );
}

export function mergeMetaProgressMonotonicWithValidatedSets(
  existing: MetaProgress,
  incoming: MetaProgress,
  validatedKnown: ValidatedMetaKnownSets,
): MetaProgress {
  const internalKnown = readValidatedMetaKnownSets(validatedKnown);
  if (internalKnown === null) {
    throw new TypeError('Invalid ValidatedMetaKnownSets token');
  }
  return mergeMetaProgressMonotonicCore(
    existing,
    incoming,
    internalKnown.pack,
    internalKnown.knownSpeciesIds,
    internalKnown.knownAffixIds,
    internalKnown.knownRelicIds,
  );
}

function mergeMetaProgressMonotonicCore(
  existing: MetaProgress,
  incoming: MetaProgress,
  pack: ContentPack,
  knownSpeciesIds: ReadonlySet<string> | undefined,
  knownAffixIds: ReadonlySet<string>,
  knownRelicIds: ReadonlySet<string>,
): MetaProgress {
  const effectiveKnownSpecies = knownSpeciesIds ?? KNOWN_SPECIES_IDS;
  const allowForwardCompatUnknown = knownSpeciesIds === undefined;

  const authoritativeTotal = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      pack.species.length,
      safeNonNegInt(existing.codex?.totalSpeciesCount),
      safeNonNegInt(incoming.codex?.totalSpeciesCount),
    ),
  );
  const rawMergedCodex = mergeCodexMonotonic(existing.codex, incoming.codex, authoritativeTotal, {
    ...(knownSpeciesIds !== undefined ? { knownSpeciesIds } : {}),
    knownAffixIds,
  });
  const mergedCodex = finalizeMergedCodexSnapshot(
    rawMergedCodex,
    authoritativeTotal,
    effectiveKnownSpecies,
    allowForwardCompatUnknown,
  );

  const relicSet = new Set<string>();
  const addRelics = (list: readonly string[] | undefined): void => {
    if (!Array.isArray(list)) {
      return;
    }
    for (let i = 0; i < list.length; i += 1) {
      const id = list[i];
      if (isValidNonEmptyId(id) && knownRelicIds.has(id) && relicSet.size < MAX_ID_ARRAY_LEN) {
        relicSet.add(id);
      }
    }
  };
  addRelics(existing.unlockedRelicIds);
  addRelics(incoming.unlockedRelicIds);
  const unlockedRelicIds = Array.from(relicSet).sort(compareCodeUnits);

  // Pre-sanitize each side's chronicle & difficultyRecords against its OWN authoritative counters
  // and unlocked difficulties before merging so tampered locked-difficulty or runs===0 entries
  // can never inflate `bestFloor`, `runsCompleted`, `runsAttempted`, or forge difficulty unlocks.
  const existingEval = evaluateMetaProgress(existing, pack);
  const incomingEval = evaluateMetaProgress(incoming, pack);
  const existingBestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(existing.bestFloor));
  const existingCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(existing.runsCompleted));
  const existingAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(existingCompleted, safeNonNegInt(existing.runsAttempted)),
  );
  const incomingBestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(incoming.bestFloor));
  const incomingCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(incoming.runsCompleted));
  const incomingAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(incomingCompleted, safeNonNegInt(incoming.runsAttempted)),
  );

  const safeExistingDiff = sanitizeDifficultyRecordsForMeta(
    existing.difficultyRecords,
    existingBestFloor,
    existingCompleted,
    existingAttempted,
    new Set(existingEval.unlockedDifficultyIds),
  );
  const safeIncomingDiff = sanitizeDifficultyRecordsForMeta(
    incoming.difficultyRecords,
    incomingBestFloor,
    incomingCompleted,
    incomingAttempted,
    new Set(incomingEval.unlockedDifficultyIds),
  );
  const safeExistingChronicle = sanitizeChronicleForMeta(
    existing.chronicle,
    existingBestFloor,
    existingCompleted,
    existingAttempted,
    new Set(existingEval.unlockedDifficultyIds),
  );
  const safeIncomingChronicle = sanitizeChronicleForMeta(
    incoming.chronicle,
    incomingBestFloor,
    incomingCompleted,
    incomingAttempted,
    new Set(incomingEval.unlockedDifficultyIds),
  );

  const mergedDifficultyRecords = mergeDifficultyRecords(safeExistingDiff, safeIncomingDiff);
  const mergedChronicle = mergeChronicleEntries(safeExistingChronicle, safeIncomingChronicle);

  let sumDiffRuns = 0;
  let sumDiffVictories = 0;
  let maxDiffBestFloor = 0;
  if (mergedDifficultyRecords !== undefined) {
    for (const diff of DIFFICULTY_IDS) {
      const rec = Object.prototype.hasOwnProperty.call(mergedDifficultyRecords, diff)
        ? mergedDifficultyRecords[diff]
        : undefined;
      if (rec !== undefined) {
        sumDiffRuns = Math.min(MAX_BOUNDED_RUN_INT, sumDiffRuns + rec.runs);
        sumDiffVictories = Math.min(MAX_BOUNDED_RUN_INT, sumDiffVictories + rec.victories);
        if (rec.bestFloor > maxDiffBestFloor) {
          maxDiffBestFloor = rec.bestFloor;
        }
      }
    }
  }

  let maxChronicleFloor = 0;
  let hasChronicleVictory = false;
  const hasChronicleEntries = mergedChronicle !== undefined && mergedChronicle.length > 0;
  if (mergedChronicle !== undefined) {
    for (let i = 0; i < mergedChronicle.length; i += 1) {
      const entry = mergedChronicle[i]!;
      if (entry.maxFloor > maxChronicleFloor) {
        maxChronicleFloor = entry.maxFloor;
      }
      if (entry.outcome === 'victory') {
        hasChronicleVictory = true;
      }
    }
  }

  const bestFloor = Math.min(
    MAX_BEST_FLOOR,
    Math.max(existingBestFloor, incomingBestFloor, maxDiffBestFloor, maxChronicleFloor),
  );
  const runsCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(existingCompleted, incomingCompleted, sumDiffVictories, hasChronicleVictory ? 1 : 0),
  );
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      existingAttempted,
      incomingAttempted,
      sumDiffRuns,
      runsCompleted,
      hasChronicleEntries ? 1 : 0,
    ),
  );

  const mergedBase: MetaProgress = {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  const evaluated = evaluateMetaProgress(mergedBase, pack);
  const authStarterSet = new Set(evaluated.unlockedStarterIds);
  const authRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const authDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const authRuleById = buildUnlockedRuleMap(evaluated);
  const defaultStarters = resolveDefaultStarterSpeciesIds(pack);

  const isValidStarterSelection = (candidate: readonly string[] | undefined): boolean => {
    if (!Array.isArray(candidate) || candidate.length < 1 || candidate.length > 3) {
      return false;
    }
    const seen = new Set<string>();
    for (let i = 0; i < candidate.length; i += 1) {
      const id = candidate[i]!;
      if (!isValidNonEmptyId(id) || seen.has(id) || !authStarterSet.has(id)) {
        return false;
      }
      seen.add(id);
    }
    return true;
  };
  const selectedStarterIds = isValidStarterSelection(existing.selectedStarterIds)
    ? [...existing.selectedStarterIds!]
    : isValidStarterSelection(incoming.selectedStarterIds)
      ? [...incoming.selectedStarterIds!]
      : [...defaultStarters];

  const selectedStartingRelicId =
    resolveValidSelectedStartingRelicId(existing.selectedStartingRelicId, authRelicSet) ??
    resolveValidSelectedStartingRelicId(incoming.selectedStartingRelicId, authRelicSet);

  const existingDiffValid =
    typeof existing.selectedDifficultyId === 'string' &&
    isValidNonEmptyId(existing.selectedDifficultyId) &&
    authDifficultySet.has(existing.selectedDifficultyId)
      ? existing.selectedDifficultyId
      : null;
  const incomingDiffValid =
    typeof incoming.selectedDifficultyId === 'string' &&
    isValidNonEmptyId(incoming.selectedDifficultyId) &&
    authDifficultySet.has(incoming.selectedDifficultyId)
      ? incoming.selectedDifficultyId
      : null;
  const selectedDifficultyId = existingDiffValid ?? incomingDiffValid ?? 'standard';

  const pickConsistentSummary = (
    candidate: HubLastRunSummary | null | undefined,
  ): HubLastRunSummary | null => {
    if (
      candidate !== undefined &&
      candidate !== null &&
      isValidHubLastRunSummary(candidate) &&
      isConsistentHubLastRunSummary(
        candidate,
        mergedCodex,
        bestFloor,
        runsCompleted,
        runsAttempted,
        authDifficultySet,
      )
    ) {
      return cloneHubLastRunSummary(candidate);
    }
    return null;
  };
  const lastRunSummary =
    pickConsistentSummary(existing.lastRunSummary) ??
    pickConsistentSummary(incoming.lastRunSummary);

  const mergedNotices: MetaUnlockNotice[] = [];
  const seenNoticeIds = new Set<string>();
  const addNotices = (list: readonly MetaUnlockNotice[] | undefined): void => {
    if (!Array.isArray(list)) {
      return;
    }
    for (let i = 0; i < list.length && mergedNotices.length < MAX_META_UNLOCK_NOTICES; i += 1) {
      const notice = list[i];
      if (
        isValidMetaUnlockNotice(notice) &&
        !seenNoticeIds.has(notice.id) &&
        isConsistentMetaUnlockNotice(
          notice,
          authRuleById,
          authStarterSet,
          authRelicSet,
          authDifficultySet,
        )
      ) {
        seenNoticeIds.add(notice.id);
        mergedNotices.push(notice);
      }
    }
  };
  addNotices(existing.lastRunUnlocks);
  addNotices(incoming.lastRunUnlocks);

  const finalChronicle = sanitizeChronicleForMeta(
    mergedChronicle,
    bestFloor,
    runsCompleted,
    runsAttempted,
    authDifficultySet,
  );
  const finalDifficultyRecords = sanitizeDifficultyRecordsForMeta(
    mergedDifficultyRecords,
    bestFloor,
    runsCompleted,
    runsAttempted,
    authDifficultySet,
  );

  return {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedStarterIds: [...evaluated.unlockedStarterIds],
    unlockedStartingRelicIds: [...evaluated.unlockedStartingRelicIds],
    unlockedDifficultyIds: [...evaluated.unlockedDifficultyIds],
    unlockedRuleIds: [...evaluated.unlockedRuleIds],
    selectedStarterIds,
    selectedStartingRelicId,
    selectedDifficultyId,
    lastRunSummary,
    lastRunUnlocks: cloneMetaUnlockNotices(mergedNotices),
    ...(finalChronicle !== undefined ? { chronicle: finalChronicle } : {}),
    ...(finalDifficultyRecords !== undefined ? { difficultyRecords: finalDifficultyRecords } : {}),
  };
}

// ---------------------------------------------------------------------------
// Portable Pure-JS UTF-8 + Base64url + Dual-Domain 64-Bit Checksum
// ---------------------------------------------------------------------------

function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let codePoint = text.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      if (i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
          i += 1;
        } else {
          codePoint = 0xfffd;
        }
      } else {
        codePoint = 0xfffd;
      }
    } else if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function decodeUtf8(bytes: Uint8Array): string | null {
  const chunks: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 <= 0x7f) {
      chunks.push(String.fromCharCode(b0));
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      if ((b1 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      chunks.push(String.fromCharCode(cp));
      i += 2;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return null;
      chunks.push(String.fromCharCode(cp));
      i += 3;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= bytes.length) return null;
      const b1 = bytes[i + 1]!;
      const b2 = bytes[i + 2]!;
      const b3 = bytes[i + 3]!;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return null;
      const offset = cp - 0x10000;
      chunks.push(String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff)));
      i += 4;
      continue;
    }
    return null;
  }
  return chunks.join('');
}

function encodeBase64Url(bytes: Uint8Array): string {
  const out: string[] = [];
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out.push(
      BASE64URL_ALPHABET[(triple >>> 18) & 0x3f]!,
      BASE64URL_ALPHABET[(triple >>> 12) & 0x3f]!,
      BASE64URL_ALPHABET[(triple >>> 6) & 0x3f]!,
      BASE64URL_ALPHABET[triple & 0x3f]!,
    );
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const b0 = bytes[i]!;
    out.push(
      BASE64URL_ALPHABET[(b0 >>> 2) & 0x3f]!,
      BASE64URL_ALPHABET[(b0 & 0x03) << 4]!,
    );
  } else if (rem === 2) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    out.push(
      BASE64URL_ALPHABET[(b0 >>> 2) & 0x3f]!,
      BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)]!,
      BASE64URL_ALPHABET[(b1 & 0x0f) << 2]!,
    );
  }
  return out.join('');
}

function decodeBase64Url(input: string): Uint8Array | null {
  const len = input.length;
  if (len === 0 || len % 4 === 1) {
    return null;
  }
  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  const fullQuads = len - (len % 4);
  for (let i = 0; i < fullQuads; i += 4) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const c2 = input.charCodeAt(i + 2);
    const c3 = input.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    const v2 = BASE64URL_DECODE_TABLE[c2]!;
    const v3 = BASE64URL_DECODE_TABLE[c3]!;
    if ((v0 | v1 | v2 | v3) < 0) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >>> 16) & 0xff;
    out[outIdx++] = (triple >>> 8) & 0xff;
    out[outIdx++] = triple & 0xff;
  }

  const rem = len % 4;
  if (rem === 2) {
    const c0 = input.charCodeAt(fullQuads);
    const c1 = input.charCodeAt(fullQuads + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return null;
    out[outIdx++] = (v0 << 2) | (v1 >>> 4);
  } else if (rem === 3) {
    const c0 = input.charCodeAt(fullQuads);
    const c1 = input.charCodeAt(fullQuads + 1);
    const c2 = input.charCodeAt(fullQuads + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
    const v0 = BASE64URL_DECODE_TABLE[c0]!;
    const v1 = BASE64URL_DECODE_TABLE[c1]!;
    const v2 = BASE64URL_DECODE_TABLE[c2]!;
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return null;
    out[outIdx++] = (v0 << 2) | (v1 >>> 4);
    out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
  }

  return out;
}

function fmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function rotl32(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

export function computeBackupChecksum(prefix: string, payloadBase64Url: string): string {
  const input = `${prefix}:${payloadBase64Url}`;
  const len = input.length;

  // Domain A: FNV-1a 32-bit over domain-tagged prefix + raw base64url payload + Murmur3 fmix32
  let hA = 0x811c9dc5;
  const domainA = 'NC-BACKUP-A|';
  for (let i = 0; i < domainA.length; i += 1) {
    hA = Math.imul(hA ^ (domainA.charCodeAt(i) & 0xff), 0x01000193) >>> 0;
  }
  for (let i = 0; i < len; i += 1) {
    const code = input.charCodeAt(i);
    hA = Math.imul(hA ^ (code & 0xff), 0x01000193) >>> 0;
    hA = Math.imul(hA ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
  }
  hA = fmix32((hA ^ Math.imul(len, 0x9e3779b1)) >>> 0);

  // Domain B: independent golden-ratio prime + rotation + position-salted lane + Murmur3 fmix32
  let hB = 0x9e3779b9;
  const domainB = 'NC-BACKUP-B#';
  for (let i = 0; i < domainB.length; i += 1) {
    hB = Math.imul(rotl32(hB ^ (domainB.charCodeAt(i) & 0xff), 7), 0x85ebca6b) >>> 0;
  }
  for (let i = 0; i < len; i += 1) {
    const code = input.charCodeAt(i);
    const mixedChar = ((code ^ Math.imul(i + 1, 0x27d4eb2d)) >>> 0) & 0xffff;
    hB = Math.imul(rotl32(hB ^ (mixedChar & 0xff), 5), 0x27d4eb2d) >>> 0;
    hB = Math.imul(rotl32(hB ^ ((mixedChar >>> 8) & 0xff), 11), 0x85ebca6b) >>> 0;
  }
  hB = fmix32((hB ^ Math.imul(len, 0xc2b2ae35) ^ (hA >>> 7)) >>> 0);

  return `${hA.toString(16).padStart(8, '0')}${hB.toString(16).padStart(8, '0')}`;
}

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeForJson);
  }
  const src = value as Record<string, unknown>;
  const sortedKeys = Object.keys(src).sort(compareCodeUnits);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const key = sortedKeys[i]!;
    const prop = src[key];
    if (prop !== undefined) {
      out[key] = canonicalizeForJson(prop);
    }
  }
  return out;
}

export function exportMetaBackupCode(
  meta: MetaProgress,
  options?: { readonly content?: ContentPack },
): MetaBackupExportResult {
  if (
    !isValidMetaProgress(meta, {
      content: options?.content,
      allowSavePayloadWrapper: true,
    })
  ) {
    return { ok: false, reason: 'invalid_meta' };
  }
  try {
    const clean = normalizeValidatedMetaProgress(meta, options?.content);
    const json = JSON.stringify(canonicalizeForJson(clean));
    if (json.length > MAX_BACKUP_JSON_CHARS) {
      return { ok: false, reason: 'oversized' };
    }
    const payloadB64 = encodeBase64Url(encodeUtf8(json));
    const checksum = computeBackupChecksum(BACKUP_CODE_PREFIX, payloadB64);
    const code = `${BACKUP_CODE_PREFIX}-${checksum}-${payloadB64}`;
    if (code.length > MAX_BACKUP_CODE_CHARS) {
      return { ok: false, reason: 'oversized' };
    }
    return { ok: true, code };
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
}

export function importMetaBackupCode(
  code: string,
  existingMeta?: MetaProgress,
  options?: MetaBackupImportOptions,
): MetaBackupImportResult {
  let mode: MetaBackupImportMode = 'merge';
  try {
    mode = options?.mode === 'replace' ? 'replace' : 'merge';
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
  return importMetaBackupCodeCore(code, existingMeta, mode, () => {
    try {
      return resolveValidatedMetaKnownSets(options);
    } catch {
      return null;
    }
  });
}

export function importMetaBackupCodeWithValidatedSets(
  code: string,
  existingMeta: MetaProgress | undefined,
  validatedKnown: ValidatedMetaKnownSets,
  mode: MetaBackupImportMode = 'merge',
): MetaBackupImportResult {
  return importMetaBackupCodeCore(code, existingMeta, mode, () =>
    readValidatedMetaKnownSets(validatedKnown) !== null ? validatedKnown : null,
  );
}

export function importMetaBackupCodeWithLazyValidatedSets(
  code: string,
  existingMeta: MetaProgress | undefined,
  resolveKnown: () => ValidatedMetaKnownSets | null,
  mode: MetaBackupImportMode = 'merge',
): MetaBackupImportResult {
  return importMetaBackupCodeCore(code, existingMeta, mode, () => {
    if (typeof resolveKnown !== 'function') {
      return null;
    }
    try {
      const candidate = resolveKnown();
      return candidate !== null && readValidatedMetaKnownSets(candidate) !== null
        ? candidate
        : null;
    } catch {
      return null;
    }
  });
}

function importMetaBackupCodeCore(
  code: string,
  existingMeta: MetaProgress | undefined,
  mode: MetaBackupImportMode,
  resolveKnown: () => ValidatedMetaKnownSets | null,
): MetaBackupImportResult {
  // Step 1: Type + hard DoS length cap before trimming or allocating
  if (typeof code !== 'string') {
    return { ok: false, reason: 'invalid_format' };
  }
  if (code.length > MAX_BACKUP_CODE_CHARS) {
    return { ok: false, reason: 'oversized' };
  }

  // Step 2: Normalize copy-paste wrappers/line-wraps/invisible chars and split 3 segments cleanly
  const trimmed = normalizeTransferCodeInput(code);
  if (trimmed.length === 0) {
    return { ok: false, reason: 'invalid_format' };
  }
  const firstDash = trimmed.indexOf('-');
  if (firstDash <= 0) {
    return { ok: false, reason: 'invalid_format' };
  }
  const secondDash = trimmed.indexOf('-', firstDash + 1);
  if (secondDash <= firstDash + 1 || secondDash >= trimmed.length - 1) {
    return { ok: false, reason: 'invalid_format' };
  }

  const prefix = trimmed.slice(0, firstDash);
  const checksumHex = trimmed.slice(firstDash + 1, secondDash);
  const payloadB64 = trimmed.slice(secondDash + 1);

  if (!BACKUP_PREFIX_REGEX.test(prefix) || !META_HASH_HEX_REGEX.test(checksumHex)) {
    return { ok: false, reason: 'invalid_format' };
  }

  // Step 3: Version check
  if (prefix !== BACKUP_CODE_PREFIX) {
    return { ok: false, reason: 'unsupported_version' };
  }

  // Step 4: Dual-domain 64-bit deterministic checksum verification
  const expectedChecksum = computeBackupChecksum(prefix, payloadB64);
  if (checksumHex !== expectedChecksum) {
    return { ok: false, reason: 'checksum_mismatch' };
  }

  // Step 5: Strict base64url + UTF-8 + JSON decoding
  const decodedBytes = decodeBase64Url(payloadB64);
  if (decodedBytes === null) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const decodedJson = decodeUtf8(decodedBytes);
  if (decodedJson === null) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (decodedJson.length > MAX_BACKUP_JSON_CHARS) {
    return { ok: false, reason: 'oversized' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedJson) as unknown;
  } catch {
    return { ok: false, reason: 'invalid_payload' };
  }

  // Step 6: Validate custom ContentPack once (via unforgeable branded ValidatedMetaKnownSets),
  // then validate + normalize incoming backup payload.
  let resolvedKnown: ValidatedMetaKnownSets | null = null;
  try {
    resolvedKnown = typeof resolveKnown === 'function' ? resolveKnown() : null;
  } catch {
    resolvedKnown = null;
  }
  if (resolvedKnown === null) {
    return { ok: false, reason: 'invalid_meta' };
  }
  if (!isValidMetaProgressWithValidatedSets(parsed, resolvedKnown, false)) {
    return { ok: false, reason: 'invalid_meta' };
  }

  let normalizedIncoming: MetaProgress;
  try {
    normalizedIncoming = normalizeValidatedMetaProgress(parsed, resolvedKnown.pack);
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  if (mode === 'replace' || existingMeta === undefined) {
    if (!isValidMetaProgressWithValidatedSets(normalizedIncoming, resolvedKnown, false)) {
      return { ok: false, reason: 'invalid_meta' };
    }
    return {
      ok: true,
      mode,
      meta: normalizedIncoming,
    };
  }

  if (!isValidMetaProgressWithValidatedSets(existingMeta, resolvedKnown, true)) {
    return { ok: false, reason: 'invalid_meta' };
  }

  let merged: MetaProgress;
  try {
    const normalizedExisting = normalizeValidatedMetaProgress(existingMeta, resolvedKnown.pack);
    merged = mergeMetaProgressMonotonicWithValidatedSets(
      normalizedExisting,
      normalizedIncoming,
      resolvedKnown,
    );
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
  if (!isValidMetaProgressWithValidatedSets(merged, resolvedKnown, false)) {
    return { ok: false, reason: 'invalid_meta' };
  }
  return {
    ok: true,
    mode,
    meta: merged,
  };
}

function buildBackupProgressSnapshot(
  meta: MetaProgress,
  pack: ContentPack,
): MetaBackupProgressSnapshot {
  const summary = summarizeMetaChronicle(meta, pack);
  const packSpeciesCount = Array.isArray(pack.species) ? pack.species.length : 0;
  return {
    runsAttempted: Math.max(0, Math.floor(meta.runsAttempted)),
    runsCompleted: Math.max(0, Math.floor(meta.runsCompleted)),
    bestFloor: Math.max(0, Math.floor(meta.bestFloor)),
    boundSpeciesCount: Math.max(0, Math.floor(meta.codex.pactedSpeciesCount)),
    totalSpeciesCount: Math.max(
      Math.max(0, Math.floor(meta.codex.totalSpeciesCount)),
      packSpeciesCount,
    ),
    clearedDifficultyCount: Math.max(0, Math.floor(summary.clearedDifficultyCount)),
  };
}

function hasMissingIdFromSet(
  required: readonly string[] | undefined,
  candidate: readonly string[] | undefined,
): boolean {
  if (required === undefined || required.length === 0) {
    return false;
  }
  const candidateSet = new Set(candidate ?? []);
  for (let i = 0; i < required.length; i += 1) {
    const id = required[i];
    if (id !== undefined && !candidateSet.has(id)) {
      return true;
    }
  }
  return false;
}

function hasMissingBoundSpecies(
  currentCodex: CodexSnapshot,
  incomingCodex: CodexSnapshot,
): boolean {
  const keys = Object.keys(currentCodex.entries);
  for (let i = 0; i < keys.length; i += 1) {
    const speciesId = keys[i]!;
    const currentEntry = currentCodex.entries[speciesId];
    if (currentEntry !== undefined && currentEntry.pactedCount > 0) {
      const incomingEntry = incomingCodex.entries[speciesId];
      if (incomingEntry === undefined || incomingEntry.pactedCount <= 0) {
        return true;
      }
    }
  }
  return false;
}

function hasMissingSeenSpecies(
  currentCodex: CodexSnapshot,
  incomingCodex: CodexSnapshot,
): boolean {
  const keys = Object.keys(currentCodex.entries);
  for (let i = 0; i < keys.length; i += 1) {
    const speciesId = keys[i]!;
    const currentEntry = currentCodex.entries[speciesId];
    if (currentEntry !== undefined && currentEntry.seenCount > 0) {
      const incomingEntry = incomingCodex.entries[speciesId];
      if (incomingEntry === undefined || incomingEntry.seenCount <= 0) {
        return true;
      }
    }
  }
  return false;
}

function hasMissingDiscoveredAffixes(
  currentCodex: CodexSnapshot,
  incomingCodex: CodexSnapshot,
): boolean {
  const keys = Object.keys(currentCodex.entries);
  for (let i = 0; i < keys.length; i += 1) {
    const speciesId = keys[i]!;
    const currentEntry = currentCodex.entries[speciesId];
    const currentAffixes = currentEntry?.discoveredAffixes;
    if (Array.isArray(currentAffixes) && currentAffixes.length > 0) {
      const incomingAffixes = incomingCodex.entries[speciesId]?.discoveredAffixes;
      if (hasMissingIdFromSet(currentAffixes, incomingAffixes)) {
        return true;
      }
    }
  }
  return false;
}

function hasMissingClearedDifficulty(
  currentRecords: MetaProgress['difficultyRecords'],
  incomingRecords: MetaProgress['difficultyRecords'],
): boolean {
  if (currentRecords === undefined) {
    return false;
  }
  for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
    const diff = DIFFICULTY_IDS[i]!;
    if ((currentRecords[diff]?.victories ?? 0) > 0) {
      if ((incomingRecords?.[diff]?.victories ?? 0) <= 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure read-only pre-import inspection of an `NC1-...` backup code.
 *
 * Validates framing, checksum, schema, and anti-tamper invariants via `importMetaBackupCode`
 * without mutating storage or `currentMeta`, returning side-by-side progress snapshots and
 * whether a replace-import would downgrade any tracked progression metric or drop any
 * currently unlocked/bound/cleared item relative to `currentMeta`.
 */
export function inspectMetaBackupCode(
  code: string,
  currentMeta?: MetaProgress | null,
  options?: { readonly content?: ContentPack },
): MetaBackupInspectResult {
  let contentOpt: ContentPack | undefined;
  try {
    contentOpt = options?.content;
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
  const decoded = importMetaBackupCode(code, undefined, {
    mode: 'replace',
    ...(contentOpt !== undefined ? { content: contentOpt } : {}),
  });
  if (!decoded.ok) {
    return decoded;
  }
  const pack = contentOpt ?? CONTENT_PACK;
  const incoming = buildBackupProgressSnapshot(decoded.meta, pack);
  let current: MetaBackupProgressSnapshot | null = null;
  let normalizedCurrent: MetaProgress | null = null;
  if (
    currentMeta !== undefined &&
    currentMeta !== null &&
    isValidMetaProgress(currentMeta, { content: pack, allowSavePayloadWrapper: true })
  ) {
    try {
      normalizedCurrent = normalizeValidatedMetaProgress(currentMeta, pack);
      current = buildBackupProgressSnapshot(normalizedCurrent, pack);
    } catch {
      normalizedCurrent = null;
      current = null;
    }
  }
  const downgradeReasons: MetaBackupDowngradeReason[] = [];
  if (current !== null && normalizedCurrent !== null) {
    if (
      incoming.boundSpeciesCount < current.boundSpeciesCount ||
      hasMissingBoundSpecies(normalizedCurrent.codex, decoded.meta.codex)
    ) {
      downgradeReasons.push('bound_species');
    }
    if (hasMissingSeenSpecies(normalizedCurrent.codex, decoded.meta.codex)) {
      downgradeReasons.push('seen_species');
    }
    if (hasMissingDiscoveredAffixes(normalizedCurrent.codex, decoded.meta.codex)) {
      downgradeReasons.push('codex_affixes');
    }
    if (incoming.bestFloor < current.bestFloor) {
      downgradeReasons.push('best_floor');
    }
    if (incoming.runsCompleted < current.runsCompleted) {
      downgradeReasons.push('runs_completed');
    }
    if (incoming.runsAttempted < current.runsAttempted) {
      downgradeReasons.push('runs_attempted');
    }
    if (
      incoming.clearedDifficultyCount < current.clearedDifficultyCount ||
      hasMissingClearedDifficulty(normalizedCurrent.difficultyRecords, decoded.meta.difficultyRecords)
    ) {
      downgradeReasons.push('cleared_difficulties');
    }
    if (
      hasMissingIdFromSet(
        normalizedCurrent.unlockedDifficultyIds,
        decoded.meta.unlockedDifficultyIds,
      )
    ) {
      downgradeReasons.push('unlocked_difficulties');
    }
    if (
      hasMissingIdFromSet(normalizedCurrent.unlockedRelicIds, decoded.meta.unlockedRelicIds) ||
      hasMissingIdFromSet(
        normalizedCurrent.unlockedStartingRelicIds,
        decoded.meta.unlockedStartingRelicIds,
      )
    ) {
      downgradeReasons.push('unlocked_relics');
    }
    if (hasMissingIdFromSet(normalizedCurrent.unlockedStarterIds, decoded.meta.unlockedStarterIds)) {
      downgradeReasons.push('unlocked_starters');
    }
    if (hasMissingIdFromSet(normalizedCurrent.unlockedRuleIds, decoded.meta.unlockedRuleIds)) {
      downgradeReasons.push('unlocked_rules');
    }
  }
  const isDowngradeVsCurrent = downgradeReasons.length > 0;
  return {
    ok: true,
    incoming,
    current,
    isDowngradeVsCurrent,
    ...(isDowngradeVsCurrent ? { downgradeReasons } : {}),
  };
}
