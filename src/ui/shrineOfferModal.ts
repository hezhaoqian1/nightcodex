/**
 * Standalone Accessible Shrine Relic Selection Modal (古坛择遗 + 跳过权) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `ShrineOfferView | null` snapshots; zero game logic or state mutation.
 * - Renders 1–3 side-by-side Eastern dark-jade/gold cards showing shortcut badge, category label,
 *   relic name, explicit upside (`▲ 增益`) & downside (`▼ 代价`), plus a clear skip control.
 * - Cleans up every DOM node and event listener deterministically in `destroy()`.
 */

import type { RelicCategory, RelicSynergyTag } from '../sim/index';
import { getRelicSynergyTier1BonusSummary } from './liveAdapter';
import type { ShrineOfferView } from './viewModel';

const CANONICAL_RELIC_SYNERGY_TAGS: ReadonlySet<string> = new Set<RelicSynergyTag>([
  'bond',
  'breaker',
  'burst',
  'corrode',
  'echo',
  'ember',
  'seal',
  'sustain',
]);

function isRelicSynergyTag(value: unknown): value is RelicSynergyTag {
  return typeof value === 'string' && CANONICAL_RELIC_SYNERGY_TAGS.has(value);
}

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
const MAX_SHRINE_SYNERGY_PREVIEWS = 32;

function safeBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const rawLen = arr.length;
    return typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
      ? Math.min(cap, Math.floor(rawLen))
      : 0;
  } catch {
    return 0;
  }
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

const MAX_SHRINE_TRIM_SCAN = 1024;
const MAX_SHRINE_EFFECT_SCAN_LEN = 65_536;
const MAX_SHRINE_TOKEN_SPANS = 16;

function isShrineWsCode(code: number): boolean {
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

function boundedShrineTrim(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_SHRINE_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isShrineWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isShrineWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

const SHRINE_NUM_RE =
  /(?:[+-]\d{1,6}(?:\.\d{1,2})?%?|×\d{1,4}(?:\.\d{1,2})?|(?<!\d)\d{1,6}(?:\/\d{1,6}|(?:\.\d{1,2})?(?:%|(?:[–~-]\d{1,6}(?:\.\d{1,2})?)?(?=\s{0,2}(?:点|层|次|回合|格|步|血|件|充能)))))/g;
const SHRINE_FOLLOWING_UNIT_RE = /^(?:\s{0,2})(?:层上限|点|层|次|回合|格|步|血|件|充能)/;

function appendShrineHighlightedText(
  targetEl: HTMLElement,
  safeText: string,
  appendOnly = false,
): void {
  const appendShrinePlainChunk = (chunk: string): void => {
    if (chunk.length === 0) return;
    const guardToken = '引爆爆发';
    const gIdx = chunk.indexOf(guardToken);
    if (gIdx >= 0) {
      if (gIdx > 0) {
        targetEl.appendChild(createEl('span', undefined, chunk.slice(0, gIdx)));
      }
      targetEl.appendChild(createEl('span', 'nc-nowrap', guardToken));
      const rest = chunk.slice(gIdx + guardToken.length);
      if (rest.length > 0) {
        targetEl.appendChild(createEl('span', undefined, rest));
      }
      return;
    }
    targetEl.appendChild(createEl('span', undefined, chunk));
  };
  if (safeText.length > MAX_SHRINE_EFFECT_SCAN_LEN) {
    if (appendOnly) {
      targetEl.appendChild(createEl('span', undefined, safeText));
    } else {
      targetEl.textContent = safeText;
    }
    return;
  }
  SHRINE_NUM_RE.lastIndex = 0;
  let lastIdx = 0;
  let matched = false;
  let matchCount = 0;
  let match: RegExpExecArray | null;
  while ((match = SHRINE_NUM_RE.exec(safeText)) !== null) {
    if (matchCount >= MAX_SHRINE_TOKEN_SPANS) {
      break;
    }
    matched = true;
    matchCount += 1;
    if (match.index > lastIdx) {
      appendShrinePlainChunk(safeText.slice(lastIdx, match.index));
    }
    const matchEnd = match.index + match[0].length;
    const tail = safeText.slice(matchEnd);
    const afterMatch = tail.trimStart();
    const isCapLimit = afterMatch.startsWith('层上限') || afterMatch.startsWith('上限');
    const numSpan = createEl(
      'span',
      isCapLimit ? 'nc-shrine-num nc-num nc-shrine-num--cap' : 'nc-shrine-num nc-num',
      match[0],
    );
    const unitMatch = SHRINE_FOLLOWING_UNIT_RE.exec(tail);
    if (unitMatch !== null) {
      // R69-B9Q (16781 R153 #5): Keep numeric + short Chinese unit (e.g. "6 点") unbroken while preserving pure numeric `.nc-shrine-num` textContent
      const wrap = createEl('span', 'nc-nowrap');
      wrap.appendChild(numSpan);
      wrap.appendChild(createEl('span', undefined, unitMatch[0]));
      targetEl.appendChild(wrap);
      lastIdx = matchEnd + unitMatch[0].length;
      SHRINE_NUM_RE.lastIndex = lastIdx;
    } else {
      targetEl.appendChild(numSpan);
      lastIdx = matchEnd;
    }
  }
  if (!matched) {
    if (safeText.includes('引爆爆发')) {
      appendShrinePlainChunk(safeText);
      return;
    }
    if (appendOnly) {
      if (safeText.length > 0) {
        targetEl.appendChild(createEl('span', undefined, safeText));
      }
    } else {
      targetEl.textContent = safeText;
    }
    return;
  }
  if (lastIdx < safeText.length) {
    appendShrinePlainChunk(safeText.slice(lastIdx));
  }
}

function populateShrineEffectText(targetEl: HTMLElement, text: unknown): void {
  const safeText = typeof text === 'string' ? text : '';
  if (safeText.length > MAX_SHRINE_EFFECT_SCAN_LEN) {
    targetEl.textContent = safeText;
    return;
  }
  // R69-B9H + R69-B9K (16781 R147 #2 / 07-shrine Ugliest #1): Strict O(N) stack scan wraps every
  // balanced outermost `（...）` mechanical clause >=8 chars (mid-sentence, multiple, or trailing)
  // into `.nc-shrine-effect-note` while preserving 100% verbatim textContent & `.nc-shrine-num` tokens.
  const openStack: number[] = [];
  const intervals: Array<{ readonly start: number; readonly end: number }> = [];
  for (let i = 0; i < safeText.length; i += 1) {
    const ch = safeText.charCodeAt(i);
    if (ch === 0xff08 /* （ */) {
      openStack.push(i);
    } else if (ch === 0xff09 /* ） */ && openStack.length > 0) {
      const start = openStack.pop()!;
      const len = i - start + 1;
      if (start > 0 && len >= 8) {
        while (intervals.length > 0 && intervals[intervals.length - 1]!.start > start) {
          intervals.pop();
        }
        intervals.push({ start, end: i });
      }
    }
  }
  if (intervals.length === 0) {
    appendShrineHighlightedText(targetEl, safeText);
    return;
  }
  let cursor = 0;
  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i]!;
    if (iv.start > cursor) {
      appendShrineHighlightedText(targetEl, safeText.slice(cursor, iv.start), true);
    }
    const noteSpan = createEl('span', 'nc-shrine-effect-note');
    appendShrineHighlightedText(noteSpan, safeText.slice(iv.start, iv.end + 1));
    targetEl.appendChild(noteSpan);
    cursor = iv.end + 1;
  }
  if (cursor < safeText.length) {
    appendShrineHighlightedText(targetEl, safeText.slice(cursor), true);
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

function getWritableStyle(el: HTMLElement): CSSStyleDeclaration | null {
  try {
    const style = (el as { readonly style?: CSSStyleDeclaration | null }).style;
    return style !== null && style !== undefined && typeof style === 'object' ? style : null;
  } catch {
    return null;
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
  interface MutableShrinePreviewSnap {
    rawTag: unknown;
    safeTag: string;
    safeTagLabel: string;
    willActivateTier: 0 | 1 | 2;
    rawCurrentTier: unknown;
    rawNextTier: unknown;
    rawCurrentCount: unknown;
    safeCurrentCount: number;
    rawNextCount: unknown;
    safeNextCount: number;
    safeThreshold: number;
    safeChipLabel: string;
    safeBonusSummary: string;
    safeTeaserBonusSummary: string;
  }
  interface MutableShrineOptionSnap {
    optionIndex: number;
    safeId: string;
    safeName: string;
    safeCategory: RelicCategory;
    safeUpside: string;
    safeDownside: string;
    previewCount: number;
    previews: MutableShrinePreviewSnap[];
  }
  const scratchShrineOptions: MutableShrineOptionSnap[] = [];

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
      // Fall back to explicit ancestor walk when closest() throws on stub/Proxy nodes.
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
        // Ignore throwing getAttribute() on restricted stubs.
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

  const syncCompactClass = (compact: boolean): void => {
    if (compact === compactState) {
      return;
    }
    compactState = compact;
    setElementClassFlag(dialog, 'nc-shrine-modal--compact', compact);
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
    keyToOptionIndex.clear();
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Continue detaching remaining card listeners even if one stub throws.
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

  const callShrineCb = <K extends keyof ShrineOfferModalCallbacks>(
    key: K,
    ...args: Parameters<NonNullable<ShrineOfferModalCallbacks[K]>>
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

  const onSkipClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    skipBtn.blur?.();
    callShrineCb('onSkip');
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

  const isHandledModalKey = (code: string, key: string): boolean => {
    if (key === 'Tab' || code === 'Tab') {
      return true;
    }
    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      return keyToOptionIndex.has(1);
    }
    if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
      return keyToOptionIndex.has(2);
    }
    if (code === 'Digit3' || code === 'Numpad3' || key === '3') {
      return keyToOptionIndex.has(3);
    }
    return (
      code === 'Digit0' ||
      code === 'Numpad0' ||
      key === '0' ||
      code === 'KeyS' ||
      key === 's' ||
      key === 'S' ||
      code === 'Escape' ||
      key === 'Escape'
    );
  };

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
        callShrineCb('onUiSound', 'focus');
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
          callShrineCb('onPick', mappedOptionIndex);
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
        callShrineCb('onSkip');
      }
    }
  };

  skipBtn.addEventListener('click', onSkipClick);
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

  function isSafeShrineRecord(val: unknown): val is Record<string, unknown> {
    if (val == null || typeof val !== 'object') {
      return false;
    }
    try {
      return !Array.isArray(val);
    } catch {
      return false;
    }
  }

  function isSafeShrineArray(val: unknown): val is readonly unknown[] {
    if (val == null || typeof val !== 'object') {
      return false;
    }
    try {
      return Array.isArray(val);
    } catch {
      return false;
    }
  }

  function readShrinePropRevokeSafe<T>(obj: unknown, key: string, fallback: T): T {
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch (err) {
    // R69-B9E ([R159-7]): Fail closed when obj is a revoked Proxy; rethrow live throwing getters to preserve [R152-5] mid-snapshot rollback contract
    if (!isSafeShrineRecord(obj)) {
      return fallback;
    }
    throw err;
  }
}

function safeShrineHasIndex(arr: readonly unknown[], idx: number): boolean {
    try {
      return Object.prototype.hasOwnProperty.call(arr, idx);
    } catch {
      return false;
    }
  }

  function safeShrineProp<T>(obj: unknown, key: string, fallback: T): T {
    try {
      return (obj as Record<string, unknown>)[key] as T;
    } catch {
      return fallback;
    }
  }

  function update(offer: ShrineOfferView | null): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const safeOffer = isSafeShrineRecord(offer) ? offer : null;
    const maybeOptions = safeOffer !== null ? safeShrineProp<unknown>(safeOffer, 'options', null) : null;
    const rawOptions = isSafeShrineArray(maybeOptions) ? maybeOptions : null;
    const rawLimit = rawOptions !== null ? safeBoundedLength(rawOptions, 3) : 0;
    const validOptions: Array<{
      readonly optionIndex: number;
      readonly relic: NonNullable<ShrineOfferView['options'][number]>;
    }> = [];
    if (rawOptions !== null) {
      for (let i = 0; i < rawLimit; i += 1) {
        if (!safeShrineHasIndex(rawOptions, i)) {
          continue;
        }
        const opt = safeShrineProp<unknown>(rawOptions, String(i), null);
        if (isSafeShrineRecord(opt)) {
          validOptions.push({
            optionIndex: i,
            relic: opt as unknown as NonNullable<ShrineOfferView['options'][number]>,
          });
        }
      }
    }

    if (offer == null || validOptions.length === 0) {
      if (!wasOpen && lastRenderSignature === null && backdrop.hidden) {
        if (scratchShrineOptions.length > 0) {
          scratchShrineOptions.length = 0;
        }
        return;
      }
      let shouldRestore = false;
      try {
        const higherOpen = wasOpen && hasHigherOpenDialog(true);
        shouldRestore = wasOpen && !higherOpen ? canRestorePreviousFocusBeforeClose() : false;
      } catch {
        shouldRestore = false;
      } finally {
        scratchShrineOptions.length = 0;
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
        try {
          syncCompactClass(false);
        } catch {
          // Ignore throwing stub classList/className during teardown.
        }
        lastRenderSignature = null;
      }
      if (wasOpen) {
        restoreFocus(shouldRestore);
      }
      return;
    }

    const rawSource = safeShrineProp<unknown>(safeOffer, 'source', 'shrine') ?? 'shrine';
    const source: ShrineOfferSource =
      rawSource === 'elite' || rawSource === 'boss' ? rawSource : 'shrine';

    const validCount = validOptions.length;
    const rawShrineId = safeShrineProp<unknown>(safeOffer, 'shrineId', '');
    const safeShrineId = typeof rawShrineId === 'string' ? rawShrineId : '';
    let signature = `${safeShrineId}${SIG_FIELD}${source}${SIG_RECORD}${validCount}`;
    try {
      for (let idx = 0; idx < validCount; idx += 1) {
      const { optionIndex, relic: opt } = validOptions[idx]!;
      const rawSigId = readShrinePropRevokeSafe<unknown>(opt, 'id', '');
      const sigId = typeof rawSigId === 'string' ? rawSigId : '';
      const rawSigName = readShrinePropRevokeSafe<unknown>(opt, 'name', '');
      const sigName = typeof rawSigName === 'string' ? rawSigName : '';
      const rawSigCategory = readShrinePropRevokeSafe<unknown>(opt, 'category', '');
      const isKnownCategory =
        typeof rawSigCategory === 'string' &&
        Object.prototype.hasOwnProperty.call(RELIC_CATEGORY_LABELS, rawSigCategory);
      const safeCategory: RelicCategory = isKnownCategory
        ? (rawSigCategory as RelicCategory)
        : 'combat';
      const sigCategory = typeof rawSigCategory === 'string' ? rawSigCategory : '';
      const rawSigUpside = readShrinePropRevokeSafe<unknown>(opt, 'upside', '');
      const sigUpside = typeof rawSigUpside === 'string' ? rawSigUpside : '';
      const rawSigDownside = readShrinePropRevokeSafe<unknown>(opt, 'downside', '');
      const sigDownside = typeof rawSigDownside === 'string' ? rawSigDownside : '';
      signature += `${SIG_RECORD}${optionIndex}${SIG_FIELD}${sigId}${SIG_FIELD}${sigName}${SIG_FIELD}${sigCategory}${SIG_FIELD}${sigUpside}${SIG_FIELD}${sigDownside}`;

      let optSnap = scratchShrineOptions[idx];
      if (optSnap === undefined) {
        optSnap = {
          optionIndex,
          safeId: sigId,
          safeName: sigName,
          safeCategory,
          safeUpside: sigUpside,
          safeDownside: sigDownside,
          previewCount: 0,
          previews: [],
        };
        scratchShrineOptions[idx] = optSnap;
      } else {
        optSnap.optionIndex = optionIndex;
        optSnap.safeId = sigId;
        optSnap.safeName = sigName;
        optSnap.safeCategory = safeCategory;
        optSnap.safeUpside = sigUpside;
        optSnap.safeDownside = sigDownside;
      }

      const rawPreviews = safeShrineProp<unknown>(opt, 'synergyPreviews', null);
      const previewsArr = isSafeShrineArray(rawPreviews) ? rawPreviews : null;
      const previewLimit =
        previewsArr !== null ? safeBoundedLength(previewsArr, MAX_SHRINE_SYNERGY_PREVIEWS) : 0;
      signature += `${SIG_FIELD}${previewLimit}`;
      let pCount = 0;
      if (previewsArr !== null) {
        for (let j = 0; j < previewLimit; j += 1) {
          if (!safeShrineHasIndex(previewsArr, j)) {
            continue;
          }
          const rawPreview = safeShrineProp<unknown>(previewsArr, String(j), null);
          if (!isSafeShrineRecord(rawPreview)) {
            continue;
          }
          const preview = rawPreview as unknown as NonNullable<
            NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number]
          >;
          const rawSigTag = safeShrineProp<unknown>(preview, 'tag', '');
          const sigTag = typeof rawSigTag === 'string' ? rawSigTag : '';
          const rawSigTagLabel = safeShrineProp<unknown>(preview, 'tagLabel', '');
          const sigTagLabel = typeof rawSigTagLabel === 'string' ? rawSigTagLabel : '';
          const trimmedTagLabel = boundedShrineTrim(sigTagLabel, 128);
          const rawSigWillAct = safeShrineProp<unknown>(preview, 'willActivateTier', 0);
          const sigWillAct =
            typeof rawSigWillAct === 'number' && Number.isFinite(rawSigWillAct)
              ? rawSigWillAct
              : 0;
          const activateTier: 0 | 1 | 2 = rawSigWillAct === 2 ? 2 : rawSigWillAct === 1 ? 1 : 0;
          const rawSigCurTier = safeShrineProp<unknown>(preview, 'currentTier', undefined);
          const sigCurTier =
            typeof rawSigCurTier === 'number' && Number.isFinite(rawSigCurTier)
              ? String(rawSigCurTier)
              : 'u';
          const rawSigNextTier = safeShrineProp<unknown>(preview, 'nextTier', undefined);
          const sigNextTier =
            typeof rawSigNextTier === 'number' && Number.isFinite(rawSigNextTier)
              ? String(rawSigNextTier)
              : 'u';
          const rawSigCurCnt = safeShrineProp<unknown>(preview, 'currentCount', 0);
          const sigCurCnt =
            typeof rawSigCurCnt === 'number' && Number.isFinite(rawSigCurCnt)
              ? rawSigCurCnt
              : 0;
          const safeCurCnt =
            typeof rawSigCurCnt === 'number' && Number.isFinite(rawSigCurCnt)
              ? Math.max(0, Math.floor(rawSigCurCnt))
              : 0;
          const rawSigNextCnt = safeShrineProp<unknown>(preview, 'nextCount', 0);
          const sigNextCnt =
            typeof rawSigNextCnt === 'number' && Number.isFinite(rawSigNextCnt)
              ? rawSigNextCnt
              : 0;
          const safeNextCnt =
            typeof rawSigNextCnt === 'number' && Number.isFinite(rawSigNextCnt)
              ? Math.max(0, Math.floor(rawSigNextCnt))
              : 0;
          const rawSigThresh = safeShrineProp<unknown>(preview, 'threshold', 0);
          const sigThresh =
            typeof rawSigThresh === 'number' && Number.isFinite(rawSigThresh)
              ? rawSigThresh
              : 0;
          const safeThresh =
            typeof rawSigThresh === 'number' && Number.isFinite(rawSigThresh)
              ? Math.max(0, Math.floor(rawSigThresh))
              : 0;
          const rawSigChip = safeShrineProp<unknown>(preview, 'chipLabel', '');
          const sigChip = boundedShrineTrim(rawSigChip, 128);
          const rawSigBonus = safeShrineProp<unknown>(preview, 'bonusSummary', '');
          const sigBonus = boundedShrineTrim(rawSigBonus, 256);
          const rawSigTeaser = safeShrineProp<unknown>(preview, 'teaserBonusSummary', '');
          const sigTeaser = boundedShrineTrim(rawSigTeaser, 256);
          signature += `${SIG_FIELD}${sigTag}:${trimmedTagLabel}:${sigWillAct}:${sigCurTier}:${sigNextTier}:${sigCurCnt}:${sigNextCnt}:${sigThresh}:${sigChip}:${sigBonus}:${sigTeaser}`;

          let pSnap = optSnap.previews[pCount];
          if (pSnap === undefined) {
            pSnap = {
              rawTag: rawSigTag,
              safeTag: sigTag,
              safeTagLabel: trimmedTagLabel,
              willActivateTier: activateTier,
              rawCurrentTier: rawSigCurTier,
              rawNextTier: rawSigNextTier,
              rawCurrentCount: rawSigCurCnt,
              safeCurrentCount: safeCurCnt,
              rawNextCount: rawSigNextCnt,
              safeNextCount: safeNextCnt,
              safeThreshold: safeThresh,
              safeChipLabel: sigChip,
              safeBonusSummary: sigBonus,
              safeTeaserBonusSummary: sigTeaser,
            };
            optSnap.previews[pCount] = pSnap;
          } else {
            pSnap.rawTag = rawSigTag;
            pSnap.safeTag = sigTag;
            pSnap.safeTagLabel = trimmedTagLabel;
            pSnap.willActivateTier = activateTier;
            pSnap.rawCurrentTier = rawSigCurTier;
            pSnap.rawNextTier = rawSigNextTier;
            pSnap.rawCurrentCount = rawSigCurCnt;
            pSnap.safeCurrentCount = safeCurCnt;
            pSnap.rawNextCount = rawSigNextCnt;
            pSnap.safeNextCount = safeNextCnt;
            pSnap.safeThreshold = safeThresh;
            pSnap.safeChipLabel = sigChip;
            pSnap.safeBonusSummary = sigBonus;
            pSnap.safeTeaserBonusSummary = sigTeaser;
          }
          pCount += 1;
        }
      }
      optSnap.previewCount = pCount;
      if (optSnap.previews.length > pCount) {
        optSnap.previews.length = pCount;
      }
      }
      if (scratchShrineOptions.length > validCount) {
        scratchShrineOptions.length = validCount;
      }
    } catch (err) {
      scratchShrineOptions.length = 0;
      throw err;
    }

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
      syncCompactClass(validCount <= 2);
      previouslyFocused = nextPreviouslyFocused;
      openState = true;
      return;
    }

    const activeBeforeRender = getActiveElementSafe();
    const prevFocusedCardIdx = currentCardButtons.indexOf(
      activeBeforeRender as HTMLButtonElement,
    );
    const hadFocusOnSkip = activeBeforeRender === skipBtn;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);
    const higherOpenOnRefresh =
      wasOpen && !hadFocusOnSkip && !activeOwnedByExternal && hasHigherOpenDialog(true);

    const nextCardButtons: HTMLButtonElement[] = [];
    const nextListenerCleanups: (() => void)[] = [];
    const nextKeyEntries: Array<readonly [number, number]> = [];
    let clearedPreviousListeners = false;

    try {
      for (let idx = 0; idx < validCount; idx += 1) {
        const optSnap = scratchShrineOptions[idx]!;
        const {
          optionIndex,
          safeId,
          safeName,
          safeCategory,
          safeUpside,
          safeDownside,
          previewCount,
          previews: snapPreviews,
        } = optSnap;
        const keyNum = optionIndex + 1;
        const categoryLabel = RELIC_CATEGORY_LABELS[safeCategory];

        const card = createEl('button', `nc-shrine-card nc-shrine-card--${safeCategory}`);
        card.type = 'button';
        setDatasetValue(card, 'optionIndex', String(optionIndex));
        setDatasetValue(card, 'relicId', safeId);
        nextCardButtons.push(card);
        nextKeyEntries.push([keyNum, optionIndex]);

        const cardHead = createEl('div', 'nc-shrine-card-head');
        cardHead.appendChild(createEl('span', 'nc-shrine-key nc-num', `[${keyNum}]`));
        cardHead.appendChild(
          createEl('span', `nc-shrine-cat nc-shrine-cat--${safeCategory}`, categoryLabel),
        );
        card.appendChild(cardHead);

        card.appendChild(createEl('div', 'nc-shrine-name', safeName));

        const activatingAriaSummaries: string[] = [];
        const teaserAriaSummaries: string[] = [];
        if (previewCount > 0) {
          const MAX_VISIBLE_SYNERGY_CHIPS = 3;
          const MAX_VISIBLE_INLINE_TEASERS = 2;
          const synergyRow = createEl('div', 'nc-shrine-synergy-row');
          const visibleCount = Math.min(previewCount, MAX_VISIBLE_SYNERGY_CHIPS);
          interface VisiblePreviewMeta {
            readonly safeTag: string;
            readonly safeTagLabel: string;
            readonly activateTier: 0 | 1 | 2;
            readonly isActivating: boolean;
            readonly bonusText: string;
            readonly teaserText: string;
          }
          const visibleMetas: VisiblePreviewMeta[] = [];
          let primaryActivatingIdx = -1;
          let primaryActivatingTier = 0;

          for (let j = 0; j < visibleCount; j += 1) {
            const pSnap = snapPreviews[j]!;
            const activateTier = pSnap.willActivateTier;
            const isActivating = activateTier === 1 || activateTier === 2;
            const modifierClass =
              activateTier === 2
                ? ' nc-shrine-synergy-chip--max'
                : activateTier === 1
                  ? ' nc-shrine-synergy-chip--activate'
                  : '';
            const rawCurrentCount = pSnap.rawCurrentCount;
            const safeCurrentCount = pSnap.safeCurrentCount;
            const rawNextCount = pSnap.rawNextCount;
            const safeNextCount = pSnap.safeNextCount;
            const safeThreshold = pSnap.safeThreshold;
            const rawCurrentTier = pSnap.rawCurrentTier;
            const rawNextTier = pSnap.rawNextTier;
            let remainingSuffix = '';
            if (safeThreshold > 0) {
              const rem = Math.max(0, safeThreshold - safeNextCount);
              if (rem > 0) {
                const isTargetingTier2 =
                  rawNextTier === 2 ||
                  rawCurrentTier === 1 ||
                  rawNextTier === 1 ||
                  (rawCurrentTier === undefined &&
                    rawNextTier === undefined &&
                    (safeThreshold >= 4 || (safeThreshold >= 3 && safeNextCount >= 2)));
                const tierWord = isTargetingTier2 ? '极鸣' : '共鸣';
                remainingSuffix = `（差${rem}${tierWord}）`;
              } else {
                const isTier1OnlyCap =
                  rawNextTier === 1 ||
                  (rawNextTier === undefined &&
                    rawCurrentTier === 1 &&
                    safeThreshold === 2);
                remainingSuffix =
                  rawNextTier === 0 ? '' : isTier1OnlyCap ? '（已共鸣）' : '（已极鸣）';
              }
            }
            const rawTag = pSnap.rawTag;
            const safeTag = pSnap.safeTag;
            const safeTagLabel = pSnap.safeTagLabel;
            const labelPrefix = safeTagLabel.length > 0 ? `${safeTagLabel} ` : '';
            const fallbackLabel =
              activateTier === 2
                ? `${labelPrefix}${safeCurrentCount}→${safeNextCount} · 升格极鸣`
                : activateTier === 1
                  ? `${labelPrefix}${safeCurrentCount}→${safeNextCount} · 激活共鸣`
                  : `${labelPrefix}${safeCurrentCount}→${safeNextCount}${remainingSuffix}`;
            const chipText =
              pSnap.safeChipLabel.length > 0 ? pSnap.safeChipLabel : fallbackLabel;
            const chip = createEl(
              'span',
              `nc-shrine-synergy-chip${modifierClass} nc-num`,
              chipText,
            );
            setDatasetValue(chip, 'synergyTag', safeTag);
            if (isActivating) {
              setDatasetValue(chip, 'activateTier', String(activateTier));
            }
            const bonusText = pSnap.safeBonusSummary;
            const isZeroToOneTeaserEligible =
              !isActivating &&
              (rawNextTier === 0 || rawNextTier === undefined) &&
              rawCurrentCount === 0 &&
              rawNextCount === 1;
            const explicitTeaser = isZeroToOneTeaserEligible
              ? pSnap.safeTeaserBonusSummary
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
              bonusText.length === 0 &&
              isRelicSynergyTag(rawTag)
                ? getRelicSynergyTier1BonusSummary(rawTag)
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
              const tierRank = activateTier === 2 ? 2 : 1;
              if (tierRank > primaryActivatingTier) {
                primaryActivatingTier = tierRank;
                primaryActivatingIdx = j;
              }
            } else if (teaserText.length > 0) {
              teaserAriaSummaries.push(`${chipText}（2件：${teaserText}）`);
            }

            visibleMetas.push({
              safeTag,
              safeTagLabel,
              activateTier,
              isActivating,
              bonusText,
              teaserText,
            });
          }

          if (previewCount > MAX_VISIBLE_SYNERGY_CHIPS) {
            const collapsedCount = previewCount - MAX_VISIBLE_SYNERGY_CHIPS;
            const collapsedDetails: string[] = [];
            for (let j = MAX_VISIBLE_SYNERGY_CHIPS; j < previewCount; j += 1) {
              const p = snapPreviews[j]!;
              let pBonus = p.safeBonusSummary;
              if (pBonus.length === 0 && p.safeTeaserBonusSummary.length > 0) {
                pBonus = `2件：${p.safeTeaserBonusSummary}`;
              }
              const pPrefix = p.safeTagLabel.length > 0 ? `${p.safeTagLabel} ` : '';
              const pLabel =
                p.safeChipLabel.length > 0
                  ? p.safeChipLabel
                  : `${pPrefix}${p.safeCurrentCount}→${p.safeNextCount}`;
              collapsedDetails.push(pBonus.length > 0 ? `${pLabel}：${pBonus}` : pLabel);
              if ((p.willActivateTier === 1 || p.willActivateTier === 2) && pBonus.length > 0) {
                activatingAriaSummaries.push(`${pLabel}（${pBonus}）`);
              }
            }
            const moreChip = createEl(
              'span',
              'nc-shrine-synergy-chip nc-shrine-synergy-chip--more nc-num',
              `+${collapsedCount} 共鸣词条`,
            );
            moreChip.title = collapsedDetails.join('；');
            synergyRow.appendChild(moreChip);
          }
          // Cap inline bonus clutter so multi-tag cards never push `▲ 增益` vertically below siblings:
          // render at most the single highest-priority activating inline bonus (Tier-2 > Tier-1),
          // keeping full details in every chip's tooltip & card aria-label.
          if (primaryActivatingIdx >= 0) {
            const { safeTag, activateTier, bonusText } = visibleMetas[primaryActivatingIdx]!;
            const isTier2 = activateTier === 2;
            const bonusEl = createEl(
              'span',
              isTier2
                ? 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--max nc-num'
                : 'nc-shrine-synergy-bonus nc-shrine-synergy-bonus--activate nc-num',
              isTier2 ? `✦ 极鸣：${bonusText}` : `▸ 共鸣：${bonusText}`,
            );
            setDatasetValue(bonusEl, 'synergyTag', safeTag);
            setDatasetValue(bonusEl, 'activateTier', String(activateTier));
            const bonusStyle = getWritableStyle(bonusEl);
            if (bonusStyle !== null) {
              bonusStyle.fontSize = 'var(--nc-fs-xs)';
              bonusStyle.lineHeight = '1.3';
              bonusStyle.fontWeight = '600';
              bonusStyle.color = isTier2 ? 'var(--nc-amber-bright)' : 'var(--nc-jade-bright)';
              bonusStyle.borderLeftColor = isTier2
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
              const { safeTag, safeTagLabel: cleanTagLabel, teaserText } = teaserMetas[j]!;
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
              setDatasetValue(teaserEl, 'synergyTag', safeTag);
              setDatasetValue(teaserEl, 'teaserTier', '1');
              const fullTeaserTitle = needsTagPrefix
                ? `${cleanTagLabel} 2件：${teaserText}`
                : `2件：${teaserText}`;
              teaserEl.title = fullTeaserTitle;
              const teaserStyle = isMultiTeaser ? getWritableStyle(teaserEl) : null;
              if (teaserStyle !== null) {
                teaserStyle.minWidth = '0';
                teaserStyle.whiteSpace = 'nowrap';
                teaserStyle.overflow = 'hidden';
                teaserStyle.textOverflow = 'ellipsis';
              }
              if (needsTagPrefix) {
                const teaserItem = createEl('span', 'nc-shrine-synergy-teaser-item');
                setDatasetValue(teaserItem, 'synergyTag', safeTag);
                teaserItem.title = fullTeaserTitle;
                const teaserItemStyle = getWritableStyle(teaserItem);
                if (teaserItemStyle !== null) {
                  teaserItemStyle.display = 'inline-flex';
                  teaserItemStyle.alignItems = 'baseline';
                  teaserItemStyle.flexWrap = 'nowrap';
                  teaserItemStyle.gap = '4px';
                  teaserItemStyle.maxWidth = '100%';
                  teaserItemStyle.minWidth = '0';
                }
                const teaserTagEl = createEl(
                  'span',
                  'nc-shrine-synergy-teaser-tag',
                  cleanTagLabel,
                );
                const teaserTagStyle = getWritableStyle(teaserTagEl);
                if (teaserTagStyle !== null) {
                  teaserTagStyle.flex = '0 0 auto';
                  teaserTagStyle.fontSize = 'var(--nc-fs-xs)';
                  teaserTagStyle.fontWeight = '700';
                  teaserTagStyle.lineHeight = '1.3';
                  teaserTagStyle.color = 'var(--nc-text-primary)';
                  teaserTagStyle.whiteSpace = 'nowrap';
                }
                teaserItem.appendChild(teaserTagEl);
                teaserItem.appendChild(teaserEl);
                synergyRow.appendChild(teaserItem);
              } else {
                synergyRow.appendChild(teaserEl);
              }
            }
          }

          if (previewCount > 0) {
            card.appendChild(synergyRow);
          }
        }

        const cardAriaParts = [
          `[${optionIndex + 1}] ${safeName}`,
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
        card.setAttribute('aria-label', cardAriaParts.join('，'));

        const effectsBox = createEl('div', 'nc-shrine-effects');

        const upsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--upside');
        upsideBox.appendChild(
          createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--upside', '▲ 增益'),
        );
        const upsideTextEl = createEl('p', 'nc-shrine-effect-text');
        populateShrineEffectText(upsideTextEl, safeUpside);
        upsideBox.appendChild(upsideTextEl);
        effectsBox.appendChild(upsideBox);

        const downsideBox = createEl('div', 'nc-shrine-effect nc-shrine-effect--downside');
        downsideBox.appendChild(
          createEl('span', 'nc-shrine-effect-tag nc-shrine-effect-tag--downside', '▼ 代价'),
        );
        const downsideTextEl = createEl('p', 'nc-shrine-effect-text');
        populateShrineEffectText(downsideTextEl, safeDownside);
        downsideBox.appendChild(downsideTextEl);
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
          callShrineCb('onPick', optionIndex);
        };
        card.addEventListener('click', handlePick);
        nextListenerCleanups.push(() => {
          card.removeEventListener?.('click', handlePick);
        });
      }

      const headerCopy = OFFER_HEADER_COPY[source];
      badge.textContent = headerCopy.badge;
      titleEl.textContent = headerCopy.title;
      subtitleEl.textContent = headerCopy.subtitle;
      setDatasetValue(dialog, 'offerSource', source);
      setDatasetValue(cardsRow, 'count', String(validCount));

      clearedPreviousListeners = true;
      clearCardListeners();
      replaceElementChildren(cardsRow, nextCardButtons);
      cardListenerCleanups = nextListenerCleanups;
      currentCardButtons = nextCardButtons;
      for (const [k, v] of nextKeyEntries) {
        keyToOptionIndex.set(k, v);
      }
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      syncCompactClass(validCount <= 2);
      previouslyFocused = nextPreviouslyFocused;
      openState = true;
      lastRenderSignature = signature;
    } catch (err) {
      for (const cleanup of nextListenerCleanups) {
        try {
          cleanup();
        } catch {
          // Continue detaching uncommitted card listeners on rollback.
        }
      }
      if (!wasOpen || clearedPreviousListeners) {
        clearCardListeners();
        scratchShrineOptions.length = 0;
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
        try {
          syncCompactClass(false);
        } catch {
          // Ignore throwing classList/className on rollback.
        }
      }
      throw err;
    }

    if (!wasOpen) {
      if (!higherOpenOnEnter) {
        focusElementSafely(currentCardButtons[0] ?? skipBtn);
      }
    } else if (!hadFocusOnSkip && !activeOwnedByExternal && !higherOpenOnRefresh) {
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
      scratchShrineOptions.length = 0;
      try {
        syncCompactClass(false);
      } catch {
        // Ignore throwing stub classList/className during teardown.
      }
      clearCardListeners();
      try {
        skipBtn.removeEventListener?.('click', onSkipClick);
      } catch {
        // Ignore throwing stub removeEventListener so window & backdrop teardown still run.
      }
      if (attachedWindow !== null) {
        const winToDetach = attachedWindow;
        attachedWindow = null;
        try {
          if (typeof winToDetach.removeEventListener === 'function') {
            winToDetach.removeEventListener('keydown', onWindowKeyDown, true);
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

  return { update, isOpen, destroy };
}
