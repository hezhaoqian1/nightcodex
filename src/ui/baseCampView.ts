/**
 * Strictly read-only Base Camp (归灯据点) ViewModel types and pure projection for Nightcodex (夜谱).
 *
 * Architecture rule:
 * - Consumes immutable `ContentPack`, `MetaProgress`, and optional starter unlock rules / post-run summary.
 * - Imports simulation contract types strictly from `../sim/index` (never deep sim internals).
 * - Zero game logic, zero RNG, zero state mutation, zero forbidden terms.
 * - Forward-compatible with `MetaProgress.unlockedStarterIds` and `starterUnlockRules`
 *   progression schemas.
 */

import { CONTENT_PACK } from '../data/content-pack';
import { CLAN_LABELS, type ClanId, type ElementId } from '../render/palette';
import {
  evaluateMetaProgress,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  summarizeMetaChronicle,
  type EvaluatedUnlockRule,
  type MetaChronicleSummary,
  type MetaProgress,
} from '../save/storage';
import type { ContentPack, Rarity, SpeciesDef } from '../sim/index';
import type { NewlyBoundBeastView } from './viewModel';

export type { MetaChronicleSummary };

export type BaseCampStarterState = 'selected' | 'unlocked' | 'locked';

export interface BaseCampUnlockRuleDef {
  readonly speciesId: string;
  readonly defaultUnlocked?: boolean;
  readonly conditionLabel: string;
  readonly progressCurrent?: number;
  readonly progressTarget?: number;
  readonly order?: number;
}

export interface BaseCampUnlockNoticeView {
  readonly id: string;
  readonly kind: 'starter' | 'resonance' | 'milestone';
  readonly title: string;
  readonly detail: string;
  readonly speciesId?: string;
}

export interface BaseCampRelicOptionView {
  readonly id: string;
  readonly name: string;
  readonly upside: string;
  readonly downside: string;
  readonly unlocked: boolean;
  readonly selected: boolean;
  readonly conditionLabel: string;
  readonly progressLabel: string | null;
}

export interface BaseCampDifficultyOptionView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly badgeLabel: string | null;
  readonly unlocked: boolean;
  readonly selected: boolean;
  readonly conditionLabel: string;
  readonly progressLabel: string | null;
}

export interface BaseCampStarterOptionView {
  readonly speciesId: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly rarity: Rarity;
  readonly roleLabel: string;
  readonly habitatLabel: string;
  readonly minFloor: number;
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
  readonly state: BaseCampStarterState;
  readonly selectedSlotNumber: 1 | 2 | 3 | null;
  readonly unlockConditionLabel: string;
  readonly unlockProgressLabel: string | null;
  readonly unlockedJustNow: boolean;
  readonly discovered: boolean;
}

export interface BaseCampLastRunView {
  readonly outcome: 'victory' | 'defeat';
  readonly floorReached: number;
  readonly maxFloor: number;
  readonly battlesWon: number;
  readonly relicsCollected: number;
  readonly newlyBoundBeasts: readonly NewlyBoundBeastView[];
  readonly codexBoundBefore: number;
  readonly codexBoundAfter: number;
  readonly codexTotal: number;
  readonly bonusPctAfter: number;
  readonly bonusDeltaLabel: string | null;
  readonly unlockNotices: readonly BaseCampUnlockNoticeView[];
}

export interface BaseCampView {
  readonly codexBoundCount: number;
  readonly codexTotalSpecies: number;
  readonly globalBonusPct: number;
  readonly globalBonusSummary: string;
  readonly runsAttempted: number;
  readonly runsCompleted: number;
  readonly bestFloor: number;
  readonly maxPartySize: number;
  readonly defaultStarterIds: readonly string[];
  readonly selectedStarterIds: readonly string[];
  readonly unlockedCount: number;
  readonly lockedCount: number;
  readonly starters: readonly BaseCampStarterOptionView[];
  readonly lastRun: BaseCampLastRunView | null;
  readonly startingRelicOptions?: readonly BaseCampRelicOptionView[];
  readonly selectedStartingRelicId?: string | null;
  readonly difficultyOptions?: readonly BaseCampDifficultyOptionView[];
  readonly selectedDifficultyId?: string;
  readonly chronicle?: MetaChronicleSummary | null;
}

export type BaseCampMetaInput = MetaProgress & {
  readonly unlockedStarterIds?: readonly string[];
  readonly boundSpeciesIds?: readonly string[];
};

export interface BuildBaseCampViewInput {
  readonly content: ContentPack;
  readonly meta: BaseCampMetaInput;
  readonly selectedStarterIds?: readonly string[];
  readonly unlockedStarterIds?: readonly string[];
  readonly starterUnlockRules?: readonly BaseCampUnlockRuleDef[];
  readonly restrictToStarterPool?: boolean;
  readonly startingRelicOptions?: readonly BaseCampRelicOptionView[];
  readonly selectedStartingRelicId?: string | null;
  readonly difficultyOptions?: readonly BaseCampDifficultyOptionView[];
  readonly selectedDifficultyId?: string;
  readonly lastRun?: BaseCampLastRunView | null;
  readonly chronicle?: MetaChronicleSummary | null;
}

export const DEFAULT_BASE_CAMP_STARTERS = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;

const MAX_BASE_CAMP_PARTY_SIZE = 3;

const CLAN_SORT_ORDER: Readonly<Record<ClanId, number>> = {
  corrode: 0,
  seal: 1,
  echo: 2,
  ember: 3,
};

const ROLE_SUFFIX_LABELS: Readonly<Record<string, string>> = {
  tank: '承伤',
  striker: '强攻',
  breaker: '破盾',
  debuff: '减益',
  controller: '控场',
  support: '辅助',
  skirmisher: '游击',
  bruiser: '缠斗',
};

interface SpeciesHabitatMeta {
  readonly minFloor: number;
  readonly floors: readonly number[];
  readonly hasBossEncounter: boolean;
}

const MAX_BASECAMP_VIEW_SPECIES = 1024;
const MAX_BASECAMP_VIEW_RELICS = 512;
const MAX_BASECAMP_VIEW_ENCOUNTERS = 1024;
const MAX_BASECAMP_VIEW_ENEMY_SLOTS = 64;
const MAX_BASECAMP_VIEW_CODEX_ENTRIES = 1024;
const MAX_BASECAMP_VIEW_RULES = 512;
const MAX_BASECAMP_VIEW_SELECTED = 64;
const MAX_BASECAMP_VIEW_UNLOCKS = 512;
const MAX_BASECAMP_VIEW_DIFFICULTIES = 64;

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isSafeArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeRecord(value: unknown): value is Record<string, unknown> {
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

function safeBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const rawLen = arr.length;
    return typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
      ? Math.min(cap, Math.floor(rawLen))
      : 0;
  } catch {
    return 0;
  }
}

function safeHasOwnIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return false;
  }
}

function safeObjectKeys(obj: Record<string, unknown>, cap: number): string[] {
  try {
    const keys = Object.keys(obj);
    return keys.length <= cap ? keys : keys.slice(0, cap);
  } catch {
    return [];
  }
}

function safeProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

interface ResolvedBaseCampCodexMetrics {
  readonly discoveredSet: ReadonlySet<string>;
  readonly boundSet: ReadonlySet<string>;
  readonly codexTotalSpecies: number;
  readonly codexBoundCount: number;
  readonly effectiveBp: number;
}

function buildValidSpeciesIdSet(content: ContentPack): ReadonlySet<string> {
  const validSpeciesIds = new Set<string>();
  if (!isSafeRecord(content)) {
    return validSpeciesIds;
  }
  const rawSpecies = safeProp(content, 'species');
  if (!isSafeArray(rawSpecies)) {
    return validSpeciesIds;
  }
  const limit = safeBoundedLength(rawSpecies, MAX_BASECAMP_VIEW_SPECIES);
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasOwnIndex(rawSpecies, i)) {
      continue;
    }
    let sp: unknown;
    try {
      sp = rawSpecies[i];
    } catch {
      continue;
    }
    if (isSafeRecord(sp)) {
      const rawId = safeProp(sp, 'id');
      if (typeof rawId === 'string' && boundedBaseCampViewTrim(rawId, 128).length > 0 && !isUnsafeKey(rawId)) {
        validSpeciesIds.add(rawId);
      }
    }
  }
  return validSpeciesIds;
}

/**
 * Single authoritative Codex resonance projection shared by both `buildBaseCampView`
 * and `buildLiveBaseCampView`, ensuring header `+X.X% (M/N)` and `lastRun.bonusPctAfter`
 * never diverge on legacy or malformed saves.
 */
const MAX_BASECAMP_VIEW_TRIM_SCAN = 1024;

function isBaseCampViewWsCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 11 ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function boundedBaseCampViewTrim(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_BASECAMP_VIEW_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isBaseCampViewWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isBaseCampViewWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function resolveBaseCampCodexMetrics(
  _content: ContentPack,
  meta: BaseCampMetaInput,
  validSpeciesIds: ReadonlySet<string>,
): ResolvedBaseCampCodexMetrics {
  const discoveredSet = new Set<string>();
  const boundSet = new Set<string>();
  const safeMeta = isSafeRecord(meta) ? meta : null;
  const rawCodex = safeMeta !== null ? safeProp(safeMeta, 'codex') : null;
  const codex = isSafeRecord(rawCodex) ? rawCodex : null;
  const rawEntriesVal = codex !== null ? safeProp(codex, 'entries') : null;
  const rawEntries = isSafeRecord(rawEntriesVal) ? rawEntriesVal : null;

  if (rawEntries !== null) {
    const entryKeys = safeObjectKeys(rawEntries, MAX_BASECAMP_VIEW_CODEX_ENTRIES);
    for (let i = 0; i < entryKeys.length; i += 1) {
      const key = entryKeys[i]!;
      let hasKey = false;
      try {
        hasKey = !isUnsafeKey(key) && Object.prototype.hasOwnProperty.call(rawEntries, key);
      } catch {
        hasKey = false;
      }
      if (!hasKey) {
        continue;
      }
      const entry = safeProp(rawEntries, key);
      if (!isSafeRecord(entry)) {
        continue;
      }
      const entrySpeciesId = safeProp(entry, 'speciesId');
      const rawId =
        typeof entrySpeciesId === 'string' && entrySpeciesId.length > 0 ? entrySpeciesId : key;
      if (!validSpeciesIds.has(rawId)) {
        continue;
      }
      const pacted = safeNonNegInt(safeProp(entry, 'pactedCount') as number | undefined, 0);
      const seen = safeNonNegInt(safeProp(entry, 'seenCount') as number | undefined, 0);
      if (pacted > 0) {
        boundSet.add(rawId);
        discoveredSet.add(rawId);
      } else if (seen > 0) {
        discoveredSet.add(rawId);
      }
    }
  }

  const rawBoundIds = safeMeta !== null ? safeProp(safeMeta, 'boundSpeciesIds') : null;
  if (isSafeArray(rawBoundIds)) {
    const boundLimit = safeBoundedLength(rawBoundIds, MAX_BASECAMP_VIEW_SPECIES);
    for (let i = 0; i < boundLimit; i += 1) {
      if (!safeHasOwnIndex(rawBoundIds, i)) {
        continue;
      }
      let rawId: unknown;
      try {
        rawId = rawBoundIds[i];
      } catch {
        continue;
      }
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = boundedBaseCampViewTrim(rawId, 128);
      if (validSpeciesIds.has(id)) {
        boundSet.add(id);
        discoveredSet.add(id);
      }
    }
  }

  const rawMetaTotalSpecies = safeNonNegInt(
    (codex !== null ? safeProp(codex, 'totalSpeciesCount') : undefined) as number | undefined,
    0,
  );
  const codexTotalSpecies = Math.max(validSpeciesIds.size, rawMetaTotalSpecies);
  const rawMetaPactedCount = safeNonNegInt(
    (codex !== null ? safeProp(codex, 'pactedSpeciesCount') : undefined) as number | undefined,
    0,
  );
  const codexBoundCount = Math.min(
    codexTotalSpecies,
    Math.max(boundSet.size, rawMetaPactedCount),
  );

  // Project global bonus from CodexSnapshot bp; defensively recompute against expanded
  // catalog totalSpecies when a legacy save carries a stale smaller totalSpeciesCount
  // (e.g. legacy 48/48 save with 1000 bp booting directly into an 84-species Base Camp).
  const rawBp = codex !== null ? safeProp(codex, 'globalBonusBp') : undefined;
  const hasStaleCodexDenominator =
    codexTotalSpecies > 0 &&
    rawMetaTotalSpecies > 0 &&
    rawMetaTotalSpecies < codexTotalSpecies &&
    (boundSet.size > 0 || codexBoundCount >= rawMetaTotalSpecies);

  let effectiveBp: number;
  if (hasStaleCodexDenominator) {
    effectiveBp = Math.min(1000, Math.floor((codexBoundCount * 1000) / codexTotalSpecies));
  } else if (typeof rawBp === 'number' && Number.isFinite(rawBp) && rawBp >= 0) {
    effectiveBp = Math.min(1000, Math.floor(rawBp));
    if (
      effectiveBp === 0 &&
      codexBoundCount > 0 &&
      codexTotalSpecies > 0 &&
      rawMetaPactedCount === 0
    ) {
      effectiveBp = Math.min(1000, Math.floor((codexBoundCount * 1000) / codexTotalSpecies));
    }
  } else if (codexBoundCount > 0 && codexTotalSpecies > 0) {
    effectiveBp = Math.min(1000, Math.floor((codexBoundCount * 1000) / codexTotalSpecies));
  } else {
    effectiveBp = 0;
  }

  return {
    discoveredSet,
    boundSet,
    codexTotalSpecies,
    codexBoundCount,
    effectiveBp,
  };
}

function safeNonNegInt(value: number | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function bpToTenths(bp: number): number {
  if (!Number.isFinite(bp) || bp <= 0) {
    return 0;
  }
  return Math.round(Math.min(1000, bp) / 10);
}

function formatBonusPctNumber(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) {
    return '0';
  }
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace(/\.0$/, '');
}

function formatFloorRuns(sortedFloors: readonly number[]): string {
  if (sortedFloors.length === 0) {
    return '';
  }
  const runs: string[] = [];
  let runStart = sortedFloors[0]!;
  let runEnd = runStart;
  for (let i = 1; i < sortedFloors.length; i += 1) {
    const floor = sortedFloors[i]!;
    if (floor === runEnd) {
      continue;
    }
    if (floor === runEnd + 1) {
      runEnd = floor;
    } else {
      runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
      runStart = floor;
      runEnd = floor;
    }
  }
  runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
  return runs.join('、');
}

const MAX_HABITAT_FLOOR = 99;

function buildHabitatMap(content: ContentPack): ReadonlyMap<string, SpeciesHabitatMeta> {
  const mutable = new Map<
    string,
    { minFloor: number; floorSet: Set<number>; hasBossEncounter: boolean }
  >();

  const record = (speciesId: unknown, floorMin: number, floorMax: number, isBoss: boolean): void => {
    if (typeof speciesId !== 'string') {
      return;
    }
    const id = boundedBaseCampViewTrim(speciesId, 128);
    if (
      id.length === 0 ||
      isUnsafeKey(id) ||
      !Number.isFinite(floorMin) ||
      !Number.isFinite(floorMax)
    ) {
      return;
    }
    const minF = Math.min(MAX_HABITAT_FLOOR, Math.max(1, Math.floor(floorMin)));
    const maxF = Math.min(MAX_HABITAT_FLOOR, Math.max(minF, Math.floor(floorMax)));
    let info = mutable.get(id);
    if (info === undefined) {
      info = { minFloor: minF, floorSet: new Set<number>(), hasBossEncounter: isBoss };
      mutable.set(id, info);
    } else {
      info.minFloor = Math.min(info.minFloor, minF);
      info.hasBossEncounter = info.hasBossEncounter || isBoss;
    }
    for (let f = minF; f <= maxF; f += 1) {
      info.floorSet.add(f);
    }
  };

  const rawEncounters = isSafeRecord(content) ? safeProp(content, 'encounters') : null;
  if (isSafeArray(rawEncounters)) {
    const encLimit = safeBoundedLength(rawEncounters, MAX_BASECAMP_VIEW_ENCOUNTERS);
    for (let i = 0; i < encLimit; i += 1) {
      if (!safeHasOwnIndex(rawEncounters, i)) {
        continue;
      }
      let enc: unknown;
      try {
        enc = rawEncounters[i];
      } catch {
        continue;
      }
      if (!isSafeRecord(enc)) {
        continue;
      }
      const floorMin = safeProp(enc, 'floorMin') as number;
      const floorMax = safeProp(enc, 'floorMax') as number;
      const isBoss = safeProp(enc, 'tier') === 'boss';
      record(safeProp(enc, 'speciesId'), floorMin, floorMax, isBoss);
      const partnerSpeciesId = safeProp(enc, 'partnerSpeciesId');
      if (partnerSpeciesId) {
        record(partnerSpeciesId, floorMin, floorMax, false);
      }
      const rawEnemySlots = safeProp(enc, 'enemySlots');
      if (isSafeArray(rawEnemySlots)) {
        const slotLimit = safeBoundedLength(rawEnemySlots, MAX_BASECAMP_VIEW_ENEMY_SLOTS);
        for (let j = 0; j < slotLimit; j += 1) {
          if (!safeHasOwnIndex(rawEnemySlots, j)) {
            continue;
          }
          let slot: unknown;
          try {
            slot = rawEnemySlots[j];
          } catch {
            continue;
          }
          if (!isSafeRecord(slot)) {
            continue;
          }
          record(
            safeProp(slot, 'speciesId'),
            floorMin,
            floorMax,
            isBoss && safeProp(slot, 'row') === 'front',
          );
        }
      }
    }
  }

  const out = new Map<string, SpeciesHabitatMeta>();
  for (const [id, info] of mutable) {
    const floors = Array.from(info.floorSet).sort((a, b) => a - b);
    out.set(id, {
      minFloor: floors[0] ?? info.minFloor,
      floors,
      hasBossEncounter: info.hasBossEncounter,
    });
  }
  return out;
}

function resolveRoleLabel(species: SpeciesDef): string {
  const spRec = species as unknown as Record<string, unknown>;
  const rawTitle = safeProp(spRec, 'title');
  const title = boundedBaseCampViewTrim(rawTitle, 128);
  const dotIdx = title.lastIndexOf('·');
  if (dotIdx >= 0) {
    const tail = title.slice(dotIdx + 1).trim();
    if (tail.length > 0) {
      return tail;
    }
  }
  const rawSilhouette = safeProp(spRec, 'silhouetteId');
  const silhouette = boundedBaseCampViewTrim(rawSilhouette, 128);
  const underscoreIdx = silhouette.indexOf('_');
  if (underscoreIdx >= 0) {
    const suffix = silhouette.slice(underscoreIdx + 1).trim().toLowerCase();
    const mapped = Object.prototype.hasOwnProperty.call(ROLE_SUFFIX_LABELS, suffix)
      ? ROLE_SUFFIX_LABELS[suffix]
      : undefined;
    if (mapped) {
      return mapped;
    }
  }
  return safeProp(spRec, 'preferredRow') === 'front' ? '前排' : '后排';
}

function formatSpeciesHabitat(
  species: SpeciesDef,
  habitat: SpeciesHabitatMeta | undefined,
  isDefaultStarter: boolean,
): { readonly minFloor: number; readonly habitatLabel: string } {
  if (habitat !== undefined && habitat.floors.length > 0) {
    const range = `第 ${formatFloorRuns(habitat.floors)} 层`;
    const spRec = species as unknown as Record<string, unknown>;
    const isBoss = habitat.hasBossEncounter || safeProp(spRec, 'rarity') === 'boss';
    return {
      minFloor: habitat.minFloor,
      habitatLabel: isBoss ? `${range}·镇守` : range,
    };
  }
  return {
    minFloor: 1,
    habitatLabel: isDefaultStarter ? '据点初随' : '深层夜墟',
  };
}

function deriveLockedCondition(
  species: SpeciesDef,
  minFloor: number,
  habitatLabel: string,
  bestFloor: number,
  discovered: boolean,
  rule: BaseCampUnlockRuleDef | undefined,
): { readonly conditionLabel: string; readonly progressLabel: string | null } {
  const ruleRec =
    rule !== undefined && isSafeRecord(rule) ? (rule as unknown as Record<string, unknown>) : null;
  const rawRuleCond = ruleRec !== null ? safeProp(ruleRec, 'conditionLabel') : undefined;
  const trimmedRuleCond = boundedBaseCampViewTrim(rawRuleCond, 256);
  if (trimmedRuleCond.length > 0) {
    let progressLabel: string | null = null;
    const rawCur = ruleRec !== null ? safeProp(ruleRec, 'progressCurrent') : undefined;
    const rawTgt = ruleRec !== null ? safeProp(ruleRec, 'progressTarget') : undefined;
    if (
      typeof rawCur === 'number' &&
      typeof rawTgt === 'number' &&
      Number.isFinite(rawCur) &&
      Number.isFinite(rawTgt) &&
      rawTgt > 0
    ) {
      const tgt = Math.max(1, Math.floor(rawTgt));
      const cur = Math.max(0, Math.min(tgt, Math.floor(rawCur)));
      progressLabel = `${cur}/${tgt}`;
    }
    return {
      conditionLabel: trimmedRuleCond,
      progressLabel,
    };
  }

  if (minFloor > bestFloor) {
    const spRec = species as unknown as Record<string, unknown>;
    const rawClan = safeProp(spRec, 'clan');
    const safeClanName =
      typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, rawClan)
        ? CLAN_LABELS[rawClan as ClanId].name
        : '未知族系';
    const rawName = safeProp(spRec, 'name');
    const safeName = typeof rawName === 'string' ? rawName : '';
    const rawRarity = safeProp(spRec, 'rarity');
    const targetPhrase = discovered
      ? `并结契录谱「${safeName}」`
      : rawRarity === 'boss'
        ? `击败镇守并结契此${safeClanName}首领`
        : `遭遇并结契此${safeClanName}夜兽`;
    return {
      conditionLabel: `差：抵达第 ${minFloor} 层${targetPhrase}（最高第 ${bestFloor}/${minFloor} 层）`,
      progressLabel: `第 ${bestFloor}/${minFloor} 层`,
    };
  }

  if (discovered) {
    const spRec = species as unknown as Record<string, unknown>;
    const rawDiscName = safeProp(spRec, 'name');
    const safeDiscName = typeof rawDiscName === 'string' ? rawDiscName : '';
    return {
      conditionLabel: `差：于${habitatLabel}再次交锋并成功结契「${safeDiscName}」`,
      progressLabel: '已遭遇 · 待结契',
    };
  }

  return {
    conditionLabel: `差：探索${habitatLabel}遭遇并结契入谱`,
    progressLabel: `未遭遇 · ${habitatLabel}`,
  };
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  try {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) {
      const child = (value as Record<string, unknown>)[keys[i]!];
      if (child !== null && typeof child === 'object') {
        deepFreeze(child);
      }
    }
  } catch {
    // Ignore non-extensible or revoked Proxy values during freeze.
  }
  return value;
}

/**
 * Pure, deterministic Base Camp ViewModel projection.
 */
export function buildBaseCampView(input: BuildBaseCampViewInput): BaseCampView {
  const safeInput = isSafeRecord(input)
    ? (input as unknown as BuildBaseCampViewInput)
    : ({} as BuildBaseCampViewInput);
  const rawContent = safeProp(safeInput as unknown as Record<string, unknown>, 'content');
  const content: ContentPack = isSafeRecord(rawContent)
    ? (rawContent as unknown as ContentPack)
    : ({ species: [], skills: [], relics: [], encounters: [] } as unknown as ContentPack);
  const rawMeta = safeProp(safeInput as unknown as Record<string, unknown>, 'meta');
  const meta: BaseCampMetaInput = isSafeRecord(rawMeta)
    ? (rawMeta as unknown as BaseCampMetaInput)
    : ({} as BaseCampMetaInput);
  const rawLastRun = safeProp(safeInput as unknown as Record<string, unknown>, 'lastRun');
  const lastRun: BaseCampLastRunView | null = isSafeRecord(rawLastRun)
    ? (rawLastRun as unknown as BaseCampLastRunView)
    : null;
  const maxPartySize = MAX_BASE_CAMP_PARTY_SIZE;

  const validSpeciesIds = buildValidSpeciesIdSet(content);

  const ruleBySpeciesId = new Map<string, BaseCampUnlockRuleDef>();
  const rawRules = safeProp(safeInput as unknown as Record<string, unknown>, 'starterUnlockRules');
  if (isSafeArray(rawRules)) {
    const ruleLimit = safeBoundedLength(rawRules, MAX_BASECAMP_VIEW_RULES);
    for (let i = 0; i < ruleLimit; i += 1) {
      if (!safeHasOwnIndex(rawRules, i)) {
        continue;
      }
      let rule: unknown;
      try {
        rule = rawRules[i];
      } catch {
        continue;
      }
      if (!isSafeRecord(rule)) {
        continue;
      }
      const rawRuleSpeciesId = safeProp(rule, 'speciesId');
      if (typeof rawRuleSpeciesId !== 'string') {
        continue;
      }
      const id = boundedBaseCampViewTrim(rawRuleSpeciesId, 128);
      if (
        id.length > 0 &&
        !isUnsafeKey(id) &&
        validSpeciesIds.has(id) &&
        !ruleBySpeciesId.has(id)
      ) {
        ruleBySpeciesId.set(id, rule as unknown as BaseCampUnlockRuleDef);
      }
    }
  }

  // Extract discovered, bound species & authoritative Codex bonus via unified helper
  const codexMetrics = resolveBaseCampCodexMetrics(content, meta, validSpeciesIds);
  const { discoveredSet, boundSet, codexTotalSpecies, codexBoundCount, effectiveBp } = codexMetrics;

  // Resolve default starters (standard 3 + any rule marked defaultUnlocked)
  const defaultStarterList: string[] = [];
  const defaultStarterSet = new Set<string>();
  const addDefaultStarter = (id: string): void => {
    if (validSpeciesIds.has(id) && !defaultStarterSet.has(id)) {
      defaultStarterSet.add(id);
      defaultStarterList.push(id);
    }
  };
  for (const id of DEFAULT_BASE_CAMP_STARTERS) {
    addDefaultStarter(id);
  }
  for (const [ruleSpId, rule] of ruleBySpeciesId.entries()) {
    if (safeProp(rule as unknown as Record<string, unknown>, 'defaultUnlocked') === true) {
      addDefaultStarter(ruleSpId);
    }
  }
  const rawContentSpecies = safeProp(content as unknown as Record<string, unknown>, 'species');
  if (defaultStarterList.length === 0 && isSafeArray(rawContentSpecies)) {
    const spLimit = safeBoundedLength(rawContentSpecies, MAX_BASECAMP_VIEW_SPECIES);
    for (let i = 0; i < spLimit; i += 1) {
      if (!safeHasOwnIndex(rawContentSpecies, i)) {
        continue;
      }
      let sp: unknown;
      try {
        sp = rawContentSpecies[i];
      } catch {
        continue;
      }
      if (isSafeRecord(sp)) {
        const spId = safeProp(sp, 'id');
        if (typeof spId === 'string') {
          addDefaultStarter(spId);
          if (defaultStarterList.length >= maxPartySize) {
            break;
          }
        }
      }
    }
  }

  // Resolve unlocked starter set
  const unlockedSet = new Set<string>(defaultStarterList);
  const rawInputUnlocked = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'unlockedStarterIds',
  );
  const rawMetaUnlocked = safeProp(meta as unknown as Record<string, unknown>, 'unlockedStarterIds');
  const explicitUnlocked = rawInputUnlocked !== undefined ? rawInputUnlocked : rawMetaUnlocked;
  if (isSafeArray(explicitUnlocked)) {
    const unlockedLimit = safeBoundedLength(explicitUnlocked, MAX_BASECAMP_VIEW_SPECIES);
    for (let i = 0; i < unlockedLimit; i += 1) {
      if (!safeHasOwnIndex(explicitUnlocked, i)) {
        continue;
      }
      let rawId: unknown;
      try {
        rawId = explicitUnlocked[i];
      } catch {
        continue;
      }
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = boundedBaseCampViewTrim(rawId, 128);
      if (validSpeciesIds.has(id)) {
        unlockedSet.add(id);
      }
    }
  } else {
    for (const id of boundSet) {
      unlockedSet.add(id);
    }
  }

  // Sanitize selectedStarterIds strictly against unlocked starters (deduped, capped to 3; fallback to defaults if empty)
  const selectedList: string[] = [];
  const rawSelectedStarterIds = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'selectedStarterIds',
  );
  if (isSafeArray(rawSelectedStarterIds)) {
    const selectedLimit = safeBoundedLength(rawSelectedStarterIds, MAX_BASECAMP_VIEW_SELECTED);
    for (let i = 0; i < selectedLimit; i += 1) {
      if (!safeHasOwnIndex(rawSelectedStarterIds, i)) {
        continue;
      }
      let rawId: unknown;
      try {
        rawId = rawSelectedStarterIds[i];
      } catch {
        continue;
      }
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = boundedBaseCampViewTrim(rawId, 128);
      if (unlockedSet.has(id) && !selectedList.includes(id)) {
        selectedList.push(id);
        if (selectedList.length >= maxPartySize) {
          break;
        }
      }
    }
  }
  if (selectedList.length === 0) {
    for (const id of defaultStarterList) {
      if (unlockedSet.has(id) && !selectedList.includes(id)) {
        selectedList.push(id);
        if (selectedList.length >= maxPartySize) {
          break;
        }
      }
    }
  }

  const slotBySpeciesId = new Map<string, 1 | 2 | 3>();
  selectedList.forEach((id, idx) => {
    if (idx === 0) slotBySpeciesId.set(id, 1);
    else if (idx === 1) slotBySpeciesId.set(id, 2);
    else if (idx === 2) slotBySpeciesId.set(id, 3);
  });

  // Identify newly unlocked starters from lastRun
  const unlockedJustNowSet = new Set<string>();
  if (lastRun !== null) {
    const rawLastRunBeasts = safeProp(
      lastRun as unknown as Record<string, unknown>,
      'newlyBoundBeasts',
    );
    if (isSafeArray(rawLastRunBeasts)) {
      const beastLimit = safeBoundedLength(rawLastRunBeasts, MAX_BASECAMP_VIEW_UNLOCKS);
      for (let i = 0; i < beastLimit; i += 1) {
        if (!safeHasOwnIndex(rawLastRunBeasts, i)) {
          continue;
        }
        let beast: unknown;
        try {
          beast = rawLastRunBeasts[i];
        } catch {
          continue;
        }
        if (isSafeRecord(beast)) {
          const beastId = safeProp(beast, 'speciesId');
          if (
            typeof beastId === 'string' &&
            unlockedSet.has(beastId) &&
            !defaultStarterSet.has(beastId)
          ) {
            unlockedJustNowSet.add(beastId);
          }
        }
      }
    }
    const rawLastRunNotices = safeProp(
      lastRun as unknown as Record<string, unknown>,
      'unlockNotices',
    );
    if (isSafeArray(rawLastRunNotices)) {
      const noticeLimit = safeBoundedLength(rawLastRunNotices, MAX_BASECAMP_VIEW_UNLOCKS);
      for (let i = 0; i < noticeLimit; i += 1) {
        if (!safeHasOwnIndex(rawLastRunNotices, i)) {
          continue;
        }
        let notice: unknown;
        try {
          notice = rawLastRunNotices[i];
        } catch {
          continue;
        }
        if (isSafeRecord(notice)) {
          const noticeKind = safeProp(notice, 'kind');
          const noticeSpeciesId = safeProp(notice, 'speciesId');
          if (
            noticeKind === 'starter' &&
            typeof noticeSpeciesId === 'string' &&
            unlockedSet.has(noticeSpeciesId)
          ) {
            unlockedJustNowSet.add(noticeSpeciesId);
          }
        }
      }
    }
  }

  const habitatBySpecies = buildHabitatMap(content);
  const bestFloor = safeNonNegInt(
    safeProp(meta as unknown as Record<string, unknown>, 'bestFloor') as number | undefined,
    0,
  );
  const runsAttempted = safeNonNegInt(
    safeProp(meta as unknown as Record<string, unknown>, 'runsAttempted') as number | undefined,
    0,
  );
  const runsCompleted = safeNonNegInt(
    safeProp(meta as unknown as Record<string, unknown>, 'runsCompleted') as number | undefined,
    0,
  );

  const globalBonusPct = bpToTenths(effectiveBp) / 10;
  const formattedBonusPct = formatBonusPctNumber(globalBonusPct);
  const globalBonusSummary =
    globalBonusPct > 0
      ? `兽谱共鸣：下局全员开局气血/攻/防 +${formattedBonusPct}%（${codexBoundCount}/${codexTotalSpecies}，满谱 +10%）`
      : `兽谱共鸣：已收录 ${codexBoundCount}/${codexTotalSpecies}，结契更多夜兽可永久提升开局属性`;

  // Build starter options
  const startersWithSortMeta: Array<{
    readonly view: BaseCampStarterOptionView;
    readonly ruleOrder: number | undefined;
    readonly isDefault: boolean;
  }> = [];

  const starterPoolFilterSet =
    safeProp(safeInput as unknown as Record<string, unknown>, 'restrictToStarterPool') === true
      ? new Set<string>([...defaultStarterSet, ...ruleBySpeciesId.keys(), ...unlockedSet])
      : null;

  if (isSafeArray(rawContentSpecies)) {
    const speciesLimit = safeBoundedLength(rawContentSpecies, MAX_BASECAMP_VIEW_SPECIES);
    for (let i = 0; i < speciesLimit; i += 1) {
      if (!safeHasOwnIndex(rawContentSpecies, i)) {
        continue;
      }
      let rawSpeciesItem: unknown;
      try {
        rawSpeciesItem = rawContentSpecies[i];
      } catch {
        continue;
      }
      if (!isSafeRecord(rawSpeciesItem)) {
        continue;
      }
      const rawSpeciesId = safeProp(rawSpeciesItem, 'id');
      if (typeof rawSpeciesId !== 'string' || !validSpeciesIds.has(rawSpeciesId)) {
        continue;
      }
      const speciesId = rawSpeciesId;
      const species = rawSpeciesItem as unknown as SpeciesDef;
      if (starterPoolFilterSet !== null && !starterPoolFilterSet.has(speciesId)) {
        continue;
      }
      const isDefault = defaultStarterSet.has(speciesId);
      const isUnlocked = unlockedSet.has(speciesId);
      const slotNumber = slotBySpeciesId.get(speciesId) ?? null;
      const state: BaseCampStarterState =
        slotNumber !== null ? 'selected' : isUnlocked ? 'unlocked' : 'locked';
      const discovered = isUnlocked || discoveredSet.has(speciesId);
      const unlockedJustNow = isUnlocked && unlockedJustNowSet.has(speciesId);
      const rule = ruleBySpeciesId.get(speciesId);
      const { minFloor, habitatLabel } = formatSpeciesHabitat(
        species,
        habitatBySpecies.get(speciesId),
        isDefault,
      );

      let unlockConditionLabel: string;
      let unlockProgressLabel: string | null;
      const ruleRec =
        rule !== undefined && isSafeRecord(rule) ? (rule as unknown as Record<string, unknown>) : null;
      if (state === 'locked') {
        const derived = deriveLockedCondition(
          species,
          minFloor,
          habitatLabel,
          bestFloor,
          discovered,
          rule,
        );
        unlockConditionLabel = derived.conditionLabel;
        unlockProgressLabel = derived.progressLabel;
      } else {
        const rawCond = ruleRec !== null ? safeProp(ruleRec, 'conditionLabel') : undefined;
        unlockConditionLabel =
          boundedBaseCampViewTrim(rawCond, 256) ||
          (isDefault ? '据点初随 · 默认可出战' : '已结契入谱 · 可编入阵容');
        unlockProgressLabel = null;
      }

      const rawBaseStats = safeProp(rawSpeciesItem, 'baseStats');
      const safeStats = isSafeRecord(rawBaseStats) ? rawBaseStats : null;
      const rawRuleOrder = ruleRec !== null ? safeProp(ruleRec, 'order') : undefined;
      startersWithSortMeta.push({
        view: {
          speciesId,
          name: safeProp(rawSpeciesItem, 'name') as SpeciesDef['name'],
          clan: safeProp(rawSpeciesItem, 'clan') as SpeciesDef['clan'],
          element: safeProp(rawSpeciesItem, 'element') as SpeciesDef['element'],
          rarity: safeProp(rawSpeciesItem, 'rarity') as SpeciesDef['rarity'],
          roleLabel: resolveRoleLabel(species),
          habitatLabel,
          minFloor,
          maxHp: Math.max(
            1,
            safeNonNegInt(
              (safeStats !== null ? safeProp(safeStats, 'maxHp') : undefined) as number | undefined,
              1,
            ),
          ),
          atk: Math.max(
            1,
            safeNonNegInt(
              (safeStats !== null ? safeProp(safeStats, 'atk') : undefined) as number | undefined,
              1,
            ),
          ),
          def: safeNonNegInt(
            (safeStats !== null ? safeProp(safeStats, 'def') : undefined) as number | undefined,
            0,
          ),
          spd: Math.max(
            1,
            safeNonNegInt(
              (safeStats !== null ? safeProp(safeStats, 'spd') : undefined) as number | undefined,
              1,
            ),
          ),
          state,
          selectedSlotNumber: slotNumber,
          unlockConditionLabel,
          unlockProgressLabel,
          unlockedJustNow,
          discovered,
        },
        ruleOrder:
          typeof rawRuleOrder === 'number' && Number.isFinite(rawRuleOrder)
            ? rawRuleOrder
            : undefined,
        isDefault,
      });
    }
  }

  // Deterministic sort: Selected ([1],[2],[3]) -> Newly Unlocked -> Other Unlocked -> Locked (minFloor asc, clan)
  startersWithSortMeta.sort((a, b) => {
    const bucketA =
      a.view.state === 'selected'
        ? 0
        : a.view.state === 'unlocked' && a.view.unlockedJustNow
          ? 1
          : a.view.state === 'unlocked'
            ? 2
            : 3;
    const bucketB =
      b.view.state === 'selected'
        ? 0
        : b.view.state === 'unlocked' && b.view.unlockedJustNow
          ? 1
          : b.view.state === 'unlocked'
            ? 2
            : 3;
    if (bucketA !== bucketB) {
      return bucketA - bucketB;
    }
    if (bucketA === 0) {
      return (a.view.selectedSlotNumber ?? 99) - (b.view.selectedSlotNumber ?? 99);
    }
    if (a.ruleOrder !== undefined || b.ruleOrder !== undefined) {
      const ordA = a.ruleOrder ?? Number.MAX_SAFE_INTEGER;
      const ordB = b.ruleOrder ?? Number.MAX_SAFE_INTEGER;
      if (ordA !== ordB) {
        return ordA - ordB;
      }
    }
    if (bucketA === 2 && a.isDefault !== b.isDefault) {
      return a.isDefault ? -1 : 1;
    }
    if (a.view.minFloor !== b.view.minFloor) {
      return a.view.minFloor - b.view.minFloor;
    }
    const orderA =
      typeof a.view.clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, a.view.clan)
        ? CLAN_SORT_ORDER[a.view.clan as ClanId]
        : 99;
    const orderB =
      typeof b.view.clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, b.view.clan)
        ? CLAN_SORT_ORDER[b.view.clan as ClanId]
        : 99;
    const clanDiff = orderA - orderB;
    if (clanDiff !== 0) {
      return clanDiff;
    }
    if (bucketA === 3 && a.view.discovered !== b.view.discovered) {
      return a.view.discovered ? -1 : 1;
    }
    return compareCodeUnits(a.view.speciesId, b.view.speciesId);
  });

  const starters = startersWithSortMeta.map((item) => item.view);
  let unlockedCount = 0;
  let lockedCount = 0;
  for (const s of starters) {
    if (s.state === 'locked') {
      lockedCount += 1;
    } else {
      unlockedCount += 1;
    }
  }

  const rawStartingRelicOpts = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'startingRelicOptions',
  );
  let safeStartingRelicOptions: BaseCampRelicOptionView[] | undefined;
  if (rawStartingRelicOpts !== undefined) {
    safeStartingRelicOptions = [];
    if (isSafeArray(rawStartingRelicOpts)) {
      const relicOptLimit = safeBoundedLength(rawStartingRelicOpts, MAX_BASECAMP_VIEW_RELICS);
      for (let i = 0; i < relicOptLimit; i += 1) {
        if (!safeHasOwnIndex(rawStartingRelicOpts, i)) {
          continue;
        }
        let item: unknown;
        try {
          item = rawStartingRelicOpts[i];
        } catch {
          continue;
        }
        if (isSafeRecord(item)) {
          safeStartingRelicOptions.push(item as unknown as BaseCampRelicOptionView);
        }
      }
    }
  }
  const rawDifficultyOpts = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'difficultyOptions',
  );
  let safeDifficultyOptions: BaseCampDifficultyOptionView[] | undefined;
  if (rawDifficultyOpts !== undefined) {
    safeDifficultyOptions = [];
    if (isSafeArray(rawDifficultyOpts)) {
      const diffOptLimit = safeBoundedLength(rawDifficultyOpts, MAX_BASECAMP_VIEW_DIFFICULTIES);
      for (let i = 0; i < diffOptLimit; i += 1) {
        if (!safeHasOwnIndex(rawDifficultyOpts, i)) {
          continue;
        }
        let item: unknown;
        try {
          item = rawDifficultyOpts[i];
        } catch {
          continue;
        }
        if (isSafeRecord(item)) {
          safeDifficultyOptions.push(item as unknown as BaseCampDifficultyOptionView);
        }
      }
    }
  }
  const rawChronicle = safeProp(safeInput as unknown as Record<string, unknown>, 'chronicle');
  const safeSelectedRelicId = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'selectedStartingRelicId',
  );
  const safeSelectedDiffId = safeProp(
    safeInput as unknown as Record<string, unknown>,
    'selectedDifficultyId',
  );

  return {
    codexBoundCount,
    codexTotalSpecies,
    globalBonusPct,
    globalBonusSummary,
    runsAttempted,
    runsCompleted,
    bestFloor,
    maxPartySize,
    defaultStarterIds: defaultStarterList.slice(0, maxPartySize),
    selectedStarterIds: selectedList,
    unlockedCount,
    lockedCount,
    starters,
    lastRun,
    ...(safeStartingRelicOptions !== undefined
      ? {
          startingRelicOptions: safeStartingRelicOptions,
          selectedStartingRelicId:
            typeof safeSelectedRelicId === 'string' ? safeSelectedRelicId : null,
        }
      : {}),
    ...(safeDifficultyOptions !== undefined
      ? {
          difficultyOptions: safeDifficultyOptions,
          selectedDifficultyId:
            typeof safeSelectedDiffId === 'string' ? safeSelectedDiffId : 'standard',
        }
      : {}),
    ...(rawChronicle !== undefined
      ? {
          chronicle: isSafeRecord(rawChronicle)
            ? (rawChronicle as unknown as MetaChronicleSummary)
            : null,
        }
      : {}),
  };
}

function buildRelicAndDifficultyOptions(
  meta: MetaProgress,
  content: ContentPack,
  evaluatedRules: readonly EvaluatedUnlockRule[],
  unlockedRelicIds: readonly string[],
  unlockedDifficultyIds: readonly string[],
): {
  readonly startingRelicOptions: readonly BaseCampRelicOptionView[];
  readonly selectedStartingRelicId: string | null;
  readonly difficultyOptions: readonly BaseCampDifficultyOptionView[];
  readonly selectedDifficultyId: string;
} {
  const relicById = new Map<string, ContentPack['relics'][number]>();
  const rawRelics = isSafeRecord(content) ? safeProp(content, 'relics') : null;
  if (isSafeArray(rawRelics)) {
    const relicLimit = safeBoundedLength(rawRelics, MAX_BASECAMP_VIEW_RELICS);
    for (let i = 0; i < relicLimit; i += 1) {
      if (!safeHasOwnIndex(rawRelics, i)) {
        continue;
      }
      let r: unknown;
      try {
        r = rawRelics[i];
      } catch {
        continue;
      }
      if (isSafeRecord(r)) {
        const rId = safeProp(r, 'id');
        if (typeof rId === 'string') {
          relicById.set(rId, r as unknown as ContentPack['relics'][number]);
        }
      }
    }
  }
  const unlockedRelicSet = new Set<string>();
  if (isSafeArray(unlockedRelicIds)) {
    const uRelicLimit = safeBoundedLength(unlockedRelicIds, MAX_BASECAMP_VIEW_RELICS);
    for (let i = 0; i < uRelicLimit; i += 1) {
      if (!safeHasOwnIndex(unlockedRelicIds, i)) {
        continue;
      }
      let id: unknown;
      try {
        id = unlockedRelicIds[i];
      } catch {
        continue;
      }
      if (typeof id === 'string') {
        unlockedRelicSet.add(id);
      }
    }
  }
  const rawSelectedRelic = isSafeRecord(meta) ? safeProp(meta, 'selectedStartingRelicId') : null;
  const selectedRelicId =
    typeof rawSelectedRelic === 'string' && unlockedRelicSet.has(rawSelectedRelic)
      ? rawSelectedRelic
      : null;

  const startingRelicOptions: BaseCampRelicOptionView[] = [];
  const seenRelics = new Set<string>();
  const safeRulesLen = isSafeArray(evaluatedRules)
    ? safeBoundedLength(evaluatedRules, MAX_BASECAMP_VIEW_RULES)
    : 0;
  for (let i = 0; i < safeRulesLen; i += 1) {
    if (!safeHasOwnIndex(evaluatedRules, i)) {
      continue;
    }
    let ev: EvaluatedUnlockRule | undefined;
    try {
      ev = evaluatedRules[i];
    } catch {
      continue;
    }
    if (!ev || ev.rule.reward.kind !== 'starting_relic') {
      continue;
    }
    const relicId = ev.rule.reward.relicId;
    if (seenRelics.has(relicId)) {
      continue;
    }
    seenRelics.add(relicId);
    const relic = relicById.get(relicId);
    if (!relic) {
      continue;
    }
    const unlocked = ev.unlocked || unlockedRelicSet.has(relicId);
    startingRelicOptions.push({
      id: relicId,
      name: relic.name,
      upside: relic.upsideSummary,
      downside: relic.downsideSummary,
      unlocked,
      selected: unlocked && selectedRelicId === relicId,
      conditionLabel: ev.rule.conditionLabel,
      progressLabel: unlocked ? null : ev.progressLabel,
    });
  }

  let diffDefs: ReturnType<typeof resolvePackDifficulties> = [];
  try {
    diffDefs = resolvePackDifficulties(content);
  } catch {
    diffDefs = [];
  }
  const unlockedDiffSet = new Set<string>();
  if (isSafeArray(unlockedDifficultyIds)) {
    const uDiffLimit = safeBoundedLength(unlockedDifficultyIds, MAX_BASECAMP_VIEW_DIFFICULTIES);
    for (let i = 0; i < uDiffLimit; i += 1) {
      if (!safeHasOwnIndex(unlockedDifficultyIds, i)) {
        continue;
      }
      let id: unknown;
      try {
        id = unlockedDifficultyIds[i];
      } catch {
        continue;
      }
      if (typeof id === 'string') {
        unlockedDiffSet.add(id);
      }
    }
  }
  const diffRuleById = new Map<string, EvaluatedUnlockRule>();
  for (let i = 0; i < safeRulesLen; i += 1) {
    if (!safeHasOwnIndex(evaluatedRules, i)) {
      continue;
    }
    let ev: EvaluatedUnlockRule | undefined;
    try {
      ev = evaluatedRules[i];
    } catch {
      continue;
    }
    if (ev && ev.rule.reward.kind === 'difficulty' && !diffRuleById.has(ev.rule.reward.difficultyId)) {
      diffRuleById.set(ev.rule.reward.difficultyId, ev);
    }
  }
  const rawSelectedDiff = isSafeRecord(meta) ? safeProp(meta, 'selectedDifficultyId') : null;
  let firstDiffId = 'standard';
  if (isSafeArray(diffDefs) && safeBoundedLength(diffDefs, 1) > 0) {
    try {
      const firstDiff = diffDefs[0];
      if (isSafeRecord(firstDiff)) {
        const rawFirstId = safeProp(firstDiff, 'id');
        if (typeof rawFirstId === 'string' && rawFirstId.length > 0) {
          firstDiffId = rawFirstId;
        }
      }
    } catch {
      firstDiffId = 'standard';
    }
  }
  const selectedDifficultyId =
    typeof rawSelectedDiff === 'string' && unlockedDiffSet.has(rawSelectedDiff)
      ? rawSelectedDiff
      : firstDiffId;

  const difficultyOptions: BaseCampDifficultyOptionView[] = [];
  if (isSafeArray(diffDefs)) {
    const diffLimit = safeBoundedLength(diffDefs, MAX_BASECAMP_VIEW_DIFFICULTIES);
    for (let i = 0; i < diffLimit; i += 1) {
      if (!safeHasOwnIndex(diffDefs, i)) {
        continue;
      }
      let diff: unknown;
      try {
        diff = diffDefs[i];
      } catch {
        continue;
      }
      if (!isSafeRecord(diff)) {
        continue;
      }
      const rawDiffId = safeProp(diff, 'id');
      if (typeof rawDiffId !== 'string') {
        continue;
      }
      const diffId = rawDiffId;
      const ev = diffRuleById.get(diffId);
      const unlocked =
        unlockedDiffSet.has(diffId) || ev?.unlocked === true || diffId === 'standard';
      const rawDiffName = safeProp(diff, 'name');
      const rawDiffDesc = safeProp(diff, 'description');
      const rawDiffBadge = safeProp(diff, 'badgeLabel');
      difficultyOptions.push({
        id: diffId,
        name: typeof rawDiffName === 'string' ? rawDiffName : diffId,
        description: typeof rawDiffDesc === 'string' ? rawDiffDesc : '',
        badgeLabel: typeof rawDiffBadge === 'string' ? rawDiffBadge : null,
        unlocked,
        selected: unlocked && selectedDifficultyId === diffId,
        conditionLabel: ev?.rule.conditionLabel ?? '默认已解锁',
        progressLabel: unlocked ? null : (ev?.progressLabel ?? null),
      });
    }
  }

  return {
    startingRelicOptions,
    selectedStartingRelicId: selectedRelicId,
    difficultyOptions,
    selectedDifficultyId,
  };
}

const UNLOCK_TITLE_GLYPH_RE = /^[✦❖◈◎]/;

/**
 * Formats a Base Camp harvest unlock notice title with a colorblind-safe non-color
 * glyph & category prefix (`✦ 首发·` / `❖ 遗物·` / `◈ 难度·` / fallback `✦ `),
 * without double-prefixing titles that already carry a glyph or category prefix.
 */
export function formatUnlockNoticeTitle(kind: unknown, title: string): string {
  const trimmed = boundedBaseCampViewTrim(title, 256);
  if (UNLOCK_TITLE_GLYPH_RE.test(trimmed)) {
    return trimmed;
  }
  if (kind === 'starter_species') {
    if (trimmed.length === 0) return '✦ 首发';
    return trimmed.startsWith('首发·') ? `✦ ${trimmed}` : `✦ 首发·${trimmed}`;
  }
  if (kind === 'starting_relic') {
    if (trimmed.length === 0) return '❖ 遗物';
    return trimmed.startsWith('遗物·') ? `❖ ${trimmed}` : `❖ 遗物·${trimmed}`;
  }
  if (kind === 'difficulty') {
    if (trimmed.length === 0) return '◈ 难度';
    return trimmed.startsWith('难度·') ? `◈ ${trimmed}` : `◈ 难度·${trimmed}`;
  }
  return trimmed.length > 0 ? `✦ ${trimmed}` : '✦';
}

export interface BuildLiveBaseCampViewInput {
  readonly content: ContentPack;
  readonly meta: MetaProgress;
  readonly lastRunOverride?: BaseCampLastRunView | null;
  readonly previousCodexBoundCount?: number;
  readonly relicsCollected?: number;
}

/**
 * Projects live `MetaProgress` directly against the authoritative `evaluateMetaProgress`
 * M3 progression engine (real starter unlock rules, starting relics, difficulty tiers,
 * and post-run harvest / `"叮"` unlock notices).
 */
export function buildLiveBaseCampView(input: BuildLiveBaseCampViewInput): BaseCampView {
  const safeInput = isSafeRecord(input)
    ? (input as unknown as BuildLiveBaseCampViewInput)
    : ({} as BuildLiveBaseCampViewInput);
  const rawContent = safeProp(safeInput as unknown as Record<string, unknown>, 'content');
  const content: ContentPack = isSafeRecord(rawContent)
    ? (rawContent as unknown as ContentPack)
    : ({ species: [], skills: [], relics: [], encounters: [] } as unknown as ContentPack);
  const rawMeta = safeProp(safeInput as unknown as Record<string, unknown>, 'meta');
  const meta: MetaProgress = isSafeRecord(rawMeta)
    ? (rawMeta as unknown as MetaProgress)
    : ({} as MetaProgress);

  let evaluation: ReturnType<typeof evaluateMetaProgress>;
  try {
    evaluation = evaluateMetaProgress(meta, content);
  } catch {
    evaluation = {
      rules: [],
      unlockedStarterIds: [],
      unlockedStartingRelicIds: [],
      unlockedDifficultyIds: ['standard'],
      unlockedRuleIds: [],
    } as unknown as ReturnType<typeof evaluateMetaProgress>;
  }
  let defaultStarters: readonly string[];
  try {
    defaultStarters = resolveDefaultStarterSpeciesIds(content);
  } catch {
    defaultStarters = [];
  }
  const defaultStarterSet = new Set(defaultStarters);

  const starterUnlockRules: BaseCampUnlockRuleDef[] = [];
  const seenStarterRule = new Set<string>();
  defaultStarters.forEach((id, idx) => {
    seenStarterRule.add(id);
    starterUnlockRules.push({
      speciesId: id,
      defaultUnlocked: true,
      conditionLabel: '据点初随 · 默认可出战',
      order: idx,
    });
  });

  const evalRules = isSafeArray(evaluation.rules) ? evaluation.rules : [];
  const evalRulesLimit = safeBoundedLength(evalRules, MAX_BASECAMP_VIEW_RULES);
  for (let i = 0; i < evalRulesLimit; i += 1) {
    if (!safeHasOwnIndex(evalRules, i)) {
      continue;
    }
    const ev = evalRules[i];
    if (!ev || ev.rule.reward.kind !== 'starter_species') {
      continue;
    }
    const id = ev.rule.reward.speciesId;
    if (seenStarterRule.has(id)) {
      continue;
    }
    seenStarterRule.add(id);
    const curInt = Number.isFinite(ev.current) ? Math.floor(ev.current) : NaN;
    const tgtInt = Number.isFinite(ev.target) ? Math.floor(ev.target) : NaN;
    const lockedConditionLabel =
      Number.isFinite(curInt) &&
      Number.isFinite(tgtInt) &&
      tgtInt > 1 &&
      curInt > 0 &&
      curInt < tgtInt
        ? `差：还缺 ${tgtInt - curInt}（需${ev.rule.conditionLabel}）`
        : `差：${ev.rule.conditionLabel}`;
    starterUnlockRules.push({
      speciesId: id,
      defaultUnlocked: defaultStarterSet.has(id),
      conditionLabel: ev.unlocked ? '已达标解锁 · 可编入阵容' : lockedConditionLabel,
      progressCurrent: ev.current,
      progressTarget: ev.target,
      order: ev.rule.order,
    });
  }

  const {
    startingRelicOptions,
    selectedStartingRelicId,
    difficultyOptions,
    selectedDifficultyId,
  } = buildRelicAndDifficultyOptions(
    meta,
    content,
    evaluation.rules,
    evaluation.unlockedStartingRelicIds,
    evaluation.unlockedDifficultyIds,
  );

  const rawOverride = safeProp(safeInput as unknown as Record<string, unknown>, 'lastRunOverride');
  let lastRun: BaseCampLastRunView | null = isSafeRecord(rawOverride)
    ? (rawOverride as unknown as BaseCampLastRunView)
    : null;
  const rawSummary = safeProp(meta as unknown as Record<string, unknown>, 'lastRunSummary');
  if (lastRun === null && isSafeRecord(rawSummary)) {
    const summary = rawSummary;
    const validSpeciesIds = buildValidSpeciesIdSet(content);
    const codexMetrics = resolveBaseCampCodexMetrics(content, meta, validSpeciesIds);
    const speciesById = new Map<string, SpeciesDef>();
    const rawContentSpecies = safeProp(content as unknown as Record<string, unknown>, 'species');
    if (isSafeArray(rawContentSpecies)) {
      const spLimit = safeBoundedLength(rawContentSpecies, MAX_BASECAMP_VIEW_SPECIES);
      for (let i = 0; i < spLimit; i += 1) {
        if (!safeHasOwnIndex(rawContentSpecies, i)) {
          continue;
        }
        let s: unknown;
        try {
          s = rawContentSpecies[i];
        } catch {
          continue;
        }
        if (isSafeRecord(s)) {
          const sId = safeProp(s, 'id');
          if (typeof sId === 'string') {
            speciesById.set(sId, s as unknown as SpeciesDef);
          }
        }
      }
    }
    const newlyBoundBeasts: NewlyBoundBeastView[] = [];
    const habitatMap = buildHabitatMap(content);
    const rawNewlyPacted = safeProp(summary, 'newlyPactedSpeciesIds');
    if (isSafeArray(rawNewlyPacted)) {
      const newlyLimit = safeBoundedLength(rawNewlyPacted, MAX_BASECAMP_VIEW_UNLOCKS);
      for (let i = 0; i < newlyLimit; i += 1) {
        if (!safeHasOwnIndex(rawNewlyPacted, i)) {
          continue;
        }
        let spId: unknown;
        try {
          spId = rawNewlyPacted[i];
        } catch {
          continue;
        }
        if (typeof spId !== 'string') {
          continue;
        }
        const sp = speciesById.get(spId);
        if (sp && isSafeRecord(sp)) {
          const spRec = sp as unknown as Record<string, unknown>;
          const rawSpName = safeProp(spRec, 'name');
          const isBoss =
            safeProp(spRec, 'rarity') === 'boss' ||
            habitatMap.get(spId)?.hasBossEncounter === true;
          newlyBoundBeasts.push({
            speciesId: spId,
            name: typeof rawSpName === 'string' ? rawSpName : spId,
            clan: safeProp(spRec, 'clan') as SpeciesDef['clan'],
            element: safeProp(spRec, 'element') as SpeciesDef['element'],
            ...(isBoss ? { isBoss: true } : {}),
          });
        }
      }
    }
    const totalSpecies = Math.max(1, codexMetrics.codexTotalSpecies);
    const boundAfter = codexMetrics.codexBoundCount;
    const prevCodexBoundInput = safeProp(
      safeInput as unknown as Record<string, unknown>,
      'previousCodexBoundCount',
    );
    const summaryCodexBoundBefore = safeProp(summary, 'codexBoundBefore');
    const rawBefore =
      typeof prevCodexBoundInput === 'number' && Number.isFinite(prevCodexBoundInput)
        ? safeNonNegInt(prevCodexBoundInput, 0)
        : typeof summaryCodexBoundBefore === 'number' && Number.isFinite(summaryCodexBoundBefore)
          ? safeNonNegInt(summaryCodexBoundBefore, 0)
          : Math.max(0, boundAfter - newlyBoundBeasts.length);
    const boundBefore = Math.min(boundAfter, rawBefore);
    const bpAfter = codexMetrics.effectiveBp;
    const bpBefore =
      boundBefore >= boundAfter
        ? bpAfter
        : Math.min(bpAfter, Math.min(1000, Math.floor((boundBefore * 1000) / totalSpecies)));
    const afterTenths = bpToTenths(bpAfter);
    const beforeTenths = bpToTenths(bpBefore);
    const deltaTenths = Math.max(0, afterTenths - beforeTenths);
    const bonusDeltaLabel =
      deltaTenths > 0 ? `+${formatBonusPctNumber(deltaTenths / 10)}%` : null;

    const rawUnlocks = safeProp(meta as unknown as Record<string, unknown>, 'lastRunUnlocks');
    const unlockNotices: BaseCampUnlockNoticeView[] = [];
    if (isSafeArray(rawUnlocks)) {
      const unlockLimit = safeBoundedLength(rawUnlocks, MAX_BASECAMP_VIEW_UNLOCKS);
      for (let i = 0; i < unlockLimit; i += 1) {
        if (!safeHasOwnIndex(rawUnlocks, i)) {
          continue;
        }
        let u: unknown;
        try {
          u = rawUnlocks[i];
        } catch {
          continue;
        }
        if (!isSafeRecord(u)) {
          continue;
        }
        const rawUId = safeProp(u, 'id');
        const rawUTitle = safeProp(u, 'title');
        const rawUDetail = safeProp(u, 'detail');
        const id = typeof rawUId === 'string' ? rawUId : '';
        const title = typeof rawUTitle === 'string' ? rawUTitle : '';
        const detail = typeof rawUDetail === 'string' ? rawUDetail : '';
        if (id.length === 0 && title.length === 0) {
          continue;
        }
        const rawUSpeciesId = safeProp(u, 'speciesId');
        const speciesId = typeof rawUSpeciesId === 'string' ? rawUSpeciesId : undefined;
        const rawUKind = safeProp(u, 'kind');
        unlockNotices.push({
          id,
          kind: rawUKind === 'starter_species' ? 'starter' : 'milestone',
          title: formatUnlockNoticeTitle(rawUKind, title),
          detail,
          ...(speciesId !== undefined ? { speciesId } : {}),
        });
      }
    }

    const inputRelicsCollected = safeProp(
      safeInput as unknown as Record<string, unknown>,
      'relicsCollected',
    );
    lastRun = {
      outcome: safeProp(summary, 'outcome') === 'victory' ? 'victory' : 'defeat',
      floorReached: safeNonNegInt(safeProp(summary, 'floorReached') as number | undefined, 1),
      maxFloor: Math.max(
        1,
        safeNonNegInt(safeProp(summary, 'maxFloors') as number | undefined, 5),
      ),
      battlesWon: safeNonNegInt(safeProp(summary, 'battlesWon') as number | undefined, 0),
      relicsCollected: safeNonNegInt(
        (inputRelicsCollected ?? safeProp(summary, 'relicsCollected')) as number | undefined,
        0,
      ),
      newlyBoundBeasts,
      codexBoundBefore: boundBefore,
      codexBoundAfter: boundAfter,
      codexTotal: totalSpecies,
      bonusPctAfter: afterTenths / 10,
      bonusDeltaLabel,
      unlockNotices,
    };
  }

  let chronicle: MetaChronicleSummary | null = null;
  try {
    chronicle = summarizeMetaChronicle(meta, content);
  } catch {
    chronicle = null;
  }

  const rawMetaSelected = safeProp(meta as unknown as Record<string, unknown>, 'selectedStarterIds');
  return buildBaseCampView({
    content,
    meta,
    selectedStarterIds: isSafeArray(rawMetaSelected)
      ? (rawMetaSelected as readonly string[])
      : defaultStarters,
    unlockedStarterIds: evaluation.unlockedStarterIds,
    starterUnlockRules,
    restrictToStarterPool: true,
    startingRelicOptions,
    selectedStartingRelicId,
    difficultyOptions,
    selectedDifficultyId,
    lastRun,
    chronicle,
  });
}

let cachedPreviewBaseCampView: BaseCampView | null = null;

/**
 * Frozen static showcase for `?preview=base_camp`:
 * - Projects dynamically through authoritative M3 `buildLiveBaseCampView` (`CONTENT_PACK.unlockRules`)
 * - Post-run harvest from floor 3/5 (7 battles won, 3 relics)
 * - 2 newly-bound beasts (`corrode_rust` 锈蚀兽 + `seal_stele` 碑印兽) for card reveal
 * - 2 real M3 golden lacquer `"叮"` unlock notices (`碑印兽` starter + `夜巡竹灯` starting relic)
 * - Realistic Run Chronicle (`chronicle` + `difficultyRecords`) for `[H] 夜行志` & difficulty mastery tooltips
 */
export function createPreviewBaseCampView(): BaseCampView {
  if (cachedPreviewBaseCampView !== null) {
    return cachedPreviewBaseCampView;
  }

  const totalSpecies = CONTENT_PACK.species.length;
  const boundIds = [
    'echo_eave',
    'corrode_moss',
    'ember_candle',
    'corrode_salt',
    'corrode_rust',
    'seal_stele',
  ] as const;
  const seenOnlyIds = ['seal_vermilion', 'corrode_abyss'] as const;

  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};

  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  for (const id of seenOnlyIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }

  const codexBoundAfter = boundIds.length;
  const globalBonusBp = Math.min(
    1000,
    Math.floor((codexBoundAfter * 1000) / Math.max(1, totalSpecies)),
  );

  const previewMeta: MetaProgress = {
    codex: {
      entries,
      pactedSpeciesCount: codexBoundAfter,
      totalSpeciesCount: totalSpecies,
      globalBonusBp,
    },
    unlockedRelicIds: ['relic_night_lantern', 'relic_moon_lantern', 'relic_jade_bell'],
    bestFloor: 3,
    runsCompleted: 1,
    runsAttempted: 4,
    selectedStarterIds: [...DEFAULT_BASE_CAMP_STARTERS],
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    lastRunSummary: {
      outcome: 'gameover',
      floorReached: 3,
      maxFloors: 5,
      battlesWon: 7,
      newlyPactedSpeciesIds: ['corrode_rust', 'seal_stele'],
      difficultyId: 'standard',
      deathCause: null,
    },
    lastRunUnlocks: [
      {
        id: 'starter_seal_stele',
        kind: 'starter_species',
        title: '碑印兽',
        detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，稳守前排',
        speciesId: 'seal_stele',
      },
      {
        id: 'relic_start_night_lantern',
        kind: 'starting_relic',
        title: '夜巡竹灯',
        detail: '开局遗物（普通·行夜）：探索视野 +1、撤退敌意增幅减半，入战敌意 +5',
        relicId: 'relic_night_lantern',
      },
    ],
    chronicle: [
      {
        runNumber: 4,
        seed: 20260404,
        difficulty: 'standard',
        outcome: 'defeat',
        maxFloor: 3,
        turns: 29,
        defeatedCount: 7,
        bondedCount: 2,
        partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        relicIds: ['relic_night_lantern', 'relic_moon_lantern', 'relic_jade_bell'],
        finalFoeSpeciesId: 'seal_vermilion',
        recordedOrder: 4,
      },
      {
        runNumber: 3,
        seed: 20260403,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 3,
        turns: 38,
        defeatedCount: 11,
        bondedCount: 1,
        partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        relicIds: ['relic_night_lantern', 'relic_moon_lantern'],
        recordedOrder: 3,
      },
    ],
    difficultyRecords: {
      standard: {
        runs: 4,
        victories: 1,
        currentStreak: 0,
        bestStreak: 1,
        bestFloor: 3,
        fastestVictoryTurns: 38,
      },
    },
  };

  const built = buildLiveBaseCampView({
    content: CONTENT_PACK,
    meta: previewMeta,
    relicsCollected: 3,
  });

  cachedPreviewBaseCampView = deepFreeze(built);
  return cachedPreviewBaseCampView;
}
