/**
 * Pure deterministic M3 Hub & Meta Progression rules for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**`; imports types strictly from `../sim/index`,
 *   default `CONTENT_PACK` from `../data/content-pack`, and authoritative
 *   `SANCTUARY_UNLOCK_RULES` from `../data/unlocks`.
 * - Pure integer evaluation: zero floating-point math, zero `Date.now()` / `Math.random()`.
 * - Authoritatively derives unlocked starters, starting relics, and difficulties from
 *   persistent codex & career counters so tampered hub selections can never leak into `Loadout`.
 */

import { CONTENT_PACK } from '../data/content-pack';
import { SANCTUARY_UNLOCK_RULES } from '../data/unlocks';
import type {
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  DifficultyDef,
  Loadout,
  RunState,
  SpeciesDef,
  UnlockRuleDef,
} from '../sim/index';
import {
  DIFFICULTY_IDS,
  MAX_BEST_FLOOR,
  MAX_BOUNDED_RUN_INT,
  MAX_CODEX_ENTRIES,
  MAX_DEATH_CAUSE_LEN,
  MAX_ID_ARRAY_LEN,
  MAX_ID_LENGTH,
  MAX_META_UNLOCK_NOTICES,
  MAX_NOTICE_DETAIL_LEN,
  MAX_NOTICE_TITLE_LEN,
  MAX_RELICS,
  MAX_SAFE_ID_LIST_SCAN,
  MAX_SAFE_META_ARRAY_SCAN,
  MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS,
  buildChronicleEntryFromRunState,
  compareCodeUnits,
  isBoundedNonNegInt,
  isBoundedPositiveInt,
  isNonNegSafeInt,
  isPositiveSafeInt,
  isUnsafeKey,
  isValidBoundedId,
  isValidDifficultyId,
  isValidNonEmptyId,
  isValidSafeIdArray,
  readBoundedArrayLength,
  recordRunChronicleEntry,
  safeNonNegInt,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  updateDifficultyRecords,
  type DifficultyId,
  type DifficultyRecordsMap,
  type RunChronicleEntry,
} from './chronicleCore';

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return Object.freeze(value);
}

export const DEFAULT_STARTER_SPECIES_IDS = deepFreeze([
  'echo_eave',
  'corrode_moss',
  'ember_candle',
] as const);

export const DEFAULT_DIFFICULTIES: readonly DifficultyDef[] = deepFreeze([
  {
    id: 'standard',
    order: 1,
    name: '常规夜行',
    description: '标准遗迹巡行强度，适合稳步结契与熟悉各族配合。',
    enemyScaleBp: 10000,
    enemyExtraShield: 0,
    floorHostilityStart: 0,
  },
  {
    id: 'ashen',
    order: 2,
    name: '灰烬深夜',
    description: '敌阵战力提升 12%，每战敌方额外获得 3 点初始护盾且每层起始敌意 +5。',
    enemyScaleBp: 11200,
    enemyExtraShield: 3,
    floorHostilityStart: 5,
    badgeLabel: '敌强 +12%',
  },
  {
    id: 'abyssal',
    order: 3,
    name: '渊夜试炼',
    description: '敌阵战力提升 25%，每战敌方额外获得 6 点初始护盾且每层起始敌意 +10。',
    enemyScaleBp: 12500,
    enemyExtraShield: 6,
    floorHostilityStart: 10,
    badgeLabel: '敌强 +25%',
  },
]);

const DEFAULT_ASHEN_UNLOCK_DETAIL =
  '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。';

export const DEFAULT_UNLOCK_RULES: readonly UnlockRuleDef[] = deepFreeze(
  SANCTUARY_UNLOCK_RULES.map((rule) => ({
    ...rule,
    reward: { ...rule.reward },
    condition: { ...rule.condition },
    ...(rule.id === 'difficulty_ashen' ? { detail: DEFAULT_ASHEN_UNLOCK_DETAIL } : {}),
  })),
);

export interface HubLastRunSummary {
  readonly outcome: 'victory' | 'gameover';
  readonly floorReached: number;
  readonly maxFloors: number;
  readonly newlyPactedSpeciesIds: readonly string[];
  readonly battlesWon: number;
  readonly difficultyId: string;
  readonly deathCause: string | null;
  readonly relicsCollected?: number;
  readonly codexBoundBefore?: number;
}

export interface MetaUnlockNotice {
  readonly id: string;
  readonly kind: 'starter_species' | 'starting_relic' | 'difficulty';
  readonly title: string;
  readonly detail: string;
  readonly speciesId?: string;
  readonly relicId?: string;
  readonly difficultyId?: string;
}

export interface MetaProgress {
  readonly codex: CodexSnapshot;
  readonly unlockedRelicIds: readonly string[];
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
  readonly unlockedStarterIds?: readonly string[];
  readonly unlockedStartingRelicIds?: readonly string[];
  readonly unlockedDifficultyIds?: readonly string[];
  readonly unlockedRuleIds?: readonly string[];
  readonly selectedStarterIds?: readonly string[];
  readonly selectedStartingRelicId?: string | null;
  readonly selectedDifficultyId?: string;
  readonly lastRunSummary?: HubLastRunSummary | null;
  readonly lastRunUnlocks?: readonly MetaUnlockNotice[];
  readonly chronicle?: readonly RunChronicleEntry[];
  readonly difficultyRecords?: DifficultyRecordsMap;
}

export interface EvaluatedUnlockRule {
  readonly rule: UnlockRuleDef;
  readonly unlocked: boolean;
  readonly current: number;
  readonly target: number;
  readonly remaining: number;
  readonly progressLabel: string;
}

export interface MetaEvaluationResult {
  readonly unlockedStarterIds: readonly string[];
  readonly unlockedStartingRelicIds: readonly string[];
  readonly unlockedDifficultyIds: readonly string[];
  readonly unlockedRuleIds: readonly string[];
  readonly rules: readonly EvaluatedUnlockRule[];
}

export interface HubSelectionInput {
  readonly starterIds?: readonly string[];
  readonly startingRelicId?: string | null;
  readonly difficultyId?: string;
}

export type HubSelectionResult =
  | { readonly ok: true; readonly meta: MetaProgress }
  | { readonly ok: false; readonly reason: string };

function isValidTrimmedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    !isUnsafeKey(value)
  );
}

function canonicalizeSafeIdList(
  existing: readonly string[],
  added?: readonly string[],
  allowedIds?: ReadonlySet<string>,
): readonly string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  const appendList = (list: unknown): void => {
    const len = readBoundedArrayLength(list, MAX_SAFE_ID_LIST_SCAN);
    if (len === null) {
      return;
    }
    const arr = list as readonly unknown[];
    for (let i = 0; i < len; i += 1) {
      if (merged.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const raw = safeReadOwnIndex(arr, i);
      if (raw === INDEX_READ_FAILED || typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        trimmed.length <= MAX_ID_LENGTH &&
        !isUnsafeKey(trimmed) &&
        (allowedIds === undefined || safeSetHas(allowedIds, trimmed)) &&
        !seen.has(trimmed)
      ) {
        seen.add(trimmed);
        merged.push(trimmed);
      }
    }
  };
  appendList(existing);
  appendList(added);
  merged.sort(compareCodeUnits);
  return merged;
}

export function mergeCodexMonotonic(
  prev: CodexSnapshot | undefined,
  incoming: CodexSnapshot,
  authoritativeTotal: number | null = null,
  filter?: {
    readonly knownSpeciesIds?: ReadonlySet<string>;
    readonly knownAffixIds?: ReadonlySet<string>;
  },
): CodexSnapshot {
  const safeAuthoritativeTotal: number | null = isBoundedNonNegInt(
    authoritativeTotal,
    MAX_BOUNDED_RUN_INT,
  )
    ? authoritativeTotal
    : null;
  const rawKnownSpeciesIds = safeReadProp(filter, 'knownSpeciesIds');
  const rawKnownAffixIds = safeReadProp(filter, 'knownAffixIds');
  const knownSpeciesIds =
    rawKnownSpeciesIds !== undefined && isNonArrayObject(rawKnownSpeciesIds)
      ? (rawKnownSpeciesIds as ReadonlySet<string>)
      : undefined;
  const knownAffixIds =
    rawKnownAffixIds !== undefined && isNonArrayObject(rawKnownAffixIds)
      ? (rawKnownAffixIds as ReadonlySet<string>)
      : undefined;
  const incomingObj = isRecordObject(incoming) ? incoming : null;
  const rawIncomingEntries = incomingObj !== null ? safeReadProp(incomingObj, 'entries') : undefined;
  const incomingEntries = isRecordObject(rawIncomingEntries) ? rawIncomingEntries : null;

  if (prev === undefined || !isRecordObject(prev)) {
    const cloned: Record<string, CodexEntry> = {};
    let clonedCount = 0;
    if (incomingEntries !== null) {
      for (const key of safeObjectKeys(incomingEntries)) {
        if (
          !isValidTrimmedId(key) ||
          (knownSpeciesIds !== undefined && !safeSetHas(knownSpeciesIds, key))
        ) {
          continue;
        }
        const entry = safeReadOwnProp(incomingEntries, key);
        if (isRecordObject(entry)) {
          const rawPacted = safeReadProp(entry, 'pactedCount');
          const rawSeen = safeReadProp(entry, 'seenCount');
          const pactedCount = isNonNegSafeInt(rawPacted)
            ? Math.min(MAX_BOUNDED_RUN_INT, rawPacted)
            : 0;
          const rawSeenCount = isNonNegSafeInt(rawSeen)
            ? Math.min(MAX_BOUNDED_RUN_INT, rawSeen)
            : 0;
          const seenCount = Math.max(pactedCount, rawSeenCount);
          if (!Object.prototype.hasOwnProperty.call(cloned, key)) {
            clonedCount += 1;
          }
          cloned[key] = {
            speciesId: key,
            seenCount,
            pactedCount,
            discoveredAffixes: canonicalizeSafeIdList(
              safeReadProp(entry, 'discoveredAffixes') as readonly string[],
              undefined,
              knownAffixIds,
            ),
          };
        }
      }
    }
    const { entries: boundedEntries, pactedSpeciesCount } = finalizeBoundedCodexEntries(
      cloned,
      clonedCount,
      knownSpeciesIds,
    );
    const rawIncomingTotal =
      incomingObj !== null ? safeReadProp(incomingObj, 'totalSpeciesCount') : undefined;
    const rawTotal =
      safeAuthoritativeTotal !== null
        ? safeAuthoritativeTotal
        : isNonNegSafeInt(rawIncomingTotal)
          ? Math.min(MAX_BOUNDED_RUN_INT, rawIncomingTotal)
          : 0;
    const totalSpeciesCount = Math.max(rawTotal, pactedSpeciesCount);
    const globalBonusBp =
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0;
    return {
      entries: boundedEntries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    };
  }

  const rawPrevEntries = safeReadProp(prev, 'entries');
  const prevEntries = isRecordObject(rawPrevEntries) ? rawPrevEntries : null;
  const mergedEntries: Record<string, CodexEntry> = {};
  let mergedCount = 0;
  if (prevEntries !== null) {
    for (const key of safeObjectKeys(prevEntries)) {
      if (
        !isValidTrimmedId(key) ||
        (knownSpeciesIds !== undefined && !safeSetHas(knownSpeciesIds, key))
      ) {
        continue;
      }
      const entry = safeReadOwnProp(prevEntries, key);
      if (isRecordObject(entry)) {
        const rawPacted = safeReadProp(entry, 'pactedCount');
        const rawSeen = safeReadProp(entry, 'seenCount');
        const pactedCount = isNonNegSafeInt(rawPacted)
          ? Math.min(MAX_BOUNDED_RUN_INT, rawPacted)
          : 0;
        const rawSeenCount = isNonNegSafeInt(rawSeen)
          ? Math.min(MAX_BOUNDED_RUN_INT, rawSeen)
          : 0;
        if (!Object.prototype.hasOwnProperty.call(mergedEntries, key)) {
          mergedCount += 1;
        }
        mergedEntries[key] = {
          speciesId: key,
          seenCount: Math.max(pactedCount, rawSeenCount),
          pactedCount,
          discoveredAffixes: canonicalizeSafeIdList(
            safeReadProp(entry, 'discoveredAffixes') as readonly string[],
            undefined,
            knownAffixIds,
          ),
        };
      }
    }
  }

  if (incomingEntries !== null) {
    for (const key of safeObjectKeys(incomingEntries)) {
      if (
        !isValidTrimmedId(key) ||
        (knownSpeciesIds !== undefined && !safeSetHas(knownSpeciesIds, key))
      ) {
        continue;
      }
      const entry = safeReadOwnProp(incomingEntries, key);
      if (!isRecordObject(entry)) {
        continue;
      }
      const rawPacted = safeReadProp(entry, 'pactedCount');
      const rawSeen = safeReadProp(entry, 'seenCount');
      const incomingPacted = isNonNegSafeInt(rawPacted)
        ? Math.min(MAX_BOUNDED_RUN_INT, rawPacted)
        : 0;
      const incomingSeenRaw = isNonNegSafeInt(rawSeen)
        ? Math.min(MAX_BOUNDED_RUN_INT, rawSeen)
        : 0;
      const incomingSeen = Math.max(incomingPacted, incomingSeenRaw);
      const existing = Object.prototype.hasOwnProperty.call(mergedEntries, key)
        ? mergedEntries[key]
        : undefined;
      if (existing === undefined) {
        mergedCount += 1;
        mergedEntries[key] = {
          speciesId: key,
          seenCount: incomingSeen,
          pactedCount: incomingPacted,
          discoveredAffixes: canonicalizeSafeIdList(
            safeReadProp(entry, 'discoveredAffixes') as readonly string[],
            undefined,
            knownAffixIds,
          ),
        };
      } else {
        const nextPacted = Math.max(existing.pactedCount, incomingPacted);
        const nextSeen = Math.max(existing.seenCount, incomingSeen, nextPacted);
        mergedEntries[key] = {
          speciesId: key,
          seenCount: nextSeen,
          pactedCount: nextPacted,
          discoveredAffixes: canonicalizeSafeIdList(
            existing.discoveredAffixes,
            safeReadProp(entry, 'discoveredAffixes') as readonly string[],
            knownAffixIds,
          ),
        };
      }
    }
  }

  const { entries: boundedEntries, pactedSpeciesCount } = finalizeBoundedCodexEntries(
    mergedEntries,
    mergedCount,
    knownSpeciesIds,
  );
  const rawIncomingTotal =
    incomingObj !== null ? safeReadProp(incomingObj, 'totalSpeciesCount') : undefined;
  const incomingTotal = isPositiveSafeInt(rawIncomingTotal)
    ? Math.min(MAX_BOUNDED_RUN_INT, rawIncomingTotal)
    : 0;
  const rawPrevTotal = safeReadProp(prev, 'totalSpeciesCount');
  const prevTotal = isPositiveSafeInt(rawPrevTotal)
    ? Math.min(MAX_BOUNDED_RUN_INT, rawPrevTotal)
    : 0;
  const baseTotal =
    safeAuthoritativeTotal !== null
      ? safeAuthoritativeTotal
      : incomingTotal > 0
        ? incomingTotal
        : prevTotal;
  const totalSpeciesCount = Math.max(baseTotal, pactedSpeciesCount);
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries: boundedEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

const INDEX_READ_FAILED = Symbol('index_read_failed');

const INVALID_SUMMARY_SENTINEL: HubLastRunSummary = {
  outcome: 'gameover',
  floorReached: 0,
  maxFloors: 0,
  newlyPactedSpeciesIds: [''],
  battlesWon: -1,
  difficultyId: '',
  deathCause: null,
};

function isRecordObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
}

function isNonArrayObject<T>(value: T): value is NonNullable<T> & object {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
}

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

function safeReadPropChecked(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return INDEX_READ_FAILED;
  }
}

function safeReadOwnProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

function safeObjectKeys(
  obj: Record<string, unknown>,
  maxKeys: number = MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS,
): readonly string[] {
  try {
    const keys = Object.keys(obj);
    if (keys.length > maxKeys) {
      return [];
    }
    return keys;
  } catch {
    return [];
  }
}

const DEFAULT_KNOWN_SPECIES_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.species.map((sp) => sp.id),
);

function compareCodexEntryPriority(
  a: CodexEntry,
  b: CodexEntry,
  prioritySpeciesIds: ReadonlySet<string>,
): number {
  const aKnown = safeSetHas(prioritySpeciesIds, a.speciesId) ? 1 : 0;
  const bKnown = safeSetHas(prioritySpeciesIds, b.speciesId) ? 1 : 0;
  if (aKnown !== bKnown) {
    return aKnown > bKnown ? -1 : 1;
  }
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

function finalizeBoundedCodexEntries(
  rawEntries: Record<string, CodexEntry>,
  entryCount: number,
  knownSpeciesIds?: ReadonlySet<string>,
): { readonly entries: Record<string, CodexEntry>; readonly pactedSpeciesCount: number } {
  const rawKeys = Object.keys(rawEntries);
  let selected: CodexEntry[];
  if (entryCount > MAX_CODEX_ENTRIES || rawKeys.length > MAX_CODEX_ENTRIES) {
    const allEntries: CodexEntry[] = [];
    for (let i = 0; i < rawKeys.length; i += 1) {
      const key = rawKeys[i]!;
      if (isUnsafeKey(key)) {
        continue;
      }
      const entry = rawEntries[key];
      if (entry !== undefined) {
        allEntries.push(entry);
      }
    }
    const prioritySet = knownSpeciesIds ?? DEFAULT_KNOWN_SPECIES_IDS;
    allEntries.sort((a, b) => compareCodexEntryPriority(a, b, prioritySet));
    selected = allEntries.slice(0, MAX_CODEX_ENTRIES);
    selected.sort((a, b) => compareCodeUnits(a.speciesId, b.speciesId));
  } else {
    rawKeys.sort(compareCodeUnits);
    selected = [];
    for (let i = 0; i < rawKeys.length; i += 1) {
      const key = rawKeys[i]!;
      if (isUnsafeKey(key)) {
        continue;
      }
      const entry = rawEntries[key];
      if (entry !== undefined) {
        selected.push(entry);
      }
    }
  }

  const entries: Record<string, CodexEntry> = {};
  let pactedSpeciesCount = 0;
  for (let i = 0; i < selected.length; i += 1) {
    const entry = selected[i]!;
    if (isUnsafeKey(entry.speciesId)) {
      continue;
    }
    entries[entry.speciesId] = entry;
    if (entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  return { entries, pactedSpeciesCount };
}

function safeReadOwnIndex(list: readonly unknown[], index: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(list, index)) {
      return INDEX_READ_FAILED;
    }
    return list[index];
  } catch {
    return INDEX_READ_FAILED;
  }
}

function safeSetHas(set: ReadonlySet<string>, value: string): boolean {
  try {
    return set.has(value) === true;
  } catch {
    return false;
  }
}

function resolveSafePack(content: ContentPack | undefined): ContentPack {
  return isNonArrayObject(content) ? content : CONTENT_PACK;
}

function collectSafePackIds(items: unknown): Set<string> {
  const ids = new Set<string>();
  const len = readBoundedArrayLength(items, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return ids;
  }
  const arr = items as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(arr, i);
    if (item === INDEX_READ_FAILED) {
      continue;
    }
    if (isRecordObject(item)) {
      const id = safeReadProp(item, 'id');
      if (typeof id === 'string' && id.trim().length > 0) {
        ids.add(id);
      }
    }
  }
  return ids;
}

function countSafePackSpecies(pack: ContentPack): number {
  if (pack === CONTENT_PACK) {
    return pack.species.length;
  }
  return collectSafePackIds(safeReadProp(pack, 'species')).size;
}

export function resolveDefaultStarterSpeciesIds(content?: ContentPack): readonly string[] {
  const pack = resolveSafePack(content);
  const knownSpeciesIds = collectSafePackIds(safeReadProp(pack, 'species'));
  const hasSpeciesCatalog = knownSpeciesIds.size > 0;

  const pickFrom = (candidates: unknown): string[] => {
    const picked: string[] = [];
    const len = readBoundedArrayLength(candidates, MAX_SAFE_META_ARRAY_SCAN);
    if (len === null) {
      return picked;
    }
    const list = candidates as readonly unknown[];
    for (let i = 0; i < len; i += 1) {
      if (picked.length >= 3) {
        break;
      }
      const raw = safeReadOwnIndex(list, i);
      if (raw === INDEX_READ_FAILED || typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length === 0 ||
        isUnsafeKey(trimmed) ||
        picked.includes(trimmed) ||
        (hasSpeciesCatalog && !knownSpeciesIds.has(trimmed))
      ) {
        continue;
      }
      picked.push(trimmed);
    }
    return picked;
  };

  const fromPack = pickFrom(safeReadProp(pack, 'defaultStarterSpeciesIds'));
  if (fromPack.length > 0) {
    return fromPack;
  }

  const fromDefault = pickFrom(DEFAULT_STARTER_SPECIES_IDS);
  if (fromDefault.length > 0) {
    return fromDefault;
  }

  if (hasSpeciesCatalog) {
    const sortedSpeciesIds = Array.from(knownSpeciesIds).sort(compareCodeUnits);
    const fromSpecies = pickFrom(sortedSpeciesIds);
    if (fromSpecies.length > 0) {
      return fromSpecies;
    }
  }
  return [...DEFAULT_STARTER_SPECIES_IDS];
}

export function resolvePackDifficulties(content?: ContentPack): readonly DifficultyDef[] {
  const pack = resolveSafePack(content);
  const rawPackDiffs = safeReadProp(pack, 'difficulties');
  const rawPackDiffsLen = readBoundedArrayLength(rawPackDiffs, MAX_SAFE_META_ARRAY_SCAN);
  const rawList: readonly unknown[] =
    rawPackDiffsLen !== null && rawPackDiffsLen > 0
      ? (rawPackDiffs as readonly unknown[])
      : DEFAULT_DIFFICULTIES;
  const rawListLen =
    rawPackDiffsLen !== null && rawPackDiffsLen > 0 ? rawPackDiffsLen : DEFAULT_DIFFICULTIES.length;

  const seen = new Set<string>();
  const deduped: { readonly item: DifficultyDef; readonly id: string; readonly order: number }[] =
    [];
  const safeOrder = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < rawListLen; i += 1) {
    const diff = safeReadOwnIndex(rawList, i);
    if (diff === INDEX_READ_FAILED || !isNonArrayObject(diff)) {
      continue;
    }
    const id = safeReadProp(diff, 'id');
    if (!isValidTrimmedId(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    deduped.push({
      item: diff as DifficultyDef,
      id,
      order: safeOrder(safeReadProp(diff, 'order')),
    });
  }

  if (!seen.has('standard')) {
    const fallbackStandard = DEFAULT_DIFFICULTIES[0];
    if (fallbackStandard !== undefined) {
      deduped.unshift({
        item: fallbackStandard,
        id: fallbackStandard.id,
        order: safeOrder(fallbackStandard.order),
      });
    }
  }

  deduped.sort((a, b) => {
    if (a.order !== b.order) {
      return a.order < b.order ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped.map((entry) => entry.item);
}

export function resolvePackUnlockRules(content?: ContentPack): readonly UnlockRuleDef[] {
  const pack = resolveSafePack(content);
  const rawPackRules = safeReadProp(pack, 'unlockRules');
  const rawPackRulesLen = readBoundedArrayLength(rawPackRules, MAX_SAFE_META_ARRAY_SCAN);
  const rawRules: readonly unknown[] =
    rawPackRulesLen !== null ? (rawPackRules as readonly unknown[]) : DEFAULT_UNLOCK_RULES;
  const rawRulesLen = rawPackRulesLen !== null ? rawPackRulesLen : DEFAULT_UNLOCK_RULES.length;

  const seen = new Set<string>();
  const deduped: { readonly item: UnlockRuleDef; readonly id: string; readonly order: number }[] =
    [];
  const safeOrder = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < rawRulesLen; i += 1) {
    const rule = safeReadOwnIndex(rawRules, i);
    if (rule === INDEX_READ_FAILED || !isNonArrayObject(rule)) {
      continue;
    }
    const id = safeReadProp(rule, 'id');
    const condition = safeReadProp(rule, 'condition');
    const reward = safeReadProp(rule, 'reward');
    if (
      !isValidTrimmedId(id) ||
      !isNonArrayObject(condition) ||
      !isNonArrayObject(reward) ||
      seen.has(id)
    ) {
      continue;
    }
    seen.add(id);
    deduped.push({
      item: rule as UnlockRuleDef,
      id,
      order: safeOrder(safeReadProp(rule, 'order')),
    });
  }

  deduped.sort((a, b) => {
    if (a.order !== b.order) {
      return a.order < b.order ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped.map((entry) => entry.item);
}

export function evaluateMetaProgress(
  meta: MetaProgress | null,
  content?: ContentPack,
): MetaEvaluationResult {
  const pack = resolveSafePack(content);
  const knownSpeciesById = new Map<string, SpeciesDef>();
  const clanTotalCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  const rawSpeciesList = safeReadProp(pack, 'species');
  const speciesListLen = readBoundedArrayLength(rawSpeciesList, MAX_SAFE_META_ARRAY_SCAN);
  if (speciesListLen !== null) {
    const speciesList = rawSpeciesList as readonly unknown[];
    for (let i = 0; i < speciesListLen; i += 1) {
      const sp = safeReadOwnIndex(speciesList, i);
      if (sp === INDEX_READ_FAILED || !isNonArrayObject(sp)) {
        continue;
      }
      const spId = safeReadProp(sp, 'id');
      if (!isValidTrimmedId(spId) || knownSpeciesById.has(spId)) {
        continue;
      }
      knownSpeciesById.set(spId, sp as SpeciesDef);
      const spClan = safeReadProp(sp, 'clan');
      if (typeof spClan === 'string' && Object.prototype.hasOwnProperty.call(clanTotalCount, spClan)) {
        clanTotalCount[spClan as Clan] += 1;
      }
    }
  }

  const knownRelicIds = collectSafePackIds(safeReadProp(pack, 'relics'));
  const difficulties = resolvePackDifficulties(pack);
  const knownDifficultyIds = new Set<string>();
  for (let i = 0; i < difficulties.length; i += 1) {
    const diffId = safeReadProp(difficulties[i], 'id');
    if (typeof diffId === 'string') {
      knownDifficultyIds.add(diffId);
    }
  }

  const boundSpeciesIds = new Set<string>();
  const clanBoundCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };

  const safeMeta = isRecordObject(meta) ? meta : null;
  const rawCodex = safeMeta !== null ? safeReadProp(safeMeta, 'codex') : undefined;
  const rawEntries = isRecordObject(rawCodex) ? safeReadProp(rawCodex, 'entries') : undefined;
  if (isRecordObject(rawEntries)) {
    for (const key of safeObjectKeys(rawEntries)) {
      if (isUnsafeKey(key)) {
        continue;
      }
      const speciesDef = knownSpeciesById.get(key);
      if (speciesDef === undefined) {
        continue;
      }
      const entry = safeReadOwnProp(rawEntries, key);
      if (isRecordObject(entry) && safeNonNegInt(safeReadProp(entry, 'pactedCount')) > 0) {
        boundSpeciesIds.add(key);
        const spClan = safeReadProp(speciesDef, 'clan');
        if (
          typeof spClan === 'string' &&
          Object.prototype.hasOwnProperty.call(clanBoundCount, spClan)
        ) {
          clanBoundCount[spClan as Clan] += 1;
        }
      }
    }
  }

  const totalBoundKnown = boundSpeciesIds.size;
  const bestFloor = safeMeta !== null ? safeNonNegInt(safeReadProp(safeMeta, 'bestFloor')) : 0;
  const runsCompleted =
    safeMeta !== null ? safeNonNegInt(safeReadProp(safeMeta, 'runsCompleted')) : 0;

  const rules = resolvePackUnlockRules(pack);
  const evaluatedRules: EvaluatedUnlockRule[] = [];

  const unlockedStarterIds: string[] = [...resolveDefaultStarterSpeciesIds(pack)];
  const unlockedStarterSet = new Set<string>(unlockedStarterIds);
  const unlockedStartingRelicIds: string[] = [];
  const unlockedStartingRelicSet = new Set<string>();
  const unlockedDifficultyIds: string[] = ['standard'];
  const unlockedDifficultySet = new Set<string>(unlockedDifficultyIds);
  const unlockedRuleIds: string[] = [];

  for (const rule of rules) {
    try {
      let unlocked = false;
      let current = 0;
      let target = 1;
      let progressLabel = '0/1';

      switch (rule.condition.kind) {
        case 'default': {
          unlocked = true;
          current = 1;
          target = 1;
          progressLabel = '已解锁';
          break;
        }
        case 'bound_species': {
          const isBound = boundSpeciesIds.has(rule.condition.speciesId);
          current = isBound ? 1 : 0;
          target = 1;
          unlocked = isBound;
          progressLabel = `${current}/1`;
          break;
        }
        case 'codex_bound_count': {
          target = Math.max(1, safeNonNegInt(rule.condition.count));
          current = totalBoundKnown;
          unlocked = current >= target;
          progressLabel = `${Math.min(current, target)}/${target}`;
          break;
        }
        case 'clan_bound_count': {
          target = Math.max(1, safeNonNegInt(rule.condition.count));
          current = Object.prototype.hasOwnProperty.call(clanBoundCount, rule.condition.clan)
            ? clanBoundCount[rule.condition.clan]
            : 0;
          unlocked = current >= target;
          progressLabel = `${Math.min(current, target)}/${target}`;
          break;
        }
        case 'clan_complete': {
          const clanTotal = Object.prototype.hasOwnProperty.call(clanTotalCount, rule.condition.clan)
            ? clanTotalCount[rule.condition.clan]
            : 0;
          target = clanTotal;
          current = Object.prototype.hasOwnProperty.call(clanBoundCount, rule.condition.clan)
            ? clanBoundCount[rule.condition.clan]
            : 0;
          unlocked = clanTotal > 0 && current >= clanTotal;
          progressLabel = clanTotal > 0 ? `${Math.min(current, clanTotal)}/${clanTotal}` : '0/0';
          break;
        }
        case 'reach_floor': {
          target = Math.max(1, safeNonNegInt(rule.condition.floor));
          current = bestFloor;
          unlocked = current >= target;
          progressLabel = `${Math.min(current, target)}/${target}`;
          break;
        }
        case 'runs_completed': {
          target = Math.max(1, safeNonNegInt(rule.condition.count));
          current = runsCompleted;
          unlocked = current >= target;
          progressLabel = `${Math.min(current, target)}/${target}`;
          break;
        }
        default: {
          const _exhaustive: never = rule.condition;
          void _exhaustive;
          break;
        }
      }

      const remaining =
        rule.condition.kind === 'clan_complete' && target === 0
          ? 1
          : Math.max(0, target - current);

      let rewardTargetValid = false;
      switch (rule.reward.kind) {
        case 'starter_species': {
          const id = rule.reward.speciesId;
          rewardTargetValid =
            isValidTrimmedId(id) && (knownSpeciesById.size === 0 || knownSpeciesById.has(id));
          break;
        }
        case 'starting_relic': {
          const id = rule.reward.relicId;
          rewardTargetValid =
            isValidTrimmedId(id) && (knownRelicIds.size === 0 || knownRelicIds.has(id));
          break;
        }
        case 'difficulty': {
          const id = rule.reward.difficultyId;
          rewardTargetValid = isValidTrimmedId(id) && knownDifficultyIds.has(id);
          break;
        }
        default: {
          const _exhaustive: never = rule.reward;
          void _exhaustive;
          break;
        }
      }

      const effectiveUnlocked = unlocked && rewardTargetValid;

      evaluatedRules.push({
        rule,
        unlocked: effectiveUnlocked,
        current,
        target,
        remaining,
        progressLabel,
      });

      if (!effectiveUnlocked) {
        continue;
      }

      unlockedRuleIds.push(rule.id);

      switch (rule.reward.kind) {
        case 'starter_species': {
          const id = rule.reward.speciesId;
          if (!unlockedStarterSet.has(id)) {
            unlockedStarterSet.add(id);
            unlockedStarterIds.push(id);
          }
          break;
        }
        case 'starting_relic': {
          const id = rule.reward.relicId;
          if (!unlockedStartingRelicSet.has(id)) {
            unlockedStartingRelicSet.add(id);
            unlockedStartingRelicIds.push(id);
          }
          break;
        }
        case 'difficulty': {
          const id = rule.reward.difficultyId;
          if (!unlockedDifficultySet.has(id)) {
            unlockedDifficultySet.add(id);
            unlockedDifficultyIds.push(id);
          }
          break;
        }
        default: {
          const _exhaustive: never = rule.reward;
          void _exhaustive;
          break;
        }
      }
    } catch {
      continue;
    }
  }

  return {
    unlockedStarterIds,
    unlockedStartingRelicIds,
    unlockedDifficultyIds,
    unlockedRuleIds,
    rules: evaluatedRules,
  };
}

export function createDefaultMetaProgress(content?: ContentPack): MetaProgress {
  const pack = resolveSafePack(content);
  const defaultStarters = resolveDefaultStarterSpeciesIds(pack);
  const base: MetaProgress = {
    codex: {
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: Math.max(1, countSafePackSpecies(pack)),
      globalBonusBp: 0,
    },
    unlockedRelicIds: [],
    bestFloor: 0,
    runsCompleted: 0,
    runsAttempted: 0,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: [...defaultStarters],
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    lastRunSummary: null,
    lastRunUnlocks: [],
  };
}

function cloneSafeFallbackStarters(fallbackStarters: unknown): readonly string[] {
  const len = readBoundedArrayLength(fallbackStarters, MAX_ID_ARRAY_LEN);
  if (len === null) {
    return [];
  }
  const list = fallbackStarters as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(list, i);
    if (item !== INDEX_READ_FAILED && isValidTrimmedId(item)) {
      out.push(item);
    }
  }
  return out;
}

export function resolveValidSelectedStarterIds(
  candidate: readonly string[] | undefined,
  unlockedStarterSet: ReadonlySet<string>,
  fallbackStarters: readonly string[],
): readonly string[] {
  const len = readBoundedArrayLength(candidate, 3);
  if (len === null || len < 1) {
    return cloneSafeFallbackStarters(fallbackStarters);
  }
  const list = candidate as readonly unknown[];
  const seen = new Set<string>();
  const picked: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const id = safeReadOwnIndex(list, i);
    if (
      id === INDEX_READ_FAILED ||
      !isValidTrimmedId(id) ||
      seen.has(id) ||
      !safeSetHas(unlockedStarterSet, id)
    ) {
      return cloneSafeFallbackStarters(fallbackStarters);
    }
    seen.add(id);
    picked.push(id);
  }
  return picked.length > 0 ? picked : cloneSafeFallbackStarters(fallbackStarters);
}

export function resolveValidSelectedStartingRelicId(
  candidate: string | null | undefined,
  unlockedRelicSet: ReadonlySet<string>,
): string | null {
  if (candidate === null || candidate === undefined) {
    return null;
  }
  if (!isValidTrimmedId(candidate) || !safeSetHas(unlockedRelicSet, candidate)) {
    return null;
  }
  return candidate;
}

export function resolveValidSelectedDifficultyId(
  candidate: string | undefined,
  unlockedDifficultySet: ReadonlySet<string>,
): string {
  if (
    candidate === undefined ||
    !isValidTrimmedId(candidate) ||
    !safeSetHas(unlockedDifficultySet, candidate)
  ) {
    return 'standard';
  }
  return candidate;
}

export function buildUnlockedRuleMap(
  evaluated: MetaEvaluationResult,
): ReadonlyMap<string, UnlockRuleDef> {
  const map = new Map<string, UnlockRuleDef>();
  if (!isRecordObject(evaluated)) {
    return map;
  }
  const rawUnlockedIds = safeReadProp(evaluated, 'unlockedRuleIds');
  const unlockedIdsLen = readBoundedArrayLength(rawUnlockedIds, MAX_SAFE_META_ARRAY_SCAN);
  if (unlockedIdsLen === null) {
    return map;
  }
  const unlockedIds = new Set<string>();
  const idList = rawUnlockedIds as readonly unknown[];
  for (let i = 0; i < unlockedIdsLen; i += 1) {
    const id = safeReadOwnIndex(idList, i);
    if (id !== INDEX_READ_FAILED && typeof id === 'string') {
      unlockedIds.add(id);
    }
  }
  const rawRules = safeReadProp(evaluated, 'rules');
  const rulesLen = readBoundedArrayLength(rawRules, MAX_SAFE_META_ARRAY_SCAN);
  if (rulesLen === null) {
    return map;
  }
  const rulesList = rawRules as readonly unknown[];
  for (let i = 0; i < rulesLen; i += 1) {
    const item = safeReadOwnIndex(rulesList, i);
    if (item === INDEX_READ_FAILED || !isRecordObject(item)) {
      continue;
    }
    const unlocked = safeReadProp(item, 'unlocked');
    const rule = safeReadProp(item, 'rule');
    if (unlocked !== true || !isRecordObject(rule)) {
      continue;
    }
    const ruleId = safeReadProp(rule, 'id');
    if (typeof ruleId === 'string' && unlockedIds.has(ruleId)) {
      map.set(ruleId, rule as unknown as UnlockRuleDef);
    }
  }
  return map;
}

function cloneBoundedSummarySpeciesIds(value: unknown): readonly string[] {
  const len = readBoundedArrayLength(value, MAX_ID_ARRAY_LEN);
  if (len === null) {
    // Fail-closed invalid sentinel so post-clone `isValidHubLastRunSummary` drops TOCTOU-flipped arrays.
    return [''];
  }
  const list = value as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    const item = safeReadOwnIndex(list, i);
    if (item === INDEX_READ_FAILED || typeof item !== 'string') {
      out.push('');
      continue;
    }
    out.push(item);
  }
  return out;
}

export function cloneHubLastRunSummary(summary: HubLastRunSummary): HubLastRunSummary {
  if (!isRecordObject(summary)) {
    return INVALID_SUMMARY_SENTINEL;
  }
  try {
    const outcome = summary.outcome;
    const floorReached = summary.floorReached;
    const maxFloors = summary.maxFloors;
    const newlyPactedSpeciesIds = cloneBoundedSummarySpeciesIds(summary.newlyPactedSpeciesIds);
    const battlesWon = summary.battlesWon;
    const difficultyId = summary.difficultyId;
    const deathCause = summary.deathCause;
    const relicsCollected = summary.relicsCollected;
    const codexBoundBefore = summary.codexBoundBefore;
    return {
      outcome,
      floorReached,
      maxFloors,
      newlyPactedSpeciesIds,
      battlesWon,
      difficultyId,
      deathCause,
      ...(relicsCollected !== undefined ? { relicsCollected } : {}),
      ...(codexBoundBefore !== undefined ? { codexBoundBefore } : {}),
    };
  } catch {
    return INVALID_SUMMARY_SENTINEL;
  }
}

export function cloneMetaUnlockNotices(
  notices: readonly MetaUnlockNotice[],
): readonly MetaUnlockNotice[] {
  const len = readBoundedArrayLength(notices, MAX_SAFE_META_ARRAY_SCAN);
  if (len === null) {
    return [];
  }
  const limit = Math.min(len, MAX_META_UNLOCK_NOTICES);
  const out: MetaUnlockNotice[] = [];
  for (let i = 0; i < limit; i += 1) {
    const raw = safeReadOwnIndex(notices as readonly unknown[], i);
    if (raw === INDEX_READ_FAILED || !isRecordObject(raw)) {
      continue;
    }
    try {
      const notice = raw as unknown as MetaUnlockNotice;
      const id = notice.id;
      const kind = notice.kind;
      const title = notice.title;
      const detail = notice.detail;
      const speciesId = notice.speciesId;
      const relicId = notice.relicId;
      const difficultyId = notice.difficultyId;
      out.push({
        id,
        kind,
        title,
        detail,
        ...(speciesId !== undefined ? { speciesId } : {}),
        ...(relicId !== undefined ? { relicId } : {}),
        ...(difficultyId !== undefined ? { difficultyId } : {}),
      });
    } catch {
      continue;
    }
  }
  return out;
}

function isStructurallyValidClonedSummary(summary: HubLastRunSummary): boolean {
  return (
    (summary.outcome === 'victory' || summary.outcome === 'gameover') &&
    isBoundedPositiveInt(summary.floorReached, MAX_BEST_FLOOR) &&
    isBoundedPositiveInt(summary.maxFloors, MAX_BEST_FLOOR) &&
    summary.floorReached <= summary.maxFloors &&
    isValidSafeIdArray(summary.newlyPactedSpeciesIds, true) &&
    isBoundedNonNegInt(summary.battlesWon) &&
    isValidNonEmptyId(summary.difficultyId) &&
    (summary.deathCause === null || isValidBoundedId(summary.deathCause, MAX_DEATH_CAUSE_LEN)) &&
    (summary.relicsCollected === undefined ||
      isBoundedNonNegInt(summary.relicsCollected, MAX_RELICS)) &&
    (summary.codexBoundBefore === undefined ||
      isBoundedNonNegInt(summary.codexBoundBefore, MAX_CODEX_ENTRIES))
  );
}

function isStructurallyValidClonedNotice(notice: MetaUnlockNotice): boolean {
  if (
    !isValidNonEmptyId(notice.id) ||
    (notice.kind !== 'starter_species' &&
      notice.kind !== 'starting_relic' &&
      notice.kind !== 'difficulty') ||
    typeof notice.title !== 'string' ||
    notice.title.length === 0 ||
    notice.title.length > MAX_NOTICE_TITLE_LEN ||
    typeof notice.detail !== 'string' ||
    notice.detail.length === 0 ||
    notice.detail.length > MAX_NOTICE_DETAIL_LEN
  ) {
    return false;
  }
  if (notice.kind === 'starter_species') {
    return (
      isValidNonEmptyId(notice.speciesId) &&
      notice.relicId === undefined &&
      notice.difficultyId === undefined
    );
  }
  if (notice.kind === 'starting_relic') {
    return (
      isValidNonEmptyId(notice.relicId) &&
      notice.speciesId === undefined &&
      notice.difficultyId === undefined
    );
  }
  return (
    isValidNonEmptyId(notice.difficultyId) &&
    notice.speciesId === undefined &&
    notice.relicId === undefined
  );
}

function sanitizeHubLastRunSummaryForProgression(
  candidate: unknown,
): HubLastRunSummary | null {
  if (candidate === undefined || candidate === null || !isRecordObject(candidate)) {
    return null;
  }
  const cloned = cloneHubLastRunSummary(candidate as unknown as HubLastRunSummary);
  return isStructurallyValidClonedSummary(cloned) ? cloned : null;
}

function sanitizeMetaUnlockNoticesForProgression(
  candidate: unknown,
): readonly MetaUnlockNotice[] {
  const cloned = cloneMetaUnlockNotices(candidate as readonly MetaUnlockNotice[]);
  const out: MetaUnlockNotice[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < cloned.length; i += 1) {
    const notice = cloned[i]!;
    if (!isStructurallyValidClonedNotice(notice) || seen.has(notice.id)) {
      continue;
    }
    seen.add(notice.id);
    out.push(notice);
  }
  return out;
}

function normalizeCodexForPack(codex: CodexSnapshot | undefined, pack: ContentPack): CodexSnapshot {
  const packTotal = countSafePackSpecies(pack);
  const emptyCodex: CodexSnapshot = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: Math.max(1, packTotal),
    globalBonusBp: 0,
  };
  if (!isRecordObject(codex)) {
    return emptyCodex;
  }
  const rawTotal = safeReadProp(codex, 'totalSpeciesCount');
  const prevTotal = isNonNegSafeInt(rawTotal) ? rawTotal : 0;
  const authoritativeTotal = isPositiveSafeInt(packTotal)
    ? Math.max(prevTotal, packTotal)
    : prevTotal > 0
      ? prevTotal
      : null;
  return mergeCodexMonotonic(undefined, codex, authoritativeTotal);
}

export function updateHubSelection(
  meta: MetaProgress,
  selection: HubSelectionInput,
  content?: ContentPack,
): HubSelectionResult {
  const pack = resolveSafePack(content);
  const safeMeta: MetaProgress = isRecordObject(meta) ? meta : createDefaultMetaProgress(pack);
  const safeSelection: HubSelectionInput = isRecordObject(selection) ? selection : {};
  const normalizedBase = normalizePrevMetaForNonTerminal(safeMeta, pack);
  const unlockedStarterSet = new Set(normalizedBase.unlockedStarterIds ?? []);
  const unlockedRelicSet = new Set(normalizedBase.unlockedStartingRelicIds ?? []);
  const unlockedDifficultySet = new Set(normalizedBase.unlockedDifficultyIds ?? ['standard']);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  let nextStarterIds: readonly string[];
  const rawSelectionStarters = safeReadPropChecked(safeSelection, 'starterIds');
  if (rawSelectionStarters === INDEX_READ_FAILED) {
    return { ok: false, reason: 'duplicate_or_invalid_starter' };
  }
  if (rawSelectionStarters !== undefined) {
    const starterLen = readBoundedArrayLength(rawSelectionStarters, 3);
    if (starterLen === null || starterLen < 1) {
      return { ok: false, reason: 'invalid_starter_count' };
    }
    const starterList = rawSelectionStarters as readonly unknown[];
    const seen = new Set<string>();
    const validated: string[] = [];
    for (let i = 0; i < starterLen; i += 1) {
      const id = safeReadOwnIndex(starterList, i);
      if (id === INDEX_READ_FAILED || !isValidTrimmedId(id) || seen.has(id)) {
        return { ok: false, reason: 'duplicate_or_invalid_starter' };
      }
      if (!unlockedStarterSet.has(id)) {
        return { ok: false, reason: 'locked_or_unknown_starter' };
      }
      seen.add(id);
      validated.push(id);
    }
    nextStarterIds = validated;
  } else {
    nextStarterIds = resolveValidSelectedStarterIds(
      normalizedBase.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    );
  }

  let nextStartingRelicId: string | null;
  const rawSelectionRelic = safeReadPropChecked(safeSelection, 'startingRelicId');
  if (rawSelectionRelic === INDEX_READ_FAILED) {
    return { ok: false, reason: 'locked_or_unknown_relic' };
  }
  if (rawSelectionRelic !== undefined) {
    if (rawSelectionRelic === null) {
      nextStartingRelicId = null;
    } else if (!isValidTrimmedId(rawSelectionRelic) || !unlockedRelicSet.has(rawSelectionRelic)) {
      return { ok: false, reason: 'locked_or_unknown_relic' };
    } else {
      nextStartingRelicId = rawSelectionRelic;
    }
  } else {
    nextStartingRelicId = resolveValidSelectedStartingRelicId(
      normalizedBase.selectedStartingRelicId,
      unlockedRelicSet,
    );
  }

  let nextDifficultyId: string;
  const rawSelectionDifficulty = safeReadPropChecked(safeSelection, 'difficultyId');
  if (rawSelectionDifficulty === INDEX_READ_FAILED) {
    return { ok: false, reason: 'locked_or_unknown_difficulty' };
  }
  if (rawSelectionDifficulty !== undefined) {
    if (
      !isValidTrimmedId(rawSelectionDifficulty) ||
      !unlockedDifficultySet.has(rawSelectionDifficulty)
    ) {
      return { ok: false, reason: 'locked_or_unknown_difficulty' };
    }
    nextDifficultyId = rawSelectionDifficulty;
  } else {
    nextDifficultyId = resolveValidSelectedDifficultyId(
      normalizedBase.selectedDifficultyId,
      unlockedDifficultySet,
    );
  }

  return {
    ok: true,
    meta: {
      ...normalizedBase,
      selectedStarterIds: nextStarterIds,
      selectedStartingRelicId: nextStartingRelicId,
      selectedDifficultyId: nextDifficultyId,
    },
  };
}

export interface HubRunLoadoutOptions {
  readonly maxFloors?: number;
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly rollStarterAffixes?: boolean;
}

export function buildHubRunLoadout(
  meta: MetaProgress | null,
  content?: ContentPack,
  options?: HubRunLoadoutOptions,
): Loadout {
  const pack = resolveSafePack(content);
  const safeMeta = isRecordObject(meta) ? meta : null;
  const safeOptions = isRecordObject(options) ? options : null;
  const evaluated = evaluateMetaProgress(safeMeta, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  const validStarterIds = resolveValidSelectedStarterIds(
    safeMeta !== null
      ? (safeReadProp(safeMeta, 'selectedStarterIds') as readonly string[] | undefined)
      : undefined,
    unlockedStarterSet,
    fallbackStarters,
  );
  const validRelicId = resolveValidSelectedStartingRelicId(
    safeMeta !== null
      ? (safeReadProp(safeMeta, 'selectedStartingRelicId') as string | null | undefined)
      : undefined,
    unlockedRelicSet,
  );
  const validDifficultyId = resolveValidSelectedDifficultyId(
    safeMeta !== null
      ? (safeReadProp(safeMeta, 'selectedDifficultyId') as string | undefined)
      : undefined,
    unlockedDifficultySet,
  );

  const difficulties = resolvePackDifficulties(pack);
  const selectedDifficultyDef = difficulties.find((d) => safeReadProp(d, 'id') === validDifficultyId);
  const optMaxFloors = safeOptions !== null ? safeReadProp(safeOptions, 'maxFloors') : undefined;
  const diffMaxFloors =
    selectedDifficultyDef !== undefined
      ? safeReadProp(selectedDifficultyDef, 'maxFloors')
      : undefined;
  const resolvedMaxFloors =
    typeof optMaxFloors === 'number'
      ? optMaxFloors
      : typeof diffMaxFloors === 'number'
        ? diffMaxFloors
        : undefined;

  const rawMetaUnlockedRelics =
    safeMeta !== null ? safeReadProp(safeMeta, 'unlockedRelicIds') : undefined;
  const metaUnlockedRelicsLen = readBoundedArrayLength(
    rawMetaUnlockedRelics,
    MAX_SAFE_META_ARRAY_SCAN,
  );
  let safeUnlockedRelicIds: string[] | undefined;
  if (metaUnlockedRelicsLen !== null) {
    safeUnlockedRelicIds = [];
    const seenRelics = new Set<string>();
    const list = rawMetaUnlockedRelics as readonly unknown[];
    for (let i = 0; i < metaUnlockedRelicsLen; i += 1) {
      if (safeUnlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const relicId = safeReadOwnIndex(list, i);
      if (relicId === INDEX_READ_FAILED || typeof relicId !== 'string') {
        continue;
      }
      const trimmed = relicId.trim();
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        safeUnlockedRelicIds.push(trimmed);
      }
    }
  }

  const rawMetaCodex = safeMeta !== null ? safeReadProp(safeMeta, 'codex') : undefined;
  const optRollStarterAffixes =
    safeOptions !== null ? safeReadProp(safeOptions, 'rollStarterAffixes') : undefined;
  const optShrineChoiceMode =
    safeOptions !== null ? safeReadProp(safeOptions, 'shrineChoiceMode') : undefined;
  const optSanctuaryMode =
    safeOptions !== null ? safeReadProp(safeOptions, 'sanctuaryMode') : undefined;
  const optVaultMode = safeOptions !== null ? safeReadProp(safeOptions, 'vaultMode') : undefined;

  return {
    starterParty: validStarterIds.map((speciesId) => ({ speciesId })),
    content: pack,
    ...(rawMetaCodex !== undefined
      ? { codex: normalizeCodexForPack(rawMetaCodex as CodexSnapshot, pack) }
      : {}),
    ...(safeUnlockedRelicIds !== undefined ? { unlockedRelicIds: safeUnlockedRelicIds } : {}),
    ...(validRelicId !== null ? { startingRelicIds: [validRelicId] } : {}),
    ...(validDifficultyId !== 'standard' ? { difficultyId: validDifficultyId } : {}),
    ...(resolvedMaxFloors !== undefined ? { maxFloors: resolvedMaxFloors } : {}),
    ...(typeof optRollStarterAffixes === 'boolean'
      ? { rollStarterAffixes: optRollStarterAffixes }
      : {}),
    ...(typeof optShrineChoiceMode === 'boolean' ? { shrineChoiceMode: optShrineChoiceMode } : {}),
    ...(typeof optSanctuaryMode === 'boolean' ? { sanctuaryMode: optSanctuaryMode } : {}),
    ...(typeof optVaultMode === 'boolean' ? { vaultMode: optVaultMode } : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'altarMode') === true
      ? { altarMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'trapMode') === true
      ? { trapMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'floorThemeMode') === true
      ? { floorThemeMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'dedupeFloorEncounters') === true
      ? { dedupeFloorEncounters: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'battleRewardMode') === true
      ? { battleRewardMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'relicSynergyMode') === true
      ? { relicSynergyMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'eliteTrialMode') === true
      ? { eliteTrialMode: true }
      : {}),
    ...(safeOptions !== null && safeReadProp(safeOptions, 'secretRoomMode') === true
      ? { secretRoomMode: true }
      : {}),
  };
}

function buildUnlockNoticeFromRule(rule: UnlockRuleDef): MetaUnlockNotice {
  const detail =
    typeof rule.detail === 'string' && rule.detail.trim().length > 0
      ? rule.detail.trim()
      : rule.conditionLabel;
  switch (rule.reward.kind) {
    case 'starter_species':
      return {
        id: rule.id,
        kind: 'starter_species',
        title: rule.title,
        detail,
        speciesId: rule.reward.speciesId,
      };
    case 'starting_relic':
      return {
        id: rule.id,
        kind: 'starting_relic',
        title: rule.title,
        detail,
        relicId: rule.reward.relicId,
      };
    case 'difficulty':
      return {
        id: rule.id,
        kind: 'difficulty',
        title: rule.title,
        detail,
        difficultyId: rule.reward.difficultyId,
      };
    default: {
      const _exhaustive: never = rule.reward;
      return _exhaustive;
    }
  }
}

function normalizePrevMetaForNonTerminal(
  prevMeta: MetaProgress | null | undefined,
  pack: ContentPack,
): MetaProgress {
  if (!isRecordObject(prevMeta)) {
    return createDefaultMetaProgress(pack);
  }
  const unlockedRelicIds: string[] = [];
  const rawPrevRelics = safeReadProp(prevMeta, 'unlockedRelicIds');
  const prevRelicsLen = readBoundedArrayLength(rawPrevRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (prevRelicsLen !== null) {
    const relicList = rawPrevRelics as readonly unknown[];
    const seenRelics = new Set<string>();
    for (let i = 0; i < prevRelicsLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const raw = safeReadOwnIndex(relicList, i);
      if (raw === INDEX_READ_FAILED || typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);
  const bestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(safeReadProp(prevMeta, 'bestFloor')));
  const runsCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safeReadProp(prevMeta, 'runsCompleted')),
  );
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(runsCompleted, safeNonNegInt(safeReadProp(prevMeta, 'runsAttempted'))),
  );
  const packSpeciesCount = countSafePackSpecies(pack);
  const rawPrevCodex = safeReadProp(prevMeta, 'codex') as CodexSnapshot | undefined;
  const rawPrevTotal = isRecordObject(rawPrevCodex)
    ? safeReadProp(rawPrevCodex, 'totalSpeciesCount')
    : undefined;
  const prevTotal = isNonNegSafeInt(rawPrevTotal) ? rawPrevTotal : 0;
  const authoritativeTotal =
    packSpeciesCount > 0 ? Math.max(packSpeciesCount, prevTotal) : prevTotal > 0 ? prevTotal : null;
  const emptyCodex: CodexSnapshot = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: Math.max(1, packSpeciesCount),
    globalBonusBp: 0,
  };
  const sanitizedCodex = mergeCodexMonotonic(rawPrevCodex, emptyCodex, authoritativeTotal);
  const base: MetaProgress = {
    codex: sanitizedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);
  const preservedChronicle = sanitizeChronicleForMeta(
    safeReadProp(prevMeta, 'chronicle'),
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );
  const preservedDifficultyRecords = sanitizeDifficultyRecordsForMeta(
    safeReadProp(prevMeta, 'difficultyRecords'),
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );

  const preservedLastRunUnlocks = sanitizeMetaUnlockNoticesForProgression(
    safeReadProp(prevMeta, 'lastRunUnlocks'),
  );
  const safeLastRunSummary = sanitizeHubLastRunSummaryForProgression(
    safeReadProp(prevMeta, 'lastRunSummary'),
  );

  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: resolveValidSelectedStarterIds(
      safeReadProp(prevMeta, 'selectedStarterIds') as readonly string[] | undefined,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      safeReadProp(prevMeta, 'selectedStartingRelicId') as string | null | undefined,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      safeReadProp(prevMeta, 'selectedDifficultyId') as string | undefined,
      unlockedDifficultySet,
    ),
    lastRunSummary: safeLastRunSummary,
    lastRunUnlocks: preservedLastRunUnlocks,
    ...(preservedChronicle !== undefined ? { chronicle: preservedChronicle } : {}),
    ...(preservedDifficultyRecords !== undefined
      ? { difficultyRecords: preservedDifficultyRecords }
      : {}),
  };
}

export function settleRunToMeta(
  prevMeta: MetaProgress | null,
  terminalState: RunState,
  content?: ContentPack,
  options?: { readonly alreadyCountedAttempt?: boolean; readonly recordedOrder?: number },
): MetaProgress {
  const pack = resolveSafePack(content);
  const safePrevMeta = isRecordObject(prevMeta) ? prevMeta : null;
  const terminalPhase = isNonArrayObject(terminalState)
    ? safeReadProp(terminalState, 'phase')
    : undefined;
  if (terminalPhase !== 'victory' && terminalPhase !== 'gameover') {
    return normalizePrevMetaForNonTerminal(safePrevMeta, pack);
  }

  const packSpeciesCount = countSafePackSpecies(pack);
  const authoritativeTotal = packSpeciesCount > 0 ? packSpeciesCount : null;
  const prevCodex = safePrevMeta !== null ? safeReadProp(safePrevMeta, 'codex') : undefined;
  const sanitizedPrevCodex = isRecordObject(prevCodex)
    ? mergeCodexMonotonic(undefined, prevCodex as unknown as CodexSnapshot, authoritativeTotal)
    : undefined;
  const before = evaluateMetaProgress(
    safePrevMeta !== null
      ? {
          codex: sanitizedPrevCodex ?? {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: Math.max(1, packSpeciesCount),
            globalBonusBp: 0,
          },
          unlockedRelicIds: [],
          bestFloor: safeNonNegInt(safeReadProp(safePrevMeta, 'bestFloor')),
          runsCompleted: safeNonNegInt(safeReadProp(safePrevMeta, 'runsCompleted')),
          runsAttempted: safeNonNegInt(safeReadProp(safePrevMeta, 'runsAttempted')),
        }
      : null,
    pack,
  );
  const beforeRuleSet = new Set(before.unlockedRuleIds);

  const unlockedRelicIds: string[] = [];
  const seenRelics = new Set<string>();
  const rawPrevRelics =
    safePrevMeta !== null ? safeReadProp(safePrevMeta, 'unlockedRelicIds') : undefined;
  const prevRelicsLen = readBoundedArrayLength(rawPrevRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (prevRelicsLen !== null) {
    const relicList = rawPrevRelics as readonly unknown[];
    for (let i = 0; i < prevRelicsLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const raw = safeReadOwnIndex(relicList, i);
      if (raw === INDEX_READ_FAILED || typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  const rawTerminalRelics = safeReadProp(terminalState, 'relics');
  const terminalRelicsLen = readBoundedArrayLength(rawTerminalRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (terminalRelicsLen !== null) {
    const relicList = rawTerminalRelics as readonly unknown[];
    for (let i = 0; i < terminalRelicsLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const relic = safeReadOwnIndex(relicList, i);
      if (relic === INDEX_READ_FAILED) {
        continue;
      }
      const rawId = safeReadProp(relic, 'id');
      const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);

  const mergedCodex = mergeCodexMonotonic(
    sanitizedPrevCodex,
    safeReadProp(terminalState, 'codex') as CodexSnapshot,
    authoritativeTotal,
  );

  const isVictory = terminalPhase === 'victory';
  const rawStatsCandidate = safeReadProp(terminalState, 'stats');
  const rawStats = isRecordObject(rawStatsCandidate) ? rawStatsCandidate : null;
  const rawFloorReached = Math.max(
    1,
    safeNonNegInt(safeReadProp(terminalState, 'floor')),
    safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'maxFloorReached') : 0),
  );
  const floorReached = Math.min(MAX_BEST_FLOOR, rawFloorReached);
  const maxFloors = Math.min(
    MAX_BEST_FLOOR,
    Math.max(1, safeNonNegInt(safeReadProp(terminalState, 'maxFloors')), floorReached),
  );
  const bestFloor = Math.min(
    MAX_BEST_FLOOR,
    Math.max(
      safeNonNegInt(safePrevMeta !== null ? safeReadProp(safePrevMeta, 'bestFloor') : 0),
      floorReached,
    ),
  );

  const prevCompleted = Math.min(
    MAX_BOUNDED_RUN_INT,
    safeNonNegInt(safePrevMeta !== null ? safeReadProp(safePrevMeta, 'runsCompleted') : 0),
  );
  const prevAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      prevCompleted,
      safeNonNegInt(safePrevMeta !== null ? safeReadProp(safePrevMeta, 'runsAttempted') : 0),
    ),
  );
  const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, prevCompleted + (isVictory ? 1 : 0));
  const alreadyCountedAttempt = safeReadProp(options, 'alreadyCountedAttempt') === true;
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    alreadyCountedAttempt
      ? Math.max(1, runsCompleted, prevAttempted)
      : Math.max(1, runsCompleted, prevAttempted + 1),
  );

  const mergedBase: MetaProgress = {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };

  const after = evaluateMetaProgress(mergedBase, pack);
  const afterRuleSet = new Set(after.unlockedRuleIds);
  const lastRunUnlocks: MetaUnlockNotice[] = [];
  for (const evaluatedRule of after.rules) {
    if (
      lastRunUnlocks.length < MAX_META_UNLOCK_NOTICES &&
      evaluatedRule.unlocked &&
      afterRuleSet.has(evaluatedRule.rule.id) &&
      !beforeRuleSet.has(evaluatedRule.rule.id)
    ) {
      lastRunUnlocks.push(buildUnlockNoticeFromRule(evaluatedRule.rule));
    }
  }

  const newlyPactedSpeciesIds: string[] = [];
  const rawNewlyPacted = rawStats !== null ? safeReadProp(rawStats, 'newlyPactedSpeciesIds') : undefined;
  const newlyPactedLen = readBoundedArrayLength(rawNewlyPacted, MAX_SAFE_META_ARRAY_SCAN);
  if (newlyPactedLen !== null) {
    const list = rawNewlyPacted as readonly unknown[];
    const seenNewlyPacted = new Set<string>();
    for (let i = 0; i < newlyPactedLen; i += 1) {
      if (newlyPactedSpeciesIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      const rawId = safeReadOwnIndex(list, i);
      if (rawId === INDEX_READ_FAILED || typeof rawId !== 'string') {
        continue;
      }
      const trimmed = rawId.trim();
      const codexEntry =
        isValidBoundedId(trimmed, MAX_ID_LENGTH) &&
        Object.prototype.hasOwnProperty.call(mergedCodex.entries, trimmed)
          ? mergedCodex.entries[trimmed]
          : undefined;
      if (codexEntry !== undefined && codexEntry.pactedCount > 0 && !seenNewlyPacted.has(trimmed)) {
        seenNewlyPacted.add(trimmed);
        newlyPactedSpeciesIds.push(trimmed);
      }
    }
  }

  const unlockedStarterSet = new Set(after.unlockedStarterIds);
  const unlockedRelicSet = new Set(after.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(after.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  const rawTerminalDifficultyId = safeReadProp(terminalState, 'difficultyId');
  const difficultyId =
    typeof rawTerminalDifficultyId === 'string' &&
    isValidTrimmedId(rawTerminalDifficultyId) &&
    unlockedDifficultySet.has(rawTerminalDifficultyId)
      ? rawTerminalDifficultyId
      : 'standard';

  const relicsCollected = terminalRelicsLen !== null ? Math.min(MAX_RELICS, terminalRelicsLen) : 0;
  const maxPossibleBefore = Math.max(
    0,
    mergedCodex.pactedSpeciesCount - newlyPactedSpeciesIds.length,
  );
  const rawPrevCodexBound =
    safePrevMeta === null
      ? 0
      : safeNonNegInt(
          isRecordObject(prevCodex) ? safeReadProp(prevCodex, 'pactedSpeciesCount') : 0,
        );
  const codexBoundBefore = Math.min(MAX_CODEX_ENTRIES, maxPossibleBefore, rawPrevCodexBound);

  const rawDeathCause = rawStats !== null ? safeReadProp(rawStats, 'deathCause') : undefined;
  const trimmedDeathCause =
    !isVictory && typeof rawDeathCause === 'string'
      ? rawDeathCause.trim().slice(0, MAX_DEATH_CAUSE_LEN).trim()
      : '';
  const sanitizedDeathCause =
    trimmedDeathCause.length > 0 && !isUnsafeKey(trimmedDeathCause) ? trimmedDeathCause : null;

  const lastRunSummary: HubLastRunSummary = {
    outcome: isVictory ? 'victory' : 'gameover',
    floorReached,
    maxFloors,
    newlyPactedSpeciesIds,
    battlesWon: Math.min(
      MAX_BOUNDED_RUN_INT,
      safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'battlesWon') : 0),
    ),
    difficultyId,
    deathCause: sanitizedDeathCause,
    relicsCollected,
    codexBoundBefore,
  };

  // Update bounded Run Chronicle (newest-first, <= 10) & Per-Difficulty Mastery Records
  // via shared `chronicleCore` helpers with strict `MAX_BOUNDED_RUN_INT` aggregate sum caps.
  const chronicleDifficulty: DifficultyId = isValidDifficultyId(difficultyId)
    ? difficultyId
    : 'standard';
  const runTurns = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(
      safeNonNegInt(safeReadProp(terminalState, 'tick')),
      safeNonNegInt(rawStats !== null ? safeReadProp(rawStats, 'stepsTaken') : 0),
    ),
  );

  const prevChronicle =
    sanitizeChronicleForMeta(
      safePrevMeta !== null ? safeReadProp(safePrevMeta, 'chronicle') : undefined,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedDifficultySet,
    ) ?? [];
  let maxPrevRunNumber = 0;
  for (let i = 0; i < prevChronicle.length; i += 1) {
    if (prevChronicle[i]!.runNumber > maxPrevRunNumber) {
      maxPrevRunNumber = prevChronicle[i]!.runNumber;
    }
  }

  const prevDiffRecords =
    sanitizeDifficultyRecordsForMeta(
      safePrevMeta !== null ? safeReadProp(safePrevMeta, 'difficultyRecords') : undefined,
      bestFloor,
      prevCompleted,
      prevAttempted,
      unlockedDifficultySet,
    ) ?? {};
  const difficultyRecords = updateDifficultyRecords(
    prevDiffRecords,
    {
      difficulty: chronicleDifficulty,
      outcome: isVictory ? 'victory' : 'defeat',
      maxFloor: floorReached,
      turns: runTurns,
    },
    {
      maxTotalRuns: MAX_BOUNDED_RUN_INT,
      maxTotalVictories: runsCompleted,
    },
  );

  let sumDiffRuns = 0;
  let sumDiffVictories = 0;
  for (const diff of DIFFICULTY_IDS) {
    const rec = Object.prototype.hasOwnProperty.call(difficultyRecords, diff)
      ? difficultyRecords[diff]
      : undefined;
    if (rec !== undefined) {
      sumDiffRuns += rec.runs;
      sumDiffVictories += rec.victories;
    }
  }

  const finalRunsCompleted = Math.min(MAX_BOUNDED_RUN_INT, Math.max(runsCompleted, sumDiffVictories));
  const finalRunsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(runsAttempted, finalRunsCompleted, sumDiffRuns),
  );
  const runNumber = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(finalRunsAttempted, maxPrevRunNumber + 1),
  );
  const rawRecordedOrder = safeReadProp(options, 'recordedOrder');
  const recordedOrder =
    rawRecordedOrder !== undefined && isNonNegSafeInt(rawRecordedOrder)
      ? rawRecordedOrder
      : undefined;

  const knownSpeciesIds = collectSafePackIds(safeReadProp(pack, 'species'));
  const newChronicleEntry = buildChronicleEntryFromRunState(terminalState, {
    runNumber,
    difficulty: chronicleDifficulty,
    floorReached,
    knownSpeciesIds,
    ...(recordedOrder !== undefined ? { recordedOrder } : {}),
  });
  const chronicle = recordRunChronicleEntry(prevChronicle, newChronicleEntry);

  return {
    ...mergedBase,
    runsCompleted: finalRunsCompleted,
    runsAttempted: finalRunsAttempted,
    unlockedStarterIds: after.unlockedStarterIds,
    unlockedStartingRelicIds: after.unlockedStartingRelicIds,
    unlockedDifficultyIds: after.unlockedDifficultyIds,
    unlockedRuleIds: after.unlockedRuleIds,
    selectedStarterIds: resolveValidSelectedStarterIds(
      safePrevMeta !== null
        ? (safeReadProp(safePrevMeta, 'selectedStarterIds') as readonly string[] | undefined)
        : undefined,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      safePrevMeta !== null
        ? (safeReadProp(safePrevMeta, 'selectedStartingRelicId') as string | null | undefined)
        : undefined,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      safePrevMeta !== null
        ? (safeReadProp(safePrevMeta, 'selectedDifficultyId') as string | undefined)
        : undefined,
      unlockedDifficultySet,
    ),
    lastRunSummary,
    lastRunUnlocks,
    chronicle,
    difficultyRecords,
  };
}
