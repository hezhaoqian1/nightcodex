/**
 * Standalone Accessible Run Chronicle & Cross-Device Backup Modal (夜行志与跨设备备份)
 * for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `MetaChronicleSummary` snapshots; zero game logic, zero RNG, zero direct storage writes.
 * - Renders 4 compact sections fitting 1280×720 (`max-width: 860px`, `max-height: calc(100vh - 34px)`):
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
} from '../save/chronicle';
import type {
  OnboardingFunnelReport,
  OnboardingFunnelStepId,
} from '../save/onboardingFunnel';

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
}

export interface ChronicleModalOpenOptions {
  readonly isPreview?: boolean;
  readonly speciesNameById?: ReadonlyMap<string, string>;
  readonly onboardingFunnel?: OnboardingFunnelReport | null;
}

export interface ChronicleModalController {
  readonly root: HTMLElement;
  open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void;
  update(summary: MetaChronicleSummary | null, options?: ChronicleModalOpenOptions): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

interface FocusableLike {
  focus?: () => void;
  readonly isConnected?: boolean;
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
const MAX_DIFFICULTY_SCAN = 32;
const MAX_RECENT_RUNS = 32;
const MAX_PARTY_SPECIES_SCAN = 16;
const MAX_CHRONICLE_COUNT = 999999;
const MAX_CHRONICLE_TURNS = 999999;
const MAX_CHRONICLE_FLOOR_DISPLAY = 99;
const MAX_CHRONICLE_DIFFICULTY_COUNT = 99;
const MAX_ONBOARDING_STEPS = 64;
const MAX_ONBOARDING_STEP_LABEL_LEN = 32;
const ONBOARDING_COMPLETE_CUE = '初夜全部核心循环已掌握，可尝试更深层与多遗物共鸣！';
const ONBOARDING_FALLBACK_CUE = '继续探索夜墟以解锁剩余上手节点';
const ONBOARDING_STEP_ACTION_TIPS: Readonly<Record<OnboardingFunnelStepId, string>> = Object.freeze(
  Object.assign(
    Object.create(null) as Record<OnboardingFunnelStepId, string>,
    {
      run1_started: '操作：据点按 [Enter] 提灯踏入第 1 层',
      first_move: '操作：按 [W/A/S/D] 或点击格面探索夜墟',
      first_battle_entered: '操作：靠近巡逻异兽触发首场战斗',
      first_skill_cast: '操作：战中按 [J/K/L] 施放主动技',
      first_weakness_applied: '操作：战中切苔蚀兽按 [L] 叠虚弱（每层 +8% 结契率）',
      first_party_switch: '操作：战中按 [1/2/3] 切阵换人抢克制或止损',
      first_pact_attempted: '操作：叠虚弱后按 [P] 与敌兽结契入谱',
      first_pact_succeeded: '操作：叠 2 层以上虚弱再按 [P] 稳妥结契',
      first_relic_claimed: '操作：探明发光祭坛或神龛择一留用遗物',
      first_floor_descended: '操作：踏上发光石阶按 [E] 下探（升级并回血）',
      first_boss_encountered: '操作：深入第 3 层迎战层中镇守',
      first_run_ended: '操作：完成首夜潜行并查看结算复盘',
      first_basecamp_visited: '操作：结算后返回归灯据点查收收获与解锁',
      second_night_started: '操作：据点整备阵容与遗物，按 [Enter] 再探夜墟',
    } satisfies Record<OnboardingFunnelStepId, string>,
  ),
);
const BACKUP_PLACEHOLDER_LIVE = '粘贴 NC1-... 跨设备备份码...';
const BACKUP_PLACEHOLDER_PREVIEW = '预览模式已锁定备份码导入与导出（切换正式存档后可用）';
const CLOSE_BTN_TOOLTIP = '关闭夜行志与跨设备备份，返回当前界面 [Esc]';
const BACKUP_INPUT_TOOLTIP_LIVE =
  '显示生成的 NC1 跨设备备份码，或在此粘贴其他设备导出的 NC1 备份码进行合并/覆盖导入（按 Esc 退出输入焦点）。';
const BACKUP_INPUT_TOOLTIP_PREVIEW =
  '预览模式已锁定备份码输入框，切换正式存档后可导出或粘贴 NC1 跨设备备份码。';
const EXPORT_BTN_TOOLTIP_LIVE =
  '生成并尝试复制当前正式存档的 NC1 跨设备备份码（含兽谱、解锁、难度专精与近 10 局夜行录，纯本地校验）。';
const EXPORT_BTN_TOOLTIP_PREVIEW =
  '预览模式已禁用导出；切换正式存档后可生成带校验的 NC1 跨设备备份码。';
const EXPORT_BTN_TOOLTIP_UNAVAILABLE = '当前未接入跨设备备份导出功能。';
const IMPORT_MERGE_BTN_TOOLTIP_LIVE =
  '安全合并导入：保留本地已有兽谱、解锁与更高专精记录，仅补入备份码中的新增进度，不会清空当前存档。';
const IMPORT_MERGE_BTN_TOOLTIP_PREVIEW =
  '预览模式已禁用导入；切换正式存档后可粘贴 NC1 备份码安全合并进度。';
const IMPORT_REPLACE_BTN_TOOLTIP_LIVE =
  '完全覆盖导入：以粘贴的 NC1 备份码完整替换当前本地档案（会覆写本地进度，覆盖前建议先导出备份）。';
const IMPORT_REPLACE_BTN_TOOLTIP_PREVIEW =
  '预览模式已禁用导入；切换正式存档后可粘贴 NC1 备份码覆盖当前档案。';
const IMPORT_BTN_TOOLTIP_UNAVAILABLE = '当前未接入跨设备备份导入功能。';

interface NormalizedOnboardingFunnel {
  readonly safeReached: number;
  readonly safeTotal: number;
  readonly pct: number;
  readonly isComplete: boolean;
  readonly countText: string;
  readonly nextCueText: string;
  readonly nextActionTip: string;
}

interface ResolvedNextOnboardingStep {
  readonly label: string | null;
  readonly stepId: string | null;
}

interface NormalizedChronicleOverview {
  readonly totalRuns: number;
  readonly totalVictories: number;
  readonly winRatePct: number;
  readonly bestFloor: number;
  readonly bestWinStreak: number;
  readonly currentBestStreak: number;
  readonly fastestVictoryTurns: number | null;
  readonly clearedDifficultyCount: number;
  readonly totalDifficultyCount: number;
}

interface SafeRecentRun {
  readonly runNumber: number;
  readonly outcome: 'victory' | 'defeat';
  readonly difficultyLabel: string;
  readonly maxFloor: number;
  readonly maxFloors: number;
  readonly turns: number;
  readonly defeatedCount: number;
  readonly bondedCount: number;
  readonly partyNames: readonly string[];
  readonly defeatCause: string | null;
}

let nextChronicleTitleId = 1;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getOwnProp(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function sanitizeControlChars(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function readOwnSanitizedString(record: Record<string, unknown>, key: string): string {
  const value = getOwnProp(record, key);
  return typeof value === 'string' ? sanitizeControlChars(value).trim() : '';
}

function isReadonlyStringMapLike(value: unknown): value is ReadonlyMap<string, string> {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { readonly get?: unknown }).get === 'function'
  );
}

function isFocusableLike(value: unknown): value is FocusableLike {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLElement !== 'undefined') {
    return value instanceof HTMLElement;
  }
  return typeof (value as { readonly focus?: unknown }).focus === 'function';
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

function safeBoundedNonNegInt(value: unknown, max = MAX_CHRONICLE_COUNT): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(max, Math.floor(value));
}

function safeOptionalTurns(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.min(MAX_CHRONICLE_TURNS, Math.floor(value));
}

function winRateBpToPct(winRateBp: unknown): number {
  if (typeof winRateBp !== 'number' || !Number.isFinite(winRateBp) || winRateBp <= 0) {
    return 0;
  }
  return Math.min(100, Math.floor(Math.floor(winRateBp) / 100));
}

function formatTurnsLabel(turns: unknown): string {
  const safeTurns = safeOptionalTurns(turns);
  if (safeTurns === null) {
    return '尚无通关';
  }
  return `${safeTurns} 回合`;
}

export function formatDifficultyLabel(difficultyId: string): string {
  const raw: unknown = difficultyId;
  if (typeof raw !== 'string') {
    return '未知难度';
  }
  const cleaned = sanitizeControlChars(raw).trim();
  if (cleaned === 'standard') return DIFFICULTY_LABELS.standard;
  if (cleaned === 'ashen') return DIFFICULTY_LABELS.ashen;
  if (cleaned === 'abyssal' || cleaned === 'abyss') return DIFFICULTY_LABELS.abyssal;
  return cleaned.length > 0 ? cleaned : '未知难度';
}

export function formatBackupExportError(reason: string): string {
  const raw: unknown = reason;
  const cleaned = typeof raw === 'string' ? sanitizeControlChars(raw).trim() : '';
  if (cleaned === 'oversized') {
    return '导出失败：档案体量超出备份码上限。';
  }
  if (cleaned === 'invalid_meta') {
    return '导出失败：当前跨局档案校验异常，暂无法生成备份码。';
  }
  return '导出失败：暂无法生成跨设备备份码。';
}

export function formatBackupImportError(
  reason: MetaBackupImportErrorReason | string,
): string {
  const raw: unknown = reason;
  if (typeof raw !== 'string') {
    return '导入失败：备份码校验未通过。';
  }
  if (raw === '' || raw === 'empty') {
    return '请先粘贴 NC1-... 跨设备备份码后再导入。';
  }
  const cleaned = sanitizeControlChars(raw).trim();
  if (cleaned.length === 0) {
    return '导入失败：备份码校验未通过。';
  }
  switch (cleaned) {
    case 'empty':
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
      return `导入失败：备份码校验未通过（${cleaned}）。`;
  }
}

function resolveSpeciesName(
  speciesId: unknown,
  speciesNameById?: ReadonlyMap<string, string>,
): string {
  if (typeof speciesId !== 'string') {
    return '';
  }
  const cleanId = sanitizeControlChars(speciesId).trim();
  if (cleanId.length === 0) {
    return '';
  }
  if (isReadonlyStringMapLike(speciesNameById)) {
    try {
      const mapped: unknown = speciesNameById.get(cleanId);
      if (typeof mapped === 'string') {
        const cleanMapped = sanitizeControlChars(mapped).trim();
        if (cleanMapped.length > 0) {
          return cleanMapped;
        }
      }
    } catch {
      // Fall back to sanitized speciesId
    }
  }
  return cleanId;
}

function normalizeChronicleOverview(
  summary: Record<string, unknown>,
): NormalizedChronicleOverview {
  return {
    totalRuns: safeBoundedNonNegInt(getOwnProp(summary, 'totalRuns'), MAX_CHRONICLE_COUNT),
    totalVictories: safeBoundedNonNegInt(
      getOwnProp(summary, 'totalVictories'),
      MAX_CHRONICLE_COUNT,
    ),
    winRatePct: winRateBpToPct(getOwnProp(summary, 'winRateBp')),
    bestFloor: safeBoundedNonNegInt(getOwnProp(summary, 'bestFloor'), MAX_CHRONICLE_FLOOR_DISPLAY),
    bestWinStreak: safeBoundedNonNegInt(
      getOwnProp(summary, 'bestWinStreak'),
      MAX_CHRONICLE_COUNT,
    ),
    currentBestStreak: safeBoundedNonNegInt(
      getOwnProp(summary, 'currentBestStreak'),
      MAX_CHRONICLE_COUNT,
    ),
    fastestVictoryTurns: safeOptionalTurns(getOwnProp(summary, 'fastestVictoryTurns')),
    clearedDifficultyCount: safeBoundedNonNegInt(
      getOwnProp(summary, 'clearedDifficultyCount'),
      MAX_CHRONICLE_DIFFICULTY_COUNT,
    ),
    totalDifficultyCount: Math.max(
      DIFFICULTY_IDS.length,
      safeBoundedNonNegInt(
        getOwnProp(summary, 'totalDifficultyCount'),
        MAX_CHRONICLE_DIFFICULTY_COUNT,
      ),
    ),
  };
}

function normalizeDifficultyItem(
  rawItem: Record<string, unknown>,
  difficulty: DifficultyId,
): DifficultySummaryItem {
  return {
    difficulty,
    unlocked: getOwnProp(rawItem, 'unlocked') === true,
    cleared: getOwnProp(rawItem, 'cleared') === true,
    runs: safeBoundedNonNegInt(getOwnProp(rawItem, 'runs'), MAX_CHRONICLE_COUNT),
    victories: safeBoundedNonNegInt(getOwnProp(rawItem, 'victories'), MAX_CHRONICLE_COUNT),
    winRateBp: safeBoundedNonNegInt(getOwnProp(rawItem, 'winRateBp'), 10000),
    currentStreak: safeBoundedNonNegInt(getOwnProp(rawItem, 'currentStreak'), MAX_CHRONICLE_COUNT),
    bestStreak: safeBoundedNonNegInt(getOwnProp(rawItem, 'bestStreak'), MAX_CHRONICLE_COUNT),
    bestFloor: safeBoundedNonNegInt(
      getOwnProp(rawItem, 'bestFloor'),
      MAX_CHRONICLE_FLOOR_DISPLAY,
    ),
    fastestVictoryTurns: safeOptionalTurns(getOwnProp(rawItem, 'fastestVictoryTurns')),
  };
}

function resolveDifficultyItem(
  summary: Record<string, unknown>,
  difficulty: DifficultyId,
): DifficultySummaryItem {
  const rawDifficulties = getOwnProp(summary, 'difficulties');
  if (Array.isArray(rawDifficulties)) {
    const scanLimit = Math.min(rawDifficulties.length, MAX_DIFFICULTY_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawDifficulties, i)) {
        continue;
      }
      const item: unknown = rawDifficulties[i];
      if (!isPlainRecord(item)) {
        continue;
      }
      const cleanDiff = readOwnSanitizedString(item, 'difficulty');
      if (cleanDiff === difficulty || (difficulty === 'abyssal' && cleanDiff === 'abyss')) {
        return normalizeDifficultyItem(item, difficulty);
      }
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

function collectSafeRecentRuns(
  summary: Record<string, unknown>,
  speciesNameById?: ReadonlyMap<string, string>,
): readonly SafeRecentRun[] {
  const rawRuns = getOwnProp(summary, 'recentRuns');
  if (!Array.isArray(rawRuns) || rawRuns.length === 0) {
    return [];
  }
  const out: SafeRecentRun[] = [];
  const runLimit = Math.min(rawRuns.length, MAX_RECENT_RUNS);
  const defaultMaxFloor = Math.min(MAX_CHRONICLE_FLOOR_DISPLAY, MAX_CHRONICLE_FLOOR);
  for (let i = 0; i < runLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawRuns, i)) {
      continue;
    }
    const rawRun: unknown = rawRuns[i];
    if (!isPlainRecord(rawRun)) {
      continue;
    }
    const rawOutcome = getOwnProp(rawRun, 'outcome');
    const outcome: 'victory' | 'defeat' = rawOutcome === 'victory' ? 'victory' : 'defeat';
    const difficultyLabel = formatDifficultyLabel(readOwnSanitizedString(rawRun, 'difficulty'));
    const maxFloor = Math.max(
      1,
      safeBoundedNonNegInt(getOwnProp(rawRun, 'maxFloor'), MAX_CHRONICLE_FLOOR_DISPLAY),
    );
    const rawMaxFloors = getOwnProp(rawRun, 'maxFloors');
    const maxFloors =
      typeof rawMaxFloors === 'number' && Number.isFinite(rawMaxFloors) && rawMaxFloors >= 1
        ? Math.max(maxFloor, Math.min(MAX_CHRONICLE_FLOOR_DISPLAY, Math.floor(rawMaxFloors)))
        : Math.max(maxFloor, defaultMaxFloor);

    const partyNames: string[] = [];
    const rawParty = getOwnProp(rawRun, 'partySpeciesIds');
    if (Array.isArray(rawParty) && rawParty.length > 0) {
      const partyLimit = Math.min(rawParty.length, MAX_PARTY_SPECIES_SCAN);
      for (let j = 0; j < partyLimit; j += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawParty, j)) {
          continue;
        }
        const resolved = resolveSpeciesName(rawParty[j], speciesNameById);
        if (resolved.length > 0) {
          partyNames.push(resolved);
        }
      }
    }

    let defeatCause: string | null = null;
    if (outcome === 'defeat') {
      const rawDeathCause = readOwnSanitizedString(rawRun, 'deathCause');
      if (rawDeathCause.length > 0) {
        defeatCause = resolveSpeciesName(rawDeathCause, speciesNameById);
      } else {
        const rawFinalFoe = readOwnSanitizedString(rawRun, 'finalFoeSpeciesId');
        if (rawFinalFoe.length > 0) {
          defeatCause = resolveSpeciesName(rawFinalFoe, speciesNameById);
        }
      }
    }

    out.push({
      runNumber: safeBoundedNonNegInt(getOwnProp(rawRun, 'runNumber'), MAX_CHRONICLE_COUNT),
      outcome,
      difficultyLabel,
      maxFloor,
      maxFloors,
      turns: safeBoundedNonNegInt(getOwnProp(rawRun, 'turns'), MAX_CHRONICLE_TURNS),
      defeatedCount: safeBoundedNonNegInt(
        getOwnProp(rawRun, 'defeatedCount'),
        MAX_CHRONICLE_COUNT,
      ),
      bondedCount: safeBoundedNonNegInt(getOwnProp(rawRun, 'bondedCount'), MAX_CHRONICLE_COUNT),
      partyNames,
      defeatCause,
    });
  }
  return out;
}

function sanitizeOnboardingStepLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const stripped = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (stripped.length === 0) {
    return null;
  }
  let clamped = stripped.slice(0, MAX_ONBOARDING_STEP_LABEL_LEN);
  if (clamped.length > 0) {
    const lastCode = clamped.charCodeAt(clamped.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      clamped = clamped.slice(0, -1);
    }
  }
  const finalLabel = clamped.trim();
  return finalLabel.length > 0 ? finalLabel : null;
}

function lookupOnboardingStepActionTip(stepId: unknown): string {
  if (typeof stepId !== 'string' || stepId.length === 0) {
    return '';
  }
  if (!Object.prototype.hasOwnProperty.call(ONBOARDING_STEP_ACTION_TIPS, stepId)) {
    return '';
  }
  return ONBOARDING_STEP_ACTION_TIPS[stepId as OnboardingFunnelStepId];
}

function resolveNextOnboardingStep(report: Record<string, unknown>): ResolvedNextOnboardingStep {
  const rawSteps = getOwnProp(report, 'steps');
  const steps: readonly unknown[] = Array.isArray(rawSteps) ? rawSteps : [];
  const rawFirstMissing = getOwnProp(report, 'firstMissingStep');
  const firstMissingId =
    typeof rawFirstMissing === 'string' && rawFirstMissing.length > 0 ? rawFirstMissing : null;
  const scanLimit = Math.min(steps.length, MAX_ONBOARDING_STEPS);
  let firstMissingAlreadyReached = false;

  if (firstMissingId !== null) {
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(steps, i)) {
        continue;
      }
      const candidate: unknown = steps[i];
      if (!isPlainRecord(candidate)) {
        continue;
      }
      if (getOwnProp(candidate, 'stepId') === firstMissingId) {
        if (getOwnProp(candidate, 'reached') !== true) {
          return {
            label: sanitizeOnboardingStepLabel(getOwnProp(candidate, 'label')),
            stepId: firstMissingId,
          };
        }
        firstMissingAlreadyReached = true;
      }
    }
  }

  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(steps, i)) {
      continue;
    }
    const candidate: unknown = steps[i];
    if (!isPlainRecord(candidate)) {
      continue;
    }
    if (getOwnProp(candidate, 'reached') === false) {
      const candidateStepId = getOwnProp(candidate, 'stepId');
      return {
        label: sanitizeOnboardingStepLabel(getOwnProp(candidate, 'label')),
        stepId: typeof candidateStepId === 'string' ? candidateStepId : null,
      };
    }
  }

  return {
    label: null,
    stepId: firstMissingAlreadyReached ? null : firstMissingId,
  };
}

function normalizeOnboardingFunnel(
  report: OnboardingFunnelReport | null | undefined,
): NormalizedOnboardingFunnel | null {
  if (!isPlainRecord(report)) {
    return null;
  }
  const rawTotal = getOwnProp(report, 'totalSteps');
  if (typeof rawTotal !== 'number' || !Number.isFinite(rawTotal) || Math.floor(rawTotal) <= 0) {
    return null;
  }
  const safeTotal = Math.min(MAX_ONBOARDING_STEPS, Math.max(1, Math.floor(rawTotal)));
  const rawReached = getOwnProp(report, 'completedCount');
  const safeReached = Math.min(
    safeTotal,
    Math.max(
      0,
      typeof rawReached === 'number' && Number.isFinite(rawReached) ? Math.floor(rawReached) : 0,
    ),
  );
  const pct = Math.floor((safeReached * 100) / safeTotal);
  const isComplete = safeReached >= safeTotal;
  const resolvedNext = isComplete ? null : resolveNextOnboardingStep(report);
  const nextLabel = resolvedNext !== null ? resolvedNext.label : null;
  const nextCueText = isComplete
    ? ONBOARDING_COMPLETE_CUE
    : nextLabel !== null
      ? `下一步可体验：${nextLabel}`
      : ONBOARDING_FALLBACK_CUE;
  const nextActionTip =
    isComplete || resolvedNext === null
      ? ''
      : lookupOnboardingStepActionTip(resolvedNext.stepId);

  return {
    safeReached,
    safeTotal,
    pct,
    isComplete,
    countText: `${safeReached}/${safeTotal} · ${pct}%`,
    nextCueText,
    nextActionTip,
  };
}

function buildChronicleSignature(
  overview: NormalizedChronicleOverview,
  difficulties: readonly DifficultySummaryItem[],
  recentRuns: readonly SafeRecentRun[],
  isPreview: boolean,
  onboarding?: NormalizedOnboardingFunnel | null,
): string {
  const parts: string[] = [
    isPreview ? '1' : '0',
    String(overview.totalRuns),
    String(overview.totalVictories),
    String(overview.winRatePct),
    String(overview.bestFloor),
    String(overview.bestWinStreak),
    String(overview.currentBestStreak),
    overview.fastestVictoryTurns === null ? '' : String(overview.fastestVictoryTurns),
    String(overview.clearedDifficultyCount),
    String(overview.totalDifficultyCount),
  ];

  for (let i = 0; i < difficulties.length; i += 1) {
    const item = difficulties[i]!;
    parts.push(
      `${SIG_GROUP}${item.difficulty}${SIG_RECORD}${item.unlocked ? '1' : '0'}${SIG_RECORD}${item.cleared ? '1' : '0'}` +
        `${SIG_RECORD}${item.runs}${SIG_RECORD}${item.victories}` +
        `${SIG_RECORD}${winRateBpToPct(item.winRateBp)}${SIG_RECORD}${item.bestStreak}` +
        `${SIG_RECORD}${item.fastestVictoryTurns === null ? '' : item.fastestVictoryTurns}`,
    );
  }

  parts.push(`${SIG_GROUP}${recentRuns.length}`);
  for (let i = 0; i < recentRuns.length; i += 1) {
    const run = recentRuns[i]!;
    const encodedParty =
      run.partyNames.length > 0
        ? `${run.partyNames.length}${SIG_FIELD}${run.partyNames.join(SIG_FIELD)}`
        : '0';
    parts.push(
      `${SIG_RECORD}${run.runNumber}${SIG_FIELD}${run.outcome}${SIG_FIELD}${run.difficultyLabel}` +
        `${SIG_FIELD}${run.maxFloor}/${run.maxFloors}${SIG_FIELD}${run.turns}` +
        `${SIG_FIELD}${run.defeatedCount}${SIG_FIELD}${run.bondedCount}` +
        `${SIG_FIELD}${encodedParty}${SIG_FIELD}${run.defeatCause ?? ''}`,
    );
  }

  if (onboarding === null || onboarding === undefined) {
    parts.push(`${SIG_GROUP}0`);
  } else {
    parts.push(
      `${SIG_GROUP}1${SIG_FIELD}${onboarding.safeReached}${SIG_FIELD}${onboarding.safeTotal}` +
        `${SIG_FIELD}${onboarding.pct}${SIG_FIELD}${onboarding.isComplete ? '1' : '0'}` +
        `${SIG_FIELD}${onboarding.nextCueText}${SIG_FIELD}${onboarding.nextActionTip}`,
    );
  }

  return parts.join(SIG_FIELD);
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') {
    return false;
  }
  const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean };
  if (el.isContentEditable === true) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function safeSetAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeToggleClass(el: HTMLElement, token: string, force: boolean): void {
  if (!token) {
    return;
  }
  if (el.classList && typeof el.classList.toggle === 'function') {
    el.classList.toggle(token, force);
    return;
  }
  const tokens = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : [];
  const has = tokens.includes(token);
  if (force && !has) {
    tokens.push(token);
    el.className = tokens.join(' ');
  } else if (!force && has) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function safeRemoveClass(el: HTMLElement, token: string): void {
  if (!token) {
    return;
  }
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove(token);
    return;
  }
  const tokens = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : [];
  if (tokens.includes(token)) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function safeClearChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  el.textContent = '';
  if (el.children && typeof el.removeChild === 'function') {
    while (el.children.length > 0) {
      const prevLen = el.children.length;
      const child = el.children[prevLen - 1];
      if (!child) break;
      el.removeChild(child);
      if (el.children.length >= prevLen) break;
    }
  }
}

function safeRemoveNode(el: HTMLElement): void {
  if (typeof el.remove === 'function') {
    el.remove();
  } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
    el.parentNode.removeChild(el);
  }
}

export function mountChronicleModal(
  container: HTMLElement,
  callbacks: ChronicleModalCallbacks,
): ChronicleModalController {
  let destroyed = false;
  let openState = false;
  let currentSummary: MetaChronicleSummary | null = null;
  let currentIsPreview = false;
  let currentSpeciesNameById: ReadonlyMap<string, string> | undefined;
  let currentOnboardingFunnel: OnboardingFunnelReport | null = null;
  let onboardingRendered = false;
  let lastOnboardingTipText = '';
  let lastOnboardingTipHidden = true;
  let lastRenderSignature: string | null = null;
  let lastBackupControlsPreview: boolean | null = null;
  let previouslyFocused: FocusableLike | null = null;
  let backupAsyncSeq = 0;
  let currentBackupStatusTone: BackupStatusTone = 'idle';

  const restoreFocus = (): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  };

  // =========================================================================
  // Static Skeleton DOM
  // =========================================================================
  const backdrop = createEl('div', 'nc-chronicle-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-chronicle-title-${nextChronicleTitleId++}`;
  const dialog = createEl('section', 'nc-chronicle-card nc-panel-frame');
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);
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
  closeBtn.dataset.action = 'close';
  closeBtn.title = CLOSE_BTN_TOOLTIP;
  safeSetAttr(closeBtn, 'aria-label', '关闭夜行志与跨设备备份');

  header.appendChild(titleGroup);
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  // 2. Overview Strip (4 compact metric tiles)
  const overviewEl = createEl('section', 'nc-chronicle-overview');
  safeSetAttr(overviewEl, 'aria-label', '跨局总览');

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

  // 2b. Optional First-Night 14-Step Onboarding Progress Strip (hidden unless provided)
  const onboardingSection = createEl('section', 'nc-chronicle-onboarding');
  safeSetAttr(onboardingSection, 'aria-label', '初夜上手进度');
  onboardingSection.hidden = true;

  const onboardingHead = createEl('div', 'nc-chronicle-onboarding-head');
  const onboardingTitleEl = createEl('span', 'nc-chronicle-onboarding-title', '初夜上手进度');
  const onboardingCountEl = createEl('span', 'nc-chronicle-onboarding-count nc-num', '');
  onboardingHead.appendChild(onboardingTitleEl);
  onboardingHead.appendChild(onboardingCountEl);

  const onboardingTrackEl = createEl('div', 'nc-chronicle-onboarding-track');
  safeSetAttr(onboardingTrackEl, 'role', 'progressbar');
  safeSetAttr(onboardingTrackEl, 'aria-label', '初夜上手进度');
  safeSetAttr(onboardingTrackEl, 'aria-valuemin', '0');
  safeSetAttr(onboardingTrackEl, 'aria-valuemax', '14');
  safeSetAttr(onboardingTrackEl, 'aria-valuenow', '0');
  const onboardingFillEl = createEl('div', 'nc-chronicle-onboarding-fill');
  if (onboardingFillEl.style) {
    onboardingFillEl.style.width = '0%';
  }
  onboardingTrackEl.appendChild(onboardingFillEl);

  const onboardingNextEl = createEl('div', 'nc-chronicle-onboarding-next', '');
  const onboardingTipEl = createEl('div', 'nc-chronicle-onboarding-tip', '');
  onboardingTipEl.hidden = true;

  onboardingSection.appendChild(onboardingHead);
  onboardingSection.appendChild(onboardingTrackEl);
  onboardingSection.appendChild(onboardingNextEl);
  onboardingSection.appendChild(onboardingTipEl);
  dialog.appendChild(onboardingSection);

  // 3. Difficulty Mastery (3 equal cards)
  const diffSection = createEl('section', 'nc-chronicle-section');
  safeSetAttr(diffSection, 'aria-label', '难度专精');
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
  safeSetAttr(ledgerSection, 'aria-label', '近期夜行记录');
  const ledgerHead = createEl('div', 'nc-chronicle-section-head');
  ledgerHead.appendChild(createEl('h3', 'nc-chronicle-section-title', '近期夜行录'));
  const ledgerCountEl = createEl('span', 'nc-chronicle-section-meta nc-num', '近 0 / 10 局');
  ledgerHead.appendChild(ledgerCountEl);
  const ledgerEl = createEl('div', 'nc-chronicle-ledger');
  ledgerSection.appendChild(ledgerHead);
  ledgerSection.appendChild(ledgerEl);
  dialog.appendChild(ledgerSection);

  // 4b. Portable Backup (NC1-...) Panel
  const backupSection = createEl('section', 'nc-chronicle-section nc-chronicle-backup');
  safeSetAttr(backupSection, 'aria-label', '跨设备存档备份');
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
  safeSetAttr(backupInput, 'aria-label', '跨设备备份码输入框');
  safeSetAttr(backupInput, 'spellcheck', 'false');
  safeSetAttr(backupInput, 'autocomplete', 'off');
  backupSection.appendChild(backupInput);

  const backupActions = createEl('div', 'nc-chronicle-backup-actions');
  const exportBtn = createEl(
    'button',
    'nc-btn nc-btn--amber nc-chronicle-export-btn',
    '生成并复制备份码',
  );
  exportBtn.type = 'button';
  exportBtn.dataset.action = 'export-backup';

  const importMergeBtn = createEl(
    'button',
    'nc-btn nc-chronicle-import-merge-btn',
    '合并导入（保留更高进度）',
  );
  importMergeBtn.type = 'button';
  importMergeBtn.dataset.action = 'import-merge';

  const importReplaceBtn = createEl(
    'button',
    'nc-btn nc-chronicle-import-replace-btn',
    '覆盖导入',
  );
  importReplaceBtn.type = 'button';
  importReplaceBtn.dataset.action = 'import-replace';

  backupActions.appendChild(exportBtn);
  backupActions.appendChild(importMergeBtn);
  backupActions.appendChild(importReplaceBtn);
  backupSection.appendChild(backupActions);

  const backupStatusEl = createEl(
    'div',
    'nc-chronicle-backup-status nc-chronicle-backup-status--idle',
    '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。',
  );
  safeSetAttr(backupStatusEl, 'role', 'status');
  safeSetAttr(backupStatusEl, 'aria-live', 'polite');
  backupSection.appendChild(backupStatusEl);

  dialog.appendChild(backupSection);
  backdrop.appendChild(dialog);

  // =========================================================================
  // Backup Status & Actions
  // =========================================================================
  const setBackupStatus = (message: string, tone: BackupStatusTone): void => {
    currentBackupStatusTone = tone;
    backupStatusEl.textContent = message;
    safeToggleClass(backupStatusEl, 'nc-chronicle-backup-status--idle', tone === 'idle');
    safeToggleClass(backupStatusEl, 'nc-chronicle-backup-status--ok', tone === 'ok');
    safeToggleClass(backupStatusEl, 'nc-chronicle-backup-status--error', tone === 'error');
    backupStatusEl.hidden = currentIsPreview && tone !== 'error';
  };

  const syncBackupControls = (isPreview: boolean): void => {
    if (lastBackupControlsPreview === isPreview) {
      return;
    }
    lastBackupControlsPreview = isPreview;
    const hasExport = callbacks.onExportBackup !== undefined;
    const hasImport = callbacks.onImportBackup !== undefined;
    previewNoticeEl.hidden = !isPreview;
    backupStatusEl.hidden = isPreview && currentBackupStatusTone !== 'error';
    safeToggleClass(backupSection, 'nc-chronicle-backup--preview-locked', isPreview);
    backupInput.disabled = isPreview;
    backupInput.readOnly = isPreview;
    if (isPreview) {
      safeSetAttr(backupInput, 'aria-disabled', 'true');
    } else if (typeof backupInput.removeAttribute === 'function') {
      backupInput.removeAttribute('aria-disabled');
    } else {
      safeSetAttr(backupInput, 'aria-disabled', 'false');
    }
    backupInput.placeholder = isPreview ? BACKUP_PLACEHOLDER_PREVIEW : BACKUP_PLACEHOLDER_LIVE;
    backupInput.title = isPreview ? BACKUP_INPUT_TOOLTIP_PREVIEW : BACKUP_INPUT_TOOLTIP_LIVE;

    const exportTooltip = isPreview
      ? EXPORT_BTN_TOOLTIP_PREVIEW
      : !hasExport
        ? EXPORT_BTN_TOOLTIP_UNAVAILABLE
        : EXPORT_BTN_TOOLTIP_LIVE;
    const importMergeTooltip = isPreview
      ? IMPORT_MERGE_BTN_TOOLTIP_PREVIEW
      : !hasImport
        ? IMPORT_BTN_TOOLTIP_UNAVAILABLE
        : IMPORT_MERGE_BTN_TOOLTIP_LIVE;
    const importReplaceTooltip = isPreview
      ? IMPORT_REPLACE_BTN_TOOLTIP_PREVIEW
      : !hasImport
        ? IMPORT_BTN_TOOLTIP_UNAVAILABLE
        : IMPORT_REPLACE_BTN_TOOLTIP_LIVE;

    exportBtn.disabled = isPreview || !hasExport;
    exportBtn.title = exportTooltip;
    safeSetAttr(exportBtn, 'aria-label', exportTooltip);

    importMergeBtn.disabled = isPreview || !hasImport;
    importMergeBtn.title = importMergeTooltip;
    safeSetAttr(importMergeBtn, 'aria-label', importMergeTooltip);

    importReplaceBtn.disabled = isPreview || !hasImport;
    importReplaceBtn.title = importReplaceTooltip;
    safeSetAttr(importReplaceBtn, 'aria-label', importReplaceTooltip);
  };

  const handleExportClick = (): void => {
    if (destroyed || !openState || currentIsPreview || callbacks.onExportBackup === undefined) {
      return;
    }
    backupAsyncSeq += 1;
    const seq = backupAsyncSeq;
    const res = callbacks.onExportBackup();
    if (!res.ok) {
      setBackupStatus(formatBackupExportError(res.reason), 'error');
      return;
    }
    backupInput.value = res.code;
    backupInput.select?.();

    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as { readonly clipboard?: { readonly writeText?: (text: string) => unknown } })
        : undefined;
    const writeText = nav?.clipboard?.writeText;
    if (typeof writeText === 'function') {
      try {
        const maybePromise = writeText.call(nav?.clipboard, res.code);
        if (
          maybePromise !== null &&
          typeof maybePromise === 'object' &&
          typeof (maybePromise as PromiseLike<unknown>).then === 'function'
        ) {
          setBackupStatus('已生成 NC1 备份码，请手动全选复制', 'ok');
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
    if (destroyed || !openState || currentIsPreview || callbacks.onImportBackup === undefined) {
      return;
    }
    backupAsyncSeq += 1;
    const rawCode = typeof backupInput.value === 'string' ? backupInput.value.trim() : '';
    if (rawCode.length === 0) {
      setBackupStatus(formatBackupImportError('empty'), 'error');
      return;
    }
    const res = callbacks.onImportBackup(rawCode, mode);
    if (!res.ok) {
      setBackupStatus(formatBackupImportError(res.reason), 'error');
      return;
    }
    if (res.mode === 'merge') {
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
    card.dataset.difficulty = item.difficulty;

    const head = createEl('div', 'nc-chronicle-diff-head');
    head.appendChild(createEl('span', 'nc-chronicle-diff-name', formatDifficultyLabel(item.difficulty)));

    const statusText = item.cleared ? '✓ 已通关' : item.unlocked ? '已解锁' : '未解锁';
    const statusMod = item.cleared
      ? 'nc-chronicle-diff-status--cleared'
      : item.unlocked
        ? 'nc-chronicle-diff-status--unlocked'
        : 'nc-chronicle-diff-status--locked';
    head.appendChild(createEl('span', `nc-chronicle-diff-status ${statusMod}`, statusText));
    card.appendChild(head);

    const metrics = createEl('div', 'nc-chronicle-diff-metrics nc-num');
    const safeRuns = safeBoundedNonNegInt(item.runs, MAX_CHRONICLE_COUNT);
    const safeWins = safeBoundedNonNegInt(item.victories, MAX_CHRONICLE_COUNT);
    const winRatePct = winRateBpToPct(item.winRateBp);
    const safeBestStreak = safeBoundedNonNegInt(item.bestStreak, MAX_CHRONICLE_COUNT);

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

  const buildRunRow = (entry: SafeRecentRun): HTMLDivElement => {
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
        isVictory ? '凯旋' : '止步',
      ),
    );
    top.appendChild(createEl('span', 'nc-chronicle-diff-tag', entry.difficultyLabel));

    const stats = createEl('div', 'nc-chronicle-run-stats nc-num');
    stats.appendChild(
      createEl('span', 'nc-chronicle-run-chip', `第 ${entry.maxFloor}/${entry.maxFloors} 层`),
    );
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `${entry.turns} 回合`));
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `胜 ${entry.defeatedCount} 战`));
    stats.appendChild(
      createEl(
        'span',
        'nc-chronicle-run-chip nc-chronicle-run-chip--jade',
        `新契 +${entry.bondedCount}`,
      ),
    );
    top.appendChild(stats);
    row.appendChild(top);

    const detail = createEl('div', 'nc-chronicle-run-detail');
    const partyNames = entry.partyNames.length > 0 ? entry.partyNames.join(' · ') : '未记录';
    detail.appendChild(createEl('span', 'nc-chronicle-run-party', `阵容：${partyNames}`));

    if (entry.defeatCause !== null) {
      detail.appendChild(createEl('span', 'nc-chronicle-run-cause', `止步于：${entry.defeatCause}`));
    }
    row.appendChild(detail);

    return row;
  };

  const resetOnboardingProgress = (): void => {
    if (!onboardingRendered) {
      return;
    }
    onboardingRendered = false;
    onboardingSection.hidden = true;
    safeRemoveClass(onboardingSection, 'nc-chronicle-onboarding--complete');
    onboardingCountEl.textContent = '';
    safeSetAttr(onboardingTrackEl, 'aria-valuemin', '0');
    safeSetAttr(onboardingTrackEl, 'aria-valuemax', '14');
    safeSetAttr(onboardingTrackEl, 'aria-valuenow', '0');
    if (onboardingFillEl.style) {
      onboardingFillEl.style.width = '0%';
    }
    onboardingNextEl.textContent = '';
    if (lastOnboardingTipText !== '') {
      onboardingTipEl.textContent = '';
      lastOnboardingTipText = '';
    }
    if (!lastOnboardingTipHidden) {
      onboardingTipEl.hidden = true;
      lastOnboardingTipHidden = true;
    }
  };

  const renderOnboardingProgress = (normalized: NormalizedOnboardingFunnel | null): void => {
    if (normalized === null) {
      resetOnboardingProgress();
      return;
    }
    onboardingRendered = true;
    onboardingSection.hidden = false;
    safeToggleClass(onboardingSection, 'nc-chronicle-onboarding--complete', normalized.isComplete);
    onboardingCountEl.textContent = normalized.countText;
    safeSetAttr(onboardingTrackEl, 'aria-valuemin', '0');
    safeSetAttr(onboardingTrackEl, 'aria-valuemax', String(normalized.safeTotal));
    safeSetAttr(onboardingTrackEl, 'aria-valuenow', String(normalized.safeReached));
    if (onboardingFillEl.style) {
      onboardingFillEl.style.width = `${normalized.pct}%`;
    }
    onboardingNextEl.textContent = normalized.nextCueText;
    const nextTipText = normalized.nextActionTip;
    const nextTipHidden = nextTipText.length === 0;
    if (lastOnboardingTipText !== nextTipText) {
      onboardingTipEl.textContent = nextTipText;
      lastOnboardingTipText = nextTipText;
    }
    if (lastOnboardingTipHidden !== nextTipHidden) {
      onboardingTipEl.hidden = nextTipHidden;
      lastOnboardingTipHidden = nextTipHidden;
    }
  };

  const renderSummary = (
    summary: MetaChronicleSummary,
    isPreview: boolean,
    speciesNameById?: ReadonlyMap<string, string>,
    onboardingFunnel?: OnboardingFunnelReport | null,
  ): void => {
    const summaryRec = summary as unknown as Record<string, unknown>;
    const normalizedOnboarding = normalizeOnboardingFunnel(onboardingFunnel);
    const overview = normalizeChronicleOverview(summaryRec);
    const normalizedDifficulties = DIFFICULTY_IDS.map((diff) =>
      resolveDifficultyItem(summaryRec, diff),
    );
    const safeRecentRuns = collectSafeRecentRuns(summaryRec, speciesNameById);
    const signature = buildChronicleSignature(
      overview,
      normalizedDifficulties,
      safeRecentRuns,
      isPreview,
      normalizedOnboarding,
    );
    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;
    syncBackupControls(isPreview);
    renderOnboardingProgress(normalizedOnboarding);

    runsTile.valueEl.textContent = `${overview.totalVictories} / ${overview.totalRuns} · ${overview.winRatePct}%`;
    floorTile.valueEl.textContent = `第 ${overview.bestFloor} 层`;
    streakTile.valueEl.textContent = `${overview.bestWinStreak} 连胜`;
    fastestTile.valueEl.textContent = formatTurnsLabel(overview.fastestVictoryTurns);

    diffCountEl.textContent = `${overview.clearedDifficultyCount}/${overview.totalDifficultyCount} 已通关`;

    safeClearChildren(diffGridEl);
    for (let i = 0; i < normalizedDifficulties.length; i += 1) {
      diffGridEl.appendChild(buildDifficultyCard(normalizedDifficulties[i]!));
    }

    ledgerCountEl.textContent = `近 ${safeRecentRuns.length} / 10 局`;
    safeClearChildren(ledgerEl);
    if (safeRecentRuns.length === 0) {
      ledgerEl.appendChild(
        createEl('p', 'nc-chronicle-empty', '尚无归档夜行记录，完成一局后将自动刻录。'),
      );
    } else {
      for (let i = 0; i < safeRecentRuns.length; i += 1) {
        ledgerEl.appendChild(buildRunRow(safeRecentRuns[i]!));
      }
    }
  };

  // =========================================================================
  // Keyboard Defense-in-Depth & Focus Trap
  // =========================================================================
  const getModalFocusables = (): readonly HTMLElement[] => {
    const candidates: readonly (HTMLButtonElement | HTMLTextAreaElement)[] = [
      closeBtn,
      backupInput,
      exportBtn,
      importMergeBtn,
      importReplaceBtn,
    ];
    const out: HTMLElement[] = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (el && !el.disabled && !el.hidden) {
        out.push(el);
      }
    }
    return out;
  };

  const hasHigherOpenDialog = (): boolean => {
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== dialog) {
        return true;
      }
    }
    if (typeof container.querySelectorAll === 'function') {
      const dialogs = container.querySelectorAll('[role="dialog"]');
      let seenSelf = false;
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg) {
          continue;
        }
        if (dlg === dialog) {
          seenSelf = true;
          continue;
        }
        if (!seenSelf) {
          continue;
        }
        const hiddenAncestor = typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
    }
    return false;
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || event.defaultPrevented) {
      return;
    }
    if (event.isComposing === true || event.key === 'Process') {
      return;
    }
    if (hasHigherOpenDialog()) {
      return;
    }

    const code = event.code ?? '';
    const key = event.key ?? '';

    if (key === 'Tab' || code === 'Tab') {
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const activeIndex = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIndex >= 0 || active === dialog;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === dialog) {
          event.preventDefault();
          last.focus?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        first.focus?.();
      }
      return;
    }

    if (key === 'Escape' || code === 'Escape') {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const insideBackupInput = event.target === backupInput || active === backupInput;
      if (insideBackupInput) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          backupInput.blur?.();
          closeBtn.focus?.();
        }
        return;
      }
      if (isEditableEventTarget(event.target) || isEditableEventTarget(active)) {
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

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  closeBtn.addEventListener('click', onCloseBtnClick);
  backdrop.addEventListener('click', onBackdropClick);
  exportBtn.addEventListener('click', handleExportClick);
  importMergeBtn.addEventListener('click', onImportMergeClick);
  importReplaceBtn.addEventListener('click', onImportReplaceClick);
  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  const hideSilently = (): void => {
    const wasOpen = openState;
    backupAsyncSeq += 1;
    openState = false;
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
    currentOnboardingFunnel = null;
    lastRenderSignature = null;
    resetOnboardingProgress();
    if (wasOpen) {
      restoreFocus();
    }
  };

  function open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void {
    if (destroyed || !isPlainRecord(summary)) {
      return;
    }
    const safeOptions = isPlainRecord(options) ? options : null;
    const rawIsPreview = safeOptions ? getOwnProp(safeOptions, 'isPreview') : undefined;
    const rawSpeciesMap = safeOptions ? getOwnProp(safeOptions, 'speciesNameById') : undefined;
    const rawOnboardingFunnel = safeOptions
      ? getOwnProp(safeOptions, 'onboardingFunnel')
      : undefined;

    const wasOpen = openState;
    const prevIsPreview = currentIsPreview;
    currentSummary = summary;
    currentIsPreview = rawIsPreview === true;
    currentSpeciesNameById = isReadonlyStringMapLike(rawSpeciesMap) ? rawSpeciesMap : undefined;
    currentOnboardingFunnel = isPlainRecord(rawOnboardingFunnel)
      ? (rawOnboardingFunnel as unknown as OnboardingFunnelReport)
      : null;

    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active: unknown = document.activeElement;
        previouslyFocused = isFocusableLike(active) ? active : null;
      }
      backupAsyncSeq += 1;
      backupInput.value = '';
      setBackupStatus(
        '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。',
        'idle',
      );
      openState = true;
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
    } else if (!prevIsPreview && currentIsPreview) {
      backupAsyncSeq += 1;
      backupInput.value = '';
    }

    renderSummary(summary, currentIsPreview, currentSpeciesNameById, currentOnboardingFunnel);

    if (!wasOpen) {
      closeBtn.focus?.();
    }
  }

  function update(summary: MetaChronicleSummary | null, options?: ChronicleModalOpenOptions): void {
    if (destroyed) {
      return;
    }
    if (summary === null) {
      currentSummary = null;
      currentOnboardingFunnel = null;
      lastRenderSignature = null;
      hideSilently();
      return;
    }
    if (!isPlainRecord(summary)) {
      return;
    }
    currentSummary = summary;
    const prevIsPreview = currentIsPreview;
    if (isPlainRecord(options)) {
      if (Object.prototype.hasOwnProperty.call(options, 'isPreview')) {
        const rawIsPreview = getOwnProp(options, 'isPreview');
        if (rawIsPreview !== undefined) {
          currentIsPreview = rawIsPreview === true;
        }
      }
      if (Object.prototype.hasOwnProperty.call(options, 'speciesNameById')) {
        const rawSpeciesMap = getOwnProp(options, 'speciesNameById');
        if (rawSpeciesMap !== undefined) {
          currentSpeciesNameById = isReadonlyStringMapLike(rawSpeciesMap)
            ? rawSpeciesMap
            : undefined;
        }
      }
      if (Object.prototype.hasOwnProperty.call(options, 'onboardingFunnel')) {
        const rawFunnel = getOwnProp(options, 'onboardingFunnel');
        if (rawFunnel !== undefined) {
          currentOnboardingFunnel = isPlainRecord(rawFunnel)
            ? (rawFunnel as unknown as OnboardingFunnelReport)
            : null;
        }
      }
    }
    if (!openState) {
      return;
    }
    if (prevIsPreview !== currentIsPreview) {
      if (!prevIsPreview && currentIsPreview) {
        backupAsyncSeq += 1;
        backupInput.value = '';
      }
      if (currentBackupStatusTone === 'idle') {
        setBackupStatus(
          '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。',
          'idle',
        );
      }
    }
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }
    renderSummary(summary, currentIsPreview, currentSpeciesNameById, currentOnboardingFunnel);
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    hideSilently();
    callbacks.onClose?.();
  }

  function isOpen(): boolean {
    return openState && !destroyed;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    destroyed = true;
    openState = false;
    backupAsyncSeq += 1;
    currentSummary = null;
    currentSpeciesNameById = undefined;
    currentOnboardingFunnel = null;
    lastRenderSignature = null;
    lastBackupControlsPreview = null;
    resetOnboardingProgress();

    closeBtn.removeEventListener('click', onCloseBtnClick);
    backdrop.removeEventListener('click', onBackdropClick);
    exportBtn.removeEventListener('click', handleExportClick);
    importMergeBtn.removeEventListener('click', onImportMergeClick);
    importReplaceBtn.removeEventListener('click', onImportReplaceClick);
    if (hasWindowListeners && typeof window !== 'undefined') {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    safeClearChildren(diffGridEl);
    safeClearChildren(ledgerEl);
    safeRemoveNode(backdrop);
    if (wasOpen) {
      restoreFocus();
    }
  }

  // Keep reference live for debug/type parity
  void currentSummary;

  return { root: backdrop, open, update, close, isOpen, destroy };
}
