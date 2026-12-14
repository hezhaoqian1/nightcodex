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
  MAX_RELICS,
  MAX_SAFE_ID_LIST_SCAN,
  MAX_SAFE_META_ARRAY_SCAN,
  buildChronicleEntryFromRunState,
  compareCodeUnits,
  isNonNegSafeInt,
  isPositiveSafeInt,
  isUnsafeKey,
  isValidBoundedId,
  isValidDifficultyId,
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

export const DEFAULT_STARTER_SPECIES_IDS = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;

export const DEFAULT_DIFFICULTIES: readonly DifficultyDef[] = [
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
];

const DEFAULT_ASHEN_UNLOCK_DETAIL =
  '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。';

export const DEFAULT_UNLOCK_RULES: readonly UnlockRuleDef[] = SANCTUARY_UNLOCK_RULES.map((rule) =>
  rule.id === 'difficulty_ashen'
    ? {
        ...rule,
        detail: DEFAULT_ASHEN_UNLOCK_DETAIL,
      }
    : rule,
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

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonArrayObject<T>(value: T): value is NonNullable<T> & object {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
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
    if (!Object.prototype.hasOwnProperty.call(arr, i)) {
      continue;
    }
    const item: unknown = arr[i];
    if (isRecordObject(item)) {
      const id = item['id'];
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
  return collectSafePackIds(pack.species).size;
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
      if (!Object.prototype.hasOwnProperty.call(arr, i)) {
        continue;
      }
      const raw = arr[i];
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        trimmed.length <= MAX_ID_LENGTH &&
        !isUnsafeKey(trimmed) &&
        (allowedIds === undefined || allowedIds.has(trimmed)) &&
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
  const knownSpeciesIds = filter?.knownSpeciesIds;
  const knownAffixIds = filter?.knownAffixIds;
  const incomingObj = isRecordObject(incoming) ? incoming : null;
  const incomingEntries =
    incomingObj !== null && isRecordObject(incomingObj['entries'])
      ? (incomingObj['entries'] as Record<string, unknown>)
      : null;

  if (prev === undefined || !isRecordObject(prev)) {
    const cloned: Record<string, CodexEntry> = {};
    let pactedSpeciesCount = 0;
    if (incomingEntries !== null) {
      for (const key of Object.keys(incomingEntries)) {
        if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
          continue;
        }
        const entry = Object.prototype.hasOwnProperty.call(incomingEntries, key)
          ? incomingEntries[key]
          : undefined;
        if (isRecordObject(entry)) {
          const pactedCount = isNonNegSafeInt(entry['pactedCount'])
            ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
            : 0;
          const rawSeenCount = isNonNegSafeInt(entry['seenCount'])
            ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
            : 0;
          const seenCount = Math.max(pactedCount, rawSeenCount);
          if (pactedCount > 0) {
            pactedSpeciesCount += 1;
          }
          cloned[key] = {
            speciesId: key,
            seenCount,
            pactedCount,
            discoveredAffixes: canonicalizeSafeIdList(
              entry['discoveredAffixes'] as readonly string[],
              undefined,
              knownAffixIds,
            ),
          };
        }
      }
    }
    const rawTotal =
      authoritativeTotal !== null
        ? authoritativeTotal
        : incomingObj !== null && isNonNegSafeInt(incomingObj['totalSpeciesCount'])
          ? incomingObj['totalSpeciesCount']
          : 0;
    const totalSpeciesCount = Math.max(rawTotal, pactedSpeciesCount);
    const globalBonusBp =
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0;
    return {
      entries: cloned,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    };
  }

  const prevEntries = isRecordObject(prev.entries)
    ? (prev.entries as Record<string, unknown>)
    : null;
  const mergedEntries: Record<string, CodexEntry> = {};
  if (prevEntries !== null) {
    for (const key of Object.keys(prevEntries)) {
      if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(prevEntries, key)
        ? prevEntries[key]
        : undefined;
      if (isRecordObject(entry)) {
        const pactedCount = isNonNegSafeInt(entry['pactedCount'])
          ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
          : 0;
        const rawSeenCount = isNonNegSafeInt(entry['seenCount'])
          ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
          : 0;
        mergedEntries[key] = {
          speciesId: key,
          seenCount: Math.max(pactedCount, rawSeenCount),
          pactedCount,
          discoveredAffixes: canonicalizeSafeIdList(
            entry['discoveredAffixes'] as readonly string[],
            undefined,
            knownAffixIds,
          ),
        };
      }
    }
  }

  if (incomingEntries !== null) {
    for (const key of Object.keys(incomingEntries)) {
      if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(incomingEntries, key)
        ? incomingEntries[key]
        : undefined;
      if (!isRecordObject(entry)) {
        continue;
      }
      const incomingPacted = isNonNegSafeInt(entry['pactedCount'])
        ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
        : 0;
      const incomingSeenRaw = isNonNegSafeInt(entry['seenCount'])
        ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
        : 0;
      const incomingSeen = Math.max(incomingPacted, incomingSeenRaw);
      const existing = Object.prototype.hasOwnProperty.call(mergedEntries, key)
        ? mergedEntries[key]
        : undefined;
      if (existing === undefined) {
        mergedEntries[key] = {
          speciesId: key,
          seenCount: incomingSeen,
          pactedCount: incomingPacted,
          discoveredAffixes: canonicalizeSafeIdList(
            entry['discoveredAffixes'] as readonly string[],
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
            entry['discoveredAffixes'] as readonly string[],
            knownAffixIds,
          ),
        };
      }
    }
  }

  let pactedSpeciesCount = 0;
  for (const key of Object.keys(mergedEntries)) {
    const entry = mergedEntries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  const incomingTotal =
    incomingObj !== null && isPositiveSafeInt(incomingObj['totalSpeciesCount'])
      ? incomingObj['totalSpeciesCount']
      : 0;
  const prevTotal = isPositiveSafeInt(prev.totalSpeciesCount) ? prev.totalSpeciesCount : 0;
  const baseTotal =
    authoritativeTotal !== null
      ? authoritativeTotal
      : incomingTotal > 0
        ? incomingTotal
        : prevTotal;
  const totalSpeciesCount = Math.max(baseTotal, pactedSpeciesCount);
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries: mergedEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

export function resolveDefaultStarterSpeciesIds(content?: ContentPack): readonly string[] {
  const pack = resolveSafePack(content);
  const knownSpeciesIds = collectSafePackIds(pack.species);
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
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      const raw = list[i];
      if (typeof raw !== 'string') {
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

  const packDefaultStarters = pack.defaultStarterSpeciesIds;
  const packDefaultLen = readBoundedArrayLength(packDefaultStarters, MAX_SAFE_META_ARRAY_SCAN);
  if (packDefaultLen !== null && packDefaultLen > 0) {
    const fromPack = pickFrom(packDefaultStarters);
    if (fromPack.length > 0) {
      return fromPack;
    }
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
  const rawPackDiffs = pack.difficulties;
  const rawPackDiffsLen = readBoundedArrayLength(rawPackDiffs, MAX_SAFE_META_ARRAY_SCAN);
  const rawList: readonly DifficultyDef[] =
    rawPackDiffsLen !== null && rawPackDiffsLen > 0 ? rawPackDiffs! : DEFAULT_DIFFICULTIES;
  const rawListLen =
    rawPackDiffsLen !== null && rawPackDiffsLen > 0 ? rawPackDiffsLen : DEFAULT_DIFFICULTIES.length;

  const seen = new Set<string>();
  const deduped: DifficultyDef[] = [];
  for (let i = 0; i < rawListLen; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawList, i)) {
      continue;
    }
    const diff = rawList[i];
    if (!isNonArrayObject(diff) || !isValidTrimmedId(diff.id) || seen.has(diff.id)) {
      continue;
    }
    seen.add(diff.id);
    deduped.push(diff);
  }

  if (!seen.has('standard')) {
    const fallbackStandard = DEFAULT_DIFFICULTIES[0];
    if (fallbackStandard !== undefined) {
      deduped.unshift(fallbackStandard);
    }
  }

  const safeOrder = (v: number): number =>
    Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  deduped.sort((a, b) => {
    const ao = safeOrder(a.order);
    const bo = safeOrder(b.order);
    if (ao !== bo) {
      return ao < bo ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped;
}

export function resolvePackUnlockRules(content?: ContentPack): readonly UnlockRuleDef[] {
  const pack = resolveSafePack(content);
  const rawPackRules = pack.unlockRules;
  const rawPackRulesLen = readBoundedArrayLength(rawPackRules, MAX_SAFE_META_ARRAY_SCAN);
  const rawRules: readonly UnlockRuleDef[] =
    rawPackRulesLen !== null ? rawPackRules! : DEFAULT_UNLOCK_RULES;
  const rawRulesLen = rawPackRulesLen !== null ? rawPackRulesLen : DEFAULT_UNLOCK_RULES.length;

  const seen = new Set<string>();
  const deduped: UnlockRuleDef[] = [];
  for (let i = 0; i < rawRulesLen; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawRules, i)) {
      continue;
    }
    const rule = rawRules[i];
    if (
      !isNonArrayObject(rule) ||
      !isValidTrimmedId(rule.id) ||
      !isNonArrayObject(rule.condition) ||
      !isNonArrayObject(rule.reward) ||
      seen.has(rule.id)
    ) {
      continue;
    }
    seen.add(rule.id);
    deduped.push(rule);
  }

  const safeOrder = (v: number): number =>
    Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  deduped.sort((a, b) => {
    const ao = safeOrder(a.order);
    const bo = safeOrder(b.order);
    if (ao !== bo) {
      return ao < bo ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped;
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
  const rawSpeciesList = pack.species;
  const speciesListLen = readBoundedArrayLength(rawSpeciesList, MAX_SAFE_META_ARRAY_SCAN);
  if (speciesListLen !== null) {
    const speciesList = rawSpeciesList as readonly SpeciesDef[];
    for (let i = 0; i < speciesListLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(speciesList, i)) {
        continue;
      }
      const sp = speciesList[i];
      if (!isNonArrayObject(sp) || !isValidTrimmedId(sp.id) || knownSpeciesById.has(sp.id)) {
        continue;
      }
      knownSpeciesById.set(sp.id, sp);
      if (Object.prototype.hasOwnProperty.call(clanTotalCount, sp.clan)) {
        clanTotalCount[sp.clan] += 1;
      }
    }
  }

  const knownRelicIds = collectSafePackIds(pack.relics);
  const difficulties = resolvePackDifficulties(pack);
  const knownDifficultyIds = new Set(difficulties.map((d) => d.id));

  const boundSpeciesIds = new Set<string>();
  const clanBoundCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };

  const rawEntries = meta?.codex?.entries;
  if (
    rawEntries !== undefined &&
    rawEntries !== null &&
    typeof rawEntries === 'object' &&
    !Array.isArray(rawEntries)
  ) {
    for (const key of Object.keys(rawEntries)) {
      if (isUnsafeKey(key)) {
        continue;
      }
      const speciesDef = knownSpeciesById.get(key);
      if (speciesDef === undefined) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(rawEntries, key)
        ? rawEntries[key]
        : undefined;
      if (
        entry !== undefined &&
        entry !== null &&
        typeof entry === 'object' &&
        safeNonNegInt(entry.pactedCount) > 0
      ) {
        boundSpeciesIds.add(key);
        if (Object.prototype.hasOwnProperty.call(clanBoundCount, speciesDef.clan)) {
          clanBoundCount[speciesDef.clan] += 1;
        }
      }
    }
  }

  const totalBoundKnown = boundSpeciesIds.size;
  const bestFloor = safeNonNegInt(meta?.bestFloor);
  const runsCompleted = safeNonNegInt(meta?.runsCompleted);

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

export function resolveValidSelectedStarterIds(
  candidate: readonly string[] | undefined,
  unlockedStarterSet: ReadonlySet<string>,
  fallbackStarters: readonly string[],
): readonly string[] {
  const len = readBoundedArrayLength(candidate, 3);
  if (len === null || len < 1) {
    return [...fallbackStarters];
  }
  const list = candidate as readonly unknown[];
  const seen = new Set<string>();
  const picked: string[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(list, i)) {
      return [...fallbackStarters];
    }
    const id = list[i];
    if (!isValidTrimmedId(id) || seen.has(id) || !unlockedStarterSet.has(id)) {
      return [...fallbackStarters];
    }
    seen.add(id);
    picked.push(id);
  }
  return picked.length > 0 ? picked : [...fallbackStarters];
}

export function resolveValidSelectedStartingRelicId(
  candidate: string | null | undefined,
  unlockedRelicSet: ReadonlySet<string>,
): string | null {
  if (candidate === null || candidate === undefined) {
    return null;
  }
  if (!isValidTrimmedId(candidate) || !unlockedRelicSet.has(candidate)) {
    return null;
  }
  return candidate;
}

export function resolveValidSelectedDifficultyId(
  candidate: string | undefined,
  unlockedDifficultySet: ReadonlySet<string>,
): string {
  if (candidate === undefined || !isValidTrimmedId(candidate) || !unlockedDifficultySet.has(candidate)) {
    return 'standard';
  }
  return candidate;
}

export function buildUnlockedRuleMap(
  evaluated: MetaEvaluationResult,
): ReadonlyMap<string, UnlockRuleDef> {
  const unlockedIds = new Set(evaluated.unlockedRuleIds);
  const map = new Map<string, UnlockRuleDef>();
  for (let i = 0; i < evaluated.rules.length; i += 1) {
    const item = evaluated.rules[i]!;
    if (item.unlocked && unlockedIds.has(item.rule.id)) {
      map.set(item.rule.id, item.rule);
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
    if (!Object.prototype.hasOwnProperty.call(list, i)) {
      out.push('');
      continue;
    }
    out.push(list[i] as string);
  }
  return out;
}

export function cloneHubLastRunSummary(summary: HubLastRunSummary): HubLastRunSummary {
  return {
    outcome: summary.outcome,
    floorReached: summary.floorReached,
    maxFloors: summary.maxFloors,
    newlyPactedSpeciesIds: cloneBoundedSummarySpeciesIds(summary.newlyPactedSpeciesIds),
    battlesWon: summary.battlesWon,
    difficultyId: summary.difficultyId,
    deathCause: summary.deathCause,
    ...(summary.relicsCollected !== undefined ? { relicsCollected: summary.relicsCollected } : {}),
    ...(summary.codexBoundBefore !== undefined
      ? { codexBoundBefore: summary.codexBoundBefore }
      : {}),
  };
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
    if (!Object.prototype.hasOwnProperty.call(notices, i)) {
      continue;
    }
    const notice = notices[i]!;
    out.push({
      id: notice.id,
      kind: notice.kind,
      title: notice.title,
      detail: notice.detail,
      ...(notice.speciesId !== undefined ? { speciesId: notice.speciesId } : {}),
      ...(notice.relicId !== undefined ? { relicId: notice.relicId } : {}),
      ...(notice.difficultyId !== undefined ? { difficultyId: notice.difficultyId } : {}),
    });
  }
  return out;
}

function normalizeCodexForPack(codex: CodexSnapshot | undefined, pack: ContentPack): CodexSnapshot {
  const packTotal = countSafePackSpecies(pack);
  if (!isRecordObject(codex)) {
    return {
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: Math.max(1, packTotal),
      globalBonusBp: 0,
    };
  }
  if (!isPositiveSafeInt(packTotal)) {
    return codex;
  }
  const pacted = isNonNegSafeInt(codex.pactedSpeciesCount) ? codex.pactedSpeciesCount : 0;
  const prevTotal = isNonNegSafeInt(codex.totalSpeciesCount) ? codex.totalSpeciesCount : 0;
  const effectiveTotal = Math.max(prevTotal, packTotal, pacted);
  const expectedBp =
    effectiveTotal > 0 ? Math.min(1000, Math.floor((pacted * 1000) / effectiveTotal)) : 0;
  if (codex.totalSpeciesCount === effectiveTotal && codex.globalBonusBp === expectedBp) {
    return codex;
  }
  return {
    ...codex,
    totalSpeciesCount: effectiveTotal,
    globalBonusBp: expectedBp,
  };
}

export function updateHubSelection(
  meta: MetaProgress,
  selection: HubSelectionInput,
  content?: ContentPack,
): HubSelectionResult {
  const pack = resolveSafePack(content);
  const safeMeta: MetaProgress = isRecordObject(meta) ? meta : createDefaultMetaProgress(pack);
  const safeSelection: HubSelectionInput = isRecordObject(selection) ? selection : {};
  const evaluated = evaluateMetaProgress(safeMeta, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  let nextStarterIds: readonly string[];
  if (safeSelection.starterIds !== undefined) {
    const rawSelectionStarters = safeSelection.starterIds;
    const starterLen = readBoundedArrayLength(rawSelectionStarters, 3);
    if (starterLen === null || starterLen < 1) {
      return { ok: false, reason: 'invalid_starter_count' };
    }
    const starterList = rawSelectionStarters as readonly unknown[];
    const seen = new Set<string>();
    const validated: string[] = [];
    for (let i = 0; i < starterLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(starterList, i)) {
        return { ok: false, reason: 'duplicate_or_invalid_starter' };
      }
      const id = starterList[i];
      if (!isValidTrimmedId(id) || seen.has(id)) {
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
      safeMeta.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    );
  }

  let nextStartingRelicId: string | null;
  if (safeSelection.startingRelicId !== undefined) {
    if (safeSelection.startingRelicId === null) {
      nextStartingRelicId = null;
    } else if (
      !isValidTrimmedId(safeSelection.startingRelicId) ||
      !unlockedRelicSet.has(safeSelection.startingRelicId)
    ) {
      return { ok: false, reason: 'locked_or_unknown_relic' };
    } else {
      nextStartingRelicId = safeSelection.startingRelicId;
    }
  } else {
    nextStartingRelicId = resolveValidSelectedStartingRelicId(
      safeMeta.selectedStartingRelicId,
      unlockedRelicSet,
    );
  }

  let nextDifficultyId: string;
  if (safeSelection.difficultyId !== undefined) {
    if (
      !isValidTrimmedId(safeSelection.difficultyId) ||
      !unlockedDifficultySet.has(safeSelection.difficultyId)
    ) {
      return { ok: false, reason: 'locked_or_unknown_difficulty' };
    }
    nextDifficultyId = safeSelection.difficultyId;
  } else {
    nextDifficultyId = resolveValidSelectedDifficultyId(
      safeMeta.selectedDifficultyId,
      unlockedDifficultySet,
    );
  }

  return {
    ok: true,
    meta: {
      ...safeMeta,
      codex: normalizeCodexForPack(safeMeta.codex, pack),
      unlockedStarterIds: evaluated.unlockedStarterIds,
      unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
      unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
      unlockedRuleIds: evaluated.unlockedRuleIds,
      selectedStarterIds: nextStarterIds,
      selectedStartingRelicId: nextStartingRelicId,
      selectedDifficultyId: nextDifficultyId,
      lastRunSummary: safeMeta.lastRunSummary ?? null,
      lastRunUnlocks: Array.isArray(safeMeta.lastRunUnlocks) ? safeMeta.lastRunUnlocks : [],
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
  const evaluated = evaluateMetaProgress(meta, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  const validStarterIds = resolveValidSelectedStarterIds(
    meta?.selectedStarterIds,
    unlockedStarterSet,
    fallbackStarters,
  );
  const validRelicId = resolveValidSelectedStartingRelicId(
    meta?.selectedStartingRelicId,
    unlockedRelicSet,
  );
  const validDifficultyId = resolveValidSelectedDifficultyId(
    meta?.selectedDifficultyId,
    unlockedDifficultySet,
  );

  const difficulties = resolvePackDifficulties(pack);
  const selectedDifficultyDef = difficulties.find((d) => d.id === validDifficultyId);
  const resolvedMaxFloors =
    options?.maxFloors !== undefined
      ? options.maxFloors
      : selectedDifficultyDef?.maxFloors !== undefined
        ? selectedDifficultyDef.maxFloors
        : undefined;

  const rawMetaUnlockedRelics = meta?.unlockedRelicIds;
  const metaUnlockedRelicsLen = readBoundedArrayLength(
    rawMetaUnlockedRelics,
    MAX_SAFE_META_ARRAY_SCAN,
  );
  let safeUnlockedRelicIds: string[] | undefined;
  if (metaUnlockedRelicsLen !== null) {
    safeUnlockedRelicIds = [];
    const list = rawMetaUnlockedRelics as readonly string[];
    for (let i = 0; i < metaUnlockedRelicsLen; i += 1) {
      if (safeUnlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      safeUnlockedRelicIds.push(list[i]!);
    }
  }

  return {
    starterParty: validStarterIds.map((speciesId) => ({ speciesId })),
    content: pack,
    ...(meta?.codex !== undefined ? { codex: normalizeCodexForPack(meta.codex, pack) } : {}),
    ...(safeUnlockedRelicIds !== undefined ? { unlockedRelicIds: safeUnlockedRelicIds } : {}),
    ...(validRelicId !== null ? { startingRelicIds: [validRelicId] } : {}),
    ...(validDifficultyId !== 'standard' ? { difficultyId: validDifficultyId } : {}),
    ...(resolvedMaxFloors !== undefined ? { maxFloors: resolvedMaxFloors } : {}),
    ...(options?.rollStarterAffixes !== undefined
      ? { rollStarterAffixes: options.rollStarterAffixes }
      : {}),
    ...(options?.shrineChoiceMode !== undefined
      ? { shrineChoiceMode: options.shrineChoiceMode }
      : {}),
    ...(options?.sanctuaryMode !== undefined ? { sanctuaryMode: options.sanctuaryMode } : {}),
    ...(options?.vaultMode !== undefined ? { vaultMode: options.vaultMode } : {}),
    ...(options?.altarMode === true ? { altarMode: true } : {}),
    ...(options?.trapMode === true ? { trapMode: true } : {}),
    ...(options?.floorThemeMode === true ? { floorThemeMode: true } : {}),
    ...(options?.dedupeFloorEncounters === true ? { dedupeFloorEncounters: true } : {}),
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
    ...(options?.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    ...(options?.eliteTrialMode === true ? { eliteTrialMode: true } : {}),
    ...(options?.secretRoomMode === true ? { secretRoomMode: true } : {}),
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
  const rawPrevRelics = prevMeta.unlockedRelicIds;
  const prevRelicsLen = readBoundedArrayLength(rawPrevRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (prevRelicsLen !== null) {
    const relicList = rawPrevRelics as readonly unknown[];
    const seenRelics = new Set<string>();
    for (let i = 0; i < prevRelicsLen; i += 1) {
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
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);
  const bestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(prevMeta.bestFloor));
  const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prevMeta.runsCompleted));
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(runsCompleted, safeNonNegInt(prevMeta.runsAttempted)),
  );
  const packSpeciesCount = countSafePackSpecies(pack);
  const authoritativeTotal = packSpeciesCount > 0 ? packSpeciesCount : null;
  const emptyCodex: CodexSnapshot = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: Math.max(1, packSpeciesCount),
    globalBonusBp: 0,
  };
  const sanitizedCodex = mergeCodexMonotonic(prevMeta.codex, emptyCodex, authoritativeTotal);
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
    prevMeta.chronicle,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );
  const preservedDifficultyRecords = sanitizeDifficultyRecordsForMeta(
    prevMeta.difficultyRecords,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );

  const preservedLastRunUnlocks: MetaUnlockNotice[] = [];
  const rawPrevUnlocks = prevMeta.lastRunUnlocks;
  const prevUnlocksLen = readBoundedArrayLength(rawPrevUnlocks, MAX_SAFE_META_ARRAY_SCAN);
  if (prevUnlocksLen !== null) {
    const unlockList = rawPrevUnlocks as readonly MetaUnlockNotice[];
    const limit = Math.min(prevUnlocksLen, MAX_META_UNLOCK_NOTICES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(unlockList, i)) {
        continue;
      }
      preservedLastRunUnlocks.push(unlockList[i]!);
    }
  }

  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: resolveValidSelectedStarterIds(
      prevMeta.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      prevMeta.selectedStartingRelicId,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      prevMeta.selectedDifficultyId,
      unlockedDifficultySet,
    ),
    lastRunSummary: prevMeta.lastRunSummary ?? null,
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
  if (
    terminalState === null ||
    terminalState === undefined ||
    typeof terminalState !== 'object' ||
    (terminalState.phase !== 'victory' && terminalState.phase !== 'gameover')
  ) {
    return normalizePrevMetaForNonTerminal(prevMeta, pack);
  }

  const before = evaluateMetaProgress(prevMeta, pack);
  const beforeRuleSet = new Set(before.unlockedRuleIds);

  const unlockedRelicIds: string[] = [];
  const seenRelics = new Set<string>();
  const rawPrevRelics = prevMeta?.unlockedRelicIds;
  const prevRelicsLen = readBoundedArrayLength(rawPrevRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (prevRelicsLen !== null) {
    const relicList = rawPrevRelics as readonly unknown[];
    for (let i = 0; i < prevRelicsLen; i += 1) {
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
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  const rawTerminalRelics = terminalState.relics;
  const terminalRelicsLen = readBoundedArrayLength(rawTerminalRelics, MAX_SAFE_META_ARRAY_SCAN);
  if (terminalRelicsLen !== null) {
    const relicList = rawTerminalRelics as readonly (typeof terminalState.relics[number] | undefined)[];
    for (let i = 0; i < terminalRelicsLen; i += 1) {
      if (unlockedRelicIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(relicList, i)) {
        continue;
      }
      const relic = relicList[i];
      const trimmed = typeof relic?.id === 'string' ? relic.id.trim() : '';
      if (isValidBoundedId(trimmed, MAX_ID_LENGTH) && !seenRelics.has(trimmed)) {
        seenRelics.add(trimmed);
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);

  const packSpeciesCount = countSafePackSpecies(pack);
  const authoritativeTotal = packSpeciesCount > 0 ? packSpeciesCount : null;
  const mergedCodex = mergeCodexMonotonic(prevMeta?.codex, terminalState.codex, authoritativeTotal);

  const isVictory = terminalState.phase === 'victory';
  const rawStats = isRecordObject(terminalState.stats) ? terminalState.stats : null;
  const rawFloorReached = Math.max(
    1,
    safeNonNegInt(terminalState.floor),
    safeNonNegInt(rawStats?.maxFloorReached),
  );
  const floorReached = Math.min(MAX_BEST_FLOOR, rawFloorReached);
  const maxFloors = Math.min(
    MAX_BEST_FLOOR,
    Math.max(1, safeNonNegInt(terminalState.maxFloors), floorReached),
  );
  const bestFloor = Math.min(
    MAX_BEST_FLOOR,
    Math.max(safeNonNegInt(prevMeta?.bestFloor), floorReached),
  );

  const prevCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prevMeta?.runsCompleted));
  const prevAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(prevCompleted, safeNonNegInt(prevMeta?.runsAttempted)),
  );
  const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, prevCompleted + (isVictory ? 1 : 0));
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    options?.alreadyCountedAttempt === true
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
  const rawNewlyPacted = rawStats?.newlyPactedSpeciesIds;
  const newlyPactedLen = readBoundedArrayLength(rawNewlyPacted, MAX_SAFE_META_ARRAY_SCAN);
  if (newlyPactedLen !== null) {
    const list = rawNewlyPacted as readonly unknown[];
    const seenNewlyPacted = new Set<string>();
    for (let i = 0; i < newlyPactedLen; i += 1) {
      if (newlyPactedSpeciesIds.length >= MAX_ID_ARRAY_LEN) {
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(list, i)) {
        continue;
      }
      const rawId = list[i];
      if (typeof rawId !== 'string') {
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

  const difficultyId =
    typeof terminalState.difficultyId === 'string' &&
    isValidTrimmedId(terminalState.difficultyId) &&
    unlockedDifficultySet.has(terminalState.difficultyId)
      ? terminalState.difficultyId
      : 'standard';

  const relicsCollected = terminalRelicsLen !== null ? Math.min(MAX_RELICS, terminalRelicsLen) : 0;
  const maxPossibleBefore = Math.max(
    0,
    mergedCodex.pactedSpeciesCount - newlyPactedSpeciesIds.length,
  );
  const rawPrevCodexBound = !isRecordObject(prevMeta)
    ? 0
    : safeNonNegInt(isRecordObject(prevMeta.codex) ? prevMeta.codex.pactedSpeciesCount : 0);
  const codexBoundBefore = Math.min(MAX_CODEX_ENTRIES, maxPossibleBefore, rawPrevCodexBound);

  const trimmedDeathCause =
    !isVictory && typeof rawStats?.deathCause === 'string'
      ? rawStats.deathCause.trim().slice(0, MAX_DEATH_CAUSE_LEN).trim()
      : '';
  const sanitizedDeathCause =
    trimmedDeathCause.length > 0 && !isUnsafeKey(trimmedDeathCause) ? trimmedDeathCause : null;

  const lastRunSummary: HubLastRunSummary = {
    outcome: isVictory ? 'victory' : 'gameover',
    floorReached,
    maxFloors,
    newlyPactedSpeciesIds,
    battlesWon: Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(rawStats?.battlesWon)),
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
    Math.max(safeNonNegInt(terminalState.tick), safeNonNegInt(rawStats?.stepsTaken)),
  );

  const prevChronicle =
    sanitizeChronicleForMeta(
      prevMeta?.chronicle,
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
      prevMeta?.difficultyRecords,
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
  const recordedOrder =
    options?.recordedOrder !== undefined && isNonNegSafeInt(options.recordedOrder)
      ? options.recordedOrder
      : undefined;

  const knownSpeciesIds = collectSafePackIds(pack.species);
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
      prevMeta?.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      prevMeta?.selectedStartingRelicId,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      prevMeta?.selectedDifficultyId,
      unlockedDifficultySet,
    ),
    lastRunSummary,
    lastRunUnlocks,
    chronicle,
    difficultyRecords,
  };
}
