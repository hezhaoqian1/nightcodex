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

function safeInt(value: unknown, min = 0, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.floor(value));
}

function normalizeVaultPrompt(raw: unknown): VaultPromptView | null {
  if (raw == null || !isSafeRecord(raw)) {
    return null;
  }
  const rawVaultId = readPropStrict(raw, 'vaultId');
  const rawFloor = readPropStrict(raw, 'floor');
  const rawFloorHostility = readPropStrict(raw, 'floorHostility');
  const rawPlunderHostilityAfter = readPropStrict(raw, 'plunderHostilityAfter');
  const rawAlertRadius = readPropStrict(raw, 'alertRadius');
  const rawNearbyAlertableCount = readPropStrict(raw, 'nearbyAlertableCount');
  const rawNearbyChasingCount = readPropStrict(raw, 'nearbyChasingCount');
  const rawNearbyChasingHasBoss = readPropStrict(raw, 'nearbyChasingHasBoss');
  const rawHasHighTier = readPropStrict(raw, 'hasUnownedHighTierRelic');
  const rawHasUncommon = readPropStrict(raw, 'hasUnownedUncommonRelic');
  const rawHasCommon = readPropStrict(raw, 'hasUnownedCommonRelic');
  const rawPlunderFallbackHeal = readPropStrict(raw, 'plunderFallbackTotalHeal');
  const rawSkimFallbackHeal = readPropStrict(raw, 'skimFallbackHeal');

  if (
    rawVaultId === SAFE_PROP_THREW ||
    rawFloor === SAFE_PROP_THREW ||
    rawFloorHostility === SAFE_PROP_THREW ||
    rawPlunderHostilityAfter === SAFE_PROP_THREW ||
    rawAlertRadius === SAFE_PROP_THREW ||
    rawNearbyAlertableCount === SAFE_PROP_THREW ||
    rawNearbyChasingCount === SAFE_PROP_THREW ||
    rawNearbyChasingHasBoss === SAFE_PROP_THREW ||
    rawHasHighTier === SAFE_PROP_THREW ||
    rawHasUncommon === SAFE_PROP_THREW ||
    rawHasCommon === SAFE_PROP_THREW ||
    rawPlunderFallbackHeal === SAFE_PROP_THREW ||
    rawSkimFallbackHeal === SAFE_PROP_THREW
  ) {
    return null;
  }

  const safeFloorHostility = safeInt(rawFloorHostility, 0, 0);
  const safeChasingCount = safeInt(rawNearbyChasingCount, 0, 0);
  return {
    vaultId: typeof rawVaultId === 'string' ? rawVaultId : '',
    floor: safeInt(rawFloor, 1, 1),
    floorHostility: safeFloorHostility,
    plunderHostilityAfter: safeInt(rawPlunderHostilityAfter, 0, safeFloorHostility),
    alertRadius: safeInt(rawAlertRadius, 0, 0),
    nearbyAlertableCount: safeInt(rawNearbyAlertableCount, 0, 0),
    nearbyChasingCount: safeChasingCount,
    nearbyChasingHasBoss: safeChasingCount > 0 && Boolean(rawNearbyChasingHasBoss),
    hasUnownedHighTierRelic: Boolean(rawHasHighTier),
    ...(rawHasUncommon !== undefined ? { hasUnownedUncommonRelic: Boolean(rawHasUncommon) } : {}),
    hasUnownedCommonRelic: Boolean(rawHasCommon),
    plunderFallbackTotalHeal: safeInt(rawPlunderFallbackHeal, 0, 0),
    skimFallbackHeal: safeInt(rawSkimFallbackHeal, 0, 0),
  };
}

function buildPromptSignature(prompt: VaultPromptView): string {
  const safeFloor = safeInt(prompt.floor, 1, 1);
  const safeFloorHostility = safeInt(prompt.floorHostility, 0, 0);
  const safePlunderHostilityAfter = safeInt(prompt.plunderHostilityAfter, 0, safeFloorHostility);
  const safeAlertRadius = safeInt(prompt.alertRadius, 0, 0);
  const safeNearbyCount = safeInt(prompt.nearbyAlertableCount, 0, 0);
  const safeChasingCount = safeInt(prompt.nearbyChasingCount ?? 0, 0, 0);
  const hasChasingBoss = safeChasingCount > 0 && Boolean(prompt.nearbyChasingHasBoss);
  const safePlunderHeal = safeInt(prompt.plunderFallbackTotalHeal, 0, 0);
  const safeSkimHeal = safeInt(prompt.skimFallbackHeal, 0, 0);
  return [
    typeof prompt.vaultId === 'string' ? prompt.vaultId : '',
    String(safeFloor),
    String(safeFloorHostility),
    String(safePlunderHostilityAfter),
    String(safeAlertRadius),
    String(safeNearbyCount),
    String(safeChasingCount),
    hasChasingBoss ? '1' : '0',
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
  readonly chasingCount: number;
  readonly hostilityDelta: number;
}): string {
  const {
    hasHighTier,
    hasCommon,
    hasSkimFallbackRelic,
    nearbyCount,
    chasingCount,
    hostilityDelta,
  } = params;
  const allRelicsOwned = !hasHighTier && !hasCommon && !hasSkimFallbackRelic;

  if (allRelicsOwned) {
    if (nearbyCount > 0 && chasingCount > 0) {
      return '近邻已有追兵逼近，本局遗物已尽数收入囊中，破印夺珍可转为全队回血并充能却还将惊动周边异兽，慎启偏匣则稳健休整而无敌意之虞。';
    }
    if (nearbyCount > 0) {
      return '本局遗物已尽数收入囊中，破印夺珍可转为全队回血并充能却惊动周边异兽，慎启偏匣则稳健休整而无敌意之虞。';
    }
    if (chasingCount > 0) {
      return hostilityDelta > 0
        ? '近邻已有追兵逼近，本局遗物已尽数收入囊中，破印夺珍可转为全队回血并充能（另增本层敌意），慎启偏匣则稳健休整而无敌意之虞。'
        : '近邻已有追兵逼近，本局遗物已尽数收入囊中且本层敌意已达上限，破印夺珍可转为全队回血并充能，慎启偏匣则稳健休整。';
    }
    return hostilityDelta > 0
      ? '本局遗物已尽数收入囊中，破印夺珍可不惊动追击转为全队回血并充能（仅增本层敌意），慎启偏匣则稳健休整而无敌意之虞。'
      : '本局遗物已尽数收入囊中且本层敌意已达上限，破印夺珍可不惊动追击转为全队回血并充能，慎启偏匣则稳健休整。';
  }

  if (hasHighTier && !hasCommon && !hasSkimFallbackRelic) {
    if (nearbyCount > 0 && chasingCount > 0) {
      return '近邻已有追兵逼近，偏匣常品已尽，破印夺珍仍可求主匣稀珍却还将惊动周边异兽，慎启偏匣则改为主战稳健休整而无敌意之虞。';
    }
    if (nearbyCount > 0) {
      return '偏匣常品已尽，破印夺珍仍可求主匣稀珍却惊动周边异兽，慎启偏匣则改为主战稳健休整而无敌意之虞。';
    }
    if (chasingCount > 0) {
      return hostilityDelta > 0
        ? '近邻已有追兵逼近，偏匣常品已尽，破印夺珍仍可求主匣稀珍但须防合围（另增本层敌意），慎启偏匣则改为主战稳健休整而无敌意之虞。'
        : '近邻已有追兵逼近，偏匣常品已尽且本层敌意已达上限，破印夺珍仍可求主匣稀珍但须防合围，慎启偏匣则改为主战稳健休整。';
    }
    return hostilityDelta > 0
      ? '偏匣常品已尽，破印夺珍可不惊动追击仍求主匣稀珍（仅增本层敌意），慎启偏匣则改为主战稳健休整而无敌意之虞。'
      : '偏匣常品已尽且本层敌意已达上限，破印夺珍可不惊动追击直取主匣稀珍，慎启偏匣则改为主战稳健休整。';
  }

  if (!hasHighTier) {
    const plunderGoal = hasCommon ? '改启常品' : '转为全队回血并充能';
    const skimGoal = hasCommon ? '稳取常品' : '稳取未持遗物';
    if (nearbyCount > 0 && chasingCount > 0) {
      return `近邻已有追兵逼近，主匣高阶遗物已尽，破印夺珍${plunderGoal}却还将惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
    }
    if (nearbyCount > 0) {
      return `主匣高阶遗物已尽，破印夺珍${plunderGoal}却惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
    }
    if (chasingCount > 0) {
      return hostilityDelta > 0
        ? `近邻已有追兵逼近，主匣高阶遗物已尽，破印夺珍${plunderGoal}但须防合围（另增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
        : `近邻已有追兵逼近，主匣高阶遗物已尽且本层敌意已达上限，破印夺珍${plunderGoal}但须防合围，慎启偏匣则${skimGoal}。`;
    }
    return hostilityDelta > 0
      ? `主匣高阶遗物已尽，破印夺珍可不惊动追击${plunderGoal}（仅增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
      : `主匣高阶遗物已尽且本层敌意已达上限，破印夺珍可不惊动追击${plunderGoal}，慎启偏匣则${skimGoal}。`;
  }

  const skimGoal = hasCommon ? '稳取常品' : '稳取未持遗物';
  if (nearbyCount > 0 && chasingCount > 0) {
    return `近邻已有追兵逼近，青铜宝匣封印犹存，破印夺珍可求稀珍却还将惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
  }
  if (nearbyCount > 0) {
    return `青铜宝匣封印犹存，破印夺珍可求稀珍却惊动周边异兽，慎启偏匣则${skimGoal}而无敌意之虞。`;
  }
  if (chasingCount > 0) {
    return hostilityDelta > 0
      ? `近邻已有追兵逼近，青铜宝匣封印犹存，破印夺珍可求稀珍但须防合围（另增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
      : `近邻已有追兵逼近，本层敌意已达上限，破印夺珍可求稀珍但须防合围，慎启偏匣则${skimGoal}。`;
  }
  return hostilityDelta > 0
    ? `青铜宝匣封印犹存，破印夺珍可求稀珍且不惊动追击（仅增本层敌意），慎启偏匣则${skimGoal}而无敌意之虞。`
    : `青铜宝匣封印犹存，本层敌意已达上限，破印夺珍可不惊动追击直取稀珍，慎启偏匣则${skimGoal}。`;
}

let nextVaultModalTitleId = 1;

const VAULT_TOKEN_RE =
  /(?:（\d+\s*→\s*\d+）|敌意\s*[+-]\d+|\+\d+(?:\s*(?:气血|充能)|%)|充能\s*\+\d+|直距\s*\d+\s*格内|≤\s*\d+\s*格|(?<!\d)\d+(?:\s*→\s*\d+|\s*股追兵|\s*只))/g;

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

  const callVaultCb = <K extends keyof VaultOfferModalCallbacks>(
    key: K,
    ...args: Parameters<NonNullable<VaultOfferModalCallbacks[K]>>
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

  const invokeChoice = (choice: VaultChoice): void => {
    if (destroyed || !openState) {
      return;
    }
    callVaultCb('onChoose', choice);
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
      const active = getActiveElementSafe();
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
        callVaultCb('onUiSound', 'focus');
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
          callVaultCb('onUiSound', 'focus');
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

  function buildOptionButton(
    config: {
      readonly choice: 'plunder' | 'skim';
      readonly modifierClass: string;
      readonly shortcut: string;
      readonly tag: string;
      readonly name: string;
      readonly upsideText: string;
      readonly upsideTitle?: string;
      readonly downsideText: string;
      readonly cta: string;
    },
    cleanupSink: (() => void)[],
  ): HTMLButtonElement {
    const btn = createEl('button', `nc-vault-option ${config.modifierClass}`);
    btn.type = 'button';
    setDatasetValue(btn, 'choice', config.choice);

    const head = createEl('div', 'nc-vault-option-head');
    head.appendChild(createEl('span', 'nc-vault-option-key nc-num', config.shortcut));
    head.appendChild(createEl('span', 'nc-vault-option-tag', config.tag));
    btn.appendChild(head);

    const populateVaultBodyText = (bodyEl: HTMLSpanElement, bodyText: string): void => {
      VAULT_TOKEN_RE.lastIndex = 0;
      let lastIdx = 0;
      let match: RegExpExecArray | null;
      let matchedAny = false;
      while ((match = VAULT_TOKEN_RE.exec(bodyText)) !== null) {
        matchedAny = true;
        if (match.index > lastIdx) {
          bodyEl.appendChild(
            createEl('span', 'nc-vault-text-seg', bodyText.slice(lastIdx, match.index)),
          );
        }
        bodyEl.appendChild(createEl('span', 'nc-nowrap-token', match[0]));
        lastIdx = match.index + match[0].length;
      }
      if (!matchedAny) {
        bodyEl.textContent = bodyText;
        return;
      }
      if (lastIdx < bodyText.length) {
        bodyEl.appendChild(createEl('span', 'nc-vault-text-seg', bodyText.slice(lastIdx)));
      }
    };

    const populateVaultEffectParagraph = (
      paragraph: HTMLParagraphElement,
      text: string,
      variant: 'upside' | 'downside',
    ): void => {
      const colonIdx = text.indexOf('：');
      if (colonIdx > 0) {
        const tagEl = createEl(
          'span',
          `nc-vault-effect-tag nc-vault-effect-tag--${variant}`,
        );
        tagEl.appendChild(createEl('span', 'nc-vault-effect-tag-label', text.slice(0, colonIdx)));
        tagEl.appendChild(createEl('span', 'nc-sr-only', '：'));
        paragraph.appendChild(tagEl);
        const bodyEl = createEl('span', 'nc-vault-effect-body');
        populateVaultBodyText(bodyEl, text.slice(colonIdx + 1));
        paragraph.appendChild(bodyEl);
      } else {
        paragraph.textContent = text;
      }
    };

    btn.appendChild(createEl('div', 'nc-vault-option-name', config.name));
    const upsideEl = createEl('p', 'nc-vault-upside');
    populateVaultEffectParagraph(upsideEl, config.upsideText, 'upside');
    if (config.upsideTitle) {
      upsideEl.title = config.upsideTitle;
    }
    btn.appendChild(upsideEl);
    const downsideEl = createEl('p', 'nc-vault-downside');
    populateVaultEffectParagraph(downsideEl, config.downsideText, 'downside');
    btn.appendChild(downsideEl);
    btn.appendChild(createEl('div', 'nc-vault-cta nc-num', config.cta));

    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(config.choice);
    };
    btn.addEventListener('click', handleClick);
    cleanupSink.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });

    return btn;
  }

  function update(prompt: VaultPromptView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const safePrompt = prompt == null ? null : normalizeVaultPrompt(prompt);
    if (safePrompt == null) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      let shouldRestore = false;
      try {
        shouldRestore =
          wasOpen && !hasHigherOpenDialog(true) && canRestorePreviousFocusBeforeClose();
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

    const signature = buildPromptSignature(safePrompt);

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
    const prevFocusedIdx = currentOptionButtons.indexOf(activeBeforeRender as HTMLButtonElement);
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);
    const higherOpenOnRefresh =
      wasOpen && !hadFocusOnLeave && !activeOwnedByExternal && hasHigherOpenDialog(true);

    const safeFloor = safePrompt.floor;
    const safeAlertRadius = safePrompt.alertRadius;
    const safeFloorHostility = safePrompt.floorHostility;
    const safePlunderHostilityAfter = safePrompt.plunderHostilityAfter;
    const walkLimit = safeAlertRadius + 4;
    const actualHostilityDelta = Math.max(0, safePlunderHostilityAfter - safeFloorHostility);
    const safeNearbyCount = safePrompt.nearbyAlertableCount;
    const safeChasingCount = safePrompt.nearbyChasingCount ?? 0;
    const hasChasingBoss = safeChasingCount > 0 && Boolean(safePrompt.nearbyChasingHasBoss);
    const chasingLabel = hasChasingBoss
      ? `${safeChasingCount} 股追兵（含镇守）`
      : `${safeChasingCount} 股追兵`;
    const safePlunderHeal = safePrompt.plunderFallbackTotalHeal;
    const safeSkimHeal = safePrompt.skimFallbackHeal;
    const hasHighTier = safePrompt.hasUnownedHighTierRelic;
    const hasCommon = safePrompt.hasUnownedCommonRelic;
    const hasSkimFallbackRelic = Boolean(
      safePrompt.hasUnownedUncommonRelic ?? safePrompt.hasUnownedHighTierRelic,
    );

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
      safeNearbyCount > 0 && safeChasingCount > 0
        ? `▼ 风险：近邻已有 ${chasingLabel}，破印还将惊动直距 ${safeAlertRadius} 格内（步距 ≤ ${walkLimit} 格）共 ${safeNearbyCount} 只非首领异兽，${hostilityNote}；启封后宝匣即空。`
        : safeNearbyCount > 0
          ? `▼ 风险：惊动直距 ${safeAlertRadius} 格内（步距 ≤ ${walkLimit} 格）共 ${safeNearbyCount} 只非首领异兽，${hostilityNote}；启封后宝匣即空。`
          : safeChasingCount > 0
            ? `▼ 风险：近邻已有 ${chasingLabel}，开启亦须防范合围，${hostilityNote}；启封后宝匣即空。`
            : `▼ 权衡：近邻无游荡敌兽，开启不会引动追击，${calmHostilityNote}；启封后宝匣即空。`;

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

    const nextCleanups: (() => void)[] = [];
    let clearedPreviousListeners = false;
    try {
      const plunderBtn = buildOptionButton(
        {
          choice: 'plunder',
          modifierClass: 'nc-vault-option--plunder',
          shortcut: '[1]',
          tag:
            safeChasingCount > 0
              ? safeNearbyCount > 0
                ? hasChasingBoss
                  ? '镇守合围'
                  : '追兵合围'
                : hasChasingBoss
                  ? '镇守临近'
                  : '追兵临近'
              : hasHighTier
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
        },
        nextCleanups,
      );

      const skimBtn = buildOptionButton(
        {
          choice: 'skim',
          modifierClass: 'nc-vault-option--skim',
          shortcut: '[2]',
          tag: '稳健取用',
          name: '慎启偏匣',
          upsideText: skimUpside,
          upsideTitle: skimUpsideTitle,
          downsideText: skimDownside,
          cta: '按 [2] 或点击慎启偏匣',
        },
        nextCleanups,
      );

      const nextButtons = [plunderBtn, skimBtn];
      const nextTitle = `第 ${safeFloor} 层 · 藏器宝库`;
      const nextSubtitle = buildVaultSubtitle({
        hasHighTier,
        hasCommon,
        hasSkimFallbackRelic,
        nearbyCount: safeNearbyCount,
        chasingCount: safeChasingCount,
        hostilityDelta: actualHostilityDelta,
      });
      const nextMeta =
        safeNearbyCount > 0 && safeChasingCount > 0
          ? `本层敌意 ${safeFloorHostility} · 近邻已有 ${chasingLabel} · 还将惊动直距 ${safeAlertRadius} 格内（步距上限 ${walkLimit} 格）非首领异兽 ${safeNearbyCount} 只`
          : safeNearbyCount > 0
            ? `本层敌意 ${safeFloorHostility} · 惊动直距 ${safeAlertRadius} 格（步距上限 ${walkLimit} 格） · 附近可惊动非首领异兽 ${safeNearbyCount} 只`
            : safeChasingCount > 0
              ? `本层敌意 ${safeFloorHostility} · 近邻已有 ${chasingLabel} · 开启亦须防范合围`
              : `本层敌意 ${safeFloorHostility} · 近邻无游荡敌兽 · 开启不会引动追击`;

      clearedPreviousListeners = true;
      clearOptionListeners();
      titleEl.textContent = nextTitle;
      subtitleEl.textContent = nextSubtitle;
      metaEl.textContent = nextMeta;
      replaceElementChildren(optionsWrap, nextButtons);
      optionListenerCleanups = nextCleanups;
      currentOptionButtons = nextButtons;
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
          // Continue detaching uncommitted option listeners on rollback.
        }
      }
      if (!wasOpen || clearedPreviousListeners) {
        clearOptionListeners();
        try {
          replaceElementChildren(optionsWrap, []);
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
        focusElementSafely(currentOptionButtons[0] ?? leaveBtn);
      }
    } else if (!hadFocusOnLeave && !activeOwnedByExternal && !higherOpenOnRefresh) {
      const clampedIdx =
        prevFocusedIdx >= 0
          ? Math.min(prevFocusedIdx, Math.max(0, currentOptionButtons.length - 1))
          : 0;
      focusElementSafely(currentOptionButtons[clampedIdx] ?? leaveBtn);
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
        wasOpen && !hasHigherOpenDialog(true) && canRestorePreviousFocusBeforeClose();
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
