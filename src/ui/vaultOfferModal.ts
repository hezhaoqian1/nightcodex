/**
 * Standalone Accessible Treasure Vault Choice Modal (藏器宝库) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `VaultPromptView | null` snapshots; zero game logic or state mutation.
 * - Renders two risk/reward actions (`[1] 破印夺珍` vs `[2] 慎启偏匣`) plus `[0]/[S]/[Esc]`
 *   leave control with explicit upside/downside tradeoffs and live integer previews.
 * - Works headlessly even when `globalThis.HTMLElement` is undefined; guards Windows IME
 *   (`isComposing` / `key === 'Process'`), cycles focus via `Arrow*`, traps `Tab`/`Shift+Tab`
 *   in capture phase (stopping immediate propagation on both wrapping and non-wrapping Tab),
 *   swallows repeat shortcut events cleanly, respects stacked higher dialogs, and cleans up
 *   every DOM node & listener in `destroy()`.
 */

import type { VaultChoice } from '../sim/index';
import type { VaultPromptView } from './viewModel';

export interface VaultOfferModalCallbacks {
  readonly onChoose: (choice: VaultChoice) => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface VaultOfferModalController {
  update(prompt: VaultPromptView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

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

function safeInt(value: number, min = 0, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.floor(value));
}

function buildPromptSignature(prompt: VaultPromptView): string {
  const safeFloor = safeInt(prompt.floor, 1, 1);
  const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
  const safePlunderHostilityAfter = safeInt(prompt.plunderHostilityAfter, 0, safeFloorHostility);
  const safeAlertRadius = safeInt(prompt.alertRadius, 0, 0);
  const safeNearbyCount = safeInt(prompt.nearbyAlertableCount, 0, 0);
  const safePlunderHeal = safeInt(prompt.plunderFallbackTotalHeal, 0, 0);
  const safeSkimHeal = safeInt(prompt.skimFallbackHeal, 0, 0);
  return [
    String(prompt.vaultId ?? ''),
    String(safeFloor),
    String(safeFloorHostility),
    String(safePlunderHostilityAfter),
    String(safeAlertRadius),
    String(safeNearbyCount),
    prompt.hasUnownedHighTierRelic ? '1' : '0',
    prompt.hasUnownedUncommonRelic === undefined ? '' : prompt.hasUnownedUncommonRelic ? '1' : '0',
    prompt.hasUnownedCommonRelic ? '1' : '0',
    String(safePlunderHeal),
    String(safeSkimHeal),
  ].join('\u001f');
}

function buildVaultSubtitle(params: {
  readonly hasHighTier: boolean;
  readonly hasCommon: boolean;
  readonly hasSkimFallbackRelic: boolean;
  readonly nearbyCount: number;
  readonly hostilityDelta: number;
}): string {
  const { hasHighTier, hasCommon, hasSkimFallbackRelic, nearbyCount, hostilityDelta } = params;
  const allRelicsOwned = !hasHighTier && !hasCommon && !hasSkimFallbackRelic;

  if (allRelicsOwned) {
    if (nearbyCount > 0) {
      return '本局遗物已尽数收入囊中，破印夺珍可转为全队回血并充能却惊动周边异兽，慎启偏匣则稳健休整而无敌意之虞。';
    }
    return hostilityDelta > 0
      ? '本局遗物已尽数收入囊中，破印夺珍可不惊动追击转为全队回血并充能（仅增本层敌意），慎启偏匣则稳健休整而无敌意之虞。'
      : '本局遗物已尽数收入囊中且本层敌意已达上限，破印夺珍可不惊动追击转为全队回血并充能，慎启偏匣则稳健休整。';
  }

  if (hasHighTier && !hasCommon && !hasSkimFallbackRelic) {
    if (nearbyCount > 0) {
      return '偏匣常品已尽，破印夺珍仍可求主匣稀珍却惊动周边异兽，慎启偏匣则改为主战稳健休整而无敌意之虞。';
    }
    return hostilityDelta > 0
      ? '偏匣常品已尽，破印夺珍可不惊动追击仍求主匣稀珍（仅增本层敌意），慎启偏匣则改为主战稳健休整而无敌意之虞。'
      : '偏匣常品已尽且本层敌意已达上限，破印夺珍可不惊动追击直取主匣稀珍，慎启偏匣则改为主战稳健休整。';
  }

  if (!hasHighTier) {
    const plunderGoal = hasCommon ? '改启常品' : '转为全队回血并充能';
    const skimGoal = hasCommon ? '稳取常品' : '稳取未持遗物';
    if (nearbyCount > 0) {
      return `主匣高阶遗物已尽，破印夺珍${plunderGoal}却惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
    }
    return hostilityDelta > 0
      ? `主匣高阶遗物已尽，破印夺珍可不惊动追击${plunderGoal}（仅增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
      : `主匣高阶遗物已尽且本层敌意已达上限，破印夺珍可不惊动追击${plunderGoal}，慎启偏匣则${skimGoal}。`;
  }

  const skimGoal = hasCommon ? '稳取常品' : '稳取未持遗物';
  if (nearbyCount > 0) {
    return `青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
  }
  return hostilityDelta > 0
    ? `青铜宝匣封印犹存，破印夺珍可求稀珍且不惊动追击（仅增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
    : `青铜宝匣封印犹存，本层敌意已达上限，破印夺珍可不惊动追击直取稀珍，慎启偏匣则${skimGoal}。`;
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

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
      return null;
    }
    try {
      return window.getComputedStyle(el as Element) ?? null;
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
    const candidate = node as { readonly nodeType?: unknown };
    return typeof candidate.nodeType === 'number' && candidate.nodeType !== 1;
  };

  const getNextParent = (node: {
    readonly parentElement?: unknown;
    readonly parentNode?: unknown;
  }): unknown => {
    try {
      return node.parentElement !== undefined ? node.parentElement : (node.parentNode ?? null);
    } catch {
      return null;
    }
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
    try {
      const ancestors = new Set<unknown>();
      let cur: unknown = a;
      let depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (isNonElementNode(cur)) {
          break;
        }
        ancestors.add(cur);
        depth += 1;
        cur = getNextParent(
          cur as { readonly parentElement?: unknown; readonly parentNode?: unknown },
        );
      }
      cur = b;
      depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if (isNonElementNode(cur)) {
          break;
        }
        if (ancestors.has(cur)) {
          return cur;
        }
        depth += 1;
        cur = getNextParent(
          cur as { readonly parentElement?: unknown; readonly parentNode?: unknown },
        );
      }
      return null;
    } catch {
      return null;
    }
  };

  const isElementVisible = (el: unknown): boolean => {
    try {
      if (isNonElementNode(el)) {
        return false;
      }
      const start = el as {
        readonly closest?: (selector: string) => unknown;
      };
      if (typeof start.closest === 'function') {
        try {
          if (start.closest('[hidden]') != null) {
            return false;
          }
        } catch {
          // Ignore restricted/proxy DOM closest() errors and continue ancestor walk.
        }
      }
      let cur: unknown = el;
      let depth = 0;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (isNonElementNode(cur)) {
          break;
        }
        depth += 1;
        const candidate = cur as {
          readonly hidden?: unknown;
          readonly getAttribute?: (name: string) => string | null;
          readonly style?: { readonly display?: unknown; readonly visibility?: unknown };
          readonly parentElement?: unknown;
          readonly parentNode?: unknown;
        };
        if (candidate.hidden === true) {
          return false;
        }
        if (typeof candidate.getAttribute === 'function') {
          try {
            if (
              candidate.getAttribute('aria-hidden') === 'true' ||
              candidate.getAttribute('hidden') != null
            ) {
              return false;
            }
          } catch {
            // Ignore restricted DOM getAttribute() errors.
          }
        }
        try {
          const inlineStyle = candidate.style;
          if (inlineStyle?.display === 'none' || inlineStyle?.visibility === 'hidden') {
            return false;
          }
        } catch {
          // Ignore restricted/proxy DOM style getter errors and continue to computed style check.
        }
        const computed = getComputedStyleSafe(cur);
        if (computed !== null && (computed.display === 'none' || computed.visibility === 'hidden')) {
          return false;
        }
        cur = getNextParent(candidate);
      }
      return true;
    } catch {
      return false;
    }
  };

  const getEffectiveZIndex = (el: unknown, stopAt: unknown): number | null => {
    try {
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 32) {
        if ((stopAt !== null && cur === stopAt) || isNonElementNode(cur)) {
          break;
        }
        depth += 1;
        const node = cur as {
          readonly style?: { readonly zIndex?: unknown };
          readonly parentElement?: unknown;
          readonly parentNode?: unknown;
        };
        let raw: unknown;
        try {
          raw = node.style?.zIndex;
        } catch {
          raw = undefined;
        }
        if (raw === undefined || raw === null || raw === '' || raw === 'auto') {
          raw = getComputedStyleSafe(cur)?.zIndex;
        }
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          outermost = raw;
        } else if (typeof raw === 'string') {
          const trimmed = raw.trim();
          if (trimmed !== '' && trimmed !== 'auto') {
            const parsed = Number(trimmed);
            if (Number.isFinite(parsed)) {
              outermost = parsed;
            }
          }
        }
        cur = getNextParent(node);
      }
      return outermost;
    } catch {
      return null;
    }
  };

  const captureShouldRestoreFocusBeforeClose = (): boolean => {
    try {
      if (typeof document === 'undefined') {
        return true;
      }
      const active: unknown = document.activeElement ?? null;
      return active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
    } catch {
      return false;
    }
  };

  const restoreFocus = (shouldRestore: boolean): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (!shouldRestore || target === null) {
      return;
    }
    try {
      if (!isDocumentRootElement(target) && isElementVisible(target)) {
        focusElementSafely(target);
      }
    } catch {
      // Ignore restricted/detached DOM focus errors.
    }
  };

  const clearOptionListeners = (): void => {
    const cleanups = optionListenerCleanups;
    optionListenerCleanups = [];
    currentOptionButtons = [];
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Continue removing remaining option listeners.
      }
    }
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
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.tabIndex = -1;

  const eyebrowEl = createEl('span', 'nc-vault-eyebrow', '◆ 藏器宝库 · 破印抉择');
  const titleEl = createEl('h2', 'nc-vault-title', '藏器宝库');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-vault-subtitle',
    '青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则稳取常品而无敌意之虞。',
  );
  const metaEl = createEl('p', 'nc-vault-meta nc-num', '');

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);

  const optionsWrap = createEl('div', 'nc-vault-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-vault-leave-btn',
    '[0] / [S] / [Esc] 暂离保留（保持未启封，稍后可重访）',
  );
  leaveBtn.type = 'button';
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

  function hasHigherOpenDialog(allowSameZEarlierActive = false): boolean {
    try {
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      let activeDialog: HTMLElement | null = null;
      if (active !== null && typeof (active as Element).closest === 'function') {
        try {
          activeDialog =
            ((active as Element).closest('[role="dialog"]') as HTMLElement | null | undefined) ??
            null;
        } catch {
          activeDialog = null;
        }
      }
      const selfZ = getEffectiveZIndex(dialog, container) ?? 0;

      if (typeof container.querySelectorAll === 'function') {
        let dialogs: ArrayLike<Element> | null = null;
        try {
          dialogs = container.querySelectorAll('[role="dialog"]');
        } catch {
          dialogs = null;
        }
        if (dialogs != null && typeof dialogs.length === 'number') {
          let selfIdx = -1;
          let activeDialogIdx = -1;
          for (let i = 0; i < dialogs.length; i += 1) {
            const dlg = dialogs[i] as HTMLElement | undefined;
            if (!dlg) {
              continue;
            }
            if (dlg === dialog) {
              selfIdx = i;
            }
            if (activeDialog !== null && dlg === activeDialog) {
              activeDialogIdx = i;
            }
          }
          if (selfIdx >= 0) {
            for (let i = 0; i < dialogs.length; i += 1) {
              const dlg = dialogs[i] as HTMLElement | undefined;
              if (!dlg || dlg === dialog || !isElementVisible(dlg)) {
                continue;
              }
              const otherZ = getEffectiveZIndex(dlg, container) ?? 0;
              if (otherZ > selfZ || (otherZ === selfZ && i > selfIdx)) {
                return true;
              }
            }
            if (activeDialog !== null && activeDialog !== dialog && isElementVisible(activeDialog)) {
              if (activeDialogIdx < 0) {
                const lca = findLowestCommonAncestor(dialog, activeDialog);
                const selfLcaZ = getEffectiveZIndex(dialog, lca) ?? 0;
                const activeLcaZ = getEffectiveZIndex(activeDialog, lca) ?? 0;
                return activeLcaZ >= selfLcaZ;
              }
              if (allowSameZEarlierActive) {
                const activeZ = getEffectiveZIndex(activeDialog, container) ?? 0;
                if (activeZ >= selfZ) {
                  return true;
                }
              }
            }
            return false;
          }
        }
      }
      if (activeDialog !== null && activeDialog !== dialog && isElementVisible(activeDialog)) {
        const lca = findLowestCommonAncestor(dialog, activeDialog);
        const selfLcaZ = getEffectiveZIndex(dialog, lca) ?? 0;
        const activeLcaZ = getEffectiveZIndex(activeDialog, lca) ?? 0;
        return activeLcaZ >= selfLcaZ;
      }
      return false;
    } catch {
      return false;
    }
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
    if (isEditableEventTarget(event.target) || hasHigherOpenDialog(true)) {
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
          focusElementSafely(last);
          targetBtn = last;
        } else {
          targetBtn = focusables[activeIndex - 1] ?? null;
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        focusElementSafely(first);
        targetBtn = first;
      } else {
        targetBtn = active === dialog ? first : (focusables[activeIndex + 1] ?? null);
      }
      if (targetBtn !== null && (focusables.length > 1 || targetBtn !== active)) {
        callbacks.onUiSound?.('focus');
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
        focusElementSafely(dialog);
        return;
      }
      const delta =
        code === 'ArrowLeft' || code === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowUp'
          ? -1
          : 1;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const curIdx = focusables.indexOf(active as HTMLButtonElement);
      const nextIdx =
        curIdx === -1
          ? delta < 0
            ? focusables.length - 1
            : 0
          : (curIdx + delta + focusables.length) % focusables.length;
      const targetBtn = focusables[nextIdx];
      if (targetBtn) {
        focusElementSafely(targetBtn);
        if (focusables.length > 1 || targetBtn !== active) {
          callbacks.onUiSound?.('focus');
        }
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

  leaveBtn.addEventListener('click', onLeaveClick);
  container.appendChild(backdrop);

  function buildOptionButton(config: {
    readonly choice: 'plunder' | 'skim';
    readonly modifierClass: string;
    readonly shortcut: string;
    readonly tag: string;
    readonly name: string;
    readonly upsideText: string;
    readonly upsideTitle?: string;
    readonly downsideText: string;
    readonly cta: string;
  }): HTMLButtonElement {
    const btn = createEl('button', `nc-vault-option ${config.modifierClass}`);
    btn.type = 'button';
    btn.dataset.choice = config.choice;

    const head = createEl('div', 'nc-vault-option-head');
    head.appendChild(createEl('span', 'nc-vault-option-key nc-num', config.shortcut));
    head.appendChild(createEl('span', 'nc-vault-option-tag', config.tag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-vault-option-name', config.name));
    const upsideEl = createEl('p', 'nc-vault-upside', config.upsideText);
    if (config.upsideTitle) {
      upsideEl.title = config.upsideTitle;
    }
    btn.appendChild(upsideEl);
    btn.appendChild(createEl('p', 'nc-vault-downside', config.downsideText));
    btn.appendChild(createEl('div', 'nc-vault-cta nc-num', config.cta));

    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(config.choice);
    };
    btn.addEventListener('click', handleClick);
    optionListenerCleanups.push(() => {
      btn.removeEventListener('click', handleClick);
    });

    return btn;
  }

  function update(prompt: VaultPromptView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (prompt == null) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      let shouldRestore = false;
      try {
        shouldRestore =
          wasOpen && !hasHigherOpenDialog(true) && captureShouldRestoreFocusBeforeClose();
      } catch {
        shouldRestore = false;
      } finally {
        if (openState || lastRenderSignature !== null) {
          clearOptionListeners();
          try {
            replaceElementChildren(optionsWrap, []);
          } catch {
            // Ignore restricted DOM teardown errors.
          }
        }
        openState = false;
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
        lastRenderSignature = null;
      }
      if (wasOpen) {
        restoreFocus(shouldRestore);
      }
      return;
    }

    const signature = buildPromptSignature(prompt);

    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active: unknown = document.activeElement ?? null;
        previouslyFocused =
          !hasHigherOpenDialog(false) &&
          isFocusableLike(active) &&
          !isDocumentRootElement(active) &&
          !isNodeInside(backdrop, active)
            ? active
            : null;
      }
    }

    openState = true;

    if (signature === lastRenderSignature) {
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      return;
    }
    lastRenderSignature = signature;

    const activeBeforeRender =
      typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    const prevFocusedIdx = currentOptionButtons.indexOf(activeBeforeRender as HTMLButtonElement);
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);

    const safeFloor = safeInt(prompt.floor, 1, 1);
    const safeAlertRadius = safeInt(prompt.alertRadius, 0, 0);
    const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
    const safePlunderHostilityAfter = safeInt(
      prompt.plunderHostilityAfter,
      0,
      safeFloorHostility,
    );
    const walkLimit = safeAlertRadius + 4;
    const actualHostilityDelta = Math.max(0, safePlunderHostilityAfter - safeFloorHostility);
    const safeNearbyCount = safeInt(prompt.nearbyAlertableCount, 0, 0);
    const safePlunderHeal = safeInt(prompt.plunderFallbackTotalHeal, 0, 0);
    const safeSkimHeal = safeInt(prompt.skimFallbackHeal, 0, 0);
    const hasHighTier = Boolean(prompt.hasUnownedHighTierRelic);
    const hasCommon = Boolean(prompt.hasUnownedCommonRelic);
    const hasSkimFallbackRelic = Boolean(
      prompt.hasUnownedUncommonRelic ?? prompt.hasUnownedHighTierRelic,
    );

    titleEl.textContent = `第 ${safeFloor} 层 · 藏器宝库`;
    subtitleEl.textContent = buildVaultSubtitle({
      hasHighTier,
      hasCommon,
      hasSkimFallbackRelic,
      nearbyCount: safeNearbyCount,
      hostilityDelta: actualHostilityDelta,
    });
    metaEl.textContent =
      safeNearbyCount > 0
        ? `本层敌意 ${safeFloorHostility} · 惊动直距 ${safeAlertRadius} 格（步距上限 ${walkLimit} 格） · 附近可惊动非首领异兽 ${safeNearbyCount} 只`
        : `本层敌意 ${safeFloorHostility} · 近邻无游荡敌兽 · 开启不会引动追击`;

    clearOptionListeners();

    const plunderHealNote =
      safePlunderHeal > 0
        ? `预计回复 +${safePlunderHeal} 气血`
        : '当前存活成员已满血';
    const plunderUpside = hasHighTier
      ? '▲ 增益：优先启封稀珍遗物（若均已持有则改为全队回血 +25% 并 +1 充能）。'
      : hasCommon
        ? '▲ 增益：稀珍遗物已尽收，改启未持常品遗物（若均已持有则改为全队回血 +25% 并 +1 充能）。'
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
      tag: hasHighTier
        ? safeNearbyCount > 0
          ? '高险稀珍'
          : '静谧夺珍'
        : hasCommon
          ? safeNearbyCount > 0
            ? '高险取器'
            : '静谧取器'
          : safeNearbyCount > 0
            ? '高险回元'
            : '静谧回元',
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
      : hasSkimFallbackRelic
        ? '▲ 增益：常品遗物已全拥，改取未持遗物（全拥则主战回血 +15%）。稳健取珍而无敌意增幅。'
        : hasHighTier
          ? `▲ 增益：偏匣已尽，主战回血 +15%（${skimHealNote}）。全程零敌意增幅，稳健休整。`
          : `▲ 增益：遗物已尽收，主战回血 +15%（${skimHealNote}）。全程零敌意增幅，稳健休整。`;
    const skimUpsideTitle = hasCommon
      ? '优先取用常品遗物（若均已持有则主战回血 +15%）。全程零敌意增幅，适合低血稳健探路。'
      : hasSkimFallbackRelic
        ? '常品遗物已尽收，改取未持遗物（若均已持有则主战回血 +15%）。稳健取珍而无敌意增幅。'
        : undefined;

    let skimDownside: string;
    if (safeNearbyCount > 0) {
      if (hasCommon) {
        skimDownside = hasHighTier
          ? '▼ 权衡：零敌意增幅、不惊动周边异兽，仅取偏匣常品而不启主匣稀珍；启封后宝匣即空。'
          : '▼ 权衡：零敌意增幅、不惊动周边异兽，仅取偏匣常品；启封后宝匣即空。';
      } else if (hasHighTier) {
        skimDownside = '▼ 权衡：零敌意增幅、不惊动周边异兽；启封后宝匣即空。';
      } else if (hasSkimFallbackRelic) {
        skimDownside = '▼ 权衡：零敌意增幅、不惊动周边异兽，仅取偏匣未持遗物；启封后宝匣即空。';
      } else {
        skimDownside =
          '▼ 权衡：零敌意增幅、不惊动周边异兽，仅为主战回血而不触发全队回血与充能；启封后宝匣即空。';
      }
    } else if (hasCommon) {
      skimDownside = hasHighTier
        ? '▼ 权衡：仅取偏匣常品而不启主匣稀珍；启封后宝匣即空。'
        : '▼ 权衡：仅取偏匣常品；启封后宝匣即空。';
    } else if (hasSkimFallbackRelic) {
      skimDownside = hasHighTier
        ? '▼ 权衡：仅取偏匣未持遗物而不启主匣稀珍；启封后宝匣即空。'
        : '▼ 权衡：仅取偏匣未持遗物；启封后宝匣即空。';
    } else if (hasHighTier) {
      skimDownside = '▼ 权衡：偏匣无新遗物，放弃主匣稀珍仅为主战回血；启封后宝匣即空。';
    } else {
      skimDownside = '▼ 权衡：仅为主战回血而不触发全队回血与充能；启封后宝匣即空。';
    }

    const skimBtn = buildOptionButton({
      choice: 'skim',
      modifierClass: 'nc-vault-option--skim',
      shortcut: '[2]',
      tag: '稳健取用',
      name: '慎启偏匣',
      upsideText: skimUpside,
      upsideTitle: skimUpsideTitle,
      downsideText: skimDownside,
      cta: '按 [2] 或点击慎启偏匣',
    });

    currentOptionButtons = [plunderBtn, skimBtn];
    replaceElementChildren(optionsWrap, currentOptionButtons);
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    if (!hasHigherOpenDialog(wasOpen)) {
      if (!wasOpen) {
        focusElementSafely(currentOptionButtons[0] ?? leaveBtn);
      } else if (!hadFocusOnLeave && !activeOwnedByExternal) {
        const clampedIdx =
          prevFocusedIdx >= 0
            ? Math.min(prevFocusedIdx, Math.max(0, currentOptionButtons.length - 1))
            : 0;
        focusElementSafely(currentOptionButtons[clampedIdx] ?? leaveBtn);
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
    const wasOpen = openState;
    let shouldRestore = false;
    try {
      shouldRestore =
        wasOpen && !hasHigherOpenDialog(true) && captureShouldRestoreFocusBeforeClose();
    } catch {
      shouldRestore = false;
    } finally {
      destroyed = true;
      openState = false;
      lastRenderSignature = null;
      try {
        clearOptionListeners();
      } catch {
        // Ensure remaining listeners still detach.
      }
      try {
        leaveBtn.removeEventListener?.('click', onLeaveClick);
      } catch {
        // Ensure window listener still detaches.
      }
      try {
        if (
          hasWindowListeners &&
          typeof window !== 'undefined' &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('keydown', onWindowKeyDown, true);
        }
      } catch {
        // Ignore restricted window teardown errors.
      }
      try {
        backdrop.remove?.();
      } catch {
        // Ignore restricted DOM removal errors.
      }
    }
    if (wasOpen) {
      restoreFocus(shouldRestore);
    } else {
      previouslyFocused = null;
    }
  }

  return { update, isOpen, destroy };
}
