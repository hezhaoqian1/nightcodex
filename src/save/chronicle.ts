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
  MAX_SAFE_ID_LIST_SCAN,
  MAX_SAFE_META_ARRAY_SCAN,
  MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS,
  MIN_VALID_CODEX_TOTAL_SPECIES,
  cloneChronicleEntries,
  cloneChronicleEntry,
  cloneDifficultyClearRecord,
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
  readBoundedArrayLength,
  safeNonNegInt,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  snapshotPlainMetaValue,
  snapshotValidSafeIdArray,
  type DifficultyId,
  type DifficultyRecordsMap,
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

export interface ValidateMetaProgressOptions {
  readonly content?: ContentPack;
  readonly knownSpeciesIds?: ReadonlySet<string>;
  readonly knownAffixIds?: ReadonlySet<string>;
  readonly knownRelicIds?: ReadonlySet<string>;
  readonly allowSavePayloadWrapper?: boolean;
}

const SAVE_SCHEMA_VERSION_SUPPORTED = 1 as const;
const META_SCHEMA_VERSION_SUPPORTED = 2 as const;

function createImmutableReadonlySetFromBacking(backing: ReadonlySet<string>): ReadonlySet<string> {
  const exposed = new Set<string>(backing);
  const rejectMutation = (): never => {
    throw new TypeError('Cannot mutate readonly Set');
  };
  Object.defineProperties(exposed, {
    size: { get: () => backing.size, enumerable: false, configurable: false },
    has: { value: (v: string) => backing.has(v), writable: false, enumerable: false, configurable: false },
    values: { value: () => backing.values(), writable: false, enumerable: false, configurable: false },
    keys: { value: () => backing.keys(), writable: false, enumerable: false, configurable: false },
    entries: { value: () => backing.entries(), writable: false, enumerable: false, configurable: false },
    forEach: {
      value: (cb: (v: string, v2: string, set: Set<string>) => void, thisArg?: unknown) => {
        backing.forEach((v) => cb.call(thisArg, v, v, exposed));
      },
      writable: false,
      enumerable: false,
      configurable: false,
    },
    [Symbol.iterator]: { value: () => backing.values(), writable: false, enumerable: false, configurable: false },
    add: { value: rejectMutation, writable: false, enumerable: false, configurable: false },
    delete: { value: rejectMutation, writable: false, enumerable: false, configurable: false },
    clear: { value: rejectMutation, writable: false, enumerable: false, configurable: false },
  });
  return Object.freeze(exposed);
}

const INTERNAL_VALID_CODEX_KEYS: ReadonlySet<string> = new Set([
  'entries',
  'pactedSpeciesCount',
  'totalSpeciesCount',
  'globalBonusBp',
]);
export const VALID_CODEX_KEYS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_VALID_CODEX_KEYS);

const INTERNAL_VALID_CODEX_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'speciesId',
  'seenCount',
  'pactedCount',
  'discoveredAffixes',
]);
export const VALID_CODEX_ENTRY_KEYS: ReadonlySet<string> = createImmutableReadonlySetFromBacking(
  INTERNAL_VALID_CODEX_ENTRY_KEYS,
);

const INTERNAL_VALID_LAST_RUN_SUMMARY_KEYS: ReadonlySet<string> = new Set([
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
export const VALID_LAST_RUN_SUMMARY_KEYS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_VALID_LAST_RUN_SUMMARY_KEYS);

const INTERNAL_VALID_META_UNLOCK_NOTICE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'kind',
  'title',
  'detail',
  'speciesId',
  'relicId',
  'difficultyId',
]);
export const VALID_META_UNLOCK_NOTICE_KEYS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_VALID_META_UNLOCK_NOTICE_KEYS);

const INTERNAL_VALID_META_PROGRESS_KEYS: ReadonlySet<string> = new Set([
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
export const VALID_META_PROGRESS_KEYS: ReadonlySet<string> = createImmutableReadonlySetFromBacking(
  INTERNAL_VALID_META_PROGRESS_KEYS,
);

const VALID_META_SAVE_WRAPPER_KEYS: ReadonlySet<string> = new Set([
  ...INTERNAL_VALID_META_PROGRESS_KEYS,
  'schemaVersion',
  'savedAt',
  'metaHash',
  'migratedFromVersion',
]);

const INTERNAL_KNOWN_SPECIES_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.species.map((sp) => sp.id),
);
const INTERNAL_KNOWN_RELIC_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.relics.map((r) => r.id),
);
const INTERNAL_KNOWN_AFFIX_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.affixes.map((a) => a.id),
);

export const KNOWN_SPECIES_IDS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_KNOWN_SPECIES_IDS);
export const KNOWN_RELIC_IDS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_KNOWN_RELIC_IDS);
export const KNOWN_AFFIX_IDS: ReadonlySet<string> =
  createImmutableReadonlySetFromBacking(INTERNAL_KNOWN_AFFIX_IDS);

export const META_HASH_HEX_REGEX = /^[0-9a-f]{16}$/;
const BACKUP_PREFIX_REGEX = /^NC(\d+)$/;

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

function safeReadProp(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

export function summarizeMetaChronicle(
  meta: MetaProgress | null | undefined,
  content?: ContentPack,
): MetaChronicleSummary {
  const pack = isSafePackContent(content) ? content : CONTENT_PACK;
  const safeMeta = isPlainRecord(meta) ? (meta as unknown as MetaProgress) : null;
  const evaluated = evaluateMetaProgress(safeMeta, pack);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);

  const totalRuns = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeReadProp(safeMeta, 'runsAttempted')),
  );
  const totalVictories = Math.min(
    totalRuns,
    safeNonNegInt(safeReadProp(safeMeta, 'runsCompleted')),
  );
  const winRateBp =
    totalRuns > 0 ? Math.min(10000, Math.floor((totalVictories * 10000) / totalRuns)) : 0;
  const bestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(safeReadProp(safeMeta, 'bestFloor')));

  const rawRecordsCandidate = safeReadProp(safeMeta, 'difficultyRecords');
  const rawRecords =
    rawRecordsCandidate !== undefined && isPlainRecord(rawRecordsCandidate)
      ? (rawRecordsCandidate as DifficultyRecordsMap)
      : null;

  let bestWinStreak = 0;
  let currentBestStreak = 0;
  let fastestVictoryTurns: number | null = null;
  let clearedDifficultyCount = 0;
  const difficulties: DifficultySummaryItem[] = [];

  for (const diff of DIFFICULTY_IDS) {
    const unlocked = unlockedDifficultySet.has(diff);
    let candidate: unknown;
    if (rawRecords !== null && unlocked) {
      try {
        candidate = Object.prototype.hasOwnProperty.call(rawRecords, diff)
          ? rawRecords[diff]
          : undefined;
      } catch {
        candidate = undefined;
      }
    }
    const validRec = isValidDifficultyClearRecord(candidate)
      ? cloneDifficultyClearRecord(candidate)
      : undefined;
    const rec =
      validRec !== undefined && isValidDifficultyClearRecord(validRec) ? validRec : undefined;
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
  const rawChronicle = safeReadProp(safeMeta, 'chronicle');
  const chronicleLen = readBoundedArrayLength(rawChronicle, MAX_SAFE_META_ARRAY_SCAN);
  if (chronicleLen !== null) {
    const chronicleList = rawChronicle as readonly unknown[];
    for (let i = 0; i < chronicleLen; i += 1) {
      if (recentRuns.length >= MAX_CHRONICLE_ENTRIES) {
        break;
      }
      let entry: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(chronicleList, i)) {
          continue;
        }
        entry = chronicleList[i];
      } catch {
        continue;
      }
      if (isValidChronicleEntry(entry)) {
        const cloned = cloneChronicleEntry(entry);
        if (isValidChronicleEntry(cloned) && unlockedDifficultySet.has(cloned.difficulty)) {
          recentRuns.push(cloned);
        }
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

function isSafePackContent(content: unknown): content is ContentPack {
  if (content === null || content === undefined || typeof content !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(content)) {
      return false;
    }
    Object.getPrototypeOf(content);
    return true;
  } catch {
    return false;
  }
}

function collectSafePackIds(items: unknown, filterUnsafeTrimmed = false): ReadonlySet<string> {
  const ids = new Set<string>();
  const len = readBoundedArrayLength(items, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return ids;
  }
  const list = items as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    let item: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      item = list[i];
    } catch {
      continue;
    }
    if (isSafePackContent(item)) {
      const id = safeReadProp(item, 'id');
      if (typeof id === 'string') {
        const trimmed = id.trim();
        if (trimmed.length > 0 && (!filterUnsafeTrimmed || !isUnsafeKey(trimmed))) {
          ids.add(filterUnsafeTrimmed ? trimmed : id);
        }
      }
    }
  }
  return ids;
}

function countSafePackSpecies(pack: ContentPack): number {
  if (pack === CONTENT_PACK) {
    return pack.species.length;
  }
  return collectSafePackIds(pack.species).size;
}

const VALID_CLAN_SET_FOR_META: ReadonlySet<string> = new Set(['corrode', 'seal', 'echo', 'ember']);
const VALID_ELEMENT_SET_FOR_META: ReadonlySet<string> = new Set([
  'wood',
  'fire',
  'earth',
  'metal',
  'water',
]);

function isDenseArrayForPack(value: unknown): value is readonly unknown[] {
  const len = readBoundedArrayLength(value, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return false;
  }
  const list = value as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    try {
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        return false;
      }
    } catch {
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
  try {
    return isValidCustomContentPackStructureInner(pack);
  } catch {
    return false;
  }
}

function isValidCustomContentPackStructureInner(pack: unknown): pack is ContentPack {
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
      !isDenseArrayForPack(sp['skillIds'])
    ) {
      return false;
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
      if (!isDenseArrayForPack(skill['effects'])) {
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
      !isDenseArrayForPack(relic['effects']) ||
      !isDenseArrayForPack(relic['synergyTags'])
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
  }
  for (const affix of rawAffixes) {
    if (!isPlainRecord(affix) || typeof affix['id'] !== 'string') {
      return false;
    }
    if (affix['effects'] !== undefined) {
      if (!isDenseArrayForPack(affix['effects'])) {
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
    if (affix['statMod'] !== undefined && !isPlainRecord(affix['statMod'])) {
      return false;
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
      if (!isDenseArrayForPack(enc['enemySlots'])) {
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
    if (!isDenseArrayForPack(pack['defaultStarterSpeciesIds'])) {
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

function tryResolveEffectiveKnownSets(options?: ValidateMetaProgressOptions): {
  readonly pack: ContentPack;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
} | null {
  try {
    if (options?.content !== undefined && options.content !== CONTENT_PACK) {
      if (!isValidCustomContentPackStructure(options.content)) {
        return null;
      }
    }
    return resolveEffectiveKnownSets(options);
  } catch {
    return null;
  }
}

export function resolveEffectiveKnownSets(options?: ValidateMetaProgressOptions): {
  readonly pack: ContentPack;
  readonly knownSpeciesIds: ReadonlySet<string> | undefined;
  readonly knownAffixIds: ReadonlySet<string>;
  readonly knownRelicIds: ReadonlySet<string>;
} {
  try {
    const rawContent = options !== undefined && options !== null ? options.content : undefined;
    const pack = isSafePackContent(rawContent) ? rawContent : CONTENT_PACK;
    const hasCustomContent = pack !== CONTENT_PACK;
    const rawKnownSpecies =
      options !== undefined && options !== null ? options.knownSpeciesIds : undefined;
    const rawKnownAffixes =
      options !== undefined && options !== null ? options.knownAffixIds : undefined;
    const rawKnownRelics =
      options !== undefined && options !== null ? options.knownRelicIds : undefined;
    const knownSpeciesIds: ReadonlySet<string> | undefined =
      rawKnownSpecies !== undefined
        ? rawKnownSpecies
        : hasCustomContent
          ? collectSafePackIds(safeReadProp(pack, 'species'))
          : undefined;
    const knownAffixIds: ReadonlySet<string> =
      rawKnownAffixes !== undefined
        ? rawKnownAffixes
        : hasCustomContent
          ? collectSafePackIds(safeReadProp(pack, 'affixes'))
          : KNOWN_AFFIX_IDS;
    const knownRelicIds: ReadonlySet<string> =
      rawKnownRelics !== undefined
        ? rawKnownRelics
        : hasCustomContent
          ? collectSafePackIds(safeReadProp(pack, 'relics'), true)
          : KNOWN_RELIC_IDS;
    return { pack, knownSpeciesIds, knownAffixIds, knownRelicIds };
  } catch {
    return {
      pack: CONTENT_PACK,
      knownSpeciesIds: undefined,
      knownAffixIds: KNOWN_AFFIX_IDS,
      knownRelicIds: KNOWN_RELIC_IDS,
    };
  }
}

export function isValidCodexSnapshot(
  value: unknown,
  knownSpeciesIds?: ReadonlySet<string>,
  knownAffixIds?: ReadonlySet<string>,
  extraAllowedSpeciesIds?: ReadonlySet<string>,
  extraSeenOnlySpeciesIds?: ReadonlySet<string>,
): value is CodexSnapshot {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, INTERNAL_VALID_CODEX_KEYS)) {
    return false;
  }
  try {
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

    const effectiveKnown = knownSpeciesIds ?? INTERNAL_KNOWN_SPECIES_IDS;
    const effectiveKnownAffixes = knownAffixIds ?? INTERNAL_KNOWN_AFFIX_IDS;
    let countedPacted = 0;
    let knownPactedCount = 0;
    let unknownEntryCount = 0;

    for (let i = 0; i < entryKeys.length; i += 1) {
      const key = entryKeys[i]!;
      if (!isValidNonEmptyId(key)) {
        return false;
      }
      const entry = Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
      if (!isPlainRecord(entry) || !hasOnlyAllowedKeys(entry, INTERNAL_VALID_CODEX_ENTRY_KEYS)) {
        return false;
      }
      const seenCount = entry['seenCount'];
      const pactedCount = entry['pactedCount'];
      const affixesSnap = snapshotValidSafeIdArray(entry['discoveredAffixes'], true);
      if (
        entry['speciesId'] !== key ||
        !isBoundedNonNegInt(seenCount) ||
        !isBoundedNonNegInt(pactedCount) ||
        pactedCount > seenCount ||
        affixesSnap === null ||
        !affixesSnap.every((affixId) => effectiveKnownAffixes.has(affixId))
      ) {
        return false;
      }
      const isBaseKnown = effectiveKnown.has(key);
      const isExtraAllowed =
        extraAllowedSpeciesIds !== undefined && extraAllowedSpeciesIds.has(key);
      const isExtraSeenOnly =
        extraSeenOnlySpeciesIds !== undefined &&
        extraSeenOnlySpeciesIds.has(key) &&
        pactedCount === 0;
      if (!isBaseKnown && !isExtraAllowed && !isExtraSeenOnly) {
        unknownEntryCount += 1;
      }
      if (pactedCount > 0) {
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
        totalSpeciesCount <= INTERNAL_KNOWN_SPECIES_IDS.size ||
        unknownEntryCount > totalSpeciesCount - INTERNAL_KNOWN_SPECIES_IDS.size ||
        knownPactedCount < INTERNAL_KNOWN_SPECIES_IDS.size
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
  } catch {
    return false;
  }
}

export function isValidHubLastRunSummary(value: unknown): value is HubLastRunSummary {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, INTERNAL_VALID_LAST_RUN_SUMMARY_KEYS)) {
    return false;
  }
  try {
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
  } catch {
    return false;
  }
}

export function isConsistentHubLastRunSummary(
  summary: HubLastRunSummary,
  codex: CodexSnapshot,
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet: ReadonlySet<string>,
): boolean {
  if (!isPlainRecord(summary) || !isPlainRecord(codex)) {
    return false;
  }
  try {
    if (runsAttempted < 1) {
      return false;
    }
    const outcome = summary['outcome'];
    const deathCause = summary['deathCause'];
    const floorReached = summary['floorReached'];
    const difficultyId = summary['difficultyId'];
    const codexBoundBefore = summary['codexBoundBefore'];
    if (outcome === 'victory' && (runsCompleted < 1 || deathCause !== null)) {
      return false;
    }
    if (typeof floorReached !== 'number' || !Number.isFinite(floorReached) || floorReached > bestFloor) {
      return false;
    }
    if (typeof difficultyId !== 'string' || !authDifficultySet.has(difficultyId)) {
      return false;
    }
    const entries = codex['entries'];
    if (!isPlainRecord(entries)) {
      return false;
    }
    const newlyPactedSnap = snapshotValidSafeIdArray(summary['newlyPactedSpeciesIds'], true);
    if (newlyPactedSnap === null) {
      return false;
    }
    for (let i = 0; i < newlyPactedSnap.length; i += 1) {
      const speciesId = newlyPactedSnap[i]!;
      const entry = Object.prototype.hasOwnProperty.call(entries, speciesId)
        ? entries[speciesId]
        : undefined;
      if (entry === undefined || !isPlainRecord(entry) || safeNonNegInt(entry['pactedCount']) < 1) {
        return false;
      }
    }
    if (
      codexBoundBefore !== undefined &&
      (typeof codexBoundBefore !== 'number' ||
        !Number.isFinite(codexBoundBefore) ||
        codexBoundBefore >
          Math.max(0, safeNonNegInt(codex['pactedSpeciesCount']) - newlyPactedSnap.length))
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isValidMetaUnlockNotice(value: unknown): value is MetaUnlockNotice {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, INTERNAL_VALID_META_UNLOCK_NOTICE_KEYS)) {
    return false;
  }
  try {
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
  } catch {
    return false;
  }
}

export function isValidMetaUnlockNotices(value: unknown): value is readonly MetaUnlockNotice[] {
  const len = readBoundedArrayLength(value, MAX_META_UNLOCK_NOTICES);
  if (len === null) {
    return false;
  }
  try {
    const list = value as readonly unknown[];
    const seenIds = new Set<string>();
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        return false;
      }
      const item = list[i];
      if (!isValidMetaUnlockNotice(item) || seenIds.has(item.id)) {
        return false;
      }
      seenIds.add(item.id);
    }
    return true;
  } catch {
    return false;
  }
}

export function isConsistentMetaUnlockNotice(
  notice: MetaUnlockNotice,
  authRuleById: ReadonlyMap<string, UnlockRuleDef>,
  authStarterSet: ReadonlySet<string>,
  authRelicSet: ReadonlySet<string>,
  authDifficultySet: ReadonlySet<string>,
): boolean {
  if (!isPlainRecord(notice)) {
    return false;
  }
  try {
    const id = notice['id'];
    const kind = notice['kind'];
    if (typeof id !== 'string') {
      return false;
    }
    const matchedRule = authRuleById.get(id);
    if (matchedRule === undefined || matchedRule.reward.kind !== kind) {
      return false;
    }
    if (kind === 'starter_species' && matchedRule.reward.kind === 'starter_species') {
      const speciesId = notice['speciesId'];
      return (
        typeof speciesId === 'string' &&
        speciesId === matchedRule.reward.speciesId &&
        authStarterSet.has(speciesId)
      );
    }
    if (kind === 'starting_relic' && matchedRule.reward.kind === 'starting_relic') {
      const relicId = notice['relicId'];
      return (
        typeof relicId === 'string' &&
        relicId === matchedRule.reward.relicId &&
        authRelicSet.has(relicId)
      );
    }
    if (kind === 'difficulty' && matchedRule.reward.kind === 'difficulty') {
      const difficultyId = notice['difficultyId'];
      return (
        typeof difficultyId === 'string' &&
        difficultyId === matchedRule.reward.difficultyId &&
        authDifficultySet.has(difficultyId)
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidMetaProgress(
  value: unknown,
  options?: ValidateMetaProgressOptions,
): value is MetaProgress {
  const snap = snapshotPlainMetaValue(value);
  if (!snap.ok || !isPlainRecord(snap.value)) {
    return false;
  }
  const target = snap.value;
  if (containsUnsafeOwnKey(target)) {
    return false;
  }
  try {
    const allowSavePayloadWrapper = options?.allowSavePayloadWrapper === true;
    const allowedKeys = allowSavePayloadWrapper
      ? VALID_META_SAVE_WRAPPER_KEYS
      : INTERNAL_VALID_META_PROGRESS_KEYS;
    if (!hasOnlyAllowedKeys(target, allowedKeys)) {
      return false;
    }
    if (allowSavePayloadWrapper) {
      const schemaVersion = target['schemaVersion'];
      const savedAt = target['savedAt'];
      const metaHash = target['metaHash'];
      const migratedFromVersion = target['migratedFromVersion'];
      if (
        (schemaVersion !== undefined &&
          schemaVersion !== SAVE_SCHEMA_VERSION_SUPPORTED &&
          schemaVersion !== META_SCHEMA_VERSION_SUPPORTED) ||
        (savedAt !== undefined && !isNonNegSafeInt(savedAt)) ||
        (metaHash !== undefined &&
          (typeof metaHash !== 'string' || !META_HASH_HEX_REGEX.test(metaHash))) ||
        (migratedFromVersion !== undefined &&
          migratedFromVersion !== SAVE_SCHEMA_VERSION_SUPPORTED)
      ) {
        return false;
      }
    }

    const resolvedKnown = tryResolveEffectiveKnownSets(options);
    if (resolvedKnown === null) {
      return false;
    }
    const { pack, knownSpeciesIds, knownAffixIds, knownRelicIds } = resolvedKnown;
    const codex = target['codex'];
    const unlockedRelicIds = target['unlockedRelicIds'];
    const bestFloor = target['bestFloor'];
    const runsCompleted = target['runsCompleted'];
    const runsAttempted = target['runsAttempted'];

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
    const authoritative = evaluateMetaProgress(baseMeta, pack);
    const authStarterSet = new Set(authoritative.unlockedStarterIds);
    const authRelicSet = new Set(authoritative.unlockedStartingRelicIds);
    const authDifficultySet = new Set(authoritative.unlockedDifficultyIds);
    const authRuleSet = new Set(authoritative.unlockedRuleIds);
    const authRuleById = buildUnlockedRuleMap(authoritative);

    const unlockedStarterIds = target['unlockedStarterIds'];
    if (unlockedStarterIds !== undefined) {
      if (
        !isValidSafeIdArray(unlockedStarterIds, true) ||
        unlockedStarterIds.some((id) => !authStarterSet.has(id))
      ) {
        return false;
      }
    }
    const unlockedStartingRelicIds = target['unlockedStartingRelicIds'];
    if (unlockedStartingRelicIds !== undefined) {
      if (
        !isValidSafeIdArray(unlockedStartingRelicIds, true) ||
        unlockedStartingRelicIds.some((id) => !authRelicSet.has(id))
      ) {
        return false;
      }
    }
    const unlockedDifficultyIds = target['unlockedDifficultyIds'];
    if (unlockedDifficultyIds !== undefined) {
      if (
        !isValidSafeIdArray(unlockedDifficultyIds, true) ||
        unlockedDifficultyIds.some((id) => !authDifficultySet.has(id))
      ) {
        return false;
      }
    }
    const unlockedRuleIds = target['unlockedRuleIds'];
    if (unlockedRuleIds !== undefined) {
      if (
        !isValidSafeIdArray(unlockedRuleIds, true) ||
        unlockedRuleIds.some((id) => !authRuleSet.has(id))
      ) {
        return false;
      }
    }

    const selectedStarterIds = target['selectedStarterIds'];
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
    const selectedStartingRelicId = target['selectedStartingRelicId'];
    if (selectedStartingRelicId !== undefined && selectedStartingRelicId !== null) {
      if (
        !isValidNonEmptyId(selectedStartingRelicId) ||
        !authRelicSet.has(selectedStartingRelicId)
      ) {
        return false;
      }
    }
    const selectedDifficultyId = target['selectedDifficultyId'];
    if (selectedDifficultyId !== undefined) {
      if (!isValidNonEmptyId(selectedDifficultyId) || !authDifficultySet.has(selectedDifficultyId)) {
        return false;
      }
    }

    const lastRunSummary = target['lastRunSummary'];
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

    const lastRunUnlocks = target['lastRunUnlocks'];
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

    const chronicle = target['chronicle'];
    if (chronicle !== undefined) {
      if (
        !isValidRunChronicle(chronicle) ||
        !isConsistentRunChronicle(
          chronicle,
          bestFloor,
          runsCompleted,
          runsAttempted,
          authDifficultySet,
        )
      ) {
        return false;
      }
    }

    const difficultyRecords = target['difficultyRecords'];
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
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Canonical Normalization & Monotonic Merge (`replace` / `merge`)
// ---------------------------------------------------------------------------

function cloneCodexSnapshotCanonical(
  codex: CodexSnapshot,
  authoritativeMinTotalSpecies = 0,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  const rawEntries = isSafePackContent(codex) ? safeReadProp(codex, 'entries') : undefined;
  let keys: string[] = [];
  if (isPlainRecord(rawEntries)) {
    try {
      const rawKeys = Object.keys(rawEntries);
      if (rawKeys.length <= MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS) {
        keys = rawKeys.sort(compareCodeUnits);
      }
    } catch {
      keys = [];
    }
  }
  let pactedSpeciesCount = 0;
  let entryCount = 0;
  for (let i = 0; i < keys.length; i += 1) {
    if (entryCount >= MAX_CODEX_ENTRIES) {
      break;
    }
    const key = keys[i]!;
    if (isUnsafeKey(key)) {
      continue;
    }
    let entry: unknown;
    try {
      entry = (rawEntries as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    if (isPlainRecord(entry)) {
      const rawAffixes = safeReadProp(entry, 'discoveredAffixes');
      const affixLen = readBoundedArrayLength(rawAffixes, MAX_SAFE_ID_LIST_SCAN);
      const copiedAffixes: string[] = [];
      if (affixLen !== null) {
        const list = rawAffixes as readonly unknown[];
        for (let j = 0; j < affixLen; j += 1) {
          try {
            if (Object.prototype.hasOwnProperty.call(list, j)) {
              const rawAffix = list[j];
              copiedAffixes.push(typeof rawAffix === 'string' ? rawAffix : '');
            }
          } catch {
            copiedAffixes.push('');
          }
        }
      } else {
        copiedAffixes.push('');
      }
      copiedAffixes.sort(compareCodeUnits);
      const rawSpeciesId = safeReadProp(entry, 'speciesId');
      const rawSeenCount = safeReadProp(entry, 'seenCount');
      const rawPactedCount = safeReadProp(entry, 'pactedCount');
      const cleanEntry: CodexEntry = {
        speciesId: typeof rawSpeciesId === 'string' ? rawSpeciesId : '',
        seenCount:
          typeof rawSeenCount === 'number' && Number.isFinite(rawSeenCount) ? rawSeenCount : -1,
        pactedCount:
          typeof rawPactedCount === 'number' && Number.isFinite(rawPactedCount)
            ? rawPactedCount
            : -1,
        discoveredAffixes: copiedAffixes,
      };
      entries[key] = cleanEntry;
      entryCount += 1;
      if (cleanEntry.pactedCount > 0) {
        pactedSpeciesCount += 1;
      }
    }
  }
  const totalSpeciesCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      safeNonNegInt(authoritativeMinTotalSpecies),
      safeNonNegInt(safeReadProp(codex, 'totalSpeciesCount')),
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
  const rawKeys = Object.keys(merged.entries);
  const sortedKeys =
    rawKeys.length <= MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS ? rawKeys.sort(compareCodeUnits) : [];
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
  const pack = isSafePackContent(content) ? content : CONTENT_PACK;
  const safeMeta = isPlainRecord(meta) ? meta : null;
  const codex = cloneCodexSnapshotCanonical(
    safeReadProp(safeMeta, 'codex') as CodexSnapshot,
    countSafePackSpecies(pack),
  );
  const rawUnlockedRelics = safeReadProp(safeMeta, 'unlockedRelicIds');
  const unlockedRelicsLen = readBoundedArrayLength(rawUnlockedRelics, MAX_SAFE_META_ARRAY_SCAN);
  const unlockedRelicIds: string[] = [];
  if (unlockedRelicsLen !== null) {
    const list = rawUnlockedRelics as readonly unknown[];
    for (let i = 0; i < unlockedRelicsLen; i += 1) {
      try {
        if (Object.prototype.hasOwnProperty.call(list, i)) {
          const rawRelic = list[i];
          unlockedRelicIds.push(typeof rawRelic === 'string' ? rawRelic : '');
        }
      } catch {
        unlockedRelicIds.push('');
      }
    }
  } else if (safeMeta !== null) {
    unlockedRelicIds.push('');
  }
  unlockedRelicIds.sort(compareCodeUnits);
  const rawBestFloor = safeReadProp(safeMeta, 'bestFloor');
  const rawRunsCompleted = safeReadProp(safeMeta, 'runsCompleted');
  const rawRunsAttempted = safeReadProp(safeMeta, 'runsAttempted');
  const bestFloor = typeof rawBestFloor === 'number' ? rawBestFloor : 0;
  const runsCompleted = typeof rawRunsCompleted === 'number' ? rawRunsCompleted : 0;
  const runsAttempted = typeof rawRunsAttempted === 'number' ? rawRunsAttempted : 0;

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
    safeReadProp(safeMeta, 'selectedStarterIds') as readonly string[] | undefined,
    unlockedStarterSet,
    defaultStarters,
  );
  const selectedStartingRelicId = resolveValidSelectedStartingRelicId(
    safeReadProp(safeMeta, 'selectedStartingRelicId') as string | null | undefined,
    unlockedRelicSet,
  );
  const selectedDifficultyId = resolveValidSelectedDifficultyId(
    safeReadProp(safeMeta, 'selectedDifficultyId') as string | undefined,
    unlockedDifficultySet,
  );
  const rawLastRunSummary = safeReadProp(safeMeta, 'lastRunSummary') as
    | HubLastRunSummary
    | null
    | undefined;
  let lastRunSummary: HubLastRunSummary | null = null;
  if (rawLastRunSummary !== undefined && rawLastRunSummary !== null) {
    const clonedSummary = cloneHubLastRunSummary(rawLastRunSummary);
    if (isValidHubLastRunSummary(clonedSummary)) {
      lastRunSummary = clonedSummary;
    }
  }
  const rawLastRunUnlocks = safeReadProp(safeMeta, 'lastRunUnlocks') as
    | readonly MetaUnlockNotice[]
    | undefined;
  const lastRunUnlocks =
    rawLastRunUnlocks !== undefined
      ? cloneMetaUnlockNotices(rawLastRunUnlocks).filter((n) => isValidMetaUnlockNotice(n))
      : [];
  const rawChronicle = safeReadProp(safeMeta, 'chronicle') as
    | readonly RunChronicleEntry[]
    | undefined;
  const normalizedChronicle =
    rawChronicle !== undefined
      ? cloneChronicleEntries(rawChronicle).filter((entry) => isValidChronicleEntry(entry))
      : undefined;
  const rawDifficultyRecords = safeReadProp(safeMeta, 'difficultyRecords');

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
    ...(normalizedChronicle !== undefined ? { chronicle: normalizedChronicle } : {}),
    ...(rawDifficultyRecords !== undefined && isPlainRecord(rawDifficultyRecords)
      ? { difficultyRecords: cloneDifficultyRecords(rawDifficultyRecords) }
      : {}),
  };
}

export function mergeMetaProgressMonotonic(
  existing: MetaProgress,
  incoming: MetaProgress,
  content?: ContentPack,
): MetaProgress {
  const pack = isSafePackContent(content) ? content : CONTENT_PACK;
  const safeExisting = isPlainRecord(existing) ? (existing as unknown as MetaProgress) : null;
  const safeIncoming = isPlainRecord(incoming) ? (incoming as unknown as MetaProgress) : null;
  const { knownSpeciesIds, knownAffixIds, knownRelicIds } = resolveEffectiveKnownSets({
    content: pack,
  });
  const effectiveKnownSpecies = knownSpeciesIds ?? INTERNAL_KNOWN_SPECIES_IDS;
  const allowForwardCompatUnknown = knownSpeciesIds === undefined;

  const existingCodex = safeReadProp(safeExisting, 'codex') as CodexSnapshot | undefined;
  const incomingCodex = safeReadProp(safeIncoming, 'codex') as CodexSnapshot | undefined;
  const authoritativeTotal = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      countSafePackSpecies(pack),
      safeNonNegInt(safeReadProp(existingCodex, 'totalSpeciesCount')),
      safeNonNegInt(safeReadProp(incomingCodex, 'totalSpeciesCount')),
    ),
  );
  const rawMergedCodex = mergeCodexMonotonic(
    existingCodex,
    incomingCodex as CodexSnapshot,
    authoritativeTotal,
    {
      ...(knownSpeciesIds !== undefined ? { knownSpeciesIds } : {}),
      knownAffixIds,
    },
  );
  const mergedCodex = finalizeMergedCodexSnapshot(
    rawMergedCodex,
    authoritativeTotal,
    effectiveKnownSpecies,
    allowForwardCompatUnknown,
  );

  const relicSet = new Set<string>();
  const addRelics = (list: unknown): void => {
    const len = readBoundedArrayLength(list, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return;
    }
    const arr = list as readonly unknown[];
    for (let i = 0; i < len; i += 1) {
      if (relicSet.size >= MAX_ID_ARRAY_LEN) {
        break;
      }
      let id: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          continue;
        }
        id = arr[i];
      } catch {
        continue;
      }
      if (isValidNonEmptyId(id) && knownRelicIds.has(id)) {
        relicSet.add(id);
      }
    }
  };
  addRelics(safeReadProp(safeExisting, 'unlockedRelicIds'));
  addRelics(safeReadProp(safeIncoming, 'unlockedRelicIds'));
  const unlockedRelicIds = Array.from(relicSet).sort(compareCodeUnits);

  // Pre-sanitize each side's chronicle & difficultyRecords against its OWN authoritative counters
  // and unlocked difficulties before merging so tampered locked-difficulty or runs===0 entries
  // can never inflate `bestFloor`, `runsCompleted`, `runsAttempted`, or forge difficulty unlocks.
  const existingEval = evaluateMetaProgress(safeExisting, pack);
  const incomingEval = evaluateMetaProgress(safeIncoming, pack);
  const existingBestFloor = Math.min(
    MAX_BEST_FLOOR,
    safeNonNegInt(safeReadProp(safeExisting, 'bestFloor')),
  );
  const existingCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeReadProp(safeExisting, 'runsCompleted')),
  );
  const existingAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(existingCompleted, safeNonNegInt(safeReadProp(safeExisting, 'runsAttempted'))),
  );
  const incomingBestFloor = Math.min(
    MAX_BEST_FLOOR,
    safeNonNegInt(safeReadProp(safeIncoming, 'bestFloor')),
  );
  const incomingCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeReadProp(safeIncoming, 'runsCompleted')),
  );
  const incomingAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(incomingCompleted, safeNonNegInt(safeReadProp(safeIncoming, 'runsAttempted'))),
  );

  const safeExistingDiff = sanitizeDifficultyRecordsForMeta(
    safeReadProp(safeExisting, 'difficultyRecords'),
    existingBestFloor,
    existingCompleted,
    existingAttempted,
    new Set(existingEval.unlockedDifficultyIds),
  );
  const safeIncomingDiff = sanitizeDifficultyRecordsForMeta(
    safeReadProp(safeIncoming, 'difficultyRecords'),
    incomingBestFloor,
    incomingCompleted,
    incomingAttempted,
    new Set(incomingEval.unlockedDifficultyIds),
  );
  const safeExistingChronicle = sanitizeChronicleForMeta(
    safeReadProp(safeExisting, 'chronicle'),
    existingBestFloor,
    existingCompleted,
    existingAttempted,
    new Set(existingEval.unlockedDifficultyIds),
  );
  const safeIncomingChronicle = sanitizeChronicleForMeta(
    safeReadProp(safeIncoming, 'chronicle'),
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

  const pickValidStarterSelection = (candidate: unknown): readonly string[] | null => {
    const len = readBoundedArrayLength(candidate, 3);
    if (len === null || len < 1) {
      return null;
    }
    const arr = candidate as readonly unknown[];
    const seen = new Set<string>();
    const picked: string[] = [];
    for (let i = 0; i < len; i += 1) {
      let id: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return null;
        }
        id = arr[i];
      } catch {
        return null;
      }
      if (!isValidNonEmptyId(id) || seen.has(id) || !authStarterSet.has(id)) {
        return null;
      }
      seen.add(id);
      picked.push(id);
    }
    return picked;
  };
  const selectedStarterIds =
    pickValidStarterSelection(safeReadProp(safeExisting, 'selectedStarterIds')) ??
    pickValidStarterSelection(safeReadProp(safeIncoming, 'selectedStarterIds')) ??
    [...defaultStarters];

  const selectedStartingRelicId =
    resolveValidSelectedStartingRelicId(
      safeReadProp(safeExisting, 'selectedStartingRelicId') as string | null | undefined,
      authRelicSet,
    ) ??
    resolveValidSelectedStartingRelicId(
      safeReadProp(safeIncoming, 'selectedStartingRelicId') as string | null | undefined,
      authRelicSet,
    );

  const rawExistingDiffId = safeReadProp(safeExisting, 'selectedDifficultyId');
  const existingDiffValid =
    typeof rawExistingDiffId === 'string' &&
    isValidNonEmptyId(rawExistingDiffId) &&
    authDifficultySet.has(rawExistingDiffId)
      ? rawExistingDiffId
      : null;
  const rawIncomingDiffId = safeReadProp(safeIncoming, 'selectedDifficultyId');
  const incomingDiffValid =
    typeof rawIncomingDiffId === 'string' &&
    isValidNonEmptyId(rawIncomingDiffId) &&
    authDifficultySet.has(rawIncomingDiffId)
      ? rawIncomingDiffId
      : null;
  const selectedDifficultyId = existingDiffValid ?? incomingDiffValid ?? 'standard';

  const pickConsistentSummary = (candidate: unknown): HubLastRunSummary | null => {
    if (candidate !== undefined && candidate !== null && isValidHubLastRunSummary(candidate)) {
      const cloned = cloneHubLastRunSummary(candidate);
      if (
        isValidHubLastRunSummary(cloned) &&
        isConsistentHubLastRunSummary(
          cloned,
          mergedCodex,
          bestFloor,
          runsCompleted,
          runsAttempted,
          authDifficultySet,
        )
      ) {
        return cloned;
      }
    }
    return null;
  };
  const lastRunSummary =
    pickConsistentSummary(safeReadProp(safeExisting, 'lastRunSummary')) ??
    pickConsistentSummary(safeReadProp(safeIncoming, 'lastRunSummary'));

  const mergedNotices: MetaUnlockNotice[] = [];
  const seenNoticeIds = new Set<string>();
  const addNotices = (list: unknown): void => {
    const len = readBoundedArrayLength(list, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return;
    }
    const arr = list as readonly unknown[];
    for (let i = 0; i < len; i += 1) {
      if (mergedNotices.length >= MAX_META_UNLOCK_NOTICES) {
        break;
      }
      let notice: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          continue;
        }
        notice = arr[i];
      } catch {
        continue;
      }
      if (!isValidMetaUnlockNotice(notice)) {
        continue;
      }
      const clonedNotice = cloneMetaUnlockNotices([notice])[0];
      if (
        clonedNotice !== undefined &&
        isValidMetaUnlockNotice(clonedNotice) &&
        !seenNoticeIds.has(clonedNotice.id) &&
        isConsistentMetaUnlockNotice(
          clonedNotice,
          authRuleById,
          authStarterSet,
          authRelicSet,
          authDifficultySet,
        )
      ) {
        seenNoticeIds.add(clonedNotice.id);
        mergedNotices.push(clonedNotice);
      }
    }
  };
  addNotices(safeReadProp(safeExisting, 'lastRunUnlocks'));
  addNotices(safeReadProp(safeIncoming, 'lastRunUnlocks'));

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
  if (typeof prefix !== 'string' || typeof payloadBase64Url !== 'string') {
    return '';
  }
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
  try {
    const contentOpt = options?.content;
    const metaSnap = snapshotPlainMetaValue(meta);
    if (!metaSnap.ok || !isPlainRecord(metaSnap.value)) {
      return { ok: false, reason: 'invalid_meta' };
    }
    const frozenMeta = metaSnap.value as unknown as MetaProgress;
    if (
      !isValidMetaProgress(frozenMeta, {
        content: contentOpt,
        allowSavePayloadWrapper: true,
      })
    ) {
      return { ok: false, reason: 'invalid_meta' };
    }
    const clean = normalizeValidatedMetaProgress(frozenMeta, contentOpt);
    if (
      !isValidMetaProgress(clean, {
        content: contentOpt,
        allowSavePayloadWrapper: false,
      })
    ) {
      return { ok: false, reason: 'invalid_meta' };
    }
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
  // Step 1: Type + hard DoS length cap before trimming or allocating
  if (typeof code !== 'string') {
    return { ok: false, reason: 'invalid_format' };
  }
  if (code.length > MAX_BACKUP_CODE_CHARS) {
    return { ok: false, reason: 'oversized' };
  }

  // Step 2: Trim surrounding whitespace/newlines and split 3 segments cleanly
  const trimmed = code.trim();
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

  let contentOpt: ContentPack | undefined;
  let mode: MetaBackupImportMode;
  try {
    contentOpt = options !== undefined && options !== null ? options.content : undefined;
    mode = options !== undefined && options !== null && options.mode === 'replace' ? 'replace' : 'merge';
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  // Step 6: Strict `isValidMetaProgress` + key whitelist + anti-tamper semantic checks
  if (
    !isValidMetaProgress(parsed, {
      content: contentOpt,
      allowSavePayloadWrapper: false,
    })
  ) {
    return { ok: false, reason: 'invalid_meta' };
  }

  let normalizedIncoming: MetaProgress;
  try {
    normalizedIncoming = normalizeValidatedMetaProgress(parsed, contentOpt);
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }

  if (mode === 'replace' || existingMeta === undefined) {
    if (
      !isValidMetaProgress(normalizedIncoming, {
        content: contentOpt,
        allowSavePayloadWrapper: false,
      })
    ) {
      return { ok: false, reason: 'invalid_meta' };
    }
    return {
      ok: true,
      mode,
      meta: normalizedIncoming,
    };
  }

  const existingSnap = snapshotPlainMetaValue(existingMeta);
  if (!existingSnap.ok || !isPlainRecord(existingSnap.value)) {
    return { ok: false, reason: 'invalid_meta' };
  }
  const frozenExisting = existingSnap.value as unknown as MetaProgress;
  if (
    !isValidMetaProgress(frozenExisting, {
      content: contentOpt,
      allowSavePayloadWrapper: true,
    })
  ) {
    return { ok: false, reason: 'invalid_meta' };
  }

  let merged: MetaProgress;
  try {
    const normalizedExisting = normalizeValidatedMetaProgress(frozenExisting, contentOpt);
    merged = mergeMetaProgressMonotonic(normalizedExisting, normalizedIncoming, contentOpt);
  } catch {
    return { ok: false, reason: 'invalid_meta' };
  }
  if (
    !isValidMetaProgress(merged, {
      content: contentOpt,
      allowSavePayloadWrapper: false,
    })
  ) {
    return { ok: false, reason: 'invalid_meta' };
  }
  return {
    ok: true,
    mode,
    meta: merged,
  };
}
