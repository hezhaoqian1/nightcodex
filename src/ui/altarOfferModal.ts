/**
 * Standalone Accessible Blood-Pact Altar Choice Modal (血契古坛) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `AltarOfferModalView | null` snapshots; zero game logic or state mutation.
 * - Renders two equal-height tactical options (`[1] 献血立契` vs `[2] 暂离保留`) plus
 *   `[0]/[S]/[Esc]` footer leave button with live per-member HP sacrifice previews.
 * - Uses flat string render signatures (zero serialization overhead), works headlessly even when
 *   `globalThis.HTMLElement` is undefined, traps `Tab`/`Shift+Tab` and `Arrow*` in capture phase
 *   (stopping immediate propagation on both wrapping and non-wrapping Tab), swallows repeat
 *   shortcut events cleanly, and cleans up every DOM node & listener in `destroy()`.
 */

export type AltarModalKind = 'vitality_pact' | 'charge_pact' | 'sight_pact';

export interface AltarOfferMemberCostPreview {
  readonly name: string;
  readonly currentHp: number;
  readonly maxHp: number;
  readonly hpLoss: number;
  readonly hpAfter: number;
}

export interface AltarOfferModalView {
  readonly altarId: string;
  readonly floor: number;
  readonly kind: AltarModalKind;
  readonly hpCostPct: number;
  readonly livingCount: number;
  readonly totalHpSacrificed: number;
  readonly totalHpHealed?: number;
  readonly anyClampedToOneHp: boolean;
  readonly memberPreviews: readonly AltarOfferMemberCostPreview[];
  readonly blessingHeadline: string;
  readonly blessingDetail: string;
  readonly fallbackNote?: string | null;
}

export interface AltarOfferModalCallbacks {
  readonly onChoose: (choice: 'offer' | 'leave') => void;
}

export interface AltarOfferModalController {
  readonly root: HTMLElement;
  update(offer: AltarOfferModalView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

interface FocusableLike {
  focus?: () => void;
  readonly isConnected?: boolean;
}

interface AltarKindMeta {
  readonly title: string;
  readonly tag: string;
}

const ALTAR_KIND_META: Readonly<Record<AltarModalKind, AltarKindMeta>> = {
  vitality_pact: { title: '命脉血契', tag: '命脉增幅' },
  charge_pact: { title: '灵势血契', tag: '灵势涌动' },
  sight_pact: { title: '夜瞳血契', tag: '夜瞳破雾' },
};

const LEAVE_CARD_SUMMARY =
  '[2] 暂离保留：零损气血离开血契古坛，不惊动游荡异兽、不增本层敌意，保留古坛印记，稍后重返此格可按 [E] 再次抉择';
const LEAVE_FOOTER_SUMMARY =
  '[0] / [S] / [Esc] 暂离古坛：零损气血离开血契古坛，不惊动游荡异兽、不增本层敌意，保留古坛印记，稍后重返此格可按 [E] 再次抉择';

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_DISPLAY_FLOOR = 99;
const MAX_DISPLAY_INT = 1_000_000;
const MAX_MEMBER_PREVIEW_SCAN = 16;
const MAX_MEMBER_PREVIEW_COUNT = 6;
const UNSAFE_MEMBER_NAME_RE =
  /(?:__proto__|constructor|prototype|\b(?:hasOwnProperty|toString|valueOf|undefined|NaN|Infinity|null)\b)/i;

function sanitizeControlChars(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function sanitizeMemberName(value: unknown): string {
  if (typeof value !== 'string') {
    return '夜兽';
  }
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0 || UNSAFE_MEMBER_NAME_RE.test(cleaned)) {
    return '夜兽';
  }
  return cleaned;
}

function sanitizeMemberPreviews(raw: unknown): readonly AltarOfferMemberCostPreview[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: AltarOfferMemberCostPreview[] = [];
  const scanLimit = Math.min(raw.length, MAX_MEMBER_PREVIEW_SCAN);
  for (let i = 0; i < scanLimit && out.length < MAX_MEMBER_PREVIEW_COUNT; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawName = Object.prototype.hasOwnProperty.call(record, 'name') ? record.name : undefined;
    const rawCurrentHp = Object.prototype.hasOwnProperty.call(record, 'currentHp')
      ? record.currentHp
      : undefined;
    const rawMaxHp = Object.prototype.hasOwnProperty.call(record, 'maxHp')
      ? record.maxHp
      : undefined;
    const rawHpLoss = Object.prototype.hasOwnProperty.call(record, 'hpLoss')
      ? record.hpLoss
      : undefined;
    const rawHpAfter = Object.prototype.hasOwnProperty.call(record, 'hpAfter')
      ? record.hpAfter
      : undefined;
    out.push({
      name: sanitizeMemberName(rawName),
      currentHp: safeInt(rawCurrentHp as number, 0),
      maxHp: safeInt(rawMaxHp as number, 1),
      hpLoss: safeInt(rawHpLoss as number, 0),
      hpAfter: safeInt(rawHpAfter as number, 0),
    });
  }
  return out;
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

function safeInt(value: number, min = 0, max = MAX_DISPLAY_INT): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function resolveAltarDecisionAdvice(
  offer: AltarOfferModalView | null | undefined,
): string {
  if (offer === null || typeof offer !== 'object' || Array.isArray(offer)) {
    return '';
  }
  if (offer.anyClampedToOneHp === true) {
    return '提示：献血后有夜兽将降至 1 气血！若前路尚有强敌，建议先按 [2] 暂留，回血后再折返。';
  }
  if (offer.kind === 'vitality_pact') {
    return '提示：命脉血契可提升全队气血上限并即时回血，收益稳健，按 [1] 即可立契。';
  }
  if (offer.kind === 'sight_pact') {
    return '提示：夜瞳血契可扩大本层视野并显形全层节点与机关，适合探图初期；也可 [2] 暂留。';
  }
  if (offer.kind === 'charge_pact') {
    return '提示：灵势血契令全队即刻满充能并直获高阶遗物，若全拥有则改加攻击；血紧可 [2] 暂留。';
  }
  return '提示：献血立契可换取本局常驻增益，暂留不消耗古坛，可按 [2] 稍后折返。';
}

function computeVitalityPactHealTotal(
  offer: AltarOfferModalView,
  previews: readonly AltarOfferMemberCostPreview[],
): number | null {
  if (offer.kind !== 'vitality_pact') {
    return null;
  }
  if (
    typeof offer.totalHpHealed === 'number' &&
    Number.isFinite(offer.totalHpHealed) &&
    offer.totalHpHealed >= 0
  ) {
    return Math.min(MAX_DISPLAY_INT, Math.round(offer.totalHpHealed));
  }
  if (previews.length === 0) {
    return null;
  }
  let totalHeal = 0;
  let validLivingCount = 0;
  for (let i = 0; i < previews.length; i += 1) {
    const member = previews[i];
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      continue;
    }
    const currentHp = safeInt(member.currentHp, 0);
    const hpAfter = safeInt(member.hpAfter, 0);
    if (currentHp <= 0 || hpAfter <= 0) {
      continue;
    }
    validLivingCount += 1;
    const maxHp = safeInt(member.maxHp, 1);
    const rawBonus = Math.max(4, Math.floor((maxHp * 15) / 100));
    const nextMaxHp = Math.min(MAX_DISPLAY_INT, maxHp + rawBonus);
    const actualMaxHpBonus = Math.max(0, nextMaxHp - maxHp);
    const healBack = Math.floor(actualMaxHpBonus / 2);
    const memberHeal = Math.max(0, Math.min(nextMaxHp, hpAfter + healBack) - hpAfter);
    totalHeal = Math.min(MAX_DISPLAY_INT, totalHeal + memberHeal);
  }
  return validLivingCount > 0 ? totalHeal : null;
}

function buildOfferSignature(
  offer: AltarOfferModalView,
  adviceText: string,
  previews: readonly AltarOfferMemberCostPreview[],
): string {
  const safeFloor = Math.min(MAX_DISPLAY_FLOOR, safeInt(offer.floor, 1));
  const safePct = safeInt(offer.hpCostPct, 0, 100);
  const safeLiving = safeInt(offer.livingCount, 0, 99);
  const safeTotalSacrificed = safeInt(offer.totalHpSacrificed, 0);
  const safeHealed =
    typeof offer.totalHpHealed === 'number' &&
    Number.isFinite(offer.totalHpHealed) &&
    offer.totalHpHealed >= 0
      ? String(Math.min(MAX_DISPLAY_INT, Math.round(offer.totalHpHealed)))
      : '';
  const parts: string[] = [
    sanitizeControlChars(offer.altarId),
    String(safeFloor),
    sanitizeControlChars(offer.kind),
    String(safePct),
    String(safeLiving),
    String(safeTotalSacrificed),
    safeHealed,
    offer.anyClampedToOneHp === true ? '1' : '0',
    sanitizeControlChars(offer.blessingHeadline),
    sanitizeControlChars(offer.blessingDetail),
    sanitizeControlChars(offer.fallbackNote),
    sanitizeControlChars(adviceText),
    String(previews.length),
  ];
  for (let i = 0; i < previews.length; i += 1) {
    const m = previews[i]!;
    parts.push(
      `${m.name}${SIG_RECORD}${m.currentHp}${SIG_RECORD}${m.maxHp}${SIG_RECORD}${m.hpLoss}${SIG_RECORD}${m.hpAfter}`,
    );
  }
  return parts.join(SIG_FIELD);
}

let nextAltarModalTitleId = 1;

export function mountAltarOfferModal(
  container: HTMLElement,
  callbacks: AltarOfferModalCallbacks,
): AltarOfferModalController {
  let destroyed = false;
  let openState = false;
  let lastRenderSignature: string | null = null;
  let optionListenerCleanups: (() => void)[] = [];
  let currentOptionButtons: HTMLButtonElement[] = [];
  let previouslyFocused: FocusableLike | null = null;

  const restoreFocus = (): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  };

  const clearOptionListeners = (): void => {
    for (const cleanup of optionListenerCleanups) {
      cleanup();
    }
    optionListenerCleanups = [];
    currentOptionButtons = [];
  };

  const getModalFocusables = (): readonly HTMLButtonElement[] => {
    const out: HTMLButtonElement[] = [];
    for (const btn of currentOptionButtons) {
      if (!btn.disabled && !btn.hidden) {
        out.push(btn);
      }
    }
    if (!leaveBtn.disabled && !leaveBtn.hidden) {
      out.push(leaveBtn);
    }
    return out;
  };

  const backdrop = createEl('div', 'nc-altar-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-altar-title-${nextAltarModalTitleId++}`;
  const dialog = createEl('section', 'nc-altar-card nc-panel-frame');
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);
  dialog.tabIndex = -1;

  const eyebrowEl = createEl('span', 'nc-altar-eyebrow', '❖ 血契古坛 · 以血换赐');
  const titleEl = createEl('h2', 'nc-altar-title', '血契古坛');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-altar-subtitle',
    '古老血契石坛残印犹温，献出存活全队部分气血即可换取本局强力赐福，或暂离古坛保留未启。',
  );
  const metaEl = createEl('p', 'nc-altar-meta nc-num', '');
  const adviceEl = createEl('p', 'nc-altar-advice', '');
  adviceEl.hidden = true;

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);
  dialog.appendChild(adviceEl);

  const optionsWrap = createEl('div', 'nc-altar-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-altar-leave-btn',
    '[0] / [S] / [Esc] 暂离古坛（保留未启，稍后可回）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = LEAVE_FOOTER_SUMMARY;
  safeSetAttr(leaveBtn, 'aria-label', LEAVE_FOOTER_SUMMARY);
  dialog.appendChild(leaveBtn);

  backdrop.appendChild(dialog);

  const invokeChoice = (choice: 'offer' | 'leave'): void => {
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
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing === true) {
      return;
    }
    if (isEditableEventTarget(event.target) || hasHigherOpenDialog()) {
      return;
    }

    const code = event.code ?? '';
    const key = event.key ?? '';

    if (key === 'Tab' || code === 'Tab') {
      // Stop propagation on BOTH wrapping and non-wrapping Tab so battle/stage listeners never intercept it.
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
      const activeIndex = focusables.indexOf(active as HTMLButtonElement);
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

    if (
      code === 'ArrowLeft' ||
      code === 'ArrowUp' ||
      code === 'ArrowRight' ||
      code === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowUp' ||
      key === 'ArrowRight' ||
      key === 'ArrowDown'
    ) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        return;
      }
      const delta =
        code === 'ArrowLeft' || code === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowUp'
          ? -1
          : 1;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const curIdx = focusables.indexOf(active as HTMLButtonElement);
      const nextIdx =
        curIdx === -1 ? 0 : (curIdx + delta + focusables.length) % focusables.length;
      focusables[nextIdx]?.focus?.();
      return;
    }

    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        invokeChoice('offer');
      }
      return;
    }

    if (
      code === 'Digit2' ||
      code === 'Numpad2' ||
      key === '2' ||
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

  function bindOptionClick(btn: HTMLButtonElement, choice: 'offer' | 'leave'): void {
    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(choice);
    };
    btn.addEventListener?.('click', handleClick);
    optionListenerCleanups.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });
  }

  function buildOfferCard(
    offer: AltarOfferModalView,
    kindMeta: AltarKindMeta,
    previews: readonly AltarOfferMemberCostPreview[],
  ): HTMLButtonElement {
    const btn = createEl('button', 'nc-altar-option nc-altar-option--offer');
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.choice = 'offer';
    }

    const head = createEl('div', 'nc-altar-option-head');
    head.appendChild(createEl('span', 'nc-altar-option-key nc-num', '[1]'));
    head.appendChild(createEl('span', 'nc-altar-option-tag', kindMeta.tag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-altar-option-name', `献血立契 · ${kindMeta.title}`));

    const upsideBox = createEl('div', 'nc-altar-upside');
    upsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--upside', '▲ 契约赐福'),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-blessing-headline',
        typeof offer.blessingHeadline === 'string' ? offer.blessingHeadline : '',
      ),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-blessing-detail',
        typeof offer.blessingDetail === 'string' ? offer.blessingDetail : '',
      ),
    );
    const trimmedFallback =
      typeof offer.fallbackNote === 'string' ? offer.fallbackNote.trim() : '';
    if (trimmedFallback.length > 0) {
      upsideBox.appendChild(createEl('p', 'nc-altar-fallback-note', trimmedFallback));
    }
    btn.appendChild(upsideBox);

    const safeLiving = safeInt(offer.livingCount, 0, 99);
    const safePct = safeInt(offer.hpCostPct, 0, 100);
    const safeTotalSacrificed = safeInt(offer.totalHpSacrificed, 0);

    const downsideBox = createEl('div', 'nc-altar-downside');
    downsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--downside', '▼ 血祭代价'),
    );
    const clampSuffix = offer.anyClampedToOneHp === true ? '；已有夜兽触发 1 气血保底。' : '。';
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-cost-summary',
        `全队存活 ${safeLiving} 兽各献最大气血 ${safePct}%（共损 ${safeTotalSacrificed} 气血，保底留 1 气血不致死）${clampSuffix}`,
      ),
    );

    if (previews.length > 0) {
      const stripParts: string[] = [];
      const tooltipParts: string[] = [];
      for (let i = 0; i < previews.length; i += 1) {
        const member = previews[i]!;
        const memberName = member.name;
        const curHp = member.currentHp;
        const maxHp = member.maxHp;
        const loss = member.hpLoss;
        const afterHp = member.hpAfter;
        const desiredLoss = Math.max(1, Math.floor((maxHp * safePct) / 100));
        const clampTag =
          afterHp === 1 && curHp > 0 && (curHp === 1 || desiredLoss >= curHp) ? '(保底)' : '';
        stripParts.push(`${memberName} ${curHp}→${afterHp}${clampTag}`);
        tooltipParts.push(`${memberName} ${curHp}/${maxHp} → ${afterHp}/${maxHp}（-${loss}）`);
      }
      if (stripParts.length > 0) {
        const stripEl = createEl('p', 'nc-altar-member-strip nc-num', stripParts.join(' · '));
        stripEl.title = tooltipParts.join('；');
        downsideBox.appendChild(stripEl);
      }
    }
    const resolvedVitalityHeal = computeVitalityPactHealTotal(offer, previews);
    let netSummary: string | null = null;
    if (resolvedVitalityHeal !== null && safeLiving > 0) {
      const netDelta = resolvedVitalityHeal - safeTotalSacrificed;
      const livingPreviews = previews.filter((m) => m.currentHp > 0);
      const allFullHp =
        livingPreviews.length > 0 && livingPreviews.every((m) => m.currentHp >= m.maxHp);
      const netLabel =
        netDelta > 0
          ? `净 +${netDelta}`
          : netDelta === 0
            ? '净 ±0'
            : allFullHp
              ? `满血净 ${netDelta}`
              : `净 ${netDelta}`;
      const netModifier =
        netDelta > 0
          ? ' nc-altar-net-preview--gain'
          : netDelta < 0
            ? ' nc-altar-net-preview--loss'
            : '';
      netSummary = `净气血：先损 ${safeTotalSacrificed} · 回 +${resolvedVitalityHeal}（${netLabel}）`;
      const netEl = createEl('p', `nc-altar-net-preview${netModifier} nc-num`, netSummary);
      downsideBox.appendChild(netEl);
    }
    btn.appendChild(downsideBox);

    const cleanedHeadline = sanitizeControlChars(offer.blessingHeadline)
      .replace(/\s+/g, ' ')
      .trim();
    const cleanedFallback = sanitizeControlChars(offer.fallbackNote)
      .replace(/\s+/g, ' ')
      .trim();
    const offerSummaryParts: string[] = [`[1] 献血立契 · ${kindMeta.title}`];
    if (cleanedHeadline.length > 0) {
      offerSummaryParts.push(`契约赐福：${cleanedHeadline}`);
    }
    if (cleanedFallback.length > 0 && !cleanedHeadline.includes(cleanedFallback)) {
      offerSummaryParts.push(cleanedFallback);
    }
    const clampSummaryNote =
      offer.anyClampedToOneHp === true ? '，已有夜兽触发 1 气血保底' : '';
    offerSummaryParts.push(
      `血祭代价：全队存活 ${safeLiving} 兽各献最大气血 ${safePct}%，共损 ${safeTotalSacrificed} 气血，保底留 1 气血不致死${clampSummaryNote}`,
    );
    if (netSummary !== null) {
      offerSummaryParts.push(netSummary);
    }
    const offerSummary = sanitizeControlChars(offerSummaryParts.join('；'))
      .replace(/\s+/g, ' ')
      .trim();
    btn.title = offerSummary;
    safeSetAttr(btn, 'aria-label', offerSummary);

    btn.appendChild(createEl('div', 'nc-altar-cta nc-num', '按 [1] 或点击献血立契'));
    bindOptionClick(btn, 'offer');
    return btn;
  }

  function buildLeaveCard(): HTMLButtonElement {
    const btn = createEl('button', 'nc-altar-option nc-altar-option--leave');
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.choice = 'leave';
    }
    btn.title = LEAVE_CARD_SUMMARY;
    safeSetAttr(btn, 'aria-label', LEAVE_CARD_SUMMARY);

    const head = createEl('div', 'nc-altar-option-head');
    head.appendChild(createEl('span', 'nc-altar-option-key nc-num', '[2]'));
    head.appendChild(createEl('span', 'nc-altar-option-tag', '稳妥留存'));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-altar-option-name', '暂离保留'));

    const upsideBox = createEl('div', 'nc-altar-upside nc-altar-upside--leave');
    upsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--upside', '▲ 稳妥前行'),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-blessing-headline nc-altar-blessing-headline--leave',
        '零损气血离坛 · 古坛印记长留',
      ),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-blessing-detail',
        '不消耗气血，保持当前队列状态继续探图。本座古坛印记长留小地图，且不惊动游荡异兽、不增本层敌意。',
      ),
    );
    btn.appendChild(upsideBox);

    const downsideBox = createEl('div', 'nc-altar-downside nc-altar-downside--leave');
    downsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--tradeoff', '▼ 权衡'),
    );
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-cost-summary',
        '暂不启封本座血契古坛，稍后重返此格可按 [E] 再次抉择。',
      ),
    );
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-leave-note',
        '当前存活全员气血保持不变，可先探图补血或整备后再折返立契。',
      ),
    );
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-altar-cta nc-num', '按 [2] 或点击暂离保留'));
    bindOptionClick(btn, 'leave');
    return btn;
  }

  function update(offer: AltarOfferModalView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (offer === null || typeof offer !== 'object' || Array.isArray(offer)) {
      if (openState || lastRenderSignature !== null) {
        clearOptionListeners();
        safeClearChildren(optionsWrap);
        if (adviceEl.textContent !== '') {
          adviceEl.textContent = '';
        }
        if (!adviceEl.hidden) {
          adviceEl.hidden = true;
        }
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

    const previews = sanitizeMemberPreviews(offer.memberPreviews);
    const adviceText = resolveAltarDecisionAdvice(offer);
    const signature = buildOfferSignature(offer, adviceText, previews);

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
    const prevFocusedIdx = currentOptionButtons.indexOf(activeBeforeRender as HTMLButtonElement);
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;

    const matchedKindMeta =
      typeof offer.kind === 'string' &&
      Object.prototype.hasOwnProperty.call(ALTAR_KIND_META, offer.kind)
        ? ALTAR_KIND_META[offer.kind]
        : undefined;
    const kindMeta = matchedKindMeta ?? ALTAR_KIND_META.vitality_pact;
    const safeFloor = Math.min(MAX_DISPLAY_FLOOR, safeInt(offer.floor, 1));
    const safePct = safeInt(offer.hpCostPct, 0, 100);
    const safeLiving = safeInt(offer.livingCount, 0, 99);
    const safeTotalSacrificed = safeInt(offer.totalHpSacrificed, 0);
    const clampMeta = offer.anyClampedToOneHp === true ? ' · 含保底留 1 血' : '';

    titleEl.textContent = `第 ${safeFloor} 层 · 血契古坛（${kindMeta.title}）`;
    metaEl.textContent = `血祭比例 ${safePct}% 最大气血 · 存活 ${safeLiving} 兽 · 共损 ${safeTotalSacrificed} 气血${clampMeta}`;
    adviceEl.textContent = adviceText;
    adviceEl.hidden = adviceText.length === 0;

    clearOptionListeners();
    safeClearChildren(optionsWrap);

    const offerBtn = buildOfferCard(offer, kindMeta, previews);
    const leaveCardBtn = buildLeaveCard();
    currentOptionButtons = [offerBtn, leaveCardBtn];
    optionsWrap.appendChild(offerBtn);
    optionsWrap.appendChild(leaveCardBtn);

    if (!wasOpen) {
      (currentOptionButtons[0] ?? leaveBtn).focus?.();
    } else if (!hadFocusOnLeave) {
      const clampedIdx =
        prevFocusedIdx >= 0
          ? Math.min(prevFocusedIdx, Math.max(0, currentOptionButtons.length - 1))
          : 0;
      (currentOptionButtons[clampedIdx] ?? leaveBtn).focus?.();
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
    if (adviceEl.textContent !== '') {
      adviceEl.textContent = '';
    }
    if (!adviceEl.hidden) {
      adviceEl.hidden = true;
    }
    clearOptionListeners();
    safeClearChildren(optionsWrap);
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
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

  return { root: backdrop, update, isOpen, destroy };
}
