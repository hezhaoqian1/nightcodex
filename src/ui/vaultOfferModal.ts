/**
 * Standalone Accessible Treasure Vault Choice Modal (藏器宝库) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `VaultPromptView | null` snapshots; zero game logic or state mutation.
 * - Renders two risk/reward actions (`[1] 破印夺珍` vs `[2] 慎启偏匣`) plus `[0]/[S]/[Esc]`
 *   leave control with explicit upside/downside tradeoffs and live integer previews.
 * - Works headlessly even when `globalThis.HTMLElement` is undefined; traps `Tab`/`Shift+Tab`
 *   in capture phase (stopping immediate propagation on both wrapping and non-wrapping Tab),
 *   swallows repeat shortcut events cleanly, and cleans up every DOM node & listener in `destroy()`.
 */

import type { VaultChoice } from '../sim/index';
import type { VaultPromptView } from './viewModel';

export interface VaultOfferModalCallbacks {
  readonly onChoose: (choice: VaultChoice) => void;
}

export interface VaultOfferModalController {
  update(prompt: VaultPromptView | null): void;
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

const VAULT_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g;
const VAULT_LEAVE_TOOLTIP =
  '暂离藏器宝库并关闭抉择窗，宝匣保持未启封状态，本层稍后可再重访（快捷键 [0]、[S] 或 [Esc]）';
const VAULT_LEAVE_ARIA =
  '暂离藏器宝库，保持未启封状态，稍后可重访（快捷键 0、S 或 Esc）';

function sanitizeControlText(raw: string): string {
  return raw.replace(VAULT_CONTROL_CHAR_RE, ' ').trim();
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

function formatVaultOptionTooltip(
  shortcut: string,
  name: string,
  upsideText: string,
  downsideText: string,
): string {
  const safeShortcut = sanitizeControlText(shortcut);
  const safeName = sanitizeControlText(name);
  const safeUpside = sanitizeControlText(upsideText);
  const safeDownside = sanitizeControlText(downsideText);
  const sep = safeUpside.length > 0 && !safeUpside.endsWith('。') ? '；' : ' ';
  return `按 ${safeShortcut} 选择${safeName}：${safeUpside}${sep}${safeDownside}`;
}

const MAX_DISPLAY_FLOOR = 99;
const MAX_DISPLAY_NEARBY = 99;
const MAX_DISPLAY_INT = 999_999;

function safeInt(
  value: number,
  min = 0,
  fallback = min,
  max = MAX_DISPLAY_INT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function resolveVaultDecisionAdvice(
  prompt: VaultPromptView | null | undefined,
): string {
  if (prompt === null || typeof prompt !== 'object' || Array.isArray(prompt)) {
    return '';
  }
  const safeNearby = safeInt(prompt.nearbyAlertableCount, 0, 0);
  const cappedNearby = Math.min(MAX_DISPLAY_NEARBY, safeNearby);
  const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
  const safePlunderHostilityAfter = safeInt(
    prompt.plunderHostilityAfter,
    0,
    safeFloorHostility,
  );
  const actualHostilityDelta = Math.max(0, safePlunderHostilityAfter - safeFloorHostility);
  const hasHigh = prompt.hasUnownedHighTierRelic === true;
  const hasCommon = prompt.hasUnownedCommonRelic === true;

  if (!hasHigh && !hasCommon) {
    if (safeNearby > 0) {
      return `提示：遗物已收齐，[1] 全队回血充能惊动 ${cappedNearby} 处；[2] 零惊动主战回血，[0] 可暂留。`;
    }
    return '提示：遗物已收齐，[1] 全队回血充能、[2] 零敌意主战回血；满血可 [0] 暂留折返。';
  }
  if (!hasHigh && hasCommon) {
    if (safeNearby > 0) {
      return `提示：高阶遗物已齐，破印将惊动 ${cappedNearby} 处异兽；直接选 [2] 慎启偏匣零惊动零敌意取常品。`;
    }
    return '提示：高阶遗物已收齐，按 [2] 慎启偏匣即可零敌意取常品遗物，暂留不会关闭宝库。';
  }
  if (hasHigh && !hasCommon) {
    if (safeNearby > 0) {
      if (actualHostilityDelta > 0) {
        return `提示：常品已齐，[1] 稀珍优先惊动 ${cappedNearby} 处敌意 +${actualHostilityDelta}；[2] 零惊动取精良/稀珍。`;
      }
      return `提示：常品已齐，敌意已满不增，[1] 稀珍优先惊动 ${cappedNearby} 处；[2] 零惊动取精良/稀珍。`;
    }
    if (actualHostilityDelta > 0) {
      return `提示：常品已齐，[2] 零敌意取精良/稀珍；求稀珍优先选 [1] 破印（敌意 +${actualHostilityDelta}）。`;
    }
    return '提示：常品已齐且无惊动、敌意已满不增，选 [1] 破印稀珍优先即可；[2] 亦取精良/稀珍。';
  }
  if (safeNearby > 0) {
    return `提示：破印将惊动周边 ${cappedNearby} 处异兽追击！若队内残血，建议选 [2] 慎启偏匣零惊动取遗物。`;
  }
  return '提示：周边暂无异兽会被惊动，此时按 [1] 破印夺珍可低风险直取高阶遗物！';
}

function buildPromptSignature(prompt: VaultPromptView, adviceText: string): string {
  const safeFloor = Math.min(MAX_DISPLAY_FLOOR, safeInt(prompt.floor, 1, 1));
  const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
  const safePlunderHostilityAfter = safeInt(prompt.plunderHostilityAfter, 0, safeFloorHostility);
  const safeAlertRadius = safeInt(prompt.alertRadius, 0, 0);
  const safeNearbyCount = Math.min(MAX_DISPLAY_NEARBY, safeInt(prompt.nearbyAlertableCount, 0, 0));
  const safePlunderHeal = safeInt(prompt.plunderFallbackTotalHeal, 0, 0);
  const safeSkimHeal = safeInt(prompt.skimFallbackHeal, 0, 0);
  return [
    typeof prompt.vaultId === 'string' ? prompt.vaultId : '',
    String(safeFloor),
    String(safeFloorHostility),
    String(safePlunderHostilityAfter),
    String(safeAlertRadius),
    String(safeNearbyCount),
    prompt.hasUnownedHighTierRelic === true ? '1' : '0',
    prompt.hasUnownedCommonRelic === true ? '1' : '0',
    String(safePlunderHeal),
    String(safeSkimHeal),
    adviceText,
  ].join('\u001f');
}

let nextVaultModalTitleId = 1;

export function mountVaultOfferModal(
  container: HTMLElement,
  callbacks: VaultOfferModalCallbacks,
): VaultOfferModalController {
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

  const backdrop = createEl('div', 'nc-vault-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-vault-title-${nextVaultModalTitleId++}`;
  const dialog = createEl('section', 'nc-vault-card nc-panel-frame');
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);

  const eyebrowEl = createEl('span', 'nc-vault-eyebrow', '◆ 藏器宝库 · 破印抉择');
  const titleEl = createEl('h2', 'nc-vault-title', '藏器宝库');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-vault-subtitle',
    '青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则稳取常品而无敌意之虞。',
  );
  const metaEl = createEl('p', 'nc-vault-meta nc-num', '');
  const adviceEl = createEl('p', 'nc-vault-advice', '');
  adviceEl.hidden = true;

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);
  dialog.appendChild(adviceEl);

  const optionsWrap = createEl('div', 'nc-vault-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-vault-leave-btn',
    '[0] / [S] / [Esc] 暂离保留（保持未启封，稍后可重访）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = VAULT_LEAVE_TOOLTIP;
  safeSetAttr(leaveBtn, 'aria-label', VAULT_LEAVE_ARIA);
  dialog.appendChild(leaveBtn);

  backdrop.appendChild(dialog);

  const invokeChoice = (choice: VaultChoice): void => {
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

    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        invokeChoice('plunder');
      }
      return;
    }
    if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        invokeChoice('skim');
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

  function buildOptionButton(config: {
    readonly choice: 'plunder' | 'skim';
    readonly modifierClass: string;
    readonly shortcut: string;
    readonly tag: string;
    readonly name: string;
    readonly upsideText: string;
    readonly downsideText: string;
    readonly cta: string;
  }): HTMLButtonElement {
    const btn = createEl('button', `nc-vault-option ${config.modifierClass}`);
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.choice = config.choice;
    }
    const optionTooltip = formatVaultOptionTooltip(
      config.shortcut,
      config.name,
      config.upsideText,
      config.downsideText,
    );
    btn.title = optionTooltip;
    safeSetAttr(btn, 'aria-label', optionTooltip);

    const head = createEl('div', 'nc-vault-option-head');
    head.appendChild(createEl('span', 'nc-vault-option-key nc-num', config.shortcut));
    head.appendChild(createEl('span', 'nc-vault-option-tag', config.tag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-vault-option-name', config.name));
    btn.appendChild(createEl('p', 'nc-vault-upside', config.upsideText));
    btn.appendChild(createEl('p', 'nc-vault-downside', config.downsideText));
    btn.appendChild(createEl('div', 'nc-vault-cta nc-num', config.cta));

    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(config.choice);
    };
    btn.addEventListener?.('click', handleClick);
    optionListenerCleanups.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });

    return btn;
  }

  function update(prompt: VaultPromptView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (prompt === null || typeof prompt !== 'object' || Array.isArray(prompt)) {
      if (openState || lastRenderSignature !== null) {
        clearOptionListeners();
        safeClearChildren(optionsWrap);
        adviceEl.textContent = '';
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

    const adviceText = resolveVaultDecisionAdvice(prompt);
    const signature = buildPromptSignature(prompt, adviceText);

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

    const safeFloor = Math.min(MAX_DISPLAY_FLOOR, safeInt(prompt.floor, 1, 1));
    const safeAlertRadius = safeInt(prompt.alertRadius, 0, 0);
    const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
    const safePlunderHostilityAfter = safeInt(
      prompt.plunderHostilityAfter,
      0,
      safeFloorHostility,
    );
    const walkLimit = safeAlertRadius + 4;
    const actualHostilityDelta = Math.max(0, safePlunderHostilityAfter - safeFloorHostility);
    const safeNearbyCount = Math.min(
      MAX_DISPLAY_NEARBY,
      safeInt(prompt.nearbyAlertableCount, 0, 0),
    );
    const safePlunderHeal = safeInt(prompt.plunderFallbackTotalHeal, 0, 0);
    const safeSkimHeal = safeInt(prompt.skimFallbackHeal, 0, 0);
    const hasHigh = prompt.hasUnownedHighTierRelic === true;
    const hasCommon = prompt.hasUnownedCommonRelic === true;

    titleEl.textContent = `第 ${safeFloor} 层 · 藏器宝库`;
    subtitleEl.textContent =
      safeNearbyCount > 0
        ? '青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则稳取常品而无敌意之虞。'
        : actualHostilityDelta > 0
          ? '青铜宝匣封印犹存，近邻无游荡敌兽，破印夺珍可求稀珍且不惊动追击（仅增本层敌意），慎启偏匣则稳取常品而无敌意之虞。'
          : '青铜宝匣封印犹存，近邻无游荡敌兽且本层敌意已达上限，破印夺珍可不惊动追击直取稀珍，慎启偏匣则稳取常品。';
    metaEl.textContent =
      safeNearbyCount > 0
        ? `本层敌意 ${safeFloorHostility} · 惊动直距 ${safeAlertRadius} 格（步距上限 ${walkLimit} 格） · 附近可惊动非首领异兽 ${safeNearbyCount} 只`
        : `本层敌意 ${safeFloorHostility} · 近邻无游荡敌兽 · 开启不会引动追击`;
    adviceEl.textContent = adviceText;
    adviceEl.hidden = adviceText.length === 0;

    clearOptionListeners();
    safeClearChildren(optionsWrap);

    const plunderHealNote =
      safePlunderHeal > 0
        ? `预计回复 +${safePlunderHeal} 气血`
        : '当前存活成员已满血';
    const plunderUpside = hasHigh
      ? '▲ 增益：优先启封稀珍遗物（全拥则全队回血 +25% 并 +1 充能）。'
      : hasCommon
        ? '▲ 增益：稀珍遗物已全拥，改启未持常品遗物（全拥则全队回血 +25% 并 +1 充能）。'
        : `▲ 增益：遗物已尽收，存活成员回血 +25%（${plunderHealNote}）并存活成员充能 +1。`;

    const hostilityNote =
      actualHostilityDelta > 0
        ? `且本层敌意 +${actualHostilityDelta}（${safeFloorHostility} → ${safePlunderHostilityAfter}）`
        : `且本层敌意维持 ${safePlunderHostilityAfter}（已达宝库上限）`;
    const calmHostilityNote =
      actualHostilityDelta > 0
        ? `仅本层敌意 +${actualHostilityDelta}（${safeFloorHostility} → ${safePlunderHostilityAfter}）`
        : `且本层敌意维持 ${safePlunderHostilityAfter}（已达宝库上限）`;
    const plunderDownside =
      safeNearbyCount > 0
        ? `▼ 风险：惊动直距 ${safeAlertRadius} 格内（步距 ≤ ${walkLimit} 格）共 ${safeNearbyCount} 只非首领异兽，${hostilityNote}；启封后宝匣即空。`
        : `▼ 权衡：近邻无游荡敌兽，开启不会引动追击，${calmHostilityNote}；启封后宝匣即空。`;

    const plunderBtn = buildOptionButton({
      choice: 'plunder',
      modifierClass: 'nc-vault-option--plunder',
      shortcut: '[1]',
      tag: safeNearbyCount > 0 ? '高险稀珍' : '静谧夺珍',
      name: '破印夺珍',
      upsideText: plunderUpside,
      downsideText: plunderDownside,
      cta: '按 [1] 或点击破印夺珍',
    });

    const skimHealNote =
      safeSkimHeal > 0
        ? `预计回复 +${safeSkimHeal} 气血`
        : '当前主战已满血';
    const skimUpside = hasCommon
      ? '▲ 增益：优先取用常品遗物（全拥则主战回血 +15%）。全程零敌意增幅，适合低血稳健探路。'
      : hasHigh
        ? '▲ 增益：常品遗物已全拥，改取未持遗物（全拥则主战回血 +15%）。稳健取珍而无敌意增幅。'
        : `▲ 增益：遗物已尽收，主战回血 +15%（${skimHealNote}）。全程零敌意增幅，稳健休整。`;

    const skimCalmLead =
      safeNearbyCount > 0 ? '零敌意增幅、不惊动周边异兽' : '零敌意增幅';
    const skimDownside = hasCommon
      ? `▼ 权衡：${skimCalmLead}，仅取偏匣常品而不启主匣稀珍；启封后宝匣即空。`
      : `▼ 权衡：${skimCalmLead}；启封后宝匣即空。`;

    const skimBtn = buildOptionButton({
      choice: 'skim',
      modifierClass: 'nc-vault-option--skim',
      shortcut: '[2]',
      tag: '稳健取用',
      name: '慎启偏匣',
      upsideText: skimUpside,
      downsideText: skimDownside,
      cta: '按 [2] 或点击慎启偏匣',
    });

    currentOptionButtons = [plunderBtn, skimBtn];
    optionsWrap.appendChild(plunderBtn);
    optionsWrap.appendChild(skimBtn);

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
    adviceEl.textContent = '';
    adviceEl.hidden = true;
    clearOptionListeners();
    safeClearChildren(optionsWrap);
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
