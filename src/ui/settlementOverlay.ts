/**
 * Accessible Post-Run Settlement Overlay (胜利 / 陨落结算台) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `SettlementView` and `CodexView` snapshots; zero game logic or mutation.
 * - Shows concrete run telemetry, newly bound beasts (with live 32px procedural sprites),
 *   permanent Codex carryover & next-run global resonance bonus, and one-click replay / Codex entry.
 */

import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type { CodexView, SettlementView } from './viewModel';

export type SettlementReplayExportResult =
  | {
      readonly ok: true;
      readonly code: string;
      readonly frameCount: number;
      readonly finalStateHash: string;
    }
  | { readonly ok: false; readonly reason: string };

export interface SettlementOverlayHandlers {
  readonly onRestartRun?: () => void;
  readonly onOpenCodex?: () => void;
  readonly onReturnToBaseCamp?: () => void;
  readonly onExportReplay?: () => SettlementReplayExportResult;
  readonly onRetrySave?: () => void;
  readonly onCardReveal?: (index: number, speciesId: string) => void;
  readonly onUnlockHighlight?: (unlockCount: number) => void;
}

export type SettlementSaveState = 'saved' | 'write_failed' | 'meta_protected' | 'isolated';

export interface SettlementOverlayUpdateOptions {
  readonly reducedMotion?: boolean;
  readonly unlockNoticeTitles?: readonly string[];
  readonly canExportReplay?: boolean;
  readonly replayFrameCount?: number;
  readonly activeSaveSlotId?: 0 | 1 | 2;
  readonly settlementSaveState?: SettlementSaveState;
}

export interface SettlementOverlayController {
  update(
    settlement: SettlementView | null,
    codex: CodexView,
    isPreview?: boolean,
    options?: SettlementOverlayUpdateOptions,
  ): void;
  isOpen(): boolean;
  destroy(): void;
}

const CARD_REVEAL_INITIAL_DELAY_MS = 160;
const CARD_REVEAL_STEP_MS = 260;
const UNLOCK_BANNER_POST_FLIP_DELAY_MS = 180;

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';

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

function getSafeClanShort(clan: unknown): string {
  const safe = resolveSafeClanId(clan);
  return safe !== null ? CLAN_LABELS[safe].short : '未';
}

function getSafeElementLabel(element: unknown): string {
  const safe = resolveSafeElementId(element);
  return safe !== null ? ELEMENT_LABELS[safe] : '未知';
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

function addClass(el: HTMLElement, token: string): void {
  if (el.classList && typeof el.classList.add === 'function') {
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
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter((t) => t.length > 0 && t !== token);
  el.className = tokens.join(' ');
}

function setClass(el: HTMLElement, token: string, enabled: boolean): void {
  if (enabled) {
    addClass(el, token);
  } else {
    removeClass(el, token);
  }
}

function safeSetAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

const SETTLEMENT_BONUS_CONCISE_THRESHOLD = 12;

function formatSettlementBonusHeadline(bonusLabel: string): string {
  const trimmed = bonusLabel.trim();
  if (trimmed.length <= SETTLEMENT_BONUS_CONCISE_THRESHOLD) {
    return trimmed;
  }
  const pctMatch = /[+-]?\d+(?:\.\d+)?%/.exec(trimmed);
  return pctMatch ? pctMatch[0] : trimmed;
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function drawMiniSprite(
  canvas: HTMLCanvasElement,
  speciesId: string,
  clan: SettlementView['newlyBoundBeasts'] extends readonly (infer T)[] | undefined
    ? T extends { clan: infer C }
      ? C
      : never
    : never,
  element: SettlementView['newlyBoundBeasts'] extends readonly (infer T)[] | undefined
    ? T extends { element: infer E }
      ? E
      : never
    : never,
): void {
  const cssSize = SPRITE_SIZES.icon;
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  canvas.width = target;
  canvas.height = target;
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  drawCreature(
    ctx,
    {
      speciesId,
      clan,
      element,
      facing: 'right',
    },
    cssSize / 2,
    cssSize / 2,
    cssSize,
    0,
  );
}

interface RevealItemHandle {
  readonly el: HTMLElement;
  readonly sealedClass: string;
  readonly revealedClass: string;
  readonly index: number;
  readonly speciesId: string;
  revealed: boolean;
}

let nextSettlementTitleId = 1;

export function mountSettlementOverlay(
  container: HTMLElement,
  handlers?: SettlementOverlayHandlers,
): SettlementOverlayController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;
  let lastBoundSignature: string | null = null;
  let revealSessionId = 0;
  let unlockHighlightFiredForOpen = false;
  let unlockBannerPending = false;
  let pendingUnlockCount = 0;
  const revealTimers: ReturnType<typeof globalThis.setTimeout>[] = [];
  const revealItems: RevealItemHandle[] = [];
  const hasBaseCamp = handlers?.onReturnToBaseCamp !== undefined;

  const backdrop = createEl('div', 'nc-settlement-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-settlement-title-${nextSettlementTitleId++}`;
  const card = createEl('section', 'nc-settlement-card nc-panel-frame');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', titleId);
  card.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-settlement-header');
  const badge = createEl('span', 'nc-settlement-badge', '夜行止步');
  const titleEl = createEl('h2', 'nc-settlement-title', '');
  titleEl.id = titleId;
  const subtitleEl = createEl('p', 'nc-settlement-subtitle', '');
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
  card.appendChild(header);

  // 3-column metrics
  const metricsRow = createEl('div', 'nc-settlement-metrics');

  const floorCard = createEl('div', 'nc-settlement-metric');
  floorCard.appendChild(createEl('span', 'nc-settlement-metric-label', '本局深入'));
  const floorVal = createEl('strong', 'nc-settlement-metric-val nc-num', '第 1/5 层');
  const floorSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  floorCard.appendChild(floorVal);
  floorCard.appendChild(floorSub);

  const pactCard = createEl('div', 'nc-settlement-metric');
  pactCard.appendChild(createEl('span', 'nc-settlement-metric-label', '本局结契与收获'));
  const pactVal = createEl('strong', 'nc-settlement-metric-val nc-num', '0/0');
  const pactSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  pactCard.appendChild(pactVal);
  pactCard.appendChild(pactSub);

  const powerCard = createEl('div', 'nc-settlement-metric nc-settlement-metric--highlight');
  powerCard.appendChild(createEl('span', 'nc-settlement-metric-label', '下局永久变强'));
  const powerVal = createEl('strong', 'nc-settlement-metric-val nc-settlement-metric-val--amber nc-num', '共鸣 +0%');
  const powerDeltaChip = createEl('span', 'nc-settlement-delta-chip nc-num', '');
  const powerBarTrack = createEl('div', 'nc-settlement-bar-track');
  const powerBarFill = createEl('div', 'nc-settlement-bar-fill');
  powerBarTrack.appendChild(powerBarFill);
  const powerSub = createEl('span', 'nc-settlement-metric-sub nc-num', '');
  powerCard.appendChild(powerVal);
  powerCard.appendChild(powerBarTrack);
  powerCard.appendChild(powerSub);

  metricsRow.appendChild(floorCard);
  metricsRow.appendChild(pactCard);
  metricsRow.appendChild(powerCard);
  card.appendChild(metricsRow);

  // Explicit "What changes next run" permanent growth & carryover box
  const growthBox = createEl('div', 'nc-settlement-growth-box');
  const growthTitle = createEl('div', 'nc-settlement-growth-title', '下一局你会强在哪 · 永久继承');
  const growthList = createEl('ul', 'nc-settlement-growth-list');
  growthBox.appendChild(growthTitle);
  growthBox.appendChild(growthList);
  card.appendChild(growthBox);

  // Newly bound showcase
  const boundSection = createEl('div', 'nc-settlement-bound-box');
  const boundHead = createEl('div', 'nc-settlement-bound-title', '本局新入谱之兽（已永久保留）');
  const boundList = createEl('div', 'nc-settlement-bound-list');
  const unlockBanner = createEl('div', 'nc-settlement-unlock-banner');
  safeSetAttr(unlockBanner, 'role', 'status');
  safeSetAttr(unlockBanner, 'aria-live', 'polite');
  safeSetAttr(unlockBanner, 'data-ding', 'false');
  unlockBanner.hidden = true;
  boundSection.appendChild(boundHead);
  boundSection.appendChild(boundList);
  boundSection.appendChild(unlockBanner);
  card.appendChild(boundSection);

  // Next-run target hook
  const nextHook = createEl('div', 'nc-settlement-next-hook');
  nextHook.hidden = true;
  card.appendChild(nextHook);

  // Action footer
  const footer = createEl('div', 'nc-settlement-actions');
  const baseCampBtn = createEl(
    'button',
    hasBaseCamp
      ? 'nc-btn nc-btn--active nc-btn--amber nc-settlement-cta nc-settlement-cta--primary nc-settlement-basecamp-btn'
      : 'nc-btn nc-settlement-basecamp-btn',
    '[B] 返回据点 · 整备选阵',
  );
  baseCampBtn.type = 'button';
  baseCampBtn.hidden = !hasBaseCamp;

  const restartBtn = createEl(
    'button',
    hasBaseCamp
      ? 'nc-btn nc-settlement-restart-btn nc-settlement-cta--secondary'
      : 'nc-btn nc-btn--active nc-btn--amber nc-settlement-cta nc-settlement-cta--primary',
    hasBaseCamp ? '[R] 原阵快速再潜' : '[R] 携兽谱再潜一夜',
  );
  restartBtn.type = 'button';

  const codexBtn = createEl(
    'button',
    'nc-btn nc-settlement-codex-btn nc-settlement-cta--secondary',
    '[C] 翻阅兽谱 · 查尚缺与出没层',
  );
  codexBtn.type = 'button';

  const replayBtn = createEl(
    'button',
    'nc-btn nc-settlement-replay-btn nc-settlement-cta--secondary',
    '导出回放码 (NCR1)',
  );
  replayBtn.type = 'button';
  safeSetAttr(replayBtn, 'data-action', 'export-replay');
  if (replayBtn.dataset !== undefined && replayBtn.dataset !== null) {
    replayBtn.dataset.action = 'export-replay';
  }
  replayBtn.hidden = true;

  const retrySaveBtn = createEl(
    'button',
    'nc-btn nc-settlement-retry-save-btn nc-settlement-cta--secondary',
    '重试保存进度',
  );
  retrySaveBtn.type = 'button';
  safeSetAttr(retrySaveBtn, 'data-action', 'retry-save');
  if (retrySaveBtn.dataset !== undefined && retrySaveBtn.dataset !== null) {
    retrySaveBtn.dataset.action = 'retry-save';
  }
  retrySaveBtn.title = '重新尝试将本局结算进度写入本地存档';
  safeSetAttr(retrySaveBtn, 'aria-label', '重新尝试将本局结算进度写入本地存档');
  retrySaveBtn.hidden = true;
  retrySaveBtn.disabled = true;

  const replayStatusEl = createEl('div', 'nc-settlement-replay-status', '');
  safeSetAttr(replayStatusEl, 'role', 'status');
  safeSetAttr(replayStatusEl, 'aria-live', 'polite');
  replayStatusEl.hidden = true;

  if (hasBaseCamp) {
    footer.appendChild(baseCampBtn);
    footer.appendChild(restartBtn);
    footer.appendChild(codexBtn);
    footer.appendChild(replayBtn);
    footer.appendChild(retrySaveBtn);
  } else {
    footer.appendChild(restartBtn);
    footer.appendChild(codexBtn);
    footer.appendChild(baseCampBtn);
    footer.appendChild(replayBtn);
    footer.appendChild(retrySaveBtn);
  }
  card.appendChild(replayStatusEl);
  card.appendChild(footer);

  backdrop.appendChild(card);

  let replayAsyncSeq = 0;

  const setReplayStatus = (text: string, isError: boolean): void => {
    replayStatusEl.textContent = text;
    replayStatusEl.hidden = text.length === 0;
    setClass(replayStatusEl, 'nc-settlement-replay-status--error', isError);
  };

  const resetReplayStatus = (): void => {
    replayAsyncSeq += 1;
    replayStatusEl.textContent = '';
    replayStatusEl.hidden = true;
    removeClass(replayStatusEl, 'nc-settlement-replay-status--error');
  };

  const onBaseCampClick = (): void => {
    baseCampBtn.blur?.();
    handlers?.onReturnToBaseCamp?.();
  };

  const onRestartClick = (): void => {
    restartBtn.blur?.();
    handlers?.onRestartRun?.();
  };

  const onCodexClick = (): void => {
    codexBtn.blur?.();
    handlers?.onOpenCodex?.();
  };

  const onRetrySaveClick = (): void => {
    if (destroyed || !openState || retrySaveBtn.hidden || retrySaveBtn.disabled) {
      return;
    }
    handlers?.onRetrySave?.();
  };

  const formatReplayExportError = (reason: string): string => {
    if (reason === 'resumed_mid_run') {
      return '本局为续玩残局，暂不支持导出完整回放码';
    }
    if (reason === 'preview_mode') {
      return '预览模式已锁定回放码导出';
    }
    if (reason === 'input_limit_exceeded') {
      return '本局步数超出单次回放录制上限，暂不可导出';
    }
    if (reason === 'state_replaced') {
      return '本局状态已重置，暂不可导出回放码';
    }
    return '本局暂不可导出回放码（续玩残局或录制受限）';
  };

  const onReplayClick = (): void => {
    if (destroyed || !openState || replayBtn.hidden || replayBtn.disabled) {
      return;
    }
    const exportFn = handlers?.onExportReplay;
    if (exportFn === undefined) {
      return;
    }
    replayAsyncSeq += 1;
    const seq = replayAsyncSeq;
    const res = exportFn();
    if (!res.ok) {
      setReplayStatus(formatReplayExportError(res.reason), true);
      return;
    }
    const hashShort = res.finalStateHash.slice(0, 8);
    const baseText = `✓ 已生成本局 NCR1 回放码（${res.frameCount} 步 · 哈希 ${hashShort}）`;
    const copiedText = `✓ 已复制本局 NCR1 回放码（${res.frameCount} 步 · 哈希 ${hashShort} · 可在夜行志核验）`;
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
          setReplayStatus(baseText, false);
          (maybePromise as PromiseLike<unknown>).then(
            () => {
              if (!destroyed && openState && seq === replayAsyncSeq) {
                setReplayStatus(copiedText, false);
              }
            },
            () => {
              if (!destroyed && openState && seq === replayAsyncSeq) {
                setReplayStatus(`${baseText}（请在夜行志内复制）`, false);
              }
            },
          );
          return;
        }
        setReplayStatus(copiedText, false);
        return;
      } catch {
        setReplayStatus(`${baseText}（请在夜行志内复制）`, false);
        return;
      }
    }
    setReplayStatus(`${baseText}（请在夜行志内复制）`, false);
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    if (!openState || destroyed || backdrop.hidden || event.key !== 'Tab') {
      return;
    }
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== card) {
        return;
      }
    }
    const hasVisibleOtherDialog = (dialogs: ArrayLike<Element>): boolean => {
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg || dlg === card) {
          continue;
        }
        const hiddenAncestor =
          typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
      return false;
    };
    if (
      typeof container.querySelectorAll === 'function' &&
      hasVisibleOtherDialog(container.querySelectorAll('[role="dialog"]'))
    ) {
      return;
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.querySelectorAll === 'function' &&
      hasVisibleOtherDialog(document.querySelectorAll('[role="dialog"]'))
    ) {
      return;
    }
    const focusables: HTMLButtonElement[] = [];
    if (!baseCampBtn.hidden && !baseCampBtn.disabled) {
      focusables.push(baseCampBtn);
    }
    if (!restartBtn.hidden && !restartBtn.disabled) {
      focusables.push(restartBtn);
    }
    if (!codexBtn.hidden && !codexBtn.disabled) {
      focusables.push(codexBtn);
    }
    if (!replayBtn.hidden && !replayBtn.disabled) {
      focusables.push(replayBtn);
    }
    if (!retrySaveBtn.hidden && !retrySaveBtn.disabled) {
      focusables.push(retrySaveBtn);
    }
    if (focusables.length === 0) {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      card.focus?.();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const activeIndex = focusables.indexOf(active as HTMLButtonElement);
    const insideModal = activeIndex >= 0 || active === card;
    if (event.shiftKey) {
      if (!insideModal || active === first || active === card) {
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
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  baseCampBtn.addEventListener('click', onBaseCampClick);
  restartBtn.addEventListener('click', onRestartClick);
  codexBtn.addEventListener('click', onCodexClick);
  replayBtn.addEventListener('click', onReplayClick);
  retrySaveBtn.addEventListener('click', onRetrySaveClick);
  container.appendChild(backdrop);

  const boundCanvases: HTMLCanvasElement[] = [];

  function removeRevealTimer(timerId: ReturnType<typeof globalThis.setTimeout>): void {
    const idx = revealTimers.indexOf(timerId);
    if (idx >= 0) {
      revealTimers.splice(idx, 1);
    }
  }

  function clearRevealTimers(): void {
    revealSessionId += 1;
    for (const timerId of revealTimers) {
      globalThis.clearTimeout(timerId);
    }
    revealTimers.length = 0;
  }

  function revealItem(item: RevealItemHandle): void {
    if (item.revealed) {
      return;
    }
    item.revealed = true;
    removeClass(item.el, item.sealedClass);
    addClass(item.el, item.revealedClass);
    safeSetAttr(item.el, 'data-revealed', 'true');
    handlers?.onCardReveal?.(item.index, item.speciesId);
  }

  function promoteUnlockBanner(): void {
    if (!unlockBannerPending) {
      return;
    }
    unlockBannerPending = false;
    const count = pendingUnlockCount;
    pendingUnlockCount = 0;
    removeClass(unlockBanner, 'nc-settlement-unlock-banner--pending');
    addClass(unlockBanner, 'nc-settlement-unlock-banner--ding');
    safeSetAttr(unlockBanner, 'data-ding', 'true');
    if (!unlockHighlightFiredForOpen) {
      unlockHighlightFiredForOpen = true;
      handlers?.onUnlockHighlight?.(count);
    }
  }

  function resetUnlockBanner(): void {
    unlockBannerPending = false;
    pendingUnlockCount = 0;
    unlockBanner.hidden = true;
    unlockBanner.textContent = '';
    unlockBanner.title = '';
    if (typeof unlockBanner.removeAttribute === 'function') {
      unlockBanner.removeAttribute('aria-label');
    }
    removeClass(unlockBanner, 'nc-settlement-unlock-banner--ding');
    removeClass(unlockBanner, 'nc-settlement-unlock-banner--pending');
    safeSetAttr(unlockBanner, 'data-ding', 'false');
  }

  function clearBoundList(): void {
    clearRevealTimers();
    revealItems.length = 0;
    for (const canvas of boundCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    boundCanvases.length = 0;
    boundList.replaceChildren();
    resetUnlockBanner();
  }

  function update(
    settlement: SettlementView | null,
    codex: CodexView,
    isPreview = false,
    options?: SettlementOverlayUpdateOptions,
  ): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (settlement === null) {
      openState = false;
      backdrop.hidden = true;
      lastRenderSignature = null;
      lastBoundSignature = null;
      unlockHighlightFiredForOpen = false;
      resetReplayStatus();
      clearBoundList();
      return;
    }

    openState = true;
    backdrop.hidden = false;

    const isVictory = settlement.outcome === 'victory';
    const floorReached = safeInt(settlement.floorReached, 1);
    const maxFloor = safeInt(settlement.maxFloor ?? 5, floorReached);
    const turns = safeInt(settlement.turnsElapsed, 0);
    const battlesWon = safeInt(settlement.battlesWon ?? 0, 0);
    const pactsSucc = safeInt(settlement.pactsSucceeded ?? 0, 0);
    const pactsAtt = safeInt(settlement.pactsAttempted ?? 0, 0);
    const relics = safeInt(settlement.relicsCollected, 0);

    const boundCount = safeInt(settlement.codexBoundCount ?? codex.boundSpeciesCount, 0);
    const totalSpecies = Math.max(1, safeInt(settlement.codexTotalSpecies ?? codex.totalSpecies, 1));
    const hasExplicitDiscovered =
      settlement.codexDiscoveredCount !== undefined &&
      Number.isFinite(settlement.codexDiscoveredCount);
    const discoveredCount = hasExplicitDiscovered
      ? Math.max(boundCount, safeInt(settlement.codexDiscoveredCount!, boundCount))
      : Math.max(boundCount, safeInt(codex.discoveredCount, boundCount));
    const missingCount = Math.max(0, totalSpecies - boundCount);
    const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
    const rawBonusPct = settlement.nextRunBonusPct ?? codex.globalBonusPct ?? 0;
    const safeBonusPct = Number.isFinite(rawBonusPct) && rawBonusPct > 0 ? Math.round(rawBonusPct * 10) / 10 : 0;
    const formattedBonusPct = Number.isInteger(safeBonusPct)
      ? String(safeBonusPct)
      : safeBonusPct.toFixed(1).replace(/\.0$/, '');
    const deathCause = settlement.deathCauseName?.trim() ?? '';
    const richBeasts = (
      Array.isArray(settlement.newlyBoundBeasts) ? settlement.newlyBoundBeasts : []
    ).filter(
      (beast) =>
        beast != null &&
        typeof beast === 'object' &&
        typeof beast.name === 'string' &&
        beast.name.trim().length > 0,
    );
    const fallbackNames = (
      Array.isArray(settlement.newlyBoundSpecies) ? settlement.newlyBoundSpecies : []
    )
      .filter((name): name is string => typeof name === 'string')
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    const hintText = settlement.nextTargetHint ?? codex.nextTarget?.summary ?? '';
    const reducedMotion = Boolean(options?.reducedMotion);
    const immediateReveal = isPreview || reducedMotion || typeof window === 'undefined';
    const baseCampDisabled = isPreview || !hasBaseCamp;
    const restartDisabled = isPreview || handlers?.onRestartRun === undefined;
    const codexHidden = handlers?.onOpenCodex === undefined;
    const newlyBoundCount = richBeasts.length > 0 ? richBeasts.length : fallbackNames.length;
    const prevBoundCount = safeInt(
      settlement.previousCodexBoundCount ?? Math.max(0, boundCount - newlyBoundCount),
      0,
    );
    const totalCodexDelta = Math.max(0, boundCount - prevBoundCount);
    const rawStarterGap = Math.max(0, totalCodexDelta - newlyBoundCount);
    const starterNewlyBound = hasExplicitDiscovered && rawStarterGap <= 3 ? rawStarterGap : 0;
    const starterSuffix =
      starterNewlyBound > 0 ? `，含首发首次入谱 ${starterNewlyBound} 种` : '';
    const bonusLabel =
      settlement.nextRunBonusLabel?.trim() ||
      (safeBonusPct > 0 ? `+${formattedBonusPct}%` : '+0%');
    const deltaLabel = settlement.runBonusDeltaLabel?.trim() || '';
    const milestoneLabel = settlement.nextMilestoneLabel?.trim() || '';
    const carryoverLines = (settlement.carryoverBullets ?? []).slice(0, 3);

    const unlockTitles = (options?.unlockNoticeTitles ?? [])
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    let boundSignature =
      `${isVictory ? 'V' : 'D'}${SIG_FIELD}${floorReached}${SIG_FIELD}${turns}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${starterNewlyBound}` +
      `${SIG_GROUP}${unlockTitles.length}`;
    for (let i = 0; i < unlockTitles.length; i += 1) {
      boundSignature += `${SIG_FIELD}${unlockTitles[i]!}`;
    }
    boundSignature += `${SIG_GROUP}${richBeasts.length}`;
    for (let i = 0; i < richBeasts.length; i += 1) {
      const b = richBeasts[i]!;
      boundSignature += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${b.name}${SIG_FIELD}${b.clan}${SIG_FIELD}${b.element}`;
    }
    boundSignature += `${SIG_GROUP}${fallbackNames.length}`;
    for (let i = 0; i < fallbackNames.length; i += 1) {
      boundSignature += `${SIG_FIELD}${fallbackNames[i]!}`;
    }

    const replayVisible =
      !isPreview &&
      handlers?.onExportReplay !== undefined &&
      options?.canExportReplay === true;
    const replayFrameCount =
      options?.replayFrameCount !== undefined &&
      Number.isFinite(options.replayFrameCount) &&
      options.replayFrameCount >= 0
        ? Math.floor(options.replayFrameCount)
        : null;
    const validSlotId: 0 | 1 | 2 | null =
      !isPreview &&
      (options?.activeSaveSlotId === 0 ||
        options?.activeSaveSlotId === 1 ||
        options?.activeSaveSlotId === 2)
        ? options.activeSaveSlotId
        : null;
    const saveState: SettlementSaveState =
      !isPreview &&
      (options?.settlementSaveState === 'write_failed' ||
        options?.settlementSaveState === 'meta_protected' ||
        options?.settlementSaveState === 'isolated' ||
        options?.settlementSaveState === 'saved')
        ? options.settlementSaveState
        : 'saved';
    let signature =
      `${isVictory ? 'V' : 'D'}${SIG_FIELD}${floorReached}${SIG_FIELD}${maxFloor}${SIG_FIELD}${turns}` +
      `${SIG_FIELD}${battlesWon}${SIG_FIELD}${pactsSucc}${SIG_FIELD}${pactsAtt}${SIG_FIELD}${relics}` +
      `${SIG_FIELD}${boundCount}${SIG_FIELD}${prevBoundCount}${SIG_FIELD}${hasExplicitDiscovered ? discoveredCount : ''}${SIG_FIELD}${totalSpecies}` +
      `${SIG_FIELD}${safeBonusPct}${SIG_FIELD}${bonusLabel}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${milestoneLabel}` +
      `${SIG_FIELD}${deathCause}${SIG_FIELD}${hintText}` +
      `${SIG_FIELD}${baseCampDisabled ? '1' : '0'}${SIG_FIELD}${restartDisabled ? '1' : '0'}` +
      `${SIG_FIELD}${codexHidden ? '1' : '0'}${SIG_FIELD}${replayVisible ? '1' : '0'}${SIG_FIELD}${replayFrameCount ?? ''}${SIG_FIELD}${validSlotId ?? ''}${SIG_FIELD}${saveState}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${reducedMotion ? '1' : '0'}` +
      `${SIG_GROUP}${carryoverLines.length}`;
    for (let i = 0; i < carryoverLines.length; i += 1) {
      signature += `${SIG_FIELD}${carryoverLines[i]!}`;
    }
    signature += `${SIG_GROUP}${boundSignature}`;

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    card.className = isVictory
      ? 'nc-settlement-card nc-settlement-card--victory nc-panel-frame'
      : 'nc-settlement-card nc-settlement-card--defeat nc-panel-frame';

    badge.className = isVictory
      ? 'nc-settlement-badge nc-settlement-badge--victory'
      : 'nc-settlement-badge nc-settlement-badge--defeat';
    const baseBadge = isVictory ? '◆ 凯旋归夜' : '夜行止步';
    const nonDefaultSlotNum =
      !isPreview && saveState !== 'isolated' && (validSlotId === 1 || validSlotId === 2)
        ? validSlotId + 1
        : null;
    badge.textContent =
      nonDefaultSlotNum !== null ? `${baseBadge} · 档位 ${nonDefaultSlotNum}` : baseBadge;

    titleEl.textContent = isVictory
      ? `夜墟深坛已净 · 踏破第 ${floorReached} 层`
      : `止步第 ${floorReached}/${maxFloor} 层${deathCause.length > 0 ? ` · 败于「${deathCause}」` : ''}`;

    const retrySaveVisible =
      !isPreview && saveState === 'write_failed' && handlers?.onRetrySave !== undefined;
    if (!isPreview && saveState === 'write_failed') {
      const slotSuffix = nonDefaultSlotNum !== null ? `（档位 ${nonDefaultSlotNum}）` : '';
      subtitleEl.textContent = retrySaveVisible
        ? `▲ 本地存储写入受限${slotSuffix}：本局战绩暂存内存，请释放空间后点击下方「重试保存进度」，暂勿直接刷新页面。`
        : `▲ 本地存储写入受限${slotSuffix}：本局战绩暂存内存，请释放空间后返回据点重试保存，暂勿直接刷新页面。`;
    } else if (!isPreview && saveState === 'meta_protected') {
      const slotSuffix = nonDefaultSlotNum !== null ? `（档位 ${nonDefaultSlotNum}）` : '';
      subtitleEl.textContent = `▲ 原兽谱槽已保护${slotSuffix}（未覆写本地兽谱）：可返回据点检查槽位或导出备份码。`;
    } else if (!isPreview && saveState === 'isolated') {
      subtitleEl.textContent =
        '隔离试玩模式（?seed=/?fresh=1）：本局战绩仅作体验展示，不会覆写本地存档。';
    } else if (nonDefaultSlotNum !== null) {
      subtitleEl.textContent = isVictory
        ? `所有兽谱收录与全局共鸣已永久刻录至档位 ${nonDefaultSlotNum}，可继续下潜补齐余下异兽。`
        : `你的兽谱收录与全局共鸣已永久保留至档位 ${nonDefaultSlotNum}——下一夜开局即继承全部共鸣加成。`;
    } else {
      subtitleEl.textContent = isVictory
        ? '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。'
        : '你的兽谱收录与全局共鸣已永久保留——下一夜开局即继承全部共鸣加成。';
    }

    floorVal.textContent = `第 ${floorReached}/${maxFloor} 层`;
    floorSub.textContent = `行走 ${turns} 步 · 胜 ${battlesWon} 战`;

    pactVal.textContent = `结契 ${pactsSucc}/${pactsAtt}`;
    pactSub.textContent = `新入谱 ${newlyBoundCount} 种 · 遗物 ${relics} 件`;

    const headlineBonusLabel = formatSettlementBonusHeadline(bonusLabel);
    const fullPowerLabel =
      deltaLabel.length > 0
        ? `共鸣 ${bonusLabel} (${deltaLabel}${starterSuffix})`
        : `共鸣 ${bonusLabel}`;
    if (deltaLabel.length > 0) {
      powerVal.textContent = `共鸣 ${headlineBonusLabel} `;
      powerDeltaChip.textContent = `(${deltaLabel})`;
      powerVal.appendChild(powerDeltaChip);
    } else {
      powerVal.textContent = `共鸣 ${headlineBonusLabel}`;
    }
    powerVal.title = fullPowerLabel;
    safeSetAttr(powerVal, 'aria-label', fullPowerLabel);
    powerBarFill.style.width = `${completionPct}%`;
    if (hasExplicitDiscovered && totalCodexDelta > 0 && starterNewlyBound > 0) {
      powerSub.textContent = '';
      powerSub.replaceChildren();
      powerSub.appendChild(
        createEl(
          'span',
          undefined,
          `已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（+${totalCodexDelta}，`,
        ),
      );
      powerSub.appendChild(
        createEl('span', 'nc-nowrap', `含首发首次入谱 ${starterNewlyBound} 种）`),
      );
      powerSub.appendChild(createEl('span', undefined, '· '));
      powerSub.appendChild(
        createEl('span', 'nc-nowrap', `已目击 ${discoveredCount}/${totalSpecies}`),
      );
    } else {
      powerSub.textContent = hasExplicitDiscovered
        ? totalCodexDelta > 0
          ? `已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（+${totalCodexDelta}）· 已目击 ${discoveredCount}/${totalSpecies}`
          : missingCount > 0
            ? `已结契 ${boundCount}/${totalSpecies}（${completionPct}%）· 已目击 ${discoveredCount}/${totalSpecies}`
            : `全谱已结契 ${boundCount}/${totalSpecies} 已圆满收录！`
        : totalCodexDelta > 0
          ? `兽谱 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（+${totalCodexDelta}）`
          : missingCount > 0
            ? `兽谱 ${boundCount}/${totalSpecies}（${completionPct}%）· 尚缺 ${missingCount} 种`
            : `全谱 ${boundCount}/${totalSpecies} 已圆满收录！`;
    }

    // Render explicit "What changes next run" bullets
    const bullets =
      settlement.carryoverBullets && settlement.carryoverBullets.length > 0
        ? settlement.carryoverBullets
        : [
            hasExplicitDiscovered
              ? totalCodexDelta > 0
                ? `兽谱进度永久继承：已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${totalCodexDelta} 种${starterSuffix}）· 已目击 ${discoveredCount}/${totalSpecies}`
                : `兽谱进度永久保留：已结契 ${boundCount}/${totalSpecies} · 已目击 ${discoveredCount}/${totalSpecies}，重开直接继承`
              : totalCodexDelta > 0
                ? `兽谱进度永久继承：${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${totalCodexDelta} 种）`
                : `兽谱进度永久保留：${boundCount}/${totalSpecies} 种，重开直接继承`,
            `下局全局共鸣：${bonusLabel}${deltaLabel.length > 0 ? `（本局 ${deltaLabel}${starterSuffix}）` : ''}${settlement.nextMilestoneLabel ? ` · ${settlement.nextMilestoneLabel}` : ''}`,
          ];
    growthList.replaceChildren();
    for (const line of bullets.slice(0, 3)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        growthList.appendChild(createEl('li', 'nc-settlement-growth-item', trimmed));
      }
    }
    growthBox.hidden = growthList.children.length === 0;

    // Newly bound beasts list + staggered one-by-one card flip + "叮" unlock highlight
    if (boundSignature !== lastBoundSignature) {
      lastBoundSignature = boundSignature;
      unlockHighlightFiredForOpen = false;
      clearBoundList();
      const sessionId = revealSessionId;
      let displayedCardCount = 0;

      if (richBeasts.length > 0) {
        boundHead.textContent = `本局新入谱之兽（+${richBeasts.length} 种，永久保留）`;
        const shownBeasts = richBeasts.slice(0, 6);
        displayedCardCount = shownBeasts.length;
        for (let idx = 0; idx < shownBeasts.length; idx += 1) {
          const beast = shownBeasts[idx]!;
          const trimmedName = typeof beast.name === 'string' ? beast.name.trim() : '';
          const safeClan = resolveSafeClanId(beast.clan);
          const safeElement = resolveSafeElementId(beast.element);
          const clanShort = getSafeClanShort(safeClan);
          const elementLabel = getSafeElementLabel(safeElement);
          const chip = createEl('div', 'nc-settlement-beast-chip');
          safeSetAttr(chip, 'data-species-id', beast.speciesId);
          safeSetAttr(chip, 'data-reveal-index', String(idx));
          safeSetAttr(
            chip,
            'aria-label',
            `${trimmedName} · ${clanShort} · ${elementLabel}行`,
          );

          const sprite = createEl('canvas', 'nc-canvas-icon');
          drawMiniSprite(sprite, beast.speciesId, safeClan ?? 'corrode', safeElement ?? 'metal');
          boundCanvases.push(sprite);
          const info = createEl('div', 'nc-settlement-beast-info');
          info.appendChild(createEl('span', 'nc-settlement-beast-name', trimmedName));
          info.appendChild(
            createEl(
              'span',
              'nc-settlement-beast-meta',
              `${clanShort} · ${elementLabel}行`,
            ),
          );
          chip.appendChild(sprite);
          chip.appendChild(info);
          boundList.appendChild(chip);

          const itemHandle: RevealItemHandle = {
            el: chip,
            sealedClass: 'nc-settlement-beast-chip--sealed',
            revealedClass: 'nc-settlement-beast-chip--revealed',
            index: idx,
            speciesId: beast.speciesId,
            revealed: false,
          };
          revealItems.push(itemHandle);

          if (immediateReveal) {
            revealItem(itemHandle);
          } else {
            addClass(chip, 'nc-settlement-beast-chip--sealed');
            safeSetAttr(chip, 'data-revealed', 'false');
            const delayMs = CARD_REVEAL_INITIAL_DELAY_MS + idx * CARD_REVEAL_STEP_MS;
            const timerId = globalThis.setTimeout(() => {
              removeRevealTimer(timerId);
              if (destroyed || !openState || sessionId !== revealSessionId) {
                return;
              }
              revealItem(itemHandle);
            }, delayMs);
            revealTimers.push(timerId);
          }
        }
        if (richBeasts.length > 6) {
          const hiddenCount = richBeasts.length - 6;
          const hiddenNames = richBeasts
            .slice(6)
            .map((b) => b.name.trim())
            .filter((name) => name.length > 0);
          const overflowPill = createEl(
            'span',
            'nc-settlement-beast-pill nc-num',
            `+ 其余 ${hiddenCount} 种`,
          );
          if (hiddenNames.length > 0) {
            const overflowLabel = `其余 ${hiddenCount} 种新入谱夜兽：${hiddenNames.join('、')}`;
            overflowPill.title = overflowLabel;
            safeSetAttr(overflowPill, 'aria-label', overflowLabel);
          }
          boundList.appendChild(overflowPill);
        }
      } else if (fallbackNames.length > 0) {
        boundHead.textContent = `本局新入谱之兽（+${fallbackNames.length} 种，永久保留）`;
        const shownNames = fallbackNames.slice(0, 6);
        displayedCardCount = shownNames.length;
        for (let idx = 0; idx < shownNames.length; idx += 1) {
          const name = shownNames[idx]!;
          const pill = createEl('span', 'nc-settlement-beast-pill', name);
          safeSetAttr(pill, 'data-reveal-index', String(idx));
          boundList.appendChild(pill);

          const itemHandle: RevealItemHandle = {
            el: pill,
            sealedClass: 'nc-settlement-beast-pill--sealed',
            revealedClass: 'nc-settlement-beast-pill--revealed',
            index: idx,
            speciesId: name,
            revealed: false,
          };
          revealItems.push(itemHandle);

          if (immediateReveal) {
            revealItem(itemHandle);
          } else {
            addClass(pill, 'nc-settlement-beast-pill--sealed');
            safeSetAttr(pill, 'data-revealed', 'false');
            const delayMs = CARD_REVEAL_INITIAL_DELAY_MS + idx * CARD_REVEAL_STEP_MS;
            const timerId = globalThis.setTimeout(() => {
              removeRevealTimer(timerId);
              if (destroyed || !openState || sessionId !== revealSessionId) {
                return;
              }
              revealItem(itemHandle);
            }, delayMs);
            revealTimers.push(timerId);
          }
        }
        if (fallbackNames.length > 6) {
          const hiddenCount = fallbackNames.length - 6;
          const hiddenNames = fallbackNames
            .slice(6)
            .map((name) => name.trim())
            .filter((name) => name.length > 0);
          const overflowPill = createEl(
            'span',
            'nc-settlement-beast-pill nc-num',
            `+ 其余 ${hiddenCount} 种`,
          );
          if (hiddenNames.length > 0) {
            const overflowLabel = `其余 ${hiddenCount} 种新入谱夜兽：${hiddenNames.join('、')}`;
            overflowPill.title = overflowLabel;
            safeSetAttr(overflowPill, 'aria-label', overflowLabel);
          }
          boundList.appendChild(overflowPill);
        }
      } else {
        boundHead.textContent =
          starterNewlyBound > 0
            ? `本局尚未新契野生夜兽（首发首次入谱 ${starterNewlyBound} 种已永久保留）`
            : '本局尚未新契夜兽';
        boundList.appendChild(
          createEl(
            'p',
            'nc-settlement-bound-empty',
            '战斗中按 [1]/[2]/[3] 切出挂弱夜兽（如苔蚀兽）或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久录进兽谱并提升后续每局全局共鸣。',
          ),
        );
      }

      const hasUnlockBanner =
        unlockTitles.length > 0 || newlyBoundCount > 0 || deltaLabel.length > 0;
      if (hasUnlockBanner) {
        const unlockCount =
          unlockTitles.length > 0
            ? unlockTitles.length
            : newlyBoundCount > 0
              ? newlyBoundCount
              : 1;
        const canReturnToBaseCamp = handlers?.onReturnToBaseCamp !== undefined;
        unlockBanner.textContent =
          unlockTitles.length > 0
            ? `✦ 解锁据点新内容：${unlockTitles.slice(0, 3).join('、')}${unlockTitles.length > 3 ? ` 等 ${unlockTitles.length} 项` : ''}${canReturnToBaseCamp ? ' · 返回据点即可整备出征' : ''}`
            : newlyBoundCount > 0
              ? starterNewlyBound > 0
                ? `✦ 野生新契 +${newlyBoundCount} 种 · 首发首次入谱 +${starterNewlyBound} 种 · 永久提升兽谱共鸣并推进据点解锁`
                : `✦ 新入谱夜兽 +${newlyBoundCount} 种 · 永久提升兽谱共鸣并推进据点解锁`
              : starterNewlyBound > 0
                ? `✦ 首发首次入谱 +${starterNewlyBound} 种 · 兽谱共鸣提升 ${deltaLabel}`
                : `✦ 兽谱共鸣提升 ${deltaLabel}`;
        if (unlockTitles.length > 3) {
          const fullUnlockTip = `解锁据点新内容（共 ${unlockTitles.length} 项）：${unlockTitles.join('、')}`;
          unlockBanner.title = fullUnlockTip;
          safeSetAttr(unlockBanner, 'aria-label', fullUnlockTip);
        } else {
          unlockBanner.title = '';
          if (typeof unlockBanner.removeAttribute === 'function') {
            unlockBanner.removeAttribute('aria-label');
          }
        }
        unlockBanner.hidden = false;

        if (immediateReveal) {
          unlockBannerPending = true;
          pendingUnlockCount = unlockCount;
          promoteUnlockBanner();
        } else {
          unlockBannerPending = true;
          pendingUnlockCount = unlockCount;
          addClass(unlockBanner, 'nc-settlement-unlock-banner--pending');
          safeSetAttr(unlockBanner, 'data-ding', 'false');
          const bannerDelayMs =
            CARD_REVEAL_INITIAL_DELAY_MS +
            displayedCardCount * CARD_REVEAL_STEP_MS +
            UNLOCK_BANNER_POST_FLIP_DELAY_MS;
          const bannerTimer = globalThis.setTimeout(() => {
            removeRevealTimer(bannerTimer);
            if (destroyed || !openState || sessionId !== revealSessionId) {
              return;
            }
            promoteUnlockBanner();
          }, bannerDelayMs);
          revealTimers.push(bannerTimer);
        }
      }
    } else if (immediateReveal && revealTimers.length > 0) {
      // User switched to reduced motion mid-flip: cancel pending timers and finish ONLY remaining sealed items + pending banner
      clearRevealTimers();
      for (const item of revealItems) {
        revealItem(item);
      }
      promoteUnlockBanner();
    }

    if (hintText.trim().length > 0) {
      nextHook.hidden = false;
      nextHook.textContent = `◎ 下一夜追寻建议：${hintText}`;
    } else {
      nextHook.hidden = true;
    }

    const baseCampIsPrimary = hasBaseCamp && !baseCampDisabled;
    const restartIsPrimary = !hasBaseCamp && !restartDisabled;
    const codexIsPromoted = isPreview || (!baseCampIsPrimary && !restartIsPrimary);

    baseCampBtn.hidden = !hasBaseCamp;
    baseCampBtn.disabled = baseCampDisabled;
    baseCampBtn.textContent = '[B] 返回据点 · 整备选阵';
    setClass(baseCampBtn, 'nc-btn--amber', baseCampIsPrimary);
    setClass(baseCampBtn, 'nc-settlement-cta--primary', baseCampIsPrimary);

    restartBtn.disabled = restartDisabled;
    restartBtn.textContent = isPreview
      ? '预览模式结算展示'
      : hasBaseCamp
        ? '[R] 原阵快速再潜'
        : '[R] 携兽谱再潜一夜';
    setClass(restartBtn, 'nc-btn--amber', restartIsPrimary);
    setClass(restartBtn, 'nc-settlement-cta--primary', restartIsPrimary);
    setClass(restartBtn, 'nc-settlement-cta--secondary', hasBaseCamp);

    codexBtn.hidden = codexHidden;
    setClass(codexBtn, 'nc-btn--amber', codexIsPromoted);
    setClass(codexBtn, 'nc-settlement-cta--secondary', !codexIsPromoted);

    replayBtn.hidden = !replayVisible;
    replayBtn.disabled = !replayVisible;
    if (replayVisible) {
      const replayTitle =
        replayFrameCount !== null
          ? `导出本局完整 NCR1 回放码（共 ${replayFrameCount} 步 · 可在夜行志核验）`
          : '导出本局完整 NCR1 回放码（可在夜行志核验）';
      replayBtn.title = replayTitle;
      safeSetAttr(replayBtn, 'aria-label', replayTitle);
    }
    if (!wasOpen || !replayVisible) {
      resetReplayStatus();
    }

    const retrySaveWasFocused =
      openState &&
      typeof document !== 'undefined' &&
      document.activeElement === retrySaveBtn;
    retrySaveBtn.hidden = !retrySaveVisible;
    retrySaveBtn.disabled = !retrySaveVisible;
    if (retrySaveVisible) {
      const retryTitle =
        nonDefaultSlotNum !== null
          ? `重新尝试将本局结算进度保存至档位 ${nonDefaultSlotNum}`
          : '重新尝试将本局结算进度写入本地存档';
      retrySaveBtn.title = retryTitle;
      safeSetAttr(retrySaveBtn, 'aria-label', retryTitle);
    } else if (retrySaveWasFocused) {
      if (!baseCampBtn.hidden && !baseCampBtn.disabled) {
        baseCampBtn.focus?.();
      } else if (!restartBtn.disabled) {
        restartBtn.focus?.();
      } else {
        card.focus?.();
      }
    }

    if (!wasOpen && openState) {
      if (!baseCampBtn.hidden && !baseCampBtn.disabled) {
        baseCampBtn.focus?.();
      } else if (!restartBtn.disabled) {
        restartBtn.focus?.();
      } else if (!codexBtn.hidden) {
        codexBtn.focus?.();
      } else {
        card.focus?.();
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
    lastRenderSignature = null;
    lastBoundSignature = null;
    unlockHighlightFiredForOpen = false;
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    baseCampBtn.removeEventListener('click', onBaseCampClick);
    restartBtn.removeEventListener('click', onRestartClick);
    codexBtn.removeEventListener('click', onCodexClick);
    replayBtn.removeEventListener('click', onReplayClick);
    retrySaveBtn.removeEventListener('click', onRetrySaveClick);
    resetReplayStatus();
    clearBoundList();
    backdrop.remove();
  }

  return { update, isOpen, destroy };
}
