/**
 * Standalone Accessible Run Chronicle & Cross-Device Backup Modal (夜行志与跨设备备份)
 * for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `MetaChronicleSummary` snapshots; zero game logic, zero RNG, zero direct storage writes.
 * - Renders 4 compact sections fitting 1280×720 (`max-width: 860px`, `max-height: calc(100% - 34px)`):
 *   1. Header (`❖ 夜行档案 · 跨局记录` / `夜行志与跨设备备份` / `[Esc] 关闭`)
 *   2. Overview Strip (4 metric tiles with strictly integer `Math.floor(winRateBp / 100)`%)
 *   3. Difficulty Mastery (3 equal cards: `常规夜行` / `灰烬深夜` / `渊夜试炼`)
 *   4. Recent 10 Runs Ledger (`recentRuns`) + Portable Backup (`NC1-...`) Panel
 * - Enforces capture-phase `Escape` / `Tab` / `Shift+Tab` trap respecting editable `<textarea>`/`<input>`
 *   focus, `defaultPrevented`, `repeat`, IME `isComposing`, flat string render signatures (zero
 *   serialization overhead, zero non-deterministic RNG), headless safety without `HTMLElement`, and clean `destroy()`.
 */

import {
  DIFFICULTY_IDS,
  MAX_CHRONICLE_FLOOR,
  type DifficultyId,
  type DifficultySummaryItem,
  type MetaBackupExportResult,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaChronicleSummary,
  type RunChronicleEntry,
} from '../save/chronicle';
import { isVisibleConnectedEditable } from './dialogLayering';

export type ChronicleImportCallbackResult =
  | { readonly ok: true; readonly mode: MetaBackupImportMode }
  | { readonly ok: false; readonly reason: string };

export interface ChronicleModalCallbacks {
  readonly onExportBackup?: () => MetaBackupExportResult;
  readonly onImportBackup?: (
    code: string,
    mode: MetaBackupImportMode,
  ) => ChronicleImportCallbackResult;
  readonly onClose?: () => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface ChronicleModalOpenOptions {
  readonly isPreview?: boolean;
  readonly speciesNameById?: ReadonlyMap<string, string>;
}

export interface ChronicleModalController {
  readonly root: HTMLElement;
  open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void;
  update(summary: MetaChronicleSummary | null, options?: ChronicleModalOpenOptions): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = Object.freeze({ preventScroll: true });

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function isDocumentRootElement(value: unknown): boolean {
  if (typeof document === 'undefined' || value === null || value === undefined) {
    return false;
  }
  try {
    if (value === document.body) {
      return true;
    }
  } catch {
    // Ignore restricted/throwing document.body getter and continue checking documentElement.
  }
  try {
    return value === document.documentElement;
  } catch {
    return false;
  }
}

function isNodeInside(root: HTMLElement, target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === root) {
    return true;
  }
  try {
    if (typeof root.contains === 'function') {
      return root.contains(target as Node);
    }
  } catch {
    // Minimal headless stubs or cross-realm targets may not inherit DOM Node; fall back to parentNode traversal.
  }
  const visited = new Set<unknown>();
  let cur: unknown;
  try {
    cur = (target as { readonly parentNode?: unknown }).parentNode ?? null;
  } catch {
    return false;
  }
  let depth = 0;
  while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
    if (cur === root) {
      return true;
    }
    if (visited.has(cur)) {
      break;
    }
    visited.add(cur);
    try {
      cur = (cur as { readonly parentNode?: unknown }).parentNode ?? null;
    } catch {
      return false;
    }
    depth += 1;
  }
  return false;
}

function focusElementSafely(target: FocusableLike | null | undefined): boolean {
  if (target === null || target === undefined) {
    return false;
  }
  try {
    if (typeof target.focus !== 'function') {
      return false;
    }
    if (target.isConnected === false) {
      return false;
    }
    if (typeof document !== 'undefined' && (document.activeElement as unknown) === target) {
      return false;
    }
  } catch {
    return false;
  }
  try {
    target.focus(FOCUS_NO_SCROLL_OPTIONS);
    return true;
  } catch {
    try {
      target.focus();
      return true;
    } catch {
      return false;
    }
  }
}

function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  const list = (el as { readonly children?: ArrayLike<Element> | null }).children;
  if (list == null || typeof list.length !== 'number') {
    return;
  }
  while (list.length > 0) {
    const prevLen = list.length;
    const child = list[prevLen - 1];
    if (!child) {
      break;
    }
    if (typeof child.remove === 'function') {
      child.remove();
    }
    if (list.length >= prevLen && typeof el.removeChild === 'function') {
      el.removeChild(child);
    }
    if (list.length >= prevLen) {
      break;
    }
  }
}

type BackupStatusTone = 'idle' | 'ok' | 'error';

const DIFFICULTY_LABELS: Readonly<Record<DifficultyId, string>> = {
  standard: '常规夜行',
  ashen: '灰烬深夜',
  abyssal: '渊夜试炼',
};

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';
const MAX_CHRONICLE_DIFFICULTIES = 16;
const MAX_CHRONICLE_RECENT_RUNS = 64;
const MAX_CHRONICLE_PARTY_SPECIES = 16;
const SAFE_PROP_THREW = Symbol('SAFE_PROP_THREW');
const BACKUP_PLACEHOLDER_LIVE = '粘贴 NC1-... 跨设备备份码...';
const BACKUP_PLACEHOLDER_PREVIEW = '预览模式已锁定备份码导入与导出（切换正式存档后可用）';
const BACKUP_STATUS_IDLE =
  '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。';

function isSafeRecord(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeArray(value: unknown): value is readonly unknown[] {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeBoundedLength(arr: readonly unknown[], maxLen: number): number {
  try {
    const raw = arr.length;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return 0;
    }
    return raw > maxLen ? maxLen : Math.floor(raw);
  } catch {
    return 0;
  }
}

function safeHasIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return false;
  }
}

function readPropStrict(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return SAFE_PROP_THREW;
  }
}

function safeMapGetString(
  map: ReadonlyMap<string, string> | undefined,
  key: string,
): string | undefined {
  if (map == null || typeof map !== 'object') {
    return undefined;
  }
  try {
    const getFn = (map as { readonly get?: unknown }).get;
    if (typeof getFn !== 'function') {
      return undefined;
    }
    const val = (getFn as (k: string) => unknown).call(map, key);
    return typeof val === 'string' && val.length > 0 ? val : undefined;
  } catch {
    return undefined;
  }
}

function readChronicleOptionsSafe(options: unknown): {
  readonly hasIsPreview: boolean;
  readonly isPreview: boolean;
  readonly hasSpeciesMap: boolean;
  readonly speciesNameById: ReadonlyMap<string, string> | undefined;
} {
  if (!isSafeRecord(options)) {
    return {
      hasIsPreview: false,
      isPreview: false,
      hasSpeciesMap: false,
      speciesNameById: undefined,
    };
  }
  const rawPreview = readPropStrict(options, 'isPreview');
  const hasIsPreview = rawPreview !== SAFE_PROP_THREW && rawPreview !== undefined;
  const isPreview = hasIsPreview ? Boolean(rawPreview) : false;

  const rawMap = readPropStrict(options, 'speciesNameById');
  let hasSpeciesMap = false;
  let speciesNameById: ReadonlyMap<string, string> | undefined;
  if (rawMap !== SAFE_PROP_THREW && rawMap !== undefined) {
    hasSpeciesMap = true;
    if (rawMap !== null && typeof rawMap === 'object') {
      try {
        if (typeof (rawMap as { readonly get?: unknown }).get === 'function') {
          speciesNameById = rawMap as ReadonlyMap<string, string>;
        }
      } catch {
        speciesNameById = undefined;
      }
    }
  }
  return { hasIsPreview, isPreview, hasSpeciesMap, speciesNameById };
}

let nextChronicleTitleId = 1;

function isFocusableLike(value: unknown): value is FocusableLike {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    return typeof (value as FocusableLike).focus === 'function';
  } catch {
    return false;
  }
}

function setDatasetValue(el: HTMLElement, key: string, value: string): void {
  let wroteDataset = false;
  try {
    const ds = (el as { readonly dataset?: Record<string, string | undefined> | null }).dataset;
    if (ds != null && typeof ds === 'object') {
      ds[key] = value;
      wroteDataset = true;
    }
  } catch {
    wroteDataset = false;
  }
  if (!wroteDataset) {
    const attrName = `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
    try {
      el.setAttribute?.(attrName, value);
    } catch {
      // Ignore restricted DOM setAttribute errors.
    }
  }
}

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

function setClassFlag(el: HTMLElement, token: string, enabled: boolean): void {
  const list = (el as { readonly classList?: DOMTokenList }).classList;
  if (list && typeof list.toggle === 'function') {
    list.toggle(token, enabled);
    return;
  }
  const tokens = (typeof el.className === 'string' ? el.className : '')
    .split(/\s+/)
    .filter(Boolean);
  if (enabled) {
    if (!tokens.includes(token)) {
      tokens.push(token);
      el.className = tokens.join(' ');
    }
  } else if (tokens.includes(token)) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function removeAttributeSafe(el: HTMLElement, name: string): void {
  if (typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
  }
}

function safeNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function winRateBpToPct(winRateBp: unknown): number {
  if (typeof winRateBp !== 'number' || !Number.isFinite(winRateBp) || winRateBp <= 0) {
    return 0;
  }
  return Math.min(100, Math.floor(Math.floor(winRateBp) / 100));
}

function fastestTurnsSig(turns: unknown): string {
  if (typeof turns !== 'number' || !Number.isFinite(turns) || turns < 0) {
    return 'none';
  }
  return String(Math.floor(turns));
}

function formatTurnsLabel(turns: unknown): string {
  if (typeof turns !== 'number' || !Number.isFinite(turns) || turns < 0) {
    return '尚无通关';
  }
  return `${Math.floor(turns)} 回合`;
}

export function formatDifficultyLabel(difficultyId: string): string {
  if (typeof difficultyId !== 'string') return '';
  if (difficultyId === 'standard') return DIFFICULTY_LABELS.standard;
  if (difficultyId === 'ashen') return DIFFICULTY_LABELS.ashen;
  if (difficultyId === 'abyssal' || difficultyId === 'abyss') return DIFFICULTY_LABELS.abyssal;
  return difficultyId;
}

export function formatBackupExportError(reason: string): string {
  if (reason === 'oversized') {
    return '导出失败：档案体量超出备份码上限。';
  }
  if (reason === 'invalid_meta') {
    return '导出失败：当前跨局档案校验异常，暂无法生成备份码。';
  }
  return '导出失败：暂无法生成跨设备备份码。';
}

export function formatBackupImportError(
  reason: MetaBackupImportErrorReason | string,
): string {
  const safeReason = typeof reason === 'string' ? reason : '';
  switch (safeReason) {
    case 'empty':
    case '':
      return '请先粘贴 NC1-... 跨设备备份码后再导入。';
    case 'oversized':
      return '导入失败：备份码长度超出上限，请确认未粘贴多余内容。';
    case 'invalid_format':
      return '导入失败：备份码格式无效，应为 NC1-校验码-数据 三段结构。';
    case 'unsupported_version':
      return '导入失败：不支持该备份码版本，请使用对应版本导入。';
    case 'checksum_mismatch':
      return '导入失败：防篡改校验未通过，请核对备份码是否完整无误。';
    case 'invalid_payload':
      return '导入失败：备份码数据段已损坏或无法解码。';
    case 'invalid_meta':
      return '导入失败：备份档案未通过完整性校验，已拒绝写入。';
    case 'storage_unavailable':
      return '导入失败：本地存储不可用（可能处于隐私模式），无法保存。';
    case 'existing_meta_unreadable':
      return '导入失败：本地现有存档无法读取，请改用「覆盖导入」。';
    case 'quota_or_write_error':
      return '导入失败：本地存储空间不足或写入受限，请稍后重试。';
    default:
      return `导入失败：备份码校验未通过（${safeReason}）。`;
  }
}

interface NormalizedChronicleRun {
  readonly runNumber: number;
  readonly outcome: 'victory' | 'defeat' | '';
  readonly difficulty: string;
  readonly maxFloor: number;
  readonly maxFloors: number;
  readonly turns: number;
  readonly defeatedCount: number;
  readonly bondedCount: number;
  readonly partyNames: readonly string[];
  readonly defeatCause: string | null;
}

interface NormalizedChronicleSummary {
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
  readonly recentRuns: readonly NormalizedChronicleRun[];
}

function resolveSpeciesName(
  speciesId: string,
  speciesNameById?: ReadonlyMap<string, string>,
): string {
  const mapped = safeMapGetString(speciesNameById, speciesId);
  return mapped !== undefined ? mapped : speciesId;
}

function resolveDifficultyItem(
  difficulties: readonly DifficultySummaryItem[],
  difficulty: DifficultyId,
): DifficultySummaryItem {
  const limit = safeBoundedLength(difficulties, MAX_CHRONICLE_DIFFICULTIES);
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(difficulties, i)) {
      continue;
    }
    const item = difficulties[i];
    if (!item) {
      continue;
    }
    if (
      item.difficulty === difficulty ||
      (difficulty === 'abyssal' && (item.difficulty as string) === 'abyss')
    ) {
      return item;
    }
  }
  return {
    difficulty,
    unlocked: difficulty === 'standard',
    cleared: false,
    runs: 0,
    victories: 0,
    winRateBp: 0,
    currentStreak: 0,
    bestStreak: 0,
    bestFloor: 0,
    fastestVictoryTurns: null,
  };
}

const MAX_CHRONICLE_TRIM_SCAN = 1024;
const MAX_CHRONICLE_BACKUP_LEN = 65_536;

function isChronicleWsCode(code: number): boolean {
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

function boundedChronicleTrim(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_CHRONICLE_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isChronicleWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isChronicleWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function normalizeChronicleSummary(
  raw: unknown,
  speciesNameById?: ReadonlyMap<string, string>,
): NormalizedChronicleSummary | null {
  if (!isSafeRecord(raw)) {
    return null;
  }
  const rawTotalRuns = readPropStrict(raw, 'totalRuns');
  const rawTotalVictories = readPropStrict(raw, 'totalVictories');
  const rawWinRateBp = readPropStrict(raw, 'winRateBp');
  const rawBestFloor = readPropStrict(raw, 'bestFloor');
  const rawBestWinStreak = readPropStrict(raw, 'bestWinStreak');
  const rawCurrentBestStreak = readPropStrict(raw, 'currentBestStreak');
  const rawFastestVictoryTurns = readPropStrict(raw, 'fastestVictoryTurns');
  const rawClearedDifficultyCount = readPropStrict(raw, 'clearedDifficultyCount');
  const rawTotalDifficultyCount = readPropStrict(raw, 'totalDifficultyCount');
  const rawDifficulties = readPropStrict(raw, 'difficulties');
  const rawRecentRuns = readPropStrict(raw, 'recentRuns');

  if (
    rawTotalRuns === SAFE_PROP_THREW ||
    rawTotalVictories === SAFE_PROP_THREW ||
    rawWinRateBp === SAFE_PROP_THREW ||
    rawBestFloor === SAFE_PROP_THREW ||
    rawBestWinStreak === SAFE_PROP_THREW ||
    rawCurrentBestStreak === SAFE_PROP_THREW ||
    rawFastestVictoryTurns === SAFE_PROP_THREW ||
    rawClearedDifficultyCount === SAFE_PROP_THREW ||
    rawTotalDifficultyCount === SAFE_PROP_THREW ||
    rawDifficulties === SAFE_PROP_THREW ||
    rawRecentRuns === SAFE_PROP_THREW
  ) {
    return null;
  }

  const difficulties: DifficultySummaryItem[] = [];
  if (isSafeArray(rawDifficulties)) {
    const diffLimit = safeBoundedLength(rawDifficulties, MAX_CHRONICLE_DIFFICULTIES);
    for (let i = 0; i < diffLimit; i += 1) {
      if (!safeHasIndex(rawDifficulties, i)) {
        continue;
      }
      const rawItem = readPropStrict(rawDifficulties, String(i));
      if (rawItem === SAFE_PROP_THREW || !isSafeRecord(rawItem)) {
        continue;
      }
      const dId = readPropStrict(rawItem, 'difficulty');
      const dUnlocked = readPropStrict(rawItem, 'unlocked');
      const dCleared = readPropStrict(rawItem, 'cleared');
      const dRuns = readPropStrict(rawItem, 'runs');
      const dVictories = readPropStrict(rawItem, 'victories');
      const dWinRateBp = readPropStrict(rawItem, 'winRateBp');
      const dCurStreak = readPropStrict(rawItem, 'currentStreak');
      const dBestStreak = readPropStrict(rawItem, 'bestStreak');
      const dBestFloor = readPropStrict(rawItem, 'bestFloor');
      const dFastest = readPropStrict(rawItem, 'fastestVictoryTurns');
      if (
        dId === SAFE_PROP_THREW ||
        dUnlocked === SAFE_PROP_THREW ||
        dCleared === SAFE_PROP_THREW ||
        dRuns === SAFE_PROP_THREW ||
        dVictories === SAFE_PROP_THREW ||
        dWinRateBp === SAFE_PROP_THREW ||
        dCurStreak === SAFE_PROP_THREW ||
        dBestStreak === SAFE_PROP_THREW ||
        dBestFloor === SAFE_PROP_THREW ||
        dFastest === SAFE_PROP_THREW
      ) {
        continue;
      }
      if (typeof dId !== 'string' || dId.length === 0) {
        continue;
      }
      difficulties.push({
        difficulty: dId as DifficultyId,
        unlocked: Boolean(dUnlocked),
        cleared: Boolean(dCleared),
        runs: safeNonNegInt(dRuns),
        victories: safeNonNegInt(dVictories),
        winRateBp: typeof dWinRateBp === 'number' && Number.isFinite(dWinRateBp) ? dWinRateBp : 0,
        currentStreak: safeNonNegInt(dCurStreak),
        bestStreak: safeNonNegInt(dBestStreak),
        bestFloor: safeNonNegInt(dBestFloor),
        fastestVictoryTurns:
          typeof dFastest === 'number' && Number.isFinite(dFastest) && dFastest >= 0
            ? Math.floor(dFastest)
            : null,
      });
    }
  }

  const recentRuns: NormalizedChronicleRun[] = [];
  if (isSafeArray(rawRecentRuns)) {
    const runLimit = safeBoundedLength(rawRecentRuns, MAX_CHRONICLE_RECENT_RUNS);
    for (let i = 0; i < runLimit; i += 1) {
      if (!safeHasIndex(rawRecentRuns, i)) {
        continue;
      }
      const rawRun = readPropStrict(rawRecentRuns, String(i));
      if (rawRun === SAFE_PROP_THREW || !isSafeRecord(rawRun)) {
        continue;
      }
      const rNum = readPropStrict(rawRun, 'runNumber');
      const rOutcome = readPropStrict(rawRun, 'outcome');
      const rDiff = readPropStrict(rawRun, 'difficulty');
      const rMaxFloor = readPropStrict(rawRun, 'maxFloor');
      const rMaxFloors = readPropStrict(rawRun, 'maxFloors');
      const rTurns = readPropStrict(rawRun, 'turns');
      const rDefeated = readPropStrict(rawRun, 'defeatedCount');
      const rBonded = readPropStrict(rawRun, 'bondedCount');
      const rParty = readPropStrict(rawRun, 'partySpeciesIds');
      const rDeathCause = readPropStrict(rawRun, 'deathCause');
      const rFinalFoe = readPropStrict(rawRun, 'finalFoeSpeciesId');

      if (
        rNum === SAFE_PROP_THREW &&
        rOutcome === SAFE_PROP_THREW &&
        rDiff === SAFE_PROP_THREW &&
        rMaxFloor === SAFE_PROP_THREW
      ) {
        continue;
      }

      const outcome: 'victory' | 'defeat' | '' =
        rOutcome === 'victory' ? 'victory' : rOutcome === 'defeat' ? 'defeat' : '';
      const difficulty = typeof rDiff === 'string' ? rDiff : '';
      const safeFloor = Math.max(1, safeNonNegInt(rMaxFloor));
      const maxFloors =
        typeof rMaxFloors === 'number' && Number.isFinite(rMaxFloors) && rMaxFloors >= 1
          ? Math.max(safeFloor, Math.floor(rMaxFloors))
          : Math.max(safeFloor, MAX_CHRONICLE_FLOOR);

      const partyNames: string[] = [];
      if (rParty !== SAFE_PROP_THREW && isSafeArray(rParty)) {
        const partyLimit = safeBoundedLength(rParty, MAX_CHRONICLE_PARTY_SPECIES);
        for (let j = 0; j < partyLimit; j += 1) {
          if (!safeHasIndex(rParty, j)) {
            continue;
          }
          const rawId = readPropStrict(rParty, String(j));
          if (typeof rawId === 'string' && rawId.length > 0) {
            partyNames.push(resolveSpeciesName(rawId, speciesNameById));
          }
        }
      }

      let defeatCause: string | null = null;
      if (outcome === 'defeat') {
        const trimmedCause = boundedChronicleTrim(rDeathCause, 128);
        if (trimmedCause.length > 0) {
          defeatCause = safeMapGetString(speciesNameById, trimmedCause) ?? trimmedCause;
        } else {
          const trimmedFoe = boundedChronicleTrim(rFinalFoe, 128);
          if (trimmedFoe.length > 0) {
            defeatCause = resolveSpeciesName(trimmedFoe, speciesNameById);
          }
        }
      }

      recentRuns.push({
        runNumber: safeNonNegInt(rNum),
        outcome,
        difficulty,
        maxFloor: safeFloor,
        maxFloors,
        turns: safeNonNegInt(rTurns),
        defeatedCount: safeNonNegInt(rDefeated),
        bondedCount: safeNonNegInt(rBonded),
        partyNames,
        defeatCause,
      });
    }
  }

  return {
    totalRuns: safeNonNegInt(rawTotalRuns),
    totalVictories: safeNonNegInt(rawTotalVictories),
    winRateBp:
      typeof rawWinRateBp === 'number' && Number.isFinite(rawWinRateBp) ? rawWinRateBp : 0,
    bestFloor: safeNonNegInt(rawBestFloor),
    bestWinStreak: safeNonNegInt(rawBestWinStreak),
    currentBestStreak: safeNonNegInt(rawCurrentBestStreak),
    fastestVictoryTurns:
      typeof rawFastestVictoryTurns === 'number' &&
      Number.isFinite(rawFastestVictoryTurns) &&
      rawFastestVictoryTurns >= 0
        ? Math.floor(rawFastestVictoryTurns)
        : null,
    clearedDifficultyCount: safeNonNegInt(rawClearedDifficultyCount),
    totalDifficultyCount: safeNonNegInt(rawTotalDifficultyCount),
    difficulties,
    recentRuns,
  };
}

function buildChronicleSignature(
  summary: NormalizedChronicleSummary,
  isPreview: boolean,
): string {
  const parts: string[] = [
    isPreview ? '1' : '0',
    String(summary.totalRuns),
    String(summary.totalVictories),
    String(winRateBpToPct(summary.winRateBp)),
    String(summary.bestFloor),
    String(summary.bestWinStreak),
    String(summary.currentBestStreak),
    fastestTurnsSig(summary.fastestVictoryTurns),
    String(summary.clearedDifficultyCount),
    String(summary.totalDifficultyCount),
  ];

  for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
    const diff = DIFFICULTY_IDS[i]!;
    const item = resolveDifficultyItem(summary.difficulties, diff);
    parts.push(
      `${SIG_GROUP}${diff}${SIG_RECORD}${item.unlocked ? '1' : '0'}${SIG_RECORD}${item.cleared ? '1' : '0'}` +
        `${SIG_RECORD}${safeNonNegInt(item.runs)}${SIG_RECORD}${safeNonNegInt(item.victories)}` +
        `${SIG_RECORD}${winRateBpToPct(item.winRateBp)}${SIG_RECORD}${safeNonNegInt(item.bestStreak)}` +
        `${SIG_RECORD}${fastestTurnsSig(item.fastestVictoryTurns)}`,
    );
  }

  const recentRuns = summary.recentRuns;
  parts.push(`${SIG_GROUP}${recentRuns.length}`);
  for (let i = 0; i < recentRuns.length; i += 1) {
    const run = recentRuns[i]!;
    parts.push(
      `${SIG_RECORD}${run.runNumber}${SIG_FIELD}${run.outcome}${SIG_FIELD}${run.difficulty}` +
        `${SIG_FIELD}${run.maxFloor}/${run.maxFloors}${SIG_FIELD}${run.turns}` +
        `${SIG_FIELD}${run.defeatedCount}${SIG_FIELD}${run.bondedCount}` +
        `${SIG_FIELD}${run.partyNames.join(',')}${SIG_FIELD}${run.defeatCause ?? ''}`,
    );
  }

  return parts.join(SIG_FIELD);
}

export function mountChronicleModal(
  container: HTMLElement,
  callbacks: ChronicleModalCallbacks,
): ChronicleModalController {
  let destroyed = false;
  let openState = false;
  let currentSummary: NormalizedChronicleSummary | null = null;
  let currentIsPreview = false;
  let currentSpeciesNameById: ReadonlyMap<string, string> | undefined;
  let lastRenderSignature: string | null = null;
  let lastBackupControlsPreview: boolean | null = null;
  let previouslyFocused: FocusableLike | null = null;
  let backupAsyncSeq = 0;
  let currentBackupStatusTone: BackupStatusTone = 'idle';

  const MAX_DIALOG_SCAN = 256;

  const getActiveElementSafe = (): unknown => {
    if (typeof document === 'undefined') {
      return null;
    }
    try {
      return document.activeElement ?? null;
    } catch {
      return null;
    }
  };

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    if (typeof window === 'undefined' || window === null || typeof window.getComputedStyle !== 'function') {
      return null;
    }
    try {
      return window.getComputedStyle(el as Element) ?? null;
    } catch {
      return null;
    }
  };

  const isNonElementNode = (node: unknown): boolean => {
    if (typeof node !== 'object' || node === null) {
      return true;
    }
    if (typeof document !== 'undefined' && node === document) {
      return true;
    }
    try {
      const candidate = node as { readonly nodeType?: unknown };
      return typeof candidate.nodeType === 'number' && candidate.nodeType !== 1;
    } catch {
      return false;
    }
  };

  const getNextParent = (node: unknown): unknown => {
    if (typeof node !== 'object' || node === null) {
      return null;
    }
    const candidate = node as {
      readonly parentElement?: unknown;
      readonly parentNode?: unknown;
    };
    try {
      if (candidate.parentElement !== undefined) {
        return candidate.parentElement;
      }
    } catch {
      // Fall back to parentNode when parentElement getter throws on restricted stubs.
    }
    try {
      return candidate.parentNode ?? null;
    } catch {
      return null;
    }
  };

  const getInlineStyleSafe = (el: unknown): unknown => {
    if (typeof el !== 'object' || el === null) {
      return null;
    }
    try {
      return (el as { readonly style?: unknown }).style ?? null;
    } catch {
      return null;
    }
  };

  const readStylePropSafe = (
    style: unknown,
    prop: 'display' | 'visibility' | 'zIndex' | 'position',
  ): unknown => {
    if (typeof style !== 'object' || style === null) {
      return undefined;
    }
    try {
      return (style as Readonly<Record<string, unknown>>)[prop];
    } catch {
      return undefined;
    }
  };

  const isFlexOrGridDisplay = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return normalized.includes('flex') || normalized.includes('grid');
  };

  const isCssWideKeyword = (value: string): boolean =>
    value === 'inherit' ||
    value === 'initial' ||
    value === 'unset' ||
    value === 'revert' ||
    value === 'revert-layer';

  const isStaticPositionIgnoringZIndex = (
    el: unknown,
    inlineStyle: unknown,
    computedStyle: CSSStyleDeclaration | null | undefined,
  ): boolean => {
    const inlinePosRaw = readStylePropSafe(inlineStyle, 'position');
    const inlinePos =
      typeof inlinePosRaw === 'string' ? inlinePosRaw.trim().toLowerCase() : '';
    let isStatic = false;
    if (inlinePos === 'static') {
      isStatic = true;
    } else if (inlinePos === '' || isCssWideKeyword(inlinePos)) {
      const resolvedComputed =
        computedStyle !== undefined ? computedStyle : getComputedStyleSafe(el);
      const computedPosRaw = readStylePropSafe(resolvedComputed, 'position');
      const computedPos =
        typeof computedPosRaw === 'string' ? computedPosRaw.trim().toLowerCase() : '';
      isStatic = computedPos === 'static';
    }
    if (!isStatic) {
      return false;
    }
    const parent = getNextParent(el);
    if (isNonElementNode(parent)) {
      return true;
    }
    const parentInlineRaw = readStylePropSafe(getInlineStyleSafe(parent), 'display');
    const parentInline =
      typeof parentInlineRaw === 'string' ? parentInlineRaw.trim().toLowerCase() : '';
    if (parentInline !== '' && !isCssWideKeyword(parentInline)) {
      return !isFlexOrGridDisplay(parentInline);
    }
    const parentComputed = getComputedStyleSafe(parent);
    return !isFlexOrGridDisplay(readStylePropSafe(parentComputed, 'display'));
  };

  const isHiddenStyleValues = (style: unknown): boolean => {
    const displayRaw = readStylePropSafe(style, 'display');
    if (typeof displayRaw === 'string' && displayRaw.trim().toLowerCase() === 'none') {
      return true;
    }
    const visibilityRaw = readStylePropSafe(style, 'visibility');
    if (typeof visibilityRaw === 'string') {
      const normalized = visibilityRaw.trim().toLowerCase();
      if (normalized === 'hidden' || normalized === 'collapse') {
        return true;
      }
    }
    return false;
  };

  const isNodeDetached = (el: unknown): boolean => {
    try {
      if ((el as { readonly isConnected?: unknown }).isConnected !== false) {
        return false;
      }
    } catch {
      return false;
    }
    const seen = new Set<unknown>();
    let cur: unknown = getNextParent(el);
    let depth = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      if (typeof document !== 'undefined' && cur === document) {
        return false;
      }
      try {
        if ((cur as { readonly nodeType?: unknown }).nodeType === 9) {
          return false;
        }
        if ((cur as { readonly isConnected?: unknown }).isConnected === true) {
          return false;
        }
      } catch {
        // Ignore throwing getters on restricted stubs.
      }
      cur = getNextParent(cur);
      depth += 1;
    }
    return true;
  };

  const isElementVisible = (el: unknown): boolean => {
    try {
      if (isNonElementNode(el) || isNodeDetached(el)) {
        return false;
      }
      const start = el as {
        readonly closest?: (selector: string) => unknown;
      };
      try {
        if (typeof start.closest === 'function' && start.closest('[hidden]') != null) {
          return false;
        }
      } catch {
        // Ignore restricted/proxy DOM closest() errors and continue ancestor walk.
      }
      const visitedInline = new Set<unknown>();
      let cur: unknown = el;
      let depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (isNonElementNode(cur) || visitedInline.has(cur)) {
          break;
        }
        visitedInline.add(cur);
        depth += 1;
        const candidate = cur as {
          readonly hidden?: unknown;
          readonly getAttribute?: (name: string) => string | null;
        };
        try {
          if (candidate.hidden === true) {
            return false;
          }
        } catch {
          // Ignore restricted/proxy DOM hidden getter errors.
        }
        try {
          if (typeof candidate.getAttribute === 'function') {
            if (
              candidate.getAttribute('aria-hidden') === 'true' ||
              candidate.getAttribute('hidden') != null
            ) {
              return false;
            }
          }
        } catch {
          // Ignore restricted DOM getAttribute() errors.
        }
        if (isHiddenStyleValues(getInlineStyleSafe(cur))) {
          return false;
        }
        cur = getNextParent(cur);
      }
      const visitedComputed = new Set<unknown>();
      cur = el;
      depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (isNonElementNode(cur) || visitedComputed.has(cur)) {
          break;
        }
        visitedComputed.add(cur);
        depth += 1;
        const computed = getComputedStyleSafe(cur);
        if (computed !== null && isHiddenStyleValues(computed)) {
          return false;
        }
        cur = getNextParent(cur);
      }
      return true;
    } catch {
      return false;
    }
  };

  const parseEffectiveZIndex = (raw: unknown): number | null => {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed !== '' && trimmed.toLowerCase() !== 'auto') {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
    return null;
  };

  const getEffectiveZIndex = (el: unknown, stopAt: unknown): number | null => {
    try {
      const visited = new Set<unknown>();
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (
          (stopAt !== null && stopAt !== undefined && cur === stopAt) ||
          isNonElementNode(cur) ||
          visited.has(cur)
        ) {
          break;
        }
        visited.add(cur);
        depth += 1;
        const inlineStyle = getInlineStyleSafe(cur);
        let computed: CSSStyleDeclaration | null | undefined = undefined;
        let parsed = parseEffectiveZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        if (parsed === null) {
          computed = getComputedStyleSafe(cur);
          parsed = parseEffectiveZIndex(readStylePropSafe(computed, 'zIndex'));
        }
        if (parsed !== null && !isStaticPositionIgnoringZIndex(cur, inlineStyle, computed)) {
          outermost = parsed;
        }
        cur = getNextParent(cur);
      }
      return outermost;
    } catch {
      return null;
    }
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
    try {
      const ancestors = new Set<unknown>();
      let cur: unknown = a;
      let depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (isNonElementNode(cur) || ancestors.has(cur)) {
          break;
        }
        ancestors.add(cur);
        depth += 1;
        cur = getNextParent(cur);
      }
      const visitedB = new Set<unknown>();
      cur = b;
      depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (isNonElementNode(cur) || visitedB.has(cur)) {
          break;
        }
        if (ancestors.has(cur)) {
          return cur;
        }
        visitedB.add(cur);
        depth += 1;
        cur = getNextParent(cur);
      }
      return null;
    } catch {
      return null;
    }
  };

  const captureShouldRestoreFocusBeforeClose = (): boolean => {
    try {
      if (typeof document === 'undefined') {
        return true;
      }
      const active: unknown = getActiveElementSafe();
      return active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
    } catch {
      return false;
    }
  };

  const canRestorePreviousFocusBeforeClose = (): boolean => {
    const target = previouslyFocused;
    if (target === null) {
      return false;
    }
    try {
      return (
        !isDocumentRootElement(target) &&
        captureShouldRestoreFocusBeforeClose() &&
        isElementVisible(target)
      );
    } catch {
      return false;
    }
  };

  const blurIfInsideModal = (): void => {
    const active = getActiveElementSafe();
    if (active !== null && isNodeInside(backdrop, active)) {
      try {
        (active as { readonly blur?: () => void }).blur?.();
      } catch {
        // Ignore restricted/detached DOM blur errors.
      }
    }
  };

  const restoreFocus = (shouldRestore: boolean): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (shouldRestore && target !== null) {
      try {
        focusElementSafely(target);
      } catch {
        // Ignore restricted/detached DOM focus errors.
      }
    }
    blurIfInsideModal();
  };

  // =========================================================================
  // Static Skeleton DOM
  // =========================================================================
  const backdrop = createEl('div', 'nc-chronicle-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-chronicle-title-${nextChronicleTitleId++}`;
  const dialog = createEl('section', 'nc-chronicle-card nc-panel-frame');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.tabIndex = -1;

  // 1. Header
  const header = createEl('header', 'nc-chronicle-header');
  const titleGroup = createEl('div', 'nc-chronicle-title-group');
  const eyebrowEl = createEl('span', 'nc-chronicle-eyebrow', '❖ 夜行档案 · 跨局记录');
  const titleEl = createEl('h2', 'nc-chronicle-title', '夜行志与跨设备备份');
  titleEl.id = titleId;
  titleGroup.appendChild(eyebrowEl);
  titleGroup.appendChild(titleEl);

  const closeBtn = createEl('button', 'nc-btn nc-chronicle-close-btn', '[Esc] 关闭');
  closeBtn.type = 'button';
  setDatasetValue(closeBtn, 'action', 'close');
  closeBtn.setAttribute('aria-label', '关闭夜行志与跨设备备份');

  header.appendChild(titleGroup);
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  // 2. Overview Strip (4 compact metric tiles)
  const overviewEl = createEl('section', 'nc-chronicle-overview');
  overviewEl.setAttribute('aria-label', '跨局总览');

  const buildOverviewTile = (
    labelText: string,
    modifier?: string,
  ): { readonly tile: HTMLDivElement; readonly valueEl: HTMLDivElement } => {
    const tile = createEl(
      'div',
      modifier ? `nc-chronicle-stat ${modifier}` : 'nc-chronicle-stat',
    );
    tile.appendChild(createEl('span', 'nc-chronicle-stat-label', labelText));
    const valueEl = createEl('div', 'nc-chronicle-stat-val nc-num', '');
    tile.appendChild(valueEl);
    return { tile, valueEl };
  };

  const runsTile = buildOverviewTile('通关 / 总潜行 · 胜率', 'nc-chronicle-stat--amber');
  const floorTile = buildOverviewTile('最高深入');
  const streakTile = buildOverviewTile('最佳连胜');
  const fastestTile = buildOverviewTile('最快通关');
  overviewEl.appendChild(runsTile.tile);
  overviewEl.appendChild(floorTile.tile);
  overviewEl.appendChild(streakTile.tile);
  overviewEl.appendChild(fastestTile.tile);
  dialog.appendChild(overviewEl);

  // 3. Difficulty Mastery (3 equal cards)
  const diffSection = createEl('section', 'nc-chronicle-section');
  diffSection.setAttribute('aria-label', '难度专精');
  const diffSectionHead = createEl('div', 'nc-chronicle-section-head');
  diffSectionHead.appendChild(createEl('h3', 'nc-chronicle-section-title', '难度专精'));
  const diffCountEl = createEl('span', 'nc-chronicle-section-meta nc-num', '0/3 已通关');
  diffSectionHead.appendChild(diffCountEl);
  const diffGridEl = createEl('div', 'nc-chronicle-diff-grid');
  diffSection.appendChild(diffSectionHead);
  diffSection.appendChild(diffGridEl);
  dialog.appendChild(diffSection);

  // 4a. Recent 10 Runs Ledger
  const ledgerSection = createEl('section', 'nc-chronicle-section nc-chronicle-ledger-section');
  ledgerSection.setAttribute('aria-label', '近期夜行记录');
  const ledgerHead = createEl('div', 'nc-chronicle-section-head');
  ledgerHead.appendChild(createEl('h3', 'nc-chronicle-section-title', '近期夜行录'));
  const ledgerCountEl = createEl('span', 'nc-chronicle-section-meta nc-num', '近 0 / 10 局');
  ledgerHead.appendChild(ledgerCountEl);
  const ledgerEl = createEl('div', 'nc-chronicle-ledger');
  ledgerEl.tabIndex = -1;
  ledgerEl.setAttribute('role', 'region');
  ledgerEl.setAttribute('aria-label', '近期夜行记录列表');
  ledgerSection.appendChild(ledgerHead);
  ledgerSection.appendChild(ledgerEl);
  dialog.appendChild(ledgerSection);

  // 4b. Portable Backup (NC1-...) Panel
  const backupSection = createEl('section', 'nc-chronicle-section nc-chronicle-backup');
  backupSection.setAttribute('aria-label', '跨设备存档备份');
  const backupHead = createEl('div', 'nc-chronicle-section-head');
  backupHead.appendChild(createEl('h3', 'nc-chronicle-section-title', '跨设备备份码（NC1）'));
  backupHead.appendChild(createEl('span', 'nc-chronicle-section-meta', '防篡改校验 · 本地导入导出'));
  backupSection.appendChild(backupHead);

  const previewNoticeEl = createEl(
    'p',
    'nc-chronicle-preview-notice',
    '预览模式：跨设备备份码导出与导入已禁用，切换正式存档后即可使用。',
  );
  previewNoticeEl.hidden = true;
  backupSection.appendChild(previewNoticeEl);

  const backupInput = createEl('textarea', 'nc-chronicle-backup-input nc-num');
  backupInput.rows = 2;
  backupInput.placeholder = BACKUP_PLACEHOLDER_LIVE;
  backupInput.setAttribute('aria-label', '跨设备备份码输入框');
  backupInput.setAttribute('spellcheck', 'false');
  backupInput.setAttribute('autocomplete', 'off');
  backupSection.appendChild(backupInput);

  const backupActions = createEl('div', 'nc-chronicle-backup-actions');
  const exportBtn = createEl(
    'button',
    'nc-btn nc-btn--amber nc-chronicle-export-btn',
    '生成并复制备份码',
  );
  exportBtn.type = 'button';
  setDatasetValue(exportBtn, 'action', 'export-backup');

  const importMergeBtn = createEl(
    'button',
    'nc-btn nc-chronicle-import-merge-btn',
    '合并导入（保留更高进度）',
  );
  importMergeBtn.type = 'button';
  setDatasetValue(importMergeBtn, 'action', 'import-merge');

  const importReplaceBtn = createEl(
    'button',
    'nc-btn nc-chronicle-import-replace-btn',
    '⚠ 覆盖导入',
  );
  importReplaceBtn.type = 'button';
  setDatasetValue(importReplaceBtn, 'action', 'import-replace');
  importReplaceBtn.title = '危险操作：将用备份码完全替换当前本地存档进度（不可撤销）';
  importReplaceBtn.setAttribute('aria-label', '警告：覆盖导入（将完全替换当前本地存档）');
  importReplaceBtn.setAttribute(
    'aria-description',
    '此操作会用粘贴的备份码完全覆盖当前本地进度，若需保留更高进度请改用合并导入。',
  );

  backupActions.appendChild(exportBtn);
  backupActions.appendChild(importMergeBtn);
  backupActions.appendChild(importReplaceBtn);
  backupSection.appendChild(backupActions);

  const backupStatusEl = createEl(
    'div',
    'nc-chronicle-backup-status nc-chronicle-backup-status--idle',
    BACKUP_STATUS_IDLE,
  );
  backupStatusEl.setAttribute('role', 'status');
  backupStatusEl.setAttribute('aria-live', 'polite');
  backupSection.appendChild(backupStatusEl);

  dialog.appendChild(backupSection);
  backdrop.appendChild(dialog);

  // =========================================================================
  // Backup Status & Actions
  // =========================================================================
  const setBackupStatus = (message: string, tone: BackupStatusTone): void => {
    currentBackupStatusTone = tone;
    backupStatusEl.textContent = message;
    setClassFlag(backupStatusEl, 'nc-chronicle-backup-status--idle', tone === 'idle');
    setClassFlag(backupStatusEl, 'nc-chronicle-backup-status--ok', tone === 'ok');
    setClassFlag(backupStatusEl, 'nc-chronicle-backup-status--error', tone === 'error');
    backupStatusEl.hidden = currentIsPreview && tone !== 'error';
  };

  const readChronicleCb = <K extends keyof ChronicleModalCallbacks>(
    key: K,
  ): ChronicleModalCallbacks[K] | undefined => {
    try {
      const fn = callbacks?.[key];
      return typeof fn === 'function' ? fn : undefined;
    } catch {
      return undefined;
    }
  };

  const syncBackupControls = (isPreview: boolean): void => {
    const hasExport = readChronicleCb('onExportBackup') !== undefined;
    const hasImport = readChronicleCb('onImportBackup') !== undefined;
    if (
      lastBackupControlsPreview === isPreview &&
      exportBtn.disabled === (isPreview || !hasExport) &&
      importMergeBtn.disabled === (isPreview || !hasImport)
    ) {
      return;
    }
    lastBackupControlsPreview = isPreview;
    previewNoticeEl.hidden = !isPreview;
    backupStatusEl.hidden = isPreview && currentBackupStatusTone !== 'error';
    setClassFlag(backupSection, 'nc-chronicle-backup--preview-locked', isPreview);
    backupInput.disabled = isPreview;
    backupInput.readOnly = isPreview;
    if (isPreview) {
      backupInput.setAttribute('aria-disabled', 'true');
    } else if (typeof backupInput.removeAttribute === 'function') {
      backupInput.removeAttribute('aria-disabled');
    } else {
      backupInput.setAttribute('aria-disabled', 'false');
    }
    backupInput.placeholder = isPreview ? BACKUP_PLACEHOLDER_PREVIEW : BACKUP_PLACEHOLDER_LIVE;
    exportBtn.disabled = isPreview || !hasExport;
    importMergeBtn.disabled = isPreview || !hasImport;
    importReplaceBtn.disabled = isPreview || !hasImport;
  };

  const handleExportClick = (): void => {
    const exportFn = readChronicleCb('onExportBackup');
    if (destroyed || !openState || currentIsPreview || exportFn === undefined) {
      return;
    }
    backupAsyncSeq += 1;
    const seq = backupAsyncSeq;
    let res: unknown;
    try {
      res = Reflect.apply(exportFn, callbacks, []);
    } catch {
      setBackupStatus(formatBackupExportError('invalid_meta'), 'error');
      return;
    }
    if (!isSafeRecord(res)) {
      setBackupStatus(formatBackupExportError('invalid_meta'), 'error');
      return;
    }
    const rawOk = readPropStrict(res, 'ok');
    if (rawOk === SAFE_PROP_THREW || rawOk !== true) {
      const rawReason = readPropStrict(res, 'reason');
      const safeReason =
        rawReason !== SAFE_PROP_THREW && typeof rawReason === 'string' && rawReason.length > 0
          ? rawReason
          : 'invalid_meta';
      setBackupStatus(formatBackupExportError(safeReason), 'error');
      return;
    }
    const rawCode = readPropStrict(res, 'code');
    if (rawCode === SAFE_PROP_THREW || typeof rawCode !== 'string' || rawCode.length === 0) {
      setBackupStatus(formatBackupExportError('invalid_meta'), 'error');
      return;
    }
    backupInput.value = rawCode;
    try {
      backupInput.select?.();
    } catch {
      // Ignore headless/restricted input selection errors.
    }

    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as { readonly clipboard?: { readonly writeText?: (text: string) => unknown } })
        : undefined;
    const writeText = nav?.clipboard?.writeText;
    if (typeof writeText === 'function') {
      try {
        const maybePromise = writeText.call(nav?.clipboard, rawCode);
        if (
          maybePromise !== null &&
          typeof maybePromise === 'object' &&
          typeof (maybePromise as PromiseLike<unknown>).then === 'function'
        ) {
          setBackupStatus('已生成 NC1 备份码，正在复制至剪贴板…', 'ok');
          (maybePromise as PromiseLike<unknown>).then(
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus('已生成 NC1 备份码（已复制至剪贴板）', 'ok');
              }
            },
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus('已生成 NC1 备份码，请手动全选复制', 'ok');
              }
            },
          );
          return;
        }
        setBackupStatus('已生成 NC1 备份码（已复制至剪贴板）', 'ok');
        return;
      } catch {
        setBackupStatus('已生成 NC1 备份码，请手动全选复制', 'ok');
        return;
      }
    }
    setBackupStatus('已生成 NC1 备份码，请手动全选复制', 'ok');
  };

  const handleImport = (mode: MetaBackupImportMode): void => {
    const importFn = readChronicleCb('onImportBackup');
    if (destroyed || !openState || currentIsPreview || importFn === undefined) {
      return;
    }
    backupAsyncSeq += 1;
    const rawCode = boundedChronicleTrim(backupInput.value, MAX_CHRONICLE_BACKUP_LEN);
    if (rawCode.length === 0) {
      setBackupStatus(formatBackupImportError('empty'), 'error');
      const soundFn = readChronicleCb('onUiSound');
      if (soundFn !== undefined) Reflect.apply(soundFn, callbacks, ['focus']);
      return;
    }
    let res: unknown;
    try {
      res = Reflect.apply(importFn, callbacks, [rawCode, mode]);
    } catch {
      setBackupStatus(formatBackupImportError('invalid_format'), 'error');
      return;
    }
    if (!isSafeRecord(res)) {
      setBackupStatus(formatBackupImportError('invalid_format'), 'error');
      return;
    }
    const rawOk = readPropStrict(res, 'ok');
    if (rawOk === SAFE_PROP_THREW || rawOk !== true) {
      const rawReason = readPropStrict(res, 'reason');
      const safeReason =
        rawReason !== SAFE_PROP_THREW && typeof rawReason === 'string' && rawReason.length > 0
          ? rawReason
          : 'invalid_format';
      setBackupStatus(formatBackupImportError(safeReason), 'error');
      return;
    }
    const rawMode = readPropStrict(res, 'mode');
    const resolvedMode: MetaBackupImportMode =
      rawMode === 'merge' || rawMode === 'replace' ? rawMode : mode;
    if (resolvedMode === 'merge') {
      setBackupStatus('已合并导入备份码，更高进度与夜行记录已保留。', 'ok');
    } else {
      setBackupStatus('已覆盖导入备份码，当前档案已同步完成。', 'ok');
    }
  };

  const onImportMergeClick = (): void => {
    handleImport('merge');
  };

  const onImportReplaceClick = (): void => {
    handleImport('replace');
  };

  // =========================================================================
  // Rendering
  // =========================================================================
  const buildDifficultyCard = (item: DifficultySummaryItem): HTMLDivElement => {
    const stateMod = item.cleared
      ? 'nc-chronicle-diff-card--cleared'
      : item.unlocked
        ? 'nc-chronicle-diff-card--unlocked'
        : 'nc-chronicle-diff-card--locked';
    const card = createEl('div', `nc-chronicle-diff-card ${stateMod}`);
    setDatasetValue(card, 'difficulty', item.difficulty);

    const head = createEl('div', 'nc-chronicle-diff-head');
    head.appendChild(createEl('span', 'nc-chronicle-diff-name', formatDifficultyLabel(item.difficulty)));

    const statusText = item.cleared ? '✓ 已通关' : item.unlocked ? '▸ 已解锁' : '⊘ 未解锁';
    const statusMod = item.cleared
      ? 'nc-chronicle-diff-status--cleared'
      : item.unlocked
        ? 'nc-chronicle-diff-status--unlocked'
        : 'nc-chronicle-diff-status--locked';
    head.appendChild(createEl('span', `nc-chronicle-diff-status ${statusMod}`, statusText));
    card.appendChild(head);

    const metrics = createEl('div', 'nc-chronicle-diff-metrics nc-num');
    const safeRuns = safeNonNegInt(item.runs);
    const safeWins = safeNonNegInt(item.victories);
    const winRatePct = winRateBpToPct(item.winRateBp);
    const safeBestStreak = safeNonNegInt(item.bestStreak);

    const row1 = createEl('div', 'nc-chronicle-diff-row');
    row1.appendChild(createEl('span', 'nc-chronicle-diff-key', '胜率 / 场次'));
    row1.appendChild(
      createEl('span', 'nc-chronicle-diff-val', `${winRatePct}%（${safeWins}/${safeRuns}）`),
    );

    const row2 = createEl('div', 'nc-chronicle-diff-row');
    row2.appendChild(createEl('span', 'nc-chronicle-diff-key', '最佳连胜'));
    row2.appendChild(createEl('span', 'nc-chronicle-diff-val', `${safeBestStreak} 连胜`));

    const row3 = createEl('div', 'nc-chronicle-diff-row');
    row3.appendChild(createEl('span', 'nc-chronicle-diff-key', '最快回合'));
    row3.appendChild(
      createEl('span', 'nc-chronicle-diff-val', formatTurnsLabel(item.fastestVictoryTurns)),
    );

    metrics.appendChild(row1);
    metrics.appendChild(row2);
    metrics.appendChild(row3);
    card.appendChild(metrics);
    return card;
  };

  const buildRunRow = (entry: NormalizedChronicleRun): HTMLDivElement => {
    const isVictory = entry.outcome === 'victory';
    const row = createEl(
      'div',
      `nc-chronicle-run-row ${isVictory ? 'nc-chronicle-run-row--victory' : 'nc-chronicle-run-row--defeat'}`,
    );

    const top = createEl('div', 'nc-chronicle-run-top');
    top.appendChild(
      createEl(
        'span',
        `nc-chronicle-outcome ${isVictory ? 'nc-chronicle-outcome--victory' : 'nc-chronicle-outcome--defeat'}`,
        isVictory ? '◆ 凯旋' : '✕ 止步',
      ),
    );
    top.appendChild(
      createEl('span', 'nc-chronicle-diff-tag', formatDifficultyLabel(entry.difficulty)),
    );

    const stats = createEl('div', 'nc-chronicle-run-stats nc-num');
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `第 ${entry.maxFloor}/${entry.maxFloors} 层`));
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `${entry.turns} 回合`));
    stats.appendChild(
      createEl('span', 'nc-chronicle-run-chip', `胜 ${entry.defeatedCount} 战`),
    );
    stats.appendChild(
      createEl('span', 'nc-chronicle-run-chip nc-chronicle-run-chip--jade', `新契 +${entry.bondedCount}`),
    );
    top.appendChild(stats);
    row.appendChild(top);

    const detail = createEl('div', 'nc-chronicle-run-detail');
    const partyNames =
      entry.partyNames.length > 0 ? entry.partyNames.join(' · ') : '未记录';
    detail.appendChild(createEl('span', 'nc-chronicle-run-party', `阵容：${partyNames}`));

    if (entry.defeatCause !== null) {
      detail.appendChild(createEl('span', 'nc-chronicle-run-cause', `止步于：${entry.defeatCause}`));
    }
    row.appendChild(detail);

    return row;
  };

  const renderSummary = (
    summary: NormalizedChronicleSummary,
    isPreview: boolean,
  ): void => {
    const signature = buildChronicleSignature(summary, isPreview);
    if (signature === lastRenderSignature) {
      return;
    }
    syncBackupControls(isPreview);

    const totalRuns = summary.totalRuns;
    const totalVictories = summary.totalVictories;
    const winRatePct = winRateBpToPct(summary.winRateBp);
    const bestFloor = summary.bestFloor;
    const bestWinStreak = summary.bestWinStreak;

    runsTile.valueEl.textContent = `${totalVictories} / ${totalRuns} · ${winRatePct}%`;
    floorTile.valueEl.textContent = `第 ${bestFloor} 层`;
    if (bestFloor > 0) {
      floorTile.valueEl.title = '';
      removeAttributeSafe(floorTile.tile, 'role');
      removeAttributeSafe(floorTile.tile, 'aria-label');
    } else {
      floorTile.valueEl.title = '尚无潜行记录';
      floorTile.tile.setAttribute('role', 'group');
      floorTile.tile.setAttribute('aria-label', '最高深入：尚无记录');
    }
    streakTile.valueEl.textContent = `${bestWinStreak} 连胜`;
    fastestTile.valueEl.textContent = formatTurnsLabel(summary.fastestVictoryTurns);

    const clearedCount = summary.clearedDifficultyCount;
    const totalDiffCount = Math.max(DIFFICULTY_IDS.length, summary.totalDifficultyCount);
    diffCountEl.textContent = `${clearedCount}/${totalDiffCount} 已通关`;

    clearElementChildren(diffGridEl);
    for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
      const diff = DIFFICULTY_IDS[i]!;
      const item = resolveDifficultyItem(summary.difficulties, diff);
      diffGridEl.appendChild(buildDifficultyCard(item));
    }

    const validRecentRuns = summary.recentRuns;
    ledgerCountEl.textContent = `近 ${validRecentRuns.length} / 10 局`;
    ledgerEl.tabIndex = validRecentRuns.length > 0 ? 0 : -1;
    clearElementChildren(ledgerEl);
    if (validRecentRuns.length === 0) {
      ledgerEl.appendChild(
        createEl('p', 'nc-chronicle-empty', '尚无归档夜行记录，完成一局后将自动刻录。'),
      );
    } else {
      for (let i = 0; i < validRecentRuns.length; i += 1) {
        ledgerEl.appendChild(buildRunRow(validRecentRuns[i]!));
      }
    }
    lastRenderSignature = signature;
  };

  // =========================================================================
  // Keyboard Defense-in-Depth & Focus Trap
  // =========================================================================
  const getModalFocusables = (): readonly HTMLElement[] => {
    const out: HTMLElement[] = [];
    if (!closeBtn.disabled && !closeBtn.hidden) {
      out.push(closeBtn);
    }
    if (ledgerEl.tabIndex >= 0 && !ledgerEl.hidden) {
      out.push(ledgerEl);
    }
    const backupCandidates: readonly (HTMLButtonElement | HTMLTextAreaElement)[] = [
      backupInput,
      exportBtn,
      importMergeBtn,
      importReplaceBtn,
    ];
    for (let i = 0; i < backupCandidates.length; i += 1) {
      const el = backupCandidates[i];
      if (el && !el.disabled && !el.hidden) {
        out.push(el);
      }
    }
    return out;
  };

  function hasHigherOpenDialog(allowSameZEarlierActive = false): boolean {
    try {
      const active = getActiveElementSafe();
      let activeDialog: HTMLElement | null = null;
      if (active !== null && typeof active === 'object') {
        try {
          const candidate = active as { readonly closest?: (selector: string) => unknown };
          if (typeof candidate.closest === 'function') {
            activeDialog =
              (candidate.closest('[role="dialog"]') as HTMLElement | null | undefined) ?? null;
          }
        } catch {
          activeDialog = null;
        }
      }

      type DialogRelation =
        | { readonly kind: 'nested'; readonly otherAbove: boolean }
        | { readonly kind: 'sibling'; readonly selfZ: number; readonly otherZ: number };

      const compareAgainstDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): DialogRelation => {
        const lca = findLowestCommonAncestor(dialog, other);
        if (lca === other) {
          const selfRelZ = getEffectiveZIndex(dialog, lca) ?? 0;
          return { kind: 'nested', otherAbove: selfRelZ < 0 };
        }
        if (lca === dialog) {
          const otherRelZ = getEffectiveZIndex(other, lca) ?? 0;
          return { kind: 'nested', otherAbove: otherRelZ >= 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        return {
          kind: 'sibling',
          selfZ: getEffectiveZIndex(dialog, stopBoundary) ?? 0,
          otherZ: getEffectiveZIndex(other, stopBoundary) ?? 0,
        };
      };

      const scanDialogList = (
        root: unknown,
        fallbackBoundary: unknown,
      ): {
        readonly foundSelf: boolean;
        readonly selfIdx: number;
        readonly activeDialogIdx: number;
        readonly snapshot: readonly (HTMLElement | undefined)[];
        readonly boundary: unknown;
      } | null => {
        if (root === null || root === undefined || typeof root !== 'object') {
          return null;
        }
        let dialogs: ArrayLike<Element> | null | undefined = null;
        try {
          const qsa = (
            root as { readonly querySelectorAll?: (selector: string) => ArrayLike<Element> }
          ).querySelectorAll;
          if (typeof qsa === 'function') {
            dialogs = qsa.call(root, '[role="dialog"]');
          }
        } catch {
          dialogs = null;
        }
        if (dialogs === null || dialogs === undefined) {
          return null;
        }
        let rawLength: unknown = 0;
        try {
          rawLength = dialogs.length;
        } catch {
          rawLength = 0;
        }
        const scanLen =
          typeof rawLength === 'number' && Number.isFinite(rawLength) && rawLength > 0
            ? Math.min(Math.floor(rawLength), MAX_DIALOG_SCAN)
            : 0;
        let selfIdx = -1;
        let activeDialogIdx = -1;
        const snapshot: Array<HTMLElement | undefined> = [];
        for (let i = 0; i < scanLen; i += 1) {
          let dlg: HTMLElement | undefined;
          try {
            dlg = dialogs[i] as HTMLElement | undefined;
          } catch {
            dlg = undefined;
          }
          snapshot.push(dlg);
          if (!dlg) {
            continue;
          }
          if (dlg === dialog) {
            selfIdx = i;
          }
          if (activeDialog !== null && dlg === activeDialog) {
            activeDialogIdx = i;
          }
        }
        return {
          foundSelf: selfIdx >= 0,
          selfIdx,
          activeDialogIdx,
          snapshot,
          boundary: fallbackBoundary,
        };
      };

      const docScan =
        typeof document !== 'undefined' && document !== null
          ? scanDialogList(document, null)
          : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : scanDialogList(container, container);

      if (scan !== null && scan.foundSelf) {
        let activeDialogRel: DialogRelation | null = null;
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === dialog || !isElementVisible(dlg)) {
            continue;
          }
          const rel = compareAgainstDialog(dlg, scan.boundary);
          if (i === scan.activeDialogIdx) {
            activeDialogRel = rel;
          }
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else {
            const selfWinsSameZ = allowSameZEarlierActive && activeDialog === dialog && rel.otherZ > 0;
            if (
              rel.otherZ > rel.selfZ ||
              (rel.otherZ === rel.selfZ && i > scan.selfIdx && !selfWinsSameZ)
            ) {
              return true;
            }
          }
        }
        if (activeDialog !== null && activeDialog !== dialog) {
          if (scan.activeDialogIdx < 0) {
            if (isElementVisible(activeDialog)) {
              const rel = compareAgainstDialog(activeDialog, null);
              if (rel.kind === 'nested') {
                return rel.otherAbove;
              }
              return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
            }
          } else if (allowSameZEarlierActive && activeDialogRel !== null) {
            if (activeDialogRel.kind === 'nested') {
              return activeDialogRel.otherAbove;
            }
            if (
              activeDialogRel.otherZ > activeDialogRel.selfZ ||
              (activeDialogRel.otherZ === activeDialogRel.selfZ && activeDialogRel.otherZ > 0)
            ) {
              return true;
            }
          }
        }
        return false;
      }
      if (activeDialog !== null && activeDialog !== dialog && isElementVisible(activeDialog)) {
        const rel = compareAgainstDialog(activeDialog, null);
        if (rel.kind === 'nested') {
          return rel.otherAbove;
        }
        return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
      }
      return false;
    } catch {
      return false;
    }
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || event.defaultPrevented) {
      return;
    }
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
      return;
    }

    const code = event.code ?? '';
    const key = event.key ?? '';
    const isTab = key === 'Tab' || code === 'Tab';
    const isEscape = key === 'Escape' || code === 'Escape';
    if (!isTab && !isEscape) {
      return;
    }
    if (hasHigherOpenDialog(true)) {
      return;
    }

    if (isTab) {
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        focusElementSafely(dialog);
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = getActiveElementSafe();
      const activeIndex = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIndex >= 0 || active === dialog;
      let targetEl: HTMLElement | null = null;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === dialog) {
          event.preventDefault();
          focusElementSafely(last);
          targetEl = last;
        } else {
          targetEl = focusables[activeIndex - 1] ?? null;
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        focusElementSafely(first);
        targetEl = first;
      } else {
        targetEl = active === dialog ? first : (focusables[activeIndex + 1] ?? null);
      }
      if (targetEl !== null && (focusables.length > 1 || targetEl !== active)) {
        const soundFn = readChronicleCb('onUiSound');
        if (soundFn !== undefined) Reflect.apply(soundFn, callbacks, ['focus']);
      }
      return;
    }

    if (isEscape) {
      const active = getActiveElementSafe();
      const insideBackupInput = event.target === backupInput || active === backupInput;
      if (insideBackupInput) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          try {
            backupInput.blur?.();
          } catch {
            // Ignore restricted DOM blur errors.
          }
          focusElementSafely(closeBtn);
        }
        return;
      }
      if (
        isVisibleConnectedEditable(event.target) ||
        isVisibleConnectedEditable(active)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        close();
      }
    }
  };

  const onCloseBtnClick = (): void => {
    close();
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (event.target === backdrop) {
      close();
    }
  };

  closeBtn.addEventListener('click', onCloseBtnClick);
  backdrop.addEventListener('click', onBackdropClick);
  exportBtn.addEventListener('click', handleExportClick);
  importMergeBtn.addEventListener('click', onImportMergeClick);
  importReplaceBtn.addEventListener('click', onImportReplaceClick);
  container.appendChild(backdrop);

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    try {
      window.addEventListener('keydown', onWindowKeyDown, true);
    } catch (err) {
      try { backdrop.remove(); } catch { /* ignore */ }
      throw err;
    }
  }

  // =========================================================================
  // Controller API
  // =========================================================================
  const hideSilently = (): void => {
    const wasOpen = openState;
    if (!wasOpen && backdrop.hidden) {
      return;
    }
    let shouldRestore = false;
    try {
      const higherOpen = wasOpen && previouslyFocused !== null && hasHigherOpenDialog(true);
      shouldRestore =
        wasOpen && previouslyFocused !== null && !higherOpen && canRestorePreviousFocusBeforeClose();
    } catch {
      shouldRestore = false;
    } finally {
      backupAsyncSeq += 1;
      openState = false;
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted DOM hidden setter errors.
      }
    }
    if (wasOpen) {
      restoreFocus(shouldRestore);
    }
  };

  const rollbackRenderFailure = (): void => {
    backupAsyncSeq += 1;
    openState = false;
    currentIsPreview = false;
    previouslyFocused = null;
    currentSummary = null;
    currentSpeciesNameById = undefined;
    lastRenderSignature = null;
    lastBackupControlsPreview = null;
    try {
      clearElementChildren(diffGridEl);
    } catch {
      // Ignore DOM teardown errors during rollback.
    }
    try {
      clearElementChildren(ledgerEl);
    } catch {
      // Ignore DOM teardown errors during rollback.
    }
    try {
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
    } catch {
      // Ignore restricted DOM hidden setter errors during rollback.
    }
  };

  function open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void {
    if (destroyed) {
      return;
    }
    const parsedOpts = readChronicleOptionsSafe(options);
    const nextIsPreview = parsedOpts.hasIsPreview ? parsedOpts.isPreview : false;
    const nextSpeciesNameById = parsedOpts.hasSpeciesMap ? parsedOpts.speciesNameById : undefined;
    const safeSummary = normalizeChronicleSummary(summary, nextSpeciesNameById);
    if (safeSummary === null) {
      currentSummary = null;
      lastRenderSignature = null;
      hideSilently();
      return;
    }

    const wasOpen = openState;
    const prevIsPreview = currentIsPreview;
    const higherOpenOnEnter = !wasOpen && hasHigherOpenDialog(false);
    let nextPreviouslyFocused: FocusableLike | null = previouslyFocused;
    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active: unknown = getActiveElementSafe();
        nextPreviouslyFocused =
          !higherOpenOnEnter &&
          isFocusableLike(active) &&
          !isDocumentRootElement(active) &&
          !isNodeInside(backdrop, active)
            ? active
            : null;
      } else {
        nextPreviouslyFocused = null;
      }
    }

    try {
      currentIsPreview = nextIsPreview;
      currentSpeciesNameById = nextSpeciesNameById;
      if (!wasOpen) {
        backupAsyncSeq += 1;
        backupInput.value = '';
        setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
      } else if (!prevIsPreview && currentIsPreview) {
        backupAsyncSeq += 1;
        backupInput.value = '';
        setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
      }
      renderSummary(safeSummary, currentIsPreview);
      currentSummary = safeSummary;
      previouslyFocused = nextPreviouslyFocused;
      openState = true;
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
    } catch (err) {
      rollbackRenderFailure();
      throw err;
    }

    if (!wasOpen && !higherOpenOnEnter) {
      focusElementSafely(closeBtn);
    }
  }

  function update(summary: MetaChronicleSummary | null, options?: ChronicleModalOpenOptions): void {
    if (destroyed) {
      return;
    }
    if (summary == null) {
      currentSummary = null;
      lastRenderSignature = null;
      hideSilently();
      return;
    }
    const parsedOpts = readChronicleOptionsSafe(options);
    const prevIsPreview = currentIsPreview;
    const nextIsPreview = parsedOpts.hasIsPreview ? parsedOpts.isPreview : currentIsPreview;
    const nextSpeciesNameById = parsedOpts.hasSpeciesMap
      ? parsedOpts.speciesNameById
      : currentSpeciesNameById;
    // R69-B9G ([R161-10]): Skip full summary normalization while chronicle modal is closed.
    if (!openState) {
      currentSummary = null;
      lastRenderSignature = null;
      currentIsPreview = nextIsPreview;
      currentSpeciesNameById = nextSpeciesNameById;
      return;
    }
    const safeSummary = normalizeChronicleSummary(summary, nextSpeciesNameById);
    if (safeSummary === null) {
      currentSummary = null;
      lastRenderSignature = null;
      hideSilently();
      return;
    }
    currentSummary = safeSummary;
    currentIsPreview = nextIsPreview;
    currentSpeciesNameById = nextSpeciesNameById;
    try {
      if (prevIsPreview !== currentIsPreview) {
        if (!prevIsPreview && currentIsPreview) {
          backupAsyncSeq += 1;
          backupInput.value = '';
          setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
        } else if (currentBackupStatusTone === 'idle') {
          setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
        }
      }
      renderSummary(safeSummary, currentIsPreview);
    } catch (err) {
      rollbackRenderFailure();
      throw err;
    }
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    hideSilently();
    const closeFn = readChronicleCb('onClose');
    if (closeFn !== undefined) Reflect.apply(closeFn, callbacks, []);
  }

  function isOpen(): boolean {
    return openState && !destroyed;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    let shouldRestore = false;
    try {
      const higherOpen = wasOpen && previouslyFocused !== null && hasHigherOpenDialog(true);
      shouldRestore =
        wasOpen && previouslyFocused !== null && !higherOpen && canRestorePreviousFocusBeforeClose();
    } catch {
      shouldRestore = false;
    } finally {
      destroyed = true;
      openState = false;
      backupAsyncSeq += 1;
      currentSummary = null;
      currentSpeciesNameById = undefined;
      lastRenderSignature = null;
      lastBackupControlsPreview = null;

      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted DOM hidden setter errors.
      }

      const detachClick = (
        el: { readonly removeEventListener?: (type: string, listener: EventListener) => void },
        listener: EventListener,
      ): void => {
        try {
          el.removeEventListener?.('click', listener);
        } catch {
          // Ensure remaining listeners still detach.
        }
      };

      detachClick(closeBtn, onCloseBtnClick);
      detachClick(backdrop, onBackdropClick as EventListener);
      detachClick(exportBtn, handleExportClick);
      detachClick(importMergeBtn, onImportMergeClick);
      detachClick(importReplaceBtn, onImportReplaceClick);

      try {
        if (
          hasWindowListeners &&
          typeof window !== 'undefined' &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('keydown', onWindowKeyDown, true);
        }
      } catch {
        // Ignore restricted window teardown errors.
      }

      if (wasOpen) {
        restoreFocus(shouldRestore);
      } else {
        previouslyFocused = null;
        blurIfInsideModal();
      }

      try {
        clearElementChildren(diffGridEl);
      } catch {
        // Ignore restricted DOM child teardown errors.
      }
      try {
        clearElementChildren(ledgerEl);
      } catch {
        // Ignore restricted DOM child teardown errors.
      }

      try {
        if (typeof backdrop.remove === 'function') {
          backdrop.remove();
        } else {
          backdrop.parentNode?.removeChild?.(backdrop);
        }
      } catch {
        try {
          backdrop.parentNode?.removeChild?.(backdrop);
        } catch {
          // Ignore restricted DOM removal errors.
        }
      }
    }
  }

  // Keep reference live for debug/type parity
  void currentSummary;

  return { root: backdrop, open, update, close, isOpen, destroy };
}
