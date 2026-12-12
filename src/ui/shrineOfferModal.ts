/**
 * Standalone Accessible Shrine Relic Selection Modal (古坛择遗 + 跳过权) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `ShrineOfferView | null` snapshots; zero game logic or state mutation.
 * - Renders 1–3 side-by-side Eastern dark-jade/gold cards showing shortcut badge, category label,
 *   relic name, explicit upside (`▲ 增益`) & downside (`▼ 代价`), plus a clear skip control.
 * - Cleans up every DOM node and event listener deterministically in `destroy()`.
 */

import type { RelicCategory } from '../sim/index';
import { getRelicSynergyTier1BonusSummary } from './liveAdapter';
import type {
  RelicOfferSynergyPreview,
  ShrineOfferOptionView,
  ShrineOfferView,
} from './viewModel';

export interface ShrineOfferModalCallbacks {
  readonly onPick: (index: number) => void;
  readonly onSkip: () => void;
}

export interface ShrineOfferModalController {
  update(offer: ShrineOfferView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

const RELIC_CATEGORY_LABELS: Readonly<Record<RelicCategory, string>> = {
  combat: '战斗遗物',
  dungeon: '行夜遗物',
  pact: '结契遗物',
};

type ShrineOfferSource = 'shrine' | 'elite' | 'boss';

interface ShrineOfferHeaderCopy {
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string;
}

const OFFER_HEADER_COPY: Readonly<Record<ShrineOfferSource, ShrineOfferHeaderCopy>> = {
  shrine: {
    badge: '祭坛启封 · 择一留用',
    title: '古坛择遗',
    subtitle: '每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。',
  },
  elite: {
    badge: '精锐战利 · 择一留用',
    title: '精锐战利择遗',
    subtitle: '击败精锐异兽所得遗物，择一纳入行囊或跳过以保稳妥。',
  },
  boss: {
    badge: '镇守战利 · 择一留用',
    title: '镇守秘藏择遗',
    subtitle: '踏破层中镇守所得秘宝，择一纳入行囊或跳过以保稳妥。',
  },
};

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_SHRINE_OPTIONS = 3;
const MAX_SYNERGY_PREVIEW_SCAN = 16;
const MAX_DISPLAY_SYNERGY_INT = 999_999;
const SKIP_BTN_SUMMARY =
  '按 [0]、[S] 或 [Esc] 跳过本次择遗并关闭界面：不取用任何遗物，直接放弃本次择遗机会且不可重选';

interface ValidShrineOptionEntry {
  readonly optionIndex: number;
  readonly option: ShrineOfferOptionView;
}

function getOwnProp(obj: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key)
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function safeCopy(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? sanitizeControlChars(value) : fallback;
}

function safeCountInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 0;
  }
  return floored >= MAX_DISPLAY_SYNERGY_INT ? MAX_DISPLAY_SYNERGY_INT : floored;
}

function collectValidOptions(raw: unknown): readonly ValidShrineOptionEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const limit = Math.min(MAX_SHRINE_OPTIONS, raw.length);
  const out: ValidShrineOptionEntry[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const item = raw[i];
    if (isPlainRecord(item)) {
      out.push({ optionIndex: i, option: item as unknown as ShrineOfferOptionView });
    }
  }
  return out;
}

function collectBoundedValidPreviews(raw: unknown): readonly RelicOfferSynergyPreview[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const limit = Math.min(MAX_SYNERGY_PREVIEW_SCAN, raw.length);
  const out: RelicOfferSynergyPreview[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const item = raw[i];
    if (isPlainRecord(item)) {
      out.push(item as unknown as RelicOfferSynergyPreview);
    }
  }
  return out;
}

function formatSlotKeyHint(validEntries: readonly ValidShrineOptionEntry[]): string {
  if (validEntries.length === 1) {
    return `[${validEntries[0]!.optionIndex + 1}]`;
  }
  if (
    validEntries.length === 3 &&
    validEntries[0]!.optionIndex === 0 &&
    validEntries[1]!.optionIndex === 1 &&
    validEntries[2]!.optionIndex === 2
  ) {
    return '[1/2/3]';
  }
  return validEntries.map((entry) => `[${entry.optionIndex + 1}]`).join('/');
}

export function resolveShrineDecisionAdvice(
  offer: ShrineOfferView | null | undefined,
): string {
  if (!isPlainRecord(offer)) {
    return '';
  }
  const validEntries = collectValidOptions(getOwnProp(offer, 'options'));
  if (validEntries.length === 0) {
    return '';
  }

  const tier2Slots: string[] = [];
  const tier1Slots: string[] = [];
  for (let i = 0; i < validEntries.length; i += 1) {
    const entry = validEntries[i]!;
    const slotLabel = `[${entry.optionIndex + 1}]`;
    const previews = collectBoundedValidPreviews(getOwnProp(entry.option, 'synergyPreviews'));
    let activatesTier2 = false;
    let activatesTier1 = false;
    for (let j = 0; j < previews.length; j += 1) {
      const preview = previews[j]!;
      const willActivateTier = getOwnProp(preview, 'willActivateTier');
      if (willActivateTier === 2) {
        activatesTier2 = true;
      } else if (willActivateTier === 1) {
        activatesTier1 = true;
      }
    }
    if (activatesTier2) {
      tier2Slots.push(slotLabel);
    } else if (activatesTier1) {
      tier1Slots.push(slotLabel);
    }
  }

  if (tier2Slots.length === 1) {
    return `建议：按 ${tier2Slots[0]} 可即刻升格极鸣共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。`;
  }
  if (tier2Slots.length >= 2) {
    return `建议：${tier2Slots.join('/')} 皆可升格极鸣，先比「▼ 代价」择一，不合用按 [0] 跳过。`;
  }
  if (tier1Slots.length === 1) {
    return `建议：按 ${tier1Slots[0]} 可即刻激活遗物共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。`;
  }
  if (tier1Slots.length >= 2) {
    return `建议：${tier1Slots.join('/')} 皆可激活共鸣，先比「▼ 代价」择一，不合用按 [0] 跳过。`;
  }

  const keyHint = formatSlotKeyHint(validEntries);
  const rawSource = getOwnProp(offer, 'source');
  if (rawSource === 'boss') {
    return `建议：镇守秘藏收益高，先看「▼ 代价」按 ${keyHint} 择契合者，代价相冲按 [0] 跳过。`;
  }
  if (rawSource === 'elite') {
    return `建议：精锐战利择一留用，先看「▼ 代价」按 ${keyHint} 补强战力，代价相冲按 [0] 跳过。`;
  }
  return `建议：每件遗物皆含正反效果，先看「▼ 代价」按 ${keyHint} 择取，代价相冲按 [0] 跳过。`;
}

interface FocusableLike {
  focus?: () => void;
  readonly isConnected?: boolean;
}

function isFocusableLike(value: unknown): value is FocusableLike {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLElement === 'function') {
    return value instanceof HTMLElement;
  }
  return typeof (value as { readonly focus?: unknown }).focus === 'function';
}

function safeSetAttr(el: Element | null | undefined, name: string, value: string): void {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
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

function setElementClassFlag(el: HTMLElement, token: string, enabled: boolean): void {
  const list = (el as { readonly classList?: DOMTokenList }).classList;
  if (list && typeof list.toggle === 'function') {
    list.toggle(token, enabled);
    return;
  }
  const tokens = (typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean);
  const idx = tokens.indexOf(token);
  if (enabled && idx < 0) {
    tokens.push(token);
    el.className = tokens.join(' ');
  } else if (!enabled && idx >= 0) {
    tokens.splice(idx, 1);
    el.className = tokens.join(' ');
  }
}

let nextShrineModalTitleId = 1;

export function mountShrineOfferModal(
  container: HTMLElement,
  callbacks: ShrineOfferModalCallbacks,
): ShrineOfferModalController {
  let destroyed = false;
  let openState = false;
  let compactState = false;
  let lastRenderSignature: string | null = null;
  let cardListenerCleanups: (() => void)[] = [];
  let currentCardButtons: HTMLButtonElement[] = [];
  let currentOptionIndices = new Set<number>();
  let previouslyFocused: FocusableLike | null = null;

  const syncCompactClass = (compact: boolean): void => {
    if (compact === compactState) {
      return;
    }
    compactState = compact;
    setElementClassFlag(dialog, 'nc-shrine-modal--compact', compact);
  };

  const restoreFocus = (): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  };

  const clearCardListeners = (): void => {
    for (const cleanup of cardListenerCleanups) {
      cleanup();
    }
    cardListenerCleanups = [];
    currentCardButtons = [];
    currentOptionIndices.clear();
  };

  const getModalFocusables = (): readonly HTMLButtonElement[] => {
    const out: HTMLButtonElement[] = [];
    for (const btn of currentCardButtons) {
      if (!btn.disabled && !btn.hidden) {
        out.push(btn);
      }
    }
    if (!skipBtn.disabled && !skipBtn.hidden) {
      out.push(skipBtn);
    }
    return out;
  };

  const backdrop = createEl('div', 'nc-shrine-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-shrine-title-${nextShrineModalTitleId++}`;
  const dialog = createEl('section', 'nc-shrine-modal nc-panel-frame');
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);

  const header = createEl('header', 'nc-shrine-header');
  const badge = createEl('span', 'nc-shrine-badge', '祭坛启封 · 择一留用');
  const titleEl = createEl('h2', 'nc-shrine-title', '古坛择遗');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-shrine-subtitle',
    '每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。',
  );
  const adviceEl = createEl('p', 'nc-shrine-advice', '');
  adviceEl.hidden = true;
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
  header.appendChild(adviceEl);
  dialog.appendChild(header);

  const cardsRow = createEl('div', 'nc-shrine-cards');
  dialog.appendChild(cardsRow);

  const footer = createEl('footer', 'nc-shrine-actions');
  const skipBtn = createEl(
    'button',
    'nc-btn nc-shrine-skip-btn',
    '[0] / [S] / [Esc] 暂不取用（跳过）',
  );
  skipBtn.type = 'button';
  skipBtn.title = SKIP_BTN_SUMMARY;
  safeSetAttr(skipBtn, 'aria-label', SKIP_BTN_SUMMARY);
  footer.appendChild(skipBtn);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);

  const onSkipClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    skipBtn.blur?.();
    callbacks.onSkip();
  };

  function isEditableEventTarget(target: EventTarget | null): boolean {
    if (target === null || typeof target !== 'object') {
      return false;
    }
    const el = target as { tagName?: string; isContentEditable?: boolean };
    if (el.isContentEditable === true) {
      return true;
    }
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function hasHigherOpenDialog(): boolean {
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
        const hiddenAncestor =
          typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
    }
    return false;
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || event.defaultPrevented) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (isEditableEventTarget(event.target) || hasHigherOpenDialog()) {
      return;
    }

    const code = event.code ?? '';
    const key = event.key ?? '';

    if (key === 'Tab' || code === 'Tab') {
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        dialog.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const activeIndex = focusables.indexOf(active as HTMLButtonElement);
      const insideModal = activeIndex >= 0 || active === dialog;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === dialog) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          last.focus?.();
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        first.focus?.();
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
      }
      return;
    }

    if ((code === 'Digit1' || code === 'Numpad1' || key === '1') && currentOptionIndices.has(0)) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        callbacks.onPick(0);
      }
      return;
    }
    if ((code === 'Digit2' || code === 'Numpad2' || key === '2') && currentOptionIndices.has(1)) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        callbacks.onPick(1);
      }
      return;
    }
    if ((code === 'Digit3' || code === 'Numpad3' || key === '3') && currentOptionIndices.has(2)) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        callbacks.onPick(2);
      }
      return;
    }
    if (
      code === 'Digit0' ||
      code === 'Numpad0' ||
      key === '0' ||
      code === 'KeyS' ||
      key === 's' ||
      key === 'S' ||
      code === 'Escape' ||
      key === 'Escape'
    ) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        callbacks.onSkip();
      }
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  skipBtn.addEventListener?.('click', onSkipClick);
  container.appendChild(backdrop);

  function update(offer: ShrineOfferView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const validEntries = isPlainRecord(offer) ? collectValidOptions(getOwnProp(offer, 'options')) : [];
    if (!isPlainRecord(offer) || validEntries.length === 0) {
      if (openState || lastRenderSignature !== null) {
        clearCardListeners();
        safeClearChildren(cardsRow);
      }
      openState = false;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      if (adviceEl.textContent !== '') {
        adviceEl.textContent = '';
      }
      if (!adviceEl.hidden) {
        adviceEl.hidden = true;
      }
      syncCompactClass(false);
      lastRenderSignature = null;
      if (wasOpen) {
        restoreFocus();
      }
      return;
    }

    const rawSource = getOwnProp(offer, 'source') ?? 'shrine';
    const source: ShrineOfferSource =
      rawSource === 'elite' || rawSource === 'boss' ? rawSource : 'shrine';

    const adviceText = resolveShrineDecisionAdvice(offer);
    const optionCount = validEntries.length;
    const safeShrineId = safeCopy(getOwnProp(offer, 'shrineId'));
    let signature = `${safeShrineId}${SIG_FIELD}${source}${SIG_FIELD}${sanitizeControlChars(adviceText)}${SIG_RECORD}${optionCount}`;
    for (let i = 0; i < validEntries.length; i += 1) {
      const { optionIndex, option: opt } = validEntries[i]!;
      const optId = safeCopy(getOwnProp(opt, 'id'));
      const optName = safeCopy(getOwnProp(opt, 'name'), '古遗物');
      const optCat = safeCopy(getOwnProp(opt, 'category'), 'combat');
      const optUpside = safeCopy(getOwnProp(opt, 'upside'));
      const optDownside = safeCopy(getOwnProp(opt, 'downside'));
      signature += `${SIG_RECORD}${optionIndex}${SIG_FIELD}${optId}${SIG_FIELD}${optName}${SIG_FIELD}${optCat}${SIG_FIELD}${optUpside}${SIG_FIELD}${optDownside}`;
      const previews = collectBoundedValidPreviews(getOwnProp(opt, 'synergyPreviews'));
      signature += `${SIG_FIELD}${previews.length}`;
      for (let j = 0; j < previews.length; j += 1) {
        const preview = previews[j]!;
        const sigTag = safeCopy(getOwnProp(preview, 'tag'));
        const sigTagLabel = safeCopy(getOwnProp(preview, 'tagLabel'), '共鸣');
        const rawActTier = getOwnProp(preview, 'willActivateTier');
        const sigActTier = rawActTier === 2 ? 2 : rawActTier === 1 ? 1 : 0;
        const rawNextTier = getOwnProp(preview, 'nextTier');
        const sigNextTier =
          rawNextTier === 0 || rawNextTier === 1 || rawNextTier === 2
            ? rawNextTier
            : 'u';
        const sigChip = safeCopy(getOwnProp(preview, 'chipLabel')).trim();
        const sigBonus = safeCopy(getOwnProp(preview, 'bonusSummary')).trim();
        const sigTeaser = safeCopy(getOwnProp(preview, 'teaserBonusSummary')).trim();
        signature += `${SIG_FIELD}${sigTag}${SIG_FIELD}${sigTagLabel}${SIG_FIELD}${sigActTier}${SIG_FIELD}${sigNextTier}${SIG_FIELD}${safeCountInt(getOwnProp(preview, 'currentCount'))}${SIG_FIELD}${safeCountInt(getOwnProp(preview, 'nextCount'))}${SIG_FIELD}${safeCountInt(getOwnProp(preview, 'threshold'))}${SIG_FIELD}${sigChip}${SIG_FIELD}${sigBonus}${SIG_FIELD}${sigTeaser}`;
      }
    }

    if (!wasOpen && typeof document !== 'undefined') {
      const active: unknown = document.activeElement;
      previouslyFocused = isFocusableLike(active) ? active : null;
    }

    openState = true;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }
    syncCompactClass(optionCount <= 2);

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    const activeBeforeRender = typeof document !== 'undefined' ? document.activeElement : null;
    const prevFocusedCardIdx = currentCardButtons.indexOf(
      activeBeforeRender as HTMLButtonElement,
    );
    const hadFocusOnSkip = activeBeforeRender === skipBtn;

    const headerCopy = OFFER_HEADER_COPY[source];
    badge.textContent = headerCopy.badge;
    titleEl.textContent = headerCopy.title;
    subtitleEl.textContent = headerCopy.subtitle;
    if (adviceEl.textContent !== adviceText) {
      adviceEl.textContent = adviceText;
    }
    const hideAdvice = adviceText.length === 0;
    if (adviceEl.hidden !== hideAdvice) {
      adviceEl.hidden = hideAdvice;
    }
    if (dialog.dataset) {
      dialog.dataset.offerSource = source;
    }
    if (cardsRow.dataset) {
      cardsRow.dataset.count = String(optionCount);
    }

    clearCardListeners();
    safeClearChildren(cardsRow);

    const nextCardButtons: HTMLButtonElement[] = [];
    const nextOptionIndices = new Set<number>();
    for (let i = 0; i < validEntries.length; i += 1) {
      const { optionIndex, option: relic } = validEntries[i]!;
      nextOptionIndices.add(optionIndex);
      const safeRelicId = safeCopy(getOwnProp(relic, 'id'));
      const safeRelicName = safeCopy(getOwnProp(relic, 'name'), '古遗物');
      const safeUpside = safeCopy(getOwnProp(relic, 'upside'));
      const safeDownside = safeCopy(getOwnProp(relic, 'downside'));
      const rawCat: unknown = getOwnProp(relic, 'category');
      const isKnownCategory =
        typeof rawCat === 'string' &&
        Object.prototype.hasOwnProperty.call(RELIC_CATEGORY_LABELS, rawCat);
      const safeCategory: RelicCategory = isKnownCategory ? (rawCat as RelicCategory) : 'combat';
      const categoryLabel = RELIC_CATEGORY_LABELS[safeCategory];

      const card = createEl('button', `nc-shrine-card nc-shrine-card--${safeCategory}`);
      card.type = 'button';
      if (card.dataset) {
        card.dataset.optionIndex = String(optionIndex);
        card.dataset.relicId = safeRelicId;
      }
      nextCardButtons.push(card);

      const cardHead = createEl('div', 'nc-shrine-card-head');
      cardHead.appendChild(createEl('span', 'nc-shrine-key nc-num', `[${optionIndex + 1}]`));
      cardHead.appendChild(
        createEl('span', `nc-shrine-cat nc-shrine-cat--${safeCategory}`, categoryLabel),
      );
      card.appendChild(cardHead);

      card.appendChild(createEl('div', 'nc-shrine-name', safeRelicName));

      const validPreviews = collectBoundedValidPreviews(getOwnProp(relic, 'synergyPreviews'));
      const activatingAriaSummaries: string[] = [];
      const teaserAriaSummaries: string[] = [];
      if (validPreviews.length > 0) {
        const MAX_VISIBLE_SYNERGY_CHIPS = 3;
        const synergyRow = createEl('div', 'nc-shrine-synergy-row');
        const visibleCount = Math.min(validPreviews.length, MAX_VISIBLE_SYNERGY_CHIPS);
        for (let j = 0; j < visibleCount; j += 1) {
          const preview = validPreviews[j]!;
          const rawTag = getOwnProp(preview, 'tag');
          const safeTag = safeCopy(rawTag);
          const safeTagLabel = safeCopy(getOwnProp(preview, 'tagLabel'), '共鸣');
          const safeCur = safeCountInt(getOwnProp(preview, 'currentCount'));
          const safeNext = safeCountInt(getOwnProp(preview, 'nextCount'));
          const rawWillActivateTier = getOwnProp(preview, 'willActivateTier');
          const isActivating = rawWillActivateTier === 1 || rawWillActivateTier === 2;
          const modifierClass =
            rawWillActivateTier === 2
              ? ' nc-shrine-synergy-chip--max'
              : rawWillActivateTier === 1
                ? ' nc-shrine-synergy-chip--activate'
                : '';
          const fallbackLabel =
            rawWillActivateTier === 2
              ? `${safeTagLabel} ${safeCur}→${safeNext} · 升格极鸣`
              : rawWillActivateTier === 1
                ? `${safeTagLabel} ${safeCur}→${safeNext} · 激活共鸣`
                : `${safeTagLabel} ${safeCur}→${safeNext}（差1共鸣）`;
          const rawChipLabel = getOwnProp(preview, 'chipLabel');
          const cleanedChipLabel = typeof rawChipLabel === 'string' ? sanitizeControlChars(rawChipLabel).trim() : '';
          const chipText = cleanedChipLabel.length > 0 ? cleanedChipLabel : fallbackLabel;
          const chip = createEl(
            'span',
            `nc-shrine-synergy-chip${modifierClass} nc-num`,
            chipText,
          );
          if (chip.dataset) {
            chip.dataset.synergyTag = safeTag;
            if (isActivating) {
              chip.dataset.activateTier = String(rawWillActivateTier);
            }
          }
          const rawBonusSummary = getOwnProp(preview, 'bonusSummary');
          const bonusText =
            typeof rawBonusSummary === 'string' ? sanitizeControlChars(rawBonusSummary).trim() : '';
          const rawNextTier = getOwnProp(preview, 'nextTier');
          const isZeroToOneTeaserEligible =
            !isActivating &&
            (rawNextTier === 0 || rawNextTier === undefined) &&
            safeCur === 0 &&
            safeNext === 1;
          const rawTeaserBonusSummary = getOwnProp(preview, 'teaserBonusSummary');
          const explicitTeaser =
            isZeroToOneTeaserEligible &&
            typeof rawTeaserBonusSummary === 'string'
              ? sanitizeControlChars(rawTeaserBonusSummary).trim()
              : '';
          const bonusFallbackTeaser =
            isZeroToOneTeaserEligible &&
            rawNextTier === undefined &&
            explicitTeaser.length === 0
              ? bonusText
              : '';
          const fallbackTeaser =
            isZeroToOneTeaserEligible &&
            explicitTeaser.length === 0 &&
            bonusText.length === 0
              ? getRelicSynergyTier1BonusSummary(rawTag as RelicOfferSynergyPreview['tag'])
              : '';
          const teaserText =
            explicitTeaser.length > 0
              ? explicitTeaser
              : bonusFallbackTeaser.length > 0
                ? bonusFallbackTeaser
                : fallbackTeaser;
          chip.title =
            isActivating && bonusText.length > 0
              ? `${chipText}：${bonusText}`
              : teaserText.length > 0
                ? `${chipText}：2件：${teaserText}`
                : bonusText.length > 0
                  ? `${chipText}：${bonusText}`
                  : chipText;
          synergyRow.appendChild(chip);

          // Keyboard-visible inline bonus cue when picking this relic activates/upgrades a synergy tier,
          // or a compact 2-piece teaser line for `0→1（差1共鸣）` first-relic previews.
          if (isActivating && bonusText.length > 0) {
            activatingAriaSummaries.push(`${chipText}（${bonusText}）`);
            const bonusEl = createEl(
              'span',
              rawWillActivateTier === 2
                ? 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--max nc-num'
                : 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--activate nc-num',
              `▸ ${bonusText}`,
            );
            if (bonusEl.dataset) {
              bonusEl.dataset.synergyTag = safeTag;
              bonusEl.dataset.activateTier = String(rawWillActivateTier);
            }
            if (bonusEl.style !== undefined && bonusEl.style !== null) {
              bonusEl.style.fontSize = 'var(--nc-fs-xs)';
              bonusEl.style.lineHeight = '1.3';
              bonusEl.style.fontWeight = '600';
              bonusEl.style.color =
                rawWillActivateTier === 2
                  ? 'var(--nc-amber-bright)'
                  : 'var(--nc-jade-bright)';
            }
            synergyRow.appendChild(bonusEl);
          } else if (teaserText.length > 0) {
            teaserAriaSummaries.push(`${chipText}（2件：${teaserText}）`);
            const teaserEl = createEl(
              'span',
              'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--teaser nc-num',
              `2件：${teaserText}`,
            );
            if (teaserEl.dataset) {
              teaserEl.dataset.synergyTag = safeTag;
              teaserEl.dataset.teaserTier = '1';
            }
            synergyRow.appendChild(teaserEl);
          }
        }
        if (validPreviews.length > MAX_VISIBLE_SYNERGY_CHIPS) {
          const collapsed = validPreviews.slice(MAX_VISIBLE_SYNERGY_CHIPS);
          const collapsedDetails: string[] = [];
          for (let j = 0; j < collapsed.length; j += 1) {
            const p = collapsed[j]!;
            const pTagLabel = safeCopy(getOwnProp(p, 'tagLabel'), '共鸣');
            const pCur = safeCountInt(getOwnProp(p, 'currentCount'));
            const pNext = safeCountInt(getOwnProp(p, 'nextCount'));
            const pRawBonus = getOwnProp(p, 'bonusSummary');
            const pCleanedBonus =
              typeof pRawBonus === 'string' ? sanitizeControlChars(pRawBonus).trim() : '';
            const pRawTeaser = getOwnProp(p, 'teaserBonusSummary');
            const pCleanedTeaser =
              typeof pRawTeaser === 'string' ? sanitizeControlChars(pRawTeaser).trim() : '';
            const pBonus =
              pCleanedBonus.length > 0
                ? pCleanedBonus
                : pCleanedTeaser.length > 0
                  ? `2件：${pCleanedTeaser}`
                  : '';
            const pRawChip = getOwnProp(p, 'chipLabel');
            const pCleanedChip =
              typeof pRawChip === 'string' ? sanitizeControlChars(pRawChip).trim() : '';
            const pLabel =
              pCleanedChip.length > 0 ? pCleanedChip : `${pTagLabel} ${pCur}→${pNext}`;
            collapsedDetails.push(pBonus.length > 0 ? `${pLabel}：${pBonus}` : pLabel);
            const pWillActivateTier = getOwnProp(p, 'willActivateTier');
            if ((pWillActivateTier === 1 || pWillActivateTier === 2) && pBonus.length > 0) {
              activatingAriaSummaries.push(`${pLabel}（${pBonus}）`);
            }
          }
          const moreChip = createEl(
            'span',
            'nc-shrine-synergy-chip nc-shrine-synergy-chip--more nc-num',
            `+${collapsed.length} 共鸣词条`,
          );
          moreChip.title = collapsedDetails.join('；');
          synergyRow.appendChild(moreChip);
        }
        if (synergyRow.children.length > 0) {
          card.appendChild(synergyRow);
        }
      }

      const cardAriaParts = [
        `[${optionIndex + 1}] ${safeRelicName}`,
        categoryLabel,
        `增益：${safeUpside}`,
        `代价：${safeDownside}`,
      ];
      if (activatingAriaSummaries.length > 0) {
        cardAriaParts.push(`共鸣效果：${activatingAriaSummaries.join('；')}`);
      }
      if (teaserAriaSummaries.length > 0) {
        cardAriaParts.push(`共鸣预告：${teaserAriaSummaries.join('；')}`);
      }
      const cardSummary = sanitizeControlChars(cardAriaParts.join('，'));
      card.title = cardSummary;
      safeSetAttr(card, 'aria-label', cardSummary);

      const effectsBox = createEl('div', 'nc-shrine-effects');

      const upsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--upside');
      upsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--upside', '▲ 增益'),
      );
      upsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', safeUpside));
      effectsBox.appendChild(upsideBox);

      const downsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--downside');
      downsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--downside', '▼ 代价'),
      );
      downsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', safeDownside));
      effectsBox.appendChild(downsideBox);

      card.appendChild(effectsBox);

      card.appendChild(
        createEl('div', 'nc-shrine-card-cta nc-num', `按 [${optionIndex + 1}] 或点击取用`),
      );

      const handlePick = (): void => {
        if (destroyed || !openState) {
          return;
        }
        card.blur?.();
        callbacks.onPick(optionIndex);
      };
      card.addEventListener?.('click', handlePick);
      cardListenerCleanups.push(() => {
        card.removeEventListener?.('click', handlePick);
      });

      cardsRow.appendChild(card);
    }

    currentCardButtons = nextCardButtons;
    currentOptionIndices = nextOptionIndices;

    if (!wasOpen) {
      (currentCardButtons[0] ?? skipBtn).focus?.();
    } else if (!hadFocusOnSkip) {
      const clampedIdx =
        prevFocusedCardIdx >= 0
          ? Math.min(prevFocusedCardIdx, Math.max(0, currentCardButtons.length - 1))
          : 0;
      (currentCardButtons[clampedIdx] ?? skipBtn).focus?.();
    }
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
    syncCompactClass(false);
    lastRenderSignature = null;
    clearCardListeners();
    safeClearChildren(cardsRow);
    if (adviceEl.textContent !== '') {
      adviceEl.textContent = '';
    }
    if (!adviceEl.hidden) {
      adviceEl.hidden = true;
    }
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
    skipBtn.removeEventListener?.('click', onSkipClick);
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    safeRemoveNode(backdrop);
    if (wasOpen) {
      restoreFocus();
    }
  }

  return { update, isOpen, destroy };
}
