/**
 * Standalone Accessible Elite Trial Altar Modal (精锐试炼坛) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `EliteTrialModalView | null` snapshots; zero game logic or state mutation.
 * - Defines self-contained types matching `src/sim/types.ts` with zero cross-module UI coupling.
 * - Renders Nightcodex's 5-slot equal-height two-card cadence (`[1] 迎战精锐试炼` vs `[2] 暂离保留`)
 *   plus `[0] / [S] / [Esc]` bottom leave control with exact simulation combat modifiers & rewards.
 * - Uses flat string render signatures (zero serialization overhead, zero RNG), guards all map
 *   lookups with `Object.prototype.hasOwnProperty.call`, works headlessly without `HTMLElement`,
 *   traps `Tab`/`Shift+Tab` and `Arrow*` in capture phase, swallows repeat shortcuts cleanly, and
 *   cleans up every DOM node & listener with focus restoration in `destroy()`.
 */

export type EliteTrialKind = 'iron_gauntlet' | 'ember_crucible' | 'echo_duel';

export type EliteTrialRewardKind = 'rare_relic' | 'high_bond_sigil';

export type EliteTrialChoice = 'accept' | 'leave';

export interface EliteTrialModalView {
  readonly eliteTrialId: string;
  readonly floor: number;
  readonly kind: EliteTrialKind;
  readonly rewardKind: EliteTrialRewardKind;
  readonly title?: string;
  readonly subtitle?: string;
  readonly tag?: string;
  readonly rewardBadge?: string;
  readonly floorHostility?: number;
  readonly rewardHeadline?: string;
  readonly rewardDetail?: string;
  readonly modifierHeadline?: string;
  readonly modifierDetail?: string;
  readonly enemyPreviewNames?: readonly string[];
}

export interface EliteTrialModalCallbacks {
  readonly onChoose: (choice: EliteTrialChoice) => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface EliteTrialModalController {
  readonly root: HTMLElement;
  update(trial: EliteTrialModalView | null): void;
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

interface EliteTrialKindMeta {
  readonly title: string;
  readonly tag: string;
  readonly shortRule: string;
  readonly modifierHeadline: string;
  readonly modifierDetail: string;
}

interface EliteTrialRewardMeta {
  readonly label: string;
  readonly headline: string;
  readonly detail: string;
}

const ELITE_TRIAL_KIND_META: Readonly<Record<EliteTrialKind, EliteTrialKindMeta>> = {
  iron_gauntlet: {
    title: '铁壁试炼',
    tag: '重盾压阵',
    shortRule: '双精锐敌全员额外护盾 +6',
    modifierHeadline: '敌阵铁壁 · 全员护盾 +6',
    modifierDetail:
      '迎战前后排双精锐异兽（偏向刻印 / 金土脉），全体试炼敌开战额外获得护盾 +6，前排另具层数护盾加持。',
  },
  ember_crucible: {
    title: '烬火熔炉',
    tag: '烈攻增伤',
    shortRule: '双精锐敌攻击与技能威力 +10%',
    modifierHeadline: '炉火炽盛 · 敌攻与技威 +10%',
    modifierDetail:
      '迎战前后排双精锐异兽（偏向残薪 / 火脉），全体试炼敌攻击力与技能威力倍率提升 +10%，攻势极为凌厉。',
  },
  echo_duel: {
    title: '回声对决',
    tag: '疾速蓄能',
    shortRule: '双精锐敌速度 +2 且起始充能 +2',
    modifierHeadline: '疾鸣先机 · 速度 +2 且充能 +2',
    modifierDetail:
      '迎战前后排双精锐异兽（偏向幽鸣 / 金水脉），全体试炼敌速度 +2 且开战自带起始充能 +2，极易抢先施放强技。',
  },
};

const ELITE_TRIAL_REWARD_META: Readonly<Record<EliteTrialRewardKind, EliteTrialRewardMeta>> = {
  rare_relic: {
    label: '稀珍遗物',
    headline: '胜出必得稀珍遗物（优先未持稀珍品阶）',
    detail: '击败双精锐试炼敌后直接启封或择取稀珍遗物，显著增强本局队伍战力与遗物共鸣。',
  },
  high_bond_sigil: {
    label: '高契符印',
    headline: '战中结契率 +15% · 胜出全队回血 +20% 且本层敌意 -15',
    detail: '高契符印加持整场试炼战（结契率 +15%），凯旋后存活全队额外回血 +20% 并令本层敌意 -15。',
  },
};

const DEFAULT_ELITE_TRIAL_SUBTITLE =
  '古坛试炼阵石犹炽，迎战双精锐强敌即可赢取厚赏，或暂离试炼坛整备后再行启战。';

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';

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

function safeInt(value: number, min = 0): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

function sanitizeOptionalCopy(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function resolveKindMeta(kind: EliteTrialKind): EliteTrialKindMeta {
  if (
    typeof kind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_KIND_META, kind)
  ) {
    const matched = ELITE_TRIAL_KIND_META[kind];
    if (matched !== undefined) {
      return matched;
    }
  }
  return ELITE_TRIAL_KIND_META.iron_gauntlet;
}

function resolveRewardMeta(rewardKind: EliteTrialRewardKind): EliteTrialRewardMeta {
  if (
    typeof rewardKind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_REWARD_META, rewardKind)
  ) {
    const matched = ELITE_TRIAL_REWARD_META[rewardKind];
    if (matched !== undefined) {
      return matched;
    }
  }
  return ELITE_TRIAL_REWARD_META.rare_relic;
}

function buildTrialSignature(trial: EliteTrialModalView): string {
  const names = Array.isArray(trial.enemyPreviewNames) ? trial.enemyPreviewNames : [];
  const parts: string[] = [
    sanitizeOptionalCopy(trial.eliteTrialId),
    String(trial.floor),
    sanitizeOptionalCopy(trial.kind),
    sanitizeOptionalCopy(trial.rewardKind),
    sanitizeOptionalCopy(trial.title),
    sanitizeOptionalCopy(trial.subtitle),
    sanitizeOptionalCopy(trial.tag),
    sanitizeOptionalCopy(trial.rewardBadge),
    trial.floorHostility !== undefined && Number.isFinite(trial.floorHostility)
      ? String(Math.round(trial.floorHostility))
      : '',
    sanitizeOptionalCopy(trial.rewardHeadline),
    sanitizeOptionalCopy(trial.rewardDetail),
    sanitizeOptionalCopy(trial.modifierHeadline),
    sanitizeOptionalCopy(trial.modifierDetail),
    String(names.length),
  ];
  for (let i = 0; i < names.length; i += 1) {
    const name = sanitizeOptionalCopy(names[i]);
    if (name.length > 0) {
      parts.push(`${SIG_RECORD}${name}`);
    }
  }
  return parts.join(SIG_FIELD);
}

let nextEliteTrialModalTitleId = 1;

export function mountEliteTrialModal(
  container: HTMLElement,
  callbacks: EliteTrialModalCallbacks,
): EliteTrialModalController {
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

  const backdrop = createEl('div', 'nc-elite-trial-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-elite-trial-title-${nextEliteTrialModalTitleId++}`;
  const dialog = createEl('section', 'nc-elite-trial-card nc-panel-frame');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.tabIndex = -1;

  const eyebrowEl = createEl('span', 'nc-elite-trial-eyebrow', '❖ 精锐试炼坛 · 强敌试炼');
  const titleEl = createEl('h2', 'nc-elite-trial-title', '精锐试炼坛');
  titleEl.id = titleId;
  const subtitleEl = createEl(
    'p',
    'nc-elite-trial-subtitle',
    DEFAULT_ELITE_TRIAL_SUBTITLE,
  );
  const metaEl = createEl('p', 'nc-elite-trial-meta nc-num', '');

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);

  const optionsWrap = createEl('div', 'nc-elite-trial-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-elite-trial-leave-btn',
    '[0] / [S] / [Esc] 暂离试炼坛（保留未启，稍后可回）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = '与 [2] 暂离保留等效：保留本座精锐试炼坛，稍后可返';
  dialog.appendChild(leaveBtn);

  backdrop.appendChild(dialog);

  const invokeChoice = (choice: EliteTrialChoice): void => {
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
        if (dialogs !== null && typeof dialogs.length === 'number') {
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
        return;
      }
      const delta =
        code === 'ArrowLeft' || code === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowUp'
          ? -1
          : 1;
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const curIdx = focusables.indexOf(active as HTMLButtonElement);
      const nextIdx =
        curIdx === -1 ? 0 : (curIdx + delta + focusables.length) % focusables.length;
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
        invokeChoice('accept');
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

  leaveBtn.addEventListener('click', onLeaveClick);
  container.appendChild(backdrop);

  function bindOptionClick(btn: HTMLButtonElement, choice: EliteTrialChoice): void {
    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(choice);
    };
    btn.addEventListener('click', handleClick);
    optionListenerCleanups.push(() => {
      btn.removeEventListener('click', handleClick);
    });
  }

  function buildAcceptCard(
    trial: EliteTrialModalView,
    kindMeta: EliteTrialKindMeta,
    rewardMeta: EliteTrialRewardMeta,
  ): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--accept');
    btn.type = 'button';
    btn.dataset.choice = 'accept';

    const resolvedTag = sanitizeOptionalCopy(trial.tag) || kindMeta.tag;
    const head = createEl('div', 'nc-elite-trial-option-head');
    head.appendChild(createEl('span', 'nc-elite-trial-option-key nc-num', '[1]'));
    head.appendChild(createEl('span', 'nc-elite-trial-option-tag', resolvedTag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-elite-trial-option-name', '迎战精锐试炼'));

    const rewardHeadline = sanitizeOptionalCopy(trial.rewardHeadline) || rewardMeta.headline;
    const rewardDetail = sanitizeOptionalCopy(trial.rewardDetail) || rewardMeta.detail;

    const upsideBox = createEl('div', 'nc-elite-trial-upside');
    upsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--upside',
        '▲ 试炼奖赏',
      ),
    );
    upsideBox.appendChild(createEl('p', 'nc-elite-trial-reward-headline', rewardHeadline));
    upsideBox.appendChild(createEl('p', 'nc-elite-trial-reward-detail', rewardDetail));
    btn.appendChild(upsideBox);

    const modifierHeadline = sanitizeOptionalCopy(trial.modifierHeadline) || kindMeta.modifierHeadline;
    const modifierDetail = sanitizeOptionalCopy(trial.modifierDetail) || kindMeta.modifierDetail;

    const downsideBox = createEl('div', 'nc-elite-trial-downside');
    downsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--downside',
        '▼ 试炼凶险',
      ),
    );
    downsideBox.appendChild(createEl('p', 'nc-elite-trial-modifier-headline', modifierHeadline));
    downsideBox.appendChild(createEl('p', 'nc-elite-trial-modifier-detail', modifierDetail));

    const previewNames = Array.isArray(trial.enemyPreviewNames)
      ? trial.enemyPreviewNames
          .map((n) => sanitizeOptionalCopy(n))
          .filter((n) => n.length > 0)
      : [];
    if (previewNames.length > 0) {
      const enemyStrip = createEl(
        'p',
        'nc-elite-trial-enemy-strip nc-num',
        `守阵精锐：${previewNames.join(' · ')}`,
      );
      downsideBox.appendChild(enemyStrip);
    }
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-elite-trial-cta nc-num', '按 [1] 或点击迎战试炼'));
    bindOptionClick(btn, 'accept');
    return btn;
  }

  function buildLeaveCard(): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--leave');
    btn.type = 'button';
    btn.dataset.choice = 'leave';

    const head = createEl('div', 'nc-elite-trial-option-head');
    head.appendChild(createEl('span', 'nc-elite-trial-option-key nc-num', '[2]'));
    head.appendChild(createEl('span', 'nc-elite-trial-option-tag', '稳妥留存'));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-elite-trial-option-name', '暂离保留'));

    const upsideBox = createEl('div', 'nc-elite-trial-upside nc-elite-trial-upside--leave');
    upsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--upside',
        '▲ 稳妥前行',
      ),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-elite-trial-reward-headline nc-elite-trial-reward-headline--leave',
        '保全队列气血 · 暂避双精锐锋芒',
      ),
    );
    upsideBox.appendChild(
      createEl(
        'p',
        'nc-elite-trial-reward-detail',
        '不触发精锐试炼战，保持当前队伍气血与状态继续探图。本座试炼坛印记长留小地图，且不惊动附近游荡异兽、不增本层敌意。',
      ),
    );
    btn.appendChild(upsideBox);

    const downsideBox = createEl('div', 'nc-elite-trial-downside nc-elite-trial-downside--leave');
    downsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--tradeoff',
        '▼ 权衡',
      ),
    );
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-elite-trial-modifier-detail',
        '暂缓本场试炼（与底部 [0]/[S]/[Esc] 等效），重返此格按 [E] 即可启战。',
      ),
    );
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-elite-trial-leave-note',
        '可先寻得憩息火盆、遗物祭坛（古坛）或藏器宝库整备全队战力，再折返夺取试炼厚赏。',
      ),
    );
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-elite-trial-cta nc-num', '按 [2] 或点击暂离保留'));
    bindOptionClick(btn, 'leave');
    return btn;
  }

  function update(trial: EliteTrialModalView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (trial == null) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      let shouldRestore = false;
      try {
        const higherOpen = wasOpen && hasHigherOpenDialog(true);
        shouldRestore = wasOpen && !higherOpen ? captureShouldRestoreFocusBeforeClose() : false;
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
        restoreFocus(shouldRestore && !hasHigherOpenDialog(true));
      }
      return;
    }

    const signature = buildTrialSignature(trial);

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

    const kindMeta = resolveKindMeta(trial.kind);
    const rewardMeta = resolveRewardMeta(trial.rewardKind);
    const safeFloor = safeInt(trial.floor, 1);
    const hostilitySuffix =
      trial.floorHostility !== undefined && Number.isFinite(trial.floorHostility)
        ? ` · 本层敌意 ${safeInt(trial.floorHostility, 0)}`
        : '';

    const resolvedTitle = sanitizeOptionalCopy(trial.title) || kindMeta.title;
    const resolvedSubtitle = sanitizeOptionalCopy(trial.subtitle) || DEFAULT_ELITE_TRIAL_SUBTITLE;
    const resolvedRewardBadge = sanitizeOptionalCopy(trial.rewardBadge) || rewardMeta.label;
    const resolvedRuleSummary = sanitizeOptionalCopy(trial.modifierHeadline) || kindMeta.shortRule;

    titleEl.textContent = `第 ${safeFloor} 层 · 精锐试炼坛（${resolvedTitle}）`;
    subtitleEl.textContent = resolvedSubtitle;
    metaEl.textContent = `第 ${safeFloor} 层 · 奖赏品阶：${resolvedRewardBadge} · 试炼法则：${resolvedRuleSummary}${hostilitySuffix}`;

    clearOptionListeners();

    const acceptBtn = buildAcceptCard(trial, kindMeta, rewardMeta);
    const leaveCardBtn = buildLeaveCard();
    currentOptionButtons = [acceptBtn, leaveCardBtn];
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
      const higherOpen = wasOpen && hasHigherOpenDialog(true);
      shouldRestore = wasOpen && !higherOpen ? captureShouldRestoreFocusBeforeClose() : false;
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

  return { root: backdrop, update, isOpen, destroy };
}
