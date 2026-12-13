/**
 * Standalone Accessible Rest Sanctuary Choice Modal (◎ 憩息火盆抉择) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `SanctuaryPromptView | null` snapshots; zero game logic or state mutation.
 * - Renders two tactical options (`[1] 燃灯疗伤` vs `[2] 敛息镇魂`) plus `[0]/[S]/[Esc]` leave
 *   control with explicit upside/downside tradeoffs and live integer previews.
 * - Works headlessly even when `globalThis.HTMLElement` is undefined; traps `Tab`/`Shift+Tab`
 *   in capture phase and cleans up every DOM node and event listener deterministically in `destroy()`.
 */

import type { SanctuaryChoice } from '../sim/index';
import type { SanctuaryPromptView } from './viewModel';

export interface SanctuaryModalCallbacks {
  readonly onChoose: (choice: SanctuaryChoice) => void;
}

export interface SanctuaryModalController {
  update(prompt: SanctuaryPromptView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

interface FocusableLike {
  focus?: () => void;
  readonly isConnected?: boolean;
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

const SANCTUARY_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g;
const SANCTUARY_LEAVE_TOOLTIP =
  '暂留本座火盆并关闭抉择窗，保留未启封状态，本层稍后可折返选用（快捷键 [0]、[S] 或 [Esc]）';
const SANCTUARY_LEAVE_ARIA =
  '暂留火盆，保留未启封状态，稍后可折返选用（快捷键 0、S 或 Esc）';

function sanitizeControlText(raw: string): string {
  return raw.replace(SANCTUARY_CONTROL_CHAR_RE, ' ').trim();
}

function safeSetAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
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

function formatSanctuaryCardTooltip(
  shortcut: string,
  name: string,
  upsideText: string,
  downsideText: string,
): string {
  const safeShortcut = sanitizeControlText(shortcut);
  const safeName = sanitizeControlText(name);
  const safeUpside = sanitizeControlText(upsideText);
  const safeDownside = sanitizeControlText(downsideText);
  const sep = safeUpside.length > 0 && !safeUpside.endsWith('。') ? '；' : '';
  return `按 ${safeShortcut} 选择${safeName}：${safeUpside}${sep}${safeDownside}`;
}

let nextSanctuaryModalTitleId = 1;

const SIG_FIELD = '\u001f';
const MAX_SANCTUARY_DISPLAY_INT = 999_999;

function isPromptRecord(value: unknown): value is SanctuaryPromptView {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeNonNegInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  if (value <= 0) {
    return 0;
  }
  return Math.min(MAX_SANCTUARY_DISPLAY_INT, Math.floor(value));
}

function safeFiniteInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const truncated = Math.trunc(value);
  if (truncated > MAX_SANCTUARY_DISPLAY_INT) {
    return MAX_SANCTUARY_DISPLAY_INT;
  }
  if (truncated < -MAX_SANCTUARY_DISPLAY_INT) {
    return -MAX_SANCTUARY_DISPLAY_INT;
  }
  return truncated === 0 ? 0 : truncated;
}

function safeFloorNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1;
  }
  if (value < 1) {
    return 1;
  }
  return Math.min(99, Math.floor(value));
}

export function resolveSanctuaryDecisionAdvice(
  prompt: SanctuaryPromptView | null | undefined,
): string {
  if (!isPromptRecord(prompt)) {
    return '';
  }
  const safeFainted = safeNonNegInt(prompt.faintedCount, 0);
  const safeKindleTotalHeal = safeNonNegInt(prompt.kindleTotalHeal, 0);
  const safeHostility = safeNonNegInt(prompt.floorHostility, 0);
  const rawDelta = safeFiniteInt(prompt.meditateActualHostilityDelta, 0);
  const safeActualDrop = rawDelta < 0 ? Math.min(safeHostility, -rawDelta) : 0;

  if (safeFainted > 0) {
    return '建议：队内已有倒地夜兽，优先按 [1] 燃灯复苏全队，或按 [0] 暂留稍后折返。';
  }
  if (safeKindleTotalHeal === 0 && safeActualDrop > 0 && safeHostility >= 20) {
    return '建议：全队满血且敌意偏高，可按 [2] 敛息降敌意并攒充能，或按 [0] 暂留火盆。';
  }
  if (safeKindleTotalHeal === 0) {
    return '建议：当前全队满血，按 [1] 会白涨敌意并熄灭火盆，建议按 [0] 暂留待残血再用。';
  }
  if (safeHostility >= 40 && safeActualDrop > 0) {
    return '建议：本层敌意较高；急需大复选 [1] 燃灯，欲压敌意并小幅回复选 [2] 敛息。';
  }
  if (safeActualDrop === 0) {
    return '建议：急需续航选 [1] 燃灯大复（涨敌意），欲小幅回血攒充能且不涨敌意选 [2] 敛息。';
  }
  return '建议：急需续航选 [1] 燃灯大复（涨敌意），欲稳步压敌意攒充能选 [2] 敛息镇魂。';
}

export function mountSanctuaryModal(
  container: HTMLElement,
  callbacks: SanctuaryModalCallbacks,
): SanctuaryModalController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;
  let cardListenerCleanups: (() => void)[] = [];
  let currentCardButtons: HTMLButtonElement[] = [];
  let previouslyFocused: FocusableLike | null = null;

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
  };

  const getModalFocusables = (): readonly HTMLButtonElement[] => {
    const out: HTMLButtonElement[] = [];
    for (const btn of currentCardButtons) {
      if (!btn.disabled && !btn.hidden) {
        out.push(btn);
      }
    }
    if (!leaveBtn.disabled && !leaveBtn.hidden) {
      out.push(leaveBtn);
    }
    return out;
  };

  const backdrop = createEl('div', 'nc-sanctuary-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-sanctuary-title-${nextSanctuaryModalTitleId++}`;
  const dialog = createEl('section', 'nc-sanctuary-modal nc-panel-frame');
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);

  const header = createEl('header', 'nc-sanctuary-header');
  const badge = createEl('span', 'nc-sanctuary-badge', '◎ 憩息火盆 · 择一休整');
  const titleEl = createEl('h2', 'nc-sanctuary-title', '古廊憩息火盆');
  titleEl.id = titleId;
  const statusEl = createEl('p', 'nc-sanctuary-status nc-num', '');
  const adviceEl = createEl('p', 'nc-sanctuary-advice', '');
  adviceEl.hidden = true;
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(statusEl);
  header.appendChild(adviceEl);
  dialog.appendChild(header);

  const cardsRow = createEl('div', 'nc-sanctuary-cards');
  dialog.appendChild(cardsRow);

  const footer = createEl('footer', 'nc-sanctuary-actions');
  const leaveBtn = createEl(
    'button',
    'nc-btn nc-sanctuary-leave-btn',
    '[0] / [S] / [Esc] 暂留火盆（保留未用，稍后可回）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = SANCTUARY_LEAVE_TOOLTIP;
  safeSetAttr(leaveBtn, 'aria-label', SANCTUARY_LEAVE_ARIA);
  footer.appendChild(leaveBtn);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);

  const invokeChoice = (choice: SanctuaryChoice): void => {
    if (destroyed || !openState) {
      return;
    }
    callbacks.onChoose(choice);
  };

  const onLeaveClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    leaveBtn.blur?.();
    invokeChoice('leave');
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

    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        invokeChoice('kindle');
      }
      return;
    }
    if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        invokeChoice('meditate');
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
        invokeChoice('leave');
      }
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  leaveBtn.addEventListener?.('click', onLeaveClick);
  container.appendChild(backdrop);

  function buildOptionCard(config: {
    readonly choice: 'kindle' | 'meditate';
    readonly modifierClass: string;
    readonly shortcut: string;
    readonly tag: string;
    readonly name: string;
    readonly upsideTag: string;
    readonly upsideText: string;
    readonly downsideTag: string;
    readonly downsideText: string;
    readonly cta: string;
  }): HTMLButtonElement {
    const card = createEl('button', `nc-sanctuary-card ${config.modifierClass}`);
    card.type = 'button';
    if (card.dataset) {
      card.dataset.choice = config.choice;
    }
    const cardTooltip = formatSanctuaryCardTooltip(
      config.shortcut,
      config.name,
      config.upsideText,
      config.downsideText,
    );
    card.title = cardTooltip;
    safeSetAttr(card, 'aria-label', cardTooltip);

    const head = createEl('div', 'nc-sanctuary-card-head');
    head.appendChild(createEl('span', 'nc-sanctuary-key nc-num', config.shortcut));
    head.appendChild(createEl('span', `nc-sanctuary-tag nc-sanctuary-tag--${config.choice}`, config.tag));
    card.appendChild(head);

    card.appendChild(createEl('div', 'nc-sanctuary-name', config.name));

    const effectsBox = createEl('div', 'nc-sanctuary-effects');

    const upsideBox = createEl('div', 'nc-sanctuary-effect nc-sanctuary-effect--upside');
    upsideBox.appendChild(
      createEl('span', 'nc-sanctuary-effect-tag nc-sanctuary-effect-tag--upside', config.upsideTag),
    );
    upsideBox.appendChild(createEl('p', 'nc-sanctuary-effect-text', config.upsideText));
    effectsBox.appendChild(upsideBox);

    const downsideBox = createEl('div', 'nc-sanctuary-effect nc-sanctuary-effect--downside');
    downsideBox.appendChild(
      createEl('span', 'nc-sanctuary-effect-tag nc-sanctuary-effect-tag--downside', config.downsideTag),
    );
    downsideBox.appendChild(createEl('p', 'nc-sanctuary-effect-text', config.downsideText));
    effectsBox.appendChild(downsideBox);

    card.appendChild(effectsBox);
    card.appendChild(createEl('div', 'nc-sanctuary-card-cta nc-num', config.cta));

    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      card.blur?.();
      invokeChoice(config.choice);
    };
    card.addEventListener?.('click', handleClick);
    cardListenerCleanups.push(() => {
      card.removeEventListener?.('click', handleClick);
    });

    return card;
  }

  function update(prompt: SanctuaryPromptView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const validPrompt = isPromptRecord(prompt) ? prompt : null;
    if (validPrompt === null) {
      if (openState || lastRenderSignature !== null) {
        clearCardListeners();
        safeClearChildren(cardsRow);
      }
      if (adviceEl.textContent !== '') {
        adviceEl.textContent = '';
      }
      if (!adviceEl.hidden) {
        adviceEl.hidden = true;
      }
      openState = false;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      lastRenderSignature = null;
      if (wasOpen) {
        restoreFocus();
      }
      return;
    }

    const safeSanctuaryId =
      typeof validPrompt.sanctuaryId === 'string' ? validPrompt.sanctuaryId : '';
    const safeFloor = safeFloorNumber(validPrompt.floor);
    const safeHostility = safeNonNegInt(validPrompt.floorHostility, 0);
    const safeLivingCount = safeNonNegInt(validPrompt.livingCount, 0);
    const safeFaintedCount = safeNonNegInt(validPrompt.faintedCount, 0);
    const safePartyCount = safeNonNegInt(validPrompt.partyCount, 0);
    const safeKindleLivingHealPct = safeNonNegInt(validPrompt.kindleLivingHealPct, 0);
    const safeKindleRevivePct = safeNonNegInt(validPrompt.kindleRevivePct, 0);
    const safeKindleHostilityDelta = safeNonNegInt(validPrompt.kindleHostilityDelta, 0);
    const safeKindleTotalHeal = safeNonNegInt(validPrompt.kindleTotalHeal, 0);
    const safeMeditateHostilityRelief = safeNonNegInt(validPrompt.meditateHostilityRelief, 0);
    const rawMeditateDelta = safeFiniteInt(validPrompt.meditateActualHostilityDelta, 0);
    const safeActualDrop = rawMeditateDelta < 0 ? Math.min(safeHostility, -rawMeditateDelta) : 0;
    const safeMeditateLivingHealPct = safeNonNegInt(validPrompt.meditateLivingHealPct, 0);
    const safeMeditateTotalHeal = safeNonNegInt(validPrompt.meditateTotalHeal, 0);
    const safeMeditateChargeGain = safeNonNegInt(validPrompt.meditateChargeGain, 0);
    const adviceText = resolveSanctuaryDecisionAdvice(validPrompt);

    const signature =
      `${safeSanctuaryId}${SIG_FIELD}${safeFloor}${SIG_FIELD}${safeHostility}` +
      `${SIG_FIELD}${safeLivingCount}${SIG_FIELD}${safeFaintedCount}${SIG_FIELD}${safePartyCount}` +
      `${SIG_FIELD}${safeKindleLivingHealPct}${SIG_FIELD}${safeKindleRevivePct}` +
      `${SIG_FIELD}${safeKindleHostilityDelta}${SIG_FIELD}${safeKindleTotalHeal}` +
      `${SIG_FIELD}${safeMeditateHostilityRelief}${SIG_FIELD}${safeActualDrop}` +
      `${SIG_FIELD}${safeMeditateLivingHealPct}${SIG_FIELD}${safeMeditateTotalHeal}` +
      `${SIG_FIELD}${safeMeditateChargeGain}${SIG_FIELD}${adviceText}`;

    if (!wasOpen && typeof document !== 'undefined') {
      const active: unknown = document.activeElement;
      previouslyFocused = isFocusableLike(active) ? active : null;
    }

    openState = true;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    const activeBeforeRender = typeof document !== 'undefined' ? document.activeElement : null;
    const prevFocusedCardIdx = currentCardButtons.indexOf(
      activeBeforeRender as HTMLButtonElement,
    );
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;

    titleEl.textContent = `第 ${safeFloor} 层 · 憩息火盆`;
    const faintedSeg =
      safeFaintedCount > 0 ? ` · 倒地 ${safeFaintedCount} 兽` : ' · 全员清醒';
    statusEl.textContent = `当前本层敌意 ${safeHostility} · 队列存活 ${safeLivingCount}/${safePartyCount}${faintedSeg}`;
    adviceEl.textContent = adviceText;
    adviceEl.hidden = adviceText.length === 0;

    clearCardListeners();
    safeClearChildren(cardsRow);

    const kindleAfterHostility = safeHostility + safeKindleHostilityDelta;
    const kindleHealSummary =
      safeKindleTotalHeal > 0
        ? `预计总回复 +${safeKindleTotalHeal} 气血${safeFaintedCount > 0 ? `，并复苏 ${safeFaintedCount} 只倒地夜兽` : ''}`
        : '当前全队已满血，可直接保留火盆或改选敛息';

    const kindleCard = buildOptionCard({
      choice: 'kindle',
      modifierClass: 'nc-sanctuary-card--kindle',
      shortcut: '[1]',
      tag: '大复与复苏',
      name: '燃灯疗伤',
      upsideTag: '▲ 疗愈增益',
      upsideText: `存活全队回复 ${safeKindleLivingHealPct}% 最大气血，倒地夜兽复苏至 ${safeKindleRevivePct}% 气血（${kindleHealSummary}）。`,
      downsideTag: '▼ 敌意代价',
      downsideText: `火光惊动残墟异兽，本层敌意 +${safeKindleHostilityDelta}（${safeHostility} → ${kindleAfterHostility}），且本座火盆随即熄灭。`,
      cta: '按 [1] 或点击燃灯疗伤',
    });

    const meditateAfterHostility = Math.max(0, safeHostility - safeActualDrop);
    const meditateHostilityNote =
      safeActualDrop > 0
        ? `本层敌意 -${safeActualDrop}（${safeHostility} → ${meditateAfterHostility}）`
        : safeHostility === 0
          ? `本层敌意已为 0（至多减 ${safeMeditateHostilityRelief}）`
          : `本层敌意维持 ${safeHostility}（至多减 ${safeMeditateHostilityRelief}）`;
    const meditateHealNote =
      safeMeditateTotalHeal > 0
        ? `预计回复 +${safeMeditateTotalHeal} 气血`
        : '存活成员已满血';

    const meditateCard = buildOptionCard({
      choice: 'meditate',
      modifierClass: 'nc-sanctuary-card--meditate',
      shortcut: '[2]',
      tag: '镇魂与蓄能',
      name: '敛息镇魂',
      upsideTag: '▲ 稳健增益',
      upsideText: `${meditateHostilityNote}；存活全队回复 ${safeMeditateLivingHealPct}% 气血（${meditateHealNote}），并存活成员充能 +${safeMeditateChargeGain}。`,
      downsideTag: '▼ 方案权衡',
      downsideText:
        safeFaintedCount > 0
          ? `不复苏倒地夜兽（当前 ${safeFaintedCount} 只仍处于倒地状态），且本座火盆仅可启封一次。`
          : '回血幅度低于燃灯疗伤，且本座火盆仅可启封一次。',
      cta: '按 [2] 或点击敛息镇魂',
    });

    currentCardButtons = [kindleCard, meditateCard];
    cardsRow.appendChild(kindleCard);
    cardsRow.appendChild(meditateCard);

    if (!wasOpen) {
      (currentCardButtons[0] ?? leaveBtn).focus?.();
    } else if (!hadFocusOnLeave) {
      const clampedIdx =
        prevFocusedCardIdx >= 0
          ? Math.min(prevFocusedCardIdx, Math.max(0, currentCardButtons.length - 1))
          : 0;
      (currentCardButtons[clampedIdx] ?? leaveBtn).focus?.();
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
    lastRenderSignature = null;
    clearCardListeners();
    safeClearChildren(cardsRow);
    adviceEl.textContent = '';
    adviceEl.hidden = true;
    backdrop.hidden = true;
    leaveBtn.removeEventListener?.('click', onLeaveClick);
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
