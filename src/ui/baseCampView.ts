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

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  if (!Array.isArray(content?.species)) {
    return validSpeciesIds;
  }
  for (const sp of content.species) {
    if (
      sp != null &&
      typeof sp === 'object' &&
      typeof sp.id === 'string' &&
      sp.id.trim().length > 0 &&
      !isUnsafeKey(sp.id)
    ) {
      validSpeciesIds.add(sp.id);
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
  content: ContentPack,
  meta: BaseCampMetaInput,
  validSpeciesIds: ReadonlySet<string>,
): ResolvedBaseCampCodexMetrics {
  const discoveredSet = new Set<string>();
  const boundSet = new Set<string>();
  const safeMeta = isPlainObject(meta) ? meta : null;
  const codex = safeMeta !== null && isPlainObject(safeMeta.codex) ? safeMeta.codex : null;
  const rawEntries = codex !== null && isPlainObject(codex.entries) ? codex.entries : null;

  if (rawEntries !== null) {
    for (const key of Object.keys(rawEntries)) {
      if (isUnsafeKey(key) || !Object.prototype.hasOwnProperty.call(rawEntries, key)) {
        continue;
      }
      const entry = rawEntries[key];
      if (!isPlainObject(entry)) {
        continue;
      }
      const rawId = typeof entry.speciesId === 'string' && entry.speciesId.length > 0 ? entry.speciesId : key;
      if (!validSpeciesIds.has(rawId)) {
        continue;
      }
      const pacted = safeNonNegInt(entry.pactedCount as number | undefined, 0);
      const seen = safeNonNegInt(entry.seenCount as number | undefined, 0);
      if (pacted > 0) {
        boundSet.add(rawId);
        discoveredSet.add(rawId);
      } else if (seen > 0) {
        discoveredSet.add(rawId);
      }
    }
  }

  if (safeMeta !== null && Array.isArray(safeMeta.boundSpeciesIds)) {
    for (const rawId of safeMeta.boundSpeciesIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = rawId.trim();
      if (validSpeciesIds.has(id)) {
        boundSet.add(id);
        discoveredSet.add(id);
      }
    }
  }

  const rawMetaTotalSpecies = safeNonNegInt(codex?.totalSpeciesCount as number | undefined, 0);
  const codexTotalSpecies = Math.max(validSpeciesIds.size, rawMetaTotalSpecies);
  const rawMetaPactedCount = safeNonNegInt(codex?.pactedSpeciesCount as number | undefined, 0);
  const codexBoundCount = Math.min(
    codexTotalSpecies,
    Math.max(boundSet.size, rawMetaPactedCount),
  );

  // Project global bonus from CodexSnapshot bp; defensively recompute against expanded
  // catalog totalSpecies when a legacy save carries a stale smaller totalSpeciesCount
  // (e.g. legacy 48/48 save with 1000 bp booting directly into an 84-species Base Camp).
  const rawBp = codex?.globalBonusBp;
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
    const id = speciesId.trim();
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

  if (Array.isArray(content?.encounters)) {
    for (const enc of content.encounters) {
      if (enc == null || typeof enc !== 'object') {
        continue;
      }
      const isBoss = enc.tier === 'boss';
      record(enc.speciesId, enc.floorMin, enc.floorMax, isBoss);
      if (enc.partnerSpeciesId) {
        record(enc.partnerSpeciesId, enc.floorMin, enc.floorMax, false);
      }
      if (Array.isArray(enc.enemySlots)) {
        for (const slot of enc.enemySlots) {
          if (slot == null || typeof slot !== 'object') {
            continue;
          }
          record(slot.speciesId, enc.floorMin, enc.floorMax, isBoss && slot.row === 'front');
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
  const title = typeof species.title === 'string' ? species.title.trim() : '';
  const dotIdx = title.lastIndexOf('·');
  if (dotIdx >= 0) {
    const tail = title.slice(dotIdx + 1).trim();
    if (tail.length > 0) {
      return tail;
    }
  }
  const silhouette = typeof species.silhouetteId === 'string' ? species.silhouetteId.trim() : '';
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
  return species.preferredRow === 'front' ? '前排' : '后排';
}

function formatSpeciesHabitat(
  species: SpeciesDef,
  habitat: SpeciesHabitatMeta | undefined,
  isDefaultStarter: boolean,
): { readonly minFloor: number; readonly habitatLabel: string } {
  if (habitat !== undefined && habitat.floors.length > 0) {
    const range = `第 ${formatFloorRuns(habitat.floors)} 层`;
    const isBoss = habitat.hasBossEncounter || species.rarity === 'boss';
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
  if (
    rule !== undefined &&
    typeof rule.conditionLabel === 'string' &&
    rule.conditionLabel.trim().length > 0
  ) {
    let progressLabel: string | null = null;
    if (
      typeof rule.progressCurrent === 'number' &&
      typeof rule.progressTarget === 'number' &&
      Number.isFinite(rule.progressCurrent) &&
      Number.isFinite(rule.progressTarget) &&
      rule.progressTarget > 0
    ) {
      const tgt = Math.max(1, Math.floor(rule.progressTarget));
      const cur = Math.max(0, Math.min(tgt, Math.floor(rule.progressCurrent)));
      progressLabel = `${cur}/${tgt}`;
    }
    return {
      conditionLabel: rule.conditionLabel.trim(),
      progressLabel,
    };
  }

  if (minFloor > bestFloor) {
    const safeClanName =
      typeof species.clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, species.clan)
        ? CLAN_LABELS[species.clan as ClanId].name
        : '未知族系';
    const targetPhrase = discovered
      ? `并结契录谱「${species.name}」`
      : species.rarity === 'boss'
        ? `击败镇守并结契此${safeClanName}首领`
        : `遭遇并结契此${safeClanName}夜兽`;
    return {
      conditionLabel: `差：抵达第 ${minFloor} 层${targetPhrase}（最高第 ${bestFloor}/${minFloor} 层）`,
      progressLabel: `第 ${bestFloor}/${minFloor} 层`,
    };
  }

  if (discovered) {
    return {
      conditionLabel: `差：于${habitatLabel}再次交锋并成功结契「${species.name}」`,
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
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child);
    }
  }
  return value;
}

/**
 * Pure, deterministic Base Camp ViewModel projection.
 */
export function buildBaseCampView(input: BuildBaseCampViewInput): BaseCampView {
  const { content } = input;
  const meta: BaseCampMetaInput = isPlainObject(input.meta)
    ? input.meta
    : ({} as BaseCampMetaInput);
  const lastRun = input.lastRun ?? null;
  const maxPartySize = MAX_BASE_CAMP_PARTY_SIZE;

  const validSpeciesIds = buildValidSpeciesIdSet(content);

  const ruleBySpeciesId = new Map<string, BaseCampUnlockRuleDef>();
  if (Array.isArray(input.starterUnlockRules)) {
    for (const rule of input.starterUnlockRules) {
      if (!rule || typeof rule.speciesId !== 'string') {
        continue;
      }
      const id = rule.speciesId.trim();
      if (id.length > 0 && !isUnsafeKey(id) && validSpeciesIds.has(id) && !ruleBySpeciesId.has(id)) {
        ruleBySpeciesId.set(id, rule);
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
      addDefaultStarter(rule.speciesId.trim());
    }
  }
  if (defaultStarterList.length === 0 && Array.isArray(content?.species)) {
    for (const sp of content.species) {
      if (sp != null && typeof sp === 'object' && typeof sp.id === 'string') {
        addDefaultStarter(sp.id);
        if (defaultStarterList.length >= maxPartySize) {
          break;
        }
      }
    }
  }

  // Resolve unlocked starter set
  const unlockedSet = new Set<string>(defaultStarterList);
  const explicitUnlocked = input.unlockedStarterIds ?? meta.unlockedStarterIds;
  if (Array.isArray(explicitUnlocked)) {
    for (const rawId of explicitUnlocked) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = rawId.trim();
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
  if (Array.isArray(input.selectedStarterIds)) {
    for (const rawId of input.selectedStarterIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = rawId.trim();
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
    if (Array.isArray(lastRun.newlyBoundBeasts)) {
      for (const beast of lastRun.newlyBoundBeasts) {
        if (
          beast &&
          typeof beast.speciesId === 'string' &&
          unlockedSet.has(beast.speciesId) &&
          !defaultStarterSet.has(beast.speciesId)
        ) {
          unlockedJustNowSet.add(beast.speciesId);
        }
      }
    }
    if (Array.isArray(lastRun.unlockNotices)) {
      for (const notice of lastRun.unlockNotices) {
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
  }

  const habitatBySpecies = buildHabitatMap(content);
  const bestFloor = safeNonNegInt(meta.bestFloor, 0);
  const runsAttempted = safeNonNegInt(meta.runsAttempted, 0);
  const runsCompleted = safeNonNegInt(meta.runsCompleted, 0);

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
    input.restrictToStarterPool === true
      ? new Set<string>([...defaultStarterSet, ...ruleBySpeciesId.keys(), ...unlockedSet])
      : null;

  const speciesList = Array.isArray(content?.species) ? content.species : [];
  for (const species of speciesList) {
    if (
      species == null ||
      typeof species !== 'object' ||
      typeof species.id !== 'string' ||
      !validSpeciesIds.has(species.id)
    ) {
      continue;
    }
    if (starterPoolFilterSet !== null && !starterPoolFilterSet.has(species.id)) {
      continue;
    }
    const isDefault = defaultStarterSet.has(species.id);
    const isUnlocked = unlockedSet.has(species.id);
    const slotNumber = slotBySpeciesId.get(species.id) ?? null;
    const state: BaseCampStarterState =
      slotNumber !== null ? 'selected' : isUnlocked ? 'unlocked' : 'locked';
    const discovered = isUnlocked || discoveredSet.has(species.id);
    const unlockedJustNow = isUnlocked && unlockedJustNowSet.has(species.id);
    const rule = ruleBySpeciesId.get(species.id);
    const { minFloor, habitatLabel } = formatSpeciesHabitat(
      species,
      habitatBySpecies.get(species.id),
      isDefault,
    );

    let unlockConditionLabel: string;
    let unlockProgressLabel: string | null;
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
      unlockConditionLabel =
        (typeof rule?.conditionLabel === 'string' ? rule.conditionLabel.trim() : '') ||
        (isDefault ? '据点初随 · 默认可出战' : '已结契入谱 · 可编入阵容');
      unlockProgressLabel = null;
    }

    startersWithSortMeta.push({
      view: {
        speciesId: species.id,
        name: species.name,
        clan: species.clan,
        element: species.element,
        rarity: species.rarity,
        roleLabel: resolveRoleLabel(species),
        habitatLabel,
        minFloor,
        maxHp: Math.max(1, safeNonNegInt(species.baseStats?.maxHp, 1)),
        atk: Math.max(1, safeNonNegInt(species.baseStats?.atk, 1)),
        def: safeNonNegInt(species.baseStats?.def, 0),
        spd: Math.max(1, safeNonNegInt(species.baseStats?.spd, 1)),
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
    ...(input.startingRelicOptions !== undefined
      ? {
          startingRelicOptions: input.startingRelicOptions,
          selectedStartingRelicId: input.selectedStartingRelicId ?? null,
        }
      : {}),
    ...(input.difficultyOptions !== undefined
      ? {
          difficultyOptions: input.difficultyOptions,
          selectedDifficultyId: input.selectedDifficultyId ?? 'standard',
        }
      : {}),
    ...(input.chronicle !== undefined ? { chronicle: input.chronicle } : {}),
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
  const relicById = new Map(
    (Array.isArray(content?.relics) ? content.relics : [])
      .filter((r) => r != null && typeof r === 'object' && typeof r.id === 'string')
      .map((r) => [r.id, r] as const),
  );
  const unlockedRelicSet = new Set(unlockedRelicIds);
  const selectedRelicId =
    meta.selectedStartingRelicId && unlockedRelicSet.has(meta.selectedStartingRelicId)
      ? meta.selectedStartingRelicId
      : null;

  const startingRelicOptions: BaseCampRelicOptionView[] = [];
  const seenRelics = new Set<string>();
  for (const ev of evaluatedRules) {
    if (ev.rule.reward.kind !== 'starting_relic') {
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

  const diffDefs = resolvePackDifficulties(content);
  const unlockedDiffSet = new Set(unlockedDifficultyIds);
  const diffRuleById = new Map<string, EvaluatedUnlockRule>();
  for (const ev of evaluatedRules) {
    if (ev.rule.reward.kind === 'difficulty' && !diffRuleById.has(ev.rule.reward.difficultyId)) {
      diffRuleById.set(ev.rule.reward.difficultyId, ev);
    }
  }
  const selectedDifficultyId =
    meta.selectedDifficultyId && unlockedDiffSet.has(meta.selectedDifficultyId)
      ? meta.selectedDifficultyId
      : diffDefs[0]?.id ?? 'standard';

  const difficultyOptions: BaseCampDifficultyOptionView[] = diffDefs.map((diff) => {
    const ev = diffRuleById.get(diff.id);
    const unlocked = unlockedDiffSet.has(diff.id) || ev?.unlocked === true || diff.id === 'standard';
    return {
      id: diff.id,
      name: diff.name,
      description: diff.description,
      badgeLabel: diff.badgeLabel ?? null,
      unlocked,
      selected: unlocked && selectedDifficultyId === diff.id,
      conditionLabel: ev?.rule.conditionLabel ?? '默认已解锁',
      progressLabel: unlocked ? null : (ev?.progressLabel ?? null),
    };
  });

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
  const trimmed = typeof title === 'string' ? title.trim() : '';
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
  const { content } = input;
  const meta: MetaProgress = isPlainObject(input.meta)
    ? (input.meta as MetaProgress)
    : ({} as MetaProgress);
  const evaluation = evaluateMetaProgress(meta, content);
  const defaultStarters = resolveDefaultStarterSpeciesIds(content);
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

  for (const ev of evaluation.rules) {
    if (ev.rule.reward.kind !== 'starter_species') {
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

  let lastRun: BaseCampLastRunView | null = input.lastRunOverride ?? null;
  if (lastRun === null && isPlainObject(meta.lastRunSummary)) {
    const summary = meta.lastRunSummary;
    const validSpeciesIds = buildValidSpeciesIdSet(content);
    const codexMetrics = resolveBaseCampCodexMetrics(content, meta, validSpeciesIds);
    const speciesById = new Map<string, SpeciesDef>();
    if (Array.isArray(content?.species)) {
      for (const s of content.species) {
        if (s != null && typeof s === 'object' && typeof s.id === 'string') {
          speciesById.set(s.id, s);
        }
      }
    }
    const newlyBoundBeasts: NewlyBoundBeastView[] = [];
    const rawNewlyPacted = Array.isArray(summary.newlyPactedSpeciesIds)
      ? summary.newlyPactedSpeciesIds
      : [];
    for (const spId of rawNewlyPacted) {
      if (typeof spId !== 'string') {
        continue;
      }
      const sp = speciesById.get(spId);
      if (sp) {
        newlyBoundBeasts.push({
          speciesId: sp.id,
          name: sp.name,
          clan: sp.clan,
          element: sp.element,
        });
      }
    }
    const totalSpecies = Math.max(1, codexMetrics.codexTotalSpecies);
    const boundAfter = codexMetrics.codexBoundCount;
    const rawBefore =
      typeof input.previousCodexBoundCount === 'number' &&
      Number.isFinite(input.previousCodexBoundCount)
        ? safeNonNegInt(input.previousCodexBoundCount, 0)
        : typeof summary.codexBoundBefore === 'number' &&
            Number.isFinite(summary.codexBoundBefore)
          ? safeNonNegInt(summary.codexBoundBefore, 0)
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

    const rawUnlocks = Array.isArray(meta.lastRunUnlocks) ? meta.lastRunUnlocks : [];
    const unlockNotices: BaseCampUnlockNoticeView[] = [];
    for (const u of rawUnlocks) {
      if (!isPlainObject(u)) {
        continue;
      }
      const id = typeof u.id === 'string' ? u.id : '';
      const title = typeof u.title === 'string' ? u.title : '';
      const detail = typeof u.detail === 'string' ? u.detail : '';
      if (id.length === 0 && title.length === 0) {
        continue;
      }
      const speciesId = typeof u.speciesId === 'string' ? u.speciesId : undefined;
      unlockNotices.push({
        id,
        kind: u.kind === 'starter_species' ? 'starter' : 'milestone',
        title: formatUnlockNoticeTitle(u.kind, title),
        detail,
        ...(speciesId !== undefined ? { speciesId } : {}),
      });
    }

    lastRun = {
      outcome: summary.outcome === 'victory' ? 'victory' : 'defeat',
      floorReached: safeNonNegInt(summary.floorReached as number | undefined, 1),
      maxFloor: Math.max(1, safeNonNegInt(summary.maxFloors as number | undefined, 5)),
      battlesWon: safeNonNegInt(summary.battlesWon as number | undefined, 0),
      relicsCollected: safeNonNegInt(
        (input.relicsCollected ?? summary.relicsCollected) as number | undefined,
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

  const chronicle = summarizeMetaChronicle(meta, content);

  return buildBaseCampView({
    content,
    meta,
    selectedStarterIds: Array.isArray(meta.selectedStarterIds)
      ? meta.selectedStarterIds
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
