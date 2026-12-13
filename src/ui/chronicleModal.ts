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
  MAX_BACKUP_CODE_CHARS,
  MAX_CHRONICLE_FLOOR,
  normalizeTransferCodeInput,
  type DifficultyId,
  type DifficultySummaryItem,
  type MetaBackupExportResult,
  type MetaBackupImportErrorReason,
  type MetaBackupImportMode,
  type MetaBackupProgressSnapshot,
  type MetaChronicleSummary,
  type RunChronicleEntry,
} from '../save/chronicle';

export type ChronicleImportCallbackResult =
  | { readonly ok: true; readonly mode: MetaBackupImportMode }
  | { readonly ok: false; readonly reason: string };

export type ChronicleBackupInspectCallbackResult =
  | {
      readonly ok: true;
      readonly incoming: MetaBackupProgressSnapshot;
      readonly current: MetaBackupProgressSnapshot | null;
      readonly isDowngradeVsCurrent: boolean;
      readonly downgradeReasons?: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

const BACKUP_DOWNGRADE_REASON_LABELS: Readonly<Record<string, string>> = {
  bound_species: '已契夜兽',
  seen_species: '已遇夜兽',
  codex_affixes: '词条收录',
  best_floor: '最高层数',
  runs_completed: '通关次数',
  runs_attempted: '探索局数',
  cleared_difficulties: '难度通关',
  unlocked_difficulties: '难度解锁',
  unlocked_relics: '已解遗物',
  unlocked_starters: '首发夜兽',
  unlocked_rules: '奇遇规则',
};

function formatBackupDowngradeSummary(reasons: readonly string[] | undefined): string | null {
  if (!Array.isArray(reasons) || reasons.length === 0) {
    return null;
  }
  const seen = new Set<string>();
  const labels: string[] = [];
  for (let i = 0; i < reasons.length; i += 1) {
    const code = reasons[i];
    if (typeof code !== 'string' || seen.has(code)) {
      continue;
    }
    const label = Object.prototype.hasOwnProperty.call(BACKUP_DOWNGRADE_REASON_LABELS, code)
      ? BACKUP_DOWNGRADE_REASON_LABELS[code]
      : undefined;
    if (label !== undefined) {
      seen.add(code);
      labels.push(label);
    }
  }
  return labels.length > 0 ? labels.join('、') : null;
}

export type ChronicleReplayExportCallbackResult =
  | {
      readonly ok: true;
      readonly code: string;
      readonly frameCount: number;
      readonly seed: number;
      readonly finalStateHash: string;
    }
  | { readonly ok: false; readonly reason: string };

export type ChronicleReplayVerifyCallbackResult =
  | {
      readonly ok: true;
      readonly seed: number;
      readonly frameCount: number;
      readonly peakFloor: number;
      readonly finalPhase: string;
      readonly finalStateHash: string;
      readonly difficultyId?: string;
      readonly starterSpeciesIds?: readonly string[];
    }
  | {
      readonly ok: false;
      readonly stage: 'decode' | 'verify';
      readonly reason: string;
      readonly firstDivergenceFrame?: number | null;
    };

export interface ChronicleModalCallbacks {
  readonly onExportBackup?: () => MetaBackupExportResult;
  readonly onInspectBackup?: (code: string) => ChronicleBackupInspectCallbackResult;
  readonly onImportBackup?: (
    code: string,
    mode: MetaBackupImportMode,
  ) => ChronicleImportCallbackResult;
  readonly onExportReplay?: () => ChronicleReplayExportCallbackResult;
  readonly onVerifyReplay?: (code: string) => ChronicleReplayVerifyCallbackResult;
  readonly onStartRunWithSeed?: (seed: number) => void;
  readonly onCopySaveDiagnostic?: () => string | null;
  readonly onClose?: () => void;
}

export interface ChronicleModalOpenOptions {
  readonly isPreview?: boolean;
  readonly speciesNameById?: ReadonlyMap<string, string>;
  readonly canExportReplay?: boolean;
  readonly replayFrameCount?: number;
  readonly replayUnavailableReason?: string | null;
  readonly canStartSeedRun?: boolean;
  readonly canCopySaveDiagnostic?: boolean;
  readonly activeSaveSlotId?: 0 | 1 | 2;
  readonly activeSlotStorageChars?: number;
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
const MAX_MODAL_REPLAY_NORMALIZE_CHARS = 1024 * 1024;
const BACKUP_PLACEHOLDER_LIVE = '粘贴 NC1-... 跨设备备份码...';
const BACKUP_PLACEHOLDER_LIVE_WITH_REPLAY = '粘贴 NC1-... 跨设备备份码或 NCR1-... 回放码...';
const BACKUP_PLACEHOLDER_PREVIEW = '预览模式已锁定备份码导入与导出（切换正式存档后可用）';
const BACKUP_IDLE_STATUS = '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。';
const BACKUP_IDLE_STATUS_WITH_REPLAY =
  '可生成/导入 NC1 备份码迁移跨设备进度，或导出/核验 NCR1 确定性回放码。';

let nextChronicleTitleId = 1;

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

function safeNonNegInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function winRateBpToPct(winRateBp: number): number {
  if (!Number.isFinite(winRateBp) || winRateBp <= 0) {
    return 0;
  }
  return Math.min(100, Math.floor(Math.floor(winRateBp) / 100));
}

function formatTurnsLabel(turns: number | null): string {
  if (turns === null || !Number.isFinite(turns) || turns < 0) {
    return '尚无通关';
  }
  return `${Math.floor(turns)} 回合`;
}

function formatStorageSizeLabel(chars: number): string {
  if (!Number.isFinite(chars) || chars <= 0) {
    return '0 B';
  }
  const safe = Math.floor(chars);
  if (safe < 1024) {
    return `${safe} B`;
  }
  return `${(safe / 1024).toFixed(1)} KiB`;
}

function formatActiveSlotLabel(slotId: 0 | 1 | 2 | undefined): string | null {
  return slotId === 0 || slotId === 1 || slotId === 2 ? `档位 ${slotId + 1}` : null;
}

export function formatDifficultyLabel(difficultyId: string): string {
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
  switch (reason) {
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
      return `导入失败：备份码校验未通过（${reason}）。`;
  }
}

function resolveSpeciesName(
  speciesId: string,
  speciesNameById?: ReadonlyMap<string, string>,
): string {
  const mapped = speciesNameById?.get(speciesId);
  return mapped !== undefined && mapped.length > 0 ? mapped : speciesId;
}

function resolveDefeatCauseLabel(
  entry: RunChronicleEntry,
  speciesNameById?: ReadonlyMap<string, string>,
): string | null {
  if (entry.outcome !== 'defeat') {
    return null;
  }
  const extendedCause = (entry as { readonly deathCause?: unknown }).deathCause;
  if (typeof extendedCause === 'string' && extendedCause.trim().length > 0) {
    const trimmed = extendedCause.trim();
    return speciesNameById?.get(trimmed) ?? trimmed;
  }
  if (typeof entry.finalFoeSpeciesId === 'string' && entry.finalFoeSpeciesId.trim().length > 0) {
    const trimmed = entry.finalFoeSpeciesId.trim();
    return resolveSpeciesName(trimmed, speciesNameById);
  }
  return null;
}

function resolveEntryMaxFloors(entry: RunChronicleEntry, safeMaxFloor: number): number {
  const extendedMax = (entry as { readonly maxFloors?: unknown }).maxFloors;
  if (typeof extendedMax === 'number' && Number.isFinite(extendedMax) && extendedMax >= 1) {
    return Math.max(safeMaxFloor, Math.floor(extendedMax));
  }
  return Math.max(safeMaxFloor, MAX_CHRONICLE_FLOOR);
}

function resolveDifficultyItem(
  summary: MetaChronicleSummary,
  difficulty: DifficultyId,
): DifficultySummaryItem {
  const difficulties = Array.isArray(summary.difficulties) ? summary.difficulties : [];
  for (let i = 0; i < difficulties.length; i += 1) {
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

function buildChronicleSignature(
  summary: MetaChronicleSummary,
  isPreview: boolean,
  speciesNameById?: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [
    isPreview ? '1' : '0',
    String(safeNonNegInt(summary.totalRuns)),
    String(safeNonNegInt(summary.totalVictories)),
    String(winRateBpToPct(summary.winRateBp)),
    String(safeNonNegInt(summary.bestFloor)),
    String(safeNonNegInt(summary.bestWinStreak)),
    String(safeNonNegInt(summary.currentBestStreak)),
    summary.fastestVictoryTurns === null ? '' : String(safeNonNegInt(summary.fastestVictoryTurns)),
    String(safeNonNegInt(summary.clearedDifficultyCount)),
    String(safeNonNegInt(summary.totalDifficultyCount)),
  ];

  for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
    const diff = DIFFICULTY_IDS[i]!;
    const item = resolveDifficultyItem(summary, diff);
    parts.push(
      `${SIG_GROUP}${diff}${SIG_RECORD}${item.unlocked ? '1' : '0'}${SIG_RECORD}${item.cleared ? '1' : '0'}` +
        `${SIG_RECORD}${safeNonNegInt(item.runs)}${SIG_RECORD}${safeNonNegInt(item.victories)}` +
        `${SIG_RECORD}${winRateBpToPct(item.winRateBp)}${SIG_RECORD}${safeNonNegInt(item.bestStreak)}` +
        `${SIG_RECORD}${item.fastestVictoryTurns === null ? '' : safeNonNegInt(item.fastestVictoryTurns)}`,
    );
  }

  const recentRuns = Array.isArray(summary.recentRuns) ? summary.recentRuns : [];
  parts.push(`${SIG_GROUP}${recentRuns.length}`);
  for (let i = 0; i < recentRuns.length; i += 1) {
    const run = recentRuns[i];
    if (!run) {
      continue;
    }
    const safeFloor = Math.max(1, safeNonNegInt(run.maxFloor));
    const maxFloors = resolveEntryMaxFloors(run, safeFloor);
    const partySpeciesIds: readonly string[] = Array.isArray(run.partySpeciesIds)
      ? run.partySpeciesIds
      : [];
    const partyNames = partySpeciesIds
      .map((id) => resolveSpeciesName(id, speciesNameById))
      .join(',');
    const defeatCause = resolveDefeatCauseLabel(run, speciesNameById) ?? '';
    parts.push(
      `${SIG_RECORD}${safeNonNegInt(run.runNumber)}${SIG_FIELD}${run.outcome}${SIG_FIELD}${run.difficulty}` +
        `${SIG_FIELD}${safeFloor}/${maxFloors}${SIG_FIELD}${safeNonNegInt(run.turns)}` +
        `${SIG_FIELD}${safeNonNegInt(run.defeatedCount)}${SIG_FIELD}${safeNonNegInt(run.bondedCount)}` +
        `${SIG_FIELD}${partyNames}${SIG_FIELD}${defeatCause}`,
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

export function mountChronicleModal(
  container: HTMLElement,
  callbacks: ChronicleModalCallbacks,
): ChronicleModalController {
  let destroyed = false;
  let openState = false;
  let currentSummary: MetaChronicleSummary | null = null;
  let currentIsPreview = false;
  let currentCanExportReplay = false;
  let currentReplayFrameCount: number | undefined;
  let currentReplayUnavailableReason: string | null | undefined;
  let currentCanStartSeedRun = false;
  let currentCanCopySaveDiagnostic = callbacks.onCopySaveDiagnostic !== undefined;
  let lastVerifiedReplaySeed: number | null = null;
  let armedReplaceCode: string | null = null;
  let currentActiveSaveSlotId: 0 | 1 | 2 | undefined;
  let currentActiveSlotStorageChars: number | undefined;
  let currentSpeciesNameById: ReadonlyMap<string, string> | undefined;
  let lastRenderSignature: string | null = null;
  let lastBackupControlsPreview: boolean | null = null;
  let lastReplayCanExport: boolean | null = null;
  let lastReplayControlsKey: string | null = null;
  let lastStartSeedKey: string | null = null;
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
  closeBtn.dataset.action = 'close';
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
  ledgerSection.appendChild(ledgerHead);
  ledgerSection.appendChild(ledgerEl);
  dialog.appendChild(ledgerSection);

  // 4b. Portable Backup (NC1-...) Panel
  const backupSection = createEl('section', 'nc-chronicle-section nc-chronicle-backup');
  backupSection.setAttribute('aria-label', '跨设备存档备份');
  const backupHead = createEl('div', 'nc-chronicle-section-head');
  backupHead.appendChild(createEl('h3', 'nc-chronicle-section-title', '跨设备备份码（NC1）'));
  const backupMetaEl = createEl('span', 'nc-chronicle-section-meta', '防篡改校验 · 本地导入导出');
  backupHead.appendChild(backupMetaEl);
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

  const replayActions = createEl('div', 'nc-chronicle-replay-actions');
  const exportReplayBtn = createEl(
    'button',
    'nc-btn nc-chronicle-replay-export-btn',
    '导出本局回放码 (NCR1)',
  );
  exportReplayBtn.type = 'button';
  exportReplayBtn.dataset.action = 'export-replay';
  exportReplayBtn.hidden = callbacks.onExportReplay === undefined;

  const verifyReplayBtn = createEl(
    'button',
    'nc-btn nc-chronicle-replay-verify-btn',
    '核验回放码 (NCR1)',
  );
  verifyReplayBtn.type = 'button';
  verifyReplayBtn.dataset.action = 'verify-replay';
  verifyReplayBtn.hidden = callbacks.onVerifyReplay === undefined;

  const startSeedRunBtn = createEl(
    'button',
    'nc-btn nc-btn--amber nc-chronicle-replay-seed-btn',
    '按此种子启程',
  );
  startSeedRunBtn.type = 'button';
  startSeedRunBtn.dataset.action = 'start-seed-run';
  startSeedRunBtn.hidden = true;

  const copyDiagBtn = createEl('button', 'nc-btn nc-chronicle-diag-btn', '复制存档诊断');
  copyDiagBtn.type = 'button';
  copyDiagBtn.dataset.action = 'copy-save-diagnostic';
  copyDiagBtn.hidden = callbacks.onCopySaveDiagnostic === undefined;

  const hasReplayActions =
    callbacks.onExportReplay !== undefined || callbacks.onVerifyReplay !== undefined;
  const hasUtilityActions = hasReplayActions || callbacks.onCopySaveDiagnostic !== undefined;
  const livePlaceholder = hasReplayActions
    ? BACKUP_PLACEHOLDER_LIVE_WITH_REPLAY
    : BACKUP_PLACEHOLDER_LIVE;
  const idleBackupStatus = hasReplayActions ? BACKUP_IDLE_STATUS_WITH_REPLAY : BACKUP_IDLE_STATUS;

  replayActions.hidden = !hasUtilityActions;
  replayActions.appendChild(exportReplayBtn);
  replayActions.appendChild(verifyReplayBtn);
  replayActions.appendChild(startSeedRunBtn);
  replayActions.appendChild(copyDiagBtn);
  backupSection.appendChild(replayActions);

  const backupStatusEl = createEl(
    'div',
    'nc-chronicle-backup-status nc-chronicle-backup-status--idle',
    idleBackupStatus,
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
    backupStatusEl.classList.toggle('nc-chronicle-backup-status--idle', tone === 'idle');
    backupStatusEl.classList.toggle('nc-chronicle-backup-status--ok', tone === 'ok');
    backupStatusEl.classList.toggle('nc-chronicle-backup-status--error', tone === 'error');
    backupStatusEl.hidden = currentIsPreview && tone !== 'error';
  };

  const disarmReplaceImport = (): void => {
    if (armedReplaceCode === null && importReplaceBtn.textContent === '覆盖导入') {
      return;
    }
    armedReplaceCode = null;
    importReplaceBtn.textContent = '覆盖导入';
    if (typeof importReplaceBtn.removeAttribute === 'function') {
      importReplaceBtn.removeAttribute('data-confirm-armed');
    } else if (importReplaceBtn.dataset !== undefined) {
      delete importReplaceBtn.dataset.confirmArmed;
    }
    const targetSlotLabel = !currentIsPreview
      ? (formatActiveSlotLabel(currentActiveSaveSlotId) ?? '当前档位')
      : '当前档位';
    const replaceTitle = currentIsPreview
      ? '预览模式已锁定备份码覆盖导入。'
      : targetSlotLabel === '当前档位'
        ? '使用上方 NC1 备份码覆盖当前档位档案'
        : `使用上方 NC1 备份码覆盖${targetSlotLabel} 档案`;
    importReplaceBtn.title = replaceTitle;
    importReplaceBtn.setAttribute('aria-label', replaceTitle);
  };

  const syncStartSeedRunButton = (): void => {
    const visible =
      !currentIsPreview &&
      callbacks.onStartRunWithSeed !== undefined &&
      lastVerifiedReplaySeed !== null;
    const nextStartSeedKey = visible
      ? `1:${lastVerifiedReplaySeed}:${currentCanStartSeedRun ? 1 : 0}`
      : '0';
    if (lastStartSeedKey === nextStartSeedKey) {
      return;
    }
    lastStartSeedKey = nextStartSeedKey;
    const wasFocused =
      openState &&
      typeof document !== 'undefined' &&
      document.activeElement === startSeedRunBtn;
    startSeedRunBtn.hidden = !visible;
    if (!visible || lastVerifiedReplaySeed === null) {
      startSeedRunBtn.disabled = true;
      startSeedRunBtn.textContent = '按此种子启程';
      startSeedRunBtn.title = '';
      startSeedRunBtn.setAttribute('aria-label', '按此种子启程');
    } else {
      const seed = lastVerifiedReplaySeed;
      startSeedRunBtn.textContent = `按种子 ${seed} 启程`;
      startSeedRunBtn.disabled = !currentCanStartSeedRun;
      const seedTitle = currentCanStartSeedRun
        ? `使用已核验回放的种子 ${seed} 开启新夜行`
        : '当前有进行中的夜行，返回归灯据点或结束本局后可按此种子启程';
      startSeedRunBtn.title = seedTitle;
      startSeedRunBtn.setAttribute('aria-label', seedTitle);
    }
    if (wasFocused && (startSeedRunBtn.hidden || startSeedRunBtn.disabled)) {
      const fallback =
        !verifyReplayBtn.hidden && !verifyReplayBtn.disabled ? verifyReplayBtn : closeBtn;
      if (
        (fallback.isConnected === undefined || fallback.isConnected) &&
        typeof fallback.focus === 'function'
      ) {
        fallback.focus();
      }
    }
  };

  const syncBackupControls = (
    isPreview: boolean,
    canExportReplay: boolean,
    canCopySaveDiagnostic: boolean,
    replayFrameCount?: number,
    replayUnavailableReason?: string | null,
    activeSaveSlotId?: 0 | 1 | 2,
    activeSlotStorageChars?: number,
  ): void => {
    const safeFrameCount =
      replayFrameCount !== undefined && Number.isFinite(replayFrameCount) && replayFrameCount >= 0
        ? Math.floor(replayFrameCount)
        : null;
    const validSlot =
      activeSaveSlotId === 0 || activeSaveSlotId === 1 || activeSaveSlotId === 2
        ? activeSaveSlotId
        : null;
    const safeSlotChars =
      activeSlotStorageChars !== undefined &&
      Number.isFinite(activeSlotStorageChars) &&
      activeSlotStorageChars >= 0
        ? Math.floor(activeSlotStorageChars)
        : null;
    const reasonKey = replayUnavailableReason ?? '';
    const replayControlsKey = `${safeFrameCount ?? ''}:${reasonKey}:${validSlot ?? ''}:${safeSlotChars ?? ''}:${canCopySaveDiagnostic ? 1 : 0}`;
    if (
      lastBackupControlsPreview === isPreview &&
      lastReplayCanExport === canExportReplay &&
      lastReplayControlsKey === replayControlsKey
    ) {
      return;
    }
    lastBackupControlsPreview = isPreview;
    lastReplayCanExport = canExportReplay;
    lastReplayControlsKey = replayControlsKey;
    if (!isPreview && validSlot !== null) {
      backupMetaEl.textContent =
        safeSlotChars !== null
          ? `当前档位 ${validSlot + 1} · 占用 ${formatStorageSizeLabel(safeSlotChars)} · 防篡改校验`
          : `当前档位 ${validSlot + 1} · 防篡改校验 · 本地导入导出`;
    } else {
      backupMetaEl.textContent = '防篡改校验 · 本地导入导出';
    }
    previewNoticeEl.hidden = !isPreview;
    backupStatusEl.hidden = isPreview && currentBackupStatusTone !== 'error';
    backupSection.classList.toggle('nc-chronicle-backup--preview-locked', isPreview);
    backupInput.disabled = isPreview;
    backupInput.readOnly = isPreview;
    if (isPreview) {
      backupInput.setAttribute('aria-disabled', 'true');
    } else if (typeof backupInput.removeAttribute === 'function') {
      backupInput.removeAttribute('aria-disabled');
    } else {
      backupInput.setAttribute('aria-disabled', 'false');
    }
    backupInput.placeholder = isPreview ? BACKUP_PLACEHOLDER_PREVIEW : livePlaceholder;
    exportBtn.disabled = isPreview || callbacks.onExportBackup === undefined;
    importMergeBtn.disabled = isPreview || callbacks.onImportBackup === undefined;
    importReplaceBtn.disabled = isPreview || callbacks.onImportBackup === undefined;
    const slotLabel = !isPreview ? formatActiveSlotLabel(validSlot ?? undefined) : null;
    const targetSlotLabel = slotLabel ?? '当前档位';
    const exportTitle = isPreview
      ? '预览模式已锁定备份码导出。'
      : slotLabel !== null
        ? `生成并复制${slotLabel} 的 NC1 跨设备备份码`
        : '生成并复制当前档位的 NC1 跨设备备份码';
    exportBtn.title = exportTitle;
    exportBtn.setAttribute('aria-label', exportTitle);
    const mergeTitle = isPreview
      ? '预览模式已锁定备份码导入。'
      : `将上方 NC1 备份码合并导入至${targetSlotLabel}（保留更高进度）`;
    importMergeBtn.title = mergeTitle;
    importMergeBtn.setAttribute('aria-label', mergeTitle);
    if (armedReplaceCode === null) {
      const replaceTitle = isPreview
        ? '预览模式已锁定备份码覆盖导入。'
        : slotLabel !== null
          ? `使用上方 NC1 备份码覆盖${slotLabel} 档案`
          : '使用上方 NC1 备份码覆盖当前档位档案';
      importReplaceBtn.title = replaceTitle;
      importReplaceBtn.setAttribute('aria-label', replaceTitle);
    }
    exportReplayBtn.disabled =
      isPreview || !canExportReplay || callbacks.onExportReplay === undefined;
    verifyReplayBtn.disabled = isPreview || callbacks.onVerifyReplay === undefined;

    const diagWasFocused =
      openState && typeof document !== 'undefined' && document.activeElement === copyDiagBtn;
    const diagDisabled =
      isPreview || !canCopySaveDiagnostic || callbacks.onCopySaveDiagnostic === undefined;
    copyDiagBtn.disabled = diagDisabled;
    const copyDiagTitle = isPreview
      ? '预览模式已锁定存档诊断导出。'
      : !canCopySaveDiagnostic
        ? '隔离试玩模式未连接本地存档槽位，暂不可导出存档诊断。'
        : '只读生成三槽存档健康与占用诊断（不含原始存档正文）并复制至剪贴板。';
    copyDiagBtn.title = copyDiagTitle;
    copyDiagBtn.setAttribute('aria-label', copyDiagTitle);
    if (diagWasFocused && (copyDiagBtn.hidden || copyDiagBtn.disabled)) {
      if (
        (closeBtn.isConnected === undefined || closeBtn.isConnected) &&
        typeof closeBtn.focus === 'function'
      ) {
        closeBtn.focus();
      }
    }

    const exportReplayTitle = isPreview
      ? '预览模式已锁定回放码导出。'
      : !canExportReplay
        ? formatReplayExportError(replayUnavailableReason ?? 'resumed_mid_run')
        : safeFrameCount !== null
          ? `导出本局完整 NCR1 回放码（已记录 ${safeFrameCount} 步 · 支持跨刷新续录与核验）`
          : '导出本局完整 NCR1 回放码（支持跨刷新续录与核验）';
    exportReplayBtn.title = exportReplayTitle;
    exportReplayBtn.setAttribute('aria-label', exportReplayTitle);

    const verifyReplayTitle = isPreview
      ? '预览模式已锁定回放码核验。'
      : '核验上方文本框中的 NCR1 回放码，逐帧复演并校验状态哈希。';
    verifyReplayBtn.title = verifyReplayTitle;
    verifyReplayBtn.setAttribute('aria-label', verifyReplayTitle);
  };

  const handleExportClick = (): void => {
    if (destroyed || !openState || currentIsPreview || callbacks.onExportBackup === undefined) {
      return;
    }
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    backupAsyncSeq += 1;
    const seq = backupAsyncSeq;
    const exportSlotLabel = formatActiveSlotLabel(currentActiveSaveSlotId);
    const res = callbacks.onExportBackup();
    if (!res.ok) {
      setBackupStatus(formatBackupExportError(res.reason), 'error');
      return;
    }
    backupInput.value = res.code;
    backupInput.select?.();

    const codeLen = res.code.length;
    const copiedStatus =
      exportSlotLabel !== null
        ? `已生成 ${exportSlotLabel} NC1 备份码（${codeLen} 字符，已复制至剪贴板）`
        : '已生成 NC1 备份码（已复制至剪贴板）';
    const manualStatus =
      exportSlotLabel !== null
        ? `已生成 ${exportSlotLabel} NC1 备份码（${codeLen} 字符），请手动全选复制`
        : '已生成 NC1 备份码，请手动全选复制';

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
          setBackupStatus(manualStatus, 'ok');
          (maybePromise as PromiseLike<unknown>).then(
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus(copiedStatus, 'ok');
              }
            },
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus(manualStatus, 'ok');
              }
            },
          );
          return;
        }
        setBackupStatus(copiedStatus, 'ok');
        return;
      } catch {
        setBackupStatus(manualStatus, 'ok');
        return;
      }
    }
    setBackupStatus(manualStatus, 'ok');
  };

  const handleImport = (mode: MetaBackupImportMode): void => {
    if (destroyed || !openState || currentIsPreview || callbacks.onImportBackup === undefined) {
      return;
    }
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    backupAsyncSeq += 1;
    const rawInput = typeof backupInput.value === 'string' ? backupInput.value : '';
    const rawCode =
      rawInput.length <= MAX_BACKUP_CODE_CHARS
        ? rawInput.replace(/^[\s\u200B-\u200D\uFEFF\u2060\u00AD]+/, '').trim()
        : rawInput;
    if (rawCode.length === 0) {
      disarmReplaceImport();
      setBackupStatus(formatBackupImportError('empty'), 'error');
      return;
    }
    if (/^Nightcodex\s+存档诊断(?:\s|\||$)/.test(rawCode)) {
      disarmReplaceImport();
      setBackupStatus('检测到输入框中是存档诊断文本，请先粘贴 NC1-... 跨设备备份码再导入。', 'error');
      return;
    }
    const normalizedCode =
      rawInput.length <= MAX_BACKUP_CODE_CHARS
        ? normalizeTransferCodeInput(rawCode)
        : rawCode;
    if (normalizedCode.length === 0) {
      disarmReplaceImport();
      setBackupStatus(formatBackupImportError('empty'), 'error');
      return;
    }
    if (callbacks.onVerifyReplay !== undefined && /^NCR\d+-/i.test(normalizedCode)) {
      disarmReplaceImport();
      setBackupStatus(
        '检测到这是 NCR1 回放码而非 NC1 备份码，请点击下方「核验回放码 (NCR1)」。',
        'error',
      );
      return;
    }
    const slotLabel = formatActiveSlotLabel(currentActiveSaveSlotId);
    const targetSlotLabel = slotLabel ?? '当前档位';
    if (mode === 'replace' && callbacks.onInspectBackup !== undefined) {
      if (armedReplaceCode !== normalizedCode) {
        const inspected = callbacks.onInspectBackup(normalizedCode);
        if (!inspected.ok) {
          disarmReplaceImport();
          setBackupStatus(formatBackupImportError(inspected.reason), 'error');
          return;
        }
        armedReplaceCode = normalizedCode;
        importReplaceBtn.textContent = '确认覆盖导入';
        importReplaceBtn.setAttribute('data-confirm-armed', 'true');
        const confirmTitle = `再次点击将用上方 NC1 备份码覆盖${targetSlotLabel}（按 Esc 或修改文本取消）`;
        importReplaceBtn.title = confirmTitle;
        importReplaceBtn.setAttribute('aria-label', confirmTitle);
        const inc = inspected.incoming;
        if (inspected.isDowngradeVsCurrent && inspected.current !== null) {
          const cur = inspected.current;
          const lossSummary = formatBackupDowngradeSummary(inspected.downgradeReasons);
          const lossPart = lossSummary !== null ? `｜将回退：${lossSummary}` : '';
          setBackupStatus(
            `⚠ 检测到该备份进度低于当前档案（备份：兽谱 ${inc.boundSpeciesCount}/${inc.totalSpeciesCount} · 已潜 ${inc.runsAttempted} 局 · 最高第 ${inc.bestFloor} 层｜当前：兽谱 ${cur.boundSpeciesCount}/${cur.totalSpeciesCount} · 已潜 ${cur.runsAttempted} 局 · 最高第 ${cur.bestFloor} 层${lossPart}）。再次点击「确认覆盖导入」将覆盖${targetSlotLabel}，或改点「合并导入」。`,
            'error',
          );
        } else {
          setBackupStatus(
            `已校验 NC1 备份码（兽谱 ${inc.boundSpeciesCount}/${inc.totalSpeciesCount} · 已潜 ${inc.runsAttempted} 局 · 通关 ${inc.runsCompleted} 局 · 最高第 ${inc.bestFloor} 层）。再次点击「确认覆盖导入」将覆盖${targetSlotLabel}（按 Esc 或修改文本取消）。`,
            'ok',
          );
        }
        return;
      }
      disarmReplaceImport();
    } else {
      disarmReplaceImport();
    }
    const res = callbacks.onImportBackup(normalizedCode, mode);
    if (!res.ok) {
      setBackupStatus(formatBackupImportError(res.reason), 'error');
      return;
    }
    if (res.mode === 'merge') {
      setBackupStatus(
        slotLabel !== null
          ? `已合并导入备份码至${slotLabel}，更高进度与夜行记录已保留。`
          : '已合并导入备份码，更高进度与夜行记录已保留。',
        'ok',
      );
    } else {
      setBackupStatus(
        slotLabel !== null
          ? `已覆盖导入备份码至${slotLabel}，${slotLabel} 档案已同步完成。`
          : '已覆盖导入备份码，当前档案已同步完成。',
        'ok',
      );
    }
  };

  const onImportMergeClick = (): void => {
    handleImport('merge');
  };

  const onImportReplaceClick = (): void => {
    handleImport('replace');
  };

  const formatReplayVerifyError = (
    res: Extract<ChronicleReplayVerifyCallbackResult, { readonly ok: false }>,
  ): string => {
    if (res.reason === 'empty_code') {
      return '请先在上方输入框粘贴 NCR1-... 回放码。';
    }
    if (res.reason === 'unsupported_version') {
      return '不支持该回放码版本（仅支持 NCR1）。';
    }
    if (res.reason === 'oversized') {
      return '回放码长度超出上限，请确认未粘贴多余内容。';
    }
    if (res.reason === 'content_fingerprint_mismatch') {
      return '内容包版本指纹不一致，无法在当前版本复现该回放。';
    }
    if (
      res.firstDivergenceFrame !== undefined &&
      res.firstDivergenceFrame !== null &&
      Number.isInteger(res.firstDivergenceFrame)
    ) {
      return `第 ${res.firstDivergenceFrame} 帧确定性状态分叉，回放核验未通过。`;
    }
    if (res.stage === 'decode') {
      return '回放码格式无效或校验和受损，请确认粘贴完整。';
    }
    return '回放核验未通过，请确认代码完整无误。';
  };

  const formatReplayExportError = (reason: string): string => {
    if (reason === 'resumed_mid_run') {
      return '本局为续玩残局，暂不支持导出完整 NCR1 回放码。';
    }
    if (reason === 'awaiting_embark') {
      return '尚未提灯出征，开局后即可导出本局 NCR1 回放码。';
    }
    if (reason === 'preview_mode') {
      return '预览模式已锁定回放码导出。';
    }
    if (reason === 'input_limit_exceeded') {
      return '本局步数超出单次回放录制上限，暂不可导出。';
    }
    return '本局暂不可导出回放码（续玩残局或尚未开局）。';
  };

  const handleExportReplayClick = (): void => {
    if (
      destroyed ||
      !openState ||
      currentIsPreview ||
      !currentCanExportReplay ||
      callbacks.onExportReplay === undefined
    ) {
      return;
    }
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    backupAsyncSeq += 1;
    const seq = backupAsyncSeq;
    const res = callbacks.onExportReplay();
    if (!res.ok) {
      setBackupStatus(formatReplayExportError(res.reason), 'error');
      return;
    }
    backupInput.value = res.code;
    backupInput.select?.();
    const hashShort = res.finalStateHash.slice(0, 8);
    const baseMsg = `✓ 已生成本局 NCR1 回放码（种子 ${res.seed} · ${res.frameCount} 步 · 哈希 ${hashShort}）`;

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
          setBackupStatus(`${baseMsg}，请手动全选复制`, 'ok');
          (maybePromise as PromiseLike<unknown>).then(
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus(`${baseMsg}（已复制至剪贴板）`, 'ok');
              }
            },
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus(`${baseMsg}，请手动全选复制`, 'ok');
              }
            },
          );
          return;
        }
        setBackupStatus(`${baseMsg}（已复制至剪贴板）`, 'ok');
        return;
      } catch {
        setBackupStatus(`${baseMsg}，请手动全选复制`, 'ok');
        return;
      }
    }
    setBackupStatus(`${baseMsg}，请手动全选复制`, 'ok');
  };

  const handleVerifyReplayClick = (): void => {
    if (destroyed || !openState || currentIsPreview || callbacks.onVerifyReplay === undefined) {
      return;
    }
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    backupAsyncSeq += 1;
    const rawInput = typeof backupInput.value === 'string' ? backupInput.value : '';
    const rawCode =
      rawInput.length <= MAX_MODAL_REPLAY_NORMALIZE_CHARS
        ? rawInput.replace(/^[\s\u200B-\u200D\uFEFF\u2060\u00AD]+/, '').trim()
        : rawInput;
    if (rawCode.length === 0) {
      setBackupStatus('请先在上方输入框粘贴 NCR1-... 回放码。', 'error');
      return;
    }
    if (/^Nightcodex\s+存档诊断(?:\s|\||$)/.test(rawCode)) {
      setBackupStatus('检测到输入框中是存档诊断文本，请先粘贴 NCR1-... 回放码再核验。', 'error');
      return;
    }
    const normalizedCode =
      rawInput.length <= MAX_MODAL_REPLAY_NORMALIZE_CHARS
        ? normalizeTransferCodeInput(rawCode)
        : rawCode;
    if (normalizedCode.length === 0) {
      setBackupStatus('请先在上方输入框粘贴 NCR1-... 回放码。', 'error');
      return;
    }
    if (callbacks.onImportBackup !== undefined && /^NC\d+-/i.test(normalizedCode)) {
      setBackupStatus(
        '检测到这是 NC1 跨设备备份码而非 NCR1 回放码，请点击上方「合并导入」或「覆盖导入」。',
        'error',
      );
      return;
    }
    const res = callbacks.onVerifyReplay(normalizedCode);
    if (!res.ok) {
      setBackupStatus(formatReplayVerifyError(res), 'error');
      return;
    }
    const hashShort = res.finalStateHash.slice(0, 8);
    const outcomeLabel =
      res.finalPhase === 'victory'
        ? '凯旋'
        : res.finalPhase === 'gameover'
          ? '止步'
          : '进行中';
    const diffPart =
      typeof res.difficultyId === 'string' && res.difficultyId.trim().length > 0
        ? ` · ${formatDifficultyLabel(res.difficultyId.trim())}`
        : '';
    const squadNames = Array.isArray(res.starterSpeciesIds)
      ? res.starterSpeciesIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(0, 3)
          .map((id) => resolveSpeciesName(id.trim(), currentSpeciesNameById))
      : [];
    const squadPart = squadNames.length > 0 ? ` · 队伍 ${squadNames.join(' / ')}` : '';
    setBackupStatus(
      `✓ 回放核验通过：种子 ${res.seed} · ${outcomeLabel}${diffPart} · ${res.frameCount} 步 · 最高第 ${res.peakFloor} 层${squadPart} · 哈希一致 (${hashShort})`,
      'ok',
    );
    lastVerifiedReplaySeed =
      typeof res.seed === 'number' &&
      Number.isInteger(res.seed) &&
      res.seed >= 0 &&
      res.seed <= 0xffffffff
        ? res.seed
        : null;
    syncStartSeedRunButton();
  };

  const handleStartSeedRunClick = (): void => {
    if (
      destroyed ||
      !openState ||
      currentIsPreview ||
      !currentCanStartSeedRun ||
      lastVerifiedReplaySeed === null ||
      callbacks.onStartRunWithSeed === undefined
    ) {
      return;
    }
    const seed = lastVerifiedReplaySeed;
    disarmReplaceImport();
    hideSilently();
    callbacks.onStartRunWithSeed(seed);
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

  const buildRunRow = (
    entry: RunChronicleEntry,
    speciesNameById?: ReadonlyMap<string, string>,
  ): HTMLDivElement => {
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
    top.appendChild(
      createEl('span', 'nc-chronicle-diff-tag', formatDifficultyLabel(entry.difficulty)),
    );

    const safeFloor = Math.max(1, safeNonNegInt(entry.maxFloor));
    const maxFloors = resolveEntryMaxFloors(entry, safeFloor);
    const stats = createEl('div', 'nc-chronicle-run-stats nc-num');
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `第 ${safeFloor}/${maxFloors} 层`));
    stats.appendChild(createEl('span', 'nc-chronicle-run-chip', `${safeNonNegInt(entry.turns)} 回合`));
    stats.appendChild(
      createEl('span', 'nc-chronicle-run-chip', `胜 ${safeNonNegInt(entry.defeatedCount)} 战`),
    );
    stats.appendChild(
      createEl('span', 'nc-chronicle-run-chip nc-chronicle-run-chip--jade', `新契 +${safeNonNegInt(entry.bondedCount)}`),
    );
    top.appendChild(stats);
    row.appendChild(top);

    const detail = createEl('div', 'nc-chronicle-run-detail');
    const partySpeciesIds: readonly string[] = Array.isArray(entry.partySpeciesIds)
      ? entry.partySpeciesIds
      : [];
    const partyNames =
      partySpeciesIds.length > 0
        ? partySpeciesIds.map((id) => resolveSpeciesName(id, speciesNameById)).join(' · ')
        : '未记录';
    detail.appendChild(createEl('span', 'nc-chronicle-run-party', `阵容：${partyNames}`));

    const defeatCause = resolveDefeatCauseLabel(entry, speciesNameById);
    if (defeatCause !== null) {
      detail.appendChild(createEl('span', 'nc-chronicle-run-cause', `止步于：${defeatCause}`));
    }
    row.appendChild(detail);

    return row;
  };

  const handleCopySaveDiagnosticClick = (): void => {
    if (
      destroyed ||
      !openState ||
      currentIsPreview ||
      !currentCanCopySaveDiagnostic ||
      callbacks.onCopySaveDiagnostic === undefined
    ) {
      return;
    }
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    backupAsyncSeq += 1;
    const seq = backupAsyncSeq;
    let text: string | null = null;
    try {
      text = callbacks.onCopySaveDiagnostic();
    } catch {
      text = null;
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      setBackupStatus('当前本地存储不可用，暂无法生成存档诊断。', 'error');
      return;
    }
    backupInput.value = text;
    backupInput.select?.();

    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as { readonly clipboard?: { readonly writeText?: (value: string) => unknown } })
        : undefined;
    const writeText = nav?.clipboard?.writeText;
    if (typeof writeText === 'function') {
      try {
        const maybePromise = writeText.call(nav?.clipboard, text);
        if (
          maybePromise !== null &&
          typeof maybePromise === 'object' &&
          typeof (maybePromise as PromiseLike<unknown>).then === 'function'
        ) {
          setBackupStatus('✓ 已生成三槽存档诊断，请在上方文本框手动全选复制', 'ok');
          (maybePromise as PromiseLike<unknown>).then(
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus('✓ 已生成三槽存档诊断（已复制至剪贴板，不含原始存档正文）', 'ok');
              }
            },
            () => {
              if (!destroyed && openState && seq === backupAsyncSeq) {
                setBackupStatus('✓ 已生成三槽存档诊断，请在上方文本框手动全选复制', 'ok');
              }
            },
          );
          return;
        }
        setBackupStatus('✓ 已生成三槽存档诊断（已复制至剪贴板，不含原始存档正文）', 'ok');
        return;
      } catch {
        setBackupStatus('✓ 已生成三槽存档诊断，请在上方文本框手动全选复制', 'ok');
        return;
      }
    }
    setBackupStatus('✓ 已生成三槽存档诊断，请在上方文本框手动全选复制', 'ok');
  };

  const renderSummary = (
    summary: MetaChronicleSummary,
    isPreview: boolean,
    speciesNameById?: ReadonlyMap<string, string>,
  ): void => {
    syncBackupControls(
      isPreview,
      currentCanExportReplay,
      currentCanCopySaveDiagnostic,
      currentReplayFrameCount,
      currentReplayUnavailableReason,
      currentActiveSaveSlotId,
      currentActiveSlotStorageChars,
    );
    syncStartSeedRunButton();
    const signature = buildChronicleSignature(summary, isPreview, speciesNameById);
    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    const totalRuns = safeNonNegInt(summary.totalRuns);
    const totalVictories = safeNonNegInt(summary.totalVictories);
    const winRatePct = winRateBpToPct(summary.winRateBp);
    const bestFloor = safeNonNegInt(summary.bestFloor);
    const bestWinStreak = safeNonNegInt(summary.bestWinStreak);

    runsTile.valueEl.textContent = `${totalVictories} / ${totalRuns} · ${winRatePct}%`;
    floorTile.valueEl.textContent = `第 ${bestFloor} 层`;
    streakTile.valueEl.textContent = `${bestWinStreak} 连胜`;
    fastestTile.valueEl.textContent = formatTurnsLabel(summary.fastestVictoryTurns);

    const clearedCount = safeNonNegInt(summary.clearedDifficultyCount);
    const totalDiffCount = Math.max(DIFFICULTY_IDS.length, safeNonNegInt(summary.totalDifficultyCount));
    diffCountEl.textContent = `${clearedCount}/${totalDiffCount} 已通关`;

    diffGridEl.replaceChildren();
    for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
      const diff = DIFFICULTY_IDS[i]!;
      const item = resolveDifficultyItem(summary, diff);
      diffGridEl.appendChild(buildDifficultyCard(item));
    }

    const recentRuns = Array.isArray(summary.recentRuns) ? summary.recentRuns : [];
    ledgerCountEl.textContent = `近 ${recentRuns.length} / 10 局`;
    ledgerEl.replaceChildren();
    if (recentRuns.length === 0) {
      ledgerEl.appendChild(
        createEl('p', 'nc-chronicle-empty', '尚无归档夜行记录，完成一局后将自动刻录。'),
      );
    } else {
      for (let i = 0; i < recentRuns.length; i += 1) {
        const entry = recentRuns[i];
        if (entry) {
          ledgerEl.appendChild(buildRunRow(entry, speciesNameById));
        }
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
      exportReplayBtn,
      verifyReplayBtn,
      startSeedRunBtn,
      copyDiagBtn,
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
    const hasHigherInList = (dialogs: ArrayLike<Element>): boolean => {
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
      return false;
    };
    if (
      typeof container.querySelectorAll === 'function' &&
      hasHigherInList(container.querySelectorAll('[role="dialog"]'))
    ) {
      return true;
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.querySelectorAll === 'function' &&
      hasHigherInList(document.querySelectorAll('[role="dialog"]'))
    ) {
      return true;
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
          disarmReplaceImport();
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
        if (armedReplaceCode !== null) {
          disarmReplaceImport();
          setBackupStatus(idleBackupStatus, 'idle');
          return;
        }
        close();
      }
    }
  };

  const onBackupInput = (): void => {
    if (destroyed) {
      return;
    }
    if (armedReplaceCode !== null) {
      disarmReplaceImport();
    }
    if (lastVerifiedReplaySeed !== null) {
      lastVerifiedReplaySeed = null;
      syncStartSeedRunButton();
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
  exportReplayBtn.addEventListener('click', handleExportReplayClick);
  verifyReplayBtn.addEventListener('click', handleVerifyReplayClick);
  startSeedRunBtn.addEventListener('click', handleStartSeedRunClick);
  copyDiagBtn.addEventListener('click', handleCopySaveDiagnosticClick);
  backupInput.addEventListener('input', onBackupInput);
  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  const hideSilently = (): void => {
    const wasOpen = openState;
    backupAsyncSeq += 1;
    openState = false;
    backdrop.hidden = true;
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    syncStartSeedRunButton();
    if (wasOpen) {
      restoreFocus();
    }
  };

  function open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const prevIsPreview = currentIsPreview;
    const prevActiveSaveSlotId = currentActiveSaveSlotId;
    currentSummary = summary;
    currentIsPreview = Boolean(options?.isPreview);
    currentCanExportReplay = Boolean(options?.canExportReplay);
    currentReplayFrameCount = options?.replayFrameCount;
    currentReplayUnavailableReason = options?.replayUnavailableReason;
    currentCanStartSeedRun = Boolean(options?.canStartSeedRun);
    currentCanCopySaveDiagnostic =
      options?.canCopySaveDiagnostic !== undefined
        ? Boolean(options.canCopySaveDiagnostic)
        : callbacks.onCopySaveDiagnostic !== undefined;
    currentActiveSaveSlotId = options?.activeSaveSlotId;
    currentActiveSlotStorageChars = options?.activeSlotStorageChars;
    currentSpeciesNameById = options?.speciesNameById;

    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active: unknown = document.activeElement;
        previouslyFocused = isFocusableLike(active) ? active : null;
      }
      backupAsyncSeq += 1;
      disarmReplaceImport();
      lastVerifiedReplaySeed = null;
      backupInput.value = '';
      setBackupStatus(idleBackupStatus, 'idle');
      openState = true;
      backdrop.hidden = false;
    } else if (!prevIsPreview && currentIsPreview) {
      backupAsyncSeq += 1;
      disarmReplaceImport();
      lastVerifiedReplaySeed = null;
      backupInput.value = '';
    } else if (prevActiveSaveSlotId !== currentActiveSaveSlotId) {
      backupAsyncSeq += 1;
      const wasArmed = armedReplaceCode !== null;
      disarmReplaceImport();
      lastVerifiedReplaySeed = null;
      if (wasArmed) {
        setBackupStatus(idleBackupStatus, 'idle');
      }
    }

    renderSummary(summary, currentIsPreview, currentSpeciesNameById);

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
      lastRenderSignature = null;
      hideSilently();
      return;
    }
    currentSummary = summary;
    const prevIsPreview = currentIsPreview;
    if (options?.isPreview !== undefined) {
      currentIsPreview = Boolean(options.isPreview);
    }
    if (options?.canExportReplay !== undefined) {
      currentCanExportReplay = Boolean(options.canExportReplay);
      currentReplayFrameCount = options.replayFrameCount;
      currentReplayUnavailableReason = options.replayUnavailableReason;
    } else {
      if (options?.replayFrameCount !== undefined) {
        currentReplayFrameCount = options.replayFrameCount;
      }
      if (options?.replayUnavailableReason !== undefined) {
        currentReplayUnavailableReason = options.replayUnavailableReason;
      }
    }
    if (options?.canStartSeedRun !== undefined) {
      currentCanStartSeedRun = Boolean(options.canStartSeedRun);
    }
    if (options?.canCopySaveDiagnostic !== undefined) {
      currentCanCopySaveDiagnostic = Boolean(options.canCopySaveDiagnostic);
    }
    const prevActiveSaveSlotId = currentActiveSaveSlotId;
    if (options?.activeSaveSlotId !== undefined) {
      currentActiveSaveSlotId = options.activeSaveSlotId;
      currentActiveSlotStorageChars = options.activeSlotStorageChars;
    } else if (options?.activeSlotStorageChars !== undefined) {
      currentActiveSlotStorageChars = options.activeSlotStorageChars;
    }
    const slotChanged = currentActiveSaveSlotId !== prevActiveSaveSlotId;
    if (options?.speciesNameById !== undefined) {
      currentSpeciesNameById = options.speciesNameById;
    }
    if (slotChanged) {
      backupAsyncSeq += 1;
      const wasArmed = armedReplaceCode !== null;
      disarmReplaceImport();
      lastVerifiedReplaySeed = null;
      syncStartSeedRunButton();
      if (openState && wasArmed) {
        setBackupStatus(idleBackupStatus, 'idle');
      }
    }
    if (prevIsPreview !== currentIsPreview) {
      if (openState && !prevIsPreview && currentIsPreview) {
        backupAsyncSeq += 1;
        disarmReplaceImport();
        lastVerifiedReplaySeed = null;
        backupInput.value = '';
      }
      if (currentBackupStatusTone === 'idle') {
        setBackupStatus(idleBackupStatus, 'idle');
      }
    }
    if (!openState) {
      return;
    }
    renderSummary(summary, currentIsPreview, currentSpeciesNameById);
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
    currentCanStartSeedRun = false;
    currentCanCopySaveDiagnostic = false;
    disarmReplaceImport();
    lastVerifiedReplaySeed = null;
    currentActiveSaveSlotId = undefined;
    currentActiveSlotStorageChars = undefined;
    currentSpeciesNameById = undefined;
    lastRenderSignature = null;
    lastBackupControlsPreview = null;
    lastReplayCanExport = null;
    lastReplayControlsKey = null;
    lastStartSeedKey = null;

    closeBtn.removeEventListener('click', onCloseBtnClick);
    backdrop.removeEventListener('click', onBackdropClick);
    exportBtn.removeEventListener('click', handleExportClick);
    importMergeBtn.removeEventListener('click', onImportMergeClick);
    importReplaceBtn.removeEventListener('click', onImportReplaceClick);
    exportReplayBtn.removeEventListener('click', handleExportReplayClick);
    verifyReplayBtn.removeEventListener('click', handleVerifyReplayClick);
    startSeedRunBtn.removeEventListener('click', handleStartSeedRunClick);
    copyDiagBtn.removeEventListener('click', handleCopySaveDiagnosticClick);
    backupInput.removeEventListener('input', onBackupInput);
    if (hasWindowListeners && typeof window !== 'undefined') {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    diffGridEl.replaceChildren();
    ledgerEl.replaceChildren();
    backdrop.remove();
    if (wasOpen) {
      restoreFocus();
    }
  }

  // Keep reference live for debug/type parity
  void currentSummary;

  return { root: backdrop, open, update, close, isOpen, destroy };
}
