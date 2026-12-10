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
import type { ShrineOfferView } from './viewModel';

export interface ShrineOfferModalCallbacks {
  readonly onPick: (index: number) => void;
  readonly onSkip: () => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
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

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };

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
      // Minimal headless stubs may not inherit DOM Node; fall back to parentNode traversal.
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

function setElementClassFlag(el: HTMLElement, token: string, enabled: boolean): void {
  const list = (el as { readonly classList?: DOMTokenList }).classList;
  if (list && typeof list.toggle === 'function') {
    list.toggle(token, enabled);
    return;
  }
  const tokens = el.className.split(/\s+/).filter(Boolean);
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
  const keyToOptionIndex = new Map<number, number>();
  let previouslyFocused: FocusableLike | null = null;

  const syncCompactClass = (compact: boolean): void => {
    if (compact === compactState) {
      return;
    }
    compactState = compact;
    setElementClassFlag(dialog, 'nc-shrine-modal--compact', compact);
  };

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

  const clearCardListeners = (): void => {
    for (const cleanup of cardListenerCleanups) {
      cleanup();
    }
    cardListenerCleanups = [];
    currentCardButtons = [];
    keyToOptionIndex.clear();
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
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.tabIndex = -1;

  const header = createEl('header', 'nc-shrine-header');
  const badge = createEl('span', 'nc-shrine-badge', '祭坛启封 · 择一留用');
  const titleEl = createEl('h2', 'nc-shrine-title', '古坛择遗');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-shrine-subtitle',
    '每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。',
  );
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(subtitleEl);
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
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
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
        focusElementSafely(dialog);
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const activeIndex = focusables.indexOf(active as HTMLButtonElement);
      const insideModal = activeIndex >= 0 || active === dialog;
      let targetBtn: HTMLButtonElement | null = null;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === dialog) {
          event.preventDefault();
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
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(first);
        targetBtn = first;
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        targetBtn = active === dialog ? first : (focusables[activeIndex + 1] ?? null);
      }
      if (targetBtn !== null && (focusables.length > 1 || targetBtn !== active)) {
        callbacks.onUiSound?.('focus');
      }
      return;
    }

    let requestedKeyNum: number | null = null;
    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      requestedKeyNum = 1;
    } else if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
      requestedKeyNum = 2;
    } else if (code === 'Digit3' || code === 'Numpad3' || key === '3') {
      requestedKeyNum = 3;
    }
    if (requestedKeyNum !== null) {
      const mappedOptionIndex = keyToOptionIndex.get(requestedKeyNum);
      if (mappedOptionIndex !== undefined) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          callbacks.onPick(mappedOptionIndex);
        }
        return;
      }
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

  skipBtn.addEventListener('click', onSkipClick);
  container.appendChild(backdrop);

  function update(offer: ShrineOfferView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const rawOptions =
      offer != null && Array.isArray(offer.options) ? offer.options : null;
    const rawLimit = rawOptions !== null ? Math.min(3, rawOptions.length) : 0;
    const validOptions: Array<{
      readonly optionIndex: number;
      readonly relic: NonNullable<ShrineOfferView['options'][number]>;
    }> = [];
    if (rawOptions !== null) {
      for (let i = 0; i < rawLimit; i += 1) {
        const opt = rawOptions[i];
        if (opt !== undefined && opt !== null) {
          validOptions.push({ optionIndex: i, relic: opt });
        }
      }
    }

    if (offer == null || validOptions.length === 0) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
      if (openState || lastRenderSignature !== null) {
        clearCardListeners();
        replaceElementChildren(cardsRow, []);
      }
      openState = false;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      syncCompactClass(false);
      lastRenderSignature = null;
      if (wasOpen) {
        restoreFocus(shouldRestore);
      }
      return;
    }

    const rawSource =
      (offer as { readonly source?: 'shrine' | 'elite' | 'boss' }).source ?? 'shrine';
    const source: ShrineOfferSource =
      rawSource === 'elite' || rawSource === 'boss' ? rawSource : 'shrine';

    const validCount = validOptions.length;
    let signature = `${offer.shrineId}${SIG_FIELD}${source}${SIG_RECORD}${validCount}`;
    for (let idx = 0; idx < validCount; idx += 1) {
      const { optionIndex, relic: opt } = validOptions[idx]!;
      signature += `${SIG_RECORD}${optionIndex}${SIG_FIELD}${opt.id}${SIG_FIELD}${opt.name}${SIG_FIELD}${opt.category}${SIG_FIELD}${opt.upside}${SIG_FIELD}${opt.downside}`;
      const previews = Array.isArray(opt.synergyPreviews) ? opt.synergyPreviews : [];
      signature += `${SIG_FIELD}${previews.length}`;
      for (let j = 0; j < previews.length; j += 1) {
        const preview = previews[j];
        if (preview === undefined || preview === null) {
          continue;
        }
        const sigTagLabel = typeof preview.tagLabel === 'string' ? preview.tagLabel : '';
        const sigChip = typeof preview.chipLabel === 'string' ? preview.chipLabel.trim() : '';
        const sigBonus = typeof preview.bonusSummary === 'string' ? preview.bonusSummary.trim() : '';
        const sigTeaser =
          typeof preview.teaserBonusSummary === 'string' ? preview.teaserBonusSummary.trim() : '';
        signature += `${SIG_FIELD}${preview.tag}:${sigTagLabel}:${preview.willActivateTier ?? 0}:${preview.currentTier ?? 'u'}:${preview.nextTier ?? 'u'}:${preview.currentCount}:${preview.nextCount}:${preview.threshold}:${sigChip}:${sigBonus}:${sigTeaser}`;
      }
    }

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
    }

    openState = true;
    syncCompactClass(validCount <= 2);

    if (signature === lastRenderSignature) {
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      return;
    }
    lastRenderSignature = signature;

    const activeBeforeRender =
      typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    const prevFocusedCardIdx = currentCardButtons.indexOf(
      activeBeforeRender as HTMLButtonElement,
    );
    const hadFocusOnSkip = activeBeforeRender === skipBtn;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);

    const headerCopy = OFFER_HEADER_COPY[source];
    badge.textContent = headerCopy.badge;
    titleEl.textContent = headerCopy.title;
    subtitleEl.textContent = headerCopy.subtitle;
    dialog.dataset.offerSource = source;
    cardsRow.dataset.count = String(validCount);

    clearCardListeners();

    const nextCardButtons: HTMLButtonElement[] = [];
    for (let idx = 0; idx < validCount; idx += 1) {
      const { optionIndex, relic } = validOptions[idx]!;
      const keyNum = optionIndex + 1;
      const isKnownCategory = Object.prototype.hasOwnProperty.call(
        RELIC_CATEGORY_LABELS,
        relic.category,
      );
      const safeCategory = isKnownCategory ? relic.category : 'combat';
      const categoryLabel = RELIC_CATEGORY_LABELS[safeCategory];

      const card = createEl('button', `nc-shrine-card nc-shrine-card--${safeCategory}`);
      card.type = 'button';
      card.dataset.optionIndex = String(optionIndex);
      card.dataset.relicId = relic.id;
      nextCardButtons.push(card);
      keyToOptionIndex.set(keyNum, optionIndex);

      const cardHead = createEl('div', 'nc-shrine-card-head');
      cardHead.appendChild(createEl('span', 'nc-shrine-key nc-num', `[${keyNum}]`));
      cardHead.appendChild(
        createEl('span', `nc-shrine-cat nc-shrine-cat--${safeCategory}`, categoryLabel),
      );
      card.appendChild(cardHead);

      card.appendChild(createEl('div', 'nc-shrine-name', relic.name));

      const previews = Array.isArray(relic.synergyPreviews) ? relic.synergyPreviews : [];
      const activatingAriaSummaries: string[] = [];
      const teaserAriaSummaries: string[] = [];
      if (previews.length > 0) {
        const MAX_VISIBLE_SYNERGY_CHIPS = 3;
        const MAX_VISIBLE_INLINE_TEASERS = 2;
        const validPreviews = previews.filter(
          (preview): preview is NonNullable<(typeof previews)[number]> =>
            preview !== undefined && preview !== null,
        );
        const synergyRow = createEl('div', 'nc-shrine-synergy-row');
        const visibleCount = Math.min(validPreviews.length, MAX_VISIBLE_SYNERGY_CHIPS);
        interface VisiblePreviewMeta {
          readonly preview: NonNullable<(typeof previews)[number]>;
          readonly isActivating: boolean;
          readonly bonusText: string;
          readonly teaserText: string;
        }
        const visibleMetas: VisiblePreviewMeta[] = [];
        let primaryActivatingIdx = -1;
        let primaryActivatingTier = 0;

        for (let j = 0; j < visibleCount; j += 1) {
          const preview = validPreviews[j]!;
          const isActivating = preview.willActivateTier === 1 || preview.willActivateTier === 2;
          const modifierClass =
            preview.willActivateTier === 2
              ? ' nc-shrine-synergy-chip--max'
              : preview.willActivateTier === 1
                ? ' nc-shrine-synergy-chip--activate'
                : '';
          const safeCurrentCount =
            typeof preview.currentCount === 'number' && Number.isFinite(preview.currentCount)
              ? Math.max(0, Math.floor(preview.currentCount))
              : 0;
          const safeNextCount =
            typeof preview.nextCount === 'number' && Number.isFinite(preview.nextCount)
              ? Math.max(0, Math.floor(preview.nextCount))
              : 0;
          const safeThreshold =
            typeof preview.threshold === 'number' && Number.isFinite(preview.threshold)
              ? Math.max(0, Math.floor(preview.threshold))
              : 0;
          let remainingSuffix = '';
          if (safeThreshold > 0) {
            const rem = Math.max(0, safeThreshold - safeNextCount);
            if (rem > 0) {
              const isTargetingTier2 =
                preview.nextTier === 2 ||
                preview.currentTier === 1 ||
                preview.nextTier === 1 ||
                (preview.currentTier === undefined &&
                  preview.nextTier === undefined &&
                  (safeThreshold >= 4 || (safeThreshold >= 3 && safeNextCount >= 2)));
              const tierWord = isTargetingTier2 ? '极鸣' : '共鸣';
              remainingSuffix = `（差${rem}${tierWord}）`;
            } else {
              const isTier1OnlyCap =
                preview.nextTier === 1 ||
                (preview.nextTier === undefined && preview.currentTier === 1 && safeThreshold === 2);
              remainingSuffix =
                preview.nextTier === 0 ? '' : isTier1OnlyCap ? '（已共鸣）' : '（已极鸣）';
            }
          }
          const fallbackLabel =
            preview.willActivateTier === 2
              ? `${preview.tagLabel} ${safeCurrentCount}→${safeNextCount} · 升格极鸣`
              : preview.willActivateTier === 1
                ? `${preview.tagLabel} ${safeCurrentCount}→${safeNextCount} · 激活共鸣`
                : `${preview.tagLabel} ${safeCurrentCount}→${safeNextCount}${remainingSuffix}`;
          const chipText =
            typeof preview.chipLabel === 'string' && preview.chipLabel.trim().length > 0
              ? preview.chipLabel.trim()
              : fallbackLabel;
          const chip = createEl(
            'span',
            `nc-shrine-synergy-chip${modifierClass} nc-num`,
            chipText,
          );
          chip.dataset.synergyTag = preview.tag;
          if (isActivating) {
            chip.dataset.activateTier = String(preview.willActivateTier);
          }
          const bonusText =
            typeof preview.bonusSummary === 'string' && preview.bonusSummary.trim().length > 0
              ? preview.bonusSummary.trim()
              : '';
          const isZeroToOneTeaserEligible =
            !isActivating &&
            (preview.nextTier === 0 || preview.nextTier === undefined) &&
            preview.currentCount === 0 &&
            preview.nextCount === 1;
          const explicitTeaser =
            isZeroToOneTeaserEligible &&
            typeof preview.teaserBonusSummary === 'string'
              ? preview.teaserBonusSummary.trim()
              : '';
          const bonusFallbackTeaser =
            isZeroToOneTeaserEligible &&
            preview.nextTier === undefined &&
            explicitTeaser.length === 0
              ? bonusText
              : '';
          const fallbackTeaser =
            isZeroToOneTeaserEligible &&
            explicitTeaser.length === 0 &&
            bonusText.length === 0
              ? getRelicSynergyTier1BonusSummary(preview.tag)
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

          if (isActivating && bonusText.length > 0) {
            activatingAriaSummaries.push(`${chipText}（${bonusText}）`);
            const tierRank = preview.willActivateTier === 2 ? 2 : 1;
            if (tierRank > primaryActivatingTier) {
              primaryActivatingTier = tierRank;
              primaryActivatingIdx = j;
            }
          } else if (teaserText.length > 0) {
            teaserAriaSummaries.push(`${chipText}（2件：${teaserText}）`);
          }

          visibleMetas.push({ preview, isActivating, bonusText, teaserText });
        }

        if (validPreviews.length > MAX_VISIBLE_SYNERGY_CHIPS) {
          const collapsed = validPreviews.slice(MAX_VISIBLE_SYNERGY_CHIPS);
          const collapsedDetails: string[] = [];
          for (let j = 0; j < collapsed.length; j += 1) {
            const p = collapsed[j]!;
            const pBonus =
              typeof p.bonusSummary === 'string' && p.bonusSummary.trim().length > 0
                ? p.bonusSummary.trim()
                : typeof p.teaserBonusSummary === 'string' && p.teaserBonusSummary.trim().length > 0
                  ? `2件：${p.teaserBonusSummary.trim()}`
                  : '';
            const pLabel =
              typeof p.chipLabel === 'string' && p.chipLabel.trim().length > 0
                ? p.chipLabel.trim()
                : `${p.tagLabel} ${p.currentCount}→${p.nextCount}`;
            collapsedDetails.push(pBonus.length > 0 ? `${pLabel}：${pBonus}` : pLabel);
            if ((p.willActivateTier === 1 || p.willActivateTier === 2) && pBonus.length > 0) {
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
        // Cap inline bonus clutter so multi-tag cards never push `▲ 增益` vertically below siblings:
        // render at most the single highest-priority activating inline bonus (Tier-2 > Tier-1),
        // keeping full details in every chip's tooltip & card aria-label.
        if (primaryActivatingIdx >= 0) {
          const { preview, bonusText } = visibleMetas[primaryActivatingIdx]!;
          const isTier2 = preview.willActivateTier === 2;
          const bonusEl = createEl(
            'span',
            isTier2
              ? 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--max nc-num'
              : 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--activate nc-num',
            isTier2 ? `✦ 极鸣：${bonusText}` : `▸ 共鸣：${bonusText}`,
          );
          bonusEl.dataset.synergyTag = preview.tag;
          bonusEl.dataset.activateTier = String(preview.willActivateTier);
          if (bonusEl.style !== undefined) {
            bonusEl.style.fontSize = 'var(--nc-fs-xs)';
            bonusEl.style.lineHeight = '1.3';
            bonusEl.style.fontWeight = '600';
            bonusEl.style.color = isTier2 ? 'var(--nc-amber-bright)' : 'var(--nc-jade-bright)';
            bonusEl.style.borderLeftColor = isTier2
              ? 'var(--nc-amber-bright)'
              : 'var(--nc-ally-teal)';
          }
          synergyRow.appendChild(bonusEl);
        } else {
          const teaserMetas: VisiblePreviewMeta[] = [];
          for (
            let j = 0;
            j < visibleMetas.length && teaserMetas.length < MAX_VISIBLE_INLINE_TEASERS;
            j += 1
          ) {
            const meta = visibleMetas[j]!;
            if (!meta.isActivating && meta.teaserText.length > 0) {
              teaserMetas.push(meta);
            }
          }
          const isMultiTeaser = teaserMetas.length > 1;
          for (let j = 0; j < teaserMetas.length; j += 1) {
            const { preview, teaserText } = teaserMetas[j]!;
            const cleanTagLabel =
              typeof preview.tagLabel === 'string' ? preview.tagLabel.trim() : '';
            const needsTagPrefix =
              cleanTagLabel.length > 0 &&
              !teaserText.startsWith(`${cleanTagLabel} `) &&
              !teaserText.startsWith(`${cleanTagLabel}：`) &&
              !teaserText.startsWith(`${cleanTagLabel}2件`);
            const teaserEl = createEl(
              'span',
              'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--teaser nc-num',
              `2件：${teaserText}`,
            );
            teaserEl.dataset.synergyTag = preview.tag;
            teaserEl.dataset.teaserTier = '1';
            const fullTeaserTitle = needsTagPrefix
              ? `${cleanTagLabel} 2件：${teaserText}`
              : `2件：${teaserText}`;
            teaserEl.title = fullTeaserTitle;
            if (isMultiTeaser && teaserEl.style !== undefined) {
              teaserEl.style.minWidth = '0';
              teaserEl.style.whiteSpace = 'nowrap';
              teaserEl.style.overflow = 'hidden';
              teaserEl.style.textOverflow = 'ellipsis';
            }
            if (needsTagPrefix) {
              const teaserItem = createEl('span', 'nc-shrine-synergy-teaser-item');
              teaserItem.dataset.synergyTag = preview.tag;
              teaserItem.title = fullTeaserTitle;
              if (teaserItem.style !== undefined) {
                teaserItem.style.display = 'inline-flex';
                teaserItem.style.alignItems = 'baseline';
                teaserItem.style.flexWrap = 'nowrap';
                teaserItem.style.gap = '4px';
                teaserItem.style.maxWidth = '100%';
                teaserItem.style.minWidth = '0';
              }
              const teaserTagEl = createEl(
                'span',
                'nc-shrine-synergy-teaser-tag',
                cleanTagLabel,
              );
              if (teaserTagEl.style !== undefined) {
                teaserTagEl.style.flex = '0 0 auto';
                teaserTagEl.style.fontSize = 'var(--nc-fs-xs)';
                teaserTagEl.style.fontWeight = '700';
                teaserTagEl.style.lineHeight = '1.3';
                teaserTagEl.style.color = 'var(--nc-text-primary)';
                teaserTagEl.style.whiteSpace = 'nowrap';
              }
              teaserItem.appendChild(teaserTagEl);
              teaserItem.appendChild(teaserEl);
              synergyRow.appendChild(teaserItem);
            } else {
              synergyRow.appendChild(teaserEl);
            }
          }
        }

        if (validPreviews.length > 0) {
          card.appendChild(synergyRow);
        }
      }

      const cardAriaParts = [
        `[${optionIndex + 1}] ${relic.name}`,
        categoryLabel,
        `增益：${relic.upside}`,
        `代价：${relic.downside}`,
      ];
      if (activatingAriaSummaries.length > 0) {
        cardAriaParts.push(`共鸣效果：${activatingAriaSummaries.join('；')}`);
      }
      if (teaserAriaSummaries.length > 0) {
        cardAriaParts.push(`共鸣预告：${teaserAriaSummaries.join('；')}`);
      }
      card.setAttribute('aria-label', cardAriaParts.join('，'));

      const effectsBox = createEl('div', 'nc-shrine-effects');

      const upsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--upside');
      upsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--upside', '▲ 增益'),
      );
      upsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', relic.upside));
      effectsBox.appendChild(upsideBox);

      const downsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--downside');
      downsideBox.appendChild(
        createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--downside', '▼ 代价'),
      );
      downsideBox.appendChild(createEl('p', 'nc-shrine-effect-text', relic.downside));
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
      card.addEventListener('click', handlePick);
      cardListenerCleanups.push(() => {
        card.removeEventListener('click', handlePick);
      });
    }

    replaceElementChildren(cardsRow, nextCardButtons);
    currentCardButtons = nextCardButtons;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    if (!wasOpen) {
      focusElementSafely(currentCardButtons[0] ?? skipBtn);
    } else if (!hadFocusOnSkip && !activeOwnedByExternal) {
      const clampedIdx =
        prevFocusedCardIdx >= 0
          ? Math.min(prevFocusedCardIdx, Math.max(0, currentCardButtons.length - 1))
          : 0;
      focusElementSafely(currentCardButtons[clampedIdx] ?? skipBtn);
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
    const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
    destroyed = true;
    openState = false;
    syncCompactClass(false);
    lastRenderSignature = null;
    clearCardListeners();
    skipBtn.removeEventListener('click', onSkipClick);
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    backdrop.remove();
    if (wasOpen) {
      restoreFocus(shouldRestore);
    }
  }

  return { update, isOpen, destroy };
}
