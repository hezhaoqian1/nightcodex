/**
 * Accessible Nocturnal Ink-Ash Base Camp Overlay (夜谱 · 归灯据点) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `BaseCampView` snapshots; zero game logic, zero RNG, zero sim mutation.
 * - Maintains purely visual roster filter state (availability tab & clan filter) and
 *   post-run harvest reveal / `"叮"` golden lacquer highlight animation state.
 * - Renders live hi-DPI procedural Canvas2D creatures (`drawCreature`) and 1-bit-legible
 *   clan/element emblems (`drawClanEmblem`, `drawElementEmblem`), explicitly releasing all
 *   backing stores on re-render, hide, and `destroy()`.
 */

import { drawCreature } from '../render/creatures';
import { drawClanEmblem, drawElementEmblem } from '../render/emblems';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type {
  BaseCampLastRunView,
  BaseCampStarterOptionView,
  BaseCampUnlockNoticeView,
  BaseCampView,
} from './baseCampView';
import type { NewlyBoundBeastView } from './viewModel';

export interface BaseCampOverlayHandlers {
  readonly onToggleStarter?: (speciesId: string) => void;
  readonly onSwapStarter?: (removeSpeciesId: string, addSpeciesId: string) => void;
  readonly onPromoteLead?: (speciesId: string) => void;
  readonly onResetDefaultSquad?: () => void;
  readonly onSelectStartingRelic?: (relicId: string | null) => void;
  readonly onSelectDifficulty?: (difficultyId: string) => void;
  readonly onStartRun?: (selectedStarterIds: readonly string[]) => void;
  readonly onOpenCodex?: () => void;
  readonly onOpenChronicle?: () => void;
  readonly onCardReveal?: (index: number, speciesId: string) => void;
  readonly onUnlockHighlight?: (unlockCount: number) => void;
}

export interface BaseCampUpdateOptions {
  readonly isPreview?: boolean;
  readonly reducedMotion?: boolean;
}

export interface BaseCampOverlayController {
  update(view: BaseCampView | null, options?: BaseCampUpdateOptions): void;
  isOpen(): boolean;
  destroy(): void;
}

type AvailabilityFilter = 'all' | 'unlocked' | 'locked';
type ClanFilter = 'all' | ClanId;
interface SafeDifficultyMasteryItem {
  readonly difficulty: string;
  readonly cleared: boolean;
  readonly runs: number;
  readonly victories: number;
  readonly winRateBp: number;
  readonly bestStreak: number;
  readonly bestFloor: number;
  readonly fastestVictoryTurns: number | null;
}

const HARVEST_CARD_STAGGER_MS = 260;
const HARVEST_LEGACY_STAGGER_MAX_CARDS = 6;
const MAX_HARVEST_FLIP_BUDGET_MS = 1600;
const MAX_HARVEST_SCHEDULE_CARDS = 1024;
const MAX_HARVEST_RENDER_CARDS = 48;
const MAX_HARVEST_UNLOCK_PILLS = 24;
const HARVEST_PORTRAIT_BATCH_SIZE = 12;
const MAX_HARVEST_TIMER_BUCKETS = 32;
const UNLOCK_DING_POST_FLIP_MS = 220;
const UNLOCK_DETAIL_MAX_CHARS = 18;
const MAX_BASE_CAMP_PARTY_SLOTS = 3;
const STARTING_RELIC_GUIDE_NAME_MAX_CHARS = 12;
const UNSAFE_RELIC_GUIDE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'undefined',
  'null',
  'nan',
]);
const UNSAFE_RELIC_GUIDE_NAME_RE =
  /(?:__proto__|constructor|prototype|\b(?:toString|valueOf|hasOwnProperty|undefined|NaN|null)\b)/i;

const MAX_STARTING_RELIC_SCAN = 64;
const MAX_DIFFICULTY_SCAN = 32;
const MAX_BASE_CAMP_STARTERS_SCAN = 256;
const MAX_BASE_CAMP_SELECTED_STARTERS_SCAN = 16;
const MAX_BASE_CAMP_HARVEST_BEASTS_SCAN = 2048;
const MAX_BASE_CAMP_UNLOCK_NOTICES_SCAN = 2048;
const MAX_DIFFICULTY_MASTERY_COUNT = 999_999;
const MAX_DIFFICULTY_MASTERY_WIN_RATE_BP = 10_000;
const MAX_DIFFICULTY_MASTERY_FLOOR = 99;
const MAX_DIFFICULTY_MASTERY_TURNS = 999_999;
const MAX_BASE_CAMP_SAFE_INT = 999_999;
const MAX_BASE_CAMP_BONUS_PCT = 9999;

interface UnequippedStartingRelicState {
  readonly hasUnlockedUnequipped: boolean;
  readonly firstUnlockedName: string | null;
  readonly unlockedCount: number;
}

const NO_UNEQUIPPED_STARTING_RELIC: UnequippedStartingRelicState = {
  hasUnlockedUnequipped: false,
  firstUnlockedName: null,
  unlockedCount: 0,
};

export interface BaseCampHarvestSchedule {
  readonly cardDelaysMs: readonly number[];
  readonly totalFlipMs: number;
  readonly unlockDingDelayMs: number;
}

/**
 * Pure deterministic reveal cadence for post-run Base Camp harvest cards & unlock ding.
 *
 * - `cardCount <= 0`: empty delays, `totalFlipMs = 0`, `unlockDingDelayMs = 220`.
 * - `1 <= cardCount <= 6`: preserves exact 260ms legacy stagger (`<= 1560ms` flip, `<= 1780ms` ding).
 * - `cardCount > 6`: compresses up to `MAX_HARVEST_SCHEDULE_CARDS` (1024) flips proportionally into
 *   `MAX_HARVEST_FLIP_BUDGET_MS` (1600ms) so large or adversarial harvests never OOM and always
 *   finish cards + unlock ding within 1820ms.
 */
export function computeBaseCampHarvestSchedule(cardCount: number): BaseCampHarvestSchedule {
  const safeCount =
    Number.isFinite(cardCount) && cardCount > 0
      ? Math.min(MAX_HARVEST_SCHEDULE_CARDS, Math.floor(cardCount))
      : 0;
  if (safeCount <= 0) {
    return {
      cardDelaysMs: [],
      totalFlipMs: 0,
      unlockDingDelayMs: UNLOCK_DING_POST_FLIP_MS,
    };
  }
  if (safeCount <= HARVEST_LEGACY_STAGGER_MAX_CARDS) {
    const cardDelaysMs: number[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      cardDelaysMs.push((i + 1) * HARVEST_CARD_STAGGER_MS);
    }
    const totalFlipMs = safeCount * HARVEST_CARD_STAGGER_MS;
    return {
      cardDelaysMs,
      totalFlipMs,
      unlockDingDelayMs: totalFlipMs + UNLOCK_DING_POST_FLIP_MS,
    };
  }
  const cardDelaysMs: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    cardDelaysMs.push(Math.max(1, Math.round(((i + 1) * MAX_HARVEST_FLIP_BUDGET_MS) / safeCount)));
  }
  return {
    cardDelaysMs,
    totalFlipMs: MAX_HARVEST_FLIP_BUDGET_MS,
    unlockDingDelayMs: MAX_HARVEST_FLIP_BUDGET_MS + UNLOCK_DING_POST_FLIP_MS,
  };
}

/**
 * Resolves the canonical ordered list of visible squad starter IDs for a `BaseCampView`:
 * deduplicated, filtered to unlocked species present in live `starters`, and capped to `maxPartySize`.
 */
export function resolveVisibleSelectedStarterIds(
  view: unknown,
  starters?: readonly BaseCampStarterOptionView[],
): string[] {
  if (!isRecord(view)) {
    return [];
  }
  const liveStarters: readonly unknown[] =
    starters === undefined ? safeStarters(view) : Array.isArray(starters) ? starters : [];
  if (liveStarters.length === 0) {
    return [];
  }
  const liveIds = new Set<string>();
  const starterScanLimit = Math.min(liveStarters.length, MAX_BASE_CAMP_STARTERS_SCAN);
  for (let i = 0; i < starterScanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(liveStarters, i)) {
      continue;
    }
    const s: unknown = liveStarters[i];
    if (
      isRecord(s) &&
      Object.prototype.hasOwnProperty.call(s, 'speciesId') &&
      typeof s.speciesId === 'string' &&
      s.speciesId.length > 0 &&
      readOwnStarterState(s) !== 'locked'
    ) {
      liveIds.add(s.speciesId);
    }
  }
  if (liveIds.size === 0) {
    return [];
  }
  const maxParty = resolveMaxPartySize(view);
  const rawSelectedIds = safeSelectedStarterIds(view);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawSelectedIds.length; i += 1) {
    const id = rawSelectedIds[i]!;
    if (liveIds.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= maxParty) {
        break;
      }
    }
  }
  return out;
}

function isUnsafeRelicGuideToken(value: string): boolean {
  return UNSAFE_RELIC_GUIDE_KEYS.has(value.toLowerCase());
}

function sanitizeStartingRelicGuideName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    cleaned.length === 0 ||
    isUnsafeRelicGuideToken(cleaned) ||
    UNSAFE_RELIC_GUIDE_NAME_RE.test(cleaned)
  ) {
    return null;
  }
  if (cleaned.length <= STARTING_RELIC_GUIDE_NAME_MAX_CHARS) {
    return cleaned;
  }
  const truncated = cleaned.slice(0, STARTING_RELIC_GUIDE_NAME_MAX_CHARS - 1).trimEnd();
  if (
    truncated.length === 0 ||
    isUnsafeRelicGuideToken(truncated) ||
    UNSAFE_RELIC_GUIDE_NAME_RE.test(truncated)
  ) {
    return null;
  }
  return `${truncated}…`;
}

function sanitizeSafeOwnStringValue(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function readOwnSafeString(
  record: Record<string, unknown>,
  key: string,
  fallback = '',
): string {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    return fallback;
  }
  const value = record[key];
  return typeof value === 'string' ? sanitizeSafeOwnStringValue(value) : fallback;
}

function readOwnSafeNullableString(
  record: Record<string, unknown>,
  key: string,
): string | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    return null;
  }
  const value = record[key];
  return typeof value === 'string' ? sanitizeSafeOwnStringValue(value) : null;
}

function safeBoundedInt(
  value: unknown,
  min = 0,
  max = MAX_DIFFICULTY_MASTERY_COUNT,
  fallback = min,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded <= min) {
    return min;
  }
  if (rounded >= max) {
    return max;
  }
  return rounded === 0 ? 0 : rounded;
}

function collectSafeDifficultyMasteryMap(
  viewRecord: Record<string, unknown>,
): Map<string, SafeDifficultyMasteryItem> {
  const map = new Map<string, SafeDifficultyMasteryItem>();
  if (!Object.prototype.hasOwnProperty.call(viewRecord, 'chronicle')) {
    return map;
  }
  const rawChronicle = viewRecord.chronicle;
  if (
    !isRecord(rawChronicle) ||
    !Object.prototype.hasOwnProperty.call(rawChronicle, 'difficulties')
  ) {
    return map;
  }
  const rawDifficulties = rawChronicle.difficulties;
  if (!Array.isArray(rawDifficulties) || rawDifficulties.length === 0) {
    return map;
  }
  const scanLimit = Math.min(rawDifficulties.length, MAX_DIFFICULTY_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawDifficulties, i)) {
      continue;
    }
    const raw = rawDifficulties[i];
    if (!isRecord(raw)) {
      continue;
    }
    const difficulty = readOwnSafeString(raw, 'difficulty').trim();
    if (difficulty.length === 0 || isUnsafeRelicGuideToken(difficulty)) {
      continue;
    }
    const cleared =
      Object.prototype.hasOwnProperty.call(raw, 'cleared') && raw.cleared === true;
    const runs = safeBoundedInt(
      Object.prototype.hasOwnProperty.call(raw, 'runs') ? raw.runs : undefined,
      0,
      MAX_DIFFICULTY_MASTERY_COUNT,
    );
    const victories = safeBoundedInt(
      Object.prototype.hasOwnProperty.call(raw, 'victories') ? raw.victories : undefined,
      0,
      MAX_DIFFICULTY_MASTERY_COUNT,
    );
    const winRateBp = safeBoundedInt(
      Object.prototype.hasOwnProperty.call(raw, 'winRateBp') ? raw.winRateBp : undefined,
      0,
      MAX_DIFFICULTY_MASTERY_WIN_RATE_BP,
    );
    const bestStreak = safeBoundedInt(
      Object.prototype.hasOwnProperty.call(raw, 'bestStreak') ? raw.bestStreak : undefined,
      0,
      MAX_DIFFICULTY_MASTERY_COUNT,
    );
    const bestFloor = safeBoundedInt(
      Object.prototype.hasOwnProperty.call(raw, 'bestFloor') ? raw.bestFloor : undefined,
      1,
      MAX_DIFFICULTY_MASTERY_FLOOR,
      1,
    );
    const rawFastest = Object.prototype.hasOwnProperty.call(raw, 'fastestVictoryTurns')
      ? raw.fastestVictoryTurns
      : undefined;
    const fastestVictoryTurns =
      typeof rawFastest === 'number' && Number.isFinite(rawFastest) && rawFastest >= 0
        ? safeBoundedInt(rawFastest, 0, MAX_DIFFICULTY_MASTERY_TURNS)
        : null;
    map.set(difficulty, {
      difficulty,
      cleared,
      runs,
      victories,
      winRateBp,
      bestStreak,
      bestFloor,
      fastestVictoryTurns,
    });
  }
  return map;
}

function collectSafeStartingRelicOptions(
  rawOptions: unknown,
): readonly NonNullable<BaseCampView['startingRelicOptions']>[number][] {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    return [];
  }
  const out: NonNullable<BaseCampView['startingRelicOptions']>[number][] = [];
  const seenIds = new Set<string>();
  const scanLimit = Math.min(rawOptions.length, MAX_STARTING_RELIC_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawOptions, i)) {
      continue;
    }
    const raw = rawOptions[i];
    if (!isRecord(raw)) {
      continue;
    }
    const id = readOwnSafeString(raw, 'id').trim();
    if (id.length === 0 || isUnsafeRelicGuideToken(id) || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    const unlocked =
      Object.prototype.hasOwnProperty.call(raw, 'unlocked') && raw.unlocked === true;
    const selected =
      unlocked &&
      Object.prototype.hasOwnProperty.call(raw, 'selected') &&
      raw.selected === true;
    const rawName = readOwnSafeString(raw, 'name').trim();
    const name = rawName.length > 0 ? rawName : '古遗物';
    const upside = readOwnSafeString(raw, 'upside');
    const downside = readOwnSafeString(raw, 'downside');
    const conditionLabel = readOwnSafeString(raw, 'conditionLabel');
    const rawProgressLabel = readOwnSafeNullableString(raw, 'progressLabel');
    const trimmedProgressLabel = rawProgressLabel !== null ? rawProgressLabel.trim() : '';
    const progressLabel = trimmedProgressLabel.length > 0 ? trimmedProgressLabel : null;
    out.push({
      id,
      name,
      upside,
      downside,
      unlocked,
      selected,
      conditionLabel,
      progressLabel,
    });
  }
  return out;
}

function collectSafeDifficultyOptions(
  rawOptions: unknown,
): readonly NonNullable<BaseCampView['difficultyOptions']>[number][] {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    return [];
  }
  const out: NonNullable<BaseCampView['difficultyOptions']>[number][] = [];
  const seenIds = new Set<string>();
  const scanLimit = Math.min(rawOptions.length, MAX_DIFFICULTY_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawOptions, i)) {
      continue;
    }
    const raw = rawOptions[i];
    if (!isRecord(raw)) {
      continue;
    }
    const id = readOwnSafeString(raw, 'id').trim();
    if (id.length === 0 || isUnsafeRelicGuideToken(id) || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    const unlocked =
      Object.prototype.hasOwnProperty.call(raw, 'unlocked') && raw.unlocked === true;
    const selected =
      unlocked &&
      Object.prototype.hasOwnProperty.call(raw, 'selected') &&
      raw.selected === true;
    const rawName = readOwnSafeString(raw, 'name').trim();
    const name = rawName.length > 0 ? rawName : '夜行难度';
    const description = readOwnSafeString(raw, 'description');
    const rawBadgeLabel = readOwnSafeNullableString(raw, 'badgeLabel');
    const trimmedBadgeLabel = rawBadgeLabel !== null ? rawBadgeLabel.trim() : '';
    const badgeLabel = trimmedBadgeLabel.length > 0 ? trimmedBadgeLabel : null;
    const conditionLabel = readOwnSafeString(raw, 'conditionLabel');
    const rawProgressLabel = readOwnSafeNullableString(raw, 'progressLabel');
    const trimmedProgressLabel = rawProgressLabel !== null ? rawProgressLabel.trim() : '';
    const progressLabel = trimmedProgressLabel.length > 0 ? trimmedProgressLabel : null;
    out.push({
      id,
      name,
      description,
      badgeLabel,
      unlocked,
      selected,
      conditionLabel,
      progressLabel,
    });
  }
  return out;
}

function resolveUnequippedStartingRelic(view: BaseCampView): UnequippedStartingRelicState {
  const viewRecord = view as unknown as Record<string, unknown>;
  const rawOptions = Object.prototype.hasOwnProperty.call(viewRecord, 'startingRelicOptions')
    ? viewRecord.startingRelicOptions
    : undefined;
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    return NO_UNEQUIPPED_STARTING_RELIC;
  }
  const trimmedSelected = readOwnSafeString(viewRecord, 'selectedStartingRelicId').trim();
  const selectedId =
    trimmedSelected.length > 0 && !isUnsafeRelicGuideToken(trimmedSelected)
      ? trimmedSelected
      : null;

  let firstUnlockedId: string | null = null;
  let firstUnlockedName: string | null = null;
  let unlockedCount = 0;

  const scanLimit = Math.min(rawOptions.length, MAX_STARTING_RELIC_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawOptions, i)) {
      continue;
    }
    const raw = rawOptions[i];
    if (!isRecord(raw)) {
      continue;
    }
    const id = readOwnSafeString(raw, 'id').trim();
    if (id.length === 0 || isUnsafeRelicGuideToken(id)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(raw, 'unlocked') || raw.unlocked !== true) {
      continue;
    }
    const isSelected =
      (Object.prototype.hasOwnProperty.call(raw, 'selected') && raw.selected === true) ||
      (selectedId !== null && selectedId === id);
    if (isSelected) {
      return NO_UNEQUIPPED_STARTING_RELIC;
    }
    if (firstUnlockedId === null) {
      firstUnlockedId = id;
      unlockedCount = 1;
    } else if (id !== firstUnlockedId) {
      unlockedCount = 2;
    }
    if (firstUnlockedName === null && Object.prototype.hasOwnProperty.call(raw, 'name')) {
      firstUnlockedName = sanitizeStartingRelicGuideName(raw.name);
    }
  }

  if (unlockedCount === 0) {
    return NO_UNEQUIPPED_STARTING_RELIC;
  }
  return {
    hasUnlockedUnequipped: true,
    firstUnlockedName,
    unlockedCount,
  };
}

function resolveBaseCampOnboardingGuideWithData(
  view: BaseCampView,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
  canSelectStartingRelic = true,
): string | null {
  const runsAttempted = readOwnSafeInt(view, 'runsAttempted', 0);
  if (runsAttempted > 2) {
    return null;
  }
  const hasJustUnlockedStarter = starters.some(
    (s) =>
      readOwnBool(s, 'unlockedJustNow') &&
      readOwnStarterState(s) !== 'locked' &&
      !visibleSelectedIds.includes(s.speciesId),
  );
  if (hasJustUnlockedStarter) {
    return '✦ 新首发已解锁：点击右侧带「✦ 新解锁」标记的夜兽即可换入左侧 [1][2][3] 出征阵容，点「设为主战」定为开场主战。';
  }
  if (runsAttempted >= 1) {
    if (canSelectStartingRelic) {
      const unequippedRelic = resolveUnequippedStartingRelic(view);
      if (unequippedRelic.hasUnlockedUnequipped) {
        if (unequippedRelic.firstUnlockedName !== null) {
          if (unequippedRelic.unlockedCount > 1) {
            return `✦ 起始遗物已就绪：左侧整备栏可选携「${unequippedRelic.firstUnlockedName}」等开局（悬停查增益与代价，亦可轻装），定好按 [Enter] 出征。`;
          }
          return `✦ 起始遗物已就绪：左侧整备栏可选携「${unequippedRelic.firstUnlockedName}」开局（悬停查增益与代价，亦可轻装），定好按 [Enter] 出征。`;
        }
        return '✦ 起始遗物已就绪：左侧整备栏可选携已解锁起始遗物开局（悬停查增益与代价，亦可轻装），定好按 [Enter] 出征。';
      }
    }
    const returnLead = runsAttempted === 1 ? '初归灯台' : '再归灯台';
    const mossIdx = visibleSelectedIds.indexOf('corrode_moss');
    const pactGuide =
      mossIdx === 0
        ? '下局由 [1] 苔蚀兽直接叠虚弱再按 [P] 结契'
        : mossIdx > 0
          ? `下局切 [${mossIdx + 1}] 苔蚀兽叠虚弱再按 [P] 结契`
          : '下局先叠虚弱再按 [P] 结契';
    const codexBoundCount = readOwnSafeInt(view, 'codexBoundCount', 0);
    const safeLastRun = readOwnLastRun(view);
    const hasZeroNewlyBound =
      safeLastRun !== null &&
      Object.prototype.hasOwnProperty.call(safeLastRun, 'newlyBoundBeasts') &&
      Array.isArray(safeLastRun.newlyBoundBeasts) &&
      safeHarvestBeasts(safeLastRun).length === 0;
    if (hasZeroNewlyBound) {
      if (codexBoundCount > 0) {
        return `${returnLead}：兽谱收录与共鸣已永久保留。右侧可查各夜兽解锁条件——${pactGuide}，即可持续壮大编队！`;
      }
      return `${returnLead}：本局尚未结契新夜兽。右侧可查各夜兽解锁条件——${pactGuide}，即可点亮兽谱共鸣并壮大编队！`;
    }
    if (codexBoundCount > 0) {
      return '兽谱共鸣已永久生效（下局全员受益）！右侧可查看新夜兽解锁进度或点击换阵，整备就绪后按 [Enter] 再潜第 1 层。';
    }
    return `${returnLead}：当前兽谱尚未收录夜兽。右侧可查各夜兽解锁条件——${pactGuide}，即可开启兽谱共鸣并壮大编队！`;
  }
  return '出征前可调整 [1][2][3] 首发阵容（[1] 号位为开场主战）；整备完毕按 [Enter] 提灯进入第 1 层。';
}

/**
 * Resolves compact first-return / early-run Base Camp contextual guidance copy (M3-2).
 * Returns `null` for veterans (`runsAttempted > 2`) or malformed inputs so experienced players see zero extra chrome.
 */
export function resolveBaseCampOnboardingGuide(view: BaseCampView): string | null {
  if (!isRecord(view)) {
    return null;
  }
  const starters = safeStarters(view);
  const visibleSelectedIds = resolveVisibleSelectedStarterIds(view, starters);
  return resolveBaseCampOnboardingGuideWithData(view, starters, visibleSelectedIds);
}

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';

const SQUAD_PORTRAIT_CSS_SIZE = 44;
const ROSTER_PORTRAIT_CSS_SIZE = 48;
const HARVEST_PORTRAIT_CSS_SIZE = 36;
const MINI_EMBLEM_CSS_SIZE = 14;

const CLAN_FILTER_OPTIONS: readonly {
  readonly value: ClanFilter;
  readonly label: string;
  readonly title: string;
}[] = [
  {
    value: 'all',
    label: '全部族系',
    title: '不限族系，显示蚀渊、刻印、幽鸣、残薪全部四族首发候选夜兽',
  },
  {
    value: 'corrode',
    label: '蚀渊',
    title: '仅显示蚀渊族夜兽：叠「腐蚀」持续削减防御并回合末损血，可引爆蚀层转虚弱或重创，擅长消耗破甲',
  },
  {
    value: 'seal',
    label: '刻印',
    title: '仅显示刻印族夜兽：叠「印记」满 3 层起降速（至多 -4）并兼顾厚盾与封能，可裂印穿盾或化盾反制',
  },
  {
    value: 'echo',
    label: '幽鸣',
    title: '仅显示幽鸣族夜兽：高机动抢先手并蓄积「回声」于回合末或换阵追加余响，擅长越排袭扰与群爆控场',
  },
  {
    value: 'ember',
    label: '残薪',
    title: '仅显示残薪族夜兽：借已损气血与「薪火」叠层累加增伤，以燃血强攻或燃尽薪火打出高额爆发',
  },
];

const AVAILABILITY_FILTER_VALUES: readonly AvailabilityFilter[] = ['all', 'unlocked', 'locked'];

const AVAILABILITY_FILTER_TITLES: Readonly<Record<AvailabilityFilter, string>> = {
  all: '显示全部首发候选夜兽（含已解锁与未解锁条目）',
  unlocked: '仅显示已解锁且可直接加入出征阵容的夜兽',
  locked: '仅显示尚未解锁的夜兽及对应解锁条件与具体进度',
};

const CODEX_BTN_TOOLTIP =
  '按 [C] 翻阅夜谱兽谱：查看已入谱夜兽、缺口栖息层与结契条件，及永久共鸣加成（生命/攻击/防御至多 +10%）';
const CODEX_BTN_ARIA_LABEL =
  '翻阅兽谱：按 [C] 翻阅夜谱兽谱，查看已入谱夜兽、缺口栖息层与结契条件，及永久共鸣加成（生命/攻击/防御至多 +10%）';
const FIRST_GUIDE_DISMISS_TOOLTIP = '收起本条初归灯台指引，不影响据点整备与出征';
const SQUAD_MEMBER_NAME_MAX_CHARS = 24;

function safeSetAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeGetAttr(el: HTMLElement, name: string): string | null {
  return typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
}

function resolveCleanSquadMemberName(member: BaseCampStarterOptionView): string {
  const rawName = readOwnSafeStr(member, 'name', '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    rawName.length > 0 &&
    !isUnsafeRelicGuideToken(rawName) &&
    !UNSAFE_RELIC_GUIDE_NAME_RE.test(rawName)
  ) {
    return rawName.length <= SQUAD_MEMBER_NAME_MAX_CHARS
      ? rawName
      : `${rawName.slice(0, SQUAD_MEMBER_NAME_MAX_CHARS - 1).trimEnd()}…`;
  }
  const rawId = readOwnSafeStr(member, 'speciesId', '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    rawId.length > 0 &&
    !isUnsafeRelicGuideToken(rawId) &&
    !UNSAFE_RELIC_GUIDE_NAME_RE.test(rawId)
  ) {
    return rawId.length <= SQUAD_MEMBER_NAME_MAX_CHARS
      ? rawId
      : `${rawId.slice(0, SQUAD_MEMBER_NAME_MAX_CHARS - 1).trimEnd()}…`;
  }
  return '该夜兽';
}

function formatStartBtnTooltip(
  selectedCount: number,
  maxParty: number,
  isPreview: boolean,
  hasStartHandler: boolean,
): string {
  if (isPreview) {
    return '预览模式仅供展示，切换正式存档后可按 [Enter] 提灯出征。';
  }
  const safeMaxParty = Math.max(
    1,
    Math.min(
      MAX_BASE_CAMP_PARTY_SLOTS,
      Math.round(Number.isFinite(maxParty) ? maxParty : MAX_BASE_CAMP_PARTY_SLOTS),
    ),
  );
  const safeCount = Math.max(
    0,
    Math.min(safeMaxParty, Math.round(Number.isFinite(selectedCount) ? selectedCount : 0)),
  );
  if (safeCount === 0) {
    return '请先在右侧名录中点选至少 1 只已解锁夜兽编入出征阵容，方可提灯出征。';
  }
  if (!hasStartHandler) {
    return '当前未接入出征入口，暂不可提灯出征。';
  }
  return `按 [Enter] 携当前 ${safeCount}/${safeMaxParty} 只首发夜兽、已选难度/开局遗物与永久兽谱共鸣踏入第 1 层。`;
}

function formatResetBtnTooltip(isPreview: boolean, hasResetHandler: boolean): string {
  if (isPreview) {
    return '预览模式不可恢复默认阵容，切换正式存档后可重置出征阵容。';
  }
  if (!hasResetHandler) {
    return '当前未接入恢复默认阵容功能。';
  }
  return '一键恢复默认首发阵容，不丢失已解锁夜兽与永久兽谱进度。';
}

function formatPromoteBtnTooltip(
  memberName: string,
  isPreview: boolean,
  hasPromoteHandler: boolean,
): string {
  if (isPreview) {
    return '预览模式不可调整主战领队。';
  }
  if (!hasPromoteHandler) {
    return '当前未接入主战切换功能。';
  }
  return `将「${memberName}」设为 1 号主战领队，每场战斗开局率先出阵（战斗中可按 [1]/[2]/[3] 切换）`;
}

function formatRemoveBtnTooltip(
  memberName: string,
  isSoleMember: boolean,
  isPreview: boolean,
  hasToggleHandler: boolean,
): string {
  if (isSoleMember) {
    return '至少保留 1 只夜兽出征';
  }
  if (isPreview) {
    return '预览模式不可调整出征阵容。';
  }
  if (!hasToggleHandler) {
    return '当前未接入阵容调整功能。';
  }
  return `将「${memberName}」移出本次出征阵容（仍永久保留在右侧名录中，可随时重新点选入队）`;
}

const SLOT_ROLE_LABELS: readonly string[] = [
  '[1] 主战领队',
  '[2] 后排替补',
  '[3] 后排替补',
];

const CARD_SLOT_BADGES: Readonly<Record<1 | 2 | 3, string>> = {
  1: '[1] 主战',
  2: '[2] 后排',
  3: '[3] 后排',
};

let nextBaseCampTitleId = 1;

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function addClass(el: HTMLElement, token: string): void {
  if (!token) return;
  if (el.classList && typeof el.classList.add === 'function') {
    if (typeof el.classList.contains === 'function' && el.classList.contains(token)) {
      return;
    }
    el.classList.add(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter(Boolean);
  if (!tokens.includes(token)) {
    tokens.push(token);
    el.className = tokens.join(' ');
  }
}

function removeClass(el: HTMLElement, token: string): void {
  if (!token) return;
  if (el.classList && typeof el.classList.remove === 'function') {
    if (typeof el.classList.contains === 'function' && !el.classList.contains(token)) {
      return;
    }
    el.classList.remove(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter(Boolean);
  if (tokens.includes(token)) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function hasClass(el: HTMLElement, token: string): boolean {
  if (!token) return false;
  if (el.classList && typeof el.classList.contains === 'function') {
    return el.classList.contains(token);
  }
  if (typeof el.className !== 'string') {
    return false;
  }
  return el.className.split(/\s+/).includes(token);
}

function toggleClass(el: HTMLElement, token: string, force: boolean): void {
  if (force) {
    addClass(el, token);
  } else {
    removeClass(el, token);
  }
}

function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  while (el.children.length > 0) {
    const prevLen = el.children.length;
    const child = el.children[prevLen - 1];
    if (!child) break;
    if (typeof child.remove === 'function') {
      child.remove();
    } else if (typeof el.removeChild === 'function') {
      el.removeChild(child);
    } else {
      break;
    }
    if (el.children.length >= prevLen) break;
  }
}

function detachNode(node: Element): void {
  if (typeof node.remove === 'function') {
    node.remove();
  } else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
    node.parentNode.removeChild(node);
  }
}

function moveNodeToParent(parent: HTMLElement, child: HTMLElement): void {
  if (child.parentNode !== null && child.parentNode !== parent) {
    detachNode(child);
  } else if (child.parentNode === parent) {
    detachNode(child);
  }
  parent.appendChild(child);
}

function reconcileChildren(parent: HTMLElement, desired: readonly HTMLElement[]): void {
  const current = parent.children;
  if (current.length === desired.length) {
    let exactMatch = true;
    for (let i = 0; i < desired.length; i += 1) {
      if (current[i] !== desired[i]) {
        exactMatch = false;
        break;
      }
    }
    if (exactMatch) {
      return;
    }
  }

  const desiredSet = new Set<Element>(desired);
  for (let i = parent.children.length - 1; i >= 0; i -= 1) {
    const child = parent.children[i];
    if (child && !desiredSet.has(child)) {
      detachNode(child);
    }
  }

  let prefixLen = 0;
  while (
    prefixLen < desired.length &&
    prefixLen < parent.children.length &&
    parent.children[prefixLen] === desired[prefixLen]
  ) {
    prefixLen += 1;
  }
  if (prefixLen === desired.length && parent.children.length === desired.length) {
    return;
  }

  for (let i = prefixLen; i < desired.length; i += 1) {
    const node = desired[i]!;
    if (node.parentNode === parent) {
      detachNode(node);
    }
    parent.appendChild(node);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function safeInt(
  value: unknown,
  min = 0,
  fallback = min,
  max = MAX_BASE_CAMP_SAFE_INT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded <= min) {
    return min;
  }
  if (rounded >= max) {
    return max;
  }
  return rounded === 0 ? 0 : rounded;
}

function readOwnProp(record: unknown, key: string): unknown {
  if (!isRecord(record) || !Object.prototype.hasOwnProperty.call(record, key)) {
    return undefined;
  }
  return record[key];
}

function readOwnSafeInt(
  record: unknown,
  key: string,
  min = 0,
  fallback = min,
  max = MAX_BASE_CAMP_SAFE_INT,
): number {
  return safeInt(readOwnProp(record, key), min, fallback, max);
}

function readOwnBool(record: unknown, key: string): boolean {
  return readOwnProp(record, key) === true;
}

function readOwnSafeStr(record: unknown, key: string, fallback = ''): string {
  if (!isRecord(record)) {
    return fallback;
  }
  return readOwnSafeString(record, key, fallback);
}

function resolveMaxPartySize(view: { readonly maxPartySize?: unknown }): number {
  return Math.min(
    MAX_BASE_CAMP_PARTY_SLOTS,
    readOwnSafeInt(view, 'maxPartySize', 1, MAX_BASE_CAMP_PARTY_SLOTS),
  );
}

function readOwnStarterState(starter: unknown): 'selected' | 'unlocked' | 'locked' {
  if (!isRecord(starter) || !Object.prototype.hasOwnProperty.call(starter, 'state')) {
    return 'locked';
  }
  const raw = starter.state;
  return raw === 'selected' || raw === 'unlocked' || raw === 'locked' ? raw : 'locked';
}

function buildStarterLookupMap(
  starters: readonly BaseCampStarterOptionView[],
): Map<string, BaseCampStarterOptionView> {
  const map = new Map<string, BaseCampStarterOptionView>();
  for (let i = 0; i < starters.length; i += 1) {
    const s = starters[i]!;
    const existing = map.get(s.speciesId);
    if (
      existing !== undefined &&
      (readOwnStarterState(existing) !== 'locked' || readOwnStarterState(s) === 'locked')
    ) {
      continue;
    }
    map.set(s.speciesId, s);
  }
  return map;
}

function clampPct(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function formatBonusPct(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return '0';
  }
  const capped = Math.min(value, MAX_BASE_CAMP_BONUS_PCT);
  const rounded = Math.round(capped * 10) / 10;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace(/\.0$/, '');
}

function normalizeLastRun(lastRun: unknown): BaseCampLastRunView | null {
  return isRecord(lastRun) ? (lastRun as unknown as BaseCampLastRunView) : null;
}

function readOwnLastRun(view: unknown): BaseCampLastRunView | null {
  if (!isRecord(view) || !Object.prototype.hasOwnProperty.call(view, 'lastRun')) {
    return null;
  }
  return normalizeLastRun(view.lastRun);
}

interface SafeStartersResult {
  readonly starters: BaseCampStarterOptionView[];
  readonly hadDuplicates: boolean;
}

interface EffectiveStarterCounts {
  readonly unlockedCount: number;
  readonly lockedCount: number;
}

function resolveSafeStarters(view: unknown): SafeStartersResult {
  if (!isRecord(view) || !Object.prototype.hasOwnProperty.call(view, 'starters')) {
    return { starters: [], hadDuplicates: false };
  }
  const rawStarters = view.starters;
  if (!Array.isArray(rawStarters) || rawStarters.length === 0) {
    return { starters: [], hadDuplicates: false };
  }
  const out: BaseCampStarterOptionView[] = [];
  const seenIndexBySpeciesId = new Map<string, number>();
  let hadDuplicates = false;
  const scanLimit = Math.min(rawStarters.length, MAX_BASE_CAMP_STARTERS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawStarters, i)) {
      continue;
    }
    const raw: unknown = rawStarters[i];
    if (
      !isRecord(raw) ||
      !Object.prototype.hasOwnProperty.call(raw, 'speciesId') ||
      typeof raw.speciesId !== 'string' ||
      raw.speciesId.length === 0
    ) {
      continue;
    }
    const s = raw as unknown as BaseCampStarterOptionView;
    const rawState = readOwnStarterState(raw);
    const existingIdx = seenIndexBySpeciesId.get(s.speciesId);
    if (existingIdx === undefined) {
      seenIndexBySpeciesId.set(s.speciesId, out.length);
      out.push(s);
    } else {
      hadDuplicates = true;
      const existing = out[existingIdx]!;
      const existingState = readOwnStarterState(existing);
      if (existingState === 'locked' && rawState !== 'locked') {
        out[existingIdx] = s;
      }
    }
  }
  return { starters: out, hadDuplicates };
}

function safeStarters(view: unknown): BaseCampStarterOptionView[] {
  return resolveSafeStarters(view).starters;
}

function resolveEffectiveStarterCounts(
  view: BaseCampView,
  starters: readonly BaseCampStarterOptionView[],
  hadDuplicates: boolean,
): EffectiveStarterCounts {
  if (!hadDuplicates) {
    return {
      unlockedCount: readOwnSafeInt(view, 'unlockedCount', 0),
      lockedCount: readOwnSafeInt(view, 'lockedCount', 0),
    };
  }
  let unlockedCount = 0;
  let lockedCount = 0;
  for (let i = 0; i < starters.length; i += 1) {
    if (readOwnStarterState(starters[i]!) === 'locked') {
      lockedCount += 1;
    } else {
      unlockedCount += 1;
    }
  }
  return { unlockedCount, lockedCount };
}

function safeSelectedStarterIds(view: unknown): string[] {
  if (!isRecord(view) || !Object.prototype.hasOwnProperty.call(view, 'selectedStarterIds')) {
    return [];
  }
  const rawIds = view.selectedStarterIds;
  if (!Array.isArray(rawIds)) {
    return [];
  }
  const out: string[] = [];
  const scanLimit = Math.min(rawIds.length, MAX_BASE_CAMP_SELECTED_STARTERS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawIds, i)) {
      continue;
    }
    const id: unknown = rawIds[i];
    if (typeof id === 'string' && id.length > 0) {
      out.push(id);
    }
  }
  return out;
}

function safeHarvestBeasts(lastRun: BaseCampLastRunView): NewlyBoundBeastView[] {
  if (!isRecord(lastRun) || !Object.prototype.hasOwnProperty.call(lastRun, 'newlyBoundBeasts')) {
    return [];
  }
  const rawBeasts = lastRun.newlyBoundBeasts;
  if (!Array.isArray(rawBeasts)) {
    return [];
  }
  const out: NewlyBoundBeastView[] = [];
  const scanLimit = Math.min(rawBeasts.length, MAX_BASE_CAMP_HARVEST_BEASTS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawBeasts, i)) {
      continue;
    }
    const b: unknown = rawBeasts[i];
    if (
      isRecord(b) &&
      Object.prototype.hasOwnProperty.call(b, 'speciesId') &&
      typeof b.speciesId === 'string' &&
      b.speciesId.length > 0
    ) {
      out.push(b as unknown as NewlyBoundBeastView);
    }
  }
  return out;
}

function safeUnlockNotices(lastRun: BaseCampLastRunView): BaseCampUnlockNoticeView[] {
  if (!isRecord(lastRun) || !Object.prototype.hasOwnProperty.call(lastRun, 'unlockNotices')) {
    return [];
  }
  const rawNotices = lastRun.unlockNotices;
  if (!Array.isArray(rawNotices)) {
    return [];
  }
  const out: BaseCampUnlockNoticeView[] = [];
  const scanLimit = Math.min(rawNotices.length, MAX_BASE_CAMP_UNLOCK_NOTICES_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawNotices, i)) {
      continue;
    }
    const n: unknown = rawNotices[i];
    if (
      isRecord(n) &&
      Object.prototype.hasOwnProperty.call(n, 'id') &&
      Object.prototype.hasOwnProperty.call(n, 'title') &&
      typeof n.id === 'string' &&
      typeof n.title === 'string'
    ) {
      out.push(n as unknown as BaseCampUnlockNoticeView);
    }
  }
  return out;
}

function formatDifficultyMasteryHint(item: SafeDifficultyMasteryItem | undefined): string | null {
  if (!item) {
    return null;
  }
  const runs = safeBoundedInt(item.runs, 0, MAX_DIFFICULTY_MASTERY_COUNT);
  if (runs <= 0) {
    return null;
  }
  if (
    item.cleared === true ||
    safeBoundedInt(item.victories, 0, MAX_DIFFICULTY_MASTERY_COUNT) > 0
  ) {
    const winRatePct = clampPct(
      Math.floor(safeBoundedInt(item.winRateBp, 0, MAX_DIFFICULTY_MASTERY_WIN_RATE_BP) / 100),
    );
    const bestStreak = safeBoundedInt(item.bestStreak, 0, MAX_DIFFICULTY_MASTERY_COUNT);
    if (
      typeof item.fastestVictoryTurns === 'number' &&
      Number.isFinite(item.fastestVictoryTurns) &&
      item.fastestVictoryTurns >= 0
    ) {
      return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak} · 最快 ${safeBoundedInt(item.fastestVictoryTurns, 0, MAX_DIFFICULTY_MASTERY_TURNS)} 回合`;
    }
    return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak}`;
  }
  const bestFloor = safeBoundedInt(item.bestFloor, 1, MAX_DIFFICULTY_MASTERY_FLOOR, 1);
  return `已尝试 ${runs} 局 · 最高第 ${bestFloor} 层`;
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssSize: number,
): CanvasRenderingContext2D | null {
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  canvas.width = target;
  canvas.height = target;
  if (canvas.style) {
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
  }

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) {
    return null;
  }
  if (typeof ctx.setTransform === 'function') {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, cssSize, cssSize);
  }
  return ctx;
}

function releaseCanvases(canvases: HTMLCanvasElement[]): void {
  for (const canvas of canvases) {
    canvas.width = 0;
    canvas.height = 0;
  }
  canvases.length = 0;
}

function drawStarterPortrait(
  canvas: HTMLCanvasElement,
  starter: BaseCampStarterOptionView,
  cssSize: number,
  locked: boolean,
): void {
  const ctx = prepareCanvas(canvas, cssSize);
  if (!ctx) {
    return;
  }
  const isUndiscovered = locked && !readOwnBool(starter, 'discovered');
  const spec = {
    speciesId: starter.speciesId,
    clan: resolveSafeClanId(readOwnProp(starter, 'clan')) ?? ('seal' as ClanId),
    element: resolveSafeElementId(readOwnProp(starter, 'element')) ?? ('earth' as ElementId),
    isBoss: readOwnProp(starter, 'rarity') === 'boss',
    undiscovered: isUndiscovered,
    facing: 'right' as const,
  };
  if (locked && !isUndiscovered) {
    ctx.save();
    try {
      ctx.globalAlpha = 0.88;
      drawCreature(ctx, spec, cssSize / 2, cssSize / 2, cssSize, 0);
    } finally {
      ctx.restore();
    }
    return;
  }
  drawCreature(ctx, spec, cssSize / 2, cssSize / 2, cssSize, 0);
}

function drawHarvestBeastPortrait(
  canvas: HTMLCanvasElement,
  beast: NewlyBoundBeastView,
  cssSize: number,
): void {
  const ctx = prepareCanvas(canvas, cssSize);
  if (!ctx) {
    return;
  }
  drawCreature(
    ctx,
    {
      speciesId: beast.speciesId,
      clan: resolveSafeClanId(readOwnProp(beast, 'clan')) ?? ('seal' as ClanId),
      element: resolveSafeElementId(readOwnProp(beast, 'element')) ?? ('earth' as ElementId),
      facing: 'right',
    },
    cssSize / 2,
    cssSize / 2,
    cssSize,
    0,
  );
}

const UNKNOWN_CLAN_META = { name: '未知族系', short: '未', motif: '' } as const;

function resolveSafeClanId(clan: unknown): ClanId | null {
  return typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, clan)
    ? (clan as ClanId)
    : null;
}

function resolveSafeElementId(element: unknown): ElementId | null {
  return typeof element === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element)
    ? (element as ElementId)
    : null;
}

function getSafeClanMeta(clan: unknown): {
  readonly name: string;
  readonly short: string;
  readonly motif: string;
} {
  const safe = resolveSafeClanId(clan);
  return safe !== null ? CLAN_LABELS[safe] : UNKNOWN_CLAN_META;
}

function getSafeElementLabel(element: unknown): string {
  const safe = resolveSafeElementId(element);
  return safe !== null ? ELEMENT_LABELS[safe] : '未知';
}

function drawMiniClan(canvas: HTMLCanvasElement, clan: ClanId): void {
  const ctx = prepareCanvas(canvas, MINI_EMBLEM_CSS_SIZE);
  const safeClan = resolveSafeClanId(clan);
  if (!ctx || safeClan === null) {
    return;
  }
  drawClanEmblem(
    ctx,
    safeClan,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE,
  );
}

function drawMiniElement(canvas: HTMLCanvasElement, element: ElementId): void {
  const ctx = prepareCanvas(canvas, MINI_EMBLEM_CSS_SIZE);
  const safeElement = resolveSafeElementId(element);
  if (!ctx || safeElement === null) {
    return;
  }
  drawElementEmblem(
    ctx,
    safeElement,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE,
  );
}

function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean };
  if (el.isContentEditable === true) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isButtonOrLinkElement(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const tag = typeof (target as { readonly tagName?: string }).tagName === 'string'
    ? (target as { readonly tagName: string }).tagName.toUpperCase()
    : '';
  return tag === 'BUTTON' || tag === 'A';
}

function formatConciseUnlockDetail(
  rawDetail: unknown,
  maxChars = UNLOCK_DETAIL_MAX_CHARS,
): string {
  if (typeof rawDetail !== 'string') {
    return '';
  }
  const trimmed = rawDetail.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  const colonIdx = trimmed.search(/[：:]/);
  if (colonIdx >= 4 && colonIdx <= maxChars) {
    return trimmed.slice(0, colonIdx).trim();
  }
  let bestStop = -1;
  for (let i = 4; i <= maxChars && i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '，' || ch === '；' || ch === '。' || ch === ',' || ch === ';') {
      bestStop = i;
    }
  }
  if (bestStop >= 4) {
    return trimmed.slice(0, bestStop).trim();
  }
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function computeHarvestBaseSignature(lastRun: BaseCampLastRunView | null | undefined): string | null {
  const safeLastRun = normalizeLastRun(lastRun);
  if (safeLastRun === null) {
    return null;
  }
  const beasts = safeHarvestBeasts(safeLastRun);
  const shownCount = Math.min(beasts.length, MAX_HARVEST_RENDER_CARDS);
  const notices = safeUnlockNotices(safeLastRun);
  const shownNoticesCount = Math.min(notices.length, MAX_HARVEST_UNLOCK_PILLS);
  const rawBonusAfter = readOwnProp(safeLastRun, 'bonusPctAfter');
  const bonusPctAfter =
    typeof rawBonusAfter === 'number' && Number.isFinite(rawBonusAfter)
      ? Math.min(Math.max(0, rawBonusAfter), MAX_BASE_CAMP_BONUS_PCT)
      : 0;
  const deltaLabel = readOwnSafeStr(safeLastRun, 'bonusDeltaLabel');
  let out =
    `${readOwnSafeStr(safeLastRun, 'outcome', 'defeat')}${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'floorReached', 1)}${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'maxFloor', 1)}` +
    `${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'battlesWon', 0)}${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'relicsCollected', 0)}` +
    `${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'codexBoundBefore', 0)}${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'codexBoundAfter', 0)}` +
    `${SIG_FIELD}${readOwnSafeInt(safeLastRun, 'codexTotal', 1)}${SIG_FIELD}${bonusPctAfter}` +
    `${SIG_FIELD}${deltaLabel}${SIG_GROUP}${beasts.length}`;
  for (let i = 0; i < shownCount; i += 1) {
    const b = beasts[i]!;
    out += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${readOwnSafeStr(b, 'name', b.speciesId)}${SIG_FIELD}${resolveSafeClanId(readOwnProp(b, 'clan')) ?? ''}${SIG_FIELD}${resolveSafeElementId(readOwnProp(b, 'element')) ?? ''}`;
  }
  out += `${SIG_GROUP}${notices.length}`;
  for (let i = 0; i < shownNoticesCount; i += 1) {
    const n = notices[i]!;
    out += `${SIG_RECORD}${n.id}${SIG_FIELD}${readOwnSafeStr(n, 'kind')}${SIG_FIELD}${n.title}${SIG_FIELD}${readOwnSafeStr(n, 'detail')}${SIG_FIELD}${readOwnSafeStr(n, 'speciesId')}`;
  }
  return out;
}

function computeHarvestSignature(lastRun: BaseCampLastRunView | null | undefined, dpr: number): string | null {
  const base = computeHarvestBaseSignature(lastRun);
  return base === null ? null : `${base}${SIG_FIELD}${dpr}`;
}

function computeSquadSignature(
  view: BaseCampView,
  isPreview: boolean,
  dpr: number,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
): string {
  const starterMap = buildStarterLookupMap(starters);
  let out = `${dpr}${SIG_FIELD}${resolveMaxPartySize(view)}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${visibleSelectedIds.length}`;
  for (let i = 0; i < visibleSelectedIds.length; i += 1) {
    const id = visibleSelectedIds[i]!;
    const s = starterMap.get(id);
    if (s) {
      out +=
        `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${readOwnSafeStr(s, 'name', s.speciesId)}${SIG_FIELD}${resolveSafeClanId(readOwnProp(s, 'clan')) ?? ''}${SIG_FIELD}${resolveSafeElementId(readOwnProp(s, 'element')) ?? ''}` +
        `${SIG_FIELD}${readOwnSafeInt(s, 'maxHp', 0)}${SIG_FIELD}${readOwnSafeInt(s, 'atk', 0)}${SIG_FIELD}${readOwnSafeInt(s, 'def', 0)}${SIG_FIELD}${readOwnSafeInt(s, 'spd', 0)}${SIG_FIELD}${readOwnSafeStr(s, 'rarity')}`;
    } else {
      out += `${SIG_RECORD}${id}`;
    }
  }
  return out;
}

function computeRosterSignature(
  view: BaseCampView,
  availability: AvailabilityFilter,
  clan: ClanFilter,
  isPreview: boolean,
  dpr: number,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
  starterCounts: EffectiveStarterCounts,
): string {
  let out =
    `${dpr}${SIG_FIELD}${availability}${SIG_FIELD}${clan}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${resolveMaxPartySize(view)}` +
    `${SIG_FIELD}${starterCounts.unlockedCount}${SIG_FIELD}${starterCounts.lockedCount}` +
    `${SIG_GROUP}${visibleSelectedIds.length}`;
  for (let i = 0; i < visibleSelectedIds.length; i += 1) {
    out += `${SIG_FIELD}${visibleSelectedIds[i]!}`;
  }
  out += `${SIG_GROUP}${starters.length}`;
  for (let i = 0; i < starters.length; i += 1) {
    const s = starters[i]!;
    const rawSlotNum = readOwnProp(s, 'selectedSlotNumber');
    const safeSlotNum =
      typeof rawSlotNum === 'number' && Number.isFinite(rawSlotNum) ? Math.round(rawSlotNum) : '';
    out +=
      `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${readOwnSafeStr(s, 'name', s.speciesId)}${SIG_FIELD}${readOwnStarterState(s)}` +
      `${SIG_FIELD}${safeSlotNum}${SIG_FIELD}${readOwnBool(s, 'unlockedJustNow') ? '1' : '0'}` +
      `${SIG_FIELD}${readOwnBool(s, 'discovered') ? '1' : '0'}${SIG_FIELD}${readOwnSafeStr(s, 'unlockConditionLabel')}` +
      `${SIG_FIELD}${readOwnSafeStr(s, 'unlockProgressLabel')}`;
  }
  return out;
}

interface HarvestCardHandle {
  readonly cardEl: HTMLDivElement;
  readonly tagEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  readonly beast: NewlyBoundBeastView;
  readonly speciesId: string;
  revealed: boolean;
}

interface SquadCanvasCacheEntry {
  readonly canvas: HTMLCanvasElement;
  readonly dpr: number;
}

interface LockedRosterCardEntry {
  readonly kind: 'locked';
  readonly speciesId: string;
  readonly el: HTMLDivElement;
  readonly habitatEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  dpr: number;
  portraitKey: string;
  readonly nameEl: HTMLElement;
  readonly metaEl: HTMLSpanElement;
  readonly lockBox: HTMLDivElement;
  readonly lockTextEl: HTMLSpanElement;
  lockProgressEl: HTMLSpanElement | null;
}

interface InteractiveRosterCardEntry {
  readonly kind: 'interactive';
  readonly speciesId: string;
  readonly el: HTMLButtonElement;
  readonly badgeEl: HTMLSpanElement;
  readonly habitatEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  dpr: number;
  portraitKey: string;
  readonly nameEl: HTMLElement;
  readonly metaEl: HTMLSpanElement;
  readonly statsEl: HTMLSpanElement;
  readonly actionHintEl: HTMLDivElement;
  readonly dispose: () => void;
}

type CachedRosterCardEntry = LockedRosterCardEntry | InteractiveRosterCardEntry;

/**
 * Mounts the accessible Base Camp (归灯据点) overlay into `container` (initially hidden).
 */
export function mountBaseCampOverlay(
  container: HTMLElement,
  handlers?: BaseCampOverlayHandlers,
): BaseCampOverlayController {
  let destroyed = false;
  let openState = false;
  let closedCleaned = true;
  let currentView: BaseCampView | null = null;
  let currentIsPreview = false;
  let availabilityFilter: AvailabilityFilter = 'all';
  let clanFilter: ClanFilter = 'all';

  let lastHarvestSignature: string | null = null;
  let lastHarvestBaseSignature: string | null = null;
  let lastSquadSignature: string | null = null;
  let lastLoadoutSignature: string | null = null;
  let lastRosterSignature: string | null = null;
  let lastStartBtnTip: string | null = null;
  let lastResetBtnTip: string | null = null;

  const harvestCanvases: HTMLCanvasElement[] = [];
  const squadPortraitCache = new Map<string, SquadCanvasCacheEntry>();
  const squadEmblemCache = new Map<string, SquadCanvasCacheEntry>();
  const rosterCardCache = new Map<string, CachedRosterCardEntry>();
  let emptyRosterEl: HTMLDivElement | null = null;

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  let harvestPortraitRafId: number | null = null;
  let harvestPortraitQueue: HarvestCardHandle[] = [];
  let harvestPortraitQueueCursor = 0;
  let harvestCards: HarvestCardHandle[] = [];
  let unlockPills: HTMLDivElement[] = [];
  let unlockTotalCount = 0;
  let unlockHighlighted = false;
  let lastHarvestSkipPending = false;
  let firstGuideDismissed = false;

  const dynamicCleanupFns: Array<() => void> = [];
  const squadCleanupFns: Array<() => void> = [];
  const loadoutCleanupFns: Array<() => void> = [];

  function runCleanup(list: Array<() => void>): void {
    for (const fn of list) {
      fn();
    }
    list.length = 0;
  }

  function disposeCachedCanvas(canvas: HTMLCanvasElement): void {
    detachNode(canvas);
    canvas.width = 0;
    canvas.height = 0;
  }

  function clearSquadCaches(): void {
    for (const entry of squadPortraitCache.values()) {
      disposeCachedCanvas(entry.canvas);
    }
    squadPortraitCache.clear();
    for (const entry of squadEmblemCache.values()) {
      disposeCachedCanvas(entry.canvas);
    }
    squadEmblemCache.clear();
  }

  function disposeRosterCardEntry(entry: CachedRosterCardEntry): void {
    if (entry.kind === 'interactive') {
      entry.dispose();
    }
    detachNode(entry.el);
    entry.portraitCanvas.width = 0;
    entry.portraitCanvas.height = 0;
  }

  function clearRosterCardCache(): void {
    for (const entry of rosterCardCache.values()) {
      disposeRosterCardEntry(entry);
    }
    rosterCardCache.clear();
    emptyRosterEl = null;
  }

  function getSquadPortraitCacheKey(member: BaseCampStarterOptionView, dpr: number): string {
    const safeClan = resolveSafeClanId(readOwnProp(member, 'clan')) ?? 'unknown';
    const safeEl = resolveSafeElementId(readOwnProp(member, 'element')) ?? 'unknown';
    const safeRarity = readOwnSafeStr(member, 'rarity', 'common');
    return `${SQUAD_PORTRAIT_CSS_SIZE}:${member.speciesId}:${safeClan}:${safeEl}:${safeRarity}:unlocked:${dpr}`;
  }

  function getCachedSquadPortrait(
    member: BaseCampStarterOptionView,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const cacheKey = getSquadPortraitCacheKey(member, dpr);
    activeKeys.add(cacheKey);
    const existing = squadPortraitCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadPortraitCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-slot-portrait');
    drawStarterPortrait(canvas, member, SQUAD_PORTRAIT_CSS_SIZE, false);
    squadPortraitCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function getCachedSquadClanEmblem(
    clan: unknown,
    occurrenceIndex: number,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const safeClan = resolveSafeClanId(clan);
    const cacheKey = `clan:${safeClan ?? 'unknown'}:${occurrenceIndex}:${dpr}`;
    activeKeys.add(cacheKey);
    const existing = squadEmblemCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadEmblemCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-mini-emblem');
    if (safeClan !== null) {
      drawMiniClan(canvas, safeClan);
    }
    squadEmblemCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function getCachedSquadElementEmblem(
    element: unknown,
    occurrenceIndex: number,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const safeElement = resolveSafeElementId(element);
    const cacheKey = `el:${safeElement ?? 'unknown'}:${occurrenceIndex}:${dpr}`;
    activeKeys.add(cacheKey);
    const existing = squadEmblemCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadEmblemCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-mini-emblem');
    if (safeElement !== null) {
      drawMiniElement(canvas, safeElement);
    }
    squadEmblemCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function cancelHarvestPortraitRaf(): void {
    if (harvestPortraitRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(harvestPortraitRafId);
      } else if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(harvestPortraitRafId);
      }
      harvestPortraitRafId = null;
    }
    harvestPortraitQueue = [];
    harvestPortraitQueueCursor = 0;
  }

  function hasRafSupport(): boolean {
    return (
      (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') ||
      typeof requestAnimationFrame === 'function'
    );
  }

  function scheduleNextHarvestPortraitBatch(): void {
    if (destroyed || !openState) {
      cancelHarvestPortraitRaf();
      return;
    }
    if (harvestPortraitQueueCursor >= harvestPortraitQueue.length) {
      harvestPortraitQueue = [];
      harvestPortraitQueueCursor = 0;
      return;
    }
    const useWindowRaf =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
    const useGlobalRaf = !useWindowRaf && typeof requestAnimationFrame === 'function';
    if (!useWindowRaf && !useGlobalRaf) {
      while (harvestPortraitQueueCursor < harvestPortraitQueue.length) {
        const handle = harvestPortraitQueue[harvestPortraitQueueCursor]!;
        harvestPortraitQueueCursor += 1;
        drawHarvestBeastPortrait(handle.portraitCanvas, handle.beast, HARVEST_PORTRAIT_CSS_SIZE);
      }
      harvestPortraitQueue = [];
      harvestPortraitQueueCursor = 0;
      return;
    }
    let completedSync = false;
    const flushBatch = (): void => {
      completedSync = true;
      harvestPortraitRafId = null;
      if (destroyed || !openState) {
        harvestPortraitQueue = [];
        harvestPortraitQueueCursor = 0;
        return;
      }
      const batchEnd = Math.min(
        harvestPortraitQueue.length,
        harvestPortraitQueueCursor + HARVEST_PORTRAIT_BATCH_SIZE,
      );
      while (harvestPortraitQueueCursor < batchEnd) {
        const handle = harvestPortraitQueue[harvestPortraitQueueCursor]!;
        harvestPortraitQueueCursor += 1;
        drawHarvestBeastPortrait(handle.portraitCanvas, handle.beast, HARVEST_PORTRAIT_CSS_SIZE);
      }
      if (harvestPortraitQueueCursor < harvestPortraitQueue.length) {
        scheduleNextHarvestPortraitBatch();
      } else {
        harvestPortraitQueue = [];
        harvestPortraitQueueCursor = 0;
      }
    };
    const id = useWindowRaf
      ? window.requestAnimationFrame(flushBatch)
      : requestAnimationFrame(flushBatch);
    if (!completedSync) {
      harvestPortraitRafId = id;
    }
  }

  function startHarvestPortraitBatches(handles: readonly HarvestCardHandle[]): void {
    cancelHarvestPortraitRaf();
    if (handles.length === 0) {
      return;
    }
    const canDefer = hasRafSupport();
    const frame0Limit = canDefer
      ? Math.min(handles.length, HARVEST_PORTRAIT_BATCH_SIZE)
      : handles.length;
    for (let i = 0; i < frame0Limit; i += 1) {
      const handle = handles[i]!;
      drawHarvestBeastPortrait(handle.portraitCanvas, handle.beast, HARVEST_PORTRAIT_CSS_SIZE);
    }
    if (frame0Limit < handles.length) {
      harvestPortraitQueue = handles.slice();
      harvestPortraitQueueCursor = frame0Limit;
      scheduleNextHarvestPortraitBatch();
    }
  }

  function clearHarvestTimers(): void {
    for (const timerId of pendingTimers) {
      clearTimeout(timerId);
    }
    pendingTimers.clear();
  }

  function scheduleHarvestTimer(delayMs: number, callback: () => void): void {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (destroyed || !openState) {
        return;
      }
      callback();
    }, delayMs);
    pendingTimers.add(id);
  }

  // =========================================================================
  // Static Skeleton DOM
  // =========================================================================
  const backdrop = createEl('div', 'nc-basecamp-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-basecamp-title-${nextBaseCampTitleId++}`;
  const shell = createEl('section', 'nc-basecamp-shell nc-panel-frame');
  safeSetAttr(shell, 'role', 'dialog');
  safeSetAttr(shell, 'aria-modal', 'true');
  safeSetAttr(shell, 'aria-labelledby', titleId);
  shell.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-basecamp-header');
  const titleGroup = createEl('div', 'nc-basecamp-title-group');
  const titleEl = createEl('h2', 'nc-basecamp-title', '夜谱 · 归灯据点');
  titleEl.id = titleId;
  const careerPillEl = createEl('span', 'nc-basecamp-career-pill nc-num', '已潜 0 局 · 通关 0 局 · 最高第 0 层');
  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(careerPillEl);

  const headerRight = createEl('div', 'nc-basecamp-header-right');
  const resonanceWrap = createEl('div', 'nc-basecamp-resonance');
  const resonanceTextEl = createEl('span', 'nc-basecamp-resonance-text nc-num', '兽谱 0/48 · 下局全员 +0%');
  const resonanceTrack = createEl('div', 'nc-basecamp-resonance-track');
  safeSetAttr(resonanceTrack, 'role', 'progressbar');
  safeSetAttr(resonanceTrack, 'aria-label', '兽谱收录进度');
  safeSetAttr(resonanceTrack, 'aria-valuemin', '0');
  safeSetAttr(resonanceTrack, 'aria-valuemax', '100');
  safeSetAttr(resonanceTrack, 'aria-valuenow', '0');
  const resonanceFill = createEl('div', 'nc-basecamp-resonance-fill');
  if (resonanceFill.style) {
    resonanceFill.style.transform = 'scaleX(0)';
  }
  resonanceTrack.appendChild(resonanceFill);
  resonanceWrap.appendChild(resonanceTextEl);
  resonanceWrap.appendChild(resonanceTrack);

  const chronicleBtn = createEl('button', 'nc-btn nc-basecamp-chronicle-btn', '[H] 夜行志');
  chronicleBtn.type = 'button';
  chronicleBtn.title = '查看近 10 局夜行志、各难度专精与跨设备备份码 [H]';
  safeSetAttr(
    chronicleBtn,
    'aria-label',
    '夜行志：查看近 10 局夜行志、各难度专精与跨设备备份码 [H]',
  );
  chronicleBtn.hidden = true;
  chronicleBtn.disabled = true;

  const codexBtn = createEl('button', 'nc-btn nc-btn--amber nc-basecamp-codex-btn', '[C] 翻阅兽谱');
  codexBtn.type = 'button';
  codexBtn.title = CODEX_BTN_TOOLTIP;
  safeSetAttr(codexBtn, 'aria-label', CODEX_BTN_ARIA_LABEL);

  headerRight.appendChild(resonanceWrap);
  headerRight.appendChild(chronicleBtn);
  headerRight.appendChild(codexBtn);
  header.appendChild(titleGroup);
  header.appendChild(headerRight);
  shell.appendChild(header);

  // Post-Run Harvest & "叮" Unlock Showcase
  const harvestSection = createEl('section', 'nc-basecamp-harvest');
  safeSetAttr(harvestSection, 'aria-label', '上局归来收获与解锁');
  harvestSection.hidden = true;

  const harvestHeadEl = createEl('div', 'nc-basecamp-harvest-head');
  const harvestSummaryEl = createEl('div', 'nc-basecamp-harvest-summary nc-num', '');
  const harvestSkipBtn = createEl('button', 'nc-btn nc-basecamp-harvest-skip', '跳过翻牌');
  harvestSkipBtn.type = 'button';
  harvestSkipBtn.title = '立即翻开剩余收获卡片并高亮解锁条目';
  safeSetAttr(harvestSkipBtn, 'aria-label', '跳过翻牌：立即翻开剩余收获卡片并高亮解锁条目');
  harvestSkipBtn.hidden = true;
  harvestSkipBtn.disabled = true;
  harvestHeadEl.appendChild(harvestSummaryEl);
  harvestHeadEl.appendChild(harvestSkipBtn);

  const harvestCardsRow = createEl('div', 'nc-basecamp-harvest-cards');
  const unlockStripEl = createEl('div', 'nc-basecamp-unlock-strip');
  safeSetAttr(unlockStripEl, 'role', 'status');
  safeSetAttr(unlockStripEl, 'aria-live', 'polite');
  unlockStripEl.hidden = true;

  harvestSection.appendChild(harvestHeadEl);
  harvestSection.appendChild(harvestCardsRow);
  harvestSection.appendChild(unlockStripEl);
  shell.appendChild(harvestSection);

  // First-Return Onboarding Contextual Guidance Strip (M3-2)
  const firstGuideEl = createEl('div', 'nc-basecamp-first-guide');
  safeSetAttr(firstGuideEl, 'role', 'note');
  safeSetAttr(firstGuideEl, 'aria-label', '初归灯台指引');
  firstGuideEl.hidden = true;

  const firstGuideTextEl = createEl('span', 'nc-basecamp-first-guide-text', '');
  const firstGuideDismissBtn = createEl(
    'button',
    'nc-btn nc-basecamp-first-guide-dismiss',
    '知道了',
  );
  firstGuideDismissBtn.type = 'button';
  firstGuideDismissBtn.disabled = true;
  firstGuideDismissBtn.title = FIRST_GUIDE_DISMISS_TOOLTIP;
  safeSetAttr(firstGuideDismissBtn, 'aria-label', '知道了：收起初归灯台指引');

  firstGuideEl.appendChild(firstGuideTextEl);
  firstGuideEl.appendChild(firstGuideDismissBtn);
  shell.appendChild(firstGuideEl);

  // Main Split Body
  const body = createEl('div', 'nc-basecamp-body');

  // Left Column: Outgoing Squad (出征阵容)
  const squadCol = createEl('aside', 'nc-basecamp-squad-col');
  safeSetAttr(squadCol, 'aria-label', '出征阵容');

  const squadHead = createEl('div', 'nc-basecamp-col-head');
  const squadTitle = createEl('h3', 'nc-basecamp-col-title', '出征阵容');
  const squadCountEl = createEl('span', 'nc-basecamp-squad-count nc-num', '0/3');
  squadHead.appendChild(squadTitle);
  squadHead.appendChild(squadCountEl);

  const squadSlotsEl = createEl('div', 'nc-basecamp-squad-slots');
  const synergyEl = createEl('div', 'nc-basecamp-synergy', '');
  const loadoutSectionEl = createEl('div', 'nc-basecamp-loadout-section');
  loadoutSectionEl.hidden = true;

  const embarkBar = createEl('div', 'nc-basecamp-embark-bar');
  const startBtn = createEl(
    'button',
    'nc-btn nc-btn--active nc-basecamp-start-btn',
    '[Enter] 提灯出征 · 第 1 层',
  );
  startBtn.type = 'button';
  const resetBtn = createEl('button', 'nc-btn nc-basecamp-reset-btn', '恢复默认阵容');
  resetBtn.type = 'button';
  embarkBar.appendChild(startBtn);
  embarkBar.appendChild(resetBtn);

  squadCol.appendChild(squadHead);
  squadCol.appendChild(squadSlotsEl);
  squadCol.appendChild(synergyEl);
  squadCol.appendChild(loadoutSectionEl);
  squadCol.appendChild(embarkBar);

  // Right Column: Starter Roster & Unlock Conditions
  const rosterCol = createEl('section', 'nc-basecamp-roster-col');
  safeSetAttr(rosterCol, 'aria-label', '夜兽名录与解锁条件');

  const rosterHead = createEl('div', 'nc-basecamp-col-head');
  const rosterTitle = createEl('h3', 'nc-basecamp-col-title', '夜兽名录与解锁条件');
  const rosterSummaryEl = createEl('span', 'nc-basecamp-roster-summary nc-num', '');
  rosterHead.appendChild(rosterTitle);
  rosterHead.appendChild(rosterSummaryEl);

  // Quick Filter Bar
  const filterBar = createEl('nav', 'nc-basecamp-filters');
  safeSetAttr(filterBar, 'aria-label', '名录筛选');

  const availabilityGroup = createEl('div', 'nc-filter-group nc-basecamp-filter-group');
  safeSetAttr(availabilityGroup, 'role', 'group');
  safeSetAttr(availabilityGroup, 'aria-label', '解锁状态筛选');

  const availabilityButtons = new Map<AvailabilityFilter, HTMLButtonElement>();
  for (const val of AVAILABILITY_FILTER_VALUES) {
    const initialText = val === 'all' ? '全部 (0)' : val === 'unlocked' ? '可选 (0)' : '未解锁 (0)';
    const btn = createEl('button', 'nc-filter-chip', initialText);
    btn.type = 'button';
    btn.title = AVAILABILITY_FILTER_TITLES[val];
    if (btn.dataset) {
      btn.dataset.filterKind = 'availability';
    }
    if (btn.dataset) {
      btn.dataset.filterValue = val;
    }
    safeSetAttr(btn, 'aria-pressed', String(val === availabilityFilter));
    if (val === availabilityFilter) {
      addClass(btn, 'nc-filter-chip--active');
    }
    const onClick = (): void => {
      if (destroyed || availabilityFilter === val) {
        return;
      }
      availabilityFilter = val;
      if (typeof rosterGridEl.scrollTop === 'number') {
        rosterGridEl.scrollTop = 0;
      }
      syncFilterChipStates();
      if (currentView !== null) {
        renderRoster(currentView, currentIsPreview);
      } else {
        queueRosterScrollCue();
      }
    };
    btn.addEventListener('click', onClick);
    dynamicCleanupFns.push(() => btn.removeEventListener('click', onClick));
    availabilityButtons.set(val, btn);
    availabilityGroup.appendChild(btn);
  }

  const clanGroup = createEl('div', 'nc-filter-group nc-basecamp-filter-group');
  safeSetAttr(clanGroup, 'role', 'group');
  safeSetAttr(clanGroup, 'aria-label', '族系筛选');

  const clanButtons = new Map<ClanFilter, HTMLButtonElement>();
  for (const opt of CLAN_FILTER_OPTIONS) {
    const btn = createEl('button', 'nc-filter-chip', opt.label);
    btn.type = 'button';
    btn.title = opt.title;
    if (btn.dataset) {
      btn.dataset.filterKind = 'clan';
    }
    if (btn.dataset) {
      btn.dataset.filterValue = opt.value;
    }
    safeSetAttr(btn, 'aria-pressed', String(opt.value === clanFilter));
    if (opt.value === clanFilter) {
      addClass(btn, 'nc-filter-chip--active');
    }
    const onClick = (): void => {
      if (destroyed || clanFilter === opt.value) {
        return;
      }
      clanFilter = opt.value;
      if (typeof rosterGridEl.scrollTop === 'number') {
        rosterGridEl.scrollTop = 0;
      }
      syncFilterChipStates();
      if (currentView !== null) {
        renderRoster(currentView, currentIsPreview);
      } else {
        queueRosterScrollCue();
      }
    };
    btn.addEventListener('click', onClick);
    dynamicCleanupFns.push(() => btn.removeEventListener('click', onClick));
    clanButtons.set(opt.value, btn);
    clanGroup.appendChild(btn);
  }

  filterBar.appendChild(availabilityGroup);
  filterBar.appendChild(clanGroup);

  const rosterGridEl = createEl('div', 'nc-basecamp-roster-grid');
  safeSetAttr(rosterGridEl, 'role', 'region');
  safeSetAttr(rosterGridEl, 'aria-label', '夜兽列表');

  const rosterScrollCueEl = createEl('div', 'nc-basecamp-roster-scroll-cue', '↓ 下滑查看更多夜兽');
  safeSetAttr(rosterScrollCueEl, 'aria-hidden', 'true');
  rosterScrollCueEl.hidden = true;

  rosterCol.appendChild(rosterHead);
  rosterCol.appendChild(filterBar);
  rosterCol.appendChild(rosterGridEl);
  rosterCol.appendChild(rosterScrollCueEl);

  body.appendChild(squadCol);
  body.appendChild(rosterCol);
  shell.appendChild(body);
  backdrop.appendChild(shell);

  let rosterScrollRafId: number | null = null;
  let lastRosterHasMoreBelow = false;
  let rosterScrollListenerAttached = false;
  let loadoutRelicLabelEl: HTMLElement | null = null;
  let loadoutRelicChipsEl: HTMLElement | null = null;
  let loadoutRelicUnlockedCount = 0;
  let loadoutRelicTotalCount = 0;
  let loadoutRelicScrollHintDirty = true;

  function clearLoadoutRelicRefs(): void {
    loadoutRelicLabelEl = null;
    loadoutRelicChipsEl = null;
    loadoutRelicUnlockedCount = 0;
    loadoutRelicTotalCount = 0;
    loadoutRelicScrollHintDirty = false;
  }

  function applyLoadoutRelicScrollHintWrite(hasScrollHint: boolean): void {
    if (loadoutRelicLabelEl === null) {
      return;
    }
    const nextText = hasScrollHint
      ? `开局遗物（已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} · 可选 1 件 · 可下滑）`
      : `开局遗物（已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} · 可选 1 件）`;
    if (loadoutRelicLabelEl.textContent !== nextText) {
      loadoutRelicLabelEl.textContent = nextText;
    }
    const nextTitle = hasScrollHint
      ? `开局遗物：已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} 件，每局可选 1 件携行；下方列表可上下滑动查看全部遗物。`
      : `开局遗物：已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} 件，每局可选 1 件携行。`;
    if (loadoutRelicLabelEl.title !== nextTitle) {
      loadoutRelicLabelEl.title = nextTitle;
    }
  }

  function cancelRosterScrollRaf(): void {
    if (rosterScrollRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rosterScrollRafId);
      } else if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rosterScrollRafId);
      }
      rosterScrollRafId = null;
    }
  }

  function setRosterHasMoreBelow(hasMoreBelow: boolean): void {
    lastRosterHasMoreBelow = hasMoreBelow;
    rosterScrollCueEl.hidden = !hasMoreBelow;
  }

  function syncRosterScrollCue(): void {
    if (destroyed || !openState) {
      if (lastRosterHasMoreBelow || !rosterScrollCueEl.hidden) {
        setRosterHasMoreBelow(false);
      }
      return;
    }
    // Phase 1 (READ-ONLY): read all required layout metrics before any DOM writes to avoid forced synchronous reflow
    const scrollHeight = rosterGridEl.scrollHeight;
    const clientHeight = rosterGridEl.clientHeight;
    const scrollTop = rosterGridEl.scrollTop;

    const shouldSyncLoadoutHint =
      loadoutRelicScrollHintDirty &&
      loadoutRelicLabelEl !== null &&
      loadoutRelicChipsEl !== null &&
      loadoutRelicTotalCount > 0;
    let nextLoadoutScrollHint: boolean | null = null;
    if (shouldSyncLoadoutHint && loadoutRelicChipsEl !== null) {
      const sh = loadoutRelicChipsEl.scrollHeight;
      const ch = loadoutRelicChipsEl.clientHeight;
      const hasMeasuredLayout = Number.isFinite(sh) && Number.isFinite(ch) && (sh > 0 || ch > 0);
      nextLoadoutScrollHint = hasMeasuredLayout ? sh > ch + 2 : loadoutRelicTotalCount > 6;
    }

    // Phase 2 (WRITE-ONLY): commit DOM mutations after all layout reads have finished
    const hasMoreBelow =
      Number.isFinite(scrollHeight) &&
      Number.isFinite(clientHeight) &&
      Number.isFinite(scrollTop) &&
      scrollHeight > clientHeight + 12 &&
      scrollTop + clientHeight < scrollHeight - 12;
    if (hasMoreBelow !== lastRosterHasMoreBelow || rosterScrollCueEl.hidden === hasMoreBelow) {
      setRosterHasMoreBelow(hasMoreBelow);
    }
    if (nextLoadoutScrollHint !== null) {
      loadoutRelicScrollHintDirty = false;
      applyLoadoutRelicScrollHintWrite(nextLoadoutScrollHint);
    }
  }

  function queueRosterScrollCue(includeLoadoutRelicHint = false): void {
    if (includeLoadoutRelicHint) {
      loadoutRelicScrollHintDirty = true;
    }
    if (destroyed || !openState) {
      return;
    }
    const useWindowRaf =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
    const useGlobalRaf = !useWindowRaf && typeof requestAnimationFrame === 'function';
    if (useWindowRaf || useGlobalRaf) {
      if (rosterScrollRafId !== null) {
        return;
      }
      let completedSync = false;
      const flush = (): void => {
        completedSync = true;
        rosterScrollRafId = null;
        syncRosterScrollCue();
      };
      const id = useWindowRaf
        ? window.requestAnimationFrame(flush)
        : requestAnimationFrame(flush);
      if (!completedSync) {
        rosterScrollRafId = id;
      }
    } else {
      syncRosterScrollCue();
    }
  }

  const onRosterScroll = (): void => {
    queueRosterScrollCue(false);
  };

  function attachRosterScrollListener(): void {
    if (rosterScrollListenerAttached || destroyed) {
      return;
    }
    rosterGridEl.addEventListener('scroll', onRosterScroll, { passive: true });
    rosterScrollListenerAttached = true;
  }

  function detachRosterScrollListener(): void {
    if (!rosterScrollListenerAttached) {
      return;
    }
    rosterGridEl.removeEventListener('scroll', onRosterScroll);
    rosterScrollListenerAttached = false;
  }

  const onWindowResize = (): void => {
    queueRosterScrollCue(true);
  };

  // =========================================================================
  // Static Button Handlers
  // =========================================================================
  const onChronicleClick = (): void => {
    if (destroyed) return;
    chronicleBtn.blur?.();
    handlers?.onOpenChronicle?.();
  };

  const onCodexClick = (): void => {
    if (destroyed) return;
    codexBtn.blur?.();
    handlers?.onOpenCodex?.();
  };

  function restoreModalFocusFrom(el: HTMLElement): void {
    if (!openState || destroyed || typeof document === 'undefined') {
      return;
    }
    if (document.activeElement !== el) {
      return;
    }
    if (!startBtn.disabled) {
      startBtn.focus?.();
    } else {
      shell.focus?.();
    }
  }

  const onStartClick = (): void => {
    if (destroyed || startBtn.disabled || currentView === null) return;
    const selectedIds = resolveVisibleSelectedStarterIds(currentView);
    if (selectedIds.length === 0) return;
    startBtn.blur?.();
    handlers?.onStartRun?.([...selectedIds]);
  };

  const onResetClick = (): void => {
    if (destroyed || resetBtn.disabled) return;
    resetBtn.blur?.();
    handlers?.onResetDefaultSquad?.();
  };

  const onHarvestCardsClick = (): void => {
    if (destroyed || !openState) return;
    if (hasPendingHarvestReveal()) {
      flushRemainingHarvestReveal();
    }
  };

  const onHarvestSkipClick = (): void => {
    if (destroyed || !openState || harvestSkipBtn.disabled) return;
    restoreModalFocusFrom(harvestSkipBtn);
    flushRemainingHarvestReveal();
  };

  const onFirstGuideDismissClick = (): void => {
    if (destroyed || !openState || firstGuideEl.hidden || firstGuideDismissBtn.disabled) return;
    firstGuideDismissed = true;
    restoreModalFocusFrom(firstGuideDismissBtn);
    firstGuideDismissBtn.disabled = true;
    firstGuideEl.hidden = true;
    firstGuideTextEl.textContent = '';
    queueRosterScrollCue(true);
  };

  chronicleBtn.addEventListener('click', onChronicleClick);
  codexBtn.addEventListener('click', onCodexClick);
  startBtn.addEventListener('click', onStartClick);
  resetBtn.addEventListener('click', onResetClick);
  harvestCardsRow.addEventListener('click', onHarvestCardsClick);
  harvestSkipBtn.addEventListener('click', onHarvestSkipClick);
  firstGuideDismissBtn.addEventListener('click', onFirstGuideDismissClick);

  // =========================================================================
  // Filter Helpers
  // =========================================================================
  function syncFilterChipStates(): void {
    for (const [val, btn] of availabilityButtons) {
      const active = val === availabilityFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      const nextPressed = String(active);
      if (safeGetAttr(btn, 'aria-pressed') !== nextPressed) {
        safeSetAttr(btn, 'aria-pressed', nextPressed);
      }
    }
    for (const [val, btn] of clanButtons) {
      const active = val === clanFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      const nextPressed = String(active);
      if (safeGetAttr(btn, 'aria-pressed') !== nextPressed) {
        safeSetAttr(btn, 'aria-pressed', nextPressed);
      }
    }
  }

  function updateAvailabilityCounts(
    startersCount: number,
    unlockedCount: number,
    lockedCount: number,
  ): void {
    const allBtn = availabilityButtons.get('all');
    const unlockedBtn = availabilityButtons.get('unlocked');
    const lockedBtn = availabilityButtons.get('locked');
    const nextAllText = `全部 (${startersCount})`;
    if (allBtn && allBtn.textContent !== nextAllText) {
      allBtn.textContent = nextAllText;
    }
    const nextUnlockedText = `可选 (${unlockedCount})`;
    if (unlockedBtn && unlockedBtn.textContent !== nextUnlockedText) {
      unlockedBtn.textContent = nextUnlockedText;
    }
    const nextLockedText = `未解锁 (${lockedCount})`;
    if (lockedBtn && lockedBtn.textContent !== nextLockedText) {
      lockedBtn.textContent = nextLockedText;
    }
  }

  // =========================================================================
  // Harvest Reveal & "叮" Unlock Strip Rendering
  // =========================================================================
  function revealHarvestCardAt(index: number): void {
    const handle = harvestCards[index];
    if (!handle || handle.revealed) {
      return;
    }
    handle.revealed = true;
    removeClass(handle.cardEl, 'nc-basecamp-harvest-card--sealed');
    addClass(handle.cardEl, 'nc-basecamp-harvest-card--revealed');
    if (handle.tagEl.textContent !== '✦ 新入谱') {
      handle.tagEl.textContent = '✦ 新入谱';
    }
    handlers?.onCardReveal?.(index, handle.speciesId);
  }

  function triggerUnlockDing(): void {
    if (unlockHighlighted || unlockPills.length === 0) {
      return;
    }
    unlockHighlighted = true;
    addClass(unlockStripEl, 'nc-basecamp-unlock-strip--ding');
    for (const pill of unlockPills) {
      addClass(pill, 'nc-basecamp-unlock-pill--ding');
    }
    handlers?.onUnlockHighlight?.(unlockTotalCount > 0 ? unlockTotalCount : unlockPills.length);
  }

  function hasPendingHarvestReveal(): boolean {
    if (pendingTimers.size > 0) {
      return true;
    }
    for (let i = 0; i < harvestCards.length; i += 1) {
      if (!harvestCards[i]!.revealed) {
        return true;
      }
    }
    return unlockPills.length > 0 && !unlockHighlighted;
  }

  function syncHarvestSkipVisibility(): void {
    const pending = openState && !destroyed && harvestCards.length > 0 && hasPendingHarvestReveal();
    if (pending === lastHarvestSkipPending) {
      return;
    }
    if (!pending) {
      restoreModalFocusFrom(harvestSkipBtn);
    }
    lastHarvestSkipPending = pending;
    harvestSkipBtn.hidden = !pending;
    harvestSkipBtn.disabled = !pending;
    toggleClass(harvestCardsRow, 'nc-basecamp-harvest-cards--revealing', pending);
    harvestCardsRow.title = pending ? '点击可立即翻开全部收获卡片' : '';
  }

  function flushRemainingHarvestReveal(): void {
    clearHarvestTimers();
    for (let i = 0; i < harvestCards.length; i += 1) {
      revealHarvestCardAt(i);
    }
    triggerUnlockDing();
    syncHarvestSkipVisibility();
  }

  function clearHarvestDom(): void {
    clearHarvestTimers();
    cancelHarvestPortraitRaf();
    releaseCanvases(harvestCanvases);
    if (harvestCardsRow.children.length > 0) {
      clearElementChildren(harvestCardsRow);
    }
    if (unlockStripEl.children.length > 0) {
      clearElementChildren(unlockStripEl);
    }
    removeClass(unlockStripEl, 'nc-basecamp-unlock-strip--ding');
    if (!unlockStripEl.hidden) {
      unlockStripEl.hidden = true;
    }
    harvestCards = [];
    unlockPills = [];
    unlockTotalCount = 0;
    unlockHighlighted = false;
    if (lastHarvestSkipPending || !harvestSkipBtn.hidden || !harvestSkipBtn.disabled) {
      restoreModalFocusFrom(harvestSkipBtn);
      harvestSkipBtn.hidden = true;
      harvestSkipBtn.disabled = true;
      removeClass(harvestCardsRow, 'nc-basecamp-harvest-cards--revealing');
      harvestCardsRow.title = '';
    }
    lastHarvestSkipPending = false;
  }

  function syncFirstGuide(
    view: BaseCampView,
    isPreview: boolean,
    starters: readonly BaseCampStarterOptionView[],
    visibleSelectedIds: readonly string[],
  ): boolean {
    const prevHidden = firstGuideEl.hidden;
    const canSelectStartingRelic = typeof handlers?.onSelectStartingRelic === 'function';
    const guideText =
      isPreview || firstGuideDismissed
        ? null
        : resolveBaseCampOnboardingGuideWithData(
            view,
            starters,
            visibleSelectedIds,
            canSelectStartingRelic,
          );
    if (guideText === null) {
      if (!firstGuideEl.hidden) {
        restoreModalFocusFrom(firstGuideDismissBtn);
        firstGuideEl.hidden = true;
      }
      if (!firstGuideDismissBtn.disabled) {
        firstGuideDismissBtn.disabled = true;
      }
      if (firstGuideTextEl.textContent !== '') {
        firstGuideTextEl.textContent = '';
      }
    } else {
      if (firstGuideTextEl.textContent !== guideText) {
        firstGuideTextEl.textContent = guideText;
      }
      if (firstGuideEl.hidden) {
        firstGuideEl.hidden = false;
      }
      if (firstGuideDismissBtn.disabled) {
        firstGuideDismissBtn.disabled = false;
      }
    }
    return firstGuideEl.hidden !== prevHidden;
  }

  function renderHarvest(lastRun: BaseCampLastRunView | null | undefined, instantReveal: boolean): void {
    const safeLastRun = normalizeLastRun(lastRun);
    const dpr = getHiDpiRatio();
    const nextBaseSig = computeHarvestBaseSignature(safeLastRun);
    const nextSig = computeHarvestSignature(safeLastRun, dpr);
    if (nextSig === null || nextBaseSig === null || safeLastRun === null) {
      if (!harvestSection.hidden) {
        harvestSection.hidden = true;
      }
      const hadHarvestState =
        lastHarvestSignature !== null ||
        lastHarvestBaseSignature !== null ||
        harvestCards.length > 0 ||
        unlockPills.length > 0 ||
        harvestCanvases.length > 0 ||
        pendingTimers.size > 0 ||
        harvestPortraitRafId !== null ||
        harvestCardsRow.children.length > 0 ||
        unlockStripEl.children.length > 0 ||
        !unlockStripEl.hidden ||
        lastHarvestSkipPending;
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      if (hadHarvestState) {
        clearHarvestDom();
      }
      return;
    }

    if (harvestSection.hidden) {
      harvestSection.hidden = false;
    }

    if (nextSig === lastHarvestSignature) {
      if (instantReveal && hasPendingHarvestReveal()) {
        flushRemainingHarvestReveal();
      }
      return;
    }

    // DPR-only change for the same harvest snapshot: batch-redraw portraits in place without re-firing callbacks
    if (nextBaseSig === lastHarvestBaseSignature) {
      lastHarvestSignature = nextSig;
      startHarvestPortraitBatches(harvestCards);
      if (instantReveal && hasPendingHarvestReveal()) {
        flushRemainingHarvestReveal();
      }
      return;
    }

    lastHarvestSignature = nextSig;
    lastHarvestBaseSignature = nextBaseSig;
    clearHarvestDom();

    const floorReached = readOwnSafeInt(safeLastRun, 'floorReached', 1);
    const maxFloor = Math.max(floorReached, readOwnSafeInt(safeLastRun, 'maxFloor', floorReached));
    const battlesWon = readOwnSafeInt(safeLastRun, 'battlesWon', 0);
    const relicsCollected = readOwnSafeInt(safeLastRun, 'relicsCollected', 0);
    const codexBefore = readOwnSafeInt(safeLastRun, 'codexBoundBefore', 0);
    const codexAfter = readOwnSafeInt(safeLastRun, 'codexBoundAfter', codexBefore);
    const codexTotal = Math.max(1, readOwnSafeInt(safeLastRun, 'codexTotal', 1));
    const outcomeTag = readOwnProp(safeLastRun, 'outcome') === 'victory' ? '凯旋归夜' : '夜行止步';
    const safeDeltaLabel = readOwnSafeStr(safeLastRun, 'bonusDeltaLabel').trim();
    const deltaPart = safeDeltaLabel.length > 0 ? ` · 共鸣 ${safeDeltaLabel}` : '';

    harvestSummaryEl.textContent = `上局归来（${outcomeTag}）：第 ${floorReached}/${maxFloor} 层 · 胜 ${battlesWon} 战 · 遗物 ${relicsCollected} 件 · 兽谱 ${codexBefore} → ${codexAfter}/${codexTotal}${deltaPart}`;

    // Render newly-bound beast cards (bounded to MAX_HARVEST_RENDER_CARDS + overflow chip; Frame-0 portraits <= 12)
    const beasts = safeHarvestBeasts(safeLastRun);
    const shownBeasts = beasts.slice(0, MAX_HARVEST_RENDER_CARDS);
    const overflowCount = beasts.length - shownBeasts.length;
    harvestCardsRow.hidden = shownBeasts.length === 0;
    for (let i = 0; i < shownBeasts.length; i += 1) {
      const beast = shownBeasts[i]!;
      const beastName = readOwnSafeStr(beast, 'name', beast.speciesId);
      const cardEl = createEl(
        'div',
        instantReveal
          ? 'nc-basecamp-harvest-card nc-basecamp-harvest-card--revealed'
          : 'nc-basecamp-harvest-card nc-basecamp-harvest-card--sealed',
      );
      if (cardEl.dataset) {
        cardEl.dataset.speciesId = beast.speciesId;
      }
      if (cardEl.dataset) {
        cardEl.dataset.revealIndex = String(i);
      }

      const tagEl = createEl('span', 'nc-basecamp-harvest-tag', '✦ 新入谱');
      const portrait = createEl('canvas', 'nc-canvas-icon nc-basecamp-harvest-portrait');
      portrait.width = 0;
      portrait.height = 0;
      if (portrait.style) {
        portrait.style.width = `${HARVEST_PORTRAIT_CSS_SIZE}px`;
        portrait.style.height = `${HARVEST_PORTRAIT_CSS_SIZE}px`;
      }
      harvestCanvases.push(portrait);

      const info = createEl('div', 'nc-basecamp-harvest-info');
      info.appendChild(createEl('strong', 'nc-basecamp-harvest-name', beastName));
      info.appendChild(
        createEl(
          'span',
          'nc-basecamp-harvest-meta',
          `${getSafeClanMeta(readOwnProp(beast, 'clan')).short} · ${getSafeElementLabel(readOwnProp(beast, 'element'))}行`,
        ),
      );

      cardEl.appendChild(tagEl);
      cardEl.appendChild(portrait);
      cardEl.appendChild(info);
      harvestCardsRow.appendChild(cardEl);

      harvestCards.push({
        cardEl,
        tagEl,
        portraitCanvas: portrait,
        beast,
        speciesId: beast.speciesId,
        revealed: instantReveal,
      });
    }
    if (overflowCount > 0) {
      const overflowChip = createEl(
        'span',
        'nc-basecamp-harvest-overflow nc-num',
        `+${overflowCount} 种新录`,
      );
      overflowChip.title = `本局共新收录 ${beasts.length} 种夜兽，其余 ${overflowCount} 种可在兽谱中查看`;
      harvestCardsRow.appendChild(overflowChip);
    }
    startHarvestPortraitBatches(harvestCards);

    // Render "叮" golden lacquer unlock notice strip (bounded to MAX_HARVEST_UNLOCK_PILLS + overflow chip)
    const notices = safeUnlockNotices(safeLastRun);
    const shownNotices = notices.slice(0, MAX_HARVEST_UNLOCK_PILLS);
    const unlockOverflowCount = notices.length - shownNotices.length;
    unlockTotalCount = notices.length;
    unlockStripEl.hidden = shownNotices.length === 0;
    for (let i = 0; i < shownNotices.length; i += 1) {
      const notice = shownNotices[i]!;
      const rawKind = readOwnProp(notice, 'kind');
      const safeKind =
        rawKind === 'starter' || rawKind === 'resonance' || rawKind === 'milestone'
          ? rawKind
          : 'milestone';
      const pill = createEl(
        'div',
        `nc-basecamp-unlock-pill nc-basecamp-unlock-pill--${safeKind}`,
      );
      if (pill.dataset) {
        pill.dataset.unlockId = notice.id;
      }
      const noticeSpeciesId = readOwnSafeStr(notice, 'speciesId');
      if (noticeSpeciesId.length > 0) {
        if (pill.dataset) {
          pill.dataset.speciesId = noticeSpeciesId;
        }
      }
      const fullDetail = readOwnSafeStr(notice, 'detail').trim();
      const noticeTitle = readOwnSafeStr(notice, 'title');
      pill.title = fullDetail.length > 0 ? `${noticeTitle}：${fullDetail}` : noticeTitle;
      pill.appendChild(createEl('strong', 'nc-basecamp-unlock-title', noticeTitle));
      if (fullDetail.length > 0) {
        const conciseDetail = formatConciseUnlockDetail(fullDetail);
        pill.appendChild(createEl('span', 'nc-basecamp-unlock-detail', conciseDetail));
      }
      unlockPills.push(pill);
      unlockStripEl.appendChild(pill);
    }
    if (unlockOverflowCount > 0) {
      const unlockOverflowChip = createEl(
        'span',
        'nc-basecamp-harvest-overflow nc-basecamp-unlock-overflow nc-num',
        `+${unlockOverflowCount} 项解锁`,
      );
      unlockOverflowChip.title = `本局共触发 ${notices.length} 项解锁，其余 ${unlockOverflowCount} 项可在名录与兽谱中查看`;
      unlockStripEl.appendChild(unlockOverflowChip);
    }

    // Trigger immediate or bounded coalesced staggered reveals
    if (instantReveal) {
      for (let i = 0; i < harvestCards.length; i += 1) {
        const handle = harvestCards[i];
        if (handle) {
          handlers?.onCardReveal?.(i, handle.speciesId);
        }
      }
      if (unlockPills.length > 0) {
        triggerUnlockDing();
      }
      syncHarvestSkipVisibility();
    } else {
      const schedule = computeBaseCampHarvestSchedule(harvestCards.length);
      if (harvestCards.length > 0) {
        const buckets = new Map<number, number[]>();
        const totalCards = harvestCards.length;
        if (totalCards <= MAX_HARVEST_TIMER_BUCKETS) {
          for (let i = 0; i < totalCards; i += 1) {
            const delay = schedule.cardDelaysMs[i] ?? schedule.totalFlipMs;
            const list = buckets.get(delay);
            if (list) {
              list.push(i);
            } else {
              buckets.set(delay, [i]);
            }
          }
        } else {
          for (let i = 0; i < totalCards; i += 1) {
            const bucketIdx = Math.min(
              MAX_HARVEST_TIMER_BUCKETS - 1,
              Math.floor((i * MAX_HARVEST_TIMER_BUCKETS) / totalCards),
            );
            const delay = Math.max(
              1,
              Math.round(((bucketIdx + 1) * schedule.totalFlipMs) / MAX_HARVEST_TIMER_BUCKETS),
            );
            const list = buckets.get(delay);
            if (list) {
              list.push(i);
            } else {
              buckets.set(delay, [i]);
            }
          }
        }
        const orderedBuckets = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);
        for (let b = 0; b < orderedBuckets.length; b += 1) {
          const [delayMs, indices] = orderedBuckets[b]!;
          scheduleHarvestTimer(delayMs, () => {
            for (let j = 0; j < indices.length; j += 1) {
              revealHarvestCardAt(indices[j]!);
            }
            syncHarvestSkipVisibility();
          });
        }
      }
      if (unlockPills.length > 0) {
        scheduleHarvestTimer(schedule.unlockDingDelayMs, () => {
          triggerUnlockDing();
          syncHarvestSkipVisibility();
        });
      }
      syncHarvestSkipVisibility();
    }
  }

  // =========================================================================
  // Left Column: 3-Slot Squad Tray & Synergy Coverage
  // =========================================================================
  function renderSquad(
    view: BaseCampView,
    isPreview: boolean,
    starters: readonly BaseCampStarterOptionView[],
    visibleSelectedIds: readonly string[],
  ): void {
    const dpr = getHiDpiRatio();
    const nextSig = computeSquadSignature(view, isPreview, dpr, starters, visibleSelectedIds);
    if (nextSig === lastSquadSignature) {
      return;
    }
    lastSquadSignature = nextSig;

    // Detach all cached squad canvases from old slotEl DOM subtrees before clearing
    for (const entry of squadPortraitCache.values()) {
      detachNode(entry.canvas);
    }
    for (const entry of squadEmblemCache.values()) {
      detachNode(entry.canvas);
    }

    runCleanup(squadCleanupFns);
    clearElementChildren(squadSlotsEl);

    const maxParty = resolveMaxPartySize(view);
    const starterById = buildStarterLookupMap(starters);
    const livePortraitKeys = new Set<string>();
    for (const s of starterById.values()) {
      livePortraitKeys.add(getSquadPortraitCacheKey(s, dpr));
    }

    const selectedOptions: BaseCampStarterOptionView[] = [];
    for (let i = 0; i < visibleSelectedIds.length; i += 1) {
      const found = starterById.get(visibleSelectedIds[i]!);
      if (found) {
        selectedOptions.push(found);
      }
    }

    const nextSquadCount = `${selectedOptions.length}/${maxParty}`;
    if (squadCountEl.textContent !== nextSquadCount) {
      squadCountEl.textContent = nextSquadCount;
    }
    const usedClanCounts = new Map<string, number>();
    const usedElementCounts = new Map<string, number>();
    const activePortraitKeys = new Set<string>();
    const activeEmblemKeys = new Set<string>();

    for (let slotIdx = 0; slotIdx < maxParty; slotIdx += 1) {
      const slotNumber = slotIdx + 1;
      const roleLabel = SLOT_ROLE_LABELS[slotIdx] ?? `[${slotNumber}] 后排替补`;
      const member = slotIdx < selectedOptions.length ? selectedOptions[slotIdx] : undefined;

      if (member) {
        const slotEl = createEl(
          'div',
          slotIdx === 0
            ? 'nc-basecamp-slot nc-basecamp-slot--filled nc-basecamp-slot--lead'
            : 'nc-basecamp-slot nc-basecamp-slot--filled',
        );
        if (slotEl.dataset) {
          slotEl.dataset.slotNumber = String(slotNumber);
        }
        if (slotEl.dataset) {
          slotEl.dataset.speciesId = member.speciesId;
        }

        const slotHeader = createEl('div', 'nc-basecamp-slot-head');
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-badge', roleLabel));
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-role', readOwnSafeStr(member, 'roleLabel')));
        slotEl.appendChild(slotHeader);

        const slotMain = createEl('div', 'nc-basecamp-slot-main');
        const portrait = getCachedSquadPortrait(member, dpr, activePortraitKeys);
        moveNodeToParent(slotMain, portrait);

        const info = createEl('div', 'nc-basecamp-slot-info');
        info.appendChild(createEl('strong', 'nc-basecamp-slot-name', readOwnSafeStr(member, 'name', member.speciesId)));

        const pills = createEl('div', 'nc-basecamp-slot-pills');
        const clanPill = createEl('span', 'nc-basecamp-pill-clan');
        const safeMemberClan = resolveSafeClanId(readOwnProp(member, 'clan'));
        const clanKey = safeMemberClan ?? 'unknown';
        const clanOcc = usedClanCounts.get(clanKey) ?? 0;
        usedClanCounts.set(clanKey, clanOcc + 1);
        const clanCanvas = getCachedSquadClanEmblem(safeMemberClan, clanOcc, dpr, activeEmblemKeys);
        moveNodeToParent(clanPill, clanCanvas);
        clanPill.appendChild(createEl('span', undefined, getSafeClanMeta(safeMemberClan).name));

        const elPill = createEl('span', 'nc-basecamp-pill-el');
        const safeMemberEl = resolveSafeElementId(readOwnProp(member, 'element'));
        const elKey = safeMemberEl ?? 'unknown';
        const elOcc = usedElementCounts.get(elKey) ?? 0;
        usedElementCounts.set(elKey, elOcc + 1);
        const elCanvas = getCachedSquadElementEmblem(
          safeMemberEl,
          elOcc,
          dpr,
          activeEmblemKeys,
        );
        moveNodeToParent(elPill, elCanvas);
        elPill.appendChild(createEl('span', undefined, `${getSafeElementLabel(safeMemberEl)}行`));

        pills.appendChild(clanPill);
        pills.appendChild(elPill);
        info.appendChild(pills);

        info.appendChild(
          createEl(
            'div',
            'nc-basecamp-stat-row nc-num',
            `血 ${readOwnSafeInt(member, 'maxHp', 0)} · 攻 ${readOwnSafeInt(member, 'atk', 0)} · 防 ${readOwnSafeInt(member, 'def', 0)} · 速 ${readOwnSafeInt(member, 'spd', 0)}`,
          ),
        );
        slotMain.appendChild(info);
        slotEl.appendChild(slotMain);

        const memberName = resolveCleanSquadMemberName(member);
        const actions = createEl('div', 'nc-basecamp-slot-actions');
        if (slotIdx > 0) {
          const promoteBtn = createEl('button', 'nc-btn nc-basecamp-promote-btn', '设为主战');
          promoteBtn.type = 'button';
          if (promoteBtn.dataset) {
            promoteBtn.dataset.action = 'promote';
          }
          if (promoteBtn.dataset) {
            promoteBtn.dataset.speciesId = member.speciesId;
          }
          const hasPromoteHandler = handlers?.onPromoteLead !== undefined;
          promoteBtn.disabled = isPreview || !hasPromoteHandler;
          const promoteTip = formatPromoteBtnTooltip(memberName, isPreview, hasPromoteHandler);
          promoteBtn.title = promoteTip;
          safeSetAttr(promoteBtn, 'aria-label', `设为主战：${promoteTip}`);
          const speciesId = member.speciesId;
          const onPromote = (): void => {
            if (destroyed || promoteBtn.disabled) return;
            handlers?.onPromoteLead?.(speciesId);
          };
          promoteBtn.addEventListener('click', onPromote);
          squadCleanupFns.push(() => promoteBtn.removeEventListener('click', onPromote));
          actions.appendChild(promoteBtn);
        }

        const isSoleMember = selectedOptions.length <= 1;
        const removeBtn = createEl('button', 'nc-btn nc-basecamp-remove-btn', '移出');
        removeBtn.type = 'button';
        if (removeBtn.dataset) {
          removeBtn.dataset.action = 'remove';
        }
        if (removeBtn.dataset) {
          removeBtn.dataset.speciesId = member.speciesId;
        }
        const hasToggleHandler = handlers?.onToggleStarter !== undefined;
        removeBtn.disabled = isPreview || isSoleMember || !hasToggleHandler;
        const removeTip = formatRemoveBtnTooltip(
          memberName,
          isSoleMember,
          isPreview,
          hasToggleHandler,
        );
        removeBtn.title = removeTip;
        safeSetAttr(removeBtn, 'aria-label', isSoleMember ? removeTip : `移出：${removeTip}`);
        const speciesId = member.speciesId;
        const onRemove = (): void => {
          if (destroyed || removeBtn.disabled) return;
          handlers?.onToggleStarter?.(speciesId);
        };
        removeBtn.addEventListener('click', onRemove);
        squadCleanupFns.push(() => removeBtn.removeEventListener('click', onRemove));
        actions.appendChild(removeBtn);

        slotEl.appendChild(actions);
        squadSlotsEl.appendChild(slotEl);
      } else {
        const emptySlot = createEl('div', 'nc-basecamp-slot nc-basecamp-slot--empty');
        if (emptySlot.dataset) {
          emptySlot.dataset.slotNumber = String(slotNumber);
        }
        emptySlot.appendChild(createEl('span', 'nc-basecamp-slot-badge', roleLabel));
        emptySlot.appendChild(
          createEl('span', 'nc-basecamp-slot-empty-text', '空位 · 从右侧可选夜兽点选入队'),
        );
        squadSlotsEl.appendChild(emptySlot);
      }
    }

    // Prune stale-DPR / orphaned portrait canvases (and keep detached valid-DPR portraits parentless)
    for (const [key, entry] of squadPortraitCache) {
      if (!activePortraitKeys.has(key)) {
        detachNode(entry.canvas);
        if (entry.dpr !== dpr || !livePortraitKeys.has(key)) {
          disposeCachedCanvas(entry.canvas);
          squadPortraitCache.delete(key);
        }
      }
    }
    // Prune all unused or stale-DPR emblem canvases immediately
    for (const [key, entry] of squadEmblemCache) {
      if (!activeEmblemKeys.has(key)) {
        disposeCachedCanvas(entry.canvas);
        squadEmblemCache.delete(key);
      }
    }

    // Squad coverage summary (non-breaking clan/element tokens prevent mid-word CJK splits)
    if (selectedOptions.length === 0) {
      synergyEl.textContent = '当前阵容为空 · 至少编入 1 只夜兽方可出征';
      synergyEl.title = synergyEl.textContent;
    } else {
      const elements: ElementId[] = [];
      const clans: ClanId[] = [];
      const clanCounts = new Map<ClanId, number>();
      for (const m of selectedOptions) {
        const safeEl = resolveSafeElementId(readOwnProp(m, 'element'));
        if (safeEl !== null && !elements.includes(safeEl)) {
          elements.push(safeEl);
        }
        const safeCl = resolveSafeClanId(readOwnProp(m, 'clan'));
        if (safeCl !== null) {
          if (!clans.includes(safeCl)) {
            clans.push(safeCl);
          }
          clanCounts.set(safeCl, (clanCounts.get(safeCl) ?? 0) + 1);
        }
      }
      const elSummary =
        elements.length > 0 ? elements.map((e) => getSafeElementLabel(e)).join(' / ') : '未知';
      const clanSummary =
        clans.length > 0
          ? clans.map((c) => getSafeClanMeta(c).name.replace('族', '')).join(' / ')
          : '未知';
      const pairedClans: string[] = [];
      for (const [clan, count] of clanCounts) {
        if (count >= 2) {
          pairedClans.push(`${getSafeClanMeta(clan).name}×${count}`);
        }
      }
      const resonanceHint =
        pairedClans.length > 0 ? ` · 同族结契加成（${pairedClans.join('、')}）` : '';
      const synergyText = `五行覆盖：${elSummary}（${elements.length}/5） · 族系：${clanSummary}${resonanceHint}`;
      synergyEl.textContent = '';
      synergyEl.title = synergyText;
      synergyEl.appendChild(
        createEl('span', 'nc-nowrap-token', `五行覆盖：${elSummary}（${elements.length}/5）`),
      );
      synergyEl.appendChild(createEl('span', undefined, ' · '));
      if (clans.length === 0) {
        synergyEl.appendChild(createEl('span', 'nc-nowrap-token', '族系：未知'));
      } else {
        for (let i = 0; i < clans.length; i += 1) {
          if (i > 0) {
            synergyEl.appendChild(createEl('span', undefined, ' / '));
          }
          const clanShort = getSafeClanMeta(clans[i]!).name.replace('族', '');
          synergyEl.appendChild(
            createEl('span', 'nc-nowrap-token', i === 0 ? `族系：${clanShort}` : clanShort),
          );
        }
      }
      if (pairedClans.length > 0) {
        synergyEl.appendChild(createEl('span', undefined, ' · '));
        synergyEl.appendChild(
          createEl('span', 'nc-nowrap-token', `同族结契加成（${pairedClans.join('、')}）`),
        );
      }
    }
  }

  function renderLoadout(view: BaseCampView, isPreview: boolean): boolean {
    const viewRecord = view as unknown as Record<string, unknown>;
    const relics = collectSafeStartingRelicOptions(
      Object.prototype.hasOwnProperty.call(viewRecord, 'startingRelicOptions')
        ? viewRecord.startingRelicOptions
        : undefined,
    );
    const diffs = collectSafeDifficultyOptions(
      Object.prototype.hasOwnProperty.call(viewRecord, 'difficultyOptions')
        ? viewRecord.difficultyOptions
        : undefined,
    );
    const masteryByDiff = collectSafeDifficultyMasteryMap(viewRecord);
    const safeSelectedStartingRelicId = readOwnSafeString(
      viewRecord,
      'selectedStartingRelicId',
    ).trim();
    const validSelectedStartingRelicId =
      safeSelectedStartingRelicId.length > 0 &&
      !isUnsafeRelicGuideToken(safeSelectedStartingRelicId)
        ? safeSelectedStartingRelicId
        : null;
    const effectiveSelectedRelic =
      (validSelectedStartingRelicId !== null
        ? relics.find((r) => r.unlocked && r.id === validSelectedStartingRelicId)
        : undefined) ??
      relics.find((r) => r.unlocked && r.selected) ??
      null;
    const effectiveSelectedRelicId = effectiveSelectedRelic?.id ?? '';
    const hasOwnSelectedDifficultyId =
      Object.prototype.hasOwnProperty.call(viewRecord, 'selectedDifficultyId') &&
      typeof viewRecord.selectedDifficultyId === 'string';
    const safeSelectedDifficultyId = hasOwnSelectedDifficultyId
      ? readOwnSafeString(viewRecord, 'selectedDifficultyId', '').trim()
      : '';
    const validSelectedDifficultyId =
      safeSelectedDifficultyId.length > 0 && !isUnsafeRelicGuideToken(safeSelectedDifficultyId)
        ? safeSelectedDifficultyId
        : null;
    const effectiveSelectedDiff =
      (validSelectedDifficultyId !== null
        ? diffs.find((d) => d.unlocked && d.id === validSelectedDifficultyId)
        : undefined) ??
      diffs.find((d) => d.unlocked && d.selected) ??
      diffs.find((d) => d.unlocked && d.id === 'standard') ??
      diffs.find((d) => d.unlocked) ??
      null;
    const effectiveSelectedDiffId = effectiveSelectedDiff?.id ?? '';
    let sig = `${isPreview ? '1' : '0'}${SIG_FIELD}${effectiveSelectedRelicId}${SIG_FIELD}${effectiveSelectedDiffId}${SIG_GROUP}${relics.length}`;
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      sig += `${SIG_RECORD}${r.id}${SIG_FIELD}${r.name}${SIG_FIELD}${r.upside}${SIG_FIELD}${r.downside}${SIG_FIELD}${r.conditionLabel}${SIG_FIELD}${r.unlocked ? '1' : '0'}${SIG_FIELD}${r.selected ? '1' : '0'}${SIG_FIELD}${r.progressLabel ?? ''}`;
    }
    sig += `${SIG_GROUP}${diffs.length}`;
    for (let i = 0; i < diffs.length; i += 1) {
      const d = diffs[i]!;
      const m = masteryByDiff.get(d.id);
      const masterySig = m
        ? `${m.cleared ? '1' : '0'}:${m.runs}:${m.victories}:${m.winRateBp}:${m.bestStreak}:${m.bestFloor}:${m.fastestVictoryTurns ?? ''}`
        : '';
      sig += `${SIG_RECORD}${d.id}${SIG_FIELD}${d.name}${SIG_FIELD}${d.description}${SIG_FIELD}${d.badgeLabel ?? ''}${SIG_FIELD}${d.conditionLabel}${SIG_FIELD}${d.unlocked ? '1' : '0'}${SIG_FIELD}${d.selected ? '1' : '0'}${SIG_FIELD}${d.progressLabel ?? ''}${SIG_FIELD}${masterySig}`;
    }
    if (sig === lastLoadoutSignature) {
      return false;
    }
    lastLoadoutSignature = sig;
    runCleanup(loadoutCleanupFns);
    clearLoadoutRelicRefs();
    clearElementChildren(loadoutSectionEl);

    if (relics.length === 0 && diffs.length === 0) {
      loadoutSectionEl.hidden = true;
      return true;
    }
    loadoutSectionEl.hidden = false;

    interface LoadoutDetailLine {
      readonly text: string;
      readonly tone?: 'summary' | 'upside' | 'downside';
    }
    interface LoadoutDetailContent {
      readonly lines: readonly LoadoutDetailLine[];
      readonly tooltip: string;
    }

    const makeDetailContent = (lines: readonly LoadoutDetailLine[]): LoadoutDetailContent => ({
      lines,
      tooltip: lines.map((line) => line.text).join('\n'),
    });

    const selectedDiff = effectiveSelectedDiff;
    const selectedRelic = effectiveSelectedRelic;
    const defaultDetail: LoadoutDetailContent = (() => {
      if (selectedRelic !== null) {
        const diffSummary =
          selectedDiff !== null
            ? `${selectedDiff.name}${selectedDiff.badgeLabel ? `（${selectedDiff.badgeLabel}）` : ''} · 遗物：${selectedRelic.name}`
            : `开局遗物：${selectedRelic.name}`;
        return makeDetailContent([
          { text: diffSummary, tone: 'summary' },
          { text: `▲ 增益：${selectedRelic.upside}`, tone: 'upside' },
          { text: `▼ 代价：${selectedRelic.downside}`, tone: 'downside' },
        ]);
      }
      if (selectedDiff !== null) {
        return makeDetailContent([
          { text: `${selectedDiff.name}：${selectedDiff.description}`, tone: 'summary' },
        ]);
      }
      return makeDetailContent([{ text: '点击或聚焦难度与开局遗物，可查看效果与解锁条件' }]);
    })();

    const detailEl = createEl(
      'div',
      'nc-basecamp-loadout-detail nc-basecamp-loadout-detail--structured',
    );
    safeSetAttr(detailEl, 'role', 'status');
    safeSetAttr(detailEl, 'aria-live', 'polite');
    let pinnedDetail: LoadoutDetailContent | null = null;

    const setDetailContent = (content: LoadoutDetailContent, lockedTone = false): void => {
      detailEl.textContent = '';
      clearElementChildren(detailEl);
      for (let i = 0; i < content.lines.length; i += 1) {
        const line = content.lines[i]!;
        const lineClass =
          line.tone !== undefined
            ? `nc-basecamp-loadout-detail-line nc-basecamp-loadout-detail-line--${line.tone}`
            : 'nc-basecamp-loadout-detail-line';
        detailEl.appendChild(createEl('span', lineClass, line.text));
      }
      detailEl.title = content.tooltip;
      toggleClass(detailEl, 'nc-basecamp-loadout-detail--locked', lockedTone);
    };

    const restoreDefaultDetail = (): void => {
      if (pinnedDetail !== null) {
        setDetailContent(pinnedDetail, true);
      } else {
        setDetailContent(defaultDetail, false);
      }
    };

    setDetailContent(defaultDetail, false);

    if (diffs.length > 0) {
      const group = createEl('div', 'nc-basecamp-loadout-group');
      group.appendChild(createEl('span', 'nc-basecamp-loadout-label', '夜行难度'));
      const chips = createEl('div', 'nc-basecamp-loadout-chips');
      safeSetAttr(chips, 'role', 'group');
      safeSetAttr(chips, 'aria-label', '夜行难度选择');
      for (const diff of diffs) {
        const isDiffSelected = diff.unlocked && effectiveSelectedDiff === diff;
        const label = diff.unlocked
          ? diff.name
          : `◇ ${diff.name}${diff.progressLabel ? ` (${diff.progressLabel})` : ''}`;
        const cls = [
          'nc-btn',
          'nc-basecamp-loadout-chip',
          isDiffSelected ? 'nc-basecamp-loadout-chip--selected' : '',
          !diff.unlocked ? 'nc-basecamp-loadout-chip--locked' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const btn = createEl('button', cls, label);
        btn.type = 'button';
        if (btn.dataset) {
          btn.dataset.difficultyId = diff.id;
        }
        safeSetAttr(btn, 'aria-pressed', String(isDiffSelected));
        const baseInfoText = diff.unlocked
          ? `${diff.name}：${diff.description}`
          : `未解锁 · ${diff.name}：${diff.conditionLabel}${diff.progressLabel ? `（${diff.progressLabel}）` : ''}`;
        const masteryHint = diff.unlocked
          ? formatDifficultyMasteryHint(masteryByDiff.get(diff.id))
          : null;
        const infoText = masteryHint !== null ? `${baseInfoText}｜${masteryHint}` : baseInfoText;
        const infoDetail = makeDetailContent(
          masteryHint !== null
            ? [
                { text: baseInfoText, tone: 'summary' },
                { text: `夜行专精：${masteryHint}`, tone: 'upside' },
              ]
            : [{ text: baseInfoText, tone: diff.unlocked ? 'summary' : undefined }],
        );
        btn.title = infoText;
        const canSelect = diff.unlocked && !isPreview && handlers?.onSelectDifficulty !== undefined;
        if (!diff.unlocked) {
          btn.disabled = false;
          safeSetAttr(btn, 'aria-disabled', 'true');
        } else {
          btn.disabled = !canSelect;
          if (!canSelect) {
            safeSetAttr(btn, 'aria-disabled', 'true');
          }
        }
        const diffId = diff.id;
        const onInspect = (): void => {
          if (destroyed) return;
          setDetailContent(infoDetail, !diff.unlocked);
        };
        const onLeave = (): void => {
          if (destroyed) return;
          restoreDefaultDetail();
        };
        const onPickDiff = (): void => {
          if (destroyed) return;
          if (!diff.unlocked) {
            pinnedDetail = infoDetail;
            setDetailContent(infoDetail, true);
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          handlers?.onSelectDifficulty?.(diffId);
        };
        btn.addEventListener('mouseenter', onInspect);
        btn.addEventListener('focus', onInspect);
        btn.addEventListener('mouseleave', onLeave);
        btn.addEventListener('blur', onLeave);
        btn.addEventListener('click', onPickDiff);
        loadoutCleanupFns.push(() => {
          btn.removeEventListener('mouseenter', onInspect);
          btn.removeEventListener('focus', onInspect);
          btn.removeEventListener('mouseleave', onLeave);
          btn.removeEventListener('blur', onLeave);
          btn.removeEventListener('click', onPickDiff);
        });
        chips.appendChild(btn);
      }
      group.appendChild(chips);
      loadoutSectionEl.appendChild(group);
    }

    if (relics.length > 0) {
      const totalRelicCount = relics.length;
      let unlockedRelicCount = 0;
      for (let i = 0; i < relics.length; i += 1) {
        if (relics[i]!.unlocked) {
          unlockedRelicCount += 1;
        }
      }
      const hasScrollHint = totalRelicCount > 6;
      const relicHeaderText = hasScrollHint
        ? `开局遗物（已解锁 ${unlockedRelicCount}/${totalRelicCount} · 可选 1 件 · 可下滑）`
        : `开局遗物（已解锁 ${unlockedRelicCount}/${totalRelicCount} · 可选 1 件）`;
      const group = createEl('div', 'nc-basecamp-loadout-group');
      const relicLabelEl = createEl('span', 'nc-basecamp-loadout-label', relicHeaderText);
      relicLabelEl.title = hasScrollHint
        ? `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行；下方列表可上下滑动查看全部遗物。`
        : `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行。`;
      group.appendChild(relicLabelEl);
      const chips = createEl('div', 'nc-basecamp-loadout-chips');
      safeSetAttr(chips, 'role', 'group');
      safeSetAttr(chips, 'aria-label', '开局遗物选择');
      loadoutRelicLabelEl = relicLabelEl;
      loadoutRelicChipsEl = chips;
      loadoutRelicUnlockedCount = unlockedRelicCount;
      loadoutRelicTotalCount = totalRelicCount;

      const noneSelected = effectiveSelectedRelic === null;
      const noneBtn = createEl(
        'button',
        `nc-btn nc-basecamp-loadout-chip${noneSelected ? ' nc-basecamp-loadout-chip--selected' : ''}`,
        '轻装无遗物',
      );
      noneBtn.type = 'button';
      if (noneBtn.dataset) {
        noneBtn.dataset.relicId = '';
      }
      safeSetAttr(noneBtn, 'aria-pressed', String(noneSelected));
      const noneInfo = '轻装无遗物：不携带开局遗物，规避一切遗物代价词条。';
      const noneDetail = makeDetailContent([{ text: noneInfo, tone: 'summary' }]);
      noneBtn.title = noneInfo;
      noneBtn.disabled = isPreview || handlers?.onSelectStartingRelic === undefined;
      const onInspectNone = (): void => {
        if (destroyed) return;
        setDetailContent(noneDetail, false);
      };
      const onLeaveNone = (): void => {
        if (destroyed) return;
        restoreDefaultDetail();
      };
      const onPickNone = (): void => {
        if (destroyed || noneBtn.disabled) return;
        pinnedDetail = null;
        handlers?.onSelectStartingRelic?.(null);
      };
      noneBtn.addEventListener('mouseenter', onInspectNone);
      noneBtn.addEventListener('focus', onInspectNone);
      noneBtn.addEventListener('mouseleave', onLeaveNone);
      noneBtn.addEventListener('blur', onLeaveNone);
      noneBtn.addEventListener('click', onPickNone);
      loadoutCleanupFns.push(() => {
        noneBtn.removeEventListener('mouseenter', onInspectNone);
        noneBtn.removeEventListener('focus', onInspectNone);
        noneBtn.removeEventListener('mouseleave', onLeaveNone);
        noneBtn.removeEventListener('blur', onLeaveNone);
        noneBtn.removeEventListener('click', onPickNone);
      });
      chips.appendChild(noneBtn);

      for (const relic of relics) {
        const isRelicSelected = effectiveSelectedRelic === relic;
        const label = relic.unlocked
          ? relic.name
          : `◇ ${relic.name}${relic.progressLabel ? ` (${relic.progressLabel})` : ''}`;
        const cls = [
          'nc-btn',
          'nc-basecamp-loadout-chip',
          isRelicSelected ? 'nc-basecamp-loadout-chip--selected' : '',
          !relic.unlocked ? 'nc-basecamp-loadout-chip--locked' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const btn = createEl('button', cls, label);
        btn.type = 'button';
        if (btn.dataset) {
          btn.dataset.relicId = relic.id;
        }
        safeSetAttr(btn, 'aria-pressed', String(isRelicSelected));
        const infoDetail = relic.unlocked
          ? makeDetailContent([
              { text: `开局遗物 · ${relic.name}`, tone: 'summary' },
              { text: `▲ 增益：${relic.upside}`, tone: 'upside' },
              { text: `▼ 代价：${relic.downside}`, tone: 'downside' },
            ])
          : makeDetailContent([
              {
                text: `未解锁 · ${relic.name}：${relic.conditionLabel}${relic.progressLabel ? `（${relic.progressLabel}）` : ''}`,
              },
            ]);
        btn.title = infoDetail.tooltip;
        const canSelect =
          relic.unlocked && !isPreview && handlers?.onSelectStartingRelic !== undefined;
        if (!relic.unlocked) {
          btn.disabled = false;
          safeSetAttr(btn, 'aria-disabled', 'true');
        } else {
          btn.disabled = !canSelect;
          if (!canSelect) {
            safeSetAttr(btn, 'aria-disabled', 'true');
          }
        }
        const relicId = relic.id;
        const onInspect = (): void => {
          if (destroyed) return;
          setDetailContent(infoDetail, !relic.unlocked);
        };
        const onLeave = (): void => {
          if (destroyed) return;
          restoreDefaultDetail();
        };
        const onPickRelic = (): void => {
          if (destroyed) return;
          if (!relic.unlocked) {
            pinnedDetail = infoDetail;
            setDetailContent(infoDetail, true);
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          handlers?.onSelectStartingRelic?.(isRelicSelected ? null : relicId);
        };
        btn.addEventListener('mouseenter', onInspect);
        btn.addEventListener('focus', onInspect);
        btn.addEventListener('mouseleave', onLeave);
        btn.addEventListener('blur', onLeave);
        btn.addEventListener('click', onPickRelic);
        loadoutCleanupFns.push(() => {
          btn.removeEventListener('mouseenter', onInspect);
          btn.removeEventListener('focus', onInspect);
          btn.removeEventListener('mouseleave', onLeave);
          btn.removeEventListener('blur', onLeave);
          btn.removeEventListener('click', onPickRelic);
        });
        chips.appendChild(btn);
      }
      group.appendChild(chips);
      loadoutSectionEl.appendChild(group);
    }

    loadoutSectionEl.appendChild(detailEl);
    return true;
  }

  // =========================================================================
  // Right Column: Filterable Roster Grid & Unlock Conditions
  // =========================================================================
  function getOrCreateLockedRosterCard(
    starter: BaseCampStarterOptionView,
    dpr: number,
  ): LockedRosterCardEntry {
    const cacheKey = `${starter.speciesId}:locked`;
    const oppositeKey = `${starter.speciesId}:interactive`;
    const staleOpposite = rosterCardCache.get(oppositeKey);
    if (staleOpposite) {
      disposeRosterCardEntry(staleOpposite);
      rosterCardCache.delete(oppositeKey);
    }

    const safeClan = resolveSafeClanId(readOwnProp(starter, 'clan')) ?? 'unknown';
    const safeEl = resolveSafeElementId(readOwnProp(starter, 'element')) ?? 'unknown';
    const safeRarity = readOwnSafeStr(starter, 'rarity', 'common');
    const portraitKey = `${safeClan}:${safeEl}:${safeRarity}:${readOwnBool(starter, 'discovered') ? 'seen' : 'unseen'}:${dpr}`;
    const existing = rosterCardCache.get(cacheKey);
    if (existing && existing.kind === 'locked') {
      if (existing.dpr !== dpr || existing.portraitKey !== portraitKey) {
        drawStarterPortrait(existing.portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, true);
        existing.dpr = dpr;
        existing.portraitKey = portraitKey;
      }
      return existing;
    }

    const card = createEl('div', 'nc-starter-card nc-starter-card--locked');
    safeSetAttr(card, 'aria-disabled', 'true');
    if (card.dataset) {
      card.dataset.speciesId = starter.speciesId;
    }
    if (card.dataset) {
      card.dataset.starterState = 'locked';
    }

    const topRow = createEl('div', 'nc-starter-card-top');
    topRow.appendChild(createEl('span', 'nc-starter-badge nc-starter-badge--locked', '◇ 未解锁'));
    const habitatEl = createEl('span', 'nc-starter-habitat', readOwnSafeStr(starter, 'habitatLabel'));
    topRow.appendChild(habitatEl);
    card.appendChild(topRow);

    const bodyRow = createEl('div', 'nc-starter-card-main');
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon nc-starter-portrait');
    drawStarterPortrait(portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, true);
    bodyRow.appendChild(portraitCanvas);

    const info = createEl('div', 'nc-starter-info');
    const nameEl = createEl('strong', 'nc-starter-name', '');
    const metaEl = createEl('span', 'nc-starter-meta', '');
    info.appendChild(nameEl);
    info.appendChild(metaEl);
    bodyRow.appendChild(info);
    card.appendChild(bodyRow);

    const lockBox = createEl('div', 'nc-starter-lock-reason');
    const lockTextEl = createEl('span', 'nc-starter-lock-text', '');
    lockBox.appendChild(lockTextEl);
    card.appendChild(lockBox);

    const entry: LockedRosterCardEntry = {
      kind: 'locked',
      speciesId: starter.speciesId,
      el: card,
      habitatEl,
      portraitCanvas,
      dpr,
      portraitKey,
      nameEl,
      metaEl,
      lockBox,
      lockTextEl,
      lockProgressEl: null,
    };
    rosterCardCache.set(cacheKey, entry);
    return entry;
  }

  function getOrCreateInteractiveRosterCard(
    starter: BaseCampStarterOptionView,
    dpr: number,
  ): InteractiveRosterCardEntry {
    const cacheKey = `${starter.speciesId}:interactive`;
    const oppositeKey = `${starter.speciesId}:locked`;
    const staleOpposite = rosterCardCache.get(oppositeKey);
    if (staleOpposite) {
      disposeRosterCardEntry(staleOpposite);
      rosterCardCache.delete(oppositeKey);
    }

    const safeClan = resolveSafeClanId(readOwnProp(starter, 'clan')) ?? 'unknown';
    const safeEl = resolveSafeElementId(readOwnProp(starter, 'element')) ?? 'unknown';
    const safeRarity = readOwnSafeStr(starter, 'rarity', 'common');
    const portraitKey = `${safeClan}:${safeEl}:${safeRarity}:${dpr}`;
    const existing = rosterCardCache.get(cacheKey);
    if (existing && existing.kind === 'interactive') {
      if (existing.dpr !== dpr || existing.portraitKey !== portraitKey) {
        drawStarterPortrait(existing.portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, false);
        existing.dpr = dpr;
        existing.portraitKey = portraitKey;
      }
      return existing;
    }

    const btn = createEl('button', 'nc-starter-card');
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.speciesId = starter.speciesId;
    }

    const topRow = createEl('div', 'nc-starter-card-top');
    const badgeEl = createEl('span', 'nc-starter-badge', '');
    const habitatEl = createEl('span', 'nc-starter-habitat', readOwnSafeStr(starter, 'habitatLabel'));
    topRow.appendChild(badgeEl);
    topRow.appendChild(habitatEl);
    btn.appendChild(topRow);

    const bodyRow = createEl('div', 'nc-starter-card-main');
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon nc-starter-portrait');
    drawStarterPortrait(portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, false);
    bodyRow.appendChild(portraitCanvas);

    const info = createEl('div', 'nc-starter-info');
    const nameEl = createEl('strong', 'nc-starter-name', readOwnSafeStr(starter, 'name', starter.speciesId));
    const metaEl = createEl('span', 'nc-starter-meta', '');
    const statsEl = createEl('span', 'nc-starter-stats nc-num', '');
    info.appendChild(nameEl);
    info.appendChild(metaEl);
    info.appendChild(statsEl);
    bodyRow.appendChild(info);
    btn.appendChild(bodyRow);

    const actionHintEl = createEl('div', 'nc-starter-action-hint', '');
    btn.appendChild(actionHintEl);

    const speciesId = starter.speciesId;
    const onCardClick = (): void => {
      if (destroyed || btn.disabled || currentIsPreview) {
        return;
      }
      const toggle = handlers?.onToggleStarter;
      const swap = handlers?.onSwapStarter;
      if (currentView !== null) {
        const maxParty = resolveMaxPartySize(currentView);
        const visibleSelectedIds = resolveVisibleSelectedStarterIds(currentView);
        const alreadySelected = visibleSelectedIds.includes(speciesId);
        if (!alreadySelected && visibleSelectedIds.length >= maxParty) {
          const removeId = visibleSelectedIds[visibleSelectedIds.length - 1];
          if (removeId !== undefined && removeId !== speciesId) {
            if (swap !== undefined) {
              swap(removeId, speciesId);
              return;
            }
            if (toggle !== undefined) {
              toggle(removeId);
              if (!destroyed && openState && !currentIsPreview) {
                toggle(speciesId);
              }
            }
            return;
          }
        }
      }
      toggle?.(speciesId);
    };
    btn.addEventListener('click', onCardClick);

    const entry: InteractiveRosterCardEntry = {
      kind: 'interactive',
      speciesId,
      el: btn,
      badgeEl,
      habitatEl,
      portraitCanvas,
      dpr,
      portraitKey,
      nameEl,
      metaEl,
      statsEl,
      actionHintEl,
      dispose: () => btn.removeEventListener('click', onCardClick),
    };
    rosterCardCache.set(cacheKey, entry);
    return entry;
  }

  function renderRoster(
    view: BaseCampView,
    isPreview: boolean,
    precomputedStarters?: readonly BaseCampStarterOptionView[],
    precomputedVisibleSelectedIds?: readonly string[],
    precomputedStarterCounts?: EffectiveStarterCounts,
  ): boolean {
    const dpr = getHiDpiRatio();
    let starters: readonly BaseCampStarterOptionView[];
    let starterCounts: EffectiveStarterCounts;
    if (precomputedStarters !== undefined && precomputedStarterCounts !== undefined) {
      starters = precomputedStarters;
      starterCounts = precomputedStarterCounts;
    } else {
      const resolved = resolveSafeStarters(view);
      starters = precomputedStarters ?? resolved.starters;
      starterCounts =
        precomputedStarterCounts ??
        resolveEffectiveStarterCounts(view, starters, resolved.hadDuplicates);
    }
    const visibleSelectedIds =
      precomputedVisibleSelectedIds ?? resolveVisibleSelectedStarterIds(view, starters);
    const nextSig = computeRosterSignature(
      view,
      availabilityFilter,
      clanFilter,
      isPreview,
      dpr,
      starters,
      visibleSelectedIds,
      starterCounts,
    );
    if (nextSig === lastRosterSignature) {
      return false;
    }
    lastRosterSignature = nextSig;

    // Prune cached roster cards for species no longer present in the active snapshot
    if (rosterCardCache.size > 0) {
      const liveSpeciesIds = new Set<string>();
      for (const s of starters) {
        liveSpeciesIds.add(s.speciesId);
      }
      for (const [key, entry] of rosterCardCache) {
        if (!liveSpeciesIds.has(entry.speciesId)) {
          disposeRosterCardEntry(entry);
          rosterCardCache.delete(key);
        }
      }
    }

    const maxParty = resolveMaxPartySize(view);
    const isSquadFull = visibleSelectedIds.length >= maxParty;
    const lastSelectedId =
      isSquadFull && visibleSelectedIds.length > 0
        ? visibleSelectedIds[visibleSelectedIds.length - 1]
        : undefined;
    const lastSelectedStarter =
      lastSelectedId !== undefined
        ? (starters.find((s) => s.speciesId === lastSelectedId && readOwnStarterState(s) !== 'locked') ??
          starters.find((s) => s.speciesId === lastSelectedId))
        : undefined;
    const lastSlotNum = visibleSelectedIds.length;
    const lastSelectedName =
      lastSelectedStarter !== undefined ? readOwnSafeStr(lastSelectedStarter, 'name').trim() : '';
    const quickSwapHint =
      lastSelectedName.length > 0
        ? `点击替换 [${lastSlotNum}] ${lastSelectedName}`
        : '点击替换末位后排';

    const filtered = starters.filter((starter) => {
      const ownState = readOwnStarterState(starter);
      if (availabilityFilter === 'unlocked' && ownState === 'locked') {
        return false;
      }
      if (availabilityFilter === 'locked' && ownState !== 'locked') {
        return false;
      }
      if (clanFilter !== 'all' && resolveSafeClanId(readOwnProp(starter, 'clan')) !== clanFilter) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      for (const entry of rosterCardCache.values()) {
        if (entry.dpr !== dpr) {
          entry.portraitCanvas.width = 0;
          entry.portraitCanvas.height = 0;
          entry.dpr = 0;
          entry.portraitKey = '';
        }
      }
      if (emptyRosterEl === null) {
        emptyRosterEl = createEl(
          'div',
          'nc-basecamp-empty',
          '当前筛选条件下暂无夜兽，请切换状态或族系标签。',
        );
      }
      reconcileChildren(rosterGridEl, [emptyRosterEl]);
      queueRosterScrollCue();
      return true;
    }

    const desiredNodes: HTMLElement[] = [];
    const activeRosterEntries = new Set<CachedRosterCardEntry>();

    for (const starter of filtered) {
      if (readOwnStarterState(starter) === 'locked') {
        const entry = getOrCreateLockedRosterCard(starter, dpr);
        activeRosterEntries.add(entry);
        const lockCond = readOwnSafeStr(starter, 'unlockConditionLabel');
        const rawLockProgress = readOwnSafeStr(starter, 'unlockProgressLabel');
        const lockProgress = rawLockProgress.length > 0 ? rawLockProgress : null;
        const habitatLabel = readOwnSafeStr(starter, 'habitatLabel');
        const starterRole = readOwnSafeStr(starter, 'roleLabel');
        const starterName = readOwnSafeStr(starter, 'name', starter.speciesId);
        const isDiscovered = readOwnBool(starter, 'discovered');
        const fullTitle = lockProgress ? `${lockCond}（${lockProgress}）` : lockCond;
        entry.el.title = fullTitle;
        if (entry.el.dataset) {
          entry.el.dataset.starterState = 'locked';
        }
        entry.habitatEl.textContent = habitatLabel;
        entry.nameEl.textContent = isDiscovered ? starterName : '未知之兽';
        const lockedClanMeta = getSafeClanMeta(readOwnProp(starter, 'clan'));
        const lockedElementLabel = getSafeElementLabel(readOwnProp(starter, 'element'));
        entry.metaEl.textContent = isDiscovered
          ? `${lockedClanMeta.short} · ${lockedElementLabel}行 · ${starterRole}`
          : `${lockedClanMeta.name} · ${lockedElementLabel}行 · ${habitatLabel}`;
        entry.lockTextEl.textContent = lockCond;
        if (lockProgress !== null) {
          if (entry.lockProgressEl === null) {
            entry.lockProgressEl = createEl(
              'span',
              'nc-starter-lock-progress nc-num',
              lockProgress,
            );
            entry.lockBox.appendChild(entry.lockProgressEl);
          } else {
            entry.lockProgressEl.textContent = lockProgress;
            if (entry.lockProgressEl.parentNode !== entry.lockBox) {
              entry.lockBox.appendChild(entry.lockProgressEl);
            }
          }
        } else if (entry.lockProgressEl !== null && entry.lockProgressEl.parentNode === entry.lockBox) {
          detachNode(entry.lockProgressEl);
        }
        desiredNodes.push(entry.el);
        continue;
      }

      // Selected or Unlocked interactive starter button (patched in place)
      const entry = getOrCreateInteractiveRosterCard(starter, dpr);
      activeRosterEntries.add(entry);
      const visibleSlotIdx = visibleSelectedIds.indexOf(starter.speciesId);
      const visibleSlotNumber = visibleSlotIdx >= 0 ? visibleSlotIdx + 1 : null;
      const isSelected = visibleSlotNumber !== null;
      const isQuickSwap = !isSelected && isSquadFull;
      const classes = ['nc-starter-card'];
      if (isSelected) {
        classes.push('nc-starter-card--selected');
      } else {
        classes.push('nc-starter-card--unlocked');
        if (readOwnBool(starter, 'unlockedJustNow')) {
          classes.push('nc-starter-card--just-unlocked');
        }
        if (isQuickSwap) {
          classes.push('nc-starter-card--quick-swap');
        }
      }
      entry.el.className = classes.join(' ');
      if (entry.el.dataset) {
        entry.el.dataset.starterState = isSelected ? 'selected' : 'unlocked';
      }
      if (isQuickSwap) {
        if (entry.el.dataset) {
          entry.el.dataset.quickSwap = 'true';
        }
      } else {
        if (entry.el.dataset) {
          delete entry.el.dataset.quickSwap;
        }
      }
      safeSetAttr(entry.el, 'aria-pressed', String(isSelected));

      const isSoleSelected = isSelected && visibleSelectedIds.length <= 1;
      const canActivateCard = isQuickSwap
        ? handlers?.onSwapStarter !== undefined || handlers?.onToggleStarter !== undefined
        : handlers?.onToggleStarter !== undefined;
      const cardDisabled =
        isPreview ||
        !canActivateCard ||
        isSoleSelected;
      entry.el.disabled = cardDisabled;
      if (cardDisabled) {
        safeSetAttr(entry.el, 'aria-disabled', 'true');
      } else if (typeof entry.el.removeAttribute === 'function') {
        entry.el.removeAttribute('aria-disabled');
      }
      const starterName = readOwnSafeStr(starter, 'name', starter.speciesId);
      entry.el.title = isSoleSelected
        ? '出征底线（至少保留 1 只夜兽）'
        : isSelected
          ? `点击将「${starterName}」移出出征阵容`
          : isQuickSwap
            ? lastSelectedName.length > 0
              ? `阵容已满 ${visibleSelectedIds.length}/${maxParty}：点击用「${starterName}」替换 [${lastSlotNum}]「${lastSelectedName}」`
              : `阵容已满 ${visibleSelectedIds.length}/${maxParty}：点击用「${starterName}」替换末位后排`
            : `点击将「${starterName}」编入出征阵容`;

      let badgeText: string;
      let badgeClass: string;
      if (isSelected) {
        badgeText =
          visibleSlotNumber === 1 ||
          visibleSlotNumber === 2 ||
          visibleSlotNumber === 3
            ? CARD_SLOT_BADGES[visibleSlotNumber]
            : '已编入';
        badgeClass = 'nc-starter-badge nc-starter-badge--selected';
      } else if (readOwnBool(starter, 'unlockedJustNow')) {
        badgeText = '✦ 新解锁 · 可选';
        badgeClass = 'nc-starter-badge nc-starter-badge--just-unlocked';
      } else {
        badgeText = '✓ 可选';
        badgeClass = 'nc-starter-badge nc-starter-badge--unlocked';
      }
      entry.badgeEl.className = badgeClass;
      entry.badgeEl.textContent = badgeText;
      entry.habitatEl.textContent = readOwnSafeStr(starter, 'habitatLabel');
      entry.nameEl.textContent = starterName;
      const starterClanShort = getSafeClanMeta(readOwnProp(starter, 'clan')).short;
      const starterElementLabel = getSafeElementLabel(readOwnProp(starter, 'element'));
      entry.metaEl.textContent = `${starterClanShort} · ${starterElementLabel}行 · ${readOwnSafeStr(starter, 'roleLabel')}`;
      entry.statsEl.textContent = `血${readOwnSafeInt(starter, 'maxHp', 0)} 攻${readOwnSafeInt(starter, 'atk', 0)} 防${readOwnSafeInt(starter, 'def', 0)} 速${readOwnSafeInt(starter, 'spd', 0)}`;

      const actionHintText = isSoleSelected
        ? '出征底线（至少保留 1 只）'
        : isSelected
          ? '点击移出'
          : isQuickSwap
            ? quickSwapHint
            : '点击入队';
      entry.actionHintEl.textContent = actionHintText;
      safeSetAttr(
        entry.el,
        'aria-label',
        isSoleSelected
          ? `${starterName}，${badgeText}，出征底线，至少保留 1 只夜兽`
          : isSelected
            ? `${starterName}，${badgeText}，点击移出出征阵容`
            : `${starterName}，${starterClanShort}，${starterElementLabel}行，${actionHintText}`,
      );

      desiredNodes.push(entry.el);
    }

    // Zero stale-DPR backing stores on filtered-out cached cards (re-drawn in place when later revealed)
    for (const entry of rosterCardCache.values()) {
      if (!activeRosterEntries.has(entry) && entry.dpr !== dpr) {
        entry.portraitCanvas.width = 0;
        entry.portraitCanvas.height = 0;
        entry.dpr = 0;
        entry.portraitKey = '';
      }
    }

    reconcileChildren(rosterGridEl, desiredNodes);
    queueRosterScrollCue();
    return true;
  }

  // =========================================================================
  // Keyboard & Focus Trap
  // =========================================================================
  function hasHigherVisibleDialog(): boolean {
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== shell) {
        return true;
      }
    }
    if (typeof container.querySelectorAll === 'function') {
      const dialogs = container.querySelectorAll('[role="dialog"]');
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg || dlg === shell) {
          continue;
        }
        const hiddenAncestor = typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
    }
    return false;
  }

  function collectFocusableButtons(): HTMLElement[] {
    if (typeof shell.querySelectorAll === 'function') {
      const nodes = shell.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const out: HTMLElement[] = [];
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!node || node === shell || node.hidden) {
          continue;
        }
        const hiddenAncestor =
          typeof node.closest === 'function' ? node.closest('[hidden]') : null;
        if (hiddenAncestor !== null) {
          continue;
        }
        out.push(node);
      }
      return out;
    }
    // Fallback for minimal DOM stubs without querySelectorAll
    const fallback: HTMLElement[] = [];
    if (!chronicleBtn.hidden && !chronicleBtn.disabled) fallback.push(chronicleBtn);
    if (!codexBtn.hidden && !codexBtn.disabled) fallback.push(codexBtn);
    if (!harvestSection.hidden && !harvestSkipBtn.hidden && !harvestSkipBtn.disabled) {
      fallback.push(harvestSkipBtn);
    }
    if (!firstGuideEl.hidden && !firstGuideDismissBtn.hidden && !firstGuideDismissBtn.disabled) {
      fallback.push(firstGuideDismissBtn);
    }
    if (!startBtn.hidden && !startBtn.disabled) fallback.push(startBtn);
    if (!resetBtn.hidden && !resetBtn.disabled) fallback.push(resetBtn);
    return fallback;
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    if (!openState || destroyed || backdrop.hidden) {
      return;
    }
    if (hasHigherVisibleDialog()) {
      return;
    }

    if (event.key === 'Tab') {
      const focusables = collectFocusableButtons();
      if (focusables.length === 0) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        shell.focus?.();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const activeIdx = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIdx >= 0 || active === shell;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === shell) {
          event.preventDefault?.();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          last.focus?.();
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        first.focus?.();
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
      }
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.isComposing === true || event.key === 'Process') {
      return;
    }
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (isEditableTarget(active) || isEditableTarget(event.target)) {
      return;
    }

    if (event.code === 'KeyC' || event.key === 'c' || event.key === 'C') {
      if (handlers?.onOpenCodex !== undefined) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onOpenCodex();
        }
      }
      return;
    }

    if (event.code === 'KeyH' || event.key === 'h' || event.key === 'H') {
      if (handlers?.onOpenChronicle !== undefined) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onOpenChronicle();
        }
      }
      return;
    }

    if (event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter') {
      if (isButtonOrLinkElement(active) || isButtonOrLinkElement(event.target)) {
        return;
      }
      const keySelectedIds =
        currentView !== null ? resolveVisibleSelectedStarterIds(currentView) : [];
      if (
        !startBtn.disabled &&
        keySelectedIds.length > 0 &&
        handlers?.onStartRun !== undefined
      ) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onStartRun([...keySelectedIds]);
        }
      }
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
    window.addEventListener('resize', onWindowResize);
  }

  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  function update(view: BaseCampView | null, options?: BaseCampUpdateOptions): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (!isRecord(view)) {
      if (!wasOpen && closedCleaned) {
        return;
      }
      openState = false;
      closedCleaned = true;
      currentView = null;
      backdrop.hidden = true;
      availabilityFilter = 'all';
      clanFilter = 'all';
      syncFilterChipStates();
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      lastSquadSignature = null;
      lastLoadoutSignature = null;
      lastRosterSignature = null;
      firstGuideDismissed = false;
      firstGuideEl.hidden = true;
      firstGuideDismissBtn.disabled = true;
      firstGuideTextEl.textContent = '';
      clearHarvestDom();
      runCleanup(squadCleanupFns);
      runCleanup(loadoutCleanupFns);
      clearSquadCaches();
      clearElementChildren(squadSlotsEl);
      clearLoadoutRelicRefs();
      clearElementChildren(loadoutSectionEl);
      loadoutSectionEl.hidden = true;
      clearRosterCardCache();
      clearElementChildren(rosterGridEl);
      cancelRosterScrollRaf();
      detachRosterScrollListener();
      setRosterHasMoreBelow(false);
      return;
    }

    const isPreview = Boolean(options?.isPreview);
    const reducedMotion = Boolean(options?.reducedMotion);
    const instantReveal = isPreview || reducedMotion;

    openState = true;
    closedCleaned = false;
    currentView = view;
    currentIsPreview = isPreview;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }
    attachRosterScrollListener();

    // Compute canonical live starters, reconciled counts & visible selected squad IDs once per update()
    const { starters, hadDuplicates } = resolveSafeStarters(view);
    const starterCounts = resolveEffectiveStarterCounts(view, starters, hadDuplicates);
    const visibleSelectedIds = resolveVisibleSelectedStarterIds(view, starters);

    // Header stats & resonance meter (equality-guarded for 0-write idempotent updates)
    const runsAttempted = readOwnSafeInt(view, 'runsAttempted', 0);
    const runsCompleted = readOwnSafeInt(view, 'runsCompleted', 0);
    const bestFloor = readOwnSafeInt(view, 'bestFloor', 0);
    const nextCareerText = `已潜 ${runsAttempted} 局 · 通关 ${runsCompleted} 局 · 最高第 ${bestFloor} 层`;
    if (careerPillEl.textContent !== nextCareerText) {
      careerPillEl.textContent = nextCareerText;
    }

    const boundCount = readOwnSafeInt(view, 'codexBoundCount', 0);
    const totalSpecies = Math.max(1, readOwnSafeInt(view, 'codexTotalSpecies', 1));
    const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
    const bonusStr = formatBonusPct(readOwnProp(view, 'globalBonusPct'));
    const nextResonanceText = `兽谱 ${boundCount}/${totalSpecies} · 下局全员 +${bonusStr}%`;
    if (resonanceTextEl.textContent !== nextResonanceText) {
      resonanceTextEl.textContent = nextResonanceText;
    }
    const nextBonusSummary = readOwnSafeStr(view, 'globalBonusSummary');
    if (resonanceTextEl.title !== nextBonusSummary) {
      resonanceTextEl.title = nextBonusSummary;
    }
    const completionRatio = Math.max(0, Math.min(1, completionPct / 100));
    const nextCompletionStr = String(completionPct);
    if (safeGetAttr(resonanceTrack, 'aria-valuenow') !== nextCompletionStr) {
      safeSetAttr(resonanceTrack, 'aria-valuenow', nextCompletionStr);
    }
    const nextFillTransform = `scaleX(${completionRatio})`;
    if (resonanceFill.style && resonanceFill.style.transform !== nextFillTransform) {
      resonanceFill.style.transform = nextFillTransform;
    }

    const hasChronicle = handlers?.onOpenChronicle !== undefined;
    if (chronicleBtn.hidden !== !hasChronicle) {
      chronicleBtn.hidden = !hasChronicle;
    }
    if (chronicleBtn.disabled !== !hasChronicle) {
      chronicleBtn.disabled = !hasChronicle;
    }
    const hideCodex = handlers?.onOpenCodex === undefined;
    if (codexBtn.hidden !== hideCodex) {
      codexBtn.hidden = hideCodex;
    }

    // Embark & reset CTA states
    const hasSquad = visibleSelectedIds.length > 0;
    const hasStartHandler = handlers?.onStartRun !== undefined;
    const nextStartDisabled = !hasSquad || isPreview || !hasStartHandler;
    if (startBtn.disabled !== nextStartDisabled) {
      startBtn.disabled = nextStartDisabled;
    }
    const nextStartText = isPreview
      ? '预览模式 · 出征阵容展示'
      : hasSquad
        ? '[Enter] 提灯出征 · 第 1 层'
        : '请先编入至少 1 只夜兽';
    if (startBtn.textContent !== nextStartText) {
      startBtn.textContent = nextStartText;
    }
    const nextStartTip = formatStartBtnTooltip(
      visibleSelectedIds.length,
      resolveMaxPartySize(view),
      isPreview,
      hasStartHandler,
    );
    if (lastStartBtnTip !== nextStartTip) {
      startBtn.title = nextStartTip;
      safeSetAttr(startBtn, 'aria-label', `${nextStartText}：${nextStartTip}`);
      lastStartBtnTip = nextStartTip;
    }
    const hasResetHandler = handlers?.onResetDefaultSquad !== undefined;
    const nextResetDisabled = isPreview || !hasResetHandler;
    if (resetBtn.disabled !== nextResetDisabled) {
      resetBtn.disabled = nextResetDisabled;
    }
    const nextResetTip = formatResetBtnTooltip(isPreview, hasResetHandler);
    if (lastResetBtnTip !== nextResetTip) {
      resetBtn.title = nextResetTip;
      safeSetAttr(resetBtn, 'aria-label', `恢复默认阵容：${nextResetTip}`);
      lastResetBtnTip = nextResetTip;
    }

    // Roster summary & availability tab counts
    const nextRosterSummary = `已解锁 ${starterCounts.unlockedCount}/${starters.length} · 未解锁 ${starterCounts.lockedCount}`;
    if (rosterSummaryEl.textContent !== nextRosterSummary) {
      rosterSummaryEl.textContent = nextRosterSummary;
    }
    updateAvailabilityCounts(starters.length, starterCounts.unlockedCount, starterCounts.lockedCount);
    syncFilterChipStates();

    // Capture focused control identity before DOM reconciliation so keyboard focus never drops to body (R39 P2-10)
    type FocusKey =
      | { readonly kind: 'starter'; readonly speciesId: string }
      | { readonly kind: 'squad'; readonly action: string; readonly speciesId: string }
      | { readonly kind: 'difficulty'; readonly difficultyId: string }
      | { readonly kind: 'relic'; readonly relicId: string };
    let prevFocusKey: FocusKey | null = null;
    if (wasOpen && typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active !== null && typeof shell.contains === 'function' && shell.contains(active)) {
        const ds = active.dataset;
        if (ds?.difficultyId !== undefined) {
          prevFocusKey = { kind: 'difficulty', difficultyId: ds.difficultyId };
        } else if (ds?.relicId !== undefined) {
          prevFocusKey = { kind: 'relic', relicId: ds.relicId };
        } else if (ds?.action && ds?.speciesId) {
          prevFocusKey = { kind: 'squad', action: ds.action, speciesId: ds.speciesId };
        } else if (ds?.speciesId) {
          prevFocusKey = { kind: 'starter', speciesId: ds.speciesId };
        }
      }
    }

    // Render Harvest, First-Return Guide, Squad, Loadout (Difficulty & Starting Relic), and Roster
    const prevHarvestSig = lastHarvestSignature;
    renderHarvest(readOwnLastRun(view), instantReveal);
    const firstGuideChanged = syncFirstGuide(view, isPreview, starters, visibleSelectedIds);
    renderSquad(view, isPreview, starters, visibleSelectedIds);
    const loadoutRendered = renderLoadout(view, isPreview);
    if (loadoutRendered || lastHarvestSignature !== prevHarvestSig || firstGuideChanged || !wasOpen) {
      loadoutRelicScrollHintDirty = true;
    }
    const rosterRendered = renderRoster(
      view,
      isPreview,
      starters,
      visibleSelectedIds,
      starterCounts,
    );
    if (
      !rosterRendered &&
      (loadoutRendered || lastHarvestSignature !== prevHarvestSig || firstGuideChanged || !wasOpen)
    ) {
      queueRosterScrollCue(true);
    }

    if (!wasOpen && openState) {
      if (!startBtn.disabled) {
        startBtn.focus?.();
      } else {
        shell.focus?.();
      }
    } else if (prevFocusKey !== null && typeof document !== 'undefined') {
      const curActive = document.activeElement as HTMLElement | null;
      const focusLost =
        curActive === null ||
        !curActive.isConnected ||
        typeof shell.contains !== 'function' ||
        !shell.contains(curActive);
      if (focusLost && typeof shell.querySelectorAll === 'function') {
        const buttons = Array.from(shell.querySelectorAll('button')) as HTMLButtonElement[];
        const targetBtn = buttons.find((b) => {
          if (b.disabled || b.hidden) return false;
          if (prevFocusKey.kind === 'difficulty') {
            return b.dataset?.difficultyId === prevFocusKey.difficultyId;
          }
          if (prevFocusKey.kind === 'relic') {
            return b.dataset?.relicId === prevFocusKey.relicId;
          }
          if (prevFocusKey.kind === 'squad') {
            return (
              b.dataset?.action === prevFocusKey.action &&
              b.dataset?.speciesId === prevFocusKey.speciesId
            );
          }
          return (
            hasClass(b, 'nc-starter-card') &&
            b.dataset?.speciesId === prevFocusKey.speciesId
          );
        });
        if (targetBtn) {
          targetBtn.focus?.();
        } else if (!startBtn.disabled) {
          startBtn.focus?.();
        } else {
          shell.focus?.();
        }
      }
    }
  }

  function isOpen(): boolean {
    return openState && !destroyed;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    openState = false;
    currentView = null;
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
      window.removeEventListener('resize', onWindowResize);
    }
    cancelRosterScrollRaf();
    setRosterHasMoreBelow(false);
    detachRosterScrollListener();
    clearLoadoutRelicRefs();
    chronicleBtn.removeEventListener('click', onChronicleClick);
    codexBtn.removeEventListener('click', onCodexClick);
    startBtn.removeEventListener('click', onStartClick);
    resetBtn.removeEventListener('click', onResetClick);
    harvestCardsRow.removeEventListener('click', onHarvestCardsClick);
    harvestSkipBtn.removeEventListener('click', onHarvestSkipClick);
    firstGuideDismissBtn.removeEventListener('click', onFirstGuideDismissClick);
    firstGuideDismissed = false;
    lastStartBtnTip = null;
    lastResetBtnTip = null;
    firstGuideEl.hidden = true;
    firstGuideDismissBtn.disabled = true;
    firstGuideTextEl.textContent = '';
    runCleanup(dynamicCleanupFns);
    runCleanup(squadCleanupFns);
    runCleanup(loadoutCleanupFns);
    clearHarvestDom();
    clearSquadCaches();
    clearRosterCardCache();
    clearElementChildren(squadSlotsEl);
    clearElementChildren(loadoutSectionEl);
    clearElementChildren(rosterGridEl);
    detachNode(backdrop);
  }

  return { update, isOpen, destroy };
}
