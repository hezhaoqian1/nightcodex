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
  return value === document.body || value === document.documentElement;
}

function isNodeInside(root: HTMLElement, target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === root) {
    return true;
  }
  if (typeof root.contains === 'function') {
    try {
      return root.contains(target as Node);
    } catch {
      // Minimal headless stubs or cross-realm targets may not inherit DOM Node; fall back to parentNode traversal.
    }
  }
  let cur: unknown = (target as { readonly parentNode?: unknown }).parentNode ?? null;
  let depth = 0;
  while (cur !== null && cur !== undefined && depth < 64) {
    if (cur === root) {
      return true;
    }
    cur = (cur as { readonly parentNode?: unknown }).parentNode ?? null;
    depth += 1;
  }
  return false;
}

function focusElementSafely(target: FocusableLike | null | undefined): boolean {
  if (target === null || target === undefined || typeof target.focus !== 'function') {
    return false;
  }
  if (target.isConnected === false) {
    return false;
  }
  if (typeof document !== 'undefined' && (document.activeElement as unknown) === target) {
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
const BACKUP_PLACEHOLDER_LIVE = '粘贴 NC1-... 跨设备备份码...';
const BACKUP_PLACEHOLDER_PREVIEW = '预览模式已锁定备份码导入与导出（切换正式存档后可用）';
const BACKUP_STATUS_IDLE =
  '可生成 NC1 备份码迁移跨设备进度，或粘贴备份码进行合并 / 覆盖导入。';

let nextChronicleTitleId = 1;

function isFocusableLike(value: unknown): value is FocusableLike {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as FocusableLike).focus === 'function'
  );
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

function fastestTurnsSig(turns: number | null | undefined): string {
  if (turns === null || turns === undefined || !Number.isFinite(turns) || turns < 0) {
    return 'none';
  }
  return String(Math.floor(turns));
}

function formatTurnsLabel(turns: number | null | undefined): string {
  if (turns === null || turns === undefined || !Number.isFinite(turns) || turns < 0) {
    return '尚无通关';
  }
  return `${Math.floor(turns)} 回合`;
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
    fastestTurnsSig(summary.fastestVictoryTurns),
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
        `${SIG_RECORD}${fastestTurnsSig(item.fastestVictoryTurns)}`,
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
  let currentSpeciesNameById: ReadonlyMap<string, string> | undefined;
  let lastRenderSignature: string | null = null;
  let lastBackupControlsPreview: boolean | null = null;
  let previouslyFocused: FocusableLike | null = null;
  let backupAsyncSeq = 0;
  let currentBackupStatusTone: BackupStatusTone = 'idle';

  const captureShouldRestoreFocusBeforeClose = (): boolean => {
    if (typeof document === 'undefined') {
      return true;
    }
    const active: unknown = document.activeElement ?? null;
    return active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
  };

  const restoreFocus = (shouldRestore: boolean): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (!shouldRestore || target === null || isDocumentRootElement(target)) {
      return;
    }
    focusElementSafely(target);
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
    '⚠ 覆盖导入',
  );
  importReplaceBtn.type = 'button';
  importReplaceBtn.dataset.action = 'import-replace';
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

  const syncBackupControls = (isPreview: boolean): void => {
    if (lastBackupControlsPreview === isPreview) {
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
    exportBtn.disabled = isPreview || callbacks.onExportBackup === undefined;
    importMergeBtn.disabled = isPreview || callbacks.onImportBackup === undefined;
    importReplaceBtn.disabled = isPreview || callbacks.onImportBackup === undefined;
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
    if (destroyed || !openState || currentIsPreview || callbacks.onImportBackup === undefined) {
      return;
    }
    backupAsyncSeq += 1;
    const rawCode = typeof backupInput.value === 'string' ? backupInput.value.trim() : '';
    if (rawCode.length === 0) {
      setBackupStatus(formatBackupImportError('empty'), 'error');
      callbacks.onUiSound?.('focus');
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
        isVictory ? '◆ 凯旋' : '✕ 止步',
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

  const renderSummary = (
    summary: MetaChronicleSummary,
    isPreview: boolean,
    speciesNameById?: ReadonlyMap<string, string>,
  ): void => {
    const signature = buildChronicleSignature(summary, isPreview, speciesNameById);
    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;
    syncBackupControls(isPreview);

    const totalRuns = safeNonNegInt(summary.totalRuns);
    const totalVictories = safeNonNegInt(summary.totalVictories);
    const winRatePct = winRateBpToPct(summary.winRateBp);
    const bestFloor = safeNonNegInt(summary.bestFloor);
    const bestWinStreak = safeNonNegInt(summary.bestWinStreak);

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

    const clearedCount = safeNonNegInt(summary.clearedDifficultyCount);
    const totalDiffCount = Math.max(DIFFICULTY_IDS.length, safeNonNegInt(summary.totalDifficultyCount));
    diffCountEl.textContent = `${clearedCount}/${totalDiffCount} 已通关`;

    clearElementChildren(diffGridEl);
    for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
      const diff = DIFFICULTY_IDS[i]!;
      const item = resolveDifficultyItem(summary, diff);
      diffGridEl.appendChild(buildDifficultyCard(item));
    }

    const recentRuns = Array.isArray(summary.recentRuns) ? summary.recentRuns : [];
    const validRecentRuns: RunChronicleEntry[] = [];
    for (let i = 0; i < recentRuns.length; i += 1) {
      const entry = recentRuns[i];
      if (entry) {
        validRecentRuns.push(entry);
      }
    }
    ledgerCountEl.textContent = `近 ${validRecentRuns.length} / 10 局`;
    ledgerEl.tabIndex = validRecentRuns.length > 0 ? 0 : -1;
    clearElementChildren(ledgerEl);
    if (validRecentRuns.length === 0) {
      ledgerEl.appendChild(
        createEl('p', 'nc-chronicle-empty', '尚无归档夜行记录，完成一局后将自动刻录。'),
      );
    } else {
      for (let i = 0; i < validRecentRuns.length; i += 1) {
        ledgerEl.appendChild(buildRunRow(validRecentRuns[i]!, speciesNameById));
      }
    }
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
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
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
        focusElementSafely(dialog);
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
        callbacks.onUiSound?.('focus');
      }
      return;
    }

    if (key === 'Escape' || code === 'Escape') {
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const insideBackupInput = event.target === backupInput || active === backupInput;
      if (insideBackupInput) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          backupInput.blur?.();
          focusElementSafely(closeBtn);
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
    if (!wasOpen && backdrop.hidden) {
      return;
    }
    const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
    backupAsyncSeq += 1;
    openState = false;
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
    if (wasOpen) {
      restoreFocus(shouldRestore);
    }
  };

  function open(summary: MetaChronicleSummary, options?: ChronicleModalOpenOptions): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const prevIsPreview = currentIsPreview;
    currentSummary = summary;
    currentIsPreview = Boolean(options?.isPreview);
    currentSpeciesNameById = options?.speciesNameById;

    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active: unknown = document.activeElement ?? null;
        previouslyFocused =
          isFocusableLike(active) &&
          !isDocumentRootElement(active) &&
          !isNodeInside(backdrop, active)
            ? active
            : null;
      }
      backupAsyncSeq += 1;
      backupInput.value = '';
      setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
      openState = true;
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
    } else if (!prevIsPreview && currentIsPreview) {
      backupAsyncSeq += 1;
      backupInput.value = '';
      setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
    }

    renderSummary(summary, currentIsPreview, currentSpeciesNameById);

    if (!wasOpen) {
      focusElementSafely(closeBtn);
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
    if (options?.speciesNameById !== undefined) {
      currentSpeciesNameById = options.speciesNameById;
    }
    if (!openState) {
      return;
    }
    if (prevIsPreview !== currentIsPreview) {
      if (!prevIsPreview && currentIsPreview) {
        backupAsyncSeq += 1;
        backupInput.value = '';
        setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
      } else if (currentBackupStatusTone === 'idle') {
        setBackupStatus(BACKUP_STATUS_IDLE, 'idle');
      }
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
    const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
    destroyed = true;
    openState = false;
    backupAsyncSeq += 1;
    currentSummary = null;
    currentSpeciesNameById = undefined;
    lastRenderSignature = null;
    lastBackupControlsPreview = null;

    closeBtn.removeEventListener('click', onCloseBtnClick);
    backdrop.removeEventListener('click', onBackdropClick);
    exportBtn.removeEventListener('click', handleExportClick);
    importMergeBtn.removeEventListener('click', onImportMergeClick);
    importReplaceBtn.removeEventListener('click', onImportReplaceClick);
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    clearElementChildren(diffGridEl);
    clearElementChildren(ledgerEl);
    if (typeof backdrop.remove === 'function') {
      backdrop.remove();
    } else {
      backdrop.parentNode?.removeChild?.(backdrop);
    }
    if (wasOpen) {
      restoreFocus(shouldRestore);
    } else {
      previouslyFocused = null;
    }
  }

  // Keep reference live for debug/type parity
  void currentSummary;

  return { root: backdrop, open, update, close, isOpen, destroy };
}
