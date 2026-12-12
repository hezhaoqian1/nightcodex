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
  MAX_CHRONICLE_ID_LEN,
  MAX_CHRONICLE_PARTY_LEN,
  MAX_CHRONICLE_RELICS_LEN,
  evaluateMetaProgress,
  isValidChronicleEntry,
  isValidDifficultyClearRecord,
  isValidDifficultyId,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  summarizeMetaChronicle,
  type DifficultyClearRecord,
  type DifficultyId,
  type DifficultySummaryItem,
  type EvaluatedUnlockRule,
  type MetaChronicleSummary,
  type MetaProgress,
  type RunChronicleEntry,
  type RunChronicleOutcome,
} from '../save/storage';
import type {
  CodexEntry,
  ContentPack,
  DifficultyDef,
  FloorEncounterEntry,
  Rarity,
  RelicDef,
  SpeciesDef,
  UnlockRuleDef,
} from '../sim/index';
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
const MAX_SPECIES_SCAN = 256;
const MAX_RELICS_SCAN = 256;
const MAX_ENCOUNTERS_SCAN = 512;
const MAX_ENEMY_SLOTS_SCAN = 16;
const MAX_CODEX_ENTRIES_SCAN = 512;
const MAX_UNLOCK_RULES_SCAN = 256;
const MAX_SELECTED_STARTERS_SCAN = 32;
const MAX_LAST_RUN_ITEMS_SCAN = 128;
const MAX_LAST_RUN_HARVEST_ITEMS_SCAN = 2048;
const MAX_DIFFICULTY_SCAN = 32;
const MAX_BASE_CAMP_COUNT = 999_999;
const MAX_BASE_CAMP_FLOOR = 99;
const MAX_BASE_CAMP_STAT = 99_999;
const MAX_CHRONICLE_WIN_RATE_BP = 10_000;
const MAX_CHRONICLE_SEED = 0xffffffff;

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

const CLAN_SORT_ORDER: Readonly<Record<ClanId, number>> = {
  corrode: 0,
  seal: 1,
  echo: 2,
  ember: 3,
};

const VALID_ELEMENT_IDS: Readonly<Record<ElementId, true>> = {
  metal: true,
  wood: true,
  water: true,
  fire: true,
  earth: true,
};

const VALID_RARITIES: Readonly<Record<Rarity, true>> = {
  common: true,
  uncommon: true,
  rare: true,
  boss: true,
};

const EMPTY_CONTENT_PACK: ContentPack = Object.freeze({
  version: 1,
  species: Object.freeze([]),
  skills: Object.freeze([]),
  affixes: Object.freeze([]),
  relics: Object.freeze([]),
  encounters: Object.freeze([]),
  unlockRules: Object.freeze([]),
});

const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_STRIP_RE = /[\u0000-\u001f\u007f]+/g;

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

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getOwnProp(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function sanitizeControlChars(raw: string): string {
  if (!CONTROL_CHAR_TEST_RE.test(raw)) {
    return raw;
  }
  return raw.replace(CONTROL_CHAR_STRIP_RE, ' ');
}

function readOwnSanitizedString(
  record: Record<string, unknown>,
  key: string,
  fallback = '',
): string {
  const value = getOwnProp(record, key);
  if (typeof value !== 'string') {
    return fallback;
  }
  const sanitized = sanitizeControlChars(value).trim();
  return sanitized.length > 0 ? sanitized : fallback;
}

function safeBoundedNonNegInt(
  value: unknown,
  max = MAX_BASE_CAMP_COUNT,
  fallback = 0,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback === 0 ? 0 : fallback;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 0;
  }
  return floored > max ? max : floored;
}

function readOwnClanId(record: Record<string, unknown>, fallback: ClanId = 'corrode'): ClanId {
  const raw = getOwnProp(record, 'clan');
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, raw)
    ? (raw as ClanId)
    : fallback;
}

function readOwnElementId(
  record: Record<string, unknown>,
  fallback: ElementId = 'metal',
): ElementId {
  const raw = getOwnProp(record, 'element');
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(VALID_ELEMENT_IDS, raw)
    ? (raw as ElementId)
    : fallback;
}

function readOwnRarity(record: Record<string, unknown>, fallback: Rarity = 'common'): Rarity {
  const raw = getOwnProp(record, 'rarity');
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(VALID_RARITIES, raw)
    ? (raw as Rarity)
    : fallback;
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
  if (!isPlainObject(content)) {
    return validSpeciesIds;
  }
  const rawSpecies = getOwnProp(content as unknown as Record<string, unknown>, 'species');
  if (!Array.isArray(rawSpecies)) {
    return validSpeciesIds;
  }
  const limit = Math.min(rawSpecies.length, MAX_SPECIES_SCAN);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawSpecies, i)) {
      continue;
    }
    const sp = rawSpecies[i];
    if (!isPlainObject(sp)) {
      continue;
    }
    const id = readOwnSanitizedString(sp, 'id');
    if (id.length > 0 && !isUnsafeKey(id)) {
      validSpeciesIds.add(id);
    }
  }
  return validSpeciesIds;
}

/**
 * Single authoritative Codex resonance projection shared by both `buildBaseCampView`
 * and `buildLiveBaseCampView`, ensuring header `+X.X% (M/N)` and `lastRun.bonusPctAfter`
 * never diverge on legacy or malformed saves.
 */
function resolveBaseCampCodexMetrics(
  _content: ContentPack,
  meta: BaseCampMetaInput,
  validSpeciesIds: ReadonlySet<string>,
): ResolvedBaseCampCodexMetrics {
  const discoveredSet = new Set<string>();
  const boundSet = new Set<string>();
  const safeMeta = isPlainObject(meta) ? meta : null;
  const rawCodex =
    safeMeta !== null ? getOwnProp(safeMeta as unknown as Record<string, unknown>, 'codex') : undefined;
  const codex = isPlainObject(rawCodex) ? rawCodex : null;
  const rawEntriesVal = codex !== null ? getOwnProp(codex, 'entries') : undefined;
  const rawEntries = isPlainObject(rawEntriesVal) ? rawEntriesVal : null;

  if (rawEntries !== null) {
    const entryKeys = Object.keys(rawEntries);
    const entryLimit = Math.min(entryKeys.length, MAX_CODEX_ENTRIES_SCAN);
    for (let i = 0; i < entryLimit; i += 1) {
      const key = entryKeys[i]!;
      if (isUnsafeKey(key) || !Object.prototype.hasOwnProperty.call(rawEntries, key)) {
        continue;
      }
      const entry = rawEntries[key];
      if (!isPlainObject(entry)) {
        continue;
      }
      const ownSpeciesId = readOwnSanitizedString(entry, 'speciesId');
      const rawId = ownSpeciesId.length > 0 ? ownSpeciesId : key;
      if (!validSpeciesIds.has(rawId)) {
        continue;
      }
      const pacted = safeBoundedNonNegInt(getOwnProp(entry, 'pactedCount'), MAX_BASE_CAMP_COUNT, 0);
      const seen = safeBoundedNonNegInt(getOwnProp(entry, 'seenCount'), MAX_BASE_CAMP_COUNT, 0);
      if (pacted > 0) {
        boundSet.add(rawId);
        discoveredSet.add(rawId);
      } else if (seen > 0) {
        discoveredSet.add(rawId);
      }
    }
  }

  const hasOwnBoundSpeciesIds =
    safeMeta !== null && Object.prototype.hasOwnProperty.call(safeMeta, 'boundSpeciesIds');
  if (hasOwnBoundSpeciesIds && safeMeta !== null && Array.isArray(safeMeta.boundSpeciesIds)) {
    const rawBoundIds = safeMeta.boundSpeciesIds;
    const boundLimit = Math.min(rawBoundIds.length, MAX_CODEX_ENTRIES_SCAN);
    for (let i = 0; i < boundLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawBoundIds, i)) {
        continue;
      }
      const rawId = rawBoundIds[i];
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = sanitizeControlChars(rawId).trim();
      if (id.length > 0 && !isUnsafeKey(id) && validSpeciesIds.has(id)) {
        boundSet.add(id);
        discoveredSet.add(id);
      }
    }
  }

  const rawMetaTotalSpecies =
    codex !== null
      ? safeBoundedNonNegInt(getOwnProp(codex, 'totalSpeciesCount'), MAX_BASE_CAMP_COUNT, 0)
      : 0;
  const codexTotalSpecies = Math.max(validSpeciesIds.size, rawMetaTotalSpecies);
  const rawMetaPactedCount =
    codex !== null
      ? safeBoundedNonNegInt(getOwnProp(codex, 'pactedSpeciesCount'), MAX_BASE_CAMP_COUNT, 0)
      : 0;
  const codexBoundCount = Math.min(
    codexTotalSpecies,
    Math.max(boundSet.size, rawMetaPactedCount),
  );

  // Project global bonus from CodexSnapshot bp; defensively recompute against expanded
  // catalog totalSpecies when a legacy save carries a stale smaller totalSpeciesCount
  // (e.g. legacy 48/48 save with 1000 bp booting directly into an 84-species Base Camp).
  const rawBp = codex !== null ? getOwnProp(codex, 'globalBonusBp') : undefined;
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
  return safeBoundedNonNegInt(value, MAX_BASE_CAMP_COUNT, fallback);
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

const MAX_HABITAT_FLOOR = MAX_BASE_CAMP_FLOOR;

function buildHabitatMap(content: ContentPack): ReadonlyMap<string, SpeciesHabitatMeta> {
  const mutable = new Map<
    string,
    { minFloor: number; floorSet: Set<number>; hasBossEncounter: boolean }
  >();

  const record = (
    speciesId: unknown,
    floorMin: unknown,
    floorMax: unknown,
    isBoss: boolean,
  ): void => {
    if (
      typeof speciesId !== 'string' ||
      typeof floorMin !== 'number' ||
      typeof floorMax !== 'number'
    ) {
      return;
    }
    const id = sanitizeControlChars(speciesId).trim();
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

  const rawEncounters = isPlainObject(content)
    ? getOwnProp(content as unknown as Record<string, unknown>, 'encounters')
    : undefined;
  if (Array.isArray(rawEncounters)) {
    const encLimit = Math.min(rawEncounters.length, MAX_ENCOUNTERS_SCAN);
    for (let i = 0; i < encLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawEncounters, i)) {
        continue;
      }
      const enc = rawEncounters[i];
      if (!isPlainObject(enc)) {
        continue;
      }
      const isBoss = getOwnProp(enc, 'tier') === 'boss';
      const floorMin = getOwnProp(enc, 'floorMin');
      const floorMax = getOwnProp(enc, 'floorMax');
      record(getOwnProp(enc, 'speciesId'), floorMin, floorMax, isBoss);
      const partnerSpeciesId = getOwnProp(enc, 'partnerSpeciesId');
      if (typeof partnerSpeciesId === 'string' && partnerSpeciesId.length > 0) {
        record(partnerSpeciesId, floorMin, floorMax, false);
      }
      const rawSlots = getOwnProp(enc, 'enemySlots');
      if (Array.isArray(rawSlots)) {
        const slotLimit = Math.min(rawSlots.length, MAX_ENEMY_SLOTS_SCAN);
        for (let j = 0; j < slotLimit; j += 1) {
          if (!Object.prototype.hasOwnProperty.call(rawSlots, j)) {
            continue;
          }
          const slot = rawSlots[j];
          if (!isPlainObject(slot)) {
            continue;
          }
          record(
            getOwnProp(slot, 'speciesId'),
            floorMin,
            floorMax,
            isBoss && getOwnProp(slot, 'row') === 'front',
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
  const title = readOwnSanitizedString(spRec, 'title');
  const dotIdx = title.lastIndexOf('·');
  if (dotIdx >= 0) {
    const tail = title.slice(dotIdx + 1).trim();
    if (tail.length > 0) {
      return tail;
    }
  }
  const silhouette = readOwnSanitizedString(spRec, 'silhouetteId');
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
  return getOwnProp(spRec, 'preferredRow') === 'front' ? '前排' : '后排';
}

function formatSpeciesHabitat(
  species: SpeciesDef,
  habitat: SpeciesHabitatMeta | undefined,
  isDefaultStarter: boolean,
): { readonly minFloor: number; readonly habitatLabel: string } {
  const spRec = species as unknown as Record<string, unknown>;
  if (habitat !== undefined && habitat.floors.length > 0) {
    const range = `第 ${formatFloorRuns(habitat.floors)} 层`;
    const isBoss = habitat.hasBossEncounter || getOwnProp(spRec, 'rarity') === 'boss';
    return {
      minFloor: Math.max(1, safeBoundedNonNegInt(habitat.minFloor, MAX_BASE_CAMP_FLOOR, 1)),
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
  const spRec = species as unknown as Record<string, unknown>;
  const safeMinFloor = Math.max(1, safeBoundedNonNegInt(minFloor, MAX_BASE_CAMP_FLOOR, 1));
  const safeBestFloor = safeBoundedNonNegInt(bestFloor, MAX_BASE_CAMP_FLOOR, 0);
  const safeHabitatLabel =
    typeof habitatLabel === 'string'
      ? sanitizeControlChars(habitatLabel).trim() || '深层夜墟'
      : '深层夜墟';
  const safeSpeciesName = readOwnSanitizedString(spRec, 'name', '未知夜兽');

  const ruleRec = isPlainObject(rule) ? (rule as unknown as Record<string, unknown>) : null;
  const ruleConditionLabel = ruleRec !== null ? readOwnSanitizedString(ruleRec, 'conditionLabel') : '';
  if (ruleRec !== null && ruleConditionLabel.length > 0) {
    let progressLabel: string | null = null;
    const rawCurrent = getOwnProp(ruleRec, 'progressCurrent');
    const rawTarget = getOwnProp(ruleRec, 'progressTarget');
    if (
      typeof rawCurrent === 'number' &&
      typeof rawTarget === 'number' &&
      Number.isFinite(rawCurrent) &&
      Number.isFinite(rawTarget) &&
      rawTarget > 0
    ) {
      const tgt = Math.max(1, safeBoundedNonNegInt(rawTarget, MAX_BASE_CAMP_COUNT, 1));
      const cur = Math.min(tgt, safeBoundedNonNegInt(rawCurrent, MAX_BASE_CAMP_COUNT, 0));
      progressLabel = `${cur}/${tgt}`;
    }
    return {
      conditionLabel: ruleConditionLabel,
      progressLabel,
    };
  }

  if (safeMinFloor > safeBestFloor) {
    const rawClan = getOwnProp(spRec, 'clan');
    const safeClanName =
      typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, rawClan)
        ? CLAN_LABELS[rawClan as ClanId].name
        : '未知族系';
    const targetPhrase = discovered
      ? `并结契录谱「${safeSpeciesName}」`
      : getOwnProp(spRec, 'rarity') === 'boss'
        ? `击败镇守并结契此${safeClanName}首领`
        : `遭遇并结契此${safeClanName}夜兽`;
    return {
      conditionLabel: `差：抵达第 ${safeMinFloor} 层${targetPhrase}（最高第 ${safeBestFloor}/${safeMinFloor} 层）`,
      progressLabel: `第 ${safeBestFloor}/${safeMinFloor} 层`,
    };
  }

  if (discovered) {
    return {
      conditionLabel: `差：于${safeHabitatLabel}再次交锋并成功结契「${safeSpeciesName}」`,
      progressLabel: '已遭遇 · 待结契',
    };
  }

  return {
    conditionLabel: `差：探索${safeHabitatLabel}遭遇并结契入谱`,
    progressLabel: `未遭遇 · ${safeHabitatLabel}`,
  };
}

function sanitizeLastRunView(rawLastRun: unknown): BaseCampLastRunView | null {
  if (!isPlainObject(rawLastRun)) {
    return null;
  }
  const newlyBoundBeasts: NewlyBoundBeastView[] = [];
  const rawBeasts = getOwnProp(rawLastRun, 'newlyBoundBeasts');
  if (Array.isArray(rawBeasts)) {
    const limit = Math.min(rawBeasts.length, MAX_LAST_RUN_HARVEST_ITEMS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawBeasts, i)) {
        continue;
      }
      const item = rawBeasts[i];
      if (!isPlainObject(item)) {
        continue;
      }
      const speciesId = readOwnSanitizedString(item, 'speciesId');
      if (speciesId.length === 0 || isUnsafeKey(speciesId)) {
        continue;
      }
      newlyBoundBeasts.push({
        speciesId,
        name: readOwnSanitizedString(item, 'name', '未知夜兽'),
        clan: readOwnClanId(item),
        element: readOwnElementId(item),
      });
    }
  }

  const unlockNotices: BaseCampUnlockNoticeView[] = [];
  const rawNotices = getOwnProp(rawLastRun, 'unlockNotices');
  if (Array.isArray(rawNotices)) {
    const limit = Math.min(rawNotices.length, MAX_LAST_RUN_HARVEST_ITEMS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawNotices, i)) {
        continue;
      }
      const item = rawNotices[i];
      if (!isPlainObject(item)) {
        continue;
      }
      const id = readOwnSanitizedString(item, 'id');
      const title = readOwnSanitizedString(item, 'title');
      const detail = readOwnSanitizedString(item, 'detail');
      if (id.length === 0 && title.length === 0) {
        continue;
      }
      const rawKind = getOwnProp(item, 'kind');
      const kind: BaseCampUnlockNoticeView['kind'] =
        rawKind === 'starter' ? 'starter' : rawKind === 'resonance' ? 'resonance' : 'milestone';
      const rawSpeciesId = readOwnSanitizedString(item, 'speciesId');
      const speciesId =
        rawSpeciesId.length > 0 && !isUnsafeKey(rawSpeciesId) ? rawSpeciesId : undefined;
      unlockNotices.push({
        id,
        kind,
        title,
        detail,
        ...(speciesId !== undefined ? { speciesId } : {}),
      });
    }
  }

  const rawBonusPct = getOwnProp(rawLastRun, 'bonusPctAfter');
  const bonusPctAfter =
    typeof rawBonusPct === 'number' && Number.isFinite(rawBonusPct) && rawBonusPct > 0
      ? Math.min(10, Math.round(rawBonusPct * 10) / 10)
      : 0;
  const rawDelta = getOwnProp(rawLastRun, 'bonusDeltaLabel');
  const cleanedDelta = typeof rawDelta === 'string' ? sanitizeControlChars(rawDelta).trim() : '';
  const bonusDeltaLabel = cleanedDelta.length > 0 ? cleanedDelta : null;

  return {
    outcome: getOwnProp(rawLastRun, 'outcome') === 'victory' ? 'victory' : 'defeat',
    floorReached: safeBoundedNonNegInt(getOwnProp(rawLastRun, 'floorReached'), MAX_BASE_CAMP_FLOOR, 0),
    maxFloor: Math.max(1, safeBoundedNonNegInt(getOwnProp(rawLastRun, 'maxFloor'), MAX_BASE_CAMP_FLOOR, 5)),
    battlesWon: safeBoundedNonNegInt(getOwnProp(rawLastRun, 'battlesWon'), MAX_BASE_CAMP_COUNT, 0),
    relicsCollected: safeBoundedNonNegInt(
      getOwnProp(rawLastRun, 'relicsCollected'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    newlyBoundBeasts,
    codexBoundBefore: safeBoundedNonNegInt(
      getOwnProp(rawLastRun, 'codexBoundBefore'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    codexBoundAfter: safeBoundedNonNegInt(
      getOwnProp(rawLastRun, 'codexBoundAfter'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    codexTotal: safeBoundedNonNegInt(getOwnProp(rawLastRun, 'codexTotal'), MAX_BASE_CAMP_COUNT, 0),
    bonusPctAfter,
    bonusDeltaLabel,
    unlockNotices,
  };
}

function sanitizeStartingRelicOptions(raw: unknown): readonly BaseCampRelicOptionView[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: BaseCampRelicOptionView[] = [];
  const seenIds = new Set<string>();
  const limit = Math.min(raw.length, MAX_RELICS_SCAN);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const item = raw[i];
    if (!isPlainObject(item)) {
      continue;
    }
    const id = readOwnSanitizedString(item, 'id');
    if (id.length === 0 || isUnsafeKey(id) || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    const rawProgress = getOwnProp(item, 'progressLabel');
    const cleanedProgress =
      typeof rawProgress === 'string' ? sanitizeControlChars(rawProgress).trim() : '';
    const unlocked = getOwnProp(item, 'unlocked') === true;
    out.push({
      id,
      name: readOwnSanitizedString(item, 'name'),
      upside: readOwnSanitizedString(item, 'upside'),
      downside: readOwnSanitizedString(item, 'downside'),
      unlocked,
      selected: unlocked && getOwnProp(item, 'selected') === true,
      conditionLabel: readOwnSanitizedString(item, 'conditionLabel'),
      progressLabel: cleanedProgress.length > 0 ? cleanedProgress : null,
    });
  }
  return out;
}

function sanitizeDifficultyOptions(raw: unknown): readonly BaseCampDifficultyOptionView[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: BaseCampDifficultyOptionView[] = [];
  const seenIds = new Set<string>();
  const limit = Math.min(raw.length, MAX_DIFFICULTY_SCAN);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const item = raw[i];
    if (!isPlainObject(item)) {
      continue;
    }
    const id = readOwnSanitizedString(item, 'id');
    if (id.length === 0 || isUnsafeKey(id) || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    const rawBadge = getOwnProp(item, 'badgeLabel');
    const cleanedBadge = typeof rawBadge === 'string' ? sanitizeControlChars(rawBadge).trim() : '';
    const rawProgress = getOwnProp(item, 'progressLabel');
    const cleanedProgress =
      typeof rawProgress === 'string' ? sanitizeControlChars(rawProgress).trim() : '';
    const unlocked = getOwnProp(item, 'unlocked') === true;
    out.push({
      id,
      name: readOwnSanitizedString(item, 'name'),
      description: readOwnSanitizedString(item, 'description'),
      badgeLabel: cleanedBadge.length > 0 ? cleanedBadge : null,
      unlocked,
      selected: unlocked && getOwnProp(item, 'selected') === true,
      conditionLabel: readOwnSanitizedString(item, 'conditionLabel'),
      progressLabel: cleanedProgress.length > 0 ? cleanedProgress : null,
    });
  }
  return out;
}

function sanitizeOptionalNonNegInt(value: unknown, max = MAX_BASE_CAMP_COUNT): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 0;
  }
  return floored > max ? max : floored;
}

function sanitizeChronicleIdArray(
  raw: unknown,
  scanLimit: number,
  maxItems: number,
): readonly string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  const limit = Math.min(raw.length, scanLimit);
  for (let i = 0; i < limit && out.length < maxItems; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const rawId = raw[i];
    if (typeof rawId !== 'string') {
      continue;
    }
    const id = sanitizeControlChars(rawId).trim();
    if (id.length > 0 && id.length <= MAX_CHRONICLE_ID_LEN && !isUnsafeKey(id)) {
      out.push(id);
    }
  }
  return out;
}

function sanitizeChronicleSummary(rawChronicle: unknown): MetaChronicleSummary | null {
  if (!isPlainObject(rawChronicle)) {
    return null;
  }

  const difficulties: DifficultySummaryItem[] = [];
  const seenDiffIds = new Set<DifficultyId>();
  const rawDifficulties = getOwnProp(rawChronicle, 'difficulties');
  if (Array.isArray(rawDifficulties)) {
    const diffLimit = Math.min(rawDifficulties.length, MAX_DIFFICULTY_SCAN);
    for (let i = 0; i < diffLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawDifficulties, i)) {
        continue;
      }
      const item = rawDifficulties[i];
      if (!isPlainObject(item)) {
        continue;
      }
      const diffId = readOwnSanitizedString(item, 'difficulty');
      if (!isValidDifficultyId(diffId) || seenDiffIds.has(diffId)) {
        continue;
      }
      seenDiffIds.add(diffId);
      difficulties.push({
        difficulty: diffId,
        unlocked: getOwnProp(item, 'unlocked') === true,
        cleared: getOwnProp(item, 'cleared') === true,
        runs: safeBoundedNonNegInt(getOwnProp(item, 'runs'), MAX_BASE_CAMP_COUNT, 0),
        victories: safeBoundedNonNegInt(getOwnProp(item, 'victories'), MAX_BASE_CAMP_COUNT, 0),
        winRateBp: safeBoundedNonNegInt(
          getOwnProp(item, 'winRateBp'),
          MAX_CHRONICLE_WIN_RATE_BP,
          0,
        ),
        currentStreak: safeBoundedNonNegInt(
          getOwnProp(item, 'currentStreak'),
          MAX_BASE_CAMP_COUNT,
          0,
        ),
        bestStreak: safeBoundedNonNegInt(getOwnProp(item, 'bestStreak'), MAX_BASE_CAMP_COUNT, 0),
        bestFloor: safeBoundedNonNegInt(getOwnProp(item, 'bestFloor'), MAX_BASE_CAMP_FLOOR, 0),
        fastestVictoryTurns: sanitizeOptionalNonNegInt(
          getOwnProp(item, 'fastestVictoryTurns'),
          MAX_BASE_CAMP_COUNT,
        ),
      });
    }
  }

  const recentRuns: RunChronicleEntry[] = [];
  const rawRecentRuns = getOwnProp(rawChronicle, 'recentRuns');
  if (Array.isArray(rawRecentRuns)) {
    const runLimit = Math.min(rawRecentRuns.length, MAX_LAST_RUN_ITEMS_SCAN);
    for (let i = 0; i < runLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawRecentRuns, i)) {
        continue;
      }
      const item = rawRecentRuns[i];
      if (!isPlainObject(item)) {
        continue;
      }
      const diffId = readOwnSanitizedString(item, 'difficulty');
      if (!isValidDifficultyId(diffId)) {
        continue;
      }
      const rawOutcome = readOwnSanitizedString(item, 'outcome');
      const outcome: RunChronicleOutcome = rawOutcome === 'victory' ? 'victory' : 'defeat';
      const rawFinalFoe = readOwnSanitizedString(item, 'finalFoeSpeciesId');
      const finalFoeSpeciesId =
        rawFinalFoe.length > 0 &&
        rawFinalFoe.length <= MAX_CHRONICLE_ID_LEN &&
        !isUnsafeKey(rawFinalFoe)
          ? rawFinalFoe
          : undefined;
      const rawRecordedOrder = getOwnProp(item, 'recordedOrder');
      const recordedOrder =
        typeof rawRecordedOrder === 'number' &&
        Number.isFinite(rawRecordedOrder) &&
        rawRecordedOrder >= 0
          ? safeBoundedNonNegInt(rawRecordedOrder, MAX_BASE_CAMP_COUNT, 0)
          : undefined;
      recentRuns.push({
        runNumber: Math.max(
          1,
          safeBoundedNonNegInt(getOwnProp(item, 'runNumber'), MAX_BASE_CAMP_COUNT, 1),
        ),
        seed: safeBoundedNonNegInt(getOwnProp(item, 'seed'), MAX_CHRONICLE_SEED, 0),
        difficulty: diffId,
        outcome,
        maxFloor: Math.max(
          1,
          safeBoundedNonNegInt(getOwnProp(item, 'maxFloor'), MAX_BASE_CAMP_FLOOR, 1),
        ),
        turns: safeBoundedNonNegInt(getOwnProp(item, 'turns'), MAX_BASE_CAMP_COUNT, 0),
        defeatedCount: safeBoundedNonNegInt(
          getOwnProp(item, 'defeatedCount'),
          MAX_BASE_CAMP_COUNT,
          0,
        ),
        bondedCount: safeBoundedNonNegInt(
          getOwnProp(item, 'bondedCount'),
          MAX_BASE_CAMP_COUNT,
          0,
        ),
        partySpeciesIds: sanitizeChronicleIdArray(
          getOwnProp(item, 'partySpeciesIds'),
          MAX_SELECTED_STARTERS_SCAN,
          MAX_CHRONICLE_PARTY_LEN,
        ),
        relicIds: sanitizeChronicleIdArray(
          getOwnProp(item, 'relicIds'),
          MAX_RELICS_SCAN,
          MAX_CHRONICLE_RELICS_LEN,
        ),
        ...(finalFoeSpeciesId !== undefined ? { finalFoeSpeciesId } : {}),
        ...(recordedOrder !== undefined ? { recordedOrder } : {}),
      });
    }
  }

  return {
    totalRuns: safeBoundedNonNegInt(getOwnProp(rawChronicle, 'totalRuns'), MAX_BASE_CAMP_COUNT, 0),
    totalVictories: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'totalVictories'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    winRateBp: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'winRateBp'),
      MAX_CHRONICLE_WIN_RATE_BP,
      0,
    ),
    bestFloor: safeBoundedNonNegInt(getOwnProp(rawChronicle, 'bestFloor'), MAX_BASE_CAMP_FLOOR, 0),
    bestWinStreak: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'bestWinStreak'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    currentBestStreak: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'currentBestStreak'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    fastestVictoryTurns: sanitizeOptionalNonNegInt(
      getOwnProp(rawChronicle, 'fastestVictoryTurns'),
      MAX_BASE_CAMP_COUNT,
    ),
    clearedDifficultyCount: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'clearedDifficultyCount'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    totalDifficultyCount: safeBoundedNonNegInt(
      getOwnProp(rawChronicle, 'totalDifficultyCount'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    difficulties,
    recentRuns,
  };
}

function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  if (!Object.isFrozen(obj)) {
    Object.freeze(obj);
  }
  const keys = Object.keys(obj);
  const record = obj as Record<string, unknown>;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue;
    }
    const child = record[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child, seen);
    }
  }
  return value;
}

/**
 * Pure, deterministic Base Camp ViewModel projection.
 */
export function buildBaseCampView(input: BuildBaseCampViewInput): BaseCampView {
  const safeInput = isPlainObject(input) ? (input as unknown as Record<string, unknown>) : null;
  const rawContent = safeInput !== null ? getOwnProp(safeInput, 'content') : undefined;
  const content: ContentPack = isPlainObject(rawContent)
    ? (rawContent as unknown as ContentPack)
    : EMPTY_CONTENT_PACK;
  const rawMeta = safeInput !== null ? getOwnProp(safeInput, 'meta') : undefined;
  const metaRecord = isPlainObject(rawMeta) ? rawMeta : null;
  const meta: BaseCampMetaInput =
    metaRecord !== null ? (metaRecord as unknown as BaseCampMetaInput) : ({} as BaseCampMetaInput);
  const lastRun = sanitizeLastRunView(safeInput !== null ? getOwnProp(safeInput, 'lastRun') : undefined);
  const maxPartySize = MAX_BASE_CAMP_PARTY_SIZE;

  const validSpeciesIds = buildValidSpeciesIdSet(content);

  const ruleBySpeciesId = new Map<string, BaseCampUnlockRuleDef>();
  const rawStarterUnlockRules =
    safeInput !== null ? getOwnProp(safeInput, 'starterUnlockRules') : undefined;
  if (Array.isArray(rawStarterUnlockRules)) {
    const ruleLimit = Math.min(rawStarterUnlockRules.length, MAX_UNLOCK_RULES_SCAN);
    for (let i = 0; i < ruleLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStarterUnlockRules, i)) {
        continue;
      }
      const rule = rawStarterUnlockRules[i];
      if (!isPlainObject(rule)) {
        continue;
      }
      const id = readOwnSanitizedString(rule, 'speciesId');
      if (id.length > 0 && !isUnsafeKey(id) && validSpeciesIds.has(id) && !ruleBySpeciesId.has(id)) {
        const rawProgressCurrent = getOwnProp(rule, 'progressCurrent');
        const rawProgressTarget = getOwnProp(rule, 'progressTarget');
        const rawOrder = getOwnProp(rule, 'order');
        ruleBySpeciesId.set(id, {
          speciesId: id,
          ...(getOwnProp(rule, 'defaultUnlocked') === true ? { defaultUnlocked: true } : {}),
          conditionLabel: readOwnSanitizedString(rule, 'conditionLabel'),
          ...(typeof rawProgressCurrent === 'number' && Number.isFinite(rawProgressCurrent)
            ? { progressCurrent: safeBoundedNonNegInt(rawProgressCurrent, MAX_BASE_CAMP_COUNT, 0) }
            : {}),
          ...(typeof rawProgressTarget === 'number' &&
          Number.isFinite(rawProgressTarget) &&
          rawProgressTarget > 0
            ? {
                progressTarget: Math.max(
                  1,
                  safeBoundedNonNegInt(rawProgressTarget, MAX_BASE_CAMP_COUNT, 1),
                ),
              }
            : {}),
          ...(typeof rawOrder === 'number' && Number.isFinite(rawOrder)
            ? { order: rawOrder === 0 ? 0 : rawOrder }
            : {}),
        });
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
  for (const rule of ruleBySpeciesId.values()) {
    if (rule.defaultUnlocked === true) {
      addDefaultStarter(rule.speciesId);
    }
  }
  const rawSpeciesList = getOwnProp(content as unknown as Record<string, unknown>, 'species');
  if (defaultStarterList.length === 0 && Array.isArray(rawSpeciesList)) {
    const spLimit = Math.min(rawSpeciesList.length, MAX_SPECIES_SCAN);
    for (let i = 0; i < spLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawSpeciesList, i)) {
        continue;
      }
      const sp = rawSpeciesList[i];
      if (!isPlainObject(sp)) {
        continue;
      }
      const spId = readOwnSanitizedString(sp, 'id');
      if (spId.length > 0) {
        addDefaultStarter(spId);
        if (defaultStarterList.length >= maxPartySize) {
          break;
        }
      }
    }
  }

  // Resolve unlocked starter set
  const unlockedSet = new Set<string>(defaultStarterList);
  const inputUnlocked = safeInput !== null ? getOwnProp(safeInput, 'unlockedStarterIds') : undefined;
  const metaUnlocked = metaRecord !== null ? getOwnProp(metaRecord, 'unlockedStarterIds') : undefined;
  const explicitUnlocked = inputUnlocked !== undefined ? inputUnlocked : metaUnlocked;
  if (Array.isArray(explicitUnlocked)) {
    const unlockLimit = Math.min(explicitUnlocked.length, MAX_SPECIES_SCAN);
    for (let i = 0; i < unlockLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(explicitUnlocked, i)) {
        continue;
      }
      const rawId = explicitUnlocked[i];
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = sanitizeControlChars(rawId).trim();
      if (id.length > 0 && !isUnsafeKey(id) && validSpeciesIds.has(id)) {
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
  const rawSelectedStarterIds =
    safeInput !== null ? getOwnProp(safeInput, 'selectedStarterIds') : undefined;
  if (Array.isArray(rawSelectedStarterIds)) {
    const selLimit = Math.min(rawSelectedStarterIds.length, MAX_SELECTED_STARTERS_SCAN);
    for (let i = 0; i < selLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawSelectedStarterIds, i)) {
        continue;
      }
      const rawId = rawSelectedStarterIds[i];
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = sanitizeControlChars(rawId).trim();
      if (id.length > 0 && !isUnsafeKey(id) && unlockedSet.has(id) && !selectedList.includes(id)) {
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
    const newlyBoundLimit = Math.min(lastRun.newlyBoundBeasts.length, MAX_LAST_RUN_HARVEST_ITEMS_SCAN);
    for (let i = 0; i < newlyBoundLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(lastRun.newlyBoundBeasts, i)) {
        continue;
      }
      const beast = lastRun.newlyBoundBeasts[i];
      if (
        beast &&
        typeof beast.speciesId === 'string' &&
        unlockedSet.has(beast.speciesId) &&
        !defaultStarterSet.has(beast.speciesId)
      ) {
        unlockedJustNowSet.add(beast.speciesId);
      }
    }
    const noticesLimit = Math.min(lastRun.unlockNotices.length, MAX_LAST_RUN_HARVEST_ITEMS_SCAN);
    for (let i = 0; i < noticesLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(lastRun.unlockNotices, i)) {
        continue;
      }
      const notice = lastRun.unlockNotices[i];
      if (
        notice &&
        notice.kind === 'starter' &&
        typeof notice.speciesId === 'string' &&
        unlockedSet.has(notice.speciesId)
      ) {
        unlockedJustNowSet.add(notice.speciesId);
      }
    }
  }

  const habitatBySpecies = buildHabitatMap(content);
  const bestFloor =
    metaRecord !== null
      ? safeBoundedNonNegInt(getOwnProp(metaRecord, 'bestFloor'), MAX_BASE_CAMP_FLOOR, 0)
      : 0;
  const runsAttempted =
    metaRecord !== null
      ? safeBoundedNonNegInt(getOwnProp(metaRecord, 'runsAttempted'), MAX_BASE_CAMP_COUNT, 0)
      : 0;
  const runsCompleted =
    metaRecord !== null
      ? safeBoundedNonNegInt(getOwnProp(metaRecord, 'runsCompleted'), MAX_BASE_CAMP_COUNT, 0)
      : 0;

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
    safeInput !== null && getOwnProp(safeInput, 'restrictToStarterPool') === true
      ? new Set<string>([...defaultStarterSet, ...ruleBySpeciesId.keys(), ...unlockedSet])
      : null;

  if (Array.isArray(rawSpeciesList)) {
    const seenSpeciesIds = new Set<string>();
    const spLimit = Math.min(rawSpeciesList.length, MAX_SPECIES_SCAN);
    for (let i = 0; i < spLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawSpeciesList, i)) {
        continue;
      }
      const species = rawSpeciesList[i];
      if (!isPlainObject(species)) {
        continue;
      }
      const speciesId = readOwnSanitizedString(species, 'id');
      if (
        speciesId.length === 0 ||
        !validSpeciesIds.has(speciesId) ||
        seenSpeciesIds.has(speciesId)
      ) {
        continue;
      }
      seenSpeciesIds.add(speciesId);
      if (starterPoolFilterSet !== null && !starterPoolFilterSet.has(speciesId)) {
        continue;
      }
      const typedSpecies = species as unknown as SpeciesDef;
      const isDefault = defaultStarterSet.has(speciesId);
      const isUnlocked = unlockedSet.has(speciesId);
      const slotNumber = slotBySpeciesId.get(speciesId) ?? null;
      const state: BaseCampStarterState =
        slotNumber !== null ? 'selected' : isUnlocked ? 'unlocked' : 'locked';
      const discovered = isUnlocked || discoveredSet.has(speciesId);
      const unlockedJustNow = isUnlocked && unlockedJustNowSet.has(speciesId);
      const rule = ruleBySpeciesId.get(speciesId);
      const { minFloor, habitatLabel } = formatSpeciesHabitat(
        typedSpecies,
        habitatBySpecies.get(speciesId),
        isDefault,
      );

      let unlockConditionLabel: string;
      let unlockProgressLabel: string | null;
      if (state === 'locked') {
        const derived = deriveLockedCondition(
          typedSpecies,
          minFloor,
          habitatLabel,
          bestFloor,
          discovered,
          rule,
        );
        unlockConditionLabel = derived.conditionLabel;
        unlockProgressLabel = derived.progressLabel;
      } else {
        unlockConditionLabel =
          (rule !== undefined && rule.conditionLabel.length > 0 ? rule.conditionLabel : '') ||
          (isDefault ? '据点初随 · 默认可出战' : '已结契入谱 · 可编入阵容');
        unlockProgressLabel = null;
      }

      const rawStats = getOwnProp(species, 'baseStats');
      const statsRecord = isPlainObject(rawStats) ? rawStats : null;

      startersWithSortMeta.push({
        view: {
          speciesId,
          name: readOwnSanitizedString(species, 'name', '未知夜兽'),
          clan: readOwnClanId(species),
          element: readOwnElementId(species),
          rarity: readOwnRarity(species),
          roleLabel: resolveRoleLabel(typedSpecies),
          habitatLabel,
          minFloor,
          maxHp: Math.max(
            1,
            safeBoundedNonNegInt(
              statsRecord !== null ? getOwnProp(statsRecord, 'maxHp') : undefined,
              MAX_BASE_CAMP_STAT,
              1,
            ),
          ),
          atk: Math.max(
            1,
            safeBoundedNonNegInt(
              statsRecord !== null ? getOwnProp(statsRecord, 'atk') : undefined,
              MAX_BASE_CAMP_STAT,
              1,
            ),
          ),
          def: safeBoundedNonNegInt(
            statsRecord !== null ? getOwnProp(statsRecord, 'def') : undefined,
            MAX_BASE_CAMP_STAT,
            0,
          ),
          spd: Math.max(
            1,
            safeBoundedNonNegInt(
              statsRecord !== null ? getOwnProp(statsRecord, 'spd') : undefined,
              MAX_BASE_CAMP_STAT,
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
          typeof rule?.order === 'number' && Number.isFinite(rule.order) ? rule.order : undefined,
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

  const rawStartingRelicOptions =
    safeInput !== null ? getOwnProp(safeInput, 'startingRelicOptions') : undefined;
  const sanitizedStartingRelicOptions =
    rawStartingRelicOptions !== undefined
      ? sanitizeStartingRelicOptions(rawStartingRelicOptions)
      : undefined;
  const rawSelectedStartingRelicId =
    safeInput !== null ? getOwnProp(safeInput, 'selectedStartingRelicId') : undefined;
  const sanitizedSelectedStartingRelicId =
    typeof rawSelectedStartingRelicId === 'string'
      ? sanitizeControlChars(rawSelectedStartingRelicId).trim()
      : '';
  const selectedStartingRelicId =
    sanitizedStartingRelicOptions !== undefined &&
    sanitizedSelectedStartingRelicId.length > 0 &&
    !isUnsafeKey(sanitizedSelectedStartingRelicId) &&
    sanitizedStartingRelicOptions.some(
      (o) => o.unlocked && o.id === sanitizedSelectedStartingRelicId,
    )
      ? sanitizedSelectedStartingRelicId
      : null;
  const startingRelicOptions =
    sanitizedStartingRelicOptions !== undefined
      ? sanitizedStartingRelicOptions.map((o) => {
          const nextSelected = o.unlocked && o.id === selectedStartingRelicId;
          return o.selected === nextSelected ? o : { ...o, selected: nextSelected };
        })
      : undefined;

  const rawDifficultyOptions =
    safeInput !== null ? getOwnProp(safeInput, 'difficultyOptions') : undefined;
  const sanitizedDifficultyOptions =
    rawDifficultyOptions !== undefined
      ? sanitizeDifficultyOptions(rawDifficultyOptions)
      : undefined;
  const rawSelectedDifficultyId =
    safeInput !== null ? getOwnProp(safeInput, 'selectedDifficultyId') : undefined;
  const sanitizedSelectedDifficultyId =
    typeof rawSelectedDifficultyId === 'string'
      ? sanitizeControlChars(rawSelectedDifficultyId).trim()
      : '';
  const unlockedDiffIds = new Set<string>();
  let firstUnlockedDiffId: string | null = null;
  if (sanitizedDifficultyOptions !== undefined) {
    for (const opt of sanitizedDifficultyOptions) {
      if (opt.unlocked) {
        unlockedDiffIds.add(opt.id);
        if (firstUnlockedDiffId === null) {
          firstUnlockedDiffId = opt.id;
        }
      }
    }
  }
  const selectedDifficultyId =
    sanitizedSelectedDifficultyId.length > 0 &&
    !isUnsafeKey(sanitizedSelectedDifficultyId) &&
    unlockedDiffIds.has(sanitizedSelectedDifficultyId)
      ? sanitizedSelectedDifficultyId
      : unlockedDiffIds.has('standard')
        ? 'standard'
        : firstUnlockedDiffId !== null
          ? firstUnlockedDiffId
          : 'standard';
  const difficultyOptions =
    sanitizedDifficultyOptions !== undefined
      ? sanitizedDifficultyOptions.map((o) => {
          const nextSelected = o.unlocked && o.id === selectedDifficultyId;
          return o.selected === nextSelected ? o : { ...o, selected: nextSelected };
        })
      : undefined;

  const rawChronicle = safeInput !== null ? getOwnProp(safeInput, 'chronicle') : undefined;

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
    ...(startingRelicOptions !== undefined
      ? {
          startingRelicOptions,
          selectedStartingRelicId,
        }
      : {}),
    ...(difficultyOptions !== undefined
      ? {
          difficultyOptions,
          selectedDifficultyId,
        }
      : {}),
    ...(rawChronicle !== undefined ? { chronicle: sanitizeChronicleSummary(rawChronicle) } : {}),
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
  const metaRecord = isPlainObject(meta) ? (meta as unknown as Record<string, unknown>) : null;
  const relicById = new Map<string, Record<string, unknown>>();
  const rawRelics = isPlainObject(content)
    ? getOwnProp(content as unknown as Record<string, unknown>, 'relics')
    : undefined;
  if (Array.isArray(rawRelics)) {
    const relicLimit = Math.min(rawRelics.length, MAX_RELICS_SCAN);
    for (let i = 0; i < relicLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawRelics, i)) {
        continue;
      }
      const r = rawRelics[i];
      if (!isPlainObject(r)) {
        continue;
      }
      const id = readOwnSanitizedString(r, 'id');
      if (id.length > 0 && !isUnsafeKey(id) && !relicById.has(id)) {
        relicById.set(id, r);
      }
    }
  }

  const unlockedRelicSet = new Set<string>();
  if (Array.isArray(unlockedRelicIds)) {
    const limit = Math.min(unlockedRelicIds.length, MAX_RELICS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(unlockedRelicIds, i)) {
        continue;
      }
      const rawId = unlockedRelicIds[i];
      if (typeof rawId === 'string') {
        const id = sanitizeControlChars(rawId).trim();
        if (id.length > 0 && !isUnsafeKey(id)) {
          unlockedRelicSet.add(id);
        }
      }
    }
  }

  const rawRelicEntries: Array<Omit<BaseCampRelicOptionView, 'selected'>> = [];
  const seenRelics = new Set<string>();
  const unlockedRelicOptionIds = new Set<string>();
  const evalRuleLimit = Array.isArray(evaluatedRules)
    ? Math.min(evaluatedRules.length, MAX_UNLOCK_RULES_SCAN)
    : 0;
  for (let i = 0; i < evalRuleLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(evaluatedRules, i)) {
      continue;
    }
    const ev = evaluatedRules[i];
    if (!isPlainObject(ev)) {
      continue;
    }
    const ruleRec = getOwnProp(ev as unknown as Record<string, unknown>, 'rule');
    if (!isPlainObject(ruleRec)) {
      continue;
    }
    const rewardRec = getOwnProp(ruleRec, 'reward');
    if (!isPlainObject(rewardRec) || getOwnProp(rewardRec, 'kind') !== 'starting_relic') {
      continue;
    }
    const relicId = readOwnSanitizedString(rewardRec, 'relicId');
    if (relicId.length === 0 || isUnsafeKey(relicId) || seenRelics.has(relicId)) {
      continue;
    }
    seenRelics.add(relicId);
    const relic = relicById.get(relicId);
    if (!relic) {
      continue;
    }
    const unlocked = getOwnProp(ev as unknown as Record<string, unknown>, 'unlocked') === true ||
      unlockedRelicSet.has(relicId);
    if (unlocked) {
      unlockedRelicOptionIds.add(relicId);
    }
    const rawProgress = readOwnSanitizedString(
      ev as unknown as Record<string, unknown>,
      'progressLabel',
    );
    rawRelicEntries.push({
      id: relicId,
      name: readOwnSanitizedString(relic, 'name', relicId),
      upside: readOwnSanitizedString(relic, 'upsideSummary'),
      downside: readOwnSanitizedString(relic, 'downsideSummary'),
      unlocked,
      conditionLabel: readOwnSanitizedString(ruleRec, 'conditionLabel'),
      progressLabel: unlocked ? null : rawProgress.length > 0 ? rawProgress : null,
    });
  }

  const rawSelectedRelicId =
    metaRecord !== null ? readOwnSanitizedString(metaRecord, 'selectedStartingRelicId') : '';
  const selectedRelicId =
    rawSelectedRelicId.length > 0 &&
    !isUnsafeKey(rawSelectedRelicId) &&
    unlockedRelicOptionIds.has(rawSelectedRelicId)
      ? rawSelectedRelicId
      : null;

  const startingRelicOptions: BaseCampRelicOptionView[] = rawRelicEntries.map((entry) => ({
    ...entry,
    selected: entry.unlocked && selectedRelicId === entry.id,
  }));

  const diffDefs = resolvePackDifficulties(content);
  const unlockedDiffSet = new Set<string>();
  if (Array.isArray(unlockedDifficultyIds)) {
    const limit = Math.min(unlockedDifficultyIds.length, MAX_DIFFICULTY_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(unlockedDifficultyIds, i)) {
        continue;
      }
      const rawId = unlockedDifficultyIds[i];
      if (typeof rawId === 'string') {
        const id = sanitizeControlChars(rawId).trim();
        if (id.length > 0 && !isUnsafeKey(id)) {
          unlockedDiffSet.add(id);
        }
      }
    }
  }

  const diffRuleById = new Map<string, EvaluatedUnlockRule>();
  for (let i = 0; i < evalRuleLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(evaluatedRules, i)) {
      continue;
    }
    const ev = evaluatedRules[i];
    if (!isPlainObject(ev)) {
      continue;
    }
    const ruleRec = getOwnProp(ev as unknown as Record<string, unknown>, 'rule');
    if (!isPlainObject(ruleRec)) {
      continue;
    }
    const rewardRec = getOwnProp(ruleRec, 'reward');
    if (!isPlainObject(rewardRec) || getOwnProp(rewardRec, 'kind') !== 'difficulty') {
      continue;
    }
    const diffId = readOwnSanitizedString(rewardRec, 'difficultyId');
    if (diffId.length > 0 && !isUnsafeKey(diffId) && !diffRuleById.has(diffId)) {
      diffRuleById.set(diffId, ev);
    }
  }

  const rawDiffEntries: Array<Omit<BaseCampDifficultyOptionView, 'selected'>> = [];
  const seenDiffIds = new Set<string>();
  const unlockedOptionIds = new Set<string>();
  let firstUnlockedDiffId: string | null = null;

  if (Array.isArray(diffDefs)) {
    const diffLimit = Math.min(diffDefs.length, MAX_DIFFICULTY_SCAN);
    for (let i = 0; i < diffLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(diffDefs, i)) {
        continue;
      }
      const diff = diffDefs[i];
      if (!isPlainObject(diff)) {
        continue;
      }
      const diffRec = diff as unknown as Record<string, unknown>;
      const diffId = readOwnSanitizedString(diffRec, 'id');
      if (diffId.length === 0 || isUnsafeKey(diffId) || seenDiffIds.has(diffId)) {
        continue;
      }
      seenDiffIds.add(diffId);
      const ev = diffRuleById.get(diffId);
      const unlocked =
        unlockedDiffSet.has(diffId) || ev?.unlocked === true || diffId === 'standard';
      if (unlocked) {
        unlockedOptionIds.add(diffId);
        if (firstUnlockedDiffId === null) {
          firstUnlockedDiffId = diffId;
        }
      }
      const badge = readOwnSanitizedString(diffRec, 'badgeLabel');
      const evRuleRec =
        ev !== undefined && isPlainObject(ev.rule)
          ? (ev.rule as unknown as Record<string, unknown>)
          : null;
      const condLabel =
        evRuleRec !== null ? readOwnSanitizedString(evRuleRec, 'conditionLabel', '默认已解锁') : '默认已解锁';
      const progLabel =
        ev !== undefined
          ? readOwnSanitizedString(ev as unknown as Record<string, unknown>, 'progressLabel')
          : '';
      rawDiffEntries.push({
        id: diffId,
        name: readOwnSanitizedString(diffRec, 'name', diffId),
        description: readOwnSanitizedString(diffRec, 'description'),
        badgeLabel: badge.length > 0 ? badge : null,
        unlocked,
        conditionLabel: condLabel,
        progressLabel: unlocked ? null : progLabel.length > 0 ? progLabel : null,
      });
    }
  }

  const rawSelectedDiffId =
    metaRecord !== null ? readOwnSanitizedString(metaRecord, 'selectedDifficultyId') : '';
  const selectedDifficultyId =
    rawSelectedDiffId.length > 0 &&
    !isUnsafeKey(rawSelectedDiffId) &&
    unlockedOptionIds.has(rawSelectedDiffId)
      ? rawSelectedDiffId
      : unlockedOptionIds.has('standard')
        ? 'standard'
        : firstUnlockedDiffId !== null
          ? firstUnlockedDiffId
          : 'standard';

  const difficultyOptions: BaseCampDifficultyOptionView[] = rawDiffEntries.map((entry) => ({
    ...entry,
    selected: entry.unlocked && selectedDifficultyId === entry.id,
  }));

  return {
    startingRelicOptions,
    selectedStartingRelicId: selectedRelicId,
    difficultyOptions,
    selectedDifficultyId,
  };
}

function sanitizeUnlockRuleForLive(rule: Record<string, unknown>): UnlockRuleDef | null {
  const id = readOwnSanitizedString(rule, 'id');
  const cond = getOwnProp(rule, 'condition');
  const rew = getOwnProp(rule, 'reward');
  if (id.length === 0 || isUnsafeKey(id) || !isPlainObject(cond) || !isPlainObject(rew)) {
    return null;
  }

  let cleanCondition: UnlockRuleDef['condition'] | null = null;
  const condKind = getOwnProp(cond, 'kind');
  if (condKind === 'default') {
    cleanCondition = { kind: 'default' };
  } else if (condKind === 'bound_species') {
    const speciesId = readOwnSanitizedString(cond, 'speciesId');
    if (speciesId.length > 0 && !isUnsafeKey(speciesId)) {
      cleanCondition = { kind: 'bound_species', speciesId };
    }
  } else if (condKind === 'codex_bound_count') {
    cleanCondition = {
      kind: 'codex_bound_count',
      count: Math.max(1, safeBoundedNonNegInt(getOwnProp(cond, 'count'), MAX_BASE_CAMP_COUNT, 1)),
    };
  } else if (condKind === 'clan_bound_count') {
    const rawClan = getOwnProp(cond, 'clan');
    if (typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, rawClan)) {
      cleanCondition = {
        kind: 'clan_bound_count',
        clan: rawClan as ClanId,
        count: Math.max(1, safeBoundedNonNegInt(getOwnProp(cond, 'count'), MAX_BASE_CAMP_COUNT, 1)),
      };
    }
  } else if (condKind === 'clan_complete') {
    const rawClan = getOwnProp(cond, 'clan');
    if (typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, rawClan)) {
      cleanCondition = { kind: 'clan_complete', clan: rawClan as ClanId };
    }
  } else if (condKind === 'reach_floor') {
    cleanCondition = {
      kind: 'reach_floor',
      floor: Math.max(1, safeBoundedNonNegInt(getOwnProp(cond, 'floor'), MAX_BASE_CAMP_FLOOR, 1)),
    };
  } else if (condKind === 'runs_completed') {
    cleanCondition = {
      kind: 'runs_completed',
      count: Math.max(1, safeBoundedNonNegInt(getOwnProp(cond, 'count'), MAX_BASE_CAMP_COUNT, 1)),
    };
  }
  if (cleanCondition === null) {
    return null;
  }

  let cleanReward: UnlockRuleDef['reward'] | null = null;
  const rewKind = getOwnProp(rew, 'kind');
  if (rewKind === 'starter_species') {
    const speciesId = readOwnSanitizedString(rew, 'speciesId');
    if (speciesId.length > 0 && !isUnsafeKey(speciesId)) {
      cleanReward = { kind: 'starter_species', speciesId };
    }
  } else if (rewKind === 'starting_relic') {
    const relicId = readOwnSanitizedString(rew, 'relicId');
    if (relicId.length > 0 && !isUnsafeKey(relicId)) {
      cleanReward = { kind: 'starting_relic', relicId };
    }
  } else if (rewKind === 'difficulty') {
    const difficultyId = readOwnSanitizedString(rew, 'difficultyId');
    if (difficultyId.length > 0 && !isUnsafeKey(difficultyId)) {
      cleanReward = { kind: 'difficulty', difficultyId };
    }
  }
  if (cleanReward === null) {
    return null;
  }

  const rawOrder = getOwnProp(rule, 'order');
  const order =
    typeof rawOrder === 'number' && Number.isFinite(rawOrder)
      ? Math.max(-MAX_BASE_CAMP_COUNT, Math.min(MAX_BASE_CAMP_COUNT, Math.floor(rawOrder)))
      : MAX_BASE_CAMP_COUNT;
  const detail = readOwnSanitizedString(rule, 'detail');

  return {
    id,
    order: order === 0 ? 0 : order,
    reward: cleanReward,
    condition: cleanCondition,
    title: readOwnSanitizedString(rule, 'title'),
    conditionLabel: readOwnSanitizedString(rule, 'conditionLabel'),
    ...(detail.length > 0 ? { detail } : {}),
  };
}

function sanitizeDifficultyDefForLive(diff: Record<string, unknown>): DifficultyDef | null {
  const id = readOwnSanitizedString(diff, 'id');
  if (id.length === 0 || isUnsafeKey(id)) {
    return null;
  }
  const rawOrder = getOwnProp(diff, 'order');
  const order =
    typeof rawOrder === 'number' && Number.isFinite(rawOrder)
      ? Math.max(-MAX_BASE_CAMP_COUNT, Math.min(MAX_BASE_CAMP_COUNT, Math.floor(rawOrder)))
      : MAX_BASE_CAMP_COUNT;
  const rawScale = getOwnProp(diff, 'enemyScaleBp');
  const enemyScaleBp =
    typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0
      ? Math.max(1, safeBoundedNonNegInt(rawScale, MAX_BASE_CAMP_STAT, 10_000))
      : 10_000;
  const rawExtraShield = getOwnProp(diff, 'enemyExtraShield');
  const enemyExtraShield =
    typeof rawExtraShield === 'number' && Number.isFinite(rawExtraShield)
      ? safeBoundedNonNegInt(rawExtraShield, MAX_BASE_CAMP_STAT, 0)
      : undefined;
  const rawHostility = getOwnProp(diff, 'floorHostilityStart');
  const floorHostilityStart =
    typeof rawHostility === 'number' && Number.isFinite(rawHostility)
      ? safeBoundedNonNegInt(rawHostility, MAX_BASE_CAMP_COUNT, 0)
      : undefined;
  const rawMaxFloors = getOwnProp(diff, 'maxFloors');
  const maxFloors =
    typeof rawMaxFloors === 'number' && Number.isFinite(rawMaxFloors) && rawMaxFloors > 0
      ? Math.max(1, safeBoundedNonNegInt(rawMaxFloors, MAX_BASE_CAMP_FLOOR, 1))
      : undefined;
  const badgeLabel = readOwnSanitizedString(diff, 'badgeLabel');

  return {
    id,
    order: order === 0 ? 0 : order,
    name: readOwnSanitizedString(diff, 'name', id),
    description: readOwnSanitizedString(diff, 'description'),
    enemyScaleBp,
    ...(enemyExtraShield !== undefined ? { enemyExtraShield } : {}),
    ...(floorHostilityStart !== undefined ? { floorHostilityStart } : {}),
    ...(maxFloors !== undefined ? { maxFloors } : {}),
    ...(badgeLabel.length > 0 ? { badgeLabel } : {}),
  };
}

function sanitizeContentPackForLive(rawContent: unknown): ContentPack {
  if (!isPlainObject(rawContent)) {
    return EMPTY_CONTENT_PACK;
  }

  const species: SpeciesDef[] = [];
  const rawSpecies = getOwnProp(rawContent, 'species');
  if (Array.isArray(rawSpecies)) {
    const limit = Math.min(rawSpecies.length, MAX_SPECIES_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawSpecies, i)) {
        continue;
      }
      const sp = rawSpecies[i];
      if (!isPlainObject(sp)) {
        continue;
      }
      const id = readOwnSanitizedString(sp, 'id');
      if (id.length === 0 || isUnsafeKey(id)) {
        continue;
      }
      const rawClan = getOwnProp(sp, 'clan');
      const hasValidOwnClan =
        typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_SORT_ORDER, rawClan);
      if (getOwnProp(sp, 'id') === id && hasValidOwnClan) {
        species.push(sp as unknown as SpeciesDef);
      } else {
        species.push({
          ...(sp as unknown as SpeciesDef),
          id,
          clan: hasValidOwnClan ? (rawClan as ClanId) : 'corrode',
        });
      }
    }
  }

  const relics: RelicDef[] = [];
  const rawRelics = getOwnProp(rawContent, 'relics');
  if (Array.isArray(rawRelics)) {
    const limit = Math.min(rawRelics.length, MAX_RELICS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawRelics, i)) {
        continue;
      }
      const relic = rawRelics[i];
      if (!isPlainObject(relic)) {
        continue;
      }
      const id = readOwnSanitizedString(relic, 'id');
      if (id.length === 0 || isUnsafeKey(id)) {
        continue;
      }
      relics.push(
        getOwnProp(relic, 'id') === id
          ? (relic as unknown as RelicDef)
          : ({ ...(relic as unknown as RelicDef), id } as RelicDef),
      );
    }
  }

  const encounters: FloorEncounterEntry[] = [];
  const rawEncounters = getOwnProp(rawContent, 'encounters');
  if (Array.isArray(rawEncounters)) {
    const limit = Math.min(rawEncounters.length, MAX_ENCOUNTERS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawEncounters, i)) {
        continue;
      }
      const enc = rawEncounters[i];
      if (isPlainObject(enc)) {
        encounters.push(enc as unknown as FloorEncounterEntry);
      }
    }
  }

  let unlockRules: readonly UnlockRuleDef[] | undefined;
  if (Object.prototype.hasOwnProperty.call(rawContent, 'unlockRules')) {
    const rawRules = rawContent['unlockRules'];
    if (Array.isArray(rawRules)) {
      const cleanedRules: UnlockRuleDef[] = [];
      const limit = Math.min(rawRules.length, MAX_UNLOCK_RULES_SCAN);
      for (let i = 0; i < limit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawRules, i)) {
          continue;
        }
        const rule = rawRules[i];
        if (!isPlainObject(rule)) {
          continue;
        }
        const cleaned = sanitizeUnlockRuleForLive(rule);
        if (cleaned !== null) {
          cleanedRules.push(cleaned);
        }
      }
      unlockRules = cleanedRules;
    } else {
      unlockRules = [];
    }
  } else if (species.length === 0 && relics.length === 0) {
    unlockRules = [];
  }

  let difficulties: readonly DifficultyDef[] | undefined;
  if (Object.prototype.hasOwnProperty.call(rawContent, 'difficulties')) {
    const rawDiffs = rawContent['difficulties'];
    if (Array.isArray(rawDiffs)) {
      const cleanedDiffs: DifficultyDef[] = [];
      const seenDiffIds = new Set<string>();
      const limit = Math.min(rawDiffs.length, MAX_DIFFICULTY_SCAN);
      for (let i = 0; i < limit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawDiffs, i)) {
          continue;
        }
        const diff = rawDiffs[i];
        if (!isPlainObject(diff)) {
          continue;
        }
        const cleaned = sanitizeDifficultyDefForLive(diff);
        if (cleaned !== null && !seenDiffIds.has(cleaned.id)) {
          seenDiffIds.add(cleaned.id);
          cleanedDiffs.push(cleaned);
        }
      }
      if (cleanedDiffs.length > 0) {
        difficulties = cleanedDiffs;
      }
    }
  }

  let defaultStarterSpeciesIds: readonly string[] | undefined;
  if (Object.prototype.hasOwnProperty.call(rawContent, 'defaultStarterSpeciesIds')) {
    const rawDefaults = rawContent['defaultStarterSpeciesIds'];
    if (Array.isArray(rawDefaults)) {
      const cleanedDefaults: string[] = [];
      const limit = Math.min(rawDefaults.length, MAX_SELECTED_STARTERS_SCAN);
      for (let i = 0; i < limit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawDefaults, i)) {
          continue;
        }
        const rawId = rawDefaults[i];
        if (typeof rawId === 'string') {
          const id = sanitizeControlChars(rawId).trim();
          if (id.length > 0 && !isUnsafeKey(id)) {
            cleanedDefaults.push(id);
          }
        }
      }
      if (cleanedDefaults.length > 0) {
        defaultStarterSpeciesIds = cleanedDefaults;
      }
    }
  }

  return {
    version: safeBoundedNonNegInt(getOwnProp(rawContent, 'version'), MAX_BASE_CAMP_COUNT, 1),
    species,
    skills: [],
    affixes: [],
    relics,
    encounters,
    ...(unlockRules !== undefined ? { unlockRules } : {}),
    ...(difficulties !== undefined ? { difficulties } : {}),
    ...(defaultStarterSpeciesIds !== undefined ? { defaultStarterSpeciesIds } : {}),
  };
}

function sanitizeStrictChronicleIdArrayForLive(
  raw: unknown,
  maxItems: number,
): readonly string[] | null {
  if (!Array.isArray(raw) || raw.length > maxItems) {
    return null;
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      return null;
    }
    const item = raw[i];
    if (typeof item !== 'string') {
      return null;
    }
    const cleaned = sanitizeControlChars(item).trim();
    if (cleaned.length === 0 || cleaned.length > MAX_CHRONICLE_ID_LEN || isUnsafeKey(cleaned)) {
      return null;
    }
    out.push(cleaned);
  }
  return out;
}

function sanitizeChronicleEntryForLiveEval(entry: Record<string, unknown>): RunChronicleEntry | null {
  const keys = Object.keys(entry);
  if (keys.length > VALID_CHRONICLE_ENTRY_KEYS.size) {
    return null;
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (isUnsafeKey(key) || !VALID_CHRONICLE_ENTRY_KEYS.has(key)) {
      return null;
    }
  }

  const difficulty = readOwnSanitizedString(entry, 'difficulty');
  if (!isValidDifficultyId(difficulty)) {
    return null;
  }
  const outcome = readOwnSanitizedString(entry, 'outcome');
  if (outcome !== 'victory' && outcome !== 'defeat') {
    return null;
  }

  const partySpeciesIds = sanitizeStrictChronicleIdArrayForLive(
    getOwnProp(entry, 'partySpeciesIds'),
    MAX_CHRONICLE_PARTY_LEN,
  );
  if (partySpeciesIds === null) {
    return null;
  }

  const relicIds = sanitizeStrictChronicleIdArrayForLive(
    getOwnProp(entry, 'relicIds'),
    MAX_CHRONICLE_RELICS_LEN,
  );
  if (relicIds === null) {
    return null;
  }

  let finalFoeSpeciesId: string | undefined;
  const rawFinalFoe = getOwnProp(entry, 'finalFoeSpeciesId');
  if (rawFinalFoe !== undefined) {
    if (typeof rawFinalFoe !== 'string') {
      return null;
    }
    const cleanedFoe = sanitizeControlChars(rawFinalFoe).trim();
    if (
      cleanedFoe.length === 0 ||
      cleanedFoe.length > MAX_CHRONICLE_ID_LEN ||
      isUnsafeKey(cleanedFoe)
    ) {
      return null;
    }
    finalFoeSpeciesId = cleanedFoe;
  }

  const rawRecordedOrder = getOwnProp(entry, 'recordedOrder');
  const candidate: Record<string, unknown> = {
    runNumber: getOwnProp(entry, 'runNumber'),
    seed: getOwnProp(entry, 'seed'),
    difficulty,
    outcome,
    maxFloor: getOwnProp(entry, 'maxFloor'),
    turns: getOwnProp(entry, 'turns'),
    defeatedCount: getOwnProp(entry, 'defeatedCount'),
    bondedCount: getOwnProp(entry, 'bondedCount'),
    partySpeciesIds,
    relicIds,
    ...(finalFoeSpeciesId !== undefined ? { finalFoeSpeciesId } : {}),
    ...(rawRecordedOrder !== undefined ? { recordedOrder: rawRecordedOrder } : {}),
  };

  return isValidChronicleEntry(candidate) ? candidate : null;
}

function sanitizeDifficultyClearRecordForLiveEval(
  record: Record<string, unknown>,
): DifficultyClearRecord | null {
  const keys = Object.keys(record);
  if (keys.length > VALID_DIFFICULTY_RECORD_KEYS.size) {
    return null;
  }
  const candidate: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (
      isUnsafeKey(key) ||
      !VALID_DIFFICULTY_RECORD_KEYS.has(key) ||
      !Object.prototype.hasOwnProperty.call(record, key)
    ) {
      return null;
    }
    candidate[key] = record[key];
  }
  return isValidDifficultyClearRecord(candidate) ? candidate : null;
}

function sanitizeMetaForLiveEval(metaRecord: Record<string, unknown> | null): MetaProgress {
  if (metaRecord === null) {
    return {
      codex: { entries: {}, pactedSpeciesCount: 0, totalSpeciesCount: 0, globalBonusBp: 0 },
      unlockedRelicIds: [],
      bestFloor: 0,
      runsCompleted: 0,
      runsAttempted: 0,
    };
  }

  const cleanEntries: Record<string, CodexEntry> = {};
  const rawCodex = getOwnProp(metaRecord, 'codex');
  let pactedSpeciesCount = 0;
  let totalSpeciesCount = 0;
  let globalBonusBp = 0;
  if (isPlainObject(rawCodex)) {
    pactedSpeciesCount = safeBoundedNonNegInt(
      getOwnProp(rawCodex, 'pactedSpeciesCount'),
      MAX_BASE_CAMP_COUNT,
      0,
    );
    totalSpeciesCount = safeBoundedNonNegInt(
      getOwnProp(rawCodex, 'totalSpeciesCount'),
      MAX_BASE_CAMP_COUNT,
      0,
    );
    globalBonusBp = safeBoundedNonNegInt(getOwnProp(rawCodex, 'globalBonusBp'), 1000, 0);
    const rawEntries = getOwnProp(rawCodex, 'entries');
    if (isPlainObject(rawEntries)) {
      const keys = Object.keys(rawEntries);
      const limit = Math.min(keys.length, MAX_CODEX_ENTRIES_SCAN);
      for (let i = 0; i < limit; i += 1) {
        const key = keys[i]!;
        if (isUnsafeKey(key) || !Object.prototype.hasOwnProperty.call(rawEntries, key)) {
          continue;
        }
        const entry = rawEntries[key];
        if (!isPlainObject(entry)) {
          continue;
        }
        const pactedCount = safeBoundedNonNegInt(
          getOwnProp(entry, 'pactedCount'),
          MAX_BASE_CAMP_COUNT,
          0,
        );
        const seenCount = safeBoundedNonNegInt(
          getOwnProp(entry, 'seenCount'),
          MAX_BASE_CAMP_COUNT,
          0,
        );
        cleanEntries[key] = {
          speciesId: readOwnSanitizedString(entry, 'speciesId', key),
          seenCount,
          pactedCount,
          discoveredAffixes: [],
        };
      }
    }
  }

  const unlockedRelicIds: string[] = [];
  const rawUnlockedRelics = getOwnProp(metaRecord, 'unlockedRelicIds');
  if (Array.isArray(rawUnlockedRelics)) {
    const limit = Math.min(rawUnlockedRelics.length, MAX_RELICS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawUnlockedRelics, i)) {
        continue;
      }
      const rawId = rawUnlockedRelics[i];
      if (typeof rawId === 'string') {
        const id = sanitizeControlChars(rawId).trim();
        if (id.length > 0 && !isUnsafeKey(id)) {
          unlockedRelicIds.push(id);
        }
      }
    }
  }

  const selectedStartingRelicId = readOwnSanitizedString(metaRecord, 'selectedStartingRelicId');
  const selectedDifficultyId = readOwnSanitizedString(metaRecord, 'selectedDifficultyId');

  const rawChronicle = getOwnProp(metaRecord, 'chronicle');
  let cleanChronicle: MetaProgress['chronicle'];
  if (Array.isArray(rawChronicle)) {
    const items: RunChronicleEntry[] = [];
    const limit = Math.min(rawChronicle.length, MAX_LAST_RUN_ITEMS_SCAN);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawChronicle, i)) {
        continue;
      }
      const entry = rawChronicle[i];
      if (!isPlainObject(entry)) {
        continue;
      }
      const cleaned = sanitizeChronicleEntryForLiveEval(entry);
      if (cleaned !== null) {
        items.push(cleaned);
      }
    }
    cleanChronicle = items;
  }

  const rawDiffRecords = getOwnProp(metaRecord, 'difficultyRecords');
  let cleanDiffRecords: MetaProgress['difficultyRecords'];
  if (isPlainObject(rawDiffRecords)) {
    const recOut: Partial<Record<DifficultyId, DifficultyClearRecord>> = {};
    const keys = Object.keys(rawDiffRecords);
    const limit = Math.min(keys.length, MAX_DIFFICULTY_SCAN);
    for (let i = 0; i < limit; i += 1) {
      const key = keys[i]!;
      if (
        !isValidDifficultyId(key) ||
        !Object.prototype.hasOwnProperty.call(rawDiffRecords, key)
      ) {
        continue;
      }
      const rec = rawDiffRecords[key];
      if (!isPlainObject(rec)) {
        continue;
      }
      const cleanedRec = sanitizeDifficultyClearRecordForLiveEval(rec);
      if (cleanedRec !== null) {
        recOut[key] = cleanedRec;
      }
    }
    cleanDiffRecords = recOut;
  }

  return {
    codex: {
      entries: cleanEntries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    unlockedRelicIds,
    bestFloor: safeBoundedNonNegInt(getOwnProp(metaRecord, 'bestFloor'), MAX_BASE_CAMP_FLOOR, 0),
    runsCompleted: safeBoundedNonNegInt(
      getOwnProp(metaRecord, 'runsCompleted'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    runsAttempted: safeBoundedNonNegInt(
      getOwnProp(metaRecord, 'runsAttempted'),
      MAX_BASE_CAMP_COUNT,
      0,
    ),
    selectedStartingRelicId:
      selectedStartingRelicId.length > 0 && !isUnsafeKey(selectedStartingRelicId)
        ? selectedStartingRelicId
        : null,
    ...(selectedDifficultyId.length > 0 && !isUnsafeKey(selectedDifficultyId)
      ? { selectedDifficultyId }
      : {}),
    ...(cleanChronicle !== undefined ? { chronicle: cleanChronicle } : {}),
    ...(cleanDiffRecords !== undefined ? { difficultyRecords: cleanDiffRecords } : {}),
  };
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
  const safeInput = isPlainObject(input) ? (input as unknown as Record<string, unknown>) : null;
  const rawContent = safeInput !== null ? getOwnProp(safeInput, 'content') : undefined;
  const content = sanitizeContentPackForLive(rawContent);
  const rawMeta = safeInput !== null ? getOwnProp(safeInput, 'meta') : undefined;
  const metaRecord = isPlainObject(rawMeta) ? rawMeta : null;
  const metaForView: BaseCampMetaInput =
    metaRecord !== null ? (metaRecord as unknown as BaseCampMetaInput) : ({} as BaseCampMetaInput);
  const safeMetaForEval = sanitizeMetaForLiveEval(metaRecord);

  const evaluation = evaluateMetaProgress(safeMetaForEval, content);
  const defaultStarters = resolveDefaultStarterSpeciesIds(content);
  const defaultStarterSet = new Set<string>();

  const starterUnlockRules: BaseCampUnlockRuleDef[] = [];
  const seenStarterRule = new Set<string>();
  const defaultLimit = Array.isArray(defaultStarters)
    ? Math.min(defaultStarters.length, MAX_SELECTED_STARTERS_SCAN)
    : 0;
  for (let i = 0; i < defaultLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(defaultStarters, i)) {
      continue;
    }
    const rawId = defaultStarters[i];
    if (typeof rawId !== 'string') {
      continue;
    }
    const id = sanitizeControlChars(rawId).trim();
    if (id.length === 0 || isUnsafeKey(id) || seenStarterRule.has(id)) {
      continue;
    }
    defaultStarterSet.add(id);
    seenStarterRule.add(id);
    starterUnlockRules.push({
      speciesId: id,
      defaultUnlocked: true,
      conditionLabel: '据点初随 · 默认可出战',
      order: i,
    });
  }

  const evalRulesLimit = Array.isArray(evaluation.rules)
    ? Math.min(evaluation.rules.length, MAX_UNLOCK_RULES_SCAN)
    : 0;
  for (let i = 0; i < evalRulesLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(evaluation.rules, i)) {
      continue;
    }
    const ev = evaluation.rules[i];
    if (!isPlainObject(ev) || !isPlainObject(ev.rule) || !isPlainObject(ev.rule.reward)) {
      continue;
    }
    if (ev.rule.reward.kind !== 'starter_species') {
      continue;
    }
    const id = readOwnSanitizedString(
      ev.rule.reward as unknown as Record<string, unknown>,
      'speciesId',
    );
    if (id.length === 0 || isUnsafeKey(id) || seenStarterRule.has(id)) {
      continue;
    }
    seenStarterRule.add(id);
    const ruleCondition = readOwnSanitizedString(
      ev.rule as unknown as Record<string, unknown>,
      'conditionLabel',
    );
    starterUnlockRules.push({
      speciesId: id,
      defaultUnlocked: defaultStarterSet.has(id),
      conditionLabel: ev.unlocked
        ? '已达标解锁 · 可编入阵容'
        : ruleCondition.length > 0
          ? `差：${ruleCondition}`
          : '',
      progressCurrent: safeBoundedNonNegInt(ev.current, MAX_BASE_CAMP_COUNT, 0),
      progressTarget: Math.max(1, safeBoundedNonNegInt(ev.target, MAX_BASE_CAMP_COUNT, 1)),
      order: ev.rule.order,
    });
  }

  const {
    startingRelicOptions,
    selectedStartingRelicId,
    difficultyOptions,
    selectedDifficultyId,
  } = buildRelicAndDifficultyOptions(
    safeMetaForEval,
    content,
    evaluation.rules,
    evaluation.unlockedStartingRelicIds,
    evaluation.unlockedDifficultyIds,
  );

  const rawOverride = safeInput !== null ? getOwnProp(safeInput, 'lastRunOverride') : undefined;
  let lastRun: BaseCampLastRunView | null = sanitizeLastRunView(rawOverride);
  const rawSummary = metaRecord !== null ? getOwnProp(metaRecord, 'lastRunSummary') : undefined;
  if (lastRun === null && isPlainObject(rawSummary)) {
    const validSpeciesIds = buildValidSpeciesIdSet(content);
    const codexMetrics = resolveBaseCampCodexMetrics(content, metaForView, validSpeciesIds);
    const speciesById = new Map<string, Record<string, unknown>>();
    const spLimit = Math.min(content.species.length, MAX_SPECIES_SCAN);
    for (let i = 0; i < spLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(content.species, i)) {
        continue;
      }
      const s = content.species[i];
      if (!isPlainObject(s)) {
        continue;
      }
      const spRec = s as unknown as Record<string, unknown>;
      const id = readOwnSanitizedString(spRec, 'id');
      if (id.length > 0 && !isUnsafeKey(id) && !speciesById.has(id)) {
        speciesById.set(id, spRec);
      }
    }

    const newlyBoundBeasts: NewlyBoundBeastView[] = [];
    const rawNewlyPacted = getOwnProp(rawSummary, 'newlyPactedSpeciesIds');
    if (Array.isArray(rawNewlyPacted)) {
      const pactedLimit = Math.min(rawNewlyPacted.length, MAX_LAST_RUN_ITEMS_SCAN);
      for (let i = 0; i < pactedLimit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawNewlyPacted, i)) {
          continue;
        }
        const spId = rawNewlyPacted[i];
        if (typeof spId !== 'string') {
          continue;
        }
        const cleanedId = sanitizeControlChars(spId).trim();
        if (cleanedId.length === 0 || isUnsafeKey(cleanedId)) {
          continue;
        }
        const sp = speciesById.get(cleanedId);
        if (sp) {
          newlyBoundBeasts.push({
            speciesId: cleanedId,
            name: readOwnSanitizedString(sp, 'name', '未知夜兽'),
            clan: readOwnClanId(sp),
            element: readOwnElementId(sp),
          });
        }
      }
    }

    const totalSpecies = Math.max(1, codexMetrics.codexTotalSpecies);
    const boundAfter = codexMetrics.codexBoundCount;
    const rawPrevCodexCount =
      safeInput !== null ? getOwnProp(safeInput, 'previousCodexBoundCount') : undefined;
    const rawSummaryCodexBefore = getOwnProp(rawSummary, 'codexBoundBefore');
    const rawBefore =
      typeof rawPrevCodexCount === 'number' && Number.isFinite(rawPrevCodexCount)
        ? safeBoundedNonNegInt(rawPrevCodexCount, MAX_BASE_CAMP_COUNT, 0)
        : typeof rawSummaryCodexBefore === 'number' && Number.isFinite(rawSummaryCodexBefore)
          ? safeBoundedNonNegInt(rawSummaryCodexBefore, MAX_BASE_CAMP_COUNT, 0)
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

    const rawUnlocks = metaRecord !== null ? getOwnProp(metaRecord, 'lastRunUnlocks') : undefined;
    const unlockNotices: BaseCampUnlockNoticeView[] = [];
    if (Array.isArray(rawUnlocks)) {
      const unlockLimit = Math.min(rawUnlocks.length, MAX_LAST_RUN_ITEMS_SCAN);
      for (let i = 0; i < unlockLimit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawUnlocks, i)) {
          continue;
        }
        const u = rawUnlocks[i];
        if (!isPlainObject(u)) {
          continue;
        }
        const id = readOwnSanitizedString(u, 'id');
        const title = readOwnSanitizedString(u, 'title');
        const detail = readOwnSanitizedString(u, 'detail');
        if (id.length === 0 && title.length === 0) {
          continue;
        }
        const rawSpeciesId = readOwnSanitizedString(u, 'speciesId');
        const speciesId =
          rawSpeciesId.length > 0 && !isUnsafeKey(rawSpeciesId) ? rawSpeciesId : undefined;
        unlockNotices.push({
          id,
          kind: getOwnProp(u, 'kind') === 'starter_species' ? 'starter' : 'milestone',
          title: title.length > 0 ? `✦ ${title}` : '',
          detail,
          ...(speciesId !== undefined ? { speciesId } : {}),
        });
      }
    }

    const rawInputRelics =
      safeInput !== null ? getOwnProp(safeInput, 'relicsCollected') : undefined;
    const rawSummaryRelics = getOwnProp(rawSummary, 'relicsCollected');

    lastRun = {
      outcome: getOwnProp(rawSummary, 'outcome') === 'victory' ? 'victory' : 'defeat',
      floorReached: safeBoundedNonNegInt(
        getOwnProp(rawSummary, 'floorReached'),
        MAX_BASE_CAMP_FLOOR,
        1,
      ),
      maxFloor: Math.max(
        1,
        safeBoundedNonNegInt(getOwnProp(rawSummary, 'maxFloors'), MAX_BASE_CAMP_FLOOR, 5),
      ),
      battlesWon: safeBoundedNonNegInt(
        getOwnProp(rawSummary, 'battlesWon'),
        MAX_BASE_CAMP_COUNT,
        0,
      ),
      relicsCollected: safeBoundedNonNegInt(
        rawInputRelics !== undefined ? rawInputRelics : rawSummaryRelics,
        MAX_BASE_CAMP_COUNT,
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

  const chronicle = summarizeMetaChronicle(safeMetaForEval, content);
  const rawSelectedStarterIds =
    metaRecord !== null ? getOwnProp(metaRecord, 'selectedStarterIds') : undefined;

  return buildBaseCampView({
    content,
    meta: metaForView,
    selectedStarterIds: Array.isArray(rawSelectedStarterIds)
      ? (rawSelectedStarterIds as readonly string[])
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
        detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
        speciesId: 'seal_stele',
      },
      {
        id: 'relic_start_night_lantern',
        kind: 'starting_relic',
        title: '夜巡竹灯',
        detail: '开局遗物（普通·行夜）：探索视野 +1、撤退敌意增幅减半，入战初始敌意 +5。',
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
