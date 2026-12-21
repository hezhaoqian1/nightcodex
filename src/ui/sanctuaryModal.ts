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
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface SanctuaryModalController {
  update(prompt: SanctuaryPromptView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function getWindowSafe(): Window | null {
  try {
    return typeof window !== 'undefined' && window !== null ? window : null;
  } catch {
    return null;
  }
}

function getDocumentSafe(): Document | null {
  try {
    return typeof document !== 'undefined' && document !== null ? document : null;
  } catch {
    return null;
  }
}

function getActiveElementSafe(): unknown {
  const doc = getDocumentSafe();
  if (doc === null) {
    return null;
  }
  try {
    return doc.activeElement ?? null;
  } catch {
    return null;
  }
}

function isDocumentRootElement(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  const doc = getDocumentSafe();
  if (doc === null) {
    return false;
  }
  try {
    return value === doc.body || value === doc.documentElement;
  } catch {
    return false;
  }
}

function isNodeInside(root: HTMLElement, target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === root) {
    return true;
  }
  try {
    if (typeof root.contains === 'function') {
      return root.contains(target as Node);
    }
  } catch {
    // Minimal headless stubs may not inherit DOM Node; fall back to parentNode traversal.
  }
  const seen = new Set<unknown>();
  let cur: unknown = null;
  try {
    cur = (target as { readonly parentNode?: unknown }).parentNode ?? null;
  } catch {
    return false;
  }
  let depth = 0;
  while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
    if (cur === root) {
      return true;
    }
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    try {
      cur = (cur as { readonly parentNode?: unknown }).parentNode ?? null;
    } catch {
      return false;
    }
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
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  try {
    if (typeof target.focus !== 'function') {
      return false;
    }
  } catch {
    return false;
  }
  try {
    if (target.isConnected === false) {
      return false;
    }
  } catch {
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

function isFocusableLike(value: unknown): value is FocusableLike {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return typeof (value as FocusableLike).focus === 'function';
  } catch {
    return false;
  }
}

function toDataAttributeName(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function setDatasetValue(el: HTMLElement, key: string, value: string): void {
  try {
    const dataset = (el as { readonly dataset?: Record<string, string | undefined> | null })
      .dataset;
    if (dataset != null && typeof dataset === 'object') {
      dataset[key] = value;
      return;
    }
  } catch {
    // Fall back to setAttribute when dataset getter/setter throws or is read-only.
  }
  try {
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(toDataAttributeName(key), value);
    }
  } catch {
    // Ignore restricted/read-only DOM stubs whose setAttribute also throws.
  }
}

const SAFE_PROP_THREW = Symbol('SAFE_PROP_THREW');

function isSafeRecord(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function readPropStrict(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return SAFE_PROP_THREW;
  }
}

function safeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.round(value);
}

function safeNonNegInt(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

interface NormalizedSanctuaryPrompt {
  readonly sanctuaryId: string;
  readonly safeFloor: number;
  readonly safeFloorHostility: number;
  readonly safeLivingCount: number;
  readonly safeFaintedCount: number;
  readonly safePartyCount: number;
  readonly safeKindleLivingHealPct: number;
  readonly safeKindleRevivePct: number;
  readonly safeKindleHostilityDelta: number;
  readonly kindleHealValid: boolean;
  readonly safeKindleTotalHeal: number;
  readonly safeMeditateHostilityRelief: number;
  readonly safeMeditateActualDelta: number;
  readonly safeMeditateLivingHealPct: number;
  readonly meditateHealValid: boolean;
  readonly safeMeditateTotalHeal: number;
  readonly safeMeditateChargeGain: number;
}

function normalizeSanctuaryPrompt(raw: unknown): NormalizedSanctuaryPrompt | null {
  if (raw == null || !isSafeRecord(raw)) {
    return null;
  }
  const rawSanctuaryId = readPropStrict(raw, 'sanctuaryId');
  const rawFloor = readPropStrict(raw, 'floor');
  const rawFloorHostility = readPropStrict(raw, 'floorHostility');
  const rawLivingCount = readPropStrict(raw, 'livingCount');
  const rawFaintedCount = readPropStrict(raw, 'faintedCount');
  const rawPartyCount = readPropStrict(raw, 'partyCount');
  const rawKindleLivingHealPct = readPropStrict(raw, 'kindleLivingHealPct');
  const rawKindleRevivePct = readPropStrict(raw, 'kindleRevivePct');
  const rawKindleHostilityDelta = readPropStrict(raw, 'kindleHostilityDelta');
  const rawKindleTotalHeal = readPropStrict(raw, 'kindleTotalHeal');
  const rawMeditateHostilityRelief = readPropStrict(raw, 'meditateHostilityRelief');
  const rawMeditateActualDelta = readPropStrict(raw, 'meditateActualHostilityDelta');
  const rawMeditateLivingHealPct = readPropStrict(raw, 'meditateLivingHealPct');
  const rawMeditateTotalHeal = readPropStrict(raw, 'meditateTotalHeal');
  const rawMeditateChargeGain = readPropStrict(raw, 'meditateChargeGain');

  if (
    rawSanctuaryId === SAFE_PROP_THREW ||
    rawFloor === SAFE_PROP_THREW ||
    rawFloorHostility === SAFE_PROP_THREW ||
    rawLivingCount === SAFE_PROP_THREW ||
    rawFaintedCount === SAFE_PROP_THREW ||
    rawPartyCount === SAFE_PROP_THREW ||
    rawKindleLivingHealPct === SAFE_PROP_THREW ||
    rawKindleRevivePct === SAFE_PROP_THREW ||
    rawKindleHostilityDelta === SAFE_PROP_THREW ||
    rawKindleTotalHeal === SAFE_PROP_THREW ||
    rawMeditateHostilityRelief === SAFE_PROP_THREW ||
    rawMeditateActualDelta === SAFE_PROP_THREW ||
    rawMeditateLivingHealPct === SAFE_PROP_THREW ||
    rawMeditateTotalHeal === SAFE_PROP_THREW ||
    rawMeditateChargeGain === SAFE_PROP_THREW
  ) {
    return null;
  }

  const safeLivingCount = safeNonNegInt(rawLivingCount, 0);
  const safeFaintedCount = safeNonNegInt(rawFaintedCount, 0);
  return {
    sanctuaryId: typeof rawSanctuaryId === 'string' ? rawSanctuaryId : '',
    safeFloor: safeNonNegInt(rawFloor, 1),
    safeFloorHostility: safeNonNegInt(rawFloorHostility, 0),
    safeLivingCount,
    safeFaintedCount,
    safePartyCount: Math.max(
      safeLivingCount + safeFaintedCount,
      safeNonNegInt(rawPartyCount, 0),
    ),
    safeKindleLivingHealPct: safeNonNegInt(rawKindleLivingHealPct, 0),
    safeKindleRevivePct: safeNonNegInt(rawKindleRevivePct, 0),
    safeKindleHostilityDelta: safeNonNegInt(rawKindleHostilityDelta, 0),
    kindleHealValid: typeof rawKindleTotalHeal === 'number' && Number.isFinite(rawKindleTotalHeal),
    safeKindleTotalHeal: safeNonNegInt(rawKindleTotalHeal, 0),
    safeMeditateHostilityRelief: safeNonNegInt(rawMeditateHostilityRelief, 0),
    safeMeditateActualDelta: safeInt(rawMeditateActualDelta, 0),
    safeMeditateLivingHealPct: safeNonNegInt(rawMeditateLivingHealPct, 0),
    meditateHealValid:
      typeof rawMeditateTotalHeal === 'number' && Number.isFinite(rawMeditateTotalHeal),
    safeMeditateTotalHeal: safeNonNegInt(rawMeditateTotalHeal, 0),
    safeMeditateChargeGain: safeNonNegInt(rawMeditateChargeGain, 0),
  };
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

let nextSanctuaryModalTitleId = 1;

const SIG_FIELD = '\u001f';

const SANCTUARY_TOKEN_RE =
  /(?:（\d+\s*→\s*\d+）|\+\d+\s*气血|充能\s*\+\d+|敌意\s*[+-]\d+|(?<!\d)\d+(?:%\s*(?:最大)?气血|\s*→\s*\d+))/g;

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

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    const win = getWindowSafe();
    if (win === null) {
      return null;
    }
    try {
      const fn = win.getComputedStyle;
      if (typeof fn !== 'function') {
        return null;
      }
      return fn.call(win, el as Element) ?? null;
    } catch {
      return null;
    }
  };

  const isNonElementNode = (node: unknown): boolean => {
    if (typeof node !== 'object' || node === null) {
      return true;
    }
    const doc = getDocumentSafe();
    if (doc !== null && node === doc) {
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
    prop: 'display' | 'visibility' | 'zIndex' | 'position',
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

  const normalizeStyleString = (value: unknown): string =>
    typeof value === 'string' ? value.trim().toLowerCase() : '';

  const isHiddenDisplay = (value: unknown): boolean => normalizeStyleString(value) === 'none';

  const isHiddenVisibility = (value: unknown): boolean => {
    const normalized = normalizeStyleString(value);
    return normalized === 'hidden' || normalized === 'collapse';
  };

  const isFlexOrGridDisplay = (value: unknown): boolean => {
    const normalized = normalizeStyleString(value);
    return normalized.includes('flex') || normalized.includes('grid');
  };

  const isCssWideKeyword = (value: string): boolean =>
    value === 'inherit' ||
    value === 'initial' ||
    value === 'unset' ||
    value === 'revert' ||
    value === 'revert-layer';

  const isStaticNonFlexGridItem = (
    el: unknown,
    inlineStyle: unknown,
    computed: CSSStyleDeclaration | null,
  ): boolean => {
    const inlinePos = normalizeStyleString(readStylePropSafe(inlineStyle, 'position'));
    if (inlinePos !== '' && inlinePos !== 'static' && !isCssWideKeyword(inlinePos)) {
      return false;
    }
    let effectivePos = inlinePos;
    if (effectivePos === '' || isCssWideKeyword(effectivePos)) {
      const resolvedComputed = computed ?? getComputedStyleSafe(el);
      effectivePos = normalizeStyleString(readStylePropSafe(resolvedComputed, 'position'));
    }
    if (effectivePos !== 'static') {
      return false;
    }
    const parent = getNextParent(el);
    if (isNonElementNode(parent)) {
      return true;
    }
    let parentInlineStyle: unknown = null;
    try {
      parentInlineStyle = (parent as { readonly style?: unknown }).style ?? null;
    } catch {
      parentInlineStyle = null;
    }
    const parentInlineDisplay = normalizeStyleString(
      readStylePropSafe(parentInlineStyle, 'display'),
    );
    if (parentInlineDisplay !== '' && !isCssWideKeyword(parentInlineDisplay)) {
      return !isFlexOrGridDisplay(parentInlineDisplay);
    }
    const parentComputed = getComputedStyleSafe(parent);
    return !isFlexOrGridDisplay(readStylePropSafe(parentComputed, 'display'));
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
    if (isNonElementNode(a) || isNonElementNode(b)) {
      return null;
    }
    const ancestors = new Set<unknown>();
    let curA: unknown = a;
    let depthA = 0;
    while (curA !== null && curA !== undefined && typeof curA === 'object' && depthA < 64) {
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
    while (curB !== null && curB !== undefined && typeof curB === 'object' && depthB < 64) {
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
  };

  const isNodeDetached = (el: unknown): boolean => {
    try {
      if ((el as { readonly isConnected?: unknown }).isConnected !== false) {
        return false;
      }
    } catch {
      return false;
    }
    const doc = getDocumentSafe();
    const seen = new Set<unknown>();
    let cur: unknown = getNextParent(el);
    let depth = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      if (doc !== null && cur === doc) {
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

  const isElementVisible = (el: unknown): boolean => {
    if (isNonElementNode(el) || isNodeDetached(el)) {
      return false;
    }
    try {
      const start = el as { readonly closest?: (selector: string) => unknown };
      if (typeof start.closest === 'function' && start.closest('[hidden]') != null) {
        return false;
      }
    } catch {
      // Ignore restricted/proxy DOM closest() errors and continue ancestor walk.
    }
    const seen = new Set<unknown>();
    const chain: unknown[] = [];
    let cur: unknown = el;
    let depth = 0;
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
        // Ignore restricted DOM getAttribute() errors.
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
    for (let i = 0; i < chain.length; i += 1) {
      const computed = getComputedStyleSafe(chain[i]);
      if (
        computed !== null &&
        (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
          isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
      ) {
        return false;
      }
    }
    return true;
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

  const getEffectiveZIndex = (el: unknown, stopBoundary: unknown): number | null => {
    const seen = new Set<unknown>();
    let cur: unknown = el;
    let depth = 0;
    let outermost: number | null = null;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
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
      let computed: CSSStyleDeclaration | null = null;
      let parsed = parseEffectiveZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
      if (parsed === null) {
        computed = getComputedStyleSafe(cur);
        if (computed !== null) {
          parsed = parseEffectiveZIndex(readStylePropSafe(computed, 'zIndex'));
        }
      }
      if (parsed !== null && !isStaticNonFlexGridItem(cur, inlineStyle, computed)) {
        outermost = parsed;
      }
      cur = getNextParent(cur);
    }
    return outermost;
  };

  const captureShouldRestoreFocusBeforeClose = (): boolean => {
    try {
      const doc = getDocumentSafe();
      if (doc === null) {
        return true;
      }
      const active = getActiveElementSafe();
      return active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
    } catch {
      return false;
    }
  };

  const canRestorePreviousFocusBeforeClose = (): boolean => {
    const target = previouslyFocused;
    if (target === null) {
      return false;
    }
    try {
      return (
        !isDocumentRootElement(target) &&
        captureShouldRestoreFocusBeforeClose() &&
        isElementVisible(target)
      );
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
      if (!isDocumentRootElement(target)) {
        focusElementSafely(target);
      }
    } catch {
      // Ignore restricted/detached DOM focus errors.
    }
  };

  const clearCardListeners = (): void => {
    const cleanups = cardListenerCleanups;
    cardListenerCleanups = [];
    currentCardButtons = [];
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Continue removing remaining card listeners.
      }
    }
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
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.tabIndex = -1;

  const header = createEl('header', 'nc-sanctuary-header');
  const badge = createEl('span', 'nc-sanctuary-badge', '◎ 憩息火盆 · 择一休整');
  const titleEl = createEl('h2', 'nc-sanctuary-title', '古廊憩息火盆');
  titleEl.id = titleId;
  const statusEl = createEl('p', 'nc-sanctuary-status nc-num', '');
  header.appendChild(badge);
  header.appendChild(titleEl);
  header.appendChild(statusEl);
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
  footer.appendChild(leaveBtn);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);

  const callSanctuaryCb = <K extends keyof SanctuaryModalCallbacks>(
    key: K,
    ...args: Parameters<NonNullable<SanctuaryModalCallbacks[K]>>
  ): void => {
    let fn: unknown;
    try {
      fn = callbacks?.[key];
    } catch {
      return;
    }
    if (typeof fn === 'function') {
      Reflect.apply(fn, callbacks, args);
    }
  };

  const invokeChoice = (choice: SanctuaryChoice): void => {
    if (destroyed || !openState) {
      return;
    }
    callSanctuaryCb('onChoose', choice);
  };

  const onLeaveClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    leaveBtn.blur?.();
    invokeChoice('leave');
  };

  function isEditableEventTarget(target: EventTarget | null): boolean {
    if (target === null || target === undefined || typeof target !== 'object') {
      return false;
    }
    const el = target as {
      readonly tagName?: unknown;
      readonly isContentEditable?: unknown;
      readonly getAttribute?: (name: string) => unknown;
      readonly closest?: (selector: string) => unknown;
    };
    try {
      if (el.isContentEditable === true) {
        return true;
      }
    } catch {
      // Continue to tagName / attribute checks if isContentEditable getter throws.
    }
    try {
      const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
      }
    } catch {
      // Continue to contenteditable attribute checks if tagName getter throws.
    }
    try {
      const getAttr = el.getAttribute;
      if (typeof getAttr === 'function') {
        const attr = getAttr.call(el, 'contenteditable');
        if (typeof attr === 'string') {
          const normalized = attr.trim().toLowerCase();
          if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
            return true;
          }
        }
      }
    } catch {
      // Continue to closest() check if getAttribute throws.
    }
    try {
      const closestFn = el.closest;
      if (typeof closestFn === 'function') {
        if (
          closestFn.call(
            el,
            '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
          ) != null
        ) {
          return true;
        }
      }
    } catch {
      // Ignore throwing closest() on restricted stubs/Proxies.
    }
    return false;
  }

  function isVisibleConnectedEditableTarget(target: unknown): boolean {
    if (!isEditableEventTarget(target as EventTarget | null)) {
      return false;
    }
    const el = target as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
      readonly closest?: (selector: string) => unknown;
    };
    try {
      if (el.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore throwing isConnected getter on restricted stubs.
    }
    try {
      if (el.hidden === true) {
        return false;
      }
    } catch {
      // Ignore throwing hidden getter on restricted stubs.
    }
    try {
      if (typeof el.closest === 'function' && el.closest('[hidden]') != null) {
        return false;
      }
    } catch {
      // Ignore throwing closest() on restricted stubs.
    }
    return true;
  }

  function hasHigherOpenDialog(allowSameZEarlierActive = false): boolean {
    try {
      const active = getActiveElementSafe();
      let activeDialog: HTMLElement | null = null;
      if (active !== null && typeof active === 'object') {
        try {
          const closestFn = (active as { readonly closest?: (selector: string) => unknown })
            .closest;
          if (typeof closestFn === 'function') {
            activeDialog =
              ((closestFn.call(active, '[role="dialog"]') as HTMLElement | null | undefined) ??
                null);
          }
        } catch {
          activeDialog = null;
        }
      }

      type DialogCompareResult =
        | { readonly relation: 'nested'; readonly otherAbove: boolean }
        | { readonly relation: 'disjoint'; readonly selfZ: number; readonly otherZ: number };

      const compareAgainstDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): DialogCompareResult => {
        const lca = findLowestCommonAncestor(dialog, other);
        if (lca === dialog) {
          const otherRelZ = getEffectiveZIndex(other, lca) ?? 0;
          return { relation: 'nested', otherAbove: otherRelZ >= 0 };
        }
        if (lca === other) {
          const selfRelZ = getEffectiveZIndex(dialog, lca) ?? 0;
          return { relation: 'nested', otherAbove: selfRelZ < 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        return {
          relation: 'disjoint',
          selfZ: getEffectiveZIndex(dialog, stopBoundary) ?? 0,
          otherZ: getEffectiveZIndex(other, stopBoundary) ?? 0,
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
        let dialogs: ArrayLike<Element> | null | undefined = null;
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
          if (typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0) {
            dialogCount = Math.min(Math.floor(rawLen), 1024);
          }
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
          if (dlg === dialog) {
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

      const doc = getDocumentSafe();
      const docScan = doc !== null ? scanDialogList(doc, null) : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : scanDialogList(container, container);

      if (scan !== null && scan.foundSelf) {
        let activeDialogCmp: DialogCompareResult | null = null;
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === dialog || !isElementVisible(dlg)) {
            continue;
          }
          const cmp = compareAgainstDialog(dlg, scan.boundary);
          if (i === scan.activeDialogIdx) {
            activeDialogCmp = cmp;
          }
          if (cmp.relation === 'nested') {
            if (cmp.otherAbove) {
              return true;
            }
            continue;
          }
          const selfWinsSameZ = allowSameZEarlierActive && activeDialog === dialog && cmp.otherZ > 0;
          if (
            cmp.otherZ > cmp.selfZ ||
            (cmp.otherZ === cmp.selfZ && i > scan.selfIdx && !selfWinsSameZ)
          ) {
            return true;
          }
        }
        if (activeDialog !== null && activeDialog !== dialog) {
          if (scan.activeDialogIdx < 0) {
            if (isElementVisible(activeDialog)) {
              const cmp = compareAgainstDialog(activeDialog, null);
              if (cmp.relation === 'nested') {
                return cmp.otherAbove;
              }
              return allowSameZEarlierActive
                ? cmp.otherZ >= cmp.selfZ
                : cmp.otherZ > cmp.selfZ;
            }
          } else if (allowSameZEarlierActive && activeDialogCmp !== null) {
            if (activeDialogCmp.relation === 'nested') {
              return activeDialogCmp.otherAbove;
            }
            if (
              activeDialogCmp.otherZ > activeDialogCmp.selfZ ||
              (activeDialogCmp.otherZ === activeDialogCmp.selfZ && activeDialogCmp.otherZ > 0)
            ) {
              return true;
            }
          }
        }
        return false;
      }
      if (activeDialog !== null && activeDialog !== dialog && isElementVisible(activeDialog)) {
        const cmp = compareAgainstDialog(activeDialog, null);
        if (cmp.relation === 'nested') {
          return cmp.otherAbove;
        }
        return allowSameZEarlierActive ? cmp.otherZ >= cmp.selfZ : cmp.otherZ > cmp.selfZ;
      }
      return false;
    } catch {
      return false;
    }
  }

  const isHandledModalKey = (code: string, key: string): boolean =>
    key === 'Tab' ||
    code === 'Tab' ||
    code === 'ArrowLeft' ||
    code === 'ArrowUp' ||
    code === 'ArrowRight' ||
    code === 'ArrowDown' ||
    key === 'ArrowLeft' ||
    key === 'ArrowUp' ||
    key === 'ArrowRight' ||
    key === 'ArrowDown' ||
    code === 'Digit1' ||
    code === 'Numpad1' ||
    key === '1' ||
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
    key === 'Escape';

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

    const code = event.code ?? '';
    const key = event.key ?? '';
    if (!isHandledModalKey(code, key)) {
      return;
    }
    let eventTarget: EventTarget | null = null;
    try {
      eventTarget = event.target ?? null;
    } catch {
      eventTarget = null;
    }
    if (
      isVisibleConnectedEditableTarget(eventTarget) ||
      isVisibleConnectedEditableTarget(getActiveElementSafe()) ||
      hasHigherOpenDialog(true)
    ) {
      return;
    }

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
      const active = getActiveElementSafe();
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
        callSanctuaryCb('onUiSound', 'focus');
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
      const active = getActiveElementSafe();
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
          callSanctuaryCb('onUiSound', 'focus');
        }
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

  leaveBtn.addEventListener('click', onLeaveClick);
  container.appendChild(backdrop);

  let attachedWindow: Window | null = null;
  {
    const win = getWindowSafe();
    if (win !== null) {
      try {
        if (typeof win.addEventListener === 'function') {
          win.addEventListener('keydown', onWindowKeyDown, true);
          attachedWindow = win;
        }
      } catch {
        attachedWindow = null;
      }
    }
  }

  function buildOptionCard(
    config: {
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
    },
    cleanupSink: (() => void)[],
  ): HTMLButtonElement {
    const card = createEl('button', `nc-sanctuary-card ${config.modifierClass}`);
    card.type = 'button';
    setDatasetValue(card, 'choice', config.choice);

    const head = createEl('div', 'nc-sanctuary-card-head');
    head.appendChild(createEl('span', 'nc-sanctuary-key nc-num', config.shortcut));
    head.appendChild(createEl('span', `nc-sanctuary-tag nc-sanctuary-tag--${config.choice}`, config.tag));
    card.appendChild(head);

    card.appendChild(createEl('div', 'nc-sanctuary-name', config.name));

    const populateSanctuaryEffectText = (paragraph: HTMLParagraphElement, text: string): void => {
      if (text.length > 512) {
        paragraph.textContent = text;
        return;
      }
      const appendSeg = (chunk: string): void => {
        if (chunk.length === 0) return;
        const brazierPhrase = '本座火盆随即熄灭。';
        const bpIdx = chunk.indexOf(brazierPhrase);
        if (bpIdx >= 0) {
          if (bpIdx > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', chunk.slice(0, bpIdx)));
          }
          // R69-B9R (16781 R155 #5): Prevent 且本/座 split while preserving nested 火盆随即熄灭。 & 随即熄灭。 locks
          const outer = createEl('span', 'nc-sanctuary-text-seg nc-nowrap');
          outer.appendChild(createEl('span', undefined, '本座'));
          const mid = createEl('span', 'nc-nowrap');
          mid.appendChild(createEl('span', undefined, '火盆'));
          mid.appendChild(createEl('span', 'nc-nowrap', '随即熄灭。'));
          outer.appendChild(mid);
          paragraph.appendChild(outer);
          const after = chunk.slice(bpIdx + brazierPhrase.length);
          if (after.length > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', after));
          }
          return;
        }
        const fullToken = '火盆随即熄灭。';
        const fullIdx = chunk.indexOf(fullToken);
        if (fullIdx >= 0) {
          if (fullIdx > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', chunk.slice(0, fullIdx)));
          }
          // R69-B9Q (16781 R153 #5): Keep 火盆随即熄灭。 unbroken while nesting 随即熄灭。 for r69-b9p:887 compatibility
          const outer = createEl('span', 'nc-sanctuary-text-seg nc-nowrap');
          outer.appendChild(createEl('span', undefined, '火盆'));
          outer.appendChild(createEl('span', 'nc-nowrap', '随即熄灭。'));
          paragraph.appendChild(outer);
          const after = chunk.slice(fullIdx + fullToken.length);
          if (after.length > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', after));
          }
          return;
        }
        const tailToken = '随即熄灭。';
        const tailIdx = chunk.indexOf(tailToken);
        if (tailIdx >= 0) {
          if (tailIdx > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', chunk.slice(0, tailIdx)));
          }
          paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg nc-nowrap', tailToken));
          const after = chunk.slice(tailIdx + tailToken.length);
          if (after.length > 0) {
            paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', after));
          }
          return;
        }
        paragraph.appendChild(createEl('span', 'nc-sanctuary-text-seg', chunk));
      };
      SANCTUARY_TOKEN_RE.lastIndex = 0;
      let lastIdx = 0;
      let match: RegExpExecArray | null;
      let matchedAny = false;
      let matchCount = 0;
      while ((match = SANCTUARY_TOKEN_RE.exec(text)) !== null) {
        if (matchCount >= 16) {
          break;
        }
        matchedAny = true;
        matchCount += 1;
        if (match.index > lastIdx) {
          appendSeg(text.slice(lastIdx, match.index));
        }
        paragraph.appendChild(createEl('span', 'nc-nowrap-token', match[0]));
        lastIdx = match.index + match[0].length;
      }
      if (!matchedAny) {
        if (text.includes('随即熄灭。')) {
          appendSeg(text);
          return;
        }
        paragraph.textContent = text;
        return;
      }
      if (lastIdx < text.length) {
        appendSeg(text.slice(lastIdx));
      }
    };

    const effectsBox = createEl('div', 'nc-sanctuary-effects');

    const upsideBox = createEl('div', 'nc-sanctuary-effect nc-sanctuary-effect--upside');
    upsideBox.appendChild(
      createEl('span', 'nc-sanctuary-effect-tag nc-sanctuary-effect-tag--upside', config.upsideTag),
    );
    const upsideTextEl = createEl('p', 'nc-sanctuary-effect-text');
    populateSanctuaryEffectText(upsideTextEl, config.upsideText);
    upsideBox.appendChild(upsideTextEl);
    effectsBox.appendChild(upsideBox);

    const downsideBox = createEl('div', 'nc-sanctuary-effect nc-sanctuary-effect--downside');
    downsideBox.appendChild(
      createEl('span', 'nc-sanctuary-effect-tag nc-sanctuary-effect-tag--downside', config.downsideTag),
    );
    const downsideTextEl = createEl('p', 'nc-sanctuary-effect-text');
    populateSanctuaryEffectText(downsideTextEl, config.downsideText);
    downsideBox.appendChild(downsideTextEl);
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
    card.addEventListener('click', handleClick);
    cleanupSink.push(() => {
      card.removeEventListener?.('click', handleClick);
    });

    return card;
  }

  function update(prompt: SanctuaryPromptView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const safePrompt = prompt == null ? null : normalizeSanctuaryPrompt(prompt);
    if (safePrompt == null) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      let shouldRestore = false;
      try {
        const higherOpen = wasOpen && hasHigherOpenDialog(true);
        shouldRestore = wasOpen && !higherOpen ? canRestorePreviousFocusBeforeClose() : false;
      } catch {
        shouldRestore = false;
      } finally {
        if (openState || lastRenderSignature !== null) {
          clearCardListeners();
          try {
            replaceElementChildren(cardsRow, []);
          } catch {
            // Ignore restricted DOM teardown errors.
          }
        }
        openState = false;
        try {
          if (!backdrop.hidden) {
            backdrop.hidden = true;
          }
        } catch {
          // Ignore throwing backdrop.hidden setter on restricted stubs.
        }
        lastRenderSignature = null;
      }
      if (wasOpen) {
        restoreFocus(shouldRestore);
      }
      return;
    }

    const {
      sanctuaryId,
      safeFloor,
      safeFloorHostility,
      safeLivingCount,
      safeFaintedCount,
      safePartyCount,
      safeKindleLivingHealPct,
      safeKindleRevivePct,
      safeKindleHostilityDelta,
      kindleHealValid,
      safeKindleTotalHeal,
      safeMeditateHostilityRelief,
      safeMeditateActualDelta,
      safeMeditateLivingHealPct,
      meditateHealValid,
      safeMeditateTotalHeal,
      safeMeditateChargeGain,
    } = safePrompt;

    const signature =
      `${sanctuaryId}${SIG_FIELD}${safeFloor}${SIG_FIELD}${safeFloorHostility}` +
      `${SIG_FIELD}${safeLivingCount}${SIG_FIELD}${safeFaintedCount}${SIG_FIELD}${safePartyCount}` +
      `${SIG_FIELD}${safeKindleLivingHealPct}${SIG_FIELD}${safeKindleRevivePct}` +
      `${SIG_FIELD}${safeKindleHostilityDelta}${SIG_FIELD}${kindleHealValid ? safeKindleTotalHeal : 'invalid'}` +
      `${SIG_FIELD}${safeMeditateHostilityRelief}${SIG_FIELD}${safeMeditateActualDelta}` +
      `${SIG_FIELD}${safeMeditateLivingHealPct}${SIG_FIELD}${meditateHealValid ? safeMeditateTotalHeal : 'invalid'}${SIG_FIELD}${safeMeditateChargeGain}`;

    const higherOpenOnEnter = !wasOpen && hasHigherOpenDialog(false);
    let nextPreviouslyFocused = previouslyFocused;
    if (!wasOpen) {
      const active = getActiveElementSafe();
      nextPreviouslyFocused =
        !higherOpenOnEnter &&
        isFocusableLike(active) &&
        !isDocumentRootElement(active) &&
        !isNodeInside(backdrop, active)
          ? active
          : null;
    }

    if (signature === lastRenderSignature) {
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      previouslyFocused = nextPreviouslyFocused;
      openState = true;
      return;
    }

    const activeBeforeRender = getActiveElementSafe();
    const prevFocusedCardIdx = currentCardButtons.indexOf(
      activeBeforeRender as HTMLButtonElement,
    );
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);
    const higherOpenOnRefresh =
      wasOpen && !hadFocusOnLeave && !activeOwnedByExternal && hasHigherOpenDialog(true);

    const kindleAfterHostility = safeFloorHostility + safeKindleHostilityDelta;
    let kindleHealSummary: string;
    if (!kindleHealValid) {
      kindleHealSummary =
        safeFaintedCount > 0
          ? `预计按比例回复气血，并复苏 ${safeFaintedCount} 只倒地夜兽`
          : '预计按比例回复气血';
    } else if (safeKindleTotalHeal > 0) {
      kindleHealSummary = `预计总回复 +${safeKindleTotalHeal} 气血${safeFaintedCount > 0 ? `，并复苏 ${safeFaintedCount} 只倒地夜兽` : ''}`;
    } else if (safeFaintedCount > 0) {
      kindleHealSummary = `将复苏 ${safeFaintedCount} 只倒地夜兽`;
    } else {
      kindleHealSummary = '当前全队已满血，可直接保留火盆或改选敛息';
    }

    const actualDrop =
      safeMeditateActualDelta < 0 ? Math.min(safeFloorHostility, -safeMeditateActualDelta) : 0;
    const meditateAfterHostility = Math.max(0, safeFloorHostility - actualDrop);
    let meditateHostilityNote: string;
    if (actualDrop > 0) {
      meditateHostilityNote = `本层敌意 -${actualDrop}（${safeFloorHostility} → ${meditateAfterHostility}）`;
    } else if (safeFloorHostility <= 0) {
      meditateHostilityNote = `本层敌意已为 0（至多减 ${safeMeditateHostilityRelief}）`;
    } else {
      meditateHostilityNote = `本层敌意维持 ${safeFloorHostility}（当前效果受限，不降低）`;
    }
    let meditateHealNote: string;
    if (!meditateHealValid) {
      meditateHealNote = '预计按比例回复气血';
    } else if (safeMeditateTotalHeal > 0) {
      meditateHealNote = `预计回复 +${safeMeditateTotalHeal} 气血`;
    } else {
      meditateHealNote = '存活成员已满血';
    }

    const nextCleanups: (() => void)[] = [];
    let clearedPreviousListeners = false;
    try {
      const kindleCard = buildOptionCard(
        {
          choice: 'kindle',
          modifierClass: 'nc-sanctuary-card--kindle',
          shortcut: '[1]',
          tag: '大复与复苏',
          name: '燃灯疗伤',
          upsideTag: '▲ 疗愈增益',
          upsideText: `存活全队回复 ${safeKindleLivingHealPct}% 最大气血，倒地夜兽复苏至 ${safeKindleRevivePct}% 气血（${kindleHealSummary}）。`,
          downsideTag: '▼ 敌意代价',
          downsideText: `火光惊动残墟异兽，本层敌意 +${safeKindleHostilityDelta}（${safeFloorHostility} → ${kindleAfterHostility}），且本座火盆随即熄灭。`,
          cta: '按 [1] 或点击燃灯疗伤',
        },
        nextCleanups,
      );

      const meditateCard = buildOptionCard(
        {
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
        },
        nextCleanups,
      );

      const nextButtons = [kindleCard, meditateCard];
      const nextTitle = `第 ${safeFloor} 层 · 憩息火盆`;
      const faintedSeg =
        safeFaintedCount > 0 ? ` · 倒地 ${safeFaintedCount} 兽` : ' · 全员清醒';
      const nextStatus = `当前本层敌意 ${safeFloorHostility} · 队列存活 ${safeLivingCount}/${safePartyCount}${faintedSeg}`;

      clearedPreviousListeners = true;
      clearCardListeners();
      titleEl.textContent = nextTitle;
      statusEl.textContent = nextStatus;
      replaceElementChildren(cardsRow, nextButtons);
      cardListenerCleanups = nextCleanups;
      currentCardButtons = nextButtons;
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      previouslyFocused = nextPreviouslyFocused;
      openState = true;
      lastRenderSignature = signature;
    } catch (err) {
      for (const cleanup of nextCleanups) {
        try {
          cleanup();
        } catch {
          // Continue detaching uncommitted card listeners on rollback.
        }
      }
      if (!wasOpen || clearedPreviousListeners) {
        clearCardListeners();
        try {
          replaceElementChildren(cardsRow, []);
        } catch {
          // Ignore restricted DOM teardown errors on rollback.
        }
        openState = false;
        lastRenderSignature = null;
        previouslyFocused = null;
        try {
          if (!backdrop.hidden) {
            backdrop.hidden = true;
          }
        } catch {
          // Ignore throwing backdrop.hidden setter on rollback.
        }
      }
      throw err;
    }

    if (!wasOpen) {
      if (!higherOpenOnEnter) {
        focusElementSafely(currentCardButtons[0] ?? leaveBtn);
      }
    } else if (!hadFocusOnLeave && !activeOwnedByExternal && !higherOpenOnRefresh) {
      const clampedIdx =
        prevFocusedCardIdx >= 0
          ? Math.min(prevFocusedCardIdx, Math.max(0, currentCardButtons.length - 1))
          : 0;
      focusElementSafely(currentCardButtons[clampedIdx] ?? leaveBtn);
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
      shouldRestore = wasOpen && !higherOpen ? canRestorePreviousFocusBeforeClose() : false;
    } catch {
      shouldRestore = false;
    } finally {
      destroyed = true;
      openState = false;
      lastRenderSignature = null;
      try {
        clearCardListeners();
      } catch {
        // Ensure remaining listeners still detach.
      }
      try {
        leaveBtn.removeEventListener?.('click', onLeaveClick);
      } catch {
        // Ensure window listener still detaches.
      }
      if (attachedWindow !== null) {
        const winToDetach = attachedWindow;
        attachedWindow = null;
        try {
          if (typeof winToDetach.removeEventListener === 'function') {
            winToDetach.removeEventListener('keydown', onWindowKeyDown, true);
          }
        } catch {
          // Ignore restricted window teardown errors.
        }
      }
      try {
        backdrop.hidden = true;
      } catch {
        // Ignore throwing backdrop.hidden setter on restricted stubs.
      }
      let removedViaMethod = false;
      try {
        const removeBackdrop = (backdrop as { readonly remove?: () => void }).remove;
        if (typeof removeBackdrop === 'function') {
          removeBackdrop.call(backdrop);
          removedViaMethod = backdrop.parentNode === null || backdrop.parentNode === undefined;
        }
      } catch {
        // Fall through to parentNode.removeChild fallback below.
      }
      if (!removedViaMethod) {
        try {
          const parent = backdrop.parentNode as {
            readonly removeChild?: (child: Node) => unknown;
          } | null | undefined;
          if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
            parent.removeChild(backdrop);
          }
        } catch {
          // Ignore restricted DOM removal errors.
        }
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
