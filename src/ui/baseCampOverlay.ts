/**
 * Accessible Nocturnal Ink-Ash Base Camp Overlay (夜谱 · 归灯据点) for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `BaseCampView` snapshots; zero game logic, zero RNG, zero sim mutation.
 * - Maintains purely visual roster filter state (availability tab & clan filter) and
 *   post-run harvest reveal / `"叮"` golden lacquer highlight animation state.
 * - Renders live hi-DPI procedural Canvas2D creatures (`drawCreature`) and 1-bit-legible
 *   clan/element emblems (`drawClanEmblem`, `drawElementEmblem`), explicitly releasing all
 *   backing stores on re-render, hide, and `destroy()`.
 */

import { drawCreature } from '../render/creatures';
import { drawClanEmblem, drawElementEmblem } from '../render/emblems';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type {
  BaseCampLastRunView,
  BaseCampStarterOptionView,
  BaseCampUnlockNoticeView,
  BaseCampView,
} from './baseCampView';
import type { NewlyBoundBeastView } from './viewModel';

// R69-B9L ([R166-R2-1]) + R69-B9R ([R172-3]): Module-scoped finite-quantifier O(N) range matcher with span cap
const NO_WRAP_RANGE_RE = /(?<![0-9+-])[+-]?\d{1,6}%?[–—-][+-]?\d{1,6}%?/g;
const MAX_BASECAMP_TRIM_SCAN = 1024;
const MAX_BASECAMP_RANGE_SCAN_LEN = 1024;
const MAX_BASECAMP_RANGE_SPANS = 16;

function isBaseCampWsCode(code: number): boolean {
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

function boundedBaseCampTrim(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_BASECAMP_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isBaseCampWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isBaseCampWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

export interface BaseCampOverlayHandlers {
  readonly onToggleStarter?: (speciesId: string) => void;
  readonly onSwapStarter?: (removeSpeciesId: string, addSpeciesId: string) => void;
  readonly onPromoteLead?: (speciesId: string) => void;
  readonly onResetDefaultSquad?: () => void;
  readonly onSelectStartingRelic?: (relicId: string | null) => void;
  readonly onSelectDifficulty?: (difficultyId: string) => void;
  readonly onStartRun?: (selectedStarterIds: readonly string[]) => void;
  readonly onOpenCodex?: () => void;
  readonly onOpenChronicle?: () => void;
  readonly onCardReveal?: (index: number, speciesId: string) => void;
  readonly onUnlockHighlight?: (unlockCount: number) => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface BaseCampUpdateOptions {
  readonly isPreview?: boolean;
  readonly reducedMotion?: boolean;
}

export interface BaseCampOverlayController {
  update(view: BaseCampView | null, options?: BaseCampUpdateOptions): void;
  isOpen(): boolean;
  destroy(): void;
}

type AvailabilityFilter = 'all' | 'unlocked' | 'locked';
type ClanFilter = 'all' | ClanId;
type DifficultyMasteryItem = NonNullable<BaseCampView['chronicle']>['difficulties'][number];

const HARVEST_CARD_STAGGER_MS = 260;
const HARVEST_LEGACY_STAGGER_MAX_CARDS = 6;
const MAX_HARVEST_FLIP_BUDGET_MS = 1600;
const MAX_HARVEST_SCHEDULE_CARDS = 1024;
const MAX_HARVEST_RENDER_CARDS = 48;
const MAX_HARVEST_UNLOCK_PILLS = 24;
const HARVEST_PORTRAIT_BATCH_SIZE = 12;
const MAX_HARVEST_TIMER_BUCKETS = 32;
const UNLOCK_DING_POST_FLIP_MS = 220;
const UNLOCK_DETAIL_MAX_CHARS = 18;
const UNLOCK_DETAIL_MAX_CHARS_PAIR = 25;
const UNLOCK_DETAIL_MAX_CHARS_SINGLE = 32;

export interface BaseCampHarvestSchedule {
  readonly cardDelaysMs: readonly number[];
  readonly totalFlipMs: number;
  readonly unlockDingDelayMs: number;
}

/**
 * Pure deterministic reveal cadence for post-run Base Camp harvest cards & unlock ding.
 *
 * - `cardCount <= 0`: empty delays, `totalFlipMs = 0`, `unlockDingDelayMs = 220`.
 * - `1 <= cardCount <= 6`: preserves exact 260ms legacy stagger (`<= 1560ms` flip, `<= 1780ms` ding).
 * - `cardCount > 6`: compresses up to `MAX_HARVEST_SCHEDULE_CARDS` (1024) flips proportionally into
 *   `MAX_HARVEST_FLIP_BUDGET_MS` (1600ms) so large or adversarial harvests never OOM and always
 *   finish cards + unlock ding within 1820ms.
 */
export function computeBaseCampHarvestSchedule(cardCount: number): BaseCampHarvestSchedule {
  const safeCount =
    Number.isFinite(cardCount) && cardCount > 0
      ? Math.min(MAX_HARVEST_SCHEDULE_CARDS, Math.floor(cardCount))
      : 0;
  if (safeCount <= 0) {
    return {
      cardDelaysMs: [],
      totalFlipMs: 0,
      unlockDingDelayMs: UNLOCK_DING_POST_FLIP_MS,
    };
  }
  if (safeCount <= HARVEST_LEGACY_STAGGER_MAX_CARDS) {
    const cardDelaysMs: number[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      cardDelaysMs.push((i + 1) * HARVEST_CARD_STAGGER_MS);
    }
    const totalFlipMs = safeCount * HARVEST_CARD_STAGGER_MS;
    return {
      cardDelaysMs,
      totalFlipMs,
      unlockDingDelayMs: totalFlipMs + UNLOCK_DING_POST_FLIP_MS,
    };
  }
  const cardDelaysMs: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    cardDelaysMs.push(Math.max(1, Math.round(((i + 1) * MAX_HARVEST_FLIP_BUDGET_MS) / safeCount)));
  }
  return {
    cardDelaysMs,
    totalFlipMs: MAX_HARVEST_FLIP_BUDGET_MS,
    unlockDingDelayMs: MAX_HARVEST_FLIP_BUDGET_MS + UNLOCK_DING_POST_FLIP_MS,
  };
}

/**
 * Resolves the canonical ordered list of visible squad starter IDs for a `BaseCampView`:
 * deduplicated, filtered to unlocked species present in live `starters`, and capped to `maxPartySize`.
 */
export function resolveVisibleSelectedStarterIds(
  view: unknown,
  starters?: readonly BaseCampStarterOptionView[],
): string[] {
  if (!isSafeRecord(view)) {
    return [];
  }
  const liveStarters: readonly unknown[] =
    starters === undefined ? safeStarters(view) : isSafeArray(starters) ? starters : [];
  const liveLimit = safeBoundedLength(liveStarters, MAX_BASECAMP_STARTERS);
  if (liveLimit === 0) {
    return [];
  }
  const liveIds = new Set<string>();
  for (let i = 0; i < liveLimit; i += 1) {
    if (!safeHasOwnIndex(liveStarters, i)) {
      continue;
    }
    let s: unknown;
    try {
      s = liveStarters[i];
    } catch {
      continue;
    }
    if (isSafeRecord(s)) {
      const sState = safeProp(s, 'state');
      const sId = safeProp(s, 'speciesId');
      if (sState !== 'locked' && typeof sId === 'string' && sId.length > 0) {
        liveIds.add(sId);
      }
    }
  }
  if (liveIds.size === 0) {
    return [];
  }
  const maxParty = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'maxPartySize') as number,
    1,
    3,
  );
  const rawSelectedIds = safeSelectedStarterIds(view);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawSelectedIds.length; i += 1) {
    const id = rawSelectedIds[i]!;
    if (liveIds.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= maxParty) {
        break;
      }
    }
  }
  return out;
}

function resolveBaseCampOnboardingGuideWithData(
  view: BaseCampView,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
): string | null {
  const runsAttempted = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'runsAttempted') as number,
    0,
  );
  if (runsAttempted > 2) {
    return null;
  }
  const visibleSelectedSet = new Set(visibleSelectedIds);
  const hasJustUnlockedStarter = starters.some(
    (s) => s.unlockedJustNow === true && s.state !== 'locked' && !visibleSelectedSet.has(s.speciesId),
  );
  if (hasJustUnlockedStarter) {
    return '✦ 新首发已解锁：点击右侧带「✦ 新解锁」标记的夜兽即可换入左侧 [1][2][3] 出征阵容，点「设为主战」定为开场主战。';
  }
  if (runsAttempted >= 1) {
    const returnLead = runsAttempted === 1 ? '初归灯台' : '再归灯台';
    const mossIdx = visibleSelectedIds.indexOf('corrode_moss');
    const pactGuide =
      mossIdx === 0
        ? '下局由 [1] 苔蚀兽直接叠虚弱再按 [P] 结契'
        : mossIdx > 0
          ? `下局切 [${mossIdx + 1}] 苔蚀兽叠虚弱再按 [P] 结契`
          : '下局先叠虚弱再按 [P] 结契';
    const codexBoundCount = safeInt(
      safeProp(view as unknown as Record<string, unknown>, 'codexBoundCount') as number,
      0,
    );
    const safeLastRun = normalizeLastRun(safeProp(view as unknown as Record<string, unknown>, 'lastRun'));
    const rawLastRunBeasts =
      safeLastRun !== null
        ? safeProp(safeLastRun as unknown as Record<string, unknown>, 'newlyBoundBeasts')
        : undefined;
    const hasZeroNewlyBound =
      safeLastRun !== null &&
      isSafeArray(rawLastRunBeasts) &&
      safeHarvestBeasts(safeLastRun, rawLastRunBeasts).length === 0;
    if (hasZeroNewlyBound) {
      if (codexBoundCount > 0) {
        return `${returnLead}：兽谱收录与共鸣已永久保留。右侧可查各夜兽解锁条件——${pactGuide}，即可持续壮大编队！`;
      }
      return `${returnLead}：本局尚未结契新夜兽。右侧可查各夜兽解锁条件——${pactGuide}，即可点亮兽谱共鸣并壮大编队！`;
    }
    if (codexBoundCount > 0) {
      return '兽谱共鸣已永久生效（下局全员受益）！右侧可查看新夜兽解锁进度或点击换阵，整备就绪后按 [Enter] 再潜第 1 层。';
    }
    return `${returnLead}：当前兽谱尚未收录夜兽。右侧可查各夜兽解锁条件——${pactGuide}，即可开启兽谱共鸣并壮大编队！`;
  }
  return '出征前可调整 [1][2][3] 首发阵容（[1] 号位为开场主战）；整备完毕按 [Enter] 提灯进入第 1 层。';
}

/**
 * Resolves compact first-return / early-run Base Camp contextual guidance copy (M3-2).
 * Returns `null` for veterans (`runsAttempted > 2`) or malformed inputs so experienced players see zero extra chrome.
 */
export function resolveBaseCampOnboardingGuide(view: BaseCampView): string | null {
  if (!isRecord(view)) {
    return null;
  }
  const starters = safeStarters(view);
  const visibleSelectedIds = resolveVisibleSelectedStarterIds(view, starters);
  return resolveBaseCampOnboardingGuideWithData(view, starters, visibleSelectedIds);
}

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';
const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function isFocusableLike(value: unknown): value is FocusableLike {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    typeof (value as FocusableLike).focus === 'function'
  );
}

function isDocumentRootElement(value: unknown): boolean {
  if (typeof document === 'undefined' || document === null || value === null || value === undefined) {
    return false;
  }
  try {
    return (
      (document.body != null && value === document.body) ||
      (document.documentElement != null && value === document.documentElement)
    );
  } catch {
    return false;
  }
}

function getActiveElementSafe(): unknown {
  if (typeof document === 'undefined' || document === null) {
    return null;
  }
  try {
    return document.activeElement ?? null;
  } catch {
    return null;
  }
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
      // Minimal headless stubs or cross-realm targets may not inherit DOM Node; fall back to parentNode traversal.
    }
  }
  let cur: unknown =
    (target as { readonly parentNode?: unknown; readonly parentElement?: unknown }).parentNode ??
    (target as { readonly parentElement?: unknown }).parentElement ??
    null;
  let depth = 0;
  while (cur !== null && cur !== undefined && depth < 64) {
    if (cur === root) {
      return true;
    }
    const curNode = cur as { readonly parentNode?: unknown; readonly parentElement?: unknown };
    cur = curNode.parentNode ?? curNode.parentElement ?? null;
    depth += 1;
  }
  return false;
}

function focusElementSafely(target: FocusableLike | null | undefined): boolean {
  if (target === null || target === undefined || typeof target.focus !== 'function') {
    return false;
  }
  if (target.isConnected === false) {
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

const SQUAD_PORTRAIT_CSS_SIZE = 44;
const ROSTER_PORTRAIT_CSS_SIZE = 48;
const HARVEST_PORTRAIT_CSS_SIZE = 36;
const MINI_EMBLEM_CSS_SIZE = 14;

const CLAN_FILTER_OPTIONS: readonly { readonly value: ClanFilter; readonly label: string }[] = [
  { value: 'all', label: '全部族系' },
  { value: 'corrode', label: '蚀渊' },
  { value: 'seal', label: '刻印' },
  { value: 'echo', label: '幽鸣' },
  { value: 'ember', label: '残薪' },
];

const AVAILABILITY_FILTER_VALUES: readonly AvailabilityFilter[] = ['all', 'unlocked', 'locked'];

const SLOT_ROLE_LABELS: readonly string[] = [
  '[1] 主战领队',
  '[2] 后排替补',
  '[3] 后排替补',
];

const CARD_SLOT_BADGES: Readonly<Record<1 | 2 | 3, string>> = {
  1: '[1] 主战',
  2: '[2] 后排',
  3: '[3] 后排',
};

let nextBaseCampTitleId = 1;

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

function setDatasetValue(
  el: HTMLElement,
  datasetKey: string,
  attrName: string,
  value: string,
): void {
  if (el.dataset) {
    el.dataset[datasetKey] = value;
  } else {
    el.setAttribute?.(attrName, value);
  }
}

function deleteDatasetValue(
  el: HTMLElement,
  datasetKey: string,
  attrName: string,
): void {
  if (el.dataset) {
    delete el.dataset[datasetKey];
  } else {
    el.removeAttribute?.(attrName);
  }
}

function readDatasetValue(
  el: HTMLElement,
  datasetKey: string,
  attrName: string,
): string | undefined {
  if (el.dataset && typeof el.dataset[datasetKey] === 'string') {
    return el.dataset[datasetKey];
  }
  const attr = typeof el.getAttribute === 'function' ? el.getAttribute(attrName) : null;
  return typeof attr === 'string' ? attr : undefined;
}

function hasClass(el: HTMLElement, token: string): boolean {
  if (!token) return false;
  if (el.classList && typeof el.classList.contains === 'function') {
    return el.classList.contains(token);
  }
  return typeof el.className === 'string' && el.className.split(/\s+/).includes(token);
}

function addClass(el: HTMLElement, token: string): void {
  if (!token) return;
  if (el.classList && typeof el.classList.add === 'function') {
    if (typeof el.classList.contains === 'function' && el.classList.contains(token)) {
      return;
    }
    el.classList.add(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter(Boolean);
  if (!tokens.includes(token)) {
    tokens.push(token);
    el.className = tokens.join(' ');
  }
}

function removeClass(el: HTMLElement, token: string): void {
  if (!token) return;
  if (el.classList && typeof el.classList.remove === 'function') {
    if (typeof el.classList.contains === 'function' && !el.classList.contains(token)) {
      return;
    }
    el.classList.remove(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter(Boolean);
  if (tokens.includes(token)) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function toggleClass(el: HTMLElement, token: string, force: boolean): void {
  if (force) {
    addClass(el, token);
  } else {
    removeClass(el, token);
  }
}

function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  const list = (el as { readonly children?: ArrayLike<Element> | null }).children;
  if (list == null || typeof list.length !== 'number') {
    return;
  }
  while (list.length > 0) {
    const prevLen = list.length;
    const child = list[prevLen - 1];
    if (!child) break;
    if (typeof child.remove === 'function') {
      child.remove();
    }
    if (list.length >= prevLen && typeof el.removeChild === 'function') {
      el.removeChild(child);
    }
    if (list.length >= prevLen) {
      break;
    }
  }
}

function detachNode(node: Element): void {
  if (typeof node.remove === 'function') {
    node.remove();
  } else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
    node.parentNode.removeChild(node);
  }
}

function moveNodeToParent(parent: HTMLElement, child: HTMLElement): void {
  if (child.parentNode !== null && child.parentNode !== parent) {
    detachNode(child);
  } else if (child.parentNode === parent) {
    detachNode(child);
  }
  parent.appendChild(child);
}

function reconcileChildren(parent: HTMLElement, desired: readonly HTMLElement[]): void {
  const current = parent.children;
  if (current.length === desired.length) {
    let exactMatch = true;
    for (let i = 0; i < desired.length; i += 1) {
      if (current[i] !== desired[i]) {
        exactMatch = false;
        break;
      }
    }
    if (exactMatch) {
      return;
    }
  }

  const desiredSet = new Set<Element>(desired);
  for (let i = parent.children.length - 1; i >= 0; i -= 1) {
    const child = parent.children[i];
    if (child && !desiredSet.has(child)) {
      detachNode(child);
    }
  }

  let prefixLen = 0;
  while (
    prefixLen < desired.length &&
    prefixLen < parent.children.length &&
    parent.children[prefixLen] === desired[prefixLen]
  ) {
    prefixLen += 1;
  }
  if (prefixLen === desired.length && parent.children.length === desired.length) {
    return;
  }

  for (let i = prefixLen; i < desired.length; i += 1) {
    const node = desired[i]!;
    if (node.parentNode === parent) {
      detachNode(node);
    }
    parent.appendChild(node);
  }
}

const MAX_BASECAMP_STARTERS = 512;
const MAX_BASECAMP_SELECTED_STARTERS = 64;
const MAX_BASECAMP_HARVEST_BEASTS = 2048;
const MAX_BASECAMP_UNLOCK_NOTICES = 2048;
const MAX_BASECAMP_RELIC_OPTIONS = 256;
const MAX_BASECAMP_DIFFICULTY_OPTIONS = 64;
const MAX_BASECAMP_MASTERY_ITEMS = 64;

function isSafeArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return isSafeRecord(value);
}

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

function safeHasOwnIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return false;
  }
}

function safeProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function safeString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function safeInt(value: unknown, min = 0, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function clampPct(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function formatBonusPct(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return '0';
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace(/\.0$/, '');
}

function normalizeLastRun(lastRun: unknown): BaseCampLastRunView | null {
  return isRecord(lastRun) ? (lastRun as unknown as BaseCampLastRunView) : null;
}

function readBaseCampHandler<K extends keyof BaseCampOverlayHandlers>(
  handlers: BaseCampOverlayHandlers | null | undefined,
  key: K,
): BaseCampOverlayHandlers[K] | undefined {
  try {
    const fn = handlers?.[key];
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    return undefined;
  }
}

function callBaseCampHandler<K extends keyof BaseCampOverlayHandlers>(
  handlers: BaseCampOverlayHandlers | null | undefined,
  key: K,
  ...args: Parameters<NonNullable<BaseCampOverlayHandlers[K]>>
): void {
  const fn = readBaseCampHandler(handlers, key);
  if (fn !== undefined) {
    Reflect.apply(fn, handlers, args);
  }
}

function stripTrailingUnlockPunct(text: string): string {
  // R69-B9M ([R167-5]): Strict O(N) backward trim replacing O(N^2) /[\s，,；;、：:。]+$/u
  let end = text.length;
  while (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (
      code <= 0x20 ||
      code === 0x2c /* , */ ||
      code === 0x3a /* : */ ||
      code === 0x3b /* ; */ ||
      code === 0xa0 /* nbsp */ ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000 /* ideographic space */ ||
      code === 0x3001 /* 、 */ ||
      code === 0x3002 /* 。 */ ||
      code === 0xfeff ||
      code === 0xff0c /* ， */ ||
      code === 0xff1a /* ： */ ||
      code === 0xff1b /* ； */
    ) {
      end -= 1;
    } else {
      break;
    }
  }
  return end === text.length ? text : text.slice(0, end);
}

function safeStarters(view: unknown): BaseCampStarterOptionView[] {
  if (!isSafeRecord(view)) {
    return [];
  }
  const raw = safeProp(view, 'starters');
  if (!isSafeArray(raw)) {
    return [];
  }
  const limit = safeBoundedLength(raw, MAX_BASECAMP_STARTERS);
  const out: BaseCampStarterOptionView[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasOwnIndex(raw, i)) {
      continue;
    }
    let s: unknown;
    try {
      s = raw[i];
    } catch {
      continue;
    }
    if (isSafeRecord(s)) {
      const sId = safeProp(s, 'speciesId');
      if (typeof sId === 'string' && sId.length > 0) {
        const rawClan = safeProp(s, 'clan');
        const rawEl = safeProp(s, 'element');
        const rawRarity = safeProp(s, 'rarity');
        const rawState = safeProp(s, 'state');
        const rawSlot = safeProp(s, 'selectedSlotNumber');
        const rawProg = safeProp(s, 'unlockProgressLabel');
        out.push({
          speciesId: sId,
          name: safeString(safeProp(s, 'name'), sId),
          clan: resolveSafeClanId(rawClan) ?? 'corrode',
          element: resolveSafeElementId(rawEl) ?? 'wood',
          // R69-B9O ([R169-1]): Preserve full Rarity union ('common' | 'uncommon' | 'rare' | 'boss') so Boss starters retain isBoss=true
          rarity: (rawRarity === 'common' ||
          rawRarity === 'uncommon' ||
          rawRarity === 'rare' ||
          rawRarity === 'boss'
            ? rawRarity
            : 'common') as BaseCampStarterOptionView['rarity'],
          roleLabel: safeString(safeProp(s, 'roleLabel')),
          habitatLabel: safeString(safeProp(s, 'habitatLabel')),
          minFloor: safeInt(safeProp(s, 'minFloor') as number, 1, 1),
          maxHp: safeInt(safeProp(s, 'maxHp') as number, 0, 0),
          atk: safeInt(safeProp(s, 'atk') as number, 0, 0),
          def: safeInt(safeProp(s, 'def') as number, 0, 0),
          spd: safeInt(safeProp(s, 'spd') as number, 0, 0),
          state:
            rawState === 'selected' || rawState === 'unlocked' || rawState === 'locked'
              ? rawState
              : 'locked',
          selectedSlotNumber:
            rawSlot === 1 || rawSlot === 2 || rawSlot === 3 ? rawSlot : null,
          unlockConditionLabel: safeString(safeProp(s, 'unlockConditionLabel')),
          unlockProgressLabel: typeof rawProg === 'string' ? rawProg : null,
          unlockedJustNow: safeProp(s, 'unlockedJustNow') === true,
          discovered: safeProp(s, 'discovered') === true,
        });
      }
    }
  }
  return out;
}

function safeSelectedStarterIds(view: unknown): string[] {
  if (!isSafeRecord(view)) {
    return [];
  }
  const raw = safeProp(view, 'selectedStarterIds');
  if (!isSafeArray(raw)) {
    return [];
  }
  const limit = safeBoundedLength(raw, MAX_BASECAMP_SELECTED_STARTERS);
  const out: string[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasOwnIndex(raw, i)) {
      continue;
    }
    let id: unknown;
    try {
      id = raw[i];
    } catch {
      continue;
    }
    if (typeof id === 'string' && id.length > 0) {
      out.push(id);
    }
  }
  return out;
}

function safeHarvestBeasts(
  lastRun: BaseCampLastRunView,
  preReadRaw?: unknown,
): NewlyBoundBeastView[] {
  if (!isSafeRecord(lastRun)) {
    return [];
  }
  const raw = preReadRaw !== undefined ? preReadRaw : safeProp(lastRun, 'newlyBoundBeasts');
  if (!isSafeArray(raw)) {
    return [];
  }
  const limit = safeBoundedLength(raw, MAX_BASECAMP_HARVEST_BEASTS);
  const out: NewlyBoundBeastView[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasOwnIndex(raw, i)) {
      continue;
    }
    let b: unknown;
    try {
      b = raw[i];
    } catch {
      continue;
    }
    if (isSafeRecord(b)) {
      const bId = safeProp(b, 'speciesId');
      if (typeof bId === 'string' && bId.length > 0) {
        out.push(b as unknown as NewlyBoundBeastView);
      }
    }
  }
  return out;
}

function safeUnlockNotices(lastRun: BaseCampLastRunView): BaseCampUnlockNoticeView[] {
  if (!isSafeRecord(lastRun)) {
    return [];
  }
  const raw = safeProp(lastRun, 'unlockNotices');
  if (!isSafeArray(raw)) {
    return [];
  }
  const limit = safeBoundedLength(raw, MAX_BASECAMP_UNLOCK_NOTICES);
  const out: BaseCampUnlockNoticeView[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasOwnIndex(raw, i)) {
      continue;
    }
    let n: unknown;
    try {
      n = raw[i];
    } catch {
      continue;
    }
    if (isSafeRecord(n)) {
      const nId = safeProp(n, 'id');
      const nTitle = safeProp(n, 'title');
      if (typeof nId === 'string' && typeof nTitle === 'string') {
        out.push(n as unknown as BaseCampUnlockNoticeView);
      }
    }
  }
  return out;
}

function formatDifficultyMasteryHint(item: DifficultyMasteryItem | undefined): string | null {
  if (!isSafeRecord(item)) {
    return null;
  }
  const runs = safeInt(safeProp(item, 'runs'), 0);
  if (runs <= 0) {
    return null;
  }
  if (safeProp(item, 'cleared') || safeInt(safeProp(item, 'victories'), 0) > 0) {
    const rawWinRateBp = safeProp(item, 'winRateBp');
    const winRatePct = clampPct(
      Math.floor(
        (typeof rawWinRateBp === 'number' && Number.isFinite(rawWinRateBp) ? rawWinRateBp : 0) /
          100,
      ),
    );
    const bestStreak = safeInt(safeProp(item, 'bestStreak'), 0);
    const rawFastest = safeProp(item, 'fastestVictoryTurns');
    if (typeof rawFastest === 'number' && Number.isFinite(rawFastest) && rawFastest >= 0) {
      return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak} · 最快 ${safeInt(rawFastest, 0)} 回合`;
    }
    return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak}`;
  }
  const bestFloor = safeInt(safeProp(item, 'bestFloor'), 1);
  return `已尝试 ${runs} 局 · 最高第 ${bestFloor} 层`;
}

function getHiDpiRatio(): number {
  let raw = 1;
  try {
    raw = typeof window !== 'undefined' && window !== null ? window.devicePixelRatio : 1;
  } catch {
    raw = 1;
  }
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssSize: number,
): CanvasRenderingContext2D | null {
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  canvas.width = target;
  canvas.height = target;
  if (canvas.style) {
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
  }

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) {
    return null;
  }
  if (typeof ctx.setTransform === 'function') {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, cssSize, cssSize);
  }
  return ctx;
}

function releaseCanvases(canvases: HTMLCanvasElement[]): void {
  for (const canvas of canvases) {
    try {
      canvas.width = 0;
    } catch {
      // Isolate throwing canvas width setters during teardown.
    }
    try {
      canvas.height = 0;
    } catch {
      // Isolate throwing canvas height setters during teardown.
    }
  }
  canvases.length = 0;
}

function drawStarterPortrait(
  canvas: HTMLCanvasElement,
  starter: BaseCampStarterOptionView,
  cssSize: number,
  locked: boolean,
): void {
  const ctx = prepareCanvas(canvas, cssSize);
  if (!ctx) {
    return;
  }
  const isUndiscovered = locked && !starter.discovered;
  const spec = {
    speciesId: starter.speciesId,
    clan: starter.clan,
    element: starter.element,
    isBoss: starter.rarity === 'boss',
    undiscovered: isUndiscovered,
    facing: 'right' as const,
  };
  if (locked && !isUndiscovered) {
    ctx.save();
    try {
      ctx.globalAlpha = 0.88;
      drawCreature(ctx, spec, cssSize / 2, cssSize / 2, cssSize, 0);
    } finally {
      ctx.restore();
    }
    return;
  }
  drawCreature(ctx, spec, cssSize / 2, cssSize / 2, cssSize, 0);
}

function drawHarvestBeastPortrait(
  canvas: HTMLCanvasElement,
  beast: NewlyBoundBeastView,
  cssSize: number,
  isBoss = false,
): void {
  const ctx = prepareCanvas(canvas, cssSize);
  if (!ctx) {
    return;
  }
  drawCreature(
    ctx,
    {
      speciesId: beast.speciesId,
      clan: beast.clan,
      element: beast.element,
      isBoss,
      facing: 'right',
    },
    cssSize / 2,
    cssSize / 2,
    cssSize,
    0,
  );
}

const UNKNOWN_CLAN_META = { name: '未知族系', short: '未', motif: '' } as const;

function resolveSafeClanId(clan: unknown): ClanId | null {
  return typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, clan)
    ? (clan as ClanId)
    : null;
}

function resolveSafeElementId(element: unknown): ElementId | null {
  return typeof element === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element)
    ? (element as ElementId)
    : null;
}

function getSafeClanMeta(clan: unknown): {
  readonly name: string;
  readonly short: string;
  readonly motif: string;
} {
  const safe = resolveSafeClanId(clan);
  return safe !== null ? CLAN_LABELS[safe] : UNKNOWN_CLAN_META;
}

function getSafeElementLabel(element: unknown): string {
  const safe = resolveSafeElementId(element);
  return safe !== null ? ELEMENT_LABELS[safe] : '未知';
}

function drawMiniClan(canvas: HTMLCanvasElement, clan: ClanId): void {
  const ctx = prepareCanvas(canvas, MINI_EMBLEM_CSS_SIZE);
  const safeClan = resolveSafeClanId(clan);
  if (!ctx || safeClan === null) {
    return;
  }
  drawClanEmblem(
    ctx,
    safeClan,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE,
  );
}

function drawMiniElement(canvas: HTMLCanvasElement, element: ElementId): void {
  const ctx = prepareCanvas(canvas, MINI_EMBLEM_CSS_SIZE);
  const safeElement = resolveSafeElementId(element);
  if (!ctx || safeElement === null) {
    return;
  }
  drawElementEmblem(
    ctx,
    safeElement,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE / 2,
    MINI_EMBLEM_CSS_SIZE,
  );
}

function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean };
  if (el.isContentEditable === true) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isButtonOrLinkElement(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const tag = typeof (target as { readonly tagName?: string }).tagName === 'string'
    ? (target as { readonly tagName: string }).tagName.toUpperCase()
    : '';
  return tag === 'BUTTON' || tag === 'A';
}

const UNLOCK_NOTICE_PREFIX_RE = /^[◎✦❖◈]/;

function formatOverlayUnlockTitle(
  kind: 'starter' | 'resonance' | 'milestone',
  rawTitle: string,
): string {
  const trimmed = boundedBaseCampTrim(rawTitle, 256);
  if (kind === 'resonance' && !UNLOCK_NOTICE_PREFIX_RE.test(trimmed)) {
    if (trimmed.length === 0) {
      return '◎ 共鸣';
    }
    return trimmed.startsWith('共鸣·') ? `◎ ${trimmed}` : `◎ 共鸣·${trimmed}`;
  }
  return rawTitle;
}

/**
 * Formats a concise harvest unlock pill subtitle while preserving the actual
 * post-colon payload (beast / relic / difficulty effect) and appending `…`
 * whenever text is truncated. Full untruncated detail stays in `pill.title`.
 */
export function formatConciseUnlockDetail(
  rawDetail: unknown,
  maxChars = UNLOCK_DETAIL_MAX_CHARS,
): string {
  if (typeof rawDetail !== 'string') {
    return '';
  }
  const safeMax = Number.isFinite(maxChars)
    ? Math.max(1, Math.floor(maxChars))
    : UNLOCK_DETAIL_MAX_CHARS;
  const trimmed = boundedBaseCampTrim(rawDetail, Math.max(512, safeMax + 64));
  if (trimmed.length <= safeMax) {
    return trimmed;
  }
  let source = trimmed;
  const colonIdx = trimmed.search(/[：:]/);
  if (colonIdx >= 0) {
    const prefix = trimmed.slice(0, colonIdx);
    if (!/[，,；;。、/｜|]/.test(prefix)) {
      const afterColon = trimmed.slice(colonIdx + 1).trim();
      if (afterColon.length >= 4) {
        source = afterColon;
      }
    }
  }
  if (source.length <= safeMax) {
    return source;
  }
  if (safeMax === 1) {
    return '…';
  }
  const limit = Math.max(1, safeMax - 1);
  const minStop = Math.max(4, Math.ceil(limit * 0.65));
  let bestStop = -1;
  let parenDepth = 0;
  for (let i = 0; i <= limit && i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '（' || ch === '(') {
      parenDepth += 1;
    } else if ((ch === '）' || ch === ')') && parenDepth > 0) {
      parenDepth -= 1;
    } else if (
      i >= minStop &&
      parenDepth === 0 &&
      (ch === '，' || ch === '；' || ch === '。' || ch === '、' || ch === ',' || ch === ';')
    ) {
      bestStop = i;
    }
  }
  const rawHead = bestStop >= minStop ? source.slice(0, bestStop) : source.slice(0, limit);
  const cleanedHead = stripTrailingUnlockPunct(rawHead);
  const finalHead = cleanedHead.length > 0 ? cleanedHead : rawHead.trimEnd();
  return `${finalHead}…`;
}

function resolveHarvestBeastIsBoss(
  beast: NewlyBoundBeastView,
  bossSpeciesIds?: ReadonlySet<string>,
): boolean {
  const rec = beast as unknown as Record<string, unknown>;
  if (safeProp(rec, 'isBoss') === true || safeProp(rec, 'rarity') === 'boss') {
    return true;
  }
  return bossSpeciesIds !== undefined && bossSpeciesIds.has(beast.speciesId);
}

function computeHarvestBaseSignature(
  lastRun: BaseCampLastRunView | null | undefined,
  bossSpeciesIds?: ReadonlySet<string>,
): string | null {
  const safeLastRun = normalizeLastRun(lastRun);
  if (safeLastRun === null) {
    return null;
  }
  const beasts = safeHarvestBeasts(safeLastRun);
  const shownCount = Math.min(beasts.length, MAX_HARVEST_RENDER_CARDS);
  const notices = safeUnlockNotices(safeLastRun);
  const shownNoticesCount = Math.min(notices.length, MAX_HARVEST_UNLOCK_PILLS);
  const rawBonusPctAfter = safeProp(
    safeLastRun as unknown as Record<string, unknown>,
    'bonusPctAfter',
  );
  const bonusPctAfter =
    typeof rawBonusPctAfter === 'number' && Number.isFinite(rawBonusPctAfter)
      ? rawBonusPctAfter
      : 0;
  const deltaLabel = safeString(
    safeProp(safeLastRun as unknown as Record<string, unknown>, 'bonusDeltaLabel'),
  );
  let out =
    `${safeString(safeLastRun.outcome, 'defeat')}${SIG_FIELD}${safeInt(safeLastRun.floorReached, 1)}${SIG_FIELD}${safeInt(safeLastRun.maxFloor, 1)}` +
    `${SIG_FIELD}${safeInt(safeLastRun.battlesWon, 0)}${SIG_FIELD}${safeInt(safeLastRun.relicsCollected, 0)}` +
    `${SIG_FIELD}${safeInt(safeLastRun.codexBoundBefore, 0)}${SIG_FIELD}${safeInt(safeLastRun.codexBoundAfter, 0)}` +
    `${SIG_FIELD}${safeInt(safeLastRun.codexTotal, 1)}${SIG_FIELD}${bonusPctAfter}` +
    `${SIG_FIELD}${deltaLabel}${SIG_GROUP}${beasts.length}`;
  for (let i = 0; i < shownCount; i += 1) {
    const b = beasts[i]!;
    const isBossFlag = resolveHarvestBeastIsBoss(b, bossSpeciesIds) ? '1' : '0';
    out += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${safeString(b.name, b.speciesId)}${SIG_FIELD}${safeString(b.clan)}${SIG_FIELD}${safeString(b.element)}${SIG_FIELD}${isBossFlag}`;
  }
  out += `${SIG_GROUP}${notices.length}`;
  for (let i = 0; i < shownNoticesCount; i += 1) {
    const n = notices[i]!;
    out += `${SIG_RECORD}${n.id}${SIG_FIELD}${safeString(n.kind)}${SIG_FIELD}${n.title}${SIG_FIELD}${safeString(n.detail)}${SIG_FIELD}${safeString(n.speciesId)}`;
  }
  return out;
}

function computeHarvestSignature(
  lastRun: BaseCampLastRunView | null | undefined,
  dpr: number,
  bossSpeciesIds?: ReadonlySet<string>,
): string | null {
  const base = computeHarvestBaseSignature(lastRun, bossSpeciesIds);
  return base === null ? null : `${base}${SIG_FIELD}${dpr}`;
}

function computeSquadSignature(
  view: BaseCampView,
  isPreview: boolean,
  dpr: number,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
): string {
  const starterMap = new Map<string, BaseCampStarterOptionView>();
  for (let i = 0; i < starters.length; i += 1) {
    const s = starters[i]!;
    starterMap.set(s.speciesId, s);
  }
  const safeMaxPartySig = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'maxPartySize') as number,
    1,
    3,
  );
  let out = `${dpr}${SIG_FIELD}${safeMaxPartySig}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${visibleSelectedIds.length}`;
  for (let i = 0; i < visibleSelectedIds.length; i += 1) {
    const id = visibleSelectedIds[i]!;
    const s = starterMap.get(id);
    if (s) {
      out +=
        `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${safeString(s.name, s.speciesId)}${SIG_FIELD}${safeString(s.clan)}${SIG_FIELD}${safeString(s.element)}` +
        `${SIG_FIELD}${safeInt(s.maxHp, 0)}${SIG_FIELD}${safeInt(s.atk, 0)}${SIG_FIELD}${safeInt(s.def, 0)}${SIG_FIELD}${safeInt(s.spd, 0)}${SIG_FIELD}${safeString(s.rarity)}`;
    } else {
      out += `${SIG_RECORD}${id}`;
    }
  }
  return out;
}

function computeRosterSignature(
  view: BaseCampView,
  availability: AvailabilityFilter,
  clan: ClanFilter,
  isPreview: boolean,
  dpr: number,
  starters: readonly BaseCampStarterOptionView[],
  visibleSelectedIds: readonly string[],
  preUnlockedCount?: number,
  preLockedCount?: number,
): string {
  const unlockedVal =
    preUnlockedCount !== undefined
      ? preUnlockedCount
      : safeInt(safeProp(view as unknown as Record<string, unknown>, 'unlockedCount') as number, 0);
  const lockedVal =
    preLockedCount !== undefined
      ? preLockedCount
      : safeInt(safeProp(view as unknown as Record<string, unknown>, 'lockedCount') as number, 0);
  const safeRosterMaxParty = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'maxPartySize') as number,
    1,
    3,
  );
  let out =
    `${dpr}${SIG_FIELD}${availability}${SIG_FIELD}${clan}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${safeRosterMaxParty}` +
    `${SIG_FIELD}${unlockedVal}${SIG_FIELD}${lockedVal}` +
    `${SIG_GROUP}${visibleSelectedIds.length}`;
  for (let i = 0; i < visibleSelectedIds.length; i += 1) {
    out += `${SIG_FIELD}${visibleSelectedIds[i]!}`;
  }
  out += `${SIG_GROUP}${starters.length}`;
  for (let i = 0; i < starters.length; i += 1) {
    const s = starters[i]!;
    // R69-B9P ([R170-3]): Include maxHp/atk/def/spd/roleLabel/habitatLabel so right-column roster stays synced with left-column squad on live updates.
    out +=
      `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${safeString(s.name, s.speciesId)}${SIG_FIELD}${safeString(s.clan)}` +
      `${SIG_FIELD}${safeString(s.element)}${SIG_FIELD}${safeString(s.rarity)}${SIG_FIELD}${safeString(s.state)}` +
      `${SIG_FIELD}${safeInt(s.maxHp, 0)}${SIG_FIELD}${safeInt(s.atk, 0)}${SIG_FIELD}${safeInt(s.def, 0)}${SIG_FIELD}${safeInt(s.spd, 0)}` +
      `${SIG_FIELD}${safeString(s.roleLabel)}${SIG_FIELD}${safeString(s.habitatLabel)}` +
      `${SIG_FIELD}${s.selectedSlotNumber ?? ''}${SIG_FIELD}${s.unlockedJustNow ? '1' : '0'}` +
      `${SIG_FIELD}${s.discovered ? '1' : '0'}${SIG_FIELD}${safeString(s.unlockConditionLabel)}` +
      `${SIG_FIELD}${safeString(s.unlockProgressLabel)}`;
  }
  return out;
}

interface HarvestCardHandle {
  readonly cardEl: HTMLDivElement;
  readonly tagEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  readonly beast: NewlyBoundBeastView;
  readonly isBoss: boolean;
  readonly speciesId: string;
  revealed: boolean;
}

interface SquadCanvasCacheEntry {
  readonly canvas: HTMLCanvasElement;
  readonly dpr: number;
}

interface LockedRosterCardEntry {
  readonly kind: 'locked';
  readonly speciesId: string;
  readonly el: HTMLDivElement;
  readonly habitatEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  dpr: number;
  portraitKey: string;
  readonly nameEl: HTMLElement;
  readonly metaEl: HTMLSpanElement;
  readonly lockBox: HTMLDivElement;
  readonly lockTextEl: HTMLSpanElement;
  lockProgressEl: HTMLSpanElement | null;
}

interface InteractiveRosterCardEntry {
  readonly kind: 'interactive';
  readonly speciesId: string;
  readonly el: HTMLButtonElement;
  readonly badgeEl: HTMLSpanElement;
  readonly habitatEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  dpr: number;
  portraitKey: string;
  readonly nameEl: HTMLElement;
  readonly metaEl: HTMLSpanElement;
  readonly statsEl: HTMLSpanElement;
  readonly actionHintEl: HTMLDivElement;
  readonly dispose: () => void;
}

type CachedRosterCardEntry = LockedRosterCardEntry | InteractiveRosterCardEntry;

/**
 * Mounts the accessible Base Camp (归灯据点) overlay into `container` (initially hidden).
 */
export function mountBaseCampOverlay(
  container: HTMLElement,
  handlers?: BaseCampOverlayHandlers,
): BaseCampOverlayController {
  let destroyed = false;
  let openState = false;
  let currentView: BaseCampView | null = null;
  let currentIsPreview = false;
  let previouslyFocused: FocusableLike | null = null;
  let availabilityFilter: AvailabilityFilter = 'all';
  let clanFilter: ClanFilter = 'all';

  let lastHeaderSignature: string | null = null;
  let lastHarvestSignature: string | null = null;
  let lastHarvestBaseSignature: string | null = null;
  let lastSquadSignature: string | null = null;
  let lastLoadoutSignature: string | null = null;
  let lastRosterSignature: string | null = null;
  let lastSyncedFilterKey = `${availabilityFilter}${SIG_FIELD}${clanFilter}`;

  const harvestCanvases: HTMLCanvasElement[] = [];
  const squadPortraitCache = new Map<string, SquadCanvasCacheEntry>();
  const squadEmblemCache = new Map<string, SquadCanvasCacheEntry>();
  const rosterCardCache = new Map<string, CachedRosterCardEntry>();
  let emptyRosterEl: HTMLDivElement | null = null;

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  let harvestPortraitRafId: number | null = null;
  let harvestPortraitQueue: HarvestCardHandle[] = [];
  let harvestPortraitQueueCursor = 0;
  let harvestCards: HarvestCardHandle[] = [];
  let unlockPills: HTMLDivElement[] = [];
  let unlockTotalCount = 0;
  let unlockHighlighted = false;
  let lastHarvestSkipPending = false;
  let firstGuideDismissed = false;

  const dynamicCleanupFns: Array<() => void> = [];
  const squadCleanupFns: Array<() => void> = [];
  const loadoutCleanupFns: Array<() => void> = [];

  function runCleanup(list: Array<() => void>): void {
    for (const fn of list) {
      fn();
    }
    list.length = 0;
  }

  function disposeCachedCanvas(canvas: HTMLCanvasElement): void {
    detachNode(canvas);
    canvas.width = 0;
    canvas.height = 0;
  }

  function clearSquadCaches(): void {
    for (const entry of squadPortraitCache.values()) {
      disposeCachedCanvas(entry.canvas);
    }
    squadPortraitCache.clear();
    for (const entry of squadEmblemCache.values()) {
      disposeCachedCanvas(entry.canvas);
    }
    squadEmblemCache.clear();
  }

  function disposeRosterCardEntry(entry: CachedRosterCardEntry): void {
    if (entry.kind === 'interactive') {
      entry.dispose();
    }
    detachNode(entry.el);
    entry.portraitCanvas.width = 0;
    entry.portraitCanvas.height = 0;
  }

  function clearRosterCardCache(): void {
    for (const entry of rosterCardCache.values()) {
      disposeRosterCardEntry(entry);
    }
    rosterCardCache.clear();
    emptyRosterEl = null;
  }

  function getSquadPortraitCacheKey(member: BaseCampStarterOptionView, dpr: number): string {
    return `${SQUAD_PORTRAIT_CSS_SIZE}:${member.speciesId}:${member.clan}:${member.element}:${member.rarity}:unlocked:${dpr}`;
  }

  function getCachedSquadPortrait(
    member: BaseCampStarterOptionView,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const cacheKey = getSquadPortraitCacheKey(member, dpr);
    activeKeys.add(cacheKey);
    const existing = squadPortraitCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadPortraitCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-slot-portrait');
    drawStarterPortrait(canvas, member, SQUAD_PORTRAIT_CSS_SIZE, false);
    squadPortraitCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function getCachedSquadClanEmblem(
    clan: ClanId,
    occurrenceIndex: number,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const cacheKey = `clan:${clan}:${occurrenceIndex}:${dpr}`;
    activeKeys.add(cacheKey);
    const existing = squadEmblemCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadEmblemCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-mini-emblem');
    drawMiniClan(canvas, clan);
    squadEmblemCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function getCachedSquadElementEmblem(
    element: ElementId,
    occurrenceIndex: number,
    dpr: number,
    activeKeys: Set<string>,
  ): HTMLCanvasElement {
    const cacheKey = `el:${element}:${occurrenceIndex}:${dpr}`;
    activeKeys.add(cacheKey);
    const existing = squadEmblemCache.get(cacheKey);
    if (existing && existing.dpr === dpr) {
      return existing.canvas;
    }
    if (existing) {
      disposeCachedCanvas(existing.canvas);
      squadEmblemCache.delete(cacheKey);
    }
    const canvas = createEl('canvas', 'nc-canvas-icon nc-basecamp-mini-emblem');
    drawMiniElement(canvas, element);
    squadEmblemCache.set(cacheKey, { canvas, dpr });
    return canvas;
  }

  function cancelHarvestPortraitRaf(): void {
    if (harvestPortraitRafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(harvestPortraitRafId);
        } else if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(harvestPortraitRafId);
        }
      } catch {
        // Ignore throwing cancelAnimationFrame stub.
      }
      harvestPortraitRafId = null;
    }
    harvestPortraitQueue = [];
    harvestPortraitQueueCursor = 0;
  }

  function hasRafSupport(): boolean {
    return (
      (typeof window !== 'undefined' &&
        window !== null &&
        typeof window.requestAnimationFrame === 'function') ||
      typeof requestAnimationFrame === 'function'
    );
  }

  function scheduleNextHarvestPortraitBatch(): void {
    if (destroyed || !openState) {
      cancelHarvestPortraitRaf();
      return;
    }
    if (harvestPortraitQueueCursor >= harvestPortraitQueue.length) {
      harvestPortraitQueue = [];
      harvestPortraitQueueCursor = 0;
      return;
    }
    const useWindowRaf =
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function';
    const useGlobalRaf = !useWindowRaf && typeof requestAnimationFrame === 'function';
    if (!useWindowRaf && !useGlobalRaf) {
      while (harvestPortraitQueueCursor < harvestPortraitQueue.length) {
        const handle = harvestPortraitQueue[harvestPortraitQueueCursor]!;
        harvestPortraitQueueCursor += 1;
        drawHarvestBeastPortrait(
          handle.portraitCanvas,
          handle.beast,
          HARVEST_PORTRAIT_CSS_SIZE,
          handle.isBoss,
        );
      }
      harvestPortraitQueue = [];
      harvestPortraitQueueCursor = 0;
      return;
    }
    let completedSync = false;
    const flushBatch = (): void => {
      completedSync = true;
      harvestPortraitRafId = null;
      if (destroyed || !openState) {
        harvestPortraitQueue = [];
        harvestPortraitQueueCursor = 0;
        return;
      }
      const batchEnd = Math.min(
        harvestPortraitQueue.length,
        harvestPortraitQueueCursor + HARVEST_PORTRAIT_BATCH_SIZE,
      );
      while (harvestPortraitQueueCursor < batchEnd) {
        const handle = harvestPortraitQueue[harvestPortraitQueueCursor]!;
        harvestPortraitQueueCursor += 1;
        drawHarvestBeastPortrait(
          handle.portraitCanvas,
          handle.beast,
          HARVEST_PORTRAIT_CSS_SIZE,
          handle.isBoss,
        );
      }
      if (harvestPortraitQueueCursor < harvestPortraitQueue.length) {
        scheduleNextHarvestPortraitBatch();
      } else {
        harvestPortraitQueue = [];
        harvestPortraitQueueCursor = 0;
      }
    };
    const id = useWindowRaf
      ? window.requestAnimationFrame(flushBatch)
      : requestAnimationFrame(flushBatch);
    if (!completedSync) {
      harvestPortraitRafId = id;
    }
  }

  function startHarvestPortraitBatches(handles: readonly HarvestCardHandle[]): void {
    cancelHarvestPortraitRaf();
    if (handles.length === 0) {
      return;
    }
    const canDefer = hasRafSupport();
    const frame0Limit = canDefer
      ? Math.min(handles.length, HARVEST_PORTRAIT_BATCH_SIZE)
      : handles.length;
    for (let i = 0; i < frame0Limit; i += 1) {
      const handle = handles[i]!;
      drawHarvestBeastPortrait(
        handle.portraitCanvas,
        handle.beast,
        HARVEST_PORTRAIT_CSS_SIZE,
        handle.isBoss,
      );
    }
    if (frame0Limit < handles.length) {
      harvestPortraitQueue = handles.slice();
      harvestPortraitQueueCursor = frame0Limit;
      scheduleNextHarvestPortraitBatch();
    }
  }

  function clearHarvestTimers(): void {
    const timerIds = Array.from(pendingTimers);
    pendingTimers.clear();
    for (const timerId of timerIds) {
      try {
        if (typeof clearTimeout === 'function') {
          clearTimeout(timerId);
        }
      } catch {
        // Isolate throwing clearTimeout stub so remaining timers, rAFs, and canvases still release.
      }
    }
  }

  function scheduleHarvestTimer(delayMs: number, callback: () => void): void {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (destroyed || !openState) {
        return;
      }
      callback();
    }, delayMs);
    pendingTimers.add(id);
  }

  // =========================================================================
  // Static Skeleton DOM
  // =========================================================================
  const backdrop = createEl('div', 'nc-basecamp-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-basecamp-title-${nextBaseCampTitleId++}`;
  const shell = createEl('section', 'nc-basecamp-shell nc-panel-frame');
  shell.setAttribute('role', 'dialog');
  shell.setAttribute('aria-modal', 'true');
  shell.setAttribute('aria-labelledby', titleId);
  shell.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-basecamp-header');
  const titleGroup = createEl('div', 'nc-basecamp-title-group');
  const titleEl = createEl('h2', 'nc-basecamp-title', '夜谱 · 归灯据点');
  titleEl.id = titleId;
  const careerPillEl = createEl('span', 'nc-basecamp-career-pill nc-num', '已潜 0 局 · 通关 0 局 · 最高第 0 层');
  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(careerPillEl);

  const headerRight = createEl('div', 'nc-basecamp-header-right');
  const resonanceWrap = createEl('div', 'nc-basecamp-resonance');
  const resonanceTextEl = createEl('span', 'nc-basecamp-resonance-text nc-num', '兽谱 0/48 · 下局全员 +0%');
  const resonanceTrack = createEl('div', 'nc-basecamp-resonance-track');
  resonanceTrack.setAttribute('role', 'progressbar');
  resonanceTrack.setAttribute('aria-label', '兽谱收录进度');
  resonanceTrack.setAttribute('aria-valuemin', '0');
  resonanceTrack.setAttribute('aria-valuemax', '100');
  resonanceTrack.setAttribute('aria-valuenow', '0');
  const resonanceFill = createEl('div', 'nc-basecamp-resonance-fill');
  if (resonanceFill.style) {
    resonanceFill.style.transform = 'scaleX(0)';
  }
  resonanceTrack.appendChild(resonanceFill);
  resonanceWrap.appendChild(resonanceTextEl);
  resonanceWrap.appendChild(resonanceTrack);

  const chronicleBtn = createEl('button', 'nc-btn nc-basecamp-chronicle-btn', '[H] 夜行志');
  chronicleBtn.type = 'button';
  chronicleBtn.title = '查看近 10 局夜行志、各难度专精与跨设备备份码 [H]';
  chronicleBtn.setAttribute(
    'aria-label',
    '夜行志：查看近 10 局夜行志、各难度专精与跨设备备份码 [H]',
  );
  chronicleBtn.hidden = true;
  chronicleBtn.disabled = true;

  const codexBtn = createEl('button', 'nc-btn nc-btn--amber nc-basecamp-codex-btn', '[C] 翻阅兽谱');
  codexBtn.type = 'button';

  headerRight.appendChild(resonanceWrap);
  headerRight.appendChild(chronicleBtn);
  headerRight.appendChild(codexBtn);
  header.appendChild(titleGroup);
  header.appendChild(headerRight);
  shell.appendChild(header);

  // Post-Run Harvest & "叮" Unlock Showcase
  const harvestSection = createEl('section', 'nc-basecamp-harvest');
  harvestSection.setAttribute('aria-label', '上局归来收获与解锁');
  harvestSection.hidden = true;

  const harvestHeadEl = createEl('div', 'nc-basecamp-harvest-head');
  const harvestSummaryEl = createEl('div', 'nc-basecamp-harvest-summary nc-num', '');
  const harvestSkipBtn = createEl('button', 'nc-btn nc-basecamp-harvest-skip', '跳过翻牌');
  harvestSkipBtn.type = 'button';
  harvestSkipBtn.title = '立即翻开剩余收获卡片并高亮解锁条目';
  harvestSkipBtn.setAttribute('aria-label', '跳过翻牌：立即翻开剩余收获卡片并高亮解锁条目');
  harvestSkipBtn.hidden = true;
  harvestSkipBtn.disabled = true;
  harvestHeadEl.appendChild(harvestSummaryEl);
  harvestHeadEl.appendChild(harvestSkipBtn);

  const harvestCardsRow = createEl('div', 'nc-basecamp-harvest-cards');
  const unlockStripEl = createEl('div', 'nc-basecamp-unlock-strip');
  unlockStripEl.setAttribute('role', 'status');
  unlockStripEl.setAttribute('aria-live', 'polite');
  unlockStripEl.hidden = true;

  harvestSection.appendChild(harvestHeadEl);
  harvestSection.appendChild(harvestCardsRow);
  harvestSection.appendChild(unlockStripEl);
  shell.appendChild(harvestSection);

  // First-Return Onboarding Contextual Guidance Strip (M3-2)
  const firstGuideEl = createEl('div', 'nc-basecamp-first-guide');
  firstGuideEl.setAttribute('role', 'note');
  firstGuideEl.setAttribute('aria-label', '初归灯台指引');
  firstGuideEl.hidden = true;

  const firstGuideTextEl = createEl('span', 'nc-basecamp-first-guide-text', '');
  const firstGuideDismissBtn = createEl(
    'button',
    'nc-btn nc-basecamp-first-guide-dismiss',
    '知道了',
  );
  firstGuideDismissBtn.type = 'button';
  firstGuideDismissBtn.disabled = true;
  firstGuideDismissBtn.setAttribute('aria-label', '知道了：收起初归灯台指引');

  firstGuideEl.appendChild(firstGuideTextEl);
  firstGuideEl.appendChild(firstGuideDismissBtn);
  shell.appendChild(firstGuideEl);

  // Main Split Body
  const body = createEl('div', 'nc-basecamp-body');

  // Left Column: Outgoing Squad (出征阵容)
  const squadCol = createEl('aside', 'nc-basecamp-squad-col');
  squadCol.setAttribute('aria-label', '出征阵容');

  const squadHead = createEl('div', 'nc-basecamp-col-head');
  const squadTitle = createEl('h3', 'nc-basecamp-col-title', '出征阵容');
  const squadCountEl = createEl('span', 'nc-basecamp-squad-count nc-num', '0/3');
  squadHead.appendChild(squadTitle);
  squadHead.appendChild(squadCountEl);

  const squadSlotsEl = createEl('div', 'nc-basecamp-squad-slots');
  const synergyEl = createEl('div', 'nc-basecamp-synergy', '');
  const loadoutSectionEl = createEl('div', 'nc-basecamp-loadout-section');
  loadoutSectionEl.hidden = true;

  const embarkBar = createEl('div', 'nc-basecamp-embark-bar');
  const startBtn = createEl(
    'button',
    'nc-btn nc-btn--active nc-basecamp-start-btn',
    '[Enter] 提灯出征 · 第 1 层',
  );
  startBtn.type = 'button';
  const resetBtn = createEl('button', 'nc-btn nc-basecamp-reset-btn', '恢复默认阵容');
  resetBtn.type = 'button';
  embarkBar.appendChild(startBtn);
  embarkBar.appendChild(resetBtn);

  squadCol.appendChild(squadHead);
  squadCol.appendChild(squadSlotsEl);
  squadCol.appendChild(synergyEl);
  squadCol.appendChild(loadoutSectionEl);
  squadCol.appendChild(embarkBar);

  // Right Column: Starter Roster & Unlock Conditions
  const rosterCol = createEl('section', 'nc-basecamp-roster-col');
  rosterCol.setAttribute('aria-label', '夜兽名录与解锁条件');

  const rosterHead = createEl('div', 'nc-basecamp-col-head');
  const rosterTitle = createEl('h3', 'nc-basecamp-col-title', '夜兽名录与解锁条件');
  const rosterSummaryEl = createEl('span', 'nc-basecamp-roster-summary nc-num', '');
  rosterHead.appendChild(rosterTitle);
  rosterHead.appendChild(rosterSummaryEl);

  // Quick Filter Bar
  const filterBar = createEl('nav', 'nc-basecamp-filters');
  filterBar.setAttribute('aria-label', '名录筛选');

  const availabilityGroup = createEl('div', 'nc-filter-group nc-basecamp-filter-group');
  availabilityGroup.setAttribute('role', 'group');
  availabilityGroup.setAttribute('aria-label', '解锁状态筛选');

  const availabilityButtons = new Map<AvailabilityFilter, HTMLButtonElement>();
  for (const val of AVAILABILITY_FILTER_VALUES) {
    const initialText = val === 'all' ? '全部 (0)' : val === 'unlocked' ? '可选 (0)' : '未解锁 (0)';
    const btn = createEl('button', 'nc-filter-chip', initialText);
    btn.type = 'button';
    setDatasetValue(btn, 'filterKind', 'data-filter-kind', 'availability');
    setDatasetValue(btn, 'filterValue', 'data-filter-value', val);
    btn.setAttribute('aria-pressed', String(val === availabilityFilter));
    if (val === availabilityFilter) {
      addClass(btn, 'nc-filter-chip--active');
    }
    const onClick = (): void => {
      if (destroyed || availabilityFilter === val) {
        return;
      }
      availabilityFilter = val;
      if (typeof rosterGridEl.scrollTop === 'number') {
        rosterGridEl.scrollTop = 0;
      }
      syncFilterChipStates();
      if (currentView !== null) {
        renderRoster(currentView, currentIsPreview);
      } else {
        queueRosterScrollCue();
      }
      callBaseCampHandler(handlers, 'onUiSound', 'focus');
    };
    btn.addEventListener('click', onClick);
    dynamicCleanupFns.push(() => btn.removeEventListener('click', onClick));
    availabilityButtons.set(val, btn);
    availabilityGroup.appendChild(btn);
  }

  const clanGroup = createEl('div', 'nc-filter-group nc-basecamp-filter-group');
  clanGroup.setAttribute('role', 'group');
  clanGroup.setAttribute('aria-label', '族系筛选');

  const clanButtons = new Map<ClanFilter, HTMLButtonElement>();
  for (const opt of CLAN_FILTER_OPTIONS) {
    const btn = createEl('button', 'nc-filter-chip', opt.label);
    btn.type = 'button';
    setDatasetValue(btn, 'filterKind', 'data-filter-kind', 'clan');
    setDatasetValue(btn, 'filterValue', 'data-filter-value', opt.value);
    btn.setAttribute('aria-pressed', String(opt.value === clanFilter));
    if (opt.value === clanFilter) {
      addClass(btn, 'nc-filter-chip--active');
    }
    const onClick = (): void => {
      if (destroyed || clanFilter === opt.value) {
        return;
      }
      clanFilter = opt.value;
      if (typeof rosterGridEl.scrollTop === 'number') {
        rosterGridEl.scrollTop = 0;
      }
      syncFilterChipStates();
      if (currentView !== null) {
        const starters = safeStarters(currentView);
        syncRosterSummaryAndFilterHints(currentView, starters);
        renderRoster(currentView, currentIsPreview, starters);
      } else {
        queueRosterScrollCue();
      }
      callBaseCampHandler(handlers, 'onUiSound', 'focus');
    };
    btn.addEventListener('click', onClick);
    dynamicCleanupFns.push(() => btn.removeEventListener('click', onClick));
    clanButtons.set(opt.value, btn);
    clanGroup.appendChild(btn);
  }

  filterBar.appendChild(availabilityGroup);
  filterBar.appendChild(clanGroup);

  const rosterGridEl = createEl('div', 'nc-basecamp-roster-grid');
  rosterGridEl.setAttribute('role', 'region');
  rosterGridEl.setAttribute('aria-label', '夜兽列表');

  const rosterScrollCueEl = createEl('div', 'nc-basecamp-roster-scroll-cue', '↓ 下滑查看更多夜兽');
  rosterScrollCueEl.setAttribute('aria-hidden', 'true');
  rosterScrollCueEl.hidden = true;

  rosterCol.appendChild(rosterHead);
  rosterCol.appendChild(filterBar);
  rosterCol.appendChild(rosterGridEl);
  rosterCol.appendChild(rosterScrollCueEl);

  body.appendChild(squadCol);
  body.appendChild(rosterCol);
  shell.appendChild(body);
  backdrop.appendChild(shell);

  let rosterScrollRafId: number | null = null;
  let lastRosterHasMoreBelow = false;
  let rosterScrollListenerAttached = false;
  let loadoutRelicLabelEl: HTMLElement | null = null;
  let loadoutRelicChipsEl: HTMLElement | null = null;
  let loadoutRelicUnlockedCount = 0;
  let loadoutRelicTotalCount = 0;
  let loadoutRelicScrollHintDirty = true;

  function clearLoadoutRelicRefs(): void {
    loadoutRelicLabelEl = null;
    loadoutRelicChipsEl = null;
    loadoutRelicUnlockedCount = 0;
    loadoutRelicTotalCount = 0;
    loadoutRelicScrollHintDirty = false;
  }

  function applyLoadoutRelicScrollHintWrite(hasScrollHint: boolean): void {
    if (loadoutRelicLabelEl === null) {
      return;
    }
    const nextText = hasScrollHint
      ? `开局遗物（已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} · 可选 1 件 · 可下滑）`
      : `开局遗物（已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} · 可选 1 件）`;
    if (loadoutRelicLabelEl.textContent !== nextText) {
      loadoutRelicLabelEl.textContent = nextText;
    }
    const nextTitle = hasScrollHint
      ? `开局遗物：已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} 件，每局可选 1 件携行；下方列表可上下滑动查看全部遗物。`
      : `开局遗物：已解锁 ${loadoutRelicUnlockedCount}/${loadoutRelicTotalCount} 件，每局可选 1 件携行。`;
    if (loadoutRelicLabelEl.title !== nextTitle) {
      loadoutRelicLabelEl.title = nextTitle;
    }
  }

  function cancelRosterScrollRaf(): void {
    if (rosterScrollRafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rosterScrollRafId);
        } else if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rosterScrollRafId);
        }
      } catch {
        // Ignore throwing cancelAnimationFrame stub.
      }
      rosterScrollRafId = null;
    }
  }

  function setRosterHasMoreBelow(hasMoreBelow: boolean): void {
    lastRosterHasMoreBelow = hasMoreBelow;
    rosterScrollCueEl.hidden = !hasMoreBelow;
  }

  function syncRosterScrollCue(): void {
    if (destroyed || !openState) {
      if (lastRosterHasMoreBelow || !rosterScrollCueEl.hidden) {
        setRosterHasMoreBelow(false);
      }
      return;
    }
    // Phase 1 (READ-ONLY): read all required layout metrics before any DOM writes to avoid forced synchronous reflow
    const scrollHeight = rosterGridEl.scrollHeight;
    const clientHeight = rosterGridEl.clientHeight;
    const scrollTop = rosterGridEl.scrollTop;

    const shouldSyncLoadoutHint =
      loadoutRelicScrollHintDirty &&
      loadoutRelicLabelEl !== null &&
      loadoutRelicChipsEl !== null &&
      loadoutRelicTotalCount > 0;
    let nextLoadoutScrollHint: boolean | null = null;
    if (shouldSyncLoadoutHint && loadoutRelicChipsEl !== null) {
      const sh = loadoutRelicChipsEl.scrollHeight;
      const ch = loadoutRelicChipsEl.clientHeight;
      const hasMeasuredLayout = Number.isFinite(sh) && Number.isFinite(ch) && (sh > 0 || ch > 0);
      nextLoadoutScrollHint = hasMeasuredLayout ? sh > ch + 2 : loadoutRelicTotalCount > 6;
    }

    // Phase 2 (WRITE-ONLY): commit DOM mutations after all layout reads have finished
    const hasMoreBelow =
      Number.isFinite(scrollHeight) &&
      Number.isFinite(clientHeight) &&
      Number.isFinite(scrollTop) &&
      scrollHeight > clientHeight + 12 &&
      scrollTop + clientHeight < scrollHeight - 12;
    if (hasMoreBelow !== lastRosterHasMoreBelow || rosterScrollCueEl.hidden === hasMoreBelow) {
      setRosterHasMoreBelow(hasMoreBelow);
    }
    if (nextLoadoutScrollHint !== null) {
      loadoutRelicScrollHintDirty = false;
      applyLoadoutRelicScrollHintWrite(nextLoadoutScrollHint);
    }
  }

  function queueRosterScrollCue(includeLoadoutRelicHint = false): void {
    if (includeLoadoutRelicHint) {
      loadoutRelicScrollHintDirty = true;
    }
    if (destroyed || !openState) {
      return;
    }
    const useWindowRaf =
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function';
    const useGlobalRaf = !useWindowRaf && typeof requestAnimationFrame === 'function';
    if (useWindowRaf || useGlobalRaf) {
      if (rosterScrollRafId !== null) {
        return;
      }
      let completedSync = false;
      const flush = (): void => {
        completedSync = true;
        rosterScrollRafId = null;
        syncRosterScrollCue();
      };
      const id = useWindowRaf
        ? window.requestAnimationFrame(flush)
        : requestAnimationFrame(flush);
      if (!completedSync) {
        rosterScrollRafId = id;
      }
    } else {
      syncRosterScrollCue();
    }
  }

  const onRosterScroll = (): void => {
    queueRosterScrollCue(false);
  };

  function attachRosterScrollListener(): void {
    if (rosterScrollListenerAttached || destroyed) {
      return;
    }
    rosterGridEl.addEventListener('scroll', onRosterScroll, { passive: true });
    rosterScrollListenerAttached = true;
  }

  function detachRosterScrollListener(): void {
    if (!rosterScrollListenerAttached) {
      return;
    }
    rosterGridEl.removeEventListener('scroll', onRosterScroll);
    rosterScrollListenerAttached = false;
  }

  const onWindowResize = (): void => {
    queueRosterScrollCue(true);
  };

  // =========================================================================
  // Static Button Handlers
  // =========================================================================
  const onChronicleClick = (): void => {
    if (destroyed) return;
    chronicleBtn.blur?.();
    callBaseCampHandler(handlers, 'onOpenChronicle');
  };

  const onCodexClick = (): void => {
    if (destroyed) return;
    codexBtn.blur?.();
    callBaseCampHandler(handlers, 'onOpenCodex');
  };

  let activeUpdateFocusGuard: {
    readonly higherOpen: boolean;
    readonly startBtnVisible: boolean;
  } | null = null;

  function restoreModalFocusFrom(el: HTMLElement): void {
    if (!openState || destroyed || typeof document === 'undefined' || document === null) {
      return;
    }
    if (getActiveElementSafe() !== el) {
      return;
    }
    const higherOpen =
      activeUpdateFocusGuard !== null
        ? activeUpdateFocusGuard.higherOpen
        : hasHigherVisibleDialog(true);
    if (higherOpen) {
      return;
    }
    const startVisible =
      activeUpdateFocusGuard !== null
        ? activeUpdateFocusGuard.startBtnVisible
        : isElementVisible(startBtn);
    if (!startBtn.disabled && startVisible) {
      focusElementSafely(startBtn);
    } else {
      focusElementSafely(shell);
    }
  }

  const onStartClick = (): void => {
    if (destroyed || startBtn.disabled || currentView === null) return;
    const selectedIds = resolveVisibleSelectedStarterIds(currentView);
    if (selectedIds.length === 0) return;
    startBtn.blur?.();
    callBaseCampHandler(handlers, 'onStartRun', [...selectedIds]);
  };

  const onResetClick = (): void => {
    if (destroyed || resetBtn.disabled) return;
    resetBtn.blur?.();
    callBaseCampHandler(handlers, 'onResetDefaultSquad');
  };

  const onHarvestCardsClick = (): void => {
    if (destroyed || !openState) return;
    if (hasPendingHarvestReveal()) {
      flushRemainingHarvestReveal();
    }
  };

  const onHarvestSkipClick = (): void => {
    if (destroyed || !openState || harvestSkipBtn.disabled) return;
    restoreModalFocusFrom(harvestSkipBtn);
    flushRemainingHarvestReveal();
  };

  const onFirstGuideDismissClick = (): void => {
    if (destroyed || !openState || firstGuideEl.hidden || firstGuideDismissBtn.disabled) return;
    firstGuideDismissed = true;
    restoreModalFocusFrom(firstGuideDismissBtn);
    firstGuideDismissBtn.disabled = true;
    firstGuideEl.hidden = true;
    firstGuideTextEl.textContent = '';
    queueRosterScrollCue(true);
  };

  chronicleBtn.addEventListener('click', onChronicleClick);
  codexBtn.addEventListener('click', onCodexClick);
  startBtn.addEventListener('click', onStartClick);
  resetBtn.addEventListener('click', onResetClick);
  harvestCardsRow.addEventListener('click', onHarvestCardsClick);
  harvestSkipBtn.addEventListener('click', onHarvestSkipClick);
  firstGuideDismissBtn.addEventListener('click', onFirstGuideDismissClick);

  // =========================================================================
  // Filter Helpers
  // =========================================================================
  function syncFilterChipStates(): void {
    const nextFilterKey = `${availabilityFilter}${SIG_FIELD}${clanFilter}`;
    if (nextFilterKey === lastSyncedFilterKey) {
      return;
    }
    lastSyncedFilterKey = nextFilterKey;
    for (const [val, btn] of availabilityButtons) {
      const active = val === availabilityFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      const nextPressed = String(active);
      if (btn.getAttribute('aria-pressed') !== nextPressed) {
        btn.setAttribute('aria-pressed', nextPressed);
      }
    }
    for (const [val, btn] of clanButtons) {
      const active = val === clanFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      const nextPressed = String(active);
      if (btn.getAttribute('aria-pressed') !== nextPressed) {
        btn.setAttribute('aria-pressed', nextPressed);
      }
    }
  }

  function setTitleAndAriaLabelIfChanged(el: HTMLElement | undefined, next: string): void {
    if (!el) {
      return;
    }
    if (el.title !== next) {
      el.title = next;
    }
    if (el.getAttribute('aria-label') !== next) {
      el.setAttribute('aria-label', next);
    }
  }

  function updateAvailabilityCounts(
    view: BaseCampView,
    startersCount: number,
    preUnlockedCount?: number,
    preLockedCount?: number,
  ): void {
    const allBtn = availabilityButtons.get('all');
    const unlockedBtn = availabilityButtons.get('unlocked');
    const lockedBtn = availabilityButtons.get('locked');
    const nextAllText = `全部 (${startersCount})`;
    if (allBtn && allBtn.textContent !== nextAllText) {
      allBtn.textContent = nextAllText;
    }
    const unlockedVal =
      preUnlockedCount !== undefined
        ? preUnlockedCount
        : safeInt(safeProp(view as unknown as Record<string, unknown>, 'unlockedCount') as number, 0);
    const lockedVal =
      preLockedCount !== undefined
        ? preLockedCount
        : safeInt(safeProp(view as unknown as Record<string, unknown>, 'lockedCount') as number, 0);
    const nextUnlockedText = `可选 (${unlockedVal})`;
    if (unlockedBtn && unlockedBtn.textContent !== nextUnlockedText) {
      unlockedBtn.textContent = nextUnlockedText;
    }
    const nextLockedText = `未解锁 (${lockedVal})`;
    if (lockedBtn && lockedBtn.textContent !== nextLockedText) {
      lockedBtn.textContent = nextLockedText;
    }
  }

  function syncRosterSummaryAndFilterHints(
    view: BaseCampView,
    starters: readonly BaseCampStarterOptionView[],
    preUnlockedCount?: number,
    preLockedCount?: number,
  ): void {
    const globalTotal = starters.length;
    const globalUnlocked =
      preUnlockedCount !== undefined
        ? preUnlockedCount
        : safeInt(safeProp(view as unknown as Record<string, unknown>, 'unlockedCount') as number, 0);
    const globalLocked =
      preLockedCount !== undefined
        ? preLockedCount
        : safeInt(safeProp(view as unknown as Record<string, unknown>, 'lockedCount') as number, 0);

    updateAvailabilityCounts(view, globalTotal, globalUnlocked, globalLocked);

    const allBtn = availabilityButtons.get('all');
    const unlockedBtn = availabilityButtons.get('unlocked');
    const lockedBtn = availabilityButtons.get('locked');

    if (clanFilter === 'all') {
      const nextSummary = `已解锁 ${globalUnlocked}/${globalTotal} · 未解锁 ${globalLocked}`;
      if (rosterSummaryEl.textContent !== nextSummary) {
        rosterSummaryEl.textContent = nextSummary;
      }
      setTitleAndAriaLabelIfChanged(allBtn, `全部夜兽：共 ${globalTotal} 种`);
      setTitleAndAriaLabelIfChanged(unlockedBtn, `可选夜兽：已解锁 ${globalUnlocked} 种`);
      setTitleAndAriaLabelIfChanged(lockedBtn, `未解锁夜兽：尚缺 ${globalLocked} 种`);
      return;
    }

    let clanTotal = 0;
    let clanUnlocked = 0;
    let clanLocked = 0;
    for (let i = 0; i < starters.length; i += 1) {
      const starter = starters[i]!;
      if (starter.clan !== clanFilter) {
        continue;
      }
      clanTotal += 1;
      if (starter.state === 'locked') {
        clanLocked += 1;
      } else {
        clanUnlocked += 1;
      }
    }

    const clanName =
      CLAN_FILTER_OPTIONS.find((opt) => opt.value === clanFilter)?.label ??
      getSafeClanMeta(clanFilter).name.replace(/族$/, '');
    const nextSummary = `${clanName}：可选 ${clanUnlocked}/${clanTotal} · 未解锁 ${clanLocked}（全局 ${globalUnlocked}/${globalTotal}）`;
    if (rosterSummaryEl.textContent !== nextSummary) {
      rosterSummaryEl.textContent = nextSummary;
    }
    setTitleAndAriaLabelIfChanged(
      allBtn,
      `全部夜兽：当前${clanName}共 ${clanTotal} 种（全局 ${globalTotal} 种）`,
    );
    setTitleAndAriaLabelIfChanged(
      unlockedBtn,
      `可选夜兽：当前${clanName}可选 ${clanUnlocked} 种（全局 ${globalUnlocked} 种）`,
    );
    setTitleAndAriaLabelIfChanged(
      lockedBtn,
      `未解锁夜兽：当前${clanName}未解锁 ${clanLocked} 种（全局 ${globalLocked} 种）`,
    );
  }

  // =========================================================================
  // Harvest Reveal & "叮" Unlock Strip Rendering
  // =========================================================================
  function revealHarvestCardAt(index: number): void {
    const handle = harvestCards[index];
    if (!handle || handle.revealed) {
      return;
    }
    handle.revealed = true;
    removeClass(handle.cardEl, 'nc-basecamp-harvest-card--sealed');
    addClass(handle.cardEl, 'nc-basecamp-harvest-card--revealed');
    if (handle.tagEl.textContent !== '✦ 新入谱') {
      handle.tagEl.textContent = '✦ 新入谱';
    }
    callBaseCampHandler(handlers, 'onCardReveal', index, handle.speciesId);
  }

  function triggerUnlockDing(): void {
    if (unlockHighlighted || unlockPills.length === 0) {
      return;
    }
    unlockHighlighted = true;
    addClass(unlockStripEl, 'nc-basecamp-unlock-strip--ding');
    for (const pill of unlockPills) {
      addClass(pill, 'nc-basecamp-unlock-pill--ding');
    }
    callBaseCampHandler(handlers, 'onUnlockHighlight',
      unlockTotalCount > 0 ? unlockTotalCount : unlockPills.length,
    );
  }

  function hasPendingHarvestReveal(): boolean {
    if (pendingTimers.size > 0) {
      return true;
    }
    for (let i = 0; i < harvestCards.length; i += 1) {
      if (!harvestCards[i]!.revealed) {
        return true;
      }
    }
    return unlockPills.length > 0 && !unlockHighlighted;
  }

  function syncHarvestSkipVisibility(): void {
    const pending = openState && !destroyed && harvestCards.length > 0 && hasPendingHarvestReveal();
    if (pending === lastHarvestSkipPending) {
      return;
    }
    if (!pending) {
      restoreModalFocusFrom(harvestSkipBtn);
    }
    lastHarvestSkipPending = pending;
    harvestSkipBtn.hidden = !pending;
    harvestSkipBtn.disabled = !pending;
    toggleClass(harvestCardsRow, 'nc-basecamp-harvest-cards--revealing', pending);
    harvestCardsRow.title = pending ? '点击可立即翻开全部收获卡片' : '';
  }

  function flushRemainingHarvestReveal(): void {
    clearHarvestTimers();
    for (let i = 0; i < harvestCards.length; i += 1) {
      revealHarvestCardAt(i);
    }
    triggerUnlockDing();
    syncHarvestSkipVisibility();
  }

  function clearHarvestDom(): void {
    clearHarvestTimers();
    cancelHarvestPortraitRaf();
    releaseCanvases(harvestCanvases);
    if (harvestCardsRow.children.length > 0) {
      clearElementChildren(harvestCardsRow);
    }
    if (unlockStripEl.children.length > 0) {
      clearElementChildren(unlockStripEl);
    }
    removeClass(unlockStripEl, 'nc-basecamp-unlock-strip--ding');
    deleteDatasetValue(unlockStripEl, 'unlockCount', 'data-unlock-count');
    if (!unlockStripEl.hidden) {
      unlockStripEl.hidden = true;
    }
    harvestCards = [];
    unlockPills = [];
    unlockTotalCount = 0;
    unlockHighlighted = false;
    if (lastHarvestSkipPending || !harvestSkipBtn.hidden || !harvestSkipBtn.disabled) {
      restoreModalFocusFrom(harvestSkipBtn);
      harvestSkipBtn.hidden = true;
      harvestSkipBtn.disabled = true;
      removeClass(harvestCardsRow, 'nc-basecamp-harvest-cards--revealing');
      harvestCardsRow.title = '';
    }
    lastHarvestSkipPending = false;
  }

  function syncFirstGuide(
    view: BaseCampView,
    isPreview: boolean,
    starters: readonly BaseCampStarterOptionView[],
    visibleSelectedIds: readonly string[],
  ): boolean {
    const prevHidden = firstGuideEl.hidden;
    const guideText =
      isPreview || firstGuideDismissed
        ? null
        : resolveBaseCampOnboardingGuideWithData(view, starters, visibleSelectedIds);
    if (guideText === null) {
      if (!firstGuideEl.hidden) {
        restoreModalFocusFrom(firstGuideDismissBtn);
        firstGuideEl.hidden = true;
      }
      if (!firstGuideDismissBtn.disabled) {
        firstGuideDismissBtn.disabled = true;
      }
      if (firstGuideTextEl.textContent !== '') {
        firstGuideTextEl.textContent = '';
      }
    } else {
      if (firstGuideTextEl.textContent !== guideText) {
        firstGuideTextEl.textContent = guideText;
      }
      if (firstGuideEl.hidden) {
        firstGuideEl.hidden = false;
      }
      if (firstGuideDismissBtn.disabled) {
        firstGuideDismissBtn.disabled = false;
      }
    }
    return firstGuideEl.hidden !== prevHidden;
  }

  function renderHarvest(
    lastRun: BaseCampLastRunView | null | undefined,
    instantReveal: boolean,
    starters: readonly BaseCampStarterOptionView[],
  ): void {
    const safeLastRun = normalizeLastRun(lastRun);
    const dpr = getHiDpiRatio();
    const bossSpeciesIds = new Set<string>();
    for (let i = 0; i < starters.length; i += 1) {
      const s = starters[i]!;
      if (s.rarity === 'boss') {
        bossSpeciesIds.add(s.speciesId);
      }
    }
    const nextBaseSig = computeHarvestBaseSignature(safeLastRun, bossSpeciesIds);
    const nextSig = computeHarvestSignature(safeLastRun, dpr, bossSpeciesIds);
    if (nextSig === null || nextBaseSig === null || safeLastRun === null) {
      const hadHarvestState =
        lastHarvestSignature !== null ||
        lastHarvestBaseSignature !== null ||
        harvestCards.length > 0 ||
        unlockPills.length > 0 ||
        harvestCanvases.length > 0 ||
        pendingTimers.size > 0 ||
        harvestPortraitRafId !== null ||
        harvestCardsRow.children.length > 0 ||
        unlockStripEl.children.length > 0 ||
        !unlockStripEl.hidden ||
        lastHarvestSkipPending;
      if (!hadHarvestState && harvestSection.hidden) {
        return;
      }
      if (!harvestSection.hidden) {
        harvestSection.hidden = true;
      }
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      if (hadHarvestState) {
        clearHarvestDom();
      }
      return;
    }

    if (harvestSection.hidden) {
      harvestSection.hidden = false;
    }

    if (nextSig === lastHarvestSignature) {
      if (instantReveal && hasPendingHarvestReveal()) {
        flushRemainingHarvestReveal();
      }
      return;
    }

    // DPR-only change for the same harvest snapshot: batch-redraw portraits in place without re-firing callbacks
    if (nextBaseSig === lastHarvestBaseSignature) {
      lastHarvestSignature = nextSig;
      startHarvestPortraitBatches(harvestCards);
      if (instantReveal && hasPendingHarvestReveal()) {
        flushRemainingHarvestReveal();
      }
      return;
    }

    lastHarvestSignature = nextSig;
    lastHarvestBaseSignature = nextBaseSig;
    clearHarvestDom();

    const floorReached = safeInt(safeLastRun.floorReached, 1);
    const maxFloor = Math.max(floorReached, safeInt(safeLastRun.maxFloor, floorReached));
    const battlesWon = safeInt(safeLastRun.battlesWon, 0);
    const relicsCollected = safeInt(safeLastRun.relicsCollected, 0);
    const codexBefore = safeInt(safeLastRun.codexBoundBefore, 0);
    const codexAfter = safeInt(safeLastRun.codexBoundAfter, codexBefore);
    const codexTotal = Math.max(1, safeInt(safeLastRun.codexTotal, 1));
    const outcomeTag = safeLastRun.outcome === 'victory' ? '凯旋归夜' : '夜行止步';
    const rawDeltaLabel = safeProp(
      safeLastRun as unknown as Record<string, unknown>,
      'bonusDeltaLabel',
    );
    const safeDeltaLabel = boundedBaseCampTrim(rawDeltaLabel, 128);
    const deltaPart = safeDeltaLabel.length > 0 ? ` · 共鸣 ${safeDeltaLabel}` : '';

    harvestSummaryEl.textContent = `上局归来（${outcomeTag}）：第 ${floorReached}/${maxFloor} 层 · 胜 ${battlesWon} 战 · 遗物 ${relicsCollected} 件 · 兽谱 ${codexBefore} → ${codexAfter}/${codexTotal}${deltaPart}`;

    // Render newly-bound beast cards (bounded to MAX_HARVEST_RENDER_CARDS + overflow chip; Frame-0 portraits <= 12)
    const beasts = safeHarvestBeasts(safeLastRun);
    const shownBeasts = beasts.slice(0, MAX_HARVEST_RENDER_CARDS);
    const overflowCount = beasts.length - shownBeasts.length;
    harvestCardsRow.hidden = shownBeasts.length === 0;
    for (let i = 0; i < shownBeasts.length; i += 1) {
      const beast = shownBeasts[i]!;
      const beastName = safeString(beast.name, beast.speciesId);
      const cardEl = createEl(
        'div',
        instantReveal
          ? 'nc-basecamp-harvest-card nc-basecamp-harvest-card--revealed'
          : 'nc-basecamp-harvest-card nc-basecamp-harvest-card--sealed',
      );
      setDatasetValue(cardEl, 'speciesId', 'data-species-id', beast.speciesId);
      setDatasetValue(cardEl, 'revealIndex', 'data-reveal-index', String(i));

      const tagEl = createEl('span', 'nc-basecamp-harvest-tag', '✦ 新入谱');
      const portrait = createEl('canvas', 'nc-canvas-icon nc-basecamp-harvest-portrait');
      portrait.width = 0;
      portrait.height = 0;
      if (portrait.style) {
        portrait.style.width = `${HARVEST_PORTRAIT_CSS_SIZE}px`;
        portrait.style.height = `${HARVEST_PORTRAIT_CSS_SIZE}px`;
      }
      harvestCanvases.push(portrait);

      const info = createEl('div', 'nc-basecamp-harvest-info');
      info.appendChild(createEl('strong', 'nc-basecamp-harvest-name', beastName));
      info.appendChild(
        createEl(
          'span',
          'nc-basecamp-harvest-meta',
          `${getSafeClanMeta(beast.clan).short} · ${getSafeElementLabel(beast.element)}行`,
        ),
      );

      cardEl.appendChild(tagEl);
      cardEl.appendChild(portrait);
      cardEl.appendChild(info);
      harvestCardsRow.appendChild(cardEl);

      harvestCards.push({
        cardEl,
        tagEl,
        portraitCanvas: portrait,
        beast,
        isBoss: resolveHarvestBeastIsBoss(beast, bossSpeciesIds),
        speciesId: beast.speciesId,
        revealed: instantReveal,
      });
    }
    if (overflowCount > 0) {
      const overflowChip = createEl(
        'span',
        'nc-basecamp-harvest-overflow nc-num',
        `+${overflowCount} 种新录`,
      );
      overflowChip.title = `本局共新收录 ${beasts.length} 种夜兽，其余 ${overflowCount} 种可在兽谱中查看`;
      harvestCardsRow.appendChild(overflowChip);
    }
    startHarvestPortraitBatches(harvestCards);

    // Render "叮" golden lacquer unlock notice strip (bounded to MAX_HARVEST_UNLOCK_PILLS + overflow chip)
    const notices = safeUnlockNotices(safeLastRun);
    const shownNotices = notices.slice(0, MAX_HARVEST_UNLOCK_PILLS);
    const unlockOverflowCount = notices.length - shownNotices.length;
    unlockTotalCount = notices.length;
    unlockStripEl.hidden = shownNotices.length === 0;
    setDatasetValue(unlockStripEl, 'unlockCount', 'data-unlock-count', String(shownNotices.length));
    const detailMaxChars =
      shownNotices.length <= 1
        ? UNLOCK_DETAIL_MAX_CHARS_SINGLE
        : shownNotices.length === 2
          ? UNLOCK_DETAIL_MAX_CHARS_PAIR
          : UNLOCK_DETAIL_MAX_CHARS;
    for (let i = 0; i < shownNotices.length; i += 1) {
      const notice = shownNotices[i]!;
      const safeKind =
        notice.kind === 'starter' || notice.kind === 'resonance' || notice.kind === 'milestone'
          ? notice.kind
          : 'milestone';
      const pill = createEl(
        'div',
        `nc-basecamp-unlock-pill nc-basecamp-unlock-pill--${safeKind}`,
      );
      setDatasetValue(pill, 'unlockId', 'data-unlock-id', notice.id);
      setDatasetValue(pill, 'unlockKind', 'data-unlock-kind', safeKind);
      const rawNoticeSpeciesId = safeProp(
        notice as unknown as Record<string, unknown>,
        'speciesId',
      );
      if (typeof rawNoticeSpeciesId === 'string' && rawNoticeSpeciesId.length > 0) {
        setDatasetValue(pill, 'speciesId', 'data-species-id', rawNoticeSpeciesId);
      }
      const displayTitle = formatOverlayUnlockTitle(safeKind, notice.title);
      const fullDetail = boundedBaseCampTrim(safeString(notice.detail), 512);
      pill.title = fullDetail.length > 0 ? `${displayTitle}：${fullDetail}` : displayTitle;
      pill.appendChild(createEl('strong', 'nc-basecamp-unlock-title', displayTitle));
      if (fullDetail.length > 0) {
        const conciseDetail = formatConciseUnlockDetail(fullDetail, detailMaxChars);
        pill.appendChild(createEl('span', 'nc-basecamp-unlock-detail', conciseDetail));
      }
      unlockPills.push(pill);
      unlockStripEl.appendChild(pill);
    }
    if (unlockOverflowCount > 0) {
      const unlockOverflowChip = createEl(
        'span',
        'nc-basecamp-harvest-overflow nc-basecamp-unlock-overflow nc-num',
        `+${unlockOverflowCount} 项解锁`,
      );
      unlockOverflowChip.title = `本局共触发 ${notices.length} 项解锁，其余 ${unlockOverflowCount} 项可在名录与兽谱中查看`;
      unlockStripEl.appendChild(unlockOverflowChip);
    }

    // Trigger immediate or bounded coalesced staggered reveals
    if (instantReveal) {
      for (let i = 0; i < harvestCards.length; i += 1) {
        const handle = harvestCards[i];
        if (handle) {
          callBaseCampHandler(handlers, 'onCardReveal', i, handle.speciesId);
        }
      }
      if (unlockPills.length > 0) {
        triggerUnlockDing();
      }
      syncHarvestSkipVisibility();
    } else {
      const schedule = computeBaseCampHarvestSchedule(harvestCards.length);
      if (harvestCards.length > 0) {
        const buckets = new Map<number, number[]>();
        const totalCards = harvestCards.length;
        if (totalCards <= MAX_HARVEST_TIMER_BUCKETS) {
          for (let i = 0; i < totalCards; i += 1) {
            const delay = schedule.cardDelaysMs[i] ?? schedule.totalFlipMs;
            const list = buckets.get(delay);
            if (list) {
              list.push(i);
            } else {
              buckets.set(delay, [i]);
            }
          }
        } else {
          for (let i = 0; i < totalCards; i += 1) {
            const bucketIdx = Math.min(
              MAX_HARVEST_TIMER_BUCKETS - 1,
              Math.floor((i * MAX_HARVEST_TIMER_BUCKETS) / totalCards),
            );
            const delay = Math.max(
              1,
              Math.round(((bucketIdx + 1) * schedule.totalFlipMs) / MAX_HARVEST_TIMER_BUCKETS),
            );
            const list = buckets.get(delay);
            if (list) {
              list.push(i);
            } else {
              buckets.set(delay, [i]);
            }
          }
        }
        const orderedBuckets = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);
        for (let b = 0; b < orderedBuckets.length; b += 1) {
          const [delayMs, indices] = orderedBuckets[b]!;
          scheduleHarvestTimer(delayMs, () => {
            for (let j = 0; j < indices.length; j += 1) {
              revealHarvestCardAt(indices[j]!);
            }
            syncHarvestSkipVisibility();
          });
        }
      }
      if (unlockPills.length > 0) {
        scheduleHarvestTimer(schedule.unlockDingDelayMs, () => {
          triggerUnlockDing();
          syncHarvestSkipVisibility();
        });
      }
      syncHarvestSkipVisibility();
    }
  }

  // =========================================================================
  // Left Column: 3-Slot Squad Tray & Synergy Coverage
  // =========================================================================
  function renderSquad(
    view: BaseCampView,
    isPreview: boolean,
    starters: readonly BaseCampStarterOptionView[],
    visibleSelectedIds: readonly string[],
  ): void {
    const dpr = getHiDpiRatio();
    const nextSig = computeSquadSignature(view, isPreview, dpr, starters, visibleSelectedIds);
    if (nextSig === lastSquadSignature) {
      return;
    }
    lastSquadSignature = nextSig;

    // Detach all cached squad canvases from old slotEl DOM subtrees before clearing
    for (const entry of squadPortraitCache.values()) {
      detachNode(entry.canvas);
    }
    for (const entry of squadEmblemCache.values()) {
      detachNode(entry.canvas);
    }

    runCleanup(squadCleanupFns);
    clearElementChildren(squadSlotsEl);

    const maxParty = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'maxPartySize') as number,
    1,
    3,
  );
    const starterById = new Map<string, BaseCampStarterOptionView>();
    const livePortraitKeys = new Set<string>();
    for (const s of starters) {
      starterById.set(s.speciesId, s);
      livePortraitKeys.add(getSquadPortraitCacheKey(s, dpr));
    }

    const selectedOptions: BaseCampStarterOptionView[] = [];
    for (let i = 0; i < visibleSelectedIds.length; i += 1) {
      const found = starterById.get(visibleSelectedIds[i]!);
      if (found) {
        selectedOptions.push(found);
      }
    }

    const nextSquadCount = `${selectedOptions.length}/${maxParty}`;
    if (squadCountEl.textContent !== nextSquadCount) {
      squadCountEl.textContent = nextSquadCount;
    }
    const usedClanCounts = new Map<ClanId, number>();
    const usedElementCounts = new Map<ElementId, number>();
    const activePortraitKeys = new Set<string>();
    const activeEmblemKeys = new Set<string>();

    for (let slotIdx = 0; slotIdx < maxParty; slotIdx += 1) {
      const slotNumber = slotIdx + 1;
      const roleLabel = SLOT_ROLE_LABELS[slotIdx] ?? `[${slotNumber}] 后排替补`;
      const member = selectedOptions[slotIdx];

      if (member) {
        const slotEl = createEl(
          'div',
          slotIdx === 0
            ? 'nc-basecamp-slot nc-basecamp-slot--filled nc-basecamp-slot--lead'
            : 'nc-basecamp-slot nc-basecamp-slot--filled',
        );
        setDatasetValue(slotEl, 'slotNumber', 'data-slot-number', String(slotNumber));
        setDatasetValue(slotEl, 'speciesId', 'data-species-id', member.speciesId);

        const slotHeader = createEl('div', 'nc-basecamp-slot-head');
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-badge', roleLabel));
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-role', safeString(member.roleLabel)));
        slotEl.appendChild(slotHeader);

        const slotMain = createEl('div', 'nc-basecamp-slot-main');
        const portrait = getCachedSquadPortrait(member, dpr, activePortraitKeys);
        moveNodeToParent(slotMain, portrait);

        const info = createEl('div', 'nc-basecamp-slot-info');
        info.appendChild(createEl('strong', 'nc-basecamp-slot-name', safeString(member.name, member.speciesId)));

        const pills = createEl('div', 'nc-basecamp-slot-pills');
        const clanPill = createEl('span', 'nc-basecamp-pill-clan');
        const clanOcc = usedClanCounts.get(member.clan) ?? 0;
        usedClanCounts.set(member.clan, clanOcc + 1);
        const clanCanvas = getCachedSquadClanEmblem(member.clan, clanOcc, dpr, activeEmblemKeys);
        moveNodeToParent(clanPill, clanCanvas);
        clanPill.appendChild(createEl('span', undefined, getSafeClanMeta(member.clan).name));

        const elPill = createEl('span', 'nc-basecamp-pill-el');
        const elOcc = usedElementCounts.get(member.element) ?? 0;
        usedElementCounts.set(member.element, elOcc + 1);
        const elCanvas = getCachedSquadElementEmblem(
          member.element,
          elOcc,
          dpr,
          activeEmblemKeys,
        );
        moveNodeToParent(elPill, elCanvas);
        elPill.appendChild(createEl('span', undefined, `${getSafeElementLabel(member.element)}行`));

        pills.appendChild(clanPill);
        pills.appendChild(elPill);
        info.appendChild(pills);

        info.appendChild(
          createEl(
            'div',
            'nc-basecamp-stat-row nc-num',
            `血 ${safeInt(member.maxHp, 0)} · 攻 ${safeInt(member.atk, 0)} · 防 ${safeInt(member.def, 0)} · 速 ${safeInt(member.spd, 0)}`,
          ),
        );
        slotMain.appendChild(info);
        slotEl.appendChild(slotMain);

        const actions = createEl('div', 'nc-basecamp-slot-actions');
        if (slotIdx > 0) {
          const promoteBtn = createEl('button', 'nc-btn nc-basecamp-promote-btn', '设为主战');
          promoteBtn.type = 'button';
          setDatasetValue(promoteBtn, 'action', 'data-action', 'promote');
          setDatasetValue(promoteBtn, 'speciesId', 'data-species-id', member.speciesId);
          promoteBtn.disabled = isPreview || readBaseCampHandler(handlers, 'onPromoteLead') === undefined;
          const speciesId = member.speciesId;
          const onPromote = (): void => {
            if (destroyed || promoteBtn.disabled) return;
            callBaseCampHandler(handlers, 'onPromoteLead', speciesId);
          };
          promoteBtn.addEventListener('click', onPromote);
          squadCleanupFns.push(() => promoteBtn.removeEventListener('click', onPromote));
          actions.appendChild(promoteBtn);
        }

        const isSoleMember = selectedOptions.length <= 1;
        const removeBtn = createEl('button', 'nc-btn nc-basecamp-remove-btn', '移出');
        removeBtn.type = 'button';
        setDatasetValue(removeBtn, 'action', 'data-action', 'remove');
        setDatasetValue(removeBtn, 'speciesId', 'data-species-id', member.speciesId);
        removeBtn.disabled =
          isPreview || isSoleMember || readBaseCampHandler(handlers, 'onToggleStarter') === undefined;
        if (isSoleMember) {
          removeBtn.title = '至少保留 1 只夜兽出征';
        }
        const speciesId = member.speciesId;
        const onRemove = (): void => {
          if (destroyed || removeBtn.disabled) return;
          callBaseCampHandler(handlers, 'onToggleStarter', speciesId);
        };
        removeBtn.addEventListener('click', onRemove);
        squadCleanupFns.push(() => removeBtn.removeEventListener('click', onRemove));
        actions.appendChild(removeBtn);

        slotEl.appendChild(actions);
        squadSlotsEl.appendChild(slotEl);
      } else {
        const emptySlot = createEl('div', 'nc-basecamp-slot nc-basecamp-slot--empty');
        setDatasetValue(emptySlot, 'slotNumber', 'data-slot-number', String(slotNumber));
        emptySlot.appendChild(createEl('span', 'nc-basecamp-slot-badge', roleLabel));
        emptySlot.appendChild(
          createEl('span', 'nc-basecamp-slot-empty-text', '空位 · 从右侧可选夜兽点选入队'),
        );
        squadSlotsEl.appendChild(emptySlot);
      }
    }

    // Prune stale-DPR / orphaned portrait canvases (and keep detached valid-DPR portraits parentless)
    for (const [key, entry] of squadPortraitCache) {
      if (!activePortraitKeys.has(key)) {
        detachNode(entry.canvas);
        if (entry.dpr !== dpr || !livePortraitKeys.has(key)) {
          disposeCachedCanvas(entry.canvas);
          squadPortraitCache.delete(key);
        }
      }
    }
    // Prune all unused or stale-DPR emblem canvases immediately
    for (const [key, entry] of squadEmblemCache) {
      if (!activeEmblemKeys.has(key)) {
        disposeCachedCanvas(entry.canvas);
        squadEmblemCache.delete(key);
      }
    }

    // Squad coverage summary (non-breaking clan/element tokens prevent mid-word CJK splits)
    if (selectedOptions.length === 0) {
      synergyEl.textContent = '当前阵容为空 · 至少编入 1 只夜兽方可出征';
      synergyEl.title = synergyEl.textContent;
    } else {
      const elements: ElementId[] = [];
      const clans: ClanId[] = [];
      const clanCounts = new Map<ClanId, number>();
      for (const m of selectedOptions) {
        const safeEl = resolveSafeElementId(m.element);
        if (safeEl !== null && !elements.includes(safeEl)) {
          elements.push(safeEl);
        }
        const safeCl = resolveSafeClanId(m.clan);
        if (safeCl !== null) {
          if (!clans.includes(safeCl)) {
            clans.push(safeCl);
          }
          clanCounts.set(safeCl, (clanCounts.get(safeCl) ?? 0) + 1);
        }
      }
      const elSummary =
        elements.length > 0 ? elements.map((e) => getSafeElementLabel(e)).join(' / ') : '未知';
      const clanSummary =
        clans.length > 0
          ? clans.map((c) => getSafeClanMeta(c).name.replace('族', '')).join(' / ')
          : '未知';
      const pairedClans: string[] = [];
      for (const [clan, count] of clanCounts) {
        if (count >= 2) {
          pairedClans.push(`${getSafeClanMeta(clan).name}×${count}`);
        }
      }
      const resonanceHint =
        pairedClans.length > 0 ? ` · 同族结契加成（${pairedClans.join('、')}）` : '';
      const synergyText = `五行覆盖：${elSummary}（${elements.length}/5） · 族系：${clanSummary}${resonanceHint}`;
      synergyEl.textContent = '';
      synergyEl.title = synergyText;
      synergyEl.appendChild(
        createEl('span', 'nc-nowrap-token', `五行覆盖：${elSummary}（${elements.length}/5）`),
      );
      synergyEl.appendChild(createEl('span', undefined, ' · '));
      if (clans.length === 0) {
        synergyEl.appendChild(createEl('span', 'nc-nowrap-token', '族系：未知'));
      } else {
        for (let i = 0; i < clans.length; i += 1) {
          if (i > 0) {
            synergyEl.appendChild(createEl('span', undefined, ' / '));
          }
          const clanShort = getSafeClanMeta(clans[i]!).name.replace('族', '');
          synergyEl.appendChild(
            createEl('span', 'nc-nowrap-token', i === 0 ? `族系：${clanShort}` : clanShort),
          );
        }
      }
      if (pairedClans.length > 0) {
        synergyEl.appendChild(createEl('span', undefined, ' · '));
        synergyEl.appendChild(
          createEl('span', 'nc-nowrap-token', `同族结契加成（${pairedClans.join('、')}）`),
        );
      }
    }
  }

  function renderLoadout(view: BaseCampView, isPreview: boolean): boolean {
    const viewRec = view as unknown as Record<string, unknown>;
    const relics: NonNullable<BaseCampView['startingRelicOptions']>[number][] = [];
    const rawRelics = safeProp(viewRec, 'startingRelicOptions');
    if (isSafeArray(rawRelics)) {
      const relicLimit = safeBoundedLength(rawRelics, MAX_BASECAMP_RELIC_OPTIONS);
      for (let i = 0; i < relicLimit; i += 1) {
        if (!safeHasOwnIndex(rawRelics, i)) {
          continue;
        }
        let r: unknown;
        try {
          r = rawRelics[i];
        } catch {
          continue;
        }
        if (isSafeRecord(r)) {
          const rId = safeProp(r, 'id');
          if (typeof rId === 'string' && rId.length > 0) {
            const rName = safeProp(r, 'name');
            const rUpside = safeProp(r, 'upside');
            const rDownside = safeProp(r, 'downside');
            const rUnlocked = Boolean(safeProp(r, 'unlocked'));
            const rSelected = Boolean(safeProp(r, 'selected'));
            const rCond = safeProp(r, 'conditionLabel');
            const rProg = safeProp(r, 'progressLabel');
            relics.push({
              id: rId,
              name: typeof rName === 'string' ? rName : '',
              upside: typeof rUpside === 'string' ? rUpside : '',
              downside: typeof rDownside === 'string' ? rDownside : '',
              unlocked: rUnlocked,
              selected: rSelected,
              ...(typeof rCond === 'string' ? { conditionLabel: rCond } : {}),
              ...(typeof rProg === 'string' ? { progressLabel: rProg } : {}),
            } as NonNullable<BaseCampView['startingRelicOptions']>[number]);
          }
        }
      }
    }
    const diffs: NonNullable<BaseCampView['difficultyOptions']>[number][] = [];
    const rawDiffs = safeProp(viewRec, 'difficultyOptions');
    if (isSafeArray(rawDiffs)) {
      const diffLimit = safeBoundedLength(rawDiffs, MAX_BASECAMP_DIFFICULTY_OPTIONS);
      for (let i = 0; i < diffLimit; i += 1) {
        if (!safeHasOwnIndex(rawDiffs, i)) {
          continue;
        }
        let d: unknown;
        try {
          d = rawDiffs[i];
        } catch {
          continue;
        }
        if (isSafeRecord(d)) {
          const dId = safeProp(d, 'id');
          if (typeof dId === 'string' && dId.length > 0) {
            const dName = safeProp(d, 'name');
            const dDesc = safeProp(d, 'description');
            const dBadge = safeProp(d, 'badgeLabel');
            const dUnlocked = Boolean(safeProp(d, 'unlocked'));
            const dSelected = Boolean(safeProp(d, 'selected'));
            const dCond = safeProp(d, 'conditionLabel');
            const dProg = safeProp(d, 'progressLabel');
            diffs.push({
              id: dId as NonNullable<BaseCampView['difficultyOptions']>[number]['id'],
              name: typeof dName === 'string' ? dName : '',
              description: typeof dDesc === 'string' ? dDesc : '',
              ...(typeof dBadge === 'string' ? { badgeLabel: dBadge } : {}),
              unlocked: dUnlocked,
              selected: dSelected,
              ...(typeof dCond === 'string' ? { conditionLabel: dCond } : {}),
              ...(typeof dProg === 'string' ? { progressLabel: dProg } : {}),
            } as NonNullable<BaseCampView['difficultyOptions']>[number]);
          }
        }
      }
    }
    const masteryByDiff = new Map<string, DifficultyMasteryItem>();
    const rawChronicle = safeProp(viewRec, 'chronicle');
    const rawDiffSummaries = isSafeRecord(rawChronicle)
      ? safeProp(rawChronicle, 'difficulties')
      : null;
    if (isSafeArray(rawDiffSummaries)) {
      const masteryLimit = safeBoundedLength(rawDiffSummaries, MAX_BASECAMP_MASTERY_ITEMS);
      for (let i = 0; i < masteryLimit; i += 1) {
        if (!safeHasOwnIndex(rawDiffSummaries, i)) {
          continue;
        }
        let item: unknown;
        try {
          item = rawDiffSummaries[i];
        } catch {
          continue;
        }
        if (isSafeRecord(item)) {
          const itemDiff = safeProp(item, 'difficulty');
          if (typeof itemDiff === 'string' && itemDiff.length > 0) {
            const rawFastest = safeProp(item, 'fastestVictoryTurns');
            masteryByDiff.set(itemDiff, {
              difficulty: itemDiff as DifficultyMasteryItem['difficulty'],
              unlocked: Boolean(safeProp(item, 'unlocked')),
              cleared: Boolean(safeProp(item, 'cleared')),
              runs: safeInt(safeProp(item, 'runs') as number, 0),
              victories: safeInt(safeProp(item, 'victories') as number, 0),
              winRateBp: safeInt(safeProp(item, 'winRateBp') as number, 0),
              currentStreak: safeInt(safeProp(item, 'currentStreak') as number, 0),
              bestStreak: safeInt(safeProp(item, 'bestStreak') as number, 0),
              bestFloor: safeInt(safeProp(item, 'bestFloor') as number, 0),
              fastestVictoryTurns:
                typeof rawFastest === 'number' && Number.isFinite(rawFastest) ? rawFastest : null,
            });
          }
        }
      }
    }
    const rawSelectedRelicId = safeProp(viewRec, 'selectedStartingRelicId');
    const safeSelectedRelicId = typeof rawSelectedRelicId === 'string' ? rawSelectedRelicId : '';
    const rawSelectedDiffId = safeProp(viewRec, 'selectedDifficultyId');
    const safeSelectedDiffId = typeof rawSelectedDiffId === 'string' ? rawSelectedDiffId : 'standard';
    let sig = `${isPreview ? '1' : '0'}${SIG_FIELD}${safeSelectedRelicId}${SIG_FIELD}${safeSelectedDiffId}${SIG_GROUP}${relics.length}`;
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      sig +=
        `${SIG_RECORD}${r.id}${SIG_FIELD}${r.name}${SIG_FIELD}${r.upside}${SIG_FIELD}${r.downside}` +
        `${SIG_FIELD}${r.unlocked ? '1' : '0'}${SIG_FIELD}${r.selected ? '1' : '0'}` +
        `${SIG_FIELD}${r.conditionLabel ?? ''}${SIG_FIELD}${r.progressLabel ?? ''}`;
    }
    sig += `${SIG_GROUP}${diffs.length}`;
    for (let i = 0; i < diffs.length; i += 1) {
      const d = diffs[i]!;
      const m = masteryByDiff.get(d.id);
      const masterySig = m
        ? `${m.cleared ? '1' : '0'}:${m.runs}:${m.victories}:${m.winRateBp}:${m.bestStreak}:${m.bestFloor}:${m.fastestVictoryTurns ?? ''}`
        : '';
      sig +=
        `${SIG_RECORD}${d.id}${SIG_FIELD}${d.name}${SIG_FIELD}${d.description}` +
        `${SIG_FIELD}${d.badgeLabel ?? ''}${SIG_FIELD}${d.unlocked ? '1' : '0'}` +
        `${SIG_FIELD}${d.selected ? '1' : '0'}${SIG_FIELD}${d.conditionLabel ?? ''}` +
        `${SIG_FIELD}${d.progressLabel ?? ''}${SIG_FIELD}${masterySig}`;
    }
    if (sig === lastLoadoutSignature) {
      return false;
    }
    lastLoadoutSignature = sig;
    runCleanup(loadoutCleanupFns);
    clearLoadoutRelicRefs();
    clearElementChildren(loadoutSectionEl);

    if (relics.length === 0 && diffs.length === 0) {
      loadoutSectionEl.hidden = true;
      return true;
    }
    loadoutSectionEl.hidden = false;

    interface LoadoutDetailLine {
      readonly text: string;
      readonly tone?: 'summary' | 'upside' | 'downside' | 'hint';
    }
    interface LoadoutDetailContent {
      readonly lines: readonly LoadoutDetailLine[];
      readonly tooltip: string;
    }

    const makeDetailContent = (lines: readonly LoadoutDetailLine[]): LoadoutDetailContent => ({
      lines,
      tooltip: lines.map((line) => line.text).join('\n'),
    });

    // R69-B9K (16781 R147 #5): Pure linear O(N) scanner softening verbose clamp-range parentheticals
    // (>=16 chars or containing '钳制') into `.nc-basecamp-detail-note` while keeping 100% verbatim textContent.
    // R69-B9L (16781 R149 #2 + [R166-R2-1]): Keep signed/range numerals (e.g. -2–+3, -100%–+100%) intact in strict O(N)
    const appendWithNoWrapRanges = (parent: HTMLElement, seg: string): void => {
      if (seg.length > MAX_BASECAMP_RANGE_SCAN_LEN) {
        parent.textContent = seg;
        return;
      }
      NO_WRAP_RANGE_RE.lastIndex = 0;
      let pos = 0;
      let matchCount = 0;
      let m: RegExpExecArray | null;
      while ((m = NO_WRAP_RANGE_RE.exec(seg)) !== null) {
        if (matchCount >= MAX_BASECAMP_RANGE_SPANS) {
          break;
        }
        matchCount += 1;
        if (m.index > pos) {
          parent.appendChild(createEl('span', undefined, seg.slice(pos, m.index)));
        }
        parent.appendChild(createEl('span', 'nc-num-range', m[0]));
        pos = m.index + m[0].length;
      }
      if (pos === 0) {
        parent.textContent = seg;
      } else if (pos < seg.length) {
        parent.appendChild(createEl('span', undefined, seg.slice(pos)));
      }
    };

    const appendLoadoutDetailLineText = (
      targetEl: HTMLElement,
      text: string,
      softenClampNotes: boolean,
    ): void => {
      if (text.length > MAX_BASECAMP_RANGE_SCAN_LEN) {
        targetEl.textContent = text;
        return;
      }
      if (!softenClampNotes || text.indexOf('（') < 0) {
        appendWithNoWrapRanges(targetEl, text);
        return;
      }
      const openStack: number[] = [];
      const intervals: Array<{ readonly start: number; readonly end: number }> = [];
      for (let i = 0; i < text.length; i += 1) {
        const ch = text.charCodeAt(i);
        if (ch === 0xff08 /* （ */) {
          openStack.push(i);
        } else if (ch === 0xff09 /* ） */ && openStack.length > 0) {
          const start = openStack.pop()!;
          const clause = text.slice(start, i + 1);
          if (start > 0 && (clause.length >= 16 || clause.includes('钳制'))) {
            while (intervals.length > 0 && intervals[intervals.length - 1]!.start > start) {
              intervals.pop();
            }
            intervals.push({ start, end: i });
          }
        }
      }
      if (intervals.length === 0) {
        appendWithNoWrapRanges(targetEl, text);
        return;
      }
      let cursor = 0;
      for (let i = 0; i < intervals.length; i += 1) {
        const iv = intervals[i]!;
        if (iv.start > cursor) {
          const plainSpan = createEl('span');
          appendWithNoWrapRanges(plainSpan, text.slice(cursor, iv.start));
          targetEl.appendChild(plainSpan);
        }
        const noteSpan = createEl('span', 'nc-basecamp-detail-note');
        appendWithNoWrapRanges(noteSpan, text.slice(iv.start, iv.end + 1));
        targetEl.appendChild(noteSpan);
        cursor = iv.end + 1;
      }
      if (cursor < text.length) {
        const tailSpan = createEl('span');
        appendWithNoWrapRanges(tailSpan, text.slice(cursor));
        targetEl.appendChild(tailSpan);
      }
    };

    const selectedDiff = diffs.find((d) => d.selected) ?? diffs[0] ?? null;
    const selectedRelic = relics.find((r) => r.selected) ?? null;
    const unlockedRelicCount = relics.reduce((acc, r) => acc + (r.unlocked ? 1 : 0), 0);
    const defaultDetail: LoadoutDetailContent = (() => {
      if (selectedRelic !== null) {
        const diffSummary =
          selectedDiff !== null
            ? `${selectedDiff.name}${selectedDiff.badgeLabel ? `（${selectedDiff.badgeLabel}）` : ''} · 遗物：${selectedRelic.name}`
            : `开局遗物：${selectedRelic.name}`;
        return makeDetailContent([
          { text: diffSummary, tone: 'summary' },
          { text: `▲ 增益：${selectedRelic.upside}`, tone: 'upside' },
          { text: `▼ 代价：${selectedRelic.downside}`, tone: 'downside' },
        ]);
      }
      if (selectedDiff !== null) {
        const idleLines: LoadoutDetailLine[] = [
          { text: `${selectedDiff.name}：${selectedDiff.description}`, tone: 'summary' },
        ];
        if (relics.length > 0) {
          idleLines.push({
            text: `开局遗物：未携行（已解锁 ${unlockedRelicCount}/${relics.length}）· 悬停或点击上方词签可预览增益、代价与解锁进度`,
            tone: 'hint',
          });
        }
        return makeDetailContent(idleLines);
      }
      return makeDetailContent([{ text: '点击或聚焦难度与开局遗物，可查看效果与解锁条件' }]);
    })();

    const detailEl = createEl(
      'div',
      'nc-basecamp-loadout-detail nc-basecamp-loadout-detail--structured',
    );
    detailEl.setAttribute('role', 'status');
    detailEl.setAttribute('aria-live', 'polite');
    let pinnedDetail: LoadoutDetailContent | null = null;

    const setDetailContent = (content: LoadoutDetailContent, lockedTone = false): void => {
      detailEl.textContent = '';
      clearElementChildren(detailEl);
      for (let i = 0; i < content.lines.length; i += 1) {
        const line = content.lines[i]!;
        const lineClass =
          line.tone !== undefined
            ? `nc-basecamp-loadout-detail-line nc-basecamp-loadout-detail-line--${line.tone}`
            : 'nc-basecamp-loadout-detail-line';
        const lineEl = createEl('span', lineClass);
        appendLoadoutDetailLineText(
          lineEl,
          line.text,
          line.tone === 'upside' || line.tone === 'downside',
        );
        detailEl.appendChild(lineEl);
      }
      detailEl.title = content.tooltip;
      toggleClass(detailEl, 'nc-basecamp-loadout-detail--locked', lockedTone);
    };

    const restoreDefaultDetail = (): void => {
      if (pinnedDetail !== null) {
        setDetailContent(pinnedDetail, true);
      } else {
        setDetailContent(defaultDetail, false);
      }
    };

    setDetailContent(defaultDetail, false);

    if (diffs.length > 0) {
      const group = createEl('div', 'nc-basecamp-loadout-group nc-basecamp-loadout-group--difficulty');
      group.appendChild(createEl('span', 'nc-basecamp-loadout-label', '夜行难度'));
      const chips = createEl('div', 'nc-basecamp-loadout-chips nc-basecamp-loadout-chips--difficulty');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', '夜行难度选择');
      for (const diff of diffs) {
        const label = diff.unlocked
          ? diff.name
          : `◇ ${diff.name}${diff.progressLabel ? ` (${diff.progressLabel})` : ''}`;
        const cls = [
          'nc-btn',
          'nc-basecamp-loadout-chip',
          diff.selected ? 'nc-basecamp-loadout-chip--selected' : '',
          !diff.unlocked ? 'nc-basecamp-loadout-chip--locked' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const btn = createEl('button', cls, label);
        btn.type = 'button';
        setDatasetValue(btn, 'difficultyId', 'data-difficulty-id', diff.id);
        btn.setAttribute('aria-pressed', String(diff.selected));
        const baseInfoText = diff.unlocked
          ? `${diff.name}：${diff.description}`
          : `未解锁 · ${diff.name}：${diff.conditionLabel}${diff.progressLabel ? `（${diff.progressLabel}）` : ''}`;
        const masteryHint = diff.unlocked
          ? formatDifficultyMasteryHint(masteryByDiff.get(diff.id))
          : null;
        const infoText = masteryHint !== null ? `${baseInfoText}｜${masteryHint}` : baseInfoText;
        const infoDetail = makeDetailContent(
          masteryHint !== null
            ? [
                { text: baseInfoText, tone: 'summary' },
                { text: `夜行专精：${masteryHint}`, tone: 'upside' },
              ]
            : [{ text: baseInfoText, tone: diff.unlocked ? 'summary' : undefined }],
        );
        btn.title = infoText;
        const canSelect =
          diff.unlocked && !isPreview && readBaseCampHandler(handlers, 'onSelectDifficulty') !== undefined;
        if (!diff.unlocked) {
          btn.disabled = false;
          btn.setAttribute('aria-disabled', 'true');
        } else {
          btn.disabled = !canSelect;
          if (!canSelect) {
            btn.setAttribute('aria-disabled', 'true');
          }
        }
        const diffId = diff.id;
        const onInspect = (): void => {
          if (destroyed) return;
          setDetailContent(infoDetail, !diff.unlocked);
        };
        const onLeave = (): void => {
          if (destroyed) return;
          restoreDefaultDetail();
        };
        const onPickDiff = (): void => {
          if (destroyed) return;
          if (!diff.unlocked) {
            pinnedDetail = infoDetail;
            setDetailContent(infoDetail, true);
            callBaseCampHandler(handlers, 'onUiSound', 'focus');
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          callBaseCampHandler(handlers, 'onSelectDifficulty', diffId);
        };
        btn.addEventListener('mouseenter', onInspect);
        btn.addEventListener('focus', onInspect);
        btn.addEventListener('mouseleave', onLeave);
        btn.addEventListener('blur', onLeave);
        btn.addEventListener('click', onPickDiff);
        loadoutCleanupFns.push(() => {
          btn.removeEventListener('mouseenter', onInspect);
          btn.removeEventListener('focus', onInspect);
          btn.removeEventListener('mouseleave', onLeave);
          btn.removeEventListener('blur', onLeave);
          btn.removeEventListener('click', onPickDiff);
        });
        chips.appendChild(btn);
      }
      group.appendChild(chips);
      loadoutSectionEl.appendChild(group);
    }

    if (relics.length > 0) {
      const totalRelicCount = relics.length;
      let unlockedRelicCount = 0;
      for (let i = 0; i < relics.length; i += 1) {
        if (relics[i]!.unlocked) {
          unlockedRelicCount += 1;
        }
      }
      const hasScrollHint = totalRelicCount > 6;
      const relicHeaderText = hasScrollHint
        ? `开局遗物（已解锁 ${unlockedRelicCount}/${totalRelicCount} · 可选 1 件 · 可下滑）`
        : `开局遗物（已解锁 ${unlockedRelicCount}/${totalRelicCount} · 可选 1 件）`;
      const group = createEl('div', 'nc-basecamp-loadout-group nc-basecamp-loadout-group--relics');
      const relicLabelEl = createEl('span', 'nc-basecamp-loadout-label', relicHeaderText);
      relicLabelEl.title = hasScrollHint
        ? `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行；下方列表可上下滑动查看全部遗物。`
        : `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行。`;
      group.appendChild(relicLabelEl);
      const chips = createEl('div', 'nc-basecamp-loadout-chips nc-basecamp-loadout-chips--relics');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', '开局遗物选择');
      loadoutRelicLabelEl = relicLabelEl;
      loadoutRelicChipsEl = chips;
      loadoutRelicUnlockedCount = unlockedRelicCount;
      loadoutRelicTotalCount = totalRelicCount;

      const noneSelected = safeSelectedRelicId.length === 0;
      const noneBtn = createEl(
        'button',
        `nc-btn nc-basecamp-loadout-chip${noneSelected ? ' nc-basecamp-loadout-chip--selected' : ''}`,
        '轻装无遗物',
      );
      noneBtn.type = 'button';
      setDatasetValue(noneBtn, 'relicId', 'data-relic-id', '');
      noneBtn.setAttribute('aria-pressed', String(noneSelected));
      const noneInfo = '轻装无遗物：不携带开局遗物，规避一切遗物代价词条。';
      const noneDetail = makeDetailContent([{ text: noneInfo, tone: 'summary' }]);
      noneBtn.title = noneInfo;
      noneBtn.disabled = isPreview || readBaseCampHandler(handlers, 'onSelectStartingRelic') === undefined;
      const onInspectNone = (): void => {
        if (destroyed) return;
        setDetailContent(noneDetail, false);
      };
      const onLeaveNone = (): void => {
        if (destroyed) return;
        restoreDefaultDetail();
      };
      const onPickNone = (): void => {
        if (destroyed || noneBtn.disabled) return;
        pinnedDetail = null;
        callBaseCampHandler(handlers, 'onSelectStartingRelic', null);
      };
      noneBtn.addEventListener('mouseenter', onInspectNone);
      noneBtn.addEventListener('focus', onInspectNone);
      noneBtn.addEventListener('mouseleave', onLeaveNone);
      noneBtn.addEventListener('blur', onLeaveNone);
      noneBtn.addEventListener('click', onPickNone);
      loadoutCleanupFns.push(() => {
        noneBtn.removeEventListener('mouseenter', onInspectNone);
        noneBtn.removeEventListener('focus', onInspectNone);
        noneBtn.removeEventListener('mouseleave', onLeaveNone);
        noneBtn.removeEventListener('blur', onLeaveNone);
        noneBtn.removeEventListener('click', onPickNone);
      });
      chips.appendChild(noneBtn);

      for (const relic of relics) {
        const label = relic.unlocked
          ? relic.name
          : `◇ ${relic.name}${relic.progressLabel ? ` (${relic.progressLabel})` : ''}`;
        const cls = [
          'nc-btn',
          'nc-basecamp-loadout-chip',
          relic.selected ? 'nc-basecamp-loadout-chip--selected' : '',
          !relic.unlocked ? 'nc-basecamp-loadout-chip--locked' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const btn = createEl('button', cls, label);
        btn.type = 'button';
        setDatasetValue(btn, 'relicId', 'data-relic-id', relic.id);
        btn.setAttribute('aria-pressed', String(relic.selected));
        const infoDetail = relic.unlocked
          ? makeDetailContent([
              { text: `开局遗物 · ${relic.name}`, tone: 'summary' },
              { text: `▲ 增益：${relic.upside}`, tone: 'upside' },
              { text: `▼ 代价：${relic.downside}`, tone: 'downside' },
            ])
          : makeDetailContent([
              {
                text: `未解锁 · ${relic.name}：${relic.conditionLabel}${relic.progressLabel ? `（${relic.progressLabel}）` : ''}`,
              },
            ]);
        btn.title = infoDetail.tooltip;
        const canSelect =
          relic.unlocked && !isPreview && readBaseCampHandler(handlers, 'onSelectStartingRelic') !== undefined;
        if (!relic.unlocked) {
          btn.disabled = false;
          btn.setAttribute('aria-disabled', 'true');
        } else {
          btn.disabled = !canSelect;
          if (!canSelect) {
            btn.setAttribute('aria-disabled', 'true');
          }
        }
        const relicId = relic.id;
        const onInspect = (): void => {
          if (destroyed) return;
          setDetailContent(infoDetail, !relic.unlocked);
        };
        const onLeave = (): void => {
          if (destroyed) return;
          restoreDefaultDetail();
        };
        const onPickRelic = (): void => {
          if (destroyed) return;
          if (!relic.unlocked) {
            pinnedDetail = infoDetail;
            setDetailContent(infoDetail, true);
            callBaseCampHandler(handlers, 'onUiSound', 'focus');
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          callBaseCampHandler(handlers, 'onSelectStartingRelic', relic.selected ? null : relicId);
        };
        btn.addEventListener('mouseenter', onInspect);
        btn.addEventListener('focus', onInspect);
        btn.addEventListener('mouseleave', onLeave);
        btn.addEventListener('blur', onLeave);
        btn.addEventListener('click', onPickRelic);
        loadoutCleanupFns.push(() => {
          btn.removeEventListener('mouseenter', onInspect);
          btn.removeEventListener('focus', onInspect);
          btn.removeEventListener('mouseleave', onLeave);
          btn.removeEventListener('blur', onLeave);
          btn.removeEventListener('click', onPickRelic);
        });
        chips.appendChild(btn);
      }
      group.appendChild(chips);
      loadoutSectionEl.appendChild(group);
    }

    loadoutSectionEl.appendChild(detailEl);
    return true;
  }

  // =========================================================================
  // Right Column: Filterable Roster Grid & Unlock Conditions
  // =========================================================================
  function getOrCreateLockedRosterCard(
    starter: BaseCampStarterOptionView,
    dpr: number,
  ): LockedRosterCardEntry {
    const cacheKey = `${starter.speciesId}:locked`;
    const oppositeKey = `${starter.speciesId}:interactive`;
    const staleOpposite = rosterCardCache.get(oppositeKey);
    if (staleOpposite) {
      disposeRosterCardEntry(staleOpposite);
      rosterCardCache.delete(oppositeKey);
    }

    const portraitKey = `${starter.clan}:${starter.element}:${starter.rarity}:${starter.discovered ? 'seen' : 'unseen'}:${dpr}`;
    const existing = rosterCardCache.get(cacheKey);
    if (existing && existing.kind === 'locked') {
      if (existing.dpr !== dpr || existing.portraitKey !== portraitKey) {
        drawStarterPortrait(existing.portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, true);
        existing.dpr = dpr;
        existing.portraitKey = portraitKey;
      }
      return existing;
    }

    const card = createEl('div', 'nc-starter-card nc-starter-card--locked');
    card.setAttribute('aria-disabled', 'true');
    setDatasetValue(card, 'speciesId', 'data-species-id', starter.speciesId);
    setDatasetValue(card, 'starterState', 'data-starter-state', 'locked');

    const topRow = createEl('div', 'nc-starter-card-top');
    topRow.appendChild(createEl('span', 'nc-starter-badge nc-starter-badge--locked', '◇ 未解锁'));
    const habitatEl = createEl('span', 'nc-starter-habitat', starter.habitatLabel);
    topRow.appendChild(habitatEl);
    card.appendChild(topRow);

    const bodyRow = createEl('div', 'nc-starter-card-main');
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon nc-starter-portrait');
    drawStarterPortrait(portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, true);
    bodyRow.appendChild(portraitCanvas);

    const info = createEl('div', 'nc-starter-info');
    const nameEl = createEl('strong', 'nc-starter-name', '');
    const metaEl = createEl('span', 'nc-starter-meta', '');
    info.appendChild(nameEl);
    info.appendChild(metaEl);
    bodyRow.appendChild(info);
    card.appendChild(bodyRow);

    const lockBox = createEl('div', 'nc-starter-lock-reason');
    const lockTextEl = createEl('span', 'nc-starter-lock-text', '');
    lockBox.appendChild(lockTextEl);
    card.appendChild(lockBox);

    const entry: LockedRosterCardEntry = {
      kind: 'locked',
      speciesId: starter.speciesId,
      el: card,
      habitatEl,
      portraitCanvas,
      dpr,
      portraitKey,
      nameEl,
      metaEl,
      lockBox,
      lockTextEl,
      lockProgressEl: null,
    };
    rosterCardCache.set(cacheKey, entry);
    return entry;
  }

  function getOrCreateInteractiveRosterCard(
    starter: BaseCampStarterOptionView,
    dpr: number,
  ): InteractiveRosterCardEntry {
    const cacheKey = `${starter.speciesId}:interactive`;
    const oppositeKey = `${starter.speciesId}:locked`;
    const staleOpposite = rosterCardCache.get(oppositeKey);
    if (staleOpposite) {
      disposeRosterCardEntry(staleOpposite);
      rosterCardCache.delete(oppositeKey);
    }

    const portraitKey = `${starter.clan}:${starter.element}:${starter.rarity}:${dpr}`;
    const existing = rosterCardCache.get(cacheKey);
    if (existing && existing.kind === 'interactive') {
      if (existing.dpr !== dpr || existing.portraitKey !== portraitKey) {
        drawStarterPortrait(existing.portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, false);
        existing.dpr = dpr;
        existing.portraitKey = portraitKey;
      }
      return existing;
    }

    const btn = createEl('button', 'nc-starter-card');
    btn.type = 'button';
    setDatasetValue(btn, 'speciesId', 'data-species-id', starter.speciesId);

    const topRow = createEl('div', 'nc-starter-card-top');
    const badgeEl = createEl('span', 'nc-starter-badge', '');
    const habitatEl = createEl('span', 'nc-starter-habitat', starter.habitatLabel);
    topRow.appendChild(badgeEl);
    topRow.appendChild(habitatEl);
    btn.appendChild(topRow);

    const bodyRow = createEl('div', 'nc-starter-card-main');
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon nc-starter-portrait');
    drawStarterPortrait(portraitCanvas, starter, ROSTER_PORTRAIT_CSS_SIZE, false);
    bodyRow.appendChild(portraitCanvas);

    const info = createEl('div', 'nc-starter-info');
    const nameEl = createEl('strong', 'nc-starter-name', starter.name);
    const metaEl = createEl('span', 'nc-starter-meta', '');
    const statsEl = createEl('span', 'nc-starter-stats nc-num', '');
    info.appendChild(nameEl);
    info.appendChild(metaEl);
    info.appendChild(statsEl);
    bodyRow.appendChild(info);
    btn.appendChild(bodyRow);

    const actionHintEl = createEl('div', 'nc-starter-action-hint', '');
    btn.appendChild(actionHintEl);

    const speciesId = starter.speciesId;
    const onCardClick = (): void => {
      if (destroyed || btn.disabled || currentIsPreview) {
        return;
      }
      const toggle = readBaseCampHandler(handlers, 'onToggleStarter');
      const swap = readBaseCampHandler(handlers, 'onSwapStarter');
      if (currentView !== null) {
        const maxParty = safeInt(
          safeProp(currentView as unknown as Record<string, unknown>, 'maxPartySize') as number,
          1,
          3,
        );
        const visibleSelectedIds = resolveVisibleSelectedStarterIds(currentView);
        const alreadySelected = visibleSelectedIds.includes(speciesId);
        if (!alreadySelected && visibleSelectedIds.length >= maxParty) {
          const removeId = visibleSelectedIds[visibleSelectedIds.length - 1];
          if (removeId !== undefined && removeId !== speciesId) {
            if (swap !== undefined) {
              Reflect.apply(swap, handlers, [removeId, speciesId]);
              return;
            }
            if (toggle !== undefined) {
              Reflect.apply(toggle, handlers, [removeId]);
              if (!destroyed && openState && !currentIsPreview) {
                Reflect.apply(toggle, handlers, [speciesId]);
              }
            }
            return;
          }
        }
      }
      if (toggle !== undefined) {
        Reflect.apply(toggle, handlers, [speciesId]);
      }
    };
    btn.addEventListener('click', onCardClick);

    const entry: InteractiveRosterCardEntry = {
      kind: 'interactive',
      speciesId,
      el: btn,
      badgeEl,
      habitatEl,
      portraitCanvas,
      dpr,
      portraitKey,
      nameEl,
      metaEl,
      statsEl,
      actionHintEl,
      dispose: () => btn.removeEventListener('click', onCardClick),
    };
    rosterCardCache.set(cacheKey, entry);
    return entry;
  }

  function renderRoster(
    view: BaseCampView,
    isPreview: boolean,
    precomputedStarters?: readonly BaseCampStarterOptionView[],
    precomputedVisibleSelectedIds?: readonly string[],
    deferScrollCue = false,
    preUnlockedCount?: number,
    preLockedCount?: number,
  ): boolean {
    const dpr = getHiDpiRatio();
    const starters = precomputedStarters ?? safeStarters(view);
    const visibleSelectedIds =
      precomputedVisibleSelectedIds ?? resolveVisibleSelectedStarterIds(view, starters);
    const nextSig = computeRosterSignature(
      view,
      availabilityFilter,
      clanFilter,
      isPreview,
      dpr,
      starters,
      visibleSelectedIds,
      preUnlockedCount,
      preLockedCount,
    );
    if (nextSig === lastRosterSignature) {
      return false;
    }
    lastRosterSignature = nextSig;

    // Prune cached roster cards for species no longer present in the active snapshot
    if (rosterCardCache.size > 0) {
      const liveSpeciesIds = new Set<string>();
      for (const s of starters) {
        liveSpeciesIds.add(s.speciesId);
      }
      for (const [key, entry] of rosterCardCache) {
        if (!liveSpeciesIds.has(entry.speciesId)) {
          disposeRosterCardEntry(entry);
          rosterCardCache.delete(key);
        }
      }
    }

    const maxParty = safeInt(
    safeProp(view as unknown as Record<string, unknown>, 'maxPartySize') as number,
    1,
    3,
  );
    const isSquadFull = visibleSelectedIds.length >= maxParty;
    const lastSelectedId =
      isSquadFull && visibleSelectedIds.length > 0
        ? visibleSelectedIds[visibleSelectedIds.length - 1]
        : undefined;
    const lastSelectedStarter =
      lastSelectedId !== undefined
        ? starters.find((s) => s.speciesId === lastSelectedId)
        : undefined;
    const lastSlotNum = visibleSelectedIds.length;
    const lastSelectedName = boundedBaseCampTrim(safeString(lastSelectedStarter?.name), 128);
    const quickSwapHint =
      lastSelectedName.length > 0
        ? `点击替换 [${lastSlotNum}] ${lastSelectedName}`
        : '点击替换末位后排';

    const filtered = starters.filter((starter) => {
      if (availabilityFilter === 'unlocked' && starter.state === 'locked') {
        return false;
      }
      if (availabilityFilter === 'locked' && starter.state !== 'locked') {
        return false;
      }
      if (clanFilter !== 'all' && starter.clan !== clanFilter) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      for (const entry of rosterCardCache.values()) {
        if (entry.dpr !== dpr) {
          entry.portraitCanvas.width = 0;
          entry.portraitCanvas.height = 0;
          entry.dpr = 0;
          entry.portraitKey = '';
        }
      }
      if (emptyRosterEl === null) {
        emptyRosterEl = createEl(
          'div',
          'nc-basecamp-empty',
          '当前筛选条件下暂无夜兽，请切换状态或族系标签。',
        );
      }
      reconcileChildren(rosterGridEl, [emptyRosterEl]);
      if (!deferScrollCue) {
        queueRosterScrollCue();
      }
      return true;
    }

    const desiredNodes: HTMLElement[] = [];
    const activeRosterEntries = new Set<CachedRosterCardEntry>();

    for (const starter of filtered) {
      if (starter.state === 'locked') {
        const entry = getOrCreateLockedRosterCard(starter, dpr);
        activeRosterEntries.add(entry);
        const lockCond = safeString(starter.unlockConditionLabel);
        const rawLockProgress = safeProp(
          starter as unknown as Record<string, unknown>,
          'unlockProgressLabel',
        );
        const lockProgress =
          typeof rawLockProgress === 'string' && rawLockProgress.length > 0
            ? rawLockProgress
            : null;
        const habitatLabel = safeString(starter.habitatLabel);
        const starterRole = safeString(starter.roleLabel);
        const starterName = safeString(starter.name, starter.speciesId);
        const fullTitle = lockProgress ? `${lockCond}（${lockProgress}）` : lockCond;
        entry.el.title = fullTitle;
        setDatasetValue(entry.el, 'starterState', 'data-starter-state', 'locked');
        entry.habitatEl.textContent = habitatLabel;
        entry.nameEl.textContent = starter.discovered ? starterName : '未知之兽';
        const lockedClanMeta = getSafeClanMeta(starter.clan);
        const lockedElementLabel = getSafeElementLabel(starter.element);
        entry.metaEl.textContent = starter.discovered
          ? `${lockedClanMeta.short} · ${lockedElementLabel}行 · ${starterRole}`
          : `${lockedClanMeta.name} · ${lockedElementLabel}行 · ${habitatLabel}`;
        entry.lockTextEl.textContent = lockCond;
        if (lockProgress !== null) {
          if (entry.lockProgressEl === null) {
            entry.lockProgressEl = createEl(
              'span',
              'nc-starter-lock-progress nc-num',
              lockProgress,
            );
            entry.lockBox.appendChild(entry.lockProgressEl);
          } else {
            entry.lockProgressEl.textContent = lockProgress;
            if (entry.lockProgressEl.parentNode !== entry.lockBox) {
              entry.lockBox.appendChild(entry.lockProgressEl);
            }
          }
        } else if (entry.lockProgressEl !== null && entry.lockProgressEl.parentNode === entry.lockBox) {
          detachNode(entry.lockProgressEl);
        }
        desiredNodes.push(entry.el);
        continue;
      }

      // Selected or Unlocked interactive starter button (patched in place)
      const entry = getOrCreateInteractiveRosterCard(starter, dpr);
      activeRosterEntries.add(entry);
      const visibleSlotIdx = visibleSelectedIds.indexOf(starter.speciesId);
      const visibleSlotNumber = visibleSlotIdx >= 0 ? visibleSlotIdx + 1 : null;
      const isSelected = visibleSlotNumber !== null;
      const isQuickSwap = !isSelected && isSquadFull;
      const classes = ['nc-starter-card'];
      if (isSelected) {
        classes.push('nc-starter-card--selected');
      } else {
        classes.push('nc-starter-card--unlocked');
        if (starter.unlockedJustNow) {
          classes.push('nc-starter-card--just-unlocked');
        }
        if (isQuickSwap) {
          classes.push('nc-starter-card--quick-swap');
        }
      }
      entry.el.className = classes.join(' ');
      setDatasetValue(
        entry.el,
        'starterState',
        'data-starter-state',
        isSelected ? 'selected' : 'unlocked',
      );
      if (isQuickSwap) {
        setDatasetValue(entry.el, 'quickSwap', 'data-quick-swap', 'true');
      } else {
        deleteDatasetValue(entry.el, 'quickSwap', 'data-quick-swap');
      }
      entry.el.setAttribute('aria-pressed', String(isSelected));

      const isSoleSelected = isSelected && visibleSelectedIds.length <= 1;
      const canActivateCard = isQuickSwap
        ? readBaseCampHandler(handlers, 'onSwapStarter') !== undefined ||
          readBaseCampHandler(handlers, 'onToggleStarter') !== undefined
        : readBaseCampHandler(handlers, 'onToggleStarter') !== undefined;
      const cardDisabled =
        isPreview ||
        !canActivateCard ||
        isSoleSelected;
      entry.el.disabled = cardDisabled;
      if (cardDisabled) {
        entry.el.setAttribute('aria-disabled', 'true');
      } else if (typeof entry.el.removeAttribute === 'function') {
        entry.el.removeAttribute('aria-disabled');
      }
      const starterName = safeString(starter.name, starter.speciesId);
      entry.el.title = isSoleSelected
        ? '出征底线（至少保留 1 只夜兽）'
        : isSelected
          ? `点击将「${starterName}」移出出征阵容`
          : isQuickSwap
            ? lastSelectedName.length > 0
              ? `阵容已满 ${visibleSelectedIds.length}/${maxParty}：点击用「${starterName}」替换 [${lastSlotNum}]「${lastSelectedName}」`
              : `阵容已满 ${visibleSelectedIds.length}/${maxParty}：点击用「${starterName}」替换末位后排`
            : `点击将「${starterName}」编入出征阵容`;

      let badgeText: string;
      let badgeClass: string;
      if (isSelected) {
        badgeText =
          visibleSlotNumber === 1 ||
          visibleSlotNumber === 2 ||
          visibleSlotNumber === 3
            ? CARD_SLOT_BADGES[visibleSlotNumber]
            : '已编入';
        badgeClass = 'nc-starter-badge nc-starter-badge--selected';
      } else if (starter.unlockedJustNow) {
        badgeText = '✦ 新解锁 · 可选';
        badgeClass = 'nc-starter-badge nc-starter-badge--just-unlocked';
      } else {
        badgeText = '✓ 可选';
        badgeClass = 'nc-starter-badge nc-starter-badge--unlocked';
      }
      entry.badgeEl.className = badgeClass;
      entry.badgeEl.textContent = badgeText;
      entry.habitatEl.textContent = safeString(starter.habitatLabel);
      entry.nameEl.textContent = starterName;
      const starterClanShort = getSafeClanMeta(starter.clan).short;
      const starterElementLabel = getSafeElementLabel(starter.element);
      entry.metaEl.textContent = `${starterClanShort} · ${starterElementLabel}行 · ${safeString(starter.roleLabel)}`;
      entry.statsEl.textContent = `血${safeInt(starter.maxHp, 0)} 攻${safeInt(starter.atk, 0)} 防${safeInt(starter.def, 0)} 速${safeInt(starter.spd, 0)}`;

      const actionHintText = isSoleSelected
        ? '出征底线（至少保留 1 只）'
        : isSelected
          ? '点击移出'
          : isQuickSwap
            ? quickSwapHint
            : '点击入队';
      entry.actionHintEl.textContent = actionHintText;
      entry.el.setAttribute(
        'aria-label',
        isSoleSelected
          ? `${starterName}，${badgeText}，出征底线，至少保留 1 只夜兽`
          : isSelected
            ? `${starterName}，${badgeText}，点击移出出征阵容`
            : `${starterName}，${starterClanShort}，${starterElementLabel}行，${actionHintText}`,
      );

      desiredNodes.push(entry.el);
    }

    // Zero stale-DPR backing stores on filtered-out cached cards (re-drawn in place when later revealed)
    for (const entry of rosterCardCache.values()) {
      if (!activeRosterEntries.has(entry) && entry.dpr !== dpr) {
        entry.portraitCanvas.width = 0;
        entry.portraitCanvas.height = 0;
        entry.dpr = 0;
        entry.portraitKey = '';
      }
    }

    reconcileChildren(rosterGridEl, desiredNodes);
    if (!deferScrollCue) {
      queueRosterScrollCue();
    }
    return true;
  }

  // =========================================================================
  // Keyboard & Focus Trap
  // =========================================================================
  const MAX_DIALOG_SCAN = 1024;
  const MAX_ANCESTOR_DEPTH = 64;

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    if (typeof window === 'undefined' || window === null) {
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
    if (typeof document !== 'undefined' && document !== null && node === document) {
      return true;
    }
    try {
      const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
      return typeof nodeType === 'number' && nodeType !== 1;
    } catch {
      return false;
    }
  };

  const isHtmlRootElement = (node: unknown): boolean => {
    if (typeof node !== 'object' || node === null) {
      return false;
    }
    try {
      if (
        typeof document !== 'undefined' &&
        document !== null &&
        document.documentElement != null &&
        node === document.documentElement
      ) {
        return true;
      }
      const tag = (node as { readonly tagName?: unknown }).tagName;
      return typeof tag === 'string' && tag.toUpperCase() === 'HTML';
    } catch {
      return false;
    }
  };

  const getNextParent = (node: unknown): unknown => {
    if (typeof node !== 'object' || node === null || isHtmlRootElement(node)) {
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
      // Fall back to parentNode when parentElement getter throws on restricted stubs.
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

  const getInlineStyleSafe = (el: unknown): unknown => {
    if (typeof el !== 'object' || el === null) {
      return null;
    }
    try {
      return (el as { readonly style?: unknown }).style ?? null;
    } catch {
      return null;
    }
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

  const isFlexOrGridDisplay = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'flex' ||
      normalized === 'inline-flex' ||
      normalized === 'grid' ||
      normalized === 'inline-grid'
    );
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

  const isCssWideKeyword = (value: string): boolean =>
    value === 'inherit' ||
    value === 'initial' ||
    value === 'unset' ||
    value === 'revert' ||
    value === 'revert-layer';

  const getComputedStyleCached = (
    el: unknown,
    cache?: Map<unknown, CSSStyleDeclaration | null>,
  ): CSSStyleDeclaration | null => {
    if (cache !== undefined && cache.has(el)) {
      return cache.get(el) ?? null;
    }
    const style = getComputedStyleSafe(el);
    if (cache !== undefined) {
      cache.set(el, style);
    }
    return style;
  };

  const isZIndexEffectiveOnNode = (
    cur: unknown,
    inlineStyle: unknown,
    computed: CSSStyleDeclaration | null | undefined,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): boolean => {
    const inlinePosRaw = readStylePropSafe(inlineStyle, 'position');
    const inlinePos =
      typeof inlinePosRaw === 'string' ? inlinePosRaw.trim().toLowerCase() : '';
    let effectivePos = inlinePos;
    if (effectivePos === '' || isCssWideKeyword(effectivePos)) {
      const resolvedComputed =
        computed !== undefined ? computed : getComputedStyleCached(cur, styleCache);
      const computedPosRaw = readStylePropSafe(resolvedComputed, 'position');
      effectivePos =
        typeof computedPosRaw === 'string' ? computedPosRaw.trim().toLowerCase() : '';
    }
    if (effectivePos !== 'static') {
      return true;
    }
    const parent = getNextParent(cur);
    if (isNonElementNode(parent)) {
      return false;
    }
    const parentInlineRaw = readStylePropSafe(getInlineStyleSafe(parent), 'display');
    const parentInline =
      typeof parentInlineRaw === 'string' ? parentInlineRaw.trim().toLowerCase() : '';
    if (parentInline !== '' && !isCssWideKeyword(parentInline)) {
      return isFlexOrGridDisplay(parentInline);
    }
    const parentComputed = getComputedStyleCached(parent, styleCache);
    return (
      parentComputed !== null && isFlexOrGridDisplay(readStylePropSafe(parentComputed, 'display'))
    );
  };

  const isElementVisible = (
    el: unknown,
    stopBoundary: unknown = null,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): boolean => {
    try {
      if (isNonElementNode(el)) {
        return false;
      }
      if (stopBoundary === null || stopBoundary === undefined) {
        try {
          const start = el as { readonly closest?: (selector: string) => unknown };
          if (typeof start.closest === 'function' && start.closest('[hidden]') != null) {
            return false;
          }
        } catch {
          // Fall back to explicit ancestor walk when closest() throws on stub/Proxy nodes.
        }
      }
      // Pass 1: cheap inline/attribute ancestor walk (no getComputedStyle calls).
      let cur: unknown = el;
      let depth = 0;
      const seen = new Set<unknown>();
      const chain: unknown[] = [];
      while (
        cur !== null &&
        cur !== undefined &&
        typeof cur === 'object' &&
        depth < MAX_ANCESTOR_DEPTH
      ) {
        if (
          (stopBoundary !== null && stopBoundary !== undefined && cur === stopBoundary) ||
          isNonElementNode(cur) ||
          seen.has(cur)
        ) {
          break;
        }
        seen.add(cur);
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
        chain.push(cur);
        if (isHtmlRootElement(cur)) {
          break;
        }
        cur = getNextParent(cur);
      }
      // Pass 2: computed style check on the collected ancestor chain.
      for (let i = 0; i < chain.length; i += 1) {
        const computed = getComputedStyleCached(chain[i], styleCache);
        if (
          computed !== null &&
          (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
            isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
        ) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const getEffectiveZIndex = (
    el: unknown,
    stopBoundary: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): number | null => {
    try {
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      const seen = new Set<unknown>();
      while (
        cur !== null &&
        cur !== undefined &&
        typeof cur === 'object' &&
        depth < MAX_ANCESTOR_DEPTH
      ) {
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
        let parsed = parseEffectiveZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        let computed: CSSStyleDeclaration | null | undefined;
        if (parsed === null) {
          computed = getComputedStyleCached(cur, styleCache);
          if (computed !== null) {
            parsed = parseEffectiveZIndex(readStylePropSafe(computed, 'zIndex'));
          }
        }
        if (parsed !== null && isZIndexEffectiveOnNode(cur, inlineStyle, computed, styleCache)) {
          outermost = parsed;
        }
        if (isHtmlRootElement(cur)) {
          break;
        }
        cur = getNextParent(cur);
      }
      return outermost;
    } catch {
      return null;
    }
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
    try {
      if (isNonElementNode(a) || isNonElementNode(b)) {
        return null;
      }
      const ancestors = new Set<unknown>();
      let curA: unknown = a;
      let depthA = 0;
      while (
        curA !== null &&
        curA !== undefined &&
        typeof curA === 'object' &&
        depthA < MAX_ANCESTOR_DEPTH
      ) {
        if (isNonElementNode(curA) || ancestors.has(curA)) {
          break;
        }
        ancestors.add(curA);
        depthA += 1;
        if (isHtmlRootElement(curA)) {
          break;
        }
        curA = getNextParent(curA);
      }
      let curB: unknown = b;
      let depthB = 0;
      const seenB = new Set<unknown>();
      while (
        curB !== null &&
        curB !== undefined &&
        typeof curB === 'object' &&
        depthB < MAX_ANCESTOR_DEPTH
      ) {
        if (isNonElementNode(curB) || seenB.has(curB)) {
          break;
        }
        if (ancestors.has(curB)) {
          return curB;
        }
        seenB.add(curB);
        depthB += 1;
        if (isHtmlRootElement(curB)) {
          break;
        }
        curB = getNextParent(curB);
      }
      return null;
    } catch {
      return null;
    }
  };

  function hasHigherVisibleDialog(allowSameZEarlierActive = false): boolean {
    try {
      const styleCache = new Map<unknown, CSSStyleDeclaration | null>();
      const active = getActiveElementSafe();
      let activeDialog: HTMLElement | null = null;
      if (active !== null && typeof active === 'object') {
        try {
          const closestFn = (active as { readonly closest?: (selector: string) => unknown }).closest;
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
        const lca = findLowestCommonAncestor(shell, other);
        if (lca === other) {
          const selfRelZ = getEffectiveZIndex(shell, lca, styleCache) ?? 0;
          return { kind: 'nested', otherAbove: selfRelZ < 0 };
        }
        if (lca === shell) {
          const otherRelZ = getEffectiveZIndex(other, lca, styleCache) ?? 0;
          return { kind: 'nested', otherAbove: otherRelZ >= 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        return {
          kind: 'sibling',
          selfZ: getEffectiveZIndex(shell, stopBoundary, styleCache) ?? 0,
          otherZ: getEffectiveZIndex(other, stopBoundary, styleCache) ?? 0,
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
        let dialogs: ArrayLike<Element> | null = null;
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
          dialogCount =
            typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
              ? Math.min(Math.floor(rawLen), MAX_DIALOG_SCAN)
              : 0;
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
          if (dlg === shell) {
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
        let evaluatedActiveInDocScan = false;
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === shell || !isElementVisible(dlg, null, styleCache)) {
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
            const selfWinsSameZ = allowSameZEarlierActive && activeDialog === shell && rel.otherZ > 0;
            if (
              rel.otherZ > rel.selfZ ||
              (rel.otherZ === rel.selfZ && i > scan.selfIdx && !selfWinsSameZ)
            ) {
              return true;
            }
          }
        }
        if (docScan !== null && !docScan.foundSelf) {
          for (let i = 0; i < docScan.snapshot.length; i += 1) {
            const dlg = docScan.snapshot[i];
            if (!dlg || dlg === shell) {
              continue;
            }
            if (activeDialog !== null && dlg === activeDialog) {
              evaluatedActiveInDocScan = true;
            }
            if (!isElementVisible(dlg, null, styleCache)) {
              continue;
            }
            const rel = compareAgainstDialog(dlg, null);
            if (rel.kind === 'nested') {
              if (rel.otherAbove) {
                return true;
              }
            } else if (
              rel.otherZ > rel.selfZ ||
              (allowSameZEarlierActive && activeDialog === dlg && rel.otherZ >= rel.selfZ)
            ) {
              return true;
            }
          }
        }
        if (activeDialog !== null && activeDialog !== shell) {
          if (scan.activeDialogIdx >= 0) {
            if (allowSameZEarlierActive && activeDialogRel !== null) {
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
          } else if (!evaluatedActiveInDocScan && isElementVisible(activeDialog, null, styleCache)) {
            const rel = compareAgainstDialog(activeDialog, null);
            if (rel.kind === 'nested') {
              return rel.otherAbove;
            }
            return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
          }
        }
        return false;
      }

      let evaluatedActiveInDocScan = false;
      if (docScan !== null) {
        for (let i = 0; i < docScan.snapshot.length; i += 1) {
          const dlg = docScan.snapshot[i];
          if (!dlg || dlg === shell) {
            continue;
          }
          if (activeDialog !== null && dlg === activeDialog) {
            evaluatedActiveInDocScan = true;
          }
          if (!isElementVisible(dlg, null, styleCache)) {
            continue;
          }
          const rel = compareAgainstDialog(dlg, null);
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else if (
            rel.otherZ > rel.selfZ ||
            (allowSameZEarlierActive && activeDialog === dlg && rel.otherZ >= rel.selfZ)
          ) {
            return true;
          }
        }
      }

      if (
        activeDialog !== null &&
        activeDialog !== shell &&
        !evaluatedActiveInDocScan &&
        isElementVisible(activeDialog, null, styleCache)
      ) {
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

  const canRestorePreviousFocusBeforeClose = (): boolean => {
    try {
      const target = previouslyFocused;
      if (!isFocusableLike(target) || isDocumentRootElement(target)) {
        return false;
      }
      if (target.isConnected === false) {
        return false;
      }
      if (typeof document !== 'undefined' && document !== null) {
        const active = getActiveElementSafe();
        const activeEligible =
          active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
        if (!activeEligible) {
          return false;
        }
      }
      if (hasHigherVisibleDialog(true)) {
        return false;
      }
      return isElementVisible(target);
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

  function collectFocusableButtons(): HTMLElement[] {
    if (typeof shell.querySelectorAll === 'function') {
      const nodes = shell.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const out: HTMLElement[] = [];
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!node || node === shell || node.hidden) {
          continue;
        }
        const hiddenAncestor =
          typeof node.closest === 'function' ? node.closest('[hidden]') : null;
        if (hiddenAncestor !== null) {
          continue;
        }
        out.push(node);
      }
      return out;
    }
    // Fallback for minimal DOM stubs without querySelectorAll
    const fallback: HTMLElement[] = [];
    if (!chronicleBtn.hidden && !chronicleBtn.disabled) fallback.push(chronicleBtn);
    if (!codexBtn.hidden && !codexBtn.disabled) fallback.push(codexBtn);
    if (!harvestSection.hidden && !harvestSkipBtn.hidden && !harvestSkipBtn.disabled) {
      fallback.push(harvestSkipBtn);
    }
    if (!firstGuideEl.hidden && !firstGuideDismissBtn.hidden && !firstGuideDismissBtn.disabled) {
      fallback.push(firstGuideDismissBtn);
    }
    if (!startBtn.hidden && !startBtn.disabled) fallback.push(startBtn);
    if (!resetBtn.hidden && !resetBtn.disabled) fallback.push(resetBtn);
    return fallback;
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    if (!openState || destroyed || backdrop.hidden) {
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

    const key = event.key ?? '';
    const code = event.code ?? '';
    const isTab = key === 'Tab' || code === 'Tab';
    const isCodexKey = code === 'KeyC' || key === 'c' || key === 'C';
    const isChronicleKey = code === 'KeyH' || key === 'h' || key === 'H';
    const isEnterKey = key === 'Enter' || code === 'Enter' || code === 'NumpadEnter';
    if (!isTab && !isCodexKey && !isChronicleKey && !isEnterKey) {
      return;
    }

    if (isTab) {
      if (hasHigherVisibleDialog(true)) {
        return;
      }
      const focusables = collectFocusableButtons();
      if (focusables.length === 0) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(shell);
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = getActiveElementSafe();
      const activeIdx = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIdx >= 0 || active === shell;
      let targetEl: HTMLElement | null = null;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === shell) {
          event.preventDefault?.();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          focusElementSafely(last);
          targetEl = last;
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          targetEl = focusables[activeIdx - 1] ?? null;
        }
      } else if (!insideModal || active === last) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(first);
        targetEl = first;
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        targetEl = active === shell ? first : (focusables[activeIdx + 1] ?? null);
      }
      if (targetEl !== null && (focusables.length > 1 || targetEl !== active)) {
        callBaseCampHandler(handlers, 'onUiSound', 'focus');
      }
      return;
    }
    const active = getActiveElementSafe();
    if (isEditableTarget(active) || isEditableTarget(event.target)) {
      return;
    }

    if (isCodexKey) {
      const openCodex = readBaseCampHandler(handlers, 'onOpenCodex');
      if (openCodex === undefined || hasHigherVisibleDialog(true)) {
        return;
      }
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        Reflect.apply(openCodex, handlers, []);
      }
      return;
    }

    if (isChronicleKey) {
      const openChronicle = readBaseCampHandler(handlers, 'onOpenChronicle');
      if (openChronicle === undefined || hasHigherVisibleDialog(true)) {
        return;
      }
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        Reflect.apply(openChronicle, handlers, []);
      }
      return;
    }

    if (isEnterKey) {
      if (isButtonOrLinkElement(active) || isButtonOrLinkElement(event.target)) {
        return;
      }
      const keySelectedIds =
        currentView !== null ? resolveVisibleSelectedStarterIds(currentView) : [];
      const startRun = readBaseCampHandler(handlers, 'onStartRun');
      if (
        !startBtn.disabled &&
        keySelectedIds.length > 0 &&
        startRun !== undefined &&
        !hasHigherVisibleDialog(true)
      ) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          Reflect.apply(startRun, handlers, [[...keySelectedIds]]);
        }
      }
    }
  };

  container.appendChild(backdrop);

  const hasWindowListeners =
    typeof window !== 'undefined' &&
    window !== null &&
    typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    let attachedKeyDown = false;
    try {
      window.addEventListener('keydown', onWindowKeyDown, true);
      attachedKeyDown = true;
      window.addEventListener('resize', onWindowResize);
    } catch (err) {
      if (attachedKeyDown) {
        try { window.removeEventListener('keydown', onWindowKeyDown, true); } catch { /* ignore */ }
      }
      try { backdrop.remove(); } catch { /* ignore */ }
      throw err;
    }
  }

  // =========================================================================
  // Controller API
  // =========================================================================
  function update(view: BaseCampView | null, options?: BaseCampUpdateOptions): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (!isRecord(view)) {
      if (
        !wasOpen &&
        currentView === null &&
        availabilityFilter === 'all' &&
        clanFilter === 'all' &&
        lastHeaderSignature === null &&
        lastHarvestSignature === null &&
        lastSquadSignature === null &&
        lastLoadoutSignature === null &&
        lastRosterSignature === null &&
        pendingTimers.size === 0 &&
        rosterScrollRafId === null &&
        !rosterScrollListenerAttached &&
        !lastRosterHasMoreBelow &&
        squadCleanupFns.length === 0 &&
        loadoutCleanupFns.length === 0 &&
        rosterCardCache.size === 0 &&
        backdrop.hidden
      ) {
        previouslyFocused = null;
        return;
      }
      const shouldRestore = wasOpen ? canRestorePreviousFocusBeforeClose() : false;
      openState = false;
      currentView = null;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      availabilityFilter = 'all';
      clanFilter = 'all';
      syncFilterChipStates();
      lastHeaderSignature = null;
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      lastSquadSignature = null;
      lastLoadoutSignature = null;
      lastRosterSignature = null;
      firstGuideDismissed = false;
      firstGuideEl.hidden = true;
      firstGuideDismissBtn.disabled = true;
      firstGuideTextEl.textContent = '';
      clearHarvestDom();
      runCleanup(squadCleanupFns);
      runCleanup(loadoutCleanupFns);
      clearSquadCaches();
      clearElementChildren(squadSlotsEl);
      clearLoadoutRelicRefs();
      clearElementChildren(loadoutSectionEl);
      if (!loadoutSectionEl.hidden) {
        loadoutSectionEl.hidden = true;
      }
      clearRosterCardCache();
      clearElementChildren(rosterGridEl);
      cancelRosterScrollRaf();
      detachRosterScrollListener();
      setRosterHasMoreBelow(false);
      if (wasOpen) {
        restoreFocus(shouldRestore);
      } else {
        previouslyFocused = null;
      }
      return;
    }

    // Capture focused control identity & dialog stacking BEFORE any DOM writes (0 Write->Read style recalc).
    const activeBeforeUpdate = getActiveElementSafe();
    const activeBeforeOpen = !wasOpen ? activeBeforeUpdate : null;
    type FocusKey =
      | { readonly kind: 'starter'; readonly speciesId: string }
      | { readonly kind: 'squad'; readonly action: string; readonly speciesId: string }
      | { readonly kind: 'difficulty'; readonly difficultyId: string }
      | { readonly kind: 'relic'; readonly relicId: string };
    let prevFocusKey: FocusKey | null = null;
    let activeIsTransientBtn = false;
    if (wasOpen && typeof document !== 'undefined' && document !== null) {
      if (
        activeBeforeUpdate !== null &&
        typeof activeBeforeUpdate === 'object' &&
        isNodeInside(shell, activeBeforeUpdate)
      ) {
        const activeEl = activeBeforeUpdate as HTMLElement;
        activeIsTransientBtn = activeEl === harvestSkipBtn || activeEl === firstGuideDismissBtn;
        const difficultyId = readDatasetValue(activeEl, 'difficultyId', 'data-difficulty-id');
        const relicId = readDatasetValue(activeEl, 'relicId', 'data-relic-id');
        const action = readDatasetValue(activeEl, 'action', 'data-action');
        const speciesId = readDatasetValue(activeEl, 'speciesId', 'data-species-id');
        if (difficultyId !== undefined) {
          prevFocusKey = { kind: 'difficulty', difficultyId };
        } else if (relicId !== undefined) {
          prevFocusKey = { kind: 'relic', relicId };
        } else if (action && speciesId) {
          prevFocusKey = { kind: 'squad', action, speciesId };
        } else if (speciesId) {
          prevFocusKey = { kind: 'starter', speciesId };
        }
      }
    }
    const higherDialogBeforeWrite =
      !wasOpen || prevFocusKey !== null || activeIsTransientBtn
        ? hasHigherVisibleDialog(wasOpen)
        : false;
    const startBtnVisibleBeforeWrite =
      activeIsTransientBtn && !higherDialogBeforeWrite ? isElementVisible(startBtn) : true;

    const safeOptions = isSafeRecord(options) ? options : null;
    const isPreview = Boolean(safeOptions !== null ? safeProp(safeOptions, 'isPreview') : false);
    const reducedMotion = Boolean(
      safeOptions !== null ? safeProp(safeOptions, 'reducedMotion') : false,
    );
    const instantReveal = isPreview || reducedMotion;

    const prevOpenState = openState;
    const prevView = currentView;
    const prevIsPreview = currentIsPreview;

    try {
      openState = true;
      currentView = view;
      currentIsPreview = isPreview;
      attachRosterScrollListener();

      // Compute canonical live starters & visible selected squad IDs once per update()
      const starters = safeStarters(view);
      const visibleSelectedIds = resolveVisibleSelectedStarterIds(view, starters);

      // Header stats & resonance meter (signature & equality-guarded for 0-write idempotent updates)
      const viewRec = view as unknown as Record<string, unknown>;
      const runsAttempted = safeInt(safeProp(viewRec, 'runsAttempted') as number, 0);
      const runsCompleted = safeInt(safeProp(viewRec, 'runsCompleted') as number, 0);
      const bestFloor = safeInt(safeProp(viewRec, 'bestFloor') as number, 0);
      const boundCount = safeInt(safeProp(viewRec, 'codexBoundCount') as number, 0);
      const totalSpecies = Math.max(1, safeInt(safeProp(viewRec, 'codexTotalSpecies') as number, 1));
      const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
      const bonusStr = formatBonusPct(safeProp(viewRec, 'globalBonusPct') as number);
      const nextBonusSummary = safeString(safeProp(viewRec, 'globalBonusSummary'));
      const hasChronicle = readBaseCampHandler(handlers, 'onOpenChronicle') !== undefined;
      const hideCodex = readBaseCampHandler(handlers, 'onOpenCodex') === undefined;
      const hasSquad = visibleSelectedIds.length > 0;
      const nextStartDisabled =
        !hasSquad || isPreview || readBaseCampHandler(handlers, 'onStartRun') === undefined;
      const nextResetDisabled =
        isPreview || readBaseCampHandler(handlers, 'onResetDefaultSquad') === undefined;
      const safeUnlockedCount = safeInt(
        safeProp(view as unknown as Record<string, unknown>, 'unlockedCount') as number,
        0,
      );
      const safeLockedCount = safeInt(
        safeProp(view as unknown as Record<string, unknown>, 'lockedCount') as number,
        0,
      );
      const headerSignature =
        `${runsAttempted}${SIG_FIELD}${runsCompleted}${SIG_FIELD}${bestFloor}` +
        `${SIG_FIELD}${boundCount}${SIG_FIELD}${totalSpecies}${SIG_FIELD}${bonusStr}${SIG_FIELD}${nextBonusSummary}` +
        `${SIG_FIELD}${hasChronicle ? '1' : '0'}${SIG_FIELD}${hideCodex ? '1' : '0'}` +
        `${SIG_FIELD}${hasSquad ? '1' : '0'}${SIG_FIELD}${nextStartDisabled ? '1' : '0'}${SIG_FIELD}${nextResetDisabled ? '1' : '0'}` +
        `${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${safeUnlockedCount}${SIG_FIELD}${safeLockedCount}${SIG_FIELD}${starters.length}`;

      if (headerSignature !== lastHeaderSignature) {
        lastHeaderSignature = headerSignature;
        const nextCareerText = `已潜 ${runsAttempted} 局 · 通关 ${runsCompleted} 局 · 最高第 ${bestFloor} 层`;
        if (careerPillEl.textContent !== nextCareerText) {
          careerPillEl.textContent = nextCareerText;
        }
        const nextResonanceText = `兽谱 ${boundCount}/${totalSpecies} · 下局全员 +${bonusStr}%`;
        if (resonanceTextEl.textContent !== nextResonanceText) {
          resonanceTextEl.textContent = nextResonanceText;
        }
        if (resonanceTextEl.title !== nextBonusSummary) {
          resonanceTextEl.title = nextBonusSummary;
        }
        const completionRatio = Math.max(0, Math.min(1, completionPct / 100));
        const nextCompletionStr = String(completionPct);
        if (resonanceTrack.getAttribute('aria-valuenow') !== nextCompletionStr) {
          resonanceTrack.setAttribute('aria-valuenow', nextCompletionStr);
        }
        const nextFillTransform = `scaleX(${completionRatio})`;
        if (resonanceFill.style && resonanceFill.style.transform !== nextFillTransform) {
          resonanceFill.style.transform = nextFillTransform;
        }

        if (chronicleBtn.hidden !== !hasChronicle) {
          chronicleBtn.hidden = !hasChronicle;
        }
        if (chronicleBtn.disabled !== !hasChronicle) {
          chronicleBtn.disabled = !hasChronicle;
        }
        if (codexBtn.hidden !== hideCodex) {
          codexBtn.hidden = hideCodex;
        }

        if (startBtn.disabled !== nextStartDisabled) {
          startBtn.disabled = nextStartDisabled;
        }
        const nextStartText = isPreview
          ? '预览模式 · 出征阵容展示'
          : hasSquad
            ? '[Enter] 提灯出征 · 第 1 层'
            : '请先编入至少 1 只夜兽';
        if (startBtn.textContent !== nextStartText) {
          startBtn.textContent = nextStartText;
        }
        if (resetBtn.disabled !== nextResetDisabled) {
          resetBtn.disabled = nextResetDisabled;
        }
      }

      // Roster summary & availability tab counts / clan-scoped hints (reuses single-read unlocked/locked counts)
      syncRosterSummaryAndFilterHints(view, starters, safeUnlockedCount, safeLockedCount);
      syncFilterChipStates();

      // Render Harvest, First-Return Guide, Squad, Loadout (Difficulty & Starting Relic), and Roster
      const prevHarvestSig = lastHarvestSignature;
      let firstGuideChanged = false;
      let loadoutRendered = false;
      let rosterRendered = false;
      activeUpdateFocusGuard = {
        higherOpen: higherDialogBeforeWrite,
        startBtnVisible: startBtnVisibleBeforeWrite,
      };
      try {
        renderHarvest(
          safeProp(viewRec, 'lastRun') as BaseCampView['lastRun'],
          instantReveal,
          starters,
        );
        firstGuideChanged = syncFirstGuide(view, isPreview, starters, visibleSelectedIds);
        renderSquad(view, isPreview, starters, visibleSelectedIds);
        loadoutRendered = renderLoadout(view, isPreview);
        if (
          loadoutRendered ||
          lastHarvestSignature !== prevHarvestSig ||
          firstGuideChanged ||
          !wasOpen
        ) {
          loadoutRelicScrollHintDirty = true;
        }
        rosterRendered = renderRoster(
          view,
          isPreview,
          starters,
          visibleSelectedIds,
          true,
          safeUnlockedCount,
          safeLockedCount,
        );
      } finally {
        activeUpdateFocusGuard = null;
      }

      if (backdrop.hidden) {
        backdrop.hidden = false;
      }

      if (rosterRendered) {
        queueRosterScrollCue(false);
      } else if (
        loadoutRendered ||
        lastHarvestSignature !== prevHarvestSig ||
        firstGuideChanged ||
        !wasOpen
      ) {
        queueRosterScrollCue(true);
      }
    } catch (err) {
      openState = false;
      currentView = null;
      currentIsPreview = prevIsPreview;
      lastHeaderSignature = null;
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      lastSquadSignature = null;
      lastLoadoutSignature = null;
      lastRosterSignature = null;
      try {
        detachRosterScrollListener();
      } catch {
        // Ignore restricted stub removeEventListener errors on rollback.
      }
      try {
        cancelRosterScrollRaf();
      } catch {
        // Ignore restricted stub cancelAnimationFrame errors on rollback.
      }
      try {
        clearHarvestDom();
      } catch {
        // Ignore restricted stub harvest DOM cleanup errors on rollback.
      }
      try {
        runCleanup(squadCleanupFns);
      } catch {
        squadCleanupFns.length = 0;
      }
      try {
        runCleanup(loadoutCleanupFns);
      } catch {
        loadoutCleanupFns.length = 0;
      }
      try {
        clearSquadCaches();
      } catch {
        // Ignore restricted stub squad cache cleanup errors on rollback.
      }
      try {
        clearElementChildren(squadSlotsEl);
      } catch {
        // Ignore restricted stub squad DOM cleanup errors on rollback.
      }
      try {
        clearLoadoutRelicRefs();
      } catch {
        // Ignore restricted stub loadout ref cleanup errors on rollback.
      }
      try {
        clearElementChildren(loadoutSectionEl);
        if (!loadoutSectionEl.hidden) {
          loadoutSectionEl.hidden = true;
        }
      } catch {
        // Ignore restricted stub loadout DOM cleanup errors on rollback.
      }
      try {
        clearRosterCardCache();
      } catch {
        // Ignore restricted stub roster cache cleanup errors on rollback.
      }
      try {
        clearElementChildren(rosterGridEl);
      } catch {
        // Ignore restricted stub roster DOM cleanup errors on rollback.
      }
      try {
        setRosterHasMoreBelow(false);
      } catch {
        // Ignore restricted stub scroll cue cleanup errors on rollback.
      }
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted stub backdrop.hidden setter on rollback.
      }
      if (!prevOpenState && prevView === null) {
        previouslyFocused = null;
      }
      throw err;
    }

    if (!wasOpen && openState) {
      if (!higherDialogBeforeWrite) {
        previouslyFocused =
          isFocusableLike(activeBeforeOpen) &&
          !isDocumentRootElement(activeBeforeOpen) &&
          !isNodeInside(backdrop, activeBeforeOpen)
            ? activeBeforeOpen
            : null;
        if (!startBtn.disabled) {
          focusElementSafely(startBtn);
        } else {
          focusElementSafely(shell);
        }
      } else {
        previouslyFocused = null;
      }
    } else if (
      prevFocusKey !== null &&
      typeof document !== 'undefined' &&
      document !== null &&
      !higherDialogBeforeWrite
    ) {
      const curActive: unknown = getActiveElementSafe();
      const curConnected =
        curActive !== null && typeof curActive === 'object'
          ? (curActive as { readonly isConnected?: boolean }).isConnected
          : false;
      const focusLost =
        curActive === null || curConnected === false || !isNodeInside(shell, curActive);
      if (focusLost && typeof shell.querySelectorAll === 'function') {
        const buttons = Array.from(shell.querySelectorAll('button')) as HTMLButtonElement[];
        const targetBtn = buttons.find((b) => {
          if (b.disabled || b.hidden) return false;
          if (prevFocusKey.kind === 'difficulty') {
            return readDatasetValue(b, 'difficultyId', 'data-difficulty-id') === prevFocusKey.difficultyId;
          }
          if (prevFocusKey.kind === 'relic') {
            return readDatasetValue(b, 'relicId', 'data-relic-id') === prevFocusKey.relicId;
          }
          if (prevFocusKey.kind === 'squad') {
            return (
              readDatasetValue(b, 'action', 'data-action') === prevFocusKey.action &&
              readDatasetValue(b, 'speciesId', 'data-species-id') === prevFocusKey.speciesId
            );
          }
          return (
            hasClass(b, 'nc-starter-card') &&
            readDatasetValue(b, 'speciesId', 'data-species-id') === prevFocusKey.speciesId
          );
        });
        if (targetBtn) {
          focusElementSafely(targetBtn);
        } else if (!startBtn.disabled) {
          focusElementSafely(startBtn);
        } else {
          focusElementSafely(shell);
        }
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
      shouldRestore = wasOpen ? canRestorePreviousFocusBeforeClose() : false;
    } catch {
      shouldRestore = false;
    } finally {
      destroyed = true;
      openState = false;
      currentView = null;
      lastHeaderSignature = null;
      if (hasWindowListeners && typeof window !== 'undefined' && window !== null) {
        try {
          if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('keydown', onWindowKeyDown, true);
          }
        } catch {
          // Continue teardown even if removeEventListener getter/call throws on a restricted stub.
        }
        try {
          if (typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', onWindowResize);
          }
        } catch {
          // Continue teardown even if removeEventListener getter/call throws on a restricted stub.
        }
      }
      cancelRosterScrollRaf();
      try {
        setRosterHasMoreBelow(false);
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        detachRosterScrollListener();
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      clearLoadoutRelicRefs();
      const detachClick = (
        el: { readonly removeEventListener?: (type: string, listener: EventListener) => void },
        listener: EventListener,
      ): void => {
        try {
          el.removeEventListener?.('click', listener);
        } catch {
          // Ensure remaining listeners still detach.
        }
      };
      detachClick(chronicleBtn, onChronicleClick);
      detachClick(codexBtn, onCodexClick);
      detachClick(startBtn, onStartClick);
      detachClick(resetBtn, onResetClick);
      detachClick(harvestCardsRow, onHarvestCardsClick);
      detachClick(harvestSkipBtn, onHarvestSkipClick);
      detachClick(firstGuideDismissBtn, onFirstGuideDismissClick);
      firstGuideDismissed = false;
      try {
        firstGuideEl.hidden = true;
        firstGuideDismissBtn.disabled = true;
        firstGuideTextEl.textContent = '';
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        runCleanup(dynamicCleanupFns);
      } catch {
        dynamicCleanupFns.length = 0;
      }
      try {
        runCleanup(squadCleanupFns);
      } catch {
        squadCleanupFns.length = 0;
      }
      try {
        runCleanup(loadoutCleanupFns);
      } catch {
        loadoutCleanupFns.length = 0;
      }
      try {
        clearHarvestDom();
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        clearSquadCaches();
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        clearRosterCardCache();
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        clearElementChildren(squadSlotsEl);
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        clearElementChildren(loadoutSectionEl);
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        clearElementChildren(rosterGridEl);
      } catch {
        // Ignore restricted stub errors during teardown.
      }
      try {
        backdrop.hidden = true;
      } catch {
        // Ignore throwing backdrop.hidden setter.
      }
      let removedBackdrop = false;
      try {
        const removeFn = (backdrop as { readonly remove?: () => void }).remove;
        if (typeof removeFn === 'function') {
          removeFn.call(backdrop);
          removedBackdrop = backdrop.parentNode === null || backdrop.parentNode === undefined;
        }
      } catch {
        removedBackdrop = false;
      }
      if (!removedBackdrop) {
        try {
          const parent = backdrop.parentNode;
          if (
            parent !== null &&
            parent !== undefined &&
            typeof (parent as { readonly removeChild?: (child: Node) => unknown }).removeChild ===
              'function'
          ) {
            parent.removeChild(backdrop);
          }
        } catch {
          // Ignore throwing or missing parentNode.removeChild on restricted stubs.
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
