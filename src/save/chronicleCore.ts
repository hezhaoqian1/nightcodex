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
export const MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS = 8192 as const;
const MAX_SAFE_UNSAFE_KEY_NODES = 200_000 as const;
const MAX_SAFE_META_SNAPSHOT_NODES = 200_000 as const;
const MAX_SAFE_META_SNAPSHOT_STRING_LEN = 524_288 as const;

export const DIFFICULTY_IDS = Object.freeze(['standard', 'ashen', 'abyssal'] as const);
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
const DIFFICULTY_RANK: Readonly<Record<DifficultyId, number>> = Object.freeze({
  standard: 0,
  ashen: 1,
  abyssal: 2,
});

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

const READ_FAILED = Symbol('read_failed');

const INVALID_CHRONICLE_ENTRY_SENTINEL: RunChronicleEntry = {
  runNumber: 0,
  seed: 0,
  difficulty: 'standard',
  outcome: 'defeat',
  maxFloor: 0,
  turns: 0,
  defeatedCount: 0,
  bondedCount: 0,
  partySpeciesIds: [''],
  relicIds: [''],
};

const INVALID_DIFFICULTY_RECORD_SENTINEL: DifficultyClearRecord = {
  runs: 0,
  victories: 0,
  currentStreak: 0,
  bestStreak: 0,
  bestFloor: 0,
};

function safeReadProp(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safeReadOwnIndex(list: readonly unknown[], index: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(list, index)) {
      return READ_FAILED;
    }
    return list[index];
  } catch {
    return READ_FAILED;
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    if (Array.isArray(value)) {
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
  } catch {
    return false;
  }
}

export function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  if (typeof record !== 'object' || record === null) {
    return false;
  }
  try {
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i += 1) {
      if (!allowed.has(keys[i]!)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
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

function scanUnsafeOwnKey(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  cleanSubtreeHeight: Map<object, number>,
  budget: { nodes: number },
): number {
  if (
    typeof depth !== 'number' ||
    !Number.isSafeInteger(depth) ||
    depth < 0 ||
    depth > MAX_SAFE_JSON_SCAN_DEPTH
  ) {
    return -1;
  }
  if (typeof value !== 'object' || value === null) {
    return 0;
  }
  const obj = value as object;
  if (ancestors.has(obj)) {
    return -1;
  }
  const cachedHeight = cleanSubtreeHeight.get(obj);
  if (cachedHeight !== undefined) {
    return depth + cachedHeight > MAX_SAFE_JSON_SCAN_DEPTH ? -1 : cachedHeight;
  }
  budget.nodes += 1;
  if (budget.nodes > MAX_SAFE_UNSAFE_KEY_NODES) {
    return -1;
  }
  let isArr: boolean;
  try {
    if (
      Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
      Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
      Object.prototype.hasOwnProperty.call(obj, 'prototype')
    ) {
      return -1;
    }
    const proto: unknown = Object.getPrototypeOf(obj);
    isArr = Array.isArray(obj);
    if (isArr && proto !== Array.prototype) {
      return -1;
    }
  } catch {
    return -1;
  }
  if (isArr) {
    const len = readBoundedArrayLength(obj, MAX_SAFE_UNSAFE_KEY_ARRAY_LEN);
    if (len === null) {
      return -1;
    }
  }
  let names: string[];
  try {
    names = Object.getOwnPropertyNames(obj);
  } catch {
    return -1;
  }
  if (!isArr && names.length > MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS) {
    return -1;
  }
  budget.nodes += names.length;
  if (budget.nodes > MAX_SAFE_UNSAFE_KEY_NODES) {
    return -1;
  }
  ancestors.add(obj);
  let maxChildHeight = 0;
  try {
    for (let i = 0; i < names.length; i += 1) {
      const key = names[i]!;
      if (isArr && key === 'length') {
        continue;
      }
      if (isUnsafeKey(key)) {
        return -1;
      }
      let desc: PropertyDescriptor | undefined;
      try {
        desc = Object.getOwnPropertyDescriptor(obj, key);
      } catch {
        return -1;
      }
      if (desc === undefined) {
        continue;
      }
      if (desc.get !== undefined || desc.set !== undefined) {
        return -1;
      }
      let propVal: unknown = desc.value;
      if (desc.enumerable === true) {
        try {
          const liveVal = (obj as Record<string, unknown>)[key];
          if (!Object.is(liveVal, desc.value)) {
            return -1;
          }
          propVal = liveVal;
        } catch {
          return -1;
        }
      }
      const childHeight = scanUnsafeOwnKey(
        propVal,
        depth + 1,
        ancestors,
        cleanSubtreeHeight,
        budget,
      );
      if (childHeight < 0) {
        return -1;
      }
      if (childHeight + 1 > maxChildHeight) {
        maxChildHeight = childHeight + 1;
      }
    }
  } finally {
    ancestors.delete(obj);
  }
  cleanSubtreeHeight.set(obj, maxChildHeight);
  return maxChildHeight;
}

export function containsUnsafeOwnKey(value: unknown, depth = 0): boolean {
  return (
    scanUnsafeOwnKey(value, depth, new Set<object>(), new Map<object, number>(), { nodes: 0 }) < 0
  );
}

const ARRAY_INDEX_KEY_RE = /^(0|[1-9]\d*)$/;

interface MetaSnapshotMemoEntry {
  readonly value: unknown;
  readonly height: number;
}

type MetaSnapshotNodeResult =
  | { readonly ok: true; readonly value: unknown; readonly height: number }
  | { readonly ok: false };

function snapshotPlainMetaNode(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  memo: Map<object, MetaSnapshotMemoEntry>,
  budget: { nodes: number },
): MetaSnapshotNodeResult {
  if (value === null || value === undefined) {
    return { ok: true, value, height: -1 };
  }
  const t = typeof value;
  if (t === 'boolean') {
    return { ok: true, value, height: -1 };
  }
  if (t === 'number') {
    return Number.isFinite(value) ? { ok: true, value, height: -1 } : { ok: false };
  }
  if (t === 'string') {
    return (value as string).length <= MAX_SAFE_META_SNAPSHOT_STRING_LEN
      ? { ok: true, value, height: -1 }
      : { ok: false };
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
  const cached = memo.get(obj);
  if (cached !== undefined) {
    if (depth + cached.height > MAX_SAFE_JSON_SCAN_DEPTH) {
      return { ok: false };
    }
    return { ok: true, value: cached.value, height: cached.height };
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
    const proto: unknown = Object.getPrototypeOf(obj);
    if (isArr) {
      if (proto !== Array.prototype) {
        return { ok: false };
      }
    } else if (proto !== Object.prototype && proto !== null) {
      return { ok: false };
    }
  } catch {
    return { ok: false };
  }

  if (isArr) {
    const len = readBoundedArrayLength(obj, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return { ok: false };
    }
    budget.nodes += len + 1;
    if (budget.nodes > MAX_SAFE_META_SNAPSHOT_NODES) {
      return { ok: false };
    }
    let ownNames: string[];
    try {
      ownNames = Object.getOwnPropertyNames(obj);
    } catch {
      return { ok: false };
    }
    // Dense arrays have exact own property names: '0'..'len-1' plus 'length'
    if (ownNames.length !== len + 1) {
      return { ok: false };
    }
    for (let i = 0; i < ownNames.length; i += 1) {
      const k = ownNames[i]!;
      if (k === 'length') {
        continue;
      }
      if (!ARRAY_INDEX_KEY_RE.test(k)) {
        return { ok: false };
      }
      const idx = Number(k);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= len) {
        return { ok: false };
      }
    }
    ancestors.add(obj);
    let maxChildHeight = 0;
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
        let liveVal: unknown;
        try {
          liveVal = (obj as readonly unknown[])[i];
        } catch {
          return { ok: false };
        }
        if (!Object.is(liveVal, desc.value)) {
          return { ok: false };
        }
        const child = snapshotPlainMetaNode(liveVal, depth + 1, ancestors, memo, budget);
        if (!child.ok) {
          return { ok: false };
        }
        if (child.height + 1 > maxChildHeight) {
          maxChildHeight = child.height + 1;
        }
        out[i] = child.value;
      }
      Object.freeze(out);
      memo.set(obj, { value: out, height: maxChildHeight });
      return { ok: true, value: out, height: maxChildHeight };
    } finally {
      ancestors.delete(obj);
    }
  }

  let names: string[];
  try {
    names = Object.getOwnPropertyNames(obj);
  } catch {
    return { ok: false };
  }
  if (names.length > MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS) {
    return { ok: false };
  }
  budget.nodes += names.length + 1;
  if (budget.nodes > MAX_SAFE_META_SNAPSHOT_NODES) {
    return { ok: false };
  }
  ancestors.add(obj);
  let maxChildHeight = 0;
  try {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < names.length; i += 1) {
      const key = names[i]!;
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
        desc.get !== undefined ||
        desc.set !== undefined ||
        desc.enumerable !== true
      ) {
        return { ok: false };
      }
      let liveVal: unknown;
      try {
        liveVal = (obj as Record<string, unknown>)[key];
      } catch {
        return { ok: false };
      }
      if (!Object.is(liveVal, desc.value)) {
        return { ok: false };
      }
      const child = snapshotPlainMetaNode(liveVal, depth + 1, ancestors, memo, budget);
      if (!child.ok) {
        return { ok: false };
      }
      if (child.height + 1 > maxChildHeight) {
        maxChildHeight = child.height + 1;
      }
      out[key] = child.value;
    }
    Object.freeze(out);
    memo.set(obj, { value: out, height: maxChildHeight });
    return { ok: true, value: out, height: maxChildHeight };
  } finally {
    ancestors.delete(obj);
  }
}

export function snapshotPlainMetaValue(
  value: unknown,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const res = snapshotPlainMetaNode(
    value,
    0,
    new Set<object>(),
    new Map<object, MetaSnapshotMemoEntry>(),
    { nodes: 0 },
  );
  return res.ok ? { ok: true, value: res.value } : { ok: false };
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

export function snapshotValidSafeIdArray(
  value: unknown,
  requireUnique = false,
  maxItems: number = MAX_ID_ARRAY_LEN,
  maxIdLen: number = MAX_ID_LENGTH,
): readonly string[] | null {
  const len = readBoundedArrayLength(value, maxItems);
  if (len === null) {
    return null;
  }
  const list = value as readonly unknown[];
  const seen = requireUnique ? new Set<string>() : null;
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(list, i);
    if (item === READ_FAILED || !isValidBoundedId(item, maxIdLen)) {
      return null;
    }
    if (seen !== null) {
      if (seen.has(item)) {
        return null;
      }
      seen.add(item);
    }
    out.push(item);
  }
  return out;
}

export function isValidSafeIdArray(
  value: unknown,
  requireUnique = false,
  maxItems: number = MAX_ID_ARRAY_LEN,
  maxIdLen: number = MAX_ID_LENGTH,
): value is readonly string[] {
  return snapshotValidSafeIdArray(value, requireUnique, maxItems, maxIdLen) !== null;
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
  try {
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
  } catch {
    return false;
  }
}

export function isValidRunChronicle(value: unknown): value is readonly RunChronicleEntry[] {
  const len = readBoundedArrayLength(value, MAX_CHRONICLE_ENTRIES);
  if (len === null) {
    return false;
  }
  const list = value as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(list, i);
    if (item === READ_FAILED || !isValidChronicleEntry(item)) {
      return false;
    }
  }
  return true;
}

export function isValidDifficultyClearRecord(value: unknown): value is DifficultyClearRecord {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_DIFFICULTY_RECORD_KEYS)) {
    return false;
  }
  try {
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
  } catch {
    return false;
  }
}

export function isValidDifficultyRecords(value: unknown): value is DifficultyRecordsMap {
  if (!isPlainRecord(value)) {
    return false;
  }
  try {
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
  } catch {
    return false;
  }
}

export function isConsistentRunChronicle(
  chronicle: readonly RunChronicleEntry[],
  bestFloor: number,
  runsCompleted: number,
  runsAttempted: number,
  authDifficultySet?: ReadonlySet<string>,
): boolean {
  const len = readBoundedArrayLength(chronicle, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return false;
  }
  if (len > 0 && runsAttempted < 1) {
    return false;
  }
  const list = chronicle as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    const rawEntry = safeReadOwnIndex(list, i);
    if (rawEntry === READ_FAILED || !isPlainRecord(rawEntry)) {
      return false;
    }
    try {
      const maxFloor = rawEntry['maxFloor'];
      const outcome = rawEntry['outcome'];
      const difficulty = rawEntry['difficulty'];
      if (typeof maxFloor !== 'number' || !Number.isFinite(maxFloor) || maxFloor > bestFloor) {
        return false;
      }
      if (outcome === 'victory' && runsCompleted < 1) {
        return false;
      }
      if (
        authDifficultySet !== undefined &&
        (typeof difficulty !== 'string' || !authDifficultySet.has(difficulty))
      ) {
        return false;
      }
    } catch {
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
  if (!isPlainRecord(records)) {
    return false;
  }
  let totalRuns = 0;
  let totalVictories = 0;
  for (const diff of DIFFICULTY_IDS) {
    let rec: unknown;
    try {
      rec = Object.prototype.hasOwnProperty.call(records, diff) ? records[diff] : undefined;
    } catch {
      return false;
    }
    if (rec === undefined) {
      continue;
    }
    if (!isPlainRecord(rec)) {
      return false;
    }
    try {
      const runs = rec['runs'];
      const recBestFloor = rec['bestFloor'];
      const victories = rec['victories'];
      if (
        !isBoundedPositiveInt(runs) ||
        typeof recBestFloor !== 'number' ||
        !Number.isFinite(recBestFloor) ||
        recBestFloor > bestFloor ||
        !isBoundedNonNegInt(victories)
      ) {
        return false;
      }
      if (authDifficultySet !== undefined && !authDifficultySet.has(diff)) {
        return false;
      }
      totalRuns += runs;
      totalVictories += victories;
      if (totalRuns > runsAttempted || totalVictories > runsCompleted) {
        return false;
      }
    } catch {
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
    const item = safeReadOwnIndex(list, i);
    if (item === READ_FAILED || typeof item !== 'string') {
      out.push('');
      continue;
    }
    out.push(item);
  }
  return out;
}

export function cloneChronicleEntry(entry: RunChronicleEntry): RunChronicleEntry {
  if (!isPlainRecord(entry)) {
    return INVALID_CHRONICLE_ENTRY_SENTINEL;
  }
  try {
    const runNumber = entry.runNumber;
    const seed = entry.seed;
    const difficulty = entry.difficulty;
    const outcome = entry.outcome;
    const maxFloor = entry.maxFloor;
    const turns = entry.turns;
    const defeatedCount = entry.defeatedCount;
    const bondedCount = entry.bondedCount;
    const partySpeciesIds = cloneBoundedChronicleIdArray(
      entry.partySpeciesIds,
      MAX_CHRONICLE_PARTY_LEN,
    );
    const relicIds = cloneBoundedChronicleIdArray(entry.relicIds, MAX_CHRONICLE_RELICS_LEN);
    const finalFoeSpeciesId = entry.finalFoeSpeciesId;
    const recordedOrder = entry.recordedOrder;
    return {
      runNumber,
      seed,
      difficulty,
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
  } catch {
    return INVALID_CHRONICLE_ENTRY_SENTINEL;
  }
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
    let item: RunChronicleEntry;
    try {
      if (!Object.prototype.hasOwnProperty.call(entries, i)) {
        continue;
      }
      item = entries[i]!;
    } catch {
      out.push(INVALID_CHRONICLE_ENTRY_SENTINEL);
      continue;
    }
    out.push(cloneChronicleEntry(item));
  }
  return out;
}

export function cloneDifficultyClearRecord(record: DifficultyClearRecord): DifficultyClearRecord {
  if (!isPlainRecord(record)) {
    return INVALID_DIFFICULTY_RECORD_SENTINEL;
  }
  try {
    const runs = record.runs;
    const victories = record.victories;
    const currentStreak = record.currentStreak;
    const bestStreak = record.bestStreak;
    const bestFloor = record.bestFloor;
    const fastestVictoryTurns = record.fastestVictoryTurns;
    return {
      runs,
      victories,
      currentStreak,
      bestStreak,
      bestFloor,
      ...(victories > 0 && fastestVictoryTurns !== undefined
        ? { fastestVictoryTurns }
        : {}),
    };
  } catch {
    return INVALID_DIFFICULTY_RECORD_SENTINEL;
  }
}

export function cloneDifficultyRecords(records: DifficultyRecordsMap): DifficultyRecordsMap {
  if (!isPlainRecord(records)) {
    return {};
  }
  const cloned: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
  for (const diff of DIFFICULTY_IDS) {
    let rec: unknown;
    try {
      rec = Object.prototype.hasOwnProperty.call(records, diff) ? records[diff] : undefined;
    } catch {
      continue;
    }
    if (rec !== undefined) {
      const clonedRec = cloneDifficultyClearRecord(rec as DifficultyClearRecord);
      if (isValidDifficultyClearRecord(clonedRec)) {
        cloned[diff] = clonedRec;
      }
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
    const item = safeReadOwnIndex(list, i);
    if (item === READ_FAILED || !isValidChronicleEntry(item)) {
      continue;
    }
    let passesPreCheck = false;
    try {
      passesPreCheck =
        item.maxFloor <= bestFloor &&
        !(item.outcome === 'victory' && runsCompleted < 1) &&
        (authDifficultySet === undefined || authDifficultySet.has(item.difficulty));
    } catch {
      passesPreCheck = false;
    }
    if (!passesPreCheck) {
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
    let raw: unknown;
    try {
      raw = Object.prototype.hasOwnProperty.call(candidate, diff) ? candidate[diff] : undefined;
    } catch {
      continue;
    }
    if (!isValidDifficultyClearRecord(raw)) {
      continue;
    }
    if (authDifficultySet !== undefined) {
      let diffAllowed = false;
      try {
        diffAllowed = authDifficultySet.has(diff) === true;
      } catch {
        diffAllowed = false;
      }
      if (!diffAllowed) {
        continue;
      }
    }
    try {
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
      const emitted: DifficultyClearRecord = {
        runs: clampedRuns,
        victories: clampedVictories,
        currentStreak: clampedCurrentStreak,
        bestStreak: clampedBestStreak,
        bestFloor: clampedBestFloor,
        ...(clampedVictories > 0 && raw.fastestVictoryTurns !== undefined
          ? { fastestVictoryTurns: raw.fastestVictoryTurns }
          : {}),
      };
      if (!isValidDifficultyClearRecord(emitted)) {
        continue;
      }
      usedRuns += emitted.runs;
      usedVictories += emitted.victories;
      clean[diff] = emitted;
    } catch {
      continue;
    }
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
      const item = safeReadOwnIndex(list, i);
      if (item !== READ_FAILED && isValidChronicleEntry(item)) {
        const cloned = cloneChronicleEntry(item);
        if (isValidChronicleEntry(cloned)) {
          prevValid.push(cloned);
        }
      }
    }
  }
  if (!isValidChronicleEntry(entry)) {
    return prevValid.slice(0, MAX_CHRONICLE_ENTRIES);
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
      let existing: unknown;
      try {
        existing = Object.prototype.hasOwnProperty.call(prevRecords, diff)
          ? prevRecords[diff]
          : undefined;
      } catch {
        continue;
      }
      if (isValidDifficultyClearRecord(existing)) {
        const clonedExisting = cloneDifficultyClearRecord(existing);
        if (isValidDifficultyClearRecord(clonedExisting)) {
          next[diff] = clonedExisting;
        }
      }
    }
  }
  let rawUpdateDifficulty: unknown;
  let rawUpdateOutcome: unknown;
  let rawUpdateMaxFloor: unknown;
  let rawUpdateTurns: unknown;
  try {
    if (typeof update !== 'object' || update === null || Array.isArray(update)) {
      return cloneDifficultyRecords(next);
    }
    rawUpdateDifficulty = update.difficulty;
    rawUpdateOutcome = update.outcome;
    rawUpdateMaxFloor = update.maxFloor;
    rawUpdateTurns = update.turns;
  } catch {
    return cloneDifficultyRecords(next);
  }
  const diff: DifficultyId = isValidDifficultyId(rawUpdateDifficulty)
    ? rawUpdateDifficulty
    : 'standard';
  const rawMaxTotalRuns = safeReadProp(bounds, 'maxTotalRuns');
  const rawMaxTotalVictories = safeReadProp(bounds, 'maxTotalVictories');
  const maxTotalRuns = Math.min(
    MAX_BOUNDED_RUN_INT,
    rawMaxTotalRuns !== undefined && isNonNegSafeInt(rawMaxTotalRuns)
      ? rawMaxTotalRuns
      : MAX_BOUNDED_RUN_INT,
  );
  const maxTotalVictories = Math.min(
    maxTotalRuns,
    rawMaxTotalVictories !== undefined && isNonNegSafeInt(rawMaxTotalVictories)
      ? rawMaxTotalVictories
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
    Math.min(MAX_CHRONICLE_FLOOR, Math.floor(safeNonNegInt(rawUpdateMaxFloor) || 1)),
  );
  const safeTurns = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(rawUpdateTurns));
  const isVictory = rawUpdateOutcome === 'victory';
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

interface SafeChronicleSortKey {
  readonly valid: boolean;
  readonly recordedOrder: number;
  readonly runNumber: number;
  readonly seed: number;
  readonly maxFloor: number;
  readonly outcomeRank: number;
  readonly turns: number;
  readonly difficultyRank: number;
  readonly fingerprint: string;
}

const INVALID_CHRONICLE_SORT_KEY: SafeChronicleSortKey = Object.freeze({
  valid: false,
  recordedOrder: -1,
  runNumber: -1,
  seed: -1,
  maxFloor: -1,
  outcomeRank: 0,
  turns: Number.MAX_SAFE_INTEGER,
  difficultyRank: -1,
  fingerprint: '',
});

function safeReadChronicleSortField(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') {
    return READ_FAILED;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return READ_FAILED;
  }
}

function readSafeSortStringArray(value: unknown): readonly string[] | null {
  const len = readBoundedArrayLength(value, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return null;
  }
  const arr = value as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(arr, i);
    if (item === READ_FAILED || typeof item !== 'string') {
      return null;
    }
    out.push(item);
  }
  return out;
}

function extractChronicleSortKey(entry: unknown): SafeChronicleSortKey {
  if (entry === null || typeof entry !== 'object') {
    return INVALID_CHRONICLE_SORT_KEY;
  }
  const rawRecordedOrder = safeReadChronicleSortField(entry, 'recordedOrder');
  const rawRunNumber = safeReadChronicleSortField(entry, 'runNumber');
  const rawSeed = safeReadChronicleSortField(entry, 'seed');
  const rawDifficulty = safeReadChronicleSortField(entry, 'difficulty');
  const rawOutcome = safeReadChronicleSortField(entry, 'outcome');
  const rawMaxFloor = safeReadChronicleSortField(entry, 'maxFloor');
  const rawTurns = safeReadChronicleSortField(entry, 'turns');
  const rawDefeatedCount = safeReadChronicleSortField(entry, 'defeatedCount');
  const rawBondedCount = safeReadChronicleSortField(entry, 'bondedCount');
  const rawPartySpeciesIds = safeReadChronicleSortField(entry, 'partySpeciesIds');
  const rawRelicIds = safeReadChronicleSortField(entry, 'relicIds');
  const rawFinalFoeSpeciesId = safeReadChronicleSortField(entry, 'finalFoeSpeciesId');

  if (
    rawRecordedOrder === READ_FAILED ||
    rawRunNumber === READ_FAILED ||
    rawSeed === READ_FAILED ||
    rawDifficulty === READ_FAILED ||
    rawOutcome === READ_FAILED ||
    rawMaxFloor === READ_FAILED ||
    rawTurns === READ_FAILED ||
    rawDefeatedCount === READ_FAILED ||
    rawBondedCount === READ_FAILED ||
    rawPartySpeciesIds === READ_FAILED ||
    rawRelicIds === READ_FAILED ||
    rawFinalFoeSpeciesId === READ_FAILED
  ) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  if (
    typeof rawRunNumber !== 'number' ||
    !Number.isFinite(rawRunNumber) ||
    typeof rawSeed !== 'number' ||
    !Number.isFinite(rawSeed) ||
    typeof rawMaxFloor !== 'number' ||
    !Number.isFinite(rawMaxFloor) ||
    typeof rawTurns !== 'number' ||
    !Number.isFinite(rawTurns) ||
    typeof rawDefeatedCount !== 'number' ||
    !Number.isFinite(rawDefeatedCount) ||
    typeof rawBondedCount !== 'number' ||
    !Number.isFinite(rawBondedCount)
  ) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  if (
    rawRecordedOrder !== undefined &&
    rawRecordedOrder !== null &&
    (typeof rawRecordedOrder !== 'number' || !Number.isFinite(rawRecordedOrder))
  ) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  if (
    rawFinalFoeSpeciesId !== undefined &&
    rawFinalFoeSpeciesId !== null &&
    typeof rawFinalFoeSpeciesId !== 'string'
  ) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  if (rawOutcome !== 'victory' && rawOutcome !== 'defeat') {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  if (
    typeof rawDifficulty !== 'string' ||
    !Object.prototype.hasOwnProperty.call(DIFFICULTY_RANK, rawDifficulty)
  ) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  const partySpeciesIds = readSafeSortStringArray(rawPartySpeciesIds);
  const relicIds = readSafeSortStringArray(rawRelicIds);
  if (partySpeciesIds === null || relicIds === null) {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  let fingerprint: string;
  try {
    fingerprint = JSON.stringify([
      rawRunNumber,
      rawSeed,
      rawDifficulty,
      rawOutcome,
      rawMaxFloor,
      rawTurns,
      rawDefeatedCount,
      rawBondedCount,
      partySpeciesIds,
      relicIds,
      rawFinalFoeSpeciesId ?? null,
      rawRecordedOrder ?? null,
    ]);
  } catch {
    return INVALID_CHRONICLE_SORT_KEY;
  }

  return {
    valid: true,
    recordedOrder: rawRecordedOrder ?? -1,
    runNumber: rawRunNumber,
    seed: rawSeed,
    maxFloor: rawMaxFloor,
    outcomeRank: rawOutcome === 'victory' ? 2 : 1,
    turns: rawTurns,
    difficultyRank: DIFFICULTY_RANK[rawDifficulty as DifficultyId],
    fingerprint,
  };
}

/**
 * Mathematical strict total order (irreflexive, antisymmetric, transitive) for Run Chronicle entries.
 * Compares a single pure lexicographic key tuple per entry without cross-entry fallback branches:
 * `(valid before invalid, recordedOrder ?? -1 desc, runNumber desc, seed desc, maxFloor desc,
 *   victory before defeat, turns asc, difficulty rank desc, canonical JSON fingerprint asc)`.
 */
export function compareChronicleNewestFirst(a: RunChronicleEntry, b: RunChronicleEntry): number {
  const keyA = extractChronicleSortKey(a);
  const keyB = extractChronicleSortKey(b);
  if (keyA.valid !== keyB.valid) {
    return keyA.valid ? -1 : 1;
  }
  if (!keyA.valid) {
    return 0;
  }
  if (keyA.recordedOrder !== keyB.recordedOrder) {
    return keyA.recordedOrder > keyB.recordedOrder ? -1 : 1;
  }
  if (keyA.runNumber !== keyB.runNumber) {
    return keyA.runNumber > keyB.runNumber ? -1 : 1;
  }
  if (keyA.seed !== keyB.seed) {
    return keyA.seed > keyB.seed ? -1 : 1;
  }
  if (keyA.maxFloor !== keyB.maxFloor) {
    return keyA.maxFloor > keyB.maxFloor ? -1 : 1;
  }
  if (keyA.outcomeRank !== keyB.outcomeRank) {
    return keyA.outcomeRank > keyB.outcomeRank ? -1 : 1;
  }
  if (keyA.turns !== keyB.turns) {
    return keyA.turns < keyB.turns ? -1 : 1;
  }
  if (keyA.difficultyRank !== keyB.difficultyRank) {
    return keyA.difficultyRank > keyB.difficultyRank ? -1 : 1;
  }
  return compareCodeUnits(keyA.fingerprint, keyB.fingerprint);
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
      const item = safeReadOwnIndex(arr, i);
      if (item === READ_FAILED || !isValidChronicleEntry(item)) {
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

function readValidClonedDifficultyRecord(
  records: DifficultyRecordsMap | undefined,
  diff: DifficultyId,
): DifficultyClearRecord | undefined {
  if (records === undefined || !isPlainRecord(records)) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = Object.prototype.hasOwnProperty.call(records, diff) ? records[diff] : undefined;
  } catch {
    return undefined;
  }
  if (!isValidDifficultyClearRecord(raw)) {
    return undefined;
  }
  const cloned = cloneDifficultyClearRecord(raw);
  return isValidDifficultyClearRecord(cloned) ? cloned : undefined;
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
    const a = readValidClonedDifficultyRecord(existing, diff);
    const b = readValidClonedDifficultyRecord(incoming, diff);
    if (a === undefined && b === undefined) {
      continue;
    }
    if (a === undefined && b !== undefined) {
      merged[diff] = b;
      continue;
    }
    if (a !== undefined && b === undefined) {
      merged[diff] = a;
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
  const rawStatsVal = safeReadProp(terminalState, 'stats');
  const rawStats = isPlainRecord(rawStatsVal) ? rawStatsVal : null;
  const rawSeed = safeReadProp(terminalState, 'seed');
  const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? (rawSeed | 0) >>> 0 : 0;
  const outcome: RunChronicleOutcome =
    safeReadProp(terminalState, 'phase') === 'victory' ? 'victory' : 'defeat';
  const maxFloor = Math.max(
    1,
    Math.min(MAX_CHRONICLE_FLOOR, safeNonNegInt(safeReadProp(params, 'floorReached')) || 1),
  );
  const turns = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      safeNonNegInt(safeReadProp(terminalState, 'tick')),
      safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'stepsTaken') : 0),
    ),
  );
  const defeatedCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'battlesWon') : 0),
  );
  const bondedCount = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'pactsSucceeded') : 0),
  );

  const partySpeciesIds: string[] = [];
  const rawParty = safeReadProp(terminalState, 'party');
  const rawPartyMembers = safeReadProp(rawParty, 'members');
  const partyMembersLen = readBoundedArrayLength(rawPartyMembers, MAX_SAFE_META_ARRAY_SCAN);
  if (partyMembersLen !== null) {
    const members = rawPartyMembers as readonly unknown[];
    for (let i = 0; i < partyMembersLen; i += 1) {
      if (partySpeciesIds.length >= MAX_CHRONICLE_PARTY_LEN) {
        break;
      }
      const member = safeReadOwnIndex(members, i);
      if (member === READ_FAILED) {
        continue;
      }
      const rawSpecies = safeReadProp(member, 'speciesId');
      if (typeof rawSpecies === 'string') {
        const trimmed = rawSpecies.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
          partySpeciesIds.push(trimmed);
        }
      }
    }
  }

  const relicIds: string[] = [];
  const rawRelics = safeReadProp(terminalState, 'relics');
  const relicsLen = readBoundedArrayLength(rawRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (relicsLen !== null) {
    const relics = rawRelics as readonly unknown[];
    for (let i = 0; i < relicsLen; i += 1) {
      if (relicIds.length >= MAX_CHRONICLE_RELICS_LEN) {
        break;
      }
      const relic = safeReadOwnIndex(relics, i);
      if (relic === READ_FAILED) {
        continue;
      }
      const rawId = safeReadProp(relic, 'id');
      if (typeof rawId === 'string') {
        const trimmed = rawId.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN) && !relicIds.includes(trimmed)) {
          relicIds.push(trimmed);
        }
      }
    }
  }

  let finalFoeSpeciesId: string | undefined;
  const rawBattle = safeReadProp(terminalState, 'battle');
  const battleEnemies = safeReadProp(rawBattle, 'enemies');
  const battleEnemiesLen = readBoundedArrayLength(battleEnemies, MAX_SAFE_META_ARRAY_SCAN);
  if (battleEnemiesLen !== null && battleEnemiesLen > 0) {
    const firstEnemy = safeReadOwnIndex(battleEnemies as readonly unknown[], 0);
    const candidate = firstEnemy !== READ_FAILED ? safeReadProp(firstEnemy, 'speciesId') : undefined;
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
        finalFoeSpeciesId = trimmed;
      }
    }
  }
  const rawDungeon = safeReadProp(terminalState, 'dungeon');
  const rawEncounters = safeReadProp(rawDungeon, 'encounters');
  const encountersLen = readBoundedArrayLength(rawEncounters, MAX_SAFE_META_ARRAY_SCAN);
  const rawDeathCause = rawStats !== null ? safeReadProp(rawStats, 'deathCause') : undefined;
  if (
    finalFoeSpeciesId === undefined &&
    outcome === 'defeat' &&
    typeof rawDeathCause === 'string'
  ) {
    const trimmed = rawDeathCause.trim();
    if (
      isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN) &&
      SPECIES_ID_ASCII_REGEX.test(trimmed) &&
      !NON_SPECIES_DEATH_CAUSES.has(trimmed)
    ) {
      const knownSpeciesIds = safeReadProp(params, 'knownSpeciesIds');
      let knownInPack = false;
      if (knownSpeciesIds === undefined) {
        knownInPack = true;
      } else {
        try {
          knownInPack = (knownSpeciesIds as ReadonlySet<string>).has(trimmed) === true;
        } catch {
          knownInPack = false;
        }
      }
      const rawCodex = safeReadProp(terminalState, 'codex');
      const rawCodexEntries = safeReadProp(rawCodex, 'entries');
      let seenInCodex = false;
      if (isPlainRecord(rawCodexEntries)) {
        try {
          seenInCodex = Object.prototype.hasOwnProperty.call(rawCodexEntries, trimmed);
        } catch {
          seenInCodex = false;
        }
      }
      let presentInFloor = false;
      if (encountersLen !== null) {
        const encList = rawEncounters as readonly unknown[];
        for (let i = 0; i < encountersLen; i += 1) {
          const enc = safeReadOwnIndex(encList, i);
          if (enc !== READ_FAILED && isPlainRecord(enc) && safeReadProp(enc, 'speciesId') === trimmed) {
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
  const rawPlayerPos = safeReadProp(rawDungeon, 'playerPos');
  if (
    finalFoeSpeciesId === undefined &&
    outcome === 'defeat' &&
    encountersLen !== null &&
    isPlainRecord(rawPlayerPos)
  ) {
    const px = safeReadProp(rawPlayerPos, 'x');
    const py = safeReadProp(rawPlayerPos, 'y');
    if (isSafeInt(px) && isSafeInt(py)) {
      const encList = rawEncounters as readonly unknown[];
      let bestDist = 2;
      let bestSpeciesId: string | undefined;
      for (let i = 0; i < encountersLen; i += 1) {
        const enc = safeReadOwnIndex(encList, i);
        if (enc === READ_FAILED || !isPlainRecord(enc) || safeReadProp(enc, 'resolved') === true) {
          continue;
        }
        const encPos = safeReadProp(enc, 'pos');
        if (!isPlainRecord(encPos)) {
          continue;
        }
        const ex = safeReadProp(encPos, 'x');
        const ey = safeReadProp(encPos, 'y');
        if (!isSafeInt(ex) || !isSafeInt(ey)) {
          continue;
        }
        const dist = Math.abs(ex - px) + Math.abs(ey - py);
        const encSpecies = safeReadProp(enc, 'speciesId');
        if (dist < bestDist && typeof encSpecies === 'string') {
          bestDist = dist;
          bestSpeciesId = encSpecies;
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
      const enc = safeReadOwnIndex(encList, i);
      if (enc === READ_FAILED || !isPlainRecord(enc) || safeReadProp(enc, 'tier') !== 'boss') {
        continue;
      }
      const encSpecies = safeReadProp(enc, 'speciesId');
      if (typeof encSpecies === 'string') {
        const trimmed = encSpecies.trim();
        if (isValidBoundedId(trimmed, MAX_CHRONICLE_ID_LEN)) {
          finalFoeSpeciesId = trimmed;
        }
        break;
      }
    }
  }

  const runNumber = Math.max(
    1,
    Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(safeReadProp(params, 'runNumber')) || 1),
  );
  const rawRecordedOrder = safeReadProp(params, 'recordedOrder');
  const recordedOrder =
    rawRecordedOrder !== undefined && isNonNegSafeInt(rawRecordedOrder)
      ? rawRecordedOrder
      : undefined;
  const rawDifficulty = safeReadProp(params, 'difficulty');

  return {
    runNumber,
    seed,
    difficulty: isValidDifficultyId(rawDifficulty) ? rawDifficulty : 'standard',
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
