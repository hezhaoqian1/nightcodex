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

export interface SettlementOverlayHandlers {
  readonly onRestartRun?: () => void;
  readonly onOpenCodex?: () => void;
  readonly onReturnToBaseCamp?: () => void;
  readonly onCardReveal?: (index: number, speciesId: string) => void;
  readonly onUnlockHighlight?: (unlockCount: number) => void;
}

export interface SettlementOverlayUpdateOptions {
  readonly reducedMotion?: boolean;
  readonly unlockNoticeTitles?: readonly string[];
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

const MAX_SETTLEMENT_FLOOR = 99;
const MAX_SETTLEMENT_COUNT = 999999;
const MAX_CODEX_COUNT = 9999;
const MAX_BONUS_PCT = 999;
const MAX_SETTLEMENT_BEASTS = 256;
const MAX_CARRYOVER_BULLETS = 16;
const MAX_UNLOCK_TITLES = 64;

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

function collectBoundedStrings(
  raw: unknown,
  maxScan: number,
  maxOutput = maxScan,
): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const out: string[] = [];
  const limit = Math.min(raw.length, maxScan);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const item = raw[i];
    if (typeof item !== 'string') {
      continue;
    }
    const cleaned = sanitizeControlChars(item).trim();
    if (cleaned.length > 0) {
      out.push(cleaned);
      if (out.length >= maxOutput) {
        break;
      }
    }
  }
  return out;
}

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

function pickFiniteNumber(primary: unknown, fallback: unknown): unknown {
  return typeof primary === 'number' && Number.isFinite(primary) ? primary : fallback;
}

function safeBoundedInt(
  value: unknown,
  min = 0,
  max = MAX_SETTLEMENT_COUNT,
  fallback = min,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.max(min, Math.min(max, Math.round(fallback)));
  }
  return Math.max(min, Math.min(max, Math.round(value)));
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

export function formatBaseCampBtnTooltip(params: {
  readonly isPreview: boolean;
  readonly hasBaseCamp: boolean;
  readonly hasNewUnlocks: boolean;
  readonly hasNewlyBound: boolean;
}): string {
  const rec = isPlainRecord(params) ? params : null;
  const isPreview = rec !== null && getOwnProp(rec, 'isPreview') === true;
  const hasBaseCamp = rec !== null && getOwnProp(rec, 'hasBaseCamp') === true;
  const hasNewUnlocks = rec !== null && getOwnProp(rec, 'hasNewUnlocks') === true;
  const hasNewlyBound = rec !== null && getOwnProp(rec, 'hasNewlyBound') === true;
  if (isPreview) {
    return '预览模式不可返回归灯据点；切换正式存档后可在此整备阵容、遗物与难度。';
  }
  if (!hasBaseCamp) {
    return '返回归灯据点整备出征阵容与遗物 [B]';
  }
  if (hasNewUnlocks) {
    return '本局已解锁新内容，按 [B] 返回归灯据点即可更换首发夜兽、搭配起始遗物或切换难度。';
  }
  if (hasNewlyBound) {
    return '本局新入谱夜兽与永久兽谱共鸣已保留，按 [B] 返回归灯据点可调整首发阵容与起始遗物。';
  }
  return '按 [B] 返回归灯据点，保留全部永久兽谱共鸣，可自由调整首发阵容、起始遗物与夜行难度。';
}

export function formatRestartBtnTooltip(params: {
  readonly isPreview: boolean;
  readonly hasRestartHandler: boolean;
  readonly hasBaseCamp: boolean;
}): string {
  const rec = isPlainRecord(params) ? params : null;
  const isPreview = rec !== null && getOwnProp(rec, 'isPreview') === true;
  const hasRestartHandler = rec !== null && getOwnProp(rec, 'hasRestartHandler') === true;
  const hasBaseCamp = rec !== null && getOwnProp(rec, 'hasBaseCamp') === true;
  if (isPreview) {
    return '预览模式结算展示，不支持直接重开；切换正式存档后可按 [R] 开启新夜。';
  }
  if (!hasRestartHandler) {
    return '当前未接入快速再潜入口，暂不可重开。';
  }
  if (hasBaseCamp) {
    return '按 [R] 保留当前首发阵容与起始配置，携永久兽谱共鸣立刻开启新一夜潜行。';
  }
  return '按 [R] 携永久兽谱共鸣立刻开启新一夜潜行。';
}

export function formatCodexBtnTooltip(params: {
  readonly codexHidden: boolean;
  readonly boundCount: number;
  readonly totalSpecies: number;
  readonly bonusLabel: string;
}): string {
  const rec = isPlainRecord(params) ? params : null;
  const codexHidden = rec === null || getOwnProp(rec, 'codexHidden') === true;
  if (codexHidden) {
    return '按 [C] 打开兽谱查看收录进度与结契条件。';
  }
  const totalSpecies = Math.max(
    1,
    safeBoundedInt(getOwnProp(rec, 'totalSpecies'), 1, MAX_CODEX_COUNT, 1),
  );
  const boundCount = Math.min(
    totalSpecies,
    safeBoundedInt(getOwnProp(rec, 'boundCount'), 0, MAX_CODEX_COUNT, 0),
  );
  const rawBonusLabel = getOwnProp(rec, 'bonusLabel');
  const cleanedBonus =
    typeof rawBonusLabel === 'string' ? sanitizeControlChars(rawBonusLabel).trim() : '';
  const bonusLabel = cleanedBonus.length > 0 ? cleanedBonus : '+0%';
  return `按 [C] 翻阅兽谱（当前已结契 ${boundCount}/${totalSpecies} · 永久共鸣 ${bonusLabel}）：查看新入谱夜兽、尚缺异兽出没层数与结契条件，以及永久生命、攻击、防御加成（上限 +10%）。`;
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
  safeSetAttr(card, 'role', 'dialog');
  safeSetAttr(card, 'aria-modal', 'true');
  safeSetAttr(card, 'aria-labelledby', titleId);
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

  // Actionable defeat postmortem takeaway (reuses .nc-settlement-next-hook styling)
  const postmortemEl = createEl('div', 'nc-settlement-next-hook nc-settlement-postmortem');
  postmortemEl.hidden = true;
  card.appendChild(postmortemEl);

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

  if (hasBaseCamp) {
    footer.appendChild(baseCampBtn);
    footer.appendChild(restartBtn);
    footer.appendChild(codexBtn);
  } else {
    footer.appendChild(restartBtn);
    footer.appendChild(codexBtn);
    footer.appendChild(baseCampBtn);
  }
  card.appendChild(footer);

  backdrop.appendChild(card);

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
    if (typeof container.querySelectorAll === 'function') {
      const dialogs = container.querySelectorAll('[role="dialog"]');
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg || dlg === card) {
          continue;
        }
        const hiddenAncestor =
          typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return;
        }
      }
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
    if (settlement == null || typeof settlement !== 'object' || Array.isArray(settlement)) {
      if (!wasOpen && lastRenderSignature === null) {
        return;
      }
      openState = false;
      backdrop.hidden = true;
      nextHook.hidden = true;
      nextHook.textContent = '';
      postmortemEl.hidden = true;
      postmortemEl.textContent = '';
      lastRenderSignature = null;
      lastBoundSignature = null;
      unlockHighlightFiredForOpen = false;
      clearBoundList();
      return;
    }

    openState = true;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    const settlementRec = settlement as unknown as Record<string, unknown>;
    const safeCodex = isPlainRecord(codex) ? (codex as unknown as Record<string, unknown>) : null;
    const safeOptions = isPlainRecord(options)
      ? (options as unknown as Record<string, unknown>)
      : null;

    const isVictory = getOwnProp(settlementRec, 'outcome') === 'victory';
    const floorReached = safeBoundedInt(
      getOwnProp(settlementRec, 'floorReached'),
      1,
      MAX_SETTLEMENT_FLOOR,
      1,
    );
    const rawMaxFloor = getOwnProp(settlementRec, 'maxFloor');
    const maxFloor = safeBoundedInt(
      pickFiniteNumber(rawMaxFloor, 5),
      floorReached,
      MAX_SETTLEMENT_FLOOR,
      Math.max(5, floorReached),
    );
    const turns = safeBoundedInt(
      getOwnProp(settlementRec, 'turnsElapsed'),
      0,
      MAX_SETTLEMENT_COUNT,
      0,
    );
    const battlesWon = safeBoundedInt(
      getOwnProp(settlementRec, 'battlesWon'),
      0,
      MAX_SETTLEMENT_COUNT,
      0,
    );
    const pactsSucc = safeBoundedInt(
      getOwnProp(settlementRec, 'pactsSucceeded'),
      0,
      MAX_SETTLEMENT_COUNT,
      0,
    );
    const pactsAtt = safeBoundedInt(
      getOwnProp(settlementRec, 'pactsAttempted'),
      0,
      MAX_SETTLEMENT_COUNT,
      0,
    );
    const relics = safeBoundedInt(
      getOwnProp(settlementRec, 'relicsCollected'),
      0,
      MAX_SETTLEMENT_COUNT,
      0,
    );

    const rawSettlementBound = getOwnProp(settlementRec, 'codexBoundCount');
    const rawCodexBound = safeCodex ? getOwnProp(safeCodex, 'boundSpeciesCount') : undefined;
    const boundCount = safeBoundedInt(
      pickFiniteNumber(rawSettlementBound, rawCodexBound),
      0,
      MAX_CODEX_COUNT,
      0,
    );
    const rawSettlementTotal = getOwnProp(settlementRec, 'codexTotalSpecies');
    const rawCodexTotal = safeCodex ? getOwnProp(safeCodex, 'totalSpecies') : undefined;
    const totalSpecies = Math.max(
      1,
      safeBoundedInt(
        pickFiniteNumber(rawSettlementTotal, rawCodexTotal),
        1,
        MAX_CODEX_COUNT,
        1,
      ),
    );
    const rawSettlementDiscovered = getOwnProp(settlementRec, 'codexDiscoveredCount');
    const hasExplicitDiscovered =
      typeof rawSettlementDiscovered === 'number' && Number.isFinite(rawSettlementDiscovered);
    const rawCodexDiscovered = safeCodex ? getOwnProp(safeCodex, 'discoveredCount') : undefined;
    const discoveredCount = hasExplicitDiscovered
      ? Math.max(boundCount, safeBoundedInt(rawSettlementDiscovered, boundCount, MAX_CODEX_COUNT, boundCount))
      : Math.max(
          boundCount,
          safeBoundedInt(
            pickFiniteNumber(rawCodexDiscovered, boundCount),
            boundCount,
            MAX_CODEX_COUNT,
            boundCount,
          ),
        );
    const missingCount = Math.max(0, totalSpecies - boundCount);
    const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
    const rawSettlementBonusPct = getOwnProp(settlementRec, 'nextRunBonusPct');
    const rawCodexBonusPct = safeCodex ? getOwnProp(safeCodex, 'globalBonusPct') : undefined;
    const rawBonusPct = pickFiniteNumber(rawSettlementBonusPct, rawCodexBonusPct);
    const safeBonusPct =
      typeof rawBonusPct === 'number' && Number.isFinite(rawBonusPct) && rawBonusPct > 0
        ? Math.min(MAX_BONUS_PCT, Math.round(rawBonusPct * 10) / 10)
        : 0;
    const formattedBonusPct = Number.isInteger(safeBonusPct)
      ? String(safeBonusPct)
      : safeBonusPct.toFixed(1).replace(/\.0$/, '');
    const deathCause = readOwnSanitizedString(settlementRec, 'deathCauseName');
    const richBeasts: Array<{
      readonly speciesId: string;
      readonly name: string;
      readonly clan: ClanId | null;
      readonly element: ElementId | null;
    }> = [];
    const rawNewlyBoundBeasts = getOwnProp(settlementRec, 'newlyBoundBeasts');
    if (Array.isArray(rawNewlyBoundBeasts)) {
      const scanLimit = Math.min(rawNewlyBoundBeasts.length, MAX_SETTLEMENT_BEASTS);
      for (let i = 0; i < scanLimit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawNewlyBoundBeasts, i)) {
          continue;
        }
        const beast = rawNewlyBoundBeasts[i];
        if (!isPlainRecord(beast)) {
          continue;
        }
        const trimmedName = readOwnSanitizedString(beast, 'name');
        if (trimmedName.length === 0) {
          continue;
        }
        const safeSpeciesId = readOwnSanitizedString(beast, 'speciesId');
        richBeasts.push({
          speciesId: safeSpeciesId,
          name: trimmedName,
          clan: resolveSafeClanId(getOwnProp(beast, 'clan')),
          element: resolveSafeElementId(getOwnProp(beast, 'element')),
        });
      }
    }
    const fallbackNames = collectBoundedStrings(
      getOwnProp(settlementRec, 'newlyBoundSpecies'),
      MAX_SETTLEMENT_BEASTS,
    );
    const rawSettlementNextHint = getOwnProp(settlementRec, 'nextTargetHint');
    const rawCodexNextTarget = safeCodex ? getOwnProp(safeCodex, 'nextTarget') : undefined;
    const hintText =
      typeof rawSettlementNextHint === 'string'
        ? sanitizeControlChars(rawSettlementNextHint).trim()
        : isPlainRecord(rawCodexNextTarget)
          ? readOwnSanitizedString(rawCodexNextTarget, 'summary')
          : '';
    const postmortemText = !isVictory ? readOwnSanitizedString(settlementRec, 'defeatPostmortem') : '';
    const reducedMotion = safeOptions ? getOwnProp(safeOptions, 'reducedMotion') === true : false;
    const immediateReveal = isPreview || reducedMotion || typeof window === 'undefined';
    const baseCampDisabled = isPreview || !hasBaseCamp;
    const restartDisabled = isPreview || handlers?.onRestartRun === undefined;
    const codexHidden = handlers?.onOpenCodex === undefined;
    const newlyBoundCount = richBeasts.length > 0 ? richBeasts.length : fallbackNames.length;
    const rawPrevBound = getOwnProp(settlementRec, 'previousCodexBoundCount');
    const prevBoundCount = safeBoundedInt(
      pickFiniteNumber(rawPrevBound, Math.max(0, boundCount - newlyBoundCount)),
      0,
      MAX_CODEX_COUNT,
      Math.max(0, boundCount - newlyBoundCount),
    );
    const totalCodexDelta = Math.max(0, boundCount - prevBoundCount);
    const rawStarterGap = Math.max(0, totalCodexDelta - newlyBoundCount);
    const starterNewlyBound = hasExplicitDiscovered && rawStarterGap <= 3 ? rawStarterGap : 0;
    const starterSuffix =
      starterNewlyBound > 0 ? `，含首发首次入谱 ${starterNewlyBound} 种` : '';
    const rawBonusLabel = readOwnSanitizedString(settlementRec, 'nextRunBonusLabel');
    const bonusLabel =
      rawBonusLabel.length > 0 ? rawBonusLabel : safeBonusPct > 0 ? `+${formattedBonusPct}%` : '+0%';
    const deltaLabel = readOwnSanitizedString(settlementRec, 'runBonusDeltaLabel');
    const milestoneLabel = readOwnSanitizedString(settlementRec, 'nextMilestoneLabel');
    const carryoverLines = collectBoundedStrings(
      getOwnProp(settlementRec, 'carryoverBullets'),
      MAX_CARRYOVER_BULLETS,
      3,
    );
    const unlockTitles = collectBoundedStrings(
      safeOptions ? getOwnProp(safeOptions, 'unlockNoticeTitles') : undefined,
      MAX_UNLOCK_TITLES,
    );
    let boundSignature =
      `${isVictory ? 'V' : 'D'}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${floorReached}${SIG_FIELD}${turns}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${starterNewlyBound}` +
      `${SIG_GROUP}${unlockTitles.length}`;
    for (let i = 0; i < unlockTitles.length; i += 1) {
      boundSignature += `${SIG_FIELD}${unlockTitles[i]!}`;
    }
    boundSignature += `${SIG_GROUP}${richBeasts.length}`;
    for (let i = 0; i < richBeasts.length; i += 1) {
      const b = richBeasts[i]!;
      boundSignature += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${b.name}${SIG_FIELD}${b.clan ?? ''}${SIG_FIELD}${b.element ?? ''}`;
    }
    boundSignature += `${SIG_GROUP}${fallbackNames.length}`;
    for (let i = 0; i < fallbackNames.length; i += 1) {
      boundSignature += `${SIG_FIELD}${fallbackNames[i]!}`;
    }

    let signature =
      `${isVictory ? 'V' : 'D'}${SIG_FIELD}${floorReached}${SIG_FIELD}${maxFloor}${SIG_FIELD}${turns}` +
      `${SIG_FIELD}${battlesWon}${SIG_FIELD}${pactsSucc}${SIG_FIELD}${pactsAtt}${SIG_FIELD}${relics}` +
      `${SIG_FIELD}${boundCount}${SIG_FIELD}${prevBoundCount}${SIG_FIELD}${hasExplicitDiscovered ? discoveredCount : ''}${SIG_FIELD}${totalSpecies}` +
      `${SIG_FIELD}${safeBonusPct}${SIG_FIELD}${bonusLabel}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${milestoneLabel}` +
      `${SIG_FIELD}${deathCause}${SIG_FIELD}${hintText}${SIG_FIELD}${postmortemText}` +
      `${SIG_FIELD}${baseCampDisabled ? '1' : '0'}${SIG_FIELD}${restartDisabled ? '1' : '0'}` +
      `${SIG_FIELD}${codexHidden ? '1' : '0'}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${reducedMotion ? '1' : '0'}` +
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
    badge.textContent = isVictory ? '◆ 凯旋归夜' : '夜行止步';

    titleEl.textContent = isVictory
      ? `夜墟深坛已净 · 踏破第 ${floorReached} 层`
      : `止步第 ${floorReached}/${maxFloor} 层${deathCause.length > 0 ? ` · 败于「${deathCause}」` : ''}`;

    const hasNewUnlocks = unlockTitles.length > 0;
    const hasNewlyBound = newlyBoundCount > 0;
    subtitleEl.textContent = isVictory
      ? hasBaseCamp && !isPreview
        ? hasNewUnlocks
          ? '所有兽谱收录与全局共鸣已永久刻录——按 [B] 返回据点整备新解锁阵容与遗物，继续深潜补齐余下异兽。'
          : hasNewlyBound
            ? '所有兽谱收录与全局共鸣已永久刻录——本局新入谱夜兽已提升共鸣并推进据点解锁，可按 [B] 返回据点整备或继续下潜。'
            : '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。'
        : '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。'
      : hasBaseCamp && !isPreview
        ? hasNewUnlocks
          ? '你的兽谱收录与全局共鸣已永久保留——按 [B] 返回据点整备新解锁阵容与遗物，下一夜开局即继承全部加成。'
          : hasNewlyBound
            ? restartDisabled
              ? '你的兽谱收录与全局共鸣已永久保留——本局新入谱夜兽已提升共鸣并推进据点解锁，可按 [B] 返回据点整备。'
              : '你的兽谱收录与全局共鸣已永久保留——本局新入谱夜兽已提升共鸣并推进据点解锁，可按 [B] 返回据点整备，或按 [R] 原阵再战。'
            : restartDisabled
              ? '你的兽谱收录与全局共鸣已永久保留——可按 [B] 返回据点调整首发与起始遗物。'
              : '你的兽谱收录与全局共鸣已永久保留——可按 [B] 返回据点调整首发与起始遗物，或按 [R] 原阵再战。'
        : '你的兽谱收录与全局共鸣已永久保留——下一夜开局即继承全部共鸣加成。';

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
      carryoverLines.length > 0
        ? carryoverLines
        : [
            hasExplicitDiscovered
              ? totalCodexDelta > 0
                ? `兽谱进度永久继承：已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${totalCodexDelta} 种${starterSuffix}）· 已目击 ${discoveredCount}/${totalSpecies}`
                : `兽谱进度永久保留：已结契 ${boundCount}/${totalSpecies} · 已目击 ${discoveredCount}/${totalSpecies}，重开直接继承`
              : totalCodexDelta > 0
                ? `兽谱进度永久继承：${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}（本局新增 +${totalCodexDelta} 种）`
                : `兽谱进度永久保留：${boundCount}/${totalSpecies} 种，重开直接继承`,
            `下局全局共鸣：${bonusLabel}${deltaLabel.length > 0 ? `（本局 ${deltaLabel}${starterSuffix}）` : ''}${milestoneLabel.length > 0 ? ` · ${milestoneLabel}` : ''}`,
          ];
    growthList.replaceChildren();
    for (const line of bullets.slice(0, 3)) {
      const trimmed = typeof line === 'string' ? line.trim() : '';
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
          const trimmedName = beast.name;
          const safeClan = beast.clan;
          const safeElement = beast.element;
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
        const canReturnToBaseCamp = hasBaseCamp && !isPreview;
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

    if (hintText.length > 0) {
      nextHook.hidden = false;
      nextHook.textContent = `◎ 下一夜追寻建议：${hintText}`;
    } else {
      nextHook.hidden = true;
      nextHook.textContent = '';
    }

    if (!isVictory && postmortemText.length > 0) {
      postmortemEl.hidden = false;
      postmortemEl.textContent = postmortemText;
    } else {
      postmortemEl.hidden = true;
      postmortemEl.textContent = '';
    }

    const baseCampIsPrimary = hasBaseCamp && !baseCampDisabled;
    const restartIsPrimary = !hasBaseCamp && !restartDisabled;
    const codexIsPromoted = isPreview || (!baseCampIsPrimary && !restartIsPrimary);

    const baseCampTooltip = formatBaseCampBtnTooltip({
      isPreview,
      hasBaseCamp,
      hasNewUnlocks,
      hasNewlyBound: newlyBoundCount > 0 || starterNewlyBound > 0,
    });
    baseCampBtn.hidden = !hasBaseCamp;
    baseCampBtn.disabled = baseCampDisabled;
    baseCampBtn.textContent = '[B] 返回据点 · 整备选阵';
    baseCampBtn.title = baseCampTooltip;
    safeSetAttr(baseCampBtn, 'aria-label', baseCampTooltip);
    setClass(baseCampBtn, 'nc-btn--amber', baseCampIsPrimary);
    setClass(baseCampBtn, 'nc-settlement-cta--primary', baseCampIsPrimary);

    const restartTooltip = formatRestartBtnTooltip({
      isPreview,
      hasRestartHandler: handlers?.onRestartRun !== undefined,
      hasBaseCamp,
    });
    restartBtn.disabled = restartDisabled;
    restartBtn.textContent = isPreview
      ? '预览模式结算展示'
      : hasBaseCamp
        ? '[R] 原阵快速再潜'
        : '[R] 携兽谱再潜一夜';
    restartBtn.title = restartTooltip;
    safeSetAttr(restartBtn, 'aria-label', restartTooltip);
    setClass(restartBtn, 'nc-btn--amber', restartIsPrimary);
    setClass(restartBtn, 'nc-settlement-cta--primary', restartIsPrimary);
    setClass(restartBtn, 'nc-settlement-cta--secondary', hasBaseCamp);

    const codexTooltip = formatCodexBtnTooltip({
      codexHidden,
      boundCount,
      totalSpecies,
      bonusLabel,
    });
    codexBtn.hidden = codexHidden;
    codexBtn.title = codexTooltip;
    safeSetAttr(codexBtn, 'aria-label', codexTooltip);
    setClass(codexBtn, 'nc-btn--amber', codexIsPromoted);
    setClass(codexBtn, 'nc-settlement-cta--secondary', !codexIsPromoted);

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
    clearBoundList();
    backdrop.remove();
  }

  return { update, isOpen, destroy };
}
