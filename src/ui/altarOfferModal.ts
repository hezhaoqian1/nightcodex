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
  readonly offerBlockedReason?: string | null;
}

export interface AltarOfferModalCallbacks {
  readonly onChoose: (choice: 'offer' | 'leave') => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface AltarOfferModalController {
  readonly root: HTMLElement;
  update(offer: AltarOfferModalView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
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

function isDocumentRootElement(value: unknown): boolean {
  if (typeof document === 'undefined' || value === null || value === undefined) {
    return false;
  }
  try {
    if (value === document.body) {
      return true;
    }
  } catch {
    // Ignore restricted/throwing document.body getter and continue checking documentElement.
  }
  try {
    return value === document.documentElement;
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
  try {
    const seen = new Set<unknown>();
    let cur: unknown = (target as { readonly parentNode?: unknown }).parentNode ?? null;
    let depth = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
      if (cur === root) {
        return true;
      }
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      cur = (cur as { readonly parentNode?: unknown }).parentNode ?? null;
      depth += 1;
    }
  } catch {
    return false;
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
  if (target === null || target === undefined) {
    return false;
  }
  try {
    if (typeof target.focus !== 'function') {
      return false;
    }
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

interface AltarKindMeta {
  readonly title: string;
  readonly tag: string;
}

const ALTAR_KIND_META: Readonly<Record<AltarModalKind, AltarKindMeta>> = {
  vitality_pact: { title: '命脉血契', tag: '命脉增幅' },
  charge_pact: { title: '灵势血契', tag: '灵势涌动' },
  sight_pact: { title: '夜瞳血契', tag: '夜瞳破雾' },
};

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_ALTAR_MEMBER_PREVIEWS = 16;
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

function isSafeArray(value: unknown): value is readonly unknown[] {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeBoundedLength(arr: readonly unknown[], maxLen: number): number {
  try {
    const raw = arr.length;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return 0;
    }
    return raw > maxLen ? maxLen : Math.floor(raw);
  } catch {
    return 0;
  }
}

function safeHasIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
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

function isFocusableLike(value: unknown): value is FocusableLike {
  if (value === null || typeof value !== 'object') {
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
    // Fall back to setAttribute when dataset getter/setter throws on restricted stubs.
  }
  try {
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(toDataAttributeName(key), value);
    }
  } catch {
    // Ignore restricted/read-only DOM stubs whose setAttribute also throws.
  }
}

function getWritableStyle(el: HTMLElement): CSSStyleDeclaration | null {
  try {
    const style = (el as { readonly style?: CSSStyleDeclaration | null }).style;
    return style != null && typeof style === 'object' ? style : null;
  } catch {
    return null;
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

function safeInt(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

function normalizeAltarOffer(raw: unknown): AltarOfferModalView | null {
  if (raw == null || !isSafeRecord(raw)) {
    return null;
  }
  const rawAltarId = readPropStrict(raw, 'altarId');
  const rawFloor = readPropStrict(raw, 'floor');
  const rawKind = readPropStrict(raw, 'kind');
  const rawHpCostPct = readPropStrict(raw, 'hpCostPct');
  const rawLivingCount = readPropStrict(raw, 'livingCount');
  const rawTotalHpSacrificed = readPropStrict(raw, 'totalHpSacrificed');
  const rawTotalHpHealed = readPropStrict(raw, 'totalHpHealed');
  const rawAnyClampedToOneHp = readPropStrict(raw, 'anyClampedToOneHp');
  const rawMemberPreviews = readPropStrict(raw, 'memberPreviews');
  const rawBlessingHeadline = readPropStrict(raw, 'blessingHeadline');
  const rawBlessingDetail = readPropStrict(raw, 'blessingDetail');
  const rawFallbackNote = readPropStrict(raw, 'fallbackNote');
  const rawOfferBlockedReason = readPropStrict(raw, 'offerBlockedReason');

  if (
    rawAltarId === SAFE_PROP_THREW ||
    rawFloor === SAFE_PROP_THREW ||
    rawKind === SAFE_PROP_THREW ||
    rawHpCostPct === SAFE_PROP_THREW ||
    rawLivingCount === SAFE_PROP_THREW ||
    rawTotalHpSacrificed === SAFE_PROP_THREW ||
    rawTotalHpHealed === SAFE_PROP_THREW ||
    rawAnyClampedToOneHp === SAFE_PROP_THREW ||
    rawMemberPreviews === SAFE_PROP_THREW ||
    rawBlessingHeadline === SAFE_PROP_THREW ||
    rawBlessingDetail === SAFE_PROP_THREW ||
    rawFallbackNote === SAFE_PROP_THREW ||
    rawOfferBlockedReason === SAFE_PROP_THREW
  ) {
    return null;
  }

  const memberPreviews: AltarOfferMemberCostPreview[] = [];
  if (isSafeArray(rawMemberPreviews)) {
    const limit = safeBoundedLength(rawMemberPreviews, MAX_ALTAR_MEMBER_PREVIEWS);
    for (let i = 0; i < limit; i += 1) {
      if (!safeHasIndex(rawMemberPreviews, i)) {
        continue;
      }
      const rawMember = readPropStrict(rawMemberPreviews, String(i));
      if (rawMember === SAFE_PROP_THREW || !isSafeRecord(rawMember)) {
        continue;
      }
      const mName = readPropStrict(rawMember, 'name');
      const mCurHp = readPropStrict(rawMember, 'currentHp');
      const mMaxHp = readPropStrict(rawMember, 'maxHp');
      const mLoss = readPropStrict(rawMember, 'hpLoss');
      const mAfter = readPropStrict(rawMember, 'hpAfter');
      if (
        mName === SAFE_PROP_THREW ||
        mCurHp === SAFE_PROP_THREW ||
        mMaxHp === SAFE_PROP_THREW ||
        mLoss === SAFE_PROP_THREW ||
        mAfter === SAFE_PROP_THREW
      ) {
        continue;
      }
      memberPreviews.push({
        name: typeof mName === 'string' ? mName : '',
        currentHp: typeof mCurHp === 'number' && Number.isFinite(mCurHp) ? mCurHp : 0,
        maxHp: typeof mMaxHp === 'number' && Number.isFinite(mMaxHp) ? mMaxHp : 1,
        hpLoss: typeof mLoss === 'number' && Number.isFinite(mLoss) ? mLoss : 0,
        hpAfter: typeof mAfter === 'number' && Number.isFinite(mAfter) ? mAfter : 0,
      });
    }
  }

  const safeKind: AltarModalKind =
    typeof rawKind === 'string' && Object.prototype.hasOwnProperty.call(ALTAR_KIND_META, rawKind)
      ? (rawKind as AltarModalKind)
      : 'vitality_pact';

  return {
    altarId: typeof rawAltarId === 'string' ? rawAltarId : '',
    floor: typeof rawFloor === 'number' && Number.isFinite(rawFloor) ? rawFloor : 1,
    kind: safeKind,
    hpCostPct: typeof rawHpCostPct === 'number' && Number.isFinite(rawHpCostPct) ? rawHpCostPct : 0,
    livingCount:
      typeof rawLivingCount === 'number' && Number.isFinite(rawLivingCount) ? rawLivingCount : 0,
    totalHpSacrificed:
      typeof rawTotalHpSacrificed === 'number' && Number.isFinite(rawTotalHpSacrificed)
        ? rawTotalHpSacrificed
        : 0,
    ...(typeof rawTotalHpHealed === 'number' && Number.isFinite(rawTotalHpHealed)
      ? { totalHpHealed: rawTotalHpHealed }
      : {}),
    anyClampedToOneHp: Boolean(rawAnyClampedToOneHp),
    memberPreviews,
    blessingHeadline: typeof rawBlessingHeadline === 'string' ? rawBlessingHeadline : '',
    blessingDetail: typeof rawBlessingDetail === 'string' ? rawBlessingDetail : '',
    fallbackNote: typeof rawFallbackNote === 'string' ? rawFallbackNote : null,
    offerBlockedReason: typeof rawOfferBlockedReason === 'string' ? rawOfferBlockedReason : null,
  };
}

function computeTotalDesiredLoss(
  previews: readonly AltarOfferMemberCostPreview[],
  safePct: number,
): number {
  let total = 0;
  const limit = safeBoundedLength(previews, MAX_ALTAR_MEMBER_PREVIEWS);
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(previews, i)) {
      continue;
    }
    const member = previews[i];
    if (!member || typeof member !== 'object') {
      continue;
    }
    const curHp = safeInt(member.currentHp, 0);
    if (curHp <= 0) {
      continue;
    }
    const maxHp = safeInt(member.maxHp, 1);
    total += Math.max(1, Math.floor((maxHp * safePct) / 100));
  }
  return total;
}

function isHpShortfallBlocked(
  offer: AltarOfferModalView,
  blockedReason: string,
  totalDesiredLoss: number,
  safeTotalSacrificed: number,
): boolean {
  if (blockedReason.length === 0) {
    return false;
  }
  return (
    offer.anyClampedToOneHp ||
    (totalDesiredLoss > 0 && safeTotalSacrificed < totalDesiredLoss) ||
    safeTotalSacrificed <= 0 ||
    blockedReason.includes('气血') ||
    blockedReason.includes('血祭') ||
    blockedReason.includes('1 血') ||
    blockedReason.includes('1血')
  );
}

/**
 * Resolves the vitality-pact heal total for the net-HP preview line.
 *
 * Live ViewModels projected by `liveAdapter.ts` always populate `offer.totalHpHealed`
 * directly from sim logic; the fallback below is retained strictly for backward
 * compatibility with legacy `AltarOfferModalView` snapshots that omit `totalHpHealed`
 * (locked by `tests/r65-c-defensive-and-ux-polish.test.ts:1212-1243,1794-1837`).
 */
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
    return Math.round(offer.totalHpHealed);
  }
  const limit = safeBoundedLength(previews, MAX_ALTAR_MEMBER_PREVIEWS);
  if (limit === 0) {
    return null;
  }
  let totalHeal = 0;
  let validLivingCount = 0;
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(previews, i)) {
      continue;
    }
    const member = previews[i];
    if (!member || typeof member !== 'object') {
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
    const nextMaxHp = Math.min(1_000_000, maxHp + rawBonus);
    const actualMaxHpBonus = Math.max(0, nextMaxHp - maxHp);
    const healBack = Math.floor(actualMaxHpBonus / 2);
    totalHeal += Math.max(0, Math.min(nextMaxHp, currentHp, hpAfter + healBack) - hpAfter);
  }
  return validLivingCount > 0 ? totalHeal : null;
}

const MAX_ALTAR_TRIM_SCAN = 1024;
const MAX_ALTAR_TOKEN_SCAN_LEN = 512;
const MAX_ALTAR_TOKEN_SPANS = 16;

function isAltarWsCode(code: number): boolean {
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

function boundedAltarTrim(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_ALTAR_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isAltarWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isAltarWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function buildOfferSignature(offer: AltarOfferModalView): string {
  const previews = isSafeArray(offer.memberPreviews) ? offer.memberPreviews : [];
  const limit = safeBoundedLength(previews, MAX_ALTAR_MEMBER_PREVIEWS);
  const parts: string[] = [
    offer.altarId,
    String(offer.floor),
    String(offer.kind ?? ''),
    String(offer.hpCostPct),
    String(offer.livingCount),
    String(offer.totalHpSacrificed),
    offer.totalHpHealed !== undefined ? String(offer.totalHpHealed) : '',
    offer.anyClampedToOneHp ? '1' : '0',
    offer.blessingHeadline,
    offer.blessingDetail,
    offer.fallbackNote ?? '',
    boundedAltarTrim(offer.offerBlockedReason, 256),
    String(limit),
  ];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(previews, i)) {
      continue;
    }
    const m = previews[i] as AltarOfferMemberCostPreview | undefined;
    if (!m || typeof m !== 'object') {
      continue;
    }
    parts.push(
      `${m.name}${SIG_RECORD}${m.currentHp}${SIG_RECORD}${m.maxHp}${SIG_RECORD}${m.hpLoss}${SIG_RECORD}${m.hpAfter}`,
    );
  }
  return parts.join(SIG_FIELD);
}

let nextAltarModalTitleId = 1;

const ALTAR_BLESSING_TOKEN_RE =
  /(?:（(?:合计|保底|最多|至少)\s{0,4}[+-]?\d[^（）]{0,64}）|[+-]\d{1,6}(?:\.\d{1,2})?%?(?:\s{0,2}(?:气血|护盾|充能|层|回合|点))?)/g;
const ALTAR_COST_TOKEN_RE = /(?:最大气血\s*\d+%|共损\s*\d+\s*气血|(?<!\d)\d+\s*气血)/g;

export function mountAltarOfferModal(
  container: HTMLElement,
  callbacks: AltarOfferModalCallbacks,
): AltarOfferModalController {
  let destroyed = false;
  let openState = false;
  let currentOfferBlocked = false;
  let lastRenderSignature: string | null = null;
  let optionListenerCleanups: (() => void)[] = [];
  let currentOptionButtons: HTMLButtonElement[] = [];
  let previouslyFocused: FocusableLike | null = null;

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
      if (parentEl !== undefined) {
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

  const getInlineStyleSafe = (el: unknown): unknown => {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      return (el as { readonly style?: unknown }).style ?? null;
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

  const isFlexOrGridDisplay = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return normalized.includes('flex') || normalized.includes('grid');
  };

  const isCssWideKeyword = (value: string): boolean =>
    value === 'inherit' ||
    value === 'initial' ||
    value === 'unset' ||
    value === 'revert' ||
    value === 'revert-layer';

  const isStaticPositionIgnoringZIndex = (
    el: unknown,
    inlineStyle: unknown,
    computedStyle: CSSStyleDeclaration | null | undefined,
  ): boolean => {
    const inlinePosRaw = readStylePropSafe(inlineStyle, 'position');
    const inlinePos =
      typeof inlinePosRaw === 'string' ? inlinePosRaw.trim().toLowerCase() : '';
    let isStatic = false;
    if (inlinePos === 'static') {
      isStatic = true;
    } else if (inlinePos === '' || isCssWideKeyword(inlinePos)) {
      const resolvedComputed =
        computedStyle !== undefined ? computedStyle : getComputedStyleSafe(el);
      const computedPosRaw = readStylePropSafe(resolvedComputed, 'position');
      const computedPos =
        typeof computedPosRaw === 'string' ? computedPosRaw.trim().toLowerCase() : '';
      isStatic = computedPos === 'static';
    }
    if (!isStatic) {
      return false;
    }
    const parent = getNextParent(el);
    if (isNonElementNode(parent)) {
      return true;
    }
    const parentInlineRaw = readStylePropSafe(getInlineStyleSafe(parent), 'display');
    const parentInline =
      typeof parentInlineRaw === 'string' ? parentInlineRaw.trim().toLowerCase() : '';
    if (parentInline !== '' && !isCssWideKeyword(parentInline)) {
      return !isFlexOrGridDisplay(parentInline);
    }
    const parentComputed = getComputedStyleSafe(parent);
    return !isFlexOrGridDisplay(readStylePropSafe(parentComputed, 'display'));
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
      // Fall back to explicit ancestor walk when closest() throws on stub/Proxy nodes.
    }
    const seenInline = new Set<unknown>();
    let cur: unknown = el;
    let depth = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
      if (isNonElementNode(cur) || seenInline.has(cur)) {
        break;
      }
      seenInline.add(cur);
      depth += 1;
      const candidate = cur as {
        readonly hidden?: unknown;
        readonly getAttribute?: (name: string) => unknown;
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
      const inlineStyle = getInlineStyleSafe(cur);
      if (
        isHiddenDisplay(readStylePropSafe(inlineStyle, 'display')) ||
        isHiddenVisibility(readStylePropSafe(inlineStyle, 'visibility'))
      ) {
        return false;
      }
      cur = getNextParent(cur);
    }
    const seenComputed = new Set<unknown>();
    cur = el;
    depth = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
      if (isNonElementNode(cur) || seenComputed.has(cur)) {
        break;
      }
      seenComputed.add(cur);
      depth += 1;
      const computed = getComputedStyleSafe(cur);
      if (
        computed !== null &&
        (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
          isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
      ) {
        return false;
      }
      cur = getNextParent(cur);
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
      const inlineStyle = getInlineStyleSafe(cur);
      let computed: CSSStyleDeclaration | null | undefined = undefined;
      let parsed = parseEffectiveZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
      if (parsed === null) {
        computed = getComputedStyleSafe(cur);
        if (computed !== null) {
          parsed = parseEffectiveZIndex(readStylePropSafe(computed, 'zIndex'));
        }
      }
      if (parsed !== null && !isStaticPositionIgnoringZIndex(cur, inlineStyle, computed)) {
        outermost = parsed;
      }
      cur = getNextParent(cur);
    }
    return outermost;
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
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
  };

  const captureShouldRestoreFocusBeforeClose = (): boolean => {
    try {
      if (typeof document === 'undefined') {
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
      focusElementSafely(target);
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
        // Continue detaching remaining option listeners even if one stub throws.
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

  const backdrop = createEl('div', 'nc-altar-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-altar-title-${nextAltarModalTitleId++}`;
  const dialog = createEl('section', 'nc-altar-card nc-panel-frame');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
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

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);

  const optionsWrap = createEl('div', 'nc-altar-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-altar-leave-btn',
    '[0] / [S] / [Esc] 暂离古坛（保留未启，稍后可回）',
  );
  leaveBtn.type = 'button';
  dialog.appendChild(leaveBtn);

  backdrop.appendChild(dialog);

  const callAltarCb = <K extends keyof AltarOfferModalCallbacks>(
    key: K,
    ...args: Parameters<NonNullable<AltarOfferModalCallbacks[K]>>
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

  const invokeChoice = (choice: 'offer' | 'leave'): void => {
    if (destroyed || !openState) {
      return;
    }
    callAltarCb('onChoose', choice);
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
    const el = target as { readonly tagName?: unknown; readonly isContentEditable?: unknown };
    try {
      if (el.isContentEditable === true) {
        return true;
      }
    } catch {
      // Ignore restricted/throwing isContentEditable getter and continue checking tagName.
    }
    try {
      const tag = typeof el.tagName === 'string' ? el.tagName.trim().toUpperCase() : '';
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    } catch {
      return false;
    }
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

      type DialogRelation =
        | { readonly kind: 'nested'; readonly otherAbove: boolean }
        | { readonly kind: 'sibling'; readonly selfZ: number; readonly otherZ: number };

      const compareAgainstDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): DialogRelation => {
        const lca = findLowestCommonAncestor(dialog, other);
        if (lca === other) {
          const selfRelZ = getEffectiveZIndex(dialog, lca) ?? 0;
          return { kind: 'nested', otherAbove: selfRelZ < 0 };
        }
        if (lca === dialog) {
          const otherRelZ = getEffectiveZIndex(other, lca) ?? 0;
          return { kind: 'nested', otherAbove: otherRelZ >= 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        return {
          kind: 'sibling',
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

      const docScan =
        typeof document !== 'undefined' && document !== null
          ? scanDialogList(document, null)
          : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : scanDialogList(container, container);

      if (scan !== null && scan.foundSelf) {
        let activeDialogRel: DialogRelation | null = null;
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === dialog || !isElementVisible(dlg)) {
            continue;
          }
          const rel = compareAgainstDialog(dlg, scan.boundary);
          if (i === scan.activeDialogIdx) {
            activeDialogRel = rel;
          }
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else {
            const selfWinsSameZ = allowSameZEarlierActive && activeDialog === dialog && rel.otherZ > 0;
            if (
              rel.otherZ > rel.selfZ ||
              (rel.otherZ === rel.selfZ && i > scan.selfIdx && !selfWinsSameZ)
            ) {
              return true;
            }
          }
        }
        if (activeDialog !== null && activeDialog !== dialog) {
          if (scan.activeDialogIdx < 0) {
            if (isElementVisible(activeDialog)) {
              const rel = compareAgainstDialog(activeDialog, null);
              if (rel.kind === 'nested') {
                return rel.otherAbove;
              }
              return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
            }
          } else if (allowSameZEarlierActive && activeDialogRel !== null) {
            if (activeDialogRel.kind === 'nested') {
              return activeDialogRel.otherAbove;
            }
            if (
              activeDialogRel.otherZ > activeDialogRel.selfZ ||
              (activeDialogRel.otherZ === activeDialogRel.selfZ && activeDialogRel.otherZ > 0)
            ) {
              return true;
            }
          }
        }
        return false;
      }

      if (activeDialog !== null && activeDialog !== dialog && isElementVisible(activeDialog)) {
        const rel = compareAgainstDialog(activeDialog, null);
        if (rel.kind === 'nested') {
          return rel.otherAbove;
        }
        return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
      }
      return false;
    } catch {
      return false;
    }
  }

  function isHandledModalKey(code: string, key: string): boolean {
    return (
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
      key === 'Escape'
    );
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

    const code = event.code ?? '';
    const key = event.key ?? '';
    if (!isHandledModalKey(code, key)) {
      return;
    }
    if (
      isVisibleConnectedEditableTarget(event.target) ||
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
        callAltarCb('onUiSound', 'focus');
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
          callAltarCb('onUiSound', 'focus');
        }
      }
      return;
    }

    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat && !currentOfferBlocked) {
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

  leaveBtn.addEventListener('click', onLeaveClick);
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

  function bindOptionClick(
    btn: HTMLButtonElement,
    choice: 'offer' | 'leave',
    targetCleanups: Array<() => void> = optionListenerCleanups,
  ): void {
    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(choice);
    };
    btn.addEventListener('click', handleClick);
    targetCleanups.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });
  }

  function buildOfferCard(
    offer: AltarOfferModalView,
    kindMeta: AltarKindMeta,
    targetCleanups: Array<() => void>,
  ): HTMLButtonElement {
    const blockedReason = boundedAltarTrim(offer.offerBlockedReason, 256);
    const isBlocked = blockedReason.length > 0;
    const btn = createEl('button', 'nc-altar-option nc-altar-option--offer');
    btn.type = 'button';
    setDatasetValue(btn, 'choice', 'offer');
    if (isBlocked) {
      btn.disabled = true;
      try {
        btn.setAttribute?.('aria-disabled', 'true');
      } catch {
        // Ignore throwing/restricted setAttribute stub.
      }
    }

    const head = createEl('div', 'nc-altar-option-head');
    head.appendChild(createEl('span', 'nc-altar-option-key nc-num', '[1]'));
    head.appendChild(createEl('span', 'nc-altar-option-tag', kindMeta.tag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-altar-option-name', `献血立契 · ${kindMeta.title}`));

    const populateAltarNowrapText = (target: HTMLElement, text: unknown): void => {
      const safeText = typeof text === 'string' ? text : '';
      if (safeText.length > MAX_ALTAR_TOKEN_SCAN_LEN) {
        target.textContent = safeText;
        return;
      }
      ALTAR_BLESSING_TOKEN_RE.lastIndex = 0;
      let lastIdx = 0;
      let matchCount = 0;
      let match: RegExpExecArray | null;
      while ((match = ALTAR_BLESSING_TOKEN_RE.exec(safeText)) !== null) {
        if (matchCount >= MAX_ALTAR_TOKEN_SPANS) {
          break;
        }
        matchCount += 1;
        if (match.index > lastIdx) {
          target.appendChild(createEl('span', 'nc-altar-text-seg', safeText.slice(lastIdx, match.index)));
        }
        target.appendChild(createEl('span', 'nc-nowrap-token', match[0]));
        lastIdx = match.index + match[0].length;
      }
      if (lastIdx === 0) {
        target.textContent = safeText;
      } else if (lastIdx < safeText.length) {
        target.appendChild(createEl('span', 'nc-altar-text-seg', safeText.slice(lastIdx)));
      }
    };

    const upsideBox = createEl('div', 'nc-altar-upside');
    upsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--upside', '▲ 契约赐福'),
    );
    const headlineEl = createEl('p', 'nc-altar-blessing-headline');
    populateAltarNowrapText(headlineEl, offer.blessingHeadline);
    upsideBox.appendChild(headlineEl);
    const detailEl = createEl('p', 'nc-altar-blessing-detail');
    populateAltarNowrapText(detailEl, offer.blessingDetail);
    upsideBox.appendChild(detailEl);
    const trimmedFallback = boundedAltarTrim(offer.fallbackNote, 512);
    if (trimmedFallback.length > 0) {
      upsideBox.appendChild(createEl('p', 'nc-altar-fallback-note', trimmedFallback));
    }
    btn.appendChild(upsideBox);

    const safeLiving = safeInt(offer.livingCount, 0);
    const safePct = safeInt(offer.hpCostPct, 0);
    const safeTotalSacrificed = safeInt(offer.totalHpSacrificed, 0);

    const previews = Array.isArray(offer.memberPreviews) ? offer.memberPreviews : [];
    const totalDesiredLoss = isBlocked ? computeTotalDesiredLoss(previews, safePct) : 0;
    const isHpBlocked =
      isBlocked &&
      isHpShortfallBlocked(offer, blockedReason, totalDesiredLoss, safeTotalSacrificed);

    const downsideBox = createEl('div', 'nc-altar-downside');
    downsideBox.appendChild(
      createEl('span', 'nc-altar-section-label nc-altar-section-label--downside', '▼ 血祭代价'),
    );
    let costSummaryText: string;
    if (!isBlocked) {
      const clampSuffix = offer.anyClampedToOneHp ? '；已有夜兽触发 1 气血保底。' : '。';
      costSummaryText = `全队存活 ${safeLiving} 兽各献最大气血 ${safePct}%（共损 ${safeTotalSacrificed} 气血，保底留 1 气血不致死）${clampSuffix}`;
    } else if (isHpBlocked) {
      costSummaryText =
        totalDesiredLoss > 0
          ? `全队存活 ${safeLiving} 兽需各献最大气血 ${safePct}%（全额需 ${totalDesiredLoss} 气血，留 1 气血底线后仅可献 ${safeTotalSacrificed} 气血，不足全额血祭）。`
          : `全队存活 ${safeLiving} 兽需各献最大气血 ${safePct}%（留 1 气血底线后仅可献 ${safeTotalSacrificed} 气血，不足全额血祭）。`;
    } else {
      costSummaryText =
        totalDesiredLoss > 0
          ? `全队存活 ${safeLiving} 兽需各献最大气血 ${safePct}%（全额需 ${totalDesiredLoss} 气血；当前无需献血立契）。`
          : `全队存活 ${safeLiving} 兽需各献最大气血 ${safePct}%（当前无法献血立契）。`;
    }
    const costSummaryEl = createEl('p', 'nc-altar-cost-summary');
    ALTAR_COST_TOKEN_RE.lastIndex = 0;
    let costLastIdx = 0;
    let costMatch: RegExpExecArray | null;
    while ((costMatch = ALTAR_COST_TOKEN_RE.exec(costSummaryText)) !== null) {
      if (costMatch.index > costLastIdx) {
        costSummaryEl.appendChild(
          createEl('span', 'nc-altar-text-seg', costSummaryText.slice(costLastIdx, costMatch.index)),
        );
      }
      const matchEnd = costMatch.index + costMatch[0].length;
      const tail = costSummaryText.slice(matchEnd);
      if (tail.startsWith('不致死）。')) {
        // R69-B9R (16781 R155 #5): Keep "1 气血不致死）。" unbroken while preserving inner .nc-nowrap-token "1 气血"
        const wrap = createEl('span', 'nc-nowrap');
        wrap.appendChild(createEl('span', 'nc-nowrap-token', costMatch[0]));
        wrap.appendChild(createEl('span', 'nc-altar-text-seg', '不致死）。'));
        costSummaryEl.appendChild(wrap);
        costLastIdx = matchEnd + '不致死）。'.length;
        ALTAR_COST_TOKEN_RE.lastIndex = costLastIdx;
      } else {
        costSummaryEl.appendChild(createEl('span', 'nc-nowrap-token', costMatch[0]));
        costLastIdx = matchEnd;
      }
    }
    if (costLastIdx === 0) {
      costSummaryEl.textContent = costSummaryText;
    } else if (costLastIdx < costSummaryText.length) {
      costSummaryEl.appendChild(
        createEl('span', 'nc-altar-text-seg', costSummaryText.slice(costLastIdx)),
      );
    }
    downsideBox.appendChild(costSummaryEl);

    const resolvedVitalityHeal = computeVitalityPactHealTotal(offer, previews);
    const hasVitalityHeal =
      resolvedVitalityHeal !== null && resolvedVitalityHeal > 0 && safeLiving > 0;
    const previewLimit = safeBoundedLength(previews, MAX_ALTAR_MEMBER_PREVIEWS);
    if (previewLimit > 0) {
      const stripEntries: Array<{ readonly name: string; readonly hpDelta: string }> = [];
      const tooltipParts: string[] = [];
      for (let i = 0; i < previewLimit; i += 1) {
        if (!safeHasIndex(previews, i)) {
          continue;
        }
        const member = previews[i];
        if (!member || typeof member !== 'object') {
          continue;
        }
        const curHp = safeInt(member.currentHp, 0);
        const maxHp = safeInt(member.maxHp, 1);
        const loss = safeInt(member.hpLoss, 0);
        const afterHp = safeInt(member.hpAfter, 0);
        const desiredLoss = Math.max(1, Math.floor((maxHp * safePct) / 100));
        const isClamped = afterHp === 1 && curHp > 0 && (curHp === 1 || desiredLoss >= curHp);
        const shortfall = Math.max(0, desiredLoss - loss);
        const clampTag = !isClamped
          ? ''
          : isBlocked
            ? shortfall > 0
              ? `(缺${shortfall})`
              : '(不足)'
            : '(保底)';
        stripEntries.push({ name: member.name, hpDelta: `${curHp}→${afterHp}${clampTag}` });
        const lossNote =
          isBlocked && isClamped
            ? shortfall > 0
              ? `（可献 -${loss}，缺 ${shortfall}）`
              : `（可献 -${loss}，不足）`
            : `（-${loss}）`;
        tooltipParts.push(`${member.name} ${curHp}/${maxHp} → ${afterHp}/${maxHp}${lossNote}`);
      }
      if (stripEntries.length > 0) {
        const stripPrefix = isBlocked ? '当前血量参考：' : hasVitalityHeal ? '血祭先损：' : '血祭后：';
        const stripRowEl = createEl('div', 'nc-altar-member-strip-row');
        const stripRowStyle = getWritableStyle(stripRowEl);
        if (stripRowStyle !== null) {
          try {
            stripRowStyle.display = 'flex';
            stripRowStyle.flexWrap = 'wrap';
            stripRowStyle.alignItems = 'baseline';
            stripRowStyle.gap = '4px 6px';
            stripRowStyle.padding = '5px 8px';
            stripRowStyle.borderRadius = '2px';
            stripRowStyle.background = 'rgba(11, 15, 26, 0.62)';
            stripRowStyle.border = 'none';
            stripRowStyle.borderLeft = '2px solid var(--nc-amber-primary)';
            stripRowStyle.fontSize = 'var(--nc-fs-xs)';
            stripRowStyle.lineHeight = '1.35';
          } catch {
            // Ignore read-only/frozen inline style stubs.
          }
        }
        const prefixEl = createEl('span', 'nc-altar-member-strip-prefix', stripPrefix);
        const prefixStyle = getWritableStyle(prefixEl);
        if (prefixStyle !== null) {
          try {
            prefixStyle.color = 'var(--nc-text-secondary)';
            prefixStyle.fontWeight = '600';
          } catch {
            // Ignore read-only/frozen inline style stubs.
          }
        }
        const stripEl = createEl('p', 'nc-altar-member-strip nc-num');
        for (let i = 0; i < stripEntries.length; i += 1) {
          const entry = stripEntries[i]!;
          if (i > 0) {
            stripEl.appendChild(createEl('span', 'nc-altar-member-sep nc-sr-only', ' · '));
          }
          const tokenEl = createEl('span', 'nc-altar-member-token');
          tokenEl.appendChild(createEl('span', 'nc-altar-member-name', `${entry.name} `));
          tokenEl.appendChild(createEl('span', 'nc-nowrap-token', entry.hpDelta));
          stripEl.appendChild(tokenEl);
        }
        const stripStyle = getWritableStyle(stripEl);
        if (stripStyle !== null) {
          try {
            stripStyle.display = 'contents';
            stripStyle.margin = '0';
            stripStyle.padding = '0';
            stripStyle.border = 'none';
            stripStyle.background = 'transparent';
          } catch {
            // Ignore read-only/frozen inline style stubs.
          }
        }
        const tooltipPrefix = isBlocked
          ? '当前血量参考（暂无法献血立契）：'
          : hasVitalityHeal
            ? '血祭先损（未计入赐福回血）：'
            : '血祭后：';
        const fullTooltip = `${tooltipPrefix}${tooltipParts.join('；')}`;
        stripRowEl.title = fullTooltip;
        stripEl.title = fullTooltip;
        stripRowEl.appendChild(prefixEl);
        stripRowEl.appendChild(stripEl);
        downsideBox.appendChild(stripRowEl);
      }
    }
    if (!isBlocked && resolvedVitalityHeal !== null && safeLiving > 0) {
      const netDelta = resolvedVitalityHeal - safeTotalSacrificed;
      let livingPreviewCount = 0;
      let allFullHp = true;
      for (let i = 0; i < previewLimit; i += 1) {
        if (!safeHasIndex(previews, i)) {
          continue;
        }
        const m = previews[i];
        if (m == null || typeof m !== 'object') {
          continue;
        }
        const cur = safeInt(m.currentHp, 0);
        if (cur <= 0) {
          continue;
        }
        livingPreviewCount += 1;
        if (cur < safeInt(m.maxHp, 1)) {
          allFullHp = false;
        }
      }
      allFullHp = livingPreviewCount > 0 && allFullHp;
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
      const netEl = createEl(
        'p',
        `nc-altar-net-preview${netModifier} nc-num`,
        `净气血：先损 ${safeTotalSacrificed} · 回 +${resolvedVitalityHeal}（${netLabel}）`,
      );
      downsideBox.appendChild(netEl);
    }
    btn.appendChild(downsideBox);

    btn.appendChild(
      createEl('div', 'nc-altar-cta nc-num', isBlocked ? blockedReason : '按 [1] 或点击献血立契'),
    );
    if (!isBlocked) {
      bindOptionClick(btn, 'offer', targetCleanups);
    }
    return btn;
  }

  function buildLeaveCard(targetCleanups: Array<() => void>): HTMLButtonElement {
    const btn = createEl('button', 'nc-altar-option nc-altar-option--leave');
    btn.type = 'button';
    setDatasetValue(btn, 'choice', 'leave');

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
    // R69-B8N (16781 R128 Ugliest #2): Symmetrical stay-intact status pills balancing left-card member strip & closing 70-80px hollow void
    const leaveFacts = createEl('div', 'nc-altar-leave-facts nc-num');
    const leaveFactPairs: ReadonlyArray<readonly [string, string]> = [
      ['古坛印记', '保留'],
      ['本层敌意', '+0'],
      ['全员气血', '零损'],
    ];
    for (let i = 0; i < leaveFactPairs.length; i += 1) {
      const [label, val] = leaveFactPairs[i]!;
      const pill = createEl('span', 'nc-altar-leave-fact');
      pill.appendChild(createEl('span', 'nc-altar-leave-fact-label', label));
      pill.appendChild(createEl('span', 'nc-altar-leave-fact-val', val));
      leaveFacts.appendChild(pill);
    }
    downsideBox.appendChild(leaveFacts);
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-altar-leave-note',
        '当前存活全员气血保持不变，可先探图补血或整备后再折返立契。',
      ),
    );
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-altar-cta nc-num', '按 [2] 或点击暂离保留'));
    bindOptionClick(btn, 'leave', targetCleanups);
    return btn;
  }

  function update(offer: AltarOfferModalView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const safeOffer = offer == null ? null : normalizeAltarOffer(offer);
    if (safeOffer == null) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        return;
      }
      let shouldRestore = false;
      try {
        const higherOpen = wasOpen && hasHigherOpenDialog(true);
        shouldRestore = wasOpen && !higherOpen && canRestorePreviousFocusBeforeClose();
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
        currentOfferBlocked = false;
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

    const signature = buildOfferSignature(safeOffer);
    const higherOpenOnEnter = !wasOpen && hasHigherOpenDialog(false);
    let nextPreviouslyFocused: FocusableLike | null = previouslyFocused;
    if (!wasOpen) {
      if (typeof document !== 'undefined') {
        const active = getActiveElementSafe();
        nextPreviouslyFocused =
          !higherOpenOnEnter &&
          isFocusableLike(active) &&
          !isDocumentRootElement(active) &&
          !isNodeInside(backdrop, active)
            ? active
            : null;
      } else {
        nextPreviouslyFocused = null;
      }
    }

    const blockedReason = boundedAltarTrim(safeOffer.offerBlockedReason, 256);
    const nextOfferBlocked = blockedReason.length > 0;

    if (wasOpen && signature === lastRenderSignature) {
      currentOfferBlocked = nextOfferBlocked;
      openState = true;
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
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
    const higherOpen = wasOpen
      ? !hadFocusOnLeave && !activeOwnedByExternal && hasHigherOpenDialog(true)
      : higherOpenOnEnter;

    const matchedKindMeta =
      typeof safeOffer.kind === 'string' &&
      Object.prototype.hasOwnProperty.call(ALTAR_KIND_META, safeOffer.kind)
        ? ALTAR_KIND_META[safeOffer.kind]
        : undefined;
    const kindMeta = matchedKindMeta ?? ALTAR_KIND_META.vitality_pact;
    const safeFloor = safeInt(safeOffer.floor, 1);
    const safePct = safeInt(safeOffer.hpCostPct, 0);
    const safeLiving = safeInt(safeOffer.livingCount, 0);
    const safeTotalSacrificed = safeInt(safeOffer.totalHpSacrificed, 0);
    const headerPreviews = safeOffer.memberPreviews;
    const headerDesiredLoss = nextOfferBlocked
      ? computeTotalDesiredLoss(headerPreviews, safePct)
      : 0;
    const headerHpBlocked =
      nextOfferBlocked &&
      isHpShortfallBlocked(safeOffer, blockedReason, headerDesiredLoss, safeTotalSacrificed);
    let nextMetaText: string;
    if (!nextOfferBlocked) {
      const clampMeta = safeOffer.anyClampedToOneHp ? ' · 含保底留 1 血' : '';
      nextMetaText = `血祭比例 ${safePct}% 最大气血 · 存活 ${safeLiving} 兽 · 共损 ${safeTotalSacrificed} 气血${clampMeta}`;
    } else if (headerHpBlocked) {
      const sacrificeMeta =
        headerDesiredLoss > 0
          ? `需 ${headerDesiredLoss} / 可献 ${safeTotalSacrificed} 气血`
          : `可献 ${safeTotalSacrificed} 气血`;
      nextMetaText = `血祭比例 ${safePct}% 最大气血 · 存活 ${safeLiving} 兽 · ${sacrificeMeta} · 气血不足全额血祭`;
    } else {
      const nonHpCost = headerDesiredLoss > 0 ? headerDesiredLoss : safeTotalSacrificed;
      nextMetaText = `血祭比例 ${safePct}% 最大气血 · 存活 ${safeLiving} 兽 · 需 ${nonHpCost} 气血 · 当前无需立契`;
    }

    const nextCleanups: Array<() => void> = [];
    let offerBtn: HTMLButtonElement;
    let leaveCardBtn: HTMLButtonElement;
    try {
      titleEl.textContent = `第 ${safeFloor} 层 · 血契古坛（${kindMeta.title}）`;
      metaEl.textContent = nextMetaText;

      offerBtn = buildOfferCard(safeOffer, kindMeta, nextCleanups);
      leaveCardBtn = buildLeaveCard(nextCleanups);
      const nextButtons = [offerBtn, leaveCardBtn];
      replaceElementChildren(optionsWrap, nextButtons);
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      clearOptionListeners();
      for (const cleanup of nextCleanups) {
        optionListenerCleanups.push(cleanup);
      }
      currentOptionButtons = nextButtons;
    } catch (err) {
      for (const cleanup of nextCleanups) {
        try {
          cleanup();
        } catch {
          // Ignore cleanup failure during rollback.
        }
      }
      clearOptionListeners();
      currentOptionButtons = [];
      try {
        replaceElementChildren(optionsWrap, []);
      } catch {
        // Ignore restricted DOM teardown errors during rollback.
      }
      openState = false;
      currentOfferBlocked = false;
      lastRenderSignature = null;
      previouslyFocused = null;
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore throwing backdrop.hidden stub during rollback.
      }
      throw err;
    }

    if (!wasOpen) {
      previouslyFocused = nextPreviouslyFocused;
    }
    currentOfferBlocked = nextOfferBlocked;
    lastRenderSignature = signature;
    openState = true;

    const defaultFocusBtn = offerBtn.disabled ? leaveCardBtn : offerBtn;
    if (!higherOpen) {
      if (!wasOpen) {
        focusElementSafely(defaultFocusBtn ?? leaveBtn);
      } else if (!hadFocusOnLeave && !activeOwnedByExternal) {
        const clampedIdx =
          prevFocusedIdx >= 0
            ? Math.min(prevFocusedIdx, Math.max(0, currentOptionButtons.length - 1))
            : 0;
        const candidateBtn = currentOptionButtons[clampedIdx];
        const targetBtn =
          candidateBtn !== undefined && !candidateBtn.disabled ? candidateBtn : defaultFocusBtn;
        focusElementSafely(targetBtn ?? leaveBtn);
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
      shouldRestore = wasOpen && !higherOpen && canRestorePreviousFocusBeforeClose();
    } catch {
      shouldRestore = false;
    } finally {
      destroyed = true;
      openState = false;
      currentOfferBlocked = false;
      lastRenderSignature = null;
      clearOptionListeners();
      try {
        leaveBtn.removeEventListener?.('click', onLeaveClick);
      } catch {
        // Ignore throwing stub removeEventListener so window & backdrop teardown still run.
      }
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
        backdrop.hidden = true;
      } catch {
        // Ignore throwing backdrop.hidden setter on restricted stubs.
      }
      let removedViaMethod = false;
      try {
        const removeBackdrop = (backdrop as { readonly remove?: () => void }).remove;
        if (typeof removeBackdrop === 'function') {
          removeBackdrop.call(backdrop);
          removedViaMethod = true;
        }
      } catch {
        removedViaMethod = false;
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
          // Ignore throwing or missing backdrop removal on restricted DOM stubs.
        }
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
