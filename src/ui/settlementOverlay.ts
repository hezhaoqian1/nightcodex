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
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface SettlementOverlayUpdateOptions {
  readonly reducedMotion?: boolean;
  readonly unlockNoticeTitles?: readonly string[];
  readonly deferInitialFocus?: boolean;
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

const MAX_SETTLEMENT_NEWLY_BOUND_BEASTS = 64;
const MAX_SETTLEMENT_NEWLY_BOUND_SPECIES = 64;
const MAX_SETTLEMENT_CARRYOVER_BULLETS = 32;
const MAX_SETTLEMENT_UNLOCK_NOTICE_TITLES = 32;
const MAX_SETTLEMENT_CODEX_SCAN = 256;

// R69-B9K ([Core R162-Play-2]): Pure linear O(N) enrichment for starter unlock hints
// ("距解锁新首发『X』还差 N 种[族系]入谱") adding current clan ratio (X/Y) & wild-vs-BaseCamp clarity.
function enrichStarterUnlockNextHint(
  rawHint: string,
  safeCodex: CodexView | null,
  richBeasts: readonly { readonly name: string }[],
  fallbackNames: readonly string[],
): string {
  if (
    !rawHint.startsWith('距解锁新首发') ||
    rawHint.includes('/') ||
    rawHint.includes('据点')
  ) {
    return rawHint;
  }
  const remPrefix = '还差 ';
  const remIdx = rawHint.indexOf(remPrefix);
  if (remIdx < 0) {
    return rawHint;
  }
  const kindIdx = rawHint.indexOf(' 种', remIdx + remPrefix.length);
  const entryIdx = kindIdx >= 0 ? rawHint.indexOf('入谱', kindIdx + 2) : -1;
  if (kindIdx < 0 || entryIdx < 0) {
    return rawHint;
  }
  const remStr = rawHint.slice(remIdx + remPrefix.length, kindIdx).trim();
  if (remStr.length === 0 || remStr.length > 4) {
    return rawHint;
  }
  let remaining = 0;
  for (let i = 0; i < remStr.length; i += 1) {
    const code = remStr.charCodeAt(i);
    if (code < 48 || code > 57) {
      return rawHint;
    }
    remaining = remaining * 10 + (code - 48);
  }
  if (remaining <= 0) {
    return rawHint;
  }

  const clanText = rawHint.slice(kindIdx + 2, entryIdx).trim();
  let matchedClan: ClanId | null = null;
  if (clanText.length > 0) {
    const clanIds: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    for (let i = 0; i < clanIds.length; i += 1) {
      const cid = clanIds[i]!;
      if (CLAN_LABELS[cid].name === clanText) {
        matchedClan = cid;
        break;
      }
    }
    if (matchedClan === null) {
      return rawHint;
    }
  }

  let currentBound: number | null = null;
  if (safeCodex !== null) {
    try {
      const rawEntries = (safeCodex as unknown as Record<string, unknown>).entries;
      if (isSafeArray(rawEntries)) {
        const limit = safeBoundedLength(rawEntries, MAX_SETTLEMENT_CODEX_SCAN);
        let count = 0;
        let sawEntry = false;
        for (let i = 0; i < limit; i += 1) {
          if (!safeHasOwnIndex(rawEntries, i)) continue;
          const item = rawEntries[i];
          if (!isSafeRecord(item)) continue;
          sawEntry = true;
          const rawBound = item.boundCount;
          if (typeof rawBound !== 'number' || !Number.isFinite(rawBound) || rawBound <= 0) {
            continue;
          }
          if (matchedClan === null || item.clan === matchedClan) {
            count += 1;
          }
        }
        if (sawEntry) {
          currentBound = count;
        }
      } else if (matchedClan === null) {
        const totalBound = (safeCodex as unknown as Record<string, unknown>).boundSpeciesCount;
        if (typeof totalBound === 'number' && Number.isFinite(totalBound) && totalBound >= 0) {
          currentBound = Math.floor(totalBound);
        }
      }
    } catch {
      currentBound = null;
    }
  }

  let starterName = '';
  const openQuote = rawHint.indexOf('『');
  const closeQuote = openQuote >= 0 ? rawHint.indexOf('』', openQuote + 1) : -1;
  if (openQuote >= 0 && closeQuote > openQuote + 1) {
    starterName = rawHint.slice(openQuote + 1, closeQuote).trim();
  }
  let justBoundWild = false;
  if (starterName.length > 0) {
    for (let i = 0; i < richBeasts.length; i += 1) {
      if (richBeasts[i]!.name === starterName) {
        justBoundWild = true;
        break;
      }
    }
    if (!justBoundWild) {
      for (let i = 0; i < fallbackNames.length; i += 1) {
        if (fallbackNames[i] === starterName) {
          justBoundWild = true;
          break;
        }
      }
    }
  }

  const ratioPart = currentBound !== null ? `当前 ${currentBound}/${currentBound + remaining}；` : '';
  const wildPart = justBoundWild ? `「${starterName}」已野外入谱，` : '';
  return `${rawHint}（${ratioPart}${wildPart}解锁后可在据点编为初始主战）`;
}

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';
const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };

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

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function replaceElementChildren(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const list = (parent as { readonly children?: ArrayLike<Element> | null }).children;
  const hasList = list != null && typeof list.length === 'number';
  if (typeof parent.replaceChildren === 'function') {
    parent.replaceChildren(...children);
    if (!hasList || children.length === 0 || list.length === children.length) {
      return;
    }
  } else if (hasList) {
    while (list.length > 0) {
      const prevLen = list.length;
      const last = list[prevLen - 1];
      if (!last) {
        break;
      }
      if (typeof last.remove === 'function') {
        last.remove();
      }
      if (list.length >= prevLen && typeof parent.removeChild === 'function') {
        parent.removeChild(last);
      }
      if (list.length >= prevLen) {
        break;
      }
    }
  }
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child !== undefined) {
      parent.appendChild(child);
    }
  }
}

function getActiveElementSafe(): unknown {
  if (typeof document === 'undefined') {
    return null;
  }
  try {
    return document.activeElement ?? null;
  } catch {
    return null;
  }
}

function getWritableStyle(el: HTMLElement): CSSStyleDeclaration | null {
  try {
    const style = (el as { readonly style?: CSSStyleDeclaration | null }).style;
    return style !== null && style !== undefined && typeof style === 'object' ? style : null;
  } catch {
    return null;
  }
}

function focusElementSafely(target: FocusableLike | null | undefined): boolean {
  if (target === null || target === undefined || typeof target.focus !== 'function') {
    return false;
  }
  if (target.isConnected === false) {
    return false;
  }
  if (getActiveElementSafe() === target) {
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
const MAX_SETTLEMENT_TRIM_SCAN = 1024;
const MAX_SETTLEMENT_STR_LEN = 512;

function isSettlementWsCode(code: number): boolean {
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

function boundedSettlementTrim(raw: unknown, maxLen = MAX_SETTLEMENT_STR_LEN): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_SETTLEMENT_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isSettlementWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isSettlementWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function formatSettlementBonusHeadline(bonusLabel: string): string {
  const trimmed = boundedSettlementTrim(bonusLabel, 256);
  if (trimmed.length <= SETTLEMENT_BONUS_CONCISE_THRESHOLD) {
    return trimmed;
  }
  const pctMatch = /(?:[+-]|(?<!\d))\d{1,6}(?:\.\d{1,2})?%/.exec(trimmed);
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
  isBoss = false,
): void {
  const cssSize = SPRITE_SIZES.icon;
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  const canvasStyle = getWritableStyle(canvas);
  if (canvasStyle !== null) {
    try {
      canvasStyle.width = `${cssSize}px`;
      canvasStyle.height = `${cssSize}px`;
    } catch {
      // Ignore read-only/restricted canvas style stubs.
    }
  }

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    const getCtx = (
      canvas as { readonly getContext?: (type: '2d') => CanvasRenderingContext2D | null }
    ).getContext;
    ctx = typeof getCtx === 'function' ? getCtx.call(canvas, '2d') : null;
  } catch {
    ctx = null;
  }
  if (!ctx) {
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // Ignore read-only canvas dimension stubs.
    }
    return;
  }

  try {
    canvas.width = target;
    canvas.height = target;
  } catch {
    // Ignore read-only canvas dimension stubs.
  }

  try {
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, cssSize, cssSize);
    }
  } catch {
    // Ignore restricted/partial Canvas2D context stubs.
  }

  try {
    drawCreature(
      ctx,
      {
        speciesId,
        clan,
        element,
        isBoss,
        facing: 'right',
      },
      cssSize / 2,
      cssSize / 2,
      cssSize,
      0,
    );
  } catch {
    // Ignore partial Canvas2D context draw failures on minimal headless stubs.
  }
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

function safeSettlementHandler<K extends keyof SettlementOverlayHandlers>(
  handlers: SettlementOverlayHandlers | undefined,
  key: K,
): SettlementOverlayHandlers[K] | undefined {
  if (handlers == null || typeof handlers !== 'object') {
    return undefined;
  }
  try {
    const fn = handlers[key];
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    return undefined;
  }
}

function callSettlementHandler<K extends keyof SettlementOverlayHandlers>(
  handlers: SettlementOverlayHandlers | undefined,
  key: K,
  ...args: Parameters<NonNullable<SettlementOverlayHandlers[K]>>
): void {
  const fn = safeSettlementHandler(handlers, key);
  if (fn !== undefined) {
    Reflect.apply(fn, handlers, args);
  }
}

export function mountSettlementOverlay(
  container: HTMLElement,
  handlers?: SettlementOverlayHandlers,
): SettlementOverlayController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;
  let lastBoundSignature: string | null = null;
  let lastBoundBaseSignature: string | null = null;
  let lastBoundDpr: number | null = null;
  let revealSessionId = 0;
  let unlockHighlightFiredForOpen = false;
  let unlockBannerPending = false;
  let pendingUnlockCount = 0;
  const revealTimers: ReturnType<typeof globalThis.setTimeout>[] = [];
  const revealItems: RevealItemHandle[] = [];
  const hasBaseCamp = safeSettlementHandler(handlers, 'onReturnToBaseCamp') !== undefined;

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
  const pactStarterNote = createEl('span', 'nc-settlement-metric-note nc-num', '');
  pactStarterNote.hidden = true;
  pactCard.appendChild(pactVal);
  pactCard.appendChild(pactSub);
  pactCard.appendChild(pactStarterNote);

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
  safeSetAttr(boundSection, 'data-bound-count', '0');
  const boundHead = createEl('div', 'nc-settlement-bound-title', '本局新入谱之兽（已永久保留）');
  const boundList = createEl('div', 'nc-settlement-bound-list');
  safeSetAttr(boundList, 'data-bound-count', '0');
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
    callSettlementHandler(handlers, 'onReturnToBaseCamp');
  };

  const onRestartClick = (): void => {
    restartBtn.blur?.();
    callSettlementHandler(handlers, 'onRestartRun');
  };

  const onCodexClick = (): void => {
    codexBtn.blur?.();
    callSettlementHandler(handlers, 'onOpenCodex');
  };

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    if (typeof window === 'undefined') {
      return null;
    }
    try {
      const fn = window.getComputedStyle;
      if (typeof fn !== 'function') {
        return null;
      }
      return fn.call(window, el as Element) ?? null;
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
      const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
      return typeof nodeType === 'number' && nodeType !== 1;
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
      const parentEl = candidate.parentElement;
      if (parentEl !== undefined && parentEl !== null) {
        return parentEl;
      }
    } catch {
      // Fall through to parentNode if parentElement getter throws on restricted stubs.
    }
    try {
      return candidate.parentNode ?? null;
    } catch {
      return null;
    }
  };

  const readStylePropSafe = (
    style: unknown,
    prop: 'display' | 'visibility' | 'zIndex',
  ): unknown => {
    if (style === null || style === undefined || typeof style !== 'object') {
      return undefined;
    }
    try {
      return (style as Record<string, unknown>)[prop];
    } catch {
      return undefined;
    }
  };

  const isHiddenDisplay = (value: unknown): boolean =>
    typeof value === 'string' && value.trim().toLowerCase() === 'none';

  const isHiddenVisibility = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return normalized === 'hidden' || normalized === 'collapse';
  };

  const getComputedStyleCached = (
    el: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): CSSStyleDeclaration | null => {
    if (styleCache !== undefined && styleCache.has(el)) {
      return styleCache.get(el) ?? null;
    }
    const computed = getComputedStyleSafe(el);
    if (styleCache !== undefined) {
      styleCache.set(el, computed);
    }
    return computed;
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

  const isElementVisible = (
    el: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): boolean => {
    try {
      if (isNonElementNode(el) || isNodeDetached(el)) {
        return false;
      }
      try {
        const start = el as { readonly closest?: (selector: string) => unknown };
        if (typeof start.closest === 'function' && start.closest('[hidden]') != null) {
          return false;
        }
      } catch {
        // Fall back to explicit ancestor walk when closest() throws on stub/Proxy nodes.
      }
      let cur: unknown = el;
      let depth = 0;
      const seen = new Set<unknown>();
      const chain: unknown[] = [];
      // Pass 1 (pure DOM / inline styles): reject hidden backdrops/ancestors without calling getComputedStyle
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (isNonElementNode(cur) || seen.has(cur)) {
          break;
        }
        seen.add(cur);
        depth += 1;
        const candidate = cur as {
          readonly hidden?: unknown;
          readonly getAttribute?: (name: string) => unknown;
          readonly style?: unknown;
        };
        try {
          if (candidate.hidden === true) {
            return false;
          }
        } catch {
          // Ignore throwing hidden getter on restricted stubs.
        }
        try {
          if (typeof candidate.getAttribute === 'function') {
            const ariaHidden = candidate.getAttribute('aria-hidden');
            if (typeof ariaHidden === 'string' && ariaHidden.trim().toLowerCase() === 'true') {
              return false;
            }
            const hiddenAttr = candidate.getAttribute('hidden');
            if (hiddenAttr !== null && hiddenAttr !== undefined) {
              return false;
            }
          }
        } catch {
          // Ignore throwing getAttribute() on restricted stubs.
        }
        let inlineStyle: unknown = null;
        try {
          inlineStyle = candidate.style ?? null;
        } catch {
          inlineStyle = null;
        }
        if (
          isHiddenDisplay(readStylePropSafe(inlineStyle, 'display')) ||
          isHiddenVisibility(readStylePropSafe(inlineStyle, 'visibility'))
        ) {
          return false;
        }
        chain.push(cur);
        cur = getNextParent(cur);
      }
      // Pass 2 (computed styles): only consult getComputedStyle when no ancestor is DOM/inline-hidden
      for (let i = 0; i < chain.length; i += 1) {
        const computed = getComputedStyleCached(chain[i], styleCache);
        if (
          computed !== null &&
          (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
            isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
        ) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const parseEffectiveZIndex = (raw: unknown): number | null => {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw : null;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed.toLowerCase() === 'auto') {
        return null;
      }
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  };

  const getEffectiveZIndex = (
    el: unknown,
    stopBoundary: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): number | null => {
    try {
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      const seen = new Set<unknown>();
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (
          (stopBoundary !== null && stopBoundary !== undefined && cur === stopBoundary) ||
          isNonElementNode(cur) ||
          seen.has(cur)
        ) {
          break;
        }
        seen.add(cur);
        depth += 1;
        let inlineStyle: unknown = null;
        try {
          inlineStyle = (cur as { readonly style?: unknown }).style ?? null;
        } catch {
          inlineStyle = null;
        }
        let parsed = parseEffectiveZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        if (parsed === null) {
          const computed = getComputedStyleCached(cur, styleCache);
          if (computed !== null) {
            parsed = parseEffectiveZIndex(readStylePropSafe(computed, 'zIndex'));
          }
        }
        if (parsed !== null) {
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
      if (isNonElementNode(a) || isNonElementNode(b)) {
        return null;
      }
      const ancestors = new Set<unknown>();
      let curA: unknown = a;
      let depthA = 0;
      while (curA !== null && curA !== undefined && typeof curA === 'object' && depthA < 32) {
        if (isNonElementNode(curA) || ancestors.has(curA)) {
          break;
        }
        ancestors.add(curA);
        depthA += 1;
        curA = getNextParent(curA);
      }
      let curB: unknown = b;
      let depthB = 0;
      const seenB = new Set<unknown>();
      while (curB !== null && curB !== undefined && typeof curB === 'object' && depthB < 32) {
        if (isNonElementNode(curB) || seenB.has(curB)) {
          break;
        }
        if (ancestors.has(curB)) {
          return curB;
        }
        seenB.add(curB);
        depthB += 1;
        curB = getNextParent(curB);
      }
      return null;
    } catch {
      return null;
    }
  };

  function hasHigherOpenDialog(allowSameZEarlierActive = false): boolean {
    try {
      const styleCache = new Map<unknown, CSSStyleDeclaration | null>();
      const active = getActiveElementSafe();
      let activeDialog: HTMLElement | null = null;
      if (active !== null && typeof active === 'object') {
        try {
          const closestFn = (active as { readonly closest?: (selector: string) => unknown }).closest;
          if (typeof closestFn === 'function') {
            activeDialog =
              ((closestFn.call(active, '[role="dialog"]') as HTMLElement | null | undefined) ??
                null);
          }
        } catch {
          activeDialog = null;
        }
      }

      const compareAgainstDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): { readonly selfZ: number; readonly otherZ: number } => {
        const stopBoundary = findLowestCommonAncestor(card, other) ?? fallbackBoundary;
        return {
          selfZ: getEffectiveZIndex(card, stopBoundary, styleCache) ?? 0,
          otherZ: getEffectiveZIndex(other, stopBoundary, styleCache) ?? 0,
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
        let dialogs: ArrayLike<Element> | null = null;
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
        let dialogCount = 0;
        try {
          const rawLen = dialogs.length;
          dialogCount =
            typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
              ? Math.min(Math.floor(rawLen), 1024)
              : 0;
        } catch {
          dialogCount = 0;
        }
        let selfIdx = -1;
        let activeDialogIdx = -1;
        const snapshot: Array<HTMLElement | undefined> = [];
        for (let i = 0; i < dialogCount; i += 1) {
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
          if (dlg === card) {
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
        typeof document !== 'undefined' ? scanDialogList(document, null) : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : scanDialogList(container, container);

      if (scan !== null && scan.foundSelf) {
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === card || !isElementVisible(dlg, styleCache)) {
            continue;
          }
          const { selfZ, otherZ } = compareAgainstDialog(dlg, scan.boundary);
          if (otherZ > selfZ || (otherZ === selfZ && i > scan.selfIdx)) {
            return true;
          }
        }
        if (
          activeDialog !== null &&
          activeDialog !== card &&
          scan.activeDialogIdx < 0 &&
          isElementVisible(activeDialog, styleCache)
        ) {
          const { selfZ, otherZ } = compareAgainstDialog(activeDialog, null);
          return allowSameZEarlierActive ? otherZ >= selfZ : otherZ > selfZ;
        }
        return false;
      }

      if (
        activeDialog !== null &&
        activeDialog !== card &&
        isElementVisible(activeDialog, styleCache)
      ) {
        const { selfZ, otherZ } = compareAgainstDialog(activeDialog, null);
        return allowSameZEarlierActive ? otherZ >= selfZ : otherZ > selfZ;
      }
      return false;
    } catch {
      return false;
    }
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    let isBackdropHidden = false;
    try {
      isBackdropHidden = Boolean(backdrop.hidden);
    } catch {
      isBackdropHidden = false;
    }
    if (!openState || destroyed || isBackdropHidden) {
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
    const key = event.key ?? '';
    const code = event.code ?? '';
    if (key !== 'Tab' && code !== 'Tab') {
      return;
    }
    if (hasHigherOpenDialog(true)) {
      return;
    }
    const active = getActiveElementSafe();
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
      focusElementSafely(card);
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const activeIndex = focusables.indexOf(active as HTMLButtonElement);
    const insideModal = activeIndex >= 0 || active === card;
    let targetBtn: HTMLButtonElement | null = null;
    if (event.shiftKey) {
      if (!insideModal || active === first || active === card) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(last);
        targetBtn = last;
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        targetBtn = focusables[activeIndex - 1] ?? null;
      }
    } else if (!insideModal || active === last) {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      focusElementSafely(first);
      targetBtn = first;
    } else {
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      targetBtn = active === card ? first : (focusables[activeIndex + 1] ?? null);
    }
    if (targetBtn !== null && (focusables.length > 1 || targetBtn !== active)) {
      callSettlementHandler(handlers, 'onUiSound', 'focus');
    }
  };

  baseCampBtn.addEventListener('click', onBaseCampClick);
  restartBtn.addEventListener('click', onRestartClick);
  codexBtn.addEventListener('click', onCodexClick);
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

  interface PendingSpriteBake {
    readonly canvas: HTMLCanvasElement;
    readonly speciesId: string;
    readonly clan: Parameters<typeof drawMiniSprite>[2];
    readonly element: Parameters<typeof drawMiniSprite>[3];
    readonly isBoss: boolean;
  }
  const boundCanvases: PendingSpriteBake[] = [];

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
    callSettlementHandler(handlers, 'onCardReveal', item.index, item.speciesId);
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
      callSettlementHandler(handlers, 'onUnlockHighlight', count);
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

  const SETTLEMENT_SPRITE_BATCH_SIZE = 2;
  const pendingSpriteBakes: PendingSpriteBake[] = [];
  let pendingSpriteBakeRafId: number | null = null;
  let spriteBakeSessionId = 0;
  let pendingFocusRafId: number | null = null;
  let focusSessionId = 0;

  function cancelPendingSpriteBakes(): void {
    spriteBakeSessionId += 1;
    pendingSpriteBakes.length = 0;
    const rafId = pendingSpriteBakeRafId;
    pendingSpriteBakeRafId = null;
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort sprite bake rAF teardown.
      }
    }
  }

  function cancelPendingFocusRaf(): void {
    focusSessionId += 1;
    const rafId = pendingFocusRafId;
    pendingFocusRafId = null;
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort focus rAF teardown.
      }
    }
  }

  function schedulePendingSpriteBakeDrain(sessionId: number): void {
    if (pendingSpriteBakes.length === 0 || pendingSpriteBakeRafId !== null) {
      return;
    }
    const raf =
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : null;
    if (raf === null) {
      while (pendingSpriteBakes.length > 0) {
        const next = pendingSpriteBakes.shift()!;
        drawMiniSprite(next.canvas, next.speciesId, next.clan, next.element, next.isBoss);
      }
      return;
    }
    let ranSync = false;
    try {
      const id = raf(() => {
        ranSync = true;
        pendingSpriteBakeRafId = null;
        if (destroyed || !openState || sessionId !== spriteBakeSessionId) {
          pendingSpriteBakes.length = 0;
          return;
        }
        let painted = 0;
        while (painted < SETTLEMENT_SPRITE_BATCH_SIZE && pendingSpriteBakes.length > 0) {
          const next = pendingSpriteBakes.shift()!;
          drawMiniSprite(next.canvas, next.speciesId, next.clan, next.element, next.isBoss);
          painted += 1;
        }
        if (pendingSpriteBakes.length > 0) {
          schedulePendingSpriteBakeDrain(sessionId);
        }
      });
      if (!ranSync) {
        pendingSpriteBakeRafId = id;
      }
    } catch {
      pendingSpriteBakeRafId = null;
      while (pendingSpriteBakes.length > 0) {
        const next = pendingSpriteBakes.shift()!;
        drawMiniSprite(next.canvas, next.speciesId, next.clan, next.element, next.isBoss);
      }
    }
  }

  function focusPrimarySettlementControl(): void {
    if (!baseCampBtn.hidden && !baseCampBtn.disabled) {
      focusElementSafely(baseCampBtn);
    } else if (!restartBtn.disabled) {
      focusElementSafely(restartBtn);
    } else if (!codexBtn.hidden) {
      focusElementSafely(codexBtn);
    } else {
      focusElementSafely(card);
    }
  }

  function clearBoundList(): void {
    clearRevealTimers();
    cancelPendingSpriteBakes();
    revealItems.length = 0;
    for (const item of boundCanvases) {
      try {
        item.canvas.width = 0;
        item.canvas.height = 0;
      } catch {
        // Ignore read-only canvas dimension stubs during teardown.
      }
    }
    boundCanvases.length = 0;
    replaceElementChildren(boundList, []);
    safeSetAttr(boundSection, 'data-bound-count', '0');
    safeSetAttr(boundList, 'data-bound-count', '0');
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
    if (!isSafeRecord(settlement)) {
      if (
        !wasOpen &&
        lastRenderSignature === null &&
        lastBoundSignature === null &&
        revealTimers.length === 0 &&
        boundCanvases.length === 0 &&
        pendingFocusRafId === null &&
        pendingSpriteBakeRafId === null &&
        pendingSpriteBakes.length === 0 &&
        backdrop.hidden
      ) {
        return;
      }
      openState = false;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      if (!nextHook.hidden) {
        nextHook.hidden = true;
      }
      if (nextHook.textContent !== '') {
        nextHook.textContent = '';
      }
      if (!postmortemEl.hidden) {
        postmortemEl.hidden = true;
      }
      if (postmortemEl.textContent !== '') {
        postmortemEl.textContent = '';
      }
      if (!pactStarterNote.hidden) {
        pactStarterNote.hidden = true;
      }
      if (pactStarterNote.textContent !== '') {
        pactStarterNote.textContent = '';
      }
      lastRenderSignature = null;
      lastBoundSignature = null;
      lastBoundBaseSignature = null;
      lastBoundDpr = null;
      unlockHighlightFiredForOpen = false;
      cancelPendingFocusRaf();
      clearBoundList();
      return;
    }

    // Pure pre-write read: inspect sibling dialogs BEFORE any settlement DOM mutation or
    // backdrop.hidden toggle so defeat/victory mount never triggers Write -> Sync-Read FSL.
    const higherOpenOnEnter = !wasOpen && hasHigherOpenDialog(false);

    let signature = '';
    let deferInitialFocus = false;

    try {
      const safeCodex = isSafeRecord(codex) ? (codex as unknown as CodexView) : null;
      const safeOptions = isSafeRecord(options)
        ? (options as unknown as SettlementOverlayUpdateOptions)
        : null;
      const isVictory = settlement.outcome === 'victory';
      const floorReached = safeInt(settlement.floorReached, 1);
      const maxFloor = safeInt(settlement.maxFloor ?? 5, floorReached);
      const turns = safeInt(settlement.turnsElapsed, 0);
      const battlesWon = safeInt(settlement.battlesWon ?? 0, 0);
      const pactsSucc = safeInt(settlement.pactsSucceeded ?? 0, 0);
      const pactsAtt = safeInt(settlement.pactsAttempted ?? 0, 0);
      const relics = safeInt(settlement.relicsCollected, 0);

      const boundCount = safeInt(settlement.codexBoundCount ?? safeCodex?.boundSpeciesCount ?? 0, 0);
      const totalSpecies = Math.max(
        1,
        safeInt(settlement.codexTotalSpecies ?? safeCodex?.totalSpecies ?? 1, 1),
      );
      const rawExplicitDiscovered = settlement.codexDiscoveredCount;
      const hasExplicitDiscovered =
        typeof rawExplicitDiscovered === 'number' && Number.isFinite(rawExplicitDiscovered);
      const discoveredCount = hasExplicitDiscovered
        ? Math.max(boundCount, safeInt(rawExplicitDiscovered, boundCount))
        : Math.max(boundCount, safeInt(safeCodex?.discoveredCount ?? boundCount, boundCount));
      const missingCount = Math.max(0, totalSpecies - boundCount);
      const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
      const rawBonusPct = settlement.nextRunBonusPct ?? safeCodex?.globalBonusPct ?? 0;
      const safeBonusPct =
        typeof rawBonusPct === 'number' && Number.isFinite(rawBonusPct) && rawBonusPct > 0
          ? Math.round(rawBonusPct * 10) / 10
          : 0;
      const formattedBonusPct = Number.isInteger(safeBonusPct)
        ? String(safeBonusPct)
        : safeBonusPct.toFixed(1).replace(/\.0$/, '');
      const dpr = getHiDpiRatio();
      const rawDeathCause = settlement.deathCauseName;
      const deathCause = boundedSettlementTrim(rawDeathCause, 128);
      const bossSpeciesIds = new Set<string>();
      const rawCodexEntries = safeCodex !== null ? safeCodex.entries : null;
      if (isSafeArray(rawCodexEntries)) {
        const codexLimit = safeBoundedLength(rawCodexEntries, MAX_SETTLEMENT_CODEX_SCAN);
        for (let i = 0; i < codexLimit; i += 1) {
          if (!safeHasOwnIndex(rawCodexEntries, i)) continue;
          const ce = rawCodexEntries[i];
          if (!isSafeRecord(ce)) continue;
          const ceHabitat = ce.habitatLabel;
          const isBossEntry =
            ce.rarity === 'boss' ||
            (typeof ceHabitat === 'string' && ceHabitat.length <= 128 && ceHabitat.includes('镇守'));
          if (isBossEntry && typeof ce.speciesId === 'string') {
            const safeCeId = boundedSettlementTrim(ce.speciesId, 128);
            if (safeCeId.length > 0) {
              bossSpeciesIds.add(safeCeId);
            }
          }
        }
      }
      const richBeasts: Array<{
        readonly speciesId: string;
        readonly name: string;
        readonly clan: ClanId | null;
        readonly element: ElementId | null;
        readonly isBoss: boolean;
      }> = [];
      const rawNewlyBoundBeasts = settlement.newlyBoundBeasts;
      if (isSafeArray(rawNewlyBoundBeasts)) {
        const beastLimit = safeBoundedLength(
          rawNewlyBoundBeasts,
          MAX_SETTLEMENT_NEWLY_BOUND_BEASTS,
        );
        for (let i = 0; i < beastLimit; i += 1) {
          if (!safeHasOwnIndex(rawNewlyBoundBeasts, i)) {
            continue;
          }
          const beast = rawNewlyBoundBeasts[i];
          if (!isSafeRecord(beast)) {
            continue;
          }
          const rawBeastName = beast.name;
          if (typeof rawBeastName !== 'string') {
            continue;
          }
          const trimmedName = boundedSettlementTrim(rawBeastName, 128);
          if (trimmedName.length === 0) {
            continue;
          }
          const rawBeastSpeciesId = beast.speciesId;
          const safeSpeciesId = boundedSettlementTrim(rawBeastSpeciesId, 128);
          const beastRec = beast as unknown as Record<string, unknown>;
          const isBoss =
            beastRec.isBoss === true ||
            beastRec.rarity === 'boss' ||
            (safeSpeciesId.length > 0 && bossSpeciesIds.has(safeSpeciesId));
          richBeasts.push({
            speciesId: safeSpeciesId,
            name: trimmedName,
            clan: resolveSafeClanId(beast.clan),
            element: resolveSafeElementId(beast.element),
            isBoss,
          });
        }
      }
      const fallbackNames: string[] = [];
      const rawNewlyBoundSpecies = settlement.newlyBoundSpecies;
      if (isSafeArray(rawNewlyBoundSpecies)) {
        const speciesLimit = safeBoundedLength(
          rawNewlyBoundSpecies,
          MAX_SETTLEMENT_NEWLY_BOUND_SPECIES,
        );
        for (let i = 0; i < speciesLimit; i += 1) {
          if (!safeHasOwnIndex(rawNewlyBoundSpecies, i)) {
            continue;
          }
          const name = rawNewlyBoundSpecies[i];
          if (typeof name !== 'string') {
            continue;
          }
          const trimmed = boundedSettlementTrim(name, 128);
          if (trimmed.length > 0) {
            fallbackNames.push(trimmed);
          }
        }
      }
      const rawNextTarget = safeCodex?.nextTarget;
      const safeNextTarget = isSafeRecord(rawNextTarget) ? rawNextTarget : null;
      const rawNextTargetHint = settlement.nextTargetHint;
      const rawNextTargetSummary = safeNextTarget !== null ? safeNextTarget.summary : undefined;
      const baseHintText =
        typeof rawNextTargetHint === 'string'
          ? boundedSettlementTrim(rawNextTargetHint, MAX_SETTLEMENT_STR_LEN)
          : typeof rawNextTargetSummary === 'string'
            ? boundedSettlementTrim(rawNextTargetSummary, MAX_SETTLEMENT_STR_LEN)
            : '';
      const hintText = enrichStarterUnlockNextHint(
        baseHintText,
        safeCodex,
        richBeasts,
        fallbackNames,
      );
      const rawDefeatPostmortem = !isVictory ? settlement.defeatPostmortem : undefined;
      const postmortemText = boundedSettlementTrim(rawDefeatPostmortem, MAX_SETTLEMENT_STR_LEN);
      const reducedMotion = Boolean(safeOptions?.reducedMotion);
      deferInitialFocus = safeOptions?.deferInitialFocus === true;
      const immediateReveal = isPreview || reducedMotion || typeof window === 'undefined';
      const baseCampDisabled = isPreview || !hasBaseCamp;
      const restartDisabled = isPreview || safeSettlementHandler(handlers, 'onRestartRun') === undefined;
      const codexHidden = safeSettlementHandler(handlers, 'onOpenCodex') === undefined;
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
      const rawNextRunBonusLabel = settlement.nextRunBonusLabel;
      const bonusLabel =
        boundedSettlementTrim(rawNextRunBonusLabel, 256) ||
        (safeBonusPct > 0 ? `+${formattedBonusPct}%` : '+0%');
      const rawRunBonusDeltaLabel = settlement.runBonusDeltaLabel;
      const deltaLabel = boundedSettlementTrim(rawRunBonusDeltaLabel, 256);
      const rawNextMilestoneLabel = settlement.nextMilestoneLabel;
      const milestoneLabel = boundedSettlementTrim(rawNextMilestoneLabel, 256);
      const carryoverLines: string[] = [];
      const rawCarryoverBullets = settlement.carryoverBullets;
      if (isSafeArray(rawCarryoverBullets)) {
        const bulletLimit = safeBoundedLength(
          rawCarryoverBullets,
          MAX_SETTLEMENT_CARRYOVER_BULLETS,
        );
        for (let i = 0; i < bulletLimit && carryoverLines.length < 3; i += 1) {
          if (!safeHasOwnIndex(rawCarryoverBullets, i)) {
            continue;
          }
          const line = rawCarryoverBullets[i];
          if (typeof line !== 'string') {
            continue;
          }
          const trimmed = boundedSettlementTrim(line, MAX_SETTLEMENT_STR_LEN);
          if (trimmed.length > 0) {
            carryoverLines.push(trimmed);
          }
        }
      }

      const unlockTitles: string[] = [];
      const rawUnlockTitles = safeOptions?.unlockNoticeTitles;
      if (isSafeArray(rawUnlockTitles)) {
        const titleLimit = safeBoundedLength(
          rawUnlockTitles,
          MAX_SETTLEMENT_UNLOCK_NOTICE_TITLES,
        );
        for (let i = 0; i < titleLimit; i += 1) {
          if (!safeHasOwnIndex(rawUnlockTitles, i)) {
            continue;
          }
          const title = rawUnlockTitles[i];
          if (typeof title !== 'string') {
            continue;
          }
          const trimmed = boundedSettlementTrim(title, 256);
          if (trimmed.length > 0) {
            unlockTitles.push(trimmed);
          }
        }
      }
      let boundBaseSignature =
        `${isVictory ? 'V' : 'D'}${SIG_FIELD}${floorReached}${SIG_FIELD}${turns}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${starterNewlyBound}${SIG_FIELD}${pactsSucc}` +
        `${SIG_GROUP}${unlockTitles.length}`;
      for (let i = 0; i < unlockTitles.length; i += 1) {
        boundBaseSignature += `${SIG_FIELD}${unlockTitles[i]!}`;
      }
      boundBaseSignature += `${SIG_GROUP}${richBeasts.length}`;
      for (let i = 0; i < richBeasts.length; i += 1) {
        const b = richBeasts[i]!;
        boundBaseSignature += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${b.name}${SIG_FIELD}${b.clan ?? ''}${SIG_FIELD}${b.element ?? ''}${SIG_FIELD}${b.isBoss ? '1' : '0'}`;
      }
      boundBaseSignature += `${SIG_GROUP}${fallbackNames.length}`;
      for (let i = 0; i < fallbackNames.length; i += 1) {
        boundBaseSignature += `${SIG_FIELD}${fallbackNames[i]!}`;
      }
      const boundSignature = `${boundBaseSignature}${SIG_FIELD}${dpr}`;

      signature =
        `${isVictory ? 'V' : 'D'}${SIG_FIELD}${floorReached}${SIG_FIELD}${maxFloor}${SIG_FIELD}${turns}` +
        `${SIG_FIELD}${battlesWon}${SIG_FIELD}${pactsSucc}${SIG_FIELD}${pactsAtt}${SIG_FIELD}${relics}` +
        `${SIG_FIELD}${boundCount}${SIG_FIELD}${prevBoundCount}${SIG_FIELD}${hasExplicitDiscovered ? discoveredCount : ''}${SIG_FIELD}${totalSpecies}` +
        `${SIG_FIELD}${safeBonusPct}${SIG_FIELD}${bonusLabel}${SIG_FIELD}${deltaLabel}${SIG_FIELD}${milestoneLabel}` +
        `${SIG_FIELD}${deathCause}${SIG_FIELD}${hintText}${SIG_FIELD}${postmortemText}` +
        `${SIG_FIELD}${baseCampDisabled ? '1' : '0'}${SIG_FIELD}${restartDisabled ? '1' : '0'}` +
        `${SIG_FIELD}${codexHidden ? '1' : '0'}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${reducedMotion ? '1' : '0'}${SIG_FIELD}${dpr}` +
        `${SIG_GROUP}${carryoverLines.length}`;
      for (let i = 0; i < carryoverLines.length; i += 1) {
        signature += `${SIG_FIELD}${carryoverLines[i]!}`;
      }
      signature += `${SIG_GROUP}${boundSignature}`;

      if (wasOpen && signature === lastRenderSignature) {
        if (backdrop.hidden) {
          backdrop.hidden = false;
        }
        openState = true;
        return;
      }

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

    subtitleEl.textContent = isVictory
      ? '所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。'
      : '你的兽谱收录与全局共鸣已永久保留——下一夜开局即继承全部共鸣加成。';

    floorVal.textContent = `第 ${floorReached}/${maxFloor} 层`;
    floorSub.textContent = `行走 ${turns} 步 · 胜 ${battlesWon} 战`;

    pactVal.textContent = `结契 ${pactsSucc}/${pactsAtt}`;
    pactSub.textContent = `新入谱 ${newlyBoundCount} 种 · 遗物 ${relics} 件`;
    const starterNoteText =
      starterNewlyBound > 0 ? `含首发首次入谱 +${starterNewlyBound}（共 +${totalCodexDelta}）` : '';
    if (starterNoteText.length > 0) {
      if (pactStarterNote.textContent !== starterNoteText) {
        pactStarterNote.textContent = starterNoteText;
      }
      if (pactStarterNote.hidden) {
        pactStarterNote.hidden = false;
      }
    } else {
      if (!pactStarterNote.hidden) {
        pactStarterNote.hidden = true;
      }
      if (pactStarterNote.textContent !== '') {
        pactStarterNote.textContent = '';
      }
    }
    const pactSubDetail =
      starterNewlyBound > 0
        ? `本局野生结契新入谱 ${newlyBoundCount} 种（另含首发首次入谱 ${starterNewlyBound} 种，共 +${totalCodexDelta} 种）· 遗物 ${relics} 件`
        : '';
    pactSub.title = pactSubDetail;
    if (pactSubDetail.length > 0) {
      safeSetAttr(pactSub, 'aria-label', pactSubDetail);
    } else {
      try {
        pactSub.removeAttribute?.('aria-label');
      } catch {
        // Ignore throwing removeAttribute on minimal DOM stubs.
      }
    }

    const headlineBonusLabel = formatSettlementBonusHeadline(bonusLabel);
    const fullPowerLabel =
      deltaLabel.length > 0
        ? `共鸣 ${bonusLabel}（${deltaLabel}${starterSuffix}）`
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
    const barStyle = getWritableStyle(powerBarFill);
    if (barStyle !== null) {
      try {
        barStyle.width = `${completionPct}%`;
      } catch {
        // Ignore restricted/read-only style stubs.
      }
    }
    if (hasExplicitDiscovered && totalCodexDelta > 0 && starterNewlyBound > 0) {
      powerSub.textContent = '';
      replaceElementChildren(powerSub, []);
      powerSub.appendChild(
        createEl(
          'span',
          undefined,
          `已结契 ${prevBoundCount}/${totalSpecies} → ${boundCount}/${totalSpecies}`,
        ),
      );
      const deltaClause = createEl('span', 'nc-settlement-sub-clause');
      deltaClause.appendChild(createEl('span', undefined, `（+${totalCodexDelta}，`));
      deltaClause.appendChild(
        createEl('span', 'nc-nowrap', `含首发首次入谱 ${starterNewlyBound} 种）`),
      );
      powerSub.appendChild(deltaClause);
      const discoveredClause = createEl('span', 'nc-settlement-sub-clause');
      discoveredClause.appendChild(createEl('span', undefined, '· '));
      discoveredClause.appendChild(
        createEl('span', 'nc-nowrap', `已目击 ${discoveredCount}/${totalSpecies}`),
      );
      powerSub.appendChild(discoveredClause);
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
    replaceElementChildren(growthList, []);
    let growthCount = 0;
    for (const line of bullets.slice(0, 3)) {
      const trimmed = boundedSettlementTrim(line, MAX_SETTLEMENT_STR_LEN);
      if (trimmed.length > 0) {
        const li = createEl('li', 'nc-settlement-growth-item');
        const capMatch =
          trimmed.length <= 256
            ? /(?:（满谱)?上限\s{0,4}[+-]?\d{1,4}(?:\.\d{1,2})?%\)?）?/.exec(trimmed)
            : null;
        if (capMatch !== null) {
          if (capMatch.index > 0) {
            li.appendChild(createEl('span', undefined, trimmed.slice(0, capMatch.index)));
          }
          li.appendChild(createEl('span', 'nc-nowrap', capMatch[0]));
          const afterIdx = capMatch.index + capMatch[0].length;
          if (afterIdx < trimmed.length) {
            li.appendChild(createEl('span', undefined, trimmed.slice(afterIdx)));
          }
        } else {
          li.textContent = trimmed;
        }
        growthList.appendChild(li);
        growthCount += 1;
      }
    }
    growthBox.hidden = growthCount === 0;

    // Newly bound beasts list + staggered one-by-one card flip + "叮" unlock highlight
    if (boundSignature !== lastBoundSignature) {
      if (boundBaseSignature === lastBoundBaseSignature && lastBoundDpr !== dpr) {
        // R69-B9Q ([R171-2]): DPR-only change redraws mounted portraits in place without re-firing reveal callbacks
        lastBoundSignature = boundSignature;
        lastBoundDpr = dpr;
        cancelPendingSpriteBakes();
        for (let i = 0; i < boundCanvases.length; i += 1) {
          const item = boundCanvases[i]!;
          drawMiniSprite(item.canvas, item.speciesId, item.clan, item.element, item.isBoss);
        }
        if (immediateReveal && revealTimers.length > 0) {
          clearRevealTimers();
          for (const item of revealItems) {
            revealItem(item);
          }
          promoteUnlockBanner();
        }
      } else {
      lastBoundSignature = boundSignature;
      lastBoundBaseSignature = boundBaseSignature;
      lastBoundDpr = dpr;
      unlockHighlightFiredForOpen = false;
      clearBoundList();
      const sessionId = revealSessionId;
      let displayedCardCount = 0;
      let visualBoundItemCount = 0;

      if (richBeasts.length > 0) {
        boundHead.textContent =
          starterNewlyBound > 0
            ? `本局野生新契之兽（+${richBeasts.length} 种，另含首发首次入谱 ${starterNewlyBound} 种）`
            : `本局新入谱之兽（+${richBeasts.length} 种，永久保留）`;
        const shownBeasts = richBeasts.slice(0, 6);
        displayedCardCount = shownBeasts.length;
        visualBoundItemCount = shownBeasts.length + (richBeasts.length > 6 ? 1 : 0);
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
          const spriteStyle = getWritableStyle(sprite);
          if (spriteStyle !== null) {
            try {
              spriteStyle.width = `${SPRITE_SIZES.icon}px`;
              spriteStyle.height = `${SPRITE_SIZES.icon}px`;
            } catch {
              // Ignore read-only/restricted canvas style stubs.
            }
          }
          const resolvedClan = safeClan ?? 'corrode';
          const resolvedElement = safeElement ?? 'metal';
          const spriteMeta: PendingSpriteBake = {
            canvas: sprite,
            speciesId: beast.speciesId,
            clan: resolvedClan,
            element: resolvedElement,
            isBoss: beast.isBoss,
          };
          const shouldDeferSpriteBake = !isPreview && deferInitialFocus;
          if (shouldDeferSpriteBake) {
            pendingSpriteBakes.push(spriteMeta);
          } else {
            drawMiniSprite(sprite, beast.speciesId, resolvedClan, resolvedElement, beast.isBoss);
          }
          boundCanvases.push(spriteMeta);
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
        boundHead.textContent =
          starterNewlyBound > 0
            ? `本局野生新契之兽（+${fallbackNames.length} 种，另含首发首次入谱 ${starterNewlyBound} 种）`
            : `本局新入谱之兽（+${fallbackNames.length} 种，永久保留）`;
        const shownNames = fallbackNames.slice(0, 6);
        displayedCardCount = shownNames.length;
        visualBoundItemCount = shownNames.length + (fallbackNames.length > 6 ? 1 : 0);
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
            pactsSucc > 0
              ? `本局成功结契 ${pactsSucc} 次（均为兽谱已录夜兽，未新增未收录物种）；下局可按 [C] 查尚缺物种出没层，优先对未收录异兽按 [P] 结契以推进兽谱与共鸣。`
              : '战斗中按 [1]/[2]/[3] 切出挂弱夜兽（如苔蚀兽）或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久录进兽谱并提升后续每局全局共鸣。',
          ),
        );
      }

      safeSetAttr(boundSection, 'data-bound-count', String(visualBoundItemCount));
      safeSetAttr(boundList, 'data-bound-count', String(visualBoundItemCount));

      const hasUnlockBanner =
        unlockTitles.length > 0 || newlyBoundCount > 0 || deltaLabel.length > 0;
      if (hasUnlockBanner) {
        const unlockCount =
          unlockTitles.length > 0
            ? unlockTitles.length
            : newlyBoundCount > 0
              ? newlyBoundCount
              : 1;
        const canReturnToBaseCamp = safeSettlementHandler(handlers, 'onReturnToBaseCamp') !== undefined;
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

      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
    } catch (err) {
      openState = false;
      lastRenderSignature = null;
      lastBoundSignature = null;
      lastBoundBaseSignature = null;
      lastBoundDpr = null;
      unlockHighlightFiredForOpen = false;
      try {
        cancelPendingFocusRaf();
      } catch {
        // Ignore focus rAF cancellation errors during rollback.
      }
      try {
        clearBoundList();
      } catch {
        // Ignore bound-list teardown errors during rollback.
      }
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore throwing backdrop.hidden stub during rollback.
      }
      try {
        if (!nextHook.hidden) {
          nextHook.hidden = true;
        }
        if (nextHook.textContent !== '') {
          nextHook.textContent = '';
        }
        if (!postmortemEl.hidden) {
          postmortemEl.hidden = true;
        }
        if (postmortemEl.textContent !== '') {
          postmortemEl.textContent = '';
        }
        if (!pactStarterNote.hidden) {
          pactStarterNote.hidden = true;
        }
        if (pactStarterNote.textContent !== '') {
          pactStarterNote.textContent = '';
        }
      } catch {
        // Ignore throwing DOM stubs during rollback.
      }
      throw err;
    }

    lastRenderSignature = signature;
    openState = true;

    if (pendingSpriteBakes.length > 0) {
      schedulePendingSpriteBakeDrain(spriteBakeSessionId);
    }

    if (!wasOpen && openState && !higherOpenOnEnter) {
      cancelPendingFocusRaf();
      const shouldDeferFocus = !isPreview && deferInitialFocus;
      const raf =
        shouldDeferFocus &&
        typeof window !== 'undefined' &&
        window !== null &&
        typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame.bind(window)
          : null;
      if (raf !== null) {
        const myFocusSession = focusSessionId;
        let ranSync = false;
        try {
          const id = raf(() => {
            ranSync = true;
            pendingFocusRafId = null;
            if (
              destroyed ||
              !openState ||
              myFocusSession !== focusSessionId ||
              hasHigherOpenDialog(false)
            ) {
              return;
            }
            focusPrimarySettlementControl();
          });
          if (!ranSync) {
            pendingFocusRafId = id;
          }
        } catch {
          pendingFocusRafId = null;
          focusPrimarySettlementControl();
        }
      } else {
        focusPrimarySettlementControl();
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
    lastBoundBaseSignature = null;
    lastBoundDpr = null;
    unlockHighlightFiredForOpen = false;
    cancelPendingFocusRaf();
    cancelPendingSpriteBakes();
    if (hasWindowListeners && typeof window !== 'undefined') {
      try {
        if (typeof window.removeEventListener === 'function') {
          window.removeEventListener('keydown', onWindowKeyDown, true);
        }
      } catch {
        // Ignore throwing window.removeEventListener stub.
      }
    }
    try {
      baseCampBtn.removeEventListener?.('click', onBaseCampClick);
    } catch {
      // Ignore throwing stub removeEventListener.
    }
    try {
      restartBtn.removeEventListener?.('click', onRestartClick);
    } catch {
      // Ignore throwing stub removeEventListener.
    }
    try {
      codexBtn.removeEventListener?.('click', onCodexClick);
    } catch {
      // Ignore throwing stub removeEventListener.
    }
    clearBoundList();
    try {
      backdrop.hidden = true;
    } catch {
      // Ignore throwing backdrop.hidden stub.
    }
    try {
      const removeBackdrop = (backdrop as { readonly remove?: () => void }).remove;
      if (typeof removeBackdrop === 'function') {
        removeBackdrop.call(backdrop);
      }
    } catch {
      // Ignore throwing backdrop.remove() and fall back to parentNode.removeChild().
    }
    try {
      const parent = backdrop.parentNode;
      if (
        parent !== null &&
        parent !== undefined &&
        typeof (parent as { readonly removeChild?: (child: Node) => unknown }).removeChild ===
          'function'
      ) {
        parent.removeChild(backdrop);
      }
    } catch {
      // Ignore throwing or missing parentNode.removeChild on restricted DOM stubs.
    }
  }

  return { update, isOpen, destroy };
}
