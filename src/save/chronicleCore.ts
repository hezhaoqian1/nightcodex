/**
 * Pure leaf primitives, Run Chronicle (夜行志), & Per-Difficulty Mastery Records
 * for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Strict leaf module of `src/save/**` (type-only import from `../sim/index`, zero runtime deps).
 * - Acyclic DAG order: `chronicleCore.ts` -> `progression.ts` -> `chronicle.ts` -> `storage.ts`.
 * - Single source of truth for bounded integer/key/record validators, Run Chronicle ordering,
 *   and Per-Difficulty Mastery sanitization shared across progression, backup, and storage layers.
 */

import type { RunState } from '../sim/index';

export const MAX_BEST_FLOOR = 1000 as const;
export const MAX_BOUNDED_RUN_INT = 1_000_000_000 as const;
export const MAX_ID_LENGTH = 128 as const;
export const MAX_ID_ARRAY_LEN = 256 as const;
export const MAX_RELICS = 256 as const;
export const MAX_CODEX_ENTRIES = 512 as const;
export const MIN_VALID_CODEX_TOTAL_SPECIES = 19 as const;
export const MAX_META_UNLOCK_NOTICES = 128 as const;
export const MAX_DEATH_CAUSE_LEN = 256 as const;
export const MAX_NOTICE_TITLE_LEN = 128 as const;
export const MAX_NOTICE_DETAIL_LEN = 512 as const;
export const MAX_SAFE_JSON_SCAN_DEPTH = 32 as const;
export const MAX_SAFE_META_ARRAY_SCAN = 4096 as const;
export const MAX_SAFE_ID_LIST_SCAN = 1024 as const;
const MAX_SAFE_UNSAFE_KEY_ARRAY_LEN = 65536 as const;

export const DIFFICULTY_IDS = ['standard', 'ashen', 'abyssal'] as const;
export type DifficultyId = (typeof DIFFICULTY_IDS)[number];

export type RunChronicleOutcome = 'victory' | 'defeat';

export const MAX_CHRONICLE_ENTRIES = 10 as const;
export const MAX_CHRONICLE_FLOOR = 5 as const;
export const MAX_CHRONICLE_PARTY_LEN = 4 as const;
export const MAX_CHRONICLE_RELICS_LEN = 32 as const;
export const MAX_CHRONICLE_ID_LEN = 64 as const;

export interface RunChronicleEntry {
  readonly runNumber: number;
  readonly seed: number;
  readonly difficulty: DifficultyId;
  readonly outcome: RunChronicleOutcome;
  readonly maxFloor: number;
  readonly turns: number;
  readonly defeatedCount: number;
  readonly bondedCount: number;
  readonly partySpeciesIds: readonly string[];
  readonly relicIds: readonly string[];
  readonly finalFoeSpeciesId?: string;
  readonly recordedOrder?: number;
}

export interface DifficultyClearRecord {
  readonly runs: number;
  readonly victories: number;
  readonly currentStreak: number;
  readonly bestStreak: number;
  readonly bestFloor: number;
  readonly fastestVictoryTurns?: number;
}

export type DifficultyRecordsMap = Readonly<Partial<Record<DifficultyId, DifficultyClearRecord>>>;

const DIFFICULTY_ID_SET: ReadonlySet<string> = new Set(DIFFICULTY_IDS);
const DIFFICULTY_RANK: Readonly<Record<DifficultyId, number>> = {
  standard: 0,
  ashen: 1,
  abyssal: 2,
};

const VALID_CHRONICLE_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'runNumber',
  'seed',
  'difficulty',
  'outcome',
  'maxFloor',
  'turns',
  'defeatedCount',
  'bondedCount',
  'partySpeciesIds',
  'relicIds',
  'finalFoeSpeciesId',
  'recordedOrder',
]);

const VALID_DIFFICULTY_RECORD_KEYS: ReadonlySet<string> = new Set([
  'runs',
  'victories',
  'currentStreak',
  'bestStreak',
  'bestFloor',
  'fastestVictoryTurns',
]);

const NON_SPECIES_DEATH_CAUSES: ReadonlySet<string> = new Set([
  'party_defeated',
  'battle_defeat',
  'passive_counter',
  'boss_ultimate',
  'corrode',
  'corrode_dot',
  'ember_dot',
  'ember_recoil',
  'self_hp_cost',
  'echo_dot',
  'echo_discharge',
  'pending_echo',
  'burn',
  'trap',
  'hazard',
]);

const SPECIES_ID_ASCII_REGEX = /^[a-z0-9][a-z0-9_-]*$/i;

// ---------------------------------------------------------------------------
// Shared Pure Primitive Guards (Single Source of Truth)
// ---------------------------------------------------------------------------

export function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return false;
  }
  return true;
}

export function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i += 1) {
    if (!allowed.has(keys[i]!)) {
      return false;
    }
  }
  return true;
}

export function readBoundedArrayLength(value: unknown, maxLen: number): number | null {
  if (typeof maxLen !== 'number' || !Number.isSafeInteger(maxLen) || maxLen < 0) {
    return null;
  }
  try {
    if (!Array.isArray(value)) {
      return null;
    }
    const len: unknown = value.length;
    if (
      typeof len !== 'number' ||
      !Number.isSafeInteger(len) ||
      len < 0 ||
      len > maxLen
    ) {
      return null;
    }
    return len === 0 ? 0 : len;
  } catch {
    return null;
  }
}

export function containsUnsafeOwnKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_SAFE_JSON_SCAN_DEPTH || typeof value !== 'object' || value === null) {
    return depth > MAX_SAFE_JSON_SCAN_DEPTH;
  }
  let isArr: boolean;
  try {
    if (
      Object.prototype.hasOwnProperty.call(value, '__proto__') ||
      Object.prototype.hasOwnProperty.call(value, 'constructor') ||
      Object.prototype.hasOwnProperty.call(value, 'prototype')
    ) {
      return true;
    }
    isArr = Array.isArray(value);
  } catch {
    return true;
  }
  if (isArr) {
    const len = readBoundedArrayLength(value, MAX_SAFE_UNSAFE_KEY_ARRAY_LEN);
    if (len === null) {
      return true;
    }
    const list = value as readonly unknown[];
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      if (containsUnsafeOwnKey(list[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (isUnsafeKey(key)) {
      return true;
    }
    if (containsUnsafeOwnKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

export function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
}

export function isNonNegSafeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 0;
}

export function isPositiveSafeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 1;
}

export function isBoundedNonNegInt(value: unknown, max: number = MAX_BOUNDED_RUN_INT): value is number {
  return isNonNegSafeInt(value) && value <= max;
}

export function isBoundedPositiveInt(value: unknown, max: number = MAX_BOUNDED_RUN_INT): value is number {
  return isPositiveSafeInt(value) && value <= max;
}

export function safeNonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))
    : 0;
}

export function isValidBoundedId(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLen &&
    value === value.trim() &&
    !isUnsafeKey(value)
  );
}

export function isValidNonEmptyId(value: unknown): value is string {
  return isValidBoundedId(value, MAX_ID_LENGTH);
}

export function isValidSafeIdArray(
  value: unknown,
  requireUnique = false,
  maxItems: number = MAX_ID_ARRAY_LEN,
  maxIdLen: number = MAX_ID_LENGTH,
): value is readonly string[] {
  const len = readBoundedArrayLength(value, maxItems);
  if (len === null) {
    return false;
  }
  const list = value as readonly unknown[];
  const seen = requireUnique ? new Set<string>() : null;
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(list, i)) {
      return false;
    }
    const item = list[i];
    if (!isValidBoundedId(item, maxIdLen)) {
      return false;
    }
    if (seen !== null) {
      if (seen.has(item)) {
        return false;
      }
      seen.add(item);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Chronicle & Per-Difficulty Mastery Validators / Sanitizers
// ---------------------------------------------------------------------------

export function isValidDifficultyId(value: unknown): value is DifficultyId {
  return typeof value === 'string' && DIFFICULTY_ID_SET.has(value);
}

export function isValidChronicleEntry(value: unknown): value is RunChronicleEntry {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_CHRONICLE_ENTRY_KEYS)) {
    return false;
  }
  const runNumber = value['runNumber'];
  const seed = value['seed'];
  const difficulty = value['difficulty'];
  const outcome = value['outcome'];
  const maxFloor = value['maxFloor'];
  const turns = value['turns'];
  const defeatedCount = value['defeatedCount'];
  const bondedCount = value['bondedCount'];
  const partySpeciesIds = value['partySpeciesIds'];
  const relicIds = value['relicIds'];
  const finalFoeSpeciesId = value['finalFoeSpeciesId'];
  const recordedOrder = value['recordedOrder'];

  if (
    !isBoundedPositiveInt(runNumber) ||
    !isNonNegSafeInt(seed) ||
    !isValidDifficultyId(difficulty) ||
    (outcome !== 'victory' && outcome !== 'defeat') ||
    !isBoundedPositiveInt(maxFloor, MAX_CHRONICLE_FLOOR) ||
    !isBoundedNonNegInt(turns) ||
    !isBoundedNonNegInt(defeatedCount) ||
    !isBoundedNonNegInt(bondedCount) ||
    !isValidSafeIdArray(partySpeciesIds, false, MAX_CHRONICLE_PARTY_LEN, MAX_CHRONICLE_ID_LEN) ||
    !isValidSafeIdArray(relicIds, false, MAX_CHRONICLE_RELICS_LEN, MAX_CHRONICLE_ID_LEN)
  ) {
    return false;
  }
  if (
    finalFoeSpeciesId !== undefined &&
    !isValidBoundedId(finalFoeSpeciesId, MAX_CHRONICLE_ID_LEN)
  ) {
    return false;
  }
  if (recordedOrder !== undefined && !isNonNegSafeInt(recordedOrder)) {
    return false;
  }
  return true;
}

export function isValidRunChronicle(value: unknown): value is readonly RunChronicleEntry[] {
  const len = readBoundedArrayLength(value, MAX_CHRONICLE_ENTRIES);
  if (len === null) {
    return false;
  }
  const list = value as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(list, i) || !isValidChronicleEntry(list[i])) {
      return false;
    }
  }
  return true;
}

export function isValidDifficultyClearRecord(value: unknown): value is DifficultyClearRecord {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_DIFFICULTY_RECORD_KEYS)) {
    return false;
  }
  const runs = value['runs'];
  const victories = value['victories'];
  const currentStreak = value['currentStreak'];
  const bestStreak = value['bestStreak'];
  const bestFloor = value['bestFloor'];
  const fastestVictoryTurns = value['fastestVictoryTurns'];

  // Every recorded difficulty entry MUST represent at least 1 real run (`runs >= 1`)
  // so zero-run entries can never bypass locked-difficulty checks or forge `bestFloor`.
  if (
    !isBoundedPositiveInt(runs) ||
    !isBoundedNonNegInt(victories) ||
    victories > runs ||
    !isBoundedNonNegInt(currentStreak) ||
    !isBoundedNonNegInt(bestStreak) ||
    currentStreak > bestStreak ||
    bestStreak > victories ||
    !isBoundedPositiveInt(bestFloor, MAX_CHRONICLE_FLOOR)
  ) {
    return false;
  }
  if (victories === 0) {
    return fastestVictoryTurns === undefined;
  }
  if (fastestVictoryTurns !== undefined && !isBoundedNonNegInt(fastestVictoryTurns)) {
    return false;
  }
  return true;
}

export function isValidDifficultyRecords(value: unknown): value is DifficultyRecordsMap {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length > DIFFICULTY_IDS.length) {
    return false;
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (!isValidDifficultyId(key)) {
      return false;
    }
    const record = Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
    if (!isValidDifficultyClearRecord(record)) {
      return false;
    }
  }
  return true;
}

export function isConsistentRunChronicle(
  chronicle: readonly RunChronicleEntry[],
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet?: ReadonlySet<string>,
): boolean {
  if (chronicle.length > 0 && runsAttempted < 1) {
    return false;
  }
  for (let i = 0; i < chronicle.length; i += 1) {
    const entry = chronicle[i]!;
    if (entry.maxFloor > bestFloor) {
      return false;
    }
    if (entry.outcome === 'victory' && runsCompleted < 1) {
      return false;
    }
    if (authDifficultySet !== undefined && !authDifficultySet.has(entry.difficulty)) {
      return false;
    }
  }
  return true;
}

export function isConsistentDifficultyRecords(
  records: DifficultyRecordsMap,
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet?: ReadonlySet<string>,
): boolean {
  let totalRuns = 0;
  let totalVictories = 0;
  for (const diff of DIFFICULTY_IDS) {
    const rec = Object.prototype.hasOwnProperty.call(records, diff) ? records[diff] : undefined;
    if (rec === undefined) {
      continue;
    }
    if (!isBoundedPositiveInt(rec.runs) || rec.bestFloor > bestFloor) {
      return false;
    }
    if (authDifficultySet !== undefined && !authDifficultySet.has(diff)) {
      return false;
    }
    totalRuns += rec.runs;
    totalVictories += rec.victories;
    if (totalRuns > runsAttempted || totalVictories > runsCompleted) {
      return false;
    }
  }
  return true;
}

function cloneBoundedChronicleIdArray(value: unknown, maxLen: number): readonly string[] {
  const len = readBoundedArrayLength(value, maxLen);
  if (len === null) {
    // Fail-closed invalid sentinel so post-clone `isValidChronicleEntry` rejects TOCTOU-flipped arrays.
    return [''];
  }
  const list = value as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(list, i)) {
      out.push('');
      continue;
    }
    out.push(list[i] as string);
  }
  return out;
}

export function cloneChronicleEntry(entry: RunChronicleEntry): RunChronicleEntry {
  return {
    runNumber: entry.runNumber,
    seed: entry.seed,
    difficulty: entry.difficulty,
    outcome: entry.outcome,
    maxFloor: entry.maxFloor,
    turns: entry.turns,
    defeatedCount: entry.defeatedCount,
    bondedCount: entry.bondedCount,
    partySpeciesIds: cloneBoundedChronicleIdArray(entry.partySpeciesIds, MAX_CHRONICLE_PARTY_LEN),
    relicIds: cloneBoundedChronicleIdArray(entry.relicIds, MAX_CHRONICLE_RELICS_LEN),
    ...(entry.finalFoeSpeciesId !== undefined ? { finalFoeSpeciesId: entry.finalFoeSpeciesId } : {}),
    ...(entry.recordedOrder !== undefined ? { recordedOrder: entry.recordedOrder } : {}),
  };
}

export function cloneChronicleEntries(
  entries: readonly RunChronicleEntry[],
): readonly RunChronicleEntry[] {
  const len = readBoundedArrayLength(entries, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return [];
  }
  const limit = Math.min(len, MAX_CHRONICLE_ENTRIES);
  const out: RunChronicleEntry[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(entries, i)) {
      continue;
    }
    out.push(cloneChronicleEntry(entries[i]!));
  }
  return out;
}

export function cloneDifficultyClearRecord(record: DifficultyClearRecord): DifficultyClearRecord {
  return {
    runs: record.runs,
    victories: record.victories,
    currentStreak: record.currentStreak,
    bestStreak: record.bestStreak,
    bestFloor: record.bestFloor,
    ...(record.victories > 0 && record.fastestVictoryTurns !== undefined
      ? { fastestVictoryTurns: record.fastestVictoryTurns }
      : {}),
  };
}

export function cloneDifficultyRecords(records: DifficultyRecordsMap): DifficultyRecordsMap {
  const cloned: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
  for (const diff of DIFFICULTY_IDS) {
    const rec = Object.prototype.hasOwnProperty.call(records, diff) ? records[diff] : undefined;
    if (rec !== undefined) {
      cloned[diff] = cloneDifficultyClearRecord(rec);
    }
  }
  return cloned;
}

export function sanitizeChronicleForMeta(
  candidate: unknown,
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet?: ReadonlySet<string>,
): readonly RunChronicleEntry[] | undefined {
  if (candidate === undefined) {
    return undefined;
  }
  const len = readBoundedArrayLength(candidate, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return undefined;
  }
  if (runsAttempted < 1) {
    return [];
  }
  const list = candidate as readonly unknown[];
  const clean: RunChronicleEntry[] = [];
  for (let i = 0; i < len; i += 1) {
    if (clean.length >= MAX_CHRONICLE_ENTRIES) {
      break;
    }
    if (!Object.prototype.hasOwnProperty.call(list, i)) {
      continue;
    }
    const item = list[i];
    if (!isValidChronicleEntry(item)) {
      continue;
    }
    if (item.maxFloor > bestFloor) {
      continue;
    }
    if (item.outcome === 'victory' && runsCompleted < 1) {
      continue;
    }
    if (authDifficultySet !== undefined && !authDifficultySet.has(item.difficulty)) {
      continue;
    }
    const cloned = cloneChronicleEntry(item);
    if (
      !isValidChronicleEntry(cloned) ||
      cloned.maxFloor > bestFloor ||
      (cloned.outcome === 'victory' && runsCompleted < 1) ||
      (authDifficultySet !== undefined && !authDifficultySet.has(cloned.difficulty))
    ) {
      continue;
    }
    clean.push(cloned);
  }
  return clean;
}

export function sanitizeDifficultyRecordsForMeta(
  candidate: unknown,
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet?: ReadonlySet<string>,
): DifficultyRecordsMap | undefined {
  if (candidate === undefined || !isPlainRecord(candidate)) {
    return undefined;
  }
  const clean: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
  if (bestFloor < 1 || runsAttempted < 1) {
    return clean;
  }
  let usedRuns = 0;
  let usedVictories = 0;
  const maxAllowedFloor = Math.max(1, Math.min(MAX_CHRONICLE_FLOOR, bestFloor));

  for (const diff of DIFFICULTY_IDS) {
    const raw = Object.prototype.hasOwnProperty.call(candidate, diff) ? candidate[diff] : undefined;
    if (!isValidDifficultyClearRecord(raw)) {
      continue;
    }
    if (authDifficultySet !== undefined && !authDifficultySet.has(diff)) {
      continue;
    }
    const remainingRuns = Math.max(0, runsAttempted - usedRuns);
    const remainingVictories = Math.max(0, runsCompleted - usedVictories);
    const clampedRuns = Math.min(raw.runs, remainingRuns);
    // Never emit a `runs === 0` entry when earlier difficulties exhaust `runsAttempted`.
    if (clampedRuns < 1) {
      continue;
    }
    const clampedVictories = Math.min(raw.victories, clampedRuns, remainingVictories);
    const clampedBestStreak = Math.min(raw.bestStreak, clampedVictories);
    const clampedCurrentStreak = Math.min(raw.currentStreak, clampedBestStreak);
    const clampedBestFloor = Math.max(1, Math.min(maxAllowedFloor, raw.bestFloor));
    usedRuns += clampedRuns;
    usedVictories += clampedVictories;

    clean[diff] = {
      runs: clampedRuns,
      victories: clampedVictories,
      currentStreak: clampedCurrentStreak,
      bestStreak: clampedBestStreak,
      bestFloor: clampedBestFloor,
      ...(clampedVictories > 0 && raw.fastestVictoryTurns !== undefined
        ? { fastestVictoryTurns: raw.fastestVictoryTurns }
        : {}),
    };
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Pure Chronicle & Difficulty Record Builders / Updaters / Comparators / Merge
// ---------------------------------------------------------------------------

export function recordRunChronicleEntry(
  prevChronicle: readonly RunChronicleEntry[] | undefined,
  entry: RunChronicleEntry,
): readonly RunChronicleEntry[] {
  const prevValid: RunChronicleEntry[] = [];
  const prevLen = readBoundedArrayLength(prevChronicle, MAX_SAFE_META_ARRAY_SCAN);
  if (prevLen !== null) {
    const list = prevChronicle as readonly unknown[];
    for (let i = 0; i < prevLen; i += 1) {
      if (prevValid.length >= MAX_CHRONICLE_ENTRIES) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      const item = list[i];
      if (isValidChronicleEntry(item)) {
        const cloned = cloneChronicleEntry(item);
        if (isValidChronicleEntry(cloned)) {
          prevValid.push(cloned);
        }
      }
    }
  }
  const nextEntry = cloneChronicleEntry(entry);
  if (!isValidChronicleEntry(nextEntry)) {
    return prevValid.slice(0, MAX_CHRONICLE_ENTRIES);
  }
  return [nextEntry, ...prevValid].slice(0, MAX_CHRONICLE_ENTRIES);
}

export function updateDifficultyRecords(
  prevRecords: DifficultyRecordsMap | undefined,
  update: {
    readonly difficulty: DifficultyId;
    readonly outcome: RunChronicleOutcome;
    readonly maxFloor: number;
    readonly turns: number;
  },
  bounds?: {
    readonly maxTotalRuns?: number;
    readonly maxTotalVictories?: number;
  },
): DifficultyRecordsMap {
  const next: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
  if (prevRecords !== undefined && isPlainRecord(prevRecords)) {
    for (const diff of DIFFICULTY_IDS) {
      const existing = Object.prototype.hasOwnProperty.call(prevRecords, diff)
        ? prevRecords[diff]
        : undefined;
      if (isValidDifficultyClearRecord(existing)) {
        next[diff] = cloneDifficultyClearRecord(existing);
      }
    }
  }
  const diff: DifficultyId = isValidDifficultyId(update.difficulty)
    ? update.difficulty
    : 'standard';
  const maxTotalRuns = Math.min(
    MAX_BOUNDED_RUN_INT,
    bounds?.maxTotalRuns !== undefined && isNonNegSafeInt(bounds.maxTotalRuns)
      ? bounds.maxTotalRuns
      : MAX_BOUNDED_RUN_INT,
  );
  const maxTotalVictories = Math.min(
    maxTotalRuns,
    bounds?.maxTotalVictories !== undefined && isNonNegSafeInt(bounds.maxTotalVictories)
      ? bounds.maxTotalVictories
      : MAX_BOUNDED_RUN_INT,
  );

  let otherRuns = 0;
  let otherVictories = 0;
  for (const other of DIFFICULTY_IDS) {
    if (other === diff) {
      continue;
    }
    const rec = next[other];
    if (rec !== undefined) {
      otherRuns += rec.runs;
      otherVictories += rec.victories;
    }
  }

  const runsBudget = Math.max(0, maxTotalRuns - otherRuns);
  if (runsBudget < 1) {
    // Global MAX_BOUNDED_RUN_INT budget across other difficulties is saturated;
    // do not insert a zero-run or overflowing entry that would violate aggregate sum bounds.
    return cloneDifficultyRecords(next);
  }

  const victoriesBudget = Math.max(0, maxTotalVictories - otherVictories);
  const clampedFloor = Math.max(
    1,
    Math.min(MAX_CHRONICLE_FLOOR, Math.floor(safeNonNegInt(update.maxFloor) || 1)),
  );
  const safeTurns = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(update.turns));
  const isVictory = update.outcome === 'victory';
  const prev = next[diff];

  const runs = Math.min(runsBudget, (prev?.runs ?? 0) + 1);
  const victories = Math.min(runs, victoriesBudget, (prev?.victories ?? 0) + (isVictory ? 1 : 0));
  const currentStreak = isVictory ? Math.min(victories, (prev?.currentStreak ?? 0) + 1) : 0;
  const bestStreak = Math.min(victories, Math.max(prev?.bestStreak ?? 0, currentStreak));
  const bestFloor = prev !== undefined ? Math.max(prev.bestFloor, clampedFloor) : clampedFloor;

  let fastestVictoryTurns: number | undefined;
  if (victories > 0) {
    if (isVictory) {
      fastestVictoryTurns =
        prev?.fastestVictoryTurns !== undefined
          ? Math.min(prev.fastestVictoryTurns, safeTurns)
          : safeTurns;
    } else {
      fastestVictoryTurns = prev?.fastestVictoryTurns;
    }
  }

  next[diff] = {
    runs,
    victories,
    currentStreak,
    bestStreak,
    bestFloor,
    ...(fastestVictoryTurns !== undefined ? { fastestVictoryTurns } : {}),
  };

  return cloneDifficultyRecords(next);
}

function chronicleEntryFingerprint(entry: RunChronicleEntry): string {
  return JSON.stringify([
    entry.runNumber,
    entry.seed,
    entry.difficulty,
    entry.outcome,
    entry.maxFloor,
    entry.turns,
    entry.defeatedCount,
    entry.bondedCount,
    entry.partySpeciesIds,
    entry.relicIds,
    entry.finalFoeSpeciesId ?? null,
    entry.recordedOrder ?? null,
  ]);
}

/**
 * Mathematical strict total order (irreflexive, antisymmetric, transitive) for Run Chronicle entries.
 * Compares a single pure lexicographic key tuple per entry without cross-entry fallback branches:
 * `(recordedOrder ?? -1 desc, runNumber desc, seed desc, maxFloor desc, victory before defeat,
 *   turns asc, difficulty rank desc, canonical JSON fingerprint asc)`.
 */
export function compareChronicleNewestFirst(a: RunChronicleEntry, b: RunChronicleEntry): number {
  const aOrder = a.recordedOrder ?? -1;
  const bOrder = b.recordedOrder ?? -1;
  if (aOrder !== bOrder) {
    return aOrder > bOrder ? -1 : 1;
  }
  if (a.runNumber !== b.runNumber) {
    return a.runNumber > b.runNumber ? -1 : 1;
  }
  if (a.seed !== b.seed) {
    return a.seed > b.seed ? -1 : 1;
  }
  if (a.maxFloor !== b.maxFloor) {
    return a.maxFloor > b.maxFloor ? -1 : 1;
  }
  if (a.outcome !== b.outcome) {
    return a.outcome === 'victory' ? -1 : 1;
  }
  if (a.turns !== b.turns) {
    return a.turns < b.turns ? -1 : 1;
  }
  if (a.difficulty !== b.difficulty) {
    return DIFFICULTY_RANK[a.difficulty] > DIFFICULTY_RANK[b.difficulty] ? -1 : 1;
  }
  return compareCodeUnits(chronicleEntryFingerprint(a), chronicleEntryFingerprint(b));
}

export function mergeChronicleEntries(
  existing: readonly RunChronicleEntry[] | undefined,
  incoming: readonly RunChronicleEntry[] | undefined,
): readonly RunChronicleEntry[] | undefined {
  if (existing === undefined && incoming === undefined) {
    return undefined;
  }
  const seen = new Set<string>();
  const combined: RunChronicleEntry[] = [];
  const pushValid = (list: readonly RunChronicleEntry[] | undefined): void => {
    const listLen = readBoundedArrayLength(list, MAX_SAFE_META_ARRAY_SCAN);
    if (listLen === null) {
      return;
    }
    const arr = list as readonly unknown[];
    for (let i = 0; i < listLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(arr, i)) {
        continue;
      }
      const item = arr[i];
      if (!isValidChronicleEntry(item)) {
        continue;
      }
      const cloned = cloneChronicleEntry(item);
      if (!isValidChronicleEntry(cloned)) {
        continue;
      }
      const key = chronicleEntryFingerprint(cloned);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      combined.push(cloned);
    }
  };
  pushValid(existing);
  pushValid(incoming);
  combined.sort(compareChronicleNewestFirst);
  return combined.slice(0, MAX_CHRONICLE_ENTRIES);
}

export function mergeDifficultyRecords(
  existing: DifficultyRecordsMap | undefined,
  incoming: DifficultyRecordsMap | undefined,
): DifficultyRecordsMap | undefined {
  if (existing === undefined && incoming === undefined) {
    return undefined;
  }
  const merged: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
  for (const diff of DIFFICULTY_IDS) {
    const a =
      existing !== undefined &&
      isPlainRecord(existing) &&
      Object.prototype.hasOwnProperty.call(existing, diff) &&
      isValidDifficultyClearRecord(existing[diff])
        ? existing[diff]
        : undefined;
    const b =
      incoming !== undefined &&
      isPlainRecord(incoming) &&
      Object.prototype.hasOwnProperty.call(incoming, diff) &&
      isValidDifficultyClearRecord(incoming[diff])
        ? incoming[diff]
        : undefined;
    if (a === undefined && b === undefined) {
      continue;
    }
    if (a === undefined && b !== undefined) {
      merged[diff] = cloneDifficultyClearRecord(b);
      continue;
    }
    if (a !== undefined && b === undefined) {
      merged[diff] = cloneDifficultyClearRecord(a);
      continue;
    }
    if (a !== undefined && b !== undefined) {
      const victories = Math.min(MAX_BOUNDED_RUN_INT, Math.max(a.victories, b.victories));
      const runs = Math.min(MAX_BOUNDED_RUN_INT, Math.max(1, victories, a.runs, b.runs));
      const bestStreak = Math.min(victories, Math.max(a.bestStreak, b.bestStreak));
      const currentStreak = Math.min(bestStreak, Math.max(a.currentStreak, b.currentStreak));
      const bestFloor = Math.max(
        1,
        Math.min(MAX_CHRONICLE_FLOOR, Math.max(a.bestFloor, b.bestFloor)),
      );
      let fastestVictoryTurns: number | undefined;
      if (victories > 0) {
        if (a.fastestVictoryTurns !== undefined && b.fastestVictoryTurns !== undefined) {
          fastestVictoryTurns = Math.min(a.fastestVictoryTurns, b.fastestVictoryTurns);
        } else {
          fastestVictoryTurns = a.fastestVictoryTurns ?? b.fastestVictoryTurns;
        }
      }
      merged[diff] = {
        runs,
        victories,
        currentStreak,
        bestStreak,
        bestFloor,
        ...(fastestVictoryTurns !== undefined ? { fastestVictoryTurns } : {}),
      };
    }
  }
  return cloneDifficultyRecords(merged);
}

export function buildChronicleEntryFromRunState(
  terminalState: RunState,
  params: {
    readonly runNumber: number;
    readonly difficulty: DifficultyId;
    readonly floorReached: number;
    readonly recordedOrder?: number;
    readonly knownSpeciesIds?: ReadonlySet<string>;
  },
): RunChronicleEntry {
  const rawStats = isPlainRecord(terminalState.stats) ? terminalState.stats : null;
  const seed =
    typeof terminalState.seed === 'number' && Number.isFinite(terminalState.seed)
      ? (terminalState.seed | 0) >>> 0
      : 0;
  const outcome: RunChronicleOutcome = terminalState.phase === 'victory' ? 'victory' : 'defeat';
  const maxFloor = Math.max(
    1,
    Math.min(MAX_CHRONICLE_FLOOR, safeNonNegInt(params.floorReached) || 1),
  );
  const turns = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      safeNonNegInt(terminalState.tick),
      safeNonNegInt(rawStats !== null ? rawStats['stepsTaken'] : 0),
    ),
  );
  const defeatedCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(rawStats !== null ? rawStats['battlesWon'] : 0),
  );
  const bondedCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(rawStats !== null ? rawStats['pactsSucceeded'] : 0),
  );

  const partySpeciesIds: string[] = [];
  const rawPartyMembers = terminalState.party?.members;
  const partyMembersLen = readBoundedArrayLength(rawPartyMembers, MAX_SAFE_META_ARRAY_SCAN);
  if (partyMembersLen !== null) {
    const members = rawPartyMembers as readonly (typeof terminalState.party.members[number] | undefined)[];
    for (let i = 0; i < partyMembersLen; i += 1) {
      if (partySpeciesIds.length >= MAX_CHRONICLE_PARTY_LEN) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(members, i)) {
        continue;
      }
      const rawSpecies = members[i]?.speciesId;
      if (typeof rawSpecies === 'string') {
        const trimmed = rawSpecies.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
          partySpeciesIds.push(trimmed);
        }
      }
    }
  }

  const relicIds: string[] = [];
  const rawRelics = terminalState.relics;
  const relicsLen = readBoundedArrayLength(rawRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (relicsLen !== null) {
    const relics = rawRelics as readonly (typeof terminalState.relics[number] | undefined)[];
    for (let i = 0; i < relicsLen; i += 1) {
      if (relicIds.length >= MAX_CHRONICLE_RELICS_LEN) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(relics, i)) {
        continue;
      }
      const rawId = relics[i]?.id;
      if (typeof rawId === 'string') {
        const trimmed = rawId.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN) && !relicIds.includes(trimmed)) {
          relicIds.push(trimmed);
        }
      }
    }
  }

  let finalFoeSpeciesId: string | undefined;
  const battleEnemies = terminalState.battle?.enemies;
  const battleEnemiesLen = readBoundedArrayLength(battleEnemies, MAX_SAFE_META_ARRAY_SCAN);
  if (
    battleEnemiesLen !== null &&
    battleEnemiesLen > 0 &&
    Object.prototype.hasOwnProperty.call(battleEnemies, 0)
  ) {
    const candidate = (battleEnemies as readonly { readonly speciesId?: unknown }[])[0]?.speciesId;
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
        finalFoeSpeciesId = trimmed;
      }
    }
  }
  const rawEncounters = terminalState.dungeon?.encounters;
  const encountersLen = readBoundedArrayLength(rawEncounters, MAX_SAFE_META_ARRAY_SCAN);
  if (
    finalFoeSpeciesId === undefined &&
    outcome === 'defeat' &&
    rawStats !== null &&
    typeof rawStats['deathCause'] === 'string'
  ) {
    const trimmed = rawStats['deathCause'].trim();
    if (
      isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN) &&
      SPECIES_ID_ASCII_REGEX.test(trimmed) &&
      !NON_SPECIES_DEATH_CAUSES.has(trimmed)
    ) {
      const knownInPack =
        params.knownSpeciesIds === undefined || params.knownSpeciesIds.has(trimmed);
      const seenInCodex =
        isPlainRecord(terminalState.codex?.entries) &&
        Object.prototype.hasOwnProperty.call(terminalState.codex.entries, trimmed);
      let presentInFloor = false;
      if (encountersLen !== null) {
        const encList = rawEncounters as readonly unknown[];
        for (let i = 0; i < encountersLen; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(encList, i)) {
            continue;
          }
          const enc = encList[i];
          if (isPlainRecord(enc) && enc['speciesId'] === trimmed) {
            presentInFloor = true;
            break;
          }
        }
      }
      if (knownInPack || seenInCodex || presentInFloor) {
        finalFoeSpeciesId = trimmed;
      }
    }
  }
  if (
    finalFoeSpeciesId === undefined &&
    outcome === 'defeat' &&
    encountersLen !== null &&
    isPlainRecord(terminalState.dungeon?.playerPos)
  ) {
    const px = terminalState.dungeon.playerPos['x'];
    const py = terminalState.dungeon.playerPos['y'];
    if (isSafeInt(px) && isSafeInt(py)) {
      const encList = rawEncounters as readonly unknown[];
      let bestDist = 2;
      let bestSpeciesId: string | undefined;
      for (let i = 0; i < encountersLen; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(encList, i)) {
          continue;
        }
        const enc = encList[i];
        if (
          !isPlainRecord(enc) ||
          enc['resolved'] === true ||
          !isPlainRecord(enc['pos']) ||
          !isSafeInt(enc['pos']['x']) ||
          !isSafeInt(enc['pos']['y'])
        ) {
          continue;
        }
        const dist = Math.abs(enc['pos']['x'] - px) + Math.abs(enc['pos']['y'] - py);
        if (dist < bestDist && typeof enc['speciesId'] === 'string') {
          bestDist = dist;
          bestSpeciesId = enc['speciesId'];
        }
      }
      if (bestSpeciesId !== undefined) {
        const trimmed = bestSpeciesId.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
          finalFoeSpeciesId = trimmed;
        }
      }
    }
  }
  if (finalFoeSpeciesId === undefined && encountersLen !== null) {
    const encList = rawEncounters as readonly unknown[];
    for (let i = 0; i < encountersLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(encList, i)) {
        continue;
      }
      const enc = encList[i];
      if (isPlainRecord(enc) && enc['tier'] === 'boss' && typeof enc['speciesId'] === 'string') {
        const trimmed = enc['speciesId'].trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
          finalFoeSpeciesId = trimmed;
        }
        break;
      }
    }
  }

  const runNumber = Math.max(
    1,
    Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(params.runNumber) || 1),
  );
  const recordedOrder =
    params.recordedOrder !== undefined && isNonNegSafeInt(params.recordedOrder)
      ? params.recordedOrder
      : undefined;

  return {
    runNumber,
    seed,
    difficulty: isValidDifficultyId(params.difficulty) ? params.difficulty : 'standard',
    outcome,
    maxFloor,
    turns,
    defeatedCount,
    bondedCount,
    partySpeciesIds,
    relicIds,
    ...(finalFoeSpeciesId !== undefined ? { finalFoeSpeciesId } : {}),
    ...(recordedOrder !== undefined ? { recordedOrder } : {}),
  };
}
