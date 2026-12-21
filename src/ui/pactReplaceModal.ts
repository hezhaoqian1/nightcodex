/**
 * Keyboard-First Full-Party (3/3) Pact Replacement Slot Picker Modal for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `PactReplaceRequest` snapshots; zero game logic, RNG, or state mutation.
 * - Matches `src/sim/battle/combat.ts` contract: living active slot is locked/disabled,
 *   bench or fainted slots are selectable via `[1]`/`[2]`/`[3]` or click, and `[0]` selects
 *   Codex-only bind (`replaceSlotIndex: -1`) keeping all 3 squad members untouched.
 * - Pre-highlights the engine's default recommended slot so `[Enter]` or `[P]` confirms in 1 keystroke.
 */

import { CONTENT_PACK } from '../data/content-pack';
import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type { UnitView } from './viewModel';

export interface PactReplaceTargetBaseStats {
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

export interface PactReplaceSlotOption {
  readonly slotIndex: number;
  readonly unit: UnitView;
  readonly isLivingActive: boolean;
  readonly isRecommended: boolean;
}

export interface PactReplaceRequest {
  readonly targetIndex: number;
  readonly targetName: string;
  readonly targetSpeciesId?: string;
  readonly targetClan?: ClanId;
  readonly targetElement?: ElementId;
  readonly targetIsBoss?: boolean;
  readonly targetAffixIds?: readonly string[];
  readonly targetAlreadyInCodex?: boolean;
  readonly targetRoleLabel?: string;
  readonly targetBaseStats?: PactReplaceTargetBaseStats;
  readonly chancePct: number;
  readonly slots: readonly PactReplaceSlotOption[];
  readonly recommendedSlotIndex?: number;
}

export interface PactReplaceModalHandlers {
  readonly onSelectSlot: (targetIndex: number, replaceSlotIndex: number) => void;
  readonly onCancel?: () => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface PactReplaceModalController {
  open(request: PactReplaceRequest): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };
const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_PACT_SLOTS = 16;
const MAX_PACT_AFFIXES = 16;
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

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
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

function canCreateElementOnDoc(doc: Document | null | undefined): doc is Document {
  if (doc === null || doc === undefined) {
    return false;
  }
  try {
    return typeof doc.createElement === 'function';
  } catch {
    return false;
  }
}

function isElementLike(value: unknown): value is HTMLElement {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    if (typeof document !== 'undefined' && value === document) {
      return false;
    }
    const candidate = value as {
      readonly nodeType?: unknown;
      readonly tagName?: unknown;
      readonly closest?: unknown;
    };
    if (typeof candidate.nodeType === 'number' && candidate.nodeType !== 1) {
      return false;
    }
    return (
      (typeof candidate.tagName === 'string' && candidate.tagName.trim().length > 0) ||
      typeof candidate.closest === 'function' ||
      candidate.nodeType === 1
    );
  } catch {
    return false;
  }
}

function isButtonElementLike(value: unknown): value is HTMLButtonElement {
  if (!isElementLike(value)) {
    return false;
  }
  try {
    const rawTag = (value as { readonly tagName?: unknown }).tagName;
    return typeof rawTag === 'string' && rawTag.trim().toUpperCase() === 'BUTTON';
  } catch {
    return false;
  }
}

function getParentNodeSafe(node: unknown): unknown {
  if (node === null || node === undefined || typeof node !== 'object') {
    return null;
  }
  try {
    const parentEl = (node as { readonly parentElement?: unknown }).parentElement;
    if (parentEl !== null && parentEl !== undefined && typeof parentEl === 'object') {
      return parentEl;
    }
  } catch {
    // Fall through to parentNode.
  }
  try {
    const parent = (node as { readonly parentNode?: unknown }).parentNode;
    if (parent !== null && parent !== undefined && typeof parent === 'object') {
      return parent;
    }
  } catch {
    return null;
  }
  return null;
}

function readDataAttrSafe(el: unknown, datasetKey: string, attrName: string): string | null {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const ds = (el as { readonly dataset?: Record<string, unknown> | null }).dataset;
    if (ds !== null && ds !== undefined && typeof ds === 'object') {
      const val = ds[datasetKey];
      if (typeof val === 'string') {
        return val;
      }
    }
  } catch {
    // Fall through to getAttribute fallback.
  }
  try {
    const getAttr = (el as { readonly getAttribute?: unknown }).getAttribute;
    if (typeof getAttr === 'function') {
      const attrVal = (getAttr as (name: string) => unknown).call(el, attrName);
      if (typeof attrVal === 'string') {
        return attrVal;
      }
    }
  } catch {
    // Ignore hostile getAttribute.
  }
  return null;
}

function isStrictlyInsideBoundary(boundary: unknown, node: unknown): boolean {
  if (boundary === undefined || boundary === null) {
    return true;
  }
  if (node === boundary) {
    return false;
  }
  return isNodeInside(boundary as HTMLElement, node);
}

function findAncestorButtonWithAttr(
  target: unknown,
  selector: string,
  datasetKey: string,
  attrName: string,
  boundary?: unknown,
): { readonly button: HTMLButtonElement | null; readonly hitBoundary: boolean } {
  if (target === null || target === undefined || typeof target !== 'object') {
    return { button: null, hitBoundary: true };
  }
  let cur: unknown = target;
  let hops = 0;
  let hitBoundary = false;
  let firstElementForClosest: unknown = null;
  let matchedInWalk: HTMLButtonElement | null = null;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (boundary !== undefined && cur === boundary) {
      hitBoundary = true;
      break;
    }
    if (
      matchedInWalk === null &&
      isButtonElementLike(cur) &&
      readDataAttrSafe(cur, datasetKey, attrName) !== null
    ) {
      matchedInWalk = cur;
    }
    if (firstElementForClosest === null && isElementLike(cur)) {
      firstElementForClosest = cur;
    }
    const next = getParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    hops += 1;
  }
  if (matchedInWalk !== null) {
    if (
      boundary === undefined ||
      boundary === null ||
      hitBoundary ||
      isStrictlyInsideBoundary(boundary, matchedInWalk)
    ) {
      return { button: matchedInWalk, hitBoundary };
    }
    if (isNodeInside(matchedInWalk, boundary)) {
      return { button: null, hitBoundary: true };
    }
    let isExplicitlyDetachedOrForeign = false;
    try {
      const rec = matchedInWalk as {
        readonly parentNode?: unknown;
        readonly parentElement?: unknown;
        readonly isConnected?: unknown;
      };
      if (
        rec.isConnected === false ||
        rec.parentNode !== undefined ||
        rec.parentElement !== undefined
      ) {
        isExplicitlyDetachedOrForeign = true;
      }
    } catch {
      isExplicitlyDetachedOrForeign = true;
    }
    return isExplicitlyDetachedOrForeign
      ? { button: null, hitBoundary: true }
      : { button: matchedInWalk, hitBoundary: false };
  }
  // Only fall back to closest() for detached/stub targets whose parent chain never reached boundary.
  if (!hitBoundary && firstElementForClosest !== null) {
    try {
      const closestFn = (firstElementForClosest as { readonly closest?: unknown }).closest;
      if (typeof closestFn === 'function') {
        const matched = (closestFn as (sel: string) => unknown).call(
          firstElementForClosest,
          selector,
        );
        if (
          isButtonElementLike(matched) &&
          readDataAttrSafe(matched, datasetKey, attrName) !== null &&
          isStrictlyInsideBoundary(boundary, matched)
        ) {
          return { button: matched, hitBoundary: false };
        }
      }
    } catch {
      // Ignore hostile closest() stub.
    }
  }
  return { button: null, hitBoundary };
}

function removeElementSafe(el: HTMLElement | null | undefined): void {
  if (el === null || el === undefined) {
    return;
  }
  let removed = false;
  try {
    const removeFn = (el as { readonly remove?: unknown }).remove;
    if (typeof removeFn === 'function') {
      (removeFn as () => void).call(el);
      try {
        removed = el.parentNode === null || el.parentNode === undefined;
      } catch {
        removed = true;
      }
    }
  } catch {
    removed = false;
  }
  if (!removed) {
    try {
      const parent = el.parentNode as { readonly removeChild?: (child: Node) => unknown } | null;
      if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
        parent.removeChild(el);
      }
    } catch {
      // Best-effort DOM removal fallback.
    }
  }
}

function addClassSafe(el: HTMLElement, ...tokens: readonly string[]): void {
  const cl = el.classList as DOMTokenList | undefined;
  if (cl && typeof cl.add === 'function') {
    cl.add(...tokens);
    return;
  }
  const existing = new Set(
    typeof el.className === 'string'
      ? el.className.split(/\s+/).filter((t) => t.length > 0)
      : [],
  );
  for (const token of tokens) {
    if (token.length > 0) {
      existing.add(token);
    }
  }
  el.className = Array.from(existing).join(' ');
}

function removeClassSafe(el: HTMLElement, ...tokens: readonly string[]): void {
  const cl = el.classList as DOMTokenList | undefined;
  if (cl && typeof cl.remove === 'function') {
    cl.remove(...tokens);
    return;
  }
  const drop = new Set(tokens);
  const next = (typeof el.className === 'string' ? el.className.split(/\s+/) : []).filter(
    (t) => t.length > 0 && !drop.has(t),
  );
  el.className = next.join(' ');
}

function toggleClassSafe(el: HTMLElement, token: string, force: boolean): void {
  const cl = el.classList as DOMTokenList | undefined;
  if (cl && typeof cl.toggle === 'function') {
    cl.toggle(token, force);
    return;
  }
  if (force) {
    addClassSafe(el, token);
  } else {
    removeClassSafe(el, token);
  }
}

function matchesDocRoot(doc: Document | null | undefined, value: unknown): boolean {
  if (doc === null || doc === undefined) {
    return false;
  }
  try {
    if (doc.body != null && value === doc.body) {
      return true;
    }
  } catch {
    // Continue checking documentElement.
  }
  try {
    if (doc.documentElement != null && value === doc.documentElement) {
      return true;
    }
  } catch {
    // Ignore hostile documentElement getter.
  }
  return false;
}

function isDocumentRootElement(value: unknown, fallbackDoc?: Document | null): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
  if (matchesDocRoot(liveDoc, value)) {
    return true;
  }
  if (fallbackDoc !== null && fallbackDoc !== undefined && fallbackDoc !== liveDoc) {
    return matchesDocRoot(fallbackDoc, value);
  }
  return false;
}

function isNodeInside(root: HTMLElement, target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === root) {
    return true;
  }
  try {
    if (typeof root.contains === 'function' && root.contains(target as Node)) {
      return true;
    }
  } catch {
    // Minimal headless stubs or hostile contains getters fall back to parentNode traversal.
  }
  let cur: unknown = getParentNodeSafe(target);
  let depth = 0;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && depth < 64) {
    if (cur === root) {
      return true;
    }
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    const next = getParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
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
  if (!isFocusableLike(target)) {
    return false;
  }
  try {
    if (target.isConnected === false) {
      return false;
    }
  } catch {
    return false;
  }
  let globalActive: unknown = null;
  if (typeof document !== 'undefined' && document !== null) {
    try {
      globalActive = document.activeElement as unknown;
      if (globalActive === target) {
        return false;
      }
    } catch {
      // Ignore hostile document.activeElement getters.
    }
  }
  if (globalActive === null || globalActive === undefined) {
    try {
      const ownerDoc = (target as { readonly ownerDocument?: Document | null }).ownerDocument;
      if (ownerDoc != null && (ownerDoc.activeElement as unknown) === target) {
        return false;
      }
    } catch {
      // Ignore hostile ownerDocument/activeElement getters.
    }
  }
  try {
    if (typeof target.focus !== 'function') {
      return false;
    }
    target.focus(FOCUS_NO_SCROLL_OPTIONS);
    return true;
  } catch {
    try {
      if (typeof target.focus !== 'function') {
        return false;
      }
      target.focus();
      return true;
    } catch {
      return false;
    }
  }
}

interface NormalizedPactAffix {
  readonly id: string;
  readonly name: string;
  readonly polarity: UnitView['affixes'][number]['polarity'];
  readonly summary: string;
}

interface NormalizedPactUnit {
  readonly speciesId: string;
  readonly name: string;
  readonly clan: ClanId | null;
  readonly element: ElementId | null;
  readonly isBoss: boolean;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly spd: number | null;
  readonly affixes: readonly NormalizedPactAffix[];
}

interface RenderableSlotSnapshot {
  readonly displayIdx: number;
  readonly displaySlotNumber: number;
  readonly slotIndex: number;
  readonly unit: NormalizedPactUnit;
  readonly isLivingActive: boolean;
  readonly isRecommended: boolean;
  readonly element: ElementId | null;
  readonly clan: ClanId | null;
  readonly speciesId: string;
}

interface NormalizedTargetBaseStats {
  readonly maxHp: number | null;
  readonly atk: number | null;
  readonly def: number | null;
  readonly spd: number | null;
}

interface NormalizedPactRequest {
  readonly targetIndex: number;
  readonly targetName: string;
  readonly targetSpeciesId: string;
  readonly targetClan: ClanId | null;
  readonly targetElement: ElementId | null;
  readonly targetIsBoss: boolean;
  readonly targetAffixIds: readonly string[];
  readonly targetAlreadyInCodex: boolean | undefined;
  readonly targetRoleLabel: string;
  readonly targetBaseStats: NormalizedTargetBaseStats | null;
  readonly chancePct: number;
  readonly slots: readonly RenderableSlotSnapshot[];
  readonly recommendedSlotIndex: number | undefined;
}

function readRenderableSlotSnapshot(
  slot: unknown,
  displayIdx = 0,
): RenderableSlotSnapshot | null {
  if (!isSafeRecord(slot)) {
    return null;
  }
  const rawSlotIndex = readPropStrict(slot, 'slotIndex');
  const rawUnit = readPropStrict(slot, 'unit');
  const rawIsLivingActive = readPropStrict(slot, 'isLivingActive');
  const rawIsRecommended = readPropStrict(slot, 'isRecommended');
  if (
    rawSlotIndex === SAFE_PROP_THREW ||
    rawUnit === SAFE_PROP_THREW ||
    rawIsLivingActive === SAFE_PROP_THREW ||
    rawIsRecommended === SAFE_PROP_THREW
  ) {
    return null;
  }
  if (
    typeof rawSlotIndex !== 'number' ||
    !Number.isInteger(rawSlotIndex) ||
    rawSlotIndex < 0 ||
    !isSafeRecord(rawUnit)
  ) {
    return null;
  }
  const uSpeciesId = readPropStrict(rawUnit, 'speciesId');
  const uName = readPropStrict(rawUnit, 'name');
  const uClan = readPropStrict(rawUnit, 'clan');
  const uElement = readPropStrict(rawUnit, 'element');
  const uIsBoss = readPropStrict(rawUnit, 'isBoss');
  const uHp = readPropStrict(rawUnit, 'hp');
  const uMaxHp = readPropStrict(rawUnit, 'maxHp');
  const uShield = readPropStrict(rawUnit, 'shield');
  const uSpd = readPropStrict(rawUnit, 'spd');
  const uAffixes = readPropStrict(rawUnit, 'affixes');
  if (uName === SAFE_PROP_THREW || uHp === SAFE_PROP_THREW || uMaxHp === SAFE_PROP_THREW) {
    return null;
  }

  const affixes: NormalizedPactAffix[] = [];
  if (uAffixes !== SAFE_PROP_THREW && isSafeArray(uAffixes)) {
    const affixLimit = safeBoundedLength(uAffixes, MAX_PACT_AFFIXES);
    for (let j = 0; j < affixLimit; j += 1) {
      if (!safeHasIndex(uAffixes, j)) {
        continue;
      }
      const rawAffix = readPropStrict(uAffixes, String(j));
      if (rawAffix === SAFE_PROP_THREW || !isSafeRecord(rawAffix)) {
        continue;
      }
      const aId = readPropStrict(rawAffix, 'id');
      const aName = readPropStrict(rawAffix, 'name');
      const aPolarity = readPropStrict(rawAffix, 'polarity');
      const aSummary = readPropStrict(rawAffix, 'summary');
      if (
        aId === SAFE_PROP_THREW &&
        aName === SAFE_PROP_THREW &&
        aPolarity === SAFE_PROP_THREW &&
        aSummary === SAFE_PROP_THREW
      ) {
        continue;
      }
      affixes.push({
        id: typeof aId === 'string' ? aId : '',
        name: typeof aName === 'string' ? aName : '',
        polarity: resolveSafeAffixPolarity(aPolarity),
        summary: typeof aSummary === 'string' ? aSummary : '',
      });
    }
  }

  const safeSpeciesId = boundedPactTrim(uSpeciesId, 128);
  const safeClan = resolveSafeClan(uClan);
  const safeElement = resolveSafeElement(uElement);
  const safeIsBoss =
    uIsBoss !== SAFE_PROP_THREW && typeof uIsBoss === 'boolean'
      ? uIsBoss
      : SPECIES_PREVIEW_BY_ID.get(safeSpeciesId)?.isBoss === true;
  const maxHp = Math.max(1, safeInt(uMaxHp, 1));
  const hp = uHp === Number.POSITIVE_INFINITY ? maxHp : safeInt(uHp, 0);

  return {
    displayIdx,
    displaySlotNumber: displayIdx + 1,
    slotIndex: rawSlotIndex,
    unit: {
      speciesId: safeSpeciesId,
      name: resolveSafeName(uName),
      clan: safeClan,
      element: safeElement,
      isBoss: safeIsBoss,
      hp,
      maxHp,
      shield: safeInt(uShield, 0),
      spd: resolveOptionalStatInt(uSpd, 1),
      affixes,
    },
    isLivingActive: Boolean(rawIsLivingActive),
    isRecommended: Boolean(rawIsRecommended),
    element: safeElement,
    clan: safeClan,
    speciesId: safeSpeciesId,
  };
}

function normalizePactReplaceRequest(raw: unknown): NormalizedPactRequest | null {
  if (!isSafeRecord(raw)) {
    return null;
  }
  const rawTargetIndex = readPropStrict(raw, 'targetIndex');
  const rawTargetName = readPropStrict(raw, 'targetName');
  const rawTargetSpeciesId = readPropStrict(raw, 'targetSpeciesId');
  const rawTargetClan = readPropStrict(raw, 'targetClan');
  const rawTargetElement = readPropStrict(raw, 'targetElement');
  const rawTargetIsBoss = readPropStrict(raw, 'targetIsBoss');
  const rawTargetAffixIds = readPropStrict(raw, 'targetAffixIds');
  const rawTargetAlreadyInCodex = readPropStrict(raw, 'targetAlreadyInCodex');
  const rawTargetRoleLabel = readPropStrict(raw, 'targetRoleLabel');
  const rawTargetBaseStats = readPropStrict(raw, 'targetBaseStats');
  const rawChancePct = readPropStrict(raw, 'chancePct');
  const rawSlots = readPropStrict(raw, 'slots');
  const rawRecommendedSlotIndex = readPropStrict(raw, 'recommendedSlotIndex');

  if (
    rawTargetIndex === SAFE_PROP_THREW ||
    rawTargetName === SAFE_PROP_THREW ||
    rawTargetSpeciesId === SAFE_PROP_THREW ||
    rawTargetClan === SAFE_PROP_THREW ||
    rawTargetElement === SAFE_PROP_THREW ||
    rawTargetAlreadyInCodex === SAFE_PROP_THREW ||
    rawTargetRoleLabel === SAFE_PROP_THREW ||
    rawTargetBaseStats === SAFE_PROP_THREW ||
    rawChancePct === SAFE_PROP_THREW ||
    rawSlots === SAFE_PROP_THREW ||
    rawRecommendedSlotIndex === SAFE_PROP_THREW
  ) {
    return null;
  }

  let targetBaseStats: NormalizedTargetBaseStats | null = null;
  if (isSafeRecord(rawTargetBaseStats)) {
    const rawMaxHp = readPropStrict(rawTargetBaseStats, 'maxHp');
    const rawAtk = readPropStrict(rawTargetBaseStats, 'atk');
    const rawDef = readPropStrict(rawTargetBaseStats, 'def');
    const rawSpd = readPropStrict(rawTargetBaseStats, 'spd');
    if (
      rawMaxHp !== SAFE_PROP_THREW ||
      rawAtk !== SAFE_PROP_THREW ||
      rawDef !== SAFE_PROP_THREW ||
      rawSpd !== SAFE_PROP_THREW
    ) {
      targetBaseStats = {
        maxHp: resolveOptionalStatInt(rawMaxHp, 1),
        atk: resolveOptionalStatInt(rawAtk, 1),
        def: resolveOptionalStatInt(rawDef, 0),
        spd: resolveOptionalStatInt(rawSpd, 1),
      };
    }
  }

  const slots: RenderableSlotSnapshot[] = [];
  if (isSafeArray(rawSlots)) {
    const slotLimit = safeBoundedLength(rawSlots, MAX_PACT_SLOTS);
    for (let i = 0; i < slotLimit; i += 1) {
      if (!safeHasIndex(rawSlots, i)) {
        continue;
      }
      const rawSlot = readPropStrict(rawSlots, String(i));
      if (rawSlot === SAFE_PROP_THREW) {
        continue;
      }
      const snap = readRenderableSlotSnapshot(rawSlot, i);
      if (snap !== null) {
        slots.push(snap);
      }
    }
  }

  const targetAffixIds: string[] = [];
  if (rawTargetAffixIds !== SAFE_PROP_THREW && isSafeArray(rawTargetAffixIds)) {
    const tAffixLimit = safeBoundedLength(rawTargetAffixIds, MAX_PACT_AFFIXES);
    for (let i = 0; i < tAffixLimit; i += 1) {
      if (!safeHasIndex(rawTargetAffixIds, i)) continue;
      const aid = readPropStrict(rawTargetAffixIds, String(i));
      if (aid !== SAFE_PROP_THREW && typeof aid === 'string') {
        const trimmed = boundedPactTrim(aid, 64);
        if (trimmed.length > 0) targetAffixIds.push(trimmed);
      }
    }
  }
  const safeTargetSpeciesId = boundedPactTrim(rawTargetSpeciesId, 128);
  const safeTargetIsBoss =
    rawTargetIsBoss !== SAFE_PROP_THREW && typeof rawTargetIsBoss === 'boolean'
      ? rawTargetIsBoss
      : SPECIES_PREVIEW_BY_ID.get(safeTargetSpeciesId)?.isBoss === true;

  return {
    targetIndex: resolveSafeTargetIndex(rawTargetIndex),
    targetName: resolveSafeName(rawTargetName),
    targetSpeciesId: safeTargetSpeciesId,
    targetClan: resolveSafeClan(rawTargetClan),
    targetElement: resolveSafeElement(rawTargetElement),
    targetIsBoss: safeTargetIsBoss,
    targetAffixIds,
    targetAlreadyInCodex:
      typeof rawTargetAlreadyInCodex === 'boolean' ? rawTargetAlreadyInCodex : undefined,
    targetRoleLabel: boundedPactTrim(rawTargetRoleLabel, 64),
    targetBaseStats,
    chancePct: clampPct(rawChancePct),
    slots,
    recommendedSlotIndex:
      typeof rawRecommendedSlotIndex === 'number' && Number.isFinite(rawRecommendedSlotIndex)
        ? rawRecommendedSlotIndex
        : undefined,
  };
}

function buildPactRequestSignature(request: NormalizedPactRequest): string {
  const stats = request.targetBaseStats;
  const statsSig =
    stats !== null
      ? `${stats.maxHp ?? ''}:${stats.atk ?? ''}:${stats.def ?? ''}:${stats.spd ?? ''}`
      : '';
  let sig =
    `${getHiDpiRatio()}${SIG_FIELD}${request.targetIndex}${SIG_FIELD}${request.targetName}` +
    `${SIG_FIELD}${request.targetSpeciesId}${SIG_FIELD}${request.targetClan ?? ''}` +
    `${SIG_FIELD}${request.targetElement ?? ''}${SIG_FIELD}${request.targetIsBoss ? '1' : '0'}` +
    `${SIG_FIELD}${request.targetAffixIds.join(',')}` +
    `${SIG_FIELD}${request.targetAlreadyInCodex !== undefined ? (request.targetAlreadyInCodex ? '1' : '0') : ''}` +
    `${SIG_FIELD}${request.targetRoleLabel}${SIG_FIELD}${statsSig}` +
    `${SIG_FIELD}${request.chancePct}` +
    `${SIG_FIELD}${request.recommendedSlotIndex !== undefined ? String(request.recommendedSlotIndex) : ''}`;
  const slots = request.slots;
  const slotLimit = safeBoundedLength(slots, MAX_PACT_SLOTS);
  sig += `${SIG_RECORD}${slotLimit}`;
  for (let i = 0; i < slotLimit; i += 1) {
    if (!safeHasIndex(slots, i)) {
      continue;
    }
    const slot = slots[i];
    if (!slot) {
      continue;
    }
    const u = slot.unit;
    sig +=
      `${SIG_RECORD}${slot.displayIdx}:${slot.slotIndex}${SIG_FIELD}${slot.isLivingActive ? '1' : '0'}` +
      `${SIG_FIELD}${slot.isRecommended ? '1' : '0'}${SIG_FIELD}${u.speciesId}` +
      `${SIG_FIELD}${u.name}${SIG_FIELD}${u.clan ?? ''}${SIG_FIELD}${u.element ?? ''}${SIG_FIELD}${u.isBoss ? '1' : '0'}` +
      `${SIG_FIELD}${u.hp}${SIG_FIELD}${u.maxHp}${SIG_FIELD}${u.shield}${SIG_FIELD}${u.spd ?? ''}`;
    const affixes = u.affixes;
    const affixLimit = safeBoundedLength(affixes, MAX_PACT_AFFIXES);
    sig += `${SIG_FIELD}${affixLimit}`;
    for (let j = 0; j < affixLimit; j += 1) {
      if (!safeHasIndex(affixes, j)) {
        continue;
      }
      const a = affixes[j];
      if (!a) {
        continue;
      }
      sig += `${SIG_FIELD}${a.id}:${a.name}:${a.polarity}:${a.summary}`;
    }
  }
  return sig;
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
  return Math.max(0, Math.min(100, Math.round(value)));
}

const MAX_PACT_TRIM_SCAN = 1024;

function isPactWsCode(code: number): boolean {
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

function boundedPactTrim(raw: unknown, maxLen = 128): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_PACT_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isPactWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isPactWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function resolveSafeName(value: unknown, fallback = '未知异兽'): string {
  const trimmed = boundedPactTrim(value, 128);
  return trimmed.length > 0 ? trimmed : fallback;
}

function resolveSafeTargetIndex(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function resolveOptionalStatInt(value: unknown, min: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    return null;
  }
  return Math.round(value);
}

function resolveUnitHpState(unit: NormalizedPactUnit): {
  readonly hp: number;
  readonly maxHp: number;
  readonly isFainted: boolean;
} {
  return { hp: unit.hp, maxHp: unit.maxHp, isFainted: unit.hp <= 0 };
}

function getHiDpiRatio(): number {
  let raw = 1;
  if (typeof window !== 'undefined' && window !== null) {
    try {
      raw = window.devicePixelRatio;
    } catch {
      return 1;
    }
  }
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function zeroCanvasSafe(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
  } catch {
    // Best-effort canvas width teardown.
  }
  try {
    canvas.height = 0;
  } catch {
    // Best-effort canvas height teardown.
  }
}

function setDatasetSafe(
  el: HTMLElement,
  datasetKey: string,
  attrName: string,
  value: string | null,
): void {
  if (value === null) {
    try {
      const ds = (el as { readonly dataset?: Record<string, string | undefined> | null }).dataset;
      if (ds != null && typeof ds === 'object') {
        delete ds[datasetKey];
        return;
      }
    } catch {
      // Fall back to removeAttribute when dataset getter/delete throws.
    }
    try {
      el.removeAttribute?.(attrName);
    } catch {
      // Ignore throwing/missing removeAttribute stub.
    }
    return;
  }
  try {
    const ds = (el as { readonly dataset?: Record<string, string | undefined> | null }).dataset;
    if (ds != null && typeof ds === 'object') {
      ds[datasetKey] = value;
      return;
    }
  } catch {
    // Fall back to setAttribute when dataset getter/setter throws.
  }
  try {
    el.setAttribute?.(attrName, value);
  } catch {
    // Ignore throwing/missing setAttribute stub.
  }
}

function drawMiniSprite(
  canvas: HTMLCanvasElement,
  speciesId: string,
  clan: ClanId,
  element: ElementId,
  facing: 'left' | 'right',
  isBoss = false,
  affixes?: readonly string[],
): void {
  const cssSize = SPRITE_SIZES.icon;
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));
  try {
    canvas.width = target;
    canvas.height = target;
    if (canvas.style) {
      canvas.style.width = `${cssSize}px`;
      canvas.style.height = `${cssSize}px`;
    }
  } catch {
    zeroCanvasSafe(canvas);
    return;
  }

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    ctx = null;
  }
  if (!ctx) {
    zeroCanvasSafe(canvas);
    return;
  }
  try {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssSize, cssSize);
    drawCreature(
      ctx,
      {
        speciesId,
        clan,
        element,
        facing,
        isBoss,
        ...(affixes !== undefined && affixes.length > 0 ? { affixes } : {}),
      },
      cssSize / 2,
      cssSize / 2,
      cssSize,
      0,
    );
  } catch {
    zeroCanvasSafe(canvas);
  }
}

let nextPactReplaceId = 1;

const AFFIX_POLARITY_GLYPHS: Readonly<Record<UnitView['affixes'][number]['polarity'], string>> = {
  positive: '▲',
  tradeoff: '◆',
  cursed: '▼',
};

function resolveSafeClan(clan: unknown): ClanId | null {
  return typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, clan)
    ? (clan as ClanId)
    : null;
}

function resolveSafeElement(element: unknown): ElementId | null {
  return typeof element === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element)
    ? (element as ElementId)
    : null;
}

function formatClanElementLabel(clan: unknown, element: unknown): string {
  const safeClan = resolveSafeClan(clan);
  const safeElement = resolveSafeElement(element);
  const clanName = safeClan !== null ? CLAN_LABELS[safeClan].name : '未知族系';
  const elementLabel = safeElement !== null ? `${ELEMENT_LABELS[safeElement]}行` : '未知五行';
  return `${clanName} · ${elementLabel}`;
}

function resolveSafeAffixPolarity(
  polarity: unknown,
): UnitView['affixes'][number]['polarity'] {
  return typeof polarity === 'string' &&
    Object.prototype.hasOwnProperty.call(AFFIX_POLARITY_GLYPHS, polarity)
    ? (polarity as UnitView['affixes'][number]['polarity'])
    : 'tradeoff';
}

const AFFIX_STATUS_SHORT_LABELS: Readonly<Record<string, string>> = {
  corrode: '蚀',
  seal: '印',
  echo: '鸣',
  ember: '烬',
  weakness: '虚弱',
  vulnerable: '易伤',
  charge_lock: '封能',
};

function formatSignedInt(value: number): string {
  const n = Math.round(value);
  return n > 0 ? `+${n}` : String(n);
}

function formatSignedBpPct(bp: number): string {
  const pct = Math.round(bp / 10) / 10;
  const text = Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace(/\.0$/, '');
  return pct > 0 ? `+${text}%` : `${text}%`;
}

function formatCompactStatTerm(
  label: string,
  flat: number | undefined,
  bp: number | undefined,
): string | null {
  const hasFlat = typeof flat === 'number' && Number.isFinite(flat) && flat !== 0;
  const hasBp = typeof bp === 'number' && Number.isFinite(bp) && bp !== 0;
  if (hasFlat && hasBp) {
    return `${label}${formatSignedInt(flat)}/${formatSignedBpPct(bp)}`;
  }
  if (hasFlat) {
    return `${label}${formatSignedInt(flat)}`;
  }
  if (hasBp) {
    return `${label}${formatSignedBpPct(bp)}`;
  }
  return null;
}

function buildCompactAffixSummary(def: (typeof CONTENT_PACK.affixes)[number]): string {
  const parts: string[] = [];
  if (Array.isArray(def.effects)) {
    for (const eff of def.effects) {
      if (eff.hook === 'on_battle_start' && eff.op.op === 'add_shield' && eff.op.amount > 0) {
        parts.push(`首盾+${Math.round(eff.op.amount)}`);
      }
    }
  }
  const stat = def.statMod;
  if (stat !== undefined) {
    const hpTerm = formatCompactStatTerm('血', stat.hpFlat, stat.maxHpBp);
    if (hpTerm !== null) parts.push(hpTerm);
    const atkTerm = formatCompactStatTerm('攻', stat.atkFlat, stat.atkBp);
    if (atkTerm !== null) parts.push(atkTerm);
    const defTerm = formatCompactStatTerm('防', stat.defFlat, stat.defBp);
    if (defTerm !== null) parts.push(defTerm);
    const spdTerm = formatCompactStatTerm('速', stat.spdFlat, undefined);
    if (spdTerm !== null) parts.push(spdTerm);
    if (
      typeof stat.pactBonusBp === 'number' &&
      Number.isFinite(stat.pactBonusBp) &&
      stat.pactBonusBp !== 0
    ) {
      parts.push(`结契${formatSignedBpPct(stat.pactBonusBp)}`);
    }
  }
  if (Array.isArray(def.effects)) {
    for (const eff of def.effects) {
      if (eff.hook !== 'on_hit') continue;
      if (eff.op.op === 'apply_weakness' && eff.op.stacks > 0) {
        parts.push(`首虚弱+${Math.round(eff.op.stacks)}`);
      } else if (eff.op.op === 'apply_status' && eff.op.stacks > 0) {
        const statusId = eff.op.statusId;
        const shortLabel = Object.prototype.hasOwnProperty.call(AFFIX_STATUS_SHORT_LABELS, statusId)
          ? AFFIX_STATUS_SHORT_LABELS[statusId]
          : null;
        if (shortLabel !== null) {
          parts.push(`首${shortLabel}+${Math.round(eff.op.stacks)}`);
        }
      }
    }
  }
  return parts.join(' ');
}

interface CompactAffixEntry {
  readonly rawDescription: string;
  readonly compact: string;
}

const AFFIX_COMPACT_BY_ID: ReadonlyMap<string, CompactAffixEntry> = new Map(
  CONTENT_PACK.affixes.map((affix) => [
    affix.id,
    {
      rawDescription: affix.description.trim(),
      compact: buildCompactAffixSummary(affix),
    },
  ]),
);

const CLAN_TACTICAL_ROLE_SHORT: Readonly<Record<ClanId, string>> = {
  corrode: '侵蚀·削甲',
  seal: '叠印·厚盾',
  echo: '蓄鸣·先手',
  ember: '燃血·爆发',
};

interface SpeciesPreviewMeta {
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly isBoss: boolean;
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

const BOSS_SPECIES_IDS: ReadonlySet<string> = (() => {
  const out = new Set<string>();
  for (const enc of CONTENT_PACK.encounters) {
    if (enc.tier !== 'boss') continue;
    if (typeof enc.speciesId === 'string' && enc.speciesId.length > 0) {
      out.add(enc.speciesId);
    }
    if (Array.isArray(enc.enemySlots)) {
      for (const slot of enc.enemySlots) {
        if (slot != null && slot.row === 'front' && typeof slot.speciesId === 'string' && slot.speciesId.length > 0) {
          out.add(slot.speciesId);
        }
      }
    }
  }
  return out;
})();

const SPECIES_PREVIEW_BY_ID: ReadonlyMap<string, SpeciesPreviewMeta> = new Map(
  CONTENT_PACK.species.map((sp) => [
    sp.id,
    {
      clan: sp.clan,
      element: sp.element,
      isBoss: sp.rarity === 'boss' || BOSS_SPECIES_IDS.has(sp.id),
      maxHp: sp.baseStats.maxHp,
      atk: sp.baseStats.atk,
      def: sp.baseStats.def,
      spd: sp.baseStats.spd,
    },
  ]),
);

const CLAN_DIFF_SHORT_NAMES: Readonly<Record<ClanId, string>> = {
  corrode: '蚀渊',
  seal: '刻印',
  echo: '幽鸣',
  ember: '残薪',
};

type PactReplaceDiffTone = 'positive' | 'tradeoff' | 'warn' | 'neutral';

interface PactReplaceDiffChip {
  readonly tone: PactReplaceDiffTone;
  readonly label: string;
  readonly title: string;
}

function buildReplacementTacticalDiffChips(
  unitEl: ElementId | null,
  unitClan: ClanId | null,
  targetEl: ElementId | null,
  targetClan: ClanId | null,
  beforeElCounts: ReadonlyMap<ElementId, number>,
  beforeClanCounts: ReadonlyMap<ClanId, number>,
  isFainted = false,
): readonly PactReplaceDiffChip[] {
  const chips: PactReplaceDiffChip[] = [];
  const faintedNote = isFainted
    ? '（该席位当前已力竭，本战暂无法出战或提供同族结契加成，仅影响休整后全队配置）'
    : '';

  if (targetEl !== null && unitEl !== null) {
    const unitElLabel = ELEMENT_LABELS[unitEl];
    const targetElLabel = ELEMENT_LABELS[targetEl];
    if (unitEl === targetEl) {
      chips.push({
        tone: 'neutral',
        label: `◇ 保持${unitElLabel}行`,
        title: `目标同为${unitElLabel}行，替换后五行覆盖不变`,
      });
    } else {
      const addsNewElement = (beforeElCounts.get(targetEl) ?? 0) === 0;
      const losesUniqueElement = (beforeElCounts.get(unitEl) ?? 0) === 1;
      if (addsNewElement) {
        chips.push({
          tone: 'positive',
          label: `▲ 补${targetElLabel}行`,
          title: `替换后新增${targetElLabel}行覆盖，扩展五行克制与破招手段`,
        });
      }
      if (losesUniqueElement) {
        chips.push({
          tone: 'warn',
          label: `▼ 失唯一${unitElLabel}行`,
          title: `该席位是队内唯一${unitElLabel}行，替换后将失去${unitElLabel}行克制与破招覆盖${faintedNote}`,
        });
      }
      if (!addsNewElement && !losesUniqueElement) {
        chips.push({
          tone: 'neutral',
          label: `◇ 换${targetElLabel}行（不失覆盖）`,
          title: `队内已有其他${unitElLabel}行成员，换入${targetElLabel}行不会丢失五行覆盖`,
        });
      }
    }
  }

  if (targetClan !== null && unitClan !== null) {
    const targetShort = CLAN_DIFF_SHORT_NAMES[targetClan];
    const targetFull = CLAN_LABELS[targetClan].name;
    const unitShort = CLAN_DIFF_SHORT_NAMES[unitClan];
    const unitFull = CLAN_LABELS[unitClan].name;
    const beforeTarget = beforeClanCounts.get(targetClan) ?? 0;
    const beforeSlot = beforeClanCounts.get(unitClan) ?? 0;

    if (unitClan === targetClan) {
      if (beforeSlot >= 2) {
        chips.push({
          tone: 'neutral',
          label: `◇ 保${targetShort}×${beforeSlot}`,
          title: `替换后队内仍保持 ${beforeSlot} 只${targetFull}，同族配对不变`,
        });
      }
    } else {
      const afterTarget = beforeTarget + 1;
      const afterSlot = beforeSlot - 1;
      if (afterTarget >= 2) {
        chips.push({
          tone: 'positive',
          label: `▲ 凑${targetShort}×${afterTarget}`,
          title: `替换后队内${targetFull}达 ${afterTarget} 只，便于打同族连携并提升后续同族结契率`,
        });
      }
      if (beforeSlot >= 2) {
        if (afterSlot < 2) {
          chips.push({
            tone: 'warn',
            label: `▼ 断${unitShort}×${beforeSlot}`,
            title: `替换后队内${unitFull}将由 ${beforeSlot} 只降至 1 只，失去同族配对连携${faintedNote}`,
          });
        } else {
          chips.push({
            tone: 'tradeoff',
            label: `◆ 降${unitShort}×${beforeSlot}→${afterSlot}`,
            title: `替换后队内${unitFull}由 ${beforeSlot} 只降至 ${afterSlot} 只${faintedNote}`,
          });
        }
      }
    }
  }

  return chips;
}

const SUBTITLE_PRIMARY_PREFIX = '结契成功后将替换所选席位（失败不替换）';
const SUBTITLE_DEFAULT_PRIMARY_LINE = `${SUBTITLE_PRIMARY_PREFIX}· 按 [1]/[2]/[3] 直选 · [Enter]/[P] 确认推荐位 · [Esc] 取消`;

interface SlotStatDisplay {
  readonly text: string;
  readonly title: string;
  readonly baseStats?: { readonly atk: number; readonly def: number; readonly spd: number };
}

function formatSubtitlePrimaryLineFromSnapshots(
  snapshots: readonly RenderableSlotSnapshot[],
  isCodexOnlyRecommended: boolean,
): string {
  const selectableKeys: string[] = [];
  for (let i = 0; i < snapshots.length; i += 1) {
    const snap = snapshots[i]!;
    if (snap.displayIdx >= 3 || snap.isLivingActive) {
      continue;
    }
    selectableKeys.push(`[${snap.displaySlotNumber}]`);
  }
  const confirmCue = isCodexOnlyRecommended
    ? '[Enter]/[P] 确认仅入谱'
    : '[Enter]/[P] 确认推荐位';
  if (selectableKeys.length === 0) {
    return `${SUBTITLE_PRIMARY_PREFIX}· ${confirmCue} · [Esc] 取消`;
  }
  return `${SUBTITLE_PRIMARY_PREFIX}· 按 ${selectableKeys.join('/')} 直选 · ${confirmCue} · [Esc] 取消`;
}

function resolveSlotStatDisplay(
  unit: NormalizedPactUnit,
  safeUnitClan: ClanId | null,
  preResolvedSpeciesId?: string,
): SlotStatDisplay | null {
  const speciesId = preResolvedSpeciesId !== undefined ? preResolvedSpeciesId : unit.speciesId;
  const speciesPreview = speciesId.length > 0 ? SPECIES_PREVIEW_BY_ID.get(speciesId) : undefined;
  const resolvedClan = safeUnitClan ?? speciesPreview?.clan;
  const roleShort =
    resolvedClan !== undefined &&
    Object.prototype.hasOwnProperty.call(CLAN_TACTICAL_ROLE_SHORT, resolvedClan)
      ? CLAN_TACTICAL_ROLE_SHORT[resolvedClan]
      : '';
  const unitSpd = unit.spd;

  if (speciesPreview !== undefined) {
    const atk = safeInt(speciesPreview.atk, 1);
    const def = safeInt(speciesPreview.def, 0);
    const baseSpd = safeInt(speciesPreview.spd, 1);
    const text = `基础：攻 ${atk} · 防 ${def} · 速 ${baseSpd}`;
    const liveSpdNote =
      unitSpd !== null && unitSpd !== baseSpd ? `（当前速 ${unitSpd}）` : '';
    const title =
      roleShort.length > 0
        ? `定位：${roleShort} · 种族基础 攻 ${atk} · 防 ${def} · 速 ${baseSpd}${liveSpdNote}`
        : `种族基础 攻 ${atk} · 防 ${def} · 速 ${baseSpd}${liveSpdNote}`;
    return { text, title, baseStats: { atk, def, spd: baseSpd } };
  }

  if (unitSpd !== null) {
    const text = `速 ${unitSpd}`;
    const title =
      roleShort.length > 0 ? `定位：${roleShort} · 当前速 ${unitSpd}` : `当前速 ${unitSpd}`;
    return { text, title };
  }

  return null;
}

const CODEX_ONLY_DEFAULT_LABEL = '[0] 仅结契入谱（保留当前三兽）';
const CODEX_ONLY_RECOMMENDED_LABEL = '◆ 推荐仅入谱 · [0] 保留当前三兽';
const CODEX_ONLY_DEFAULT_TITLE =
  '结契成功后仅收录进兽谱，保留当前全部三兽不换阵（弹窗内按 [0]；战中按 [Shift+P] 可跳过本窗直接仅入谱）';
const CODEX_ONLY_NEW_SPECIES_TITLE =
  '结契成功后永久收录新种进兽谱并计入共鸣，保留当前全部三兽不换阵（弹窗内按 [0]；战中按 [Shift+P] 可跳过本窗直接仅入谱）';
const CODEX_ONLY_BOUND_SPECIES_TITLE =
  '该异兽已入兽谱；按 [0] 仅结契保留当前全部三兽不换阵（战中按 [Shift+P] 可跳过本窗直接仅入谱）';
const CODEX_ONLY_DEFAULT_ARIA =
  '仅结契入谱，保留当前三兽（弹窗内快捷键 0；战中按 Shift+P 可跳过本窗直接仅入谱）';
const CODEX_ONLY_RECOMMENDED_ARIA =
  '推荐仅结契入谱，保留当前三兽（弹窗内快捷键 0、Enter 或 P；战中按 Shift+P 可跳过本窗直接仅入谱）';

interface PactReplaceRecommendation {
  readonly effectiveRecommendedSlot: number;
  readonly isCodexOnlyRecommended: boolean;
  readonly hasMatchingLivingSlot: boolean;
}

function resolvePactReplaceRecommendation(
  request: NormalizedPactRequest,
): PactReplaceRecommendation {
  const normalizedTargetSpeciesId = request.targetSpeciesId;
  const renderableSlots = request.slots;
  const rawRecIdx = request.recommendedSlotIndex;
  const isExplicitCodexOnly = rawRecIdx === -1;
  let effectiveRecommendedSlot = -1;
  let isCodexOnlyRecommended = false;

  if (isExplicitCodexOnly) {
    effectiveRecommendedSlot = -1;
    isCodexOnlyRecommended = true;
  } else {
    const recommendedCandidate =
      typeof rawRecIdx === 'number' && Number.isInteger(rawRecIdx) && rawRecIdx >= 0
        ? renderableSlots.find((s) => s.slotIndex === rawRecIdx && !s.isLivingActive)
        : renderableSlots.find((s) => s.isRecommended && !s.isLivingActive);
    const fallbackSelectable = renderableSlots.find((s) => !s.isLivingActive);
    effectiveRecommendedSlot =
      recommendedCandidate?.slotIndex ?? fallbackSelectable?.slotIndex ?? -1;
    isCodexOnlyRecommended = effectiveRecommendedSlot === -1;
  }

  const hasMatchingLivingSlot =
    normalizedTargetSpeciesId.length > 0 &&
    renderableSlots.some((snap) => {
      if (resolveUnitHpState(snap.unit).isFainted) {
        return false;
      }
      return snap.speciesId === normalizedTargetSpeciesId;
    });

  return {
    effectiveRecommendedSlot,
    isCodexOnlyRecommended,
    hasMatchingLivingSlot,
  };
}

function formatPactReplaceGuidanceNote(
  recommendation: PactReplaceRecommendation,
  targetAlreadyInCodex: boolean | undefined,
): string {
  const { isCodexOnlyRecommended, hasMatchingLivingSlot } = recommendation;
  if (isCodexOnlyRecommended) {
    if (hasMatchingLivingSlot) {
      return targetAlreadyInCodex === false
        ? '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位，永久收录新种并计入共鸣'
        : '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位';
    }
    return targetAlreadyInCodex === false
      ? '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱，永久收录新种并计入共鸣'
      : '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱';
  }

  if (targetAlreadyInCodex === false) {
    return '◇ 换位仅调整本局阵容，已入谱异兽永久保留；按 [0] 留当前三兽，仍永久收录新种并计入共鸣。';
  }
  if (targetAlreadyInCodex === true) {
    return '◇ 该异兽已入兽谱，换位仅调本局战阵与词条（原入谱永久保留）；按 [0] 可留当前三兽。';
  }
  return '◇ 换位仅调整本局阵容，已入谱异兽永久保留；按 [0] 留当前三兽，仍可将目标结契入谱。';
}

/**
 * Resolves a concise, player-facing guidance cue for full-party (3/3) pact replacement:
 * - Reassures first-night players on new species that replacing only changes this run's active
 *   squad (existing Codex entries remain permanently) while `[0]` keeps all 3 beasts and still
 *   permanently binds the new species to the Codex & resonance.
 * - Clarifies already-bound species replacements are purely for this run's combat/affixes.
 * - Preserves duplicate-species and no-replaceable-slot `[0]` recommendation copy.
 */
export function resolvePactReplaceGuidanceNote(
  request: PactReplaceRequest | null | undefined,
): string {
  const normalized = normalizePactReplaceRequest(request);
  if (normalized === null) {
    return '';
  }
  return formatPactReplaceGuidanceNote(
    resolvePactReplaceRecommendation(normalized),
    normalized.targetAlreadyInCodex,
  );
}

export function mountPactReplaceModal(
  container: HTMLElement,
  handlers: PactReplaceModalHandlers,
): PactReplaceModalController {
  const containerOwnerDoc = (() => {
    try {
      return (container as { readonly ownerDocument?: Document | null }).ownerDocument ?? null;
    } catch {
      return null;
    }
  })();
  const ownerDoc: Document | null = canCreateElementOnDoc(containerOwnerDoc)
    ? containerOwnerDoc
    : typeof document !== 'undefined' && canCreateElementOnDoc(document)
      ? document
      : null;
  const getActiveElement = (): Element | null => {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    if (liveDoc !== null) {
      try {
        const active = liveDoc.activeElement;
        if (active != null) {
          return active;
        }
      } catch {
        // Fall through to container ownerDocument fallback.
      }
    }
    if (containerOwnerDoc !== null && containerOwnerDoc !== liveDoc) {
      try {
        return containerOwnerDoc.activeElement ?? null;
      } catch {
        return null;
      }
    }
    return null;
  };
  const createEl = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    const doc = canCreateElementOnDoc(liveDoc) ? liveDoc : ownerDoc;
    if (doc === null) {
      throw new Error('PactReplaceModal requires a Document with createElement()');
    }
    const el = doc.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  };

  let destroyed = false;
  let openState = false;
  let currentRequest: NormalizedPactRequest | null = null;
  let currentRequestSource: PactReplaceRequest | null = null;
  let lastRenderSignature: string | null = null;
  let effectiveRecommendedSlot = -1;
  let previouslyFocused: FocusableLike | null = null;
  let autoFocusedDefaultBtn: HTMLButtonElement | null = null;
  let renderedSlotButtons: Array<{
    readonly slotIndex: number;
    readonly disabled: boolean;
    readonly button: HTMLButtonElement;
  }> = [];

  const backdrop = createEl('div', 'nc-pact-replace-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-pact-replace-title-${nextPactReplaceId++}`;
  const card = createEl('section', 'nc-pact-replace-card nc-panel-frame');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', titleId);
  card.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-pact-replace-header');
  const titleRow = createEl('div', 'nc-pact-replace-title-row');
  const targetSpriteCanvas = createEl('canvas', 'nc-canvas-icon nc-pact-replace-target-sprite');
  targetSpriteCanvas.setAttribute('aria-hidden', 'true');
  targetSpriteCanvas.hidden = true;
  const titleEl = createEl('h2', 'nc-pact-replace-title', '');
  titleEl.id = titleId;
  const targetMetaBadge = createEl('span', 'nc-pact-replace-target-meta', '');
  targetMetaBadge.hidden = true;
  titleRow.appendChild(targetSpriteCanvas);
  titleRow.appendChild(titleEl);
  titleRow.appendChild(targetMetaBadge);

  const subtitleEl = createEl('p', 'nc-pact-replace-subtitle');
  const subtitlePrimaryLineEl = createEl('span', undefined, SUBTITLE_DEFAULT_PRIMARY_LINE);
  subtitleEl.appendChild(subtitlePrimaryLineEl);
  subtitleEl.appendChild(createEl('br', 'nc-pact-replace-subtitle-extra'));
  subtitleEl.appendChild(
    createEl(
      'span',
      'nc-pact-replace-subtitle-extra',
      '[0] 仅入谱不换阵 · 战中按 [Shift+P] 可跳过本窗直接仅入谱',
    ),
  );
  const targetStatsBar = createEl('div', 'nc-pact-replace-target-stats');
  targetStatsBar.hidden = true;
  const targetStatsText = createEl('span', 'nc-pact-replace-target-stats-text nc-num', '');
  targetStatsText.hidden = true;
  const targetCodexBadge = createEl('span', 'nc-pact-replace-codex-badge', '');
  targetCodexBadge.hidden = true;
  targetStatsBar.appendChild(targetStatsText);
  targetStatsBar.appendChild(targetCodexBadge);

  const guidanceNoteEl = createEl('p', 'nc-pact-replace-guidance', '');
  guidanceNoteEl.hidden = true;

  const recommendNoteEl = createEl('p', 'nc-pact-replace-recommend-note', '');
  recommendNoteEl.hidden = true;

  header.appendChild(titleRow);
  header.appendChild(subtitleEl);
  header.appendChild(targetStatsBar);
  header.appendChild(guidanceNoteEl);
  header.appendChild(recommendNoteEl);
  card.appendChild(header);

  // Party slot list (all 3 slots)
  const slotsGrid = createEl('div', 'nc-pact-replace-slots');
  slotsGrid.setAttribute('role', 'group');
  slotsGrid.setAttribute('aria-label', '选择要替换的队伍席位');
  card.appendChild(slotsGrid);

  // Footer
  const footer = createEl('footer', 'nc-pact-replace-footer');
  const footerHint = createEl('span', 'nc-pact-replace-hint');
  footerHint.appendChild(createEl('span', undefined, '提示：出战存活兽不可换；'));
  footerHint.appendChild(createEl('span', 'nc-sr-only', '按 [0] 仅入谱不换阵，'));
  footerHint.appendChild(createEl('span', undefined, '按数字键立即结契。'));
  footerHint.title = '出战存活兽不可换；战中按 [Shift+P] 可跳过本窗直接仅入谱。';
  const actions = createEl('div', 'nc-pact-replace-actions');
  const codexOnlyBtn = createEl(
    'button',
    'nc-btn nc-pact-replace-codex-btn',
    CODEX_ONLY_DEFAULT_LABEL,
  );
  codexOnlyBtn.type = 'button';
  setDatasetSafe(codexOnlyBtn, 'slotIndex', 'data-slot-index', '-1');
  setDatasetSafe(codexOnlyBtn, 'action', 'data-action', 'codex-only');
  codexOnlyBtn.title = CODEX_ONLY_DEFAULT_TITLE;
  codexOnlyBtn.setAttribute('aria-label', CODEX_ONLY_DEFAULT_ARIA);
  const cancelBtn = createEl('button', 'nc-btn nc-pact-replace-cancel', '取消 [Esc]');
  cancelBtn.type = 'button';
  actions.appendChild(codexOnlyBtn);
  actions.appendChild(cancelBtn);
  footer.appendChild(footerHint);
  footer.appendChild(actions);
  card.appendChild(footer);

  backdrop.appendChild(card);

  let renderedSlotCanvases: HTMLCanvasElement[] = [];

  function releaseRenderedCanvases(): void {
    zeroCanvasSafe(targetSpriteCanvas);
    const canvases = renderedSlotCanvases;
    renderedSlotCanvases = [];
    for (const canvas of canvases) {
      zeroCanvasSafe(canvas);
    }
    try {
      replaceElementChildren(slotsGrid, []);
    } catch {
      // Best-effort DOM child clearing.
    }
  }

  function captureShouldRestoreFocusBeforeClose(): boolean {
    if ((typeof document === 'undefined' || document === null) && containerOwnerDoc === null) {
      return true;
    }
    try {
      const active: unknown = getActiveElement();
      return (
        active === null ||
        isDocumentRootElement(active, ownerDoc) ||
        isNodeInside(backdrop, active)
      );
    } catch {
      return false;
    }
  }

  function canRestorePreviousFocusBeforeClose(): boolean {
    const target = previouslyFocused;
    if (target === null) {
      return false;
    }
    try {
      return (
        !isDocumentRootElement(target, ownerDoc) &&
        captureShouldRestoreFocusBeforeClose() &&
        isElementVisible(target)
      );
    } catch {
      return false;
    }
  }

  function restoreFocus(shouldRestore: boolean): void {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (!shouldRestore || target === null || isDocumentRootElement(target, ownerDoc)) {
      return;
    }
    try {
      focusElementSafely(target);
    } catch {
      // Ignore restricted/detached DOM focus errors.
    }
  }

  function closeInternal(): void {
    let shouldRestore = false;
    try {
      shouldRestore = !hasHigherOpenDialog(true) && canRestorePreviousFocusBeforeClose();
    } catch {
      shouldRestore = false;
    } finally {
      openState = false;
      currentRequest = null;
      currentRequestSource = null;
      lastRenderSignature = null;
      effectiveRecommendedSlot = -1;
      autoFocusedDefaultBtn = null;
      renderedSlotButtons = [];
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted/throwing backdrop.hidden stub.
      }
      try {
        guidanceNoteEl.hidden = true;
        guidanceNoteEl.textContent = '';
        setDatasetSafe(guidanceNoteEl, 'guidanceTone', 'data-guidance-tone', null);
        removeClassSafe(
          guidanceNoteEl,
          'nc-pact-replace-guidance--new-species',
          'nc-pact-replace-guidance--general',
        );
      } catch {
        // Ignore restricted/throwing guidance DOM stubs.
      }
      try {
        recommendNoteEl.hidden = true;
        recommendNoteEl.textContent = '';
      } catch {
        // Ignore restricted/throwing recommend note DOM stubs.
      }
      try {
        subtitlePrimaryLineEl.textContent = SUBTITLE_DEFAULT_PRIMARY_LINE;
      } catch {
        // Ignore restricted/throwing subtitle DOM stubs.
      }
      try {
        releaseRenderedCanvases();
      } catch {
        // Ignore restricted/throwing canvas teardown stubs.
      }
    }
    restoreFocus(shouldRestore);
  }

  const callPactHandler = <K extends keyof PactReplaceModalHandlers>(
    key: K,
    ...args: Parameters<NonNullable<PactReplaceModalHandlers[K]>>
  ): void => {
    let fn: unknown;
    try {
      fn = handlers?.[key];
    } catch {
      return;
    }
    if (typeof fn === 'function') {
      Reflect.apply(fn, handlers, args);
    }
  };

  function confirmSlot(slotIndex: number): void {
    if (destroyed || !openState || currentRequest === null) {
      return;
    }
    // Preserve [R160-1]: fail closed if the caller revoked the passed request Proxy after open().
    if (currentRequestSource !== null && !isSafeRecord(currentRequestSource)) {
      closeInternal();
      return;
    }
    const targetIndex = currentRequest.targetIndex;
    if (slotIndex === -1) {
      closeInternal();
      callPactHandler('onUiSound', 'confirm');
      callPactHandler('onSelectSlot', targetIndex, -1);
      return;
    }
    if (!Number.isInteger(slotIndex) || slotIndex < 0) {
      callPactHandler('onUiSound', 'focus');
      return;
    }
    // R69-B9G ([R161-6]): Read directly from frozen NormalizedPactRequest snapshot (0 allocations / 0 re-reads).
    let matchedSnap: RenderableSlotSnapshot | null = null;
    for (let i = 0; i < currentRequest.slots.length; i += 1) {
      const snap = currentRequest.slots[i]!;
      if (snap.slotIndex === slotIndex) {
        matchedSnap = snap;
        break;
      }
    }
    if (matchedSnap === null || matchedSnap.isLivingActive) {
      callPactHandler('onUiSound', 'focus');
      return;
    }
    closeInternal();
    callPactHandler('onUiSound', 'confirm');
    callPactHandler('onSelectSlot', targetIndex, slotIndex);
  }

  function cancelModal(): void {
    if (destroyed || !openState) {
      return;
    }
    closeInternal();
    callPactHandler('onCancel');
  }

  function getModalFocusables(): HTMLButtonElement[] {
    const out: HTMLButtonElement[] = [];
    for (const entry of renderedSlotButtons) {
      if (!entry.disabled) {
        out.push(entry.button);
      }
    }
    if (!codexOnlyBtn.disabled && !codexOnlyBtn.hidden) {
      out.push(codexOnlyBtn);
    }
    if (!cancelBtn.disabled && !cancelBtn.hidden) {
      out.push(cancelBtn);
    }
    return out;
  }

  function findSlotButtonFromTarget(target: EventTarget | null): HTMLButtonElement | null {
    if (target === null || target === undefined || typeof target !== 'object') {
      return null;
    }
    const res = findAncestorButtonWithAttr(
      target,
      'button[data-slot-index]',
      'slotIndex',
      'data-slot-index',
      slotsGrid,
    );
    if (res.button !== null) {
      return res.button;
    }
    if (res.hitBoundary) {
      return null;
    }
    for (const entry of renderedSlotButtons) {
      if (entry.button === target || isNodeInside(entry.button, target)) {
        return entry.button;
      }
    }
    return null;
  }

  const onSlotsClick = (event: MouseEvent): void => {
    if (!openState || destroyed) {
      return;
    }
    const btn = findSlotButtonFromTarget(event.target);
    if (!btn) {
      return;
    }
    let isDisabled = false;
    try {
      isDisabled = Boolean(btn.disabled);
    } catch {
      return;
    }
    if (isDisabled) {
      return;
    }
    const rawIdx = readDataAttrSafe(btn, 'slotIndex', 'data-slot-index');
    if (rawIdx === null) {
      return;
    }
    const slotIdx = Number.parseInt(rawIdx, 10);
    if (Number.isInteger(slotIdx)) {
      try {
        btn.blur?.();
      } catch {
        // Ignore throwing blur on restricted DOM stubs.
      }
      confirmSlot(slotIdx);
    }
  };

  const onCodexOnlyClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    codexOnlyBtn.blur?.();
    confirmSlot(-1);
  };

  const onCancelClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    cancelBtn.blur?.();
    cancelModal();
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (destroyed || !openState) {
      return;
    }
    if (event.target === backdrop) {
      cancelModal();
    }
  };

  function isVisibleConnectedEditableSafe(target: unknown): boolean {
    if (!isEditableEventTarget(target)) {
      return false;
    }
    const el = target as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
    };
    try {
      if (el.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing isConnected getter on stubs.
    }
    // Resolve nearest Element node (handling Text / non-Element targets inside [contenteditable])
    let cur: unknown = target;
    let firstElement: unknown = null;
    let hops = 0;
    const seen = new Set<unknown>();
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 16) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      if (!isNonElementNode(cur)) {
        firstElement = cur;
        break;
      }
      cur = getNextParent(cur);
      hops += 1;
    }
    const inspectNode = (firstElement ?? target) as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
    };
    if (firstElement !== null && firstElement !== target) {
      try {
        if (inspectNode.isConnected === false) {
          return false;
        }
      } catch {
        // Ignore restricted/throwing isConnected getter on stubs.
      }
    }
    try {
      if (inspectNode.hidden === true) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing hidden getter on stubs.
    }
    if (safeClosest(inspectNode, '[hidden]') != null) {
      return false;
    }
    return true;
  }

  function getComputedStyleSafe(el: unknown): CSSStyleDeclaration | null {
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
  }

  function isNonElementNode(node: unknown): boolean {
    if (typeof node !== 'object' || node === null) {
      return true;
    }
    if (
      (typeof document !== 'undefined' && document !== null && node === document) ||
      (ownerDoc !== null && node === ownerDoc)
    ) {
      return true;
    }
    try {
      const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
      return typeof nodeType === 'number' && nodeType !== 1;
    } catch {
      return false;
    }
  }

  function getNextParent(node: unknown): unknown {
    if (node === null || node === undefined || typeof node !== 'object') {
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
  }

  function safeClosest(el: unknown, selector: string): unknown {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      const fn = (el as { readonly closest?: unknown }).closest;
      if (typeof fn !== 'function') {
        return null;
      }
      return (fn as (sel: string) => unknown).call(el, selector) ?? null;
    } catch {
      return null;
    }
  }

  function safeGetAttribute(el: unknown, name: string): string | null {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      const fn = (el as { readonly getAttribute?: unknown }).getAttribute;
      if (typeof fn !== 'function') {
        return null;
      }
      const value = (fn as (attr: string) => unknown).call(el, name);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  function readStylePropSafe(
    style: unknown,
    prop: 'display' | 'visibility' | 'zIndex' | 'position',
  ): unknown {
    if (style === null || style === undefined || typeof style !== 'object') {
      return undefined;
    }
    try {
      return (style as Record<string, unknown>)[prop];
    } catch {
      return undefined;
    }
  }

  function isFlexOrGridDisplay(value: unknown): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'flex' ||
      normalized === 'inline-flex' ||
      normalized === 'grid' ||
      normalized === 'inline-grid' ||
      normalized.includes('flex') ||
      normalized.includes('grid')
    );
  }

  function isCssWideKeyword(value: string): boolean {
    return (
      value === 'inherit' ||
      value === 'initial' ||
      value === 'unset' ||
      value === 'revert' ||
      value === 'revert-layer'
    );
  }

  function isStaticPositionIgnoringZIndex(
    el: unknown,
    inlineStyle: unknown,
    computedStyle: CSSStyleDeclaration | null | undefined,
  ): boolean {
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
  }

  function isHiddenDisplay(value: unknown): boolean {
    return typeof value === 'string' && value.trim().toLowerCase() === 'none';
  }

  function isHiddenVisibility(value: unknown): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return normalized === 'hidden' || normalized === 'collapse';
  }

  function parseNumericZIndex(raw: unknown): number | null {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed !== '' && trimmed.toLowerCase() !== 'auto') {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
    return null;
  }

  function getInlineStyleSafe(el: unknown): unknown {
    try {
      return (el as { readonly style?: unknown }).style ?? null;
    } catch {
      return null;
    }
  }

  function isInlineOrAttrHidden(el: unknown): boolean {
    try {
      if ((el as { readonly hidden?: unknown }).hidden === true) {
        return true;
      }
    } catch {
      // Ignore throwing hidden getter on restricted stubs.
    }
    const ariaHidden = safeGetAttribute(el, 'aria-hidden');
    if (ariaHidden !== null && ariaHidden.trim().toLowerCase() === 'true') {
      return true;
    }
    if (safeGetAttribute(el, 'hidden') !== null) {
      return true;
    }
    const inlineStyle = getInlineStyleSafe(el);
    return (
      isHiddenDisplay(readStylePropSafe(inlineStyle, 'display')) ||
      isHiddenVisibility(readStylePropSafe(inlineStyle, 'visibility'))
    );
  }

  function isElementVisible(el: unknown): boolean {
    try {
      if (isNonElementNode(el)) {
        return false;
      }
      if (safeClosest(el, '[hidden]') != null) {
        return false;
      }
      let cur: unknown = el;
      let depth = 0;
      const seenInline = new Set<unknown>();
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (isNonElementNode(cur) || seenInline.has(cur)) {
          break;
        }
        seenInline.add(cur);
        depth += 1;
        if (isInlineOrAttrHidden(cur)) {
          return false;
        }
        cur = getNextParent(cur);
      }
      cur = el;
      depth = 0;
      const seenComputed = new Set<unknown>();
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
    } catch {
      return false;
    }
  }

  function findLowestCommonAncestor(a: unknown, b: unknown): unknown {
    try {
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
    } catch {
      return null;
    }
  }

  function inspectVisibleDialogZIndex(el: unknown, stopAt: unknown): number | null {
    try {
      if (isNonElementNode(el)) {
        return null;
      }
      if (safeClosest(el, '[hidden]') != null) {
        return null;
      }
      let cur: unknown = el;
      let depth = 0;
      const seenInline = new Set<unknown>();
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (
          (stopAt !== null && stopAt !== undefined && cur === stopAt) ||
          isNonElementNode(cur) ||
          seenInline.has(cur)
        ) {
          break;
        }
        seenInline.add(cur);
        depth += 1;
        if (isInlineOrAttrHidden(cur)) {
          return null;
        }
        cur = getNextParent(cur);
      }
      cur = el;
      depth = 0;
      let outermost: number | null = null;
      const seenComputed = new Set<unknown>();
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (
          (stopAt !== null && stopAt !== undefined && cur === stopAt) ||
          isNonElementNode(cur) ||
          seenComputed.has(cur)
        ) {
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
          return null;
        }
        const inlineStyle = getInlineStyleSafe(cur);
        let parsedZ = parseNumericZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        if (parsedZ === null && computed !== null) {
          parsedZ = parseNumericZIndex(readStylePropSafe(computed, 'zIndex'));
        }
        if (parsedZ !== null && !isStaticPositionIgnoringZIndex(cur, inlineStyle, computed)) {
          outermost = parsedZ;
        }
        cur = getNextParent(cur);
      }
      return outermost ?? 0;
    } catch {
      return null;
    }
  }

  function getEffectiveZIndex(el: unknown, stopAt: unknown): number {
    try {
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      const seen = new Set<unknown>();
      while (cur !== null && cur !== undefined && typeof cur === 'object' && depth < 64) {
        if (
          (stopAt !== null && stopAt !== undefined && cur === stopAt) ||
          isNonElementNode(cur) ||
          seen.has(cur)
        ) {
          break;
        }
        seen.add(cur);
        depth += 1;
        const inlineStyle = getInlineStyleSafe(cur);
        let computed: CSSStyleDeclaration | null | undefined = undefined;
        let parsedZ = parseNumericZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        if (parsedZ === null) {
          computed = getComputedStyleSafe(cur);
          if (computed !== null) {
            parsedZ = parseNumericZIndex(readStylePropSafe(computed, 'zIndex'));
          }
        }
        if (parsedZ !== null && !isStaticPositionIgnoringZIndex(cur, inlineStyle, computed)) {
          outermost = parsedZ;
        }
        cur = getNextParent(cur);
      }
      return outermost ?? 0;
    } catch {
      return 0;
    }
  }

  function scanDialogList(
    root: unknown,
    fallbackBoundary: unknown,
    activeDialog: HTMLElement | null,
  ): {
    readonly foundSelf: boolean;
    readonly selfIdx: number;
    readonly activeDialogIdx: number;
    readonly snapshot: readonly (HTMLElement | undefined)[];
    readonly boundary: unknown;
  } | null {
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
      dialogCount =
        typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
          ? Math.min(Math.floor(rawLen), 1024)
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
      if (dlg === card) {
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
  }

  function hasHigherOpenDialog(allowSameZEarlierActive = false): boolean {
    try {
      const active = getActiveElement();
      const activeDialog = safeClosest(active, '[role="dialog"]') as HTMLElement | null;

      type DialogRelation =
        | { readonly kind: 'nested'; readonly otherAbove: boolean }
        | { readonly kind: 'sibling'; readonly selfZ: number; readonly otherZ: number };

      const compareVisibleDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): DialogRelation | null => {
        const lca = findLowestCommonAncestor(card, other);
        if (lca === other) {
          if (inspectVisibleDialogZIndex(other, fallbackBoundary) === null) {
            return null;
          }
          const selfRelZ = getEffectiveZIndex(card, lca);
          return { kind: 'nested', otherAbove: selfRelZ < 0 };
        }
        if (lca === card) {
          const otherRelZ = inspectVisibleDialogZIndex(other, lca);
          if (otherRelZ === null) {
            return null;
          }
          return { kind: 'nested', otherAbove: otherRelZ >= 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        const otherZ = inspectVisibleDialogZIndex(other, stopBoundary);
        if (otherZ === null) {
          return null;
        }
        return {
          kind: 'sibling',
          selfZ: getEffectiveZIndex(card, stopBoundary),
          otherZ,
        };
      };

      const docScan =
        typeof document !== 'undefined' && document !== null
          ? scanDialogList(document, null, activeDialog)
          : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : scanDialogList(container, container, activeDialog);

      if (scan !== null && scan.foundSelf) {
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === card) {
            continue;
          }
          const rel = compareVisibleDialog(dlg, scan.boundary);
          if (rel === null) {
            continue;
          }
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else if (
            rel.otherZ > rel.selfZ ||
            (rel.otherZ === rel.selfZ && i > scan.selfIdx)
          ) {
            return true;
          }
        }
        if (activeDialog !== null && activeDialog !== card && scan.activeDialogIdx < 0) {
          const rel = compareVisibleDialog(activeDialog, null);
          if (rel !== null) {
            if (rel.kind === 'nested') {
              return rel.otherAbove;
            }
            return allowSameZEarlierActive
              ? rel.otherZ >= rel.selfZ
              : rel.otherZ > rel.selfZ;
          }
        }
        return false;
      }

      if (activeDialog !== null && activeDialog !== card) {
        const rel = compareVisibleDialog(activeDialog, null);
        if (rel !== null) {
          if (rel.kind === 'nested') {
            return rel.otherAbove;
          }
          return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  function isHandledModalKey(code: string, key: string): boolean {
    return (
      code === 'Escape' ||
      key === 'Escape' ||
      code === 'Digit0' ||
      code === 'Numpad0' ||
      key === '0' ||
      code === 'Digit1' ||
      code === 'Numpad1' ||
      key === '1' ||
      code === 'Digit2' ||
      code === 'Numpad2' ||
      key === '2' ||
      code === 'Digit3' ||
      code === 'Numpad3' ||
      key === '3' ||
      code === 'KeyP' ||
      key === 'p' ||
      key === 'P' ||
      code === 'Enter' ||
      code === 'NumpadEnter' ||
      key === 'Enter' ||
      code === 'Space' ||
      key === ' ' ||
      code === 'Tab' ||
      key === 'Tab' ||
      code === 'ArrowLeft' ||
      code === 'ArrowUp' ||
      code === 'ArrowRight' ||
      code === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowUp' ||
      key === 'ArrowRight' ||
      key === 'ArrowDown'
    );
  }

  function isEditableEventTarget(target: unknown): boolean {
    if (target === null || target === undefined || typeof target !== 'object') {
      return false;
    }
    let cur: unknown = target;
    let firstElement: unknown = null;
    let hops = 0;
    const seen = new Set<unknown>();
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 16) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      try {
        if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
          return true;
        }
      } catch {
        // Ignore throwing getter.
      }
      if (!isNonElementNode(cur)) {
        if (firstElement === null) {
          firstElement = cur;
        }
        try {
          const rawTag = (cur as { readonly tagName?: unknown }).tagName;
          const tag = typeof rawTag === 'string' ? rawTag.trim().toUpperCase() : '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
            return true;
          }
        } catch {
          // Ignore throwing tagName getter.
        }
        const ceAttr = safeGetAttribute(cur, 'contenteditable');
        if (ceAttr !== null) {
          const norm = ceAttr.trim().toLowerCase();
          if (norm === '' || norm === 'true' || norm === 'plaintext-only') {
            return true;
          }
          if (norm === 'false') {
            return false;
          }
        }
      }
      cur = getNextParent(cur);
      hops += 1;
    }
    if (firstElement !== null) {
      const nearestCe = safeClosest(
        firstElement,
        '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable="false"]',
      );
      if (nearestCe !== null && nearestCe !== undefined) {
        const nearestAttr = safeGetAttribute(nearestCe, 'contenteditable');
        if (nearestAttr !== null) {
          const norm = nearestAttr.trim().toLowerCase();
          return norm === '' || norm === 'true' || norm === 'plaintext-only';
        }
        try {
          return (nearestCe as { readonly isContentEditable?: unknown }).isContentEditable === true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || currentRequest === null || event.defaultPrevented) {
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
    const activeElement = getActiveElement();
    if (
      isVisibleConnectedEditableSafe(event.target) ||
      isVisibleConnectedEditableSafe(activeElement) ||
      hasHigherOpenDialog(true)
    ) {
      return;
    }

    if (code === 'Escape' || key === 'Escape') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        cancelModal();
      }
      return;
    }

    if (code === 'Digit0' || code === 'Numpad0' || key === '0') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        confirmSlot(-1);
      }
      return;
    }

    let digitSlot = -1;
    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      digitSlot = 0;
    } else if (code === 'Digit2' || code === 'Numpad2' || key === '2') {
      digitSlot = 1;
    } else if (code === 'Digit3' || code === 'Numpad3' || key === '3') {
      digitSlot = 2;
    }
    if (digitSlot >= 0) {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        // R69-B9G ([R161-R2-2]): Match rendered [1]/[2]/[3] card badge via displayIdx (never compacted array index).
        const targetSnap = currentRequest.slots.find((slot) => slot.displayIdx === digitSlot);
        if (targetSnap !== undefined) {
          confirmSlot(targetSnap.slotIndex);
        }
      }
      return;
    }

    if (code === 'KeyP' || key === 'p' || key === 'P') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        if (event.shiftKey === true || effectiveRecommendedSlot === -1) {
          confirmSlot(-1);
        } else if (effectiveRecommendedSlot >= 0) {
          confirmSlot(effectiveRecommendedSlot);
        }
      }
      return;
    }

    const docActive: unknown = getActiveElement();
    const activeEl: unknown =
      docActive !== null && isNodeInside(card, docActive)
        ? docActive
        : event.target !== null && isNodeInside(card, event.target)
          ? event.target
          : (docActive ?? event.target);

    if (code === 'Enter' || code === 'NumpadEnter' || key === 'Enter') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      if (event.repeat) {
        return;
      }
      if (activeEl === cancelBtn) {
        cancelModal();
        return;
      }
      if (activeEl === codexOnlyBtn) {
        confirmSlot(-1);
        return;
      }
      const focusedSlot = renderedSlotButtons.find(
        (entry) => !entry.disabled && entry.button === activeEl,
      );
      if (focusedSlot !== undefined) {
        confirmSlot(focusedSlot.slotIndex);
        return;
      }
      if (effectiveRecommendedSlot >= 0) {
        confirmSlot(effectiveRecommendedSlot);
      } else if (effectiveRecommendedSlot === -1) {
        confirmSlot(-1);
      }
      return;
    }

    if (code === 'Space' || key === ' ') {
      const focusables = getModalFocusables();
      const isFocusedDialogButton = focusables.some((btn) => btn === activeEl);
      if (isFocusedDialogButton) {
        // Preserve native Spacebar button activation (browser fires click on focused <button>).
        // ExploreScene ignores stage hotkeys while pactReplaceModal.isOpen() is true.
        return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      return;
    }

    if (code === 'Tab' || key === 'Tab') {
      autoFocusedDefaultBtn = null;
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(card);
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const activeIdx = focusables.indexOf(activeEl as HTMLButtonElement);
      let targetBtn: HTMLButtonElement | null = null;
      if (event.shiftKey) {
        if (activeIdx <= 0) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          focusElementSafely(last);
          targetBtn = last;
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          targetBtn = focusables[activeIdx - 1] ?? null;
        }
      } else if (activeIdx === -1 || activeIdx >= focusables.length - 1) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(first);
        targetBtn = first;
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        targetBtn = focusables[activeIdx + 1] ?? null;
      }
      if (targetBtn !== null && (focusables.length > 1 || targetBtn !== activeEl)) {
        callPactHandler('onUiSound', 'focus');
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
      const curIdx = focusables.indexOf(activeEl as HTMLButtonElement);
      const nextIdx =
        curIdx === -1
          ? 0
          : (curIdx + delta + focusables.length) % focusables.length;
      autoFocusedDefaultBtn = null;
      const targetBtn = focusables[nextIdx];
      if (targetBtn) {
        focusElementSafely(targetBtn);
        if (focusables.length > 1 || targetBtn !== activeEl) {
          callPactHandler('onUiSound', 'focus');
        }
      }
    }
  };

  slotsGrid.addEventListener('click', onSlotsClick);
  codexOnlyBtn.addEventListener('click', onCodexOnlyClick);
  cancelBtn.addEventListener('click', onCancelClick);
  backdrop.addEventListener('click', onBackdropClick);
  container.appendChild(backdrop);
  try {
    if (
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('keydown', onWindowKeyDown, true);
    }
  } catch (err) {
    try { backdrop.remove(); } catch { /* ignore */ }
    throw err;
  }

  function renderSlots(request: NormalizedPactRequest): void {
    const safeChance = request.chancePct;
    const safeTargetName = request.targetName;
    titleEl.textContent = `满编结契 · 选择替换位（目标：「${safeTargetName}」 ${safeChance}%）`;

    const safeTargetClan = request.targetClan;
    const safeTargetElement = request.targetElement;
    const normalizedTargetSpeciesId = request.targetSpeciesId;
    const speciesPreview =
      normalizedTargetSpeciesId.length > 0
        ? SPECIES_PREVIEW_BY_ID.get(normalizedTargetSpeciesId)
        : undefined;
    const resolvedClan: ClanId | null = safeTargetClan ?? speciesPreview?.clan ?? null;
    const resolvedElement: ElementId | null = safeTargetElement ?? speciesPreview?.element ?? null;

    if (resolvedClan !== null && resolvedElement !== null) {
      targetMetaBadge.hidden = false;
      targetMetaBadge.textContent = `${CLAN_LABELS[resolvedClan].name} · ${ELEMENT_LABELS[resolvedElement]}行`;
    } else if (resolvedClan !== null || resolvedElement !== null) {
      targetMetaBadge.hidden = false;
      targetMetaBadge.textContent = formatClanElementLabel(resolvedClan, resolvedElement);
    } else {
      targetMetaBadge.hidden = true;
      targetMetaBadge.textContent = '';
    }

    if (
      normalizedTargetSpeciesId.length > 0 &&
      resolvedClan !== null &&
      resolvedElement !== null
    ) {
      targetSpriteCanvas.hidden = false;
      drawMiniSprite(
        targetSpriteCanvas,
        normalizedTargetSpeciesId,
        resolvedClan,
        resolvedElement,
        'left',
        request.targetIsBoss,
        request.targetAffixIds.length > 0 ? request.targetAffixIds : undefined,
      );
    } else {
      targetSpriteCanvas.hidden = true;
      zeroCanvasSafe(targetSpriteCanvas);
    }
    const customRole = request.targetRoleLabel;
    const roleShort =
      customRole.length > 0
        ? customRole
        : resolvedClan !== null &&
            Object.prototype.hasOwnProperty.call(CLAN_TACTICAL_ROLE_SHORT, resolvedClan)
          ? CLAN_TACTICAL_ROLE_SHORT[resolvedClan]
          : '';
    const rawBaseStats = request.targetBaseStats;
    // R69-B8T R2 ([R143 P1-1]): Resolve target base stats once (preferring targetBaseStats over speciesPreview) for BOTH header targetStatsBar & per-slot stat deltas
    const resolvedTargetMaxHp =
      rawBaseStats?.maxHp ??
      (speciesPreview !== undefined ? safeInt(speciesPreview.maxHp, 1) : null);
    const resolvedTargetAtk =
      rawBaseStats?.atk ??
      (speciesPreview !== undefined ? safeInt(speciesPreview.atk, 1) : null);
    const resolvedTargetDef =
      rawBaseStats?.def ??
      (speciesPreview !== undefined ? safeInt(speciesPreview.def, 0) : null);
    const resolvedTargetSpd =
      rawBaseStats?.spd ??
      (speciesPreview !== undefined ? safeInt(speciesPreview.spd, 1) : null);
    const statParts: string[] = [];
    if (roleShort.length > 0) {
      statParts.push(`定位：${roleShort}`);
    }
    if (resolvedTargetMaxHp !== null) statParts.push(`气血 ${resolvedTargetMaxHp}`);
    if (resolvedTargetAtk !== null) statParts.push(`攻 ${resolvedTargetAtk}`);
    if (resolvedTargetDef !== null) statParts.push(`防 ${resolvedTargetDef}`);
    if (resolvedTargetSpd !== null) statParts.push(`速 ${resolvedTargetSpd}`);
    if (statParts.length > 0) {
      targetStatsText.hidden = false;
      targetStatsText.textContent = statParts.join(' · ');
    } else {
      targetStatsText.hidden = true;
      targetStatsText.textContent = '';
    }

    const targetAlreadyInCodex = request.targetAlreadyInCodex;
    if (targetAlreadyInCodex !== undefined) {
      const alreadyBound = targetAlreadyInCodex;
      targetCodexBadge.hidden = false;
      targetCodexBadge.className = alreadyBound
        ? 'nc-pact-replace-codex-badge nc-pact-replace-codex-badge--bound'
        : 'nc-pact-replace-codex-badge nc-pact-replace-codex-badge--new';
      targetCodexBadge.textContent = alreadyBound ? '✓ 兽谱已收录' : '✦ 新种未入谱';
      targetCodexBadge.title = alreadyBound
        ? '该异兽已收录于兽谱，重复结契不会新增兽谱共鸣'
        : '该异兽尚未收录于兽谱，结契成功（换位或按 [0] 仅入谱）均将永久计入新种收录与共鸣';
    } else {
      targetCodexBadge.hidden = true;
      targetCodexBadge.className = 'nc-pact-replace-codex-badge';
      targetCodexBadge.textContent = '';
      targetCodexBadge.title = '';
    }
    targetStatsBar.hidden = targetStatsText.hidden && targetCodexBadge.hidden;

    codexOnlyBtn.title =
      targetAlreadyInCodex === false
        ? CODEX_ONLY_NEW_SPECIES_TITLE
        : targetAlreadyInCodex === true
          ? CODEX_ONLY_BOUND_SPECIES_TITLE
          : CODEX_ONLY_DEFAULT_TITLE;

    const renderSnapshots = request.slots;
    const recommendation = resolvePactReplaceRecommendation(request);
    effectiveRecommendedSlot = recommendation.effectiveRecommendedSlot;
    const isCodexOnlyRecommended = recommendation.isCodexOnlyRecommended;
    const guidanceNote = formatPactReplaceGuidanceNote(recommendation, targetAlreadyInCodex);
    subtitlePrimaryLineEl.textContent = formatSubtitlePrimaryLineFromSnapshots(
      renderSnapshots,
      isCodexOnlyRecommended,
    );

    if (isCodexOnlyRecommended) {
      addClassSafe(codexOnlyBtn, 'nc-pact-replace-codex-btn--recommended');
      codexOnlyBtn.setAttribute('aria-current', 'true');
      codexOnlyBtn.textContent = CODEX_ONLY_RECOMMENDED_LABEL;
      codexOnlyBtn.setAttribute('aria-label', CODEX_ONLY_RECOMMENDED_ARIA);
      recommendNoteEl.hidden = false;
      recommendNoteEl.textContent = guidanceNote;
      guidanceNoteEl.hidden = true;
      guidanceNoteEl.textContent = '';
      setDatasetSafe(guidanceNoteEl, 'guidanceTone', 'data-guidance-tone', null);
      removeClassSafe(
        guidanceNoteEl,
        'nc-pact-replace-guidance--new-species',
        'nc-pact-replace-guidance--general',
      );
    } else {
      removeClassSafe(codexOnlyBtn, 'nc-pact-replace-codex-btn--recommended');
      codexOnlyBtn.removeAttribute?.('aria-current');
      codexOnlyBtn.textContent = CODEX_ONLY_DEFAULT_LABEL;
      codexOnlyBtn.setAttribute('aria-label', CODEX_ONLY_DEFAULT_ARIA);
      recommendNoteEl.hidden = true;
      recommendNoteEl.textContent = '';
      guidanceNoteEl.hidden = guidanceNote.length === 0;
      guidanceNoteEl.textContent = guidanceNote;
      const isNewSpecies = targetAlreadyInCodex === false;
      setDatasetSafe(
        guidanceNoteEl,
        'guidanceTone',
        'data-guidance-tone',
        isNewSpecies
          ? 'new-species'
          : targetAlreadyInCodex === true
            ? 'already-bound'
            : 'general',
      );
      toggleClassSafe(guidanceNoteEl, 'nc-pact-replace-guidance--new-species', isNewSpecies);
      toggleClassSafe(guidanceNoteEl, 'nc-pact-replace-guidance--general', !isNewSpecies);
    }

    renderedSlotButtons = [];
    for (const canvas of renderedSlotCanvases) {
      zeroCanvasSafe(canvas);
    }
    renderedSlotCanvases = [];
    const nextSlotButtons: HTMLButtonElement[] = [];

    const beforeElCounts = new Map<ElementId, number>();
    const beforeClanCounts = new Map<ClanId, number>();
    for (let snapIdx = 0; snapIdx < renderSnapshots.length; snapIdx += 1) {
      const snap = renderSnapshots[snapIdx]!;
      if (snap.element !== null) {
        beforeElCounts.set(snap.element, (beforeElCounts.get(snap.element) ?? 0) + 1);
      }
      if (snap.clan !== null) {
        beforeClanCounts.set(snap.clan, (beforeClanCounts.get(snap.clan) ?? 0) + 1);
      }
    }

    for (let snapIdx = 0; snapIdx < renderSnapshots.length; snapIdx += 1) {
      const snap = renderSnapshots[snapIdx]!;
      const { displayIdx, displaySlotNumber, unit, slotIndex, isLivingActive } = snap;
      const isRecommended = !isLivingActive && slotIndex === effectiveRecommendedSlot;
      const { hp, maxHp, isFainted } = resolveUnitHpState(unit);
      const safeUnitName = resolveSafeName(unit.name);

      const btn = createEl('button', 'nc-pact-replace-slot');
      btn.type = 'button';
      setDatasetSafe(btn, 'slotIndex', 'data-slot-index', String(slotIndex));

      if (isLivingActive) {
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
        addClassSafe(btn, 'nc-pact-replace-slot--disabled');
      } else if (isRecommended) {
        addClassSafe(btn, 'nc-pact-replace-slot--recommended');
        btn.setAttribute('aria-current', 'true');
      } else if (isFainted) {
        addClassSafe(btn, 'nc-pact-replace-slot--fainted');
      }

      // Top row: positional hotkey badge ([1]..[3] only; omit unreachable [4+] badges) + state tag
      const unitSpeciesId = snap.speciesId;
      const topRow = createEl('div', 'nc-pact-replace-slot-top');
      if (displayIdx < 3) {
        const keyBadge = createEl('span', 'nc-pact-replace-key nc-num', `[${displaySlotNumber}]`);
        topRow.appendChild(keyBadge);
      }
      const isDuplicateRecommended =
        isRecommended &&
        normalizedTargetSpeciesId.length > 0 &&
        unitSpeciesId === normalizedTargetSpeciesId;
      const badgeText = isLivingActive
        ? '当前主战（不可替换）'
        : isDuplicateRecommended
          ? '◆ 同名推荐'
          : isRecommended
            ? '◆ 推荐替换'
            : isFainted
              ? '力竭可换'
              : '后备可换';
      const badgeClass = isLivingActive
        ? 'nc-pact-replace-badge nc-pact-replace-badge--locked'
        : isRecommended
          ? 'nc-pact-replace-badge nc-pact-replace-badge--recommended'
          : isFainted
            ? 'nc-pact-replace-badge nc-pact-replace-badge--fainted'
            : 'nc-pact-replace-badge nc-pact-replace-badge--bench';
      const badgeEl = createEl('span', badgeClass, badgeText);
      if (isDuplicateRecommended) {
        const dupTip = '队内已有同名夜兽，优先替换可保留五行与族系覆盖';
        badgeEl.title = dupTip;
        btn.title = dupTip;
      }
      topRow.appendChild(badgeEl);
      btn.appendChild(topRow);

      // Identity row: procedural sprite + name + clan/element
      const identityRow = createEl('div', 'nc-pact-replace-identity');
      const spriteCanvas = createEl('canvas', 'nc-canvas-icon nc-pact-replace-sprite');
      spriteCanvas.setAttribute('aria-hidden', 'true');
      const safeUnitClan = snap.clan;
      const safeUnitElement = snap.element;
      const slotAffixIds: string[] = [];
      for (let ai = 0; ai < snap.unit.affixes.length; ai += 1) {
        const aid = snap.unit.affixes[ai]?.id;
        if (typeof aid === 'string' && aid.length > 0) {
          slotAffixIds.push(aid);
        }
      }
      drawMiniSprite(
        spriteCanvas,
        unitSpeciesId,
        safeUnitClan ?? 'corrode',
        safeUnitElement ?? 'metal',
        'right',
        snap.unit.isBoss,
        slotAffixIds.length > 0 ? slotAffixIds : undefined,
      );
      renderedSlotCanvases.push(spriteCanvas);

      const infoCol = createEl('div', 'nc-pact-replace-info');
      infoCol.appendChild(createEl('strong', 'nc-pact-replace-name', safeUnitName));
      infoCol.appendChild(
        createEl(
          'span',
          'nc-pact-replace-meta',
          formatClanElementLabel(safeUnitClan, safeUnitElement),
        ),
      );
      identityRow.appendChild(spriteCanvas);
      identityRow.appendChild(infoCol);
      btn.appendChild(identityRow);

      // HP & shield bar
      const shield = safeInt(unit.shield, 0);
      const hpPct = clampPct((hp / maxHp) * 100);
      const hpWrap = createEl('div', 'nc-pact-replace-hp-wrap');
      const hpTextEl = createEl(
        'div',
        isFainted
          ? 'nc-pact-replace-hp-text nc-pact-replace-hp-text--fainted nc-num'
          : 'nc-pact-replace-hp-text nc-num',
      );
      if (isFainted) {
        hpTextEl.appendChild(createEl('span', 'nc-pact-replace-fainted-pill', '已力竭'));
        hpTextEl.appendChild(createEl('span', 'nc-pact-replace-hp-zero', ` 0/${maxHp}`));
      } else {
        hpTextEl.textContent =
          shield > 0
            ? `气血 ${hp}/${maxHp} · 盾 ${shield}`
            : `气血 ${hp}/${maxHp}`;
      }
      hpWrap.appendChild(hpTextEl);
      const barTrack = createEl('div', 'nc-pact-replace-bar-track');
      const barFill = createEl(
        'div',
        isFainted
          ? 'nc-pact-replace-bar-fill nc-pact-replace-bar-fill--empty'
          : 'nc-pact-replace-bar-fill',
      );
      if (barFill.style) {
        barFill.style.width = `${hpPct}%`;
      }
      barTrack.appendChild(barFill);
      hpWrap.appendChild(barTrack);
      btn.appendChild(hpWrap);

      // Symmetric species base stats line (攻/防/速) directly below HP bar for at-a-glance comparison
      const slotStatDisplay = resolveSlotStatDisplay(unit, safeUnitClan, unitSpeciesId);
      if (slotStatDisplay !== null) {
        const slotStatsEl = createEl(
          'div',
          'nc-pact-replace-slot-stats nc-num',
          slotStatDisplay.text,
        );
        slotStatsEl.title = slotStatDisplay.title;
        if (slotStatsEl.style) {
          slotStatsEl.style.fontSize = 'var(--nc-fs-xs)';
          slotStatsEl.style.lineHeight = '1.3';
          slotStatsEl.style.fontWeight = '500';
          slotStatsEl.style.whiteSpace = 'nowrap';
          slotStatsEl.style.overflow = 'hidden';
          slotStatsEl.style.textOverflow = 'ellipsis';
        }
        btn.appendChild(slotStatsEl);

        // R69-B8T R2 (R133 Ugliest #3 + [R143 P1-1]): Color-coded base-stat swap deltas using unified resolvedTargetAtk/Def/Spd (honoring targetBaseStats overrides even without speciesPreview)
        if (!isLivingActive && slotStatDisplay.baseStats !== undefined) {
          const deltaEntries: Array<readonly [string, number]> = [];
          if (resolvedTargetAtk !== null) {
            deltaEntries.push(['攻', resolvedTargetAtk - slotStatDisplay.baseStats.atk]);
          }
          if (resolvedTargetDef !== null) {
            deltaEntries.push(['防', resolvedTargetDef - slotStatDisplay.baseStats.def]);
          }
          if (resolvedTargetSpd !== null) {
            deltaEntries.push(['速', resolvedTargetSpd - slotStatDisplay.baseStats.spd]);
          }
          if (deltaEntries.length > 0) {
            const deltaEl = createEl('div', 'nc-pact-replace-stat-delta nc-num');
            deltaEl.appendChild(createEl('span', 'nc-pact-replace-stat-delta-label', '换入：'));
            for (let di = 0; di < deltaEntries.length; di += 1) {
              const [lbl, d] = deltaEntries[di]!;
              const tone = d > 0 ? 'up' : d < 0 ? 'down' : 'same';
              const signed = d > 0 ? `+${d}` : d < 0 ? String(d) : '±0';
              deltaEl.appendChild(
                createEl(
                  'span',
                  `nc-pact-replace-stat-delta-item nc-pact-replace-stat-delta-item--${tone}`,
                  `${lbl} ${signed}`,
                ),
              );
            }
            btn.appendChild(deltaEl);
          }
        }
      }

      // Affix pills (colorblind-safe polarity glyphs + descriptive tooltips matching hud.ts)
      const affixRow = createEl('div', 'nc-pact-replace-affixes');
      const affixSummaryEntries: Array<{ readonly compactLine: string; readonly fullLine: string }> = [];
      const unitAffixes = unit.affixes;
      const affixLimit = safeBoundedLength(unitAffixes, MAX_PACT_AFFIXES);
      let renderedAffixCount = 0;
      for (let j = 0; j < affixLimit; j += 1) {
        if (renderedAffixCount >= 3) {
          break;
        }
        if (!safeHasIndex(unitAffixes, j)) {
          continue;
        }
        const affix = unitAffixes[j];
        if (!affix) {
          continue;
        }
        const safePolarity = affix.polarity;
        const glyph = AFFIX_POLARITY_GLYPHS[safePolarity];
        const trimmedAffixName = boundedPactTrim(affix.name, 64);
        const affixName = trimmedAffixName.length > 0 ? trimmedAffixName : '未知词条';
        const pill = createEl(
          'span',
          `nc-pact-replace-affix nc-pact-replace-affix--${safePolarity}`,
          `${glyph}${affixName}`,
        );
        const rawSummary = boundedPactTrim(affix.summary, 256);
        const compactEntry =
          affix.id.length > 0 ? AFFIX_COMPACT_BY_ID.get(affix.id) : undefined;
        const compactText =
          compactEntry !== undefined &&
          compactEntry.compact.length > 0 &&
          (rawSummary.length === 0 || rawSummary === compactEntry.rawDescription)
            ? compactEntry.compact
            : rawSummary;
        pill.title = rawSummary ? `${affixName}：${rawSummary}` : affixName;
        if (compactText.length > 0) {
          affixSummaryEntries.push({
            compactLine: `${affixName}：${compactText}`,
            fullLine: rawSummary.length > 0 ? `${affixName}：${rawSummary}` : `${affixName}：${compactText}`,
          });
        }
        affixRow.appendChild(pill);
        renderedAffixCount += 1;
      }
      if (renderedAffixCount === 0) {
        affixRow.appendChild(createEl('span', 'nc-pact-replace-affix-empty', '无词条'));
      }
      btn.appendChild(affixRow);

      if (affixSummaryEntries.length > 0) {
        const summaryEl = createEl('div', 'nc-pact-replace-affix-summary');
        // Override CSS -webkit-box 2-line clamp so 2-affix allies render every affix on its own readable line.
        if (summaryEl.style) {
          summaryEl.style.display = 'flex';
          summaryEl.style.flexDirection = 'column';
          summaryEl.style.gap = '2px';
          summaryEl.style.overflow = 'visible';
          summaryEl.style.webkitLineClamp = 'unset';
        }
        for (let i = 0; i < affixSummaryEntries.length; i += 1) {
          const entry = affixSummaryEntries[i];
          if (!entry) continue;
          const lineText =
            i < affixSummaryEntries.length - 1 ? `${entry.compactLine}\n` : entry.compactLine;
          const lineEl = createEl('div', 'nc-pact-replace-affix-line', lineText);
          if (lineEl.style) {
            lineEl.style.lineHeight = '1.3';
          }
          lineEl.title = entry.fullLine;
          summaryEl.appendChild(lineEl);
        }
        const fullTooltip = affixSummaryEntries.map((entry) => entry.fullLine).join('\n');
        summaryEl.title = fullTooltip;
        summaryEl.setAttribute('aria-label', fullTooltip);
        btn.appendChild(summaryEl);
      }

      const diffChips: readonly PactReplaceDiffChip[] = !isLivingActive
        ? buildReplacementTacticalDiffChips(
            safeUnitElement,
            safeUnitClan,
            resolvedElement,
            resolvedClan,
            beforeElCounts,
            beforeClanCounts,
            isFainted,
          )
        : [];
      if (diffChips.length > 0) {
        const diffRow = createEl('div', 'nc-pact-replace-diff');
        setDatasetSafe(diffRow, 'section', 'data-section', 'tactical-diff');
        for (let i = 0; i < diffChips.length; i += 1) {
          const chip = diffChips[i]!;
          const chipEl = createEl(
            'span',
            `nc-pact-replace-diff-chip nc-pact-replace-diff-chip--${chip.tone}`,
            chip.label,
          );
          chipEl.title = chip.title;
          diffRow.appendChild(chipEl);
        }
        btn.appendChild(diffRow);
      } else if (isLivingActive) {
        // R69-B8T (R133 Ugliest #3 / R134 Top #4): Symmetrical active-slot lock summary closing 65-69px vertical void without rendering .nc-pact-replace-diff
        const lockedNote = createEl('div', 'nc-pact-replace-locked-note');
        setDatasetSafe(lockedNote, 'section', 'data-section', 'locked-active');
        lockedNote.appendChild(
          createEl('span', 'nc-pact-replace-locked-tag', '◆ 当前主战 · 在阵守位'),
        );
        lockedNote.appendChild(
          createEl(
            'span',
            'nc-pact-replace-locked-desc',
            '保留当前气血、充能与词条，仅可替换后备席位或先切换主战。',
          ),
        );
        btn.appendChild(lockedNote);
      }

      // Primary action footer CTA pinned to card bottom baseline for immediate first-glance discoverability
      const ctaTone = isLivingActive
        ? 'locked'
        : isRecommended
          ? 'recommended'
          : 'selectable';
      const ctaText = isLivingActive
        ? '主战锁定 · 请选其他席位'
        : displayIdx < 3
          ? isRecommended
            ? `▸ 按 [${displaySlotNumber}] 或点击确认替换`
            : `按 [${displaySlotNumber}] 或点击确认替换`
          : isRecommended
            ? '▸ 点击卡片确认替换'
            : '点击卡片确认替换';
      const ctaEl = createEl(
        'div',
        `nc-pact-replace-slot-cta nc-pact-replace-slot-cta--${ctaTone} nc-num`,
        ctaText,
      );
      ctaEl.title = isLivingActive
        ? '当前出战存活兽不可替换，请择后备席位或按 [0] 仅入谱'
        : displayIdx < 3
          ? isRecommended
            ? `推荐替换席位：按 [${displaySlotNumber}]、[Enter]、[P] 或点击卡片立即替换`
            : `按 [${displaySlotNumber}] 或点击卡片立即替换`
          : isRecommended
            ? '推荐替换席位：按 [Enter]、[P] 或点击卡片立即替换'
            : '点击卡片立即替换';
      if (ctaEl.style) {
        ctaEl.style.marginTop = 'auto';
        ctaEl.style.padding = '4px 8px';
        ctaEl.style.borderRadius = 'var(--nc-radius)';
        ctaEl.style.fontSize = 'var(--nc-fs-xs)';
        ctaEl.style.fontWeight = isRecommended ? '700' : '600';
        ctaEl.style.lineHeight = '1.3';
        ctaEl.style.textAlign = 'center';
        ctaEl.style.whiteSpace = 'nowrap';
        ctaEl.style.overflow = 'hidden';
        ctaEl.style.textOverflow = 'ellipsis';
        ctaEl.style.background = 'var(--nc-ink-deep)';
        if (isLivingActive) {
          ctaEl.style.border = '1px dashed var(--nc-border-strong)';
          ctaEl.style.color = 'var(--nc-text-secondary)';
        } else if (isRecommended) {
          ctaEl.style.border = '1px solid var(--nc-amber-primary)';
          ctaEl.style.boxShadow = 'inset 2px 0 0 var(--nc-amber-bright)';
          ctaEl.style.color = 'var(--nc-amber-bright)';
        } else {
          ctaEl.style.border = '1px solid var(--nc-ally-teal)';
          ctaEl.style.color = 'var(--nc-jade-bright)';
        }
      }
      btn.appendChild(ctaEl);

      const statsAriaSuffix = slotStatDisplay !== null ? `，${slotStatDisplay.text}` : '';
      const diffAriaSuffix =
        diffChips.length > 0
          ? `，阵容变化：${diffChips.map((chip) => chip.label).join('、')}`
          : '';
      btn.setAttribute(
        'aria-label',
        isLivingActive
          ? `席位 ${displaySlotNumber} ${safeUnitName}，当前主战不可替换${statsAriaSuffix}`
          : `替换席位 ${displaySlotNumber} ${safeUnitName}，${isFainted ? '已力竭，' : ''}气血 ${hp}/${maxHp}${statsAriaSuffix}${isDuplicateRecommended ? '，同名推荐替换' : isRecommended ? '，推荐替换' : ''}${diffAriaSuffix}`,
      );

      renderedSlotButtons.push({
        slotIndex,
        disabled: isLivingActive,
        button: btn,
      });
      nextSlotButtons.push(btn);
    }
    replaceElementChildren(slotsGrid, nextSlotButtons);
  }

  function resolveInitialFocusButton(): HTMLButtonElement {
    return effectiveRecommendedSlot === -1
      ? !codexOnlyBtn.disabled && !codexOnlyBtn.hidden
        ? codexOnlyBtn
        : cancelBtn
      : renderedSlotButtons.find(
          (entry) => !entry.disabled && entry.slotIndex === effectiveRecommendedSlot,
        )?.button ??
        renderedSlotButtons.find((entry) => !entry.disabled)?.button ??
        codexOnlyBtn;
  }

  function open(request: PactReplaceRequest): void {
    if (destroyed) {
      return;
    }
    const safeRequest = normalizePactReplaceRequest(request);
    if (safeRequest === null) {
      if (openState) {
        closeInternal();
      }
      return;
    }
    const wasOpen = openState;
    const higherOpenOnEnter = !wasOpen && hasHigherOpenDialog(false);
    let nextPreviouslyFocused: FocusableLike | null = previouslyFocused;
    if (!wasOpen) {
      if (!higherOpenOnEnter) {
        const active: unknown = getActiveElement();
        nextPreviouslyFocused =
          isFocusableLike(active) &&
          !isDocumentRootElement(active, ownerDoc) &&
          !isNodeInside(backdrop, active)
            ? active
            : null;
      } else {
        nextPreviouslyFocused = null;
      }
    }
    const signature = buildPactRequestSignature(safeRequest);
    if (wasOpen && signature === lastRenderSignature) {
      currentRequest = safeRequest;
      currentRequestSource = request;
      openState = true;
      const active: unknown = getActiveElement();
      const needsRefocus = active === null || isDocumentRootElement(active, ownerDoc);
      const higherOpenOnNoop = needsRefocus && hasHigherOpenDialog(true);
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      if (needsRefocus && !higherOpenOnNoop) {
        const initialBtn = resolveInitialFocusButton();
        autoFocusedDefaultBtn = initialBtn;
        focusElementSafely(initialBtn);
      }
      return;
    }

    const activeBeforeRender: unknown = getActiveElement();
    const prevFocusedSlotEntry = renderedSlotButtons.find(
      (entry) => entry.button === activeBeforeRender,
    );
    const prevFocusedSlotIndex = prevFocusedSlotEntry?.slotIndex ?? null;
    const hadFocusOnCodexOnly = activeBeforeRender === codexOnlyBtn;
    const hadFocusOnCancel = activeBeforeRender === cancelBtn;
    const hadFocusOnAutoDefault =
      activeBeforeRender !== null && activeBeforeRender === autoFocusedDefaultBtn;
    const prevRecommendedSlot = effectiveRecommendedSlot;
    const activeOwnedByExternal =
      wasOpen &&
      activeBeforeRender !== null &&
      !isDocumentRootElement(activeBeforeRender, ownerDoc) &&
      !isNodeInside(backdrop, activeBeforeRender);
    const higherOpenOnRefresh =
      wasOpen && !activeOwnedByExternal && hasHigherOpenDialog(true);

    try {
      renderSlots(safeRequest);
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
    } catch (err) {
      openState = false;
      currentRequest = null;
      currentRequestSource = null;
      lastRenderSignature = null;
      previouslyFocused = null;
      effectiveRecommendedSlot = -1;
      autoFocusedDefaultBtn = null;
      renderedSlotButtons = [];
      releaseRenderedCanvases();
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted/throwing backdrop.hidden stub during rollback.
      }
      throw err;
    }

    if (!wasOpen) {
      previouslyFocused = nextPreviouslyFocused;
    }
    currentRequest = safeRequest;
    currentRequestSource = request;
    lastRenderSignature = signature;
    openState = true;

    if (!wasOpen) {
      if (!higherOpenOnEnter) {
        const initialBtn = resolveInitialFocusButton();
        autoFocusedDefaultBtn = initialBtn;
        focusElementSafely(initialBtn);
      }
    } else if (!activeOwnedByExternal && !higherOpenOnRefresh) {
      const recommendationShiftedFromAutoDefault =
        hadFocusOnAutoDefault && effectiveRecommendedSlot !== prevRecommendedSlot;
      if (recommendationShiftedFromAutoDefault) {
        const nextDefaultBtn = resolveInitialFocusButton();
        autoFocusedDefaultBtn = nextDefaultBtn;
        focusElementSafely(nextDefaultBtn);
      } else if (hadFocusOnCancel && !cancelBtn.disabled && !cancelBtn.hidden) {
        autoFocusedDefaultBtn = hadFocusOnAutoDefault ? cancelBtn : null;
        focusElementSafely(cancelBtn);
      } else if (hadFocusOnCodexOnly && !codexOnlyBtn.disabled && !codexOnlyBtn.hidden) {
        autoFocusedDefaultBtn = hadFocusOnAutoDefault ? codexOnlyBtn : null;
        focusElementSafely(codexOnlyBtn);
      } else if (prevFocusedSlotIndex !== null) {
        const matchingSlotBtn = renderedSlotButtons.find(
          (entry) => !entry.disabled && entry.slotIndex === prevFocusedSlotIndex,
        )?.button;
        if (matchingSlotBtn !== undefined) {
          autoFocusedDefaultBtn = hadFocusOnAutoDefault ? matchingSlotBtn : null;
          focusElementSafely(matchingSlotBtn);
        } else {
          const fallbackBtn = resolveInitialFocusButton();
          autoFocusedDefaultBtn = fallbackBtn;
          focusElementSafely(fallbackBtn);
        }
      } else {
        const activeAfterRender: unknown = getActiveElement();
        const focusStillInside =
          activeAfterRender !== null &&
          !isDocumentRootElement(activeAfterRender, ownerDoc) &&
          isNodeInside(backdrop, activeAfterRender);
        if (!focusStillInside) {
          const fallbackBtn = resolveInitialFocusButton();
          autoFocusedDefaultBtn = fallbackBtn;
          focusElementSafely(fallbackBtn);
        }
      }
    }
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    closeInternal();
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
    }
    destroyed = true;
    openState = false;
    try {
      // Detach global window listener FIRST inside per-call try/catch.
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('keydown', onWindowKeyDown, true);
        }
      } catch {
        // Best-effort global listener teardown.
      }
      try {
        slotsGrid.removeEventListener?.('click', onSlotsClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        codexOnlyBtn.removeEventListener?.('click', onCodexOnlyClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        cancelBtn.removeEventListener?.('click', onCancelClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        backdrop.removeEventListener?.('click', onBackdropClick);
      } catch {
        // Best-effort child listener teardown.
      }
      currentRequest = null;
      currentRequestSource = null;
      lastRenderSignature = null;
      effectiveRecommendedSlot = -1;
      autoFocusedDefaultBtn = null;
      renderedSlotButtons = [];
      try {
        backdrop.hidden = true;
      } catch {
        // Ignore throwing backdrop.hidden stub.
      }
      try {
        releaseRenderedCanvases();
      } catch {
        // Ignore restricted DOM canvas teardown errors.
      }
      removeElementSafe(backdrop);
    } finally {
      try {
        if (wasOpen) {
          restoreFocus(shouldRestore);
        } else {
          previouslyFocused = null;
        }
      } catch {
        previouslyFocused = null;
      }
    }
  }

  return { open, close, isOpen, destroy };
}
